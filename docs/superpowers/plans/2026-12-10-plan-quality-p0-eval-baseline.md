# 计划质量 P0：端到端评测基座 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建立一条用真实 LLM 跑的端到端评测链路（6 个 golden fixture + 指标快照），让 P1/P2 之后每一次 prompt、算法、编排改动都能和同一份基线对比。

**Architecture:** 不改任何生成逻辑。新增 `scripts/eval-profiles/` 数据与 `scripts/eval-plan-e2e.ts` 脚本：fixture 只存相对天数（同一天跑两次结构一致），脚本按今天的日期物化成 `ProfileInput + PlanBrief + PlanBudget`，直接调用现有 `generateAiPlan()`（不落库、不走 job、不经过 HTTP），再用 `evaluatePlan()` 算指标落 JSON。评测指标新增 `titleSpecificity`（「任务太泛」唯一的直接自动指标）。

**Tech Stack:** Node 24、TypeScript 5.7、tsx、node:test、zod（fixture 运行时自校验）、现有 `chatComplete`（真实 LLM，环境变量配置）。

**Spec:** `docs/superpowers/specs/2026-12-10-plan-quality-knowledge-base-design.md`（§9 端到端评测基座、§13 P0）

## Global Constraints

- 仓库约定：只在 main 上改；**不建分支、不 commit、不 push**；提交与发布由用户单独批准。本计划每个任务以「测试 + typecheck 通过」收尾。
- P0 不改生成行为：`aiGenerator.ts`、`refineStage.ts`、`planSpec.ts`、`service.ts` 一行不动。
- 服务端测试：`cd server && node --import tsx --test "<文件>"`；全量 `npm test`；类型检查 `npm run typecheck`。
- e2e 脚本不进 CI；运行需要真实 LLM 环境变量（`LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`）。**绝不把 key 写进仓库、计划文件或对话。**
- Windows + Git Bash；命令用 POSIX 路径。
- `scripts/` 不在 `tsconfig` 的 src 范围内，fixture 与脚本靠运行时 zod 校验兜底；不要为此改 tsconfig。

## File Structure

- 新增 `server/scripts/eval-profiles/types.ts` — fixture 的 zod schema、`EvalFixture` 类型、`materializeFixture()`（相对天数 → 具体日期）。
- 新增 `server/scripts/eval-profiles/kaoyan.ts`、`kaogong.ts`、`index.ts` — 6 份 golden profile。
- 新增 `server/scripts/eval-plan-e2e.ts` — 真实 LLM 端到端评测 runner（`--list` / `--runs` / `--fixtures` / `--out`）。
- 修改 `server/src/modules/planning/eval.ts` — 新增 `titleSpecificityOf()` 与 `PlanMetrics.titleSpecificity`。
- 修改 `server/src/modules/planning/eval.test.ts` — 新指标单测。
- 修改 `server/package.json` — 增加 `eval:plan:e2e`。
- 生成 `docs/superpowers/evals/2026-12-10-baseline.json` — 基线快照（Task 4 手动执行，产物随用户审批后入库）。

---

### Task 1: eval.ts 新增 titleSpecificity 指标

**Files:**
- Modify: `server/src/modules/planning/eval.ts`
- Test: `server/src/modules/planning/eval.test.ts`

**Interfaces:**
- Consumes: `GeneratedItem`（`./generator`）
- Produces: `titleSpecificityOf(items: Array<Pick<GeneratedItem, 'title'>>): number`（0–1，两位小数）；`PlanMetrics` 新增字段 `titleSpecificity: number`

- [ ] **Step 1: 写失败测试**

在 `server/src/modules/planning/eval.test.ts` 末尾追加（保持现有 import 顺序风格）：

```ts
import { titleSpecificityOf, evaluatePlan } from './eval'
import { compilePlanSpec } from './planSpec'
import { samplePlanSpec } from './eval'

test('titleSpecificity: 数出带可验收口径的标题占比', () => {
  const items = [
    { title: '极限:教材精读 + 课后基础题 10 道' },
    { title: '真题套卷限时 180 分钟' },
    { title: '认真复习' },
    { title: '夯实基础' },
  ]
  assert.equal(titleSpecificityOf(items), 0.5)
  assert.equal(titleSpecificityOf([]), 1)
  // 整份样例计划也要能算出来，且落在 0..1
  const spec = samplePlanSpec(180)
  const metrics = evaluatePlan(spec, compilePlanSpec(spec))
  assert.ok(metrics.titleSpecificity >= 0 && metrics.titleSpecificity <= 1)
})
```

