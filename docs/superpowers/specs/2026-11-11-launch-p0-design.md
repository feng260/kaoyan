# 研钟邀测上线前 P0 改造设计

日期：2026-11-11
状态：待产品负责人评审
范围：先小范围邀测（不上应用商店），HTTPS 就绪后再放真实用户

## 1. 背景与目标

研钟的功能链路已完整（计划生成、同步、番茄钟、提醒、资料、OTA），但按公开服务标准仍存在
安全、合规与成本三类硬伤。本设计只覆盖"邀测上线前必须完成"的 P0 改造，目标是：

1. 用户密码、token、同步数据、APK 不再经明文公网传输；
2. 首次使用有隐私同意门，隐私政策与实际数据流（第三方 LLM、邮件、备份）一致；
3. 账号可注册、可找回、可注销，注销后本地与服务端数据都被清除；
4. AI 用量持续可观测，异常消耗（当日 token 超阈值、并发生成过多）能及时告警；额度与收费在大范围上线时另行设计；
5. 生产数据有每日异地备份且可恢复，依赖无已知高危漏洞；
6. 以上全部通过可执行的验收清单后，才开放邀测。

## 2. 已确认决策

| 决策 | 选择 |
| --- | --- |
| 上线渠道 | 先小范围邀测，自有渠道分发 APK；商店上架另立项目 |
| 邀测时间 | 等 HTTPS 就绪后再放真实用户 |
| 域名/备案 | 目前无域名；立即购买并提交 ICP 备案（腾讯云，预计 2-4 周） |
| 密码找回 | 邮箱 + SMTP；注册必填并验证邮箱 |
| 备份存储 | 腾讯云 COS（与服务器同云），私有桶 + 服务端加密 |
| 邀请码 | 邀测期启用，静态码由服务端环境变量配置 |

## 3. 范围与非目标

### 3.1 本期范围

- 域名购买、ICP 备案、Caddy 自动 HTTPS、入口端口收敛、真实 IP 限流。
- App 首启隐私同意门、政策文本更新、注销清本地数据。
- 邮箱验证码注册、邀请码、邮箱验证码找回密码、SMTP 配置与降级策略。
- AI 用量告警：每日 token 超阈值邮件通知管理员，并发生成过多时记录告警日志；不拦截请求。
- MySQL 异地备份、恢复演练、日志轮转、资源上限、基础告警。
- 生产依赖升级、Node 运行时升级、镜像非 root。
- OTA 完整性加固（SHA 必填、签名校验、旧包清理）。

### 3.2 非目标

- 应用商店上架、APP 备案、软著、商店资质、渠道包审核。
- 商店"应用外更新"政策适配、学霸模式高危权限的商店声明。
- AI 用户额度、硬预算拦截、收费体系（大范围正式上线时设计）。
- access token 即时吊销（jti 黑名单）、生成任务持久化、优雅停机。
- Prisma `migrate deploy`、多实例/Redis 限流、token 本地加密、崩溃上报。
- targetSdk 35、无障碍、国际化、支付/会员。

以上保留在 P1/P2 清单，不阻塞邀测。

## 4. 总体路线

路线 A：外部备案与代码加固并行，HTTPS 作为邀测闸门。

| 阶段 | 时间 | 内容 | 出口条件 |
| --- | --- | --- | --- |
| 0 外部准备 | 第 0 天启动 | 买域名、ICP 备案、QQ 邮箱 SMTP 授权码、COS 桶与子账号、告警渠道、邀请码 | 备案受理、SMTP 可发信、COS 可写 |
| 1 代码加固 | 第 1-2 周 | 服务端账号/限流/用量告警/备份；App 同意门/邮箱流程/本地清理/OTA；依赖与镜像 | 全部单测、冒烟、APK release 构建通过 |
| 2 HTTPS 切换 | 备案通过后 1-2 天 | DNS、Caddy、端口收敛、真实 IP 验证、新 APK 分发、关闭 3000 | HTTPS/WS/登录/限流验收通过 |
| 3 邀测 | 切换后 | 发放邀请码，10-30 名用户，观察用量与错误 | 连续 7 天无 P0 故障 |

