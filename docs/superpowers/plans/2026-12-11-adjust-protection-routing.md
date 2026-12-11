# 调整保护与结构性路由实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **本仓约定：** main 工作树直接改、不建分支；实现子代理不得执行任何 git 写操作（add/commit/push/stash）；任务以「测试通过 + 报告」结束，控制器负责树快照与审查。不要跑付费 LLM 评测。

**Goal:** 让「有情况改计划」的 AI 调整保留章节归属与复习节奏任务，并把考试日期/长期作息/科目/章节掌握这类结构性变化路由到正确的口径或档案流程。

**Architecture:** 调整快照与 L2 账本携带 `chapterId/chapterKind/mastered/cadence`；复习节奏任务作为固定项从可重排集合剔除并从当天容量扣除，重排后原样保留；新增任务由服务端按目标日所在周补章节。结构性变化通过扩展调整意图识别，返回 `route` 让客户端跳转到现有档案/口径页，保存后走现有 stale/重新生成流程（不新增自动写库接口）。

**Tech Stack:** Koa + TypeScript + Prisma + node:test；Android Compose + kotlinx.serialization；Gradle（JDK 17）。

**Spec:** `docs/superpowers/specs/2026-12-11-plan-interview-adjust-goal-aware-design.md`

## Global Constraints

- **前置**：`2026-12-11-goal-aware-interview-dual-date.md` 的 Task 1/2 必须先完成（PlanItem 的 chapterKind/mastered/cadence 列与 Plan/Profile 的 checkpoint 字段）。
- 服务端：`cd server && npm run typecheck && npm test`；聚焦 `npx tsx --test <file>`。
- Android：`./gradlew.bat --no-daemon :app:compileDebugKotlin :app:compileDebugUnitTestKotlin`；JDK 17。
- 所有新字段可空；旧计划（无 cadence/chapterKind）调整行为不变。
- **法考 checkpoint 封锁**：计划行 `targetType === '法考'` 且有 `checkpointExamDate` 时，adjust/L2/弹性调整的每日容量与预算必须扣掉客观题当天（该日容量恒为 0，`buildPlanBudget` 调用传 `blockedDates: [checkpoint]`），任何方案都不得把任务新增/挪动到该日；单日期计划与旧计划行为不变。
- 不提交、不推送、不部署；不跑付费 LLM 评测。
- 结构性变化只做「识别 + 路由 + 用户确认」，不自动改档案；安全第一。

---

### Task 1: 调整快照携带章节/节奏字段

**Files:**
- Modify: `server/src/modules/planning/adjust.ts`（AdjustableItem L13-22、WindowSnapshotItem L25-38、AdjustmentChange L64-73、diffSnapshots L153-195）
- Modify: `server/src/modules/planning/adjustL2.ts`（expandL2 L187-209）
- Modify: `server/src/modules/planning/service.ts`（toAdjustable L431-438、toSnapshot L440-450、syncWindowItems L474-539）
- Test: `server/src/modules/planning/adjustL2.test.ts`、`adjust.test.ts`、`service.test.ts`

**Interfaces:**
- Produces:

```ts
export type AdjustmentCadence = 'weekly' | 'mock' | 'selftest'
export type AdjustmentChapter = {
  chapterId?: string | null
  chapterTitle?: string | null
  chapterKind?: 'learn' | 'practice' | 'review' | null
  mastered?: boolean
}
// AdjustableItem 与 WindowSnapshotItem 都 extends AdjustmentChapter，并增加
cadence?: AdjustmentCadence | null
// AdjustmentChange 增加
chapterTitle?: string | null
cadence?: AdjustmentCadence | null
```

- [ ] **Step 1: 写失败测试（expandL2 保留章节）**

```ts
// adjustL2.test.ts
test('expandL2: 复用的既有任务保留章节与 cadence', () => {
  const pending = [{ id: 7, subject: '数学一', title: '函数极限', planDate: '2026-12-12', minutes: 45,
    priority: 0, sortOrder: 0, chapterId: 'math.limit', chapterTitle: '极限与连续', chapterKind: 'learn' as const,
    mastered: false, cadence: null }]
  const target = expandL2([{ dayOffset: 0, subject: '数学一', title: '函数极限', minutes: 45 }], '2026-12-11', pending)
  assert.equal(target[0].chapterId, 'math.limit')
  assert.equal(target[0].chapterKind, 'learn')
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/adjustL2.test.ts`
Expected: FAIL（类型/字段不存在）。

