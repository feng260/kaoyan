# 研钟邀测上线前 P0 改造 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 HTTPS 闸门就绪前完成研钟邀测上线所需的账号、合规、限流、用量告警、备份与 OTA 加固。

**Architecture:** 服务端保持 Koa + Prisma 单实例结构，新增无状态纯函数模块（限流键、验证码、邀请码、告警判定）承载可单测逻辑，路由只做装配；App 新增首启同意门作为所有业务的统一前置，账号流程改为邮箱验证码，注销时清空本机数据并重启进程；部署侧用 Caddy 终结 TLS、3000 端口只绑 127.0.0.1、COS 异地备份。

**Tech Stack:** Kotlin + Jetpack Compose + Room + DataStore + Retrofit/OkHttp；Koa + TypeScript + Prisma + MySQL 8 + node:test + nodemailer；Caddy 2 + Docker Compose + rclone(TencentCOS) + systemd timer。

**Spec:** `docs/superpowers/specs/2026-11-11-launch-p0-design.md`

## Global Constraints

- 只允许在 `main` 分支工作，不新建分支。
- `git commit` / `git push` / 服务端部署必须由产品负责人单独确认；任务中的 Commit 步骤在获得同意后执行，或集中到一次评审后执行。
- 任何日志、仓库文件都不得出现服务器 SSH 凭证、测试账号密码、验证码、重置 token、完整邮箱。
- 域名是部署期参数。本计划统一写作 `api.yanzhong.app`；实际注册域名确定后，必须同步替换 Caddyfile、`YANZHONG_API_BASE`、隐私政策链接与验收命令中的该值。
- Windows/MSYS 上 `./gradlew` 不可用，App 构建统一用 PowerShell：`gradlew.bat`，参数 `-Dorg.gradle.jvmargs=-Xmx1536m`，输出按 GBK 读取。
- 服务端 Node 版本最低 24；`npm run verify`（typecheck + test + build）是每个服务端任务的通过门槛。
- App 每个任务至少通过 `:app:compileDebugKotlin` 或 `:app:assembleRelease`；UI 行为需真机/模拟器冒烟。
- 隐私政策版本统一为 `2026-11`，服务端 `POLICY_VERSION` 与 App `ConsentStore.CONSENT_VERSION` 必须一致。

---

## Phase A：服务端加固

### Task 1: 依赖升级与运行时加固

**Files:**
- Modify: `server/package.json`
- Modify: `server/Dockerfile`
- Modify: `server/src/middlewares/error.ts`
- Modify: `server/package-lock.json`（npm 命令自动更新）
- Test: `server/package.json` 的 `verify` 脚本

**Interfaces:**
- Consumes: 无
- Produces: Node 24 运行时；`zod@4`（后续任务继续使用 `z.string().email()` 与 `err.issues`）；`nodemailer@10` 供 Task 3 使用。

- [ ] **Step 1: 记录当前漏洞基线**

Run:
```bash
cd server
npm audit --omit=dev --registry=https://registry.npmjs.org
```
Expected: 5 high + 1 moderate（`@prisma/config`、`deepmerge-ts`、`nodemailer`、`prisma`、`qs`、`zod`）。

- [ ] **Step 2: 升级有已知高危的依赖**

Run:
```bash
cd server
npm install zod@^4.6.7 nodemailer@^10.5.0
npm audit fix --omit=dev --registry=https://registry.npmjs.org
npm audit --omit=dev --registry=https://registry.npmjs.org
```
Expected: `found 0 vulnerabilities`。若 `@types/nodemailer` 与 nodemailer 10 自带类型冲突（`Duplicate identifier`），执行 `npm uninstall @types/nodemailer` 后重跑 `npm run typecheck`。

- [ ] **Step 3: 修复 zod 4 类型变化**

`server/src/middlewares/error.ts` 中 `ZodError` 分支改为使用 `issues`：

```ts
} else if (err instanceof ZodError) {
  ctx.status = 400
  ctx.body = {
    error: 'INVALID_PARAMS',
    message: '参数校验失败',
    details: err.issues.map(e => `${e.path.join('.')}: ${e.message}`),
  }
}
```

Run:
```bash
cd server
npm run typecheck
```
Expected: PASS。若出现其他 zod 4 类型错误，逐条改成 `issues` / `z.email()` 等价写法，不得回退版本。

- [ ] **Step 4: package.json 运行时声明**

```json
"engines": { "node": ">=24" }
```

- [ ] **Step 5: Dockerfile 升级 Node 24 并以非 root 运行**

```dockerfile
FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx prisma generate && npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --from=build --chown=node:node /app/docs ./docs
COPY --from=build --chown=node:node /app/public ./public
RUN mkdir -p /app/releases && chown -R node:node /app/releases
USER node
EXPOSE 3000
CMD ["sh", "-c", "npx prisma db push --skip-generate && node dist/index.js"]
```

- [ ] **Step 6: 全量验证**

Run:
```bash
cd server
npm run verify
npm audit --omit=dev --registry=https://registry.npmjs.org
```
Expected: typecheck + 全部 node:test + build 通过；0 vulnerabilities。

- [ ] **Step 7: Commit（需产品负责人确认）**

```bash
git add server/package.json server/package-lock.json server/Dockerfile server/src/middlewares/error.ts
git commit -m "chore(server): upgrade to Node 24, patch zod/nodemailer vulnerabilities, run as non-root"
```

---

### Task 2: 分层限流与真实 IP

**Files:**
- Modify: `server/src/middlewares/ratelimit.ts`
- Modify: `server/src/modules/auth/routes.ts`
- Test: `server/src/middlewares/ratelimit.test.ts`（新建）

**Interfaces:**
- Consumes: `env.trustProxy`（已存在）
- Produces:
  - `clientAddress(ctx: Context, trustProxy: boolean): string`
  - `accountKey(raw: unknown): string`（SHA-256 前 16 位）
  - `bucketKey(name: string, scope: string): string`
  - `bodyField(ctx: Context, field: string): unknown`
  - `rateLimit(opts: { name; max; windowMs; key?: (ctx) => string })`

- [ ] **Step 1: 写失败测试**

`server/src/middlewares/ratelimit.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { accountKey, bucketKey, clientAddress } from './ratelimit'

const ctxWith = (overrides: Record<string, unknown> = {}) => ({
  ip: '203.0.113.9',
  req: { socket: { remoteAddress: '10.0.0.2' } },
  ...overrides,
} as any)

test('clientAddress 在未信任代理时使用 socket 地址', () => {
  assert.equal(clientAddress(ctxWith(), false), '10.0.0.2')
})

test('clientAddress 在信任代理时使用 ctx.ip', () => {
  assert.equal(clientAddress(ctxWith(), true), '203.0.113.9')
})

test('accountKey 归一化大小写并且不包含明文账号', () => {
  const a = accountKey('  Alice@Example.com ')
  const b = accountKey('alice@example.com')
  assert.equal(a, b)
  assert.match(a, /^[0-9a-f]{16}$/)
  assert.ok(!a.includes('alice'))
})

test('bucketKey 按限流器名字隔离桶', () => {
  assert.notEqual(bucketKey('login-user', 'x'), bucketKey('login-user-ip', 'x'))
})
```

- [ ] **Step 2: 运行测试确认失败**

Run:
```bash
cd server
node --import tsx --test src/middlewares/ratelimit.test.ts
```
Expected: FAIL，`clientAddress is not a function`。

- [ ] **Step 3: 重写限流中间件**

`server/src/middlewares/ratelimit.ts`：

```ts
import crypto from 'crypto'
import { Context, Next } from 'koa'
import { env } from '../config/env'

/**
 * 内存令牌桶限流(单实例部署足够;上云多实例时换 Redis 实现,接口不变)。
 * 桶键 = 限流器名 + 作用域;作用域由调用方决定(IP、账号哈希或二者组合)。
 */
const buckets = new Map<string, { count: number; resetAt: number }>()

setInterval(() => {
  const now = Date.now()
  for (const [k, b] of buckets) if (b.resetAt < now) buckets.delete(k)
}, 60_000).unref()

/** 可信代理后用 ctx.ip(已含 XFF 解析结果);直连时只认 socket,防伪造 XFF 绕过 */
export function clientAddress(ctx: Context, trustProxy: boolean): string {
  return trustProxy ? ctx.ip : (ctx.req.socket.remoteAddress ?? ctx.ip ?? 'unknown')
}

/** 账号/邮箱只以哈希片段进入桶键,日志与内存里不出现明文 */
export function accountKey(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return value ? crypto.createHash('sha256').update(value).digest('hex').slice(0, 16) : 'anonymous'
}

export function bucketKey(name: string, scope: string): string {
  return `${name}:${scope}`
}

/** 路由里取 body 字段做限流键;bodyparser 在路由之前完成解析 */
export function bodyField(ctx: Context, field: string): unknown {
  const body = ctx.request.body as Record<string, unknown> | undefined
  return body?.[field]
}

export type RateLimitOptions = {
  name: string
  max: number
  windowMs: number
  /** 不传则按真实 IP;传了则完全由调用方决定作用域 */
  key?: (ctx: Context) => string
}

export function rateLimit(opts: RateLimitOptions) {
  return async (ctx: Context, next: Next) => {
    const scope = opts.key ? opts.key(ctx) : clientAddress(ctx, env.trustProxy)
    const key = bucketKey(opts.name, scope)
    const now = Date.now()
    const b = buckets.get(key)
    if (!b || b.resetAt < now) {
      buckets.set(key, { count: 1, resetAt: now + opts.windowMs })
    } else if (b.count >= opts.max) {
      ctx.status = 429
      ctx.set('Retry-After', String(Math.ceil((b.resetAt - now) / 1000)))
      ctx.body = { error: 'RATE_LIMITED', message: '请求过于频繁,请稍后再试' }
      return
    } else {
      b.count++
    }
    await next()
  }
}

/** 预设:敏感接口 5 次/15 分钟(仍按 IP;需要更细的桶在路由上显式声明) */
export const strictLimit = () => rateLimit({ name: 'strict', max: 5, windowMs: 15 * 60_000 })
/** 预设:普通接口 60 次/分钟 */
export const apiLimit = () => rateLimit({ name: 'api', max: 60, windowMs: 60_000 })
```

- [ ] **Step 4: 登录路由改为三层桶**

`server/src/modules/auth/routes.ts` 顶部增加：

```ts
import { clientAddress, accountKey, bodyField, rateLimit } from '../../middlewares/ratelimit'
import { env } from '../../config/env'

const loginIpLimit = rateLimit({ name: 'login-ip', max: 30, windowMs: 15 * 60_000 })
const loginUserLimit = rateLimit({
  name: 'login-user',
  max: 10,
  windowMs: 15 * 60_000,
  key: ctx => accountKey(bodyField(ctx, 'username')),
})
const loginUserIpLimit = rateLimit({
  name: 'login-user-ip',
  max: 5,
  windowMs: 15 * 60_000,
  key: ctx => `${clientAddress(ctx, env.trustProxy)}:${accountKey(bodyField(ctx, 'username'))}`,
})
```

登录路由改为：

```ts
router.post('/login', loginIpLimit, loginUserLimit, loginUserIpLimit, async ctx => {
  const body = loginSchema.parse(ctx.request.body)
  const result = await authService.login({ ...body, ip: ctx.ip })
  ctx.body = result
})
```

- [ ] **Step 5: 注册/刷新/注销桶保持可用**

`register` 继续使用 `strictLimit()`；`refresh`、`logout`、`password/change` 不变。`account/routes.ts` 的 `account-delete` 桶无需改动，`rateLimit` 默认键已自动切到真实 IP。

- [ ] **Step 6: 运行测试**

Run:
```bash
cd server
node --import tsx --test src/middlewares/ratelimit.test.ts
npm run verify
```
Expected: 4 tests PASS；verify 通过。

- [ ] **Step 7: Commit（需产品负责人确认）**

```bash
git add server/src/middlewares/ratelimit.ts server/src/middlewares/ratelimit.test.ts server/src/modules/auth/routes.ts
git commit -m "feat(server): key rate limits by real client IP and account hash"
```

---

### Task 3: 邮箱验证码存储与邮件发送

**Files:**
- Create: `server/src/shared/mailer.ts`
- Create: `server/src/modules/auth/emailCode.ts`
- Test: `server/src/shared/mailer.test.ts`（新建）
- Test: `server/src/modules/auth/emailCode.test.ts`（新建）

**Interfaces:**
- Consumes: `env.jwtSecret`、`env.smtp`、`smtpConfigured()`
- Produces:
  - `normalizeEmail(raw: string): string`
  - `generateCode(): string`
  - `hashCode(code: string, email: string, purpose: EmailCodePurpose): string`
  - `createEmailCodeStore(db, clock?)` → `{ issue(email, purpose), verify(email, purpose, code) }`
  - `assertSmtpConfigured(): void`
  - `sendMail({ to, subject, text }): Promise<void>`
  - `verificationMail(code, purpose): { subject, text }`
  - `describeMailError(error): string`

- [ ] **Step 1: 写失败测试（验证码）**

