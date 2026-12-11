# 调整分离、首页投影与计划边界修复实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **本仓约定：** main 工作树直接改、不建分支；实现子代理不得执行任何 git 写操作（add/commit/push/stash/checkout）；任务以「测试通过 + 报告」结束，控制器负责树快照与审查；不跑付费 LLM 评测。账本目录：`.superpowers/sdd/2026-12-11-adjustment-separation-home-display/`。

**Goal:** 调整器只改执行层任务（日期/时长/按重要度取舍），计划层面改动一律路由并建议重新排方案；首页 Room 投影显示章节/节奏徽标且删除走服务端；修掉 checkpoint 清除、手工项 checkpoint 校验、ADJUST 恢复与 overview/capacity 口径四个缺口。

**Architecture:** 服务端调整链路删除 brief 写入与 scope 分支，`adjust_scope`/`change_commitment` 在意图解析后直接返回路由；`rankImportance` 增加阶段感知的 elastic 档，弹性引擎在溢出时按档位删减可让任务；`planOptions` 压缩/删减/顺延按档位处理并移除 lower_target。客户端 Room 迁移补投影字段，首页计划任务只读 + 服务端删除；ADJUST 会话复用 BUILD 的草稿/生成任务恢复逻辑。

**Tech Stack:** Koa + TypeScript + Prisma + node:test；Android Compose + Room + kotlinx.serialization；Gradle（JDK 17）。

**Spec:** `docs/superpowers/specs/2026-12-11-adjustment-separation-home-display-design.md`

## Global Constraints

- 服务端验证：`cd server && npm run typecheck && npm test`；聚焦单测 `cd server && npx tsx --test <file>`。
- Android 编译：`cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin :app:compileDebugUnitTestKotlin`；单测 `:app:testDebugUnitTest --tests "com.yanzhong.app.*"`；JDK 17。
- 调整器边界：只允许移动日期、缩短时长、按用户指令增删任务、按重要度删除 elastic 任务；**任何调整单都不写 brief / 不改 Profile**；`adjust_scope`、`change_commitment` 只路由。
- 固定项永不移动/缩短/删除：`done`、`locked`、`cadence`；`protect` 不缩不删；冲刺阶段（`priority >= 2`）的 practice/review 不自动判 elastic。
- 法考 checkpoint 日：调整、手工新增/编辑、预算、overview、capacityByWeekday 全部按 0 容量处理；单日期计划与旧计划行为不变。
- 不提交、不推送、不部署；不跑付费 LLM 评测。

---

### Task 1: 调整链路分离（scope/commitment 只路由，删除 brief 写入）

**Files:**
- Modify: `server/src/modules/planning/service.ts`（adjust L2090-2716、withCommitments L1185、withScope L1204、runAdjustL2Plan L1060、trimToTarget L933、manualOption L795、attachProfile L971）
- Modify: `server/src/modules/planning/adjustIntent.ts`（kind 注释与系统提示 L12-21、L190-200）
- Test: `server/src/modules/planning/service.test.ts`

**Interfaces:**
- Produces: `adjust()` 对 `adjust_scope` 返回 `{ adjustment: null, plan: null, route: 'brief_sheet', routeReason: 'scope', reply }`；对 `change_commitment` 返回 `{ route: 'profile_setup', routeReason: 'commitment' }`。
- Produces: `AdjustmentOption` 不再携带 `profileAfter`；调整确认不再更新 `UserProfile`（旧调整单兼容除外）。

- [ ] **Step 1: 写失败测试（两条路由 + 不产调整单/不写 brief）**

在 `service.test.ts` 的调整用例区追加（复用 `serviceWithAdjust`、`seedActivePlan`）：

```ts
test('adjust: 改科目目标只路由到口径页,不产调整单、不写 brief', async () => {
  const fake = createFakeDb()
  await seedActivePlan(fake, USER, [
    { day: 0, minutes: 60, subject: '数学一', title: '高数' },
    { day: 1, minutes: 60, subject: '数学一', title: '线代' },
  ])
  const before = JSON.stringify(fake.state.profiles[0]?.briefJson ?? null)
  const service = serviceWithAdjust(fake, {
    kind: 'adjust_scope', scope: [{ subject: '数学一', remainingMinutes: 100 }],
  })
  const result = await service.adjust(USER, { message: '数学目标降到 100 分钟' })
  assert.equal(result.adjustment, null)
  assert.equal(result.route, 'brief_sheet')
  assert.equal(result.routeReason, 'scope')
  assert.equal(fake.state.adjustments.length, 0)
  assert.equal(JSON.stringify(fake.state.profiles[0]?.briefJson ?? null), before)
})

test('adjust: 每周固定占用只路由到档案页,不产调整单、不写 brief', async () => {
  const fake = createFakeDb()
  await seedActivePlan(fake, USER, [{ day: 0, minutes: 60, subject: '数学一', title: '高数' }])
  const service = serviceWithAdjust(fake, {
    kind: 'change_commitment',
    commitments: [{ weekday: 3, start: '19:00', end: '21:00', label: '晚课' }],
  })
  const result = await service.adjust(USER, { message: '每周三晚上有课' })
  assert.equal(result.adjustment, null)
  assert.equal(result.route, 'profile_setup')
  assert.equal(result.routeReason, 'commitment')
  assert.equal(fake.state.adjustments.length, 0)
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/service.test.ts`
Expected: FAIL（当前会产出调整单/写 brief）。

- [ ] **Step 3: 实现路由**

在 `service.adjust()` 的结构性路由（`change_mastered` 返回之后）加：

```ts
if (intent.kind === 'change_commitment') {
  return {
    adjustment: null,
    reply: '长期/每周固定占用属于计划层面的大改，去「备考档案」更新课表后重新排方案。',
    plan: null, route: 'profile_setup', routeReason: 'commitment',
  }
}
if (intent.kind === 'adjust_scope') {
  return {
    adjustment: null,
    reply: '科目目标/里程碑属于计划层面的大改，去「计划口径」修改后重新排方案。',
    plan: null, route: 'brief_sheet', routeReason: 'scope',
  }
}
```

- [ ] **Step 4: 删除 brief 写入与 scope 执行**

