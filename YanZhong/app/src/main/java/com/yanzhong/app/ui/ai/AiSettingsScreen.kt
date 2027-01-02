package com.yanzhong.app.ui.ai

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavHostController
import com.yanzhong.app.data.remote.ByokDto
import com.yanzhong.app.data.remote.ProviderDto
import com.yanzhong.app.ui.nav.Routes
import com.yanzhong.app.ui.theme.AppCard
import com.yanzhong.app.ui.theme.AppIcons
import com.yanzhong.app.ui.theme.AppSelectField
import com.yanzhong.app.ui.theme.AppSheet
import com.yanzhong.app.ui.theme.AppTextField
import com.yanzhong.app.ui.theme.BrandGradient
import com.yanzhong.app.ui.theme.CONTENT_MAX_WIDTH
import com.yanzhong.app.ui.theme.PillTone
import com.yanzhong.app.ui.theme.PrimaryButton
import com.yanzhong.app.ui.theme.ProgressLine
import com.yanzhong.app.ui.theme.RowDivider
import com.yanzhong.app.ui.theme.SectionHeader
import com.yanzhong.app.ui.theme.SegmentedChips
import com.yanzhong.app.ui.theme.SingleSelectItem
import com.yanzhong.app.ui.theme.SingleSelectList
import com.yanzhong.app.ui.theme.StatusPill
import com.yanzhong.app.ui.theme.SubPageHeader
import com.yanzhong.app.ui.theme.SuccessGreen
import com.yanzhong.app.ui.theme.TextAction
import com.yanzhong.app.ui.theme.appScreenBrush
import com.yanzhong.app.ui.theme.insetSurfaceColor
import com.yanzhong.app.ui.theme.successContentColor
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.roundToInt

@Composable
fun AiSettingsScreen(padding: PaddingValues, navController: NavHostController) {
    val vm: AiSettingsViewModel = viewModel()
    val state by vm.ui.collectAsStateWithLifecycle()
    val scrollState = rememberScrollState()
    LaunchedEffect(Unit) { vm.refresh() }
    // 保存按钮在页面下半部分,失败横幅却固定在顶部:报错时回到顶部,否则用户只看到页面没反应
    LaunchedEffect(state.error) {
        if (state.error.isNotBlank()) scrollState.animateScrollTo(0)
    }

    Box(
        Modifier.fillMaxSize().background(appScreenBrush()),
        contentAlignment = Alignment.TopCenter
    ) {
        Column(
            Modifier
                .widthIn(max = CONTENT_MAX_WIDTH)
                .fillMaxWidth()
                .verticalScroll(scrollState)
                .statusBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = padding.calculateBottomPadding() + 24.dp)
        ) {
            SubPageHeader(
                title = "AI 设置",
                meta = "模型来源、额度与自带 API Key",
                onBack = { navController.popBackStack() }
            )
            NoticeBanner(
                state = state,
                vm = vm,
                onOpenGuide = {
                    navController.navigate(Routes.apiKeyGuide(ApiKeyGuide.FOCUS_FAQ)) { launchSingleTop = true }
                }
            )
            Spacer(Modifier.height(20.dp))
            SectionHeader("模型来源")
            Spacer(Modifier.height(8.dp))
            ModeCard(state, vm)
            Spacer(Modifier.height(20.dp))
            SectionHeader("我的额度")
            Spacer(Modifier.height(8.dp))
            QuotaCard(state, vm)
            Spacer(Modifier.height(20.dp))
            SectionHeader(
                title = "自带 API Key",
                meta = if (state.mode == "byok") "使用中" else null,
                action = {
                    if (state.byokAvailable) {
                        TextAction(
                            text = "获取教程",
                            onClick = {
                                navController.navigate(Routes.apiKeyGuide(ApiKeyGuide.FOCUS_CHOOSE)) {
                                    launchSingleTop = true
                                }
                            },
                            icon = AppIcons.Info
                        )
                    }
                }
            )
            Spacer(Modifier.height(8.dp))
            ByokCard(
                state = state,
                vm = vm,
                onOpenGuide = { focus ->
                    navController.navigate(Routes.apiKeyGuide(focus)) { launchSingleTop = true }
                }
            )
        }
    }
}

