# 计划交流与调整升级设计（目标感知 + 双考试日期）

- 日期：2026-12-11
- 状态：设计草案（待用户评审）
- 关联：`docs/superpowers/specs/2026-12-10-plan-quality-knowledge-base-design.md`、`docs/superpowers/knowledge/2026-12-11-general-exam-planning-knowledge-system.md`
- 范围：生成计划前的 AI 面谈（交流）、有情况时的 AI 调整（改计划）、结构性变化路由、法考客观/主观双考试日期；不含计划页全量展示改版（章节徽标/预算卡等另立）。

## 1. 背景与问题

生成框架在 2026-12-11 扩到了多目标类型（考研/考公/法考/专升本 + 「其他」按科目签名识别教资/CPA/雅思/四六级）、章节级排期、复习节奏（每周错题回炉/每四周模考/阶段末自测）和阶段化配比。但两条用户对话链路没有跟上：

### 1.1 生成前的「交流」仍是考研专用
- `aiCoach.ts` 的系统提示写死「资深中国考研全程规划师」「按考研常识估算」，提问顺序是目标院校/专业/数英政专；考公、法考、专升本、其他用户会被问错问题、估错剩余分钟。
- 泛称科目判断不分目标类型：`英语/数学/专业课` 一律要求澄清（`GENERIC_SUBJECT_NAMES`）。专升本预设的「英语」会被追问「英语一还是英语二」，是 bug。
- 面谈不知道 GoalProfile、阶段原型、内容包估时、真实容量、已掌握章节；估算没有锚点，容易和预算/容量对不上。
- 面谈与口径确认各管一摊：已掌握章节在口径选择器里，面谈接不住「某章学完了」。

### 1.2 「改计划」不知道章节与复习节奏
- `adjustL2.ts` 的提示写死「你是考研备考计划的重排引擎」。
- 调整快照 `AdjustableItem` 只有 subject/title/date/minutes/locked/startTime/slot；移动任务会丢章节归属，新增任务没有章节；`cadence` 未落库，**回炉/模考/自测会被当成普通任务挪走或删掉**。
- 结构性变化（考试延期、长期作息变化、加减科目、章节学完）没有路由，容易用 14 天窗口的 L2 硬套。
- 调整卡只显示日期/标题，用户看不出复习任务是否被保留、章节是否被改动。

### 1.3 法考双考试日期
法考有客观题、主观题两个考试日期（间隔约一个月）。当前档案只有一个 `examDate`，只能「一个阶段一份计划」；用户要求这一轮支持双日期，使一份计划覆盖到主观题考试，客观题日期作为阶段闸门。

## 2. 目标与非目标

### 目标
1. 面谈按目标类型提问与估算，不再把考研话术套到其他目标；修复泛称科目 bug。
2. 改计划保留章节归属与复习节奏；复习节奏任务默认固定，AI 调整不能静默移动/删除。
3. 结构性变化有明确路由：临时没空（L2）→ 长期作息（口径）→ 考试日期（档案）→ 科目/目标（口径）→ 章节掌握（选择器）。
4. 法考支持客观/主观双日期：一份计划到主观题考前一天，客观题日期作为强制阶段边界与里程碑。
5. 所有新字段与流程向后兼容：旧计划、旧客户端不受影响。

### 非目标（后续）
- 计划页全量展示改版（章节徽标、预算卡、章节进度面板）另立 spec；本轮只做与调整透明度相关的最小展示（节奏/章节标签、调整卡）。
- 教资/CPA/雅思/四六级的固定内容包（仍走通用 playbook + 科目签名识别）。
- 两次以上的考试节点（如教资笔试/面试 + 其他）扩展；本轮只支持一个 checkpoint。
- 付费 LLM 评测（用户要求不跑；用 stub + 模拟器验收）。

## 3. 总体设计

### 3.1 GoalContext（服务端共享上下文）

新增 `server/src/modules/planning/goalContext.ts`，把两条链路需要的目标信息一次组装好：

