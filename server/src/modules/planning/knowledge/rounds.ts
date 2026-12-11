import type { ChapterKind, SubjectPack } from './types'
import { chapterTitleOf, nodeOf, orderedChapterIds } from './index'

/**
 * 单科的三轮分钟模型（纯函数）：
 * 剩余分钟 → learn/practice/review 三轮份额 → 按 estHours 权重分到节点 →
 * 拉伸比 > 2 拆子单元、< 0.5 合并相邻同轮节点。
 * 只回答"每个节点拿多少分钟、叫什么"，不涉及周与日期（周切分在 syllabus.ts）。
 */

export type RoundUnit = {
  chapterIds: string[]
  chapterTitles: string[]
  title: string
  kind: ChapterKind
  /** 该单元（或合并前节点）的预估学时；拆分后的子单元是 estHours / 块数 */
  estHours: number
  mastered: boolean
  minutes: number
}

export type RoundMetrics = { stretchSplitUnits: number; mergedUnits: number }

/** 各轮所在阶段能装下的分钟数（由 syllabus 按周目标 × 科目占比汇总）；缺省/0 表示不做容量约束 */
export type RoundPhaseMinutes = Partial<Record<ChapterKind, number>>

/**
 * 按「阶段容量」分配三轮分钟：先把内容权重当初始配额，超出某轮阶段容量的部分
 * 转给还有余量的轮。总分钟守恒；所有轮都到顶仍有剩余时压给权重最大的轮，
 * 由周切分按「向后溢出」处理并计数。
 * 为什么需要：内容权重与阶段长度不一致时（practice 占 50% 分钟、强化期只占 35% 天），
 * 旧逻辑会让 practice 整段溢出到冲刺期，把 review 挤成最后一周的巨型补丁。
 */
function allocateByCapacity(
  total: number,
  weights: Record<ChapterKind, number>,
  capacities: RoundPhaseMinutes,
): Record<ChapterKind, number> {
  const out: Record<ChapterKind, number> = { learn: 0, practice: 0, review: 0 }
  const kinds = (['learn', 'practice', 'review'] as ChapterKind[]).filter(kind => weights[kind] > 0)
  if (kinds.length === 0 || total < MIN_UNIT_MINUTES) return out
  const capOf = (kind: ChapterKind): number => {
    const cap = capacities[kind]
    // 0/缺省 = 没有对应阶段类：不约束，交给周切分向后溢出并计数
    return cap && cap > 0 ? cap : Number.POSITIVE_INFINITY
  }
  let left = total
  let open = [...kinds]
  while (left >= MIN_UNIT_MINUTES && open.length > 0) {
    const weightSum = open.reduce((sum, kind) => sum + weights[kind], 0)
    let progressed = 0
    const nextOpen: ChapterKind[] = []
    for (const kind of open) {
      const room = capOf(kind) - out[kind]
      if (room < MIN_UNIT_MINUTES) continue
      const remainingBudget = left - progressed
      if (remainingBudget < MIN_UNIT_MINUTES) break
      const share = Math.round(left * weights[kind] / weightSum)
      const take = Math.min(share, Math.floor(room), remainingBudget)
      if (take <= 0) continue
      out[kind] += take
      progressed += take
      if (capOf(kind) - out[kind] >= MIN_UNIT_MINUTES) nextOpen.push(kind)
    }
    if (progressed === 0) break
    left -= progressed
    open = nextOpen
  }
  if (left > 0) {
    const fallback = kinds.reduce((best, kind) => weights[kind] > weights[best] ? kind : best, kinds[0])
    out[fallback] += left
  }
  return out
}

export const LEARN_SHARE: Record<string, number> = { 零基础: 0.6, 一般: 0.5, 较好: 0.3 }
export const MASTERED_LEARN_WEIGHT = 0.3
export const WEAK_PRACTICE_BONUS = 0.1
export const MIN_UNIT_MINUTES = 15
const STRETCH_SPLIT = 2
const STRETCH_MERGE = 0.5
const MERGE_TARGET = 0.6
// 合并只用于消除碎片,不能把整轮章节拼成一个巨型单元:
// 单元过大时每一周都挂着同一串章节,复习/AI 细化都会原地打转(2026-12-11 评测:6-15 章一个单元)
const MAX_BUNDLE_CHAPTERS = 3

