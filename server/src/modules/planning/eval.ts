import { addDays, dayStart, diffDays } from './schemas'
import { EMPTY_BRIEF, netAvailableMinutes, type PlanBrief } from './document'
import { stageArchetypes, topicsForSubject, actionsForSubject, type PlaybookPhase } from './playbooks'
import { REVIEW_SUBJECT } from './planBudget'
import type { AiWeekVariant, GeneratedItem, GeneratedPlan, GeneratedStage } from './generator'
import { buildPlanSpec, compilePlanSpec, verifyPlanSpec, type PlanSpec } from './planSpec'
import type { SyllabusPlan, SyllabusUnit } from './knowledge/syllabus'

/**
 * 计划质量评测:把 PlanSpec 编译后算一组可比较的指标。
 *
 * 生成链路里已经有确定性校验器(错误会阻断/修复),这里不重复做闸门,
 * 而是给开发与回归用:同样的输入,计划变「薄」、科目失衡、周重复、时段丢失
 * 都应该在指标上立刻看得见,而不是等考生用了几周才发现。
 */

export type PlanMetrics = {
  horizonDays: number
  stageCount: number
  weekCount: number
  items: number
  scheduledDays: number
  totalMinutes: number
  capacityMinutes: number
  /** 排入分钟 / 真实空闲,0–1 */
  utilization: number
  avgMinutesPerScheduledDay: number
  distinctTitles: number
  /** 带开始时刻的任务占比 */
  slotCoverage: number
  /** 各科实际分钟与按配额应排分钟 */
  subjects: Array<{ subject: string; planned: number; expected: number; deviation: number }>
  /** 完全相同的周(按任务集签名)有多少对 */
  repeatedWeeks: number
  issuesByCode: Record<string, number>
  errorCount: number
  warningCount: number
  /** 带可验收口径（题量/页码/时限/正确率/默写）的标题占比，0–1；「任务太泛」的直接指标 */
  titleSpecificity: number
  /** 有内容包科目：落在 syllabus 单元上的分钟 / syllabus 总分钟，0–1；无 syllabus 为 1 */
  chapterCoverage: number
  /** 有包科目里没有解析出章节的任务分钟占比，0–1 */
  chapterDrift: number
  /** 带章节标签的任务占比 */
  chapterTitleRatio: number
  /** 单元拉伸比 P50/P95（已掌握回顾单元不计） */
  unitStretch: { p50: number; p95: number }
  /** 拉伸比 > 2 的单元占比 */
  stretchRate: number
  /** planner 记录的跨阶段溢出单元数 */
  roundOverflowUnits: number
  /** planner 记录的拉伸拆分单元数 */
  stretchSplitUnits: number
  /** 薄弱科目 practice+review 占比 − 非薄弱科目同口径占比；>0 表示倾斜生效 */
  personalityTilt: number
  /** 基础期与冲刺期的科目分钟分布差异（总变差距离，0–1）；验证阶段配比曲线是否生效 */
  phaseTilt: number
  /** 逐科：冲刺期占比 − 基础期占比（0–1）；政治/套卷类应为正，数学等基础科应为负 */
  phaseTiltBySubject: Record<string, number>
  /** 有复习节奏任务（错题回炉/模考/阶段自测）的周占比；没有 GoalProfile 的计划为 0 */
  cadenceCoverage: number
}

function iso(d: Date): string {
  return d.toISOString().slice(0, 10)
}

function capacityBetween(brief: PlanBrief, start: string, exam: string): number {
  let total = 0
  for (let day = start; day < exam; day = iso(addDays(new Date(`${day}T00:00:00.000Z`), 1))) {
    total += netAvailableMinutes(brief, new Date(`${day}T00:00:00.000Z`))
  }
  return total
}

/**
 * 一个标题算「具体」的条件：含可验收的量或口径 ——
 * 题量/篇页条套次（带数字）、限时、正确率、默写、复述。
 * 这是启发式指标，只用来做版本间对比，不用来卡生成。
 */
