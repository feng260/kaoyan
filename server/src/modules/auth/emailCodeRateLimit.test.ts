import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DATABASE_URL ??= 'mysql://test:test@127.0.0.1:3306/test'
process.env.JWT_SECRET ??= 'test-secret'

import router, { codeCooldown, codeEmailLimit, codeIpLimit } from './routes'

let now = 1_800_000_000_000
const realNow = Date.now
Date.now = () => now

/** 每个用例用独立邮箱和 IP,避开模块级桶的串扰 */
function makeCtx(email: string, ip: string) {
  return {
    ip,
    req: { socket: { remoteAddress: ip } },
    request: { body: { email } },
    status: 200,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    set(key: string, value: string) {
      this.headers[key] = value
    },
  } as any
}

/** 按真实注册顺序跑一遍中间件链,遇到 429 即停 */
async function tap(t: number, email: string, ip: string) {
  now = t
  const ctx = makeCtx(email, ip)
  for (const mw of [codeCooldown, codeEmailLimit, codeIpLimit]) {
    let passed = false
    await mw(ctx, async () => {
      passed = true
    })
    if (!passed) break
  }
  return ctx
}

const base = 1_800_000_000_000

test('/email/code 限流顺序:冷却 → 邮箱小时 → IP 小时', () => {
  const layer = router.stack.find(
    (l: any) => l.methods.includes('POST') && l.path === '/api/v1/auth/email/code',
  )
  assert.ok(layer, '路由应已注册')
  const [first, second, third] = layer.stack
  assert.equal(first, codeCooldown)
  assert.equal(second, codeEmailLimit)
  assert.equal(third, codeIpLimit)
})

test('60 秒内的连点被冷却拦下,不消耗邮箱小时额度', async () => {
  const email = 'retap@test.com'
  const ip = '198.51.100.1'
  let ctx = await tap(base, email, ip)
  assert.equal(ctx.status, 200, '第 1 次应放行')

  for (const t of [base + 5_000, base + 10_000, base + 15_000]) {
    ctx = await tap(t, email, ip)
    assert.equal(ctx.status, 429, '冷却期内的连点应被拦')
  }

  ctx = await tap(base + 61_000, email, ip)
  assert.equal(ctx.status, 200, '冷却过后的第 2 次发送不应被连点拖累')
  ctx = await tap(base + 122_000, email, ip)
  assert.equal(ctx.status, 200, '第 3 次发送应当放行')

  ctx = await tap(base + 183_000, email, ip)
  assert.equal(ctx.status, 429, '第 4 次发送应命中小时上限')
  assert.match(String((ctx.body as any).message), /1 小时内最多/)
})

test('冷却期返回冷却专属提示,并带 Retry-After', async () => {
  const email = 'cooldown@test.com'
  const ip = '198.51.100.2'
  let ctx = await tap(base, email, ip)
  assert.equal(ctx.status, 200)

  ctx = await tap(base + 30_000, email, ip)
  assert.equal(ctx.status, 429)
  assert.equal((ctx.body as any).message, '刚发过验证码,请 60 秒后再试')
  assert.equal(ctx.headers['Retry-After'], '30')
})

test('小时上限耗尽后提示含上限说明,Retry-After 指向窗口结束', async () => {
  const email = 'hourly@test.com'
  const ip = '198.51.100.3'
  for (const t of [base, base + 61_000, base + 122_000]) {
    const ctx = await tap(t, email, ip)
    assert.equal(ctx.status, 200)
  }
  const ctx = await tap(base + 300_000, email, ip)
  assert.equal(ctx.status, 429)
  assert.equal((ctx.body as any).message, '该邮箱 1 小时内最多获取 3 次验证码,请稍后再试')
  assert.equal(ctx.headers['Retry-After'], String(3600 - 300))
})

test.after(() => {
  Date.now = realNow
})
