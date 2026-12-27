import { ApiError } from '../../middlewares/error'
import { prisma } from '../../shared/prisma'
import { normalizeBrief, netAvailableMinutes, type PlanBrief } from '../planning/document'
import {
  jsonArray,
  profileSnapshotForTemplate,
  progressSnapshotForTemplate,
  serializeAdjustmentForTemplate,
  toSnapshotForTemplate,
  loadBriefFromProfileRow,
} from './planningBridge'
import { chapterDisplay, planningService } from '../planning/service'
import { windowFingerprint, type WindowSnapshotItem } from '../planning/adjust'
import { briefContextHash } from '../planning/planBudget'
import { buildAdjustmentOptions, type AdjustmentOption, type BuildOptionsInput } from '../planning/planOptions'
import type { Tier } from '../planning/elasticAdjust'
import { profileInputSchema } from '../planning/schemas'
import { isoOf, shiftDateIso } from './dateUtils'
import { applyDailyCap, cleanSubjects, effectiveAvailability, evaluateCompleteness } from './completeness'
import { resolveStyle, GOAL_STYLES } from './goalStyles'
import { buildRulePlan } from './ruleStages'
import { TEMPLATE_TARGET_TYPES, templateInputSchema, type CompletenessReport, type TemplateInput } from './types'

/**
 * 模板计划（无 AI）持久化与微调服务。
 * 隔离约束：
 * - 绝不 import modules/ai、aiGenerator、aiCoach、aiAccessGate、aiUsageMeter；
 * - 不使用 planningService.confirmPlan（内部会跑 AI 事实缺口校验 requirePlanningFacts），而是按同一快照口径自行校验并确认；
 * - 调整单复用 planningService 的非 AI 方法（selectAdjustmentOption / confirmAdjustment / undoAdjustment / latestAdjustment），
 *   方案来源为纯函数 buildAdjustmentOptions，不调用 runAdjustIntent / runAdjustL2 / runIncrementalAdjust。
 */

export interface TemplatePlanMeta {
  generatedBy: 'template'
  input: TemplateInput
  styleId: string
  completenessScore: number
}

export interface TemplateContextResult {
  input: TemplateInput
  completeness: CompletenessReport
  profile: Awaited<ReturnType<typeof planningService.getProfile>>
  activePlan: unknown
  draftPlan: unknown
  templatePlanSource: string | null
  styles: Array<{
    id: string
    name: string
    shortName: string
    tagline: string
    summary: string
    methodBasis: string[]
    defaultSubjects: string[]
    stageNames: string[]
  }>
}

function dateOnly(value: Date | string): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

function readSpecMeta(specJson: string | null | undefined): TemplatePlanMeta | null {
  if (!specJson) return null
  try {
    const obj = JSON.parse(specJson)
    if (obj && obj.templateMeta && obj.templateMeta.generatedBy === 'template' && obj.templateMeta.input) {
      const parsed = templateInputSchema.safeParse(obj.templateMeta.input)
      if (parsed.success) {
        return {
          generatedBy: 'template',
          input: parsed.data,
          styleId: String(obj.templateMeta.styleId ?? ''),
          completenessScore: Number(obj.templateMeta.completenessScore ?? 0),
        }
      }
    }
    return null
  } catch {
    return null
  }
}

function isTemplatePlanRow(row: any): boolean {
  if (!row || row.source !== 'rule') return false
  return readSpecMeta(row.specJson) !== null
}

const partialTemplateSchema = templateInputSchema.partial()
type PartialTemplateInput = Partial<TemplateInput>

