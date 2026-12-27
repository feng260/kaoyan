import { Prisma } from '@prisma/client'
import { prisma } from '../../shared/prisma'
import { byokConfigured, env } from '../../config/env'
import { ApiError } from '../../middlewares/error'
import { computeCheckinGrant, epochDayForOffset, quotaView, type QuotaView } from './quota'
import { assertSafeBaseUrl, type HostLookup } from './ssrfGuard'
import { decryptSecret, encryptSecret, keyHint } from './cipher'
import { verifyByokKey, type VerifyInput, type VerifyResult } from './verify'
import type { AiAccess } from '../../middlewares/aiAccess'

type AnyArgs = Record<string, any>

export interface AiDb {
  user: {
    findUnique(args: AnyArgs): Promise<any>
    update(args: AnyArgs): Promise<any>
    updateMany(args: AnyArgs): Promise<any>
  }
  aiCheckin: {
    findFirst(args: AnyArgs): Promise<any>
    create(args: AnyArgs): Promise<any>
  }
  aiQuotaLedger: { create(args: AnyArgs): Promise<any> }
  userLlmKey: {
    findUnique(args: AnyArgs): Promise<any>
    upsert(args: AnyArgs): Promise<any>
    update(args: AnyArgs): Promise<any>
    deleteMany(args: AnyArgs): Promise<any>
  }
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>
  $transaction<T>(fn: (tx: AiDb) => Promise<T>): Promise<T>
}

export interface AiDeps {
  verifyKey?: (input: VerifyInput) => Promise<VerifyResult>
  lookup?: HostLookup
}

export type ByokSummary = {
  baseUrl: string
  model: string
  keyHint: string
  lastVerifiedAt: number | null
}

export type CheckinResult = {
  granted: number
  balance: number
  alreadyCheckedIn: boolean
  capped: boolean
}

const HOUR_MS = 3_600_000

