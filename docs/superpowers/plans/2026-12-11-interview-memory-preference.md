# 面谈记忆与偏好征求实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **本仓约定：** main 工作树直接改、不建分支；实现子代理不得执行任何 git 写操作（add/commit/push/stash/checkout）；任务以「测试通过 + 报告」结束，控制器负责树快照与审查；不跑付费 LLM 评测。账本目录：`.superpowers/sdd/2026-12-11-interview-memory-preference/`。

**Goal:** 取消面谈轮数上限，AI 在事实与偏好齐全时收尾；用「摘要记忆 + brief 草案」保证长对话不丢上下文；收尾前征求计划偏好；面谈页提供记忆透明度面板与手动压缩。

**Architecture:** 服务端仍无状态：客户端携带 `memory`（≤800 字摘要）、未折叠消息与 `briefDraft`（不透明 PlanBrief JSON）。服务端在消息超过 24 条时把溢出部分摘要进 memory，只把「摘要 + 最近 24 条」送入模型；每轮返回 `context` 估算统计供面板展示。`done = 模型 done && facts.ready && preference 非空`。新增独立压缩端点复用同一摘要函数。

**Tech Stack:** Koa + TypeScript + Prisma + node:test；Android Compose + kotlinx.serialization；Gradle（JDK 17）。

**Spec:** `docs/superpowers/specs/2026-12-11-interview-memory-preference-design.md`

## Global Constraints

- 服务端验证：`cd server && npm run typecheck && npm test`；聚焦单测 `cd server && npx tsx --test src/modules/planning/aiCoach.test.ts`。
- Android 编译：`cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin :app:compileDebugUnitTestKotlin`；单测 `:app:testDebugUnitTest --tests "com.yanzhong.app.ui.plan.*"`；JDK 17。
- 固定口径：模型窗口 24 条、memory 上限 800 字、上下文预算 `INTERVIEW_CONTEXT_BUDGET_TOKENS` 默认 32768、回复服务端 clip 300、提示词要求 ≤250、手动压缩保留最近 4 条、HTTP `messages` 上限 200。
- 所有新字段可选；旧客户端（不带 memory/briefDraft）行为不变：不折叠、不带摘要、截断最近 24 条。
- 不写数据库表/列；`preference` 只随 `UserProfile.briefJson` 持久化。
- 不提交、不推送、不部署；不跑付费 LLM 评测。

---

### Task 1: PlanBrief 增加 preference（提示 + 哈希）

**Files:**
- Modify: `server/src/modules/planning/document.ts`（PlanBrief L118-146、EMPTY_BRIEF L148-162、normalizeBrief L394-421、mergeBrief L462-500、briefIsEmpty L505-516、briefToPrompt L644-665）
- Modify: `server/src/modules/planning/planBudget.ts`（canonicalBrief L178-209）
- Test: `server/src/modules/planning/document.test.ts`、`server/src/modules/planning/planBudget.test.ts`

**Interfaces:**
- Produces: `PlanBrief.preference?: string`（≤200 字）；`briefToPrompt` 输出 `考生偏好:…`；`canonicalBrief` 仅在非空时纳入。

- [ ] **Step 1: 写失败测试（归一化 + 提示）**

在 `document.test.ts` 末尾追加：

```ts
import { EMPTY_BRIEF, briefToPrompt, normalizeBrief } from './document'

test('preference: 截断 200 字并写入生成提示', () => {
  const brief = normalizeBrief({ preference: '稳'.repeat(300) })
  assert.equal(brief.preference?.length, 200)
  assert.match(briefToPrompt({ ...EMPTY_BRIEF, preference: '稳妥保底' }), /考生偏好:稳妥保底/)
  // 空串不输出行
  assert.doesNotMatch(briefToPrompt({ ...EMPTY_BRIEF, preference: '' }), /考生偏好/)
})
```

在 `planBudget.test.ts` 追加：

```ts
test('canonicalBrief: preference 为空不进哈希,非空才变化', () => {
  const base = brief()
  assert.equal(canonicalBrief(base, '2026-12-20'), canonicalBrief(brief(), '2026-12-20'))
  const withPref = brief({ preference: '稳妥优先' })
  assert.notEqual(canonicalBrief(withPref, '2026-12-20'), canonicalBrief(base, '2026-12-20'))
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/document.test.ts src/modules/planning/planBudget.test.ts`
Expected: FAIL（`preference` 类型/字段不存在、提示缺行）。

- [ ] **Step 3: 实现**

`document.ts`：

```ts
export interface PlanBrief {
  // ...现有字段
  /** 收尾前征求的计划倾向/学习方式（≤200 字）；空串=未问 */
  preference?: string
  availabilityConfirmed: boolean
  commitmentsConfirmed: boolean
}

export const EMPTY_BRIEF: PlanBrief = {
  // ...现有字段
  preference: '',
  availabilityConfirmed: false,
  commitmentsConfirmed: false,
}
```

`normalizeBrief` 返回对象里加：

```ts
preference: str(raw.preference, 200),
```

`mergeBrief` 返回对象里加：

```ts
preference: mergeText(base.preference ?? '', patch.preference ?? ''),
```

`briefIsEmpty` 增加条件：

```ts
&& !brief.preference
```

`briefToPrompt` 在 `其它补充` 后加入：

```ts
if (brief.preference) lines.push(`考生偏好:${brief.preference}`)
```

`planBudget.ts` `canonicalBrief` 的返回对象里加（与 `termWeekOneStart` 同写法，空串不写）：

```ts
...(brief.preference ? { preference: brief.preference } : {}),
```

- [ ] **Step 4: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/document.test.ts src/modules/planning/planBudget.test.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

报告新增字段、哈希不变性与测试结果。不做 git 操作。

---

### Task 2: 记忆核心（摘要折叠 + 上下文统计）

**Files:**
- Modify: `server/src/modules/planning/aiCoach.ts`（顶部常量、sanitizeMessages L190-202）
- Test: `server/src/modules/planning/aiCoach.test.ts`

**Interfaces:**
- Produces:
```ts
export type InterviewComplete = typeof chatComplete
export const INTERVIEW_MEMORY_WINDOW = 24
export const MAX_MEMORY_LENGTH = 800
export const INTERVIEW_CONTEXT_BUDGET_TOKENS: number
export function estimateTokens(text: string): number
export interface InterviewContextStats {
  usedTokens: number
  budgetTokens: number
  percent: number
  breakdown: { systemPrompt: number; profile: number; memory: number; messages: number }
  memoryChars: number
}
export function buildInterviewContextStats(input: {
  systemPrompt: string; profileContext: string; memory: string
  messages: Array<{ role: string; content: string }>; budgetTokens?: number
}): InterviewContextStats
export async function foldInterviewMemory(
  input: { memory?: string; messages: Array<{ role: 'user' | 'assistant'; content: string }>; keepRecent?: number },
  complete: InterviewComplete = chatComplete,
): Promise<{ memory: string; foldedCount: number }>
export function buildInterviewPromptParts(
  profile: ProfileInput | null, brief: PlanBrief | null, goalContext: GoalContext | null,
): { systemPrompt: string; profileContext: string }
export async function compressInterviewMemory(input: {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
  memory?: string
  keepRecent?: number
  promptParts?: { systemPrompt: string; profileContext: string }
}, complete?: InterviewComplete): Promise<{ memory: string; foldedCount: number; context?: InterviewContextStats }>
```

