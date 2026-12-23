package com.yanzhong.app.ui.ai

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

/**
 * 额度用完的统一提示(个人余额耗尽或全站月度预算到线):出路只有填写自己的 API Key。
 * [onGoSettings] 非空时主按钮跳 AI 设置页(设置页里有 Key 表单);
 * 为 null 时(没有导航控制器的页面)只留「知道了」,文案里指路。
 * [onOpenGuide] 非空时在正文下给一条「看获取教程」直达指引页,给不会找 Key 的用户兜底。
 * 点弹层外或返回键走 [onDismiss]。
 */
@Composable
fun QuotaExhaustedDialog(
    onGoSettings: (() -> Unit)?,
    onDismiss: () -> Unit,
    onOpenGuide: (() -> Unit)? = null
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("免费体验额度已用完") },
        text = {
            Column {
                Text(
                    if (onGoSettings != null) "在「AI 设置」里填写自己的 API Key 就能继续使用，之后也不再消耗额度。"
                    else "在「我的 → AI 设置」里填写自己的 API Key 就能继续使用，之后也不再消耗额度；AI 设置页里有「获取教程」。",
                    style = MaterialTheme.typography.bodyMedium
                )
                if (onOpenGuide != null) {
                    TextButton(
                        onClick = onOpenGuide,
                        contentPadding = PaddingValues(0.dp),
                        modifier = Modifier.heightIn(min = 48.dp)
                    ) {
                        Text("不会弄？看获取教程")
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { onGoSettings?.invoke() ?: onDismiss() }) {
                Text(if (onGoSettings != null) "去填 API Key" else "知道了")
            }
        },
        dismissButton = if (onGoSettings != null) {
            { TextButton(onClick = onDismiss) { Text("稍后再说") } }
        } else null
    )
}