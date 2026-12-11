# AI 生成计划质量升级：分层知识库 + 多 Agent 编排（LangGraph.js）设计文档

日期：2026-12-10
状态：设计骨架（知识库 + 评测 + 多 Agent）已确认，编排框架选定 LangGraph.js，待评审后写实施计划。2026-12-10 评审修订：图补 `skeleton`/`syllabus` 节点、写明 playbooks 迁移规则、新增 titleSpecificity / unitStretch 指标与注水阈值、校准成本与灰度口径。同日第二次评审修订：节点改为「章节 × 轮次」并给出样例；口径新增可选的「已掌握章节」。
承接：2026-11-10 AI Token 用量计量、2026-12-09 BYOK 与额度体系（两者解决成本，本文解决质量；不改计量与计费链路）

## 1. 背景与问题

用户反馈 AI 生成计划的质量集中在四类问题：

1. **任务太泛**：标题是"复习极限"这类放之四海皆准的话，没有具体书/章节/题量/验收口径；
2. **中后期重复走样**：计划跑到几周后开始循环、变薄，或与阶段主线脱节；
3. **节奏不合理**：阶段长度、每日容量、科目配比、难度递进不符合真实备考规律；
4. **不贴合个人**：没体现基础水平、薄弱科目、在职/在校等差异。

根因（代码证据）：

- **知识层只有"通用规律"**：`playbooks.ts` 开头明确"不包含任何具体书单"；骨架 prompt 又禁止推测章节、教材或题型（`aiGenerator.ts` 的 SYSTEM_PROMPT 第 3 条第 6 点）。事实安全优先，产出必然停在"动作+对象"的泛化粒度。
- **缺章节级规划**：现状是 阶段骨架 →（直接）→ 周任务细化（`refineStage.ts`），每科知识点只在阶段层面粗略注入，没有"第 1–4 周第 1–3 章"这类中间层。
- **重复是结构性的**：每阶段细化出 4–8 个周变体循环使用（`refineStage.ts` 硬性要求第 1 条、`aiGenerator.ts` 的 `expandStageFromVariants`），超过变体数后必然重放。
- **单轮流水线的上限**：生成、评审各自只调用一次；发现问题只能整段重掷。现有 critic 循环（`aiGenerator.ts` L557–624）本质是一个弱 agent 回路，但没有工具、不能查知识、不能分科并行。
- **质量缺标尺**：`assertGeneratedPlanValid` 只管硬约束；仓库已有 `eval:plan`，但只跑确定性的 `buildPlanSpec → compilePlanSpec`，不评估模型真实输出。
- **产出结构薄**：计划项只有 subject/title/minutes 等字段（`plan_items` 表），"哪一章、做什么题、怎么验收"没有地方承载。

产品约束：日拱面向 考研/专升本/考公/法考/其他（`schemas.ts` 的 `SUPPORTED_TARGET_TYPES`），设计不能绑定单一考试类型。

## 2. 目标与非目标

目标：

1. 有内容包的科目，任务落到"章节 + 资源类别 + 动作 + 验收"粒度；
2. 周与周任务不重放，复习/回炉任务显式标记，与新课任务分开校验；
3. 阶段长度与周排量由章节学时 + 用户确认的里程碑倒排决定；
4. 基础水平、薄弱科目与已掌握章节进入章节分钟分配与 learn/practice 配比；
5. **多智能体协同**：协调者、分科规划、评审分工，问题单按科目回流修订；
6. **显式工作流**：状态机化、有检查点、轨迹可回放、进度可观测；
7. **上下文与状态管理**：黑板共享状态、按 agent 切片上下文、防膨胀；
8. 建立端到端评测基座，每次 prompt/算法/编排改动都能用同一套指标对比。

非目标（本期明确不做）：

- 不做通用 agent 平台，编排只服务计划生成；
- v1 不接联网研究工具（网上计划数据走离线 L4 通道）；
- v1 不做持久化断点续跑（服务重启后任务失败，客户端回捞已落库草稿）；
- 不做内容包后台编辑器（章节树先放仓库，后置管理端）；
- 不改 AI 额度、计费、BYOK 链路；多角色模型配置 v1 不做（同一模型跑所有角色）；
- 首发内容包只覆盖考研与考公，其余类型走降级路径。

## 3. 已确认的产品与技术决策

| 决策 | 选择 |
| --- | --- |
| 生成形态 | 多 Agent 协同 + 工作流 + 上下文/状态管理 |
| 编排框架 | LangGraph.js（`@langchain/langgraph`，锁定 1.7.x） |
| 框架使用边界 | 只做编排；所有 LLM 调用仍走自有 `chatComplete`，保证计量/额度/BYOK 不丢 |
| 确定性内核 | 预算、容量、日期、syllabus、编译、最终闸门永远在代码手里 |
| 检查点策略 | 进程内 `MemorySaver` + MySQL 运行快照/轨迹（审计、评测），v1 不续跑 |
| 内容包存储 | 仓库内 TypeScript + zod 启动校验，随版本发布 |
| 首发内容包 | 考研、考公；其余类型自动降级 |
| 首发粒度 | 模块/专题级（每科 20–60 个节点），后续逐科细化到章节 |
| 节点含义 | 一个节点 = 一个章节在某一轮（学 / 练 / 复习）的安排；同一章节的多轮靠共用章节 id 关联 |
| 自命题/范围不明科目 | 不建章节树，走用户确认的里程碑排期（非 agent 路径） |
| 计划项结构 | 新增 `chapter` 字段（nullable，展示与统计） |
| 已掌握章节 | 口径确认页按科勾选（可选，默认不选）；只影响排期，面谈得到的进度文字仍只给模型做参考 |
| 端到端评测 | 手动/发版前跑，不进 CI 阻断（有 LLM 成本与随机性） |
| 网上计划数据 | 人工精选、归一化为结构模板进 L4，不照搬内容 |
| 灰度开关 | `PLAN_KB_ENABLED`、`PLAN_AGENT_ENABLED` 默认 false，分阶段开启 |

## 4. 总体架构

