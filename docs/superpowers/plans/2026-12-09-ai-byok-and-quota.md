# AI 自带 Key(BYOK)与额度体系 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让用户可以填自己的大模型 API Key 走自己的账户，未填的用户改为「新手礼包 + 每日签到」的余额制额度，额度用完统一拦截。

**Architecture:** 服务端在现有 AsyncLocalStorage 计量会话上增加「本次用哪套模型配置」，`chatComplete` 优先取会话配置、回退全局 `env.llm`；新增 `aiAccessGate` 中间件做额度拦截与配置解析；额度用 `User.aiQuotaBalance` + `AiQuotaLedger` 流水 + `AiCheckin` 签到表实现；用户 Key 用 AES-256-GCM 加密落 `UserLlmKey`。客户端新增「AI 设置」页承载模式切换、额度卡片、签到与 Key 表单。

**Tech Stack:** 服务端 Koa 2 + TypeScript + Prisma 6 (MySQL) + zod + node:test（tsx）；客户端 Android + Jetpack Compose + Retrofit + kotlinx.serialization + DataStore。

**Spec:** `docs/superpowers/specs/2026-12-09-ai-byok-and-quota-design.md`（执行前请完整读一遍，任务里引用了它的章节号）

## Global Constraints

- **不执行 `git commit` / `git push` / 部署 / OTA 发布。** 本计划每个任务以「验证通过」结束，不以 commit 结束；改动累积后由产品负责人决定何时提交。始终在 `main` 分支工作，不新建分支。
- **不把任何密钥、口令写入仓库或日志**；用户 API Key 的明文永不回显、永不进日志、永不进管理后台。
- 用户可见文案统一用品牌名「日拱」；面向用户称「备考者」，不用「考研人」统称。
- 手机端所有下拉/对话框/选择器**必须站内自制**（Compose 组件），禁止系统下拉与系统弹层。
- 额度数值（新手礼包/签到/封顶/签到间隔）全部走 env，代码里不写死业务数值。
- 数据库变更走 `npx prisma db push`，不写迁移文件；沿用现有 `@@map` 表名映射（用户表是 `users`）。
- 服务端验证命令：`npm run typecheck`、`npm test`、`npm run build`；全量用 `npm run verify`。
- 客户端验证命令（PowerShell，非 Git Bash）：`gradlew.bat :app:testDebugUnitTest`，JDK 17；输出不要接 `tail`（daemon 占管道会假死）。
- 新增的服务端业务逻辑沿用现有依赖注入约定：`createXService(db, deps)` + 内存假库单测 + 文件末尾导出生产实例（参考 `src/modules/account/service.ts`）。
- 单测不连真实数据库、不发真实网络请求；LLM 与 BYOK 验证一律用 stub `globalThis.fetch`。

---

## 阶段划分

- **第一段（Task 1–10）**：数据模型 + 额度 + 签到 + 拦截（灰度默认关）+ 管理端。上线时对现有用户零影响。
- **第二段（Task 11–13）**：BYOK（加密存储、SSRF 防护、保存前试调）。依赖 `AI_KEY_SECRET`。
- **客户端（Task 14–18）**：两段共用同一个「AI 设置」页；Task 14–16 是页面与数据层，Task 17 是拦截提示，Task 18 是端到端验收。

---

### Task 1: 数据模型、环境变量与厂商预设

**Files:**
- Modify: `server/prisma/schema.prisma`（`User` 模型 17–46 行、`LlmUsage` 模型 364–381 行）
- Modify: `server/src/config/env.ts`（`llm` 块结束于 89 行，`llmConfigured` 在 95 行）
- Create: `server/src/modules/ai/providers.ts`
- Test: `server/src/modules/ai/providers.test.ts`

**Interfaces:**
- Produces:
  - `env.ai: { keySecret: string; quotaEnabled: boolean; welcomeTokens: number; checkinTokens: number; quotaCap: number; checkinMinIntervalHours: number }`
  - `byokConfigured(): boolean`
  - `BYOK_PROVIDERS: ReadonlyArray<{ id: string; name: string; baseUrl: string; models: string[] }>`
  - `PLAN_GENERATE_ESTIMATE_TOKENS: number`（= 500000）
  - Prisma 模型：`UserLlmKey`、`AiCheckin`、`AiQuotaLedger`；`User.aiQuotaBalance`、`User.aiWelcomeGrantedAt`；`LlmUsage.source`

- [ ] **Step 1: 改 schema.prisma**

在 `model User` 的字段区（`avatarData` 之后、`profile` 关系之前）加：

```prisma
  // AI 额度:余额制,签到领取,不清零
  aiQuotaBalance     Int       @default(0)
  aiWelcomeGrantedAt DateTime?
```

在 `model User` 的关系区（`llmUsage LlmUsage[]` 之后）加：

```prisma
  llmKey      UserLlmKey?
  checkins    AiCheckin[]
  quotaLedger AiQuotaLedger[]
```

在 `model LlmUsage` 的 `estimated` 之后加一列，并在索引区加一条：

```prisma
  source           String   @default("owner") @db.VarChar(8) // owner(站长模型) / byok(用户自付)
```
```prisma
  @@index([source, createdAt])
```

在文件末尾（`EmailCode` 之后）追加三个模型：

```prisma
// ---------- AI 额度与自带 Key ----------

/// 用户的自带 Key:密文落库,接口永不回显明文
model UserLlmKey {
  id             Int       @id @default(autoincrement())
  userGuid       String    @unique @db.VarChar(36)
  baseUrl        String    @db.VarChar(255)
  model          String    @db.VarChar(64)
  apiKeyCipher   String    @db.Text        // base64(iv(12) | tag(16) | ciphertext)
  keyHint        String    @db.VarChar(12) // 仅末 4 位,仅用于界面展示
  enabled        Boolean   @default(true)  // false = 暂用自己的 Key,回到站长模型
  lastVerifiedAt DateTime?
  lastError      String?   @db.VarChar(200)
  createdAt      DateTime  @default(now())
  updatedAt      DateTime  @updatedAt

  user User @relation(fields: [userGuid], references: [guid], onDelete: Cascade)

  @@map("user_llm_keys")
}

/// 签到记录:自然键保证同一天只签一次
model AiCheckin {
  id            Int      @id @default(autoincrement())
  userGuid      String   @db.VarChar(36)
  dayKey        Int      // 客户端时区下的 epochDay
  grantedTokens Int
  createdAt     DateTime @default(now())

  user User @relation(fields: [userGuid], references: [guid], onDelete: Cascade)

  @@unique([userGuid, dayKey])
  @@index([userGuid, createdAt])
  @@map("ai_checkins")
}

/// 额度流水:余额从哪来、扣到哪去,必须可查
model AiQuotaLedger {
  id           Int      @id @default(autoincrement())
  userGuid     String   @db.VarChar(36)
  delta        Int      // 正数发放,负数扣减
  reason       String   @db.VarChar(16) // welcome / checkin / consume / admin
  refId        String?  @db.VarChar(64) // 关联标识(feature 名 / 管理员备注)
  balanceAfter Int
  createdAt    DateTime @default(now())

  user User @relation(fields: [userGuid], references: [guid], onDelete: Cascade)

  @@index([userGuid, createdAt])
  @@map("ai_quota_ledger")
}
```

- [ ] **Step 2: 校验 schema 并生成客户端**

Run（`server/` 目录下）: `npx prisma validate && npx prisma generate`
Expected: 两条命令都成功，无关系报错。

- [ ] **Step 3: env.ts 加 ai 配置块**

在 `server/src/config/env.ts` 的 `llm: { ... },` 块之后（89 行 `},` 后面）插入：

```ts
  // AI 额度与自带 Key(BYOK)
  ai: {
    /** base64(32 字节);空或长度不对 = BYOK 整体关闭,绝不退化成明文存储 */
    keySecret: process.env.AI_KEY_SECRET ?? '',
    /** 灰度开关:false 时照常发额度与扣减,但不拦截 */
    quotaEnabled: (process.env.AI_QUOTA_ENABLED ?? 'false') === 'true',
    welcomeTokens: positiveNumber(process.env.AI_WELCOME_TOKENS, 3_000_000),
    checkinTokens: positiveNumber(process.env.AI_CHECKIN_TOKENS, 500_000),
    quotaCap: positiveNumber(process.env.AI_QUOTA_CAP, 5_000_000),
    checkinMinIntervalHours: positiveNumber(process.env.AI_CHECKIN_MIN_INTERVAL_HOURS, 20),
  },
```

在文件末尾 `llmConfigured` 之后加：

```ts
/** 自带 Key 的加密密钥是否可用(base64 解码后必须正好 32 字节) */
export function byokConfigured(): boolean {
  const raw = env.ai.keySecret
  if (!raw) return false
  try {
    return Buffer.from(raw, 'base64').length === 32
  } catch {
    return false
  }
}
```

- [ ] **Step 4: 写失败测试（providers 形状）**

创建 `server/src/modules/ai/providers.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { BYOK_PROVIDERS, PLAN_GENERATE_ESTIMATE_TOKENS } from './providers'

test('预设厂商:id 唯一、地址都是 https、必带推荐模型', () => {
  const ids = BYOK_PROVIDERS.map(p => p.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const provider of BYOK_PROVIDERS) {
    if (provider.id === 'custom') {
      assert.equal(provider.baseUrl, '')
      continue
    }
    assert.ok(provider.baseUrl.startsWith('https://'), `${provider.id} 必须 https`)
    assert.ok(provider.models.length > 0, `${provider.id} 至少给一个推荐模型`)
  }
})

test('折算基准与既有单任务告警阈值同量级', () => {
  assert.equal(PLAN_GENERATE_ESTIMATE_TOKENS, 500_000)
})
```

- [ ] **Step 5: 运行测试确认失败**

Run: `npm test -- src/modules/ai/providers.test.ts`
Expected: FAIL —— 找不到模块 `./providers`。

- [ ] **Step 6: 实现 providers.ts**

创建 `server/src/modules/ai/providers.ts`：

```ts
/**
 * 自带 Key 的厂商预设:选中后自动填接口地址与推荐模型名。
 * 模型名以各厂商官方文档为准,新增或改名时先核对文档再改这里。
 */
export type ByokProvider = {
  id: string
  name: string
  /** 空串表示「自定义」,由用户自己填 */
  baseUrl: string
  models: string[]
}

export const BYOK_PROVIDERS: ReadonlyArray<ByokProvider> = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', models: ['deepseek-chat', 'deepseek-reasoner'] },
  { id: 'volcengine', name: '豆包方舟', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', models: ['doubao-1-5-pro-32k-250115'] },
  { id: 'zhipu', name: '智谱', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: ['glm-4-flash', 'glm-4-plus'] },
  { id: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', models: ['deepseek-ai/DeepSeek-V3'] },
  { id: 'dashscope', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen-plus', 'qwen-turbo'] },
  { id: 'moonshot', name: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', models: ['moonshot-v1-8k'] },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', models: ['gpt-4o-mini'] },
  { id: 'custom', name: '自定义', baseUrl: '', models: [] },
]

/** 余额折算成「约 N 次计划生成」的基准;只用于界面换算,不参与任何扣减 */
export const PLAN_GENERATE_ESTIMATE_TOKENS = 500_000
```

- [ ] **Step 7: 运行测试确认通过**

Run: `npm test -- src/modules/ai/providers.test.ts`
Expected: PASS（2 个测试）。

- [ ] **Step 8: 全量类型检查**

Run: `npm run typecheck`
Expected: 无错误。

---

### Task 2: Key 加解密（AES-256-GCM）

**Files:**
- Create: `server/src/modules/ai/cipher.ts`
- Test: `server/src/modules/ai/cipher.test.ts`

**Interfaces:**
- Consumes: `env.ai.keySecret`（Task 1）、`byokConfigured()`
- Produces:
  - `encryptSecret(plain: string): string` —— 返回 `base64(iv | tag | ciphertext)`
  - `decryptSecret(blob: string): string` —— 解密失败返回空串
  - `keyHint(plain: string): string` —— 末 4 位，明文长度不足 4 时返回空串

- [ ] **Step 1: 写失败测试**

创建 `server/src/modules/ai/cipher.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'

const KEY = crypto.randomBytes(32).toString('base64')
process.env.AI_KEY_SECRET = KEY
process.env.DATABASE_URL ??= 'mysql://test:test@127.0.0.1:3306/test'
process.env.JWT_SECRET ??= 'test-secret'

async function loadCipher() {
  return import('./cipher')
}

test('加解密往返:明文能还原,密文里不出现明文', async () => {
  const { encryptSecret, decryptSecret } = await loadCipher()
  const plain = 'sk-abcdefghijklmnop1234'
  const blob = encryptSecret(plain)
  assert.notEqual(blob, plain)
  assert.ok(!blob.includes('sk-abcdef'))
  assert.equal(decryptSecret(blob), plain)
})

test('同一明文两次加密结果不同(随机 IV)', async () => {
  const { encryptSecret } = await loadCipher()
  assert.notEqual(encryptSecret('same'), encryptSecret('same'))
})

test('篡改密文或用错密钥:解密返回空串,不抛错', async () => {
  const { encryptSecret, decryptSecret } = await loadCipher()
  const blob = encryptSecret('sk-secret-value')
  const bytes = Buffer.from(blob, 'base64')
  bytes[bytes.length - 1] ^= 0xff
  assert.equal(decryptSecret(bytes.toString('base64')), '')
  assert.equal(decryptSecret('not-base64-@@@'), '')
})

test('keyHint 只留末 4 位', async () => {
  const { keyHint } = await loadCipher()
  assert.equal(keyHint('sk-abcdefghijklmnop1234'), '1234')
  assert.equal(keyHint('abc'), '')
})

test('密钥不是 32 字节时加密抛错', async () => {
  process.env.AI_KEY_SECRET = Buffer.alloc(16).toString('base64')
  const { encryptSecret } = await import('./cipher')
  assert.throws(() => encryptSecret('x'), /32/)
  process.env.AI_KEY_SECRET = KEY
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/modules/ai/cipher.test.ts`
Expected: FAIL —— 找不到模块 `./cipher`。

- [ ] **Step 3: 实现 cipher.ts**

创建 `server/src/modules/ai/cipher.ts`：

```ts
import crypto from 'node:crypto'
import { env } from '../../config/env'

const IV_BYTES = 12
const TAG_BYTES = 16

/** base64 → 32 字节密钥;长度不对直接抛错,绝不降级成弱加密或明文 */
function secretKey(): Buffer {
  const key = Buffer.from(env.ai.keySecret, 'base64')
  if (key.length !== 32) {
    throw new Error('AI_KEY_SECRET 必须是 base64 编码的 32 字节密钥')
  }
  return key
}

/** 明文 → base64(iv | tag | ciphertext) */
export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(IV_BYTES)
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(), iv)
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64')
}

/** base64(iv | tag | ciphertext) → 明文;任何失败都返回空串,不抛错 */
export function decryptSecret(blob: string): string {
  try {
    const data = Buffer.from(blob, 'base64')
    if (data.length <= IV_BYTES + TAG_BYTES) return ''
    const iv = data.subarray(0, IV_BYTES)
    const tag = data.subarray(IV_BYTES, IV_BYTES + TAG_BYTES)
    const ciphertext = data.subarray(IV_BYTES + TAG_BYTES)
    const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey(), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    return ''
  }
}

/** 只留末 4 位用于界面展示;明文不足 4 位返回空串 */
export function keyHint(plain: string): string {
  return plain.length >= 4 ? plain.slice(-4) : ''
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test -- src/modules/ai/cipher.test.ts`
Expected: PASS（5 个测试）。

