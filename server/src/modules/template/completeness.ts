import { netAvailableMinutes, normalizeBrief } from '../planning/document'
import { dayStart, diffDays, shiftDateIso } from './dateUtils'
import { isKaoYan408, resolveStyle, type GoalStyle } from './goalStyles'
import type { CompletenessItem, CompletenessReport, TemplateInput } from './types'

const STUDY_WINDOW_PRESETS: Record<string, Array<{ start: string; end: string }>> = {
  早晨: [{ start: '06:30', end: '07:40' }],
  上午: [{ start: '08:30', end: '11:30' }],
  下午: [{ start: '14:00', end: '17:00' }],
  晚上: [{ start: '19:00', end: '22:00' }],
  深夜: [{ start: '22:00', end: '23:30' }],
}

function mergeWindows(windows: Array<{ start: string; end: string }>): Array<{ start: string; end: string }> {
  const sorted = windows
    .filter(w => w.start < w.end)
    .map(w => ({ ...w }))
    .sort((a, b) => a.start.localeCompare(b.start))
  const out: Array<{ start: string; end: string }> = []
  for (const w of sorted) {
    const prev = out[out.length - 1]
    if (prev && w.start <= prev.end) {
      if (w.end > prev.end) prev.end = w.end
    } else {
      out.push(w)
    }
  }
  return out
}

/**
 * 把输入里的可用时段归一成「按星期 1-7 的窗口」。
 * 用户只勾了「晚上/上午」这类标签（studyWindows）时，展开成一周 7 天对应的默认窗口；
 * 已经填了按星期的 availability 时以 availability 为准。
 */
export function effectiveAvailability(input: TemplateInput): TemplateInput['availability'] {
  const hasWindows = input.availability.some(d => d.windows.some(w => w.start < w.end))
  if (hasWindows) {
    const byDay = new Map<number, Array<{ start: string; end: string }>>()
    for (const day of input.availability) {
      byDay.set(day.weekday, [...(byDay.get(day.weekday) ?? []), ...day.windows.filter(w => w.start < w.end)])
    }
    return Array.from(byDay.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([weekday, windows]) => ({ weekday, windows: mergeWindows(windows) }))
  }
  if (input.studyWindows.length === 0) return []
  const windows = input.studyWindows.flatMap(tag => STUDY_WINDOW_PRESETS[tag] ?? [])
  if (windows.length === 0) return []
  const merged = mergeWindows(windows)
  return [1, 2, 3, 4, 5, 6, 7].map(weekday => ({ weekday, windows: merged.map(w => ({ ...w })) }))
}

/** 如果用户设了期望每天分钟数（dailyMinutes），按窗口先后顺序裁剪超出的分钟数 */
export function applyDailyCap(
  availability: TemplateInput['availability'],
  dailyMinutes?: number,
): TemplateInput['availability'] {
  if (!dailyMinutes || dailyMinutes < 30) return availability
  const capMinutes = dailyMinutes
  return availability.map(day => {
    let left = capMinutes
    const out: Array<{ start: string; end: string }> = []
    const sorted = [...day.windows].sort((a, b) => a.start.localeCompare(b.start))
    for (const w of sorted) {
      if (left < 30) break
      const dur = toMin(w.end) - toMin(w.start)
      const take = Math.min(dur, left)
      out.push({ start: w.start, end: fromMin(toMin(w.start) + take) })
      left -= take
    }
    return { weekday: day.weekday, windows: out }
  })
}

export function toMin(hhmm: string): number {
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))
}

export function fromMin(mins: number): string {
  const m = Math.max(0, Math.min(1439, Math.round(mins)))
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

export function cleanSubjects(input: Pick<TemplateInput, 'subjects'>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of input.subjects) {
    const name = raw.trim().slice(0, 16)
    if (!name || seen.has(name)) continue
    seen.add(name)
    out.push(name)
    if (out.length >= 12) break
  }
  return out
}

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
}

export function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00.000Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export function todayIso(): string {
  return dayStart(new Date()).toISOString().slice(0, 10)
}

/** 建议项权重：决定资料完备度分数与「先补哪两项」的顺序 */
const SUGGESTION_WEIGHTS: Record<string, number> = {
  subjectProgress: 24,
  weakSubjects: 16,
  fixedCommitments: 10,
  province: 8,
  note: 8,
}

