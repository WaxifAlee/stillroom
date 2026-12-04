import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import bridge, { bridgeRequest } from '../api/bridge.js'

const publicOrigin = 'https://stillroom.example'
const env = {
  STILLROOM_NGROK_URL: 'https://tunnel.example/',
  STILLROOM_BRIDGE_TOKEN: 'mock-bridge-secret'
}
const sameOrigin = { Origin: publicOrigin, 'Sec-Fetch-Site': 'same-origin' }
const id = '40ea5c4c-9103-48df-80ca-56866f58a012'

function request(path, method = 'GET', headers = {}, body) {
  return new Request(publicOrigin + path, { method, headers, body })
}

function backend(contents = {}, status = 200) {
  return Response.json(contents, { status })
}

test('Vercel invokes the Node web handler after rewriting the public API path', async () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
  assert.equal(config.framework, 'vite')
  assert.equal(config.outputDirectory, 'dist')
  assert.equal(typeof bridge.fetch, 'function')

  const { routes } = config
  const matchingRoute = (path) => {
    const url = new URL(path, publicOrigin)
    return routes.find(({ src, has, continue: pass }) => !pass && src && new RegExp(src).test(url.pathname) &&
      (!has || has.every(({ type, key }) => type === 'query' && url.searchParams.has(key))))
  }
  assert.equal(matchingRoute('/api/bridge').status, 404)
  assert.equal(matchingRoute('/api/bridge.js').status, 404)
  assert.equal(matchingRoute('/api/health?__stillroom_route=state').status, 404)
  assert.equal(matchingRoute('/api/auth%2flogin').status, 404)
  const publicPath = `/api/chats/${id}`
  const rewrite = matchingRoute(publicPath)
  const dispatchedPath = publicPath.replace(new RegExp(rewrite.src), rewrite.dest)
  const result = await bridgeRequest(request(dispatchedPath), env, async (url) => {
    assert.equal(url.href, `https://tunnel.example/_stillroom${publicPath}`)
    return backend()
  })
  assert.equal(result.status, 200)
  const policy = routes.find((route) => route.headers?.['Content-Security-Policy']).headers['Content-Security-Policy']
  assert.match(policy, /(?:^|; )connect-src 'self'(?:;|$)/)
  assert.match(policy, /(?:^|; )frame-ancestors 'none'(?:;|$)/)
})

test('forwards only authorized headers and preserves a binary request body', async () => {
  const bytes = new Uint8Array([0, 127, 128, 255])
  const client = request('/api/transcribe?target=elsewhere', 'POST', {
    ...sameOrigin,
    Cookie: 'stillroom_session=mock',
    Authorization: 'Bearer mock-client',
    'Content-Type': 'audio/wav',
    'X-Stillroom-Bridge': 'user-value',
    'X-Stillroom-Client-IP': '198.51.100.20',
    'ngrok-skip-browser-warning': 'user-value',
    'X-Vercel-Forwarded-For': '2001:db8::10',
    'X-Forwarded-For': '198.51.100.30',
    'X-Forwarded-Host': 'elsewhere.example',
    Forwarded: 'for=198.51.100.40'
  }, bytes)

  const result = await bridgeRequest(client, env, async (url, options) => {
    assert.equal(url.href, 'https://tunnel.example/_stillroom/api/transcribe')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.signal, client.signal)
    assert.equal(options.method, 'POST')
    assert.deepEqual(Object.fromEntries(options.headers), {
      authorization: 'Bearer mock-client',
      'content-type': 'audio/wav',
      cookie: 'stillroom_session=mock',
      'ngrok-skip-browser-warning': '1',
      'x-stillroom-bridge': env.STILLROOM_BRIDGE_TOKEN,
      'x-stillroom-client-ip': '2001:db8::10'
    })
    assert.deepEqual(new Uint8Array(await new Response(options.body).arrayBuffer()), bytes)
    return backend({ text: 'transcription' })
  })
  assert.equal(result.status, 200)
  assert.deepEqual(await result.json(), { text: 'transcription' })
})

