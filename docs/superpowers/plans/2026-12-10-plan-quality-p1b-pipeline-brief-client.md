# 计划质量 P1b：生成接线 + 口径已掌握章节 + 客户端 + 评测 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 P1a 的内容包与 Syllabus Planner 接进现有生成链路（`PLAN_KB_ENABLED` 默认关闭）：细化轮按周拿章节清单、任务落 `chapter` 字段、校验新增章节覆盖、口径新增「已掌握章节」勾选与 `chapterOptions`、客户端展示章节标签、e2e 增加章节类指标。

**Architecture:** 三处接线点：(1) `refineStage.ts` 支持「块模式」——一个阶段按 ≤8 周分块，每块一次模型调用，变体与周 1:1，任务带 `chapter` 并经本周清单校验；(2) `planSpec.ts` 透传章节到 `SpecTask`/`GeneratedItem`，兜底合成按单元生成任务，校验新增 `CHAPTER_MISSING`；(3) `aiGenerator.ts` 在骨架后构建 syllabus、块化并行细化、把 syllabus 传给 `buildPlanSpec`。开关关闭时整条链路与旧版本逐字段一致。

**Tech Stack:** 现有栈（Koa/TS/Prisma/Kotlin Compose），无新增依赖。

**Spec:** `docs/superpowers/specs/2026-12-10-plan-quality-knowledge-base-design.md`（§7 之外的 P1 部分：§8 流水线改造、§8.3/§8.4 数据与口径、§9.2 指标、§12 灰度、§13 P1）

## Global Constraints

- 仓库约定：只在 main 上改；**不建分支、不 commit、不 push**；提交、部署、OTA 由用户单独批准。
- `PLAN_KB_ENABLED=false`（默认）时：`aiGenerator` 不构建 syllabus、细化走旧提示词、`chapter` 字段为 null、`GET /plans/brief` 不带 `chapterOptions`——与当前线上逐字段一致。
- 服务端测试 `cd server && node --import tsx --test "<文件>"`、`npm test`、`npm run typecheck`；客户端编译 `cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin`（Git Bash 下用 `./gradlew.bat`）。
- 数据库：只改 `prisma/schema.prisma`（additive + nullable），本机验证用 `npm run db:generate` + typecheck；不要在本机跑 `db push` 指向生产库（部署时由服务端 `start` 脚本执行）。
- 端到端评测（真实 LLM）只在第 11 个任务里手动跑，不进 CI。
- 已知 spec 偏差（P1 按本计划为准）：(1) `topicsForSubject` 派生迁移推迟到 P2；(2) 「多轮后仍漂移的任务编译期丢弃」P1 不实现——漂移通过细化修复轮 + `chapterDrift` 指标暴露，丢弃策略随 P2 评审回流一起做；(3) 申论首版 16 节点（见 P1a）。

## File Structure

- Modify `server/src/modules/planning/generator.ts` — `AiWeekTask`/`GeneratedItem` 章节字段。
- Modify `server/src/modules/planning/refineStage.ts` — 块模式提示词、`chapter` 解析、导出 `buildUserPrompt` 供测试。
- Create `server/src/modules/planning/refineBlocks.ts` — `chunkWeeks`、`blockWeekUnits`（纯函数）。
- Modify `server/src/modules/planning/planSpec.ts` — 章节透传、单元感知兜底、`CHAPTER_MISSING`、修复补章、`PlanSpec.syllabus`。
- Modify `server/src/modules/planning/aiGenerator.ts` — 接线（syllabus + 块化细化 + 降级）。
- Modify `server/prisma/schema.prisma`、`server/src/modules/planning/service.ts` — `PlanItem.chapter/chapterId` 落库与 `serializePlan`。
- Modify `server/src/modules/planning/{schemas.ts,service.ts}`（口径部分）— `masteredChapters` 入参、`chapterOptions` 出参。
- Modify `server/src/modules/planning/eval.ts` — 章节类指标。
- Modify `YanZhong/.../data/remote/Api.kt`、`ui/plan/PlanBriefSheet.kt`、`ui/plan/PlanErrors.kt`、`ui/plan/PlanScreen.kt` — 客户端。
- 测试：`refineStage.test.ts`、`refineBlocks.test.ts`、`planSpec.test.ts`、`knowledge/syllabus.test.ts`（已存在）、`planBudget.test.ts`、`service.test.ts`、`eval.test.ts`。

---

### Task 1: 细化轮块模式（章节清单 + chapter 解析）

**Files:**
- Modify: `server/src/modules/planning/generator.ts`（`AiWeekTask` 约 L54）
- Modify: `server/src/modules/planning/refineStage.ts`
- Test: `server/src/modules/planning/refineStage.test.ts`

**Interfaces:**
- Consumes: `normalizeBrief`（测试用）；无新增运行时依赖
- Produces:
  - `AiWeekTask` 新增可选 `chapterId? / chapterTitle? / chapterKind? / mastered? / rawChapter?`
  - `RefineWeekUnit { subject, chapterIds, chapterTitles, title, kind, mastered, minutes }`
  - `RefineBlockWeek { startDate, endDate, targetMinutes, units: RefineWeekUnit[] }`
  - `StageRefineInput.blockWeeks?: RefineBlockWeek[]`
  - `normalizeWeekVariants(raw, confirmedSubjects, chapterSets?: Array<Map<string, Map<string, { title: string; kind: 'learn' | 'practice' | 'review'; mastered: boolean }>>>)`
  - 导出 `buildUserPrompt(input): string`

- [ ] **Step 1: 先改类型（无行为变化，测试仍绿）**

`generator.ts` 的 `AiWeekTask` 替换为：

```ts
export type AiWeekTask = {
  weekday: number
  subject: string
  title: string
  minutes: number
  /** 细化轮解析出的章节归属（仅内容包科目）；解析失败为 undefined */
  chapterId?: string
  chapterTitle?: string
  chapterKind?: 'learn' | 'practice' | 'review'
  /** 已掌握章节的回顾任务 */
  mastered?: boolean
  /** 模型写了但本周没有排的章节 id（漂移标记，供指标与修复使用） */
  rawChapter?: string
}
```

`GeneratedItem` 加四个可选字段（`startTime` 之后）：

```ts
  /** 任务所属章节（章节 id / 展示名 / 轮次）；无内容包或旧计划为空 */
  chapterId?: string
  chapterTitle?: string
  chapterKind?: 'learn' | 'practice' | 'review'
  mastered?: boolean
```

Run: `cd server && npm run typecheck && node --import tsx --test "src/modules/planning/refineStage.test.ts"`
Expected: 通过（纯类型扩展）。

- [ ] **Step 2: 写失败测试（追加到 refineStage.test.ts）**

```ts
import { buildUserPrompt, type StageRefineInput } from './refineStage'
import { normalizeBrief } from './document'

function blockInput(): StageRefineInput {
  return {
    stage: { name: '筑基期', startDate: new Date('2026-01-05T00:00:00.000Z'), endDate: new Date('2026-01-18T00:00:00.000Z'), sortOrder: 0 },
    brief: normalizeBrief(null),
    confirmedSubjects: ['数学'],
    weakSubjects: [],
    targetType: '考研',
    phase: 'foundation',
    blockWeeks: [
      {
        startDate: '2026-01-05', endDate: '2026-01-11', targetMinutes: 1500,
        units: [
          { subject: '数学', chapterIds: ['math.limit'], chapterTitles: ['极限与连续'], title: '极限与连续', kind: 'learn', mastered: false, minutes: 800 },
          { subject: '数学', chapterIds: ['math.diff'], chapterTitles: ['一元函数微分学'], title: '一元函数微分学', kind: 'learn', mastered: true, minutes: 400 },
        ],
      },
      { startDate: '2026-01-12', endDate: '2026-01-18', targetMinutes: 1500, units: [] },
    ],
  }
}

test('block 模式 prompt: 逐周清单、chapter 约束、不再注入 playbook 知识点序列', () => {
  const prompt = buildUserPrompt(blockInput())
  assert.ok(prompt.includes('第 1 周'))
  assert.ok(prompt.includes('第 2 周'))
  assert.ok(prompt.includes('[math.limit] 极限与连续（学，约 800 分钟）'))
  assert.ok(prompt.includes('[math.diff] 一元函数微分学（学，已掌握，只排回顾，约 400 分钟）'))
  assert.ok(prompt.includes('"chapter"'))
  assert.ok(prompt.includes('2 个周变体'))
  assert.ok(!prompt.includes('知识点推进顺序'))
})

test('block 模式解析 chapter: 本周有效 → 解析；跨周/未知 → rawChapter；没写就留空', () => {
  const sets = [
    new Map([['数学', new Map([['math.limit', { title: '极限与连续', kind: 'learn' as const, mastered: false }]])]]),
    new Map([['数学', new Map([['math.diff', { title: '一元函数微分学', kind: 'learn' as const, mastered: false }]])]]),
  ]
  const variants = normalizeWeekVariants({
    weeks: [
      [{ weekday: 1, subject: '数学', title: '极限:教材精读', minutes: 45, chapter: 'math.limit' }],
      [
        { weekday: 1, subject: '数学', title: '微分:教材精读', minutes: 45, chapter: 'math.diff' },
        { weekday: 2, subject: '数学', title: '跨周漂移', minutes: 45, chapter: 'math.limit' },
        { weekday: 3, subject: '数学', title: '忘了写章节', minutes: 45 },
      ],
    ],
  }, ['数学'], sets)
  assert.equal(variants[0][0].chapterId, 'math.limit')
  assert.equal(variants[0][0].chapterTitle, '极限与连续')
  assert.equal(variants[0][0].chapterKind, 'learn')
  assert.equal(variants[1][0].chapterId, 'math.diff')
  assert.equal(variants[1][1].chapterId, undefined)
  assert.equal(variants[1][1].rawChapter, 'math.limit')
  assert.equal(variants[1][2].chapterId, undefined)
  assert.equal(variants[1][2].rawChapter, undefined)
})
```

