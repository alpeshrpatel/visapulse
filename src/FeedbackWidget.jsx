import { useState } from 'react'
import { CheckCircle2, MessageCircle, Send, X } from 'lucide-react'

const FEEDBACK_ENDPOINT = import.meta.env.VITE_FEEDBACK_ENDPOINT || '/api/feedback'
// Digits only, international format without "+" (wa.me requirement). Set VITE_WHATSAPP_NUMBER=""
// at build time to hide the WhatsApp button.
const WHATSAPP_NUMBER = (import.meta.env.VITE_WHATSAPP_NUMBER ?? '14804923225').replace(/\D/g, '')
const WHATSAPP_MESSAGE = 'Hi, I have feedback about VisaPulse.'

function WhatsAppIcon({ size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z" />
    </svg>
  )
}

export default function FeedbackWidget() {
  const [open, setOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState('')
  const [website, setWebsite] = useState('')
  const [status, setStatus] = useState('idle')
  const [notice, setNotice] = useState('')

  async function handleSubmit(event) {
    event.preventDefault()
    if (!message.trim()) {
      setNotice('Please enter your feedback before sending.')
      setStatus('error')
      return
    }

    setStatus('sending')
    setNotice('')

    try {
      const response = await fetch(FEEDBACK_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          email: email.trim(),
          message: message.trim(),
          page: window.location.href,
          website,
        }),
      })

      const data = await response.json().catch(() => ({}))
      if (!response.ok || data.success !== true) {
        throw new Error(data.message || 'Could not send feedback right now.')
      }

      setStatus('sent')
      setNotice('Thanks! Your feedback was sent.')
      setMessage('')
      setEmail('')
      window.setTimeout(() => {
        setStatus('idle')
        setNotice('')
        setOpen(false)
      }, 2200)
    } catch (error) {
      setStatus('error')
      setNotice(error.message || 'Could not send feedback right now. Please try again later.')
    }
  }

  function toggle() {
    setOpen((value) => !value)
    setNotice('')
    if (status === 'error') setStatus('idle')
  }

  return (
    <div className="feedback-widget">
      {open && (
        <section className="feedback-panel" aria-labelledby="feedback-title">
          <header className="feedback-panel-header">
            <div>
              <h2 id="feedback-title">Send feedback</h2>
              <p>Share ideas, bugs, or feature requests.</p>
            </div>
            <button
              type="button"
              className="feedback-close"
              onClick={() => setOpen(false)}
              aria-label="Close feedback form"
            >
              <X size={16} />
            </button>
          </header>

          <form className="feedback-form" onSubmit={handleSubmit}>
            <label className="feedback-field">
              <span>Email (optional)</span>
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
              />
            </label>

            <input
              type="text"
              name="website"
              value={website}
              onChange={(event) => setWebsite(event.target.value)}
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, opacity: 0 }}
            />

            <label className="feedback-field">
              <span>Feedback</span>
              <textarea
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                placeholder="Tell us what you think..."
                rows={5}
                maxLength={5000}
                required
              />
            </label>

            {notice && (
              <p
                className={`feedback-notice ${status === 'error' ? 'is-error' : 'is-success'}`}
                role="status"
              >
                {status === 'sent' && <CheckCircle2 size={14} />}
                {notice}
              </p>
            )}

            <button
              type="submit"
              className="feedback-submit"
              disabled={status === 'sending'}
            >
              <Send size={15} />
              {status === 'sending' ? 'Sending...' : 'Send feedback'}
            </button>
          </form>
        </section>
      )}

      <div className="feedback-actions">
        {WHATSAPP_NUMBER && (
          <a
            className="feedback-whatsapp"
            href={`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(WHATSAPP_MESSAGE)}`}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Chat with VisaPulse on WhatsApp"
            title="Chat on WhatsApp"
          >
            <WhatsAppIcon />
          </a>
        )}
        <button
          type="button"
          className="feedback-toggle"
          onClick={toggle}
          aria-expanded={open}
          aria-label={open ? 'Close feedback' : 'Open feedback'}
        >
          <MessageCircle size={20} />
          <span>Feedback</span>
        </button>
      </div>
    </div>
  )
}
