import { useEffect, useState } from 'react'
import { WifiOff } from 'lucide-react'

import Home from './pages/Home'
import Exams from './pages/Exams'
import Subjects from './pages/Subjects'
import TestConfig from './pages/TestConfig'
import Test from './pages/TestPage'
import Navbar from './components/Navbar'
import Study from './pages/Study'
import Account from './pages/Account'
import Result from './pages/Result'
import PracticeHistory from './pages/PracticeHistory'
import Review from './pages/Review'
import AdminDashboard from './pages/AdminDashboard'
import GeneralKnowledge from './pages/GeneralKnowledge'
import LandingMobile from './pages/LandingMobile'
import Login from './pages/Login'
import Register from './pages/Register'
import Payment from './pages/Payment'
import type { CheckoutDetails } from './pages/Register'
import Activation from './pages/Activation'
import PaymentReceived from './pages/PaymentReceived'
import Renew from './pages/Renew'
import SubscriptionExpired from './pages/SubscriptionExpired'
import SubscriptionBanner from './components/SubscriptionBanner'
import SyncStatus from './components/SyncStatus'
import type { TestConfigType } from './types'
import { SUBSCRIPTIONS_ENABLED } from './featureFlags'
import { AuthProvider } from './context/AuthContext'
import { SubscriptionProvider, useSubscription } from './context/SubscriptionContext'
import { ThemeProvider } from './theme'
import './App.css'

const APP_PAGES = new Set([
  'landing', 'login', 'register', 'payment', 'paymentReceived', 'activation', 'renew',
  'subscriptionExpired', 'home', 'exams', 'subjects', 'testConfig', 'test', 'result',
  'review', 'classroom', 'account', 'practiceHistory', 'generalKnowledge', 'admin',
])

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <SubscriptionProvider>
          <AppShell />
        </SubscriptionProvider>
      </AuthProvider>
    </ThemeProvider>
  )
}