`server/src/modules/auth/emailCode.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_CODE_ATTEMPTS, createEmailCodeStore, generateCode, hashCode, normalizeEmail,
} from './emailCode'

type Row = {
  id: number; email: string; purpose: string; codeHash: string
  expiresAt: number; attempts: number; consumedAt: number | null; createdAt: number
}

function fakeDb() {
  const rows: Row[] = []
  let nextId = 1
  return {
    rows,
    db: {
      emailCode: {
        async deleteMany({ where }: any) {
          for (let i = rows.length - 1; i >= 0; i--) {
            const r = rows[i]
            if (r.email === where.email && r.purpose === where.purpose && r.consumedAt === null) rows.splice(i, 1)
          }
        },
        async create({ data }: any) {
          rows.push({ id: nextId++, ...data })
        },
        async findFirst({ where }: any) {
          return [...rows].reverse().find(r => r.email === where.email && r.purpose === where.purpose && r.consumedAt === null) ?? null
        },
        async update({ where, data }: any) {
          const row = rows.find(r => r.id === where.id)!
          if (data.attempts?.increment) row.attempts += data.attempts.increment
          if (data.consumedAt !== undefined) row.consumedAt = data.consumedAt
        },
      },
    },
  }
}

test('generateCode 总是 6 位数字', () => {
  for (let i = 0; i < 50; i++) assert.match(generateCode(), /^\d{6}$/)
})

test('normalizeEmail 去空格并转小写', () => {
  assert.equal(normalizeEmail('  Alice@Example.COM '), 'alice@example.com')
})

test('hashCode 与明文验证码、邮箱大小写无关但随 purpose 变化', () => {
  const a = hashCode('123456', 'A@b.com', 'register')
  const b = hashCode('123456', ' a@B.com ', 'register')
  assert.equal(a, b)
  assert.notEqual(a, hashCode('123456', 'a@b.com', 'reset'))
  assert.ok(!a.includes('123456'))
})

test('验证码 10 分钟内有效且只能消费一次', async () => {
  const { db } = fakeDb()
  let now = 1_000
  const store = createEmailCodeStore(db, () => now)
  const code = await store.issue('a@b.com', 'register')
  assert.equal(await store.verify('a@b.com', 'register', code), true)
  assert.equal(await store.verify('a@b.com', 'register', code), false)
})

test('过期验证码被拒绝', async () => {
  const { db } = fakeDb()
  let now = 1_000
  const store = createEmailCodeStore(db, () => now)
  const code = await store.issue('a@b.com', 'reset')
  now += 10 * 60_000 + 1
  assert.equal(await store.verify('a@b.com', 'reset', code), false)
})

test('连续输错 5 次后即使输对也被拒绝', async () => {
  const { db } = fakeDb()
  const store = createEmailCodeStore(db, () => 1_000)
  const code = await store.issue('a@b.com', 'register')
  for (let i = 0; i < MAX_CODE_ATTEMPTS; i++) {
    assert.equal(await store.verify('a@b.com', 'register', '000000'), false)
  }
  assert.equal(await store.verify('a@b.com', 'register', code), false)
})

test('签发新验证码会作废旧验证码', async () => {
  const { db } = fakeDb()
  const store = createEmailCodeStore(db, () => 1_000)
  const first = await store.issue('a@b.com', 'register')
  const second = await store.issue('a@b.com', 'register')
  assert.notEqual(first, second)
  assert.equal(await store.verify('a@b.com', 'register', first), false)
  assert.equal(await store.verify('a@b.com', 'register', second), true)
})
```

- [ ] **Step 2: 运行测试确认失败**

Run:
```bash
cd server
node --import tsx --test src/modules/auth/emailCode.test.ts
```
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 emailCode.ts**

```ts
import crypto from 'crypto'
import { env } from '../../config/env'
import { sha256 } from '../../shared/jwt'

export type EmailCodePurpose = 'register' | 'reset'

const CODE_TTL_MS = 10 * 60_000
export const MAX_CODE_ATTEMPTS = 5

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase()
}

export function generateCode(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0')
}

/** 绑定邮箱与用途的哈希:库里没有可重放的明文验证码 */
export function hashCode(code: string, email: string, purpose: EmailCodePurpose): string {
  return sha256(`${code.trim()}:${normalizeEmail(email)}:${purpose}:${env.jwtSecret}`)
}

type Row = {
  id: number
  email: string
  purpose: string
  codeHash: string
  expiresAt: bigint | number
  attempts: number
  consumedAt: bigint | number | null
  createdAt: bigint | number
}

export interface EmailCodeDb {
  emailCode: {
    deleteMany(args: any): Promise<unknown>
    create(args: any): Promise<unknown>
    findFirst(args: any): Promise<Row | null>
    update(args: any): Promise<unknown>
  }
}

export function createEmailCodeStore(db: EmailCodeDb, clock: () => number = Date.now) {
  async function issue(email: string, purpose: EmailCodePurpose): Promise<string> {
    const normalized = normalizeEmail(email)
    await db.emailCode.deleteMany({ where: { email: normalized, purpose, consumedAt: null } })
    const code = generateCode()
    await db.emailCode.create({
      data: {
        email: normalized,
        purpose,
        codeHash: hashCode(code, normalized, purpose),
        expiresAt: clock() + CODE_TTL_MS,
        attempts: 0,
        consumedAt: null,
        createdAt: clock(),
      },
    })
    return code
  }

  async function verify(email: string, purpose: EmailCodePurpose, code: string): Promise<boolean> {
    const normalized = normalizeEmail(email)
    const row = await db.emailCode.findFirst({
      where: { email: normalized, purpose, consumedAt: null },
      orderBy: { id: 'desc' },
    })
    if (!row) return false
    if (Number(row.expiresAt) < clock() || row.attempts >= MAX_CODE_ATTEMPTS) return false
    if (row.codeHash !== hashCode(code, normalized, purpose)) {
      await db.emailCode.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } })
      return false
    }
    await db.emailCode.update({ where: { id: row.id }, data: { consumedAt: clock() } })
    return true
  }

  return { issue, verify }
}
```

- [ ] **Step 4: 写邮件测试**

`server/src/shared/mailer.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { describeMailError, verificationMail } from './mailer'

test('注册验证码邮件包含 6 位验证码与有效期', () => {
  const mail = verificationMail('123456', 'register')
  assert.match(mail.subject, /注册/)
  assert.match(mail.text, /123456/)
  assert.match(mail.text, /10 分钟/)
})

test('重置验证码邮件不泄露账号信息', () => {
  const mail = verificationMail('654321', 'reset')
  assert.match(mail.subject, /重置/)
  assert.match(mail.text, /654321/)
  assert.ok(!mail.text.includes('@'))
})

test('describeMailError 只保留错误码与响应码', () => {
  const err = Object.assign(new Error('550 mailbox unavailable for alice@example.com'), {
    code: 'EENVELOPE',
    responseCode: 550,
  })
  const text = describeMailError(err)
  assert.match(text, /EENVELOPE/)
  assert.match(text, /550/)
  assert.ok(!text.includes('alice@example.com'))
})
```

- [ ] **Step 5: 运行确认失败**

Run:
```bash
cd server
node --import tsx --test src/shared/mailer.test.ts
```
Expected: FAIL，模块不存在。

- [ ] **Step 6: 实现 mailer.ts**

```ts
import nodemailer from 'nodemailer'
import { env, smtpConfigured } from '../config/env'
import { ApiError } from '../middlewares/error'

export function assertSmtpConfigured(): void {
  if (!smtpConfigured()) {
    throw new ApiError(503, 'EMAIL_NOT_CONFIGURED', '邮件服务未配置,请联系管理员')
  }
}

export function describeMailError(error: unknown): string {
  const e = error as { code?: unknown; responseCode?: unknown; message?: unknown } | null
  const code = typeof e?.code === 'string' ? e.code : 'UNKNOWN'
  const responseCode = typeof e?.responseCode === 'number' ? ` response=${e.responseCode}` : ''
  return `${code}${responseCode}`
}

export async function sendMail(input: { to: string; subject: string; text: string }): Promise<void> {
  assertSmtpConfigured()
  const transport = nodemailer.createTransport({
    host: env.smtp.host,
    port: env.smtp.port,
    secure: env.smtp.secure,
    auth: { user: env.smtp.user, pass: env.smtp.pass },
    connectionTimeout: 10_000,
  })
  await transport.sendMail({ from: env.smtp.from, to: input.to, subject: input.subject, text: input.text })
}

const TITLES: Record<'register' | 'reset', string> = {
  register: '注册验证码',
  reset: '重置密码验证码',
}

export function verificationMail(code: string, purpose: 'register' | 'reset'): { subject: string; text: string } {
  const title = TITLES[purpose]
  return {
    subject: `研钟 · ${title}`,
    text: `${title}:${code}\n10 分钟内有效,仅可使用一次。\n若非本人操作,请忽略本邮件。`,
  }
}
```

- [ ] **Step 7: 运行测试**

Run:
```bash
cd server
node --import tsx --test src/modules/auth/emailCode.test.ts src/shared/mailer.test.ts
npm run verify
```
Expected: 全部 PASS。

- [ ] **Step 8: Commit（需产品负责人确认）**

```bash
git add server/src/shared/mailer.ts server/src/shared/mailer.test.ts server/src/modules/auth/emailCode.ts server/src/modules/auth/emailCode.test.ts
git commit -m "feat(server): add hashed email verification codes and SMTP mailer"
```

---

### Task 4: 邮箱注册、邀请码、验证码找回与政策版本

**Files:**
- Modify: `server/prisma/schema.prisma`
- Modify: `server/src/config/env.ts`
- Modify: `server/src/modules/auth/consent.ts`
- Modify: `server/src/modules/auth/consent.test.ts`
- Create: `server/src/modules/auth/invite.ts`
- Create: `server/src/modules/auth/invite.test.ts`
- Modify: `server/src/modules/auth/service.ts`
- Modify: `server/src/modules/auth/routes.ts`
- Modify: `server/src/modules/account/service.ts`
- Modify: `server/src/modules/account/routes.ts`
- Modify: `server/src/index.ts`

**Interfaces:**
- Consumes: Task 3 的 `createEmailCodeStore`、`normalizeEmail`、`sendMail`、`verificationMail`、`assertSmtpConfigured`、`describeMailError`
- Produces:
  - `assertInvite(raw: unknown): void`
  - `authService.requestRegisterCode({ email, inviteCode })`
  - `authService.register({ username, password, email, code, inviteCode, termsAccepted, privacyAccepted })`
  - `authService.forgotPassword(email)`
  - `authService.resetPasswordWithCode({ email, code, newPassword })`
  - `accountService.acceptPolicy(userGuid, version)`
  - `assertPolicyVersion(version): void`

- [ ] **Step 1: 写失败测试（邀请码与政策版本）**

`server/src/modules/auth/invite.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { ApiError } from '../../middlewares/error'
import { assertInvite, parseInviteCodes } from './invite'

test('parseInviteCodes 去空白与空项', () => {
  assert.deepEqual(parseInviteCodes(' a, b ,,c '), ['a', 'b', 'c'])
})

test('生产环境未配置邀请码时拒绝注册', () => {
  const prev = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  try {
    assert.throws(() => assertInvite('anything'), (err: unknown) => {
      assert.ok(err instanceof ApiError)
      assert.equal(err.code, 'INVITE_REQUIRED')
      return true
    })
  } finally {
    process.env.NODE_ENV = prev
  }
})

test('开发环境未配置邀请码时放行', () => {
  const prev = process.env.NODE_ENV
  process.env.NODE_ENV = 'development'
  try {
    assert.doesNotThrow(() => assertInvite(undefined))
  } finally {
    process.env.NODE_ENV = prev
  }
})

test('配置后错误或缺失邀请码被拒绝', () => {
  const prev = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  process.env.INVITE_CODES = 'alpha,beta'
  try {
    assert.throws(() => assertInvite('wrong'), /邀请码/)
    assert.throws(() => assertInvite(undefined), /邀请码/)
    assert.doesNotThrow(() => assertInvite(' beta '))
  } finally {
    process.env.NODE_ENV = prev
    delete process.env.INVITE_CODES
  }
})
```

`server/src/modules/auth/consent.test.ts` 追加：

```ts
import { assertPolicyVersion } from './consent'

test('assertPolicyVersion 拒绝过期版本', () => {
  assert.throws(
    () => assertPolicyVersion('2026-09'),
    (err: unknown) => {
      assert.ok(err instanceof ApiError)
      assert.equal(err.status, 409)
      assert.equal(err.code, 'POLICY_VERSION_MISMATCH')
      return true
    },
  )
})

test('assertPolicyVersion 接受当前版本', () => {
  assert.doesNotThrow(() => assertPolicyVersion(POLICY_VERSION))
})
```

并把原测试中的版本断言改为：

```ts
test('policy version and effective date are published for the client to display', () => {
  assert.equal(POLICY_VERSION, '2026-11')
  assert.equal(POLICY_EFFECTIVE_DATE, '2026-11-25')
})
```

- [ ] **Step 2: 运行确认失败**

Run:
```bash
cd server
node --import tsx --test src/modules/auth/invite.test.ts src/modules/auth/consent.test.ts
```
Expected: FAIL。

- [ ] **Step 3: 实现 invite.ts**

```ts
import crypto from 'crypto'
import { ApiError } from '../../middlewares/error'

export function parseInviteCodes(raw: string | undefined): string[] {
  return (raw ?? '').split(',').map(s => s.trim()).filter(Boolean)
}

function configuredCodes(): string[] {
  return parseInviteCodes(process.env.INVITE_CODES)
}

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value).digest()
}

/** 恒时比较:长度不同也走同一条路径,不因提前返回泄露前缀信息 */
function sameSecret(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256(a), sha256(b))
}

export function assertInvite(raw: unknown): void {
  const codes = configuredCodes()
  const nodeEnv = process.env.NODE_ENV ?? 'development'
  if (codes.length === 0) {
    // 本地/测试环境允许不配邀请码;生产必须显式配置,否则等同于公开注册
    if (nodeEnv !== 'production') return
    throw new ApiError(400, 'INVITE_REQUIRED', '当前需要邀请码才能注册')
  }
  const candidate = typeof raw === 'string' ? raw.trim() : ''
  if (!candidate) throw new ApiError(400, 'INVITE_REQUIRED', '请输入邀请码')
  const matched = codes.some(code => sameSecret(candidate, code))
  if (!matched) throw new ApiError(400, 'INVITE_INVALID', '邀请码无效')
}
```

- [ ] **Step 4: 实现 consent.ts 版本函数**

```ts
/** 当前生效的协议版本:注册与重新同意时落库 */
export const POLICY_VERSION = '2026-11'
/** 协议生效日期(协议页展示用) */
export const POLICY_EFFECTIVE_DATE = '2026-11-25'

export function assertPolicyVersion(version: string): void {
  if (version !== POLICY_VERSION) {
    throw new ApiError(409, 'POLICY_VERSION_MISMATCH', '协议版本已更新,请重新阅读并同意')
  }
}
```

- [ ] **Step 5: 扩展 Prisma schema**

`server/prisma/schema.prisma` 的 `User` 增加：

