import { useCallback, useEffect, useMemo, useState } from 'react'
import { CalendarCheck, Check, Flame, Settings2, Trophy, X } from 'lucide-react'
import BackChevron from '../components/BackChevron'
import { offlineDb } from '../offline/db'
import {
  computeDailyStreak,
  currentUserId,
  dailyDateKey,
  getDailyCompletion,
  getOrCreateDailySetForConfig,
  loadDailyConfig,
  loadDailyHistory,
  loadDailyStartedAt,
  markDailyStarted,
  saveDailyConfig,
  type DailyConfig,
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

const PER_SUBJECT_CHOICES = [10, 20, 30, 40]
const DURATION_CHOICES = [60, 120, 180]

function pickDefaultSubjects(counts: Map<string, number>, limit = 4): string[] {
  return [...counts.entries()]
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([subject]) => subject)
}

async function loadSubjectCounts(): Promise<Map<string, number>> {
  const rows = await offlineDb.studyQuestions.toArray().catch(() => [] as any[])
  const seen = new Set<string>()
  const counts = new Map<string, number>()
  for (const row of rows) {
    if (!row?.subject || !String(row.question || '').trim()) continue
    const key = row.cacheKey || `${row.examType || ''}|${row.subject}|${row.id}`
    if (seen.has(key)) continue
    seen.add(key)
    counts.set(row.subject, (counts.get(row.subject) || 0) + 1)
  }
  return counts
}