function AppShell() {
  const isAdminApp = import.meta.env.VITE_APP_MODE === 'admin'
  const [initialAppState] = useState(() => {
    if (isAdminApp) return { page: 'admin', selectedExam: null, testConfig: null }
    try {
      const saved = JSON.parse(localStorage.getItem('examcore:app-state') || 'null')
      if (saved && APP_PAGES.has(saved.page)) return saved
    } catch {}
    return {
      page: window.location.pathname.replace(/\/+$/, '') === '/payment-received' ? 'paymentReceived' : 'landing',
      selectedExam: null,
      testConfig: null,
    }
  })
  const [page, setPage] = useState<string>(initialAppState.page)
  const [checkingAuth, setCheckingAuth] = useState(true)
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' ? true : navigator.onLine)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [homeSearchQuery, setHomeSearchQuery] = useState('')
  const [checkoutDetails, setCheckoutDetails] = useState<CheckoutDetails | null>(null)
  const [selectedExam, setSelectedExam] = useState<any>(initialAppState.selectedExam)
  const [testConfig, setTestConfig] = useState<TestConfigType>(initialAppState.testConfig || {
    examType: 'JAMB',
    examId: '',
    examTitle: '',
    subjects: [],
    totalQuestions: 0,
    year: '2024',
    duration: 120,
    mode: 'exam',
    difficulty: 'General',
    showAnswers: false,
    topic: 'All Topics'
  })

  useEffect(() => {
    if (window.history.state?.examcorePage !== page) {
      window.history.replaceState({ ...window.history.state, examcorePage: page }, '')
    }
    const handlePopState = (event: PopStateEvent) => {
      const previousPage = event.state?.examcorePage
      if (typeof previousPage === 'string') setPage(previousPage)
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [page])

  useEffect(() => {
    try {
      localStorage.setItem('examcore:app-state', JSON.stringify({ page, selectedExam, testConfig }))
    } catch (error) {
      console.warn('Could not save app navigation state', error)
    }
  }, [page, selectedExam, testConfig])

  // CHECK LOGIN FROM localStorage
  useEffect(() => {
    if (isAdminApp) {
      setCheckingAuth(false)
      return
    }
    const saved = localStorage.getItem('cbt_user')
    if (saved) {
      // if user exists and on landing/login/register, go home
      if (['landing', 'login', 'register'].includes(initialAppState.page)) {
        setPage('home')
      }
    } else {
      // no user - if on protected page, force to landing
      if (!['landing', 'login', 'register', 'activation', 'paymentReceived'].includes(initialAppState.page)) {
        setPage('landing')
      }
    }
    setCheckingAuth(false)
  }, [isAdminApp, initialAppState])

  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])

  const { blocked, clearBlocked } = useSubscription()

  // A successful renewal/activation restores access without a reload.
  useEffect(() => {
    if (!isAdminApp && page === 'home') clearBlocked()
  }, [page, clearBlocked, isAdminApp])

  const navigateTo = (p: string) => {
    const destination = p === 'study' ? 'classroom' : p
    if (isAdminApp && (p === 'home' || p === 'landing')) {
      setPage('admin')
      return
    }
    if (destination !== page) window.history.pushState({ examcorePage: destination }, '')
    setPage(destination)
  }

  const hideNavbarPages = ['landing', 'login', 'register', 'payment', 'paymentReceived', 'activation', 'renew', 'subscriptionExpired', 'subjects', 'testConfig', 'test', 'result', 'review', 'admin', 'generalKnowledge']
  const AdminAny = AdminDashboard as any

// The backend answers 403 once the subscription lapses. Until it is renewed,
  // every signed-in page is replaced by the blocked screen.
  // While the subscription system is hidden (SUBSCRIPTIONS_ENABLED = false) no
  // student is ever blocked, regardless of subscription state.
  const isPublicPage = ['landing', 'login', 'register', 'payment', 'paymentReceived', 'activation'].includes(page)
  const showBlocked = SUBSCRIPTIONS_ENABLED && !isAdminApp && blocked && !isPublicPage && page !== 'renew' && page !== 'subscriptionExpired'
  const effectivePage = showBlocked ? 'subscriptionExpired' : page
  const showNavbar = !isAdminApp && !hideNavbarPages.includes(effectivePage)

  if (checkingAuth) {
    return (
      <div style={{ minHeight: '100vh', background: 'var(--bg-main)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-main)' }}>
        <div style={{ textAlign: 'center' }}>
          <img src="/icons/examcore-192.png" alt="ExamCore" style={{ width: 40, height: 40, objectFit: 'contain', margin: '0 auto 12px' }} />
          Loading...
        </div>
      </div>
    )
  }

  return (
    <div className={`app-shell${showNavbar ? ' app-shell-workspace' : ''}`} style={{ background: 'var(--bg-main)', minHeight: '100vh' }}>
      {showNavbar && (
        <Navbar
          activePage={page}
          setActivePage={navigateTo}
          sidebarCollapsed={sidebarCollapsed}
          setSidebarCollapsed={setSidebarCollapsed}
          searchQuery={homeSearchQuery}
          setSearchQuery={setHomeSearchQuery}
        />
      )}

      <main className={`app-main${showNavbar ? ' app-main-sidebar' : ''}${page === 'testConfig' ? ' app-main-setup' : ''}${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
        {showNavbar && SUBSCRIPTIONS_ENABLED && <SubscriptionBanner onRenew={() => navigateTo('renew')} />}
        {!isAdminApp && <SyncStatus />}
        {SUBSCRIPTIONS_ENABLED && effectivePage === 'subscriptionExpired' && <SubscriptionExpired setActivePage={navigateTo} />}
        {SUBSCRIPTIONS_ENABLED && effectivePage === 'renew' && <Renew setActivePage={navigateTo} />}
        {!showBlocked && (
          <>
            {page === 'landing' && <LandingMobile setActivePage={navigateTo} />}
          {page === 'login' && <Login setActivePage={navigateTo} />}
          {['register', 'payment'].includes(page) && (
            <Register
              setActivePage={navigateTo}
              onContinueToPayment={details => { setCheckoutDetails(details); navigateTo('payment') }}
              hidden={page === 'payment'}
            />
          )}
          {page === 'payment' && checkoutDetails && <Payment details={checkoutDetails} setActivePage={navigateTo} />}
          {page === 'activation' && <Activation setActivePage={navigateTo} />}
          {page === 'paymentReceived' && <PaymentReceived setActivePage={navigateTo} />}

          {page === 'home' && <Home setActivePage={navigateTo} setSelectedExam={setSelectedExam} setTestConfig={setTestConfig} searchQuery={homeSearchQuery} setSearchQuery={setHomeSearchQuery} />}
          {page === 'exams' && <Exams setActivePage={navigateTo} setSelectedExam={setSelectedExam} setTestConfig={setTestConfig} />}
          {(page === 'subjects' || page === 'testConfig') && <Subjects setActivePage={navigateTo} setTestConfig={setTestConfig} selectedExam={selectedExam} selectedExamId={testConfig.examId || testConfig.customExamId} configuredSubjects={testConfig.subjects} testConfig={testConfig} />}
          {page === 'testConfig' && <TestConfig setActivePage={navigateTo} testConfig={testConfig} setTestConfig={setTestConfig} selectedExam={selectedExam} />}
          {page === 'test' && <Test setActivePage={navigateTo} testConfig={testConfig} />}
          {page === 'result' && <Result setActivePage={navigateTo} setTestConfig={setTestConfig} />}
          {page === 'review' && <Review setActivePage={navigateTo} />}
          {page === 'classroom' && <Study setActivePage={navigateTo} selectedExam={selectedExam} setTestConfig={setTestConfig} />}
          {page === 'account' && <Account setActivePage={navigateTo} />}
          {page === 'practiceHistory' && <PracticeHistory setActivePage={navigateTo} />}
          {page === 'generalKnowledge' && <GeneralKnowledge setActivePage={navigateTo} setTestConfig={setTestConfig} examId={testConfig.examId || testConfig.customExamId} />}
            {page === 'admin' && (online ? <AdminAny setActivePage={navigateTo} /> : (
              <div style={{ minHeight: '70vh', display: 'grid', placeItems: 'center', padding: 24, textAlign: 'center' }}>
                <div style={{ maxWidth: 440, padding: 28, borderRadius: 16, border: '1px solid var(--border, #2a3242)', background: 'var(--bg-raised, #111827)' }}>
                  <WifiOff size={34} style={{ margin: '0 auto 12px', color: 'var(--danger, #ef4444)' }} />
                  <h2 style={{ margin: '0 0 8px' }}>Internet connection required</h2>
                  <p style={{ margin: 0, color: 'var(--text-secondary, #9ca3af)' }}>Please reconnect to access the Admin Dashboard.</p>
                </div>
              </div>
            ))}
          </>
        )}
      </main>
    </div>
  )
}