```prisma
  // 邮箱验证与政策版本:注册时写入,找回密码要求邮箱可收信
  emailVerifiedAt       DateTime?
  acceptedPolicyVersion String? @db.VarChar(16)
```

文件末尾新增：

```prisma
// ---------- 邮箱验证码 ----------

/// 验证码只存哈希;一次签发只保留最新一条有效记录
model EmailCode {
  id         Int     @id @default(autoincrement())
  email      String  @db.VarChar(255)
  purpose    String  @db.VarChar(16) // register / reset
  codeHash   String  @db.VarChar(100)
  expiresAt  BigInt
  attempts   Int     @default(0)
  consumedAt BigInt?
  createdAt  BigInt

  @@index([email, purpose, createdAt])
  @@map("email_codes")
}
```

- [ ] **Step 6: env.ts 增加邀请码配置**

`server/src/config/env.ts` 的 `inviteCodes`：

```ts
  // 邀测期静态邀请码,逗号分隔;生产未配置时注册会返回 INVITE_REQUIRED
  inviteCodes: (process.env.INVITE_CODES ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean),
```

- [ ] **Step 7: 重写 auth service 的注册/找回**

`server/src/modules/auth/service.ts` 顶部的 `import` 增加：

```ts
import { createEmailCodeStore, normalizeEmail } from './emailCode'
import { assertInvite } from './invite'
import { assertSmtpConfigured, describeMailError, sendMail, verificationMail } from '../../shared/mailer'
```

在 `issueTokens` 之后新增：

```ts
const emailCodes = createEmailCodeStore(prisma)

/** 注册第一步:校验邀请码与邮箱占用后发验证码 */
export async function requestRegisterCode(input: {
  email: string
  inviteCode?: string | null
}): Promise<void> {
  assertSmtpConfigured()
  assertInvite(input.inviteCode)
  const email = normalizeEmail(input.email)
  const exists = await prisma.user.findUnique({ where: { email } })
  if (exists) throw new ApiError(409, 'CONFLICT', '该邮箱已被注册')
  const code = await emailCodes.issue(email, 'register')
  await sendMail({ to: email, ...verificationMail(code, 'register') })
}
```

用下面的实现替换原 `register`：

```ts
/** email 必填:找回密码依赖它,注册即验证 */
export async function register(input: {
  username: string
  password: string
  email: string
  code: string
  inviteCode?: string | null
  termsAccepted?: boolean | null
  privacyAccepted?: boolean | null
}): Promise<PublicUser> {
  assertLegalConsent(input)
  assertInvite(input.inviteCode)
  const email = normalizeEmail(input.email)
  const exists = await prisma.user.findFirst({
    where: { OR: [{ username: input.username }, { email }] },
  })
  if (exists) throw new ApiError(409, 'CONFLICT', '用户名或邮箱已被注册')
  const verified = await emailCodes.verify(email, 'register', input.code)
  if (!verified) throw new ApiError(400, 'INVALID_EMAIL_CODE', '邮箱验证码错误或已过期')
  try {
    const acceptedAt = new Date(now())
    const user = await prisma.user.create({
      data: {
        guid: uuid(),
        username: input.username,
        email,
        emailVerifiedAt: acceptedAt,
        acceptedPolicyVersion: POLICY_VERSION,
        passwordHash: await bcrypt.hash(input.password, 12),
        termsAcceptedAt: acceptedAt,
        privacyAcceptedAt: acceptedAt,
        createdAt: now(),
      },
    })
    return publicUser(user)
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw new ApiError(409, 'CONFLICT', '用户名或邮箱已被注册')
    }
    throw e
  }
}
```

用下面两个函数替换原 `forgotPassword` 与 `resetPassword`：

```ts
/**
 * 找回密码第一步:统一返回成功,不暴露邮箱是否存在。
 * 发信失败只记录脱敏错误码;未配置 SMTP 时在查询前就返回 503,避免成为账号探测通道。
 */
export async function forgotPassword(emailRaw: string): Promise<{ sent: true }> {
  assertSmtpConfigured()
  const email = normalizeEmail(emailRaw)
  const user = await prisma.user.findUnique({ where: { email } })
  if (!user) return { sent: true }
  const code = await emailCodes.issue(email, 'reset')
  try {
    await sendMail({ to: email, ...verificationMail(code, 'reset') })
  } catch (error) {
    console.warn(`[mail] 重置验证码发送失败:${describeMailError(error)}`)
  }
  return { sent: true }
}

export async function resetPasswordWithCode(input: {
  email: string
  code: string
  newPassword: string
}): Promise<void> {
  const email = normalizeEmail(input.email)
  const verified = await emailCodes.verify(email, 'reset', input.code)
  if (!verified) throw new ApiError(400, 'INVALID_EMAIL_CODE', '验证码错误或已过期')
  const user = await prisma.user.findUnique({ where: { email } })
  if (!user) throw new ApiError(400, 'INVALID_EMAIL_CODE', '验证码错误或已过期')
  await prisma.user.update({
    where: { guid: user.guid },
    data: { passwordHash: await bcrypt.hash(input.newPassword, 12) },
  })
  await prisma.refreshToken.updateMany({ where: { userGuid: user.guid, revokedAt: null }, data: { revokedAt: now() } })
}
```

删除 `forgotPassword` 中旧的自定义 scheme 链接与 `[password-reset]` 日志分支；`resetPassword(token, ...)` 旧函数整体删除。

- [ ] **Step 8: 重写 auth 路由**

`server/src/modules/auth/routes.ts` 的 schema 与路由：

```ts
const registerSchema = z.object({
  username: z.string().min(3).max(32).regex(/^[a-zA-Z0-9_\u4e00-\u9fa5]+$/, '仅限中英文数字下划线'),
  password: z.string().min(8).max(64),
  email: z.string().email(),
  code: z.string().regex(/^\d{6}$/, '验证码为 6 位数字'),
  // 客户端 explicitNulls=true,未填时下发 null,必须用 nullish 放行
  inviteCode: z.string().max(64).nullish(),
  ...legalConsentSchema.shape,
})

const emailCodeSchema = z.object({
  email: z.string().email(),
  purpose: z.literal('register'),
  inviteCode: z.string().max(64).nullish(),
})

const forgotSchema = z.object({ email: z.string().email() })

const resetSchema = z.object({
  email: z.string().email(),
  code: z.string().regex(/^\d{6}$/),
  newPassword: z.string().min(8).max(64),
})

const codeIpLimit = rateLimit({ name: 'email-code-ip', max: 10, windowMs: 60 * 60_000 })
const codeEmailLimit = rateLimit({
  name: 'email-code-email',
  max: 3,
  windowMs: 60 * 60_000,
  key: ctx => accountKey(bodyField(ctx, 'email')),
})
const codeCooldown = rateLimit({
  name: 'email-code-cooldown',
  max: 1,
  windowMs: 60_000,
  key: ctx => accountKey(bodyField(ctx, 'email')),
})
const forgotIpLimit = rateLimit({ name: 'forgot-ip', max: 10, windowMs: 60 * 60_000 })
const forgotEmailLimit = rateLimit({
  name: 'forgot-email',
  max: 5,
  windowMs: 60 * 60_000,
  key: ctx => accountKey(bodyField(ctx, 'email')),
})
const resetIpLimit = rateLimit({ name: 'reset-ip', max: 10, windowMs: 60 * 60_000 })
const resetEmailLimit = rateLimit({
  name: 'reset-email',
  max: 5,
  windowMs: 60 * 60_000,
  key: ctx => accountKey(bodyField(ctx, 'email')),
})

router.post('/email/code', codeIpLimit, codeEmailLimit, codeCooldown, async ctx => {
  const body = emailCodeSchema.parse(ctx.request.body)
  await authService.requestRegisterCode(body)
  ctx.body = { sent: true }
})

router.post('/register', registerIpLimit, registerEmailLimit, async ctx => {
  const body = registerSchema.parse(ctx.request.body)
  const user = await authService.register(body)
  ctx.status = 201
  ctx.body = { user }
})

router.post('/password/forgot', forgotIpLimit, forgotEmailLimit, async ctx => {
  const body = forgotSchema.parse(ctx.request.body)
  ctx.body = await authService.forgotPassword(body.email)
})

router.post('/password/reset', resetIpLimit, resetEmailLimit, async ctx => {
  const body = resetSchema.parse(ctx.request.body)
  await authService.resetPasswordWithCode(body)
  ctx.status = 204
})
```

并在文件顶部补上注册桶：

```ts
const registerIpLimit = rateLimit({ name: 'register-ip', max: 10, windowMs: 60 * 60_000 })
const registerEmailLimit = rateLimit({
  name: 'register-email',
  max: 5,
  windowMs: 60 * 60_000,
  key: ctx => accountKey(bodyField(ctx, 'email')),
})
```

`forgot` 与 `reset` 路由不再使用 `strictLimit()`。

- [ ] **Step 9: 账号重新同意政策**

`server/src/modules/account/service.ts` 顶部导入：

```ts
import { assertPolicyVersion, POLICY_EFFECTIVE_DATE, POLICY_VERSION } from '../auth/consent'
```

在 `deleteAccount` 之前新增，并加入返回对象：

```ts
  /** 已登录用户升级后重新接受新政策:版本不符则 409 */
  async function acceptPolicy(userGuid: string, version: string): Promise<void> {
    await requireUser(userGuid)
    assertPolicyVersion(version)
    const at = new Date()
    await db.user.updateMany({
      where: { guid: userGuid },
      data: { acceptedPolicyVersion: version, termsAcceptedAt: at, privacyAcceptedAt: at },
    })
  }
```

```ts
  return { acceptPolicy, exportAccount, deleteAccount, getIdentity, updateIdentity }
```

`server/src/modules/account/routes.ts` 新增：

```ts
/** 重新同意政策:App 首启同意门在已登录状态下补报 */
router.post('/consent', requireAuth, apiLimit(), async ctx => {
  const body = z.object({ version: z.string().min(1).max(16) }).parse(ctx.request.body)
  await accountService.acceptPolicy(ctx.state.auth!.userGuid, body.version)
  ctx.status = 204
})
```

- [ ] **Step 10: index.ts 生产环境邀请码告警**

`server/src/index.ts` 的 `main()` 开头：

```ts
  if (env.nodeEnv === 'production' && env.inviteCodes.length === 0) {
    console.warn('[yanzhong-server] 生产环境未配置 INVITE_CODES,注册将对所有人开放')
  }
```

- [ ] **Step 11: 同步数据库并运行测试**

Run:
```bash
cd server
npx prisma db push --skip-generate
npm run typecheck
node --import tsx --test src/modules/auth/invite.test.ts src/modules/auth/consent.test.ts src/modules/auth/emailCode.test.ts
npm run verify
```
Expected: 全部 PASS。`db push` 只新增表与可空列，不丢数据。

- [ ] **Step 12: Commit（需产品负责人确认）**

```bash
git add server/prisma/schema.prisma server/src/config/env.ts server/src/modules/auth server/src/modules/account server/src/index.ts
git commit -m "feat(auth): require verified email + invite code, reset via email code, publish policy 2026-11"
```

---

### Task 5: WebSocket 改用 Authorization 头

**Files:**
- Modify: `server/src/shared/jwt.ts`
- Modify: `server/src/modules/status/ws.ts`
- Test: `server/src/shared/jwt.test.ts`（新建）
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/remote/StatusSyncClient.kt`

**Interfaces:**
- Consumes: 现有 `verifyAccessToken`
- Produces: `bearerToken(header: string | undefined): string`；`/ws` 不再接受 `?token=`

- [ ] **Step 1: 服务端失败测试**

`server/src/shared/jwt.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { bearerToken } from './jwt'

test('bearerToken 提取标准 Authorization 头', () => {
  assert.equal(bearerToken('Bearer abc.def.ghi'), 'abc.def.ghi')
  assert.equal(bearerToken('bearer abc'), 'abc')
})

