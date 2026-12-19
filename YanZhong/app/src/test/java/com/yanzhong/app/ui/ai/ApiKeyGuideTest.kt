package com.yanzhong.app.ui.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ApiKeyGuideTest {

    @Test
    fun `三步文案完整`() {
        assertEquals(3, ApiKeyGuide.steps.size)
        assertTrue(ApiKeyGuide.steps.all { it.title.isNotBlank() && it.detail.isNotBlank() })
    }

    @Test
    fun `厂商入口 id 不重复且链接全部 https`() {
        val ids = ApiKeyGuide.providers.map { it.id }
        assertEquals(ids.size, ids.toSet().size)
        assertTrue(ApiKeyGuide.providers.all { it.name.isNotBlank() && it.url.startsWith("https://") })
    }

    @Test
    fun `需要海外支付的厂商排在最后并注明`() {
        val last = ApiKeyGuide.providers.last()
        assertEquals("openai", last.id)
        assertTrue(last.note.contains("海外支付"))
    }
}