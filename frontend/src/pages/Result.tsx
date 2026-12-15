import { useEffect, useState } from 'react'
import { Check, Clock3, Layers3, X } from 'lucide-react'
import BackChevron from '../components/BackChevron'
import './Result.css'
import { toAnswerIndex } from '../answerUtils'

type Props = { setActivePage: (page: string) => void; setTestConfig?: (config: any) => void }

export default function Result({ setActivePage, setTestConfig }: Props) {
  const [result] = useState<any>(() => {
    try {
      const data = localStorage.getItem('lastTestResult')
      return data ? JSON.parse(data) : null
    } catch {
      return null
    }
  })
  const [activeSubject, setActiveSubject] = useState('')

  useEffect(() => {
    if (!result) return
    const names = Array.from(new Set((result.questions || []).map((q: any) => String(q?.subject || result.subject || 'Other').trim() || 'Other')))
    if (names.length && !names.includes(activeSubject)) setActiveSubject(names[0] as string)
  }, [result, activeSubject])

  if (!result) return <div className="result-page"><div className="loader"></div></div>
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
            <BackChevron size={18} />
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
</div>
        </section>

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
