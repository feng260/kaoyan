import test from 'node:test'
import assert from 'node:assert/strict'
import { buildElasticDemands, planElasticAdjustment, rankImportance, type Tier } from './elasticAdjust'
import type { WindowSnapshotItem } from './adjust'

const item = (id: number, patch: Partial<WindowSnapshotItem> = {}): WindowSnapshotItem => ({
  id, subject: '数学', title: `任务${id}`, planDate: '2026-11-10', minutes: 60,
  status: 'pending', locked: false, ...patch,
})

test('rankImportance: done/locked 固定,弱科与窗口内里程碑默认保护', () => {
  const tiers = rankImportance([
    item(1, { status: 'done' }),
    item(2, { locked: true }),
    item(3, { subject: '英语' }),
    item(4, { subject: '政治' }),
    item(5, { subject: '专业课' }),
  ], {
    hints: [], weakSubjects: ['英语'],
    milestones: new Map([['政治', '2026-11-12'], ['专业课', '2026-12-01']]),
    windowTo: '2026-11-14',
  })
  assert.equal(tiers.get(1), 'fixed')
  assert.equal(tiers.get(2), 'fixed')
  assert.equal(tiers.get(3), 'protect')
  assert.equal(tiers.get(4), 'protect')
  assert.equal(tiers.get(5), 'normal')
})

test('rankImportance: 复习节奏任务固定,用户明确可让/弱科都盖不掉', () => {
  const tiers = rankImportance([
    item(1, { subject: '英语', cadence: 'weekly' }),
    item(2, { subject: '数学', cadence: 'mock' }),
  ], {
    hints: [{ subject: '数学', level: 'elastic' }],
    weakSubjects: ['英语'], milestones: new Map(), windowTo: '2026-11-14',
  })
  assert.equal(tiers.get(1), 'fixed')
  assert.equal(tiers.get(2), 'fixed')
})

test('buildElasticDemands: 固定 cadence 任务不进待动项,没空日也不搬它', () => {
  const before = [
    mk(1, '2026-11-10', 60, { cadence: 'weekly' }),
    mk(2, '2026-11-10', 60),
  ]
  const tiers = new Map<number, Tier>(rankImportance(before, {
    hints: [], weakSubjects: [], milestones: new Map(), windowTo: '2026-11-14',
  }))
  const demands = buildElasticDemands({
    intent: {
      kind: 'unavailable', days: ['2026-11-10'], windows: [], commitments: [],
      tasks: [], newTasks: [], scope: [], clarifyOptions: [],
      note: '', summary: '没空', needClarify: false, clarifyQuestion: '',
    } as any,
    items: before, capacity: new Map([['2026-11-10', 0]]), tiers,
    today: '2026-11-10', windowTo: '2026-11-14',
  })
  assert.deepEqual(demands.map(demand => demand.id), [2])
})

test('弹性: cadence 任务留在没空日也不影响其它任务腾挪', () => {
  const before = [
    mk(1, '2026-11-10', 30, { cadence: 'weekly' }),
    mk(2, '2026-11-10', 60),
  ]
  const tiers = new Map<number, Tier>(rankImportance(before, {
    hints: [], weakSubjects: [], milestones: new Map(), windowTo: '2026-11-14',
  }))
  const demands = buildElasticDemands({
    intent: {
      kind: 'unavailable', days: ['2026-11-10'], windows: [], commitments: [],
      tasks: [], newTasks: [], scope: [], clarifyOptions: [],
      note: '', summary: '没空', needClarify: false, clarifyQuestion: '',
    } as any,
    items: before, capacity: new Map([['2026-11-10', 0]]), tiers,
    today: '2026-11-10', windowTo: '2026-11-14',
  })
  const result = planElasticAdjustment({
    before, tiers, demands,
    capacity: capacityOf({ '2026-11-10': 0, '2026-11-11': 180, '2026-11-12': 180, '2026-11-13': 180, '2026-11-14': 180 }),
    today: '2026-11-10', windowTo: '2026-11-14', hardTo: '2026-11-14', autoExtend: true, milestones: new Map(),
  })
  // 回炉任务日期/分钟原样;被波及的普通任务照常前移
  assert.deepEqual(result.after.find(entry => entry.id === 1), before[0])
  assert.equal(result.after.find(entry => entry.id === 2)!.planDate, '2026-11-11')
  assert.equal(result.overflow.length, 0)
})

