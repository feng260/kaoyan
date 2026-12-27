# 日拱 · 模板生成（不接 AI）产品与实现方案

2026-12-28 ｜ v2：从「兜底路径」改为「与 AI 并列的第二条产品线」

> **状态：已实现并双端编译测试通过（2026-12-28）**。以下第三～七节保留设计推导过程，最终落地的接口、规则、文件与验证数据以**第五节表格与第九节**为准。

## 一、定位变了

上一版把规则版当成 AI 的降级兜底。这一版按你的要求改成**并列的两条路**：

- 生成入口给两张卡片，用户自己选：**AI 定制生成** / **模板快速生成**；
- 模板版不是"能用就行"，目标是**逼近 AI 版的可用度**；
- 不同考试类型有不同风格，不是一套模板套所有考试；
- 用户资料不够时，先提示补两项，再生成；
- 两条路在代码里尽量隔离，只在最底层的纯函数处共用。

## 二、先看真实备考节奏长什么样

模板版的质量上限，取决于风格库写得有多细。下面是从公开经验里提炼出的、**可以写成规则**的部分。

### 考研（通用）

| 阶段 | 时间 | 各科在做什么 |
|---|---|---|
| 基础 | 3–6 月 | 数学过教材第一遍+基础题；英语单词不断线、阅读精读；专业课通读建框架；**政治不启动** |
| 强化 | 7–8 月 | 数学刷题练题型识别与计算；英语真题精研、作文积累素材；专业课二轮+真题；**政治 7 月启动**，先马原 |
| 真题 | 9–10 月 | 数学成套真题；英语真题二刷+作文成型；专业课真题归类错题；政治选择题强化 |
| 冲刺 | 11–12 月 | 全真模考；政治分析题背诵；英语留近三年卷模考 |

可编码的规律：

1. **政治必须后置**——时效性强，7 月或 9 月启动都行，绝不能在基础期占时间。
2. **英语单词每天不断线**，是唯一贯穿 12 个月的日常任务。
3. **数学看课与动手的时间比至少 1:2**，计划里要体现"做题时段"而不是"看课时段"。
4. 真题不能一次做完，**近三年留到最后模考**。
5. 阶段结束要有自查标准：基础期结束能默出主要公式、能画出专业课框架图。

### 考研 408（专业课专项）

| 科目 | 分值 | 顺序 | 关键动作 |
|---|---|---|---|
| 数据结构 | 45 | 第 1 | 手写代码，链表/树/图/排序逐个在纸上推演 |
| 计算机组成原理 | 45 | 第 2 | 画结构框图理解，忌死背定义 |
| 操作系统 | 35 | 第 3 | 与计组交叉点单独列表对比 |
| 计算机网络 | 25 | 第 4 | 偏记忆，放最后集中背 |

可编码的规律：

1. **顺序按依赖关系排，不按分值排**——先网络后数据结构的人会在算法题上卡住。
2. 三轮节奏：基础 3–6 月（只做选择题）→ 强化 7–9 月（主攻大题）→ 真题 10–12 月（限时 3 小时整套）。
3. 强化期**每周至少 2 道手写算法题**，这是固定动作，可以直接写成周期任务。

### 考公

| 阶段 | 时长 | 核心问题 |
|---|---|---|
| 框架期 | 3–4 周 | 知道每类题用什么思路，不碰套题、不追速度 |
| 专项期 | 4–6 周 | 选不超过 2 个模块集中突破，错题要能说清错因 |
| 套题期 | 3–4 周 | 练 120 分钟内怎么分配、先做哪块、何时放弃 |
| 冲刺期 | 考前 2–3 周 | 回看错题，把作息调到上午行测、下午申论 |

可编码的规律：

1. **按"要解决的问题"切阶段，不按科目切**——这是考公和考研最大的结构差异。
2. 行测与申论的时间配比从 **7:3 逐步走到 6:4**，申论不能等行测学完再启动。
3. 每周固定：1 道申论小题精练 + 每两周 1 篇大作文限时写。
4. 套题期按考试时段排：上午行测、下午申论。

### 法考

| 阶段 | 时间 | 内容 |
|---|---|---|
| 基础 | 2–6 月 | 民法、刑法先行（理解型），搭框架 |
| 强化 | 7–8 月 | 刑诉、商法、民诉、行政法；开始主观题案例训练 |
| 冲刺 | 8 月下–客观题考前 | 小法（理论法、三国法、商经知）集中背诵；整套模考 |
| 主观题 | 客观题出分后–10 月 | 案例写作、法条检索、限时输出 |

可编码的规律：