test('bearerToken 拒绝空头与非 Bearer 方案', () => {
  assert.equal(bearerToken(undefined), '')
  assert.equal(bearerToken(''), '')
  assert.equal(bearerToken('Basic abc'), '')
})
```

- [ ] **Step 2: 运行确认失败**

Run:
```bash
cd server
node --import tsx --test src/shared/jwt.test.ts
```
Expected: FAIL。

- [ ] **Step 3: 实现 bearerToken 并改造 ws.ts**

`server/src/shared/jwt.ts` 追加：

```ts
/** 从 Authorization 头提取 Bearer token;WS 握手与 HTTP 共用一套格式 */
export function bearerToken(header: string | undefined): string {
  if (!header) return ''
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match?.[1]?.trim() ?? ''
}
```

`server/src/modules/status/ws.ts` 的 `connection` 回调改为：

```ts
  wss.on('connection', (ws, req) => {
    // 只认 Authorization 头:URL query 会落到反代访问日志里
    const token = bearerToken(req.headers.authorization)
    const payload = verifyAccessToken(token)
    if (!payload) {
      ws.close(4001, 'unauthorized')
      return
    }
```

导入：

```ts
import { bearerToken, verifyAccessToken } from '../../shared/jwt'
```

删除 `const url = new URL(...)` 与 `url.searchParams.get('token')`。

- [ ] **Step 4: App 连接加鉴权头**

`StatusSyncClient.kt` 的 `connect()` 内：

```kotlin
            val wsUrl = server.replaceFirst("http", "ws") + "/ws"
            val request = Request.Builder()
                .url(wsUrl)
                .header("Authorization", "Bearer $access")
                .build()
```

删除原来的 `+ "/ws?token=" + access`。

- [ ] **Step 5: 验证**

Run:
```bash
cd server
node --import tsx --test src/shared/jwt.test.ts
npm run verify
```
App:
```powershell
cd F:\kaoyan-app-prd\YanZhong
.\gradlew.bat :app:compileDebugKotlin -Dorg.gradle.jvmargs=-Xmx1536m
```
Expected: 服务端测试通过；App 编译通过。真机验证：登录后多端状态同步在线，抓 Caddy 访问日志确认无 token 参数。

- [ ] **Step 6: Commit（需产品负责人确认）**

```bash
git add server/src/shared/jwt.ts server/src/shared/jwt.test.ts server/src/modules/status/ws.ts YanZhong/app/src/main/java/com/yanzhong/app/data/remote/StatusSyncClient.kt
git commit -m "fix(status): authenticate WebSocket via Authorization header"
```

---

### Task 6: AI 用量告警与管理端指标

**Files:**
- Modify: `server/src/config/env.ts`
- Create: `server/src/modules/usage/aiAlert.ts`
- Test: `server/src/modules/usage/aiAlert.test.ts`（新建）
- Modify: `server/src/middlewares/aiUsage.ts`
- Modify: `server/src/modules/planning/generationJobs.ts`
- Modify: `server/src/modules/planning/service.ts`
- Modify: `server/src/modules/usage/service.ts`
- Modify: `server/src/modules/admin/routes.ts`
- Modify: `server/public/admin.html`

**Interfaces:**
- Consumes: Task 3 的 `sendMail`；现有 `LlmUsage`、`GenerationJobStore`
- Produces:
  - `createAiAlert(deps, opts)` → `{ checkDailyTokenAlert(), warnIfJobExceeds(), warnIfBusy() }`
  - `aiAlert`（生产实例）
  - `generationJobs.runningCount(): number`
  - `runningGenerationCount(): number`
  - `getTodayTotalTokens(now?): Promise<number>`
  - `GET /api/v1/admin/usage` 响应新增 `todayTokens`、`runningJobs`

- [ ] **Step 1: 写失败测试**

`server/src/modules/usage/aiAlert.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { createAiAlert, cstDayKey } from './aiAlert'

const DAY = 24 * 60 * 60_000

function harness(initialTokens = 0) {
  let tokens = initialTokens
  const sent: Array<{ subject: string; text: string }> = []
  const logs: string[] = []
  let now = Date.UTC(2026, 10, 11, 0, 0, 0) // 2026-11-11 08:00 CST
  const alert = createAiAlert({
    sumTokensSince: async () => tokens,
    sendAlert: async (subject, text) => { sent.push({ subject, text }) },
    clock: () => now,
    log: message => logs.push(message),
  }, { dailyTokens: 100, jobTokens: 50, concurrencyWarn: 4 })
  return {
    sent, logs,
    setTokens: (v: number) => { tokens = v },
    advance: (ms: number) => { now += ms },
    alert,
  }
}

test('cstDayKey 以 Asia/Shanghai 自然日切分', () => {
  assert.equal(cstDayKey(Date.UTC(2026, 10, 10, 16, 30)), '2026-11-11')
})

test('低于阈值不发送告警', async () => {
  const h = harness(99)
  await h.alert.checkDailyTokenAlert()
  assert.equal(h.sent.length, 0)
})

test('越线当日只发一封,跨日再发', async () => {
  const h = harness(101)
  await h.alert.checkDailyTokenAlert()
  assert.equal(h.sent.length, 1)

  h.advance(6 * 60_000)
  await h.alert.checkDailyTokenAlert()
  assert.equal(h.sent.length, 1)

  h.setTokens(0)
  h.advance(DAY)
  await h.alert.checkDailyTokenAlert()
  h.setTokens(101)
  await h.alert.checkDailyTokenAlert()
  assert.equal(h.sent.length, 2)
})

test('5 分钟内重复调用不重复查询', async () => {
  let queries = 0
  let now = Date.now()
  const alert = createAiAlert({
    sumTokensSince: async () => { queries++; return 0 },
    sendAlert: async () => {},
    clock: () => now,
    log: () => {},
  }, { dailyTokens: 100, jobTokens: 50, concurrencyWarn: 4 })
  await alert.checkDailyTokenAlert()
  now += 60_000
  await alert.checkDailyTokenAlert()
  assert.equal(queries, 1)
})

test('单任务与并发超限只写日志', () => {
  const h = harness()
  h.alert.warnIfJobExceeds(50, 'job-1')
  h.alert.warnIfBusy(4)
  assert.equal(h.logs.length, 2)
  assert.match(h.logs[0], /job-1/)
  assert.match(h.logs[1], /4/)
})
```

- [ ] **Step 2: 运行确认失败**

Run:
```bash
cd server
node --import tsx --test src/modules/usage/aiAlert.test.ts
```
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 aiAlert.ts**

```ts
import { env, smtpConfigured } from '../../config/env'
import { prisma } from '../../shared/prisma'
import { sendMail } from '../../shared/mailer'
import { dayStartForOffset } from './service'

export const CST_OFFSET_MINUTES = 480
const CHECK_INTERVAL_MS = 5 * 60_000

export type AiAlertOptions = {
  dailyTokens: number
  jobTokens: number
  concurrencyWarn: number
}

export type AiAlertDeps = {
  sumTokensSince: (since: Date) => Promise<number>
  sendAlert: (subject: string, text: string) => Promise<void>
  clock: () => number
  log: (message: string) => void
}

/** 以 UTC+8 计算自然日键,不依赖服务器本地时区 */
export function cstDayKey(nowMs: number): string {
  return new Date(nowMs + CST_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10)
}

export function createAiAlert(deps: AiAlertDeps, opts: AiAlertOptions) {
  let lastCheckAt = 0
  let lastAlertDay = ''

  return {
    /** 每日 token 总量越线时发送一封管理员邮件;5 分钟节流、当日去重 */
    async checkDailyTokenAlert(): Promise<void> {
      const now = deps.clock()
      if (now - lastCheckAt < CHECK_INTERVAL_MS) return
      lastCheckAt = now
      const day = cstDayKey(now)
      if (lastAlertDay === day) return
      const since = dayStartForOffset(new Date(now), CST_OFFSET_MINUTES)
      try {
        const total = await deps.sumTokensSince(since)
        if (total < opts.dailyTokens) return
        await deps.sendAlert(
          '研钟 AI 用量告警',
          `今日(${day} CST)AI token 用量已达 ${total},超过阈值 ${opts.dailyTokens}。请登录管理后台查看明细。`,
        )
        lastAlertDay = day
        deps.log(`[ai-alert] 已发送日报警 total=${total}`)
      } catch (error) {
        deps.log(`[ai-alert] 检查失败:${(error as Error)?.message ?? error}`)
      }
    },

    warnIfJobExceeds(totalTokens: number, jobId: string): void {
      if (totalTokens < opts.jobTokens) return
      deps.log(`[ai-alert] 生成任务 ${jobId} 消耗 ${totalTokens} tokens,超过单任务阈值 ${opts.jobTokens}`)
    },

    warnIfBusy(running: number): void {
      if (running < opts.concurrencyWarn) return
      deps.log(`[ai-alert] 当前运行中的计划生成任务 ${running} 个,请关注并发`)
    },
  }
}

export const aiAlert = createAiAlert({
  sumTokensSince: async since => {
    const agg = await prisma.llmUsage.aggregate({
      where: { createdAt: { gte: since } },
      _sum: { totalTokens: true },
    })
    return agg._sum.totalTokens ?? 0
  },
  sendAlert: async (subject, text) => {
    if (!smtpConfigured() || !env.alertEmail) return
    await sendMail({ to: env.alertEmail, subject, text })
  },
  clock: () => Date.now(),
  log: message => console.warn(message),
}, {
  dailyTokens: env.aiAlertDailyTokens,
  jobTokens: env.aiAlertJobTokens,
  concurrencyWarn: 4,
})
```

- [ ] **Step 4: env.ts 增加告警配置**

```ts
  // AI 用量告警:只观测不拦截;邮件发往 ALERT_EMAIL(缺省沿用发信人)
  aiAlertDailyTokens: Number(process.env.AI_ALERT_DAILY_TOKENS ?? 8_000_000),
  aiAlertJobTokens: Number(process.env.AI_ALERT_JOB_TOKENS ?? 500_000),
  alertEmail: process.env.ALERT_EMAIL ?? process.env.SMTP_FROM ?? '',
```

- [ ] **Step 5: 生成任务计数与告警接线**

`generationJobs.ts` 的 `GenerationJobStore` 增加：

```ts
  runningCount(): number {
    let count = 0
    for (const job of this.jobs.values()) if (job.status === 'running') count++
    return count
  }
```

`service.ts` 顶部导入：

```ts
import { aiAlert } from '../usage/aiAlert'
```

`startGeneration` 内、`const job = generationJobs.create(...)` 之后加：

```ts
      aiAlert.warnIfBusy(generationJobs.runningCount())
```

`onFinish` 回调改为：

```ts
        onFinish: summary => {
          if (finalPatch) push({ ...finalPatch, usage: summary })
          aiAlert.warnIfJobExceeds(summary.totalTokens, job.id)
          void aiAlert.checkDailyTokenAlert()
        },
```

模块级导出：

```ts
/** 管理端显示当前并发生成数;单实例进程内统计 */
export function runningGenerationCount(): number {
  return generationJobs.runningCount()
}
```

- [ ] **Step 6: 请求结束触发检查**

`server/src/middlewares/aiUsage.ts`：

```ts
import { aiAlert } from '../modules/usage/aiAlert'
```

中间件主体改为：

```ts
    try {
      await runWithAiUsage(userGuid, next, options)
    } finally {
      void aiAlert.checkDailyTokenAlert()
    }
```

- [ ] **Step 7: 用量服务与管理端**

`usage/service.ts` 追加：

```ts
/** 管理端「今日 token」:固定按 Asia/Shanghai 自然日 */
export async function getTodayTotalTokens(now = new Date()): Promise<number> {
  const since = dayStartForOffset(now, 480)
  const agg = await prisma.llmUsage.aggregate({
    where: { createdAt: { gte: since } },
    _sum: { totalTokens: true },
  })
  return agg._sum.totalTokens ?? 0
}
```

`admin/routes.ts` 导入并修改 `/usage`：

```ts
import { getAdminUsage, getTodayTotalTokens } from '../usage/service'
import { runningGenerationCount } from '../planning/service'

router.get('/usage', async ctx => {
  ctx.body = {
    ...await getAdminUsage(clampAdminDays(ctx.query.days)),
    todayTokens: await getTodayTotalTokens(),
    runningJobs: runningGenerationCount(),
    serverTime: Date.now(),
  }
})
```

`public/admin.html` 的 `loadUsage` 卡片数组追加：

```js
    ['今日 tokens', fmtNum(u.todayTokens)],
    ['生成中任务', fmtNum(u.runningJobs)],
```

- [ ] **Step 8: 运行测试**

Run:
```bash
cd server
node --import tsx --test src/modules/usage/aiAlert.test.ts
npm run verify
```
Expected: 5 tests PASS；verify 通过。

- [ ] **Step 9: Commit（需产品负责人确认）**

```bash
git add server/src/config/env.ts server/src/modules/usage server/src/middlewares/aiUsage.ts server/src/modules/planning server/src/modules/admin/routes.ts server/public/admin.html
git commit -m "feat(usage): daily token and concurrency alerts without blocking requests"
```

---

### Task 7: /healthz 数据库深检

**Files:**
- Modify: `server/src/shared/health.ts`
- Modify: `server/src/app.ts`
- Modify: `server/src/shared/health.test.ts`

**Interfaces:**
- Consumes: `prisma`
- Produces: `healthPayload(now?, dbOk?)`；数据库不可用时 `/healthz` 返回 503 `{ ok:false }`

- [ ] **Step 1: 更新测试**

`health.test.ts`：

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { healthPayload } from './health'

test('healthz 暴露邮件能力开关', () => {
  const payload = healthPayload(123)
  assert.equal(payload.ok, true)
  assert.equal(payload.serverTime, 123)
  assert.equal(typeof payload.features.emailReset, 'boolean')
})

test('数据库不可用时 ok=false', () => {
  assert.equal(healthPayload(1, false).ok, false)
})
```

- [ ] **Step 2: 运行确认失败**

Run:
```bash
cd server
node --import tsx --test src/shared/health.test.ts
```
Expected: 第二个用例 FAIL。

- [ ] **Step 3: 实现**

`health.ts`：

```ts
export function healthPayload(now: number = Date.now(), dbOk = true) {
  return {
    ok: dbOk,
    serverTime: now,
    features: { emailReset: smtpConfigured() },
  }
}
```

`app.ts` 顶部导入 `prisma`，健康检查分支改为：

```ts
  // 健康检查:执行一次最小查询,数据库不可用时给编排层 503
  app.use(async ctx => {
    if (ctx.path === '/healthz') {
      let dbOk = true
      try {
        await prisma.$queryRaw`SELECT 1`
      } catch {
        dbOk = false
      }
      ctx.status = dbOk ? 200 : 503
      ctx.body = healthPayload(Date.now(), dbOk)
      return
    }
    throw new ApiError(404, 'NOT_FOUND', '接口不存在')
  })
```

- [ ] **Step 4: 验证**

Run:
```bash
cd server
node --import tsx --test src/shared/health.test.ts
npm run verify
```
Expected: PASS。

- [ ] **Step 5: Commit（需产品负责人确认）**

```bash
git add server/src/shared/health.ts server/src/shared/health.test.ts server/src/app.ts
git commit -m "feat(server): make /healthz verify the database connection"
```

---

### Task 8: 部署配置、Caddy 与 compose 收敛

**Files:**
- Modify: `server/.env.example`
- Modify: `server/docker-compose.yml`
- Modify: `server/deploy/Caddyfile.example`

**Interfaces:**
- Consumes: Task 4/6 新增的环境变量
- Produces: 3000 只绑 `127.0.0.1`；SMTP/邀请码/告警变量注入容器；Caddy 自动 HTTPS + 访问日志轮转；容器日志与内存上限

- [ ] **Step 1: .env.example 增补**

```dotenv
# ---- 邀测邀请码(逗号分隔;生产不配置则注册返回 INVITE_REQUIRED) ----
INVITE_CODES=

# ---- AI 用量告警(只告警不拦截) ----
AI_ALERT_DAILY_TOKENS=8000000
AI_ALERT_JOB_TOKENS=500000
# 告警收件人;留空则沿用 SMTP_FROM
ALERT_EMAIL=

# ---- 备份(主机上的 rclone 与死信告警,不进容器) ----
COS_BUCKET=
HEALTHCHECK_BACKUP_URL=
```

- [ ] **Step 2: docker-compose 注入变量与资源上限**

`api.environment` 增加：

```yaml
      SMTP_HOST: ${SMTP_HOST:-}
      SMTP_PORT: ${SMTP_PORT:-465}
      SMTP_SECURE: ${SMTP_SECURE:-true}
      SMTP_USER: ${SMTP_USER:-}
      SMTP_PASS: ${SMTP_PASS:-}
      SMTP_FROM: ${SMTP_FROM:-研钟 <no-reply@yanzhong.app>}
      INVITE_CODES: ${INVITE_CODES:-}
      AI_ALERT_DAILY_TOKENS: ${AI_ALERT_DAILY_TOKENS:-8000000}
      AI_ALERT_JOB_TOKENS: ${AI_ALERT_JOB_TOKENS:-500000}
      ALERT_EMAIL: ${ALERT_EMAIL:-}
```

`TRUST_PROXY` 改为 `"true"`，端口映射改为：

```yaml
    ports:
      - "127.0.0.1:3000:3000"
```

`api` 与 `mysql` 都增加：

```yaml
    mem_limit: 768m
    memswap_limit: 1g
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
```

主机需预置 2G swap；已有 `releases-data` 卷升级后要在服务器执行一次 `docker run --rm -v yanzhong_releases-data:/data alpine chown -R 1000:1000 /data`（卷名以 `docker volume ls` 为准），否则非 root 的 api 无法写 APK。

- [ ] **Step 3: Caddyfile 更新**

`server/deploy/Caddyfile.example`：

```caddyfile
# 将 api.yanzhong.app 替换为已备案域名。
{
	log default {
		output file /var/log/caddy/access.log {
			roll_size 10MiB
			roll_keep 5
		}
		format console
	}
}

api.yanzhong.app {
	log default

	reverse_proxy 127.0.0.1:3000 {
		# 覆盖客户端伪造链,只信任 Caddy 看到的对端地址
		header_up X-Forwarded-For {remote_host}
		header_up X-Real-IP {remote_host}
		header_up X-Forwarded-Proto {scheme}
	}

	header Strict-Transport-Security "max-age=31536000"
}
```

- [ ] **Step 4: 静态校验**

Run:
```bash
cd server
docker compose config >/dev/null
docker run --rm -v "$(pwd)/deploy/Caddyfile.example:/etc/caddy/Caddyfile:ro" caddy:2 caddy validate --config /etc/caddy/Caddyfile
```
Expected: 两条命令均成功（Caddy validate 对未解析域名不联网）。

- [ ] **Step 5: 部署（需产品负责人批准后执行）**

服务器上：

```bash
sudo install -d -o caddy -g caddy -m 0755 /var/log/caddy
sudo cp deploy/Caddyfile.example /etc/caddy/Caddyfile
sudo sed -i 's/api\.yanzhong\.app/<实际域名>/' /etc/caddy/Caddyfile
sudo systemctl reload caddy
cd /opt/yanzhong/server && docker compose up -d --build
curl -fsS https://<实际域名>/healthz
```

Expected: `{"ok":true,...}`；`ss -lntp | grep 3000` 只显示 `127.0.0.1:3000`。切换前必须已有指向 HTTPS 地址的新 APK（见 Task 13/14），否则旧邀测包会全部断连。

- [ ] **Step 6: Commit（需产品负责人确认）**

```bash
git add server/.env.example server/docker-compose.yml server/deploy/Caddyfile.example
git commit -m "chore(deploy): terminate TLS at Caddy, bind API to loopback, inject SMTP and alert env"
```

---

### Task 9: 备份上传 COS、校验和与恢复演练

**Files:**
- Modify: `server/scripts/backup-mysql.sh`
- Modify: `server/scripts/restore-mysql-drill.sh`
- Create: `server/deploy/yanzhong-backup.service`
- Create: `server/deploy/yanzhong-backup.timer`

**Interfaces:**
- Consumes: 主机 `rclone`（remote 名 `cos`）、`COS_BUCKET`、`HEALTHCHECK_BACKUP_URL`
- Produces: 本地 gz + `.sha256`；COS 日期路径；成功心跳；恢复演练校验关键表

- [ ] **Step 1: 扩展备份脚本**

在 `mv -- "$tmp" "$file"` 之后插入：

```bash
sha256sum -- "$file" > "$file.sha256"
log "Checksum written: $file.sha256"

if [[ "${BACKUP_SKIP_UPLOAD:-0}" != "1" ]]; then
  : "${COS_BUCKET:?COS_BUCKET is required for offsite upload}"
  command -v rclone >/dev/null || { log "rclone is required"; exit 2; }
  day_path="$(date -u '+%Y/%m/%d')"
  remote="cos:${COS_BUCKET}/yanzhong-backup/mysql/${day_path}"
  rclone copyto -- "$file" "${remote}/$(basename "$file")"
  rclone copyto -- "$file.sha256" "${remote}/$(basename "$file").sha256"
  log "Uploaded to ${remote}"
fi

if [[ -n "${HEALTHCHECK_BACKUP_URL:-}" ]]; then
  command -v curl >/dev/null || { log "curl is required for healthcheck ping"; exit 2; }
  curl -fsS -m 10 --retry 2 "$HEALTHCHECK_BACKUP_URL" >/dev/null || log "WARN backup healthcheck ping failed"
fi
```

任何上传失败都会因 `set -e` 以非 0 退出，systemd 单元失败 + Healthchecks 超时构成死信告警。

- [ ] **Step 2: 恢复演练校验校验和与关键表**

`restore-mysql-drill.sh` 在 `gzip -t -- "$dump"` 之后加：

```bash
if [[ -f "$dump.sha256" ]]; then
  (cd "$(dirname "$dump")" && sha256sum -c -- "$(basename "$dump.sha256")")
fi
```

把最后的计数查询替换为：

```bash
docker exec "$container" mysql -uroot -N -e "
SELECT 'users', COUNT(*) FROM yanzhong.users
UNION ALL SELECT 'plans', COUNT(*) FROM yanzhong.plans
UNION ALL SELECT 'plan_items', COUNT(*) FROM yanzhong.plan_items
UNION ALL SELECT 'tasks', COUNT(*) FROM yanzhong.tasks
UNION ALL SELECT 'pomodoro_sessions', COUNT(*) FROM yanzhong.pomodoro_sessions;"
```

- [ ] **Step 3: systemd 单元**

`server/deploy/yanzhong-backup.service`：

```ini
[Unit]
Description=YanZhong MySQL backup to Tencent COS
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
WorkingDirectory=/opt/yanzhong/server
EnvironmentFile=/etc/yanzhong/backup.env
ExecStart=/opt/yanzhong/server/scripts/backup-mysql.sh
```

`server/deploy/yanzhong-backup.timer`：

```ini
[Unit]
Description=Daily YanZhong backup at 04:00 Asia/Shanghai

[Timer]
OnCalendar=*-*-* 04:00:00 Asia/Shanghai
Persistent=true
RandomizedDelaySec=300

[Install]
WantedBy=timers.target
```

- [ ] **Step 4: 语法与本地演练**

Run:
```bash
cd server
bash -n scripts/backup-mysql.sh
bash -n scripts/restore-mysql-drill.sh
BACKUP_SKIP_UPLOAD=1 BACKUP_DIR=/tmp/yanzhong-backup-test ./scripts/backup-mysql.sh
ls -l /tmp/yanzhong-backup-test
sha256sum -c /tmp/yanzhong-backup-test/*.sha256
```
Expected: 脚本语法通过；本地产出 `.sql.gz` 与 `.sha256`，校验通过（需本地 compose 的 mysql 已启动）。

- [ ] **Step 5: 服务器接线（需产品负责人批准）**

```bash
sudo install -m 600 /dev/null /etc/yanzhong/backup.env
sudo tee /etc/yanzhong/backup.env >/dev/null <<'EOF'
COS_BUCKET=<桶名>
HEALTHCHECK_BACKUP_URL=<Healthchecks ping URL>
EOF
sudo cp deploy/yanzhong-backup.service deploy/yanzhong-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now yanzhong-backup.timer
sudo systemctl start yanzhong-backup.service
sudo systemctl status yanzhong-backup.service --no-pager
```

Expected: 服务成功；COS 对应日期路径出现 gz 与 sha256；Healthchecks 收到心跳。

- [ ] **Step 6: Commit（需产品负责人确认）**

```bash
git add server/scripts/backup-mysql.sh server/scripts/restore-mysql-drill.sh server/deploy/yanzhong-backup.service server/deploy/yanzhong-backup.timer
git commit -m "feat(backup): upload encrypted offsite dumps to COS with checksum and dead-man alert"
```

---

## Phase B：App 改造

### Task 10: 首启隐私同意门与启动联动

**Files:**
- Create: `YanZhong/app/src/main/java/com/yanzhong/app/data/prefs/ConsentStore.kt`
- Create: `YanZhong/app/src/main/java/com/yanzhong/app/ui/legal/ConsentGate.kt`
- Create: `YanZhong/app/src/main/java/com/yanzhong/app/ui/legal/ConsentViewModel.kt`
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/MainActivity.kt`
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/YanZhongApp.kt`
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/remote/Api.kt`

**Interfaces:**
- Consumes: `TokenStore`、`ApiClient`、`rememberPolicyOpener`
- Produces:
  - `ConsentStore.CONSENT_VERSION = "2026-11"`
  - `ConsentStore.accepted: Flow<Boolean>`、`accept()`、`needsSync()`、`markSynced()`、`notificationAsked`、`markNotificationAsked()`
  - `ConsentGate()` 全屏组件
  - `YanZhongApp.consentStore`
  - `ConsentReq(version)` + `acceptConsent()` API

- [ ] **Step 1: 新增 ConsentStore**

```kotlin
package com.yanzhong.app.data.prefs

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import java.io.IOException

private val Context.consentDataStore by preferencesDataStore("consent")

/** 首启同意门状态:独立 DataStore,清设置/注销时不误删,也不进云同步 */
class ConsentStore(private val context: Context) {

    companion object {
        /** 必须与 server/src/modules/auth/consent.ts 的 POLICY_VERSION 一致 */
        const val CONSENT_VERSION = "2026-11"
        private val KEY_VERSION = stringPreferencesKey("consent_version")
        private val KEY_ACCEPTED_AT = longPreferencesKey("accepted_at")
        private val KEY_PENDING_SYNC = booleanPreferencesKey("pending_sync")
        private val KEY_NOTIFICATION_ASKED = booleanPreferencesKey("notification_asked")
    }

    private val data = context.consentDataStore.data
        .catch { if (it is IOException) emit(emptyPreferences()) else throw it }

    val accepted: Flow<Boolean> = data.map { it[KEY_VERSION] == CONSENT_VERSION }

    val notificationAsked: Flow<Boolean> = data.map { it[KEY_NOTIFICATION_ASKED] ?: false }

    suspend fun accept() {
        context.consentDataStore.edit {
            it[KEY_VERSION] = CONSENT_VERSION
            it[KEY_ACCEPTED_AT] = System.currentTimeMillis()
            it[KEY_PENDING_SYNC] = true
        }
    }

    suspend fun needsSync(): Boolean = data.first()[KEY_PENDING_SYNC] == true

    suspend fun markSynced() {
        context.consentDataStore.edit { it[KEY_PENDING_SYNC] = false }
    }

    suspend fun markNotificationAsked() {
        context.consentDataStore.edit { it[KEY_NOTIFICATION_ASKED] = true }
    }
}
```

- [ ] **Step 2: Api.kt 增加同意接口**

DTO：

```kotlin
@Serializable
data class ConsentReq(val version: String)
```

接口：

```kotlin
    /** 已登录用户接受新政策后补报服务端 */
    @POST("api/v1/account/consent")
    suspend fun acceptConsent(@Body body: ConsentReq)
```

- [ ] **Step 3: 新增 ConsentViewModel**

```kotlin
package com.yanzhong.app.ui.legal

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.yanzhong.app.YanZhongApp
import com.yanzhong.app.data.prefs.ConsentStore
import com.yanzhong.app.data.remote.ApiClient
import com.yanzhong.app.data.remote.ConsentReq
import kotlinx.coroutines.launch

class ConsentViewModel(app: Application) : AndroidViewModel(app) {
    fun accept(onDone: () -> Unit) {
        viewModelScope.launch {
            val app = getApplication<YanZhongApp>()
            app.consentStore.accept()
            if (app.authState.value == true) {
                runCatching {
                    ApiClient.api().acceptConsent(ConsentReq(ConsentStore.CONSENT_VERSION))
                }.onSuccess { app.consentStore.markSynced() }
            }
            onDone()
        }
    }
}
```

- [ ] **Step 4: 新增 ConsentGate**

```kotlin
package com.yanzhong.app.ui.legal

import android.app.Activity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.yanzhong.app.ui.theme.AppCard
import com.yanzhong.app.ui.theme.AppIcons
import com.yanzhong.app.ui.theme.BrandGradient
import com.yanzhong.app.ui.theme.PrimaryButton

/** 首启同意门:同意前不启动任何业务网络请求、不申请通知权限 */
@Composable
fun ConsentGate() {
    val vm: ConsentViewModel = viewModel()
    val context = LocalContext.current
    val opener = rememberPolicyOpener()
    var checked by rememberSaveable { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }

    Box(
        Modifier
            .fillMaxSize()
            .background(Brush.verticalGradient(BrandGradient))
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .statusBarsPadding()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp, vertical = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Column(Modifier.fillMaxWidth().widthIn(max = 440.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        AppIcons.GraduationCap,
                        contentDescription = null,
                        tint = Color.White,
                        modifier = Modifier.size(40.dp)
                    )
                    Spacer(Modifier.size(12.dp))
                    Text("研钟", style = MaterialTheme.typography.headlineSmall, color = Color.White)
                }
                Spacer(Modifier.height(20.dp))
                AppCard(contentPadding = PaddingValues(20.dp)) {
                    Text("开始之前", style = MaterialTheme.typography.titleLarge)
                    Spacer(Modifier.height(10.dp))
                    Text(
                        "研钟只收集让多设备同步学习记录所必需的数据。请先了解以下处理方式:",
                        style = MaterialTheme.typography.bodyMedium
                    )
                    Spacer(Modifier.height(10.dp))
                    Text(
                        "· 用户名、邮箱、学习记录保存在研钟服务器,密码只存哈希\n" +
                            "· 生成计划时会把备考档案发送给模型服务商 DeepSeek\n" +
                            "· 注册与找回密码的验证码邮件经 SMTP 服务商发送\n" +
                            "· 数据库每日备份加密存放在腾讯云 COS,保留 30 天",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Spacer(Modifier.height(14.dp))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = checked, onCheckedChange = { checked = it })
                        Text(
                            "我已阅读并同意",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(start = 4.dp)
                    ) {
                        PolicyLink("用户协议") { opener(LEGAL_PATH_TERMS) }
                        Text("和", style = MaterialTheme.typography.bodyMedium)
                        PolicyLink("隐私政策") { opener(LEGAL_PATH_PRIVACY) }
                    }
                    Spacer(Modifier.height(16.dp))
                    PrimaryButton(
                        text = "同意并继续",
                        onClick = {
                            if (busy) return@PrimaryButton
                            busy = true
                            vm.accept { busy = false }
                        },
                        enabled = checked && !busy,
                        loading = busy
                    )
                    TextButton(
                        onClick = { (context as? Activity)?.finish() },
                        modifier = Modifier.align(Alignment.CenterHorizontally)
                    ) { Text("不同意，退出应用") }
                }
            }
        }
    }
}
```

- [ ] **Step 5: YanZhongApp 暴露同意状态并联动同步**

增加：

```kotlin
    val consentStore: com.yanzhong.app.data.prefs.ConsentStore by lazy {
        com.yanzhong.app.data.prefs.ConsentStore(this)
    }

    /** 同意门状态:null=读取中,false=未同意,true=当前版本已同意 */
    val consentAccepted: StateFlow<Boolean?> by lazy {
        consentStore.accepted
            .map { it as Boolean? }
            .stateIn(appScope, SharingStarted.Eagerly, null)
    }
