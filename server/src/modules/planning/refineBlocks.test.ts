import test from 'node:test'
import assert from 'node:assert/strict'
import { blockChapterSets, blockWeekUnits, chunkWeeks, hasUnits } from './refineBlocks'
import type { SpecWeek } from './planSpec'
import type { SyllabusPlan } from './knowledge/syllabus'

function week(index: number, startDate: string): SpecWeek {
  return { index, startDate, endDate: startDate, focus: '', targetMinutes: 1500, tasks: [] }
}

const weeks = [week(0, '2026-01-05'), week(1, '2026-01-12'), week(2, '2026-01-19')]

const syllabus: SyllabusPlan = {
  subjects: [
    {
      subject: '数学',
      units: [
        { chapterIds: ['math.limit'], chapterTitles: ['极限与连续'], title: '极限与连续', kind: 'learn', estHours: 16, mastered: false, weekStart: '2026-01-05', weekEnd: '2026-01-11', minutes: 600 },
        { chapterIds: ['math.a', 'math.b'], chapterTitles: ['章节A', '章节B'], title: '章节A + 章节B', kind: 'learn', estHours: 20, mastered: true, weekStart: '2026-01-12', weekEnd: '2026-01-18', minutes: 400 },
      ],
    },
    { subject: '英语', units: null },
  ],
  overflowUnits: 0,
  stretchSplitUnits: 0,
  mergedUnits: 0,
}

test('chunkWeeks: 按 ≤8 周分块，最后一块收尾', () => {
  const many = Array.from({ length: 10 }, (_, index) => week(index, `2026-01-${String(5 + index * 7).padStart(2, '0')}`))
  const chunks = chunkWeeks(many)
  assert.deepEqual(chunks.map(chunk => chunk.length), [8, 2])
  assert.deepEqual(chunkWeeks(weeks).map(chunk => chunk.length), [3])
})

test('blockWeekUnits: 按时段周装单元，没有单元的周给空清单', () => {
  const blocks = blockWeekUnits(weeks, syllabus, ['数学', '英语'])
  assert.equal(blocks.length, 3)
  assert.deepEqual(blocks[0].units.map(unit => unit.chapterIds), [['math.limit']])
  assert.equal(blocks[0].units[0].subject, '数学')
  assert.deepEqual(blocks[1].units[0].chapterIds, ['math.a', 'math.b'])
  assert.equal(blocks[1].units[0].mastered, true)
  assert.deepEqual(blocks[2].units, [])
  assert.equal(hasUnits(blocks), true)
})

test('blockChapterSets: 合并单元的两章都进允许集，周序与清单严格对齐', () => {
  const sets = blockChapterSets(weeks, syllabus, ['数学', '英语'])
  assert.equal(sets.length, 3)
  assert.deepEqual([...(sets[0].get('数学')?.keys() ?? [])], ['math.limit'])
  assert.deepEqual([...(sets[1].get('数学')?.keys() ?? [])], ['math.a', 'math.b'])
  assert.equal(sets[0].get('英语'), undefined)
  assert.equal(sets[2].get('数学'), undefined)
})