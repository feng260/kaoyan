package com.yanzhong.app.ui.ai

/** 指引页的一步:编号按列表顺序渲染,不单独存数字 */
data class ApiKeyGuideStep(
    val title: String,
    val detail: String
)

/** 单家厂商的获取步骤:标签 + 一句话 + 几张步骤卡 + 避坑 */
data class ApiKeyGuideProvider(
    val id: String,
    val name: String,
    val url: String,
    val note: String = "",
    val docsUrl: String = "",
    val tags: List<String> = emptyList(),
    val summary: String = "",
    val steps: List<ApiKeyGuideStep> = emptyList(),
    val pitfalls: List<String> = emptyList()
)

/** 常见报错/疑问的折叠问答 */
data class ApiKeyGuideFaq(
    val question: String,
    val answer: String
)

/**
 * 「如何获取 API Key」指引页的静态数据(不走 /ai/config,不增加接口契约)。
 * 厂商 id 与服务端 modules/ai/providers.ts 的预设一一对应:服务端新增/改名厂商时同步更新这里。
 * 价格/额度/模型名以官网为准,文案只做方向性推荐;每次核对后更新 VERIFIED_AT。
 */
object ApiKeyGuide {
    /** 页面滚动定位用:顶部选平台建议 / 常见问题 */
    const val FOCUS_CHOOSE = "choose"
    const val FOCUS_FAQ = "faq"

    const val VERIFIED_AT = "2027-01-02"

    const val DISCLAIMER =
        "各厂商的价格、赠送额度与可用模型会随时调整，这里只做方向性推荐，以官网政策为准。"

    const val SAFETY_TIP =
        "API Key 相当于你的账户密码：不要发给别人，也不要截图发到群里。只填在日拱里，怀疑泄露就去官网删除并重新创建。"

