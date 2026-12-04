import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeWave } from '../shared/wav.mjs'
import { createApp } from '../server/app.mjs'

test('dictation sends mono 16 kHz PCM and rejects invalid audio', async t => {
  const samples = Float32Array.from([0, 1, -1, 0.5])
  const audio = encodeWave(samples)
  const app = createApp({
    databasePath: ':memory:',
    token: () => 'test-token',
    transcribe: async wave => {
      assert.equal(wave.toString('ascii', 0, 4), 'RIFF')
      assert.equal(wave.readUInt16LE(22), 1)
      assert.equal(wave.readUInt32LE(24), 16000)
      assert.equal(wave.readInt16LE(46), 32767)
      assert.equal(wave.readInt16LE(48), -32768)
      return 'Dictated locally'
    }
  })
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => app.close(resolve)))
  const base = 'http://127.0.0.1:' + app.address().port
  const access = await fetch(base + '/api/access', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'test-token' })
  })
  assert.equal(access.status, 200)
  const account = await fetch(base + '/api/auth/signup', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: access.headers.get('set-cookie').split(';')[0] },
    body: JSON.stringify({ username: 'dictation', password: 'dictation test password' })
  })
  assert.equal(account.status, 201)
  const cookie = account.headers.get('set-cookie').split(';')[0]
  const upload = body => fetch(base + '/api/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/wav', Cookie: cookie }, body })
  assert.equal((await upload(new Uint8Array(44))).status, 400)
  const result = await upload(audio)
  assert.equal(result.status, 200)
  assert.deepEqual(await result.json(), { text: 'Dictated locally' })
})
