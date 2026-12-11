# 目标感知面谈与法考双日期实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **本仓约定：** main 工作树直接改、不建分支；实现子代理不得执行任何 git 写操作（add/commit/push/stash）；任务以「测试通过 + 报告」结束，控制器负责树快照与审查。不要跑付费 LLM 评测，用 stub/固定脚本验收。

**Goal:** 让生成前的 AI 面谈按目标类型提问与估算，并让法考一份计划同时覆盖客观题与主观题两个考试日期。

**Architecture:** 新增 GoalContext 服务端上下文，统一目标类型、阶段原型、内容包估时、容量与已掌握章节；面谈提示按目标分型。双日期采用「examDate=最终考试日 + checkpointExamDate=客观题」的模型：计划到最终考试日，客观题日作为强制阶段边界（checkpoint 当天不排任务），生成后校验边界。

**Tech Stack:** Koa + TypeScript + Prisma + node:test；Android Compose + kotlinx.serialization；Gradle（JDK 17）。

**Spec:** `docs/superpowers/specs/2026-12-11-plan-interview-adjust-goal-aware-design.md`

## Global Constraints

- 服务端：`cd server && npm run typecheck && npm test`；聚焦单文件用 `npx tsx --test <file>`。
- Android：`./gradlew.bat --no-daemon :app:compileDebugKotlin :app:compileDebugUnitTestKotlin`，涉及已测 helper 时跑 `:app:testDebugUnitTest --tests <类>`；JDK 17；Gradle 输出重定向到文件后读取，别接 `tail`。
- 所有新字段可空/有默认，旧计划与旧客户端不受影响；客户端下一版 versionCode ≥19。
- 不提交、不推送、不部署；不跑付费 LLM 评测。
- Plan B（调整保护与路由）依赖本计划 Task 1/2 的数据字段，先执行本计划。

---

### Task 1: PlanItem 章节/节奏结构化字段

**Files:**
- Modify: `server/prisma/schema.prisma`（PlanItem，约 L297-320）
- Modify: `server/src/modules/planning/generator.ts`（GeneratedItem，L70-87）
- Modify: `server/src/modules/planning/planSpec.ts`（compileDay，约 L619-673）
- Modify: `server/src/modules/planning/service.ts`（PublicPlanItem L105-124、serializePlan L360-408、createMany L2905-2921）
- Test: `server/src/modules/planning/planSpec.test.ts`、`server/src/modules/planning/service.test.ts`

**Interfaces:**
- Produces: `GeneratedItem.cadence?: 'weekly' | 'mock' | 'selftest'`；`PublicPlanItem` 增加 `chapterId: string | null; chapterKind: 'learn'|'practice'|'review'|null; mastered: boolean; cadence: 'weekly'|'mock'|'selftest'|null`。
- Consumes: 现有 `SpecTask.cadence`、`compileDay` 的 chapter 透传。

- [ ] **Step 1: 写失败测试（编译透传）**

```ts
// planSpec.test.ts
test('编译: cadence 与章节字段透传到计划项', () => {
  const spec = baseSpec()
  const items = compilePlanSpec(spec).items
  assert.ok(items.some(item => item.cadence === 'weekly'), '没有 cadence 任务')
  assert.ok(items.every(item => item.chapterKind === undefined
    || ['learn', 'practice', 'review'].includes(item.chapterKind)))
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/planSpec.test.ts`
Expected: FAIL（GeneratedItem 无 cadence / 编译后无 cadence）。

- [ ] **Step 3: 实现 Prisma 字段**

```prisma
// model PlanItem 内，chapterId 之后
chapterKind String?  @db.VarChar(8)   // learn/practice/review；旧计划为空
mastered   Boolean  @default(false)   // 已掌握章节的回顾任务
cadence    String?  @db.VarChar(8)    // weekly/mock/selftest；复习节奏任务
```

- [ ] **Step 4: 实现编译透传与序列化**

```ts
// generator.ts GeneratedItem 增加
cadence?: 'weekly' | 'mock' | 'selftest'

// planSpec.ts compileDay 的 picked.push 内，chapter 字段之后
...(task.cadence ? { cadence: task.cadence } : {}),

// service.ts PublicPlanItem 增加
chapterId: string | null
chapterKind: 'learn' | 'practice' | 'review' | null
mastered: boolean
cadence: 'weekly' | 'mock' | 'selftest' | null

// service.ts serializePlan items.map 内，chapter 之后
chapterId: i.chapterId ?? null,
chapterKind: (i.chapterKind ?? null) as 'learn'|'practice'|'review'|null,
mastered: i.mastered === true,
cadence: (i.cadence ?? null) as 'weekly'|'mock'|'selftest'|null,

// service.ts tx.planItem.createMany data 内
chapterKind: item.chapterKind ?? null,
mastered: item.mastered === true,
cadence: item.cadence ?? null,
```

