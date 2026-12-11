import { addDays, dayStart, diffDays, type ProfileInput } from './schemas'
import { chatComplete, extractJson, LlmError } from '../../shared/llm/client'
import type { AiWeekVariant, GeneratedItem, GeneratedPlan, GeneratedStage } from './generator'
import { generatePlanDocument } from './aiDocument'
import { refineStageToWeeks } from './refineStage'
import { KAOYAN_KNOWN_SUBJECT_NAMES, PLAN_STRUCTURE_EXEMPLAR } from './planExemplar'
import { briefIsEmpty, briefToPrompt, documentMatchesSubjects, netAvailableMinutes, weekParityForDate, type PlanBrief, type PlanDocument } from './document'
import { phaseOfStage, playbookPrompt } from './playbooks'
import { stageArchetypesForGoal, suggestedStageCount } from './goalStages'
import {
  buildPlanSpec,
  compilePlanSpec,
  issuesSummary,
  repairPlanSpec,
  verifyPlanSpec,
  type PlanSpec,
  type SpecVerification,
} from './planSpec'
import { critiquePlan } from './planCritic'
import type { PlanBudget } from './planBudget'
import { buildSyllabusPlan } from './knowledge/syllabus'
import { planKbEnabled } from './knowledge/flags'
import { blockChapterSets, blockWeekUnits, chunkWeeks, hasUnits } from './refineBlocks'

/**
 * AI 版计划生成器。
 *
 * 分工:大模型只产出「阶段骨架 + 每个阶段的每周作息模板」,服务端把模板展开成整段备考期的
 * 每日计划项。这样做的三个理由:
 * 1. 一份 400+ 天的计划逐日列举会超出模型输出上限,而且容易中途截断;
 * 2. 展开逻辑留在服务端,结果可复算、可校验,并经过落库前的完整性校验;
 * 3. 模型擅长的正是「这个阶段该练什么、每周怎么排」这类策略判断,而不是把日期抄 400 遍。
 *
 * 阶段日期一律以服务端算出的连续区间为准,模型的日期只用来表达「各阶段大致占比」,
 * 避免模型算错天数导致计划与考期对不上。
 *
 * 除了每日清单,这里还会再生成一份长文档(PlanDocument,对标「468 天考研全程作战计划」)。
 * 文档是加分项:它失败只降级为 null,绝不连累每日清单。
 */

export type PlanProgress = {
  /** 0–100,客户端进度条用 */
  percent: number
  /** 机器可读的阶段标识 */
  phase: 'skeleton' | 'refining' | 'compiling' | 'verifying' | 'repairing' | 'reviewing' | 'documenting' | 'done'
  message: string
}

export type AiPlanningInput = ProfileInput & {
  startDate: Date
  /** 面谈得到的考生画像;没聊过就是 null,生成器退化为只看问卷 */
  brief?: PlanBrief | null
  /** 有确认剩余任务时的总预算:生成、细化、校验都按它封顶 */
  budget?: PlanBudget | null
  /**
   * 上一轮输出未通过服务端校验的原因。service 层重试时把原因喂回来,
   * 让模型带着「哪里被拦了」重新出骨架,而不是盲掷骰子。
   */
  repairHint?: string
  /** 生成进度(骨架/细化/校验/修复/评审/文档);同步接口可以不传 */
  onProgress?: (progress: PlanProgress) => void
  /** 关掉 LLM 评审(测试/低预算部署用);默认开启 */
  critic?: boolean
}

type AiWeeklySlot = {
  weekdays: number[]
  subject: string
  title: string
  minutes: number
  weekParity?: 'odd' | 'even'
}

type AiStage = {
  name: string
  focus?: string
  startDate?: string
  endDate?: string
  /** L1 策略轮新增:本阶段主线一句话(喂细化轮与计划书) */
  strategy?: string
  /** L1 策略轮新增:本阶段可验收里程碑 */
  milestones?: string[]
  weeklySlots: AiWeeklySlot[]
}

type AiPlanJson = {
  title?: string
  stages: AiStage[]
}

/** 模型不可用或返回不合规时抛出,由 service 层转成业务错误响应 */
export class AiUnavailable extends Error {
  constructor(public reason: string) {
    super(reason)
    this.name = 'AiUnavailable'
  }
}

const MAX_STAGES = 6
const MIN_STAGES = 2
const MIN_SLOT_MINUTES = 5
const DEFAULT_MINUTES = 45
/**
 * 骨架输出的 max_tokens。显式指定而不是吃环境默认值,是为了让输出体量在不同部署下表现一致。
 * 思考型模型(deepseek-reasoner 等)光推理就要 1 万字上下,骨架 JSON 还要数千字 ——
 * 4096 的预算会让 content 一字未出就到上限(实测 finish_reason=length,reasoning_content
 * 约 1.3 万字)。32K 给足余量,仍在 deepseek-reasoner 64K 输出上限内;
 * 厂商上限更低时由 LLM 客户端的预算减半阶梯自动落档。
 * 非思考模型不受影响:max_tokens 只是上限,不会让输出变长。
 */
const SKELETON_MAX_TOKENS = 32768

