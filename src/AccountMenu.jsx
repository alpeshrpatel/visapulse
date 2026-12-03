import { useEffect, useState } from 'react'
import { LogOut, User } from 'lucide-react'
import { firebaseConfigured, signInWithProvider, signOutOfFirebase } from './firebaseAuth.js'

const PROVIDER_LABELS = { google: 'Google', facebook: 'Facebook' }
const SIGN_IN_ERRORS = {
  denied: 'Sign-in was cancelled.',
  state: 'Sign-in expired. Please try again.',
  token: 'That provider did not complete sign-in. Please try again.',
  profile: 'We could not read your profile from that provider.',
  error: 'Sign-in did not complete. Please try again.',
}

// Firebase error codes that mean the user chose to stop, which needs no message.
const QUIET_CODES = new Set(['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/user-cancelled'])

export default function AccountMenu() {
  const [loaded, setLoaded] = useState(false)
  const [user, setUser] = useState(null)
  const [providers, setProviders] = useState([])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let cancelled = false
    fetch('/api/auth/me', { headers: { Accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() : { user: null, providers: [] }))
      .catch(() => ({ user: null, providers: [] }))
      .then((data) => {
        if (cancelled) return
        setUser(data.user ?? null)
        // Only offer providers the browser can also start (the Firebase web config is present).
        setProviders(firebaseConfigured && Array.isArray(data.providers) ? data.providers : [])
        setLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  async function signIn(name) {
    setBusy(true)
    setNotice('')
    try {
      const idToken = await signInWithProvider(name)
      const response = await fetch('/api/auth/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ idToken }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok || !data.success) throw new Error('verify')
      setUser(data.user)
      setOpen(false)
    } catch (error) {
      if (!QUIET_CODES.has(error?.code)) {
        setNotice(error?.message === 'verify' ? SIGN_IN_ERRORS.token : SIGN_IN_ERRORS.error)
      }
    } finally {
      setBusy(false)
    }
  }

  async function signOut() {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {})
    await signOutOfFirebase().catch(() => {})
    setUser(null)
    setOpen(false)
  }

  if (!loaded) return null

  if (user) {
    return (
      <div className="account">
        <button type="button" className="account-chip" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
          {user.picture ? (
            <img src={user.picture} alt="" width="22" height="22" referrerPolicy="no-referrer" />
          ) : (
            <User size={16} />
          )}
          <span>{user.name || user.email || 'Account'}</span>
        </button>
        {open && (
          <div className="account-panel">
            {user.email && <p className="account-email">{user.email}</p>}
            <button type="button" className="account-provider" onClick={signOut}>
              <LogOut size={14} /> Sign out
            </button>
          </div>
        )}
      </div>
    )
  }

  if (!providers.length) return null

  return (
    <div className="account">
      <button type="button" className="account-chip" onClick={() => setOpen((value) => !value)} aria-expanded={open} disabled={busy}>
        <User size={16} />
        <span>{busy ? 'Signing in…' : 'Sign in'}</span>
      </button>
      {open && (
        <div className="account-panel">
          {providers.map((provider) => (
            <button key={provider} type="button" className="account-provider" onClick={() => signIn(provider)} disabled={busy}>
              Continue with {PROVIDER_LABELS[provider] ?? provider}
            </button>
          ))}
        </div>
      )}
      {notice && <p className="account-notice" role="status">{notice}</p>}
    </div>
  )
}
