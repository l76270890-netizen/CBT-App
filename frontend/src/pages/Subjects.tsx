import { useState, useEffect, useRef } from 'react'
import {
  Atom,
  BookOpen,
  BookText,
  Calculator,
  ChartNoAxesCombined,
  Cross,
  Dna,
  FlaskConical,
  Globe2,
  Landmark,
  Monitor,
  ReceiptText,
  Sprout,
  Store,
  Search,
  Check,
  ChevronRight,
} from 'lucide-react'
import BackChevron from '../components/BackChevron'
import './Subjects.css'
import { apiRequest, asArray } from '../api'
import { loadCachedSubjectAvailability } from '../offline/questions'
import { getSubjectIcon } from '../data/subjectIcons'
import { offlineDb } from '../offline/db'
import { useAuth } from '../context/AuthContext'

type SubjectItem = { subject: string; questions: number; years: string; required?: boolean; questionsByYear?: Record<string, number> }
type Props = {
  setActivePage: (page: string) => void
  setTestConfig: (updater: (previous: any) => any) => void
  selectedExam: string
  selectedExamId?: string
  configuredSubjects?: Array<string | { subject?: string; name?: string }>
  testConfig?: any
}

export default function Subjects({ setActivePage, setTestConfig, selectedExam, selectedExamId, configuredSubjects = [], testConfig }: Props) {
  const { user } = useAuth()
  const examTypeValue = String(selectedExam || testConfig?.examType || '').toUpperCase()
  const isJamb = examTypeValue === 'JAMB' || !!testConfig?.jambFlow
  const isCbt = examTypeValue === 'CBT' || examTypeValue === 'BECE'
  const isEnglishSubject = (name: string) => /^(use of )?english( language)?$/i.test(String(name || '').trim())
  const [selectedSubjects, setSelectedSubjects] = useState<SubjectItem[]>([])
  const [search, setSearch] = useState("")
  const [activeCategory, setActiveCategory] = useState("All Subjects")
  const [subjects, setSubjects] = useState<SubjectItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState("")
  const [selectionError, setSelectionError] = useState("")
  const [validatingSubjects, setValidatingSubjects] = useState(false)
  const [recentlyAttempted, setRecentlyAttempted] = useState<SubjectItem[]>([])
  const [recentLoaded, setRecentLoaded] = useState(false)
  const [recentTouched, setRecentTouched] = useState(false)
  const recentInitializedRef = useRef(false)
  // All Subjects stays inactive until the student interacts with the
  // auto-selected recently attempted subjects (or there are none).
  const allSubjectsLocked = !isJamb && (!recentLoaded || (recentlyAttempted.length > 0 && !recentTouched))
  const subjectCacheKey = `examcore:subjects:${examTypeValue}`
  const readCachedSubjects = (): string[] => {
    try {
      const parsed = JSON.parse(localStorage.getItem(subjectCacheKey) || '[]')
      return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string' && value.trim() !== '') : []
    } catch {
      return []
    }
  }
  const cacheSubjects = (names: string[]) => {
    if (names.length) localStorage.setItem(subjectCacheKey, JSON.stringify(names))
  }

  // Shared subject icon map (same icons as the Review page).
  const subjectIcon = getSubjectIcon
  const subjectCategory = (subject: string) => {
    const name = subject.trim().toLowerCase()
    if (/geograph|civic|social|political/.test(name)) return 'Social Sciences'
    if (/physics|chemistry|biology|mathemat|agricultur|computer|science/.test(name)) return 'Sciences'
    if (/account|commerce|econom|business|marketing/.test(name)) return 'Commercial'
    if (/english|literature|government|history|religious|crs|crk|french|music/.test(name)) return 'Arts'
    return 'General'
  }
  const subjectMeta = (item: SubjectItem) => {
    const availableYears = item.years === 'No questions yet' ? 0 : item.years.split(',').length
    return availableYears
      ? `${availableYears} years available • ${item.questions.toLocaleString()} questions`
      : `No questions yet • ${item.questions.toLocaleString()} questions`
  }
  const categories = ['All Subjects', 'Sciences', 'Commercial', 'Arts', 'Social Sciences', 'General']

  useEffect(() => {
    const fetchSubjects = async () => {
      setLoading(true)
      setLoadError("")
      setSubjects([])
      setSelectedSubjects([])
      setSearch("")
      setActiveCategory("All Subjects")
      setRecentTouched(false)
      setRecentLoaded(false)
      recentInitializedRef.current = false
      try {
        const configured = configuredSubjects
          .map(subject => typeof subject === 'string' ? subject : subject?.subject || subject?.name || '')
          .filter(Boolean)
        const cachedSubjects = readCachedSubjects()
        const examSubjects = configured.length ? configured : cachedSubjects

        if (selectedExamId) {
          const availPayload = await apiRequest<any>(`/api/exams/${selectedExamId}/availability`)
          const availability = (availPayload?.availability && typeof availPayload.availability === 'object') ? availPayload.availability : {}
          const names = Array.isArray(availPayload?.subjects) && availPayload.subjects.length ? availPayload.subjects : examSubjects
          cacheSubjects(names)
          const grouped: SubjectItem[] = names.map((subject: string) => {
            const byYear = (availability[subject] && typeof availability[subject] === 'object') ? availability[subject] as Record<string, number> : {}
            const yearEntries = Object.entries(byYear).filter(([, c]) => Number(c) > 0).sort((a, b) => Number(b[0]) - Number(a[0]))
            const total = yearEntries.reduce((sum, [, c]) => sum + Number(c), 0)
            return {
              subject,
              questions: total,
              years: yearEntries.length ? yearEntries.map(([y]) => y).join(', ') : 'No questions yet',
              required: isEnglishSubject(subject),
              questionsByYear: yearEntries.reduce<Record<string, number>>((acc, [y, c]) => { acc[y] = Number(c); return acc }, {}),
            }
          })
          setSubjects(grouped.length > 0 ? grouped : [])
        } else {
          cacheSubjects(examSubjects)
          const grouped: SubjectItem[] = examSubjects.map(subject => ({
            subject,
            questions: 0,
            years: 'No questions yet',
            required: isEnglishSubject(subject),
            questionsByYear: {},
          }))
          setSubjects(grouped)
        }
      } catch (e) {
        try {
          if (selectedExamId) {
            const cached = await loadCachedSubjectAvailability(String(selectedExamId))
            if (cached.length) {
              setSubjects(cached)
              return
            }
          }
          const cachedNames = readCachedSubjects()
          if (cachedNames.length) {
            setSubjects(cachedNames.map(subject => ({ subject, questions: 0, years: 'No questions yet', required: isEnglishSubject(subject), questionsByYear: {} })))
            return
          }
        } catch {}
        setLoadError(e instanceof Error ? e.message : "Could not load subjects.")
        setSubjects([])
      } finally {
        setLoading(false)
      }
    }
    fetchSubjects()
  }, [selectedExam, selectedExamId, configuredSubjects])

  const maxSubjects = isJamb ? 4 : isCbt ? 4 : subjects.length
  useEffect(() => {
    if (isJamb) {
      setSelectedSubjects([])
      return
    }
    const required = subjects.filter(s => s.required)
    if (required.length && selectedSubjects.length === 0) {
      if (isJamb) {
        // Use of English is always the first JAMB subject and is locked.
        const english = subjects.find(s => isEnglishSubject(s.subject))
        setSelectedSubjects(english ? [english] : required.slice(0, 1))
      } else {
        setSelectedSubjects(isCbt ? required.slice(0, 1) : required)
      }
    }
  }, [subjects, isJamb, isCbt])

  useEffect(() => {
    if (!subjects.length) {
      setRecentlyAttempted([])
      setRecentLoaded(false)
      return
    }

    let cancelled = false
    const canonicalSubjects = new Map(
      subjects.map(subject => [subject.subject.trim().toLowerCase(), subject])
    )
    const attempts: { subject: string; date: number }[] = []

    const addAttempt = (subjectNames: unknown[], dateValue: unknown) => {
      const date = typeof dateValue === 'string' ? Date.parse(dateValue) : Number(dateValue)
      const timestamp = Number.isFinite(date) ? date : 0
      subjectNames.forEach(name => {
        if (typeof name !== 'string') return
        const trimName = name.trim()
        if (!trimName) return
        trimName.split(',').map(part => part.trim()).filter(Boolean).forEach(part => {
          const canonical = canonicalSubjects.get(part.toLowerCase())
          if (canonical) attempts.push({ subject: canonical.subject, date: timestamp })
        })
      })
    }

    const loadRecentSubjects = async () => {
      try {
        const localRows = await offlineDb.attempts.toArray()
        localRows
          .filter(row => row.mode !== 'study')
          .forEach(row => {
            const names = [
              ...(Array.isArray(row.subjects) ? row.subjects : []),
              ...(Array.isArray(row.subjectScores) ? row.subjectScores.map(score => score.subject) : []),
              row.subject,
            ].filter((name): name is string => typeof name === 'string' && name.trim() !== '')
            addAttempt(names, row.completedAt)
          })
      } catch {}

      if (navigator.onLine && user?.user_id) {
        try {
          const payload = await apiRequest<unknown>(`/api/history/${encodeURIComponent(user.user_id)}`)
          asArray<any>(payload).forEach(item => {
            if (item?.mode === 'study') return
            const names = [
              ...(Array.isArray(item?.subjects) ? item.subjects : []),
              ...(Array.isArray(item?.subjectScores) ? item.subjectScores.map((score: any) => score?.subject) : []),
              item?.subject,
              item?.subjectName,
              item?.subject_name,
            ].filter((name): name is string => typeof name === 'string' && name.trim() !== '')
            addAttempt(names, item?.completedAt || item?.completed_at || item?.date)
          })
        } catch {}
      }

      if (cancelled) return
      const newestBySubject = new Map<string, number>()
      attempts.forEach(attempt => {
        const key = attempt.subject.toLowerCase()
        newestBySubject.set(key, Math.max(newestBySubject.get(key) || 0, attempt.date))
      })
      const recent = Array.from(newestBySubject.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([key]) => canonicalSubjects.get(key))
        .filter((subject): subject is SubjectItem => !!subject)
      setRecentlyAttempted(recent)
      setRecentLoaded(true)
    }

    void loadRecentSubjects()
    const refresh = () => void loadRecentSubjects()
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    window.addEventListener('examcore:attempt-saved', refresh)
    return () => {
      cancelled = true
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      window.removeEventListener('examcore:attempt-saved', refresh)
    }
  }, [subjects, user?.user_id])

  // Auto-select recently attempted subjects once history has loaded for this
  // subjects list, so they enter ticked and are included when the exam starts.
  // Runs once only: later focus/online refreshes must not re-select subjects
  // the student deliberately deselected. JAMB keeps its single-tap flow.
  useEffect(() => {
    if (isJamb || recentInitializedRef.current || !recentLoaded) return
    recentInitializedRef.current = true
    if (!recentlyAttempted.length) return
    const seen = new Set<string>()
    const initial: SubjectItem[] = []
    const seed = isCbt ? recentlyAttempted : [...subjects.filter(s => s.required), ...recentlyAttempted]
    for (const item of seed) {
      const key = item.subject.trim().toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      initial.push(item)
    }
    setSelectedSubjects(initial.slice(0, maxSubjects))
  }, [isJamb, isCbt, maxSubjects, recentLoaded, recentlyAttempted, subjects])

  const matchesFilters = (item: SubjectItem) => (
    item.subject.toLowerCase().includes(search.toLowerCase()) &&
    (activeCategory === 'All Subjects' || subjectCategory(item.subject) === activeCategory)
  )
  const filtered = subjects.filter(matchesFilters)
  const filteredRecentlyAttempted = recentlyAttempted.filter(matchesFilters)
  const toggleSubject = (subjectData: SubjectItem) => {
    setSelectionError("")
    // Use of English is always selected and locked for JAMB — cannot be removed.
    if (isJamb && isEnglishSubject(subjectData.subject)) {
      if (!selectedSubjects.some(s => s.subject === subjectData.subject)) {
        setSelectedSubjects([...selectedSubjects, subjectData])
      }
      return
    }
    if (isJamb) {
      const isSelected = selectedSubjects.some(s => s.subject === subjectData.subject)
      if (isSelected) {
        setSelectedSubjects(selectedSubjects.filter(s => s.subject !== subjectData.subject))
      } else {
        if (selectedSubjects.length >= maxSubjects) {
          setSelectionError(`JAMB allows up to ${maxSubjects} subjects including English. Remove one before choosing another.`)
          return
        }
        setSelectedSubjects([...selectedSubjects, subjectData])
      }
      return
    }
    if (isCbt) {
      setSelectedSubjects([subjectData])
      setTestConfig((prev: any) => ({
        ...prev,
        examType: 'JAMB',
        examId: selectedExamId || prev.examId || prev.customExamId || '',
        customExamId: selectedExamId || prev.customExamId || prev.examId || '',
        subjects: [subjectData],
        subject: subjectData.subject,
        selectedSubject: subjectData.subject,
        totalQuestions: subjectData.questions || 0,
        // No year selection step: draw from every available year for this subject.
        year: 'All',
        randomMix: false,
        years: undefined,
        yearRangeLabel: undefined,
        yearRange: undefined,
        jambFlow: true,
        jambLockedSelection: false,
        mode: prev.mode || 'exam',
        difficulty: prev.difficulty || 'General',
        topic: 'All Topics',
        showAnswers: prev.mode === 'practice',
      }))
      setActivePage('testConfig')
      return
    }
    const isSelected = selectedSubjects.find(s => s.subject === subjectData.subject)
    if (isSelected) { if (subjectData.required) return; setSelectedSubjects(selectedSubjects.filter(s => s.subject !== subjectData.subject)) }
    else {
      if (selectedSubjects.length >= maxSubjects) {
        if (isCbt) setSelectionError("CBT requires exactly 4 subjects. Remove one before choosing another.")
        return
      }
      setSelectedSubjects([...selectedSubjects, subjectData])
    }
  }
  const toggleRecentSubject = (subjectData: SubjectItem) => {
    // Any tap on a recently attempted card unlocks All Subjects, even for a
    // required subject that stays selected.
    setRecentTouched(true)
    toggleSubject(subjectData)
  }
  const toggleAllSubject = (subjectData: SubjectItem) => {
    if (allSubjectsLocked) return
    toggleSubject(subjectData)
  }
  const handleContinue = async () => {
    if (selectedSubjects.length === 0) return
    setSelectionError("")
    if (isCbt) {
      if (selectedSubjects.length !== 4) {
        setSelectionError("Select exactly 4 CBT subjects, including English Language, before continuing.")
        return
      }
      if (!selectedSubjects.some(s => isEnglishSubject(s.subject))) {
        setSelectionError("English Language is required for CBT.")
        return
      }
      if (selectedExamId && navigator.onLine) {
        setValidatingSubjects(true)
        try {
          await apiRequest(`/api/exams/${encodeURIComponent(selectedExamId)}/validate-cbt-subjects`, {
            method: "POST",
            body: JSON.stringify({ subjects: selectedSubjects.map(s => s.subject) }),
          })
        } catch (error) {
          setSelectionError(error instanceof Error ? error.message : "Could not validate your CBT subjects.")
          return
        } finally {
          setValidatingSubjects(false)
        }
      }
    }
    const totalQuestions = selectedSubjects.reduce((sum, s) => sum + s.questions, 0)
    const allYears = Array.from(new Set(selectedSubjects.flatMap(s => Object.keys(s.questionsByYear || {})))).sort((a, b) => Number(b) - Number(a))
    const defaultYear = allYears[0] || ''
    // CBT skips the configuration page: fixed per-subject question quotas.
    if (isCbt) {
      const quotaFor = (name: string) => {
        const key = name.trim().toLowerCase()
        if (key.includes('english')) return 60
        if (key.includes('mathemat') || key === 'maths' || key === 'math') return 50
        return 40
      }
      const subjectQuotas: Record<string, number> = {}
      for (const s of selectedSubjects) subjectQuotas[s.subject.trim().toLowerCase()] = quotaFor(s.subject)
      const quotaTotal = selectedSubjects.reduce((sum, s) => sum + quotaFor(s.subject), 0)
      setTestConfig((prev: any) => ({
        ...prev,
        examType: selectedExam,
        subjects: selectedSubjects,
        totalQuestions: quotaTotal,
        subjectQuotas,
        year: 'All',
        randomMix: false,
        duration: Math.ceil(quotaTotal * 1.2) || 60,
        mode: 'exam',
        difficulty: 'General',
        showAnswers: false,
        fromStudy: false,
        topic: 'All Topics',
        jambFlow: false,
        jambLockedSelection: false,
      }))
      setActivePage('test')
      return
    }
    setTestConfig((prev: any) => ({ ...prev, examType: selectedExam, subjects: selectedSubjects, totalQuestions, year: defaultYear, randomMix: false, duration: isJamb ? 120 : Math.ceil(totalQuestions * 1.2) || 60, mode: prev.mode || 'exam', difficulty: prev.difficulty || 'Normal', showAnswers: prev.mode === 'practice', fromStudy: (prev.mode || 'exam') === 'practice' ? !!prev.fromStudy : false, topic: 'All Topics', jambFlow: isJamb ? true : !!prev.jambFlow }))
    setActivePage('testConfig')
  }
  const isSelected = (subject: string) => selectedSubjects.some(s => s.subject === subject)
  const totalQs = selectedSubjects.reduce((sum, s) => sum + s.questions, 0)

  return (
    <div className={`exams-page1${isJamb ? ' jamb-page' : ''}${isCbt ? ' cbt-page' : ''}`}>
      <header className="subject-brandbar">
        <span className="subject-brand-mark"><BookOpen size={18} /></span>
        <span>ExamCore</span>
      </header>
      <div className="exams-topbar">
        <div className="topbar-main">
          <button className="back-btn1" onClick={() => setActivePage('home')} aria-label="Go back"><BackChevron size={18} /></button>
          <div className="topbar-copy">
            <div className="topbar-title-row">
              <h1>{selectedExam}</h1>
              <span className="step-badge">Step 1 of 3: Subject</span>
            </div>
            <p>{isJamb ? 'Select 1 subject' : isCbt ? 'Select exactly 4 subjects — English Language required' : `Select ${maxSubjects} subjects`}</p>
          </div>
          {!isJamb && <div className="count-badge">{selectedSubjects.length}/{maxSubjects}</div>}
        </div>
        <div className="subject-toolbar">
          <div className="search-wrapper small"><Search size={16} className="search-icon" /><input placeholder="Search subjects like Mathematics, Physics, English..." value={search} onChange={e => setSearch(e.target.value)} /></div>
          <div className="category-pills" aria-label="Filter subjects by category">
            {categories.map(category => (
              <button key={category} type="button" className={`category-pill${activeCategory === category ? ' active' : ''}`} aria-pressed={activeCategory === category} onClick={() => setActiveCategory(category)}>{category}</button>
            ))}
          </div>
        </div>
        {selectionError && <div className="alert-card" role="alert" style={{borderColor:"#ef4444"}}><div className="alert-icon">!</div><div className="alert-text">{selectionError}</div></div>}
        <div className="alert-card"><div className="alert-icon">i</div><div className="alert-text">{isJamb ? 'Choose one JAMB subject to continue to Question Years.' : isCbt ? 'CBT requires exactly 4 subjects. English Language is compulsory; Literature in English is optional.' : `Subjects for ${selectedExam}. Year-specific availability is applied on the next step.`}</div><span className="alert-chevron" aria-hidden="true"><ChevronRight size={17} /></span></div>
      </div>
      {loading ? <div className="no-result">Loading {selectedExam} subjects...</div> :
        loadError ? <div className="no-result" role="alert">{loadError}</div> : subjects.length === 0 ? <div className="no-result">No subjects for {selectedExam}. Add in Admin.</div> :
          <>
            <section className="subject-section" aria-labelledby="recent-subjects-heading">
              <h2 id="recent-subjects-heading" className="subject-section-heading">Recently Attempted <span className="section-count-badge">{recentlyAttempted.length} subjects</span></h2>
              {filteredRecentlyAttempted.length ? (
                <div className="subject-list recent-subject-list">
                  {filteredRecentlyAttempted
                    .map((item) => {
                      const Icon = subjectIcon(item.subject)
                      const selected = isSelected(item.subject)
                      return (
                        <button key={`recent-${item.subject}`} type="button" className={`subject-card ${selected ? 'selected' : ''} ${item.required ? 'required' : ''}`} aria-pressed={selected} onClick={() => toggleRecentSubject(item)}>
                          <span className="subject-icon-wrap"><Icon size={20} /></span>
                          <span className="subject-card-flag">{subjectCategory(item.subject)}</span>
                          <span className="subject-details"><span className="subject-name">{item.subject}{item.required && <span className="required-badge">REQUIRED</span>}</span>{!isJamb && <span className="subject-meta subject-meta-legacy">{item.questions} Questions{!isCbt && <> • {item.years}</>}</span>}<span className="subject-meta subject-meta-desktop">{subjectMeta(item)}</span></span>
                          <span className="checkbox" aria-hidden="true">{selected && <Check size={14} />}</span>
                          <span className="subject-chevron" aria-hidden="true"><ChevronRight size={20} /></span>
                        </button>
                      )
                    })}
                </div>
              ) : (
                <p className="recent-subject-empty">{recentlyAttempted.length ? 'No recently attempted subjects match your filters.' : 'No attempted subjects yet.'}</p>
              )}
            </section>
            <section className="subject-section" aria-labelledby="all-subjects-heading">
              <h2 id="all-subjects-heading" className="subject-section-heading">All Subjects <span className="section-count-badge">{subjects.length} total</span></h2>
              {filtered.length ? (
                <div className="subject-list">
                  {filtered.map((item) => {
                    const Icon = subjectIcon(item.subject)
                    const selected = isSelected(item.subject)
                    return (
                      <button key={item.subject} type="button" className={`subject-card ${selected ? 'selected' : ''} ${item.required ? 'required' : ''} ${allSubjectsLocked ? 'locked' : ''}`} aria-pressed={selected} aria-disabled={allSubjectsLocked || undefined} onClick={() => toggleAllSubject(item)}>
                        <span className="subject-icon-wrap"><Icon size={20} /></span>
                        <span className="subject-details"><span className="subject-name">{item.subject}{item.required && <span className="required-badge">REQUIRED</span>}</span>{!isJamb && <span className="subject-meta subject-meta-legacy">{item.questions} Questions{!isCbt && <> • {item.years}</>}</span>}<span className="subject-meta subject-meta-desktop">{subjectMeta(item)}</span></span>
                        <span className="checkbox" aria-hidden="true">{selected && <Check size={14} />}</span>
                        <span className="subject-chevron" aria-hidden="true"><ChevronRight size={20} /></span>
                      </button>
                    )
                  })}
                </div>
              ) : (
                <p className="recent-subject-empty">No subjects match your search.</p>
              )}
            </section>
          </>
      }
      {selectedSubjects.length > 0 && (
        <div className="sticky-continue">
          <div className="selected-summary"><span>{selectedSubjects.map(s => s.subject.split(' ')[0]).join(' + ')}</span><b>{selectedSubjects.length}/{maxSubjects} • {totalQs} Qs</b></div>
          <button className="btn-continue" onClick={handleContinue} disabled={isCbt && (selectedSubjects.length !== 4 || validatingSubjects) || (isJamb && validatingSubjects)}>{validatingSubjects ? 'CHECKING...' : isCbt && selectedSubjects.length !== 4 ? `SELECT ${4 - selectedSubjects.length} MORE` : isJamb ? 'CONTINUE TO SETUP' : 'CONTINUE TO SETUP'}</button>
        </div>
      )}
    </div>
  )
}
