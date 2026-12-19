# BYOK 为主 + 一次性体验包 + 站长预算硬上限 实施方案

日期：2026-12-19
状态：待确认（确认后按「任务拆分」顺序实施；部署、发版、OTA 仍单独申请批准）
依据：本轮对话给出的设计稿《BYOK 为主 + 一次性体验包 + 站长预算硬上限》1–4 节
现状基线：服务端已有 BYOK + 个人额度（`AI_QUOTA_ENABLED`、`aiAccessGate`、`aiUsageMeter`、`llm_usage.source`）；客户端 `versionCode 26 / 1.0.0-beta15`。

## 0. 一句话方案

把「站长额度」从「按人发 300 万 + 每日签到续杯」改成「按人只发一次 100 万体验包 + 全站每月 2000 万硬预算闸门」：个人余额闸门保留（文案去掉签到，只引导 BYOK），新增一个**只看 `llm_usage` 当月 `source='owner'` 合计**的月度预算闸门，只在 AI 请求入口拦 owner 模式；签到接口在 `AI_CHECKIN_TOKENS=0` 时直接拒发；客户端下一版隐藏签到模块、统一 402 弹窗文案、加一个站内「如何获取 API Key」指引页。**零数据库变更、零接口字段变更。**

## 1. 改动总览

| 层 | 文件 | 改动 |
| --- | --- | --- |
| 服务端 | `server/src/config/env.ts` | `nonNegativeNumber` 助手；welcome 默认 100 万；checkin 允许 0（默认 0）；新增 `ownerMonthlyTokenLimit`（默认 2000 万） |
| 服务端 | `server/src/modules/ai/quota.ts` | 新增纯函数 `isOwnerBudgetExhausted` |
| 服务端 | `server/src/modules/usage/service.ts` | 新增 `getOwnerMonthlyTokens(now)`（复用 `monthStartForOffset(now, 480)`） |
| 服务端 | `server/src/middlewares/aiAccess.ts` | 闸门接月度预算；改 `AI_QUOTA_EXCEEDED` 文案；新增 402 `AI_OWNER_BUDGET_EXHAUSTED` |
| 服务端 | `server/src/modules/ai/service.ts` | `checkin()` 在奖励为 0 时早退，抛 403 `AI_CHECKIN_DISABLED` |
| 服务端 | `.env.example`、`docker-compose.yml` | 三个 env 的默认值与透传同步 |
| 客户端 | `ui/ai/AiSettingsScreen.kt`、`AiQuotaFormat.kt`、`AiSettingsViewModel.kt` | `checkinReward == 0` 隐藏签到；文案只引导自带 Key；入口副标题同步 |
| 客户端 | `ui/plan/PlanErrors.kt`、`ui/ai/QuotaExhaustedDialog.kt` | 接入 `AI_OWNER_BUDGET_EXHAUSTED`；弹窗只引导填 Key |
| 客户端 | 新增 `ui/ai/ApiKeyGuideScreen.kt`、`ApiKeyGuide.kt`，改 `ui/nav/AppNav.kt` | 「如何获取 API Key」三步图文 + 浏览器打开厂商注册页 |
| 客户端 | `app/build.gradle.kts` | `versionCode 26 → 27`，`versionName 1.0.0-beta16` |
| 测试 | 服务端 4 个测试文件 + 1 个新 `env.test.ts`；客户端 2 个测试文件 + 1 个新测试 | 见第 5 节 |

**明确不改**：Prisma schema（`llm_usage` 已有 `source` 列与 `@@index([source, createdAt])`，schema.prisma:392-399，月度聚合直接走索引）；`/api/v1/ai/config` 等接口响应字段；`planning/service.ts` 的异步任务链路（见 2.3「在途任务」）；`AI_QUOTA_CAP`、`AI_QUOTA_ENABLED` 的既有语义。

## 2. 服务端

### 2.1 配置（env.ts / .env.example / docker-compose.yml）

`env.ts` 在 `positiveNumber` 下新增：

```ts
/** 允许 0 的非负数；空串/非法/负数一律回退默认值（注意 Number('') === 0，必须先判空） */
function nonNegativeNumber(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}
```

`env.ai` 改为：

