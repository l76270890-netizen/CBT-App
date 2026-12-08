import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { apiRequest, setSubscriptionBlockedListener } from '../api'
import { useAuth } from './AuthContext'
import {
  isSubscriptionBlockedError,
  parseSubscriptionStatus,
  tickSubscriptionStatus,
  type SubscriptionStatus,
} from '../subscription'
import { storeOfflineEntitlement } from '../offline/entitlement'
import { SUBSCRIPTIONS_ENABLED } from '../featureFlags'

const STATUS_PATH = '/api/students/me/subscription'
const POLL_INTERVAL_MS = 60 * 1000
const TICK_INTERVAL_MS = 1000

type SubscriptionContextValue = {
  status: SubscriptionStatus | null
  /** True once the backend has answered 403 for an authenticated request. */
  blocked: boolean
  /** True while the first status check is still in flight. */
  loading: boolean
  /** Set when the status check failed for a reason other than expiry (5xx, network). */
  error: string | null
  refresh: () => Promise<SubscriptionStatus | null>
  /** Called by the API layer whenever a request comes back 403. */
  reportBlocked: () => void
  /** Clears the block after a successful renewal/activation. */
  clearBlocked: () => void
  clearError: () => void
  isOwner: boolean
}

const SubscriptionContext = createContext<SubscriptionContextValue | null>(null)

export function SubscriptionProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth()
  const userId = user?.user_id
  const userIsOwner = !!(user?.is_owner || user?.owner_access || user?.role === 'owner')
  const [status, setStatus] = useState<SubscriptionStatus | null>(null)
  const [blocked, setBlocked] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lastSyncRef = useRef(0)
  const isOwner = userIsOwner || status?.plan === 'owner'

  const applyStatus = useCallback((next: SubscriptionStatus | null) => {
    lastSyncRef.current = Date.now()
    setError(null)
    setStatus(next)
    if (next) {
      // Persist a secured offline entitlement so offline access can be bounded
      // by the server's subscription expiry when the network is unavailable.
      storeOfflineEntitlement({ expiresAt: next.expiresAt, owner: next.plan === 'owner' })
    }
    if (userId) {
      try {
        if (next) localStorage.setItem(`examcore:subscription:${userId}`, JSON.stringify({ status: next, savedAt: Date.now() }))
      } catch {}
    }
    const ownerAccess = !!(next && next.plan === 'owner' && !next.expired)
    // A fresh, active status means the renewal went through. Owners are never blocked.
    // While subscriptions are hidden, nobody is ever blocked.
    setBlocked(SUBSCRIPTIONS_ENABLED && !ownerAccess ? (next ? next.expired : false) : false)
    return next
  }, [userId])

  const refresh = useCallback(async (): Promise<SubscriptionStatus | null> => {
    if (!userId) return null
    setLoading(true)
    try {
      const payload = await apiRequest<unknown>(STATUS_PATH)
      return applyStatus(parseSubscriptionStatus(payload))
    } catch (requestError) {
      if (SUBSCRIPTIONS_ENABLED && isSubscriptionBlockedError(requestError) && !userIsOwner) {
        setBlocked(true)
      } else if (!isSubscriptionBlockedError(requestError)) {
        // A 5xx or network failure is not an expiry: keep the last known status
        // and surface the problem instead of silently showing nothing.
        setError(requestError instanceof Error ? requestError.message : 'Could not check your subscription status.')
      }
      return null
    } finally {
      setLoading(false)
    }
  }, [userId, applyStatus, userIsOwner])

  const reportBlocked = useCallback(() => {
    if (SUBSCRIPTIONS_ENABLED && !userIsOwner) setBlocked(true)
  }, [userIsOwner])
  const clearError = useCallback(() => setError(null), [])
  const clearBlocked = useCallback(() => {
    setBlocked(false)
    setStatus(current => (current?.expired ? null : current))
  }, [])

// Any 403 from an authenticated request *may* indicate expired access, but not
  // every 403 is a subscription expiry (e.g. origin/CSRF checks, ownership checks).
  // Only block on explicit subscription-expiry signals from the backend/status. Owners are never blocked.
  useEffect(() => {
    if (!userId || isOwner || !SUBSCRIPTIONS_ENABLED) {
      setSubscriptionBlockedListener(null)
      if (isOwner) setBlocked(false)
      return
    }
    setSubscriptionBlockedListener((error) => {
      if (isSubscriptionBlockedError(error)) setBlocked(true)
    })
    return () => setSubscriptionBlockedListener(null)
  }, [userId, isOwner])

  // Reset whenever the signed-in user changes.
  useEffect(() => {
    if (!userId) return
    const timer = window.setTimeout(() => { void refresh() }, 0)
    return () => window.clearTimeout(timer)
  }, [userId, refresh])

  // Poll the status endpoint so the countdown stays anchored to the server.
  useEffect(() => {
    if (!userId) return
    const interval = window.setInterval(() => { void refresh() }, POLL_INTERVAL_MS)
    return () => window.clearInterval(interval)
  }, [userId, refresh])

  // Tick the countdown locally between polls.
  useEffect(() => {
    if (!userId || !status?.active || isOwner || !SUBSCRIPTIONS_ENABLED) return
    const interval = window.setInterval(() => {
      const now = Date.now()
      const elapsed = now - lastSyncRef.current
      lastSyncRef.current = now
      setStatus(current => {
        if (!current?.active) return current
        const next = tickSubscriptionStatus(current, elapsed)
        if (next.expired && SUBSCRIPTIONS_ENABLED) setBlocked(true)
        return next
      })
    }, TICK_INTERVAL_MS)
    return () => window.clearInterval(interval)
  }, [userId, status?.active, isOwner])

  return (
    <SubscriptionContext.Provider value={{ status, blocked, loading, error, refresh, reportBlocked, clearBlocked, clearError, isOwner }}>
      {children}
    </SubscriptionContext.Provider>
  )
}

export const useSubscription = () => {
  const ctx = useContext(SubscriptionContext)
  if (!ctx) throw new Error('useSubscription must be inside SubscriptionProvider')
  return ctx
}
