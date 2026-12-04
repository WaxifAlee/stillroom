const events = {
  client: {
    page_ready: ['ok'], runtime_error: ['error'], request: ['network', 'service'],
    chat_first_token: ['ok'], chat_reply: ['ok', 'error', 'stopped'], dictation: ['ok', 'error']
  },
  server: {
    service_start: ['ok'], workspace_load: ['ok', 'error'], model_health: ['ok', 'error'],
    chat_first_token: ['ok'], chat_reply: ['ok', 'error', 'stopped'], dictation: ['ok', 'error']
  }
}

const buckets = new Set(['none', 'under_1s', 'under_5s', 'under_15s', 'at_least_15s'])
export const maxTelemetryBatch = 16
export const maxTelemetryBytes = 2048

export function latencyBucket(ms) {
  if (!Number.isFinite(ms) || ms < 0) return 'none'
  if (ms < 1000) return 'under_1s'
  if (ms < 5000) return 'under_5s'
  if (ms < 15000) return 'under_15s'
  return 'at_least_15s'
}

export function isTelemetryEvent(source, { event, outcome, latency }) {
  return Object.hasOwn(events, source) && typeof event === 'string' && Object.hasOwn(events[source], event) &&
    events[source][event].includes(outcome) && buckets.has(latency)
}

export function validClientBatch(data) {
  return data && typeof data === 'object' && Object.keys(data).length === 1 && Array.isArray(data.events) &&
    data.events.length > 0 && data.events.length <= maxTelemetryBatch && data.events.every(entry =>
      entry && typeof entry === 'object' && Object.keys(entry).length === 3 && isTelemetryEvent('client', entry)
    )
}
