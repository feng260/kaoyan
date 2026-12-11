import { resolveGoalProfile, type GoalProfile } from './goalProfiles'
import { stageArchetypesForGoal } from './goalStages'
import { subjectPackFor } from './knowledge'
import { netAvailableMinutes, type PlanBrief } from './document'
import { buildPlanBudget } from './planBudget'
import { dayStart, diffDays } from './schemas'
import type { StageArchetype } from './playbooks'

/**
 * GoalContext —— 目标感知面谈与计划调整共享的纯函数上下文。
 *
 * 面谈（Task 4）和后续调整需要同一份「目标类型 + 阶段原型 + 内容包估时 +
 * 真实容量 + 双考试日期」快照，避免每一处各算一套。这里只做确定性汇总：
 * 不读数据库、不打日志，输入相同输出相同。
 */

export type GoalContext = {
  targetType: string
  profile: GoalProfile | null
  archetypes: StageArchetype[]
  subjectBriefs: Array<{
    name: string
    pack: { name: string; totalEstHours: number; chapterCount: number } | null
    masteredChapters: string[]
    progress: string
    scope: string
    remainingMinutes: number
    estimated: boolean
  }>
  capacity: { weeklyMinutes: number; totalMinutes: number }
  exam: { finalDate: string; checkpointDate: string | null; checkpointLabel: string | null }
  budget: { targetMinutes: number; perSubject: Array<{ name: string; budgetMinutes: number }> } | null
}

const iso = (d: Date) => dayStart(d).toISOString().slice(0, 10)

export function buildGoalContext(input: {
  targetType: string
  brief: PlanBrief
  examDate: Date
  checkpoint?: { date: string; label?: string | null } | null
  today?: Date
}): GoalContext {
  const today = dayStart(input.today ?? new Date())
  const exam = dayStart(input.examDate)
  const subjects = input.brief.examSubjects.map(subject => subject.name)
  const profile = resolveGoalProfile(input.targetType, subjects)
  const subjectBriefs = input.brief.examSubjects.map(subject => {
    const pack = subjectPackFor(input.targetType, subject.name)
    return {
      name: subject.name,
      pack: pack ? {
        name: pack.name,
        totalEstHours: pack.chapters.reduce((sum, node) => sum + node.estHours, 0),
        chapterCount: new Set(pack.chapters.map(node => node.chapter)).size,
      } : null,
      masteredChapters: subject.masteredChapters ?? [],
      progress: subject.progress,
      scope: subject.scope,
      remainingMinutes: subject.remainingMinutes,
      estimated: subject.estimated,
    }
  })
  // 法考客观题当天不排任务:容量与预算都要扣掉这一天,否则面谈估算会比
  // 生成器/落库闸真正能排的多出一整天,用户按面谈结论准备的时间根本排不下。
  const checkpoint = input.checkpoint?.date ?? null
  let totalMinutes = 0
  const weekly = new Map<number, number>()
  for (let day = today; day < exam; day = new Date(day.getTime() + 86_400_000)) {
    if (checkpoint && iso(day) === checkpoint) continue
    const capacity = Math.max(0, netAvailableMinutes(input.brief, day))
    totalMinutes += capacity
    const weekday = day.getUTCDay() || 7
    weekly.set(weekday, (weekly.get(weekday) ?? 0) + capacity)
  }
  const weeklyMinutes = [...weekly.values()].reduce((sum, value) => sum + value, 0)
    / Math.max(1, diffDays(exam, today) / 7)
  const budget = buildPlanBudget(input.brief, today, exam, checkpoint ? { blockedDates: [checkpoint] } : {})
  return {
    targetType: input.targetType,
    profile,
    archetypes: stageArchetypesForGoal(input.targetType, diffDays(exam, today), subjects),
    subjectBriefs,
    capacity: { weeklyMinutes: Math.round(weeklyMinutes), totalMinutes },
    exam: {
      finalDate: iso(exam),
      checkpointDate: input.checkpoint?.date ?? null,
      checkpointLabel: input.checkpoint?.label ?? null,
    },
    budget: {
      targetMinutes: budget.targetMinutes,
      perSubject: budget.subjects.map(subject => ({ name: subject.name, budgetMinutes: subject.budgetMinutes })),
    },
  }
}