    /** 排序:有免费额度的厂商放最前(与服务端 BYOK_PROVIDERS 一致),需海外支付方式的放最后 */
    val providers: List<ApiKeyGuideProvider> = listOf(
        ApiKeyGuideProvider(
            id = "zhipu",
            name = "智谱",
            url = "https://open.bigmodel.cn/usercenter/apikeys",
            note = "开放平台控制台 → API 密钥",
            docsUrl = "https://docs.bigmodel.cn/cn/guide/start/quick-start",
            tags = listOf("按量计费", "需实名", "以官网活动为准"),
            summary = "国产模型，注册实名后在控制台就能建 Key；免费额度与活动以官网为准。",
            steps = listOf(
                ApiKeyGuideStep("打开官网并登录", "点「去官网」打开智谱开放平台（open.bigmodel.cn），用手机号注册登录。"),
                ApiKeyGuideStep("完成实名认证", "按页面提示完成实名认证；没认证通常建不了 Key。"),
                ApiKeyGuideStep("新建 API Key", "进入「API Keys」页面 → 点「新建 API Key」→ 起个名字 → 复制生成的 Key（只完整显示一次）。"),
                ApiKeyGuideStep("回日拱粘贴验证", "AI 设置 → 自带 API Key → 厂商选「智谱」→ 粘贴 Key → 点「测试并保存」。")
            ),
            pitfalls = listOf(
                "个人套餐、团队套餐、标准 API 的 Key 分开管理，要建标准 API 用的那个。",
                "新用户免费额度与活动会变，以官网价格页为准。"
            )
        ),
        ApiKeyGuideProvider(
            id = "siliconflow",
            name = "硅基流动",
            url = "https://cloud.siliconflow.cn/account/ak",
            note = "账户中心 → API 密钥",
            docsUrl = "https://docs.siliconflow.cn/docs/userguide/quickstart",
            tags = listOf("有免费小模型", "需实名", "新手活动以官网为准"),
            summary = "想 0 元先跑通可以先看这家：部分小模型免费，新用户还有活动额度（以官网为准）。",
            steps = listOf(
                ApiKeyGuideStep("打开官网并登录", "点「去官网」打开硅基流动（cloud.siliconflow.cn），用手机号或邮箱登录。"),
                ApiKeyGuideStep("完成实名认证", "按平台要求完成实名认证，否则不能用免费模型，也可能建不了 Key。"),
                ApiKeyGuideStep("新建 API 密钥", "进入「API 密钥」页面 → 点「新建 API 密钥」→ 填写用途 → 复制完整的 sk- 密钥。"),
                ApiKeyGuideStep("回日拱粘贴验证", "AI 设置 → 自带 API Key → 厂商选「硅基流动」→ 粘贴 Key → 点「测试并保存」。")
            ),
            pitfalls = listOf(
                "2026-12-09 前创建的旧版 API Key 将于 2027-01-01 失效，旧 Key 请提前换成新版。",
                "免费模型有速率限制，超了会报错；模型名以模型广场为准。"
            )
        ),
        ApiKeyGuideProvider(
            id = "dashscope",
            name = "通义千问",
            url = "https://bailian.console.aliyun.com/",
            note = "阿里云百炼控制台 → API-KEY",
            docsUrl = "https://help.aliyun.com/zh/model-studio/",
            tags = listOf("有免费额度", "需阿里云账号", "建议开用完即停"),
            summary = "新用户每个模型送 100 万 tokens（90 天），模型多；按地域和 Key 类型有讲究。",
            steps = listOf(
                ApiKeyGuideStep("开通百炼（选对地域）", "点「去官网」登录阿里云百炼控制台，右上角地域切到「华北 2（北京）」，按提示开通百炼。"),
                ApiKeyGuideStep("确认额度并开「用完即停」", "进入「免费额度」页面确认额度到账（通常 2 小时内），打开「免费额度用完即停」，避免自动转按量扣费。"),
                ApiKeyGuideStep("创建 API Key", "进入「API Key」页面 → 点「创建 API Key」→ 归属账号选主账号、权限选「全部」→ 复制 sk- 开头的那串（只完整显示一次）。"),
                ApiKeyGuideStep("回日拱粘贴验证", "AI 设置 → 自带 API Key → 厂商选「通义千问」→ 粘贴 Key → 点「测试并保存」。")
            ),
            pitfalls = listOf(
                "认准 sk- 开头的通用 Key，别用 sk-sp-（Token Plan）或 sk-ws-（Coding Plan），后两种不走免费额度。",
                "免费额度只在「华北 2（北京）」地域生效，地域选错会直接按量计费；不同地域的 Key 不能混用。"
            )
        ),
        ApiKeyGuideProvider(
            id = "volcengine",
            name = "豆包方舟",
            url = "https://console.volcengine.com/ark",
            note = "火山方舟控制台 → API Key 管理",
            docsUrl = "https://ark.volcengine.com/region:cn-beijing/docs/api-key",
            tags = listOf("有免费额度", "需实名", "需开通模型"),
            summary = "想用豆包选这家；步骤比其他家多一步：要实名、开通模型，模型栏填方舟给的模型 ID。",
            steps = listOf(
                ApiKeyGuideStep("注册并实名认证", "点「去官网」登录火山引擎 → 右上角「认证享权益」完成实名认证。"),
                ApiKeyGuideStep("开通要用的模型", "进入火山方舟控制台 → 左侧「开通管理」→ 找到要用的豆包模型 → 点「开通服务」。新用户有免费推理额度，可开「安心体验模式」防扣费。"),
                ApiKeyGuideStep("创建 API Key", "左侧「API Key 管理」→「创建 API Key」→ 起个名字 → 复制保存。"),
                ApiKeyGuideStep("确认模型名", "在「模型广场 / 模型列表」复制要用的模型 ID（形如 doubao-seed-…）；回日拱选「豆包方舟」后会自动填好推荐模型，想换就粘贴你在控制台看到的模型 ID。"),
                ApiKeyGuideStep("回日拱粘贴验证", "AI 设置 → 自带 API Key → 厂商选「豆包方舟」→ 粘贴 Key → 点「测试并保存」。")
            ),
            pitfalls = listOf(
                "API Key 只能在创建它的项目空间里用，跨项目会失效。",
                "必须实名认证并开通对应模型才能调用；免费额度用完需要充值。"
            )
        ),
        ApiKeyGuideProvider(
            id = "deepseek",
            name = "DeepSeek",
            url = "https://platform.deepseek.com/api_keys",
            note = "开放平台 → API keys",
            docsUrl = "https://api-docs.deepseek.com/zh-cn/",
            tags = listOf("按量付费", "需先充值"),
            summary = "愿意花几块钱、想省心的首选。按量计费，充一点就能用很久。",
            steps = listOf(
                ApiKeyGuideStep("打开官网并登录", "点「去官网」打开 DeepSeek 开放平台（platform.deepseek.com），用手机号或微信登录。"),
                ApiKeyGuideStep("先充一点余额", "左侧点「充值」，用微信 / 支付宝充一点（例如 10 元起，按用量扣费）。余额为 0 时 Key 用不了。"),
                ApiKeyGuideStep("创建并复制 Key", "左侧点「API keys」→「创建 API key」→ 起个名字 → 复制 sk- 开头的那串（只完整显示一次）。"),
                ApiKeyGuideStep("回日拱粘贴验证", "我的 → AI 设置 → 自带 API Key → 厂商选「DeepSeek」→ 粘贴 Key → 点「测试并保存」。")
            ),
            pitfalls = listOf("账户余额为 0 时接口会报 402。", "Key 忘了只能重新建一个，再回来更新。")
        ),
        ApiKeyGuideProvider(
            id = "moonshot",
            name = "Kimi",
            url = "https://platform.kimi.com/console/api-keys",
            note = "Kimi 开放平台 → API Keys",
            docsUrl = "https://platform.kimi.com/docs/overview",
            tags = listOf("按量计费", "新用户优惠以官网为准"),
            summary = "Kimi 模型的开放平台，接口同样兼容；国内直连，用之前先确认余额。",
            steps = listOf(
                ApiKeyGuideStep("打开官网并登录", "点「去官网」打开 Kimi 开放平台（platform.kimi.com，旧域名 platform.moonshot.cn 也会跳过来），登录账号。"),
                ApiKeyGuideStep("新建 API Key", "进入「API Keys」页面 → 点新建 → 起个名字 → 复制生成的 Key（只完整显示一次）。"),
                ApiKeyGuideStep("确认余额 / 优惠", "在费用中心看一眼余额，按需充值或领取新用户优惠；余额不足调用会失败。"),
                ApiKeyGuideStep("回日拱粘贴验证", "AI 设置 → 自带 API Key → 厂商选「Kimi」→ 粘贴 Key → 点「测试并保存」。")
            ),
            pitfalls = listOf(
                "国内用的是 platform.kimi.com / api.moonshot.cn，别跑到国际站去注册。",
                "旧版 v1 Key 的白名单和有效期能力已冻结，建议直接新建 v2 Key。"
            )
        ),
        ApiKeyGuideProvider(
            id = "openai",
            name = "OpenAI",
            url = "https://platform.openai.com/api-keys",
            note = "需海外支付方式",
            docsUrl = "https://platform.openai.com/docs",
            tags = listOf("需海外支付", "不推荐国内用户"),
            summary = "海外平台，注册和付款都需要海外手机号 / 支付方式，国内用户不建议作为第一个 Key。",
            steps = listOf(
                ApiKeyGuideStep("打开官网并注册", "点「去官网」打开 OpenAI 平台，需要能接收验证码的海外手机号和海外支付方式完成注册。"),
                ApiKeyGuideStep("创建 API Key", "进入「API keys」→「Create new secret key」→ 复制生成的 Key（只完整显示一次）。"),
                ApiKeyGuideStep("回日拱粘贴验证", "AI 设置 → 自带 API Key → 厂商选「OpenAI」→ 粘贴 Key → 点「测试并保存」。")
            ),
            pitfalls = listOf("需要海外支付方式，国内网络可能无法直接访问。")
        )
    )

