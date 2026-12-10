import Router from '@koa/router'
import fs from 'fs'
import path from 'path'
import { prisma, num } from '../../shared/prisma'
import { ApiError } from '../../middlewares/error'
import { env, adminConfigured, byokConfigured, llmConfigured, smtpConfigured, visionConfigured } from '../../config/env'
import { clampAdminDays, getAdminUsage, getTodayTotalTokens } from '../usage/service'
import { runningGenerationCount, recentGenerationJobs } from '../planning/service'
import { buildDashboard, clampDashboardDays, dashboardWindowStart } from './dashboard'

/**
 * 管理端 API(鉴权:X-Admin-Token,与 APK 上传共用):
 * - GET    /admin/stats           概览统计
 * - GET    /admin/dashboard       看板趋势(东八区自然日分桶)
 * - GET    /admin/users           用户列表(?q= 模糊搜索 username/email/nickname)
 * - GET    /admin/users/:guid     用户详情(档案/计划/额度流水/设备)
 * - DELETE /admin/users/:guid     删除用户(级联清理其全部数据)
 * - GET    /admin/releases        版本发布列表
 * - DELETE /admin/releases/:code  删除版本(DB + APK 文件)
 * - GET    /admin/quota-ledger    额度流水查询(?username=&reason=&days=&limit=)
 * - GET    /admin/jobs            计划生成任务监控(运行中 + TTL 内已结束)
 * - GET    /admin/system          服务器与数据库状态
 * - POST   /admin/quota           手动增减用户 AI 额度(按 guid 或 username)
 * 界面:GET /admin(server/public/admin.html 单文件后台)
 */
const router = new Router({ prefix: '/api/v1/admin' })

const DAY_MS = 24 * 60 * 60_000

function adminGuard(ctx: any, next: () => Promise<any>) {
  const token = ctx.get('X-Admin-Token')
  if (!env.adminToken || token !== env.adminToken) {
    throw new ApiError(403, 'FORBIDDEN', '管理员令牌无效')
  }
  return next()
}

router.use(adminGuard)

router.get('/stats', async ctx => {
  const [users, devices, subjects, tasks, sessions, releases] = await Promise.all([
    prisma.user.count(),
    prisma.device.count(),
    prisma.subject.count({ where: { isDeleted: false } }),
    prisma.task.count({ where: { isDeleted: false } }),
    prisma.pomodoroSession.count({ where: { isDeleted: false } }),
    prisma.appRelease.count(),
  ])
  const focusMin = await prisma.pomodoroSession.aggregate({
    where: { isDeleted: false, valid: true },
    _sum: { durationMin: true },
  })
  ctx.body = {
    users, devices, subjects, tasks, sessions, releases,
    totalFocusMinutes: num(focusMin._sum.durationMin ?? 0),
    serverTime: Date.now(),
  }
})

/** 看板趋势:新增用户 / 日活跃 / 专注分钟 / AI tokens,按东八区自然日分桶 */
router.get('/dashboard', async ctx => {
  const days = clampDashboardDays(Number(ctx.query.days ?? 30))
  const now = new Date()
  const from = dashboardWindowStart(now, days)
  const [users, sessions, usages] = await Promise.all([
    prisma.user.findMany({
      where: { createdAt: { gte: BigInt(from.getTime()) } },
      select: { createdAt: true },
    }),
    prisma.pomodoroSession.findMany({
      where: { isDeleted: false, valid: true, startedAt: { gte: BigInt(from.getTime()) } },
      select: { userGuid: true, startedAt: true, durationMin: true },
    }),
    prisma.llmUsage.findMany({
      where: { createdAt: { gte: from } },
      select: { createdAt: true, totalTokens: true },
    }),
  ])
  ctx.body = {
    ...buildDashboard({
      now,
      days,
      users: users.map(u => ({ createdAt: num(u.createdAt) })),
      sessions: sessions.map(s => ({
        userGuid: s.userGuid,
        startedAt: num(s.startedAt),
        durationMin: s.durationMin,
      })),
      usages,
    }),
    serverTime: Date.now(),
  }
})

