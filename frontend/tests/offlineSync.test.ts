import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chunk,
  removedCacheKeys,
  isQuotaError,
  toNumericId,
  isDownloadableExamId,
  hasCompleteQuestionManifest,
  restoreRemainingSeconds,
  syncSinceForOwner,
} from "../src/offline/syncUtils.ts";

test("sync watermarks are only reused for the account that created them", () => {
  assert.equal(syncSinceForOwner({ ownerId: "student-1", since: "2026-01-01T00:00:00Z" }, "student-1"), "2026-01-01T00:00:00Z");
  assert.equal(syncSinceForOwner({ ownerId: "student-1", since: "2026-01-01T00:00:00Z" }, "student-2"), undefined);
  assert.equal(syncSinceForOwner({ since: "2026-01-01T00:00:00Z" }, "student-1"), undefined);
});

test("question sync verifies every manifest id rather than only the local row count", () => {
  assert.equal(hasCompleteQuestionManifest([1, 2], 2, new Set(["1", "2"])), true);
  assert.equal(hasCompleteQuestionManifest([1, 2], 2, new Set(["1", "3"])), false);
  assert.equal(hasCompleteQuestionManifest([1], 2, new Set(["1", "2"])), false);
});

test("restoreRemainingSeconds subtracts offline elapsed time", () => {
  assert.equal(restoreRemainingSeconds(60, 10_000, 25_000), 45);
});

test("restoreRemainingSeconds preserves zero and expires an elapsed countdown", () => {
  assert.equal(restoreRemainingSeconds(0, 10_000, 10_000), 0);
  assert.equal(restoreRemainingSeconds(3, 10_000, 14_000), 0);
});

test("restoreRemainingSeconds ignores invalid saved timer values", () => {
  assert.equal(restoreRemainingSeconds(undefined, 10_000, 10_000), null);
  assert.equal(restoreRemainingSeconds(-1, 10_000, 10_000), null);
});

test("chunk splits arrays into fixed-size batches", () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunk([], 10), []);
  assert.deepEqual(chunk([1, 2, 3], 0), [[1], [2], [3]]);
});

test("removedCacheKeys finds local ids missing from the server manifest", () => {
  const local = [
    { cacheKey: "e:1", id: 1 },
    { cacheKey: "e:2", id: 2 },
    { cacheKey: "e:3", id: "3" },
  ];
  const serverIds = new Set([1, 3]);
  assert.deepEqual(removedCacheKeys(local, serverIds), ["e:2"]);
});

test("removedCacheKeys keeps everything when server has all ids", () => {
  const local = [
    { cacheKey: "e:1", id: 1 },
    { cacheKey: "e:2", id: 2 },
  ];
  assert.deepEqual(removedCacheKeys(local, new Set([1, 2])), []);
});

test("isQuotaError detects quota/storage failures", () => {
  assert.equal(isQuotaError({ name: "QuotaExceededError" }), true);
  assert.equal(isQuotaError({ name: "NS_ERROR_DOM_QUOTA_REACHED" }), true);
  assert.equal(isQuotaError({ code: 22 }), true);
  assert.equal(isQuotaError(new Error("Storage is full")), true);
  assert.equal(isQuotaError(new Error("Network down")), false);
  assert.equal(isQuotaError(null), false);
});

test("toNumericId normalises ids", () => {
  assert.equal(toNumericId("12"), 12);
  assert.equal(toNumericId(12), 12);
  assert.ok(Number.isNaN(toNumericId("abc")));
});

test("isDownloadableExamId accepts real exam ids and rejects timestamp pollution", () => {
  assert.equal(isDownloadableExamId(1), true);
  assert.equal(isDownloadableExamId("42"), true);
  assert.equal(isDownloadableExamId(Date.now()), false);
  assert.equal(isDownloadableExamId("1700000000000"), false);
  assert.equal(isDownloadableExamId(0), false);
  assert.equal(isDownloadableExamId("abc"), false);
});