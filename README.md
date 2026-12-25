# `ai-social-pulse`

Automated daily AI & tech reaction bot built for natural, human-sounding community growth:
- **Zero-quota news first:** Fetches fresh 48h stories from curated RSS/Atom feeds + Hacker News (OpenAI, Google AI, Hugging Face, TechCrunch AI, Verge AI, Ars Technica, MIT Tech Review, Blender Nation, Blender Dev, light AI+cybersecurity mix).
- **Synchronized Gemini + xAI Grok:**
  1. If feeds are weak/stale, falls back to **Gemini Google Search grounding** to find a fresh story.
  2. Drafts LinkedIn mini-blog + Reddit discussion draft using **Gemini free API** first, automatically falling back to **xAI Grok** (`api.x.ai`) on quota/429/errors.
  3. **Two-layer quality rating:** deterministic anti-slop/self-promo/grounding checks + cross-model critique (Grok reviews Gemini drafts and vice versa). Rewrites once if score is below threshold.
  4. **Learning loop:** stores history, category/hook scores, and top openings in `state/history.json` and `state/learnings.json`.
- **Non-repetitive random daily timing:** Picks a new random hour (avoiding the previous 2 days' hours!) and random minute offset each day within `09:00–20:59 IST`.
- **LinkedIn:** Full auto-post via official `/rest/posts` API (with 7-day expiry warning Issue for the 60-day personal token).
- **Reddit:** Saved strictly as drafts — `drafts/YYYY-MM-DD.md` + **GitHub Issue** + optional **Google Docs** auto-append.

## Security First
If you ever pasted API keys into chat, **rotate/regenerate them immediately** in Google AI Studio and xAI Console, and store only the fresh keys in `.env` (local, gitignored) or **GitHub repo Settings → Secrets and variables → Actions**.

## Setup Steps

### 1. Push to a Private GitHub Repo
Create a blank **private** repo named `ai-social-pulse` on GitHub, then:
```bash
git remote add origin https://github.com/<your-username>/ai-social-pulse.git
git push -u origin main
```

### 2. LinkedIn Developer App (for Auto-Posting)
1. Go to [LinkedIn Developers](https://www.linkedin.com/developers/apps) → **Create app**.
2. Associate it with a LinkedIn Page (you can create a quick personal brand page if required).
3. Under **Products**, request/enable:
   - **Share on LinkedIn** (`w_member_social`)
   - **Sign In with LinkedIn using OpenID Connect** (`openid`, `profile`)
4. Under **Auth → OAuth 2.0 settings**, add Redirect URL:
   `http://localhost:3456/callback`
5. Run the local helper (prints your token, URN, and 60-day expiry date):
   ```bash
   LINKEDIN_CLIENT_ID="your_id" LINKEDIN_CLIENT_SECRET="your_secret" npm run linkedin:token
   ```

### 3. Add GitHub Actions Secrets
Repo → **Settings → Secrets and variables → Actions → New repository secret**:
- `GEMINI_API_KEY` — Google AI Studio key
- `XAI_API_KEY` — xAI Grok key (`xai-...`)
- `LINKEDIN_ACCESS_TOKEN` — from step 2
- `LINKEDIN_PERSON_URN` — e.g. `urn:li:person:...` from step 2
- `LINKEDIN_TOKEN_EXPIRES_AT` — ISO expiry date from step 2
- `SCHEDULE_SALT` — any random text string
- *(Optional)* `GOOGLE_DOCS_WEBHOOK_URL` & `GOOGLE_DOCS_WEBHOOK_SECRET` — from step 4

### 4. Optional: Save Reddit Drafts to Google Docs Automatically
Your dedicated Google Doc is already created: **https://docs.google.com/document/d/1EwgFQUZNO4pBiBE3qEByplzTrvwpocMaTMJ3yJ9mWIQ/edit** (`DOC_ID`: `1EwgFQUZNO4pBiBE3qEByplzTrvwpocMaTMJ3yJ9mWIQ`).
1. Open that Google Doc.
2. **Extensions → Apps Script** → paste `scripts/google-docs-webapp.gs`.
3. **Project Settings → Script Properties** → add:
   - `DOC_ID` = `1EwgFQUZNO4pBiBE3qEByplzTrvwpocMaTMJ3yJ9mWIQ`
   - `WEBHOOK_SECRET` = any random secret string
4. **Deploy → New deployment → Web app** (`Execute as: Me`, `Who has access: Anyone`).
5. Save the Web App URL in GitHub Secret `GOOGLE_DOCS_WEBHOOK_URL` and secret in `GOOGLE_DOCS_WEBHOOK_SECRET`.

### 5. Safe Test Before Going Live
- Locally: copy `.env.example` → `.env`, fill keys, run `npm run dry-run`.
- On GitHub: **Actions → Daily AI Social Pulse → Run workflow** with `dry_run: true`, `force_post: true`.

## Commands
- `npm test` — Run all offline unit tests (`node --test`).
- `npm run dry-run` — Fetch live news, draft, rate, save `drafts/YYYY-MM-DD.md` without posting.
- `npm run linkedin:token` — Renew the 60-day LinkedIn access token.

## Improving the Bot Day by Day
Add real `engagement: { likes, comments }` onto entries in `state/history.json` (and copy high-performing tone examples into `references/voice-examples.md`). The bot prioritizes high-scoring hook styles and categories automatically on future runs.
