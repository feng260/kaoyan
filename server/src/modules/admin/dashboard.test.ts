import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDashboard, dashboardWindowStart } from './dashboard'

// 东八区 2026-12-10 10:00
const NOW = new Date('2026-12-10T02:00:00Z')
const at = (iso: string) => new Date(iso).getTime()
const base = { now: NOW, users: [], sessions: [], usages: [] }
const dates = (n: number) => buildDashboard({ ...base, days: n }).series.map(d => d.date)

test('dashboard buckets events by Asia/Shanghai natural day', () => {
  const result = buildDashboard({
    ...base,
    days: 3,
    users: [
      { createdAt: at('2026-12-09T16:30:00Z') }, // 东八区 12-10 00:30 → 今天
      { createdAt: at('2026-12-09T15:30:00Z') }, // 东八区 12-09 23:30 → 昨天
      { createdAt: at('2026-12-09T16:00:00Z') }, // 东八区 12-10 00:00 整 → 今天
      { createdAt: at('2026-12-07T15:59:59Z') }, // 东八区 12-07 23:59:59 → 窗口外
    ],
  })
  assert.deepEqual(result.series.map(d => d.date), ['2026-12-08', '2026-12-09', '2026-12-10'])
  assert.deepEqual(result.series.map(d => d.newUsers), [0, 1, 2])
  assert.equal(result.totals.newUsers, 3)
})

test('dashboard counts distinct active users and sums focus minutes per day', () => {
  const result = buildDashboard({
    ...base,
    days: 2,
    sessions: [
      { userGuid: 'u1', startedAt: at('2026-12-10T01:00:00Z'), durationMin: 25 },
      { userGuid: 'u1', startedAt: at('2026-12-10T02:00:00Z'), durationMin: 30 },
      { userGuid: 'u2', startedAt: at('2026-12-10T03:00:00Z'), durationMin: 20 },
      { userGuid: 'u2', startedAt: at('2026-12-09T12:00:00Z'), durationMin: 40 },
      { userGuid: 'u3', startedAt: at('2026-12-08T12:00:00Z'), durationMin: 60 }, // 窗口外
    ],
  })
  const [d9, d10] = result.series
  assert.equal(d9.date, '2026-12-09')
  assert.equal(d10.date, '2026-12-10')
  assert.equal(d9.activeUsers, 1)
  assert.equal(d9.focusMinutes, 40)
  assert.equal(d10.activeUsers, 2)
  assert.equal(d10.focusMinutes, 75)
  assert.equal(result.totals.activeUsers, 2) // 窗口内按人去重
  assert.equal(result.totals.focusMinutes, 115)
})

test('dashboard sums AI tokens and call counts per day', () => {
  const result = buildDashboard({
    ...base,
    days: 2,
    usages: [
      { createdAt: new Date('2026-12-10T00:00:00Z'), totalTokens: 1000 }, // 东八区 12-10 08:00
      { createdAt: new Date('2026-12-10T01:00:00Z'), totalTokens: 500 },
      { createdAt: new Date('2026-12-09T02:00:00Z'), totalTokens: 200 }, // 东八区 12-09 10:00
    ],
  })
  const [d9, d10] = result.series
  assert.equal(d9.aiTokens, 200)
  assert.equal(d9.aiCalls, 1)
  assert.equal(d10.aiTokens, 1500)
  assert.equal(d10.aiCalls, 2)
  assert.equal(result.totals.aiTokens, 1700)
  assert.equal(result.totals.aiCalls, 3)
})

test('dashboard clamps days and zero-fills the series', () => {
  const wide = buildDashboard({ ...base, days: 500 })
  assert.equal(wide.days, 90)
  assert.equal(wide.series.length, 90)

  const fallback = buildDashboard({ ...base, days: Number.NaN })
  assert.equal(fallback.days, 30)
  assert.equal(fallback.series.length, 30)
  assert.ok(fallback.series.every(d =>
    d.newUsers === 0 && d.activeUsers === 0 && d.focusMinutes === 0 && d.aiTokens === 0 && d.aiCalls === 0))
})

test('dashboardWindowStart is Shanghai midnight of the first day', () => {
  assert.equal(dashboardWindowStart(NOW, 3).toISOString(), '2026-12-07T16:00:00.000Z')
  assert.equal(dates(1)[0], '2026-12-10')
})