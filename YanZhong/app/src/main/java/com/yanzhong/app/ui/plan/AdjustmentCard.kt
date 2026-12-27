package com.yanzhong.app.ui.plan

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.yanzhong.app.data.remote.AdjustmentChangeDto
import com.yanzhong.app.data.remote.AdjustmentOptionDto
import com.yanzhong.app.ui.theme.AppCard
import com.yanzhong.app.ui.theme.PillTone
import com.yanzhong.app.ui.theme.PrimaryButton
import com.yanzhong.app.ui.theme.SecondaryButton
import com.yanzhong.app.ui.theme.StatusPill
import com.yanzhong.app.ui.theme.TextAction

/** 复习节奏代码 → 中文徽标(回炉/模考/自测);null/未知/脏字符串一律返回 null,旧计划不打标签也不崩 */
internal fun cadenceLabel(cadence: String?): String? = when (cadence?.trim()?.lowercase()) {
    "weekly" -> "回炉"
    "mock" -> "模考"
    "selftest" -> "自测"
    else -> null
}

/**
 * 章节类型代码 → 中文徽标(学习/练习/复习)。
 * 与服务端 `chapterDisplay` 同口径:学习章已掌握时展示「回顾」;未知类型返回 null。
 */
internal fun chapterKindLabel(kind: String?, mastered: Boolean = false): String? =
    when (kind?.trim()?.lowercase()) {
        "learn" -> if (mastered) "回顾" else "学习"
        "practice" -> "练习"
        "review" -> "复习"
        else -> null
    }

/**
 * 计划任务徽标组合:章节类型(学习/练习/复习/回顾)+ 复习节奏(回炉/模考/自测)。
 * 首页任务行与计划页共用同一口径;旧计划/脏数据返回空列表,不打标签也不崩。
 */
internal fun planTaskBadges(
    chapterKind: String?,
    mastered: Boolean,
    cadence: String?
): List<PlanItemBadgeSpec> = listOfNotNull(
    chapterKindLabel(chapterKind, mastered)?.let { PlanItemBadgeSpec(it, emphasized = false) },
    cadenceLabel(cadence)?.let { PlanItemBadgeSpec(it, emphasized = true) },
)

/** 单条变动的一行描述,如「挪动 · 数学 · 09-30 → 10-01」;带节奏/章节时在动作后追加 */
internal fun adjustmentChangeLine(change: AdjustmentChangeDto): String {
    val subject = change.subject.ifBlank { "任务" }
    val base = when (change.kind) {
        "moved" -> {
            val from = change.from?.planDate.orEmpty().takeLast(5)
            val to = change.to?.planDate.orEmpty().takeLast(5)
            "挪动 · $subject · $from → $to"
        }
        "added" -> "新增 · $subject · ${change.to?.title.orEmpty()}"
        "removed" -> "删除 · $subject · ${change.from?.title.orEmpty()}"
        else -> "调整 · $subject · ${change.from?.title.orEmpty()}"
    }
    val tags = listOfNotNull(
        cadenceLabel(change.cadence),
        change.chapterTitle?.trim()?.takeIf { it.isNotEmpty() }
    )
    val withTags = if (tags.isEmpty()) base else "$base · ${tags.joinToString(" · ")}"
    val note = change.note?.takeIf { it.isNotBlank() } ?: return withTags
    return "$withTags · $note"
}

/**
 * 结构性变化的路由卡:考试日期/长期作息/科目/章节掌握这类改动不能在对话里自动写档案,
 * 只把考生引到现有档案页或口径面板,由本人在那边改完再走既有的重新生成流程。
 */