- [ ] **Step 5: 类型检查**

Run: `npm run typecheck`
Expected: 无错误。

---

### Task 3: 额度纯函数

**Files:**
- Create: `server/src/modules/ai/quota.ts`
- Test: `server/src/modules/ai/quota.test.ts`

**Interfaces:**
- Produces:
  - `type QuotaView = { balance: number; cap: number; checkinReward: number; checkedInToday: boolean; welcomeGranted: boolean }`
  - `epochDayForOffset(now: Date, offsetMinutes: number): number`
  - `computeCheckinGrant(balance: number, reward: number, cap: number): number`
  - `isQuotaBlocked(mode: 'owner' | 'byok', balance: number, quotaEnabled: boolean): boolean`
  - `quotaView(input: { balance: number; cap: number; checkinReward: number; checkedInToday: boolean; welcomeGranted: boolean }): QuotaView`

- [ ] **Step 1: 写失败测试**

创建 `server/src/modules/ai/quota.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { computeCheckinGrant, epochDayForOffset, isQuotaBlocked, quotaView } from './quota'

test('epochDay:东八区 00:30 属于当天,跨日边界正确', () => {
  // 2026-12-09T16:30Z = 东八区 2026-12-10 00:30
  const now = new Date('2026-12-09T16:30:00Z')
  assert.equal(epochDayForOffset(now, 480), epochDayForOffset(new Date('2026-12-10T10:00:00Z'), 480))
  // 同一时刻在 UTC 口径下仍是 12-09
  assert.equal(epochDayForOffset(now, 0), epochDayForOffset(new Date('2026-12-09T10:00:00Z'), 0))
})

test('签到发放:取奖励与剩余容量的较小值,已封顶发 0', () => {
  assert.equal(computeCheckinGrant(0, 500_000, 5_000_000), 500_000)
  assert.equal(computeCheckinGrant(4_800_000, 500_000, 5_000_000), 200_000)
  assert.equal(computeCheckinGrant(5_000_000, 500_000, 5_000_000), 0)
  assert.equal(computeCheckinGrant(9_000_000, 500_000, 5_000_000), 0)
})

test('拦截判定:BYOK 永不拦,灰度关闭不拦,余额为 0 才拦', () => {
  assert.equal(isQuotaBlocked('owner', 0, true), true)
  assert.equal(isQuotaBlocked('owner', 1, true), false)
  assert.equal(isQuotaBlocked('owner', 0, false), false)
  assert.equal(isQuotaBlocked('byok', 0, true), false)
})

test('quotaView 原样透传并保持字段顺序契约', () => {
  const view = quotaView({ balance: 1, cap: 2, checkinReward: 3, checkedInToday: true, welcomeGranted: false })
  assert.deepEqual(view, { balance: 1, cap: 2, checkinReward: 3, checkedInToday: true, welcomeGranted: false })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/modules/ai/quota.test.ts`
Expected: FAIL —— 找不到模块 `./quota`。

- [ ] **Step 3: 实现 quota.ts**

创建 `server/src/modules/ai/quota.ts`：

```ts
export type AiMode = 'owner' | 'byok'

export type QuotaView = {
  balance: number
  cap: number
  checkinReward: number
  checkedInToday: boolean
  welcomeGranted: boolean
}

/** 客户端时区偏移下的自然日序号(东八区 00:30 属于当天) */
export function epochDayForOffset(now: Date, offsetMinutes: number): number {
  return Math.floor((now.getTime() + offsetMinutes * 60_000) / 86_400_000)
}

/** 签到发放量:奖励与剩余容量的较小值,已封顶发 0 */
export function computeCheckinGrant(balance: number, reward: number, cap: number): number {
  return Math.max(0, Math.min(reward, cap - balance))
}

/** 是否拦截:只有「用站长模型 + 余额耗尽 + 灰度已开」才拦 */
export function isQuotaBlocked(mode: AiMode, balance: number, quotaEnabled: boolean): boolean {
  return mode === 'owner' && quotaEnabled && balance <= 0
}

export function quotaView(input: QuotaView): QuotaView {
  return {
    balance: input.balance,
    cap: input.cap,
    checkinReward: input.checkinReward,
    checkedInToday: input.checkedInToday,
    welcomeGranted: input.welcomeGranted,
  }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test -- src/modules/ai/quota.test.ts`
Expected: PASS（4 个测试）。

- [ ] **Step 5: 类型检查**

Run: `npm run typecheck`
Expected: 无错误。

---

### Task 4: 额度服务（新手礼包 / 签到 / 扣减 / 流水）

**Files:**
- Create: `server/src/modules/ai/service.ts`
- Test: `server/src/modules/ai/service.test.ts`

**Interfaces:**
- Consumes: `env.ai.*`、`computeCheckinGrant`、`epochDayForOffset`、`quotaView`（Task 3）
- Produces:
  - `export interface AiDb { user: {...}; aiCheckin: {...}; aiQuotaLedger: {...}; userLlmKey: {...}; $transaction<T>(fn): Promise<T>; $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number> }`
  - `createAiService(db: AiDb, deps: AiDeps): AiService`
  - `AiService` 方法：`ensureWelcomeGranted(userGuid)`、`getQuotaView(userGuid, utcOffsetMinutes, now?)`、`checkin(userGuid, utcOffsetMinutes, now?)`、`consumeQuota(userGuid, tokens, refId)`、`adjustQuota(userGuid, delta, note)`
  - `export const aiService: AiService`（生产实例）

- [ ] **Step 1: 写失败测试**

创建 `server/src/modules/ai/service.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DATABASE_URL ??= 'mysql://test:test@127.0.0.1:3306/test'
process.env.JWT_SECRET ??= 'test-secret'
process.env.AI_WELCOME_TOKENS = '3000000'
process.env.AI_CHECKIN_TOKENS = '500000'
process.env.AI_QUOTA_CAP = '5000000'
process.env.AI_CHECKIN_MIN_INTERVAL_HOURS = '20'

type Row = Record<string, any>

/** 内存假库:够用即可,只覆盖本服务用到的 4 张表与一个原子扣减语句 */
function createFakeDb() {
  const state = {
    users: [] as Row[],
    checkins: [] as Row[],
    ledger: [] as Row[],
    keys: [] as Row[],
  }
  let seq = 1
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
          throw new Error('duplicate checkin')
        }
        state.checkins.push(row)
        return row
      },
    },
    aiQuotaLedger: { create: async ({ data }: any) => ({ id: seq++, ...data }) },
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
    /** GREATEST(0, balance - ?) 的等价实现 */
    $executeRawUnsafe: async (_query: string, tokens: number, guid: string) => {
      const row = state.users.find(u => u.guid === guid)
      if (!row) return 0
      row.aiQuotaBalance = Math.max(0, row.aiQuotaBalance - tokens)
      return 1
    },
    $transaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => fn(db),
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
})

test('扣减:不会扣成负数,并写流水', async () => {
  const { createAiService } = await loadService()
  const { db, state } = createFakeDb()
  seedUser(state, 'u1', 1_000)
  const service = createAiService(db, {})
  await service.consumeQuota('u1', 5_000, 'interview')
  assert.equal(state.users[0].aiQuotaBalance, 0)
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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/modules/ai/service.test.ts`
Expected: FAIL —— 找不到模块 `./service`。

- [ ] **Step 3: 实现 service.ts**

创建 `server/src/modules/ai/service.ts`：

```ts
import { prisma } from '../../shared/prisma'
import { env } from '../../config/env'
import { ApiError } from '../../middlewares/error'
import { computeCheckinGrant, epochDayForOffset, quotaView, type QuotaView } from './quota'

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

export interface AiDeps {}

export type CheckinResult = {
  granted: number
  balance: number
  alreadyCheckedIn: boolean
  capped: boolean
}

const HOUR_MS = 3_600_000

export function createAiService(db: AiDb, _deps: AiDeps) {
  const welcomeTokens = () => env.ai.welcomeTokens
  const cap = () => env.ai.quotaCap
  const reward = () => env.ai.checkinTokens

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
    const dayKey = epochDayForOffset(now, utcOffsetMinutes)
    const last = await db.aiCheckin.findFirst({
      where: { userGuid }, orderBy: { createdAt: 'desc' },
    })
    const tooSoon = last !== null && now.getTime() - new Date(last.createdAt).getTime() < env.ai.checkinMinIntervalHours * HOUR_MS
    if (tooSoon) {
      const user = await db.user.findUnique({ where: { guid: userGuid }, select: { aiQuotaBalance: true } })
      return { granted: 0, balance: user?.aiQuotaBalance ?? 0, alreadyCheckedIn: true, capped: false }
    }
    return db.$transaction(async tx => {
      const user = await tx.user.findUnique({ where: { guid: userGuid }, select: { aiQuotaBalance: true } })
      const balance = user?.aiQuotaBalance ?? 0
      const granted = computeCheckinGrant(balance, reward(), cap())
      try {
        await tx.aiCheckin.create({ data: { userGuid, dayKey, grantedTokens: granted, createdAt: now } })
      } catch {
        // 唯一约束兜住并发:当天已被另一请求签过
        return { granted: 0, balance, alreadyCheckedIn: true, capped: false }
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

  return { ensureWelcomeGranted, getQuotaView, checkin, consumeQuota, adjustQuota }
}

export type AiService = ReturnType<typeof createAiService>

export const aiService: AiService = createAiService(prisma as unknown as AiDb, {})
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test -- src/modules/ai/service.test.ts`
Expected: PASS（7 个测试）。

- [ ] **Step 5: 类型检查**

Run: `npm run typecheck`
Expected: 无错误。

---

### Task 5: LLM 客户端按请求上下文选配置

**Files:**
- Modify: `server/src/shared/llm/usage.ts`（`LlmUsageEvent` 4–11 行、`Store` 26–27 行、`recordLlmUsage` 84–86 行、`runWithAiUsage` 103–126 行）
- Modify: `server/src/shared/llm/client.ts`（`chatComplete` 72–80 行、`toUsageEvent` 49–69 行）
- Test: `server/src/shared/llm/client.test.ts`（追加 3 个测试）

**Interfaces:**
- Consumes: 无
- Produces:
  - `type ResolvedLlmConfig = { baseUrl: string; apiKey: string; model: string; timeoutMs: number; maxTokens: number; source: 'owner' | 'byok' }`
  - `currentLlmConfig(): ResolvedLlmConfig | null`
  - `runWithAiUsage(userGuid, fn, options?: RunWithAiUsageOptions & { llm?: ResolvedLlmConfig })`
  - `LlmUsageEvent.source: 'owner' | 'byok'`

- [ ] **Step 1: 写失败测试**

在 `server/src/shared/llm/client.test.ts` 末尾追加：

```ts
test('上下文带 BYOK 配置:请求打到用户的地址并带用户的 Key', async () => {
  const { chatComplete } = await loadClient()
  const calls: Array<{ url: string; auth: string; model: string }> = []
  const original = globalThis.fetch
  globalThis.fetch = (async (url: any, init: any) => {
    calls.push({
      url: String(url),
      auth: init.headers.Authorization,
      model: JSON.parse(init.body).model,
    })
    return new Response(JSON.stringify(reply('好', { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 })), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch
  let captured: LlmUsageEvent[] = []
  try {
    const text = await runWithAiUsage('u1', () => chatComplete({
      feature: 'interview',
      messages: [{ role: 'user', content: 'hi' }],
    }), {
      llm: {
        baseUrl: 'https://user.example.com/v1', apiKey: 'sk-user-key', model: 'user-model',
        timeoutMs: 5_000, maxTokens: 256, source: 'byok',
      },
      flush: async (_guid, events) => { captured = events },
    })
    assert.equal(text, '好')
    assert.equal(calls[0].url, 'https://user.example.com/v1/chat/completions')
    assert.equal(calls[0].auth, 'Bearer sk-user-key')
    assert.equal(calls[0].model, 'user-model')
    assert.equal(captured[0].source, 'byok')
  } finally {
    globalThis.fetch = original
  }
})

test('BYOK 上下文里 vision 请求同样走用户的配置', async () => {
  const { chatComplete } = await loadClient()
  const calls: string[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (url: any) => {
    calls.push(String(url))
    return new Response(JSON.stringify(reply('ok')), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  try {
    await runWithAiUsage('u1', () => chatComplete({
      feature: 'timetable_ocr', vision: true,
      messages: [{ role: 'user', content: 'x' }],
    }), {
      llm: {
        baseUrl: 'https://user.example.com/v1', apiKey: 'sk-user-key', model: 'user-model',
        timeoutMs: 5_000, maxTokens: 256, source: 'byok',
      },
      flush: async () => {},
    })
    assert.equal(calls[0], 'https://user.example.com/v1/chat/completions')
  } finally {
    globalThis.fetch = original
  }
})

test('无上下文时回退全局 env.llm,行为不变', async () => {
  const { chatComplete } = await loadClient()
  const calls: string[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (url: any) => {
    calls.push(String(url))
    return new Response(JSON.stringify(reply('ok')), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  try {
    await chatComplete({ feature: 'interview', messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(calls[0], 'https://fake.local/chat/completions')
  } finally {
    globalThis.fetch = original
  }
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/shared/llm/client.test.ts`
Expected: FAIL —— `runWithAiUsage` 不认识 `llm` 选项 / 事件缺 `source`。

- [ ] **Step 3: 改 usage.ts**

把 `LlmUsageEvent` 改为：

```ts
export type LlmUsageEvent = {
  feature: string
  model: string
  promptTokens: number
  completionTokens: number
  totalTokens: number
  estimated: boolean
  /** owner = 站长模型(扣额度);byok = 用户自付(不扣) */
  source: 'owner' | 'byok'
}
```

在 `RunWithAiUsageOptions` 之后追加：

```ts
/** 本次请求实际使用的模型配置;由 aiAccessGate 解析后经 aiUsageMeter 传入 */
export type ResolvedLlmConfig = {
  baseUrl: string
  apiKey: string
  model: string
  timeoutMs: number
  maxTokens: number
  source: 'owner' | 'byok'
}
```

把 `Store` 与 `runWithAiUsage` 的选项改为：

```ts
type Store = { events: LlmUsageEvent[]; llm?: ResolvedLlmConfig }
```

```ts
export async function runWithAiUsage<T>(
  userGuid: string,
  fn: () => Promise<T>,
  options: RunWithAiUsageOptions & { llm?: ResolvedLlmConfig } = {},
): Promise<T> {
  const store: Store = { events: [], llm: options.llm }
```

并在 `recordLlmUsage` 之后追加：

```ts
/** 当前请求的模型配置;无上下文(脚本/单测/老路径)返回 null,调用方回退全局 env.llm */
export function currentLlmConfig(): ResolvedLlmConfig | null {
  return storage.getStore()?.llm ?? null
}
```

- [ ] **Step 4: 改 client.ts**

把 `toUsageEvent` 的两个 return 补上 `source`，并让签名接收来源：

```ts
function toUsageEvent(
  options: ChatOptions,
  model: string,
  rawUsage: unknown,
  content: string | null,
  source: 'owner' | 'byok',
): LlmUsageEvent {
  const normalized = normalizeUsage(rawUsage)
  if (normalized) {
    return { feature: options.feature, model, ...normalized, estimated: false, source }
  }
  const promptTokens = estimatePromptTokens(options.messages)
  const completionTokens = estimateTokens(content ?? '')
  return {
    feature: options.feature,
    model,
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    estimated: true,
    source,
  }
}
```