    val steps: List<ApiKeyGuideStep> = listOf(
        ApiKeyGuideStep(
            title = "打开一家官网",
            detail = "点下面任意一家「去官网」，用手机浏览器打开；有账号直接登录，没有就用手机号注册。"
        ),
        ApiKeyGuideStep(
            title = "实名并按需充值",
            detail = "按页面提示完成实名认证；需要充值的先充一点（几块到几十块都行）。"
        ),
        ApiKeyGuideStep(
            title = "创建并复制 API Key",
            detail = "在控制台找到「API Keys / API 密钥 / API Key 管理」→ 新建 → 复制 sk- 开头的那串（多数只完整显示一次，先粘到备忘录）。"
        ),
        ApiKeyGuideStep(
            title = "回日拱填上",
            detail = "我的 → AI 设置 → 自带 API Key → 选刚才那家（自动填好接口地址和模型）→ 粘贴 Key → 点「测试并保存」，看到「已验证」就成了。"
        )
    )

    /** 顶部「30 秒选一家」:只做方向性建议,不写死价格 */
    val chooseHints: List<String> = listOf(
        "想 0 元先跑通：智谱、硅基流动、通义千问、火山方舟都有免费额度或免费模型（具体以官网为准）；阿里云百炼新用户每个模型送 100 万 tokens（90 天），记得先开「用完即停」。",
        "愿意花几块钱、想省心：DeepSeek。按量计费，充一点就能用很久；一次全程计划生成约 20 万 tokens（实测），通常几块钱以内（估算，以官网为准）。",
        "想用豆包：火山方舟（要实名 + 开通模型 + 模型 ID）；OpenAI 需要海外支付方式，放在最后。"
    )

