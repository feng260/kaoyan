package com.yanzhong.app.ui.plan

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.yanzhong.app.data.remote.AdjustmentDto
import com.yanzhong.app.data.remote.ApiClient
import com.yanzhong.app.data.remote.CompletenessReportDto
import com.yanzhong.app.data.remote.PlanDto
import com.yanzhong.app.data.remote.TemplateAdjustBody
import com.yanzhong.app.data.remote.TemplateAdjustResponseDto
import com.yanzhong.app.data.remote.TemplateAvailDayDto
import com.yanzhong.app.data.remote.TemplateCommitmentDto
import com.yanzhong.app.data.remote.TemplateConfirmBody
import com.yanzhong.app.data.remote.TemplateExtrasDto
import com.yanzhong.app.data.remote.TemplateGenerateBody
import com.yanzhong.app.data.remote.TemplateInputBody
import com.yanzhong.app.data.remote.TemplateInputDto
import com.yanzhong.app.data.remote.TemplateOptionSelectBody
import com.yanzhong.app.data.remote.TemplatePlanStatsDto
import com.yanzhong.app.data.remote.TemplateStyleBriefDto
import com.yanzhong.app.data.remote.TemplateStyleDto
import com.yanzhong.app.data.remote.TemplateWindowDto
import com.yanzhong.app.data.remote.apiErrorMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import retrofit2.HttpException

data class TemplateUiState(
    val targetType: String = "考研",
    val loading: Boolean = true,
    val loadError: String? = null,
    val input: TemplateInputDto = TemplateInputDto(),
    val completeness: CompletenessReportDto = CompletenessReportDto(),
    val styleBrief: TemplateStyleBriefDto = TemplateStyleBriefDto(),
    val styles: List<TemplateStyleDto> = emptyList(),
    val activePlan: PlanDto? = null,
    val comparePlan: PlanDto? = null,
    val serverDraftPlan: PlanDto? = null,
    val draft: PlanDto? = null,
    val draftStats: TemplatePlanStatsDto? = null,
    val draftStyleName: String = "",
    val previewingServerDraft: Boolean = false,
    val prechecking: Boolean = false,
    val generating: Boolean = false,
    val confirming: Boolean = false,
    val confirmed: Boolean = false,
    val showIncompleteAlert: Boolean = false,
    val adjustMode: Boolean = false,
    val adjustChoice: String = "lighter",
    val adjustDays: Int = 7,
    val adjustReason: String = "",
    val adjusting: Boolean = false,
    val selectingOption: Boolean = false,
    val confirmingAdjust: Boolean = false,
    val adjustment: AdjustmentDto? = null,
    val adjustmentReply: String? = null,
    val latestAppliedAdjustment: AdjustmentDto? = null,
    val undoingAdjust: Boolean = false,
    val error: String? = null,
    val notice: String? = null,
)

class TemplatePlanViewModel : ViewModel() {
    private val _ui = MutableStateFlow(TemplateUiState())
    val ui: StateFlow<TemplateUiState> = _ui.asStateFlow()

    private val errorJson = Json { ignoreUnknownKeys = true }
    private var precheckJob: Job? = null
    private var formVersion = 0L
    private var initialized = false

    fun init(initialTargetType: String = "", initialMode: String = "") {
        if (initialMode == "adjust") {
            _ui.update { it.copy(adjustMode = true) }
        }
        if (initialized) {
            if (initialTargetType.isNotBlank() && _ui.value.targetType != initialTargetType && !_ui.value.generating) {
                selectTargetType(initialTargetType)
            }
            return
        }
        initialized = true
        loadContext(preferredTargetType = initialTargetType)
    }

    fun reload(preferredTargetType: String = "") {
        loadContext(preferredTargetType.ifBlank { _ui.value.input.targetType })
    }

