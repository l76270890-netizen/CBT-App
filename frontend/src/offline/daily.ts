import { offlineDb } from "./db";
import { syncAllStudyQuestions } from "./study";
import {
  dailyDateKey,
  selectDailyQuestions,
  selectDailyQuestionsForSubjects,
  DAILY_QUESTION_COUNT,
  DAILY_QUESTIONS_PER_SUBJECT,
  DAILY_SUBJECT_COUNT,
  type DailyPoolQuestion,
} from "./dailySelection";

export { dailyDateKey, DAILY_QUESTION_COUNT, DAILY_QUESTIONS_PER_SUBJECT, DAILY_SUBJECT_COUNT };

export type DailySetQuestion = {
  id: string | number;
  subject: string;
  topic: string;
  year?: number;
  question: string;
  imageUrl?: string;
  options: string[];
  answer: number;
  explanation: string;
};

export type DailyCompletionRecord = {
  date: string;
  score: number;
  total: number;
  duration: string;
  completedAt: string;
  answers: (number | null)[];
  correctAnswers: number[];
  questions: DailySetQuestion[];
  clientActivityId: string;
};

type DailySnapshot = {
  date: string;
  questions: DailySetQuestion[];
  cachedAt: number;
};

const HISTORY_LIMIT = 120;

function historyKey(userId: string): string {
  return `examcore:daily-history:${userId}`;
}

function snapshotKey(date: string): string {
  // v2: 4 subjects x 20 questions (v1 was a flat 10-question set).
  return `examcore:daily-set:v2:${date}`;
}

function startedKey(userId: string, date: string): string {
  return `examcore:daily-started:${userId}:${date}`;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function currentUserId(): string {
  try {
    const user = JSON.parse(localStorage.getItem("cbt_user") || "null");
    return user?.user_id != null ? String(user.user_id) : "guest";
  } catch {
    return "guest";
  }
}

/** All completed daily challenges for this student on this device, newest first. */
export function loadDailyHistory(userId: string = currentUserId()): DailyCompletionRecord[] {
  const rows = readJson<DailyCompletionRecord[]>(historyKey(userId), []);
  return Array.isArray(rows) ? rows.filter((row) => row && typeof row.date === "string") : [];
}

export function getDailyCompletion(
  date: string,
  userId: string = currentUserId(),
): DailyCompletionRecord | null {
  return loadDailyHistory(userId).find((row) => row.date === date) || null;
}

/**
 * Records today's completion. Idempotent per date: a second submit for the
 * same day returns the existing record instead of creating a duplicate, so
 * the challenge can never be submitted twice.
 */
export function recordDailyCompletion(
  record: DailyCompletionRecord,
  userId: string = currentUserId(),
): DailyCompletionRecord {
  const history = loadDailyHistory(userId);
  const existing = history.find((row) => row.date === record.date);
  if (existing) return existing;
  const next = [record, ...history]
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, HISTORY_LIMIT);
  try {
    localStorage.setItem(historyKey(userId), JSON.stringify(next));
  } catch {
    // Storage unavailable: the in-memory record still guards this session via
    // the synced study activity, and a later visit will simply re-offer the
    // challenge. Never block a legitimately finished attempt on this.
    console.warn("[daily] Could not persist daily completion on this device.");
  }
  return record;
}