关键路径是 ICP 备案，代码工作应填满等待期，不做串行等待。

## 5. 设计

### 5.1 域名、HTTPS 与入口收敛

- 域名：`API_DOMAIN` 为部署参数，在腾讯云注册并完成实名，提交 ICP 备案；DNS 添加 A 记录指向
  `81.71.14.219`。
- 反向代理：主机安装 Caddy 2（systemd），监听 80/443，自动申请与续期证书；`deploy/Caddyfile.example`
  落为 `/etc/caddy/Caddyfile`，保持 `header_up X-Forwarded-For {remote_host}` 覆写客户端伪造链。
- 端口：`docker-compose.yml` 的 api 映射改为 `127.0.0.1:3000:3000`；腾讯云安全组只放行 80/443 与
  受限来源 IP 的 22，关闭 3000。Caddy 反代 `127.0.0.1:3000`。
- Koa：`TRUST_PROXY=true`，`app.proxy=true` 已生效（`src/app.ts:26`）；限流与审计取真实 IP 时统一用
  `env.trustProxy ? ctx.ip : socket.remoteAddress`，避免直连时伪造 XFF。
- 安全头：helmet 保持；验证通过后开 HSTS（`max-age=31536000`，不回退）。
- Caddy 访问日志开启轮转（单文件 10MB × 5），不记录请求体。
- WebSocket：Caddy 自动处理 Upgrade；App 与服务端同时改造鉴权头（见 5.4）。

切换顺序（不可颠倒）：

1. 备案通过 → DNS 生效 → Caddy 证书签发成功；
2. 用 `curl` 与浏览器验证 HTTPS、HTTP→HTTPS 跳转、`/healthz`、`/legal/privacy`、WebSocket；
3. 新 APK 通过人工分发给测试者安装（见 5.9，不走 HTTP OTA）；
4. 测试者确认登录、同步、WS、OTA 均正常；
5. 关闭安全组 3000 与 compose 端口绑定，外部验证 3000 不可达；
6. 观察 48 小时，保留"临时重开 3000"的回滚开关。

回滚：Caddy 故障时重开 3000 仅供旧 APK 应急，不恢复明文作为常态；修复后再次收敛。

### 5.2 限流与真实 IP

现有 `strictLimit` 是全局共享桶（5 次/15 分钟），上代理后所有用户共用 `127.0.0.1` 会全站互锁。
改造为分层桶，键使用真实 IP 与账号标识（用户名/邮箱做 SHA-256 后入键，避免日志泄露明文）：

| 接口 | 桶 |
| --- | --- |
| 登录 | 用户名+IP 5 次/15 分钟；单用户名 10 次/15 分钟；单 IP 30 次/15 分钟 |
| 注册 | 单 IP 10 次/小时；单邮箱 5 次/小时 |
| 发送邮箱验证码 | 单邮箱 3 次/小时；单 IP 10 次/小时；同一邮箱 60 秒冷却 |
| 找回密码提交 | 单邮箱 5 次/小时；单 IP 10 次/小时 |
| 刷新 token | 单 IP 60 次/15 分钟 |
| 普通 API / AI | 保持 60 次/分钟；5.5 只做用量告警，不拦截 |

实现：`rateLimit` 增加 `key(ctx)` 选项；保留内存实现（单实例），多实例时再换 Redis。
代理开启后必须用 `ctx.ip`；未开代理时用 socket 地址。

### 5.3 隐私合规与首启同意门

#### App 首启同意门

