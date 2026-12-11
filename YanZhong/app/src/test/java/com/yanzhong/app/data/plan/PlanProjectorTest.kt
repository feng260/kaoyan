package com.yanzhong.app.data.plan

import com.yanzhong.app.data.db.SubjectEntity
import com.yanzhong.app.data.db.TaskEntity
import com.yanzhong.app.data.db.TaskStatus
import com.yanzhong.app.data.remote.PlanDto
import com.yanzhong.app.data.remote.PlanItemDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PlanProjectorTest {
    @Test
    fun resolvesPlanSubjectByExactNameThenTag() {
        val subjects = listOf(
            SubjectEntity(id = 1L, name = "数学", colorArgb = 0L, sort = 0),
            SubjectEntity(id = 2L, name = "计算机专业课", colorArgb = 0L, sort = 1),
        )

        assertEquals(1L, resolvePlanSubjectId("数学", subjects))
        assertEquals(2L, resolvePlanSubjectId("408", subjects))
        assertEquals(0L, resolvePlanSubjectId("政治", subjects))
    }

    @Test
    fun repeatedProjectionKeepsOneTaskPerPlanItem() {
        val plan = plan(itemId = 1001L, title = "数学 · 基础梳理")
        val first = projectPlanTasks(
            existing = emptyList(),
            plan = plan,
            accountGuid = "account-a",
            subjectIds = mapOf("数学" to 7L),
            now = 100L,
        )

        val second = projectPlanTasks(
            existing = first,
            plan = plan,
            accountGuid = "account-a",
            subjectIds = mapOf("数学" to 7L),
            now = 200L,
        )

        assertEquals(1, second.size)
        assertEquals(first.single().id, second.single().id)
        assertEquals(1001L, second.single().planItemId)
    }

    @Test
    fun projectionUpdatesPlanContentWithoutOverwritingManualTask() {
        val manual = TaskEntity(subjectId = 7L, title = "手工任务")
        val plan = plan(itemId = 1001L, title = "数学 · 强化训练")

        val result = projectPlanTasks(
            existing = listOf(manual),
            plan = plan,
            accountGuid = "account-a",
            subjectIds = mapOf("数学" to 7L),
            now = 100L,
        )

        assertEquals(2, result.size)
        assertEquals("手工任务", result.first().title)
        assertNull(result.first().planId)
        assertEquals("数学 · 强化训练", result.last().title)
    }

    @Test
    fun serverCompletionOverridesLocalStatusAndPreservesPomodoros() {
        val existing = planTask(id = 11L, planId = 42L, planItemId = 1001L)
            .copy(completedPomodoros = 3)
        val completedPlan = plan(1001L, "数学").copy(
            items = listOf(plan(1001L, "数学").items.single().copy(status = "done"))
        )
        val completed = projectPlanTasks(listOf(existing), completedPlan, "account-a",
            mapOf("数学" to 7L), now = 200L).single()
        assertEquals(TaskStatus.DONE, completed.status)
        assertEquals(3, completed.completedPomodoros)
        assertEquals(completed.dueAt, completed.completedAt)

        val reopened = projectPlanTasks(listOf(completed), plan(1001L, "数学"), "account-a",
            mapOf("数学" to 7L), now = 300L).single()
        assertEquals(TaskStatus.TODO, reopened.status)
        assertNull(reopened.completedAt)
        assertEquals(3, reopened.completedPomodoros)
    }

    @Test
    fun projectionCarriesServerSlotAndStartTime() {
        val scheduled = plan(1001L, "数学 · 晨读").let { p ->
            p.copy(items = listOf(p.items.single().copy(slot = "morning", startTime = "08:00")))
        }

        val projected = projectPlanTasks(
            existing = emptyList(),
            plan = scheduled,
            accountGuid = "account-a",
            subjectIds = mapOf("数学" to 7L),
            now = 100L,
        ).single()

        assertEquals("morning", projected.planSlot)
        assertEquals("08:00", projected.planStartTime)
    }

    @Test
    fun projectionCarriesChapterKindMasteredAndCadence() {
        val withMeta = plan(1001L, "数学").let { p ->
            p.copy(items = listOf(p.items.single().copy(
                chapter = "极限与连续 · 练习", chapterKind = "practice", mastered = false, cadence = "weekly")))
        }
        val projected = projectPlanTasks(emptyList(), withMeta, "account-a", mapOf("数学" to 7L), now = 100L).single()
        assertEquals("极限与连续 · 练习", projected.planChapter)
        assertEquals("practice", projected.planChapterKind)
        assertEquals(false, projected.planMastered)
        assertEquals("weekly", projected.planCadence)
    }

    @Test
    fun serverCompletionTimeOverridesPlanDayAndLocalTime() {
        val completedAt = 1_790_000_000_000L
        val completedPlan = plan(1001L, "数学").copy(
            items = listOf(plan(1001L, "数学").items.single().copy(
                status = "done", completedAt = completedAt))
        )
        val projected = projectPlanTasks(emptyList(), completedPlan, "account-a",
            mapOf("数学" to 7L), now = completedAt + 1000L).single()
        assertEquals(completedAt, projected.completedAt)
    }

    @Test
    fun historicalServerCompletionUsesPlanDayNotToday() {
        val completedPlan = plan(1001L, "数学").copy(
            items = listOf(plan(1001L, "数学").items.single().copy(status = "done"))
        )
        val projected = projectPlanTasks(emptyList(), completedPlan, "account-a",
            mapOf("数学" to 7L), now = 1_790_000_000_000L).single()

        assertEquals(TaskStatus.DONE, projected.status)
        assertEquals(projected.dueAt, projected.completedAt)
    }

    @Test
    fun onlyServerPlanItemsRequireCloudCompletion() {
        assertEquals(false, TaskEntity(subjectId = 7L, title = "手工任务").isServerPlanItem())
        assertEquals(true, planTask(11L, 42L, 1001L).isServerPlanItem())
    }

    @Test
    fun stalePlanTaskRemovedWhenItemDisappears() {
        val existing = listOf(
            planTask(id = 11L, planId = 42L, planItemId = 1001L),
            planTask(id = 12L, planId = 42L, planItemId = 1002L),
        )

        val stale = stalePlanTaskIds(
            existing = existing,
            accountGuid = "account-a",
            plan = plan(itemId = 1001L, title = "数学 · 基础梳理"),
        )

        assertEquals(listOf(12L), stale)
    }

    @Test
    fun otherAccountAndManualTasksAreNeverRemoved() {
        val manual = TaskEntity(id = 10L, subjectId = 7L, title = "手工任务")
        val existing = listOf(
            manual,
            planTask(id = 11L, planId = 42L, planItemId = 1001L),
            planTask(id = 13L, planId = 42L, planItemId = 1003L, accountGuid = "account-b"),
        )

        val stale = stalePlanTaskIds(
            existing = existing,
            accountGuid = "account-a",
            plan = plan(itemId = 1001L, title = "数学 · 基础梳理"),
        )

        assertEquals(emptyList<Long>(), stale)
    }

    @Test
    fun completedTasksFromPreviousPlanVersionArePreserved() {
        val existing = listOf(
            planTask(id = 20L, planId = 41L, planItemId = 899L).copy(status = TaskStatus.DONE),
            planTask(id = 21L, planId = 41L, planItemId = 900L),
        )

        val stale = stalePlanTaskIds(
            existing = existing,
            accountGuid = "account-a",
            plan = plan(itemId = 1001L, title = "数学 · 基础梳理"),
        )

        assertEquals(listOf(21L), stale)
    }

    @Test
    fun completedDisappearedItemKeepsItsLocalTaskId() {
        val completed = planTask(id = 22L, planId = 42L, planItemId = 1002L)
            .copy(status = TaskStatus.DONE, completedPomodoros = 3)
        val plan = plan(itemId = 1001L, title = "数学 · 基础梳理")

        assertEquals(emptyList<Long>(), stalePlanTaskIds(listOf(completed), "account-a", plan))
        val projected = projectPlanTasks(listOf(completed), plan, "account-a", emptyMap(), now = 100L)
        assertEquals(22L, projected.first().id)
        assertEquals(3, projected.first().completedPomodoros)
    }

    @Test
    fun previousPlanVersionTasksAreRemoved() {
        val existing = listOf(
            planTask(id = 21L, planId = 41L, planItemId = 900L),
        )

        val stale = stalePlanTaskIds(
            existing = existing,
            accountGuid = "account-a",
            plan = plan(itemId = 1001L, title = "数学 · 基础梳理"),
        )

        assertEquals(listOf(21L), stale)
    }

    @Test
    fun projectRemovesStaleItemAndKeepsManualAndOtherAccountTasks() {
        val manual = TaskEntity(id = 10L, subjectId = 7L, title = "手工任务")
        val existing = listOf(
            manual,
            planTask(id = 11L, planId = 42L, planItemId = 1001L),
            planTask(id = 12L, planId = 42L, planItemId = 1002L),
            planTask(id = 13L, planId = 42L, planItemId = 1003L, accountGuid = "account-b"),
        )

        val result = projectPlanTasks(
            existing = existing,
            plan = plan(itemId = 1001L, title = "数学 · 基础梳理"),
            accountGuid = "account-a",
            subjectIds = mapOf("数学" to 7L),
            now = 100L,
        )

        assertEquals(listOf(10L, 11L, 13L), result.map { it.id })
        assertEquals("手工任务", result.first { it.id == 10L }.title)
    }

    private fun planTask(
        id: Long,
        planId: Long,
        planItemId: Long,
        accountGuid: String = "account-a",
    ) = TaskEntity(
        id = id,
        subjectId = 7L,
        title = "数学 · 计划任务",
        accountGuid = accountGuid,
        planId = planId,
        planItemId = planItemId,
    )

    private fun plan(itemId: Long, title: String) = PlanDto(
        id = 42L,
        title = "阶段计划",
        startDate = "2026-09-01",
        examDate = "2027-12-18",
        items = listOf(
            PlanItemDto(
                id = itemId,
                subject = "数学",
                title = title,
                planDate = "2026-09-26",
                minutes = 50,
            )
        )
    )
}
