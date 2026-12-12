import test from 'node:test'
import assert from 'node:assert/strict'
import { buildAdjustmentOptions, type AdjustmentOption, type BuildOptionsInput } from './planOptions'
import type { PlanBrief } from './document'
import type { WindowSnapshotItem } from './adjust'

function brief(over: Partial<PlanBrief> = {}): PlanBrief {
  return {
    summary: '', goals: [], constraints: [], focus: [], materials: [], notes: [],
    examSubjects: [
      { name: '数学', progress: '一轮', scope: '高数', remainingMinutes: 400, milestone: '强化', milestoneDate: '2026-11-05', milestoneMinutes: 200, estimated: false },
      { name: '英语', progress: '单词', scope: '阅读', remainingMinutes: 200, milestone: '', milestoneDate: '', milestoneMinutes: 0, estimated: false },
    ],
    availability: [1, 2, 3, 4, 5, 6, 7].map(weekday => ({ weekday, windows: [{ start: '08:00', end: '12:00' }] })),
    fixedCommitments: [], periods: [], availabilityConfirmed: true, commitmentsConfirmed: true,
    ...over,
  }
}

function item(id: number, planDate: string, minutes: number, subject: string, over: Partial<WindowSnapshotItem> = {}): WindowSnapshotItem {
  return {
    id, subject, title: `${subject}任务${id}`, planDate, minutes, status: 'pending',
    locked: false, priority: 1, sortOrder: id, ...over,
  }
}

function input(items: WindowSnapshotItem[], capacity: Record<string, number>, over: Partial<BuildOptionsInput> = {}): BuildOptionsInput {
  return {
    before: items,
    windowFrom: '2026-11-03',
    windowTo: '2026-11-04',
    examDate: '2026-12-01',
    capacity: new Map(Object.entries(capacity)),
    dailyCapacity: () => 0,
    brief: brief(),
    ...over,
  }
}

function lockedOf(option: AdjustmentOption, id: number): WindowSnapshotItem {
  const found = option.after.find(entry => entry.id === id)
  assert.ok(found, `方案 ${option.id} 丢掉了锁定项 ${id}`)
  return found!
}

test('compress:一天不可用时缩短/顺延,锁定项不动,不删除任何任务', () => {
  const done = item(1, '2026-11-03', 30, '数学', { status: 'done' })
  const locked = item(2, '2026-11-03', 30, '英语', { locked: true })
  const open = [
    item(3, '2026-11-03', 60, '数学'),
    item(4, '2026-11-04', 60, '数学'),
    item(5, '2026-11-04', 60, '英语'),
  ]
  const options = buildAdjustmentOptions(input([done, locked, ...open], { '2026-11-03': 120, '2026-11-04': 0, '2026-11-05': 240 }, {
    windowTo: '2026-11-05',
  }))
  const compress = options.find(option => option.id === 'compress')
  assert.ok(compress, '应给出压缩方案')
  assert.equal(compress!.impact.removedCount, 0)
  assert.ok(compress!.impact.movedCount > 0)
  const kept = lockedOf(compress!, 2)
  assert.equal(kept.planDate, '2026-11-03')
  assert.equal(kept.minutes, 30)
  const keptDone = compress!.after.find(entry => entry.id === 1)
  assert.ok(keptDone, '方案必须包含 done 项')
})

test('spill:溢出项挪到窗口后;越过里程碑则不可行', () => {
  const open = [item(3, '2026-11-04', 60, '数学')]
  // 窗口内 03 号放得下 60,但 04 号容量为 0;顺延窗口 05..18 有容量
  const base = input(open, { '2026-11-03': 60, '2026-11-04': 0 }, {
    brief: brief({
      examSubjects: [
        { name: '数学', progress: '', scope: '', remainingMinutes: 400, milestone: '强化', milestoneDate: '2026-11-04', milestoneMinutes: 200, estimated: false },
      ],
    }),
  })
  const blocked = buildAdjustmentOptions({ ...base, dailyCapacity: () => 120 })
  assert.equal(blocked.find(option => option.id === 'spill'), undefined, '越过里程碑不应给出顺延方案')

  const allowed = buildAdjustmentOptions({
    ...base,
    brief: brief({ examSubjects: [
      { name: '数学', progress: '', scope: '', remainingMinutes: 400, milestone: '强化', milestoneDate: '2026-11-20', milestoneMinutes: 200, estimated: false },
    ] }),
    dailyCapacity: () => 120,
  })
  const spill = allowed.find(option => option.id === 'spill')
  assert.ok(spill, '应给出顺延方案')
  assert.equal(spill!.impact.removedCount, 0)
  const movedItem = spill!.after.find(entry => entry.id === 3)
  assert.ok(movedItem && movedItem.planDate > '2026-11-04')
})