const SPECIFIC_TITLE = /(\d+\s*(道|题|篇|页|条|个|套|次))|限时|正确率|默写|复述/

export function titleSpecificityOf(items: Array<Pick<GeneratedItem, 'title'>>): number {
  if (items.length === 0) return 1
  const hit = items.filter(item => SPECIFIC_TITLE.test(item.title)).length
  return Math.round((hit / items.length) * 100) / 100
}

export type ChapterMetrics = Pick<PlanMetrics,
  'chapterCoverage' | 'chapterDrift' | 'chapterTitleRatio' | 'unitStretch' | 'stretchRate' | 'personalityTilt'>

type ChapterItem = Pick<GeneratedItem, 'subject' | 'title' | 'minutes' | 'chapterId' | 'chapterTitle' | 'chapterKind'>

function ratio(part: number, total: number): number {
  if (total === 0) return 0
  return Math.round((part / total) * 100) / 100
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/** 章节类指标：只依赖 syllabus 与计划项字段，便于单测与 e2e 复用 */
export function chapterMetricsOf(
  syllabus: SyllabusPlan | null | undefined,
  items: ChapterItem[],
  subjects: Array<{ name: string; weak: boolean }>,
): ChapterMetrics {
  const chapterTitleRatio = ratio(items.filter(item => item.chapterTitle).length, items.length)
  if (!syllabus) {
    return { chapterCoverage: 1, chapterDrift: 0, chapterTitleRatio, unitStretch: { p50: 0, p95: 0 }, stretchRate: 0, personalityTilt: 0 }
  }
  // 只收有内容包的科目：units 为 null 的科目（无包，走旧路径）不能当作「有包」参与漂移与倾斜口径
  const unitsBySubject = new Map<string, SyllabusUnit[]>()
  for (const entry of syllabus.subjects) {
    if (!entry.units) continue
    unitsBySubject.set(entry.subject, entry.units)
  }
  const allUnits = [...unitsBySubject.values()].flat()
  const chaptersOf = (subject: string) => new Set((unitsBySubject.get(subject) ?? []).flatMap(unit => unit.chapterIds))

  let covered = 0
  let drift = 0
  let packedMinutes = 0
  for (const item of items) {
    if (!unitsBySubject.has(item.subject)) continue
    packedMinutes += item.minutes
    if (item.chapterId && chaptersOf(item.subject).has(item.chapterId)) covered += item.minutes
    else drift += item.minutes
  }
  const syllabusMinutes = allUnits.reduce((sum, unit) => sum + unit.minutes, 0)

  // 同一单元被切到多周时先合并，再算拉伸比；已掌握的回顾单元不参与
  const aggregate = new Map<string, { minutes: number; estHours: number }>()
  for (const unit of allUnits) {
    if (unit.mastered) continue
    const key = `${unit.chapterIds.join('|')}|${unit.kind}|${unit.title}`
    const entry = aggregate.get(key) ?? { minutes: 0, estHours: unit.estHours }
    entry.minutes += unit.minutes
    aggregate.set(key, entry)
  }
  const stretches = [...aggregate.values()]
    .map(entry => entry.minutes / (entry.estHours * 60))
    .sort((a, b) => a - b)
  const percentile = (p: number) => stretches.length === 0
    ? 0
    : round2(stretches[Math.min(stretches.length - 1, Math.max(0, Math.ceil(stretches.length * p) - 1))])

  // 薄弱倾斜：只看有包科目，practice + review 的分钟占比
  const weak = new Set(subjects.filter(subject => subject.weak).map(subject => subject.name))
  const shareOf = (group: 'weak' | 'nonWeak'): number | null => {
    let tilted = 0
    let total = 0
    for (const item of items) {
      if (!unitsBySubject.has(item.subject)) continue
      if ((group === 'weak') !== weak.has(item.subject)) continue
      total += item.minutes
      if (item.chapterKind === 'practice' || item.chapterKind === 'review') tilted += item.minutes
    }
    return total === 0 ? null : tilted / total
  }
  const weakShare = shareOf('weak')
  const nonWeakShare = shareOf('nonWeak')

  return {
    chapterCoverage: syllabusMinutes === 0 ? 1 : round2(Math.min(1, covered / syllabusMinutes)),
    chapterDrift: ratio(drift, packedMinutes),
    chapterTitleRatio,
    unitStretch: { p50: percentile(0.5), p95: percentile(0.95) },
    stretchRate: ratio(stretches.filter(value => value > 2).length, stretches.length),
    personalityTilt: weakShare === null || nonWeakShare === null ? 0 : round2(weakShare - nonWeakShare),
  }
}

/** 阶段倾斜：基础期 vs 冲刺期的科目分钟分布（总变差距离 = 0.5×Σ|Δ占比|） */
function phaseMixTilt(spec: PlanSpec, plan: GeneratedPlan): { tilt: number; bySubject: Record<string, number> } {
  const phaseOfStage = new Map(spec.stages.map(stage => [stage.sortOrder, stage.phase]))
  const minutes: Record<PlaybookPhase, Map<string, number>> = {
    foundation: new Map(), strengthen: new Map(), sprint: new Map(),
  }
  for (const item of plan.items) {
    if (item.subject === REVIEW_SUBJECT) continue
    const phase = phaseOfStage.get(item.stageOrder)
    if (!phase) continue
    const map = minutes[phase]
    map.set(item.subject, (map.get(item.subject) ?? 0) + item.minutes)
  }
  const sharesOf = (phase: PlaybookPhase) => {
    const map = minutes[phase]
    const total = [...map.values()].reduce((sum, value) => sum + value, 0)
    const shares = new Map<string, number>()
    for (const [subject, value] of map) shares.set(subject, total > 0 ? value / total : 0)
    return { total, shares }
  }
  const foundation = sharesOf('foundation')
  const sprint = sharesOf('sprint')
  const bySubject: Record<string, number> = {}
  if (foundation.total === 0 || sprint.total === 0) return { tilt: 0, bySubject }
  const subjects = new Set([...foundation.shares.keys(), ...sprint.shares.keys()])
  let distance = 0
  for (const subject of subjects) {
    const diff = (sprint.shares.get(subject) ?? 0) - (foundation.shares.get(subject) ?? 0)
    bySubject[subject] = round2(diff)
    distance += Math.abs(diff)
  }
  return { tilt: round2(distance / 2), bySubject }
}

export function evaluatePlan(spec: PlanSpec, plan: GeneratedPlan): PlanMetrics {
  const verification = verifyPlanSpec(spec, plan)
  const days = new Set(plan.items.map(item => iso(item.planDate)))
  const totalMinutes = plan.items.reduce((sum, item) => sum + item.minutes, 0)
  const capacityMinutes = capacityBetween(spec.brief, spec.startDate, spec.examDate)
  const plannedBySubject = new Map<string, number>()
  const titles = new Set<string>()
  let withSlot = 0
  for (const item of plan.items) {
    plannedBySubject.set(item.subject, (plannedBySubject.get(item.subject) ?? 0) + item.minutes)
    titles.add(`${item.subject}|${item.title}`)
    if (item.startTime) withSlot++
  }
  const expectedBySubject = new Map<string, number>()
  for (const stage of spec.stages) {
    const target = stage.weeks.reduce((sum, week) => sum + week.targetMinutes, 0)
    for (const mix of stage.subjectMix) {
      expectedBySubject.set(mix.subject, (expectedBySubject.get(mix.subject) ?? 0) + target * mix.share)
    }
  }
  const subjects = spec.subjects.map(subject => {
    const planned = plannedBySubject.get(subject.name) ?? 0
    const expected = Math.round(expectedBySubject.get(subject.name) ?? 0)
    return {
      subject: subject.name,
      planned,
      expected,
      deviation: expected === 0 ? 0 : Math.round(((planned - expected) / expected) * 100) / 100,
    }
  })

  let repeatedWeeks = 0
  for (const stage of spec.stages) {
    const seen = new Map<string, number>()
    for (const week of stage.weeks) {
      const signature = week.tasks.map(task => `${task.weekday}|${task.subject}|${task.title}`).sort().join(';')
      if (!signature) continue
      const count = seen.get(signature) ?? 0
      repeatedWeeks += count
      seen.set(signature, count + 1)
    }
  }

  const issuesByCode: Record<string, number> = {}
  for (const issue of verification.issues) {
    issuesByCode[issue.code] = (issuesByCode[issue.code] ?? 0) + 1
  }
  const phaseTilt = phaseMixTilt(spec, plan)
  const allWeeks = spec.stages.flatMap(stage => stage.weeks)
  const cadenceCoverage = allWeeks.length
    ? round2(allWeeks.filter(week => week.tasks.some(task => task.cadence)).length / allWeeks.length)
    : 0

  return {
    horizonDays: diffDays(new Date(`${spec.examDate}T00:00:00.000Z`), new Date(`${spec.startDate}T00:00:00.000Z`)),
    stageCount: spec.stages.length,
    weekCount: spec.stages.reduce((sum, stage) => sum + stage.weeks.length, 0),
    items: plan.items.length,
    scheduledDays: days.size,
    totalMinutes,
    capacityMinutes,
    utilization: capacityMinutes === 0 ? 0 : Math.round((totalMinutes / capacityMinutes) * 100) / 100,
    avgMinutesPerScheduledDay: days.size === 0 ? 0 : Math.round(totalMinutes / days.size),
    distinctTitles: titles.size,
    slotCoverage: plan.items.length === 0 ? 1 : Math.round((withSlot / plan.items.length) * 100) / 100,
    subjects,
    repeatedWeeks,
    issuesByCode,
    errorCount: verification.issues.filter(issue => issue.severity === 'error').length,
    warningCount: verification.issues.filter(issue => issue.severity === 'warn').length,
    titleSpecificity: titleSpecificityOf(plan.items),
    ...chapterMetricsOf(spec.syllabus, plan.items, spec.subjects.map(subject => ({ name: subject.name, weak: subject.weak }))),
    roundOverflowUnits: spec.syllabus?.overflowUnits ?? 0,
    stretchSplitUnits: spec.syllabus?.stretchSplitUnits ?? 0,
    phaseTilt: phaseTilt.tilt,
    phaseTiltBySubject: phaseTilt.bySubject,
    cadenceCoverage,
  }
}

/** 科目配比贴近 playbook 权重:数学 4 / 专业课 3 / 英语 2 / 政治 1(政治基础期还会降权) */
const SAMPLE_POOL: Record<PlaybookPhase, string[]> = {
  foundation: ['数学二', '数学二', '数据结构', '英语二', '数学二', '数据结构', '政治', '数学二', '英语二', '数据结构'],
  strengthen: ['数学二', '数学二', '数据结构', '英语二', '数学二', '数据结构', '政治', '数学二', '英语二', '数据结构'],
  sprint: ['数学二', '数学二', '数据结构', '英语二', '数学二', '数据结构', '政治', '数学二', '英语二', '数据结构'],
}

/** 按当天真实容量生成一整周任务:工作日 2 条、周末 4–5 条,接近真实细化轮的密度 */
function sampleVariant(phase: PlaybookPhase, offset: number): AiWeekVariant {
  const tasks: AiWeekVariant = []
  const fill = phase === 'foundation' ? 0.8 : phase === 'strengthen' ? 0.85 : 0.9
  const pool = SAMPLE_POOL[phase]
  for (let weekday = 1; weekday <= 7; weekday++) {
    const target = Math.round((weekday >= 6 ? 420 : 180) * fill)
    const count = Math.max(1, Math.ceil(target / 80))
    const minutes = Math.max(20, Math.min(90, Math.floor(target / count / 5) * 5))
    for (let index = 0; index < count; index++) {
      const subject = pool[(weekday * 3 + offset + index * 4) % pool.length]
      const topics = topicsForSubject(subject, phase)
      const actions = actionsForSubject(subject, phase)
      const topic = topics[(weekday * 3 + offset + index * 2) % Math.max(1, topics.length)] ?? '本周主线'
      const template = actions[(weekday + index + offset) % Math.max(1, actions.length)] ?? '{topic}'
      tasks.push({
        weekday,
        subject,
        title: template.replace('{topic}', topic),
        minutes,
      })
    }
  }
  return tasks
}

/**
 * 评测用样例:一份 468 天考研计划的输入(在校生,工作日晚上 + 周末整块)。
 * 与真实生成走同一条 buildPlanSpec → compilePlanSpec 链路,只是不需要模型。
 */
export function samplePlanSpec(days = 468): PlanSpec {
  const start = dayStart(new Date())
  const exam = addDays(start, days)
  const subjects = [
    { name: '数学二', progress: '一轮过完', scope: '高数+线代', remaining: 14000 },
    { name: '英语二', progress: '单词二刷', scope: '阅读+作文', remaining: 9000 },
    { name: '政治', progress: '未开始', scope: '马原+史纲+时政', remaining: 6000 },
    { name: '数据结构', progress: '过完一半', scope: '王道全书', remaining: 11000 },
  ]
  const brief: PlanBrief = {
    ...EMPTY_BRIEF,
    summary: '在校生,白天上课,晚上与周末整块复习',
    examSubjects: subjects.map(subject => ({
      name: subject.name,
      progress: subject.progress,
      scope: subject.scope,
      remainingMinutes: subject.remaining,
      milestone: '完成一轮强化',
      milestoneDate: iso(addDays(start, Math.round(days * 0.75))),
      milestoneMinutes: Math.round(subject.remaining * 0.4),
      estimated: false,
    })),
    availability: [1, 2, 3, 4, 5, 6, 7].map(weekday => ({
      weekday,
      windows: weekday >= 6
        ? [{ start: '08:00', end: '12:00' }, { start: '14:00', end: '17:00' }]
        : [{ start: '19:00', end: '22:00' }],
    })),
    fixedCommitments: [],
    availabilityConfirmed: true,
    commitmentsConfirmed: true,
  }
  const archetypes = stageArchetypes('考研', days)
  const stages: GeneratedStage[] = []
  let cursor = start
  for (let index = 0; index < archetypes.length; index++) {
    const remain = diffDays(exam, cursor)
    const span = index === archetypes.length - 1
      ? remain
      : Math.max(1, Math.round(days * archetypes[index].ratio))
    const end = addDays(cursor, Math.max(1, span) - 1)
    const phase: PlaybookPhase = index === 0 ? 'foundation' : index === archetypes.length - 1 ? 'sprint' : 'strengthen'
    stages.push({
      name: archetypes[index].name,
      startDate: cursor,
      endDate: end,
      sortOrder: index,
      strategy: archetypes[index].strategy,
      milestones: archetypes[index].milestones,
      weekVariants: [sampleVariant(phase, index * 2), sampleVariant(phase, index * 2 + 1)],
    })
    cursor = addDays(end, 1)
  }
  return buildPlanSpec({
    title: `考研 ${days} 天全程计划`,
    targetType: '考研',
    startDate: start,
    examDate: exam,
    brief,
    weakSubjects: ['数学二'],
    stages,
  })
}

/** 命令行入口:编译样例计划并输出指标与校验摘要 */
export function runSampleEval(days = 468): PlanMetrics {
  const spec = samplePlanSpec(days)
  return evaluatePlan(spec, compilePlanSpec(spec))
}
