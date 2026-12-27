import { freeSlots, netAvailableMinutes, type PlanBrief, type PlanDocument, type DocBlock, type DocChapter } from '../planning/document'
import { buildPlanSpec, compilePlanSpec, repairPlanSpec, verifyPlanSpec, type PlanSpec } from '../planning/planSpec'
import { deriveDocument } from '../planning/specDocument'
import type { GeneratedItem, GeneratedStage } from '../planning/generator'
import { subjectPackFor } from '../planning/knowledge'
import { addDays, diffDays, fromIso, isoOf } from './dateUtils'
import { applyDailyCap, cleanSubjects, effectiveAvailability } from './completeness'
import { matchSubjectRule, resolveStyle, type GoalStyle, type StyleStageTemplate } from './goalStyles'
import { curriculumFor, type Curriculum, type TopicRef } from './curricula'
import type { CompletenessReport, TemplateInput } from './types'

/**
 * 无 AI 规则排期引擎（纯函数）。
 *
 * 与 AI 生成的关系：
 * - 完全复用 planning 的纯函数编译器（buildPlanSpec / compilePlanSpec / verifyPlanSpec / repairPlanSpec / deriveDocument），
 *   保证阶段首尾相接、每天不超净空闲、任务挂在真实空闲时段上；
 * - 任务来源不走 AI，也不走旧版简单循环：而是「风格策略 + 科目课程表 + 学习依赖顺序 + 进度/薄弱度权重 + 每周负载均衡」逐周计算，
 *   每周任务标题都落在真实章节/知识点上，不靠重复周模板加【二刷】前缀糊弄；
 * - 本文件禁止 import 任何 modules/ai 或 aiGenerator / aiCoach 模块。
 */

export interface RulePlanOutput {
  title: string
  targetType: string
  startDate: Date
  examDate: Date
  checkpointDate: string | null
  checkpointLabel: string | null
  stages: GeneratedStage[]
  items: GeneratedItem[]
  spec: PlanSpec
  document: PlanDocument
  style: GoalStyle
  completeness: CompletenessReport
  verification: ReturnType<typeof verifyPlanSpec>
  stats: {
    totalDays: number
    itemCount: number
    totalMinutes: number
    dailyAvgMinutes: number
    subjectShare: Array<{ subject: string; minutes: number; share: number }>
  }
}

interface StageMeta {
  tpl: StyleStageTemplate
  tplIndex: number
  phaseGroup: 'single' | 'objective' | 'subjective'
  startDate: string
  endDate: string
  localIndex: number
  sortOrder: number
}

const round5 = (n: number) => Math.round(n / 5) * 5
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

function clockMin(hhmm: string): number {
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))
}

