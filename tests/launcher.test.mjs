import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startWorkspace, ensureService } from '../launcher/startup.mjs'

test('a cold launch starts dependencies in order and opens the UI before connecting the relay', async () => {
  const calls = []
  const service = label => {
    let running = false
    return {
      label,
      probe: async () => running,
      start: async () => { calls.push(label); running = true }
    }
  }
  const local = ['Ollama', 'Gateway', 'Stillroom'].map(service)
  const relay = service('HTTPS relay')
  await startWorkspace({
    local, relay, openWindow: async () => { calls.push('Window') }
  })
  assert.deepEqual(calls, ['Ollama', 'Gateway', 'Stillroom', 'Window', 'HTTPS relay'])
})

test('an already running stack opens a window without starting duplicate services', async () => {
  const calls = []
  const ready = { label: 'Existing service', probe: async () => true, start: async () => assert.fail('Started twice') }
  await startWorkspace({ local: [ready, ready, ready], relay: ready, openWindow: async () => { calls.push('Window') } })
  assert.deepEqual(calls, ['Window'])
})

test('verification refuses to start a down service and never opens a broken local workspace', async () => {
  const down = { label: 'Gateway', probe: async () => false, start: async () => assert.fail('Started during verification') }
  await assert.rejects(startWorkspace({
    local: [down], relay: down, verifyOnly: true, openWindow: async () => assert.fail('Opened a broken workspace')
  }), /Gateway is offline/)
})

test('a child process that exits before readiness reports a startup failure', async () => {
  const failed = { label: 'Gateway', probe: async () => false, start: async () => ({ exitCode: 1 }) }
  await assert.rejects(ensureService(failed), /Gateway exited before it was ready/)
})
