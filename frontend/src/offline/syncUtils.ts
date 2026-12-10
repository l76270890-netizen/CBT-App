// Pure, dependency-free helpers for the offline question synchroniser.
// Kept separate from Dexie so they can be unit-tested in Node.

export type SyncState = {
  /** Authenticated account that owns this incremental watermark. */
  ownerId?: string;
  /** ISO timestamp of the last successful sync (incremental watermark). */
  since?: string;
  /** Total questions the server reported at last sync. */
  total?: number;
  /** Questions stored locally at last successful verification. */
  stored?: number;
  /** Epoch ms of the last successful sync. */
  syncedAt?: number;
};

export function syncSinceForOwner(state: SyncState, ownerId?: string): string | undefined {
  return ownerId && state.ownerId === ownerId ? state.since : undefined;
}

export function hasCompleteQuestionManifest(
  manifestIds: number[],
  total: number,
  localIds: Set<string>,
): boolean {
  return manifestIds.length === total && manifestIds.every((id) => localIds.has(String(id)));
}

/** Restore a saved countdown using only local timestamps, including an expired zero. */
export function restoreRemainingSeconds(
  savedSeconds: unknown,
  updatedAt: unknown,
  now = Date.now(),
): number | null {
  if (typeof savedSeconds !== "number" || !Number.isFinite(savedSeconds) || savedSeconds < 0) return null;
  const savedAt = typeof updatedAt === "number" && Number.isFinite(updatedAt) ? updatedAt : now;
  const elapsed = Math.max(0, Math.floor((now - savedAt) / 1000));
  return Math.max(0, Math.floor(savedSeconds) - elapsed);
}

/** Split an array into fixed-size batches for IndexedDB bulk writes. */
export function chunk<T>(items: T[], size: number): T[][] {
  const safeSize = Math.max(1, Math.floor(size) || 1);
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    out.push(items.slice(i, i + safeSize));
  }
  return out;
}

/**
 * Return the cacheKeys of locally stored questions whose ids are NOT present in
 * the server manifest (i.e. deleted server-side). Comparison is numeric when
 * possible so "12" and 12 match.
 */
export function removedCacheKeys(
  local: { cacheKey: string; id: string | number }[],
  serverIds: Set<number>,
): string[] {
  const removed: string[] = [];
  for (const row of local) {
    const numeric = Number(row.id);
    const present = Number.isFinite(numeric) && serverIds.has(numeric);
    if (!present) removed.push(row.cacheKey);
  }
  return removed;
}

/** True when an error is a browser storage-quota / persistence failure. */
export function isQuotaError(error: unknown): boolean {
  const e = error as { name?: string; message?: string; code?: number } | null;
  if (!e) return false;
  if (e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED") return true;
  if (typeof e.code === "number" && (e.code === 22 || e.code === 1014)) return true;
  const msg = (e.message || "").toLowerCase();
  return msg.includes("quota") || msg.includes("storage") || msg.includes("disk");
}

/** Normalise a server id / local id to a number for set membership. */
export function toNumericId(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * True for ids that belong to a real downloadable exam (small positive DB
 * integers). Result entries previously written into the exams store used a
 * timestamp id (~1.7e12); this filters those out without deleting any data.
 */
export function isDownloadableExamId(id: unknown): boolean {
  const n = Number(id);
  return Number.isFinite(n) && n > 0 && n < 1_000_000_000_000;
}