package com.yanzhong.app.ui.plan

import android.app.DatePickerDialog
import android.content.Context
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavHostController
import com.yanzhong.app.data.remote.CompletenessItemDto
import com.yanzhong.app.data.remote.PlanDto
import com.yanzhong.app.data.remote.TemplateStyleDto
import com.yanzhong.app.ui.nav.Routes
import com.yanzhong.app.ui.theme.AppCard
import com.yanzhong.app.ui.theme.AppIcons
import com.yanzhong.app.ui.theme.AppTextField
import com.yanzhong.app.ui.theme.CONTENT_MAX_WIDTH
import com.yanzhong.app.ui.theme.CoralRed
import com.yanzhong.app.ui.theme.PillTone
import com.yanzhong.app.ui.theme.PrimaryButton
import com.yanzhong.app.ui.theme.ProgressLine
import com.yanzhong.app.ui.theme.SecondaryButton
import com.yanzhong.app.ui.theme.SingleSelectChips
import com.yanzhong.app.ui.theme.StatusPill
import com.yanzhong.app.ui.theme.SubPageHeader
import com.yanzhong.app.ui.theme.TextAction
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val TARGET_TYPES = listOf("考研", "专升本", "考公", "法考", "其他")
private val WEEKDAY_NAMES = listOf("周一", "周二", "周三", "周四", "周五", "周六", "周日")
private val PROGRESS_OPTIONS = listOf("未设", "未开始", "一轮中", "一轮完", "真题/二轮")
private val PROGRESS_VALUES = mapOf(
    "未设" to null,
    "未开始" to "none",
    "一轮中" to "learning",
    "一轮完" to "firstDone",
    "真题/二轮" to "reviewing",
)
private val PROGRESS_LABELS = mapOf("none" to "未开始", "learning" to "一轮中", "firstDone" to "一轮完", "reviewing" to "真题/二轮")

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun TemplatePlanScreen(
    padding: PaddingValues,
    navController: NavHostController,
    initialTargetType: String = "",
    initialMode: String = "",
) {
    val vm: TemplatePlanViewModel = viewModel()
    val state by vm.ui.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val scrollState = rememberScrollState()
    val requesters = remember { mutableMapOf<String, BringIntoViewRequester>() }

    var showAdjustPreview by remember { mutableStateOf(false) }
    var appliedDismissedFor by remember { mutableStateOf<Long?>(null) }
    var newSubject by rememberSaveable { mutableStateOf("") }
    var editWeekday by rememberSaveable { mutableIntStateOf(6) }
    var commitDay by rememberSaveable { mutableIntStateOf(6) }
    var commitStart by rememberSaveable { mutableStateOf("20:00") }
    var commitEnd by rememberSaveable { mutableStateOf("21:00") }
    var commitLabel by rememberSaveable { mutableStateOf("") }

    LaunchedEffect(Unit) {
        vm.init(initialTargetType, initialMode)
    }

    LaunchedEffect(state.confirmed) {
        if (state.confirmed) {
            vm.consumeConfirmed()
            runCatching { navController.getBackStackEntry(Routes.PLAN) }.getOrNull()
                ?.savedStateHandle?.set(Routes.EXTRA_PLAN_SETUP_DONE, true)
            if (!navController.popBackStack(Routes.PLAN, inclusive = false)) {
                navController.navigate(Routes.PLAN) {
                    popUpTo(Routes.PLAN) { inclusive = true }
                    launchSingleTop = true
                }
            }
        }
    }

    LaunchedEffect(state.adjustment == null) {
        if (state.adjustment == null) showAdjustPreview = false
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding()
            .padding(top = padding.calculateTopPadding(), bottom = padding.calculateBottomPadding()),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(modifier = Modifier.fillMaxSize().widthIn(max = CONTENT_MAX_WIDTH)) {
            SubPageHeader(
                title = if (state.adjustMode) "模板计划微调" else "模板制定计划",
                meta = "内置方法论排期 · 不使用 AI · 0 额度消耗",
                onBack = { navController.popBackStack() },
                modifier = Modifier.padding(horizontal = 16.dp),
            )

            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .verticalScroll(scrollState)
                        .padding(horizontal = 16.dp)
                        .padding(bottom = 32.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    SingleSelectChips(
                        options = listOf("生成新计划", "微调当前计划"),
                        selected = if (state.adjustMode) "微调当前计划" else "生成新计划",
                        onSelect = { vm.setAdjustMode(it == "微调当前计划") },
                    )

                    state.error?.let { err ->
                        AppCard {
                            Text(err, style = MaterialTheme.typography.bodyMedium, color = CoralRed)
                            Spacer(Modifier.height(4.dp))
                            TextAction("知道了", onClick = vm::consumeError)
                        }
                    }
                    state.notice?.let { msg ->
                        AppCard {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(msg, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                                TextAction("好的", onClick = vm::consumeNotice)
                            }
                        }
                    }

                    if (state.adjustMode) {
                        AdjustSection(
                            state = state,
                            vm = vm,
                            appliedDismissedFor = appliedDismissedFor,
                            onDismissApplied = { appliedDismissedFor = it },
                            onOpenPreview = { showAdjustPreview = true },
                            onBackToGenerate = { vm.setAdjustMode(false) },
                        )
                    } else {
                        val highlight = state.completeness.blockers.map { anchorForKind(it.kind) }.toSet()

                        val serverDraft = state.serverDraftPlan
                        if (serverDraft != null && state.draft == null) {
                            AppCard {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text("有一份未确认的模板草稿", style = MaterialTheme.typography.titleSmall)
                                        Text(
                                            "${serverDraft.title} · ${serverDraft.items.size} 项任务",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                    TextAction("查看并确认", onClick = vm::previewServerDraft)
                                }
                            }
                        }

                        CardAnchor(key = "style", requesters = requesters) {
                            AppCard {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text("1. 备考风格", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                                    if (state.prechecking) Text("匹配中…", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                Spacer(Modifier.height(8.dp))
                                if (state.styles.isNotEmpty()) {
                                    val labels = state.styles.map { it.shortName.ifBlank { it.name } }
                                    val currentLabel = state.styles.firstOrNull { it.id == state.completeness.styleId }
                                        ?.let { it.shortName.ifBlank { it.name } }
                                    SingleSelectChips(
                                        options = labels,
                                        selected = currentLabel,
                                        onSelect = { label ->
                                            state.styles.firstOrNull { (it.shortName.ifBlank { it.name }) == label }?.let(vm::chooseStylePreset)
                                        },
                                    )
                                }
                                Spacer(Modifier.height(8.dp))
                                Text("备考类型", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                Spacer(Modifier.height(4.dp))
                                SingleSelectChips(
                                    options = TARGET_TYPES,
                                    selected = state.input.targetType,
                                    onSelect = vm::selectTargetType,
                                )
                                Spacer(Modifier.height(10.dp))
                                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
                                Spacer(Modifier.height(10.dp))
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        state.completeness.styleName.ifBlank { state.styleBrief.name.ifBlank { "正在匹配风格" } },
                                        style = MaterialTheme.typography.titleSmall,
                                        modifier = Modifier.weight(1f),
                                    )
                                    StatusPill(state.input.targetType, PillTone.ACCENT)
                                }
                                if (state.completeness.styleTagline.isNotBlank()) {
                                    Spacer(Modifier.height(4.dp))
                                    Text(state.completeness.styleTagline, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                                }
                                if (state.completeness.styleSummary.isNotBlank()) {
                                    Spacer(Modifier.height(6.dp))
                                    Text(state.completeness.styleSummary, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                if (state.completeness.methodBasis.isNotEmpty()) {
                                    Spacer(Modifier.height(8.dp))
                                    state.completeness.methodBasis.take(3).forEach { basis ->
                                        Text("· $basis", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                }
                            }
                        }

                        CardAnchor(key = "completeness", requesters = requesters) {
                            AppCard {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text("资料完整度", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                                    StatusPill(
                                        text = if (state.completeness.canGenerate) "${state.completeness.score} 分 · 可生成" else "${state.completeness.score} 分 · 需补充",
                                        tone = if (state.completeness.canGenerate) PillTone.SUCCESS else PillTone.WARNING,
                                    )
                                }
                                Spacer(Modifier.height(10.dp))
                                ProgressLine(progress = state.completeness.score / 100f)
                                if (state.completeness.headline.isNotBlank()) {
                                    Spacer(Modifier.height(8.dp))
                                    Text(state.completeness.headline, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                if (state.completeness.blockers.isNotEmpty()) {
                                    Spacer(Modifier.height(8.dp))
                                    state.completeness.blockers.forEach { item ->
                                        BlockerRow(item) {
                                            scope.launch { requesters[anchorForKind(item.kind)]?.bringIntoView() }
                                        }
                                    }
                                }
                                if (state.completeness.suggestions.isNotEmpty()) {
                                    Spacer(Modifier.height(8.dp))
                                    Text("建议再丰富一下，计划会更贴合你：", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                                    Spacer(Modifier.height(4.dp))
                                    state.completeness.suggestions.take(3).forEach { s ->
                                        Text("· ${s.label}：${s.reason}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                }
                            }
                        }

                        CardAnchor(key = "dates", requesters = requesters, highlight = highlight.contains("dates")) {
                            AppCard {
                                Text("2. 考试时间", style = MaterialTheme.typography.titleMedium)
                                Spacer(Modifier.height(10.dp))
                                DatePickRow(
                                    label = "正式考试日期",
                                    value = state.input.examDate,
                                    required = true,
                                    onClick = { showDatePicker(context, state.input.examDate) { vm.setExamDate(it) } },
                                )
                                countdownText(state.input.examDate)?.let { cd ->
                                    Spacer(Modifier.height(4.dp))
                                    Text(cd, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                                }
                                if (state.input.targetType == "法考") {
                                    Spacer(Modifier.height(10.dp))
                                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
                                    Spacer(Modifier.height(6.dp))
                                    SwitchRow(
                                        title = "已通过客观题考试",
                                        desc = "已过客观题直接排主观题；未过则先排客观题冲刺，考后再接主观题",
                                        checked = state.input.extras.objectivePassed ?: false,
                                        onCheckedChange = vm::setObjectivePassed,
                                    )
                                    if (!(state.input.extras.objectivePassed ?: false)) {
                                        DatePickRow(
                                            label = "客观题考试日期",
                                            value = state.input.checkpointExamDate,
                                            required = true,
                                            onClick = {
                                                showDatePicker(context, state.input.checkpointExamDate) { iso ->
                                                    vm.setCheckpointDate(iso)
                                                }
                                            },
                                        )
                                        Spacer(Modifier.height(6.dp))
                                        AppTextField(
                                            value = state.input.checkpointExamLabel,
                                            onValueChange = { text -> vm.updateCheckpointLabel(text) },
                                            label = "上一阶段名称（选填）",
                                            placeholder = "客观题考试",
                                        )
                                    }
                                }
                            }
                        }

                        CardAnchor(key = "subjects", requesters = requesters, highlight = highlight.contains("subjects")) {
                            AppCard {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text("3. 考试科目与进度", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                                    Text("${state.input.subjects.size}/12", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                Spacer(Modifier.height(4.dp))
                                Text("点「薄弱」标记弱科，选当前复习进度；模板会按这些分配时长和起点。", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                if (state.completeness.recommendedSubjects.isNotEmpty()) {
                                    Spacer(Modifier.height(4.dp))
                                    TextAction("一键填入推荐科目", onClick = vm::fillRecommendedSubjects)
                                }
                                Spacer(Modifier.height(6.dp))
                                state.input.subjects.forEach { subject ->
                                    SubjectProgressEditor(
                                        subject = subject,
                                        progress = state.input.subjectProgress[subject],
                                        weak = state.input.weakSubjects.contains(subject),
                                        onProgress = { level -> vm.setProgress(subject, level) },
                                        onToggleWeak = { vm.toggleWeak(subject) },
                                        onRemove = { vm.removeSubject(subject) },
                                    )
                                    Spacer(Modifier.height(8.dp))
                                }
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    AppTextField(
                                        value = newSubject,
                                        onValueChange = { newSubject = it.take(16) },
                                        label = "自定义科目（选填）",
                                        placeholder = "如：数学二 / 公司战略",
                                        modifier = Modifier.weight(1f),
                                    )
                                    SecondaryButton(
                                        text = "添加",
                                        onClick = {
                                            vm.addSubject(newSubject)
                                            newSubject = ""
                                        },
                                        enabled = newSubject.trim().isNotEmpty(),
                                        modifier = Modifier.padding(top = 8.dp),
                                    )
                                }
                            }
                        }

                        CardAnchor(key = "availability", requesters = requesters, highlight = highlight.contains("availability")) {
                            AppCard {
                                Text("4. 每周作息与可用时间", style = MaterialTheme.typography.titleMedium)
                                Spacer(Modifier.height(4.dp))
                                Text("先选一个最接近你日常的作息模板，再按天微调；固定课程/实习可在下方单独扣除。", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                Spacer(Modifier.height(8.dp))
                                SingleSelectChips(
                                    options = listOf("在校早晚", "在校午晚", "在职晚间周末", "全天脱产"),
                                    selected = null,
                                    onSelect = { label ->
                                        vm.applySchedulePreset(
                                            when (label) {
                                                "在校早晚" -> "school_morning_night"
                                                "在校午晚" -> "school_noon_night"
                                                "在职晚间周末" -> "worknight_weekend"
                                                else -> "fulltime"
                                            }
                                        )
                                    },
                                )
                                Spacer(Modifier.height(10.dp))
                                SingleSelectChips(
                                    options = WEEKDAY_NAMES,
                                    selected = WEEKDAY_NAMES[editWeekday - 1],
                                    onSelect = { label -> editWeekday = WEEKDAY_NAMES.indexOf(label) + 1 },
                                )
                                Spacer(Modifier.height(6.dp))
                                val selectedDayWindows = state.input.availability.firstOrNull { it.weekday == editWeekday }?.windows.orEmpty()
                                if (selectedDayWindows.isEmpty()) {
                                    Text("${WEEKDAY_NAMES[editWeekday - 1]}未安排学习时段，点下方按钮添加：", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                } else {
                                    selectedDayWindows.forEach { w ->
                                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 2.dp)) {
                                            Text("${w.start} - ${w.end}", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                                            TextAction("移除", onClick = { vm.removeAvailabilityWindow(editWeekday, w.start, w.end) }, danger = true)
                                        }
                                    }
                                }
                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    TextAction("+ 早 06:40-07:40", onClick = { vm.addAvailabilityWindow(editWeekday, "06:40", "07:40") })
                                    TextAction("+ 午 12:20-13:20", onClick = { vm.addAvailabilityWindow(editWeekday, "12:20", "13:20") })
                                    TextAction("+ 晚 19:00-22:00", onClick = { vm.addAvailabilityWindow(editWeekday, "19:00", "22:00") })
                                }

                                Spacer(Modifier.height(8.dp))
                                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
                                Spacer(Modifier.height(8.dp))
                                Text("每日最多学习时长（超出的时段自动截断）", style = MaterialTheme.typography.labelLarge)
                                Spacer(Modifier.height(4.dp))
                                val capLabels = listOf("不限", "1小时", "2小时", "3小时", "4小时", "6小时")
                                val capValues = listOf<Int?>(null, 60, 120, 180, 240, 360)
                                val selectedCap = capLabels[capValues.indexOf(state.input.dailyMinutes).coerceAtLeast(0)]
                                SingleSelectChips(
                                    options = capLabels,
                                    selected = selectedCap,
                                    onSelect = { label -> vm.setDailyMinutes(capValues[capLabels.indexOf(label)]) },
                                )

                                Spacer(Modifier.height(12.dp))
                                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
                                Spacer(Modifier.height(8.dp))
                                Text("固定占用（上课 / 实习 / 通勤，选填）", style = MaterialTheme.typography.labelLarge)
                                if (state.input.fixedCommitments.isNotEmpty()) {
                                    Spacer(Modifier.height(6.dp))
                                    state.input.fixedCommitments.forEachIndexed { index, c ->
                                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 2.dp)) {
                                            Text(
                                                "${WEEKDAY_NAMES.getOrElse(c.weekday - 1) { "周?" }} ${c.start}-${c.end} · ${c.label}",
                                                style = MaterialTheme.typography.bodySmall,
                                                modifier = Modifier.weight(1f),
                                            )
                                            TextAction("删除", onClick = { vm.removeCommitment(index) }, danger = true)
                                        }
                                    }
                                }
                                Spacer(Modifier.height(6.dp))
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Surface(
                                        shape = RoundedCornerShape(999.dp),
                                        color = MaterialTheme.colorScheme.surfaceVariant,
                                        modifier = Modifier.clickable { commitDay = if (commitDay == 7) 1 else commitDay + 1 },
                                    ) {
                                        Text(
                                            WEEKDAY_NAMES[commitDay - 1],
                                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                                            style = MaterialTheme.typography.labelLarge,
                                        )
                                    }
                                    AppTextField(value = commitStart, onValueChange = { commitStart = it.take(5) }, label = "开始", modifier = Modifier.weight(1f))
                                    AppTextField(value = commitEnd, onValueChange = { commitEnd = it.take(5) }, label = "结束", modifier = Modifier.weight(1f))
                                }
                                Spacer(Modifier.height(6.dp))
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    AppTextField(value = commitLabel, onValueChange = { commitLabel = it.take(20) }, label = "事项名称", placeholder = "如：实习 / 晚自习", modifier = Modifier.weight(1f))
                                    SecondaryButton(
                                        text = "添加占用",
                                        onClick = {
                                            vm.addCommitment(commitDay, commitStart, commitEnd, commitLabel)
                                            commitLabel = ""
                                        },
                                        modifier = Modifier.padding(top = 8.dp),
                                    )
                                }
                            }
                        }

                        CardAnchor(key = "extras", requesters = requesters, highlight = highlight.contains("extras")) {
                            AppCard {
                                Text("5. 基础与个性化（让风格更像你）", style = MaterialTheme.typography.titleMedium)
                                Spacer(Modifier.height(10.dp))
                                Text("当前基础", style = MaterialTheme.typography.labelLarge)
                                Spacer(Modifier.height(4.dp))
                                SingleSelectChips(
                                    options = listOf("零基础", "一般", "较好"),
                                    selected = state.input.foundation,
                                    onSelect = vm::setFoundation,
                                )

                                val is408Like = state.completeness.styleId == "kaoyan-408" ||
                                    state.input.subjects.any { it.contains("408") || it in setOf("数据结构", "计算机组成原理", "操作系统", "计算机网络") }
                                if (state.input.targetType == "考研" && is408Like) {
                                    Spacer(Modifier.height(12.dp))
                                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
                                    Spacer(Modifier.height(8.dp))
                                    SwitchRow(
                                        title = "跨考计算机 / 408",
                                        desc = "跨考同学基础阶段会多排一轮 C 语言与数据结构入门",
                                        checked = state.input.extras.crossMajor ?: false,
                                        onCheckedChange = vm::setCrossMajor,
                                    )
                                    Spacer(Modifier.height(6.dp))
                                    Text("C 语言编程基础", style = MaterialTheme.typography.labelLarge)
                                    Spacer(Modifier.height(4.dp))
                                    val cbLabels = listOf("较扎实", "学过但不熟", "完全没学过")
                                    val cbValues = listOf("ok", "weak", "none")
                                    SingleSelectChips(
                                        options = cbLabels,
                                        selected = cbValues.indexOf(state.input.extras.cBasic).let { idx -> if (idx >= 0) cbLabels[idx] else null },
                                        onSelect = { label -> vm.setCBasic(cbValues[cbLabels.indexOf(label)]) },
                                    )
                                    Spacer(Modifier.height(8.dp))
                                    Text("数学卷种偏好（选填）", style = MaterialTheme.typography.labelLarge)
                                    Spacer(Modifier.height(4.dp))
                                    val mathLabels = listOf("未指定", "数一", "数二", "数三")
                                    SingleSelectChips(
                                        options = mathLabels,
                                        selected = when (state.input.extras.mathCategory) {
                                            "数一", "数二", "数三" -> state.input.extras.mathCategory
                                            else -> "未指定"
                                        },
                                        onSelect = { label -> vm.setMathCategory(if (label == "未指定") null else label) },
                                    )
                                }

                                if (state.input.targetType == "专升本") {
                                    Spacer(Modifier.height(10.dp))
                                    AppTextField(
                                        value = state.input.extras.province.orEmpty(),
                                        onValueChange = vm::setProvince,
                                        label = "专升本省份（如 河南）",
                                        placeholder = "不同省份科目政策不同，填上更精准",
                                    )
                                }

                                Spacer(Modifier.height(10.dp))
                                AppTextField(
                                    value = state.input.extras.note.orEmpty(),
                                    onValueChange = vm::setNote,
                                    label = "补充备考背景（选填，最多 200 字）",
                                    placeholder = "如：白天满课只有晚上能学，想先冲英语和数学…",
                                    singleLine = false,
                                    minLines = 2,
                                )
                            }
                        }

                        PrimaryButton(
                            text = if (state.completeness.canGenerate) {
                                "按「${state.completeness.styleName.ifBlank { "备考" }}」生成计划草稿"
                            } else {
                                "先补齐 ${state.completeness.blockers.size} 项资料再生成"
                            },
                            onClick = { vm.requestGenerate() },
                            modifier = Modifier.fillMaxWidth(),
                            loading = state.generating,
                            enabled = !state.generating,
                        )
                        Text(
                            if (state.completeness.canGenerate) {
                                "草稿生成后展示完整对比预览，点「确认启用」才会替换现有正式计划。"
                            } else {
                                "资料还没够，点击上方按钮查看需要先补充哪几项。"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }

                if (state.loading) {
                    Box(modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background.copy(alpha = 0.92f)), contentAlignment = Alignment.Center) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            CircularProgressIndicator()
                            Spacer(Modifier.height(12.dp))
                            Text("正在读取你的备考档案…", style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }
                state.loadError?.let { err ->
                    if (state.loading.not()) {
                        AppCard(modifier = Modifier.align(Alignment.BottomCenter).padding(16.dp)) {
                            Text("读取档案提示：$err", style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
        }

        if (state.showIncompleteAlert) {
            AlertDialog(
                onDismissRequest = vm::markIncompleteShown,
                title = { Text("再丰富几项资料就能排得更准") },
                text = {
                    Column(modifier = Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("模板不走大模型，靠的是把你的真实信息排进规则里。下面几项是排好计划的硬前提：", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        state.completeness.blockers.forEach { item ->
                            Column(modifier = Modifier.background(MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.35f), RoundedCornerShape(10.dp)).padding(10.dp)) {
                                Text("必补 · ${item.label}", style = MaterialTheme.typography.titleSmall, color = CoralRed)
                                Text(item.reason, style = MaterialTheme.typography.bodySmall)
                            }
                        }
                        if (state.completeness.suggestions.isNotEmpty()) {
                            Text("可选丰富（补上后效果更接近 AI）：", style = MaterialTheme.typography.titleSmall)
                            state.completeness.suggestions.take(2).forEach { s ->
                                Text("· ${s.label}：${s.reason}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                },
                confirmButton = {
                    PrimaryButton(
                        text = "去补这一项",
                        onClick = {
                            val firstKey = anchorForKind(state.completeness.blockers.firstOrNull()?.kind ?: "")
                            vm.markIncompleteShown()
                            scope.launch { requesters[firstKey]?.bringIntoView() }
                        },
                    )
                },
                dismissButton = {
                    TextButton(onClick = vm::markIncompleteShown) { Text("知道了") }
                },
            )
        }

        state.draft?.let { draft ->
            DraftPreviewOverlay(
                draft = draft,
                active = state.comparePlan ?: state.activePlan,
                styleName = state.draftStyleName,
                stats = state.draftStats,
                confirming = state.confirming,
                onConfirm = vm::confirmDraft,
                onClose = vm::dismissDraftPreview,
            )
        }

        val adj = state.adjustment
        if (showAdjustPreview && adj != null) {
            val previewPlan = buildAdjustmentPreview(state.activePlan, adj)
            if (previewPlan != null) {
                AdjustPreviewOverlay(
                    preview = previewPlan,
                    active = state.activePlan,
                    adjustment = adj,
                    confirming = state.confirmingAdjust,
                    onConfirm = {
                        showAdjustPreview = false
                        vm.confirmAdjustment()
                    },
                    onClose = { showAdjustPreview = false },
                )
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun CardAnchor(
    key: String,
    requesters: MutableMap<String, BringIntoViewRequester>,
    highlight: Boolean = false,
    content: @Composable () -> Unit,
) {
    val requester = requesters.getOrPut(key) { BringIntoViewRequester() }
    Box(
        modifier = Modifier
            .bringIntoViewRequester(requester)
            .then(
                if (highlight) Modifier.border(1.5.dp, CoralRed, RoundedCornerShape(18.dp)) else Modifier
            )
            .padding(if (highlight) 2.dp else 0.dp),
    ) {
        content()
    }
}

@Composable
private fun BlockerRow(item: CompletenessItemDto, onJump: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text("· ${item.label}", style = MaterialTheme.typography.bodyMedium, color = CoralRed)
            Text(item.reason, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        TextAction("去补充", onClick = onJump)
    }
}

private fun anchorForKind(kind: String): String = when (kind) {
    "examDate", "checkpointExamDate" -> "dates"
    "subjects", "weakSubjects", "subjectProgress" -> "subjects"
    "availability", "fixedCommitments" -> "availability"
    "cBasic", "province", "note" -> "extras"
    else -> "completeness"
}

@Composable
private fun DatePickRow(label: String, value: String, required: Boolean, onClick: () -> Unit) {
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick),
    ) {
        Row(modifier = Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(AppIcons.Calendar, contentDescription = null, modifier = Modifier.size(20.dp), tint = MaterialTheme.colorScheme.primary)
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(
                    value.ifBlank { if (required) "点击选择日期（必填）" else "点击选择日期" },
                    style = MaterialTheme.typography.titleMedium,
                    color = if (value.isBlank() && required) CoralRed else MaterialTheme.colorScheme.onSurface,
                )
            }
            Icon(AppIcons.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

private fun countdownText(iso: String): String? {
    val date = runCatching { LocalDate.parse(iso) }.getOrNull() ?: return null
    val days = ChronoUnit.DAYS.between(LocalDate.now(), date)
    return if (days > 0) "距离考试还有 $days 天，模板会按剩余天数分配基础、强化、冲刺阶段" else "考试日期需晚于今天"
}

private fun showDatePicker(context: Context, initialIso: String, onPicked: (String) -> Unit) {
    val initial = runCatching { LocalDate.parse(initialIso) }.getOrNull() ?: LocalDate.now().plusDays(120)
    val dialog = DatePickerDialog(
        context,
        { _, y, m, d -> onPicked(LocalDate.of(y, m + 1, d).toString()) },
        initial.year,
        initial.monthValue - 1,
        initial.dayOfMonth,
    )
    dialog.datePicker.minDate = LocalDate.now().plusDays(1).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
    dialog.show()
}

@Composable
private fun SwitchRow(title: String, desc: String, checked: Boolean, onCheckedChange: (Boolean) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall)
            Text(desc, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Switch(checked = checked, onCheckedChange = onCheckedChange)
    }
}

@Composable
private fun SubjectProgressEditor(
    subject: String,
    progress: String?,
    weak: Boolean,
    onProgress: (String?) -> Unit,
    onToggleWeak: () -> Unit,
    onRemove: () -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
    ) {
        Column(modifier = Modifier.padding(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(subject, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                StatusPill(
                    text = if (weak) "薄弱科" else "标为薄弱",
                    tone = if (weak) PillTone.DANGER else PillTone.NEUTRAL,
                    modifier = Modifier.clickable(onClick = onToggleWeak),
                )
                Spacer(Modifier.width(4.dp))
                Icon(
                    AppIcons.Close,
                    contentDescription = "删除 $subject",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(36.dp).padding(8.dp).clickable(onClick = onRemove),
                )
            }
            SingleSelectChips(
                options = PROGRESS_OPTIONS,
                selected = PROGRESS_LABELS[progress] ?: "未设",
                onSelect = { label -> onProgress(PROGRESS_VALUES[label]) },
            )
        }
    }
}

@Composable
private fun AdjustSection(
    state: TemplateUiState,
    vm: TemplatePlanViewModel,
    appliedDismissedFor: Long?,
    onDismissApplied: (Long) -> Unit,
    onOpenPreview: () -> Unit,
    onBackToGenerate: () -> Unit,
) {
    val active = state.activePlan
    if (active == null || active.source != "rule") {
        AppCard {
            Text("微调只针对已启用的模板计划", style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(8.dp))
            Text(
                if (state.comparePlan != null) {
                    "你当前启用的是「${state.comparePlan.title}」（${if (state.comparePlan.source == "rule") "规则计划" else "AI 计划"}）。为保持两条链路隔离，这里只调整模板排出来的计划。"
                } else {
                    "当前还没有启用中的计划。先用模板生成并确认一份计划后，就能在这里免 AI 一键减负、均衡或补进度。"
                },
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(12.dp))
            PrimaryButton("去生成模板计划", onClick = onBackToGenerate, modifier = Modifier.fillMaxWidth())
        }
        return
    }

    AppCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(modifier = Modifier.weight(1f)) {
                Text("当前模板计划", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(active.title, style = MaterialTheme.typography.titleMedium)
            }
            StatusPill("未使用 AI", PillTone.SUCCESS)
        }
    }

    AppCard {
        Text("这周计划想怎么调？", style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(8.dp))
        val modeLabels = listOf("太忙了·减压", "节奏乱·均衡", "落下课·补进度")
        val modeValues = listOf("lighter", "rebalance", "catchup")
        val selIdx = modeValues.indexOf(state.adjustChoice).coerceAtLeast(0)
        SingleSelectChips(
            options = modeLabels,
            selected = modeLabels[selIdx],
            onSelect = { vm.setAdjustChoice(modeValues[modeLabels.indexOf(it)]) },
        )
        Spacer(Modifier.height(6.dp))
        Text(
            when (state.adjustChoice) {
                "lighter" -> "把未来几天的任务压缩到约 35%–55%，薄弱科和主线尽量保住，不会直接砍空。"
                "rebalance" -> "在调整窗口内重新平衡每天负荷，把堆积的任务匀开到后面几天。"
                else -> "优先保住薄弱科和主科推进，把关键学习练习任务往前提。"
            },
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(10.dp))
        Text("调整范围", style = MaterialTheme.typography.labelLarge)
        Spacer(Modifier.height(4.dp))
        SingleSelectChips(
            options = listOf("未来3天", "未来7天", "未来14天"),
            selected = "未来${state.adjustDays}天",
            onSelect = { label -> vm.setAdjustDays(label.filter { it.isDigit() }.toIntOrNull() ?: 7) },
        )
        Spacer(Modifier.height(8.dp))
        AppTextField(
            value = state.adjustReason,
            onValueChange = vm::setAdjustReason,
            label = "原因备注（选填）",
            placeholder = "如：这周学校考试周，只能少学点",
        )
        Spacer(Modifier.height(12.dp))
        PrimaryButton(
            text = "生成调整方案（秒出）",
            onClick = vm::createAdjustment,
            loading = state.adjusting,
            enabled = !state.adjusting,
            modifier = Modifier.fillMaxWidth(),
        )
    }

    val draftAdj = state.adjustment
    if (draftAdj != null) {
        AdjustmentCard(
            summary = draftAdj.summary ?: "模板调整建议",
            tier = draftAdj.tier,
            changes = draftAdj.changes,
            confirming = state.confirmingAdjust,
            onConfirm = vm::confirmAdjustment,
            onDismiss = vm::dismissAdjustment,
            options = draftAdj.options,
            selectedOption = draftAdj.selectedOption,
            selecting = state.selectingOption,
            onSelectOption = { optionId -> vm.selectAdjustmentOption(optionId) },
            onPreview = onOpenPreview,
            generatedByAi = false,
            dismissLabel = "不用了",
        )
    }

    val applied = state.latestAppliedAdjustment
    if (applied != null && applied.id != appliedDismissedFor && draftAdj == null) {
        AdjustmentCard(
            summary = applied.summary ?: "上一次模板调整已生效",
            tier = applied.tier,
            changes = applied.changes,
            confirming = state.undoingAdjust,
            onConfirm = {},
            onDismiss = { onDismissApplied(applied.id) },
            applied = true,
            onUndo = vm::undoAdjustment,
            generatedByAi = false,
            dismissLabel = "收起这条记录",
        )
    }
}

@Composable
private fun DraftPreviewOverlay(
    draft: PlanDto,
    active: PlanDto?,
    styleName: String,
    stats: com.yanzhong.app.data.remote.TemplatePlanStatsDto?,
    confirming: Boolean,
    onConfirm: () -> Unit,
    onClose: () -> Unit,
) {
    val today = LocalDate.now()
    val html = remember(draft.id, draft.updatedAt, active?.id, active?.updatedAt) {
        val diff = compareTodayItems(draft, active, today)
        renderDraftHtml(draft, diff, today, activeCompared = active != null)
    }
    Surface(
        modifier = Modifier.fillMaxSize().statusBarsPadding(),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(modifier = Modifier.fillMaxSize().widthIn(max = CONTENT_MAX_WIDTH).padding(horizontal = 16.dp)) {
            SubPageHeader(
                title = "模板草稿预览",
                meta = styleName.ifBlank { "内置模板排期" },
                onBack = onClose,
            )
            stats?.let { s ->
                Row(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    StatusPill("${s.totalDays} 天", PillTone.NEUTRAL)
                    StatusPill("${s.itemCount} 项任务", PillTone.ACCENT)
                    StatusPill("日均 ${s.dailyAvgMinutes} 分钟", PillTone.SUCCESS)
                }
            }
            DraftWebView(html = html, modifier = Modifier.weight(1f).fillMaxWidth().padding(vertical = 8.dp))
            PrimaryButton(
                text = "确认启用这份计划",
                onClick = onConfirm,
                loading = confirming,
                enabled = !confirming,
                modifier = Modifier.fillMaxWidth(),
            )
            SecondaryButton(
                text = "返回修改资料",
                onClick = onClose,
                enabled = !confirming,
                modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
            )
        }
    }
}

@Composable
private fun AdjustPreviewOverlay(
    preview: PlanDto,
    active: PlanDto?,
    adjustment: com.yanzhong.app.data.remote.AdjustmentDto,
    confirming: Boolean,
    onConfirm: () -> Unit,
    onClose: () -> Unit,
) {
    val today = LocalDate.now()
    val html = remember(preview.updatedAt, adjustment.id, adjustment.selectedOption, active?.id) {
        val diff = compareTodayItems(preview, active, today)
        renderDraftHtml(preview, diff, today, activeCompared = true, adjustment = adjustment)
    }
    Surface(
        modifier = Modifier.fillMaxSize().statusBarsPadding(),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(modifier = Modifier.fillMaxSize().widthIn(max = CONTENT_MAX_WIDTH).padding(horizontal = 16.dp)) {
            SubPageHeader(title = "调整整页预览", meta = "选中方案后的效果", onBack = onClose)
            DraftWebView(html = html, modifier = Modifier.weight(1f).fillMaxWidth().padding(vertical = 8.dp))
            PrimaryButton(
                text = "确认执行这次调整",
                onClick = onConfirm,
                loading = confirming,
                enabled = !confirming,
                modifier = Modifier.fillMaxWidth(),
            )
            SecondaryButton(
                text = "返回调整清单",
                onClick = onClose,
                enabled = !confirming,
                modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
            )
        }
    }
}
