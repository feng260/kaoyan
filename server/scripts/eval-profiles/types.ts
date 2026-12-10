// server/scripts/eval-profiles/types.ts
/**
 * golden fixture:只存相对结构(距考试天数),不存绝对日期 ——
 * 同一份 fixture 今天跑、下个月跑,阶段比例与指标都可比。
 */
import { z } from 'zod'

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const windowSchema = z.object({ start: clock, end: clock })
const daySchema = z.object({ weekday: z.number().int().min(1).max(7), windows: z.array(windowSchema).min(1) })
const commitmentSchema = z.object({
  weekday: z.number().int().min(1).max(7),
  start: clock,
  end: clock,
  label: z.string().min(1).max(16),
  weekParity: z.enum(['odd', 'even']).optional(),
})

export const fixtureSchema = z.object({
  name: z.string().min(1).max(40),
  /** 距考试的天数(生成器从「今天」起排到考前一天) */
  horizonDays: z.number().int().min(30).max(600),
  targetType: z.enum(['考研', '专升本', '考公', '法考', '其他']),
  foundation: z.enum(['零基础', '一般', '较好']),
  weakSubjects: z.array(z.string()).default([]),
  studyWindows: z.array(z.string()).default([]),
  subjects: z.array(z.object({
    name: z.string().min(1).max(16),
    progress: z.string().default(''),
    scope: z.string().default(''),
    remainingMinutes: z.number().int().min(60),
    milestone: z.string().default('完成一轮'),
    /** 里程碑截止日 = 考试日往前推这么多天 */
    milestoneBeforeDays: z.number().int().min(1),
    milestoneRatio: z.number().min(0.1).max(0.9).default(0.5),
    estimated: z.boolean().default(false),
  })).min(1),
  availability: z.array(daySchema).min(1),
  fixedCommitments: z.array(commitmentSchema).default([]),
  /** P1 生效：科目名 → 已掌握章节 id；P0 代码不认识该字段，会自动忽略 */
  masteredChapters: z.record(z.string(), z.array(z.string())).default({}),
})

export type EvalFixture = z.infer<typeof fixtureSchema>

export type MaterializedFixture = {
  profile: {
    targetType: EvalFixture['targetType']
    examDate: Date
    studyWindows: string[]
    foundation: EvalFixture['foundation']
    weakSubjects: string[]
    examSubjects: string[]
    availability: EvalFixture['availability']
    fixedCommitments: EvalFixture['fixedCommitments']
    availabilityConfirmed: boolean
    commitmentsConfirmed: boolean
  }
  brief: {
    summary: string
    goals: string[]
    constraints: string[]
    focus: string[]
    materials: string[]
    notes: string[]
    examSubjects: Array<{
      name: string; progress: string; scope: string; remainingMinutes: number
      milestone: string; milestoneDate: string; milestoneMinutes: number; estimated: boolean
      masteredChapters: string[]
    }>
    availability: EvalFixture['availability']
    fixedCommitments: EvalFixture['fixedCommitments']
    availabilityConfirmed: boolean
    commitmentsConfirmed: boolean
  }
  examDate: Date
}

const DAY_MS = 24 * 3600_000

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function utcStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
}

export function materializeFixture(fixture: EvalFixture, today: Date): MaterializedFixture {
  const start = utcStart(today)
  const exam = new Date(start.getTime() + fixture.horizonDays * DAY_MS)
  return {
    profile: {
      targetType: fixture.targetType,
      examDate: exam,
      studyWindows: fixture.studyWindows,
      foundation: fixture.foundation,
      weakSubjects: fixture.weakSubjects,
      examSubjects: fixture.subjects.map(subject => subject.name),
      availability: fixture.availability,
      fixedCommitments: fixture.fixedCommitments,
      availabilityConfirmed: true,
      commitmentsConfirmed: true,
    },
    brief: {
      summary: `${fixture.targetType} · ${fixture.horizonDays} 天 golden fixture`,
      goals: [],
      constraints: [],
      focus: [],
      materials: [],
      notes: [],
      examSubjects: fixture.subjects.map(subject => ({
        name: subject.name,
        progress: subject.progress,
        scope: subject.scope,
        remainingMinutes: subject.remainingMinutes,
        milestone: subject.milestone,
        milestoneDate: isoDay(new Date(exam.getTime() - subject.milestoneBeforeDays * DAY_MS)),
        milestoneMinutes: Math.round(subject.remainingMinutes * subject.milestoneRatio),
        estimated: subject.estimated,
        masteredChapters: fixture.masteredChapters[subject.name] ?? [],
      })),
      availability: fixture.availability,
      fixedCommitments: fixture.fixedCommitments,
      availabilityConfirmed: true,
      commitmentsConfirmed: true,
    },
    examDate: exam,
  }
}