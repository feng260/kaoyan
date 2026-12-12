import { datesBetween, diffSnapshots, shiftDate, type AdjustmentChange, type AdjustmentTier, type WindowSnapshotItem } from './adjust'
import type { Tier } from './elasticAdjust'
import type { PlanBrief } from './document'

/**
 * 多方案引擎:容量不够时不再只给一句「排不下」,而是给出几条可比较、可量化的处理方式。
 *
 * 三类方案按推荐顺序产出:
 *   compress       能全做完,只是每条短一点、部分顺延几天
 *   spill          任务一条不少,但溢出的部分挪到窗口之后(最多 14 天)
 *   drop           删掉最不重要的几条,其余原样
 *
 * 所有方案都是纯函数产物:after 是完整快照,确认后由 syncWindowItems 写库;
 * 锁定项与已完成项在每条方案里都必须原样保留。
 */

export const OPTION_MIN_MINUTES = 15
const OPTION_STEP_MINUTES = 5
const SPILL_MAX_DAYS = 14

export interface AdjustmentImpact {
  affectedDays: number
  movedCount: number
  addedCount: number
  removedCount: number
  totalMinutesBefore: number
  totalMinutesAfter: number
  maxDayLoad: number
  maxDayCapacity: number
  shortfallMinutes: number
  milestoneRiskCount: number
  lockedKeptCount: number
}

export interface AdjustmentOption {
  id: 'compress' | 'spill' | 'drop' | 'manual'
  label: string
  summary: string
  tier: AdjustmentTier
  /** 完整目标窗口快照(含 done 与 locked) */
  after: WindowSnapshotItem[]
  changes: AdjustmentChange[]
  impact: AdjustmentImpact
  /**
   * 用户明确没空的时段(按天,分钟);确认落库时交给时段重排,
   * 保证任务(含保护项)不会又被排回没空的时间。
   */
  blockedRanges?: Record<string, Array<{ start: number; end: number }>>
}

export interface BuildOptionsInput {
  /** 窗口内全部计划项(含 done) */
  before: WindowSnapshotItem[]
  windowFrom: string
  windowTo: string
  examDate: string
  /** 窗口内每日净空闲(未扣 done/locked),key 为 YYYY-MM-DD */
  capacity: Map<string, number>
  /** 窗口之外某天的净空闲;用于 spill 的额外 14 天,调用方应扣掉当天已有任务 */
  dailyCapacity: (day: string) => number
  brief: PlanBrief
  /** 本次调整快照能覆盖的最后一天:spill 不得越过它,否则确认时窗口指纹对不上(ADJUSTMENT_STALE) */
  horizonTo?: string
  /** 任务档位;缺省按 normal 处理,保护/固定任务不会被方案卡缩短或删除 */
  tiers?: Map<number, Tier>
}

interface Parts {
  done: WindowSnapshotItem[]
  locked: WindowSnapshotItem[]
  open: WindowSnapshotItem[]
}

/**
 * 锁定项与复习节奏任务都不进可重排集合,但照常占用当天容量:
 * cadence(回炉/模考/自测)由调整引擎固定,任何方案都只能原样保留。
 */
function partsOf(before: WindowSnapshotItem[]): Parts {
  return {
    done: before.filter(item => item.status === 'done'),
    locked: before.filter(item => item.status !== 'done' && (item.locked === true || item.cadence != null)),
    open: before.filter(item => item.status !== 'done' && item.locked !== true && item.cadence == null),
  }
}

function totalMinutes(items: WindowSnapshotItem[]): number {
  return items.reduce((sum, item) => sum + Math.max(0, item.minutes), 0)
}

function roundStep(minutes: number): number {
  return Math.max(OPTION_MIN_MINUTES, Math.round(minutes / OPTION_STEP_MINUTES) * OPTION_STEP_MINUTES)
}

const tierOf = (input: BuildOptionsInput, id: number): Tier => input.tiers?.get(id) ?? 'normal'
const tierRankForShrink: Record<Tier, number> = { elastic: 0, normal: 1, protect: 2, fixed: 3 }

/** 方案卡的缩时下限:可让最多缩一半,普通最多缩 25%,保护/固定不缩 */
function shrinkFloor(tier: Tier, minutes: number): number {
  if (tier === 'elastic') return Math.max(OPTION_MIN_MINUTES, roundStep(minutes * 0.5))
  if (tier === 'normal') return Math.max(OPTION_MIN_MINUTES, roundStep(minutes * 0.75))
  return minutes
}

