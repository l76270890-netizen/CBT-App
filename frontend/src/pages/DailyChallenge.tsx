import { useCallback, useEffect, useMemo, useState } from 'react'
import { CalendarCheck, Check, Flame, Trophy, X } from 'lucide-react'
import BackChevron from '../components/BackChevron'
import {
  computeDailyStreak,
  currentUserId,
  dailyDateKey,
  getDailyCompletion,
  getOrCreateDailySet,
  loadDailyHistory,
  markDailyStarted,
  type DailyCompletionRecord,
  type DailySetQuestion,
} from '../offline/daily'
import './DailyChallenge.css'

type Props = {
  setActivePage: (page: string) => void
  setTestConfig: (config: any) => void
}

function formatDateLabel(dateKey: string): string {
  const date = new Date(`${dateKey}T00:00:00`)
  if (Number.isNaN(date.getTime())) return dateKey
  return new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).format(date)
}

function performanceLabel(percent: number): string {
  if (percent >= 80) return 'Excellent work!'
  if (percent >= 50) return 'Good effort — challenge passed!'
  return 'Challenge failed — study and come back tomorrow.'
}

export default function DailyChallenge({ setActivePage, setTestConfig }: Props) {
  const today = useMemo(() => dailyDateKey(), [])
  const userId = useMemo(() => currentUserId(), [])
  const [questions, setQuestions] = useState<DailySetQuestion[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [completed, setCompleted] = useState<DailyCompletionRecord | null>(null)
  const [history, setHistory] = useState<DailyCompletionRecord[]>([])
  const [reloadKey, setReloadKey] = useState(0)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    try {
      const set = await getOrCreateDailySet(today)
      setQuestions(set.questions)
      setCompleted(getDailyCompletion(today, userId))
      setHistory(loadDailyHistory(userId))
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [today, userId])

  useEffect(() => {
    void load()
  }, [load, reloadKey])

  const streak = useMemo(() => computeDailyStreak(history, today), [history, today])
  const subjects = useMemo(
    () => Array.from(new Set(questions.map((question) => question.subject).filter(Boolean))),
    [questions],
  )
  const completedPercent = completed && completed.total > 0
    ? Math.round((completed.score / completed.total) * 100)
    : 0
  const previousHistory = history.filter((row) => row.date !== today)

  const startChallenge = () => {
    // Single-submit guard: a completed challenge can never be started again.
    if (completed || !questions.length) return
    localStorage.setItem('current_questions', JSON.stringify(questions))
    markDailyStarted(today, userId)
    setTestConfig({
      examType: 'Daily Challenge',
      examTitle: 'Daily Challenge',
      subjects,
      subject: subjects[0],
      totalQuestions: questions.length,
      year: 'All',
      duration: 120,
      mode: 'practice',
      difficulty: 'Normal',
      showAnswers: true,
      fromStudy: true,
      topic: 'All Topics',
      dailyChallenge: { date: today },
    })
    setActivePage('test')
  }

  return (
    <div className="daily-page">
      <div className="study-header">
        <div className="study-heading-with-back">
          <button type="button" className="study-page-back back-btn" aria-label="Back to home" onClick={() => setActivePage('home')}>
            <BackChevron size={20} />
          </button>
          <div>
            <h1>Daily Challenge</h1>
            <p>{formatDateLabel(today)}</p>
          </div>
        </div>
      </div>

      <div className="daily-streak-row">
        <span className="daily-streak-chip">
          <Flame size={16} />
          {streak} day{streak === 1 ? '' : 's'} streak
        </span>
        <span className="daily-date-chip">
          <CalendarCheck size={16} />
          {today}
        </span>
      </div>

      {loading && <div className="daily-loading">Preparing today's challenge...</div>}

      {!loading && loadError && (
        <section className="daily-card">
          <h2>Couldn't load today's challenge</h2>
          <p>Check your connection and try again. Any previously downloaded questions are still saved on this device.</p>
          <button type="button" className="daily-primary-btn" onClick={() => setReloadKey((value) => value + 1)}>
            Try again
          </button>
        </section>
      )}

      {!loading && !loadError && completed && (
        <section className="daily-card daily-completed">
          <div className="daily-completed-icon"><Trophy size={28} /></div>
          <h2>Challenge completed</h2>
          <p className="daily-score">{completed.score}<span>/{completed.total}</span></p>
          <p className="daily-performance">{performanceLabel(completedPercent)} You scored {completedPercent}%.</p>
          <p className="daily-meta">Completed {new Date(completed.completedAt).toLocaleString()} · Time taken {completed.duration || '—'}</p>
          <p className="daily-meta">A new challenge will be ready tomorrow. This attempt cannot be submitted again.</p>

          <div className="daily-review-list" aria-label="Today's questions review">
            {completed.questions.map((question, index) => {
              const correct = completed.answers[index] === completed.correctAnswers[index]
              return (
                <div key={`${question.id}-${index}`} className={`daily-review-row${correct ? ' correct' : ' wrong'}`}>
                  <span className="daily-review-mark">{correct ? <Check size={15} /> : <X size={15} />}</span>
                  <span className="daily-review-copy">
                    <strong>{question.subject}</strong>
                    <span>{question.question}</span>
                  </span>
                </div>
              )
            })}
          </div>
        </section>
      )}

      {!loading && !loadError && !completed && questions.length > 0 && (
        <section className="daily-card">
          <div className="daily-card-icon"><CalendarCheck size={26} /></div>
          <h2>Today's challenge is ready</h2>
          <p>Take on a new set of questions every day and test your knowledge.</p>
          <p className="daily-meta">
            {questions.length} question{questions.length === 1 ? '' : 's'} · {subjects.join(', ')}
          </p>
          <p className="daily-meta">One attempt per day. Finish it to extend your streak.</p>
          <button type="button" className="daily-primary-btn" onClick={startChallenge}>
            Start today's challenge
          </button>
        </section>
      )}

      {!loading && !loadError && !completed && questions.length === 0 && (
        <section className="daily-card">
          <h2>No questions available yet</h2>
          <p>Connect to the internet once to download today's challenge. After that it stays available offline.</p>
          <button type="button" className="daily-primary-btn" onClick={() => setReloadKey((value) => value + 1)}>
            Try again
          </button>
        </section>
      )}

      {previousHistory.length > 0 && (
        <section className="daily-history" aria-label="Previous daily challenges">
          <h3>Previous challenges</h3>
          {previousHistory.slice(0, 14).map((row) => (
            <div key={row.date} className="daily-history-row">
              <span>{formatDateLabel(row.date)}</span>
              <strong>{row.score}/{row.total} · {row.total > 0 ? Math.round((row.score / row.total) * 100) : 0}%</strong>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
