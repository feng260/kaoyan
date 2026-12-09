package com.yanzhong.app.ui.ai

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable

/**
 * 额度用完的统一提示:余额已经为 0,给两条出路——签到领额度,或改用自己的 Key。
 * [onGoSettings] 非空时两个按钮都跳 AI 设置页(设置页里同时有签到按钮和 Key 表单);
 * 为 null 时(没有导航控制器的页面)只留「知道了」,文案里指路。
 * 点弹层外或返回键走 [onDismiss]。
 */
@Composable
fun QuotaExhaustedDialog(onGoSettings: (() -> Unit)?, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("免费额度已用完") },
        text = {
            Text(
                if (onGoSettings != null) "当前余额 0。每天签到可以领额度，也可以改用自己的 API Key，这样就不再消耗额度。"
                else "当前余额 0。每天签到可以领额度，也可以在「我的 → AI 设置」里改用自己的 API Key。",
                style = MaterialTheme.typography.bodyMedium
            )
        },
        confirmButton = {
            TextButton(onClick = { onGoSettings?.invoke() ?: onDismiss() }) {
                Text(if (onGoSettings != null) "去签到" else "知道了")
            }
        },
        dismissButton = if (onGoSettings != null) {
            { TextButton(onClick = onGoSettings) { Text("填自己的 Key") } }
        } else null
    )
}