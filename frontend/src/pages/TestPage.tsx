import { useEffect, useState, useCallback, useRef } from 'react'
import { AlertTriangle, Calculator, Check, X } from 'lucide-react'
import type { TestConfigType } from '../types'
import './TestPage.css'
import { API_URL } from '../config'
import { apiRequest } from '../api'
import QuestionImage from '../components/QuestionImage'
import { loadCachedQuestions, syncAllQuestions, cacheQuestionImage } from '../offline/questions'
import { getAllQuestions, putQuestion } from '../offline/indexedDB'
import { saveOfflineAttempt, saveDraft, loadDraft, clearDraft, saveExamResult } from '../offline/attempts'
import { syncPendingAttempts } from '../offline/sync'
import { loadStudyQuestions, queueStudyActivity } from '../offline/study'
import { currentUserId, getDailyCompletion, loadDailyStartedAt, recordDailyCompletion } from '../offline/daily'
import { queueNovelAttempt } from '../novelStore'
import { toAnswerIndex } from '../answerUtils'
import { restoreRemainingSeconds } from '../offline/syncUtils'

type Props = { setActivePage: (page: string) => void; testConfig: TestConfigType }
type Question = { id: string; subject: string; question: string; imageUrl?: string; options: string[]; answer: number; explanation?: string; topic?: string; year?: number }