/** Consecutive completed days ending today (or yesterday, like the Home streak). */
export function computeDailyStreak(
  history: readonly DailyCompletionRecord[],
  today: string = dailyDateKey(),
): number {
  const days = new Set(history.map((row) => row.date));
  const cursor = new Date(`${today}T00:00:00`);
  if (!days.has(today)) cursor.setDate(cursor.getDate() - 1);
  let streak = 0;
  while (days.has(dailyDateKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

export function markDailyStarted(date: string, userId: string = currentUserId(), at: number = Date.now()): void {
  try {
    localStorage.setItem(startedKey(userId, date), String(at));
  } catch {}
}

export function loadDailyStartedAt(date: string, userId: string = currentUserId()): number | null {
  try {
    const raw = localStorage.getItem(startedKey(userId, date));
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function loadDailySnapshot(date: string): DailySetQuestion[] | null {
  const snapshot = readJson<DailySnapshot | null>(snapshotKey(date), null);
  if (snapshot && snapshot.date === date && Array.isArray(snapshot.questions) && snapshot.questions.length) {
    return snapshot.questions;
  }
  return null;
}

function saveDailySnapshot(date: string, questions: DailySetQuestion[]): void {
  try {
    localStorage.setItem(snapshotKey(date), JSON.stringify({ date, questions, cachedAt: Date.now() } satisfies DailySnapshot));
  } catch {}
}

function toDailySetQuestion(question: DailyPoolQuestion): DailySetQuestion {
  return {
    id: question.id,
    subject: question.subject,
    topic: question.topic || "",
    year: question.year,
    question: question.question,
    imageUrl: question.imageUrl,
    options: [...question.options],
    answer: question.answer,
    explanation: question.explanation || "",
  };
}

export type DailyConfig = {
  subjects: string[];
  perSubject: number;
  duration: number;
};

const CONFIG_KEY = (userId: string) => `examcore:daily-config:${userId}`;
const CONFIG_DEFAULT: DailyConfig = { subjects: [], perSubject: DAILY_QUESTIONS_PER_SUBJECT, duration: 120 };

export function loadDailyConfig(userId: string = currentUserId()): DailyConfig {
  const parsed = readJson<Partial<DailyConfig> | null>(CONFIG_KEY(userId), null);
  if (!parsed || !Array.isArray(parsed.subjects)) return { ...CONFIG_DEFAULT, subjects: [] };
  const subjects = parsed.subjects.filter((subject): subject is string => typeof subject === "string" && subject.trim() !== "");
  const perSubject = Number.isFinite(parsed.perSubject) && (parsed.perSubject as number) > 0
    ? Math.min(100, Math.floor(parsed.perSubject as number))
    : DAILY_QUESTIONS_PER_SUBJECT;
  const duration = Number.isFinite(parsed.duration) && (parsed.duration as number) > 0
    ? Math.min(600, Math.floor(parsed.duration as number))
    : 120;
  return { subjects, perSubject, duration };
}

export function saveDailyConfig(config: DailyConfig, userId: string = currentUserId()): void {
  try {
    localStorage.setItem(CONFIG_KEY(userId), JSON.stringify(config));
  } catch {}
}

const configKey = (date: string, config: DailyConfig) =>
  `examcore:daily-set:v3:${date}:${config.subjects.join("|")}:${config.perSubject}`;

function loadConfigSnapshot(date: string, config: DailyConfig): DailySetQuestion[] | null {
  const snapshot = readJson<DailySnapshot | null>(configKey(date, config), null);
  if (snapshot && snapshot.date === date && Array.isArray(snapshot.questions) && snapshot.questions.length) {
    return snapshot.questions;
  }
  return null;
}

function saveConfigSnapshot(date: string, config: DailyConfig, questions: DailySetQuestion[]): void {
  try {
    localStorage.setItem(configKey(date, config), JSON.stringify({ date, questions, cachedAt: Date.now() } satisfies DailySnapshot));
  } catch {}
}

/**
 * Builds (and caches) a configured daily set from the downloaded study pool.
 * Deterministic for the same date, subjects, per-subject count and duration.
 * Online refreshes the pool first; offline uses whatever is already downloaded.
 */
export async function getOrCreateDailySetForConfig(
  date: string,
  config: DailyConfig,
): Promise<{ questions: DailySetQuestion[]; fromCache: boolean }> {
  const configured = config.subjects.filter((subject) => subject.trim() !== "");
  if (!configured.length) return { questions: [], fromCache: false };

  const cached = loadConfigSnapshot(date, config);
  if (cached) return { questions: cached, fromCache: true };

  try {
    await syncAllStudyQuestions();
  } catch {
    // Offline or sync failure: fall through to whatever is already downloaded.
  }

  const pool = await offlineDb.studyQuestions.toArray().catch(() => []);
  const selected = selectDailyQuestionsForSubjects(pool, date, configured, config.perSubject).map(toDailySetQuestion);
  if (selected.length) saveConfigSnapshot(date, config, selected);
  return { questions: selected, fromCache: false };
}

/**
 * Returns today's question set, generating and caching it on first load.
 * Online the study pool is refreshed first (incremental, idempotent); offline
 * the already-downloaded pool — or a previously cached snapshot for today —
 * is used, so a loaded challenge can always be finished without internet.
 */
export async function getOrCreateDailySet(date: string = dailyDateKey()): Promise<{
  questions: DailySetQuestion[];
  fromCache: boolean;
}> {
  const snapshot = loadDailySnapshot(date);
  if (snapshot) return { questions: snapshot, fromCache: true };

  try {
    await syncAllStudyQuestions();
  } catch {
    // Offline or sync failure: fall through to whatever is already downloaded.
  }

  const pool = await offlineDb.studyQuestions.toArray().catch(() => []);
  const selected = selectDailyQuestions(pool, date).map(toDailySetQuestion);
  if (selected.length) saveDailySnapshot(date, selected);
  return { questions: selected, fromCache: false };
}
