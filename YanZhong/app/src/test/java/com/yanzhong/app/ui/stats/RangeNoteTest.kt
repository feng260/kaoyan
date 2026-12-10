package com.yanzhong.app.ui.stats

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId

class RangeNoteTest {

    private val zone = ZoneId.of("Asia/Shanghai")

    @Test
    fun `今日无记录时给出空态文案`() {
        assertEquals(
            "今天还没有专注记录",
            rangeNote(StatsUiState(range = StatsRange.TODAY), zone)
        )
    }

    @Test
    fun `今日给出较昨日增减`() {
        val state = StatsUiState(
            range = StatsRange.TODAY,
            focusMin = 25,
            lastDayMin = 10
        )
        assertEquals("较昨日 ▲ 15m", rangeNote(state, zone))
    }

    @Test
    fun `今日与昨日相同时标注持平`() {
        val state = StatsUiState(
            range = StatsRange.TODAY,
            focusMin = 25,
            lastDayMin = 25
        )
        assertEquals("较昨日 持平", rangeNote(state, zone))
    }

    @Test
    fun `本周与本月保留环比`() {
        val week = StatsUiState(
            range = StatsRange.WEEK,
            focusMin = 70,
            lastWeekMin = 0
        )
        assertEquals("较上周 ▲ 1h 10m", rangeNote(week, zone))

        val month = StatsUiState(
            range = StatsRange.MONTH,
            focusMin = 25,
            lastMonthMin = 50
        )
        assertEquals("较上月 ▼ 25m", rangeNote(month, zone))
    }

    @Test
    fun `累计无记录时给出空态文案`() {
        assertEquals(
            "还没有专注记录",
            rangeNote(StatsUiState(range = StatsRange.ALL), zone)
        )
    }

    @Test
    fun `累计给出起始日期与总专注天数`() {
        val first = LocalDate.of(2026, 10, 1)
            .atStartOfDay(zone)
            .toInstant()
            .toEpochMilli()
        val state = StatsUiState(
            range = StatsRange.ALL,
            focusMin = 300,
            rangeFocusDays = 12,
            firstSessionAt = first
        )
        assertEquals("从 2026-10-01 开始 · 共 12 天有专注", rangeNote(state, zone))
    }
}