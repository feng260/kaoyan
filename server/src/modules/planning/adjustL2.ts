import { chatComplete, extractJson, LlmError } from '../../shared/llm/client'
import { AiUnavailable } from './aiGenerator'
import { shiftDate, type AdjustableItem, type WindowSnapshotItem } from './adjust'
import type { Tier } from './elasticAdjust'

/**
 * L2 重排:模型只给「第 N 天、哪科、什么任务、多少分钟」的相对序列(不输出绝对日期),
 * 服务端按硬账本展开成窗口快照并校验 —— 与整计划生成同一分工,模型不给日期就不存在日期算歪。
 */

/** 模型输出的一个任务槽位:dayOffset 0 = 窗口第一天 */
export interface L2Task {
  dayOffset: number
  subject: string
  title: string
  minutes: number
}

export interface L2Ledger {
  /** 窗口内待办总分钟(重排必须守恒) */
  totalMinutes: number
  /** dayCapacity[i] = 第 i 天剩余容量(已扣 done) */
  dayCapacity: number[]
  /** 第 i 天的日期 key */
  dayKeys: string[]
  /** 科目白名单:brief 正式科目 ∪ 窗口内既有科目 */
  subjects: string[]
  /** 落在窗口内的里程碑(科目/日期/名称):对应科目的任务不得排到该日期之后 */
  milestones: Array<{ subject: string; date: string; name: string }>
}

export interface L2Input {
  message: string
  windowFrom: string
  windowTo: string
  ledger: L2Ledger
  /** 窗口内现有待办(展开时按它复用 id) */
  pending: AdjustableItem[]
  /** 校验模式:守恒 / 允许新增 / 允许删除 / 允许降低总量 */
  mode?: L2Mode
}

/** L2 的四种校验模式:conserve=总量守恒;add=原总量+新增;drop=允许减少并点名删除;scope=允许降低目标 */
export type L2Mode = 'conserve' | 'add' | 'drop' | 'scope'

export interface L2ValidateOptions {
  mode: L2Mode
  /** add 模式新增的分钟数;conserve 下应为 0 */
  allowedDelta?: number
  /** drop 模式下必须缺席的任务 id */
  droppedIds?: number[]
  /** 锁定项:模型输出中不得出现(出现即视为移动/改内容) */
  locked?: WindowSnapshotItem[]
}

const L2_MAX_TOKENS = 1600

/** L2 系统提示(导出供单测):目标无关,复习节奏任务已固定并从可重排集合移除 */
export function l2SystemPrompt(mode: L2Mode): string {
  const modeRule = mode === 'add'
    ? '- 本次允许新增用户明确要求的任务;全部任务总分钟数必须等于原有总分钟数加新增分钟数,不得凭空增删其它任务。'
    : mode === 'drop'
      ? '- 本次允许删除用户点名的任务;删除后总分钟数不得大于原有总分钟数,其它任务保持完整。'
      : mode === 'scope'
        ? '- 本次目标已下调;总分钟数不得超过原有总分钟数,可以按新目标减少任务。'
        : '- 全部任务的 minutes 总和必须等于窗口内现有任务的总分钟数(总量守恒,不凭空加减)。'
  return [
    '你是备考/冲刺计划的重排引擎。给你一个调整窗口:每天的可用分钟数(账本)、窗口内现有的任务清单(科目/标题/分钟)、科目白名单和里程碑。',
    '请输出一份重排方案,只输出 JSON:{"tasks":[{"dayOffset":数字,"subject":"科目","title":"标题","minutes":数字}]}。',
    '规则:',
    '- 窗口内的复习节奏任务(每周回炉/模考/阶段自测)已被固定,并从可重排集合里移除:任务清单里不会出现它们,你也不要输出它们;',
    '  当天容量已扣掉这些固定任务占用的分钟,你只要保证每天输出不超过账本给的可用分钟即可。',
    '- dayOffset 从 0 开始,0 表示窗口第一天;所有任务必须落在窗口内。',
    '- subject 必须来自科目白名单;title 尽量沿用原任务标题,可以合并拆分,但每条不超过 30 字。',
    modeRule,
    '- 每天的 minutes 总和不得超过那天的可用分钟数。',
    '- 里程碑日期之前要排紧凑,不能把该科任务排到里程碑日期之后。',
    '- 可用分钟为 0 的日子(用户没空)不要排任何任务。',
  ].join('\n')
}

