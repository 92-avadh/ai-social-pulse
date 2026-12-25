const TIMEOUT_MS = 15_000

export function formatRedditDraftIssue({ dateKey, draft, rating, provider, reviewer, linkedinStatus = 'pending' }) {
  const title = `[Reddit Draft] ${dateKey} — ${draft.suggestedSubreddit}: ${draft.redditTitle}`.slice(0, 120)
  const issues = (rating?.issues || []).length
    ? rating.issues.map((i) => `- ${i}`).join('\n')
    : '- None'
  const improvements = (rating?.improvements || []).length
    ? rating.improvements.map((i) => `- ${i}`).join('\n')
    : '- None'

  const body = `## Reddit Draft (Manual Post)
- **Suggested Subreddit:** \`${draft.suggestedSubreddit}\`
- **Category:** \`${draft.category}\` | **Hook Style:** \`${draft.hookStyle}\`
- **Source:** ${draft.sourceUrl}
- **Drafted by:** \`${provider}\` | **Rated by:** \`${reviewer}\` (**${rating?.totalScore ?? 'n/a'}/10**)
- **LinkedIn Status:** ${linkedinStatus}

### Title
\`\`\`text
${draft.redditTitle}
\`\`\`

### Body
${draft.redditBody}

---

### LinkedIn Post (Auto-Posted Copy)
${draft.linkedinPost}

---

### Quality Critique
**Issues:**
${issues}

**Future Improvement Notes:**
${improvements}
`
  return { title, body }
}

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

export async function appendRedditDraftToGoogleDoc({
  webhookUrl,
  secret = '',
  payload,
  fetchImpl = fetch,
}) {
  if (!webhookUrl) {
    return { skipped: true }
  }
  let parsed
  try {
    parsed = new URL(webhookUrl)
  } catch {
    throw new Error('Invalid GOOGLE_DOCS_WEBHOOK_URL')
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'script.google.com') {
    throw new Error('GOOGLE_DOCS_WEBHOOK_URL must be an https://script.google.com Web App URL')
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const res = await fetchImpl(webhookUrl, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, secret }),
      redirect: 'follow',
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`Google Docs webhook HTTP ${res.status}: ${text.slice(0, 200)}`)
    }
    const raw = await res.text()
    let data
    try {
      data = JSON.parse(raw)
    } catch {
      throw new Error(
        `Google Docs webhook returned non-JSON response (check Web App "Who has access" is set to "Anyone"): ${raw.slice(0, 120)}`,
      )
    }
    if (data?.ok === false) {
      throw new Error(`Google Docs webhook rejected request: ${data.error || 'unknown error'}`)
    }
    return { ok: true, ...data }
  } finally {
    clearTimeout(timer)
  }
}
