import test from 'node:test'
import assert from 'node:assert/strict'
import { BYOK_PROVIDERS, PLAN_GENERATE_ESTIMATE_TOKENS } from './providers'

test('预设厂商:id 唯一、地址都是 https、必带推荐模型', () => {
  const ids = BYOK_PROVIDERS.map(p => p.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const provider of BYOK_PROVIDERS) {
    if (provider.id === 'custom') {
      assert.equal(provider.baseUrl, '')
      continue
    }
    assert.ok(provider.baseUrl.startsWith('https://'), `${provider.id} 必须 https`)
    assert.ok(provider.models.length > 0, `${provider.id} 至少给一个推荐模型`)
  }
})

test('折算基准与既有单任务告警阈值同量级', () => {
  assert.equal(PLAN_GENERATE_ESTIMATE_TOKENS, 500_000)
})