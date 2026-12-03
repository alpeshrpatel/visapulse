import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handleAuth, signToken, verifyToken, getCookie } from '../worker/auth.js'

const SECRET = 'test-session-secret'
const env = {
  SESSION_SECRET: SECRET,
  GOOGLE_CLIENT_ID: 'google-id',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  FACEBOOK_APP_ID: 'fb-id',
  FACEBOOK_APP_SECRET: 'fb-secret',
  LINKEDIN_CLIENT_ID: 'li-id',
  LINKEDIN_CLIENT_SECRET: 'li-secret',
}
const ORIGIN = 'https://visapulse.example'

function get(path, cookie) {
  return new Request(ORIGIN + path, { headers: cookie ? { Cookie: cookie } : {} })
}

// Pulls "name=value" out of a Set-Cookie header so it can be sent back as a Cookie.
function cookiePair(response, name) {
  const header = response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))
  return header ? header.split(';')[0] : null
}

// Replaces network calls: token exchange and profile lookup.
function fakeProvider({ tokenOk = true, profile = {}, profileOk = true } = {}) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url).includes('token') || String(url).includes('oauth/access_token') || String(url).includes('accessToken')) {
      return tokenOk ? Response.json({ access_token: 'provider-token' }) : new Response('bad', { status: 400 })
    }
    return profileOk ? Response.json(profile) : new Response('nope', { status: 401 })
  }
  return { calls, fetchImpl }
}

async function startLogin(provider) {
  const res = await handleAuth(get(`/api/auth/login/${provider}`), env)
  const location = new URL(res.headers.get('Location'))
  return { res, location, state: location.searchParams.get('state'), stateCookie: cookiePair(res, 'vp_oauth') }
}

test('signed tokens verify, reject tampering and expire', async () => {
  const token = await signToken({ name: 'Ada', exp: Math.floor(Date.now() / 1000) + 60 }, SECRET)
  assert.equal((await verifyToken(token, SECRET)).name, 'Ada')
  assert.equal(await verifyToken(token, 'other-secret'), null)
  const [body, sig] = token.split('.')
  const forged = `${body.slice(0, -2)}${body.slice(-2) === 'AA' ? 'BB' : 'AA'}.${sig}`
  assert.equal(await verifyToken(forged, SECRET), null)
  const expired = await signToken({ name: 'Ada', exp: Math.floor(Date.now() / 1000) - 1 }, SECRET)
  assert.equal(await verifyToken(expired, SECRET), null)
  assert.equal(await verifyToken('not-a-token', SECRET), null)
})