把 `chatComplete` 开头的配置解析（原 73–79 行）改为：

```ts
  // 会话上下文里有用户自带 Key 的配置就用它(对话与识图同一套);否则回退全局 env
  const contextual = currentLlmConfig()
  const config = contextual ?? (options.vision ? env.llm.vision : env.llm)
  if (!contextual && options.vision && (!config.apiKey || !config.model)) {
    throw new LlmError('NOT_CONFIGURED', '未配置视觉模型(需要 LLM_VISION_API_KEY 与 LLM_VISION_MODEL)')
  }
  if (!config.apiKey) {
    throw new LlmError('NOT_CONFIGURED', '未配置 LLM_API_KEY')
  }
```

把记录用量那一行（原 142 行）改为：

```ts
      recordLlmUsage(toUsageEvent(options, config.model, payload?.usage, content, contextual?.source ?? 'owner'))
```

在文件顶部 import 里加上 `currentLlmConfig`：

```ts
import {
  estimatePromptTokens, estimateTokens, normalizeUsage, recordLlmUsage, currentLlmConfig,
  type LlmUsageEvent,
} from './usage'
```

- [ ] **Step 5: 运行测试确认通过**

Run: `npm test -- src/shared/llm/client.test.ts`
Expected: PASS（原 4 个 + 新 3 个）。

- [ ] **Step 6: 跑全量服务端测试**

Run: `npm test`
Expected: 全绿。若其他测试构造了 `LlmUsageEvent` 字面量而缺 `source`，按报错补上 `'owner'`。

- [ ] **Step 7: 类型检查**

Run: `npm run typecheck`
Expected: 无错误。

---

### Task 6: aiAccessGate 中间件（额度拦截）

**Files:**
- Create: `server/src/middlewares/aiAccess.ts`
- Test: `server/src/middlewares/aiAccess.test.ts`

**Interfaces:**
- Consumes: `isQuotaBlocked`（Task 3）、`aiService`（Task 4）、`env.ai.quotaEnabled`
- Produces:
  - `type AiAccess = { mode: 'owner' | 'byok'; llm: ResolvedLlmConfig; quota: QuotaView }`
  - `aiAccessGate(deps?: { resolveAccess?: (userGuid: string) => Promise<AiAccess> }): Koa middleware`
  - `declare module 'koa' { interface DefaultState { aiAccess?: AiAccess } }`

- [ ] **Step 1: 写失败测试**

创建 `server/src/middlewares/aiAccess.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { aiAccessGate, type AiAccess } from './aiAccess'

const quota = (balance: number) => ({
  balance, cap: 5_000_000, checkinReward: 500_000, checkedInToday: false, welcomeGranted: true,
})

const ownerAccess = (balance: number): AiAccess => ({
  mode: 'owner',
  llm: { baseUrl: 'https://fake.local', apiKey: 'k', model: 'm', timeoutMs: 1000, maxTokens: 100, source: 'owner' },
  quota: quota(balance),
})

test('未登录直接放行', async () => {
  let resolved = false
  const ctx: any = { state: {} }
  await aiAccessGate({ resolveAccess: async () => { resolved = true; return ownerAccess(0) } })(ctx, async () => {})
  assert.equal(resolved, false)
})

test('余额耗尽且灰度已开:抛 402 AI_QUOTA_EXCEEDED 并带 quota', async () => {
  process.env.AI_QUOTA_ENABLED = 'true'
  const { aiAccessGate: gate } = await import('./aiAccess')
  const ctx: any = { state: { auth: { userGuid: 'u1', deviceId: 1 } } }
  await assert.rejects(
    () => gate({ resolveAccess: async () => ownerAccess(0) })(ctx, async () => {}),
    (err: any) => err.code === 'AI_QUOTA_EXCEEDED' && err.status === 402 && err.details.quota.balance === 0,
  )
  process.env.AI_QUOTA_ENABLED = 'false'
})

test('灰度关闭:余额为 0 也放行', async () => {
  process.env.AI_QUOTA_ENABLED = 'false'
  const { aiAccessGate: gate } = await import('./aiAccess')
  let called = false
  const ctx: any = { state: { auth: { userGuid: 'u1', deviceId: 1 } } }
  await gate({ resolveAccess: async () => ownerAccess(0) })(ctx, async () => { called = true })
  assert.equal(called, true)
})

test('BYOK 模式:余额为 0 也放行', async () => {
  process.env.AI_QUOTA_ENABLED = 'true'
  const { aiAccessGate: gate } = await import('./aiAccess')
  let called = false
  const ctx: any = { state: { auth: { userGuid: 'u1', deviceId: 1 } } }
  await gate({
    resolveAccess: async () => ({ ...ownerAccess(0), mode: 'byok', llm: { ...ownerAccess(0).llm, source: 'byok' } }),
  })(ctx, async () => { called = true })
  assert.equal(called, true)
  process.env.AI_QUOTA_ENABLED = 'false'
})

test('放行时把解析结果写进 ctx.state.aiAccess', async () => {
  const { aiAccessGate: gate } = await import('./aiAccess')
  const ctx: any = { state: { auth: { userGuid: 'u1', deviceId: 1 } } }
  await gate({ resolveAccess: async () => ownerAccess(1_000) })(ctx, async () => {})
  assert.equal(ctx.state.aiAccess.mode, 'owner')
  assert.equal(ctx.state.aiAccess.quota.balance, 1_000)
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/middlewares/aiAccess.test.ts`
Expected: FAIL —— 找不到模块 `./aiAccess`。

- [ ] **Step 3: 实现 aiAccess.ts**

创建 `server/src/middlewares/aiAccess.ts`：

```ts
import { Context, Next } from 'koa'
import { env } from '../config/env'
import { ApiError } from './error'
import { isQuotaBlocked, type QuotaView } from '../modules/ai/quota'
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
  resolveAccess?: (userGuid: string) => Promise<AiAccess>
}

/**
 * AI 入口的准入闸门:解析本次用哪套模型配置,并在额度耗尽时拦截。
 * 必须注册在 requireAuth 之后、aiUsageMeter 之前。
 */
export function aiAccessGate(deps: AiAccessDeps = {}) {
  return async (ctx: Context, next: Next) => {
    const userGuid = ctx.state.auth?.userGuid
    if (!userGuid) {
      await next()
      return
    }
    const resolve = deps.resolveAccess ?? defaultResolveAccess
    const access = await resolve(userGuid)
    ctx.state.aiAccess = access
    if (isQuotaBlocked(access.mode, access.quota.balance, env.ai.quotaEnabled)) {
      throw new ApiError(402, 'AI_QUOTA_EXCEEDED', '免费额度已用完,签到或填写自己的 API Key 后可继续使用', {
        quota: access.quota,
      })
    }
    await next()
  }
}

/** 生产默认解析:第二段(Task 12)会把 BYOK 分支接进来,当前只走站长模型 */
async function defaultResolveAccess(userGuid: string): Promise<AiAccess> {
  const { aiService } = await import('../modules/ai/service')
  await aiService.ensureWelcomeGranted(userGuid)
  const quota = await aiService.getQuotaView(userGuid, 480)
  return {
    mode: 'owner',
    llm: {
      baseUrl: env.llm.baseUrl,
      apiKey: env.llm.apiKey,
      model: env.llm.model,
      timeoutMs: env.llm.timeoutMs,
      maxTokens: env.llm.maxTokens,
      source: 'owner',
    },
    quota,
  }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test -- src/middlewares/aiAccess.test.ts`
Expected: PASS（5 个测试）。

- [ ] **Step 5: 类型检查**

Run: `npm run typecheck`
Expected: 无错误。

---

### Task 7: 计量中间件带上模型配置并扣额度，6 个入口注册闸门

**Files:**
- Modify: `server/src/middlewares/aiUsage.ts`（整文件 22 行）
- Modify: `server/src/modules/planning/routes.ts`（153、164、200、216、241、326 行附近的中间件链）
- Modify: `server/src/modules/planning/service.ts`（`startGeneration` 签名 ~1570 行、`runWithAiUsage` 调用 1585 行）
- Test: `server/src/middlewares/aiUsage.test.ts`（追加 2 个测试）

**Interfaces:**
- Consumes: `AiAccess`（Task 6）、`aiService.consumeQuota`（Task 4）、`ResolvedLlmConfig`（Task 5）
- Produces:
  - `aiUsageMeter(options?)` 现在读取 `ctx.state.aiAccess?.llm` 并在 flush 里扣额度
  - `planningService.startGeneration(userGuid, onUpdate?, options?, llm?)`

- [ ] **Step 1: 写失败测试**

在 `server/src/middlewares/aiUsage.test.ts` 末尾追加（顶部 import 补 `runWithAiUsage` 已有则不用改）：

```ts
const byokEvent: LlmUsageEvent = { ...event, source: 'byok' }
const ownerEvent: LlmUsageEvent = { ...event, source: 'owner' }

test('把 ctx.state.aiAccess.llm 传进计量会话', async () => {
  let seen: string | null = null
  const ctx: any = {
    state: {
      auth: { userGuid: 'u1', deviceId: 7 },
      aiAccess: {
        mode: 'byok',
        llm: { baseUrl: 'https://u', apiKey: 'k', model: 'm', timeoutMs: 1, maxTokens: 1, source: 'byok' },
        quota: { balance: 0, cap: 1, checkinReward: 1, checkedInToday: false, welcomeGranted: true },
      },
    },
    body: null,
  }
  await aiUsageMeter({ flush: async () => {} })(ctx, async () => {
    seen = currentLlmConfig()?.source ?? null
  })
  assert.equal(seen, 'byok')
})

test('flush 只对 owner 来源扣额度', async () => {
  const consumed: number[] = []
  const ctx: any = { state: { auth: { userGuid: 'u1', deviceId: 7 } }, body: null }
  await aiUsageMeter({
    flush: async (_guid, events) => { events.forEach(e => { if (e.source === 'owner') consumed.push(e.totalTokens) }) },
  })(ctx, async () => {
    recordLlmUsage(ownerEvent)
    recordLlmUsage(byokEvent)
  })
  assert.deepEqual(consumed, [3])
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/middlewares/aiUsage.test.ts`
Expected: FAIL —— `currentLlmConfig` 未导入 / 事件缺 `source`。

- [ ] **Step 3: 重写 aiUsage.ts**

`server/src/middlewares/aiUsage.ts` 全文改为：

```ts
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
```

- [ ] **Step 4: 路由注册闸门**

在 `server/src/modules/planning/routes.ts` 顶部 import 区加：

```ts
import { aiAccessGate } from '../../middlewares/aiAccess'
```

把 6 个 AI 入口的中间件链按下面逐个改（只加 `aiAccessGate()`，其余不动）：

| 行 | 原来 | 改成 |
| --- | --- | --- |
| 153 | `requireAuth, apiLimit(), aiUsageMeter()` | `requireAuth, apiLimit(), aiAccessGate(), aiUsageMeter()` |
| 164 | `requireAuth, apiLimit()`（`/plans/generate/jobs`） | `requireAuth, apiLimit(), aiAccessGate()` |
| 200 | `requireAuth, apiLimit(), aiUsageMeter()` | `requireAuth, apiLimit(), aiAccessGate(), aiUsageMeter()` |
| 216 | `requireAuth, apiLimit(), aiUsageMeter()` | `requireAuth, apiLimit(), aiAccessGate(), aiUsageMeter()` |
| 241 | `requireAuth, apiLimit(), aiUsageMeter()` | `requireAuth, apiLimit(), aiAccessGate(), aiUsageMeter()` |
| 326 | `requireAuth, apiLimit(), aiUsageMeter()` | `requireAuth, apiLimit(), aiAccessGate(), aiUsageMeter()` |

并把 `/plans/generate/jobs` 的处理体里 `planningService.startGeneration(...)` 的调用改为多传一个参数：

```ts
  const { jobId, job } = await planningService.startGeneration(userGuid, updated => {
    hub.sendToUser(userGuid, { type: 'planGeneration', job: updated, serverTime: Date.now() }, deviceId)
    if (updated.status === 'done') notifyPlanChanged(userGuid, deviceId)
  }, dropNulls(parsed.data ?? {}), ctx.state.aiAccess?.llm)
```

- [ ] **Step 5: startGeneration 透传模型配置**

在 `server/src/modules/planning/service.ts`：

1. import 区加 `type ResolvedLlmConfig`：
```ts
import { runWithAiUsage, type ResolvedLlmConfig } from '../../shared/llm/usage'
```

2. 签名改为：
```ts
    async startGeneration(
      userGuid: string, onUpdate?: (job: PlanGenerationJob) => void, options: GenerateOptions = {},
      llm?: ResolvedLlmConfig,
    ): Promise<{ jobId: string; job: PlanGenerationJob }> {
```

3. 后台任务的 `runWithAiUsage` 调用改为（传入 `llm` 与带扣减的 flush）：
```ts
      void runWithAiUsage(userGuid, async () => {
        // ...原有 try/catch 不变...
      }, {
        llm,
        flush: createQuotaFlush(),
        onFinish: summary => {
          if (finalPatch) push({ ...finalPatch, usage: summary })
          aiAlert.warnIfJobExceeds(summary.totalTokens, job.id)
          void aiAlert.checkDailyTokenAlert()
        },
      })
```
并在文件顶部 import 区加：
```ts
import { createQuotaFlush } from '../../middlewares/aiUsage'
```

- [ ] **Step 6: 课表识图预检兼容 BYOK**

`server/src/modules/planning/service.ts` 的 `parseTimetable`（~1707 行）现在写的是：

```ts
      if (!ai.parseTimetable || !visionConfigured()) {
        throw new ApiError(503, 'AI_VISION_NOT_CONFIGURED', '尚未配置视觉模型,暂时无法识别课表图片,请手动填写固定占用')
      }
```

用了自带 Key 的用户走的是**自己的**视觉模型，不该被站长没配视觉模型卡住。改成：

```ts
      // 自带 Key 的请求由会话配置决定视觉模型,不再依赖站长是否配置了 LLM_VISION_*
      if (!ai.parseTimetable || !(currentLlmConfig() || visionConfigured())) {
        throw new ApiError(503, 'AI_VISION_NOT_CONFIGURED', '尚未配置视觉模型,暂时无法识别课表图片,请手动填写固定占用')
      }
```

并在该文件 import 区把 `currentLlmConfig` 一并引出（与 Step 5 的 `runWithAiUsage` 同一模块）：

```ts
import { runWithAiUsage, currentLlmConfig, type ResolvedLlmConfig } from '../../shared/llm/usage'
```

- [ ] **Step 7: 运行测试确认通过**

Run: `npm test -- src/middlewares/aiUsage.test.ts`
Expected: PASS（原 2 个 + 新 2 个）。

- [ ] **Step 8: 全量测试与类型检查**

Run: `npm test && npm run typecheck`
Expected: 全绿。

---

### Task 8: /ai/config 与 /ai/checkin 路由

**Files:**
- Create: `server/src/modules/ai/routes.ts`
- Modify: `server/src/app.ts`（37 行 `usageRoutes` 之后）
- Test: `server/src/modules/ai/routes.test.ts`