- [ ] **Step 3: 类型与映射**

- `adjust.ts`：给两个 interface 加章节字段与 `cadence`；`AdjustmentChange` 加 `chapterTitle?`/`cadence?`。
- `service.ts` `toAdjustable` / `toSnapshot` 从行里映射（`row.chapter` 是「章节名 · 轮次」展示串，原样放进 `chapterTitle`，写回时不再二次拼轮次）：
```ts
chapterId: row.chapterId ?? null,
chapterTitle: row.chapter ?? null, // 展示串
chapterKind: (row.chapterKind ?? null) as 'learn'|'practice'|'review'|null,
mastered: row.mastered === true,
cadence: (row.cadence ?? null) as 'weekly'|'mock'|'selftest'|null,
```
- `adjustL2.ts` `expandL2` 匹配到 pending 时复制这 5 个字段；`id:0` 的新任务不带。
- `diffSnapshots` 在 change 上带 `chapterTitle: item.chapterTitle ?? null`, `cadence: item.cadence ?? null`。
- `syncWindowItems` 插入 data 增加 `chapter: target.chapterTitle ?? null, chapterId: target.chapterId ?? null, chapterKind: target.chapterKind ?? null, mastered: target.mastered === true, cadence: target.cadence ?? null`；更新既有行仍只改日期/分钟/标题/锁定/阶段（章节字段自然保留）。

- [ ] **Step 4: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/adjustL2.test.ts src/modules/planning/adjust.test.ts src/modules/planning/service.test.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

---

### Task 2: 复习节奏固定 + 新任务补章节

**Files:**
- Modify: `server/src/modules/planning/service.ts`（runAdjustL2Plan L983-1045、adjust 主流程 L1953-2504、confirm/select/undo 无改动）
- Modify: `server/src/modules/planning/elasticAdjust.ts`（rankImportance L382-416、buildElasticDemands L306-374）
- Modify: `server/src/modules/planning/planSpec.ts`（导出 `chapterFieldsForPlanDate`）
- Test: `service.test.ts`、`elasticAdjust.test.ts`、`planSpec.test.ts`

**Interfaces:**
- Produces: `chapterFieldsForPlanDate(spec: PlanSpec, subject: string, day: string): { chapterId?; chapterTitle?; chapterKind?; mastered? }`；调整引擎对 `cadence` 任务固定处理。

- [ ] **Step 1: 写失败测试（cadence 固定 + 章节回填）**

```ts
// service.test.ts（使用现有 fake DB；给 seedActivePlan 增加 cadence/chapter 字段）
test('调整: 重排保留复习节奏任务,并给新任务补章节', async () => {
  const { service } = serviceWithAdjust({ l2: () => [{ dayOffset: 0, subject: '数学一', title: '新任务', minutes: 30 }] })
  const plan = await service.adjust('u', { message: '明天没空' }) // 意图 unavailable，走 L2
  const items = await db.planItem.findMany({ where: { planId: plan.plan!.id } })
  assert.ok(items.some(item => item.cadence === 'weekly' && item.minutes === 30))
  // cadence 任务的日期/分钟不变
  // 新任务若落在有单元的周，chapterId 非空
})
```

- [ ] **Step 1b: 写失败测试（法考 checkpoint 封锁）**

```ts
// service.test.ts 新增场景（法考双日期）：
// seedActivePlan 后把 profile/plan 改成 targetType='法考' 并设 checkpointExamDate=dayIso(2)；
// 1) adjust 的每日容量表里 checkpoint 当天为 0（注入的 adjustL2 捕获 ledger.capacity 断言）；
// 2) adjustL2 返回落在 checkpoint 当天的任务时必须被 validateL2 拒绝（重排失败，而不是静默落库）；
// 3) add_task / move_task 的目标日等于 checkpoint 时直接 clarify 拒绝，不产调整单；
// 4) budgetBefore/budgetAfter 的 effectiveCapacityMinutes 比不封锁时少一天的容量（与确认页口径一致）。
```

