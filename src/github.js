const TIMEOUT_MS = 15_000

export async function createGitHubIssue({
  title,
  body,
  labels = [],
  repo,
  token,
  fetchImpl = fetch,
}) {
  if (!repo || !token) {
    return { skipped: true }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/issues`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ title, body, labels }),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`GitHub Issues HTTP ${res.status}: ${text.slice(0, 200)}`)
    }
    const data = await res.json()
    return { url: data.html_url, number: data.number }
  } finally {
    clearTimeout(timer)
  }
}
