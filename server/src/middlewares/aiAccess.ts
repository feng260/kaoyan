import { Context, Next } from 'koa'
import { ApiError } from './error'
import { env } from '../config/env'
import { isOwnerBudgetExhausted, isQuotaBlocked, type QuotaView } from '../modules/ai/quota'
import type { ResolvedLlmConfig } from '../shared/llm/usage'

export type AiAccess = {
  mode: 'owner' | 'byok'
  llm: ResolvedLlmConfig
  quota: QuotaView
}

declare module 'koa' {
  interface DefaultState {
    aiAccess?: AiAccess
  }
}

export type AiAccessDeps = {
  resolveAccess?: (userGuid: string, utcOffsetMinutes: number) => Promise<AiAccess>
  /** 站长模型当月已用 token;单测注入内存桩,不连库 */
  ownerMonthlyTokens?: () => Promise<number>
}

/**
 * 灰度开关与 env.ai.quotaEnabled 同源(同一个 AI_QUOTA_ENABLED),但每次请求重读:
 * env 是启动时的快照,进程内无法切换;生产只在部署时注入该变量,两种读法行为一致。
 */
const quotaEnabled = (): boolean => (process.env.AI_QUOTA_ENABLED ?? 'false') === 'true'

/**
 * AI 入口的准入闸门:解析本次用哪套模型配置,并在个人额度耗尽或站长月度预算到线时拦截。
 * 必须注册在 requireAuth 之后、aiUsageMeter 之前。
 *
 * 在途不复查(产品口径):只在请求入口检查一次;入口有余额/预算就放行,任务执行期间即使消耗
 * 超过余额也照常跑完(同步生成与后台 jobs 生成都一样),结束后扣减封底为 0,允许这一单超支。
 */
export function aiAccessGate(deps: AiAccessDeps = {}) {
  return async (ctx: Context, next: Next) => {
    const userGuid = ctx.state.auth?.userGuid
    if (!userGuid) {
      await next()
      return
    }
    const resolve = deps.resolveAccess ?? defaultResolveAccess
    const { normalizeUtcOffset } = await import('../modules/usage/service')
    const offset = normalizeUtcOffset(ctx.query.utcOffsetMinutes)
    const access = await resolve(userGuid, offset)
    ctx.state.aiAccess = access
    if (isQuotaBlocked(access.mode, access.quota.balance, quotaEnabled())) {
      throw new ApiError(402, 'AI_QUOTA_EXCEEDED', '免费额度已用完，请在 AI 设置中填写自己的 API Key 继续使用', {
        quota: access.quota,
      })
    }
    // 站长月度硬预算:只查/只拦 owner,BYOK 不受影响;只在请求入口查,在途任务不复查
    if (access.mode === 'owner') {
      const used = await (deps.ownerMonthlyTokens ?? defaultOwnerMonthlyTokens)()
      const limit = env.ai.ownerMonthlyTokenLimit
      if (isOwnerBudgetExhausted(access.mode, used, limit)) {
        throw new ApiError(402, 'AI_OWNER_BUDGET_EXHAUSTED', '本月免费体验额度已用完，请在 AI 设置中填写自己的 API Key 继续使用', {
          quota: access.quota,
          budget: { usedTokens: used, limitTokens: limit },
        })
      }
    }
    await next()
  }
}

/** 生产默认解析:与 /ai/config 共用同一套解析逻辑 */
async function defaultResolveAccess(userGuid: string, utcOffsetMinutes = 480): Promise<AiAccess> {
  const { aiService } = await import('../modules/ai/service')
  return aiService.resolveAccess(userGuid, utcOffsetMinutes)
}

/** 生产默认的月度用量:动态引入避开中间件与 usage 模块的静态依赖 */
async function defaultOwnerMonthlyTokens(): Promise<number> {
  const { getOwnerMonthlyTokens } = await import('../modules/usage/service')
  return getOwnerMonthlyTokens()
}