- 新增 `ConsentGate`，位于 `MainActivity` 内容树最外层，覆盖登录门、档案门、主界面。
- 同意前：
  - 不发起任何业务网络请求：`UpdateHost`、`StatusSyncClient`、`DataSyncer` 均不启动；
  - 不申请通知权限（`MainActivity.onCreate` 里的申请移到同意后、进入主界面时带说明申请一次）；
  - 只允许用户主动点击打开政策链接（浏览器访问 `https://API_DOMAIN/legal/privacy|terms`）。
- 本地记录 `consent_version`（DataStore，当前 `2026-11`）；版本变化时再次弹出。
- 同意后才启动同步：`YanZhongApp.onCreate` 的 `authState` 联动条件改为
  `loggedIn && consentAccepted`（`YanZhongApp.kt:54-64`）。
- 不同意：显示说明页，可退出 App；不写入任何同意标记。
- 已登录用户升级后首次接受新版政策时，App 在同意后调用 `POST /api/v1/account/consent { version }`
  记录服务端同意时间与版本；失败仅告警，下次启动补报。
- 服务端 `POLICY_VERSION` 与 App 内置 `CONSENT_VERSION` 必须一致，发布检查单逐项核对。

#### 政策文本

更新 `server/public/privacy.html` 与 `terms.html`：

- 删除"不会把数据传给我们之外的任何一方"的表述；
- 明示计划生成/课表识别会把备考档案、薄弱科目、课表图片发送给模型服务商 DeepSeek（仅用于生成，
  不用于训练；说明数据出境情况以服务商条款为准）；
- 明示邮箱地址与验证码邮件会交给 SMTP 服务商（邀测期 QQ 邮箱）；
- 明示备份存放在腾讯云 COS，私有桶、加密、保留 30 天；
- 补充保留期限、注销后删除范围、联系方式、AI 生成内容仅供参考的免责声明；
- `POLICY_VERSION` 升为 `2026-11`，生效日期取政策页实际上线日；`User` 增加
  `acceptedPolicyVersion` 记录注册时接受的版本。

#### 注销与本地数据

- 服务端注销已在事务内删除用户、计划、同步数据、复盘、设备与 refresh token（`account/service.ts:180-203`），
  本期无需改动。
- App 注销成功后除 `TokenStore.clearAll()` 外，必须：
  - 清除设置 DataStore 与 `files/updates`、头像缓存等本机文件；
  - 关闭并删除 Room 数据库 `yanzhong.db`（`YanZhongDatabase` 增加 `closeAndDelete(context)`，并将单例置空）；
  - 清空后重启进程（重开启动 Activity 后 `exitProcess(0)`），避免 `YanZhongApp.database` / `repository`
    继续持有已关闭的 Room 单例；重启后停在登录页，确保下一位使用者看不到上一位的学习数据。
- 退出登录保持现有语义（保留本机数据），文案明确"仅退出，不删除本机记录"。

### 5.4 账号体系

#### 注册

- 邮箱改为必填，注册分两步：
  1. `POST /api/v1/auth/email/code`，body `{ email, purpose: "register", inviteCode }`；
  2. `POST /api/v1/auth/register`，body 增加 `email`、`code`、`inviteCode`。
- 验证码：6 位数字，10 分钟有效，最多尝试 5 次，一次性；新码签发时作废旧码；只存
  `SHA-256(code + ":" + email + ":" + purpose + ":" + JWT_SECRET)`。
- 邀请码：服务端 `INVITE_CODES` 逗号分隔；非空时必须匹配（恒时比较），为空时仅开发环境放行；
  生产环境未配置时启动日志告警。邀测期发放 3 组静态码，按批次轮换。
- 注册成功：写 `emailVerifiedAt`、`acceptedPolicyVersion`，沿用现有协议同意时间戳。
- 邮箱统一小写归一化；长度 ≤255，zod `.email()` 校验。

#### 重新同意政策

