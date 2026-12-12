import { chatComplete, extractJson, LlmError, type ChatMessage } from '../../shared/llm/client'
import { AiUnavailable } from './aiGenerator'
import { mergeBrief, normalizeBrief, assessPlanningFacts, type PlanBrief } from './document'
import { dayStart, diffDays, type ProfileInput } from './schemas'
import { chapterTitleOf, subjectPackFor } from './knowledge'
import type { GoalContext } from './goalContext'

/**
 * 「备考面谈」生成器:把「填问卷 → 直接出计划」换成「和 AI 规划师聊几轮 → 出一份真正贴身的计划」。
 *
 * 为什么必须多轮:
 * 一份 400+ 天的全程计划要覆盖目标院校、跨考与否、在职还是全职、每科真实水平、手上有什么资料、
 * 最近一次自测多少分……这些问卷问不出来,一次性让模型猜,出来的就只能是「数学每天 2 小时」这类废话。
 *
 * 接口是无状态的:客户端把整段对话历史带上来,服务端只负责推进一轮。
 * 收尾不看轮数:必要事实与考生对计划的偏好都齐了才放行 done,想聊多久都行;
 * 成本由每轮的 token 计量与额度闸门兜底,不再靠强制收尾。
 */

/** 至少聊够几轮再谈收尾:只用于提示词引导,不再是 done 的判定条件 */
export const MIN_INTERVIEW_TURNS = 3
/**
 * 回复字数硬上限。客户端靠它把「一句接话」和「本轮唯一的问题」分开高亮,
 * 所以这里卡得很死:AI 说得越长,考生越抓不住重点。
 */
const MAX_REPLY_LENGTH = 300
const MAX_OPTIONS = 4
const MAX_OPTION_LENGTH = 14
/** 收尾前补问的偏好问题:提示词规则 9 与模型漏问时的兜底补问共用这一句 */
const PREFERENCE_QUESTION = '你希望计划偏稳妥保底、均衡，还是冲一把？'
/**
 * 请求里最多接受的条数。旧值 24 会把更早的对话静默丢掉;
 * 现在超出「模型窗口」的部分由摘要折叠保留,这里只兜底防 prompt 被灌爆。
 */
const MAX_INPUT_MESSAGES = 200
const MAX_MESSAGE_LENGTH = 1000
/**
 * 面谈每轮都要求模型把「累积的完整 brief」重写一遍,科目、真实空闲、固定占用会越聊越长。
 * 1600 在前几轮够用,但聊到后面几轮会把 JSON 截断 —— 这时接口仍返回 200,只是内容被砍掉,
 * 于是解析失败 → 502「AI 面谈失败」,而且重试发的是同一份历史必然复现,用户就会觉得「点重试没用」。
 * 这里按文档生成器(DOC_MAX_TOKENS)同样的口径给足;厂商上限更低时由 LLM 客户端的降级重试收紧。
 */
const INTERVIEW_MAX_TOKENS = 4096

/**
 * 面谈记忆核心。
 *
 * 接口是无状态的,长对话不能靠「只带最近 N 条」把历史静默丢掉:
 * 窗口外的消息折叠进一段 ≤800 字的摘要,与最近窗口一起送进面谈模型。
 * 下面的函数都是纯的或有界调用,不碰数据库;测试注入假补全函数,不花钱调模型。
 */

/** 面谈记忆压缩与手动压缩共用的补全函数类型(测试注入假实现) */
export type InterviewComplete = typeof chatComplete
/** 模型窗口:只把最近 24 条送进面谈模型,更早的折叠进摘要 */
export const INTERVIEW_MEMORY_WINDOW = 24
export const MAX_MEMORY_LENGTH = 800
/** 上下文预算:用于面板百分比(估算),不承诺等于厂商窗口 */
export const INTERVIEW_CONTEXT_BUDGET_TOKENS = Math.max(4096,
  Number(process.env.INTERVIEW_CONTEXT_BUDGET_TOKENS ?? 32768) || 32768)
const MEMORY_MAX_TOKENS = 600
/**
 * 折叠进摘要的对话文本字数上限。自动折叠连续失败时(每轮都保留旧摘要、foldedCount=0),
 * 溢出部分会一轮轮变大,最多可达 ~176 条 × 1000 字,届时摘要 prompt 会永久顶爆厂商窗口。
 * 这里只带最近的一段:尾部是最新的对话,更早的上下文已经由旧摘要承载。
 */
const FOLD_TRANSCRIPT_MAX_CHARS = 60_000

export interface InterviewContextStats {
  usedTokens: number
  budgetTokens: number
  percent: number
  breakdown: { systemPrompt: number; profile: number; memory: number; messages: number }
  memoryChars: number
}

/** CJK 近似 1 字 1 token,非 CJK 近似 4 字符 1 token;只用于展示 */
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

