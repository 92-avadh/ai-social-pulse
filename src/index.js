import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from './config.js'
import { shouldRunNow } from './gate.js'
import { fetchCandidates } from './feeds.js'
import {
  DEFAULT_HISTORY,
  DEFAULT_LEARNINGS,
  loadJsonState,
  saveJsonState,
  loadVoiceExamples,
  recordPublishedPost,
  buildLearningContext,
} from './learning.js'
import { discoverTopicWithGemini, generateDraft, rateDraft } from './llm.js'
import { checkTokenExpiry, postToLinkedIn } from './linkedin.js'
import { createGitHubIssue } from './github.js'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HISTORY_PATH = path.join(ROOT_DIR, 'state', 'history.json')
const LEARNINGS_PATH = path.join(ROOT_DIR, 'state', 'learnings.json')
const VOICE_PATH = path.join(ROOT_DIR, 'references', 'voice-examples.md')
const DRAFTS_DIR = path.join(ROOT_DIR, 'drafts')

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function formatDraftMarkdown({ dateKey, draft, rating, provider, reviewer, linkedinStatus, postUrn }) {
  return `# Daily AI & Tech LinkedIn Post — ${dateKey}

- **Category:** ${draft.category}
- **Hook Style:** ${draft.hookStyle}
- **Source:** ${draft.sourceUrl}
- **Drafted by:** ${provider} | **Rated by:** ${reviewer} (**${rating.totalScore}/10**)
- **LinkedIn Status:** ${linkedinStatus}${postUrn ? ` (\`${postUrn}\`)` : ''}
- **Why Exciting:** ${draft.whyExciting}

## LinkedIn Post
${draft.linkedinPost}

## Quality Critique
- **Scores:** hook=${rating.hook}, voice=${rating.humanVoice}, curiosity=${rating.curiosity}, grounding=${rating.grounding}, originality=${rating.originality}, zeroSelfPromo=${rating.zeroSelfPromo}
- **Issues:** ${(rating.issues || []).length ? rating.issues.join('; ') : 'None'}
- **Improvements:** ${(rating.improvements || []).length ? rating.improvements.join('; ') : 'None'}
`
}

async function maybeWarnTokenExpiry(config, history, dateKey) {
  if (!config.linkedinTokenExpiresAt) return history
  const check = checkTokenExpiry(config.linkedinTokenExpiresAt)
  if (check.status === 'ok' || check.status === 'unknown') return history
  if (history.lastTokenWarningDate === dateKey) return history

  const label = check.status === 'expired' ? 'EXPIRED' : `expiring in ${check.daysLeft} day(s)`
  await createGitHubIssue({
    title: `[Action Needed] LinkedIn token ${label}`,
    body: `Your LinkedIn personal access token (\`w_member_social\`) is **${label}**.\n\nRun locally:\n\`\`\`bash\nLINKEDIN_CLIENT_ID=... LINKEDIN_CLIENT_SECRET=... npm run linkedin:token\n\`\`\`\nThen update GitHub Secrets: \`LINKEDIN_ACCESS_TOKEN\`, \`LINKEDIN_PERSON_URN\`, and \`LINKEDIN_TOKEN_EXPIRES_AT\`.`,
    labels: ['token-alert'],
    repo: config.githubRepo,
    token: config.githubToken,
  }).catch((err) => console.warn(`Token warning issue failed: ${err.message}`))

  return { ...history, lastTokenWarningDate: dateKey }
}

