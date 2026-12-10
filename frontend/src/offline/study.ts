import { offlineDb, toCloneable, type StudyActivity, type StudyQuestion } from "./db";
import { cacheQuestionImage, checkStorageAvailable } from "./questions";
import { apiRequest } from "../api";
import { toAnswerIndex } from "../answerUtils";

function normalizeStudyQuestion(raw: any, examType: string, subject: string): StudyQuestion | null {
  if (!raw || !raw.question) return null;
  const options = Array.isArray(raw.options)
    ? raw.options.filter((option: unknown): option is string => typeof option === "string" && option.trim() !== "")
    : ["A", "B", "C", "D", "E"]
        .map((letter) => raw.options?.[letter])
        .filter((option: unknown): option is string => typeof option === "string" && option.trim() !== "");
  if (options.length < 4 || options.some((option: unknown) => typeof option !== "string")) return null;
  const answer = toAnswerIndex(raw.answer ?? raw.correctAnswer);
  const year = Number(raw.year);
  return {
    cacheKey: `${examType}:${raw.id ?? `${subject}-${String(raw.question).slice(0, 40)}`}`,
    id: raw.id ?? `${subject}-${String(raw.question).slice(0, 40)}`,
    examType,
    subject: raw.subject || subject,
    topic: raw.topic || "",
    year: Number.isFinite(year) ? year : undefined,
    question: String(raw.question),
    options: options.map((option: string) => String(option)),
    answer,
    explanation: raw.explanation || "",
    imageUrl: raw.imageUrl || raw.image_url || undefined,
    cachedAt: Date.now(),
  };
}

export async function cacheStudyMeta(examType: string, data: any): Promise<void> {
  const topicsBySubject = data?.topicsBySubject && typeof data.topicsBySubject === "object" ? data.topicsBySubject : {};
  const availability = data?.availability && typeof data.availability === "object" ? data.availability : {};
  await offlineDb.studyMeta.put(toCloneable({ examType, topicsBySubject, availability, cachedAt: Date.now() }));
}

export async function loadStudyMeta(examType: string) {
  return offlineDb.studyMeta.get(examType);
}

export async function cacheStudyQuestions(examType: string, subject: string, rows: any[]): Promise<StudyQuestion[]> {
  const questions = rows
    .map((row) => normalizeStudyQuestion(row, examType, subject))
    .filter((row): row is StudyQuestion => Boolean(row));
  if (questions.length) await offlineDb.studyQuestions.bulkPut(toCloneable(questions));
  for (const question of questions) {
    if (question.imageUrl) await cacheQuestionImage(question.imageUrl);
  }
  return questions;
}

export async function loadStudyQuestions(examType: string, subject: string, topic?: string, year?: string): Promise<StudyQuestion[]> {
  const rows = await offlineDb.studyQuestions.where("examType").equals(examType).toArray();
  const filtered = rows.filter((row) =>
    row.subject.toLowerCase() === subject.toLowerCase() &&
    (!topic || row.topic.toLowerCase() === topic.toLowerCase()) &&
    (!year || /^all$/i.test(year) || row.year === Number(year))
  );
  return filtered.sort((a, b) => (b.year || 0) - (a.year || 0));
}

export async function studyQuestionCountsBySubject(examType: string): Promise<Record<string, number>> {
  const rows = await offlineDb.studyQuestions.where("examType").equals(examType).toArray();
  const counts: Record<string, number> = {};
  for (const row of rows) {
    if (!row.subject) continue;
    counts[row.subject] = (counts[row.subject] || 0) + 1;
  }
  return counts;
}

export async function studyAvailability(examType: string): Promise<Record<string, Record<string, Record<string, number>>>> {
  const rows = await offlineDb.studyQuestions.where("examType").equals(examType).toArray();
  const availability: Record<string, Record<string, Record<string, number>>> = {};
  for (const row of rows) {
    if (!row.subject) continue;
    const topic = row.topic || "General";
    const year = row.year ? String(row.year) : "Unknown";
    const subject = (availability[row.subject] ||= {});
    const years = (subject[topic] ||= {});
    years[year] = (years[year] || 0) + 1;
  }
  return availability;
}

// ---------------------------------------------------------------------------
// Automatic Study Question synchronisation.
//
// Drives off GET /api/study/meta availability counts: a subject is only
// re-downloaded when its (topic/year) count fingerprint changed, its local
// count no longer matches, or it has not been refreshed for a week (covers
// in-place text edits that do not change counts). Writes go through
// cacheStudyQuestions (bulkPut by cacheKey), so re-runs are idempotent and
// never duplicate. Sync only ever ADDS/UPDATES rows: a failed or partial
// sync leaves previously downloaded questions untouched. Progress is saved
// per subject, so an interrupted sync resumes where it left off.
// ---------------------------------------------------------------------------

const STUDY_SYNC_STATE_KEY = "examcore:study-sync:state";
const STUDY_SUBJECT_REFRESH_MS = 7 * 24 * 60 * 60 * 1000;

type StudySubjectSyncState = { fingerprint: string; count: number; fetchedAt: number };
type StudySyncState = { ownerId?: string; subjects: Record<string, StudySubjectSyncState>; syncedAt?: number };

let studySyncing = false;

