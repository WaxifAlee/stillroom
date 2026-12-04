# Deploy Stillroom over HTTPS

See [Stillroom analytics](analytics.md) for the telemetry schema, local reports, and deployment checks.

Stillroom runs its application server, Windows dictation, account database, profile conversations, and memories on the Ollama host. The public Vercel deployment serves the Vue interface and forwards its API calls through the existing ngrok tunnel. The host also calls that same ngrok origin for inference from the public app.

## 1. Prepare the host

Install Node.js 24 or newer, pnpm, Ollama, Caddy, and ngrok. Start Ollama on loopback and pull the configured model. The example gateway uses Ollama on port `11436`, Caddy on `11435`, and Stillroom on `4318`. Set the model and context to values that fit the host.

```powershell
pnpm install --frozen-lockfile
pnpm build
pnpm test
```

Keep two independent, randomly generated credentials in local files with permissions limited to the host account.

- **Access token** is the bearer credential accepted by the model gateway. People enter it in Stillroom before they can create or sign in to an account. Keep an existing token if the gateway already has one.
- **Bridge credential** authenticates the Vercel proxy to the host. Generate it separately, keep it private, and share it only with the Vercel function through a sensitive production environment variable.

A new random token can be written to a new file locally with PowerShell. Run it separately for each credential you need.

```powershell
$file = Join-Path $env:LOCALAPPDATA 'Stillroom\bridge-token.txt'
if (Test-Path -LiteralPath $file) { throw 'Keep the existing credential or rotate it deliberately.' }
$null = New-Item -ItemType Directory -Force (Split-Path $file)
[IO.File]::WriteAllText($file, [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant())
```

## 2. Route the existing ngrok origin to the host

Set the following host-side environment variables, using your relay origin and private file paths.

```powershell
$env:STILLROOM_NGROK_URL = 'https://your-existing-ngrok-domain.example'
$env:STILLROOM_TOKEN_FILE = 'C:\private\access-token.txt'
$env:STILLROOM_BRIDGE_TOKEN_FILE = Join-Path $env:LOCALAPPDATA 'Stillroom\bridge-token.txt'
$env:STILLROOM_OLLAMA_URL = 'http://127.0.0.1:11435'
$env:STILLROOM_CONTEXT = '262144'
pnpm start
```

Set `VOXSTRIDE_OLLAMA_TOKEN` and `STILLROOM_BRIDGE_TOKEN` in the Caddy process environment by reading the two files. Validate [the example Caddyfile](Caddyfile) before installing it. Its dedicated `/_stillroom/api/*` route checks the bridge credential and forwards only to Stillroom. The existing Ollama routes continue to require the access bearer token.

```powershell
$env:VOXSTRIDE_OLLAMA_TOKEN = [IO.File]::ReadAllText($env:STILLROOM_TOKEN_FILE).Trim()
$env:STILLROOM_BRIDGE_TOKEN = [IO.File]::ReadAllText($env:STILLROOM_BRIDGE_TOKEN_FILE).Trim()
caddy validate --config deployment/Caddyfile --adapter caddyfile
caddy run --config deployment/Caddyfile --adapter caddyfile
```

Point the existing ngrok HTTPS endpoint at `http://127.0.0.1:11435`. If the tunnel is already running with that target, keep it running. New sessions can be started with `ngrok http http://127.0.0.1:11435 --url <your-existing-https-origin> --inspect=false`. No router forwarding is needed for this configuration.

## 3. Deploy the frontend and configure DNS

1. Create a Vercel project for this directory. Use the Vite preset, `pnpm build`, and output directory `dist`. Keep `api/bridge.js` and `vercel.json` in the project source.
2. In the production environment set `STILLROOM_NGROK_URL` to the original ngrok HTTPS origin and `STILLROOM_BRIDGE_TOKEN` to the same bridge credential used by the host. Make the bridge value **Sensitive**. The Vercel project does not need the Ollama access token.
3. Deploy to production and test the project's assigned `vercel.app` domain over HTTPS.
4. Add the desired unused subdomain under **Settings → Domains**. At its authoritative DNS provider, add the **CNAME** for that subdomain using the exact value displayed by Vercel. Keep the root record and nameservers as they are. Wait for Vercel to confirm the DNS configuration and certificate.
5. At the new site, enter the access token and create or sign in to a profile. Use the same username and password to access your chats, theme, and memories from a second device.

[Vercel custom domain setup](https://vercel.com/docs/domains/working-with-domains/add-a-domain) · [ngrok Ollama guide](https://ngrok.com/docs/gateway/examples/ollama)

## Data and session handling

- Each account gets private SQLite chat and memory storage on the host. The access token grants entry to account setup. A username and password grant access to a single profile. Passwords are stored with salted scrypt hashes and browser sessions use HttpOnly cookies.
- The first eligible account created from the host desktop can opt in to importing its legacy SQLite history. Public signup cannot import desktop history.
- Back up the host's Stillroom data directory, including the account and profile databases. For a consistent SQLite backup, use SQLite's backup facility or stop Stillroom first. Keep backups private.
- If you rotate the access token, reload Caddy with the new token and update the Stillroom token file. Existing account sessions are invalidated on the next request. If you rotate the bridge credential, update the host file, restart Caddy with the new credential, update the sensitive Vercel variable, and redeploy.
- The host, gateway, and ngrok tunnel must be available for the public app to authenticate and reply.

## Verification checklist

- On a private browser window, the token screen appears and chat and memory endpoints return `401`.
- An incorrect token is rejected. A correct token unlocks account setup but does not unlock another user's data.
- The composer memory control shows **On** or **Off** and its pressed state matches the memory panel.
- Settings changes to dark mode immediately and keeps the setting after reload or sign-in on another device.
- Save a test memory under one account, then verify it is absent from a second account and available to the first account on another device.
- Send a short chat from the public HTTPS domain and verify the streamed reply uses the host's Ollama model. Verify the configured domain resolves and has a valid certificate.
