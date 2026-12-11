# 调整与大方案分离、首页投影与计划边界修复设计

- 日期：2026-12-11
- 状态：设计草案（待用户评审）
- 关联：`docs/superpowers/specs/2026-11-10-near-term-elastic-adjustment-design.md`、`docs/superpowers/specs/2026-12-11-plan-interview-adjust-goal-aware-design.md`、`docs/superpowers/specs/2026-12-11-interview-memory-preference-design.md`
- 范围：ADJUST 调整链路（只动任务安排）、首页 Room 投影徽标与删除确认、四个已知边界缺口（checkpoint 清除、手工 item checkpoint 校验、ADJUST 生成任务重启恢复、overview/capacityByWeekday 展示口径）。不含计划页全量展示改版（预算卡、章节筛选等）。

## 1. 背景与问题

### 1.1 调整链路仍在动大方案
- `adjust_scope`（改科目剩余量/里程碑）会触发 L2 语义重排并在确认后写回档案 brief（`service.ts:2546`）。
- `change_commitment`（每周固定占用变化）在调整链路里改 brief 并随调整单确认写档案（`service.ts:2244`）。
- 溢出方案 `lower_target` 会下调科目目标并写 `profileAfter`（`planOptions.ts:397`）。
- 这些都属于「计划层面」的修改。用户明确：调整器只处理**已实施层面**——改任务时间、为重要任务腾位置时可以去掉低重要任务；不动科目目标、里程碑、固定占用、阶段与文档。

### 1.2 重要度取舍只有用户话术能触发
`rankImportance` 只有 done/locked/cadence 固定、弱科/窗口内里程碑保护、用户明示 protect/elastic；系统从不主动把任务判成「可让」（`elasticAdjust.ts:382`）。确定性引擎只会顺延/压缩，从不主动删任务，导致「腾不出位置」时只能给方案卡或报容量不足，不能按重要度取舍。

### 1.3 首页 Room 投影缺字段、删除静默失败
- `TaskEntity` 没有章节/节奏字段（`Entities.kt:86`），首页任务卡无法显示计划页已有的章节/节奏徽标。
- 首页任务编辑器对云端计划任务调用 `saveTask`/`deleteTask` 时直接 return（`HomeViewModel.kt:347-357`），点保存/删除没有任何反馈。

### 1.4 四个已知边界缺口
- checkpoint 只能设不能清；手工计划项接口可把任务放到 checkpoint 日。
- ADJUST 会话重进时忽略存档里的 `jobId`，从调整链路发起、还在跑的生成任务无法恢复（`PlanInterviewViewModel.kt:264`）。
- `buildPlanOverview` 阶段容量按原始净空闲算、`capacityByWeekday` 含 checkpoint 日，与生成/预算的封锁口径不一致。

## 2. 目标与非目标

### 目标

1. 调整器定位为执行层：只对已实施任务（`plan_items` / Room 投影）负责，允许移动日期、缩短时长、按用户指令增删任务、按重要度取舍任务；任何调整单都不写 brief、不动阶段/里程碑/文档/固定占用。
2. 计划层面变化全部路由并建议重新排方案：改科目目标 → 口径页；长期/每周固定占用 → 档案页；考试日期/科目/章节掌握沿用现有路由。
3. 重要度规则分层 + 用户话术：系统按规则给出可让任务，腾不出位置时优先去掉低重要任务，保护/固定任务永不被删或缩。
4. 首页 Room 投影展示章节/节奏徽标；计划任务删除走服务端并做二次确认（cadence 两次确认）。
5. 修掉四个边界缺口，展示口径与生成/预算同源。

### 非目标（后续）

- 计划页全量展示改版（逐科预算进度、章节筛选、今日复习/模考分组、多科配色/空章节适配）。
- 调整链路重新生成整份计划（结构性变化仍走档案/口径 + 重新生成，不走调整器）。
- 服务端持久化调整任务（生成任务仍是进程内，靠草稿恢复）。
- 付费 LLM 评测。

## 3. 设计 A：调整器与大方案分离

### 3.1 边界：什么能在调整链路里做

