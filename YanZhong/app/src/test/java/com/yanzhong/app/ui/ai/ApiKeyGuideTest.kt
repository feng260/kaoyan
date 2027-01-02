package com.yanzhong.app.ui.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ApiKeyGuideTest {

    @Test
    fun `通用步骤完整且不少于四步`() {
        assertTrue(ApiKeyGuide.steps.size >= 4)
        assertTrue(ApiKeyGuide.steps.all { it.title.isNotBlank() && it.detail.isNotBlank() })
    }

    @Test
    fun `厂商 id 与服务端预设一致且不重复`() {
        val expected = setOf("deepseek", "zhipu", "siliconflow", "dashscope", "volcengine", "moonshot", "openai")
        val ids = ApiKeyGuide.providers.map { it.id }
        assertEquals(ids.size, ids.toSet().size)
        assertEquals(expected, ids.toSet())
    }

    @Test
    fun `每家厂商的链接均为 https 且步骤标签说明齐全`() {
        for (p in ApiKeyGuide.providers) {
            assertTrue("${p.id} name 为空", p.name.isNotBlank())
            assertTrue("${p.id} url 非 https", p.url.startsWith("https://"))
            assertTrue("${p.id} docsUrl 非 https", p.docsUrl.startsWith("https://"))
            assertTrue("${p.id} 缺标签", p.tags.isNotEmpty())
            assertTrue("${p.id} 缺一句话说明", p.summary.isNotBlank())
            assertTrue("${p.id} 步骤少于 3 条", p.steps.size >= 3)
            assertTrue("${p.id} 步骤有空文案", p.steps.all { it.title.isNotBlank() && it.detail.isNotBlank() })
            assertTrue("${p.id} 缺避坑", p.pitfalls.isNotEmpty())
        }
    }

    @Test
    fun `有免费额度厂商排在前面,付费的 DeepSeek 在后`() {
        val order = ApiKeyGuide.providers.map { it.id }
        assertEquals(listOf("zhipu", "siliconflow", "dashscope", "volcengine"), order.take(4))
        assertTrue(order.indexOf("deepseek") > order.indexOf("volcengine"))
    }

    @Test
    fun `费用说明按实测 20 万 tokens 一次完整生成口径`() {
        assertTrue(ApiKeyGuide.chooseHints.any { it.contains("20 万") })
        assertTrue(ApiKeyGuide.faqs.any { it.answer.contains("20 万") })
        assertTrue(ApiKeyGuide.chooseHints.none { it.contains("50 万") })
        assertTrue(ApiKeyGuide.faqs.none { it.answer.contains("50 万") })
    }

    @Test
    fun `需要海外支付的厂商排在最后并注明`() {
        val last = ApiKeyGuide.providers.last()
        assertEquals("openai", last.id)
        assertTrue(last.note.contains("海外支付"))
        assertTrue(last.tags.any { it.contains("海外支付") })
    }

    @Test
    fun `常见问题数量足够且问答完整`() {
        assertTrue(ApiKeyGuide.faqs.size >= 6)
        assertTrue(ApiKeyGuide.faqs.all { it.question.isNotBlank() && it.answer.isNotBlank() })
    }

    @Test
    fun `顶部选平台建议与核对日期齐全`() {
        assertTrue(ApiKeyGuide.chooseHints.isNotEmpty())
        assertTrue(ApiKeyGuide.chooseHints.all { it.isNotBlank() })
        assertTrue(Regex("""\d{4}-\d{2}-\d{2}""").matches(ApiKeyGuide.VERIFIED_AT))
        assertTrue(ApiKeyGuide.SAFETY_TIP.isNotBlank())
    }
}