- [ ] **Step 1: 写失败测试**

在 `aiCoach.test.ts` 追加：

```ts
import { estimateTokens, foldInterviewMemory, buildInterviewContextStats } from './aiCoach'

const msg = (i: number) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `第${i}条对话` })

test('estimateTokens: CJK 按字、非 CJK 按 4 字符', () => {
  assert.equal(estimateTokens('你好'), 2)
  assert.equal(estimateTokens('abcd'), 1)
  assert.equal(estimateTokens('你好abcd'), 3)
})

test('foldInterviewMemory: 超过窗口折叠溢出并返回条数', async () => {
  const calls: any[] = []
  const fake = async (req: any) => { calls.push(req); return '这是摘要' }
  const result = await foldInterviewMemory(
    { memory: '', messages: Array.from({ length: 30 }, (_, i) => msg(i)), keepRecent: 24 }, fake as any)
  assert.equal(result.foldedCount, 6)
  assert.equal(result.memory, '这是摘要')
  assert.equal(calls.length, 1)
  assert.ok(String(calls[0].messages[1].content).includes('第0条对话'))
})

test('foldInterviewMemory: 不足窗口不调模型;失败保留旧摘要', async () => {
  let called = 0
  const short = await foldInterviewMemory({ memory: '旧', messages: [msg(0)] }, (async () => { called++; return 'x' }) as any)
  assert.equal(short.foldedCount, 0)
  assert.equal(short.memory, '旧')
  assert.equal(called, 0)

  const failed = await foldInterviewMemory(
    { memory: '旧', messages: Array.from({ length: 30 }, (_, i) => msg(i)), keepRecent: 24 },
    (async () => { throw new Error('boom') }) as any)
  assert.equal(failed.foldedCount, 0)
  assert.equal(failed.memory, '旧')
})

test('buildInterviewContextStats: 明细求和、百分比封顶、memoryChars', () => {
  const stats = buildInterviewContextStats({
    systemPrompt: '系统', profileContext: '档案', memory: '摘要', messages: [msg(0)], budgetTokens: 10,
  })
  assert.equal(stats.usedTokens,
    stats.breakdown.systemPrompt + stats.breakdown.profile + stats.breakdown.memory + stats.breakdown.messages)
  assert.equal(stats.percent, 100)
  assert.equal(stats.memoryChars, 2)
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/aiCoach.test.ts`
Expected: FAIL（导出不存在）。

- [ ] **Step 3: 实现**

`aiCoach.ts` 顶部：

```ts
export type InterviewComplete = typeof chatComplete
/** 模型窗口：只把最近 24 条送进面谈模型，更早的折叠进摘要 */
export const INTERVIEW_MEMORY_WINDOW = 24
export const MAX_MEMORY_LENGTH = 800
/** 上下文预算：用于面板百分比（估算），不承诺等于厂商窗口 */
export const INTERVIEW_CONTEXT_BUDGET_TOKENS = Math.max(4096,
  Number(process.env.INTERVIEW_CONTEXT_BUDGET_TOKENS ?? 32768) || 32768)
const MAX_INPUT_MESSAGES = 200
const MEMORY_MAX_TOKENS = 600

export interface InterviewContextStats {
  usedTokens: number
  budgetTokens: number
  percent: number
  breakdown: { systemPrompt: number; profile: number; memory: number; messages: number }
  memoryChars: number
}

/** CJK 近似 1 字 1 token，非 CJK 近似 4 字符 1 token；只用于展示 */
export function estimateTokens(text: string): number {
  let cjk = 0
  let other = 0
  for (const ch of text) {
    if (/[\u3400-\u9fff\uf900-\ufaff]/.test(ch)) cjk++
    else other++
  }
  return Math.ceil(cjk + other / 4)
}

export function buildInterviewContextStats(input: {
  systemPrompt: string; profileContext: string; memory: string
  messages: Array<{ role: string; content: string }>; budgetTokens?: number
}): InterviewContextStats {
  const breakdown = {
    systemPrompt: estimateTokens(input.systemPrompt),
    profile: estimateTokens(input.profileContext),
    memory: estimateTokens(input.memory),
    messages: estimateTokens(input.messages.map(m => `${m.role === 'user' ? '考生' : '规划师'}:${m.content}`).join('\n')),
  }
  const usedTokens = breakdown.systemPrompt + breakdown.profile + breakdown.memory + breakdown.messages
  const budgetTokens = Math.max(1, input.budgetTokens ?? INTERVIEW_CONTEXT_BUDGET_TOKENS)
  return {
    usedTokens,
    budgetTokens,
    percent: Math.min(100, Math.round((usedTokens / budgetTokens) * 100)),
    breakdown,
    memoryChars: input.memory.length,
  }
}

function clipMemory(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_MEMORY_LENGTH)
}

/**
 * 摘要缓冲：把「旧摘要 + 窗口外消息」压成新摘要。
 * 失败不阻塞面谈：保留旧摘要、foldedCount=0，客户端下轮重试。
 */
export async function foldInterviewMemory(
  input: { memory?: string; messages: Array<{ role: 'user' | 'assistant'; content: string }>; keepRecent?: number },
  complete: InterviewComplete = chatComplete,
): Promise<{ memory: string; foldedCount: number }> {
  const oldMemory = clipMemory(input.memory)
  const keep = Math.max(1, input.keepRecent ?? INTERVIEW_MEMORY_WINDOW)
  const messages = sanitizeMessages(input.messages)
  if (messages.length <= keep) return { memory: oldMemory, foldedCount: 0 }
  const overflow = messages.slice(0, messages.length - keep)
  const transcript = overflow.map(m => `${m.role === 'user' ? '考生' : '规划师'}:${m.content}`).join('\n')
  try {
    const content = await complete({
      feature: 'interview',
      messages: [
        { role: 'system', content: '你是面谈记忆压缩器。只输出压缩后的记忆正文,不要 Markdown、不要解释。' },
        { role: 'user', content: [
          `已有记忆:${oldMemory || '(无)'}`,
          '需要折叠的早期对话:',
          transcript,
          '把两者合并成一段不超过 800 字的记忆。保留:考生确认过的事实、表达过的偏好/顾虑/自评、未解决的话题或分歧、明确要求记住的事。不要编造,不要写计划正文。',
        ].join('\n') },
      ],
      temperature: 0.2,
      maxTokens: MEMORY_MAX_TOKENS,
    })
    const memory = clipMemory(content)
    if (!memory) return { memory: oldMemory, foldedCount: 0 }
    return { memory, foldedCount: overflow.length }
  } catch (error) {
    console.warn(`[planning] 面谈记忆压缩失败:${error instanceof Error ? error.message : String(error)}`)
    return { memory: oldMemory, foldedCount: 0 }
  }
}

/** 面谈与手动压缩共用的提示块：系统提示 + 档案上下文（含 goal context） */
export function buildInterviewPromptParts(
  profile: ProfileInput | null, brief: PlanBrief | null, goalContext: GoalContext | null,
): { systemPrompt: string; profileContext: string } {
  return {
    systemPrompt: buildInterviewSystemPrompt(goalContext),
    profileContext: profileContext(profile, brief, goalContext),
  }
}

/** 手动压缩：只把最后 keepRecent(默认 4)条之前的内容折进摘要；不足 5 条不调模型 */
export async function compressInterviewMemory(input: {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
  memory?: string
  keepRecent?: number
  promptParts?: { systemPrompt: string; profileContext: string }
}, complete: InterviewComplete = chatComplete): Promise<{ memory: string; foldedCount: number; context?: InterviewContextStats }> {
  const keep = Math.max(1, input.keepRecent ?? 4)
  const folded = await foldInterviewMemory({ memory: input.memory, messages: input.messages, keepRecent: keep }, complete)
  if (!input.promptParts) return folded
  const recent = sanitizeMessages(input.messages).slice(-keep)
  return {
    ...folded,
    context: buildInterviewContextStats({
      systemPrompt: input.promptParts.systemPrompt,
      profileContext: input.promptParts.profileContext,
      memory: folded.memory,
      messages: recent,
    }),
  }
}
```

