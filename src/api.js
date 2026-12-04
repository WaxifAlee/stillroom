export async function api(path, options = {}) {
  const { data, ...request } = options
  const res = await fetch(path, {
    ...request,
    ...(data === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    })
  })
  if (!res.ok) {
    const problem = await res.json().catch(() => ({}))
    throw new Error(problem.error || 'Stillroom could not complete the request.')
  }
  return res
}
