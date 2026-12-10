# 计划质量 P1a：内容包与 Syllabus Planner Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付「章节 × 轮次」内容包（考研、考公首发）与确定性 Syllabus Planner（章节 → 三轮回合 → 周 → 分钟），全部是纯函数与数据，不进生成链路，可独立测试。

**Architecture:** 新目录 `server/src/modules/planning/knowledge/`。`types.ts` 定义节点模型；`index.ts` 是注册表（zod 级校验、科目别名对齐、章节拓扑序）；`kaoyan.ts`/`kaogong.ts` 是内容包（由现有 playbook 分阶段 topics 升级而来）；`rounds.ts` 负责单科的三轮分钟分配、拉伸比拆分/合并；`syllabus.ts` 负责把单元切进真实周并处理跨阶段溢出；`flags.ts` 提供 `PLAN_KB_ENABLED`（默认 false）。本计划不改 `aiGenerator.ts`/`planSpec.ts`/`service.ts`——接线在 P1b。

**Tech Stack:** TypeScript 5.7、node:test、tsx（无新增依赖）。

**Spec:** `docs/superpowers/specs/2026-12-10-plan-quality-knowledge-base-design.md`（§5 内容包、§6 Syllabus Planner、§12 开关、§13 P1）

## Global Constraints

- 仓库约定：只在 main 上改；**不建分支、不 commit、不 push**；提交与发布由用户单独批准。
- 所有新代码在 `PLAN_KB_ENABLED` 之外也必须可导入、可测试；本计划不读该开关（接线在 P1b）。
- 服务端测试：`cd server && node --import tsx --test "<文件>"`；全量 `npm test`；类型 `npm run typecheck`。
- 章节 id 一律小写点分（如 `math.limit`）、节点 id 为 `章节.轮次`（如 `math.limit.learn`）；`title ≤ 32 字`。
- 内容包校验失败只跳过该包并 `console.warn`，不能让进程起不来（spec §5）。
- 两处有意的 spec 偏差，P1 执行时按本计划为准：(1) `topicsForSubject` 的派生迁移推迟到 P2 与 `search_chapters` 一起做——P1 的有包科目由 syllabus 单元驱动周内容，playbook topics 只留在无包/兜底路径；(2) 申论首版 16 个节点，低于 spec 的 20 下限是故意的——题型本身比行测少，硬凑只会制造空章节。

## File Structure

- 修改 `server/src/modules/planning/document.ts`、`planBudget.ts` — `PlanBrief.masteredChapters` 类型/规整/合并/哈希。
- 新增 `server/src/modules/planning/knowledge/types.ts` — `ChapterKind`/`ChapterNode`/`SubjectPack`/`ExamPack`。
- 新增 `server/src/modules/planning/knowledge/index.ts` — 注册表：`validatePack`、`packForTarget`、`subjectPackFor`、`orderedChapterIds`、`chapterTitleOf`、`packChapterOptions`、`nodeOf`、`registeredPacks`。
- 新增 `server/src/modules/planning/knowledge/kaoyan.ts`、`kaogong.ts` — 首发内容包。
- 新增 `server/src/modules/planning/knowledge/rounds.ts` — `distributeMinutes`、`planRoundUnits`（总量守恒 / 配比 / 已掌握降权 / 拉伸比拆分与合并）。
- 新增 `server/src/modules/planning/knowledge/syllabus.ts` — `buildSyllabusPlan`（周切分、跨阶段溢出、公共类型）。
- 新增 `server/src/modules/planning/knowledge/flags.ts` — `planKbEnabled()`。
- 测试：`knowledge/index.test.ts`、`knowledge/rounds.test.ts`、`knowledge/syllabus.test.ts`、`knowledge/flags.test.ts`，以及 `document.test.ts`、`planBudget.test.ts` 增补。

---

### Task 1: PlanBrief 增加 masteredChapters（类型 / 规整 / 合并 / 哈希稳定）

**Files:**
- Modify: `server/src/modules/planning/document.ts`（接口 `PlanBrief` 约 L126；`normalizeBrief` 约 L392；`mergeBrief` 约 L432–447）
- Modify: `server/src/modules/planning/planBudget.ts`（`canonicalBrief` 约 L170–197）
- Test: `server/src/modules/planning/document.test.ts`、`server/src/modules/planning/planBudget.test.ts`

**Interfaces:**
- Consumes: 无
- Produces: `PlanBrief['examSubjects'][number]['masteredChapters']?: string[]`（章节 id，最多 200 个、去重、单个 ≤64 字符）。后续任务（P1b 的 patchBrief/接口、本计划的 syllabus）都读这个字段。

- [ ] **Step 1: 写失败测试**

在 `server/src/modules/planning/document.test.ts` 末尾追加（若已 import 过 `normalizeBrief`/`mergeBrief`，不要再 import 一次）：

```ts
import { normalizeBrief, mergeBrief } from './document'

test('normalizeBrief: 保留并清洗 masteredChapters', () => {
  const brief = normalizeBrief({
    examSubjects: [{ name: '数学', masteredChapters: ['math.limit', 'math.limit', '', 42, 'x'.repeat(80)] }],
  })
  assert.deepEqual(brief.examSubjects[0].masteredChapters, ['math.limit', 'x'.repeat(64)])
})

test('mergeBrief: 面谈合并不会覆盖用户勾选的已掌握章节', () => {
  const base = normalizeBrief({ examSubjects: [{ name: '数学', masteredChapters: ['math.limit'] }] })
  const merged = mergeBrief(base, normalizeBrief({ examSubjects: [{ name: '数学', progress: '新进度' }] }))
  assert.deepEqual(merged.examSubjects[0].masteredChapters, ['math.limit'])
  assert.equal(merged.examSubjects[0].progress, '新进度')
})
```

在 `server/src/modules/planning/planBudget.test.ts` 末尾追加（该文件已有 `brief()`/`subject()` 辅助函数）：

```ts
test('briefHash: 空 masteredChapters 不改变哈希，非空才参与且与顺序无关', () => {
  const base = brief()
  const empty = { ...base, examSubjects: [subject({ masteredChapters: [] })] }
  assert.equal(briefHash(base, '2026-11-13'), briefHash(empty, '2026-11-13'))

  const withOne = { ...base, examSubjects: [subject({ masteredChapters: ['math.limit'] })] }
  assert.notEqual(briefHash(base, '2026-11-13'), briefHash(withOne, '2026-11-13'))

  const reordered = { ...base, examSubjects: [subject({ masteredChapters: ['math.diff', 'math.limit'] })] }
  const sorted = { ...base, examSubjects: [subject({ masteredChapters: ['math.limit', 'math.diff'] })] }
  assert.equal(briefHash(reordered, '2026-11-13'), briefHash(sorted, '2026-11-13'))
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd server && node --import tsx --test "src/modules/planning/document.test.ts" && node --import tsx --test "src/modules/planning/planBudget.test.ts"`
Expected: FAIL（`masteredChapters` 为 undefined；哈希相等断言失败）

- [ ] **Step 3: 实现**

`document.ts` 的 `PlanBrief` 接口里，给 `examSubjects` 元素类型末尾加字段：

```ts
  /** 用户勾选的已掌握章节（章节 id）；只影响排期，面谈文字进度不写这里 */
  masteredChapters?: string[]
```