```

把原来的 `authState.collect { ... }` 替换为：

```kotlin
        appScope.launch {
            combine(authState, consentAccepted) { logged, consented ->
                logged == true && consented == true
            }.collect { active ->
                if (active) {
                    syncPendingConsent()
                    statusSync.start()
                    dataSyncer.start()
                } else {
                    statusSync.stop()
                    dataSyncer.stop()
                }
            }
        }
```

新增私有方法：

```kotlin
    /** 同意后若当时未登录,登录成功后补报服务端政策版本 */
    private suspend fun syncPendingConsent() {
        if (!consentStore.needsSync()) return
        runCatching {
            com.yanzhong.app.data.remote.ApiClient.api()
                .acceptConsent(com.yanzhong.app.data.remote.ConsentReq(
                    com.yanzhong.app.data.prefs.ConsentStore.CONSENT_VERSION
                ))
        }.onSuccess { consentStore.markSynced() }
    }
```

导入 `combine`。

- [ ] **Step 6: MainActivity 接入同意门**

setContent 内的内容改为：

```kotlin
            YanZhongTheme(themeMode = themeMode) {
                val auth by app.authState.collectAsStateWithLifecycle()
                val consent by app.consentStore.accepted.collectAsStateWithLifecycle(initialValue = false)
                Box(Modifier.fillMaxSize()) {
                    when {
                        auth == null -> AuthChecking()
                        !consent -> ConsentGate()
                        auth == false -> LoginScreen()
                        else -> ProfileGate()
                    }
                    if (consent) UpdateHost()
                    if (consent && auth == true) NotificationPermissionPrompt()
                }
            }