- [ ] **Step 2: 实现固定拆分 + checkpoint 封锁**

```ts
// runAdjustL2Plan 内
const fixed = args.pending.filter(item => item.cadence)
const movable = args.pending.filter(item => !item.cadence)
const capacity = new Map(args.capacity)
for (const item of fixed) {
  const day = item.planDate
  capacity.set(day, Math.max(0, (capacity.get(day) ?? 0) - item.minutes))
}
const ledger = buildLedger(movable, capacity, days, subjects, milestones)
const run = (...) => ai.adjustL2!({ ..., pending: movable, ... })
...
// 固定项原样保留；WindowSnapshotItem 需要补 status
const fixedSnapshot: WindowSnapshotItem[] = fixed.map(item => ({
  id: item.id, subject: item.subject, title: item.title, planDate: item.planDate,
  minutes: item.minutes, status: 'pending', locked: item.locked === true,
  chapterId: item.chapterId ?? null, chapterTitle: item.chapterTitle ?? null,
  chapterKind: item.chapterKind ?? null, mastered: item.mastered === true,
  cadence: item.cadence ?? null,
}))
...
return [...target, ...fixedSnapshot]
```

- **checkpoint 封锁（法考双日期）**：adjust 主流程从计划行取 `targetType === '法考' && checkpointExamDate`（`dateOnly`）得到 `checkpoint`；构造每日容量表时把 checkpoint 当天置 0（放在 `unavailable`/`reduce_capacity` 覆盖之后，任何意图都不能把它加回来），`dailyCapFor` 对该日返回 0；`budgetBefore`/`budgetAfter` 两处 `buildPlanBudget` 调用统一传 `...(checkpoint ? { blockedDates: [checkpoint] } : {})`。L2 的 `ledger` 由这张容量表生成，`expandL2`/`validateL2` 因此不会把任务新增或挪到 checkpoint；弹性引擎的 `capacity` 回调与 `hardTo` 覆盖范围同样恒 0；`move_task`/`add_task` 的 `targetDate` 等于 checkpoint 时直接 `clarify` 拒绝，不产调整单。

- [ ] **Step 3: 弹性引擎固定 cadence**

`rankImportance` 中 `if (item.locked || item.cadence) { tiers.set(item.id, 'fixed'); continue }`；`buildElasticDemands` 跳过 fixed 项。保证 `planElasticAdjustment` 不移动/删除 cadence 任务。

- [ ] **Step 4: 新任务补章节**

```ts
// planSpec.ts 导出
export function chapterFieldsForPlanDate(spec: PlanSpec, subject: string, day: string): Partial<Pick<SpecTask, 'chapterId' | 'chapterTitle' | 'chapterKind' | 'mastered'>> {
  const stage = spec.stages.find(stage => stage.startDate <= day && day <= stage.endDate)
  const week = stage?.weeks.find(week => week.startDate <= day && day <= week.endDate)
  if (!week) return {}
  return chapterFieldsForSyllabus(spec.syllabus ?? null, subject, week, 0, '')
}
```
- 在 `syncWindowItems` 之前（confirm/select 的 after 快照）对 `id === 0` 或 `!chapterId` 的项，按 `planRow.specJson` 解析出的 PlanSpec 调用该函数回填；回填时用 `chapterDisplay(rawTitle, kind, mastered)` 生成展示串写入 `chapterTitle`（与 `syncWindowItems` 的写入口径一致）。旧计划无 specJson 时跳过。
- 复核：moved 既有项已在 Task 1 保留章节；这里只补新增/合并项。