const SUBUNIT_SUFFIX: Record<ChapterKind, string[]> = {
  learn: ['基础精读', '配套练习', '自测复盘'],
  practice: ['专项练习', '限时训练', '错题归因'],
  review: ['限时套卷', '复盘归档'],
}

function toFive(minutes: number): number {
  return Math.max(MIN_UNIT_MINUTES, Math.floor(minutes / 5) * 5)
}

/**
 * 按权重把 total 分钟分给各节点。
 * - 只分给权重 > 0 的节点；分钟太少时只保留权重最大的 k 个；
 * - 前置条件 total >= 15；若某轮份额 < 15 分钟，planRoundUnits 会整轮丢弃
 *   （该损耗在 remainingMinutes 较小时最坏约 39 分钟，remaining >= ~45 时 < 15 分钟/轮）；
 * - 余数补到权重最大的节点，因此目标节点分钟可能不是 5 的倍数；
 * - 其余入选节点 >= 15 分钟且为 5 的倍数。
 */
export function distributeMinutes(total: number, weights: number[]): number[] {
  const positive = weights.map(weight => Math.max(0, weight))
  const eligible = positive.map((weight, index) => ({ weight, index })).filter(item => item.weight > 0)
  if (eligible.length === 0 || total < MIN_UNIT_MINUTES) return weights.map(() => 0)
  const slots = Math.max(1, Math.floor(total / MIN_UNIT_MINUTES))
  const kept = eligible.slice()
    .sort((a, b) => b.weight - a.weight || a.index - b.index)
    .slice(0, slots)
  const sum = kept.reduce((acc, item) => acc + item.weight, 0)
  const out = weights.map(() => 0)
  for (const item of kept) out[item.index] = toFive(total * item.weight / sum)
  const target = kept.reduce((best, item) => (item.weight > best.weight ? item : best), kept[0]).index
  out[target] += total - out.reduce((acc, value) => acc + value, 0)
  return out
}

/** 拉伸比 < 0.5 的相邻同轮节点合并；合并到 bundle 拉伸比 ≥ 0.6 为止 */
function mergeThinUnits(units: RoundUnit[], metrics: RoundMetrics): RoundUnit[] {
  const out: RoundUnit[] = []
  let index = 0
  while (index < units.length) {
    const unit = units[index]
    if (unit.minutes / (unit.estHours * 60) >= STRETCH_MERGE) {
      out.push(unit)
      index++
      continue
    }
    const bundle: RoundUnit = { ...unit, chapterIds: [...unit.chapterIds], chapterTitles: [...unit.chapterTitles] }
    index++
    while (index < units.length) {
      if (bundle.chapterIds.length >= MAX_BUNDLE_CHAPTERS) break
      const next = units[index]
      const nextStretch = next.minutes / (next.estHours * 60)
      const bundleStretch = (bundle.minutes + next.minutes) / ((bundle.estHours + next.estHours) * 60)
      if (nextStretch >= STRETCH_MERGE || bundleStretch >= MERGE_TARGET) break
      bundle.chapterIds.push(...next.chapterIds)
      bundle.chapterTitles.push(...next.chapterTitles)
      bundle.title = `${bundle.title} + ${next.title}`
      bundle.estHours += next.estHours
      bundle.minutes += next.minutes
      bundle.mastered = bundle.mastered && next.mastered
      metrics.mergedUnits += 1
      index++
    }
    out.push(bundle)
  }
  return out
}

type PlannedNode = {
  chapterIds: string[]
  chapterTitles: string[]
  title: string
  kind: ChapterKind
  estHours: number
  mastered: boolean
}

