import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DATABASE_URL ??= 'mysql://test:test@127.0.0.1:3306/test'
process.env.JWT_SECRET ??= 'test-secret'
// 在 env 模块首次求值前清理/设置:验证「不配时的新默认值」与「显式 0 生效」
delete process.env.AI_WELCOME_TOKENS
delete process.env.AI_OWNER_MONTHLY_TOKEN_LIMIT
process.env.AI_CHECKIN_TOKENS = '0'

async function loadEnvModule() {
  return import('./env')
}

test('AI 额度默认值:welcome 100 万 / checkin 0 / 月上限 2000 万', async () => {
  const { env } = await loadEnvModule()
  assert.equal(env.ai.welcomeTokens, 1_000_000)
  assert.equal(env.ai.checkinTokens, 0)
  assert.equal(env.ai.ownerMonthlyTokenLimit, 20_000_000)
})

test('nonNegativeNumber:允许 0,空串/非法/负数回退默认值', async () => {
  const { nonNegativeNumber } = await loadEnvModule()
  assert.equal(nonNegativeNumber(undefined, 7), 7)
  assert.equal(nonNegativeNumber('', 7), 7)
  assert.equal(nonNegativeNumber('   ', 7), 7)
  assert.equal(nonNegativeNumber('0', 7), 0)
  assert.equal(nonNegativeNumber('123', 7), 123)
  assert.equal(nonNegativeNumber('-1', 7), 7)
  assert.equal(nonNegativeNumber('abc', 7), 7)
})