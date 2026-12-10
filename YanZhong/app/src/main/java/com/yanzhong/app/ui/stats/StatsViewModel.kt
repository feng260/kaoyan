package com.yanzhong.app.ui.stats

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.yanzhong.app.YanZhongApp
import com.yanzhong.app.data.db.SubjectEntity
import com.yanzhong.app.data.db.SubjectDuration
import com.yanzhong.app.data.db.TaskEntity
import com.yanzhong.app.data.db.DayDuration
import com.yanzhong.app.data.db.HourDuration
import com.yanzhong.app.data.remote.ApiClient
import com.yanzhong.app.data.remote.CheckupResp
import com.yanzhong.app.data.remote.TokenStore
import com.yanzhong.app.timer.streakDays
import com.yanzhong.app.util.TimeUtils
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId

enum class StatsRange(val label: String) {
    TODAY("今日"), WEEK("本周"), MONTH("本月"), ALL("累计")
}

/** 累计专注纪录:最长单次 / 最佳单日 / 日均 / 累计天数(全量 valid 会话统计) */
data class FocusRecords(
    val longestSessionMin: Int = 0,
    val bestDayMin: Int = 0,
    val bestDayLabel: String = "",
    val avgPerDayMin: Int = 0,
    val activeDays: Int = 0,
    val totalSessions: Int = 0
)

/** 周几净专注(1=周一 … 7=周日) */
data class WeekdayStat(val weekday: Int, val totalMin: Int)

data class StatsUiState(
    val range: StatsRange = StatsRange.TODAY,
    val focusMin: Int = 0,
    val pomodoroCount: Int = 0,
    /** 当前范围内有有效专注的自然日数:概览第四格随筛选变化 */
    val rangeFocusDays: Int = 0,
    /** 昨日净专注:今日范围环比用 */
    val lastDayMin: Int = 0,
    /** 第一条有效专注的时间:累计范围起始日期用;无记录为 null */
    val firstSessionAt: Long? = null,
    val perSubject: List<SubjectDuration> = emptyList(),
    val subjects: List<SubjectEntity> = emptyList(),
    val trend: List<DayDuration> = emptyList(),          // 近 14 天
    val hourly: List<HourDuration> = emptyList(),       // 近 30 天
    val streak: Int = 0,
    val tasksDone: Int = 0,
    val tasksOpen: Int = 0,
    val taskRateLabel: String = "--",
    val weekGoalMin: Int = 37 * 60,
    val lastWeekMin: Int = 0,
    val lastMonthMin: Int = 0,
    val abandoned: Int = 0,
    val abandonReasons: List<Pair<String, Int>> = emptyList(),
    val heatmap: List<DayDuration> = emptyList(),   // 近 15 周(105 天)打卡热力
    val records: FocusRecords = FocusRecords(),
    val weekday: List<WeekdayStat> = emptyList(),
    val weeklyReport: WeeklyReport = WeeklyReport(
        weekStart = java.time.LocalDate.MIN,
        dailyMinutes = List(7) { 0 },
        totalMinutes = 0,
        activeDays = 0,
        subjectMinutes = emptyMap(),
        peakHour = null,
        goalMinutes = 0,
        goalConfigured = false,
    )
)

internal fun StatsUiState.hasFocusRecords(): Boolean = records.totalSessions > 0

/** 服务端本周执行情况:未登录/失败/成功三态;失败只影响这张卡,本机图表照常 */
data class ServerExecutionState(
    val loading: Boolean = true,
    val checkup: CheckupResp? = null,
    val error: String = "",
    val loggedOut: Boolean = false
)

@OptIn(ExperimentalCoroutinesApi::class)
class StatsViewModel(app: Application) : AndroidViewModel(app) {
    private val container = app as YanZhongApp
    private val repo = container.repository

    private val _range = MutableStateFlow(StatsRange.TODAY)
    val range = _range.asStateFlow()

    private val _server = MutableStateFlow(ServerExecutionState())
    val server: StateFlow<ServerExecutionState> = _server.asStateFlow()

    private fun windowOf(range: StatsRange): Pair<Long, Long> = when (range) {
        StatsRange.TODAY -> TimeUtils.dayStartOf() to TimeUtils.dayEndOf()
        StatsRange.WEEK -> TimeUtils.weekStartOf() to TimeUtils.weekEndOf()
        StatsRange.MONTH -> TimeUtils.monthStartOf() to TimeUtils.monthEndOf()
        StatsRange.ALL -> 0L to Long.MAX_VALUE
    }

