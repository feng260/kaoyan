# 「找大模型、拿 API Key」站内教程升级 可行性方案

日期：2026-12-19（2026-12-23 更新：已实施）
状态：已确认并实施（`1.0.0-beta17` / `versionCode 28`）
现状基线：`1.0.0-beta16` / `versionCode 27`（提交 `73f038a` 已包含 v1 版「如何获取 API Key」指引页）

实施结果（2026-12-23）：

- 已完成：`providers.ts` 预设模型名、`verify.ts` 报错文案、`ApiKeyGuide` / `ApiKeyGuideScreen` v2、5 个触点、路由 `focus` 参数、单测与版本号。
- 模拟器走查（Pixel_6a，debug 包）通过：获取教程入口、选厂商弹窗入口、分厂商折叠卡、`focus=deepseek` 定位、保存失败横幅 → FAQ 定位、FAQ 展开、「去官网」拉起浏览器。走查中顺手修了 3 处：选厂商弹窗教程入口移到列表上方（原在 8 项列表下方会被折叠隐藏）、保存失败后自动滚回顶部让错误横幅可见、`focus` 滚动留 28dp 顶距避免标题被状态栏裁切。
- 未执行：真实 Key 逐家「测试并保存」实测（无可用 Key）；生产服务端未部署本次 server 改动。

关联代码：

- 客户端：`YanZhong/app/src/main/java/com/yanzhong/app/ui/ai/ApiKeyGuide.kt`、`ApiKeyGuideScreen.kt`、`AiSettingsScreen.kt`、`QuotaExhaustedDialog.kt`、`ui/plan/PlanErrors.kt`
- 服务端：`server/src/modules/ai/providers.ts`、`verify.ts`
- 测试：`YanZhong/app/src/test/java/com/yanzhong/app/ui/ai/ApiKeyGuideTest.kt`、`server/src/modules/ai/providers.test.ts`

## 0. 结论

1. **可行、成本低、建议做。** 在现有「如何获取 API Key」页基础上，扩成「选平台 → 通用步骤 → 分厂商步骤 → 常见报错」的站内教程，并把入口铺到用户真正卡住的地方。纯客户端静态内容 + 现有 Compose 组件，**不新增后端接口、不改数据库、不引 WebView 和新依赖**，预计 **3.5–4 人日**（含逐个核对与模拟器走查）。
2. **先修一个硬伤，再谈教程。** 当前 `providers.ts` 的厂商预设模型名，按 2026-12-19 各家官方文档核对**基本都已过时**（见 3.5）。用户照教程拿到 Key，点「测试并保存」会因为模型不存在直接失败——比没有教程更劝退。所以第 0 步必须是逐家实测并修正预设（只改数据文件，不动接口契约）。
3. **范围建议**：第一期只做「站内教程 v2 + 5 个入口触点 + 预设模型名修正」；官网教程文章、服务端下发教程内容列为可选后续。

## 1. 现状盘点

### 1.1 已经有的（beta16）

| 位置 | 现状 |
| --- | --- |
| `AiSettingsScreen` → 自带 API Key 卡片 | 选厂商自动填 `baseUrl` + 第一个推荐模型；填 Key 点「测试并保存」（服务端 `verifyByokKey` 试调一次 `/chat/completions`） |
| 卡片下方 | `TextAction("如何获取 API Key")`，仅 `byokAvailable == true` 时显示，点进 `Routes.API_KEY_GUIDE` |
| `ApiKeyGuideScreen` | 静态一页：3 步通用步骤 + 7 家厂商行（名称、一行 note、「去官网」外链）+ 底部免责声明 |
| `QuotaExhaustedDialog` | 额度用完（402 `AI_QUOTA_EXCEEDED` / `AI_OWNER_BUDGET_EXHAUSTED`）统一弹窗：「去填 API Key」→ AI 设置页 |
| 服务端 `providers.ts` | 7 家预设 + 自定义：deepseek / volcengine / zhipu / siliconflow / dashscope / moonshot / openai / custom |

### 1.2 用户还会卡在哪（按纯小白视角）

