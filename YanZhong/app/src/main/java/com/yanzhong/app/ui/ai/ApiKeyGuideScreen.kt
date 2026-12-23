package com.yanzhong.app.ui.ai

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.background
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.navigation.NavHostController
import com.yanzhong.app.ui.theme.AppCard
import com.yanzhong.app.ui.theme.AppIcons
import com.yanzhong.app.ui.theme.CONTENT_MAX_WIDTH
import com.yanzhong.app.ui.theme.RowDivider
import com.yanzhong.app.ui.theme.SectionHeader
import com.yanzhong.app.ui.theme.SubPageHeader
import com.yanzhong.app.ui.theme.TextAction
import com.yanzhong.app.ui.theme.appScreenBrush
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first

/**
 * 自带 API Key 的站内图文指引:30 秒选一家 → 通用四步 → 分厂商步骤(折叠) → 常见问题 → 安全提醒。
 * [focus] 来自路由参数:choose=停留在顶部、faq=滚到常见问题、某厂商 id=展开并滚到那家。
 */
@Composable
fun ApiKeyGuideScreen(
    padding: PaddingValues,
    navController: NavHostController,
    focus: String = ""
) {
    val context = LocalContext.current
    val density = LocalDensity.current
    val topInsetPx = with(density) { 28.dp.roundToPx() }
    val scrollState = rememberScrollState()
    val knownProviderIds = remember { ApiKeyGuide.providers.map { it.id }.toSet() }
    var expandedId by rememberSaveable { mutableStateOf(if (focus in knownProviderIds) focus else "") }
    var openFaq by rememberSaveable { mutableStateOf(-1) }
    val providerOffsets = remember { mutableStateMapOf<String, Int>() }
    var faqOffset by remember { mutableIntStateOf(-1) }

    LaunchedEffect(focus) {
        when {
            focus == ApiKeyGuide.FOCUS_FAQ -> {
                val y = snapshotFlow { faqOffset }.first { it >= 0 }
                scrollState.animateScrollTo((y - topInsetPx).coerceAtLeast(0))
            }
            focus.isNotBlank() && focus != ApiKeyGuide.FOCUS_CHOOSE && focus in knownProviderIds -> {
                expandedId = focus
                val y = snapshotFlow { providerOffsets[focus] }.filterNotNull().first()
                scrollState.animateScrollTo((y - topInsetPx).coerceAtLeast(0))
            }
        }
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
                title = "如何获取 API Key",
                meta = "选一家模型厂商，拿到 Key 回日拱填上",
                onBack = { navController.popBackStack() }
            )
            Spacer(Modifier.height(16.dp))

            SectionHeader("30 秒选一家")
            Spacer(Modifier.height(8.dp))
            AppCard(Modifier.fillMaxWidth()) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    ApiKeyGuide.chooseHints.forEach { hint ->
                        Row(verticalAlignment = Alignment.Top) {
                            Box(
                                Modifier
                                    .padding(top = 7.dp)
                                    .size(5.dp)
                                    .clip(CircleShape)
                                    .background(MaterialTheme.colorScheme.primary)
                            )
                            Spacer(Modifier.width(9.dp))
                            Text(
                                hint,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
            }

            Spacer(Modifier.height(20.dp))
            SectionHeader("通用四步")
            Spacer(Modifier.height(8.dp))
            ApiKeyGuide.steps.forEachIndexed { index, step ->
                StepCard(index = index + 1, step = step)
                Spacer(Modifier.height(10.dp))
            }

            Spacer(Modifier.height(10.dp))
            SectionHeader("分厂商步骤", meta = "点开看详细做法")
            Spacer(Modifier.height(8.dp))
            ApiKeyGuide.providers.forEach { provider ->
                ProviderCard(
                    provider = provider,
                    expanded = expandedId == provider.id,
                    onToggle = { expandedId = if (expandedId == provider.id) "" else provider.id },
                    onOpenUrl = { openExternalUrl(context, it) },
                    modifier = Modifier.onGloballyPositioned {
                        providerOffsets[provider.id] = it.positionInParent().y.toInt()
                    }
                )
                Spacer(Modifier.height(10.dp))
            }

            Spacer(Modifier.height(10.dp))
            Column(
                Modifier
                    .fillMaxWidth()
                    .onGloballyPositioned { faqOffset = it.positionInParent().y.toInt() }
            ) {
                SectionHeader("常见问题", meta = "点开看答案")
                Spacer(Modifier.height(8.dp))
                AppCard(Modifier.fillMaxWidth()) {
                    ApiKeyGuide.faqs.forEachIndexed { index, faq ->
                        if (index > 0) RowDivider(startIndent = 0.dp)
                        FaqRow(
                            faq = faq,
                            expanded = openFaq == index,
                            onToggle = { openFaq = if (openFaq == index) -1 else index }
                        )
                    }
                }
            }

            Spacer(Modifier.height(20.dp))
            SectionHeader("安全提醒")
            Spacer(Modifier.height(8.dp))
            AppCard(Modifier.fillMaxWidth()) {
                Row(verticalAlignment = Alignment.Top) {
                    Icon(
                        AppIcons.Lock,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        ApiKeyGuide.SAFETY_TIP,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }

            Spacer(Modifier.height(12.dp))
            Text(
                "信息核对至 ${ApiKeyGuide.VERIFIED_AT}。${ApiKeyGuide.DISCLAIMER}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

@Composable
private fun StepCard(index: Int, step: ApiKeyGuideStep) {
    AppCard(Modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.Top) {
            StepBadge(index)
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    step.title,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    step.detail,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
    }
}

@Composable
private fun StepBadge(index: Int) {
    Box(
        Modifier
            .size(28.dp)
            .clip(CircleShape)
            .background(MaterialTheme.colorScheme.primary.copy(alpha = 0.12f)),
        contentAlignment = Alignment.Center
    ) {
        Text(
            "$index",
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.primary
        )
    }
}

@Composable
private fun ProviderCard(
    provider: ApiKeyGuideProvider,
    expanded: Boolean,
    onToggle: () -> Unit,
    onOpenUrl: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    AppCard(modifier = modifier.fillMaxWidth(), onClick = onToggle) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(
                    provider.name,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold
                )
                if (provider.note.isNotBlank()) {
                    Text(
                        provider.note,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
            Icon(
                if (expanded) AppIcons.ChevronUp else AppIcons.ChevronDown,
                contentDescription = if (expanded) "收起" else "展开",
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(20.dp)
            )
        }
        if (expanded) {
            if (provider.tags.isNotEmpty()) {
                Spacer(Modifier.height(10.dp))
                Text(
                    provider.tags.joinToString(" · "),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary
                )
            }
            if (provider.summary.isNotBlank()) {
                Spacer(Modifier.height(6.dp))
                Text(
                    provider.summary,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            if (provider.steps.isNotEmpty()) {
                Spacer(Modifier.height(12.dp))
                provider.steps.forEachIndexed { index, step ->
                    Row(verticalAlignment = Alignment.Top) {
                        StepBadge(index + 1)
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) {
                            Text(
                                step.title,
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.SemiBold
                            )
                            Spacer(Modifier.height(2.dp))
                            Text(
                                step.detail,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                    if (index < provider.steps.lastIndex) Spacer(Modifier.height(10.dp))
                }
            }
            if (provider.pitfalls.isNotEmpty()) {
                Spacer(Modifier.height(12.dp))
                Text(
                    "避坑",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold
                )
                Spacer(Modifier.height(4.dp))
                provider.pitfalls.forEach { tip ->
                    Row(Modifier.padding(vertical = 2.dp), verticalAlignment = Alignment.Top) {
                        Text(
                            "·",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Spacer(Modifier.width(6.dp))
                        Text(
                            tip,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }
            Spacer(Modifier.height(6.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextAction(text = "去官网", onClick = { onOpenUrl(provider.url) })
                if (provider.docsUrl.isNotBlank()) {
                    TextAction(text = "官方文档", onClick = { onOpenUrl(provider.docsUrl) })
                }
            }
        }
    }
}

@Composable
private fun FaqRow(faq: ApiKeyGuideFaq, expanded: Boolean, onToggle: () -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(onClick = onToggle)
            .padding(vertical = 10.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                faq.question,
                style = MaterialTheme.typography.titleSmall,
                modifier = Modifier.weight(1f)
            )
            Spacer(Modifier.width(8.dp))
            Icon(
                if (expanded) AppIcons.ChevronUp else AppIcons.ChevronDown,
                contentDescription = if (expanded) "收起" else "展开",
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(18.dp)
            )
        }
        if (expanded) {
            Spacer(Modifier.height(6.dp))
            Text(
                faq.answer,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

/** 用系统浏览器打开外部地址;没装浏览器时 Toast 把地址带给用户 */
private fun openExternalUrl(context: Context, url: String) {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    runCatching { context.startActivity(intent) }.onFailure {
        Toast.makeText(context, "没能打开浏览器。地址:$url", Toast.LENGTH_LONG).show()
    }
}