const SYSTEM_PROMPT = `你是一位资深的中国备考全程规划师,只根据考生已确认的事实制定计划。
你的任务:根据考生的备考档案,输出一份分阶段、可执行的备考计划骨架。
严格只输出一个 JSON 对象,不要任何解释文字、不要 Markdown 代码块。JSON 结构:
{
  "title": "计划名称,不超过 24 字",
  "stages": [
    {
      "name": "阶段名称,如「基础唤醒期」",
      "focus": "本阶段一句话核心任务,不超过 40 字",
      "strategy": "本阶段主线:为「这个阶段成什么事」给出有判断的答案,如「计网跟学校课白捡一科,期末复习就是一轮」,不超过 60 字",
      "milestones": ["阶段结束时可验收的里程碑,如「行测五大模块理论课全部过完」,2-4 条,每条不超过 40 字,必须可验证"],
      "startDate": "YYYY-MM-DD",
      "endDate": "YYYY-MM-DD",
      "weeklySlots": [
        { "weekdays": [1,2,3,4,5], "weekParity": "odd", "subject": "已确认的正式考试科目名称", "title": "已确认范围内的具体任务", "minutes": 45 }
      ]
    }
  ]
}

硬性要求:
1. stages 2-6 个,按时间顺序排列,首尾相接、不重叠。startDate 为今天,endDate 为考前一天。
2. 各阶段的相对长度要符合该考试的一般备考规律:基础期最长,强化期次之,冲刺期最短。若考期在半年内则压缩为基础/强化/冲刺三段。
   每个阶段都要覆盖全部已确认科目(政治可在基础期少排,但不能整段消失);阶段主线要写清这一阶段各科分别推进到什么程度。
3. weeklySlots 是按科目和星期匹配的任务队列:同一科目的后续条目在后续周推进,不可每周重放已完成的标题。
   - weekdays 用 1-7 表示周一到周日;weekParity 用 odd/even 区分奇周/偶周,省略表示不限定;任务完成后不循环重播;
     奇偶按考生的校历第 1 周算(见下文的考生简报),简报里没有校历信息时按本阶段起点算;
   - 每个阶段提供足够覆盖实际空闲时段的任务,按先修顺序排列;
   - 单条任务 30-60 分钟;需要更长时间时拆成多个不同的子任务(如「真题套卷限时写作」「套卷批改与错题归档」),禁止 90 分钟以上的单条大任务;
   - 同一科目在队列里要准备 6-10 条互不相同的子任务轮换推进,标题写清"动作+对象",让每天的同科目学习内容各不相同;
   - 每天的任务条数要匹配考生课表:课表里有几个空闲窗口,当天就排几条任务(每个窗口至少 1 条),一天通常 3-6 条;不要把整个上午或晚上压成一条大任务;
   - 每日安排总时长不能超过真实空闲时段扣除固定占用后的容量;
   - title 只能涉及已确认科目的已知范围、进度和里程碑;自命题范围不明确时只能使用考生确认的里程碑原文,不得推测章节、教材或题型。
4. subject 只能取自考生已确认的正式考试科目;不得按薄弱科目或常见组合补充其他考试科目。
5. 阶段推进要有明显的难度与任务变化:基础期打基础、强化期刷题专项、冲刺期真题模考与背诵。
6. 无剩余任务或无空闲时段的日期不要凭空补任务。`

function buildUserPrompt(input: AiPlanningInput): string {
  const today = dayStart(new Date())
  const exam = dayStart(input.examDate)
  const totalDays = diffDays(exam, today)
  const weak = input.weakSubjects.filter(Boolean)
  const lines = [
    `目标类型:${input.targetType}`,
    `今天:${fmt(today)}`,
    `考试日期:${fmt(exam)}(距今 ${totalDays} 天)`,
    `基础水平:${input.foundation}`,
    `问卷学习时段(以面谈确认的真实空闲时段为准):${input.studyWindows.join('、')}`,
    `问卷薄弱科目(仅在正式科目中倾斜):${weak.join('、')}`,
  ]
  // 法考双日期:examDate 是主观题日,客观题日作为阶段边界单独提示;其他目标类型不消费 checkpoint
  const checkpoint = checkpointIsoOf(input)
  if (checkpoint) {
    lines.push(`客观题日期:${checkpoint}(计划必须在此日结束一个阶段;当天不排任务;之后只安排主观题冲刺)`)
  }
  if (input.brief && !briefIsEmpty(input.brief)) {
    lines.push('', '面谈得到的补充信息(必须体现在阶段与任务安排里):', briefToPrompt(input.brief))
  }
  if (input.repairHint) {
    lines.push('', `上一轮输出被服务端校验拦下,原因:${input.repairHint}`,
      '请务必修正该问题后重新输出完整骨架;其余部分可以沿用上一轮的合理内容。')
  }
  // 优秀计划的结构范例只对考研注入:考公/法考有自己的阶段逻辑,硬塞考研范例只有干扰
  const subjects = input.brief?.examSubjects.map(subject => subject.name) ?? []
  if (input.targetType === '考研') {
    lines.push('', PLAN_STRUCTURE_EXEMPLAR)
  }
  // 阶段原型按目标类型注入(考研/考公/法考/专升本/教资/CPA/雅思/四六级),不再只服务考研
  lines.push('', playbookPrompt(subjects, input.targetType,
    suggestedStageCount(input.targetType, totalDays, subjects),
    stageArchetypesForGoal(input.targetType, totalDays, subjects)))
  lines.push('', `请输出从 ${fmt(today)} 到 ${fmt(addDays(exam, -1))} 的备考计划骨架。`)
  return lines.join('\n')
}

