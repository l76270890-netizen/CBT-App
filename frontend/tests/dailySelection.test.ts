import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  dailyDateKey,
  selectDailyQuestions,
  type DailyPoolQuestion,
} from '../src/offline/dailySelection.ts'

function pool(size: number): DailyPoolQuestion[] {
  return Array.from({ length: size }, (_, i) => ({
    cacheKey: `JAMB:Subject${i % 4}:${i + 1}`,
    id: i + 1,
    examType: 'JAMB',
    subject: `Subject${i % 4}`,
    topic: `Topic${i % 5}`,
    year: 2020,
    question: `Question number ${i + 1}?`,
    options: ['A', 'B', 'C', 'D'],
    answer: 0,
  }))
}

test('daily selection is deterministic for the same date and pool order', () => {
  const first = selectDailyQuestions(pool(50), '2026-12-15')
  const second = selectDailyQuestions([...pool(50)].reverse(), '2026-12-15')
  assert.deepEqual(
    first.map((q) => q.id),
    second.map((q) => q.id),
  )
})

test('daily selection differs between dates and never repeats a question', () => {
  const today = selectDailyQuestions(pool(50), '2026-12-15')
  const tomorrow = selectDailyQuestions(pool(50), '2026-12-16')
  assert.notDeepEqual(
    today.map((q) => q.id),
    tomorrow.map((q) => q.id),
  )
  assert.equal(new Set(today.map((q) => q.id)).size, today.length)
  assert.equal(today.length, 10)
})

test('daily selection deduplicates by cache key and question text', () => {
  const duplicated = [...pool(12), ...pool(12)]
  const selected = selectDailyQuestions(duplicated, '2026-12-15', 50)
  assert.equal(selected.length, 12)
  assert.equal(new Set(selected.map((q) => q.cacheKey)).size, 12)
})

test('daily selection caps at the pool size and skips invalid rows', () => {
  const rows = [
    ...pool(3),
    { ...pool(1)[0], id: 999, cacheKey: 'bad', question: '   ' },
    { ...pool(1)[0], id: 1000, cacheKey: 'bad2', options: ['only'] },
  ]
  const selected = selectDailyQuestions(rows, '2026-12-15')
  assert.equal(selected.length, 3)
})

test('dailyDateKey formats the local calendar date', () => {
  assert.equal(dailyDateKey(new Date(2026, 0, 5)), '2026-01-05')
  assert.equal(dailyDateKey(new Date(2026, 11, 15)), '2026-12-15')
})