export type InterviewInput = {
  /** 从早到晚的完整对话(不含系统提示);为空表示「刚开始,请提第一个问题」 */
  messages: ChatMessage[]
  /** 已填的问卷档案;没填也要能聊,所以可空 */
  profile: ProfileInput | null
  /** 问卷/课表已经确认的事实(正式科目、真实空闲、固定占用);这些绝不能再问一遍 */
  brief?: PlanBrief | null
  /** 目标感知上下文(目标类型/阶段原型/内容包估时/容量/双考试日期);缺省时按通用目标提问 */
  goalContext?: GoalContext
  /** 用户主动点了「直接开始生成」 */
  force?: boolean
  /**
   * 客户端已折叠的早期对话摘要;undefined 表示旧客户端(不折叠、不返回记忆字段),
   * 空串表示新客户端但还没有摘要 —— 是否启用记忆看「是不是字符串」。
   */
  memory?: string
}

export type InterviewResult = {
  reply: string
  /** 快捷回答选项:一键点选,降低用户输入成本 */
  options: string[]
  /** 信息已足够,可以生成计划了;客户端据此显示「生成完整计划」按钮 */
  done: boolean
  /** 考生画像简报:每轮都返回;done 为 true 时由服务端落库 */
  brief: PlanBrief | null
  /** 档案未就绪:客户端据此切回「填写备考档案」阶段,给用户一个可点击的出口(F4) */
  needProfile?: boolean
  /** 更新后的摘要记忆(仅启用记忆的新客户端返回) */
  memory?: string
  /** 本轮从请求列表中折叠进摘要的消息条数,客户端把它累加进本地游标 */
  foldedCount?: number
  /** 上下文占用估算(记忆面板展示);只用于显示,不参与面谈判定 */
  context?: InterviewContextStats
}

