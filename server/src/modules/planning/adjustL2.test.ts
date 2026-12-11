import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildLedger, compressPendingToFit, expandL2, l2SystemPrompt, normalizeL2Tasks,
  validateIncrementalProposal, validateL2, type L2Mode, type L2Task,
} from './adjustL2'
import { rankImportance } from './elasticAdjust'
import type { AdjustableItem, WindowSnapshotItem } from './adjust'

const DAYS = ['2026-09-29', '2026-09-30', '2026-10-01']
const CAPACITY = new Map([['2026-09-29', 180], ['2026-09-30', 0], ['2026-10-01', 180]])
const PENDING: AdjustableItem[] = [
  { id: 1, subject: '数学', title: '线性代数', planDate: '2026-09-29', minutes: 120, priority: 0, sortOrder: 0 },
  { id: 2, subject: '英语', title: '阅读真题', planDate: '2026-09-30', minutes: 60, priority: 0, sortOrder: 1 },
]
const SUBJECTS = ['数学', '英语', '政治']

test('compressPendingToFit:小缺口按比例收缩,总量恰好塞进容量', () => {
  // 待排 180,容量 168(缺口 12,6.7%)→ 每项缩到 112/120*原值
  const result = compressPendingToFit([
    { id: 1, subject: '数学', title: '线性代数', planDate: '2026-09-29', minutes: 120, priority: 0, sortOrder: 0 },
    { id: 2, subject: '英语', title: '阅读真题', planDate: '2026-09-30', minutes: 60, priority: 0, sortOrder: 1 },
  ], 168)
  assert.ok(result)
  assert.equal(result.total, 168)
  // 120*0.9333≈112、60*0.9333≈56
  assert.deepEqual(result.items.map(item => item.minutes), [112, 56])
  // 用户截图场景:缺口 112/18515≈0.6%,压缩后必然塞得下,不再报"排不下"
})

test('compressPendingToFit:15 分钟下限托不住缺口时返回 null', () => {
  const result = compressPendingToFit([
    { id: 1, subject: '数学', title: '线性代数', planDate: '2026-09-29', minutes: 15, priority: 0, sortOrder: 0 },
    { id: 2, subject: '英语', title: '阅读真题', planDate: '2026-09-30', minutes: 15, priority: 0, sortOrder: 1 },
  ], 10)
  assert.equal(result, null)
})

test('compressPendingToFit:没有缺口时返回 null(调用方原样通过)', () => {
  const items: AdjustableItem[] = [
    { id: 1, subject: '数学', title: '线性代数', planDate: '2026-09-29', minutes: 45, priority: 0, sortOrder: 0 },
  ]
  assert.equal(compressPendingToFit(items, 180), null)
  assert.equal(compressPendingToFit([], 180), null)
})

test('buildLedger:总量/每日容量/白名单/里程碑裁剪', () => {
  const ledger = buildLedger(PENDING, CAPACITY, DAYS, SUBJECTS,
    [{ subject: '英语', date: '2026-10-01', name: '阅读一轮完成' },
     { subject: '英语', date: '2026-09-01', name: '窗口外会被裁掉' }])
  assert.equal(ledger.totalMinutes, 180)
  assert.deepEqual(ledger.dayCapacity, [180, 0, 180])
  assert.deepEqual(ledger.subjects, ['数学', '英语', '政治'])
  assert.deepEqual(ledger.milestones, [{ subject: '英语', date: '2026-10-01', name: '阅读一轮完成' }])
})

test('normalizeL2Tasks:越界/白名单外/非法分钟一律丢弃', () => {
  const raw = [
    { dayOffset: 0, subject: '数学', title: '线性代数', minutes: 120 },
    { dayOffset: 3, subject: '数学', title: '越界', minutes: 30 },
    { dayOffset: 0, subject: '体育', title: '白名单外', minutes: 30 },
    { dayOffset: 1, subject: '英语', title: '负数', minutes: -10 },
  ]
  const tasks = normalizeL2Tasks(raw, buildLedger(PENDING, CAPACITY, DAYS, SUBJECTS, []))
  assert.deepEqual(tasks, [{ dayOffset: 0, subject: '数学', title: '线性代数', minutes: 120 }])
})

test('expandL2:同科同题复用原 id,日期按 dayOffset 展开', () => {
  const tasks: L2Task[] = [
    { dayOffset: 2, subject: '数学', title: '线性代数', minutes: 120 },
    { dayOffset: 2, subject: '英语', title: '阅读真题', minutes: 60 },
  ]
  const target = expandL2(tasks, '2026-09-29', PENDING)
  assert.deepEqual(target.map(item => item.id), [1, 2])
  assert.deepEqual(target.map(item => item.planDate), ['2026-10-01', '2026-10-01'])
})