同时把 `sanitizeMessages` 的默认上限从 24 改成 200（新常量）。

- [ ] **Step 4: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/aiCoach.test.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

---

### Task 3: 取消轮数上限 + 偏好门槛 + 真人口吻

**Files:**
- Modify: `server/src/modules/planning/aiCoach.ts`（MIN/MAX 常量 L20-22、SYSTEM_PROMPT L65-123、runPlanInterview L311-403）
- Test: `server/src/modules/planning/aiCoach.test.ts`

**Interfaces:**
- Produces: `export async function runPlanInterviewWith(complete: InterviewComplete, input: InterviewInput): Promise<InterviewResult>`；`runPlanInterview` 变为 `runPlanInterviewWith(chatComplete, input)` 的薄封装。

- [ ] **Step 1: 写失败测试（done 门槛 + 偏好兜底 + 长度）**

在 `aiCoach.test.ts` 追加完整 brief 夹具与用例：

```ts
import { runPlanInterviewWith } from './aiCoach'

const readyBrief = normalizeBrief({
  summary: '在职二战', goals: ['浙大 408'], constraints: ['在职'],
  focus: ['数学'], materials: [], notes: [],
  examSubjects: [{
    name: '数学一', progress: '一轮', scope: '高数线代概率', remainingMinutes: 600,
    milestone: '真题一轮', milestoneDate: dayIso(60), milestoneMinutes: 300, estimated: false,
  }],
  availability: [1, 2, 3, 4, 5, 6, 7].map(weekday => ({ weekday, windows: [{ start: '08:00', end: '12:00' }] })),
  fixedCommitments: [], availabilityConfirmed: true, commitmentsConfirmed: true,
})

function interviewJson(patch: Record<string, unknown> = {}) {
  return JSON.stringify({ reply: '接着聊', options: ['稳妥保底', '均衡安排', '冲一把'], done: false, brief: readyBrief, ...patch })
}

const profileStub = {
  targetType: '考研', examDate: new Date(`${dayIso(180)}T00:00:00.000Z`),
  studyWindows: ['上午'], foundation: '一般', weakSubjects: ['数学'],
} as any

test('done: 模型说 done 但偏好为空 → 不放行,补问倾向', async () => {
  const complete = async () => JSON.stringify({
    reply: '信息够了,可以生成', options: [], done: true, brief: { ...readyBrief, preference: '' },
  })
  const result = await runPlanInterviewWith(complete as any, { messages: [], profile: profileStub })
  assert.equal(result.done, false)
  assert.deepEqual(result.options, ['稳妥保底', '均衡安排', '冲一把'])
  assert.match(result.reply, /稳妥|均衡|冲/)
})

test('done: 事实齐 + 偏好齐 + 模型 done → 放行;轮数不设上限', async () => {
  const complete = async () => JSON.stringify({
    reply: '可以生成了', options: [], done: true, brief: { ...readyBrief, preference: '均衡,先保数学真题' },
  })
  const messages = Array.from({ length: 40 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `第${i}轮` }))
  const result = await runPlanInterviewWith(complete as any, { messages, profile: profileStub })
  assert.equal(result.done, true)
  assert.equal(result.brief?.preference, '均衡,先保数学真题')
})

test('回复超长时按 300 字截断', async () => {
  const complete = async () => JSON.stringify({
    reply: '话'.repeat(500), options: [], done: false, brief: readyBrief,
  })
  const result = await runPlanInterviewWith(complete as any, { messages: [], profile: profileStub })
  assert.ok(result.reply.length <= 300)
})

test('提示词: 偏好规则与真人口吻规则存在', () => {
  const prompt = buildInterviewSystemPrompt(null)
  assert.ok(prompt.includes('稳妥保底'))
  assert.ok(prompt.includes('brief.preference'))
  assert.ok(prompt.includes('不要用模板'))
})
```

> 注：`dayIso` 若测试文件没有，补 `const dayIso = (n: number) => { const d = new Date(Date.now() + n * 86400000); return d.toISOString().slice(0, 10) }`。

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/aiCoach.test.ts`
Expected: FAIL（`runPlanInterviewWith` 不存在、done 仍被轮数限制）。

- [ ] **Step 3: 实现**

1. 删除 `MAX_INTERVIEW_TURNS`；保留 `MIN_INTERVIEW_TURNS` 仅用于提示。
2. `MAX_REPLY_LENGTH` 180 → 300。
3. `runPlanInterview` 改为：
```ts
export async function runPlanInterview(input: InterviewInput): Promise<InterviewResult> {
  return runPlanInterviewWith(chatComplete, input)
}

export async function runPlanInterviewWith(complete: InterviewComplete, input: InterviewInput): Promise<InterviewResult> {
  // 原 runPlanInterview 主体，把 chatComplete({...}) 换成 complete({...})
}
```
4. 去掉 `wantsWrapUp = forced || turns >= MAX_INTERVIEW_TURNS`；改为：
```ts
const preference = (knownBrief?.preference ?? '').trim()
const knownFacts = knownBrief
  ? assessPlanningFacts(knownBrief, dayStart(new Date()), input.profile?.examDate ?? dayStart(new Date()))
  : null