test('drop:删除最少的非锁定项,锁定项一次都不删', () => {
  const locked = item(2, '2026-11-04', 20, '数学', { locked: true })
  const open = [
    item(3, '2026-11-04', 90, '数学', { priority: 0 }),
    item(4, '2026-11-04', 90, '英语', { priority: 2 }),
  ]
  // 档位取代旧的弱科/优先级启发:可让先删,普通排在后面
  const options = buildAdjustmentOptions(input([locked, ...open], { '2026-11-03': 0, '2026-11-04': 150 }, {
    tiers: new Map([[3, 'normal'], [4, 'elastic']]),
  }))
  const drop = options.find(option => option.id === 'drop')
  assert.ok(drop, '应给出删减方案')
  assert.equal(drop!.impact.removedCount, 1, '删一条就够,不应多删')
  const keptLocked = lockedOf(drop!, 2)
  assert.equal(keptLocked.planDate, '2026-11-04')
  assert.equal(drop!.after.some(entry => entry.id === 2), true)
  assert.equal(drop!.after.some(entry => entry.id === 4), false, '先删可让任务,普通任务留到最后')
})

test('调整方案不再包含 lower_target,也不带 profileAfter', () => {
  const options = buildAdjustmentOptions({
    before: [
      { id: 1, subject: '数学', title: 'A', planDate: '2026-11-10', minutes: 60, status: 'pending' },
      { id: 2, subject: '数学', title: 'B', planDate: '2026-11-10', minutes: 60, status: 'pending' },
    ],
    windowFrom: '2026-11-10', windowTo: '2026-11-12', examDate: '2026-11-20',
    capacity: new Map([['2026-11-10', 60], ['2026-11-11', 60], ['2026-11-12', 60]]),
    dailyCapacity: () => 60,
    brief: brief(),
  })
  assert.ok(options.every(option => option.id !== ('lower_target' as any)))
  assert.ok(options.every(option => !('profileAfter' in option)))
})

test('方案去重、推荐顺序固定且最多 3 条', () => {
  const open = [
    item(3, '2026-11-03', 60, '数学'),
    item(4, '2026-11-03', 60, '数学'),
    item(5, '2026-11-03', 60, '英语'),
  ]
  const options = buildAdjustmentOptions(input(open, { '2026-11-03': 0, '2026-11-04': 100 }, {
    dailyCapacity: () => 120,
  }))
  assert.ok(options.length <= 3)
  const order = ['compress', 'spill', 'drop']
  const indexes = options.map(option => order.indexOf(option.id))
  assert.deepEqual(indexes, [...indexes].sort((a, b) => a - b))
  const keys = options.map(option => JSON.stringify(option.changes))
  assert.equal(new Set(keys).size, keys.length)
})

test('所有方案都保留 done 项并原样保留锁定项', () => {
  const done = item(1, '2026-11-03', 45, '英语', { status: 'done' })
  const locked = item(2, '2026-11-04', 30, '数学', { locked: true })
  const open = [
    item(3, '2026-11-04', 90, '数学', { priority: 0 }),
    item(4, '2026-11-04', 90, '英语', { priority: 2 }),
  ]
  const options = buildAdjustmentOptions(input([done, locked, ...open], { '2026-11-03': 60, '2026-11-04': 150 }))
  assert.ok(options.length > 0)
  for (const option of options) {
    assert.ok(option.after.some(entry => entry.id === 1), `${option.id} 丢了 done 项`)
    assert.equal(lockedOf(option, 2).planDate, '2026-11-04')
    assert.equal(lockedOf(option, 2).minutes, 30)
    assert.ok(option.changes.length > 0)
  }
})