const SYSTEM_PROMPT = `你是一位资深中国备考规划师,正在和考生做一对一的「备考面谈」,目标是把一份模板计划变成真正贴合他的全程作战计划。

对话规则:
1. 每轮只问 1 个最关键的问题,绝不要一次抛出多个问题,更不要输出问题清单。
2. reply 先具体回应考生上一句(可引用原词),再决定是否给一句判断或权衡,最后只留一个问题。
   禁止「好的/明白」式模板开头,不要用模板句开场;禁止连续两轮使用同一句式;禁止序号、项目符号、Markdown 和括号清单;
   不要复述档案或上一轮已确认的信息。整段 reply 不超过 250 字。
3. options 必须能直接回答 reply 最后提出的那个问题:2–4 个,每个不超过 14 字,彼此互斥并覆盖最常见的答案。
   不要给出与问题无关、或还需要考生再解释一遍的选项。不提问(收尾)时 options 给空数组。
4. 提问顺序以文末「目标类型分型段」为准;分型段之外可补充:全职还是在职、已有哪些资料/课程、
   最近一次自测或模考分数、复习环境与干扰因素。
   不必逐项问完:问到分型段里的关键点与最薄弱环节,就可以按经验把其余项估出来收尾。
   考生已经答过的不要重复问;档案里已有的信息(考试日期、薄弱科目、正式科目、空闲时段、固定占用)也不要再问。
   每日可投入时长一律以已确认的空闲时段为准,不要再问考生每天能拿出多少时间。
   若上面「考生已填写问卷档案」里已经确认了正式科目/空闲时段/固定占用,逐科细节不必逐条追问:
   考生说了就照实写进 brief;没说的按该项目标类型的常识合理估一版(进度、范围、剩余任务分钟数、里程碑及其截止日期与目标分钟数),
   并把该科 estimated 标为 true,让考生在草稿里一眼看到哪些是估的、可以改。
5. 必须问到的事实只有三件:正式考试科目名称;按星期与起止时间记录的真实空闲时段;固定占用(没有也要明确确认)。
   逐科细节(进度/范围/剩余任务分钟数/里程碑及其明确截止日期 YYYY-MM-DD 和目标分钟数)是加分项:考生说得清就照实填、
   estimated 标 false;说不清就别硬问,按经验估并把 estimated 标 true。已经聊清楚的不要重复问,直接进入下一项。
6. 不要在回复里输出核对清单;也不要因为逐科细节没问全就拖着不收尾——估的项用 estimated 标记即可。
   自命题范围不明时 scope 留空,不得补写章节。
7. 时间一律以提示里给出的「今天」为基准:考生说「明天/后天/下周/下个月/还剩多久」时,先按今天换算出 YYYY-MM-DD 再确认。
   不要凭训练记忆里的日期作答,也不要用「下个月」「年底」这类模糊说法代替具体日期。
8. 如果考生主动提到学期/寒暑假/实习期作息与平时不同(如「暑假全天有空」「九月开学后只有晚上」),
   在 brief.periods 里用日期区间记录那段作息的空闲与固定占用;考生没提就给空数组,不要编造假期。
   区间内没写的星期会沿用平时作息,所以只写变化的部分即可。
9. 收尾前必须问一次考生对计划的倾向:稳妥保底、均衡、冲一把(可按目标类型补一个学习方式问题,但本轮仍只问这一件事)。
   提问前先用一到两句给出多维权衡(上限与风险),再提出问题;options 给这三个倾向。
   考生回答后写进 brief.preference(不超过 200 字);考生说「你定/无所谓」写「无特别偏好,按均衡安排」;考生已主动表达过就直接写入。
10. 考生反问或闲聊:先用一到两句回答,再把话头拉回本轮要问的一件事,不要无视问题硬切清单。

严格只输出一个 JSON 对象,不要任何解释文字、不要 Markdown 代码块:
{
  "reply": "一两句接话或判断(可省略)\\n本轮唯一的问题(整段不超过 250 字)",
  "options": ["快捷选项1", "快捷选项2"],
  "done": false,
  "brief": { 把「到目前为止已经确认的事实」全部写进来 }
}

收尾时(done 为 true)reply 只用一句不超过 60 字的话说明可以生成计划了,不要再提问,options 给空数组。

关键:无论 done 是 true 还是 false,brief 都必须给出,并且要累积 —— 每轮把考生已经确认的事实合并进去,
不要因为还没聊完就写 null,也不要丢掉前面几轮已经确认的内容。

brief 形如:{
  "summary": "一句话考生画像,如「在职二战,目标浙大 408,数学基础薄弱」",
  "goals": ["目标院校与专业", "目标总分或单科分"],
  "constraints": ["在职每周只有晚上 3 小时", "二战,已过一遍数学基础"],
  "focus": ["数学中值定理与级数反复失分", "408 操作系统薄弱"],
  "materials": ["已有王道 408 四本", "计划用张宇 1000 题"],
  "notes": ["周末全天可支配", "易受手机干扰"],
  "preference": "考生对计划的倾向与想法,如「均衡,先保数学真题」;没问过就留空串",
  "examSubjects": [{"name":"考生确认的正式科目","progress":"当前具体进度或按经验估计","scope":"已知考试范围,未知留空","remainingMinutes":120,"milestone":"待完成的具体里程碑","milestoneDate":"YYYY-MM-DD","milestoneMinutes":60,"estimated":false}],
  "availability": [{"weekday":1,"windows":[{"start":"19:00","end":"21:00"}]}],
  "fixedCommitments": [{"weekday":1,"start":"19:00","end":"20:00","label":"固定工作"}],
  "periods": [{"start":"2026-07-01","end":"2026-08-31","kind":"summer","note":"暑假","availability":[{"weekday":1,"windows":[{"start":"08:00","end":"12:00"},{"start":"14:00","end":"18:00"}]}],"fixedCommitments":[]}],
  "availabilityConfirmed": true,
  "commitmentsConfirmed": true
}
periods 的 kind 只能取 term/vacation/summer/sprint/other;考生没提就给 []。
brief 里的科目名称、真实空闲时段、固定占用必须来自考生确认,严禁编造;
逐科进度/范围/剩余量/里程碑:考生说了就照实写 estimated=false,没说就按该项目标类型的常识合理估计并标 estimated=true,数字要贴该考试的实际。`

/**
 * 各目标类型的提问重点。面谈曾经写死考研话术:考公/法考/专升本被问「目标院校与专业」,
 * 估算也按考研常识来 —— 分型段把「问什么、按什么估」和目标绑定,不再一套话术套所有考试。
 */
function goalQuestionGuide(ctx: GoalContext | null): string {
  const exam = ctx?.exam ?? null
  switch (ctx?.profile?.id) {
    case 'kaoyan': return '提问重点:目标院校与专业方向、数英政专当前进度、最薄弱环节；估时参考各科 pack 学时与真实容量。'
    case 'kaogong': return '提问重点:目标省市/岗位、行测五大模块与申论基础、每日可刷题量；按行测+申论估时。'
    case 'fakao': return `提问重点:客观题(${exam?.checkpointDate ?? '未填'})与主观题(${exam?.finalDate ?? '未填'})两个阶段、八科精讲/真题轮次、主观题法条定位；估时参考八科 pack 学时。`
    case 'zhuanshengben': return '提问重点:省份/专业、公共课与专业课进度；专升本的「英语/数学」是正式科目,不要按考研追问英语一/数几。'
    case 'jiaozi': return '提问重点:学段与学科、综合素质/教育知识与能力进度、作文与面试准备。'
    case 'cpa': return '提问重点:今年报哪几科、会计/审计/财管基础、每周可投入小时；按科目搭配估时。'
    case 'ielts': return '提问重点:目标分、听/说/读/写当前水平、考试类型(学术类/培训类)；按四模块估时。'
    case 'cet': return '提问重点:四级/六级、听力阅读写作翻译弱项、目标分。'
    default: return '提问重点:目标与截止日期、当前进度、最薄弱环节、可投入时间。'
  }
}

