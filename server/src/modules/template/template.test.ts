import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { freeSlots, netAvailableMinutes } from '../planning/document'
import { createPlanningService } from '../planning/service'
import { profileInputSchema } from '../planning/schemas'
import { addDays } from './dateUtils'
import { resolveStyle, GOAL_STYLES } from './goalStyles'
import { evaluateCompleteness, effectiveAvailability } from './completeness'
import { buildRulePlan, buildTemplateBrief } from './ruleStages'
import { createTemplateService, mergeTemplateInput, toProfileInput } from './service'
import { templateInputSchema, type TemplateInput } from './types'

// ---------------- 通用内存 Prisma Mock ----------------

function matchValue(rowVal: any, cond: any): boolean {
  if (cond === null) return rowVal === null || rowVal === undefined
  if (cond instanceof Date) return new Date(rowVal).getTime() === cond.getTime()
  if (typeof cond === 'object' && !Array.isArray(cond)) {
    for (const [op, v] of Object.entries(cond as Record<string, any>) as Array<[string, any]>) {
      if (op === 'in') {
        if (!Array.isArray(v) || !v.some(x => matchValue(rowVal, x))) return false
      } else if (op === 'equals') {
        if (!matchValue(rowVal, v)) return false
      } else if (op === 'gte') {
        if (!(new Date(rowVal).getTime() >= new Date(v).getTime())) return false
      } else if (op === 'lte') {
        if (!(new Date(rowVal).getTime() <= new Date(v).getTime())) return false
      } else if (op === 'gt') {
        if (!(rowVal > v)) return false
      } else if (op === 'lt') {
        if (!(rowVal < v)) return false
      } else if (op === 'not') {
        if (matchValue(rowVal, v)) return false
      } else {
        if (rowVal?.[op] !== v) return false
      }
    }
    return true
  }
  return rowVal === cond
}

function matchWhere(row: any, where: any): boolean {
  if (!where) return true
  for (const [k, cond] of Object.entries(where)) {
    if (k === 'AND') {
      if (!(cond as any[]).every(c => matchWhere(row, c))) return false
      continue
    }
    if (k === 'OR') {
      if (!(cond as any[]).some(c => matchWhere(row, c))) return false
      continue
    }
    if (!matchValue(row[k], cond)) return false
  }
  return true
}

function applyOrderBy(rows: any[], orderBy: any): any[] {
  if (!orderBy) return rows
  const orders = Array.isArray(orderBy) ? orderBy : [orderBy]
  return [...rows].sort((a, b) => {
    for (const ord of orders) {
      for (const [field, dir] of Object.entries(ord)) {
        const av = a[field] instanceof Date ? a[field].getTime() : a[field]
        const bv = b[field] instanceof Date ? b[field].getTime() : b[field]
        if (av === bv) continue
        const cmp = av > bv ? 1 : -1
        return dir === 'desc' ? -cmp : cmp
      }
    }
    return 0
  })
}