1. **不知道选哪家**：7 家平铺，没有「先选谁 / 要不要花钱 / 要不要实名 / 要不要充值」的信息。
2. **进了官网找不到地方**：各家菜单叫法不同（API keys / API 密钥 / API Key 管理 / API-KEY）；百炼分地域、Key 还分三种前缀；方舟模型栏可填 Model ID 或接入点 `ep-xxx`——现在每家只有一行 note，不够照着做。
3. **不敢动手**：不知道免费还是收费、会不会乱扣费、要不要身份证、手机能不能弄。
4. **保存失败不知道怎么改**：常见 401（Key 无效/复制错）、400（模型名不对）、402/403（余额不足/未实名/免费额度用完）、超时（地址不对）；现在只展示原始 `接口返回 400: ...`。
5. **入口藏得深**：新手路径是「我的 → AI 设置」→ 往下滚 → 卡片底部小字；额度用完弹窗只到设置页，还要自己再找教程。
6. **服务端预设的模型名已过时**（见 3.5）：即使拿到正确 Key 也大概率保存失败。

## 2. 网上调研：主流平台怎么拿 Key（核对日期 2026-12-19）

> 价格 / 额度 / 模型名各厂商随时改。下表只作方向；正式文案只写「以官网为准」，不写死具体金额，不放邀请码或返利链接。

| 平台 | 门槛与花费 | 免费额度（以官网为准） | 拿 Key 的路径（控制台） | 官方当前模型名示例 | App 现预设 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| DeepSeek | 手机号注册；**按量付费，需先充值**，无永久免费档 | 无 | platform.deepseek.com → 充值 → API keys → 创建 | `deepseek-flash`、`deepseek-v4-pro` | `deepseek-chat`、`deepseek-reasoner` | 过时 |
| 智谱 | 注册 + 按平台要求实名；按量计费 | 以开放平台价格/活动页为准 | open.bigmodel.cn → API Keys → 新建 | `glm-5.4`、`glm-5.3-flash` | `glm-4-flash`、`glm-4-plus` | 过时 |
| 硅基流动 | 注册 + 实名认证 | 9B 及以下部分开源模型免费；新用户代金券/额度以活动页为准 | cloud.siliconflow.cn → API 密钥 → 新建（2026-12-09 起为新版 Key，旧版 2027-01-01 失效） | 以模型广场实查为准（DeepSeek-V4 系付费 / 小模型免费） | `deepseek-ai/DeepSeek-V3` | 待核对 |
| 阿里云百炼（通义千问） | 阿里云账号 + 首次开通百炼；建议开启「免费额度用完即停」 | 华北2（北京）每模型 100 万 tokens，90 天，自动发放 | bailian.console.aliyun.com → API Key → 创建（认准 `sk-` 开头，别选 `sk-sp-` / `sk-ws-`） | `qwen-plus`、`qwen-flash`、`qwen3.8-flash`、`qwen3.7-plus` | `qwen-plus`、`qwen-turbo` | `qwen-turbo` 已不在当前列表 |
| 火山方舟（豆包） | 火山引擎账号 + 实名认证 + 开通模型 | 新用户各模型有免费推理额度；可开「安心体验模式」防扣费 | console.volcengine.com/ark → API Key 管理 → 创建；模型栏快速验证可填 Model ID | `doubao-seed-2-2-turbo-261215` 等 | `doubao-1-5-pro-32k-250115` | 过时 |
| Kimi | 注册；少量充值 / 新用户优惠以官网为准 | 以官网为准 | platform.kimi.com（原 platform.moonshot.cn）→ API Keys → 新建；国内 base_url `https://api.moonshot.cn/v1` | `kimi-k3.1-pro` | `moonshot-v1-8k` | 过时 |
| OpenAI | 需海外手机号 / 支付方式 | — | platform.openai.com → API keys | 本次未核对 | `gpt-4o-mini` | 置底，不推荐国内小白 |

**给小白的方向性推荐**（写进教程顶部，不写死价格）：

