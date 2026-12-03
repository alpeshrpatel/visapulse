import { useEffect, useState } from 'react'
import { LogOut, User } from 'lucide-react'

const PROVIDER_LABELS = { google: 'Google', facebook: 'Facebook', linkedin: 'LinkedIn' }
const SIGN_IN_ERRORS = {
  denied: 'Sign-in was cancelled.',
  state: 'Sign-in expired. Please try again.',
  token: 'That provider did not complete sign-in. Please try again.',
  profile: 'We could not read your profile from that provider.',
  error: 'Sign-in did not complete. Please try again.',
}

export default function AccountMenu() {
  const [loaded, setLoaded] = useState(false)
  const [user, setUser] = useState(null)
  const [providers, setProviders] = useState([])
  const [open, setOpen] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    // After a failed sign-in the Worker redirects back with ?auth_error=<reason>. Show it once, then clean the URL.
    const params = new URLSearchParams(window.location.search)
    const reason = params.get('auth_error')
    if (reason) {
      setNotice(SIGN_IN_ERRORS[reason] ?? SIGN_IN_ERRORS.error)
      params.delete('auth_error')
      const query = params.toString()
      window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`)
    }

    let cancelled = false
    fetch('/api/auth/me', { headers: { Accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() : { user: null, providers: [] }))
      .catch(() => ({ user: null, providers: [] }))
      .then((data) => {
        if (cancelled) return
        setUser(data.user ?? null)
        setProviders(Array.isArray(data.providers) ? data.providers : [])
        setLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  async function signOut() {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {})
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

  if (!providers.length) {
    return notice ? <p className="account-notice" role="status">{notice}</p> : null
  }

  return (
    <div className="account">
      <button type="button" className="account-chip" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <User size={16} />
        <span>Sign in</span>
      </button>
      {open && (
        <div className="account-panel">
          {providers.map((provider) => (
            <a key={provider} className="account-provider" href={`/api/auth/login/${provider}`}>
              Continue with {PROVIDER_LABELS[provider] ?? provider}
            </a>
          ))}
        </div>
      )}
      {notice && <p className="account-notice" role="status">{notice}</p>}
    </div>
  )
}