test('rankImportance: 用户明确可让覆盖默认保护,明确保护优先于明确可让', () => {
  const tiers = rankImportance([item(1, { subject: '英语' }), item(2, { subject: '数学' })], {
    hints: [
      { subject: '英语', level: 'elastic' },
      { subject: '数学', level: 'elastic' },
      { subject: '数学', level: 'protect' },
    ],
    weakSubjects: ['英语'], milestones: new Map(), windowTo: '2026-11-14',
  })
  assert.equal(tiers.get(1), 'elastic')
  assert.equal(tiers.get(2), 'protect')
})

test('rankImportance: 标题与日期限定只命中对应任务', () => {
  const tiers = rankImportance([
    item(1, { subject: '数学', title: '真题套卷', planDate: '2026-11-10' }),
    item(2, { subject: '数学', title: '错题整理', planDate: '2026-11-10' }),
  ], {
    hints: [{ subject: '数学', title: '错题', date: '2026-11-10', level: 'elastic' }],
    weakSubjects: [], milestones: new Map(), windowTo: '2026-11-14',
  })
  assert.equal(tiers.get(1), 'normal')
  assert.equal(tiers.get(2), 'elastic')
})

test('rankImportance: 冲刺期练习/复习保护,基础期练习可让,新学章节始终保护', () => {
  const tiers = rankImportance([
    item(1, { chapterKind: 'practice', priority: 2 }),
    item(2, { chapterKind: 'review', priority: 2 }),
    item(3, { chapterKind: 'practice', priority: 0 }),
    item(4, { chapterKind: 'review', priority: 1 }),
    item(5, { chapterKind: 'learn', priority: 0 }),
  ], { hints: [], weakSubjects: [], milestones: new Map(), windowTo: '2026-11-14' })
  assert.equal(tiers.get(1), 'protect')
  assert.equal(tiers.get(2), 'protect')
  assert.equal(tiers.get(3), 'elastic')
  assert.equal(tiers.get(4), 'elastic')
  assert.equal(tiers.get(5), 'protect')
})

test('rankImportance: 用户明示优先于阶段规则', () => {
  const tiers = rankImportance([
    item(1, { chapterKind: 'practice', priority: 2 }),
    item(2, { chapterKind: 'learn', priority: 0 }),
  ], {
    hints: [{ subject: '数学', level: 'elastic' }], weakSubjects: [], milestones: new Map(), windowTo: '2026-11-14',
  })
  assert.equal(tiers.get(1), 'elastic') // 冲刺期也可以被用户点名可让
  assert.equal(tiers.get(2), 'elastic')
})

const mk = (id: number, day: string, minutes = 60, patch: Partial<WindowSnapshotItem> = {}) =>
  item(id, { planDate: day, minutes, ...patch })
const tiersOf = (...entries: Array<[number, Tier]>) => new Map<number, Tier>(entries)
const capacityOf = (map: Record<string, number>) => (day: string) => map[day] ?? 0

test('弹性:没空日的任务后移,未受影响日期与任务完全不变', () => {
  const before = [mk(1, '2026-11-10'), mk(2, '2026-11-11'), mk(3, '2026-11-12')]
  const tiers = tiersOf([1, 'normal'], [2, 'normal'], [3, 'normal'])
  const result = planElasticAdjustment({
    before, tiers, demands: [{ id: 1, earliest: '2026-11-10', reason: 'unavailable' }],
    capacity: capacityOf({ '2026-11-10': 0, '2026-11-11': 120, '2026-11-12': 120, '2026-11-13': 120, '2026-11-14': 120 }),
    today: '2026-11-10', windowTo: '2026-11-14', hardTo: '2026-11-14', autoExtend: true, milestones: new Map(),
  })
  assert.equal(result.after.find(i => i.id === 1)!.planDate, '2026-11-11')
  assert.deepEqual(result.after.find(i => i.id === 2), before[1])
  assert.deepEqual(result.after.find(i => i.id === 3), before[2])
  // 原日期和新日期都算被影响:确认窗口必须同时覆盖两头
  assert.deepEqual(result.touchedDays, ['2026-11-10', '2026-11-11'])
})