- [ ] **Step 5: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/planSpec.test.ts src/modules/planning/service.test.ts`
Expected: PASS。

- [ ] **Step 6: 报告**

写 `报告`：改了哪些文件、测试输出、未做 git 操作。控制器做树快照。

---

### Task 2: 双考试日期数据模型（服务端）

**Files:**
- Modify: `server/prisma/schema.prisma`（UserProfile L229-247、Plan L249-278）
- Modify: `server/src/modules/planning/schemas.ts`（profileInputSchema L159-196）
- Modify: `server/src/modules/planning/service.ts`（PublicProfile L92-103、serializeProfile L336-349、upsertProfile L1324、buildPlan plan.create L2869-2888、serializePlan L360-408、profileSnapshot L312-318）
- Test: `server/src/modules/planning/schemas.test.ts`、`service.test.ts`

**Interfaces:**
- Produces: `ProfileInput.checkpointExamDate?: string; checkpointExamLabel?: string`；`PublicProfile.checkpointExamDate: string | null; checkpointExamLabel: string | null`；`PublicPlan.*` 同名字段；Plan 表同名列。
- 语义：`examDate` 始终是**最终考试日**（主观题），计划末日 = examDate-1；checkpoint 必须 > 今天且 < examDate。

- [ ] **Step 1: 写失败测试（schema 校验）**

```ts
// schemas.test.ts
test('profile: checkpointExamDate 必须早于 examDate 且晚于今天', () => {
  const base = { targetType: '法考', examDate: '2027-10-20', studyWindows: ['晚上'],
    foundation: '一般', weakSubjects: [], examSubjects: ['民法'],
    availability: [1,2,3,4,5,6,7].map(weekday => ({ weekday, windows: [{ start: '19:00', end: '22:00' }] })),
    fixedCommitments: [], availabilityConfirmed: true, commitmentsConfirmed: true }
  assert.equal(profileInputSchema.safeParse({ ...base, checkpointExamDate: '2027-09-20', checkpointExamLabel: '客观题' }).success, true)
  assert.equal(profileInputSchema.safeParse({ ...base, checkpointExamDate: '2027-10-25' }).success, false)
  assert.equal(profileInputSchema.safeParse({ ...base, checkpointExamDate: '2020-01-01' }).success, false)
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/schemas.test.ts`
Expected: FAIL（schema 忽略未知字段/无校验）。

- [ ] **Step 3: Prisma 与 schema**

```prisma
// UserProfile 在 examDate 后
checkpointExamDate  DateTime?
checkpointExamLabel String? @db.VarChar(16)

// Plan 在 examDate 后
checkpointExamDate  DateTime?
checkpointExamLabel String? @db.VarChar(16)
```

```ts
// schemas.ts profileInputSchema 对象内
checkpointExamDate: examDateStringSchema.optional(),
checkpointExamLabel: z.string().trim().max(16).optional(),
```

并在 schema 链上追加：

```ts
.superRefine((value, ctx) => {
  if (!value.checkpointExamDate) return
  if (value.checkpointExamDate >= value.examDate) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['checkpointExamDate'], message: '客观题日期必须早于主观题日期' })
  }
})
```

- [ ] **Step 4: 服务端读写与序列化**

```ts
// upsertProfile data 内
checkpointExamDate: parsed.checkpointExamDate ? dayStart(new Date(`${parsed.checkpointExamDate}T00:00:00.000Z`)) : null,
checkpointExamLabel: parsed.checkpointExamLabel?.trim() || null,

// serializeProfile / PublicProfile
checkpointExamDate: row.checkpointExamDate ? dateOnly(row.checkpointExamDate) : null,
checkpointExamLabel: row.checkpointExamLabel ?? null,

// profileSnapshot 内加入两个字段（变化即 stale）
// buildPlan tx.plan.create 内
checkpointExamDate: profileRow.checkpointExamDate ?? null,
checkpointExamLabel: profileRow.checkpointExamLabel ?? null,