router.get('/users', async ctx => {
  const q = String(ctx.query.q ?? '').trim().slice(0, 64)
  const where = q
    ? {
        OR: [
          { username: { contains: q } },
          { email: { contains: q } },
          { nickname: { contains: q } },
        ],
      }
    : {}
  const users = await prisma.user.findMany({ where, orderBy: { createdAt: 'desc' }, take: 500 })
  const guids = users.map(u => u.guid)
  const [devices, tasks, sessions, lastActives, plans] = await Promise.all([
    guids.length ? prisma.device.groupBy({ by: ['userGuid'], where: { userGuid: { in: guids } }, _count: { _all: true } }) : [],
    guids.length ? prisma.task.groupBy({ by: ['userGuid'], where: { userGuid: { in: guids }, isDeleted: false }, _count: { _all: true } }) : [],
    guids.length ? prisma.pomodoroSession.groupBy({ by: ['userGuid'], where: { userGuid: { in: guids }, isDeleted: false }, _count: { _all: true } }) : [],
    guids.length ? prisma.device.groupBy({ by: ['userGuid'], where: { userGuid: { in: guids } }, _max: { lastActiveAt: true } }) : [],
    guids.length
      ? prisma.plan.findMany({
          where: { userGuid: { in: guids }, status: { in: ['active', 'draft'] } },
          orderBy: { createdAt: 'desc' },
          select: { userGuid: true, title: true, status: true },
        })
      : [],
  ])
  const countOf = (rows: { userGuid: string; _count: { _all: number } }[], guid: string) =>
    rows.find(r => r.userGuid === guid)?._count._all ?? 0
  const lastActiveOf = (guid: string) => {
    const row = (lastActives as Array<{ userGuid: string; _max: { lastActiveAt: bigint | null } }>)
      .find(r => r.userGuid === guid)
    return row?._max.lastActiveAt ? num(row._max.lastActiveAt) : null
  }
  // 当前计划:优先 active,其次最新 draft
  const planByUser = new Map<string, { title: string; status: string }>()
  for (const plan of plans) {
    const existing = planByUser.get(plan.userGuid)
    if (!existing || (existing.status !== 'active' && plan.status === 'active')) {
      planByUser.set(plan.userGuid, { title: plan.title, status: plan.status })
    }
  }
  ctx.body = {
    users: users.map(u => ({
      guid: u.guid,
      username: u.username,
      nickname: u.nickname,
      email: u.email,
      aiQuotaBalance: u.aiQuotaBalance,
      createdAt: num(u.createdAt),
      devices: countOf(devices as any, u.guid),
      tasks: countOf(tasks as any, u.guid),
      sessions: countOf(sessions as any, u.guid),
      lastActiveAt: lastActiveOf(u.guid),
      planTitle: planByUser.get(u.guid)?.title ?? null,
      planStatus: planByUser.get(u.guid)?.status ?? null,
    })),
  }
})

router.get('/users/:guid', async ctx => {
  const guid = ctx.params.guid
  const user = await prisma.user.findUnique({ where: { guid } })
  if (!user) throw new ApiError(404, 'NOT_FOUND', '用户不存在')
  const [devices, profile, plans, ledger, checkinCount] = await Promise.all([
    prisma.device.findMany({ where: { userGuid: guid }, orderBy: { lastActiveAt: 'desc' } }),
    prisma.userProfile.findUnique({ where: { userGuid: guid } }),
    prisma.plan.findMany({
      where: { userGuid: guid },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, title: true, targetType: true, source: true, status: true,
        version: true, startDate: true, examDate: true, createdAt: true,
      },
    }),
    prisma.aiQuotaLedger.findMany({ where: { userGuid: guid }, orderBy: { createdAt: 'desc' }, take: 20 }),
    prisma.aiCheckin.count({ where: { userGuid: guid, createdAt: { gte: new Date(Date.now() - 7 * DAY_MS) } } }),
  ])
  // 计划完成进度:done 项数 / 总项数
  const itemStats = plans.length
    ? await prisma.planItem.groupBy({
        by: ['planId', 'status'],
        where: { planId: { in: plans.map(p => p.id) } },
        _count: { _all: true },
      })
    : []
  const totalOf = (planId: number) =>
    itemStats.filter(r => r.planId === planId).reduce((sum, r) => sum + r._count._all, 0)
  const doneOf = (planId: number) =>
    itemStats.find(r => r.planId === planId && r.status === 'done')?._count._all ?? 0
  ctx.body = {
    user: {
      guid: user.guid,
      username: user.username,
      nickname: user.nickname,
      email: user.email,
      signature: user.signature,
      gender: user.gender,
      birthday: user.birthday,
      createdAt: num(user.createdAt),
      aiQuotaBalance: user.aiQuotaBalance,
      aiWelcomeGrantedAt: user.aiWelcomeGrantedAt?.getTime() ?? null,
      emailVerified: user.emailVerifiedAt !== null,
      acceptedPolicyVersion: user.acceptedPolicyVersion,
    },
    devices: devices.map(d => ({
      deviceGuid: d.deviceGuid,
      name: d.name,
      platform: d.platform,
      lastIp: d.lastIp,
      lastActiveAt: num(d.lastActiveAt),
      createdAt: num(d.createdAt),
    })),
    profile: profile
      ? {
          targetType: profile.targetType,
          examDate: profile.examDate.getTime(),
          dailyMinutes: profile.dailyMinutes,
          foundation: profile.foundation,
          onboardingDoneAt: profile.onboardingDoneAt?.getTime() ?? null,
        }
      : null,
    plans: plans.map(p => ({
      id: p.id,
      title: p.title,
      targetType: p.targetType,
      source: p.source,
      status: p.status,
      version: p.version,
      startDate: p.startDate.getTime(),
      examDate: p.examDate.getTime(),
      createdAt: p.createdAt.getTime(),
      doneItems: doneOf(p.id),
      totalItems: totalOf(p.id),
    })),
    quotaLedger: ledger.map(r => ({
      delta: r.delta,
      reason: r.reason,
      refId: r.refId,
      balanceAfter: r.balanceAfter,
      createdAt: r.createdAt.getTime(),
    })),
    recentCheckins: checkinCount,
    lastActiveAt: devices.length ? num(devices[0].lastActiveAt) : null,
  }
})