```ts
type GoalContext = {
  targetType: string
  profile: GoalProfile | null            // resolveGoalProfile(targetType, subjects)
  archetypes: StageArchetype[]           // stageArchetypesForGoal
  subjectBriefs: Array<{
    name: string
    pack: { name: string; totalEstHours: number; chapterCount: number } | null
    masteredChapters: string[]
    progress: string
    scope: string
    remainingMinutes: number
    estimated: boolean
  }>
  capacity: { weeklyMinutes: number; totalMinutes: number; effectiveMinutes: number }
  exam: { finalDate: string; checkpointDate: string | null; checkpointLabel: string | null }
  budget: { targetMinutes: number; perSubject: Array<{ name: string; budgetMinutes: number }> } | null
}
```

- 面谈：用 `subjectBriefs` 注入估时锚点与已掌握章节，用 `capacity` 让模型知道可行性。
- 调整：用 `profile`/`archetypes` 生成目标无关的 L2 提示与阶段/里程碑上下文。
- 生成：可复用同一份 targetType/profile（不强制改造现有生成链路）。
- 不新增持久化表；由现有 profile/brief/pack/budget 派生。

### 3.2 面谈升级（goal-aware interview）

**提示结构拆分**：系统提示保留通用规则（每轮一问、JSON、brief 累积），新增「目标类型分型段」：

| 目标 | 关键问题 | 估算锚点 |
|---|---|---|
| 考研 | 目标院校/专业、数英政专进度、薄弱环节 | playbook/pack estHours |
| 考公 | 目标省市/岗位、行测申论基础、每日模块量 | 行测/申论 pack estHours |
| 法考 | 客观/主观阶段与日期、八科进度、真题轮次 | 八科 pack estHours |
| 专升本 | 省份/专业、公共课与专业课 | 专升本 pack estHours |
| 其他（签名识别） | 教资学段学科 / CPA 科目搭配 / 雅思目标分 / 四六级级别 | 对应 family 经验值 |

- `profileContext` 增加：目标类型、阶段原型名、各科 pack 总学时、已掌握章节、真实容量、两个考试日期；明确「不要问已确认事实」。
- **估时公式**：有 pack 的科目 `remainingMinutes ≈ totalEstHours×60×(1−进度比例)`；无 pack 用 family 默认；`estimated=true`。提示中给每周/总容量，要求估算先能装进容量，装不下就在面谈里提示取舍。
- **泛称科目**：只有考研把「英语/数学/专业课」当泛称；其他目标按预设科目原样接受（修复专升本「英语」bug）。
- **已掌握章节**：口径选择器仍是权威；面谈只确认「你勾了这几章已掌握，我会排成回顾」，不逐章追问。brief JSON 增加可选的 `masteredChapters` 透传（已有 schema 支持）。
- **双日期**：法考面谈必须知道客观/主观日期；问题围绕「客观题前八科进度/真题轮次、主观题案例与法条定位」。
- 客户端 `PlanInterviewScreen`：顶部显示目标类型与将采用的阶段结构（「法考：精讲→真题→客观冲刺→主观冲刺」）；快捷选项仍由模型给出。

### 3.3 改计划升级（chapter/cadence-aware adjust）

**数据**：`plan_items` 增加 `chapterKind`、`mastered`、`cadence`（均可空/默认），落库、`serializePlan`、调整快照全部透传；`AdjustableItem`/`WindowSnapshotItem` 增加 `chapterId/chapterTitle/chapterKind/mastered/cadence`。

**L2 规则**：
- 复习节奏任务（cadence=weekly/mock/selftest）视为**固定项**：从可重排集合剔除，其分钟从当天可用容量中扣除；快照里原样保留，L2 输出不得出现/改动它们。
- 移动任务复用原 `chapterId/chapterKind/mastered`；新增/合并任务按目标日所在周挂章节（复用 `chapterFieldsForSyllabus` 的匹配逻辑，服务端做，不让模型编）。
- L2 提示改为目标无关（「备考/冲刺计划重排引擎」），带上目标类型、阶段相位、里程碑、固定复习任务说明。
- `validateL2` 增加：固定项必须原样在场；章节字段只允许服务端回填，模型输出不携带。
- `adjustIntent` 的窗口任务摘要带 `回炉/模考/自测` 标记；用户说「别动模考」可定位并 lock。

**调整卡**：展示章节/节奏标签；固定复习任务单列「已保留」；删除/移动 cadence 任务必须二次确认。

### 3.4 结构性变化路由

