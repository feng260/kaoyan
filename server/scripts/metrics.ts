import { PrismaClient } from '@prisma/client'
// 从编译产物导入:生产镜像只带 dist,不带 src
import { summarizeFunnel, type FunnelEventRow } from '../dist/modules/ai/funnel'

/**
 * 内测四个数:直接查库出结果,不引入任何统计 SDK。
 *
 * 用法(在 server 目录,先 npm run build 生成 dist):
 *   npm run metrics                        # 全量
 *   npm run metrics -- 2026-12-01          # 只看这天之后注册的用户
 * 生产容器内:
 *   docker compose exec -T api npx tsx scripts/metrics.ts
 *
 * 口径写在每一项旁边,改口径就改这里,别在别处另算一套。
 */
const prisma = new PrismaClient()

const sinceArg = process.argv[2]
const since = sinceArg ? new Date(`${sinceArg}T00:00:00+08:00`) : null
const DAY = 24 * 3600 * 1000
const TZ_OFFSET_MS = 8 * 3600 * 1000
const DAILY_DAYS = 14

function pct(numerator: number, denominator: number): string {
  if (denominator === 0) return `—(0 人/${numerator})`
  return `${numerator}/${denominator} = ${((numerator / denominator) * 100).toFixed(1)}%`
}

function rateText(rate: number | null, emptyText: string): string {
  return rate === null ? emptyText : `${(rate * 100).toFixed(1)}%`
}

function dayKey(date: Date | bigint | null | undefined): string | null {
  if (date === null || date === undefined) return null
  const ms = typeof date === 'bigint' ? Number(date) : date.getTime()
  return new Date(ms + TZ_OFFSET_MS).toISOString().slice(0, 10)
}

function dailyKeys(): string[] {
  const keys: string[] = []
  const now = Date.now() + TZ_OFFSET_MS
  for (let i = DAILY_DAYS - 1; i >= 0; i -= 1) {
    keys.push(new Date(now - i * DAY).toISOString().slice(0, 10))
  }
  return keys
}

