# VisaPulse

The U.S. Visa Bulletin you can actually read: priority-date cut-offs for every family and employment
preference category and chargeability area, how they moved, historical trends, and a rule-based
Green Card planner.

**Not legal advice.** VisaPulse is an independent information site. It is not affiliated with the U.S.
Department of State or USCIS. Always confirm against the official
[Visa Bulletin](https://travel.state.gov/content/travel/en/legal/visa-law0/visa-bulletin.html) and
[USCIS](https://www.uscis.gov/visabulletininfo) before acting.

## Contents
- [Quick start](#quick-start)
- [Tech stack](#tech-stack)
- [Integrations](#integrations)
- [Branches and deployment](#branches-and-deployment)
- [Configuration reference](#configuration-reference)
- [Data](#data)
- [Release notes](#release-notes)
- [Known issues](#known-issues)
- [Project docs](#project-docs)

## Quick start
Requires Node 22 or later (`.nvmrc`).

```bash
npm ci
npm run dev          # React app with hot reload at http://localhost:5173 (no /api/feedback)
npm run dev:worker   # build, then serve the site + Worker API at http://localhost:8787
npm test             # node:test suites
npm run check        # tests + production build (what CI runs)
npm run build        # -> dist/ (never committed)
npm run deploy       # build and deploy with Wrangler (normally Cloudflare does this on push)
```

To send real feedback notifications locally, copy `.dev.vars.example` to `.dev.vars` (git-ignored) and
fill in the secrets you want to use (see [Configuration reference](#configuration-reference)).

## Tech stack
| Layer | Technology |
|-------|------------|
| UI | [React 18](https://react.dev), single-page app in `src/` (`App.jsx`, `GreenCardPlanner.jsx`, `FeedbackWidget.jsx`) |
| Build | [Vite 6](https://vite.dev) with `@vitejs/plugin-react`; output in `dist/` |
| Charts | [Recharts 3](https://recharts.org) (`HistoricalCutoffChart.jsx`, lazy-loaded) |
| Icons | [lucide-react](https://lucide.dev) |
| Fonts | Google Fonts: DM Sans and Fraunces (`index.html`) |
| Server | One [Cloudflare Worker](https://developers.cloudflare.com/workers/) (`worker/index.js`) that serves `dist/` as static assets and handles `/api/*` |
| Tooling | [Wrangler 4](https://developers.cloudflare.com/workers/wrangler/) (`wrangler.jsonc`), Node's built-in test runner |

## Integrations

### Cloudflare Workers (hosting and builds)
- **What:** hosts the site and the feedback API as the `visapulse` Worker. Static files come from
  `dist/` through the `ASSETS` binding; unknown paths fall back to `index.html` (SPA routing);
  `/api/*` runs the Worker code first.
- **Builds:** Cloudflare Workers Builds is connected to this GitHub repo. Build command `npm run build`.
  The **production branch is `dev`** (deployed with `npx wrangler deploy`). Every other branch,
  including `main` and PR branches, gets a preview build (`npx wrangler preview`, which needs the
  `"previews": {}` block in `wrangler.jsonc`). Results appear on PRs as the
  "Workers Builds: visapulse" check.
- **Config:** `wrangler.jsonc` (in git) and runtime secrets in the Cloudflare dashboard → Workers &
  Pages → visapulse → Settings → Runtime variables and secrets. `keep_vars` stops deploys from wiping
  dashboard variables. Preview deployments do not inherit production secrets; set them with
  `npx wrangler preview secret` if you want feedback to work on preview URLs.
- **Logs:** Workers observability is enabled; delivery errors are logged there.

### Resend (feedback email)
- **What:** every Feedback widget submission is emailed to `FEEDBACK_TO` through the
  [Resend](https://resend.com) API. Free tier: 3,000 emails/month.
- **Setup:** create a Resend account with the receiving inbox, create an API key, then set
  `RESEND_API_KEY` and `FEEDBACK_TO` as secrets.
- **Sender:** without a verified domain, mail comes from `onboarding@resend.dev`, which only delivers to
  the address the Resend account was created with and tends to land in spam. Fix on the inbox side with
  a Gmail filter (`from:onboarding@resend.dev` → Never send it to Spam), or verify a domain you own in
  Resend and set `FEEDBACK_FROM` (e.g. `VisaPulse <feedback@yourdomain.com>`). Free-mail addresses such as
  `@gmail.com` can never be used as the sender.
- **Reply:** when the visitor enters an email, it is set as `reply_to`, so you can answer directly.

### WhatsApp via CallMeBot (feedback notifications) — in review, PR #5
- **What:** each submission is also sent as a WhatsApp message to your phone through
  [CallMeBot](https://www.callmebot.com/blog/free-api-whatsapp-messages/)'s free API. Messages are
  trimmed to 1,000 characters (the email keeps the full text).
- **Setup:** from the receiving phone, follow CallMeBot's activation steps; it replies with an API key.
  Set `WHATSAPP_PHONE` (international format, e.g. `+14805551234`) and `CALLMEBOT_API_KEY` as secrets.
- **Limits:** CallMeBot is a free community service with no delivery guarantee, and it only messages the
  phone that activated the key. That is why email stays on as well.

### How feedback delivery works
The widget (`src/FeedbackWidget.jsx`) posts JSON to `/api/feedback` (override with
`VITE_FEEDBACK_ENDPOINT` at build time). The Worker rejects other origins, non-POST requests, empty or
over-long messages (5,000 characters) and invalid emails, and silently drops bot submissions caught by a
hidden honeypot field. It sends to every configured channel in parallel and reports success if at least
one channel delivered. With no channel configured it answers 503 and the widget shows
"Feedback is temporarily unavailable."

### GitHub Actions
| Workflow | When | What |
|----------|------|------|
| `.github/workflows/ci.yml` (CI / check) | Every PR and every push to `main` | `npm ci` then `npm run check` (tests + build) |
| `.github/workflows/refresh-data.yml` (Monthly bulletin refresh) | Daily 14:17 UTC on days 8–25, or manually | Intended to add next month's bulletin and open a data PR. **Currently broken on this branch**, see [Known issues](#known-issues) |

### Netlify (legacy)
The site was hosted on Netlify before moving to Cloudflare. If the Netlify GitHub app is still
connected, it may post its own deploy-preview check on PRs; it is not used for production.

### Internet Archive (data source, offline scripts)
The State Department site refuses scripted requests, so the data scripts in `scripts/` read the official
bulletin pages from Internet Archive snapshots and record the snapshot URL and SHA-256 of the bytes they
parsed. See [Data](#data).

## Branches and deployment
| Branch | Role |
|--------|------|
| `dev` | Day-to-day integration branch and **Cloudflare production branch**. Feature branches open PRs into `dev`. |
| `main` | Stable line; CI runs on pushes. Cloudflare builds it as a preview only. |
| `feature/*`, `docs/*` | Short-lived branches, one PR each. |

Change which branch is live in Cloudflare → visapulse → Settings → Builds → Production branch.

## Configuration reference
Set secrets in Cloudflare (Settings → Runtime variables and secrets, type **Secret**) for the live site,
and in `.dev.vars` for `npm run dev:worker`.

| Name | Used by | Required | Purpose |
|------|---------|----------|---------|
| `RESEND_API_KEY` | Worker | For email | Resend API key |
| `FEEDBACK_TO` | Worker | For email | Inbox that receives feedback |
| `FEEDBACK_FROM` | Worker | No | Sender on a domain verified in Resend; defaults to `onboarding@resend.dev` |
| `WHATSAPP_PHONE` | Worker | For WhatsApp (PR #5) | Your phone in international format |
| `CALLMEBOT_API_KEY` | Worker | For WhatsApp (PR #5) | Key from CallMeBot activation |
| `VITE_FEEDBACK_ENDPOINT` | Build | No | Alternative URL for the widget to post to; defaults to `/api/feedback` |

At least one channel (email or WhatsApp) must be configured for feedback to work.

## Data
| Folder | What it is |
|--------|------------|
| `data/visa-bulletins/` | Monthly bulletin JSON (2002 onward). **This is what the React app shows**: it is bundled at build time via `import.meta.glob`. |
| `data/bulletins/` | Verified records parsed from the official page, each with provenance (official URL, archive snapshot, SHA-256). Produced by the scripts below; not yet used by the React app. |
| `data/sources/` | `manifest.json` (snapshot pin and hash per verified record) and `legacy-freeze.json`. |

The site also lets a visitor upload a bulletin JSON file to view it, and download the JSON for the month
on screen.

The pipeline scripts in `scripts/` (`fetch-archive.mjs`, `build-data.mjs`, `validate-data.mjs`,
`add-bulletin.mjs`, …) came from the static-site branch and depend on `src/lib/`, which `dev` does not
include, so they do not run here yet. Architecture notes: `docs/ARCHITECTURE.md`.

## Release notes
There are no version tags yet; each merged pull request is a release. Newest first.

### Unreleased
- **WhatsApp feedback notifications** ([PR #5](https://github.com/alpeshrpatel/visapulse/pull/5), in review):
  feedback also goes to WhatsApp through CallMeBot; email and WhatsApp are sent in parallel and either
  one is enough; 3 new tests.
- **README:** integrations, configuration and release notes (this document).

### 2026-12-02 — Feedback by email ([PR #4](https://github.com/alpeshrpatel/visapulse/pull/4), into `dev`)
- New Cloudflare Worker (`worker/index.js`) serving the site and `POST /api/feedback`.
- Feedback emails through Resend; the hard-coded inbox, FormSubmit and the `mailto:` fallback are gone.
- Input validation, same-origin check and honeypot spam filter; 6 tests.
- `wrangler.jsonc` with SPA asset handling and a `previews` block so Cloudflare branch builds pass.
- New scripts `dev:worker` and `deploy`; `.dev.vars.example`.

### 2026-12-02 — Bulletin view cleanup and CI fix ([PR #3](https://github.com/alpeshrpatel/visapulse/pull/3), into `main`)
- Removed the per-category movement list ("Advanced +1919d" rows) under the historical chart.
- Added the `npm run check` script CI expects, scoped tests to the suites that match the React app, and
  restored the Green Card timeline test for this codebase.

### 2026-12-02 — Docs, data and tooling from the static-site branch ([PR #2](https://github.com/alpeshrpatel/visapulse/pull/2), into `main`)
- Brought in `docs/` (strategy, decisions, stories, runbooks, growth plan), verified data under
  `data/bulletins/` and `data/sources/`, the data scripts, CI and monthly-refresh workflows, test
  fixtures, `public/_headers` and the favicon.
- Kept the React app (`src/`, `index.html`, `package.json`, `vite.config.js`) as it was.

### 2026-12-01 — Static-site MVP ([PR #1](https://github.com/alpeshrpatel/visapulse/pull/1), merged then reverted)
- A static-site generator replacing the React app, a verified data pipeline from Internet Archive
  snapshots, and an in-browser priority-date checker. Reverted on `main` the same day; its docs and data
  returned in PR #2.

### 2026-11-02 — Feedback widget and history filter
- Added the Feedback widget (FormSubmit at the time) and a 1–10 year filter for the historical cut-off
  chart, defaulting to 2 years.
- Unavailable months in the chart are bridged with a straight red line.

### 2026-10-29 — Green Card planner
- Added the rule-based Green Card planner, historical cut-off charts, tests and the bulletin data set.

### 2026-10-24 — First version
- React + Vite app showing the monthly Visa Bulletin by preference category and country, with theme
  colours.

## Known issues
- **Monthly refresh workflow fails.** `refresh-data.yml` runs `npm run data:add`, which `dev`'s
  `package.json` does not define, so its scheduled runs on days 8–25 will fail until the data scripts
  are wired into the React app or the workflow is disabled.
- **Data scripts don't run on `dev`** (they need `src/lib/`; see [Data](#data)). The tests for them
  (`test/dataset.test.js`, `test/parseBulletin.test.js`, `test/site.test.js`) are not part of `npm test`.
- **Preview deployments** have no feedback secrets unless you add them with `npx wrangler preview secret`.

## Project docs
`docs/STRATEGY.md` (what and why) · `docs/DECISIONS.md` (decision log) · `docs/STORIES.md` (board) ·
`docs/stories/` (one file per open story) · `docs/growth/` (marketing and growth plan) ·
`docs/RUNBOOKS.md` (how to operate) · `docs/LOGBOOK.md` (progress log). Some of these describe the
static-site architecture from PR #1 rather than the React app.