1. 删除「延迟写档案」整段（`let briefAfter = briefBefore` 后的 `change_commitment`/`adjust_scope` 分支），改为：
```ts
const briefAfter = briefBefore
```
删除 `briefChanged`、`deferredProfileAfter`。
2. 删除 `adjust_scope` 的整个执行分支（`if (intent.kind === 'adjust_scope') { ... }`，约 L2546-2574）。
3. 删除 `withCommitments`、`withScope`、`trimToTarget`、`runAdjustL2Plan` 函数及不再使用的 import（`runAdjustL2Plan`、`L2Input/L2Mode/L2Task`、`withScope` 相关）。
4. `manualOption` 签名去掉 `profileAfter` 参数；所有调用删除对应实参（`deferredProfileAfter`）；`finishSingle/finishMulti` 不再传 `profileBefore/profileAfter`。
5. 删除 `attachProfile`、`profileBeforeFor`；`buildAdjustmentOptions(optionsInput)` 直接使用。
6. `briefAfter` 恒等于 `briefBefore` 后，`elastic` 分支的 `briefAfter` 引用保持不变（变量仍存在）。
7. 清理只服务于 `adjust_scope` 的窗口逻辑：
   - `const window = legacyEngine ? contextWindow : intent.kind === 'adjust_scope' ? ...30 天 : adjustWindow(...)` 简化为 `legacyEngine ? contextWindow : adjustWindow(...)`；
   - 删除 `if (intent.kind !== 'adjust_scope') { ...farDates... }` 外层条件（远日期检查对所有日程类意图生效）；
   - `snapshotTo` 的 `intent.kind === 'adjust_scope' ? to : ...` 简化为只保留日程分支。
8. 弹性分支的 kind 列表删除 `'change_commitment'`：
```ts
['unavailable', 'reduce_capacity', 'reschedule'].includes(intent.kind)
```
9. `adjustIntent.ts` 系统提示中两种 kind 的描述改为：
```
| "change_commitment"(每周固定占用变了,如换课表;只用于提示去档案更新并重新排方案,不得产出调整内容)
| "adjust_scope"(调整科目剩余量/里程碑;只用于提示去口径页修改并重新排方案,不得产出调整内容)
```

- [ ] **Step 5: 更新旧 checkpoint/scope 用例**

`serviceWithCheckpointAdjust` 及两条 checkpoint 调整用例原本依赖 `adjust_scope + adjustL2`，改为容量类意图（`reduce_capacity`），只断言：
- `probes.budget` 的 checkpoint 当天容量/目标与封锁口径一致；
- `result.adjustment.afterJson` 中没有任何任务落在 checkpoint 日；
- 不再断言 `adjustL2` 调用次数/ledger（L2 自动重排已下线）。

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/service.test.ts`
Expected: PASS。

- [ ] **Step 6: 报告**

---

### Task 2: planOptions 移除 lower_target / profileAfter

**Files:**
- Modify: `server/src/modules/planning/planOptions.ts`（AdjustmentOption L36-52、option L211-229、buildLowerTarget L336-400、buildAdjustmentOptions L402-424）
- Test: `server/src/modules/planning/planOptions.test.ts`

**Interfaces:**
- Produces: `AdjustmentOption.id: 'compress' | 'spill' | 'drop' | 'manual'`；无 `profileAfter` 字段。

- [ ] **Step 1: 写失败测试**

在 `planOptions.test.ts` 把 `lower_target` 用例改为：

```ts
test('调整方案不再包含 lower_target,也不带 profileAfter', () => {
  const options = buildAdjustmentOptions({
    before: [
      { id: 1, subject: '数学', title: 'A', planDate: '2026-11-10', minutes: 60, status: 'pending' },
      { id: 2, subject: '数学', title: 'B', planDate: '2026-11-10', minutes: 60, status: 'pending' },
    ],
    windowFrom: '2026-11-10', windowTo: '2026-11-12', examDate: '2026-11-20',
    capacity: new Map([['2026-11-10', 60], ['2026-11-11', 60], ['2026-11-12', 60]]),
    dailyCapacity: () => 60,
    brief: brief(), intentKind: 'reduce_capacity',
  })
  assert.ok(options.every(option => option.id !== ('lower_target' as any)))
  assert.ok(options.every(option => !('profileAfter' in option)))
})
```

删除原有 `lower_target` 断言（L113-143 一带）。

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/planOptions.test.ts`
Expected: FAIL（仍产出 lower_target）。

- [ ] **Step 3: 实现**

- `AdjustmentOption.id` 去掉 `'lower_target'`；删除 `profileAfter?`。
- `option()` 去掉 `profileAfter` 参数与展开。
- 删除 `buildLowerTarget` 整个函数与 `cloneBrief`（只被 lower_target 使用）。
- `buildAdjustmentOptions` 返回 `[compress, spill, drop].filter(...)`，最多 3 条；更新函数头注释。

- [ ] **Step 4: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/planOptions.test.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

---

### Task 3: 重要度阶段感知（冲刺期不自动判可让）

**Files:**
- Modify: `server/src/modules/planning/elasticAdjust.ts`（rankImportance L384-417；Tier 类型 L9）
- Test: `server/src/modules/planning/elasticAdjust.test.ts`

**Interfaces:**
- Consumes: `WindowSnapshotItem.chapterKind`、`priority`。
- Produces: `rankImportance` 规则：fixed > 显式话术 > protect（弱科/窗口内里程碑/learn/冲刺期 practice|review）> elastic（非冲刺 practice|review）> normal。

- [ ] **Step 1: 写失败测试**

```ts
test('rankImportance: 冲刺期练习/复习保护,基础期练习可让,新学章节始终保护', () => {
  const tiers = rankImportance([
    item(1, { chapterKind: 'practice', priority: 2 }),
    item(2, { chapterKind: 'review', priority: 2 }),
    item(3, { chapterKind: 'practice', priority: 0 }),
    item(4, { chapterKind: 'review', priority: 1 }),
    item(5, { chapterKind: 'learn', priority: 0 }),
  ], { hints: [], weakSubjects: [], milestones: new Map(), windowTo: '2026-11-14' })
  assert.equal(tiers.get(1), 'protect')
  assert.equal(tiers.get(2), 'protect')
  assert.equal(tiers.get(3), 'elastic')
  assert.equal(tiers.get(4), 'elastic')
  assert.equal(tiers.get(5), 'protect')
})

test('rankImportance: 用户明示优先于阶段规则', () => {
  const tiers = rankImportance([
    item(1, { chapterKind: 'practice', priority: 2 }),
    item(2, { chapterKind: 'learn', priority: 0 }),
  ], {
    hints: [{ subject: '数学', level: 'elastic' }], weakSubjects: [], milestones: new Map(), windowTo: '2026-11-14',
  })
  assert.equal(tiers.get(1), 'elastic') // 冲刺期也可以被用户点名可让
  assert.equal(tiers.get(2), 'elastic')
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/elasticAdjust.test.ts`
Expected: FAIL（练习仍为 normal）。

- [ ] **Step 3: 实现**

`rankImportance` 循环改为：

```ts
const sprint = (item: WindowSnapshotItem) => (item.priority ?? 0) >= 2
for (const item of items) {
  if (item.status === 'done' || item.locked === true || item.cadence) {
    tiers.set(item.id, 'fixed')
    continue
  }
  const hinted = explicit.get(item.id)
  if (hinted) {
    tiers.set(item.id, hinted)
    continue
  }
  const milestone = input.milestones.get(item.subject)
  const nearMilestone = milestone != null && milestone <= input.windowTo
  const kind = item.chapterKind ?? null
  if (weak.has(item.subject) || nearMilestone || kind === 'learn'
    || (sprint(item) && (kind === 'practice' || kind === 'review'))) {
    tiers.set(item.id, 'protect')
    continue
  }
  if (kind === 'practice' || kind === 'review') {
    tiers.set(item.id, 'elastic')
    continue
  }
  tiers.set(item.id, 'normal')
}
```

