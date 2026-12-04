import { setTimeout as wait } from 'node:timers/promises'

export async function ensureService({ label, probe, start, timeout = 25000 }, verifyOnly = false) {
  if (await probe()) return 'already running'
  if (verifyOnly) throw new Error(label + ' is offline.')
  const child = await start()
  const deadline = Date.now() + timeout
  do {
    if (await probe()) return child ? 'started' : 'already running'
    if (child?.exitCode != null || child?.signalCode != null) {
      throw new Error(label + ' exited before it was ready.')
    }
    await wait(350)
  } while (Date.now() < deadline)
  throw new Error(label + ' did not become ready. Check the service logs.')
}

export async function startWorkspace({ local, relay, openWindow, verifyOnly, onReady = () => {} }) {
  for (const service of local) await onReady(service.label, await ensureService(service, verifyOnly))
  await openWindow()
  if (relay) await onReady(relay.label, await ensureService(relay, verifyOnly))
}
