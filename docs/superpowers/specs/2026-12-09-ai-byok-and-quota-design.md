# AI 自带 Key(BYOK)与额度体系 设计文档

日期：2026-12-09
状态：已与产品负责人逐节确认，待写实施计划
承接：[2026-11-10 AI Token 用量计量与展示](./2026-11-10-ai-token-usage-design.md)（该文把额度、拦截、收费列为非目标，本期补上）

## 1. 背景与目标

日拱的全部 AI 能力（备考面谈、行程调整、计划生成、阶段细化、文档生成、课表 OCR）都走服务端同一个
OpenAI 兼容客户端 `server/src/shared/llm/client.ts`，密钥来自全局 `env.llm`，即站长一个人的大模型账户。
用户量上来后这部分成本由站长独自承担，已经难以承受。

本期目标：

1. 用户可以在 App 里填自己的大模型 API Key，AI 调用改走他自己的账户，不再消耗站长的额度；
2. 未填 Key 的用户继续用站长的模型，但受**额度**约束：首次登录发新手礼包，之后每日签到领取，用完即止；
3. 额度在用户端可见（余额、签到、折算提示），在管理端可查（站长花费与用户自付分开统计），并支持手动增减；
4. 全流程不影响现有 AI 功能的可用性，任何计量/记账故障都不改变业务结果。

## 2. 非目标（本期明确不做）

- 不做支付、充值、订阅、兑换码；收费留待后续，但数据结构（额度流水、`admin/quota` 接口）为其预留；
- 不做连续签到奖励、邀请奖励、分享得额度等运营玩法；
- 不做按功能分别选择模型（全局开关：要么全用站长的，要么全用自己的）；
- 不做按功能的差异化额度上限；
- 不做客户端直连厂商（prompt 与解析逻辑必须留在服务端）。

## 3. 已确认的产品决策

| 决策 | 选择 |
| --- | --- |
| 收费 | 本期不做，只做免费额度 + BYOK |
| 用户 Key 存储 | 服务端加密存储（AES-256-GCM），接口永不回显明文 |
| 模式切换 | 全局开关，不按功能 |
| 额度口径 | 按 token 记账，界面折算成「约 N 次计划生成」 |
| 额度模型 | 余额制：签到是领取动作，不签没有，余额不清零 |
| 额度用完 | 统一拦截，返回 `AI_QUOTA_EXCEEDED`，引导签到或填自己的 Key |
| 新手礼包 | 300 万 token（一次性，存量老用户同样补发） |
| 每日签到 | 50 万 token |
| 余额封顶 | 500 万 token |
| 厂商范围 | 预设厂商快捷选项 + 允许自定义 https 地址（带 SSRF 防护） |
| 上线灰度 | `AI_QUOTA_ENABLED` 默认 false：先只发额度与记账，不拦截 |

## 4. 架构

### 4.1 请求流

```
AI 入口（6 个路由）
   ↓
aiAccessGate()      新增中间件：解析用户 AI 配置与余额；
                    用站长模型且余额 <= 0 时抛 402 AI_QUOTA_EXCEEDED
   ↓
aiUsageMeter()      现有中间件（扩展）：开计量会话，并把本次使用的模型配置写进会话上下文
   ↓
chatComplete()      改造：从会话上下文取 baseUrl/apiKey/model；取不到才回退全局 env.llm
   ↓
请求结束 → 落 llm_usage（新增 source 列）→ 按 source=owner 的实际 token 扣余额
```

### 4.2 配置走请求上下文，不改全局 env

现有计量用 `AsyncLocalStorage` 保存请求级事件（`shared/llm/usage.ts`）。本期在同一个 store 上增加
一个可选的 `llm` 字段：

```ts
export type ResolvedLlmConfig = {
  baseUrl: string
  apiKey: string
  model: string
  timeoutMs: number
  maxTokens: number
  source: 'owner' | 'byok'
}

export function currentLlmConfig(): ResolvedLlmConfig | null
export function runWithAiUsage<T>(userGuid: string, fn: () => Promise<T>,
  options?: RunWithAiUsageOptions & { llm?: ResolvedLlmConfig }): Promise<T>
```

`chatComplete` 的取配置顺序：

1. `currentLlmConfig()` 有值 → 用它（对话与识图**都**用这一套，不再看 `env.llm.vision`）；
2. 否则回退 `env.llm` / `env.llm.vision`。

这样脚本、单测、以及任何没有包装上下文的调用路径行为完全不变。