function makeTable(initial: any[] = []) {
  let nextId = 1
  for (const r of initial) if (Number(r.id) >= nextId) nextId = Number(r.id) + 1
  const rows: any[] = initial.map(r => ({ ...r }))
  return {
    rows,
    async findFirst(args: any = {}) {
      const list = applyOrderBy(rows.filter(r => matchWhere(r, args.where)), args.orderBy)
      return list[0] ? { ...list[0] } : null
    },
    async findMany(args: any = {}) {
      let list = rows.filter(r => matchWhere(r, args.where))
      list = applyOrderBy(list, args.orderBy)
      if (args.take !== undefined) list = list.slice(0, args.take)
      return list.map(r => ({ ...r }))
    },
    async findUnique(args: any) {
      const r = rows.find(r => matchWhere(r, args.where))
      return r ? { ...r } : null
    },
    async create(args: any) {
      const data = { ...args.data }
      if (data.id === undefined) data.id = nextId++
      if (!data.createdAt) data.createdAt = new Date()
      data.updatedAt = data.updatedAt ?? new Date()
      rows.push(data)
      return { ...data }
    },
    async createMany(args: any) {
      const list = Array.isArray(args.data) ? args.data : [args.data]
      for (const item of list) {
        const data = { ...item }
        if (data.id === undefined) data.id = nextId++
        if (!data.createdAt) data.createdAt = new Date()
        data.updatedAt = data.updatedAt ?? new Date()
        rows.push(data)
      }
      return { count: list.length }
    },
    async updateMany(args: any) {
      let count = 0
      for (const r of rows) {
        if (matchWhere(r, args.where)) {
          Object.assign(r, args.data, { updatedAt: args.data?.updatedAt ?? new Date() })
          count++
        }
      }
      return { count }
    },
    async update(args: any) {
      const r = rows.find(r => matchWhere(r, args.where))
      if (!r) throw new Error('row not found for update')
      Object.assign(r, args.data)
      return { ...r }
    },
    async upsert(args: any) {
      const r = rows.find(r => matchWhere(r, args.where))
      if (r) {
        Object.assign(r, args.update)
        return { ...r }
      }
      return this.create({ data: { ...args.create, ...args.update } })
    },
    async deleteMany(args: any) {
      let count = 0
      for (let i = rows.length - 1; i >= 0; i--) {
        if (matchWhere(rows[i], args.where)) { rows.splice(i, 1); count++ }
      }
      return { count }
    },
    async aggregate(args: any) {
      const list = rows.filter(r => matchWhere(r, args.where))
      const versions = list.map(r => Number(r.version ?? 0))
      return { _max: { version: versions.length ? Math.max(...versions) : null } }
    },
  }
}

function makeMockDb() {
  const db: any = {
    userProfile: makeTable(),
    plan: makeTable(),
    planStage: makeTable(),
    planItem: makeTable(),
    planAdjustment: makeTable(),
  }
  db.$transaction = async (fn: any) => fn(db)
  return db
}

function forbiddenAi() {
  const boom = async () => { throw new Error('AI 函数被禁止在模板链路中调用') }
  return {
    configured: () => false,
    generate: boom,
    interview: boom,
    compressInterview: boom,
    parseTimetable: boom,
    adjustIntent: boom,
    adjustL2: boom,
    adjustIncremental: boom,
  } as any
}

function futureIso(days: number, base = new Date()): string {
  const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate()))
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

const WEEK_AVAIL = [1, 2, 3, 4, 5, 6, 7].map(w => ({
  weekday: w,
  windows: w <= 5
    ? [{ start: '19:00', end: '22:00' }]
    : [{ start: '09:00', end: '12:00' }, { start: '14:00', end: '17:30' }],
}))

function baseInput(over: Partial<TemplateInput> = {}): TemplateInput {
  return templateInputSchema.parse({
    targetType: '考研',
    examDate: futureIso(300),
    subjects: ['数学二', '英语二'],
    availability: WEEK_AVAIL,
    studyWindows: ['晚上'],
    foundation: '一般',
    weakSubjects: [],
    subjectProgress: { 数学二: 'learning', 英语二: 'firstDone' },
    extras: {},
    ...over,
  })
}

// ---------------- 测试 ----------------

