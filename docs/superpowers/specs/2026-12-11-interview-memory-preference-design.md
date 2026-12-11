# 面谈无轮数上限、上下文记忆与偏好征求设计

- 日期：2026-12-11
- 状态：设计草案（待用户评审）
- 关联：`docs/superpowers/specs/2026-12-10-plan-quality-knowledge-base-design.md`、`docs/superpowers/specs/2026-12-11-plan-interview-adjust-goal-aware-design.md`
- 范围：生成计划前的 BUILD 面谈链路（`aiCoach.ts` / `POST /plans/interview` / 面谈页）。不含 ADJUST 调整链路（另立设计）、计划页与首页展示（另立）。

## 1. 背景与问题

现有面谈已经目标感知、能产出累积 brief，但对话长度与记忆是硬截断：

| 现状 | 位置 | 问题 |
|---|---|---|
| `MAX_INTERVIEW_TURNS = 8` 强制收尾 | `aiCoach.ts:22` | 聊到第 8 轮不管信息是否够都强制 done；用户无法继续补充想法 |
| `MIN_INTERVIEW_TURNS = 3` 才允许 done | `aiCoach.ts:20` | 问卷已确认全部事实时仍要凑 3 轮 |
| 只带最近 24 条、每条 1000 字 | `aiCoach.ts:30-31` | 更早的对话被静默丢弃，模型「记不住前面说过什么」 |
| 中途 brief 不回传、不落库 | `service.ts:1868,1877` | 模型每轮要从对话里重建完整 brief；对话一长，已确认事实随截断一起丢 |
| 无偏好/想法环节 | `SYSTEM_PROMPT` | 只问事实，不问考生希望计划偏稳妥还是冲高，生成方向全靠模型猜 |
| 回复 ≤100 字、固定两段 | `aiCoach.ts:27,72` | 语气像问卷机器人，无法给多维权衡建议 |
| HTTP 层 `messages.max(60)` | `routes.ts:70` | 取消轮数上限后必然撞 400 |

用户要求：对话不设长度限制，信息够了就能生成；要询问考生的想法意见（多维权衡、不能人机问答）；上下文记忆可借鉴开源方案，避免模型遗忘。

## 2. 目标与非目标

### 目标

1. 取消固定轮数上限：`done` 由「AI 判定 + 服务端事实齐 + 偏好已问」决定，不再按轮次强制收尾。
2. 长对话不丢上下文：摘要缓冲（客户端携带）+ 结构化 brief 草案（客户端携带）双通道记忆；进程被杀、退出重进可续。
3. 收尾前征求一次计划偏好/想法，写入 `brief.preference`，生成时作为「考生偏好」喂给计划器。
4. 回复更像真人：先接话、可给多维权衡建议、最后一行仍是唯一问题；长度上限放宽到约 250 字。
5. 记忆透明：面谈页提供「记忆/上下文」面板（占用百分比、分类明细、已折叠条数），支持手动压缩早期对话并提示消耗。
6. 全部新字段可选，旧客户端、旧计划行为不变。

### 非目标（后续）

- ADJUST 调整链路（调整与大方案分离、重要度取舍）另立设计。
- 服务端持久化会话表、跨设备/重装续聊（本轮仍是本机会话存档）。
- 计划页/首页展示改版（Room 徽标、删除确认）。
- 付费 LLM 评测（用户要求不跑；用 stub + 单测 + 模拟器走查）。

## 3. 总体设计

面谈接口保持无状态：客户端每次携带「摘要 + 未折叠消息 + brief 草案」，服务端只推进一轮。记忆分两层：

- **摘要记忆**（`memory`）：旧对话的语义压缩，保留考生原话里的偏好、顾虑、自评与未解决的话题；≤800 字。
- **结构化记忆**（`briefDraft`）：累积的 `PlanBrief` 全量 JSON（不透明字符串），保证科目/作息/里程碑等事实不随对话截断丢失。

```
客户端存档(SharedPreferences)
  ├─ messages(完整，用于展示)
  ├─ memory(摘要) + foldedCount(已折叠消息数)
  └─ briefDraft(上一轮归一化 PlanBrief JSON)
        │  请求: messages[foldedCount:] + memory + briefDraft
        ▼
服务端 interview()
  ├─ 溢出消息(超出最近 24 条) + 旧 memory → foldInterviewMemory() → 新 memory
  ├─ knownBrief = mergeBrief(档案 brief, briefDraft)
  ├─ 面谈模型输入 = 系统提示 + memory + 档案上下文 + 最近 24 条
  ├─ done = 模型 done && facts.ready && preference 非空
  └─ 响应: reply/options/done/brief + memory + foldedCount + briefDraft
```