export default function Test({ setActivePage, testConfig }: Props) {
  const [startTime, setStartTime] = useState(() => Date.now())
  const [questions, setQuestions] = useState<Question[]>([])
  const [current, setCurrent] = useState(0)
  const [answers, setAnswers] = useState<(number | null)[]>([])
  const [timeLeft, setTimeLeft] = useState(testConfig.duration * 60 || 3600)
  const [showGrid, setShowGrid] = useState(false)
  const [gridTopic, setGridTopic] = useState('All')
  const [showCalc, setShowCalc] = useState(false)
  const [calcInput, setCalcInput] = useState('0')
  const [loading, setLoading] = useState(true)
  const [explanationVisible, setExplanationVisible] = useState<boolean[]>([])
  const [countWarning, setCountWarning] = useState<string | null>(null)
  const [draftError, setDraftError] = useState('')
  const [submissionError, setSubmissionError] = useState('')
  const [dailyBlocked, setDailyBlocked] = useState(false)
  const submitting = useRef(false)
  const deadlineRef = useRef<number | null>(null)
  const timeLeftRef = useRef(timeLeft)
  const submitRef = useRef<() => void>(() => {})

  const getSubjectName = (s: any) => typeof s === 'string'? s : s?.subject || s?.name || 'General'
  const subjectsList: string[] = (testConfig.subjects || []).map(getSubjectName).filter(Boolean)
  const examType = testConfig.examType || 'JAMB'
  // A run only counts as the Daily Challenge when it was launched as one.
  // The dailyChallenge flag can leak into later exam configs through spread
  // updates/persisted state, and must never block a normal exam or study run.
  const dailyDate = testConfig.dailyChallenge?.date && examType === 'Daily Challenge'
    ? testConfig.dailyChallenge.date
    : null
  const titleVal = testConfig.examTitle || testConfig.title || examType
  const configuredTopic = String((testConfig as any).topic || '').trim()
  const filterTopic = configuredTopic && configuredTopic !== 'All Topics' ? configuredTopic : null
  const singleSubject = (testConfig as any).subject || subjectsList[0] || 'General'
  const filterTopicSubject = String((testConfig as any).topicSubject || singleSubject).trim().toLowerCase()
  const examId = (testConfig as any).examId || (testConfig as any).customExamId || (testConfig as any).id || null
  const subjectsKey = subjectsList.join('|')
  const topicDraftKey = testConfig.topicFocus
    ? `${String(testConfig.topicSubject || singleSubject)}:${configuredTopic || 'All Topics'}`
    : 'all-topics'
  const draftKey = `cbt-draft:${examId || 'custom'}:${subjectsKey}:${testConfig.year || ''}:${topicDraftKey}`
  const draftSnapshotRef = useRef({ answers, current, questions, timeLeft, draftKey, loading, startTime })
  const persistDraftRef = useRef<() => Promise<void>>(async () => {})

  useEffect(() => {
    draftSnapshotRef.current = { answers, current, questions, timeLeft, draftKey, loading, startTime }
    timeLeftRef.current = timeLeft
    persistDraftRef.current = async () => {
      const snapshot = draftSnapshotRef.current
      if (snapshot.loading || snapshot.questions.length === 0 || submitting.current) return
      const deadline = deadlineRef.current
      const remaining = deadline
        ? Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
        : snapshot.timeLeft
      try {
        await saveDraft(snapshot.draftKey, snapshot.answers, snapshot.questions, snapshot.current, remaining, snapshot.startTime)
        setDraftError('')
      } catch (error) {
        console.warn('Could not save exam progress', error)
        setDraftError('Your progress could not be saved on this device. Check available storage before continuing.')
      }
    }
  }, [answers, current, questions, timeLeft, draftKey, loading, startTime])

  useEffect(() => {
    const fetchQuestions = async () => {
      setLoading(true)
      deadlineRef.current = null
      // Daily Challenge single-submit guard: once today's challenge has been
      // completed, a stale start (e.g. retake) must not open it again. A start
      // marked after the completion belongs to a fresh attempt in progress.
      if (dailyDate) {
        const done = getDailyCompletion(dailyDate)
        const startedAt = loadDailyStartedAt(dailyDate)
        const completedAt = done ? new Date(done.completedAt).getTime() : 0
        if (done && (startedAt == null || startedAt < completedAt)) {
          setDailyBlocked(true)
          setLoading(false)
          return
        }
      }
      let fetched: Question[] = []
      const selectedSubjectKeys = new Set(
        (subjectsList.length ? subjectsList : [singleSubject]).map(subject => subject.trim().toLowerCase()),
      )

      if (!examId || testConfig.fromStudy) {
        try {
          const cached = localStorage.getItem('current_questions')
          if (cached) {
            const data = JSON.parse(cached)
            fetched = data.map((d: any, i: number) => ({
              id: d.id || `q-${i}`,
              subject: d.subject || singleSubject,
              question: d.question,
              imageUrl: d.imageUrl || d.image_url || undefined,
              options: Array.isArray(d.options)? d.options : [d.options.A, d.options.B, d.options.C, d.options.D],
              answer: toAnswerIndex(d.answer ?? d.correctAnswer),
              explanation: d.explanation || '',
              topic: d.topic || '',
              year: Number(d.year) || undefined,
            })).filter((question: Question) => selectedSubjectKeys.has(question.subject.trim().toLowerCase()))
            localStorage.removeItem('current_questions')
          }
        } catch {}
      }

      if (!examId && !testConfig.fromStudy) {
        const idxQuestions = await getAllQuestions()
        fetched = [...idxQuestions
          .filter(q => q && selectedSubjectKeys.has(String(q.subject || '').trim().toLowerCase()))
          .map(q => ({
            id: String(q.id),
            subject: q.subject,
            question: q.question,
            imageUrl: q.imageUrl || (q as any).image_url || undefined,
            options: Array.isArray(q.options) ? q.options : [(q as any).options?.A, (q as any).options?.B, (q as any).options?.C, (q as any).options?.D, (q as any).options?.E].filter(Boolean) as string[],
            answer: toAnswerIndex(q.answer ?? (q as any).correctAnswer),
            explanation: q.explanation || '',
            topic: q.topic || '',
            year: q.year,
          })), ...fetched]
      }

      if (testConfig.fromStudy && fetched.length === 0) {
        const cachedStudyQuestions = await loadStudyQuestions(examType, singleSubject, filterTopic || undefined, String(testConfig.year || ''))
        fetched = cachedStudyQuestions.map(question => ({
          id: String(question.id),
          subject: question.subject,
          question: question.question,
          imageUrl: question.imageUrl,
          options: question.options,
          answer: question.answer,
          explanation: question.explanation,
          topic: question.topic,
          year: question.year,
        }))
      }

      // Fill subjects that aren't already present in the local question bank.
      if (examId && subjectsList.length > 0) {
        const loadedSubjectKeys = new Set(fetched.map(question => question.subject.trim().toLowerCase()))
        const backendQuestions: Question[] = []
        try {
          for (const sub of subjectsList) {
            if (loadedSubjectKeys.has(sub.trim().toLowerCase())) continue
            try {
              const query = new URLSearchParams({ examId: String(examId), subject: sub })
              if (testConfig.year && testConfig.year !== 'All Years' && testConfig.year !== 'All') query.set('year', String(testConfig.year))
              const res = await fetch(`${API_URL}/api/questions?${query}`, { credentials: 'include' })
              if (res.ok) {
                const payload = await res.json()
                const data = Array.isArray(payload) ? payload : Array.isArray((payload as any)?.questions) ? (payload as any).questions : []
                if (data.length > 0) {
                  const mapped = data.map((d: any) => ({
                    id: String(d.id ?? `${sub}-${String(d.question || '').slice(0, 40)}`),
                    subject: d.subject || sub,
                    question: d.question,
                    imageUrl: d.imageUrl || d.image_url || undefined,
                    options: Array.isArray(d.options)? d.options : Object.values(d.options || {}),
                    answer: toAnswerIndex(d.answer ?? d.correctAnswer),
                    explanation: d.explanation || '',
                    topic: d.topic || '',
                    year: Number(d.year) || undefined,
                  })).filter((d: any) => d.question && Array.isArray(d.options) && d.options.length > 0)
                  backendQuestions.push(...mapped)
                }
              }
            } catch {}
          }
        } catch {}
        if (backendQuestions.length) {
          const byId = new Map(fetched.map(question => [String(question.id), question]))
          for (const question of backendQuestions) byId.set(String(question.id), question)
          fetched = Array.from(byId.values())
        }

        // Persist backend questions (and images) so the exam can run offline.
        for (const question of backendQuestions) {
          const id = question.id || `${question.subject}-${question.question.slice(0, 40)}`
          await putQuestion(id, {
            id,
            subject: question.subject,
            question: question.question,
            options: question.options,
            answer: question.answer,
            explanation: question.explanation,
            imageUrl: question.imageUrl,
            topic: question.topic,
            year: question.year,
          })
          if (question.imageUrl) await cacheQuestionImage(question.imageUrl)
        }
      }

      // Sync locally when online
      if (navigator.onLine) {
        await syncAllQuestions(testConfig)
      }

      if (examId) {
        try {
          const cached = await loadCachedQuestions(String(examId), subjectsList, String(testConfig.year || ''))
          const byId = new Map(fetched.map(question => [String(question.id), question]))
          for (const d of cached) {
            const mapped = {
              id: String(d.id),
              subject: d.subject,
              question: d.question,
              imageUrl: d.imageUrl,
              options: d.options,
              answer: toAnswerIndex(d.answer),
              explanation: d.explanation || '',
              topic: d.topic || '',
              year: d.year,
            }
            if (mapped.question && Array.isArray(mapped.options) && mapped.options.length > 0) {
              byId.set(mapped.id, mapped)
            }
          }
          fetched = Array.from(byId.values())
        } catch (error) {
          console.warn('Could not load offline questions', error)
        }
      }

      if (fetched.length === 0) {
        fetched = []
      }

      if (filterTopic) {
        fetched = fetched.filter(question =>
          question.subject.trim().toLowerCase() === filterTopicSubject &&
          String(question.topic || '').trim().toLowerCase() === filterTopic.toLowerCase()
        )
      } else if ((testConfig as any).topicFocus) {
        fetched = fetched.filter(question => question.subject.trim().toLowerCase() === filterTopicSubject)
      }

      const shuffled = [...fetched].sort(() => 0.5 - Math.random())
      const requestedCount = testConfig.questionCount || testConfig.totalQuestions || fetched.length
      const questionsBySubject = new Map<string, Question[]>()
      for (const question of shuffled) {
        const key = question.subject.trim().toLowerCase()
        const group = questionsBySubject.get(key) || []
        group.push(question)
        questionsBySubject.set(key, group)
      }
      const subjectSamplingOrder: Question[][] = []
      const sampledSubjectKeys = new Set<string>()
      for (const subject of [...subjectsList, ...shuffled.map(question => question.subject)]) {
        const key = subject.trim().toLowerCase()
        if (sampledSubjectKeys.has(key)) continue
        sampledSubjectKeys.add(key)
        subjectSamplingOrder.push(questionsBySubject.get(key) || [])
      }
      const selectionLimit = requestedCount > 0 ? Math.min(requestedCount, shuffled.length) : shuffled.length
      // CBT carries fixed per-subject quotas (English 60, Maths 50, others 40).
      const quotas = (testConfig as any).subjectQuotas as Record<string, number> | undefined
      let selectedQuestions: Question[] = []
      if (quotas && Object.keys(quotas).length) {
        for (const subject of subjectsList) {
          const key = subject.trim().toLowerCase()
          const quota = quotas[key] ?? 0
          const group = questionsBySubject.get(key) || []
          selectedQuestions.push(...group.slice(0, quota))
        }
      } else {
        for (let round = 0; selectedQuestions.length < selectionLimit; round += 1) {
          let addedQuestion = false
          for (const group of subjectSamplingOrder) {
            if (group[round]) {
              selectedQuestions.push(group[round])
              addedQuestion = true
              if (selectedQuestions.length >= selectionLimit) break
            }
          }
          if (!addedQuestion) break
        }
      }
      const subjectOrder = new Map(subjectsList.map((subject, index) => [subject.trim().toLowerCase(), index]))
      const finalQuestions = [...selectedQuestions].sort((a, b) => {
        const aOrder = subjectOrder.get(a.subject.trim().toLowerCase()) ?? subjectsList.length
        const bOrder = subjectOrder.get(b.subject.trim().toLowerCase()) ?? subjectsList.length
        return aOrder - bOrder
      })
      if (requestedCount > 0 && fetched.length < requestedCount) {
        setCountWarning(`Only ${fetched.length} of the requested ${requestedCount} questions were found. The test was built from the available question bank.`)
      } else {
        setCountWarning(null)
      }
      const draft = await loadDraft(draftKey).catch(() => null)
      const questionsById = new Map<string, Question>()
      for (const question of draft?.questionSnapshot || []) {
        questionsById.set(String(question.id), {
          id: String(question.id),
          subject: question.subject,
          question: question.question,
          imageUrl: question.imageUrl,
          options: question.options,
          answer: toAnswerIndex(question.answer),
          explanation: question.explanation || '',
          topic: question.topic || '',
        })
      }
      for (const question of finalQuestions) questionsById.set(String(question.id), question)
      const availableQuestions = Array.from(questionsById.values())
      const orderedQuestions = draft?.questionIds?.length
        ? (() => {
            const restored = draft.questionIds
              .map(id => questionsById.get(String(id)))
              .filter((question): question is Question => Boolean(question))
            const restoredIds = new Set(restored.map(question => String(question.id)))
            return [...restored, ...availableQuestions.filter(question => !restoredIds.has(String(question.id)))]
          })()
        : availableQuestions
      setQuestions(orderedQuestions)
      setAnswers(draft ? orderedQuestions.map((question) => draft.answers[String(question.id)] ?? null) : Array(orderedQuestions.length).fill(null))
      if (draft) {
        const restoredCurrent = draft.currentQuestionId === undefined
          ? draft.current || 0
          : orderedQuestions.findIndex(question => String(question.id) === String(draft.currentQuestionId))
        setCurrent(Math.min(Math.max(0, restoredCurrent < 0 ? draft.current || 0 : restoredCurrent), Math.max(0, orderedQuestions.length - 1)))
        const restoredTimeLeft = restoreRemainingSeconds(draft.timeLeft, draft.updatedAt)
        if (restoredTimeLeft !== null) setTimeLeft(restoredTimeLeft)
        if (draft.startedAt) setStartTime(draft.startedAt)
      }
      setExplanationVisible(Array(orderedQuestions.length).fill(false))
      setLoading(false)
    };

    void fetchQuestions().catch(error => {
      console.warn('Could not load exam questions', error)
      setLoading(false)
    })

    return () => {
      // cleanup interval on unmount
    };
  }, [draftKey, examId, singleSubject, subjectsKey, String(testConfig.year || ''), filterTopic, filterTopicSubject, testConfig.topicFocus])

  useEffect(() => {
    if (loading || !questions.length) return
    void persistDraftRef.current()
  }, [answers, current, draftKey, loading, questions])

  useEffect(() => {
    if (loading || !questions.length) return
    const saveProgress = () => { void persistDraftRef.current() }
    const interval = window.setInterval(saveProgress, 5000)
    const saveOnHide = () => {
      if (document.visibilityState === 'hidden') saveProgress()
    }
    document.addEventListener('visibilitychange', saveOnHide)
    window.addEventListener('pagehide', saveProgress)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', saveOnHide)
      window.removeEventListener('pagehide', saveProgress)
    }
  }, [loading, questions.length])

  const calculateDuration = useCallback(() => { const d = Date.now() - startTime; return `${Math.floor(d/60000)}m ${Math.floor((d%60000)/1000)}s` }, [startTime])

  const handleSubmit = useCallback(async () => {
    if (!questions.length || submitting.current) return
    submitting.current = true
    setSubmissionError('')
    const score = answers.reduce<number>((a, ans, i) => ans === questions[i]?.answer? a + 1 : a, 0)
    const result = {
      id: Date.now(),
      clientAttemptId: '',
      title: filterTopic ? `${singleSubject} - ${filterTopic}` : `${examType} - ${subjectsList.join(', ')}`,
      examTitle: titleVal,
      examId: examId ? String(examId) : '',
      subject: subjectsList.join(', '),
      subjects: subjectsList,
      date: new Date().toISOString(),
      score,
      total: questions.length,
      duration: calculateDuration(),
      status: score >= questions.length*0.5 ? 'Passed' : 'Failed',
      mode: testConfig.fromStudy ? 'study' : testConfig.mode,
      examType: examType,
      answers,
      correctAnswers: questions.map(q=>q.answer),
      questions,
      fromStudy: !!testConfig.fromStudy
    }
    result.clientAttemptId = `cbt-${result.id}`
    try {
      await saveOfflineAttempt(result)
    } catch (error) {
      console.error('Could not save exam result locally', error)
      setSubmissionError('Your result could not be saved on this device. Your examination is still open; please try submitting again.')
      submitting.current = false
      return
    }
    if (testConfig.fromStudy) {
      try {
        if (dailyDate) {
          // Daily Challenge: record completion locally (single-submit guard +
          // history + streak) and queue a deduplicated activity for sync.
          // The clientActivityId is fixed per student/day, so retrying the
          // sync can never create a duplicate server record.
          const dailyUserId = currentUserId()
          recordDailyCompletion({
            date: dailyDate,
            score: result.score,
            total: result.total,
            duration: result.duration,
            completedAt: result.date,
            answers: result.answers,
            correctAnswers: result.correctAnswers,
            questions: questions.map((question) => ({
              id: question.id,
              subject: question.subject,
              topic: question.topic || '',
              year: question.year,
              question: question.question,
              imageUrl: question.imageUrl,
              options: question.options,
              answer: question.answer,
              explanation: question.explanation || '',
            })),
            clientActivityId: `daily-${dailyUserId}-${dailyDate}`,
          }, dailyUserId)
          await queueStudyActivity({
            clientActivityId: `daily-${dailyUserId}-${dailyDate}`,
            examType,
            subject: 'Daily Challenge',
            year: testConfig.year,
            score: result.score,
            total: result.total,
            duration: result.duration,
            completedAt: result.date,
          })
        } else {
          await queueStudyActivity({
            clientActivityId: `study-${result.id}`,
            examType,
            subject: singleSubject,
            topic: filterTopic || undefined,
            year: testConfig.year,
            score: result.score,
            total: result.total,
            duration: result.duration,
            completedAt: result.date,
          })
        }
      } catch (error) { console.warn('Could not save study activity', error) }
    }
    await saveExamResult(result)
    localStorage.setItem('lastTestResult', JSON.stringify(result))
    await clearDraft(draftKey).catch(() => {})
    // Keep novel practice results locally until the background sync can confirm them.
    try {
      const novelCtx = localStorage.getItem('current_novel_practice')
      if (novelCtx) {
        const ctx = JSON.parse(novelCtx)
        const attempt = { clientAttemptId: `novel-${ctx.novelId || 'x'}-${result.id}`, novelId: ctx.novelId, score: result.score, total: result.total, answers: result.answers, completedAt: result.date }
        try {
          await queueNovelAttempt(attempt)
        } catch (error) {
          console.warn('Could not save novel practice result locally', error)
          const pending = JSON.parse(localStorage.getItem('novel_pending_attempts') || '[]')
          if (Array.isArray(pending) && !pending.some((item: any) => item?.clientAttemptId === attempt.clientAttemptId)) {
            pending.push(attempt)
            localStorage.setItem('novel_pending_attempts', JSON.stringify(pending))
          }
        }
        localStorage.removeItem('current_novel_practice')
      }
    } catch {}
    if (examId && testConfig.mode === 'exam') {
      const subjectsToRecord = [...new Set(questions.map(question => question.subject).filter(Boolean))]
      try {
        await Promise.all(subjectsToRecord.map(subject => {
          const subjectQuestions = questions.filter(question => question.subject === subject)
          const subjectScore = subjectQuestions.reduce((count, question) => {
            const index = questions.indexOf(question)
            return count + (answers[index] === question.answer ? 1 : 0)
          }, 0)
          return apiRequest('/api/attempts', {
            method: 'POST',
            body: JSON.stringify({ examId, subject, score: subjectScore, total: subjectQuestions.length, clientAttemptId: `${result.clientAttemptId}:${subject}` })
          })
        }))
      } catch (error) {
        console.error('Could not save school exam attempts:', error)
      }
    }
    if (navigator.onLine) await syncPendingAttempts()
    setActivePage('result')

  }, [answers, questions, draftKey, examId, examType, filterTopic, singleSubject, subjectsList, titleVal, testConfig.mode, testConfig.fromStudy, testConfig.dailyChallenge, testConfig.year, calculateDuration, setActivePage])

  submitRef.current = () => { void handleSubmit() }

  // Real-time countdown: derive remaining seconds from a fixed deadline so the
  // timer stays accurate even if the tab is backgrounded/throttled. Auto-submits
  // once it reaches zero.
  useEffect(() => {
    if (loading || questions.length === 0) return
    let deadline = deadlineRef.current
    if (deadline === null) {
      deadline = Date.now() + timeLeftRef.current * 1000
      deadlineRef.current = deadline
    }
    const tick = () => {
      const remaining = Math.max(0, Math.round((deadline - Date.now()) / 1000))
      setTimeLeft(remaining)
      if (remaining <= 0) {
        window.clearInterval(id)
        if (!submitting.current) submitRef.current()
      }
    }
    const id = window.setInterval(tick, 1000)
    tick()
    return () => window.clearInterval(id)
  }, [loading, questions.length])

  const formatTime = (s:number) => `${Math.floor(s/60)}:${(s%60).toString().padStart(2,'0')}`

  if (loading) return <div className="test-page1" style={{padding:40,textAlign:'center'}}>Loading {subjectsList.join(', ') || singleSubject} questions...<br/>{subjectsList.length} subjects • Please wait</div>

  if (dailyBlocked) return <div className="test-page1" style={{padding:40,textAlign:'center'}}>Today's Daily Challenge has already been completed.<br/><button onClick={()=>setActivePage('dailyChallenge')} style={{marginTop:12, padding:'8px 16px'}}>View Daily Challenge</button></div>

  if (!questions.length) return <div className="test-page1" style={{padding:40,textAlign:'center'}}>{countWarning || `No questions found for ${subjectsList.join(',')}`}<br/><button onClick={()=>setActivePage('home')} style={{marginTop:12, padding:'8px 16px'}}>Go Home</button></div>

  const q = questions[current]
  const answeredCount = answers.filter(a=>a!==null).length
  const testSubjects = Array.from(new Set([...subjectsList, ...questions.map(question => question.subject)].filter(Boolean)))
  const questionTopics = Array.from(new Set(questions.map(question => String(question.topic || '').trim() || '')))
    .filter(topic => topic.length > 0)
  
  // Group questions by topic for the current subject
  const currentSubjectQuestions = questions.filter(question => question.subject === q.subject)
  const questionsByTopic = new Map<string, Question[]>()
  for (const question of currentSubjectQuestions) {
    const topic = String(question.topic || '').trim() || 'Other'
    if (topic === 'All') continue
    const group = questionsByTopic.get(topic) || []
    group.push(question)
    questionsByTopic.set(topic, group)
  }
  
  // Determine available topic tabs based on filterTopic
  // If filterTopic is specific, only show that topic; otherwise show all topics + "All"
  const availableTopicTabs = filterTopic && filterTopic !== 'All Topics'
    ? [filterTopic]
    : ['All', ...questionTopics]
  
  // Get questions for the currently selected grid topic
  const getQuestionsForGridTopic = (topic: string) => {
    if (topic === 'All') return currentSubjectQuestions
    return questionsByTopic.get(topic) || []
  }
  
  const gridQuestionsForTopic = getQuestionsForGridTopic(gridTopic)
  
  const visibleGridQuestions = gridQuestionsForTopic.map((question, index) => ({ question, index }))
  const currentSubjectQuestionNumber = currentSubjectQuestions.findIndex(question => question === q) + 1
  const subjectQuestionCounts = new Map(testSubjects.map(subject => [
    subject,
    questions.filter(question => question.subject === subject).length,
  ]))
  // In Study/practice mode allow the student to reveal the answer and explanation on demand
  const studyMode = testConfig.mode === 'practice' || (!!testConfig.fromStudy && testConfig.mode !== 'exam')
  const revealed = studyMode && !!explanationVisible[current]
  const selectedAnswer = answers[current]
  const letters = ['A','B','C','D']
  const correctLetter = letters[q.answer] || 'A'
  const correctText = q.options[q.answer] ?? ''
  const explanationText = (q.explanation || '').trim() || 'No explanation available for this question.'

  const toggleExplanation = () => {
    setExplanationVisible(prev => {
      const next = [...prev]
      next[current] = !next[current]
      return next
    })
  }

  const switchSubject = (subject: string) => {
    const idx = questions.findIndex(item => item.subject === subject)
    if (idx >= 0) setCurrent(idx)
  }

  return (
    <div className="test-page1">
      <div className="test-header">
        <div className="test-header-main">
          <button className="exit-btn" aria-label="Exit test" onClick={()=>{if(confirm('Exit?')) setActivePage(dailyDate ? 'dailyChallenge' : (testConfig.fromStudy ? 'classroom' : ((testConfig as any).subjectQuotas ? 'subjects' : 'testConfig')))}}>‹</button>
          <div className="test-title-block">
            <h1 className="test-title">{titleVal}</h1>
            <p className="test-header-subtitle">{testConfig.examType} · {q.subject}</p>
          </div>
          <div className="header-right">
            <span className="test-header-progress">{answeredCount} / {questions.length} answered</span>
            <button className="icon-btn" aria-label="Open calculator" onClick={()=>setShowCalc(!showCalc)}><Calculator size={18} /></button>
            <div className={`test-timer ${timeLeft<300?'warning':''}`} aria-label={`Time remaining ${formatTime(timeLeft)}`}>{formatTime(timeLeft)}</div>
          </div>
        </div>
        <div className="subject-tabs" role="group" aria-label="Exam subjects">
          {testSubjects.map(subject => {
            const subjectCount = subjectQuestionCounts.get(subject) || 0
            const selected = q.subject === subject
            return (
              <button
                key={subject}
                type="button"
                aria-pressed={selected}
                aria-label={`${subject}, ${subjectCount} questions`}
                title={subjectCount ? `${subjectCount} questions` : 'No questions available'}
                disabled={subjectCount === 0}
                className={`tab-btn${selected ? ' active' : ''}`}
                onClick={() => switchSubject(subject)}
              >
                {subject}
              </button>
            )
          })}
        </div>
      </div>
      {(draftError || submissionError) && (
        <div className="count-warning-banner" role="alert">{submissionError || draftError}</div>
      )}
      {countWarning && <div className="count-warning-banner"><AlertTriangle size={14}/>{countWarning}</div>}
      <main className="test-workspace">
        <section className="test-question-column" aria-label="Current question">
          <div className="account">
            <div>
              <div className="test-q-count">Question {currentSubjectQuestionNumber} of {currentSubjectQuestions.length}</div>
              {q.topic && <div className="test-topic-label">{q.topic}</div>}
            </div>
            <div className="test-q-count">{answeredCount} answered</div>
          </div>
          <div className="test-body">
            <div className="question-card">
              <h2 className="question-text">{q.question}</h2>
              {q.imageUrl && <QuestionImage key={q.imageUrl} className="question-diagram" imageUrl={q.imageUrl} />}
              <div className="options">{q.options.map((opt,i)=><button key={i} className={`option-btn ${selectedAnswer===i?'selected':''}`} onClick={()=>{if(studyMode && selectedAnswer!==null) return; const c=[...answers]; c[current]=i; setAnswers(c)}} disabled={studyMode && selectedAnswer!==null}><span className="option-label">{letters[i]}</span><span>{opt}</span></button>)}</div>

              {studyMode && (
                <div className="study-answer-controls">
                  <button type="button" className="study-reveal-btn" onClick={toggleExplanation} disabled={selectedAnswer===null}>
                    {revealed ? 'Hide Answer & Explanation' : 'Show Answer & Explanation'}
                  </button>
                  {selectedAnswer===null && <p className="study-reveal-hint">Select an answer to reveal the correct answer and explanation.</p>}
                  <div className={`explanation-panel ${revealed ? 'open' : ''}`} aria-hidden={!revealed}>
                    <div className="explanation-panel-inner">
                      {selectedAnswer!==null && (
                        <>
                          <div className={`answer-status ${selectedAnswer===q.answer ? 'correct' : 'wrong'}`}>
                            {selectedAnswer===q.answer ? <><Check size={14} /> Correct</> : <><X size={14} /> Incorrect</>}
                          </div>
                          <div className="correct-answer-line"><strong>Correct Answer:</strong> {correctLetter}. {correctText}</div>
                          <div className="explanation-label">Explanation</div>
                          <p className="explanation-text">{explanationText}</p>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className="test-footer">
            <button className="nav-btn" disabled={current===0} onClick={()=>setCurrent(c=>c-1)}>← Previous</button>
            <button className="grid-btn" onClick={()=>setShowGrid(true)}><span>{current+1}/{questions.length}</span><div className="progress-bar1"><div style={{width:`${(answeredCount/questions.length)*100}%`}}></div></div></button>
            <button className="nav-btn primary" disabled={current===questions.length-1} onClick={()=>setCurrent(c=>c+1)}>Next →</button>
          </div>
        </section>
        <aside className="test-question-sidebar" aria-label="Question navigator">
          <header className="test-question-sidebar-header">
            <h2>Questions</h2>
            <p>{answeredCount} answered <span>·</span> {questions.length - answeredCount} remaining</p>
          </header>
          <div className="test-question-number-grid">
            {questions.map((question, index) => {
              const isAnswered = answers[index] !== null
              const isCurrent = current === index
              return (
                <button
                  type="button"
                  key={question.id || index}
                  className={`test-question-number${isCurrent ? ' current' : ''}${isAnswered ? ' answered' : ''}`}
                  aria-label={`Question ${index + 1}${isAnswered ? ', answered' : ', unanswered'}`}
                  aria-current={isCurrent ? 'step' : undefined}
                  onClick={() => setCurrent(index)}
                >
                  {index + 1}
                </button>
              )
            })}
          </div>
          <div className="test-question-legend">
            <span><i className="current" />Current</span>
            <span><i className="answered" />Answered</span>
            <span><i className="unanswered" />Unanswered</span>
          </div>
          <button type="button" className="test-sidebar-submit" onClick={handleSubmit}>Submit exam</button>
        </aside>
      </main>
      <div className="test-footer-mobile">
        <div className="test-footer-mobile-nav">
          <button type="button" className="mobile-nav-btn" disabled={current===0} onClick={()=>setCurrent(c=>c-1)}>‹ Back</button>
          <button type="button" className="mobile-nav-btn" onClick={()=>setShowGrid(true)}>Goto ⌄</button>
          <button type="button" className="mobile-nav-btn primary" disabled={current===questions.length-1} onClick={()=>setCurrent(c=>c+1)}>Next ›</button>
        </div>
        <button type="button" className="mobile-submit-btn" onClick={handleSubmit}>▣ Submit exam</button>
      </div>
      {showGrid && (
        <div className="grid-overlay" onClick={() => setShowGrid(false)}>
          <section
            className="grid-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Question navigation"
            onClick={event => event.stopPropagation()}
          >
            <header className="grid-modal-header">
              <h2>Select a question to navigate</h2>
              <p>{visibleGridQuestions.filter(({ question }) => answers[questions.indexOf(question)] !== null).length} of {visibleGridQuestions.length} answered</p>
            </header>
            <div className="question-topic-tabs" role="tablist" aria-label="Filter questions by topic">
              {availableTopicTabs.map(topic => (
                <button
                  type="button"
                  key={topic}
                  role="tab"
                  aria-selected={gridTopic === topic}
                  className={`question-topic-tab${gridTopic === topic ? ' active' : ''}`}
                  onClick={() => setGridTopic(topic)}
                >
                  {topic}
                </button>
              ))}
            </div>
            <div className="question-grid">
              {visibleGridQuestions.map(({ question, index }) => {
                const globalIndex = questions.indexOf(question)
                const isAnswered = answers[globalIndex] !== null
                const isCurrent = current === globalIndex
                return (
                  <button
                    type="button"
                    key={question.id || index}
                    className={`question-nav-card ${isAnswered ? 'answered' : ''} ${isCurrent ? 'active' : ''}`}
                    aria-current={isCurrent ? 'true' : undefined}
                    aria-label={`Question ${index + 1}${isAnswered ? ', answered' : ', unanswered'}: ${question.question}`}
                    onClick={() => {
                      setCurrent(globalIndex)
                      setShowGrid(false)
                    }}
                  >
                    <span className="question-nav-number">{index + 1}</span>
                    <span className="question-nav-text">{question.question}</span>
                  </button>
                )
              })}
            </div>
            <button type="button" className="grid-submit-btn" onClick={handleSubmit}>
              Submit Test - {questions.length} Qs
            </button>
          </section>
        </div>
      )}
      {showCalc && <div className="calc-overlay" onClick={()=>setShowCalc(false)}><div className="calc-modal" onClick={e=>e.stopPropagation()}><div className="calc-header"><h3>Calc</h3><button onClick={()=>setShowCalc(false)} aria-label="Close calculator"><X size={16} /></button></div><div className="calc-display">{calcInput}</div><div className="calc-keys">{['C','⌫','/','*','7','8','9','-','4','5','6','+','1','2','3','=','0','.'].map(k=><button key={k} className={`calc-key ${k==='='?'equals':''}`} onClick={()=>{if(k==='C') setCalcInput('0'); else if(k==='⌫') setCalcInput(p=>p.length>1?p.slice(0,-1):'0'); else if(k==='='){try{setCalcInput(Function(`"use strict";return (${calcInput})`)().toString())}catch{setCalcInput('Error')}} else setCalcInput(p=>p==='0'?k:p+k)}}>{k}</button>)}</div></div></div>}
    </div>
  )
}