| 操作 | 调整链路 | 说明 |
|---|---|---|
| 某几天没空/时间变少（不重复） | ✅ | `unavailable` / `reduce_capacity`，任务级腾挪 |
| 移动任务、指定日期新增/删除任务 | ✅ | `move_task` / `add_task` / `drop_task`，用户明确指令 |
| 重排落后任务/未来 N 天 | ✅ | `reschedule`，只动窗口内任务 |
| 锁定/解锁任务 | ✅ | `lock_task`，现有唯一确认前写库例外 |
| 按重要度取舍（去掉低重要任务） | ✅ | 新增确定性/方案卡能力，见 3.3 |
| 改科目剩余量/里程碑 | ❌ 路由到口径页 | `adjust_scope` → `route=brief_sheet, reason=scope` |
| 改每周固定占用/长期作息 | ❌ 路由到档案页 | `change_commitment` → `route=profile_setup, reason=commitment` |
| 考试日期/科目/章节掌握 | ❌ 沿用现有路由 | 不新增行为 |

**执行层原则**：调整器改的是「已实施的任务」——服务端 `plan_items`（首页/计划页 Room 投影的数据源）及其连带的日期、时长、保留/删除；计划本身（`Plan`/`PlanStage`、科目目标、里程碑、固定占用、考试日期、文档）对它只读。任何计划层面的改动都不猜、不硬套，返回路由并在回复里明确「这属于计划层面的大改，建议重新排方案」。

- 具体日期/一次性事件仍按 `unavailable` 处理；模型判定不出来时先追问，不猜成长期变化。`adjustIntent` 提示词写明：重复性「每周」占用 → `change_commitment`（只路由，建议重新排方案），具体某几天 → `unavailable`（可调整）。
- 调整窗口仍为默认 5 天、用户明确范围最多 14 天；自动后延 3 天。任务可以改日期/时长，但不越过科目里程碑（现有约束保留）。

### 3.2 服务端分离改造

- `service.adjust()`：
  - `change_commitment`、`adjust_scope` 在意图解析后、构造实际调整窗口与调整单之前直接返回路由响应（与 `change_exam_date` 等一致），不创建调整单、不写 brief。
  - 删除 `briefAfter = withCommitments(...)`、`withScope(...)`、`deferredProfileAfter`、`profileBeforeFor/attachProfile` 在调整链路里的使用；`briefAfter` 恒等于 `briefBefore`（checkpoint dayCap 仍为 0）。
  - 删除 `adjust_scope` 分支（含 `runAdjustL2Plan`、`trimToTarget` 的调用）；`runAdjustL2Plan` 下线，`adjustL2.ts` 的纯函数与测试本轮保留（不再被生产链路调用，后续做显式重排入口时再清理或接线）；`runIncrementalAdjust`/`validateIncrementalProposal` 保留。
  - `manualOption` 去掉 `profileAfter` 参数；新调整单的 `profileBeforeJson/profileAfterJson` 恒为 null。
  - 确认/撤销：保留对旧调整单 `profileAfterJson` 的兼容处理（旧草稿仍可确认/撤销），新调整单不再产生该字段。
- `planOptions.ts`：
  - 移除 `lower_target` 方案与 `buildLowerTarget`、`profileAfter` 字段；方案顺序变为 compress → spill → drop。
  - `BuildOptionsInput` 增加 `tiers?: Map<number, Tier>`；compress/drop/spill 按档位处理（见 3.3）。
  - `drop` 方案保留，改为按档位取舍（elastic → normal，protect/fixed 永不删）。
- `adjustIntent.ts`：保留 `adjust_scope`/`change_commitment` 两种 kind 用于识别与路由；系统提示注明「这两类只用于提示去口径/档案修改并建议重新排方案，不得产出调整内容」。
- `adjustIncremental` 不再自动调用：确定性引擎（含按档位取舍）是默认路径；确定性也解决不了时直接给方案卡（compress/spill/drop）。`runIncrementalAdjust` 与校验保留，后续如需可做显式「让 AI 再排一版」入口。

### 3.3 重要度分层与取舍规则

定级（`rankImportance`，可在 `elasticAdjust.test.ts` 单测到边界）：