const wantsWrapUp = forced
```
5. user prompt 的收尾引导改为：
```ts
wantsWrapUp
  ? '用户要求直接收尾:请把已确认的事实汇总进 brief,done=true,不要再提问。'
  : knownFacts?.ready && !preference
    ? '必要事实已经齐了。本轮只问一次考生对计划的倾向(稳妥保底/均衡/冲一把)与想法,并给这三个快捷选项;问完下一轮再收尾,本轮不要输出 done。'
    : preference && knownFacts?.ready
      ? '事实与偏好都已齐,请直接收尾 done=true,不要再提问。'
      : turns < MIN_INTERVIEW_TURNS
        ? `请继续追问,至少聊满 ${MIN_INTERVIEW_TURNS} 轮再考虑收尾,并把已确认的事实持续写进 brief。`
        : hasKnownFacts
          ? '科目、空闲时段和固定占用已在问卷里确认过,不要再问这些;最多再问 1 个最关键的逐科问题,其余按经验估进 brief 并标 estimated=true。'
          : '问到分型段里的关键点与最薄弱的环节就够收尾了;其余信息按经验估进 brief 并标 estimated=true。'
```
6. done 判定：
```ts
const modelSaysDone = parsed?.done === true
const preferenceReady = (brief.preference ?? '').trim().length > 0
const done = (modelSaysDone || forced) && facts.ready && (preferenceReady || forced)
if (done) return { reply, options: [], done: true, brief }
let finalReply = reply
let finalOptions = options
if (modelSaysDone && facts.ready && !preferenceReady && !forced) {
  finalReply = clipReply(`${reply}\n你希望计划偏稳妥保底、均衡，还是冲一把？`, MAX_REPLY_LENGTH)
  finalOptions = ['稳妥保底', '均衡安排', '冲一把']
} else if (modelSaysDone && !facts.ready) {
  const hint = facts.missing.length
    ? `还差这几项:${facts.missing.join('、')}`
    : facts.deficits.length
      ? `现在的空闲时间还盖不住:${facts.deficits.map(d => `${d.subject} ${d.milestone}缺${d.missingMinutes}分钟`).join('、')}`
      : ''
  if (hint) finalReply = clipReply(`${reply}\n${hint}`, MAX_REPLY_LENGTH)
}
return { reply: finalReply, options: finalOptions, done: false, brief }
```
7. 系统提示：
   - 规则 2 替换为：
```
2. reply 先具体回应考生上一句(可引用原词),再决定是否给一句判断或权衡,最后只留一个问题。
   禁止「好的/明白」式模板开头;禁止连续两轮使用同一句式;禁止序号、项目符号、Markdown 和括号清单;
   不要复述档案或上一轮已确认的信息。整段 reply 不超过 250 字。
```
   - 追加规则：
```
9. 收尾前必须问一次考生对计划的倾向:稳妥保底、均衡、冲一把(可按目标类型补一个学习方式问题,但本轮仍只问这一件事)。
   提问前先用一到两句给出多维权衡(上限与风险),再提出问题;options 给这三个倾向。
   考生回答后写进 brief.preference(不超过 200 字);考生说「你定/无所谓」写「无特别偏好,按均衡安排」;考生已主动表达过就直接写入。
10. 考生反问或闲聊:先用一到两句回答,再把话头拉回本轮要问的一件事,不要无视问题硬切清单。
```

- [ ] **Step 4: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/aiCoach.test.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

---

### Task 4: 面谈主链路接入摘要记忆与 context 统计

**Files:**
- Modify: `server/src/modules/planning/aiCoach.ts`（runPlanInterviewWith、userPrompt、返回值）
- Test: `server/src/modules/planning/aiCoach.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `foldInterviewMemory` / `buildInterviewContextStats` / `INTERVIEW_MEMORY_WINDOW`。
- Produces: `InterviewInput.memory?: string`；`InterviewResult.memory/foldedCount/context`。

- [ ] **Step 1: 写失败测试（折叠 + 摘要进入 prompt + context）**

```ts
test('memory: 新客户端超过窗口时先折叠,摘要进入 prompt 并返回 context', async () => {
  const calls: any[] = []
  const complete = async (req: any) => {
    calls.push(req)
    if (calls.length === 1) return '早期摘要:考生在职,数学薄弱'
    return JSON.stringify({ reply: '继续', options: [], done: false, brief: readyBrief })
  }
  const messages = Array.from({ length: 30 }, (_, i) => ({
    role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `第${i}条`,
  }))
  const result = await runPlanInterviewWith(complete as any, {
    messages, profile: profileStub, memory: '',
  })
  assert.equal(result.foldedCount, 6)
  assert.equal(result.memory, '早期摘要:考生在职,数学薄弱')
  assert.ok(result.context && result.context.breakdown.memory > 0)
  const interviewPrompt = calls[1].messages[1].content as string
  assert.ok(interviewPrompt.includes('早期摘要:考生在职,数学薄弱'))
})

test('memory: 旧客户端不带 memory 时不折叠、行为不变', async () => {
  let calls = 0
  const complete = async () => { calls++; return JSON.stringify({ reply: '继续', options: [], done: false, brief: readyBrief }) }
  const messages = Array.from({ length: 30 }, (_, i) => ({
    role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `第${i}条`,
  }))
  const result = await runPlanInterviewWith(complete as any, { messages, profile: profileStub })
  assert.equal(calls, 1)
  assert.equal(result.foldedCount, undefined)
})
```

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/aiCoach.test.ts`
Expected: FAIL（memory 未接入）。

- [ ] **Step 3: 实现**

`InterviewInput` 增加 `memory?: string`；`InterviewResult` 增加：
```ts
memory?: string
foldedCount?: number
context?: InterviewContextStats
```

`runPlanInterviewWith` 内、解析 messages 后：
```ts
const sanitized = sanitizeMessages(input.messages)
const memoryEnabled = input.memory !== undefined
let memory = clipMemory(input.memory ?? '')
let foldedCount = 0
if (memoryEnabled) {
  const folded = await foldInterviewMemory({ memory, messages: sanitized }, complete)
  memory = folded.memory
  foldedCount = folded.foldedCount
}
const recent = sanitized.slice(-INTERVIEW_MEMORY_WINDOW)
```
- 用 `recent` 替换所有原来直接用 `messages` 的转写（`transcript(recent)`、`turns` 计数可用 `sanitized` 统计用户消息）。
- userPrompt 增加摘要段：
```ts
...(memory ? ['', '更早对话摘要(延续用,不要重复询问已确认的事):', memory] : []),
```
- 解析后统计：
```ts
const systemPrompt = buildInterviewSystemPrompt(goalContext)
const profileBlock = profileContext(input.profile, knownBrief, goalContext)
const context = buildInterviewContextStats({ systemPrompt, profileContext: profileBlock, memory, messages: recent })
```
- 两个返回分支都带上 `...(memoryEnabled ? { memory, foldedCount } : {}), context`；done 分支也要带。

- [ ] **Step 4: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/aiCoach.test.ts`
Expected: PASS。