test('弹性:先缩可让任务给保护任务腾位置', () => {
  const before = [mk(1, '2026-11-10'), mk(2, '2026-11-11', 120)]
  const tiers = tiersOf([1, 'protect'], [2, 'elastic'])
  const result = planElasticAdjustment({
    before, tiers, demands: [{ id: 1, earliest: '2026-11-11', reason: 'unavailable' }],
    capacity: capacityOf({ '2026-11-10': 0, '2026-11-11': 120, '2026-11-12': 120, '2026-11-13': 120, '2026-11-14': 120 }),
    today: '2026-11-10', windowTo: '2026-11-14', hardTo: '2026-11-14', autoExtend: true, milestones: new Map(),
  })
  assert.equal(result.after.find(i => i.id === 2)!.minutes, 60)
  assert.equal(result.after.find(i => i.id === 1)!.planDate, '2026-11-11')
  assert.ok(result.shrinkMinutes >= 60)
})

test('弹性:可让任务后挤一天给保护任务让位', () => {
  const before = [mk(1, '2026-11-10', 60), mk(2, '2026-11-11', 60)]
  const tiers = tiersOf([1, 'protect'], [2, 'elastic'])
  const result = planElasticAdjustment({
    before, tiers, demands: [{ id: 1, earliest: '2026-11-11', targetDate: '2026-11-11', reason: 'unavailable' }],
    capacity: capacityOf({ '2026-11-10': 0, '2026-11-11': 60, '2026-11-12': 60, '2026-11-13': 60, '2026-11-14': 60 }),
    today: '2026-11-10', windowTo: '2026-11-14', hardTo: '2026-11-14', autoExtend: true, milestones: new Map(),
  })
  assert.equal(result.after.find(i => i.id === 2)!.planDate, '2026-11-12')
  assert.equal(result.after.find(i => i.id === 1)!.planDate, '2026-11-11')
})

test('弹性:默认窗口放不下自动延窗,用户指定上限时不延', () => {
  const before = [mk(1, '2026-11-10', 60)]
  const tiers = tiersOf([1, 'normal'])
  const capacity = capacityOf({ '2026-11-10': 0, '2026-11-11': 0, '2026-11-12': 0, '2026-11-13': 0, '2026-11-14': 0, '2026-11-15': 60 })
  const extended = planElasticAdjustment({
    before, tiers, demands: [{ id: 1, earliest: '2026-11-10', reason: 'unavailable' }],
    capacity, today: '2026-11-10', windowTo: '2026-11-14', hardTo: '2026-11-15', autoExtend: true, milestones: new Map(),
  })
  assert.equal(extended.overflow.length, 0)
  assert.equal(extended.after.find(i => i.id === 1)!.planDate, '2026-11-15')
  const fixed = planElasticAdjustment({
    before, tiers, demands: [{ id: 1, earliest: '2026-11-10', reason: 'unavailable' }],
    capacity, today: '2026-11-10', windowTo: '2026-11-14', hardTo: '2026-11-15', autoExtend: false, milestones: new Map(),
  })
  assert.equal(fixed.overflow.length, 1)
})

test('弹性:幂等,且未受影响的保护任务不被动', () => {
  const before = [mk(1, '2026-11-10'), mk(2, '2026-11-12')]
  const tiers = tiersOf([1, 'normal'], [2, 'protect'])
  const input = {
    before, tiers, demands: [{ id: 1, earliest: '2026-11-10', reason: 'unavailable' as const }],
    capacity: capacityOf({ '2026-11-10': 0, '2026-11-11': 60, '2026-11-12': 60 }),
    today: '2026-11-10', windowTo: '2026-11-12', hardTo: '2026-11-12', autoExtend: true, milestones: new Map<string, string>(),
  }
  const first = planElasticAdjustment(input)
  const second = planElasticAdjustment({ ...input, before: first.after })
  assert.deepEqual(second.after, first.after)
  assert.deepEqual(first.after.find(i => i.id === 2), before[1])
})

