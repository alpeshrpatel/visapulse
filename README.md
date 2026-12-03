# VisaPulse

The U.S. Visa Bulletin you can trust and actually read: priority-date cut-offs for every family and
employment preference category, how they moved, and a rule-based planner for the next step.

**Not legal advice.** VisaPulse is an independent information site. It is not affiliated with the U.S.
Department of State or USCIS. Always confirm against the official
[Visa Bulletin](https://travel.state.gov/content/travel/en/legal/visa-law0/visa-bulletin.html) and
[USCIS](https://www.uscis.gov/visabulletininfo) before acting.

## Commands
```bash
npm ci
npm run dev            # local preview
npm test               # node:test
npm run data:validate  # the data gate
npm run build          # -> dist/ (never committed)
```

## Where the numbers come from
| Folder | What it is |
|--------|------------|
| `data/bulletins/` | **Verified records.** Parsed from the official State Department bulletin page. Each file carries its provenance: the official URL, the Internet Archive snapshot it was read from, and the SHA-256 of the exact bytes parsed. |
| `data/sources/manifest.json` | The snapshot pin and hash for every verified record. |
| `data/visa-bulletins/` | A frozen, third-party compilation kept for history. Used only for months that are not verified yet, always labeled unverified, and never edited (`data/sources/legacy-freeze.json` enforces that). |

The State Department site refuses scripted requests, so the pipeline never contacts it; it reads the
public-domain page from an Internet Archive snapshot, or from a copy a person saved in their browser.
The parser stops on anything it does not recognise rather than guess. Details: `docs/ARCHITECTURE.md`.

```bash
npm run data:add -- 2026-12                    # add a month from its archive snapshot
npm run data:add -- 2026-12 --file saved.html  # or from a browser-saved official page
npm run data:backfill                          # one-time: every month since 2002 (about 20 minutes)
```

## Project docs
`docs/STRATEGY.md` (what and why) · `docs/DECISIONS.md` (decision log) · `docs/STORIES.md` (board) ·
`docs/stories/` (one detailed file per open story; start with its README) · `docs/growth/` (marketing and growth plan) ·
`docs/RUNBOOKS.md` (how to operate) · `docs/LOGBOOK.md` (progress log; resume point for any new session).

## Sign-in with Google, Facebook and LinkedIn (free)
Visitors can sign in from the header. The Worker runs the OAuth flow itself (`worker/auth.js`), so there is
no paid auth service and no per-user cost. Sessions are signed HttpOnly cookies that last 7 days.

Routes: `GET /api/auth/login/<provider>` starts sign-in, `GET /api/auth/callback/<provider>` finishes it,
`GET /api/auth/me` returns the signed-in user and the configured providers, and `POST /api/auth/logout` signs out.

Set up each provider once. Use the redirect URI shown; for local testing add the same path under
`http://localhost:8787`.

| Provider | Create it at | Redirect URI | Secrets |
|----------|--------------|--------------|---------|
| Google | Google Cloud Console → APIs & Services → Credentials → OAuth client ID (Web application) | `https://<your-domain>/api/auth/callback/google` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| Facebook | Meta for Developers → Create app (Consumer) → Facebook Login → Settings → Valid OAuth Redirect URIs | `https://<your-domain>/api/auth/callback/facebook` | `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` |
| LinkedIn | LinkedIn Developers → Create app → Products → "Sign In with LinkedIn using OpenID Connect" → Auth → Redirect URLs | `https://<your-domain>/api/auth/callback/linkedin` | `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` |

Also set `SESSION_SECRET` (a long random string, e.g. `openssl rand -hex 32`). Without it, sign-in is off.

- **Facebook:** while the app is in development mode, only its admins and testers can sign in. Going public
  needs Meta's App Review for the `email` permission.
- **LinkedIn:** the OpenID Connect product must be approved on the app before sign-in works.
- **Users table (optional):** create a D1 database, apply `migrations/0001_users.sql`, and uncomment the `DB`
  binding in `wrangler.jsonc`. Each sign-in is then recorded once per account. Count registered users with
  `SELECT COUNT(*) FROM users;`. Without D1, sign-in still works but nothing is stored.
- **Privacy:** signing in collects name, email and profile picture. Add a privacy policy page before opening
  sign-in to the public.

## Deploy
Any static host. Build command `npm run build`, output `dist`. Set `SITE_URL` to the public address.
See `docs/RUNBOOKS.md` RB4.

## Feedback email

The Feedback widget posts to `/api/feedback`, a Cloudflare Worker (`worker/index.js`) that emails each
submission through [Resend](https://resend.com) (free tier: 3,000 emails/month).

1. Create a Resend account with the inbox that should receive feedback, and create an API key.
2. In Cloudflare → Workers & Pages → visapulse → Settings → Variables and Secrets, add secrets
   `RESEND_API_KEY` (the key) and `FEEDBACK_TO` (the inbox). Optional `FEEDBACK_FROM` once you verify a
   domain in Resend; until then mail comes from `onboarding@resend.dev`, which only delivers to the Resend
   account's own email.
3. Cloudflare build settings: build command `npm run build`, deploy command `npx wrangler deploy`.

### WhatsApp notifications (optional, free)

Each submission can also be sent to your WhatsApp through [CallMeBot](https://www.callmebot.com/blog/free-api-whatsapp-messages/).
CallMeBot only messages the phone that activated the key, so this is for notifying yourself.

1. Follow CallMeBot's instructions: save their WhatsApp number in your contacts and send it the activation
   message. It replies with your API key.
2. Add secrets `WHATSAPP_PHONE` (international format, e.g. `+14805551234`) and `CALLMEBOT_API_KEY` in
   Cloudflare, and the same lines in `.dev.vars` for local runs.

Email and WhatsApp are each used when configured. A submission succeeds if at least one channel delivers it.

Locally: `npm run dev:worker` serves the built site plus the API at http://localhost:8787. Copy
`.dev.vars.example` to `.dev.vars` to send real emails.