export function planRoundUnits(
  pack: SubjectPack,
  remainingMinutes: number,
  foundation: string,
  weak: boolean,
  masteredChapterIds: string[],
  phaseMinutes?: RoundPhaseMinutes,
): { units: RoundUnit[]; metrics: RoundMetrics } {
  const mastered = new Set(masteredChapterIds)
  const byKind: Record<ChapterKind, PlannedNode[]> = { learn: [], practice: [], review: [] }
  for (const chapterId of orderedChapterIds(pack)) {
    for (const kind of ['learn', 'practice', 'review'] as ChapterKind[]) {
      const node = nodeOf(pack, chapterId, kind)
      if (!node) continue
      byKind[kind].push({
        chapterIds: [chapterId],
        chapterTitles: [chapterTitleOf(pack, chapterId)],
        title: node.title,
        kind,
        estHours: node.estHours,
        mastered: kind === 'learn' && mastered.has(chapterId),
      })
    }
  }
  const est = (nodes: PlannedNode[]) => nodes.reduce((acc, node) => acc + node.estHours, 0)
  const totalEst = est(byKind.learn) + est(byKind.practice) + est(byKind.review)
  const remaining = Math.max(0, remainingMinutes)
  if (totalEst <= 0 || remaining < MIN_UNIT_MINUTES) {
    return { units: [], metrics: { stretchSplitUnits: 0, mergedUnits: 0 } }
  }

  // 1) 三轮分钟：有阶段容量时按容量分配（内容权重只决定轮内怎么摊）；
  //    没有时沿用旧口径 —— review 按 estHours 占比，其余在 learn/practice 之间按基础水平配比
  let learnShare = LEARN_SHARE[foundation] ?? 0.5
  if (weak) learnShare = Math.max(0.2, learnShare - WEAK_PRACTICE_BONUS)
  let learnMinutes: number
  let practiceMinutes: number
  let reviewMinutes: number
  if (phaseMinutes) {
    const reviewShare = byKind.review.length ? est(byKind.review) / totalEst : 0
    const weights: Record<ChapterKind, number> = {
      review: reviewShare,
      learn: byKind.learn.length ? (1 - reviewShare) * (byKind.practice.length ? learnShare : 1) : 0,
      practice: byKind.practice.length ? (1 - reviewShare) * (byKind.learn.length ? 1 - learnShare : 1) : 0,
    }
    const allocated = allocateByCapacity(remaining, weights, phaseMinutes)
    learnMinutes = allocated.learn
    practiceMinutes = allocated.practice
    reviewMinutes = allocated.review
  } else {
    reviewMinutes = byKind.review.length ? Math.round(remaining * est(byKind.review) / totalEst) : 0
    const rest = remaining - reviewMinutes
    if (!byKind.practice.length) learnMinutes = rest
    else if (!byKind.learn.length) learnMinutes = 0
    else learnMinutes = Math.round(rest * learnShare)
    practiceMinutes = rest - learnMinutes
  }

  // 2) 轮内按权重分配；已掌握的 learn 节点权重 ×0.3；拉伸比越界时拆分 / 合并
  const metrics: RoundMetrics = { stretchSplitUnits: 0, mergedUnits: 0 }
  const units: RoundUnit[] = []
  const rounds: Array<[ChapterKind, number]> = [['learn', learnMinutes], ['practice', practiceMinutes], ['review', reviewMinutes]]
  for (const [kind, minutes] of rounds) {
    const nodes = byKind[kind]
    if (nodes.length === 0 || minutes < MIN_UNIT_MINUTES) continue
    const weights = nodes.map(node => node.estHours * (node.mastered ? MASTERED_LEARN_WEIGHT : 1))
    const allocated = distributeMinutes(minutes, weights)
    const roundUnits: RoundUnit[] = []
    nodes.forEach((node, index) => {
      const nodeMinutes = allocated[index]
      if (nodeMinutes < MIN_UNIT_MINUTES) return
      const stretch = nodeMinutes / (node.estHours * 60)
      if (stretch > STRETCH_SPLIT && !node.mastered) {
        const chunks = Math.min(3, Math.max(2, Math.ceil(stretch / 1.5)))
        const suffixes = SUBUNIT_SUFFIX[kind]
        let left = nodeMinutes
        for (let chunk = 0; chunk < chunks; chunk++) {
          const chunkMinutes = chunk === chunks - 1 ? left : toFive(nodeMinutes / chunks)
          if (chunkMinutes < MIN_UNIT_MINUTES) continue
          left -= chunkMinutes
          roundUnits.push({
            ...node,
            title: `${node.title}：${suffixes[chunk % suffixes.length]}`,
            estHours: node.estHours / chunks,
            minutes: chunkMinutes,
          })
        }
        metrics.stretchSplitUnits += 1
      } else {
        roundUnits.push({ ...node, minutes: nodeMinutes })
      }
    })
    units.push(...mergeThinUnits(roundUnits, metrics))
  }
  return { units, metrics }
}