- [ ] **Step 3: 跑测试确认失败**

Run: `cd server && node --import tsx --test "src/modules/planning/refineStage.test.ts"`
Expected: FAIL（`buildUserPrompt` 未导出；chapter 未解析）

- [ ] **Step 4: 实现 refineStage 块模式**

在 `refineStage.ts` 顶部类型区新增（同时把 `from './generator'` 的 import 改为 `import type { AiWeekTask, AiWeekVariant, GeneratedStage } from './generator'`）：

```ts
export type RefineWeekUnit = {
  subject: string
  chapterIds: string[]
  chapterTitles: string[]
  title: string
  kind: 'learn' | 'practice' | 'review'
  mastered: boolean
  minutes: number
}

export type RefineBlockWeek = {
  startDate: string
  endDate: string
  targetMinutes: number
  units: RefineWeekUnit[]
}

export type WeekChapterInfo = { title: string; kind: 'learn' | 'practice' | 'review'; mastered: boolean }
export type WeekChapterSets = Array<Map<string, Map<string, WeekChapterInfo>>>
```

`StageRefineInput` 加字段：

```ts
  /** 块模式：本块逐周的章节清单；给出时每个变体与一周 1:1，任务是清单驱动的 */
  blockWeeks?: RefineBlockWeek[]
```

`SYSTEM_PROMPT` 的规则 1 与 JSON 示例替换为（其余规则不动）：

```ts
{ "weeks": [
    [ { "weekday": 1, "subject": "已确认科目名", "title": "具体任务", "minutes": 45, "chapter": "清单里的章节id(仅清单模式)" } ],
    ...
] }

硬性要求:
1. 两种模式:
   - 给了「逐周章节清单」时: weeks 数量必须等于清单周数, 第 k 个变体就是第 k 周;
     每条任务必须写 "chapter", 且只能取自该周该科的清单 id; 清单里每个章节至少被一条任务覆盖;
     已掌握的章节写成回顾/自测(如「快速回顾 + 自测 10 题」), 不得写成系统学习; 没有清单的周不写 chapter;
   - 没给清单时: weeks 给 4-8 个「周变体」, 相邻变体必须体现递进(入门→加深→换题型→综合), 禁止原样重复。
```

`buildUserPrompt` 改为 `export function buildUserPrompt`，并在 `input.weeklyTargetMinutes` 之后、`input.phase` 之前插入：

```ts
  if (input.blockWeeks?.length) {
    lines.push('', `逐周章节清单(共 ${input.blockWeeks.length} 周, 输出 ${input.blockWeeks.length} 个周变体, 第 k 个变体对应第 k 周):`)
    input.blockWeeks.forEach((week, index) => {
      const label = `  第 ${index + 1} 周 ${week.startDate}~${week.endDate}(目标约 ${week.targetMinutes} 分钟)`
      if (week.units.length === 0) {
        lines.push(`${label}: 无章节清单, 按阶段主线与考生课程表安排`)
        return
      }
      lines.push(label)
      for (const unit of week.units) {
        const chapterLabel = unit.chapterIds.join('|')
        const titleLabel = unit.chapterTitles.join(' + ')
        const kindLabel = unit.kind === 'learn' ? '学' : unit.kind === 'practice' ? '练' : '复习'
        const masteredLabel = unit.mastered ? '，已掌握，只排回顾' : ''
        lines.push(`    - [${chapterLabel}] ${titleLabel}（${kindLabel}${masteredLabel}，约 ${unit.minutes} 分钟）`)
      }
    })
    lines.push('任务标题必须引用本周清单里的章节，禁止写清单外的内容；每条任务必须写 "chapter": 本周清单里的章节 id。')
  }
```

并把这个分支的结尾修改为按清单周数出变体（块模式覆盖默认的 4–8 变体数）：

```ts
  const requestedVariants = input.blockWeeks?.length ?? Math.min(MAX_VARIANTS, Math.max(4, weeks))
  lines.push('', `请为这个阶段输出 ${requestedVariants} 个周变体。`)
```

（原文最后的 `请为这个阶段输出 ${Math.min(MAX_VARIANTS, Math.max(4, weeks))} 个周变体。` 一行被上面替换。）

`input.phase` 分支改为跳过已有单元清单的科目：

```ts
  if (input.phase) {
    const withUnits = new Set((input.blockWeeks ?? []).flatMap(week => week.units.map(unit => unit.subject)))
    for (const subject of confirmedSubjects) {
      if (withUnits.has(subject)) continue
      const topics = topicsForSubject(subject, input.phase)
      if (topics.length) lines.push(`- ${subject} 本阶段知识点推进顺序:${topics.join(' → ')}`)
    }
    if ((input.blockWeeks ?? []).every(week => week.units.length === 0)) {
      lines.push('周变体要严格按上面的知识点顺序向前推进:第 1 个变体从靠前的知识点开始,最后一个变体覆盖靠后的知识点与阶段里程碑。')
    }
  }
```

`normalizeWeekVariants` 整函数替换为（保留原有清洗规则，仅新增章节解析与 `chapterSets` 参数）：

```ts
export function normalizeWeekVariants(
  raw: unknown,
  confirmedSubjects: string[],
  chapterSets?: WeekChapterSets,
): AiWeekVariant[] {
  const allowed = new Set(confirmedSubjects)
  const weeks = Array.isArray((raw as { weeks?: unknown })?.weeks) ? (raw as { weeks: unknown[] }).weeks : []
  const variants: AiWeekVariant[] = []
  for (const [weekIndex, week] of weeks.slice(0, MAX_VARIANTS).entries()) {
    if (!Array.isArray(week)) continue
    const tasks: AiWeekVariant = []
    const seen = new Set<string>()
    const perDay = new Map<number, number>()
    for (const task of week) {
      const weekday = Math.round(Number(task?.weekday))
      const subject = String(task?.subject ?? '').trim()
      const title = String(task?.title ?? '').trim()
      if (!(weekday >= 1 && weekday <= 7) || !allowed.has(subject) || !title) continue
      const key = `${weekday}|${subject}|${title}`
      if (seen.has(key)) continue
      // 单日最多 6 条：再多就会把清单刷成流水账，也超出任何真实空闲窗口
      if ((perDay.get(weekday) ?? 0) >= 6) continue
      seen.add(key)
      perDay.set(weekday, (perDay.get(weekday) ?? 0) + 1)
      const minutesRaw = Math.round(Number(task?.minutes))
      const minutes = Number.isFinite(minutesRaw) && minutesRaw > 0
        ? Math.max(MIN_TASK_MINUTES, Math.min(MAX_TASK_MINUTES, minutesRaw))
        : DEFAULT_TASK_MINUTES
      const rawChapter = typeof task?.chapter === 'string' ? task.chapter.trim() : ''
      const chapterMap = chapterSets?.[weekIndex]?.get(subject)
      let chapterFields: Pick<AiWeekTask, 'chapterId' | 'chapterTitle' | 'chapterKind' | 'mastered' | 'rawChapter'> = {}
      if (chapterMap && rawChapter) {
        const info = chapterMap.get(rawChapter)
        chapterFields = info
          ? { chapterId: rawChapter, chapterTitle: info.title, chapterKind: info.kind, mastered: info.mastered }
          : { rawChapter }
      }
      tasks.push({ weekday, subject, title: title.slice(0, MAX_TITLE_LENGTH), minutes, ...chapterFields })
    }
    if (tasks.length > 0) variants.push(tasks)
  }
  return variants
}
```

`refineStageToWeeks` 的 `normalizeWeekVariants(parsed, input.confirmedSubjects)` 调用改为传入 `input.chapterSets`——`StageRefineInput` 新增输入字段：

```ts
  /** 块模式：逐周、逐科的章节允许集（由 refineBlocks.blockChapterSets 生成） */
  chapterSets?: WeekChapterSets
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd server && node --import tsx --test "src/modules/planning/refineStage.test.ts"`
Expected: PASS（原有 4 个 + 新增 2 个用例）