```

删除 `onCreate` 里的 `requestNotificationPermissionIfNeeded()`，新增：

```kotlin
    /** 同意后首次进入主界面时解释用途再申请一次;拒绝后不再主动询问 */
    @androidx.compose.runtime.Composable
    private fun NotificationPermissionPrompt() {
        val app = application as YanZhongApp
        val asked by app.consentStore.notificationAsked.collectAsStateWithLifecycle(initialValue = true)
        var show by remember { mutableStateOf(false) }
        androidx.compose.runtime.LaunchedEffect(asked) {
            if (asked) return@LaunchedEffect
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                app.appScope.launch { app.consentStore.markNotificationAsked() }
                return@LaunchedEffect
            }
            val granted = ContextCompat.checkSelfPermission(
                this@MainActivity, Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (granted) {
                app.appScope.launch { app.consentStore.markNotificationAsked() }
            } else {
                show = true
            }
        }
        if (show) {
            androidx.compose.material3.AlertDialog(
                onDismissRequest = {
                    show = false
                    app.appScope.launch { app.consentStore.markNotificationAsked() }
                },
                title = { androidx.compose.material3.Text("允许专注提醒吗？") },
                text = {
                    androidx.compose.material3.Text(
                        "允许通知后，番茄切换、休息结束和计划提醒才能及时送达；拒绝不影响计时与学习记录。"
                    )
                },
                confirmButton = {
                    androidx.compose.material3.TextButton(onClick = {
                        show = false
                        app.appScope.launch { app.consentStore.markNotificationAsked() }
                        notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                    }) { androidx.compose.material3.Text("允许") }
                },
                dismissButton = {
                    androidx.compose.material3.TextButton(onClick = {
                        show = false
                        app.appScope.launch { app.consentStore.markNotificationAsked() }
                    }) { androidx.compose.material3.Text("暂不") }
                }
            )
        }
    }
```

增加导入：`com.yanzhong.app.ui.legal.ConsentGate`、`kotlinx.coroutines.launch`。

- [ ] **Step 7: 构建验证**

Run（PowerShell）：
```powershell
cd F:\kaoyan-app-prd\YanZhong
.\gradlew.bat :app:assembleDebug -Dorg.gradle.jvmargs=-Xmx1536m
```
Expected: BUILD SUCCESSFUL。

真机/模拟器冒烟：
1. `adb shell pm clear com.yanzhong.app` 后启动，只出现同意门；
2. 抓包/服务端日志确认同意前没有业务请求；
3. 同意后进入登录页，杀掉重开不再弹；
4. 已登录设备升级后同意，管理端用户记录 `acceptedPolicyVersion=2026-11`。

- [ ] **Step 8: Commit（需产品负责人确认）**

```bash
git add YanZhong/app/src/main/java/com/yanzhong/app/data/prefs/ConsentStore.kt YanZhong/app/src/main/java/com/yanzhong/app/ui/legal/ConsentGate.kt YanZhong/app/src/main/java/com/yanzhong/app/ui/legal/ConsentViewModel.kt YanZhong/app/src/main/java/com/yanzhong/app/MainActivity.kt YanZhong/app/src/main/java/com/yanzhong/app/YanZhongApp.kt YanZhong/app/src/main/java/com/yanzhong/app/data/remote/Api.kt
git commit -m "feat(app): gate all business traffic behind first-run consent"
```

---

### Task 11: 注册验证码、邀请码与邮箱验证码找回

**Files:**
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/remote/Api.kt`
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/auth/LoginViewModel.kt`
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/auth/LoginScreen.kt`
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/MainActivity.kt`
- Modify: `YanZhong/app/src/main/AndroidManifest.xml`
- Delete: `YanZhong/app/src/main/java/com/yanzhong/app/ui/auth/PasswordResetBus.kt`
- Delete: `YanZhong/app/src/main/java/com/yanzhong/app/ui/auth/PasswordResetHost.kt`
- Delete: `YanZhong/app/src/main/java/com/yanzhong/app/ui/auth/PasswordResetViewModel.kt`

**Interfaces:**
- Consumes: Task 4 的服务端接口、Task 10 的 ConsentReq
- Produces:
  - `EmailCodeReq(email, purpose, inviteCode?)`、`EmailCodeResp(sent)`
  - `RegisterReq(username, password, email, code, inviteCode, ...)`
  - `ForgotReq(email)`、`ResetReq(email, code, newPassword)`
  - `YanzhongApi.requestEmailCode()`
  - `LoginViewModel.requestRegisterCode()`、`requestResetCode()`、`submitReset()`

- [ ] **Step 1: Api.kt DTO 与接口**

把原 `RegisterReq`、`ForgotReq`、`ResetReq` 替换为：

```kotlin
@Serializable
data class RegisterReq(
    val username: String,
    val password: String,
    val email: String,
    val code: String,
    val inviteCode: String? = null,
    val termsAccepted: Boolean = false,
    val privacyAccepted: Boolean = false
)

@Serializable
data class EmailCodeReq(val email: String, val purpose: String, val inviteCode: String? = null)

@Serializable
data class EmailCodeResp(val sent: Boolean = false)

@Serializable
data class ForgotReq(val email: String)

@Serializable
data class ResetReq(val email: String, val code: String, val newPassword: String)
```

接口区新增：

```kotlin
    /** 注册第一步:请求邮箱验证码 */
    @POST("api/v1/auth/email/code")
    suspend fun requestEmailCode(@Body body: EmailCodeReq): EmailCodeResp
```

- [ ] **Step 2: LoginViewModel 状态扩展**

`LoginUiState` 增加：

```kotlin
    // 注册验证码与邀请码
    val emailCode: String = "",
    val inviteCode: String = "",
    val codeBusy: Boolean = false,
    val codeCountdown: Int = 0,
    // 邮箱验证码找回
    val resetCode: String = "",
    val resetPassword: String = "",
    val resetConfirm: String = "",
    val resetBusy: Boolean = false,
    val resetCountdown: Int = 0,
    val resetSuccess: Boolean = false
```

- [ ] **Step 3: LoginViewModel 发送验证码与倒计时**

```kotlin
    fun requestRegisterCode() {
        val s = _ui.value
        val email = s.email.trim()
        if (!android.util.Patterns.EMAIL_ADDRESS.matcher(email).matches()) {
            _ui.update { it.copy(message = "请先填写正确的邮箱", messageIsError = true) }
            return
        }
        if (s.codeBusy || s.codeCountdown > 0) return
        viewModelScope.launch {
            _ui.update { it.copy(codeBusy = true, message = "") }
            runCatching {
                ApiClient.api().requestEmailCode(
                    EmailCodeReq(
                        email = email,
                        purpose = "register",
                        inviteCode = s.inviteCode.trim().takeIf { it.isNotEmpty() }
                    )
                )
            }.fold({
                _ui.update {
                    it.copy(codeBusy = false, message = "验证码已发送，请查收邮箱（含垃圾箱）", messageIsError = false)
                }
                startCountdown(register = true)
            }, { e ->
                _ui.update { it.copy(codeBusy = false, message = "发送失败:${e.apiErrorMessage()}", messageIsError = true) }
            })
        }
    }

    private fun startCountdown(register: Boolean) {
        viewModelScope.launch {
            for (remaining in 60 downTo 1) {
                _ui.update {
                    if (register) it.copy(codeCountdown = remaining)
                    else it.copy(resetCountdown = remaining)
                }
                kotlinx.coroutines.delay(1_000)
            }
            _ui.update {
                if (register) it.copy(codeCountdown = 0) else it.copy(resetCountdown = 0)
            }
        }
    }
```

- [ ] **Step 4: LoginViewModel 注册校验**

`submit()` 的注册分支校验替换为：

```kotlin
            if (s.email.isBlank() || !android.util.Patterns.EMAIL_ADDRESS.matcher(s.email.trim()).matches()) {
                _ui.update { it.copy(message = "请输入正确的邮箱", messageIsError = true) }
                return
            }
            if (!s.emailCode.trim().matches(Regex("^\\d{6}$"))) {
                _ui.update { it.copy(message = "请输入 6 位邮箱验证码", messageIsError = true) }
                return
            }
            if (s.inviteCode.isBlank()) {
                _ui.update { it.copy(message = "请输入邀请码", messageIsError = true) }
                return
            }
```

`RegisterReq` 调用改为：

```kotlin
                        RegisterReq(
                            username = username,
                            password = s.password,
                            email = s.email.trim(),
                            code = s.emailCode.trim(),
                            inviteCode = s.inviteCode.trim(),
                            termsAccepted = true,
                            privacyAccepted = true
                        )
```

注册成功后清空验证码：

```kotlin
                            registerMode = false,
                            password = "",
                            confirm = "",
                            emailCode = "",
                            inviteCode = "",
                            message = "注册成功，请登录",
```

- [ ] **Step 5: LoginViewModel 找回密码改造**

删除 `submitForgot()`，新增：

```kotlin
    /** 找回第一步:请求重置验证码;统一文案不暴露邮箱是否注册 */
    fun requestResetCode() {
        val email = _ui.value.forgotAccount.trim()
        if (!android.util.Patterns.EMAIL_ADDRESS.matcher(email).matches()) {
            _ui.update { it.copy(forgotMessage = "请输入注册邮箱") }
            return
        }
        if (_ui.value.forgotBusy || _ui.value.resetCountdown > 0) return
        viewModelScope.launch {
            _ui.update { it.copy(forgotBusy = true, forgotMessage = "") }
            runCatching { ApiClient.api().forgotPassword(ForgotReq(email)) }.fold({
                _ui.update {
                    it.copy(
                        forgotBusy = false,
                        forgotMessage = "如果该邮箱已注册，验证码已发送，10 分钟内有效。"
                    )
                }
                startCountdown(register = false)
            }, { e ->
                _ui.update { it.copy(forgotBusy = false, forgotMessage = "发送失败:${e.apiErrorMessage()}") }
            })
        }
    }

    /** 找回第二步:邮箱 + 验证码 + 新密码,成功后所有会话失效 */
    fun submitReset() {
        val s = _ui.value
        if (s.resetBusy) return
        val email = s.forgotAccount.trim()
        if (!android.util.Patterns.EMAIL_ADDRESS.matcher(email).matches()) {
            _ui.update { it.copy(forgotMessage = "请输入注册邮箱") }
            return
        }
        if (!s.resetCode.trim().matches(Regex("^\\d{6}$"))) {
            _ui.update { it.copy(forgotMessage = "请输入 6 位验证码") }
            return
        }
        if (s.resetPassword.length < 8) {
            _ui.update { it.copy(forgotMessage = "新密码至少 8 位") }
            return
        }
        if (s.resetPassword != s.resetConfirm) {
            _ui.update { it.copy(forgotMessage = "两次输入的密码不一致") }
            return
        }
        viewModelScope.launch {
            _ui.update { it.copy(resetBusy = true, forgotMessage = "") }
            runCatching {
                ApiClient.api().resetPassword(ResetReq(email, s.resetCode.trim(), s.resetPassword))
            }.fold({
                runCatching { TokenStore.clearAll() }
                _ui.update {
                    it.copy(
                        resetBusy = false,
                        resetSuccess = true,
                        forgotMessage = "密码已重置，请用新密码登录",
                        password = ""
                    )
                }
            }, { e ->
                _ui.update { it.copy(resetBusy = false, forgotMessage = "重置失败:${e.apiErrorMessage()}") }
            })
        }
    }