1. **fixed**：`done`、`locked`、`cadence`（回炉/模考/自测）。永不移动、缩短、删除。
2. **显式话术**：用户本次说「重要/别动」→ protect；说「可以少点/可删」→ elastic。protect 优先于 elastic。
3. **protect**：弱科；科目里程碑落在当前窗口内；`chapterKind === 'learn'`（新学章节）；冲刺阶段（计划项 `priority >= 2`）的 `practice`/`review` 任务。
4. **elastic**：`chapterKind === 'practice' | 'review'`，且不属于弱科、科目里程碑不在窗口内、不处于冲刺阶段。系统可主动取舍。
5. **normal**：其余（无章节信息的老计划、复盘任务等）。

> 说明：老计划 `chapterKind` 为 null，系统不会主动判 elastic；用户仍可用「这项可以少点」触发。冲刺阶段不自动判可让，避免把最该保的复习/模考丢掉；该阶段只有用户点名才让。规则常量集中在一处，后续可按目标类型调。

取舍行为：

- **弹性引擎主路径**：`planElasticAdjustment` 在自动后延 3 天后仍有 overflow 时，先尝试丢弃「受事件波及日期上的 elastic 任务」再重放；只丢到刚好放得下为止，记录 `dropped` 与说明（「为重要任务让位」）。protect/fixed 不参与。
- **方案卡兜底**：`buildAdjustmentOptions` 的 compress 改为按档位缩（elastic 最低 50%、normal 最低 75%、protect 不缩）；drop 先 elastic 后 normal，protect/fixed 永不删；spill 不改 protect 任务的里程碑上限。溢出的保护任务无法安置时，该方案判不可行，继续报容量不足。
- **模型增量不再自动触发**：确定性引擎解决不了时给方案卡；`validateIncrementalProposal`（只有 elastic 可删、protect 不可缩、fixed 不可动）继续保留，后续做显式入口时复用。
- **建议强度提示**：放置仍以净空闲为硬上限；调整结果显示某天负载超过建议强度（净空闲 × 85%）时，调整卡加一句提示，不硬拦。
- 调整卡必须逐条列出删除项（现有 removed 变动 + `note`），确认前可撤销；确认后仍可用现有 undo 恢复。

### 3.4 客户端路由卡

- `adjust()` 返回 `route=brief_sheet, routeReason=scope`：卡片文案「科目目标/里程碑属于计划层面的大改，去口径页修改后重新排方案」，按钮「去口径调整目标」，打开现有 `PlanBriefSheet`。
- `route=profile_setup, routeReason=commitment`：卡片文案「长期/每周固定占用属于计划层面的大改，更新档案后重新排方案」，按钮「去档案更新固定占用」。
- `routeActionLabel`/`routeCardText` 补两个 reason；未知 reason 仍回落到「去档案修改」。

## 4. 设计 B：首页 Room 投影徽标与删除确认

### 4.1 数据与投影

- `TaskEntity` 新增 4 列（Room 迁移 9→10，全部带默认值）：
  - `planChapter: String?`（「章节名 · 轮次」展示串）
  - `planChapterKind: String?`（learn/practice/review）
  - `planMastered: Boolean = false`
  - `planCadence: String?`（weekly/mock/selftest）
- `PlanProjector.projectedTask()` 写入上述字段（来源 `PlanItemDto`）；手工任务保持 null。
- 这些字段只属于本地投影，不进入服务端 tasks 同步（服务端 `Task` 模型不加列）。

### 4.2 首页展示与编辑

- 首页任务行（`TaskListSection`）在计划投影任务上显示章节/节奏徽标；徽标文案复用计划页规则（学习/练习/复习/回顾、回炉/模考/自测），把 `PlanScreen` 的标签函数抽到共享文件、按基础字段入参，两个页面共用。
- 首页任务编辑器（`TaskEditSheet`）对 `isServerPlanItem()` 的任务改为只读：
  - 显示章节/节奏信息与「这是云端计划任务」说明；隐藏保存按钮，字段不可编辑。
  - 保留删除按钮：先通用二次确认；`planCadence != null` 时再弹一次「复习节奏任务删除后不会自动补回」，与计划页一致。
