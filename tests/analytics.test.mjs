import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../server/app.mjs'
import { bridgeRequest } from '../api/bridge.js'

test('ingestion rejects free text and persists only daily counters across restarts', async (t) => {
  const { createAnalytics, queryAnalytics } = await import('../server/analytics.mjs')
  const directory = await mkdtemp(join(tmpdir(), 'stillroom-analytics-'))
  t.after(() => rm(directory, { recursive: true }))
  const database = join(directory, 'analytics.sqlite')
  const now = new Date('2026-12-05T13:44:12Z')
  const analytics = createAnalytics(database, { now: () => now })
  const model = createServer((_req, res) => res.writeHead(502).end())
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => model.close(resolve)))
  const app = createApp({ databasePath: ':memory:', analytics, token: () => 'secret-token',
    upstream: `http://127.0.0.1:${model.address().port}` })
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => app.close(resolve)))
  const origin = `http://127.0.0.1:${app.address().port}`
  const report = (body, from = origin) => fetch(origin + '/api/telemetry', {
    method: 'POST', headers: { Origin: from, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  })
  const event = { event: 'chat_reply', outcome: 'ok', latency: 'under_5s' }
  assert.equal((await report({ events: [event] }, 'https://other.example')).status, 403)
  assert.equal((await report({ events: [event], email: 'alice@example.com' })).status, 400)
  assert.equal((await report({ events: [event, { ...event, event: 'secret prompt' }] })).status, 400)
  assert.equal((await report({ events: [{ ...event, latency: 4123.487 }] })).status, 400)
  assert.equal((await report({ events: [{ ...event, outcome: 'ok', latency: 'under_5s', url: 'https://private.example' }] })).status, 400)
  assert.equal((await report({ events: Array(17).fill(event) })).status, 400)
  assert.equal((await report({ events: [event], extra: 'x'.repeat(2200) })).status, 413)
  assert.equal((await report({ events: [event, event] })).status, 204)
  assert.equal((await fetch(origin + '/api/telemetry')).status, 404)
  assert.equal((await fetch(origin + '/readyz')).status, 200)
  analytics.close()

  const rows = queryAnalytics(database, { now, days: 1 }).counters
  assert.deepEqual(rows, [
    { day: '2026-12-05', source: 'client', event: 'chat_reply', outcome: 'ok', latency: 'under_5s', count: 2 },
    { day: '2026-12-05', source: 'server', event: 'model_health', outcome: 'error', latency: 'none', count: 1 }
  ])
  const db = new DatabaseSync(database, { readOnly: true })
  try {
    assert.deepEqual(db.prepare('PRAGMA table_info(telemetry_daily)').all().map(row => row.name),
      ['day', 'source', 'event', 'outcome', 'latency', 'count'])
  } finally { db.close() }
})

test('retention removes expired rows and analytics priorities reject arbitrary model output', async (t) => {
  const { createAnalytics, queryAnalytics } = await import('../server/analytics.mjs')
  const { createReview, prioritizeWithModel } = await import('../server/analytics-review.mjs')
  const directory = await mkdtemp(join(tmpdir(), 'stillroom-analytics-review-'))
  t.after(() => rm(directory, { recursive: true }))
  const path = join(directory, 'analytics.sqlite')
  let now = new Date('2026-11-05T02:13:00Z')
  const analytics = createAnalytics(path, { now: () => now })
  analytics.record('server', 'service_start', 'ok')
  now = new Date('2026-12-04T02:13:00Z')
  for (let attempt = 0; attempt < 4; attempt++) {
    analytics.record('server', 'chat_reply', 'error', 'under_5s')
    analytics.record('client', 'request', 'network')
  }
  now = new Date('2026-12-05T02:13:00Z')
  analytics.prune()
  analytics.close()
  const data = queryAnalytics(path, { now, days: 7, includeToday: false })
  assert.equal(data.through, '2026-12-04')
  assert.ok(queryAnalytics(path, { now, days: 31 }).counters.every(row => row.day === '2026-12-04'))
  const review = createReview(data)
  assert.deepEqual(new Set(review.findings.map(item => item.id)), new Set(['model_replies', 'client_network']))
  const model = async (route, { body }) => {
    assert.equal(route, '/api/chat')
    assert.deepEqual(JSON.parse(body).format.properties.priorities.items.enum, review.findings.map(item => item.id))
    return Response.json({ message: { content: JSON.stringify({ priorities: ['client_network', 'invented@example.com'] }) } })
  }
  assert.deepEqual(await prioritizeWithModel(review, { model: 'local-model', context: 32768, callModel: model }), review)
  const ranked = await prioritizeWithModel(review, {
    model: 'local-model', context: 32768,
    callModel: async () => Response.json({ message: { content: '{"priorities":["client_network","model_replies"]}' } })
  })
  assert.equal(ranked.reviewedBy, 'local_model')
  assert.equal(ranked.findings[0].id, 'client_network')
})