- 新增 `POST /api/v1/account/consent`（requireAuth），body `{ version }`；版本必须等于服务端当前
  `POLICY_VERSION`，否则 409 `POLICY_VERSION_MISMATCH`；成功后更新 `acceptedPolicyVersion`、
  `privacyAcceptedAt`、`termsAcceptedAt`。

#### 找回密码（替换现有 token 链接）

- `POST /api/v1/auth/password/forgot`，body `{ email }`：无论账号是否存在都返回通用成功；
  仅当用户存在且邮箱匹配时发送验证码（purpose `reset`）。
- `POST /api/v1/auth/password/reset`，body `{ email, code, newPassword }`：校验验证码后改密，
  吊销该用户全部 refresh token。
- 删除自定义 scheme 重置链接、`PasswordResetBus/Host`、`MainActivity.handleDeepLink` 与 manifest 中
  对应 intent-filter（同时消除深链被抢注的风险）。
- SMTP 未配置时，发送验证码接口返回 503 `EMAIL_NOT_CONFIGURED`；生产启动日志告警。
- 任何日志都不得输出验证码、重置链接或密码；删除现有 `[password-reset]` 日志降级分支
  （`auth/service.ts:190-193`）。

#### SMTP

- 邀测期用 QQ 邮箱 SMTP：`smtp.qq.com:465`、SSL、授权码；`SMTP_FROM` 与 `SMTP_USER` 一致。
- `docker-compose.yml` 透传 `SMTP_HOST/PORT/SECURE/USER/PASS/FROM`（当前未注入，导致生产必然降级到日志）。
- 发信失败：记录脱敏错误与服务商响应码，不向调用方泄露账号是否存在；管理端告警。
- 量级上来或投递率不足时，切换腾讯云邮件推送/阿里云邮件推送（另立配置，不改接口）。

#### WebSocket 鉴权

- 服务端 `status/ws.ts` 改为从 `Authorization: Bearer` 头读取 token；兼容期内不再接受 URL query token。
- App `StatusSyncClient` 连接时加请求头；`Api.kt` 不再把 token 拼进 URL。
- 目的：Caddy 访问日志不落 token，代理链路不泄露凭证。

### 5.5 AI 用量观测与告警

本期不做用户额度、不做请求拦截、不做硬预算。保留现有 `LlmUsage` 计量与管理端展示，只增加异常告警，
为后续收费与额度设计积累真实用量。

#### 告警规则

| 触发条件 | 动作 |
| --- | --- |
| 全站当日 token 合计 ≥ `AI_ALERT_DAILY_TOKENS`（默认 8,000,000） | 向 `ALERT_EMAIL`（默认 `SMTP_FROM`）发一封告警邮件，每日最多一封 |
| 运行中的计划生成任务数 ≥ 4 | 写 `warn` 日志并在管理端用量页显示并发数，不拦截 |
| 单次生成任务的 token 消耗 ≥ `AI_ALERT_JOB_TOKENS`（默认 500,000） | 写 `warn` 日志，管理端可见 |

"每日"按 Asia/Shanghai 自然日计算；告警状态用进程内标记去重，进程重启后允许重复告警一次。

#### 实现

- 新增 `server/src/modules/usage/aiAlert.ts`：`checkDailyTokenAlert()` 查询当日 `LlmUsage.totalTokens`
  合计（走 `createdAt` 索引），超过阈值且当日未告警时通过现有 SMTP 配置发信；查询频率在进程内
  限制为每 5 分钟最多一次，发信失败只记录日志。
- `aiUsageMeter()` 在请求结束后调用一次检查；生成任务完成时也调用一次，避免长任务期间无请求时漏报。
- 管理端用量页增加"今日 token 合计 / 运行中生成任务数"两个只读指标；数据来自现有 `LlmUsage`
  与 `GenerationJobStore`，不新增表。
- App 不新增任何额度提示；服务端不会因用量返回 429/503。
- 模型服务商侧作为最后一道保险：DeepSeek 账户设置低余额与消费提醒，API key 仅用于生产环境。