function fmt(d: Date): string {
  return dayStart(d).toISOString().slice(0, 10)
}

/**
 * 法考双日期:只有法考消费 checkpoint。用户切换过目标类型时档案里可能残留旧的客观题日,
 * 其他目标类型一律忽略(清除动作留给客户端后续版本,这里不能因为脏字段拦生成)。
 * ProfileInput 里 checkpointExamDate 是 Date(schema 已归一为 UTC 零点),空串表示用户已清除;
 * 容忍传入字符串是防御旧调用方,统一折算成 YYYY-MM-DD。
 */
function checkpointIsoOf(input: AiPlanningInput): string | null {
  if (input.targetType !== '法考') return null
  const value = input.checkpointExamDate as Date | string | undefined | null
  if (value === undefined || value === null || value === '') return null
  const day = value instanceof Date ? value : new Date(`${String(value).slice(0, 10)}T00:00:00.000Z`)
  return Number.isNaN(day.getTime()) ? null : fmt(day)
}

function parseDay(value: unknown): Date | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const raw = value.trim()
  const d = new Date(raw.length === 10 ? `${raw}T00:00:00.000Z` : raw)
  return Number.isNaN(d.getTime()) ? null : dayStart(d)
}

function normalizeWeekdays(raw: unknown): number[] {
  if (!Array.isArray(raw)) return []
  const set = new Set<number>()
  for (const item of raw) {
    const n = Math.round(Number(item))
    if (Number.isFinite(n) && n >= 1 && n <= 7) set.add(n)
  }
  return [...set].sort((a, b) => a - b)
}

/** 把模型输出收成可信的中间结构;任何一条不合规的 weeklySlot 直接丢弃而不是让整份计划失败 */
function normalizeStages(parsed: AiPlanJson, weakSubjects: string[]): AiStage[] {
  if (!parsed || !Array.isArray(parsed.stages)) {
    throw new AiUnavailable('模型未返回 stages 数组')
  }
  const stages: AiStage[] = []
  for (const raw of parsed.stages.slice(0, MAX_STAGES)) {
    if (!raw || typeof raw.name !== 'string' || !raw.name.trim()) continue
    const seen = new Set<string>()
    const slots: AiWeeklySlot[] = []
    for (const slot of Array.isArray(raw.weeklySlots) ? raw.weeklySlots : []) {
      const weekdays = normalizeWeekdays((slot as AiWeeklySlot)?.weekdays)
      const subject = String((slot as AiWeeklySlot)?.subject ?? '').trim()
      const title = String((slot as AiWeeklySlot)?.title ?? '').trim()
      if (weekdays.length === 0 || !subject || !title) continue
      const minutes = Math.max(MIN_SLOT_MINUTES, Math.round(Number((slot as AiWeeklySlot)?.minutes) || DEFAULT_MINUTES))
      const parity = (slot as AiWeeklySlot)?.weekParity
      const weekParity = parity === 'odd' || parity === 'even' ? parity : undefined
      const key = `${weekdays.join(',')}|${weekParity ?? ''}|${subject}|${title}`
      if (seen.has(key)) continue
      seen.add(key)
      slots.push({ weekdays, weekParity, subject: subject.slice(0, 24), title: title.slice(0, 80), minutes })
    }
    if (slots.length === 0) continue
    stages.push({
      name: raw.name.trim().slice(0, 24),
      focus: typeof raw.focus === 'string' ? raw.focus.trim().slice(0, 80) : undefined,
      strategy: typeof raw.strategy === 'string' && raw.strategy.trim() ? raw.strategy.trim().slice(0, 60) : undefined,
      milestones: Array.isArray(raw.milestones)
        ? raw.milestones.map(m => String(m ?? '').trim()).filter(Boolean).slice(0, 4).map(m => m.slice(0, 40))
        : undefined,
      startDate: typeof raw.startDate === 'string' ? raw.startDate : undefined,
      endDate: typeof raw.endDate === 'string' ? raw.endDate : undefined,
      weeklySlots: slots,
    })
  }
  if (stages.length < MIN_STAGES) {
    throw new AiUnavailable(`模型只给出了 ${stages.length} 个可用阶段`)
  }
  // 薄弱科目在模型输出里完全没出现时不算致命,但要记一笔,展开时用于兜底
  void weakSubjects
  return stages
}

/**
 * 按模型给出的阶段长度(拿不到就用默认比例)重新切出连续区间,
 * 保证「起点是今天、终点是考前一天、阶段首尾相接」三条硬约束一定成立。
 *
 * 前置条件:stages 的个数不超过「今天到考前一天」的总天数(调用方已先截断),
 * 否则「每段至少 1 天」必然把末段推到考前一天之后,校验一定失败。
 */