    private data class RangeData(
        val focusMin: Int,
        val pomodoroCount: Int,
        val perSubject: List<SubjectDuration>,
        val tasksDone: List<TaskEntity>,
        val tasksOpen: List<TaskEntity>,
        val focusDays: Int = 0
    )

    private val rangeData = _range.flatMapLatest { range ->
        val (from, to) = windowOf(range)
        val doneFlow = container.database.taskDao()
            .observeDoneBetween(from, to)
        val openFlow = container.database.taskDao().observeDueBetween(from, to)
        val core = combine(
            repo.observeDurationMin(from, to),
            repo.observeCount(from, to),
            repo.observePerSubject(from, to),
            doneFlow,
            openFlow
        ) { duration, count, perSubject, done, open ->
            RangeData(duration, count, perSubject, done, open)
        }
        combine(core, repo.observeRangeActiveDays(from, to)) { data, focusDays ->
            data.copy(focusDays = focusDays)
        }
    }

    private data class StatsContext(
        val subjects: List<SubjectEntity>,
        val trend: List<DayDuration>,
        val hourly: List<HourDuration>,
        val heatmap: List<DayDuration>
    )

    private val fourFlows = combine(
        repo.observeSubjects(),
        repo.observeDailyTrend(TimeUtils.daysAgoStart(13), Long.MAX_VALUE),
        repo.observeHourly(TimeUtils.daysAgoStart(29), Long.MAX_VALUE),
        repo.observeDailyTrend(TimeUtils.daysAgoStart(104), Long.MAX_VALUE)
    ) { subjects, trend, hourly, heatmap ->
        StatsContext(subjects, trend, hourly, heatmap)
    }

    private val streakFlow = repo.observeActiveDays(0)

    /** 周报/月报数据:目标分钟、上周/上月分钟(环比)、本周/本月专注天数 */
    private data class WeekReport(
        val goalMin: Int = 37 * 60,
        val lastWeekMin: Int = 0,
        val lastMonthMin: Int = 0,
        val lastDayMin: Int = 0,
        val firstSessionAt: Long? = null,
        val abandoned: Int = 0,
        val abandonReasons: List<Pair<String, Int>> = emptyList(),
        val records: FocusRecords = FocusRecords(),
        val weekday: List<WeekdayStat> = emptyList(),
        val weekly: WeeklyReport = WeeklyReport(
            weekStart = java.time.LocalDate.MIN,
            dailyMinutes = List(7) { 0 },
            totalMinutes = 0,
            activeDays = 0,
            subjectMinutes = emptyMap(),
            peakHour = null,
            goalMinutes = 0,
            goalConfigured = false,
        )
    )

