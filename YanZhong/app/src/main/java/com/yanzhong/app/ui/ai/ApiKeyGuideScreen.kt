package com.yanzhong.app.ui.ai

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.background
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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.navigation.NavHostController
import com.yanzhong.app.ui.theme.AppCard
import com.yanzhong.app.ui.theme.CONTENT_MAX_WIDTH
import com.yanzhong.app.ui.theme.RowDivider
import com.yanzhong.app.ui.theme.SectionHeader
import com.yanzhong.app.ui.theme.SubPageHeader
import com.yanzhong.app.ui.theme.TextAction
import com.yanzhong.app.ui.theme.appScreenBrush

/** 自带 API Key 的站内图文指引:三步怎么拿 Key + 各厂商官网入口(系统浏览器打开) */
@Composable
fun ApiKeyGuideScreen(padding: PaddingValues, navController: NavHostController) {
    val context = LocalContext.current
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
                .padding(horizontal = 20.dp)
                .padding(bottom = padding.calculateBottomPadding() + 24.dp)
        ) {
            SubPageHeader(
                title = "如何获取 API Key",
                meta = "三步拿到自己的模型密钥",
                onBack = { navController.popBackStack() }
            )
            Spacer(Modifier.height(16.dp))
            SectionHeader("三步搞定")
            Spacer(Modifier.height(8.dp))
            ApiKeyGuide.steps.forEachIndexed { index, step ->
                StepCard(index = index + 1, step = step)
                Spacer(Modifier.height(10.dp))
            }
            Spacer(Modifier.height(10.dp))
            SectionHeader("厂商官网入口", meta = "点按钮用浏览器打开")
            Spacer(Modifier.height(8.dp))
            AppCard(Modifier.fillMaxWidth()) {
                ApiKeyGuide.providers.forEachIndexed { index, provider ->
                    if (index > 0) RowDivider()
                    Row(
                        Modifier.fillMaxWidth().padding(vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(provider.name, style = MaterialTheme.typography.titleSmall)
                            if (provider.note.isNotBlank()) {
                                Text(
                                    provider.note,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                        TextAction(text = "去官网", onClick = { openExternalUrl(context, provider.url) })
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
            Text(
                ApiKeyGuide.DISCLAIMER,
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

/** 用系统浏览器打开外部地址;没装浏览器时 Toast 把地址带给用户 */
private fun openExternalUrl(context: Context, url: String) {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    runCatching { context.startActivity(intent) }.onFailure {
        Toast.makeText(context, "没能打开浏览器。地址:$url", Toast.LENGTH_LONG).show()
    }
}