```ts
welcomeTokens: positiveNumber(process.env.AI_WELCOME_TOKENS, 1_000_000),
checkinTokens: nonNegativeNumber(process.env.AI_CHECKIN_TOKENS, 0),
ownerMonthlyTokenLimit: nonNegativeNumber(process.env.AI_OWNER_MONTHLY_TOKEN_LIMIT, 20_000_000),
quotaCap: positiveNumber(process.env.AI_QUOTA_CAP, 5_000_000),
checkinMinIntervalHours: positiveNumber(process.env.AI_CHECKIN_MIN_INTERVAL_HOURS, 20),
```

语义（写进 `.env.example` 注释）：

- `AI_CHECKIN_TOKENS=0`：关闭签到送额度；不写时默认也是 0（BYOK 为主的默认形态）。将来想恢复，填回非 0 数字重启即可，客户端按 `checkinReward > 0` 自动重新显示签到模块，**不用发版**。
- `AI_OWNER_MONTHLY_TOKEN_LIMIT`：自然月（**固定北京时间 UTC+8 切分**，不受客户端时区影响）内 `llm_usage` 中 `source='owner'` 的 `totalTokens` 合计上限。**0 = 预算为 0（全站只允许 BYOK）**；想临时关闸请调大数字，不要填 0。非法/空串回退默认 2000 万。
- `AI_WELCOME_TOKENS` 默认 100 万（约 2 次计划生成：`PLAN_GENERATE_ESTIMATE_TOKENS = 500_000`）。已发过的用户不补发不回收（`aiWelcomeGrantedAt` 条件更新，原逻辑不动）；从未触发过发放的老用户首次访问按新默认 100 万发。

`docker-compose.yml`（第 56–58 行附近）：

```yaml
AI_WELCOME_TOKENS: ${AI_WELCOME_TOKENS:-1000000}
AI_CHECKIN_TOKENS: ${AI_CHECKIN_TOKENS:-0}
AI_OWNER_MONTHLY_TOKEN_LIMIT: ${AI_OWNER_MONTHLY_TOKEN_LIMIT:-20000000}
```

`.env.example` 第 75–85 行同步改默认值并补注释。

### 2.2 签到关闭（service.ts / quota.ts）

`createAiService.checkin()` 在事务**之前**早退：

```ts
if (reward() <= 0) {
  throw new ApiError(403, 'AI_CHECKIN_DISABLED', '签到领额度已关闭，请在 AI 设置中填写自己的 API Key 继续使用')
}
```

- 不写 `ai_checkins`、不写流水、不动余额。
- `GET /ai/config` 的 `quota.checkinReward` 自动变为 0（`getQuotaView` 已用 `reward()`），接口字段不变。
- `computeCheckinGrant(balance, 0, cap)` 本就返回 0，函数不改；旧版本客户端（v26）在关闭后会看到「签到领 0」按钮，点下去由 `apiErrorMessage()` 透出上面的中文文案，不影响其他功能。
- 路由 `POST /api/v1/ai/checkin` 保留（不删路由），限流不动。

### 2.3 站长月度预算硬上限

**纯判定（`modules/ai/quota.ts`）**

```ts
/** 站长月度预算到线：只拦 owner；limit = 0 视为本月预算为 0 */
export function isOwnerBudgetExhausted(mode: AiMode, monthlyTokens: number, limit: number): boolean {
  return mode === 'owner' && monthlyTokens >= limit
}
```

**数据查询（`modules/usage/service.ts`，紧挨 `getTodayTotalTokens`）**

```ts
/** 站长模型当月已用 token：固定北京时间自然月（与 getTodayTotalTokens 口径一致） */
export async function getOwnerMonthlyTokens(now = new Date()): Promise<number> {
  const agg = await prisma.llmUsage.aggregate({
    where: { source: 'owner', createdAt: { gte: monthStartForOffset(now, 480) } },
    _sum: { totalTokens: true },
  })
  return agg._sum.totalTokens ?? 0
}
```

**闸门（`middlewares/aiAccess.ts`）**

- `AiAccessDeps` 增加可注入依赖，单测用内存桩：

```ts
export type AiAccessDeps = {
  resolveAccess?: (userGuid: string, utcOffsetMinutes: number) => Promise<AiAccess>
  ownerMonthlyTokens?: () => Promise<number>
}
```

