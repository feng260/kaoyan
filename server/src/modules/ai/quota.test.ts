import test from 'node:test'
import assert from 'node:assert/strict'
import { computeCheckinGrant, epochDayForOffset, isOwnerBudgetExhausted, isQuotaBlocked, quotaView } from './quota'

test('epochDay:东八区 00:30 属于当天,跨日边界正确', () => {
  // 2026-12-09T16:30Z = 东八区 2026-12-10 00:30
  const now = new Date('2026-12-09T16:30:00Z')
  assert.equal(epochDayForOffset(now, 480), epochDayForOffset(new Date('2026-12-10T10:00:00Z'), 480))
  // 同一时刻在 UTC 口径下仍是 12-09
  assert.equal(epochDayForOffset(now, 0), epochDayForOffset(new Date('2026-12-09T10:00:00Z'), 0))
})

test('签到发放:取奖励与剩余容量的较小值,已封顶发 0', () => {
  assert.equal(computeCheckinGrant(0, 500_000, 5_000_000), 500_000)
  assert.equal(computeCheckinGrant(4_800_000, 500_000, 5_000_000), 200_000)
  assert.equal(computeCheckinGrant(5_000_000, 500_000, 5_000_000), 0)
  assert.equal(computeCheckinGrant(9_000_000, 500_000, 5_000_000), 0)
  // 签到关闭(reward=0):任何余额都发 0
  assert.equal(computeCheckinGrant(0, 0, 5_000_000), 0)
})

test('站长月度预算:只有 owner 到线才拦,limit=0 视为预算为 0', () => {
  assert.equal(isOwnerBudgetExhausted('owner', 9_999, 10_000), false)
  assert.equal(isOwnerBudgetExhausted('owner', 10_000, 10_000), true)
  assert.equal(isOwnerBudgetExhausted('owner', 10_001, 10_000), true)
  assert.equal(isOwnerBudgetExhausted('owner', 0, 0), true)
  assert.equal(isOwnerBudgetExhausted('byok', 10_000, 10_000), false)
  assert.equal(isOwnerBudgetExhausted('byok', 999_999_999, 0), false)
})

test('拦截判定:BYOK 永不拦,灰度关闭不拦,余额为 0 才拦', () => {
  assert.equal(isQuotaBlocked('owner', 0, true), true)
  assert.equal(isQuotaBlocked('owner', 1, true), false)
  assert.equal(isQuotaBlocked('owner', 0, false), false)
  assert.equal(isQuotaBlocked('byok', 0, true), false)
})

test('quotaView 原样透传并保持字段顺序契约', () => {
  const view = quotaView({ balance: 1, cap: 2, checkinReward: 3, checkedInToday: true, welcomeGranted: false })
  assert.deepEqual(view, { balance: 1, cap: 2, checkinReward: 3, checkedInToday: true, welcomeGranted: false })
})