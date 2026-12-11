import type { PlanBrief } from '../document'
import type { ChapterKind, SubjectPack } from './types'
import { subjectPackFor } from './index'
import { MIN_UNIT_MINUTES, planRoundUnits, type RoundPhaseMinutes, type RoundUnit } from './rounds'

/**
 * Syllabus Planner：把「章节 × 轮次」铺进真实周，只做内容时间表，不做措辞。
 * agent 与流水线共用；无内容包的科目 units = null，调用方走旧路径。
 */

export type SyllabusUnit = {
  /** 一周切片所属的一章或多章（拉伸比 < 0.5 时相邻章节会被合并） */
  chapterIds: string[]
  chapterTitles: string[]
  /** 本轮专题名；合并单元为 "A + B" */
  title: string
  kind: ChapterKind
  estHours: number
  /** 已掌握章节的回顾单元；只会出现在 learn 轮 */
  mastered: boolean
  /** 所属周（取 planSpec 的周起点，不一定是周一） */
  weekStart: string
  weekEnd: string
  minutes: number
}

export type SyllabusSubject = { subject: string; units: SyllabusUnit[] | null }

export type SyllabusPlan = {
  subjects: SyllabusSubject[]
  /** 被排到非本阶段类（或阶段类不存在）的单元数 */
  overflowUnits: number
  /** 因拉伸比 > 2 被拆成子单元的节点数 */
  stretchSplitUnits: number
  /** 因拉伸比 < 0.5 被合并的相邻章节对数 */
  mergedUnits: number
}

export type SyllabusWeek = {
  stageOrder: number
  weekIndex: number
  /** 阶段环节：learn → foundation、practice → strengthen、review → sprint */
  phase: 'foundation' | 'strengthen' | 'sprint'
  startDate: string
  endDate: string
  /** 该周的全体目标分钟（所有科目合计） */
  targetMinutes: number
  /** 该周各科的目标占比（来自 draftSpec 的 subjectMix） */
  shares: Array<{ subject: string; share: number }>
}

export type SyllabusInput = {
  targetType: string
  brief: PlanBrief
  /** 按时间顺序展开的全部周（来自 draftSpec.stages[].weeks） */
  weeks: SyllabusWeek[]
  foundation: string
  weakSubjects: string[]
  /** 测试注入用；默认走注册表 */
  resolvePack?: (subjectName: string) => SubjectPack | null
}

const PHASE_OF_KIND: Record<ChapterKind, SyllabusWeek['phase']> = {
  learn: 'foundation',
  practice: 'strengthen',
  review: 'sprint',
}
const KIND_OF_PHASE: Record<SyllabusWeek['phase'], ChapterKind> = {
  foundation: 'learn',
  strengthen: 'practice',
  sprint: 'review',
}

/** 某科在各阶段类能装下的分钟数：与 cutUnitsIntoWeeks 的每周预算同口径（周目标 × 占比，5 分钟已取整） */
function phaseMinutesFor(weeks: SyllabusWeek[], subject: string): RoundPhaseMinutes {
  const caps: RoundPhaseMinutes = { learn: 0, practice: 0, review: 0 }
  for (const week of weeks) {
    const share = week.shares.find(item => item.subject === subject)?.share ?? 0
    const amount = Math.max(0, Math.round(week.targetMinutes * share))
    const kind = KIND_OF_PHASE[week.phase]
    caps[kind] = (caps[kind] ?? 0) + amount
  }
  return caps
}

function fallbackStart(kind: ChapterKind, phases: Record<SyllabusWeek['phase'], number[]>, weekCount: number): number {
  if (kind === 'learn') return 0
  if (kind === 'practice') {
    if (phases.sprint.length) return phases.sprint[0]
    return Math.min(weekCount - 1, Math.max(0, (phases.foundation.at(-1) ?? -1) + 1))
  }
  return Math.max(0, weekCount - 1)
}

/**
 * 把单科单元切进周：
 * - 每科每周预算 = 周目标 × 该科占比；同一周多轮共享预算；
 * - 单元大于周预算时按 5 分钟粒度拆到下一周（余量 <15 分钟时整条排完，允许轻微超出）；
 * - 没有对应阶段类时从 fallback 周开始，越阶段类排布的单元计 overflowUnits；
 * - 周耗尽仍有剩余时压进最后一周，不丢分钟。
 */
