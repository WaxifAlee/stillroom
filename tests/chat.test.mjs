import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from '../server/app.mjs'
import { readNdjson } from '../shared/ndjson.mjs'

const listen = async (server) => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${server.address().port}`
}

test('a saved detail appears in new chats and stops appearing when memory is off', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'stillroom-test-'))
  const prompts = []
  const upstream = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer test-token')
    if (req.method === 'GET') return res.end(JSON.stringify({ models: [{ name: 'test-model' }] }))
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    prompts.push(JSON.parse(Buffer.concat(chunks)))
    res.setHeader('Content-Type', 'application/x-ndjson')
    res.write('{"message":{"content":"Local "},"done":false}\n')
    res.end('{"message":{"content":"reply"},"done":true}\n')
  })
  const upstreamBase = await listen(upstream)
  const stores = []
  t.after(async () => {
    await Promise.all(stores.map(server => new Promise(resolve => server.close(resolve))))
    await new Promise(resolve => upstream.close(resolve))
    await rm(dir, { recursive: true })
  })

  async function start() {
    const app = createApp({ databasePath: join(dir, 'chat.sqlite'), upstream: upstreamBase, token: () => 'test-token', model: 'test-model' })
    stores.push(app)
    return listen(app)
  }

  const base = await start()
  const authorize = async (url, signUp) => {
    const access = await fetch(url + '/api/access', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'test-token' })
    })
    assert.equal(access.status, 200)
    const account = await fetch(url + '/api/auth/' + (signUp ? 'signup' : 'login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: access.headers.get('set-cookie').split(';')[0] },
      body: JSON.stringify({ username: 'gardener', password: 'garden test password' })
    })
    assert.equal(account.status, signUp ? 201 : 200)
    return account.headers.get('set-cookie').split(';')[0]
  }
  const send = async (url, cookie, text, chatId) => {
    const response = await fetch(`${url}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ text, chatId })
    })
    assert.equal(response.status, 200)
    return Array.fromAsync(readNdjson(response.body))
  }

  const cookie = await authorize(base, true)
  const first = await send(base, cookie, 'Remember that my garden is called Violet Observatory.')
  assert.equal(first.filter(event => event.type === 'delta').map(event => event.text).join(''), 'Local reply')
  assert.equal(first.at(-1).type, 'finish')
  assert.equal(first.at(-1).assistant.content, 'Local reply')

  const reopened = await start()
  const secondDevice = await authorize(reopened, false)
  const oldChat = await fetch(`${reopened}/api/chats/${first[0].chat.id}`, { headers: { Cookie: secondDevice } }).then(res => res.json())
  assert.deepEqual(oldChat.messages.map(message => message.role), ['user', 'assistant'])
  assert.equal(oldChat.messages[1].content, 'Local reply')

  const second = await send(reopened, secondDevice, 'What is my garden called?')
  assert.notEqual(first[0].chat.id, second[0].chat.id)
  assert.match(prompts[1].messages[0].content, /Violet Observatory/)
  assert.equal(prompts[1].options.num_ctx, 262144)
  assert.equal(prompts[1].think, false)

  const toggle = await fetch(`${reopened}/api/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: secondDevice },
    body: JSON.stringify({ memoryEnabled: false })
  })
  assert.equal(toggle.status, 200)
  await send(reopened, secondDevice, 'Remember that my favorite instrument is a viola.')
  assert.doesNotMatch(prompts[2].messages[0].content, /Violet Observatory/)
  const state = await fetch(`${reopened}/api/state`, { headers: { Cookie: secondDevice } }).then(res => res.json())
  assert.equal(state.memoryEnabled, false)
  assert.equal(state.memories.length, 1)
})

test('local writes reject a different website origin', async (t) => {
  const app = createApp({ databasePath: ':memory:', token: () => 'test-token' })
  t.after(() => new Promise(resolve => app.close(resolve)))
  const url = await listen(app)
  const result = await fetch(`${url}/api/memories`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://other.example' },
    body: JSON.stringify({ content: 'Something unintended' })
  })
  assert.equal(result.status, 403)
})

test('NDJSON joins split UTF-8 tokens and reads the final line without a newline', async () => {
  const bytes = Buffer.from('{"text":"étoile"}\r\n\n{"done":true}')
  const split = bytes.indexOf(195) + 1
  const chunks = new ReadableStream({ start(controller) {
    controller.enqueue(bytes.subarray(0, split))
    controller.enqueue(bytes.subarray(split))
    controller.close()
  } })
  assert.deepEqual(await Array.fromAsync(readNdjson(chunks)), [{ text: 'étoile' }, { done: true }])
})