export default function DailyChallenge({ setActivePage, setTestConfig }: Props) {
  const today = useMemo(() => dailyDateKey(), [])
  const userId = useMemo(() => currentUserId(), [])
  const [config, setConfig] = useState<DailyConfig>({ subjects: [], perSubject: 20, duration: 120 })
  const [counts, setCounts] = useState<Map<string, number>>(new Map())
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [completed, setCompleted] = useState<DailyCompletionRecord | null>(null)
  const [history, setHistory] = useState<DailyCompletionRecord[]>([])
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [activeSubject, setActiveSubject] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    try {
      const [savedConfig, subjectCounts] = await Promise.all([Promise.resolve(loadDailyConfig(userId)), loadSubjectCounts()])
      let nextConfig = savedConfig
      if (!nextConfig.subjects.length && subjectCounts.size) {
        nextConfig = { ...nextConfig, subjects: pickDefaultSubjects(subjectCounts) }
        saveDailyConfig(nextConfig, userId)
      }
      setConfig(nextConfig)
      setCounts(subjectCounts)
      setCompleted(getDailyCompletion(today, userId))
      setHistory(loadDailyHistory(userId))
      setStartedAt(loadDailyStartedAt(today, userId))
      setActiveSubject(null)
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
  const selectedCounts = useMemo(
    () => config.subjects.map((subject) => counts.get(subject) || 0),
    [config.subjects, counts],
  )
  const configuredTotal = useMemo(
    () => selectedCounts.reduce((sum, count) => sum + Math.min(count, config.perSubject), 0),
    [selectedCounts, config.perSubject],
  )
  const completedPercent = completed && completed.total > 0
    ? Math.round((completed.score / completed.total) * 100)
    : 0
  const previousHistory = history.filter((row) => row.date !== today)

  const reviewGroups = useMemo(() => {
    if (!completed) return []
    const map = new Map<string, { subject: string; items: { question: DailySetQuestion; correct: boolean }[] }>()
    completed.questions.forEach((question, index) => {
      const correct = completed.answers[index] === completed.correctAnswers[index]
      const group = map.get(question.subject) || { subject: question.subject, items: [] as { question: DailySetQuestion; correct: boolean }[] }
      group.items.push({ question, correct })
      map.set(question.subject, group)
    })
    return [...map.values()]
  }, [completed])

  const activeGroup = reviewGroups.find((group) => group.subject === activeSubject) || reviewGroups[0] || null

  const toggleSubject = (subject: string) => {
    setConfig((prev) => {
      const isSelected = prev.subjects.includes(subject)
      const subjects = isSelected
        ? prev.subjects.filter((item) => item !== subject)
        : [...prev.subjects, subject]
      const next = { ...prev, subjects }
      saveDailyConfig(next, userId)
      return next
    })
  }

  const startChallenge = async () => {
    if (completed) return
    const selected = config.subjects.filter((subject) => counts.has(subject))
    if (!selected.length) return
    const nextConfig = { ...config, subjects: selected }
    saveDailyConfig(nextConfig, userId)
    setConfig(nextConfig)
    setLoading(true)
    setLoadError(false)
    try {
      const { questions } = await getOrCreateDailySetForConfig(today, nextConfig)
      if (!questions.length) {
        setLoadError(true)
        setLoading(false)
        return
      }
      localStorage.setItem('current_questions', JSON.stringify(questions))
      markDailyStarted(today, userId)
      setTestConfig({
        examType: 'Daily Challenge',
        examTitle: 'Daily Challenge',
        subjects: selected,
        subject: selected[0],
        totalQuestions: questions.length,
        year: 'All',
        duration: nextConfig.duration,
        mode: 'practice',
        difficulty: 'Normal',
        showAnswers: true,
        fromStudy: true,
        topic: 'All Topics',
        dailyChallenge: { date: today },
      })
      setActivePage('test')
    } catch {
      setLoadError(true)
      setLoading(false)
    }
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

          {reviewGroups.length > 0 && (
            <div className="daily-review">
              <div className="daily-tabs" role="tablist" aria-label="Review by subject">
                {reviewGroups.map((group) => (
                  <button
                    key={group.subject}
                    type="button"
                    role="tab"
                    aria-selected={activeGroup?.subject === group.subject}
                    className={`daily-tab${activeGroup?.subject === group.subject ? ' active' : ''}`}
                    onClick={() => setActiveSubject(group.subject)}
                  >
                    {group.subject}
                    <span>({group.items.filter((item) => item.correct).length}/{group.items.length})</span>
                  </button>
                ))}
              </div>
              {activeGroup && (
                <div className="daily-review-list" aria-label={`Review for ${activeGroup.subject}`}>
                  {activeGroup.items.map(({ question, correct }) => (
                    <div key={`${question.id}-${question.subject}`} className={`daily-review-row${correct ? ' correct' : ' wrong'}`}>
                      <span className="daily-review-mark">{correct ? <Check size={15} /> : <X size={15} />}</span>
                      <span className="daily-review-copy">
                        <strong>{question.subject}</strong>
                        <span>{question.question}</span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {!loading && !loadError && !completed && startedAt != null && (
        <section className="daily-card">
          <div className="daily-card-icon"><CalendarCheck size={26} /></div>
          <h2>Challenge in progress</h2>
          <p>You started today's challenge earlier. Resume to finish and save your result.</p>
          <p className="daily-meta">
            {config.subjects.length} subject{config.subjects.length === 1 ? '' : 's'} · {config.perSubject} question{config.perSubject === 1 ? '' : 's'} each · {config.duration} minutes
          </p>
          <button type="button" className="daily-primary-btn" onClick={startChallenge}>
            Resume today's challenge
          </button>
        </section>
      )}

      {!loading && !loadError && !completed && startedAt == null && (
        <section className="daily-card">
          <div className="daily-card-icon"><Settings2 size={26} /></div>
          <h2>Configure today's challenge</h2>
          <p>Choose the subjects, questions per subject and time limit. Your choice is saved on this device.</p>

          {counts.size === 0 ? (
            <p className="daily-meta">No downloaded questions yet. Connect to the internet once and try again.</p>
          ) : (
            <>
              <div className="daily-subject-list" role="group" aria-label="Choose subjects">
                {Array.from(counts.keys()).sort((a, b) => a.localeCompare(b)).map((subject) => {
                  const selected = config.subjects.includes(subject)
                  return (
                    <button
                      key={subject}
                      type="button"
                      className={`daily-subject-chip${selected ? ' selected' : ''}`}
                      aria-pressed={selected}
                      onClick={() => toggleSubject(subject)}
                    >
                      <span className="daily-subject-name">{subject}</span>
                      <span className="daily-subject-count">{counts.get(subject) || 0} available</span>
                    </button>
                  )
                })}
              </div>

              <div className="daily-options">
                <label className="daily-option">
                  <span>Questions per subject</span>
                  <select
                    value={config.perSubject}
                    onChange={(event) => setConfig((prev) => {
                      const next = { ...prev, perSubject: Number(event.target.value) }
                      saveDailyConfig(next, userId)
                      return next
                    })}
                  >
                    {PER_SUBJECT_CHOICES.map((value) => (
                      <option key={value} value={value}>{value}</option>
                    ))}
                  </select>
                </label>
                <label className="daily-option">
                  <span>Time limit</span>
                  <select
                    value={config.duration}
                    onChange={(event) => setConfig((prev) => {
                      const next = { ...prev, duration: Number(event.target.value) }
                      saveDailyConfig(next, userId)
                      return next
                    })}
                  >
                    {DURATION_CHOICES.map((value) => (
                      <option key={value} value={value}>{value} minutes</option>
                    ))}
                  </select>
                </label>
              </div>

              <p className="daily-summary">
                {config.subjects.length} subject{config.subjects.length === 1 ? '' : 's'} · about {configuredTotal} question{configuredTotal === 1 ? '' : 's'}
              </p>
              <button
                type="button"
                className="daily-primary-btn"
                disabled={!config.subjects.length}
                onClick={() => void startChallenge()}
              >
                {config.subjects.length ? 'Start today\'s challenge' : 'Select at least one subject'}
              </button>
            </>
          )}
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