- [ ] **Step 6: 回归**

Run: `cd server && npm run typecheck && npm test`
Expected: 全绿（`chapterSets` 未传时行为与旧版一致）。

---

### Task 2: refineBlocks.ts（块切分 + 逐周单元清单 + 章节允许集）

**Files:**
- Create: `server/src/modules/planning/refineBlocks.ts`
- Test: `server/src/modules/planning/refineBlocks.test.ts`

**Interfaces:**
- Consumes: `SpecWeek`（`./planSpec`）；`SyllabusPlan`（`./knowledge/syllabus`）；`RefineBlockWeek`/`WeekChapterSets`（`./refineStage`）
- Produces:
  - `MAX_BLOCK_WEEKS = 8`
  - `chunkWeeks(weeks: SpecWeek[], size?): SpecWeek[][]`
  - `blockWeekUnits(weeks: SpecWeek[], syllabus: SyllabusPlan, subjectNames: string[]): RefineBlockWeek[]`
  - `blockChapterSets(weeks: SpecWeek[], syllabus: SyllabusPlan, subjectNames: string[]): WeekChapterSets`
  - `hasUnits(weeks: RefineBlockWeek[]): boolean`

- [ ] **Step 1: 写失败测试**

```ts
// server/src/modules/planning/refineBlocks.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { blockChapterSets, blockWeekUnits, chunkWeeks, hasUnits } from './refineBlocks'
import type { SpecWeek } from './planSpec'
import type { SyllabusPlan } from './knowledge/syllabus'

function week(index: number, startDate: string): SpecWeek {
  return { index, startDate, endDate: startDate, focus: '', targetMinutes: 1500, tasks: [] }
}

const weeks = [week(0, '2026-01-05'), week(1, '2026-01-12'), week(2, '2026-01-19')]

const syllabus: SyllabusPlan = {
  subjects: [
    {
      subject: '数学',
      units: [
        { chapterIds: ['math.limit'], chapterTitles: ['极限与连续'], title: '极限与连续', kind: 'learn', estHours: 16, mastered: false, weekStart: '2026-01-05', weekEnd: '2026-01-11', minutes: 600 },
        { chapterIds: ['math.a', 'math.b'], chapterTitles: ['章节A', '章节B'], title: '章节A + 章节B', kind: 'learn', estHours: 20, mastered: true, weekStart: '2026-01-12', weekEnd: '2026-01-18', minutes: 400 },
      ],
    },
    { subject: '英语', units: null },
  ],
  overflowUnits: 0,
  stretchSplitUnits: 0,
  mergedUnits: 0,
}

test('chunkWeeks: 按 ≤8 周分块，最后一块收尾', () => {
  const many = Array.from({ length: 10 }, (_, index) => week(index, `2026-01-${String(5 + index * 7).padStart(2, '0')}`))
  const chunks = chunkWeeks(many)
  assert.deepEqual(chunks.map(chunk => chunk.length), [8, 2])
  assert.deepEqual(chunkWeeks(weeks).map(chunk => chunk.length), [3])
})

test('blockWeekUnits: 按时段周装单元，没有单元的周给空清单', () => {
  const blocks = blockWeekUnits(weeks, syllabus, ['数学', '英语'])
  assert.equal(blocks.length, 3)
  assert.deepEqual(blocks[0].units.map(unit => unit.chapterIds), [['math.limit']])
  assert.equal(blocks[0].units[0].subject, '数学')
  assert.deepEqual(blocks[1].units[0].chapterIds, ['math.a', 'math.b'])
  assert.equal(blocks[1].units[0].mastered, true)
  assert.deepEqual(blocks[2].units, [])
  assert.equal(hasUnits(blocks), true)
})

test('blockChapterSets: 合并单元的两章都进允许集，周序与清单严格对齐', () => {
  const sets = blockChapterSets(weeks, syllabus, ['数学', '英语'])
  assert.equal(sets.length, 3)
  assert.deepEqual([...(sets[0].get('数学')?.keys() ?? [])], ['math.limit'])
  assert.deepEqual([...(sets[1].get('数学')?.keys() ?? [])], ['math.a', 'math.b'])
  assert.equal(sets[0].get('英语'), undefined)
  assert.equal(sets[2].get('数学'), undefined)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd server && node --import tsx --test "src/modules/planning/refineBlocks.test.ts"`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 refineBlocks.ts**

```ts
// server/src/modules/planning/refineBlocks.ts
import type { SpecWeek } from './planSpec'
import type { SyllabusPlan } from './knowledge/syllabus'
import type { RefineBlockWeek, WeekChapterSets } from './refineStage'

/** 细化块上限：超过 8 周的阶段必须分块，块内变体与周 1:1，杜绝变体循环复用 */
export const MAX_BLOCK_WEEKS = 8

export function chunkWeeks(weeks: SpecWeek[], size = MAX_BLOCK_WEEKS): SpecWeek[][] {
  const chunks: SpecWeek[][] = []
  for (let index = 0; index < weeks.length; index += size) chunks.push(weeks.slice(index, index + size))
  return chunks
}

function unitsForWeek(syllabus: SyllabusPlan | null, subject: string, weekStart: string) {
  if (!syllabus) return []
  return (syllabus.subjects.find(item => item.subject === subject)?.units ?? [])
    .filter(unit => unit.weekStart === weekStart)
}

/** 一个块的逐周单元清单（prompt 用）：按科分组，周内列出该科本周所有单元 */
export function blockWeekUnits(weeks: SpecWeek[], syllabus: SyllabusPlan, subjectNames: string[]): RefineBlockWeek[] {
  return weeks.map(week => ({
    startDate: week.startDate,
    endDate: week.endDate,
    targetMinutes: week.targetMinutes,
    units: subjectNames.flatMap(subject => unitsForWeek(syllabus, subject, week.startDate).map(unit => ({
      subject,
      chapterIds: unit.chapterIds,
      chapterTitles: unit.chapterTitles,
      title: unit.title,
      kind: unit.kind,
      mastered: unit.mastered,
      minutes: unit.minutes,
    }))),
  }))
}

/** 一个块的逐周、逐科章节允许集（normalize 校验用），周序与 blockWeekUnits 严格对齐 */
export function blockChapterSets(weeks: SpecWeek[], syllabus: SyllabusPlan, subjectNames: string[]): WeekChapterSets {
  return weeks.map(week => {
    const perSubject = new Map<string, Map<string, { title: string; kind: 'learn' | 'practice' | 'review'; mastered: boolean }>>()
    for (const subject of subjectNames) {
      const units = unitsForWeek(syllabus, subject, week.startDate)
      if (!units.length) continue
      const map = new Map<string, { title: string; kind: 'learn' | 'practice' | 'review'; mastered: boolean }>()
      for (const unit of units) {
        unit.chapterIds.forEach((chapterId, index) => {
          map.set(chapterId, { title: unit.chapterTitles[index] ?? chapterId, kind: unit.kind, mastered: unit.mastered })
        })
      }
      perSubject.set(subject, map)
    }
    return perSubject
  })
}

export function hasUnits(weeks: RefineBlockWeek[]): boolean {
  return weeks.some(week => week.units.length > 0)
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd server && node --import tsx --test "src/modules/planning/refineBlocks.test.ts"`
Expected: PASS（3 个用例）

- [ ] **Step 5: 类型检查**

Run: `cd server && npm run typecheck`
Expected: 通过。

---

### Task 3: planSpec 章节透传（类型 / 兜底合成 / 编译）

**Files:**
- Modify: `server/src/modules/planning/planSpec.ts`（`SpecTask` L61、`PlanSpec` L94、`BuildPlanSpecInput` L113、`transformVariant` L242、`synthesizeWeek` L274、`buildStageWeeks` L315、`buildPlanSpec` L418、`compileDay` L498）
- Test: `server/src/modules/planning/planSpec.test.ts`

**Interfaces:**
- Consumes: `SyllabusPlan`/`SyllabusUnit`（`./knowledge/syllabus`）；`AiWeekTask` 的章节字段（Task 1）
- Produces:
  - `SpecTask` 新增可选 `chapterId? / chapterTitle? / chapterKind? / mastered? / rawChapter?`
  - `PlanSpec.syllabus?: SyllabusPlan | null`、`BuildPlanSpecInput.syllabus?: SyllabusPlan | null`
  - 编译后的 `GeneratedItem` 带 `chapterId/chapterTitle/chapterKind/mastered`

- [ ] **Step 1: 写失败测试（追加到 planSpec.test.ts）**

```ts
import type { SyllabusPlan } from './knowledge/syllabus'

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
  const mathTasks = spec.stages[0].weeks[0].tasks.filter(task => task.subject === '数学二')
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
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd server && node --import tsx --test "src/modules/planning/planSpec.test.ts"`
Expected: FAIL（`syllabus` 入参不存在；任务无章节字段）

