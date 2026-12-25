import { XMLParser } from 'fast-xml-parser'

const FETCH_TIMEOUT_MS = 10_000
const HN_ALGOLIA_URL =
  'https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=30&query='

export const DEFAULT_FEEDS = [
  { name: 'OpenAI News', url: 'https://openai.com/news/rss.xml', category: 'models', weight: 1.25, type: 'rss' },
  { name: 'Google AI Blog', url: 'https://blog.google/technology/ai/rss/', category: 'models', weight: 1.2, type: 'rss' },
  { name: 'Hugging Face Blog', url: 'https://huggingface.co/blog/feed.xml', category: 'ml-opensource', weight: 1.2, type: 'rss' },
  { name: 'TechCrunch AI', url: 'https://techcrunch.com/category/artificial-intelligence/feed/', category: 'ai-news', weight: 1.1, type: 'rss' },
  { name: 'The Verge AI', url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml', category: 'ai-news', weight: 1.1, type: 'rss' },
  { name: 'Ars Technica AI', url: 'https://arstechnica.com/tag/artificial-intelligence/feed/', category: 'ai-news', weight: 1.05, type: 'rss' },
  { name: 'MIT Tech Review AI', url: 'https://www.technologyreview.com/topic/artificial-intelligence/feed', category: 'ml-opensource', weight: 1.05, type: 'rss' },
  { name: 'Blender Nation', url: 'https://www.blendernation.com/feed/', category: 'blender-3d', weight: 1.05, type: 'rss' },
  { name: 'Blender Developers Blog', url: 'https://code.blender.org/feed/', category: 'blender-3d', weight: 1.05, type: 'rss' },
  { name: 'The Hacker News', url: 'https://feeds.feedburner.com/TheHackersNews', category: 'cybersecurity', weight: 0.72, type: 'rss' },
  { name: 'BleepingComputer', url: 'https://www.bleepingcomputer.com/feed/', category: 'cybersecurity', weight: 0.7, type: 'rss' },
  { name: 'Hacker News AI/Agents', url: `${HN_ALGOLIA_URL}${encodeURIComponent('AI OR LLM OR agent OR Claude OR GPT OR Blender')}`, category: 'agents', weight: 1.15, type: 'hn' },
]

const BOOST_KEYWORDS = [
  { re: /\b(agent|agents|agentic|bot|bots|autonomous|mcp|workflow)\b/i, bonus: 1.15 },
  { re: /\b(claude|anthropic|chatgpt|openai|gpt-?\d|gemini|deepmind|grok|xai|llama|mistral|deepseek|qwen)\b/i, bonus: 1.2 },
  { re: /\b(blender|3d|geometry nodes|render|comfyui|video generation|multimodal|robotics|humanoid)\b/i, bonus: 1.1 },
  { re: /\b(open[- ]source|weights|local model|benchmark|reasoning|fine[- ]tun|inference|coding tool)\b/i, bonus: 0.9 },
]

const LOW_SIGNAL_PATTERNS = /\b(sponsored|webinar|podcast episode|newsletter signup|deal alert|coupon|jobs for|job board|we'?re hiring|is hiring)\b/i

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  cdataPropName: '__cdata',
  parseTagValue: false,
  trimValues: true,
})

export function isSafePublicHttpsUrl(urlStr) {
  let parsed
  try {
    parsed = new URL(urlStr)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  const host = parsed.hostname.toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return false
  }
  // Reject IPv6 loopback / link-local
  if (host === '::1' || host === '[::1]' || host.startsWith('fe80:') || host.startsWith('[fe80:')) {
    return false
  }
  // Reject IPv4 private / loopback / metadata ranges
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])]
    if (a === 127 || a === 10 || a === 0) return false
    if (a === 169 && b === 254) return false
    if (a === 192 && b === 168) return false
    if (a === 172 && b >= 16 && b <= 31) return false
  }
  return true
}

function readText(val) {
  if (!val) return ''
  if (typeof val === 'string') return val
  if (typeof val === 'object') {
    if (typeof val.__cdata === 'string') return val.__cdata
    if (typeof val['#text'] === 'string') return val['#text']
  }
  return String(val)
}

function decodeHtmlEntities(text) {
  return text
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''
    })
}

