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
        config == null -> "额度与自带 API Key"
        config.mode == "byok" -> "使用自己的 Key"
        config.quota.checkinReward <= 0 -> "余额 ${tokens(config.quota.balance)}"
        config.quota.checkedInToday -> "余额 ${tokens(config.quota.balance)}"
        else -> "余额 ${tokens(config.quota.balance)} · 今日可签到"
    }
}
