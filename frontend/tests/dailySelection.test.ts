import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  dailyDateKey,
  selectDailyQuestions,
  selectDailyQuestionsForSubjects,
  type DailyPoolQuestion,
} from '../src/offline/dailySelection.ts'

function pool(subjects: number, perSubject: number): DailyPoolQuestion[] {
  const rows: DailyPoolQuestion[] = []
  for (let s = 0; s < subjects; s += 1) {
    for (let i = 0; i < perSubject; i += 1) {
      const id = s * 1000 + i + 1
      rows.push({
        cacheKey: `JAMB:Subject${s}:${id}`,
        id,
        examType: 'JAMB',
        subject: `Subject${s}`,
        topic: `Topic${i % 5}`,
        year: 2020,
        question: `Subject${s} question number ${i + 1}?`,
        options: ['A', 'B', 'C', 'D'],
        answer: 0,
      })
    }
  }
  return rows
}

function countsBySubject(rows: DailyPoolQuestion[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(row.subject, (counts.get(row.subject) || 0) + 1)
  return counts
}

test('daily selection picks exactly 4 subjects with 20 questions each', () => {
  const selected = selectDailyQuestions(pool(6, 30), '2026-12-15')
  const counts = countsBySubject(selected)
  assert.equal(counts.size, 4)
  assert.equal(selected.length, 80)
  for (const count of counts.values()) assert.equal(count, 20)
  assert.equal(new Set(selected.map((q) => q.id)).size, 80)
})

test('daily selection is deterministic for the same date and pool order', () => {
  const all = pool(6, 30)
  const first = selectDailyQuestions(all, '2026-12-15')
  const second = selectDailyQuestions([...all].reverse(), '2026-12-15')
  assert.deepEqual(
    first.map((q) => q.id),
    second.map((q) => q.id),
  )
})

test('daily selection differs between dates', () => {
  const all = pool(8, 30)
  const today = selectDailyQuestions(all, '2026-12-15')
  const tomorrow = selectDailyQuestions(all, '2026-12-16')
  assert.notDeepEqual(
    today.map((q) => q.id),
    tomorrow.map((q) => q.id),
  )
})

test('daily selection deduplicates by cache key and question text', () => {
  const duplicated = [...pool(5, 25), ...pool(5, 25)]
  const selected = selectDailyQuestions(duplicated, '2026-12-15')
  assert.equal(selected.length, 80)
  assert.equal(new Set(selected.map((q) => q.cacheKey)).size, 80)
})

test('daily selection takes what a small subject has and skips invalid rows', () => {
  const rows = [
    ...pool(3, 5),
    { ...pool(1, 1)[0], id: 999, cacheKey: 'bad', subject: 'Subject0', question: '   ' },
    { ...pool(1, 1)[0], id: 1000, cacheKey: 'bad2', subject: 'Subject0', options: ['only'] },
  ]
  const selected = selectDailyQuestions(rows, '2026-12-15')
  assert.equal(selected.length, 15)
  assert.equal(countsBySubject(selected).size, 3)
})

test('configured selection respects the chosen subjects and is deterministic', () => {
  const all = pool(6, 30)
  const selected = selectDailyQuestionsForSubjects(all, '2026-12-15', ['Subject1', 'Subject4'], 15)
  assert.equal(selected.length, 30)
  assert.ok(selected.every((question) => question.subject === 'Subject1' || question.subject === 'Subject4'))
  const again = selectDailyQuestionsForSubjects(all, '2026-12-15', ['Subject1', 'Subject4'], 15)
  assert.deepEqual(selected.map((q) => q.id), again.map((q) => q.id))
})

test('dailyDateKey formats the local calendar date', () => {
  assert.equal(dailyDateKey(new Date(2026, 0, 5)), '2026-01-05')
  assert.equal(dailyDateKey(new Date(2026, 11, 15)), '2026-12-15')
})
