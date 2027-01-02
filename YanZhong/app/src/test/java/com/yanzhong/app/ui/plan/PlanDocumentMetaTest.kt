package com.yanzhong.app.ui.plan

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlanDocumentMetaTest {

    @Test
    fun `模板计划文档不挂 AI 生成标识`() {
        assertFalse(planDocumentIsAiGenerated("rule"))
    }

    @Test
    fun `AI 计划与旧服务端未知来源保持 AI 标识`() {
        assertTrue(planDocumentIsAiGenerated("ai"))
        assertTrue(planDocumentIsAiGenerated(null))
    }
}