- 删除走服务端：
  - `HomeViewModel.deletePlanTask(task)`：`planItemId` 必填 → `DELETE /plans/items/:id` → 用返回的 plan 调 `repo.applyPlanProjection(plan, accountGuid, focusMinutes)`；失败保留任务并提示（snackbar），不先删本地。
  - 成功后 Room Flow 自动刷新首页；计划页下次刷新也一致。

## 5. 设计 C：四个边界修复

### 5.1 checkpoint 清除入口

- 服务端 `profileInputSchema.checkpointExamDate` 接受空串作为显式清除（与 `termWeekOneStart` 同语义）：`''` → 写 `null`，同时清空 `checkpointExamLabel`；`undefined` 仍表示「保留旧值」；合法日期照旧校验并必须早于最终考试日。
- 客户端：
  - `PlanSetupScreen` 法考日期输入旁增加「清除」动作（已有日期时显示），清空日期与标签，保存时发送空串。
  - `OnboardingViewModel` 保存时：目标为法考 → 按输入发送（空白就是空串，表示清除）；目标非法考 → 一律发送空串，清掉历史上残留的客观题日。服务端只在收到 `''` 时清空，`undefined` 仍保留旧值。
- 读路径一致性：`readBriefPayload().profile`、`serializeProfile`、`serializePlan` 只在 `targetType === '法考'` 时输出 checkpoint 字段；非法考档案即使库里有旧值也不下发（已有客户端的 gate 保留）。

### 5.2 手工 item 接口禁止 checkpoint 日

- `validateItemContent` 的 ctx 增加 `checkpointDate: string | null`（仅当计划 `targetType === '法考'`）。
- 计划项新增/编辑的目标 `planDate` 等于 checkpoint 日时，返回 `409 CHECKPOINT_DAY`，message「客观题考试日当天不安排任务，请换一天」，附 `{ date }`。
- 两个调用点（`updatePlanItem`/`addPlanItem`）都传入计划行的 checkpoint；既有落在 checkpoint 日的旧项在编辑时也会被拦下，提示先挪走。

### 5.3 ADJUST 会话进程重启恢复

- `PlanInterviewViewModel.beginSession()` 的 ADJUST 分支按 BUILD 分支同样的优先级恢复：
  1. 存档里有未确认草稿 → 直接进 DRAFT 预览（重新生成完成但 App 被杀的场景）。
  2. 存档里有 `jobId` → 恢复 `generating/progress/eta` 状态、`watchGeneration` + `pollGeneration`，进度条继续走；任务丢失时沿用 `recoverDraftAfterJobLoss()` 回捞草稿。
  3. 都没有 → 现有行为：进 CHATTING、恢复最近一张 draft 调整单。
- 调整请求本身仍靠「存档最后一条是 user → 重发 adjust()」恢复（现有逻辑保留）。
- 生成任务从 ADJUST 链路发起时 `persist()` 已保存 `jobId`；确认恢复分支读取同一字段。

### 5.4 overview / capacityByWeekday 展示口径

- `capacityByWeekday(brief, startDate, examDate, { blockedDates })`：被封锁的日期不计入每日平均（不是按 0 拉低平均）；`readBriefPayload` 传入计划档案的 checkpoint（仅法考）。
- `buildPlanOverview` 的 `stageCapacity` 与 `days` 同口径：blocked 日按 0 计入阶段容量，阶段目标按修正后的阶段容量比例分配；与传入的 `budget`（已按 blocked 构建）一致。
- 验收断言：法考计划的 `capacityByWeekday` 与有效容量不含 checkpoint 日；overview 各阶段原始容量之和等于 `budget.capacityMinutes`（净空闲口径；不含 85% 负载系数；封锁日对两者都为 0）。

## 6. 接口与数据变更汇总

- 服务端：
  - `POST /plans/adjust` 对 `adjust_scope`/`change_commitment` 返回 `{ adjustment: null, route, routeReason, reply }`，不写库。
  - `PUT /profile`：`checkpointExamDate: ""` 清除。
  - `POST/PATCH /plans/items`：checkpoint 日 → 409 `CHECKPOINT_DAY`。
  - `GET /plans/brief`、`GET /plans/:id/overview`：容量口径修正。
  - 调整单新记录 `profileBeforeJson/profileAfterJson` 恒为 null；旧记录兼容。
