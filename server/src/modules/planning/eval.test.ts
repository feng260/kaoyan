import test from 'node:test'
import assert from 'node:assert/strict'
import { runSampleEval, titleSpecificityOf, evaluatePlan, samplePlanSpec } from './eval'
import { compilePlanSpec } from './planSpec'

test('eval: 样例计划没有硬错误、时段齐全、周不重复、科目配额不漂移', () => {
  const metrics = runSampleEval(180)
  assert.equal(metrics.errorCount, 0)
  assert.equal(metrics.slotCoverage, 1)
  assert.equal(metrics.repeatedWeeks, 0)
  assert.ok(metrics.utilization >= 0.7, `utilization=${metrics.utilization}`)
  assert.ok(metrics.cadenceCoverage > 0.5, `cadenceCoverage=${metrics.cadenceCoverage}`)
  for (const subject of metrics.subjects) {
    assert.ok(Math.abs(subject.deviation) <= 0.4,
      `${subject.subject} 配额偏离 ${subject.deviation}`)
  }
})

test('titleSpecificity: 数出带可验收口径的标题占比', () => {
  const items = [
    { title: '极限:教材精读 + 课后基础题 10 道' },
    { title: '真题套卷限时 180 分钟' },
    { title: '认真复习' },
    { title: '夯实基础' },
  ]
  assert.equal(titleSpecificityOf(items), 0.5)
  assert.equal(titleSpecificityOf([]), 1)
  // 整份样例计划也要能算出来，且落在 0..1
  const spec = samplePlanSpec(180)
  const metrics = evaluatePlan(spec, compilePlanSpec(spec))
  assert.ok(metrics.titleSpecificity >= 0 && metrics.titleSpecificity <= 1)
})

test('phaseTilt: 基础期数学、冲刺期政治的分布差异可量化', () => {
  const spec = samplePlanSpec(180)
  const foundation = spec.stages.find(stage => stage.phase === 'foundation')!
  const sprint = spec.stages.find(stage => stage.phase === 'sprint')!
  const item = (stageOrder: number, subject: string, day: string) => ({
    stageOrder, subject, title: `${subject}任务`, planDate: new Date(`${day}T00:00:00.000Z`),
    minutes: 100, priority: 0, sortOrder: 0,
  })
  const plan = {
    stages: [],
    items: [
      item(foundation.sortOrder, '数学二', foundation.startDate),
      item(sprint.sortOrder, '政治', sprint.startDate),
    ],
  }
  const metrics = evaluatePlan(spec, plan)
  assert.equal(metrics.phaseTilt, 1)
  assert.equal(metrics.phaseTiltBySubject['政治'], 1)
  assert.equal(metrics.phaseTiltBySubject['数学二'], -1)
})

import { chapterMetricsOf } from './eval'
import type { SyllabusPlan } from './knowledge/syllabus'

const syllabusFixture: SyllabusPlan = {
  subjects: [{
    subject: '数学',
    units: [
      { chapterIds: ['math.limit'], chapterTitles: ['极限与连续'], title: '极限与连续', kind: 'learn', estHours: 10, mastered: false, weekStart: '2026-01-05', weekEnd: '2026-01-11', minutes: 300 },
      { chapterIds: ['math.limit'], chapterTitles: ['极限与连续'], title: '极限与连续', kind: 'learn', estHours: 10, mastered: false, weekStart: '2026-01-12', weekEnd: '2026-01-18', minutes: 300 },
      { chapterIds: ['math.limit'], chapterTitles: ['极限与连续'], title: '极限计算专题', kind: 'practice', estHours: 10, mastered: false, weekStart: '2026-02-09', weekEnd: '2026-02-15', minutes: 1200 },
      { chapterIds: ['math.errors'], chapterTitles: ['高频错题回炉'], title: '高频错题回炉', kind: 'review', estHours: 10, mastered: true, weekStart: '2026-02-16', weekEnd: '2026-02-22', minutes: 100 },
    ],
  }, {
    // 无内容包科目：minutes 不得进入 drift / packedMinutes / 倾斜口径
    subject: '英语',
    units: null,
  }],
  overflowUnits: 2,
  stretchSplitUnits: 1,
  mergedUnits: 0,
}

const itemsFixture = [
  { subject: '数学', title: '极限:教材精读 + 课后题 10 道', minutes: 300, chapterId: 'math.limit', chapterTitle: '极限与连续', chapterKind: 'learn' as const },
  { subject: '数学', title: '认真复习', minutes: 300 },
  { subject: '英语', title: '阅读精读', minutes: 200 },
]

test('chapterMetricsOf: 覆盖率 / 漂移 / 拉伸比 / 薄弱倾斜', () => {
  const metrics = chapterMetricsOf(syllabusFixture, itemsFixture, [{ name: '数学', weak: true }, { name: '英语', weak: false }])
  // 单元分钟 = 1900，已覆盖 300
  assert.equal(metrics.chapterCoverage, 0.16)
  // 有包科目总分钟 600，其中无章节 300
  assert.equal(metrics.chapterDrift, 0.5)
  // 同一单元两周切片合成 600 分钟 / 10h → stretch 1；练习 1200/10h → 2；回顾单元不参与
  assert.equal(metrics.unitStretch.p50, 1)
  assert.equal(metrics.unitStretch.p95, 2)
  assert.equal(metrics.stretchRate, 0)
  // 本 fixture 里带章节的任务只有 learn，practice/review 占比为 0
  assert.equal(metrics.personalityTilt, 0)
  // 无 syllabus 时给默认值
  const empty = chapterMetricsOf(null, itemsFixture, [])
  assert.equal(empty.chapterCoverage, 1)
  assert.equal(empty.chapterDrift, 0)
})