- [ ] **Step 3: 实现类型与透传**

`planSpec.ts` 顶部加 import：

```ts
import type { SyllabusPlan, SyllabusUnit } from './knowledge/syllabus'
```

`SpecTask` 加字段（`minutes` 之后）：

```ts
  /** 章节归属（仅内容包科目）；由细化轮解析或兜底合成写入 */
  chapterId?: string
  chapterTitle?: string
  chapterKind?: 'learn' | 'practice' | 'review'
  mastered?: boolean
  /** 模型引用了一个本周没有排的章节（漂移标记，只用于指标） */
  rawChapter?: string
```

`PlanSpec` 加字段（`budget` 之后）：

```ts
  /** 章节排期（P1 起）；旧计划/开关关闭时为 null */
  syllabus?: SyllabusPlan | null
```

`BuildPlanSpecInput` 加字段（`budget` 之后）：

```ts
  /** 已算好的章节排期；缺省走旧路径（兜底合成按 playbook topics） */
  syllabus?: SyllabusPlan | null
```

`transformVariant` 的 `tasks.push(...)` 加章节字段（保留原字段不动）：

```ts
    tasks.push({
      weekday: raw.weekday, subject: raw.subject, title, minutes,
      ...(raw.chapterId ? {
        chapterId: raw.chapterId, chapterTitle: raw.chapterTitle,
        chapterKind: raw.chapterKind, mastered: raw.mastered === true,
      } : {}),
      ...(raw.rawChapter ? { rawChapter: raw.rawChapter } : {}),
    })
```

`compileDay` 的 `picked.push(...)` 加（`startTime` 之后）：

```ts
      ...(task.chapterId ? {
        chapterId: task.chapterId, chapterTitle: task.chapterTitle,
        chapterKind: task.chapterKind, mastered: task.mastered === true,
      } : {}),
```

- [ ] **Step 4: 实现兜底合成的单元感知**

`synthesizeWeek` 整函数替换为：

```ts
/** 没有细化轮产物时的确定性兜底：有单元的科目按单元生成任务，其余科目按知识点顺序铺一周 */
function synthesizeWeek(
  stage: SpecStage,
  subjects: SpecSubject[],
  brief: PlanBrief,
  week: { index: number; startDate: string; endDate: string },
  weeklyUnits: Map<string, SyllabusUnit[]>,
): SpecTask[] {
  const mix = stage.subjectMix
  const pool: string[] = []
  for (const item of mix) {
    const count = Math.max(1, Math.round(item.share * 10))
    for (let i = 0; i < count; i++) pool.push(item.subject)
  }
  if (pool.length === 0) return []
  const pending = new Map<string, Array<{ unit: SyllabusUnit; remaining: number }>>()
  for (const [subject, units] of weeklyUnits) {
    pending.set(subject, units.map(unit => ({ unit, remaining: unit.minutes })))
  }
  const tasks: SpecTask[] = []
  let seed = week.index * 3
  const used = new Set<string>()
  for (let day = week.startDate; day <= week.endDate; day = addIsoDays(day, 1)) {
    const date = fromIso(day)
    const capacity = netAvailableMinutes(brief, date)
    if (capacity < 20) continue
    const weekday = isoWeekday(date)
    const target = Math.round(capacity * fillRatio(stage.phase))
    const count = Math.max(1, Math.min(5, Math.round(target / 50)))
    const minutes = Math.max(20, Math.min(60, Math.floor(target / count / 5) * 5))
    for (let i = 0; i < count; i++) {
      const subject = pool[(seed + i) % pool.length]
      const queue = pending.get(subject)
      let title: string
      const chapter: Pick<SpecTask, 'chapterId' | 'chapterTitle' | 'chapterKind' | 'mastered'> = {}
      if (queue && queue.length > 0) {
        const head = queue[0]
        const topics = actionsForSubject(subject, stage.phase)
        title = topics.length
          ? topics[(week.index + i) % topics.length].replace('{topic}', head.unit.title)
          : head.unit.title
        chapter.chapterId = head.unit.chapterIds[0]
        chapter.chapterTitle = head.unit.chapterTitles[0]
        chapter.chapterKind = head.unit.kind
        chapter.mastered = head.unit.mastered
        head.remaining -= minutes
        if (head.remaining < MIN_TASK_MINUTES) queue.shift()
      } else {
        const topics = topicsForSubject(subject, stage.phase)
        const actions = actionsForSubject(subject, stage.phase)
        const topic = topics.length ? topics[(week.index * 4 + seed + i) % topics.length] : '本周主线'
        title = actions.length ? actions[(week.index + i) % actions.length].replace('{topic}', topic) : topic
      }
      let clipped = clipTitle(title)
      const key = `${weekday}|${subject}|${clipped}`
      if (used.has(key)) clipped = clipTitle(`${clipped} · ${i + 1}`)
      used.add(`${weekday}|${subject}|${clipped}`)
      tasks.push({ weekday, subject, title: clipped, minutes, ...chapter })
    }
    seed += count
  }
  return tasks
}
```

- [ ] **Step 5: buildStageWeeks 装配周单元并传给兜底合成**

`buildStageWeeks` 签名加 `syllabus: SyllabusPlan | null`；周循环里 `weekStart` 算出后加：

```ts
    const weeklyUnits = new Map<string, SyllabusUnit[]>()
    if (syllabus) {
      for (const entry of syllabus.subjects) {
        const units = (entry.units ?? []).filter(unit => unit.weekStart === weekStart)
        if (units.length) weeklyUnits.set(entry.subject, units)
      }
    }
```

`synthesizeWeek(...)` 调用改为传 `{ index, startDate: weekStart, endDate: weekEnd }, weeklyUnits`。

`buildPlanSpec` 中：

```ts
    specStage.weeks = buildStageWeeks(specStage, subjects, input.brief, stage.weekVariants ?? [], stage.startDate, stage.endDate, input.syllabus ?? null)
```

返回对象加：

```ts
    syllabus: input.syllabus ?? null,
```

- [ ] **Step 6: 跑测试确认通过**

Run: `cd server && node --import tsx --test "src/modules/planning/planSpec.test.ts"`
Expected: PASS（原有全部 + 新增 2 个用例）

- [ ] **Step 7: 全量回归**

Run: `cd server && npm run typecheck && npm test`
Expected: 全绿（未传 `syllabus` 时 `weeklyUnits` 为空，行为与旧版一致）。

---

### Task 4: 校验 CHAPTER_MISSING 与修复补章

**Files:**
- Modify: `server/src/modules/planning/planSpec.ts`（`SpecIssueCode` L572、`verifyPlanSpec` L607 阶段循环内、`repairPlanSpec` L943、`appendTask` L797 附近）
- Test: `server/src/modules/planning/planSpec.test.ts`

**Interfaces:**
- Consumes: `SpecTask.chapterId`、`PlanSpec.syllabus`（Task 3）
- Produces: 新问题码 `CHAPTER_MISSING`（warn，带 `stageIndex/weekIndex/subject`）；`repairPlanSpec` 能对漏排章节补一条单元任务

- [ ] **Step 1: 写失败测试（追加到 planSpec.test.ts）**

```ts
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
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd server && node --import tsx --test "src/modules/planning/planSpec.test.ts"`
Expected: FAIL（无 `CHAPTER_MISSING` 码）

- [ ] **Step 3: 实现校验**

`SpecIssueCode` 联合类型加 `| 'CHAPTER_MISSING'`。

`verifyPlanSpec` 的**阶段循环**内、WEEK_PATTERN 段之后加：

```ts
    // 章节覆盖：本周排了单元的章节，周内至少要有一条任务引用
    if (spec.syllabus) {
      for (const week of stage.weeks) {
        const weekItems = plan.items.filter(item => {
          if (item.stageOrder !== stage.sortOrder) return false
          const day = dateOf(item.planDate)
          return day >= week.startDate && day <= week.endDate
        })
        for (const entry of spec.syllabus.subjects) {
          const units = (entry.units ?? []).filter(unit => unit.weekStart === week.startDate)
          if (!units.length) continue
          const covered = new Set(weekItems.map(item => item.chapterId).filter(Boolean))
          for (const unit of units) {
            if (unit.chapterIds.some(chapterId => covered.has(chapterId))) continue
            issues.push({
              code: 'CHAPTER_MISSING', severity: 'warn', stageIndex, weekIndex: week.index, subject: entry.subject,
              message: `${week.startDate} 起的一周没有安排「${unit.title}」（${unit.chapterTitles.join(' + ')}）`,
              hint: `在这一周补一条引用 ${unit.chapterIds[0]} 的任务，标题围绕该章节的验收口径`,
            })
          }
        }
      }
    }
```

- [ ] **Step 4: 实现修复补章**

在 `appendTask` 之后新增：

