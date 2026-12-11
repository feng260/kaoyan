import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSyllabusPlan, type SyllabusWeek } from './syllabus'
import { normalizeBrief } from '../document'
import type { SubjectPack } from './types'

const pack: SubjectPack = {
  name: '测试数学',
  aliases: [],
  chapters: [
    { id: 'm.a.learn', chapter: 'm.a', title: '章节A', estHours: 10, kind: 'learn' },
    { id: 'm.a.practice', chapter: 'm.a', title: 'A专题', estHours: 5, kind: 'practice' },
    { id: 'm.b.learn', chapter: 'm.b', title: '章节B', estHours: 10, kind: 'learn', prereq: 'm.a' },
    { id: 'm.b.practice', chapter: 'm.b', title: 'B专题', estHours: 5, kind: 'practice' },
    { id: 'm.papers.review', chapter: 'm.papers', title: '真题套卷', estHours: 5, kind: 'review' },
  ],
  resources: [],
}

function weekRows(options: { sprint?: boolean } = {}): SyllabusWeek[] {
  const rows: SyllabusWeek[] = [
    { stageOrder: 0, weekIndex: 0, phase: 'foundation', startDate: '2026-01-05', endDate: '2026-01-11', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
    { stageOrder: 0, weekIndex: 1, phase: 'foundation', startDate: '2026-01-12', endDate: '2026-01-18', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
    { stageOrder: 0, weekIndex: 2, phase: 'foundation', startDate: '2026-01-19', endDate: '2026-01-25', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
    { stageOrder: 1, weekIndex: 0, phase: 'strengthen', startDate: '2026-01-26', endDate: '2026-02-01', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
    { stageOrder: 1, weekIndex: 1, phase: 'strengthen', startDate: '2026-02-02', endDate: '2026-02-08', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
  ]
  if (options.sprint !== false) {
    rows.push(
      { stageOrder: 2, weekIndex: 0, phase: 'sprint', startDate: '2026-02-09', endDate: '2026-02-15', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
      { stageOrder: 2, weekIndex: 1, phase: 'sprint', startDate: '2026-02-16', endDate: '2026-02-22', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
    )
  }
  return rows
}

function run(remaining: number, over: { masteredChapters?: string[] } = {}, options: { sprint?: boolean; pack?: SubjectPack | null } = {}) {
  const brief = normalizeBrief({
    examSubjects: [{ name: '数学', remainingMinutes: remaining, ...over }],
    availability: [],
    availabilityConfirmed: true,
  })
  return buildSyllabusPlan({
    targetType: '考研',
    brief,
    weeks: weekRows(options),
    foundation: '一般',
    weakSubjects: [],
    resolvePack: () => options.pack === undefined ? pack : options.pack,
  })
}

const sum = (values: number[]) => values.reduce((acc, value) => acc + value, 0)

test('buildSyllabusPlan: 总量守恒，三轮各落各的阶段类，无溢出', () => {
  const plan = run(6000)
  const units = plan.subjects[0].units!
  assert.equal(sum(units.map(unit => unit.minutes)), 6000)
  const weeksOf = (kind: string) => new Set(units.filter(unit => unit.kind === kind).map(unit => unit.weekStart))
  const foundation = new Set(weekRows().filter(week => week.phase === 'foundation').map(week => week.startDate))
  const strengthen = new Set(weekRows().filter(week => week.phase === 'strengthen').map(week => week.startDate))
  const sprint = new Set(weekRows().filter(week => week.phase === 'sprint').map(week => week.startDate))
  for (const start of weeksOf('learn')) assert.ok(foundation.has(start), `learn 落在 ${start}`)
  for (const start of weeksOf('practice')) assert.ok(strengthen.has(start), `practice 落在 ${start}`)
  for (const start of weeksOf('review')) assert.ok(sprint.has(start), `review 落在 ${start}`)
  assert.equal(plan.overflowUnits, 0)
})

test('buildSyllabusPlan: 已掌握章节透传到单元的 mastered 标记', () => {
  const plan = run(6000, { masteredChapters: ['m.b'] })
  const learn = plan.subjects[0].units!.filter(unit => unit.kind === 'learn')
  assert.equal(learn.find(unit => unit.chapterIds.includes('m.a'))!.mastered, false)
  assert.equal(learn.find(unit => unit.chapterIds.includes('m.b'))!.mastered, true)
})

test('buildSyllabusPlan: 没有冲刺阶段时 review 溢出到最后一周并计数', () => {
  const plan = run(6000, {}, { sprint: false })
  const units = plan.subjects[0].units!
  const review = units.filter(unit => unit.kind === 'review')
  assert.ok(review.length > 0)
  assert.ok(review.every(unit => unit.weekStart === '2026-02-02'))
  assert.ok(plan.overflowUnits >= 1)
  assert.equal(sum(units.map(unit => unit.minutes)), 6000)
})

test('buildSyllabusPlan: 无内容包的科目 units 为 null', () => {
  const plan = run(6000, {}, { pack: null })
  assert.equal(plan.subjects[0].units, null)
})

test('buildSyllabusPlan: 强化期超短时 practice 按容量收缩，不再溢出到冲刺期', () => {
  const brief = normalizeBrief({
    examSubjects: [{ name: '数学', remainingMinutes: 6000 }],
    availability: [],
    availabilityConfirmed: true,
  })
  const weeks: SyllabusWeek[] = [
    { stageOrder: 0, weekIndex: 0, phase: 'foundation', startDate: '2026-01-05', endDate: '2026-01-11', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
    { stageOrder: 0, weekIndex: 1, phase: 'foundation', startDate: '2026-01-12', endDate: '2026-01-18', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
    { stageOrder: 0, weekIndex: 2, phase: 'foundation', startDate: '2026-01-19', endDate: '2026-01-25', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
    // 只有一周强化期:内容权重下的 practice 分钟远大于这一周的容量
    { stageOrder: 1, weekIndex: 0, phase: 'strengthen', startDate: '2026-01-26', endDate: '2026-02-01', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
    { stageOrder: 2, weekIndex: 0, phase: 'sprint', startDate: '2026-02-02', endDate: '2026-02-08', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
    { stageOrder: 2, weekIndex: 1, phase: 'sprint', startDate: '2026-02-09', endDate: '2026-02-15', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
  ]
  const plan = buildSyllabusPlan({
    targetType: '考研', brief, weeks, foundation: '一般', weakSubjects: [], resolvePack: () => pack,
  })
  const units = plan.subjects[0].units!
  assert.equal(sum(units.map(unit => unit.minutes)), 6000)
  assert.equal(plan.overflowUnits, 0)
  assert.ok(units.filter(unit => unit.kind === 'practice').every(unit => unit.weekStart === '2026-01-26'))
  assert.ok(units.filter(unit => unit.kind === 'review').every(unit => unit.weekStart >= '2026-02-02'))
})