调整入口识别「不是这几天」的变化，路由到正确流程：

| 用户说法 | 识别 | 动作 |
|---|---|---|
| 明天/这周没空、时间变少 | unavailable/reduce_capacity | L2 窗口重排 |
| 以后晚上没空、开学/放假作息变了 | 长期作息 | 口径 patch（availability/periods）+ 重新生成 |
| 客观题/主观题/考试日期延期 | 日期变更 | 档案 patch（examDate/checkpoint）+ 重新生成 |
| 加/减科目、换目标、调剩余量/里程碑 | adjust_scope / 科目变更 | 口径 patch + 重新生成（小改走 adjust_scope） |
| 某章学完了 | masteredChapters | 章节选择器 patch + 重新生成 |
| 想轻松点/保重点 | elastic | 现有弹性引擎 |

- 服务端返回结构化的 `route`（l2 / brief_patch / profile_patch / regenerate），客户端展示对应确认页与成本提示（「这会重新生成计划」）。
- 重新生成沿用现有 `stale` 机制与生成闸门；确认前不写库。

### 3.5 法考双考试日期（本轮支持）

**数据与语义**
- `UserProfile` 增加 `checkpointExamDate DateTime?`、`checkpointExamLabel String?`（如「客观题」）；`examDate` 保持**最终考试日**（主观题），计划末日 = `examDate-1`。
- `Plan` 快照同样存 checkpoint 两列，用于历史计划展示与重新生成。
- 校验：`checkpointExamDate < examDate`、均晚于今天；最多一个 checkpoint；UI 仅对法考展示第二个日期字段（API 接受任意目标，为将来教资笔试/面试留口）。

**生成**
- 骨架提示明确：「计划到主观题考前一天；客观题日期是强制阶段边界；客观前完成八科真题与背诵，客观后只安排主观题案例、法条定位与模拟」。
- 阶段归一化：任何跨越 checkpoint 的阶段在 checkpoint 处**强制拆成两段**（前段保留原名/策略，后段补「主观冲刺」默认策略）；阶段原型库的法考四段在双日期下变为：精讲 → 真题 → 客观冲刺（截止 checkpoint）→ 主观冲刺（checkpoint+1 至 examDate-1）。
- 阶段边界与 syllabus：客观冲刺为 strengthen 相位、主观冲刺为 sprint 相位；review 单元落主观冲刺，practice 落客观冲刺；复习节奏任务按阶段注入。
- 里程碑：checkpoint 作为一个全局阶段里程碑写入计划（「客观题考试」），计划书与计划页展示两个日期；确定性校验增加 `CHECKPOINT_RANGE`（阶段边界必须覆盖 checkpoint；只有双日期时才校验）。

**面谈**
- 法考面谈上下文给出两个日期；问题区分客观/主观进度；估算以最终日期前的总容量为准，并提醒客观前的硬闸门。

**改计划**
- 「客观题延期/提前」改 `checkpointExamDate`；「主观题延期/提前」改 `examDate`；两者都走「档案 patch + 重新生成」，不允许用 14 天 L2 硬套。
- 改后重新跑生成闸门；旧计划保留历史。

**客户端**
- `PlanSetupScreen`/档案页：法考显示「客观题日期（可选）」与「主观题日期」；其他目标只显示一个日期。
- `PlanScreen` 概览：显示「下一场：客观题 9/xx / 主观题 10/xx」；倒计时优先取 checkpoint（若未过），否则取最终日期。
- 计划书：阶段名体现「客观冲刺/主观冲刺」，关键时间线包含两个日期。
- `PlanBriefSheet`：展示两个日期；调整路由在双日期下识别两种延期。

## 4. 数据与接口变更

### 4.1 Prisma
- `PlanItem`：`chapterKind String? @db.VarChar(8)`、`mastered Boolean @default(false)`、`cadence String? @db.VarChar(8)`。
- `UserProfile`：`checkpointExamDate DateTime?`、`checkpointExamLabel String? @db.VarChar(16)`。
- `Plan`：同上两列（快照）。
- 全部可空，`prisma db push` 向后兼容；旧数据无值。