`normalizeBrief` 的 `examSubjects.map(...)` 对象里、`estimated: item?.estimated === true,` 之后加：

```ts
      masteredChapters: [...new Set((Array.isArray(item?.masteredChapters) ? item.masteredChapters : [])
        .map((id: unknown) => str(id, 64)).filter(Boolean))].slice(0, 200),
```

`mergeBrief` 的 `subjects.set(subject.name, {...})` 对象里加（面谈只补画像，不碰用户勾选）：

```ts
      masteredChapters: prev?.masteredChapters ?? [],
```

`planBudget.ts` 的 `canonicalBrief` 里，逐科对象中 `estimated: subject.estimated,` 之后加：

```ts
        // 空数组不写进哈希：否则所有旧口径的 briefHash 都会变（同 termWeekOneStart 的坑）
        ...(subject.masteredChapters?.length
          ? { masteredChapters: [...subject.masteredChapters].sort() }
          : {}),
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd server && node --import tsx --test "src/modules/planning/document.test.ts" && node --import tsx --test "src/modules/planning/planBudget.test.ts"`
Expected: PASS（含新增 3 个用例）

- [ ] **Step 5: 全量回归**

Run: `cd server && npm run typecheck && npm test`
Expected: 全绿（新增字段可选，旧测试与旧口径哈希不受影响）。

---

### Task 2: knowledge/types.ts 与注册表（校验 / 别名 / 章节先后）

**Files:**
- Create: `server/src/modules/planning/knowledge/types.ts`
- Create: `server/src/modules/planning/knowledge/index.ts`
- Test: `server/src/modules/planning/knowledge/index.test.ts`

**Interfaces:**
- Consumes: `./types`（本任务内创建）；真实内容包在 Task 3/4 落地，本任务先建空包占位
- Produces:
  - `ChapterKind = 'learn' | 'practice' | 'review'`
  - `ChapterNode { id, chapter, title, estHours, kind, prereq? }`
  - `SubjectPack { name, aliases, chapters, resources }`、`ExamPack { targetType, version, subjects }`
  - `validatePack(pack): string[]`、`registeredPacks(): ExamPack[]`
  - `packForTarget(targetType): ExamPack | null`、`subjectPackFor(targetType, subjectName): SubjectPack | null`
  - `orderedChapterIds(pack): string[]`、`chapterTitleOf(pack, chapterId): string`
  - `packChapterOptions(pack): Array<{ id: string; title: string }>`、`nodeOf(pack, chapterId, kind): ChapterNode | null`

- [ ] **Step 1a: 先建两个空包占位文件（Task 3/4 填充内容）**

```ts
// server/src/modules/planning/knowledge/kaoyan.ts
import type { ExamPack } from './types'

export const kaoyanPack: ExamPack = { targetType: '考研', version: 1, subjects: [] }
```

```ts
// server/src/modules/planning/knowledge/kaogong.ts
import type { ExamPack } from './types'

export const kaogongPack: ExamPack = { targetType: '考公', version: 1, subjects: [] }
```

（空包在注册表中会被 `validatePack` 以「没有科目包」跳过并告警——这正是 spec 要求的降级行为；Task 3/4 填入内容后校验转为通过。）

- [ ] **Step 1b: 写失败测试**

```ts
// server/src/modules/planning/knowledge/index.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { chapterTitleOf, nodeOf, orderedChapterIds, packChapterOptions, validatePack } from './index'
import type { ExamPack, SubjectPack } from './types'

function testPack(): ExamPack {
  return {
    targetType: '考研',
    version: 1,
    subjects: [{
      name: '测试数学',
      aliases: ['数学'],
      resources: [],
      chapters: [
        { id: 'm.b.learn', chapter: 'm.b', title: '章节B', estHours: 10, kind: 'learn', prereq: 'm.a' },
        { id: 'm.a.learn', chapter: 'm.a', title: '章节A', estHours: 10, kind: 'learn' },
        { id: 'm.a.practice', chapter: 'm.a', title: 'A专题', estHours: 5, kind: 'practice' },
        { id: 'm.papers.review', chapter: 'm.papers', title: '真题套卷', estHours: 5, kind: 'review' },
      ],
    }],
  }
}

function subject(pack: ExamPack): SubjectPack {
  return pack.subjects[0]
}

test('validatePack: 合法包零错误；重复 id、同章节同轮、坏 prereq、成环都会报错', () => {
  assert.deepEqual(validatePack(testPack()), [])

  const duplicate = testPack()
  duplicate.subjects[0].chapters.push({ id: 'm.a.learn', chapter: 'm.a', title: '重复', estHours: 1, kind: 'learn' })
  assert.ok(validatePack(duplicate).some(error => error.includes('重复节点 id')))

  const sameKind = testPack()
  sameKind.subjects[0].chapters.push({ id: 'm.a.learn2', chapter: 'm.a', title: '第二轮学', estHours: 1, kind: 'learn' })
  assert.ok(validatePack(sameKind).some(error => error.includes('同一章节同一轮次')))

  const badPrereq = testPack()
  badPrereq.subjects[0].chapters[0].prereq = '不存在'
  assert.ok(validatePack(badPrereq).some(error => error.includes('prereq')))

  const cycle = testPack()
  cycle.subjects[0].chapters[1].prereq = 'm.b'
  assert.ok(validatePack(cycle).some(error => error.includes('成环')))
})

test('orderedChapterIds: 按 prereq 拓扑序，而不是声明顺序', () => {
  assert.deepEqual(orderedChapterIds(subject(testPack())), ['m.a', 'm.b', 'm.papers'])
  assert.deepEqual(packChapterOptions(subject(testPack())), [
    { id: 'm.a', title: '章节A' },
    { id: 'm.b', title: '章节B' },
    { id: 'm.papers', title: '真题套卷' },
  ])
  assert.equal(chapterTitleOf(subject(testPack()), 'm.b'), '章节B')
  assert.equal(nodeOf(subject(testPack()), 'm.a', 'practice')?.title, 'A专题')
})
```

（真实内容包的注册表断言在 Task 3/4 的测试里加；本任务不依赖包内容。）

- [ ] **Step 2: 跑测试确认失败**

Run: `cd server && node --import tsx --test "src/modules/planning/knowledge/index.test.ts"`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 types.ts**

```ts
// server/src/modules/planning/knowledge/types.ts
export type ChapterKind = 'learn' | 'practice' | 'review'

/**
 * 一个节点 = 一个章节在某一轮（学 / 练 / 复习）的安排。
 * 同一章节的第二轮不是把同一个节点再排一遍，而是另一个节点，两者共用 chapter。
 */
export type ChapterNode = {
  /** 稳定 id：章节 + 轮次，如 'math.limit.learn'；同一考试类型内唯一 */
  id: string
  /** 所属章节 id，如 'math.limit'；口径「已掌握章节」勾选的就是它 */
  chapter: string
  /** 本轮专题名，≤ 32 字，如 '极限计算专题' */
  title: string
  /** 本轮预估学时（权重，不是承诺值） */
  estHours: number
  kind: ChapterKind
  /** 先修章节 id；只在 learn 轮节点上声明 */
  prereq?: string
}

export type SubjectPack = {
  name: string
  /** 科目名对齐用别名，规则与 playbookForSubject 一致 */
  aliases: string[]
  chapters: ChapterNode[]
  resources: Array<{ category: '教材' | '课程' | '习题' | '真题' | '工具'; use: string }>
}

export type ExamPack = {
  targetType: '考研' | '考公'
  version: number
  subjects: SubjectPack[]
}
```

