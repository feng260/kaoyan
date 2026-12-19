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
        assertEquals("额度与自带 API Key", AiQuotaFormat.entrySubtitle(null))
        assertEquals("使用自己的 Key", AiQuotaFormat.entrySubtitle(AiConfigResp(mode = "byok")))
        assertEquals(
            "余额 3,000,000 · 今日可签到",
            AiQuotaFormat.entrySubtitle(
                AiConfigResp(quota = AiQuotaDto(balance = 3_000_000, checkinReward = 500_000))
            )
        )
        assertEquals(
            "余额 3,000,000",
            AiQuotaFormat.entrySubtitle(
                AiConfigResp(quota = AiQuotaDto(balance = 3_000_000, checkinReward = 500_000, checkedInToday = true))
            )
        )
        // 签到关闭(checkinReward = 0):不再出现「今日可签到」
        assertEquals(
            "余额 3,000,000",
            AiQuotaFormat.entrySubtitle(AiConfigResp(quota = AiQuotaDto(balance = 3_000_000, checkinReward = 0)))
        )
    }
}