### 4.1 分层知识库

| 层 | 内容 | 本期范围 |
| --- | --- | --- |
| L1 | 考纲章节树，按轮次拆成节点（章节、轮次、标题、预估学时、先修顺序） | 考研、考公首发 |
| L2 | 资源清单（类别级：教材/课程/习题/真题/工具） | 随内容包首发，不硬编码品牌 |
| L3 | 参数化任务模板（动作 × 对象 × 验收） | 融入分科 agent / 细化 prompt |
| L4 | 精选计划样例（结构模板） | P3，人工精选后接入 |

L1 是细节的骨架，也是可确定性校验的对象；L2/L3 提供措辞与资源类别；L4 只做风格与结构参考。

### 4.2 生成链路目标形态

```
intake(口径/预算, 纯代码)
  → skeleton(协调者: 阶段区间 + 阶段策略 + 跨科排序, 1次LLM) ──校验──┐
  → syllabus(纯代码: 章节 → 周 → 分钟)                               │
  → subject_planning(有包科目分科 agent 并行)                        │
  → integrate(代码合并 + 编译 + 硬校验)                               │
  → review(全局评审 agent, 结构化问题单) ─────────────────────────────┘ 问题单回流对应科目,最多 1 轮
  → finalize(最终闸门 + 文档) → done / failed(降级回流水线)
```

`skeleton` 就是现有的骨架轮（沿用 `aiGenerator.ts` 的 SYSTEM_PROMPT），只是从 `generateAiPlan` 里搬进图里——这样这次最贵的调用也进轨迹、进计量，而不是游离在图外；`syllabus` 把「章节怎么摊到周」从 LLM 手里彻底拿走，agent 只负责写任务。

### 4.3 角色与职责

| 角色 | 职责 | 数量 | 是否 LLM |
| --- | --- | --- | --- |
| 协调者（总规划师） | 骨架轮：定阶段区间、阶段策略、里程碑与跨科排序提案；评审冲突的仲裁在 v1 由代码路由执行（协调者不介入 review，避免自己改自己的卷子） | 1 | 是 |
| 分科规划 Agent | 本科章节→周→任务；默认结构化输出 + 代码校验，增强模式才走工具写入与自改 | 有包科目每科 1 个 | 是 |
| 评审 Agent | 按 rubric 出结构化问题单（分科 + 全局） | 1 | 是 |
| 汇编器 | 合并各科、编译逐日、硬校验 | 1 | 否（代码） |
| 状态管理器 | 黑板、上下文切片、检查点、轨迹 | 1 | 否（代码） |

### 4.4 LangGraph 图拓扑

- 语言原语（Context7 已核实，v1.7.x）：`StateGraph`、`StateSchema`（zod）、`ReducedValue` reducer、`Send`（运行时 map-reduce 并行扇出）、`addConditionalEdges`（路由/回流）、`START`/`END`、`MemorySaver`、`thread_id` 配置、`streamEvents`。
- 图节点：`intake → skeleton → syllabus → subjectAgent(Send 并行) → integrate → review → (Send 回流 | finalize)`。
- 分科 agent 默认是「一次结构化输出 + 代码校验」，增强模式才在节点内部跑"LLM ↔ 工具"小循环（见 7.4）；两种模式在图上都是一个节点，不拆成子图，减少状态通道的复杂度。
- 任何节点失败：标记该科 `failed`，`integrate` 用降级流水线补齐该科；全图失败 → job failed，客户端走现有草稿回捞。

## 5. 内容包数据模型

新增目录 `server/src/modules/planning/knowledge/`：

```ts
// knowledge/types.ts
export type ChapterKind = 'learn' | 'practice' | 'review'

/**
 * 一个节点 = 一个章节在某一轮（学 / 练 / 复习）的安排。
 * 同一章节的第二轮不是把同一个节点再排一遍，而是另一个节点，两者共用 chapter。
 */
export type ChapterNode = {
  /** 稳定 id：章节 + 轮次，如 'math.limit.learn'；同一考试类型内唯一 */
  id: string
  /** 所属章节 id，如 'math.limit'；也是口径「已掌握章节」里勾选的值 */
  chapter: string
  /** 本轮专题名，≤ 32 字，如 '极限计算专题' */
  title: string
  /** 本轮预估学时，用于权重分配；不是承诺值 */
  estHours: number
  kind: ChapterKind
  /** 先修章节 id；只在 learn 轮节点上声明，首版可为空 */
  prereq?: string
}

export type SubjectPack = {
  name: string
  /** 科目名对齐用别名，规则与 playbookForSubject 一致 */
  aliases: string[]
  chapters: ChapterNode[]
  resources: Array<{
    category: '教材' | '课程' | '习题' | '真题' | '工具'
    use: string
  }>
}

export type ExamPack = {
  targetType: '考研' | '考公'
  version: number
  subjects: SubjectPack[]
}
```

节点示例（考研数学节选；`estHours` 是示意值，正式值在实施时逐条估算）：

```ts
{ id: 'math.limit.learn',    chapter: 'math.limit',  title: '极限与连续',     estHours: 16, kind: 'learn' },
{ id: 'math.limit.practice', chapter: 'math.limit',  title: '极限计算专题',   estHours: 10, kind: 'practice' },
{ id: 'math.diff.learn',     chapter: 'math.diff',   title: '一元函数微分学', estHours: 20, kind: 'learn', prereq: 'math.limit' },
{ id: 'math.diff.practice',  chapter: 'math.diff',   title: '中值定理证明',   estHours: 12, kind: 'practice' },
{ id: 'math.papers.review',  chapter: 'math.papers', title: '历年真题套卷',   estHours: 30, kind: 'review' },
```

文件布局：

```
server/src/modules/planning/knowledge/
  types.ts
  index.ts          // 注册表 + zod 校验 + 查询函数
  kaoyan.ts         // 考研：数学/英语/政治（由 playbook 升级）
  kaogong.ts        // 考公：行测（五模块→题型）/申论（题型/能力）
```

注册表接口：