- 想 0 元先跑通：智谱 / 硅基流动看有没有免费模型；阿里云百炼新用户每模型送 100 万 tokens（90 天），拿到后第一件事是开「用完即停」。
- 愿意花几块钱、想省心：DeepSeek（充一点就能用很久）。按 App 自己的估算口径，一次全程计划生成约 50 万 tokens，DeepSeek 折合通常在几块钱以内（估算，以官网价格为准）。
- 想用豆包：火山方舟（步骤稍多：实名 + 开通模型 + 模型 ID / 接入点）。
- OpenAI 放最后并标「需海外支付方式」。

## 3. 方案设计

### 3.1 教程页 v2（`ApiKeyGuideScreen`）

一页到底、可折叠，信息层级：**选哪家 → 通用四步 → 分厂商步骤 → 常见问题 → 安全提醒**。

1. **「30 秒选一家」**：3 条推荐（0 元先试 / 花几块钱 / 豆包），每条一句话。
2. **通用四步**（保留现有三步并补一步）：
   1. 点下面任意一家「去官网」，用手机浏览器打开（有账号直接登录，没有就手机号注册）。
   2. 按提示完成实名认证；需要充值的先充一点（几块到几十块都行）。
   3. 在控制台找到「API Keys / API 密钥 / API Key 管理」→ 点新建 / 创建 → 复制 `sk-` 开头的那串（**多数只完整显示一次**，先粘到备忘录）。
   4. 回日拱：我的 → AI 设置 → 自带 API Key → 选刚才那家（会自动填好接口地址和模型）→ 粘贴 Key → 点「测试并保存」，看到「已验证」就成了。
3. **分厂商卡片（点一行展开）**：每家有
   - 标题行：名称 + 2~3 个标签（如「按量付费」「需实名」「有免费额度」「需海外支付」）
   - 一句话：适合谁
   - 4~6 条该厂商专属步骤（带真实菜单名）
   - 「避坑」1~3 条（百炼的地域与 Key 前缀、硅基的旧 Key 到期、方舟的 Model ID / 接入点、Key 只显示一次）
   - 「去官网」主按钮 + 「官方文档」文字按钮
4. **常见问题（8 条，折叠）**：见 3.4。
5. **底部**：核对日期（「信息核对至 2026-12-19，价格 / 额度 / 模型名以官网为准」）+ 安全提醒（别把 Key 发给别人、别截图晒群；怀疑泄露去官网删掉重建）。

### 3.2 软件里的 5 个触点

| # | 位置 | 现在 | 改成 | 优先级 |
| --- | --- | --- | --- | --- |
| 1 | `AiSettingsScreen` → 「自带 API Key」区 | 入口在卡片底部小字 | ①「自带 API Key」标题行右侧加「获取教程」；②卡片内厂商字段下方空态文案改「不知道选哪家？看教程与费用说明」→ 教程页（`focus=choose`）。`byokAvailable=false` 时维持隐藏（现状合理） | P0 |
| 2 | 选厂商的 `AppSheet` 底部 | 无 | 加一行「不知道选哪家？看各平台费用与门槛」→ 教程页（`focus=choose`） | P0 |
| 3 | `QuotaExhaustedDialog` | 只有「去填 API Key / 稍后再说」 | 新增可选 `onOpenGuide`：正文下加可点文字「不会弄？看获取教程」→ 直达教程页；`onGoSettings == null`（Onboarding 不在 NavHost 内）时维持文案指路「我的 → AI 设置 → 如何获取 API Key」 | P1 |
| 4 | AI 设置页保存失败 | 顶部错误横幅一行原文 | 错误横幅下加 `TextAction("保存失败？看常见原因")` → 教程页 FAQ 段（`focus=faq`） | P1 |
| 5 | 教程页内部 | 只有各家「去官网」 | 每家加「官方文档」；OpenAI 置底并标注「需海外支付方式」；外链继续走 `openExternalUrl`（系统浏览器，失败 Toast 带地址） | P0 |

路由改造：`Routes.API_KEY_GUIDE` 支持可选参数（如 `api_key_guide?focus=choose|faq|deepseek`），`AppNav` 解析后传给 `ApiKeyGuideScreen(focus = ...)`，页面滚动 / 展开到对应位置。`deepPage` 判定保持不变。