- 默认实现动态引入 `usage/service` 的 `getOwnerMonthlyTokens`（与现有 `defaultResolveAccess` / `normalizeUtcOffset` 的写法一致，避免静态循环依赖）。
- `aiAccessGate` 里保持现有顺序：先 `resolveAccess` → 写 `ctx.state.aiAccess` → 个人额度拦截 → **仅当 `access.mode === 'owner'` 才查月度用量**：

```ts
if (isQuotaBlocked(access.mode, access.quota.balance, quotaEnabled())) {
  throw new ApiError(402, 'AI_QUOTA_EXCEEDED', '免费额度已用完，请在 AI 设置中填写自己的 API Key 继续使用', {
    quota: access.quota,
  })
}
if (access.mode === 'owner') {
  const used = await (deps.ownerMonthlyTokens ?? defaultOwnerMonthlyTokens)()
  const limit = env.ai.ownerMonthlyTokenLimit
  if (isOwnerBudgetExhausted(access.mode, used, limit)) {
    throw new ApiError(402, 'AI_OWNER_BUDGET_EXHAUSTED', '本月免费体验额度已用完，请在 AI 设置中填写自己的 API Key 继续使用', {
      quota: access.quota,
      budget: { usedTokens: used, limitTokens: limit },
    })
  }
}
await next()
```

关键边界（实现和验收都按这个口径）：

1. **BYOK 完全不受影响**：`mode === 'owner'` 才查库、才拦；BYOK 甚至不会多一次聚合查询。
   - 闸门覆盖 7 个路由（`planning/routes.ts` 的 `generate`、`generate/jobs`、`interview`、`interview/compress`、`timetable`、`adjust`、`active/document`，比设计稿多一个 `/plans/interview/compress`）。
2. **不受 `AI_QUOTA_ENABLED` 控制**：个人额度拦截由灰度开关控制；月度预算是成本止损的硬闸门，始终生效。
3. **只在请求入口检查，在途任务不截断**：`POST /plans/generate/jobs` 在闸门通过后把 `ctx.state.aiAccess.llm` 快照传给 `startGeneration`，后台 `runWithAiUsage` 不复查预算；在跑任务照常跑完、照常按实际 token 扣个人余额（扣到 0 为止）并写 `llm_usage`。`GET /plans/generate/jobs/:id` 不经过闸门，轮询不受影响。
4. **准硬上限**：在途任务 flush 前尚未计入 `llm_usage`、并发请求同时过闸，都可能让当月实际值小幅超出上限——接受，不做事中打断。极端情况下单次长生成（数百万 token）可让超出幅度更明显，属同一代价。
5. **`/ai/config`、`/ai/key` 系列不走 `aiAccessGate`**：到线用户仍能打开 AI 设置页、保存/启用自带 Key。
6. **一个已知小边角**：到线后若同一用户还有在跑的生成任务，再次 `POST /plans/generate/jobs` 会在闸门被 402（即便它本来只会复用已有 jobId）。接受，不做例外分支；客户端轮询取结果是另一条 GET 不受影响。
7. `AI_QUOTA_EXCEEDED` 的服务端文案顺带去掉了「签到」二字，与新形态一致。

### 2.4 不变的部分

- `planning/service.ts`：零改动（快照 + `runWithAiUsage` + `createQuotaFlush` 原样工作）。
- Prisma schema、管理端接口、`/api/v1/usage/ai`：零改动。
- `providers.ts`：零改动（获取 Key 指引使用客户端静态清单，见 3.3）。

## 3. 客户端（发下一版，versionCode ≥ 27）

目标版本：`versionCode 27` / `versionName "1.0.0-beta16"`（`YanZhong/app/build.gradle.kts:45-46`）。不改接口契约，`AiQuotaDto.checkinReward` 已有。

### 3.1 AI 设置页（AiSettingsScreen.kt / AiQuotaFormat.kt / AiSettingsViewModel.kt）

