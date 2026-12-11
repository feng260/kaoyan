import { chatComplete, extractJson } from '../../shared/llm/client'
import { dayStart, diffDays } from './schemas'
import type { AiWeekTask, AiWeekVariant, GeneratedStage } from './generator'
import type { PlanBrief } from './document'
import { topicsForSubject, type PlaybookPhase } from './playbooks'

/**
 * L2 阶段细化轮:把一个阶段的每周安排交给模型细化为具体的周变体任务序列。
 *
 * 为什么单独一层:骨架轮一次要管数百天,模型只能给"每科每天一条模板句";
 * 而一个阶段一次调用只需要产出 4-8 个周变体(每变体 = 一周的具体任务序列),
 * 输出预算集中、标题可以具体到"动作+对象+验收口径"——这是追平人工规划密度的关键。
 *
 * 失败语义:任何异常都向上抛,由 generateAiPlan 的 Promise.allSettled 捕获——
 * 单个阶段细化失败只让该阶段回退 weeklySlots 模板展开,绝不阻塞整份计划。
 */

export type RefineWeekUnit = {
  subject: string
  chapterIds: string[]
  chapterTitles: string[]
  title: string
  kind: 'learn' | 'practice' | 'review'
  mastered: boolean
  minutes: number
}

export type RefineBlockWeek = {
  startDate: string
  endDate: string
  targetMinutes: number
  units: RefineWeekUnit[]
}

export type WeekChapterInfo = { title: string; kind: 'learn' | 'practice' | 'review'; mastered: boolean }
export type WeekChapterSets = Array<Map<string, Map<string, WeekChapterInfo>>>

export type StageRefineInput = {
  stage: GeneratedStage
  brief: PlanBrief
  confirmedSubjects: string[]
  weakSubjects: string[]
  targetType: string
  /** 本阶段每周可投入分钟数(按真实容量算),用于约束变体的总量 */
  weeklyTargetMinutes?: number
  /** 各科时间占比,与 PlanSpec 的 subjectMix 同源 */
  subjectMix?: Array<{ subject: string; share: number }>
  /** 阶段所处环节:把该科的知识点序列注入,避免每周原地打转 */
  phase?: PlaybookPhase
  /** 块模式：本块逐周的章节清单；给出时每个变体与一周 1:1，任务是清单驱动的 */
  blockWeeks?: RefineBlockWeek[]
  /** 块模式：逐周、逐科的章节允许集（由 refineBlocks.blockChapterSets 生成） */
  chapterSets?: WeekChapterSets
  /** 上一轮这一阶段被校验拦下的具体原因 */
  repairHint?: string
}

/**
 * 细化输出的 max_tokens:块模式一次最多 8 周 × 每周 20 条上下的任务 JSON,
 * 8-9 周的块实测会被截断(2026-12-11 知识库评测:两次截断都发生在这一档)。
 * 与骨架轮同口径给到 32K:思考型模型(deepseek-flash 实测带 reasoning_content)
 * 会先吃掉一大截预算,基础预算偏小等于白付一次截断调用。
 * 厂商上限更低时由 LLM 客户端的预算阶梯自动落档。
 */
const REFINE_MAX_TOKENS = 32000
// 带思考的新一代模型（deepseek-v4.1-flash 等）单块 8 周 + 32K 预算常超过 2 分钟：
// 2026-12-11 复测 4 个块在 120s 被掐断并回退兜底合成，标题具体度与章节覆盖直接受损。
const REFINE_TIMEOUT_MS = 300_000

const MAX_VARIANTS = 8
const MIN_TASK_MINUTES = 15
const MAX_TASK_MINUTES = 120
const DEFAULT_TASK_MINUTES = 45
const MAX_TITLE_LENGTH = 64

