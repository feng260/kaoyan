package com.yanzhong.app.ui.ai

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavHostController
import androidx.compose.foundation.layout.PaddingValues
import com.yanzhong.app.ui.theme.AppSheet
import com.yanzhong.app.ui.theme.CONTENT_MAX_WIDTH
import com.yanzhong.app.ui.theme.ListRow
import com.yanzhong.app.ui.theme.PrimaryButton
import com.yanzhong.app.ui.theme.SecondaryButton
import com.yanzhong.app.ui.theme.SegmentedChips
import com.yanzhong.app.ui.theme.SingleSelectChips
import com.yanzhong.app.ui.theme.SubPageHeader
import com.yanzhong.app.ui.theme.appScreenBrush
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

@Composable
fun AiSettingsScreen(padding: PaddingValues, navController: NavHostController) {
    val vm: AiSettingsViewModel = viewModel()
    val state by vm.ui.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { vm.refresh() }

    Box(
        Modifier.fillMaxSize().background(appScreenBrush()),
        contentAlignment = Alignment.TopCenter
    ) {
        Column(
            Modifier
                .widthIn(max = CONTENT_MAX_WIDTH)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .statusBarsPadding()
                .padding(bottom = padding.calculateBottomPadding() + 24.dp)
        ) {
            SubPageHeader(
                title = "AI 设置",
                meta = "额度、签到与自带 API Key",
                onBack = { navController.popBackStack() }
            )

            Spacer(Modifier.height(12.dp))
            ModeCard(state, vm)
            Spacer(Modifier.height(12.dp))
            QuotaCard(state, vm)
            Spacer(Modifier.height(12.dp))
            ByokCard(state, vm)

            if (state.message.isNotBlank() || state.error.isNotBlank()) {
                Spacer(Modifier.height(12.dp))
                Text(
                    text = state.error.ifBlank { state.message },
                    style = MaterialTheme.typography.bodySmall,
                    color = if (state.error.isNotBlank()) MaterialTheme.colorScheme.error
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 20.dp)
                )
            }
        }
    }
}

@Composable
private fun ModeCard(state: AiSettingsUiState, vm: AiSettingsViewModel) {
    Column(Modifier.padding(horizontal = 20.dp)) {
        Text("模型来源", style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(8.dp))
        SegmentedChips(
            options = listOf("用日拱的模型（消耗额度）", "用自己的 API Key（不消耗额度）"),
            selectedIndex = if (state.mode == "byok") 1 else 0,
            onSelect = { vm.setMode(it == 1) },
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(6.dp))
        // SegmentedChips 没有单项禁用,「服务端未开启」改用点击后的提示 + 下方说明小字表达
        Text(
            text = when {
                !state.byokAvailable -> "服务端还没开启自带 Key 功能,现在只能用日拱的模型。"
                state.mode == "byok" -> "AI 调用走你自己的账户,不消耗额度。"
                else -> "AI 调用消耗额度,额度用完后需要签到或改用自己的 Key。"
            },
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}

@Composable
private fun QuotaCard(state: AiSettingsUiState, vm: AiSettingsViewModel) {
    Column(Modifier.padding(horizontal = 20.dp)) {
        Text("我的额度", style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(8.dp))
        if (state.loading) {
            Text("正在读取…", style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            return@Column
        }
        Text(AiQuotaFormat.tokens(state.quota.balance), style = MaterialTheme.typography.headlineSmall)
        val estimate = AiQuotaFormat.planEstimateText(state.quota.balance, state.planGenerateTokens)
        if (estimate.isNotBlank()) {
            Text(estimate, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Spacer(Modifier.height(8.dp))
        QuotaBar(AiQuotaFormat.progress(state.quota.balance, state.quota.cap))
        Spacer(Modifier.height(4.dp))
        Text(
            "上限 ${AiQuotaFormat.tokens(state.quota.cap)}",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(Modifier.height(12.dp))
        PrimaryButton(
            text = AiQuotaFormat.checkinButtonText(state.quota.checkedInToday, state.quota.checkinReward),
            onClick = vm::checkin,
            // cap 为 0 说明额度信息没读到(初次加载失败),此时「签到领 0」不该可点
            enabled = !state.quota.checkedInToday && !state.checkingIn && state.quota.cap > 0,
            loading = state.checkingIn,
            modifier = Modifier.fillMaxWidth()
        )
    }
}

@Composable
private fun QuotaBar(progress: Float) {
    Box(
        Modifier
            .fillMaxWidth()
            .height(8.dp)
            .clip(RoundedCornerShape(4.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
    ) {
        Box(
            Modifier
                .fillMaxWidth(progress)
                .height(8.dp)
                .clip(RoundedCornerShape(4.dp))
                .background(MaterialTheme.colorScheme.primary)
        )
    }
}

@Composable
private fun ByokCard(state: AiSettingsUiState, vm: AiSettingsViewModel) {
    var showProviderSheet by remember { mutableStateOf(false) }
    Column(Modifier.padding(horizontal = 20.dp)) {
        Text("自己的 API Key", style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(8.dp))

        val saved = state.byok
        if (saved != null) {
            Text(
                "${saved.baseUrl} · ${saved.model} · sk-...${saved.keyHint}",
                style = MaterialTheme.typography.bodyMedium
            )
            saved.lastVerifiedAt?.let { millis ->
                val at = Instant.ofEpochMilli(millis)
                    .atZone(ZoneId.systemDefault())
                    .format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm"))
                Text("上次验证 $at", style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Spacer(Modifier.height(8.dp))
            SecondaryButton(text = "删除这个 Key", onClick = vm::deleteKey, danger = true)
            Spacer(Modifier.height(12.dp))
        }

        if (!state.byokAvailable) {
            Text(
                "服务端还没开启自带 Key 功能,暂时只能用日拱的模型。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            return@Column
        }

        // 厂商预设走站内自制底部弹层,不用系统下拉
        ListRow(
            title = "厂商",
            subtitle = state.providers.firstOrNull { it.id == state.selectedProviderId }?.name ?: "点此选择",
            onClick = { showProviderSheet = true }
        )
        if (showProviderSheet) {
            AppSheet(title = "选择厂商", onDismiss = { showProviderSheet = false }) {
                SingleSelectChips(
                    options = state.providers.map { it.name },
                    selected = state.providers.firstOrNull { it.id == state.selectedProviderId }?.name,
                    onSelect = { name ->
                        vm.selectProvider(state.providers.first { it.name == name }.id)
                        showProviderSheet = false
                    }
                )
            }
        }
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = state.baseUrl,
            onValueChange = vm::updateBaseUrl,
            label = { Text("接口地址(必须 https)") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(
            value = state.model,
            onValueChange = vm::updateModel,
            label = { Text("模型名") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(
            value = state.apiKey,
            onValueChange = vm::updateApiKey,
            label = { Text("API Key") },
            singleLine = true,
            visualTransformation = if (state.keyVisible) VisualTransformation.None else PasswordVisualTransformation(),
            trailingIcon = {
                TextButton(onClick = vm::toggleKeyVisible) { Text(if (state.keyVisible) "隐藏" else "显示") }
            },
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(12.dp))
        PrimaryButton(
            text = "测试并保存",
            onClick = vm::saveKey,
            enabled = !state.saving,
            loading = state.saving,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(8.dp))
        Text(
            "你的 Key 会加密存储在日拱服务器上,只用于代你调用模型,不会展示给任何人,可以随时删除。",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}