**Interfaces:**
- Consumes: `aiService`（Task 4）、`BYOK_PROVIDERS`/`PLAN_GENERATE_ESTIMATE_TOKENS`（Task 1）、`byokConfigured`（Task 1）、`normalizeUtcOffset`（`modules/usage/service.ts`）
- Produces:
  - `GET /api/v1/ai/config`
  - `POST /api/v1/ai/checkin`
  - `export default router`

- [ ] **Step 1: 写失败测试**

创建 `server/src/modules/ai/routes.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DATABASE_URL ??= 'mysql://test:test@127.0.0.1:3306/test'
process.env.JWT_SECRET ??= 'test-secret'

async function loadRoutes() {
  const mod = await import('./routes')
  return mod.default
}

function findLayer(router: any, method: string, path: string) {
  return router.stack.find((l: any) => l.methods.includes(method) && l.path === path)
}

test('config 路由已注册', async () => {
  const router = await loadRoutes()
  assert.ok(findLayer(router, 'GET', '/api/v1/ai/config'))
  assert.ok(findLayer(router, 'POST', '/api/v1/ai/checkin'))
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/modules/ai/routes.test.ts`
Expected: FAIL —— 找不到模块 `./routes`。

- [ ] **Step 3: 实现 routes.ts**

创建 `server/src/modules/ai/routes.ts`：

```ts
import Router from '@koa/router'
import { requireAuth } from '../../middlewares/auth'
import { rateLimit } from '../../middlewares/ratelimit'
import { byokConfigured } from '../../config/env'
import { normalizeUtcOffset } from '../usage/service'
import { aiService } from './service'
import { BYOK_PROVIDERS, PLAN_GENERATE_ESTIMATE_TOKENS } from './providers'

const router = new Router({ prefix: '/api/v1/ai' })

const checkinLimit = rateLimit({
  name: 'ai-checkin', max: 10, windowMs: 60_000,
  key: ctx => ctx.state.auth?.userGuid ?? 'anonymous',
})

/** 当前生效的模式、额度与厂商预设;首次访问顺带补发新手礼包 */
router.get('/config', requireAuth, async ctx => {
  const userGuid = ctx.state.auth!.userGuid
  const offset = normalizeUtcOffset(ctx.query.utcOffsetMinutes)
  await aiService.ensureWelcomeGranted(userGuid)
  ctx.body = {
    mode: 'owner',
    byokAvailable: byokConfigured(),
    byok: null,
    quota: await aiService.getQuotaView(userGuid, offset),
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

export default router
```

- [ ] **Step 4: 挂载到 app.ts**

在 `server/src/app.ts` 的 import 区加：

```ts
import aiRoutes from './modules/ai/routes'
```

在 `app.use(usageRoutes.routes())...` 之后加：

```ts
  app.use(aiRoutes.routes()).use(aiRoutes.allowedMethods())
```

- [ ] **Step 5: 运行测试确认通过**

Run: `npm test -- src/modules/ai/routes.test.ts`
Expected: PASS。

- [ ] **Step 6: 全量验证**

Run: `npm run verify`
Expected: typecheck、全部测试、build 全部通过。

---

### Task 9: 用量接口带额度、管理端分来源统计与手动加额度

**Files:**
- Modify: `server/src/modules/usage/service.ts`（`buildAdminUsage` 99–140 行、`getUserUsage` 143–160 行、`getAdminUsage` 172–197 行）
- Modify: `server/src/modules/usage/routes.ts`（8–11 行）
- Modify: `server/src/modules/admin/routes.ts`（文件末尾追加一个路由）
- Test: `server/src/modules/usage/service.test.ts`（新建）

**Interfaces:**
- Consumes: `aiService`（Task 4）
- Produces:
  - `AdminUsage.bySource: Array<{ source: string; totalTokens: number; calls: number }>`
  - `AdminUsage.byokUsers: number`
  - `getUserUsage(...)` 返回值新增 `quota: QuotaView`
  - `POST /api/v1/admin/quota`

- [ ] **Step 1: 写失败测试**

创建 `server/src/modules/usage/service.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildAdminUsage } from './service'

const row = (source: string, totalTokens: number, userGuid = 'u1') => ({
  userGuid, feature: 'interview', promptTokens: 1, completionTokens: 1,
  totalTokens, estimated: false, source,
})

test('管理端按来源分组:站长模型与用户自付分开', () => {
  const usage = buildAdminUsage({
    rows: [row('owner', 100), row('owner', 50), row('byok', 900, 'u2')],
    users: [{ guid: 'u1', username: 'a' }, { guid: 'u2', username: 'b' }],
    days: 30,
    now: new Date('2026-12-09T00:00:00Z'),
    priceInPer1M: 0,
    priceOutPer1M: 0,
  })
  assert.deepEqual(usage.bySource, [
    { source: 'byok', totalTokens: 900, calls: 1 },
    { source: 'owner', totalTokens: 150, calls: 2 },
  ])
  assert.equal(usage.byokUsers, 1)
})

test('成本估算只算站长模型部分', () => {
  const usage = buildAdminUsage({
    rows: [row('owner', 1_000_000), row('byok', 1_000_000, 'u2')],
    users: [],
    days: 30,
    now: new Date('2026-12-09T00:00:00Z'),
    priceInPer1M: 2,
    priceOutPer1M: 0,
  })
  assert.equal(usage.estimatedCostCny, 2)
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/modules/usage/service.test.ts`
Expected: FAIL —— `bySource` / `byokUsers` 不存在，成本仍按全量算。

- [ ] **Step 3: 改 usage/service.ts**

1. `UsageCountRow` 加一列：
```ts
export type UsageCountRow = {
  userGuid?: string
  feature: string
  promptTokens: number
  completionTokens: number
  totalTokens: number
  estimated: boolean
  source?: string
  createdAt?: Date
}
```

2. `AdminUsage` 类型加两字段：
```ts
export type AdminUsage = {
  days: number
  totals: UsageSummary & { activeUsers: number }
  topUsers: AdminUsageUser[]
  byFeature: UsageFeatureSummary[]
  bySource: Array<{ source: string; totalTokens: number; calls: number }>
  byokUsers: number
  estimatedCostCny: number | null
}
```

3. 在 `buildAdminUsage` 的 return 之前加：
```ts
  const sourceOf = (item: UsageCountRow) => item.source ?? 'owner'
  const bySourceMap = new Map<string, { totalTokens: number; calls: number }>()
  for (const item of rows) {
    const entry = bySourceMap.get(sourceOf(item)) ?? { totalTokens: 0, calls: 0 }
    entry.totalTokens += item.totalTokens
    entry.calls += 1
    bySourceMap.set(sourceOf(item), entry)
  }
  const bySource = [...bySourceMap.entries()]
    .map(([source, v]) => ({ source, ...v }))
    .sort((a, b) => b.totalTokens - a.totalTokens)
  const byokUsers = new Set(rows.filter(item => sourceOf(item) === 'byok').map(item => item.userGuid)).size
```

4. `buildAdminUsage` 的 return 改为：
```ts
  return {
    days: input.days,
    totals: { ...summarizeRows(rows), activeUsers: perUser.size },
    topUsers,
    byFeature: summarizeByFeature(rows),
    bySource,
    byokUsers,
    estimatedCostCny: estimateCostCny(rows.filter(item => sourceOf(item) === 'owner'), input.priceInPer1M, input.priceOutPer1M),
  }
```

5. `getUserUsage` 的返回加 `quota`（在函数体内 import `aiService` 避免循环依赖）：
```ts
export async function getUserUsage(userGuid: string, utcOffsetMinutes: number, now = new Date()) {
  const todayStart = dayStartForOffset(now, utcOffsetMinutes)
  const monthStart = monthStartForOffset(now, utcOffsetMinutes)
  const rows = await prisma.llmUsage.findMany({
    where: { userGuid, createdAt: { gte: monthStart } },
    select: {
      feature: true, promptTokens: true, completionTokens: true,
      totalTokens: true, estimated: true, source: true, createdAt: true,
    },
    orderBy: { createdAt: 'asc' },
  })
  const todayRows = rows.filter(item => item.createdAt >= todayStart)
  const { aiService } = await import('../ai/service')
  return {
    today: summarizeRows(todayRows),
    month: summarizeRows(rows),
    byFeature: summarizeByFeature(rows),
    quota: await aiService.getQuotaView(userGuid, utcOffsetMinutes, now),
  }
}
```

6. `getAdminUsage` 的 select 加 `source: true`。

- [ ] **Step 4: 改 admin/routes.ts**

在文件末尾（`export default router` 之前）追加：

```ts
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
  const balance = await aiService.adjustQuota(user.guid, Number(body.delta), body.note ?? null)
  ctx.body = { userGuid: user.guid, balance, serverTime: Date.now() }
})
```

- [ ] **Step 5: 运行测试确认通过**

Run: `npm test -- src/modules/usage/service.test.ts`
Expected: PASS（2 个测试）。

- [ ] **Step 6: 全量验证**

Run: `npm run verify`
Expected: 全部通过。

---

### Task 10: 配置文档、隐私政策与管理后台展示

**Files:**
- Modify: `server/.env.example`（LLM 段 41–73 行之后）
- Modify: `server/docker-compose.yml`（api 服务的 environment 段）
- Modify: `server/public/privacy.html`
- Modify: `server/public/admin.html`

**Interfaces:**
- Consumes: Task 1 的 env 变量名
- Produces: 无代码接口

- [ ] **Step 1: .env.example 补配置**

在 `server/.env.example` 的 AI 段末尾（`ALERT_EMAIL=` 之后）追加：

```dotenv

# ---- AI 额度与自带 Key(BYOK)----
# 改额度数字只需重启,不用改代码。
# 首次上线保持 false:照常发额度与记账,但不拦截;观察真实用量后再改 true。
AI_QUOTA_ENABLED=false
AI_WELCOME_TOKENS=3000000
AI_CHECKIN_TOKENS=500000
AI_QUOTA_CAP=5000000
AI_CHECKIN_MIN_INTERVAL_HOURS=20
# 用户 API Key 的加密密钥:必须是 base64 编码的 32 字节(生成:openssl rand -base64 32)。
# 留空或长度不对 = 自带 Key 功能整体关闭,不会退化成明文存储。
AI_KEY_SECRET=
```

- [ ] **Step 2: docker-compose.yml 补环境变量**

在 `server/docker-compose.yml` 的 `api` 服务 `environment` 段（与 `LLM_API_KEY` 同一层级）追加：

```yaml
      AI_QUOTA_ENABLED: ${AI_QUOTA_ENABLED:-false}
      AI_WELCOME_TOKENS: ${AI_WELCOME_TOKENS:-3000000}
      AI_CHECKIN_TOKENS: ${AI_CHECKIN_TOKENS:-500000}
      AI_QUOTA_CAP: ${AI_QUOTA_CAP:-5000000}
      AI_CHECKIN_MIN_INTERVAL_HOURS: ${AI_CHECKIN_MIN_INTERVAL_HOURS:-20}
      AI_KEY_SECRET: ${AI_KEY_SECRET:-}
```

- [ ] **Step 3: 隐私政策补条款**

在 `server/public/privacy.html` 的「我们收集的信息」小节内追加一条（保持该页现有排版与措辞风格）：

```html
<li><strong>AI 接口密钥（可选）</strong>：如果你选择使用自己的大模型 API Key，我们会以 AES-256-GCM 加密后存储在服务器上，仅用于代你调用模型，不用于任何其他用途，也不会展示给任何人；你可以在「我的 → AI 设置」中随时删除。删除后我们不再保留该密钥。</li>
```

- [ ] **Step 4: 管理后台展示来源分组与加额度**

在 `server/public/admin.html` 的「AI 用量」标签页里，紧跟现有「按功能」表格之后加一段（沿用该页现有 `api()` 封装与表格样式类名）：

```html
<h3>按来源</h3>
<table id="usage-by-source"><thead><tr><th>来源</th><th>Tokens</th><th>调用次数</th></tr></thead><tbody></tbody></table>
<p>自带 Key 用户数：<span id="usage-byok-users">0</span></p>
<h3>手动调整额度</h3>
<div class="row">
  <input id="quota-username" placeholder="用户名" />
  <input id="quota-delta" type="number" placeholder="增减 token（负数扣减）" />
  <input id="quota-note" placeholder="备注" />
  <button id="quota-submit">提交</button>
</div>
<p id="quota-result"></p>
```

并在该页的用量渲染脚本里追加：

```js
function renderBySource(usage) {
  const body = document.querySelector('#usage-by-source tbody');
  body.innerHTML = '';
  for (const row of usage.bySource || []) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${row.source === 'byok' ? '用户自带 Key' : '站长模型'}</td><td>${row.totalTokens}</td><td>${row.calls}</td>`;
    body.appendChild(tr);
  }
  document.getElementById('usage-byok-users').textContent = usage.byokUsers ?? 0;
}

document.getElementById('quota-submit').addEventListener('click', async () => {
  const username = document.getElementById('quota-username').value.trim();
  const delta = Number(document.getElementById('quota-delta').value);
  const note = document.getElementById('quota-note').value.trim();
  const result = document.getElementById('quota-result');
  try {
    const res = await api('/api/v1/admin/quota', { method: 'POST', body: JSON.stringify({ username, delta, note }) });
    result.textContent = `已调整,当前余额 ${res.balance}`;
  } catch (err) {
    result.textContent = `失败:${err.message}`;
  }
});
```

在现有渲染用量数据的函数里调用 `renderBySource(usage)`（紧跟 `byFeature` 渲染之后）。

- [ ] **Step 5: 验证**

Run: `npm run verify`
Expected: 通过（本任务不改 TypeScript 代码，verify 用来确认没有连带破坏）。

---

### Task 11: SSRF 防护

**Files:**
- Create: `server/src/modules/ai/ssrfGuard.ts`
- Test: `server/src/modules/ai/ssrfGuard.test.ts`

**Interfaces:**
- Produces:
  - `isPublicAddress(ip: string): boolean`
  - `assertSafeBaseUrl(raw: string, lookup?: (host: string) => Promise<Array<{ address: string }>>): Promise<string>` —— 通过时返回去掉末尾斜杠的 `origin + pathname`，否则抛 `ApiError(400, 'BYOK_INVALID_BASE_URL', ...)`

- [ ] **Step 1: 写失败测试**

创建 `server/src/modules/ai/ssrfGuard.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { assertSafeBaseUrl, isPublicAddress } from './ssrfGuard'

test('公网地址放行,内网/回环/链路本地/CGNAT/保留地址拒绝', () => {
  assert.equal(isPublicAddress('93.184.216.34'), true)
  assert.equal(isPublicAddress('8.8.8.8'), true)
  assert.equal(isPublicAddress('127.0.0.1'), false)
  assert.equal(isPublicAddress('10.1.2.3'), false)
  assert.equal(isPublicAddress('172.16.0.1'), false)
  assert.equal(isPublicAddress('172.32.0.1'), true)
  assert.equal(isPublicAddress('192.168.1.1'), false)
  assert.equal(isPublicAddress('169.254.169.254'), false)
  assert.equal(isPublicAddress('100.64.0.1'), false)
  assert.equal(isPublicAddress('0.0.0.0'), false)
  assert.equal(isPublicAddress('224.0.0.1'), false)
  assert.equal(isPublicAddress('::1'), false)
  assert.equal(isPublicAddress('fe80::1'), false)
  assert.equal(isPublicAddress('fd00::1'), false)
  assert.equal(isPublicAddress('::ffff:127.0.0.1'), false)
  assert.equal(isPublicAddress('not-an-ip'), false)
})