```ts
/** 补一条"指定单元"的确定性任务：标题沿用该阶段动作模板，章节字段钉死在该单元上 */
function appendChapterTask(spec: PlanSpec, stageIndex: number, weekIndex: number, subject: string, unit: SyllabusUnit): boolean {
  const stage = spec.stages[stageIndex]
  const week = stage?.weeks[weekIndex]
  if (!stage || !week) return false
  const days = bestWeekdays(spec, week)
  const capacities = new Map<number, number>()
  for (let day = week.startDate; day <= week.endDate; day = addIsoDays(day, 1)) {
    capacities.set(isoWeekday(fromIso(day)), netAvailableMinutes(spec.brief, fromIso(day)))
  }
  for (const weekday of days) {
    const existing = week.tasks.filter(task => task.weekday === weekday).reduce((sum, task) => sum + task.minutes, 0)
    const room = (capacities.get(weekday) ?? 0) - existing
    if (room < MIN_TASK_MINUTES) continue
    const minutes = Math.min(45, Math.floor(room / 5) * 5)
    if (minutes < MIN_TASK_MINUTES) continue
    const actions = actionsForSubject(subject, stage.phase)
    const title = clipTitle(actions.length
      ? actions[week.tasks.length % actions.length].replace('{topic}', unit.title)
      : `${unit.title}:复习与自测`)
    if (week.tasks.some(task => task.weekday === weekday && task.subject === subject && task.title === title)) continue
    week.tasks.push({
      weekday, subject, title, minutes,
      chapterId: unit.chapterIds[0], chapterTitle: unit.chapterTitles[0],
      chapterKind: unit.kind, mastered: unit.mastered,
    })
    return true
  }
  return false
}
```

`repairPlanSpec` 在「缺科目 / 某天太薄」块之后加：

```ts
  // 章节漏排：只补缺的单元，不动已覆盖的职责
  if (next.syllabus) {
    for (const [stageIndex, stage] of next.stages.entries()) {
      for (const week of stage.weeks) {
        const covered = new Set(week.tasks.map(task => task.chapterId).filter(Boolean))
        for (const entry of next.syllabus.subjects) {
          const units = (entry.units ?? []).filter(unit => unit.weekStart === week.startDate)
          for (const unit of units) {
            if (unit.chapterIds.some(chapterId => covered.has(chapterId))) continue
            if (!appendChapterTask(next, stageIndex, week.index, entry.subject, unit)) continue
            addAction(`在 ${stage.name} 第 ${week.index + 1} 周补「${unit.title}」`)
            unit.chapterIds.forEach(chapterId => covered.add(chapterId))
          }
        }
      }
    }
  }
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd server && node --import tsx --test "src/modules/planning/planSpec.test.ts"`
Expected: PASS（新增用例 + 原有全部）

- [ ] **Step 6: 全量回归**

Run: `cd server && npm run typecheck && npm test`
Expected: 全绿。

---

### Task 5: aiGenerator 接线（syllabus 构建 + 块化细化 + 降级）

**Files:**
- Modify: `server/src/modules/planning/aiGenerator.ts`（imports L1–20、细化调用 L504–539、修复循环 L589–624、actionable L560–561、rebuild L541–549）

**Interfaces:**
- Consumes: `buildSyllabusPlan`、`planKbEnabled`、`chunkWeeks`/`blockWeekUnits`/`blockChapterSets`/`hasUnits`；Task 1/3/4 的字段与问题码
- Produces: 开关开启时生成链路走 syllabus + 块细化；关闭时与原实现完全一致

- [ ] **Step 1: 加 import 与 syllabus 构建**

顶部 import 区加：

```ts
import { buildSyllabusPlan } from './knowledge/syllabus'
import { planKbEnabled } from './knowledge/flags'
import { blockChapterSets, blockWeekUnits, chunkWeeks, hasUnits } from './refineBlocks'
```

`draftSpec` 构建之后（`report(25, ...)` 之前）插入：

```ts
  // 有内容包的科目先用确定性排期定「哪周学哪章」，开关关闭时为 null，链路行为不变
  const syllabus = planKbEnabled()
    ? buildSyllabusPlan({
      targetType: input.targetType,
      brief,
      weeks: draftSpec.stages.flatMap(stage => stage.weeks.map((week, index) => ({
        stageOrder: stage.sortOrder,
        weekIndex: index,
        phase: stage.phase,
        startDate: week.startDate,
        endDate: week.endDate,
        targetMinutes: week.targetMinutes,
        shares: stage.subjectMix,
      }))),
      foundation: input.foundation,
      weakSubjects: input.weakSubjects.filter(Boolean),
    })
    : null
```

- [ ] **Step 2: 细化改为「开关分支 + 块化」**

把 `report(25, 'refining', ...)` 到 `refineResults.forEach(...)` 整段替换为：

```ts
  report(25, 'refining', `正在细化 ${ranges.length} 个阶段的每周任务(并行)`)

  /** 有 syllabus：阶段按 ≤8 周分块，每块一次调用，块内变体与周 1:1；块失败回退兜底合成 */
  const refineOneStage = async (stageIndex: number, specForWeeks: PlanSpec, hint?: string): Promise<AiWeekVariant[]> => {
    const stage = ranges[stageIndex]
    const stageSpec = specForWeeks.stages[stageIndex]
    const blocks = chunkWeeks(stageSpec.weeks)
    const settled = await Promise.allSettled(blocks.map(async block => {
      const blockUnits = blockWeekUnits(block, syllabus!, confirmedSubjects)
      const useBlock = hasUnits(blockUnits)
      const variants = await refineStageToWeeks({
        stage,
        brief,
        confirmedSubjects,
        weakSubjects: input.weakSubjects.filter(Boolean),
        targetType: input.targetType,
        weeklyTargetMinutes: Math.round(block.reduce((sum, week) => sum + week.targetMinutes, 0) / Math.max(1, block.length)),
        subjectMix: stageSpec.subjectMix,
        phase: stageSpec.phase,
        ...(useBlock ? { blockWeeks: blockUnits, chapterSets: blockChapterSets(block, syllabus!, confirmedSubjects) } : {}),
        ...(hint ? { repairHint: hint } : {}),
      })
      return { block, variants }
    }))
    const variants: AiWeekVariant[] = []
    settled.forEach((result, blockIndex) => {
      const block = blocks[blockIndex]
      if (result.status !== 'fulfilled') {
        console.warn(`[planning] 阶段「${stage.name}」第 ${blockIndex + 1} 块细化失败,回退兜底合成:`, (result.reason as Error)?.message ?? result.reason)
        variants.push(...block.map(() => [] as AiWeekVariant))
        return
      }
      const got = result.value.variants
      // 块内必须与周数 1:1，否则后续块的周映射会错位；无清单的块允许变体在块内循环
      variants.push(...block.map((_, weekIndex) => got[weekIndex % Math.max(1, got.length)] ?? []))
    })
    return variants
  }

  if (!syllabus) {
    // 旧路径：整阶段一次调用、4-8 变体循环（与开关关闭前的行为完全一致）
    const refineResults = await Promise.allSettled(ranges.map((stage, index) => {
      const stageSpec = draftSpec.stages[index]
      const weeklyTargetMinutes = Math.round(
        stageSpec.weeks.reduce((sum, week) => sum + week.targetMinutes, 0) / Math.max(1, stageSpec.weeks.length))
      return refineStageToWeeks({
        stage, brief, confirmedSubjects, weakSubjects: input.weakSubjects.filter(Boolean),
        targetType: input.targetType, weeklyTargetMinutes, subjectMix: stageSpec.subjectMix, phase: stageSpec.phase,
      })
    }))
    refineResults.forEach((result, index) => {
      if (result.status === 'fulfilled' && result.value.length > 0) {
        ranges[index].weekVariants = result.value
      } else {
        const reason = result.status === 'rejected' ? (result.reason as Error)?.message : '细化结果为空'
        console.warn(`[planning] 阶段「${ranges[index].name}」细化失败,回退知识库排课:`, reason)
      }
    })
  } else {
    const settledStages = await Promise.allSettled(ranges.map((_, index) => refineOneStage(index, draftSpec)))
    settledStages.forEach((result, index) => {
      if (result.status === 'fulfilled' && result.value.some(variant => variant.length > 0)) {
        ranges[index].weekVariants = result.value
      } else {
        const reason = result.status === 'rejected' ? (result.reason as Error)?.message : '细化结果为空'
        console.warn(`[planning] 阶段「${ranges[index].name}」细化失败,回退知识库排课:`, reason)
      }
    })
  }
```

`rebuild()` 里的 `buildPlanSpec({...})` 加一行 `syllabus,`（与 `budget: input.budget ?? null,` 并列）。

- [ ] **Step 3: 修复循环里按同一分支重写阶段**

把 critic 修复循环里的 `const refined = await Promise.allSettled(fixIndexes.map(async index => {...refineStageToWeeks...}))` 内部替换为：