- [ ] **Step 4: 实现 index.ts**

```ts
// server/src/modules/planning/knowledge/index.ts
import type { ChapterKind, ChapterNode, ExamPack, SubjectPack } from './types'
import { kaoyanPack } from './kaoyan'
import { kaogongPack } from './kaogong'

export const CHAPTER_KINDS: ChapterKind[] = ['learn', 'practice', 'review']
export const MAX_CHAPTER_TITLE = 32

function findCycle(byChapter: Map<string, ChapterNode>): string | null {
  const state = new Map<string, 1 | 2>()
  const visit = (chapter: string, trail: string[]): string | null => {
    const status = state.get(chapter)
    if (status === 1) return [...trail, chapter].join(' → ')
    if (status === 2) return null
    state.set(chapter, 1)
    const prereq = byChapter.get(chapter)?.prereq
    if (prereq) {
      const hit = visit(prereq, [...trail, chapter])
      if (hit) return hit
    }
    state.set(chapter, 2)
    return null
  }
  for (const chapter of byChapter.keys()) {
    const hit = visit(chapter, [])
    if (hit) return hit
  }
  return null
}

/** 单个内容包的结构校验；返回空数组表示通过 */
export function validatePack(pack: ExamPack): string[] {
  const errors: string[] = []
  if (!pack.subjects.length) errors.push(`${pack.targetType}: 没有科目包`)
  for (const subject of pack.subjects) {
    if (!subject.chapters.length) {
      errors.push(`${pack.targetType}/${subject.name}: 没有节点`)
      continue
    }
    const ids = new Set<string>()
    const chapterKinds = new Set<string>()
    for (const node of subject.chapters) {
      if (ids.has(node.id)) errors.push(`重复节点 id ${node.id}`)
      ids.add(node.id)
      if (!Number.isFinite(node.estHours) || node.estHours <= 0) errors.push(`${node.id}: estHours 必须 > 0`)
      if (!node.title || node.title.length > MAX_CHAPTER_TITLE) errors.push(`${node.id}: title 需在 1..32 字`)
      if (!node.chapter) errors.push(`${node.id}: 缺 chapter`)
      if (!CHAPTER_KINDS.includes(node.kind)) errors.push(`${node.id}: 非法 kind ${node.kind}`)
      const key = `${node.chapter}|${node.kind}`
      if (chapterKinds.has(key)) errors.push(`${node.id}: 同一章节同一轮次只能有一个节点`)
      chapterKinds.add(key)
    }
    const byChapter = new Map<string, ChapterNode>()
    for (const node of subject.chapters) {
      if (node.kind === 'learn' && !byChapter.has(node.chapter)) byChapter.set(node.chapter, node)
    }
    for (const node of subject.chapters) {
      if (node.prereq && !subject.chapters.some(item => item.chapter === node.prereq)) {
        errors.push(`${node.id}: prereq ${node.prereq} 不存在`)
      }
    }
    const cycle = findCycle(byChapter)
    if (cycle) errors.push(`章节先修成环: ${cycle}`)
  }
  return errors
}

function loadPacks(packs: ExamPack[]): ExamPack[] {
  const valid: ExamPack[] = []
  for (const pack of packs) {
    const errors = validatePack(pack)
    if (errors.length) {
      console.warn(`[planning] 内容包 ${pack.targetType} v${pack.version} 校验失败，已跳过: ${errors.slice(0, 8).join('; ')}`)
      continue
    }
    valid.push(pack)
  }
  return valid
}

const PACKS = loadPacks([kaoyanPack, kaogongPack])

export function registeredPacks(): ExamPack[] {
  return [...PACKS]
}

export function packForTarget(targetType: string): ExamPack | null {
  return PACKS.find(pack => pack.targetType === targetType) ?? null
}

const canon = (value: string) => value.replace(/\s+/g, '').toLowerCase()

/** 科目名 → 科目包：精确别名优先，其次互相包含取最长命中（与 playbookForSubject 同规则） */
export function subjectPackFor(targetType: string, subjectName: string): SubjectPack | null {
  const pack = packForTarget(targetType)
  if (!pack) return null
  const key = canon(subjectName)
  if (!key) return null
  const exact = pack.subjects.find(subject => canon(subject.name) === key
    || subject.aliases.some(alias => canon(alias) === key))
  if (exact) return exact
  const hits = pack.subjects.filter(subject => [subject.name, ...subject.aliases].some(name => {
    const alias = canon(name)
    return alias.length > 0 && (key.includes(alias) || alias.includes(key))
  }))
  if (hits.length === 0) return null
  return hits.sort((a, b) => b.name.length - a.name.length)[0]
}

/** 章节先后：learn 节点的 prereq 拓扑序；同层按声明顺序，结果唯一 */
export function orderedChapterIds(pack: SubjectPack): string[] {
  const declared: string[] = []
  for (const node of pack.chapters) if (!declared.includes(node.chapter)) declared.push(node.chapter)
  const prereqOf = new Map<string, string>()
  for (const node of pack.chapters) {
    if (node.kind === 'learn' && node.prereq && !prereqOf.has(node.chapter)) prereqOf.set(node.chapter, node.prereq)
  }
  const emitted = new Set<string>()
  const order: string[] = []
  let progressed = true
  while (order.length < declared.length && progressed) {
    progressed = false
    for (const chapter of declared) {
      if (emitted.has(chapter)) continue
      const prereq = prereqOf.get(chapter)
      if (prereq && !emitted.has(prereq)) continue
      order.push(chapter)
      emitted.add(chapter)
      progressed = true
    }
  }
  for (const chapter of declared) if (!emitted.has(chapter)) order.push(chapter)
  return order
}

/** 章节标题：learn 节点名优先，其次该章节任一节点名 */
export function chapterTitleOf(pack: SubjectPack, chapterId: string): string {
  const learn = pack.chapters.find(node => node.chapter === chapterId && node.kind === 'learn')
  return learn?.title ?? pack.chapters.find(node => node.chapter === chapterId)?.title ?? chapterId
}

/** 口径确认页的章节选项（按章节先后） */
export function packChapterOptions(pack: SubjectPack): Array<{ id: string; title: string }> {
  return orderedChapterIds(pack).map(id => ({ id, title: chapterTitleOf(pack, id) }))
}

export function nodeOf(pack: SubjectPack, chapterId: string, kind: ChapterKind): ChapterNode | null {
  return pack.chapters.find(node => node.chapter === chapterId && node.kind === kind) ?? null
}
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd server && node --import tsx --test "src/modules/planning/knowledge/index.test.ts"`
Expected: PASS（2 个用例；Task 2 阶段两个包还是空的，stderr 里会有两条「内容包校验失败，已跳过」的告警，属于预期）

- [ ] **Step 6: 类型检查**

Run: `cd server && npm run typecheck`
Expected: 通过。

---

### Task 3: 考研内容包（数学 / 英语 / 政治 / 408）

**Files:**
- Modify: `server/src/modules/planning/knowledge/kaoyan.ts`（替换 Task 2 的空占位）
- Test: `server/src/modules/planning/knowledge/index.test.ts`（追加真实包断言）