    val faqs: List<ApiKeyGuideFaq> = listOf(
        ApiKeyGuideFaq(
            "提示「密钥无效或已过期」（401 / 403）",
            "检查是否复制完整、前后有没有空格、是不是把 Key 删了；百炼要选 sk- 开头的通用 Key，不要用 sk-sp- / sk-ws-。还不行就去官网重新建一个，再回来更新。"
        ),
        ApiKeyGuideFaq(
            "提示「接口返回 400」/ 模型名不对",
            "模型名不对。回到「厂商」下拉重新选一次（会自动填回推荐模型），别自己改模型名；方舟可以从控制台的模型列表复制模型 ID 或接入点 ID。"
        ),
        ApiKeyGuideFaq(
            "提示「接口返回 402 / 403」余额不足或没实名",
            "常见原因：账户余额不足、免费额度用完、还没实名认证，或百炼地域不对。去官网充值、实名或切换地域，也可以换一家有免费额度的。"
        ),
        ApiKeyGuideFaq(
            "提示「连接超时 / 连接失败」",
            "接口地址不对：选厂商后会自动填，不要手改；自己填必须以 https:// 开头，且不要写到 /chat/completions。"
        ),
        ApiKeyGuideFaq(
            "Key 只显示一次，忘了怎么办？",
            "去官网删掉旧的，重新创建一个，再回日拱重新粘贴保存。"
        ),
        ApiKeyGuideFaq(
            "要花多少钱？会不会乱扣费？",
            "按用量（token）计费。一次全程计划生成约 20 万 tokens（实测面谈+生成+文档约 19 万），通常几块钱以内（估算，以官网价格为准）。怕扣费就在百炼 / 方舟控制台开启「用完即停 / 安心体验」；日拱只有你点生成时才会调用。"
        ),
        ApiKeyGuideFaq(
            "要不要实名？要身份证吗？",
            "多数国内平台首次使用需要实名（手机号 + 身份证 / 人脸）；具体要求以各平台页面提示为准。"
        ),
        ApiKeyGuideFaq(
            "会不会泄露我的 Key？",
            "日拱把 Key 加密存在服务器，界面上只显示末四位，可随时删除；不要截图发群，怀疑泄露去官网删除并重建。"
        )
    )
}