package com.yanzhong.app.ui.plan

import android.annotation.SuppressLint
import android.webkit.WebView
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavHostController
import androidx.navigation.compose.currentBackStackEntryAsState
import com.yanzhong.app.data.remote.InterviewMessageDto
import com.yanzhong.app.data.remote.PlanBriefDto
import com.yanzhong.app.data.remote.PlanDto
import com.yanzhong.app.data.remote.PlanItemDto
import com.yanzhong.app.ui.ai.ApiKeyGuide
import com.yanzhong.app.ui.ai.QuotaExhaustedDialog
import com.yanzhong.app.ui.nav.Routes
import com.yanzhong.app.ui.onboarding.CHECKPOINT_TARGET_TYPE
import com.yanzhong.app.ui.theme.AppCard
import com.yanzhong.app.ui.theme.AppIcons
import com.yanzhong.app.ui.theme.AppMotion
import com.yanzhong.app.ui.theme.AppTextField
import com.yanzhong.app.ui.theme.OptionChip
import com.yanzhong.app.ui.theme.PillTone
import com.yanzhong.app.ui.theme.PrimaryButton
import com.yanzhong.app.ui.theme.SecondaryButton
import com.yanzhong.app.ui.theme.StatusPill
import com.yanzhong.app.ui.theme.SubPageHeader
import com.yanzhong.app.ui.theme.TextAction
import com.yanzhong.app.ui.theme.appScreenBrush
import java.time.LocalDate

