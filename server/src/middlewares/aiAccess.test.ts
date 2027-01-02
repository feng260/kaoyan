import test from 'node:test'
import assert from 'node:assert/strict'
import type { AiAccess } from './aiAccess'

process.env.DATABASE_URL ??= 'mysql://test:test@127.0.0.1:3306/test'
process.env.JWT_SECRET ??= 'test-secret'

const quota = (balance: number) => ({
  balance, cap: 5_000_000, checkinReward: 0, checkedInToday: false, welcomeGranted: true,
})

const ownerAccess = (balance: number): AiAccess => ({
  mode: 'owner',
  llm: { baseUrl: 'https://fake.local', apiKey: 'k', model: 'm', timeoutMs: 1000, maxTokens: 100, source: 'owner' },
  quota: quota(balance),
})

const byokAccess = (): AiAccess => ({
  ...ownerAccess(0),
  mode: 'byok',
  llm: { ...ownerAccess(0).llm, source: 'byok' },
})

async function load() {
  const { aiAccessGate } = await import('./aiAccess')
  const { env } = await import('../config/env')
  return { gate: aiAccessGate, env }
}

/** 闸门会读 ctx.query.utcOffsetMinutes 归一化时区偏移(koa 真环境下 query 恒存在) */
function ctxFor(): any {
  return { state: { auth: { userGuid: 'u1', deviceId: 1 } }, query: {} }
}

async function withQuotaFlag(value: boolean, fn: () => Promise<void>) {
  const prev = process.env.AI_QUOTA_ENABLED
  process.env.AI_QUOTA_ENABLED = value ? 'true' : 'false'
  try {
    await fn()
  } finally {
    if (prev === undefined) delete process.env.AI_QUOTA_ENABLED
    else process.env.AI_QUOTA_ENABLED = prev
  }
}

test('未登录直接放行', async () => {
  const { gate } = await load()
  let resolved = false
  const ctx: any = { state: {} }
  await gate({ resolveAccess: async () => { resolved = true; return ownerAccess(0) } })(ctx, async () => {})
  assert.equal(resolved, false)
})

test('余额耗尽且灰度已开:抛 402 AI_QUOTA_EXCEEDED、带 quota 与新文案', async () => {
  await withQuotaFlag(true, async () => {
    const { gate } = await load()
    const ctx = ctxFor()
    await assert.rejects(
      () => gate({ resolveAccess: async () => ownerAccess(0), ownerMonthlyTokens: async () => 0 })(ctx, async () => {}),
      (err: any) =>
        err.code === 'AI_QUOTA_EXCEEDED' && err.status === 402 &&
        err.message === '免费额度已用完，请在 AI 设置中填写自己的 API Key 继续使用' &&
        err.details.quota.balance === 0,
    )
  })
})

test('灰度关闭:余额为 0 也放行', async () => {
  await withQuotaFlag(false, async () => {
    const { gate } = await load()
    let called = false
    const ctx = ctxFor()
    await gate({ resolveAccess: async () => ownerAccess(0), ownerMonthlyTokens: async () => 0 })(ctx, async () => { called = true })
    assert.equal(called, true)
  })
})

test('BYOK 模式:余额为 0 也放行,且不查月度用量', async () => {
  await withQuotaFlag(true, async () => {
    const { gate } = await load()
    let called = false
    let budgetQueried = false
    const ctx = ctxFor()
    await gate({
      resolveAccess: async () => byokAccess(),
      ownerMonthlyTokens: async () => { budgetQueried = true; return Number.MAX_SAFE_INTEGER },
    })(ctx, async () => { called = true })
    assert.equal(called, true)
    assert.equal(budgetQueried, false)
  })
})

test('放行时把解析结果写进 ctx.state.aiAccess', async () => {
  const { gate } = await load()
  const ctx = ctxFor()
  await gate({ resolveAccess: async () => ownerAccess(1_000), ownerMonthlyTokens: async () => 0 })(ctx, async () => {})
  assert.equal(ctx.state.aiAccess.mode, 'owner')
  assert.equal(ctx.state.aiAccess.quota.balance, 1_000)
})

test('站长月度预算到线:抛 402 AI_OWNER_BUDGET_EXHAUSTED,带约定文案与预算明细', async () => {
  await withQuotaFlag(false, async () => {
    const { gate, env } = await load()
    const prev = env.ai.ownerMonthlyTokenLimit
    env.ai.ownerMonthlyTokenLimit = 10_000
    try {
      const ctx = ctxFor()
      await assert.rejects(
        () => gate({ resolveAccess: async () => ownerAccess(500_000), ownerMonthlyTokens: async () => 10_000 })(ctx, async () => {}),
        (err: any) =>
          err.code === 'AI_OWNER_BUDGET_EXHAUSTED' && err.status === 402 &&
          err.message === '本月免费体验额度已用完，请在 AI 设置中填写自己的 API Key 继续使用' &&
          err.details.quota.balance === 500_000 &&
          err.details.budget.usedTokens === 10_000 && err.details.budget.limitTokens === 10_000,
      )
    } finally {
      env.ai.ownerMonthlyTokenLimit = prev
    }
  })
})

