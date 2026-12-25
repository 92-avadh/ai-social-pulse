# `ai-social-pulse`

Automated daily AI & tech **LinkedIn** reaction bot built for natural, human-sounding community growth:
- **Zero-quota news first:** Fetches fresh 48h stories from curated RSS/Atom feeds + Hacker News (OpenAI, Google AI, Hugging Face, TechCrunch AI, Verge AI, Ars Technica, MIT Tech Review, Blender Nation, Blender Dev, light AI+cybersecurity mix).
- **Synchronized Gemini + optional xAI Grok:**
  1. If feeds are weak/stale, falls back to **Gemini Google Search grounding** to find a fresh story.
  2. Drafts a humanized LinkedIn post using **Gemini free API** (`gemini-3.5-flash-lite`) first, falling back to **xAI Grok** (`api.x.ai`) if configured and funded.
  3. **Two-layer quality rating:** deterministic anti-slop/self-promo/grounding checks + LLM critique. Rewrites once if score is below threshold.
  4. **Learning loop:** stores history, category/hook scores, and top openings in `state/history.json` and `state/learnings.json`.
- **Non-repetitive random daily timing:** Picks a new random hour (avoiding the previous 2 days' hours) and random minute offset each day within `09:00–20:59 IST`.
- **LinkedIn:** Full auto-post via official `/rest/posts` API with automatic active API version (`YYYYMM`, previous UTC month) and a 7-day GitHub Issue expiry warning for the 60-day personal token.

## Required GitHub Actions Secrets
Repo → **Settings → Secrets and variables → Actions**:
- `GEMINI_API_KEY` — Google AI Studio key
- `XAI_API_KEY` — *(optional)* xAI Grok key (`xai-...`)
- `LINKEDIN_ACCESS_TOKEN` — from `npm run linkedin:token`
- `LINKEDIN_PERSON_URN` — e.g. `urn:li:person:...`
- `LINKEDIN_TOKEN_EXPIRES_AT` — ISO expiry date
- `SCHEDULE_SALT` — any random text string

## Commands
- `npm test` — Run all offline unit tests (`node --test`).
- `npm run dry-run` — Fetch live news, draft, rate, save `drafts/YYYY-MM-DD.md` without posting.
- `npm run linkedin:token` — Renew the 60-day LinkedIn access token.

## Improving the Bot Day by Day
Add real `engagement: { likes, comments }` onto entries in `state/history.json` (and copy high-performing tone examples into `references/voice-examples.md`). The bot prioritizes high-scoring hook styles and categories automatically on future runs.