const SYSTEM_PROMPT = `你是一位资深的备考任务细化师。给定一个备考阶段、阶段主线与考生的真实课表,把该阶段的每周安排细化为具体的任务序列。
严格只输出一个 JSON 对象,不要任何解释文字、不要 Markdown 代码块。JSON 结构:
{ "weeks": [
    [ { "weekday": 1, "subject": "已确认科目名", "title": "具体任务", "minutes": 45, "chapter": "清单里的章节id(仅清单模式)" } ],
    ...
] }

硬性要求:
1. 两种模式:
   - 给了「逐周章节清单」时: weeks 数量必须等于清单周数, 第 k 个变体就是第 k 周;
     每条任务必须写 "chapter", 且只能取自该周该科的清单 id; 清单里每个章节至少被一条任务覆盖;
     已掌握的章节写成回顾/自测(如「快速回顾 + 自测 10 题」), 不得写成系统学习; 没有清单的周不写 chapter;
   - 没给清单时: weeks 给 4-8 个「周变体」, 相邻变体必须体现递进(入门→加深→换题型→综合), 禁止原样重复。
2. weekday 用 1-7 表示周一到周日;每天的任务条数匹配考生课表:有几个空闲窗口就排几条(每个窗口至少 1 条),一天通常 3-6 条;没排课的星期允许为空。
3. 单条任务 30-60 分钟,minutes 取 5 的倍数。
4. 同一科目准备 6-10 条互不相同的子任务轮换:标题 = "动作 + 对象 + 验收口径"(如「资料分析限时训练:20 题对 15 题」「申论归纳概括:审题与要点定位方法笔记」),禁止"认真复习""夯实基础"这类不可验收的空话。
5. subject 只能取考生已确认的科目,一字不差。
6. title 不超过 30 字;数量承诺要克制(如"20 题"可以,"做完 5000 题"不行),不得编造教材、页码。
7. 阶段主线与里程碑要体现在变体的递进里:靠前的变体服务主线起步,靠后的变体覆盖里程碑达成。`

function iso(d: Date): string {
  return dayStart(d).toISOString().slice(0, 10)
}

const WEEKDAY_NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

