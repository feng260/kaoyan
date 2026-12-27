import test from 'node:test'
import assert from 'node:assert/strict'
import { Prisma } from '@prisma/client'
import { epochDayForOffset } from './quota'

process.env.DATABASE_URL ??= 'mysql://test:test@127.0.0.1:3306/test'
process.env.JWT_SECRET ??= 'test-secret'
// BYOK 用例要真的走加解密;必须在 env 模块首次求值前落到 process.env
process.env.AI_KEY_SECRET = Buffer.alloc(32, 7).toString('base64')
process.env.AI_WELCOME_TOKENS = '3000000'
process.env.AI_CHECKIN_TOKENS = '500000'
process.env.AI_QUOTA_CAP = '5000000'
process.env.AI_CHECKIN_MIN_INTERVAL_HOURS = '20'

type Row = Record<string, any>

/** 内存假库:够用即可,只覆盖本服务用到的 4 张表、一个原子增减语句与一行行锁 SELECT */
function createFakeDb() {
  const state = {
    users: [] as Row[],
    checkins: [] as Row[],
    ledger: [] as Row[],
    keys: [] as Row[],
  }
  let seq = 1
  /** Promise 链模拟 MySQL 行锁:事务串行执行,后到者必然能读到先到者已提交的行 */
  let txTail: Promise<unknown> = Promise.resolve()
  const matches = (row: Row, where: Row = {}) =>
    Object.entries(where).every(([k, v]) => (v === null ? row[k] === null || row[k] === undefined : row[k] === v))
  const db: any = {
    user: {
      findUnique: async ({ where }: any) => state.users.find(u => matches(u, where)) ?? null,
      update: async ({ where, data }: any) => {
        const row = state.users.find(u => matches(u, where))
        if (!row) throw new Error('user not found')
        for (const [k, v] of Object.entries<any>(data)) {
          row[k] = typeof v === 'object' && v !== null && 'increment' in v ? row[k] + v.increment
            : typeof v === 'object' && v !== null && 'decrement' in v ? row[k] - v.decrement : v
        }
        return row
      },
      updateMany: async ({ where, data }: any) => {
        const rows = state.users.filter(u => matches(u, where))
        for (const row of rows) {
          for (const [k, v] of Object.entries<any>(data)) {
            row[k] = typeof v === 'object' && v !== null && 'increment' in v ? row[k] + v.increment : v
          }
        }
        return { count: rows.length }
      },
    },
    aiCheckin: {
      findFirst: async ({ where, orderBy }: any) => {
        const rows = state.checkins.filter(c => matches(c, where))
        if (orderBy?.createdAt === 'desc') rows.sort((a, b) => b.createdAt - a.createdAt)
        return rows[0] ?? null
      },
      create: async ({ data }: any) => {
        const row = { id: seq++, ...data }
        if (state.checkins.some(c => c.userGuid === row.userGuid && c.dayKey === row.dayKey)) {
          // 与 Prisma 一致:唯一约束冲突抛 P2002,service 只认这一种错误码
          throw new Prisma.PrismaClientKnownRequestError('duplicate checkin', { code: 'P2002', clientVersion: 'test' })
        }
        state.checkins.push(row)
        return row
      },
    },
    aiQuotaLedger: {
      create: async ({ data }: any) => {
        const row = { id: seq++, ...data }
        state.ledger.push(row)
        return row
      },
    },
    userLlmKey: {
      findUnique: async ({ where }: any) => state.keys.find(k => matches(k, where)) ?? null,
      upsert: async ({ where, create, update }: any) => {
        const row = state.keys.find(k => matches(k, where))
        if (row) { Object.assign(row, update); return row }
        const created = { id: seq++, ...create }
        state.keys.push(created)
        return created
      },
      update: async ({ where, data }: any) => {
        const row = state.keys.find(k => matches(k, where))
        if (!row) throw new Error('key not found')
        Object.assign(row, data)
        return row
      },
      deleteMany: async ({ where }: any) => {
        const before = state.keys.length
        state.keys = state.keys.filter(k => !matches(k, where))
        return { count: before - state.keys.length }
      },
    },
    /** GREATEST(0, balance ± ?) 的等价实现:扣减用 -,管理端调整用 +;行锁 SELECT 直接返回 1 */
    $executeRawUnsafe: async (query: string, ...values: any[]) => {
      if (query.includes('FOR UPDATE')) return 1
      const [value, guid] = values
      const row = state.users.find(u => u.guid === guid)
      if (!row) return 0
      row.aiQuotaBalance = Math.max(0, query.includes('+ ?') ? row.aiQuotaBalance + value : row.aiQuotaBalance - value)
      return 1
    },
    $transaction: <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
      const run = txTail.then(() => fn(db))
      txTail = run.then(() => undefined, () => undefined)
      return run
    },
  }
  return { db, state }
}

