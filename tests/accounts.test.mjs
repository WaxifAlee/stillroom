import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createAccounts } from '../server/accounts.mjs'

const password = 'correct-horse-battery-staple'

async function storagePath(t) {
  const directory = await mkdtemp(join(tmpdir(), 'stillroom-accounts-'))
  return { path: join(directory, 'accounts.sqlite'), remove: () => rm(directory, { recursive: true }) }
}

test('local credentials identify distinct profiles and accept a normalized username', async (t) => {
  const { path, remove } = await storagePath(t)
  const accounts = createAccounts(path)
  const db = new DatabaseSync(path, { readOnly: true })
  t.after(async () => {
    db.close()
    accounts.close()
    await remove()
  })

  const alice = await accounts.createUser({ username: '  Alice_1 ', displayName: ' Alice ', password })
  const robin = await accounts.createUser({ username: 'robin', displayName: 'Robin', password })
  assert.notEqual(alice.id, robin.id)
  assert.deepEqual(alice, { id: alice.id, username: 'alice_1', displayName: 'Alice' })
  assert.deepEqual(await accounts.authenticate({ username: '  ALICE_1 ', password }), alice)
  assert.deepEqual(await accounts.authenticate({ username: 'robin', password }), robin)
  assert.equal(await accounts.authenticate({ username: 'alice_1', password: `${password}!` }), null)
  assert.equal(await accounts.authenticate({ username: 'unregistered', password }), null)
  await assert.rejects(accounts.createUser({ username: 'ALICE_1', displayName: 'Other Alice', password }), { status: 409 })

  const credentials = db.prepare('SELECT passwordSalt, passwordHash FROM users ORDER BY username').all()
  assert.notDeepEqual(credentials[0].passwordSalt, credentials[1].passwordSalt)
  assert.notDeepEqual(credentials[0].passwordHash, credentials[1].passwordHash)
  assert.notEqual(Buffer.from(credentials[0].passwordHash).toString(), password)

  const edited = { ...alice, displayName: 'Alice Updated' }
  assert.deepEqual(accounts.updateProfile(alice.id, { displayName: ' Alice Updated ' }), edited)
  assert.deepEqual(accounts.getUser(alice.id), edited)
  assert.deepEqual(accounts.getUser(robin.id), robin)
  assert.equal(accounts.getUser('missing'), null)
})

test('account creation and profile updates reject invalid input', async (t) => {
  const accounts = createAccounts(':memory:')
  t.after(() => accounts.close())
  const valid = { username: 'robin', displayName: 'Robin', password }
  for (const invalid of [
    { username: 'ab' },
    { username: 'a'.repeat(33) },
    { username: 'étoile' },
    { username: 'has space' },
    { displayName: ' ' },
    { displayName: 'a'.repeat(61) },
    { password: 'a'.repeat(11) },
    { password: 'a'.repeat(257) },
    { importLegacy: 'true' },
  ]) {
    await assert.rejects(accounts.createUser({ ...valid, ...invalid }), { status: 400 })
  }
  const profile = await accounts.createUser(valid)
  assert.throws(() => accounts.updateProfile(profile.id, { displayName: ' ' }), { status: 400 })
  assert.deepEqual(accounts.getUser(profile.id), profile)
})

test('opaque session identifiers are stored as digests and can be revoked', async (t) => {
  const { path, remove } = await storagePath(t)
  const accounts = createAccounts(path)
  const db = new DatabaseSync(path, { readOnly: true })
  t.after(async () => {
    db.close()
    accounts.close()
    await remove()
  })
  const profile = await accounts.createUser({ username: 'robin', displayName: 'Robin', password })
  const tokenDigest = 'active-token-digest'
  const raw = accounts.createSession({ userId: profile.id, tokenDigest, ttlMs: 60_000 })
  const guest = accounts.createSession({ tokenDigest, ttlMs: 60_000 })
  assert.match(raw, /^[0-9a-f]{64}$/u)
  assert.match(guest, /^[0-9a-f]{64}$/u)
  assert.notEqual(raw, guest)
  const stored = db.prepare('SELECT sessionHash, expiresAt FROM sessions WHERE userId = ?').get(profile.id)
  assert.equal(stored.sessionHash, createHash('sha256').update(raw).digest('hex'))
  assert.deepEqual(accounts.getSession(raw, tokenDigest), { userId: profile.id, expiresAt: stored.expiresAt })
  assert.equal(accounts.getSession(guest, tokenDigest).userId, null)
  assert.equal(accounts.getSession(stored.sessionHash, tokenDigest), null)
  accounts.deleteSession(raw)
  assert.equal(accounts.getSession(raw, tokenDigest), null)
  assert.equal(accounts.getSession(guest, tokenDigest).userId, null)
})

test('sessions expire at their deadline and reject a rotated token digest', (t) => {
  const accounts = createAccounts(':memory:')
  t.after(() => accounts.close())
  const now = 1_700_000_000_000
  t.mock.timers.enable({ apis: ['Date'], now })
  const firstDigest = 'first-token-digest'
  const secondDigest = 'second-token-digest'
  const first = accounts.createSession({ tokenDigest: firstDigest, ttlMs: 5_000 })
  assert.deepEqual(accounts.getSession(first, firstDigest), { userId: null, expiresAt: now + 5_000 })
  assert.equal(accounts.getSession(first, secondDigest), null)
  assert.equal(accounts.getSession(first, firstDigest), null)

  const second = accounts.createSession({ tokenDigest: secondDigest, ttlMs: 5_000 })
  t.mock.timers.tick(4_999)
  assert.deepEqual(accounts.getSession(second, secondDigest), { userId: null, expiresAt: now + 5_000 })
  t.mock.timers.tick(1)
  assert.equal(accounts.getSession(second, secondDigest), null)

  const expired = accounts.createSession({ tokenDigest: secondDigest, ttlMs: 0 })
  assert.equal(accounts.getSession(expired, secondDigest), null)
})

test('two account writers can claim legacy storage only once', async (t) => {
  const { path, remove } = await storagePath(t)
  const first = createAccounts(path)
  const second = createAccounts(path)
  t.after(async () => {
    second.close()
    first.close()
    await remove()
  })
  await first.createUser({ username: 'regular', displayName: 'Regular', password })
  assert.equal(first.legacyOwner(), null)

  const candidates = [
    { username: 'alice', displayName: 'Alice', password, importLegacy: true },
    { username: 'robin', displayName: 'Robin', password, importLegacy: true },
  ]
  const results = await Promise.allSettled([first.createUser(candidates[0]), second.createUser(candidates[1])])
  const successes = results.filter(result => result.status === 'fulfilled')
  const failures = results.filter(result => result.status === 'rejected')
  assert.equal(successes.length, 1)
  assert.equal(failures.length, 1)
  assert.equal(failures[0].reason.status, 409)
  assert.equal(first.legacyOwner(), successes[0].value.id)
  assert.equal(second.legacyOwner(), successes[0].value.id)

  const losingCandidate = candidates.find(candidate => candidate.username !== successes[0].value.username)
  assert.equal(await first.authenticate(losingCandidate), null)
  const newProfile = await second.createUser({ ...losingCandidate, importLegacy: false })
  assert.equal(newProfile.username, losingCandidate.username)
  assert.equal(second.legacyOwner(), successes[0].value.id)
})
