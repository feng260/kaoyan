import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildPlanBudget, buildPlanOverview, briefHash, canonicalBrief, capacityByWeekday, PLAN_LOAD_FACTOR,
  type PlanBudget,
} from './planBudget'
import { normalizeBrief } from './document'
import type { PlanBrief } from './document'

function subject(over: Partial<PlanBrief['examSubjects'][number]> = {}): PlanBrief['examSubjects'][number] {
  return {
    name: '数学', progress: '一轮', scope: '高数', remainingMinutes: 1000,
    milestone: '强化', milestoneDate: '2026-11-20', milestoneMinutes: 400, estimated: false, ...over,
  }
}

function brief(over: Partial<PlanBrief> = {}): PlanBrief {
  return {
    summary: '', goals: [], constraints: [], focus: [], materials: [], notes: [],
    examSubjects: [subject()],
    availability: [1, 2, 3, 4, 5, 6, 7].map(weekday => ({ weekday, windows: [{ start: '08:00', end: '12:00' }] })),
    fixedCommitments: [], periods: [], availabilityConfirmed: true, commitmentsConfirmed: true,
    ...over,
  }
}

const start = new Date('2026-11-03T00:00:00.000Z')
const exam = new Date('2026-11-13T00:00:00.000Z')

test('预算按 85% 留白并保留剩余任务', () => {
  const budget = buildPlanBudget(brief(), start, exam)
  assert.equal(PLAN_LOAD_FACTOR, 0.85)
  assert.equal(budget.capacityMinutes, 2400)
  // 240×85%=204,按 5 分钟粒度下取整为 200/天
  assert.equal(budget.effectiveCapacityMinutes, 2000)
  assert.equal(budget.targetMinutes, 1000)
  assert.equal(budget.shortfallMinutes, 0)
  assert.equal(budget.subjects[0].budgetMinutes, 1000)
  assert.equal(budget.dayCap.get('2026-11-03'), 200)
})

test('估算科目按剩余容量缩放,确认科目优先', () => {
  const budget = buildPlanBudget(brief({
    examSubjects: [
      subject({ name: '数学', remainingMinutes: 3000, milestoneMinutes: 0, milestoneDate: '', milestone: '' }),
      subject({ name: '专业课', remainingMinutes: 5000, milestoneMinutes: 0, milestoneDate: '', milestone: '', estimated: true }),
    ],
  }), start, new Date('2026-11-23T00:00:00.000Z'))
  // 20 天 × 240 分钟 = 4800,按 5 分钟粒度留白后有效容量 4000:确认科目占 3000,估算科目只剩 1000
  assert.equal(budget.capacityMinutes, 4800)
  assert.equal(budget.confirmedMinutes, 3000)
  assert.equal(budget.estimatedMinutes, 5000)
  assert.equal(budget.estimatedBudgetMinutes, 1000)
  assert.equal(budget.targetMinutes, 4000)
  assert.equal(budget.subjects.find(item => item.name === '专业课')!.budgetMinutes, 1000)
  assert.ok(budget.warnings.some(warning => warning.includes('估算科目')))
})

test('确认任务超容量:默认报缺口,allowShortfall 后按容量缩放', () => {
  const over = brief({ examSubjects: [subject({ remainingMinutes: 5000, milestoneMinutes: 0, milestoneDate: '', milestone: '' })] })
  // 10 天 × 240 分钟 = 2400,按 5 分钟粒度留白后有效容量 2000,确认任务 5000 → 缺口 3000
  const strict = buildPlanBudget(over, start, exam)
  assert.equal(strict.shortfallMinutes, 3000)
  assert.equal(strict.targetMinutes, 5000)
  assert.ok(strict.warnings.some(warning => warning.includes('取舍')))

  const bestEffort = buildPlanBudget(over, start, exam, { allowShortfall: true })
  assert.equal(bestEffort.shortfallMinutes, 3000)
  assert.equal(bestEffort.targetMinutes, 2000)
})

