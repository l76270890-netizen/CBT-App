import { useState, type FormEvent } from 'react'
import { ArrowRight, CalendarDays, Check, Clock3, Eye, EyeOff } from 'lucide-react'
import './Auth.css'
import { useAuth } from '../context/AuthContext'
import { SUBSCRIPTIONS_ENABLED } from '../featureFlags'

export type SubscriptionPlan = 'quarterly' | 'semiannual'
export type CheckoutDetails = { name: string; email: string; plan: SubscriptionPlan }

export default function Register({
  setActivePage,
  onContinueToPayment,
  hidden = false,
}: {
  setActivePage: (p: string) => void
  onContinueToPayment: (details: CheckoutDetails) => void
  hidden?: boolean
}) {
  const { register } = useAuth()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [selectedPlan, setSelectedPlan] = useState<SubscriptionPlan | null>(null)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const handleRegister = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    if (!name.trim() || !email.trim() || !password || !confirmPassword) return setError('Fill all fields')
    if (password !== confirmPassword) return setError('Passwords do not match')
    // Subscriptions hidden: create the account immediately, no plan or payment.
    if (!SUBSCRIPTIONS_ENABLED) {
      setSubmitting(true)
      try {
        const result = await register(name.trim(), email.trim(), password)
        if (!result.success) return setError(result.message || 'Could not create your account.')
        setActivePage('home')
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not create your account.')
      } finally {
        setSubmitting(false)
      }
      return
    }
    if (!selectedPlan) return setError('Choose a subscription plan to continue')
    onContinueToPayment({ name: name.trim(), email: email.trim(), plan: selectedPlan })
  }

  return (
    <div className="auth-page auth-register-page" hidden={hidden}>
      <header className="auth-register-header">
        <button type="button" className="auth-register-brand" onClick={() => setActivePage('landing')}>
          <img className="auth-logo" src="/icons/examcore-192.png" alt="" />
          <span>EXAMCORE</span>
        </button>
        <div />
      </header>

      <main className="auth-register-main">
        <section className="auth-card register-card">
          <div className="auth-card-eyebrow">GET STARTED</div>
          <h1 className="auth-title">Create your account</h1>
          <p className="auth-subtitle">Set up your profile and choose how long you’d like full CBT access.</p>

          <form className="auth-form" onSubmit={handleRegister}>
            {error && <div className="auth-error" role="alert">{error}</div>}
            <div className="auth-register-fields">
              <div className="input-group">
                <label htmlFor="register-name">Full Name</label>
                <input id="register-name" className="auth-input" value={name} onChange={event => setName(event.target.value)} placeholder="Your full name" autoComplete="name" required />
              </div>
              <div className="input-group">
                <label htmlFor="register-email">Email Address</label>
                <input id="register-email" className="auth-input" value={email} onChange={event => setEmail(event.target.value)} placeholder="you@example.com" type="email" autoComplete="email" required />
              </div>
              <div className="input-group">
                <label htmlFor="register-password">Password</label>
                <div className="auth-password-input-wrap">
                  <input id="register-password" className="auth-input" value={password} onChange={event => setPassword(event.target.value)} placeholder="Create a password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" required />
                  <button type="button" className="auth-password-toggle" onClick={() => setShowPassword(value => !value)} aria-label={showPassword ? 'Hide password' : 'Show password'}>
                    {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </div>
              <div className="input-group">
                <label htmlFor="register-confirm-password">Confirm Password</label>
                <div className="auth-password-input-wrap">
                  <input id="register-confirm-password" className="auth-input" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} placeholder="Enter your password again" type={showConfirmPassword ? 'text' : 'password'} autoComplete="new-password" required />
                  <button type="button" className="auth-password-toggle" onClick={() => setShowConfirmPassword(value => !value)} aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}>
                    {showConfirmPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </div>
            </div>

            {SUBSCRIPTIONS_ENABLED && (
              <div className="auth-plan-section">
                <div className="auth-plan-heading">
                  <div className="auth-card-eyebrow">PLANS FOR YOUR PREPARATION</div>
                  <h2>Choose Your Subscription</h2>
                  <p>Get full access to the CBT platform for the period you choose.</p>
                </div>
                <div className="auth-plan-grid" role="radiogroup" aria-label="Choose your subscription">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={selectedPlan === 'quarterly'}
                    className={`auth-plan-card${selectedPlan === 'quarterly' ? ' selected' : ''}`}
                    onClick={() => setSelectedPlan('quarterly')}
                  >
                    <span className="auth-plan-top"><span className="auth-plan-icon"><Clock3 size={19} /></span>{selectedPlan === 'quarterly' && <span className="auth-plan-check"><Check size={14} /></span>}</span>
                    <strong>3 Months Plan</strong>
                    <span className="auth-plan-price">₦1,800</span>
                    <span className="auth-plan-description">Full CBT platform access for three months.</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={selectedPlan === 'semiannual'}
                    className={`auth-plan-card${selectedPlan === 'semiannual' ? ' selected' : ''}`}
                    onClick={() => setSelectedPlan('semiannual')}
                  >
                    <span className="auth-plan-top"><span className="auth-plan-icon"><CalendarDays size={19} /></span>{selectedPlan === 'semiannual' && <span className="auth-plan-check"><Check size={14} /></span>}</span>
                    <strong>6 Months Plan</strong>
                    <span className="auth-plan-price">₦3,400</span>
                    <span className="auth-plan-description">Full CBT platform access for six months.</span>
                  </button>
                </div>
              </div>
            )}

            {SUBSCRIPTIONS_ENABLED && (
              <p className="auth-phase-note">After payment, check your email for an activation PIN. Use it to activate your subscription.</p>
            )}
            <button className="auth-btn-primary" type="submit" disabled={submitting}>
              {submitting ? 'Creating your account...' : SUBSCRIPTIONS_ENABLED ? 'Continue to Payment' : 'Create account'} <ArrowRight size={17} />
            </button>
          </form>

          {SUBSCRIPTIONS_ENABLED && (
            <button type="button" className="auth-activation-link" onClick={() => setActivePage('activation')}>Have an activation PIN?</button>
          )}
          <div className="auth-alt-footer">Already have an account? <button type="button" className="auth-link" onClick={() => setActivePage('login')}>Sign in</button></div>
          </section>
      </main>
    </div>
  )
}