1. **民刑先行**——不学民法就读不懂商法和民诉的部分制度。
2. **小法最后**——偏记忆，提前背会忘，考前 1–2 个月集中突破。
3. 八科时间配比不等，民法/刑法/商经知占比最高，三国法最低。
4. 客观题与主观题是两段式计划，`checkpointExamDate` 字段已经支持。

### 专升本

| 阶段 | 时间 | 内容 |
|---|---|---|
| 基础 | 9–12 月 | 四科过概念、建框架；英语词汇每天早段固定 |
| 强化 | 1–2 月 | 按题型专项；计算机操作题必须上机练 |
| 冲刺 | 3 月–考前 | 整套限时模考，按考试时间作息 |

可编码的规律：

1. **四科不能平均用力**：高数和英语拉分最多，优先级最高。
2. **英语词汇是每天固定动作**（早自习 30–50 词），其他科目按周轮转。
3. 高数要整块时间（≥40 分钟不被打断），英语/语文可以碎片化。
4. 真题不要早刷，**留到考前 1 个月**。

## 三、风格库怎么设计

一个考试类型一个 `GoalStyle`，全部是纯数据，不改代码就能调：

```ts
type GoalStyle = {
  id: 'kaoyan' | 'kaoyan408' | 'gongkao' | 'fakao' | 'zhuanshengben'
  stages: Array<{                    // 阶段比例与目标
    key: string                      // foundation / strengthen / past / sprint
    ratio: number                    // 占总天数的比例，合计为 1
    focus: string                    // 一句话目标
    selfCheck: string[]              // 阶段自查标准，写进计划文档
  }>
  subjects: Record<string, {         // 每科：何时启动、怎么推进
    startAfter?: number              // 起始阶段索引，政治=1(强化期)、法考小法=2
    weeklyHours: number              // 相对权重，不是绝对小时
    routine: Array<{ weekday: number; slot: 'morning'|'afternoon'|'evening'; label: string }>
    actions: string[]                // 任务命名模板，{topic} 会被替换
  }>
  fixedActions: Array<{              // 固定周期动作
    every: 'weekly' | 'biweekly' | 'monthly'
    subject: string
    minutes: number
    label: string
  }>
  pitfalls: string[]                 // 这个考试最常见的三个坑，写进文档
}
```

对照上面的研究，每个风格至少要写准四件事：**阶段比例、每科启动时点、周内节奏、固定动作**。这四项决定了计划"像不像人排的"。

## 四、资料不够就先提示补，再生成

模板版没有模型兜底，档案不全就会排出一份空话。所以生成前过一道完备度闸门 `evaluateCompleteness(input)`：

- 输出 `CompletenessReport`：`score(0–100)`、`level('blocked'|'basic'|'solid')`、`canGenerate`、`blockers`、`suggestions`、`headline`、风格信息与方法依据、`recommendedSubjects`。

**阻断项（`blockers`，缺了不能生成，`level='blocked'`）**

1. `examDate`：考试日期缺失、格式非法或不晚于今天；
2. `subjects`：考试科目为空（可先一键填入推荐科目再改）；
3. `availability`：每周可用时段容量不足（可用作息预设一键铺满一周再微调）；
4. `cBasic`（`kind='cBasic'`，key 为 `cBasic`）：408 目标且跨考或零基础，未填 C 语言编程基础；
5. `checkpointExamDate`：法考未通过客观题时，客观题日期缺失或不在 `(今天, 正式考试日)` 区间内。

**建议项（`suggestions`，提示用户丰富但不阻断）**

- 各科复习进度（权重 24）、薄弱科目（16）、固定课程/实习占用（10）、专升本省份（8）、补充备考备注（8）；
- 无阻断项时 `score = max(60, 100 - 建议权重和)`。

**前端交互（已落地）**

- 表单内 450ms 防抖实时调 `precheck` 刷新完整度分数与当前匹配风格；切换风格卡、备考类型时自动带出推荐科目与 `extras`。
- 生成按钮始终可点：
  - 有阻断项时点「生成」弹出「再丰富几项资料就能排得更准」对话框，逐条列出必补原因与最多 2 条丰富建议；点「去补这一项」自动滚动定位到对应表单卡片并红框高亮。补齐后按钮自动变为可生成态。
  - 无阻断项但有建议项时，资料完整度卡片直接给出「建议再丰富一下」前 3 条提示，可马上生成也可顺手补。

## 五、两条路怎么隔离

目录和依赖方向固定下来，后面谁改都不会串：

