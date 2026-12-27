import { normalizeBrief, type PlanBrief } from '../planning/document'
import { diffSnapshots, type WindowSnapshotItem } from '../planning/adjust'

/**
 * 模板模块自包含的快照/序列化辅助函数。
 * 与 planning/service.ts 内部同名私有函数保持逐字段一致（因为这些私有函数未对外 export，
 * 而确认草稿/调整单指纹校验要求键集合与值完全一致）。
 * 只依赖 planning 纯函数，绝不调用任何 AI 模块。
 */

export function jsonArray(value: unknown): any[] {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string' || !value.trim()) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function jsonObject(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function jsonList<T>(value: unknown): T[] {
  return jsonArray(value) as T[]
}

export function dateOnly(value: Date | string): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

export function ms(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const n = value instanceof Date ? value.getTime() : Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

export function profileSnapshotForTemplate(row: any): string {
  return JSON.stringify({
    targetType: row.targetType, examDate: dateOnly(row.examDate), dailyMinutes: row.dailyMinutes,
    studyWindows: jsonArray(row.studyWindowsJson), foundation: row.foundation,
    weakSubjects: jsonArray(row.weakSubjectsJson), brief: jsonObject(row.briefJson),
    ...(row.checkpointExamDate ? { checkpointExamDate: dateOnly(row.checkpointExamDate) } : {}),
    ...(row.checkpointExamLabel ? { checkpointExamLabel: row.checkpointExamLabel } : {}),
  })
}

export async function progressSnapshotForTemplate(db: any, userGuid: string): Promise<string> {
  const active = await db.plan.findFirst({ where: { userGuid, status: 'active' }, orderBy: { version: 'desc' } })
  if (!active) return JSON.stringify({ planId: null, completed: [] })
  const items = await db.planItem.findMany({ where: { planId: active.id }, orderBy: { id: 'asc' } })
  return JSON.stringify({ planId: active.id, completed: items.filter((item: any) => item.status === 'done').map((item: any) => item.id) })
}

export function toSnapshotForTemplate(items: any[]): WindowSnapshotItem[] {
  return items.map(row => ({
    id: Number(row.id), subject: String(row.subject ?? ''), title: String(row.title ?? ''),
    planDate: dateOnly(row.planDate), minutes: Number(row.minutes ?? 0), status: String(row.status ?? 'pending'),
    locked: row.locked === true,
    startTime: row.startTime ?? null,
    slot: row.slot ?? null,
    priority: Number(row.priority ?? 0),
    sortOrder: Number(row.sortOrder ?? 0),
    chapterId: row.chapterId ?? null,
    chapterTitle: row.chapter ?? null,
    chapterKind: (row.chapterKind ?? null) as 'learn' | 'practice' | 'review' | null,
    mastered: row.mastered === true,
    cadence: (row.cadence ?? null) as 'weekly' | 'mock' | 'selftest' | null,
  }))
}

export function loadBriefFromProfileRow(row: any): PlanBrief {
  const raw = jsonObject(row?.briefJson)
  return raw ? normalizeBrief(raw) : normalizeBrief(null)
}

export function serializeAdjustmentForTemplate(row: any) {
  const before = jsonList<WindowSnapshotItem>(row.beforeJson)
  const after = jsonList<WindowSnapshotItem>(row.afterJson)
  const storedOptions = jsonList<any>(row.optionsJson)
  return {
    id: Number(row.id),
    planId: Number(row.planId),
    tier: String(row.tier ?? ''),
    status: String(row.status ?? ''),
    reason: row.reason ?? null,
    summary: row.summary ?? null,
    windowFrom: dateOnly(row.windowFrom),
    windowTo: dateOnly(row.windowTo),
    changes: storedOptions.find(option => option.id === row.selectedOption)?.changes
      ?? storedOptions[0]?.changes
      ?? diffSnapshots(before, after),
    options: storedOptions.length >= 2
      ? storedOptions.map(option => ({
          id: String(option.id ?? ''),
          label: String(option.label ?? ''),
          summary: String(option.summary ?? ''),
          tier: String(option.tier ?? ''),
          impact: option.impact && typeof option.impact === 'object' ? option.impact : {},
          changes: Array.isArray(option.changes) ? option.changes : [],
        }))
      : null,
    selectedOption: row.selectedOption ?? null,
    createdAt: ms(row.createdAt),
    appliedAt: ms(row.appliedAt),
  }
}