test('allows only the documented method and path combinations', async () => {
  const allowed = {
    GET: ['/api/session', '/api/state', '/api/health', `/api/chats/${id}`],
    POST: ['/api/access', '/api/auth/login', '/api/auth/signup', '/api/auth/logout', '/api/chat', '/api/memories', '/api/transcribe'],
    PATCH: ['/api/profile', '/api/settings', `/api/chats/${id}`, `/api/memories/${id}`],
    DELETE: [`/api/chats/${id}`, `/api/memories/${id}`]
  }
  for (const [method, paths] of Object.entries(allowed)) {
    for (const path of paths) {
      const result = await bridgeRequest(request(path, method, sameOrigin), env, async (url) => {
        assert.equal(url.pathname, `/_stillroom${path}`)
        return backend()
      })
      assert.equal(result.status, 200, `${method} ${path}`)
    }
  }

  for (const [path, method, status] of [
    ['/api', 'GET', 404], ['/api/tags', 'GET', 404], ['/api/auth/reset', 'POST', 404],
    ['/api/chats/no-uuid', 'GET', 404], ['/api/memories//', 'GET', 404], [`/API/chats/${id}`, 'GET', 404],
    ['/api/auth%2flogin', 'POST', 404], ['/api/bridge?__stillroom_route=//alternate.example', 'GET', 404],
    ['/api/bridge?__stillroom_route=state&__stillroom_route=health', 'GET', 404],
    ['/api/access', 'GET', 405], [`/api/memories/${id}`, 'GET', 405],
    ['/api/health', 'HEAD', 405], ['/api/auth/login', 'OPTIONS', 405]
  ]) {
    const result = await bridgeRequest(request(path, method, sameOrigin), env, blockedFetch)
    assert.equal(result.status, status, `${method} ${path}`)
    assert.equal(result.headers.get('cache-control'), 'no-store')
  }
})

test('rejects foreign origins and requires an exact origin for writes', async () => {
  for (const [path, method, headers] of [
    ['/api/session', 'GET', { Origin: 'https://somewhere.example' }],
    ['/api/session', 'GET', { 'Sec-Fetch-Site': 'same-site' }],
    ['/api/session', 'GET', { 'Sec-Fetch-Site': 'cross-site' }],
    ['/api/session', 'GET', { Origin: 'null' }],
    ['/api/chat', 'POST', { 'Sec-Fetch-Site': 'same-origin' }],
    ['/api/chat', 'POST', { Origin: `${publicOrigin}/` }],
    ['/api/chat', 'POST', { ...sameOrigin, 'Sec-Fetch-Site': 'none' }],
    ['/api/chat', 'POST', { Origin: 'https://host-forgery.example', 'X-Forwarded-Host': 'host-forgery.example' }]
  ]) {
    assert.equal((await bridgeRequest(request(path, method, headers), env, blockedFetch)).status, 403)
  }

  const safeDirect = await bridgeRequest(request('/api/health', 'GET', { 'Sec-Fetch-Site': 'none' }), env, async () => backend())
  assert.equal(safeDirect.status, 200)
})

test('uses the public HTTPS origin when the Vercel adapter constructs an HTTP request URL', async () => {
  const fixture = (origin) => new Request('http://stillroom.example/api/bridge?__stillroom_route=access', {
    method: 'POST', headers: { ...sameOrigin, Origin: origin }
  })
  assert.equal((await bridgeRequest(fixture(publicOrigin), env, async () => backend())).status, 200)
  assert.equal((await bridgeRequest(fixture('http://stillroom.example'), env, blockedFetch)).status, 403)
})

test('ignores malformed or ambiguous Vercel client IP metadata', async () => {
  for (const ip of ['', 'not-an-ip', 'fe80::1%eth0', '192.0.2.1, 192.0.2.2', '1'.repeat(46)]) {
    const result = await bridgeRequest(request('/api/health', 'GET', {
      'X-Vercel-Forwarded-For': ip,
      'X-Forwarded-For': '198.51.100.2',
      'X-Stillroom-Client-IP': '198.51.100.3'
    }), env, async (_, options) => {
      assert.equal(options.headers.get('x-stillroom-client-ip'), null)
      return backend()
    })
    assert.equal(result.status, 200)
  }
})