- [ ] **Step 5: 报告**

---

### Task 5: Service 合并 briefDraft、透传 memory、新增压缩端点

**Files:**
- Modify: `server/src/modules/planning/service.ts`（PlanningAi L1318-1326、createPlanningService 默认 AI、interview L1815-1878、新增 compressInterview）
- Modify: `server/src/modules/planning/routes.ts`（interviewSchema L60-75、新增 compress 路由，放在 `/plans/interview` 之后）
- Test: `server/src/modules/planning/service.test.ts`

**Interfaces:**
- Consumes: `normalizeBrief/mergeBrief`、`runPlanInterview` 的新字段、`foldInterviewMemory`。
- Produces:
```ts
// PlanningAi
compressInterview?: (input: {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
  memory?: string
  promptParts: { systemPrompt: string; profileContext: string }
}) => Promise<{ memory: string; foldedCount: number; context?: InterviewContextStats }>
// service
interview(userGuid, input: { messages?: unknown; force?: boolean; memory?: string; briefDraft?: string })
compressInterview(userGuid, input: { messages?: unknown; memory?: string })
```

- [ ] **Step 1: 写失败测试**

在 `service.test.ts` 找到已有 interview stub 的用例组，追加：

```ts
test('interview: 合并 briefDraft 并回传 memory/foldedCount/briefDraft/context', async () => {
  const fake = createFakeDb()
  const ai = {
    configured: () => true,
    generate: async () => { throw new Error('not used') },
    interview: async (input: any) => {
      assert.equal(input.brief.summary, '草案画像') // briefDraft 合并进 brief
      assert.equal(input.memory, '旧摘要')
      return {
        reply: '继续', options: [], done: false, brief: input.brief,
        memory: '新摘要', foldedCount: 4,
        context: { usedTokens: 120, budgetTokens: 32768, percent: 0,
          breakdown: { systemPrompt: 40, profile: 50, memory: 10, messages: 20 }, memoryChars: 3 },
      }
    },
  }
  const service = createPlanningService(fake.db, ai as any)
  await service.upsertProfile(USER, validProfile() as any)
  const result = await service.interview(USER, {
    messages: [{ role: 'user', content: '嗯' }],
    memory: '旧摘要',
    briefDraft: JSON.stringify({ summary: '草案画像' }),
  })
  assert.equal(result.memory, '新摘要')
  assert.equal(result.foldedCount, 4)
  assert.equal(result.context?.usedTokens, 120)
  assert.ok(result.briefDraft && JSON.parse(result.briefDraft).summary === '草案画像')
})

test('compressInterview: 透传消息/摘要/提示块,返回压缩与 context', async () => {
  const fake = createFakeDb()
  const ai = {
    configured: () => true,
    generate: async () => { throw new Error('not used') },
    compressInterview: async (input: any) => {
      assert.equal(input.memory, '旧')
      assert.equal(input.messages.length, 2)
      assert.ok(input.promptParts.systemPrompt.length > 0)
      return { memory: '新的', foldedCount: 2,
        context: { usedTokens: 80, budgetTokens: 32768, percent: 0,
          breakdown: { systemPrompt: 20, profile: 30, memory: 10, messages: 20 }, memoryChars: 2 } }
    },
  }
  const service = createPlanningService(fake.db, ai as any)
  await service.upsertProfile(USER, validProfile() as any)
  const result = await service.compressInterview(USER, {
    messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }],
    memory: '旧',
  })
  assert.equal(result.memory, '新的')
  assert.equal(result.foldedCount, 2)
  assert.equal(result.context?.usedTokens, 80)
})

test('compressInterview: AI 未配置返回 503', async () => {
  const fake = createFakeDb()
  const service = createPlanningService(fake.db, { configured: () => false, generate: async () => { throw new Error('x') } } as any)
  await assert.rejects(() => service.compressInterview(USER, { messages: [] }), (error: any) => error.code === 'AI_NOT_CONFIGURED')
})
```

> `seedProfileAndBrief` 若不存在，按本文件既有方式手写：`fake.userProfile.upsert` 或复用 `serviceWithAi` 风格，确保 profile 里有考试日期与 briefJson。

- [ ] **Step 2: 运行确认失败**

Run: `cd server && npx tsx --test src/modules/planning/service.test.ts`
Expected: FAIL（新参数/方法不存在）。

- [ ] **Step 3: 实现 service**

1. `PlanningAi` 增加 `compressInterview?`；`createPlanningService` 默认值增加 `compressInterview: compressInterviewMemory`（从 aiCoach 导入）。
2. `interview` 入参签名扩展；方法体：
```ts
const messages = Array.isArray(input.messages) ? (input.messages as InterviewInput['messages']) : []
let draftBrief: PlanBrief | null = null
if (typeof input.briefDraft === 'string' && input.briefDraft.trim()) {
  try { draftBrief = normalizeBrief(JSON.parse(input.briefDraft)) } catch { draftBrief = null }
}
const profileBrief = profileRow ? briefFromRow(profileRow) : null
const knownBrief = draftBrief ? (profileBrief ? mergeBrief(profileBrief, draftBrief) : draftBrief) : profileBrief
const memory = typeof input.memory === 'string' ? input.memory : undefined
result = await ai.interview({ messages, profile, force: input.force === true, brief: knownBrief, goalContext, memory })
```
3. 返回处：
```ts
const brief = normalizeBrief(result.brief)
// ...needProfile 分支不变
return {
  ...result,
  brief,                       // 每轮都回传，客户端携带草案
  briefDraft: JSON.stringify(brief),
}
```
（`done` 时照旧把 `brief` 落库；`needProfile` 分支不返回 briefDraft。）
4. 把 `interview()` 里内联构建 goalContext 的那段抽成私有函数（签名如下），interview 与 compress 共用：
```ts
function goalContextFor(profileRow: any, profile: ProfileInput | null, brief: PlanBrief | null): GoalContext | undefined {
  if (!profile || !brief || !profileRow) return undefined
  return buildGoalContext({
    targetType: profile.targetType,
    brief,
    examDate: toDay(profileRow.examDate),
    checkpoint: profile.targetType === '法考' && profileRow.checkpointExamDate
      ? { date: dateOnly(profileRow.checkpointExamDate), label: profileRow.checkpointExamLabel ?? null }
      : null,
  })
}
```
5. 新方法：
```ts
async compressInterview(userGuid: string, input: { messages?: unknown; memory?: string }) {
  if (!ai.compressInterview || !ai.configured()) {
    throw new ApiError(503, 'AI_NOT_CONFIGURED', 'AI 面谈服务尚未配置,请稍后再试')
  }
  const messages = Array.isArray(input.messages)
    ? input.messages as Array<{ role: 'user' | 'assistant'; content: string }>
    : []
  const profileRow = await db.userProfile.findUnique({ where: { userGuid } })
  const profile = profileRow ? profileInputFromRow(profileRow) : null
  const brief = profileRow ? briefFromRow(profileRow) : null
  const promptParts = buildInterviewPromptParts(profile, brief, goalContextFor(profileRow, profile, brief) ?? null)
  return ai.compressInterview({
    messages,
    memory: typeof input.memory === 'string' ? input.memory : undefined,
    promptParts,
  })
}
```
6. `createPlanningService` 默认 AI 里加 `compressInterview: compressInterviewMemory`；import 增加 `buildInterviewPromptParts` 与 `compressInterviewMemory`。
5. `routes.ts`：
```ts
const interviewSchema = z.object({
  messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(8000) })).max(200).optional(),
  memory: z.string().max(2000).optional(),
  briefDraft: z.string().max(20000).optional(),
  force: z.boolean().optional(),
})
const interviewCompressSchema = z.object({
  messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(8000) })).max(200).optional(),
  memory: z.string().max(2000).optional(),
})
router.post('/plans/interview/compress', requireAuth, apiLimit(), aiAccessGate(), aiUsageMeter(), async ctx => {
  const parsed = interviewCompressSchema.safeParse(ctx.request.body ?? {})
  if (!parsed.success) throw new ApiError(400, 'INVALID_PARAMS', '压缩参数不合法')
  const result = await planningService.compressInterview(ctx.state.auth!.userGuid, parsed.data)
  ctx.body = { ...result, usage: currentUsageSummary(), serverTime: Date.now() }
})
```
路由注册在 `/plans/interview` 之后、`/plans/timetable` 之前（两者都必须在 `/plans/:id` 之前）。

