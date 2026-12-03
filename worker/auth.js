// Sign-in with Google and Facebook through Firebase Authentication.
//
// The browser signs the user in with the Firebase SDK and gets a Firebase ID token (a signed JWT).
// POST /api/auth/session sends that token here; the Worker checks its signature and claims against
// Google's public keys, then sets a signed session cookie (SESSION_SECRET) that lasts 7 days.
// Firebase lists the sign-in count for the project in the Firebase console (Authentication → Users).

const SESSION_COOKIE = 'vp_session'
const SESSION_TTL = 60 * 60 * 24 * 7 // seconds
const ALLOWED_PROVIDERS = { 'google.com': 'google', 'facebook.com': 'facebook' }

const enc = new TextEncoder()
const dec = new TextDecoder()

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extraHeaders },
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

function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

// Session token = base64url(JSON payload) + "." + base64url(HMAC-SHA256). Payload carries exp (seconds).
export async function signSession(payload, secret) {
  const body = b64url(enc.encode(JSON.stringify(payload)))
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body))
  return `${body}.${b64url(signature)}`
}

export async function verifySession(token, secret) {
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

// ---- Firebase ID token verification -------------------------------------------------------------

export const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'

let keyCache = { keys: null, until: 0 }

export function resetKeyCache() {
  keyCache = { keys: null, until: 0 }
}

// Google's signing keys change rarely; cache them for as long as the response says (default 1 hour).
async function signingKeys(fetchImpl) {
  if (keyCache.keys && Date.now() < keyCache.until) return keyCache.keys
  const response = await fetchImpl(FIREBASE_JWKS_URL)
  if (!response.ok) throw new Error(`Could not load Firebase signing keys (${response.status})`)
  const { keys = [] } = await response.json()
  const maxAge = Number(/max-age=(\d+)/.exec(response.headers.get('Cache-Control') || '')?.[1]) || 3600
  keyCache = { keys: new Map(keys.map((key) => [key.kid, key])), until: Date.now() + maxAge * 1000 }
  return keyCache.keys
}

// Returns the token's claims if it is a valid, unexpired Firebase ID token for this project, else null.
export async function verifyFirebaseIdToken(idToken, projectId, fetchImpl = fetch) {
  if (typeof idToken !== 'string' || idToken.split('.').length !== 3) return null
  const [headerPart, claimsPart, signaturePart] = idToken.split('.')
  try {
    const header = JSON.parse(dec.decode(b64urlToBytes(headerPart)))
    if (header.alg !== 'RS256' || !header.kid) return null

    const jwk = (await signingKeys(fetchImpl)).get(header.kid)
    if (!jwk) return null
    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    )
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      b64urlToBytes(signaturePart),
      enc.encode(`${headerPart}.${claimsPart}`),
    )
    if (!valid) return null

    const claims = JSON.parse(dec.decode(b64urlToBytes(claimsPart)))
    const now = Math.floor(Date.now() / 1000)
    if (claims.aud !== projectId || claims.iss !== `https://securetoken.google.com/${projectId}`) return null
    if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 128) return null
    if (!(claims.exp > now) || !(claims.iat <= now + 300) || !(claims.auth_time <= now + 300)) return null
    return claims
  } catch {
    return null
  }
}

// ---- Routes ---------------------------------------------------------------------------------------

function configured(env) {
  return Boolean(env.FIREBASE_PROJECT_ID && env.SESSION_SECRET)
}

function providersFor(env) {
  return configured(env) ? Object.values(ALLOWED_PROVIDERS) : []
}

function getCookie(request, name) {
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const index = part.indexOf('=')
    if (index > 0 && part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim())
  }
  return null
}

function sessionCookie(value, maxAge) {
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`
}

async function createSession(request, env, fetchImpl) {
  if (!configured(env)) return json({ success: false, message: 'Sign-in is not configured.' }, 503)

  const origin = request.headers.get('Origin')
  if (origin && origin !== new URL(request.url).origin) return json({ success: false, message: 'Forbidden' }, 403)

  let body
  try {
    body = await request.json()
  } catch {
    return json({ success: false, message: 'Invalid request body' }, 400)
  }

  const claims = await verifyFirebaseIdToken(body?.idToken, env.FIREBASE_PROJECT_ID, fetchImpl)
  const provider = claims && ALLOWED_PROVIDERS[claims.firebase?.sign_in_provider]
  if (!claims || !provider) return json({ success: false, message: 'Sign-in could not be verified.' }, 401)

  const user = {
    provider,
    name: typeof claims.name === 'string' ? claims.name.slice(0, 200) : null,
    email: typeof claims.email === 'string' ? claims.email.slice(0, 254) : null,
    picture: typeof claims.picture === 'string' ? claims.picture.slice(0, 500) : null,
  }
  const session = await signSession(
    { sub: claims.sub, ...user, exp: Math.floor(Date.now() / 1000) + SESSION_TTL },
    env.SESSION_SECRET,
  )
  return json({ success: true, user }, 200, { 'Set-Cookie': sessionCookie(session, SESSION_TTL) })
}

async function me(request, env) {
  const session = configured(env) ? await verifySession(getCookie(request, SESSION_COOKIE), env.SESSION_SECRET) : null
  const user = session ? { provider: session.provider, name: session.name, email: session.email, picture: session.picture } : null
  return json({ user, providers: providersFor(env) })
}

function logout(request) {
  const origin = request.headers.get('Origin')
  if (origin && origin !== new URL(request.url).origin) return json({ success: false, message: 'Forbidden' }, 403)
  return json({ success: true }, 200, { 'Set-Cookie': sessionCookie('', 0) })
}

export async function handleAuth(request, env, fetchImpl = fetch) {
  const [, , action] = new URL(request.url).pathname.split('/').filter(Boolean) // api, auth, action

  if (action === 'session' && request.method === 'POST') return createSession(request, env, fetchImpl)
  if (action === 'me' && request.method === 'GET') return me(request, env)
  if (action === 'logout' && request.method === 'POST') return logout(request)
  return json({ success: false, message: 'Not found' }, 404)
}