BYOK 用户用同一套 baseUrl/key/model 做课表识图。若其模型不支持图片输入，厂商会返回 4xx，
`chatComplete` 已有的 400/422 降级重试会走完，最终抛 `LlmError('HTTP_ERROR')`；
面向用户的错误信息需要补一句提示：「你的模型可能不支持图片识别，可切回日拱模型或更换模型」。

### 4.3 中间件职责

- `aiAccessGate()`（新增，`middlewares/aiAccess.ts`）
  - 从 `ctx.state.auth.userGuid` 取用户；未登录直接放行（由 `requireAuth` 负责拦截）；
  - 调用 `resolveAiAccess(userGuid)` 得到 `{ mode, llm?, quota }`，并保证新手礼包已发放；
  - 灰度关闭（`AI_QUOTA_ENABLED=false`）时不做拦截，只解析配置；
  - 拦截时 `throw new ApiError(402, 'AI_QUOTA_EXCEEDED', '免费额度已用完', { quota })`；
  - 结果写入 `ctx.state.aiAccess` 供后续中间件与路由使用。
- `aiUsageMeter()`（扩展现有）
  - 读 `ctx.state.aiAccess?.llm` 传入 `runWithAiUsage`；
  - 改用自定义 `flush`：先 `llmUsage.createMany`，再按 `source === 'owner'` 的 token 合计调用
    `consumeQuota()` 扣减；两者任一失败只 `console.warn`，不改变请求结果。

注册顺序：`requireAuth, apiLimit(), aiAccessGate(), aiUsageMeter()`。

### 4.4 覆盖的入口

| 入口 | 包装方式 |
| --- | --- |
| `POST /plans/generate` | 路由中间件 |
| `POST /plans/generate/jobs` | 路由中间件做 gate；模型配置快照透传给 `planningService.startGeneration` |
| `POST /plans/interview` | 路由中间件 |
| `POST /plans/timetable` | 路由中间件 |
| `POST /plans/adjust` | 路由中间件 |
| `POST /plans/active/document` | 路由中间件 |

`POST /plans/generate/jobs` 的后台任务在 `planning/service.ts` 里用 `runWithAiUsage` 显式包装，
**不在请求上下文内**。因此 `startGeneration` 增加一个 `llm?: ResolvedLlmConfig` 参数，由路由把
`ctx.state.aiAccess.llm` 传进去。任务运行期间用户切换模式或删除 Key，任务继续用开始时的快照跑完，
不中途切换，也不重复查库解密。

## 5. 数据模型

```prisma
// User 增加
  aiQuotaBalance     Int       @default(0)   // 余额(token)
  aiWelcomeGrantedAt DateTime?                // 新手礼包发放时间,null = 未发
  llmKey      UserLlmKey?
  checkins    AiCheckin[]
  quotaLedger AiQuotaLedger[]

// 用户的自带 Key:密文落库,永不回显
model UserLlmKey {
  id             Int       @id @default(autoincrement())
  userGuid       String    @unique @db.VarChar(36)
  baseUrl        String    @db.VarChar(255)
  model          String    @db.VarChar(64)
  apiKeyCipher   String    @db.Text        // base64(iv(12) | tag(16) | ciphertext)
  keyHint        String    @db.VarChar(12)  // 仅末 4 位,仅用于界面展示
  enabled        Boolean   @default(true)   // false = 暂用自己的 Key,回到站长模型
  lastVerifiedAt DateTime?
  lastError      String?   @db.VarChar(200)
  createdAt      DateTime  @default(now())
  updatedAt      DateTime  @updatedAt

  user User @relation(fields: [userGuid], references: [guid], onDelete: Cascade)

  @@map("user_llm_keys")
}

// 签到记录:自然键保证同一天只签一次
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

// 额度流水:余额从哪来、扣到哪去,必须可查
model AiQuotaLedger {
  id           Int      @id @default(autoincrement())
  userGuid     String   @db.VarChar(36)
  delta        Int      // 正数发放,负数扣减
  reason       String   @db.VarChar(16) // welcome / checkin / consume / admin
  refId        String?  @db.VarChar(64) // 关联标识(如 feature 名),便于排查
  balanceAfter Int
  createdAt    DateTime @default(now())

  user User @relation(fields: [userGuid], references: [guid], onDelete: Cascade)

  @@index([userGuid, createdAt])
  @@map("ai_quota_ledger")
}

// LlmUsage 增加
  source String @default("owner") @db.VarChar(8) // owner(站长模型) / byok(用户自付)
  @@index([source, createdAt])
```