- [ ] **Step 4: 运行测试**

Run: `cd server && npm run typecheck && npx tsx --test src/modules/planning/service.test.ts`
Expected: PASS（既有 586+ 用例不回归）。

- [ ] **Step 5: 报告**

---

### Task 6: 客户端 DTO 与面谈 VM（memory/cursor/briefDraft/压缩）

**Files:**
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/remote/Api.kt`（InterviewReq/Resp L852-875、ApiClient 接口 L1131 附近）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanInterviewViewModel.kt`（InterviewUiState、InterviewSessionSnapshot、advance、persist、beginSession 恢复）
- Test: `YanZhong/app/src/test/java/com/yanzhong/app/ui/plan/InterviewMemoryTest.kt`（新建）

**Interfaces:**
- Produces:
```kotlin
@Serializable data class InterviewContextDto(
  val usedTokens: Int = 0, val budgetTokens: Int = 0, val percent: Int = 0,
  val breakdown: InterviewContextBreakdownDto = InterviewContextBreakdownDto(),
  val memoryChars: Int = 0)
@Serializable data class InterviewContextBreakdownDto(
  val systemPrompt: Int = 0, val profile: Int = 0, val memory: Int = 0, val messages: Int = 0)
// InterviewReq 增加 memory: String? = null, briefDraft: String? = null（@EncodeDefault(NEVER)）
// InterviewResp 增加 memory/briefDraft/foldedCount/context
@Serializable data class InterviewCompressReq(val messages: List<InterviewMessageDto> = emptyList(), val memory: String? = null)
@Serializable data class InterviewCompressResp(val memory: String = "", val foldedCount: Int = 0,
  val context: InterviewContextDto? = null, val usage: UsageSummaryDto? = null)
// VM 内部纯函数
internal fun interviewMessagesToSend(messages: List<InterviewMessageDto>, foldedCount: Int, max: Int = 200): List<InterviewMessageDto>
```

- [ ] **Step 1: 写失败测试（纯函数）**

新建 `InterviewMemoryTest.kt`：

```kotlin
package com.yanzhong.app.ui.plan

import com.yanzhong.app.data.remote.InterviewContextBreakdownDto
import com.yanzhong.app.data.remote.InterviewContextDto
import com.yanzhong.app.data.remote.InterviewMessageDto
import org.junit.Assert.assertEquals
import org.junit.Test

class InterviewMemoryTest {
    @Test fun sendWindowDropsFoldedMessagesAndCapsAt200() {
        val messages = (0 until 230).map { InterviewMessageDto("user", "m$it") }
        val sent = interviewMessagesToSend(messages, foldedCount = 10, max = 200)
        assertEquals(200, sent.size)
        assertEquals("m30", sent.first().content)
        assertEquals("m229", sent.last().content)
    }

    @Test fun sendWindowKeepsEverythingWhenUnderCap() {
        val messages = (0 until 5).map { InterviewMessageDto("user", "m$it") }
        assertEquals(5, interviewMessagesToSend(messages, foldedCount = 0).size)
        assertEquals(0, interviewMessagesToSend(messages, foldedCount = 5).size)
    }

    @Test fun memoryChipLabelShowsPercent() {
        val stats = InterviewContextDto(usedTokens = 120, budgetTokens = 1000, percent = 12,
            breakdown = InterviewContextBreakdownDto(10, 20, 30, 60), memoryChars = 40)
        assertEquals("记忆 12%", memoryChipLabel(stats))
        assertEquals(null, memoryChipLabel(null))
    }
}
```

- [ ] **Step 2: 运行确认失败**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:testDebugUnitTest --tests "com.yanzhong.app.ui.plan.InterviewMemoryTest"`
Expected: FAIL（函数/DTO 不存在）。

- [ ] **Step 3: 实现 DTO 与 VM**

`Api.kt`：
```kotlin
@Serializable
data class InterviewReq(
    val messages: List<InterviewMessageDto> = emptyList(),
    @EncodeDefault(EncodeDefault.Mode.NEVER) val memory: String? = null,
    @EncodeDefault(EncodeDefault.Mode.NEVER) val briefDraft: String? = null,
    val force: Boolean = false,
)

@Serializable
data class InterviewResp(
    val reply: String = "",
    val options: List<String> = emptyList(),
    val done: Boolean = false,
    val brief: PlanBriefDto? = null,
    val briefDraft: String? = null,
    val memory: String? = null,
    val foldedCount: Int? = null,
    val context: InterviewContextDto? = null,
    val needProfile: Boolean = false,
    val usage: UsageSummaryDto? = null,
    val serverTime: Long = 0,
)

@Serializable
data class InterviewContextDto(
    val usedTokens: Int = 0,
    val budgetTokens: Int = 0,
    val percent: Int = 0,
    val breakdown: InterviewContextBreakdownDto = InterviewContextBreakdownDto(),
    val memoryChars: Int = 0,
)