// serializePlan 返回体加入
checkpointExamDate: row.checkpointExamDate ? dateOnly(row.checkpointExamDate) : null,
checkpointExamLabel: row.checkpointExamLabel ?? null,
```

- [ ] **Step 5: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/schemas.test.ts src/modules/planning/service.test.ts`
Expected: PASS；旧 profile 读写不崩。

- [ ] **Step 6: 报告**

---

### Task 3: GoalContext 共享上下文

**Files:**
- Create: `server/src/modules/planning/goalContext.ts`
- Test: `server/src/modules/planning/goalContext.test.ts`

**Interfaces:**
- Produces:

```ts
export type GoalContext = {
  targetType: string
  profile: GoalProfile | null
  archetypes: StageArchetype[]
  subjectBriefs: Array<{
    name: string
    pack: { name: string; totalEstHours: number; chapterCount: number } | null
    masteredChapters: string[]
    progress: string
    scope: string
    remainingMinutes: number
    estimated: boolean
  }>
  capacity: { weeklyMinutes: number; totalMinutes: number }
  exam: { finalDate: string; checkpointDate: string | null; checkpointLabel: string | null }
  budget: { targetMinutes: number; perSubject: Array<{ name: string; budgetMinutes: number }> } | null
}

export function buildGoalContext(input: {
  targetType: string
  brief: PlanBrief
  examDate: Date
  checkpoint?: { date: string; label?: string | null } | null
  today?: Date
}): GoalContext
```

- [ ] **Step 1: 写失败测试**

```ts
test('GoalContext: 法考带 checkpoint、pack 估时与容量', () => {
  const brief = normalizeBrief({
    examSubjects: [{ name: '民法', remainingMinutes: 3000 }, { name: '刑法', remainingMinutes: 2500 }],
    availability: [1,2,3,4,5].map(weekday => ({ weekday, windows: [{ start: '19:00', end: '22:00' }] }))
      .concat([6,7].map(weekday => ({ weekday, windows: [{ start: '08:00', end: '12:00' }] }))),
    availabilityConfirmed: true,
  })
  const ctx = buildGoalContext({ targetType: '法考', brief, examDate: new Date('2027-06-09T00:00:00.000Z'),
    checkpoint: { date: '2027-05-10', label: '客观题' }, today: new Date('2026-12-11T00:00:00.000Z') })
  assert.equal(ctx.profile?.id, 'fakao')
  assert.equal(ctx.archetypes.length >= 3, true)
  assert.equal(ctx.subjectBriefs.find(item => item.name === '民法')?.pack?.chapterCount, 5)
  assert.ok((ctx.capacity.weeklyMinutes ?? 0) > 0)
  assert.equal(ctx.exam.checkpointLabel, '客观题')
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/goalContext.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现**

```ts
import { resolveGoalProfile, type GoalProfile } from './goalProfiles'
import { stageArchetypesForGoal } from './goalStages'
import { subjectPackFor } from './knowledge'
import { netAvailableMinutes, type PlanBrief } from './document'
import { buildPlanBudget } from './planBudget'
import { dayStart, diffDays } from './schemas'
import type { StageArchetype } from './playbooks'

const iso = (d: Date) => dayStart(d).toISOString().slice(0, 10)