```ts
export function packForTarget(targetType: string): ExamPack | null
/** 按别名对齐到科目包；未命中返回 null */
export function subjectPackFor(targetType: string, subjectName: string): SubjectPack | null
```

**与 `playbooks.ts` 的关系（迁移规则，必须写死）**：内容包是章节事实的唯一来源，`playbooks.ts` 退回「通用规律」——只保留阶段比例、日节奏、执行规则，不再维护知识点序列。

- `topicsForSubject(subject, phase)` 改为派生函数：从该科 pack 的节点里按阶段映射（learn→foundation、practice→strengthen、review→sprint）过滤出该轮节点，输出它们的 `title`，顺序沿用第 6 节的章节先后；
- `SubjectPhasePlan.topics` 标记废弃，refine 与 planSpec 一律改调派生函数——否则 prompt 会同时拿到「playbook topics」和「章节清单」两套顺序，模型必然在两者间漂移；
- 无包科目继续用原 `topics`（此时它就是唯一来源），行为与当前版本一致；
- `materials` 保留作措辞参考，资源类别以 pack 的 `resources` 为准。

启动校验：id 唯一、节点数 > 0、`estHours > 0`、`title ≤ 32 字`、`kind` 合法、同一 `chapter` 下同一 `kind` 最多一个节点、`prereq` 指向包内存在的章节且不成环；校验失败跳过该包并告警，不拖垮进程；缺包/空包时行为与当前版本一致。

首发范围：

- 考研：数学（高数/线代/概率按模块→专题）、英语（词汇/长难句/阅读题型/写作/翻译）、政治（马原/毛中特/史纲/思修/时政）；专业课不建树；
- 考公：行测（言语/数量/判断/资料/常识→题型）、申论（归纳概括/综合分析/提出对策/应用文/大作文）；
- 每科首版 20–60 个节点，`estHours` 人工估算，随评测迭代修正；
- 首批内容包以现有 playbook 各阶段的 `topics` 为底稿——它本来就是分轮的专题清单（如数学强化阶段的"极限计算专题""中值定理证明"），逐条补上 `id`、`chapter`、`estHours`、`kind` 即可。

## 6. Syllabus Planner（确定性，agent 与流水线共用）

新增纯函数模块 `knowledge/syllabus.ts`，只做"内容时间表"，不做措辞。

输入输出：

```ts
export type SyllabusInput = {
  targetType: string
  brief: PlanBrief                    // 已确认科目/剩余分钟/里程碑
  stages: GeneratedStage[]            // 骨架重切片后的阶段区间
  specWeeks: SpecWeek[]               // draftSpec 的周目标（含 targetMinutes，见 planSpec.ts）
  foundation: string
  weakSubjects: string[]
}

export type SyllabusUnit = {
  /** 章节 id，如 'math.limit' */
  chapterId: string
  /** 章节名，如 '极限与连续' */
  chapterTitle: string
  /** 本轮专题名，如 '极限计算专题'（来自节点） */
  title: string
  kind: ChapterKind
  /** 已掌握章节的回顾单元；只在 learn 轮出现 */
  mastered: boolean
  /** 所属周（该周周一日期，ISO） */
  weekStart: string
  minutes: number
}

export type SyllabusPlan = {
  subjects: Array<{
    subject: string
    /** 无内容包时为 null，走降级路径 */
    units: SyllabusUnit[] | null
  }>
}

export function buildSyllabusPlan(input: SyllabusInput): SyllabusPlan
```

算法（按科目独立、确定性）：

1. **总量守恒**：以 `brief.examSubjects[].remainingMinutes` 为权威。先定三轮各自的分钟：`review` 轮 = 科目分钟 × 该轮 `estHours` 之和 ÷ 全部节点 `estHours` 之和，其余分钟在 `learn` 与 `practice` 轮之间按第 4 步的配比划分（某一轮没有节点时全部给另一轮）。轮内再按节点权重分配，误差 ≤ 15 分钟，余数补最后一个单元。
2. **章节先后**：按 `prereq` 拓扑排序，同一层按内容包里的声明顺序，结果唯一；三轮都用这一顺序。
3. **轮次与阶段映射**：每一轮都是对本科全部章节完整过一遍，不是学完一章紧接着练一章。`learn` 轮落在基础类阶段、`practice` 轮落在强化类阶段、`review` 轮落在冲刺类阶段；没有对应类阶段、或阶段装不下时，按顺序向后溢出到后续阶段（已是最后阶段则留在该阶段）并记入评测指标。复习只排内容包里 `kind='review'` 的节点，不额外合成。总容量是否够排由 `buildPlanBudget` 在生成前决定（不足仍走 409/尽力版三选一）。
4. **个性化配比**：`learn` 与 `practice` 两轮的合计分钟按基础水平重新划分（较差 6:4、一般 5:5、较好 3:7），薄弱科目 `practice` 占比 +10 个百分点，冲刺期 `review` 优先。`review` 轮分钟与科目总分钟都不变（预算权威）。
5. **已掌握章节**：口径里勾选为已掌握的章节，其 `learn` 轮节点降为回顾单元，权重按 `estHours × 0.3` 计，任务口径随之写成回顾与自测；`practice` 与 `review` 轮节点不变。省下的分钟分给本科其余 `learn` 节点。口径里对不上包的章节 id 直接忽略。
6. **里程碑倒排**：`milestoneMinutes` 按章节顺序优先分配在 `milestoneDate` 之前；剩余单元分配到之后。
7. **周对齐**：按 `specWeeks[].targetMinutes` 切单元；周内分钟不足时优先保证 learn 单元完整，允许跨周拆分。
8. **注水保护（拉伸比阈值）**：`unitStretch = 单元实排分钟 / (estHours × 60)`，回顾单元不计。总量守恒只是按权重摊分，一旦某科的 `remainingMinutes` 与包内 `estHours` 总和差好几倍，单元就会被成倍拉长——一条「看极限概念」排 180 分钟，正是「中后期变薄」的另一种形态。规则：`unitStretch > 2` 时不再拉长单条任务，而是把该单元拆成「学 → 练 → 测/验收」多个子单元（动作取自 L3 模板，分钟仍守恒）；`unitStretch < 0.5` 时合并相邻同 `kind` 的章节，避免碎片化。两种调整都记入评测指标，用于反推 `estHours` 该怎么修。

