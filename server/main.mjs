import { mkdir, readFile, access } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.mjs'
import { transcribeOnWindows } from './speech.mjs'

const local = process.env.LOCALAPPDATA || join(homedir(), '.local', 'share')
const directory = process.env.STILLROOM_DATA_DIR || join(local, 'Stillroom')
const oldTokenPath = join(local, 'VoxStrideRemote', 'access-token.txt')
const useExistingGateway = !process.env.STILLROOM_OLLAMA_URL && await access(oldTokenPath).then(() => true, () => false)
const tokenFile = process.env.STILLROOM_TOKEN_FILE || (useExistingGateway ? oldTokenPath : null)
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
const server = createApp({
  databasePath: join(directory, 'chats.sqlite'),
  staticRoot,
  transcribe: process.platform === 'win32' ? transcribeOnWindows : undefined,
  model: process.env.STILLROOM_MODEL,
  context,
  upstream: upstream.origin,
  token: tokenFile ? async () => (await readFile(tokenFile, 'utf8')).trim() : undefined
})

server.listen(port, '127.0.0.1', () => console.log(`Stillroom is ready at http://127.0.0.1:${port}`))