```
server/src/modules/
  planning/          ← 现有纯函数层（planSpec / planBudget / playbooks / elasticAdjust）
  ai/                ← 现有 AI 全套，不动
  template/          ← 新增
    goalStyles.ts        风格库（纯数据）
    completeness.ts      档案完备度闸门
    ruleStages.ts        playbook → GeneratedStage[]
    service.ts           预览 / 生成
    routes.ts            /api/v1/plan-templates/*
```

**依赖规则（已落地并由单测静态断言守护）**：`template` 只 import 自身目录与 `planning` 的纯函数/非 AI 方法、`shared/prisma`、`shared/ws/Hub` 与中间件；绝不 import `modules/ai/*`、`aiGenerator`、`aiCoach`、`aiAccessGate`、`aiUsageMeter`，路由只挂 `requireAuth, apiLimit()`。模板模块在 `app.ts` 中挂在 `planningRoutes` **之前**（前缀 `/api/v1/plan-templates`，不与 `/plans/*` 冲突）。

真实接口清单（全部已上线到路由代码）：

| 方法 + 路径（均在 `/api/v1` 下） | 作用 | AI 闸门 / 计量 |
|---|---|---|
| `GET /plan-templates/context?targetType=` | 读取合并后的表单 input、完备度、当前匹配的模板 active/draft 草稿、6 风格元数据 | 无 |
| `POST /plan-templates/precheck` | 纯只读完备度预检 + 风格匹配（安卓端 450ms 防抖调用） | 无 |
| `POST /plan-templates/generate` | 生成模板草稿（`source='rule'`，归档旧 draft，不动 active），返回 `plan + completeness + style + stats`；缺资料返回 `422 TEMPLATE_INPUT_INCOMPLETE` 与 `details: CompletenessReport` | 无 |
| `POST /plan-templates/confirm` | 确认模板草稿：自写事务校验档案/进度快照，归档旧 active 并激活草稿（不调 `confirmPlan`，避开 AI 里程碑校验） | 无 |
| `GET /plan-templates/adjustments/latest` | 最近一条 draft/applied 模板调整单 | 无 |
| `POST /plan-templates/adjustments` | 纯规则调整单（`lighter/rebalance/catchup`，3–21 天窗口，多方案 `compress/spill/drop`） | 无 |
| `POST /plan-templates/adjustments/:id/select` | 选择调整方案 | 无 |
| `POST /plan-templates/adjustments/:id/confirm` | 确认生效（走 `planningService.confirmAdjustment` 非 AI 事务） | 无 |
| `POST /plan-templates/adjustments/:id/undo` | 撤销已生效调整（走 `planningService.undoAdjustment` 非 AI 事务） | 无 |

客户端同样分开：新增 `GenerateMethodScreen`（双卡选择页）、`TemplatePlanViewModel`、`TemplatePlanScreen`（生成表单 + 草稿 HTML 预览 + 无 AI 微调区），独立路由 `plan_method` 与 `plan_template`，**不进** `PlanInterviewScreen` 的任何分支。与 AI 页仅有两处零逻辑改动的共享：
- `DraftWebView` 由 `private` 改为 `internal`（内部安全设置 `javaScriptEnabled=false` 等原样不动），配合 `renderDraftHtml` / `compareTodayItems` 渲染模板草稿与调整整页预览；
- `AdjustmentCard` 新增默认参数 `generatedByAi: Boolean = true` 与 `dismissLabel: String = "重说一次"`，模板侧传 `generatedByAi=false` 不显示「由 AI 生成」标识，所有原 AI 调用点不传参、行为完全不变。

## 六、怎么把模板版做得像 AI 排的

模型的优势是"知道你的薄弱点"。模板版用规则把这件事补回来：

1. **科目权重由自评决定**——每科 1–5 分自评，换算成权重，弱科多 30% 时间，强科少 20%。
2. **启动时点写死在风格库里**——政治 7 月、法考小法最后、408 网络最后。这是最容易被识破"不像人排"的地方。
3. **周内节奏固定**——早上英语单词、上午数学/专业课整块、晚上复盘，不是每天平均撒。
4. **任务标题带动作和数量**——"数据结构：二叉树遍历（手写 3 题）"比"复习数据结构"有用得多。
5. **阶段自查标准写进文档**——用户知道这一阶段结束时该达到什么，比一句"加油"实在。
6. **固定动作复用现成能力**——`applyReviewCadence` 已经支持每周错题回炉、每四周模考、阶段末自测，配一下参数即可。
7. **常见坑写进计划文档**——"政治别开始太早""408 别按分值排顺序"，这是经验帖里最有价值的部分。

## 七、工期

