import { useState, useMemo, useEffect, useRef } from 'react'
import { ArrowRight, Clock, Timer, BookCheck, GraduationCap, Check, Download, Grid3X3, Pencil, ChevronDown, Layers, X } from 'lucide-react'
import BackChevron from '../components/BackChevron'
import type { TestConfigType } from '../types'
import { downloadQuestionsForTest, loadCachedQuestions } from '../offline/questions'
import { getAllQuestions } from '../offline/indexedDB'
import { apiRequest } from '../api'
import './TestConfig.css'

type Props = {
  setActivePage: (page: string) => void
  testConfig: TestConfigType
  setTestConfig: (config: TestConfigType) => void
  selectedExam?: any
}

type SubjectLike = { subject?: string; name?: string; questions?: number; years?: string; required?: boolean; questionsByYear?: Record<string, number> } | string

const subjectName = (s: SubjectLike) => (typeof s === 'string' ? s : s?.subject || s?.name || '')
const hasYearAvailability = (subjects: SubjectLike[]) =>
  subjects.some(s => typeof s === 'object' && s?.questionsByYear && Object.keys(s.questionsByYear).length > 0)

export default function TestConfig({ setActivePage, testConfig, setTestConfig, selectedExam }: Props) {
  const [mode, setMode] = useState<'exam' | 'practice'>(testConfig.mode)
  const [difficulty, setDifficulty] = useState(testConfig.difficulty || 'General')
  const [topic, setTopic] = useState(testConfig.topic || 'All Topics')
  const [topicSubject, setTopicSubject] = useState(testConfig.topicSubject || testConfig.subject || testConfig.selectedSubject || '')
  const [topicFocusActive, setTopicFocusActive] = useState(!!testConfig.topicFocus)
  const [topicCounts, setTopicCounts] = useState<Record<string, number>>({})
  const [topicLoading, setTopicLoading] = useState(false)
  const [topicLoadError, setTopicLoadError] = useState('')
  const [topicSheetOpen, setTopicSheetOpen] = useState(false)
  const [topicSheetExpanded, setTopicSheetExpanded] = useState(false)
  const [year, setYear] = useState<string>(testConfig.year || '')
  const [randomMix, setRandomMix] = useState(!!testConfig.randomMix)
  const [duration, setDuration] = useState<number>(testConfig.duration || 60)
  const [questionCount, setQuestionCount] = useState<number>(testConfig.questionCount || 0)
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState('')
  const [closing, setClosing] = useState(false)
  const yearAdjustedRef = useRef<string>('')
  const closeTimerRef = useRef<number | null>(null)
  const topicDragStartRef = useRef<{ y: number; expanded: boolean } | null>(null)

  useEffect(() => () => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
  }, [])

  const closeSheet = () => {
    if (closing) return
    setClosing(true)
    closeTimerRef.current = window.setTimeout(() => setActivePage('subjects'), 220)
  }

  const allSubjects = (testConfig.subjects || []) as SubjectLike[]
  const availabilityKnown = hasYearAvailability(allSubjects)
  const isJambFlow = !!(testConfig.jambFlow || (String(testConfig.examType || '').toUpperCase() === 'JAMB' && (testConfig as any).jambLockedSelection))
  // CBT/BECE always carry their full set of four subjects, even if one of them
  // has no questions in the currently selected year.
  const isCbtFlow = ['CBT', 'BECE'].includes(String(testConfig.examType || '').toUpperCase())
  const lockedSubject = isJambFlow ? (subjectName((testConfig.subjects?.[0] || '') as SubjectLike) || (testConfig as any).subject || (testConfig as any).selectedSubject || '') : ''
  const lockedYearLabel = isJambFlow ? ((testConfig as any).yearRangeLabel || (typeof testConfig.subjects?.[0] === 'object' ? String((testConfig.subjects?.[0] as any)?.years || '') : '') || String(testConfig.year || '').split(',').join('\u2013')) : ''

  const availableYearNumbers = useMemo(() => {
    const set = new Set<number>()
    for (const s of allSubjects) {
      if (typeof s !== 'object' || !s?.questionsByYear) continue
      for (const [y, c] of Object.entries(s.questionsByYear)) {
        const n = Number(y)
        if (Number.isFinite(n) && Number(c) > 0) set.add(n)
      }
    }
    return Array.from(set).sort((a, b) => a - b)
  }, [allSubjects])

  // One option per available year — never merged into ranges.
  const yearOptions = useMemo(
    () => availableYearNumbers.map(y => ({ label: `${y}`, value: `${y}`, years: [y] })),
    [availableYearNumbers],
  );

  const effectiveYear = useMemo(() => {
    if (randomMix) return 'All'
    if (!yearOptions.length) return year
    if (yearOptions.some(o => o.value === year)) return year
    const n = Number(String(year).split(/[,\u2013-]/)[0])
    if (Number.isFinite(n)) {
      const match = yearOptions.find(o => o.years.includes(n))
      if (match) return match.value
    }
    return yearOptions[0].value
  }, [yearOptions, year, randomMix])

  const selectedYearNumbers = useMemo(() => {
    const opt = yearOptions.find(o => o.value === effectiveYear)
    if (opt) return opt.years
    return effectiveYear ? effectiveYear.split(',').map(v => Number(v.trim())).filter(v => Number.isFinite(v)) : []
  }, [yearOptions, effectiveYear])

  const subjectsForYear = useMemo(() => {
    if (!selectedYearNumbers.length) {
      return allSubjects.map(s => {
        const name = subjectName(s)
        const base = typeof s === 'object' && s ? s : {}
        const qby = (base as any).questionsByYear || {}
        const hasBreakdown = Object.values(qby).some(c => Number(c) > 0)
        const count = hasBreakdown
          ? randomMix ? Object.values(qby as Record<string, number>).reduce((sum, value) => sum + (Number(value) || 0), 0) : 0
          : (Number((base as any).questions) || 0)
        return {
          subject: name,
          questions: count,
          years: randomMix ? 'All years' : hasBreakdown ? '' : String((base as any).years || ''),
          required: !!(base as any).required || name.toLowerCase().includes('english'),
          questionsByYear: qby,
        }
      }).filter(s => s.subject && s.questions > 0)
    }
    return allSubjects.map(s => {
      const name = subjectName(s)
      const base = typeof s === 'object' && s ? s : {}
      const qby = (base as any).questionsByYear || {}
      const count = selectedYearNumbers.reduce((sum, y) => sum + (Number(qby[String(y)]) || 0), 0)
      const yearsLabel = selectedYearNumbers.length === 2 ? `${selectedYearNumbers[0]}\u2013${selectedYearNumbers[1]}` : `${selectedYearNumbers[0] || ''}`
      return {
        subject: name,
        questions: count,
        years: yearsLabel,
        required: !!(base as any).required || name.toLowerCase().includes('english'),
        questionsByYear: qby,
      }
    }).filter(s => s.subject && s.questions > 0)
  }, [allSubjects, effectiveYear, randomMix, selectedYearNumbers])

  const totalQuestions = subjectsForYear.reduce((sum, s) => sum + (s.questions || 0), 0)
  const topicSubjectName = isJambFlow
    ? lockedSubject || subjectName((testConfig.subjects?.[0] || '') as SubjectLike)
    : (topicFocusActive || topic !== 'All Topics') && subjectsForYear.some(s => s.subject.toLowerCase() === topicSubject.toLowerCase())
      ? topicSubject
      : subjectsForYear[0]?.subject || ''
  const topicSubjectQuestionTotal = subjectsForYear.find(s => s.subject.toLowerCase() === topicSubjectName.toLowerCase())?.questions || 0
  const topicQuestionTotal = topic === 'All Topics'
    ? topicFocusActive ? topicSubjectQuestionTotal : totalQuestions
    : (topicCounts[topic] || 0)
  const isTopicFocused = topicFocusActive || topic !== 'All Topics'
  const focusedSubjects = !isTopicFocused
    ? subjectsForYear
    : subjectsForYear
      .filter(subject => subject.subject.toLowerCase() === topicSubjectName.toLowerCase())
      .map(subject => ({ ...subject, questions: topicQuestionTotal }))
  const focusedTotalQuestions = topic === 'All Topics' && !topicFocusActive ? totalQuestions : topicQuestionTotal
  const recommendedDuration = Math.max(1, Math.ceil((focusedTotalQuestions || 0) * 1.2) || 60)
  const jambTotal = focusedTotalQuestions

  const QUESTION_COUNT_OPTIONS = [15, 40, 50] as const
  const effectiveQuestionCount = questionCount || jambTotal || 0
  const countExceedsBank = effectiveQuestionCount > 0 && jambTotal > 0 && effectiveQuestionCount > jambTotal
  const effectiveDuration = countExceedsBank ? recommendedDuration : duration

  useEffect(() => {
    if (topicFocusActive && subjectsForYear.length && !subjectsForYear.some(subject => subject.subject.toLowerCase() === topicSubject.toLowerCase())) {
      setTopicFocusActive(false)
      setTopicSubject('')
      setTopic('All Topics')
    } else if (topicFocusActive && topicSubject && topicSubject.toLowerCase() !== topicSubjectName.toLowerCase()) {
      setTopicSubject(topicSubjectName)
      setTopic('All Topics')
    }
  }, [topicFocusActive, topicSubject, topicSubjectName, subjectsForYear])

  useEffect(() => {
    let cancelled = false
    const loadTopics = async () => {
      if (!topicSubjectName) {
        setTopicCounts({})
        setTopicLoading(false)
        return
      }

      setTopicLoading(true)
      setTopicLoadError('')
      const questionsById = new Map<string, { id: string | number; subject: string; topic?: string; year?: number }>()
      const addQuestion = (question: { id: string | number; subject: string; topic?: string; year?: number }) => {
        if (!question.subject || question.subject.toLowerCase() !== topicSubjectName.toLowerCase()) return
        if (selectedYearNumbers.length && (!question.year || !selectedYearNumbers.includes(Number(question.year)))) return
        questionsById.set(String(question.id), question)
      }

      try {
        const [examCached, indexedCached] = await Promise.all([
          testConfig.examId
            ? loadCachedQuestions(String(testConfig.examId), [topicSubjectName], effectiveYear).catch(() => [])
            : Promise.resolve([]),
          getAllQuestions().catch(() => []),
        ])
        const cachedQuestions = testConfig.examId ? examCached : indexedCached
        cachedQuestions.forEach(question => addQuestion({
          id: question.id,
          subject: question.subject,
          topic: question.topic,
          year: question.year,
        }))
      } catch (error) {
        console.warn('Could not load cached topics', error)
      }

      if (navigator.onLine && testConfig.examId) {
        try {
          const query = new URLSearchParams({
            examId: String(testConfig.examId),
            subject: topicSubjectName,
          })
          if (effectiveYear && !/^all( years)?$/i.test(effectiveYear)) query.set('year', effectiveYear)
          const payload = await apiRequest<unknown>(`/api/questions?${query.toString()}`)
          const rows = Array.isArray(payload)
            ? payload
            : Array.isArray((payload as { questions?: unknown[] } | null)?.questions)
              ? (payload as { questions: unknown[] }).questions
              : []
          questionsById.clear()
          rows.forEach((value: unknown) => {
            if (!value || typeof value !== 'object') return
            const row = value as { id?: string | number; subject?: string; topic?: string; year?: number | string; question?: string }
            if (row.id === undefined || !row.subject) return
            addQuestion({
              id: row.id,
              subject: row.subject,
              topic: row.topic,
              year: Number(row.year) || undefined,
            })
          })
        } catch {
          if (!questionsById.size) {
            setTopicLoadError('Could not load topics.')
          }
        }
      }

      if (cancelled) return
      const counts: Record<string, number> = {}
      questionsById.forEach(question => {
        const name = String(question.topic || '').trim()
        if (name && name.toLowerCase() !== 'all topics') {
          counts[name] = (counts[name] || 0) + 1
        }
      })
      setTopicCounts(counts)
      setTopicLoading(false)
    }

    void loadTopics()
    return () => { cancelled = true }
  }, [topicSubjectName, testConfig.examId, effectiveYear, selectedYearNumbers])

  useEffect(() => {
    if (questionCount > 0 && jambTotal > 0 && questionCount > jambTotal) setQuestionCount(0)
  }, [questionCount, jambTotal])

  useEffect(() => {
    if (!topicSheetOpen) {
      setTopicSheetExpanded(false)
      return
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTopicSheetOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [topicSheetOpen])

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !topicSheetOpen) setActivePage('subjects')
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [setActivePage, topicSheetOpen])

  useEffect(() => {
    if (effectiveYear !== year) setYear(effectiveYear)
  }, [effectiveYear, year])

  // When year (availability context) changes, auto-adjust duration to fit available questions.
  useEffect(() => {
    if (!availabilityKnown) return
    if (yearAdjustedRef.current === effectiveYear) return
    yearAdjustedRef.current = effectiveYear
    if (totalQuestions > 0) setDuration(recommendedDuration)
  }, [effectiveYear, availabilityKnown, totalQuestions, recommendedDuration])

  // Keep config in sync so downstream steps (instructions/test) use year-filtered subjects/counts.
  useEffect(() => {
    const nextYear = effectiveYear || year
    const nextSubjects = subjectsForYear
    const nextTotal = totalQuestions
    const subjectsChanged =
      (nextSubjects || []).length !== (testConfig.subjects || []).length ||
      (nextSubjects || []).some((s: any, i: number) => subjectName((testConfig.subjects || [])[i] as any) !== subjectName(s) || Number(((testConfig.subjects || [])[i] as any)?.questions) !== Number(s?.questions))
    const shouldUpdate =
      subjectsChanged ||
      testConfig.year !== nextYear ||
      testConfig.randomMix !== randomMix ||
      testConfig.totalQuestions !== nextTotal ||
      testConfig.questionCount !== questionCount ||
      testConfig.duration !== effectiveDuration ||
      testConfig.mode !== mode ||
      testConfig.difficulty !== difficulty ||
      testConfig.topic !== topic ||
      testConfig.topicSubject !== topicSubjectName ||
      testConfig.topicFocus !== topicFocusActive ||
      testConfig.showAnswers !== (mode === 'practice')
    if (!shouldUpdate) return
    setTestConfig({
      ...testConfig,
      subjects: nextSubjects,
      year: nextYear,
      randomMix,
      totalQuestions: nextTotal,
      questionCount,
      duration: effectiveDuration,
      mode,
      difficulty,
      topic,
      topicSubject: topicSubjectName,
      topicFocus: topicFocusActive,
      showAnswers: mode === 'practice',
      fromStudy: mode === 'practice' ? !!testConfig.fromStudy : false,
      examId: selectedExam?.id || testConfig.examId || testConfig.customExamId || '',
      examTitle: selectedExam?.title || testConfig.examTitle || testConfig.customTitle || '',
      subject: isJambFlow ? (lockedSubject || (testConfig as any).subject) : (testConfig as any).subject,
      selectedSubject: isJambFlow ? (lockedSubject || (testConfig as any).selectedSubject) : (testConfig as any).selectedSubject,
    })
  }, [subjectsForYear, effectiveYear, totalQuestions, questionCount, effectiveDuration, duration, mode, difficulty, topic, topicSubjectName, topicFocusActive, randomMix, selectedExam, year, lockedSubject, testConfig.year, testConfig.randomMix, testConfig.totalQuestions, testConfig.subjects, testConfig.topicSubject, testConfig.topicFocus])

  const timePerQuestion = useMemo(() => {
    const total = effectiveQuestionCount || jambTotal
    if (!total) return 0
    return (effectiveDuration * 60 / total).toFixed(0)
  }, [effectiveDuration, effectiveQuestionCount, jambTotal])

  const handleYearChange = (nextYear: string) => {
    yearAdjustedRef.current = ''
    setRandomMix(nextYear === 'All')
    setYear(nextYear)
  }

  const handleTopicSelect = (nextTopic: string) => {
    setTopic(nextTopic)
    setTopicSubject(topicSubjectName)
    setTopicFocusActive(true)
    setTopicSheetOpen(false)
  }

  const handleTopicDragStart = (event: React.PointerEvent<HTMLDivElement>) => {
    topicDragStartRef.current = { y: event.clientY, expanded: topicSheetExpanded }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const handleTopicDragEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    const dragStart = topicDragStartRef.current
    topicDragStartRef.current = null
    if (!dragStart) return
    const distance = event.clientY - dragStart.y
    if (distance < -40) setTopicSheetExpanded(true)
    else if (distance > 55) {
      if (dragStart.expanded) setTopicSheetExpanded(false)
      else setTopicSheetOpen(false)
    }
  }

  const handleContinue = () => {
    const nextSubjects = focusedSubjects
    const nextTotal = focusedTotalQuestions
    if (!nextSubjects.length || nextTotal <= 0 || isTopicFocused && topicLoading) return
    const finalConfig: TestConfigType = {
      ...testConfig,
      mode,
      duration: effectiveDuration,
      year: effectiveYear || year,
      randomMix,
      difficulty,
      topic,
      topicSubject: topicSubjectName,
      topicFocus: topicFocusActive,
      showAnswers: mode === 'practice',
      fromStudy: mode === 'practice' ? !!testConfig.fromStudy : false,
      examId: selectedExam?.id || testConfig.examId || testConfig.customExamId || '',
      examTitle: selectedExam?.title || testConfig.examTitle || testConfig.customExamId || '',
      subjects: nextSubjects,
      totalQuestions: nextTotal,
      questionCount,
      subject: isJambFlow ? (lockedSubject || (testConfig as any).subject) : (testConfig as any).subject,
      selectedSubject: isJambFlow ? (lockedSubject || (testConfig as any).selectedSubject) : (testConfig as any).selectedSubject,
      yearRangeLabel: isJambFlow ? ((testConfig as any).yearRangeLabel || lockedYearLabel) : (testConfig as any).yearRangeLabel,
      years: isJambFlow ? (testConfig as any).years : (testConfig as any).years,
      jambFlow: testConfig.jambFlow,
      jambLockedSelection: testConfig.jambLockedSelection,
    }
    setTestConfig(finalConfig)
    setActivePage('test')
  }

  const handleDownload = async () => {
    const offlineConfig: TestConfigType = {
      ...testConfig,
      examId: selectedExam?.id || testConfig.examId || testConfig.customExamId || '',
      subjects: subjectsForYear,
      totalQuestions: totalQuestions,
      questionCount,
      year: effectiveYear || year,
      randomMix,
      duration: effectiveDuration,
      mode,
      difficulty,
      topic,
      topicSubject: topicSubjectName,
      topicFocus: topicFocusActive,
    }
    setDownloading(true)
    setDownloadError('')
    try {
      await downloadQuestionsForTest(offlineConfig)
    } catch {
      setDownloadError('Could not save this question pack.')
    } finally {
      setDownloading(false)
    }
  }

  const selectedSubjectNames = subjectsForYear.map(s => s.subject).filter(Boolean)
  const mobileSubjectTitle = isJambFlow
    ? lockedSubject || testConfig.examType || 'Exam'
    : selectedSubjectNames[0] || testConfig.examType || 'Exam'
  const hasQuestionYearData = allSubjects.some(s => typeof s === 'object' && s?.questionsByYear && Object.keys(s.questionsByYear || {}).length > 0)
  const noAvailable =
    ((hasQuestionYearData || availabilityKnown) && (!yearOptions.length || !subjectsForYear.length || totalQuestions <= 0)) ||
    (isTopicFocused && !topicLoading && focusedTotalQuestions <= 0)

  return (
    <div className="config-page">
      <div
        className={`mobile-config-overlay${closing ? ' closing' : ''}`}
        onClick={event => {
          if (event.target === event.currentTarget) closeSheet()
        }}
      >
        <section className="mobile-config-sheet" role="dialog" aria-modal="true" aria-labelledby="mobile-config-title">
          <div className="mobile-sheet-handle" aria-hidden="true"><span /></div>
          <header className="mobile-config-header">
            <button className="back-circle1" onClick={() => setActivePage('subjects')} aria-label="Back to subjects"><BackChevron size={18}/></button>
            <div>
              <h1 id="mobile-config-title">{mobileSubjectTitle}</h1>
              <p>Set up your {mode === 'exam' ? 'exam' : 'practice'}</p>
            </div>
          </header>

          <div className="mobile-config-content">
            <section className="mobile-config-section mobile-year-section">
              <label htmlFor="mobile-question-year">Question Year</label>
              {isJambFlow ? (
                <div className="mobile-year-control">
      <select
         id="mobile-question-year"
         className="mobile-year-select"
         value={effectiveYear || ''}
         onChange={event => handleYearChange(event.target.value)}
         disabled={!yearOptions.length}
      >
         <option value="" disabled>Select a year</option>
         {yearOptions.length
            ? yearOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)
            : <option value="">No available years</option>}
      </select>
      <span className="mobile-year-edit" aria-hidden="true"><Pencil size={18} /> Edit</span>
   </div>
              ) : (
                <div className="mobile-year-control">
<select
   id="mobile-question-year"
   className="mobile-year-select"
   value={effectiveYear || ''}
    onChange={event => handleYearChange(event.target.value)}
   disabled={!yearOptions.length}
>
   <option value="" disabled>Select a year</option>
   {yearOptions.length
      ? yearOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)
      : <option value="">No available years</option>}
</select>
                  <span className="mobile-year-edit" aria-hidden="true"><Pencil size={18} /> Edit</span>
                </div>
              )}
            </section>

            <section className="mobile-config-section">
              <h2>Number of questions</h2>
              <div className="mobile-choice-grid mobile-question-grid">
                {[15, 30, 40, 50].map(count => {
                  const disabled = (isTopicFocused && topicLoading) || (jambTotal > 0 && count > jambTotal)
                  return (
                    <button
                      type="button"
                      key={count}
                      className={`mobile-choice ${questionCount === count ? 'active' : ''}`}
                      onClick={() => setQuestionCount(questionCount === count ? 0 : count)}
                      disabled={disabled}
                      aria-pressed={questionCount === count}
                    >
                      {count}
                    </button>
                  )
                })}
              </div>
              <p className="mobile-config-hint">
                {questionCount ? `${effectiveQuestionCount} questions selected` : `All ${jambTotal || 0} available questions`}
              </p>
              {countExceedsBank && <p className="mobile-config-error">Only {jambTotal} questions are available. Choose fewer questions or select more subjects.</p>}
            </section>

            <section className="mobile-config-section">
              <h2>Test duration</h2>
              <div className="mobile-choice-grid mobile-duration-grid">
                {[5, 15, 30, 45, 60].map(minutes => (
                  <button
                    type="button"
                    key={minutes}
                    className={`mobile-choice ${duration === minutes ? 'active' : ''}`}
                    onClick={() => setDuration(minutes)}
                    aria-pressed={duration === minutes}
                  >
                    {minutes === 60 ? '1 hour' : `${minutes} min`}
                  </button>
                ))}
              </div>
            </section>

            <section className="mobile-config-section">
              <button
                type="button"
                className="focus-btn topic-picker-launch"
                aria-label={`Focus on a topic. Current selection: ${topic}`}
                aria-haspopup="dialog"
                onClick={() => setTopicSheetOpen(true)}
              >
                Focus on a topic
                <span>{topic} · {topicLoading ? 'Loading topics' : `${focusedTotalQuestions} questions`}</span>
              </button>
            </section>

            {noAvailable && <p className="mobile-config-error" role="alert">No questions are available for the selected subjects in any year. Go back and choose different subjects.</p>}

            <details className="mobile-advanced-settings">
              <summary>More settings</summary>
              <div className="mobile-advanced-content">
                <div className="config-card">
                  <h3>Choose practise mode</h3>
                  <div className="mode-options">
                    <button className={`mode-option ${mode === 'exam' ? 'active' : ''}`} onClick={() => setMode('exam')}>
                      <div className="mode-icon"><Timer size={18}/></div><div className="mode-text"><span>Exam Mode</span><p>Timed, graded like real exam</p></div><div className="radio">{mode === 'exam' && <div className="radio-inner"></div>}</div>
                    </button>
                    <button className={`mode-option ${mode === 'practice' ? 'active' : ''}`} onClick={() => setMode('practice')}>
                      <div className="mode-icon"><BookCheck size={18}/></div><div className="mode-text"><span>Study Mode</span><p>See answers instantly</p></div><div className="radio">{mode === 'practice' && <div className="radio-inner"></div>}</div>
                    </button>
                  </div>
                </div>
              </div>
            </details>
          </div>

          <footer className="mobile-config-footer">
            <div className="mobile-config-summary">{effectiveQuestionCount || jambTotal || 0} questions <span>·</span> {effectiveDuration} min</div>
            <button className="mobile-start-btn" onClick={handleContinue} disabled={noAvailable || !focusedSubjects.length || focusedTotalQuestions <= 0 || isTopicFocused && topicLoading}>
              <Check size={18}/> {mode === 'exam' ? 'Start exam' : 'Start practice'}
            </button>
          </footer>
        </section>
      </div>

      <div className="desktop-config-overlay" onClick={event => {
        if (event.target === event.currentTarget) setActivePage('subjects')
      }}>
      <section className="desktop-config-layout" role="dialog" aria-modal="true" aria-labelledby="desktop-config-title">
      <header className="config-header">
        <div className="config-header-copy">
          <div className="config-title-row">
            <h1 id="desktop-config-title">Configure {mobileSubjectTitle} {mode === 'exam' ? 'Exam' : 'Practice'}</h1>
            <span className="config-step-badge">Step 2 of 3</span>
          </div>
          <p>{effectiveQuestionCount || 0} questions · {effectiveDuration} mins</p>
        </div>
        <button type="button" className="config-close-btn" onClick={() => setActivePage('subjects')} aria-label="Close configuration"><X size={19}/></button>
      </header>

      <div className="config-card desktop-year-card">
        <h3>Question Year</h3>
        <div className="desktop-year-options">
          {yearOptions.slice().reverse().map(option => (
            <button type="button" key={option.value} className={`desktop-year-option${effectiveYear === option.value ? ' active' : ''}`} onClick={() => handleYearChange(option.value)} aria-pressed={effectiveYear === option.value}>
              {option.label}
            </button>
          ))}
          {yearOptions.length > 1 && (
            <button type="button" className={`desktop-year-option${effectiveYear === 'All' ? ' active' : ''}`} onClick={() => handleYearChange('All')} aria-pressed={effectiveYear === 'All'}>
              Random Mix
            </button>
          )}
          {!yearOptions.length && <span className="desktop-year-empty">No question years available</span>}
        </div>
      </div>

      <div className="config-card">
        <h3>Practice Mode</h3>
        <div className="mode-options">
          <button className={`mode-option ${mode === 'practice' ? 'active' : ''}`} onClick={() => setMode('practice')}>
            <div className="mode-icon"><BookCheck size={18}/></div><div className="mode-text"><span>Study Mode</span><p>Instant answers & explanations</p></div><div className="radio">{mode === 'practice' && <div className="radio-inner"></div>}</div>
          </button>
          <button className={`mode-option ${mode === 'exam' ? 'active' : ''}`} onClick={() => setMode('exam')}>
            <div className="mode-icon"><Timer size={18}/></div><div className="mode-text"><span>Exam Mode</span><p>Timed test with score review</p></div><div className="radio">{mode === 'exam' && <div className="radio-inner"></div>}</div>
          </button>
        </div>
      </div>

      <div className="config-card">
        <h3><Grid3X3 size={14}/> Number of Questions</h3>
        <div className="count-options">
          {QUESTION_COUNT_OPTIONS.map(n => {
            const disabled = (isTopicFocused && topicLoading) || (jambTotal > 0 && n > jambTotal)
            return (
              <button key={n} className={`count-option ${questionCount === n ? 'active' : ''} ${disabled ? 'disabled' : ''}`} onClick={() => setQuestionCount(questionCount === n ? 0 : n)} disabled={disabled}>
                <div className="count-num">{n}</div>
                <div className="count-label">{n} Questions</div>
                {questionCount === n && <div className="count-check"><Check size={14}/></div>}
                {disabled && <div className="count-tag">Not enough</div>}
              </button>
            )
          })}
        </div>
        {countExceedsBank && <p style={{margin:'10px 0 0', fontSize:12, color:'var(--danger-text, #fca5a5)'}}>The selected subjects only have {jambTotal} questions. Choose fewer questions or go back and select more subjects.</p>}
        <p style={{margin:'10px 0 0', fontSize:12, color:'#8f9091'}}>{questionCount ? `You will answer ${effectiveQuestionCount} questions.` : `All ${jambTotal || 0} available questions will be used.`}</p>
      </div>

      <div className="config-card">
        <h3><Clock size={14}/> Duration</h3>
        <div className="duration-grid">
          {[30,45,60,90,120,180].map(d => (<button key={d} className={`dur-btn ${duration===d?'active':''}`} onClick={()=>setDuration(d)}>{d < 60 ? `${d}m` : `${d/60}h`}</button>))}
        </div>
        <div className="desktop-duration-summary"><Clock size={14}/> {effectiveDuration} mins • ~{timePerQuestion}s per question</div>
      </div>

      <div className="config-card highlight">
        <h3>Selected Subjects</h3>
        <div className="selected-subjects-list">
         {subjectsForYear.map((s: any) => {
           const name = subjectName(s)
           const qs = `${s.questions} Qs • ${s.years || ''}`
           return (
            <div key={name} className="selected-subject-item">
              <span className="s-name">{name}</span>
              <span className="s-q">{qs}</span>
            </div>
           )
         })}
         {subjectsForYear.length === 0 && <div className="selected-subject-item"><span className="s-name">No subjects available for this year.</span></div>}
        </div>
        <div className="total-q"><span>Total</span><b>{jambTotal} Qs • {effectiveDuration} mins</b></div>
        {availabilityKnown && <p style={{margin:'8px 0 0', fontSize:12, color:'#8f9091'}}>Subjects and question counts update automatically when you change the year.</p>}
        {countExceedsBank && <p style={{margin:'8px 0 0', fontSize:12, color:'var(--danger-text, #fca5a5)'}}>Only {jambTotal} questions are available for the selected subjects. The timer has been adjusted to fit the available bank.</p>}
      </div>

      <div className="config-card">
        <h3 className="account-title"><GraduationCap size={16}/> Test Settings</h3>
        <div className="config-row"><label>Difficulty</label><select className="config-select small" value={difficulty} onChange={(e) => setDifficulty(e.target.value)}><option value="General">General</option><option value="Easy">Easy</option><option value="Normal">Normal</option><option value="Hard">Hard</option></select></div>
        <button type="button" className="focus-btn topic-picker-launch" aria-label={`Focus on a topic. Current selection: ${topic}`} aria-haspopup="dialog" onClick={() => setTopicSheetOpen(true)}>
          Focus on a topic
          <span>{topic} · {topicLoading ? 'Loading topics' : `${focusedTotalQuestions} questions`}</span>
        </button>
      </div>

          <div className="config-card">
            <h3><Download size={14}/> Question pack</h3>
            <p style={{margin:'0 0 10px', fontSize:13}}>Save this test's questions and diagrams to this device.</p>
            <button type="button" className="dur-btn" onClick={handleDownload} disabled={downloading || noAvailable || !subjectsForYear.length || totalQuestions <= 0} style={{display:'flex',alignItems:'center',justifyContent:'center',gap:8,width:'100%',padding:'12px'}}>
              <Download size={16}/> Save question pack
            </button>
            {downloadError && <p role="alert" style={{margin:'10px 0 0',fontSize:12,color:'var(--danger, #ef4444)'}}>{downloadError}</p>}
          </div>

          {noAvailable && <div className="config-card" style={{borderColor:'var(--danger, #7f1d1d)', color:'var(--danger-text, #fca5a5)'}}>No questions are available for the selected subjects in any year. Go back and choose different subjects.</div>}
      <footer className="desktop-config-footer">
        <button type="button" className="desktop-cancel-btn" onClick={() => setActivePage('subjects')}>Cancel</button>
        <button className="continue-btn" onClick={handleContinue} disabled={noAvailable || !focusedSubjects.length || focusedTotalQuestions <= 0 || isTopicFocused && topicLoading}>
          {mode === 'exam' ? 'Start Exam' : 'Start Practice'} <ArrowRight size={17}/>
        </button>
      </footer>
      </section>
      </div>
      {topicSheetOpen && (
        <div className="topic-picker-backdrop" onClick={event => {
          if (event.target === event.currentTarget) setTopicSheetOpen(false)
        }}>
          <section
            className={`topic-picker-sheet${topicSheetExpanded ? ' expanded' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="topic-picker-title"
            onClick={event => event.stopPropagation()}
          >
            <div
              className="topic-picker-drag-area"
              onPointerDown={handleTopicDragStart}
              onPointerUp={handleTopicDragEnd}
              onPointerCancel={() => { topicDragStartRef.current = null }}
              aria-label="Drag to expand or close the topic selector"
            >
              <span className="topic-picker-drag-handle" />
            </div>
            <header className="topic-picker-header">
              <div>
                <h2 id="topic-picker-title">Focus on a topic</h2>
                <p>{topicSubjectName || 'Selected subject'}</p>
              </div>
              <button type="button" className="topic-picker-close" onClick={() => setTopicSheetOpen(false)} aria-label="Close topic selector">×</button>
            </header>
            <div className="topic-picker-options">
              <button
                type="button"
                className={`topic-picker-option${topic === 'All Topics' ? ' selected' : ''}`}
                aria-pressed={topic === 'All Topics'}
                onClick={() => handleTopicSelect('All Topics')}
              >
                <span><strong>All Topics</strong><small>Every topic in {topicSubjectName || 'this subject'}</small></span>
                <span className="topic-picker-count">{topicSubjectQuestionTotal} Qs</span>
                {topic === 'All Topics' && <Check size={17} />}
              </button>
              {topicLoading && <p className="topic-picker-message">Loading topics and question counts...</p>}
              {!topicLoading && topicLoadError && !Object.keys(topicCounts).length && <p className="topic-picker-message" role="alert">{topicLoadError}</p>}
              {!topicLoading && !topicLoadError && !Object.keys(topicCounts).length && <p className="topic-picker-message">No individual topics are available for this subject.</p>}
              {Object.entries(topicCounts).sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => (
                <button
                  type="button"
                  key={name}
                  className={`topic-picker-option${topic === name ? ' selected' : ''}`}
                  aria-pressed={topic === name}
                  onClick={() => handleTopicSelect(name)}
                >
                  <span><strong>{name}</strong></span>
                  <span className="topic-picker-count">{count} Qs</span>
                  {topic === name && <Check size={17} />}
                </button>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
