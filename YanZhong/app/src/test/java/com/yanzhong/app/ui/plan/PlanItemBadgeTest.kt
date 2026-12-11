package com.yanzhong.app.ui.plan

import com.yanzhong.app.data.remote.PlanItemDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlanItemBadgeTest {

    private fun item(
        chapter: String? = null,
        chapterKind: String? = null,
        mastered: Boolean = false,
        cadence: String? = null
    ) = PlanItemDto(
        id = 1,
        subject = "数学",
        title = "极限计算",
        planDate = "2026-12-12",
        chapter = chapter,
        chapterKind = chapterKind,
        mastered = mastered,
        cadence = cadence
    )

    @Test
    fun `chapterKindLabel 映射章节类型并兼容脏数据`() {
        assertEquals("学习", chapterKindLabel("learn"))
        assertEquals("练习", chapterKindLabel("practice"))
        assertEquals("复习", chapterKindLabel("review"))
        assertEquals("回顾", chapterKindLabel("learn", mastered = true))
        assertEquals("学习", chapterKindLabel(" LEARN "))
        assertNull(chapterKindLabel(null))
        assertNull(chapterKindLabel("revision_v2"))
    }

    @Test
    fun `任务卡徽标组合类型与节奏`() {
        val review = planItemBadges(item(chapterKind = "review", cadence = "weekly"))
        assertEquals(listOf("复习", "回炉"), review.map { it.text })
        assertEquals(listOf(false, true), review.map { it.emphasized })
        assertEquals(listOf("回顾"), planItemBadges(item(chapterKind = "learn", mastered = true)).map { it.text })
        assertEquals(emptyList<String>(), planItemBadges(item()).map { it.text })
        // 老服务端/脏数据:未知枚举值不出徽标,更不能崩
        assertEquals(emptyList<String>(), planItemBadges(item(chapterKind = "dirty", cadence = "dirty")).map { it.text })
    }

    @Test
    fun `编辑弹层只读行展示章节类型与节奏`() {
        val line = planItemDetailLine(
            item(chapter = "极限与连续 · 复习", chapterKind = "review", cadence = "mock")
        )
        assertTrue(line != null && line.contains("章节：极限与连续 · 复习"))
        assertTrue(line != null && line.contains("类型：复习"))
        assertTrue(line != null && line.contains("节奏：模考"))
        assertNull(planItemDetailLine(item()))
    }

    @Test
    fun `复习节奏任务删除文案强调不再自动生成`() {
        val weekly = deleteConfirmMessage("每周错题回炉", "weekly")
        assertTrue(weekly.contains("回炉"))
        assertTrue(weekly.contains("不再自动生成"))

        val plain = deleteConfirmMessage("普通任务", null)
        assertTrue(plain.contains("会从计划里移除"))
        assertFalse(plain.contains("不再自动生成"))

        // 非空但未知的节奏串仍按复习节奏任务提示,不能当普通任务轻描淡写
        val dirty = deleteConfirmMessage("历史数据", "legacy_weekly")
        assertTrue(dirty.contains("复习节奏任务"))
        assertTrue(dirty.contains("不再自动生成"))
    }
}