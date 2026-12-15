import { useState, useEffect, useRef, type TouchEvent } from 'react'
import { useAuth } from '../context/AuthContext'
import { ArrowRight, BookOpen, Search, X, SlidersHorizontal, Flame, Trophy, Target, FileText,ClipboardCheck,
BarChart3, ChevronLeft, ChevronRight, ChevronRight as ChevronRightIcon, Clock3, BookOpenCheck , Funnel, CalendarCheck } from 'lucide-react'
import { examTypes } from '../data/examTypes'
import './Home.css'
import { apiRequest, asArray } from '../api'
import { offlineDb } from '../offline/db'
import { loadCachedExams, saveCachedExams } from '../offline/questions'

type ExamData = {
  id: string
  title: string
  examType: string
  subject?: string
  subjects?: string[]
  year: number
  duration: number
  totalQuestions?: number
  examDate?: string
}

function mapExamRecords(payload: unknown): ExamData[] {
  const data = Array.isArray(payload) ? payload : asArray<any>((payload as any)?.exams)
  return data.filter((exam: unknown) => exam && typeof exam === 'object').map((exam: any) => {
    const examDate = exam.scheduledAt ?? exam.scheduled_at ?? exam.examDate ?? exam.exam_date ?? exam.scheduledDate ?? exam.scheduled_date
    return {
      id: String(exam.id ?? ''),
      title: String(exam.title ?? 'Untitled exam'),
      examType: String(exam.examType ?? ''),
      subjects: Array.isArray(exam.subjects)
        ? exam.subjects.filter((subject: unknown): subject is string => typeof subject === 'string')
        : typeof exam.subject === 'string'
          ? exam.subject.split(',').map((subject: string) => subject.trim()).filter(Boolean)
          : [],
      year: Number(exam.year) || 0,
      duration: Number(exam.duration) || 0,
      totalQuestions: typeof exam.totalQuestions === 'number' ? exam.totalQuestions : undefined,
      examDate: typeof examDate === 'string' && examDate.trim() ? examDate : undefined,
    }
  })
}

const heroSlides = [
  { src: 'https://images.unsplash.com/photo-1523240795612-9a054b0db644?w=1200', alt: 'Students studying together' },
  { src: 'https://images.unsplash.com/photo-1434030216411-0b793f4b4173?w=1200', alt: 'Student writing study notes' },
  { src: 'https://images.unsplash.com/photo-1513258496099-48168024aec0?w=1200', alt: 'Students learning in a classroom' },
]

// Consecutive-day streak ending today (or yesterday) from ISO completedAt values.
function computeStreak(dates: string[]): number {
  const days = new Set(
    dates
      .map((value) => (value ? new Date(value) : null))
      .filter((value): value is Date => !!value && !Number.isNaN(value.getTime()))
      .map((value) => value.toISOString().slice(0, 10)),
  )
  if (!days.size) return 0
  const cursor = new Date()
  let streak = 0
  // Allow the streak to start today or yesterday.
  if (!days.has(cursor.toISOString().slice(0, 10))) cursor.setDate(cursor.getDate() - 1)
  while (days.has(cursor.toISOString().slice(0, 10))) {
    streak += 1
    cursor.setDate(cursor.getDate() - 1)
  }
  return streak
}