function sortByDateId(items: WindowSnapshotItem[]): WindowSnapshotItem[] {
  return [...items].sort((a, b) => a.planDate.localeCompare(b.planDate) || a.id - b.id)
}

/** 窗口内每天的剩余容量:净空闲先扣掉 done 与 locked(两者都不参与改动) */
function freeCapacity(input: BuildOptionsInput, fixed: WindowSnapshotItem[]): Map<string, number> {
  const free = new Map<string, number>()
  for (const day of datesBetween(input.windowFrom, input.windowTo)) {
    free.set(day, Math.max(0, Math.round(input.capacity.get(day) ?? 0)))
  }
  for (const item of fixed) {
    if (!free.has(item.planDate)) continue
    free.set(item.planDate, Math.max(0, (free.get(item.planDate) ?? 0) - item.minutes))
  }
  return free
}

function sumMap(map: Map<string, number>): number {
  let total = 0
  for (const value of map.values()) total += value
  return total
}

/** 顺延放置:优先原日期,放不下就找不早于原日期的最早可容纳日;放不下返回 null */
function placeGreedy(
  items: WindowSnapshotItem[],
  free: Map<string, number>,
  days: string[],
  sameMinutes: Map<number, number> = new Map(),
): WindowSnapshotItem[] | null {
  const ordered = sortByDateId(items)
  const placed: WindowSnapshotItem[] = []
  for (const item of ordered) {
    const minutes = sameMinutes.get(item.id) ?? item.minutes
    let target: string | null = null
    for (const day of days) {
      if (day < item.planDate) continue
      if ((free.get(day) ?? 0) >= minutes) { target = day; break }
    }
    if (!target) return null
    free.set(target, (free.get(target) ?? 0) - minutes)
    placed.push(target === item.planDate && minutes === item.minutes ? item : { ...item, planDate: target, minutes })
  }
  return placed
}

function milestoneOf(brief: PlanBrief): Map<string, { date: string; minutes: number }> {
  const map = new Map<string, { date: string; minutes: number }>()
  for (const subject of brief.examSubjects) {
    if (subject.milestoneDate && subject.milestoneMinutes > 0) {
      map.set(subject.name, { date: subject.milestoneDate, minutes: subject.milestoneMinutes })
    }
  }
  return map
}

function capacityOfDay(input: BuildOptionsInput, day: string): number {
  if (day >= input.windowFrom && day <= input.windowTo) return Math.max(0, input.capacity.get(day) ?? 0)
  return Math.max(0, Math.round(input.dailyCapacity(day)))
}

function buildImpact(
  input: BuildOptionsInput,
  before: WindowSnapshotItem[],
  after: WindowSnapshotItem[],
  changes: AdjustmentChange[],
): AdjustmentImpact {
  const affected = new Set<string>()
  for (const change of changes) {
    if (change.from) affected.add(change.from.planDate)
    if (change.to) affected.add(change.to.planDate)
  }
  const loads = new Map<string, number>()
  for (const item of after) loads.set(item.planDate, (loads.get(item.planDate) ?? 0) + item.minutes)
  let maxDayLoad = 0
  let maxDayCapacity = 0
  for (const [day, load] of loads) {
    if (load > maxDayLoad) {
      maxDayLoad = load
      maxDayCapacity = capacityOfDay(input, day)
    }
  }
  // 容量只统计「after 实际用到的日期」:spill 会把任务挪到窗口外,那些天的容量也要算进去
  let capacityTotal = 0
  for (const day of new Set(after.map(item => item.planDate))) capacityTotal += capacityOfDay(input, day)
  const totalAfter = totalMinutes(after)
  const milestones = milestoneOf(input.brief)
  let milestoneRiskCount = 0
  for (const [subject, milestone] of milestones) {
    const doneBefore = after
      .filter(item => item.subject === subject && item.planDate <= milestone.date)
      .reduce((sum, item) => sum + item.minutes, 0)
    if (doneBefore < milestone.minutes) milestoneRiskCount++
  }
  return {
    affectedDays: affected.size,
    movedCount: changes.filter(change => change.kind === 'moved').length,
    addedCount: changes.filter(change => change.kind === 'added').length,
    removedCount: changes.filter(change => change.kind === 'removed').length,
    totalMinutesBefore: totalMinutes(before),
    totalMinutesAfter: totalAfter,
    maxDayLoad,
    maxDayCapacity,
    shortfallMinutes: Math.max(0, totalAfter - capacityTotal),
    milestoneRiskCount,
    // 指标口径保持「锁定的用户任务数」:复习节奏任务虽固定,但不计入锁定统计
    lockedKeptCount: partsOf(after).locked.filter(item => item.locked === true).length,
  }
}