**Interfaces:**
- Consumes: `ChapterNode`/`ExamPack`（`./types`）；`validatePack`/`packForTarget`/`subjectPackFor`/`packChapterOptions`（`./index`）
- Produces: `kaoyanPack: ExamPack`（数学 29 节点、英语 21、政治 20、408 29；专业课不建树）

**内容来源：** 节点由 `playbooks.ts` 现有分阶段 topics 升级而来（foundation→learn、strengthen→practice、sprint→review，同名专题归到同一 chapter）；`estHours` 是首版人工估算，正式值靠 P1b 的 `unitStretch`/`stretchSplitRate` 评测反推修正。

- [ ] **Step 1: 写失败测试（追加到 index.test.ts）**

```ts
import { kaoyanPack } from './kaoyan'
import { packForTarget, subjectPackFor } from './index'

test('考研内容包：结构合法、科目别名命中、数学章节可枚举', () => {
  assert.deepEqual(validatePack(kaoyanPack), [])
  assert.equal(packForTarget('考研')?.targetType, '考研')
  assert.equal(subjectPackFor('考研', '数学二')?.name, '考研数学')
  assert.equal(subjectPackFor('考研', '英语(二)')?.name, '考研英语')
  assert.equal(subjectPackFor('考研', '思想政治')?.name, '考研政治')
  assert.equal(subjectPackFor('考研', '计算机统考')?.name, '计算机 408')
  assert.equal(subjectPackFor('考研', '教育学'), null)
  const math = subjectPackFor('考研', '数学一')
  assert.ok(math)
  assert.ok(packChapterOptions(math).length >= 20)
  const chapters = packChapterOptions(math).map(option => option.id)
  assert.ok(chapters.indexOf('math.limit') < chapters.indexOf('math.diff'), '极限应先于微分学')
})
```

注意：测试文件顶部的 import 已存在 `validatePack`/`packChapterOptions`；新增的 import 行合并进现有那一行，避免重复。

- [ ] **Step 2: 跑测试确认失败**

Run: `cd server && node --import tsx --test "src/modules/planning/knowledge/index.test.ts"`
Expected: FAIL（考研包为空，`validatePack` 返回「没有科目包」）

- [ ] **Step 3: 实现 kaoyan.ts**

```ts
// server/src/modules/planning/knowledge/kaoyan.ts
import type { ChapterNode, ExamPack, SubjectPack } from './types'

const learn = (chapter: string, title: string, estHours: number, prereq?: string): ChapterNode =>
  ({ id: `${chapter}.learn`, chapter, title, estHours, kind: 'learn', ...(prereq ? { prereq } : {}) })
const practice = (chapter: string, title: string, estHours: number): ChapterNode =>
  ({ id: `${chapter}.practice`, chapter, title, estHours, kind: 'practice' })
const review = (chapter: string, title: string, estHours: number): ChapterNode =>
  ({ id: `${chapter}.review`, chapter, title, estHours, kind: 'review' })

/** 类别级资源清单：不写品牌名，措辞由细化轮结合考生已确认资料落地 */
const RESOURCES: SubjectPack['resources'] = [
  { category: '教材', use: '基础期按章节精读，标注不熟章节' },
  { category: '习题', use: '基础期配套、强化期二刷错题' },
  { category: '真题', use: '强化后期按套限时，冲刺期二刷' },
  { category: '工具', use: '错题本/公式手册，每周整理一次' },
]

const math: SubjectPack = {
  name: '考研数学',
  aliases: ['数学一', '数学二', '数学三', '数学', '高数', '高等数学', '线性代数', '概率论', '微积分'],
  chapters: [
    learn('math.limit', '极限与连续', 16),
    learn('math.diff', '一元函数微分学', 20, 'math.limit'),
    learn('math.integral', '一元函数积分学', 18, 'math.diff'),
    learn('math.multivar', '多元函数微分学', 12, 'math.integral'),
    learn('math.multint', '重积分', 8, 'math.multivar'),
    learn('math.series', '无穷级数', 10, 'math.integral'),
    learn('math.ode', '微分方程', 8, 'math.integral'),
    learn('math.matrix', '行列式与矩阵', 12),
    learn('math.vector', '向量与线性方程组', 10, 'math.matrix'),
    learn('math.eigen', '特征值与二次型', 10, 'math.vector'),
    learn('math.prob', '随机事件与概率', 8),
    learn('math.rv', '随机变量及其分布', 10, 'math.prob'),
    learn('math.num', '数字特征', 6, 'math.rv'),
    practice('math.limit', '极限计算专题', 10),
    practice('math.diff', '中值定理证明', 12),
    practice('math.integral', '积分计算与几何应用', 12),
    practice('math.multivar', '多元最值与条件极值', 8),
    practice('math.series', '级数敛散性', 8),
    practice('math.vector', '线性方程组解的判定', 8),
    practice('math.eigen', '相似对角化', 8),
    practice('math.rv', '分布函数与密度', 6),
    practice('math.num', '数字特征计算', 6),
    practice('math.prob', '大数定律与中心极限定理', 6),
    practice('math.ode', '微分方程应用题', 6),
    review('math.papers', '历年真题套卷', 30),
    review('math.errors', '高频错题回炉', 10),
    review('math.formula', '公式与结论速查', 6),
    review('math.accuracy', '计算准确率训练', 6),
    review('math.examtime', '考场时间分配', 3),
  ],
  resources: RESOURCES,
}

const english: SubjectPack = {
  name: '考研英语',
  aliases: ['英语一', '英语二', '英语', '考研英语'],
  chapters: [
    learn('english.words1', '核心词汇 Unit 1-10', 40),
    learn('english.words2', '核心词汇 Unit 11-20', 40),
    learn('english.syntax1', '长难句:主干与修饰', 12),
    learn('english.syntax2', '长难句:从句拆分', 10, 'english.syntax1'),
    learn('english.read1', '阅读精读:细节题', 8),
    learn('english.read2', '阅读精读:主旨题', 8),
    learn('english.read3', '阅读精读:态度题', 8),
    learn('english.translate', '翻译:句子结构', 8),
    practice('english.read1', '阅读:例证题与推理题', 8),
    practice('english.read2', '阅读:词义句意题', 6),
    practice('english.read3', '阅读:真题二刷', 10),
    practice('english.newtype', '新题型:七选五/排序', 6),
    practice('english.small', '写作:小作文模板', 8),
    practice('english.big', '写作:大作文结构', 10),
    practice('english.cloze', '完形:逻辑与搭配', 6),
    practice('english.translate', '翻译:真题长句', 6),
    review('english.papers', '真题套卷(近 5 年)', 30),
    review('english.templates', '作文模板个性化', 8),
    review('english.words', '高频词与同义替换', 6),
    review('english.points', '翻译踩分点', 4),
    review('english.examtime', '考场时间分配', 3),
  ],
  resources: RESOURCES,
}

const politics: SubjectPack = {
  name: '考研政治',
  aliases: ['政治', '考研政治', '思想政治'],
  chapters: [
    learn('politics.mayuan1', '马原:唯物论与辩证法', 10),
    learn('politics.mayuan2', '马原:认识论与历史唯物主义', 8, 'politics.mayuan1'),
    learn('politics.mayuan3', '马原:政治经济学', 8, 'politics.mayuan2'),
    learn('politics.mao1', '毛中特:新民主主义革命', 10),
    learn('politics.mao2', '毛中特:社会主义改造与建设', 8, 'politics.mao1'),
    learn('politics.history', '史纲:近代史主线', 10),
    learn('politics.ethics1', '思修:人生观与价值观', 6),
    learn('politics.ethics2', '思修:法治观', 6, 'politics.ethics1'),
    practice('politics.mayuan1', '马原高频选择题', 10),
    practice('politics.mao1', '毛中特高频选择题', 10),
    practice('politics.history', '史纲时间线与会议', 8),
    practice('politics.ethics1', '思修易混概念', 6),
    practice('politics.current', '时政热点专题', 8),
    practice('politics.framework', '分析题答题框架', 8),
    review('politics.papers', '押题卷选择题', 8),
    review('politics.recite1', '分析题背诵(马原)', 10),
    review('politics.recite2', '分析题背诵(毛中特/史纲)', 10),
    review('politics.recite3', '分析题背诵(思修/时政)', 8),
    review('politics.current2', '时政专题', 6),
    review('politics.errors', '错题回炉', 4),
  ],
  resources: [
    { category: '课程', use: '基础期跟课，强化期只看薄弱模块' },
    { category: '习题', use: '选择题题库，基础配套、强化二刷错题' },
    { category: '真题', use: '强化期开始按年份做选择题' },
    { category: '工具', use: '时政与考点对应笔记' },
  ],
}

const cs408: SubjectPack = {
  name: '计算机 408',
  aliases: ['408', '计算机学科专业基础', '数据结构', '计算机组成原理', '操作系统', '计算机网络', '计算机统考'],
  chapters: [
    learn('cs408.dsList', '数据结构:线性表', 12),
    learn('cs408.dsStack', '数据结构:栈与队列', 8, 'cs408.dsList'),
    learn('cs408.dsTree', '数据结构:树与二叉树', 14, 'cs408.dsStack'),
    learn('cs408.dsGraph', '数据结构:图', 12, 'cs408.dsTree'),
    learn('cs408.dsSort', '数据结构:查找与排序', 10, 'cs408.dsGraph'),
    learn('cs408.coData', '组成原理:数据表示与运算', 10),
    learn('cs408.coStorage', '组成原理:存储系统', 12, 'cs408.coData'),
    learn('cs408.coCpu', '组成原理:指令系统与 CPU', 14, 'cs408.coStorage'),
    learn('cs408.osProcess', '操作系统:进程与线程', 12),
    learn('cs408.osMemory', '操作系统:内存管理', 10, 'cs408.osProcess'),
    learn('cs408.osFile', '操作系统:文件与 I/O', 6, 'cs408.osMemory'),
    learn('cs408.netLayer', '计算机网络:分层与物理层', 6),
    learn('cs408.netLink', '计算机网络:数据链路层', 6, 'cs408.netLayer'),
    learn('cs408.netNetwork', '计算机网络:网络层', 10, 'cs408.netLink'),
    learn('cs408.netTransport', '计算机网络:传输层与应用层', 10, 'cs408.netNetwork'),
    practice('cs408.dsTree', '数据结构:树与图算法题', 10),
    practice('cs408.dsSort', '数据结构:排序与查找综合题', 8),
    practice('cs408.coStorage', '组成原理:存储与 Cache 计算', 8),
    practice('cs408.coCpu', '组成原理:指令与流水线分析', 8),
    practice('cs408.osProcess', '操作系统:PV 操作与死锁', 10),
    practice('cs408.osMemory', '操作系统:页面置换计算', 8),
    practice('cs408.netNetwork', '计算机网络:子网划分与路由', 8),
    practice('cs408.netTransport', '计算机网络:TCP 拥塞控制', 6),
    practice('cs408.comprehensive', '四科综合大题', 10),
    review('cs408.papers', '历年真题套卷', 30),
    review('cs408.big', '四科高频大题', 10),
    review('cs408.concepts', '易混概念对比', 6),
    review('cs408.accuracy', '计算题准确率', 6),
    review('cs408.examtime', '考场时间分配', 3),
  ],
  resources: RESOURCES,
}

export const kaoyanPack: ExamPack = { targetType: '考研', version: 1, subjects: [math, english, politics, cs408] }
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd server && node --import tsx --test "src/modules/planning/knowledge/index.test.ts"`
Expected: PASS（3 个用例；stderr 只剩考公包的一条跳过告警）

