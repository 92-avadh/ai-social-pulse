import { z } from 'zod'
import { isSafePublicHttpsUrl } from './feeds.js'

const LLM_TIMEOUT_MS = 45_000
const DEFAULT_RETRY_BASE_MS = 1_500
const RETRYABLE_SERVER_STATUSES = new Set([500, 502, 503, 504])
const MODEL_FALLBACK_STATUSES = new Set([404, 429, 500, 502, 503, 504])

const BANNED_SLOP_PATTERNS = [
  /in today'?s fast-paced world/i,
  /\bgame[- ]?changer\b/i,
  /\brevolutioniz(e|ing|ed)\b/i,
  /\blet'?s dive in\b/i,
  /\bin the ever-evolving\b/i,
  /\bdelve into\b/i,
  /\bunlock(ing)? the full potential\b/i,
  /\btestament to\b/i,
  /\bthrilled to announce\b/i,
  /\bgroundbreaking paradigm shift\b/i,
  /\bhere'?s the kicker\b/i,
  /\bstop scrolling\b/i,
]

const SELF_PROMO_PATTERNS = [
  /\bas a bca\b/i,
  /\bnewcastle university\b/i,
  /\bmaster of cybersecurity\b/i,
  /\bi('?m| am) (currently )?(studying|building|working on|starting my master|moving to australia)\b/i,
  /\bi (just )?(built|created|launched|graduated|got admitted)\b/i,
  /\bmy (upcoming|next) (project|degree|master|journey)\b/i,
  /\bwhat i('?ve| have) done\b/i,
  /\bwhat i will do\b/i,
  /\bhire me\b/i,
  /\bdm me for\b/i,
]

export const DraftSchema = z
  .object({
    selectedStoryId: z.string().min(1),
    sourceUrl: z.string().url(),
    category: z.string().min(1).max(40),
    hookStyle: z.string().min(1).max(40),
    linkedinPost: z.string().min(120).max(2400),
    whyExciting: z.string().min(5).max(300),
  })
  .strict()

export const RatingSchema = z
  .object({
    hook: z.number().min(0).max(10),
    humanVoice: z.number().min(0).max(10),
    curiosity: z.number().min(0).max(10),
    grounding: z.number().min(0).max(10),
    originality: z.number().min(0).max(10),
    zeroSelfPromo: z.number().min(0).max(10),
    totalScore: z.number().min(0).max(10),
    issues: z.array(z.string()).default([]),
    improvements: z.array(z.string()).default([]),
  })
  .strict()

const DiscoverySchema = z
  .object({
    stories: z
      .array(
        z.object({
          title: z.string().min(5),
          url: z.string().url(),
          summary: z.string().min(10),
          category: z.string().min(1).default('ai-news'),
        }),
      )
      .min(1),
  })
  .strict()

function extractJsonObject(rawText) {
  const text = String(rawText || '').trim()
  if (!text) throw new Error('Empty LLM response')
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : text
  const firstBrace = candidate.indexOf('{')
  const lastBrace = candidate.lastIndexOf('}')
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error('No JSON object found in LLM response')
  }
  return JSON.parse(candidate.slice(firstBrace, lastBrace + 1))
}

function countHashtags(text) {
  return (String(text).match(/(?:^|\s)#[A-Za-z0-9_]+/g) || []).length
}

function countEmojis(text) {
  return (String(text).match(/\p{Extended_Pictographic}/gu) || []).length
}

export function checkDeterministicQuality(draft, validUrls = new Set()) {
  const reasons = []
  let penalty = 0
  const combined = draft.linkedinPost

  if (!validUrls.has(draft.sourceUrl)) {
    reasons.push(`Ungrounded source URL: ${draft.sourceUrl} was not in fetched candidates`)
    penalty += 4
  }

  for (const re of BANNED_SLOP_PATTERNS) {
    if (re.test(combined)) {
      reasons.push(`AI slop phrase detected: ${re.source}`)
      penalty += 1.5
    }
  }

  for (const re of SELF_PROMO_PATTERNS) {
    if (re.test(combined)) {
      reasons.push(`Self-promo or bio mention detected: ${re.source}`)
      penalty += 3
    }
  }

  if (countHashtags(draft.linkedinPost) > 4) {
    reasons.push('Too many hashtags on LinkedIn post (keep to 0-4 max)')
    penalty += 0.8
  }

  if (countEmojis(draft.linkedinPost) > 4) {
    reasons.push('Too many emojis on LinkedIn post (keep subtle, 0-3 max)')
    penalty += 0.8
  }

  return {
    ok: reasons.length === 0,
    reasons,
    penalty: Number(Math.min(10, penalty).toFixed(2)),
  }
}

async function fetchWithTimeout(url, init, fetchImpl, timeoutMs = LLM_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function computeBackoffMs(attempt, baseMs = DEFAULT_RETRY_BASE_MS) {
  if (baseMs <= 0) return 0
  const jitter = Math.floor(Math.random() * Math.max(1, Math.round(baseMs * 0.3)))
  return baseMs * 2 ** attempt + jitter
}

export async function callGemini(
  prompt,
  config,
  { useSearchGrounding = false, fetchImpl = fetch, temperature = 0.8, maxRetries, retryBaseMs } = {},
) {
  if (!config.geminiApiKey) throw new Error('GEMINI_API_KEY is not configured')
  const primaryModel = config.geminiModel || 'gemini-3.5-flash-lite'
  const fallbackModels = Array.isArray(config.geminiFallbackModels) ? config.geminiFallbackModels : []
  const models = [...new Set([primaryModel, ...fallbackModels].map((m) => String(m || '').trim()).filter(Boolean))]
  const retries = Number.isFinite(maxRetries)
    ? Math.max(0, maxRetries)
    : Number.isFinite(config.geminiMaxRetries)
      ? Math.max(0, config.geminiMaxRetries)
      : 2
  const baseDelayMs = Number.isFinite(retryBaseMs)
    ? Math.max(0, retryBaseMs)
    : Number.isFinite(config.geminiRetryBaseMs)
      ? Math.max(0, config.geminiRetryBaseMs)
      : DEFAULT_RETRY_BASE_MS

  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature,
      ...(useSearchGrounding ? {} : { responseMimeType: 'application/json' }),
    },
    ...(useSearchGrounding ? { tools: [{ google_search: {} }] } : {}),
  }

  const errors = []

  for (let mIdx = 0; mIdx < models.length; mIdx += 1) {
    const model = models[mIdx]
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`

    for (let attempt = 0; attempt <= retries; attempt += 1) {
      let res
      try {
        res = await fetchWithTimeout(
          url,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-goog-api-key': config.geminiApiKey,
            },
            body: JSON.stringify(body),
          },
          fetchImpl,
        )
      } catch (networkErr) {
        const msg = `Gemini (${model}) network error: ${networkErr.message}`
        if (attempt < retries) {
          const delay = computeBackoffMs(attempt, baseDelayMs)
          console.warn(`[gemini] ${msg} — retrying in ${delay}ms (${attempt + 1}/${retries})`)
          if (delay > 0) await sleep(delay)
          continue
        }
        errors.push(msg)
        break
      }

      if (res.ok) {
        const data = await res.json()
        const text = (data?.candidates?.[0]?.content?.parts || [])
          .map((p) => p?.text || '')
          .join('\n')
          .trim()
        const groundingChunks = data?.candidates?.[0]?.groundingMetadata?.groundingChunks || []
        if (mIdx > 0 || attempt > 0) {
          console.log(`[gemini] Succeeded with model=${model} attempt=${attempt + 1}`)
        }
        return { text, groundingChunks, model }
      }

      const errText = await res.text().catch(() => '')
      const err = new Error(`Gemini (${model}) HTTP ${res.status}: ${errText.slice(0, 240)}`)
      err.status = res.status

      if (RETRYABLE_SERVER_STATUSES.has(res.status) && attempt < retries) {
        const delay = computeBackoffMs(attempt, baseDelayMs)
        console.warn(`[gemini] ${model} HTTP ${res.status} — retrying in ${delay}ms (${attempt + 1}/${retries})`)
        if (delay > 0) await sleep(delay)
        continue
      }

      errors.push(err.message)
      if (!MODEL_FALLBACK_STATUSES.has(res.status)) {
        throw err
      }
      if (mIdx < models.length - 1) {
        console.warn(`[gemini] ${model} HTTP ${res.status} — falling back to ${models[mIdx + 1]}`)
      }
      break
    }
  }

  const finalErr = new Error(errors.join(' -> '))
  throw finalErr
}

export async function callGrok(prompt, config, { fetchImpl = fetch, temperature = 0.8 } = {}) {
  if (!config.xaiApiKey) throw new Error('XAI_API_KEY is not configured')
  const model = config.xaiModel || 'grok-3-mini'
  const res = await fetchWithTimeout(
    'https://api.x.ai/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${config.xaiApiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature,
        messages: [
          {
            role: 'system',
            content: 'You respond ONLY with valid JSON matching the requested schema. No prose outside JSON.',
          },
          { role: 'user', content: prompt },
        ],
      }),
    },
    fetchImpl,
  )

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    const err = new Error(`xAI Grok HTTP ${res.status}: ${errText.slice(0, 240)}`)
    err.status = res.status
    throw err
  }

  const data = await res.json()
  const text = data?.choices?.[0]?.message?.content || ''
  return { text }
}

export async function discoverTopicWithGemini({ learningContext = '', config, fetchImpl = fetch }) {
  const prompt = `Search the web for 3 genuinely exciting, brand-new tech stories from the LAST 24-48 HOURS about:
- AI models (OpenAI/ChatGPT, Anthropic/Claude, Google/Gemini, xAI, Meta, open-source LLMs)
- AI agents, bots, automation, coding tools
- Blender, 3D creative tech, generative media
- Optional light mix of AI + cybersecurity

${learningContext}

Return STRICT JSON only (no markdown outside JSON):
{
  "stories": [
    {
      "title": "Exact headline",
      "url": "https://real-source-url-from-search",
      "summary": "2-3 factual sentences from the article",
      "category": "models | agents | blender-3d | ml-opensource | ai-news | cybersecurity"
    }
  ]
}`

  const { text, groundingChunks } = await callGemini(prompt, config, {
    useSearchGrounding: true,
    fetchImpl,
    temperature: 0.4,
  })
  const parsed = DiscoverySchema.parse(extractJsonObject(text))

  const groundedSet = new Set(
    groundingChunks
      .map((chunk) => chunk?.web?.uri)
      .filter((u) => typeof u === 'string' && isSafePublicHttpsUrl(u)),
  )

  return parsed.stories
    .filter((s) => isSafePublicHttpsUrl(s.url))
    .map((s, idx) => ({
      id: `G${idx + 1}`,
      title: s.title,
      url: s.url,
      summary: s.summary,
      source: groundedSet.has(s.url) ? 'Gemini Search Grounding' : 'Gemini Search',
      category: s.category,
      publishedAt: new Date().toISOString(),
      score: groundedSet.has(s.url) ? 7.8 : 6.8,
    }))
}

function buildDraftPrompt({ candidates, learningContext, critiqueFeedback }) {
  const listText = candidates
    .map(
      (c) =>
        `[${c.id}] (${c.category}, ${c.source}, score ${c.score ?? 'n/a'})\nTitle: ${c.title}\nURL: ${c.url}\nSummary: ${c.summary}`,
    )
    .join('\n\n')

  const feedbackBlock = critiqueFeedback
    ? `\nPREVIOUS DRAFT FEEDBACK — FIX EVERY ITEM BELOW:\n${critiqueFeedback}\n`
    : ''

  return `You are ghostwriting a genuine, excited, deeply human daily tech reaction for a curious AI & tech explorer (who loves AI, ML, bots, AI agents, Blender/3D creative tools, new ChatGPT/Claude/Gemini/open-source releases, and occasional AI+security tech).

HARD RULES:
1. Pick the ONE most exciting, concrete story from the candidate list below. Use ONLY facts present in its title/summary — do NOT invent benchmarks, prices, or quotes.
2. Copy its exact "id" into selectedStoryId and exact "url" into sourceUrl.
3. Sound like a real enthusiastic human typing a thoughtful mini-blog — varied sentence rhythm, honest curiosity, concrete observation.
4. ZERO self-promo or biography: DO NOT mention what the author built, graduated from, studies, university admission, or future plans.
5. NO AI slop clichés ("game-changer", "revolutionizing", "in today's fast-paced world", "let's dive in", "delve", "thrilled to announce").
6. LinkedIn post: aim for about 250 words (220-280 words, medium length — not too short and not stretched long). Write 2-3 clear, well-explained paragraphs that unpack the best idea from the story in helpful detail without boring the reader. Use the simplest, everyday English words so any normal reader can understand every sentence on the first read — avoid hard vocabulary, fancy words, and heavy jargon (if a tech term from the story is needed, explain it in plain simple words right away). Keep sentences short and clear, max 2 subtle hashtags (or 0), max 2 subtle emojis (or 0), include the source URL naturally on the last line or as context, and end with 1 simple, easy-to-answer curiosity question.

${learningContext}
${feedbackBlock}
CANDIDATE STORIES:
${listText}

Return STRICT JSON matching:
{
  "selectedStoryId": "S1",
  "sourceUrl": "https://exact-url-from-candidate",
  "category": "agents | models | blender-3d | ml-opensource | ai-news | cybersecurity",
  "hookStyle": "sharp-observation | surprise-detail | myth-vs-reality | playful-reaction | question-first",
  "linkedinPost": "...",
  "whyExciting": "1 crisp sentence"
}`
}

export async function generateDraft({ candidates, learningContext = '', critiqueFeedback = '', config, fetchImpl = fetch }) {
  if (!candidates || candidates.length === 0) {
    throw new Error('Cannot generate draft without candidate stories')
  }
  const validUrls = new Set(candidates.map((c) => c.url))
  const prompt = buildDraftPrompt({ candidates, learningContext, critiqueFeedback })
  const errors = []

  const providers = []
  if (config.geminiApiKey) providers.push('gemini')
  if (config.xaiApiKey) providers.push('grok')
  if (providers.length === 0) {
    throw new Error('Neither GEMINI_API_KEY nor XAI_API_KEY is configured')
  }

  for (const provider of providers) {
    try {
      const response =
        provider === 'gemini'
          ? await callGemini(prompt, config, { fetchImpl, temperature: 0.85 })
          : await callGrok(prompt, config, { fetchImpl, temperature: 0.85 })
      const parsed = DraftSchema.parse(extractJsonObject(response.text))
      if (!validUrls.has(parsed.sourceUrl)) {
        throw new Error(`Model returned ungrounded URL: ${parsed.sourceUrl}`)
      }
      return { draft: parsed, provider }
    } catch (err) {
      errors.push(`${provider}: ${err.message}`)
    }
  }

  throw new Error(`All draft providers failed — ${errors.join(' | ')}`)
}

export async function rateDraft({ draft, candidate, learningContext = '', draftProvider = 'gemini', config, fetchImpl = fetch }) {
  const validUrls = new Set(candidate ? [candidate.url] : [draft.sourceUrl])
  const deterministic = checkDeterministicQuality(draft, validUrls)

  const reviewPrompt = `Be a blunt, high-standards editor rating a social media reaction draft.

SOURCE FACTS:
Title: ${candidate?.title || 'n/a'}
URL: ${candidate?.url || draft.sourceUrl}
Summary: ${candidate?.summary || 'n/a'}

DRAFT TO RATE:
LinkedIn:
${draft.linkedinPost}

${learningContext ? `VOICE GUIDELINES:\n${learningContext.slice(0, 800)}\n` : ''}
Score 0-10 strictly on:
- hook (does line 1 make someone pause and read?)
- humanVoice (sounds like a real curious person using the simplest everyday English? Zero hard/fancy words, heavy jargon, or corporate/AI slop?)
- curiosity (ends with an authentic question worth replying to?)
- grounding (every factual claim supported by SOURCE FACTS above?)
- originality (fresh angle that explains the best idea clearly in 2-3 medium paragraphs around ~250 words — detailed enough to be helpful, not too short or dragged out?)
- zeroSelfPromo (zero mention of degrees, jobs, university, "what I built/will do"?)

Return STRICT JSON only:
{
  "hook": 0-10,
  "humanVoice": 0-10,
  "curiosity": 0-10,
  "grounding": 0-10,
  "originality": 0-10,
  "zeroSelfPromo": 0-10,
  "totalScore": 0-10,
  "issues": ["specific flaw"],
  "improvements": ["concrete edit instruction"]
}`

  // Prefer cross-model critique: Grok critiques Gemini drafts and vice versa.
  const order = draftProvider === 'gemini' ? ['grok', 'gemini'] : ['gemini', 'grok']
  const availableOrder = order.filter((p) => (p === 'gemini' ? config.geminiApiKey : config.xaiApiKey))

  for (const reviewer of availableOrder) {
    try {
      const res =
        reviewer === 'gemini'
          ? await callGemini(reviewPrompt, config, { fetchImpl, temperature: 0.2 })
          : await callGrok(reviewPrompt, config, { fetchImpl, temperature: 0.2 })
      const parsed = RatingSchema.parse(extractJsonObject(res.text))
      const adjustedScore = Number(Math.max(0, parsed.totalScore - deterministic.penalty).toFixed(2))
      return {
        rating: {
          ...parsed,
          totalScore: adjustedScore,
          issues: [...deterministic.reasons, ...parsed.issues],
        },
        reviewer,
        deterministic,
      }
    } catch {
      // Try the next available reviewer
    }
  }

  // Fallback purely deterministic score if LLM reviewers are temporarily unavailable.
  const fallbackScore = Number(Math.max(0, 7.8 - deterministic.penalty).toFixed(2))
  return {
    rating: {
      hook: fallbackScore,
      humanVoice: fallbackScore,
      curiosity: fallbackScore,
      grounding: validUrls.has(draft.sourceUrl) ? 8 : 0,
      originality: fallbackScore,
      zeroSelfPromo: deterministic.reasons.some((r) => /self-promo/i.test(r)) ? 2 : 9,
      totalScore: fallbackScore,
      issues: deterministic.reasons,
      improvements: deterministic.reasons.length ? ['Fix the deterministic issues listed above.'] : [],
    },
    reviewer: 'deterministic-only',
    deterministic,
  }
}
