package com.yanzhong.app.ui.plan

import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import androidx.navigation.NavHostController
import com.yanzhong.app.ui.nav.Routes
import com.yanzhong.app.ui.theme.AppCard
import com.yanzhong.app.ui.theme.AppIcons
import com.yanzhong.app.ui.theme.CONTENT_MAX_WIDTH
import com.yanzhong.app.ui.theme.PillTone
import com.yanzhong.app.ui.theme.PrimaryButton
import com.yanzhong.app.ui.theme.SecondaryButton
import com.yanzhong.app.ui.theme.StatusPill
import com.yanzhong.app.ui.theme.SubPageHeader
import com.yanzhong.app.ui.theme.TextAction

/**
 * 制定方式选择：AI 定制 vs 内置风格模板（无 AI）。
 * 两条链路各自独立入口、独立页面、独立接口；选错可以随时返回重选。
 */
@Composable
fun GenerateMethodScreen(
    padding: PaddingValues,
    navController: NavHostController,
    targetType: String = "",
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp)
            .padding(bottom = padding.calculateBottomPadding() + 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        SubPageHeader(
            title = "你想怎么排计划？",
            meta = "两种方式任选其一，确认草稿前都不会动现有计划",
            onBack = { navController.popBackStack() },
            modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
        )

        Spacer(Modifier.height(8.dp))
        Column(
            modifier = Modifier.widthInMax(),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            MethodCard(
                icon = AppIcons.Calendar,
                title = "模板生成（不用 AI）",
                badge = "0 额度消耗",
                badgeTone = PillTone.SUCCESS,
                desc = "按备考风格方法论与你的真实空闲时段，几秒钟直接排出全程计划。",
                points = listOf(
                    "内置考研 408 / 考研通用 / 考公 / 法考 / 专升本专属风格",
                    "按科目学习顺序、薄弱项和进度逐周排具体章节与题型",
                    "资料不够时会明确告诉你补哪几项，补完再生成",
                    "不需要任何 API Key，也不占站长的 AI 额度",
                ),
                primaryText = "用模板制定",
                onPrimary = { navController.navigate(Routes.planTemplate(targetType = targetType)) { launchSingleTop = true } },
                secondaryText = "直接微调当前模板计划",
                onSecondary = if (targetType.isNotBlank()) ({
                    navController.navigate(Routes.planTemplate(targetType = targetType, mode = "adjust"))
                }) else null,
            )

            MethodCard(
                icon = AppIcons.Sparkles,
                title = "AI 生成（对话定制）",
                badge = "深度对话",
                badgeTone = PillTone.ACCENT,
                desc = "和 AI 规划师聊你的特殊情况、瓶颈与目标，由大模型定制全程方案。",
                points = listOf(
                    "适合目标特殊、自律瓶颈复杂或想自由追问的考生",
                    "支持一句话行程调整、章节掌握情况联动与备考体检",
                    "消耗新人赠送的体验 AI 额度，或你自己的 API Key",
                ),
                primaryText = "和 AI 聊聊制定",
                onPrimary = { navController.navigate(Routes.planInterview("build")) { launchSingleTop = true } },
            )

            AppCard {
                Text("用模板完全够用吗？", style = MaterialTheme.typography.titleSmall)
                Spacer(Modifier.height(6.dp))
                Text(
                    "日常备考 80% 的时间都是「跟着章节推进 + 刷题 + 复盘」。模板把各科目公认有效的节奏写成了规则，对大多数同学足够稳。遇到计划跟不上时，模板也能按「减负 / 均衡 / 补进度」一键重排。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(4.dp))
                TextAction(
                    text = "想了解免费额度或 API Key？查看获取教程",
                    onClick = { navController.navigate(Routes.apiKeyGuide()) },
                )
            }
        }
    }
}

private fun Modifier.widthInMax(): Modifier = this.then(Modifier.fillMaxWidth())

@Composable
private fun MethodCard(
    icon: ImageVector,
    title: String,
    badge: String,
    badgeTone: PillTone,
    desc: String,
    points: List<String>,
    primaryText: String,
    onPrimary: () -> Unit,
    secondaryText: String? = null,
    onSecondary: (() -> Unit)? = null,
) {
    AppCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, contentDescription = null, modifier = Modifier.size(24.dp), tint = MaterialTheme.colorScheme.primary)
            Spacer(Modifier.size(10.dp))
            Text(title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
            StatusPill(badge, badgeTone)
        }
        Spacer(Modifier.height(10.dp))
        Text(desc, style = MaterialTheme.typography.bodyMedium)
        Spacer(Modifier.height(10.dp))
        points.forEach { p ->
            Row(verticalAlignment = Alignment.Top, modifier = Modifier.padding(vertical = 2.dp)) {
                Icon(
                    AppIcons.Check,
                    contentDescription = null,
                    modifier = Modifier.padding(top = 3.dp).size(14.dp),
                    tint = MaterialTheme.colorScheme.primary,
                )
                Spacer(Modifier.size(8.dp))
                Text(p, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Spacer(Modifier.height(14.dp))
        PrimaryButton(text = primaryText, onClick = onPrimary, modifier = Modifier.fillMaxWidth())
        if (secondaryText != null && onSecondary != null) {
            Spacer(Modifier.height(4.dp))
            SecondaryButton(text = secondaryText, onClick = onSecondary, modifier = Modifier.fillMaxWidth())
        }
    }
}
