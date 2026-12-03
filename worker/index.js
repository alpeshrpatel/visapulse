// Cloudflare Worker: serves the built site from ./dist and handles
// POST /api/auth/session, GET /api/auth/me, POST /api/auth/logout: Firebase sign-in (worker/auth.js).
// POST /api/feedback by emailing the submission through Resend and/or sending it to WhatsApp.
//
// Email settings (Cloudflare dashboard → Workers → visapulse → Settings → Variables and Secrets):
//   RESEND_API_KEY  secret  API key from https://resend.com/api-keys
//   FEEDBACK_TO     secret  inbox that receives feedback
// WhatsApp notifications (optional, free via https://www.callmebot.com/blog/free-api-whatsapp-messages/):
//   WHATSAPP_PHONE     secret  your number in international format, e.g. +14805551234
//   CALLMEBOT_API_KEY  secret  key CallMeBot sends you after you message it to activate
// Email and WhatsApp are each used when configured; at least one must be.
// Optional:
//   FEEDBACK_FROM   sender, e.g. "VisaPulse <feedback@yourdomain.com>" once a domain is verified
//                   in Resend. Defaults to Resend's test sender, which can only deliver to the
//                   email address the Resend account was created with.

import { handleAuth } from './auth.js'

const MAX_MESSAGE = 5000
const MAX_EMAIL = 254
const MAX_WHATSAPP = 1000
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DEFAULT_FROM = 'VisaPulse Feedback <hello@gotestli.com>'

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

export async function handleFeedback(request, env, fetchImpl = fetch) {
  if (request.method !== 'POST') {
    return json({ success: false, message: 'Method not allowed' }, 405)
  }

  // Only accept submissions from this site's own pages.
  const origin = request.headers.get('Origin')
  if (origin && origin !== new URL(request.url).origin) {
    return json({ success: false, message: 'Forbidden' }, 403)
  }

  let data
  try {
    data = await request.json()
  } catch {
    return json({ success: false, message: 'Invalid request body' }, 400)
  }

  // Honeypot: real visitors never fill this hidden field.
  if (typeof data.website === 'string' && data.website.trim()) {
    return json({ success: true })
  }

  const message = typeof data.message === 'string' ? data.message.trim() : ''
  const email = typeof data.email === 'string' ? data.email.trim() : ''
  const page = typeof data.page === 'string' ? data.page.slice(0, 500) : ''

  if (!message) return json({ success: false, message: 'Please enter your feedback.' }, 400)
  if (message.length > MAX_MESSAGE) {
    return json({ success: false, message: `Feedback must be under ${MAX_MESSAGE} characters.` }, 400)
  }
  if (email && (email.length > MAX_EMAIL || !EMAIL_RE.test(email))) {
    return json({ success: false, message: 'Please enter a valid email address.' }, 400)
  }

  const emailReady = Boolean(env.RESEND_API_KEY && env.FEEDBACK_TO)
  const whatsappReady = Boolean(env.CALLMEBOT_API_KEY && env.WHATSAPP_PHONE)
  if (!emailReady && !whatsappReady) {
    console.error('Feedback is not configured: set RESEND_API_KEY + FEEDBACK_TO and/or CALLMEBOT_API_KEY + WHATSAPP_PHONE.')
    return json({ success: false, message: 'Feedback is temporarily unavailable.' }, 503)
  }

  const header = [`From: ${email || 'not provided'}`]
  if (page) header.push(`Page: ${page}`)
  header.push(`Received: ${new Date().toISOString()}`)
  const text = `${header.join('\n')}\n\n${message}`

  const deliveries = []
  if (emailReady) deliveries.push(['email', sendEmail(env, email, text, fetchImpl)])
  if (whatsappReady) deliveries.push(['whatsapp', sendWhatsApp(env, email, message, fetchImpl)])

  const results = await Promise.allSettled(deliveries.map(([, promise]) => promise))
  let delivered = 0
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') delivered += 1
    else console.error(`Feedback ${deliveries[i][0]} delivery failed:`, result.reason?.message ?? result.reason)
  })

  // The visitor's feedback is safe as long as at least one channel got it.
  if (!delivered) {
    return json({ success: false, message: 'Could not send feedback right now.' }, 502)
  }
  return json({ success: true })
}

async function sendEmail(env, email, text, fetchImpl) {
  const payload = {
    from: env.FEEDBACK_FROM || DEFAULT_FROM,
    to: [env.FEEDBACK_TO],
    subject: `VisaPulse feedback${email ? ` from ${email}` : ''}`,
    text,
  }
  if (email) payload.reply_to = email

  const response = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  })
  if (!response.ok) {
    throw new Error(`Resend ${response.status}: ${await response.text()}`)
  }
}

// CallMeBot's free WhatsApp API messages only the phone that activated the key.
async function sendWhatsApp(env, email, message, fetchImpl) {
  const body = message.length > MAX_WHATSAPP ? `${message.slice(0, MAX_WHATSAPP)}…` : message
  const text = `VisaPulse feedback\nFrom: ${email || 'not provided'}\n\n${body}`
  const url = new URL('https://api.callmebot.com/whatsapp.php')
  url.searchParams.set('phone', env.WHATSAPP_PHONE)
  url.searchParams.set('text', text)
  url.searchParams.set('apikey', env.CALLMEBOT_API_KEY)

  const response = await fetchImpl(url.toString())
  const reply = await response.text()
  // CallMeBot answers 200 with an HTML page even for some failures, so check the wording too.
  const looksFailed = /error|invalid|not allowed/i.test(reply) && !/queued|sent/i.test(reply)
  if (!response.ok || looksFailed) {
    throw new Error(`CallMeBot ${response.status}: ${reply.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300)}`)
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/api/feedback') {
      return handleFeedback(request, env)
    }
    if (url.pathname.startsWith('/api/auth/')) {
      return handleAuth(request, env)
    }
    return env.ASSETS.fetch(request)
  },
}
