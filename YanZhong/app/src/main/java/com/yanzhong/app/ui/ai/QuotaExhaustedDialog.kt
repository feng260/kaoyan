package com.yanzhong.app.ui.ai

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable

/**
 * 额度用完的统一提示(个人余额耗尽或全站月度预算到线):出路只有填写自己的 API Key。
 * [onGoSettings] 非空时主按钮跳 AI 设置页(设置页里有 Key 表单);
 * 为 null 时(没有导航控制器的页面)只留「知道了」,文案里指路。
 * 点弹层外或返回键走 [onDismiss]。
 */
@Composable
fun QuotaExhaustedDialog(onGoSettings: (() -> Unit)?, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("免费体验额度已用完") },
        text = {
            Text(
                if (onGoSettings != null) "在「AI 设置」里填写自己的 API Key 就能继续使用，之后也不再消耗额度。"
                else "在「我的 → AI 设置」里填写自己的 API Key 就能继续使用，之后也不再消耗额度。",
                style = MaterialTheme.typography.bodyMedium
            )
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