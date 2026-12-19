export type AiMode = 'owner' | 'byok'

export type QuotaView = {
  balance: number
  cap: number
  checkinReward: number
  checkedInToday: boolean
  welcomeGranted: boolean
}

/** 客户端时区偏移下的自然日序号(东八区 00:30 属于当天) */
export function epochDayForOffset(now: Date, offsetMinutes: number): number {
  return Math.floor((now.getTime() + offsetMinutes * 60_000) / 86_400_000)
}

/** 签到发放量:奖励与剩余容量的较小值,已封顶发 0 */
export function computeCheckinGrant(balance: number, reward: number, cap: number): number {
  return Math.max(0, Math.min(reward, cap - balance))
}

/** 是否拦截:只有「用站长模型 + 余额耗尽 + 灰度已开」才拦 */
export function isQuotaBlocked(mode: AiMode, balance: number, quotaEnabled: boolean): boolean {
  return mode === 'owner' && quotaEnabled && balance <= 0
}

/** 站长月度预算到线:只拦 owner;limit = 0 视为本月预算为 0(全站只允许 BYOK) */
export function isOwnerBudgetExhausted(mode: AiMode, monthlyTokens: number, limit: number): boolean {
  return mode === 'owner' && monthlyTokens >= limit
}

export function quotaView(input: QuotaView): QuotaView {
  return {
    balance: input.balance,
    cap: input.cap,
    checkinReward: input.checkinReward,
    checkedInToday: input.checkedInToday,
    welcomeGranted: input.welcomeGranted,
  }
}