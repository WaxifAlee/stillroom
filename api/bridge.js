import { isIP } from 'node:net'
import { maxTelemetryBytes, validClientBatch } from '../shared/telemetry.mjs'

const methodsByPath = new Map([
  ['/api/session', ['GET']],
  ['/api/state', ['GET']],
  ['/api/health', ['GET']],
  ['/api/access', ['POST']],
  ['/api/auth/login', ['POST']],
  ['/api/auth/signup', ['POST']],
  ['/api/auth/logout', ['POST']],
  ['/api/chat', ['POST']],
  ['/api/memories', ['POST']],
  ['/api/transcribe', ['POST']],
  ['/api/telemetry', ['POST']],
  ['/api/profile', ['PATCH']],
  ['/api/settings', ['PATCH']]
])
const itemPath = /^\/api\/(chats|memories)\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const itemMethods = { chats: ['GET', 'PATCH', 'DELETE'], memories: ['PATCH', 'DELETE'] }
const baseHeaders = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
const responseTypes = ['application/json', 'application/x-ndjson']

function errorResponse(status, error, headers = {}) {
  return Response.json({ error }, { status, headers: { ...baseHeaders, ...headers } })
}

function httpsOrigin(value) {
  if (!/^https:\/\/[^/?#@\\\s]+\/?$/.test(value ?? '')) return null
  return URL.parse(value)?.origin ?? null
}

function isSessionCookie(value) {
  const [cookie, ...parts] = value.split(';')
  const attributes = parts.map((part) => part.trim().toLowerCase())
  return cookie.trim().startsWith('stillroom_session=') &&
    attributes.includes('secure') && attributes.includes('httponly') &&
    !attributes.some((attribute) => /^domain(?:\s*=|$)/.test(attribute))
}

async function readTelemetry(request) {
  const reader = request.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = ''
  let bytes = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return JSON.parse(text + decoder.decode())
      bytes += value.byteLength
      if (bytes > maxTelemetryBytes) return null
      text += decoder.decode(value, { stream: true })
    }
  } finally { void reader.cancel().catch(() => {}) }
}

export async function bridgeRequest(request, env = process.env, fetchUpstream = fetch) {
  const requestUrl = new URL(request.url)
  let path = requestUrl.pathname
  if (path === '/api/bridge') {
    const route = requestUrl.searchParams.getAll('__stillroom_route')
    path = route.length === 1 ? `/api/${route[0]}` : ''
  }

  const collection = path.match(itemPath)?.[1]
  const methods = methodsByPath.get(path) ?? itemMethods[collection]
  if (!methods) return errorResponse(404, 'Stillroom API endpoint not found.')

  const { method } = request
  if (!methods.includes(method)) {
    return errorResponse(405, 'This method is unavailable for the endpoint.', { Allow: methods.join(', ') })
  }

  // The Vercel Node adapter can reconstruct an HTTPS request URL with an HTTP scheme.
  const publicOrigin = new URL(`https://${requestUrl.host}`).origin
  const origin = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')
  if ((origin !== null && origin !== publicOrigin) || (method !== 'GET' && origin !== publicOrigin) ||
      (site !== null && site !== 'same-origin' && !(site === 'none' && method === 'GET'))) {
    return errorResponse(403, 'Only the Stillroom site can make this request.')
  }

  const upstreamOrigin = httpsOrigin(env.STILLROOM_NGROK_URL)
  const token = env.STILLROOM_BRIDGE_TOKEN
  if (!upstreamOrigin || !/^[\x21-\x7e]+$/.test(token ?? '')) {
    return errorResponse(503, 'The Stillroom bridge is unavailable.')
  }

  const headers = new Headers({ 'X-Stillroom-Bridge': token, 'ngrok-skip-browser-warning': '1' })
  const telemetry = path === '/api/telemetry'
  let payload = request.body
  if (telemetry) {
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return errorResponse(415, 'Send telemetry as JSON.')
    }
    if (Number(request.headers.get('content-length')) > maxTelemetryBytes) {
      return errorResponse(413, 'Telemetry is too large.')
    }
    const data = payload && await readTelemetry(request).catch(() => null)
    if (!validClientBatch(data)) return errorResponse(400, 'Invalid telemetry event batch.')
    payload = JSON.stringify(data)
    headers.set('Content-Type', 'application/json')
  } else {
    for (const name of ['cookie', 'authorization', 'content-type']) {
      const value = request.headers.get(name)
      if (value !== null) headers.set(name, value)
    }
    const clientIp = request.headers.get('x-vercel-forwarded-for')
    if (clientIp && clientIp.length <= 45 && !clientIp.includes('%') && isIP(clientIp)) {
      headers.set('X-Stillroom-Client-IP', clientIp)
    }
  }

  let upstream
  try {
    upstream = await fetchUpstream(new URL(`/_stillroom${path}`, upstreamOrigin), {
      method,
      headers,
      body: payload,
      duplex: 'half',
      redirect: 'manual',
      signal: request.signal
    })
  } catch {
    return errorResponse(502, 'Stillroom could not reach its server.')
  }

  const { status, body } = upstream
  if (status < 200 || status >= 600 || (status >= 300 && status < 400)) {
    void body?.cancel().catch(() => {})
    return errorResponse(502, 'The Stillroom server returned an unexpected response.')
  }

  const responseHeaders = new Headers(baseHeaders)
  if (body) {
    const mediaType = upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (!responseTypes.includes(mediaType)) {
      void body.cancel().catch(() => {})
      return errorResponse(status >= 400 ? status : 502, 'The Stillroom server returned an unexpected response.')
    }
    responseHeaders.set('Content-Type', `${mediaType}; charset=utf-8`)
  }
  if (!telemetry) {
    for (const cookie of upstream.headers.getSetCookie()) {
      if (isSessionCookie(cookie)) responseHeaders.append('Set-Cookie', cookie)
    }
  }
  return new Response(body, { status, headers: responseHeaders })
}

export default {
  fetch(request) {
    return bridgeRequest(request)
  }
}
