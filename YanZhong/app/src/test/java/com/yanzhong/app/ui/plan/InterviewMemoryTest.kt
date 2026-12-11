package com.yanzhong.app.ui.plan

import com.yanzhong.app.data.remote.InterviewContextBreakdownDto
import com.yanzhong.app.data.remote.InterviewContextDto
import com.yanzhong.app.data.remote.InterviewMessageDto
import com.yanzhong.app.data.remote.InterviewReq
import com.yanzhong.app.data.remote.InterviewResp
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 面谈记忆的纯逻辑:发送窗口(折叠游标 + 200 条上限)、胶囊文案,以及 memory 空串语义。
 * 记忆折叠本身在服务端,这里只锁客户端「该送什么、该显示什么」,不依赖 Android 运行时。
 */
class InterviewMemoryTest {
    /** 与生产 Converter 同款:默认值照常编码,只有 @EncodeDefault(NEVER) 的 null 才省略 */
    private val json = Json { encodeDefaults = true }

    @Test
    fun sendWindowDropsFoldedMessagesAndCapsAt200() {
        val messages = (0 until 230).map { InterviewMessageDto("user", "m$it") }
        val sent = interviewMessagesToSend(messages, foldedCount = 10, max = 200)
        assertEquals(200, sent.size)
        assertEquals("m30", sent.first().content)
        assertEquals("m229", sent.last().content)
    }

    @Test
    fun sendWindowKeepsEverythingWhenUnderCap() {
        val messages = (0 until 5).map { InterviewMessageDto("user", "m$it") }
        assertEquals(5, interviewMessagesToSend(messages, foldedCount = 0).size)
        assertEquals(0, interviewMessagesToSend(messages, foldedCount = 5).size)
    }

    @Test
    fun memoryChipLabelShowsPercent() {
        val stats = InterviewContextDto(
            usedTokens = 120, budgetTokens = 1000, percent = 12,
            breakdown = InterviewContextBreakdownDto(10, 20, 30, 60), memoryChars = 40
        )
        assertEquals("记忆 12%", memoryChipLabel(stats))
        assertEquals(null, memoryChipLabel(null))
    }

    /** 记忆面板的分类明细:顺序固定为四种来源,数值原样取自服务端估算 */
    @Test
    fun memoryBreakdownRowsUseFourCategories() {
        val stats = InterviewContextDto(usedTokens = 100, budgetTokens = 1000, percent = 10,
            breakdown = InterviewContextBreakdownDto(systemPrompt = 10, profile = 20, memory = 30, messages = 40),
            memoryChars = 50)
        val rows = memoryBreakdownRows(stats)
        assertEquals(listOf("系统提示词", "备考档案与目标", "摘要记忆", "最近对话"), rows.map { it.label })
        assertEquals(listOf(10, 20, 30, 40), rows.map { it.tokens })
    }

    /** 面板脚注的「上轮输入 tokens」:只有正向数值才展示,缺省/0(旧服务端无 usage)整段隐藏 */
    @Test
    fun memoryInputTokensLabelShowsOnlyPositive() {
        assertEquals("上轮输入 1234 tokens", memoryInputTokensLabel(1234L))
        assertNull(memoryInputTokensLabel(null))
        assertNull(memoryInputTokensLabel(0L))
        assertNull(memoryInputTokensLabel(-1L))
    }

    /**
     * 服务端以「带不带 memory 字段」区分新旧客户端:首轮的空串必须真的发出去,
     * 而 null(旧行为/未启用)必须整键省略 —— 否则老环境会把空串当摘要覆盖掉。
     */
    @Test
    fun requestSendsEmptyMemoryButOmitsNull() {
        val fresh = json.encodeToString(
            InterviewReq(messages = listOf(InterviewMessageDto("user", "hi")), memory = "")
        )
        assertTrue(fresh.contains("\"memory\":\"\""))
        assertFalse(fresh.contains("briefDraft"))

        val legacy = json.encodeToString(InterviewReq(messages = listOf(InterviewMessageDto("user", "hi"))))
        assertFalse(legacy.contains("memory"))
        assertFalse(legacy.contains("briefDraft"))

        val withDraft = json.encodeToString(
            InterviewReq(messages = emptyList(), memory = "摘要", briefDraft = """{"summary":"x"}""")
        )
        assertTrue(withDraft.contains("\"memory\":\"摘要\""))
        assertTrue(withDraft.contains("\"briefDraft\":\"{\\\"summary\\\":\\\"x\\\"}\""))
    }

    /** 响应新增字段缺省时全部走默认值:旧服务端不返回也不能炸 */
    @Test
    fun responseDefaultsAreSafe() {
        val resp = json.decodeFromString<InterviewResp>("""{}""")
        assertNull(resp.memory)
        assertNull(resp.foldedCount)
        assertNull(resp.briefDraft)
        assertNull(resp.context)
    }
}