function fmtClock(mins: number): string {
  const m = Math.round(mins)
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

function slotLabel(mins: number): string {
  const h = Math.floor(mins / 60)
  return h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening'
}

function cleanTopicForTitle(topic: string): string {
  return topic.replace(/\s+/g, ' ').trim()
}

function clipTitle(text: string): string {
  const clean = text.replace(/\s+/g, ' ').replace(/[:：]{2,}/g, '：').trim()
  return clean.length <= 46 ? clean : `${clean.slice(0, 44)}…`
}

function layoutRanges(
  templates: StyleStageTemplate[],
  startIso: string,
  endIsoInclusive: string,
  phaseGroup: StageMeta['phaseGroup'],
  startSortOrder: number,
): StageMeta[] {
  const allDatesCount = diffDays(fromIso(endIsoInclusive), fromIso(startIso)) + 1
  if (allDatesCount <= 0) return []
  const sliced = allDatesCount < templates.length ? templates.slice(templates.length - Math.max(1, allDatesCount)) : templates
  const defaultRatios = sliced.length <= 3 ? [0.5, 0.3, 0.2] : [0.42, 0.3, 0.18, 0.1]
  const ratioOf = (i: number) => sliced[i].ratio ?? defaultRatios[Math.min(i, defaultRatios.length - 1)]
  const ratioSum = sliced.reduce((sum, _t, i) => sum + ratioOf(i), 0) || 1
  const rawCounts = sliced.map((_t, i) => (ratioOf(i) / ratioSum) * allDatesCount)
  const counts = rawCounts.map(v => Math.max(1, Math.round(v)))
  let sumCounts = counts.reduce((a, b) => a + b, 0)
  while (sumCounts > allDatesCount) {
    let idx = -1
    for (let i = 0; i < counts.length; i++) {
      if (counts[i] > 1 && (idx === -1 || counts[i] > counts[idx])) idx = i
    }
    if (idx === -1) break
    counts[idx] -= 1
    sumCounts -= 1
  }
  while (sumCounts < allDatesCount) {
    let idx = 0
    for (let i = 1; i < counts.length; i++) {
      if (rawCounts[i] / Math.max(1, counts[i]) > rawCounts[idx] / Math.max(1, counts[idx])) idx = i
    }
    counts[idx] += 1
    sumCounts += 1
  }
  let cursor = fromIso(startIso)
  return sliced.map((tpl, i) => {
    const s = isoOf(cursor)
    const e = isoOf(addDays(cursor, counts[i] - 1))
    cursor = addDays(cursor, counts[i])
    return {
      tpl,
      tplIndex: templates.indexOf(tpl),
      phaseGroup,
      startDate: s,
      endDate: e,
      localIndex: tplIndexOf(templates, tpl, i),
      sortOrder: startSortOrder + i,
    }
  })
}

function tplIndexOf(templates: StyleStageTemplate[], tpl: StyleStageTemplate, fallback: number): number {
  const idx = templates.indexOf(tpl)
  return idx >= 0 ? idx : fallback
}

function subjectMatches(a: string, b: string): boolean {
  const norm = (x: string) => x.toLowerCase().replace(/\s+/g, '')
  const na = norm(a)
  const nb = norm(b)
  return na === nb || (na.length >= 2 && nb.includes(na)) || (nb.length >= 2 && na.includes(nb))
}

function isWeak(input: TemplateInput, subject: string): boolean {
  return input.weakSubjects.some(w => subjectMatches(w, subject))
}

function progressOf(input: TemplateInput, subject: string): string {
  return input.subjectProgress[subject] ?? ''
}

function dependencyKeyOf(style: GoalStyle, subject: string): number {
  if (!style.dependencyOrder) return -1
  const rules = [
    { idx: 0, re: /数据结构/ },
    { idx: 1, re: /组成原理|计组/ },
    { idx: 2, re: /操作系统/ },
    { idx: 3, re: /计算机网络|计网/ },
  ]
  // 如果是总「408」单科目，走 umbrella 课程表（内部已按依赖排好），不参与四科错峰
  if (/408|计算机综合|计算机基础综合/.test(subject) && !/数据结构|操作系统/.test(subject)) return -1
  for (const r of rules) {
    if (r.re.test(subject) && style.dependencyOrder.some(d => r.re.test(d))) return r.idx
  }
  return -1
}

export function buildTemplateBrief(input: TemplateInput, style: GoalStyle, startIso: string, examIso: string): PlanBrief {
  const subjects = cleanSubjects(input)
  const availability = applyDailyCap(effectiveAvailability(input), input.dailyMinutes)
  const fixedCommitments = input.fixedCommitments.map(c => ({
    weekday: c.weekday, start: c.start, end: c.end, label: c.label || '固定占用',
  }))

  // 估算各科剩余目标分钟：按风格默认权重 + 薄弱加成算出相对份额，再乘总可用分钟。
  // 这里给 remainingMinutes 非零值是为了让 buildPlanSpec 内部 subjectMix 合理（每日实际排课仍由我们逐周 tasks 决定）。
  const weights = subjects.map(name => {
    const rule = matchSubjectRule(style, name)
    const w = rule.weight * (isWeak(input, name) ? 1.3 : 1)
    return { name, weight: w }
  })
  const weightSum = weights.reduce((s, w) => s + w.weight, 0) || 1
  const roughTotalMinutes = Math.max(3000, (input.dailyMinutes && input.dailyMinutes > 0 ? input.dailyMinutes : 240) * Math.max(7, diffDays(fromIso(examIso), fromIso(startIso))))
  const totalDays = Math.max(1, diffDays(fromIso(examIso), fromIso(startIso)))
  const milestoneDate = isoOf(addDays(fromIso(examIso), -Math.min(10, Math.max(2, Math.round(totalDays * 0.08)))))

  const examSubjects = subjects.map(name => {
    const w = weights.find(item => item.name === name)!.weight
    const prog = progressOf(input, name)
    const progLabel = prog === 'none' ? '还没开始，需完整一轮打底'
      : prog === 'learning' ? '一轮进行中，继续推进并强化练习'
        : prog === 'firstDone' ? '一轮已过完，可侧重题型训练与查漏补缺'
          : prog === 'reviewing' ? '已进入二轮/真题阶段，维持手感并突破薄弱点'
            : '进度未说明，按常规基础进度规划'
    return {
      name,
      progress: progLabel,
      scope: '按考试大纲与所选备考风格推进核心范围',
      remainingMinutes: Math.round((roughTotalMinutes * w / weightSum) / 30) * 30,
      milestone: `完成${(style.stageTemplates ?? style.objectiveStageTemplates ?? [])[1]?.name ?? '强化阶段'}核心目标`,
      milestoneDate,
      milestoneMinutes: 0,
      estimated: true,
    }
  })

  const notes: string[] = [
    `生成方式：模板规则生成（${style.name}），未调用大模型。`,
    ...(input.extras.crossMajor ? ['个人情况：跨考 / 跨专业备考'] : []),
    ...(input.extras.cBasic ? [`编程基础：${input.extras.cBasic === 'ok' ? '较扎实' : input.extras.cBasic === 'weak' ? '学过但不熟' : '零基础'}`] : []),
    ...(input.extras.province ? [`报考省份：${input.extras.province}（请以本省考试院当年大纲核对科目与题型）`] : []),
    ...(input.extras.objectivePassed ? ['当前状态：客观题已通过，直接进入主观题备考'] : []),
    ...(input.extras.note ? [`个人偏好备注：${input.extras.note}`] : []),
  ]

  return {
    summary: `${input.targetType}备考 · ${style.shortName}（模板生成）`,
    goals: [`在 ${examIso} 前完成既定备考目标`],
    constraints: ['按个人真实空闲时段排课，不占用已确认固定事项'],
    focus: input.weakSubjects.length ? input.weakSubjects.map(s => `重点补强：${s}`) : subjects.slice(0, 3),
    materials: [],
    notes,
    examSubjects,
    availability,
    fixedCommitments,
    preference: input.extras.note ?? '',
    availabilityConfirmed: true,
    commitmentsConfirmed: true,
  }
}

function buildStagesMeta(style: GoalStyle, input: TemplateInput, startIso: string, examIso: string): {
  stages: StageMeta[]
  checkpointIso: string | null
  objectiveDays: number
} {
  const todayMs = fromIso(startIso).getTime()
  const cpRaw = input.checkpointExamDate
  const cpValid = /^\d{4}-\d{2}-\d{2}$/.test(cpRaw) && fromIso(cpRaw).getTime() > todayMs && fromIso(cpRaw).getTime() < fromIso(examIso).getTime()
  const useDual = input.targetType === '法考' && input.extras.objectivePassed !== true && cpValid
  if (!useDual) {
    const templates = (input.targetType === '法考' && style.subjectiveStageTemplates)
      ? style.subjectiveStageTemplates
      : (style.stageTemplates ?? style.objectiveStageTemplates ?? [])
    const allDays = diffDays(fromIso(examIso), fromIso(startIso))
    // 单日期下直接是主观冲刺（法考已过客观题）时，taskStageKey 以主观 3 段处理
    const ranges = layoutRanges(templates, startIso, isoOf(addDays(fromIso(examIso), -1)), input.targetType === '法考' ? 'subjective' : 'single', 0)
    return { stages: ranges.map(r => ({ ...r, localIndex: templates.indexOf(r.tpl) })), checkpointIso: null, objectiveDays: allDays }
  }

  const objTemplates = style.objectiveStageTemplates ?? style.stageTemplates ?? []
  const subTemplates = style.subjectiveStageTemplates ?? (style.stageTemplates ? style.stageTemplates.slice(-2) : objTemplates)
  const objEndInclusive = cpRaw // 客观题当天作为阶段结束边界（verifyPlanSpec 硬要求 endDate === checkpointDate）
  const subStart = isoOf(addDays(fromIso(cpRaw), 1))
  const subEnd = isoOf(addDays(fromIso(examIso), -1))

  const objRanges = layoutRanges(objTemplates, startIso, objEndInclusive, 'objective', 0)
  const subRanges = subStart <= subEnd ? layoutRanges(subTemplates, subStart, subEnd, 'subjective', objRanges.length) : []
  const combined = [...objRanges, ...subRanges].map((r, idx) => ({ ...r, sortOrder: idx }))
  return { stages: combined, checkpointIso: cpRaw, objectiveDays: diffDays(fromIso(cpRaw), fromIso(startIso)) }
}

export function buildRulePlan(input: TemplateInput, completeness: CompletenessReport, now = new Date()): RulePlanOutput {
  const style = resolveStyle(input)
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const startIso = isoOf(today)
  const examIso = input.examDate
  const subjects = cleanSubjects(input)
  const { stages: stageMetas, checkpointIso } = buildStagesMeta(style, input, startIso, examIso)
  const brief = buildTemplateBrief(input, style, startIso, examIso)

  const checkpointLabel = checkpointIso ? (input.checkpointExamLabel.trim() || '客观题') : null
  const examDate = fromIso(examIso)
  const title = `${input.targetType}${style.id === 'kaoyan-408' ? '408' : ''}全程计划（${stageMetas.length}段）`.slice(0, 32)

  const stageSkeleton: GeneratedStage[] = stageMetas.map(meta => ({
    name: meta.tpl.name.slice(0, 16),
    startDate: fromIso(meta.startDate),
    endDate: fromIso(meta.endDate),
    sortOrder: meta.sortOrder,
    strategy: meta.tpl.shortStrategy.slice(0, 76),
    milestones: meta.tpl.milestones.slice(0, 3).map(m => m.slice(0, 40)),
  }))

  const rebuildSpec = (stages: GeneratedStage[]) => buildPlanSpec({
    title,
    targetType: input.targetType,
    startDate: today,
    examDate,
    checkpointDate: checkpointIso,
    checkpointLabel,
    brief,
    weakSubjects: input.weakSubjects.filter(w => subjects.some(s => subjectMatches(s, w))),
    stages,
    budget: null,
  })

  // 先编译一次拿到编译器给每个 stage 划分的 phase（foundation/strengthen/sprint）与周边界
  let spec = rebuildSpec(stageSkeleton)
  const objTotalDays = Math.max(1, diffDays(fromIso(checkpointIso ?? examIso), fromIso(startIso)))

  // 课程表游标：全程共享，科目未启动时不推进游标，启动后沿课程表连续推进不回头
  const curricula = new Map<string, Curriculum>()
  const cursors = new Map<string, number>()
  const kindCounts = new Map<string, number>()
  for (const s of subjects) {
    curricula.set(s, curriculumFor(input.targetType, s, style, input.extras.mathCategory))
  }

  // 记录 preferMorning 任务（用于编译后把晨间背诵放到当天最早的空闲窗口）
  const morningKeys = new Set<string>()

  const pickTemplateForKind = (
    templates: Array<{ title: string; preferMorning?: boolean }>,
    kind: 'learn' | 'practice' | 'review',
    occIndex: number,
  ) => {
    const matchIdxs: number[] = []
    templates.forEach((t, i) => {
      const txt = t.title
      if (kind === 'learn' && /精学|教材|精讲|精读|基础材料|系统梳理|语法精|认知/.test(txt) && !/刷|错题重做/.test(txt)) matchIdxs.push(i)
      if (kind === 'practice' && /习题|练习|真题|刷|训练|专项|限时|做题|精做|模考|模拟|组练|写作|成文|答题/.test(txt) && !/错题重做|错题回炉/.test(txt)) matchIdxs.push(i)
      if (kind === 'review' && /错题|复盘|回顾|速记|回看|默写|保温|过筛|总结|回顾/.test(txt)) matchIdxs.push(i)
    })
    if (matchIdxs.length === 0) {
      const fallback = kind === 'learn' ? 0 : kind === 'practice' ? Math.min(1, templates.length - 1) : templates.length - 1
      return templates[clamp(fallback, 0, templates.length - 1)]
    }
    return templates[matchIdxs[occIndex % matchIdxs.length]]
  }

  for (let sIdx = 0; sIdx < spec.stages.length; sIdx++) {
    const specStage = spec.stages[sIdx]
    const meta = stageMetas[sIdx]
    const weeks = specStage.weeks
    const takeTopic = (s: string, kind: 'learn' | 'practice' | 'review'): TopicRef => {
      const list = curricula.get(s)?.[kind] ?? []
      if (!list.length) return { title: `${s}核心考点` }
      const key = `${s}|${kind}`
      const i = cursors.get(key) ?? 0
      cursors.set(key, i + 1)
      return list[i % list.length]
    }

    // 当前阶段模板在 6 段中的权重索引（法考客观 0-2、主观 3-5；其余直接用全局阶段序号）
    const weightKey = meta.phaseGroup === 'objective'
      ? meta.tplIndex
      : meta.phaseGroup === 'subjective'
        ? (input.targetType === '法考' ? 3 : 0) + (style.subjectiveStageTemplates ? (style.subjectiveStageTemplates.indexOf(meta.tpl) >= 0 ? style.subjectiveStageTemplates.indexOf(meta.tpl) : meta.localIndex) : meta.tplIndex)
        : meta.sortOrder
    // tasksByStage 索引：单日期主观模板需要显式映射到 rule.tasksByStage 的 3..5 段
    const tplStageIndexForTasks = meta.phaseGroup === 'subjective' && input.targetType === '法考'
      ? 3 + (style.subjectiveStageTemplates ? (style.subjectiveStageTemplates.indexOf(meta.tpl) >= 0 ? style.subjectiveStageTemplates.indexOf(meta.tpl) : meta.localIndex) : meta.localIndex)
      : meta.tplIndex

    for (let wIdx = 0; wIdx < weeks.length; wIdx++) {
      const week = weeks[wIdx]
      // 本周真实存在的日期与净可用分钟
      const dayMap = new Map<number, { date: string; cap: number; morningStart: number }>()
      for (let d = week.startDate; d <= week.endDate; d = isoOf(addDays(fromIso(d), 1))) {
        const date = fromIso(d)
        const weekday = date.getUTCDay() === 0 ? 7 : date.getUTCDay()
        const slots = freeSlots(brief, date)
        const cap = d === checkpointIso ? 0 : netAvailableMinutes(brief, date)
        dayMap.set(weekday, { date: d, cap, morningStart: slots[0] ? clockMin(slots[0].start) : 1440 })
      }
      const availableDays = Array.from(dayMap.entries()).filter(([, v]) => v.cap >= 20)
      if (availableDays.length === 0) {
        week.tasks = []
        continue
      }

      // 计算本周进度：用于 startProgressRatio 与 408 依赖窗口
      const periodStartIso = meta.phaseGroup === 'subjective' && checkpointIso ? isoOf(addDays(fromIso(checkpointIso), 1)) : startIso
      const periodEndIso = meta.phaseGroup === 'objective' && checkpointIso ? checkpointIso : examIso
      const periodProg = clamp(diffDays(fromIso(week.startDate), fromIso(periodStartIso)) / Math.max(1, diffDays(fromIso(periodEndIso), fromIso(periodStartIso))), 0, 1)
      const overallProg = clamp(diffDays(fromIso(week.startDate), fromIso(startIso)) / Math.max(1, objTotalDays), 0, 1)
      void overallProg
      const stageLocalProg = weeks.length > 1 ? wIdx / (weeks.length - 1) : 0.5

      const note = input.extras.note ?? ''
      const preferWeekend = /周末/.test(note) && /多|大块|有空|充足/.test(note)

      const subjectWeights = new Map<string, number>()
      for (const s of subjects) {
        const rule = matchSubjectRule(style, s)
        if (meta.phaseGroup === 'subjective' && rule.skipInSubjective) continue
        if (meta.phaseGroup === 'single' || meta.phaseGroup === 'objective') {
          const startStage = rule.startStageIndex ?? 0
          const effectiveStart = spec.stages.length < 2 ? 0 : Math.min(startStage, spec.stages.length - 1)
          if (meta.sortOrder < effectiveStart) continue
        }
        if (rule.startProgressRatio !== undefined) {
          const shortPeriod = diffDays(fromIso(periodEndIso), fromIso(periodStartIso)) < 60
          const threshold = shortPeriod ? Math.min(rule.startProgressRatio, 0.3) : rule.startProgressRatio
          if (periodProg < threshold) continue
        }
        let w = rule.weight * (rule.stageWeights?.[Math.min(weightKey, rule.stageWeights.length - 1)] ?? 1)
        if (isWeak(input, s)) w *= 1.35
        const prog = progressOf(input, s)
        if (prog === 'none') w *= 1.1
        else if (prog === 'learning') w *= 1.05
        else if (prog === 'reviewing') w *= 0.9
        const depKey = dependencyKeyOf(style, s)
        if (depKey >= 0 && meta.phaseGroup !== 'subjective' && meta.tplIndex === 0) {
          const depPresent = new Set<number>()
          for (const other of subjects) {
            const dk = dependencyKeyOf(style, other)
            if (dk >= 0) depPresent.add(dk)
          }
          const m = depPresent.size
          if (m >= 2) {
            const rank = Array.from(depPresent).sort((a, b) => a - b).indexOf(depKey)
            const winStart = rank / (m + 1.1)
            const winEnd = Math.min(1.02, (rank + 2.2) / (m + 1.1))
            if (stageLocalProg < winStart) {
              continue
            } else if (stageLocalProg <= winEnd) {
              w *= 1.45
            } else {
              w *= 0.38
            }
          }
        }
        if (w > 0.02) {
          subjectWeights.set(s, w)
        }
      }
      // 兜底：极端情况下本周权重全空（如极短计划恰好卡在闸门外），给所有科目一点权重
      if (subjectWeights.size === 0) {
        for (const s of subjects) subjectWeights.set(s, 1)
      }

      const sumW = Array.from(subjectWeights.values()).reduce((a, b) => a + b, 0) || 1
      const weekCap = availableDays.reduce((sum, [, v]) => sum + v.cap, 0)
      const fillRatio = specStage.phase === 'sprint' ? 0.88 : 0.86
      const targetTotal = weekCap * fillRatio

      interface Candidate {
        subject: string
        title: string
        minutes: number
        preferMorning: boolean
        isDrill: boolean
        chapterId?: string
        chapterTitle?: string
        chapterKind?: 'learn' | 'practice' | 'review'
      }

      const candidates: Candidate[] = []

      for (const [s, rawWeight] of subjectWeights.entries()) {
        const rule = matchSubjectRule(style, s)
        const minutesForSubject = targetTotal * (rawWeight / sumW)
        if (minutesForSubject < 20) continue
        const taskCount = clamp(Math.round(minutesForSubject / 60), 1, Math.min(5, availableDays.length))
        const perTask = clamp(round5(minutesForSubject / taskCount), 25, 80)

        const prog = progressOf(input, s)
        for (let c = 0; c < taskCount; c++) {
          const templates = rule.tasksByStage[Math.min(tplStageIndexForTasks, rule.tasksByStage.length - 1)] ?? []
          if (!templates.length) continue

          // 决定本轮动作类型（学/练/复习）并按该类型挑选语义匹配的模板与主题游标
          const seqKey = `seq|${s}`
          const seq = kindCounts.get(seqKey) ?? 0
          kindCounts.set(seqKey, seq + 1)
          let kind: 'learn' | 'practice' | 'review'
          if (specStage.phase === 'foundation') {
            kind = (['learn', 'learn', 'practice', 'learn', 'practice', 'review'] as const)[seq % 6]
          } else if (specStage.phase === 'strengthen') {
            kind = (['practice', 'practice', 'learn', 'review', 'practice', 'review'] as const)[seq % 6]
          } else {
            kind = (['review', 'practice', 'review', 'practice'] as const)[seq % 4]
          }

          if (prog === 'none' && kind === 'review' && wIdx < weeks.length * 0.7) kind = 'learn'
          if (kind === 'practice' && prog === 'none' && specStage.phase === 'foundation' && seq < 3) kind = 'learn'
          if ((prog === 'firstDone' || prog === 'reviewing') && kind === 'learn') {
            kind = seq % 2 === 0 ? 'practice' : 'review'
          }
          // 408 依赖窗口已过、处于保温复习段：少精学，多刷题/回顾
          const depKey = dependencyKeyOf(style, s)
          if (depKey >= 0 && meta.phaseGroup !== 'subjective' && meta.tplIndex === 0) {
            const listW = subjectWeights.get(s) ?? 1
            const maxW = Math.max(...subjectWeights.values())
            if (listW < maxW * 0.45 && kind === 'learn') kind = kindCounts.get(seqKey)! % 2 === 0 ? 'practice' : 'review'
          }

          const occKey = `occ|${s}|${kind}`
          const kindOcc = kindCounts.get(occKey) ?? 0
          kindCounts.set(occKey, kindOcc + 1)

          const tpl = pickTemplateForKind(templates, kind, kindOcc)
          const topicRef = takeTopic(s, kind)
          let topicText = cleanTopicForTitle(topicRef.title)
          if (tpl.title.includes('{topic}')) {
            // 模板自带括号说明时，去掉 topic 自带括号后缀，避免双括号嵌套（如「图的存储结构（画出...）」）
            const afterPh = tpl.title.split('{topic}')[1] ?? ''
            if (afterPh.includes('（') || afterPh.includes('(')) topicText = topicText.replace(/（.*?）/g, '').trim()
            // 避免「数据结构精学：数据结构:线性表」类重复前缀
            topicText = topicText.replace(new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[:：]`), '').trim()
          }
          let rawTitle = (tpl.title || `${s}：{topic}`)
            .replaceAll('{topic}', topicText)
            .replaceAll('{subject}', s)
          // 模板没有 {topic} 占位且是同周重复选中同一模板时，给序号区分分组练习
          if (!tpl.title.includes('{topic}')) {
            const sameTplInWeek = candidates.filter(item => item.subject === s && item.title.startsWith(clipTitle(rawTitle).slice(0, 16))).length
            if (sameTplInWeek > 0 && templates.length <= 2) {
              rawTitle = `${rawTitle}（第${sameTplInWeek + 1}组）`
            }
          }
          const title = clipTitle(rawTitle)

          const chapterId = topicRef.chapterId
          const item: Candidate = {
            subject: s,
            title,
            minutes: clamp(perTask, 20, 80),
            preferMorning: tpl.preferMorning === true,
            isDrill: false,
            ...(chapterId ? {
              chapterId, chapterTitle: topicRef.chapterTitle, chapterKind: topicRef.kind ?? kind,
            } : {}),
          }
          candidates.push(item)
          morningKeys.delete(`${s}|${title}`)
          if (item.preferMorning) morningKeys.add(`${s}|${title}`)
        }

        // 高频小剂量晨间任务（单词 / 常识 / 理论法晨读 / 政治背诵）：只在科目已启动时排
        const drill = rule.dailyDrill
        const drillStartStage = spec.stages.length < 2 ? 0 : Math.min(rule.startStageIndex ?? 0, spec.stages.length - 1)
        const drillStarted = meta.phaseGroup !== 'single' || meta.sortOrder >= drillStartStage
        if (drill && drillStarted) {
          const drillDays = Math.min(drill.daysPerWeek, availableDays.length)
          for (let k = 0; k < drillDays; k++) {
            const suffixes = ['（滚动记忆）', '（复习+新内容）', '（默写自测）', '（关键词速记）']
            const title = clipTitle(k === 0 ? drill.title : `${drill.title}${suffixes[k % suffixes.length]}`)
            candidates.push({
              subject: s,
              title,
              minutes: clamp(round5(drill.minutes), 20, 45),
              preferMorning: drill.preferMorning !== false,
              isDrill: true,
            })
            morningKeys.add(`${s}|${title}`)
          }
        }
      }

      // 按星期容量贪心负载均衡：大块优先放到容量大的日子，晨间小任务尽量放到有早间窗口且不同的日子
      const assigned = new Map<number, number>(availableDays.map(([wd]) => [wd, 0]))
      const subjectOnDay = new Map<number, Set<string>>(availableDays.map(([wd]) => [wd, new Set<string>()]))
      const weekTasks: Array<{ weekday: number; subject: string; title: string; minutes: number; chapterId?: string; chapterTitle?: string; chapterKind?: 'learn' | 'practice' | 'review' }> = []
      const usedDaySubjectTitle = new Set<string>()

      const orderCandidates = [...candidates].sort((a, b) => {
        if (a.isDrill !== b.isDrill) return a.isDrill ? 1 : -1
        return b.minutes - a.minutes
      })

      for (const cand of orderCandidates) {
        let bestWd = -1
        let bestCost = Infinity
        for (const [wd, info] of availableDays) {
          const used = assigned.get(wd) ?? 0
          if (used + cand.minutes > info.cap * 0.92 && used + cand.minutes > info.cap) continue
          const ratioAfter = (used + cand.minutes) / info.cap
          let cost = ratioAfter
          const subjSet = subjectOnDay.get(wd)!
          if (subjSet.has(cand.subject)) {
            // 同科同日尽量避免；晨间小任务严格不与同科小任务挤同一天
            cost += cand.isDrill ? 4.0 : 0.65
          }
          // 同一天不要出现两条完全同名任务
          const dayKey = `${wd}|${cand.subject}|${cand.title}`
          if (usedDaySubjectTitle.has(dayKey)) cost += 6.0

          if (cand.preferMorning) {
            cost -= info.morningStart < 10 * 60 ? 0.22 : 0
            cost += (assigned.get(wd) ?? 0) / Math.max(60, info.cap) * 0.2
          }
          if (preferWeekend && (wd === 6 || wd === 7)) cost -= 0.12
          // 避免所有日子满分导致某天过空：优先填相对空的那天
          if (cost < bestCost - 1e-6) {
            bestCost = cost
            bestWd = wd
          }
        }
        if (bestWd === -1) {
          // 极端兜底：选当天比例最低的可排日
          let minRatio = Infinity
          for (const [wd, info] of availableDays) {
            const r = (assigned.get(wd) ?? 0) / Math.max(1, info.cap)
            if (r < minRatio) { minRatio = r; bestWd = wd }
          }
        }
        const info = dayMap.get(bestWd)!
        assigned.set(bestWd, (assigned.get(bestWd) ?? 0) + cand.minutes)
        subjectOnDay.get(bestWd)!.add(cand.subject)
        usedDaySubjectTitle.add(`${bestWd}|${cand.subject}|${cand.title}`)

        // 同日同科目若真有两条且标题撞车，追加序号区分（概率极低）
        let finalTitle = cand.title
        if (weekTasks.some(t => t.weekday === bestWd && t.subject === cand.subject && t.title === finalTitle)) {
          finalTitle = clipTitle(`${finalTitle.slice(0, 36)}（二）`)
        }

        weekTasks.push({
          weekday: bestWd,
          subject: cand.subject,
          title: finalTitle,
          minutes: cand.minutes,
          ...(cand.chapterId ? {
            chapterId: cand.chapterId,
            chapterTitle: cand.chapterTitle,
            chapterKind: cand.chapterKind,
          } : {}),
        })
      }

      week.tasks = weekTasks
    }
  }

  // 编译 → 硬错误定向修复（仅在 !ok 时触发，避免警告驱动的 repair 破坏政治延后启动等刻意设计）
  let plan = compilePlanSpec(spec)
  let verification = verifyPlanSpec(spec, plan)
  for (let round = 0; round < 2 && !verification.ok; round++) {
    const repaired = repairPlanSpec(spec, verification)
    if (repaired.actions.length === 0) break
    spec = repaired.spec
    // 清理修复器可能补进来的 REVIEW_SUBJECT，保证只出现用户确认的科目
    for (const stage of spec.stages) {
      for (const week of stage.weeks) {
        week.tasks = week.tasks.filter(task => subjects.includes(task.subject))
      }
    }
    plan = compilePlanSpec(spec)
    verification = verifyPlanSpec(spec, plan)
  }

  // 晨间优先任务在编译后按当天空闲窗口重排起始时间（保持分钟数与总量不变，绝不超容量）
  const itemsByDay = new Map<string, GeneratedItem[]>()
  for (const item of plan.items) {
    const key = isoOf(item.planDate)
    if (!itemsByDay.has(key)) itemsByDay.set(key, [])
    itemsByDay.get(key)!.push(item)
  }

  const finalItems: GeneratedItem[] = []
  for (const [dayIso, dayItems] of Array.from(itemsByDay.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    const briefSlots = freeSlots(brief, fromIso(dayIso))
      .map(s => ({ start: clockMin(s.start), end: clockMin(s.end), cursor: clockMin(s.start) }))
      .filter(s => s.end - s.start >= 15)
    const ordered = [...dayItems].sort((a, b) => {
      const am = morningKeys.has(`${a.subject}|${a.title}`) ? 0 : 1
      const bm = morningKeys.has(`${b.subject}|${b.title}`) ? 0 : 1
      if (am !== bm) return am - bm
      return b.minutes - a.minutes
    })
    const timed: GeneratedItem[] = []
    for (const item of ordered) {
      let placed = false
      for (const slot of briefSlots) {
        if (slot.end - slot.cursor < item.minutes) continue
        const start = slot.cursor
        slot.cursor += item.minutes
        timed.push({ ...item, startTime: fmtClock(start), slot: slotLabel(start) })
        placed = true
        break
      }
      if (!placed) {
        // 若个别任务因碎片空隙放不下，丢弃它而不是塞进非空闲窗口（总量已按 86% 控制，几乎不会触发）
        continue
      }
    }
    timed.sort((a, b) => (a.startTime ?? '').localeCompare(b.startTime ?? ''))
    timed.forEach((item, i) => {
      item.sortOrder = i
      finalItems.push(item)
    })
  }

  // 生成 8 章计划书：02/03/04 由 deriveDocument 从真实 spec 派生，01/05/06/07/08 用风格与本周真实课程数据撰写
  const document = buildTemplateDocument(spec, title, input, style, stageMetas, brief, subjects)

  const subjectMinutes = new Map<string, number>()
  for (const item of finalItems) {
    subjectMinutes.set(item.subject, (subjectMinutes.get(item.subject) ?? 0) + item.minutes)
  }
  const totalMinutes = finalItems.reduce((s, i) => s + i.minutes, 0)
  const totalDays = Math.max(1, diffDays(examDate, today))

  return {
    title,
    targetType: input.targetType,
    startDate: today,
    examDate,
    checkpointDate: checkpointIso,
    checkpointLabel,
    stages: stageSkeleton,
    items: finalItems,
    spec,
    document,
    style,
    completeness,
    verification,
    stats: {
      totalDays,
      itemCount: finalItems.length,
      totalMinutes,
      dailyAvgMinutes: Math.round(totalMinutes / totalDays),
      subjectShare: subjects.map(name => {
        const m = subjectMinutes.get(name) ?? 0
        return { subject: name, minutes: m, share: totalMinutes > 0 ? Math.round((m / totalMinutes) * 1000) / 10 : 0 }
      }).sort((a, b) => b.minutes - a.minutes),
    },
  }
}

function buildTemplateDocument(
  spec: PlanSpec,
  title: string,
  input: TemplateInput,
  style: GoalStyle,
  stageMetas: StageMeta[],
  brief: PlanBrief,
  subjects: string[],
): PlanDocument {
  // 直接调用 specDocument 的 deriveDocument：它固定保留 02/03/04 真实派生数字，用我们的章节覆盖 01/05/06/07/08
  const text = (value: string, emph = false): DocBlock => emph ? { type: 'text', text: value, emph } : { type: 'text', text: value }
  const cards = (cards: Array<{ icon?: string; title: string; subtitle?: string; lines: string[] }>): DocBlock => ({ type: 'cards', cards })
  const tables = (titleText: string, columns: string[], rows: string[][]): DocBlock => ({
    type: 'tables',
    tables: [{ title: titleText, columns, rows: rows.map(r => r.map(c => String(c).slice(0, 120))) }],
  })

  // 首四周启动清单：从 spec 第 0 阶段的前 4 个真实周里挑代表性任务，让用户拿到手就能立刻开始
  const launchCards = spec.stages[0]?.weeks.slice(0, 4).map((week, idx) => {
    const sampleTasks = [...week.tasks]
      .filter(t => !/单词滚动|碎片记忆|晨读/.test(t.title))
      .sort((a, b) => b.minutes - a.minutes)
      .filter((t, i, arr) => arr.findIndex(x => x.subject === t.subject) === i)
      .slice(0, 3)
      .map(t => `${t.subject}：${t.title}（${t.minutes}分钟）`)
    return {
      icon: String(idx + 1),
      title: `第 ${idx + 1} 周（${week.startDate} ~ ${week.endDate}）`,
      subtitle: week.index === 0 ? '先用这一周跑顺作息，不必追求 100% 完成' : '保持节奏，周日晚检查进度',
      lines: sampleTasks.length ? sampleTasks : ['按你的可用时段完成本周各科核心任务'],
    }
  }) ?? []

  // 资料建议：按用户实际科目匹配风格资料库，命中知识包时并入包内教材/习题资源说明
  const materialCards = subjects.map(sub => {
    const tip = style.materialTips.find(m => m.match.some(k => k !== '' && sub.includes(k))) ?? style.materialTips.find(m => m.match.includes(''))
    const pack = subjectPackFor(input.targetType, sub)
    const packRes = pack ? pack.resources.slice(0, 2).map(r => `${r.category}：${r.use}`) : []
    return {
      icon: '书',
      title: sub,
      subtitle: isWeak(input, sub) ? '已标记薄弱科目，资料宁精勿多' : '优先选一套主教材跟到底',
      lines: Array.from(new Set([...(tip?.items ?? []).slice(0, 3), ...packRes])).slice(0, 4),
    }
  })

  const customChapters: DocChapter[] = [
    {
      no: '01',
      title: '起点盘点与目标设定',
      intro: `${style.name}：${style.tagline}。本计划按你填写的考试日期、科目与可用时段生成，全程未消耗 AI 额度。`,
      blocks: [
        text(style.summary, true),
        { type: 'text', text: '为什么采用这套节奏：' },
        { type: 'cards', cards: style.methodBasis.map((line, i) => ({ icon: String(i + 1), title: `方法依据 ${i + 1}`, lines: [line] })) },
        text(`考试目标日：${input.examDate}${input.checkpointExamDate && input.extras.objectivePassed !== true && input.targetType === '法考' ? `，客观题日：${input.checkpointExamDate}` : ''}；当前基础自评：${input.foundation}。${input.extras.province ? `报考省份：${input.extras.province}。` : ''}`),
      ],
    },
    { no: '02', title: '阶段总览', blocks: [] },
    { no: '03', title: '各科全程规划', blocks: [] },
    { no: '04', title: '每日作息表', blocks: [] },
    {
      no: '05',
      title: '启动四周',
      intro: '计划再好也要第一周跑起来才算数。下面是第 1 阶段前 4 周的重点任务方向（按你的真实时间表编译）：',
      blocks: [
        launchCards.length ? { type: 'cards', cards: launchCards } : text('第一阶段任务已排入每日清单，打开「计划」页即可按天执行。'),
        text(`第一阶段自查标准：${stageMetas[0]?.tpl.selfCheck ?? '每周对照阶段里程碑检查完成情况'}`),
      ],
    },
    {
      no: '06',
      title: '资料清单',
      intro: '资料贵精不贵多。每一科确定 1 套主教材 + 1 本题库 + 历年真题即可，把这几本吃透远胜囤十本新书。',
      blocks: [cards(materialCards)],
    },
    {
      no: '07',
      title: '执行军规',
      intro: '下面是这套备考风格最容易踩的坑，以及让计划真正落地的执行规则：',
      blocks: [
        { type: 'text', text: '五个最容易踩的坑（避开就赢过一半人）：', emph: true },
        { type: 'cards', cards: style.pitfallTips.map((tip, i) => ({ icon: '!', title: `避坑 ${i + 1}`, lines: [tip] })) },
        { type: 'text', text: '日常执行军规：', emph: true },
        tables('每日执行清单', ['序号', '军规'], style.dailyRules.map((r, i) => [String(i + 1), r])),
        text('进度落后了怎么办：优先保住核心科目与高频考点；偶发 1 天没做完，用「计划」页的微调功能把任务顺延或压缩，不要熬夜翻倍补。模板按客观规律排期，仅供参考，请结合官方最新考试大纲与个人状态调整。'),
      ],
    },
    {
      no: '08',
      title: '附录:关键时间线',
      intro: `本计划从 ${spec.startDate} 起排至 ${spec.examDate} 前一日，共覆盖 ${diffDays(fromIso(spec.examDate), fromIso(spec.startDate))} 天。`,
      blocks: [
        tables('阶段里程碑速查', ['阶段', '起止日期', '自查标准'], stageMetas.map(m => [`${m.tpl.name}`, `${m.startDate} ~ ${m.endDate}`, m.tpl.selfCheck.slice(0, 38)])),
        text('温馨提示：考试报名时间、准考证打印与具体考试日期请以官方通知为准。祝你稳扎稳打，一次上岸！'),
      ],
    },
  ]

  // 调用纯函数派生器合并 02/03/04
  const merged = deriveDocument(spec, { title, hero: buildHeroInput(spec, style, subjects), chapters: customChapters }, title)
  void brief
  return merged
}

function buildHeroInput(spec: PlanSpec, style: GoalStyle, subjects: string[]) {
  return {
    badge: `模板定制 · ${style.shortName}`,
    titleLead: `${style.shortName}`,
    titleAccent: '',
    titleTail: '',
    subtitle: `${style.tagline}｜按你的真实作息时段排布，无需 AI 额度`,
    subjects: subjects.slice(0, 8),
    stats: [
      { label: '备考天数', value: `${Math.max(1, diffDays(fromIso(spec.examDate), fromIso(spec.startDate)))} 天` },
      { label: '阶段划分', value: `${spec.stages.length} 段` },
      { label: '考试科目', value: `${subjects.length} 门` },
    ],
  }
}
