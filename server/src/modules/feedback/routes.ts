import Router from '@koa/router'
import fs from 'fs/promises'
import path from 'path'
import { z } from 'zod'
import { ApiError } from '../../middlewares/error'
import { requireAuth } from '../../middlewares/auth'
import { rateLimit } from '../../middlewares/ratelimit'

/**
 * 应用内反馈 + 崩溃上报:只落本地 JSONL,不接第三方 SDK,不进业务库。
 *
 * 为什么不建表:这两类数据不需要关联查询,写文件即可;避免为「加一行埋点」改 Prisma schema、
 * 还要在生产跑一次 db push。文件按月切分,一行一条,服务器上 `tail -f` 就能看。
 *
 * 目录由 FEEDBACK_DIR 覆盖,默认 <工作目录>/data/feedback;Docker 部署时挂一个卷持久化,
 * 否则容器重建后历史反馈会丢(不影响功能,只是查不到旧记录)。
 */
const router = new Router({ prefix: '/api/v1/feedback' })

const submitLimit = rateLimit({
  name: 'feedback-submit', max: 10, windowMs: 60 * 60_000,
  key: ctx => ctx.state.auth?.userGuid ?? 'anonymous',
})

const schema = z.object({
  /** crash=崩溃自动上报(客户端下次启动补报);feedback=用户手写 */
  category: z.enum(['crash', 'feedback']),
  message: z.string().min(1).max(4000),
  appVersion: z.string().max(32).optional(),
  osVersion: z.string().max(64).optional(),
  /** 最近一次失败的业务错误码(如 AI_QUOTA_EXCEEDED),没有就不传 */
  errorCode: z.string().max(64).optional(),
})

const feedbackDir = () => process.env.FEEDBACK_DIR ?? path.resolve(process.cwd(), 'data', 'feedback')

/** 单行 JSON,按月分文件;写入失败只记日志,绝不让反馈接口 500 */
async function append(record: Record<string, unknown>): Promise<void> {
  const now = new Date()
  const file = path.join(feedbackDir(), `feedback-${now.toISOString().slice(0, 7)}.jsonl`)
  await fs.mkdir(feedbackDir(), { recursive: true })
  await fs.appendFile(file, `${JSON.stringify({ ...record, at: now.toISOString() })}\n`, 'utf8')
}

router.post('/', requireAuth, submitLimit, async ctx => {
  const parsed = schema.safeParse(ctx.request.body ?? {})
  if (!parsed.success) throw new ApiError(400, 'INVALID_PARAMS', '内容不能为空，且不超过 4000 字')
  const { category, message, appVersion, osVersion, errorCode } = parsed.data
  try {
    await append({
      category, message, appVersion, osVersion, errorCode,
      userGuid: ctx.state.auth!.userGuid,
    })
  } catch (error) {
    console.error('[feedback] 写入失败:', (error as Error).message)
  }
  ctx.body = { ok: true, serverTime: Date.now() }
})

export default router
