import { useState, useEffect, useMemo, useRef } from 'react'
import { Home, FileText, BookOpen, History, User, LogOut, Bell, Menu, X, ChevronRight, Edit2, CheckCheck, Trash2, Search, Funnel, PanelLeftClose, PanelLeftOpen, ChartNoAxesColumnIncreasing, MoonStar, Mail, LockKeyhole, Sun, Trophy, AlertTriangle, Megaphone, Eye, EyeOff, CalendarCheck, Download, Share, Plus } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useTheme } from '../theme'
import './Navbar.css'
import { API_URL } from '../config'
import { apiRequest, asArray } from '../api'
import { isDevMode, isDevUser } from '../devMode'
import { canPromptInstall, isIOSDevice, promptAppInstall, shouldShowInstall, subscribeInstall } from '../pwaInstall'

type Notif = { id: string; title: string; message: string; time: string; read: boolean; type: 'success'|'info'|'warning'; page?: string }
type ProfileEdit = 'username' | 'email' | 'password' | null
type ProfileMessage = { type: 'success' | 'error'; text: string } | null

function notificationPreferenceKey(userId: string | number) {
  return `examcore:notifications:${userId}`
}

function readNotificationPreference(userId?: string | number) {
  if (!userId) return true
  try {
    return localStorage.getItem(notificationPreferenceKey(userId)) !== 'off'
  } catch {
    return true
  }
}

function safeSocialUrl(value?: string) {
  if (!value) return ''
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.toString() : ''
  } catch {
    return ''
  }
}

function SocialIcon({ type }: { type: 'instagram' | 'facebook' | 'youtube' | 'tiktok' | 'twitter' }) {
  if (type === 'instagram') {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" strokeWidth="2" /><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" strokeWidth="2" /><circle cx="17.5" cy="6.5" r="1.2" fill="currentColor" /></svg>
  }
  if (type === 'facebook') {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M13.5 21v-8h2.7l.4-3.1h-3.1v-2c0-.9.3-1.5 1.6-1.5h1.7V3.6c-.3 0-1.3-.1-2.5-.1-2.5 0-4.2 1.5-4.2 4.3v2.1H7.3V13h2.8v8z" /></svg>
  }
  if (type === 'youtube') {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2 31 31 0 0 0 0 12a31 31 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1A31 31 0 0 0 24 12a31 31 0 0 0-.5-5.8ZM9.6 15.6V8.4L15.8 12z" /></svg>
  }
  if (type === 'tiktok') {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19.6 7.1a6.8 6.8 0 0 1-4.2-1.5v9.2a6.3 6.3 0 1 1-5.5-6.2v3.4a2.9 2.9 0 1 0 2.1 2.8V2h3.4c.2 2 1.8 3.6 4.2 3.8z" /></svg>
  }
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18.9 2h3.2l-7 8 8.2 12h-6.4l-5-7.2L5.6 22H2.4l7.5-8.6L2 2h6.6l4.5 6.7zm-1.1 17.9h1.8L7.3 4H5.4z" /></svg>
}