function layoutStages(stages: AiStage[], today: Date, exam: Date): GeneratedStage[] {
  const totalDays = diffDays(exam, today)
  const desired = stages.map(stage => {
    const start = parseDay(stage.startDate)
    const end = parseDay(stage.endDate)
    if (start && end && diffDays(end, start) >= 0) return diffDays(end, start) + 1
    return 0
  })
  const sum = desired.reduce((a, b) => a + b, 0)
  const weights = sum > 0 ? desired.map(d => d / sum) : stages.map(() => 1 / stages.length)

  // 每段至少 1 天,四舍五入后的总和未必正好等于总天数,这里多退少补修正:
  // 多了就从后往前削(不削到 1 以下),少了就全补给最后一段。
  const counts = weights.map(w => Math.max(1, Math.round(totalDays * w)))
  let diff = totalDays - counts.reduce((a, b) => a + b, 0)
  for (let i = counts.length - 1; diff < 0 && i >= 0; i--) {
    const cut = Math.min(counts[i] - 1, -diff)
    counts[i] -= cut
    diff += cut
  }
  if (diff > 0) counts[counts.length - 1] += diff

  const out: GeneratedStage[] = []
  let cursor = today
  for (const [index, stage] of stages.entries()) {
    const endDate = addDays(cursor, counts[index] - 1)
    out.push({
      name: stage.name,
      startDate: cursor,
      endDate,
      sortOrder: index,
      strategy: stage.strategy,
      milestones: stage.milestones,
    })
    cursor = addDays(endDate, 1)
  }
  return out
}

/** ISO 星期:周一=1 至 周日=7,与模型约定的 weekdays 口径一致 */
function isoWeekday(d: Date): number {
  const js = d.getUTCDay()
  return js === 0 ? 7 : js
}

/**
 * 长周期骨架只有两段时,确定性补成三段。
 *
 * 两段结构（基础+冲刺）会让 phaseOfStage 把整个前半程都当 foundation:
 * learn 单元提前耗尽、practice 与 review 在同一个冲刺段抢周预算,
 * 表现为章节漂移、跨阶段溢出和最后一周堆任务（2026-12-11 v43 实测）。
 * 用压缩三段原型重排,保证 learn/practice/review 各有阶段落点。
 */
export function ensureStageCoverage(stages: AiStage[], targetType: string, today: Date, exam: Date, subjects: string[] = []): AiStage[] {
  const totalDays = diffDays(exam, today)
  if (stages.length >= 3 || totalDays < 90) return stages
  const archetypes = stageArchetypesForGoal(targetType, Math.min(totalDays, 119), subjects)
  let cursor = today
  const synthetic: AiStage[] = archetypes.map(archetype => {
    const days = Math.max(1, Math.round(totalDays * archetype.ratio))
    const start = cursor
    const end = addDays(cursor, days - 1)
    cursor = addDays(end, 1)
    return {
      name: archetype.name,
      strategy: archetype.strategy,
      milestones: archetype.milestones,
      startDate: fmt(start),
      endDate: fmt(end),
      weeklySlots: [],
    }
  })
  console.warn(`[planning] 骨架只给了 ${stages.length} 个阶段,长周期改用三段原型兜底`)
  return synthetic
}

/**
 * 双日期(法考):把跨越客观题日的那一段拆成两段,保证客观题日正好是一段的结束日。
 * 客观题当天不排任务由 PlanSpec 编译器保证;这里负责把主观题冲刺独立成阶段,
 * 让阶段主线、里程碑与计划书都按「客观 / 主观」两段呈现(2026-12-11 双日期裁决)。
 */
export function splitStagesAtCheckpoint(stages: GeneratedStage[], checkpoint: string): GeneratedStage[] {
  const out: GeneratedStage[] = []
  for (const stage of stages) {
    const start = stage.startDate.toISOString().slice(0, 10)
    const end = stage.endDate.toISOString().slice(0, 10)
    // 已经以客观题日收尾、或整段都在客观题日某一侧:不需要拆
    if (checkpoint < start || checkpoint > end || checkpoint === end) {
      out.push(stage)
      continue
    }
    const checkpointDay = new Date(`${checkpoint}T00:00:00.000Z`)
    out.push({ ...stage, endDate: checkpointDay })
    out.push({
      ...stage,
      name: '主观冲刺期',
      strategy: '客观题后只安排主观题案例、法条定位与模拟,不再开新内容',
      startDate: new Date(checkpointDay.getTime() + 86_400_000),
    })
  }
  // 拆分后阶段数可能变化:顺序号必须重新编号,落库闸按 sortOrder 对应阶段
  return out.map((stage, index) => ({ ...stage, sortOrder: index }))
}

/**
 * 把模型骨架里的科目名对齐到考生确认过的科目名。
 *
 * 为什么需要:模型偶尔不照抄确认名单,写出「申论范文」「行政职业能力测验」这类变体,
 * 而生成闸门会以「计划包含未确认的考试科目」为由拦下整份计划 —— 模板本身没问题,
 * 死在名字上最冤。对齐规则从严到宽:
 *   1. 归一化(去空白、全角转半角)后精确相等;
 *   2. 互相包含且唯一命中(「申论范文」⊃「申论」);
 *   3. 确认科目只有一门时无条件对齐(不存在歧义);
 *   4. 仍对不上就丢弃该条目 —— 少排一门比整份计划被拦好得多。
 */