### 3.3 技术实现（工作量很小）

- **数据结构**（`ApiKeyGuide.kt`）：

  ```kotlin
  data class ApiKeyGuideStep(val title: String, val detail: String)

  data class ApiKeyGuideProvider(
      val id: String,                           // 与 server providers.ts 的 id 一一对应
      val name: String,
      val url: String,                          // 去官网
      val note: String = "",                    // 保留旧字段，卡片副标题复用
      val docsUrl: String = "",                 // 官方文档
      val tags: List<String> = emptyList(),     // 按量付费 / 需实名 / 有免费额度 / 需海外支付
      val summary: String = "",                 // 一句话适合谁
      val steps: List<ApiKeyGuideStep> = emptyList(),
      val pitfalls: List<String> = emptyList()
  )

  data class ApiKeyFaq(val question: String, val answer: String)
  ```

  新增 `chooseHints: List<String>`、`faqs: List<ApiKeyFaq>`、`SAFETY_TIP`、`VERIFIED_AT = "2026-12-19"`。
- **页面**：沿用 `SubPageHeader` + `AppCard` + `SectionHeader` + `TextAction`；折叠用 `rememberSaveable` 记录展开的 providerId；不引第三方库、不引 WebView。
- **数据单一来源**：教程文案在 `ApiKeyGuide.kt`（离线可看，不依赖接口）；「自动填充的 baseUrl / 模型名」仍在 `providers.ts`（`/ai/config` 返回），两边靠 `id` 对齐。**不改 `/ai/config` 响应结构。**
- **防漂移测试**（`ApiKeyGuideTest.kt`）：id 不重复且等于约定集合 `{deepseek, zhipu, siliconflow, dashscope, volcengine, moonshot, openai}`；所有 `url` / `docsUrl` 以 `https://` 开头；每家 `steps` ≥ 3 条、`tags` / `summary` 非空；`openai` 必须排最后且带「海外支付」；FAQ ≥ 6 条。`providers.ts` 与 `ApiKeyGuide.kt` 头注释互指（已有）。
- **服务端顺手做（P1，可选）**：`verify.ts` 错误文案更「人话」——401/403 已有「密钥无效或已过期」；把 402/429 映射为「账户余额不足或免费额度用完」、404 或含 model 的 400 映射为「模型名可能不对，请重新选择厂商」、网络错误保留「检查接口地址」；原始脱敏 detail 保留在末尾。前端在 `BYOK_VERIFY_FAILED` 时展示「看常见原因」链接。
- **版本**：跟随下一次发版，`versionCode 28` / `1.0.0-beta17`（当前 27 / beta16）。

### 3.4 内容样例（可直接落进代码）

**分厂商卡片示例（DeepSeek）**

- 标签：`按量付费` `需实名` `无免费额度`
- 一句话：愿意花几块钱、想要稳定省心的首选。
- 步骤：
  1. 点「去官网」打开 DeepSeek 开放平台（platform.deepseek.com），手机号或微信登录。
  2. 左侧点「充值」，用微信 / 支付宝充一点（例如 10 元起，按量扣费）。
  3. 左侧点「API keys」→「创建 API key」→ 起个名字 → 复制 `sk-` 开头的那串（只完整显示一次）。
  4. 回日拱：AI 设置 → 自带 API Key → 厂商选「DeepSeek」→ 粘贴 Key →「测试并保存」。
- 避坑：账户余额为 0 时接口会报 402；Key 忘了只能重新创建一个再删掉旧的；不要把 Key 发给别人。

**常见问题（FAQ）草稿**

