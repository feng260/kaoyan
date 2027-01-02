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

test('免费额度厂商置顶:有免费额度的排最前并带 freeQuota 标记,自定义永远最后', () => {
  assert.deepEqual(
    BYOK_PROVIDERS.map(p => p.id),
    ['zhipu', 'siliconflow', 'dashscope', 'volcengine', 'deepseek', 'moonshot', 'openai', 'custom'],
  )
  const freeIds = new Set(['zhipu', 'siliconflow', 'dashscope', 'volcengine'])
  for (const provider of BYOK_PROVIDERS) {
    assert.equal(provider.freeQuota, freeIds.has(provider.id), `${provider.id} freeQuota 标记不对`)
  }
})

test('折算基准按线上实测一次完整生成约 20 万 tokens', () => {
  assert.equal(PLAN_GENERATE_ESTIMATE_TOKENS, 200_000)
})