import { useEffect, useState } from 'react'
import { BookOpen, ChevronDown, LayoutGrid, X } from 'lucide-react'
import BackChevron from '../components/BackChevron'
import { getSubjectIcon } from '../data/subjectIcons'
import QuestionImage from '../components/QuestionImage'
import './Review.css'
import { answerLetter, toAnswerIndex } from '../answerUtils'

type Props = { setActivePage: (page: string) => void }
type ReviewEntry = { question: any; index: number }

export default function Review({ setActivePage }: Props) {
  const [result] = useState<any>(() => {
    const data = localStorage.getItem('lastTestResult')
    return data ? JSON.parse(data) : null
  })
  const [activeSubject, setActiveSubject] = useState(() => {
  const saved = sessionStorage.getItem('reviewSubject')
  sessionStorage.removeItem('reviewSubject')
  return saved || ''
})
  const [highlightedIndex, setHighlightedIndex] = useState<number | null>(null)
  const [questionPickerOpen, setQuestionPickerOpen] = useState(false)
  const [selectedQuestionIndex, setSelectedQuestionIndex] = useState(0)

  if (!result) return <div className="review-page review-loading">Loading review...</div>

  const questions = Array.isArray(result.questions)
    ? result.questions
    : Array.from({ length: Number(result.total) || 0 }, (_, i) => ({
        id: i + 1,
        question: `Question ${i + 1}`,
        options: ['Option A', 'Option B', 'Option C', 'Option D'],
        correct: 0,
        explanation: '',
      }))

  const subjectGroups = new Map<string, ReviewEntry[]>()
  questions.forEach((question: any, index: number) => {
    const subject = String(question?.subject || result.subjects?.[0] || result.subject || 'Other').trim() || 'Other'
    const entries = subjectGroups.get(subject) || []
    entries.push({ question, index })
    subjectGroups.set(subject, entries)
  })

  const configuredSubjects = Array.isArray(result.subjects)
    ? result.subjects.map((subject: unknown) => typeof subject === 'string' ? subject.trim() : '').filter(Boolean)
    : []
  const subjectNames = [
    ...configuredSubjects.filter((subject: string) => subjectGroups.has(subject)),
    ...Array.from(subjectGroups.keys()).filter(subject => !configuredSubjects.includes(subject)),
  ]
  const selectedSubject = subjectNames.includes(activeSubject) ? activeSubject : subjectNames[0] || ''
  const visibleEntries = selectedSubject ? subjectGroups.get(selectedSubject) || [] : []

  useEffect(() => {
    setHighlightedIndex(null)
    setSelectedQuestionIndex(0)
    setQuestionPickerOpen(false)
  }, [selectedSubject])

  useEffect(() => {
    if (!questionPickerOpen) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setQuestionPickerOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [questionPickerOpen])

  useEffect(() => {
    if (highlightedIndex === null) return
    const timeoutId = window.setTimeout(() => setHighlightedIndex(null), 1800)
    return () => window.clearTimeout(timeoutId)
  }, [highlightedIndex])

  const goToQuestion = (subjectIndex: number) => {
    const entry = visibleEntries[subjectIndex]
    if (!entry) return
    setSelectedQuestionIndex(subjectIndex)
    setQuestionPickerOpen(false)
    setHighlightedIndex(entry.index)
    window.requestAnimationFrame(() => {
      document.getElementById(`review-question-${entry.index}`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      })
    })
  }

  const getAnswerState = ({ question, index }: ReviewEntry) => {
    const options = Array.isArray(question?.options) ? question.options : []
    const userAnswer = toAnswerIndex(result.answers?.[index])
    const correctAnswer = toAnswerIndex(question?.correct ?? question?.answer ?? result.correctAnswers?.[index])
    const hasCorrectAnswer = correctAnswer >= 0 && correctAnswer < options.length
    const hasUserAnswer = userAnswer >= 0 && userAnswer < options.length
    return {
      options,
      userAnswer,
      correctAnswer,
      hasCorrectAnswer,
      hasUserAnswer,
      isCorrect: hasCorrectAnswer && hasUserAnswer && userAnswer === correctAnswer,
    }
  }

  return (
    <div className="review-page">
      <header className="review-header">
        <button className="review-back-btn" type="button" onClick={() => setActivePage('result')} aria-label="Back to results">
          <BackChevron size={19} />
        </button>
        <h1>Review Answers</h1>
      </header>

      <div className="review-controls">
        <nav className="review-subject-tabs" aria-label="Filter answers by subject">
          {subjectNames.map(subject => (
            <button
              type="button"
              key={subject}
              className={`review-subject-tab ${selectedSubject === subject ? 'active' : ''}`}
              onClick={() => setActiveSubject(subject)}
              aria-pressed={selectedSubject === subject}
            >
              {subject}
            </button>
          ))}
        </nav>

      </div>

      <main className="review-list">
        {[selectedSubject].filter(Boolean).map(subject => {
          const entries = subjectGroups.get(subject) || []
          const correctCount = entries.reduce((total, entry) => total + (getAnswerState(entry).isCorrect ? 1 : 0), 0)
          return (
            <section className="review-subject-group" key={subject} aria-label={`${subject} answers`}>
              <div className="review-subject-heading">
                {(() => { const SubjectIcon = getSubjectIcon(subject); return <SubjectIcon className="review-subject-icon" size={40} aria-hidden="true" /> })()}
                <h2>{subject}</h2>
                <span className="review-subject-score"><strong>{correctCount}</strong>/{entries.length} Correct</span>
              </div>

              {entries.map((entry, subjectIndex) => {
                const { question, index } = entry
                const {
                  options,
                  userAnswer,
                  correctAnswer,
                  hasCorrectAnswer,
                  hasUserAnswer,
                  isCorrect,
                } = getAnswerState(entry)

                return (
                  <article
                    id={`review-question-${index}`}
                    className={`review-card ${highlightedIndex === index ? 'review-card-highlighted' : ''}`}
                    key={question.id ?? index}
                  >
                    <div className="review-q-header">
                      <h3>Question {subjectIndex + 1}</h3>
                      <div className="review-q-actions">
                        {visibleEntries.length > 0 && (
                          <button
                            type="button"
                            className="review-go-to-trigger"
                            onClick={() => {
                              setSelectedQuestionIndex(subjectIndex)
                              setQuestionPickerOpen(true)
                            }}
                            aria-haspopup="dialog"
                            aria-expanded={questionPickerOpen}
                            aria-label="Open question navigation"
                          >
                            <LayoutGrid size={16} aria-hidden="true" />
                            <span>Go To</span>
                            <ChevronDown size={15} aria-hidden="true" />
                          </button>
                        )}
                        <span className={`review-status ${!hasCorrectAnswer ? 'unavailable' : isCorrect ? 'correct' : 'wrong'}`}>
                          {!hasCorrectAnswer ? 'Answer unavailable' : isCorrect ? 'Correct' : 'Wrong'}
                        </span>
                      </div>
                    </div>
                    <p className="review-q-text">{question.question}</p>
                    {(question.imageUrl || question.image_url) && (
                      <QuestionImage
                        key={question.imageUrl || question.image_url}
                        className="review-question-image"
                        imageUrl={question.imageUrl || question.image_url}
                      />
                    )}
                    <div className="review-options">
                      {options.map((option: string, optionIndex: number) => {
                        const isCorrectOption = hasCorrectAnswer && optionIndex === correctAnswer
                        const isWrongOption = hasUserAnswer && optionIndex === userAnswer && optionIndex !== correctAnswer
                        return (
                          <div
                            key={optionIndex}
                            className={`review-option ${isCorrectOption ? 'correct-answer' : ''} ${isWrongOption ? 'wrong-answer' : ''}`}
                          >
                            <span className="opt-label">{answerLetter(optionIndex)}.</span>
                            <span>{option}</span>
                          </div>
                        )
                      })}
                    </div>
                    <p className="review-answer-line">
                      <strong>Your answer:</strong>{' '}
                      <span className={hasUserAnswer ? (isCorrect ? 'answer-correct' : 'answer-wrong') : 'answer-unanswered'}>
                        {hasUserAnswer ? `${answerLetter(userAnswer)}. ${options[userAnswer]}` : 'Not answered'}
                      </span>
                    </p>
                    {question.explanation && (
                      <div className="review-explanation">
                        <p><strong>Correct answer:</strong> {hasCorrectAnswer ? `${answerLetter(correctAnswer)}. ${options[correctAnswer]}` : 'Unavailable'}</p>
                        <p><strong>Explanation:</strong> {question.explanation}</p>
                      </div>
                    )}
                    {!question.explanation && (
                      <p className="review-answer-line review-correct-answer">
                        <strong>Correct answer:</strong>{' '}
                        {hasCorrectAnswer ? `${answerLetter(correctAnswer)}. ${options[correctAnswer]}` : 'Unavailable'}
                      </p>
                    )}
                  </article>
                )
              })}
            </section>
          )
        })}
      </main>

      {questionPickerOpen && (
        <div className="review-question-picker-backdrop" onMouseDown={event => {
          if (event.target === event.currentTarget) setQuestionPickerOpen(false)
        }}>
          <section
            className="review-question-picker"
            role="dialog"
            aria-modal="true"
            aria-labelledby="review-question-picker-title"
          >
            <header className="review-question-picker-header">
              <h2 id="review-question-picker-title">
                <LayoutGrid size={19} aria-hidden="true" />
                Go To Question
              </h2>
              <button type="button" className="review-picker-icon-btn" onClick={() => setQuestionPickerOpen(false)} aria-label="Close question navigation">
                <X size={21} />
              </button>
            </header>
            <div className="review-question-number-grid" aria-label={`${selectedSubject} questions`}>
              {visibleEntries.map((_, subjectIndex) => (
                <button
                  type="button"
                  key={subjectIndex}
                  className={`review-question-number${selectedQuestionIndex === subjectIndex ? ' active' : ''}`}
                  aria-label={`Go to question ${subjectIndex + 1}`}
                  aria-current={selectedQuestionIndex === subjectIndex ? 'true' : undefined}
                  onClick={() => goToQuestion(subjectIndex)}
                >
                  {subjectIndex + 1}
                </button>
              ))}
            </div>
            <button type="button" className="review-question-picker-close" onClick={() => setQuestionPickerOpen(false)}>
              Close
            </button>
          </section>
        </div>
      )}

      <div className="review-footer">
        <button className="btn-ghost" onClick={() => setActivePage('practiceHistory')}>View History</button>
      </div>
    </div>
  )
}
