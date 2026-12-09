import { Context, Next } from 'koa'
import { runWithAiUsage, type LlmUsageEvent, type RunWithAiUsageOptions } from '../shared/llm/usage'
import { aiAlert } from '../modules/usage/aiAlert'
import { prisma } from '../shared/prisma'

/**
 * AI 请求级计量:处理期间所有 chatComplete 调用记入本轮会话,请求结束后一次落库,
 * 并按「站长模型」部分的实际 token 扣减额度。
 * 必须注册在 requireAuth 与 aiAccessGate 之后;落库或扣减失败只告警,不改变请求结果。
 */
export function aiUsageMeter(options: RunWithAiUsageOptions = {}) {
  return async (ctx: Context, next: Next) => {
    const userGuid = ctx.state.auth?.userGuid
    if (!userGuid) {
      await next()
      return
    }
    const flush = options.flush ?? createQuotaFlush()
    try {
      await runWithAiUsage(userGuid, next, { ...options, flush, llm: ctx.state.aiAccess?.llm })
    } finally {
      void aiAlert.checkDailyTokenAlert()
    }
  }
}

/** 落库 + 扣额度;调用方(runWithAiUsage)已保证失败只告警 */
export function createQuotaFlush() {
  return async (userGuid: string, events: LlmUsageEvent[]): Promise<void> => {
    await prisma.llmUsage.createMany({
      data: events.map(event => ({ userGuid, ...event })),
    })
    const ownerTokens = events
      .filter(event => event.source === 'owner')
      .reduce((sum, event) => sum + event.totalTokens, 0)
    if (ownerTokens > 0) {
      const { aiService } = await import('../modules/ai/service')
      await aiService.consumeQuota(userGuid, ownerTokens, events[0]?.feature ?? 'ai')
    }
  }
}