test('站长月度预算未到线:owner 放行', async () => {
  const { gate, env } = await load()
  const prev = env.ai.ownerMonthlyTokenLimit
  env.ai.ownerMonthlyTokenLimit = 10_000
  try {
    let called = false
    const ctx = ctxFor()
    await gate({ resolveAccess: async () => ownerAccess(500_000), ownerMonthlyTokens: async () => 9_999 })(ctx, async () => { called = true })
    assert.equal(called, true)
  } finally {
    env.ai.ownerMonthlyTokenLimit = prev
  }
})

test('月度上限为 0:用量为 0 也拦 owner(预算为 0,只允许 BYOK)', async () => {
  const { gate, env } = await load()
  const prev = env.ai.ownerMonthlyTokenLimit
  env.ai.ownerMonthlyTokenLimit = 0
  try {
    const ctx = ctxFor()
    await assert.rejects(
      () => gate({ resolveAccess: async () => ownerAccess(500_000), ownerMonthlyTokens: async () => 0 })(ctx, async () => {}),
      (err: any) => err.code === 'AI_OWNER_BUDGET_EXHAUSTED',
    )
  } finally {
    env.ai.ownerMonthlyTokenLimit = prev
  }
})

test('预算超线不拦 BYOK:放行且一次都不查用量', async () => {
  const { gate, env } = await load()
  const prev = env.ai.ownerMonthlyTokenLimit
  env.ai.ownerMonthlyTokenLimit = 10
  try {
    let called = false
    let budgetQueried = false
    const ctx = ctxFor()
    await gate({
      resolveAccess: async () => byokAccess(),
      ownerMonthlyTokens: async () => { budgetQueried = true; return 999_999_999 },
    })(ctx, async () => { called = true })
    assert.equal(called, true)
    assert.equal(budgetQueried, false)
  } finally {
    env.ai.ownerMonthlyTokenLimit = prev
  }
})

test('在途不复查:放行后下游把用量推过线,请求照常走完且只查一次用量', async () => {
  const { gate, env } = await load()
  const prev = env.ai.ownerMonthlyTokenLimit
  env.ai.ownerMonthlyTokenLimit = 10_000
  try {
    let used = 9_999
    let queries = 0
    let finished = false
    const ctx = ctxFor()
    await gate({
      resolveAccess: async () => ownerAccess(500_000),
      ownerMonthlyTokens: async () => { queries += 1; return used },
    })(ctx, async () => {
      // 模拟请求执行期间别的并发请求/在途任务把当月用量推过上限
      used = 50_000
      finished = true
    })
    assert.equal(finished, true)
    assert.equal(queries, 1)
  } finally {
    env.ai.ownerMonthlyTokenLimit = prev
  }
})

test('个人额度耗尽优先于月度预算报错', async () => {
  await withQuotaFlag(true, async () => {
    const { gate, env } = await load()
    const prev = env.ai.ownerMonthlyTokenLimit
    env.ai.ownerMonthlyTokenLimit = 0
    try {
      const ctx = ctxFor()
      await assert.rejects(
        () => gate({ resolveAccess: async () => ownerAccess(0), ownerMonthlyTokens: async () => 0 })(ctx, async () => {}),
        (err: any) => err.code === 'AI_QUOTA_EXCEEDED',
      )
    } finally {
      env.ai.ownerMonthlyTokenLimit = prev
    }
  })
})
test('个人额度在途不复查:入口有余额就放行,生成中余额耗尽也不中断(可超支)', async () => {
  await withQuotaFlag(true, async () => {
    const { gate } = await load()
    let balance = 1_000
    let resolveCalls = 0
    let finished = false
    const ctx = ctxFor()
    await gate({
      resolveAccess: async () => { resolveCalls += 1; return ownerAccess(balance) },
      ownerMonthlyTokens: async () => 0,
    })(ctx, async () => {
      // 在途生成一次消耗十几万,入口余额只有 1000;中途扣成 0 也不会被再次拦下
      balance = 0
      assert.equal(ctx.state.aiAccess.quota.balance, 1_000)
      finished = true
    })
    assert.equal(finished, true)
    assert.equal(resolveCalls, 1)
  })
})
