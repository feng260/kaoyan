package com.yanzhong.app.ui.plan

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlanErrorsQuotaTest {

    @Test
    fun `两个额度类错误码都走额度弹窗`() {
        assertTrue(PlanServerError("AI_QUOTA_EXCEEDED", "x").isQuotaExhausted())
        assertTrue(PlanServerError("AI_OWNER_BUDGET_EXHAUSTED", "x").isQuotaExhausted())
        assertFalse(PlanServerError("AI_NOT_CONFIGURED", "x").isQuotaExhausted())
    }

    @Test
    fun `新错误码文案兜底与透传`() {
        assertEquals(
            "本月免费体验额度已用完，请在 AI 设置中填写自己的 API Key 继续使用",
            PlanServerError("AI_OWNER_BUDGET_EXHAUSTED", "").friendlyPlanError()
        )
        assertEquals(
            "服务端原话",
            PlanServerError("AI_OWNER_BUDGET_EXHAUSTED", "服务端原话").friendlyPlanError()
        )
        assertEquals(
            "免费额度已用完，请在 AI 设置中填写自己的 API Key 继续使用",
            PlanServerError("AI_QUOTA_EXCEEDED", "").friendlyPlanError()
        )
    }
}