test('弹性:里程碑前的科目任务不会被推到里程碑之后', () => {
  const before = [mk(1, '2026-11-11', 60, { subject: '数学' })]
  const tiers = tiersOf([1, 'normal'])
  const result = planElasticAdjustment({
    before, tiers, demands: [{ id: 1, earliest: '2026-11-11', reason: 'unavailable' }],
    capacity: capacityOf({ '2026-11-11': 0, '2026-11-12': 60, '2026-11-13': 60 }),
    today: '2026-11-11', windowTo: '2026-11-13', hardTo: '2026-11-13', autoExtend: false,
    milestones: new Map([['数学', '2026-11-11']]),
  })
  assert.equal(result.overflow.length, 1)
  assert.equal(result.after.find(i => i.id === 1)!.planDate, '2026-11-11')
})

test('planElasticAdjustment: 装不下时只删可让任务,保护任务不动', () => {
  // 计划 brief 原文任务 1 为 120 分钟:11-11 容量 120、任务 3 占 60 后,120 分钟的保护任务
  // 在任何实现下都放不下("删掉任务 2"也无法腾出 120→180 的容量),断言与引擎无解;
  // 这里按语义把任务 1 修为 60 分钟,保住「删可让、保护不动」的场景。
  const before = [
    item(1, { planDate: '2026-11-10', minutes: 60, chapterKind: 'learn' }),
    item(2, { planDate: '2026-11-10', minutes: 120, chapterKind: 'practice' }),
    item(3, { planDate: '2026-11-11', minutes: 60, chapterKind: 'learn' }),
  ]
  const capacity = new Map([['2026-11-10', 0], ['2026-11-11', 120]])
  const tiers = new Map<number, Tier>([[1, 'protect'], [2, 'elastic'], [3, 'protect']])
  const result = planElasticAdjustment({
    before, tiers,
    demands: [
      { id: 1, earliest: '2026-11-10', reason: 'unavailable' },
      { id: 2, earliest: '2026-11-10', reason: 'unavailable' },
    ],
    capacity: day => capacity.get(day) ?? 0,
    today: '2026-11-10', windowTo: '2026-11-11', hardTo: '2026-11-11',
    autoExtend: false, milestones: new Map(),
  })
  assert.deepEqual(result.dropped.map(value => value.id), [2])
  assert.equal(result.overflow.length, 0)
  assert.ok(result.after.some(value => value.id === 1))
  assert.ok(!result.after.some(value => value.id === 2))
  assert.match(result.notes.get(2) ?? '', /让位/)
})

test('planElasticAdjustment: 没有可让任务时不删任何东西', () => {
  const before = [item(1, { planDate: '2026-11-10', minutes: 60, chapterKind: 'learn' })]
  const result = planElasticAdjustment({
    before, tiers: new Map([[1, 'protect']]),
    demands: [{ id: 1, earliest: '2026-11-10', reason: 'unavailable' }],
    capacity: () => 0, today: '2026-11-10', windowTo: '2026-11-10', hardTo: '2026-11-10',
    autoExtend: false, milestones: new Map(),
  })
  assert.equal(result.dropped.length, 0)
  assert.equal(result.overflow.length, 1)
})

test('planElasticAdjustment: 已排下的可让任务也按分钟数优先让位,只删到放得下为止', () => {
  const before = [
    item(1, { planDate: '2026-11-10', minutes: 200, chapterKind: 'practice' }),
    item(2, { planDate: '2026-11-10', minutes: 120, chapterKind: 'practice' }),
  ]
  const result = planElasticAdjustment({
    before, tiers: new Map<number, Tier>([[1, 'elastic'], [2, 'elastic']]),
    demands: [
      { id: 1, earliest: '2026-11-10', reason: 'unavailable' },
      { id: 2, earliest: '2026-11-10', reason: 'unavailable' },
    ],
    capacity: capacityOf({ '2026-11-10': 0, '2026-11-11': 120 }),
    today: '2026-11-10', windowTo: '2026-11-11', hardTo: '2026-11-11',
    autoExtend: false, milestones: new Map(),
  })
  assert.deepEqual(result.dropped.map(value => value.id), [1])
  assert.equal(result.overflow.length, 0)
  assert.ok(!result.after.some(value => value.id === 1))
  assert.equal(result.after.find(value => value.id === 2)!.minutes, 120)
  assert.match(result.notes.get(1) ?? '', /让位/)
})