export async function runAdjustL2(input: L2Input): Promise<L2Task[]> {
  try {
    const raw = await chatComplete({
      feature: 'adjust_plan',
      messages: [
        { role: 'system', content: l2SystemPrompt(input.mode ?? 'conserve') },
        { role: 'user', content: buildL2UserPrompt(input) },
      ],
      json: true,
      temperature: 0.3,
      maxTokens: L2_MAX_TOKENS,
      timeoutMs: 45_000,
    })
    const parsed = extractJson<{ tasks?: unknown }>(raw)
    return Array.isArray(parsed?.tasks) ? parsed.tasks as L2Task[] : []
  } catch (error) {
    if (error instanceof LlmError) throw new AiUnavailable(error.message)
    throw error
  }
}

function buildL2UserPrompt(input: L2Input): string {
  const lines: string[] = []
  lines.push(`调整窗口:${input.windowFrom} 到 ${input.windowTo}`)
  lines.push('每天可用分钟:')
  input.ledger.dayKeys.forEach((day, index) =>
    lines.push(`- dayOffset ${index} = ${day},可用 ${input.ledger.dayCapacity[index]} 分钟`))
  lines.push('窗口内现有任务:')
  for (const item of input.pending) {
    lines.push(`- ${item.subject} | ${item.title} | ${item.minutes} 分钟 | 现在排在 ${item.planDate}`)
  }
  if (input.ledger.milestones.length > 0) {
    lines.push('窗口内的里程碑:')
    for (const milestone of input.ledger.milestones) {
      lines.push(`- ${milestone.subject}:${milestone.name} @ ${milestone.date}`)
    }
  }
  lines.push(`科目白名单:${input.ledger.subjects.join('、')}`)
  lines.push(`用户的情况:${input.message}`)
  return lines.join('\n')
}

/** 服务端先算的硬账本:窗口内待办总量、每日容量、科目白名单与窗口内里程碑 */
export function buildLedger(
  pending: AdjustableItem[],
  capacity: Map<string, number>,
  days: string[],
  subjects: string[],
  milestones: Array<{ subject: string; date: string; name: string }>,
): L2Ledger {
  const first = days[0]
  const last = days[days.length - 1] ?? ''
  return {
    totalMinutes: pending.reduce((sum, item) => sum + item.minutes, 0),
    dayCapacity: days.map(day => capacity.get(day) ?? 0),
    dayKeys: [...days],
    subjects: [...new Set([...subjects, ...pending.map(item => item.subject)])],
    milestones: milestones.filter(m => first !== undefined && m.date >= first && m.date <= last),
  }
}

/** 逐条清洗模型输出:dayOffset 落窗口内、科目在白名单、分钟为正;非法条目直接丢弃 */
export function normalizeL2Tasks(raw: unknown, ledger: L2Ledger): L2Task[] {
  if (!Array.isArray(raw)) return []
  const tasks: L2Task[] = []
  for (const entry of raw as any[]) {
    const dayOffset = Math.round(Number(entry?.dayOffset))
    const subject = typeof entry?.subject === 'string' ? entry.subject.trim() : ''
    const title = typeof entry?.title === 'string' ? entry.title.trim().slice(0, 64) : ''
    const minutes = Math.round(Number(entry?.minutes))
    if (!Number.isInteger(dayOffset) || dayOffset < 0 || dayOffset >= ledger.dayKeys.length) continue
    if (!ledger.subjects.includes(subject)) continue
    if (!title) continue
    if (!Number.isFinite(minutes) || minutes <= 0) continue
    tasks.push({ dayOffset, subject, title, minutes })
  }
  return tasks
}

/** 弹性收缩的单项下限:再紧也不能把任务压成低于 15 分钟的碎片 */
const COMPRESS_MIN_MINUTES = 15

/**
 * 弹性收缩:窗口塞不下时按比例压缩每个任务的分钟数,而不是把用户顶回去。
 * 用户请一天假缺口往往只有几百分钟,摊到几十天上每项任务缩个百分之几——
 * 硬报"排不下"是最蠢的出路。压缩后每项不低于 15 分钟;托不住缺口返回 null,
 * 由调用方继续走"容量不足"报错(那是真排不下的场景)。
 */
export function compressPendingToFit(
  pending: AdjustableItem[], totalCapacity: number,
): { items: AdjustableItem[]; total: number } | null {
  const totalPending = pending.reduce((sum, item) => sum + item.minutes, 0)
  if (totalPending <= 0 || totalCapacity <= 0 || totalCapacity >= totalPending) return null
  const scale = totalCapacity / totalPending
  const items = pending.map(item => ({
    ...item,
    minutes: Math.max(COMPRESS_MIN_MINUTES, Math.round(item.minutes * scale)),
  }))
  const total = items.reduce((sum, item) => sum + item.minutes, 0)
  if (total > totalCapacity) return null
  return { items, total }
}