test('只允许 https,拒绝带用户名密码的地址', async () => {
  await assert.rejects(() => assertSafeBaseUrl('http://93.184.216.34'), /https/)
  await assert.rejects(() => assertSafeBaseUrl('https://user:pass@93.184.216.34'), /用户名或密码/)
  await assert.rejects(() => assertSafeBaseUrl('不是URL'), /合法/)
})

test('IP 字面量指向内网时拒绝', async () => {
  await assert.rejects(() => assertSafeBaseUrl('https://127.0.0.1'), /内网/)
  await assert.rejects(() => assertSafeBaseUrl('https://[::1]'), /内网/)
})

test('域名解析到内网地址时拒绝', async () => {
  const lookup = async () => [{ address: '10.0.0.5' }]
  await assert.rejects(() => assertSafeBaseUrl('https://evil.example.com', lookup), /内网/)
})

test('通过时返回去掉末尾斜杠的地址', async () => {
  const lookup = async () => [{ address: '93.184.216.34' }]
  assert.equal(await assertSafeBaseUrl('https://api.example.com/v1/', lookup), 'https://api.example.com/v1')
  assert.equal(await assertSafeBaseUrl('https://93.184.216.34', lookup), 'https://93.184.216.34')
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/modules/ai/ssrfGuard.test.ts`
Expected: FAIL —— 找不到模块 `./ssrfGuard`。

- [ ] **Step 3: 实现 ssrfGuard.ts**

创建 `server/src/modules/ai/ssrfGuard.ts`：

```ts
import dns from 'node:dns/promises'
import net from 'node:net'
import { ApiError } from '../../middlewares/error'

function isPrivateIpv4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number)
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a >= 224) return true
  return false
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase()
  if (lower === '::1' || lower === '::') return true
  if (lower.startsWith('fe80')) return true
  if (/^f[cd]/.test(lower)) return true
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return isPrivateIpv4(mapped[1])
  return false
}

/** 只有明确的公网地址才返回 true;无法识别的写法一律当作不安全 */
export function isPublicAddress(ip: string): boolean {
  const version = net.isIP(ip)
  if (version === 4) return !isPrivateIpv4(ip)
  if (version === 6) return !isPrivateIpv6(ip)
  return false
}

export type HostLookup = (host: string) => Promise<Array<{ address: string }>>

const defaultLookup: HostLookup = host => dns.lookup(host, { all: true })

/**
 * 用户能填任意接口地址,服务端会替他发请求,必须挡住内网探测。
 * 通过时返回去掉末尾斜杠的 baseUrl;否则抛 400。
 */
export async function assertSafeBaseUrl(raw: string, lookup: HostLookup = defaultLookup): Promise<string> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new ApiError(400, 'BYOK_INVALID_BASE_URL', '接口地址不是合法的 URL')
  }
  if (url.protocol !== 'https:') {
    throw new ApiError(400, 'BYOK_INVALID_BASE_URL', '接口地址必须使用 https')
  }
  if (url.username || url.password) {
    throw new ApiError(400, 'BYOK_INVALID_BASE_URL', '接口地址不能包含用户名或密码')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) {
      throw new ApiError(400, 'BYOK_INVALID_BASE_URL', '接口地址不能指向内网或本机')
    }
  } else {
    let addresses: Array<{ address: string }>
    try {
      addresses = await lookup(host)
    } catch {
      throw new ApiError(400, 'BYOK_INVALID_BASE_URL', '接口地址的域名无法解析')
    }
    if (addresses.length === 0 || addresses.some(item => !isPublicAddress(item.address))) {
      throw new ApiError(400, 'BYOK_INVALID_BASE_URL', '接口地址不能指向内网或本机')
    }
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test -- src/modules/ai/ssrfGuard.test.ts`
Expected: PASS（5 个测试）。

- [ ] **Step 5: 类型检查**

Run: `npm run typecheck`
Expected: 无错误。

---

### Task 12: BYOK 服务（保存前试调、加密落库、模式解析）

**Files:**
- Create: `server/src/modules/ai/verify.ts`
- Test: `server/src/modules/ai/verify.test.ts`
- Modify: `server/src/modules/ai/service.ts`（`AiDeps`、新增 5 个方法、末尾生产实例）
- Modify: `server/src/modules/ai/service.test.ts`（追加 BYOK 用例）
- Modify: `server/src/middlewares/aiAccess.ts`（`defaultResolveAccess` 改用 `aiService.resolveAccess`）

**Interfaces:**
- Consumes: `assertSafeBaseUrl`（Task 11）、`encryptSecret`/`decryptSecret`/`keyHint`（Task 2）、`byokConfigured`（Task 1）
- Produces:
  - `type VerifyInput = { baseUrl: string; model: string; apiKey: string }`
  - `type VerifyResult = { ok: true } | { ok: false; message: string }`
  - `verifyByokKey(input: VerifyInput, fetchImpl?: typeof fetch): Promise<VerifyResult>`
  - `AiService` 新增：`saveKey(userGuid, input): Promise<ByokSummary>`、`setKeyEnabled(userGuid, enabled): Promise<ByokSummary>`、`deleteKey(userGuid): Promise<void>`、`getKeySummary(userGuid): Promise<ByokSummary | null>`、`resolveAccess(userGuid, utcOffsetMinutes, now?): Promise<AiAccess>`
  - `type ByokSummary = { baseUrl: string; model: string; keyHint: string; lastVerifiedAt: number | null }`

- [ ] **Step 1: 写 verify 的失败测试**

创建 `server/src/modules/ai/verify.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { verifyByokKey } from './verify'

const input = { baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'sk-very-secret-key' }

function stubFetch(status: number, body: unknown) {
  return (async () => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  })) as unknown as typeof fetch
}

test('2xx 视为通过', async () => {
  const result = await verifyByokKey(input, stubFetch(200, { choices: [{ message: { content: '' } }] }))
  assert.deepEqual(result, { ok: true })
})

test('401/403 提示密钥无效', async () => {
  assert.equal((await verifyByokKey(input, stubFetch(401, {}))).ok, false)
  const result = await verifyByokKey(input, stubFetch(403, {}))
  assert.equal(result.ok, false)
  assert.match(result.ok === false ? result.message : '', /密钥无效/)
})

test('其他错误返回脱敏摘要:不含明文 Key、长度受限', async () => {
  const detail = `bad request for sk-very-secret-key ${'x'.repeat(500)}`
  const result = await verifyByokKey(input, stubFetch(400, { error: { message: detail } }))
  assert.equal(result.ok, false)
  if (result.ok === false) {
    assert.ok(!result.message.includes('sk-very-secret-key'))
    assert.ok(result.message.length <= 260)
  }
})

test('网络异常不抛错,返回连接失败', async () => {
  const failing = (async () => { throw new Error('boom') }) as unknown as typeof fetch
  const result = await verifyByokKey(input, failing)
  assert.equal(result.ok, false)
  assert.match(result.ok === false ? result.message : '', /连接失败/)
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/modules/ai/verify.test.ts`
Expected: FAIL —— 找不到模块 `./verify`。

- [ ] **Step 3: 实现 verify.ts**

创建 `server/src/modules/ai/verify.ts`：

```ts
export type VerifyInput = { baseUrl: string; model: string; apiKey: string }
export type VerifyResult = { ok: true } | { ok: false; message: string }

const VERIFY_TIMEOUT_MS = 15_000
const MAX_DETAIL = 200

/** 把可能混进厂商报错的密钥本身抹掉,再截断 */
function redact(text: string, apiKey: string): string {
  return text.split(apiKey).join('***').slice(0, MAX_DETAIL)
}

/** 保存前试调一次:确认地址可达、模型存在、密钥有效 */
export async function verifyByokKey(input: VerifyInput, fetchImpl: typeof fetch = fetch): Promise<VerifyResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), VERIFY_TIMEOUT_MS)
  try {
    const res = await fetchImpl(`${input.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${input.apiKey}` },
      body: JSON.stringify({
        model: input.model,
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 1,
      }),
      signal: controller.signal,
      redirect: 'error',
    })
    if (res.ok) return { ok: true }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, message: '密钥无效或已过期,请检查后重试' }
    }
    const detail = await res.text().catch(() => '')
    return { ok: false, message: `接口返回 ${res.status}:${redact(detail, input.apiKey)}` }
  } catch (error) {
    const name = (error as Error)?.name
    return { ok: false, message: name === 'AbortError' ? '连接超时,请检查接口地址' : '连接失败,请检查接口地址是否正确' }
  } finally {
    clearTimeout(timer)
  }
}
```

- [ ] **Step 4: 运行 verify 测试确认通过**

Run: `npm test -- src/modules/ai/verify.test.ts`
Expected: PASS（4 个测试）。

- [ ] **Step 5: 追加 service 的 BYOK 失败测试**

在 `server/src/modules/ai/service.test.ts` 末尾追加：

```ts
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
    verifyKey: async () => ({ ok: false, message: '密钥无效或已过期,请检查后重试' }),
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
  process.env.AI_KEY_SECRET = Buffer.alloc(32, 7).toString('base64')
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
})

test('resolveAccess:未配置 AI_KEY_SECRET 时即使库里有记录也回退站长模型', async () => {
  process.env.AI_KEY_SECRET = ''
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
})
```

- [ ] **Step 6: 运行 service 测试确认失败**

Run: `npm test -- src/modules/ai/service.test.ts`
Expected: FAIL —— `saveKey` / `resolveAccess` 不存在。

- [ ] **Step 7: 扩展 service.ts**

1. 顶部 import 增加：
```ts
import { assertSafeBaseUrl, type HostLookup } from './ssrfGuard'
import { decryptSecret, encryptSecret, keyHint } from './cipher'
import { verifyByokKey, type VerifyInput, type VerifyResult } from './verify'
import { byokConfigured } from '../../config/env'
import type { AiAccess } from '../../middlewares/aiAccess'
```
（`AiAccess` 是纯类型导入，编译后擦除，不会与 `aiAccess.ts` 形成运行时循环。）

2. `AiDeps` 改为：
```ts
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
```

3. `createAiService(db: AiDb, deps: AiDeps = {})` 的返回对象里追加：

```ts
  const verify = deps.verifyKey ?? verifyByokKey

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
      throw new ApiError(400, 'BYOK_VERIFY_FAILED', verified.message)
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
```

4. 把 `return { ensureWelcomeGranted, getQuotaView, checkin, consumeQuota, adjustQuota }` 改为：
```ts
  return {
    ensureWelcomeGranted, getQuotaView, checkin, consumeQuota, adjustQuota,
    saveKey, setKeyEnabled, deleteKey, getKeySummary, resolveAccess,
  }
```

- [ ] **Step 8: 运行 service 测试确认通过**

Run: `npm test -- src/modules/ai/service.test.ts`
Expected: PASS（原 7 个 + 新 5 个）。

- [ ] **Step 9: 闸门改用 resolveAccess**

把 `server/src/middlewares/aiAccess.ts` 的 `defaultResolveAccess` 整体替换为：

```ts
/** 生产默认解析:与 /ai/config 共用同一套解析逻辑 */
async function defaultResolveAccess(userGuid: string, utcOffsetMinutes = 480): Promise<AiAccess> {
  const { aiService } = await import('../modules/ai/service')
  return aiService.resolveAccess(userGuid, utcOffsetMinutes)
}
```

并把 `AiAccessDeps` 与中间件体改为带时区偏移：

```ts
export type AiAccessDeps = {
  resolveAccess?: (userGuid: string, utcOffsetMinutes: number) => Promise<AiAccess>
}
```
```ts
    const { normalizeUtcOffset } = await import('../modules/usage/service')
    const offset = normalizeUtcOffset(ctx.query.utcOffsetMinutes)
    const access = await resolve(userGuid, offset)
