import Router from '@koa/router'
import { z } from 'zod'
import { ApiError } from '../../middlewares/error'
import { requireAuth } from '../../middlewares/auth'
import { apiLimit } from '../../middlewares/ratelimit'
import { hub } from '../../shared/ws/Hub'
import { templateService } from './service'
import type { TemplateInput } from './types'

/**
 * 模板计划（无 AI）独立路由。
 * 隔离保证：
 * - 所有路由只挂 requireAuth + apiLimit()；
 * - 绝不挂 aiAccessGate() 或 aiUsageMeter()：新用户没有任何 API Key、站长额度为 0 时也能正常生成、确认、微调；
 * - 不经过 modules/ai 的任何代码路径。
 */

const router = new Router({ prefix: '/api/v1/plan-templates' })

type JsonObject = Record<string, unknown>

function isObj(v: unknown): v is JsonObject {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** 去掉 Kotlin explicitNulls 发来的 null 字段，让 null 与「未传」等价；嵌套 extras 同样处理 */
function dropNullFields(input: unknown): Partial<TemplateInput> {
  if (!isObj(input)) return {}
  const out: JsonObject = {}
  for (const [k, v] of Object.entries(input)) {
    if (v === null || v === undefined) continue
    if (k === 'extras' && isObj(v)) {
      const extras: JsonObject = {}
      for (const [ek, ev] of Object.entries(v)) {
        if (ev !== null && ev !== undefined) extras[ek] = ev
      }
      out.extras = extras
    } else if (k === 'subjectProgress' && isObj(v)) {
      const sp: JsonObject = {}
      for (const [sk, sv] of Object.entries(v)) {
        if (typeof sv === 'string') sp[sk] = sv
      }
      out.subjectProgress = sp
    } else {
      out[k] = v
    }
  }
  return out as Partial<TemplateInput>
}

const generateBodySchema = z.object({
  input: z.unknown().optional(),
  targetType: z.string().trim().max(16).optional(),
})

const adjustBodySchema = z.object({
  reason: z.string().max(200).optional(),
  days: z.number().int().min(3).max(21).optional(),
  mode: z.enum(['lighter', 'rebalance', 'catchup']).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
})

function notifyPlanChanged(userGuid: string, deviceId: number | undefined) {
  hub.sendToUser(userGuid, { type: 'planChanged', serverTime: Date.now(), deviceId: deviceId ?? 0 }, deviceId)
}

router.get('/context', requireAuth, apiLimit(), async ctx => {
  const targetType = typeof ctx.query.targetType === 'string' ? ctx.query.targetType : undefined
  const result = await templateService.getContext(ctx.state.auth!.userGuid, { targetType })
  ctx.body = { ...result, serverTime: Date.now() }
})

router.post('/precheck', requireAuth, apiLimit(), async ctx => {
  const parsed = generateBodySchema.safeParse(ctx.request.body ?? {})
  if (!parsed.success) throw new ApiError(400, 'INVALID_PARAMS', '参数不合法')
  const result = await templateService.precheck(ctx.state.auth!.userGuid, {
    input: dropNullFields(parsed.data.input),
    targetType: parsed.data.targetType,
  })
  ctx.body = { ...result, serverTime: Date.now() }
})

router.post('/generate', requireAuth, apiLimit(), async ctx => {
  const parsed = generateBodySchema.safeParse(ctx.request.body ?? {})
  if (!parsed.success) throw new ApiError(400, 'INVALID_PARAMS', '参数不合法')
  const result = await templateService.generate(ctx.state.auth!.userGuid, {
    input: dropNullFields(parsed.data.input),
  })
  // 草稿保存后推送一次变更，方便同账号其他设备同步刷新草稿/计划状态
  notifyPlanChanged(ctx.state.auth!.userGuid, ctx.state.auth?.deviceId)
  ctx.body = result
})

router.post('/confirm', requireAuth, apiLimit(), async ctx => {
  const planId = Number(isObj(ctx.request.body) ? ctx.request.body.planId : NaN)
  if (!Number.isInteger(planId) || planId <= 0) throw new ApiError(400, 'INVALID_PARAMS', '计划 id 不合法')
  const result = await templateService.confirm(ctx.state.auth!.userGuid, planId)
  notifyPlanChanged(ctx.state.auth!.userGuid, ctx.state.auth?.deviceId)
  ctx.body = result
})

router.get('/adjustments/latest', requireAuth, apiLimit(), async ctx => {
  const adjustment = await templateService.latestAdjustment(ctx.state.auth!.userGuid)
  ctx.body = { adjustment, serverTime: Date.now() }
})

router.post('/adjustments', requireAuth, apiLimit(), async ctx => {
  const parsed = adjustBodySchema.safeParse(ctx.request.body ?? {})
  if (!parsed.success) throw new ApiError(400, 'INVALID_PARAMS', '调整参数不合法')
  const result = await templateService.createAdjustment(ctx.state.auth!.userGuid, parsed.data)
  ctx.body = result
})

router.post('/adjustments/:id/select', requireAuth, apiLimit(), async ctx => {
  const id = Number(ctx.params.id)
  const optionId = String(isObj(ctx.request.body) ? ctx.request.body.optionId ?? '' : '')
  if (!Number.isInteger(id) || id <= 0 || !optionId) throw new ApiError(400, 'INVALID_PARAMS', '调整方案参数不合法')
  const adjustment = await templateService.selectAdjustmentOption(ctx.state.auth!.userGuid, id, optionId)
  ctx.body = { adjustment, serverTime: Date.now() }
})

router.post('/adjustments/:id/confirm', requireAuth, apiLimit(), async ctx => {
  const id = Number(ctx.params.id)
  if (!Number.isInteger(id) || id <= 0) throw new ApiError(400, 'INVALID_PARAMS', '调整单 id 不合法')
  const result = await templateService.confirmAdjustment(ctx.state.auth!.userGuid, id)
  notifyPlanChanged(ctx.state.auth!.userGuid, ctx.state.auth?.deviceId)
  ctx.body = result
})

router.post('/adjustments/:id/undo', requireAuth, apiLimit(), async ctx => {
  const id = Number(ctx.params.id)
  if (!Number.isInteger(id) || id <= 0) throw new ApiError(400, 'INVALID_PARAMS', '调整单 id 不合法')
  const result = await templateService.undoAdjustment(ctx.state.auth!.userGuid, id)
  notifyPlanChanged(ctx.state.auth!.userGuid, ctx.state.auth?.deviceId)
  ctx.body = result
})

export default router