> **2026-12-11 评测修订（知识库首个真实生成后的缺陷修复）**
> ① **三轮分钟改为阶段容量优先**：有对应阶段类时，先按规则 4 的内容权重给初始配额，超过该轮阶段可用分钟（周目标 × 科目占比，按阶段汇总）的份额转给尚有余量的轮；没有对应阶段类时退回内容权重并按规则 3 溢出。规则 1 的总量守恒不变。避免 practice 整段溢出冲刺期、把 review 压成最后一周的巨型补丁（评测 `roundOverflowUnits=17`）。
> ② **薄单元合并加 3 章上限**：合并只用于消除碎片，不允许把整轮拼成一个 6–15 章的巨型单元；多章节单元的任务标题使用「首章等 N 章」短标签（评测里 6 章拼接标题不可验收）。
> ③ **周目标改为预算口径**：`specWeeks[].targetMinutes` 在预算版里按容量权重把 `budget.targetMinutes` 摊回各周，细化轮与 planner 读到同一份口径，不再退化成当周实际分钟（评测 22,500 目标只落 18,850、syllabus 二次缩水的根因）。
> ④ **章节漂移兜底**：块模式细化后，模型漏写或写错 `chapter` 的任务由服务端按「标题点名 → 本周未覆盖章节 → 引用最少章节」确定性认领；漂移只可能来自没有清单的周。
> ⑤ **交付前定向修复**：评审重写后的最后一次 rebuild 也要跑一遍确定性修复（补量、章节补排、里程碑），保证落库闸看到的是修过的成稿。
> ⑥ **评审降级为参考信息（2026-12-11 二修）**：三轮付费实测里「按评审重写」后评分两次反降（68→58、74→72），每轮重写还要白付一遍阶段细化；且最终成稿不会再次送审。critic 仍运行并记日志（评分/问题单供运营复盘），但不再触发自动重写——交付闸门是确定性校验（容量/覆盖/里程碑/预算）。若后续要做评审回流，需要先给评审建立可验证的证据口径与校准阈值。另：计划书分段并发调用超时从 180s 提到 300s（带思考的新模型偶发超时，文档有 spec 派生兜底）。
> ⑦ **阶段化科目配比（2026-12-11 P0）**：新增 `goalProfiles.ts`（GoalProfile + PhaseMixCurve），考研/考公两套曲线；`subjectMixFor` 在预算份额上叠加阶段因子并在阶段内归一，科目总量仍受预算上限约束；新增 `phaseTilt` / `phaseTiltBySubject` 指标验收倾斜。目标类型没有 profile 时保持旧行为。
> ⑧ **长周期阶段数兜底（2026-12-11 P0 复测）**：骨架只给 2 段（基础+冲刺）时，`phaseOfStage` 会把整个前半程当 foundation，learn 单元提前耗尽、practice/review 抢同一段周预算（v43 实测 drift 0.27、overflow 38）。≥90 天且不足 3 段时确定性改用压缩三段原型（`ensureStageCoverage`）。
> ⑨ **P1/P2（2026-12-11）**：GoalProfile 扩到法考/专升本，并支持「其他」按科目签名识别教资/CPA/雅思/四六级；新增 `goalStages.ts` 目标阶段原型库（骨架提示词与两段兜底共用，180 天不再暗示 2 段）；注册法考（8 科）与专升本（4 科）内容包；复习节奏（每周错题回炉/每四周模考/阶段末闭卷自测）在预算裁剪前确定性注入并优先保留；里程碑不足时把截止日后的分钟前移，校验允许一个 15 分钟取整档位。按用户要求未再跑付费评测，离线仿真（法考/专升本/雅思）均通过。

边界：非法输入由 `requirePlanningFacts` 先行拦截；无包科目 `units = null`；单测覆盖总量守恒、三轮映射与向后溢出、同一章节多轮节点的先后、里程碑顺序、weak 倾斜、配比、已掌握降权与未知 id 忽略、空包降级、拉伸比拆分与合并、阶段容量分配与合并上限。

## 7. LangGraph.js 多 Agent 编排

### 7.1 边界与原则

- **LangGraph 只做编排**：节点函数、状态图、检查点、并行扇出；
- **为什么是它（把理由说实）**：v1 明确不做持久化续跑与流式（见 7.8、7.9），所以「检查点/可观测」不是选它的理由——那两件事 v1 都不做。真实的理由是三条：`Send` 的并行扇出与汇合语义、状态通道的 reducer 约束（防止并行写坏状态）、以及将来接 interrupt/续跑时不必重写图。若这三条不值一个依赖，手写状态机 + `plan_generation_runs` 同样能达到同等可观测性，接口保持一致即可替换；
- **LLM 调用不走 LangChain 模型类**：统一走现有 `chatComplete`（扩展工具调用能力），保证 `runWithAiUsage` 的 AsyncLocalStorage 计量、额度扣减、BYOK 配置全部生效；
- **agent 只在内容决策空间自由**：预算、容量、日期、最终闸门由代码和工具强制执行；
- **框架版本锁定**：`@langchain/langgraph@1.7.x`（当前 1.7.7，双格式发布，`require` 走 CJS）。仓库是 CommonJS + `moduleResolution: node`，需在实施前做一个 30 分钟的兼容性 spike（见 14 风险表）。注意它的 peerDependencies 是 `@langchain/core ^1.3.4` + `zod ^3.25.32 || ^4.2.0`：core 会随之进依赖树（「只做编排」指不用它的模型类，不等于零依赖），zod 与仓库的 `^4.6.7` 兼容。

### 7.2 状态 Schema（共享黑板）

用 `StateSchema` + zod 定义，并行写入用 `ReducedValue` reducer 合并：

