import { useState, type FormEvent } from 'react'
import { ArrowRight, CheckCircle2, Eye, EyeOff, KeyRound, Mail } from 'lucide-react'
import BackChevron from '../components/BackChevron'
import { apiRequest } from '../api'
import { useAuth } from '../context/AuthContext'
import './Auth.css'

type Props = { setActivePage: (page: string) => void }

export default function ForgotPassword({ setActivePage }: Props) {
  const { logout } = useAuth()
  const token = new URLSearchParams(window.location.search).get('token') || ''
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [requestSent, setRequestSent] = useState(false)
  const [passwordReset, setPasswordReset] = useState(false)

  const goToLogin = () => {
    if (window.location.pathname === '/reset-password' || window.location.pathname === '/forgot-password') {
      window.history.replaceState({ ...window.history.state, examcorePage: 'login' }, '', '/')
    }
    setActivePage('login')
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    setNotice('')
    setIsLoading(true)
    try {
      if (!token) {
        const response = await apiRequest<{ message?: string }>('/api/password/forgot', {
          method: 'POST',
          body: JSON.stringify({ email: email.trim() }),
        })
        setNotice(response.message || 'If an account exists for that email, a reset link will be sent shortly.')
        setRequestSent(true)
        return
      }

      if (password.length < 8) {
        setError('Your password must be at least 8 characters.')
        return
      }
      if (password !== confirmPassword) {
        setError('The passwords do not match.')
        return
      }

      const response = await apiRequest<{ message?: string }>('/api/password/reset', {
        method: 'POST',
        body: JSON.stringify({ token, password }),
      })
      setNotice(response.message || 'Your password has been changed. Sign in with your new password to continue.')
      logout()
      setPasswordReset(true)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Something went wrong. Please try again.')
    } finally {
      setIsLoading(false)
    }
  }

  const resetMode = Boolean(token)
  const complete = resetMode ? passwordReset : requestSent

  return (
    <div className="auth-page auth-recovery-page">
      <main className="auth-recovery-main">
        <section className="auth-card auth-recovery-card">
          <button type="button" className="auth-recovery-back" onClick={goToLogin} aria-label="Back to sign in">
            <BackChevron size={18} />
          </button>
          <div className="auth-recovery-brand">
            <img className="auth-logo" src="/icons/examcore-192.png" alt="" />
            <span>EXAMCORE</span>
          </div>

          <div className="auth-recovery-icon" aria-hidden="true">
            {complete ? <CheckCircle2 size={23} /> : resetMode ? <KeyRound size={23} /> : <Mail size={23} />}
          </div>
          <div className="auth-card-eyebrow">{complete ? 'YOU’RE ALL SET' : 'ACCOUNT RECOVERY'}</div>
          <h1 className="auth-title">
            {complete ? (resetMode ? 'Password updated' : 'Check your email') : (resetMode ? 'Reset password' : 'Forgot password?')}
          </h1>
          <p className="auth-subtitle">
            {complete
              ? (resetMode
                ? 'Your password has been changed. Sign in with your new password to continue.'
                : 'If an account exists for that email, we’ll send a secure password reset link.')
              : (resetMode
                ? 'Choose a new password for your ExamCore account.'
                : 'Enter the email address linked to your account and we’ll send you a reset link.')}
          </p>

          {!complete && (
            <form className="auth-form auth-recovery-form" onSubmit={handleSubmit}>
              {error && <div className="auth-error" role="alert">{error}</div>}
              {notice && <div className="auth-info auth-error" role="status">{notice}</div>}
              {!resetMode ? (
                <div className="input-group">
                  <label htmlFor="recovery-email">Email Address</label>
                  <div className="auth-recovery-input-wrap">
                    <Mail size={17} aria-hidden="true" />
                    <input
                      id="recovery-email"
                      className="auth-input"
                      type="email"
                      autoComplete="email"
                      placeholder="you@example.com"
                      value={email}
                      onChange={event => setEmail(event.target.value)}
                      required
                    />
                  </div>
                </div>
              ) : (
                <>
                  <div className="input-group">
                    <label htmlFor="recovery-password">New Password</label>
                    <div className="auth-recovery-input-wrap">
                      <KeyRound size={17} aria-hidden="true" />
                      <input
                        id="recovery-password"
                        className="auth-input"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        placeholder="At least 8 characters"
                        value={password}
                        onChange={event => setPassword(event.target.value)}
                        minLength={8}
                        maxLength={256}
                        required
                      />
                      <button type="button" className="auth-password-toggle" onClick={() => setShowPassword(value => !value)} aria-label={showPassword ? 'Hide password' : 'Show password'}>
                        {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                      </button>
                    </div>
                  </div>
                  <div className="input-group">
                    <label htmlFor="recovery-confirm-password">Confirm New Password</label>
                    <div className="auth-recovery-input-wrap">
                      <KeyRound size={17} aria-hidden="true" />
                      <input
                        id="recovery-confirm-password"
                        className="auth-input"
                        type={showConfirmPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        placeholder="Enter your new password again"
                        value={confirmPassword}
                        onChange={event => setConfirmPassword(event.target.value)}
                        minLength={8}
                        maxLength={256}
                        required
                      />
                      <button type="button" className="auth-password-toggle" onClick={() => setShowConfirmPassword(value => !value)} aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}>
                        {showConfirmPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                      </button>
                    </div>
                  </div>
                </>
              )}
              <button className="auth-btn-primary" type="submit" disabled={isLoading}>
                {isLoading ? 'Please wait...' : resetMode ? 'Reset Password' : 'Send Reset Link'}
                {!isLoading && <ArrowRight size={17} />}
              </button>
            </form>
          )}

          {complete && (
            <div className="auth-recovery-complete">
              <p>{notice}</p>
              <button type="button" className="auth-btn-primary" onClick={goToLogin}>
                Back to Sign In <ArrowRight size={17} />
              </button>
            </div>
          )}
          {!complete && (
            <button type="button" className="auth-back-link auth-recovery-signin" onClick={goToLogin}>
              Back to Sign In
            </button>
          )}
        </section>
        <p className="auth-secure-note"><CheckCircle2 size={14} /> Password reset links expire after 30 minutes.</p>
      </main>
    </div>
  )
}