test('blockedDates: 封锁日(客观题当天)不产出容量,有效容量与缺口一起扣减', () => {
  // 10 天 × 240 净空闲:默认有效容量 2000;封锁 1 天后容量少 240、有效容量少 200
  const blocked = buildPlanBudget(brief(), start, exam, { blockedDates: ['2026-11-07'] })
  assert.equal(blocked.capacityMinutes, 2400 - 240)
  assert.equal(blocked.effectiveCapacityMinutes, 2000 - 200)
  assert.equal(blocked.dayCap.get('2026-11-07'), 0)
  assert.equal(blocked.dayCap.get('2026-11-06'), 200)
  assert.equal(blocked.dayCap.size, 10)

  // 紧档期:30 天 × 180 净空闲、确认任务恰好等于「含封锁日」的有效容量 4500。
  // 旧口径 shortfall=0 会放行这份预算,但编译器在封锁日恒排 0 任务,
  // 实际可编译上限只有 29 × 150 = 4350 → 欠 150 分钟、生成必然失败。
  // 扣除封锁日之后 shortfall 必须报 150,把不可编译的预算挡在生成之前。
  const tightBrief = brief({
    examSubjects: [subject({ remainingMinutes: 4500, milestoneMinutes: 0, milestoneDate: '', milestone: '' })],
    availability: [1, 2, 3, 4, 5, 6, 7].map(weekday => ({ weekday, windows: [{ start: '19:00', end: '22:00' }] })),
  })
  const tightStart = new Date('2026-11-03T00:00:00.000Z')
  const tightExam = new Date('2026-12-03T00:00:00.000Z')
  // 不传 blockedDates 时口径完全不变(单日期计划/其他目标类型的旧行为)
  const unblocked = buildPlanBudget(tightBrief, tightStart, tightExam)
  assert.equal(unblocked.effectiveCapacityMinutes, 4500)
  assert.equal(unblocked.shortfallMinutes, 0)
  const tight = buildPlanBudget(tightBrief, tightStart, tightExam, { blockedDates: ['2026-11-20'] })
  assert.equal(tight.dayCap.get('2026-11-20'), 0)
  assert.equal(tight.effectiveCapacityMinutes, 4350)
  assert.equal(tight.shortfallMinutes, 150)
  assert.ok(tight.warnings.some(warning => warning.includes('150')))
})

test('buildPlanOverview: blockedDates 让封锁日的容量与日上限归零,旧调用不受影响', () => {
  const plan = { title: '测试计划', version: 1, startDate: '2026-11-03', examDate: '2026-11-13', status: 'draft' }
  const budget = buildPlanBudget(brief(), start, exam, { blockedDates: ['2026-11-07'] })
  const overview = buildPlanOverview(plan, brief(), [], [], budget, { blockedDates: ['2026-11-07'] })
  const blockedDay = overview.days.find(entry => entry.date === '2026-11-07')!
  assert.equal(blockedDay.capacityMinutes, 0)
  assert.equal(blockedDay.dayCapMinutes, 0)
  assert.equal(overview.days.find(entry => entry.date === '2026-11-06')!.capacityMinutes, 240)
  assert.equal(overview.budget.effectiveCapacityMinutes, 2000 - 200)
  // 不传 blockedDates 时逐日容量保持旧口径(单日期计划/其他目标类型)
  const legacy = buildPlanOverview(plan, brief(), [], [])
  assert.equal(legacy.days.find(entry => entry.date === '2026-11-07')!.capacityMinutes, 240)
  assert.equal(legacy.budget.effectiveCapacityMinutes, 2000)
})

test('buildPlanOverview: 阶段容量与预算同口径(封锁日为 0)', () => {
  const plan = { title: 't', version: 1, startDate: '2026-11-03', examDate: '2026-11-06', status: 'draft' }
  const stages = [{ name: '基础', startDate: '2026-11-03', endDate: '2026-11-05' }]
  const budget = buildPlanBudget(brief(), new Date('2026-11-03T00:00:00.000Z'), new Date('2026-11-06T00:00:00.000Z'), { blockedDates: ['2026-11-04'] })
  const overview = buildPlanOverview(plan, brief(), stages, [], budget, { blockedDates: ['2026-11-04'] })
  const capacityFromDays = overview.days.filter(day => day.date !== '2026-11-04')
    .reduce((sum, day) => sum + day.capacityMinutes, 0)
  assert.equal(capacityFromDays, budget.capacityMinutes)
  assert.equal(overview.stages[0].targetMinutes, budget.targetMinutes)
  assert.equal(overview.days.find(day => day.date === '2026-11-04')!.capacityMinutes, 0)
})