/** 用档案与历史模板草稿/正式计划补全未填字段；显式传空串或空数组代表用户主动清空 */
export function mergeTemplateInput(
  partial: PartialTemplateInput,
  profileRow: any | null,
  lastTemplateInput: TemplateInput | null,
): TemplateInput {
  const brief = profileRow?.briefJson ? normalizeBrief(JSON.parse(profileRow.briefJson)) : normalizeBrief(null)
  const hasBriefAvailability = brief.availability.some(d => d.windows.length > 0)
  const profileStudyWindows = jsonArray(profileRow?.studyWindowsJson).map(String).filter(Boolean)

  const base: TemplateInput = templateInputSchema.parse({
    targetType: (TEMPLATE_TARGET_TYPES as readonly string[]).includes(profileRow?.targetType)
      ? profileRow.targetType
      : lastTemplateInput?.targetType ?? '考研',
    examDate: profileRow?.examDate ? dateOnly(profileRow.examDate) : '',
    checkpointExamDate: profileRow?.checkpointExamDate ? dateOnly(profileRow.checkpointExamDate) : '',
    checkpointExamLabel: profileRow?.checkpointExamLabel ?? '',
    subjects: brief.examSubjects.map(s => s.name).slice(0, 12),
    availability: hasBriefAvailability
      ? brief.availability.map(d => ({ weekday: d.weekday, windows: d.windows.map(w => ({ start: w.start, end: w.end })) }))
      : profileStudyWindows.length
        ? effectiveAvailability({ ...templateInputSchema.parse({}), studyWindows: profileStudyWindows })
        : [],
    studyWindows: profileStudyWindows,
    fixedCommitments: brief.fixedCommitments.map(c => ({ weekday: c.weekday, start: c.start, end: c.end, label: c.label })),
    foundation: profileRow?.foundation === '零基础' || profileRow?.foundation === '较好' ? profileRow.foundation : '一般',
    weakSubjects: jsonArray(profileRow?.weakSubjectsJson).map(String),
    subjectProgress: {},
    extras: {},
  })

  const out: any = { ...base, extras: { ...base.extras } }
  const applyPartial = (p: PartialTemplateInput | null | undefined) => {
    if (!p) return
    for (const [k, v] of Object.entries(p)) {
      if (v === undefined) continue
      if (k === 'extras' && v && typeof v === 'object') {
        out.extras = { ...(out.extras ?? {}), ...(v as object) }
      } else {
        out[k] = v
      }
    }
  }

  applyPartial(lastTemplateInput)
  // 档案里的显式信息优先级高于模板旧 extras 中的基础字段，但 subjectProgress / extras 仅在 lastTemplate 里存的字段保留
  if (profileRow) {
    out.examDate = profileRow.examDate ? dateOnly(profileRow.examDate) : out.examDate
    out.targetType = (TEMPLATE_TARGET_TYPES as readonly string[]).includes(profileRow.targetType) ? profileRow.targetType : out.targetType
    if (profileRow.targetType === '法考' || out.targetType === '法考') {
      out.checkpointExamDate = profileRow.checkpointExamDate ? dateOnly(profileRow.checkpointExamDate) : out.checkpointExamDate
      out.checkpointExamLabel = profileRow.checkpointExamLabel ?? out.checkpointExamLabel
    } else {
      out.checkpointExamDate = ''
      out.checkpointExamLabel = ''
    }
  }

  applyPartial(partial)
  if (out.targetType !== '法考') {
    out.checkpointExamDate = ''
    out.checkpointExamLabel = ''
  }
  return templateInputSchema.parse(out)
}

/**
 * 构造档案标准字段（供 toProfileInput 校验与直接落库复用）。
 * 注意：questionnaire 表单 schema 的 weakSubjects 要求至少选 1 门，但「没有薄弱科目」对模板用户完全正常，
 * 所以模板落库直接写 DB（weakSubjectsJson 存 '[]'），不走会拒绝空薄弱科的表单 schema。
 */
export function toProfileInput(input: TemplateInput) {
  const capped = applyDailyCap(effectiveAvailability(input), input.dailyMinutes)
  const availability = capped
    .filter(d => d.windows.length > 0)
    .map(d => ({ weekday: d.weekday, windows: d.windows.slice(0, 6).map(w => ({ start: w.start, end: w.end })) }))
  const studyWindowSet = new Set<string>(input.studyWindows.filter(t => ['早晨', '上午', '下午', '晚上', '深夜'].includes(t)))
  for (const day of availability) {
    for (const w of day.windows) {
      const sh = Number(w.start.slice(0, 2))
      const eh = Number(w.end.slice(0, 2))
      if (sh < 8) studyWindowSet.add('早晨')
      if (sh < 12 && eh > 8) studyWindowSet.add('上午')
      if (sh < 18 && eh > 12) studyWindowSet.add('下午')
      if (eh >= 18 && sh >= 16) studyWindowSet.add('晚上')
    }
  }
  const studyWindows = Array.from(studyWindowSet)
  if (studyWindows.length === 0) studyWindows.push('晚上')

  const fixedCommitments = input.fixedCommitments
    .slice(0, 20)
    .filter(c => c.start < c.end)
    .map(c => ({
      weekday: c.weekday,
      start: c.start,
      end: c.end,
      label: (c.label.trim() || '固定占用').slice(0, 16),
    }))

  const payload: Record<string, unknown> = {
    targetType: input.targetType,
    examDate: new Date(`${input.examDate}T00:00:00.000Z`),
    studyWindows,
    foundation: input.foundation,
    weakSubjects: input.weakSubjects.slice(0, 12),
    examSubjects: cleanSubjects(input),
    availability,
    fixedCommitments,
    availabilityConfirmed: availability.length > 0,
    commitmentsConfirmed: true,
  }
  if (input.targetType === '法考') {
    if (input.checkpointExamDate && input.checkpointExamDate < input.examDate) {
      payload.checkpointExamDate = new Date(`${input.checkpointExamDate}T00:00:00.000Z`)
      payload.checkpointExamLabel = input.checkpointExamLabel.trim().slice(0, 16) || '客观题'
    } else {
      payload.checkpointExamDate = ''
    }
  } else {
    payload.checkpointExamDate = ''
  }
  if (input.dailyMinutes && input.dailyMinutes >= 15 && input.dailyMinutes <= 720) {
    payload.dailyMinutes = input.dailyMinutes
  }
  return payload
}

