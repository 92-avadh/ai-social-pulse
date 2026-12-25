import test from 'node:test'
import assert from 'node:assert/strict'
import {
  checkDeterministicQuality,
  discoverTopicWithGemini,
  generateDraft,
  rateDraft,
} from '../src/llm.js'

const sampleCandidate = {
  id: 'S1',
  title: 'New Agent Checkpoints Cut Broken Tool Runs in Half',
  url: 'https://news.example/agent-checkpoints',
  source: 'TechCrunch AI',
  category: 'agents',
  publishedAt: '2026-12-25T08:00:00Z',
  summary: 'Adding verifiable step checkpoints reduced multi-step tool failures from 40% to 18% in internal developer tests.',
}

const goodDraft = {
  selectedStoryId: 'S1',
  sourceUrl: 'https://news.example/agent-checkpoints',
  category: 'agents',
  hookStyle: 'sharp-observation',
  linkedinPost:
    'Most agent demos look magical until step 7 hits a messy API error.\n\nThis checkpoint update caught my eye because it cuts failed multi-step runs from 40% down to 18% in internal tests by forcing small verification stops instead of letting the bot freestyle forever.\n\nBoring reliability work is quietly deciding which agent tools people actually leave running.\n\nWhere are you seeing AI agents break most often right now?',
  redditTitle: 'Checkpoints cutting multi-step agent failures from 40% to 18% actually makes sense',
  redditBody:
    'Read about the new verifiable checkpoint approach today. In their internal tests, stopping to check state cut multi-step tool failures noticeably compared to letting agents freestyle. Feels like reliability is the real bottleneck now. For anyone running agents daily, what failure mode still bites you most?',
  suggestedSubreddit: 'r/AI_Agents',
  whyExciting: 'Tangible reliability win for real-world AI agents.',
}

test('checkDeterministicQuality accepts clean grounded human post', () => {
  const res = checkDeterministicQuality(goodDraft, new Set([sampleCandidate.url]))
  assert.equal(res.ok, true)
  assert.equal(res.reasons.length, 0)
})

test('checkDeterministicQuality flags AI slop, self-promo, and ungrounded URLs', () => {
  const badDraft = {
    ...goodDraft,
    sourceUrl: 'https://hallucinated.example/fake',
    linkedinPost:
      "In today's fast-paced world, this game-changer is revolutionizing AI! As a BCA graduate admitted to Master of Cybersecurity at Newcastle University, I built something similar. Let's dive in! #AI #ML #Tech #Future #Innovation #Coding #Bots",
  }
  const res = checkDeterministicQuality(badDraft, new Set([sampleCandidate.url]))
  assert.equal(res.ok, false)
  assert.ok(res.reasons.some((r) => /ungrounded|source url/i.test(r)))
  assert.ok(res.reasons.some((r) => /slop/i.test(r)))
  assert.ok(res.reasons.some((r) => /self-promo/i.test(r)))
  assert.ok(res.reasons.some((r) => /hashtag/i.test(r)))
})

test('generateDraft calls Gemini native endpoint with x-goog-api-key header', async () => {
  let seenUrl = ''
  let seenHeaderKey = ''
  const fakeFetch = async (url, init) => {
    seenUrl = url
    seenHeaderKey = init.headers['x-goog-api-key']
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(goodDraft) }] } }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }

  const out = await generateDraft({
    candidates: [sampleCandidate],
    learningContext: 'Avoid repetition.',
    config: { geminiApiKey: 'AQ.test-key', geminiModel: 'gemini-3.5-flash-lite', xaiApiKey: 'xai-test', xaiModel: 'grok-3-mini' },
    fetchImpl: fakeFetch,
  })

  assert.equal(out.provider, 'gemini')
  assert.match(seenUrl, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3\.5-flash-lite:generateContent$/)
  assert.equal(seenHeaderKey, 'AQ.test-key')
  assert.equal(out.draft.sourceUrl, sampleCandidate.url)
})

test('generateDraft falls back seamlessly to xAI Grok when Gemini returns 429', async () => {
  const calls = []
  const fakeFetch = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization })
    if (url.includes('generativelanguage.googleapis.com')) {
      return new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), { status: 429 })
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(goodDraft) } }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }

  const out = await generateDraft({
    candidates: [sampleCandidate],
    learningContext: 'Keep it natural.',
    config: { geminiApiKey: 'AQ.test-key', geminiModel: 'gemini-3.5-flash-lite', xaiApiKey: 'xai-test-key', xaiModel: 'grok-3-mini' },
    fetchImpl: fakeFetch,
  })

  assert.equal(out.provider, 'grok')
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url, 'https://api.x.ai/v1/chat/completions')
  assert.equal(calls[1].auth, 'Bearer xai-test-key')
})

test('rateDraft uses cross-model reviewer (Grok reviews Gemini draft) and falls back if reviewer fails', async () => {
  const ratingPayload = {
    hook: 9,
    humanVoice: 9,
    curiosity: 8,
    grounding: 9,
    originality: 8,
    zeroSelfPromo: 10,
    totalScore: 8.8,
    issues: [],
    improvements: ['Trim one extra word in paragraph 2.'],
  }

  const calls = []
  const fakeFetch = async (url) => {
    calls.push(url)
    if (url.includes('api.x.ai')) {
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(ratingPayload) } }] }),
        { status: 200 },
      )
    }
    throw new Error('Unexpected call to Gemini')
  }

  const rated = await rateDraft({
    draft: goodDraft,
    candidate: sampleCandidate,
    learningContext: '',
    draftProvider: 'gemini',
    config: { geminiApiKey: 'AQ.key', geminiModel: 'gemini-3.5-flash-lite', xaiApiKey: 'xai-key', xaiModel: 'grok-3-mini' },
    fetchImpl: fakeFetch,
  })

  assert.equal(rated.reviewer, 'grok')
  assert.equal(rated.rating.totalScore, 8.8)
  assert.equal(rated.deterministic.ok, true)
  assert.equal(calls.length, 1)
})

test('discoverTopicWithGemini extracts only safe public https grounding URLs', async () => {
  const payload = {
    candidates: [
      {
        content: {
          parts: [
            {
              text: JSON.stringify({
                stories: [
                  {
                    title: 'Open Source Blender AI Add-on Trending',
                    url: 'https://www.blendernation.com/2026/12/ai-addon/',
                    summary: 'Fast retopology directly inside Blender.',
                    category: 'blender-3d',
                  },
                  {
                    title: 'Unsafe Local Link',
                    url: 'http://127.0.0.1/evil',
                    summary: 'Should be rejected.',
                    category: 'ai-news',
                  },
                ],
              }),
            },
          ],
        },
        groundingMetadata: {
          groundingChunks: [
            { web: { uri: 'https://www.blendernation.com/2026/12/ai-addon/', title: 'Blender Nation' } },
          ],
        },
      },
    ],
  }

  let bodySent = null
  const fakeFetch = async (_url, init) => {
    bodySent = JSON.parse(init.body)
    return new Response(JSON.stringify(payload), { status: 200 })
  }

  const stories = await discoverTopicWithGemini({
    learningContext: 'AI, agents, Blender',
    config: { geminiApiKey: 'AQ.key', geminiModel: 'gemini-3.5-flash-lite' },
    fetchImpl: fakeFetch,
  })

  assert.deepEqual(bodySent.tools, [{ google_search: {} }])
  assert.equal(stories.length, 1)
  assert.equal(stories[0].url, 'https://www.blendernation.com/2026/12/ai-addon/')
})