```ts
const PlanState = new StateSchema({
  facts: FactSchema,                 // intake 写入后只读：profile/brief/budget
  skeleton: SkeletonSchema.nullable(),      // 骨架轮产物：阶段区间/策略/里程碑/跨科排序提案
  syllabus: SyllabusPlanSchema.nullable(),  // syllabus 节点写入后只读
  subjectDrafts: new ReducedValue(z.record(SubjectSchema, DraftSchema), {
    // 分科并行写、评审回流重跑都会再写同一科：按 subject 覆盖（last-write-wins），绝不能 concat
    reducer: mergeDrafts,
  }),
  issues: new ReducedValue(z.array(IssueSchema).default(() => []), {
    reducer: (a, b) => a.concat(b),
  }),
  round: z.number().default(0),
  blackboard: new ReducedValue(z.array(EventSchema).default(() => []), {
    reducer: (a, b) => a.concat(b),  // 决策/冲突/工具调用轨迹，append-only
  }),
  metrics: new ReducedValue(MetricsSchema, { reducer: mergeMetrics }),
  status: z.enum(['intake', 'skeleton', 'syllabus', 'planning', 'integrating', 'reviewing', 'finalizing', 'done', 'failed'])
    .default('intake'),
})
```

状态通道职责：

- `facts`：不可变事实（brief、预算），防止 agent「改需求」；阶段区间与 syllabus 由 `skeleton` / `syllabus` 节点写入后同样只读，agent 只能读不能改；
- `subjectDrafts`：每科草稿（周任务、章节引用、状态、问题单）；同一科回流重跑时整份覆盖，不追加；
- `issues`：评审问题单，带 `stage/subject/week/severity/fix`；
- `blackboard`：append-only 事件流（工具调用、拒绝原因、仲裁决策），用于回放与评测；
- `metrics`：各 agent 的 token、轮数、耗时。

### 7.3 图定义

```ts
const graph = new StateGraph(PlanState)
  .addNode('intake', intakeNode)                 // 代码：校验口径、预算，构建 facts
  .addNode('skeleton', skeletonNode)             // LLM：阶段区间 + 阶段策略 + 跨科排序（现有骨架轮）
  .addNode('syllabus', syllabusNode)             // 代码：buildSyllabusPlan，把章节摊到周
  .addNode('subjectAgent', subjectAgentNode)     // 每科一个 Send 实例；内部 LLM↔工具循环
  .addNode('integrate', integrateNode)           // 代码：合并、编译、硬校验
  .addNode('review', reviewNode)                 // LLM：全局 rubric 评审
  .addNode('finalize', finalizeNode)             // 代码 + 文档生成
  .addNode('fallbackPipeline', fallbackNode)     // 现有流水线（降级）
  .addEdge(START, 'intake')
  .addEdge('intake', 'skeleton')
  .addEdge('skeleton', 'syllabus')
  .addConditionalEdges('syllabus', fanOutSubjects) // 返回 Send[]：有包科目各一个
  .addEdge('subjectAgent', 'integrate')
  .addEdge('integrate', 'review')
  .addConditionalEdges('review', routeAfterReview) // Send 回流 | finalize | fallback
  .addEdge('finalize', END)
  .compile({ checkpointer })
```

- `fanOutSubjects`：`state.facts.subjects.filter(hasPack).map(s => new Send('subjectAgent', { subject: s, facts: slice(state.facts, s), units: unitsFor(state.syllabus, s), issues: [] }))`。LangGraph 等待并行分支全部完成后进入 `integrate`。
- `routeAfterReview`：有 error 级问题且 `round < 1` → 按 `subject` 分组 `Send` 回流（只重跑被点名的科目，没问题的科目不重跑）；否则进入 `finalize`；全图异常 → `fallbackPipeline`。
- 无包科目不进入 agent：`integrate` 阶段用现有细化流水线补齐，保证混合计划可组装。
- `skeleton` 是唯一的强依赖节点：它失败（模型不可用 / JSON 解析失败 / 阶段数不足）时后续所有节点都没有输入，直接 `fallbackPipeline`，不做单点重试以外的补救。

### 7.4 分科 Agent 的内部循环

**v1 的默认模式是「结构化输出 + 代码校验」，不是工具循环。** syllabus 已经确定性地给出了「哪周、哪章、多少分钟」，LLM 剩下的工作只是给每周写任务标题——一次 `chatComplete(json)` 就够，校验不过再带 `repairHint` 重跑一轮（沿用现有 refine 的模式）。下面的工具循环作为增强路径，只在确实需要「让模型自己查章节、查容量」时启用：它把主路径押在 function calling 上，而 BYOK 的国产模型 FC 质量参差，一旦不稳就得靠 7.7 的降级兜底，等于最稳的路径反而最复杂。

增强模式（工具循环），上限 2 轮、12 次工具调用：

```
1. 构造上下文切片：本科事实 + 本科章节 + 本科预算 + 问题单（不含全量计划）
2. LLM 产出意图（可调用工具）：
   - search_chapters / get_week_capacity / get_milestone
   - write_week_tasks（写入前校验，返回 accepted / rejected+errors）
   - get_critique（当前问题单）
3. 工具结果回灌；直到任务写满本科预算或达到轮数上限
4. 产出本科草稿（周任务、章节引用、review 标记）写回 subjectDrafts
```

工具校验是硬闸门：容量超限、跨周章节、未确认科目、时长越界一律拒绝并把错误返回给模型自改。两种模式产出同一份 `DraftSchema`，下游 `integrate` 不区分来源。

### 7.5 上下文管理

- **切片**：分科 agent 只拿本科数据；评审看整合后的计划摘要 + 任务样本 + 校验问题单；协调者（骨架轮）只看 brief、预算与科目包摘要——它运行在分科之前，既看不到也不该看到各科草稿；
- **摘要策略**：超过上下文预算时，用工具轨迹的结构化摘要（而非全文）拼接；单科上下文上限按 token 数截断，优先保留未解决的问题；
- **共享黑板**：agent 不直接互相调用，所有提案/决策/冲突写入 `blackboard`，由代码路由仲裁（v1 协调者不介入 review，见 4.3）；
- **防串扰**：科目间共享只通过 `integrate` 的确定性合并与评审问题单，避免 agent 互相改对方的草稿。