### 4.2 序列化
- `PlanItemDto`：`chapterId`、`chapterKind`、`mastered`、`cadence`。
- `PlanDto`：`checkpointExamDate`、`checkpointExamLabel`；`PlanStageDto` 增加可选 `phase`。
- `ProfileDto`/`BriefPayload`：`checkpointExamDate`、`checkpointExamLabel`。
- 调整快照与调整单：同上章节/节奏字段（仅服务端内部 + 调整卡展示需要的公开字段）。

### 4.3 接口
- `PATCH /profile`、`PATCH /plans/brief` 接受 checkpoint 字段（schema 校验）。
- `POST /plans/adjust` 返回 `route` 字段（l2 / brief_patch / profile_patch / regenerate）与对应确认载荷；旧客户端忽略。
- `GET /plans/:id/overview` 增加 checkpoint 与阶段边界信息（可选）。

## 5. 客户端改动（本轮最小集）

- 面谈页：目标类型/阶段结构头部；法考双日期展示。
- 口径页：法考第二个日期输入；章节选择器保持权威。
- 调整卡：章节/节奏标签、「复习任务已保留」、结构性变化的路由提示。
- 任务编辑：显示 cadence/章节；移动/删除 cadence 任务二次确认。
- 计划页：概览卡显示两个考试日期与下一场倒计时；任务卡增加 cadence/章节徽标（最小展示，支撑调整透明度）。
- 房间/首页每日清单：若缓存计划项，需同步新字段（Room 迁移）。

## 6. 兼容与发布

1. 服务端先上（字段可空、接口可选），旧客户端无感。
2. Android DTO/Room 迁移 → 面谈/口径/调整/计划页 UI。
3. 下一版 versionCode ≥19 OTA；旧计划不 backfill，cadence/chapterKind 为空时只显示旧样式。
4. 双日期只对法考 UI 开放；API 通用。旧档案无 checkpoint，计划行为不变。
5. 不跑付费 LLM 评测；用 stub AI + 固定对话脚本 + 模拟器走查。

## 7. 验收

### 服务端
- GoalContext 单测：目标识别、pack 估时、容量、checkpoint。
- 面谈脚本（stub）：考研/考公/法考（双日期）/专升本/其他五类；断言问题与估算锚点符合目标，泛称 bug 修复。
- 调整：出差一周、周末补课、生病、落后重排四场景；断言 cadence 全保留、章节覆盖不下降、总量守恒、固定项不在 L2 输出。
- 双日期：checkpoint 阶段拆分、CHECKPOINT_RANGE、面谈上下文、调整路由（客观/主观延期）。
- 全部现有测试保持通过；新增字段序列化测试。

### 客户端
- 模拟器：法考双日期建档 → 面谈 → 口径 → 生成 → 计划页两日期/边界 → 调整「客观题延期」→ 重新生成确认。
- 专升本面谈不再被问「英语一还是英语二」。
- 调整出差场景：复习任务保留标记可见；手动删 cadence 有二次确认。
- 旧计划（无新字段）显示不崩。

## 8. 风险与后续

- 双日期把「法考主观冲刺」压进同一份计划；若用户只报客观题，仍按单日期生成。
- 结构性变化重新生成会消耗 LLM 额度：客户端必须展示成本提示与确认。
- 计划页全量展示（章节进度、预算卡、筛选）另立 spec；本轮只做调整透明度相关的最小展示。
- 教资/CPA/雅思/四六级仍无固定内容包，面谈按 family 估时；后续补包。

## 9. 决策记录

- 2026-12-11：用户确认 P0–P3 范围，并要求本轮支持法考客观/主观双考试日期；不跑付费评测。
- 设计取舍：一份计划到最终考试日 + checkpoint 硬边界（而非两份计划），减少用户二次建档；档案仍以一个最终日期驱动倒计时，checkpoint 只影响阶段/里程碑/展示。
- 复习节奏任务对 AI 调整固定、对用户手动可改（需确认），避免 P2 成果被静默删掉。
- 2026-12-11 执行裁定（Room/首页）：首页/房间的 Room 投影 `cadence/chapterKind/mastered` 徽标与删除二次确认**延后到「计划页展示」专项**；首页仍按普通任务展示，计划页与调整卡承担透明度与二次确认。原因：该投影不在本次两条对话链路的验收范围，首页 UI 需独立 Room 迁移与模拟器验收。