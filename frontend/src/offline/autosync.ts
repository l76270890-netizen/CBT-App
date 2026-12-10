import { apiRequest } from "../api";
import { saveCachedExams, syncAllQuestions } from "./questions";
import { syncAllStudyQuestions } from "./study";

// ---------------------------------------------------------------------------
// Automatic background resource synchronisation.
//
// Runs (when online and signed in): after login, on app load, when the
// connection returns, when the app comes back to the foreground, on a
// 30-minute timer, and whenever the service worker wakes up via Background
// Sync / Periodic Background Sync and a client is available to receive it.
//
// It prepares, in priority order: the CBT question bank (incremental,
// watermark-based), all Study Questions (fingerprint-based, see study.ts),
// and the exam catalogue used by the Exams/Subjects pages offline.
// Everything is ADD/UPDATE only — sync never deletes local resources.
//
// Platform limit (PWA): browsers decide if/when Background Sync fires and a
// service worker cannot write to this app's Dexie stores or use its
// cross-origin cookie-authenticated API by itself. So when ExamCore is
// fully closed with no client running, the wake-up is recorded and the
// download completes on the next foreground run. Guaranteed downloads
// while the app is completely closed are only possible in a native Android
// build (WorkManager). See sw.js.
// ---------------------------------------------------------------------------

const WIFI_ONLY_KEY = "examcore:wifi-only-downloads";
const MIN_INTERVAL_MS = 30 * 60 * 1000;

let running = false;
let lastRunAt = 0;

export function isWifiOnlyDownloadsEnabled(): boolean {
  try {
    return localStorage.getItem(WIFI_ONLY_KEY) === "1";
  } catch {
    return false;
  }
}

export function setWifiOnlyDownloadsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(WIFI_ONLY_KEY, enabled ? "1" : "0");
  } catch {
    // localStorage may be unavailable (private mode); the setting is best-effort.
  }
}

function hasSession(): boolean {
  try {
    return !!localStorage.getItem("cbt_user");
  } catch {
    return false;
  }
}

function connectionSkipReason(): string | null {
  if (typeof navigator === "undefined") return null;
  if (!navigator.onLine) return "offline";
  const connection = (navigator as any).connection as { type?: string; saveData?: boolean } | undefined;
  if (connection?.saveData) return "data-saver";
  if (isWifiOnlyDownloadsEnabled() && connection?.type === "cellular") return "cellular";
  return null;
}

// Mirrors mapExamRecords in pages/Exams.tsx; keep the two in step.
async function syncExamCatalog(): Promise<void> {
  try {
    const payload = await apiRequest<unknown>("/api/exams");
    const data: any[] = Array.isArray(payload)
      ? payload
      : Array.isArray((payload as any)?.exams)
        ? (payload as any).exams
        : [];
    const exams = data
      .filter((exam) => exam && typeof exam === "object")
      .map((exam: any) => ({
        id: String(exam.id ?? ""),
        title: String(exam.title ?? "Untitled exam"),
        examType: String(exam.examType ?? ""),
        subjects: Array.isArray(exam.subjects)
          ? exam.subjects.filter((subject: unknown): subject is string => typeof subject === "string")
          : typeof exam.subject === "string"
            ? exam.subject.split(",").map((subject: string) => subject.trim()).filter(Boolean)
            : [],
        year: Number(exam.year) || 0,
        duration: Number(exam.duration) || 0,
        totalQuestions: typeof exam.totalQuestions === "number" ? exam.totalQuestions : undefined,
        cachedAt: Date.now(),
      }))
      .filter((exam) => exam.id);
    if (exams.length) await saveCachedExams(exams);
  } catch (error) {
    console.warn("[autosync] Exam catalogue sync failed; cached exams preserved.", error);
  }
}

export async function registerBackgroundSyncTags(): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const registration = (await navigator.serviceWorker.ready) as any;
    if (typeof registration?.sync?.register === "function") {
      try {
        await registration.sync.register("examcore-background-sync");
      } catch {
        // Background Sync unsupported/denied (e.g. iOS Safari): foreground runs still cover sync.
      }
    }
    if (typeof registration?.periodicSync?.register === "function") {
      try {
        await registration.periodicSync.register("examcore-periodic-sync", {
          minInterval: 12 * 60 * 60 * 1000,
        });
      } catch {
        // Periodic Background Sync needs a permission grant and Chromium;
        // absence is expected on most platforms and is not an error.
      }
    }
  } catch {
    // Service worker not ready yet; tags are re-registered on the next run.
  }
}

export async function runBackgroundSync(options?: { force?: boolean }): Promise<boolean> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return false;
  if (!hasSession()) return false;
  if (running) return false;
  if (!options?.force && lastRunAt > 0 && Date.now() - lastRunAt < MIN_INTERVAL_MS) return false;
  if (connectionSkipReason()) return false;

  running = true;
  lastRunAt = Date.now();
  try {
    await syncAllQuestions();
    await syncAllStudyQuestions();
    await syncExamCatalog();
    void registerBackgroundSyncTags();
    return true;
  } finally {
    running = false;
  }
}

export function startBackgroundSync(): void {
  if (typeof window === "undefined") return;
  void registerBackgroundSyncTags();

  const runThrottled = () => {
    void runBackgroundSync();
  };
  const runForced = () => {
    void runBackgroundSync({ force: true });
  };

  window.addEventListener("online", runForced);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") runThrottled();
  });
  window.setInterval(runThrottled, MIN_INTERVAL_MS);

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (event) => {
      if ((event.data as { type?: string } | undefined)?.type === "EXAMCORE_BACKGROUND_SYNC") {
        runForced();
      }
    });
  }
}
