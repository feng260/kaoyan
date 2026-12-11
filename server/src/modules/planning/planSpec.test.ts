import test from 'node:test'
import assert from 'node:assert/strict'
import { addDays, diffDays } from './schemas'
import { EMPTY_BRIEF, netAvailableMinutes, type PlanBrief } from './document'
import { stageArchetypes, topicsForSubject, actionsForSubject, type PlaybookPhase } from './playbooks'
import type { AiWeekVariant, GeneratedStage } from './generator'
import type { SyllabusPlan } from './knowledge/syllabus'
import {
  buildPlanSpec,
  chapterFieldsForPlanDate,
  compilePlanSpec,
  moveMinutesBeforeMilestone,
  repairPlanSpec,
  verifyPlanSpec,
  type PlanSpec,
} from './planSpec'
import { buildPlanBudget } from './planBudget'

const SUBJECTS = ['数学二', '英语二', '政治', '数据结构']

function iso(d: Date): string {
  return d.toISOString().slice(0, 10)
}

function sampleVariant(phase: PlaybookPhase): AiWeekVariant {
  const tasks: AiWeekVariant = []
  for (let weekday = 1; weekday <= 7; weekday++) {
    const subject = SUBJECTS[(weekday - 1) % SUBJECTS.length]
    const topics = topicsForSubject(subject, phase)
    const actions = actionsForSubject(subject, phase)
    const topic = topics[(weekday * 3) % Math.max(1, topics.length)] ?? '本周主线'
    const template = actions[weekday % Math.max(1, actions.length)] ?? '{topic}'
    tasks.push({
      weekday,
      subject,
      title: template.replace('{topic}', topic),
      minutes: weekday >= 6 ? 90 : 60,
    })
  }
  return tasks
}

