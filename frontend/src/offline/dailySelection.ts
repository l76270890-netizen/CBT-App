// Pure daily-challenge selection: given the same question pool and the same
// date key it always returns the same ordered set, so every student who has
// downloaded the study questions sees the identical challenge for that day.
// No repeats within a day: pool entries are deduplicated before selection.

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

export const DAILY_QUESTION_COUNT = 10;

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
  count: number = DAILY_QUESTION_COUNT,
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

  const random = mulberry32(hashSeed(`examcore:daily:${dateKey}`));
  for (let i = deduped.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [deduped[i], deduped[j]] = [deduped[j], deduped[i]];
  }

  return deduped.slice(0, Math.max(0, count));
}
