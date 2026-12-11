package com.yanzhong.app.ui.plan

import com.yanzhong.app.data.remote.AdjustmentChangeDto
import com.yanzhong.app.data.remote.AdjustmentFieldDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AdjustmentChangeLineTest {

    @Test
    fun `附带说明时追加在变动行末尾`() {
        val change = AdjustmentChangeDto(
            kind = "updated",
            id = 1,
            subject = "英语",
            title = "整理",
            from = AdjustmentFieldDto("2026-11-10", 60, "整理"),
            to = AdjustmentFieldDto("2026-11-10", 45, "整理"),
            note = "缩短 60→45 分钟（可让）"
        )
        assertTrue(adjustmentChangeLine(change).contains("缩短 60→45 分钟（可让）"))
    }

    @Test
    fun `没有说明时保持原格式`() {
        val change = AdjustmentChangeDto(
            kind = "moved",
            id = 1,
            subject = "数学",
            title = "真题",
            from = AdjustmentFieldDto("2026-11-10", 60, "真题"),
            to = AdjustmentFieldDto("2026-11-11", 60, "真题")
        )
        val line = adjustmentChangeLine(change)
        assertTrue(line.contains("挪动"))
        assertFalse(line.contains("null"))
    }

    @Test
    fun `cadenceLabel 映射中文标签`() {
        assertEquals("回炉", cadenceLabel("weekly"))
        assertEquals("模考", cadenceLabel("mock"))
        assertEquals("自测", cadenceLabel("selftest"))
        assertNull(cadenceLabel(null))
        assertNull(cadenceLabel(""))
        assertNull(cadenceLabel("fortnightly"))
    }

    @Test
    fun `复习节奏与章节随变动行展示`() {
        val change = AdjustmentChangeDto(
            kind = "moved",
            id = 1,
            subject = "数学一",
            title = "错题回炉",
            cadence = "weekly",
            chapterTitle = "极限与连续",
            from = AdjustmentFieldDto("2026-12-12", 30, "错题回炉"),
            to = AdjustmentFieldDto("2026-12-13", 30, "错题回炉")
        )
        val line = adjustmentChangeLine(change)
        assertTrue(line.contains("挪动"))
        assertTrue(line.contains("回炉"))
        assertTrue(line.contains("极限与连续"))
    }

    @Test
    fun `未知节奏字符串不影响变动行`() {
        val change = AdjustmentChangeDto(
            kind = "added",
            id = 0,
            subject = "英语",
            title = "真题",
            cadence = "biweekly_unknown",
            to = AdjustmentFieldDto("2026-12-13", 45, "真题")
        )
        val line = adjustmentChangeLine(change)
        assertTrue(line.contains("新增"))
        assertFalse(line.contains("biweekly_unknown"))
        assertFalse(line.contains("null"))
    }
}