@Composable
private fun NoticeBanner(state: AiSettingsUiState, vm: AiSettingsViewModel, onOpenGuide: () -> Unit) {
    val isError = state.error.isNotBlank()
    val text = state.error.ifBlank { state.message }
    if (text.isBlank()) return
    val colors = MaterialTheme.colorScheme
    Spacer(Modifier.height(12.dp))
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = if (isError) colors.errorContainer else SuccessGreen.copy(alpha = 0.12f),
        contentColor = if (isError) colors.onErrorContainer else successContentColor,
        modifier = Modifier.fillMaxWidth()
    ) {
        Column {
            Row(
                Modifier.padding(start = 14.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    if (isError) AppIcons.Info else AppIcons.CheckCircle,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp)
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    text,
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.weight(1f).padding(vertical = 12.dp)
                )
                IconButton(onClick = vm::dismissMessage, modifier = Modifier.size(40.dp)) {
                    Icon(AppIcons.Close, contentDescription = "关闭提示", modifier = Modifier.size(16.dp))
                }
            }
            if (isError) {
                TextAction(
                    text = "保存失败？看常见原因",
                    onClick = onOpenGuide,
                    modifier = Modifier
                        .align(Alignment.End)
                        .padding(end = 8.dp, bottom = 2.dp)
                )
            }
        }
    }
}

