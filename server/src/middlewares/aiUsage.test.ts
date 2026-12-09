import test from 'node:test'
import assert from 'node:assert/strict'
import { aiUsageMeter } from './aiUsage'
import { currentLlmConfig, currentUsageSummary, recordLlmUsage, type LlmUsageEvent } from '../shared/llm/usage'

const event: LlmUsageEvent = {
  feature: 'interview',
  model: 'fake-model',
  promptTokens: 1,
  completionTokens: 2,
  totalTokens: 3,
  estimated: false,
  source: 'owner',
}

test('计量中间件:把本轮汇总写进响应并落库', async () => {
  let flushed: LlmUsageEvent[] = []
  const ctx: any = { state: { auth: { userGuid: 'u1', deviceId: 7 } }, body: null }
  await aiUsageMeter({ flush: async (_guid, events) => { flushed = events } })(ctx, async () => {
    recordLlmUsage(event)
    ctx.body = { usage: currentUsageSummary() }
  })
  assert.equal(ctx.body.usage.totalTokens, 3)
  assert.equal(flushed.length, 1)
})

test('未登录时直接放行,不开启计量会话', async () => {
  let flushed = false
  const ctx: any = { state: {} }
  await aiUsageMeter({ flush: async () => { flushed = true } })(ctx, async () => {
    assert.equal(currentUsageSummary(), null)
  })
  assert.equal(flushed, false)
})

const byokEvent: LlmUsageEvent = { ...event, source: 'byok' }
const ownerEvent: LlmUsageEvent = { ...event, source: 'owner' }

test('把 ctx.state.aiAccess.llm 传进计量会话', async () => {
  let seen: string | null = null
  const ctx: any = {
    state: {
      auth: { userGuid: 'u1', deviceId: 7 },
      aiAccess: {
        mode: 'byok',
        llm: { baseUrl: 'https://u', apiKey: 'k', model: 'm', timeoutMs: 1, maxTokens: 1, source: 'byok' },
        quota: { balance: 0, cap: 1, checkinReward: 1, checkedInToday: false, welcomeGranted: true },
      },
    },
    body: null,
  }
  await aiUsageMeter({ flush: async () => {} })(ctx, async () => {
    seen = currentLlmConfig()?.source ?? null
  })
  assert.equal(seen, 'byok')
})

test('flush 只对 owner 来源扣额度', async () => {
  const consumed: number[] = []
  const ctx: any = { state: { auth: { userGuid: 'u1', deviceId: 7 } }, body: null }
  await aiUsageMeter({
    flush: async (_guid, events) => { events.forEach(e => { if (e.source === 'owner') consumed.push(e.totalTokens) }) },
  })(ctx, async () => {
    recordLlmUsage(ownerEvent)
    recordLlmUsage(byokEvent)
  })
  assert.deepEqual(consumed, [3])
})