@Composable
fun PlanInterviewScreen(
    padding: PaddingValues,
    navController: NavHostController,
    /** 入口写进路由的模式意图,见 Routes.planInterview;空串=由本页自行判断 */
    mode: String = "",
    /** 从首页体检卡带过来的调整描述;空串表示不预填 */
    prefill: String = ""
) {
    val vm: PlanInterviewViewModel = viewModel()
    val state by vm.state.collectAsStateWithLifecycle()
    var input by rememberSaveable { mutableStateOf("") }
    // 从体检卡/教练卡带来的话术自动发送一次;进程重启后存档里已有这轮提问,不会重复发
    var prefillConsumed by rememberSaveable { mutableStateOf(false) }
    var fullscreen by rememberSaveable { mutableStateOf(false) }
    var adjustPreview by rememberSaveable { mutableStateOf(false) }
    val listState = rememberLazyListState()
    val entry by navController.currentBackStackEntryAsState()
    val profileSaved by (entry?.savedStateHandle?.getStateFlow(Routes.EXTRA_PLAN_PROFILE_SAVED, false)
        ?: remember { kotlinx.coroutines.flow.MutableStateFlow(false) }).collectAsStateWithLifecycle()

    LaunchedEffect(profileSaved, prefill) {
        val pendingPrefill = prefill.takeIf { !prefillConsumed && it.isNotBlank() }.orEmpty()
        vm.beginSession(profileJustSaved = profileSaved, forcedMode = parseModeIntent(mode),
            prefill = pendingPrefill)
        if (pendingPrefill.isNotBlank()) prefillConsumed = true
        if (profileSaved) entry?.savedStateHandle?.remove<Boolean>(Routes.EXTRA_PLAN_PROFILE_SAVED)
    }
    // 容量不足时选择「调整作息」:去档案页改每周空档与固定占用,回来再重新生成
    LaunchedEffect(state.openSetupRequested) {
        if (state.openSetupRequested) {
            vm.consumeOpenSetup()
            navController.navigate(Routes.planSetup(profileOnly = true))
        }
    }
    LaunchedEffect(state.phase) {
        if (state.phase == InterviewPhase.SUCCESS) {
            runCatching { navController.getBackStackEntry(Routes.PLAN) }.getOrNull()
                ?.savedStateHandle?.set(Routes.EXTRA_PLAN_SETUP_DONE, true)
        }
    }
    LaunchedEffect(state.messages.size, state.sending) {
        if (state.messages.isNotEmpty() && state.phase == InterviewPhase.CHATTING) {
            // 发送中的「规划师正在整理…」是列表的最后一项(下标 = messages.size)。
            // 不算上它，考生点完选项后看不到任何反应，像卡住了。
            listState.animateScrollToItem(if (state.sending) state.messages.size else state.messages.lastIndex)
        }
    }
    BackHandler(fullscreen && state.phase == InterviewPhase.DRAFT) { fullscreen = false }
    LaunchedEffect(state.phase) { if (state.phase != InterviewPhase.DRAFT) fullscreen = false }
    BackHandler(adjustPreview && state.phase == InterviewPhase.CHATTING) { adjustPreview = false }
    LaunchedEffect(state.adjustment) { if (state.adjustment == null) adjustPreview = false }

    Column(Modifier.fillMaxSize().background(appScreenBrush())) {
        SubPageHeader(
            title = if (fullscreen) "全屏预览 · DRAFT"
            else if (state.mode == InterviewMode.ADJUST) "AI 行程小助手" else "AI 备考面谈",
            // 副标题说明「AI 按哪场考试在问/已经确认了什么」，避免只有光秃秃一个对话框
            meta = if (!fullscreen && state.phase == InterviewPhase.CHATTING) {
                listOfNotNull(interviewGoalLine(state), chatterSubtitle(state)).joinToString(" · ")
            } else {
                null
            },
            onBack = { if (fullscreen) fullscreen = false else navController.popBackStack() },
            modifier = Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 8.dp, vertical = 4.dp)
        ) {
            if (!fullscreen && state.phase == InterviewPhase.CHATTING) {
                val answered = state.messages.count { it.role == "user" }
                if (answered > 0) StatusPill("已答 $answered 轮", PillTone.NEUTRAL)
                // ADJUST 对话不走记忆折叠(不产生摘要、不折叠),BUILD 才显示记忆胶囊
                if (state.mode == InterviewMode.BUILD) {
                    state.contextStats?.let { stats ->
                        if (answered > 0) Spacer(Modifier.width(6.dp))
                        StatusPill(
                            text = memoryChipLabel(stats) ?: "记忆",
                            tone = PillTone.NEUTRAL,
                            modifier = Modifier.clickable(onClick = vm::openMemorySheet),
                        )
                    }
                }
            }
        }
        if (state.phase == InterviewPhase.CHATTING && state.mode == InterviewMode.BUILD) {
            InterviewProgress(state.brief,
                Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 8.dp))
        }
        when (state.phase) {
            InterviewPhase.LOADING -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator()
                    Spacer(Modifier.height(12.dp))
                    Text(
                        "正在准备面谈…",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
            InterviewPhase.NEED_PROFILE -> Column(Modifier.fillMaxSize().padding(24.dp),
                verticalArrangement = Arrangement.Center) {
                AppCard {
                    Text("先补齐备考档案，再开始面谈", style = MaterialTheme.typography.titleMedium)
                    Spacer(Modifier.height(16.dp))
                    PrimaryButton(
                        text = "填写备考档案",
                        onClick = { navController.navigate(Routes.planSetup(profileOnly = true)) }
                    )
                }
            }
            InterviewPhase.CHATTING -> {
                if (adjustPreview && state.adjustment?.tier == "L2") {
                    AdjustmentPreviewColumn(
                        state = state,
                        onBack = { adjustPreview = false },
                        onConfirm = vm::confirmAdjustment,
                        onRetry = vm::retry,
                        onDismiss = vm::dismissError,
                        bottom = padding.calculateBottomPadding(),
                    )
                } else {
                // 服务端自动折叠后给一条非持久提示:点开面板看明细,点一次即消失(不进对话历史)
                if (state.mode == InterviewMode.BUILD) {
                    state.memoryNotice?.let { n ->
                        Text(
                            "已把较早的 $n 条对话收进记忆 · 查看",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.secondary,
                            modifier = Modifier.fillMaxWidth()
                                .clickable(onClick = { vm.openMemorySheet(); vm.dismissMemoryNotice() })
                                .padding(horizontal = 16.dp, vertical = 6.dp),
                        )
                    }
                }
                LazyColumn(state = listState, modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    items(state.messages.size) { index ->
                        val isLast = index == state.messages.lastIndex
                        val isAi = state.messages[index].role == "assistant"
                        // 快捷答案跟着它要回答的那句问题走:贴在问题卡片下面,
                        // 而不是沉在输入框上方,省得考生来回对照「这几个选项答的是哪一句」
                        MessageBubble(
                            message = state.messages[index],
                            options = if (isLast && isAi) state.options else emptyList(),
                            optionsEnabled = !state.busy,
                            onOption = vm::send,
                        )
                    }
                    if (state.sending) item { TypingRow() }
                }
                if (state.clarifyOptions.isNotEmpty() && !state.busy && !adjustPreview) {
                    ClarifyOptionsRow(
                        options = state.clarifyOptions.map { it.label },
                        onPick = { index ->
                            val option = state.clarifyOptions[index]
                            vm.send(option.value.ifBlank { option.label })
                        },
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)
                    )
                }
                // 结构性变化(考试日期/长期作息/科目/固定占用/目标口径/章节掌握):服务端不给调整单,只给 route——
                // 这里只做入口卡,不自动写档案也不自动重新生成;l2 与旧服务端(null)不显示
                val routeAction = routeActionLabel(state.route, state.routeReason)
                if (shouldShowRouteCard(state.route) && routeAction != null) {
                    RouteCard(
                        title = routeCardTitle(state.route, state.routeReason) ?: "需要先去档案修改",
                        pillText = when {
                            state.routeReason == "scope" -> "去口径"
                            state.route == "brief_sheet" -> "去确认"
                            else -> "去档案"
                        },
                        body = routeCardText(state.route, state.routeReason).orEmpty(),
                        actionLabel = routeAction,
                        enabled = !state.busy,
                        loading = state.briefLoading,
                        onAction = {
                            when (state.route) {
                                // 档案页保存后走既有的「重新生成」入口,不在对话里偷写
                                "profile_setup" -> {
                                    vm.dismissRoute()
                                    navController.navigate(Routes.planSetup())
                                }
                                // 只打开口径面板;勾完章节由考生自己确认是否重新生成
                                "brief_sheet" -> vm.openBriefSheetFromRoute()
                                else -> vm.dismissRoute()
                            }
                        },
                        onDismiss = vm::dismissRoute,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    )
                }
                state.adjustment?.let { adjustment ->
                    AdjustmentCard(
                        summary = adjustment.summary ?: "已按你的情况算好新排法",
                        tier = adjustment.tier,
                        changes = adjustment.changes,
                        confirming = state.confirming,
                        onConfirm = vm::confirmAdjustment,
                        onDismiss = vm::dismissAdjustmentCard,
                        options = adjustment.options,
                        selectedOption = adjustment.selectedOption,
                        selecting = state.selectingOption,
                        onSelectOption = vm::selectOption,
                        onPreview = if (adjustment.tier == "L2") ({ adjustPreview = true }) else null,
                        // 计划里只要有复习节奏任务就提示固定口径:这批变动没碰到也要说清楚
                        showCadenceHint = state.activePlan?.items?.any { it.cadence != null } == true,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    )
                }
                // 底部输入/操作条:不再靠阴影分层,用同一张 surface + 顶部描边与正文分开
                Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.imePadding()) {
                    Column(Modifier.fillMaxWidth()) {
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        Column(Modifier.fillMaxWidth().padding(12.dp)) {
                            InterviewError(state.error, vm::retry, vm::dismissError)
                            if (state.mode == InterviewMode.ADJUST && !state.busy) {
                                QuickAdjustmentsRow(onSend = vm::send)
                                Spacer(Modifier.height(8.dp))
                            }
                            if (state.done) {
                                Surface(color = MaterialTheme.colorScheme.secondaryContainer,
                                    shape = RoundedCornerShape(12.dp),
                                    modifier = Modifier.fillMaxWidth()) {
                                    Column(Modifier.padding(horizontal = 12.dp, vertical = 10.dp)) {
                                        Text("面谈已完成", style = MaterialTheme.typography.labelLarge,
                                            color = MaterialTheme.colorScheme.onSecondaryContainer)
                                        Text("确认前不会改变当前计划，草稿可先预览再决定。",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSecondaryContainer)
                                    }
                                }
                                Spacer(Modifier.height(8.dp))
                                PrimaryButton(
                                    text = if (state.generating) (state.progressMessage ?: "正在生成草稿…")
                                    else if (state.briefLoading) "正在核对口径…"
                                    else "生成计划草稿",
                                    onClick = vm::requestGeneration,
                                    enabled = state.canGenerate
                                )
                            }
                            // 生成进度不再挂在「面谈已完成」上:ADJUST 的 done 永远为 false,
                            // 生成 8–30 分钟里也必须看得到进度与 ETA,而不是输入框无声冻结。
                            if (shouldShowChatGenerationStrip(state.phase, state.generating, state.progress)) {
                                Spacer(Modifier.height(8.dp))
                                ChatGenerationStrip(state)
                            }
                            AiUsageFormat.statusLine(state.turnUsage, state.todayUsage)?.let { line ->
                                Text(
                                    line,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable(onClick = vm::openUsageSheet)
                                        .padding(vertical = 4.dp)
                                )
                            }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                AppTextField(
                                    value = input,
                                    onValueChange = { input = it },
                                    enabled = !state.busy,
                                    singleLine = false,
                                    maxLines = 4,
                                    placeholder = if (state.done) "还有要纠正的内容？" else "回答，也可以说说你的想法",
                                    modifier = Modifier.weight(1f)
                                )
                                IconButton(onClick = { vm.send(input); input = "" },
                                    enabled = !state.busy && input.isNotBlank()) {
                                    Icon(AppIcons.Send, contentDescription = "发送")
                                }
                            }
                            Spacer(Modifier.height(padding.calculateBottomPadding()))
                        }
                    }
                }
                }
            }
            InterviewPhase.DRAFT -> {
                val draft = state.plan
                if (draft != null) {
                    val today = LocalDate.now()
                    val diff = remember(draft, state.activePlan, today) { compareTodayItems(draft, state.activePlan, today) }
                    val html = remember(draft, diff, today, state.activeCompared, state.draftOverview) {
                        renderDraftHtml(draft, diff, today, state.activeCompared, overview = state.draftOverview)
                    }
                    DraftContent(draft, diff, html, fullscreen, state.activeCompared,
                        overview = state.draftOverview,
                        estimatedSubjects = state.brief?.examSubjects?.filter { it.estimated }?.map { it.name }.orEmpty(),
                        usage = state.jobUsage,
                        onFullscreen = { fullscreen = !fullscreen },
                        onConfirm = vm::confirm, onChat = { fullscreen = false; vm.backToChat() },
                        onProfile = { fullscreen = false; navController.navigate(Routes.planSetup(profileOnly = true)) },
                        onRetry = vm::retry, onDismiss = vm::dismissError,
                        canConfirm = state.canConfirm, error = state.error, bottom = padding.calculateBottomPadding())
                }
            }
            InterviewPhase.SUCCESS -> SuccessContent(
                plan = state.plan,
                showByokHint = state.showByokHint,
                onOpenDocument = {
                    navController.navigate(Routes.PLAN_DOCUMENT) {
                        popUpTo(Routes.PLAN_INTERVIEW) { inclusive = true }
                    }
                },
                onOpenAiSettings = {
                    navController.navigate(Routes.AI_SETTINGS) { launchSingleTop = true }
                },
                onBack = { navController.popBackStack() },
            )
        }
        state.briefResp?.takeIf { state.showBriefSheet }?.let { resp ->
            PlanBriefSheet(
                resp = resp,
                saving = state.briefLoading,
                onConfirm = vm::confirmBrief,
                onDismiss = vm::dismissBriefSheet
            )
        }
        if (state.showCapacityDialog) {
            state.capacityIssue?.let { issue ->
                CapacityOptionsDialog(
                    issue = issue,
                    onChoose = vm::chooseCapacity,
                    onDismiss = vm::dismissCapacityDialog
                )
            }
        }
        if (state.showUsageSheet) {
            AiUsageSheet(
                today = state.todayUsage,
                month = state.monthUsage,
                byFeature = state.usageByFeature,
                quota = state.todayQuota,
                onDismiss = vm::dismissUsageSheet
            )
        }
        // ADJUST 不消耗记忆,面板只在 BUILD 打开。压缩在飞时也允许关闭:
        // Material3 的 ModalBottomSheet 会先收起再回调 onDismissRequest,no-op 反而留下「已隐藏但还挂着」的面板;
        // 聊天输入已被 busy(含 compressing)挡住,压缩结果照常写回 state,重开面板即可看到。
        if (state.showMemorySheet && state.mode == InterviewMode.BUILD) {
            InterviewMemorySheet(
                stats = state.contextStats,
                foldedCount = state.foldedCount,
                memoryChars = state.contextStats?.memoryChars ?: (state.memory?.length ?: 0),
                compressing = state.compressing,
                // 服务端压缩保留最近 4 条:未折叠消息不多于 4 条时没有可折内容
                canCompress = (state.messages.size - state.foldedCount) > 4 && !state.busy,
                onCompress = vm::compressMemory,
                onDismiss = vm::dismissMemorySheet,
                inputTokens = state.turnUsage?.promptTokens,
                memoryError = state.memoryError,
            )
        }
        state.lockedConflict?.let { message ->
            LockedConflictDialog(
                message = message,
                lockedItems = state.activePlan?.items?.filter { it.locked && it.status != "done" }.orEmpty(),
                onGoUnlock = {
                    vm.dismissLockedConflict()
                    navController.navigate(Routes.PLAN) {
                        launchSingleTop = true
                        popUpTo(Routes.HOME) { saveState = true }
                        restoreState = true
                    }
                },
                onDismiss = vm::dismissLockedConflict
            )
        }
        if (state.quotaExhausted) {
            QuotaExhaustedDialog(
                onGoSettings = {
                    vm.dismissQuotaDialog()
                    navController.navigate(Routes.AI_SETTINGS) { launchSingleTop = true }
                },
                onDismiss = vm::dismissQuotaDialog,
                onOpenGuide = {
                    vm.dismissQuotaDialog()
                    navController.navigate(Routes.apiKeyGuide(ApiKeyGuide.FOCUS_CHOOSE)) {
                        launchSingleTop = true
                    }
                }
            )
        }
    }
}