export function evaluateCompleteness(input: TemplateInput, now = dayStart(new Date())): CompletenessReport {
  const style: GoalStyle = resolveStyle(input)
  const blockers: CompletenessItem[] = []
  const suggestions: CompletenessItem[] = []
  const todayStr = now.toISOString().slice(0, 10)
  const subjects = cleanSubjects(input)
  const availability = applyDailyCap(effectiveAvailability(input), input.dailyMinutes)

  // ---------- 阻断项 ----------
  if (!input.examDate || !isValidIsoDate(input.examDate) || input.examDate <= todayStr) {
    blockers.push({
      key: 'examDate',
      label: input.targetType === '法考' && !input.extras.objectivePassed ? '主观题考试日期' : '考试日期',
      reason: '考试日期决定了整个计划的节奏：离考试越近，基础期越要压缩，越要优先做真题和错题。',
      placeholder: input.targetType === '法考' ? '选择主观题考试日期（YYYY-MM-DD）' : '选择考试日期（YYYY-MM-DD）',
      kind: 'examDate',
    })
  }

  if (subjects.length === 0) {
    blockers.push({
      key: 'subjects',
      label: '考试科目',
      reason: '没有考试科目就没法往时间表里填任务。勾上本次考试要考的几门（最多 12 门）。',
      placeholder: style.defaultSubjects.join(' / '),
      kind: 'subjects',
    })
  }

  // 可用时段：构建临时 brief 计算真实净空闲分钟
  const brief = normalizeBrief({
    examSubjects: subjects.map(name => ({ name, estimated: true })),
    availability,
    fixedCommitments: input.fixedCommitments,
  })
  const examDay = isValidIsoDate(input.examDate) ? Math.min(30, Math.max(7, diffDays(new Date(`${input.examDate}T00:00:00Z`), now))) : 14
  let totalWeekMinutes = 0
  for (let offset = 0; offset < examDay; offset++) {
    const d = new Date(`${addDaysIso(todayStr, offset)}T00:00:00.000Z`)
    totalWeekMinutes += netAvailableMinutes(brief, d)
  }
  const avgDailyMinutes = Math.round(totalWeekMinutes / examDay)
  if (availability.length === 0 || totalWeekMinutes < 90) {
    blockers.push({
      key: 'availability',
      label: '每周可用学习时段',
      reason: '模板按你每天真实的空闲窗口排任务（比如周三课多就少排、周末多空就多排），只填「每天3小时」容易排进你没空的时段。',
      placeholder: '选择你平时有空的星期与时间段，或勾选上午/下午/晚上等时段标签',
      kind: 'availability',
    })
  }

  // 408 跨考/零基础：C 语言基础必须确认，决定前 1-2 周要不要先补语法
  if (isKaoYan408(input) && !input.extras.cBasic && (input.extras.crossMajor === true || input.foundation === '零基础')) {
    blockers.push({
      key: 'cBasic',
      label: 'C语言 / 编程基础',
      reason: '408 数据结构大题要求手写代码。确认编程底子后，零基础会先在数据结构前穿插 C 语言指针与递归过渡，避免一上来被代码劝退。',
      placeholder: '你的 C 语言或编程基础如何？（无基础 / 学过但不熟 / 比较扎实）',
      kind: 'cBasic',
    })
  }

  // 法考：未过客观题时必须有严格早于主观题日的客观题日期
  if (input.targetType === '法考' && input.extras.objectivePassed !== true) {
    const cpValid = isValidIsoDate(input.checkpointExamDate)
      && input.checkpointExamDate > todayStr
      && input.examDate !== ''
      && input.checkpointExamDate < input.examDate
    if (!cpValid) {
      blockers.push({
        key: 'checkpointExamDate',
        label: '客观题考试日期',
        reason: '法考客观题先考，且当天要进考场、之后立即切主观题。客观题日期必须晚于今天、早于最终主观题日期；如果已过客观题，切换上方「已过客观题」。',
        placeholder: '选择客观题考试日期（YYYY-MM-DD）',
        kind: 'checkpointExamDate',
      })
    }
  }

  // ---------- 建议项（不挡首次生成，补了更贴人） ----------
  const progressFilled = subjects.filter(name => !!input.subjectProgress[name]).length
  if (subjects.length > 0 && progressFilled < subjects.length) {
    const unfilled = subjects.filter(name => !input.subjectProgress[name])
    suggestions.push({
      key: 'subjectProgress',
      label: unfilled.length === subjects.length ? '各科目当前进度' : `补充进度：${unfilled.slice(0, 3).join('、')}`,
      reason: '知道每科是「还没开始」还是「一轮已过完」，模板才能把任务在「看书听课」和「刷题真题」之间自动调整，而不是从第一章硬排。',
      placeholder: '给每科选一个当前进度（还没开始 / 一轮中 / 一轮完 / 二轮中）',
      kind: 'subjectProgress',
    })
  }

  if (input.weakSubjects.length === 0) {
    suggestions.push({
      key: 'weakSubjects',
      label: '薄弱科目',
      reason: '标出最让你头疼的 1–2 科，我们会多给约 30% 的时间，并优先放在你一周里时间最长的几天。',
      placeholder: '选择 1–3 门薄弱科目（没有可跳过）',
      kind: 'weakSubjects',
    })
  }

  if (input.fixedCommitments.length === 0) {
    suggestions.push({
      key: 'fixedCommitments',
      label: '固定占用（上课/上班）',
      reason: '如果空闲窗口里还有「每周三晚上固定上晚自习」「周一到周五 9–18 点上班」这类雷打不动的事，填进去就不会把任务排到上课时间。',
      placeholder: '添加固定占用，或保持为空（按整段空闲处理）',
      kind: 'fixedCommitments',
    })
  }

  if (input.targetType === '专升本' && !input.extras.province) {
    suggestions.push({
      key: 'province',
      label: '专升本报考省份',
      reason: '各省专升本考试科目差别很大（有的考高数英语，有的考计算机或语文），注明省份可以在计划书里核对本省科目提醒。',
      placeholder: '例如：河南、山东、广东、四川',
      kind: 'province',
    })
  }

  if (!input.extras.note) {
    suggestions.push({
      key: 'note',
      label: '一句话习惯偏好（可选）',
      reason: '比如「周末想多排点」「早上背东西效率高」「晚上容易困」，模板会做对应的作息倾向微调。',
      placeholder: '例如：周末时间多、早上适合背诵',
      kind: 'note',
    })
  }

  suggestions.sort((a, b) => (SUGGESTION_WEIGHTS[b.key] ?? 5) - (SUGGESTION_WEIGHTS[a.key] ?? 5))

  const suggestionWeightSum = suggestions.reduce((sum, item) => sum + (SUGGESTION_WEIGHTS[item.key] ?? 5), 0)
  let score: number
  let level: CompletenessReport['level']
  if (blockers.length > 0) {
    // 有阻断项时分数压在 49 分以内，直观表达「还不到能生成的程度」
    const missingPenalty = Math.min(50, blockers.length * 16)
    score = Math.max(12, Math.min(49, 55 - missingPenalty + (subjects.length > 0 ? 8 : 0) + (input.examDate ? 8 : 0)))
    level = 'blocked'
  } else {
    score = Math.max(60, Math.round(100 - suggestionWeightSum))
    level = score >= 84 ? 'solid' : 'basic'
  }

  const headline = blockers.length > 0
    ? `还差 ${blockers.length} 项关键信息，补齐就能生成`
    : suggestions.length === 0
      ? '资料很完整，直接生成！'
      : suggestions.length <= 2
        ? `已可生成；再补 ${suggestions.length} 项会更贴合你`
        : `已可生成；建议优先补前 2 项（进度和薄弱科目）`

  return {
    score,
    level,
    canGenerate: blockers.length === 0,
    blockers,
    suggestions,
    headline,
    styleId: style.id,
    styleName: style.name,
    styleTagline: style.tagline,
    styleSummary: style.summary,
    methodBasis: style.methodBasis,
    recommendedSubjects: style.defaultSubjects,
    needsSubjectsHint: isKaoYan408(input)
      ? '已识别为计算机 408 备考，启用「四科递进」风格（按依赖顺序推进，政治强化期启动）。'
      : input.targetType === '法考'
        ? '法考风格按双考期设计：客观题前民刑先行、小法后置，客观题后立即切主观案例。'
        : input.targetType === '考公'
          ? '考公风格按「框架→专项→套题→冲刺」切阶段，资料/判断优先突破，申论周练不断。'
          : input.targetType === '专升本'
            ? '专升本风格优先保障高数与英语，英语每天早段词汇不断线，真题留考前一个月。'
            : '考研风格遵循四段节奏：基础打牢数学英语，政治在强化期启动，近三年真题留最后模考。',
  }
}

export { shiftDateIso }
