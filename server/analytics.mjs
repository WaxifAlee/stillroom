import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isTelemetryEvent, validClientBatch } from '../shared/telemetry.mjs'

const dayMs = 24 * 60 * 60 * 1000
export const retentionDays = 30

export function stillroomDataDirectory(env = process.env) {
  return env.STILLROOM_DATA_DIR || join(env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'Stillroom')
}

function utcDay(date, offset = 0) {
  return new Date(date.getTime() + offset * dayMs).toISOString().slice(0, 10)
}

export function createAnalytics(path, { now = () => new Date() } = {}) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS telemetry_daily (
      day TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('client', 'server')),
      event TEXT NOT NULL,
      outcome TEXT NOT NULL,
      latency TEXT NOT NULL,
      count INTEGER NOT NULL CHECK (count > 0),
      PRIMARY KEY (day, source, event, outcome, latency)
    ) STRICT;
  `)
  const increment = db.prepare(`
    INSERT INTO telemetry_daily VALUES (?, ?, ?, ?, ?, 1)
    ON CONFLICT (day, source, event, outcome, latency) DO UPDATE SET count = count + 1
  `)
  const expire = db.prepare('DELETE FROM telemetry_daily WHERE day < ?')

  function record(source, event, outcome, latency = 'none') {
    if (!isTelemetryEvent(source, { event, outcome, latency })) return
    try { increment.run(utcDay(now()), source, event, outcome, latency) }
    catch { /* Telemetry must never interrupt the workspace. */ }
  }

  function recordClientBatch(batch) {
    if (!validClientBatch(batch)) return false
    let transaction = false
    try {
      const day = utcDay(now())
      db.exec('BEGIN IMMEDIATE')
      transaction = true
      for (const { event, outcome, latency } of batch.events) increment.run(day, 'client', event, outcome, latency)
      db.exec('COMMIT')
      return true
    } catch {
      if (transaction) db.exec('ROLLBACK')
      return false
    }
  }

  function prune() { expire.run(utcDay(now(), 1 - retentionDays)) }
  return { path, record, recordClientBatch, prune, close: () => db.close() }
}

export function queryAnalytics(path, { now = new Date(), days = 7, includeToday = true } = {}) {
  const offset = includeToday ? 0 : -1
  const from = utcDay(now, offset - days + 1)
  const through = utcDay(now, offset)
  const db = new DatabaseSync(path, { readOnly: true, timeout: 1000 })
  try {
    const counters = db.prepare(`
      SELECT day, source, event, outcome, latency, count FROM telemetry_daily
      WHERE day BETWEEN ? AND ? ORDER BY day, source, event, outcome, latency
    `).all(from, through).map(row => ({ ...row }))
    return { schema: 1, from, through, counters }
  } finally { db.close() }
}