- [ ] **Step 5: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/service.test.ts src/modules/planning/elasticAdjust.test.ts src/modules/planning/planSpec.test.ts`
Expected: PASS；cadence 不变、章节补全。

- [ ] **Step 6: 报告**

---

### Task 3: 意图/L2 提示与窗口标签

**Files:**
- Modify: `server/src/modules/planning/adjustIntent.ts`（AdjustIntentInput.windowItems L94-112、buildUserPrompt L202-235、buildSystemPrompt L150-200）
- Modify: `server/src/modules/planning/adjustL2.ts`（l2SystemPrompt L58-78、buildL2UserPrompt L100-119）
- Modify: `server/src/modules/planning/service.ts`（windowItems 组装 L2000-2003、L2 调用）
- Test: `adjustIntent.test.ts`、`adjustL2.test.ts`

**Interfaces:**
- `AdjustIntentInput.windowItems` 元素增加 `chapterTitle?: string | null; cadence?: string | null`。
- L2 输出仍是 `{dayOffset,subject,title,minutes}`（不引入章节，服务端回填）。

- [ ] **Step 1: 写失败测试（提示带标记、L2 目标无关）**

```ts
test('adjustIntent: 窗口任务带回炉/模考标记', () => {
  const prompt = buildUserPrompt({ message: '明天没空', today: '2026-12-11', windowTo: '2026-12-25',
    subjects: ['数学一'], brief: null,
    windowItems: [{ planDate: '2026-12-12', subject: '数学一', title: '本周错题回炉', minutes: 30, cadence: 'weekly' }] })
  assert.ok(prompt.includes('[回炉]'))
})
test('adjustL2: 提示不再写死考研，并声明复习任务固定', () => {
  // 把当前私有的 l2SystemPrompt 改为 export function l2SystemPrompt(mode: L2Mode): string
  const prompt = l2SystemPrompt('conserve')
  assert.ok(!prompt.includes('考研'))
  assert.ok(prompt.includes('复习节奏'))
})
```

- [ ] **Step 2: 实现**

- `adjustIntent` user prompt 每行追加：`${item.cadence ? `[${cadenceLabel(item.cadence)}]` : ''}${item.chapterTitle ? ` {${item.chapterTitle}}` : ''}`。
- 系统提示规则追加：「复习节奏任务（回炉/模考/自测）默认固定，用户没明确说不要动它；要动需要用户点名并二次确认」。
- `adjustL2` 系统提示首句改「你是备考/冲刺计划的重排引擎」；追加「窗口内复习节奏任务已被固定并从可重排集合移除，不要输出它们」。把 `l2SystemPrompt` 改为 `export function l2SystemPrompt(mode: L2Mode): string` 供单测。
- service `windowItems` 映射增加 `chapterTitle: row.chapter ?? null, cadence: row.cadence ?? null`；L2 pending 只传 movable。

- [ ] **Step 3: 运行测试**

Run: `cd server && npx tsx --test src/modules/planning/adjustIntent.test.ts src/modules/planning/adjustL2.test.ts`
Expected: PASS。

- [ ] **Step 4: 报告**

---

### Task 4: 调整卡/任务卡展示章节与节奏

**Files:**
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/remote/Api.kt`（AdjustmentFieldDto L867-873、AdjustmentChangeDto L875-886、PlanItemDto L245-265）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/AdjustmentCard.kt`（adjustmentChangeLine L25-39）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanScreen.kt`（AgendaTaskRow L693-777）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanItemEditSheet.kt`
- Test: `AdjustmentChangeLineTest.kt`、新增 `PlanItemBadgeTest.kt`

**Interfaces:**
- Consumes: PlanItemDto 新字段（Plan A Task 1/6）；AdjustmentChangeDto 新字段（Task 1）。
- Produces: `cadenceLabel(cadence: String?): String?`、`chapterKindLabel(kind: String?): String?`（internal 纯函数）。

- [ ] **Step 1: 写失败测试**

```kotlin
@Test fun cadenceLabelMapsChinese() {
    assertEquals("回炉", cadenceLabel("weekly"))
    assertEquals("模考", cadenceLabel("mock"))
    assertEquals("自测", cadenceLabel("selftest"))
    assertNull(cadenceLabel(null))
}
@Test fun adjustmentLineShowsBadgeAndChapter() {
    val line = adjustmentChangeLine(AdjustmentChangeDto(kind = "moved", id = 1, subject = "数学一",
        title = "x", cadence = "weekly", chapterTitle = "极限与连续",
        from = AdjustmentFieldDto("2026-12-12", 30, "x"), to = AdjustmentFieldDto("2026-12-13", 30, "x")))
    assertTrue(line.contains("回炉"))
    assertTrue(line.contains("极限与连续"))
}
```

- [ ] **Step 2: 实现**

- Api.kt：`AdjustmentFieldDto` 不变；`AdjustmentChangeDto` 增加 `chapterTitle: String? = null, cadence: String? = null`；`PlanItemDto` 增加 `chapterId/chapterKind/mastered/cadence`（若 Plan A 未加）。
- `adjustmentChangeLine`：在动作后插入 `cadenceLabel` 与 `chapterTitle`。
- `AdjustmentCard`：在变动列表底部加一行固定提示「复习节奏任务（回炉/模考/自测）不会被自动移动或删除」——仅当 `changes.any { it.cadence != null }` 或 `showCadenceHint` 参数为 true 时展示（由调用方根据计划是否含 cadence 传入，可先用 `changes.any`）。
- `AgendaTaskRow`：标题下增加小徽标行：`chapterKindLabel(item.chapterKind)`（学习/练习/复习/回顾）+ `cadenceLabel(item.cadence)`；mastered 用弱化色。
- `PlanItemEditSheet`：显示只读「章节：… · 类型：…」；若 `cadence != null`，删除确认文案改为「这是每周/模考/自测任务，删除后将不再自动生成，确定？」。

- [ ] **Step 3: 验证**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin :app:testDebugUnitTest --tests "com.yanzhong.app.ui.plan.AdjustmentChangeLineTest" --tests "com.yanzhong.app.ui.plan.PlanItemBadgeTest"`
Expected: PASS。

