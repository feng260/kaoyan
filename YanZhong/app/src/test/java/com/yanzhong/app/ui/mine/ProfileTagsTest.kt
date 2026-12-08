package com.yanzhong.app.ui.mine

import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfileTagsTest {
    private val start = LocalDate.of(2026, 12, 8)

    @Test
    fun sameDayKeepsStableTags() {
        assertEquals(motivationalTagsFor(start), motivationalTagsFor(start))
    }

    @Test
    fun nextDayRotatesTags() {
        assertNotEquals(motivationalTagsFor(start), motivationalTagsFor(start.plusDays(1)))
    }

    @Test
    fun tagsRepeatAfterSixteenDays() {
        assertEquals(motivationalTagsFor(start), motivationalTagsFor(start.plusDays(16)))
    }

    @Test
    fun everyDailyGroupHasThreeDistinctNonBlankTags() {
        val groups = (0 until 16).map { motivationalTagsFor(start.plusDays(it.toLong())) }

        assertEquals(16, groups.distinct().size)
        groups.forEach { tags ->
            assertEquals(3, tags.size)
            assertEquals(3, tags.distinct().size)
            assertTrue(tags.all { it.isNotBlank() })
        }
    }
}
