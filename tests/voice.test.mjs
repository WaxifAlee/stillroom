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
  const url = 'http://127.0.0.1:' + app.address().port + '/api/transcribe'
  const upload = body => fetch(url, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body })
  assert.equal((await upload(new Uint8Array(44))).status, 400)
  const result = await upload(audio)
  assert.equal(result.status, 200)
  assert.deepEqual(await result.json(), { text: 'Dictated locally' })
})