- [ ] **Step 5: 类型检查**

Run: `cd server && npm run typecheck`
Expected: 通过。

---

### Task 4: 考公内容包（行测 / 申论）

**Files:**
- Modify: `server/src/modules/planning/knowledge/kaogong.ts`（替换空占位）
- Test: `server/src/modules/planning/knowledge/index.test.ts`（追加真实包断言）

**Interfaces:**
- Consumes: `ChapterNode`/`ExamPack`（`./types`）；`validatePack`/`packForTarget`/`subjectPackFor`（`./index`）
- Produces: `kaogongPack: ExamPack`（行测 21 节点：13 learn + 5 practice + 3 review；申论 16 节点：6 learn + 6 practice + 4 review）

- [ ] **Step 1: 写失败测试（追加到 index.test.ts）**

```ts
import { kaogongPack } from './kaogong'

test('考公内容包：结构合法、行测/申论别名命中', () => {
  assert.deepEqual(validatePack(kaogongPack), [])
  assert.equal(packForTarget('考公')?.targetType, '考公')
  assert.equal(subjectPackFor('考公', '行政职业能力测验')?.name, '行测')
  assert.equal(subjectPackFor('考公', '申论写作')?.name, '申论')
  assert.equal(subjectPackFor('考公', '数学一'), null)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd server && node --import tsx --test "src/modules/planning/knowledge/index.test.ts"`
Expected: FAIL（考公包为空）

- [ ] **Step 3: 实现 kaogong.ts**