export function buildGoalContext(input: {
  targetType: string
  brief: PlanBrief
  examDate: Date
  checkpoint?: { date: string; label?: string | null } | null
  today?: Date
}): GoalContext {
  const today = dayStart(input.today ?? new Date())
  const exam = dayStart(input.examDate)
  const subjects = input.brief.examSubjects.map(subject => subject.name)
  const profile = resolveGoalProfile(input.targetType, subjects)
  const subjectBriefs = input.brief.examSubjects.map(subject => {
    const pack = subjectPackFor(input.targetType, subject.name)
    return {
      name: subject.name,
      pack: pack ? {
        name: pack.name,
        totalEstHours: pack.chapters.reduce((sum, node) => sum + node.estHours, 0),
        chapterCount: new Set(pack.chapters.map(node => node.chapter)).size,
      } : null,
      masteredChapters: subject.masteredChapters ?? [],
      progress: subject.progress,
      scope: subject.scope,
      remainingMinutes: subject.remainingMinutes,
      estimated: subject.estimated,
    }
  })
  let totalMinutes = 0
  const weekly = new Map<number, number>()
  for (let day = today; day < exam; day = new Date(day.getTime() + 86_400_000)) {
    const capacity = Math.max(0, netAvailableMinutes(input.brief, day))
    totalMinutes += capacity
    const weekday = day.getUTCDay() || 7
    weekly.set(weekday, (weekly.get(weekday) ?? 0) + capacity)
  }
  const weeklyMinutes = [...weekly.values()].reduce((sum, value) => sum + value, 0)
    / Math.max(1, diffDays(exam, today) / 7)
  const budget = buildPlanBudget(input.brief, today, exam)
  return {
    targetType: input.targetType,
    profile,
    archetypes: stageArchetypesForGoal(input.targetType, diffDays(exam, today), subjects),
    subjectBriefs,
    capacity: { weeklyMinutes: Math.round(weeklyMinutes), totalMinutes },
    exam: {
      finalDate: iso(exam),
      checkpointDate: input.checkpoint?.date ?? null,
      checkpointLabel: input.checkpoint?.label ?? null,
    },
    budget: {
      targetMinutes: budget.targetMinutes,
      perSubject: budget.subjects.map(subject => ({ name: subject.name, budgetMinutes: subject.budgetMinutes })),
    },
  }
}
```

- [ ] **Step 4: 运行测试**

Run: `cd server && npx tsx --test src/modules/planning/goalContext.test.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

---

### Task 4: 目标感知面谈

**Files:**
- Modify: `server/src/modules/planning/aiCoach.ts`
- Modify: `server/src/modules/planning/service.ts`（interview 方法 L1691-1738）
- Test: `server/src/modules/planning/aiCoach.test.ts`

**Interfaces:**
- Consumes: `GoalContext`（Task 3）。
- Produces: `runPlanInterview(input)` 接受 `goalContext?: GoalContext`；导出 `buildInterviewSystemPrompt(ctx: GoalContext | null): string` 与 `subjectContextLine(names: string[], targetType: string): string` 供测试。

- [ ] **Step 1: 写失败测试（泛称 bug + 分型提示）**

```ts
test('面谈: 专升本英语不再被当考研泛称；法考提示带双日期与八科', () => {
  assert.equal(subjectContextLine(['英语'], '专升本'), '- 正式考试科目(已确认,不要再问有哪些科):英语')
  assert.ok(subjectContextLine(['英语'], '考研').includes('泛称'))
  const fakaoBrief = normalizeBrief({
    examSubjects: [
      { name: '民法', progress: '一轮', scope: '', remainingMinutes: 3000, milestone: '', milestoneDate: '', milestoneMinutes: 0, estimated: false },
      { name: '刑法', progress: '一轮', scope: '', remainingMinutes: 2500, milestone: '', milestoneDate: '', milestoneMinutes: 0, estimated: false },
    ],
    availability: [{ weekday: 1, windows: [{ start: '19:00', end: '22:00' }] }],
    availabilityConfirmed: true,
  })
  const ctx = buildGoalContext({ targetType: '法考', brief: fakaoBrief,
    examDate: new Date('2027-10-20T00:00:00.000Z'),
    checkpoint: { date: '2027-09-20', label: '客观题' }, today: new Date('2026-12-11T00:00:00.000Z') })
  const prompt = buildInterviewSystemPrompt(ctx)
  assert.ok(prompt.includes('客观题'))
  assert.ok(prompt.includes('主观题'))
  assert.ok(prompt.includes('八科'))
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/aiCoach.test.ts`
Expected: FAIL（未导出/签名不匹配）。

- [ ] **Step 3: 实现**

- `GENERIC_SUBJECT_NAMES` 判断改为 `targetType === '考研'` 才生效；`profileContext(profile, brief, goalContext)` 增加：
  - `- 目标类型:...`、`- 阶段原型:...`、`- 各科内容包估时:民法 约 60h...`、`- 真实容量:每周约 X 分钟,总 Y 分钟`、`- 已掌握章节:...`、`- 考试日期:最终 2027-10-20;客观题 2027-09-20`。
- `buildInterviewSystemPrompt(ctx)` 返回现有 `SYSTEM_PROMPT` + 目标分型段：

