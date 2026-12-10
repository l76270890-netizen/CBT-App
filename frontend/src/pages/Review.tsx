import { useEffect, useState } from 'react'
import { ArrowLeft, BookOpen } from 'lucide-react'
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
  }, [selectedSubject])

  useEffect(() => {
    if (highlightedIndex === null) return
    const timeoutId = window.setTimeout(() => setHighlightedIndex(null), 1800)
    return () => window.clearTimeout(timeoutId)
  }, [highlightedIndex])

  const goToQuestion = (subjectIndex: number) => {
    const entry = visibleEntries[subjectIndex]
    if (!entry) return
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
          <ArrowLeft size={22} />
        </button>
        <h1>Review Answers</h1>
      </header>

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

      {selectedSubject && visibleEntries.length > 0 && (
        <div className="review-go-to-row">
          <label htmlFor="review-go-to-question">Go To Question</label>
          <select
            id="review-go-to-question"
            className="review-go-to-select"
            value=""
            onChange={event => {
              if (event.target.value !== '') goToQuestion(Number(event.target.value))
            }}
            aria-label="Go to a question"
          >
            <option value="" disabled>Select question</option>
            {visibleEntries.map((_, subjectIndex) => (
              <option key={subjectIndex} value={subjectIndex}>
                Question {subjectIndex + 1}
              </option>
            ))}
          </select>
        </div>
      )}

      <main className="review-list">
        {[selectedSubject].filter(Boolean).map(subject => {
          const entries = subjectGroups.get(subject) || []
          const correctCount = entries.reduce((total, entry) => total + (getAnswerState(entry).isCorrect ? 1 : 0), 0)
          return (
            <section className="review-subject-group" key={subject} aria-label={`${subject} answers`}>
              <div className="review-subject-heading">
                <BookOpen className="review-subject-icon" size={40} aria-hidden="true" />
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
                      <span className={`review-status ${!hasCorrectAnswer ? 'unavailable' : isCorrect ? 'correct' : 'wrong'}`}>
                        {!hasCorrectAnswer ? 'Answer unavailable' : isCorrect ? 'Correct' : 'Wrong'}
                      </span>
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

      <div className="review-footer">
        <button className="btn-ghost" onClick={() => setActivePage('practiceHistory')}>View History</button>
      </div>
    </div>
  )
}