### 7.6 工具契约

工具是普通 TypeScript 函数 + JSON Schema 描述（OpenAI function calling 格式）：

| 工具 | 输入 | 输出 | 校验/副作用 |
| --- | --- | --- | --- |
| `search_chapters` | subject, query | 节点列表（id/chapter/title/kind/estHours） | 只读，关键词匹配 |
| `get_week_capacity` | weekStart | 净空闲分钟 | 只读，来自 brief |
| `get_milestone` | subject | 里程碑日期/分钟 | 只读 |
| `write_week_tasks` | subject, weekStart, tasks[] | accepted / rejected + 错误列表 | 容量、章节、科目、时长、跨周校验；写入本科草稿 |
| `get_critique` | subject? | 问题单 | 只读 |
| `get_user_signal` | subject? | 完成率/编辑偏好 | 只读，P3 接入，v1 返回空 |

工具只在 7.4 的增强模式下挂载；默认模式不传 `tools`，`chatComplete` 仍是纯文本 JSON 输出。

### 7.7 LLM 接入与工具调用

- 在 `shared/llm/client.ts` 新增带工具的会话函数（如 `chatWithTools()`），返回结构化 `content + toolCalls`，保留现有预算阶梯、超时、JSON 容错；**现有 `chatComplete()` 签名与 7 处调用方保持不变**；
- 这不是「加一个函数」：现有 `ChatMessage.role` 只有 `system | user | assistant`，没有 `tool`；`client.ts` 全文没有 tool 通道。需要扩展消息联合类型、加 `tool_call_id` 回灌，并把失败重试阶梯改写——现在是「400/422 → 预算减半 + 去掉 JSON 约束」，工具模式下还要多一类「模型不支持 tools」的识别与降级；
- 每次 LLM 调用仍由 `runWithAiUsage` 计量；agent 循环的 token 全部计入本次生成 job 的 usage；
- **能力探测**：BYOK 模型不支持 function calling 时（首次调用报 400/不支持），该科退回默认模式（无工具单轮 JSON + 代码校验）；再失败则该科走流水线；
- 全 agent 路径失败 → 整体降级回流水线，不影响可用性；
- v1 所有角色使用同一 `ResolvedLlmConfig`；多角色模型配置预留字段，后置。

### 7.8 检查点、轨迹与恢复

- 检查点：`MemorySaver`，`thread_id = jobId`；每个 super-step 快照在进程内，供同进程内回放与调试；
- **MySQL 没有官方 checkpointer**（官方为 Postgres/Mongo/Redis/SQLite），v1 不实现自定义 MySQL checkpointer；
- 运行快照与轨迹落 MySQL 新表 `plan_generation_runs`（P2）：`runId/jobId/userGuid/status/graphVersion/stateJson(MediumText)/metricsJson/timestamps`，节点边界与工具调用时增量写 `blackboard` 摘要，用于评测、审计、排障；
- 服务重启：未完成 job 失败，客户端走现有 `latest-draft` 回捞；v1 不做断点续跑；
- 若未来引入 Postgres/Redis，可切换官方 checkpointer 实现真正续跑。

### 7.9 进度与前端

- WS `planGeneration` 事件扩展可选字段：`agent`（chief/subject/critic）、`subject`、`phase`；旧客户端忽略新字段，进度文案仍可读；
- 进度阶段映射：skeleton=10%、syllabus=15%、subject_planning=20–65%、integrate=70%、review=80%、finalize=90–100%；
- 客户端 v1 不改 UI，只利用现有 `progressMessage` 展示"数学规划中 / 全局评审中"。

## 8. 流水线降级路径（P1 交付，P2 作为 fallback）

### 8.1 阶段细化改造（无 agent 时）

- 有章节树的科目：阶段内实际周按 ≤ 8 周分块，每块一次 LLM 调用；输出变体数与块内周数 1:1，**不再循环复用**；
- 全无章节树的阶段：保持现有 4–8 周变体循环逻辑；
- 混合情形：块内 prompt 对有包科目给出该周单元，对无包科目给 playbook 主题作参考；校验只对有包科目强制；
- `expandStageFromVariants` 在"变体数 = 阶段周数"时 `weekIdx % length` 等价于顺序取值，无需改展开逻辑。

### 8.2 Prompt 与校验

- refine prompt 增加该周单元清单（章节名、本轮专题名、kind、minutes、是否已掌握回顾），硬性要求只能使用当周单元、复习任务标注 `kind='review'`；回顾单元的任务写成回顾与自测，不写成系统学习；
- 新增校验：`CHAPTER_MISSING`（单元所属周无任务）、`CHAPTER_DRIFT`（引用了本周没有排单元的章节）；按失败周块重跑细化（带 repairHint），不整份重掷；
- critic rubric 增加章节覆盖与任务具体度；
- 文档生成不改结构；spec 带 syllabus 后，文档可引用章节时间线。

### 8.3 数据与接口

- Prisma：`PlanItem` 新增 `chapter String? @db.VarChar(64)` 与 `chapterId String? @db.VarChar(64)`，均 nullable，旧数据为空。`chapterId` 存章节 id，供后续「章节完成率」这类聚合使用；`chapter` 只做展示——只存 title 会让统计退化成字符串匹配，改一次标题就断链；
- `GeneratedItem` 增加 `chapterId?`（章节 id）、`chapterTitle?`（内存态校验用）；
- `serializePlan` 把 `chapter` 拼成「章节名 · 轮次」，轮次取值为 学习 / 练习 / 复习 / 回顾（如"极限与连续 · 回顾"），客户端只显示、不拼接；
- `PlanItemDto` 增加 `chapter: String? = null`（旧客户端忽略）；
- 客户端任务行标题下加小字标签，直接显示 `chapter`；
- 契约测试：`PlanItemChapterContractTest`。

### 8.4 口径里的已掌握章节