export function alignSubjectsToConfirmed(
  stages: AiStage[],
  confirmed: string[]
): AiStage[] {
  if (confirmed.length === 0) return stages
  const canon = (value: string) => value.replace(/\s+/g, '').replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
  const exact = new Map(confirmed.map(name => [canon(name), name]))
  const aligned = stages.map(stage => ({
    ...stage,
    weeklySlots: stage.weeklySlots.flatMap(slot => {
      const key = canon(slot.subject)
      const direct = exact.get(key)
      if (direct) return [{ ...slot, subject: direct }]
      const hits = confirmed.filter(name => canon(name).includes(key) || key.includes(canon(name)))
      if (hits.length === 1) return [{ ...slot, subject: hits[0] }]
      if (confirmed.length === 1) return [{ ...slot, subject: confirmed[0] }]
      return []
    }),
  }))
  // 整段 slot 被丢空的阶段留着只会排出空阶段,直接剔除
  return aligned.filter(stage => stage.weeklySlots.length > 0)
}

/**
 * 把阶段模板铺满整个阶段:
 * - 阶段带周变体(L2 细化轮产物)时走变体展开 —— 每周用不同的任务序列,密度接近人工规划;
 * - 否则走 weeklySlots 模板循环(骨架降级路径):
 *   - 每天按当天净空闲预算逐条安排,直到用满预算或该阶段的任务队列耗尽 ——
 *     "一天只排一条、其余空闲全空着"曾让整份计划稀得没法看;
 *   - 当天没有 weekday 命中的条目时,取该阶段任一未消费条目兜底,保证每天都有安排;
 *   - 队列全部消费完则清空标记进入新一轮复习轮(备考本就多轮刷同类任务),
 *     避免 394 天的长周期计划在头一个月耗尽队列后大面积空天。
 */
export function expandStage(stage: AiStage, range: GeneratedStage, brief: Pick<PlanBrief, 'availability' | 'fixedCommitments' | 'termWeekOneStart'>): GeneratedItem[] {
  const variants = (range.weekVariants ?? []).filter(v => v.length > 0)
  if (variants.length > 0) return expandStageFromVariants(range, brief, variants)
  const items: GeneratedItem[] = []
  const stageLength = diffDays(range.endDate, range.startDate) + 1
  const subjects = [...new Set(stage.weeklySlots.map(slot => slot.subject))]
  const completed = new Map(subjects.map(subject => [subject, new Set<number>()]))
  for (let offset = 0; offset < stageLength; offset++) {
    const planDate = addDays(range.startDate, offset)
    let dayBudget = netAvailableMinutes(brief, planDate)
    if (dayBudget < MIN_SLOT_MINUTES) continue
    const dow = isoWeekday(planDate)
    // 有校历锚点就按校历算奇偶,和课表上的单双周对齐;没锚点时退回「从阶段起点算」的旧口径
    const weekParity = weekParityForDate(brief.termWeekOneStart ?? '', planDate)
      ?? (Math.floor(offset / 7) % 2 === 0 ? 'odd' : 'even')

    let sortOrder = 0
    // 单日防御上限:预算再大也最多 12 条,避免极端小分钟的 slot 把清单刷成流水账
    let guard = 0
    while (dayBudget >= MIN_SLOT_MINUTES && guard++ < 12) {
      const unconsumed = (slot: AiWeeklySlot, index: number) =>
        !completed.get(slot.subject)?.has(index)
        && (!slot.weekParity || slot.weekParity === weekParity)
      // 第一优先:weekdays 命中今天的未消费条目(模型的任务队列节奏)
      let pick = stage.weeklySlots.findIndex((slot, index) => unconsumed(slot, index) && slot.weekdays.includes(dow))
      // 第二优先:今天没有命中就取任一未消费条目(模型漏写星期几/队列节奏缺口),保证每天有安排
      if (pick < 0) pick = stage.weeklySlots.findIndex((slot, index) => unconsumed(slot, index))
      // 队列耗尽:进入新一轮复习轮,清空消费标记重放
      if (pick < 0) {
        subjects.forEach(subject => completed.get(subject)?.clear())
        pick = stage.weeklySlots.findIndex((slot, index) =>
          (!slot.weekParity || slot.weekParity === weekParity) && slot.weekdays.includes(dow))
        if (pick < 0) pick = 0
      }
      const slot = stage.weeklySlots[pick]
      const minutes = Math.min(slot.minutes, dayBudget)
      if (minutes < MIN_SLOT_MINUTES) break
      completed.get(slot.subject)?.add(pick)
      items.push({
        stageOrder: range.sortOrder,
        subject: slot.subject,
        title: slot.title,
        planDate,
        minutes,
        priority: range.sortOrder,
        sortOrder: sortOrder++,
      })
      dayBudget -= minutes
    }
  }
  return items
}

/**
 * 周变体展开(L2 细化轮产物 → 逐日计划项):
 * - 阶段内第 N 周使用变体 N % 变体数(4-8 个变体轮换,周与周之间任务递进不重复);
 * - 变体内按 weekday 匹配装入当天,日容量(netAvailableMinutes)逐条扣减,guard≤12;
 * - 变体漏排某天时从变体其它条目按周序轮转兜底,继承"每天都有安排"的承诺。
 */