async function loadService() {
  const mod = await import('./service')
  return mod
}

function seedUser(state: { users: Row[] }, guid = 'u1', balance = 0) {
  state.users.push({ guid, aiQuotaBalance: balance, aiWelcomeGrantedAt: null })
}

test('新手礼包:首次发放一次,并发或重复调用不再发', async () => {
  const { createAiService } = await loadService()
  const { db, state } = createFakeDb()
  seedUser(state)
  const service = createAiService(db, {})
  await service.ensureWelcomeGranted('u1')
  await service.ensureWelcomeGranted('u1')
  assert.equal(state.users[0].aiQuotaBalance, 3_000_000)
  assert.ok(state.users[0].aiWelcomeGrantedAt instanceof Date)
  // 只发一次,只写一条 welcome 流水
  assert.equal(state.ledger.length, 1)
  assert.equal(state.ledger[0].reason, 'welcome')
  assert.equal(state.ledger[0].delta, 3_000_000)
  assert.equal(state.ledger[0].balanceAfter, 3_000_000)
})

test('签到:首次 +50 万,当天再签返回已签且不发', async () => {
  const { createAiService } = await loadService()
  const { db, state } = createFakeDb()
  seedUser(state, 'u1', 3_000_000)
  const service = createAiService(db, {})
  const now = new Date('2026-12-09T02:00:00Z')
  const first = await service.checkin('u1', 480, now)
  assert.equal(first.granted, 500_000)
  assert.equal(first.alreadyCheckedIn, false)
  assert.equal(first.balance, 3_500_000)
  const second = await service.checkin('u1', 480, now)
  assert.equal(second.alreadyCheckedIn, true)
  assert.equal(second.granted, 0)
  assert.equal(second.balance, 3_500_000)
  // 只有首次签到写一条 checkin 流水
  assert.equal(state.ledger.length, 1)
  assert.equal(state.ledger[0].reason, 'checkin')
  assert.equal(state.ledger[0].delta, 500_000)
  assert.equal(state.ledger[0].balanceAfter, 3_500_000)
})

test('签到:伪造时区偏移无法在 20 小时内连签', async () => {
  const { createAiService } = await loadService()
  const { db, state } = createFakeDb()
  seedUser(state, 'u1', 0)
  const service = createAiService(db, {})
  const now = new Date('2026-12-09T02:00:00Z')
  await service.checkin('u1', 480, now)
  const cheat = await service.checkin('u1', -720, new Date('2026-12-09T03:00:00Z'))
  assert.equal(cheat.alreadyCheckedIn, true)
  assert.equal(cheat.granted, 0)
  assert.equal(state.users[0].aiQuotaBalance, 500_000)
})

test('签到:同时用两个时区偏移并发提交,行锁串行化后也只能领一次', async () => {
  const { createAiService } = await loadService()
  const { db, state } = createFakeDb()
  seedUser(state, 'u1', 0)
  const service = createAiService(db, {})
  const now = new Date('2026-12-09T02:00:00Z')
  // 前提:两个偏移落在不同自然日,唯一约束 [userGuid, dayKey] 拦不住双发
  assert.notEqual(epochDayForOffset(now, 480), epochDayForOffset(now, -720))
  const results = await Promise.all([
    service.checkin('u1', 480, now),
    service.checkin('u1', -720, now),
  ])
  assert.equal(results.filter(r => !r.alreadyCheckedIn).length, 1)
  assert.equal(state.users[0].aiQuotaBalance, 500_000)
  assert.equal(state.checkins.length, 1)
  assert.equal(state.ledger.length, 1)
})

test('签到:命中唯一约束(P2002)才按已签到返回,不重复发放', async () => {
  const { createAiService } = await loadService()
  const { db, state } = createFakeDb()
  const now = new Date('2026-12-09T02:00:00Z')
  seedUser(state, 'u1', 2_000_000)
  // 同 dayKey 已有签到行,但创建时间早于 20h:预检放行,插入时撞唯一约束
  state.checkins.push({
    id: 900, userGuid: 'u1', dayKey: epochDayForOffset(now, 480),
    grantedTokens: 500_000, createdAt: new Date(now.getTime() - 21 * 3_600_000),
  })
  const service = createAiService(db, {})
  const result = await service.checkin('u1', 480, now)
  assert.equal(result.alreadyCheckedIn, true)
  assert.equal(result.granted, 0)
  assert.equal(result.balance, 2_000_000)
  assert.equal(state.users[0].aiQuotaBalance, 2_000_000)
  assert.equal(state.checkins.length, 1)
  assert.equal(state.ledger.length, 0)
})