**明确风险：** 邀测期若邀请码泄露或用户恶意使用，可能快速消耗模型余额；本期依靠邀请码范围、
每日告警与模型服务商余额告警发现和处理，不做自动拦截。大范围上线前必须补上额度与收费。

### 5.6 数据模型变更

```prisma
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

`User` 增加：

- `emailVerifiedAt DateTime?`：新注册写当前时间；存量用户为空，不影响登录。找回密码时能收到该邮箱的
  验证码即可重置；没有邮箱的存量账号由负责人手动处理。
- `acceptedPolicyVersion String? @db.VarChar(16)`：注册时写入服务端当前政策版本。

部署仍沿用 `prisma db push`（本期不切 migrate），上线前先执行数据库备份；只新增可空列与新表，
无破坏性变更。

### 5.7 备份、日志与告警

#### 备份

- `scripts/backup-mysql.sh`：
  - 密码通过 `MYSQL_PWD` 或容器环境读取，不出现在命令行；
  - `mysqldump --single-transaction --routines --triggers --events`，gzip，生成 SHA-256；
  - 本地保留 14 天；
  - 通过 rclone（S3 兼容，provider TencentCOS）上传到私有桶 `COS_BUCKET/yanzhong-backup/mysql/YYYY/MM/DD/`；
  - 远端生命周期 30 天；桶开启服务端加密；
  - 失败退出非 0，成功 ping `HEALTHCHECK_BACKUP_URL`（死信告警）。
- systemd timer 每日 04:00 Asia/Shanghai 执行；日志进 journald。
- 每月用 `restore-mysql-drill.sh` 恢复到临时库，校验行数与关键表，保留演练记录。
- `releases` 卷每月打包上传一次；签名 keystore 与口令由负责人离线备份（丢失将导致 OTA 无法覆盖安装）。

#### 日志与资源

- compose 增加 `logging: json-file max-size: 10m, max-file: 3`；
- api 与 mysql 各限制 768m 内存，主机加 2G swap，给系统留余量；
- `/healthz` 改为执行 `SELECT 1`：成功 200 `{ok:true}`，数据库不可用 503 `{ok:false}`，不暴露细节；
- 腾讯云云监控开启 CPU/内存/磁盘/443 端口告警；备份死信与 API 存活用 Healthchecks.io（只发心跳，不带数据）。

### 5.8 依赖与运行时加固

- `npm audit --omit=dev` 目标 0 high/critical；升级 nodemailer、zod、prisma、qs 到修复版本，
  破坏性变更以 `npm run verify` 与冒烟为准。
- Dockerfile 基础镜像升 `node:24-alpine`；创建非 root 用户并 `USER node`；工作目录归属该用户。
- 本期保留启动时 `prisma db push`（先备份），镜像体积优化与 `migrate deploy` 列入 P1。
- `.env.example` 补齐新增变量；compose 透传 SMTP、AI 告警阈值、TRUST_PROXY。

### 5.9 OTA 加固与版本过渡

- 服务端始终返回非空 `sha256`；App 校验为空即拒绝安装。
- App 下载完成后校验 APK 签名证书与当前已安装应用一致（`PackageManager.getPackageArchiveInfo` +
  `GET_SIGNING_CERTIFICATES`），不一致拒绝。
- 下载前清空 `files/updates` 旧包；仅允许 HTTPS 下载地址（切换后）。
- 版本：`versionCode 11`、`versionName 1.0.0-beta1`；后续每个邀测包递增。
- 过渡：旧包（m10）只认 IP HTTP，不能用于 HTTPS OTA。切换前由人工把 m11 安装包发给测试者覆盖安装，
  确认后关闭 3000；关闭后未升级的旧包不可用（邀测范围可控，提前通知）。
- 商店渠道包未来需要按 installer 关闭 OTA；本期不做。

### 5.10 App 网络与配置

- `Api.kt` 的 `DEFAULT_SERVER_URL` 改为 `https://API_DOMAIN`；`TokenStore.SERVER_CONFIG_VERSION` 升到 2，
  使旧设备保存的局域网/HTTP 地址失效并回落到新默认地址。
