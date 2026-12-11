import { createHash } from 'node:crypto'
import { netAvailableMinutes, type PlanBrief } from './document'

/**
 * 行程调整的纯函数层:档位判定、L1 顺延、窗口快照差异与指纹。
 * 这里不碰数据库、不调模型 —— service 负责取数,模型负责意图,这里只管算。
 */

/** 调整档位:L1 = 只挪日期的小顺延;L2 = 允许增删改的重排 */
export type AdjustmentTier = 'L1' | 'L2'

/** 复习节奏:回炉(weekly)/模考(mock)/自测(selftest);旧计划为 null */
export type AdjustmentCadence = 'weekly' | 'mock' | 'selftest'

/**
 * 调整快照里的章节归属。chapterTitle 直接携带库里的展示串「章节名 · 轮次」,
 * 写回时原样入库,不再经 chapterDisplay 二次拼轮次。
 */
export interface AdjustmentChapter {
  chapterId?: string | null
  chapterTitle?: string | null
  chapterKind?: 'learn' | 'practice' | 'review' | null
  mastered?: boolean
}

/** 可以被算法挪动的窗口内待办项(排进算法前已剔除 done 与窗口外) */
export interface AdjustableItem extends AdjustmentChapter {
  id: number
  subject: string
  title: string
  planDate: string
  minutes: number
  priority: number
  sortOrder: number
  locked?: boolean
  cadence?: AdjustmentCadence | null
}

/** 调整窗口快照:确认时用它做指纹比对,撤销时用它还原 */
export interface WindowSnapshotItem extends AdjustmentChapter {
  id: number
  subject: string
  title: string
  planDate: string
  minutes: number
  status: string
  locked?: boolean
  startTime?: string | null
  slot?: string | null
  /** 方案引擎排序用;不入指纹、不影响同步内容 */
  priority?: number
  sortOrder?: number
  cadence?: AdjustmentCadence | null
}

/** L1 的单条挪动:只改 planDate,其余字段原样保留 */
export interface L1Move {
  item: AdjustableItem
  from: string
  to: string
}

export interface L1Result {
  moves: L1Move[]
  /** 窗口内放到最后一天也放不下的项(按顺序溢出) */
  overflow: AdjustableItem[]
}

export interface L1Input {
  pending: AdjustableItem[]
  /** 每日剩余容量(已扣除当天 done 项与锁定项),key 为 YYYY-MM-DD */
  capacity: Map<string, number>
  windowFrom: string
  windowTo: string
  /** 科目里程碑:原日期在里程碑之前的任务,不得被推到里程碑之后 */
  milestones?: Array<{ subject: string; date: string }>
}

/** 给确认卡片看的单条变动 */
export interface AdjustmentChange {
  kind: 'moved' | 'added' | 'removed' | 'updated'
  id: number
  subject: string
  title: string
  from?: { planDate: string; minutes: number; title: string }
  to?: { planDate: string; minutes: number; title: string }
  /** 可选说明(如「缩短 60→45 分钟（可让）」);旧客户端忽略 */
  note?: string
  /** 章节展示串「章节名 · 轮次」;调整卡标签用,旧客户端忽略 */
  chapterTitle?: string | null
  /** 复习节奏;调整卡标签用,旧客户端忽略 */
  cadence?: AdjustmentCadence | null
}

/** L1 的「影响天数」上限:被挪动任务涉及的 from∪to 日期数超过它就升级到 L2(默认 2 天,PLAN_L1_MAX_DAYS 可覆盖) */
export const L1_MAX_AFFECTED_DAYS = Number(process.env.PLAN_L1_MAX_DAYS ?? 2) || 2

/** 行程调整默认向前看 5 天(今天+4);用户明确说范围时最多 14 天 */
export const DEFAULT_ADJUST_DAYS = 5
export const MAX_ADJUST_DAYS = 14
/** 默认窗口塞不下时允许自动后延的天数 */
export const AUTO_EXTEND_DAYS = 3