- `AiSettingsScreen` 的 `QuotaCard`：`val showCheckin = state.quota.checkinReward > 0`，为 false 时不渲染签到按钮与 `CheckedInStrip`（余额数字、折算、进度条照旧）。
- `ModeCard` 的 owner 模式说明改为：「AI 调用消耗额度，免费额度用完后可在下方填写自己的 API Key 继续使用。」（byok 文案、byokAvailable=false 文案不变）。
- `AiQuotaFormat.entrySubtitle`：「我的」页入口副标题在 `checkinReward <= 0` 时只显示「余额 x」；`config == null` 的兜底文案改为「额度与自带 API Key」。`checkinButtonText` 保留（有签到奖励时仍用）。
- `AiSettingsViewModel.checkin()` 开头加 `if (_ui.value.quota.checkinReward <= 0) return` 防御，不发起请求。
- 因为是否显示签到完全由 `checkinReward` 决定：服务端以后把 `AI_CHECKIN_TOKENS` 改回非 0，新客户端会自动恢复签到模块。

### 3.2 402 错误映射与弹窗（PlanErrors.kt / QuotaExhaustedDialog.kt）

- `PlanErrors.kt`：
  - `friendlyPlanError()` 增加 `"AI_OWNER_BUDGET_EXHAUSTED" -> message.ifBlank { "本月免费体验额度已用完，请在 AI 设置中填写自己的 API Key 继续使用" }`；`AI_QUOTA_EXCEEDED` 的兜底文案同步去掉签到。
  - `isQuotaExhausted()` 改为 `code == "AI_QUOTA_EXCEEDED" || code == "AI_OWNER_BUDGET_EXHAUSTED"`。走 helper 的 5 处调用点（`PlanInterviewViewModel` 3 处、`OnboardingViewModel`、`PlanDocumentScreen`）自动覆盖新错误码。
  - **必须改的直判断**：`PlanInterviewViewModel.kt:546`（生成计划失败分支）目前写的是 `error?.code == "AI_QUOTA_EXCEEDED" -> { ... quotaExhausted = true }`，不走 helper；不改的话 `AI_OWNER_BUDGET_EXHAUSTED` 会掉进 `else -> failGeneration(...)`，只出文字错误、不弹窗也不引导去 AI 设置。改成 `error?.isQuotaExhausted() == true -> { ... }`，并在 T7 验证里全仓 grep 确认 `code == "AI_QUOTA_EXCEEDED"` 直判断归零。
- `QuotaExhaustedDialog.kt` 文案统一只引导自带 Key（不再提签到）：
  - 标题「免费体验额度已用完」；正文（有导航）「在「AI 设置」里填写自己的 API Key 就能继续使用，之后也不再消耗额度。」（无导航时写「在「我的 → AI 设置」里…」）；
  - 主按钮「去填 API Key」（无导航时「知道了」），次按钮「稍后再说」。
  - 不区分两个错误码的弹窗文案（两者出路相同），保持现有状态机 `quotaExhausted: Boolean` 不动。
- 旧版本兼容：v26 收到 `AI_OWNER_BUDGET_EXHAUSTED` 时 `friendlyPlanError()` 走 `else -> message`，直接展示服务端中文文案（设计里已确认可用）。

### 3.3 「如何获取 API Key」指引页

- 入口：`ByokCard` 下方（卡片外）加一行 `TextAction("如何获取 API Key")`，仅 `byokAvailable == true` 时显示，点击 `navController.navigate(Routes.API_KEY_GUIDE)`。
- 路由：`Routes.API_KEY_GUIDE = "api_key_guide"`；加入 `AppNav.kt` 的 `deepPage` 判断（隐藏底部导航）并注册 composable。
- 新文件 `ui/ai/ApiKeyGuide.kt`（纯数据，便于单测）：三步文案 + 厂商直链列表：
  1. **选一家模型厂商**：DeepSeek、智谱、硅基流动、通义千问等，注册并登录控制台（按需实名/充值）。
  2. **创建一个 API Key**：进控制台里的「API Keys / 密钥管理」→ 新建 → 复制 `sk-` 开头的字符串（多数厂商只完整显示一次）。
  3. **回日拱填上**：我的 → AI 设置 → 自带 API Key → 选厂商 → 粘贴 Key → 点「测试并保存」，通过后自动切到自带 Key 模式。
  - 厂商列表（id / 名称 / 注册或控制台链接，**实施时逐个在浏览器打开核对一次**），排序按国内可直接开通的放前面、需海外支付方式的放最后：
    1. DeepSeek `https://platform.deepseek.com/api_keys`
    2. 智谱 `https://open.bigmodel.cn/usercenter/apikeys`
    3. 硅基流动 `https://cloud.siliconflow.cn/account/ak`
    4. 通义千问 `https://bailian.console.aliyun.com/`
    5. 豆包方舟 `https://console.volcengine.com/ark`
    6. Kimi `https://platform.moonshot.cn/console/api-keys`
    7. OpenAI `https://platform.openai.com/api-keys`（条目下注明「需海外支付方式」）
  - 文案只做方向性推荐，页面底部固定注明：「各厂商的价格、赠送额度与可用模型会随时调整，这里只做方向性推荐，以官网政策为准。」