```ts
function goalQuestionGuide(ctx: GoalContext | null): string {
  switch (ctx?.profile?.id) {
    case 'kaoyan': return '提问重点:目标院校与专业方向、数英政专当前进度、最薄弱环节；估时参考各科 pack 学时与真实容量。'
    case 'kaogong': return '提问重点:目标省市/岗位、行测五大模块与申论基础、每日可刷题量；按行测+申论估时。'
    case 'fakao': return `提问重点:客观题(${ctx.exam.checkpointDate ?? '未填'})与主观题(${ctx.exam.finalDate})两个阶段、八科精讲/真题轮次、主观题法条定位；估时参考八科 pack 学时。`
    case 'zhuanshengben': return '提问重点:省份/专业、公共课与专业课进度；专升本的「英语/数学」是正式科目,不要按考研追问英语一/数几。'
    case 'jiaozi': return '提问重点:学段与学科、综合素质/教育知识与能力进度、作文与面试准备。'
    case 'cpa': return '提问重点:今年报哪几科、会计/审计/财管基础、每周可投入小时；按科目搭配估时。'
    case 'ielts': return '提问重点:目标分、听/说/读/写当前水平、考试类型(学术类/培训类)；按四模块估时。'
    case 'cet': return '提问重点:四级/六级、听力阅读写作翻译弱项、目标分。'
    default: return '提问重点:目标与截止日期、当前进度、最薄弱环节、可投入时间。'
  }
}
```

- 系统提示首句改为「资深中国备考规划师」；插入分型段、估时公式（`remainingMinutes ≈ totalEstHours×60×(1−进度)`，容量不足时先提示取舍）、法考双日期规则。
- 保留现有每轮一问/JSON/brief 累积规则。
- `runPlanInterview` 使用 `buildInterviewSystemPrompt(input.goalContext ?? null)`。

- [ ] **Step 4: 服务端接线**

```ts
// service.ts interview
const goalContext = buildGoalContext({
  targetType: profileRow?.targetType ?? '考研',
  brief: knownBrief,
  examDate: profileRow ? toDay(profileRow.examDate) : dayStart(new Date()),
  checkpoint: profileRow?.checkpointExamDate
    ? { date: dateOnly(profileRow.checkpointExamDate), label: profileRow.checkpointExamLabel ?? null }
    : null,
})
const result = await ai.interview({ messages, profile, force, brief: knownBrief, goalContext })
```

