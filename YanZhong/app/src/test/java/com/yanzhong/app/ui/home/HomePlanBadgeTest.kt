package com.yanzhong.app.ui.home

import com.yanzhong.app.ui.plan.planTaskBadges
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class HomePlanBadgeTest {
    @Test
    fun planTaskBadgesCombineChapterAndCadence() {
        val badges = planTaskBadges(chapterKind = "practice", mastered = false, cadence = "weekly")
        assertEquals(listOf("练习", "回炉"), badges.map { it.text })
        assertTrue(badges.last().emphasized)
    }

    @Test
    fun manualTasksHaveNoBadges() {
        assertTrue(planTaskBadges(null, false, null).isEmpty())
    }
}