function cutUnitsIntoWeeks(units: RoundUnit[], weeks: SyllabusWeek[], subject: string): { units: SyllabusUnit[]; overflowUnits: number } {
  if (weeks.length === 0) {
    return { units: units.map(unit => ({ ...unit, weekStart: '', weekEnd: '' })), overflowUnits: 0 }
  }
  const phases: Record<SyllabusWeek['phase'], number[]> = { foundation: [], strengthen: [], sprint: [] }
  weeks.forEach((week, index) => phases[week.phase].push(index))
  const budgetUsed = new Map<number, number>()
  const out: SyllabusUnit[] = []
  let overflowUnits = 0
  for (const kind of ['learn', 'practice', 'review'] as ChapterKind[]) {
    const list = units.filter(unit => unit.kind === kind)
    if (list.length === 0) continue
    const phaseWeeks = phases[PHASE_OF_KIND[kind]]
    const phaseLast = phaseWeeks.at(-1) ?? -1
    const startIndex = phaseWeeks[0] ?? fallbackStart(kind, phases, weeks.length)
    const marked = new Set<number>()
    const queue = list.map((unit, id) => ({ ...unit, id, remaining: unit.minutes }))
    for (let index = startIndex; index < weeks.length && queue.length; index++) {
      const week = weeks[index]
      const share = week.shares.find(item => item.subject === subject)?.share ?? 0
      let available = Math.max(0, Math.round(week.targetMinutes * share)) - (budgetUsed.get(index) ?? 0)
      while (available >= MIN_UNIT_MINUTES && queue.length) {
        const unit = queue[0]
        let take = Math.min(unit.remaining, available)
        if (take < unit.remaining && unit.remaining - take < MIN_UNIT_MINUTES) take = unit.remaining
        out.push({
          chapterIds: unit.chapterIds, chapterTitles: unit.chapterTitles, title: unit.title,
          kind: unit.kind, estHours: unit.estHours, mastered: unit.mastered,
          weekStart: week.startDate, weekEnd: week.endDate, minutes: take,
        })
        unit.remaining -= take
        budgetUsed.set(index, (budgetUsed.get(index) ?? 0) + take)
        available -= take
        if (unit.remaining < MIN_UNIT_MINUTES) queue.shift()
        const overflow = phaseWeeks.length > 0 ? index > phaseLast : true
        if (overflow && !marked.has(unit.id)) {
          marked.add(unit.id)
          overflowUnits += 1
        }
      }
    }
    if (queue.length) {
      const last = weeks[weeks.length - 1]
      for (const unit of queue) {
        out.push({
          chapterIds: unit.chapterIds, chapterTitles: unit.chapterTitles, title: unit.title,
          kind: unit.kind, estHours: unit.estHours, mastered: unit.mastered,
          weekStart: last.startDate, weekEnd: last.endDate, minutes: unit.remaining,
        })
        if (!marked.has(unit.id)) {
          marked.add(unit.id)
          overflowUnits += 1
        }
      }
      queue.length = 0
    }
  }
  return { units: out, overflowUnits }
}

export function buildSyllabusPlan(input: SyllabusInput): SyllabusPlan {
  const resolve = input.resolvePack ?? ((name: string) => subjectPackFor(input.targetType, name))
  const weeks = [...input.weeks].sort((a, b) => a.startDate.localeCompare(b.startDate) || a.weekIndex - b.weekIndex)
  const subjects: SyllabusSubject[] = []
  let overflowUnits = 0
  let stretchSplitUnits = 0
  let mergedUnits = 0
  for (const subject of input.brief.examSubjects) {
    const pack = resolve(subject.name)
    if (!pack) {
      subjects.push({ subject: subject.name, units: null })
      continue
    }
    const planned = planRoundUnits(
      pack,
      Math.max(0, subject.remainingMinutes),
      input.foundation,
      input.weakSubjects.includes(subject.name),
      subject.masteredChapters ?? [],
      phaseMinutesFor(weeks, subject.name),
    )
    stretchSplitUnits += planned.metrics.stretchSplitUnits
    mergedUnits += planned.metrics.mergedUnits
    const cut = cutUnitsIntoWeeks(planned.units, weeks, subject.name)
    overflowUnits += cut.overflowUnits
    subjects.push({ subject: subject.name, units: cut.units })
  }
  return { subjects, overflowUnits, stretchSplitUnits, mergedUnits }
}