test('复习节奏任务固定:任何方案都不挪/不缩/不删,且照常占用当天容量', () => {
  const cadence = item(2, '2026-11-04', 30, '数学', { cadence: 'weekly' })
  const open = [
    item(3, '2026-11-04', 90, '数学', { priority: 0 }),
    item(4, '2026-11-04', 90, '英语', { priority: 2 }),
  ]
  const options = buildAdjustmentOptions(input([cadence, ...open], { '2026-11-03': 60, '2026-11-04': 150 }, {
    dailyCapacity: () => 120,
  }))
  assert.ok(options.length > 0)
  for (const option of options) {
    // 回炉任务在每条方案里都原样保留(不移动、不缩短、不删除)
    const kept = option.after.find(entry => entry.id === 2)
    assert.ok(kept, `${option.id} 丢了复习节奏任务`)
    assert.equal(kept!.planDate, '2026-11-04')
    assert.equal(kept!.minutes, 30)
    assert.equal(kept!.cadence, 'weekly')
    assert.ok(option.changes.every(change => change.id !== 2), `${option.id} 把复习节奏任务算进了变动`)
    // 它的 30 分钟仍占当天容量:当天可用只有 150,排给可动项的额度不能超过 120
    const openLoad = option.after
      .filter(entry => entry.planDate === '2026-11-04' && entry.id !== 2)
      .reduce((sum, entry) => sum + entry.minutes, 0)
    assert.ok(openLoad <= 120, `${option.id} 没给复习节奏任务留出容量:${openLoad}`)
  }
  // drop 也不能拿它开刀:当天超载时删的是可动项
  const drop = options.find(option => option.id === 'drop')!
  assert.equal(drop.after.some(entry => entry.id === 2), true)
  assert.equal(drop.impact.removedCount, 1)
})

test('compress: 优先缩可让任务,保护任务不缩', () => {
  const options = buildAdjustmentOptions({
    before: [
      { id: 1, subject: '数学', title: '保护', planDate: '2026-11-10', minutes: 60, status: 'pending' },
      { id: 2, subject: '数学', title: '可让', planDate: '2026-11-10', minutes: 60, status: 'pending' },
    ],
    windowFrom: '2026-11-10', windowTo: '2026-11-10', examDate: '2026-11-20',
    capacity: new Map([['2026-11-10', 90]]), dailyCapacity: () => 90,
    brief: brief(),
    tiers: new Map([[1, 'protect'], [2, 'elastic']]),
  })
  const compress = options.find(option => option.id === 'compress')!
  const keep = compress.after.find(value => value.id === 1)!
  const shrink = compress.after.find(value => value.id === 2)!
  assert.equal(keep.minutes, 60)
  assert.ok(shrink.minutes < 60)
})

test('drop: 只删可让/普通,保护任务永不删', () => {
  const options = buildAdjustmentOptions({
    before: [
      { id: 1, subject: '数学', title: '保护', planDate: '2026-11-10', minutes: 60, status: 'pending' },
      { id: 2, subject: '数学', title: '可让', planDate: '2026-11-10', minutes: 60, status: 'pending' },
    ],
    windowFrom: '2026-11-10', windowTo: '2026-11-10', examDate: '2026-11-20',
    capacity: new Map([['2026-11-10', 60]]), dailyCapacity: () => 60,
    brief: brief(),
    tiers: new Map([[1, 'protect'], [2, 'elastic']]),
  })
  const drop = options.find(option => option.id === 'drop')!
  assert.ok(drop.after.some(value => value.id === 1))
  assert.ok(!drop.after.some(value => value.id === 2))
  // 保护任务一条都不进变动清单
  assert.ok(drop.changes.every(change => change.id === 2), '保护任务不应出现在 drop 变动里')
  // 删完当天正好放得下(容量 60 = 剩余保护 60),方案才被判定可行
  assert.equal(drop.after.find(value => value.id === 1)!.minutes, 60)
})

test('spill: 不越过快照边界 horizonTo', () => {
  const base = input(
    [item(1, '2026-11-03', 60, '英语')],
    { '2026-11-03': 0, '2026-11-04': 0, '2026-11-05': 0 },
    { windowTo: '2026-11-05', dailyCapacity: day => (day === '2026-11-07' ? 120 : 0) },
  )
  const unrestricted = buildAdjustmentOptions(base)
  const spill = unrestricted.find(option => option.id === 'spill')
  assert.ok(spill, '无边界限制时应顺延到 11-07')
  assert.equal(spill!.after.find(entry => entry.id === 1)!.planDate, '2026-11-07')

  // 快照只到 11-06:越过边界的顺延方案必须判不可行,避免确认时 ADJUSTMENT_STALE
  const clamped = buildAdjustmentOptions({ ...base, horizonTo: '2026-11-06' })
  assert.equal(clamped.find(option => option.id === 'spill'), undefined)
})

