import test from 'node:test'
import assert from 'node:assert/strict'
import { aiAccessGate, type AiAccess } from './aiAccess'

const quota = (balance: number) => ({
  balance, cap: 5_000_000, checkinReward: 500_000, checkedInToday: false, welcomeGranted: true,
})

const ownerAccess = (balance: number): AiAccess => ({
  mode: 'owner',
  llm: { baseUrl: 'https://fake.local', apiKey: 'k', model: 'm', timeoutMs: 1000, maxTokens: 100, source: 'owner' },
  quota: quota(balance),
})

test('未登录直接放行', async () => {
  let resolved = false
  const ctx: any = { state: {} }
  await aiAccessGate({ resolveAccess: async () => { resolved = true; return ownerAccess(0) } })(ctx, async () => {})
  assert.equal(resolved, false)
})

test('余额耗尽且灰度已开:抛 402 AI_QUOTA_EXCEEDED 并带 quota', async () => {
  process.env.AI_QUOTA_ENABLED = 'true'
  const { aiAccessGate: gate } = await import('./aiAccess')
  // 闸门会读 ctx.query.utcOffsetMinutes 归一化时区偏移(koa 真环境下 query 恒存在)
  const ctx: any = { state: { auth: { userGuid: 'u1', deviceId: 1 } }, query: {} }
  await assert.rejects(
    () => gate({ resolveAccess: async () => ownerAccess(0) })(ctx, async () => {}),
    (err: any) => err.code === 'AI_QUOTA_EXCEEDED' && err.status === 402 && err.details.quota.balance === 0,
  )
  process.env.AI_QUOTA_ENABLED = 'false'
})

test('灰度关闭:余额为 0 也放行', async () => {
  process.env.AI_QUOTA_ENABLED = 'false'
  const { aiAccessGate: gate } = await import('./aiAccess')
  let called = false
  // 闸门会读 ctx.query.utcOffsetMinutes 归一化时区偏移(koa 真环境下 query 恒存在)
  const ctx: any = { state: { auth: { userGuid: 'u1', deviceId: 1 } }, query: {} }
  await gate({ resolveAccess: async () => ownerAccess(0) })(ctx, async () => { called = true })
  assert.equal(called, true)
})

test('BYOK 模式:余额为 0 也放行', async () => {
  process.env.AI_QUOTA_ENABLED = 'true'
  const { aiAccessGate: gate } = await import('./aiAccess')
  let called = false
  // 闸门会读 ctx.query.utcOffsetMinutes 归一化时区偏移(koa 真环境下 query 恒存在)
  const ctx: any = { state: { auth: { userGuid: 'u1', deviceId: 1 } }, query: {} }
  await gate({
    resolveAccess: async () => ({ ...ownerAccess(0), mode: 'byok', llm: { ...ownerAccess(0).llm, source: 'byok' } }),
  })(ctx, async () => { called = true })
  assert.equal(called, true)
  process.env.AI_QUOTA_ENABLED = 'false'
})

test('放行时把解析结果写进 ctx.state.aiAccess', async () => {
  const { aiAccessGate: gate } = await import('./aiAccess')
  // 闸门会读 ctx.query.utcOffsetMinutes 归一化时区偏移(koa 真环境下 query 恒存在)
  const ctx: any = { state: { auth: { userGuid: 'u1', deviceId: 1 } }, query: {} }
  await gate({ resolveAccess: async () => ownerAccess(1_000) })(ctx, async () => {})
  assert.equal(ctx.state.aiAccess.mode, 'owner')
  assert.equal(ctx.state.aiAccess.quota.balance, 1_000)
})