function expandStageFromVariants(
  range: GeneratedStage,
  brief: Pick<PlanBrief, 'availability' | 'fixedCommitments' | 'termWeekOneStart'>,
  variants: AiWeekVariant[],
): GeneratedItem[] {
  const items: GeneratedItem[] = []
  const stageLength = diffDays(range.endDate, range.startDate) + 1
  for (let offset = 0; offset < stageLength; offset++) {
    const planDate = addDays(range.startDate, offset)
    let dayBudget = netAvailableMinutes(brief, planDate)
    if (dayBudget < MIN_SLOT_MINUTES) continue
    const dow = isoWeekday(planDate)
    const weekIdx = Math.floor(offset / 7)
    const variant = variants[weekIdx % variants.length]
    // 当天命中的条目优先;漏排时轮转兜底(起点随周序前移,避免每周兜底都补同一条)
    let pool = variant.filter(task => task.weekday === dow)
    if (pool.length === 0) {
      const start = (weekIdx * 2) % variant.length
      for (let i = 0; i < variant.length; i++) pool.push(variant[(start + i) % variant.length])
    }
    let sortOrder = 0
    let guard = 0
    for (const task of pool) {
      if (dayBudget < MIN_SLOT_MINUTES || guard++ >= 12) break
      const minutes = Math.min(task.minutes, dayBudget)
      if (minutes < MIN_SLOT_MINUTES) break
      items.push({
        stageOrder: range.sortOrder,
        subject: task.subject,
        title: task.title,
        planDate,
        minutes,
        priority: range.sortOrder,
        sortOrder: sortOrder++,
      })
      dayBudget -= minutes
    }
  }
  return items
}

/**
 * 调用大模型生成计划。模型侧的问题统一抛 AiUnavailable,
 * 由 service 层转成计划生成失败响应。
 *
 * 返回 document 可能为 null(长文档生成失败),调用方必须容忍。
 */
