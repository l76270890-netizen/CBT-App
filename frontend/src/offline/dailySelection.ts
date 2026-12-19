// Pure daily-challenge selection: given the same question pool and the same
// date key it always returns the same ordered set, so every student who has
// downloaded the study questions sees the identical challenge for that day.
// The challenge is 4 subjects with 20 questions each (80 total, or fewer when
// the downloaded pool has less). No repeats within a day: pool entries are
// deduplicated before selection, and subjects/questions are seeded shuffles.

export type DailyPoolQuestion = {
  cacheKey?: string;
  id: string | number;
  examType?: string;
  subject: string;
  topic?: string;
  year?: number;
  question: string;
  options: string[];
  answer: number;
  explanation?: string;
  imageUrl?: string;
};

export const DAILY_SUBJECT_COUNT = 4;
export const DAILY_QUESTIONS_PER_SUBJECT = 20;
export const DAILY_QUESTION_COUNT = DAILY_SUBJECT_COUNT * DAILY_QUESTIONS_PER_SUBJECT;

/** Local calendar date (YYYY-MM-DD) used as the daily challenge seed key. */
export function dailyDateKey(date: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function hashSeed(value: string): number {
  // FNV-1a 32-bit: small, stable across clients and platforms.
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function questionKey<T extends DailyPoolQuestion>(question: T): string {
  return question.cacheKey && question.cacheKey.trim()
    ? question.cacheKey
    : `${question.examType || ""}|${question.subject}|${question.id}`;
}

function normalizedText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

export function selectDailyQuestions<T extends DailyPoolQuestion>(
  pool: readonly T[],
  dateKey: string,
  subjectCount: number = DAILY_SUBJECT_COUNT,
  perSubject: number = DAILY_QUESTIONS_PER_SUBJECT,
): T[] {
  const seenKeys = new Set<string>();
  const seenText = new Set<string>();
  const deduped: T[] = [];
  for (const question of pool) {
    if (!question?.question?.trim()) continue;
    if (!Array.isArray(question.options) || question.options.length < 2) continue;
    const key = questionKey(question);
    const text = `${question.subject.toLowerCase()}|${normalizedText(question.question)}`;
    if (seenKeys.has(key) || seenText.has(text)) continue;
    seenKeys.add(key);
    seenText.add(text);
    deduped.push(question);
  }

  // Stable order before shuffling so the result only depends on (pool, date),
  // never on the order rows happen to come back from IndexedDB.
  deduped.sort((a, b) => {
    const left = `${a.examType || ""}|${a.subject}|${String(a.id)}|${normalizedText(a.question)}`;
    const right = `${b.examType || ""}|${b.subject}|${String(b.id)}|${normalizedText(b.question)}`;
    return left < right ? -1 : left > right ? 1 : 0;
  });

  // Group by subject, then seeded-shuffle the subjects and take the first
  // `subjectCount` — the same 4 subjects for everyone on a given date.
  const bySubject = new Map<string, T[]>();
  for (const question of deduped) {
    const subjectKey = question.subject.trim().toLowerCase();
    const group = bySubject.get(subjectKey);
    if (group) group.push(question);
    else bySubject.set(subjectKey, [question]);
  }

  const shuffledSubjects = shuffle([...bySubject.keys()].sort(), `examcore:daily:${dateKey}:subjects`);

  const selected: T[] = [];
  for (const subjectKey of shuffledSubjects.slice(0, Math.max(0, subjectCount))) {
    const group = bySubject.get(subjectKey) || [];
    const shuffled = shuffle(group, `examcore:daily:${dateKey}:${subjectKey}`);
    selected.push(...shuffled.slice(0, Math.max(0, perSubject)));
  }
  return selected;
}

/**
 * Deterministic selection restricted to a chosen set of subjects. The same
 * (pool, date, subjects, perSubject) always yields the same questions, so a
 * configured challenge is reproducible for every device that has the pool.
 */
export function selectDailyQuestionsForSubjects<T extends DailyPoolQuestion>(
  pool: readonly T[],
  dateKey: string,
  subjects: readonly string[],
  perSubject: number,
): T[] {
  const wanted = new Set(subjects.map((subject) => subject.trim().toLowerCase()))
  const filtered = pool.filter(
    (question) => question?.question?.trim() && wanted.has((question.subject || "").trim().toLowerCase()),
  )
  return selectDailyQuestions(filtered, dateKey, Math.max(0, subjects.length), Math.max(0, perSubject))
}

function shuffle<T>(items: readonly T[], seedText: string): T[] {
  const copy = [...items];
  const random = mulberry32(hashSeed(seedText));
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