function sampleBrief(start: Date): PlanBrief {
  const subjects = [
    { name: '数学二', progress: '一轮过完', scope: '高数与线代', progressMinutes: 12000 },
    { name: '英语二', progress: '单词二刷', scope: '阅读+作文', progressMinutes: 8000 },
    { name: '政治', progress: '未开始', scope: '马原+史纲', progressMinutes: 5000 },
    { name: '数据结构', progress: '过完一半', scope: '王道全书', progressMinutes: 9000 },
  ]
  return {
    ...EMPTY_BRIEF,
    summary: '在校生,白天有课,晚上与周末整块复习',
    examSubjects: subjects.map(item => ({
      name: item.name,
      progress: item.progress,
      scope: item.scope,
      remainingMinutes: item.progressMinutes,
      milestone: '完成一轮强化',
      milestoneDate: iso(addDays(start, 80)),
      milestoneMinutes: item.progressMinutes,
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
}

function stagesFor(start: Date, exam: Date, variantFor: (phase: PlaybookPhase, index: number) => AiWeekVariant[]): GeneratedStage[] {
  const totalDays = diffDays(exam, start)
  const archetypes = stageArchetypes('考研', totalDays)
  const stages: GeneratedStage[] = []
  let cursor = start
  for (let index = 0; index < archetypes.length; index++) {
    const remain = diffDays(exam, cursor)
    const days = index === archetypes.length - 1
      ? remain
      : Math.max(1, Math.round(totalDays * archetypes[index].ratio))
    const end = addDays(cursor, Math.max(1, days) - 1)
    const phase: PlaybookPhase = index === 0 ? 'foundation' : index === archetypes.length - 1 ? 'sprint' : 'strengthen'
    stages.push({
      name: archetypes[index].name,
      startDate: cursor,
      endDate: end,
      sortOrder: index,
      strategy: archetypes[index].strategy,
      milestones: archetypes[index].milestones,
      weekVariants: variantFor(phase, index),
    })
    cursor = addDays(end, 1)
  }
  return stages
}

function baseSpec(over: { days?: number; variantFor?: (phase: PlaybookPhase, index: number) => AiWeekVariant[] } = {}): PlanSpec {
  const start = new Date(Date.UTC(2026, 0, 1))
  const exam = addDays(start, over.days ?? 120)
  const variantFor = over.variantFor ?? ((phase: PlaybookPhase) => [sampleVariant(phase)])
  return buildPlanSpec({
    title: '2027 考研全程计划',
    targetType: '考研',
    startDate: start,
    examDate: exam,
    brief: sampleBrief(start),
    weakSubjects: ['数学二'],
    stages: stagesFor(start, exam, variantFor),
  })
}

test('planSpec: 同一份 spec 编译结果完全一致,且每条任务都有时段', () => {
  const spec = baseSpec()
  const first = compilePlanSpec(spec)
  const second = compilePlanSpec(spec)
  assert.deepEqual(first.items, second.items)
  assert.ok(first.items.length > 100, `items=${first.items.length}`)

  for (const item of first.items) {
    assert.match(item.startTime ?? '', /^\d{2}:\d{2}$/, `缺少开始时刻:${item.title}`)
    assert.ok(['morning', 'afternoon', 'evening'].includes(item.slot ?? ''), `时段非法:${item.slot}`)
  }
})

test('planSpec: 每天排入的分钟数不超过当天真实空闲', () => {
  const spec = baseSpec()
  const plan = compilePlanSpec(spec)
  const byDay = new Map<string, number>()
  for (const item of plan.items) {
    const day = iso(item.planDate)
    byDay.set(day, (byDay.get(day) ?? 0) + item.minutes)
  }
  for (const [day, minutes] of byDay) {
    const capacity = netAvailableMinutes(spec.brief, new Date(`${day}T00:00:00.000Z`))
    assert.ok(minutes <= capacity + 1, `${day} 排了 ${minutes},容量只有 ${capacity}`)
  }
})

/** 每天上午/下午/晚上各一个窗口:用来验证编译器有没有把任务摊到全天 */
function multiWindowSpec(tasks: AiWeekVariant): PlanSpec {
  const start = new Date(Date.UTC(2026, 0, 5)) // 周一
  const exam = addDays(start, 21)
  const brief = sampleBrief(start)
  brief.availability = [1, 2, 3, 4, 5, 6, 7].map(weekday => ({
    weekday,
    windows: [
      { start: '08:30', end: '11:30' },
      { start: '14:00', end: '17:00' },
      { start: '19:00', end: '21:30' },
    ],
  }))
  return buildPlanSpec({
    title: '多窗口测试计划',
    targetType: '考研',
    startDate: start,
    examDate: exam,
    brief,
    weakSubjects: [],
    stages: stagesFor(start, exam, () => [tasks]),
  })
}

function firstDayItems(spec: PlanSpec) {
  const day = spec.stages[0].startDate
  return compilePlanSpec(spec).items.filter(item => iso(item.planDate) === day)
}

test('planSpec: 多空闲窗口时任务分摊到上午/下午/晚上,不再全部堆在第一个窗口', () => {
  const items = firstDayItems(multiWindowSpec([
    { weekday: 1, subject: '数学二', title: '高数极限专项', minutes: 60 },
    { weekday: 1, subject: '英语二', title: '阅读精读一篇', minutes: 45 },
    { weekday: 1, subject: '政治', title: '马原选择题 30 题', minutes: 45 },
  ]))

  assert.equal(items.length, 3)
  assert.deepEqual(items.map(item => item.slot), ['morning', 'afternoon', 'evening'])
  assert.deepEqual(items.map(item => item.startTime), ['08:30', '14:00', '19:00'])
})

test('planSpec: 任务数多于窗口数时按容量比例摊销,每个窗口都有安排', () => {
  const items = firstDayItems(multiWindowSpec(
    ['高数极限专项', '线代矩阵专项', '阅读精读一篇', '翻译长难句', '马原选择题 30 题', '史纲时间线梳理']
      .map((title, index) => ({
        weekday: 1,
        subject: SUBJECTS[index % SUBJECTS.length],
        title,
        minutes: 45,
      }))
  ))

  assert.equal(items.length, 6)
  const perSlot = new Map<string, number>()
  for (const item of items) perSlot.set(item.slot!, (perSlot.get(item.slot!) ?? 0) + 1)
  assert.deepEqual([...perSlot.entries()].sort(), [['afternoon', 2], ['evening', 2], ['morning', 2]])
  for (const item of items) {
    const [hour, minute] = item.startTime!.split(':').map(Number)
    assert.ok(hour * 60 + minute + item.minutes <= 21 * 60 + 30, `${item.startTime} + ${item.minutes} 超出窗口`)
  }
})

test('planSpec: 单周变体铺满长阶段时不原样重放,第二周起换轮次与知识点', () => {
  const spec = baseSpec({ days: 150 })
  const stage = spec.stages[0]
  assert.ok(stage.weeks.length >= 4, `weeks=${stage.weeks.length}`)
  const first = stage.weeks[0].tasks.map(task => task.title)
  const second = stage.weeks[1].tasks.map(task => task.title)
  assert.notDeepEqual(first, second)
  assert.ok(second.some(title => title.startsWith('【二刷】')), second.join('|'))
  const verification = verifyPlanSpec(spec, compilePlanSpec(spec))
  assert.equal(verification.issues.filter(issue => issue.code === 'WEEK_PATTERN').length, 0)
})

test('planSpec: 校验器抓出未确认科目/重复任务/里程碑缺口', () => {
  const spec = JSON.parse(JSON.stringify(baseSpec())) as PlanSpec
  const week = spec.stages[0].weeks[0]
  week.tasks[0] = { ...week.tasks[0], subject: '物理' }
  week.tasks.push({ ...week.tasks[1] })
  const milestoneSubject = spec.subjects.find(subject => subject.name === '政治')!
  milestoneSubject.milestoneMinutes = 9_999_999

  const plan = compilePlanSpec(spec)
  const verification = verifyPlanSpec(spec, plan)
  const codes = new Set(verification.issues.map(issue => issue.code))
  assert.ok(codes.has('UNKNOWN_SUBJECT'), [...codes].join(','))
  assert.ok(codes.has('DUPLICATE_TITLE'), [...codes].join(','))
  assert.ok(codes.has('MILESTONE_GAP'), [...codes].join(','))
  assert.equal(verification.ok, false)
})

test('planSpec: 校验器抓出超长任务与单日溢出(手工构造的脏计划)', () => {
  const spec = baseSpec()
  const plan = compilePlanSpec(spec)
  const item = plan.items[0]
  const day = iso(item.planDate)
  const capacity = netAvailableMinutes(spec.brief, new Date(`${day}T00:00:00.000Z`))
  plan.items.push({ ...item, title: `${item.title}·超长`, minutes: capacity + 120 })
  const verification = verifyPlanSpec(spec, plan)
  const codes = new Set(verification.issues.map(issue => issue.code))
  assert.ok(codes.has('TASK_TOO_LONG'), [...codes].join(','))
  assert.ok(codes.has('DAILY_OVERFLOW'), [...codes].join(','))
})

test('planSpec: 缺科目能被校验发现,定向修复后该阶段补齐', () => {
  const spec = JSON.parse(JSON.stringify(baseSpec())) as PlanSpec
  const stage = spec.stages[0]
  for (const week of stage.weeks) {
    week.tasks = week.tasks.filter(task => task.subject !== '政治')
  }
  const before = verifyPlanSpec(spec, compilePlanSpec(spec))
  assert.ok(before.issues.some(issue => issue.code === 'MISSING_SUBJECT'
    && issue.stageIndex === 0 && issue.subject === '政治'), before.issues.map(issue => issue.code).join(','))

  const repaired = repairPlanSpec(spec, before)
  assert.ok(repaired.actions.length > 0)
  const after = verifyPlanSpec(repaired.spec, compilePlanSpec(repaired.spec))
  assert.equal(after.issues.filter(issue => issue.code === 'MISSING_SUBJECT'
    && issue.stageIndex === 0 && issue.subject === '政治').length, 0)
})

test('planSpec: 假期区间覆盖平日作息,计划只排在假期整天里的空档', () => {
  const start = new Date(Date.UTC(2026, 6, 1))
  const exam = addDays(start, 30)
  const brief = sampleBrief(start)
  brief.availability = [1, 2, 3, 4, 5, 6, 7].map(weekday => ({
    weekday,
    windows: [{ start: '19:00', end: '20:00' }],
  }))
  brief.periods = [{
    start: iso(start),
    end: iso(addDays(exam, -1)),
    kind: 'summer',
    note: '暑假全天在家',
    availability: [1, 2, 3, 4, 5, 6, 7].map(weekday => ({
      weekday,
      windows: [{ start: '08:00', end: '18:00' }],
    })),
    fixedCommitments: [],
  }]
  const spec = buildPlanSpec({
    title: '暑假冲刺',
    targetType: '考研',
    startDate: start,
    examDate: exam,
    brief,
    weakSubjects: [],
    stages: stagesFor(start, exam, phase => [sampleVariant(phase)]),
  })
  assert.equal(netAvailableMinutes(brief, addDays(start, 3)), 600)
  const plan = compilePlanSpec(spec)
  assert.ok(plan.items.length > 0)
  for (const item of plan.items) {
    assert.ok(item.startTime! >= '08:00' && item.startTime! < '18:00', `${item.startTime} ${item.title}`)
  }
})

function budgetBrief(start: Date, remaining: number[]): PlanBrief {
  const brief = sampleBrief(start)
  brief.examSubjects = brief.examSubjects.map((subject, index) => ({
    ...subject,
    remainingMinutes: remaining[index] ?? 0,
    milestoneMinutes: 0,
    milestoneDate: '',
    milestone: '',
  }))
  return brief
}

test('预算版:编译总量落在 105% 上限内,逐科不超上限', () => {
  const start = new Date(Date.UTC(2026, 0, 1))
  const exam = addDays(start, 30)
  const brief = budgetBrief(start, [400, 300, 200, 300])
  const budget = buildPlanBudget(brief, start, exam)
  const spec = buildPlanSpec({
    title: '预算版计划',
    targetType: '考研',
    startDate: start,
    examDate: exam,
    brief,
    weakSubjects: ['数学二'],
    stages: stagesFor(start, exam, phase => [sampleVariant(phase)]),
    budget,
  })
  assert.ok(spec.budget)
  assert.equal(Object.keys(spec.dayCaps).length, 30)
  const plan = compilePlanSpec(spec)
  const total = plan.items.reduce((sum, item) => sum + item.minutes, 0)
  assert.ok(total <= Math.floor(budget.targetMinutes * 1.05), `总排量 ${total} 超过上限`)
  for (const subject of budget.subjects) {
    const scheduled = plan.items.filter(item => item.subject === subject.name).reduce((sum, item) => sum + item.minutes, 0)
    assert.ok(scheduled <= subject.upperMinutes, `${subject.name} ${scheduled} > ${subject.upperMinutes}`)
  }
  const codes = verifyPlanSpec(spec, plan).issues.map(issue => issue.code)
  assert.equal(codes.includes('SUBJECT_OVER_BUDGET'), false)
  assert.equal(codes.includes('TOTAL_OVER_BUDGET'), false)
  assert.equal(codes.includes('DAILY_OVER_BUDGET'), false)
})

test('预算版:某科被细化轮漏排时,定向修复会把缺口补到预算目标', () => {
  const start = new Date(Date.UTC(2026, 0, 1))
  const exam = addDays(start, 30)
  const brief = budgetBrief(start, [400, 300, 200, 300])
  const budget = buildPlanBudget(brief, start, exam)
  // 变体里完全没有政治:模拟细化轮只盯着语数外,漏掉确认过的科目
  const politicsFree = (phase: PlaybookPhase): AiWeekVariant[] => {
    const base = sampleVariant(phase)
    return [base.filter(task => task.subject !== '政治')]
  }
  const spec = buildPlanSpec({
    title: '漏排政治的预算版',
    targetType: '考研',
    startDate: start,
    examDate: exam,
    brief,
    weakSubjects: [],
    stages: stagesFor(start, exam, politicsFree),
    budget,
  })
  const plan = compilePlanSpec(spec)
  const verification = verifyPlanSpec(spec, plan)
  assert.ok(verification.issues.some(issue => issue.code === 'SUBJECT_UNDER_BUDGET' && issue.subject === '政治'))

  const repaired = repairPlanSpec(spec, verification)
  assert.ok(repaired.actions.some(action => action.includes('政治')), repaired.actions.join('；'))
  const nextPlan = compilePlanSpec(repaired.spec)
  const politics = nextPlan.items
    .filter(item => item.subject === '政治')
    .reduce((sum, item) => sum + item.minutes, 0)
  const target = budget.subjects.find(subject => subject.name === '政治')!.budgetMinutes
  assert.ok(politics + 15 >= target, `政治只补到 ${politics}/${target} 分钟`)
  const codes = verifyPlanSpec(repaired.spec, nextPlan).issues
    .filter(issue => issue.severity === 'error')
    .map(issue => issue.code)
  assert.equal(codes.includes('SUBJECT_UNDER_BUDGET'), false)
  assert.equal(codes.includes('SUBJECT_OVER_BUDGET'), false)
  assert.equal(codes.includes('TOTAL_OVER_BUDGET'), false)
  assert.equal(codes.includes('DAILY_OVER_BUDGET'), false)
})

test('verifyPlanSpec:预算超发、总排量超限与单日超预算各自报错', () => {
  const spec = baseSpec()
  spec.dayCaps = { [spec.stages[0].startDate]: 100 }
  spec.budget = {
    ...(spec.budget ?? {
      capacityMinutes: 0, effectiveCapacityMinutes: 0, confirmedMinutes: 0, estimatedMinutes: 0,
      estimatedBudgetMinutes: 0, targetMinutes: 0, shortfallMinutes: 0, deficits: [], subjects: [], warnings: [],
    }),
    targetMinutes: 100,
  }
  spec.subjects[0].upperMinutes = 100
  const item = {
    stageOrder: 0,
    subject: spec.subjects[0].name,
    title: '超发任务',
    planDate: new Date(`${spec.stages[0].startDate}T00:00:00.000Z`),
    minutes: 2000,
    priority: 0,
    sortOrder: 0,
  }
  const codes = verifyPlanSpec(spec, { stages: [], items: [item] }).issues.map(issue => issue.code)
  assert.ok(codes.includes('SUBJECT_OVER_BUDGET'))
  assert.ok(codes.includes('TOTAL_OVER_BUDGET'))
  assert.ok(codes.includes('DAILY_OVER_BUDGET'))
})

function syllabusForFirstWeek(spec: PlanSpec, minutes: number): SyllabusPlan {
  const week = spec.stages[0].weeks[0]
  return {
    subjects: [{
      subject: '数学二',
      units: [{
        chapterIds: ['math.limit'], chapterTitles: ['极限与连续'], title: '极限与连续',
        kind: 'learn', estHours: 16, mastered: false,
        weekStart: week.startDate, weekEnd: week.endDate, minutes,
      }],
    }],
    overflowUnits: 0, stretchSplitUnits: 0, mergedUnits: 0,
  }
}

test('syllabus: 无周变体时兜底合成为单元任务，编译后带章节字段', () => {
  const start = new Date(Date.UTC(2026, 0, 1))
  const exam = addDays(start, 120)
  const brief = sampleBrief(start)
  // 先用空变体拿到真实周起点，再按同一周起点造 syllabus 重新构建（周切分是确定性的）
  const draft = buildPlanSpec({ title: 't', targetType: '考研', startDate: start, examDate: exam, brief, weakSubjects: [], stages: stagesFor(start, exam, () => []) })
  const syllabus = syllabusForFirstWeek(draft, 5000)
  const spec = buildPlanSpec({
    title: 't', targetType: '考研', startDate: start, examDate: exam, brief, weakSubjects: [],
    stages: stagesFor(start, exam, () => []), syllabus,
  })
  assert.equal(spec.syllabus, syllabus)
  const mathTasks = spec.stages[0].weeks[0].tasks.filter(task => task.subject === '数学二' && !task.cadence)
  assert.ok(mathTasks.length > 0)
  assert.ok(mathTasks.every(task => task.chapterId === 'math.limit'))
  assert.ok(mathTasks.every(task => task.title.includes('极限与连续')))
  const items = compilePlanSpec(spec).items
  assert.ok(items.some(item => item.chapterId === 'math.limit' && item.chapterTitle === '极限与连续'))
})

test('syllabus: 周变体里的章节字段原样透传到任务与计划项', () => {
  const start = new Date(Date.UTC(2026, 0, 1))
  const exam = addDays(start, 120)
  const variant: AiWeekVariant = [{
    weekday: 1, subject: '数学二', title: '极限:教材精读 + 课后题 10 道', minutes: 60,
    chapterId: 'math.limit', chapterTitle: '极限与连续', chapterKind: 'learn', mastered: false,
  }]
  const spec = buildPlanSpec({
    title: 't', targetType: '考研', startDate: start, examDate: exam,
    brief: sampleBrief(start), weakSubjects: [],
    stages: stagesFor(start, exam, () => [variant]),
  })
  const item = compilePlanSpec(spec).items.find(candidate => candidate.title.includes('教材精读'))
  assert.ok(item)
  assert.equal(item.chapterId, 'math.limit')
  assert.equal(item.chapterKind, 'learn')
})

test('syllabus: 一周没有引用任何单元时报告 CHAPTER_MISSING，修复后补齐', () => {
  const start = new Date(Date.UTC(2026, 0, 1))
  const exam = addDays(start, 120)
  const brief = sampleBrief(start)
  const draft = buildPlanSpec({ title: 't', targetType: '考研', startDate: start, examDate: exam, brief, weakSubjects: [], stages: stagesFor(start, exam, () => []) })
  const syllabus = syllabusForFirstWeek(draft, 5000)
  const spec = buildPlanSpec({
    title: 't', targetType: '考研', startDate: start, examDate: exam, brief, weakSubjects: [],
    stages: stagesFor(start, exam, () => []), syllabus,
  })
  // 模拟细化轮漏排：抹掉第一周所有章节引用
  for (const task of spec.stages[0].weeks[0].tasks) delete task.chapterId
  const verification = verifyPlanSpec(spec, compilePlanSpec(spec))
  assert.ok(verification.issues.some(issue => issue.code === 'CHAPTER_MISSING' && issue.subject === '数学二'))
  const repaired = repairPlanSpec(spec, verification)
  assert.ok(repaired.actions.some(action => action.includes('极限与连续')))
  assert.ok(repaired.spec.stages[0].weeks[0].tasks.some(task => task.chapterId === 'math.limit'))
})

test('阶段配比: 考研政治冲刺占比高于基础期，数学相反，阶段内占比归一', () => {
  const spec = baseSpec()
  const share = (stageIndex: number, subject: string) =>
    spec.stages[stageIndex].subjectMix.find(item => item.subject === subject)!.share
  const foundation = spec.stages.findIndex(stage => stage.phase === 'foundation')
  const sprint = spec.stages.findIndex(stage => stage.phase === 'sprint')
  assert.ok(foundation >= 0 && sprint >= 0)
  assert.ok(share(sprint, '政治') > share(foundation, '政治'), `${share(sprint, '政治')} vs ${share(foundation, '政治')}`)
  assert.ok(share(sprint, '数学二') < share(foundation, '数学二'), `${share(sprint, '数学二')} vs ${share(foundation, '数学二')}`)
  for (const stage of spec.stages) {
    const total = stage.subjectMix.reduce((sum, item) => sum + item.share, 0)
    assert.ok(Math.abs(total - 1) < 1e-9, `占比合计 ${total}`)
  }
})

test('里程碑前移: 总量不变，把截止日后的分钟挪到截止日之前', () => {
  const spec = baseSpec()
  const subject = spec.subjects[0]
  const deadline = spec.stages[0].weeks[2].endDate
  // 强制一个很大的里程碑目标，确保走「前移」而不是「有预算余量补量」
  subject.milestoneBudgetMinutes = 100_000
  const before = compilePlanSpec(spec).items
    .filter(item => item.subject === subject.name && item.planDate.toISOString().slice(0, 10) <= deadline)
    .reduce((sum, item) => sum + item.minutes, 0)
  const totalBefore = compilePlanSpec(spec).items
    .filter(item => item.subject === subject.name)
    .reduce((sum, item) => sum + item.minutes, 0)
  const moved = moveMinutesBeforeMilestone(spec, subject.name, deadline)
  assert.ok(moved > 0, `moved=${moved}`)
  const plan = compilePlanSpec(spec)
  const beforeAfter = plan.items
    .filter(item => item.subject === subject.name && item.planDate.toISOString().slice(0, 10) <= deadline)
    .reduce((sum, item) => sum + item.minutes, 0)
  const totalAfter = plan.items.filter(item => item.subject === subject.name).reduce((sum, item) => sum + item.minutes, 0)
  assert.ok(beforeAfter > before, `${beforeAfter} vs ${before}`)
  assert.ok(Math.abs(totalAfter - totalBefore) <= 5, `${totalAfter} vs ${totalBefore}`)
})

test('复习节奏: 有 GoalProfile 的计划每周有错题回炉，阶段末有闭卷自测', () => {
  const spec = baseSpec()
  const weeks = spec.stages.flatMap(stage => stage.weeks)
  const weekly = weeks.filter(week => week.tasks.some(task => task.cadence === 'weekly'))
  assert.ok(weekly.length >= Math.ceil(weeks.length * 0.8), `weekly ${weekly.length}/${weeks.length}`)
  assert.ok(weeks.some(week => week.tasks.some(task => task.cadence === 'selftest')))
  assert.ok(weeks.some(week => week.tasks.some(task => task.cadence === 'mock')))
})

test('编译: cadence 与章节字段透传到计划项', () => {
  const spec = baseSpec()
  const items = compilePlanSpec(spec).items
  assert.ok(items.some(item => item.cadence === 'weekly'), '没有 cadence 任务')
  assert.ok(items.every(item => item.chapterKind === undefined
    || ['learn', 'practice', 'review'].includes(item.chapterKind)))
})

test('预算版: 周目标按预算摊回各周，总和等于 targetMinutes', () => {
  const start = new Date(Date.UTC(2026, 0, 1))
  const exam = addDays(start, 30)
  const brief = budgetBrief(start, [400, 300, 200, 300])
  const budget = buildPlanBudget(brief, start, exam)
  const spec = buildPlanSpec({
    title: '预算口径',
    targetType: '考研',
    startDate: start,
    examDate: exam,
    brief,
    weakSubjects: ['数学二'],
    stages: stagesFor(start, exam, phase => [sampleVariant(phase)]),
    budget,
  })
  const targets = spec.stages.flatMap(stage => stage.weeks.map(week => week.targetMinutes))
  assert.equal(targets.reduce((sum, value) => sum + value, 0), budget.targetMinutes)
  assert.ok(targets.every(value => value >= 0))
})

test('chapterFieldsForPlanDate: 按目标日所在周取章节,周外/无单元/旧计划返回空对象', () => {
  const start = new Date(Date.UTC(2026, 0, 1))
  const exam = addDays(start, 120)
  const brief = sampleBrief(start)
  const draft = buildPlanSpec({ title: 't', targetType: '考研', startDate: start, examDate: exam, brief, weakSubjects: [], stages: stagesFor(start, exam, () => []) })
  const syllabus = syllabusForFirstWeek(draft, 5000)
  const spec = buildPlanSpec({
    title: 't', targetType: '考研', startDate: start, examDate: exam, brief, weakSubjects: [],
    stages: stagesFor(start, exam, () => []), syllabus,
  })
  const week = spec.stages[0].weeks[0]
  // 周内任意一天都回填到该周的单元;标题取单元本身(新建任务没有标题可匹配)
  assert.deepEqual(chapterFieldsForPlanDate(spec, '数学二', week.startDate), {
    chapterId: 'math.limit', chapterTitle: '极限与连续', chapterKind: 'learn', mastered: false,
  })
  assert.equal(chapterFieldsForPlanDate(spec, '数学二', week.endDate).chapterId, 'math.limit')
  // 该周没有该科单元、没有 syllabus 的旧计划、以及周之外的日期都返回空对象
  assert.deepEqual(chapterFieldsForPlanDate(spec, '英语二', week.startDate), {})
  assert.deepEqual(chapterFieldsForPlanDate(spec, '数学二', addDays(exam, 1).toISOString().slice(0, 10)), {})
  const plain = buildPlanSpec({ title: 't', targetType: '考研', startDate: start, examDate: exam, brief, weakSubjects: [], stages: stagesFor(start, exam, () => []) })
  assert.deepEqual(chapterFieldsForPlanDate(plain, '数学二', week.startDate), {})
})

test('syllabus: 多章节组合单元的补排任务用短标签，不拼接整串章节名', () => {
  const start = new Date(Date.UTC(2026, 0, 1))
  const exam = addDays(start, 120)
  const brief = sampleBrief(start)
  const draft = buildPlanSpec({ title: 't', targetType: '考研', startDate: start, examDate: exam, brief, weakSubjects: [], stages: stagesFor(start, exam, () => []) })
  const week = draft.stages[0].weeks[0]
  const syllabus: SyllabusPlan = {
    subjects: [{
      subject: '政治',
      units: [{
        chapterIds: ['politics.mayuan1', 'politics.mao1', 'politics.history'],
        chapterTitles: ['马原:唯物论与辩证法', '毛中特:新民主主义革命', '史纲:近代史主线'],
        title: '马原:唯物论与辩证法 + 毛中特:新民主主义革命 + 史纲:近代史主线',
        kind: 'practice', estHours: 28, mastered: false,
        weekStart: week.startDate, weekEnd: week.endDate, minutes: 300,
      }],
    }],
    overflowUnits: 0, stretchSplitUnits: 0, mergedUnits: 0,
  }
  const spec = buildPlanSpec({
    title: 't', targetType: '考研', startDate: start, examDate: exam, brief, weakSubjects: [],
    stages: stagesFor(start, exam, () => []), syllabus,
  })
  // 模拟细化轮没排这个组合单元
  for (const task of spec.stages[0].weeks[0].tasks) {
    if (task.subject === '政治') delete task.chapterId
  }
  const verification = verifyPlanSpec(spec, compilePlanSpec(spec))
  assert.ok(verification.issues.some(issue => issue.code === 'CHAPTER_MISSING' && issue.subject === '政治'))
  const repaired = repairPlanSpec(spec, verification)
  const added = repaired.spec.stages[0].weeks[0].tasks.find(task =>
    task.subject === '政治' && task.chapterId === 'politics.mayuan1')
  assert.ok(added, '没有补出组合单元任务')
  assert.ok(!added.title.includes(' + '), added.title)
  assert.ok(added.title.includes('等3章'), added.title)
})

// ---------- 双日期(法考 checkpoint) ----------

/** 双日期 spec:第一段在客观题日结束(boundary=aligned)或提前一天结束(boundary=inside) */
function dualDateSpec(checkpoint: string, boundary: 'aligned' | 'inside' = 'aligned'): PlanSpec {
  const start = new Date(Date.UTC(2026, 0, 1))
  const exam = addDays(start, 120)
  const checkpointDay = new Date(`${checkpoint}T00:00:00.000Z`)
  const firstEnd = boundary === 'aligned' ? checkpointDay : addDays(checkpointDay, -1)
  const stages: GeneratedStage[] = [
    {
      name: '客观冲刺期', startDate: start, endDate: firstEnd, sortOrder: 0,
      strategy: '客观题冲刺', milestones: [], weekVariants: [sampleVariant('strengthen')],
    },
    {
      name: '主观冲刺期', startDate: addDays(firstEnd, 1), endDate: addDays(exam, -1), sortOrder: 1,
      strategy: '主观题案例与法条定位', milestones: [], weekVariants: [sampleVariant('sprint')],
    },
  ]
  return buildPlanSpec({
    title: '法考双日期计划', targetType: '法考', startDate: start, examDate: exam,
    brief: sampleBrief(start), weakSubjects: ['数学二'], stages,
    checkpointDate: checkpoint, checkpointLabel: '客观题',
  })
}

test('双日期: 客观题当天不排任务,且阶段必须在客观题日结束', () => {
  const checkpoint = '2026-03-10'
  const spec = dualDateSpec(checkpoint)
  assert.equal(spec.checkpointDate, checkpoint)
  assert.equal(spec.checkpointLabel, '客观题')

  const plan = compilePlanSpec(spec)
  assert.equal(plan.items.filter(item => iso(item.planDate) === checkpoint).length, 0, '客观题当天排了任务')
  // 前一天/次日仍有任务:跳过的是单日,不是整段
  assert.ok(plan.items.some(item => iso(item.planDate) === '2026-03-09'), '客观题前一天没有任务')
  assert.ok(plan.items.some(item => iso(item.planDate) === '2026-03-11'), '客观题次日没有任务')

  const verification = verifyPlanSpec(spec, plan)
  assert.equal(verification.issues.filter(issue => issue.code === 'CHECKPOINT_RANGE').length, 0,
    verification.issues.map(issue => issue.code).join(','))
})

test('双日期: 阶段没有在客观题日结束时报 CHECKPOINT_RANGE', () => {
  const spec = dualDateSpec('2026-03-10', 'inside')
  const plan = compilePlanSpec(spec)
  const verification = verifyPlanSpec(spec, plan)
  const issue = verification.issues.find(item => item.code === 'CHECKPOINT_RANGE')
  assert.ok(issue, verification.issues.map(item => item.code).join(','))
  assert.equal(issue!.severity, 'error')
  assert.ok(issue!.message.includes('客观题'), issue!.message)
  assert.equal(verification.ok, false)
  // 校验报错不妨碍编译器保证客观题当天没有任务
  assert.equal(plan.items.filter(item => iso(item.planDate) === '2026-03-10').length, 0)
})

test('双日期: 单日期计划没有 checkpoint 字段,编译与校验保持旧行为', () => {
  const spec = baseSpec()
  assert.equal(spec.checkpointDate ?? null, null)
  assert.equal(spec.checkpointLabel ?? null, null)
  const plan = compilePlanSpec(spec)
  assert.equal(verifyPlanSpec(spec, plan).issues.some(issue => issue.code === 'CHECKPOINT_RANGE'), false)
  assert.ok(plan.items.some(item => iso(item.planDate) === spec.startDate), '计划首日应有任务')
})

test('双日期: 预算补足与定向修复都不会把任务补到客观题当天', () => {
  const start = new Date(Date.UTC(2026, 0, 1))
  const exam = addDays(start, 30)
  const checkpoint = iso(addDays(start, 10))
  const checkpointDay = new Date(`${checkpoint}T00:00:00.000Z`)
  const brief = budgetBrief(start, [400, 300, 200, 300])
  const budget = buildPlanBudget(brief, start, exam)
  // 变体里完全没有政治:触发 fillBudgetDeficits 的补足路径,看它会不会把任务塞到客观题那天
  const politicsFree = (phase: PlaybookPhase): AiWeekVariant[] =>
    [sampleVariant(phase).filter(task => task.subject !== '政治')]
  const spec = buildPlanSpec({
    title: '双日期预算版', targetType: '法考', startDate: start, examDate: exam, brief, weakSubjects: [],
    stages: [
      { name: '客观冲刺期', startDate: start, endDate: checkpointDay, sortOrder: 0, weekVariants: politicsFree('strengthen') },
      { name: '主观冲刺期', startDate: addDays(checkpointDay, 1), endDate: addDays(exam, -1), sortOrder: 1, weekVariants: politicsFree('sprint') },
    ],
    budget, checkpointDate: checkpoint, checkpointLabel: '客观题',
  })
  const verification = verifyPlanSpec(spec, compilePlanSpec(spec))
  assert.ok(verification.issues.some(issue => issue.code === 'SUBJECT_UNDER_BUDGET' && issue.subject === '政治'))

  const repaired = repairPlanSpec(spec, verification)
  const repairedPlan = compilePlanSpec(repaired.spec)
  assert.equal(repairedPlan.items.some(item => iso(item.planDate) === checkpoint), false, '客观题当天被补了任务')
  const politics = repairedPlan.items
    .filter(item => item.subject === '政治')
    .reduce((sum, item) => sum + item.minutes, 0)
  const target = budget.subjects.find(subject => subject.name === '政治')!.budgetMinutes
  assert.ok(politics + 15 >= target, `政治只补到 ${politics}/${target} 分钟`)
})