- [ ] **Step 5: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/aiCoach.test.ts src/modules/planning/service.test.ts`
Expected: PASS。

- [ ] **Step 6: 报告**

---

### Task 5: 双日期生成与 checkpoint 校验

**Files:**
- Modify: `server/src/modules/planning/planSpec.ts`（PlanSpec L102-121、compileDay L619-673、verifyPlanSpec L733-920、fillBudgetDeficits L1140-1246）
- Modify: `server/src/modules/planning/aiGenerator.ts`（ensureStageCoverage L308-329 之后、layoutStages 调用 L535、buildUserPrompt L150-181）
- Modify: `server/src/modules/planning/service.ts`（assertGeneratedPlanValid L1133-1212、buildPlan L2807-2814）
- Test: `server/src/modules/planning/aiGenerator.test.ts`、`planSpec.test.ts`、`service.test.ts`

**Interfaces:**
- Consumes: `ProfileInput.checkpointExamDate`（Task 2）。
- Produces: `PlanSpec.checkpointDate?: string | null; checkpointLabel?: string | null`；`splitStagesAtCheckpoint(stages, checkpoint)`；`CHECKPOINT_RANGE` issue。

- [ ] **Step 1: 写失败测试**

```ts
test('双日期: 客观题日必须是一段结束,且当天不排任务', () => {
  const iso = (d: Date) => d.toISOString().slice(0, 10)
  const checkpoint = '2027-05-10'
  const stages = splitStagesAtCheckpoint([
    { name: '客观冲刺', startDate: new Date('2027-04-01T00:00:00.000Z'), endDate: new Date('2027-05-31T00:00:00.000Z'), sortOrder: 0 },
  ], checkpoint)
  assert.equal(iso(stages[0].endDate), checkpoint)
  assert.equal(iso(stages[1].startDate), '2027-05-11')
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/aiGenerator.test.ts`
Expected: FAIL（无 splitStagesAtCheckpoint）。

- [ ] **Step 3: 实现阶段拆分**

```ts
export function splitStagesAtCheckpoint(stages: GeneratedStage[], checkpoint: string): GeneratedStage[] {
  const out: GeneratedStage[] = []
  for (const stage of stages) {
    const start = stage.startDate.toISOString().slice(0, 10)
    const end = stage.endDate.toISOString().slice(0, 10)
    if (checkpoint < start || checkpoint > end) { out.push(stage); continue }
    if (checkpoint === end) { out.push(stage); continue }
    out.push({ ...stage, endDate: new Date(`${checkpoint}T00:00:00.000Z`) })
    out.push({
      ...stage,
      name: '主观冲刺期',
      strategy: '客观题后只安排主观题案例、法条定位与模拟，不再开新内容',
      startDate: new Date(new Date(`${checkpoint}T00:00:00.000Z`).getTime() + 86_400_000),
    })
  }
  return out.map((stage, index) => ({ ...stage, sortOrder: index }))
}
```

在 `generateAiPlan` 的 `layoutStages(...)` 之后：
```ts
const checkpoint = input.checkpointExamDate ?? null
const ranged = layoutStages(ensureStageCoverage(...), today, exam)
const ranges = checkpoint ? splitStagesAtCheckpoint(ranged, checkpoint) : ranged
```

- [ ] **Step 4: checkpoint 跳过与校验**

- `PlanSpec` 增加 `checkpointDate?: string | null; checkpointLabel?: string | null`；`BuildPlanSpecInput` 增加同名字段；`buildPlanSpec` 写入。
- `compileDay` 开头：`if (spec.checkpointDate === day) return []`。
- `fillBudgetDeficits` 候选日与 `appendTask`/`appendChapterTask` 跳过 `spec.checkpointDate`。
- `SpecIssueCode` 增加 `'CHECKPOINT_RANGE'`；`verifyPlanSpec` 增加：

```ts
if (spec.checkpointDate && !spec.stages.some(stage => stage.endDate === spec.checkpointDate)) {
  issues.push({
    code: 'CHECKPOINT_RANGE', severity: 'error',
    message: `阶段没有在客观题日期 ${spec.checkpointDate} 结束`,
    hint: '把客观题日期作为阶段边界，之后只排主观题冲刺',
  })
}
```
- `assertGeneratedPlanValid(plan, examDate, brief, budget, allowShortfall, checkpoint?)` 增加参数，并在校验阶段后追加：`if (checkpoint && !generated.stages.some(s => dateOnly(s.endDate) === checkpoint)) fail('阶段没有在客观题日期结束:...')`；buildPlan 调用处从 `profileRow.checkpointExamDate` 传入。
- 提示词增加一行：`客观题日期:${checkpoint}(计划必须在此日结束一个阶段;当天不排任务;之后只安排主观题冲刺)`。

- [ ] **Step 5: 服务端测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/aiGenerator.test.ts src/modules/planning/planSpec.test.ts src/modules/planning/service.test.ts`
Expected: PASS；旧单日期计划 `checkpointDate` 为空时行为不变。

- [ ] **Step 6: 报告**

---

### Task 6: Android 双日期建档与展示

**Files:**
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/remote/Api.kt`（ProfileDto L165-181、ProfileReq L190-207、PlanDto L277-295、BriefProfileDto L532-539）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/onboarding/OnboardingViewModel.kt`（UiState L35-75、saveProfileOnly L534-591、backfill L426-497）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/onboarding/OnboardingScreen.kt`（StepTarget L276-302）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanSetupScreen.kt`、`PlanInterviewScreen.kt`、`PlanBriefSheet.kt`、`PlanScreen.kt`、`PlanDraftPreview.kt`
- Test: `YanZhong/app/src/test/java/com/yanzhong/app/ui/plan/PlanDraftTest.kt`、新增 `OnboardingCheckpointDateTest.kt`

**Interfaces:**
- Produces: `ProfileDto/ProfileReq/PlanDto/BriefProfileDto` 增加 `checkpointExamDate: String? = null; checkpointExamLabel: String? = null`；`OnboardingUiState.checkpointExamDate: String`；`validateCheckpointDate(targetType, examDate, checkpoint): String?`（internal，可测）。

- [ ] **Step 1: 写失败测试（DTO 解码 + 校验）**

```kotlin
// OnboardingCheckpointDateTest.kt
@Test fun checkpointOnlyForFakaoAndBeforeFinalExam() {
    assertNull(validateCheckpointDate("法考", "2027-10-20", "2027-09-20"))
    assertNotNull(validateCheckpointDate("法考", "2027-10-20", "2027-10-25"))
    assertNull(validateCheckpointDate("考研", "2027-12-20", ""))
}
```

```kotlin
// PlanDraftTest.kt 增加
@Test fun planDtoDecodesCheckpointFields() {
    val json = """{"id":1,"title":"t","startDate":"2026-12-11","examDate":"2027-10-20",
      "checkpointExamDate":"2027-09-20","checkpointExamLabel":"客观题","stages":[],"items":[]}"""
    val plan = Json { ignoreUnknownKeys = true }.decodeFromString<PlanDto>(json)
    assertEquals("2027-09-20", plan.checkpointExamDate)
}
```

- [ ] **Step 2: 运行确认失败**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:testDebugUnitTest --tests "com.yanzhong.app.ui.plan.PlanDraftTest" --tests "com.yanzhong.app.ui.onboarding.OnboardingCheckpointDateTest"`
Expected: FAIL（字段/函数不存在）。

- [ ] **Step 3: DTO 与状态**

```kotlin
// Api.kt
data class ProfileDto(..., val checkpointExamDate: String? = null, val checkpointExamLabel: String? = null)
data class ProfileReq(..., val checkpointExamDate: String? = null, val checkpointExamLabel: String? = null)
data class PlanDto(..., val checkpointExamDate: String? = null, val checkpointExamLabel: String? = null)
data class BriefProfileDto(..., val checkpointExamDate: String? = null, val checkpointExamLabel: String? = null)
```

`OnboardingUiState` 增加 `checkpointExamDate: String = ""`；`setCheckpointExamDate` 复用 `setExamDate` 的清洗；`saveProfileOnly` 仅在 `targetType == "法考"` 时把非空 checkpoint 写入 `ProfileReq`（label 固定 `"客观题"`）。

纯校验函数（放在 OnboardingViewModel 同文件的 internal 顶层，供单测）：

```kotlin
internal fun validateCheckpointDate(targetType: String, examDate: String, checkpoint: String): String? {
    if (targetType != "法考" || checkpoint.isBlank()) return null
    val exam = runCatching { java.time.LocalDate.parse(examDate) }.getOrNull()
        ?: return "主观题日期格式不正确"
    val cp = runCatching { java.time.LocalDate.parse(checkpoint) }.getOrNull()
        ?: return "客观题日期格式不正确"
    if (!cp.isAfter(java.time.LocalDate.now())) return "客观题日期需要晚于今天"
    if (!cp.isBefore(exam)) return "客观题日期必须早于主观题日期"
    return null
}
```

- [ ] **Step 4: UI**

- `StepTarget`：给 `ExamDateField` 增加 `label: String = "考试日期"` 参数（[OnboardingScreen.kt:458-519](file:///F:/kaoyan-app-prd/YanZhong/app/src/main/java/com/yanzhong/app/ui/onboarding/OnboardingScreen.kt#L458)）；法考时主日期 label 用「主观题日期」，并追加：

```kotlin
if (state.targetType == "法考") {
    ExamDateField(
        value = state.checkpointExamDate,
        onValueChange = vm::setCheckpointExamDate,
        label = "客观题日期（可选）",
    )
}
```

- `PlanSetupScreen`：复用 StepTarget 的字段；保存/回填同步 checkpoint。
- `PlanBriefSheet`：在预算表上方增加只读「考试：主观题 {examDate} / 客观题 {checkpointExamDate}」。
- `PlanInterviewScreen`：顶部副标题显示目标类型与两个日期（来自 `profile`/`briefResp.profile`）。
- `PlanScreen` 概览：`考期` 行改为 `下一场：{checkpoint 未过 ? 客观题 date : 主观题 date}`；保留全程结束日期。
- `PlanDraftPreview` meta：追加 checkpoint。

- [ ] **Step 5: 验证**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin :app:compileDebugUnitTestKotlin :app:testDebugUnitTest --tests "com.yanzhong.app.ui.plan.PlanDraftTest" --tests "com.yanzhong.app.ui.onboarding.OnboardingCheckpointDateTest"`
Expected: PASS。

- [ ] **Step 6: 报告**

---

## 验收（Plan A）

- 服务端：typecheck + 全量测试通过；新增测试覆盖 PlanItem 字段、checkpoint schema、GoalContext、面谈分型、双日期拆分/校验。
- Android：编译 + 单测通过；法考建档可填两个日期；旧档案无 checkpoint 正常。
- 面谈 stub 脚本：考研/考公/法考（双日期）/专升本/其他五类，问题与估时锚点符合目标；专升本「英语」不再被追问。
- 不跑付费 LLM 评测；不提交、不部署。