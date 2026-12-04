import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from '../server/app.mjs'
import { createStore } from '../server/store.mjs'

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'stillroom-profiles-'))
  const databasePath = join(dir, 'chats.sqlite')
  const legacy = createStore(databasePath)
  legacy.startTurn(null, 'Existing desktop conversation')
  legacy.addMemory('Legacy memory')
  legacy.close()
  const app = createApp({ databasePath, token: () => 'test-access-token', bridgeToken: () => 'test-bridge-token' })
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise(resolve => app.close(resolve))
    await rm(dir, { recursive: true })
  })
  const url = 'http://127.0.0.1:' + app.address().port
  return (extra = {}) => {
    let cookie
    return async (path, data, method = data === undefined ? 'GET' : 'POST') => {
      const response = await fetch(url + path, {
        method,
        headers: { ...extra, ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}) },
        body: data === undefined ? undefined : JSON.stringify(data)
      })
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0]
      return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie') }
    }
  }
}

test('a valid access token and account are required before chat and memory APIs are usable', async (t) => {
  const make = await fixture(t)
  const client = make()
  assert.equal((await client('/api/session')).body.phase, 'token')
  assert.equal((await client('/api/state')).status, 401)
  assert.equal((await client('/api/chat', { text: 'Hidden' })).status, 401)
  assert.equal((await client('/api/access', { token: 'wrong' })).status, 401)
  assert.equal((await client('/api/auth/login', { username: 'Alice', password: 'long test password' })).status, 401)
  const access = await client('/api/access', { token: 'test-access-token' })
  assert.equal(access.body.phase, 'account')
  assert.match(access.cookie, /HttpOnly/)
  assert.equal((await client('/api/state')).status, 401)
  assert.equal((await client('/api/auth/signup', { username: 'alice', password: 'long test password' })).status, 201)
  assert.equal((await client('/api/session')).body.profile.username, 'alice')
  assert.equal((await client('/api/state')).status, 200)
  await client('/api/auth/logout', {})
  assert.equal((await client('/api/state')).status, 401)
})

test('profiles isolate memory and theme, while the same account can move between devices', async (t) => {
  const make = await fixture(t)
  const alice = make()
  const bob = make()
  for (const [name, client, importLegacy] of [['alice', alice, true], ['bob', bob, false]]) {
    await client('/api/access', { token: 'test-access-token' })
    await client('/api/auth/signup', { username: name, displayName: name, password: 'long test password', importLegacy })
  }
  assert.equal((await alice('/api/state')).body.chats[0].title, 'Existing desktop conversation')
  assert.equal((await bob('/api/state')).body.chats.length, 0)
  const memory = await alice('/api/memories', { content: 'Alice-only detail' })
  const settings = await alice('/api/settings', { theme: 'dark', memoryEnabled: false }, 'PATCH')
  assert.deepEqual(settings.body, { memoryEnabled: false, theme: 'dark' })
  assert.equal((await bob('/api/memories/' + memory.body.id, { content: 'Changed' }, 'PATCH')).status, 404)
  assert.equal((await bob('/api/state')).body.memories.length, 0)
  assert.equal((await bob('/api/state')).body.theme, 'light')

  const device = make()
  await device('/api/access', { token: 'test-access-token' })
  assert.equal((await device('/api/auth/login', { username: 'alice', password: 'long test password' })).status, 200)
  const state = (await device('/api/state')).body
  assert.equal(state.theme, 'dark')
  assert.equal(state.memoryEnabled, false)
  assert.ok(state.memories.some(item => item.content === 'Alice-only detail'))
})

test('remote requests require the bridge and cannot claim desktop history', async (t) => {
  const make = await fixture(t)
  assert.equal((await make({ 'X-Stillroom-Remote': '1' })('/api/session')).status, 403)
  const remote = make({ 'X-Stillroom-Remote': '1', 'X-Stillroom-Bridge': 'test-bridge-token' })
  const grant = await remote('/api/access', { token: 'test-access-token' })
  assert.equal(grant.status, 200)
  assert.match(grant.cookie, /;\s*Secure/)
  assert.equal((await remote('/api/session')).body.legacyAvailable, false)
  assert.equal((await remote('/api/auth/signup', { username: 'remote', password: 'long test password', importLegacy: true })).status, 403)
})
