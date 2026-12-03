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

## Sign-in with Google and Facebook (Firebase, free)
Visitors sign in from the header with Google or Facebook. The browser uses the Firebase SDK (loaded only on
click); the Worker verifies the Firebase ID token against Google's public keys (`worker/auth.js`), then sets a
signed HttpOnly session cookie that lasts 7 days. Firebase's free Spark plan covers this.

Routes: `POST /api/auth/session` (body `{ "idToken" }`), `GET /api/auth/me`, `POST /api/auth/logout`.

Setup, once:
1. **Firebase project:** in the Firebase console, create a project, then Build → Authentication → Get started.
   Under Sign-in method, enable **Google** and **Facebook**.
2. **Facebook:** create a Consumer app at Meta for Developers, add the Facebook Login product, and copy its App ID
   and App Secret into Firebase's Facebook provider. Add Firebase's OAuth redirect URI (shown in that Firebase
   screen, `https://<project>.firebaseapp.com/__/auth/handler`) to the app's Valid OAuth Redirect URIs.
3. **Authorized domains:** in Firebase → Authentication → Settings → Authorized domains, make sure `localhost` and
   your live domain are listed.
4. **Web config (build time):** copy `.env.example` to `.env.local` and fill in the `VITE_FIREBASE_*` values from
   Firebase → Project settings → Your apps. On Cloudflare, add the same names under the build variables.
5. **Worker secrets:** set `FIREBASE_PROJECT_ID` (your project id) and `SESSION_SECRET` (`openssl rand -hex 32`)
   as runtime variables in Cloudflare, and in `.dev.vars` for local runs.

Notes:
- Users are listed in Firebase → Authentication → Users. The count there is the registered-user total.
- Facebook sign-in works for app admins and testers until the app is made public in Meta, which can require
  App Review for the `email` permission.
- Signing in collects name, email and profile picture. Add a privacy policy page before opening sign-in to the public.
- Until the `VITE_FIREBASE_*` values and `FIREBASE_PROJECT_ID` are set, the header shows no sign-in button.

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