export function buildMergedBriefForTemplate(existingBrief: PlanBrief, input: TemplateInput): PlanBrief {
  const names = cleanSubjects(input)
  const examSubjects = names.map(name => {
    const prev = existingBrief.examSubjects.find(s => s.name === name)
    if (prev) return { ...prev, estimated: prev.estimated !== false }
    return { name, progress: '', scope: '', remainingMinutes: 0, milestone: '', milestoneDate: '', milestoneMinutes: 0, estimated: true }
  })
  const availability = applyDailyCap(effectiveAvailability(input), input.dailyMinutes).filter(d => d.windows.length > 0)
  return {
    ...existingBrief,
    examSubjects,
    availability,
    availabilityConfirmed: existingBrief.availabilityConfirmed || availability.length > 0,
    fixedCommitments: input.fixedCommitments.slice(0, 20).filter(c => c.start < c.end).map(c => ({
      weekday: c.weekday, start: c.start, end: c.end, label: (c.label.trim() || '固定占用').slice(0, 16),
    })),
    commitmentsConfirmed: true,
  }
}

function buildStudyWindows(input: TemplateInput): string[] {
  const studyWindowSet = new Set<string>(input.studyWindows.filter(t => ['早晨', '上午', '下午', '晚上', '深夜'].includes(t)))
  const capped = applyDailyCap(effectiveAvailability(input), input.dailyMinutes)
  for (const day of capped) {
    for (const w of day.windows) {
      const sh = Number(w.start.slice(0, 2))
      const eh = Number(w.end.slice(0, 2))
      if (sh < 8) studyWindowSet.add('早晨')
      if (sh < 12 && eh > 8) studyWindowSet.add('上午')
      if (sh < 18 && eh > 12) studyWindowSet.add('下午')
      if (eh >= 18 && sh >= 16) studyWindowSet.add('晚上')
    }
  }
  const studyWindows = Array.from(studyWindowSet)
  return studyWindows.length ? studyWindows : ['晚上']
}

