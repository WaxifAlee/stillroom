import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { createStore } from './store.mjs'
import { readNdjson } from '../shared/ndjson.mjs'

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

async function jsonInput(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'Send requests as JSON.')
  }
  const body = await readBody(req, maxRequest)
  let data
  try {
    data = JSON.parse(body.toString('utf8'))
  } catch {
    throw new RequestError(400, 'The request contains invalid JSON.')
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new RequestError(400, 'Expected a JSON object.')
  return data
}

export function createApp({ databasePath, token, upstream = 'http://127.0.0.1:11434',
  model = 'qwen3.5:9b-q4_K_M', context = 262144, staticRoot, transcribe }) {
  const store = createStore(databasePath)
  const active = new Set()
  const assets = staticRoot && resolve(staticRoot)

  async function callModel(path, options = {}) {
    const secret = token && await token()
    return fetch(upstream + path, {
      ...options,
      redirect: 'error',
      headers: { ...options.headers, ...(secret ? { Authorization: `Bearer ${secret}` } : {}) }
    })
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

  async function streamChat(req, res) {
    const data = await jsonInput(req)
    const message = textInput(data.text, 1_000_000, 'a message')
    const id = data.chatId ?? null
    if (id !== null && (typeof id !== 'string' || !store.chat(id))) throw new RequestError(404, 'Conversation not found.')
    if (id && active.has(id)) throw new RequestError(409, 'This conversation already has a reply in progress.')
    const turn = store.startTurn(id, message)
    const chatId = turn.chat.id
    active.add(chatId)
    let reply = ''
    let warning = ''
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
      const response = await callModel('/api/chat', {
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
      const assistant = reply.trim() ? store.addMessage(chatId, 'assistant', reply) : null
      if (!res.destroyed) {
        if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' })
        emit({ type: 'finish', chat: store.chat(chatId), assistant, warning })
        res.end()
      }
    }
  }

  async function route(req, res) {
    const { method, headers } = req
    const port = server.address()?.port
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`]
    const sameOrigin = !headers.origin || hosts.some(host => headers.origin === `http://${host}`)
    if (!hosts.includes(headers.host) || !sameOrigin || headers['sec-fetch-site'] === 'cross-site') {
      throw new RequestError(403, 'Open Stillroom from its local address.')
    }
    const path = new URL(req.url, 'http://localhost').pathname
    if (path === '/api/state' && method === 'GET') {
      return json(res, 200, { chats: store.chats(), memories: store.memories(), memoryEnabled: store.memoryEnabled() })
    }
    if (path === '/api/health' && method === 'GET') {
      let connected = false
      try {
        const response = await callModel('/api/tags', { signal: AbortSignal.timeout(4000) })
        if (response.ok) connected = (await response.json()).models.some(item => item.name === model)
      } catch { /* An offline model does not prevent access to saved chats. */ }
      return json(res, 200, { connected, model, context, dictation: Boolean(transcribe) })
    }
    if (path === '/api/chat' && method === 'POST') return streamChat(req, res)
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
      try {
        return json(res, 200, { text: await transcribe(wave) })
      } catch {
        throw new RequestError(503, 'Local Windows dictation is unavailable right now.')
      }
    }
    if (path === '/api/settings' && method === 'PATCH') {
      const { memoryEnabled } = await jsonInput(req)
      if (typeof memoryEnabled !== 'boolean') throw new RequestError(400, 'Choose whether to use memory.')
      store.setMemoryEnabled(memoryEnabled)
      return json(res, 200, { memoryEnabled })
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
    if (method === 'GET') return serveAsset(path, res)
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
  server.on('close', store.close)
  return server
}