部署沿用现有 `npx prisma db push`（Dockerfile CMD 自动执行），不写迁移文件。`aiQuotaBalance` 用 `Int`：
上限 500 万远小于 21 亿，不存在溢出。

## 6. 服务端接口

新增模块 `src/modules/ai/`：`routes.ts`、`service.ts`、`cipher.ts`、`ssrfGuard.ts`、`providers.ts`；
在 `app.ts` 挂载于 `usageRoutes` 附近。

### 6.1 `GET /api/v1/ai/config?utcOffsetMinutes=480`（需登录）

```json
{
  "mode": "owner",
  "byokAvailable": true,
  "byok": null,
  "quota": {
    "balance": 3000000,
    "cap": 5000000,
    "checkinReward": 500000,
    "checkedInToday": false,
    "welcomeGranted": true
  },
  "estimate": { "planGenerateTokens": 500000 },
  "providers": [
    { "id": "deepseek", "name": "DeepSeek", "baseUrl": "https://api.deepseek.com",
      "models": ["deepseek-chat", "deepseek-reasoner"] }
  ],
  "serverTime": 0
}
```

- `mode`：`owner` / `byok`，表示**当前生效**的模式；
- `byokAvailable`：服务端配了 `AI_KEY_SECRET` 才是 `true`，否则 App 隐藏自带 Key 入口；
- `byok`：非空表示**存过** Key（与 `mode` 无关，切回站长模型时仍要展示），内容为
  `{ baseUrl, model, keyHint, lastVerifiedAt }`，**不含明文 Key**；
- `checkedInToday` 按 `utcOffsetMinutes` 判定（口径同 `/usage/ai`，默认 480）；
- `estimate.planGenerateTokens`：折算基准，服务端常量 500000（与现有 `AI_ALERT_JOB_TOKENS` 默认值一致），
  只用于界面换算，不参与任何扣减；
- 副作用：确保新手礼包已发放（见 7.1）。

### 6.2 `POST /api/v1/ai/checkin?utcOffsetMinutes=480`（需登录，限流 10 次/分钟/用户）

```json
{ "granted": 500000, "balance": 3500000, "alreadyCheckedIn": false, "capped": false, "serverTime": 0 }
```

- 今天已签：`alreadyCheckedIn: true, granted: 0`，**不报错**；
- 余额已达封顶：`granted: 0, capped: true`，仍写入签到记录（否则可以反复点）。

### 6.3 `PUT /api/v1/ai/key`（需登录，限流 5 次/15 分钟/用户）

请求体 `{ baseUrl, model, apiKey }`。

1. 参数校验：`baseUrl` 必须 https 且通过 SSRF 检查；`model` 非空且 ≤ 64 字符；`apiKey` 长度 8..512；
2. 试调验证（见 8.2）：成功才落库；
3. 加密落库（`enabled = true`），`keyHint` 取末 4 位；
4. 返回最新 `config`。

失败返回 `400 BYOK_VERIFY_FAILED`（附脱敏的厂商错误摘要）或 `400 BYOK_INVALID_BASE_URL`，**明文 Key 不入库、不进日志**。

### 6.4 `PATCH /api/v1/ai/key`（需登录）

请求体 `{ enabled: boolean }`，只切换模式，不重填 Key。返回最新 `config`。
未保存过 Key 时返回 `404 BYOK_NOT_FOUND`。

### 6.5 `DELETE /api/v1/ai/key`（需登录）

删除记录，返回最新 `config`。

### 6.6 `GET /api/v1/usage/ai`（扩展现有）

响应新增 `quota` 字段（结构同 6.1 的 `quota`），供现有「AI 用量」弹层显示余额。

### 6.7 管理端

- `GET /api/v1/admin/usage`（扩展）：新增 `bySource: [{ source, totalTokens, calls }]` 与 `byokUsers`；
  `estimatedCostCny` 只统计 `source=owner` 的部分；
- `POST /api/v1/admin/quota`（`X-Admin-Token`）：`{ userGuid | username, delta, note? }`，
  `delta` 非 0 且绝对值 ≤ 1 亿；原子更新余额并写流水，`reason` 固定为 `admin`，`note` 存进 `refId`。
  用于补偿用户与未来的收费发放。

## 7. 额度规则

### 7.1 新手礼包（300 万）

`ensureWelcomeGranted(userGuid)`：单个事务内