test('签到:create 抛非 P2002 错误时必须上抛,不能伪装成已签到', async () => {
  const { createAiService } = await loadService()
  const { db, state } = createFakeDb()
  seedUser(state, 'u1', 1_000)
  db.aiCheckin.create = async () => { throw new Error('db down') }
  const service = createAiService(db, {})
  await assert.rejects(
    service.checkin('u1', 480, new Date('2026-12-09T02:00:00Z')),
    /db down/,
  )
  // 失败事务不留痕:余额不变、无流水
  assert.equal(state.users[0].aiQuotaBalance, 1_000)
  assert.equal(state.ledger.length, 0)
})

test('签到:余额到封顶时发 0 并标记 capped,仍记录签到', async () => {
  const { createAiService } = await loadService()
  const { db, state } = createFakeDb()
  seedUser(state, 'u1', 4_900_000)
  const service = createAiService(db, {})
  const result = await service.checkin('u1', 480, new Date('2026-12-09T02:00:00Z'))
  assert.equal(result.granted, 100_000)
  assert.equal(result.balance, 5_000_000)
  assert.equal(state.checkins.length, 1)
  seedUser(state, 'u2', 5_000_000)
  const capped = await service.checkin('u2', 480, new Date('2026-12-09T02:00:00Z'))
  assert.equal(capped.granted, 0)
  assert.equal(capped.capped, true)
  assert.equal(state.checkins.length, 2)
  // u2 发放 0,不写流水;流水只有 u1 的那条
  assert.equal(state.ledger.length, 1)
  assert.equal(state.ledger[0].userGuid, 'u1')
})

test('签到:关闭(AI_CHECKIN_TOKENS=0)时抛 403 AI_CHECKIN_DISABLED,不发额度不落记录', async () => {
  const { env } = await import('../../config/env')
  const original = env.ai.checkinTokens
  env.ai.checkinTokens = 0
  try {
    const { createAiService } = await loadService()
    const { db, state } = createFakeDb()
    seedUser(state, 'u1', 1_000)
    const service = createAiService(db, {})
    await assert.rejects(
      service.checkin('u1', 480, new Date('2026-12-09T02:00:00Z')),
      (err: any) => err.status === 403 && err.code === 'AI_CHECKIN_DISABLED' &&
        err.message === '签到领额度已关闭，请在 AI 设置中填写自己的 API Key 继续使用',
    )
    assert.equal(state.users[0].aiQuotaBalance, 1_000)
    assert.equal(state.checkins.length, 0)
    assert.equal(state.ledger.length, 0)
    // /ai/config 同口径:checkinReward 为 0
    const view = await service.getQuotaView('u1', 480, new Date('2026-12-09T02:00:00Z'))
    assert.equal(view.checkinReward, 0)
  } finally {
    env.ai.checkinTokens = original
  }
})

test('扣减:不会扣成负数,并写流水', async () => {
  const { createAiService } = await loadService()
  const { db, state } = createFakeDb()
  seedUser(state, 'u1', 1_000)
  const service = createAiService(db, {})
  await service.consumeQuota('u1', 5_000, 'interview')
  assert.equal(state.users[0].aiQuotaBalance, 0)
  assert.equal(state.ledger.length, 1)
  assert.equal(state.ledger[0].reason, 'consume')
  assert.equal(state.ledger[0].delta, -5_000)
  assert.equal(state.ledger[0].refId, 'interview')
  assert.equal(state.ledger[0].balanceAfter, 0)
})

test('管理端加额度:正数增加、负数减少且不为负', async () => {
  const { createAiService } = await loadService()
  const { db, state } = createFakeDb()
  seedUser(state, 'u1', 1_000)
  const service = createAiService(db, {})
  await service.adjustQuota('u1', 2_000, '补偿')
  assert.equal(state.users[0].aiQuotaBalance, 3_000)
  await service.adjustQuota('u1', -99_000, '扣光')
  assert.equal(state.users[0].aiQuotaBalance, 0)
  assert.deepEqual(
    state.ledger.map(l => ({ reason: l.reason, delta: l.delta, refId: l.refId, balanceAfter: l.balanceAfter })),
    [
      { reason: 'admin', delta: 2_000, refId: '补偿', balanceAfter: 3_000 },
      { reason: 'admin', delta: -99_000, refId: '扣光', balanceAfter: 0 },
    ],
  )
})

test('quotaView:反映余额、封顶与今日签到状态', async () => {
  const { createAiService } = await loadService()
  const { db, state } = createFakeDb()
  seedUser(state, 'u1', 1_234)
  const service = createAiService(db, {})
  const view = await service.getQuotaView('u1', 480, new Date('2026-12-09T02:00:00Z'))
  assert.deepEqual(view, {
    balance: 1_234, cap: 5_000_000, checkinReward: 500_000,
    checkedInToday: false, welcomeGranted: false,
  })
})