```ts
      const hint = [
        repairHintForStage(verification, index),
        ...verdict.issues.filter(issue => (issue.stage ?? 0) - 1 === index).map(issue => `- ${issue.fix}`),
      ].filter(Boolean).join('\n')
      const fallbackHint = hint || verdict.summary || '请提升这一阶段的递进与任务具体度'
      const variants = syllabus
        ? await refineOneStage(index, spec, fallbackHint)
        : await refineStageToWeeks({
          stage: ranges[index],
          brief,
          confirmedSubjects,
          weakSubjects: input.weakSubjects.filter(Boolean),
          targetType: input.targetType,
          weeklyTargetMinutes: Math.round(
            spec.stages[index].weeks.reduce((sum, week) => sum + week.targetMinutes, 0) / Math.max(1, spec.stages[index].weeks.length)),
          subjectMix: spec.stages[index].subjectMix,
          phase: spec.stages[index].phase,
          repairHint: fallbackHint,
        })
      return { index, variants }
```

- [ ] **Step 4: 让章节漏排进入修复轮**

`actionable` 的 code 列表末尾加 `'CHAPTER_MISSING'`：

```ts
    const actionable = verification.issues.some(issue => issue.severity === 'error'
      || ['WEEK_PATTERN', 'MISSING_SUBJECT', 'SUBJECT_MIX', 'TASK_TOO_LONG', 'DUPLICATE_TITLE', 'SYLLABUS_THIN', 'CHAPTER_MISSING'].includes(issue.code))
```

- [ ] **Step 5: 验证**

Run: `cd server && npm run typecheck && npm test`
Expected: 全绿（`aiGenerator` 无单测，行为由 Task 11 的 e2e 验收；开关关闭路径与原代码逐段一致，`service.test.ts` 用 mock ai 不触及本文件内部）。

---

### Task 6: Prisma 落库与序列化（chapter / chapterId）

**Files:**
- Modify: `server/prisma/schema.prisma`（`model PlanItem` L297–318）
- Modify: `server/src/modules/planning/service.ts`（`serializePlan` L346–393、`buildPlan` 的 `planItem.createMany` L2878–2892）
- Test: `server/src/modules/planning/service.test.ts`

**Interfaces:**
- Consumes: `GeneratedItem.chapterId/chapterTitle/chapterKind/mastered`（Task 1/3）
- Produces: `PlanItem` 两个 nullable 列；`PublicPlan.items[]` 新增 `chapter: string | null`；导出 `chapterDisplay(chapterTitle, kind, mastered): string | null`

- [ ] **Step 1: 写失败测试（追加到 service.test.ts）**

```ts
import { chapterDisplay } from './service'

test('chapterDisplay: 章节标签按轮次拼接', () => {
  assert.equal(chapterDisplay('极限与连续', 'learn', false), '极限与连续 · 学习')
  assert.equal(chapterDisplay('极限与连续', 'learn', true), '极限与连续 · 回顾')
  assert.equal(chapterDisplay('极限计算专题', 'practice', false), '极限计算专题 · 练习')
  assert.equal(chapterDisplay('历年真题套卷', 'review', false), '历年真题套卷 · 复习')
  assert.equal(chapterDisplay(null, 'learn', false), null)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd server && node --import tsx --test "src/modules/planning/service.test.ts"`
Expected: FAIL（`chapterDisplay` 未导出）

- [ ] **Step 3: Prisma 模型**

`plan_items` 模型在 `locked` 之后加两列：

```prisma
  chapter   String?  @db.VarChar(64) // 展示串「章节名 · 轮次」；旧计划为空
  chapterId String?  @db.VarChar(64) // 章节 id，供完成率聚合；与展示串分开存
```

Run: `cd server && npm run db:generate`
Expected: Prisma Client 重新生成成功（本机不跑 db push）。

- [ ] **Step 4: service.ts 实现**

`serializePlan` 上方加导出函数：

```ts
/** 计划项展示用的章节标签：章节名 + 轮次（已掌握的 learn 轮叫「回顾」） */
export function chapterDisplay(chapterTitle?: string | null, kind?: string | null, mastered?: boolean): string | null {
  if (!chapterTitle) return null
  const round = kind === 'review' ? '复习' : kind === 'practice' ? '练习' : mastered ? '回顾' : '学习'
  return `${chapterTitle} · ${round}`
}
```

`buildPlan` 的 `tx.planItem.createMany({ data: generated.items.map(item => ({...})) })` 里，`startTime` 之后加：

```ts
            chapter: chapterDisplay(item.chapterTitle, item.chapterKind, item.mastered),
            chapterId: item.chapterId ?? null,
```

`serializePlan` 的 `items.map(...)` 里，`locked: i.locked === true,` 之后加：

```ts
      chapter: i.chapter ?? null,
```

（若 `PublicPlan` 对 items 元素有显式类型且缺该字段，typecheck 会指出来——在对应类型补 `chapter: string | null`。）

- [ ] **Step 5: 跑测试确认通过**

Run: `cd server && node --import tsx --test "src/modules/planning/service.test.ts"`
Expected: PASS（新增 1 个用例；其余用例不受影响，`chapter` null）

- [ ] **Step 6: 回归**

Run: `cd server && npm run typecheck && npm test`
Expected: 全绿。

---

### Task 7: 口径接口（masteredChapters 入参 + chapterOptions 出参）

**Files:**
- Modify: `server/src/modules/planning/schemas.ts`（`briefPatchSchema.examSubjects` L202–213）
- Modify: `server/src/modules/planning/service.ts`（`readBriefPayload` L1253–1272、`patchBrief` L1345–1398）
- Test: `server/src/modules/planning/service.test.ts`

**Interfaces:**
- Consumes: `PlanBrief.masteredChapters`（P1a Task 1）；`planKbEnabled`、`subjectPackFor`、`packChapterOptions`（P1a）
- Produces:
  - `BriefPatchInput.examSubjects[].masteredChapters?: string[]`
  - `getBrief()/patchBrief()` 返回体新增 `chapterOptions: Record<string, Array<{ id: string; title: string }>>`（只含有 learn 节点的章节——那些才是能被勾成「已掌握」的章节；开关关闭时 `{}`）

- [ ] **Step 1: 写失败测试（追加到 service.test.ts）**

```ts
test('brief: 已掌握章节随补丁保存；开关开启时返回 chapterOptions，关闭时为空', async () => {
  const fake = createFakeDb()
  await seedActivePlan(fake, USER, [{ day: 1, minutes: 60, subject: '英语一' }], { brief: qualityBrief() })
  const service = serviceWith(fake)
  const original = process.env.PLAN_KB_ENABLED
  process.env.PLAN_KB_ENABLED = 'true'
  try {
    const payload = await service.patchBrief(USER, {
      examSubjects: [{ name: '英语一', masteredChapters: ['english.words1', 'english.words1'] }],
    })
    assert.deepEqual(payload.brief.examSubjects[0].masteredChapters, ['english.words1'])
    const options = payload.chapterOptions['英语一']
    assert.ok(Array.isArray(options) && options.length >= 8) // P1a 终审后只返回带 learn 节点的章节：英语 = 8
    assert.equal(options[0].id, 'english.words1')
  } finally {
    if (original === undefined) delete process.env.PLAN_KB_ENABLED
    else process.env.PLAN_KB_ENABLED = original
  }

  const fake2 = createFakeDb()
  await seedActivePlan(fake2, USER, [{ day: 1, minutes: 60, subject: '英语一' }], { brief: qualityBrief() })
  const plain = await serviceWith(fake2).getBrief(USER)
  assert.deepEqual(plain.chapterOptions, {})
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd server && node --import tsx --test "src/modules/planning/service.test.ts"`
Expected: FAIL（schema 剥离 masteredChapters；`chapterOptions` 不存在）

- [ ] **Step 3: schema 放行**

`briefPatchSchema.examSubjects` 的元素对象在 `progress` 之后加：

```ts
    /** 已掌握章节（章节 id）；只来源于确认页勾选，未知 id 由 planner 忽略 */
    masteredChapters: z.array(z.string().trim().min(1).max(64)).max(200).nullish(),
```

- [ ] **Step 4: service 实现**

`service.ts` 顶部加 import：

```ts
import { packChapterOptions, subjectPackFor } from './knowledge/index'
import { planKbEnabled } from './knowledge/flags'
```

`patchBrief` 循环里，`if (patch.progress !== undefined) ...` 之后加：

```ts
        if (patch.masteredChapters !== undefined && patch.masteredChapters !== null) {
          subject.masteredChapters = [...new Set(patch.masteredChapters.map(id => String(id).trim()).filter(Boolean))].slice(0, 200)
        }
```

`readBriefPayload` 里，`const budget = buildPlanBudget(...)` 之后加：

```ts
    // 口径确认页的章节选项：只在开关开启且该科有内容包时返回（响应字段，不写回 brief）
    const chapterOptions = planKbEnabled()
      ? Object.fromEntries(brief.examSubjects.flatMap(subject => {
        const pack = subjectPackFor(row.targetType ?? '考研', subject.name)
        return pack ? [[subject.name, packChapterOptions(pack)]] : []
      }))
      : {}
```