router.delete('/users/:guid', async ctx => {
  const guid = ctx.params.guid
  const user = await prisma.user.findUnique({ where: { guid } })
  if (!user) throw new ApiError(404, 'NOT_FOUND', '用户不存在')
  // 级联清理:会话→设备→业务数据→用户(monthlyReview 与其他复盘表一样无外键,需手工清)
  await prisma.$transaction([
    prisma.refreshToken.deleteMany({ where: { userGuid: guid } }),
    prisma.device.deleteMany({ where: { userGuid: guid } }),
    prisma.pomodoroSession.deleteMany({ where: { userGuid: guid } }),
    prisma.task.deleteMany({ where: { userGuid: guid } }),
    prisma.countdownNode.deleteMany({ where: { userGuid: guid } }),
    prisma.subject.deleteMany({ where: { userGuid: guid } }),
    prisma.dailyReview.deleteMany({ where: { userGuid: guid } }),
    prisma.weeklyReview.deleteMany({ where: { userGuid: guid } }),
    prisma.monthlyReview.deleteMany({ where: { userGuid: guid } }),
    prisma.userSetting.deleteMany({ where: { userGuid: guid } }),
    prisma.user.delete({ where: { guid } }),
  ])
  ctx.status = 204
})

router.get('/usage', async ctx => {
  ctx.body = {
    ...await getAdminUsage(clampAdminDays(ctx.query.days)),
    todayTokens: await getTodayTotalTokens(),
    runningJobs: runningGenerationCount(),
    serverTime: Date.now(),
  }
})

/** 额度流水:按用户名/原因/天数查询,最多 200 条 */
router.get('/quota-ledger', async ctx => {
  const username = String(ctx.query.username ?? '').trim()
  const reason = String(ctx.query.reason ?? '').trim()
  const days = clampAdminDays(ctx.query.days ?? 30)
  const rawLimit = Number(ctx.query.limit ?? 100)
  const limit = Math.min(200, Math.max(1, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 100))
  const where: any = { createdAt: { gte: new Date(Date.now() - days * DAY_MS) } }
  if (reason) where.reason = reason
  if (username) {
    const user = await prisma.user.findUnique({ where: { username }, select: { guid: true } })
    if (!user) {
      ctx.body = { ledger: [], days, limit }
      return
    }
    where.userGuid = user.guid
  }
  const rows = await prisma.aiQuotaLedger.findMany({ where, orderBy: { createdAt: 'desc' }, take: limit })
  const guids = [...new Set(rows.map(r => r.userGuid))]
  const users = guids.length
    ? await prisma.user.findMany({ where: { guid: { in: guids } }, select: { guid: true, username: true, nickname: true } })
    : []
  const byGuid = new Map(users.map(u => [u.guid, u]))
  ctx.body = {
    days,
    limit,
    ledger: rows.map(r => ({
      userGuid: r.userGuid,
      username: byGuid.get(r.userGuid)?.username ?? '(已注销)',
      nickname: byGuid.get(r.userGuid)?.nickname ?? '',
      delta: r.delta,
      reason: r.reason,
      refId: r.refId,
      balanceAfter: r.balanceAfter,
      createdAt: r.createdAt.getTime(),
    })),
  }
})

/** 计划生成任务监控:运行中实时进度 + TTL 内已结束任务(含失败原因) */
router.get('/jobs', async ctx => {
  const jobs = recentGenerationJobs(50)
  const guids = [...new Set(jobs.map(j => j.userGuid))]
  const users = guids.length
    ? await prisma.user.findMany({ where: { guid: { in: guids } }, select: { guid: true, username: true } })
    : []
  const byGuid = new Map(users.map(u => [u.guid, u.username]))
  ctx.body = {
    jobs: jobs.map(j => ({
      id: j.id,
      userGuid: j.userGuid,
      username: byGuid.get(j.userGuid) ?? '(已注销)',
      status: j.status,
      percent: j.progress.percent,
      phase: j.progress.phase,
      message: j.progress.message,
      planId: j.planId ?? null,
      error: j.error ?? null,
      usage: j.usage ?? null,
      horizonDays: j.horizonDays,
      createdAt: j.createdAt,
      updatedAt: j.updatedAt,
    })),
    serverTime: Date.now(),
  }
})

