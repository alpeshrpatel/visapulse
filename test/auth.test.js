import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { handleAuth, resetKeyCache, FIREBASE_JWKS_URL } from '../worker/auth.js'

const PROJECT = 'visapulse-test'
const SECRET = 'test-session-secret'
const ORIGIN = 'https://visapulse.example'
const env = { FIREBASE_PROJECT_ID: PROJECT, SESSION_SECRET: SECRET }
const enc = new TextEncoder()

let privateKey
let publicJwk

before(async () => {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )
  privateKey = pair.privateKey
  publicJwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'key-1', alg: 'RS256', use: 'sig' }
})

const b64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const jsonB64 = (value) => b64url(enc.encode(JSON.stringify(value)))

// Builds a Firebase-style ID token signed with the test key.
async function firebaseToken(overrides = {}, { kid = 'key-1', alg = 'RS256' } = {}) {
  const now = Math.floor(Date.now() / 1000)
  const claims = {
    aud: PROJECT,
    iss: `https://securetoken.google.com/${PROJECT}`,
    sub: 'firebase-user-1',
    iat: now,
    exp: now + 3600,
    auth_time: now,
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    picture: 'https://img.example/ada.png',
    firebase: { sign_in_provider: 'google.com' },
    ...overrides,
  }
  const head = jsonB64({ alg, kid, typ: 'JWT' })
  const body = jsonB64(claims)
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, enc.encode(`${head}.${body}`))
  return `${head}.${body}.${b64url(signature)}`
}

// Stands in for Google's public key endpoint.
function fakeGoogle(keys = [publicJwk]) {
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    if (String(url) === FIREBASE_JWKS_URL) {
      return new Response(JSON.stringify({ keys }), { headers: { 'Cache-Control': 'public, max-age=3600' } })
    }
    return new Response('no', { status: 404 })
  }
  return { calls, fetchImpl }
}

function post(path, body, headers = {}) {
  return new Request(ORIGIN + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function sessionPair(response) {
  const header = response.headers.getSetCookie().find((c) => c.startsWith('vp_session='))
  return header ? header.split(';')[0] : null
}

test('a valid Firebase Google token creates a session and returns the user', async () => {
  resetKeyCache()
  const { fetchImpl } = fakeGoogle()
  const res = await handleAuth(post('/api/auth/session', { idToken: await firebaseToken() }), env, fetchImpl)
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.user.provider, 'google')
  assert.equal(body.user.email, 'ada@example.com')
  assert.match(res.headers.get('Set-Cookie'), /^vp_session=.*HttpOnly; Secure; SameSite=Lax/)
})

test('a Facebook token is accepted and tagged as facebook', async () => {
  resetKeyCache()
  const { fetchImpl } = fakeGoogle()
  const token = await firebaseToken({ firebase: { sign_in_provider: 'facebook.com' } })
  const body = await (await handleAuth(post('/api/auth/session', { idToken: token }), env, fetchImpl)).json()
  assert.equal(body.user.provider, 'facebook')
})

test('tokens that fail any check are refused with 401 and no cookie', async () => {
  resetKeyCache()
  const cases = {
    'wrong audience': await firebaseToken({ aud: 'someone-else' }),
    'wrong issuer': await firebaseToken({ iss: 'https://securetoken.google.com/someone-else' }),
    expired: await firebaseToken({ exp: Math.floor(Date.now() / 1000) - 10 }),
    'other sign-in provider': await firebaseToken({ firebase: { sign_in_provider: 'password' } }),
    'missing subject': await firebaseToken({ sub: '' }),
    'unknown key id': await firebaseToken({}, { kid: 'other-key' }),
    'HS256 algorithm': await firebaseToken({}, { alg: 'HS256' }),
  }
  const { fetchImpl } = fakeGoogle()
  for (const [label, token] of Object.entries(cases)) {
    const res = await handleAuth(post('/api/auth/session', { idToken: token }), env, fetchImpl)
    assert.equal(res.status, 401, label)
    assert.equal(sessionPair(res), null, label)
  }
})

test('a tampered payload fails the signature check', async () => {
  resetKeyCache()
  const [head, , sig] = (await firebaseToken()).split('.')
  const evil = jsonB64({ aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: 'x', iat: 1, exp: 9999999999, auth_time: 1, firebase: { sign_in_provider: 'google.com' }, email: 'mallory@example.com' })
  const { fetchImpl } = fakeGoogle()
  const res = await handleAuth(post('/api/auth/session', { idToken: `${head}.${evil}.${sig}` }), env, fetchImpl)
  assert.equal(res.status, 401)
})

test('Google keys are fetched once and reused while cached', async () => {
  resetKeyCache()
  const { calls, fetchImpl } = fakeGoogle()
  await handleAuth(post('/api/auth/session', { idToken: await firebaseToken() }), env, fetchImpl)
  await handleAuth(post('/api/auth/session', { idToken: await firebaseToken() }), env, fetchImpl)
  assert.equal(calls.filter((url) => url === FIREBASE_JWKS_URL).length, 1)
})

test('session endpoint refuses cross-site posts, bad bodies and unconfigured setups', async () => {
  resetKeyCache()
  const { fetchImpl } = fakeGoogle()
  const token = await firebaseToken()
  const crossSite = new Request(`${ORIGIN}/api/auth/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ idToken: token }),
  })
  assert.equal((await handleAuth(crossSite, env, fetchImpl)).status, 403)
  assert.equal((await handleAuth(post('/api/auth/session', '{bad json'), env, fetchImpl)).status, 400)
  assert.equal((await handleAuth(post('/api/auth/session', { idToken: token }), {}, fetchImpl)).status, 503)
})

test('me returns the signed-in user and the providers; logout clears the cookie', async () => {
  resetKeyCache()
  const { fetchImpl } = fakeGoogle()
  const login = await handleAuth(post('/api/auth/session', { idToken: await firebaseToken() }), env, fetchImpl)
  const cookie = sessionPair(login)

  const signedIn = await (await handleAuth(new Request(`${ORIGIN}/api/auth/me`, { headers: { Cookie: cookie } }), env)).json()
  assert.equal(signedIn.user.name, 'Ada Lovelace')
  assert.deepEqual(signedIn.providers, ['google', 'facebook'])

  const anonymous = await (await handleAuth(new Request(`${ORIGIN}/api/auth/me`), env)).json()
  assert.equal(anonymous.user, null)
  const unconfigured = await (await handleAuth(new Request(`${ORIGIN}/api/auth/me`), {})).json()
  assert.deepEqual(unconfigured.providers, [])

  const out = await handleAuth(new Request(`${ORIGIN}/api/auth/logout`, { method: 'POST', headers: { Origin: ORIGIN } }), env)
  assert.match(out.headers.get('Set-Cookie'), /^vp_session=; .*Max-Age=0/)
})