/**
 * 把模型的任务序列展开成窗口快照,尽量复用既有 pending 项:
 * 同科同题 → 原项改日期/分钟;同科不同题 → 原项改标题/分钟;找不到同科 → 新增(id=0)。
 * 未被消费的 pending 项即被删除(由 diffSnapshots 呈现为 removed)。分钟是否合规交给 validateL2。
 */
export function expandL2(tasks: L2Task[], windowFrom: string, pending: AdjustableItem[]): WindowSnapshotItem[] {
  const pool = new Map<string, AdjustableItem[]>()
  for (const item of pending) {
    const list = pool.get(item.subject) ?? []
    list.push(item)
    pool.set(item.subject, list)
  }
  const usedIds = new Set<number>()
  const target: WindowSnapshotItem[] = []
  for (const task of [...tasks].sort((a, b) => a.dayOffset - b.dayOffset)) {
    const day = shiftDate(windowFrom, task.dayOffset)
    const list = pool.get(task.subject) ?? []
    const match = list.find(item => !usedIds.has(item.id) && item.title === task.title)
      ?? list.find(item => !usedIds.has(item.id))
    if (match != null) {
      usedIds.add(match.id)
      // 复用既有项时把章节归属与复习节奏一并带入快照,确认落库时更新路径会自然保留这些列
      target.push({
        id: match.id, subject: task.subject, title: task.title, planDate: day, minutes: task.minutes, status: 'pending',
        chapterId: match.chapterId ?? null,
        chapterTitle: match.chapterTitle ?? null,
        chapterKind: match.chapterKind ?? null,
        mastered: match.mastered === true,
        cadence: match.cadence ?? null,
      })
    } else {
      // 新增任务不带章节字段,由服务端按目标日所在周回填(Task 2)
      target.push({ id: 0, subject: task.subject, title: task.title, planDate: day, minutes: task.minutes, status: 'pending' })
    }
  }
  return target.sort((a, b) => a.planDate.localeCompare(b.planDate) || a.id - b.id)
}

/** 硬规则:模式对应的总量约束、每日不超容量、里程碑不推迟、锁定项不得出现在输出里 */
export function validateL2(
  target: WindowSnapshotItem[],
  ledger: L2Ledger,
  options: L2ValidateOptions = { mode: 'conserve' },
): { ok: boolean; reason?: string } {
  const total = target.reduce((sum, item) => sum + item.minutes, 0)
  const expected = ledger.totalMinutes + (options.mode === 'add' ? (options.allowedDelta ?? 0) : 0)
  if (options.mode === 'conserve' && Math.abs(total - ledger.totalMinutes) > 1) {
    return { ok: false, reason: `重排后总分钟 ${total} 与原来的 ${ledger.totalMinutes} 不一致,总量必须守恒` }
  }
  if (options.mode === 'add' && Math.abs(total - expected) > 1) {
    return { ok: false, reason: `重排后总分钟 ${total} 与预期的 ${expected} 不一致,新增后总量必须匹配` }
  }
  if ((options.mode === 'drop' || options.mode === 'scope') && total > expected + 1) {
    return { ok: false, reason: `重排后总分钟 ${total} 超过允许的 ${expected},该模式只能减少或持平` }
  }
  for (const id of options.droppedIds ?? []) {
    if (target.some(item => item.id === id)) {
      return { ok: false, reason: `任务 ${id} 应被删除却仍在计划里` }
    }
  }
  for (const locked of options.locked ?? []) {
    const hit = target.find(item => item.id === locked.id)
    if (hit) {
      return { ok: false, reason: `锁定任务「${locked.title}」被改动` }
    }
  }
  const perDay = new Map<string, number>()
  for (const item of target) {
    perDay.set(item.planDate, (perDay.get(item.planDate) ?? 0) + item.minutes)
  }
  for (const [index, day] of ledger.dayKeys.entries()) {
    const planned = perDay.get(day) ?? 0
    if (planned > ledger.dayCapacity[index]) {
      return { ok: false, reason: `${day} 安排 ${planned} 分钟,超出当天可用的 ${ledger.dayCapacity[index]} 分钟` }
    }
  }
  for (const milestone of ledger.milestones) {
    const late = target.find(item => item.subject === milestone.subject && item.planDate > milestone.date)
    if (late) {
      return { ok: false, reason: `科目「${milestone.subject}」的里程碑「${milestone.name}」在 ${milestone.date},任务不能排到它之后` }
    }
  }
  return { ok: true }
}

