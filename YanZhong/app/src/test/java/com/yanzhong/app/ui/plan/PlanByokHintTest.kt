package com.yanzhong.app.ui.plan

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlanByokHintTest {

    @Test
    fun `站长模型生成成功后提示填写自己的 Key`() {
        assertTrue(shouldShowByokHint("owner"))
    }

    @Test
    fun `已用自己 Key 的用户不提示`() {
        assertFalse(shouldShowByokHint("byok"))
    }

    @Test
    fun `模式未知或读取失败时不打扰`() {
        assertFalse(shouldShowByokHint(null))
        assertFalse(shouldShowByokHint(""))
    }
}
