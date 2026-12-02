import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handleFeedback } from '../worker/index.js'

const env = { RESEND_API_KEY: 're_test', FEEDBACK_TO: 'owner@example.com' }

function post(body, headers = {}) {
  return new Request('https://visapulse.example/api/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://visapulse.example', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function fakeResend(status = 200, whatsappReply = 'Message queued. You will receive it in a few seconds.', whatsappStatus = 200) {
  const calls = []
  const fetchImpl = async (url, init) => {
    if (String(url).startsWith('https://api.callmebot.com/')) {
      calls.push({ url: String(url), init })
      return new Response(whatsappReply, { status: whatsappStatus })
    }
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : undefined })
    return new Response(JSON.stringify({ id: 'email_1' }), { status })
  }
  return { calls, fetchImpl }
}

test('sends feedback through Resend to the configured inbox', async () => {
  const { calls, fetchImpl } = fakeResend()
  const res = await handleFeedback(post({ email: 'me@example.com', message: 'Great site', page: 'https://visapulse.example/' }), env, fetchImpl)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { success: true })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.resend.com/emails')
  assert.equal(calls[0].init.headers.Authorization, 'Bearer re_test')
  assert.deepEqual(calls[0].body.to, ['owner@example.com'])
  assert.equal(calls[0].body.reply_to, 'me@example.com')
  assert.match(calls[0].body.text, /From: me@example\.com\nPage: https:\/\/visapulse\.example\/\nReceived: .+\n\nGreat site$/)
})

test('email is optional', async () => {
  const { calls, fetchImpl } = fakeResend()
  const res = await handleFeedback(post({ message: 'Anonymous note' }), env, fetchImpl)
  assert.equal(res.status, 200)
  assert.equal(calls[0].body.reply_to, undefined)
  assert.match(calls[0].body.text, /^From: not provided/)
})

test('rejects empty, oversized and badly addressed feedback without sending', async () => {
  const { calls, fetchImpl } = fakeResend()
  assert.equal((await handleFeedback(post({ message: '   ' }), env, fetchImpl)).status, 400)
  assert.equal((await handleFeedback(post({ message: 'x'.repeat(5001) }), env, fetchImpl)).status, 400)
  assert.equal((await handleFeedback(post({ message: 'hi', email: 'not-an-email' }), env, fetchImpl)).status, 400)
  assert.equal((await handleFeedback(post('{bad json'), env, fetchImpl)).status, 400)
  assert.equal(calls.length, 0)
})

test('rejects other origins and non-POST methods', async () => {
  const { calls, fetchImpl } = fakeResend()
  assert.equal((await handleFeedback(post({ message: 'hi' }, { Origin: 'https://evil.example' }), env, fetchImpl)).status, 403)
  const get = new Request('https://visapulse.example/api/feedback')
  assert.equal((await handleFeedback(get, env, fetchImpl)).status, 405)
  assert.equal(calls.length, 0)
})

test('honeypot submissions are accepted silently but not sent', async () => {
  const { calls, fetchImpl } = fakeResend()
  const res = await handleFeedback(post({ message: 'buy now', website: 'spam.example' }), env, fetchImpl)
  assert.equal(res.status, 200)
  assert.equal(calls.length, 0)
})

test('reports unconfigured and failed delivery', async () => {
  const { fetchImpl } = fakeResend()
  assert.equal((await handleFeedback(post({ message: 'hi' }), {}, fetchImpl)).status, 503)
  const failing = fakeResend(422)
  assert.equal((await handleFeedback(post({ message: 'hi' }), env, failing.fetchImpl)).status, 502)
})

const whatsappEnv = { CALLMEBOT_API_KEY: '123456', WHATSAPP_PHONE: '+15550001111' }

test('sends to WhatsApp as well as email when both are configured', async () => {
  const { calls, fetchImpl } = fakeResend()
  const res = await handleFeedback(post({ email: 'me@example.com', message: 'Hello & thanks' }), { ...env, ...whatsappEnv }, fetchImpl)
  assert.equal(res.status, 200)
  assert.equal(calls.length, 2)
  const wa = new URL(calls.find((c) => c.url.startsWith('https://api.callmebot.com/')).url)
  assert.equal(wa.pathname, '/whatsapp.php')
  assert.equal(wa.searchParams.get('phone'), '+15550001111')
  assert.equal(wa.searchParams.get('apikey'), '123456')
  assert.equal(wa.searchParams.get('text'), 'VisaPulse feedback\nFrom: me@example.com\n\nHello & thanks')
})

test('WhatsApp alone is enough, and long messages are trimmed for it', async () => {
  const { calls, fetchImpl } = fakeResend()
  const res = await handleFeedback(post({ message: 'y'.repeat(3000) }), whatsappEnv, fetchImpl)
  assert.equal(res.status, 200)
  assert.equal(calls.length, 1)
  const text = new URL(calls[0].url).searchParams.get('text')
  assert.ok(text.endsWith('y'.repeat(10) + '\u2026'))
  assert.ok(text.length < 1100)
})

test('one failed channel does not lose feedback the other delivered', async () => {
  const waDown = fakeResend(200, 'APIKey is invalid', 200)
  assert.equal((await handleFeedback(post({ message: 'hi' }), { ...env, ...whatsappEnv }, waDown.fetchImpl)).status, 200)
  const emailDown = fakeResend(422)
  assert.equal((await handleFeedback(post({ message: 'hi' }), { ...env, ...whatsappEnv }, emailDown.fetchImpl)).status, 200)
  const bothDown = fakeResend(422, 'error', 500)
  assert.equal((await handleFeedback(post({ message: 'hi' }), { ...env, ...whatsappEnv }, bothDown.fetchImpl)).status, 502)
})