### 3.1 收尾门槛（取消轮数上限）

- 删除 `MAX_INTERVIEW_TURNS` 的强制收尾分支与 `turns >= MIN_INTERVIEW_TURNS` 的 done 门槛；`MIN_INTERVIEW_TURNS` 仅作为提示词里的沟通建议，不再参与判定。
- `done = modelSaysDone && facts.ready && preferenceReady`：
  - `facts.ready` 沿用 `assessPlanningFacts`（正式科目、真实空闲、固定占用确认、容量覆盖里程碑）。
  - `preferenceReady = brief.preference.trim().length > 0`。
- 服务端按已知 brief 在 user prompt 里加收尾引导：
  - 事实未齐：沿用「继续追问」措辞。
  - 事实已齐、偏好未问：要求本轮最多再问一个偏好问题，不要输出 done。
  - 事实与偏好都齐：要求本轮收尾（`done=true`），不要再提问。
- 兜底（沿用现有「差项提示」模式）：模型输出 done 但偏好为空时，服务端返回 `done=false`，在模型回复末尾补一句偏好问题，并给快捷选项 `["稳妥保底","均衡安排","冲一把"]`；模型下一轮写入 `preference` 后才放行。此兜底只在模型未按提示提问时出现。
- `force` 参数保留兼容：老客户端传 `force=true` 时仍可跳过偏好门槛（新客户端不使用）。
- 不再设轮数硬上限。每轮都有 token 计量与额度闸门，成本由既有配额体系兜底。

### 3.2 摘要缓冲记忆

**窗口与折叠**

- 模型窗口：最近 24 条消息（12 轮），与现状一致。
- 请求里的 `messages` 为「客户端尚未折叠的消息」。超过 24 条时，服务端把溢出部分（`messages[0 .. len-24)`）连同旧 `memory` 交给 `foldInterviewMemory()` 压缩成新摘要，仅把「新摘要 + 最近 24 条」送入面谈模型。
- 响应返回 `foldedCount`（本次从请求列表中折叠的消息数）与 `memory`；客户端把 `foldedCount` 累加进本地游标，下次只发游标之后的消息。
- 本轮面谈调用失败时不返回新 memory/foldedCount，客户端游标不动，下轮重试折叠（最多重复一次摘要成本，不丢事实）。

**摘要调用**

- `foldInterviewMemory(memory, overflow)`：`chatComplete({ feature: 'interview', maxTokens: 600, temperature: 0.2 })`，纯文本输出。
- 保留内容：已确认事实（科目、作息、目标、进度、资料）、考生原话中的偏好/顾虑/自评、未解决的追问或分歧、考生明确要求记住的事。
- 禁止：编造、写计划正文、输出 Markdown；总长 ≤800 字。
- 失败处理：捕获异常，记录 warn，保留旧 memory，返回 `foldedCount=0`；本轮仍只把最近 24 条送入面谈模型，面谈继续，不 502。

**结构化 brief 草案**

- 服务端每轮把归一化后的 `PlanBrief` 以 `briefDraft` 字符串返回（完整 JSON，含 `periods`、`preference` 等服务端字段）。
- 下一轮请求带回 `briefDraft`，服务端 `knownBrief = mergeBrief(档案 brief, normalizeBrief(briefDraft))`：档案已确认的作息/固定占用仍锁定，草案补全面谈新增事实。
- 中途 brief 仍不写入 `UserProfile.briefJson`；只有 done 时落库（现有行为）。
- 作用：即使摘要与窗口都没覆盖到，结构化的科目/剩余量/里程碑也不会丢，避免模型每轮重建 brief。

**兼容**

- 请求带 `memory === undefined` 且无 `briefDraft` 视为旧客户端：不做折叠、不带摘要，退回现有「截断到最近 24 条」行为。
- 响应新增字段对旧客户端无感（忽略未知键）。

### 3.3 想法/偏好征求

