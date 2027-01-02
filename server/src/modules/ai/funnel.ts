import { prisma } from '../../shared/prisma'

export type FunnelEventName = 'settings_view' | 'key_save_ok' | 'key_save_fail'

export type FunnelEventRow = {
  userGuid: string
  event: string
}

export type FunnelSummary = {
  settingsViewUsers: number
  saveAttemptUsers: number
  saveOkUsers: number
  byokSuccessRate: number | null
  keyStallRate: number | null
}

/**
 * 四个数里依赖埋点的两个:
 * - BYOK 成功率 = 保存成功人数 ÷ 尝试过保存的人数(按人去重)
 * - Key 卡点率 = 进过 AI 设置但没保存成功的人数 ÷ 进过 AI 设置的人数
 * knownSavedUsers 传 user_llm_keys 里已有验证记录的用户,避免 beta19 之前保存过 Key 的老用户被误算成卡点。
 */
export function summarizeFunnel(
  events: readonly FunnelEventRow[],
  knownSavedUsers: Iterable<string> = [],
): FunnelSummary {
  const views = new Set<string>()
  const okUsers = new Set<string>()
  const failUsers = new Set<string>()
  for (const row of events) {
    if (row.event === 'settings_view') views.add(row.userGuid)
    else if (row.event === 'key_save_ok') okUsers.add(row.userGuid)
    else if (row.event === 'key_save_fail') failUsers.add(row.userGuid)
  }
  const attempts = new Set([...okUsers, ...failUsers])
  const saved = new Set([...okUsers, ...knownSavedUsers])
  let stalled = 0
  for (const userGuid of views) {
    if (!saved.has(userGuid)) stalled += 1
  }
  return {
    settingsViewUsers: views.size,
    saveAttemptUsers: attempts.size,
    saveOkUsers: okUsers.size,
    byokSuccessRate: attempts.size === 0 ? null : okUsers.size / attempts.size,
    keyStallRate: views.size === 0 ? null : stalled / views.size,
  }
}

type FunnelWriter = {
  create: (args: { data: { userGuid: string; event: string; detail: string | null } }) => Promise<unknown>
}

/** 旁路记录:写库失败只告警,绝不影响业务请求(与反馈/用量计量同一口径) */
export async function recordAiFunnelEvent(
  userGuid: string,
  event: FunnelEventName,
  detail?: string,
  writer: FunnelWriter = prisma.aiFunnelEvent,
): Promise<void> {
  try {
    await writer.create({
      data: {
        userGuid,
        event,
        detail: detail === undefined ? null : detail.slice(0, 64),
      },
    })
  } catch (error) {
    console.warn(`[ai-funnel] 记录失败(${event}):${(error as Error).message}`)
  }
}