1. `UPDATE users SET aiQuotaBalance = aiQuotaBalance + :welcome, aiWelcomeGrantedAt = NOW()
   WHERE guid = :guid AND aiWelcomeGrantedAt IS NULL`；
2. 若 `affectedRows = 1`，写一条 `reason=welcome` 的流水。

条件更新保证并发只发一次。触发点两处：`GET /ai/config` 与 `aiAccessGate`，
这样不打开设置页直接用 AI 的用户同样有礼包。**存量老用户首次触发时补发。**

### 7.2 签到（50 万）

`checkin(userGuid, utcOffsetMinutes)`：

1. `dayKey` = 客户端时区下的 epochDay；查 `AiCheckin` 是否已有该 `(userGuid, dayKey)`，有则返回已签；
2. 查最近一条签到记录，`createdAt` 距今不足 `AI_CHECKIN_MIN_INTERVAL_HOURS`（默认 20）小时则拒绝
   （返回 `alreadyCheckedIn: true`）——防止伪造时区偏移一天签多次；
3. `granted = max(0, min(checkinReward, cap - balance))`；
4. 事务内：插入 `AiCheckin`（唯一约束兜底并发）→ 更新余额 → 写流水。

### 7.3 消费扣减

`consumeQuota(userGuid, tokens, refId)`：

- `UPDATE users SET aiQuotaBalance = GREATEST(0, aiQuotaBalance - :tokens) WHERE guid = :guid`，
  原子更新，不读-改-写，不记负数；
- 写一条 `reason=consume` 的流水，`balanceAfter` 取更新后的值。

只在请求结束后按**实际发生的 token** 扣（厂商返回 200 才计费，失败不扣）。入口不做预估拦截：
预估会误伤，且一次计划生成中途打断会留下半成品。代价是余额可能短暂超支，扣到 0 为止。

BYOK 模式（`source=byok`）不扣余额，但同样落 `llm_usage` 供管理端统计。

BYOK 用户同样发放新手礼包与签到额度（余额留着以后切回站长模型时用），规则保持一致。

### 7.4 拦截

`aiAccessGate` 在 `mode === 'owner'` 且 `quota.balance <= 0` 且 `AI_QUOTA_ENABLED === true` 时抛 402。

`AI_QUOTA_ENABLED=false`（默认）时行为与现在完全一致：照常发额度、记账、扣余额，**只是不拦**。
上线后先观察真实用量，确认 50 万/天够用再打开。

## 8. BYOK 安全

### 8.1 存储加密

- 密钥来自 `AI_KEY_SECRET`（base64，解码后必须 32 字节）；AES-256-GCM，blob = `base64(iv | tag | ciphertext)`；
- **未配置或长度不对时，BYOK 整体关闭**：`byokConfigured()` 为 false，`/ai/key` 系列接口返回
  `503 BYOK_NOT_CONFIGURED`，`GET /ai/config` 的 `byokAvailable` 为 false。绝不退化成明文存储，
  也绝不因配置错误让服务启动失败（只 `console.warn`）；
- 接口永不回显明文 Key，只返回 `keyHint`；管理后台不展示任何 Key；日志与错误信息中不出现 Key。

### 8.2 保存前试调

`PUT /ai/key` 落库前用用户配置真发一次请求：

```
POST {baseUrl}/chat/completions
{ "model": model, "messages": [{ "role": "user", "content": "hi" }], "max_tokens": 1 }
Authorization: Bearer {apiKey}
```

超时 15 秒，`redirect: 'error'`，不跟随跳转。HTTP 2xx 视为通过；401/403 提示「密钥无效」；
其他错误返回脱敏摘要（截断 200 字符，并把 Key 本身从文本中替换掉）。

### 8.3 SSRF 防护

用户能填任意地址，服务端会替他请求，必须防内网探测：

- 只允许 `https:`；拒绝带用户名/密码的 URL；
- 目标是 IP 字面量时直接判定；是域名时 `dns.lookup(host, { all: true })` 后逐个判定；
- 拒绝：回环（127/8、::1）、私网（10/8、172.16/12、192.168/16）、链路本地（169.254/16、fe80::/10）、
  CGNAT（100.64/10）、未指定（0.0.0.0/8）、多播与保留地址、IPv6 唯一本地（fc00::/7）；
- 请求不跟随重定向，超时 15 秒。

已知残余风险：校验与实际请求之间存在极短窗口，DNS 重绑定理论上可绕过。
本期接受该风险（需要用户主动填写、且结果只回给他自己），后续可换成固定解析结果的自定义 HTTP Agent。