/** 服务器与数据库状态:只暴露计数与布尔开关,绝不回显密钥 */
router.get('/system', async ctx => {
  const [users, devices, subjects, tasks, sessions, plans, planItems, dailyReviews, weeklyReviews, llmUsage, aiCheckins, ledgers, releases] = await Promise.all([
    prisma.user.count(),
    prisma.device.count(),
    prisma.subject.count({ where: { isDeleted: false } }),
    prisma.task.count({ where: { isDeleted: false } }),
    prisma.pomodoroSession.count({ where: { isDeleted: false } }),
    prisma.plan.count(),
    prisma.planItem.count(),
    prisma.dailyReview.count(),
    prisma.weeklyReview.count(),
    prisma.llmUsage.count(),
    prisma.aiCheckin.count(),
    prisma.aiQuotaLedger.count(),
    prisma.appRelease.findFirst({ orderBy: { versionCode: 'desc' } }),
  ])
  let latestRelease: any = null
  if (releases) {
    const file = path.resolve(process.cwd(), 'releases', releases.fileName)
    const exists = fs.existsSync(file)
    const actualSize = exists ? fs.statSync(file).size : 0
    latestRelease = {
      versionCode: releases.versionCode,
      versionName: releases.versionName,
      fileName: releases.fileName,
      fileSize: num(releases.fileSize),
      sha256: releases.sha256,
      forced: releases.forced,
      createdAt: num(releases.createdAt),
      fileExists: exists,
      sizeMatches: exists && actualSize === num(releases.fileSize),
    }
  }
  const memory = process.memoryUsage()
  ctx.body = {
    serverTime: Date.now(),
    uptimeSeconds: Math.round(process.uptime()),
    node: process.version,
    nodeEnv: env.nodeEnv,
    memory: {
      rss: memory.rss,
      heapUsed: memory.heapUsed,
      heapTotal: memory.heapTotal,
    },
    llm: { model: env.llm.model, baseUrl: env.llm.baseUrl },
    flags: {
      llm: llmConfigured(),
      vision: visionConfigured(),
      byok: byokConfigured(),
      smtp: smtpConfigured(),
      adminToken: adminConfigured(),
      aiQuotaEnabled: env.ai.quotaEnabled,
    },
    db: {
      users, devices, subjects, tasks, sessions, plans, planItems,
      dailyReviews, weeklyReviews, llmUsage, aiCheckins, ledgers,
    },
    latestRelease,
  }
})

router.get('/releases', async ctx => {
  const releases = await prisma.appRelease.findMany({ orderBy: { versionCode: 'desc' } })
  ctx.body = {
    releases: releases.map(r => ({
      versionCode: r.versionCode,
      versionName: r.versionName,
      notes: r.notes.split('\n').filter(Boolean),
      fileSize: num(r.fileSize),
      sha256: r.sha256,
      forced: r.forced,
      createdAt: num(r.createdAt),
    })),
  }
})

router.delete('/releases/:code', async ctx => {
  const code = Number(ctx.params.code)
  const release = await prisma.appRelease.findUnique({ where: { versionCode: code } })
  if (!release) throw new ApiError(404, 'NOT_FOUND', '版本不存在')
  await prisma.appRelease.delete({ where: { versionCode: code } })
  const file = path.resolve(process.cwd(), 'releases', release.fileName)
  if (fs.existsSync(file)) fs.rmSync(file)
  ctx.status = 204
})

/**
 * 手动增减额度:补偿用户与后续收费发放用。
 * delta 为正发放、为负扣减;余额不会被扣成负数。
 */
router.post('/quota', async ctx => {
  const body = (ctx.request.body ?? {}) as { userGuid?: string; username?: string; delta?: number; note?: string }
  const { aiService } = await import('../ai/service')
  const user = body.userGuid
    ? await prisma.user.findUnique({ where: { guid: body.userGuid }, select: { guid: true } })
    : body.username
      ? await prisma.user.findUnique({ where: { username: body.username }, select: { guid: true } })
      : null
  if (!user) throw new ApiError(404, 'USER_NOT_FOUND', '用户不存在')
  const note = body.note ? String(body.note).slice(0, 64) : null
  const balance = await aiService.adjustQuota(user.guid, Number(body.delta), note)
  ctx.body = { userGuid: user.guid, balance, serverTime: Date.now() }
})

export default router