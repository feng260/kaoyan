import { PrismaClient } from '@prisma/client'

/**
 * 内测四个数:直接查库出结果,不引入任何统计 SDK。
 *
 * 用法(在 server 目录):
 *   npx tsx scripts/metrics.ts              # 全量
 *   npx tsx scripts/metrics.ts 2026-12-01   # 只看这天之后注册的用户
 *
 * 口径写在每一项旁边,改口径就改这里,别在别处另算一套。
 */
const prisma = new PrismaClient()

const sinceArg = process.argv[2]
const since = sinceArg ? new Date(`${sinceArg}T00:00:00+08:00`) : null
const DAY = 24 * 3600 * 1000

function pct(numerator: number, denominator: number): string {
  if (denominator === 0) return `—(0 人/${numerator})`
  return `${numerator}/${denominator} = ${((numerator / denominator) * 100).toFixed(1)}%`
}

function dayKey(date: Date | null | undefined): string | null {
  return date ? date.toISOString().slice(0, 10) : null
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
    return
  }

  // ① 激活率:有备考档案的人里,有多少已经有生效/归档计划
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

  // ③ BYOK 成功率:保存过 Key 的人里,最近一次试调通过的比例
  const keys = await prisma.userLlmKey.findMany({
    where: { userGuid: { in: guids } },
    select: { userGuid: true, lastVerifiedAt: true, enabled: true },
  })
  const byokOk = keys.filter(k => k.lastVerifiedAt !== null).length

  // ④ 成本:站长模型总消耗 / 激活人数
  const usage = await prisma.llmUsage.aggregate({
    where: { userGuid: { in: guids }, source: 'owner' },
    _sum: { totalTokens: true },
  })
  const ownerTokens = usage._sum.totalTokens ?? 0

  console.log(`统计范围:${since ? `${sinceArg} 之后注册` : '全部用户'} · 共 ${guids.length} 人\n`)
  console.log(`① 激活率       ${pct(activatedSet.size, profiled.length)}   (目标 ≥ 60%)`)
  console.log(`② 首周留存     ${pct(retained, firstPlan.size)}   (目标 ≥ 30%,样本 ${firstPlan.size} 人)`)
  console.log(`③ BYOK 成功率  ${pct(byokOk, keys.length)}   (目标 ≥ 75%,保存过 Key ${keys.length} 人)`)
  console.log(`④ 人均 token   ${activatedSet.size ? Math.round(ownerTokens / activatedSet.size) : 0}   (激活 ${activatedSet.size} 人,站长模型共 ${ownerTokens})`)
  console.log(`
⑤ Key 卡点率要「进过 AI 设置却没保存成功」,现在没有这个行为埋点,算不出来。
   先看 ③ 的分母:保存过 Key 的人本来就少,卡点率暂时不是瓶颈。`)
}

main()
  .catch(error => {
    console.error('统计失败:', error.message)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
