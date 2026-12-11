package com.yanzhong.app.ui.plan

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import com.yanzhong.app.data.remote.InterviewContextDto
import com.yanzhong.app.ui.theme.AppSheet
import com.yanzhong.app.ui.theme.PrimaryButton
import com.yanzhong.app.ui.theme.ProgressLine

/** 面板里的一行分类明细;纯数据,便于单测锁住「哪四类、顺序如何」 */
internal data class MemoryBreakdownRow(val label: String, val tokens: Int)

/**
 * 上下文按来源拆成固定四类(与服务端 InterviewContextBreakdownDto 字段一一对应)。
 * 服务端还没返回占用估算(stats == null)时不给明细,面板也不硬编 0 值冒充明细。
 */
internal fun memoryBreakdownRows(stats: InterviewContextDto?): List<MemoryBreakdownRow> {
    if (stats == null) return emptyList()
    val b = stats.breakdown
    return listOf(
        MemoryBreakdownRow("系统提示词", b.systemPrompt),
        MemoryBreakdownRow("备考档案与目标", b.profile),
        MemoryBreakdownRow("摘要记忆", b.memory),
        MemoryBreakdownRow("最近对话", b.messages),
    )
}

/**
 * 面板脚注里的「上轮输入 tokens」:取自该轮响应的 usage(promptTokens,见设计稿 §3.5)。
 * 旧服务端不返回 usage、或该轮没走模型时整段隐藏——硬编 0 反而误导。
 */
internal fun memoryInputTokensLabel(tokens: Long?): String? =
    tokens?.takeIf { it > 0 }?.let { "上轮输入 $it tokens" }

/**
 * 「面谈记忆」面板:让考生随时看到上下文占用、由什么组成,以及是否值得手动压缩。
 * 透明优先——即使从没点过压缩,自动折叠也保证对话能继续,这里只解释它、不劝人点。
 */
@Composable
fun InterviewMemorySheet(
    stats: InterviewContextDto?,
    foldedCount: Int,
    memoryChars: Int,
    compressing: Boolean,
    canCompress: Boolean,
    onCompress: () -> Unit,
    onDismiss: () -> Unit,
    inputTokens: Long? = null,
    memoryError: String? = null,
) {
    AppSheet(title = "面谈记忆", onDismiss = onDismiss) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically) {
            Text("上下文窗口", style = MaterialTheme.typography.titleSmall)
            Text("约 ${stats?.percent ?: 0}%", style = MaterialTheme.typography.titleSmall)
        }
        Spacer(Modifier.height(8.dp))
        ProgressLine(progress = ((stats?.percent ?: 0) / 100f).coerceIn(0f, 1f))
        Spacer(Modifier.height(8.dp))
        Text("超过 24 条会自动把早期对话收进摘要，不压缩也能继续聊。",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(14.dp))
        memoryBreakdownRows(stats).forEach { row ->
            Row(Modifier.fillMaxWidth().padding(vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically) {
                // 8dp 圆点只给 height 不给 width 会不可见,用 size 同时锁宽高
                Box(Modifier.size(8.dp).clip(CircleShape).background(MaterialTheme.colorScheme.secondary))
                Spacer(Modifier.size(8.dp))
                Text(row.label, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                Text("${row.tokens} tokens", style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Spacer(Modifier.height(8.dp))
        // 脚注第三段是可选的「上轮实际输入 tokens」:有 usage 才追加,没有就只显示前两段
        val footnote = buildString {
            append("已折叠 $foldedCount 条 · 摘要 $memoryChars/800 字")
            memoryInputTokensLabel(inputTokens)?.let { append(" · ").append(it) }
        }
        Text(footnote,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(14.dp))
        // 压缩失败的错误行在面板后面会被遮住,重试就是再点一次下面的压缩按钮
        memoryError?.let { message ->
            Text(message, style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.error)
            Spacer(Modifier.height(8.dp))
        }
        PrimaryButton(
            text = if (compressing) "正在压缩…" else "压缩早期对话",
            onClick = onCompress,
            // 保留最近 4 条:可折部分不足时按钮就该是灰的,点不出「折叠了 0 条」
            enabled = canCompress && !compressing,
        )
        Spacer(Modifier.height(6.dp))
        Text("会把较早内容摘要进记忆，需等待片刻并消耗少量 AI 额度。",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}