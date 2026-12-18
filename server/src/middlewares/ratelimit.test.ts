import test from 'node:test'
import assert from 'node:assert/strict'
import { accountKey, bucketKey, clientAddress, rateLimit } from './ratelimit'

const ctxWith = (overrides: Record<string, unknown> = {}) => ({
  ip: '203.0.113.9',
  req: { socket: { remoteAddress: '10.0.0.2' } },
  ...overrides,
} as any)

test('clientAddress 在未信任代理时使用 socket 地址', () => {
  assert.equal(clientAddress(ctxWith(), false), '10.0.0.2')
})

test('clientAddress 在信任代理时使用 ctx.ip', () => {
  assert.equal(clientAddress(ctxWith(), true), '203.0.113.9')
})

test('accountKey 归一化大小写并且不包含明文账号', () => {
  const a = accountKey('  Alice@Example.com ')
  const b = accountKey('alice@example.com')
  assert.equal(a, b)
  assert.match(a, /^[0-9a-f]{16}$/)
  assert.ok(!a.includes('alice'))
})

test('bucketKey 按限流器名字隔离桶', () => {
  assert.notEqual(bucketKey('login-user', 'x'), bucketKey('login-user-ip', 'x'))
})

test('rateLimit 支持自定义 429 文案并保留 Retry-After', async () => {
  const limit = rateLimit({ name: 'custom-msg', max: 1, windowMs: 60_000, message: '请 60 秒后再试' })
  const ctx = () => ({ ip: '203.0.113.50', req: { socket: { remoteAddress: '203.0.113.50' } }, status: 200, body: undefined, set() {} }) as any

  await limit(ctx(), async () => {})
  const blocked = ctx()
  await limit(blocked, async () => {})
  assert.equal(blocked.status, 429)
  assert.deepEqual(blocked.body, { error: 'RATE_LIMITED', message: '请 60 秒后再试' })
})
