package com.yanzhong.app.data.repo

import com.yanzhong.app.data.db.RepeatRule
import com.yanzhong.app.data.db.TaskEntity
import com.yanzhong.app.data.db.TaskStatus
import java.time.LocalDateTime
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Test

class TodayViewTest {
    private val zone = ZoneId.of("Asia/Shanghai")
    private val now = LocalDateTime.of(2026, 12, 8, 12, 0).atZone(zone).toInstant().toEpochMilli()

    @Test
    fun pendingTasksAreSplitIntoTodayAndOverdue() {
        val today = task(1, LocalDateTime.of(2026, 12, 8, 9, 0))
        val overdue = task(2, LocalDateTime.of(2026, 12, 7, 9, 0))
        val future = task(3, LocalDateTime.of(2026, 12, 9, 9, 0))
        val undated = task(4, null)

        val view = buildTodayView(
            allOpen = listOf(today, overdue, future, undated),
            templates = emptyList(),
            allDone = emptyList(),
            now = now,
            zone = zone,
        )

        assertEquals(listOf(1L), view.open.map { it.id })
        assertEquals(listOf(2L), view.overdue.map { it.id })
    }

    @Test
    fun completedTasksCountOnlyWhenCompletedToday() {
        val completedToday = task(5, LocalDateTime.of(2026, 12, 7, 9, 0)).copy(
            status = TaskStatus.DONE,
            completedAt = LocalDateTime.of(2026, 12, 8, 10, 0).atZone(zone).toInstant().toEpochMilli(),
        )
        val completedYesterday = task(6, LocalDateTime.of(2026, 12, 7, 9, 0)).copy(
            status = TaskStatus.DONE,
            completedAt = LocalDateTime.of(2026, 12, 7, 10, 0).atZone(zone).toInstant().toEpochMilli(),
        )

        val view = buildTodayView(
            allOpen = emptyList(),
            templates = emptyList(),
            allDone = listOf(completedToday, completedYesterday),
            now = now,
            zone = zone,
        )

        assertEquals(listOf(5L), view.done.map { it.id })
    }

    @Test
    fun repeatTemplatesFollowTodayRulesAndTodaysCompletion() {
        val daily = task(10, null).copy(repeatRule = RepeatRule.DAILY)
        val weeklyToday = task(11, null).copy(
            repeatRule = RepeatRule.WEEKLY,
            repeatDays = 1 shl 1,
        )
        val weeklyOtherDay = task(12, null).copy(
            repeatRule = RepeatRule.WEEKLY,
            repeatDays = 1 shl 0,
        )
        val builtin = task(13, null).copy(repeatRule = RepeatRule.DAILY, builtin = true)
        val dailyDone = task(14, null).copy(
            status = TaskStatus.DONE,
            completedAt = now,
            repeatParentId = daily.id,
        )

        val view = buildTodayView(
            allOpen = listOf(daily, weeklyToday, weeklyOtherDay, builtin),
            templates = listOf(daily, weeklyToday, weeklyOtherDay, builtin),
            allDone = listOf(dailyDone),
            now = now,
            zone = zone,
        )

        assertEquals(listOf(11L), view.open.map { it.id })
        assertEquals(listOf(14L), view.done.map { it.id })
    }

    private fun task(id: Long, dueAt: LocalDateTime?): TaskEntity = TaskEntity(
        id = id,
        subjectId = 1,
        title = "任务$id",
        dueAt = dueAt?.atZone(zone)?.toInstant()?.toEpochMilli(),
    )
}