（若文件顶部已 import 过 `assert`，只需补 `import { titleSpecificityOf, evaluatePlan } from './eval'` 等缺失部分，避免重复 import。）

- [ ] **Step 2: 跑测试确认失败**

Run: `cd server && node --import tsx --test "src/modules/planning/eval.test.ts"`
Expected: FAIL，`titleSpecificityOf` 未导出 / `metrics.titleSpecificity` 为 undefined

- [ ] **Step 3: 最小实现**

在 `server/src/modules/planning/eval.ts` 的 `PlanMetrics` 类型末尾（`warningCount` 之后）加：

```ts
  /** 带可验收口径（题量/页码/时限/正确率/默写）的标题占比，0–1；「任务太泛」的直接指标 */
  titleSpecificity: number
```

在 `evaluatePlan` 的返回对象里 `warningCount` 之后加：

```ts
    titleSpecificity: titleSpecificityOf(plan.items),
```

在 `evaluatePlan` 上方加纯函数：

```ts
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
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd server && node --import tsx --test "src/modules/planning/eval.test.ts"`
Expected: PASS（3 个测试全绿）

- [ ] **Step 5: 全量回归**

Run: `cd server && npm run typecheck && npm test`
Expected: 全绿。`scripts/eval-plan.ts` 输出的旧指标字段不受影响（只新增字段）。

---

### Task 2: fixtures 类型与 6 份 golden profile

> 执行修订（2026-12-10，SDD 评审裁定）：fixture 的 `studyWindows` 一律使用产品枚举合法值（`['晚上','上午','下午']`，精确时段由 `availability` 承载）；`materializeFixture().profile` 补齐 `ProfileInput` 必需字段（`examSubjects`/`availability`/`fixedCommitments`/`availabilityConfirmed`/`commitmentsConfirmed`）。下文代码片段中旧的描述串与 5 字段 profile 以本条修订为准。

**Files:**
- Create: `server/scripts/eval-profiles/types.ts`
- Create: `server/scripts/eval-profiles/kaoyan.ts`
- Create: `server/scripts/eval-profiles/kaogong.ts`
- Create: `server/scripts/eval-profiles/index.ts`

**Interfaces:**
- Consumes: `zod`；类型 `PlanBrief`、`ProfileInput` 的字段形状（见 `server/src/modules/planning/document.ts:118` 与 `schemas.ts:159`，脚本侧不 import 类型，用结构化对象即可）
- Produces:
  - `fixtureSchema`、`EvalFixture`（zod infer）
  - `materializeFixture(fixture: EvalFixture, today: Date): { profile, brief, examDate: Date }`
  - `allFixtures: EvalFixture[]`（`./index`）
  - fixture 约定的科目名必须与现有 playbook 别名兼容（`数学一`/`英语一`/`政治`/`408`/`行测`/`申论`）

- [ ] **Step 1: 写 types.ts**