```

`openForgot()` 增加重置字段清零：

```kotlin
                forgotMessage = "",
                resetCode = "",
                resetPassword = "",
                resetConfirm = "",
                resetBusy = false,
                resetSuccess = false
```

- [ ] **Step 6: LoginScreen 注册表单**

把注册模式下的邮箱输入替换为邮箱（必填）+ 验证码行 + 邀请码：

```kotlin
                        Spacer(Modifier.height(12.dp))
                        AuthTextField(
                            value = state.email,
                            onValueChange = { value -> vm.update { it.copy(email = value) } },
                            label = "邮箱",
                            placeholder = "用于接收验证码与找回密码",
                            icon = AppIcons.TabMine,
                            keyboardType = KeyboardType.Email,
                            imeAction = ImeAction.Next
                        )
                        Spacer(Modifier.height(12.dp))
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.weight(1f)) {
                                AuthTextField(
                                    value = state.emailCode,
                                    onValueChange = { value -> vm.update { it.copy(emailCode = value) } },
                                    label = "邮箱验证码",
                                    placeholder = "6 位数字",
                                    icon = AppIcons.ShieldCheck,
                                    keyboardType = KeyboardType.Number,
                                    imeAction = ImeAction.Next
                                )
                            }
                            Spacer(Modifier.width(8.dp))
                            TextButton(
                                onClick = vm::requestRegisterCode,
                                enabled = !state.codeBusy && state.codeCountdown == 0
                            ) {
                                Text(
                                    when {
                                        state.codeBusy -> "发送中…"
                                        state.codeCountdown > 0 -> "${state.codeCountdown}s"
                                        else -> "获取验证码"
                                    }
                                )
                            }
                        }
                        Spacer(Modifier.height(12.dp))
                        AuthTextField(
                            value = state.inviteCode,
                            onValueChange = { value -> vm.update { it.copy(inviteCode = value) } },
                            label = "邀请码",
                            placeholder = "向管理员获取",
                            icon = AppIcons.Key,
                            imeAction = ImeAction.Done,
                            onDone = vm::submit
                        )