test('expandL2:同科不同题也复用;无匹配新增 id=0', () => {
  const tasks: L2Task[] = [
    { dayOffset: 0, subject: '数学', title: '换一批题', minutes: 120 },
    { dayOffset: 2, subject: '政治', title: '马原', minutes: 60 },
  ]
  const target = expandL2(tasks, '2026-09-29', PENDING)
  assert.deepEqual(target.map(item => item.id), [1, 0])
  const added = target.find(item => item.id === 0)!
  assert.equal(added.subject, '政治')
  assert.equal(added.planDate, '2026-10-01')
})

test('expandL2:复用的既有任务保留章节与 cadence', () => {
  const pending: AdjustableItem[] = [
    { id: 7, subject: '数学一', title: '函数极限', planDate: '2026-12-12', minutes: 45, priority: 0, sortOrder: 0,
      chapterId: 'math.limit', chapterTitle: '极限与连续 · 学习', chapterKind: 'learn', mastered: false, cadence: null },
    { id: 8, subject: '英语一', title: '本周错题回炉', planDate: '2026-12-12', minutes: 30, priority: 0, sortOrder: 1,
      chapterId: 'english.reading', chapterTitle: '阅读理解 · 复习', chapterKind: 'review', mastered: true, cadence: 'weekly' },
  ]
  const target = expandL2([
    { dayOffset: 0, subject: '数学一', title: '函数极限', minutes: 45 },
    { dayOffset: 1, subject: '英语一', title: '本周错题回炉', minutes: 30 },
  ], '2026-12-11', pending)
  const math = target.find(item => item.id === 7)!
  assert.equal(math.chapterId, 'math.limit')
  assert.equal(math.chapterTitle, '极限与连续 · 学习')
  assert.equal(math.chapterKind, 'learn')
  assert.equal(math.mastered, false)
  assert.equal(math.cadence, null)
  const english = target.find(item => item.id === 8)!
  assert.equal(english.chapterId, 'english.reading')
  assert.equal(english.chapterTitle, '阅读理解 · 复习')
  assert.equal(english.mastered, true)
  assert.equal(english.cadence, 'weekly')
})

test('expandL2:新增任务不带章节字段(由服务端回填)', () => {
  const target = expandL2([{ dayOffset: 0, subject: '政治', title: '马原', minutes: 60 }], '2026-12-11', PENDING)
  const added = target.find(item => item.id === 0)!
  assert.equal(added.chapterId, undefined)
  assert.equal(added.chapterTitle, undefined)
  assert.equal(added.chapterKind, undefined)
  assert.equal(added.mastered, undefined)
  assert.equal(added.cadence, undefined)
})

test('l2SystemPrompt:不再写死考研,声明复习节奏任务已固定并从可重排集合移除', () => {
  const modes: L2Mode[] = ['conserve', 'add', 'drop', 'scope']
  for (const mode of modes) {
    const prompt = l2SystemPrompt(mode)
    // 计划已支持法考/专升本等目标,L2 提示不能只对考研说话
    assert.ok(!prompt.includes('考研'), `mode=${mode} 的系统提示不应写死考研`)
    assert.ok(prompt.includes('复习节奏'), `mode=${mode} 应声明复习节奏任务口径`)
    assert.ok(prompt.includes('固定'), `mode=${mode} 应说明复习节奏任务被固定`)
  }
  // 四档模式的守恒规则仍然各不相同
  assert.ok(l2SystemPrompt('conserve').includes('总量守恒'))
  assert.ok(l2SystemPrompt('add').includes('新增'))
  assert.ok(l2SystemPrompt('drop').includes('删除'))
  assert.ok(l2SystemPrompt('scope').includes('下调'))
})

function snapOf(id: number, day: string, minutes: number, subject = '数学'): WindowSnapshotItem {
  return { id, subject, title: `任务${id}`, planDate: day, minutes, status: 'pending' }
}

test('validateL2:总量守恒被破坏 → 不通过', () => {
  const ledger = buildLedger(PENDING, CAPACITY, DAYS, SUBJECTS, [])
  const broken = [snapOf(1, '2026-09-29', 60), snapOf(2, '2026-10-01', 60)]
  assert.equal(validateL2(broken, ledger).ok, false)
})