- [ ] **Step 4: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/elasticAdjust.test.ts`
Expected: PASS（既有 fixed/protect 用例不回归）。

- [ ] **Step 5: 报告**

---

### Task 4: 弹性引擎溢出时按档位取舍（只丢 elastic）

**Files:**
- Modify: `server/src/modules/planning/elasticAdjust.ts`（ElasticResult L34-41、finalize L229-268、planElasticAdjustment L270-280）
- Modify: `server/src/modules/planning/service.ts`（elasticSummary L964；日志可带 dropped 数）
- Test: `server/src/modules/planning/elasticAdjust.test.ts`

**Interfaces:**
- Produces: `ElasticResult.dropped: WindowSnapshotItem[]`；`planElasticAdjustment` 在自动后延仍溢出的情况下，尝试删除受影响日期的 elastic 任务再重放；只丢到刚好放得下，否则回退无删除。

- [ ] **Step 1: 写失败测试**

```ts
test('planElasticAdjustment: 装不下时只删可让任务,保护任务不动', () => {
  const before = [
    item(1, { planDate: '2026-11-10', minutes: 120, chapterKind: 'learn' }),
    item(2, { planDate: '2026-11-10', minutes: 120, chapterKind: 'practice' }),
    item(3, { planDate: '2026-11-11', minutes: 60, chapterKind: 'learn' }),
  ]
  const capacity = new Map([['2026-11-10', 0], ['2026-11-11', 120]])
  const tiers = new Map<number, Tier>([[1, 'protect'], [2, 'elastic'], [3, 'protect']])
  const result = planElasticAdjustment({
    before, tiers,
    demands: [
      { id: 1, earliest: '2026-11-10', reason: 'unavailable' },
      { id: 2, earliest: '2026-11-10', reason: 'unavailable' },
    ],
    capacity: day => capacity.get(day) ?? 0,
    today: '2026-11-10', windowTo: '2026-11-11', hardTo: '2026-11-11',
    autoExtend: false, milestones: new Map(),
  })
  assert.deepEqual(result.dropped.map(value => value.id), [2])
  assert.equal(result.overflow.length, 0)
  assert.ok(result.after.some(value => value.id === 1))
  assert.ok(!result.after.some(value => value.id === 2))
  assert.match(result.notes.get(2) ?? '', /让位/)
})