function stripHtml(raw) {
  return decodeHtmlEntities(
    readText(raw)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()
}

function pickAtomLink(linkField) {
  if (!linkField) return ''
  if (typeof linkField === 'string') return linkField.trim()
  const list = Array.isArray(linkField) ? linkField : [linkField]
  const alternate = list.find((l) => l && (!l['@_rel'] || l['@_rel'] === 'alternate') && l['@_href'])
  const first = alternate || list.find((l) => l && l['@_href'])
  return first ? String(first['@_href']).trim() : ''
}

function toArray(value) {
  if (!value) return []
  return Array.isArray(value) ? value : [value]
}

export function parseFeedXml(xmlText, feedMeta = {}) {
  if (!xmlText || typeof xmlText !== 'string') return []
  const doc = xmlParser.parse(xmlText)
  const items = []

  const rssItems = toArray(doc?.rss?.channel?.item)
  for (const item of rssItems) {
    const title = stripHtml(item.title)
    const url = readText(item.link).trim()
    const publishedAt = readText(item.pubDate || item['dc:date'] || '').trim()
    const summary = stripHtml(item.description || item['content:encoded'] || '').slice(0, 600)
    if (title && isSafePublicHttpsUrl(url)) {
      items.push({
        id: url,
        title,
        url,
        publishedAt,
        summary,
        source: feedMeta.name || 'RSS',
        category: feedMeta.category || 'ai-news',
        weight: feedMeta.weight ?? 1.0,
      })
    }
  }

  const atomEntries = toArray(doc?.feed?.entry)
  for (const entry of atomEntries) {
    const title = stripHtml(entry.title)
    const url = pickAtomLink(entry.link)
    const publishedAt = readText(entry.updated || entry.published || '').trim()
    const summary = stripHtml(entry.summary || entry.content || '').slice(0, 600)
    if (title && isSafePublicHttpsUrl(url)) {
      items.push({
        id: url,
        title,
        url,
        publishedAt,
        summary,
        source: feedMeta.name || 'Atom',
        category: feedMeta.category || 'ai-news',
        weight: feedMeta.weight ?? 1.0,
      })
    }
  }

  return items
}

function parseHnJson(payload, feedMeta = {}) {
  const hits = Array.isArray(payload?.hits) ? payload.hits : []
  return hits
    .filter((hit) => hit && hit.title && hit.url && isSafePublicHttpsUrl(hit.url))
    .map((hit) => ({
      id: hit.url,
      title: stripHtml(hit.title),
      url: hit.url.trim(),
      publishedAt: hit.created_at || '',
      summary: stripHtml(hit.story_text || `Hacker News discussion (${hit.points ?? 0} points, ${hit.num_comments ?? 0} comments).`).slice(0, 600),
      source: feedMeta.name || 'Hacker News',
      category: feedMeta.category || 'agents',
      weight: feedMeta.weight ?? 1.1,
      points: Number(hit.points ?? 0),
    }))
}

export function scoreCandidate(candidate, recentCategories = [], now = new Date()) {
  const combined = `${candidate.title || ''} ${candidate.summary || ''}`
  if (LOW_SIGNAL_PATTERNS.test(combined)) return 1.0

  // Base score starts from feed weight (scaled nicely into 0..10).
  let score = 4.0 * (candidate.weight ?? 1.0)

  // Recency boost: fresh items (<= 12h) earn up to +2.5, 48h earns +0.5.
  const publishedMs = Date.parse(candidate.publishedAt || '')
  if (Number.isFinite(publishedMs)) {
    const ageHours = Math.max(0, (now.getTime() - publishedMs) / 3_600_000)
    if (ageHours <= 12) score += 2.3
    else if (ageHours <= 24) score += 1.6
    else if (ageHours <= 48) score += 0.9
    else score -= 2.0
  }

  // Topic affinity boost.
  let topicBonus = 0
  for (const kw of BOOST_KEYWORDS) {
    if (kw.re.test(combined)) topicBonus += kw.bonus
  }
  score += Math.min(2.8, topicBonus)

  // Community traction boost (HN points when present).
  if (typeof candidate.points === 'number' && candidate.points > 20) {
    score += Math.min(1.2, Math.log10(candidate.points) * 0.55)
  }

  // Keep pure cybersecurity secondary unless it overlaps AI/agents/models.
  if (candidate.category === 'cybersecurity' && !/\b(ai|llm|agent|model|gpt|claude|gemini|prompt injection)\b/i.test(combined)) {
    score -= 1.4
  }

  // Mild penalty if the same category was used in recent posts to keep variety high.
  const recentHits = recentCategories.slice(-3).filter((cat) => cat === candidate.category).length
  score -= recentHits * 0.8

  return Number(Math.max(0, Math.min(10, score)).toFixed(2))
}

async function fetchWithTimeout(url, fetchImpl, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'user-agent': 'ai-social-pulse/1.0 (+personal-news-reader)' },
    })
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchCandidates({
  feeds = DEFAULT_FEEDS,
  history = {},
  maxAgeHours = 48,
  now = new Date(),
  fetchImpl = fetch,
  limit = 12,
} = {}) {
  const postedUrls = new Set((history.postedUrls || []).map((u) => String(u).trim()))
  const recentCategories = (history.posts || []).slice(-5).map((p) => p.category).filter(Boolean)
  const seenUrls = new Set()
  const errors = []
  const rawItems = []

  const results = await Promise.allSettled(
    feeds.map(async (feed) => {
      if (!isSafePublicHttpsUrl(feed.url)) {
        throw new Error(`Blocked unsafe feed URL: ${feed.url}`)
      }
      const res = await fetchWithTimeout(feed.url, fetchImpl)
      if (!res.ok) {
        throw new Error(`${feed.name} returned HTTP ${res.status}`)
      }
      if (feed.type === 'hn') {
        const json = await res.json()
        return parseHnJson(json, feed)
      }
      const xml = await res.text()
      return parseFeedXml(xml, feed)
    }),
  )

  for (let i = 0; i < results.length; i += 1) {
    const r = results[i]
    if (r.status === 'fulfilled') {
      rawItems.push(...r.value)
    } else {
      errors.push(`${feeds[i].name}: ${r.reason?.message || 'fetch failed'}`)
    }
  }

  const maxAgeMs = maxAgeHours * 3_600_000
  const candidates = []

  for (const item of rawItems) {
    const cleanUrl = item.url.split('#')[0]
    if (postedUrls.has(cleanUrl) || seenUrls.has(cleanUrl)) continue

    const publishedMs = Date.parse(item.publishedAt || '')
    if (Number.isFinite(publishedMs) && now.getTime() - publishedMs > maxAgeMs) continue

    seenUrls.add(cleanUrl)
    const normalized = { ...item, url: cleanUrl, id: cleanUrl }
    normalized.score = scoreCandidate(normalized, recentCategories, now)
    candidates.push(normalized)
  }

  candidates.sort((a, b) => b.score - a.score)
  const selected = candidates.slice(0, limit).map((c, idx) => ({
    ...c,
    id: `S${idx + 1}`,
  }))

  return {
    candidates: selected,
    bestScore: selected.length > 0 ? selected[0].score : 0,
    errors,
  }
}
