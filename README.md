<img src="public/assets/stillroom-logo.png" width="76" height="76" alt="Stillroom orbit logo">

# Stillroom

Stillroom is a Vue chat workspace for a local Ollama model. It streams replies, saves conversations on disk, and has a memory panel for details you want to carry across chats. On Windows it can also transcribe English dictation locally and open in a standalone Chrome or Edge window.

## Quick start

Install Node.js 24 or newer, pnpm, and [Ollama](https://ollama.com/download). Start Ollama, then run these commands from the project folder.

```sh
ollama pull qwen3.5:9b-q4_K_M
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Open [Stillroom on this PC](http://127.0.0.1:4318/).

Create a conversation with **New chat**. To carry a detail into future conversations, type “Remember that …” or select **Add a memory**. The memory switch pauses recall and saving through chat. You can still manage the saved items in the panel.

On Windows, the microphone button fills a draft using the installed US English Windows Speech Recognition engine. Select it again to transcribe, then review and send the draft.

## Windows desktop shortcut

With the app built, run `.\launcher\Install-Shortcut.ps1` from PowerShell. The desktop shortcut checks the local services, starts the ones it needs, and opens the workspace as a Chromium app window. Startup logs live in `%LOCALAPPDATA%\Stillroom\launch-logs`.

The shortcut defaults to the standard Windows Ollama installation. For a portable Ollama install or an existing token gateway and HTTPS relay, create `launch-config.json` in `%LOCALAPPDATA%\Stillroom`. The example includes the available launcher overrides.

```json
{
  "ollamaExe": "C:\\path\\to\\ollama.exe",
  "ollamaModels": "C:\\path\\to\\models",
  "ollamaPort": 11434,
  "model": "qwen3.5:9b-q4_K_M",
  "context": 32768,
  "gatewayDirectory": "C:\\path\\to\\configured-gateway",
  "gatewayPort": 11435,
  "httpsEndpoint": "https://your-ngrok-domain.example"
}
```

For the optional HTTPS relay, the configured gateway directory must contain `Caddyfile`, `caddy/caddy.exe`, `access-token.txt`, `ngrok.yml`, and `ngrok/ngrok.exe`. Use a loopback Caddy listener that requires the bearer token and routes the Ollama API to the configured Ollama port. The relay points at that authenticated gateway. Keep the gateway configuration and credentials in the local user profile.

## Configuration

The app and its model connection use loopback. Set `STILLROOM_MODEL`, `STILLROOM_OLLAMA_URL`, or `STILLROOM_CONTEXT` to override the defaults when starting from a terminal. A protected local gateway can be used by setting `STILLROOM_TOKEN_FILE` to the path of its bearer-token file.

Chats, memories, and settings are stored in a local SQLite file in the Stillroom data folder. On Windows its default path is `%LOCALAPPDATA%\Stillroom\chats.sqlite`. Use `STILLROOM_DATA_DIR` to choose a different folder.

`pnpm test` checks chat streaming, memory persistence, local request handling, and launch order.