@Serializable
data class InterviewContextBreakdownDto(
    val systemPrompt: Int = 0, val profile: Int = 0, val memory: Int = 0, val messages: Int = 0,
)

@Serializable
data class InterviewCompressReq(
    val messages: List<InterviewMessageDto> = emptyList(),
    @EncodeDefault(EncodeDefault.Mode.NEVER) val memory: String? = null,
)

@Serializable
data class InterviewCompressResp(
    val memory: String = "",
    val foldedCount: Int = 0,
    val context: InterviewContextDto? = null,
    val usage: UsageSummaryDto? = null,
)
```
Retrofit 接口（放在 `interview` 之后）：
```kotlin
@POST("api/v1/plans/interview/compress")
suspend fun compressInterview(@Body body: InterviewCompressReq): InterviewCompressResp
```

`PlanInterviewViewModel.kt`：
- `InterviewUiState` 增加：
```kotlin
val memory: String? = null,
val foldedCount: Int = 0,
val briefDraft: String? = null,
val contextStats: InterviewContextDto? = null,
val showMemorySheet: Boolean = false,
val compressing: Boolean = false,
val memoryNotice: Int? = null,
```
- `InterviewSessionSnapshot` 增加：
```kotlin
val memory: String? = null,
val foldedCount: Int = 0,
val briefDraft: String? = null,
```
- 纯函数（文件底部、类外）：
```kotlin
internal fun interviewMessagesToSend(
    messages: List<InterviewMessageDto>,
    foldedCount: Int,
    max: Int = 200,
): List<InterviewMessageDto> {
    val rest = messages.drop(foldedCount.coerceAtLeast(0))
    return if (rest.size > max) rest.takeLast(max) else rest
}
internal fun memoryChipLabel(stats: InterviewContextDto?): String? =
    stats?.let { "记忆 ${it.percent}%" }
```
- `advance()`：
```kotlin
val s = _ui.value
val toSend = interviewMessagesToSend(s.messages, s.foldedCount)
runCatching { ApiClient.aiApi().interview(InterviewReq(messages = toSend, memory = s.memory ?: "", briefDraft = s.briefDraft)) }
```
（新客户端始终发送 memory 字符串——首次为空串，服务端据此启用折叠；旧行为只取决于服务端字段。）
成功后：
```kotlin
val folded = resp.foldedCount ?: 0
_ui.update {
    it.copy(
        messages = snapshot + InterviewMessageDto("assistant", resp.reply),
        options = if (resp.done) emptyList() else resp.options,
        done = resp.done, brief = resp.brief ?: it.brief, sending = false,
        memory = resp.memory ?: it.memory,
        foldedCount = it.foldedCount + folded,
        briefDraft = resp.briefDraft ?: it.briefDraft,
        contextStats = resp.context ?: it.contextStats,
        memoryNotice = folded.takeIf { n -> n > 0 } ?: it.memoryNotice,
        turnUsage = resp.usage,
    )
}
```
- `persist()` 写入 `memory/foldedCount/briefDraft`；快照构造补三字段。
- `beginSession` 恢复：`setSessionUi(...)` 后把 `saved.memory/foldedCount/briefDraft` 写回状态（BUILD/ADJUST 两分支都要；可在 `setSessionUi` 的 fresh 构造里带上）。`setSessionUi` 的保留列表也要带上 `contextStats`（若恢复时只想沿用旧值，可不持久化 contextStats，保持 null 等下一轮）。
- 新增：
```kotlin
fun openMemorySheet() { _ui.update { it.copy(showMemorySheet = true) } }
fun dismissMemorySheet() { _ui.update { it.copy(showMemorySheet = false) } }
fun dismissMemoryNotice() { _ui.update { it.copy(memoryNotice = null) } }

fun compressMemory() {
    val s = _ui.value
    if (s.compressing || s.busy) return
    viewModelScope.launch {
        _ui.update { it.copy(compressing = true, error = null) }
        val toSend = interviewMessagesToSend(s.messages, s.foldedCount)
        runCatching { ApiClient.aiApi().compressInterview(InterviewCompressReq(messages = toSend, memory = s.memory ?: "")) }
            .fold({ resp ->
                _ui.update {
                    it.copy(
                        compressing = false,
                        memory = resp.memory.ifBlank { it.memory },
                        foldedCount = it.foldedCount + resp.foldedCount,
                        contextStats = resp.context ?: it.contextStats,
                        turnUsage = resp.usage ?: it.turnUsage,
                        memoryNotice = resp.foldedCount.takeIf { n -> n > 0 },
                    )
                }
                persist()
            }, { e ->
                if (e.planServerError()?.isQuotaExhausted() == true) {
                    _ui.update { it.copy(compressing = false, quotaExhausted = true) }
                } else {
                    _ui.update { it.copy(compressing = false, error = "压缩失败(${e.userMessage()})，稍后再试") }
                }
            })
    }
}
```
> `InterviewReq` 与 `InterviewCompressReq` 的 memory 空串语义：服务端以 `memory !== undefined` 判断新客户端；`@EncodeDefault(NEVER)` 只在 null 时省略，空串会发送。

- [ ] **Step 4: 运行测试与编译**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin :app:compileDebugUnitTestKotlin :app:testDebugUnitTest --tests "com.yanzhong.app.ui.plan.InterviewMemoryTest"`
Expected: PASS。

- [ ] **Step 5: 报告**

---

### Task 7: 面谈页记忆面板（胶囊 + MemorySheet + 自动折叠提示）

**Files:**
- Create: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/InterviewMemorySheet.kt`
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanInterviewScreen.kt`（SubPageHeader 尾部 L150-155、CHATTING 列表顶部、showUsageSheet 附近 L379、输入框 placeholder L319）
- Test: `YanZhong/app/src/test/java/com/yanzhong/app/ui/plan/InterviewMemoryTest.kt`

**Interfaces:**
- Consumes: `InterviewUiState.contextStats/memoryNotice/showMemorySheet/compressing`、`vm.openMemorySheet/compressMemory/dismissMemorySheet/dismissMemoryNotice`。
- Produces: `@Composable fun InterviewMemorySheet(stats: InterviewContextDto?, foldedCount: Int, memoryChars: Int, compressing: Boolean, canCompress: Boolean, onCompress: () -> Unit, onDismiss: () -> Unit)`。

- [ ] **Step 1: 写失败测试（明细行纯函数）**

在 `InterviewMemoryTest.kt` 增加：

```kotlin
@Test fun memoryBreakdownRowsUseFourCategories() {
    val stats = InterviewContextDto(usedTokens = 100, budgetTokens = 1000, percent = 10,
        breakdown = InterviewContextBreakdownDto(systemPrompt = 10, profile = 20, memory = 30, messages = 40),
        memoryChars = 50)
    val rows = memoryBreakdownRows(stats)
    assertEquals(listOf("系统提示词", "备考档案与目标", "摘要记忆", "最近对话"), rows.map { it.label })
    assertEquals(listOf(10, 20, 30, 40), rows.map { it.tokens })
}
```