test('buildPlanOverview: 阶段容量跳过封锁日,阶段目标按可学天数摊分', () => {
  const plan = { title: 't', version: 1, startDate: '2026-11-02', examDate: '2026-11-09', status: 'draft' }
  const stages = [
    { name: '基础', startDate: '2026-11-02', endDate: '2026-11-03' }, // 11-03 封锁 → 只剩 1 个可学日
    { name: '强化', startDate: '2026-11-04', endDate: '2026-11-08' }, // 5 个可学日
  ]
  const budget = buildPlanBudget(brief(), new Date('2026-11-02T00:00:00.000Z'), new Date('2026-11-09T00:00:00.000Z'), { blockedDates: ['2026-11-03'] })
  assert.equal(budget.capacityMinutes, 6 * 240)
  const overview = buildPlanOverview(plan, brief(), stages, [], budget, { blockedDates: ['2026-11-03'] })
  // 阶段容量按可学天数算 240 : 1200 = 1 : 5,目标 1000 摊成 166 + 833
  // (旧口径把封锁日算进基础阶段容量 480 : 1200,基础阶段会虚高到 285)
  assert.equal(overview.stages[0].targetMinutes, 166)
  assert.equal(overview.stages[1].targetMinutes, 833)
  const stageTargets = overview.stages.reduce((sum, stage) => sum + stage.targetMinutes, 0)
  assert.ok(stageTargets <= budget.targetMinutes, `阶段目标合计 ${stageTargets} 超过预算 ${budget.targetMinutes}`)
  assert.equal(overview.days.find(day => day.date === '2026-11-03')!.capacityMinutes, 0)
})

test('briefHash 对展示字段不敏感,对排课事实敏感', () => {
  const base = briefHash(brief(), '2026-11-13')
  assert.equal(base, briefHash(brief({ summary: '换了一句画像', goals: ['新目标'], notes: ['备注'] }), '2026-11-13'))
  assert.notEqual(base, briefHash(brief({ examSubjects: [subject({ remainingMinutes: 1200 })] }), '2026-11-13'))
  assert.notEqual(base, briefHash(brief({ examSubjects: [subject({ milestoneDate: '2026-11-21' })] }), '2026-11-13'))
  assert.notEqual(base, briefHash(brief(), '2026-11-14'))
})

test('capacityByWeekday 返回 7 项平均净空闲', () => {
  const capacity = capacityByWeekday(brief(), start, exam)
  assert.equal(capacity.length, 7)
  assert.deepEqual(capacity.map(item => item.weekday), [1, 2, 3, 4, 5, 6, 7])
  assert.ok(capacity.every(item => item.minutes === 240))
})

test('capacityByWeekday: 封锁日不计入每周平均', () => {
  const monday = new Date('2026-11-02T00:00:00.000Z') // 周一
  const wednesday = new Date('2026-11-04T00:00:00.000Z')
  const blockedDate = '2026-11-03' // 周二
  const normal = capacityByWeekday(brief(), monday, new Date('2026-11-09T00:00:00.000Z'))
  const blocked = capacityByWeekday(brief(), monday, wednesday, { blockedDates: [blockedDate] })
  assert.equal(normal.find(day => day.weekday === 2)!.minutes, 240)
  assert.equal(blocked.find(day => day.weekday === 2)!.minutes, 0)
  assert.notEqual(normal.find(day => day.weekday === 2)!.minutes, blocked.find(day => day.weekday === 2)!.minutes)
})

test('capacityByWeekday: 封锁日从分母里剔除,同星期仍有可学日时平均值不被拉低', () => {
  // 9 天窗口里有两个周二(11-03 封锁、11-10 正常)。把封锁日当作 0 参与平均会得到 120,
  // 正确口径是只按剩下的那个周二算,仍应是 240 —— 封锁日既不进分子也不进分母
  const capacity = capacityByWeekday(
    brief(),
    new Date('2026-11-02T00:00:00.000Z'),
    new Date('2026-11-11T00:00:00.000Z'),
    { blockedDates: ['2026-11-03'] },
  )
  assert.equal(capacity.find(day => day.weekday === 2)!.minutes, 240)
  // 其余星期不受影响
  assert.deepEqual(
    capacity.filter(day => day.weekday !== 2).map(day => day.minutes),
    [240, 240, 240, 240, 240, 240],
  )
})