```ts
// server/scripts/eval-profiles/types.ts
/**
 * golden fixture:只存相对结构(距考试天数),不存绝对日期 ——
 * 同一份 fixture 今天跑、下个月跑,阶段比例与指标都可比。
 */
import { z } from 'zod'

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const windowSchema = z.object({ start: clock, end: clock })
const daySchema = z.object({ weekday: z.number().int().min(1).max(7), windows: z.array(windowSchema).min(1) })
const commitmentSchema = z.object({
  weekday: z.number().int().min(1).max(7),
  start: clock,
  end: clock,
  label: z.string().min(1).max(16),
  weekParity: z.enum(['odd', 'even']).optional(),
})

export const fixtureSchema = z.object({
  name: z.string().min(1).max(40),
  /** 距考试的天数(生成器从「今天」起排到考前一天) */
  horizonDays: z.number().int().min(30).max(600),
  targetType: z.enum(['考研', '专升本', '考公', '法考', '其他']),
  foundation: z.enum(['零基础', '一般', '较好']),
  weakSubjects: z.array(z.string()).default([]),
  studyWindows: z.array(z.string()).default([]),
  subjects: z.array(z.object({
    name: z.string().min(1).max(16),
    progress: z.string().default(''),
    scope: z.string().default(''),
    remainingMinutes: z.number().int().min(60),
    milestone: z.string().default('完成一轮'),
    /** 里程碑截止日 = 考试日往前推这么多天 */
    milestoneBeforeDays: z.number().int().min(1),
    milestoneRatio: z.number().min(0.1).max(0.9).default(0.5),
    estimated: z.boolean().default(false),
  })).min(1),
  availability: z.array(daySchema).min(1),
  fixedCommitments: z.array(commitmentSchema).default([]),
})

export type EvalFixture = z.infer<typeof fixtureSchema>

export type MaterializedFixture = {
  profile: {
    targetType: EvalFixture['targetType']
    examDate: Date
    studyWindows: string[]
    foundation: EvalFixture['foundation']
    weakSubjects: string[]
  }
  brief: {
    summary: string
    goals: string[]
    constraints: string[]
    focus: string[]
    materials: string[]
    notes: string[]
    examSubjects: Array<{
      name: string; progress: string; scope: string; remainingMinutes: number
      milestone: string; milestoneDate: string; milestoneMinutes: number; estimated: boolean
    }>
    availability: EvalFixture['availability']
    fixedCommitments: EvalFixture['fixedCommitments']
    availabilityConfirmed: boolean
    commitmentsConfirmed: boolean
  }
  examDate: Date
}

const DAY_MS = 24 * 3600_000

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function utcStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
}

export function materializeFixture(fixture: EvalFixture, today: Date): MaterializedFixture {
  const start = utcStart(today)
  const exam = new Date(start.getTime() + fixture.horizonDays * DAY_MS)
  return {
    profile: {
      targetType: fixture.targetType,
      examDate: exam,
      studyWindows: fixture.studyWindows,
      foundation: fixture.foundation,
      weakSubjects: fixture.weakSubjects,
    },
    brief: {
      summary: `${fixture.targetType} · ${fixture.horizonDays} 天 golden fixture`,
      goals: [],
      constraints: [],
      focus: [],
      materials: [],
      notes: [],
      examSubjects: fixture.subjects.map(subject => ({
        name: subject.name,
        progress: subject.progress,
        scope: subject.scope,
        remainingMinutes: subject.remainingMinutes,
        milestone: subject.milestone,
        milestoneDate: isoDay(new Date(exam.getTime() - subject.milestoneBeforeDays * DAY_MS)),
        milestoneMinutes: Math.round(subject.remainingMinutes * subject.milestoneRatio),
        estimated: subject.estimated,
      })),
      availability: fixture.availability,
      fixedCommitments: fixture.fixedCommitments,
      availabilityConfirmed: true,
      commitmentsConfirmed: true,
    },
    examDate: exam,
  }
}
```

- [ ] **Step 2: 写 kaoyan.ts（3 份）**