- [ ] **Step 2: 运行确认失败**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:testDebugUnitTest --tests "com.yanzhong.app.ui.plan.InterviewMemoryTest"`
Expected: FAIL（`memoryBreakdownRows` 不存在）。

- [ ] **Step 3: 实现**

`InterviewMemorySheet.kt`（新文件）：

```kotlin
package com.yanzhong.app.ui.plan

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.background
import androidx.compose.ui.unit.dp
import com.yanzhong.app.data.remote.InterviewContextDto
import com.yanzhong.app.ui.theme.AppSheet
import com.yanzhong.app.ui.theme.PrimaryButton
import com.yanzhong.app.ui.theme.ProgressLine

internal data class MemoryBreakdownRow(val label: String, val tokens: Int)
internal fun memoryBreakdownRows(stats: InterviewContextDto?): List<MemoryBreakdownRow> {
    if (stats == null) return emptyList()
    val b = stats.breakdown
    return listOf(
        MemoryBreakdownRow("系统提示词", b.systemPrompt),
        MemoryBreakdownRow("备考档案与目标", b.profile),
        MemoryBreakdownRow("摘要记忆", b.memory),
        MemoryBreakdownRow("最近对话", b.messages),
    )
}

@Composable
fun InterviewMemorySheet(
    stats: InterviewContextDto?,
    foldedCount: Int,
    memoryChars: Int,
    compressing: Boolean,
    canCompress: Boolean,
    onCompress: () -> Unit,
    onDismiss: () -> Unit,
) {
    AppSheet(title = "面谈记忆", onDismiss = onDismiss) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically) {
            Text("上下文窗口", style = MaterialTheme.typography.titleSmall)
            Text("${stats?.percent ?: 0}%", style = MaterialTheme.typography.titleSmall)
        }
        Spacer(Modifier.height(8.dp))
        ProgressLine(progress = ((stats?.percent ?: 0) / 100f).coerceIn(0f, 1f))
        Spacer(Modifier.height(8.dp))
        Text("超过 24 条会自动把早期对话收进摘要，不压缩也能继续聊。",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(14.dp))
        memoryBreakdownRows(stats).forEach { row ->
            Row(Modifier.fillMaxWidth().padding(vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(8.dp).clip(CircleShape).background(MaterialTheme.colorScheme.secondary))
                Spacer(Modifier.size(8.dp))
                Text(row.label, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                Text("${row.tokens} tokens", style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Spacer(Modifier.height(8.dp))
        Text("已折叠 $foldedCount 条 · 摘要 $memoryChars/800 字",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(14.dp))
        PrimaryButton(
            text = if (compressing) "正在压缩…" else "压缩早期对话",
            onClick = onCompress,
            enabled = canCompress && !compressing,
        )
        Spacer(Modifier.height(6.dp))
        Text("会把较早内容摘要进记忆，需等待片刻并消耗少量 AI 额度。",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
```

> 圆点若 `height(8.dp)` 无宽度会不可见：改用 `Modifier.size(8.dp).clip(CircleShape).background(...)` 并可直接用 `MaterialTheme.colorScheme.secondary`。以实际编译为准。

`PlanInterviewScreen.kt`：
- SubPageHeader 尾部：
```kotlin
state.contextStats?.let { stats ->
    StatusPill(
        text = memoryChipLabel(stats) ?: "记忆",
        tone = PillTone.NEUTRAL,
        modifier = Modifier.clickable(onClick = vm::openMemorySheet),
    )
}
```
- CHATTING 列表顶部（`LazyColumn` 之前）：
```kotlin
state.memoryNotice?.let { n ->
    Text(
        "已把较早的 $n 条对话收进记忆 · 查看",
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.secondary,
        modifier = Modifier.fillMaxWidth()
            .clickable(onClick = vm::openMemorySheet)
            .padding(horizontal = 16.dp, vertical = 6.dp),
    )
}
```
- 在 `showUsageSheet` 分支旁：
```kotlin
if (state.showMemorySheet) {
    InterviewMemorySheet(
        stats = state.contextStats,
        foldedCount = state.foldedCount,
        memoryChars = state.contextStats?.memoryChars ?: (state.memory?.length ?: 0),
        compressing = state.compressing,
        canCompress = state.messages.isNotEmpty() && !state.busy,
        onCompress = vm::compressMemory,
        onDismiss = vm::dismissMemorySheet,
    )
}
```
- placeholder：`if (state.done) "还有要纠正的内容？" else "回答，也可以说说你的想法"`。

- [ ] **Step 4: 运行编译与单测**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin :app:compileDebugUnitTestKotlin :app:testDebugUnitTest --tests "com.yanzhong.app.ui.plan.InterviewMemoryTest"`
Expected: PASS。

- [ ] **Step 5: 报告**

---

### Task 8: 全量验收（服务端 + 客户端 + 模拟器走查）

**Files:** 无新增（验证任务）

- [ ] **Step 1: 服务端全量**

Run: `cd server && npm run typecheck && npm test`
Expected: 全绿（现有 586+ 用例 + 本计划新增）。

- [ ] **Step 2: 客户端编译与单测**

Run: `cd YanZhong && ./gradlew.bat --no-daemon :app:compileDebugKotlin :app:compileDebugUnitTestKotlin :app:testDebugUnitTest`
Expected: 全绿。

- [ ] **Step 3: 模拟器走查（手工，不跑付费评测）**

1. 新建/进入一条已有档案的 BUILD 面谈，连续聊 15+ 轮（可用「嗯」「你定」+ 自由输入混合），确认不因轮数被强制收尾。
2. 事实齐后出现偏好问题；点「均衡安排」后出现生成按钮；生成草稿正常。
3. 顶部「记忆 N%」胶囊出现；打开面板看到四类明细与「已折叠 0 条」；再聊 3+ 轮后数字与折叠数变化。
4. 点「压缩早期对话」，等待后面板数字变化、出现提示；额度不足时弹现有额度弹层。
5. 杀进程重进：对话、记忆胶囊、brief 草案仍在；生成按钮状态正确。
6. 旧版本客户端/旧服务端组合不受影响（手动回退 APK 或只看字段可选性）。

- [ ] **Step 4: 报告**

汇总测试输出、模拟器截图/说明、已知限制（估算百分比、本机存档不跨设备）。

---

## 自检记录

- Spec 覆盖：preference（Task 1）、摘要折叠/统计（Task 2/4）、无轮数上限与偏好门槛/口吻（Task 3）、服务与压缩端点（Task 5）、客户端记忆与面板（Task 6/7）、验收（Task 8）。
- 旧客户端兼容：Task 4 的「memory !== undefined」判定 + Task 5 可选字段。
- 无占位符；所有新增接口签名在相邻任务中一致。