| 问题 | 回答 |
| --- | --- |
| 提示「密钥无效或已过期」（401/403） | 检查是否复制完整、前后有没有空格、是不是把 Key 删了；百炼要选 `sk-` 开头的通用 Key，不要用 `sk-sp-` / `sk-ws-`。还不行就去官网重新建一个。 |
| 提示「接口返回 400 / model not found」 | 模型名不对。回到「厂商」下拉重新选一次（会自动填回推荐模型），别自己改模型名。 |
| 提示「接口返回 402 / 403」 | 账户余额不足 / 免费额度用完 / 还没实名认证。去官网充值、实名，或换一家有免费额度的。 |
| 提示「连接超时 / 连接失败」 | 接口地址不对：选厂商后会自动填，不要手改；自己填必须 `https://` 开头，且不要写到 `/chat/completions`。 |
| Key 只显示一次，忘了怎么办？ | 去官网删掉旧的，重新创建一个，再回日拱更新。 |
| 要花多少钱？会不会乱扣费？ | 按用量（token）计费。一次全程计划生成约 50 万 tokens，通常几块钱以内（估算，以官网价格为准）。怕扣费可在百炼 / 方舟控制台开启「用完即停 / 安心体验」；日拱这边只有你点生成才会调用。 |
| 要不要实名？要身份证吗？ | 多数国内平台首次使用需要实名（手机号 + 身份证 / 人脸）；具体以平台提示为准。 |
| 会不会泄露我的 Key？ | 日拱把 Key 加密存在服务器且只显示末四位；不要截图晒群，怀疑泄露去官网删除重建。 |

### 3.5 必须先做的预设模型名核对清单（P0）

依据 2026-12-19 各家官方文档 / 公告，`server/src/modules/ai/providers.ts` 建议改成（**每一项都要用真实 Key 点一次「测试并保存」实测**；思考型模型对 `verifyByokKey` 的 `max_tokens: 1` 是否兼容也要实测）：

| provider id | 现预设模型 | 2026-12-19 官方口径 | 建议改为（待实测） |
| --- | --- | --- | --- |
| deepseek | `deepseek-chat`、`deepseek-reasoner` | 官方「首次调用 API」给的是 `deepseek-flash`、`deepseek-v4-pro` | `deepseek-flash`、`deepseek-v4-pro` |
| zhipu | `glm-4-flash`、`glm-4-plus` | 官方快速开始 / 定价页为 `glm-5.4`、`glm-5.3-flash` | `glm-5.4`、`glm-5.3-flash` |
| siliconflow | `deepseek-ai/DeepSeek-V3` | 在售为 DeepSeek-V4 系 / GLM-5.3 等；免费档为 9B 及以下模型 | 以模型广场实查为准（建议一个免费小模型兜底 + 一个付费主模型） |
| dashscope | `qwen-plus`、`qwen-turbo` | 当前列表含 `qwen-plus`、`qwen-flash`、`qwen3.8-flash`、`qwen3.7-plus`；`qwen-turbo` 不在列表 | `qwen3.7-plus`、`qwen3.8-flash`（或 `qwen-plus` 保底） |
| volcengine | `doubao-1-5-pro-32k-250115` | 官方公告 / 文档示例 `doubao-seed-2-2-turbo-261215`；模型栏可直接填 Model ID | `doubao-seed-2-2-turbo-261215` |
| moonshot | `moonshot-v1-8k` | 官方快速开始示例 `kimi-k3.1-pro`（base_url `https://api.moonshot.cn/v1`） | `kimi-k3.1-pro` |
| openai | `gpt-4o-mini` | 本次未核对（需海外支付，非重点） | 保持或实测后更新 |

> 只改 `providers.ts` 的 `models` 数组（必要时顺带 baseUrl / 去留厂商）；`providers.test.ts` 已有 https + models 非空校验；改完跑 `npm run verify`，并用测试账号逐家验证「测试并保存」通过。**这一步不做，教程页写得再好也白搭。**

## 4. 工作量与排期

| 阶段 | 内容 | 预估 |
| --- | --- | --- |
| P0 | 逐家核对链接 / 模型名 + 修正 `providers.ts` + 实测保存 | 0.5 人日 |
| P1 | `ApiKeyGuide.kt` 扩数据（分厂商步骤 / 标签 / 避坑 + FAQ + 选平台提示） | 1 人日 |
| P2 | `ApiKeyGuideScreen.kt` 改版（折叠卡片 + FAQ + 锚点） | 1 人日 |
| P3 | 5 个触点（设置页入口 / 选厂商 sheet / 额度弹窗 / 保存失败 / Onboarding 指路） | 0.5–1 人日 |
| P4 | 单测 + 模拟器走查 + 版本号 28 / beta17 | 0.5 人日 |
| 合计 | | **3.5–4 人日** |

