import { createHash, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'

const cookieName = 'stillroom_session'
export const grantLifetime = 30 * 60 * 1000
export const accountLifetime = 14 * 24 * 60 * 60 * 1000

export function digest(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function secretMatches(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected || provided.length > 512) return false
  return timingSafeEqual(Buffer.from(digest(provided), 'hex'), Buffer.from(digest(expected), 'hex'))
}

export function sessionCookie(value, maxAgeMs, secure) {
  return `${cookieName}=${value}; Path=/api; Max-Age=${Math.floor(maxAgeMs / 1000)}; HttpOnly; SameSite=Strict` +
    (secure ? '; Secure' : '')
}

export function sessionValue(header) {
  const pairs = (header || '').split(';').map(value => value.trimStart())
  const prefix = cookieName + '='
  return pairs.find(value => value.startsWith(prefix))?.slice(prefix.length)
}

export function clientAddress(req, remote) {
  const trusted = req.headers['x-stillroom-client-ip']
  return remote ? (typeof trusted === 'string' && isIP(trusted) ? trusted : 'relay') : req.socket.remoteAddress
}

export function createThrottle() {
  const limits = new Map()
  return (key, max) => {
    const now = Date.now()
    if (limits.size > 1000) {
      for (const [id, row] of limits) if (row.expires <= now) limits.delete(id)
      if (!limits.has(key) && limits.size > 4000) return false
    }
    let row = limits.get(key)
    if (!row || row.expires <= now) row = { count: 0, expires: now + 15 * 60 * 1000 }
    if (row.count >= max) return false
    row.count++
    limits.set(key, row)
    return true
  }
}