test('saveKey:SSRF 校验 → 试调 → 加密落库,摘要只留末 4 位', async () => {
  const { createAiService } = await loadService()
  const { db, state } = createFakeDb()
  seedUser(state)
  const service = createAiService(db, {
    lookup: async () => [{ address: '93.184.216.34' }],
    verifyKey: async () => ({ ok: true }),
  })
  const summary = await service.saveKey('u1', {
    baseUrl: 'https://api.example.com/v1/', model: 'my-model', apiKey: 'sk-abcdefghijklmnop1234',
  })
  assert.equal(summary.baseUrl, 'https://api.example.com/v1')
  assert.equal(summary.keyHint, '1234')
  assert.ok(!JSON.stringify(state.keys[0]).includes('sk-abcdefghijklmnop1234'))
  assert.equal(state.keys[0].enabled, true)
})

test('saveKey:试调失败不落库,抛 BYOK_VERIFY_FAILED', async () => {
  const { createAiService } = await loadService()
  const { db, state } = createFakeDb()
  seedUser(state)
  const service = createAiService(db, {
    lookup: async () => [{ address: '93.184.216.34' }],
    verifyKey: async () => ({ ok: false as const, code: 'KEY_INVALID' as const, message: '密钥无效或已过期,请检查后重试' }),
  })
  await assert.rejects(
    () => service.saveKey('u1', { baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'sk-abcdefghijklmnop1234' }),
    (err: any) => err.code === 'BYOK_VERIFY_FAILED' && !err.message.includes('sk-abcdefghijklmnop1234'),
  )
  assert.equal(state.keys.length, 0)
})

test('saveKey:内网地址直接拒绝,不发起试调', async () => {
  const { createAiService } = await loadService()
  const { db, state } = createFakeDb()
  seedUser(state)
  let verified = false
  const service = createAiService(db, {
    lookup: async () => [{ address: '10.0.0.5' }],
    verifyKey: async () => { verified = true; return { ok: true } },
  })
  await assert.rejects(
    () => service.saveKey('u1', { baseUrl: 'https://evil.example.com', model: 'm', apiKey: 'sk-abcdefghijklmnop1234' }),
    (err: any) => err.code === 'BYOK_INVALID_BASE_URL',
  )
  assert.equal(verified, false)
  assert.equal(state.keys.length, 0)
})

test('resolveAccess:启用自带 Key 时走 BYOK 且不扣额度;关闭时回到站长模型', async () => {
  // env 首次加载时一次性求值,之后改 process.env 不生效;直接改已加载的 env 对象,结束后还原
  const { env } = await import('../../config/env')
  const original = env.ai.keySecret
  env.ai.keySecret = Buffer.alloc(32, 7).toString('base64')
  try {
    const { createAiService } = await loadService()
    const { db, state } = createFakeDb()
    seedUser(state, 'u1', 0)
    const service = createAiService(db, {
      lookup: async () => [{ address: '93.184.216.34' }],
      verifyKey: async () => ({ ok: true }),
    })
    await service.saveKey('u1', { baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'sk-abcdefghijklmnop1234' })
    const byok = await service.resolveAccess('u1', 480)
    assert.equal(byok.mode, 'byok')
    assert.equal(byok.llm.source, 'byok')
    assert.equal(byok.llm.baseUrl, 'https://api.example.com/v1')
    assert.equal(byok.llm.apiKey, 'sk-abcdefghijklmnop1234')

    await service.setKeyEnabled('u1', false)
    const owner = await service.resolveAccess('u1', 480)
    assert.equal(owner.mode, 'owner')
    assert.equal(owner.llm.source, 'owner')

    await service.deleteKey('u1')
    assert.equal(await service.getKeySummary('u1'), null)
  } finally {
    env.ai.keySecret = original
  }
})

test('resolveAccess:未配置 AI_KEY_SECRET 时即使库里有记录也回退站长模型', async () => {
  const { env } = await import('../../config/env')
  const original = env.ai.keySecret
  env.ai.keySecret = ''
  try {
    const { createAiService } = await loadService()
    const { db, state } = createFakeDb()
    seedUser(state)
    state.keys.push({
      userGuid: 'u1', baseUrl: 'https://api.example.com/v1', model: 'm',
      apiKeyCipher: 'whatever', keyHint: '1234', enabled: true,
    })
    const service = createAiService(db, {})
    const access = await service.resolveAccess('u1', 480)
    assert.equal(access.mode, 'owner')
  } finally {
    env.ai.keySecret = original
  }
})
