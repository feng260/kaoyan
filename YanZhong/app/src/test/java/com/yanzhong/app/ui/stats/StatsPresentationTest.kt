package com.yanzhong.app.ui.stats

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StatsPresentationTest {
    @Test
    fun noValidSessionsUsesCompactEmptyState() {
        assertFalse(StatsUiState().hasFocusRecords())
    }

    @Test
    fun historicalSessionsKeepFullChartsWhenSelectedRangeIsEmpty() {
        val state = StatsUiState(
            focusMin = 0,
            pomodoroCount = 0,
            records = FocusRecords(totalSessions = 3, activeDays = 2)
        )

        assertTrue(state.hasFocusRecords())
    }
}