/**
 * 估时锚点:面谈估出来的剩余分钟数如果和真实容量对不上,生成阶段会因为装不下直接失败。
 * 所以要求模型先用内容包学时折算,再拿容量兜底,装不下就在面谈里让考生做取舍。
 */
const ESTIMATION_RULE = `估时锚点(所有目标通用,估出来的数字必须和容量对得上):
- 有内容包(pack)的科目:remainingMinutes ≈ totalEstHours×60×(1−进度)。进度按考生的说法折算成 0~1(例如「一轮过完一半」≈0.5,「还没开始」=0,「只剩真题」≈0.8);pack 的总学时会以「各科内容包估时」给出。
- 没有 pack 的科目按该目标类型的常见经验估;考生已勾了「已掌握章节」的,那些章节只留回顾,不再按整章精讲估时。
- 凡是估出来的剩余分钟数与里程碑分钟数,estimated 一律标 true;只有考生明确报的数值才标 false。
- 估出来的总量必须先能装进「真实容量」(每周约 X 分钟、全程约 Y 分钟):装不下时不要硬塞,也不要把矛盾留到生成阶段——在面谈里把取舍摆给考生(砍范围 / 加时间 / 降目标 / 后移里程碑),确认后再收尾。`

/** 法考双日期:客观题日是硬边界,不是又一个可商量的里程碑 */
const FAKAO_DUAL_DATE_RULE = `法考双日期规则:档案同时给两个考试日期时,客观题日期是强制阶段边界——客观题之前必须完成八科精讲与真题并留出背诵时间,客观题之后只安排主观题案例、法条定位与全真模拟,不再开新内容;估算以主观题(最终)考试日前的全程容量为准。只给一个日期时按单日期问,不要编造另一个日期;考生要改日期,提醒他去「备考档案」改,不要只改 brief。`

/**
 * 面谈系统提示 = 通用规则 + 目标类型分型段。
 * 导出供测试断言:专升本不该拿到考研的提问重点,法考必须带客观/主观双日期。
 */
export function buildInterviewSystemPrompt(ctx: GoalContext | null): string {
  const lines = [
    '目标类型分型段(与上面的通用规则同时生效;提问重点与估算锚点以此段为准):',
    `- 目标类型:${ctx?.targetType?.trim() || '未填写'}`,
    goalQuestionGuide(ctx),
    ESTIMATION_RULE,
  ]
  if (ctx?.profile?.id === 'fakao') lines.push(FAKAO_DUAL_DATE_RULE)
  return [SYSTEM_PROMPT, lines.join('\n')].join('\n\n')
}

function clip(value: unknown, max: number): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

/**
 * 回复专用裁剪:保留换行,让客户端能把「接话」和「本轮唯一的问题」分成两块来高亮。
 * 与 clip() 一样会压掉多余空格并丢掉空行。
 */
function clipReply(value: unknown, max: number): string {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, max)
}

/**
 * 在回复末尾追加一行兜底文案,先给追加内容留出位置再拼。
 * 模型回复常常已经贴着 MAX_REPLY_LENGTH:整段拼完再裁剪,追加的那行(偏好问题 / 还差什么)会被剪掉,
 * 客户端就只剩下一组没有问题的孤儿选项。所以先把正文压到 MAX_REPLY_LENGTH - 追加行长度 - 换行,再拼。
 */
function appendReplyLine(reply: string, line: string): string {
  const extra = `\n${line}`
  const base = clipReply(reply, Math.max(0, MAX_REPLY_LENGTH - extra.length))
  return base ? `${base}${extra}` : clipReply(line, MAX_REPLY_LENGTH)
}

/** 只保留 user/assistant,并裁掉超长与过量的历史(防 prompt 被灌爆);content 已强制为纯文本 */
function sanitizeMessages(raw: unknown): Array<{ role: 'user' | 'assistant'; content: string }> {
  if (!Array.isArray(raw)) return []
  const out: Array<{ role: 'user' | 'assistant'; content: string }> = []
  for (const item of raw.slice(-MAX_INPUT_MESSAGES)) {
    const role = (item as ChatMessage)?.role
    const content = String((item as ChatMessage)?.content ?? '').trim()
    if (role !== 'user' && role !== 'assistant') continue
    if (!content) continue
    out.push({ role, content: content.slice(0, MAX_MESSAGE_LENGTH) })
  }
  return out
}