test('login redirects to the provider with state, scopes and PKCE for Google', async () => {
  const google = await startLogin('google')
  assert.equal(google.res.status, 302)
  assert.equal(google.location.origin + google.location.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
  assert.equal(google.location.searchParams.get('client_id'), 'google-id')
  assert.equal(google.location.searchParams.get('redirect_uri'), `${ORIGIN}/api/auth/callback/google`)
  assert.equal(google.location.searchParams.get('scope'), 'openid email profile')
  assert.equal(google.location.searchParams.get('code_challenge_method'), 'S256')
  assert.ok(google.state && google.state.length >= 30)
  assert.ok(google.stateCookie, 'state cookie is set')

  const facebook = await startLogin('facebook')
  assert.equal(facebook.location.origin, 'https://www.facebook.com')
  assert.equal(facebook.location.searchParams.get('code_challenge'), null)
  const linkedin = await startLogin('linkedin')
  assert.equal(linkedin.location.origin, 'https://www.linkedin.com')
  assert.equal(linkedin.location.searchParams.get('scope'), 'openid profile email')
})

test('unconfigured providers and missing session secret are refused', async () => {
  assert.equal((await handleAuth(get('/api/auth/login/google'), {})).status, 503)
  assert.equal((await handleAuth(get('/api/auth/login/google'), { ...env, SESSION_SECRET: '' })).status, 503)
  assert.equal((await handleAuth(get('/api/auth/login/twitter'), env)).status, 404)
})

test('full sign-in creates a session cookie and records the user', async () => {
  const { state, stateCookie } = await startLogin('google')
  const { calls, fetchImpl } = fakeProvider({
    profile: { sub: 'g-123', email: 'ada@example.com', email_verified: true, name: 'Ada Lovelace', picture: 'https://img/ada.png' },
  })
  const res = await handleAuth(
    get(`/api/auth/callback/google?code=auth-code&state=${state}`, stateCookie),
    env,
    fetchImpl,
  )
  assert.equal(res.status, 302)
  assert.equal(res.headers.get('Location'), '/')

  const tokenCall = calls[0]
  assert.match(tokenCall.init.body.toString(), /grant_type=authorization_code/)
  assert.match(tokenCall.init.body.toString(), /code_verifier=/)
  assert.equal(calls[1].init.headers.Authorization, 'Bearer provider-token')

  const session = await verifyToken(cookiePair(res, 'vp_session').split('=')[1], SECRET)
  assert.equal(session.provider, 'google')
  assert.equal(session.name, 'Ada Lovelace')
  assert.equal(session.email, 'ada@example.com')
  assert.equal(session.sub, 'google:g-123')
})

test('callback rejects a missing, mismatched or forged state', async () => {
  const { state, stateCookie } = await startLogin('google')
  const { fetchImpl } = fakeProvider({ profile: { sub: 'x' } })

  const noCookie = await handleAuth(get(`/api/auth/callback/google?code=c&state=${state}`), env, fetchImpl)
  assert.equal(noCookie.headers.get('Location'), '/?auth_error=state')

  const wrongState = await handleAuth(get(`/api/auth/callback/google?code=c&state=nope`, stateCookie), env, fetchImpl)
  assert.equal(wrongState.headers.get('Location'), '/?auth_error=state')

  const otherProvider = await startLogin('facebook')
  const crossed = await handleAuth(
    get(`/api/auth/callback/google?code=c&state=${state}`, otherProvider.stateCookie),
    env,
    fetchImpl,
  )
  assert.equal(crossed.headers.get('Location'), '/?auth_error=state')
})

test('callback reports provider errors and denied consent without a session', async () => {
  const { state, stateCookie } = await startLogin('linkedin')
  const denied = await handleAuth(get(`/api/auth/callback/linkedin?error=access_denied&state=${state}`, stateCookie), env)
  assert.equal(denied.headers.get('Location'), '/?auth_error=denied')

  const badToken = fakeProvider({ tokenOk: false })
  const tokenFail = await handleAuth(
    get(`/api/auth/callback/linkedin?code=c&state=${state}`, stateCookie),
    env,
    badToken.fetchImpl,
  )
  assert.equal(tokenFail.headers.get('Location'), '/?auth_error=token')
  assert.equal(cookiePair(tokenFail, 'vp_session'), null)

  const badProfile = fakeProvider({ profileOk: false })
  const profileFail = await handleAuth(
    get(`/api/auth/callback/linkedin?code=c&state=${state}`, stateCookie),
    env,
    badProfile.fetchImpl,
  )
  assert.equal(profileFail.headers.get('Location'), '/?auth_error=profile')
})

test('Facebook uses GET for the token and handles a missing email', async () => {
  const { state, stateCookie } = await startLogin('facebook')
  const { calls, fetchImpl } = fakeProvider({ profile: { id: '42', name: 'Grace' } })
  const res = await handleAuth(get(`/api/auth/callback/facebook?code=c&state=${state}`, stateCookie), env, fetchImpl)
  assert.match(calls[0].url, /^https:\/\/graph\.facebook\.com\/v21\.0\/oauth\/access_token\?/)
  const session = await verifyToken(cookiePair(res, 'vp_session').split('=')[1], SECRET)
  assert.equal(session.sub, 'facebook:42')
  assert.equal(session.email, null)
})

test('a configured D1 database records each sign-in as one row per account', async () => {
  const rows = []
  const db = {
    prepare: () => ({
      bind: (...values) => ({
        run: async () => {
          rows.push(values)
          return {}
        },
      }),
    }),
  }
  const { state, stateCookie } = await startLogin('linkedin')
  const { fetchImpl } = fakeProvider({ profile: { sub: 'li-9', email: 'l@example.com', name: 'Linda' } })
  const res = await handleAuth(get(`/api/auth/callback/linkedin?code=c&state=${state}`, stateCookie), { ...env, DB: db }, fetchImpl)
  assert.equal(res.headers.get('Location'), '/')
  assert.equal(rows[0][0], 'linkedin')
  assert.equal(rows[0][1], 'li-9')
  assert.equal(rows[0][2], 'l@example.com')
})

test('a database failure does not block sign-in', async () => {
  const db = { prepare: () => ({ bind: () => ({ run: async () => { throw new Error('D1 down') } }) }) }
  const { state, stateCookie } = await startLogin('google')
  const { fetchImpl } = fakeProvider({ profile: { sub: 'g-1', email: 'a@example.com' } })
  const res = await handleAuth(get(`/api/auth/callback/google?code=c&state=${state}`, stateCookie), { ...env, DB: db }, fetchImpl)
  assert.equal(res.headers.get('Location'), '/')
  assert.ok(cookiePair(res, 'vp_session'))
})

test('me reports the signed-in user and configured providers', async () => {
  const anonymous = await (await handleAuth(get('/api/auth/me'), env)).json()
  assert.equal(anonymous.user, null)
  assert.deepEqual(anonymous.providers, ['google', 'facebook', 'linkedin'])

  const session = await signToken(
    { provider: 'google', name: 'Ada', email: 'ada@example.com', picture: null, exp: Math.floor(Date.now() / 1000) + 60 },
    SECRET,
  )
  const signedIn = await (await handleAuth(get('/api/auth/me', `vp_session=${session}`), env)).json()
  assert.equal(signedIn.user.name, 'Ada')
  assert.equal(signedIn.user.email, 'ada@example.com')
  assert.equal(getCookie(get('/', `vp_session=${session}`), 'vp_session'), session)
})

test('logout clears the session cookie', async () => {
  const res = await handleAuth(
    new Request(`${ORIGIN}/api/auth/logout`, { method: 'POST', headers: { Origin: ORIGIN } }),
    env,
  )
  assert.equal(res.status, 200)
  assert.match(res.headers.get('Set-Cookie'), /^vp_session=; .*Max-Age=0/)

  const crossSite = await handleAuth(
    new Request(`${ORIGIN}/api/auth/logout`, { method: 'POST', headers: { Origin: 'https://evil.example' } }),
    env,
  )
  assert.equal(crossSite.status, 403)
})
