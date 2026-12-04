import { recordTelemetry } from './telemetry.js'

export async function api(path, options = {}) {
  const { data, ...request } = options
  const start = performance.now()
  const res = await fetch(path, {
    ...request,
    ...(data === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    })
  }).catch(error => {
    if (!request.signal?.aborted) recordTelemetry('request', 'network', performance.now() - start)
    throw error
  })
  if (!res.ok) {
    if (res.status >= 500) recordTelemetry('request', 'service', performance.now() - start)
    const problem = await res.json().catch(() => ({}))
    if (res.status === 401 && path !== '/api/access' && !path.startsWith('/api/auth/')) {
      window.dispatchEvent(new Event('stillroom:locked'))
    }
    throw new Error(problem.error || 'Stillroom could not complete the request.')
  }
  return res
}