test('buildPlanOverview:逐日负荷、逐科差额与预算警告', () => {
  const plan = { title: '测试计划', version: 1, startDate: '2026-11-03', examDate: '2026-11-13', status: 'draft' }
  const stages = [
    { name: '基础期', startDate: '2026-11-03', endDate: '2026-11-07' },
    { name: '冲刺期', startDate: '2026-11-08', endDate: '2026-11-12' },
  ]
  const items = [
    { subject: '数学', planDate: '2026-11-03', minutes: 120, status: 'pending' },
    { subject: '数学', planDate: '2026-11-04', minutes: 120, status: 'pending' },
    { subject: '英语', planDate: '2026-11-04', minutes: 60, status: 'pending' },
  ]
  const overview = buildPlanOverview(plan, brief(), stages, items)
  assert.equal(overview.days.length, 10)
  assert.equal(overview.days.find(day => day.date === '2026-11-04')!.scheduledMinutes, 180)
  const math = overview.subjects.find(item => item.name === '数学')!
  assert.equal(math.scheduledMinutes, 240)
  assert.equal(math.targetMinutes, 1000)
  assert.equal(math.deltaMinutes, -760)
  assert.ok(overview.warnings.some(warning => warning.code === 'MILESTONE_RISK'))
  assert.equal(overview.stages.length, 2)
  assert.ok(overview.stages.every(stage => stage.targetMinutes >= 0))
})

test('buildPlanOverview:超预算与总排量超限产生警告', () => {
  const plan = { title: '测试计划', version: 1, startDate: '2026-11-03', examDate: '2026-11-13', status: 'draft' }
  const items = [
    { subject: '数学', planDate: '2026-11-03', minutes: 1000, status: 'pending' },
    { subject: '数学', planDate: '2026-11-04', minutes: 1000, status: 'pending' },
  ]
  const budget: PlanBudget = buildPlanBudget(brief({ examSubjects: [subject({ remainingMinutes: 1000, milestoneMinutes: 0, milestoneDate: '', milestone: '' })] }), start, exam)
  const overview = buildPlanOverview(plan, brief({ examSubjects: [subject({ remainingMinutes: 1000, milestoneMinutes: 0, milestoneDate: '', milestone: '' })] }), [], items, budget)
  assert.ok(overview.warnings.some(warning => warning.code === 'SUBJECT_OVER_BUDGET'))
  assert.ok(overview.warnings.some(warning => warning.code === 'TOTAL_OVER_BUDGET'))
  assert.ok(overview.warnings.some(warning => warning.code === 'SHORTFALL') === false)
})

test('canonicalBrief: 旧简报不含任何单双周痕迹(哈希与改动前一致)', () => {
  // 调整单指纹读的是 briefHash → canonicalBrief。老账号的简报里没有 weekParity,
  // 也没有 termWeekOneStart;这两个键一旦出现,线上所有已有计划的调整单会集体失效。
  const brief = normalizeBrief({
    availability: [{ weekday: 1, windows: [{ start: '08:00', end: '12:00' }] }],
    fixedCommitments: [{ weekday: 3, start: '08:00', end: '09:40', label: '人工智能' }],
    availabilityConfirmed: true,
    commitmentsConfirmed: true,
  })
  const canonical = canonicalBrief(brief, '2026-12-19')
  assert.ok(!canonical.includes('termWeekOneStart'), canonical)
  assert.ok(!canonical.includes('weekParity'), canonical)
  // 只断言两个子串缺席抓不住回归:删掉 periods、调换键序都会改掉旧哈希,却仍然「不含这两个键」。
  // 下面这串字节是改动前 canonicalBrief 对同一份简报的真实输出,已用 5b1ada8 版本对拍验证过。
  assert.equal(canonical, '{"examDate":"2026-12-19","subjects":[],"availability":[{"weekday":1,"windows":[{"start":"08:00","end":"12:00"}]}],"fixedCommitments":[{"start":"08:00","end":"09:40","weekday":3,"label":"人工智能"}],"periods":[],"availabilityConfirmed":true,"commitmentsConfirmed":true}')
})

test('canonicalBrief: 填了校历第 1 周才把锚点写进去', () => {
  const brief = normalizeBrief({
    availability: [{ weekday: 1, windows: [{ start: '08:00', end: '12:00' }] }],
    termWeekOneStart: '2026-09-07',
    availabilityConfirmed: true,
    commitmentsConfirmed: true,
  })
  const canonical = canonicalBrief(brief, '2026-12-19')
  assert.ok(canonical.includes('"termWeekOneStart":"2026-09-07"'), canonical)
  // 锚点必须追加在返回对象最末 —— 挪到中间会让其它字段的键位整体移位,旧哈希随之改变
  assert.ok(canonical.endsWith(',"termWeekOneStart":"2026-09-07"}'), canonical)
})