    private fun loadContext(preferredTargetType: String) {
        viewModelScope.launch {
            _ui.update { it.copy(loading = true, loadError = null) }
            try {
                val res = ApiClient.api().templateContext(preferredTargetType.takeIf { it.isNotBlank() })
                val styles = res.styles
                val input = res.input
                val matchedStyle = styles.firstOrNull { it.id == res.completeness.styleId }
                    ?: styles.firstOrNull { styleMatchesTarget(it, input.targetType) }
                val realActive = runCatching { ApiClient.api().getActivePlan().plan }.getOrNull()
                _ui.update {
                    it.copy(
                        loading = false,
                        targetType = input.targetType,
                        input = input,
                        completeness = res.completeness,
                        styleBrief = matchedStyle?.toBrief() ?: TemplateStyleBriefDto(
                            name = res.completeness.styleName,
                            tagline = res.completeness.styleTagline,
                        ),
                        styles = styles,
                        activePlan = res.activePlan ?: realActive?.takeIf { p -> p.source == "rule" },
                        comparePlan = realActive,
                        serverDraftPlan = res.draftPlan,
                    )
                }
                if (!res.completeness.canGenerate) schedulePrecheck(immediate = true)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _ui.update { it.copy(loading = false, loadError = e.apiErrorMessage()) }
            }
            try {
                val latest = ApiClient.api().templateLatestAdjustment().adjustment
                if (latest?.status == "applied") {
                    _ui.update { it.copy(latestAppliedAdjustment = latest) }
                }
            } catch (_: Exception) {
            }
        }
    }

    private fun styleMatchesTarget(style: TemplateStyleDto, targetType: String): Boolean = when (style.id) {
        "kaoyan-408" -> targetType == "考研" && _ui.value.input.subjects.any { it.contains("408") || it == "数据结构" }
        "kaoyan-standard" -> targetType == "考研"
        "kaogong" -> targetType == "考公"
        "fakao" -> targetType == "法考"
        "zhuanshengben" -> targetType == "专升本"
        else -> targetType == "其他"
    }

    private fun TemplateStyleDto.toBrief() = TemplateStyleBriefDto(id = id, name = name, shortName = shortName, tagline = tagline)

    private fun updateInput(transform: (TemplateInputDto) -> TemplateInputDto, immediatePrecheck: Boolean = false) {
        val next = transform(_ui.value.input)
        _ui.update { it.copy(input = next, error = null) }
        schedulePrecheck(immediate = immediatePrecheck)
    }

    private fun schedulePrecheck(immediate: Boolean = false) {
        precheckJob?.cancel()
        val version = ++formVersion
        precheckJob = viewModelScope.launch {
            try {
                if (!immediate) delay(450)
                if (version != formVersion) return@launch
                _ui.update { it.copy(prechecking = true) }
                val snapshot = _ui.value.input
                val res = ApiClient.api().templatePrecheck(TemplateInputBody(input = snapshot))
                if (version != formVersion) return@launch
                val matchedStyle = _ui.value.styles.firstOrNull { it.id == res.completeness.styleId }
                _ui.update {
                    it.copy(
                        prechecking = false,
                        completeness = res.completeness,
                        styleBrief = matchedStyle?.toBrief() ?: it.styleBrief,
                    )
                }
            } catch (e: CancellationException) {
                _ui.update { it.copy(prechecking = false) }
                throw e
            } catch (e: Exception) {
                if (version == formVersion) _ui.update { it.copy(prechecking = false) }
            }
        }
    }

    fun selectTargetType(targetType: String) {
        val current = _ui.value.input
        if (current.targetType == targetType) return
        val defaultSubjects = when (targetType) {
            "考研" -> defaultKaoyanSubjects(current)
            "考公" -> listOf("行测·言语理解", "行测·判断推理", "行测·资料分析", "行测·数量关系", "申论")
            "法考" -> listOf("刑法", "民法", "刑诉法", "民诉法", "行政法", "商经法", "理论法", "三国法")
            "专升本" -> listOf("高等数学", "英语", "计算机基础")
            else -> listOf("专业课", "英语")
        }
        updateInput(
            {
                current.copy(
                    targetType = targetType,
                    subjects = defaultSubjects,
                    weakSubjects = current.weakSubjects.filter { defaultSubjects.contains(it) },
                    subjectProgress = current.subjectProgress.filterKeys { defaultSubjects.contains(it) },
                    checkpointExamDate = if (targetType == "法考") current.checkpointExamDate else "",
                    checkpointExamLabel = if (targetType == "法考") current.checkpointExamLabel else "",
                    extras = TemplateExtrasDto(province = current.extras.province),
                )
            },
            immediatePrecheck = true,
        )
    }

