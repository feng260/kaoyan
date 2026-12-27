/**
 * 日期纯工具：统一走 UTC 零点（与 planning 模块 dayStart/toDay 口径一致），避免时区偏移。
 */

export function dayStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
}

export function diffDays(later: Date, earlier: Date): number {
  return Math.round((dayStart(later).getTime() - dayStart(earlier).getTime()) / 86_400_000)
}

export function addDays(date: Date, days: number): Date {
  const d = dayStart(date)
  d.setUTCDate(d.getUTCDate() + days)
  return d
}

export function isoOf(date: Date): string {
  return dayStart(date).toISOString().slice(0, 10)
}

export function fromIso(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`)
}

export function shiftDateIso(iso: string, days: number): string {
  return isoOf(addDays(fromIso(iso), days))
}

export function weekdayOf(date: Date): number {
  const w = dayStart(date).getUTCDay()
  return w === 0 ? 7 : w
}

export { addDays as addUtcDays }