- 客户端：
  - Room `yanzhong.db` 9→10（task 加 4 列）。
  - `TaskEditSheet` 计划任务只读 + 删除确认；`TaskListSection` 徽标。
  - `HomeViewModel.deletePlanTask`。
  - `PlanInterviewViewModel` ADJUST 恢复分支。
  - `PlanSetupScreen`/`OnboardingViewModel` checkpoint 清除。
  - 路由卡 scope/commitment。

## 7. 验收

### 服务端单测

1. 分离：`adjust("把数学剩余量降到 2000 分钟")` → `route=brief_sheet/scope`，无调整单、brief 不变；`adjust("每周三晚上有课")` → `route=profile_setup/commitment`，无调整单、brief 不变。
2. 任务级：出差/生病/时间变少场景只产出任务变动；确认后 `UserProfile` 不更新（旧单兼容用例除外）。
3. 重要度：弱科/窗口内里程碑/learn → protect；practice/review（非弱科、无窗口内里程碑）→ elastic；用户话术覆盖规则；cadence/done/locked 恒 fixed。
4. 取舍：只有 elastic 会被自动丢弃，且只丢到刚好够；protect/fixed 不缩不删；方案卡删除项逐条进入 changes 且有说明；undo 可恢复。
5. checkpoint：手工新增/编辑到 checkpoint 日 → 409；`PUT /profile` 空串清除日期与标签；清除非法考残留值不影响其他字段。
6. 展示口径：`capacityByWeekday` 不含 checkpoint 日；overview 阶段原始容量与 `budget.capacityMinutes`（净空闲口径）一致。
7. 回归：现有调整/模式测试全部通过（含 L1、弹性引擎、方案卡、撤销）。

### 客户端

1. Room 迁移 9→10 正常打开；旧数据字段默认 null/false；投影写入四字段。
2. 首页计划任务显示章节/节奏徽标；编辑器只读；删除走服务端，失败提示，cadence 两次确认。
3. ADJUST 会话：生成中杀进程重进 → 进度继续；生成完成杀进程重进 → 草稿预览；两种都能确认/放弃。
4. 法考设置页可清除客观题日期；清除后底部/计划页不再显示旧 checkpoint；手工在 checkpoint 日加任务被拦下并提示。
5. 模拟器走查：`调整「出差三天」→ 调整卡列出去重后的移动/删除项 → 确认 → 首页/计划页投影一致`。

## 8. 风险与后续

- 自动丢弃 elastic 任务可能超出用户预期：只丢必要数量、只动受事件影响日期的可让任务、卡片逐条列明、确认前零副作用、确认后可撤销。
- 老计划没有 `chapterKind`，系统不会主动判可让；仅用户话术触发。可接受，后续可补「按阶段/优先级」规则。
- 目标/固定占用改为路由后，用户改目标多一步：这是「调整器不动大方案」的直接代价，卡片文案要说清。
- 首页删除依赖网络：失败不删本地，避免「删了又回来」。
- 生成任务仍在进程内，服务重启只能靠草稿恢复；调任务真正持久化留作后续。

## 9. 决策记录

- 2026-12-11：用户确认两份设计、先面谈后调整；本份为第二份。
- 2026-12-11：调整器定位为执行层——只对已实施任务（`plan_items` / Room 投影）及其连带展示负责；计划层面的改变一律不建议硬调，明确建议用户重新排方案。
- 2026-12-11：调整边界按「已实施层面」——可改任务时间、可去掉低重要任务给重要任务让位；不改科目目标/里程碑/固定占用/阶段/文档。
- 2026-12-11：重要度采用「规则分层 + 用户话术」，系统可主动判 elastic（练习/复习且远离里程碑/非弱科）；冲刺阶段不自动判可让。
- 2026-12-11：确定性引擎为默认路径，`adjustIncremental` 不再自动调用；调整结果超过建议强度（85%）只在卡片提示。
- 2026-12-11：首页计划任务删除走服务端，cadence 二次确认；徽标进入 Room 投影。
- 2026-12-11：四个边界缺口（checkpoint 清除、手工 item 校验、ADJUST 恢复、展示口径）随本份一起交付。