    private fun defaultKaoyanSubjects(current: TemplateInputDto): List<String> {
        val s = current.subjects
        val has408 = s.any { it.contains("408") || it in listOf("数据结构", "计算机组成原理", "操作系统", "计算机网络") }
        return if (has408 || s.isEmpty()) {
            if (has408) s else listOf("数据结构", "计算机组成原理", "操作系统", "计算机网络", "数学二", "英语二", "政治")
        } else {
            s
        }
    }

    fun chooseStylePreset(style: TemplateStyleDto) {
        val current = _ui.value.input
        val target = when (style.id) {
            "kaoyan-408", "kaoyan-standard" -> "考研"
            "kaogong" -> "考公"
            "fakao" -> "法考"
            "zhuanshengben" -> "专升本"
            else -> "其他"
        }
        val subs = when (style.id) {
            "kaoyan-408" -> listOf("数据结构", "计算机组成原理", "操作系统", "计算机网络", "数学二", "英语一", "政治")
            else -> style.defaultSubjects
        }
        updateInput(
            {
                current.copy(
                    targetType = target,
                    subjects = subs.ifEmpty { current.subjects },
                    weakSubjects = current.weakSubjects.filter { subs.contains(it) },
                    subjectProgress = current.subjectProgress.filterKeys { subs.contains(it) },
                    checkpointExamDate = if (target == "法考") current.checkpointExamDate else "",
                    checkpointExamLabel = if (target == "法考") current.checkpointExamLabel else "",
                    extras = current.extras.copy(cBasic = if (style.id == "kaoyan-408") current.extras.cBasic else null),
                )
            },
            immediatePrecheck = true,
        )
    }

    fun fillRecommendedSubjects() {
        val recommended = _ui.value.completeness.recommendedSubjects
        if (recommended.isEmpty()) return
        updateInput(
            {
                it.copy(
                    subjects = (it.subjects + recommended).distinct().take(12),
                    weakSubjects = it.weakSubjects.filter { s -> (it.subjects + recommended).contains(s) },
                )
            },
            immediatePrecheck = true,
        )
    }

    fun addSubject(raw: String) {
        val name = raw.trim().take(16)
        if (name.isEmpty()) return
        updateInput({ it.copy(subjects = (it.subjects + name).distinct().take(12)) }, immediatePrecheck = true)
    }

    fun removeSubject(subject: String) {
        updateInput(
            {
                it.copy(
                    subjects = it.subjects.filterNot { s -> s == subject },
                    weakSubjects = it.weakSubjects.filterNot { s -> s == subject },
                    subjectProgress = it.subjectProgress - subject,
                )
            },
            immediatePrecheck = true,
        )
    }

    fun toggleWeak(subject: String) {
        updateInput(
            {
                val next = if (it.weakSubjects.contains(subject)) it.weakSubjects - subject else it.weakSubjects + subject
                it.copy(weakSubjects = next)
            },
            immediatePrecheck = true,
        )
    }

    fun setProgress(subject: String, level: String?) {
        updateInput(
            {
                val map = it.subjectProgress.toMutableMap()
                if (level.isNullOrBlank()) map.remove(subject) else map[subject] = level
                it.copy(subjectProgress = map)
            },
            immediatePrecheck = true,
        )
    }

    fun setExamDate(iso: String) = updateInput({ it.copy(examDate = iso) }, immediatePrecheck = true)

    fun setCheckpointDate(iso: String) = updateInput({ it.copy(checkpointExamDate = iso) }, immediatePrecheck = true)

    fun updateCheckpointLabel(text: String) = updateInput({ it.copy(checkpointExamLabel = text.take(20)) })

    fun setFoundation(level: String) = updateInput({ it.copy(foundation = level) }, immediatePrecheck = true)

    fun setDailyMinutes(minutes: Int?) = updateInput({ it.copy(dailyMinutes = minutes) }, immediatePrecheck = true)