async function main() {
  const config = loadConfig()
  const now = new Date()
  let history = await loadJsonState(HISTORY_PATH, DEFAULT_HISTORY)
  const learnings = await loadJsonState(LEARNINGS_PATH, DEFAULT_LEARNINGS)
  const voiceExamples = await loadVoiceExamples(VOICE_PATH)

  const gate = shouldRunNow(now, history, config)
  console.log(
    `[gate] date=${gate.dateKey} slot=${String(gate.slot.hour).padStart(2, '0')}:${String(gate.slot.minute).padStart(2, '0')} ` +
      `run=${gate.run} reason=${gate.reason} dryRun=${config.dryRun}`,
  )

  if (!gate.run) {
    return
  }

  if (gate.waitDelayMs > 0 && !config.dryRun && !config.forcePost) {
    const mins = Math.round(gate.waitDelayMs / 60_000)
    console.log(`[gate] Waiting ${mins} min for natural non-repetitive posting time...`)
    await sleep(gate.waitDelayMs)
  }

  history = await maybeWarnTokenExpiry(config, history, gate.dateKey)
  const learningContext = buildLearningContext(history, learnings, voiceExamples)

  // Step 1: Fetch live RSS/HN feeds (0 AI quota)
  const feedResult = await fetchCandidates({
    history,
    maxAgeHours: config.maxFeedAgeHours,
    now,
  })
  console.log(
    `[feeds] candidates=${feedResult.candidates.length} bestScore=${feedResult.bestScore} errors=${feedResult.errors.length}`,
  )
  if (feedResult.errors.length > 0) {
    console.warn(`[feeds] skipped failing feeds: ${feedResult.errors.join(' | ')}`)
  }

  let candidates = feedResult.candidates

  // Step 2: Synchronized fallback — if feeds are empty or weak, ask Gemini Google Search grounding
  if ((candidates.length === 0 || feedResult.bestScore < config.minStoryScore) && config.geminiApiKey) {
    console.log('[discovery] Feed score below threshold — invoking Gemini Search grounding...')
    try {
      const discovered = await discoverTopicWithGemini({ learningContext, config })
      const postedSet = new Set(history.postedUrls || [])
      const existingUrls = new Set(candidates.map((c) => c.url))
      const freshDiscovered = discovered.filter((d) => !postedSet.has(d.url) && !existingUrls.has(d.url))
      candidates = [...freshDiscovered, ...candidates].slice(0, 12)
      console.log(`[discovery] added ${freshDiscovered.length} grounded topic(s)`)
    } catch (err) {
      console.warn(`[discovery] Gemini Search grounding failed: ${err.message}`)
    }
  }

  if (candidates.length === 0) {
    throw new Error('No fresh story candidates found from feeds or Gemini Search grounding.')
  }

  // Step 3: Draft (Gemini first -> xAI Grok fallback) + Rate (deterministic + cross-model)
  const firstAttempt = await generateDraft({ candidates, learningContext, config })
  const firstCandidate = candidates.find((c) => c.url === firstAttempt.draft.sourceUrl) || candidates[0]
  const firstRating = await rateDraft({
    draft: firstAttempt.draft,
    candidate: firstCandidate,
    learningContext,
    draftProvider: firstAttempt.provider,
    config,
  })
  let best = {
    ...firstAttempt,
    rating: firstRating.rating,
    reviewer: firstRating.reviewer,
    deterministic: firstRating.deterministic,
    candidate: firstCandidate,
  }
  console.log(
    `[draft#1] provider=${best.provider} reviewer=${best.reviewer} score=${best.rating.totalScore}/10 ok=${best.deterministic.ok}`,
  )

  // Step 4: One rewrite pass if quality is below threshold or deterministic issues exist
  if (best.rating.totalScore < config.minDraftScore || !best.deterministic.ok) {
    const feedback = [
      ...best.rating.issues.map((i) => `Issue: ${i}`),
      ...best.rating.improvements.map((i) => `Fix: ${i}`),
    ].join('\n')
    console.log('[draft#2] Score below threshold — running 1 targeted rewrite pass...')
    try {
      const retryAttempt = await generateDraft({
        candidates: [firstCandidate, ...candidates.filter((c) => c.url !== firstCandidate.url)],
        learningContext,
        critiqueFeedback: feedback,
        config,
      })
      const retryCandidate = candidates.find((c) => c.url === retryAttempt.draft.sourceUrl) || firstCandidate
      const retryRating = await rateDraft({
        draft: retryAttempt.draft,
        candidate: retryCandidate,
        learningContext,
        draftProvider: retryAttempt.provider,
        config,
      })
      console.log(
        `[draft#2] provider=${retryAttempt.provider} reviewer=${retryRating.reviewer} score=${retryRating.rating.totalScore}/10 ok=${retryRating.deterministic.ok}`,
      )
      if (retryRating.deterministic.ok && (!best.deterministic.ok || retryRating.rating.totalScore >= best.rating.totalScore)) {
        best = {
          ...retryAttempt,
          rating: retryRating.rating,
          reviewer: retryRating.reviewer,
          deterministic: retryRating.deterministic,
          candidate: retryCandidate,
        }
      }
    } catch (err) {
      console.warn(`[draft#2] Rewrite skipped after error: ${err.message}`)
    }
  }

  // Step 5: Publish to LinkedIn (unless DRY_RUN or deterministic safety check failed)
  let linkedinStatus = 'dry-run (not posted)'
  let postUrn = null
  if (!config.dryRun) {
    if (!best.deterministic.ok) {
      linkedinStatus = `blocked by quality guard: ${best.deterministic.reasons.join('; ')}`
      console.warn(`[linkedin] ${linkedinStatus}`)
    } else {
      try {
        const published = await postToLinkedIn({
          text: best.draft.linkedinPost,
          accessToken: config.linkedinAccessToken,
          personUrn: config.linkedinPersonUrn,
          apiVersion: config.linkedinApiVersion,
        })
        postUrn = published.postUrn
        linkedinStatus = 'published'
        console.log(`[linkedin] Published! URN=${postUrn}`)
      } catch (err) {
        linkedinStatus = `failed (${err.code || 'ERROR'}): ${err.message}`
        console.error(`[linkedin] ${linkedinStatus}`)
        if (err.code === 'TOKEN_EXPIRED') {
          await createGitHubIssue({
            title: `[Action Needed] LinkedIn post failed — token expired (${gate.dateKey})`,
            body: `Today's LinkedIn auto-post failed with \`${err.code}\`.\n\nRefresh your token with \`npm run linkedin:token\` and update GitHub Secrets.`,
            labels: ['token-alert'],
            repo: config.githubRepo,
            token: config.githubToken,
          }).catch(() => {})
        }
      }
    }
  }

  // Step 6: Save markdown archive of the LinkedIn post + critique
  await fs.mkdir(DRAFTS_DIR, { recursive: true })
  const draftPath = path.join(DRAFTS_DIR, `${gate.dateKey}.md`)
  const markdown = formatDraftMarkdown({
    dateKey: gate.dateKey,
    draft: best.draft,
    rating: best.rating,
    provider: best.provider,
    reviewer: best.reviewer,
    linkedinStatus,
    postUrn,
  })
  await fs.writeFile(draftPath, markdown, 'utf8')
  console.log(`[drafts] Saved ${draftPath}`)

  // Step 7: Update learning memory ONLY after LinkedIn actually published,
  // and fail the workflow run if a live LinkedIn publish did not succeed so GitHub shows it and retries next tick.
  if (!config.dryRun) {
    if (linkedinStatus === 'published') {
      const updated = recordPublishedPost(
        history,
        learnings,
        {
          date: gate.dateKey,
          slotHour: gate.slot.hour,
          url: best.draft.sourceUrl,
          title: best.candidate.title,
          category: best.draft.category,
          hookStyle: best.draft.hookStyle,
          provider: best.provider,
          score: best.rating.totalScore,
          linkedinPost: best.draft.linkedinPost,
        },
        now,
      )
      await saveJsonState(HISTORY_PATH, updated.history)
      await saveJsonState(LEARNINGS_PATH, updated.learnings)
      console.log('[learning] Updated state/history.json and state/learnings.json')
    } else {
      console.error(`[fatal] Live LinkedIn post did not publish (${linkedinStatus}). Leaving history untouched for retry.`)
      process.exitCode = 1
    }
  }
}

main().catch((err) => {
  console.error(`[fatal] ${err.message}`)
  process.exit(1)
})