返回对象（`warnings` 之后）加：

```ts
      chapterOptions,
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd server && node --import tsx --test "src/modules/planning/service.test.ts"`
Expected: PASS

- [ ] **Step 6: 全量回归**

Run: `cd server && npm run typecheck && npm test`
Expected: 全绿。

---

### Task 8: eval.ts 章节类指标

**Files:**
- Modify: `server/src/modules/planning/eval.ts`
- Test: `server/src/modules/planning/eval.test.ts`

**Interfaces:**
- Consumes: `SyllabusPlan`/`SyllabusUnit`（`./knowledge/syllabus`）；`GeneratedItem` 章节字段
- Produces:
  - `PlanMetrics` 新增 `chapterCoverage`、`chapterDrift`、`chapterTitleRatio`、`unitStretch { p50, p95 }`、`stretchRate`、`roundOverflowUnits`、`stretchSplitUnits`、`personalityTilt`
  - `chapterMetricsOf(syllabus, items, subjects): ChapterMetrics`（纯函数，测试直接调用）

- [ ] **Step 1: 写失败测试（追加到 eval.test.ts）**

```ts
import { chapterMetricsOf } from './eval'
import type { SyllabusPlan } from './knowledge/syllabus'

const syllabusFixture: SyllabusPlan = {
  subjects: [{
    subject: '数学',
    units: [
      { chapterIds: ['math.limit'], chapterTitles: ['极限与连续'], title: '极限与连续', kind: 'learn', estHours: 10, mastered: false, weekStart: '2026-01-05', weekEnd: '2026-01-11', minutes: 300 },
      { chapterIds: ['math.limit'], chapterTitles: ['极限与连续'], title: '极限与连续', kind: 'learn', estHours: 10, mastered: false, weekStart: '2026-01-12', weekEnd: '2026-01-18', minutes: 300 },
      { chapterIds: ['math.limit'], chapterTitles: ['极限与连续'], title: '极限计算专题', kind: 'practice', estHours: 10, mastered: false, weekStart: '2026-02-09', weekEnd: '2026-02-15', minutes: 1200 },
      { chapterIds: ['math.errors'], chapterTitles: ['高频错题回炉'], title: '高频错题回炉', kind: 'review', estHours: 10, mastered: true, weekStart: '2026-02-16', weekEnd: '2026-02-22', minutes: 100 },
    ],
  }],
  overflowUnits: 2,
  stretchSplitUnits: 1,
  mergedUnits: 0,
}

const itemsFixture = [
  { subject: '数学', title: '极限:教材精读 + 课后题 10 道', minutes: 300, chapterId: 'math.limit', chapterTitle: '极限与连续', chapterKind: 'learn' as const },
  { subject: '数学', title: '认真复习', minutes: 300 },
  { subject: '英语', title: '阅读精读', minutes: 200 },
]

test('chapterMetricsOf: 覆盖率 / 漂移 / 拉伸比 / 薄弱倾斜', () => {
  const metrics = chapterMetricsOf(syllabusFixture, itemsFixture, [{ name: '数学', weak: true }, { name: '英语', weak: false }])
  // 单元分钟 = 1900，已覆盖 300
  assert.equal(metrics.chapterCoverage, 0.16)
  // 有包科目总分钟 600，其中无章节 300
  assert.equal(metrics.chapterDrift, 0.5)
  // 同一单元两周切片合成 600 分钟 / 10h → stretch 1；练习 1200/10h → 2；回顾单元不参与
  assert.equal(metrics.unitStretch.p50, 1)
  assert.equal(metrics.unitStretch.p95, 2)
  assert.equal(metrics.stretchRate, 0)
  // 本 fixture 里带章节的任务只有 learn，practice/review 占比为 0
  assert.equal(metrics.personalityTilt, 0)
  // 无 syllabus 时给默认值
  const empty = chapterMetricsOf(null, itemsFixture, [])
  assert.equal(empty.chapterCoverage, 1)
  assert.equal(empty.chapterDrift, 0)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd server && node --import tsx --test "src/modules/planning/eval.test.ts"`
Expected: FAIL（`chapterMetricsOf` 不存在）

- [ ] **Step 3: 实现 eval.ts**

顶部加 import：

```ts
import type { SyllabusPlan, SyllabusUnit } from './knowledge/syllabus'
```

`PlanMetrics` 末尾加：

```ts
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
```

在 `evaluatePlan` 之前加：

```ts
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
  const unitsBySubject = new Map<string, SyllabusUnit[]>()
  for (const entry of syllabus.subjects) unitsBySubject.set(entry.subject, entry.units ?? [])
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
```

`evaluatePlan` 返回对象里（`titleSpecificity` 之后）加：

```ts
    ...chapterMetricsOf(spec.syllabus, plan.items, spec.subjects.map(subject => ({ name: subject.name, weak: subject.weak }))),
    roundOverflowUnits: spec.syllabus?.overflowUnits ?? 0,
    stretchSplitUnits: spec.syllabus?.stretchSplitUnits ?? 0,
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd server && node --import tsx --test "src/modules/planning/eval.test.ts"`
Expected: PASS（新增用例 + 原有样例评测）

- [ ] **Step 5: 全量回归**

Run: `cd server && npm run typecheck && npm test`
Expected: 全绿（P0 的 `PlanMetrics` 新增字段有默认值，旧快照字段不受影响）。

---

### Task 9: 客户端契约与口径确认页（已掌握章节选择器）

**Files:**
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/remote/Api.kt`（`PlanItemDto` L246、`PlanBriefResp` L540、`BriefSubjectPatch` L631、`BriefSubjectDto` L783）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanBriefSheet.kt`
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanErrors.kt`（`BriefSubjectEdit` L137、`briefPatchFromEdits` L144）
- Test: 编译验证（客户端无 UI 单测设施；行为在 Task 11 真机/模拟器验收）

**Interfaces:**
- Consumes: 服务端 Task 7 的 `chapterOptions` 与 `masteredChapters`
- Produces:
  - `ChapterOptionDto(id, title)`；`PlanItemDto.chapter: String?`；`PlanBriefResp.chapterOptions: Map<String, List<ChapterOptionDto>>`；`BriefSubjectDto.masteredChapters: List<String>`；`BriefSubjectPatch.masteredChapters: List<String>?`
  - `BriefSubjectEdit` 增加 `masteredChapters: List<String>`

- [ ] **Step 1: Api.kt 加字段与 DTO**

`PlanItemDto` 的 `locked` 之后加：

```kotlin
    /** 「章节名 · 轮次」小字标签；旧计划/无内容包时为 null */
    val chapter: String? = null
```

`PlanBriefResp` 的 `warnings` 之后加：

```kotlin
    /** 口径确认页的章节选项：按科目名给出（开关关闭或科目无内容包时为空） */
    val chapterOptions: Map<String, List<ChapterOptionDto>> = emptyMap(),
```

`BriefProfileDto` 上方加：

```kotlin
/** 口径确认页的章节选项：章节 id 与展示名 */
@Serializable
data class ChapterOptionDto(val id: String = "", val title: String = "")
```

`BriefSubjectDto` 的 `estimated` 之后加：

```kotlin
    /** 用户勾选的已掌握章节；与 progress 文字是两个概念，后者的说明见确认页 */
    val masteredChapters: List<String> = emptyList(),
```

`BriefSubjectPatch` 的 `progress` 之后加：

```kotlin
    val masteredChapters: List<String>? = null,
```

- [ ] **Step 2: PlanErrors.kt 的补丁构造**

`BriefSubjectEdit` 加字段：

```kotlin
internal data class BriefSubjectEdit(
    val remainingMinutes: Int,
    val milestoneDate: String,
    val estimated: Boolean,
    val masteredChapters: List<String>
)
```

`briefPatchFromEdits` 的对象构造加：

```kotlin
        masteredChapters = edit.masteredChapters.takeIf { it.toSet() != subject.masteredChapters.toSet() },
```

`takeIf` 条件改为：

```kotlin
    patch.takeIf {
        it.remainingMinutes != null || it.milestoneDate != null || it.estimated != null || it.masteredChapters != null
    }
```

- [ ] **Step 3: PlanBriefSheet 选择器**

新增 import：

```kotlin
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Checkbox
import androidx.compose.ui.window.Dialog
import com.yanzhong.app.data.remote.ChapterOptionDto
```

组件内（`estimatedFlags` 之后）加状态：

```kotlin
    val masteredBySubject = remember(brief) {
        mutableStateMapOf<String, List<String>>().apply {
            brief.examSubjects.forEach { put(it.name, it.masteredChapters) }
        }
    }
    var chapterPickerFor by remember { mutableStateOf<String?>(null) }