```ts
// server/scripts/eval-profiles/kaoyan.ts
import type { EvalFixture } from './types'

/** 在校生:工作日晚上 3 小时 + 周末上午/下午两个整块 */
const availability = [
  ...[1, 2, 3, 4, 5].map(weekday => ({ weekday, windows: [{ start: '19:00', end: '22:00' }] })),
  ...[6, 7].map(weekday => ({ weekday, windows: [{ start: '08:00', end: '12:00' }, { start: '14:00', end: '17:00' }] })),
]

export const kaoyanFixtures: EvalFixture[] = [
  {
    name: '考研-180-四科',
    horizonDays: 180,
    targetType: '考研',
    foundation: '一般',
    weakSubjects: ['数学一'],
    studyWindows: ['工作日晚上', '周末上午', '周末下午'],
    subjects: [
      { name: '数学一', progress: '高数过完一轮', scope: '高数+线代+概率', remainingMinutes: 8000, milestone: '完成一轮强化', milestoneBeforeDays: 60, milestoneRatio: 0.5, estimated: false },
      { name: '英语一', progress: '单词二刷', scope: '阅读+作文', remainingMinutes: 5000, milestone: '真题阅读一刷完成', milestoneBeforeDays: 60, milestoneRatio: 0.5, estimated: false },
      { name: '政治', progress: '未开始', scope: '马原+史纲+时政', remainingMinutes: 3500, milestone: '马原与史纲选择题过完', milestoneBeforeDays: 60, milestoneRatio: 0.5, estimated: false },
      { name: '408', progress: '数据结构过完一半', scope: '四科统考范围', remainingMinutes: 6000, milestone: '四科基础过完一轮', milestoneBeforeDays: 60, milestoneRatio: 0.5, estimated: false },
    ],
    availability: [...availability],
    fixedCommitments: [],
  },
  {
    name: '考研-300-四科',
    horizonDays: 300,
    targetType: '考研',
    foundation: '零基础',
    weakSubjects: ['数学一', '408'],
    studyWindows: ['工作日晚上', '周末上午', '周末下午'],
    subjects: [
      { name: '数学一', progress: '刚起步', scope: '高数+线代+概率', remainingMinutes: 14000, milestone: '一轮基础完成', milestoneBeforeDays: 120, milestoneRatio: 0.5, estimated: false },
      { name: '英语一', progress: '未开始', scope: '词汇+阅读+作文', remainingMinutes: 8000, milestone: '词汇一轮+真题阅读 10 年', milestoneBeforeDays: 120, milestoneRatio: 0.5, estimated: false },
      { name: '政治', progress: '未开始', scope: '大纲全范围', remainingMinutes: 5000, milestone: '强化课过完一轮', milestoneBeforeDays: 120, milestoneRatio: 0.5, estimated: false },
      { name: '408', progress: '未开始', scope: '四科统考范围', remainingMinutes: 10000, milestone: '四科基础过完一轮', milestoneBeforeDays: 120, milestoneRatio: 0.5, estimated: false },
    ],
    availability: [...availability],
    fixedCommitments: [],
  },
  {
    name: '考研-450-四科',
    horizonDays: 450,
    targetType: '考研',
    foundation: '一般',
    weakSubjects: ['英语一'],
    studyWindows: ['工作日晚上', '周末上午', '周末下午'],
    subjects: [
      { name: '数学一', progress: '高数上册过完', scope: '高数+线代+概率', remainingMinutes: 18000, milestone: '一轮基础完成', milestoneBeforeDays: 180, milestoneRatio: 0.45, estimated: false },
      { name: '英语一', progress: '词汇过了一轮', scope: '词汇+阅读+作文', remainingMinutes: 10000, milestone: '真题阅读一刷完成', milestoneBeforeDays: 180, milestoneRatio: 0.45, estimated: false },
      { name: '政治', progress: '未开始', scope: '大纲全范围', remainingMinutes: 6000, milestone: '强化课过完一轮', milestoneBeforeDays: 180, milestoneRatio: 0.45, estimated: false },
      { name: '408', progress: '数据结构过完', scope: '四科统考范围', remainingMinutes: 13000, milestone: '四科基础过完一轮', milestoneBeforeDays: 180, milestoneRatio: 0.45, estimated: false },
    ],
    availability: [...availability],
    fixedCommitments: [],
  },
]
```

- [ ] **Step 3: 写 kaogong.ts（3 份）**