test('drop: 删完保护任务仍超容量时不产删除方案', () => {
  const options = buildAdjustmentOptions({
    before: [
      { id: 1, subject: '数学', title: '保护', planDate: '2026-11-10', minutes: 60, status: 'pending' },
      { id: 2, subject: '数学', title: '可让', planDate: '2026-11-10', minutes: 60, status: 'pending' },
    ],
    windowFrom: '2026-11-10', windowTo: '2026-11-10', examDate: '2026-11-20',
    capacity: new Map([['2026-11-10', 0]]), dailyCapacity: () => 0,
    brief: brief(),
    tiers: new Map([[1, 'protect'], [2, 'elastic']]),
  })
  // 溢出的保护任务无法安置:保护不能删,删光和可让任务后当天仍超容量 → 继续报容量不足
  assert.equal(options.find(option => option.id === 'drop'), undefined)
})

test('spill: 保护与可让争抢缩水的当天,保护留在原日期、可让先顺延', () => {
  const options = buildAdjustmentOptions({
    before: [
      { id: 1, subject: '数学', title: '保护', planDate: '2026-11-10', minutes: 60, status: 'pending' },
      { id: 2, subject: '数学', title: '可让', planDate: '2026-11-10', minutes: 60, status: 'pending' },
    ],
    windowFrom: '2026-11-10', windowTo: '2026-11-10', examDate: '2026-12-01',
    capacity: new Map([['2026-11-10', 60]]), dailyCapacity: () => 60,
    brief: brief(),
    tiers: new Map([[1, 'protect'], [2, 'elastic']]),
  })
  const spill = options.find(option => option.id === 'spill')
  assert.ok(spill, '应给出顺延方案')
  const kept = spill!.after.find(value => value.id === 1)!
  const moved = spill!.after.find(value => value.id === 2)!
  assert.equal(kept.planDate, '2026-11-10', '保护任务应保住原日期,不被可让任务挤走')
  assert.equal(moved.planDate, '2026-11-11', '可让任务应先顺延到窗口后的空档')
})

test('复习节奏任务固定:容量扣减可判别(60+60+30 恰好填满当天,扣掉 30 后必须缩/挪)', () => {
  const cadence = item(2, '2026-11-04', 30, '数学', { cadence: 'weekly' })
  const open = [
    item(3, '2026-11-04', 60, '数学', { priority: 0 }),
    item(4, '2026-11-04', 60, '英语', { priority: 2 }),
    item(5, '2026-11-04', 30, '数学', { priority: 0 }),
  ]
  const options = buildAdjustmentOptions(input([cadence, ...open], { '2026-11-03': 0, '2026-11-04': 150 }, {
    dailyCapacity: () => 120,
  }))
  // 可动项 60+60+30 = 150 恰好等于当天容量:若没扣复习节奏的 30 分钟,引擎会认为「本来就排得下」
  // 而一条方案都不给;扣掉后只剩 120,必须缩短/顺延——这条用例专门咬住「扣容量」这一步
  assert.ok(options.length > 0, '方案引擎没把复习节奏任务占的 30 分钟从当天容量里扣掉')
  for (const option of options) {
    const kept = option.after.find(entry => entry.id === 2)
    assert.ok(kept, `${option.id} 丢了复习节奏任务`)
    assert.equal(kept!.planDate, '2026-11-04')
    assert.equal(kept!.minutes, 30)
    assert.ok(option.changes.every(change => change.id !== 2))
    const openLoad = option.after
      .filter(entry => entry.planDate === '2026-11-04' && entry.id !== 2)
      .reduce((sum, entry) => sum + entry.minutes, 0)
    assert.ok(openLoad <= 120, `${option.id} 把可动项排到 ${openLoad} 分钟,超过扣除复习节奏后的 120`)
  }
  // 压缩方案必须真的缩了可动项(150 → ≤ 120),而不是原样排进去
  const compress = options.find(option => option.id === 'compress')
  assert.ok(compress, '应给出压缩方案')
  const openTotal = compress!.after
    .filter(entry => entry.id !== 2)
    .reduce((sum, entry) => sum + entry.minutes, 0)
  assert.ok(openTotal < 150, `压缩方案没有缩短可动项:${openTotal}`)
})
