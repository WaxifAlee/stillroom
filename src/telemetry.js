import { isTelemetryEvent, latencyBucket, maxTelemetryBatch } from '../shared/telemetry.mjs'

const queueLimit = 64
const flushInterval = 15_000

export function createTelemetry({ send = fetch, online = () => navigator.onLine } = {}) {
  let pending = []
  let sending = false

  function record(event, outcome, duration) {
    const entry = { event, outcome, latency: latencyBucket(duration) }
    if (isTelemetryEvent('client', entry)) pending = [...pending, entry].slice(-queueLimit)
  }

  async function flush() {
    if (sending || !pending.length || !online()) return
    const events = pending.splice(0, maxTelemetryBatch)
    sending = true
    const retry = () => { pending = [...events, ...pending].slice(-queueLimit) }
    try {
      const response = await send('/api/telemetry', {
        method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events }),
        keepalive: true, signal: AbortSignal.timeout(8000)
      })
      if (response.status >= 500 || response.status === 429) retry()
    } catch { retry() }
    finally { sending = false }
  }

  return { record, flush }
}

const telemetry = createTelemetry()
export const recordTelemetry = telemetry.record

export function installTelemetry() {
  const runtimeError = () => telemetry.record('runtime_error', 'error')
  window.addEventListener('error', runtimeError)
  window.addEventListener('unhandledrejection', runtimeError)
  window.addEventListener('online', telemetry.flush)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void telemetry.flush()
  })
  setInterval(telemetry.flush, flushInterval)
}