```ts
// server/scripts/eval-profiles/kaogong.ts
import type { EvalFixture } from './types'

/** 在职:工作日晚上 2 小时 + 周末白天 */
const availability = [
  ...[1, 2, 3, 4, 5].map(weekday => ({ weekday, windows: [{ start: '20:00', end: '22:00' }] })),
  ...[6, 7].map(weekday => ({ weekday, windows: [{ start: '09:00', end: '12:00' }, { start: '14:00', end: '17:00' }] })),
]

export const kaogongFixtures: EvalFixture[] = [
  {
    name: '考公-60-省考冲刺',
    horizonDays: 60,
    targetType: '考公',
    foundation: '一般',
    weakSubjects: ['申论'],
    studyWindows: ['工作日晚上', '周末白天'],
    subjects: [
      { name: '行测', progress: '基础课过完', scope: '五大模块', remainingMinutes: 4500, milestone: '行测套卷 10 套', milestoneBeforeDays: 20, milestoneRatio: 0.5, estimated: false },
      { name: '申论', progress: '未开始', scope: '五种题型', remainingMinutes: 2500, milestone: '五种题型各写 2 篇', milestoneBeforeDays: 20, milestoneRatio: 0.5, estimated: false },
    ],
    availability: [...availability],
    fixedCommitments: [{ weekday: 6, start: '12:00', end: '14:00', label: '午休' }],
  },
  {
    name: '考公-90-联考',
    horizonDays: 90,
    targetType: '考公',
    foundation: '一般',
    weakSubjects: ['行测'],
    studyWindows: ['工作日晚上', '周末白天'],
    subjects: [
      { name: '行测', progress: '言语与判断过完', scope: '五大模块', remainingMinutes: 6000, milestone: '模块专项全部过完', milestoneBeforeDays: 30, milestoneRatio: 0.5, estimated: false },
      { name: '申论', progress: '看过网课', scope: '五种题型', remainingMinutes: 3000, milestone: '大作文成稿 6 篇', milestoneBeforeDays: 30, milestoneRatio: 0.5, estimated: false },
    ],
    availability: [...availability],
    fixedCommitments: [],
  },
  {
    name: '考公-180-国考',
    horizonDays: 180,
    targetType: '考公',
    foundation: '零基础',
    weakSubjects: ['申论'],
    studyWindows: ['工作日晚上', '周末白天'],
    subjects: [
      { name: '行测', progress: '未开始', scope: '五大模块', remainingMinutes: 9000, milestone: '五大模块基础过完', milestoneBeforeDays: 60, milestoneRatio: 0.5, estimated: false },
      { name: '申论', progress: '未开始', scope: '五种题型', remainingMinutes: 5000, milestone: '五种题型方法课过完', milestoneBeforeDays: 60, milestoneRatio: 0.5, estimated: false },
    ],
    availability: [...availability],
    fixedCommitments: [{ weekday: 3, start: '20:00', end: '22:00', label: '单位值班', weekParity: 'odd' }],
  },
]
```

- [ ] **Step 4: 写 index.ts**