- [ ] **Step 4: 报告**

---

### Task 5: 结构性变化路由（服务端）

**Files:**
- Modify: `server/src/modules/planning/adjustIntent.ts`（AdjustIntentKind L16-18、AdjustIntent L72-92、buildSystemPrompt L150-200、normalizeAdjustIntent L238-476）
- Modify: `server/src/modules/planning/service.ts`（adjust 返回类型 L1953、意图处理 L2018-2050）
- Test: `adjustIntent.test.ts`、`service.test.ts`

**Interfaces:**
- 新增 kind：`change_exam_date` | `change_availability` | `change_subjects` | `change_mastered`。
- `AdjustIntent` 新增：`examDateChange?: { finalDate?: string; checkpointDate?: string }`。
- `adjust` 返回增加 `route?: 'l2' | 'profile_setup' | 'brief_sheet'` 与 `routeReason?: string`。
- 语义：结构性变化**不自动写库**；服务端只识别并返回路由，客户端跳转到现有档案/口径页，保存后走 stale/重新生成。

- [ ] **Step 1: 写失败测试**

```ts
test('adjustIntent: 考试延期识别为 change_exam_date 并带新日期', () => {
  const intent = normalizeAdjustIntent({ kind: 'change_exam_date', examDateChange: { finalDate: '2027-10-27' }, summary: '主观题延期' },
    { message: '主观题延期到 10 月 27 日', today: '2026-12-11', windowTo: '2027-06-08', subjects: ['民法'], brief: null })
  assert.equal(intent.kind, 'change_exam_date')
  assert.equal(intent.examDateChange?.finalDate, '2027-10-27')
})
```

- [ ] **Step 2: 实现意图**

- 系统提示增加：
  - 「考试延期/提前/改考试日期 → change_exam_date，输出 examDateChange.finalDate 或 checkpointDate（YYYY-MM-DD）」；
  - 「长期作息变化（开学/放假/换班，不是某几天）→ change_availability」；
  - 「加减科目/换目标 → change_subjects」；
  - 「某章已学完/已掌握 → change_mastered」；
  - 「只有未来几天没空/时间变少才是 unavailable/reduce_capacity，不要把这些长期变化塞进日程调整」。