export default function Home({ setActivePage, setSelectedExam, setTestConfig, searchQuery, setSearchQuery }: any) {
  const { user } = useAuth()
  const [activeHeroSlide, setActiveHeroSlide] = useState(0)
  const [heroPaused, setHeroPaused] = useState(false)
  const [examsFromDb, setExamsFromDb] = useState<ExamData[]>([])
  const [stats, setStats] = useState({ practiced: 0, avgScore: 0, bestScore: 0, streak: 3 })
  const [localHistoryCount, setLocalHistoryCount] = useState(0)
  const [serverHistoryCount, setServerHistoryCount] = useState(0)
  const [localStats, setLocalStats] = useState({ practiced: 0, avgScore: 0, bestScore: 0, streak: 0 })
  const todayLabel = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(new Date()).toUpperCase()

  // Derive stats + unsynced count from attempts stored on this device so the
  // hero cards work offline. Reloads on focus/online and after returning to Home.
  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const rows = await offlineDb.attempts.toArray()
        if (cancelled) return
        const unsynced = rows.filter((row) => row.status === "pending" || row.status === "failed").length
        setLocalHistoryCount(unsynced)
        const percents = rows
          .map((row) => (row.total > 0 ? Math.round((row.score / row.total) * 100) : 0))
          .filter((value) => Number.isFinite(value))
        setLocalStats({
          practiced: rows.length,
          avgScore: percents.length ? Math.round(percents.reduce((a, b) => a + b, 0) / percents.length) : 0,
          bestScore: percents.length ? Math.max(...percents) : 0,
          streak: computeStreak(rows.map((row) => row.completedAt).filter(Boolean) as string[]),
        })
      } catch {
        // IndexedDB unavailable; keep the server-backed stats only.
      }
    }
    void load()
    window.addEventListener("online", load)
    window.addEventListener("focus", load)
    return () => {
      cancelled = true
      window.removeEventListener("online", load)
      window.removeEventListener("focus", load)
    }
  }, [])

  useEffect(() => {
    if (user?.user_id) {
      apiRequest<unknown>(`/api/history/${encodeURIComponent(user.user_id)}`).then((payload) => {
          const history = asArray<any>(payload);
          setServerHistoryCount(history.length)
          if (history.length > 0) {
            const percents = history.map(h => Math.round((h.score / h.total) * 100))
            setStats({
              practiced: history.length,
              avgScore: Math.round(percents.reduce((a,b)=>a+b,0)/percents.length),
              bestScore: Math.max(...percents),
              streak: 3
            })
          }
        }).catch(()=>{})
    }
    apiRequest<unknown>("/api/exams").then(payload => {
        const exams = mapExamRecords(payload)
        setExamsFromDb(exams)
        void saveCachedExams(exams.map(exam => ({
          id: exam.id,
          title: exam.title,
          examType: exam.examType,
          subjects: exam.subjects || [],
          year: exam.year,
          duration: exam.duration,
          totalQuestions: exam.totalQuestions,
          scheduledAt: exam.examDate,
          cachedAt: Date.now(),
        }))).catch(() => {})
      }).catch(async loadError => {
        try {
          const cached = await loadCachedExams()
          if (cached.length) {
            setExamsFromDb(cached.map(exam => ({
              id: exam.id,
              title: exam.title,
              examType: exam.examType,
              subjects: exam.subjects,
              year: exam.year,
              duration: exam.duration,
              totalQuestions: exam.totalQuestions,
              examDate: exam.scheduledAt,
            })))
            return
          }
        } catch {}
        console.error(loadError instanceof Error ? loadError.message : "Could not load exams.")
        setExamsFromDb([])
      })
  }, [user])

  useEffect(() => {
    if (heroPaused) return
    const intervalId = window.setInterval(() => {
      setActiveHeroSlide(current => (current + 1) % heroSlides.length)
    }, 3200)
    return () => window.clearInterval(intervalId)
  }, [heroPaused])

  // Swipe the hero images with a finger on mobile: a mainly-horizontal drag
  // moves to the next/previous slide. Vertical drags are left alone so normal
  // page scrolling over the hero still works (see touch-action in Home.css).
  const heroTouchStartRef = useRef<{ x: number; y: number } | null>(null)
  const handleHeroTouchStart = (event: TouchEvent<HTMLElement>) => {
    const touch = event.touches[0]
    if (!touch) return
    heroTouchStartRef.current = { x: touch.clientX, y: touch.clientY }
    setHeroPaused(true)
  }
  const handleHeroTouchEnd = (event: TouchEvent<HTMLElement>) => {
    const start = heroTouchStartRef.current
    heroTouchStartRef.current = null
    setHeroPaused(false)
    if (!start) return
    const touch = event.changedTouches[0]
    if (!touch) return
    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    if (Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy)) return
    setActiveHeroSlide(current => dx < 0
      ? (current + 1) % heroSlides.length
      : (current - 1 + heroSlides.length) % heroSlides.length)
  }

  const examTypeMatches = (dbType: string, key: string) => {
    const a = String(dbType || '').toLowerCase()
    const b = String(key || '').toLowerCase()
    return a === b || (a === 'bece' && b === 'cbt') || (a === 'cbt' && b === 'bece')
  }

  const [subjectCounts, setSubjectCounts] = useState<Record<string, number>>({})

  useEffect(() => {
    let cancelled = false
    const resolveCounts = async () => {
      const entries = await Promise.all(examTypes.map(async (exam) => {
        const dbExam = examsFromDb.find(e => examTypeMatches(e.examType, exam.key))
        if (dbExam?.id) {
          try {
            const avail = await apiRequest<any>(`/api/exams/${dbExam.id}/availability`)
            const names = Array.isArray(avail?.subjects) && avail.subjects.length ? avail.subjects : (dbExam.subjects || [])
            const unique = new Set<string>(names.filter((s: any) => typeof s === 'string' && s.trim()))
            // Prefer unique subjects returned by availability/exam (matches Subjects page list). If none, fall back to exam.subjects unique.
            const count = unique.size || new Set((dbExam.subjects || []).filter(Boolean)).size
            return [exam.key, count] as const
          } catch {
            const count = new Set((dbExam.subjects || []).filter(Boolean)).size
            return [exam.key, count] as const
          }
        }
        const fallback = new Set((dbExam?.subjects || exam.subjects || []).filter(Boolean)).size
        return [exam.key, fallback] as const
      }))
      if (!cancelled) {
        const next: Record<string, number> = {}
        for (const [k, v] of entries) next[k] = v
        setSubjectCounts(next)
      }
    }
    void resolveCounts()
    return () => { cancelled = true }
  }, [examsFromDb])

  // Clicking an exam card opens that exam type's subjects.
  // JAMB uses a dedicated flow: Subjects (single) -> Question Years -> Config -> Exam.
  // Other exam types keep the existing flow.
  // If the admin has imported this exam type on the backend, its exam ID is
  // passed along so the imported questions are used (same as the Exams page).
  const openExamType = (examKey: string) => {
    const dbExam = examsFromDb.find(exam => examTypeMatches(exam.examType, examKey))
    const resolvedType = dbExam ? dbExam.examType : examKey
    setSelectedExam(resolvedType)
    setTestConfig((prev: any) => ({
      ...prev,
      examType: resolvedType,
      examId: dbExam?.id || '',
      customExamId: dbExam?.id || '',
      examTitle: dbExam?.title || '',
      customTitle: dbExam?.title || '',
      subjects: dbExam?.subjects || [],
      totalQuestions: 0,
      year: '',
      mode: 'exam',
      showAnswers: false,
      fromStudy: false,
      dailyChallenge: undefined,
      topic: 'All Topics',
      jambFlow: String(resolvedType).toUpperCase() === 'JAMB',
      jambLockedSelection: false,
      selectedSubject: undefined,
      years: undefined,
      yearRangeLabel: undefined,
      yearRange: undefined,
    }))
    setActivePage('subjects')
  }

  const displayStats = serverHistoryCount > 0 ? stats : localStats

  return (
    <div className="home-container">
      <div className="hero-search-bar">
        <div className="search-wrapper">
          <Search className="search-icon" size={18} />
          <input type="text" className='hero-input-box' placeholder='Search JAMB, WAEC, NECO...' value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} />
          {searchQuery? (<button className="clear-btn" onClick={() => setSearchQuery("")}><X size={16} /></button>) : (<Funnel size={16} className="funnel-icon" />)}
        </div>
      </div>
      <div className="home-welcome-row">
        <div className="home-welcome-copy">
          <p className="home-date"><span aria-hidden="true"></span>{todayLabel}</p>
          <h1 className="home-title">Welcome back, <span>{user?.username || 'Student'}</span></h1>
        </div>
      </div>
       <section className="home-header" aria-label="Featured study images" onMouseEnter={() => setHeroPaused(true)} onMouseLeave={() => setHeroPaused(false)} onTouchStart={handleHeroTouchStart} onTouchEnd={handleHeroTouchEnd}>
          <div className="hero-slides" aria-live="off">
            {heroSlides.map((slide, index) => (
              <img
                key={slide.src}
                className={`hero-slide ${index === activeHeroSlide ? 'is-active' : ''}`}
                src={slide.src}
                alt={slide.alt}
                aria-hidden={index !== activeHeroSlide}
                loading={index === 0 ? 'eager' : 'lazy'}
                decoding="async"
              />
            ))}
          </div>
          <div className="header-overlay"></div>
          <div className="header-content-exam">
            <p className="hero-eyebrow"><span></span> CURATED PATHWAY</p>
            <h2>Build Exam Confidence</h2>
            <p className="hero-description">Practice JAMB questions anytime</p>
            <div className="hero-actions">
              <button type="button" onClick={() => setActivePage('practiceHistory')} className="hero-btn">
                View History
                <ArrowRight size={15} />
              </button>
             
            </div>
          </div>
          <div className="hero-slide-controls">
            <button type="button" aria-label="Previous image" onClick={() => setActiveHeroSlide(current => (current - 1 + heroSlides.length) % heroSlides.length)}><ChevronLeft size={18} /></button>
            <button type="button" aria-label="Next image" onClick={() => setActiveHeroSlide(current => (current + 1) % heroSlides.length)}><ChevronRight size={18} /></button>
          </div>
          <div className="hero-slide-dots" role="group" aria-label="Choose hero image">
            {heroSlides.map((slide, index) => (
              <button
                key={slide.src}
                type="button"
                className={index === activeHeroSlide ? 'active' : ''}
                aria-label={`Show image ${index + 1}`}
                aria-pressed={index === activeHeroSlide}
                onClick={() => setActiveHeroSlide(index)}
              />
            ))}
          </div>
        </section>
      <div className="stats-grid1">
          <div className="stats-card">
            <div className="stat-copy"><span>Exams Practiced</span><h2>{displayStats.practiced}</h2><small>All attempts</small></div>
            <div className="stat-icon blue"><ClipboardCheck size={19} /></div>
          </div>
          <div className="stats-card">
            <div className="stat-copy"><span>Average Score</span><h2>{displayStats.avgScore}%</h2><small>Across attempts</small></div>
            <div className="stat-icon green"><BarChart3 size={19} /></div>
          </div>
          <div className="stats-card">
            <div className="stat-copy"><span>Best Score</span><h2>{displayStats.bestScore}%</h2><small>Personal record</small></div>
            <div className="stat-icon gold"><Trophy size={19} /></div>
          </div>
          <div className="stats-card">
            <div className="stat-copy"><span>Study Streak</span><h2>{displayStats.streak} <em>days</em></h2><small>Keep it going</small></div>
            <div className="stat-icon red"><Flame size={19} /></div>
          </div>
      </div>
      <section className="mobile-home-mode-section" aria-label="Choose a study mode">
        <h3>MODES</h3>
        <div className="home-mode-grid">
          <button type="button" className="home-mode-card jamb" onClick={() => openExamType('JAMB')}>
            <span className="home-mode-card-top"><span className="home-mode-icon"><FileText size={18}/></span></span>
            <span className="home-mode-card-copy"><strong>JAMB</strong><span>Timed test on one subject</span></span>
          </button>
          <button type="button" className="home-mode-card topic-practice" onClick={() => setActivePage('classroom')}>
            <span className="home-mode-card-top"><span className="home-mode-icon"><BookOpenCheck  size={18}/></span><span className="home-mode-badge">NEW</span></span>
            <span className="home-mode-card-copy"><strong>Topic Practice</strong><span>Untimed — by topic or year</span></span>
          </button>
          <button type="button" className="home-mode-card daily-challenge" onClick={() => setActivePage('dailyChallenge')}>
            <span className="home-mode-card-top"><span className="home-mode-icon"><CalendarCheck size={18}/></span></span>
            <span className="home-mode-card-copy"><strong>Daily Challenge</strong><span>Take on a new set of questions every day and test your knowledge.</span></span>
          </button>
          <button type="button" className="home-mode-card cbt" onClick={() => openExamType('CBT')}>
            <span className="home-mode-card-top"><span className="home-mode-icon"><Clock3 size={18}/></span><span className="home-mode-badge">MOCK</span></span>
            <span className="home-mode-card-copy"><strong>CBT</strong><span>Full mock practice with timed questions</span></span>
          </button>
        </div>
      </section>

      <section className="desktop-exam-options" aria-label="Choose your examination">
        <div className="section-header"><h3>Choose your examination</h3></div>
        <div className="exam-type-grid">
          {examTypes.filter(exam => exam.key === 'JAMB' || exam.key === 'CBT').map(exam => (
            <div
              key={exam.key}
              className="exam-card1 exam-type-card"
              role="button"
              tabIndex={0}
              onClick={() => openExamType(exam.key)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openExamType(exam.key) } }}
              style={{ '--exam-accent': exam.accent, '--exam-accent-soft': exam.accentSoft } as React.CSSProperties}
            >
              <div className="exam-icon-wrap1"><BookOpen size={22} /></div>
              <div className="exam-info">
                <h4>{exam.label}</h4>
                <p>{exam.fullName}</p>
                <p className="exam-meta">{(subjectCounts[exam.key] ?? exam.subjects.length)} subjects available</p>
              </div>
              <span className="exam-type-chevron"><ChevronRightIcon size={20} className="chevron" /></span>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