```

增加导入 `androidx.compose.foundation.layout.width`、`androidx.compose.foundation.layout.Box`（Box 已存在）。

- [ ] **Step 7: LoginScreen 找回密码弹窗**

把原 `if (state.forgotMode) { ... }` 整个弹窗替换为：

```kotlin
        if (state.forgotMode) {
            AlertDialog(
                onDismissRequest = { if (!state.forgotBusy && !state.resetBusy) vm.closeForgot() },
                title = { Text(if (state.resetSuccess) "密码已重置" else "找回密码") },
                text = {
                    if (state.resetSuccess) {
                        Text("请用新密码重新登录。")
                    } else {
                        Column {
                            Text(
                                "验证码会发到注册邮箱，10 分钟内有效。",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.onSurfaceVariant
                            )
                            Spacer(Modifier.height(10.dp))
                            OutlinedTextField(
                                value = state.forgotAccount,
                                onValueChange = vm::updateForgotAccount,
                                label = { Text("注册邮箱") },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                                modifier = Modifier.fillMaxWidth()
                            )
                            Spacer(Modifier.height(10.dp))
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                OutlinedTextField(
                                    value = state.resetCode,
                                    onValueChange = { value -> vm.update { it.copy(resetCode = value) } },
                                    label = { Text("验证码") },
                                    singleLine = true,
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                    modifier = Modifier.weight(1f)
                                )
                                Spacer(Modifier.width(8.dp))
                                TextButton(
                                    onClick = vm::requestResetCode,
                                    enabled = !state.forgotBusy && state.resetCountdown == 0
                                ) {
                                    Text(
                                        when {
                                            state.forgotBusy -> "发送中…"
                                            state.resetCountdown > 0 -> "${state.resetCountdown}s"
                                            else -> "获取验证码"
                                        }
                                    )
                                }
                            }
                            Spacer(Modifier.height(10.dp))
                            OutlinedTextField(
                                value = state.resetPassword,
                                onValueChange = { value -> vm.update { it.copy(resetPassword = value) } },
                                label = { Text("新密码（至少 8 位）") },
                                singleLine = true,
                                visualTransformation = PasswordVisualTransformation(),
                                modifier = Modifier.fillMaxWidth()
                            )
                            Spacer(Modifier.height(10.dp))
                            OutlinedTextField(
                                value = state.resetConfirm,
                                onValueChange = { value -> vm.update { it.copy(resetConfirm = value) } },
                                label = { Text("再输一次新密码") },
                                singleLine = true,
                                visualTransformation = PasswordVisualTransformation(),
                                modifier = Modifier.fillMaxWidth()
                            )
                            if (state.forgotMessage.isNotBlank()) {
                                Spacer(Modifier.height(10.dp))
                                Text(state.forgotMessage, style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                },
                confirmButton = {
                    TextButton(
                        onClick = { if (state.resetSuccess) vm.closeForgot() else vm.submitReset() },
                        enabled = !state.resetBusy
                    ) {
                        Text(
                            when {
                                state.resetSuccess -> "知道了"
                                state.resetBusy -> "提交中…"
                                else -> "重置密码"
                            }
                        )
                    }
                },
                dismissButton = if (!state.resetSuccess) {
                    {
                        TextButton(
                            onClick = { vm.closeForgot() },
                            enabled = !state.forgotBusy && !state.resetBusy
                        ) { Text("取消") }
                    }
                } else null
            )
        }
```

弹窗顶部提示文案也改为“填写注册邮箱获取验证码”。

- [ ] **Step 8: 移除深链重置**

- 删除 `PasswordResetBus.kt`、`PasswordResetHost.kt`、`PasswordResetViewModel.kt`。
- `MainActivity.kt` 删除 `PasswordResetBus`/`PasswordResetHost` 导入、`onNewIntent`、`handleDeepLink`、`onCreate` 中的 `handleDeepLink(intent)`、内容树中的 `PasswordResetHost()`。
- `AndroidManifest.xml` 删除 `yanzhong://password-reset` 的 `<intent-filter>`。

Run:
```bash
cd /f/kaoyan-app-prd
grep -rn "PasswordReset\|password-reset" YanZhong/app/src/main || true
```
Expected: 无输出。

- [ ] **Step 9: 构建验证**

Run（PowerShell）：
```powershell
cd F:\kaoyan-app-prd\YanZhong
.\gradlew.bat :app:assembleDebug -Dorg.gradle.jvmargs=-Xmx1536m
```
Expected: BUILD SUCCESSFUL。

真机冒烟：注册→收码→注册成功；错误验证码被拒；找回→收码→重置→旧设备被踢回登录页。

- [ ] **Step 10: Commit（需产品负责人确认）**

```bash
git add YanZhong/app/src/main/java/com/yanzhong/app/data/remote/Api.kt YanZhong/app/src/main/java/com/yanzhong/app/ui/auth YanZhong/app/src/main/java/com/yanzhong/app/MainActivity.kt YanZhong/app/src/main/AndroidManifest.xml
git commit -m "feat(app): register with email code + invite code, reset password by email code"
```

---

### Task 12: 注销清空本机数据并重启

**Files:**
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/db/YanZhongDatabase.kt`
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/prefs/SettingsStore.kt`
- Create: `YanZhong/app/src/main/java/com/yanzhong/app/data/local/LocalDataWiper.kt`
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/ui/mine/MineViewModel.kt`

**Interfaces:**
- Consumes: `TokenStore`、`SettingsRepository`、`YanZhongDatabase`
- Produces:
  - `YanZhongDatabase.closeAndDelete(context)`
  - `SettingsRepository.clearAllLocal()`
  - `LocalDataWiper.wipe(context)`、`LocalDataWiper.restart(context)`

- [ ] **Step 1: Room 关闭并删除数据库**

`YanZhongDatabase.kt` 的 companion 增加：

```kotlin
        /** 注销账号:关闭单例并删除数据库文件;调用后必须重启进程,避免仓库继续持有已关闭实例 */
        fun closeAndDelete(context: Context) {
            synchronized(this) {
                instance?.close()
                instance = null
            }
            context.applicationContext.deleteDatabase("yanzhong.db")
        }
```

- [ ] **Step 2: 设置与计时状态清空**

`SettingsRepository` 增加：

```kotlin
    /** 注销账号:清除全部本机设置与未完成计时状态 */
    suspend fun clearAllLocal() {
        context.settingsStore.edit { it.clear() }
        context.timerStore.edit { it.clear() }
    }
```

- [ ] **Step 3: 新增 LocalDataWiper**

```kotlin
package com.yanzhong.app.data.local

import android.content.Context
import android.content.Intent
import com.yanzhong.app.MainActivity
import com.yanzhong.app.data.db.YanZhongDatabase
import com.yanzhong.app.data.prefs.SettingsRepository
import com.yanzhong.app.data.remote.TokenStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.system.exitProcess

/** 注销账号后的本机清理:凭证、设置、缓存、Room 数据库;完成后重启回登录页 */
object LocalDataWiper {

    suspend fun wipe(context: Context) = withContext(Dispatchers.IO) {
        TokenStore.clearAll()
        SettingsRepository(context).clearAllLocal()
        File(context.filesDir, "updates").deleteRecursively()
        File(context.cacheDir, "avatars").deleteRecursively()
        YanZhongDatabase.closeAndDelete(context)
    }

    fun restart(context: Context): Nothing {
        val intent = Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        context.startActivity(intent)
        exitProcess(0)
    }
}
```

- [ ] **Step 4: MineViewModel 注销流程**

`deleteAccount` 成功分支改为：

```kotlin
                onSuccess = {
                    val app = getApplication<com.yanzhong.app.YanZhongApp>()
                    val wiped = runCatching {
                        com.yanzhong.app.data.local.LocalDataWiper.wipe(app)
                    }
                    if (wiped.isSuccess) {
                        // 数据库单例已关闭,必须重启进程;用户会直接回到登录页
                        com.yanzhong.app.data.local.LocalDataWiper.restart(app)
                    } else {
                        TokenStore.clearAll()
                        onDone(true, "账号已注销，但本机数据清理失败，请卸载重装研钟")
                    }
                },
```

- [ ] **Step 5: 构建验证**

Run（PowerShell）：
```powershell
cd F:\kaoyan-app-prd\YanZhong
.\gradlew.bat :app:assembleDebug -Dorg.gradle.jvmargs=-Xmx1536m
```
Expected: BUILD SUCCESSFUL。

模拟器冒烟：
1. 测试账号登录产生任务/番茄记录；
2. 注销；
3. `adb shell run-as com.yanzhong.app ls databases` 不再有 `yanzhong.db`；
4. App 自动回到登录页；同用户名可重新注册。

- [ ] **Step 6: Commit（需产品负责人确认）**

```bash
git add YanZhong/app/src/main/java/com/yanzhong/app/data/db/YanZhongDatabase.kt YanZhong/app/src/main/java/com/yanzhong/app/data/prefs/SettingsStore.kt YanZhong/app/src/main/java/com/yanzhong/app/data/local/LocalDataWiper.kt YanZhong/app/src/main/java/com/yanzhong/app/ui/mine/MineViewModel.kt
git commit -m "feat(app): wipe local database and settings after account deletion"
```

---

### Task 13: HTTPS 地址、明文收口与系统备份排除

**Files:**
- Modify: `YanZhong/app/build.gradle.kts`
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/remote/Api.kt`
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/remote/TokenStore.kt`
- Modify: `YanZhong/app/src/main/res/xml/network_security_config.xml`
- Create: `YanZhong/app/src/debug/res/xml/network_security_config.xml`
- Create: `YanZhong/app/src/main/res/xml/data_extraction_rules.xml`
- Modify: `YanZhong/app/src/main/AndroidManifest.xml`

**Interfaces:**
- Consumes: 部署域名 `YANZHONG_API_BASE`
- Produces: `BuildConfig.API_BASE_URL`；`TokenStore.SERVER_CONFIG_VERSION = 2`；Release 无明文例外；`allowBackup=false`

- [ ] **Step 1: Gradle 注入 API 地址**

`app/build.gradle.kts` 的 `defaultConfig` 内增加：

```kotlin
        // 部署域名从这里注入:./gradlew -PYANZHONG_API_BASE=https://实际域名
        val apiBase = (project.findProperty("YANZHONG_API_BASE") as String?)
            ?: "https://api.yanzhong.app"
        buildConfigField("String", "API_BASE_URL", "\"$apiBase\"")
```

- [ ] **Step 2: Api.kt 默认地址改为 BuildConfig**

替换：

```kotlin
val DEFAULT_SERVER_URL: String = com.yanzhong.app.BuildConfig.API_BASE_URL
```

同时更新上方注释：地址由 `YANZHONG_API_BASE` 注入，明文仅在 debug 构建可用。

- [ ] **Step 3: 旧地址失效**

`TokenStore.kt`：

```kotlin
    private const val SERVER_CONFIG_VERSION = 2
```

- [ ] **Step 4: 网络安全配置**

`res/xml/network_security_config.xml` 整个文件替换为：

```xml
<?xml version="1.0" encoding="utf-8"?>
<!-- Release 不放开任何明文地址;调试构建用 src/debug/res/xml/network_security_config.xml 覆盖 -->
<network-security-config />
```

新建 `src/debug/res/xml/network_security_config.xml`：

```xml
<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="false">10.0.2.2</domain>
        <domain includeSubdomains="false">localhost</domain>
    </domain-config>
</network-security-config>
```

- [ ] **Step 5: 系统备份排除**

新建 `res/xml/data_extraction_rules.xml`：

```xml
<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
    <cloud-backup>
        <exclude domain="root" path="." />
        <exclude domain="file" path="." />
        <exclude domain="database" path="." />
        <exclude domain="sharedpref" path="." />
        <exclude domain="external" path="." />
    </cloud-backup>
    <device-transfer>
        <exclude domain="root" path="." />
        <exclude domain="file" path="." />
        <exclude domain="database" path="." />
        <exclude domain="sharedpref" path="." />
        <exclude domain="external" path="." />
    </device-transfer>
</data-extraction-rules>
```

Manifest 的 `<application>` 改为：

```xml
    <application
        android:name=".YanZhongApp"
        android:allowBackup="false"
        android:fullBackupContent="false"
        android:dataExtractionRules="@xml/data_extraction_rules"
        android:icon="@mipmap/ic_launcher"
        android:networkSecurityConfig="@xml/network_security_config"
        android:roundIcon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:supportsRtl="true"
        android:theme="@style/Theme.YanZhong">
```

- [ ] **Step 6: 构建与静态检查**

Run（PowerShell）：
```powershell
cd F:\kaoyan-app-prd\YanZhong
.\gradlew.bat :app:assembleRelease -Dorg.gradle.jvmargs=-Xmx1536m
```
Expected: BUILD SUCCESSFUL。

检查合并后的 manifest：
```powershell
& "$env:LOCALAPPDATA\Android\Sdk\build-tools\34.0.0\aapt2.exe" dump xmltree app\build\outputs\apk\release\app-release.apk --file AndroidManifest.xml | Select-String "allowBackup|usesCleartextTraffic"
```
Expected: `allowBackup=false`；无 `usesCleartextTraffic=true`。

- [ ] **Step 7: Commit（需产品负责人确认）**

```bash
git add YanZhong/app/build.gradle.kts YanZhong/app/src/main/java/com/yanzhong/app/data/remote/Api.kt YanZhong/app/src/main/java/com/yanzhong/app/data/remote/TokenStore.kt YanZhong/app/src/main/res/xml/network_security_config.xml YanZhong/app/src/debug/res/xml/network_security_config.xml YanZhong/app/src/main/res/xml/data_extraction_rules.xml YanZhong/app/src/main/AndroidManifest.xml
git commit -m "feat(app): default to HTTPS API, drop release cleartext and system backups"
```

---

### Task 14: OTA 完整性加固与邀测版本号

**Files:**
- Modify: `YanZhong/app/src/main/java/com/yanzhong/app/data/remote/AppUpdater.kt`
- Modify: `YanZhong/app/build.gradle.kts`

**Interfaces:**
- Consumes: `PackageManager`、`BuildConfig.DEBUG`
- Produces: SHA-256 必填、签名一致校验、HTTPS-only（release）、旧包清理；`versionCode 11 / 1.0.0-beta1`

- [ ] **Step 1: AppUpdater 增加签名校验**

`AppUpdater.kt` 导入：

```kotlin
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import okio.ByteString
```

新增私有函数：

```kotlin
    private fun signatureSet(info: PackageInfo): Set<ByteString> =
        info.signingInfo?.apkContentsSigners
            ?.map { ByteString.of(*it.toByteArray()) }
            ?.toSet()
            .orEmpty()

    /** 只允许与当前已安装应用同签名的 APK,防替换升级包 */
    private fun verifySignature(context: Context, apk: File): Boolean {
        val pm = context.packageManager
        val archive = pm.getPackageArchiveInfo(apk.absolutePath, PackageManager.GET_SIGNING_CERTIFICATES)
            ?: return false
        val installed = pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
        val expected = signatureSet(installed)
        return expected.isNotEmpty() && signatureSet(archive) == expected
    }
```

- [ ] **Step 2: 下载流程加固**

`downloadAndInstall` 中修改：

```kotlin
            val dir = File(context.filesDir, "updates").apply { mkdirs() }
            // 清掉历史包,避免残留文件占空间或被误装
            dir.listFiles()?.forEach { it.deleteRecursively() }
            val file = File(dir, "yanzhong-v${version.versionCode}.apk")
            val url = "$server${version.downloadUrl}"
            if (!com.yanzhong.app.BuildConfig.DEBUG) {
                check(url.startsWith("https://")) { "更新地址必须使用 HTTPS" }
            }
            check(version.sha256.isNotBlank()) { "安装包缺少校验值，已拒绝安装" }
            val req = Request.Builder().url(url).get().build()
```

下载完成后的校验改为：

```kotlin
                check(read > 0) { "下载内容为空" }
                val actual = digest.digest().joinToString("") { "%02x".format(it) }
                check(actual == version.sha256) { "安装包校验失败，请重试" }
                check(verifySignature(context, file)) { "安装包签名不一致，已拒绝安装" }
```

删除原 `if (version.sha256.isNotBlank())` 包裹。

- [ ] **Step 3: 版本号**

`app/build.gradle.kts`：

```kotlin
        versionCode = 11
        versionName = "1.0.0-beta1"
```

- [ ] **Step 4: 构建验证**

Run（PowerShell）：
```powershell
cd F:\kaoyan-app-prd\YanZhong
.\gradlew.bat :app:assembleRelease -Dorg.gradle.jvmargs=-Xmx1536m
```
Expected: BUILD SUCCESSFUL；产物 `app-release.apk`。

手工验证（先在测试环境把 `/api/v1/app/latest` 返回的 sha256 改成错误值或上传一个不同签名的测试包）：下载后应提示“校验失败/签名不一致”，不调起安装器。

- [ ] **Step 5: Commit（需产品负责人确认）**

```bash
git add YanZhong/app/src/main/java/com/yanzhong/app/data/remote/AppUpdater.kt YanZhong/app/build.gradle.kts
git commit -m "feat(app): enforce OTA checksum and signature, bump to beta1"
```

---

## Phase C：政策文本、管理端与验收

### Task 15: 隐私政策与用户协议更新

**Files:**
- Modify: `server/public/privacy.html`
- Modify: `server/public/terms.html`

**Interfaces:**
- Consumes: Task 4 的 `POLICY_VERSION=2026-11`、`POLICY_EFFECTIVE_DATE=2026-11-25`
- Produces: 与实际数据流一致的第三方处理披露

- [ ] **Step 1: 更新版本元信息**

`privacy.html`：

```html
  <p class="meta">版本 2026-11 &nbsp;·&nbsp; 生效日期 2026-11-25</p>
```

`terms.html` 同样把版本与生效日期改为 `2026-11` / `2026-11-25`（文件开头的 `<p class="meta">`）。

- [ ] **Step 2: 修正账号字段描述**

`privacy.html` 第一节表格中：

```html
        <td>用户名、密码的加盐哈希、邮箱</td>
        <td>登录、接收验证码与找回密码。密码只保存哈希，我们无法还原出你的明文密码。</td>
```

- [ ] **Step 3: 替换不再成立的第三方表述**

把 `privacy.html` 中：

```html
    除为完成登录、同步所必需的服务器处理外，不会把数据传给我们之外的任何一方。
    备份文件同样保存在我们自己的服务器上，不投递到第三方网盘或对象存储。
```

替换为：

```html
    除下列为完成功能所必需的服务商外，我们不会把数据提供给其他第三方。所有服务商均按最小必要原则接收数据。
```

- [ ] **Step 4: 新增第三方处理章节**

在“数据如何共享”相关章节后插入：

```html
  <h2>四、第三方处理</h2>
  <table>
    <thead>
      <tr><th>第三方</th><th>接收的数据</th><th>用途与边界</th></tr>
    </thead>
    <tbody>
      <tr>
        <td>DeepSeek（模型服务商）</td>
        <td>生成计划/面谈/课表识别时的备考档案、薄弱科目与课表图片</td>
        <td>仅用于生成本次结果，不用于模型训练；数据出境与保留以服务商条款为准。</td>
      </tr>
      <tr>
        <td>SMTP 邮件服务商（邀测期 QQ 邮箱）</td>
        <td>邮箱地址、验证码邮件内容</td>
        <td>仅用于发送注册与找回密码验证码，邮件正文不含学习数据。</td>
      </tr>
      <tr>
        <td>腾讯云 COS</td>
        <td>加密后的数据库备份文件</td>
        <td>私有桶、服务端加密、保留 30 天，仅用于灾难恢复。</td>
      </tr>
    </tbody>
  </table>
  <p>AI 生成内容仅供参考，请结合自身情况判断；我们不会将你的数据用于广告画像。</p>
```

- [ ] **Step 5: 保留期限与删除范围**

把“五、保留期限”正文替换为：

```html
    账号存在期间，数据随账号保留。注销后服务端会删除账号、备考档案、计划、学习记录、设备与登录凭证，
    本机数据库与设置同时清除；服务器异地备份中的历史副本按 30 天生命周期自然过期，不再用于任何业务。
```

- [ ] **Step 6: 本地渲染检查**

Run:
```bash
cd server
npx tsx -e "import fs from 'fs'; for (const f of ['public/privacy.html','public/terms.html']) { const s=fs.readFileSync(f,'utf8'); if(!s.includes('2026-11')) throw new Error(f+' missing version'); } console.log('policy ok')"
```
Expected: `policy ok`。

- [ ] **Step 7: Commit（需产品负责人确认）**

```bash
git add server/public/privacy.html server/public/terms.html
git commit -m "docs(legal): disclose DeepSeek, SMTP and COS processing in policy 2026-11"
```

---

### Task 16: 全量验收与上线闸门

**Files:**
- 无代码改动；执行验收清单。

**Interfaces:**
- Consumes: Phase A/B 全部任务
- Produces: 可邀测的 release APK 与验收记录

- [ ] **Step 1: 服务端全量验证**

Run:
```bash
cd server
npm run verify
npm audit --omit=dev --registry=https://registry.npmjs.org
```
Expected: 0 test failures；0 vulnerabilities。

- [ ] **Step 2: 单元测试覆盖清单**

Run:
```bash
cd server
node --import tsx --test src/middlewares/ratelimit.test.ts \
  src/modules/auth/emailCode.test.ts src/modules/auth/invite.test.ts \
  src/modules/auth/consent.test.ts src/modules/usage/aiAlert.test.ts \
  src/shared/mailer.test.ts src/shared/jwt.test.ts src/shared/health.test.ts
```
Expected: 全部 PASS。

- [ ] **Step 3: App Release 构建**

Run（PowerShell）：
```powershell
cd F:\kaoyan-app-prd\YanZhong
.\gradlew.bat :app:assembleRelease -Dorg.gradle.jvmargs=-Xmx1536m
```
Expected: BUILD SUCCESSFUL，lintVital 通过。

- [ ] **Step 4: HTTPS 与入口验收**

Run:
```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://<实际域名>/healthz
curl -sS -I http://<实际域名>/healthz | head -1
nc -vz 81.71.14.219 3000
curl -sS -H 'X-Forwarded-For: 1.2.3.4' https://<实际域名>/healthz
```
Expected: 200；HTTP 返回 308/301；3000 端口连接失败；伪造 XFF 不影响服务端观察到的真实 IP（限流验收用错误密码连试 6 次，第 6 次 429）。

- [ ] **Step 5: 账号链路验收**

按顺序执行并记录：
1. 新邮箱请求验证码→注册（带邀请码）→登录；
2. 错误邀请码、错误验证码、重复邮箱分别被拒；
3. 忘记密码→收码→重置→旧设备被踢回登录页；
4. 注销→服务端用户表无记录→本机 `yanzhong.db` 不存在→同用户名可重新注册；
5. 在服务端日志中 `grep -Ei '验证码|password-reset|resetToken|@'`，不得出现验证码或完整邮箱。

- [ ] **Step 6: AI 告警与备份验收**

1. 测试环境设置 `AI_ALERT_DAILY_TOKENS=1000`，发起一次生成，确认管理员收到且仅收到一封邮件；
2. 同时发起 4 个账号的生成任务，确认日志出现并发告警且请求不中断；
3. 触发一次备份，确认本地 gz + sha256 与 COS 路径存在；
4. 用 `restore-mysql-drill.sh` 恢复并核对 `users/plans/plan_items/tasks/pomodoro_sessions` 行数；
5. 断开 COS 凭证模拟上传失败，确认 systemd 失败与 Healthchecks 告警可达。

- [ ] **Step 7: APK 分发与旧端口关闭**

1. 将 `app-release.apk`（versionCode 11）人工发给测试者覆盖安装；
2. 确认 HTTPS 登录、同步、WS、OTA 检查、计划生成全部正常；
3. 安全组关闭 3000，外部 `nc` 失败；
4. 观察 48 小时，保留“临时重开 3000”的回滚开关。

- [ ] **Step 8: 验收记录**

在 `docs/superpowers/plans/2026-11-11-launch-p0-implementation.md` 末尾追加：

```markdown
## 验收记录

- 日期：
- 服务端 verify：
- npm audit：
- APK versionCode / sha256：
- HTTPS 检查：
- 账号链路：
- AI 告警：
- 备份恢复：
- 遗留问题：
```

Commit（需产品负责人确认）：

```bash
git add docs/superpowers/plans/2026-11-11-launch-p0-implementation.md
git commit -m "docs(launch): record P0 acceptance results"
```

---

## 计划自审（已执行）

- **Spec 覆盖**：HTTPS/入口（Task 8）、限流（2）、同意门（10）、政策（15）、邮箱注册/邀请/找回（3/4/11）、注销（12）、AI 告警（6）、备份告警（9）、依赖运行时（1）、OTA（14）、App 网络配置（13）、验收（16）。无遗漏章节。
- **占位符扫描**：除部署期域名 `<实际域名>` 与凭证占位（`<桶名>`、`<Healthchecks ping URL>`）外，没有 TBD/TODO；这些是部署时必须由负责人提供的真实值。
- **类型一致性**：`EmailCodePurpose`、`createEmailCodeStore`、`aiAlert`、`ConsentStore.CONSENT_VERSION`、`EmailCodeReq`、`ConsentReq` 在前后任务中命名一致。
