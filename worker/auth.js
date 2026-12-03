// Sign-in with Google, Facebook and LinkedIn, handled entirely inside the Worker (no paid auth service).
//
// Flow: /api/auth/login/<provider> sets a signed, short-lived "state" cookie and redirects to the provider.
// The provider redirects back to /api/auth/callback/<provider>, where the Worker checks the state, exchanges
// the code for an access token, reads the user's basic profile, and sets a signed session cookie.
//
// Sessions are stateless HMAC-signed cookies (SESSION_SECRET). Users are optionally recorded in a D1
// database bound as DB (see migrations/0001_users.sql) so the owner can count registered users.

const SESSION_COOKIE = 'vp_session'
const STATE_COOKIE = 'vp_oauth'
const SESSION_TTL = 60 * 60 * 24 * 7 // seconds
const STATE_TTL = 60 * 10

// Provider endpoints. Facebook is pinned to one Graph API version; bump it when Meta retires it.
export const PROVIDERS = {
  google: {
    label: 'Google',
    idKey: 'GOOGLE_CLIENT_ID',
    secretKey: 'GOOGLE_CLIENT_SECRET',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    tokenMethod: 'POST',
    profileUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
    scope: 'openid email profile',
    pkce: true,
    normalize: (p) => ({
      providerId: p.sub,
      email: p.email ?? null,
      emailVerified: p.email_verified === true,
      name: p.name ?? null,
      picture: p.picture ?? null,
    }),
  },
  facebook: {
    label: 'Facebook',
    idKey: 'FACEBOOK_APP_ID',
    secretKey: 'FACEBOOK_APP_SECRET',
    authorizeUrl: 'https://www.facebook.com/v21.0/dialog/oauth',
    tokenUrl: 'https://graph.facebook.com/v21.0/oauth/access_token',
    tokenMethod: 'GET',
    profileUrl: 'https://graph.facebook.com/v21.0/me?fields=id,name,email,picture.width(200).height(200)',
    scope: 'email,public_profile',
    pkce: false,
    normalize: (p) => ({
      providerId: p.id,
      email: p.email ?? null,
      emailVerified: Boolean(p.email),
      name: p.name ?? null,
      picture: p.picture?.data?.url ?? null,
    }),
  },
  linkedin: {
    label: 'LinkedIn',
    idKey: 'LINKEDIN_CLIENT_ID',
    secretKey: 'LINKEDIN_CLIENT_SECRET',
    authorizeUrl: 'https://www.linkedin.com/oauth/v2/authorization',
    tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
    tokenMethod: 'POST',
    profileUrl: 'https://api.linkedin.com/v2/userinfo',
    scope: 'openid profile email',
    pkce: false,
    normalize: (p) => ({
      providerId: p.sub,
      email: p.email ?? null,
      emailVerified: p.email_verified === true,
      name: p.name ?? ([p.given_name, p.family_name].filter(Boolean).join(' ') || null),
      picture: p.picture ?? null,
    }),
  },
}

const enc = new TextEncoder()
const dec = new TextDecoder()

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

function b64url(bytes) {
  let binary = ''
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function b64urlToBytes(text) {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=')
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0))
}

export function randomToken(byteLength = 32) {
  const bytes = new Uint8Array(byteLength)
  crypto.getRandomValues(bytes)
  return b64url(bytes)
}

function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

// Signed token = base64url(JSON payload) + "." + base64url(HMAC-SHA256). Payload must include exp (seconds).
export async function signToken(payload, secret) {
  const body = b64url(enc.encode(JSON.stringify(payload)))
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body))
  return `${body}.${b64url(signature)}`
}

export async function verifyToken(token, secret) {
  if (typeof token !== 'string' || !token.includes('.')) return null
  const [body, signature] = token.split('.')
  try {
    const valid = await crypto.subtle.verify('HMAC', await hmacKey(secret), b64urlToBytes(signature), enc.encode(body))
    if (!valid) return null
    const payload = JSON.parse(dec.decode(b64urlToBytes(body)))
    if (!payload.exp || payload.exp * 1000 < Date.now()) return null
    return payload
  } catch {
    return null
  }
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export function getCookie(request, name) {
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const index = part.indexOf('=')
    if (index > 0 && part.slice(0, index).trim() === name) {
      return decodeURIComponent(part.slice(index + 1).trim())
    }
  }
  return null
}