- `PlanBrief` 新增可选 `preference: string`（≤200 字，空串表示未问）。
- 提示流程：
  1. 必要事实齐后、收尾前，必须问一次计划倾向：「你更希望计划稳妥保底、均衡，还是冲一把？为什么？」可按目标类型补一个学习方式子问题（看课/刷题/背诵为主），但本轮仍只问这一件事。
  2. 问之前先用 1–2 句给多维权衡（如「冲一把上限高，但每周缓冲会变薄；保底稳，但可能浪费你的基础」），再提出问题。
  3. 考生回答后把结论写进 `preference`（可含原话关键词）；考生说「你定/无所谓」写「无特别偏好，按均衡安排」。
  4. 考生若已主动表达过偏好，可直接写入并跳过提问。
- 生成消费：`briefToPrompt` 增加「考生偏好:…」一行；`canonicalBrief` 仅在 `preference` 非空时纳入哈希（与 `termWeekOneStart` 同一写法），旧 briefHash 不失效。
- 客户端不加新页面；偏好问题走现有对话与快捷选项，输入框仍可自由输入。

### 3.4 真人口吻与回复长度

- 系统提示规则重写：
  - 先具体回应考生上一句（可引用原话关键词），禁止「好的/明白」式模板开头，禁止连续两轮同一句式。
  - 考生反问或闲聊：先用 1–2 句回答，再把话头拉回本轮要问的一件事。
  - 可以给一句真实判断或权衡，但只能有一个问题；禁止清单、序号、Markdown。
  - 不复述已确认事实；不把用户说过的话原样念回去。
- 回复长度：提示词要求 ≤250 字；服务端 `MAX_REPLY_LENGTH` 100 → 300（`clipReply` 仍保留换行，客户端按「最后一行问句」高亮，现有 `replyParts` 逻辑不变）。
- 快捷选项仍 2–4 个、每个 ≤14 字，必须能直接回答最后那个问题；偏好轮用「稳妥保底 / 均衡安排 / 冲一把」一类互斥选项。
- 输入框占位文案改为「回答，也可以说说你的想法」。

### 3.5 记忆透明度面板与手动压缩

参照 IDE 的「上下文窗口」体验，让考生随时知道面谈记忆占了多少、由什么组成：

- **入口**：面谈页顶部增加「记忆 N%」小胶囊（首次面谈响应后出现），点击打开底部「面谈记忆」面板（复用 AppSheet）。
- **面板内容**：
  - 总占用进度条 + 百分比（约数），说明「超过 24 条会自动把早期对话收进摘要，不压缩也能继续聊」。
  - 分类明细（小圆点 + 名称 + 百分比）：系统提示词、备考档案与目标、摘要记忆、最近对话。
  - 脚注：已折叠 N 条 · 摘要 M/800 字 · 上轮实际输入 tokens（取自现有 usage，缺省隐藏）。
  - 主按钮「压缩早期对话」：把较早消息摘要进记忆，保留最近 4 条；说明「需等待片刻，消耗少量 AI 额度」；没有可折叠内容或正在请求时禁用。
- **手动压缩接口**：`POST /plans/interview/compress`，请求 `{ messages, memory }`，返回 `{ memory, foldedCount, context, usage }`；复用 `foldInterviewMemory()`，只折 `messages` 除最后 4 条外的部分。失败 502 时保留原记忆并提示重试，不丢消息。
- **占用口径**：服务端按字符估算 tokens（CJK 约 1 字 1 token，非 CJK 约 4 字符 1 token），预算取 `INTERVIEW_CONTEXT_BUDGET_TOKENS`（默认 32768），百分比标注「约」；实际 `promptTokens` 如有则在脚注展示，不参与进度条。
- **自动折叠提示**：普通面谈响应 `foldedCount > 0` 时，对话区顶部显示一条非持久提示「已把较早的 N 条对话收进记忆」，点击打开面板；不写入消息历史。

## 4. 接口与数据变更

### 4.1 HTTP（`POST /plans/interview`）

请求新增（全部可选）：

```ts
{
  messages: Array<{ role: 'user' | 'assistant'; content: string }>, // 未折叠消息，≤200 条
  memory?: string,        // 摘要，≤2000 字；服务端超过 800 字截断后使用
  briefDraft?: string,    // 上一轮返回的 PlanBrief JSON（不透明字符串，≤20000 字）
  force?: boolean         // 旧客户端兼容
}
```

响应新增：