/** 常用一句话:横向滚动,点一下直接发出去 */
@Composable
private fun QuickAdjustmentsRow(onSend: (String) -> Unit) {
    LazyRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        contentPadding = PaddingValues(horizontal = 2.dp)
    ) {
        items(QUICK_ADJUSTMENTS.size) { index ->
            OptionChip(text = QUICK_ADJUSTMENTS[index], onClick = { onSend(QUICK_ADJUSTMENTS[index]) })
        }
    }
}

/**
 * CHATTING 生成中的进度条:BUILD 跟在本来的「生成计划草稿」按钮下方,
 * ADJUST(没有「面谈已完成」区块)直接出现在输入框上方。
 * 内容沿用升级前 done 分支里的进度/ETA 展示;标题只在没有按钮可借文案时补一句。
 */
@Composable
private fun ChatGenerationStrip(state: InterviewUiState) {
    val percent = state.progress
    Column(Modifier.fillMaxWidth()) {
        if (!state.done) {
            Text(state.progressMessage ?: "正在生成计划…",
                style = MaterialTheme.typography.labelLarge)
            Spacer(Modifier.height(6.dp))
        }
        LinearProgressIndicator(
            progress = { if (percent == null) 0f else percent / 100f },
            modifier = Modifier.fillMaxWidth()
        )
        val elapsed = formatElapsed(state.elapsedSeconds)
        val eta = state.etaMinutes?.let { "预计 ${it.first}–${it.last} 分钟" } ?: "预计 8–30 分钟"
        Text(
            (percent?.let { "$it% · " } ?: "") +
                "已用 $elapsed · $eta · 可先退出，回来还能继续看进度",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(top = 4.dp)
        )
    }
}