test('the public telemetry bridge forwards no identifying headers', async () => {
  const request = new Request('https://chat.example/api/telemetry', {
    method: 'POST', body: JSON.stringify({ events: [{ event: 'page_ready', outcome: 'ok', latency: 'none' }] }),
    headers: {
      Origin: 'https://chat.example', 'Content-Type': 'application/json', Cookie: 'secret-session',
      Authorization: 'Bearer secret', 'X-Vercel-Forwarded-For': '192.0.2.10', 'User-Agent': 'custom-client'
    }
  })
  const result = await bridgeRequest(request, {
    STILLROOM_NGROK_URL: 'https://relay.example', STILLROOM_BRIDGE_TOKEN: 'bridge-secret'
  }, async (_url, { headers, body }) => {
    assert.deepEqual([...headers.keys()], ['content-type', 'ngrok-skip-browser-warning', 'x-stillroom-bridge'])
    assert.deepEqual(await new Response(body).json(), { events: [{ event: 'page_ready', outcome: 'ok', latency: 'none' }] })
    return new Response(null, { status: 204, headers: { 'Set-Cookie': 'stillroom_session=test; Secure; HttpOnly' } })
  })
  assert.equal(result.status, 204)
  assert.equal(result.headers.has('set-cookie'), false)
})

test('the public bridge discards invalid events before they reach ngrok', async () => {
  const request = new Request('https://chat.example/api/telemetry', {
    method: 'POST', body: JSON.stringify({ events: [{ event: 'page_ready', outcome: 'ok', latency: 'none',
      detail: 'alice@example.com' }] }),
    headers: { Origin: 'https://chat.example', 'Content-Type': 'application/json' }
  })
  let forwarded = false
  const result = await bridgeRequest(request, {
    STILLROOM_NGROK_URL: 'https://relay.example', STILLROOM_BRIDGE_TOKEN: 'bridge-secret'
  }, async () => {
    forwarded = true
    return new Response(null, { status: 204 })
  })
  assert.equal(result.status, 400)
  assert.equal(forwarded, false)
})

test('the scheduled report waits for an idle model and writes one review per completed window', async (t) => {
  const { createAnalytics } = await import('../server/analytics.mjs')
  const { scheduleAnalyticsReview } = await import('../server/analytics-review.mjs')
  const directory = await mkdtemp(join(tmpdir(), 'stillroom-analytics-schedule-'))
  const collectionDay = new Date('2026-12-04T02:13:00Z')
  const now = new Date('2026-12-05T02:13:00Z')
  const analytics = createAnalytics(join(directory, 'analytics.sqlite'), { now: () => collectionDay })
  for (let i = 0; i < 4; i++) analytics.record('client', 'request', 'network')
  const reportFile = join(directory, 'analytics-report.json')
  let modelCalls = 0
  let idle = false
  const scheduler = scheduleAnalyticsReview({ analytics, reportFile, interval: 15, now: () => now,
    isIdle: () => idle, model: 'local-model', context: 32768,
    callModel: async (_route, { body }) => {
      assert.match(JSON.parse(body).messages[1].content, /client_network/)
      modelCalls++
      return Response.json({ message: { content: '{"priorities":["client_network"]}' } })
    } })
  t.after(async () => {
    scheduler.close()
    analytics.close()
    await rm(directory, { recursive: true })
  })
  await delay(35)
  assert.equal(modelCalls, 0)
  idle = true
  let report
  for (let attempt = 0; attempt < 75 && !report; attempt++) {
    await delay(20)
    try { report = JSON.parse(await readFile(reportFile, 'utf8')) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  assert.equal(report?.through, '2026-12-04')
  assert.equal(report.reviewedBy, 'local_model')
  await delay(45)
  assert.equal(modelCalls, 1)
})

test('the browser sends only validated events and omits credentials', async () => {
  const { createTelemetry } = await import('../src/telemetry.js')
  const calls = []
  const telemetry = createTelemetry({
    send: async (url, options) => {
      calls.push({ url, options })
      return calls.length === 1 ? new Response(null, { status: 503 }) : new Response(null, { status: 204 })
    }, online: () => true
  })
  telemetry.record('chat_reply', 'secret content', 1100)
  telemetry.record('secret@example.com', 'ok')
  telemetry.record('chat_reply', 'ok', 1100)
  await telemetry.flush()
  await telemetry.flush()
  await telemetry.flush()
  assert.equal(calls.length, 2)
  for (const { url, options } of calls) {
    assert.equal(url, '/api/telemetry')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.deepEqual(JSON.parse(options.body), { events: [{ event: 'chat_reply', outcome: 'ok', latency: 'under_5s' }] })
  }
})
