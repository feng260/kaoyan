package com.yanzhong.app.ui.legal

import android.app.Activity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.yanzhong.app.ui.theme.AppCard
import com.yanzhong.app.ui.theme.AppIcons
import com.yanzhong.app.ui.theme.BrandGradient
import com.yanzhong.app.ui.theme.PrimaryButton
import com.yanzhong.app.ui.theme.TextAction

/** 首启同意门:同意前不启动任何业务网络请求、不申请通知权限 */
@Composable
fun ConsentGate() {
    val vm: ConsentViewModel = viewModel()
    val context = LocalContext.current
    val opener = rememberPolicyOpener()
    var checked by rememberSaveable { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }

    Box(
        Modifier
            .fillMaxSize()
            .background(Brush.verticalGradient(BrandGradient))
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .statusBarsPadding()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp, vertical = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Column(Modifier.fillMaxWidth().widthIn(max = 440.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        AppIcons.GraduationCap,
                        contentDescription = null,
                        tint = Color.White,
                        modifier = Modifier.size(40.dp)
                    )
                    Spacer(Modifier.size(12.dp))
                    Text("日拱", style = MaterialTheme.typography.headlineSmall, color = Color.White)
                }
                Spacer(Modifier.height(20.dp))
                AppCard(contentPadding = PaddingValues(20.dp)) {
                    Text("开始之前", style = MaterialTheme.typography.titleLarge)
                    Spacer(Modifier.height(8.dp))
                    Text(
                        "日拱只收集多设备同步学习记录所必需的数据。请先了解以下处理方式:",
                        style = MaterialTheme.typography.bodyMedium
                    )
                    Spacer(Modifier.height(18.dp))
                    Text(
                        "日拱怎么处理你的数据",
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Spacer(Modifier.height(10.dp))
                    // 一条一行、图标对齐:原来四条挤在一个 Text 的换行里,扫读时像一块密文
                    DataPoint(AppIcons.ShieldCheck, "用户名、邮箱、学习记录保存在日拱服务器,密码只存哈希")
                    Spacer(Modifier.height(10.dp))
                    DataPoint(AppIcons.Sparkles, "生成计划时会把备考档案发送给模型服务商 DeepSeek")
                    Spacer(Modifier.height(10.dp))
                    DataPoint(AppIcons.Mail, "注册与找回密码的验证码邮件经 SMTP 服务商发送")
                    Spacer(Modifier.height(10.dp))
                    DataPoint(AppIcons.DatabaseBackup, "数据库每日备份加密存放在腾讯云 COS,保留 30 天")

                    Spacer(Modifier.height(18.dp))
                    Row(verticalAlignment = Alignment.Top) {
                        Checkbox(checked = checked, onCheckedChange = { checked = it })
                        Spacer(Modifier.width(4.dp))
                        Column(Modifier.padding(top = 2.dp)) {
                            Text(
                                "我已阅读并同意",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                PolicyLink("用户协议") { opener(LEGAL_PATH_TERMS) }
                                Text(
                                    "和",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                                PolicyLink("隐私政策") { opener(LEGAL_PATH_PRIVACY) }
                            }
                        }
                    }
                    Spacer(Modifier.height(16.dp))
                    PrimaryButton(
                        text = "同意并继续",
                        onClick = {
                            if (busy) return@PrimaryButton
                            busy = true
                            vm.accept { busy = false }
                        },
                        enabled = checked && !busy,
                        loading = busy
                    )
                    TextAction(
                        text = "不同意,退出应用",
                        onClick = { (context as? Activity)?.finish() },
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            }
        }
    }
}

/** 一条数据说明:图标与首行文字对齐,长句换行后不压图标 */
@Composable
private fun DataPoint(icon: ImageVector, text: String) {
    Row(Modifier.fillMaxWidth()) {
        Icon(
            icon,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(top = 1.dp).size(16.dp)
        )
        Spacer(Modifier.width(8.dp))
        Text(
            text,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(1f)
        )
    }
}