```ts
{
  reply: string,
  options: string[],
  done: boolean,
  brief: PlanBrief | null,  // 除 needProfile 分支外，每轮都返回合并后的简报（旧客户端本就容错）
  briefDraft?: string,      // 归一化 PlanBrief JSON，供下一轮携带
  memory?: string,          // 更新后的摘要
  foldedCount?: number,     // 本次从请求列表中折叠的消息条数（客户端游标增量）
  context?: {               // 上下文占用（估算），记忆面板展示
    usedTokens: number
    budgetTokens: number
    percent: number
    breakdown: { systemPrompt: number; profile: number; memory: number; messages: number }
    memoryChars: number
  },
  needProfile?: boolean,
  usage?: UsageSummary
}
```

- `routes.ts` 的 `interviewSchema`：`messages.max(60)` → `max(200)`，单条仍 8000；新增 `memory`、`briefDraft` 长度校验。客户端正常只发未折叠窗口（不超过约 30 条），200 是摘要反复失败时的安全上限。
- 新增 `POST /plans/interview/compress`：`requireAuth + apiLimit + aiAccessGate + aiUsageMeter`，请求 `{ messages, memory? }`，返回 `{ memory, foldedCount, context, usage, serverTime }`；只折叠除最后 4 条外的消息，没有可折叠内容时返回 `foldedCount=0`（不调模型）。
- `service.interview()` 透传 `memory/briefDraft`，返回新增字段；`needProfile` 分支保持不变。

### 4.2 服务端内部

- `aiCoach.ts`
  - `InterviewInput` 增加 `memory?: string`（brief 草案由 service 合并后沿用现有 `brief` 字段传入）。
  - `InterviewResult` 增加 `memory?: string`、`foldedCount?: number`、`context?: InterviewContextStats`。
  - 新增 `foldInterviewMemory()`（支持 `keepRecent`，默认 24）、`INTERVIEW_MEMORY_WINDOW = 24`、`MAX_MEMORY_LENGTH = 800`、`INTERVIEW_CONTEXT_BUDGET_TOKENS`（env，默认 32768）、`estimateTokens()` 与 `buildInterviewContextStats()`。
  - `runPlanInterview`：折叠 → 合并 knownBrief → 构造 prompt（含 memory 段）→ 解析 → 判定 done/preference → 统计 context → 返回。
  - 新增 `compressInterviewMemory()`：手动压缩入口，只折最后 4 条之前的消息；不足 5 条时不调模型。
- `service.ts`
  - `interview()` 透传 `memory/briefDraft`，返回 `memory/foldedCount/context/briefDraft`；`needProfile` 分支不返回 context。
  - 新增 `compressInterview()`：读取档案（不需要 brief，仅用对话与旧摘要），调用 `compressInterviewMemory()` 并返回结果；AI 未配置时 503，与面谈一致。
- `document.ts`
  - `PlanBrief.preference?: string`；`EMPTY_BRIEF` 加空串；`normalizeBrief`（截 200）、`mergeBrief`（补丁非空才覆盖）、`briefIsEmpty`（计入 preference）、`briefToPrompt`（输出「考生偏好」）。
- `planBudget.ts`
  - `canonicalBrief`：仅当 `preference` 非空时写入哈希。
- 不新增数据库表/列；`preference` 随 `UserProfile.briefJson` 持久化。

### 4.3 客户端

- `Api.kt`：`InterviewReq` 增加 `memory`、`briefDraft`；`InterviewResp` 增加 `memory`、`foldedCount`、`briefDraft`、`context`（`PlanBriefDto` 保持展示用途，草案用字符串避免字段漂移）；新增 `InterviewCompressReq/Resp`。
- `PlanInterviewViewModel.kt`
  - `InterviewUiState` 增加 `contextStats`、`showMemorySheet`、`compressing`、`memoryNotice: Int?`（自动折叠提示条数）。
  - `InterviewSessionSnapshot` 增加 `memory: String?`、`foldedCount: Int = 0`、`briefDraft: String?`（contextStats 不持久化，下一轮重新计算）。
  - `advance()`：发送 `messages.drop(foldedCount)`（超过 200 条时只取最近 200 条并记日志）+ `memory` + `briefDraft`；成功后 `foldedCount += resp.foldedCount`、保存 `memory/briefDraft/contextStats`，`foldedCount > 0` 时置 `memoryNotice`；保留现有 `persist()` 时机。
  - 新增 `compressMemory()`：调用 `POST /plans/interview/compress`，成功后 `foldedCount += resp.foldedCount`、更新 `memory/contextStats` 并 `persist()`；402/额度不足复用现有 quota 弹层，失败保留原状并提示。
  - 恢复会话：读回三个字段；存档损坏仍按现有容错忽略。