test('validateL2:排进容量为 0 的日子 → 不通过', () => {
  const ledger = buildLedger(PENDING, CAPACITY, DAYS, SUBJECTS, [])
  const over = [snapOf(1, '2026-09-30', 120), snapOf(2, '2026-10-01', 60)]
  assert.equal(validateL2(over, ledger).ok, false)
})

test('validateL2:conserve 总量差 2 分钟失败,差 1 分钟放行', () => {
  const ledger = buildLedger(PENDING, CAPACITY, DAYS, SUBJECTS, [])
  const offByTwo = [{ id: 1, subject: '数学', title: '线性代数', planDate: '2026-09-29', minutes: 118, status: 'pending' }]
  assert.equal(validateL2(offByTwo, ledger, { mode: 'conserve' }).ok, false)
  const offByOne = [{ id: 1, subject: '数学', title: '线性代数', planDate: '2026-09-29', minutes: 179, status: 'pending' }]
  assert.equal(validateL2(offByOne, ledger, { mode: 'conserve' }).ok, true)
})

test('validateL2:add 模式总量必须等于原总量加新增', () => {
  const ledger = buildLedger(PENDING, CAPACITY, DAYS, SUBJECTS, [])
  const exact = [
    { id: 1, subject: '数学', title: '线性代数', planDate: '2026-09-29', minutes: 180, status: 'pending' },
    { id: 0, subject: '数学', title: '新增任务', planDate: '2026-10-01', minutes: 60, status: 'pending' },
  ]
  assert.equal(validateL2(exact, ledger, { mode: 'add', allowedDelta: 60 }).ok, true)
  const over = [
    { id: 1, subject: '数学', title: '线性代数', planDate: '2026-09-29', minutes: 180, status: 'pending' },
    { id: 0, subject: '数学', title: '新增任务', planDate: '2026-10-01', minutes: 62, status: 'pending' },
  ]
  assert.equal(validateL2(over, ledger, { mode: 'add', allowedDelta: 60 }).ok, false)
})

test('validateL2:drop 模式只许减少,点名删除的项必须缺席', () => {
  const ledger = buildLedger(PENDING, CAPACITY, DAYS, SUBJECTS, [])
  const dropped = [{ id: 1, subject: '数学', title: '线性代数', planDate: '2026-09-29', minutes: 120, status: 'pending' }]
  assert.equal(validateL2(dropped, ledger, { mode: 'drop', droppedIds: [2] }).ok, true)
  const stillThere = [...dropped, { id: 2, subject: '英语', title: '阅读真题', planDate: '2026-10-01', minutes: 60, status: 'pending' }]
  assert.equal(validateL2(stillThere, ledger, { mode: 'drop', droppedIds: [2] }).ok, false)
})

test('validateL2:scope 模式允许低于原总量', () => {
  const ledger = buildLedger(PENDING, CAPACITY, DAYS, SUBJECTS, [])
  const lowered = [{ id: 1, subject: '数学', title: '线性代数', planDate: '2026-09-29', minutes: 90, status: 'pending' }]
  assert.equal(validateL2(lowered, ledger, { mode: 'scope' }).ok, true)
})

test('validateL2:锁定项出现在重排结果里即失败', () => {
  const ledger = buildLedger(PENDING, CAPACITY, DAYS, SUBJECTS, [])
  const locked: WindowSnapshotItem = {
    id: 2, subject: '英语', title: '阅读真题', planDate: '2026-09-30', minutes: 60, status: 'pending', locked: true,
  }
  const target = [
    { id: 1, subject: '数学', title: '线性代数', planDate: '2026-09-29', minutes: 120, status: 'pending' },
    { id: 2, subject: '英语', title: '阅读真题', planDate: '2026-10-01', minutes: 60, status: 'pending' },
  ]
  const verdict = validateL2(target, ledger, { mode: 'conserve', locked: [locked] })
  assert.equal(verdict.ok, false)
  assert.match(verdict.reason!, /锁定任务「阅读真题」被改动/)
})

test('validateL2:里程碑不推迟;当日或之前允许', () => {
  const ledger = buildLedger(PENDING, CAPACITY, DAYS, SUBJECTS,
    [{ subject: '英语', date: '2026-09-29', name: '单词一轮' }])
  const late = [snapOf(1, '2026-09-29', 120), snapOf(2, '2026-10-01', 60, '英语')]
  assert.equal(validateL2(late, ledger).ok, false)
  const onTime = [snapOf(1, '2026-09-29', 120), snapOf(2, '2026-09-29', 60, '英语')]
  assert.equal(validateL2(onTime, ledger).ok, true)
})