```

科目卡片里、里程碑 Row 之后加：

```kotlin
                val chapterOptions = resp.chapterOptions[subject.name].orEmpty()
                if (chapterOptions.isNotEmpty()) {
                    Spacer(Modifier.height(4.dp))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            masteredBySubject[subject.name].orEmpty().size.let { count ->
                                if (count == 0) "已掌握章节：未选择" else "已掌握章节：$count 个（不重学，只排复习）"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.weight(1f)
                        )
                        TextAction(text = "选择", onClick = { chapterPickerFor = subject.name })
                    }
                }
```

`PrimaryButton` 的 `edits` 构造里 `BriefSubjectEdit(...)` 加参数：

```kotlin
                        masteredChapters = masteredBySubject[subject.name].orEmpty(),
```

组件末尾（`datePickerFor?.let {...}` 之后）加站内弹层（不使用系统控件；字号走主题的 bodyMedium=16sp）：

```kotlin
    chapterPickerFor?.let { name ->
        val options = resp.chapterOptions[name].orEmpty()
        var draft by remember(name) { mutableStateOf(masteredBySubject[name].orEmpty().toSet()) }
        Dialog(onDismissRequest = { chapterPickerFor = null }) {
            AppCard {
                Text("${name} · 已掌握章节", style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.height(4.dp))
                Text(
                    "勾选的章节不再安排系统学习，只保留回顾、练习与复习。拿不准就少勾。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Spacer(Modifier.height(8.dp))
                LazyColumn(Modifier.heightIn(max = 320.dp)) {
                    items(options, key = { it.id }) { option ->
                        val checked = option.id in draft
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable {
                                draft = if (checked) draft - option.id else draft + option.id
                            },
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Checkbox(checked = checked, onCheckedChange = {
                                draft = if (checked) draft - option.id else draft + option.id
                            })
                            Spacer(Modifier.width(8.dp))
                            Text(option.title, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextAction(text = "取消", onClick = { chapterPickerFor = null })
                    TextAction(
                        text = "确定",
                        onClick = {
                            masteredBySubject[name] = options.map { it.id }.filter { it in draft }
                            chapterPickerFor = null
                        }
                    )
                }
            }
        }
    }
```

- [ ] **Step 4: 编译验证**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin`
Expected: BUILD SUCCESSFUL。

---

### Task 10: 客户端任务行章节标签（计划页）

**Files:**
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanScreen.kt`（`AgendaTaskRow` L693–768）

**Interfaces:**
- Consumes: `PlanItemDto.chapter`（Task 9）
- Produces: 计划页任务行标题下方一行小字标签

- [ ] **Step 1: 加标签**

`AgendaTaskRow` 里标题 Row 之后、`Spacer(Modifier.height(2.dp))` 之前插入：

```kotlin
            item.chapter?.let { chapter ->
                Text(
                    chapter,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.tertiary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
```

- [ ] **Step 2: 编译验证**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin`
Expected: BUILD SUCCESSFUL。

（首页每日清单走本地 `TaskEntity` 投影，本章节标签 P1 不在首页展示——首页要加需给 Room 加列与迁移，列入后续版本，避免 P1 扩大风险面。）

---

### Task 11: e2e 扩展与 P1 验收

**Files:**
- Modify: `server/scripts/eval-profiles/types.ts`（fixture schema 与 materialize）
- Modify: `server/scripts/eval-profiles/kaoyan.ts`（考研-180 加已掌握章节）
- Modify: `server/scripts/eval-plan-e2e.ts`（快照里加章节指标）

**Interfaces:**
- Consumes: P0 的 runner；Task 8 的指标
- Produces: `EvalFixture.masteredChapters`；快照含章节类指标；P1 验收对比数据

- [ ] **Step 1: fixture 支持已掌握章节**

`types.ts` 的 `fixtureSchema` 加：

```ts
  /** P1 生效：科目名 → 已掌握章节 id；P0 代码不认识该字段，会自动忽略 */
  masteredChapters: z.record(z.string(), z.array(z.string())).default({}),
```

`MaterializedFixture.brief.examSubjects` 元素类型加 `masteredChapters: string[]`；`materializeFixture` 的逐科映射加：

```ts
        masteredChapters: fixture.masteredChapters[subject.name] ?? [],
```

- [ ] **Step 2: 考研-180 勾选已掌握章节**

`kaoyan.ts` 的 `考研-180-四科` 里加：

```ts
    masteredChapters: { 数学一: ['math.limit', 'math.diff', 'math.series'] },
```

- [ ] **Step 3: 快照加章节指标**

`eval-plan-e2e.ts` 的 `metrics` 汇总对象里加：

```ts
        chapterCoverage: summarize(fixture.runs.map(run => run.metrics.chapterCoverage)),
        chapterDrift: summarize(fixture.runs.map(run => run.metrics.chapterDrift)),
        chapterTitleRatio: summarize(fixture.runs.map(run => run.metrics.chapterTitleRatio)),
        stretchP50: summarize(fixture.runs.map(run => run.metrics.unitStretch.p50)),
        stretchP95: summarize(fixture.runs.map(run => run.metrics.unitStretch.p95)),
        stretchRate: summarize(fixture.runs.map(run => run.metrics.stretchRate)),
        roundOverflowUnits: summarize(fixture.runs.map(run => run.metrics.roundOverflowUnits)),
        stretchSplitUnits: summarize(fixture.runs.map(run => run.metrics.stretchSplitUnits)),
        personalityTilt: summarize(fixture.runs.map(run => run.metrics.personalityTilt)),
```

- [ ] **Step 4: 无 key 验证 + 全量回归**

Run: `cd server && npx tsx scripts/eval-plan-e2e.ts --list && npm run typecheck && npm test`
Expected: 6 行清单；服务端全绿。

- [ ] **Step 5: P1 端到端验收（真实 LLM，手动）**

确保 shell 带 `LLM_BASE_URL/LLM_API_KEY/LLM_MODEL`（不要回显 key），然后：

Run: `cd server && PLAN_KB_ENABLED=true npx tsx scripts/eval-plan-e2e.ts --runs 2 --out ../docs/superpowers/evals/2026-12-10-p1.json`
Expected: `failures` 为空。对照 `docs/superpowers/evals/2026-12-10-baseline.json` 检查（spec §13 P1 验收口径）：
- 有内容包的 fixture：`chapterCoverage ≥ 0.95`、`chapterDrift ≤ 0.01`、`chapterTitleRatio ≥ 0.9`；`stretchP95 ≤ 2`、`stretchRate ≤ 0.05`；
- `repeatedWeeks = 0`、`errorCount = 0`、`utilization` 与基线差 ≤ 10%；
- 考研-180 的已掌握章节在计划里呈现为「回顾」任务，且这些章节的 learn 分钟明显低于未掌握章节（抽样看任务标题与时长）；
- 无包类型（专升本/法考/其他）如需验证，用 `PLAN_KB_ENABLED=false` 再跑一条对照，指标应与基线一致。
若未达标：先看 `issuesByCode`（CHAPTER_MISSING 集中出现说明细化轮没按清单写），调整 `refineStage.ts` 提示词或块大小（`MAX_BLOCK_WEEKS`），不要放宽验收阈值。

- [ ] **Step 6: 客户端冒烟（模拟器）**

用 `F:\AndroidSDK` + Pixel_6a 启动 App（登录 QA 号），按 `requestGeneration → 口径确认页 → 勾选已掌握章节 → 生成` 走一遍；确认计划页任务行出现「章节名 · 轮次」小字标签，旧计划不显示（chapter 为 null）。
（接口需指向本地/测试服务端，且 `PLAN_KB_ENABLED=true`。）

---

## Self-Review（作者自查记录）

- 覆盖 spec §8.1（≤8 周分块、变体与周 1:1、混合情形校验只对有包科目）、§8.2（周单元清单进 prompt、CHAPTER_MISSING/DRIFT、按失败周块重跑——P1 的块级修复由 `refineOneStage` 以块粒度重跑实现、drift 指标在 eval）、§8.3（chapter/chapterId、DTO、客户端标签）、§8.4（masteredChapters、chapterOptions、哈希非空才参与、旧客户端兼容）、§9.2（新指标）、§12（开关默认关闭、旧客户端忽略新字段）、§13 P1 的接线与验收。
- 有意偏差（已在 Global Constraints 声明）：`topicsForSubject` 派生迁移到 P2；漂移任务的编译期丢弃不做（指标 + 修复轮替代）；首页每日清单不显示章节标签（需 Room 迁移，后续版本）。
- 类型一致性：`AiWeekTask`（Task 1）→ `SpecTask`/`GeneratedItem`（Task 3）→ `PlanItem.chapter/chapterId`（Task 6）→ `PlanItemDto.chapter`（Task 9）条链路字段名逐级对应；`RefineWeekUnit` 与 `SyllabusUnit` 经 `refineBlocks.blockWeekUnits` 转换，`chapterSets` 与周序对齐。
- 风险：`aiGenerator` 无单测，回归依赖 `npm test`（mock ai 的 service 测试）+ Task 11 的 e2e；开关关闭路径与原实现逐段一致是本计划的第一优先约束。