// ---------- 模型增量兜底:确定性引擎溢出时才用,只允许改「被事件波及」的近期任务 ----------

export interface IncrementalInput {
  before: WindowSnapshotItem[]
  tiers: Map<number, Tier>
  /** 窗口内每天(今天起),按顺序;模型只输出 dayOffset */
  days: string[]
  capacity: Map<string, number>
  milestones: Map<string, string>
  message: string
}

export interface IncrementalProposal {
  changes: Array<{ id: number; dayOffset?: number; minutes?: number }>
  drops: number[]
  notes?: string
}

const round5 = (n: number) => Math.round(n / 5) * 5
const shrinkFloor = (tier: Tier, base: number) =>
  tier === 'elastic' ? Math.max(15, round5(base * 0.5))
    : tier === 'normal' ? Math.max(15, round5(base * 0.75))
      : base

/**
 * 硬校验模型增量:固定/保护项不准改内容、drop 只能是可让项、不越窗、不超容量、不破里程碑、
 * 不越过分级缩短下限。任何一条不满足都丢弃,回退到确定性方案卡。
 */
export function validateIncrementalProposal(
  proposal: IncrementalProposal,
  input: IncrementalInput,
): { ok: boolean; reason?: string; after?: WindowSnapshotItem[] } {
  const pending = input.before.filter(item => item.status !== 'done')
  const byId = new Map(pending.map(item => [item.id, item]))
  const changed = new Map<number, { day?: string; minutes?: number }>()
  const changes = Array.isArray(proposal?.changes) ? proposal.changes : []
  for (const change of changes) {
    const id = Math.round(Number(change?.id))
    const item = byId.get(id)
    if (!item) return { ok: false, reason: `任务 ${id} 不在窗口内` }
    const tier = input.tiers.get(id) ?? 'normal'
    if (tier === 'fixed') return { ok: false, reason: `固定任务 ${id} 不得改动` }
    const hasDay = change.dayOffset !== undefined
    const hasMinutes = change.minutes !== undefined
    if (!hasDay && !hasMinutes) return { ok: false, reason: `任务 ${id} 没有任何改动` }
    let day: string | undefined
    if (hasDay) {
      const offset = Math.round(Number(change.dayOffset))
      if (!Number.isInteger(offset) || offset < 0 || offset >= input.days.length) {
        return { ok: false, reason: `任务 ${id} 的目标日期越出窗口` }
      }
      day = input.days[offset]
    }
    let minutes: number | undefined
    if (hasMinutes) {
      minutes = Math.round(Number(change.minutes))
      if (!Number.isFinite(minutes) || minutes < 15 || minutes > item.minutes) {
        return { ok: false, reason: `任务 ${id} 的分钟数不合法` }
      }
      if (tier === 'protect' && minutes !== item.minutes) {
        return { ok: false, reason: `保护任务 ${id} 不得缩短` }
      }
      if (minutes < shrinkFloor(tier, item.minutes)) {
        return { ok: false, reason: `任务 ${id} 缩短超过该级别的下限` }
      }
    }
    changed.set(id, { day, minutes })
  }
  const drops = Array.isArray(proposal?.drops) ? proposal.drops.map(Number) : []
  for (const id of drops) {
    const item = byId.get(id)
    if (!item) return { ok: false, reason: `任务 ${id} 不在窗口内` }
    if ((input.tiers.get(id) ?? 'normal') !== 'elastic') {
      return { ok: false, reason: `只有可让任务能删除:${id}` }
    }
    if (changed.has(id)) return { ok: false, reason: `任务 ${id} 同时被改和删` }
  }

  const dropSet = new Set(drops)
  const after: WindowSnapshotItem[] = []
  for (const item of input.before) {
    if (dropSet.has(item.id)) continue
    const change = changed.get(item.id)
    if (!change) {
      after.push(item)
      continue
    }
    after.push({
      ...item,
      planDate: change.day ?? item.planDate,
      minutes: change.minutes ?? item.minutes,
    })
  }
  const loads = new Map<string, number>()
  for (const item of after) loads.set(item.planDate, (loads.get(item.planDate) ?? 0) + item.minutes)
  for (const day of input.days) {
    if ((loads.get(day) ?? 0) > (input.capacity.get(day) ?? 0)) {
      return { ok: false, reason: `${day} 超出当天可用容量` }
    }
  }
  for (const item of input.before) {
    const milestone = input.milestones.get(item.subject)
    if (!milestone || item.planDate > milestone) continue
    const next = after.find(candidate => candidate.id === item.id)
    if (next && next.planDate > milestone) {
      return { ok: false, reason: `任务 ${item.id} 被推到里程碑之后` }
    }
  }
  for (const item of input.before) {
    if ((input.tiers.get(item.id) ?? 'normal') !== 'protect') continue
    const next = after.find(candidate => candidate.id === item.id)
    if (next && next.minutes !== item.minutes) {
      return { ok: false, reason: `保护任务 ${item.id} 被缩短` }
    }
  }
  after.sort((a, b) => a.planDate.localeCompare(b.planDate) || a.id - b.id)
  return { ok: true, after }
}

