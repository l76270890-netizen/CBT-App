import { createContext, useContext, useEffect, useState } from 'react'
import { API_URL as API, SCHOOL_ID } from '../config'
import { apiRequest } from '../api';
import { runBackgroundSync } from '../offline/autosync';
import { syncPendingAttempts } from '../offline/sync';
import { DEV_USER, enterDevMode as armDevMode, exitDevMode as disarmDevMode, isDevUser } from '../devMode';

const AuthContext = createContext<any>(null)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<any>(() => {
    try {
      const saved = localStorage.getItem('cbt_user')
      return saved? JSON.parse(saved) : null
    } catch { return null }
  })
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!user || isDevUser(user)) return
    const heartbeat = () => {
      void apiRequest('/api/students/me/heartbeat', { method: 'POST', body: JSON.stringify({}) }).catch(() => {})
    }
    heartbeat()
    const interval = window.setInterval(heartbeat, 5 * 60 * 1000)
    return () => window.clearInterval(interval)
  }, [user?.user_id])

  // Keep authenticated exam and study resources current in the background:
  // CBT question bank + all Study Questions + exam catalogue. Also runs on
  // reconnect, foreground return, and Background Sync wake-ups (see
  // offline/autosync.ts, started from main.tsx).
  useEffect(() => {
    if (!user?.user_id || isDevUser(user)) return
    void runBackgroundSync({ force: true })
    void syncPendingAttempts()
  }, [user?.user_id])

  const login = async (email: string, password: string) => {
    setLoading(true)
    try {
      const data = await apiRequest<any>("/api/login", { method: "POST", body: JSON.stringify({ email, password }) })
      localStorage.setItem('cbt_user', JSON.stringify(data))
      setUser(data)
      void runBackgroundSync({ force: true })
      void syncPendingAttempts()
      return { success: true, data }
    } catch (err: any) {
      return { success: false, message: err instanceof TypeError ? 'Could not sign in.' : err.message }
    } finally {
      setLoading(false)
    }
  }

  const register = async (name: string, email: string, password: string) => {
    setLoading(true)
    try {
      const registration: Record<string, string> = { name, email, password }
      if (SCHOOL_ID) registration.schoolId = SCHOOL_ID
      const data = await apiRequest<any>("/api/register", { method: "POST", body: JSON.stringify(registration) })
      localStorage.setItem('cbt_user', JSON.stringify(data))
      setUser(data)
      return { success: true, data }
    } catch (err: any) {
      return { success: false, message: err.message }
    } finally {
      setLoading(false)
    }
  }

  const setUserData = (data: any) => {
    localStorage.setItem('cbt_user', JSON.stringify(data))
    setUser(data)
  }

  // Developer Mode: a localhost-only mock student session. No backend call is
  // made, no admin/owner privileges are granted, and it is compiled out of
  // production builds.
  const enterDevMode = () => {
    const devUser = armDevMode()
    localStorage.setItem('cbt_user', JSON.stringify(devUser))
    setUser(devUser)
    return { success: true, data: devUser }
  }

  const logout = () => {
    disarmDevMode()
    localStorage.removeItem('cbt_user')
    localStorage.removeItem('token')
    setUser(null)
  }

  const updateUser = async (newUsername: string) => {
    if (!user?.user_id) return
    try {
      await fetch(`${API}/api/update-user/${user.user_id}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: newUsername })
      })
      const updated = {...user, username: newUsername }
      localStorage.setItem('cbt_user', JSON.stringify(updated))
      setUser(updated)
    } catch {}
  }

  // FIXED: Update avatar - permanent + returns full URL correctly
  const updateAvatar = async (file: File) => {
    if (!user?.user_id) return { success: false, message: "Not logged in" }
    try {
      const form = new FormData()
      form.append('avatar', file)
      
      const res = await fetch(`${API}/api/user/upload-avatar/${user.user_id}`, {
        method: 'POST',
        credentials: 'include',
        body: form
      })

      // IMPORTANT: Check text first to avoid <!doctype error
      const text = await res.text()
      let data
      try {
        data = JSON.parse(text)
      } catch {
        console.error("Backend returned HTML:", text.slice(0,300))
        throw new Error("Backend error - the server returned HTML instead of JSON")
      }

      if(!res.ok || !data.success) throw new Error(data.message || 'Upload failed')

      // data.profile_image = "avatars/avatar_1_123.jpg"
      // data.url = "/uploads/avatars/avatar_1_123.jpg"
      const fullUrl = `${API}${data.url}` // Permanent full URL
      
      const updated = {...user, profile_image: data.profile_image }
      localStorage.setItem('cbt_user', JSON.stringify(updated))
      setUser(updated)

      return { success: true, url: fullUrl, profile_image: data.profile_image }
    } catch (err: any) {
      console.error(err)
      return { success: false, message: err.message }
    }
  }

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout, setUserData, updateUser, updateAvatar, enterDevMode, loginDirect: setUserData }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error("useAuth must be inside AuthProvider")
  return ctx
}