@Composable
private fun ModeCard(state: AiSettingsUiState, vm: AiSettingsViewModel) {
    AppCard {
        SegmentedChips(
            options = listOf("日拱额度", "自带 API Key"),
            selectedIndex = if (state.mode == "byok") 1 else 0,
            onSelect = { vm.setMode(it == 1) }
        )
        Spacer(Modifier.height(10.dp))
        Text(
            text = when {
                !state.byokAvailable -> "服务端还没开启自带 Key 功能，现在只能用日拱的模型。"
                state.mode == "byok" -> "AI 调用走你自己的账户，不消耗额度。"
                else -> "AI 调用消耗额度，免费额度用完后可在下方填写自己的 API Key 继续使用。"
            },
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}

@Composable
private fun QuotaCard(state: AiSettingsUiState, vm: AiSettingsViewModel) {
    AppCard {
        if (state.loading) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                Spacer(Modifier.width(10.dp))
                Text(
                    "正在读取额度…",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            return@AppCard
        }
        Row(verticalAlignment = Alignment.Bottom) {
            Text(
                AiQuotaFormat.tokens(state.quota.balance),
                style = MaterialTheme.typography.headlineMedium
            )
            Spacer(Modifier.width(6.dp))
            Text(
                "tokens",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(bottom = 4.dp)
            )
        }
        val estimate = AiQuotaFormat.planEstimateText(state.quota.balance, state.planGenerateTokens)
        if (estimate.isNotBlank()) {
            Spacer(Modifier.height(2.dp))
            Text(
                estimate,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        Spacer(Modifier.height(14.dp))
        if (state.quota.cap > 0) {
            val progress = AiQuotaFormat.progress(state.quota.balance, state.quota.cap)
            ProgressLine(
                progress = progress,
                height = 8.dp,
                brush = Brush.linearGradient(BrandGradient)
            )
            Spacer(Modifier.height(6.dp))
            Row {
                Text(
                    "上限 ${AiQuotaFormat.tokens(state.quota.cap)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Spacer(Modifier.weight(1f))
                Text(
                    "剩余 ${(progress * 100).roundToInt()}%",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        } else {
            Text(
                "额度信息暂时没读到，稍后再试。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        if (state.quota.checkinReward > 0) {
            Spacer(Modifier.height(16.dp))
            if (state.quota.checkedInToday) {
                CheckedInStrip(reward = state.quota.checkinReward)
            } else {
                PrimaryButton(
                    text = AiQuotaFormat.checkinButtonText(false, state.quota.checkinReward),
                    onClick = vm::checkin,
                    enabled = !state.checkingIn && state.quota.cap > 0,
                    loading = state.checkingIn
                )
            }
        }
    }
}

@Composable
private fun CheckedInStrip(reward: Long) {
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = SuccessGreen.copy(alpha = 0.12f),
        contentColor = successContentColor,
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(AppIcons.CheckCircle, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(10.dp))
            Column {
                Text(
                    "今日已签到，明天再来",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold
                )
                Text(
                    "明天签到可领 ${AiQuotaFormat.tokens(reward)} tokens",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
    }
}

@Composable
private fun ByokCard(state: AiSettingsUiState, vm: AiSettingsViewModel, onOpenGuide: (String) -> Unit) {
    var showProviderSheet by remember { mutableStateOf(false) }
    Column {
        AppCard {
            val saved = state.byok
            if (saved != null) {
                SavedKeySummary(saved)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextAction(
                        text = "删除这个 Key",
                        onClick = vm::deleteKey,
                        icon = AppIcons.Delete,
                        danger = true
                    )
                }
                Spacer(Modifier.height(4.dp))
                RowDivider()
                Spacer(Modifier.height(16.dp))
            }

            if (!state.byokAvailable) {
                Text(
                    "服务端还没开启自带 Key 功能，暂时只能用日拱的模型。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                return@AppCard
            }

            val provider = state.providers.firstOrNull { it.id == state.selectedProviderId }
            AppSelectField(
                label = "厂商",
                value = provider?.name ?: "选择厂商",
                onClick = { showProviderSheet = true }
            )
            if (provider == null) {
                Spacer(Modifier.height(6.dp))
                Text(
                    "选好厂商会自动填好接口地址和默认模型；标「有免费额度」的注册后通常能免费用，具体以官网为准。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            TextAction(
                text = if (provider == null) "不知道选哪家？看教程与费用说明"
                else "查看「${provider.name}」的获取步骤",
                onClick = { onOpenGuide(provider?.id ?: ApiKeyGuide.FOCUS_CHOOSE) },
                icon = AppIcons.Info
            )
            Spacer(Modifier.height(4.dp))
            AppTextField(
                value = state.baseUrl,
                onValueChange = vm::updateBaseUrl,
                label = "接口地址",
                placeholder = "https://api.example.com/v1",
                supportingText = "必须以 https:// 开头",
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri)
            )
            Spacer(Modifier.height(12.dp))
            AppTextField(
                value = state.model,
                onValueChange = vm::updateModel,
                label = "模型名",
                placeholder = "如 deepseek-flash"
            )
            Spacer(Modifier.height(12.dp))
            AppTextField(
                value = state.apiKey,
                onValueChange = vm::updateApiKey,
                label = "API Key",
                placeholder = "sk-...",
                visualTransformation = if (state.keyVisible) VisualTransformation.None
                else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                trailingIcon = {
                    IconButton(onClick = vm::toggleKeyVisible) {
                        Icon(
                            if (state.keyVisible) AppIcons.EyeOff else AppIcons.Eye,
                            contentDescription = if (state.keyVisible) "隐藏 Key" else "显示 Key"
                        )
                    }
                }
            )
            Spacer(Modifier.height(16.dp))
            PrimaryButton(
                text = "测试并保存",
                onClick = vm::saveKey,
                enabled = !state.saving,
                loading = state.saving,
                icon = AppIcons.ShieldCheck
            )
            Spacer(Modifier.height(10.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    AppIcons.Lock,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(14.dp)
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    "Key 加密存在日拱服务器，只用于代你调用模型，可随时删除。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }

        if (showProviderSheet) {
            AppSheet(
                title = "选择厂商",
                subtitle = "选好后自动填好接口地址和默认模型",
                onDismiss = { showProviderSheet = false }
            ) {
                TextAction(
                    text = "不知道选哪家？看各平台费用与门槛",
                    onClick = {
                        showProviderSheet = false
                        onOpenGuide(ApiKeyGuide.FOCUS_CHOOSE)
                    },
                    icon = AppIcons.Info
                )
                SingleSelectList(
                    items = state.providers.map { p ->
                        SingleSelectItem(id = p.id, label = p.name, caption = providerCaption(p))
                    },
                    selectedId = state.selectedProviderId.ifBlank { null },
                    onSelect = { id ->
                        vm.selectProvider(id)
                        showProviderSheet = false
                    }
                )
            }
        }
    }
}

@Composable
private fun SavedKeySummary(saved: ByokDto) {
    Column(
        Modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.medium)
            .background(insetSurfaceColor())
            .padding(14.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier
                    .size(34.dp)
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.primary.copy(alpha = 0.12f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    AppIcons.Key,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(17.dp)
                )
            }
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    saved.model.ifBlank { "已保存的 Key" },
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    saved.baseUrl,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            if (saved.lastVerifiedAt != null) {
                StatusPill("已验证", PillTone.SUCCESS)
            }
        }
        val verified = saved.lastVerifiedAt?.let {
            Instant.ofEpochMilli(it)
                .atZone(ZoneId.systemDefault())
                .format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm"))
        }
        val meta = buildList {
            if (saved.keyHint.isNotBlank()) add("Key 末四位 ${saved.keyHint}")
            if (verified != null) add("上次验证 $verified")
        }
        if (meta.isNotEmpty()) {
            Spacer(Modifier.height(8.dp))
            Text(
                meta.joinToString(" · "),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

private fun providerCaption(provider: ProviderDto): String? {
    val badge = if (provider.freeQuota) "有免费额度" else null
    val detail = when {
        provider.id == "custom" -> "手动填写接口地址与模型"
        provider.baseUrl.isBlank() -> null
        provider.models.isNotEmpty() -> "${hostOf(provider.baseUrl)} · ${provider.models.first()}"
        else -> hostOf(provider.baseUrl)
    }
    return listOfNotNull(badge, detail).joinToString(" · ").ifBlank { null }
}

private fun hostOf(baseUrl: String): String =
    baseUrl.removePrefix("https://")
        .removePrefix("http://")
        .substringBefore('/')
        .ifBlank { baseUrl }