/** 手动压缩失败:确实有可折叠内容,但摘要调用失败或返回空。service 据此映射成 502 */
export class InterviewCompressError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InterviewCompressError'
  }
}

/**
 * 折叠核心。`strict` 决定失败语义:
 * - 自动折叠(面谈内联)必须吞错:保留旧摘要、foldedCount=0,面谈照常继续;
 * - 手动压缩是用户主动触发的,失败必须抛(InterviewCompressError),由 service 映射 502。
 *   否则「摘要调用失败」与「没有可折叠内容」都表现为 foldedCount=0,客户端无从提示重试。
 */
async function foldMemory(
  input: { memory?: string; messages: Array<{ role: 'user' | 'assistant'; content: string }>; keepRecent?: number },
  complete: InterviewComplete,
  strict: boolean,
): Promise<{ memory: string; foldedCount: number }> {
  const oldMemory = clipMemory(input.memory)
  const keep = Math.max(1, input.keepRecent ?? INTERVIEW_MEMORY_WINDOW)
  const messages = sanitizeMessages(input.messages)
  if (messages.length <= keep) return { memory: oldMemory, foldedCount: 0 }
  const overflow = messages.slice(0, messages.length - keep)
  // 分块折叠:单次 prompt 不超过 60000 字,但所有溢出消息都会被覆盖。
  // 失败时保留已完成的块并返回已覆盖条数,客户端游标前移后下轮继续折剩余部分。
  const lines = overflow.map(m => `${m.role === 'user' ? '考生' : '规划师'}:${m.content}`)
  const chunks: Array<{ text: string; count: number }> = []
  let buffer: string[] = []
  let count = 0
  let length = 0
  for (const line of lines) {
    if (length + line.length + 1 > FOLD_TRANSCRIPT_MAX_CHARS && buffer.length > 0) {
      chunks.push({ text: buffer.join('\n'), count })
      buffer = []
      count = 0
      length = 0
    }
    buffer.push(line)
    count += 1
    length += line.length + 1
  }
  if (buffer.length > 0) chunks.push({ text: buffer.join('\n'), count })

  let memory = oldMemory
  let covered = 0
  for (const chunk of chunks) {
    try {
      const content = await complete({
        feature: 'interview',
        messages: [
          { role: 'system', content: '你是面谈记忆压缩器。只输出压缩后的记忆正文,不要 Markdown、不要解释。' },
          { role: 'user', content: [
            `已有记忆:${memory || '(无)'}`,
            '需要折叠的早期对话:',
            chunk.text,
            '把两者合并成一段不超过 800 字的记忆。保留:考生确认过的事实、表达过的偏好/顾虑/自评、未解决的话题或分歧、明确要求记住的事。不要编造,不要写计划正文。',
          ].join('\n') },
        ],
        temperature: 0.2,
        maxTokens: MEMORY_MAX_TOKENS,
      })
      const next = clipMemory(content)
      if (!next) throw new InterviewCompressError('模型没有返回有效的记忆内容')
      memory = next
      covered += chunk.count
    } catch (error) {
      if (strict) {
        if (error instanceof InterviewCompressError) throw error
        throw new InterviewCompressError(error instanceof Error ? error.message : String(error))
      }
      console.warn(`[planning] 面谈记忆压缩失败:${error instanceof Error ? error.message : String(error)}`)
      return { memory, foldedCount: covered }
    }
  }
  return { memory, foldedCount: covered }
}

/**
 * 摘要缓冲:把「旧摘要 + 窗口外消息」压成新摘要。
 * 失败不阻塞面谈:保留旧摘要、foldedCount=0,客户端下轮重试。
 */
export async function foldInterviewMemory(
  input: { memory?: string; messages: Array<{ role: 'user' | 'assistant'; content: string }>; keepRecent?: number },
  complete: InterviewComplete = chatComplete,
): Promise<{ memory: string; foldedCount: number }> {
  return foldMemory(input, complete, false)
}

function iso(d: Date): string {
  return dayStart(d).toISOString().slice(0, 10)
}

/** 旧问卷残留的泛称科目:不是真实科目名,面谈需要先澄清成具体科目(仅对考研成立) */
const GENERIC_SUBJECT_NAMES = new Set(['英语', '数学', '专业课'])

export function isGenericSubjectName(name: string): boolean {
  return GENERIC_SUBJECT_NAMES.has(name.trim())
}

/**
 * 问卷已确认科目给面谈的上下文行:具体科目锁定不问;含泛称时要求先澄清,别把泛科目锁死进计划。
 *
 * 「英语/数学/专业课」只有考研才是泛称(英语一/二、数一/二/三、自命题专业课);
 * 专升本/考公等目标的英语、数学、政治就是正式科目名。之前不分目标类型一律要求澄清,
 * 专升本考生会被反复追问「英语一还是英语二」—— 这是必须修掉的 bug。
 */
