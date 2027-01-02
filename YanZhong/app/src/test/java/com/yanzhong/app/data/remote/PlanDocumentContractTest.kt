package com.yanzhong.app.data.remote

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PlanDocumentContractTest {

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `旧服务端不返回 source 时默认为 null`() {
        val resp = json.decodeFromString<PlanDocumentResp>("""{"document":null,"serverTime":1}""")
        assertNull(resp.source)
    }

    @Test
    fun `解析生效计划来源 source`() {
        val resp = json.decodeFromString<PlanDocumentResp>("""{"document":null,"source":"rule"}""")
        assertEquals("rule", resp.source)
    }
}