- 新文件 `ui/ai/ApiKeyGuideScreen.kt`：复用 `SubPageHeader` + `AppCard` 样式；三步用编号卡片（图标 + 标题 + 说明）；厂商行右侧「去官网」按钮用 `Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(FLAG_ACTIVITY_NEW_TASK)` 调系统浏览器，失败 Toast 带出地址（照抄 `ui/legal/PolicyLinks.kt:68-75` 的写法）；不引入 WebView、不新增依赖。
- 与服务端 `providers.ts` 的关系：指引页是独立的静态清单（不用 `/ai/config` 的 `providers` 字段），零接口契约变化；在 `providers.ts` 顶部注释加一句「新增厂商时同步更新客户端 ApiKeyGuide.kt」，并在指引清单文件头互相注释提醒。

### 3.4 版本号

`YanZhong/app/build.gradle.kts`：`versionCode = 27`、`versionName = "1.0.0-beta16"`。

## 4. 部署（单独批准后执行）

生产 `server/.env` 与 `docker-compose.yml` 两处同步以下三项（compose 透传行已在 2.1 写好）：

```dotenv
AI_WELCOME_TOKENS=1000000
AI_CHECKIN_TOKENS=0
AI_OWNER_MONTHLY_TOKEN_LIMIT=20000000   # ← 按你能承受的月度金额定，填最终数值
```

同时确认 `AI_QUOTA_ENABLED=true`（生产 12-09 部署时已打开并实测过 402；`AI_KEY_SECRET` 也已配置，`printenv` 时顺手确认即可）。**生产 `.env` 很可能显式写着旧值 `AI_WELCOME_TOKENS=3000000` / `AI_CHECKIN_TOKENS=500000`**——必须直接改生产 `.env` 的值，只改代码默认值不生效。部署命令沿用现有流程：`docker compose up -d --build api`（compose 环境变量变化必须重建容器，`restart` 不重读 `.env`）。再提醒一次：`AI_OWNER_MONTHLY_TOKEN_LIMIT` 不要在生产误填 0（0 表示预算为 0、只允许 BYOK）。

**回滚**：三个 env 改回旧值后重建 api 即可；无表结构、无数据迁移，无需回滚数据。临时解除月度闸门 = 把 `AI_OWNER_MONTHLY_TOKEN_LIMIT` 调大并重建容器。

## 5. 验证与验收

### 5.1 服务端单测（`cd server` → `npm run verify`）

- 新增 `src/config/env.test.ts`：不设对应 env 时默认值为 `welcome=1000000 / checkin=0 / ownerMonthlyTokenLimit=20000000`；`AI_CHECKIN_TOKENS=0` 解析为 0；空串不误判为 0（回退默认）；负数/非数字回退默认（动态 import 前清理/设置 `process.env`，沿用 `service.test.ts` 的写法）。
- `modules/ai/quota.test.ts`：`computeCheckinGrant(balance, 0, cap) === 0`；`isOwnerBudgetExhausted`：owner 未到线 false / 等于上限 true / 超过 true / limit=0 true / byok 任何值 false。
- 月度边界：`getOwnerMonthlyTokens` 固定传 `monthStartForOffset(now, 480)`，该函数的月初/时区边界已由 `modules/usage/service.test.ts` 既有用例覆盖，不新增依赖真实数据库的用例。
- `middlewares/aiAccess.test.ts`：
  - 既有 5 个用例补 `ownerMonthlyTokens: async () => 0` 桩（否则 owner 用例会走真实查询）；
  - 新增：owner 当月用量 ≥ 上限 → 402 `AI_OWNER_BUDGET_EXHAUSTED`、文案等于约定文案、`details.budget.limitTokens` 存在；
  - 新增：byok 即使用量超上限也放行，且 `ownerMonthlyTokens` 未被调用；
  - 新增：`AI_QUOTA_ENABLED=false` 时预算闸门照样拦 owner；
  - 新增「在途不复查」：放行后在下游处理函数里把用量改到超限，请求仍正常走完，且 `ownerMonthlyTokens` 只被调用一次；
  - 既有个人额度用例的文案断言若写死旧文案则同步更新。