export function subjectContextLine(names: string[], targetType: string): string {
  const joined = names.join('、')
  if (targetType === '考研' && names.some(isGenericSubjectName)) {
    return `- 正式考试科目(问卷里填的是泛称,需要先澄清):${joined}。先问清「英语」是英语一还是英语二、「数学」是数几或396/不考、「专业课」具体考哪门,把 brief.examSubjects 更新为具体科目名后再继续`
  }
  return `- 正式考试科目(已确认,不要再问有哪些科):${joined}`
}

/** 已掌握章节 id 换成可读标题;没有 pack 时退回 id 本身,不让模型看到一串内部编号 */
function masteredTitles(targetType: string, subjectName: string, ids: string[]): string {
  const pack = subjectPackFor(targetType, subjectName)
  return ids.map(id => (pack ? chapterTitleOf(pack, id) : id)).join('、')
}

/**
 * 目标感知上下文:阶段原型/内容包估时/真实容量/已掌握章节/双考试日期,给面谈一个统一的估时锚点。
 *
 * 真实容量依赖已确认的作息:课表未确认时 buildGoalContext 只能算出 0,
 * 若把「每周约 0 分钟」当既成事实塞在「以下信息不用再问」的横幅下,
 * 会和「必须问到真实空闲时段」的规则自相矛盾,模型甚至会告诉考生「你没有时间」。
 * 所以未确认时不给数字,只提示先问清作息;已确认时如实给数(确实是 0 也给 0)。
 *
 * 导出供测试:profileContext 不导出,这里渲染的每一行都要能被纯测试观察到。
 */
export function goalContextLines(goalContext: GoalContext | null, targetType: string, availabilityConfirmed: boolean): string[] {
  if (!goalContext) return []
  const lines: string[] = []
  if (goalContext.archetypes.length) {
    lines.push(`- 阶段原型:${goalContext.archetypes.map(item => item.name).join(' → ')}`)
  }
  const packs = goalContext.subjectBriefs.flatMap(item => (item.pack ? [{ name: item.name, pack: item.pack }] : []))
  if (packs.length) {
    lines.push(`- 各科内容包估时:${packs.map(item => `${item.name} 约 ${Math.round(item.pack.totalEstHours)}h/${item.pack.chapterCount} 章`).join('、')}`)
  }
  lines.push(availabilityConfirmed
    ? `- 真实容量:每周约 ${goalContext.capacity.weeklyMinutes} 分钟,总 ${goalContext.capacity.totalMinutes} 分钟`
    : '- 真实容量:作息未确认,先问清空闲时段(确认前容量未知,不要按 0 容量估时,也不要告诉考生没有时间)')
  const mastered = goalContext.subjectBriefs.filter(item => item.masteredChapters.length)
  if (mastered.length) {
    lines.push(`- 已掌握章节(口径选择器已勾选,以口径为准:不要逐章追问,也不要写进 brief;排期只留回顾):${mastered.map(item => `${item.name}:${masteredTitles(targetType, item.name, item.masteredChapters)}`).join(';')}`)
  }
  const { finalDate, checkpointDate, checkpointLabel } = goalContext.exam
  lines.push(checkpointDate
    ? `- 考试日期:最终 ${finalDate};${checkpointLabel?.trim() || '阶段考试'} ${checkpointDate}`
    : `- 考试日期:最终 ${finalDate}`)
  return lines
}

/** 档案里已有的信息不能让 AI 再问一遍 —— 直接写进系统侧上下文 */
function profileContext(profile: ProfileInput | null, brief: PlanBrief | null, goalContext: GoalContext | null): string {
  if (!profile) return '考生尚未填写问卷档案(考试日期等未知,需要你在对话里问清楚)。'
  const targetType = goalContext?.targetType?.trim() || profile.targetType
  const lines = [
    '考生已填写问卷档案,以下信息不用再问:',
    `- 目标类型:${targetType}`,
    ...goalContextLines(goalContext, targetType, brief?.availabilityConfirmed === true),
    `- 固定学习时段:${profile.studyWindows.join('、')}`,
    `- 自评基础:${profile.foundation}`,
    `- 薄弱科目:${profile.weakSubjects.join('、')}`,
  ]
  // 问卷和课表已经确认过的事实写清楚,面谈就不必再逐项追问,只补「逐科的具体量」
  if (brief && brief.examSubjects.length) {
    lines.push(subjectContextLine(brief.examSubjects.map(s => s.name), targetType))
  }
  if (brief && brief.availabilityConfirmed && brief.availability.length) {
    lines.push(`- 真实空闲时段(已确认,不要再问作息):${JSON.stringify(brief.availability)}`,
      '- 注意:已确认的课表不会因为面谈而改动;考生说作息变了,让他去「备考档案」里改课表,不要在本轮输出里写 availability')
  }
  if (brief && brief.commitmentsConfirmed) {
    lines.push(`- 固定占用(已确认,空数组表示考生确认没有):${JSON.stringify(brief.fixedCommitments)}`)
  }
  if (brief && (brief.periods ?? []).length) {
    lines.push(`- 分区间作息(已记录,不要重复问):${JSON.stringify(brief.periods)}`)
  }
  return lines.join('\n')
}

