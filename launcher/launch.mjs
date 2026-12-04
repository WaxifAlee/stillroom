import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { access, appendFile, mkdir, open, readFile } from 'node:fs/promises'
import { createConnection, createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { startWorkspace } from './startup.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const localData = process.env.LOCALAPPDATA
const data = join(localData, 'Stillroom')
const logs = join(data, 'launch-logs')
const output = join(logs, 'launcher.log')
const workspacePort = 4318
const loopback = port => `http://127.0.0.1:${port}`
const verifyOnly = process.argv.includes('--verify-existing')
const run = promisify(execFile)

async function loadSetup() {
  let custom = {}
  try { custom = JSON.parse(await readFile(join(data, 'launch-config.json'), 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  const setup = {
    ollamaExe: join(localData, 'Programs', 'Ollama', 'ollama.exe'),
    ollamaModels: join(homedir(), '.ollama', 'models'),
    ollamaPort: 11434,
    gatewayPort: 11435,
    model: 'qwen3.5:9b-q4_K_M',
    context: 32768,
    ...custom
  }
  if (setup.httpsEndpoint) {
    const url = new URL(setup.httpsEndpoint)
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !setup.gatewayDirectory) {
      throw new Error('Configure an HTTPS origin and a token gateway directory for the relay.')
    }
    setup.httpsEndpoint = url.origin
  }
  return setup
}

function note(message) {
  return appendFile(output, `[${new Date().toISOString()}] ${message}\n`)
}

async function response(url, headers = {}, waitMs = 1800) {
  try {
    return await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(waitMs) })
  } catch {
    return null
  }
}

async function json(url, headers, waitMs) {
  const result = await response(url, headers, waitMs)
  return result?.ok ? result.json().catch(() => null) : null
}

function isListening(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port })
    const done = (connected) => { socket.destroy(); resolve(connected) }
    socket.setTimeout(1000, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

async function startDetached(file, args, { cwd, env = process.env, name, visible = false }) {
  const log = name ? await open(join(logs, name + '.log'), 'a') : null
  try {
    const child = spawn(file, args, {
      cwd, env, detached: true, windowsHide: !visible,
      stdio: ['ignore', log?.fd ?? 'ignore', log?.fd ?? 'ignore']
    })
    await once(child, 'spawn')
    child.unref()
    return child
  } finally {
    await log?.close()
  }
}

function localService({ label, port, probe, start }) {
  return {
    label, probe,
    start: async () => {
      if (await isListening(port)) return null
      return start()
    }
  }
}

async function endpointIsReady(base, headers, model, skipNotice = {}) {
  const url = base + '/v1/models'
  const unsigned = await response(url, skipNotice)
  if (unsigned?.status !== 401 || (await unsigned.text().catch(() => '')).trim() !== 'Unauthorized') return false
  const result = await json(url, headers)
  return result?.data?.some(item => item.id === model) ?? false
}

async function ngrokAlreadyRunning() {
  const tasklist = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe')
  const { stdout } = await run(tasklist, ['/FI', 'IMAGENAME eq ngrok.exe', '/FO', 'CSV', '/NH'], { windowsHide: true })
  return /^"ngrok\.exe",/im.test(stdout)
}

async function openWindow() {
  const candidates = [
    join(process.env.ProgramW6432 || process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(localData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(process.env['ProgramFiles(x86)'] || process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  ]
  for (const browser of candidates) {
    try { await access(browser) } catch { continue }
    await startDetached(browser, [
      '--app=' + loopback(workspacePort) + '/',
      '--user-data-dir=' + join(data, 'Chromium'),
      '--no-first-run', '--no-default-browser-check'
    ], { cwd: root, visible: true })
    await note('Opened the Chromium app window.')
    return
  }
  throw new Error('Install Chrome or Edge to open the Stillroom app window.')
}

async function launch() {
  await access(join(root, 'dist', 'index.html')).catch(() => {
    throw new Error('Stillroom has no built interface. Run pnpm build from the project folder.')
  })
  const { ollamaExe, ollamaModels, ollamaPort, model, context, gatewayDirectory, gatewayPort, httpsEndpoint } = await loadSetup()
  const tokenPath = gatewayDirectory ? join(gatewayDirectory, 'access-token.txt') : ''
  const token = tokenPath ? (await readFile(tokenPath, 'utf8')).trim() : ''
  const bridge = await readFile(join(data, 'bridge-token.txt'), 'utf8').then(
    value => value.trim(),
    error => { if (error.code !== 'ENOENT') throw error; return '' }
  )
  if (tokenPath && !/^[a-f0-9]{64}$/.test(token)) throw new Error('The local gateway access token is missing or invalid.')
  const auth = token ? { Authorization: 'Bearer ' + token } : {}
  const publicHeaders = { 'ngrok-skip-browser-warning': '1' }
  const local = [
    localService({
      label: 'Ollama', port: ollamaPort,
      probe: async () => {
        const result = await json(loopback(ollamaPort) + '/api/tags')
        return result?.models?.some(item => item.name === model) ?? false
      },
      start: () => startDetached(ollamaExe, ['serve'], {
        cwd: dirname(ollamaExe), name: 'ollama',
        env: {
          ...process.env, OLLAMA_HOST: '127.0.0.1:' + ollamaPort, OLLAMA_MODELS: ollamaModels,
          OLLAMA_CONTEXT_LENGTH: String(context), OLLAMA_FLASH_ATTENTION: '1', OLLAMA_KV_CACHE_TYPE: 'q4_0',
          OLLAMA_NO_CLOUD: '1', OLLAMA_NUM_PARALLEL: '1'
        }
      })
    }),
    ...(gatewayDirectory ? [localService({
      label: 'Token gateway', port: gatewayPort,
      probe: () => endpointIsReady(loopback(gatewayPort), auth, model),
      start: () => startDetached(join(gatewayDirectory, 'caddy', 'caddy.exe'), [
        'run', '--config', 'Caddyfile', '--adapter', 'caddyfile'
      ], {
        cwd: gatewayDirectory, name: 'gateway',
        env: { ...process.env, VOXSTRIDE_OLLAMA_TOKEN: token, STILLROOM_BRIDGE_TOKEN: bridge }
      })
    })] : []),
    localService({
      label: 'Stillroom', port: workspacePort,
      probe: async () => {
        const health = await json(loopback(workspacePort) + '/readyz', {}, 5500)
        return health?.connected && health.model === model && health.context === context
      },
      start: () => startDetached(process.execPath, ['server/main.mjs'], {
        cwd: root, name: 'stillroom',
        env: {
          ...process.env, STILLROOM_PORT: String(workspacePort), STILLROOM_DATA_DIR: data,
          STILLROOM_OLLAMA_URL: loopback(gatewayDirectory ? gatewayPort : ollamaPort),
          STILLROOM_MODEL: model, STILLROOM_CONTEXT: String(context), STILLROOM_TOKEN_FILE: tokenPath
        }
      })
    })
  ]
  const relay = httpsEndpoint && {
    label: 'HTTPS relay',
    timeout: 30000,
    probe: () => endpointIsReady(httpsEndpoint, { ...publicHeaders, ...auth }, model, publicHeaders),
    start: async () => {
      if (await ngrokAlreadyRunning()) return null
      return startDetached(join(gatewayDirectory, 'ngrok', 'ngrok.exe'), [
        'http', loopback(gatewayPort), '--url', httpsEndpoint, '--config', 'ngrok.yml',
        '--inspect=false', '--log', 'stdout', '--log-format', 'json'
      ], { cwd: gatewayDirectory, name: 'ngrok' })
    }
  }
  await startWorkspace({ local, relay, openWindow, verifyOnly, onReady: (name, state) => note(`${name}: ${state}`) })
}

async function main() {
  await mkdir(logs, { recursive: true })
  const identity = createHash('sha256').update(data).digest('hex').slice(0, 16)
  const guard = createServer()
  try {
    const listening = once(guard, 'listening')
    guard.listen('\\\\.\\pipe\\stillroom-launch-' + identity)
    await listening
  } catch (error) {
    if (error.code === 'EADDRINUSE') return
    throw error
  }
  try {
    await launch()
  } finally {
    guard.close()
  }
}

main().catch(async error => {
  const message = error instanceof Error ? error.message : 'Unexpected startup failure.'
  await note(message).catch(() => {})
  console.error(message)
  process.exitCode = 1
})