```ts
// server/src/modules/planning/knowledge/kaogong.ts
import type { ChapterNode, ExamPack, SubjectPack } from './types'

const learn = (chapter: string, title: string, estHours: number, prereq?: string): ChapterNode =>
  ({ id: `${chapter}.learn`, chapter, title, estHours, kind: 'learn', ...(prereq ? { prereq } : {}) })
const practice = (chapter: string, title: string, estHours: number): ChapterNode =>
  ({ id: `${chapter}.practice`, chapter, title, estHours, kind: 'practice' })
const review = (chapter: string, title: string, estHours: number): ChapterNode =>
  ({ id: `${chapter}.review`, chapter, title, estHours, kind: 'review' })

const xingce: SubjectPack = {
  name: '行测',
  aliases: ['行测', '行政职业能力测验', '行政职业能力测试', '职测'],
  chapters: [
    learn('xc.yanyu1', '言语:片段阅读', 14),
    learn('xc.yanyu2', '言语:逻辑填空', 14, 'xc.yanyu1'),
    learn('xc.shuliang1', '数量:数学运算', 18),
    learn('xc.shuliang2', '数量:数字推理', 6, 'xc.shuliang1'),
    learn('xc.panduan1', '判断:图形推理', 12),
    learn('xc.panduan2', '判断:定义判断', 8),
    learn('xc.panduan3', '判断:类比推理', 6),
    learn('xc.panduan4', '判断:逻辑判断', 16, 'xc.panduan3'),
    learn('xc.ziliao1', '资料:文字资料', 8),
    learn('xc.ziliao2', '资料:表格与综合', 12, 'xc.ziliao1'),
    learn('xc.changshi1', '常识:时政与法律', 10),
    learn('xc.changshi2', '常识:人文与科技', 8),
    learn('xc.changshi3', '常识:经济与管理', 6, 'xc.changshi2'),
    practice('xc.yanyu1', '逻辑填空与片段阅读专项', 12),
    practice('xc.shuliang1', '数学运算专项', 10),
    practice('xc.panduan1', '图形与逻辑专项', 12),
    practice('xc.ziliao1', '速算与综合专项', 10),
    practice('xc.changshi1', '常识真题专项', 6),
    review('xc.papers', '行测真题套卷', 30),
    review('xc.errors', '高频错题回炉', 8),
    review('xc.examtime', '考场时间分配', 3),
  ],
  resources: [
    { category: '课程', use: '按模块跟课，只补薄弱模块' },
    { category: '习题', use: '模块专项练，按正确率回看对应方法' },
    { category: '真题', use: '套卷严格限时，涂卡计入时间' },
    { category: '工具', use: '错题归因表：题型/用时/错因' },
  ],
}

const shenlun: SubjectPack = {
  name: '申论',
  aliases: ['申论'],
  chapters: [
    learn('sl.gainai', '归纳概括', 10),
    learn('sl.analysis', '综合分析', 10, 'sl.gainai'),
    learn('sl.fangan', '提出对策', 8, 'sl.analysis'),
    learn('sl.gongwen', '应用文写作', 10),
    learn('sl.big', '大作文', 14),
    learn('sl.materials', '素材与规范表达', 8),
    practice('sl.gainai', '归纳概括专项:一篇一练', 8),
    practice('sl.analysis', '综合分析专项', 8),
    practice('sl.fangan', '提出对策专项', 6),
    practice('sl.gongwen', '应用文专项', 8),
    practice('sl.big', '大作文成篇', 10),
    practice('sl.daily', '每日一练(概括+对策)', 6),
    review('sl.papers', '申论真题套卷', 20),
    review('sl.errors', '错题与范文回炉', 6),
    review('sl.expression', '规范用语速查', 4),
    review('sl.examtime', '考场时间分配', 2),
  ],
  resources: [
    { category: '课程', use: '按题型学方法，每种题型先方法后成篇' },
    { category: '真题', use: '套卷整卷限时，作文必须成篇' },
    { category: '工具', use: '素材本 + 规范表达清单' },
  ],
}

export const kaogongPack: ExamPack = { targetType: '考公', version: 1, subjects: [xingce, shenlun] }
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd server && node --import tsx --test "src/modules/planning/knowledge/index.test.ts"`
Expected: PASS（4 个用例；不再有包跳过告警）

- [ ] **Step 5: 全量回归**

Run: `cd server && npm run typecheck && npm test`
Expected: 全绿。

---

### Task 5: rounds.ts（三轮分钟 / 已掌握降权 / 拉伸比拆分与合并）

**Files:**
- Create: `server/src/modules/planning/knowledge/rounds.ts`
- Test: `server/src/modules/planning/knowledge/rounds.test.ts`

**Interfaces:**
- Consumes: `ChapterKind`/`SubjectPack`（`./types`）；`orderedChapterIds`/`nodeOf`/`chapterTitleOf`（`./index`）
- Produces:
  - `RoundUnit { chapterIds, chapterTitles, title, kind, estHours, mastered, minutes }`
  - `RoundMetrics { stretchSplitUnits, mergedUnits }`
  - `distributeMinutes(total: number, weights: number[]): number[]`（总和精确 = total；每项 ≥15 或为 0）
  - `planRoundUnits(pack, remainingMinutes, foundation, weak, masteredChapterIds): { units: RoundUnit[]; metrics: RoundMetrics }`
  - 常量 `LEARN_SHARE`（零基础 0.6 / 一般 0.5 / 较好 0.3）、`MASTERED_LEARN_WEIGHT = 0.3`、`WEAK_PRACTICE_BONUS = 0.1`、`MIN_UNIT_MINUTES = 15`

- [ ] **Step 1: 写失败测试**

```ts
// server/src/modules/planning/knowledge/rounds.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { distributeMinutes, planRoundUnits } from './rounds'
import type { SubjectPack } from './types'

const pack: SubjectPack = {
  name: '测试数学',
  aliases: [],
  chapters: [
    { id: 'm.a.learn', chapter: 'm.a', title: '章节A', estHours: 10, kind: 'learn' },
    { id: 'm.a.practice', chapter: 'm.a', title: 'A专题', estHours: 5, kind: 'practice' },
    { id: 'm.b.learn', chapter: 'm.b', title: '章节B', estHours: 10, kind: 'learn', prereq: 'm.a' },
    { id: 'm.b.practice', chapter: 'm.b', title: 'B专题', estHours: 5, kind: 'practice' },
    { id: 'm.papers.review', chapter: 'm.papers', title: '真题套卷', estHours: 5, kind: 'review' },
  ],
  resources: [],
}

const sum = (values: number[]) => values.reduce((acc, value) => acc + value, 0)
const kindMinutes = (units: ReturnType<typeof planRoundUnits>['units'], kind: string) =>
  sum(units.filter(unit => unit.kind === kind).map(unit => unit.minutes))

test('distributeMinutes: 守恒、每项至少 15 分钟或为 0、余数落在权重最大的节点', () => {
  assert.deepEqual(distributeMinutes(100, [1, 0, 3]), [25, 0, 75])
  assert.deepEqual(distributeMinutes(100, [1, 1000]), [15, 85])
  assert.deepEqual(distributeMinutes(20, [1, 1, 1]), [20, 0, 0])
  assert.deepEqual(distributeMinutes(100, [0, 0]), [0, 0])
  assert.deepEqual(distributeMinutes(10, [1, 1]), [0, 0])
})

test('planRoundUnits: 三轮份额守恒；review 按 estHours 占比，learn/practice 按配比', () => {
  const { units } = planRoundUnits(pack, 6000, '一般', false, [])
  assert.equal(sum(units.map(unit => unit.minutes)), 6000)
  assert.equal(kindMinutes(units, 'learn'), 2572)
  assert.equal(kindMinutes(units, 'practice'), 2571)
  assert.equal(kindMinutes(units, 'review'), 857)
  const zero = planRoundUnits(pack, 6000, '零基础', false, []).units
  assert.ok(kindMinutes(zero, 'learn') > kindMinutes(zero, 'practice'))
  const good = planRoundUnits(pack, 6000, '较好', false, []).units
  assert.ok(kindMinutes(good, 'learn') < kindMinutes(good, 'practice'))
  const weak = planRoundUnits(pack, 6000, '一般', true, []).units
  assert.ok(kindMinutes(weak, 'practice') > kindMinutes(weak, 'learn'))
})

test('planRoundUnits: 已掌握章节的 learn 节点降为 30% 权重并标记 mastered', () => {
  const { units } = planRoundUnits(pack, 6000, '一般', false, ['m.b'])
  const learn = units.filter(unit => unit.kind === 'learn')
  const minutesOf = (chapter: string) => sum(learn.filter(unit => unit.chapterIds.includes(chapter)).map(unit => unit.minutes))
  // m.a 因拉伸比 > 2 会被拆成多个子单元，先按章节汇总再比较权重
  assert.equal(learn.filter(unit => unit.chapterIds.includes('m.a')).every(unit => !unit.mastered), true)
  assert.equal(learn.filter(unit => unit.chapterIds.includes('m.b')).every(unit => unit.mastered), true)
  assert.ok(minutesOf('m.b') < minutesOf('m.a') * 0.4, `b=${minutesOf('m.b')} a=${minutesOf('m.a')}`)
  assert.equal(sum(learn.map(unit => unit.minutes)), 2572)
})

test('planRoundUnits: 拉伸比 > 2 拆成带动作后缀的子单元，总量仍守恒', () => {
  const { units, metrics } = planRoundUnits(pack, 30000, '一般', false, [])
  const learn = units.filter(unit => unit.kind === 'learn')
  assert.ok(metrics.stretchSplitUnits >= 2)
  assert.ok(learn.every(unit => unit.title.includes('：')))
  assert.equal(sum(units.map(unit => unit.minutes)), 30000)
})

test('planRoundUnits: 拉伸比 < 0.5 时相邻同轮章节合并成一个多章节单元', () => {
  const { units, metrics } = planRoundUnits(pack, 600, '一般', false, [])
  const learn = units.filter(unit => unit.kind === 'learn')
  assert.equal(learn.length, 1)
  assert.deepEqual(learn[0].chapterIds, ['m.a', 'm.b'])
  assert.equal(learn[0].title, '章节A + 章节B')
  assert.ok(metrics.mergedUnits >= 1)
  assert.equal(sum(units.map(unit => unit.minutes)), 600)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd server && node --import tsx --test "src/modules/planning/knowledge/rounds.test.ts"`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 rounds.ts**

