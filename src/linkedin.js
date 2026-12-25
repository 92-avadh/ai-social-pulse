const LINKEDIN_POSTS_URL = 'https://api.linkedin.com/rest/posts'
const REQUEST_TIMEOUT_MS = 15_000

export function defaultLinkedInApiVersion(now = new Date()) {
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth() // 0-indexed: Dec (11) -> 11 = Nov (previous month)
  if (month === 0) {
    return `${year - 1}12`
  }
  return `${year}${String(month).padStart(2, '0')}`
}

export function checkTokenExpiry(expiresAtIso, now = new Date()) {
  if (!expiresAtIso || typeof expiresAtIso !== 'string') {
    return { status: 'unknown', daysLeft: null }
  }
  const expiresMs = Date.parse(expiresAtIso)
  if (!Number.isFinite(expiresMs)) {
    return { status: 'unknown', daysLeft: null }
  }
  const daysLeft = Math.ceil((expiresMs - now.getTime()) / 86_400_000)
  if (daysLeft < 0) return { status: 'expired', daysLeft }
  if (daysLeft <= 7) return { status: 'expiring_soon', daysLeft }
  return { status: 'ok', daysLeft }
}

async function sendOnce({ text, accessToken, personUrn, apiVersion, fetchImpl }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    return await fetchImpl(LINKEDIN_POSTS_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'X-Restli-Protocol-Version': '2.0.0',
        'LinkedIn-Version': apiVersion,
      },
      body: JSON.stringify({
        author: personUrn,
        commentary: text,
        visibility: 'PUBLIC',
        distribution: {
          feedDistribution: 'MAIN_FEED',
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        lifecycleState: 'PUBLISHED',
        isReshareDisabledByAuthor: false,
      }),
    })
  } finally {
    clearTimeout(timer)
  }
}

export async function postToLinkedIn({
  text,
  accessToken,
  personUrn,
  apiVersion = defaultLinkedInApiVersion(),
  fetchImpl = fetch,
}) {
  if (!accessToken || !personUrn) {
    const err = new Error('LinkedIn credentials missing (LINKEDIN_ACCESS_TOKEN / LINKEDIN_PERSON_URN)')
    err.code = 'MISSING_CREDENTIALS'
    throw err
  }

  let lastError = null
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const res = await sendOnce({ text, accessToken, personUrn, apiVersion, fetchImpl })
    if (res.ok) {
      const postUrn = res.headers.get('x-restli-id') || 'published'
      return { postUrn }
    }
    if (res.status === 401 || res.status === 403) {
      const body = await res.text().catch(() => '')
      const err = new Error(`LinkedIn auth failed (HTTP ${res.status}): ${body.slice(0, 200)}`)
      err.code = 'TOKEN_EXPIRED'
      err.status = res.status
      throw err
    }
    if (res.status >= 500 && attempt === 1) {
      lastError = new Error(`LinkedIn transient HTTP ${res.status}`)
      continue
    }
    const body = await res.text().catch(() => '')
    const err = new Error(`LinkedIn API HTTP ${res.status}: ${body.slice(0, 240)}`)
    err.status = res.status
    throw err
  }

  throw lastError || new Error('LinkedIn publish failed')
}