    fun applySchedulePreset(preset: String) {
        val days: List<TemplateAvailDayDto> = when (preset) {
            "school_morning_night" -> (1..7).map {
                TemplateAvailDayDto(it, listOf(TemplateWindowDto("06:50", "07:50"), TemplateWindowDto("19:00", "22:00")))
            }
            "school_noon_night" -> (1..7).map {
                TemplateAvailDayDto(it, listOf(TemplateWindowDto("12:20", "13:20"), TemplateWindowDto("19:00", "22:30")))
            }
            "worknight_weekend" -> (1..7).map { d ->
                if (d <= 5) TemplateAvailDayDto(d, listOf(TemplateWindowDto("19:30", "22:30")))
                else TemplateAvailDayDto(d, listOf(TemplateWindowDto("09:00", "11:30"), TemplateWindowDto("14:00", "17:00")))
            }
            else -> (1..7).map {
                TemplateAvailDayDto(it, listOf(TemplateWindowDto("08:00", "11:30"), TemplateWindowDto("14:00", "17:00"), TemplateWindowDto("19:00", "21:30")))
            }
        }
        updateInput(
            {
                it.copy(
                    availability = days,
                    studyWindows = deriveStudyWindows(days),
                )
            },
            immediatePrecheck = true,
        )
    }

    private fun deriveStudyWindows(days: List<TemplateAvailDayDto>): List<String> {
        val tags = linkedSetOf<String>()
        days.flatMap { d -> d.windows }.forEach { w ->
            val h = w.start.substringBefore(":").toIntOrNull() ?: return@forEach
            when {
                h < 9 -> tags.add("早晨")
                h in 9..11 -> tags.add("上午")
                h in 12..17 -> tags.add("下午")
                h >= 18 -> tags.add("晚上")
            }
        }
        return tags.toList().ifEmpty { listOf("晚上") }
    }

    fun addAvailabilityWindow(weekday: Int, start: String, end: String) {
        updateInput(
            { input ->
                val map = input.availability.associateBy { it.weekday }.toMutableMap()
                val old = map[weekday]?.windows.orEmpty()
                if (old.any { it.start == start && it.end == end }) return@updateInput input
                map[weekday] = TemplateAvailDayDto(
                    weekday,
                    (old + TemplateWindowDto(start, end)).sortedBy { it.start },
                )
                val next = (1..7).mapNotNull { map[it] }.filter { it.windows.isNotEmpty() }
                input.copy(availability = next, studyWindows = deriveStudyWindows(next))
            },
            immediatePrecheck = true,
        )
    }

    fun removeAvailabilityWindow(weekday: Int, start: String, end: String) {
        updateInput(
            { input ->
                val next = input.availability.map { d ->
                    if (d.weekday != weekday) d else d.copy(windows = d.windows.filterNot { w -> w.start == start && w.end == end })
                }.filter { it.windows.isNotEmpty() }
                input.copy(availability = next, studyWindows = deriveStudyWindows(next))
            },
            immediatePrecheck = true,
        )
    }

    fun addCommitment(weekday: Int, start: String, end: String, label: String) {
        if (!start.isValidHm() || !end.isValidHm() || start >= end) {
            _ui.update { it.copy(error = "固定占用时间格式应为 HH:mm 且开始早于结束，例如 19:00 - 20:30") }
            return
        }
        updateInput(
            {
                it.copy(
                    fixedCommitments = (it.fixedCommitments + TemplateCommitmentDto(weekday, start, end, label.trim().ifBlank { "固定安排" }.take(20)))
                        .take(21),
                )
            },
            immediatePrecheck = true,
        )
    }

    private fun String.isValidHm(): Boolean = matches(Regex("^([01]\\d|2[0-3]):[0-5]\\d$"))

    fun removeCommitment(index: Int) {
        updateInput(
            {
                it.copy(fixedCommitments = it.fixedCommitments.filterIndexed { i, _ -> i != index })
            },
            immediatePrecheck = true,
        )
    }

    fun setCrossMajor(value: Boolean) = updateInput({ it.copy(extras = it.extras.copy(crossMajor = value)) }, immediatePrecheck = true)

    fun setCBasic(value: String) = updateInput({ it.copy(extras = it.extras.copy(cBasic = value)) }, immediatePrecheck = true)