```ts
// server/src/modules/planning/knowledge/rounds.ts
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

export const LEARN_SHARE: Record<string, number> = { 零基础: 0.6, 一般: 0.5, 较好: 0.3 }
export const MASTERED_LEARN_WEIGHT = 0.3
export const WEAK_PRACTICE_BONUS = 0.1
export const MIN_UNIT_MINUTES = 15
const STRETCH_SPLIT = 2
const STRETCH_MERGE = 0.5
const MERGE_TARGET = 0.6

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
 * - 每个入选节点至少 15 分钟，取整到 5 分钟，取整误差补到权重最大的节点（总和精确等于 total）。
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

  // 1) 三轮分钟：review 按 estHours 占比；其余在 learn/practice 之间按基础水平配比（薄弱科目向 practice 倾斜 10pp）
  const reviewMinutes = byKind.review.length ? Math.round(remaining * est(byKind.review) / totalEst) : 0
  const rest = remaining - reviewMinutes
  let learnShare = LEARN_SHARE[foundation] ?? 0.5
  if (weak) learnShare = Math.max(0.2, learnShare - WEAK_PRACTICE_BONUS)
  let learnMinutes: number
  if (!byKind.practice.length) learnMinutes = rest
  else if (!byKind.learn.length) learnMinutes = 0
  else learnMinutes = Math.round(rest * learnShare)
  const practiceMinutes = rest - learnMinutes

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
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd server && node --import tsx --test "src/modules/planning/knowledge/rounds.test.ts"`
Expected: PASS（5 个用例）

- [ ] **Step 5: 类型检查**

Run: `cd server && npm run typecheck`
Expected: 通过。

---

### Task 6: syllabus.ts（周切分 / 跨阶段溢出 / 公共 API）

**Files:**
- Create: `server/src/modules/planning/knowledge/syllabus.ts`
- Test: `server/src/modules/planning/knowledge/syllabus.test.ts`

**Interfaces:**
- Consumes: `planRoundUnits`/`MIN_UNIT_MINUTES`（`./rounds`）；`subjectPackFor`（`./index`）；`PlanBrief`（`../document`）
- Produces:
  - `SyllabusUnit { chapterIds, chapterTitles, title, kind, estHours, mastered, weekStart, weekEnd, minutes }`（一周切片）
  - `SyllabusSubject { subject, units: SyllabusUnit[] | null }`、`SyllabusPlan { subjects, overflowUnits, stretchSplitUnits, mergedUnits }`
  - `SyllabusWeek { stageOrder, weekIndex, phase, startDate, endDate, targetMinutes, shares: Array<{ subject: string; share: number }> }`、`SyllabusInput { targetType, brief, weeks, foundation, weakSubjects, resolvePack? }`
  - `buildSyllabusPlan(input): SyllabusPlan`

- [ ] **Step 1: 写失败测试**