可选后续（不建议放第一期）：官网 `website/` 加一篇「API Key 获取教程」静态页引流；或把教程内容改由服务端下发（改一次不用发版，但要加接口 + 契约测试，目前收益不大）。

## 5. 风险与边界

- **政策 / 模型名随时变**：集中在一处数据 + 标注核对日期 + 不写具体价格（只写定性标签）+ 底部免责；每次发版顺手核对链接是否可打开。
- **官方额度 / 免费政策不稳定**：只用「以官网为准」表述，不承诺「永久免费」；不写邀请码 / 返利链接，不链第三方营销站（只链官方文档）。
- **不引导绕过实名 / 支付**：OpenAI 等需海外支付方式的放最后并明确标注。
- **合规与安全**：继续走服务端加密存 Key（现状），教程里不收集任何 Key；提示用户不要把 Key 发到群里或截图。
- **不做的**：不做自动注册、不做 WebView 内嵌、不做第三方教程页抓取。

## 6. 验收标准

1. 无基础用户只看 App 内教程，能在 5 分钟内选一家拿到 Key，回到 AI 设置「测试并保存」显示已验证。
2. 7 家「去官网」「官方文档」链接在核对日可打开；OpenAI 置底并带「需海外支付」。
3. 5 个触点全部可达教程页 / FAQ；`byokAvailable=false` 时维持隐藏入口。
4. 额度用完弹窗能直达教程；保存失败时能一键跳到 FAQ。
5. 客户端单测绿；服务端 `npm run verify` 绿；模拟器走查通过。
6. 修正后的预设，至少 DeepSeek / 智谱 / 硅基流动 / 百炼 / 方舟 / Kimi 六家用真实 Key 实测「测试并保存」通过（没有真实 Key 的写「未实测」）。

## 7. 待拍板

1. 先修 `providers.ts` 预设模型名 → 建议：做，作为第 0 步（只改数据，不动接口）。
2. 教程采用「客户端静态数据」→ 建议：是；服务端下发以后有需要再说。
3. 是否顺带改 `verify.ts` 的报错文案 → 建议：做（半天内），体验提升大。
4. 是否在官网加教程文章 → 建议：第一期不做。

## 8. 主要参考来源（2026-12-19 核对）

- DeepSeek 首次调用 API / 模型名：https://api-docs.deepseek.com/zh-cn/ ；Key 页面：https://platform.deepseek.com/api_keys ；费用说明（第三方）：https://apifox.com/apiskills/how-to-use-deepseek-v4-1-flash-for-free-cn/ 、http://news.qq.com/rain/a/20261117A09ZRI00
- 智谱快速开始：https://docs.bigmodel.cn/cn/guide/start/quick-start ；定价：https://docs.bigmodel.cn/cn/guide/start/pricing
- 硅基流动快速上手：https://docs.siliconflow.cn/docs/userguide/quickstart ；实名与 Key 变更：https://docs.siliconflow.cn/docs/usercases/use-siliconcloud-in-cube-agent
- 阿里云百炼免费额度与 Key：https://developer.aliyun.com/article/1791426 、https://developer.aliyun.com/article/1798509 、https://developer.aliyun.com/article/1789323 ；当前模型列表：https://help.aliyun.com/en/model-studio/openai-compatible-batch-chat
- 火山方舟 API Key：https://ark.volcengine.com/region:cn-beijing/docs/api-key ；免费额度：https://ark.volcengine.com/region:cn-beijing/docs/free-inference-quota ；Model ID / Endpoint 说明：https://ark.volcengine.com/region:cn-beijing/docs/go-live-faq ；模型列表：https://docs.volcengine.com/docs/ark/model-list?lang=zh
- Kimi 快速开始：https://platform.kimi.com/docs/overview ；API Key 管理：https://platform.kimi.com/console/api-keys