- `normalizeAdjustIntent` 校验日期格式与窗口，越界丢弃并追问。
- service `adjust`：在 `intent.needClarify/chat` 之后、窗口/快照之前处理：
```ts
if (intent.kind === 'change_exam_date') {
  return { adjustment: null, reply: '这是考试日期变更，需要去档案里改日期并重新生成计划。', plan: null, route: 'profile_setup', routeReason: 'exam_date' }
}
if (intent.kind === 'change_availability') return { ..., route: 'profile_setup', routeReason: 'availability' }
if (intent.kind === 'change_subjects') return { ..., route: 'profile_setup', routeReason: 'subjects' }
if (intent.kind === 'change_mastered') return { ..., route: 'brief_sheet', routeReason: 'mastered' }
```
- 返回类型与 routes 透传（`route`/`routeReason` 可选）；旧客户端忽略。

- [ ] **Step 3: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/adjustIntent.test.ts src/modules/planning/service.test.ts`
Expected: PASS；原有 unavailable/move/drop 流程不变。

- [ ] **Step 4: 报告**

---

### Task 6: 结构性路由（客户端）

**Files:**
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/remote/Api.kt`（AdjustResp L918-929）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanInterviewViewModel.kt`（adjust L713-745、InterviewUiState L51-114）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanInterviewScreen.kt`（AdjustmentCard host L215-230）
- Test: `PlanEditTest.kt` 或新增 `AdjustRouteTest.kt`

**Interfaces:**
- `AdjustResp` 增加 `route: String? = null; routeReason: String? = null`；`InterviewUiState.route: String?`。
- 路由 CTA：`profile_setup` → `navController.navigate(Routes.planSetup())`；`brief_sheet` → 显示「去确认章节口径」按钮，调用现有 `requestGeneration()` 前的 brief 流程（`getPlanBrief` + `showBriefSheet=true`）。

- [ ] **Step 1: 写失败测试（纯映射）**

```kotlin
@Test fun routeLabelMaps() {
    assertEquals("去档案修改日期", routeActionLabel("profile_setup", "exam_date"))
    assertEquals("去确认章节掌握", routeActionLabel("brief_sheet", "mastered"))
}
```

纯函数实现（放在 PlanInterviewViewModel 同文件的 internal 顶层）：

```kotlin
internal fun routeActionLabel(route: String?, reason: String?): String? = when (route) {
    "profile_setup" -> when (reason) {
        "exam_date" -> "去档案修改日期"
        "availability" -> "去档案更新作息"
        "subjects" -> "去档案更新科目"
        else -> "去档案修改"
    }
    "brief_sheet" -> "去确认章节掌握"
    else -> null
}
```

- [ ] **Step 2: 实现**

- Api.kt `AdjustResp` 加字段；ViewModel `adjust()` 保存 `route/routeReason`。
- `PlanInterviewScreen`：`route != null` 时在聊天区展示一张提示卡（复用 `AdjustmentCard` 或新建 `RouteCard`），文案：
  - profile_setup + exam_date：「考试日期变了，需要去档案改日期并重新生成计划。」
  - profile_setup + availability：「长期作息变化请更新档案里的空闲时段。」
  - profile_setup + subjects：「科目变化请先更新档案。」
  - brief_sheet + mastered：「去确认已掌握章节，生成时会排成回顾。」
- 按钮触发对应导航/请求；清空 route。
- 不改服务端自动写库。

- [ ] **Step 3: 验证**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin :app:compileDebugUnitTestKotlin :app:testDebugUnitTest --tests "com.yanzhong.app.ui.plan.AdjustRouteTest"`
Expected: PASS。

- [ ] **Step 4: 报告**

---

## 验收（Plan B）

- 服务端：typecheck + 全量测试通过；新增测试覆盖快照字段、cadence 固定、章节回填、结构性路由。
- 场景：
  - 「明天出差没空」→ L2 重排；所有回炉/模考/自测任务日期与分钟不变；新增任务有章节。
  - 「以后晚上都没空」→ route=profile_setup，不产生调整单。
  - 「主观题延期」→ route=profile_setup，不产生调整单。
  - 「某章学完了」→ route=brief_sheet。
  - 「把模考挪到周末」→ 若用户点名，可走显式手工编辑；AI 不自动移动 cadence。
- Android：编译 + 单测通过；调整卡显示章节/节奏标签与固定提示；路由卡片能跳转。
- 不跑付费 LLM 评测；不提交、不部署。