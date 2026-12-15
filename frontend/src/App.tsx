import { useEffect, useState } from 'react'

import Home from './pages/Home'
import Exams from './pages/Exams'
import Subjects from './pages/Subjects'
import TestConfig from './pages/TestConfig'
import Test from './pages/TestPage'
import Navbar from './components/Navbar'
import Study from './pages/Study'
import DailyChallenge from './pages/DailyChallenge'
import Account from './pages/Account'
import Result from './pages/Result'
import PracticeHistory from './pages/PracticeHistory'
import Review from './pages/Review'
import AdminDashboard from './pages/AdminDashboard'
import GeneralKnowledge from './pages/GeneralKnowledge'
import LandingMobile from './pages/LandingMobile'
import Login from './pages/Login'
import ForgotPassword from './pages/ForgotPassword'
import Register from './pages/Register'
import Payment from './pages/Payment'
import type { CheckoutDetails } from './pages/Register'
import Activation from './pages/Activation'
import PaymentReceived from './pages/PaymentReceived'
import Renew from './pages/Renew'
import SubscriptionExpired from './pages/SubscriptionExpired'
import SubscriptionBanner from './components/SubscriptionBanner'
import type { TestConfigType } from './types'
import { SUBSCRIPTIONS_ENABLED } from './featureFlags'
import { AuthProvider } from './context/AuthContext'
import { SubscriptionProvider, useSubscription } from './context/SubscriptionContext'
import { ThemeProvider } from './theme'
import './App.css'

const APP_PAGES = new Set([
  'landing', 'login', 'register', 'payment', 'paymentReceived', 'activation', 'renew',
  'subscriptionExpired', 'home', 'exams', 'subjects', 'testConfig', 'test', 'result',
  'forgotPassword',
  'review', 'classroom', 'dailyChallenge', 'account', 'practiceHistory', 'generalKnowledge', 'admin',
])

// The admin frontend is a separate deployment; the student app never renders
// the Admin Dashboard itself, it always hands off to this URL.
const ADMIN_APP_URL = 'https://cbt-admin-phi.vercel.app'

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
    const path = window.location.pathname.replace(/\/+$/, '') || '/'
    if (path === '/reset-password' || path === '/forgot-password') {
      return { page: 'forgotPassword', selectedExam: null, testConfig: null }
    }
    try {
      const saved = JSON.parse(localStorage.getItem('examcore:app-state') || 'null')
      // The student app must not restore the admin page from saved state;
      // admin lives only on its own deployment.
      if (saved && APP_PAGES.has(saved.page) && (isAdminApp || saved.page !== 'admin')) return saved
    } catch {}
    return {
      page: window.location.pathname.replace(/\/+$/, '') === '/payment-received' ? 'paymentReceived' : 'login',
      selectedExam: null,
      testConfig: null,
    }
  })
  const [page, setPage] = useState<string>(initialAppState.page)
  const [checkingAuth, setCheckingAuth] = useState(true)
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
      if (typeof previousPage !== 'string') return
      if (!isAdminApp && previousPage === 'admin') {
        window.open(ADMIN_APP_URL, '_blank', 'noopener,noreferrer')
        return
      }
      setPage(previousPage)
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
      // if user exists and on login/register, go home
      if (['login', 'register'].includes(initialAppState.page)) {
        setPage('home')
      }
    } else {
      // no user - if on protected page, force to login
      if (!['login', 'register', 'activation', 'paymentReceived'].includes(initialAppState.page)) {
        setPage('login')
      }
    }
    setCheckingAuth(false)
  }, [isAdminApp, initialAppState])

  const { blocked, clearBlocked } = useSubscription()

  // A successful renewal/activation restores access without a reload.
  useEffect(() => {
    if (!isAdminApp && page === 'home') clearBlocked()
  }, [page, clearBlocked, isAdminApp])

  const navigateTo = (p: string) => {
    // Landing page is retired: any route to it now opens the login page.
    const raw = p === 'study' ? 'classroom' : p
    const destination = raw === 'landing' ? 'login' : raw
    if (!isAdminApp && p === 'admin') {
      window.open(ADMIN_APP_URL, '_blank', 'noopener,noreferrer')
      return
    }
    if (isAdminApp && (p === 'home' || p === 'landing')) {
      setPage('admin')
      return
    }
    if (destination !== page) window.history.pushState({ examcorePage: destination }, '')
    setPage(destination)
  }

  const hideNavbarPages = ['landing', 'login', 'register', 'payment', 'paymentReceived', 'activation', 'renew', 'subscriptionExpired', 'subjects', 'testConfig', 'test', 'result', 'review', 'admin', 'generalKnowledge', 'forgotPassword']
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
        {SUBSCRIPTIONS_ENABLED && effectivePage === 'subscriptionExpired' && <SubscriptionExpired setActivePage={navigateTo} />}
        {SUBSCRIPTIONS_ENABLED && effectivePage === 'renew' && <Renew setActivePage={navigateTo} />}
        {!showBlocked && (
          <>
            {page === 'landing' && <LandingMobile setActivePage={navigateTo} />}
          {page === 'login' && <Login setActivePage={navigateTo} />}
          {page === 'forgotPassword' && <ForgotPassword setActivePage={navigateTo} />}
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
          {page === 'dailyChallenge' && <DailyChallenge setActivePage={navigateTo} setTestConfig={setTestConfig} />}
          {page === 'account' && <Account setActivePage={navigateTo} />}
          {page === 'practiceHistory' && <PracticeHistory setActivePage={navigateTo} />}
          {page === 'generalKnowledge' && <GeneralKnowledge setActivePage={navigateTo} setTestConfig={setTestConfig} examId={testConfig.examId || testConfig.customExamId} />}
            {page === 'admin' && <AdminAny setActivePage={navigateTo} />}
          </>
        )}
      </main>
    </div>
  )
}
