import 'dotenv/config'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import nodemailer from 'nodemailer'

// Standalone feedback endpoint for the static site's form (FEEDBACK_ENDPOINT at build time).
const port = Number(process.env.API_PORT || 3001)
const recipient = process.env.FEEDBACK_TO
const allowedOrigin = process.env.FEEDBACK_ALLOWED_ORIGIN
const smtpPort = Number(process.env.SMTP_PORT || 587)
const smtpSecure = process.env.SMTP_SECURE === 'true' || (!process.env.SMTP_SECURE && smtpPort === 465)

const app = express()
app.disable('x-powered-by')
app.set('trust proxy', process.env.TRUST_PROXY === 'true')

// The site is served from another origin, so allow exactly that one to post.
app.use('/api/feedback', (request, response, next) => {
  if (allowedOrigin && request.headers.origin === allowedOrigin) {
    response.set('Access-Control-Allow-Origin', allowedOrigin)
    response.set('Vary', 'Origin')
  }
  if (request.method === 'OPTIONS') {
    response.set('Access-Control-Allow-Methods', 'POST')
    response.set('Access-Control-Allow-Headers', 'Content-Type, Accept')
    response.set('Access-Control-Max-Age', '86400')
    return response.sendStatus(204)
  }
  next()
})
app.use(express.json({ limit: '12kb' }))

const feedbackLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many feedback messages. Please try again later.' },
})

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
let transporter

function getTransporter() {
  if (!recipient || !process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS || !process.env.SMTP_FROM) {
    return null
  }
  if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) return null
  transporter ??= nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: smtpPort,
    secure: smtpSecure,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  })
  return transporter
}

app.post('/api/feedback', feedbackLimiter, async (request, response) => {
  const message = typeof request.body?.message === 'string' ? request.body.message.trim() : ''
  const rawEmail = typeof request.body?.email === 'string' ? request.body.email.trim() : ''
  // The site's form sends "not provided" when the email field is left blank.
  const email = rawEmail.toLowerCase() === 'not provided' ? '' : rawEmail
  const page = typeof request.body?.page === 'string' ? request.body.page.trim().slice(0, 200) : ''

  if (!message) return response.status(400).json({ error: 'Please enter your feedback before sending.' })
  if (message.length > 5000) return response.status(400).json({ error: 'Feedback must be 5,000 characters or fewer.' })
  if (email && (email.length > 254 || !emailPattern.test(email))) {
    return response.status(400).json({ error: 'Enter a valid email address or leave it blank.' })
  }

  const mailTransport = getTransporter()
  if (!mailTransport) {
    return response.status(503).json({ error: 'Feedback email is not configured. Please try again later.' })
  }

  try {
    await mailTransport.sendMail({
      from: { name: 'VisaPulse Feedback', address: process.env.SMTP_FROM },
      to: recipient,
      ...(email ? { replyTo: email } : {}),
      subject: 'VisaPulse feedback',
      text: `Feedback:\n${message}\n\nPage: ${page || 'Not provided'}\nReply-to: ${email || 'Not provided'}`,
    })
    return response.json({ success: true })
  } catch (error) {
    console.error('Feedback email delivery failed:', error?.code ?? error?.name ?? 'unknown error')
    return response.status(502).json({ error: 'Feedback could not be delivered. Please try again later.' })
  }
})

const server = app.listen(port, '0.0.0.0', () => {
  console.log(`VisaPulse feedback API listening on port ${port}`)
  if (!allowedOrigin) console.warn('FEEDBACK_ALLOWED_ORIGIN is not set: browsers on the site cannot post feedback.')
})

function shutdown() {
  transporter?.close()
  server.close(() => process.exit(0))
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)