- `modules/ai/service.test.ts`：`env.ai.checkinTokens = 0` 时 `checkin()` 抛 403 `AI_CHECKIN_DISABLED`，且假库里 `checkins/ledger` 均无新增、余额不变（用例结束恢复 env）；`checkinReward === 0` 的 `getQuotaView` 返回 0。
- 回归：`npm run typecheck`、`npm test`、`npm run build` 全绿（`npm run verify` 一次跑完）。

### 5.2 客户端单测（`cd YanZhong` → `gradlew.bat :app:testDebugUnitTest`，JDK 17）

- `ui/ai/AiQuotaFormatTest.kt`：`entrySubtitle` 在 `checkinReward = 0` 时只显示「余额 x」；`checkinReward = 500000` 且未签到时仍是「余额 x · 今日可签到」（旧用例补显式 `checkinReward`）；兜底文案更新。
- 新增 `ui/plan/PlanErrorsQuotaTest.kt`：`AI_QUOTA_EXCEEDED` 与 `AI_OWNER_BUDGET_EXHAUSTED` 都被 `isQuotaExhausted()` 判真；新码 `friendlyPlanError()` 在 message 为空时给默认中文。
- 新增 `ui/ai/ApiKeyGuideTest.kt`：厂商条目 id 不重复、名称/说明非空、链接全部 `https://`。
- `data/remote/AiConfigContractTest.kt` 保持通过（契约未变，可补一条 `checkinReward: 0` 解析）。

### 5.3 模拟器走查（本地服务端 `AI_CHECKIN_TOKENS=0`）

1. AI 设置页：额度卡无签到按钮；模式卡文案只引导自带 Key；「我的」页副标题无「今日可签到」。
2. 「如何获取 API Key」：三步文案可读；点厂商「去官网」能调起浏览器；返回后回到设置页。
3. `AI_QUOTA_ENABLED=true` + 管理端把余额扣到 0 → 面谈/生成被 402 `AI_QUOTA_EXCEEDED` 拦，弹新文案弹窗，按钮跳 AI 设置页。
4. 本地把 `AI_OWNER_MONTHLY_TOKEN_LIMIT=0` 重启 → owner 模式请求被 402 `AI_OWNER_BUDGET_EXHAUSTED` 拦并弹同一弹窗（**面谈与「生成计划」两个入口都要试**，后者对应 `PlanInterviewViewModel.kt:546` 的直判断修正）；同一账号保存可用 Key 切到 byok 后请求成功；`llm_usage.source='byok'`。
5. 在途任务不复查：由 `aiAccess.test.ts` 的「放行后下游越线不打断、用量查询只调一次」用例覆盖；本地实测只验证异步生成任务跑完后写入了 `llm_usage`（`source='owner'`），随后**新的** AI 请求在到线时被 402 拦下。

### 5.4 部署后实测（批准部署后）

1. `docker compose exec api printenv` 确认三项 env 注入值正确。
2. 测试账号 `GET /api/v1/ai/config` → `quota.checkinReward == 0`、`quota.balance` 为 1,000,000（新号）或老余额原样。
3. `POST /api/v1/ai/checkin` → 403 `AI_CHECKIN_DISABLED` 中文提示，余额不变。
4. 临时把 `AI_OWNER_MONTHLY_TOKEN_LIMIT` 调为 0 重建 → owner 请求 402 `AI_OWNER_BUDGET_EXHAUSTED` 文案与设计一致；配置 BYOK 后成功；改回 20000000 重建。
5. SQL 对账：`SELECT COALESCE(SUM(totalTokens),0) FROM llm_usage WHERE source='owner' AND createdAt >= '<北京时间本月 1 号 00:00 对应的 UTC 时刻>'` 与闸门判定一致。

### 5.5 release / OTA 三项验收（批准发版后）