export function createTemplateService(db: any = prisma, planning: any = planningService) {
  async function saveTemplateProfile(userGuid: string, input: TemplateInput): Promise<void> {
    const existing = await db.userProfile.findUnique({ where: { userGuid } })
    const existingBrief = loadBriefFromProfileRow(existing)
    const mergedBrief = buildMergedBriefForTemplate(existingBrief, input)
    const studyWindows = buildStudyWindows(input)
    const cpValid = input.targetType === '法考' && input.checkpointExamDate && input.checkpointExamDate < input.examDate

    const data: Record<string, unknown> = {
      targetType: input.targetType,
      examDate: new Date(`${input.examDate}T00:00:00.000Z`),
      studyWindowsJson: JSON.stringify(studyWindows),
      foundation: input.foundation,
      weakSubjectsJson: JSON.stringify(cleanSubjects({ subjects: input.weakSubjects })),
      briefJson: JSON.stringify(mergedBrief),
      checkpointExamDate: cpValid ? new Date(`${input.checkpointExamDate}T00:00:00.000Z`) : null,
      checkpointExamLabel: cpValid ? (input.checkpointExamLabel.trim().slice(0, 16) || '客观题') : null,
      onboardingDoneAt: existing?.onboardingDoneAt ?? new Date(),
      updatedAt: new Date(),
    }
    if (input.dailyMinutes && input.dailyMinutes >= 15 && input.dailyMinutes <= 720) {
      data.dailyMinutes = input.dailyMinutes
    }
    await db.userProfile.upsert({
      where: { userGuid },
      create: { userGuid, dailyMinutes: (data.dailyMinutes as number | undefined) ?? 0, createdAt: new Date(), ...data },
      update: data,
    })
  }

  async function findLastTemplatePlanRow(userGuid: string): Promise<any | null> {
    const candidates = await db.plan.findMany({
      where: { userGuid, source: 'rule', status: { in: ['active', 'draft'] } },
      orderBy: [{ updatedAt: 'desc' }, { version: 'desc' }],
      take: 20,
    })
    for (const row of candidates) {
      if (isTemplatePlanRow(row)) return row
    }
    return null
  }

  async function buildInputFor(userGuid: string, partial?: PartialTemplateInput, targetTypeOverride?: string): Promise<TemplateInput> {
    const [profileRow, lastRow] = await Promise.all([
      db.userProfile.findUnique({ where: { userGuid } }),
      findLastTemplatePlanRow(userGuid),
    ])
    const lastMeta = lastRow ? readSpecMeta(lastRow.specJson) : null
    const merged = mergeTemplateInput(partial ?? {}, profileRow, lastMeta?.input ?? null)
    if (targetTypeOverride && (TEMPLATE_TARGET_TYPES as readonly string[]).includes(targetTypeOverride)) {
      return templateInputSchema.parse({
        ...merged,
        targetType: targetTypeOverride,
        subjects: [],
        subjectProgress: {},
        weakSubjects: [],
        checkpointExamDate: targetTypeOverride === '法考' ? merged.checkpointExamDate : '',
        checkpointExamLabel: targetTypeOverride === '法考' ? merged.checkpointExamLabel : '',
      })
    }
    return merged
  }

  return {
    async getContext(userGuid: string, opts: { targetType?: string } = {}): Promise<TemplateContextResult> {
      const input = await buildInputFor(userGuid, undefined, opts.targetType)
      const completeness = evaluateCompleteness(input)
      const style = resolveStyle(input)
      const [profile, lastRow] = await Promise.all([
        planning.getProfile(userGuid),
        findLastTemplatePlanRow(userGuid),
      ])

      let activePlan: unknown = null
      let draftPlan: unknown = null
      if (lastRow) {
        const loaded = await planning.getPlanById(userGuid, lastRow.id)
        if (lastRow.status === 'active') activePlan = loaded
        else draftPlan = loaded
      }
      const otherRow = await db.plan.findFirst({
        where: {
          userGuid,
          status: lastRow?.status === 'active' ? 'draft' : 'active',
          source: 'rule',
        },
        orderBy: { version: 'desc' },
      })
      if (otherRow && isTemplatePlanRow(otherRow)) {
        const loadedOther = await planning.getPlanById(userGuid, otherRow.id)
        if (otherRow.status === 'active' && !activePlan) activePlan = loadedOther
        if (otherRow.status === 'draft' && !draftPlan) draftPlan = loadedOther
      }

      const styles = GOAL_STYLES.map(s => ({
        id: s.id,
        name: s.name,
        shortName: s.shortName,
        tagline: s.tagline,
        summary: s.summary,
        methodBasis: s.methodBasis,
        defaultSubjects: s.defaultSubjects,
        stageNames: (s.stageTemplates && s.stageTemplates.length ? s.stageTemplates : s.objectiveStageTemplates ?? []).map(t => t.name),
      }))

      return {
        input,
        completeness,
        profile,
        activePlan,
        draftPlan,
        templatePlanSource: lastRow ? (lastRow.status as string) : null,
        styles,
      }
    },

    async precheck(userGuid: string, body: { input?: PartialTemplateInput; targetType?: string }) {
      const input = await buildInputFor(userGuid, body.input ?? {}, body.targetType)
      const completeness = evaluateCompleteness(input)
      const style = resolveStyle(input)
      return {
        input,
        completeness,
        style: {
          id: style.id,
          name: style.name,
          shortName: style.shortName,
          tagline: style.tagline,
          summary: style.summary,
          methodBasis: style.methodBasis,
        },
      }
    },

    async generate(userGuid: string, body: { input?: PartialTemplateInput }) {
      const input = await buildInputFor(userGuid, body.input ?? {})
      const completeness = evaluateCompleteness(input)
      if (!completeness.canGenerate) {
        throw new ApiError(422, 'TEMPLATE_INPUT_INCOMPLETE', completeness.headline, completeness)
      }

      // 1. 先把确认的作息/科目/薄弱科同步到档案（非 AI；顺带标记 onboardingDoneAt，保证新手引导闭环）
      await saveTemplateProfile(userGuid, input)
      const style = resolveStyle(input)
      const result = buildRulePlan(input, completeness)
      if (!result.verification.ok) {
        throw new ApiError(500, 'TEMPLATE_VERIFY_FAILED', '模板排期自检未通过，请调整日期或作息后重试', result.verification.issues)
      }

      const initialProfileRow = await db.userProfile.findUnique({ where: { userGuid } })
      if (!initialProfileRow) throw new ApiError(400, 'PROFILE_INCOMPLETE', '请先完善备考档案')
      const initialSnapshot = profileSnapshotForTemplate(initialProfileRow)
      const initialProgress = await progressSnapshotForTemplate(db, userGuid)

      const documentText = JSON.stringify(result.document)
      if (Buffer.byteLength(documentText, 'utf8') > 62000) {
        throw new ApiError(500, 'TEMPLATE_DOC_TOO_LARGE', '计划书内容超出长度上限，请缩短备考科目数量后重试')
      }
      const specWithMeta = JSON.stringify({
        ...result.spec,
        templateMeta: {
          generatedBy: 'template',
          input,
          styleId: style.id,
          completenessScore: completeness.score,
        } satisfies TemplatePlanMeta,
      })

      let createdPlanId = 0
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          createdPlanId = await db.$transaction(async (tx: any) => {
            const latestProfile = await tx.userProfile.findUnique({ where: { userGuid } })
            if (!latestProfile || profileSnapshotForTemplate(latestProfile) !== initialSnapshot) {
              throw new ApiError(409, 'PLAN_PROFILE_CHANGED', '备考档案刚刚发生了变化，请重新生成一次')
            }
            if (await progressSnapshotForTemplate(tx, userGuid) !== initialProgress) {
              throw new ApiError(409, 'PLAN_PROGRESS_CHANGED', '当前计划打卡进度刚发生变化，请重新生成一次')
            }

            await tx.plan.updateMany({
              where: { userGuid, status: 'draft' },
              data: { status: 'archived', updatedAt: new Date() },
            })
            const maxRow = await tx.plan.aggregate({ where: { userGuid }, _max: { version: true } })
            const version = Number(maxRow._max?.version ?? 0) + 1

            const planRow = await tx.plan.create({
              data: {
                userGuid,
                profileId: latestProfile.id,
                title: result.title.slice(0, 64),
                targetType: input.targetType,
                source: 'rule',
                status: 'draft',
                startDate: result.startDate,
                examDate: result.examDate,
                checkpointExamDate: result.checkpointDate ? new Date(`${result.checkpointDate}T00:00:00.000Z`) : null,
                checkpointExamLabel: result.checkpointLabel ? result.checkpointLabel.slice(0, 16) : null,
                version,
                documentJson: documentText,
                specJson: specWithMeta,
                profileSnapshotJson: initialSnapshot,
                progressSnapshotJson: initialProgress,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            })

            const stageIds: number[] = []
            for (const stage of result.stages) {
              const stageRow = await tx.planStage.create({
                data: {
                  planId: planRow.id,
                  name: stage.name.slice(0, 32),
                  strategy: (stage.strategy ?? '').slice(0, 78) || null,
                  milestonesJson: stage.milestones?.length ? JSON.stringify(stage.milestones.slice(0, 3).map(m => m.slice(0, 36))) : null,
                  startDate: stage.startDate,
                  endDate: stage.endDate,
                  sortOrder: stage.sortOrder,
                },
              })
              stageIds.push(Number(stageRow.id))
            }

            // 确保 stageId 查找严格按阶段 startDate 归属（即使 compiler 的 stageOrder 引用 sortOrder，也一致）
            const stageSorted = [...result.stages].sort((a, b) => a.sortOrder - b.sortOrder)
            const itemsData = result.items.map(item => {
              const dayIso = dateOnly(item.planDate)
              const byDate = stageSorted.find(s => dayIso >= isoOf(s.startDate) && dayIso <= isoOf(s.endDate))
              const fallbackIdx = Math.min(stageSorted.length - 1, Math.max(0, Number(item.stageOrder ?? 0)))
              const chosenIdx = byDate ? stageSorted.indexOf(byDate) : fallbackIdx
              return {
                planId: planRow.id,
                stageId: stageIds[chosenIdx] ?? stageIds[0],
                subject: String(item.subject).slice(0, 32),
                title: String(item.title).slice(0, 64),
                planDate: item.planDate,
                minutes: item.minutes,
                priority: item.priority ?? (result.spec.stages[chosenIdx]?.phase === 'foundation' ? 0 : result.spec.stages[chosenIdx]?.phase === 'strengthen' ? 1 : 2),
                status: 'pending',
                sortOrder: item.sortOrder ?? 0,
                slot: item.slot ?? null,
                startTime: item.startTime ?? null,
                locked: false,
                chapter: chapterDisplay(item.chapterTitle ?? null, item.chapterKind ?? null, item.mastered === true),
                chapterId: item.chapterId ?? null,
                chapterKind: item.chapterKind ?? null,
                mastered: item.mastered === true,
                cadence: null,
              }
            })
            if (itemsData.length) await tx.planItem.createMany({ data: itemsData })
            return Number(planRow.id)
          })
          break
        } catch (err: any) {
          if (err?.code === 'P2002' && attempt < 2) continue
          throw err
        }
      }

      const plan = await planning.getPlanById(userGuid, createdPlanId)
      return {
        plan,
        completeness,
        style: { id: style.id, name: style.name, shortName: style.shortName, tagline: style.tagline },
        stats: result.stats,
        serverTime: Date.now(),
      }
    },

    async confirm(userGuid: string, planId: number) {
      const draft = await db.plan.findFirst({ where: { id: planId, userGuid, status: 'draft' } })
      if (!draft) throw new ApiError(404, 'PLAN_NOT_FOUND', '待确认的计划草稿不存在或已被替换')
      if (draft.source !== 'rule') {
        throw new ApiError(400, 'TEMPLATE_SOURCE_MISMATCH', '这是一份 AI 草稿，请回到原生成页面确认；模板确认页只处理模板生成的草稿')
      }

      await db.$transaction(async (tx: any) => {
        const currentDraft = await tx.plan.findFirst({ where: { id: planId, userGuid, status: 'draft' } })
        if (!currentDraft) throw new ApiError(404, 'PLAN_NOT_FOUND', '待确认计划不存在')
        const profile = await tx.userProfile.findUnique({ where: { userGuid } })
        if (!profile || !currentDraft.profileSnapshotJson || profileSnapshotForTemplate(profile) !== currentDraft.profileSnapshotJson) {
          throw new ApiError(409, 'PLAN_PROFILE_CHANGED', '备考资料在生成后改过，请重新生成一次模板草稿再确认')
        }
        if (!currentDraft.progressSnapshotJson || await progressSnapshotForTemplate(tx, userGuid) !== currentDraft.progressSnapshotJson) {
          throw new ApiError(409, 'PLAN_PROGRESS_CHANGED', '当前计划在你预览期间有打卡变化，请重新生成模板草稿')
        }
        await tx.plan.updateMany({
          where: { userGuid, status: 'active' },
          data: { status: 'archived', updatedAt: new Date() },
        })
        await tx.plan.updateMany({
          where: { id: planId, userGuid, status: 'draft' },
          data: { status: 'active', updatedAt: new Date() },
        })
      })

      const plan = await planning.getPlanById(userGuid, planId)
      return { plan, serverTime: Date.now() }
    },

    async latestAdjustment(userGuid: string) {
      return planning.latestAdjustment(userGuid)
    },

    async selectAdjustmentOption(userGuid: string, id: number, optionId: string) {
      return planning.selectAdjustmentOption(userGuid, id, optionId)
    },

    async confirmAdjustment(userGuid: string, id: number) {
      const plan = await planning.confirmAdjustment(userGuid, id)
      return { plan, serverTime: Date.now() }
    },

    async undoAdjustment(userGuid: string, id: number) {
      const plan = await planning.undoAdjustment(userGuid, id)
      return { plan, serverTime: Date.now() }
    },

    /**
     * 纯规则微调（无需 AI，也不解析自然语言大模型意图）：
     * 支持结构化模式（轻量周 lighter / 常规重排 rebalance / 补进度 catchup）+ 简单中文关键词识别，
     * 产出 compress（缩时保留）/ spill（顺延分摊）/ drop（删减次要任务）多个可对比方案供用户选择。
     */
    async createAdjustment(userGuid: string, body: { reason?: string; days?: number; mode?: 'lighter' | 'rebalance' | 'catchup'; from?: string; to?: string }) {
      const activeRow = await db.plan.findFirst({ where: { userGuid, status: 'active' }, orderBy: { version: 'desc' } })
      if (!activeRow) throw new ApiError(400, 'PLAN_NOT_FOUND', '当前没有已生效的计划，请先确认一份计划')

      const [profileRow, allItems] = await Promise.all([
        db.userProfile.findUnique({ where: { userGuid } }),
        db.planItem.findMany({ where: { planId: activeRow.id }, orderBy: [{ planDate: 'asc' }, { sortOrder: 'asc' }] }),
      ])
      const brief: PlanBrief = profileRow ? loadBriefFromProfileRow(profileRow) : normalizeBrief(null)
      const today = new Date()
      today.setUTCHours(0, 0, 0, 0)
      const todayIso = isoOf(today)
      const planStartIso = dateOnly(activeRow.startDate)
      const planExamIso = dateOnly(activeRow.examDate)
      const lastPlanDay = shiftDateIso(planExamIso, -1)

      let fromIsoStr = body.from && /^\d{4}-\d{2}-\d{2}$/.test(body.from) ? body.from : (todayIso < planStartIso ? planStartIso : todayIso)
      if (fromIsoStr < todayIso) fromIsoStr = todayIso
      if (fromIsoStr > lastPlanDay) throw new ApiError(400, 'ADJUST_WINDOW_PAST', '所选日期已经过了考试日，没有可调整的任务')

      const reason = (body.reason ?? '').trim()
      let mode: 'lighter' | 'rebalance' | 'catchup' = body.mode ?? 'lighter'
      if (!body.mode) {
        if (/补|加量|提前|赶进度|追|多学/.test(reason)) mode = 'catchup'
        else if (/重排|均衡|太挤|分散/.test(reason)) mode = 'rebalance'
      }
      const days = Math.min(21, Math.max(3, Math.round(body.days ?? 7)))
      let toIsoStr = body.to && /^\d{4}-\d{2}-\d{2}$/.test(body.to) ? body.to : shiftDateIso(fromIsoStr, days - 1)
      if (toIsoStr > lastPlanDay) toIsoStr = lastPlanDay
      if (toIsoStr < fromIsoStr) toIsoStr = fromIsoStr

      // 每日常态净空闲（以档案当前课表为准）
      const naturalDailyCap = (dayIso: string) => netAvailableMinutes(brief, new Date(`${dayIso}T00:00:00.000Z`))
      const checkpointIso = activeRow.targetType === '法考' && activeRow.checkpointExamDate ? dateOnly(activeRow.checkpointExamDate) : null

      const domainDays: string[] = []
      for (let d = fromIsoStr; d <= toIsoStr; d = shiftDateIso(d, 1)) domainDays.push(d)

      const beforeAll: WindowSnapshotItem[] = toSnapshotForTemplate(allItems)
      const domainBefore = beforeAll.filter(item => item.planDate >= fromIsoStr && item.planDate <= toIsoStr)
      if (!domainBefore.some(item => item.status === 'pending')) {
        throw new ApiError(400, 'ADJUST_NO_TASKS', '所选时间段内没有可调整的任务，换一个时间段试试')
      }

      // 构建容量表：lighter 把窗口内每天可用容量压到 45%-60%；catchup 适度放宽但不超过真实净空闲
      const capacity = new Map<string, number>()
      for (const dayIso of domainDays) {
        const natural = dayIso === checkpointIso ? 0 : naturalDailyCap(dayIso)
        if (mode === 'lighter') {
          const cut = /加班|请假|生病|出差|满课|有事|聚餐|实习/.test(reason) ? 0.35 : 0.55
          capacity.set(dayIso, Math.max(0, Math.floor((natural * cut) / 15) * 15))
        } else if (mode === 'rebalance') {
          // 均衡重排：把窗口内任务重新分摊，允许把某天过满的任务挪到当天净空闲范围内
          capacity.set(dayIso, natural)
        } else {
          capacity.set(dayIso, natural)
        }
      }

      // spill 的额外 14 天每日剩余净容量：扣除计划里当天已有的未锁定任务分钟数，避免顺延把后面的日子塞爆
      const openMinutesByDay = new Map<string, number>()
      for (const item of beforeAll) {
        if (item.status === 'done' || item.locked) continue
        openMinutesByDay.set(item.planDate, (openMinutesByDay.get(item.planDate) ?? 0) + item.minutes)
      }
      const horizonTo = lastPlanDay
      const dailyCapacity = (dayIso: string) => {
        const natural = dayIso === checkpointIso ? 0 : naturalDailyCap(dayIso)
        const cap = mode === 'lighter' ? Math.floor(natural * 0.85) : natural
        return Math.max(0, cap - (openMinutesByDay.get(dayIso) ?? 0))
      }

      // tiers：薄弱科目给 protect 档，避免被 drop 方案优先删掉
      const weakSubjects = profileRow ? jsonArray(profileRow.weakSubjectsJson).map(String) : []
      const tiers = new Map<number, Tier>()
      for (const item of domainBefore) {
        if (item.locked || item.status === 'done') continue
        const isWeak = weakSubjects.some(w => item.subject.includes(w) || w.includes(item.subject))
        tiers.set(item.id, isWeak ? 'protect' : 'normal')
      }

      const optionsInput: BuildOptionsInput = {
        before: domainBefore,
        windowFrom: fromIsoStr,
        windowTo: toIsoStr,
        examDate: planExamIso,
        capacity,
        dailyCapacity,
        brief,
        horizonTo,
        tiers,
      }

      let options = buildAdjustmentOptions(optionsInput)
      if (mode === 'catchup') {
        // 补进度模式：buildAdjustmentOptions 在容量未缩时可能无方案，用「时段内任务时长向日均增量重分配」
        // 直接从 spill 反向：优先提供把窗口内可压缩空间用满的方案（若容量不变无变化，则给出后移减压方案的对比提示）
        options = buildAdjustmentOptions({ ...optionsInput, capacity: new Map(domainDays.map(d => [d, Math.max(0, Math.round(naturalDailyCap(d) * 0.95))])) })
      }
      if (options.length === 0) {
        throw new ApiError(409, 'ADJUST_NO_CHANGE', mode === 'lighter'
          ? '这段时间的任务已经足够少或都已完成/锁定，不需要再压缩了'
          : '当前排布已经很均衡，没有需要调整的任务；可以选择「这周太忙，帮我减负」')
      }

      // 与 planning/service.ts 的 tightenOptions 对齐：窗口拉伸到覆盖所有变动日期，域外预读项原样保留
      const origFrom = fromIsoStr
      const origTo = toIsoStr
      const inDomain = (item: WindowSnapshotItem) => item.id <= 0 || (item.planDate >= origFrom && item.planDate <= origTo)
      const daysSet = new Set<string>()
      const domainIds = new Set(domainBefore.map(item => item.id))
      for (const option of options) {
        const afterById = new Map(option.after.map(item => [item.id, item]))
        for (const item of domainBefore) {
          const next = afterById.get(item.id)
          if (!next) { daysSet.add(item.planDate); continue }
          if (next.planDate !== item.planDate || next.minutes !== item.minutes || next.title !== item.title || next.subject !== item.subject) {
            daysSet.add(item.planDate)
            daysSet.add(next.planDate)
          }
        }
        for (const item of option.after) {
          if (!domainIds.has(item.id)) daysSet.add(item.planDate)
        }
      }
      const sortedDays = Array.from(daysSet).sort()
      const windowFrom = sortedDays[0] ?? origFrom
      const windowTo = sortedDays[sortedDays.length - 1] ?? origTo

      const windowBefore = beforeAll.filter(item => item.planDate >= windowFrom && item.planDate <= windowTo)
      const cleanOptions = options.map(option => {
        const keptAfter = option.after.filter(item => item.planDate >= windowFrom && item.planDate <= windowTo)
        const afterIds = new Set(keptAfter.map(item => item.id))
        const passed = windowBefore.filter(item => !inDomain(item) && !afterIds.has(item.id))
        const mergedAfter = [...keptAfter, ...passed].sort((a, b) => a.planDate.localeCompare(b.planDate) || a.id - b.id)
        // 剔除调整引擎附带的 profileAfter，保证确认/撤销只改计划项、不改档案
        const { profileAfter: _ignore, ...rest } = option as AdjustmentOption & { profileAfter?: unknown }
        void _ignore
        return { ...rest, after: mergedAfter }
      })

      const recommended = cleanOptions[0]
      const summary = mode === 'lighter'
        ? `给 ${fromIsoStr.slice(5)} ~ ${toIsoStr.slice(5)} 减负（${cleanOptions.length} 种方案）`
        : mode === 'catchup'
          ? `重排 ${fromIsoStr.slice(5)} ~ ${toIsoStr.slice(5)} 任务进度`
          : `均衡重排 ${fromIsoStr.slice(5)} ~ ${toIsoStr.slice(5)} 的任务`

      const payload: Record<string, unknown> = {
        userGuid,
        planId: activeRow.id,
        tier: cleanOptions.length >= 2 || cleanOptions.some(o => o.tier === 'L2') ? 'L2' : 'L1',
        status: 'draft',
        reason: reason.slice(0, 200) || summary,
        summary,
        windowFrom: new Date(`${windowFrom}T00:00:00.000Z`),
        windowTo: new Date(`${windowTo}T00:00:00.000Z`),
        beforeJson: JSON.stringify(windowBefore),
        afterJson: JSON.stringify(recommended.after),
        optionsJson: JSON.stringify(cleanOptions),
        selectedOption: recommended.id,
        fingerprint: windowFingerprint(windowBefore, briefContextHash(brief, dateOnly(activeRow.examDate))),
        profileBeforeJson: null,
        profileAfterJson: null,
        afterFingerprint: null,
        appliedAt: null,
        undoneAt: null,
      }

      const existing = await db.planAdjustment.findFirst({ where: { userGuid, status: 'draft' } })
      let row: any
      if (existing) {
        await db.planAdjustment.updateMany({ where: { id: existing.id }, data: payload })
        row = await db.planAdjustment.findFirst({ where: { id: existing.id } })
      } else {
        row = await db.planAdjustment.create({ data: payload })
      }

      return {
        adjustment: serializeAdjustmentForTemplate(row),
        reply: `${summary}。选一个方案确认后生效，未确认前不会影响你的每日清单。`,
        plan: null,
        route: 'l2' as const,
        serverTime: Date.now(),
      }
    },
  }
}

export const templateService = createTemplateService()