const snap = (id: number, day: string, minutes: number, patch: Partial<WindowSnapshotItem> = {}): WindowSnapshotItem => ({
  id, subject: '数学', title: `任务${id}`, planDate: day, minutes, status: 'pending', ...patch,
})
const incrementalInput = () => ({
  before: [snap(1, DAYS[0], 60), snap(2, DAYS[0], 60), snap(3, DAYS[0], 60, { locked: true })],
  tiers: new Map<number, 'fixed' | 'protect' | 'normal' | 'elastic'>([[1, 'protect'], [2, 'elastic'], [3, 'fixed']]),
  days: DAYS,
  capacity: new Map([[DAYS[0], 120], [DAYS[1], 120], [DAYS[2], 120]]),
  milestones: new Map<string, string>(),
  message: '明天没空',
})

test('增量校验:固定/保护项不能改,drop 只能动可让项', () => {
  const input = incrementalInput()
  assert.equal(validateIncrementalProposal({ changes: [{ id: 1, minutes: 30 }], drops: [] }, input).ok, false)
  assert.equal(validateIncrementalProposal({ changes: [{ id: 3, dayOffset: 1 }], drops: [] }, input).ok, false)
  assert.equal(validateIncrementalProposal({ changes: [], drops: [1] }, input).ok, false)
  assert.equal(validateIncrementalProposal({ changes: [], drops: [2] }, input).ok, true)
})

test('增量校验:越窗、超容量、超缩短上限都拒绝', () => {
  const input = incrementalInput()
  assert.equal(validateIncrementalProposal({ changes: [{ id: 2, dayOffset: 9 }], drops: [] }, input).ok, false)
  // 可让 60 最多缩到 30
  assert.equal(validateIncrementalProposal({ changes: [{ id: 2, minutes: 20 }], drops: [] }, input).ok, false)
  // 保护项可改日期但不能缩
  assert.equal(validateIncrementalProposal({ changes: [{ id: 1, dayOffset: 1 }], drops: [] }, input).ok, true)
  // 第三天只剩 30 分钟,再塞 60 就超容量
  const tight = { ...input, capacity: new Map([[DAYS[0], 120], [DAYS[1], 120], [DAYS[2], 30]]) }
  assert.equal(validateIncrementalProposal({ changes: [{ id: 2, dayOffset: 2 }], drops: [] }, tight).ok, false)
})

test('增量校验:合法增量返回应用后的快照,未提及项保持原样', () => {
  const input = incrementalInput()
  const checked = validateIncrementalProposal({
    changes: [{ id: 2, dayOffset: 1, minutes: 45 }], drops: [],
  }, input)
  assert.equal(checked.ok, true)
  const after = checked.after!
  assert.equal(after.find(item => item.id === 2)!.planDate, DAYS[1])
  assert.equal(after.find(item => item.id === 2)!.minutes, 45)
  assert.deepEqual(after.find(item => item.id === 1), input.before[0])
  assert.deepEqual(after.find(item => item.id === 3), input.before[2])
})

test('增量校验:复习节奏任务在真实分级下是固定项,改日期/缩短/删除都被拒', () => {
  const cadence = snap(9, DAYS[0], 30, { subject: '英语', cadence: 'weekly' })
  const before = [snap(1, DAYS[0], 60), cadence]
  // 与服务里的真实路径一致:分级统一来自 rankImportance,用户「明确可让」也盖不掉 cadence
  const tiers = rankImportance(before, {
    hints: [{ subject: '英语', level: 'elastic' }],
    weakSubjects: [], milestones: new Map(), windowTo: DAYS[2],
  })
  assert.equal(tiers.get(9), 'fixed')
  const input = {
    before, tiers, days: DAYS,
    capacity: new Map(DAYS.map(day => [day, 180] as const)),
    milestones: new Map<string, string>(),
    message: '明天没空',
  }
  assert.equal(validateIncrementalProposal({ changes: [{ id: 9, dayOffset: 1 }], drops: [] }, input).ok, false)
  assert.equal(validateIncrementalProposal({ changes: [{ id: 9, minutes: 15 }], drops: [] }, input).ok, false)
  assert.equal(validateIncrementalProposal({ changes: [], drops: [9] }, input).ok, false)
  // 合法增量不碰 cadence:返回的快照里它原样保留
  const checked = validateIncrementalProposal({ changes: [{ id: 1, dayOffset: 1 }], drops: [] }, input)
  assert.equal(checked.ok, true)
  assert.deepEqual(checked.after!.find(entry => entry.id === 9), cadence)
})
