package com.yanzhong.app.ui.plan

import com.yanzhong.app.data.remote.AdjustmentChangeDto
import com.yanzhong.app.data.remote.AdjustmentDto
import com.yanzhong.app.data.remote.AdjustmentFieldDto
import com.yanzhong.app.data.remote.PlanDto
import com.yanzhong.app.data.remote.PlanItemDto
import com.yanzhong.app.data.remote.PlanStageDto
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TemplatePlanClientTest {
    private val today = LocalDate.parse("2026-12-28")
    private val tomorrow = today.plusDays(1).toString()
    private val dayAfter = today.plusDays(2).toString()

    private fun item(id: Long, subject: String, title: String, date: String, minutes: Int, status: String = "pending") =
        PlanItemDto(id = id, stageId = 1, subject = subject, title = title, planDate = date, minutes = minutes, status = status, chapter = "$subject · 学习")

    private fun rulePlan(items: List<PlanItemDto>) = PlanDto(
        id = 99,
        title = "408 递进风 · 全程计划",
        targetType = "考研",
        source = "rule",
        status = "active",
        startDate = today.toString(),
        examDate = "2027-12-25",
        stages = listOf(PlanStageDto(id = 1, name = "基础递进", startDate = today.toString(), endDate = "2027-06-30", sortOrder = 0)),
        items = items,
    )

    @Test
    fun `模板草稿HTML预览可安全渲染章节与转义特殊字符`() {
        val draft = rulePlan(
            listOf(
                item(1, "数据结构", "线性表顺序表插入删除手写 <script>alert(1)</script>", today.toString(), 50),
                item(2, "数学二", "极限等价无穷小替换 12 题", tomorrow, 60),
            )
        )
        val diff = compareTodayItems(draft, active = null, today = today)
        assertEquals(1, diff.added.size)
        val html = renderDraftHtml(draft, diff, today, activeCompared = false)
        assertTrue(html.contains("基础递进"))
        assertTrue(html.contains("数据结构"))
        assertTrue(html.contains("线性表顺序表插入删除手写"))
        assertFalse(html.contains("<script>alert(1)</script>"))
    }

    @Test
    fun `模板调整四类变动在客户端预览中一致生效`() {
        val active = rulePlan(
            listOf(
                item(1, "数据结构", "栈与队列", today.toString(), 60),
                item(2, "操作系统", "进程调度算法", tomorrow, 60),
                item(3, "数学二", "定积分计算", dayAfter, 60),
            )
        )
        val adjustment = AdjustmentDto(
            id = 7,
            planId = active.id,
            tier = "rule",
            status = "draft",
            summary = "太忙了，减负调整",
            changes = listOf(
                AdjustmentChangeDto(
                    kind = "updated",
                    id = 1,
                    subject = "数据结构",
                    title = "栈与队列",
                    to = AdjustmentFieldDto(planDate = today.toString(), minutes = 30, title = "栈与队列（压缩练习）"),
                ),
                AdjustmentChangeDto(
                    kind = "moved",
                    id = 2,
                    subject = "操作系统",
                    title = "进程调度算法",
                    to = AdjustmentFieldDto(planDate = dayAfter, minutes = 60, title = "进程调度算法"),
                ),
                AdjustmentChangeDto(kind = "removed", id = 3, subject = "数学二", title = "定积分计算"),
                AdjustmentChangeDto(
                    kind = "added",
                    id = 4,
                    subject = "计算机网络",
                    to = AdjustmentFieldDto(planDate = tomorrow, minutes = 30, title = "计算机网络 · 错题回看"),
                    chapterTitle = "网络层 · 复习",
                ),
            ),
        )
        val preview = buildAdjustmentPreview(active, adjustment)
        assertNotNull(preview)
        val items = preview!!.items.sortedBy { it.id }
        assertEquals(3, items.size)
        assertEquals(30, items.first { it.id == 1L }.minutes)
        assertEquals("栈与队列（压缩练习）", items.first { it.id == 1L }.title)
        assertEquals(dayAfter, items.first { it.id == 2L }.planDate)
        assertEquals(null, items.firstOrNull { it.id == 3L })
        assertEquals("网络层 · 复习", items.first { it.id == 4L }.chapter)

        val diff = compareTodayItems(preview, active, today)
        assertEquals(1, diff.removed.size)
        assertEquals(1L, diff.removed.single().id)
        assertTrue(diff.added.any { it.id == 1L && it.minutes == 30 })

        val tomorrowDiff = compareTodayItems(preview, active, LocalDate.parse(tomorrow))
        assertEquals(2L, tomorrowDiff.removed.single().id)
        assertEquals(4L, tomorrowDiff.added.single().id)
    }
}
