import Router from '@koa/router'
import { z } from 'zod'
import { requireAuth } from '../../middlewares/auth'
import { rateLimit } from '../../middlewares/ratelimit'
import { ApiError } from '../../middlewares/error'
import { byokConfigured } from '../../config/env'
import { normalizeUtcOffset } from '../usage/service'
import { aiService } from './service'
import { BYOK_PROVIDERS, PLAN_GENERATE_ESTIMATE_TOKENS } from './providers'
import { recordAiFunnelEvent } from './funnel'

const router = new Router({ prefix: '/api/v1/ai' })

const checkinLimit = rateLimit({
  name: 'ai-checkin', max: 10, windowMs: 60_000,
  key: ctx => ctx.state.auth?.userGuid ?? 'anonymous',
})

const keySchema = z.object({
  baseUrl: z.string().min(8).max(255),
  model: z.string().min(1).max(64),
  apiKey: z.string().min(8).max(512),
})

const toggleSchema = z.object({ enabled: z.boolean() })

/** 当前生效的模式、额度与厂商预设;首次访问顺带补发新手礼包 */
router.get('/config', requireAuth, async ctx => {
  const userGuid = ctx.state.auth!.userGuid
  const offset = normalizeUtcOffset(ctx.query.utcOffsetMinutes)
  const access = await aiService.resolveAccess(userGuid, offset)
  // 「我的」页也会拉 /ai/config 做入口副标题,只有 AI 设置页带 view=settings,才算进了 AI 设置
  if (ctx.query.view === 'settings') void recordAiFunnelEvent(userGuid, 'settings_view')
  ctx.body = {
    mode: access.mode,
    byokAvailable: byokConfigured(),
    byok: await aiService.getKeySummary(userGuid),
    quota: access.quota,
    estimate: { planGenerateTokens: PLAN_GENERATE_ESTIMATE_TOKENS },
    providers: BYOK_PROVIDERS,
    serverTime: Date.now(),
  }
})

/** 每日签到领额度;重复签到不报错 */
router.post('/checkin', requireAuth, checkinLimit, async ctx => {
  const userGuid = ctx.state.auth!.userGuid
  const offset = normalizeUtcOffset(ctx.query.utcOffsetMinutes)
  const result = await aiService.checkin(userGuid, offset)
  ctx.body = { ...result, serverTime: Date.now() }
})

const keyLimit = rateLimit({
  name: 'ai-key', max: 5, windowMs: 15 * 60_000,
  key: ctx => ctx.state.auth?.userGuid ?? 'anonymous',
})

/** 保存自己的 Key:服务端先做 SSRF 校验与一次真实试调,通过才加密落库 */
router.put('/key', requireAuth, keyLimit, async ctx => {
  if (!byokConfigured()) throw new ApiError(503, 'BYOK_NOT_CONFIGURED', '服务端未开启自带 Key 功能')
  const parsed = keySchema.safeParse(ctx.request.body ?? {})
  if (!parsed.success) throw new ApiError(400, 'INVALID_PARAMS', '接口地址、模型名或密钥格式不合法')
  const userGuid = ctx.state.auth!.userGuid
  try {
    await aiService.saveKey(userGuid, parsed.data)
  } catch (error) {
    const detail = error instanceof ApiError
      ? [error.code, (error.details as { code?: string } | undefined)?.code].filter(Boolean).join(':')
      : 'UNKNOWN'
    void recordAiFunnelEvent(userGuid, 'key_save_fail', detail)
    throw error
  }
  void recordAiFunnelEvent(userGuid, 'key_save_ok')
  ctx.body = { byok: await aiService.getKeySummary(userGuid), serverTime: Date.now() }
})

/** 只切换模式:启用自带 Key 或回到站长模型 */
router.patch('/key', requireAuth, async ctx => {
  const parsed = toggleSchema.safeParse(ctx.request.body ?? {})
  if (!parsed.success) throw new ApiError(400, 'INVALID_PARAMS', 'enabled 必须是布尔值')
  const userGuid = ctx.state.auth!.userGuid
  if (await aiService.getKeySummary(userGuid) === null) {
    throw new ApiError(404, 'BYOK_NOT_FOUND', '还没有保存过自己的 Key')
  }
  await aiService.setKeyEnabled(userGuid, parsed.data.enabled)
  ctx.body = { byok: await aiService.getKeySummary(userGuid), serverTime: Date.now() }
})

/** 删除自己的 Key:删除后不再保留任何密文 */
router.delete('/key', requireAuth, async ctx => {
  const userGuid = ctx.state.auth!.userGuid
  await aiService.deleteKey(userGuid)
  ctx.body = { byok: null, serverTime: Date.now() }
})

export default router