test('planElasticAdjustment: 没有可让任务时不删任何东西', () => {
  const before = [item(1, { planDate: '2026-11-10', minutes: 60, chapterKind: 'learn' })]
  const result = planElasticAdjustment({
    before, tiers: new Map([[1, 'protect']]),
    demands: [{ id: 1, earliest: '2026-11-10', reason: 'unavailable' }],
    capacity: () => 0, today: '2026-11-10', windowTo: '2026-11-10', hardTo: '2026-11-10',
    autoExtend: false, milestones: new Map(),
  })
  assert.equal(result.dropped.length, 0)
  assert.equal(result.overflow.length, 1)
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/elasticAdjust.test.ts`
Expected: FAIL（dropped 不存在/不会删）。

- [ ] **Step 3: 实现**

`ElasticResult` 增加 `dropped: WindowSnapshotItem[]`。新增：

```ts
function dropElasticToFit(
  input: ElasticInput,
  attempt: ReturnType<typeof runAttempt>,
): { attempt: ReturnType<typeof runAttempt>; dropped: WindowSnapshotItem[] } {
  if (attempt.overflow.length === 0) return { attempt, dropped: [] }
  let current = attempt
  const dropped: WindowSnapshotItem[] = []
  const overflowDays = new Set(current.overflow.map(item => item.planDate))
  const candidates = [...current.state.byId.values()]
    .map(placed => placed.item)
    .filter(value => input.tiers.get(value.id) === 'elastic')
    .sort((a, b) => {
      const aHit = overflowDays.has(a.planDate) ? 0 : 1
      const bHit = overflowDays.has(b.planDate) ? 0 : 1
      return aHit - bHit || b.minutes - a.minutes || a.id - b.id
    })
  for (const candidate of candidates) {
    if (current.overflow.length === 0) break
    const remaining = input.before.filter(value =>
      value.id !== candidate.id && !dropped.some(gone => gone.id === value.id))
    const next = runAttempt({ ...input, before: remaining }, input.windowTo)
    if (next.overflow.length < current.overflow.length) {
      dropped.push(candidate)
      current = next
    }
  }
  // 删了还不干净就整体回退:不允许「删了任务仍报容量不足」的半成品方案
  if (current.overflow.length > 0) return { attempt, dropped: [] }
  return { attempt: current, dropped }
}
```

`finalize(input, attempt, dropped: WindowSnapshotItem[] = [])`：
- `const droppedIds = new Set(dropped.map(value => value.id))`；
- `after` 从 `input.before.filter(value => !droppedIds.has(value.id))` 映射；
- 在 notes 循环后追加：
```ts
for (const item of dropped) notes.set(item.id, '为重要任务让位，已删除（可让）')
```
- 返回对象补 `dropped`。

`planElasticAdjustment` 在「不能继续后延/无溢出」的返回处改为：
```ts
const finished = dropElasticToFit(input, attempt)
return finalize(input, finished.attempt, finished.dropped)
```
（循环内 `attempt.overflow.length === 0` 的提前返回走 `finalize(input, attempt, [])`。）

`service.ts` `elasticSummary` 增加 `删除 ${result.dropped.length} 项`（为 0 时不显示），日志 JSON 带 `dropped: result.dropped.length`。

- [ ] **Step 4: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/elasticAdjust.test.ts src/modules/planning/service.test.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

---

### Task 5: 方案卡按档位压缩/删减/顺延；停用自动 LLM 重排

**Files:**
- Modify: `server/src/modules/planning/planOptions.ts`（BuildOptionsInput L54-67、buildCompress L231-256、buildDrop L286-330、buildSpill L258-284、buildAdjustmentOptions）
- Modify: `server/src/modules/planning/service.ts`（optionsInput 构建 L2313-2316；删除自动 incremental 块 L2621-2649；rankImportance 调用）
- Test: `server/src/modules/planning/planOptions.test.ts`、`service.test.ts`

**Interfaces:**
- Consumes: `Tier`（从 `elasticAdjust.ts` 导入）。
- Produces: `BuildOptionsInput.tiers?: Map<number, Tier>`；protect 不缩不删，冲刺/保护任务不会被方案卡牺牲。

- [ ] **Step 1: 写失败测试（档位压缩与删减）**

```ts
test('compress: 优先缩可让任务,保护任务不缩', () => {
  const options = buildAdjustmentOptions({
    before: [
      { id: 1, subject: '数学', title: '保护', planDate: '2026-11-10', minutes: 60, status: 'pending' },
      { id: 2, subject: '数学', title: '可让', planDate: '2026-11-10', minutes: 60, status: 'pending' },
    ],
    windowFrom: '2026-11-10', windowTo: '2026-11-10', examDate: '2026-11-20',
    capacity: new Map([['2026-11-10', 90]]), dailyCapacity: () => 90,
    brief: brief(), intentKind: 'unavailable',
    tiers: new Map([[1, 'protect'], [2, 'elastic']]),
  })
  const compress = options.find(option => option.id === 'compress')!
  const keep = compress.after.find(value => value.id === 1)!
  const shrink = compress.after.find(value => value.id === 2)!
  assert.equal(keep.minutes, 60)
  assert.ok(shrink.minutes < 60)
})

test('drop: 只删可让/普通,保护任务永不删', () => {
  const options = buildAdjustmentOptions({
    before: [
      { id: 1, subject: '数学', title: '保护', planDate: '2026-11-10', minutes: 60, status: 'pending' },
      { id: 2, subject: '数学', title: '可让', planDate: '2026-11-10', minutes: 60, status: 'pending' },
    ],
    windowFrom: '2026-11-10', windowTo: '2026-11-10', examDate: '2026-11-20',
    capacity: new Map([['2026-11-10', 0]]), dailyCapacity: () => 0,
    brief: brief(), intentKind: 'unavailable',
    tiers: new Map([[1, 'protect'], [2, 'elastic']]),
  })
  const drop = options.find(option => option.id === 'drop')!
  assert.ok(drop.after.some(value => value.id === 1))
  assert.ok(!drop.after.some(value => value.id === 2))
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/planOptions.test.ts`
Expected: FAIL（compress 按比例缩保护任务 / drop 可能删保护任务）。

- [ ] **Step 3: 实现 planOptions**

```ts
import type { Tier } from './elasticAdjust'

const tierOf = (input: BuildOptionsInput, id: number): Tier => input.tiers?.get(id) ?? 'normal'
const tierRankForShrink: Record<Tier, number> = { elastic: 0, normal: 1, protect: 2, fixed: 3 }
function shrinkFloor(tier: Tier, minutes: number): number {
  if (tier === 'elastic') return Math.max(15, roundStep(minutes * 0.5))
  if (tier === 'normal') return Math.max(15, roundStep(minutes * 0.75))
  return minutes
}
```

`buildCompress`：先算 `excess = totalOpen - totalFree`；`excess <= 0` 时保留原逻辑（不缩，只顺延）。否则：

```ts
const minutesById = new Map(parts.open.map(value => [value.id, value.minutes]))
let remaining = excess
const candidates = [...parts.open]
  .filter(value => ['elastic', 'normal'].includes(tierOf(input, value.id)))
  .sort((a, b) => tierRankForShrink[tierOf(input, a.id)] - tierRankForShrink[tierOf(input, b.id)]
    || b.minutes - a.minutes || a.id - b.id)
for (const value of candidates) {
  if (remaining <= 0) break
  const floor = shrinkFloor(tierOf(input, value.id), value.minutes)
  const cut = Math.min(value.minutes - floor, remaining)
  if (cut <= 0) continue
  const next = Math.max(floor, roundStep(value.minutes - cut))
  minutesById.set(value.id, next)
  remaining -= value.minutes - next
}
if (remaining > 0) return null
```

之后照旧 `placeGreedy(parts.open, new Map(free), days, minutesById)`。

`buildDrop` 排序改为：
```ts
const rank = (value: WindowSnapshotItem) => {
  const tier = tierOf(input, value.id)
  return tierRankForShrink[tier] // elastic 0 → normal 1 → protect 2 → fixed 3
}
const ordered = [...onDay]
  .filter(value => tierOf(input, value.id) !== 'fixed' && tierOf(input, value.id) !== 'protect')
  .sort((a, b) => rank(a) - rank(b) || b.minutes - a.minutes || a.id - b.id)
```
若过滤后无人可删且仍超容量 → 返回 null（与现有「删光仍超」分支一致）。

`buildSpill`：`sortByDateId(parts.open)` 改为按 `rank` 升序（elastic → normal → protect），同日期再按 id；里程碑 ceiling 逻辑保留；protect 若只能越过里程碑则返回 null。

- [ ] **Step 4: 实现 service**

1. 在 `milestones`/`weakSubjects` 计算之后统一算一次 tiers：
```ts
const tiers = rankImportance(before, {
  hints: intent.importance ?? [], weakSubjects,
  milestones: new Map(milestones.map(item => [item.subject, item.date])), windowTo: to,
})
```
2. `optionsInput` 增加 `tiers`；elastic 分支删除重复的 `rankImportance` 计算，直接用 `tiers`。
3. 删除自动 `ai.adjustIncremental` 块（L2621-2649），删除 `validateIncrementalProposal`/`runIncrementalAdjust` 的 import（若不再使用）；`PlanningAi.adjustIncremental` 接口与默认值保留给后续显式入口，但服务端不再调用。

- [ ] **Step 5: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/planOptions.test.ts src/modules/planning/elasticAdjust.test.ts src/modules/planning/service.test.ts`
Expected: PASS。

- [ ] **Step 6: 报告**

---

### Task 6: checkpoint 清除（服务端 + 读路径 gate）

**Files:**
- Modify: `server/src/modules/planning/schemas.ts`（profileInputSchema L159-210）
- Modify: `server/src/modules/planning/service.ts`（upsertProfile 写入 L1438-1440、serializeProfile L357-372、serializePlan L383-395、readBriefPayload L1388-1393）
- Test: `server/src/modules/planning/schemas.test.ts`、`service.test.ts`

**Interfaces:**
- Produces: `PUT /profile` 接受 `checkpointExamDate: ""` → 清空日期与标签；`undefined` 保留旧值；读路径只在 `targetType === '法考'` 时下发。

- [ ] **Step 1: 写失败测试**

`schemas.test.ts`：
```ts
test('profile: 空串表示清除客观题日期,合法日期照旧', () => {
  const base = { targetType: '法考', examDate: '2027-10-20', studyWindows: ['晚上'],
    foundation: '一般', weakSubjects: [], examSubjects: ['民法'],
    availability: [{ weekday: 1, windows: [{ start: '19:00', end: '21:00' }] }],
    fixedCommitments: [], availabilityConfirmed: true, commitmentsConfirmed: true }
  assert.equal(profileInputSchema.parse({ ...base, checkpointExamDate: '' }).checkpointExamDate, '')
  assert.ok(profileInputSchema.parse({ ...base, checkpointExamDate: '2027-09-20' }).checkpointExamDate instanceof Date)
})
```

`service.test.ts`：
```ts
test('upsertProfile: 空串清除客观题日期与标签', async () => {
  const fake = createFakeDb()
  const service = serviceWith(fake)
  await service.upsertProfile(USER, validProfile({ targetType: '法考', checkpointExamDate: dayIso(90), checkpointExamLabel: '客观题' }) as any)
  const cleared = await service.upsertProfile(USER, validProfile({ targetType: '法考', checkpointExamDate: '' }) as any)
  assert.equal(cleared.checkpointExamDate, null)
  assert.equal(cleared.checkpointExamLabel, null)
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/schemas.test.ts src/modules/planning/service.test.ts`
Expected: FAIL（空串被 examDateSchema 拒绝）。

- [ ] **Step 3: 实现**

`schemas.ts`：
```ts
checkpointExamDate: z.union([examDateSchema, z.literal('')]).optional(),
```
`superRefine` 保持现有 `instanceof Date` 守卫（空串直接跳过）。

`service.ts` upsertProfile 写入：
```ts
if (parsed.checkpointExamDate !== undefined) {
  data.checkpointExamDate = parsed.checkpointExamDate === '' ? null : parsed.checkpointExamDate
  if (parsed.checkpointExamDate === '') data.checkpointExamLabel = null
}
if (parsed.checkpointExamLabel !== undefined) {
  data.checkpointExamLabel = parsed.checkpointExamLabel || null
}
```

读路径：
- `serializeProfile` / `readBriefPayload().profile`：
```ts
checkpointExamDate: row.targetType === '法考' && row.checkpointExamDate ? dateOnly(row.checkpointExamDate) : null,
checkpointExamLabel: row.targetType === '法考' ? row.checkpointExamLabel ?? null : null,
```
- `serializePlan` 同样用 `row.targetType === '法考'` gate。

- [ ] **Step 4: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/schemas.test.ts src/modules/planning/service.test.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

---

### Task 7: 手工计划项禁止 checkpoint 日

**Files:**
- Modify: `server/src/modules/planning/service.ts`（validateItemContent L697-743、updatePlanItem L1999-2002、addPlanItem L2040-2042）
- Test: `server/src/modules/planning/service.test.ts`

**Interfaces:**
- Produces: `validateItemContent` ctx 增加 `checkpointDate?: string | null`；命中返回 `409 CHECKPOINT_DAY`。

- [ ] **Step 1: 写失败测试**

```ts
test('手工计划项: checkpoint 日新增/编辑被拒绝', async () => {
  const fake = createFakeDb()
  const service = serviceWith(fake)
  await seedActivePlan(fake, USER, [{ day: 0, minutes: 60, subject: '民法', title: '精讲' }])
  fake.state.plans[0].targetType = '法考'
  fake.state.plans[0].checkpointExamDate = new Date(`${dayIso(2)}T00:00:00.000Z`)
  const existing = fake.state.items.find(row => row.title === '精讲')!
  const subject = String(existing.subject)

  await assert.rejects(() => service.addPlanItem(USER, {
    subject, title: '新任务', planDate: dayIso(2), minutes: 30, locked: false,
  }), (error: any) => error.code === 'CHECKPOINT_DAY')

  await assert.rejects(() => service.updatePlanItem(USER, existing.id, { planDate: dayIso(2) }),
    (error: any) => error.code === 'CHECKPOINT_DAY')
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/service.test.ts`
Expected: FAIL（当前允许落到 checkpoint 日）。

- [ ] **Step 3: 实现**

`validateItemContent` ctx 类型加 `checkpointDate?: string | null`，在日期/阶段校验后：
```ts
if (ctx.checkpointDate && input.planDate === ctx.checkpointDate) {
  throw new ApiError(409, 'CHECKPOINT_DAY', '客观题考试日当天不安排任务，请换一天', {
    date: ctx.checkpointDate,
  })
}
```
两个调用点计算：
```ts
const planCheckpoint = planRow.targetType === '法考' && planRow.checkpointExamDate
  ? dateOnly(planRow.checkpointExamDate) : null
```
update 分支里用已加载的 `plan` 行同理；传给 ctx。

- [ ] **Step 4: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/service.test.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

---

### Task 8: overview / capacityByWeekday 扣除 checkpoint 日

**Files:**
- Modify: `server/src/modules/planning/planBudget.ts`（capacityByWeekday L220-234、buildPlanOverview stageCapacity L327-335）
- Modify: `server/src/modules/planning/service.ts`（readBriefPayload L1398）
- Test: `server/src/modules/planning/planBudget.test.ts`

**Interfaces:**
- Produces: `capacityByWeekday(brief, startDate, examDate, options?: { blockedDates?: string[] })`；封锁日不计入平均。
- Produces: `buildPlanOverview` 的 `stageCapacity` 跳过 blocked 日。

- [ ] **Step 1: 写失败测试**

```ts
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
```

> 第二条断言按现有 `brief()` 夹具与 3 天窗口推导；若 `targetMinutes` 与阶段分配因取整差 1 分钟，断言改为 `Math.abs(diff) <= 1`。

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/planBudget.test.ts`
Expected: FAIL（封锁日仍拉低平均/阶段容量偏高）。

- [ ] **Step 3: 实现**

`capacityByWeekday`：
```ts
export function capacityByWeekday(
  brief: PlanBrief, startDate: Date, examDate: Date,
  options: { blockedDates?: string[] } = {},
): Array<{ weekday: number; minutes: number }> {
  const blocked = new Set(options.blockedDates ?? [])
  const totals = new Map<number, { total: number; count: number }>()
  for (let cursor = dayStart(startDate).getTime(); cursor < dayStart(examDate).getTime(); cursor += DAY_MS) {
    const date = new Date(cursor)
    const day = date.toISOString().slice(0, 10)
    if (blocked.has(day)) continue
    const weekday = date.getUTCDay() || 7
    const entry = totals.get(weekday) ?? { total: 0, count: 0 }
    entry.total += Math.max(0, netAvailableMinutes(brief, date))
    entry.count += 1
    totals.set(weekday, entry)
  }
  // ...原有 7 项映射不变
}
```

`buildPlanOverview` `stageCapacity`：
```ts
const stageCapacity = stages.map(stage => {
  let total = 0
  const end = new Date(`${stage.endDate}T00:00:00.000Z`)
  for (let cursor = new Date(`${stage.startDate}T00:00:00.000Z`); cursor <= end; cursor = new Date(cursor.getTime() + DAY_MS)) {
    const day = cursor.toISOString().slice(0, 10)
    if (blocked.has(day)) continue
    total += Math.max(0, netAvailableMinutes(brief, cursor))
  }
  return total
})
```

`service.readBriefPayload` 调用改为：
```ts
capacityByWeekday: capacityByWeekday(brief, today, examDate, checkpoint ? { blockedDates: [checkpoint] } : {}),
```

- [ ] **Step 4: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/planBudget.test.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

---

### Task 9: Room 投影补章节/节奏字段（迁移 9→10）

**Files:**
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/db/Entities.kt`（TaskEntity L86-117）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/db/YanZhongDatabase.kt`（version = 9、MIGRATION_8_9 后）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/plan/PlanProjector.kt`（projectedTask L83-122）
- Test: `YanZhong/app/src/test/java/com/yanzhong/app/data/plan/PlanProjectorTest.kt`

**Interfaces:**
- Produces: `TaskEntity.planChapter/planChapterKind/planMastered/planCadence`；投影写入，手工任务保持 null/false。

- [ ] **Step 1: 写失败测试**

```kotlin
@Test
fun projectionCarriesChapterKindMasteredAndCadence() {
    val withMeta = plan(1001L, "数学").let { p ->
        p.copy(items = listOf(p.items.single().copy(
            chapter = "极限与连续 · 练习", chapterKind = "practice", mastered = false, cadence = "weekly")))
    }
    val projected = projectPlanTasks(emptyList(), withMeta, "account-a", mapOf("数学" to 7L), now = 100L).single()
    assertEquals("极限与连续 · 练习", projected.planChapter)
    assertEquals("practice", projected.planChapterKind)
    assertEquals(false, projected.planMastered)
    assertEquals("weekly", projected.planCadence)
}
```

- [ ] **Step 2: 运行确认失败**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:testDebugUnitTest --tests "com.yanzhong.app.data.plan.PlanProjectorTest"`
Expected: FAIL（字段不存在）。

- [ ] **Step 3: 实现**

`Entities.kt` TaskEntity 在 `planStartTime` 后加：
```kotlin
/** 服务端计划项投影:章节展示串/章节类型/是否已掌握/复习节奏;手工任务为空 */
val planChapter: String? = null,
val planChapterKind: String? = null,
@ColumnInfo(defaultValue = "0") val planMastered: Boolean = false,
val planCadence: String? = null,
```

`YanZhongDatabase.kt`：
```kotlin
version = 10,
```
`addMigrations` 里加 `MIGRATION_9_10`：
```kotlin
/** v10:首页 Room 投影携带章节/节奏徽标;存量任务留空。 */
private val MIGRATION_9_10 = object : Migration(9, 10) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("ALTER TABLE task ADD COLUMN planChapter TEXT")
        db.execSQL("ALTER TABLE task ADD COLUMN planChapterKind TEXT")
        db.execSQL("ALTER TABLE task ADD COLUMN planMastered INTEGER NOT NULL DEFAULT 0")
        db.execSQL("ALTER TABLE task ADD COLUMN planCadence TEXT")
    }
}
```

`PlanProjector.kt` 的 `base` 与 `copy` 都补：
```kotlin
planChapter = item.chapter,
planChapterKind = item.chapterKind,
planMastered = item.mastered,
planCadence = item.cadence,
```

- [ ] **Step 4: 运行测试与编译**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin :app:testDebugUnitTest --tests "com.yanzhong.app.data.plan.PlanProjectorTest"`
Expected: PASS。

- [ ] **Step 5: 报告**

---

### Task 10: 首页徽标 + 计划任务只读与服务端删除

**Files:**
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/AdjustmentCard.kt`（cadenceLabel L25、chapterKindLabel L36）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanScreen.kt`（planItemBadges L697、PlanItemBadge L803）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/home/TaskListSection.kt`（TaskRow L229-377）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/home/TaskEditSheet.kt`（删除弹窗 L231-251、表单主体 L86-207）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/home/HomeViewModel.kt`（deleteTask L354-357）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/home/HomeScreen.kt`（TaskEditSheet 调用 L608-618）
- Test: `YanZhong/app/src/test/java/com/yanzhong/app/ui/home/HomePlanBadgeTest.kt`（新建）

**Interfaces:**
- Produces: `planTaskBadges(chapterKind: String?, mastered: Boolean, cadence: String?): List<PlanItemBadgeSpec>`；`HomeViewModel.deletePlanTask(task, onResult)`。

- [ ] **Step 1: 写失败测试（徽标组合）**

```kotlin
package com.yanzhong.app.ui.home

import com.yanzhong.app.ui.plan.planTaskBadges
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class HomePlanBadgeTest {
    @Test fun planTaskBadgesCombineChapterAndCadence() {
        val badges = planTaskBadges(chapterKind = "practice", mastered = false, cadence = "weekly")
        assertEquals(listOf("练习", "回炉"), badges.map { it.text })
        assertTrue(badges.last().emphasized)
    }

    @Test fun manualTasksHaveNoBadges() {
        assertTrue(planTaskBadges(null, false, null).isEmpty())
    }
}
```

- [ ] **Step 2: 运行确认失败**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:testDebugUnitTest --tests "com.yanzhong.app.ui.home.HomePlanBadgeTest"`
Expected: FAIL（`planTaskBadges` 不存在）。

- [ ] **Step 3: 实现共享徽标**

`AdjustmentCard.kt` 增加：
```kotlin
internal fun planTaskBadges(chapterKind: String?, mastered: Boolean, cadence: String?): List<PlanItemBadgeSpec> =
    listOfNotNull(
        chapterKindLabel(chapterKind, mastered)?.let { PlanItemBadgeSpec(it, emphasized = false) },
        cadenceLabel(cadence)?.let { PlanItemBadgeSpec(it, emphasized = true) },
    )
```
`PlanScreen.kt` 的 `planItemBadges` 改为委托：
```kotlin
internal fun planItemBadges(item: PlanItemDto): List<PlanItemBadgeSpec> =
    planTaskBadges(item.chapterKind, item.mastered, item.cadence)
```
`PlanItemBadge` 从 private 改为 internal。

- [ ] **Step 4: 首页任务行徽标**

`TaskListSection.TaskRow` 在标题 Text 之后、元信息行之前加：
```kotlin
val badges = planTaskBadges(task.planChapterKind, task.planMastered, task.planCadence)
if (badges.isNotEmpty() || task.planChapter != null) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        badges.forEach { badge ->
            PlanItemBadge(text = badge.text, emphasized = badge.emphasized, weakened = task.planMastered)
        }
        task.planChapter?.let { chapter ->
            Text(chapter, style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.tertiary, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f))
        }
    }
}
```
导入 `planTaskBadges`、`PlanItemBadge`。

- [ ] **Step 5: 计划任务只读 + 服务端删除**

`HomeViewModel`：
```kotlin
fun deletePlanTask(task: TaskEntity, onResult: (String?) -> Unit = {}) {
    val itemId = task.planItemId ?: return
    viewModelScope.launch {
        val account = TokenStore.currentAccountGuid()
        if (account.isNullOrBlank()) { onResult("登录已过期，请重新登录"); return@launch }
        runCatching { ApiClient.api().deletePlanItem(itemId).plan ?: error("服务端未返回计划") }
            .onSuccess { plan ->
                repo.applyPlanProjection(plan, account, uiState.value.focusMinutes)
                onResult(null)
            }
            .onFailure { onResult("删除失败（${(it as? retrofit2.HttpException)?.code() ?: "网络"}），请稍后再试") }
    }
}
```

`HomeScreen` 的 `TaskEditSheet` 调用改：
```kotlin
onDelete = { task ->
    if (task.isServerPlanItem()) {
        vm.deletePlanTask(task) { message ->
            if (message != null) scope.launch { snackbarHostState.showSnackbar(message) }
        }
    } else {
        vm.deleteTask(task)
    }
},
```

`TaskEditSheet`：
- 顶部计算 `val planTask = initial?.isServerPlanItem() == true`。
- AppSheet 内容改为：
```kotlin
if (planTask) {
    PlanTaskReadOnlyBody(initial!!, onDelete = onDelete, onDismiss = onDismiss)
} else {
    // 现有表单整体（标题/科目/截止/优先级/番茄/重复/备注/保存删除 Row）
}
```
- 新增私有 composable：
```kotlin
@Composable
private fun PlanTaskReadOnlyBody(task: TaskEntity, onDelete: ((TaskEntity) -> Unit)?, onDismiss: () -> Unit) {
    var deleteStep by remember { mutableIntStateOf(0) } // 0 无;1 首次确认;2 cadence 二次确认
    Text("这是云端计划任务", style = MaterialTheme.typography.titleSmall)
    Spacer(Modifier.height(4.dp))
    Text("「${task.title}」由计划生成，首页只能删除或去计划页调整。",
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant)
    task.planChapter?.let { Text(it, style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.tertiary) }
    planTaskBadges(task.planChapterKind, task.planMastered, task.planCadence).forEach { badge ->
        Text(badge.text, style = MaterialTheme.typography.labelSmall,
            color = if (badge.emphasized) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
    }
    Spacer(Modifier.height(16.dp))
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        if (onDelete != null) {
            TextAction(text = "删除", onClick = { deleteStep = 1 }, danger = true)
        }
        PrimaryButton(text = "知道了", onClick = onDismiss, modifier = Modifier.weight(1f))
    }
    if (deleteStep == 1) {
        AlertDialog(
            onDismissRequest = { deleteStep = 0 },
            title = { Text(if (task.planCadence != null) "删除复习节奏任务？" else "删除这项计划任务？") },
            text = {
                Text(if (task.planCadence != null)
                    "这是${cadenceLabel(task.planCadence)}任务，由复习节奏自动生成；删除后不会自动补回，确认后不可恢复。"
                else "「${task.title}」会从云端计划中删除，所有设备同步移除。")
            },
            confirmButton = {
                TextButton(onClick = {
                    if (task.planCadence != null) { deleteStep = 2 }
                    else { deleteStep = 0; onDelete(task); onDismiss() }
                }) { Text(if (task.planCadence != null) "仍要删除" else "删除", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { deleteStep = 0 }) { Text("取消") } },
        )
    }
    if (deleteStep == 2) {
        AlertDialog(
            onDismissRequest = { deleteStep = 0 },
            title = { Text("再次确认删除？") },
            text = { Text("复习节奏任务删除后不会自动补回，确认删除？") },
            confirmButton = {
                TextButton(onClick = { deleteStep = 0; onDelete?.invoke(task); onDismiss() }) {
                    Text("确定删除", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton(onClick = { deleteStep = 0 }) { Text("取消") } },
        )
    }
}
```
导入 `cadenceLabel`、`planTaskBadges`、`isServerPlanItem`。

- [ ] **Step 6: 运行编译与单测**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin :app:testDebugUnitTest --tests "com.yanzhong.app.ui.home.HomePlanBadgeTest" --tests "com.yanzhong.app.data.plan.PlanProjectorTest"`
Expected: PASS。

- [ ] **Step 7: 报告**

---

### Task 11: ADJUST 会话恢复 + 新路由卡文案

**Files:**
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanInterviewViewModel.kt`（beginSession BUILD/ADJUST 分支 L228-323、恢复块 L297-316、routeActionLabel L945-954、routeCardText L972-980）
- Test: `YanZhong/app/src/test/java/com/yanzhong/app/ui/plan/AdjustRouteTest.kt`

**Interfaces:**
- Produces: `internal fun adjustResumeAction(hasDraft: Boolean, jobId: String?): String`（`"draft" | "job" | "chat"`）；ADJUST 分支复用 BUILD 的草稿/生成任务恢复。
- Produces: `routeActionLabel` / `routeCardText` 支持 `commitment` / `scope`。

- [ ] **Step 1: 写失败测试**

```kotlin
@Test fun adjustResumePriority() {
    assertEquals("draft", adjustResumeAction(hasDraft = true, jobId = "job-1"))
    assertEquals("job", adjustResumeAction(hasDraft = false, jobId = "job-1"))
    assertEquals("chat", adjustResumeAction(hasDraft = false, jobId = null))
    assertEquals("chat", adjustResumeAction(hasDraft = false, jobId = ""))
}

@Test fun newRouteReasonsHaveCopy() {
    assertEquals("去档案更新固定占用", routeActionLabel("profile_setup", "commitment"))
    assertEquals("去口径调整目标", routeActionLabel("brief_sheet", "scope"))
    assertTrue(routeCardText("profile_setup", "commitment").orEmpty().contains("重新排方案"))
    assertTrue(routeCardText("brief_sheet", "scope").orEmpty().contains("重新排方案"))
}
```

- [ ] **Step 2: 运行确认失败**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:testDebugUnitTest --tests "com.yanzhong.app.ui.plan.AdjustRouteTest"`
Expected: FAIL（函数不存在/文案缺失）。

- [ ] **Step 3: 实现恢复**

文件底部：
```kotlin
internal fun adjustResumeAction(hasDraft: Boolean, jobId: String?): String = when {
    hasDraft -> "draft"
    !jobId.isNullOrBlank() -> "job"
    else -> "chat"
}
```
`beginSession` 的 ADJUST 分支（当前 L264-281）改为按优先级：
```kotlin
if (mode == InterviewMode.ADJUST) {
    val action = adjustResumeAction(saved?.plan?.status == "draft", saved?.jobId)
    if (action == "draft" && saved?.plan != null) {
        setSessionUi(InterviewUiState(phase = InterviewPhase.DRAFT, mode = mode,
            messages = saved.messages, options = saved.options, done = saved.done,
            brief = saved.brief, plan = saved.plan))
        loadDraftOverview(saved.plan.id)
        return@launch
    }
    if (action == "job" && saved != null && resumePendingJob(saved, mode)) return@launch
    if (saved != null) {
        setSessionUi(InterviewUiState(phase = InterviewPhase.CHATTING, mode = mode,
            messages = saved.messages, activePlan = activePlan))
        if (saved.messages.lastOrNull()?.role == "user") adjust(saved.messages.last().content)
    } else {
        setSessionUi(InterviewUiState(phase = InterviewPhase.CHATTING, mode = mode,
            activePlan = activePlan,
            messages = listOf(InterviewMessageDto("assistant",
                "计划正在跑。临时有事、生病、换课表,直接跟我说一句,我帮你把近期计划调好——确认前不会改动现在的安排。"))))
    }
    runCatching { ApiClient.api().getLatestAdjustment() }.getOrNull()?.adjustment
        ?.takeIf { it.status == "draft" }?.let { latest -> _ui.update { it.copy(adjustment = latest) } }
    maybeSendPrefill(prefill)
    return@launch
}
```
把 BUILD 分支的 pendingJob 逻辑抽成：
```kotlin
private suspend fun resumePendingJob(saved: InterviewSessionSnapshot, mode: InterviewMode): Boolean {
    val pendingJob = saved.jobId?.takeIf { it.isNotBlank() } ?: return false
    val restoredEta = if (saved.etaFrom in 8..30 && saved.etaTo in saved.etaFrom..30) {
        saved.etaFrom..saved.etaTo
    } else {
        runCatching { ApiClient.api().getPlanBrief() }.getOrNull()
            ?.let { horizonDaysFrom(it.profile.examDate)?.let(::etaRange) }
    }
    setSessionUi(InterviewUiState(phase = InterviewPhase.CHATTING, mode = mode,
        messages = saved.messages, options = saved.options, done = saved.done,
        brief = saved.brief, generating = true, progress = 0,
        progressMessage = "正在恢复生成进度…", etaMinutes = restoredEta,
        generationStartedAt = saved.generationStartedAt ?: System.currentTimeMillis()))
    startElapsedTicker()
    activeJobId = pendingJob
    watchGeneration(pendingJob)
    pollGeneration(pendingJob)
    return true
}
```
BUILD 分支的对应块改为调用 `if (resumePendingJob(saved, mode)) return@launch`。

- [ ] **Step 4: 路由文案**

`routeActionLabel`：
```kotlin
"profile_setup" -> when (reason) {
    "exam_date" -> "去档案修改日期"
    "availability" -> "去档案更新作息"
    "subjects" -> "去档案更新科目"
    "commitment" -> "去档案更新固定占用"
    else -> "去档案修改"
}
"brief_sheet" -> if (reason == "scope") "去口径调整目标" else "去确认章节掌握"
```
`routeCardText` 增加：
```kotlin
"profile_setup" -> when (reason) {
    "exam_date" -> "考试日期变了，需要去档案改日期并重新生成计划。"
    "availability" -> "长期作息变化请更新档案里的空闲时段。"
    "subjects" -> "科目变化请先更新档案。"
    "commitment" -> "长期/每周固定占用属于计划层面的大改，更新档案后重新排方案。"
    else -> "这项变化要去档案里修改，再重新生成计划。"
}
"brief_sheet" -> if (reason == "scope")
    "科目目标/里程碑属于计划层面的大改，去口径页修改后重新排方案。"
else "去确认已掌握章节，生成时会排成回顾。"
```

- [ ] **Step 5: 运行测试与编译**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin :app:testDebugUnitTest --tests "com.yanzhong.app.ui.plan.AdjustRouteTest"`
Expected: PASS。

- [ ] **Step 6: 报告**

---

### Task 12: checkpoint 清除入口（设置页 + 档案保存）

**Files:**
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanSetupScreen.kt`（客观题日期输入 L118-132）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/onboarding/OnboardingViewModel.kt`（保存载荷 L555-576）
- Test: 无纯函数单测（模拟器走查）

**Interfaces:**
- Consumes: 服务端 Task 6 的空串清除语义。

- [ ] **Step 1: 实现 UI**

`PlanSetupScreen.kt` 在法考客观题 `ExamDateField` 后加：
```kotlin
if (state.checkpointExamDate.isNotBlank()) {
    TextAction(text = "清除客观题日期", onClick = { vm.setCheckpointExamDate("") })
}
```
（`TextAction` 已在同文件使用或导入；与现有按钮间距保持一致。）

- [ ] **Step 2: 保存载荷**

`OnboardingViewModel` 的 `ProfileReq` 构造改为：
```kotlin
checkpointExamDate = if (s.targetType == CHECKPOINT_TARGET_TYPE) s.checkpointExamDate.trim() else "",
checkpointExamLabel = if (s.targetType == CHECKPOINT_TARGET_TYPE && s.checkpointExamDate.isNotBlank()) {
    CHECKPOINT_EXAM_LABEL
} else {
    ""
},
```
说明：`ProfileReq` 的可空字段在序列化时用 `@EncodeDefault(NEVER)` 省略 null；这里恒传字符串（可为空串），服务端 Task 6 会把空串当成显式清除。目标切到非法考时也发送空串，清掉历史残留。

- [ ] **Step 3: 编译**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin`
Expected: PASS。

- [ ] **Step 4: 模拟器走查**

1. 法考档案已有客观题日期：设置页点「清除客观题日期」→ 保存 → 重进不再显示第二场考试。
2. 切到考研目标保存 → 服务端 Profile 的 checkpoint 为 null；切回法考不复活旧日期。
3. 手工在客观题日新增/编辑计划项 → 提示「客观题考试日当天不安排任务」。

- [ ] **Step 5: 报告**

---

### Task 13: 全量验收（服务端 + 客户端 + 模拟器）

**Files:** 无新增（验证任务）

- [ ] **Step 1: 服务端全量**

Run: `cd server && npm run typecheck && npm test`
Expected: 全绿。

- [ ] **Step 2: 客户端编译与单测**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin :app:compileDebugUnitTestKotlin :app:testDebugUnitTest`
Expected: 全绿。

- [ ] **Step 3: 模拟器走查（手工）**

1. 调整对话说「数学目标降到 2000 分钟」→ 出现「去口径调整目标」路由卡，不产调整单；点开口径面板可改。
2. 说「接下来每周三晚有课」→ 出现「去档案更新固定占用」路由卡，文案含「重新排方案」。
3. 说「明天出差三天」→ 产出调整卡：只列移动/缩短/删除；被删项只能是练习/复习类；确认后首页/计划页同步；撤销可恢复。
4. 首页计划任务显示章节/节奏徽标；点开为只读详情；删除走服务端；cadence 任务两次确认；断网删除失败提示且任务保留。
5. 法考：清除客观题日期、手工在客观题日加任务被拦、计划页倒计时不再显示客观题。
6. ADJUST 会话：从调整链路发起生成后杀进程重进 → 进度恢复；生成完成杀进程重进 → 草稿预览。

- [ ] **Step 4: 报告**

汇总测试输出、模拟器截图/说明、遗留项（L2 纯函数保留未接线、服务端调整任务仍进程内）。

---

## 自检记录

- Spec 覆盖：分离路由（Task 1/11）、重要度与取舍（Task 3/4/5）、lower_target 下线（Task 2）、checkpoint 清除（Task 6/12）、手工项校验（Task 7）、展示口径（Task 8）、Room/首页（Task 9/10）、ADJUST 恢复（Task 11）、验收（Task 13）。
- 跨任务类型一致：`Tier`、`planTaskBadges`、`InterviewMemorySheet` 等命名在任务间一致。
- 已知偏差：`adjustL2.ts` 纯函数与测试保留不接线，后续显式重排入口再清理（与 spec 3.2 一致）。