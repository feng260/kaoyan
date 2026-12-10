/**
 * 管理端数据看板聚合(纯函数):按 Asia/Shanghai 自然日分桶。
 * 路由负责按 dashboardWindowStart 预取区间数据,这里只做分桶与汇总。
 */

const DAY_MS = 86_400_000
const SHANGHAI_OFFSET_MS = 8 * 60 * 60_000

export type DashboardDay = {
  date: string // YYYY-MM-DD(东八区)
  newUsers: number
  activeUsers: number
  focusMinutes: number
  aiTokens: number
  aiCalls: number
}

export type Dashboard = {
  days: number
  series: DashboardDay[]
  totals: {
    newUsers: number
    activeUsers: number
    focusMinutes: number
    aiTokens: number
    aiCalls: number
  }
}

export type DashboardInput = {
  now: Date
  days: number
  users: Array<{ createdAt: number }>
  sessions: Array<{ userGuid: string; startedAt: number; durationMin: number }>
  usages: Array<{ createdAt: Date; totalTokens: number }>
}

export function clampDashboardDays(raw: number): number {
  if (!Number.isFinite(raw)) return 30
  return Math.min(90, Math.max(1, Math.trunc(raw)))
}

/** 时间戳对应的东八区自然日 key(YYYY-MM-DD) */
function dayKey(ms: number): string {
  return new Date(ms + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10)
}

/** 东八区自然日 key 的 0 点(以「平移后的 UTC 时刻」表示,便于做日期加减) */
function dayAnchor(key: string): number {
  return Date.parse(key + 'T00:00:00.000Z')
}

/** 窗口第一天的东八区 0 点对应的真实 UTC 时刻,供路由预过滤 */
export function dashboardWindowStart(now: Date, days: number): Date {
  const clamped = clampDashboardDays(days)
  const today = dayAnchor(dayKey(now.getTime()))
  return new Date(today - (clamped - 1) * DAY_MS - SHANGHAI_OFFSET_MS)
}

export function buildDashboard(input: DashboardInput): Dashboard {
  const days = clampDashboardDays(input.days)
  const today = dayAnchor(dayKey(input.now.getTime()))
  const dates: string[] = []
  for (let i = days - 1; i >= 0; i--) {
    dates.push(new Date(today - i * DAY_MS).toISOString().slice(0, 10))
  }
  const index = new Map(dates.map((date, i) => [date, i]))
  const series: DashboardDay[] = dates.map(date => ({
    date, newUsers: 0, activeUsers: 0, focusMinutes: 0, aiTokens: 0, aiCalls: 0,
  }))
  const activeByDay = dates.map(() => new Set<string>())
  const activeOverall = new Set<string>()

  for (const user of input.users) {
    const i = index.get(dayKey(user.createdAt))
    if (i !== undefined) series[i].newUsers++
  }
  for (const session of input.sessions) {
    const i = index.get(dayKey(session.startedAt))
    if (i === undefined) continue
    series[i].focusMinutes += session.durationMin
    activeByDay[i].add(session.userGuid)
    activeOverall.add(session.userGuid)
  }
  for (const usage of input.usages) {
    const i = index.get(dayKey(usage.createdAt.getTime()))
    if (i === undefined) continue
    series[i].aiTokens += usage.totalTokens
    series[i].aiCalls++
  }
  series.forEach((day, i) => { day.activeUsers = activeByDay[i].size })

  return {
    days,
    series,
    totals: {
      newUsers: series.reduce((sum, d) => sum + d.newUsers, 0),
      activeUsers: activeOverall.size,
      focusMinutes: series.reduce((sum, d) => sum + d.focusMinutes, 0),
      aiTokens: series.reduce((sum, d) => sum + d.aiTokens, 0),
      aiCalls: series.reduce((sum, d) => sum + d.aiCalls, 0),
    },
  }
}