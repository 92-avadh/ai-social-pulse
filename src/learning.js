import fs from 'node:fs/promises'
import path from 'node:path'

const HISTORY_RETENTION_DAYS = 90
const MAX_TOP_EXAMPLES = 5

export const DEFAULT_HISTORY = {
  lastPostedDate: null,
  lastTokenWarningDate: null,
  recentSlotHours: [],
  postedUrls: [],
  posts: [],
}

export const DEFAULT_LEARNINGS = {
  updatedAt: null,
  categories: {},
  hookStyles: {},
  providers: {},
  lessons: [
    'Lead with the single most surprising or tangible detail instead of summarizing the headline.',
    'Keep sentences varied — mix one crisp reaction line with short clear explanations.',
    'End with one genuine curiosity question that invites real builders to share what they think or tried.',
    'Never mention personal credentials, degrees, university admissions, or what the author built/is doing/will do.',
  ],
  topExamples: [],
}

export async function loadJsonState(filePath, fallback) {
  try {
    const raw = await fs.readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') return parsed
    return structuredClone(fallback)
  } catch {
    return structuredClone(fallback)
  }
}

export async function saveJsonState(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

export async function loadVoiceExamples(filePath) {
  try {
    return (await fs.readFile(filePath, 'utf8')).trim()
  } catch {
    return ''
  }
}

function updateStatBucket(buckets, key, score) {
  if (!key) return buckets
  const prev = buckets[key] || { count: 0, avgScore: 0 }
  const nextCount = prev.count + 1
  const nextAvg = Number(((prev.avgScore * prev.count + score) / nextCount).toFixed(2))
  return {
    ...buckets,
    [key]: { count: nextCount, avgScore: nextAvg },
  }
}

function engagementBonus(engagement) {
  if (!engagement || typeof engagement !== 'object') return 0
  const likes = Number(engagement.likes || 0)
  const comments = Number(engagement.comments || 0)
  return likes * 0.05 + comments * 0.25
}

export function recordPublishedPost(history = {}, learnings = {}, postEntry, now = new Date()) {
  const cutoffMs = now.getTime() - HISTORY_RETENTION_DAYS * 86_400_000

  const existingPosts = Array.isArray(history.posts) ? history.posts : []
  const newPost = {
    date: postEntry.date,
    url: postEntry.url,
    title: postEntry.title,
    category: postEntry.category,
    hookStyle: postEntry.hookStyle,
    provider: postEntry.provider || 'unknown',
    score: Number(postEntry.score || 0),
    engagement: postEntry.engagement || null,
  }

  const keptPosts = [...existingPosts, newPost].filter((p) => {
    const ms = Date.parse(p.date || '')
    return !Number.isFinite(ms) || ms >= cutoffMs
  })

  const postedUrls = Array.from(new Set(keptPosts.map((p) => p.url).filter(Boolean)))
  const recentSlotHours = [...(history.recentSlotHours || [])]
  if (Number.isFinite(postEntry.slotHour)) {
    recentSlotHours.push(Number(postEntry.slotHour))
  }

  const nextHistory = {
    ...DEFAULT_HISTORY,
    ...history,
    lastPostedDate: postEntry.date || history.lastPostedDate,
    recentSlotHours: recentSlotHours.slice(-7),
    postedUrls,
    posts: keptPosts,
  }

  const scoreValue = Number(postEntry.score || 0)
  const candidateExample = {
    title: postEntry.title,
    category: postEntry.category,
    hookStyle: postEntry.hookStyle,
    score: scoreValue,
    engagementScore: Number((scoreValue + engagementBonus(postEntry.engagement)).toFixed(2)),
    snippet: String(postEntry.linkedinPost || '').slice(0, 260).trim(),
  }

  const mergedExamples = [...(learnings.topExamples || []), candidateExample]
    .filter((ex) => ex.snippet)
    .sort((a, b) => (b.engagementScore ?? b.score ?? 0) - (a.engagementScore ?? a.score ?? 0))
    .slice(0, MAX_TOP_EXAMPLES)

  const nextLearnings = {
    ...DEFAULT_LEARNINGS,
    ...learnings,
    updatedAt: now.toISOString(),
    categories: updateStatBucket(learnings.categories || {}, postEntry.category, scoreValue),
    hookStyles: updateStatBucket(learnings.hookStyles || {}, postEntry.hookStyle, scoreValue),
    providers: updateStatBucket(learnings.providers || {}, postEntry.provider, scoreValue),
    topExamples: mergedExamples,
  }

  return { history: nextHistory, learnings: nextLearnings }
}

function formatTopBuckets(buckets = {}, limit = 4) {
  return Object.entries(buckets)
    .sort((a, b) => (b[1].avgScore || 0) - (a[1].avgScore || 0))
    .slice(0, limit)
    .map(([key, stats]) => `${key} (avg ${stats.avgScore}/10 across ${stats.count})`)
    .join(', ')
}

export function buildLearningContext(history = {}, learnings = {}, voiceExamples = '') {
  const recentTopics = (history.posts || [])
    .slice(-10)
    .map((p) => `- ${p.date}: [${p.category}] ${p.title}`)
    .join('\n')

  const topCategories = formatTopBuckets(learnings.categories)
  const topHooks = formatTopBuckets(learnings.hookStyles)
  const lessons = (learnings.lessons || []).map((l) => `- ${l}`).join('\n')

  const winningPast = (learnings.topExamples || [])
    .slice(0, 3)
    .map((ex) => `- (${ex.hookStyle}, score ${ex.score}/10) "${ex.snippet}"`)
    .join('\n')

  return [
    'RECENT POSTS TO AVOID REPEATING:',
    recentTopics || '- (None yet)',
    '',
    'PERFORMANCE INSIGHTS (LEARNED FROM PAST POSTS):',
    topCategories ? `- Strongest categories: ${topCategories}` : '- Strongest categories: still gathering data',
    topHooks ? `- Best-scoring hook styles: ${topHooks}` : '- Best-scoring hook styles: still gathering data',
    lessons ? `Core lessons:\n${lessons}` : '',
    winningPast ? `Our highest-scoring openings:\n${winningPast}` : '',
    '',
    voiceExamples ? `REFERENCE VOICE BLUEPRINTS (style only, never copy facts):\n${voiceExamples.slice(0, 2200)}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}