1. `curl "https://<域名>/api/v1/app/latest?current=26"` 返回 `updateAvailable=true`、`latest.versionCode=27`、`latest.versionName=1.0.0-beta16`、`sha256` 非空。
2. v26 真机/模拟器「检查更新」→ 下载 → SHA-256 校验 → 调起安装器 → 覆盖安装成功，版本号变为 27。
3. 安装 27 后走查 5.3 的 1、2、4 三项（签到隐藏、指引页、402 弹窗并跳设置页）。

## 6. 任务拆分与顺序（每步以验证通过结束；不含 commit / push / 部署 / OTA）

| # | 任务 | 触达文件 | 完成标志 |
| --- | --- | --- | --- |
| T1 | 服务端配置与默认值 | `env.ts`、`.env.example`、`docker-compose.yml`、新增 `env.test.ts` | 新单测绿 |
| T2 | 预算纯函数与月度用量查询 | `quota.ts`、`usage/service.ts`、`quota.test.ts`、`usage/service.test.ts` | 新单测绿 |
| T3 | 闸门接预算 + 402 文案 | `aiAccess.ts`、`aiAccess.test.ts` | `aiAccess.test.ts` 全绿 |
| T4 | 签到关闭早退 | `service.ts`、`service.test.ts` | 0 值签到用例绿 |
| T5 | 服务端全量验证 | — | `npm run verify` 绿 |
| T6 | 客户端 AI 设置页隐藏签到与文案 | `AiSettingsScreen.kt`、`AiQuotaFormat.kt`、`AiSettingsViewModel.kt`、`AiQuotaFormatTest.kt` | 客户端单测绿 |
| T7 | 客户端 402 映射与弹窗 | `PlanErrors.kt`、`QuotaExhaustedDialog.kt`、`PlanInterviewViewModel.kt`、新增测试 | 客户端单测绿；`PlanInterviewViewModel.kt:546` 改走 `isQuotaExhausted()`；全仓无 `code == "AI_QUOTA_EXCEEDED"` 直判断 |
| T8 | API Key 指引页 + 入口 + 路由 + 版本号 27 | `ApiKeyGuideScreen.kt`、`ApiKeyGuide.kt`、`AppNav.kt`、`build.gradle.kts`、新增测试 | `gradlew.bat :app:testDebugUnitTest` 绿 + 模拟器走查 |
| T9 | 汇报方案执行结果，申请部署与发版批准 | — | 负责人批准后走第 4、5.4、5.5 节 |

## 7. 已确认的决策（2026-12-19 复核）

1. 代码默认值按「welcome 100 万 / checkin 0 / 月上限 2000 万」写死，env 可覆盖；生产最终数值部署时按可承受金额定。
2. `AI_OWNER_MONTHLY_TOKEN_LIMIT=0` 语义为「预算为 0，全站只允许 BYOK」，`.env.example` 注释里提醒别在生产误填 0。
3. 生产 `AI_QUOTA_ENABLED` 已为 `true`（12-09 部署当天打开并实测过 402），`AI_KEY_SECRET` 已配置；部署 `printenv` 时顺手再确认一次。
4. 生产 `.env` 可能显式写了 `AI_WELCOME_TOKENS=3000000` / `AI_CHECKIN_TOKENS=500000`，部署时直接改 `.env`，不能只靠代码默认值。
5. 实际挂 `aiAccessGate()` 的是 7 个路由（`generate`、`generate/jobs`、`interview`、`interview/compress`、`timetable`、`adjust`、`active/document`），比设计稿写的 6 个多 `/plans/interview/compress`，不影响实现。

## 8. 已知边界与风险

- **准硬上限**：上界 = 月度上限 + 并发在途请求/任务未 flush 的消耗 + 单次长生成超调；不做事中打断。若担心超调，把限额按「可承受额度 × 0.8」设定即可。
- **计量旁路失败**：`llm_usage` 落库失败按现有约定只 `console.warn`，此时预算会少计——与现有个人额度扣减同一风险等级，本期不改变。
- **月度边界**：固定北京时间（UTC+8），与 `getTodayTotalTokens` 一致；客户端传什么 `utcOffsetMinutes` 都不影响预算判定。
- **老版本**：v26 在签到关闭后会点出 403 中文提示、对 `AI_OWNER_BUDGET_EXHAUSTED` 直接显示服务端中文文案，均可用不透传；发 27 后界面收敛。
- **恢复签到**：改 `AI_CHECKIN_TOKENS` 为正值并重建容器，新客户端自动恢复签到模块，无需发版。