test('requires a configured HTTPS origin and ignores backend redirects', async () => {
  for (const badOrigin of ['', 'http://tunnel.example', 'https://user:pass@tunnel.example',
    'https://tunnel.example/other', 'https://tunnel.example/?x=123', 'https://tunnel.example/#fragment',
    ' https://tunnel.example', 'https://tunnel.example/./']) {
    const result = await bridgeRequest(request('/api/health'), { ...env, STILLROOM_NGROK_URL: badOrigin }, blockedFetch)
    assert.equal(result.status, 503, badOrigin)
  }
  assert.equal((await bridgeRequest(request('/api/health'), { ...env, STILLROOM_BRIDGE_TOKEN: '' }, blockedFetch)).status, 503)

  const location = 'https://elsewhere.example/private'
  const providerFailure = await bridgeRequest(request('/api/health'), env, async () => Response.redirect(location, 307))
  assert.equal(providerFailure.status, 502)
  assert.equal(providerFailure.headers.get('location'), null)
  assert.doesNotMatch(await providerFailure.text(), /elsewhere/)
})

test('streams NDJSON and only copies allowed backend response headers', async () => {
  const encoder = new TextEncoder()
  let source
  const stream = new ReadableStream({ start(controller) { source = controller } })
  const response = await bridgeRequest(request('/api/chat', 'POST', sameOrigin), env, async () => new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'public, max-age=600',
      'Content-Length': '999',
      'Access-Control-Allow-Origin': '*',
      'Location': 'https://elsewhere.example',
      'X-Stillroom-Bridge': 'leak'
    }
  }))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/x-ndjson; charset=utf-8')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  for (const name of ['content-length', 'access-control-allow-origin', 'location', 'x-stillroom-bridge']) {
    assert.equal(response.headers.get(name), null)
  }
  const reader = response.body.getReader()
  source.enqueue(encoder.encode('{"type":"start"}\n'))
  assert.equal(new TextDecoder().decode((await reader.read()).value), '{"type":"start"}\n')
  source.enqueue(encoder.encode('{"type":"done"}\n'))
  source.close()
  assert.equal(new TextDecoder().decode((await reader.read()).value), '{"type":"done"}\n')
  assert.equal((await reader.read()).done, true)
})

test('isolates cookies, preserves backend errors, and handles unavailable backend', async () => {
  const goodCookies = [
    'stillroom_session=abc; Path=/api; HttpOnly; Secure; SameSite=Strict',
    'stillroom_session=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/api; HttpOnly; Secure; SameSite=Strict'
  ]
  const upstream = backend({ error: 'Incorrect login' }, 401)
  for (const cookie of [...goodCookies, 'stillroom_session=1; Secure', 'stillroom_session=1; HttpOnly',
    'stillroom_session=1; HttpOnly; Secure; Domain=example', 'unrelated=1; Secure; HttpOnly']) {
    upstream.headers.append('Set-Cookie', cookie)
  }
  const response = await bridgeRequest(request('/api/auth/login', 'POST', sameOrigin), env, async () => upstream)
  assert.equal(response.status, 401)
  assert.deepEqual(response.headers.getSetCookie(), goodCookies)
  assert.deepEqual(await response.json(), { error: 'Incorrect login' })

  const unavailable = await bridgeRequest(request('/api/health'), env, async () => { throw new Error('private DNS information') })
  assert.equal(unavailable.status, 502)
  assert.doesNotMatch(await unavailable.text(), /private DNS/)

  const wrongType = await bridgeRequest(request('/api/health'), env, async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }))
  assert.equal(wrongType.status, 502)
  assert.doesNotMatch(await wrongType.text(), /<html>/)

  const noContent = await bridgeRequest(request('/api/auth/logout', 'POST', sameOrigin), env, async () => new Response(null, { status: 204 }))
  assert.equal(noContent.status, 204)
  assert.equal(noContent.body, null)
})

function blockedFetch() {
  assert.fail('A rejected request must not reach the backend')
}