- 数据：`PlanBrief.examSubjects[]` 新增可选的 `masteredChapters?: string[]`（章节 id，最多 200 个），默认为空；`briefPatchSchema` 同步放行；
- 接口：`GET /plans/brief` 的响应单独加一个 `chapterOptions`（按科目名给出章节 id 与标题，按章节先后排列），不写回 brief。只在 `PLAN_KB_ENABLED=true` 且该科有内容包时返回；
- 客户端：口径确认页每科一行「已掌握章节（可选）」入口，点开是站内自制的多选弹层（不用系统原生控件，字号不小于 16px），默认不选；响应里没有该科选项时不显示入口；
- 与进度文字的区别：`progress` 是面谈得到的文字，只给模型做措辞参考；`masteredChapters` 是用户勾选的结果，决定排期。两者并列展示，不互相换算；
- 哈希：`masteredChapters` 非空时才写入 `canonicalBrief`。空数组一旦进入规范化结果，所有旧口径的 `briefHash` 都会变，线上已有计划的调整单会集体失效（`planBudget.ts` 里 `termWeekOneStart` 的注释是同一个坑）；
- 旧客户端不传该字段，行为与未勾选一致。

## 9. 端到端评测基座

### 9.1 Golden profiles

`server/scripts/eval-profiles/`，首发 6 个 fixture：

| 类型 | 周期 | 科目示例 |
| --- | --- | --- |
| 考研 | 180 / 300 / 450 天 | 数学一、英语一、政治、408 |
| 考公 | 60 / 90 / 180 天 | 行测、申论 |

每个 fixture 含 `ProfileInput` + `PlanBrief`（availability、milestones、remainingMinutes）+ 预期约束。其中考研 180 天的 fixture 在数学上勾选 3 个已掌握章节，用来对比 P0（不认识该字段）与 P1 的差别。

### 9.2 运行方式

`server/scripts/eval-plan-e2e.ts` + `npm run eval:plan:e2e`：

- 直接调用 `generateAiPlan`（P1）或编译好的 LangGraph（P2），不落库、不经过 job，用真实 LLM；
- 输出 `PlanMetrics`（复用并扩展 `eval.ts`）+ 新增指标：

| 指标 | 口径 |
| --- | --- |
| chapterCoverage | 有包科目已排分钟 / syllabus 分配分钟 |
| chapterDrift | 引用非本周章节的任务占比 |
| chapterTitleRatio | 带 chapter 字段的任务占比 |
| titleSpecificity | 标题含可验收口径（题量/页码/时限/正确率/产出物）的任务占比；「任务太泛」唯一直接对应的自动指标 |
| unitStretch | 单元实排分钟 ÷ (estHours × 60) 的 P50/P95，已掌握回顾单元不计；> 2 的占比即注水率 |
| stretchSplitRate | 触发拆分或合并的章节占比，用于反推 estHours 修正 |
| roundOverflowUnits | 没有对应类阶段或阶段装不下、被溢出到后续阶段的单元数 |
| repeatedWeeks | 沿用现有定义；目标：阶段内有章节树的科目为 0 |
| personalityTilt | 薄弱科目 practice+review 分钟占比 − 非薄弱科目对应占比（>0 表示倾斜生效） |
| errorCount | 沿用现有，必须为 0 |
| agentRounds | 各科 agent 轮数（P2） |
| toolRejectRate | `write_week_tasks` 被拒次数 / 总调用（P2） |
| tokenPerRun / wallClock | 单次生成总 token 与墙钟（P2，按 P0 基线校准上限） |

- `--out <file>` 保存 JSON 快照；不进 CI，由发版前手动执行。

### 9.3 基线与回归

- P0 先跑现有实现，落基线快照（`docs/superpowers/evals/2026-12-10-baseline.json`）；
- 真实 LLM 有随机性，基线按「同一 fixture 跑 2 次取均值 + 记录波动区间」落盘，验收比的是区间不是单点；
- P1 对比流水线版；P2 对比 agent 版；验收见第 13 节。

## 10. 线上反馈闭环（P3）

新增表 `plan_feedback_events`：

```prisma
model PlanFeedbackEvent {
  id        Int      @id @default(autoincrement())
  userGuid  String   @db.VarChar(36)
  planId    Int
  itemId    Int?
  type      String   @db.VarChar(32) // item_edit/item_delete/item_create/plan_confirm/plan_regenerate/adjust_request
  beforeText String? @db.Text
  afterText  String? @db.Text
  metaJson   String? @db.Text
  createdAt  DateTime @default(now())
  @@index([userGuid, createdAt])
  @@map("plan_feedback_events")
}
```

- 采集点：计划项编辑/删除/新增、确认（是否零编辑）、重生成、调整请求；
- 使用：聚合"编辑率/重生成原因/完成率"三个北极星；文本仅服务端留存，人工审核+脱敏后作为 L4 few-shot，不跨用户直接共享；
- 隐私：不新增对外接口，管理端只展示聚合指标。

## 11. 网上计划样例库（L4，P3）

- 来源：公开分享的高分计划/上岸经验帖（注明来源与授权范围）+ 自建样板；
- 归一化 schema：`{ id, targetType, horizonDays, subjects[], stageRatios[], weeklyRhythm, subjectMix, granularityNotes, source }`；
- 使用：只作为骨架/细化 prompt 的结构参考，不逐句复制；
- 规模：先 20–50 份，人工审核后入库，评测确认增益再扩量。

## 12. 兼容性与灰度

- `PLAN_KB_ENABLED=false` 且 `PLAN_AGENT_ENABLED=false`：行为与当前版本完全一致；
- 先开 KB（流水线版），评测达标后再开 AGENT；agent 失败自动回落到流水线；
- 放量按「App 版本 + 用户比例」双维度：1% → 10% → 50% → 全量，每档观察 24h 的 errorCount 与重生成率再推进；`chapter` 标签按 App 版本门控，旧版本不渲染新字段；
- 无内容包的类型/科目：始终走流水线或里程碑排期，输出结构不变；
- 旧客户端：忽略 `chapter` 与 WS 新增字段；新客户端兼容旧服务端；
- 已掌握章节：旧客户端不传该字段，行为与未勾选一致；开关关闭时确认页不出现勾选入口；
- 数据库迁移 additive + nullable，可回滚；
- 内容包校验失败只跳过该包并告警。