function loadStudySyncState(): StudySyncState {
  try {
    const raw = localStorage.getItem(STUDY_SYNC_STATE_KEY);
    const parsed: StudySyncState = raw ? JSON.parse(raw) as StudySyncState : { subjects: {} };
    return {
      ownerId: typeof parsed.ownerId === "string" ? parsed.ownerId : undefined,
      subjects: parsed.subjects && typeof parsed.subjects === "object" ? parsed.subjects : {},
    };
  } catch {
    return { subjects: {} };
  }
}

function saveStudySyncState(state: StudySyncState): void {
  try {
    localStorage.setItem(STUDY_SYNC_STATE_KEY, JSON.stringify(state));
  } catch {
    // localStorage may be unavailable (private mode); sync still works per-session.
  }
}

function availabilityFingerprint(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  return Object.keys(value as Record<string, unknown>)
    .sort()
    .map((key) => `${key}=${availabilityFingerprint((value as Record<string, unknown>)[key])}`)
    .join(";");
}

function availabilityCount(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (!value || typeof value !== "object") return 0;
  return Object.values(value as Record<string, unknown>).reduce<number>((sum, entry) => sum + availabilityCount(entry), 0);
}

export async function syncAllStudyQuestions(): Promise<{ subjects: number; questions: number }> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return { subjects: 0, questions: 0 };
  if (studySyncing) return { subjects: 0, questions: 0 };
  studySyncing = true;
  let syncedSubjects = 0;
  let storedQuestions = 0;
  try {
    await checkStorageAvailable();
    const meta = await apiRequest<any>("/api/study/meta");
    const availability =
      meta?.availability && typeof meta.availability === "object" ? (meta.availability as Record<string, Record<string, unknown>>) : {};
    const state = loadStudySyncState();
    let ownerId: string | undefined;
    try {
      const user = JSON.parse(localStorage.getItem("cbt_user") || "null");
      if (user?.user_id != null) ownerId = String(user.user_id);
    } catch {}
    if (!ownerId || state.ownerId !== ownerId) state.subjects = {};
    state.ownerId = ownerId;
    const examTypes = Array.from(
      new Set([
        ...(Array.isArray(meta?.examTypes) ? (meta.examTypes as unknown[]).map((value) => String(value)) : []),
        ...Object.keys(availability),
      ]),
    );

    for (const examType of examTypes) {
      const bySubject = availability[examType];
      if (!bySubject || typeof bySubject !== "object") continue;
      const localRows = await offlineDb.studyQuestions.where("examType").equals(examType).toArray().catch(() => []);
      const localCountFor = (subject: string) =>
        localRows.filter((row) => row.subject.toLowerCase() === subject.toLowerCase()).length;

      for (const subject of Object.keys(bySubject)) {
        const subjectAvailability = bySubject[subject];
        if (!availabilityCount(subjectAvailability)) continue;
        const key = `${examType}:${subject}`;
        const previous = state.subjects[key];
        const updatedAt = meta?.updatedAtBySubject?.[examType]?.[subject] || "";
        const fingerprint = `${availabilityFingerprint(subjectAvailability)};updatedAt=${updatedAt}`;
        const localCount = localCountFor(subject);
        const stale = !previous || Date.now() - previous.fetchedAt > STUDY_SUBJECT_REFRESH_MS;
        if (previous && previous.fingerprint === fingerprint && previous.count === localCount && !stale) continue;

        try {
          const params = new URLSearchParams({ examType, subject, all: "1" });
          const payload = await apiRequest<any>(`/api/study/questions?${params.toString()}`);
          const rows = Array.isArray(payload) ? payload : Array.isArray(payload?.questions) ? payload.questions : [];
          const expectedCount = availabilityCount(subjectAvailability);
          if (rows.length < expectedCount) {
            throw new Error(`Incomplete study question response for ${examType}/${subject}.`);
          }
          const cached = await cacheStudyQuestions(examType, subject, rows);
          if (cached.length < expectedCount) {
            throw new Error(`Could not save all study questions for ${examType}/${subject}.`);
          }
          const afterRows = await offlineDb.studyQuestions.where("examType").equals(examType).toArray().catch(() => []);
          const recount = afterRows.filter((row) => row.subject.toLowerCase() === subject.toLowerCase()).length;
          state.subjects[key] = { fingerprint, count: recount, fetchedAt: Date.now() };
          saveStudySyncState(state);
          syncedSubjects += 1;
          storedQuestions += cached.length;
        } catch (error) {
          // Leave the saved state untouched so this subject is retried next run;
          // already-downloaded questions stay exactly as they are.
          console.warn(`[autosync] Study sync failed for ${examType}/${subject}; will retry.`, error);
        }
      }
    }
    state.syncedAt = Date.now();
    saveStudySyncState(state);
  } catch (error) {
    console.warn("[autosync] Study question sync could not run; saved questions are preserved.", error);
  } finally {
    studySyncing = false;
  }
  return { subjects: syncedSubjects, questions: storedQuestions };
}

export async function queueStudyActivity(activity: Omit<StudyActivity, "id" | "status" | "createdAt">): Promise<void> {
  const existing = await offlineDb.studyActivity.where("clientActivityId").equals(activity.clientActivityId).first();
  if (existing) return;
  await offlineDb.studyActivity.put(toCloneable({ ...activity, status: "pending", createdAt: Date.now() }));
}

export async function pendingStudyActivityCount(): Promise<number> {
  return offlineDb.studyActivity.where("status").anyOf("pending", "failed").count();
}
