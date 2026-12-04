export async function* readNdjson(stream) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let pending = ''

  function* takeLines(final = false) {
    const lines = pending.split('\n')
    pending = final ? '' : lines.pop()
    for (const line of lines) {
      if (line.trim()) yield JSON.parse(line)
    }
  }

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      pending += decoder.decode(value, { stream: true })
      yield* takeLines()
    }
    pending += decoder.decode()
    yield* takeLines(true)
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
