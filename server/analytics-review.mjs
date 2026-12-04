import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { queryAnalytics } from './analytics.mjs'

const checks = [
  ['model_replies', 'server', 'chat_reply', 'error', 'Check Ollama availability and incomplete model streams.'],
  ['model_availability', 'server', 'model_health', 'error', 'Check Ollama readiness and the local gateway connection.'],
  ['model_start_latency', 'server', 'chat_first_token', 'at_least_15s', 'Compare warm and cold starts, context size, and model queue time.'],
  ['client_start_latency', 'client', 'chat_first_token', 'at_least_15s', 'Compare client and server first-token buckets to diagnose relay buffering.'],
  ['client_network', 'client', 'request', 'network', 'Reproduce the interrupted connection and check browser retry behavior.'],
  ['service_response', 'client', 'request', 'service', 'Check the host and HTTPS bridge when browsers receive service errors.'],
  ['browser_runtime', 'client', 'runtime_error', 'error', 'Reproduce the affected workspace actions in supported browsers.'],
  ['dictation', 'client', 'dictation', 'error', 'Exercise microphone permissions and compare browser and host dictation failures.'],
  ['workspace_load', 'server', 'workspace_load', 'error', 'Check that the host can read profile storage and load the workspace.']
]

export function createReview(data) {
  const findings = []
  for (const [id, source, event, match, recommendation] of checks) {
    const rows = data.counters.filter(row => row.source === source && row.event === event)
    const total = rows.reduce((sum, row) => sum + row.count, 0)
    const occurrences = rows.filter(row => row.outcome === match || row.latency === match)
      .reduce((sum, row) => sum + row.count, 0)
    if (occurrences >= 3) findings.push({ id, occurrences, total, recommendation })
  }
  findings.sort((a, b) => b.occurrences - a.occurrences)
  return { ...data, reviewedBy: 'rules', findings }
}

export async function prioritizeWithModel(review, { callModel, model, context, signal }) {
  const allowed = review.findings.map(item => item.id)
  if (!allowed.length) return review
  const format = {
    type: 'object', additionalProperties: false, required: ['priorities'],
    properties: { priorities: { type: 'array', minItems: allowed.length, maxItems: allowed.length,
      items: { type: 'string', enum: allowed } } }
  }
  try {
    const response = await callModel('/api/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({
        model, stream: false, think: false, keep_alive: '10m', format,
        options: { temperature: 0, num_ctx: context, num_predict: 200 },
        messages: [
          { role: 'system', content: 'Rank all listed Stillroom reliability findings by likely impact on the user experience. Return each id exactly once, highest priority first. Output only the requested JSON.' },
          { role: 'user', content: JSON.stringify(review.findings) }
        ]
      })
    })
    if (!response.ok) return review
    const { message } = await response.json()
    const result = JSON.parse(message.content)
    if (!Array.isArray(result?.priorities) || Object.keys(result).length !== 1) return review
    const priorities = result.priorities
    if (priorities.length !== allowed.length || new Set(priorities).size !== allowed.length ||
        priorities.some(id => !allowed.includes(id))) return review
    return { ...review, reviewedBy: 'local_model', findings: priorities.map(id => review.findings.find(item => item.id === id)) }
  } catch { return review }
}

export function scheduleAnalyticsReview({ analytics, reportFile, isIdle, callModel, model, context,
  now = () => new Date(), interval = 5 * 60_000 }) {
  let running = false
  let publishedThrough
  let activeModel

  async function refresh() {
    if (running) return
    running = true
    try {
      analytics.prune()
      if (!reportFile || !isIdle()) return
      if (publishedThrough === undefined) {
        publishedThrough = await readFile(reportFile, 'utf8').then(value => JSON.parse(value).through).catch(() => null)
      }
      const data = queryAnalytics(analytics.path, { now: now(), includeToday: false })
      if (publishedThrough === data.through || !isIdle()) return
      activeModel = new AbortController()
      const signal = AbortSignal.any([activeModel.signal, AbortSignal.timeout(30_000)])
      const report = await prioritizeWithModel(createReview(data), { callModel, model, context, signal })
      if (activeModel.signal.aborted) return
      const temporary = `${reportFile}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
        await rename(temporary, reportFile)
      } finally { await rm(temporary, { force: true }) }
      publishedThrough = data.through
    } catch { /* The next run retries storage errors without logging their contents. */ }
    finally {
      activeModel = undefined
      running = false
    }
  }

  const timer = setInterval(refresh, interval).unref()
  function cancel() { activeModel?.abort() }
  return { cancel, close() { clearInterval(timer); cancel() } }
}
