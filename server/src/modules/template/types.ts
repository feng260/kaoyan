import { z } from 'zod'

/**
 * 模板计划（无 AI 排期）独立类型定义。
 * 本模块（template/）只 import planning 的纯函数与 Prisma 类型，绝不引用 modules/ai 下任何内容。
 */

export const TEMPLATE_TARGET_TYPES = ['考研', '专升本', '考公', '法考', '其他'] as const
export type TemplateTargetType = (typeof TEMPLATE_TARGET_TYPES)[number]

export const PROGRESS_LEVELS = ['none', 'learning', 'firstDone', 'reviewing'] as const
export type ProgressLevel = (typeof PROGRESS_LEVELS)[number]

export const PROGRESS_LEVEL_LABELS: Record<ProgressLevel, string> = {
  none: '还没开始',
  learning: '一轮进行中',
  firstDone: '一轮已过完',
  reviewing: '二轮/真题中',
}

const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/
const dateRe = /^\d{4}-\d{2}-\d{2}$/

const windowInputSchema = z.object({
  start: z.string().trim().regex(timeRe, '开始时间格式应为 HH:mm'),
  end: z.string().trim().regex(timeRe, '结束时间格式应为 HH:mm'),
}).refine(w => w.start < w.end, '结束时间要晚于开始时间')

const availabilityDaySchema = z.object({
  weekday: z.number().int().min(1).max(7),
  windows: z.array(windowInputSchema).max(6).default([]),
})

export const templateInputSchema = z.object({
  targetType: z.enum(TEMPLATE_TARGET_TYPES).default('考研'),
  /** 最终考试日（法考为主观题日）；缺省时由完备度闸门给出阻断提示，不直接报 400 */
  examDate: z.string().trim().refine(v => v === '' || dateRe.test(v), '考试日期格式应为 YYYY-MM-DD').default(''),
  checkpointExamDate: z.string().trim().refine(v => v === '' || dateRe.test(v), '客观题日期格式应为 YYYY-MM-DD').default(''),
  checkpointExamLabel: z.string().trim().max(16).default(''),
  subjects: z.array(z.string().trim().min(1).max(16)).max(12).default([]),
  availability: z.array(availabilityDaySchema).max(7).default([]),
  studyWindows: z.array(z.string().trim().max(8)).max(5).default([]),
  fixedCommitments: z.array(z.object({
    weekday: z.number().int().min(1).max(7),
    start: z.string().regex(timeRe),
    end: z.string().regex(timeRe),
    label: z.string().trim().max(20).default(''),
  })).max(50).default([]),
  foundation: z.enum(['零基础', '一般', '较好']).default('一般'),
  weakSubjects: z.array(z.string().trim().min(1).max(16)).max(12).default([]),
  subjectProgress: z.record(z.string(), z.enum(PROGRESS_LEVELS)).default({}),
  dailyMinutes: z.number().int().min(0).max(1440).optional(),
  extras: z.object({
    crossMajor: z.boolean().optional(),
    cBasic: z.enum(['ok', 'weak', 'none']).optional(),
    objectivePassed: z.boolean().optional(),
    province: z.string().trim().max(20).optional(),
    mathCategory: z.string().trim().max(20).optional(),
    note: z.string().trim().max(200).optional(),
  }).default({}),
})

export type TemplateInput = z.infer<typeof templateInputSchema>

export type CompletenessItem = {
  key: string
  label: string
  /** 提示用户为什么要补这一项 */
  reason: string
  /** 表单提示语 */
  placeholder: string
  kind: 'examDate' | 'checkpointExamDate' | 'subjects' | 'availability' | 'fixedCommitments' | 'weakSubjects' | 'subjectProgress' | 'cBasic' | 'province' | 'note'
}

export type CompletenessReport = {
  score: number
  level: 'blocked' | 'basic' | 'solid'
  canGenerate: boolean
  blockers: CompletenessItem[]
  suggestions: CompletenessItem[]
  /** 给用户看的总结句（如「已具备生成条件；再补充 2 项，计划会更贴合你」） */
  headline: string
  styleId: string
  styleName: string
  styleTagline: string
  styleSummary: string
  methodBasis: string[]
  recommendedSubjects: string[]
  needsSubjectsHint: string
}
