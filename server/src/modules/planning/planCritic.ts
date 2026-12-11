import { chatComplete, extractJson, LlmError } from '../../shared/llm/client'
import type { GeneratedPlan } from './generator'
import type { PlanSpec, SpecVerification } from './planSpec'
import { diffDays } from './schemas'

/**
 * 计划评审(critic):确定性校验器只能判断「容量、覆盖、重复、日期」这类硬指标,
 * 判断不了「这个阶段的安排有没有真正的教学逻辑」。这一层用一次独立调用做代码评审式的复核:
 *
 * 输入是 spec 的结构化摘要 + 编译器实际排出的任务样本 + 校验器发现的问题;
 * 输出是分数、是否通过,以及**按阶段定位**的修改建议。生成器只拿这些建议重跑
 * 出问题的阶段,不整份重掷 —— 这是把「一次性生成」变成「可以收敛的循环」的关键一步。
 *
 * 评审失败(网络/JSON)一律返回 null:它只是质量加成,不能连累主计划。
 */

export type CriticIssue = {
  /** 1-based 阶段序号;缺省表示全局问题 */
  stage?: number
  subject?: string
  code: string
  fix: string
}

export type CriticVerdict = {
  score: number
  approved: boolean
  summary: string
  issues: CriticIssue[]
}

export type CriticInput = {
  spec: PlanSpec
  plan: GeneratedPlan
  verification: SpecVerification
  /** 考生确认过的范围,评审不得建议超出 */
  confirmedSubjects: string[]
}

// 2048 在带 reasoning_content 的网关上会被思考吃掉,评审输出被迫截断重试;
// 4096 仍不够新一代模型的思考量(实测 reasoning_content 1 万字),给到 16384 留足余量。
const CRITIC_MAX_TOKENS = 16384
const CRITIC_TIMEOUT_MS = 180_000

const SYSTEM_PROMPT = `你是一位极其挑剔的备考计划评审员,负责在计划交付给考生之前做最后一道代码评审式复核。
你只根据给定的事实评分,不猜测、不补充考生未确认的信息。

评分维度(每项都要看):
1. 阶段逻辑:阶段比例是否符合备考规律,主线是否说清了「这个阶段成什么事」;
2. 容量:每日/每周任务量是否落在真实空闲内,是否把一天压成一条大任务或排得过满;
3. 科目覆盖:确认科目是否都在推进,薄弱科目是否得到倾斜,政治/英语等是否在合适阶段投入;
4. 递进与去重:相邻周是否真正在推进(新知识点/新题型/更高难度),有没有原样重放;
5. 任务质量:标题是否「动作+对象+验收口径」,能否验收,是否在 30–60 分钟量级;
6. 里程碑可行性:阶段里程碑与逐科截止日是否被前面的安排支撑;
7. 事实边界:是否出现考生未确认的科目、教材、章节或分数承诺。

硬性:凡是校验器标为「[必须修]」的问题,approved 必须为 false。
另有三条证据规则:
1. 计划按考生确认的剩余任务总量排课(见逐科事实与逐阶段的「实际/目标分钟」),不要求填满真实空闲;判断某科「不足/缺席」只能对照该阶段的目标分钟与实际分钟,不能拿真实空闲当目标。
2. 每条 issue 都必须能用上面给出的数字或样本证实;与数字矛盾、或只是措辞/风格偏好的,不要写。
3. 确定性校验未发现问题、且逐阶段实际分钟基本达成目标时,approved 应为 true;若仍判 false,必须在 issues 里写出具体的「阶段/科目/实际 vs 目标」证据。approved 为 true 时最多留 3 条不影响交付的建议。

只输出 JSON,不要解释、不要 Markdown:
{
  "score": 0-100 的整数,
  "approved": true/false,
  "summary": "一句话总评,不超过 80 字",
  "issues": [
    { "stage": 1, "subject": "科目名(可省略)", "code": "SHORT_CODE", "fix": "具体到某一周该怎么改,不超过 120 字" }
  ]
}
issues 最多 6 条,只列真正影响执行的问题;没有问题时给空数组。stage 用 1-based 序号。`

function isoDate(value: Date): string {
  return new Date(value.getTime()).toISOString().slice(0, 10)
}