function setCookie(name, value, maxAge) {
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`
}

function clearCookie(name) {
  return `${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`
}

function redirectTo(path, cookies = []) {
  const headers = new Headers({ Location: path })
  for (const cookie of cookies) headers.append('Set-Cookie', cookie)
  return new Response(null, { status: 302, headers })
}

function configuredProviders(env) {
  return Object.keys(PROVIDERS).filter((name) => env[PROVIDERS[name].idKey] && env[PROVIDERS[name].secretKey])
}

function providerConfig(env, name) {
  const provider = PROVIDERS[name]
  if (!provider || !configuredProviders(env).includes(name)) return null
  return { ...provider, id: env[provider.idKey], secret: env[provider.secretKey] }
}

async function pkceChallenge(verifier) {
  return b64url(await crypto.subtle.digest('SHA-256', enc.encode(verifier)))
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000)
}

async function saveUser(env, user) {
  if (!env.DB) return
  await env.DB.prepare(
    `INSERT INTO users (provider, provider_id, email, name, picture, created_at, last_login_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
     ON CONFLICT(provider, provider_id) DO UPDATE SET
       email = excluded.email, name = excluded.name, picture = excluded.picture, last_login_at = excluded.last_login_at`,
  )
    .bind(user.provider, user.providerId, user.email, user.name, user.picture, new Date().toISOString())
    .run()
}

async function login(request, env, name) {
  if (!PROVIDERS[name]) return json({ success: false, message: 'Not found' }, 404)
  const provider = providerConfig(env, name)
  if (!provider || !env.SESSION_SECRET) return json({ success: false, message: 'Sign-in is not configured.' }, 503)

  const state = randomToken(24)
  const verifier = provider.pkce ? randomToken(48) : null
  const redirectUri = `${new URL(request.url).origin}/api/auth/callback/${name}`
  const params = new URLSearchParams({
    client_id: provider.id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: provider.scope,
    state,
  })
  if (verifier) {
    params.set('code_challenge', await pkceChallenge(verifier))
    params.set('code_challenge_method', 'S256')
  }

  const stateCookie = await signToken({ state, verifier, provider: name, exp: nowSeconds() + STATE_TTL }, env.SESSION_SECRET)
  return redirectTo(`${provider.authorizeUrl}?${params}`, [setCookie(STATE_COOKIE, stateCookie, STATE_TTL)])
}

async function callback(request, env, name, fetchImpl) {
  if (!PROVIDERS[name]) return json({ success: false, message: 'Not found' }, 404)
  const provider = providerConfig(env, name)
  if (!provider || !env.SESSION_SECRET) return json({ success: false, message: 'Sign-in is not configured.' }, 503)

  const url = new URL(request.url)
  const fail = (reason) => redirectTo(`/?auth_error=${reason}`, [clearCookie(STATE_COOKIE)])
  if (url.searchParams.get('error')) return fail('denied')

  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  const saved = await verifyToken(getCookie(request, STATE_COOKIE), env.SESSION_SECRET)
  if (!code || !state || !saved || saved.provider !== name || !safeEqual(saved.state, state)) return fail('state')

  try {
    const redirectUri = `${url.origin}/api/auth/callback/${name}`
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: provider.id,
      client_secret: provider.secret,
    })
    if (saved.verifier) form.set('code_verifier', saved.verifier)

    let tokenResponse
    if (provider.tokenMethod === 'GET') {
      tokenResponse = await fetchImpl(`${provider.tokenUrl}?${form}`)
    } else {
      tokenResponse = await fetchImpl(provider.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: form,
      })
    }
    if (!tokenResponse.ok) return fail('token')
    const token = await tokenResponse.json().catch(() => null)
    if (!token?.access_token) return fail('token')

    const profileResponse = await fetchImpl(provider.profileUrl, {
      headers: { Authorization: `Bearer ${token.access_token}`, Accept: 'application/json' },
    })
    if (!profileResponse.ok) return fail('profile')
    const profile = provider.normalize(await profileResponse.json().catch(() => ({})))
    if (!profile.providerId) return fail('profile')

    const user = { provider: name, providerId: String(profile.providerId), ...profile }
    try {
      await saveUser(env, user)
    } catch (error) {
      // Recording the user must never block their sign-in.
      console.error('Could not record user', error?.message ?? error)
    }

    const session = await signToken(
      {
        sub: `${name}:${user.providerId}`,
        provider: name,
        name: user.name,
        email: user.email,
        picture: user.picture,
        exp: nowSeconds() + SESSION_TTL,
      },
      env.SESSION_SECRET,
    )
    return redirectTo('/', [setCookie(SESSION_COOKIE, session, SESSION_TTL), clearCookie(STATE_COOKIE)])
  } catch (error) {
    console.error(`${name} sign-in failed`, error?.message ?? error)
    return fail('error')
  }
}

async function me(request, env) {
  const providers = env.SESSION_SECRET ? configuredProviders(env) : []
  const session = env.SESSION_SECRET ? await verifyToken(getCookie(request, SESSION_COOKIE), env.SESSION_SECRET) : null
  const user = session
    ? { provider: session.provider, name: session.name, email: session.email, picture: session.picture }
    : null
  return json({ user, providers })
}

function logout(request) {
  const origin = request.headers.get('Origin')
  if (origin && origin !== new URL(request.url).origin) return json({ success: false, message: 'Forbidden' }, 403)
  return new Response(JSON.stringify({ success: true }), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Set-Cookie': clearCookie(SESSION_COOKIE) },
  })
}

export async function handleAuth(request, env, fetchImpl = fetch) {
  const parts = new URL(request.url).pathname.split('/').filter(Boolean) // ['api', 'auth', action, provider?]
  const [, , action, provider] = parts

  if (action === 'me' && request.method === 'GET') return me(request, env)
  if (action === 'logout' && request.method === 'POST') return logout(request)
  if (action === 'login' && request.method === 'GET' && provider) return login(request, env, provider)
  if (action === 'callback' && request.method === 'GET' && provider) return callback(request, env, provider, fetchImpl)
  return json({ success: false, message: 'Not found' }, 404)
}