- `res/xml/network_security_config.xml` 删除 `81.71.14.219` 明文例外；主 manifest 不开启
  `usesCleartextTraffic`；`src/debug/AndroidManifest.xml` 保留明文供本地联调。
- Manifest：`android:allowBackup="false"`，并配置 `dataExtractionRules`/`fullBackupContent` 排除全部应用数据，
  避免系统云备份带走 DataStore 中的 token 与本地学习数据。
- 通知权限：同意隐私门后，首次进入主界面时用说明弹窗申请一次；拒绝后不再主动重复申请。
- 邀请码与邮箱验证码 UI：注册页增加邮箱、验证码输入与"获取验证码"（60 秒倒计时）、邀请码；
  找回页改为邮箱 + 验证码 + 新密码。

## 6. 验收标准

### 6.1 传输与入口

- `curl -I https://API_DOMAIN/healthz` 返回 200；TLS 1.2/1.3 可握手；HTTP 自动 308 到 HTTPS。
- 外部 `nc -vz 81.71.14.219 3000` 失败；安全组仅 22/80/443。
- 伪造 `X-Forwarded-For` 直连 3000 不可达；经 Caddy 的请求限流键为真实客户端 IP。
- App 登录、同步、WebSocket、计划生成长请求在 HTTPS 下全部通过。
- APK 内不存在 `http://81.71.14.219` 与明文例外配置。

### 6.2 隐私与账号

- 全新安装首次启动只显示同意门；同意前服务端访问日志无该设备请求（政策链接除外）。
- 同意后重新启动不再弹出；政策版本号变化时再次弹出。
- 已登录用户升级后接受新版政策，服务端 `acceptedPolicyVersion` 更新为 `2026-11`；断网接受时下次启动补报。
- 服务端 `POLICY_VERSION` 与 APK 内置 `CONSENT_VERSION` 一致。
- 注册必须填写邮箱、验证码、邀请码；错误/过期/超次数验证码被拒绝；邮箱重复返回 409。
- 找回密码全流程可用；重置后旧 refresh token 全部失效。
- 注销后：服务端相关表无该用户数据；本机 `yanzhong.db` 不存在；App 回到登录页；同用户名可重新注册。
- 日志中检索不到验证码、重置 token、密码、完整邮箱。
- 隐私政策明确列出 DeepSeek、SMTP 服务商、COS 备份三类第三方处理。

### 6.3 AI 用量告警

- 正常使用下 AI 请求从不因用量被拒绝：对话、面谈、调整、识图、计划生成均无 429/503 额度类响应。
- 测试环境将 `AI_ALERT_DAILY_TOKENS` 调低后，当日合计越线时管理员收到且仅收到一封告警邮件；同日再次越线不重发。
- 运行中计划生成任务达到 4 个时出现 `warn` 日志，管理端用量页并发数同步可见，请求不中断。
- 单次生成任务 token 超过 `AI_ALERT_JOB_TOKENS` 时出现 `warn` 日志。
- 管理端用量页的全站/按用户/按功能 token 数与 `llm_usage` 表聚合一致。
- 2G 内存下 3 个并发生成任务不触发 OOM，CPU/内存曲线可观测。

### 6.4 备份与运维

- 备份脚本成功产出本地 gz + SHA-256，并在 COS 对应日期路径可见；校验和一致。
- 恢复到临时库后，关键表行数与生产备份时点一致，应用可启动并登录测试账号。
- 人为制造上传失败时，死信告警可达；日志轮转与内存限制生效。
- `npm audit --omit=dev` 无 high/critical；`npm run verify` 通过。
- Release APK 可覆盖安装 m10（签名一致），OTA 校验能拒绝被篡改的包与错误签名的包。

