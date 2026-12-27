import { defaultLinkedInApiVersion } from './linkedin.js'

function parseBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase())
}

function parseNumber(value, fallback, min = -Infinity, max = Infinity) {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, num))
}

function parseList(value, fallback = []) {
  if (value === undefined || value === null) return fallback
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

export function loadConfig(env = process.env, argv = process.argv.slice(2)) {
  const cliDryRun = argv.includes('--dry-run')
  const cliForce = argv.includes('--force')

  return {
    geminiApiKey: (env.GEMINI_API_KEY || '').trim(),
    geminiModel: (env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim(),
    geminiFallbackModels: parseList(env.GEMINI_FALLBACK_MODELS, ['gemini-3.8-flash']),
    geminiMaxRetries: parseNumber(env.GEMINI_MAX_RETRIES, 2, 0, 5),
    xaiApiKey: (env.XAI_API_KEY || '').trim(),
    xaiModel: (env.XAI_MODEL || 'grok-3-mini').trim(),
    linkedinAccessToken: (env.LINKEDIN_ACCESS_TOKEN || '').trim(),
    linkedinPersonUrn: (env.LINKEDIN_PERSON_URN || '').trim(),
    linkedinTokenExpiresAt: (env.LINKEDIN_TOKEN_EXPIRES_AT || '').trim(),
    linkedinApiVersion: (env.LINKEDIN_API_VERSION || defaultLinkedInApiVersion()).trim(),
    githubToken: (env.GITHUB_TOKEN || '').trim(),
    githubRepo: (env.GITHUB_REPOSITORY || '').trim(),
    timezone: (env.TIMEZONE || 'Asia/Kolkata').trim(),
    windowStartHour: parseNumber(env.WINDOW_START_HOUR, 9, 0, 23),
    windowEndHour: parseNumber(env.WINDOW_END_HOUR, 20, 0, 23),
    scheduleSalt: (env.SCHEDULE_SALT || 'ai-social-pulse-default').trim(),
    maxFeedAgeHours: parseNumber(env.MAX_FEED_AGE_HOURS, 48, 6, 168),
    minStoryScore: parseNumber(env.MIN_STORY_SCORE, 5.5, 0, 10),
    minDraftScore: parseNumber(env.MIN_DRAFT_SCORE, 7.5, 0, 10),
    dryRun: cliDryRun || parseBool(env.DRY_RUN, false),
    forcePost: cliForce || parseBool(env.FORCE_POST, false),
  }
}