export default function Navbar({ activePage, setActivePage, sidebarCollapsed, setSidebarCollapsed, searchQuery, setSearchQuery }: any) {
  const { user, logout, setUserData } = useAuth()
  const { theme, toggleTheme } = useTheme()
  const [menuOpen, setMenuOpen] = useState(false)
  const [showNotif, setShowNotif] = useState(false)
  const [showInstall, setShowInstall] = useState(() => shouldShowInstall())
  const [installHelpOpen, setInstallHelpOpen] = useState(false)

  useEffect(() => subscribeInstall(() => setShowInstall(shouldShowInstall())), [])

  const handleInstallClick = async () => {
    // Chrome/Edge/Android: trigger the native install dialog directly.
    // iOS Safari has no such API, so show the Add to Home Screen steps.
    if (canPromptInstall()) {
      setInstallHelpOpen(false)
      await promptAppInstall()
      return
    }
    setInstallHelpOpen((open) => !open)
  }
  const [notifications, setNotifications] = useState<Notif[]>([])
  const [notifsLoaded, setNotifsLoaded] = useState(false)
  const hadSavedNotifsRef = useRef(false)
  const [historyCount, setHistoryCount] = useState(0)
  const [notificationsEnabled, setNotificationsEnabled] = useState(() => readNotificationPreference(user?.user_id))
  const [settingsMessage, setSettingsMessage] = useState('')
  const [profileEdit, setProfileEdit] = useState<ProfileEdit>(null)
  const [profileMessage, setProfileMessage] = useState<ProfileMessage>(null)
  const [profileSaving, setProfileSaving] = useState(false)
  const [usernameInput, setUsernameInput] = useState(user?.username || '')
  const [emailInput, setEmailInput] = useState('')
  const [emailCurrentPassword, setEmailCurrentPassword] = useState('')
  const [emailVerificationCode, setEmailVerificationCode] = useState('')
  const [emailVerificationPending, setEmailVerificationPending] = useState(false)
  const [passwordCurrent, setPasswordCurrent] = useState('')
  const [passwordNew, setPasswordNew] = useState('')
  const [passwordConfirm, setPasswordConfirm] = useState('')

  useEffect(() => {
    if(!user?.user_id) return
    apiRequest<unknown>(`/api/history/${encodeURIComponent(user.user_id)}`).then(payload=> {
      const data = asArray<any>(payload);
      const onlyExams = data.filter((h:any)=>h.mode!=='study')
      setHistoryCount(onlyExams.length)
      if(!readNotificationPreference(user.user_id)) return
      // Deduplication key: one notification per distinct attempt id only.
      const seenKey = `examcore:notifSeen:${user.user_id}`
      let seen: string[] = []
      try { seen = JSON.parse(localStorage.getItem(seenKey) || '[]') } catch {}
      const fresh = onlyExams.filter((h:any) => h.id != null && !seen.includes(String(h.id)))
      if (!fresh.length) return
      const last = fresh[0]
      const autoNotif: Notif = {
        id: `result-${last.id}`,
        title: last.status==='Passed'? 'You Passed!' : 'Exam Finished',
        message: `Score: ${last.score}/${last.total} • ${last.title}`,
        time: last.completedAt || last.completed_at || new Date().toISOString(),
        read: false,
        type: last.status==='Passed'? 'success' : 'warning',
        page: 'practiceHistory'
      }
      setNotifications(prev => prev.find(n => n.id === autoNotif.id) ? prev : [autoNotif, ...prev].slice(0, 20))
      localStorage.setItem(seenKey, JSON.stringify([...seen, ...fresh.map((h:any) => String(h.id))].slice(-200)))
    }).catch(()=>{})
  }, [user?.user_id, notificationsEnabled])

  useEffect(() => {
    setNotificationsEnabled(readNotificationPreference(user?.user_id))
    setSettingsMessage('')
    setUsernameInput(user?.username || '')
    setProfileEdit(null)
    setProfileMessage(null)
  }, [user?.user_id, user?.username])

  useEffect(() => {
    if (!user?.user_id) return
    const key = notificationPreferenceKey(user.user_id)
    const handlePreferenceChange = (event: StorageEvent) => {
      if (event.key === key) setNotificationsEnabled(event.newValue !== 'off')
    }
    window.addEventListener('storage', handlePreferenceChange)
    return () => window.removeEventListener('storage', handlePreferenceChange)
  }, [user?.user_id])

  // Monthly digest: one notification at the start of each new month.
  useEffect(() => {
    if(!user?.user_id || !notificationsEnabled || !notifsLoaded) return
    const monthKey = `examcore:notifMonth:${user.user_id}`
    const thisMonth = new Date().toISOString().slice(0, 7) // YYYY-MM
    let lastSeen = ''
    try { lastSeen = localStorage.getItem(monthKey) || '' } catch {}
    if (lastSeen === thisMonth) return
    const total = historyCount
    if (total > 0) {
      const digest: Notif = {
        id: `monthly-${thisMonth}`,
        title: 'Monthly update',
        message: `You have taken ${total} exam${total === 1 ? '' : 's'} so far. New question updates are available this month.`,
        time: new Date().toISOString(),
        read: false,
        type: 'info',
        page: 'practiceHistory',
      }
      setNotifications(prev => prev.find(n => n.id === digest.id) ? prev : [digest, ...prev].slice(0, 20))
    }
    try { localStorage.setItem(monthKey, thisMonth) } catch {}
  }, [user?.user_id, notificationsEnabled, notifsLoaded, historyCount])

  useEffect(() => {
    if(!user?.user_id) return
    setNotifsLoaded(false)
    const saved = localStorage.getItem(`notifs_${user.user_id}`)
    hadSavedNotifsRef.current = saved !== null
    if(saved){
      try{
        const parsed = JSON.parse(saved)
        setNotifications(Array.isArray(parsed) ? parsed : [])
      }catch{ setNotifications([]) }
    } else {
      const welcome: Notif[] = [{
        id: 'welcome',
        title: 'Welcome to EXAMCORE',
        message: 'Start your first exam to see results here. Study mode will not notify.',
        time: new Date().toISOString(),
        read: false,
        type: 'info'
      }]
      setNotifications(welcome)
    }
    setNotifsLoaded(true)
  }, [user?.user_id])

  useEffect(() => {
    if(!user?.user_id || !notifsLoaded) return
    localStorage.setItem(`notifs_${user.user_id}`, JSON.stringify(notifications))
  }, [notifications, user?.user_id, notifsLoaded])

  useEffect(() => {
    const handleNewResult = () => {
      if (!notificationsEnabled || !readNotificationPreference(user?.user_id)) return
      const lastResult = localStorage.getItem('lastTestResult')
      if(!lastResult) return
      try{
        const res = JSON.parse(lastResult)
        if(res.mode==='study') return
        const newNotif: Notif = {
          id: res.id.toString(),
          title: res.status==='Passed'? `Passed ${res.subject}` : `Exam Finished`,
          message: `Score: ${res.score}/${res.total} • ${res.duration} • ${res.status}`,
          time: new Date().toISOString(),
          read: false,
          type: res.status==='Passed'? 'success' : 'warning',
          page: 'practiceHistory'
        }
        setNotifications(prev=>{
          if(prev.find(n=>n.id===newNotif.id)) return prev
          return [newNotif,...prev].slice(0,20)
        })
      }catch{}
    }
    window.addEventListener('storage', handleNewResult)
    return () => window.removeEventListener('storage', handleNewResult)
  }, [notificationsEnabled, user?.user_id])

  const navItems = [
    { id: 'home', label: 'Home', icon: Home, mobileLabel: 'Home' },
    { id: 'exams', label: 'Exams', icon: FileText, mobileLabel: 'Exams' },
    { id: 'classroom', label: 'Study', icon: BookOpen, mobileLabel: 'Study' },
    { id: 'practiceHistory', label: 'History', icon: History, mobileLabel: 'History' },
    { id: 'account', label: 'Account', icon: User, mobileLabel: 'Account' },
  ]
  const sidebarItems = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'classroom', label: 'Study', icon: BookOpen },
    { id: 'practiceHistory', label: 'Result Analysis', icon: ChartNoAxesColumnIncreasing },
    { id: 'dailyChallenge', label: 'Daily Challenge', icon: CalendarCheck },
  ]
  const extraItems = [
    { id: 'logout', label: 'Log out', icon: LogOut, danger: true },
  ]

  // === FIXED PERMANENT AVATAR URL ===
  const avatarUrl = useMemo(() => {
    const img = user?.profile_image
    if (!img) return `https://ui-avatars.com/api/?name=${encodeURIComponent(user?.username || user?.email || 'User')}&background=1d4be3&color=fff&bold=true`
    if (img.startsWith('http')) return img
    if (img.startsWith('/uploads')) return `${API_URL}${img}`
    if (img.startsWith('avatars/') || img.startsWith('questions/')) return `${API_URL}/uploads/${img}`
    return `${API_URL}/uploads/avatars/${img}`
  }, [user?.profile_image, user?.username, user?.email])

  const unreadCount = useMemo(
    () => notificationsEnabled ? notifications.filter(n => !n.read).length : 0,
    [notifications, notificationsEnabled],
  )

  const setNotificationPreference = (enabled: boolean) => {
    setSettingsMessage('')
    if (user?.user_id) {
      try {
        localStorage.setItem(notificationPreferenceKey(user.user_id), enabled ? 'on' : 'off')
      } catch {
        setSettingsMessage('Could not save your notification preference on this device.')
        return
      }
    }
    setNotificationsEnabled(enabled)
  }

  const openProfileEditor = (edit: Exclude<ProfileEdit, null>) => {
    setProfileEdit(current => current === edit ? null : edit)
    setProfileMessage(null)
    if (edit === 'username') setUsernameInput(user?.username || '')
    if (edit === 'email') {
      setEmailInput('')
      setEmailCurrentPassword('')
      setEmailVerificationCode('')
      setEmailVerificationPending(false)
    }
    if (edit === 'password') {
      setPasswordCurrent('')
      setPasswordNew('')
      setPasswordConfirm('')
    }
  }

  const saveUsername = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!user?.user_id || profileSaving) return
    const username = usernameInput.trim()
    if (!username || username.length > 80) {
      setProfileMessage({ type: 'error', text: 'Username must be between 1 and 80 characters.' })
      return
    }
    setProfileSaving(true)
    setProfileMessage(null)
    try {
      let updatedUsername = username
      if (!isDevUser(user)) {
        const response = await apiRequest<{ success: boolean; username: string }>(`/api/update-user/${encodeURIComponent(user.user_id)}`, {
          method: 'PUT',
          body: JSON.stringify({ username }),
        })
        if (!response?.success || !response.username) throw new Error('The server did not confirm the username update.')
        updatedUsername = response.username
      }
      setUserData({ ...user, username: updatedUsername })
      setUsernameInput(updatedUsername)
      setProfileMessage({ type: 'success', text: 'Username updated.' })
    } catch (error) {
      setProfileMessage({ type: 'error', text: error instanceof Error ? error.message : 'Could not update your username.' })
    } finally {
      setProfileSaving(false)
    }
  }

  const requestEmailVerification = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (profileSaving) return
    if (isDevUser(user)) {
      setProfileMessage({ type: 'error', text: 'Email changes are unavailable in Developer Mode.' })
      return
    }
    setProfileSaving(true)
    setProfileMessage(null)
    try {
      const response = await apiRequest<{ success: boolean; message: string }>('/api/user/email-change/request', {
        method: 'POST',
        body: JSON.stringify({ email: emailInput.trim(), currentPassword: emailCurrentPassword }),
      })
      if (!response?.success) throw new Error('The server did not confirm the verification request.')
      setEmailVerificationPending(true)
      setProfileMessage({ type: 'success', text: response.message || 'Check your new email for a verification code.' })
    } catch (error) {
      setProfileMessage({ type: 'error', text: error instanceof Error ? error.message : 'Could not send an email verification code.' })
    } finally {
      setProfileSaving(false)
    }
  }

  const confirmEmailVerification = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (profileSaving) return
    setProfileSaving(true)
    setProfileMessage(null)
    try {
      const response = await apiRequest<{ success: boolean; email: string }>('/api/user/email-change/confirm', {
        method: 'POST',
        body: JSON.stringify({ code: emailVerificationCode.trim() }),
      })
      if (!response?.success || !response.email) throw new Error('The server did not confirm the email update.')
      setUserData({ ...user, email: response.email })
      setEmailInput('')
      setEmailCurrentPassword('')
      setEmailVerificationCode('')
      setEmailVerificationPending(false)
      setProfileMessage({ type: 'success', text: 'Email address updated and verified.' })
    } catch (error) {
      setProfileMessage({ type: 'error', text: error instanceof Error ? error.message : 'Could not verify the new email address.' })
    } finally {
      setProfileSaving(false)
    }
  }

  const savePassword = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (profileSaving) return
    if (passwordNew.length < 8) {
      setProfileMessage({ type: 'error', text: 'New password must be at least 8 characters.' })
      return
    }
    if (passwordNew !== passwordConfirm) {
      setProfileMessage({ type: 'error', text: 'The new passwords do not match.' })
      return
    }
    if (isDevUser(user)) {
      setProfileMessage({ type: 'error', text: 'Password changes are unavailable in Developer Mode.' })
      return
    }
    setProfileSaving(true)
    setProfileMessage(null)
    try {
      const response = await apiRequest<{ success: boolean; message: string }>('/api/user/password', {
        method: 'PUT',
        body: JSON.stringify({ currentPassword: passwordCurrent, newPassword: passwordNew }),
      })
      if (!response?.success) throw new Error('The server did not confirm the password update.')
      setPasswordCurrent('')
      setPasswordNew('')
      setPasswordConfirm('')
      setProfileMessage({ type: 'success', text: response.message || 'Password updated.' })
    } catch (error) {
      setProfileMessage({ type: 'error', text: error instanceof Error ? error.message : 'Could not update your password.' })
    } finally {
      setProfileSaving(false)
    }
  }

  const socialLinks = [
    { label: 'Instagram', type: 'instagram' as const, href: safeSocialUrl(import.meta.env.VITE_SOCIAL_INSTAGRAM_URL) },
    { label: 'Facebook', type: 'facebook' as const, href: safeSocialUrl(import.meta.env.VITE_SOCIAL_FACEBOOK_URL) },
    { label: 'YouTube', type: 'youtube' as const, href: safeSocialUrl(import.meta.env.VITE_SOCIAL_YOUTUBE_URL) },
    { label: 'TikTok', type: 'tiktok' as const, href: safeSocialUrl(import.meta.env.VITE_SOCIAL_TIKTOK_URL) },
    { label: 'X', type: 'twitter' as const, href: safeSocialUrl(import.meta.env.VITE_SOCIAL_X_URL) },
  ]

  const handleNavClick = async (id: string) => {
    if (id === 'logout') {
      if (confirm("Logout?")) { logout(); setActivePage('landing') }
      return
    }
    setActivePage(id); setMenuOpen(false); setShowNotif(false)
  }

  const markAllRead = () => setNotifications(prev=> prev.map(n=>({...n, read:true})))
  const clearNotifs = () => setNotifications([])
  const markOneRead = (id:string) => setNotifications(prev=> prev.map(n=> (n.id===id ? {...n, read:true} : n)))
  const openNotification = (n: Notif) => {
    markOneRead(n.id)
    if (n.page) handleNavClick(n.page)
  }

  return (
    <>
      <header className={`navbar${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
        <div className="navbar-container">
          <button className="hamburger" onClick={() => setMenuOpen(true)}><Menu size={20} /></button>
          <img className="home-logo-box" src="/icons/examcore-192.png" alt="ExamCore" /><span className='span'>EXAMCORE</span>
          <nav className="nav-links">
            {navItems.map(item => { const Icon = item.icon; return <button key={item.id} className={`nav-link ${activePage === item.id? 'active' : ''}`} onClick={() => handleNavClick(item.id)}><Icon size={18} /> {item.label}</button> })}
          </nav>
          {activePage === 'home' && (
            <div className="desktop-search">
              <div className="desktop-search-wrapper">
                <Search size={18} className="desktop-search-icon" />
                <input
                  type="search"
                  aria-label="Search exams"
                  placeholder="Search JAMB, WAEC, NECO..."
                  value={searchQuery}
                  onChange={event => setSearchQuery(event.target.value)}
                />
                {searchQuery ? (
                  <button type="button" aria-label="Clear search" onClick={() => setSearchQuery('')}>
                    <X size={16} />
                  </button>
                ) : <Funnel size={16} className="desktop-search-filter" />}
              </div>
            </div>
          )}
          <div className="navbar-right">
            {isDevMode() && <span className="dev-mode-chip" title="Local development session — not a real account">DEV MODE</span>}
            {user && (
              <div className="navbar-user">
                <img src={avatarUrl} alt="avatar" />
                <div className="navbar-user-info">
                  <span className="navbar-user-name">{user.username}</span>
                  <span className="navbar-user-email">{user.email}</span>
                </div>
              </div>
            )}
            {showInstall && (
              <div style={{position:'relative'}}>
                <button className="bell-btn" onClick={() => void handleInstallClick()} aria-label="Install ExamCore app" title="Install app"><Download size={20} /></button>
                {installHelpOpen && (
                  <div className="install-help-popover" role="dialog" aria-label="Install ExamCore">
                    <h4>Install ExamCore</h4>
                    <p>Add ExamCore to your home screen to open it like a real app — it even works offline.</p>
                    {isIOSDevice() ? (
                      <ol>
                        <li><Share size={14} /> Tap the Share button in Safari</li>
                        <li><Plus size={14} /> Choose “Add to Home Screen”</li>
                        <li>Tap “Add” — done!</li>
                      </ol>
                    ) : (
                      <ol>
                        <li>Open your browser menu</li>
                        <li>Choose “Install app” or “Add to Home screen”</li>
                        <li>Tap “Install” — done!</li>
                      </ol>
                    )}
                    <button type="button" className="install-help-close" onClick={() => setInstallHelpOpen(false)}>Got it</button>
                  </div>
                )}
              </div>
            )}
            <div style={{position:'relative'}}>
              <button className="bell-btn" onClick={() => setShowNotif(!showNotif)}><Bell size={20} />{unreadCount>0 && <span className="bell-dot">{unreadCount>9? '9+': unreadCount}</span>}</button>
              {showNotif && (
                <div className="notif-dropdown">
                  <div className="notif-dropdown-header">
                    <h4>Notifications ({notifications.length})</h4>
                    <div className="notif-dropdown-actions">
                      <button onClick={markAllRead} className="notif-action-btn" type="button"><CheckCheck size={14}/> Mark all read</button>
                      <button onClick={clearNotifs} className="notif-action-btn danger" type="button"><Trash2 size={14}/> Clear</button>
                    </div>
                  </div>
                  <div className="notif-dropdown-list">
                    {notifications.length===0? (
                      <div className="notif-empty-state">
                        <Bell size={24} />
                        <p>No notifications yet</p>
                        <small>Exam results will appear here. Study mode is hidden.</small>
                      </div>
                    ) : notifications.map(n=>(
                      <div key={n.id} onClick={()=>openNotification(n)} className={`notif-row${n.read ? '' : ' unread'}`}>
                        <div className={`notif-row-icon ${n.type}`}>
                          {n.type==='success'? <Trophy size={16} /> : n.type==='warning'? <AlertTriangle size={16} /> : <Megaphone size={16} />}
                        </div>
                        <div className="notif-row-body">
                          <div className="notif-title">{n.title}</div>
                          <div className="notif-msg-text">
                            {n.message}
                            {n.type==='warning' && <span className="notif-failed-pill">{n.title.includes('Passed') ? 'Passed' : 'Failed'}</span>}
                          </div>
                          <div className="notif-time-text">{new Date(n.time).toLocaleString()}</div>
                        </div>
                        {!n.read && <span className="notif-unread-dot" aria-hidden="true" />}
                      </div>
                    ))}
                  </div>
              </div>
              )}
            </div>
          </div>
        </div>
      </header>
      {showNotif && <div style={{position:'fixed', inset:0, zIndex:40}} onClick={()=>setShowNotif(false)}></div>}
      {installHelpOpen && <div style={{position:'fixed', inset:0, zIndex:40}} onClick={()=>setInstallHelpOpen(false)}></div>}
      <div className={`sidebar-overlay ${menuOpen? 'show' : ''}`} onClick={() => setMenuOpen(false)}></div>
      <aside className={`sidebar ${menuOpen? 'open' : ''}${sidebarCollapsed ? ' collapsed' : ''}`}>
        <div className="sidebar-header">
          <div className="profile-section">
            <img className="home-logo-box" src="/icons/examcore-192.png" alt="ExamCore" /><span className='span'>EXAMCORE</span>
          </div>
          <button className="close-btn" onClick={() => setMenuOpen(false)}><X size={20} /></button>
          <button
            className="sidebar-collapse-btn"
            type="button"
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={() => setSidebarCollapsed((collapsed: boolean) => !collapsed)}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
        </div>
        <nav className="sidebar-links">
          {sidebarItems.map(item => { const Icon = item.icon; return <button key={item.id} aria-label={sidebarCollapsed ? item.label : undefined} title={sidebarCollapsed ? item.label : undefined} className={`sidebar-link ${activePage === item.id? 'active' : ''}`} onClick={() => handleNavClick(item.id)}><span className="sidebar-icon"><Icon size={18} /></span><span className="sidebar-link-label">{item.label}</span><ChevronRight size={16} className="chevron" /></button> })}
          <div className="sidebar-divider"></div>
          <section className="sidebar-settings" aria-label="Quick settings">
            <h4 className="sidebar-section-title">Quick Settings</h4>
            <button
              type="button"
              role="switch"
              aria-checked={theme === 'light'}
              aria-label="Light Mode"
              className="sidebar-setting-row"
              onClick={toggleTheme}
            >
              <span className="sidebar-setting-icon">{theme === 'light' ? <Sun size={17} /> : <MoonStar size={17} />}</span>
              <span className="sidebar-setting-copy"><strong>Light Mode</strong><small>{theme === 'light' ? 'ON' : 'OFF'}</small></span>
              <span className={`settings-switch${theme === 'light' ? ' on' : ''}`} aria-hidden="true"><span /></span>
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={notificationsEnabled}
              aria-label="Notifications"
              className="sidebar-setting-row"
              onClick={() => setNotificationPreference(!notificationsEnabled)}
            >
              <span className="sidebar-setting-icon"><Bell size={17} /></span>
              <span className="sidebar-setting-copy"><strong>Notifications</strong><small>{notificationsEnabled ? 'ON' : 'OFF'}</small></span>
              <span className={`settings-switch${notificationsEnabled ? ' on' : ''}`} aria-hidden="true"><span /></span>
            </button>
            {settingsMessage && <p className="settings-message" role="status">{settingsMessage}</p>}
          </section>
          <div className="sidebar-divider"></div>
          <section className="profile-settings" aria-label="Profile settings">
            <h4 className="sidebar-section-title">Profile Settings</h4>
            <button type="button" className={`profile-setting-link${profileEdit === 'username' ? ' selected' : ''}`} onClick={() => openProfileEditor('username')}><User size={15} /> Change Username</button>
            <button type="button" className={`profile-setting-link${profileEdit === 'email' ? ' selected' : ''}`} onClick={() => openProfileEditor('email')}><Mail size={15} /> Change Email</button>
            <button type="button" className={`profile-setting-link${profileEdit === 'password' ? ' selected' : ''}`} onClick={() => openProfileEditor('password')}><LockKeyhole size={15} /> Change Password</button>
            {profileEdit && (
              <div className="profile-edit-panel">
                {profileEdit === 'username' && (
                  <form onSubmit={saveUsername}>
                    <label htmlFor="menu-username">Username</label>
                    <input id="menu-username" value={usernameInput} onChange={event => setUsernameInput(event.target.value)} maxLength={80} required />
                    <button className="profile-edit-submit" type="submit" disabled={profileSaving}>{profileSaving ? 'Saving…' : 'Save Username'}</button>
                  </form>
                )}
                {profileEdit === 'email' && (
                  emailVerificationPending ? (
                    <form onSubmit={confirmEmailVerification}>
                      <p className="profile-edit-hint">Enter the verification code sent to {emailInput}.</p>
                      <label htmlFor="menu-email-code">Verification code</label>
                      <input id="menu-email-code" inputMode="numeric" autoComplete="one-time-code" value={emailVerificationCode} onChange={event => setEmailVerificationCode(event.target.value)} required />
                      <button className="profile-edit-submit" type="submit" disabled={profileSaving}>{profileSaving ? 'Verifying…' : 'Verify Email'}</button>
                    </form>
                  ) : (
                    <form onSubmit={requestEmailVerification}>
                      <label htmlFor="menu-email">New email</label>
                      <input id="menu-email" type="email" autoComplete="email" value={emailInput} onChange={event => setEmailInput(event.target.value)} required />
                      <label htmlFor="menu-email-password">Current password</label>
                      <input id="menu-email-password" type="password" autoComplete="current-password" value={emailCurrentPassword} onChange={event => setEmailCurrentPassword(event.target.value)} required />
                      <button className="profile-edit-submit" type="submit" disabled={profileSaving || isDevUser(user)}>{profileSaving ? 'Sending…' : 'Send Verification Code'}</button>
                    </form>
                  )
                )}
                {profileEdit === 'password' && (
                  <form onSubmit={savePassword}>
                    <label htmlFor="menu-current-password">Current password</label>
                    <input id="menu-current-password" type="password" autoComplete="current-password" value={passwordCurrent} onChange={event => setPasswordCurrent(event.target.value)} required />
                    <label htmlFor="menu-new-password">New password</label>
                    <input id="menu-new-password" type="password" autoComplete="new-password" value={passwordNew} onChange={event => setPasswordNew(event.target.value)} minLength={8} required />
                    <label htmlFor="menu-confirm-password">Confirm new password</label>
                    <input id="menu-confirm-password" type="password" autoComplete="new-password" value={passwordConfirm} onChange={event => setPasswordConfirm(event.target.value)} minLength={8} required />
                    <button className="profile-edit-submit" type="submit" disabled={profileSaving || isDevUser(user)}>{profileSaving ? 'Saving…' : 'Change Password'}</button>
                  </form>
                )}
                {isDevUser(user) && profileEdit !== 'username' && <p className="profile-edit-hint">Unavailable in Developer Mode.</p>}
                {profileMessage && <p className={`profile-edit-message ${profileMessage.type}`} role="status">{profileMessage.text}</p>}
              </div>
            )}
          </section>
          {socialLinks.some(link => link.href) && (
            <>
              <div className="sidebar-divider"></div>
              <section className="sidebar-socials" aria-label="Official ExamCore social media">
                <h4 className="sidebar-section-title">Follow ExamCore</h4>
                <div className="sidebar-social-links">
                  {socialLinks.filter(link => link.href).map(link => (
                    <a key={link.label} href={link.href} target="_blank" rel="noopener noreferrer" aria-label={link.label} title={link.label}>
                      <SocialIcon type={link.type} />
                    </a>
                  ))}
                </div>
              </section>
            </>
          )}
          <div className="sidebar-divider"></div>
          {extraItems.map(item => { const Icon = item.icon; return <button key={item.id} aria-label={sidebarCollapsed ? item.label : undefined} title={sidebarCollapsed ? item.label : undefined} className={`sidebar-link ${item.danger? 'danger' : 'muted'}`} onClick={() => handleNavClick(item.id)}><span className="sidebar-icon"><Icon size={18} /></span><span className="sidebar-link-label">{item.label}</span></button> })}
        </nav>
        <div className="sidebar-footer">{`EXAMCORE v1.0 • ${user?.email} • ${historyCount} Tests 🇳🇬`}</div>
      </aside>
    </>
  )
}
