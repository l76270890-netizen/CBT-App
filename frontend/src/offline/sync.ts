import { apiRequest } from "../api";
import { offlineDb, type OfflineAttempt, type StudyActivity } from "./db";
import { markAttemptFailed, markAttemptSynced } from "./attempts";
import {
  clearPendingAttempts as clearPendingNovelAttempts,
  getPendingAttempts as getPendingNovelAttempts,
  getPendingProgress,
  markProgressSynced,
} from "../novelStore";

let syncing = false;

function hasCachedSession(): boolean {
  try {
    return Boolean(localStorage.getItem("cbt_user"));
  } catch {
    return false;
  }
}

async function markStudyActivity(activity: StudyActivity, status: "synced" | "failed", syncError?: string) {
  if (activity.id) await offlineDb.studyActivity.update(activity.id, { status, syncError });
}

async function syncStudyActivity(activity: StudyActivity): Promise<void> {
  await apiRequest("/api/save-result", {
    method: "POST",
    body: JSON.stringify({
      title: `${activity.subject}${activity.topic ? ` - ${activity.topic}` : ""}`,
      score: activity.score,
      total: activity.total,
      duration: activity.duration || "0m",
      status: activity.total > 0 && activity.score / activity.total >= 0.5 ? "Passed" : "Failed",
      mode: "study",
      examType: activity.examType || "GENERAL",
      clientAttemptId: activity.clientActivityId,
    }),
  });
  await markStudyActivity(activity, "synced");
}

async function syncOne(attempt: OfflineAttempt): Promise<void> {
  if (attempt.mode === "study") {
    await markAttemptSynced(attempt.clientAttemptId);
    return;
  }

  if (attempt.examId) {
    for (const subjectScore of attempt.subjectScores) {
      if (!subjectScore.subject) continue;
      await apiRequest("/api/attempts", {
        method: "POST",
        body: JSON.stringify({
          examId: attempt.examId,
          subject: subjectScore.subject,
          score: subjectScore.score,
          total: subjectScore.total,
          clientAttemptId: `${attempt.clientAttemptId}:${subjectScore.subject}`,
        }),
      });
    }
  }

  await apiRequest("/api/save-result", {
    method: "POST",
    body: JSON.stringify({
      title: attempt.examTitle || attempt.subject || "Exam",
      score: attempt.score,
      total: attempt.total,
      duration: attempt.duration || "0m",
      status: attempt.total > 0 && attempt.score / attempt.total >= 0.5 ? "Passed" : "Failed",
      mode: attempt.mode || "exam",
      examType: attempt.examType || "GENERAL",
      clientAttemptId: attempt.clientAttemptId,
    }),
  });

  await markAttemptSynced(attempt.clientAttemptId);
}

function loadLegacyNovelAttempts(): Record<string, unknown>[] {
  try {
    const saved = JSON.parse(localStorage.getItem("novel_pending_attempts") || "[]");
    return Array.isArray(saved) ? saved.filter((item) => item && typeof item === "object") : [];
  } catch {
    return [];
  }
}

async function syncNovelAttempts(): Promise<{ synced: number; failed: number }> {
  const indexedDbRows = await getPendingNovelAttempts();
  const legacyRows = loadLegacyNovelAttempts();
  const byId = new Map<string, Record<string, unknown>>();
  for (const row of legacyRows) {
    if (row.clientAttemptId) byId.set(String(row.clientAttemptId), row as unknown as Record<string, unknown>);
  }
  for (const row of indexedDbRows) byId.set(row.clientAttemptId, row as unknown as Record<string, unknown>);
  const attempts = [...byId.values()];
  if (!attempts.length) return { synced: 0, failed: 0 };

  const result = await apiRequest<any>("/api/novels/attempts/sync", {
    method: "POST",
    body: JSON.stringify({ attempts }),
  });
  if (result?.success === false) throw new Error("Could not save novel practice results.");
  const submittedIds = attempts
    .map((attempt) => String(attempt.clientAttemptId || ""))
    .filter(Boolean);
  const acceptedIds = new Set(
    Array.isArray(result?.accepted)
      ? result.accepted.map((id: unknown) => String(id))
      : submittedIds,
  );
  const completedIds = submittedIds.filter((id) => acceptedIds.has(id));
  if (completedIds.length) {
    await clearPendingNovelAttempts(completedIds);
    try {
      localStorage.setItem("novel_pending_attempts", JSON.stringify(
        legacyRows.filter((attempt) => !acceptedIds.has(String(attempt.clientAttemptId || ""))),
      ));
    } catch (error) {
      console.warn("Could not update saved novel attempts", error);
    }
  }
  return { synced: completedIds.length, failed: submittedIds.length - completedIds.length };
}

async function syncNovelProgress(): Promise<{ synced: number; failed: number }> {
  const rows = await getPendingProgress();
  let synced = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      const { novelId, updatedAt, ...progress } = row;
      const result = await apiRequest<any>(`/api/novels/${novelId}/progress`, {
        method: "POST",
        body: JSON.stringify(progress),
      });
      if (result?.success === false) throw new Error("Could not save reading progress.");
      await markProgressSynced(novelId, updatedAt);
      synced += 1;
    } catch (error) {
      failed += 1;
      console.warn("Could not save novel reading progress", error);
    }
  }
  return { synced, failed };
}

export async function syncPendingAttempts(): Promise<{ synced: number; failed: number }> {
  if (!hasCachedSession() || syncing || typeof navigator !== "undefined" && !navigator.onLine) return { synced: 0, failed: 0 };
  syncing = true;
  let synced = 0;
  let failed = 0;
  try {
    const rows = await offlineDb.attempts.where("status").anyOf("pending", "failed").toArray();
    for (const row of rows) {
      try {
        await syncOne(row);
        synced += 1;
      } catch (error) {
        failed += 1;
        await markAttemptFailed(row.clientAttemptId, error instanceof Error ? error.message : "Synchronization failed.");
      }
    }
    const studyRows = await offlineDb.studyActivity.where("status").anyOf("pending", "failed").toArray();
    for (const row of studyRows) {
      try {
        await syncStudyActivity(row);
        synced += 1;
      } catch (error) {
        failed += 1;
        await markStudyActivity(row, "failed", error instanceof Error ? error.message : "Synchronization failed.");
      }
    }
    try {
      const novelResult = await syncNovelAttempts();
      synced += novelResult.synced;
      failed += novelResult.failed;
    } catch (error) {
      failed += 1;
      console.warn("Could not save novel practice results", error);
    }
    try {
      const progressResult = await syncNovelProgress();
      synced += progressResult.synced;
      failed += progressResult.failed;
    } catch (error) {
      failed += 1;
      console.warn("Could not save novel reading progress", error);
    }
  } finally {
    syncing = false;
  }
  return { synced, failed };
}

export function startOfflineSync(): void {
  if (typeof window === "undefined") return;
  const run = () => { void syncPendingAttempts(); };
  window.addEventListener("online", run);
  window.setTimeout(run, 1500);
  window.setInterval(run, 60000);
}

export { syncAllQuestions } from "./questions";