| 事项 | 预估 |
|---|---|
| 风格库（4 类考试 + 408 专项） | 2 天 |
| `ruleStages.ts` + 单测 | 1.5 天 |
| 完备度闸门 | 1 天 |
| 三个接口 + 落库 | 0.5 天 |
| 客户端：选择页、预览页、补资料卡片 | 2.5 天 |
| 四类考试端到端走查 + 修 | 1 天 |
| **合计** | **约 8.5 天** |

## 八、验收标准

1. 四类考试各生成一份，人工核对三条硬规则：阶段比例对、每科启动时点对、周内节奏对。
2. 模板版计划通过 `verifyPlanSpec()` 全部校验（容量、覆盖、重复、日期）。
3. 生成过程 `llm_usage` 新增记录为 **0**，耗时 < 1 秒。
4. 资料不全时能被拦住并说清楚缺什么；补完后重新生成，结果确实变化。
5. **盲测**：找 5 个备考的人，同时看 AI 版和模板版（不告诉他们哪份是 AI），问"哪份你能直接照着做"。目标：至少 3 人选模板版或认为两者差不多。

第 5 条是这个功能的真正及格线。做不到，说明风格库还不够细，回去补内容，而不是加功能。

## 九、落地实现清单与验证结果（2026-12-28）

### 1. 服务端（新增目录 `server/src/modules/template/`）

- `types.ts`：`templateInputSchema`（zod）、`CompletenessReport` / `CompletenessItem` 类型、`TEMPLATE_TARGET_TYPES = ['考研','专升本','考公','法考','其他']`、进度 4 档枚举。
- `goalStyles.ts`：6 套风格（`kaoyan-408` 408 递进风、`kaoyan-standard` 考研四段风、`kaogong` 考公实战风、`fakao` 法考双考风、`zhuanshengben` 专升本提分风、`general` 通用目标风），包含阶段切分比例、各科 `startStageIndex`（政治强化期启动、小法后置）、科目权重、`tasksByStage` 任务话术模板、避坑与军规、资料建议。
- `completeness.ts`：`evaluateCompleteness`、`effectiveAvailability`（具体 `availability` 优先，`studyWindows` 标签映射兜底）、`applyDailyCap`。
- `curricula.ts`：细化学习主题与题型库（408 四科细化、考研数学按数一/数二/数三过滤、考研英语、政治五部分、申论、考公行测模块、法考各科、专升本各科），解决粗颗粒章节导致的相邻周重复。
- `ruleStages.ts`：逐周游标推进生成 `tasks`（按薄弱科加成、`subjectProgress` 起点、408 DS→CO→OS→CN 错峰窗口与保温权重、跨阶段连续游标防复读），再走 `buildPlanSpec / compilePlanSpec / verifyPlanSpec` 编译校验并落入真实 `freeSlots` 时段（仅在有硬校验错误时 `repairPlanSpec` 最多修 2 轮）；`deriveDocument` 派生 8 章计划书并保证 `documentJson < 62000` 字节。
- `planningBridge.ts`：按 `planning` 同结构复刻 `profileSnapshot` / `progressSnapshot` / 调整序列化（`chapterTitle` 展示串），保证与 `planningService.selectAdjustmentOption / confirmAdjustment / undoAdjustment` 指纹互认；确认模板草稿自写事务且 `profileBeforeJson/profileAfterJson = null`（确认/撤销调整永不篡改档案）。
- `service.ts` / `routes.ts`：profile 直接 `db.userProfile.upsert`（允许 `weakSubjects='[]'`，绕开表单 `min(1)` 限制；写 `onboardingDoneAt` 避免新用户被新手门卡住）；版本号 `max(version)+1` 加 `P2002` 重试 3 次；计划变更广播 `planChanged` WS（客户端 `StatusSyncClient` 原有监听自动同步与刷新）。
- `server/src/app.ts`：挂载 `templateRoutes`（在 `planningRoutes` 之前）。

### 2. 安卓端（`YanZhong/app/src/main/java/com/yanzhong/app/`）