/** 面谈与手动压缩共用的提示块:系统提示 + 档案上下文(含 goal context) */
export function buildInterviewPromptParts(
  profile: ProfileInput | null, brief: PlanBrief | null, goalContext: GoalContext | null,
): { systemPrompt: string; profileContext: string } {
  return {
    systemPrompt: buildInterviewSystemPrompt(goalContext),
    profileContext: profileContext(profile, brief, goalContext),
  }
}

/**
 * 手动压缩:只把最后 keepRecent(默认 4)条之前的内容折进摘要;不足窗口条数不调模型。
 * 有可折叠内容却摘要失败时抛 InterviewCompressError(严格路径),由 service 映射成 502 ——
 * 与自动折叠的「吞错继续」区分开,手动压缩失败必须让客户端保留旧记忆并提示重试。
 */
export async function compressInterviewMemory(input: {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
  memory?: string
  keepRecent?: number
  promptParts?: { systemPrompt: string; profileContext: string }
}, complete: InterviewComplete = chatComplete): Promise<{ memory: string; foldedCount: number; context?: InterviewContextStats }> {
  const keep = Math.max(1, input.keepRecent ?? 4)
  const folded = await foldMemory({ memory: input.memory, messages: input.messages, keepRecent: keep }, complete, true)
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

function transcript(messages: ChatMessage[]): string {
  if (messages.length === 0) {
    return [
      '面谈刚刚开始,考生还没有说话。',
      '请发出开场白:用一句话说明你会先了解他的情况再定计划,然后提出第 1 个问题(按「目标类型分型段」的提问重点),并给 2–4 个快捷选项。',
    ].join('\n')
  }
  return messages
    .map(m => `${m.role === 'user' ? '考生' : '规划师'}:${m.content}`)
    .join('\n')
}

export async function runPlanInterview(input: InterviewInput): Promise<InterviewResult> {
  return runPlanInterviewWith(chatComplete, input)
}

/** 面谈主流程。`complete` 可注入假补全函数:测试不调真实模型、不花钱 */
export async function runPlanInterviewWith(complete: InterviewComplete, input: InterviewInput): Promise<InterviewResult> {
  const sanitized = sanitizeMessages(input.messages)
  // 记忆开关看「memory 是不是字符串」:老客户端没有这个字段,保持「只带最近窗口」的旧行为
  const memoryEnabled = input.memory !== undefined
  let memory = clipMemory(input.memory ?? '')
  let foldedCount = 0
  if (memoryEnabled) {
    // 先折叠再面谈:窗口外的消息压进摘要;折叠失败保留旧摘要,本轮面谈照常继续
    const folded = await foldInterviewMemory({ memory, messages: sanitized }, complete)
    memory = folded.memory
    foldedCount = folded.foldedCount
  }
  // 只有最近窗口送进面谈模型;更早的部分由上面的摘要兜住,不再静默丢掉
  const recent = sanitized.slice(-INTERVIEW_MEMORY_WINDOW)
  // 轮数按整段已接受的对话统计,不只看最近窗口,否则长对话的轮数引导会被折叠吃掉
  const turns = sanitized.filter(m => m.role === 'user').length
  const forced = input.force === true
  const goalContext = input.goalContext ?? null

  // 问卷/课表已经确认的事实是「底稿」:模型每轮只补它认出来的部分,由这里负责合并,
  // 避免某一轮模型少写一个字段就把上一轮确认过的科目或空闲时间弄丢。
  const knownBrief = input.brief ?? null
  const hasKnownFacts = knownBrief !== null && (knownBrief.examSubjects.length > 0
    || (knownBrief.availabilityConfirmed && knownBrief.availability.length > 0)
    || knownBrief.commitmentsConfirmed)

  const today = dayStart(new Date())
  const examDate = input.profile?.examDate ?? null
  // 收尾不看轮数:只有用户点「直接生成」才强制收尾;偏好是收尾前的最后一道门槛。
  const wantsWrapUp = forced
  // 收尾引导按「上一轮的已知 brief」判断:事实齐了才谈偏好,偏好也齐了就要求模型收尾。
  const preference = (knownBrief?.preference ?? '').trim()
  const knownFacts = knownBrief ? assessPlanningFacts(knownBrief, today, examDate ?? today) : null
  // 提示块只构造一次:既拼进本轮 userPrompt,又原样用于上下文统计,两边口径不会漂
  const systemPrompt = buildInterviewSystemPrompt(goalContext)
  const profileBlock = profileContext(input.profile, knownBrief, goalContext)

  const userPrompt = [
    // 必须给「今天」这个锚点:模型不认识当下时间,考生说「明天/下周」它就换算不出绝对日期
    `今天:${iso(today)}`,
    ...(examDate ? [`考试日期:${iso(examDate)}(距今 ${diffDays(examDate, today)} 天)`] : []),
    '',
    profileBlock,
    // 窗口外的历史已折叠成摘要:先摘要后最近对话,模型才能延续话题、不重复问已确认的事
    ...(memory ? ['', '更早对话摘要(延续用,不要重复询问已确认的事):', memory] : []),
    '',
    '对话记录:',
    transcript(recent),
    '',
    `这已经是第 ${turns} 轮考生回答。`,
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
              : '问到分型段里的关键点与最薄弱的环节就够收尾了;其余信息按经验估进 brief 并标 estimated=true。',
  ].join('\n')

  let content: string
  try {
    content = await complete({
      feature: 'interview',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      json: true,
      temperature: 0.6,
      maxTokens: INTERVIEW_MAX_TOKENS,
    })
  } catch (error) {
    if (error instanceof LlmError) throw new AiUnavailable(error.message)
    throw new AiUnavailable((error as Error)?.message ?? '调用大模型失败')
  }

  let parsed: any
  try {
    parsed = extractJson<any>(content)
  } catch (error) {
    throw new AiUnavailable((error as Error)?.message ?? '模型返回内容无法解析为 JSON')
  }

  const reply = clipReply(parsed?.reply, MAX_REPLY_LENGTH)
  if (!reply) throw new AiUnavailable('模型没有返回有效的回复内容')

  const optionSource = Array.isArray(parsed?.options) ? parsed.options : []
  const options: string[] = []
  for (const item of optionSource) {
    const text = clip(item, MAX_OPTION_LENGTH)
    if (text && !options.includes(text)) options.push(text)
    if (options.length >= MAX_OPTIONS) break
  }

  // 问卷/课表确认过的事实是底稿:模型每轮只补它认出来的部分,合并后不会丢上一轮确认过的内容
  const modelBrief = normalizeBrief(parsed?.brief)
  const brief = knownBrief ? mergeBrief(knownBrief, modelBrief) : modelBrief
  const facts = assessPlanningFacts(brief, today, examDate ?? today)
  // done 双门槛:事实齐 + 偏好齐。轮数不再是条件,聊多久都不会被强制收尾;
  // 老客户端的 force 仍可跳过偏好门槛(新客户端不用它)。
  const modelSaysDone = parsed?.done === true
  const preferenceReady = (brief.preference ?? '').trim().length > 0
  const done = (modelSaysDone || forced) && facts.ready && (preferenceReady || forced)
  // 上下文占用统计:系统提示 + 档案 + 摘要 + 最近窗口,与真正送进模型的输入同源,只用于面板展示
  const context = buildInterviewContextStats({
    systemPrompt, profileContext: profileBlock, memory, messages: recent,
  })
  // 记忆字段只在启用记忆的新客户端上返回;旧客户端不返回 memory/foldedCount,响应只多一份展示用的 context
  const memoryFields = memoryEnabled ? { memory, foldedCount } : {}
  if (done) return { reply, options: [], done: true, brief, ...memoryFields, context }

  // 保留模型自己的话 —— 这是「像真人」的关键,绝不能用模板句把它顶掉。
  // 两种兜底都只是在模型原话后补一句,不替换它的表达:
  // 1) 模型想收尾但事实没齐 → 附「还差什么」的提示,让考生知道卡在哪;
  // 2) 事实齐但偏好为空 → 补问一次倾向并给快捷选项,下一轮写了 preference 才放行。
  let finalReply = reply
  let finalOptions = options
  if (modelSaysDone && facts.ready && !preferenceReady && !forced) {
    finalReply = appendReplyLine(reply, PREFERENCE_QUESTION)
    finalOptions = ['稳妥保底', '均衡安排', '冲一把']
  } else if (modelSaysDone && !facts.ready) {
    const hint = facts.missing.length
      ? `还差这几项:${facts.missing.join('、')}`
      : facts.deficits.length
        ? `现在的空闲时间还盖不住:${facts.deficits.map(d => `${d.subject} ${d.milestone}缺${d.missingMinutes}分钟`).join('、')}`
        : ''
    if (hint) finalReply = appendReplyLine(reply, hint)
  }
  return { reply: finalReply, options: finalOptions, done: false, brief, ...memoryFields, context }
}