/** 课表按星期逐行列出:空闲窗口与固定占用同屏,模型才能做到"每个窗口一条任务" */
export function buildUserPrompt(input: StageRefineInput): string {
  const { stage, brief, confirmedSubjects, weakSubjects, targetType } = input
  const totalDays = diffDays(stage.endDate, stage.startDate) + 1
  const weeks = Math.max(1, Math.ceil(totalDays / 7))
  // 块模式下区间描述的是「本块」而不是整个阶段:说成整阶段会诱导模型展开变体、与逐周 1:1 打架
  const blockWeeks = input.blockWeeks?.length ? input.blockWeeks : null
  const lines = [
    `目标类型:${targetType}`,
    `阶段:${stage.name}`,
  ]
  if (blockWeeks) {
    const blockStart = new Date(`${blockWeeks[0].startDate}T00:00:00.000Z`)
    const blockEnd = new Date(`${blockWeeks[blockWeeks.length - 1].endDate}T00:00:00.000Z`)
    const blockDays = diffDays(blockEnd, blockStart) + 1
    const blockSpan = Math.max(1, Math.ceil(blockDays / 7))
    lines.push(`区间:${blockWeeks[0].startDate} ~ ${blockWeeks[blockWeeks.length - 1].endDate},共 ${blockDays} 天 ≈ ${blockSpan} 周(本次只细化这几周,不要展开到整个阶段)`)
  } else {
    lines.push(`区间:${iso(stage.startDate)} ~ ${iso(stage.endDate)},共 ${totalDays} 天 ≈ ${weeks} 周(展开时按周循环使用你给出的变体)`)
  }
  if (stage.strategy) lines.push(`阶段主线(变体递进必须围绕它):${stage.strategy}`)
  // 块模式不提里程碑:本块只覆盖阶段的一小段,"靠后的变体覆盖里程碑"会让模型在本块里硬塞远期内容
  if (!blockWeeks && stage.milestones?.length) lines.push(`阶段里程碑(靠后的变体要覆盖达成):${stage.milestones.join('；')}`)
  lines.push(
    `确认科目(subject 只能用这些,一字不差):${confirmedSubjects.join('、')}`,
    weakSubjects.length ? `薄弱科目(倾斜排课):${weakSubjects.join('、')}` : '',
    '考生课表(任务条数要与每天的空闲窗口匹配):',
  )
  for (let weekday = 1; weekday <= 7; weekday++) {
    const windows = brief.availability
      .filter(day => day.weekday === weekday)
      .flatMap(day => day.windows.map(window => `${window.start}-${window.end}`))
    const commitments = brief.fixedCommitments
      .filter(event => event.weekday === weekday)
      .map(event => `${event.start}-${event.end}${event.label ? ` ${event.label}` : ''}`)
    if (windows.length === 0 && commitments.length === 0) {
      lines.push(`  ${WEEKDAY_NAMES[weekday - 1]}:无安排(这天没确认过空闲)`)
      continue
    }
    lines.push(`  ${WEEKDAY_NAMES[weekday - 1]}:空闲 ${windows.length ? windows.join('、') : '无'};固定占用 ${commitments.length ? commitments.join('、') : '无'}`)
  }
  // 分区间作息:寒暑假/开学后容量不同,同一套周变体不能铺满整段
  if ((brief.periods ?? []).length) {
    lines.push('分日期区间的作息(区间内优先):')
    for (const period of brief.periods ?? []) {
      lines.push(`  ${period.start} ~ ${period.end} [${period.kind}]${period.note ? ` ${period.note}` : ''}:空闲 ${JSON.stringify(period.availability)}`)
    }
  }
  if (input.weeklyTargetMinutes) {
    lines.push(`本阶段每周实际可投入约 ${input.weeklyTargetMinutes} 分钟:每个周变体的任务总时长应接近这个值(允许 ±15%),不要为了填满空闲而加量。`)
  }
  if (input.subjectMix?.length) {
    const mix = input.subjectMix.map(item => `${item.subject} ${Math.round(item.share * 100)}%`).join('、')
    lines.push(`本阶段各科时间占比参考:${mix};周变体里各科的 minutes 合计应大致符合这个比例。`)
  }
  if (input.blockWeeks?.length) {
    lines.push('', `逐周章节清单(共 ${input.blockWeeks.length} 周, 输出 ${input.blockWeeks.length} 个周变体, 第 k 个变体对应第 k 周):`)
    input.blockWeeks.forEach((week, index) => {
      const label = `  第 ${index + 1} 周 ${week.startDate}~${week.endDate}(目标约 ${week.targetMinutes} 分钟)`
      if (week.units.length === 0) {
        lines.push(`${label}: 无章节清单, 按阶段主线与考生课程表安排`)
        return
      }
      lines.push(label)
      for (const unit of week.units) {
        const chapterLabel = unit.chapterIds.join('|')
        const titleLabel = unit.chapterTitles.join(' + ')
        const kindLabel = unit.kind === 'learn' ? '学' : unit.kind === 'practice' ? '练' : '复习'
        const masteredLabel = unit.mastered ? '，已掌握，只排回顾' : ''
        lines.push(`    - [${chapterLabel}] ${titleLabel}（${kindLabel}${masteredLabel}，约 ${unit.minutes} 分钟）`)
      }
    })
    lines.push('有章节清单的科目：任务标题必须引用本周清单里的章节，禁止写清单外的内容，且每条任务必须写 "chapter": 本周清单里的章节 id；没有清单的科目按阶段主线与考生课表安排，不写 chapter。')
  }
  if (input.phase) {
    const withUnits = new Set((input.blockWeeks ?? []).flatMap(week => week.units.map(unit => unit.subject)))
    for (const subject of confirmedSubjects) {
      if (withUnits.has(subject)) continue
      const topics = topicsForSubject(subject, input.phase)
      if (topics.length) lines.push(`- ${subject} 本阶段知识点推进顺序:${topics.join(' → ')}`)
    }
    if ((input.blockWeeks ?? []).every(week => week.units.length === 0)) {
      lines.push('周变体要严格按上面的知识点顺序向前推进:第 1 个变体从靠前的知识点开始,最后一个变体覆盖靠后的知识点与阶段里程碑。')
    }
  }
  if (input.repairHint) {
    lines.push('', '上一轮这个阶段的安排被服务端校验拦下,原因:', input.repairHint,
      '请针对列出的问题重写这个阶段的周变体;其它没被点名的部分可以沿用。')
  }
  const requestedVariants = (input.blockWeeks?.length ?? 0) > 0
    ? input.blockWeeks!.length
    : Math.min(MAX_VARIANTS, Math.max(4, weeks))
  lines.push('', `请为这个阶段输出 ${requestedVariants} 个周变体。`)
  return lines.join('\n')
}

/**
 * 块模式兜底:模型漏写 chapter(或写了本周清单外的 id)时,按确定性规则把任务认领到本章节清单。
 * 顺序:标题点名的章节 → 本周尚未被覆盖的章节 → 引用次数最少的章节。
 * 这样「任务有没有章节归属」不再取决于模型是否听话,章节漂移只可能来自没有清单的周。
 */