## 13. 分期与验收

**P0 评测基座（不改生成行为）**

- 交付：`eval:plan:e2e` 脚本、6 个 golden fixtures、基线快照；
- 验收：6 份基线可复现；现有测试全绿；线上行为无变化。

**P1 内容包 + Syllabus Planner + 流水线改造（考研、考公首发）**

- 交付：知识库框架与两个内容包、Planner、细化周块改造、章节校验、`chapter` 字段与客户端标签、口径确认页的已掌握章节勾选；
- 验收（`PLAN_KB_ENABLED=true`，对比 P0 基线）：
  - chapterCoverage ≥ 95%，chapterDrift ≤ 1%；
  - titleSpecificity ≥ 60% 且较 P0 提升 ≥ 20 个百分点（这是「任务太泛」的正面回答，其余指标只保证排得对）；
  - unitStretch P95 ≤ 2，注水率（unitStretch > 2 的章节占比）≤ 5%；
  - 阶段内重复周为 0；
  - 勾选了已掌握章节的 fixture：这些章节的 learn 分钟约为同等学时未掌握章节的 30%，对应任务经人工抽样确认写的是回顾与自测，不是系统学习；
  - errorCount = 0，utilization 波动 ≤ 10%，科目偏差不恶化；
  - 无包类型输出与基线逐字段一致（快照测试）；
  - 旧版本 App 不受影响。

**P2 LangGraph 多 Agent 编排（有包科目）**

- 交付：LangGraph 图与状态 schema、工具集、`chatComplete` 工具调用扩展、分科 agent、评审回流、运行快照表、WS 进度扩展；
- 验收（`PLAN_AGENT_ENABLED=true`，对比 P1 基线）：
  - 质量：chapterCoverage ≥ 95%、chapterDrift ≤ 1%、errorCount = 0、阶段内重复周 0，且"任务具体度"人工抽样评分不低于 P1；
  - 成本：token 与墙钟以 P0/P1 基线校准后设上限（初版目标 ≤ 2.5× P1 token，P50 ≤ 8 分钟），超限自动降级。调用次数先算清：P1 约 6 次（骨架 1 + 细化 4 + critic 1）；P2 默认模式约 6 次（skeleton 1 + 4 科 + review 1），增强模式约 10 次（每科多 1 轮工具往返）；
  - 韧性：skeleton 失败、工具调用不支持、单科失败、全图失败四条降级路径都有测试；重启后客户端能回捞草稿；
  - 观测：`plan_generation_runs` 能回放一次完整生成的节点与工具轨迹；
  - 旧客户端与无包类型行为不变。

**P3 反馈闭环 + 样例库扩量**

- 交付：反馈事件表与采集、聚合报表、L4 首批样例、`get_user_signal` 接入；
- 验收：编辑率/重生成原因可查询；样例库 ≥ 20 份；样例前后 e2e 指标有量化对比。

## 14. 风险与应对

| 风险 | 应对 |
| --- | --- |
| LangGraph.js 与 CommonJS/旧模块解析的兼容性 | 包为双格式（require → CJS），但仓库 `moduleResolution: node` 需 spike 验证；备选：`node16` 解析、动态 import、或把编排跑在独立 ESM worker |
| `@langchain/core` 随 langgraph 进依赖树 | 只用编排 API、不引模型类；版本与 langgraph 一起锁死；若体积或类型冲突不可接受，退回手写状态机（对外接口不变，见 7.1） |
| `skeleton` 是全图唯一强依赖节点 | 它一失败后续全部无输入；直接 `fallbackPipeline`，不重试、不部分继续；P1 的流水线路径本身就是它的兜底 |
| MySQL 无官方 checkpointer | v1 用 `MemorySaver` + `plan_generation_runs` 快照；不承诺续跑；未来换 Postgres/Redis 再启用官方 saver |
| 多 agent 成本与延迟放大 | 分科并行；默认模式每科 1 次调用，增强模式每科 ≤ 2 轮 / 12 次工具调用；全局 token 上限；超限自动降级流水线 |
| 模型不遵守章节分配 | `write_week_tasks` 硬校验；漂移/漏章入评审 reflux；多轮后仍漂移的任务编译期丢弃并计入指标 |
| BYOK 模型不支持 function calling | 能力探测 + 单轮无工具降级 + 流水线兜底 |
| 上下文膨胀 / agent 串扰 | 按科切片、摘要压缩、黑板隔离；agent 不直接互改草稿 |
| 内容包维护成本高 | 首版模块/专题粒度，版本化随发版；按评测缺口补章节 |
| 评测随机性 | 固定 temperature 与 prompt 版本；快照记录实现版本；必要时同 fixture 跑 2 次取均值 |
| 运行快照表膨胀 | 只存节点边界与工具摘要，存 MediumText + 定期清理；轨迹不存完整上下文全文 |

## 15. 测试策略

- 单测：内容包 schema（含同章节同轮唯一、prereq 不成环）、Planner 边界（三轮映射与溢出、已掌握降权、拉伸比拆分/合并等）、章节校验、`canonicalBrief` 只在非空时纳入 `masteredChapters`（旧口径哈希不变）、reducer（并行草稿合并 + 回流覆盖不重复）、路由函数（fan-out / 回流 / 降级）、工具校验拒绝路径、`topicsForSubject` 派生结果与 pack 一致；
- 集成：mock LLM（脚本化 tool_calls 与纯 JSON 两种返回）跑完整 LangGraph，覆盖正常生成、skeleton 失败、单科失败降级、全局失败降级、重启恢复边界；
- 契约：`PlanItemDto.chapter` 对齐；`chapterOptions` 与 `masteredChapters` 的字段对齐；WS 事件新字段对旧客户端的兼容；
- 回归：两个开关关闭时输出与基线一致；P1/P2 快照对比；
- 端到端：P0 基线、P1 对比、P2 对比，均手动/发版前执行。