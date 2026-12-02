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

function fakeResend(status = 200) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) })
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