export async function generateAiPlan(input: AiPlanningInput): Promise<{
  title: string
  plan: GeneratedPlan
  document: PlanDocument | null
  spec: PlanSpec
  verification: SpecVerification
}> {
  const today = dayStart(new Date())
  const exam = dayStart(input.examDate)
  const brief = input.brief
  // 法考双日期:examDate 是主观题(最终)考试日,checkpoint 是客观题日;其他目标类型为 null
  const checkpoint = checkpointIsoOf(input)
  const checkpointLabel = checkpoint ? (input.checkpointExamLabel?.trim() || null) : null
  // 每日容量以课表净空闲为准,没有已确认的空闲时段就无法排计划
  if (!brief) throw new AiUnavailable('缺少已确认的空闲时段(课表/固定占用),无法排计划')
  const report = (percent: number, phase: PlanProgress['phase'], message: string) => {
    try {
      input.onProgress?.({ percent, phase, message })
    } catch {
      // 进度回调只是旁路,客户端断开也不能影响生成
    }
  }
  report(5, 'skeleton', '正在根据档案与面谈结果规划阶段骨架')

  let content: string
  try {
    content = await chatComplete({
      feature: 'plan_generate',
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserPrompt(input) },
      ],
      json: true,
      temperature: 0.5,
      maxTokens: SKELETON_MAX_TOKENS,
      // 思考型模型光推理就要一二十秒,加上 32K 预算的长输出,默认 120s 可能不够
      timeoutMs: 180_000,
    })
  } catch (error) {
    if (error instanceof LlmError) throw new AiUnavailable(error.message)
    throw new AiUnavailable((error as Error)?.message ?? '调用大模型失败')
  }

  let parsed: AiPlanJson
  try {
    parsed = extractJson<AiPlanJson>(content)
  } catch (error) {
    throw new AiUnavailable((error as Error)?.message ?? '模型返回内容无法解析为 JSON')
  }

  let stages = normalizeStages(parsed, input.weakSubjects)
  // 模型偶尔不照抄确认科目名(「申论范文」vs「申论」),先对齐再展开,
  // 避免整份计划死在「包含未确认的考试科目」这种名字问题上
  stages = alignSubjectsToConfirmed(stages, brief.examSubjects.map(subject => subject.name))
  // 备考天数不足以容纳模型的全部阶段时(考试日期很近),只保留时间上最后的几段:
  // 临考时冲刺/模考的模板比基础段的更有用,也避免「每段至少 1 天」把计划推到考后。
  const usable = stages.slice(-Math.max(1, diffDays(exam, today)))
  const ranged = layoutStages(ensureStageCoverage(usable, input.targetType, today, exam, brief.examSubjects.map(subject => subject.name)), today, exam)
  // 法考双日期:客观题日必须落在阶段边界上,跨越它的那段拆成「客观冲刺 + 主观冲刺期」
  const ranges = checkpoint ? splitStagesAtCheckpoint(ranged, checkpoint) : ranged
  const confirmedSubjects = brief.examSubjects.map(subject => subject.name)
  const title = typeof parsed.title === 'string' && parsed.title.trim()
    ? parsed.title.trim().slice(0, 32)
    : `${input.targetType}备考计划`

  // 先用「没有周变体」的草稿 spec 算出每个阶段的科目配额与周容量,
  // 再把这两个数字喂给细化轮 —— 模型知道这一周大概能排多少分钟后,才不会排出
  // 一周 40 小时这种根本执行不了的安排。
  const draftSpec = buildPlanSpec({
    title, targetType: input.targetType, startDate: today, examDate: exam,
    checkpointDate: checkpoint, checkpointLabel,
    brief, weakSubjects: input.weakSubjects.filter(Boolean), stages: ranges,
    budget: input.budget ?? null,
  })

  // 有内容包的科目先用确定性排期定「哪周学哪章」，开关关闭时为 null，链路行为不变
  const syllabus = planKbEnabled()
    ? buildSyllabusPlan({
      targetType: input.targetType,
      brief,
      weeks: draftSpec.stages.flatMap(stage => stage.weeks.map((week, index) => ({
        stageOrder: stage.sortOrder,
        weekIndex: index,
        phase: stage.phase,
        startDate: week.startDate,
        endDate: week.endDate,
        targetMinutes: week.targetMinutes,
        shares: stage.subjectMix,
      }))),
      foundation: input.foundation,
      weakSubjects: input.weakSubjects.filter(Boolean),
    })
    : null
  // 有开关不够：整份计划没有任何章节单元时仍走旧路径（避免无收益的块化调用）
  const kbActive = syllabus !== null
    && syllabus.subjects.some(subject => (subject.units?.length ?? 0) > 0)

  report(25, 'refining', `正在细化 ${ranges.length} 个阶段的每周任务(并行)`)

  /** 有 syllabus：阶段按 ≤8 周分块，每块一次调用，块内变体与周 1:1；块失败回退兜底合成 */
  const refineOneStage = async (stageIndex: number, specForWeeks: PlanSpec, hint?: string): Promise<AiWeekVariant[]> => {
    const stage = ranges[stageIndex]
    const stageSpec = specForWeeks.stages[stageIndex]
    const blocks = chunkWeeks(stageSpec.weeks)
    const settled = await Promise.allSettled(blocks.map(async block => {
      const blockUnits = blockWeekUnits(block, syllabus!, confirmedSubjects)
      const useBlock = hasUnits(blockUnits)
      const variants = await refineStageToWeeks({
        stage,
        brief,
        confirmedSubjects,
        weakSubjects: input.weakSubjects.filter(Boolean),
        targetType: input.targetType,
        weeklyTargetMinutes: Math.round(block.reduce((sum, week) => sum + week.targetMinutes, 0) / Math.max(1, block.length)),
        subjectMix: stageSpec.subjectMix,
        phase: stageSpec.phase,
        ...(useBlock ? { blockWeeks: blockUnits, chapterSets: blockChapterSets(block, syllabus!, confirmedSubjects) } : {}),
        ...(hint ? { repairHint: hint } : {}),
      })
      return { block, variants }
    }))
    const variants: AiWeekVariant[] = []
    settled.forEach((result, blockIndex) => {
      const block = blocks[blockIndex]
      if (result.status !== 'fulfilled') {
        console.warn(`[planning] 阶段「${stage.name}」第 ${blockIndex + 1} 块细化失败,回退兜底合成:`, (result.reason as Error)?.message ?? result.reason)
        variants.push(...block.map(() => [] as AiWeekVariant))
        return
      }
      const got = result.value.variants
      // 块内必须与周数 1:1，否则后续块的周映射会错位；无清单的块允许变体在块内循环
      variants.push(...block.map((_, weekIndex) => got[weekIndex % Math.max(1, got.length)] ?? []))
    })
    return variants
  }

  if (!kbActive) {
    // 旧路径：整阶段一次调用、4-8 变体循环（与开关关闭前的行为完全一致）
    const refineResults = await Promise.allSettled(ranges.map((stage, index) => {
      const stageSpec = draftSpec.stages[index]
      const weeklyTargetMinutes = Math.round(
        stageSpec.weeks.reduce((sum, week) => sum + week.targetMinutes, 0) / Math.max(1, stageSpec.weeks.length))
      return refineStageToWeeks({
        stage, brief, confirmedSubjects, weakSubjects: input.weakSubjects.filter(Boolean),
        targetType: input.targetType, weeklyTargetMinutes, subjectMix: stageSpec.subjectMix, phase: stageSpec.phase,
      })
    }))
    refineResults.forEach((result, index) => {
      if (result.status === 'fulfilled' && result.value.length > 0) {
        ranges[index].weekVariants = result.value
      } else {
        const reason = result.status === 'rejected' ? (result.reason as Error)?.message : '细化结果为空'
        console.warn(`[planning] 阶段「${ranges[index].name}」细化失败,回退知识库排课:`, reason)
      }
    })
  } else {
    const settledStages = await Promise.allSettled(ranges.map((_, index) => refineOneStage(index, draftSpec)))
    settledStages.forEach((result, index) => {
      if (result.status === 'fulfilled' && result.value.some(variant => variant.length > 0)) {
        ranges[index].weekVariants = result.value
      } else {
        const reason = result.status === 'rejected' ? (result.reason as Error)?.message : '细化结果为空'
        console.warn(`[planning] 阶段「${ranges[index].name}」细化失败,回退知识库排课:`, reason)
      }
    })
  }

  const rebuild = () => {
    const nextSpec = buildPlanSpec({
      title, targetType: input.targetType, startDate: today, examDate: exam,
      checkpointDate: checkpoint, checkpointLabel,
      brief, weakSubjects: input.weakSubjects.filter(Boolean), stages: ranges,
      budget: input.budget ?? null,
      syllabus,
    })
    const nextPlan = compilePlanSpec(nextSpec)
    return { spec: nextSpec, plan: nextPlan, verification: verifyPlanSpec(nextSpec, nextPlan) }
  }

  report(60, 'compiling', '正在把每周任务编译成逐日计划')
  let { spec, plan, verification } = rebuild()
  console.log(`[planning] 初版计划:${plan.items.length} 条计划项,校验问题 ${verification.issues.length} 个`)

  // 迭代闭环:确定性校验 → 定向修复;评审只作参考、不再触发阶段重写(2026-12-11 起)。
  // 最多两轮,避免模型/网络抖动把一次生成拖成无限循环。
  const maxRounds = 2
  for (let round = 1; round <= maxRounds; round++) {
    report(65 + round * 3, 'verifying', `第 ${round} 轮校验:容量、科目覆盖与任务递进`)
    const actionable = verification.issues.some(issue => issue.severity === 'error'
      || ['WEEK_PATTERN', 'MISSING_SUBJECT', 'SUBJECT_MIX', 'TASK_TOO_LONG', 'DUPLICATE_TITLE', 'SYLLABUS_THIN', 'CHAPTER_MISSING'].includes(issue.code))
    if (actionable) {
      report(70 + round * 3, 'repairing', '正在修复校验发现的问题(只改失败的部分)')
      const repaired = repairPlanSpec(spec, verification)
      if (repaired.actions.length > 0) {
        spec = repaired.spec
        plan = compilePlanSpec(spec)
        verification = verifyPlanSpec(spec, plan)
        console.log(`[planning] 第 ${round} 轮定向修复:${repaired.actions.slice(0, 6).join('；')}`)
      }
    }

    if (input.critic === false) break
    if (!verification.ok) {
      console.warn(`[planning] 仍有未修好的硬问题,跳过评审:${issuesSummary(verification)}`)
      continue
    }
    report(80, 'reviewing', 'AI 评审正在复核阶段逻辑与任务质量')
    const verdict = await critiquePlan({ spec, plan, verification, confirmedSubjects })
    if (!verdict) break
    console.log(`[planning] 计划评审 ${verdict.score} 分 ${verdict.approved ? '通过' : '需要修改'}:${verdict.summary}`)
    // 评审只作参考:三轮实测「按评审重写」后评分两次反降(68→58、74→72),每次重写
    // 还要白付一遍阶段细化;确定性校验已覆盖容量/覆盖/里程碑,评审意见留在日志供复盘。
    break
  }

  // 交付前再跑一次确定性修复:循环可能因评审结束或两轮用尽而退出,
  // 欠量、章节漏排、THIN_DAY 这类代码能修的问题不能跟着半成品进落库闸
  // (service 会以欠排/超排拒收,用户白等三次生成)。
  const finalRepair = repairPlanSpec(spec, verification)
  if (finalRepair.actions.length > 0) {
    spec = finalRepair.spec
    plan = compilePlanSpec(spec)
    verification = verifyPlanSpec(spec, plan)
    console.log(`[planning] 交付前定向修复:${finalRepair.actions.slice(0, 6).join('；')}`)
  }

  const scheduledItems: GeneratedItem[] = plan.items
  if (scheduledItems.length === 0) {
    throw new AiUnavailable('模型给出的模板无法展开出任何计划项')
  }
  if (verification.issues.length > 0) {
    console.warn(`[planning] 成稿仍带 ${verification.issues.length} 个校验提示:${issuesSummary(verification)}`)
  }

  // 长文档是加分项:任何异常都只降级为 null,绝不能把已经成型的每日清单一起废掉。
  // 传入 spec 后,阶段总览/各科时间线/每日作息由服务端按真实计划项派生,不再和清单打架。
  let document: PlanDocument | null = null
  report(92, 'documenting', '正在撰写全程作战计划书')
  try {
    const generatedDocument = await generatePlanDocument({
      title,
      profile: input,
      brief,
      stages: spec.stages.map(stage => ({
        name: stage.name,
        strategy: stage.strategy,
        milestones: stage.milestones,
        startDate: new Date(`${stage.startDate}T00:00:00.000Z`),
        endDate: new Date(`${stage.endDate}T00:00:00.000Z`),
        sortOrder: stage.sortOrder,
      })),
      startDate: today,
      spec,
    })
    if (generatedDocument && documentMatchesSubjects(
      generatedDocument,
      brief.examSubjects.map(subject => subject.name),
      // 只有考研启用「统考科目名」闸门:考公文档出现「政治」是正常内容,不能拦
      input.targetType === '考研' ? KAOYAN_KNOWN_SUBJECT_NAMES : [],
    )) {
      document = generatedDocument
    }
  } catch (error) {
    console.warn('[planning] 生成计划长文档失败,仅保留每日清单:', (error as Error)?.message ?? error)
  }

  report(100, 'done', '计划草稿已生成')
  return { title, plan: { stages: spec.stages.map(stage => ({
    name: stage.name, strategy: stage.strategy, milestones: stage.milestones,
    startDate: new Date(`${stage.startDate}T00:00:00.000Z`),
    endDate: new Date(`${stage.endDate}T00:00:00.000Z`), sortOrder: stage.sortOrder,
  })), items: scheduledItems }, document, spec, verification }
}
