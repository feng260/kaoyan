package com.yanzhong.app.data.remote

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AiConfigContractTest {

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `旧服务端不返回字段时全部走默认值`() {
        val config = json.decodeFromString<AiConfigResp>("""{}""")
        assertEquals("owner", config.mode)
        assertFalse(config.byokAvailable)
        assertNull(config.byok)
        assertEquals(0L, config.quota.balance)
        assertEquals(0L, config.quota.checkinReward)
        assertFalse(config.quota.checkedInToday)
        assertTrue(config.providers.isEmpty())
        assertEquals(0L, config.estimate.planGenerateTokens)
    }

    @Test
    fun `完整响应解析出额度与厂商预设`() {
        val config = json.decodeFromString<AiConfigResp>(
            """{"mode":"byok","byokAvailable":true,
               "byok":{"baseUrl":"https://api.deepseek.com","model":"deepseek-chat","keyHint":"1234","lastVerifiedAt":1736000000000},
               "quota":{"balance":3000000,"cap":5000000,"checkinReward":500000,"checkedInToday":true,"welcomeGranted":true},
               "estimate":{"planGenerateTokens":500000},
               "providers":[{"id":"deepseek","name":"DeepSeek","baseUrl":"https://api.deepseek.com","models":["deepseek-chat"]}]}"""
        )
        assertEquals("byok", config.mode)
        assertEquals("1234", config.byok?.keyHint)
        assertEquals(3_000_000L, config.quota.balance)
        assertTrue(config.quota.checkedInToday)
        assertEquals(500_000L, config.estimate.planGenerateTokens)
        assertEquals("deepseek", config.providers.first().id)
    }

    @Test
    fun `厂商预设 freeQuota 缺省为 false,带字段时解析为 true`() {
        val old = json.decodeFromString<ProviderDto>(
            """{"id":"deepseek","name":"DeepSeek","baseUrl":"https://api.deepseek.com","models":["deepseek-flash"]}"""
        )
        assertFalse(old.freeQuota)
        val free = json.decodeFromString<ProviderDto>(
            """{"id":"zhipu","name":"智谱","baseUrl":"https://open.bigmodel.cn/api/paas/v4","models":["glm-5.3-flash"],"freeQuota":true}"""
        )
        assertTrue(free.freeQuota)
    }

    @Test
    fun `用量响应里的 quota 缺省为 null`() {
        val usage = json.decodeFromString<AiUsageResp>("""{"today":{},"month":{}}""")
        assertNull(usage.quota)
    }

    @Test
    fun `签到响应默认值不报错`() {
        val checkin = json.decodeFromString<CheckinResp>("""{}""")
        assertEquals(0L, checkin.granted)
        assertFalse(checkin.alreadyCheckedIn)
        assertFalse(checkin.capped)
    }
}