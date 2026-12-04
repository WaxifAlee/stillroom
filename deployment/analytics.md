# Stillroom analytics

Stillroom collects operational telemetry while the PC server and browser are running. The host records startup, model health, chat streaming, workspace loads, and dictation. The browser reports page readiness, runtime errors, request failures, chat streaming, and dictation. The collection measures availability, failure counts, and response time ranges.

## Deploy

1. On the host PC, run `pnpm install --frozen-lockfile`, `pnpm test`, and `pnpm build` from the Stillroom checkout.
2. Restart the Stillroom Node service with its existing settings. The desktop shortcut starts the updated server when no instance is running. Leave Ollama and the HTTPS relay running.
3. For a hosted frontend, redeploy the Vue build and `api/bridge.js` from the same checkout. The existing Vercel environment variables and ngrok gateway serve the new endpoint. The [HTTPS deployment guide](README.md) covers a new setup.
4. Open the app and wait for the next browser batch. Run `pnpm --silent analytics` on the host to view the current totals. The collector and review job run automatically with the server.

The default data directory is `%LOCALAPPDATA%\Stillroom` on Windows and `~/.local/share/Stillroom` elsewhere. `STILLROOM_DATA_DIR` overrides it for the server and the query command. Set `STILLROOM_ANALYTICS=0` before starting the server to disable collection and scheduled reports. This setting keeps existing analytics files on disk.

## Storage and privacy

`analytics.sqlite` contains one row per UTC day, source, event, outcome, and latency bucket. The primary key is all five dimensions. `count` is the number of observations in that group. Successful operations and failures use fixed labels. Latency buckets are under one second, one to under five seconds, five to under fifteen seconds, fifteen seconds or longer, and `none` for events without timing. The host retains the current day and the previous 29 days.

```sql
SELECT day, source, event, outcome, latency, count
FROM telemetry_daily
ORDER BY day DESC, source, event, outcome, latency;
```

Browsers submit up to 16 events per request to the same-origin `POST /api/telemetry` endpoint. The queue is held in memory and flushes every 15 seconds, when connectivity returns, and when the page is hidden. Temporary failures can be retried while the page is open, and an ambiguous response can count a batch twice. Closing the browser can discard queued events. Counts are operational estimates.

The telemetry payload and database contain fixed labels, daily buckets, and counts. They exclude user and device IDs, IP addresses, login details, cookies, chat text, model replies, saved memories, audio, transcripts, stack traces, and raw URLs. The public bridge checks payloads before forwarding and omits browser credentials and client IP headers for telemetry. Vercel and ngrok still handle standard network metadata as part of hosting. Keep ngrok Full Capture and payload log exports disabled. [ngrok Traffic Inspector documentation](https://ngrok.com/docs/obs/traffic-inspection/http-requests)

## Automatic review and model access

```powershell
pnpm --silent analytics
Get-Content -Raw (Join-Path $env:LOCALAPPDATA 'Stillroom\analytics-report.json')
```

The first command prints the latest seven days of counters including today, with rule-based findings. The report file contains the last seven completed UTC days and is refreshed automatically when the host is idle. Each finding needs at least three observations. Ollama receives the aggregate findings over loopback and can reorder their allowed IDs. The saved report uses fixed recommendations even if the model is offline or returns an invalid result. A new chat cancels an in-progress review so it can retry after the model is idle. The report is available to a local coding agent or model workflow through the file or the read-only query command. Reviews produce recommendations for the app code. They never edit files or deploy changes.