@Composable
internal fun RouteCard(
    /** 卡片标题与右侧状态胶囊由 route/reason 映射,避免 scope 也显示「先确认章节口径」 */
    title: String,
    pillText: String,
    body: String,
    actionLabel: String,
    enabled: Boolean,
    loading: Boolean = false,
    onAction: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    AppCard(modifier = modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                title,
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.weight(1f)
            )
            StatusPill(pillText, PillTone.NEUTRAL)
        }
        Spacer(Modifier.height(6.dp))
        Text(
            body,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(Modifier.height(10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
            SecondaryButton(
                text = "先不用",
                onClick = onDismiss,
                enabled = enabled,
                modifier = Modifier.weight(1f)
            )
            PrimaryButton(
                text = actionLabel,
                onClick = onAction,
                enabled = enabled,
                loading = loading,
                modifier = Modifier.weight(1f)
            )
        }
    }
}

/**
 * 行程调整的变动清单卡:确认前零副作用,确认后才生效;
 * 多方案时上方并列可选项,选定方案的影响与变动明细在下方同步刷新。
 * 「重说一次」只收起卡片(服务端 draft 会被下一次 adjust 原地覆盖)。
 */
@Composable
internal fun AdjustmentCard(
    summary: String,
    tier: String,
    changes: List<AdjustmentChangeDto>,
    confirming: Boolean,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    options: List<AdjustmentOptionDto>? = null,
    selectedOption: String? = null,
    selecting: Boolean = false,
    applied: Boolean = false,
    onSelectOption: (String) -> Unit = {},
    onUndo: (() -> Unit)? = null,
    onPreview: (() -> Unit)? = null,
    /** 计划里含复习节奏任务时由调用方置 true:即使这批变动没碰到也要提示固定口径 */
    showCadenceHint: Boolean = false,
    /** 非 AI 模板调整传 false，不挂「由 AI 生成」标识；原 AI 调用点不传即保持默认 true */
    generatedByAi: Boolean = true,
    dismissLabel: String = "重说一次",
    modifier: Modifier = Modifier,
) {
    AppCard(modifier = modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                if (applied) "调整已生效" else "调整清单",
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.weight(1f)
            )
            StatusPill(if (applied) "已生效" else "待确认", if (applied) PillTone.ACCENT else PillTone.NEUTRAL)
        }
        Spacer(Modifier.height(6.dp))
        Text(
            summary,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        if (generatedByAi) AiGeneratedNote()
        if (!options.isNullOrEmpty()) {
            Spacer(Modifier.height(8.dp))
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                options.forEachIndexed { index, option ->
                    AdjustmentOptionCard(
                        option = option,
                        index = index,
                        selected = option.id == selectedOption,
                        enabled = !confirming && !selecting,
                        onClick = { onSelectOption(option.id) }
                    )
                }
            }
        }
        Spacer(Modifier.height(8.dp))
        changes.take(8).forEach { change ->
            Text(adjustmentChangeLine(change), style = MaterialTheme.typography.bodySmall)
        }
        if (changes.size > 8) {
            Text(
                "…共 ${changes.size} 条变动，确认后可在计划页查看全部",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        // 复习节奏任务默认固定:调整只会动普通任务,碰到它们必须点名;这里把风险说在前面
        if (showCadenceHint || changes.any { it.cadence != null }) {
            Spacer(Modifier.height(6.dp))
            Text(
                "复习节奏任务（回炉/模考/自测）默认固定，不会被自动移动或删除；确需改动请点名说明。",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        if (onPreview != null) {
            TextAction(
                text = "查看整页预览",
                onClick = onPreview,
                modifier = Modifier.align(Alignment.Start)
            )
        }
        Spacer(Modifier.height(4.dp))
        if (applied) {
            if (onUndo != null) {
                TextAction(text = "撤销这次调整", onClick = onUndo, danger = true)
            }
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                SecondaryButton(
                    text = dismissLabel,
                    onClick = onDismiss,
                    enabled = !confirming && !selecting,
                    modifier = Modifier.weight(1f)
                )
                PrimaryButton(
                    text = if (options.isNullOrEmpty()) "确认调整" else "按这个方案调整",
                    onClick = onConfirm,
                    enabled = !confirming && !selecting && changes.isNotEmpty(),
                    loading = confirming,
                    modifier = Modifier.weight(1f)
                )
            }
            if (selecting) {
                Spacer(Modifier.height(4.dp))
                Text(
                    "正在换方案…",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
    }
}