### 8.4 限流

- `PUT /api/key`：5 次 / 15 分钟 / 用户；
- `POST /ai/checkin`：10 次 / 分钟 / 用户；
- 复用现有 `rateLimit` 中间件，桶键用 `ctx.state.auth.userGuid`（不进日志明文）。

## 9. 客户端

### 9.1 入口

`MineScreen` 只加一行入口，副标题按状态显示「余额 320 万 · 今日可签到」或「使用自己的 Key」。
页面本身单独建文件，不往 `MineScreen.kt`（已 1133 行）里塞：

- `ui/ai/AiSettingsScreen.kt`
- `ui/ai/AiSettingsViewModel.kt`
- 路由注册在现有 `Routes` / nav 中

### 9.2 页面结构

1. **模式卡**：两个选项「用日拱的模型（消耗额度）」/「用自己的 API Key（不消耗额度）」；
   `byokAvailable=false` 时第二项置灰并说明「服务端未开启」。
2. **额度卡**：余额（千分位）+ 折算提示「约等于 N 次计划生成」（`N = floor(balance / planGenerateTokens)`，
   N=0 时显示「不足一次计划生成」）；余额/封顶进度条；「签到领 50 万」按钮，
   已签则显示「今日已签到，明天再来」。
3. **BYOK 表单卡**：厂商预设用**站内自制底部弹层**选择（禁止系统下拉控件），选中后自动填地址与推荐模型名；
   三个输入框（接口地址 / 模型名 / API Key，Key 为密码框可切明文）；「测试并保存」按钮带 loading；
   已保存时显示 `sk-...abcd`、上次验证时间、「删除」按钮。
4. **说明小字**：Key 加密存储在日拱服务器，仅用于代你调用模型，可随时删除。

### 9.3 拦截提示

各 AI 入口收到 `AI_QUOTA_EXCEEDED` 时弹**站内自制对话框**（禁止系统弹层）：
「免费额度已用完」+ 余额 + 两个按钮「去签到」「填自己的 Key」，点击跳 AI 设置页。

现有「AI 用量」弹层增加一行余额。

### 9.4 数据层

`data/remote/Api.kt` 新增 `AiConfigResp`、`AiQuotaDto`、`ByokDto`、`ProviderDto`、`CheckinResp`
与 `getAiConfig` / `checkin` / `saveLlmKey` / `toggleLlmKey` / `deleteLlmKey`；
`AiUsageResp` 增加可空 `quota`。旧服务端不返回这些字段时界面整体隐藏，不影响现有功能。

## 10. 配置项

`server/src/config/env.ts` 新增（复用现有 `positiveNumber` 助手）：

```ts
ai: {
  keySecret: process.env.AI_KEY_SECRET ?? '',           // base64(32 字节);空或长度不对 = BYOK 关闭
  quotaEnabled: (process.env.AI_QUOTA_ENABLED ?? 'false') === 'true',
  welcomeTokens: positiveNumber(process.env.AI_WELCOME_TOKENS, 3_000_000),
  checkinTokens: positiveNumber(process.env.AI_CHECKIN_TOKENS, 500_000),
  quotaCap: positiveNumber(process.env.AI_QUOTA_CAP, 5_000_000),
  checkinMinIntervalHours: positiveNumber(process.env.AI_CHECKIN_MIN_INTERVAL_HOURS, 20),
}
export const byokConfigured = (): boolean => /* keySecret 解码后为 32 字节 */
```

`.env.example` 与 `docker-compose.yml` 同步补上，并注明「改了额度数字只需重启，无需改代码」。

## 11. 错误处理与边界

- 记账失败（`llm_usage` 落库、余额扣减、流水写入）只 `console.warn`，不改变 AI 请求结果；
- 厂商不返回 usage 时按现有规则估算并标 `estimated`，扣减照常；
- 后台生成任务失败/崩溃：`finally` 仍扣已发生的用量；
- 多设备并发：余额可能被扣到 0，不记负数；
- 余额不足但请求已发出：扣到 0，下次请求拦截；
- 签到唯一性由 `@@unique([userGuid, dayKey])` 兜底，并发第二次签到返回 `alreadyCheckedIn`；
- 伪造 `utcOffsetMinutes` 刷签到由 20 小时间隔校验兜住；注册需要邀请码，刷号成本已经够高；
- BYOK Key 在后台任务运行期间被删除：任务用快照跑完；
- BYOK 模型不支持图片：返回明确提示，不静默降级到站长模型（那会让用户以为在用自己的 Key）。