function stageStats(input: CriticInput): string[] {
  const lines: string[] = []
  const byStageSubject = new Map<string, number>()
  for (const item of input.plan.items) {
    const key = `${item.stageOrder}|${item.subject}`
    byStageSubject.set(key, (byStageSubject.get(key) ?? 0) + item.minutes)
  }
  for (const [index, stage] of input.spec.stages.entries()) {
    const days = diffDays(new Date(`${stage.endDate}T00:00:00.000Z`), new Date(`${stage.startDate}T00:00:00.000Z`)) + 1
    const stageTarget = stage.weeks.reduce((sum, week) => sum + week.targetMinutes, 0)
    const actual = input.spec.subjects
      .map(subject => {
        const minutes = byStageSubject.get(`${stage.sortOrder}|${subject.name}`) ?? 0
        const share = stage.subjectMix.find(item => item.subject === subject.name)?.share ?? 0
        return `${subject.name} ${minutes}/${Math.round(stageTarget * share)}m`
      })
      .join('、')
    lines.push(`第 ${index + 1} 阶段「${stage.name}」${stage.startDate}~${stage.endDate}(${days} 天,${stage.weeks.length} 周,${stage.phase})`)
    lines.push(`  主线:${stage.strategy}`)
    if (stage.milestones.length) lines.push(`  里程碑:${stage.milestones.join('；')}`)
    lines.push(`  实际/目标分钟:${actual}(阶段预算目标 ${stageTarget} 分钟;按确认剩余量排课,不要求填满真实空闲)`)
    const mix = stage.subjectMix.map(item => `${item.subject} ${Math.round(item.share * 100)}%`).join('、')
    lines.push(`  目标占比:${mix}`)
    const samples = [stage.weeks[0], stage.weeks[Math.floor(stage.weeks.length / 2)], stage.weeks[stage.weeks.length - 1]]
      .filter((week, position, list) => week && list.findIndex(item => item?.index === week.index) === position)
    for (const week of samples) {
      // 每个采样周按科目各取最多 2 条:只取前 6 条会让评审看不到部分科目,误判「缺席」
      const perSubject = new Map<string, string[]>()
      for (const task of week.tasks) {
        const list = perSubject.get(task.subject) ?? []
        if (list.length >= 2) continue
        list.push(`周${task.weekday} ${task.title}(${task.minutes}m)`)
        perSubject.set(task.subject, list)
      }
      const tasks = [...perSubject.entries()].map(([subject, list]) => `${subject}: ${list.join(' / ')}`).join('；')
      lines.push(`  第 ${week.index + 1} 周样本:${tasks || '(空)'}`)
    }
  }
  return lines
}

function buildPrompt(input: CriticInput): string {
  const { spec, verification } = input
  const totalDays = diffDays(new Date(`${spec.examDate}T00:00:00.000Z`), new Date(`${spec.startDate}T00:00:00.000Z`))
  const lines = [
    `计划:${spec.title}`,
    `目标类型:${spec.targetType};备考 ${totalDays} 天(${spec.startDate} ~ ${spec.examDate})`,
    `确认科目:${input.confirmedSubjects.join('、')}`,
    `逐科事实:${JSON.stringify(spec.subjects.map(subject => ({
      name: subject.name, weak: subject.weak, remainingMinutes: subject.remainingMinutes,
      milestone: subject.milestone, milestoneDate: subject.milestoneDate, estimated: subject.estimated,
    })))}`,
    '',
    '阶段与样本:',
    ...stageStats(input),
    '',
    verification.issues.length
      ? `确定性校验发现的问题:\n${verification.issues.slice(0, 12).map(issue => `${issue.severity === 'error' ? '[必须修]' : '[建议]'} ${issue.message} -> ${issue.hint}`).join('\n')}`
      : '确定性校验未发现问题。',
    '',
    '请按评审维度给出结论。',
  ]
  return lines.join('\n')
}

function normalizeVerdict(raw: any): CriticVerdict | null {
  if (!raw || typeof raw !== 'object') return null
  const score = Math.max(0, Math.min(100, Math.round(Number(raw.score))))
  if (!Number.isFinite(score)) return null
  const issues: CriticIssue[] = []
  for (const item of Array.isArray(raw.issues) ? raw.issues : []) {
    const fix = String(item?.fix ?? '').replace(/\s+/g, ' ').trim().slice(0, 160)
    if (!fix) continue
    const stage = Number(item?.stage)
    issues.push({
      ...(Number.isInteger(stage) && stage > 0 ? { stage } : {}),
      ...(item?.subject ? { subject: String(item.subject).trim().slice(0, 24) } : {}),
      code: String(item?.code ?? 'CRITIC').replace(/\s+/g, '_').slice(0, 24),
      fix,
    })
    if (issues.length >= 6) break
  }
  return {
    score,
    // 交付判定以模型给出的 approved 为准:issues 只用于「不通过时」定位返修阶段,
    // 把「approved=true 但列了建议」一律判不通过会让计划永远在评审里打转
    approved: raw.approved === true,
    summary: String(raw.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
    issues,
  }
}

export async function critiquePlan(input: CriticInput): Promise<CriticVerdict | null> {
  try {
    const content = await chatComplete({
      feature: 'plan_critic',
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildPrompt(input) },
      ],
      json: true,
      temperature: 0.2,
      maxTokens: CRITIC_MAX_TOKENS,
      timeoutMs: CRITIC_TIMEOUT_MS,
    })
    return normalizeVerdict(extractJson<any>(content))
  } catch (error) {
    const reason = error instanceof LlmError ? error.message : (error as Error)?.message
    console.warn('[planning] 计划评审失败,跳过:', reason ?? '未知错误')
    return null
  }
}

export { isoDate }