function assignWeekChapters(
  tasks: AiWeekTask[],
  perSubject: Map<string, Map<string, WeekChapterInfo>> | undefined,
): void {
  if (!perSubject || perSubject.size === 0) return
  for (const [subject, chapterMap] of perSubject) {
    if (chapterMap.size === 0) continue
    const subjectTasks = tasks.filter(task => task.subject === subject)
    if (subjectTasks.length === 0) continue
    const counts = new Map<string, number>()
    for (const task of subjectTasks) {
      if (task.chapterId && chapterMap.has(task.chapterId)) {
        counts.set(task.chapterId, (counts.get(task.chapterId) ?? 0) + 1)
      }
    }
    const uncovered = [...chapterMap.keys()].filter(id => !counts.has(id))
    for (const task of subjectTasks) {
      if (task.chapterId && chapterMap.has(task.chapterId)) continue
      const titleMatched = uncovered.find(id => task.title.includes(chapterMap.get(id)!.title))
      let pick = titleMatched
      if (pick) uncovered.splice(uncovered.indexOf(pick), 1)
      else pick = uncovered.shift()
      if (!pick) {
        pick = [...chapterMap.entries()].find(([, info]) => task.title.includes(info.title))?.[0]
          ?? [...chapterMap.keys()].reduce((best, id) => (counts.get(id) ?? 0) < (counts.get(best) ?? 0) ? id : best)
      }
      const info = chapterMap.get(pick)
      if (!info) continue
      task.chapterId = pick
      task.chapterTitle = info.title
      task.chapterKind = info.kind
      task.mastered = info.mastered
      counts.set(pick, (counts.get(pick) ?? 0) + 1)
    }
  }
}

/** 模型输出 → 可信的周变体:非法星期/未确认科目/空标题逐条丢弃,minutes 收进 [15,120],标题截 64 */
export function normalizeWeekVariants(
  raw: unknown,
  confirmedSubjects: string[],
  chapterSets?: WeekChapterSets,
): AiWeekVariant[] {
  const allowed = new Set(confirmedSubjects)
  const weeks = Array.isArray((raw as { weeks?: unknown })?.weeks) ? (raw as { weeks: unknown[] }).weeks : []
  const variants: AiWeekVariant[] = []
  for (const [weekIndex, week] of weeks.slice(0, MAX_VARIANTS).entries()) {
    if (!Array.isArray(week)) continue
    const tasks: AiWeekVariant = []
    const seen = new Set<string>()
    const perDay = new Map<number, number>()
    for (const task of week) {
      const weekday = Math.round(Number(task?.weekday))
      const subject = String(task?.subject ?? '').trim()
      const title = String(task?.title ?? '').trim()
      if (!(weekday >= 1 && weekday <= 7) || !allowed.has(subject) || !title) continue
      const key = `${weekday}|${subject}|${title}`
      if (seen.has(key)) continue
      // 单日最多 6 条:再多就会把清单刷成流水账,也超出任何真实空闲窗口
      if ((perDay.get(weekday) ?? 0) >= 6) continue
      seen.add(key)
      perDay.set(weekday, (perDay.get(weekday) ?? 0) + 1)
      const minutesRaw = Math.round(Number(task?.minutes))
      const minutes = Number.isFinite(minutesRaw) && minutesRaw > 0
        ? Math.max(MIN_TASK_MINUTES, Math.min(MAX_TASK_MINUTES, minutesRaw))
        : DEFAULT_TASK_MINUTES
      const rawChapter = typeof task?.chapter === 'string' ? task.chapter.trim() : ''
      const chapterMap = chapterSets?.[weekIndex]?.get(subject)
      let chapterFields: Pick<AiWeekTask, 'chapterId' | 'chapterTitle' | 'chapterKind' | 'mastered' | 'rawChapter'> = {}
      if (chapterMap && rawChapter) {
        const info = chapterMap.get(rawChapter)
        chapterFields = info
          ? { chapterId: rawChapter, chapterTitle: info.title, chapterKind: info.kind, mastered: info.mastered }
          : { rawChapter }
      }
      tasks.push({ weekday, subject, title: title.slice(0, MAX_TITLE_LENGTH), minutes, ...chapterFields })
    }
    // 有章节清单的周:漏标的任务在这里补上章节,不让漂移漏进编译产物
    assignWeekChapters(tasks, chapterSets?.[weekIndex])
    if (tasks.length > 0 || chapterSets) variants.push(tasks)
  }
  return variants
}

export async function refineStageToWeeks(input: StageRefineInput): Promise<AiWeekVariant[]> {
  const content = await chatComplete({
    feature: 'plan_refine',
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: buildUserPrompt(input) },
    ],
    json: true,
    temperature: 0.6,
    maxTokens: REFINE_MAX_TOKENS,
    timeoutMs: REFINE_TIMEOUT_MS,
  })

  let parsed: unknown
  try {
    parsed = extractJson(content)
  } catch (error) {
    throw new Error(`细化输出无法解析为 JSON:${(error as Error)?.message ?? error}`)
  }
  const variants = normalizeWeekVariants(parsed, input.confirmedSubjects, input.chapterSets)
  if (variants.length === 0) {
    throw new Error('细化输出清洗后没有任何可用周变体')
  }
  return variants
}
