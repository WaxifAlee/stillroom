import { randomBytes } from 'node:crypto'
import { mkdir, readFile, access, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createAnalytics, stillroomDataDirectory } from './analytics.mjs'
import { createApp } from './app.mjs'
import { transcribeOnWindows } from './speech.mjs'

const local = process.env.LOCALAPPDATA || join(homedir(), '.local', 'share')
const directory = stillroomDataDirectory()
const oldTokenPath = join(local, 'VoxStrideRemote', 'access-token.txt')
const useExistingGateway = !process.env.STILLROOM_OLLAMA_URL && await access(oldTokenPath).then(() => true, () => false)
const tokenFile = process.env.STILLROOM_TOKEN_FILE || (useExistingGateway ? oldTokenPath : join(directory, 'access-token.txt'))
const upstream = new URL(process.env.STILLROOM_OLLAMA_URL || (useExistingGateway ? 'http://127.0.0.1:11435' : 'http://127.0.0.1:11434'))
if (upstream.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(upstream.hostname) ||
    upstream.username || upstream.password || upstream.pathname !== '/' || upstream.search || upstream.hash) {
  throw new Error('The Ollama address must be a local HTTP origin.')
}
const context = Number(process.env.STILLROOM_CONTEXT || (useExistingGateway ? 262144 : 32768))
if (!Number.isInteger(context) || context < 2048 || context > 262144) {
  throw new Error('STILLROOM_CONTEXT must be between 2048 and 262144 tokens.')
}
const staticRoot = fileURLToPath(new URL('../dist/', import.meta.url))
const port = Number(process.env.STILLROOM_PORT || 4318)

await access(join(staticRoot, 'index.html')).catch(() => {
  throw new Error('Build Stillroom with pnpm build before starting the server.')
})
await mkdir(directory, { recursive: true })
if (!process.env.STILLROOM_TOKEN_FILE && !useExistingGateway) {
  await writeFile(tokenFile, randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 }).then(
    () => console.log('The setup token was saved to ' + tokenFile),
    error => { if (error.code !== 'EEXIST') throw error }
  )
}

async function loadLaunchConfig() {
  try { return JSON.parse(await readFile(join(directory, 'launch-config.json'), 'utf8')) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    return {}
  }
}
const publicAddress = process.env.STILLROOM_NGROK_URL || (await loadLaunchConfig()).httpsEndpoint
const remote = publicAddress && new URL(publicAddress)
if (remote && (remote.protocol !== 'https:' || remote.username || remote.password ||
  remote.pathname !== '/' || remote.search || remote.hash)) {
  throw new Error('STILLROOM_NGROK_URL must be the HTTPS origin of the Ollama relay.')
}
const bridgeFile = process.env.STILLROOM_BRIDGE_TOKEN_FILE || join(directory, 'bridge-token.txt')
let analytics
if (process.env.STILLROOM_ANALYTICS !== '0') {
  try {
    analytics = createAnalytics(join(directory, 'analytics.sqlite'))
    analytics.prune()
  } catch { console.warn('Stillroom analytics storage could not be initialized.') }
}
const server = createApp({
  databasePath: join(directory, 'chats.sqlite'),
  staticRoot,
  transcribe: process.platform === 'win32' ? transcribeOnWindows : undefined,
  model: process.env.STILLROOM_MODEL,
  context,
  upstream: upstream.origin,
  analytics,
  analyticsReport: join(directory, 'analytics-report.json'),
  remoteUpstream: remote?.origin,
  bridgeToken: remote ? () => readFile(bridgeFile, 'utf8') : undefined,
  token: () => readFile(tokenFile, 'utf8')
})

server.on('close', () => analytics?.close())
server.listen(port, '127.0.0.1', () => {
  analytics?.record('server', 'service_start', 'ok')
  console.log(`Stillroom is ready at http://127.0.0.1:${port}`)
})