```ts
// server/src/modules/planning/knowledge/syllabus.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSyllabusPlan, type SyllabusWeek } from './syllabus'
import { normalizeBrief } from '../document'
import type { SubjectPack } from './types'

const pack: SubjectPack = {
  name: '测试数学',
  aliases: [],
  chapters: [
    { id: 'm.a.learn', chapter: 'm.a', title: '章节A', estHours: 10, kind: 'learn' },
    { id: 'm.a.practice', chapter: 'm.a', title: 'A专题', estHours: 5, kind: 'practice' },
    { id: 'm.b.learn', chapter: 'm.b', title: '章节B', estHours: 10, kind: 'learn', prereq: 'm.a' },
    { id: 'm.b.practice', chapter: 'm.b', title: 'B专题', estHours: 5, kind: 'practice' },
    { id: 'm.papers.review', chapter: 'm.papers', title: '真题套卷', estHours: 5, kind: 'review' },
  ],
  resources: [],
}

function weekRows(options: { sprint?: boolean } = {}): SyllabusWeek[] {
  const rows: SyllabusWeek[] = [
    { stageOrder: 0, weekIndex: 0, phase: 'foundation', startDate: '2026-01-05', endDate: '2026-01-11', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
    { stageOrder: 0, weekIndex: 1, phase: 'foundation', startDate: '2026-01-12', endDate: '2026-01-18', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
    { stageOrder: 0, weekIndex: 2, phase: 'foundation', startDate: '2026-01-19', endDate: '2026-01-25', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
    { stageOrder: 1, weekIndex: 0, phase: 'strengthen', startDate: '2026-01-26', endDate: '2026-02-01', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
    { stageOrder: 1, weekIndex: 1, phase: 'strengthen', startDate: '2026-02-02', endDate: '2026-02-08', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
  ]
  if (options.sprint !== false) {
    rows.push(
      { stageOrder: 2, weekIndex: 0, phase: 'sprint', startDate: '2026-02-09', endDate: '2026-02-15', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
      { stageOrder: 2, weekIndex: 1, phase: 'sprint', startDate: '2026-02-16', endDate: '2026-02-22', targetMinutes: 3000, shares: [{ subject: '数学', share: 0.5 }] },
    )
  }
  return rows
}

function run(remaining: number, over: { masteredChapters?: string[] } = {}, options: { sprint?: boolean; pack?: SubjectPack | null } = {}) {
  const brief = normalizeBrief({
    examSubjects: [{ name: '数学', remainingMinutes: remaining, ...over }],
    availability: [],
    availabilityConfirmed: true,
  })
  return buildSyllabusPlan({
    targetType: '考研',
    brief,
    weeks: weekRows(options),
    foundation: '一般',
    weakSubjects: [],
    resolvePack: () => options.pack === undefined ? pack : options.pack,
  })
}

const sum = (values: number[]) => values.reduce((acc, value) => acc + value, 0)

test('buildSyllabusPlan: 总量守恒，三轮各落各的阶段类，无溢出', () => {
  const plan = run(6000)
  const units = plan.subjects[0].units!
  assert.equal(sum(units.map(unit => unit.minutes)), 6000)
  const weeksOf = (kind: string) => new Set(units.filter(unit => unit.kind === kind).map(unit => unit.weekStart))
  const foundation = new Set(weekRows().filter(week => week.phase === 'foundation').map(week => week.startDate))
  const strengthen = new Set(weekRows().filter(week => week.phase === 'strengthen').map(week => week.startDate))
  const sprint = new Set(weekRows().filter(week => week.phase === 'sprint').map(week => week.startDate))
  for (const start of weeksOf('learn')) assert.ok(foundation.has(start), `learn 落在 ${start}`)
  for (const start of weeksOf('practice')) assert.ok(strengthen.has(start), `practice 落在 ${start}`)
  for (const start of weeksOf('review')) assert.ok(sprint.has(start), `review 落在 ${start}`)
  assert.equal(plan.overflowUnits, 0)
})

test('buildSyllabusPlan: 已掌握章节透传到单元的 mastered 标记', () => {
  const plan = run(6000, { masteredChapters: ['m.b'] })
  const learn = plan.subjects[0].units!.filter(unit => unit.kind === 'learn')
  assert.equal(learn.find(unit => unit.chapterIds.includes('m.a'))!.mastered, false)
  assert.equal(learn.find(unit => unit.chapterIds.includes('m.b'))!.mastered, true)
})

test('buildSyllabusPlan: 没有冲刺阶段时 review 溢出到最后一周并计数', () => {
  const plan = run(6000, {}, { sprint: false })
  const units = plan.subjects[0].units!
  const review = units.filter(unit => unit.kind === 'review')
  assert.ok(review.length > 0)
  assert.ok(review.every(unit => unit.weekStart === '2026-02-02'))
  assert.ok(plan.overflowUnits >= 1)
  assert.equal(sum(units.map(unit => unit.minutes)), 6000)
})

test('buildSyllabusPlan: 无内容包的科目 units 为 null', () => {
  const plan = run(6000, {}, { pack: null })
  assert.equal(plan.subjects[0].units, null)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd server && node --import tsx --test "src/modules/planning/knowledge/syllabus.test.ts"`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 syllabus.ts**

```ts
// server/src/modules/planning/knowledge/syllabus.ts
import type { PlanBrief } from '../document'
import type { ChapterKind, SubjectPack } from './types'
import { subjectPackFor } from './index'
import { MIN_UNIT_MINUTES, planRoundUnits, type RoundUnit } from './rounds'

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
        const overflow = phaseWeeks.length > 0 ? index > phaseLast : kind !== 'learn'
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
    )
    stretchSplitUnits += planned.metrics.stretchSplitUnits
    mergedUnits += planned.metrics.mergedUnits
    const cut = cutUnitsIntoWeeks(planned.units, weeks, subject.name)
    overflowUnits += cut.overflowUnits
    subjects.push({ subject: subject.name, units: cut.units })
  }
  return { subjects, overflowUnits, stretchSplitUnits, mergedUnits }
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd server && node --import tsx --test "src/modules/planning/knowledge/syllabus.test.ts"`
Expected: PASS（4 个用例）

- [ ] **Step 5: 全量回归**

Run: `cd server && npm run typecheck && npm test`
Expected: 全绿。

---

### Task 7: 开关 flags.ts

**Files:**
- Create: `server/src/modules/planning/knowledge/flags.ts`
- Test: `server/src/modules/planning/knowledge/flags.test.ts`

**Interfaces:**
- Consumes: 无
- Produces: `planKbEnabled(): boolean`（仅当 `PLAN_KB_ENABLED === 'true'` 时为真；P1b 接线时读取）

- [ ] **Step 1: 写失败测试**

```ts
// server/src/modules/planning/knowledge/flags.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { planKbEnabled } from './flags'

test('planKbEnabled: 默认关闭，只有显式 true 才开启', () => {
  const original = process.env.PLAN_KB_ENABLED
  try {
    delete process.env.PLAN_KB_ENABLED
    assert.equal(planKbEnabled(), false)
    process.env.PLAN_KB_ENABLED = 'false'
    assert.equal(planKbEnabled(), false)
    process.env.PLAN_KB_ENABLED = '1'
    assert.equal(planKbEnabled(), false)
    process.env.PLAN_KB_ENABLED = 'true'
    assert.equal(planKbEnabled(), true)
  } finally {
    if (original === undefined) delete process.env.PLAN_KB_ENABLED
    else process.env.PLAN_KB_ENABLED = original
  }
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd server && node --import tsx --test "src/modules/planning/knowledge/flags.test.ts"`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 flags.ts**

```ts
// server/src/modules/planning/knowledge/flags.ts
/**
 * 知识库总开关：默认关闭。关闭时生成链路行为与旧版本完全一致（P1b 接线时读取）。
 * 不放进 config/env.ts 的静态快照，是为了测试可以按用例切换。
 */
export function planKbEnabled(): boolean {
  return (process.env.PLAN_KB_ENABLED ?? 'false') === 'true'
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd server && node --import tsx --test "src/modules/planning/knowledge/flags.test.ts"`
Expected: PASS

- [ ] **Step 5: 最终回归**

Run: `cd server && npm run typecheck && npm test`
Expected: 全绿（新增 knowledge 模块 4 个测试文件 + document/planBudget 增补用例）。

---

## Self-Review（作者自查记录）

- 覆盖 spec §5（节点模型、注册表、启动校验跳过坏包、首发范围）、§6（总量守恒、章节先后、三轮映射与溢出、个性化配比、已掌握降权、里程碑在 P1b 的周切分上由 planSpec 现有 MILESTONE_GAP 校验承接、周对齐、注水保护拆分/合并）、§12（开关默认关闭）、§13 P1 中属于「知识库 + Planner」的部分。
- 有意推迟到 P1b：接 `aiGenerator`/`planSpec`/`buildPlanSpec`、`chapter` 字段与客户端标签、`GET /plans/brief` 的 `chapterOptions`、`briefPatchSchema`、e2e 新指标（chapterCoverage/chapterDrift/unitStretch/personalityTilt）与 fixture 的已掌握章节。
- 有意推迟到 P2：`topicsForSubject` 派生迁移与 `search_chapters`（见 Global Constraints 的偏差说明）。
- 类型一致性：`RoundUnit`（rounds.ts）与 `SyllabusUnit`（syllabus.ts）字段一一对应；`SyllabusWeek.share` 由 P1b 从 `draftSpec.stages[].subjectMix` 填充；`PlanBrief.examSubjects[].masteredChapters` 在 Task 1 定义、在 syllabus.ts 消费。
- 已知取舍：`estHours` 是首版估算值，校准依赖 P1b 的 e2e 指标；合并单元的多章节归属在 P1b 的 `chapterDrift` 校验里按「本周任一单元章节」放行。