    private val weekReport = combine(
        repo.observeSessions(),
        container.settingsRepo.settings,
        repo.observeWeekPlanPomodoros(),
        flow {
            while (true) {
                emit(TimeUtils.now())
                delay(3600_000L)
            }
        }
    ) { sessions, settings, planWeekPomodoros, now ->
        // 周目标:本周有计划任务就按计划合计 × focusMinutes 推导,否则回退设置里的手动周目标(与首页同口径)
        val derivedGoalMin = (planWeekPomodoros * settings.currentPlan.focusMin).takeIf { it > 0 }
            ?: settings.weeklyGoalHours * 60
        // 口径与首页/统计页统一:startedAt BETWEEN 本周;中断数仅统计本周(而非全部历史)
        val weekStart = TimeUtils.weekStartOf(now)
        val weekEnd = weekStart + 7L * 24 * 3600 * 1000 - 1
        val lastWeekStart = weekStart - 7L * 24 * 3600 * 1000
        val broken = sessions.filter { !it.valid && it.startedAt in weekStart..weekEnd }
        val monthStart = TimeUtils.monthStartOf(now)
        val lastMonthStart = TimeUtils.monthStartOf(monthStart - 1)
        val lastMonthEnd = TimeUtils.monthEndOf(monthStart - 1)
        // 累计纪录 + 周几分布(全量 valid 会话,不随 range 切换)
        val zone = ZoneId.systemDefault()
        val weeklyReport = buildWeeklyReport(
            sessions = sessions,
            weekStart = Instant.ofEpochMilli(weekStart).atZone(zone).toLocalDate(),
            goalMinutes = derivedGoalMin,
            zone = zone,
        )
        val valid = sessions.filter { it.valid }
        val dayStart = TimeUtils.dayStartOf(now)
        val lastDayMin = valid
            .filter { it.startedAt in (dayStart - 24L * 3600 * 1000) until dayStart }
            .sumOf { it.durationMin }
        val daySums = valid.groupBy { TimeUtils.dayStartOf(it.startedAt) }
            .mapValues { (_, list) -> list.sumOf { it.durationMin } }
        val bestDay = daySums.maxByOrNull { it.value }
        WeekReport(
            goalMin = derivedGoalMin,
            lastWeekMin = sessions
                .filter { it.valid && it.startedAt in lastWeekStart until weekStart }
                .sumOf { it.durationMin },
            lastMonthMin = sessions
                .filter { it.valid && it.startedAt in lastMonthStart..lastMonthEnd }
                .sumOf { it.durationMin },
            lastDayMin = lastDayMin,
            firstSessionAt = valid.minOfOrNull { it.startedAt },
            abandoned = broken.size,
            abandonReasons = broken
                .groupingBy { it.abandonReason ?: "未填写" }
                .eachCount()
                .toList()
                .sortedByDescending { it.second }
                .take(3),
            records = FocusRecords(
                longestSessionMin = valid.maxOfOrNull { it.durationMin } ?: 0,
                bestDayMin = bestDay?.value ?: 0,
                bestDayLabel = bestDay?.key?.let { TimeUtils.formatMonthDay(it) } ?: "",
                avgPerDayMin = if (daySums.isEmpty()) 0 else valid.sumOf { it.durationMin } / daySums.size,
                activeDays = daySums.size,
                totalSessions = valid.size
            ),
            weekday = (1..7).map { wd ->
                WeekdayStat(
                    wd,
                    valid.filter {
                        Instant.ofEpochMilli(it.startedAt).atZone(zone).dayOfWeek.value == wd
                    }.sumOf { it.durationMin }
                )
            },
            weekly = weeklyReport
        )
    }

    val uiState: StateFlow<StatsUiState> = combine(
        rangeData,
        fourFlows,
        streakFlow,
        weekReport
    ) { data, ctx, activeDays, report ->
        StatsUiState(
            range = _range.value,
            focusMin = data.focusMin,
            pomodoroCount = data.pomodoroCount,
            rangeFocusDays = data.focusDays,
            lastDayMin = report.lastDayMin,
            firstSessionAt = report.firstSessionAt,
            perSubject = data.perSubject,
            subjects = ctx.subjects,
            trend = ctx.trend,
            hourly = ctx.hourly,
            streak = streakDays(activeDays),
            tasksDone = data.tasksDone.size,
            tasksOpen = data.tasksOpen.size,
            taskRateLabel = rateLabel(data.tasksDone.size, data.tasksOpen.size),
            weekGoalMin = report.goalMin,
            lastWeekMin = report.lastWeekMin,
            lastMonthMin = report.lastMonthMin,
            abandoned = report.abandoned,
            abandonReasons = report.abandonReasons,
            heatmap = ctx.heatmap,
            records = report.records,
            weekday = report.weekday,
            weeklyReport = report.weekly
        )
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), StatsUiState())

    private fun rateLabel(done: Int, open: Int): String {
        val total = done + open
        if (total == 0) return "--"
        return "${done * 100 / total}%"
    }

    fun selectRange(range: StatsRange) {
        _range.value = range
    }

    /** 拉取服务端本周执行情况;未登录直接给引导文案,不发起请求 */
    fun refreshServer() {
        viewModelScope.launch {
            if (TokenStore.currentAccess() == null) {
                _server.value = ServerExecutionState(loading = false, loggedOut = true)
                return@launch
            }
            _server.update { it.copy(loading = true, error = "", loggedOut = false) }
            runCatching {
                ApiClient.api().planCheckup(
                    tzOffset = TimeUtils.currentTzOffsetMinutes(),
                    notify = 0
                )
            }.fold({ checkup ->
                _server.value = ServerExecutionState(loading = false, checkup = checkup)
            }, { _ ->
                _server.value = ServerExecutionState(
                    loading = false,
                    error = "暂时读不到服务端执行情况"
                )
            })
        }
    }
}