/** 'YYYY-MM-DD' 加减天数,返回 'YYYY-MM-DD' */
export function shiftDate(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** 窗口内全部日期(含首尾);from > to 时返回空数组 */
export function datesBetween(from: string, to: string): string[] {
  const days: string[] = []
  let cursor = from
  while (cursor <= to) {
    days.push(cursor)
    cursor = shiftDate(cursor, 1)
  }
  return days
}

/** 某天容量 = 当天课表净空闲(扣除固定占用);无 brief 时无可用容量。与 assertGeneratedPlanValid 同口径 */
export function dailyCapacity(brief: PlanBrief | null, date: string): number {
  if (!brief) return 0
  return Math.max(0, netAvailableMinutes(brief, new Date(`${date}T00:00:00.000Z`)))
}

/**
 * L1 顺延:按原计划顺序逐项找「不早于原日期」的第一个有容量的日子放下。
 * 只顺延不提前、只改日期不改内容;放不进窗口的进 overflow,由 service 决定报缺口还是升级 L2。
 */
export function planL1Shuffle(input: L1Input): L1Result {
  const days = datesBetween(input.windowFrom, input.windowTo)
  const left = new Map(input.capacity)
  const moves: L1Move[] = []
  const overflow: AdjustableItem[] = []
  const milestoneOf = new Map((input.milestones ?? []).map(item => [item.subject, item.date]))
  const ordered = [...input.pending].sort((a, b) =>
    a.planDate.localeCompare(b.planDate) || a.priority - b.priority
    || a.sortOrder - b.sortOrder || a.id - b.id)
  for (const item of ordered) {
    // 顺延不提前:最早只能落回它原本的日子(原本的日子已在窗口外时,从窗口头开始)
    const floor = item.planDate > input.windowFrom ? item.planDate : input.windowFrom
    const milestone = milestoneOf.get(item.subject)
    const ceiling = milestone && item.planDate <= milestone ? milestone : undefined
    let placed: string | null = null
    for (const day of days) {
      if (day < floor) continue
      if (ceiling && day > ceiling) break
      if ((left.get(day) ?? 0) >= item.minutes) {
        left.set(day, (left.get(day) ?? 0) - item.minutes)
        placed = day
        break
      }
    }
    if (placed == null) overflow.push(item)
    else if (placed !== item.planDate) moves.push({ item, from: item.planDate, to: placed })
  }
  return { moves, overflow }
}

/** L1 影响天数:被挪动任务涉及的 from∪to 去重日期数 */
export function affectedDays(moves: L1Move[]): number {
  const days = new Set<string>()
  for (const move of moves) {
    days.add(move.from)
    days.add(move.to)
  }
  return days.size
}

/** 对比窗口前后快照,产出给人看的变动清单(按 日期 → 类型 → 科目 排序,输出稳定) */
export function diffSnapshots(
  before: WindowSnapshotItem[],
  after: WindowSnapshotItem[],
  notes?: Map<number, string>,
): AdjustmentChange[] {
  const beforeById = new Map(before.filter(item => item.id > 0).map(item => [item.id, item]))
  const afterIds = new Set(after.filter(item => item.id > 0).map(item => item.id))
  const noteOf = (id: number) => notes?.get(id)
  const changes: AdjustmentChange[] = []
  for (const item of after) {
    const old = item.id > 0 ? beforeById.get(item.id) : undefined
    const note = noteOf(item.id)
    // 章节展示串与复习节奏随变动下发,调整卡(Task 4)据此打标签;旧客户端忽略
    const extra = { chapterTitle: item.chapterTitle ?? null, cadence: item.cadence ?? null }
    if (!old) {
      changes.push({ kind: 'added', id: item.id, subject: item.subject, title: item.title,
        to: { planDate: item.planDate, minutes: item.minutes, title: item.title },
        ...extra, ...(note ? { note } : {}) })
    } else if (old.planDate !== item.planDate) {
      changes.push({ kind: 'moved', id: item.id, subject: item.subject, title: item.title,
        from: { planDate: old.planDate, minutes: old.minutes, title: old.title },
        to: { planDate: item.planDate, minutes: item.minutes, title: item.title },
        ...extra, ...(note ? { note } : {}) })
    } else if (old.minutes !== item.minutes || old.title !== item.title || old.subject !== item.subject) {
      changes.push({ kind: 'updated', id: item.id, subject: item.subject, title: item.title,
        from: { planDate: old.planDate, minutes: old.minutes, title: old.title },
        to: { planDate: item.planDate, minutes: item.minutes, title: item.title },
        ...extra, ...(note ? { note } : {}) })
    }
  }
  for (const item of before) {
    if (item.id > 0 && !afterIds.has(item.id)) {
      const note = noteOf(item.id)
      changes.push({ kind: 'removed', id: item.id, subject: item.subject, title: item.title,
        from: { planDate: item.planDate, minutes: item.minutes, title: item.title },
        chapterTitle: item.chapterTitle ?? null, cadence: item.cadence ?? null,
        ...(note ? { note } : {}) })
    }
  }
  const order = { moved: 0, updated: 1, added: 2, removed: 3 } as const
  return changes.sort((a, b) => {
    const dayA = a.to?.planDate ?? a.from!.planDate
    const dayB = b.to?.planDate ?? b.from!.planDate
    return dayA.localeCompare(dayB) || order[a.kind] - order[b.kind] || a.subject.localeCompare(b.subject)
  })
}

/**
 * 调整窗口:默认未来 5 天,可用 horizonDays 放宽到 14 天;加上过去 30 天内落后的任务。
 * adjust_scope 这类改目标的操作传 maxDays:30 保留旧的 30 天窗口。
 */
export function adjustWindow(input: {
  planStart: string
  examDate: string
  today: string
  unfinishedDates: string[]
}, options: { horizonDays?: number; maxDays?: number } = {}): { from: string; to: string } | null {
  const examLast = shiftDate(input.examDate, -1)
  const maxDays = options.maxDays ?? MAX_ADJUST_DAYS
  const days = Math.min(maxDays, Math.max(DEFAULT_ADJUST_DAYS, options.horizonDays ?? DEFAULT_ADJUST_DAYS))
  const futureLast = shiftDate(input.today, days - 1)
  const to = examLast < futureLast ? examLast : futureLast
  if (to < input.today) return null
  const overdue = input.unfinishedDates
    .filter(day => day >= shiftDate(input.today, -30) && day < input.today)
    .sort()[0]
  const start = overdue ?? input.today
  const from = start > input.planStart ? start : input.planStart
  return from <= to ? { from, to } : null
}

/**
 * 窗口指纹:调整单生成时记一份,确认时重算比对 —— 不一致说明窗口被人动过,调整单作废(409 ADJUSTMENT_STALE)。
 * 手工改标题/科目/锁定/时段也必须让旧单失效,否则确认时会把这些修改覆盖掉。
 * done 的打卡不改变任务字段,所以正常打卡不会让调整单失效(指纹不含 status)。
 */
export function windowFingerprint(items: WindowSnapshotItem[], contextHash = ''): string {
  const payload = items
    .filter(item => item.id > 0)
    .map(item => `${item.id}:${item.planDate}:${item.minutes}:${item.subject}:${item.title}:${item.locked === true ? 1 : 0}:${item.startTime ?? ''}:${item.slot ?? ''}`)
    .sort()
    .join('|')
  return createHash('sha256').update(`${payload}|${contextHash}`).digest('hex')
}