test('canonicalBrief: 同一时段不同单双周的两条占用排序稳定', () => {
  const build = (order: Array<'odd' | 'even'>) => normalizeBrief({
    availability: [{ weekday: 1, windows: [{ start: '08:00', end: '12:00' }] }],
    fixedCommitments: order.map(weekParity => (
      { weekday: 3, start: '08:00', end: '09:40', label: '人工智能', weekParity }
    )),
    termWeekOneStart: '2026-09-07',
    availabilityConfirmed: true,
    commitmentsConfirmed: true,
  })
  const evenFirst = build(['even', 'odd'])
  const oddFirst = build(['odd', 'even'])
  const canonical = canonicalBrief(evenFirst, '2026-12-19')
  // 排序键末尾是 parity:'even' 必须排在 'odd' 前
  assert.ok(canonical.indexOf('"weekParity":"even"') < canonical.indexOf('"weekParity":"odd"'), canonical)
  // 输入顺序相反也必须得到同一份 canonical JSON:两条占用其余四项全同,先后只由 parity 决定。
  // 少了这一条,「排序键没加 parity」也能通过 —— 输入顺序恰好就是期望顺序时看不出问题。
  assert.equal(canonical, canonicalBrief(oddFirst, '2026-12-19'))
  // canonicalBrief 只能排副本:就地排序会改掉调用方的简报,而它在服务层被反复取哈希
  assert.deepEqual(evenFirst.fixedCommitments.map(item => item.weekParity), ['even', 'odd'])
  assert.deepEqual(oddFirst.fixedCommitments.map(item => item.weekParity), ['odd', 'even'])
})

test('canonicalBrief: 无 parity 的占用排在有 parity 的同键占用之前', () => {
  // 旧行为里所有占用都没有 parity,追加排序键不能改变它们之间的相对顺序
  const brief = normalizeBrief({
    availability: [{ weekday: 1, windows: [{ start: '08:00', end: '12:00' }] }],
    fixedCommitments: [
      { weekday: 3, start: '08:00', end: '09:40', label: '人工智能', weekParity: 'odd' },
      { weekday: 3, start: '08:00', end: '09:40', label: '人工智能' },
    ],
    availabilityConfirmed: true,
    commitmentsConfirmed: true,
  })
  const canonical = canonicalBrief(brief, '2026-12-19')
  const list = JSON.parse(canonical).fixedCommitments as Array<{ weekParity?: string }>
  assert.equal(list[0].weekParity, undefined)
  assert.equal(list[1].weekParity, 'odd')
})

test('canonicalBrief: preference 为空不进哈希,非空才变化', () => {
  const base = brief()
  assert.equal(canonicalBrief(base, '2026-12-20'), canonicalBrief(brief(), '2026-12-20'))
  const withPref = brief({ preference: '稳妥优先' })
  assert.notEqual(canonicalBrief(withPref, '2026-12-20'), canonicalBrief(base, '2026-12-20'))
  // 空串与缺省等价:键一旦出现在旧简报里,线上已有计划的调整单指纹会集体失效
  assert.equal(canonicalBrief(brief({ preference: '' }), '2026-12-20'), canonicalBrief(base, '2026-12-20'))
  assert.ok(!canonicalBrief(base, '2026-12-20').includes('preference'))
})

test('briefHash: 空 masteredChapters 不改变哈希,非空才参与且与顺序无关', () => {
  const base = brief()
  const empty = { ...base, examSubjects: [subject({ masteredChapters: [] })] }
  assert.equal(briefHash(base, '2026-11-13'), briefHash(empty, '2026-11-13'))

  const withOne = { ...base, examSubjects: [subject({ masteredChapters: ['math.limit'] })] }
  assert.notEqual(briefHash(base, '2026-11-13'), briefHash(withOne, '2026-11-13'))

  const reordered = { ...base, examSubjects: [subject({ masteredChapters: ['math.diff', 'math.limit'] })] }
  const sorted = { ...base, examSubjects: [subject({ masteredChapters: ['math.limit', 'math.diff'] })] }
  assert.equal(briefHash(reordered, '2026-11-13'), briefHash(sorted, '2026-11-13'))
})