test('planElasticAdjustment: 事件只波及 A 日时不删未波及日 B 的可让任务', () => {
  // 回归:11-10 没空时,11-12 上与本事件无关的可让任务不得被删来给 11-10 让位(规范 §3.3)
  const before = [
    mk(1, '2026-11-10', 120, { chapterKind: 'learn' }),
    mk(2, '2026-11-12', 120, { chapterKind: 'practice' }),
  ]
  const result = planElasticAdjustment({
    before, tiers: tiersOf([1, 'protect'], [2, 'elastic']),
    demands: [{ id: 1, earliest: '2026-11-10', reason: 'unavailable' }],
    capacity: capacityOf({ '2026-11-10': 0, '2026-11-11': 0, '2026-11-12': 120 }),
    today: '2026-11-10', windowTo: '2026-11-12', hardTo: '2026-11-12', autoExtend: false, milestones: new Map(),
  })
  assert.deepEqual(result.dropped, [])
  // 溢出照常上报,保护任务不被删,未波及日的可让任务原样保留
  assert.deepEqual(result.overflow.map(value => value.id), [1])
  assert.deepEqual(result.after.find(value => value.id === 2), before[1])
  assert.deepEqual(result.touchedDays, [])
})

test('planElasticAdjustment: 只能修好一部分溢出时整体回退,不半删', () => {
  // 删掉 3 号只让 1 号排进去、2 号仍溢出:必须整体回退,不能留下删一半的半成品方案
  const before = [
    mk(1, '2026-11-10', 120, { chapterKind: 'learn' }),
    mk(2, '2026-11-10', 120, { chapterKind: 'learn' }),
    mk(3, '2026-11-10', 300, { chapterKind: 'practice' }),
  ]
  const result = planElasticAdjustment({
    before, tiers: tiersOf([1, 'protect'], [2, 'protect'], [3, 'elastic']),
    demands: [
      { id: 1, earliest: '2026-11-10', reason: 'unavailable' },
      { id: 2, earliest: '2026-11-10', reason: 'unavailable' },
    ],
    capacity: capacityOf({ '2026-11-10': 200 }),
    today: '2026-11-10', windowTo: '2026-11-10', hardTo: '2026-11-10', autoExtend: false, milestones: new Map(),
  })
  assert.deepEqual(result.dropped, [])
  assert.deepEqual(result.overflow.map(value => value.id), [1, 2])
  assert.deepEqual(result.after.find(value => value.id === 3), before[2])
  assert.deepEqual(result.touchedDays, [])
})

test('planElasticAdjustment: 被删项的原日期计入 touchedDays,且不生成缩短/顺延说明', () => {
  const before = [
    mk(1, '2026-11-10', 60, { chapterKind: 'learn' }),
    mk(2, '2026-11-10', 120, { chapterKind: 'practice' }),
  ]
  const result = planElasticAdjustment({
    before, tiers: tiersOf([1, 'protect'], [2, 'elastic']),
    demands: [{ id: 1, earliest: '2026-11-10', reason: 'unavailable' }],
    capacity: capacityOf({ '2026-11-10': 60, '2026-11-11': 0 }),
    today: '2026-11-10', windowTo: '2026-11-11', hardTo: '2026-11-11', autoExtend: false, milestones: new Map(),
  })
  assert.deepEqual(result.dropped.map(value => value.id), [2])
  // 被删的是 11-10 的可让任务:该日被调整触及,必须进 touchedDays,确认窗口才能覆盖
  assert.deepEqual(result.touchedDays, ['2026-11-10'])
  assert.match(result.notes.get(2) ?? '', /让位/)
  // 被删项只留「让位」说明,不得再出现缩短/顺延这类错觉说明
  assert.doesNotMatch(result.notes.get(2) ?? '', /缩短|顺延/)
  assert.equal(result.shrinkMinutes, 0)
  assert.deepEqual(result.after.find(value => value.id === 1), before[0])
})