- `PlanInterviewScreen.kt`
  - 顶部增加「记忆 N%」胶囊（`contextStats != null` 时显示），打开 `MemorySheet`。
  - 新增 `MemorySheet`：总进度、四类明细、已折叠/摘要字数脚注、「压缩早期对话」按钮与消耗说明、`compressing` 状态。
  - 自动折叠时在对话区顶部显示一条可点击的非持久提示（点击打开 `MemorySheet`），不写入消息历史。
  - 输入框占位文案调整；对话渲染不变。

## 5. 验收

### 服务端单测（stub AI，不跑付费评测）

1. 取消轮数上限：15 轮对话不强制 done；事实齐 + 偏好齐后模型 done 才真正 done。
2. 偏好门槛：模型提前 done 但 `preference` 为空 → 返回 done=false、补问与三个快捷选项；下一轮写入后放行。
3. 摘要折叠：请求 30 条消息 → 折叠 6 条、`foldedCount=6`、memory 更新；摘要调用抛错时保留旧 memory 且面谈不失败。
4. brief 草案：第 2 轮说过的科目/剩余量，在第 15 轮通过 `briefDraft` 仍进入模型上下文；done 时只落库一次。
5. 旧客户端：不带 memory/briefDraft 时行为与现状一致（截断 24 条、无折叠）。
6. `canonicalBrief`：preference 为空时哈希不变；非空时变化且并入生成提示。
7. 提示词断言：收尾引导、偏好问题、真人口吻规则、回复长度上限均存在。
8. 上下文统计：估算 tokens 与四类明细之和一致；percent 按预算封顶 100；`memoryChars` 随摘要更新。
9. 手动压缩：30 条消息压缩后保留最后 4 条、`foldedCount=26`；不足 5 条时不调模型、返回 0；摘要失败返回 502 且旧 memory 不变。

### 客户端

1. VM 单测：请求携带 memory/briefDraft 与游标；响应后游标累加；进程重启从快照恢复；手动压缩成功后游标与统计更新。
2. 模拟器走查：15+ 轮对话（含闲聊、反问、改主意）不断线；模型能引用前文；偏好问题出现并可按选项/自由输入回答；生成按钮只在 done 后出现；任务生成链路正常。
3. 记忆面板：首次响应后出现「记忆 N%」胶囊；面板展示四类明细与已折叠条数；点「压缩早期对话」后数字下降并出现提示；自动折叠时有可点击提示条。

## 6. 风险与后续

- 摘要调用增加少量 token 成本：只在溢出 24 条时触发，按 `interview` 计量，额度体系兜底。
- 记忆占用是估算值（tokenizer 依赖模型厂商），面板标注「约」；预算可通过 `INTERVIEW_CONTEXT_BUDGET_TOKENS` 调整，不承诺与厂商窗口完全一致。
- 手动压缩会多一次摘要调用（等待与额度消耗）：按钮明示成本，没有可折叠内容时禁用，失败不丢消息。
- 偏好门槛可能让模型多跑一轮：提示词已前置引导，兜底只在中止收尾时出现。
- 回复变长可能影响「问题高亮」：仍保持最后一行是问题，客户端按现有 `replyParts` 取最后问句。
- 本机存档不跨设备/重装；服务端持久化会话留作后续。
- 中途 brief 草案仍不落库：若考生放弃面谈，档案保持原样（现有语义不变）。

## 7. 决策记录

- 2026-12-11：用户确认拆两份设计，先面谈后调整；本轮只交付面谈与记忆。
- 2026-12-11：记忆方案选「摘要缓冲、客户端携带」，不新增会话表；摘要窗口沿用 24 条。
- 2026-12-11：取消轮数上限，但仍由 AI 判 done（用户明确不选手动提前生成），服务端以事实与偏好双门槛兜底。
- 2026-12-11：偏好环节「两者都做」——收尾前问一次计划倾向，同时改写话术为真人口吻、允许多维权衡建议。
- 2026-12-11：记忆要可见——增加「记忆 N%」面板（占用、四类明细、已折叠条数）与手动「压缩早期对话」入口，压缩需明示消耗；参照 IDE 上下文窗口的呈现方式。