```

- [ ] **Step 10: 全量验证**

Run: `npm run verify`
Expected: typecheck、全部测试、build 全部通过。

---

### Task 13: /ai/key 路由与模式信息回填

**Files:**
- Modify: `server/src/modules/ai/routes.ts`（Task 8 创建的文件）
- Test: `server/src/modules/ai/routes.test.ts`（追加 1 个测试）

**Interfaces:**
- Consumes: `aiService.saveKey`/`setKeyEnabled`/`deleteKey`/`resolveAccess`（Task 12）
- Produces: `PUT /api/v1/ai/key`、`PATCH /api/v1/ai/key`、`DELETE /api/v1/ai/key`；`GET /api/v1/ai/config` 现在返回真实 `mode` 与 `byok`

- [ ] **Step 1: 写失败测试**

在 `server/src/modules/ai/routes.test.ts` 末尾追加：

```ts
test('key 路由已注册', async () => {
  const router = await loadRoutes()
  assert.ok(findLayer(router, 'PUT', '/api/v1/ai/key'))
  assert.ok(findLayer(router, 'PATCH', '/api/v1/ai/key'))
  assert.ok(findLayer(router, 'DELETE', '/api/v1/ai/key'))
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/modules/ai/routes.test.ts`
Expected: FAIL —— key 路由不存在。

- [ ] **Step 3: 改 routes.ts**

1. 顶部 import 加：
```ts
import { z } from 'zod'
import { ApiError } from '../../middlewares/error'
```

2. 把 `GET /config` 的处理体整体替换为：

```ts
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
```

3. 在文件末尾 `export default router` 之前追加：

```ts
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
  await aiService.saveKey(userGuid, parsed.data)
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
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test -- src/modules/ai/routes.test.ts`
Expected: PASS（2 个测试）。

- [ ] **Step 5: 全量验证**

Run: `npm run verify`
Expected: 全部通过。

---

### Task 14: 客户端数据层（DTO 与接口）

**Files:**
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/remote/Api.kt`（DTO 区在 `AiUsageResp` 附近 326–331 行；接口区在 `getAiUsage` 附近 1097 行）
- Test: `YanZhong/app/src/test/java/com/yanzhong/app/data/remote/AiConfigContractTest.kt`

**Interfaces:**
- Consumes: 服务端 `/api/v1/ai/*`（Task 8、Task 13）
- Produces: `AiQuotaDto`、`ByokDto`、`ProviderDto`、`AiEstimateDto`、`AiConfigResp`、`CheckinResp`、`SaveKeyReq`、`ToggleKeyReq`、`ByokResp`；`YanzhongApi` 新增 `getAiConfig`/`checkin`/`saveLlmKey`/`toggleLlmKey`/`deleteLlmKey`；`AiUsageResp.quota: AiQuotaDto?`

- [ ] **Step 1: 写失败测试**

创建 `YanZhong/app/src/test/java/com/yanzhong/app/data/remote/AiConfigContractTest.kt`：

```kotlin
package com.yanzhong.app.data.remote

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AiConfigContractTest {

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `旧服务端不返回字段时全部走默认值`() {
        val config = json.decodeFromString<AiConfigResp>("""{}""")
        assertEquals("owner", config.mode)
        assertFalse(config.byokAvailable)
        assertNull(config.byok)
        assertEquals(0L, config.quota.balance)
        assertFalse(config.quota.checkedInToday)
        assertTrue(config.providers.isEmpty())
        assertEquals(0L, config.estimate.planGenerateTokens)
    }

    @Test
    fun `完整响应解析出额度与厂商预设`() {
        val config = json.decodeFromString<AiConfigResp>(
            """{"mode":"byok","byokAvailable":true,
               "byok":{"baseUrl":"https://api.deepseek.com","model":"deepseek-chat","keyHint":"1234","lastVerifiedAt":1736000000000},
               "quota":{"balance":3000000,"cap":5000000,"checkinReward":500000,"checkedInToday":true,"welcomeGranted":true},
               "estimate":{"planGenerateTokens":500000},
               "providers":[{"id":"deepseek","name":"DeepSeek","baseUrl":"https://api.deepseek.com","models":["deepseek-chat"]}]}"""
        )
        assertEquals("byok", config.mode)
        assertEquals("1234", config.byok?.keyHint)
        assertEquals(3_000_000L, config.quota.balance)
        assertTrue(config.quota.checkedInToday)
        assertEquals(500_000L, config.estimate.planGenerateTokens)
        assertEquals("deepseek", config.providers.first().id)
    }

    @Test
    fun `用量响应里的 quota 缺省为 null`() {
        val usage = json.decodeFromString<AiUsageResp>("""{"today":{},"month":{}}""")
        assertNull(usage.quota)
    }

    @Test
    fun `签到响应默认值不报错`() {
        val checkin = json.decodeFromString<CheckinResp>("""{}""")
        assertEquals(0L, checkin.granted)
        assertFalse(checkin.alreadyCheckedIn)
        assertFalse(checkin.capped)
    }
}
```

- [ ] **Step 2: 运行测试确认失败**

Run（PowerShell，工作目录 `F:\kaoyan-app-prd\YanZhong`）:
```powershell
.\gradlew.bat :app:testDebugUnitTest --tests "com.yanzhong.app.data.remote.AiConfigContractTest"
```
Expected: 编译失败 —— `AiConfigResp` 等类型未定义。

- [ ] **Step 3: 加 DTO**

在 `Api.kt` 的 `AiUsageResp` 定义之后追加：

```kotlin
/** 额度:余额、封顶、签到奖励与今日签到状态。旧服务端不返回:字段全部有默认值 */
@Serializable
data class AiQuotaDto(
    val balance: Long = 0,
    val cap: Long = 0,
    val checkinReward: Long = 0,
    val checkedInToday: Boolean = false,
    val welcomeGranted: Boolean = false
)

/** 已保存的自带 Key 摘要:服务端永不回显明文,只给末 4 位 */
@Serializable
data class ByokDto(
    val baseUrl: String = "",
    val model: String = "",
    val keyHint: String = "",
    val lastVerifiedAt: Long? = null
)

@Serializable
data class ProviderDto(
    val id: String = "",
    val name: String = "",
    val baseUrl: String = "",
    val models: List<String> = emptyList()
)

@Serializable
data class AiEstimateDto(val planGenerateTokens: Long = 0)

@Serializable
data class AiConfigResp(
    val mode: String = "owner",
    val byokAvailable: Boolean = false,
    val byok: ByokDto? = null,
    val quota: AiQuotaDto = AiQuotaDto(),
    val estimate: AiEstimateDto = AiEstimateDto(),
    val providers: List<ProviderDto> = emptyList(),
    val serverTime: Long = 0
)

@Serializable
data class CheckinResp(
    val granted: Long = 0,
    val balance: Long = 0,
    val alreadyCheckedIn: Boolean = false,
    val capped: Boolean = false,
    val serverTime: Long = 0
)

@Serializable
data class SaveKeyReq(val baseUrl: String, val model: String, val apiKey: String)

@Serializable
data class ToggleKeyReq(val enabled: Boolean)

@Serializable
data class ByokResp(val byok: ByokDto? = null, val serverTime: Long = 0)
```

并给 `AiUsageResp` 加一个可空字段：

```kotlin
@Serializable
data class AiUsageResp(
    val today: UsageSummaryDto = UsageSummaryDto(),
    val month: UsageSummaryDto = UsageSummaryDto(),
    val byFeature: List<AiUsageFeatureDto> = emptyList(),
    val quota: AiQuotaDto? = null,
    val serverTime: Long = 0
)
```

- [ ] **Step 4: 加接口**

在 `YanzhongApi` 接口里、`getAiUsage` 之后追加：

```kotlin
/** AI 设置:当前模式、额度、已保存的自带 Key 摘要与厂商预设 */
@GET("api/v1/ai/config")
suspend fun getAiConfig(@Query("utcOffsetMinutes") utcOffsetMinutes: Int): AiConfigResp

/** 每日签到领额度;当天重复调用不报错 */
@POST("api/v1/ai/checkin")
suspend fun checkin(@Query("utcOffsetMinutes") utcOffsetMinutes: Int): CheckinResp

/** 保存自己的 Key:服务端会先试调一次,通过才落库 */
@PUT("api/v1/ai/key")
suspend fun saveLlmKey(@Body body: SaveKeyReq): ByokResp

/** 只切换模式:启用自带 Key 或回到站长模型 */
@retrofit2.http.PATCH("api/v1/ai/key")
suspend fun toggleLlmKey(@Body body: ToggleKeyReq): ByokResp

/** 删除自己的 Key */
@DELETE("api/v1/ai/key")
suspend fun deleteLlmKey(): ByokResp
```

- [ ] **Step 5: 运行测试确认通过**

Run: `.\gradlew.bat :app:testDebugUnitTest --tests "com.yanzhong.app.data.remote.AiConfigContractTest"`
Expected: PASS（4 个测试）。

---

### Task 15: 额度文案与 AI 设置 ViewModel

**Files:**
- Create: `YanZhong/app/src/main/java/com/yanzhong/app/ui/ai/AiQuotaFormat.kt`
- Test: `YanZhong/app/src/test/java/com/yanzhong/app/ui/ai/AiQuotaFormatTest.kt`
- Create: `YanZhong/app/src/main/java/com/yanzhong/app/ui/ai/AiSettingsViewModel.kt`

**Interfaces:**
- Consumes: Task 14 的 DTO 与接口；`AiUsageFormat.tokens(Long)`（`ui/plan/AiUsageFormat.kt:9`）；`deviceUtcOffsetMinutes()`（同文件 37 行）；`ApiClient.api()`
- Produces:
  - `object AiQuotaFormat { fun tokens(v: Long): String; fun planEstimateText(balance: Long, planGenerateTokens: Long): String; fun checkinButtonText(checkedInToday: Boolean, reward: Long): String; fun progress(balance: Long, cap: Long): Float; fun modeLabel(mode: String): String; fun entrySubtitle(config: AiConfigResp?): String }`
  - `data class AiSettingsUiState`（字段见实现）
  - `class AiSettingsViewModel(app: Application)`，方法：`refresh()`、`checkin()`、`selectProvider(id: String)`、`setMode(useByok: Boolean)`、`saveKey()`、`deleteKey()`、`updateBaseUrl/updateModel/updateApiKey`、`toggleKeyVisible()`、`dismissMessage()`

- [ ] **Step 1: 写失败测试**

创建 `YanZhong/app/src/test/java/com/yanzhong/app/ui/ai/AiQuotaFormatTest.kt`：

```kotlin
package com.yanzhong.app.ui.ai

import com.yanzhong.app.data.remote.AiConfigResp
import com.yanzhong.app.data.remote.AiQuotaDto
import org.junit.Assert.assertEquals
import org.junit.Test

class AiQuotaFormatTest {

    @Test
    fun `余额折算成约几次计划生成`() {
        assertEquals("约等于 6 次计划生成", AiQuotaFormat.planEstimateText(3_000_000, 500_000))
        assertEquals("约等于 1 次计划生成", AiQuotaFormat.planEstimateText(500_000, 500_000))
        assertEquals("不足一次计划生成", AiQuotaFormat.planEstimateText(499_999, 500_000))
        assertEquals("不足一次计划生成", AiQuotaFormat.planEstimateText(0, 500_000))
    }

    @Test
    fun `折算基准缺失时不显示误导文案`() {
        assertEquals("", AiQuotaFormat.planEstimateText(3_000_000, 0))
    }

    @Test
    fun `签到按钮文案区分今日已签`() {
        assertEquals("签到领 500,000", AiQuotaFormat.checkinButtonText(false, 500_000))
        assertEquals("今日已签到,明天再来", AiQuotaFormat.checkinButtonText(true, 500_000))
    }

    @Test
    fun `进度条夹在 0 到 1 之间`() {
        assertEquals(0.6f, AiQuotaFormat.progress(3_000_000, 5_000_000), 0.001f)
        assertEquals(1f, AiQuotaFormat.progress(9_000_000, 5_000_000), 0.001f)
        assertEquals(0f, AiQuotaFormat.progress(0, 5_000_000), 0.001f)
        assertEquals(0f, AiQuotaFormat.progress(100, 0), 0.001f)
    }

    @Test
    fun `模式文案`() {
        assertEquals("用日拱的模型", AiQuotaFormat.modeLabel("owner"))
        assertEquals("用自己的 API Key", AiQuotaFormat.modeLabel("byok"))
        assertEquals("用日拱的模型", AiQuotaFormat.modeLabel("未知"))
    }

    @Test
    fun `我的页入口副标题按模式与签到状态给文案`() {
        assertEquals("额度、签到与自带 API Key", AiQuotaFormat.entrySubtitle(null))
        assertEquals("使用自己的 Key", AiQuotaFormat.entrySubtitle(AiConfigResp(mode = "byok")))
        assertEquals(
            "余额 3,000,000 · 今日可签到",
            AiQuotaFormat.entrySubtitle(AiConfigResp(quota = AiQuotaDto(balance = 3_000_000)))
        )
        assertEquals(
            "余额 3,000,000",
            AiQuotaFormat.entrySubtitle(AiConfigResp(quota = AiQuotaDto(balance = 3_000_000, checkedInToday = true)))
        )
    }
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `.\gradlew.bat :app:testDebugUnitTest --tests "com.yanzhong.app.ui.ai.AiQuotaFormatTest"`
Expected: 编译失败 —— `AiQuotaFormat` 未定义。

- [ ] **Step 3: 实现 AiQuotaFormat.kt**

创建 `YanZhong/app/src/main/java/com/yanzhong/app/ui/ai/AiQuotaFormat.kt`：

```kotlin
package com.yanzhong.app.ui.ai

import com.yanzhong.app.data.remote.AiConfigResp
import com.yanzhong.app.ui.plan.AiUsageFormat

/** 额度展示:千分位不缩写,余额折算成「约 N 次计划生成」 */
object AiQuotaFormat {

    fun tokens(value: Long): String = AiUsageFormat.tokens(value)

    /** 余额能跑几次完整计划生成;折算基准缺失时返回空串,避免显示误导文案 */
    fun planEstimateText(balance: Long, planGenerateTokens: Long): String {
        if (planGenerateTokens <= 0) return ""
        val times = balance / planGenerateTokens
        return if (times <= 0) "不足一次计划生成" else "约等于 $times 次计划生成"
    }

    fun checkinButtonText(checkedInToday: Boolean, reward: Long): String =
        if (checkedInToday) "今日已签到,明天再来" else "签到领 ${tokens(reward)}"

    /** 余额/封顶 → 进度条比例,夹在 0..1;封顶为 0 时返回 0 */
    fun progress(balance: Long, cap: Long): Float =
        if (cap <= 0) 0f else (balance.toFloat() / cap.toFloat()).coerceIn(0f, 1f)

    fun modeLabel(mode: String): String = when (mode) {
        "byok" -> "用自己的 API Key"
        else -> "用日拱的模型"
    }

    /** 「我的」页入口副标题;配置还没拉到或旧服务端没有该接口时退回静态文案 */
    fun entrySubtitle(config: AiConfigResp?): String = when {
        config == null -> "额度、签到与自带 API Key"
        config.mode == "byok" -> "使用自己的 Key"
        config.quota.checkedInToday -> "余额 ${tokens(config.quota.balance)}"
        else -> "余额 ${tokens(config.quota.balance)} · 今日可签到"
    }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `.\gradlew.bat :app:testDebugUnitTest --tests "com.yanzhong.app.ui.ai.AiQuotaFormatTest"`
Expected: PASS（6 个测试）。

- [ ] **Step 5: 实现 ViewModel**

创建 `YanZhong/app/src/main/java/com/yanzhong/app/ui/ai/AiSettingsViewModel.kt`：

```kotlin
package com.yanzhong.app.ui.ai

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.yanzhong.app.data.remote.AiConfigResp
import com.yanzhong.app.data.remote.AiQuotaDto
import com.yanzhong.app.data.remote.ApiClient
import com.yanzhong.app.data.remote.ByokDto
import com.yanzhong.app.data.remote.ProviderDto
import com.yanzhong.app.data.remote.SaveKeyReq
import com.yanzhong.app.data.remote.ToggleKeyReq
import com.yanzhong.app.data.remote.apiErrorMessage
import com.yanzhong.app.ui.plan.deviceUtcOffsetMinutes
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class AiSettingsUiState(
    val loading: Boolean = true,
    val mode: String = "owner",
    val byokAvailable: Boolean = false,
    val byok: ByokDto? = null,
    val quota: AiQuotaDto = AiQuotaDto(),
    val planGenerateTokens: Long = 0,
    val providers: List<ProviderDto> = emptyList(),
    val selectedProviderId: String = "",
    val baseUrl: String = "",
    val model: String = "",
    val apiKey: String = "",
    val keyVisible: Boolean = false,
    val saving: Boolean = false,
    val checkingIn: Boolean = false,
    val message: String = "",
    val error: String = ""
)

class AiSettingsViewModel(app: Application) : AndroidViewModel(app) {

    private val _ui = MutableStateFlow(AiSettingsUiState())
    val ui: StateFlow<AiSettingsUiState> = _ui

    private fun apply(config: AiConfigResp) = _ui.update {
        it.copy(
            loading = false,
            mode = config.mode,
            byokAvailable = config.byokAvailable,
            byok = config.byok,
            quota = config.quota,
            planGenerateTokens = config.estimate.planGenerateTokens,
            providers = config.providers,
            error = ""
        )
    }

    fun refresh() {
        viewModelScope.launch {
            _ui.update { it.copy(loading = true, error = "") }
            runCatching { ApiClient.api().getAiConfig(deviceUtcOffsetMinutes()) }
                .fold(onSuccess = { apply(it) }, onFailure = { e ->
                    _ui.update { it.copy(loading = false, error = e.apiErrorMessage()) }
                })
        }
    }

    fun checkin() {
        viewModelScope.launch {
            _ui.update { it.copy(checkingIn = true, message = "", error = "") }
            runCatching { ApiClient.api().checkin(deviceUtcOffsetMinutes()) }
                .fold(onSuccess = { resp ->
                    _ui.update {
                        it.copy(
                            checkingIn = false,
                            quota = it.quota.copy(balance = resp.balance, checkedInToday = true),
                            message = when {
                                resp.alreadyCheckedIn -> "今天已经签过到了"
                                resp.capped -> "余额已达上限,今天的额度没发下去"
                                else -> "签到成功,到账 ${AiQuotaFormat.tokens(resp.granted)}"
                            }
                        )
                    }
                }, onFailure = { e ->
                    _ui.update { it.copy(checkingIn = false, error = e.apiErrorMessage()) }
                })
        }
    }

    /** 选中厂商预设:自动填接口地址与第一个推荐模型;「自定义」保持用户输入 */
    fun selectProvider(id: String) {
        val provider = _ui.value.providers.firstOrNull { it.id == id }
        _ui.update {
            it.copy(
                selectedProviderId = id,
                baseUrl = if (provider == null || provider.id == "custom") it.baseUrl else provider.baseUrl,
                model = if (provider == null || provider.models.isEmpty()) it.model else provider.models.first()
            )
        }
    }

    fun updateBaseUrl(value: String) = _ui.update { it.copy(baseUrl = value) }
    fun updateModel(value: String) = _ui.update { it.copy(model = value) }
    fun updateApiKey(value: String) = _ui.update { it.copy(apiKey = value) }
    fun toggleKeyVisible() = _ui.update { it.copy(keyVisible = !it.keyVisible) }
    fun dismissMessage() = _ui.update { it.copy(message = "", error = "") }

    /** 切换模式:已有 Key 时只调开关,没有 Key 时提示先保存 */
    fun setMode(useByok: Boolean) {
        val current = _ui.value
        if (useByok && !current.byokAvailable) {
            _ui.update { it.copy(error = "服务端还没开启自带 Key 功能") }
            return
        }
        if (useByok && current.byok == null) {
            _ui.update { it.copy(error = "请先在下方填写并保存自己的 API Key") }
            return
        }
        if ((current.mode == "byok") == useByok) return
        viewModelScope.launch {
            runCatching { ApiClient.api().toggleLlmKey(ToggleKeyReq(useByok)) }
                .fold(onSuccess = { resp ->
                    _ui.update { it.copy(mode = if (useByok) "byok" else "owner", byok = resp.byok, error = "") }
                }, onFailure = { e ->
                    _ui.update { it.copy(error = e.apiErrorMessage()) }
                })
        }
    }

    fun saveKey() {
        val current = _ui.value
        if (current.baseUrl.isBlank() || current.model.isBlank() || current.apiKey.isBlank()) {
            _ui.update { it.copy(error = "接口地址、模型名和 API Key 都要填") }
            return
        }
        viewModelScope.launch {
            _ui.update { it.copy(saving = true, message = "", error = "") }
            runCatching {
                ApiClient.api().saveLlmKey(SaveKeyReq(current.baseUrl.trim(), current.model.trim(), current.apiKey.trim()))
            }.fold(onSuccess = { resp ->
                _ui.update {
                    it.copy(saving = false, mode = "byok", byok = resp.byok, apiKey = "", message = "已保存,现在用的是你自己的 Key")
                }
            }, onFailure = { e ->
                _ui.update { it.copy(saving = false, error = e.apiErrorMessage()) }
            })
        }
    }

    fun deleteKey() {
        viewModelScope.launch {
            runCatching { ApiClient.api().deleteLlmKey() }
                .fold(onSuccess = {
                    _ui.update { it.copy(mode = "owner", byok = null, apiKey = "", message = "已删除你的 Key") }
                }, onFailure = { e ->
                    _ui.update { it.copy(error = e.apiErrorMessage()) }
                })
        }
    }
}
```

- [ ] **Step 6: 编译验证**

Run: `.\gradlew.bat :app:testDebugUnitTest`
Expected: 全部单测通过（含新增 9 个），编译无错误。

---

### Task 16: AI 设置页面、路由与入口

**Files:**
- Create: `YanZhong/app/src/main/java/com/yanzhong/app/ui/ai/AiSettingsScreen.kt`
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/nav/AppNav.kt`（`Routes` 76–120 行、`deepPage` 149–154 行、`NavHost` 176–282 行）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/mine/MineScreen.kt`（`item(key = "account")` 175–207 行）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/mine/MineViewModel.kt`（`MineUiState` 46–55 行、`uiState` 99–101 行）

**Interfaces:**
- Consumes: Task 15 的 `AiSettingsViewModel`/`AiQuotaFormat`；现有 `SubPageHeader`、`AppCard`、`SectionHeader`、`RowGroup`、`ListRow`、`RowDivider`、`PrimaryButton`、`SecondaryButton`、`SingleSelectChips`、`SegmentedChips`、`appScreenBrush()`、`CONTENT_MAX_WIDTH`
- Produces: `Routes.AI_SETTINGS`；`AiSettingsScreen(padding: PaddingValues, navController: NavHostController)`

- [ ] **Step 1: 加路由**

在 `AppNav.kt` 的 `object Routes` 里追加：

```kotlin
    /** AI 设置子页:额度卡片、每日签到、自带 API Key */
    const val AI_SETTINGS = "ai_settings"
```

在 `deepPage` 表达式里追加一个条件（与现有 `currentRoute == Routes.ACCOUNT` 同级）：

```kotlin
    currentRoute == Routes.AI_SETTINGS ||
```

在 `NavHost` 里追加：

```kotlin
composable(Routes.AI_SETTINGS) {
    com.yanzhong.app.ui.ai.AiSettingsScreen(padding, navController)
}
```

- [ ] **Step 2: 建页面**

创建 `YanZhong/app/src/main/java/com/yanzhong/app/ui/ai/AiSettingsScreen.kt`（外层结构照 `ui/profile/EditProfileScreen.kt` 的 `Box + appScreenBrush + Column(widthIn(max = CONTENT_MAX_WIDTH) + verticalScroll + statusBarsPadding)` 写法）：

```kotlin
package com.yanzhong.app.ui.ai

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavHostController
import androidx.compose.foundation.layout.PaddingValues
import com.yanzhong.app.ui.theme.AppSheet
import com.yanzhong.app.ui.theme.CONTENT_MAX_WIDTH
import com.yanzhong.app.ui.theme.ListRow
import com.yanzhong.app.ui.theme.PrimaryButton
import com.yanzhong.app.ui.theme.SecondaryButton
import com.yanzhong.app.ui.theme.SegmentedChips
import com.yanzhong.app.ui.theme.SingleSelectChips
import com.yanzhong.app.ui.theme.SubPageHeader
import com.yanzhong.app.ui.theme.appScreenBrush
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

@Composable
fun AiSettingsScreen(padding: PaddingValues, navController: NavHostController) {
    val vm: AiSettingsViewModel = viewModel()
    val state by vm.ui.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { vm.refresh() }

    Box(
        Modifier.fillMaxSize().background(appScreenBrush()),
        contentAlignment = Alignment.TopCenter
    ) {
        Column(
            Modifier
                .widthIn(max = CONTENT_MAX_WIDTH)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .statusBarsPadding()
                .padding(bottom = padding.calculateBottomPadding() + 24.dp)
        ) {
            SubPageHeader(
                title = "AI 设置",
                meta = "额度、签到与自带 API Key",
                onBack = { navController.popBackStack() }
            )

            Spacer(Modifier.height(12.dp))
            ModeCard(state, vm)
            Spacer(Modifier.height(12.dp))
            QuotaCard(state, vm)
            Spacer(Modifier.height(12.dp))
            ByokCard(state, vm)

            if (state.message.isNotBlank() || state.error.isNotBlank()) {
                Spacer(Modifier.height(12.dp))
                Text(
                    text = state.error.ifBlank { state.message },
                    style = MaterialTheme.typography.bodySmall,
                    color = if (state.error.isNotBlank()) MaterialTheme.colorScheme.error
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 20.dp)
                )
            }
        }
    }
}

@Composable
private fun ModeCard(state: AiSettingsUiState, vm: AiSettingsViewModel) {
    Column(Modifier.padding(horizontal = 20.dp)) {
        Text("模型来源", style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(8.dp))
        SegmentedChips(
            options = listOf("用日拱的模型（消耗额度）", "用自己的 API Key（不消耗额度）"),
            selectedIndex = if (state.mode == "byok") 1 else 0,
            onSelect = { vm.setMode(it == 1) },
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(6.dp))
        // SegmentedChips 没有单项禁用,「服务端未开启」改用点击后的提示 + 下方说明小字表达
        Text(
            text = when {
                !state.byokAvailable -> "服务端还没开启自带 Key 功能,现在只能用日拱的模型。"
                state.mode == "byok" -> "AI 调用走你自己的账户,不消耗额度。"
                else -> "AI 调用消耗额度,额度用完后需要签到或改用自己的 Key。"
            },
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}

@Composable
private fun QuotaCard(state: AiSettingsUiState, vm: AiSettingsViewModel) {
    Column(Modifier.padding(horizontal = 20.dp)) {
        Text("我的额度", style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(8.dp))
        if (state.loading) {
            Text("正在读取…", style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            return@Column
        }
        Text(AiQuotaFormat.tokens(state.quota.balance), style = MaterialTheme.typography.headlineSmall)
        val estimate = AiQuotaFormat.planEstimateText(state.quota.balance, state.planGenerateTokens)
        if (estimate.isNotBlank()) {
            Text(estimate, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Spacer(Modifier.height(8.dp))
        QuotaBar(AiQuotaFormat.progress(state.quota.balance, state.quota.cap))
        Spacer(Modifier.height(4.dp))
        Text(
            "上限 ${AiQuotaFormat.tokens(state.quota.cap)}",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(Modifier.height(12.dp))
        PrimaryButton(
            text = AiQuotaFormat.checkinButtonText(state.quota.checkedInToday, state.quota.checkinReward),
            onClick = vm::checkin,
            enabled = !state.quota.checkedInToday && !state.checkingIn,
            loading = state.checkingIn,
            modifier = Modifier.fillMaxWidth()
        )
    }
}

@Composable
private fun QuotaBar(progress: Float) {
    Box(
        Modifier
            .fillMaxWidth()
            .height(8.dp)
            .clip(RoundedCornerShape(4.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
    ) {
        Box(
            Modifier
                .fillMaxWidth(progress)
                .height(8.dp)
                .clip(RoundedCornerShape(4.dp))
                .background(MaterialTheme.colorScheme.primary)
        )
    }
}

@Composable
private fun ByokCard(state: AiSettingsUiState, vm: AiSettingsViewModel) {
    var showProviderSheet by remember { mutableStateOf(false) }
    Column(Modifier.padding(horizontal = 20.dp)) {
        Text("自己的 API Key", style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(8.dp))

        val saved = state.byok
        if (saved != null) {
            Text(
                "${saved.baseUrl} · ${saved.model} · sk-...${saved.keyHint}",
                style = MaterialTheme.typography.bodyMedium
            )
            saved.lastVerifiedAt?.let { millis ->
                val at = Instant.ofEpochMilli(millis)
                    .atZone(ZoneId.systemDefault())
                    .format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm"))
                Text("上次验证 $at", style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Spacer(Modifier.height(8.dp))
            SecondaryButton(text = "删除这个 Key", onClick = vm::deleteKey, danger = true)
            Spacer(Modifier.height(12.dp))
        }

        if (!state.byokAvailable) {
            Text(
                "服务端还没开启自带 Key 功能,暂时只能用日拱的模型。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            return@Column
        }

        // 厂商预设走站内自制底部弹层,不用系统下拉
        ListRow(
            title = "厂商",
            subtitle = state.providers.firstOrNull { it.id == state.selectedProviderId }?.name ?: "点此选择",
            onClick = { showProviderSheet = true }
        )
        if (showProviderSheet) {
            AppSheet(title = "选择厂商", onDismiss = { showProviderSheet = false }) {
                SingleSelectChips(
                    options = state.providers.map { it.name },
                    selected = state.providers.firstOrNull { it.id == state.selectedProviderId }?.name,
                    onSelect = { name ->
                        vm.selectProvider(state.providers.first { it.name == name }.id)
                        showProviderSheet = false
                    }
                )
            }
        }
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = state.baseUrl,
            onValueChange = vm::updateBaseUrl,
            label = { Text("接口地址(必须 https)") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(
            value = state.model,
            onValueChange = vm::updateModel,
            label = { Text("模型名") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(
            value = state.apiKey,
            onValueChange = vm::updateApiKey,
            label = { Text("API Key") },
            singleLine = true,
            visualTransformation = if (state.keyVisible) VisualTransformation.None else PasswordVisualTransformation(),
            trailingIcon = {
                TextButton(onClick = vm::toggleKeyVisible) { Text(if (state.keyVisible) "隐藏" else "显示") }
            },
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(12.dp))
        PrimaryButton(
            text = "测试并保存",
            onClick = vm::saveKey,
            enabled = !state.saving,
            loading = state.saving,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(8.dp))
        Text(
            "你的 Key 会加密存储在日拱服务器上,只用于代你调用模型,不会展示给任何人,可以随时删除。",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}
```

- [ ] **Step 3: 加「我的」入口与状态摘要**

1. `MineViewModel.kt` 的 import 区加：

```kotlin
import com.yanzhong.app.data.remote.AiConfigResp
import com.yanzhong.app.ui.plan.deviceUtcOffsetMinutes
import kotlinx.coroutines.flow.MutableStateFlow
```

2. `MineUiState` 加一个字段：

```kotlin
    /** AI 设置摘要(余额/签到/模式);还没拉到或旧服务端没有该接口时为 null */
    val aiConfig: AiConfigResp? = null,
```

3. 在 `class MineViewModel` 里加私有流与刷新方法（放在 `uiState` 声明之前）：

```kotlin
    /** 拉取失败静默:入口副标题退回静态文案,不因为一个辅助信息打扰用户 */
    private val aiConfig = MutableStateFlow<AiConfigResp?>(null)

    fun refreshAiConfig() {
        viewModelScope.launch {
            aiConfig.value = runCatching { ApiClient.api().getAiConfig(deviceUtcOffsetMinutes()) }.getOrNull()
        }
    }
```

4. 把 `uiState` 的 combine 从两路改成三路：

```kotlin
    val uiState: StateFlow<MineUiState> = combine(contentState, dayKey, aiConfig) { state, today, ai ->
        state.copy(today = today, aiConfig = ai)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), MineUiState())
```

5. `MineScreen.kt` 的 import 区加：

```kotlin
import androidx.compose.runtime.LaunchedEffect
import com.yanzhong.app.ui.ai.AiQuotaFormat
```

在 `val state by vm.uiState.collectAsStateWithLifecycle()` 之后加一行：

```kotlin
    LaunchedEffect(Unit) { vm.refreshAiConfig() }
```

6. 在 `MineScreen.kt` 的 `item(key = "account")` 里，`RowGroup { ... }` 内「备考档案」那个 `ListRow(...)` 之后、它后面已有的 `RowDivider()` 之前插入：

```kotlin
                            RowDivider()
                            ListRow(
                                title = "AI 设置",
                                subtitle = AiQuotaFormat.entrySubtitle(state.aiConfig),
                                icon = AppIcons.Sparkles,
                                onClick = {
                                    navController.navigate(Routes.AI_SETTINGS) { launchSingleTop = true }
                                }
                            )
```

（`Routes` 与 `AppIcons` 该文件已 import，不需要再加。）

- [ ] **Step 4: 编译验证**

Run: `.\gradlew.bat :app:testDebugUnitTest`
Expected: 全部单测通过，编译无错误。

---

### Task 17: 额度不足提示接入各 AI 入口

**Files:**
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanErrors.kt`（`friendlyPlanError` 45–65 行）
- Create: `YanZhong/app/src/main/java/com/yanzhong/app/ui/ai/QuotaExhaustedDialog.kt`
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanInterviewViewModel.kt`（`InterviewUiState` 97–102 行、`refreshUsage` 810–815 行、`advance` 836–840 行、`adjust` 720–732 行、`startGeneration` 492–514 行）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanInterviewScreen.kt`（弹窗渲染区 351–373 行）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/onboarding/OnboardingViewModel.kt`（`OnboardingUiState` 33 行起、`parseTimetable` 885–911 行）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/onboarding/OnboardingScreen.kt`（`OnboardingScreen` 106 行起，`Surface { ... }` 内容 lambda 内）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/PlanDocumentScreen.kt`（`regenerate` 96–121 行）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/plan/AiUsageSheet.kt`（21–27 行签名、两个 `UsageCard` 那一行之后）

**Interfaces:**
- Consumes: 服务端 402 `AI_QUOTA_EXCEEDED`（Task 6）、`Throwable.planServerError()`（`PlanErrors.kt:31`）
- Produces: `PlanServerError.isQuotaExhausted(): Boolean`；`QuotaExhaustedDialog(onGoSettings: (() -> Unit)?, onDismiss: () -> Unit)`；`InterviewUiState.quotaExhausted`、`InterviewUiState.todayQuota`、`OnboardingUiState.quotaExhausted`

客户端会被 402 拦下的入口一共 5 个，全部要给出路：`interview`（`advance`）、`adjust`（`adjust`）、`generate/jobs`（`startGeneration`）、`timetable`（`parseTimetable`）、`active/document`（`regenerate`）。`legacyGenerate` 只在旧服务端返回 404/405 时才走，那时服务端没有闸门，不可能返回 402，不用改。

- [ ] **Step 1: 业务码判定**

在 `PlanErrors.kt` 的 `friendlyPlanError()` 的 `when (code)` 里，紧跟 `"AI_NOT_CONFIGURED"` 那条分支之后加一条（标点沿用该文件的全角逗号）：

```kotlin
    "AI_QUOTA_EXCEEDED" -> message.ifBlank { "免费额度已用完，签到或填自己的 API Key 后可继续" }
```

并在该文件末尾追加：

```kotlin
/** 额度耗尽:AI 入口被服务端 402 拦下时,UI 要给签到/填 Key 的出路,不能只弹一句错误 */
fun PlanServerError.isQuotaExhausted(): Boolean = code == "AI_QUOTA_EXCEEDED"
```

- [ ] **Step 2: 建共享弹窗**

创建 `YanZhong/app/src/main/java/com/yanzhong/app/ui/ai/QuotaExhaustedDialog.kt`（站内自制 `AlertDialog`，不用系统弹层）：

```kotlin
package com.yanzhong.app.ui.ai

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable

/**
 * 额度用完的统一提示:余额已经为 0,给两条出路——签到领额度,或改用自己的 Key。
 * [onGoSettings] 非空时两个按钮都跳 AI 设置页(设置页里同时有签到按钮和 Key 表单);
 * 为 null 时(没有导航控制器的页面)只留「知道了」,文案里指路。
 * 点弹层外或返回键走 [onDismiss]。
 */
@Composable
fun QuotaExhaustedDialog(onGoSettings: (() -> Unit)?, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("免费额度已用完") },
        text = {
            Text(
                if (onGoSettings != null) "当前余额 0。每天签到可以领额度，也可以改用自己的 API Key，这样就不再消耗额度。"
                else "当前余额 0。每天签到可以领额度，也可以在「我的 → AI 设置」里改用自己的 API Key。",
                style = MaterialTheme.typography.bodyMedium
            )
        },
        confirmButton = {
            TextButton(onClick = { onGoSettings?.invoke() ?: onDismiss() }) {
                Text(if (onGoSettings != null) "去签到" else "知道了")
            }
        },
        dismissButton = if (onGoSettings != null) {
            { TextButton(onClick = onGoSettings) { Text("填自己的 Key") } }
        } else null
    )
}
```

调用方跳转前必须先把自己的 `quotaExhausted` 标志清掉，否则从设置页返回时弹窗会再弹一次。

- [ ] **Step 3: 面谈 / 调整 / 生成三个入口接判定**

1. 在 `PlanInterviewViewModel.kt` 的 `InterviewUiState` 里加两个字段：

```kotlin
    /** AI 入口被额度拦下(402):弹「去签到 / 填 Key」对话框,而不是只显示一句错误 */
    val quotaExhausted: Boolean = false,
    /** 今日剩余额度;旧服务端不返回时为 null,用量弹层整行隐藏 */
    val todayQuota: AiQuotaDto? = null,
```
（需要 import `com.yanzhong.app.data.remote.AiQuotaDto`。）

并加方法（放在 `dismissUsageSheet()` 旁边）：

```kotlin
    fun dismissQuotaDialog() { _ui.update { it.copy(quotaExhausted = false) } }
```

2. `advance()` 的失败分支（现 836–840 行）整段替换成：

```kotlin
        }, { e ->
            if (e.planServerError()?.isQuotaExhausted() == true) {
                _ui.update { it.copy(sending = false, quotaExhausted = true) }
            } else {
                _ui.update { it.copy(sending = false, error = "AI 这次没回上话(${e.userMessage()})，点重试继续") }
            }
            // 失败也要落盘：下次进来是接着这轮重试，而不是从头再答一遍
            persist()
        })
```

3. `adjust()` 的失败分支（现 720–732 行）把 `if (serverError?.code == "LOCKED_ITEMS_CONFLICT")` 改成 `else if`，并在它前面插入额度分支：

```kotlin
        }, { e ->
            val serverError = e.planServerError()
            if (serverError?.isQuotaExhausted() == true) {
                _ui.update { it.copy(sending = false, quotaExhausted = true) }
            } else if (serverError?.code == "LOCKED_ITEMS_CONFLICT") {
                // 锁定冲突不是「没算好」:列出冲突日,让考生先去解锁再试
                _ui.update {
                    it.copy(sending = false,
                        lockedConflict = serverError.message.ifBlank { "锁定任务和这次调整冲突，需要先解锁" })
                }
            } else {
                _ui.update { it.copy(sending = false, error = "这次没算好(${e.userMessage()})，点重试继续或换个说法") }
            }
            persist()
        })
```

4. `startGeneration()` 失败分支的 `when {` 里，在第一条 `e is HttpException && (e.code() == 404 || e.code() == 405)` 之前插入一条（402 不会撞 404/405，放前面只是读起来清楚）：

```kotlin
                error?.code == "AI_QUOTA_EXCEEDED" -> {
                    resetGenerationProgress()
                    _ui.update { it.copy(quotaExhausted = true) }
                }
```

5. 在 `PlanInterviewScreen.kt` 的弹窗渲染区，紧跟 `state.lockedConflict?.let { ... }` 之后追加：

```kotlin
        if (state.quotaExhausted) {
            QuotaExhaustedDialog(
                onGoSettings = {
                    vm.dismissQuotaDialog()
                    navController.navigate(Routes.AI_SETTINGS)
                },
                onDismiss = vm::dismissQuotaDialog
            )
        }
```
并在该文件顶部 import `com.yanzhong.app.ui.ai.QuotaExhaustedDialog`。

- [ ] **Step 4: 课表识别入口接判定**

1. 在 `OnboardingViewModel.kt` 的 `OnboardingUiState`（33 行起）里加字段：

```kotlin
    /** 课表识别被额度拦下(402) */
    val quotaExhausted: Boolean = false,
```
并加方法（放在 `clearTimetableNotice()` 旁边）：

```kotlin
    fun dismissQuotaDialog() { _ui.update { it.copy(quotaExhausted = false) } }
```

2. `parseTimetable` 的失败分支（现 905–911 行）整段替换成：

```kotlin
                }, { e ->
                    if (e.planServerError()?.isQuotaExhausted() == true) {
                        _ui.update { it.copy(timetableBusy = false, quotaExhausted = true) }
                        return@fold
                    }
                    val http = e as? retrofit2.HttpException
                    val notice = when {
                        http?.code() == 503 -> "服务端还没配认课表的模型,先手动把占用补上就行"
                        else -> "课表没认出来(${e.apiErrorMessage()})。手动补几条,或者先跳过"
                    }
                    _ui.update { it.copy(timetableBusy = false, timetableNotice = notice, timetableNoticeIsError = true) }
                })
```

并在 import 区加：

```kotlin
import com.yanzhong.app.ui.plan.isQuotaExhausted
import com.yanzhong.app.ui.plan.planServerError
```

3. 在 `OnboardingScreen.kt` 的 `Surface { ... }` 内容 lambda 里、`Column(...)` 之前插入（该页没有导航控制器，只给「知道了」）：

```kotlin
            if (state.quotaExhausted) {
                QuotaExhaustedDialog(onGoSettings = null, onDismiss = vm::dismissQuotaDialog)
            }
```
并 import `com.yanzhong.app.ui.ai.QuotaExhaustedDialog`。

- [ ] **Step 5: 长文档补生成入口接判定**

`PlanDocumentScreen.kt` 的 `regenerate()` 失败分支（现 111–118 行）改成先判额度：

```kotlin
                { e ->
                    regenerating = false
                    if (e.planServerError()?.isQuotaExhausted() == true) {
                        quotaExhausted = true
                    } else {
                        regenError = when {
                            e is HttpException && e.code() == 404 -> "当前服务端版本较旧，不支持补生成文档"
                            e is HttpException -> "文档生成失败(${e.code()})，请稍后重试"
                            else -> "文档生成失败，请检查网络后重试"
                        }
                    }
                },
```

在状态声明区（`var regenError by remember { mutableStateOf<String?>(null) }` 之后）加：

```kotlin
    var quotaExhausted by remember { mutableStateOf(false) }
```

在 `PlanDocumentScreen` 函数体末尾（`LaunchedEffect(reloadKey) { ... }` 之后）加：

```kotlin
    if (quotaExhausted) {
        QuotaExhaustedDialog(
            onGoSettings = {
                quotaExhausted = false
                navController.navigate(Routes.AI_SETTINGS)
            },
            onDismiss = { quotaExhausted = false }
        )
    }
```

并在 import 区加（该文件目前没有 import 过 `Routes`；`planServerError`/`isQuotaExhausted` 与它在同一个 `ui.plan` 包，不需要 import）：

```kotlin
import com.yanzhong.app.ui.ai.QuotaExhaustedDialog
import com.yanzhong.app.ui.nav.Routes
```

- [ ] **Step 6: 用量弹层显示余额**

1. `AiUsageSheet.kt` 的签名加一个参数（`onDismiss` 之前）：

```kotlin
fun AiUsageSheet(
    today: UsageSummaryDto?,
    month: UsageSummaryDto?,
    byFeature: List<AiUsageFeatureDto>,
    quota: AiQuotaDto?,
    onDismiss: () -> Unit,
)
```

2. 在两个 `UsageCard` 那一行 `Row(...) { ... }` 之后的 `Spacer(Modifier.height(14.dp))` 后面插入：

```kotlin
        if (quota != null) {
            Text(
                "剩余额度 ${AiQuotaFormat.tokens(quota.balance)} / ${AiQuotaFormat.tokens(quota.cap)}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Spacer(Modifier.height(8.dp))
        }
```

并在 import 区加：

```kotlin
import com.yanzhong.app.data.remote.AiQuotaDto
import com.yanzhong.app.ui.ai.AiQuotaFormat
```

3. `PlanInterviewScreen.kt` 的调用处（现 352–357 行）补参数：

```kotlin
            AiUsageSheet(
                today = state.todayUsage,
                month = state.monthUsage,
                byFeature = state.usageByFeature,
                quota = state.todayQuota,
                onDismiss = vm::dismissUsageSheet
            )
```

4. `PlanInterviewViewModel.refreshUsage()`（现 810–815 行）改成把额度一起写进状态：

```kotlin
    private suspend fun refreshUsage() {
        val usage = runCatching { ApiClient.api().getAiUsage(deviceUtcOffsetMinutes()) }.getOrNull() ?: return
        _ui.update {
            it.copy(todayUsage = usage.today, monthUsage = usage.month, usageByFeature = usage.byFeature,
                todayQuota = usage.quota)
        }
    }
```

- [ ] **Step 7: 编译与单测**

Run: `.\gradlew.bat :app:testDebugUnitTest`
Expected: 全部单测通过，编译无错误。

---

### Task 18: 端到端验收（本地服务端 + 模拟器）

**Files:** 无代码改动；本任务只做验证与记录。

**Interfaces:**
- Consumes: Task 1–17 的全部产出
- Produces: 一份验收记录（写在回复里，不写进仓库）

- [ ] **Step 1: 起本地服务端**

在 `server/` 下准备 `.env`（复制 `.env.example`，填 `DATABASE_URL`、`JWT_SECRET`、`LLM_API_KEY`），并生成加密密钥：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```
把输出填进 `AI_KEY_SECRET`，`AI_QUOTA_ENABLED=false`。

Run: `npm run db:push && npm run dev`
Expected: 启动无报错，`GET /healthz` 返回 200。

- [ ] **Step 2: 额度链路（灰度关闭）**

用一次性测试账号登录 App（模拟器，AVD `Pixel_6a`，强制竖屏），进入「我的 → AI 设置」：
- 首次进入显示余额 `3,000,000`，再退出重进**不重复发放**；
- 点「签到领 500,000」→ 余额变 `3,500,000`，按钮变「今日已签到,明天再来」；
- 再点一次无变化；
- 走一次「备考面谈」→ 余额下降，`GET /api/v1/usage/ai` 的 `quota.balance` 与界面一致。

- [ ] **Step 3: 拦截链路（灰度开启）**

把 `.env` 的 `AI_QUOTA_ENABLED` 改成 `true` 后重启服务端；用管理端接口把测试账号余额扣到 0：

```bash
curl -X POST http://127.0.0.1:3000/api/v1/admin/quota \
  -H "X-Admin-Token: $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"username":"<测试账号>","delta":-5000000,"note":"验收扣光"}'
```

在 App 里再发一次面谈 → 弹出「免费额度已用完」，点「去 AI 设置」能跳到设置页；点签到后再试 → 恢复正常。

- [ ] **Step 4: BYOK 链路**

在「AI 设置」选 DeepSeek，填一个**真实可用**的 Key → 点「测试并保存」：
- 保存成功，模式自动切到「用自己的 Key」，显示 `sk-...末4位`；
- 走一次面谈成功；管理端 `GET /api/v1/admin/usage` 里该调用 `source=byok`，余额不变；
- 切回「用日拱的模型」→ 再走一次面谈，`source=owner`，余额下降。

再填一个**无效** Key → 保存被拒并提示「密钥无效或已过期,请检查后重试」，数据库 `user_llm_keys` 无新增记录。（保存失败时输入框保留原值，方便改错字后重试。）

- [ ] **Step 5: 安全核对**

```bash
# 明文 Key 不得出现在库里
docker compose exec -T mysql mysql -uroot -p"$PW" -N -e "SELECT apiKeyCipher, keyHint FROM yanzhong.user_llm_keys"
```
Expected: `apiKeyCipher` 是 base64 密文，不含 `sk-`；`keyHint` 只有 4 位。
同时确认服务端日志里没有出现任何 `sk-` 开头的字符串。

- [ ] **Step 6: 回归**

Run（服务端）: `npm run verify`
Run（客户端，PowerShell）: `.\gradlew.bat :app:testDebugUnitTest`
Expected: 两端全绿。

- [ ] **Step 7: 收尾**

向产品负责人汇报验收结果，并说明：本次**未**执行 commit / push / 部署 / OTA；是否提交与何时上线由其决定。上线前需在生产 `.env` 配 `AI_KEY_SECRET`，并保持 `AI_QUOTA_ENABLED=false` 观察一段时间再打开拦截。