const tierLabel: Record<Tier, string> = { fixed: '固定', protect: '保护', normal: '普通', elastic: '可让' }

export async function runIncrementalAdjust(input: IncrementalInput): Promise<IncrementalProposal> {
  try {
    const raw = await chatComplete({
      feature: 'adjust_plan',
      messages: [
        {
          role: 'system',
          content: [
            '你是备考计划的局部调整引擎。只能在给定的近期窗口内做最小改动,不要重排整个计划。',
            '只输出 JSON:{"changes":[{"id":数字,"dayOffset"?:数字,"minutes"?:数字}],"drops":[数字],"notes":"一句话"}。',
            '规则:',
            '- id 必须来自给定任务清单;dayOffset 从 0 开始(0=窗口第一天);不要输出绝对日期。',
            '- 固定任务与保护任务不得改内容;保护任务允许改日期,但 minutes 必须保持原值。',
            '- 只有「可让」任务可以放进 drops;普通/保护/固定任务不得删除。',
            '- 可让任务最多缩到原时长 50%,普通任务最多缩到 75%,单条不低于 15 分钟。',
            '- 每天总分钟不得超过当天可用分钟;里程碑之前的任务不得推到里程碑之后。',
            '- 未出现在 changes/drops 里的任务保持原日期与原分钟,不要输出它们。',
          ].join('\n'),
        },
        {
          role: 'user',
          content: [
            `用户诉求:${input.message}`,
            '窗口与容量:',
            ...input.days.map((day, index) => `- dayOffset ${index} = ${day},可用 ${input.capacity.get(day) ?? 0} 分钟`),
            '窗口内任务:',
            ...input.before
              .filter(item => item.status !== 'done')
              // 只列模型能落到的日期;更远的任务它改不了,别放进 prompt 诱导它输出非法 dayOffset
              .filter(item => {
                const last = input.days[input.days.length - 1]
                return !last || item.planDate <= last
              })
              .map(item => `- id=${item.id} | ${item.planDate} | ${item.subject} | ${item.title} | ${item.minutes} 分钟 | ${tierLabel[input.tiers.get(item.id) ?? 'normal']}`),
            ...(input.milestones.size > 0
              ? ['里程碑:', ...[...input.milestones].map(([subject, date]) => `- ${subject} @ ${date}`)]
              : []),
          ].join('\n'),
        },
      ],
      json: true,
      temperature: 0.3,
      maxTokens: 2400,
      timeoutMs: 45_000,
    })
    const parsed = extractJson<{ changes?: unknown; drops?: unknown; notes?: unknown }>(raw)
    const changes = Array.isArray(parsed?.changes)
      ? parsed.changes
          .map((entry: any) => ({
            id: Math.round(Number(entry?.id)),
            ...(entry?.dayOffset !== undefined ? { dayOffset: Math.round(Number(entry.dayOffset)) } : {}),
            ...(entry?.minutes !== undefined ? { minutes: Math.round(Number(entry.minutes)) } : {}),
          }))
          .filter(entry => Number.isFinite(entry.id))
      : []
    const drops = Array.isArray(parsed?.drops)
      ? parsed.drops.map((id: unknown) => Math.round(Number(id))).filter((id): id is number => Number.isFinite(id))
      : []
    return {
      changes,
      drops,
      ...(typeof parsed?.notes === 'string' ? { notes: parsed.notes.slice(0, 200) } : {}),
    }
  } catch (error) {
    if (error instanceof LlmError) throw new AiUnavailable(error.message)
    throw error
  }
}