```ts
// server/scripts/eval-profiles/index.ts
import { fixtureSchema, type EvalFixture } from './types'
import { kaoyanFixtures } from './kaoyan'
import { kaogongFixtures } from './kaogong'

/** 启动即校验：fixture 写错时在 --list 阶段就报错，不要等 40 分钟后模型跑完才炸 */
export const allFixtures: EvalFixture[] = [...kaoyanFixtures, ...kaogongFixtures].map((fixture, index) => {
  const parsed = fixtureSchema.safeParse(fixture)
  if (!parsed.success) {
    throw new Error(`fixture #${index}（${(fixture as { name?: string }).name ?? '未命名'}）不合法: ${parsed.error.issues.map(issue => `${issue.path.join('.')} ${issue.message}`).join('; ')}`)
  }
  return parsed.data
})
```

- [ ] **Step 5: 验证 fixture 能加载**

Run: `cd server && npx tsx -e "import('./scripts/eval-profiles/index.ts').then(m => { for (const f of m.allFixtures) console.log(f.name, f.horizonDays, f.subjects.map(s => s.name).join('/')) })"`
Expected: 6 行输出（考研 180/300/450，考公 60/90/180），无异常。

---

### Task 3: eval-plan-e2e runner 与 npm 脚本

**Files:**
- Create: `server/scripts/eval-plan-e2e.ts`
- Modify: `server/package.json`（`scripts` 里加一行）

**Interfaces:**
- Consumes: `allFixtures`、`materializeFixture`、`generateAiPlan`、`buildPlanBudget`、`evaluatePlan`、`dayStart`
- Produces: 可执行脚本；命令行参数 `--list` / `--runs N` / `--fixtures a,b` / `--out <path>`

- [ ] **Step 1: 写 runner**

```ts
// server/scripts/eval-plan-e2e.ts
/**
 * 端到端评测:真实 LLM 跑 golden fixtures,输出可比较的指标快照。
 * 不进 CI(有模型成本与随机性),发版前手动执行。
 *
 *   npx tsx scripts/eval-plan-e2e.ts --list
 *   npx tsx scripts/eval-plan-e2e.ts --runs 2 --out ../docs/superpowers/evals/2026-12-10-baseline.json
 *
 * 与生产同一条链路:buildPlanBudget → generateAiPlan(骨架/细化/修复/评审/文档) → evaluatePlan。
 * 不落库、不走 HTTP、不走 job;生成失败会记录并让脚本以非零码退出。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { dayStart } from '../src/modules/planning/schemas'
import { generateAiPlan } from '../src/modules/planning/aiGenerator'
import { buildPlanBudget } from '../src/modules/planning/planBudget'
import { evaluatePlan, type PlanMetrics } from '../src/modules/planning/eval'
import type { PlanBrief } from '../src/modules/planning/document'
import { allFixtures } from './eval-profiles'
import { materializeFixture, type EvalFixture } from './eval-profiles/types'

type Args = { list: boolean; runs: number; fixtures: string[]; out: string | null }

function parseArgs(argv: string[]): Args {
  const args: Args = { list: false, runs: 2, fixtures: [], out: null }
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]
    if (flag === '--list') args.list = true
    else if (flag === '--runs') args.runs = Math.max(1, Number(argv[++index]) || 2)
    else if (flag === '--fixtures') args.fixtures = (argv[++index] ?? '').split(',').map(item => item.trim()).filter(Boolean)
    else if (flag === '--out') args.out = argv[++index] ?? null
    else throw new Error(`未知参数 ${flag}`)
  }
  return args
}

type FixtureResult = {
  name: string
  runs: Array<{ metrics: PlanMetrics; wallClockMs: number }>
}

function summarize(values: number[]): { mean: number; min: number; max: number } {
  const mean = Math.round(values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length) * 1000) / 1000
  return { mean, min: Math.min(...values), max: Math.max(...values) }
}

async function runFixture(fixture: EvalFixture, runs: number): Promise<FixtureResult> {
  const today = dayStart(new Date())
  const materialized = materializeFixture(fixture, today)
  const brief = materialized.brief as PlanBrief
  const budget = buildPlanBudget(brief, today, materialized.examDate)
  if (budget.shortfallMinutes > 0) {
    throw new Error(`${fixture.name}: fixture 本身排不下（缺口 ${budget.shortfallMinutes} 分钟），先下调 remainingMinutes 或提高 availability`)
  }
  const results: FixtureResult['runs'] = []
  for (let attempt = 1; attempt <= runs; attempt++) {
    const startedAt = Date.now()
    const result = await generateAiPlan({
      ...materialized.profile,
      startDate: today,
      brief,
      budget,
      onProgress: progress => {
        process.stderr.write(`[${fixture.name} ${attempt}/${runs}] ${progress.percent}% ${progress.message}\n`)
      },
    })
    results.push({ metrics: evaluatePlan(result.spec, result.plan), wallClockMs: Date.now() - startedAt })
  }
  return { name: fixture.name, runs: results }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const selected = args.fixtures.length
    ? allFixtures.filter(fixture => args.fixtures.includes(fixture.name))
    : allFixtures
  if (args.fixtures.length && selected.length !== args.fixtures.length) {
    throw new Error(`--fixtures 有未命中的名字: ${args.fixtures.filter(name => !selected.some(fixture => fixture.name === name)).join(', ')}`)
  }
  if (args.list) {
    for (const fixture of selected) {
      console.log(`${fixture.name}\t${fixture.horizonDays} 天\t${fixture.subjects.map(subject => subject.name).join(' / ')}`)
    }
    return
  }

  const startedAt = new Date().toISOString()
  const fixtures: FixtureResult[] = []
  const failures: string[] = []
  for (const fixture of selected) {
    try {
      fixtures.push(await runFixture(fixture, args.runs))
    } catch (error) {
      failures.push(`${fixture.name}: ${(error as Error)?.message ?? error}`)
    }
  }

  const snapshot = {
    generatedAt: startedAt,
    runsPerFixture: args.runs,
    model: process.env.LLM_MODEL ?? '',
    fixtures: fixtures.map(fixture => ({
      name: fixture.name,
      wallClockMs: summarize(fixture.runs.map(run => run.wallClockMs)),
      metrics: {
        utilization: summarize(fixture.runs.map(run => run.metrics.utilization)),
        repeatedWeeks: summarize(fixture.runs.map(run => run.metrics.repeatedWeeks)),
        titleSpecificity: summarize(fixture.runs.map(run => run.metrics.titleSpecificity)),
        distinctTitles: summarize(fixture.runs.map(run => run.metrics.distinctTitles)),
        slotCoverage: summarize(fixture.runs.map(run => run.metrics.slotCoverage)),
        errorCount: summarize(fixture.runs.map(run => run.metrics.errorCount)),
        warningCount: summarize(fixture.runs.map(run => run.metrics.warningCount)),
        items: summarize(fixture.runs.map(run => run.metrics.items)),
      },
      subjects: fixture.runs[0]?.metrics.subjects ?? [],
      issuesByCode: fixture.runs[0]?.metrics.issuesByCode ?? {},
    })),
    failures,
  }

  const output = JSON.stringify(snapshot, null, 2)
  if (args.out) {
    const path = resolve(process.cwd(), args.out)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, output)
    console.log(`\n快照已写入 ${path}`)
  }
  console.log(output)
  if (failures.length) {
    console.error(`\n${failures.length} 个 fixture 运行失败`)
    process.exit(1)
  }
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
```

- [ ] **Step 2: 加 npm 脚本**

`server/package.json` 的 `scripts` 中，在 `"eval:plan"` 之后加一行：

```json
    "eval:plan:e2e": "tsx scripts/eval-plan-e2e.ts",
```

- [ ] **Step 3: 无 key 验证（--list）**

Run: `cd server && npx tsx scripts/eval-plan-e2e.ts --list`
Expected: 6 行 fixture 清单，无异常；不发起任何 LLM 请求。

- [ ] **Step 4: 有 key 冒烟（可选，单 fixture 单次）**

Run: `cd server && npx tsx scripts/eval-plan-e2e.ts --fixtures 考公-60-省考冲刺 --runs 1`
（确保当前 shell 已带 `LLM_BASE_URL`/`LLM_API_KEY`/`LLM_MODEL`；不要回显 key。）
Expected: 进度打到 stderr，最后 stdout 输出一份快照 JSON；`failures` 为空。

- [ ] **Step 5: 全量回归**

Run: `cd server && npm run typecheck && npm test`
Expected: 全绿（runner 在 scripts/ 下，不参与 typecheck；测试不受影响）。

---

### Task 4: 跑基线并落盘

**Files:**
- Create: `docs/superpowers/evals/2026-12-10-baseline.json`（脚本产物）

**Interfaces:**
- Consumes: Task 3 的 runner
- Produces: P1/P2 所有验收对比的基线快照

- [ ] **Step 1: 确认环境**

确认当前 shell 有 LLM 环境变量（`echo "${LLM_MODEL:-missing}"` 只打印模型名，不打印 key）。若本地没有，可用 `set -a; . server/.env; set +a`（在 `F:/kaoyan-app-prd` 下执行；**不要把 .env 内容贴进对话或提交**）。

- [ ] **Step 2: 跑全量基线（6 fixture × 2 次，真实 LLM）**

Run: `cd server && npx tsx scripts/eval-plan-e2e.ts --runs 2 --out ../docs/superpowers/evals/2026-12-10-baseline.json`
Expected: 约 20–60 分钟（依赖模型速度）；`failures` 为空；写入的 JSON 含 `generatedAt`、`model`、6 个 fixture 的 `metrics.titleSpecificity` 等区间值。

- [ ] **Step 3: 记录并回归**

Run: `cd server && npm run eval:plan`
Expected: 旧确定性评测仍通过（exit 0）。

把基线文件与「本机模型名」写进对话交给用户审阅（**不要提交，等用户批准**）。若某 fixture 生成失败，先看 `failures` 里的报错：网络/额度问题重跑；`PLAN_CAPACITY_INSUFFICIENT` 说明 fixture 数值需要下调 `remainingMinutes`（这是数据问题，不是代码问题，改 fixture 后用同一命令重跑）。

---

## Self-Review（作者自查记录）

- 覆盖 spec §9.1（6 fixture：考研 180/300/450、考公 60/90/180）、§9.2（复用 `PlanMetrics` + 新增 `titleSpecificity`；chapter 类指标依赖 P1 的 syllabus，留到 P1b）、§9.3（2 次取均值/区间）、§13 P0 验收（基线可复现、现有测试全绿、线上行为无变化——P0 未改生成代码）。
- 未做：LangGraph、内容包、syllabus、`chapter` 字段——均在 P1a/P1b 计划。
- 已知取舍：`scripts/` 不在 typecheck 范围，fixture 正确性由运行时 zod 校验保证；基线快照体积可能较大（只存聚合指标与首轮 subjects，不存逐条任务）。