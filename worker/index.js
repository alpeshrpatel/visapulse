// Cloudflare Worker: serves the built site from ./dist and handles
// POST /api/feedback by emailing the submission through Resend.
//
// Required settings (Cloudflare dashboard → Workers → visapulse → Settings → Variables and Secrets):
//   RESEND_API_KEY  secret  API key from https://resend.com/api-keys
//   FEEDBACK_TO     secret  inbox that receives feedback
// Optional:
//   FEEDBACK_FROM   sender, e.g. "VisaPulse <feedback@yourdomain.com>" once a domain is verified
//                   in Resend. Defaults to Resend's test sender, which can only deliver to the
//                   email address the Resend account was created with.

const MAX_MESSAGE = 5000
const MAX_EMAIL = 254
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DEFAULT_FROM = 'VisaPulse Feedback <onboarding@resend.dev>'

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

  if (!env.RESEND_API_KEY || !env.FEEDBACK_TO) {
    console.error('Feedback is not configured: set RESEND_API_KEY and FEEDBACK_TO.')
    return json({ success: false, message: 'Feedback is temporarily unavailable.' }, 503)
  }

  const header = [`From: ${email || 'not provided'}`]
  if (page) header.push(`Page: ${page}`)
  header.push(`Received: ${new Date().toISOString()}`)
  const text = `${header.join('\n')}\n\n${message}`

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
    console.error('Resend rejected the feedback email', response.status, await response.text())
    return json({ success: false, message: 'Could not send feedback right now.' }, 502)
  }

  return json({ success: true })
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/api/feedback') {
      return handleFeedback(request, env)
    }
    return env.ASSETS.fetch(request)
  },
}