async function main() {
  // User.createdAt 是 BigInt(毫秒),不能直接塞 Date
  const users = await prisma.user.findMany({
    where: since ? { createdAt: { gte: BigInt(since.getTime()) } } : undefined,
    select: { guid: true },
  })
  const guids = users.map(u => u.guid)
  if (guids.length === 0) {
    console.log('没有符合条件的用户')
  }

  // ① 激活率:有备考档案的人里,有多少已经有生效/归档计划(无论 AI 还是模板生成)
  const profiled = await prisma.userProfile.findMany({
    where: { userGuid: { in: guids } },
    select: { userGuid: true },
  })
  const activated = await prisma.plan.findMany({
    where: { userGuid: { in: profiled.map(p => p.userGuid) }, status: { in: ['active', 'archived'] } },
    select: { userGuid: true },
    distinct: ['userGuid'],
  })
  const activatedSet = new Set(activated.map(p => p.userGuid))

  // ② 首周留存:计划生效满 7 天的人里,生效后 7 天内有 ≥3 天完成过任务
  const mature = await prisma.plan.findMany({
    where: { userGuid: { in: [...activatedSet] }, status: { in: ['active', 'archived'] }, createdAt: { lte: new Date(Date.now() - 7 * DAY) } },
    select: { id: true, userGuid: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  })
  const firstPlan = new Map<string, { id: number; createdAt: Date }>()
  for (const plan of mature) {
    if (!firstPlan.has(plan.userGuid)) firstPlan.set(plan.userGuid, plan)
  }
  let retained = 0
  for (const plan of firstPlan.values()) {
    const items = await prisma.planItem.findMany({
      where: {
        planId: plan.id,
        status: 'done',
        completedAt: { gte: plan.createdAt, lt: new Date(plan.createdAt.getTime() + 7 * DAY) },
      },
      select: { completedAt: true },
    })
    const days = new Set(items.map(i => dayKey(i.completedAt)).filter(Boolean))
    if (days.size >= 3) retained++
  }

  // ③/④ 漏斗事件:进 AI 设置页、保存自带 Key 成功/失败
  const events = await prisma.aiFunnelEvent.findMany({
    where: guids.length ? { userGuid: { in: guids } } : { userGuid: { in: [] } },
    select: { userGuid: true, event: true },
  })
  // 老版本已保存过 Key 的用户(user_llm_keys 有验证记录),不算卡点
  const savedKeys = await prisma.userLlmKey.findMany({
    where: { userGuid: { in: guids }, lastVerifiedAt: { not: null } },
    select: { userGuid: true },
  })
  const funnel = summarizeFunnel(events as FunnelEventRow[], savedKeys.map(k => k.userGuid))

  // ⑤ 成本:站长模型总消耗 / 激活人数
  const usage = await prisma.llmUsage.aggregate({
    where: { userGuid: { in: guids }, source: 'owner' },
    _sum: { totalTokens: true },
  })
  const ownerTokens = usage._sum.totalTokens ?? 0

  console.log(`统计范围:${since ? `${sinceArg} 之后注册` : '全部用户'} · 共 ${guids.length} 人\n`)
  console.log(`① 激活率       ${pct(activatedSet.size, profiled.length)}   (目标 ≥ 60%)`)
  console.log(`② 首周留存     ${pct(retained, firstPlan.size)}   (目标 ≥ 30%,样本 ${firstPlan.size} 人)`)
  console.log(`③ BYOK 成功率  ${rateText(funnel.byokSuccessRate, '—(还没有保存尝试记录)')}   (目标 ≥ 75%,尝试保存 ${funnel.saveAttemptUsers} 人,成功 ${funnel.saveOkUsers} 人)`)
  console.log(`④ Key 卡点率   ${rateText(funnel.keyStallRate, '—(还没有进入 AI 设置页的记录)')}   (目标 ≤ 30%,进 AI 设置 ${funnel.settingsViewUsers} 人)`)
  console.log(`⑤ 人均 token   ${activatedSet.size ? Math.round(ownerTokens / activatedSet.size) : 0}   (激活 ${activatedSet.size} 人,站长模型共 ${ownerTokens};约束 ≤ 30 万)`)

  // 按天出数:近 14 天(北京时间自然日)
  const keys = dailyKeys()
  const sinceDayStart = new Date(`${keys[0]}T00:00:00+08:00`)
  const dayUsers = new Map<string, Set<string>>()
  const dayPlans = new Map<string, number>()
  const dayViews = new Map<string, Set<string>>()
  const dayKeyOk = new Map<string, Set<string>>()
  const dayKeyFail = new Map<string, Set<string>>()
  const dayTokens = new Map<string, number>()
  for (const key of keys) {
    dayUsers.set(key, new Set())
    dayViews.set(key, new Set())
    dayKeyOk.set(key, new Set())
    dayKeyFail.set(key, new Set())
    dayPlans.set(key, 0)
    dayTokens.set(key, 0)
  }
  const bumpSet = (map: Map<string, Set<string>>, day: string | null, userGuid: string) => {
    if (day && map.has(day)) map.get(day)!.add(userGuid)
  }

  const recentUsers = await prisma.user.findMany({
    where: { createdAt: { gte: BigInt(sinceDayStart.getTime()) } },
    select: { guid: true, createdAt: true },
  })
  for (const u of recentUsers) bumpSet(dayUsers, dayKey(u.createdAt), u.guid)

  const recentPlans = await prisma.plan.findMany({
    where: { createdAt: { gte: sinceDayStart } },
    select: { createdAt: true },
  })
  for (const p of recentPlans) {
    const day = dayKey(p.createdAt)
    if (day && dayPlans.has(day)) dayPlans.set(day, dayPlans.get(day)! + 1)
  }

  const recentEvents = await prisma.aiFunnelEvent.findMany({
    where: { createdAt: { gte: sinceDayStart } },
    select: { userGuid: true, event: true, createdAt: true },
  })
  for (const e of recentEvents) {
    const day = dayKey(e.createdAt)
    if (e.event === 'settings_view') bumpSet(dayViews, day, e.userGuid)
    else if (e.event === 'key_save_ok') bumpSet(dayKeyOk, day, e.userGuid)
    else if (e.event === 'key_save_fail') bumpSet(dayKeyFail, day, e.userGuid)
  }

  const recentUsage = await prisma.llmUsage.findMany({
    where: { createdAt: { gte: sinceDayStart }, source: 'owner' },
    select: { totalTokens: true, createdAt: true },
  })
  for (const row of recentUsage) {
    const day = dayKey(row.createdAt)
    if (day && dayTokens.has(day)) dayTokens.set(day, dayTokens.get(day)! + row.totalTokens)
  }

  console.log(`\n近 ${DAILY_DAYS} 天按天出数(北京时间):`)
  console.log('日期        新注册  新计划  进AI设置  Key成功  Key失败  站长tokens')
  for (const key of keys) {
    const cells = [
      key,
      String(dayUsers.get(key)!.size).padStart(4),
      String(dayPlans.get(key)!).padStart(4),
      String(dayViews.get(key)!.size).padStart(6),
      String(dayKeyOk.get(key)!.size).padStart(6),
      String(dayKeyFail.get(key)!.size).padStart(6),
      String(dayTokens.get(key)!).padStart(9),
    ]
    console.log(cells.join('  '))
  }
}

main()
  .catch(error => {
    console.error('统计失败:', error.message)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