## 12. 上线与回滚

**前置条件（必须先确认）**：HTTPS 已打通。BYOK 与额度都要求登录 token 与用户 Key 不以明文过公网。
若 `api.sunpush.top` 的 80/443 仍未开放，本期功能不能上线。

- 服务端：部署时 `prisma db push` 自动建表加列；无数据回填；老用户首次访问补发新手礼包；
- 首次上线 `AI_QUOTA_ENABLED=false`，观察真实用量后再打开拦截；
- 客户端：随下一次 OTA 发布；旧版本不受影响；
- 回滚：`AI_QUOTA_ENABLED=false` 即恢复现状；BYOK 数据与额度流水保留不删；
- commit / push / 部署 / OTA 均需单独批准（遵循既有工作约束）。

**建议实施顺序**（两段可分别验收、分别上线）：

1. 第一段：数据模型 + 额度（新手礼包/签到/扣减/流水）+ gate 中间件 + `AI_QUOTA_ENABLED` 灰度 + 管理端统计。
   这一段上线时拦截是关的，对现有用户零影响；
2. 第二段：BYOK（加密存储、SSRF 防护、试调验证、客户端设置页）。
   这一段依赖 `AI_KEY_SECRET` 与 HTTPS 就绪，可独立延后。

## 13. 测试计划

服务端单测（node:test，沿用现有 `npm run verify`）：

1. `cipher`：加解密往返、密文不等于明文、错误密钥解密失败、blob 长度与结构；
2. `ssrfGuard`：拒绝 http、拒绝私网/回环/链路本地/CGNAT/保留地址、允许公网 https、
   域名解析到私网地址时拒绝、带用户名密码的 URL 拒绝；
3. 额度：新手礼包并发只发一次；签到幂等、封顶、20 小时间隔、伪造时区不生效；扣减 clamp 到 0；
4. `aiAccessGate`：BYOK 跳过检查、余额 0 拦截并带 quota、灰度关闭时不拦截、未登录放行；
5. `chatComplete`：上下文有 BYOK 配置时请求打到用户的 baseUrl 且带用户的 Key；无上下文回退 `env.llm`；
6. 用量：`source` 标记正确；BYOK 调用不扣余额；
7. `PUT /ai/key`：验证失败不落库、响应体与日志中不出现明文 Key。

客户端单测：额度折算文案（N=0 / N>0 / 千分位）、DTO 缺省解析。

端到端（本地服务端 + 模拟器，仅用一次性测试账号）：

1. 首次打开 AI 设置页 → 余额 300 万；重复打开不重复发放；
2. 签到 → 余额 +50 万；再点 → 「今日已签到」；
3. 清空余额（管理端 `admin/quota` 扣到 0）+ 打开 `AI_QUOTA_ENABLED` → 面谈被拦，弹窗可跳设置页；
4. 填一个真实可用的 Key → 测试保存成功 → 面谈成功 → 管理端该调用 `source=byok`，余额不变；
5. 填一个无效 Key → 保存被拒并提示原因，明文 Key 未入库；
6. 关闭 `AI_QUOTA_ENABLED` → 余额为 0 时 AI 仍可用。

## 14. 验收标准

1. 未填 Key 的用户：首次登录有 300 万额度，每日签到 +50 万，余额封顶 500 万，界面折算提示正确；
2. 填了 Key 的用户：AI 调用走其 baseUrl/model/key，不扣余额，管理端可分开统计；
3. 余额为 0 且拦截开启时，6 个 AI 入口统一返回 `AI_QUOTA_EXCEEDED`，App 给出签到/填 Key 的出路；
4. 余额为 0 但拦截关闭时，行为与本期上线前完全一致；
5. 明文 Key 不出现在任何响应体、日志与管理后台中；数据库中为 AES-256-GCM 密文；
6. 未配置 `AI_KEY_SECRET` 时 BYOK 入口整体不可用，服务端不出现明文存储；
7. 签到不可重复领取，伪造时区无法多领；
8. 记账、扣减、流水任一环节故障都不影响 AI 功能返回结果；
9. 额度流水可完整解释任一时刻的余额来源。

## 15. 待产品负责人确认

1. **HTTPS 现状**：`api.sunpush.top` 的 80/443 是否已开放？若未开放，本期需先完成 HTTPS 再上线。
2. 预设厂商列表与推荐模型名在实现时需对照各厂商官方文档核对，避免写错模型名。
