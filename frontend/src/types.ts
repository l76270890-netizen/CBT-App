export type TestMode = "exam" | "practice"

export type SubjectData = {
  subject: string
  questions: number
  years: string
  required?: boolean
  icon?: string
  questionsByYear?: Record<string, number>
}

export type TestConfigType = {
  examType: string
  subjects: SubjectData[]
  totalQuestions: number
  questionCount?: number
  year: string
  randomMix?: boolean
  duration: number
  mode: TestMode
  difficulty: string
  showAnswers: boolean
  topic: string
  topicSubject?: string
  topicFocus?: boolean
  examId?: string
  customExamId?: string
  customTitle?: string
  fromStudy?: boolean
  title?: string
  examTitle?: string
  subject?: string
  selectedSubject?: string
  years?: number[]
  yearRangeLabel?: string
  yearRange?: { startYear: number; endYear: number }
  jambFlow?: boolean
  jambLockedSelection?: boolean
  /** Fixed per-subject question quotas (CBT skips the configuration page). */
  subjectQuotas?: Record<string, number>
  /** Set only for the Daily Challenge run; `date` is the YYYY-MM-DD challenge key. */
  dailyChallenge?: { date: string }
}

export type Question = {
  id: string
  subject: string
  question: string
  imageUrl?: string
  options: string[]
  answer: number
  explanation?: string
}

export type TestResult = {
  id: number
  title: string
  examTitle: string
  subject: string
  date: string
  score: number
  total: number
  duration: string
  status: 'Passed' | 'Failed'
  mode: TestMode
  examType: string
  answers: (number | null)[]
  correctAnswers: number[]
  questions: Question[]
}