## 7. 测试策略

- 服务端单测：验证码生成/过期/次数/一次性、邀请码校验、限流键、告警阈值与当日去重、注销级联。
- 服务端集成冒烟（测试账号，凭证走环境变量，不入库）：注册→登录→找回→重置→注销；AI 请求无额度拒绝；
  运行中任务计数与告警日志；`/healthz` 深检。
- App：全新安装同意门（断网验证无请求）、注册验证码、找回、注销本地清理、OTA 篡改拒绝。
- 基础设施：Caddy 配置校验、证书续期演练、备份恢复演练、限流绕过测试（伪造 XFF、NAT 多用户）。
- 发布前统一执行：服务端 `npm run verify`；App `gradlew.bat :app:assembleRelease` + 真机安装冒烟。

## 8. 风险与对策

| 风险 | 对策 |
| --- | --- |
| ICP 备案超期 | 第 0 天启动；代码工作并行；邀测日期以备案通过为准 |
| QQ 邮箱 SMTP 日限额/进垃圾箱 | 邀测量小可控；提示查收垃圾箱；投递失败告警；后续换邮件推送服务 |
| 存量测试账号无邮箱 | 不影响登录；需要找回时由负责人手动重置或重新注册 |
| 旧 APK 只认 HTTP | 切换前人工分发 m11；关闭 3000 前逐一确认 |
| 邀请码泄露或恶意刷量烧掉模型余额 | 邀请码按批次轮换；每日 token 告警 + 模型服务商低余额提醒；硬额度与收费在大范围上线前补齐 |
| 代理后限流失效或误锁 | 分层桶 + 真实 IP；上线前用 NAT/伪造 XFF 场景验收 |
| COS 凭证泄露 | 子账号仅限单桶写/读；密钥只放服务器 `.env`（600）；不进仓库与日志 |
| 数据库变更 | 部署前备份；只加可空列与新表；失败可回滚镜像 |

## 9. 变更文件地图（实现阶段参考）

服务端：`prisma/schema.prisma`、`src/modules/auth/{routes,service}.ts`、新增验证码模块、
`src/middlewares/ratelimit.ts`、新增 `src/modules/usage/aiAlert.ts`、`src/modules/usage/routes.ts`、
`src/modules/planning/{routes,service,generationJobs}.ts`、
`src/modules/status/ws.ts`、`src/shared/health.ts`、`src/config/env.ts`、`public/{privacy,terms,admin}.html`、
`Dockerfile`、`docker-compose.yml`、`.env.example`、`scripts/{backup-mysql,restore-mysql-drill}.sh`、
`deploy/Caddyfile.example`、新增 systemd unit/timer。

App：`MainActivity.kt`、`YanZhongApp.kt`、新增同意门、`ui/auth/{LoginScreen,LoginViewModel}.kt`、
`data/remote/{Api,TokenStore,AppUpdater,StatusSyncClient}.kt`、`ui/mine/MineViewModel.kt`、
`data/db/YanZhongDatabase.kt`、`AndroidManifest.xml`、`res/xml/network_security_config.xml`、
`app/build.gradle.kts`。

## 10. 后续 P1（本设计不实现）

- token 即时吊销、WebSocket Origin/消息限流、admin token 恒时比较与审计。
- AI 用户额度、硬预算拦截、收费/会员体系（大范围正式上线前设计）。
- 生成任务持久化、优雅停机、定时清理（验证码、旧 APK、用量表）。
- `prisma migrate deploy`、镜像瘦身、CI、崩溃上报、精确闹钟适配、targetSdk 35。
- 退出登录"清除本机数据"选项、token 本地加密、数据导出补齐调整历史与用量。
- 商店上架所需的 APP 备案、软著、渠道包策略与高危权限声明。
