import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, Clock3, Layers3, X } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import './Result.css'
import { apiRequest } from '../api'
import { toAnswerIndex } from '../answerUtils'

type Props = { setActivePage: (page: string) => void; setTestConfig?: (config: any) => void }

export default function Result({ setActivePage, setTestConfig }: Props) {
  const [result, setResult] = useState<any>(null)
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [offlineQueued, setOfflineQueued] = useState(false)
  const [activeSubject, setActiveSubject] = useState('')
  const savingKey = useRef<string | null>(null)
  const { user } = useAuth()

  const saveToBackend = async (res: any, key: string) => {
    if (savingKey.current === key) return
    savingKey.current = key
    setSaving(true)
    setSaveError('')
    try {
      await apiRequest('/api/save-result', {
        method: 'POST',
        body: JSON.stringify({
          title: res.examTitle || res.title || res.subject || 'Exam',
          score: res.score,
          total: res.total,
          duration: res.duration || '0m',
          status: (res.score / res.total) >= 0.5 ? 'Passed' : 'Failed',
          mode: res.mode || 'exam',
          examType: res.examType || 'GENERAL',
          clientAttemptId: res.clientAttemptId || `cbt-${res.id}`,
        })
      })
      sessionStorage.setItem(key, 'true')
      setSaved(true)
    } catch (error: unknown) {
      setSaveError(error instanceof Error ? error.message : 'Could not save this exam. Please retry.')
      savingKey.current = null
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    const data = localStorage.getItem('lastTestResult')
    if (!data) return
    try {
      const parsed = JSON.parse(data)
      setResult(parsed)
      if (parsed.mode === 'study') return
      if (!user?.user_id) {
        setSaveError('Sign in again to save this exam to your history.')
        return
      }
      const key = `historySaved:${user.user_id}:${parsed.id}`
      if (sessionStorage.getItem(key)) { setSaved(true); return }
      if (!navigator.onLine) { setOfflineQueued(true); return }
      void saveToBackend(parsed, key)
    } catch {
      setSaveError('This exam result could not be read. Please retake the exam to save it.')
    }
  }, [user?.user_id])

  useEffect(() => {
    if (!result) return
    const names = Array.from(new Set((result.questions || []).map((q: any) => String(q?.subject || result.subject || 'Other').trim() || 'Other')))
    if (names.length && !names.includes(activeSubject)) setActiveSubject(names[0] as string)
  }, [result, activeSubject])

  if (!result) return <div className="result-page"><div className="loader"></div></div>
  const score = Number(result.score) || 0
  const total = Number(result.total) || 0
  const percentage = total > 0 ? Math.round((score / total) * 100) : 0
  const passed = percentage >= 50
  const wrong = Math.max(0, total - score)
  const subjectResults = new Map<string, { total: number; correct: number }>()

  if (Array.isArray(result.questions)) {
    result.questions.forEach((question: any, index: number) => {
      const subject = String(
        question?.subject ||
        (Array.isArray(result.subjects) ? result.subjects[0] : '') ||
        result.subject ||
        'Other',
      ).trim() || 'Other'
      const stats = subjectResults.get(subject) || { total: 0, correct: 0 }
      const userAnswer = toAnswerIndex(result.answers?.[index])
      const correctAnswer = toAnswerIndex(question?.correct ?? question?.answer ?? result.correctAnswers?.[index])
      stats.total += 1
      if (userAnswer >= 0 && userAnswer === correctAnswer) stats.correct += 1
      subjectResults.set(subject, stats)
    })
  }
  const subjectNames = Array.from(subjectResults.keys())
  const selectedSubject = subjectResults.has(activeSubject)
    ? activeSubject
    : subjectNames[0] || ''
  const selectedSubjectResult = subjectResults.get(selectedSubject)
const selectedSubjectScore = selectedSubjectResult?.correct || 0
const selectedSubjectTotal = selectedSubjectResult?.total || 0
const selectedSubjectPercentage = selectedSubjectTotal > 0
  ? Math.round((selectedSubjectScore / selectedSubjectTotal) * 100)
  : 0
const selectedSubjectPassed = selectedSubjectPercentage >= 50
const selectedSubjectWrong = Math.max(0, selectedSubjectTotal - selectedSubjectScore)

  return (
    <div className="result-page">
      <div className="result-card">
        <header className="result-header">
          <button
            type="button"
            className="result-back-btn"
            onClick={() => setActivePage(result.fromStudy ? 'study' : 'home')}
            aria-label="Back"
          >
            <ArrowLeft size={20} />
          </button>
<h1>Results</h1>
</header>
{subjectResults.size > 0 && (
  <div className="subject-result-tabs" role="tablist" aria-label="Select a subject result">
    {subjectNames.map(subject => (
      <button
        type="button"
        key={subject}
        role="tab"
        aria-selected={selectedSubject === subject}
        className={`subject-result-tab${selectedSubject === subject ? ' active' : ''}`}
        onClick={() => setActiveSubject(subject)}
      >
        {subject}
      </button>
    ))}
  </div>
)}

        <section className="result-overview" aria-label="Overall exam result">
<div className="score-circle">
  <svg viewBox="0 0 100 100" aria-hidden="true">
    <circle cx="50" cy="50" r="45" className="circle-bg" />
    <circle
      cx="50"
      cy="50"
      r="45"
      className="circle-progress"
      strokeDasharray={`${selectedSubjectPercentage * 2.83} 283`}
    />
  </svg>
  <div className="score-text"><strong>{selectedSubjectPercentage}%</strong></div>
</div>
<div className="result-message">
  <h2>{selectedSubjectPassed ? 'Great work!' : 'Keep learning!'}</h2>
  <p>{selectedSubjectPassed ? 'You passed this attempt.' : 'Review your answers and try again.'}</p>
  <span className={`result-badge ${selectedSubjectPassed ? 'pass' : 'fail'}`}>{selectedSubjectPassed ? 'PASSED' : 'KEEP PRACTICING'}</span>
</div>
        </section>

        <p className="result-subtitle">
          {saved ? 'Saved to History' : offlineQueued ? 'Saved on this device; will sync when online' : saving ? 'Saving to History…' : ''}
        </p>
        {saveError && (
          <p role="alert" className="result-save-error">
            History save failed: {saveError}{' '}
            <button type="button" onClick={() => user?.user_id && result && void saveToBackend(result, `historySaved:${user.user_id}:${result.id}`)}>Retry</button>
          </p>
        )}

<div className="result-stats">
  <div className="stat-card correct">
    <span className="stat-icon"><Check size={16} /></span>
    <div><span>Correct</span><strong>{selectedSubjectScore}</strong></div>
  </div>
  <div className="stat-card wrong">
    <span className="stat-icon"><X size={16} /></span>
    <div><span>Incorrect</span><strong>{selectedSubjectWrong}</strong></div>
  </div>
</div>

        <div className="result-metrics">
<div className="result-metric">
  <span><Layers3 size={16} /> Total questions</span>
  <strong>{selectedSubjectTotal}</strong>
</div>
<div className="result-metric">
  <span><Clock3 size={16} /> Time taken</span>
  <strong>{result.duration || '—'}</strong>
</div>
<div className="result-metric">
  <span><Check size={16} /> Accuracy</span>
  <strong>{selectedSubjectPercentage}%</strong>
</div>
        </div>

{subjectResults.size === 0 && (
  <p className="subject-results-empty">Subject breakdown is not available for this attempt.</p>
)}

<div className="result-actions">
  <button
    type="button"
    className="result-action secondary"
    onClick={() => {
      if (setTestConfig) {
        setTestConfig({
          ...result,
          subjects: [selectedSubject],
          subject: selectedSubject,
          selectedSubject: selectedSubject,
          totalQuestions: selectedSubjectTotal,
          year: result.year,
        })
      }
      sessionStorage.removeItem('historySaved')
      setActivePage(result.fromStudy ? 'study' : 'testConfig')
    }}
  >
    {result.fromStudy ? 'Study Again' : 'Retake Exam'}
  </button>
  <button
    type="button"
    className="result-action primary"
    onClick={() => {
      sessionStorage.setItem('reviewSubject', selectedSubject)
      setActivePage('review')
    }}
  >
    Review Answers
  </button>
</div>
      </div>
    </div>
  )
}