export function createAiService(db: AiDb, deps: AiDeps = {}) {
  const welcomeTokens = () => env.ai.welcomeTokens
  const cap = () => env.ai.quotaCap
  const reward = () => env.ai.checkinTokens
  const verify = deps.verifyKey ?? verifyByokKey

  /** 新手礼包:条件更新保证并发只发一次 */
  async function ensureWelcomeGranted(userGuid: string): Promise<void> {
    const granted = await db.user.updateMany({
      where: { guid: userGuid, aiWelcomeGrantedAt: null },
      data: { aiQuotaBalance: { increment: welcomeTokens() }, aiWelcomeGrantedAt: new Date() },
    })
    if (granted.count !== 1) return
    const user = await db.user.findUnique({ where: { guid: userGuid }, select: { aiQuotaBalance: true } })
    await db.aiQuotaLedger.create({
      data: {
        userGuid, delta: welcomeTokens(), reason: 'welcome',
        balanceAfter: user?.aiQuotaBalance ?? welcomeTokens(),
      },
    })
  }

  async function getQuotaView(userGuid: string, utcOffsetMinutes: number, now = new Date()): Promise<QuotaView> {
    const user = await db.user.findUnique({
      where: { guid: userGuid },
      select: { aiQuotaBalance: true, aiWelcomeGrantedAt: true },
    })
    const dayKey = epochDayForOffset(now, utcOffsetMinutes)
    const today = await db.aiCheckin.findFirst({ where: { userGuid, dayKey } })
    return quotaView({
      balance: user?.aiQuotaBalance ?? 0,
      cap: cap(),
      checkinReward: reward(),
      checkedInToday: today !== null,
      welcomeGranted: user?.aiWelcomeGrantedAt != null,
    })
  }

  async function checkin(userGuid: string, utcOffsetMinutes: number, now = new Date()): Promise<CheckinResult> {
    // 签到送额度关闭(奖励为 0):直接拒发,不写签到记录/流水、不动余额
    if (reward() <= 0) {
      throw new ApiError(403, 'AI_CHECKIN_DISABLED', '签到领额度已关闭，请在 AI 设置中填写自己的 API Key 继续使用')
    }
    const dayKey = epochDayForOffset(now, utcOffsetMinutes)
    return db.$transaction(async tx => {
      // 行锁串行化同一用户的签到:后到的事务阻塞到先到者提交,再读签到历史时
      // 就能被 20h 预检拦住。否则两个并发请求用不同 utcOffsetMinutes 得到不同
      // dayKey,都能绕过唯一约束各领一次,击穿防伪造时区的威胁模型。
      await tx.$executeRawUnsafe('SELECT guid FROM users WHERE guid = ? FOR UPDATE', userGuid)
      const user = await tx.user.findUnique({ where: { guid: userGuid }, select: { aiQuotaBalance: true } })
      const balance = user?.aiQuotaBalance ?? 0
      const last = await tx.aiCheckin.findFirst({
        where: { userGuid }, orderBy: { createdAt: 'desc' },
      })
      const tooSoon = last !== null && now.getTime() - new Date(last.createdAt).getTime() < env.ai.checkinMinIntervalHours * HOUR_MS
      if (tooSoon) {
        return { granted: 0, balance, alreadyCheckedIn: true, capped: false }
      }
      const granted = computeCheckinGrant(balance, reward(), cap())
      try {
        await tx.aiCheckin.create({ data: { userGuid, dayKey, grantedTokens: granted, createdAt: now } })
      } catch (e) {
        // 只有唯一约束([userGuid, dayKey] 已被签)才视为「已签到」;
        // 死锁、超时、连接中断、FK 失败等基础设施错误必须上抛,不能伪装成成功。
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
          return { granted: 0, balance, alreadyCheckedIn: true, capped: false }
        }
        throw e
      }
      if (granted > 0) {
        await tx.user.update({ where: { guid: userGuid }, data: { aiQuotaBalance: { increment: granted } } })
        await tx.aiQuotaLedger.create({
          data: { userGuid, delta: granted, reason: 'checkin', balanceAfter: balance + granted },
        })
      }
      return { granted, balance: balance + granted, alreadyCheckedIn: false, capped: granted === 0 }
    })
  }

  /** 按实际发生的 token 扣减;不记负数 */
  async function consumeQuota(userGuid: string, tokens: number, refId: string): Promise<void> {
    if (tokens <= 0) return
    const updated = await db.$executeRawUnsafe(
      'UPDATE users SET aiQuotaBalance = GREATEST(0, aiQuotaBalance - ?) WHERE guid = ?',
      tokens, userGuid,
    )
    if (updated === 0) return
    const user = await db.user.findUnique({ where: { guid: userGuid }, select: { aiQuotaBalance: true } })
    await db.aiQuotaLedger.create({
      data: { userGuid, delta: -tokens, reason: 'consume', refId, balanceAfter: user?.aiQuotaBalance ?? 0 },
    })
  }

  /** 管理端手动增减;负数不会把余额扣成负 */
  async function adjustQuota(userGuid: string, delta: number, note: string | null): Promise<number> {
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 100_000_000) {
      throw new ApiError(400, 'INVALID_PARAMS', 'delta 必须是非 0 整数且绝对值不超过 1 亿')
    }
    await db.$executeRawUnsafe(
      'UPDATE users SET aiQuotaBalance = GREATEST(0, aiQuotaBalance + ?) WHERE guid = ?',
      delta, userGuid,
    )
    const user = await db.user.findUnique({ where: { guid: userGuid }, select: { aiQuotaBalance: true } })
    if (!user) throw new ApiError(404, 'USER_NOT_FOUND', '用户不存在')
    await db.aiQuotaLedger.create({
      data: { userGuid, delta, reason: 'admin', refId: note, balanceAfter: user.aiQuotaBalance },
    })
    return user.aiQuotaBalance
  }

  function toSummary(row: any): ByokSummary {
    return {
      baseUrl: row.baseUrl,
      model: row.model,
      keyHint: row.keyHint,
      lastVerifiedAt: row.lastVerifiedAt ? new Date(row.lastVerifiedAt).getTime() : null,
    }
  }

  async function getKeySummary(userGuid: string): Promise<ByokSummary | null> {
    const row = await db.userLlmKey.findUnique({ where: { userGuid } })
    return row ? toSummary(row) : null
  }

  /** 保存自带 Key:SSRF 校验 → 试调验证 → 加密落库;失败一律不落库 */
  async function saveKey(userGuid: string, input: VerifyInput): Promise<ByokSummary> {
    const baseUrl = await assertSafeBaseUrl(input.baseUrl, deps.lookup)
    const verified = await verify({ baseUrl, model: input.model, apiKey: input.apiKey })
    if (!verified.ok) {
      throw new ApiError(400, 'BYOK_VERIFY_FAILED', verified.message, { code: verified.code })
    }
    const row = await db.userLlmKey.upsert({
      where: { userGuid },
      create: {
        userGuid, baseUrl, model: input.model,
        apiKeyCipher: encryptSecret(input.apiKey), keyHint: keyHint(input.apiKey),
        enabled: true, lastVerifiedAt: new Date(), lastError: null,
      },
      update: {
        baseUrl, model: input.model,
        apiKeyCipher: encryptSecret(input.apiKey), keyHint: keyHint(input.apiKey),
        enabled: true, lastVerifiedAt: new Date(), lastError: null,
      },
    })
    return toSummary(row)
  }

  async function setKeyEnabled(userGuid: string, enabled: boolean): Promise<ByokSummary> {
    const row = await db.userLlmKey.update({ where: { userGuid }, data: { enabled } })
    return toSummary(row)
  }

  async function deleteKey(userGuid: string): Promise<void> {
    await db.userLlmKey.deleteMany({ where: { userGuid } })
  }

  /** 闸门与 /ai/config 共用:解析本次该用哪套模型配置 */
  async function resolveAccess(userGuid: string, utcOffsetMinutes: number, now = new Date()): Promise<AiAccess> {
    await ensureWelcomeGranted(userGuid)
    const quota = await getQuotaView(userGuid, utcOffsetMinutes, now)
    if (byokConfigured()) {
      const row = await db.userLlmKey.findUnique({ where: { userGuid } })
      if (row?.enabled) {
        const apiKey = decryptSecret(row.apiKeyCipher)
        if (apiKey) {
          return {
            mode: 'byok',
            llm: {
              baseUrl: row.baseUrl, apiKey, model: row.model,
              timeoutMs: env.llm.timeoutMs, maxTokens: env.llm.maxTokens, source: 'byok',
            },
            quota,
          }
        }
        console.warn(`[ai] 用户 ${userGuid} 的自带 Key 解密失败,本次回退站长模型`)
      }
    }
    return {
      mode: 'owner',
      llm: {
        baseUrl: env.llm.baseUrl, apiKey: env.llm.apiKey, model: env.llm.model,
        timeoutMs: env.llm.timeoutMs, maxTokens: env.llm.maxTokens, source: 'owner',
      },
      quota,
    }
  }

  return {
    ensureWelcomeGranted, getQuotaView, checkin, consumeQuota, adjustQuota,
    saveKey, setKeyEnabled, deleteKey, getKeySummary, resolveAccess,
  }
}

export type AiService = ReturnType<typeof createAiService>

export const aiService: AiService = createAiService(prisma as unknown as AiDb, {})
