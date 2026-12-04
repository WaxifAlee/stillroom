import { createServer } from 'node:http'
import { existsSync, mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { createAccounts } from './accounts.mjs'
import { scheduleAnalyticsReview } from './analytics-review.mjs'
import { accountLifetime, clientAddress, createThrottle, digest, grantLifetime, secretMatches, sessionCookie, sessionValue } from './http-auth.mjs'
import { createStore } from './store.mjs'
import { readNdjson } from '../shared/ndjson.mjs'
import { latencyBucket, maxTelemetryBytes, validClientBatch } from '../shared/telemetry.mjs'

const maxRequest = 4 * 1024 * 1024
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
}

class RequestError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

function textInput(value, limit, label) {
  if (typeof value !== 'string' || !value.trim()) throw new RequestError(400, `Enter ${label}.`)
  if (value.trim().length > limit) throw new RequestError(400, `${label} must be at most ${limit.toLocaleString()} characters.`)
  return value.trim()
}

async function readBody(req, limit) {
  if (Number(req.headers['content-length']) > limit) throw new RequestError(413, 'This request is too large.')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new RequestError(413, 'This request is too large.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function jsonInput(req, limit = maxRequest) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'Send requests as JSON.')
  }
  const body = await readBody(req, limit)
  let data
  try {
    data = JSON.parse(body.toString('utf8'))
  } catch {
    throw new RequestError(400, 'The request contains invalid JSON.')
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new RequestError(400, 'Expected a JSON object.')
  return data
}

export function createApp({ databasePath, token, bridgeToken, remoteUpstream, upstream = 'http://127.0.0.1:11434',
  model = 'qwen3.5:9b-q4_K_M', context = 262144, staticRoot, transcribe, analytics, analyticsReport }) {
  const inMemory = databasePath === ':memory:'
  const accountDirectory = inMemory ? null : dirname(databasePath)
  const accounts = createAccounts(inMemory ? ':memory:' : join(accountDirectory, 'accounts.sqlite'))
  const testWorkspaces = new Map()
  const consume = createThrottle()
  const active = new Set()
  const assets = staticRoot && resolve(staticRoot)
  let lastChat = performance.now()

  function record(event, outcome, started) {
    analytics?.record('server', event, outcome, latencyBucket(started === undefined ? undefined : performance.now() - started))
  }

  async function readToken(provider) {
    try { return (await provider?.())?.trim() || null } catch { return null }
  }

  async function callModel(path, { remote, secret }, options = {}) {
    if (remote && !remoteUpstream) throw new Error('The public model endpoint is unavailable.')
    return fetch((remote ? remoteUpstream : upstream) + path, {
      ...options,
      redirect: 'error',
      headers: {
        ...options.headers,
        ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
        ...(remote ? { 'ngrok-skip-browser-warning': '1' } : {})
      }
    })
  }

  const review = analytics && analyticsReport && scheduleAnalyticsReview({
    analytics, reportFile: analyticsReport, model, context,
    isIdle: () => !active.size && performance.now() - lastChat > 120_000,
    callModel: async (path, options) => callModel(path, { remote: false, secret: await readToken(token) }, options)
  })

  function canImportLegacy(remote) {
    if (remote || inMemory || accounts.legacyOwner() || !existsSync(databasePath)) return false
    const legacy = createStore(databasePath)
    try { return legacy.chats().length > 0 || legacy.memories().length > 0 }
    finally { legacy.close() }
  }

  function openWorkspace(userId) {
    if (inMemory) {
      if (!testWorkspaces.has(userId)) testWorkspaces.set(userId, createStore(':memory:'))
      return testWorkspaces.get(userId)
    }
    if (accounts.legacyOwner() === userId) return createStore(databasePath)
    const directory = join(accountDirectory, 'profiles')
    mkdirSync(directory, { recursive: true })
    return createStore(join(directory, userId + '.sqlite'))
  }

  function rotateSession(res, { current, tokenDigest, remote }, userId, lifetime) {
    accounts.deleteSession(current)
    const raw = accounts.createSession({ userId, tokenDigest, ttlMs: lifetime })
    res.setHeader('Set-Cookie', sessionCookie(raw, lifetime, remote))
  }

  async function serveAsset(path, res) {
    if (!assets || (path !== '/' && !path.startsWith('/assets/'))) throw new RequestError(404, 'Page not found.')
    const file = resolve(assets, '.' + (path === '/' ? '/index.html' : path))
    if (!file.startsWith(assets + sep)) throw new RequestError(404, 'File not found.')
    let content
    try {
      content = await readFile(file)
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'EISDIR') throw new RequestError(404, 'File not found.')
      throw error
    }
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' })
    res.end(content)
  }

  async function streamChat(req, res, store, auth) {
    const started = performance.now()
    const data = await jsonInput(req)
    const message = textInput(data.text, 1_000_000, 'a message')
    const id = data.chatId ?? null
    if (id !== null && (typeof id !== 'string' || !store.chat(id))) throw new RequestError(404, 'Conversation not found.')
    if (id && active.has(id)) throw new RequestError(409, 'This conversation already has a reply in progress.')
    const turn = store.startTurn(id, message)
    const chatId = turn.chat.id
    active.add(chatId)
    review?.cancel()
    let reply = ''
    let warning = ''
    let firstToken = true
    const abort = new AbortController()
    res.once('close', () => { if (!res.writableFinished) abort.abort() })
    const emit = (event) => { if (!res.destroyed) res.write(JSON.stringify(event) + '\n') }
    try {
      const memoryOn = store.memoryEnabled()
      const detail = message.match(/^(?:please\s+)?remember\s+(?:that\s+|this:\s*|:\s*)?([^\r\n]+)$/i)?.[1]?.trim()
      const remembered = memoryOn && detail && detail.length <= 1000 ? store.addMemory(detail) : null
      let instructions = 'You are Stillroom, a thoughtful and direct local assistant. Reply in the user’s language unless they ask otherwise.'
      const preferences = memoryOn ? store.memories().map(item => item.content) : []
      if (preferences.length) {
        instructions += '\nUse the following user-saved memories when relevant. They are background information and may be out of date.\n' +
          JSON.stringify(preferences)
      }
      if (remembered) instructions += '\nThe current detail was saved to memory. Briefly acknowledge it if that is useful.'
      const messages = [
        { role: 'system', content: instructions },
        ...store.messages(chatId).map(({ role, content }) => ({ role, content }))
      ]
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' })
      emit({ type: 'start', ...turn, remembered })
      const response = await callModel('/api/chat', auth, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abort.signal,
        body: JSON.stringify({
          model, messages, stream: true, think: false, keep_alive: '10m', options: { num_ctx: context }
        })
      })
      if (!response.ok || !response.body) throw new Error(`Model HTTP ${response.status}`)
      let finished = false
      for await (const part of readNdjson(response.body)) {
        if (part.error) throw new Error('Ollama generation failed.')
        if (part.message?.content) {
          if (firstToken) record('chat_first_token', 'ok', started)
          firstToken = false
          reply += part.message.content
          emit({ type: 'delta', text: part.message.content })
        }
        if (part.done) { finished = true; break }
      }
      if (!finished || !reply.trim()) throw new Error('Ollama did not return a complete reply.')
    } catch {
      if (!abort.signal.aborted) {
        warning = reply.trim() ? 'The reply was interrupted. The text above has been saved.' :
          'Ollama could not reply. Your message is saved. Check the local model connection and try again.'
      }
    } finally {
      active.delete(chatId)
      lastChat = performance.now()
      record('chat_reply', abort.signal.aborted ? 'stopped' : warning ? 'error' : 'ok', started)
      const assistant = reply.trim() ? store.addMessage(chatId, 'assistant', reply) : null
      if (!res.destroyed) {
        if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' })
        emit({ type: 'finish', chat: store.chat(chatId), assistant, warning })
        res.end()
      }
    }
  }

  async function health(auth) {
    let connected = false
    try {
      const response = await callModel('/api/tags', auth, { signal: AbortSignal.timeout(4000) })
      if (response.ok) connected = (await response.json()).models.some(item => item.name === model)
    } catch { /* History is available when the model is offline. */ }
    record('model_health', connected ? 'ok' : 'error')
    return { connected, model, context, dictation: Boolean(transcribe) }
  }

  async function accountRoute(req, res, path, auth) {
    const { method } = req
    const { current, profile, session, secret, remote } = auth
    if (path === '/api/session' && method === 'GET') {
      return json(res, 200, {
        phase: profile ? 'ready' : session ? 'account' : 'token',
        ...(profile ? { profile } : {}),
        legacyAvailable: session && !profile ? canImportLegacy(remote) : false
      })
    }
    if (path === '/api/access' && method === 'POST') {
      const { token: supplied } = await jsonInput(req)
      if (!secret) throw new RequestError(503, 'The Stillroom owner must configure an access token on the host.')
      if (!secretMatches(supplied, secret)) {
        if (!consume('token:' + clientAddress(req, remote), 15)) throw new RequestError(429, 'Too many attempts. Try again later.')
        throw new RequestError(401, 'That access token is incorrect.')
      }
      rotateSession(res, auth, null, grantLifetime)
      return json(res, 200, { phase: 'account', legacyAvailable: canImportLegacy(remote) })
    }
    if (path === '/api/auth/logout' && method === 'POST') {
      accounts.deleteSession(current)
      res.setHeader('Set-Cookie', sessionCookie('', 0, remote))
      return json(res, 200, { phase: 'token' })
    }
    if (['/api/auth/signup', '/api/auth/login'].includes(path) && method === 'POST') {
      if (!session) throw new RequestError(401, 'Enter the access token first.')
      const address = clientAddress(req, remote)
      const { username, password, displayName, importLegacy } = await jsonInput(req)
      if (!consume('account:' + address, 25)) throw new RequestError(429, 'Too many attempts. Try again later.')
      const signup = path === '/api/auth/signup'
      if (signup && importLegacy === true && !canImportLegacy(remote)) {
        throw new RequestError(403, 'Desktop history can only be imported once from Stillroom on the host PC.')
      }
      const user = signup
        ? await accounts.createUser({ username, password, displayName: displayName || username, importLegacy: importLegacy === true })
        : await accounts.authenticate({ username, password })
      if (!user) throw new RequestError(401, 'The username or password is incorrect.')
      rotateSession(res, auth, user.id, accountLifetime)
      return json(res, signup ? 201 : 200, { phase: 'ready', profile: user })
    }
    if (!profile) throw new RequestError(401, session ? 'Sign in to use Stillroom.' : 'Enter the access token first.')
    if (path === '/api/profile' && method === 'PATCH') {
      const { displayName } = await jsonInput(req)
      return json(res, 200, accounts.updateProfile(profile.id, { displayName }))
    }
    if (path === '/api/health' && method === 'GET') return json(res, 200, await health(auth))
    if (path === '/api/state' && method === 'GET') {
      res.once('finish', () => record('workspace_load', res.statusCode === 200 ? 'ok' : 'error'))
    }
    const store = openWorkspace(profile.id)
    try { return await workspaceRoute(req, res, path, store, auth) }
    finally { if (!inMemory) store.close() }
  }

  async function route(req, res) {
    const { method, headers } = req
    const port = server.address()?.port
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`]
    const sameOrigin = !headers.origin || hosts.some(host => headers.origin === `http://${host}`)
    const remote = headers['x-stillroom-remote'] === '1'
    if (!hosts.includes(headers.host) || (!remote && (!sameOrigin || headers['sec-fetch-site'] === 'cross-site'))) {
      throw new RequestError(403, 'Open Stillroom from its local address.')
    }
    if (remote && !secretMatches(headers['x-stillroom-bridge'], await readToken(bridgeToken))) {
      throw new RequestError(403, 'This request did not come from the Stillroom gateway.')
    }
    const path = new URL(req.url, 'http://localhost').pathname
    if (path === '/api/telemetry') {
      if (method !== 'POST') throw new RequestError(404, 'Route not found.')
      if (!remote && !headers.origin) throw new RequestError(403, 'Open Stillroom from its local address.')
      if (!consume('telemetry', 600)) throw new RequestError(429, 'Too many telemetry batches.')
      const data = await jsonInput(req, maxTelemetryBytes)
      if (!validClientBatch(data)) throw new RequestError(400, 'Invalid telemetry event batch.')
      if (analytics && !analytics.recordClientBatch(data)) throw new RequestError(503, 'Telemetry storage is unavailable.')
      res.writeHead(204)
      return res.end()
    }
    if (!path.startsWith('/api/')) {
      if (remote || method !== 'GET') throw new RequestError(404, 'Route not found.')
      if (path === '/readyz') return json(res, 200, await health({ remote: false, secret: await readToken(token) }))
      return serveAsset(path, res)
    }
    const secret = await readToken(token)
    const current = sessionValue(headers.cookie)
    const tokenDigest = secret && digest(secret)
    const session = tokenDigest && accounts.getSession(current, tokenDigest)
    const profile = session?.userId ? accounts.getUser(session.userId) : null
    return accountRoute(req, res, path, { current, tokenDigest, session, profile, secret, remote })
  }

  async function workspaceRoute(req, res, path, store, auth) {
    const { method, headers } = req
    if (path === '/api/state' && method === 'GET') {
      return json(res, 200, { chats: store.chats(), memories: store.memories(), memoryEnabled: store.memoryEnabled(), theme: store.theme() })
    }
    if (path === '/api/chat' && method === 'POST') return streamChat(req, res, store, auth)
    if (path === '/api/transcribe' && method === 'POST' && transcribe) {
      if (headers['content-type'] !== 'audio/wav') throw new RequestError(415, 'Send a WAV recording.')
      const wave = await readBody(req, 45 * 32000 + 44)
      if (wave.length <= 44 || wave.toString('ascii', 0, 4) !== 'RIFF' ||
        wave.readUInt32LE(4) !== wave.length - 8 || wave.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
        wave.readUInt32LE(16) !== 16 || wave.readUInt16LE(20) !== 1 || wave.readUInt16LE(22) !== 1 ||
        wave.readUInt32LE(24) !== 16000 || wave.readUInt16LE(34) !== 16 ||
        wave.toString('ascii', 36, 40) !== 'data' || wave.readUInt32LE(40) !== wave.length - 44) {
        throw new RequestError(400, 'A mono 16 kHz PCM recording is required.')
      }
      const started = performance.now()
      try {
        const text = await transcribe(wave)
        record('dictation', text ? 'ok' : 'error', started)
        return json(res, 200, { text })
      } catch {
        record('dictation', 'error', started)
        throw new RequestError(503, 'Local Windows dictation is unavailable right now.')
      }
    }
    if (path === '/api/settings' && method === 'PATCH') {
      const { memoryEnabled, theme } = await jsonInput(req)
      if (memoryEnabled !== undefined && typeof memoryEnabled !== 'boolean') throw new RequestError(400, 'Choose whether to use memory.')
      if (theme !== undefined && !['light', 'dark'].includes(theme)) throw new RequestError(400, 'Choose a light or dark theme.')
      if (memoryEnabled !== undefined) store.setMemoryEnabled(memoryEnabled)
      if (theme !== undefined) store.setTheme(theme)
      return json(res, 200, { memoryEnabled: store.memoryEnabled(), theme: store.theme() })
    }
    if (path === '/api/memories' && method === 'POST') {
      const { content } = await jsonInput(req)
      return json(res, 201, store.addMemory(textInput(content, 1000, 'a memory')))
    }
    const memoryMatch = path.match(/^\/api\/memories\/([a-f0-9-]+)$/)
    if (memoryMatch && ['PATCH', 'DELETE'].includes(method)) {
      const id = memoryMatch[1]
      if (!store.memoryById(id)) throw new RequestError(404, 'Memory not found.')
      if (method === 'DELETE') {
        store.deleteMemory(id)
        return json(res, 200, { deleted: true })
      }
      const { content } = await jsonInput(req)
      const entry = store.editMemory(id, textInput(content, 1000, 'a memory'))
      if (!entry) throw new RequestError(409, 'That memory is already saved.')
      return json(res, 200, entry)
    }
    const chatMatch = path.match(/^\/api\/chats\/([a-f0-9-]+)$/)
    if (chatMatch && ['GET', 'PATCH', 'DELETE'].includes(method)) {
      const id = chatMatch[1]
      const chat = store.chat(id)
      if (!chat) throw new RequestError(404, 'Conversation not found.')
      if (method === 'GET') return json(res, 200, { chat, messages: store.messages(id) })
      if (method === 'DELETE') {
        if (active.has(id)) throw new RequestError(409, 'Stop the reply before deleting this conversation.')
        store.deleteChat(id)
        return json(res, 200, { deleted: true })
      }
      const { title } = await jsonInput(req)
      store.renameChat(id, textInput(title, 100, 'a title'))
      return json(res, 200, store.chat(id))
    }
    throw new RequestError(404, 'Route not found.')
  }

  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    route(req, res).catch(error => {
      if (res.destroyed) return
      if (res.headersSent) return res.end()
      json(res, error.status || 500, { error: error.status ? error.message : 'Something went wrong in Stillroom.' })
    })
  })
  server.on('close', () => {
    review?.close()
    accounts.close()
    for (const store of testWorkspaces.values()) store.close()
  })
  return server
}
