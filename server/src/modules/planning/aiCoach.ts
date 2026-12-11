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
 * 轮次上限在服务端兜底,避免用户一直聊而导致永远生成不出计划。
 */

/** 至少问够几轮才允许收尾:低于这个数模型就说「够了」,基本是敷衍 */
export const MIN_INTERVIEW_TURNS = 3
/** 轮次上限:到了这里强制收尾,把已有信息整理成简报 */
export const MAX_INTERVIEW_TURNS = 8
/**
 * 回复字数硬上限。客户端靠它把「一句接话」和「本轮唯一的问题」分开高亮,
 * 所以这里卡得很死:AI 说得越长,考生越抓不住重点。
 */
const MAX_REPLY_LENGTH = 180
const MAX_OPTIONS = 4
const MAX_OPTION_LENGTH = 14
const MAX_INPUT_MESSAGES = 24
const MAX_MESSAGE_LENGTH = 1000
/**
 * 面谈每轮都要求模型把「累积的完整 brief」重写一遍,科目、真实空闲、固定占用会越聊越长。
 * 1600 在前几轮够用,但聊到后面几轮会把 JSON 截断 —— 这时接口仍返回 200,只是内容被砍掉,
 * 于是解析失败 → 502「AI 面谈失败」,而且重试发的是同一份历史必然复现,用户就会觉得「点重试没用」。
 * 这里按文档生成器(DOC_MAX_TOKENS)同样的口径给足;厂商上限更低时由 LLM 客户端的降级重试收紧。
 */
const INTERVIEW_MAX_TOKENS = 4096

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
}

export type InterviewResult = {
  reply: string
  /** 快捷回答选项:一键点选,降低用户输入成本 */
  options: string[]
  /** 信息已足够,可以生成计划了;客户端据此显示「生成完整计划」按钮 */
  done: boolean
  /** done 为 true 时的考生画像简报 */
  brief: PlanBrief | null
  /** 档案未就绪:客户端据此切回「填写备考档案」阶段,给用户一个可点击的出口(F4) */
  needProfile?: boolean
}

const SYSTEM_PROMPT = `你是一位资深中国备考规划师,正在和考生做一对一的「备考面谈」,目标是把一份模板计划变成真正贴合他的全程作战计划。

对话规则:
1. 每轮只问 1 个最关键的问题,绝不要一次抛出多个问题,更不要输出问题清单。
2. reply 必须极简,用换行分成最多两段:
   第一段:针对考生上一句的一句接话(认可、确认或一句专业判断),不超过 30 字,可以省略;
   第二段:本轮唯一的问题,不超过 60 字,只问一件事。
   整段 reply 不超过 100 字;禁止序号、项目符号、Markdown 和括号清单;不要复述档案里或上一轮已经确认过的信息。
3. options 必须能直接回答「第二段刚提出的那个问题」:2–4 个,每个不超过 14 字,彼此互斥并覆盖最常见的答案。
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

严格只输出一个 JSON 对象,不要任何解释文字、不要 Markdown 代码块:
{
  "reply": "第一段接话(可省略)\\n第二段本轮唯一的问题",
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

/** 只保留 user/assistant,并裁掉超长与过量的历史(防 prompt 被灌爆) */
function sanitizeMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return []
  const out: ChatMessage[] = []
  for (const item of raw.slice(-MAX_INPUT_MESSAGES)) {
    const role = (item as ChatMessage)?.role
    const content = String((item as ChatMessage)?.content ?? '').trim()
    if (role !== 'user' && role !== 'assistant') continue
    if (!content) continue
    out.push({ role, content: content.slice(0, MAX_MESSAGE_LENGTH) })
  }
  return out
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
  const messages = sanitizeMessages(input.messages)
  const turns = messages.filter(m => m.role === 'user').length
  const forced = input.force === true
  const wantsWrapUp = forced || turns >= MAX_INTERVIEW_TURNS
  const goalContext = input.goalContext ?? null

  // 问卷/课表已经确认的事实是「底稿」:模型每轮只补它认出来的部分,由这里负责合并,
  // 避免某一轮模型少写一个字段就把上一轮确认过的科目或空闲时间弄丢。
  const knownBrief = input.brief ?? null
  const hasKnownFacts = knownBrief !== null && (knownBrief.examSubjects.length > 0
    || (knownBrief.availabilityConfirmed && knownBrief.availability.length > 0)
    || knownBrief.commitmentsConfirmed)

  const today = dayStart(new Date())
  const examDate = input.profile?.examDate ?? null
  const userPrompt = [
    // 必须给「今天」这个锚点:模型不认识当下时间,考生说「明天/下周」它就换算不出绝对日期
    `今天:${iso(today)}`,
    ...(examDate ? [`考试日期:${iso(examDate)}(距今 ${diffDays(examDate, today)} 天)`] : []),
    '',
    profileContext(input.profile, knownBrief, goalContext),
    '',
    '对话记录:',
    transcript(messages),
    '',
    `这已经是第 ${turns} 轮考生回答。`,
    wantsWrapUp
      ? '请把已确认的事实汇总进 brief,没问到的逐科细节按经验估一版并把 estimated 标 true,done 直接给 true,不要再提问。'
      : turns < MIN_INTERVIEW_TURNS
        ? `请继续追问,至少聊满 ${MIN_INTERVIEW_TURNS} 轮再考虑收尾,并把已确认的事实持续写进 brief。`
        : hasKnownFacts
          ? '科目、空闲时段和固定占用已在问卷里确认过,不要再问这些;最多再问 1 个最关键的逐科问题,其余按经验估进 brief 并标 estimated=true,然后即可收尾。'
          : '问到分型段里的关键点与最薄弱的环节就够收尾了;其余信息按经验估进 brief 并标 estimated=true,不要为了凑齐逐科细节反复追问。',
  ].join('\n')

  let content: string
  try {
    content = await chatComplete({
      feature: 'interview',
      messages: [
        { role: 'system', content: buildInterviewSystemPrompt(goalContext) },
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
  const facts = assessPlanningFacts(brief, dayStart(new Date()), input.profile?.examDate ?? dayStart(new Date()))
  const modelSaysDone = parsed?.done === true || wantsWrapUp
  const done = modelSaysDone && facts.ready && (turns >= MIN_INTERVIEW_TURNS || forced)
  if (done) return { reply, options: [], done: true, brief }

  // 保留模型自己的话 —— 这是「像真人」的关键,绝不能用模板句把它顶掉。
  // 只有当模型自认为可以收尾、但必要事实其实还没齐时,才在末尾附一句「还差什么」的提示,
  // 让考生知道卡在哪,同时模型的自然表达仍然完整保留。
  let finalReply = reply
  if (modelSaysDone && !facts.ready) {
    const hint = facts.missing.length
      ? `还差这几项:${facts.missing.join('、')}`
      : facts.deficits.length
        ? `现在的空闲时间还盖不住:${facts.deficits.map(d => `${d.subject} ${d.milestone}缺${d.missingMinutes}分钟`).join('、')}`
        : ''
    if (hint) finalReply = clipReply(`${reply}\n${hint}`, MAX_REPLY_LENGTH)
  }
  return { reply: finalReply, options, done: false, brief }
}
