package com.yanzhong.app.ui.plan

import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

/**
 * AI 生成内容的显式标识:计划草稿、调整建议、计划文档三处都要挂。
 *
 * 文案固定、不做开关:只要这块内容来自模型,就必须让用户看见「这是 AI 写的」。
 * 颜色跟随 onSurfaceVariant,不抢正文;字号用 labelSmall,一行放得下。
 */
@Composable
internal fun AiGeneratedNote(modifier: Modifier = Modifier) {
    Spacer(Modifier.height(4.dp))
    Text(
        text = "以上内容由 AI 生成，仅供参考",
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = modifier,
    )
}