/** 服务端追问时给出的可点选答案 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ClarifyOptionsRow(options: List<String>, onPick: (Int) -> Unit, modifier: Modifier = Modifier) {
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)) {
        options.forEachIndexed { index, label ->
            OptionChip(text = label, onClick = { onPick(index) })
        }
    }
}

/** 锁定冲突:列出被锁任务,先去计划页解锁再回来重排 */
@Composable
private fun LockedConflictDialog(
    message: String,
    lockedItems: List<PlanItemDto>,
    onGoUnlock: () -> Unit,
    onDismiss: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("有锁定任务挡住了这次调整") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(message, style = MaterialTheme.typography.bodyMedium)
                if (lockedItems.isNotEmpty()) {
                    Text(
                        "当前锁定的任务",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    lockedItems.take(6).forEach { item ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                AppIcons.Lock,
                                contentDescription = null,
                                modifier = Modifier.size(14.dp),
                                tint = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            Spacer(Modifier.width(6.dp))
                            Text(
                                "${item.planDate.takeLast(5)} · ${item.subject} · ${item.title}",
                                style = MaterialTheme.typography.bodySmall
                            )
                        }
                    }
                    Text(
                        "到计划页点开任务即可解锁，然后再回来说一次。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        },
        confirmButton = { TextButton(onClick = onGoUnlock) { Text("去计划页解锁") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("知道了") } }
    )
}

/** 入口声明的模式意图:空串表示「没指定」,交回面谈页按有没有生效计划自行判断 */
private fun parseModeIntent(raw: String): InterviewMode? = when (raw) {
    "build" -> InterviewMode.BUILD
    "adjust" -> InterviewMode.ADJUST
    else -> null
}

/**
 * 计划生效确认页。confirm 响应里就带着 document——文档没生成成功时(服务端设计上
 * 文档失败不连累每日清单)不再把考生推向一个必然报错的文档页,而是如实说明,
 * 并指向文档页的「重新生成文档」入口。
 */
@Composable
private fun SuccessContent(
    plan: PlanDto?,
    showByokHint: Boolean,
    onOpenDocument: () -> Unit,
    onOpenAiSettings: () -> Unit,
    onBack: () -> Unit,
) {
    Column(
        Modifier.fillMaxSize().padding(horizontal = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Box(
            Modifier.size(72.dp).background(
                MaterialTheme.colorScheme.primaryContainer, CircleShape
            ),
            contentAlignment = Alignment.Center,
        ) {
            Icon(AppIcons.CheckCircle, contentDescription = null,
                tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(40.dp))
        }
        Spacer(Modifier.height(20.dp))
        Text("计划已生效", style = MaterialTheme.typography.titleLarge)
        if (!plan?.title.isNullOrBlank()) {
            Spacer(Modifier.height(6.dp))
            Text(plan!!.title, style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        }
        Spacer(Modifier.height(4.dp))
        Text("每日任务从今天开始执行，完成情况会自动同步。",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        if (showByokHint) {
            Spacer(Modifier.height(14.dp))
            Surface(
                color = MaterialTheme.colorScheme.surfaceVariant,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(horizontal = 14.dp, vertical = 12.dp)) {
                    Text(
                        "以后调整计划会用你自己的 Key，没有的话去 AI 设置填一个，有免费的。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Spacer(Modifier.height(4.dp))
                    TextAction(text = "去 AI 设置", onClick = onOpenAiSettings)
                }
            }
        }
        Spacer(Modifier.height(32.dp))
        val documentMissing = plan != null && plan.document == null
        if (!documentMissing) {
            PrimaryButton(text = "查看全程规划文档", onClick = onOpenDocument)
        } else {
            Surface(
                color = MaterialTheme.colorScheme.surfaceVariant,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(horizontal = 14.dp, vertical = 12.dp)) {
                    Text("全程规划文档这次没有生成成功，不影响每日任务的执行。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Spacer(Modifier.height(4.dp))
                    Text("需要的话，可到「全程规划」页点「重新生成文档」补一份。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        Spacer(Modifier.height(10.dp))
        TextAction(text = "返回计划页", onClick = onBack)
    }
}


/** 聊天区副标题：把「AI 现在在做什么/已经确认了什么」显式说出来，减少人机感 */
private fun chatterSubtitle(state: InterviewUiState): String {
    if (state.mode == InterviewMode.ADJUST) return "说说发生了什么,我帮你重排近期计划"
    if (state.done) return "关键信息已齐，可以生成计划草稿了"
    val summary = state.brief?.summary?.trim().orEmpty()
    if (summary.isNotEmpty()) return "已确认：$summary"
    return "AI 会先补齐关键事实，再按你的空档排计划"
}

/**
 * 面谈页顶部的目标行:目标类型 + 两个考试日期。
 * 档案自带这一信息;面谈中途打开口径面板后还可从 brief 的档案摘要兜底,
 * 让考生随时确认 AI 是按哪场考试在提问(法考=客观题 + 主观题两场)。
 */
private fun interviewGoalLine(state: InterviewUiState): String? {
    val profile = state.profile
    val briefProfile = state.briefResp?.profile
    return goalLineText(
        targetType = profile?.targetType?.takeIf { it.isNotBlank() }
            ?: briefProfile?.targetType?.takeIf { it.isNotBlank() },
        examDate = profile?.examDate?.takeIf { it.isNotBlank() }
            ?: briefProfile?.examDate?.takeIf { it.isNotBlank() },
        checkpointExamDate = profile?.checkpointExamDate?.takeIf { it.isNotBlank() }
            ?: briefProfile?.checkpointExamDate?.takeIf { it.isNotBlank() },
        checkpointExamLabel = profile?.checkpointExamLabel?.takeIf { it.isNotBlank() }
            ?: briefProfile?.checkpointExamLabel?.takeIf { it.isNotBlank() }
    )
}

/**
 * 目标行文案;缺目标类型或主考试日时返回 null(不显示这一行)。
 * 客观题场次只有法考才有:切过目标类型的档案可能残留旧的客观题日
 * (服务端按「省略保留」语义不清列),非目标类型必须忽略,否则会显示「考研 · 客观题 …」。
 */
internal fun goalLineText(
    targetType: String?,
    examDate: String?,
    checkpointExamDate: String?,
    checkpointExamLabel: String?
): String? {
    val type = targetType?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    val exam = examDate?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    val checkpoint = checkpointExamDate
        ?.takeIf { type == CHECKPOINT_TARGET_TYPE }
        ?.trim()
        ?.takeIf { it.isNotEmpty() }
        ?: return "$type · 考试 $exam"
    val label = checkpointExamLabel?.trim()?.takeIf { it.isNotEmpty() } ?: "客观题"
    return "$type · $label $checkpoint / 主观题 $exam"
}

/**
 * 面谈进度的三个粗项：正式科目 / 空闲时段 / 固定占用，已确认显绿、未确认显灰。
 * 判定条件与服务端生成前的检查一致(assessPlanningFacts)，但这里只报粗项——
 * 逐科的范围、剩余量、里程碑等细项仍由服务端在回复里点名，免得两端各写一套规则互相漂移。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun InterviewProgress(brief: PlanBriefDto?, modifier: Modifier = Modifier) {
    val subjectsReady = !brief?.examSubjects.isNullOrEmpty()
    val availabilityReady = brief != null && brief.availabilityConfirmed &&
        brief.availability.isNotEmpty() && brief.availability.any { it.windows.isNotEmpty() }
    val commitmentsReady = brief?.commitmentsConfirmed == true
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)) {
        FactChip("正式科目", subjectsReady)
        FactChip("空闲时段", availabilityReady)
        FactChip("固定占用", commitmentsReady)
    }
}

@Composable
private fun FactChip(label: String, ready: Boolean) {
    StatusPill(
        text = if (ready) label else "待确认 · $label",
        tone = if (ready) PillTone.ACCENT else PillTone.NEUTRAL
    )
}

/** 一条回复拆成「一句接话」和「本轮要回答的问题」两类,只有后者需要被看见 */
private data class ReplyPart(val text: String, val isQuestion: Boolean)

private fun looksLikeQuestion(text: String): Boolean =
    text.contains('？') || text.contains('?') || text.endsWith("吗") || text.endsWith("呢")

/**
 * 提示词要求 AI 把「接话」和「本轮唯一的问题」用换行分成两段,所以按最后一段带问号的那句找问题;
 * 模型偶尔漏掉问号时退回「最后一段就是问题」——总比整段回复都平铺、考生自己找要强。
 * 单行且不像问句(收尾那句「可以生成计划草稿了」)就按普通文字渲染,不硬套问题样式。
 */
private fun replyParts(content: String): List<ReplyPart> {
    val lines = content.split('\n').map { it.trim() }.filter { it.isNotEmpty() }
    if (lines.isEmpty()) return emptyList()
    val questionAt = if (lines.size == 1) {
        if (looksLikeQuestion(lines[0])) 0 else -1
    } else {
        lines.indexOfLast { looksLikeQuestion(it) }.takeIf { it >= 0 } ?: lines.lastIndex
    }
    return lines.mapIndexed { index, text -> ReplyPart(text, index == questionAt) }
}

@Composable
private fun MessageBubble(
    message: InterviewMessageDto,
    options: List<String> = emptyList(),
    optionsEnabled: Boolean = false,
    onOption: (String) -> Unit = {},
) {
    if (message.role == "user") {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            Surface(color = MaterialTheme.colorScheme.primaryContainer, shape = RoundedCornerShape(16.dp),
                modifier = Modifier.fillMaxWidth(0.85f)) {
                Text(message.content, modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onPrimaryContainer)
            }
        }
        return
    }
    // AI 侧只留两块:一句灰色接话 + 一张醒目的「本轮要回答的问题」卡片,
    // 考生扫一眼就知道该答什么,不必在整段文字里找问号。
    // 气泡限宽 + 左侧头像(A1):全宽气泡让对话区像文档而不是聊天,重心松散。
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Start) {
        PlannerAvatar()
        Spacer(Modifier.width(8.dp))
        Column(Modifier.fillMaxWidth(0.8f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("规划师", style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.secondary)
            }
            Spacer(Modifier.height(6.dp))
            Surface(color = MaterialTheme.colorScheme.surface, shape = RoundedCornerShape(16.dp),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
                Column(Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    replyParts(message.content).forEach { part ->
                        if (part.isQuestion) QuestionCard(part.text)
                        else Text(part.text, style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    QuickAnswers(options, optionsEnabled, onOption)
                }
            }
        }
    }
}

/** 规划师头像:对话身份一目了然,打字提示也复用它保持连续 */
@Composable
private fun PlannerAvatar() {
    Box(
        Modifier.size(28.dp)
            .background(MaterialTheme.colorScheme.secondaryContainer, CircleShape),
        contentAlignment = Alignment.Center
    ) {
        Icon(AppIcons.Sparkles, contentDescription = null,
            modifier = Modifier.size(16.dp), tint = MaterialTheme.colorScheme.secondary)
    }
}

/** 本轮唯一的问题:单独填色,和上面的接话拉开层级 */
@Composable
private fun QuestionCard(text: String) {
    Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = RoundedCornerShape(12.dp)) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 9.dp)) {
            Text("请回答", style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.secondary)
            Spacer(Modifier.height(3.dp))
            Text(text, style = MaterialTheme.typography.titleMedium,
                color = MaterialTheme.colorScheme.onSecondaryContainer)
        }
    }
}

@Composable
private fun TypingRow() {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        PlannerAvatar()
        Spacer(Modifier.width(8.dp))
        CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp)
        Spacer(Modifier.width(8.dp))
        Text("规划师正在整理…", style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun QuickAnswers(options: List<String>, enabled: Boolean, onOption: (String) -> Unit) {
    if (!enabled || options.isEmpty()) return
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        options.forEach { option ->
            OptionChip(text = option, onClick = { onOption(option) })
        }
    }
}

@Composable
private fun ColumnScope.DraftContent(
    draft: PlanDto, diff: TodayItemDiff, html: String, fullscreen: Boolean, activeCompared: Boolean,
    overview: com.yanzhong.app.data.remote.PlanOverviewDto?,
    estimatedSubjects: List<String>,
    usage: com.yanzhong.app.data.remote.UsageSummaryDto?,
    onFullscreen: () -> Unit, onConfirm: () -> Unit, onChat: () -> Unit,
    onProfile: () -> Unit, onRetry: () -> Unit, onDismiss: () -> Unit,
    canConfirm: Boolean, error: String?, bottom: androidx.compose.ui.unit.Dp
) {
    if (!fullscreen) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
            Text("DRAFT · 尚未生效", color = MaterialTheme.colorScheme.tertiary,
                style = MaterialTheme.typography.labelMedium)
            Text(draft.title, style = MaterialTheme.typography.titleMedium)
            AiUsageFormat.draftLine(usage)?.let {
                Text(it, style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (estimatedSubjects.isNotEmpty()) Text(
                "其中 ${estimatedSubjects.joinToString("、")} 的细节是 AI 按经验估的，「回聊天更正」可逐项改",
                color = MaterialTheme.colorScheme.tertiary,
                style = MaterialTheme.typography.bodySmall)
            Text(if (activeCompared) "今天将移除 ${diff.removed.size} 项，新增 ${diff.added.size} 项"
                else "当前计划读取失败，无法对比今日移除项", style = MaterialTheme.typography.bodySmall)
            if (activeCompared && diff.removed.isNotEmpty()) Text("移除：${diff.removed.joinToString("、") { it.title }}", style = MaterialTheme.typography.bodySmall)
            if (diff.added.isNotEmpty()) Text("新增：${diff.added.joinToString("、") { it.title }}", style = MaterialTheme.typography.bodySmall)
            overview?.let {
                Spacer(Modifier.height(10.dp))
                PlanBudgetTable(budget = it.budget, subjects = it.subjects, warnings = it.warnings)
            }
        }
    }
    DraftWebView(html, Modifier.weight(1f).fillMaxWidth())
    Surface(color = MaterialTheme.colorScheme.surface) {
        Column(Modifier.fillMaxWidth()) {
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp)) {
                if (!fullscreen) {
                    InterviewError(error, onRetry, onDismiss)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SecondaryButton(text = "回聊天更正", onClick = onChat, modifier = Modifier.weight(1f))
                        SecondaryButton(text = "改档案重生成", onClick = onProfile, modifier = Modifier.weight(1f))
                    }
                    Spacer(Modifier.height(8.dp))
                    PrimaryButton(text = "确认并启用这份计划", onClick = onConfirm, enabled = canConfirm)
                }
                TextAction(
                    text = if (fullscreen) "退出全屏预览" else "全屏阅读草稿",
                    onClick = onFullscreen,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(Modifier.height(bottom))
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
internal fun DraftWebView(html: String, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val webView = remember(context) {
        WebView(context).apply {
            settings.javaScriptEnabled = false
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.domStorageEnabled = false
            settings.blockNetworkLoads = true
            settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
            settings.javaScriptCanOpenWindowsAutomatically = false
            settings.setSupportMultipleWindows(false)
            webViewClient = object : android.webkit.WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: android.webkit.WebResourceRequest): Boolean = true
            }
        }
    }
    DisposableEffect(webView) { onDispose { webView.destroy() } }
    AndroidView(factory = { webView }, modifier = modifier, update = {
        if (it.tag != html) {
            it.tag = html
            it.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null)
        }
    })
}

/**
 * L2 整页预览浮层:用「active plan + 调整单 changes」本地合成预览计划,
 * 复用 renderDraftHtml(含「本次调整」章节)与 DraftWebView,底部直接确认。
 */
@Composable
private fun AdjustmentPreviewColumn(
    state: InterviewUiState,
    onBack: () -> Unit,
    onConfirm: () -> Unit,
    onRetry: () -> Unit,
    onDismiss: () -> Unit,
    bottom: androidx.compose.ui.unit.Dp,
) {
    val adjustment = state.adjustment ?: return
    val preview = remember(state.activePlan, adjustment) { buildAdjustmentPreview(state.activePlan, adjustment) }
    if (preview == null) {
        Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center) {
            Text("当前计划还没读到,无法整页预览", style = MaterialTheme.typography.bodyLarge)
            TextAction(text = "回聊天", onClick = onBack)
        }
        return
    }
    val today = LocalDate.now()
    val diff = remember(preview, state.activePlan, today) { compareTodayItems(preview, state.activePlan, today) }
    val html = remember(preview, diff, today, adjustment) {
        renderDraftHtml(preview, diff, today, activeCompared = true, adjustment = adjustment)
    }
    Column(Modifier.fillMaxSize()) {
        DraftWebView(html, Modifier.weight(1f).fillMaxWidth())
        Surface(color = MaterialTheme.colorScheme.surface) {
            Column(Modifier.fillMaxWidth()) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp)) {
                    InterviewError(state.error, onRetry, onDismiss)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SecondaryButton(text = "回聊天", onClick = onBack, modifier = Modifier.weight(1f))
                        PrimaryButton(
                            text = if (state.confirming) "正在生效…" else "确认调整",
                            onClick = onConfirm,
                            enabled = !state.busy,
                            modifier = Modifier.weight(1f)
                        )
                    }
                    Spacer(Modifier.height(bottom))
                }
            }
        }
    }
}

@Composable
private fun InterviewError(error: String?, onRetry: () -> Unit, onDismiss: () -> Unit) {
    AnimatedVisibility(
        visible = error != null,
        enter = fadeIn(tween(AppMotion.State)) + expandVertically(tween(AppMotion.State)),
        exit = fadeOut(tween(AppMotion.Tab)) + shrinkVertically(tween(AppMotion.Tab))
    ) {
        error?.let { ErrorRow(it, onRetry, onDismiss) }
    }
}

@Composable
private fun ErrorRow(error: String, onRetry: () -> Unit, onDismiss: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.weight(1f))
        TextAction(text = "重试", onClick = onRetry)
        TextAction(text = "关闭", onClick = onDismiss)
    }
}