function option(
  id: AdjustmentOption['id'],
  label: string,
  summary: string,
  tier: AdjustmentTier,
  input: BuildOptionsInput,
  before: WindowSnapshotItem[],
  after: WindowSnapshotItem[],
): AdjustmentOption | null {
  const sorted = sortByDateId(after)
  const changes = diffSnapshots(before, sorted)
  if (changes.length === 0) return null
  return {
    id, label, summary, tier,
    after: sorted,
    changes,
    impact: buildImpact(input, before, sorted, changes),
  }
}

/** 压缩:先缩可让、再缩普通,保护/固定任务不缩;日期不够就顺延;锁定项与完成项原样保留 */
function buildCompress(input: BuildOptionsInput, parts: Parts, free: Map<string, number>): AdjustmentOption | null {
  if (parts.open.length === 0) return null
  const totalFree = sumMap(free)
  const totalOpen = totalMinutes(parts.open)
  if (totalFree <= 0 || totalOpen <= 0) return null
  const minutesById = new Map(parts.open.map(item => [item.id, item.minutes]))
  const excess = totalOpen - totalFree
  if (excess > 0) {
    // 按档位缩:可让(下限 50%)→ 普通(下限 75%);分钟数大的先缩,保护/固定永不缩
    let remaining = excess
    const candidates = [...parts.open]
      .filter(item => ['elastic', 'normal'].includes(tierOf(input, item.id)))
      .sort((a, b) =>
        tierRankForShrink[tierOf(input, a.id)] - tierRankForShrink[tierOf(input, b.id)]
        || b.minutes - a.minutes || a.id - b.id)
    for (const item of candidates) {
      if (remaining <= 0) break
      const floor = shrinkFloor(tierOf(input, item.id), item.minutes)
      const cut = Math.min(item.minutes - floor, remaining)
      if (cut <= 0) continue
      const next = Math.max(floor, roundStep(item.minutes - cut))
      minutesById.set(item.id, next)
      remaining -= item.minutes - next
    }
    // 可让/普通都缩到下限仍然超容量:保护任务不缩,压缩方案不可行
    if (remaining > 0) return null
  }
  const days = datesBetween(input.windowFrom, input.windowTo)
  const placed = placeGreedy(parts.open, new Map(free), days, minutesById)
  if (!placed) return null
  const after = [...parts.done, ...parts.locked, ...placed]
  return option('compress', '压缩任务时长',
    '把任务适度缩短并顺延，全部任务仍然保留',
    'L2', input, input.before, after)
}

