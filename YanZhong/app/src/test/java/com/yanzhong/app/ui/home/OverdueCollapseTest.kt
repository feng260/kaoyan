package com.yanzhong.app.ui.home

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OverdueCollapseTest {
    @Test
    fun fewOverdueTasksStayExpanded() {
        assertTrue(overdueExpandedByDefault(1))
        assertTrue(overdueExpandedByDefault(2))
        assertTrue(overdueExpandedByDefault(3))
    }

    @Test
    fun manyOverdueTasksStartCollapsed() {
        assertFalse(overdueExpandedByDefault(4))
        assertFalse(overdueExpandedByDefault(12))
    }
}