    fun setMathCategory(value: String?) = updateInput({ it.copy(extras = it.extras.copy(mathCategory = value)) }, immediatePrecheck = true)

    fun setObjectivePassed(value: Boolean) = updateInput({ it.copy(extras = it.extras.copy(objectivePassed = value)) }, immediatePrecheck = true)

    fun setProvince(value: String) = updateInput({ it.copy(extras = it.extras.copy(province = value.take(20))) })

    fun setNote(value: String) = updateInput({ it.copy(extras = it.extras.copy(note = value.take(200))) })

    fun requestGenerate() {
        if (!_ui.value.completeness.canGenerate) {
            _ui.update { it.copy(showIncompleteAlert = true) }
            return
        }
        _ui.update { it.copy(showIncompleteAlert = false, generating = true, error = null) }
        val payload = _ui.value.input
        viewModelScope.launch {
            try {
                val res = ApiClient.api().templateGenerate(TemplateGenerateBody(input = payload))
                _ui.update {
                    it.copy(
                        generating = false,
                        draft = res.plan,
                        draftStats = res.stats,
                        draftStyleName = res.style.name,
                        previewingServerDraft = false,
                        completeness = res.completeness,
                        serverDraftPlan = null,
                        adjustment = null,
                        adjustMode = false,
                        notice = "已按「${res.style.name}」生成草稿，确认后才会替换当前正式计划",
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: HttpException) {
                if (e.code() == 422) {
                    val details = parseCompletenessDetails(e)
                    _ui.update {
                        it.copy(
                            generating = false,
                            completeness = details ?: it.completeness,
                            showIncompleteAlert = true,
                            error = details?.headline ?: e.apiErrorMessage(),
                        )
                    }
                } else {
                    _ui.update { it.copy(generating = false, error = e.apiErrorMessage()) }
                }
            } catch (e: Exception) {
                _ui.update { it.copy(generating = false, error = e.apiErrorMessage()) }
            }
        }
    }

    private fun parseCompletenessDetails(e: HttpException): CompletenessReportDto? {
        val raw = runCatching { e.response()?.errorBody()?.string() }.getOrNull() ?: return null
        return runCatching {
            val root = errorJson.parseToJsonElement(raw).jsonObject
            root["details"]?.let { errorJson.decodeFromJsonElement<CompletenessReportDto>(it) }
        }.getOrNull()
    }

    fun previewServerDraft() {
        val plan = _ui.value.serverDraftPlan ?: return
        _ui.update { it.copy(draft = plan, draftStats = null, draftStyleName = "已保存的模板草稿", previewingServerDraft = true) }
    }

    fun dismissDraftPreview() {
        _ui.update { it.copy(draft = null, previewingServerDraft = false) }
    }

    fun confirmDraft() {
        val draft = _ui.value.draft ?: return
        if (_ui.value.confirming) return
        _ui.update { it.copy(confirming = true, error = null) }
        viewModelScope.launch {
            try {
                val res = ApiClient.api().templateConfirm(TemplateConfirmBody(draft.id))
                _ui.update {
                    it.copy(
                        confirming = false,
                        confirmed = true,
                        activePlan = res.plan ?: it.activePlan,
                        comparePlan = res.plan ?: it.comparePlan,
                        draft = null,
                        serverDraftPlan = null,
                        previewingServerDraft = false,
                        adjustment = null,
                        latestAppliedAdjustment = null,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _ui.update { it.copy(confirming = false, error = e.apiErrorMessage()) }
            }
        }
    }

    fun consumeConfirmed() {
        _ui.update { it.copy(confirmed = false) }
    }

    fun clearDraftStateAfterConfirm() {
        _ui.update { it.copy(draft = null) }
    }

    fun setAdjustMode(active: Boolean) {
        _ui.update { it.copy(adjustMode = active) }
        if (active) loadActivePlanForAdjust()
    }

    fun setAdjustChoice(choice: String) = _ui.update { it.copy(adjustChoice = choice) }

    fun setAdjustDays(days: Int) = _ui.update { it.copy(adjustDays = days) }

    fun setAdjustReason(reason: String) = _ui.update { it.copy(adjustReason = reason.take(200)) }

    private fun loadActivePlanForAdjust() {
        viewModelScope.launch {
            try {
                val realActive = runCatching { ApiClient.api().getActivePlan().plan }.getOrNull()
                val templateActive = ApiClient.api().templateContext(_ui.value.input.targetType).activePlan
                val ruleActive = realActive?.takeIf { it.source == "rule" } ?: templateActive
                _ui.update { it.copy(activePlan = ruleActive ?: it.activePlan, comparePlan = realActive ?: it.comparePlan) }
            } catch (_: Exception) {
            }
        }
    }

    fun createAdjustment() {
        if (_ui.value.adjusting) return
        _ui.update { it.copy(adjusting = true, error = null) }
        val s = _ui.value
        viewModelScope.launch {
            try {
                val res = ApiClient.api().templateAdjust(
                    TemplateAdjustBody(
                        reason = s.adjustReason.trim().ifBlank { null },
                        days = s.adjustDays,
                        mode = s.adjustChoice,
                    )
                )
                _ui.update { it.copy(adjusting = false, adjustment = res.adjustment, adjustmentReply = res.reply) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _ui.update { it.copy(adjusting = false, error = e.apiErrorMessage()) }
            }
        }
    }

    fun selectAdjustmentOption(optionId: String) {
        val adj = _ui.value.adjustment ?: return
        if (_ui.value.selectingOption) return
        _ui.update { it.copy(selectingOption = true, error = null) }
        viewModelScope.launch {
            try {
                val res = ApiClient.api().templateSelectAdjustmentOption(adj.id, TemplateOptionSelectBody(optionId))
                _ui.update { it.copy(selectingOption = false, adjustment = res.adjustment ?: it.adjustment) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _ui.update { it.copy(selectingOption = false, error = e.apiErrorMessage()) }
            }
        }
    }

    fun dismissAdjustment() {
        _ui.update { it.copy(adjustment = null, adjustmentReply = null) }
    }

    fun confirmAdjustment() {
        val adj = _ui.value.adjustment ?: return
        if (_ui.value.confirmingAdjust) return
        _ui.update { it.copy(confirmingAdjust = true, error = null) }
        viewModelScope.launch {
            try {
                val res = ApiClient.api().templateConfirmAdjustment(adj.id)
                val latest = runCatching { ApiClient.api().templateLatestAdjustment().adjustment }.getOrNull()
                _ui.update {
                    it.copy(
                        confirmingAdjust = false,
                        adjustment = null,
                        adjustmentReply = null,
                        activePlan = res.plan ?: it.activePlan,
                        comparePlan = res.plan ?: it.comparePlan,
                        latestAppliedAdjustment = latest?.takeIf { a -> a.status == "applied" },
                        notice = "调整已生效，计划页与今日清单已同步更新",
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _ui.update { it.copy(confirmingAdjust = false, error = e.apiErrorMessage()) }
            }
        }
    }

    fun undoAdjustment() {
        val adj = _ui.value.latestAppliedAdjustment ?: return
        if (_ui.value.undoingAdjust) return
        _ui.update { it.copy(undoingAdjust = true, error = null) }
        viewModelScope.launch {
            try {
                val res = ApiClient.api().templateUndoAdjustment(adj.id)
                _ui.update {
                    it.copy(
                        undoingAdjust = false,
                        activePlan = res.plan ?: it.activePlan,
                        comparePlan = res.plan ?: it.comparePlan,
                        latestAppliedAdjustment = null,
                        notice = "已撤销上一次调整，恢复调整前的计划安排",
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _ui.update { it.copy(undoingAdjust = false, error = e.apiErrorMessage()) }
            }
        }
    }

    fun consumeError() = _ui.update { it.copy(error = null) }

    fun consumeNotice() = _ui.update { it.copy(notice = null) }

    fun markIncompleteShown() = _ui.update { it.copy(showIncompleteAlert = false) }

    fun refreshActiveContext() {
        val target = _ui.value.input.targetType
        viewModelScope.launch {
            try {
                val res = ApiClient.api().templateContext(target)
                _ui.update { it.copy(activePlan = res.activePlan, serverDraftPlan = res.draftPlan, completeness = res.completeness) }
            } catch (_: Exception) {
            }
        }
    }
}