/** 顺延:原日期放不下就挪到窗口后最多 14 天,绝不越过科目里程碑或快照边界 */
function buildSpill(input: BuildOptionsInput, parts: Parts, free: Map<string, number>): AdjustmentOption | null {
  if (parts.open.length === 0) return null
  const extraFrom = shiftDate(input.windowTo, 1)
  const spillLimit = shiftDate(input.windowTo, SPILL_MAX_DAYS) < shiftDate(input.examDate, -1)
    ? shiftDate(input.windowTo, SPILL_MAX_DAYS) : shiftDate(input.examDate, -1)
  // 快照只预读到 today+13:顺延落在此后会在确认时被指纹判 stale,宁可判该方案不可行
  const extraTo = input.horizonTo && input.horizonTo < spillLimit ? input.horizonTo : spillLimit
  if (extraFrom > extraTo) return null
  const extraDays = datesBetween(extraFrom, extraTo)
  const extraFree = new Map<string, number>(extraDays.map(day => [day, Math.max(0, Math.round(input.dailyCapacity(day)))]))
  if (sumMap(extraFree) <= 0) return null
  const milestones = milestoneOf(input.brief)
  const placed: WindowSnapshotItem[] = []
  let moved = 0
  // 争抢原日期容量时按保护 → 普通 → 可让处理:保护任务先保住原日期,可让任务最先外溢;
  // 同档位按日期、id;里程碑 ceiling 逻辑保持不变
  const ordered = [...parts.open].sort((a, b) =>
    tierRankForShrink[tierOf(input, b.id)] - tierRankForShrink[tierOf(input, a.id)]
    || a.planDate.localeCompare(b.planDate) || a.id - b.id)
  for (const item of ordered) {
    const milestone = milestones.get(item.subject)
    const ceiling = milestone && item.planDate <= milestone.date ? milestone.date : null
    if ((free.get(item.planDate) ?? 0) >= item.minutes) {
      free.set(item.planDate, (free.get(item.planDate) ?? 0) - item.minutes)
      placed.push(item)
      continue
    }
    const target = extraDays.find(day => (extraFree.get(day) ?? 0) >= item.minutes && (!ceiling || day <= ceiling))
    if (!target) return null
    extraFree.set(target, (extraFree.get(target) ?? 0) - item.minutes)
    placed.push({ ...item, planDate: target })
    moved++
  }
  if (moved === 0) return null
  const after = [...parts.done, ...parts.locked, ...placed]
  return option('spill', '顺延到之后',
    `把 ${moved} 项任务挪到之后 ${Math.min(SPILL_MAX_DAYS, extraDays.length)} 天内,一条不删`,
    'L2', input, input.before, after)
}

const DROP_ORDER_LABEL = '删掉最不影响目标的几条任务'

/** 删减:按档位删最少项;可让先删、普通次之,保护/固定永不删 */
function buildDrop(input: BuildOptionsInput, parts: Parts, free: Map<string, number>): AdjustmentOption | null {
  if (parts.open.length === 0) return null
  const rank = (value: WindowSnapshotItem) => tierRankForShrink[tierOf(input, value.id)]
  const dropped = new Set<number>()
  for (const day of datesBetween(input.windowFrom, input.windowTo)) {
    const available = free.get(day) ?? 0
    const onDay = parts.open.filter(item => item.planDate === day)
    let load = onDay.reduce((sum, item) => sum + item.minutes, 0)
    if (load <= available) continue
    const ordered = [...onDay]
      .filter(value => tierOf(input, value.id) !== 'fixed' && tierOf(input, value.id) !== 'protect')
      .sort((a, b) => rank(a) - rank(b) || b.minutes - a.minutes || a.id - b.id)
    for (const item of ordered) {
      if (load <= available) break
      dropped.add(item.id)
      load -= item.minutes
    }
  }
  if (dropped.size === 0) return null
  const kept = parts.open.filter(item => !dropped.has(item.id))
  const after = [...parts.done, ...parts.locked, ...kept]
  // 删完仍有某天超容量(典型:剩余保护任务本身就放不下)时方案不可行,继续报容量不足;
  // 锁定/已完成/复习节奏与新课表冲突同样被这条兜底拦下
  const afterLoads = new Map<string, number>()
  for (const item of after) {
    afterLoads.set(item.planDate, (afterLoads.get(item.planDate) ?? 0) + item.minutes)
  }
  for (const [day, load] of afterLoads) {
    if (load > capacityOfDay(input, day)) return null
  }
  return option('drop', '删减部分任务',
    `${DROP_ORDER_LABEL}(共 ${dropped.size} 项)`,
    'L2', input, input.before, after)
}

/**
 * 产出可行方案,顺序固定为 compress → spill → drop。
 * 只保留 changes 非空且去重后不重复的方案,最多 3 条。
 */
export function buildAdjustmentOptions(input: BuildOptionsInput): AdjustmentOption[] {
  const parts = partsOf(input.before)
  const free = freeCapacity(input, [...parts.done, ...parts.locked])
  const compress = buildCompress(input, parts, new Map(free))
  const spill = buildSpill(input, parts, new Map(free))
  const drop = buildDrop(input, parts, new Map(free))
  const candidates = [compress, spill, drop].filter((item): item is AdjustmentOption => item !== null)
  const seen = new Set<string>()
  const result: AdjustmentOption[] = []
  for (const candidate of candidates) {
    const key = JSON.stringify(candidate.changes)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(candidate)
  }
  return result
}