- `data/remote/Api.kt`：新增 9 个模板接口方法（全部走 `ApiClient.api()` 普通客户端，不走 `aiApi()`）与对应 `@Serializable` DTO。
- `ui/plan/GenerateMethodScreen.kt`：AI 定制 vs 模板生成两张独立卡片（含「想了解免费额度或 API Key？查看获取教程」跳 `api_key_guide`）。
- `ui/plan/TemplatePlanViewModel.kt`：表单状态、450ms 防抖 `precheck`（`formVersion` 丢弃过期响应，不用服务端回包覆盖正在输入的新表单）、草稿预览/确认、调整多方案选择/确认/撤销；422 时解析 `details` 回写完备度。
- `ui/plan/TemplatePlanScreen.kt`：6 风格卡 + 5 备考类型 + 日期原生选择器 + 科目进度/薄弱标记 + 4 套作息预设与按天时段增删 + 每日时长上限 + 固定占用 + 408/法考/专升本专属字段；阻断弹窗 + 红框高亮 + `BringIntoViewRequester` 自动定位；草稿/调整整页 WebView 预览；无 AI 微调区（`generatedByAi=false`）。
- 导航与入口：`AppNav.kt` 新增 `Routes.planMethod` / `Routes.planTemplate`（加入 `deepPage` 隐藏底栏）；`PlanSetupScreen` 保存档案后（非仅改档案模式）改为跳 `plan_method`；`HomeScreen` 两处无计划引导卡跳 `plan_method`；`PlanScreen` 无计划 CTA 跳 `plan_method`、顶部副标题按 `source=='rule'` 显示「内置备考模板排的计划（未使用 AI）」、rule 计划「调整近期计划」跳模板微调页、rule 计划隐藏 AI 教练卡；`HomeViewModel` 增加 `activePlanSource`，首页体检建议卡对 `source=='rule'` 计划改跳模板微调页，避免无 Key 用户误入 AI 面谈。

### 3. 已执行验证（全部实测通过）

- **服务端 `npm run typecheck`**：通过（`tsc -p tsconfig.test.json && tsc --noEmit`）。
- **服务端 `npm test`**：**663 / 663 全部通过**（原 656 + 新增 7 个模板测试）。7 个模板测试覆盖：
  - 模板目录源码静态 import 隔离断言（无 AI 模块依赖）；
  - 完备度阻断/建议规则；
  - 6 风格解析与专属风格命中；
  - 6 类场景（408 跨考、普通考研政治后置、考公行测申论配比、法考主客观双段、专升本省份数学、通用兜底）容量不超载、任务落在可用窗口、阶段首尾衔接、完整周 distinct ≥ 70%、8 章计划书且 `< 62KB`；
  - 方法论落排期（政治基础期不排政治等）；
  - 注入抛错型 `forbiddenAi()` 的内存 mock DB 全闭环：**生成草稿 → 确认激活 → 重新生成再确认归档旧 active → 改档案后旧草稿确认被快照拦截 → 纯规则调整单（lighter）→ 选方案 → 确认（指纹与落库与 `planningService` 互认）→ 撤销**，全程任何 AI 方法调用都会抛错而测试 0 触发；
  - `studyWindows` 标签模式可用性映射。
- **安卓 `:app:compileDebugKotlin --offline`**：`BUILD SUCCESSFUL`。
- **安卓 `:app:testDebugUnitTest --offline`**：**55 个测试类 / 307 个测试，0 失败、0 错误、0 跳过**（含新增 `TemplatePlanClientTest` 验证模板 `source='rule'` 草稿 HTML 转义与四类调整变动客户端预览一致性）。
- **安卓 `:app:assembleDebug --offline`**：`BUILD SUCCESSFUL`，产出 `YanZhong/app/build/outputs/apk/debug/app-debug.apk`（42.14 MB）。
- **协议静态页同步**：`server/public/terms.html` 与 `server/public/privacy.html` 已同步「AI（平台默认 DeepSeek / 自选厂商 Key）或内置模板（不使用 AI、不发送数据给模型厂商）」双路径说明，与 `website/` 口径一致。

### 4. 未执行 / 需上线前处理

- **真机走查：未执行**（代码已通过编译、单测与 APK 打包，尚未连接 Android 真机/模拟器点按界面）。
- **5 人盲测：未执行**（第八节第 5 条属于用户调研验收，需你找备考同学实测打分）。
- **本地 AI 赠送额度/签到/站长预算默认值已处于安全口径**：`server/docker-compose.yml` 与 `.env.example` 已透传 `AI_WELCOME_TOKENS=1000000`（新人 100 万体验包）、`AI_CHECKIN_TOKENS=0`（默认关闭签到送额度、保留打卡）、`AI_OWNER_MONTHLY_TOKEN_LIMIT=20000000`（站长月硬上限 2000 万 Token）；本地 `server/.env` 未显式覆盖这三项（走上述默认值）。模板生成与模板调整本身**零 Token、不读任何 AI 环境变量、不挂 AI 预算闸门**——用户选「模板生成」时，即使 AI 赠送额度为 0 或模型 Key 失效也完全可用。**线上服务器若曾在服务器自己的 `.env` 里显式写过旧值（如 `AI_WELCOME_TOKENS=3000000` 或 `AI_CHECKIN_TOKENS=500000`），部署时需把那两行删掉或改成 `1000000` / `0` 再重启容器**（远端文件不在本机，本轮未动远端配置）。
