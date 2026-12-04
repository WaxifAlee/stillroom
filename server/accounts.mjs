import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'

const scryptAsync = promisify(scrypt)
const keyLength = 64
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 }
const dummySalt = randomBytes(16)
const dummyHash = randomBytes(keyLength)

function accountError(status, message) {
  return Object.assign(new Error(message), { status })
}

function normalizeUsername(value) {
  const username = typeof value === 'string' ? value.trim() : ''
  return /^[A-Za-z0-9_-]{3,32}$/u.test(username) ? username.toLowerCase() : null
}

function hasCharacterCount(value, minimum, maximum) {
  if (typeof value !== 'string' || value.length > maximum * 2 || !value.isWellFormed()) return false
  const count = [...value].length
  return count >= minimum && count <= maximum
}

function validateDisplayName(value) {
  const displayName = typeof value === 'string' ? value.trim() : ''
  if (!hasCharacterCount(displayName, 1, 60)) {
    throw accountError(400, 'Display name must be 1–60 characters.')
  }
  return displayName
}

function publicProfile(user) {
  if (!user) return null
  const { id, username, displayName } = user
  return { id, username, displayName }
}

function sessionHash(raw) {
  return createHash('sha256').update(raw).digest('hex')
}

function isSessionToken(raw) {
  return typeof raw === 'string' && raw.length === 64 && /^[0-9a-f]+$/u.test(raw)
}

export function createAccounts(databasePath) {
  const db = new DatabaseSync(databasePath)
  db.exec(`
    PRAGMA busy_timeout = 3000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY NOT NULL,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      displayName TEXT NOT NULL,
      passwordSalt BLOB NOT NULL,
      passwordHash BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      sessionHash TEXT PRIMARY KEY NOT NULL,
      userId TEXT REFERENCES users(id) ON DELETE CASCADE,
      tokenDigest TEXT NOT NULL,
      expiresAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_by_expiry ON sessions(expiresAt);
    CREATE TABLE IF NOT EXISTS legacy_owner (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      userId TEXT NOT NULL REFERENCES users(id)
    );
  `)

  const insertUser = db.prepare(`
    INSERT INTO users (id, username, displayName, passwordSalt, passwordHash)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(username) DO NOTHING
  `)
  const userByUsername = db.prepare(`
    SELECT id, username, displayName, passwordSalt, passwordHash FROM users WHERE username = ?
  `)
  const userById = db.prepare('SELECT id, username, displayName FROM users WHERE id = ?')
  const updateUser = db.prepare('UPDATE users SET displayName = ? WHERE id = ? RETURNING id, username, displayName')
  const claimLegacy = db.prepare('INSERT INTO legacy_owner (singleton, userId) VALUES (1, ?) ON CONFLICT(singleton) DO NOTHING')
  const legacyClaim = db.prepare('SELECT userId FROM legacy_owner WHERE singleton = 1')

  const insertSession = db.prepare('INSERT INTO sessions (sessionHash, userId, tokenDigest, expiresAt) VALUES (?, ?, ?, ?)')
  const sessionByHash = db.prepare('SELECT userId, tokenDigest, expiresAt FROM sessions WHERE sessionHash = ?')
  const removeSession = db.prepare('DELETE FROM sessions WHERE sessionHash = ?')
  const removeExpiredSessions = db.prepare('DELETE FROM sessions WHERE expiresAt <= ?')

  async function createUser(input) {
    const { password, importLegacy = false } = input ?? {}
    const username = normalizeUsername(input?.username)
    if (!username) throw accountError(400, 'Username must be 3–32 letters, numbers, underscores, or hyphens.')
    const displayName = validateDisplayName(input?.displayName)
    if (!hasCharacterCount(password, 12, 256)) throw accountError(400, 'Password must be 12–256 characters.')
    if (typeof importLegacy !== 'boolean') throw accountError(400, 'Legacy import must be selected explicitly.')

    const id = randomUUID()
    const salt = randomBytes(16)
    const hash = await scryptAsync(password, salt, keyLength, scryptOptions)

    db.exec('BEGIN IMMEDIATE')
    try {
      if (!insertUser.run(id, username, displayName, salt, hash).changes) {
        throw accountError(409, 'That username is already in use.')
      }
      if (importLegacy && !claimLegacy.run(id).changes) {
        throw accountError(409, 'The existing Stillroom data has already been claimed.')
      }
      db.exec('COMMIT')
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
    return { id, username, displayName }
  }

  async function authenticate(input) {
    const username = normalizeUsername(input?.username)
    const password = input?.password
    const validPassword = hasCharacterCount(password, 12, 256)
    const user = userByUsername.get(username ?? '')
    const hash = await scryptAsync(validPassword ? password : '', user?.passwordSalt ?? dummySalt, keyLength, scryptOptions)
    const matches = timingSafeEqual(hash, user?.passwordHash ?? dummyHash)
    return validPassword && matches ? publicProfile(user) : null
  }

  function getUser(id) {
    return typeof id === 'string' ? publicProfile(userById.get(id)) : null
  }

  function updateProfile(id, input) {
    const displayName = validateDisplayName(input?.displayName)
    return typeof id === 'string' ? publicProfile(updateUser.get(displayName, id)) : null
  }

  function createSession({ userId = null, tokenDigest, ttlMs }) {
    const now = Date.now()
    if (!Number.isSafeInteger(ttlMs)) throw new RangeError('Session lifetime must be an integer in milliseconds.')
    const expiresAt = now + ttlMs
    if (!Number.isSafeInteger(expiresAt)) throw new RangeError('Session expiry is out of range.')
    if (typeof tokenDigest !== 'string' || !tokenDigest) throw new TypeError('A token digest is required.')

    const raw = randomBytes(32).toString('hex')
    removeExpiredSessions.run(now)
    insertSession.run(sessionHash(raw), userId, tokenDigest, expiresAt)
    return raw
  }

  function getSession(raw, tokenDigest) {
    if (!isSessionToken(raw) || typeof tokenDigest !== 'string') return null
    const hash = sessionHash(raw)
    const session = sessionByHash.get(hash)
    if (!session) return null
    if (session.expiresAt <= Date.now() || session.tokenDigest !== tokenDigest) {
      removeSession.run(hash)
      return null
    }
    return { userId: session.userId, expiresAt: session.expiresAt }
  }

  function deleteSession(raw) {
    if (isSessionToken(raw)) removeSession.run(sessionHash(raw))
  }

  return {
    createUser,
    authenticate,
    getUser,
    updateProfile,
    createSession,
    getSession,
    deleteSession,
    legacyOwner: () => legacyClaim.get()?.userId ?? null,
    close: () => db.close(),
  }
}
