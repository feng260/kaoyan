package com.yanzhong.app.ui.ai

/** 指引页的一步:编号按列表顺序渲染,不单独存数字 */
data class ApiKeyGuideStep(
    val title: String,
    val detail: String
)

/** 厂商获取 Key 的官网入口;note 用于补充「控制台在哪」或支付提醒 */
data class ApiKeyGuideProvider(
    val id: String,
    val name: String,
    val url: String,
    val note: String = ""
)

/**
 * 「如何获取 API Key」指引页的静态数据(不走 /ai/config,不增加接口契约)。
 * 与服务端 modules/ai/providers.ts 的预设厂商对应:服务端新增/改名厂商时同步更新这里。
 */
object ApiKeyGuide {
    const val DISCLAIMER =
        "各厂商的价格、赠送额度与可用模型会随时调整，这里只做方向性推荐，以官网政策为准。"

    val steps: List<ApiKeyGuideStep> = listOf(
        ApiKeyGuideStep(
            title = "选一家模型厂商",
            detail = "DeepSeek、智谱、硅基流动、通义千问等都可以，注册并登录它们的控制台（按需实名或充值）。"
        ),
        ApiKeyGuideStep(
            title = "创建一个 API Key",
            detail = "在控制台里找到「API Keys / 密钥管理」，新建一个密钥，复制生成的 Key（多数厂商只完整显示一次，先存好）。"
        ),
        ApiKeyGuideStep(
            title = "回日拱填上",
            detail = "我的 → AI 设置 → 自带 API Key：选厂商，粘贴 Key，点「测试并保存」。通过后自动改用你自己的 Key，不再消耗日拱额度。"
        )
    )

    /** 排序:国内可直接开通的放前面,需海外支付方式的放最后 */
    val providers: List<ApiKeyGuideProvider> = listOf(
        ApiKeyGuideProvider("deepseek", "DeepSeek", "https://platform.deepseek.com/api_keys", "开放平台 → API keys"),
        ApiKeyGuideProvider("zhipu", "智谱", "https://open.bigmodel.cn/usercenter/apikeys", "开放平台控制台 → API 密钥"),
        ApiKeyGuideProvider("siliconflow", "硅基流动", "https://cloud.siliconflow.cn/account/ak", "账户中心 → API 密钥"),
        ApiKeyGuideProvider("dashscope", "通义千问", "https://bailian.console.aliyun.com/", "阿里云百炼控制台 → API-KEY"),
        ApiKeyGuideProvider("volcengine", "豆包方舟", "https://console.volcengine.com/ark", "火山方舟控制台 → API Key 管理"),
        ApiKeyGuideProvider("moonshot", "Kimi", "https://platform.moonshot.cn/console/api-keys", "开放平台 → API Key 管理"),
        ApiKeyGuideProvider("openai", "OpenAI", "https://platform.openai.com/api-keys", "需海外支付方式")
    )
}