test('隔离静态检查：template 模块不引用 AI 模块、路由不挂 AI 闸门', () => {
  const dir = __dirname
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  for (const f of files) {
    const raw = fs.readFileSync(path.join(dir, f), 'utf8')
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    assert.ok(!/from\s+['"][^'"]*modules\/ai/.test(code), `${f} 禁止 import modules/ai`)
    assert.ok(!/from\s+['"][^'"]*(aiGenerator|aiCoach|aiDocument|aiAccess|aiUsage)/.test(code), `${f} 禁止 import AI 生成/面谈/计量模块`)
    if (f === 'routes.ts') {
      assert.ok(!code.includes('aiAccessGate'), 'routes.ts 禁止引用 aiAccessGate')
      assert.ok(!code.includes('aiUsageMeter'), 'routes.ts 禁止引用 aiUsageMeter')
    }
  }
})

test('完备度闸门：空表单阻断、补2项解锁并提示丰富资料、408跨考编程基础拦截、法考客观日拦截', () => {
  const empty = evaluateCompleteness(templateInputSchema.parse({}), new Date())
  assert.equal(empty.canGenerate, false)
  assert.equal(empty.level, 'blocked')
  assert.ok(empty.score <= 49)
  assert.ok(empty.blockers.some(b => b.kind === 'examDate'))
  assert.ok(empty.blockers.some(b => b.kind === 'subjects'))
  assert.ok(empty.recommendedSubjects.length >= 3, '应给出推荐科目供一键添加')

  // 最小可生成：考试日 + 科目 + 预设学习时段 → 能生成，但提示再补资料
  const minimal = baseInput({ subjectProgress: {} })
  const cMin = evaluateCompleteness(minimal, new Date())
  assert.equal(cMin.canGenerate, true)
  assert.ok(cMin.suggestions.length >= 2, '最小输入应建议再补充科目进度和薄弱科目')
  assert.ok(cMin.headline.includes('补'))

  // 补齐建议项后分数与档位提升
  const rich = baseInput({
    weakSubjects: ['数学二'],
    subjectProgress: { 数学二: 'learning', 英语二: 'reviewing' },
    fixedCommitments: [{ weekday: 3, start: '19:00', end: '20:00', label: '组会' }],
  })
  const cRich = evaluateCompleteness(rich, new Date())
  assert.equal(cRich.canGenerate, true)
  assert.ok(cRich.score > cMin.score)
  assert.equal(cRich.suggestions.length < cMin.suggestions.length, true)

  // 跨考 408 且零基础未填编程基础
  const cross408 = baseInput({
    subjects: ['408', '数学一', '英语一'],
    foundation: '零基础',
    extras: { crossMajor: true },
  })
  const c408 = evaluateCompleteness(cross408, new Date())
  assert.equal(c408.canGenerate, false)
  assert.ok(c408.blockers.some(b => b.kind === 'cBasic'))
  c408.blockers.forEach(b => assert.ok(b.reason.length > 5 && b.placeholder.length > 0))

  // 法考未过客观题但未填客观题日
  const fk = baseInput({ targetType: '法考', examDate: futureIso(200), subjects: ['民法', '刑法'], extras: { objectivePassed: false } })
  const cFk = evaluateCompleteness(fk, new Date())
  assert.equal(cFk.canGenerate, false)
  assert.ok(cFk.blockers.some(b => b.kind === 'checkpointExamDate'))
  assert.ok(evaluateCompleteness({ ...fk, checkpointExamDate: futureIso(140) }, new Date()).canGenerate)

  // 考试日期早于今天 → 阻断
  const past = baseInput({ examDate: futureIso(-1) })
  assert.equal(evaluateCompleteness(past, new Date()).canGenerate, false)
})

test('风格识别与课程库：六套风格存在且默认科目非空，408识别优先', () => {
  assert.ok(GOAL_STYLES.length >= 5)
  for (const s of GOAL_STYLES) {
    assert.ok(s.name && s.tagline && s.summary && s.methodBasis.length >= 3, `${s.id} 方法论说明完整`)
    assert.ok(s.defaultSubjects.length >= 2, `${s.id} 有推荐科目`)
    assert.ok(s.pitfallTips.length >= 3 && s.dailyRules.length >= 3)
  }
  assert.equal(resolveStyle(baseInput({ targetType: '考研', subjects: ['数据结构', '操作系统'] })).id, 'kaoyan-408')
  assert.equal(resolveStyle(baseInput({ targetType: '考研', subjects: ['计算机综合'] })).id, 'kaoyan-408')
  assert.equal(resolveStyle(baseInput({ targetType: '考研', subjects: ['数学二', '英语二'] })).id, 'kaoyan-standard')
  assert.equal(resolveStyle(baseInput({ targetType: '考公' })).id, 'kaogong')
  assert.equal(resolveStyle(baseInput({ targetType: '法考' })).id, 'fakao')
  assert.equal(resolveStyle(baseInput({ targetType: '专升本' })).id, 'zhuanshengben')
})

test('规则排期引擎：六类场景硬校验全过、不超每日容量、落点在真实空闲时段、标题不撞车、计划书8章完整', () => {
  const scenarios: Array<{ name: string; input: TemplateInput }> = [
    {
      name: '考研408四科拆分',
      input: baseInput({
        examDate: futureIso(300),
        subjects: ['数据结构', '计算机组成原理', '操作系统', '计算机网络', '数学二', '英语二', '政治'],
        weakSubjects: ['计算机组成原理'],
        extras: { cBasic: 'ok', crossMajor: false },
      }),
    },
    {
      name: '考研408单科跨考',
      input: baseInput({
        examDate: futureIso(260),
        subjects: ['408', '数学一', '英语一', '政治'],
        foundation: '零基础',
        extras: { cBasic: 'none', crossMajor: true },
      }),
    },
    {
      name: '考研标准（数英政+专业课）',
      input: baseInput({
        examDate: futureIso(280),
        subjects: ['数学二', '英语二', '政治', '专业课'],
        weakSubjects: ['数学二'],
      }),
    },
    {
      name: '考公（行测+申论）',
      input: baseInput({
        targetType: '考公',
        examDate: futureIso(150),
        subjects: ['行测', '申论'],
        weakSubjects: ['申论'],
      }),
    },
    {
      name: '法考双考（客观+主观）',
      input: baseInput({
        targetType: '法考',
        examDate: futureIso(260),
        checkpointExamDate: futureIso(200),
        checkpointExamLabel: '客观题',
        subjects: ['民法', '刑法', '刑诉法', '民诉法', '行政法', '商法', '理论法', '三国法'],
        extras: { objectivePassed: false },
      }),
    },
    {
      name: '专升本短周期（45天）',
      input: baseInput({
        targetType: '专升本',
        examDate: futureIso(45),
        subjects: ['高等数学', '英语', '计算机基础'],
        extras: { province: '河南', mathCategory: '数二' },
      }),
    },
  ]

  for (const sc of scenarios) {
    const comp = evaluateCompleteness(sc.input, new Date())
    assert.equal(comp.canGenerate, true, `${sc.name} 应可生成：${JSON.stringify(comp.blockers)}`)
    const r = buildRulePlan(sc.input, comp, new Date())

    assert.equal(r.verification.ok, true, `${sc.name} verifyPlanSpec 硬错误: ${JSON.stringify(r.verification.issues.filter(i => i.severity === 'error'))}`)
    assert.ok(r.items.length > 40, `${sc.name} 任务数充足`)
    assert.ok(r.stages.length >= 3, `${sc.name} 阶段数 ≥ 3`)

    // 每天不超净空闲、同一天同科目标题不重复、startTime 落在真实 freeSlots 内
    const byDay = new Map<string, typeof r.items>()
    for (const it of r.items) {
      const key = it.planDate.toISOString().slice(0, 10)
      if (!byDay.has(key)) byDay.set(key, [])
      byDay.get(key)!.push(it)
      assert.ok(it.minutes >= 10 && it.minutes <= 90, `单任务时长合法 ${it.minutes}`)
    }
    const brief = buildTemplateBrief(sc.input, r.style, r.spec.startDate, r.spec.examDate)
    for (const [dayIso, list] of byDay) {
      const d = new Date(`${dayIso}T00:00:00.000Z`)
      const cap = netAvailableMinutes(brief, d)
      const total = list.reduce((s, i) => s + i.minutes, 0)
      assert.ok(total <= cap + 1, `${sc.name} ${dayIso} 总分钟 ${total} 超容量 ${cap}`)
      const titles = new Set(list.map(i => `${i.subject}|${i.title}`))
      assert.equal(titles.size, list.length, `${sc.name} ${dayIso} 同日同科标题不重复`)
      const slots = freeSlots(brief, d)
      for (const it of list) {
        const sh = Number((it.startTime ?? '00:00').slice(0, 2)) * 60 + Number((it.startTime ?? '00:00').slice(3))
        const eh = sh + it.minutes
        const fits = slots.some(s => {
          const ss = Number(s.start.slice(0, 2)) * 60 + Number(s.start.slice(3))
          const se = Number(s.end.slice(0, 2)) * 60 + Number(s.end.slice(3))
          return sh >= ss && eh <= se
        })
        assert.ok(fits, `${sc.name} ${dayIso} ${it.title} (${it.startTime} +${it.minutes}) 未落在空闲窗口内`)
      }
    }

    // 计划书 8 章，02/03/04 真实派生章非空，体积小于 TEXT 上限
    const nos = r.document.chapters.map(c => c.no)
    assert.deepEqual(nos, ['01', '02', '03', '04', '05', '06', '07', '08'], `${sc.name} 章节编号完整`)
    for (const ch of r.document.chapters) assert.ok(ch.blocks.length > 0, `${sc.name} 章节 ${ch.no} 非空`)
    const docBytes = Buffer.byteLength(JSON.stringify(r.document), 'utf8')
    assert.ok(docBytes < 62000, `${sc.name} documentJson 字节数 ${docBytes} 在 TEXT 限制内`)

    // toProfileInput（除允许空薄弱科的档案表单限制外）核心字段合法
    for (const item of [sc.input]) {
      const payload = toProfileInput(item)
      const parsed = profileInputSchema.safeParse(payload)
      if (item.weakSubjects.length === 0) {
        assert.equal(parsed.success, false)
        assert.ok((parsed as any).error.issues.every((i: any) => i.path.join('.') === 'weakSubjects'), '仅 weakSubjects.min(1) 是表单限制，其余字段全部合法')
      } else {
        assert.ok(parsed.success, `${sc.name} toProfileInput 合法: ${JSON.stringify((parsed as any).error?.issues)}`)
      }
    }
  }
})

test('风格方法论真正落到排期上：政治延后、408错峰、法考主客观分界与小法后置、周任务滚动不同', () => {
  // 1. 考研政治基础期不排，强化期起出现
  const ky = baseInput({
    examDate: futureIso(300),
    subjects: ['数学二', '英语二', '政治'],
  })
  const rKy = buildRulePlan(ky, evaluateCompleteness(ky, new Date()), new Date())
  const s0End = rKy.stages[0].endDate.toISOString().slice(0, 10)
  const polEarly = rKy.items.filter(i => i.subject === '政治' && i.planDate.toISOString().slice(0, 10) <= s0End)
  const polLater = rKy.items.filter(i => i.subject === '政治' && i.planDate.toISOString().slice(0, 10) > s0End)
  assert.equal(polEarly.length, 0, '政治在第一阶段（基础期）不应提前大量背诵')
  assert.ok(polLater.length > 10, '政治在强化期及以后应有充足任务')

  // 2. 408 拆分：基础前期数据结构显著多于计网（依赖错峰），但四科全程都有排期
  const c408 = baseInput({
    examDate: futureIso(300),
    subjects: ['数据结构', '计算机组成原理', '操作系统', '计算机网络', '数学二'],
    extras: { cBasic: 'ok' },
  })
  const r408 = buildRulePlan(c408, evaluateCompleteness(c408, new Date()), new Date())
  const earlyDays = 35
  const cutoff = addDays(r408.startDate, earlyDays).toISOString().slice(0, 10)
  const countIn = (subj: string, beforeIso: string) => r408.items.filter(i => i.subject === subj && i.planDate.toISOString().slice(0, 10) < beforeIso).length
  const earlyDs = countIn('数据结构', cutoff)
  const earlyCn = countIn('计算机网络', cutoff)
  assert.ok(earlyDs > earlyCn * 2, `基础前 35 天数据结构(${earlyDs})应明显多于计网(${earlyCn})`)
  for (const s of ['数据结构', '计算机组成原理', '操作系统', '计算机网络']) {
    assert.ok(r408.items.some(i => i.subject === s), `${s} 全程有任务`)
  }

  // 3. 相邻完整周任务集合不全等（拒绝【二刷】模板重放）
  const weeks = rKy.spec.stages[0].weeks.filter(w => diffDaysLocal(w.endDate, w.startDate) >= 6)
  if (weeks.length >= 3) {
    const sig = (idx: number) => weeks[idx].tasks.map(t => `${t.subject}:${t.title}`).sort().join('|')
    const distinct = new Set(weeks.map((_, i) => sig(i))).size
    assert.ok(distinct >= Math.ceil(weeks.length * 0.7), `相邻周应因主题游标推进而不同（distinct=${distinct}/${weeks.length}）`)
  }

  // 4. 法考双考：客观最后一天=客观题日、客观题当天 0 任务、小法后置、三国法不考主观
  const fk = baseInput({
    targetType: '法考',
    examDate: futureIso(260),
    checkpointExamDate: futureIso(190),
    checkpointExamLabel: '客观题',
    subjects: ['民法', '刑法', '刑诉法', '理论法', '三国法'],
    extras: { objectivePassed: false },
  })
  const rFk = buildRulePlan(fk, evaluateCompleteness(fk, new Date()), new Date())
  assert.ok(rFk.stages.some(s => s.endDate.toISOString().slice(0, 10) === futureIso(190)), '存在 endDate === 客观题日 的阶段')
  const nextAfterCp = rFk.stages.find(s => s.startDate.toISOString().slice(0, 10) === futureIso(191))
  assert.ok(nextAfterCp, '客观题后第二天直接开启主观阶段')
  assert.equal(rFk.items.filter(i => i.planDate.toISOString().slice(0, 10) === futureIso(190)).length, 0, '客观题考试当天不排任务')

  const subjStart = futureIso(191)
  const sgInSubjective = rFk.items.filter(i => i.subject === '三国法' && i.planDate.toISOString().slice(0, 10) >= subjStart).length
  assert.equal(sgInSubjective, 0, '三国法不考主观题，主观冲刺阶段不再排')

  // 小法在客观前 25% 阶段不出现
  const q1Cut = addDays(rFk.startDate, Math.floor(190 * 0.25)).toISOString().slice(0, 10)
  const lilunEarly = rFk.items.filter(i => i.subject === '理论法' && i.planDate.toISOString().slice(0, 10) < q1Cut).length
  assert.equal(lilunEarly, 0, '理论法属于后置记忆小法，不应在备考最初 25% 出现')
  assert.ok(rFk.items.filter(i => i.subject === '理论法').length > 10, '理论法在后期应集中出现')
})

function diffDaysLocal(a: Date | string, b: Date | string): number {
  const toMs = (v: Date | string) => typeof v === 'string' ? new Date(`${v.slice(0, 10)}T00:00:00.000Z`).getTime() : v.getTime()
  return Math.round((toMs(a) - toMs(b)) / 86400000)
}

test('完整服务端闭环（内存库 + 真实 planningService 非 AI 方法，禁止任何 AI 函数被调）：生成草稿→确认→调整→确认→撤销', async () => {
  const db = makeMockDb()
  const realPlanning = createPlanningService(db, forbiddenAi())
  const service = createTemplateService(db, realPlanning)
  const userGuid = '00000000-0000-4000-8000-0000000000a1'

  // 新用户完全没有档案：初始 context 给出推荐与阻断提示
  const ctx0 = await service.getContext(userGuid)
  assert.equal(ctx0.completeness.canGenerate, false)
  assert.ok(ctx0.completeness.recommendedSubjects.length > 0)

  // 信息不足时 generate 返回 422 + details 为完备度报告
  await assert.rejects(
    service.generate(userGuid, { input: { targetType: '考研' } }),
    (err: any) => {
      assert.equal(err.status, 422)
      assert.equal(err.code, 'TEMPLATE_INPUT_INCOMPLETE')
      assert.equal(err.details?.canGenerate, false)
      return true
    },
  )

  // 补齐最小资料后生成草稿（全程不调 AI）
  const genRes = await service.generate(userGuid, {
    input: {
      targetType: '考研',
      examDate: futureIso(240),
      subjects: ['数据结构', '操作系统', '数学二', '英语二'],
      weakSubjects: ['操作系统'],
      studyWindows: ['晚上', '上午'],
      availability: WEEK_AVAIL,
      extras: { cBasic: 'weak', crossMajor: true },
    },
  })
  assert.ok(genRes.plan)
  assert.equal(genRes.plan!.status, 'draft')
  assert.equal(genRes.plan!.source, 'rule')
  assert.ok(genRes.plan!.document, '草稿自带 8 章计划书')
  assert.ok(genRes.plan!.stages.length >= 3)
  assert.ok(genRes.plan!.items.length > 100)

  // 确认前档案有效，直接确认激活（绕开了 requirePlanningFacts 的 AI 里程碑缺口校验）
  const confirmed = await service.confirm(userGuid, genRes.plan!.id)
  assert.equal(confirmed.plan!.status, 'active')
  assert.equal(confirmed.plan!.source, 'rule')

  // 确认后从 getContext 能拿到 active 计划与已同步档案
  const ctx1 = await service.getContext(userGuid)
  assert.ok(ctx1.activePlan, 'getContext 返回当前模板正式计划')
  assert.ok((ctx1.profile as any)?.targetType === '考研')

  // 模拟旧计划归档：再次生成并确认新草稿，原 active 变 archived
  const gen2 = await service.generate(userGuid, { input: {} })
  assert.equal(gen2.plan!.status, 'draft')
  const confirmed2 = await service.confirm(userGuid, gen2.plan!.id)
  const oldPlanRow = await db.plan.findFirst({ where: { id: genRes.plan!.id } })
  assert.equal(oldPlanRow.status, 'archived')
  assert.equal(confirmed2.plan!.status, 'active')

  // 快照过期拦截：确认后如果修改档案，再确认旧草稿应 409
  const gen3 = await service.generate(userGuid, { input: {} })
  await db.userProfile.updateMany({ where: { userGuid }, data: { foundation: '较好' } })
  await assert.rejects(service.confirm(userGuid, gen3.plan!.id), (err: any) => err.status === 409 && err.code === 'PLAN_PROFILE_CHANGED')

  // 纯规则微调：未来 7 天任务必须存在
  const todayPlus1 = futureIso(1)
  const activeItems = await db.planItem.findMany({ where: { planId: confirmed2.plan!.id } })
  const hasNearItems = activeItems.some((i: any) => i.planDate.toISOString().slice(0, 10) >= todayPlus1 && i.status === 'pending')
  if (hasNearItems) {
    const adjRes = await service.createAdjustment(userGuid, { mode: 'lighter', days: 7, reason: '这周加班太忙，时间减半' })
    assert.ok(adjRes.adjustment)
    assert.equal(adjRes.adjustment.status, 'draft')
    const adjId = adjRes.adjustment.id

    if (adjRes.adjustment.options && adjRes.adjustment.options.length > 1) {
      const alt = adjRes.adjustment.options[1]
      const sel = await service.selectAdjustmentOption(userGuid, adjId, alt.id)
      assert.equal(sel.selectedOption, alt.id)
    }
    const adjConfirmed = await service.confirmAdjustment(userGuid, adjId)
    assert.equal(adjConfirmed.plan!.status, 'active')

    // 撤销恢复原排期
    const undone = await service.undoAdjustment(userGuid, adjId)
    assert.ok(undone.plan)
  }

  // 空表单合并与显式清空语义
  const merged = mergeTemplateInput({ subjects: [] }, null, null)
  assert.deepEqual(merged.subjects, [])
})

test('studyWindows 标签模式无 availability 时也能正常生成', () => {
  const input = templateInputSchema.parse({
    targetType: '考公',
    examDate: futureIso(120),
    subjects: ['行测', '申论'],
    studyWindows: ['早晨', '晚上'],
    availability: [],
  })
  assert.equal(effectiveAvailability(input).length, 7)
  const comp = evaluateCompleteness(input, new Date())
  assert.equal(comp.canGenerate, true)
  const r = buildRulePlan(input, comp, new Date())
  assert.equal(r.verification.ok, true)
  assert.ok(r.items.length > 100)
})
