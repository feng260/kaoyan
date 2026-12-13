package com.yanzhong.app.ui.profile

import android.content.Context
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavHostController
import com.yanzhong.app.ui.theme.*
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun EditProfileScreen(padding: PaddingValues, navController: NavHostController) {
    val vm: EditProfileViewModel = viewModel()
    val state by vm.ui.collectAsStateWithLifecycle()
    val context = LocalContext.current
    var showAvatarSheet by remember { mutableStateOf(false) }
    var showPresets by remember { mutableStateOf(false) }
    var cameraUri by remember { mutableStateOf<Uri?>(null) }
    var showDatePicker by remember { mutableStateOf(false) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) vm.startAvatarCrop(uri)
    }
    val cameraLauncher = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val uri = cameraUri
        cameraUri = null
        if (ok && uri != null) vm.startAvatarCrop(uri)
    }
    LaunchedEffect(state.saved) { if (state.saved) navController.popBackStack() }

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
                .padding(bottom = padding.calculateBottomPadding() + 24.dp)
        ) {
            SubPageHeader(
                title = "编辑资料",
                meta = "头像、昵称与个性签名",
                onBack = { navController.popBackStack() },
                modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp)
            )
            Column(
                Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(16.dp)
            ) {
                UserAvatar(
                    state.selectedPreset, state.customAvatar, 96.dp,
                    modifier = Modifier.clip(CircleShape).clickable { showAvatarSheet = true }
                )
                TextAction(text = "更换头像", onClick = { showAvatarSheet = true })
                AnimatedVisibility(
                    visible = state.loading,
                    enter = fadeIn(tween(AppMotion.State)) + expandVertically(tween(AppMotion.State)),
                    exit = fadeOut(tween(AppMotion.Tab)) + shrinkVertically(tween(AppMotion.Tab))
                ) {
                    LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                }

                OutlinedTextField(
                    value = state.nickname, onValueChange = vm::setNickname,
                    label = { Text("昵称") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                    supportingText = { Text("${codePointLength(state.nickname)}/32") }
                )
                OutlinedTextField(
                    value = state.signature, onValueChange = vm::setSignature,
                    label = { Text("个性签名") }, minLines = 2, modifier = Modifier.fillMaxWidth(),
                    supportingText = { Text("${codePointLength(state.signature)}/100") }
                )

                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("性别", style = MaterialTheme.typography.bodyMedium)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("secret" to "保密", "male" to "男", "female" to "女", "other" to "其他").forEach { (key, label) ->
                            FilterChip(selected = state.gender == key, onClick = { vm.setGender(key) }, label = { Text(label) })
                        }
                    }
                }

                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("生日", style = MaterialTheme.typography.bodyMedium)
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(12.dp))
                            .clickable { showDatePicker = true }
                            .padding(horizontal = 16.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            state.birthday.ifBlank { "点击选择生日" },
                            style = MaterialTheme.typography.bodyLarge,
                            color = if (state.birthday.isBlank()) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.weight(1f)
                        )
                        if (state.birthday.isNotBlank()) {
                            TextAction(text = "清除", onClick = { vm.setBirthday("") })
                        }
                    }
                }

                AnimatedVisibility(
                    visible = state.error.isNotBlank(),
                    enter = fadeIn(tween(AppMotion.State)) + expandVertically(tween(AppMotion.State)),
                    exit = fadeOut(tween(AppMotion.Tab)) + shrinkVertically(tween(AppMotion.Tab))
                ) {
                    Text(
                        state.error,
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
                PrimaryButton(text = "保存", onClick = vm::save, loading = state.saving, enabled = !state.loading, modifier = Modifier.fillMaxWidth())
            }
        }
    }

    if (showAvatarSheet) {
        AppSheet(
            title = "更换头像",
            onDismiss = { showAvatarSheet = false; showPresets = false }
        ) {
            RowGroup {
                ListRow(
                    title = "从相册选择", icon = AppIcons.Gallery,
                    onClick = {
                        showAvatarSheet = false
                        showPresets = false
                        picker.launch("image/*")
                    }
                )
                RowDivider()
                ListRow(
                    title = "拍照", icon = AppIcons.Camera,
                    onClick = {
                        showAvatarSheet = false
                        showPresets = false
                        runCatching { newAvatarCaptureUri(context) }.onSuccess { uri ->
                            cameraUri = uri
                            cameraLauncher.launch(uri)
                        }
                    }
                )
                RowDivider()
                ListRow(
                    title = "选择预设头像", icon = AppIcons.Sparkles,
                    onClick = { showPresets = !showPresets }
                )
            }
            AnimatedVisibility(
                visible = showPresets,
                enter = fadeIn(tween(AppMotion.State)) + expandVertically(tween(AppMotion.State)),
                exit = fadeOut(tween(AppMotion.Tab)) + shrinkVertically(tween(AppMotion.Tab))
            ) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.fillMaxWidth().padding(top = 12.dp)
                ) {
                    PRESET_AVATARS.forEach { p ->
                        Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(4.dp)) {
                            Box(Modifier.clickable {
                                vm.pickPreset(p.key)
                                showAvatarSheet = false
                                showPresets = false
                            }) {
                                UserAvatar(p.key, null, 52.dp)
                            }
                            Text(p.label, style = MaterialTheme.typography.labelSmall)
                        }
                    }
                }
            }
            if (state.customAvatar != null || state.selectedPreset != null) {
                Spacer(Modifier.height(12.dp))
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    TextAction(text = "移除头像", danger = true, onClick = {
                        vm.clearAvatar()
                        showAvatarSheet = false
                        showPresets = false
                    })
                }
            }
            Spacer(Modifier.height(8.dp))
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                TextAction(text = "取消", onClick = { showAvatarSheet = false; showPresets = false })
            }
        }
    }

    state.cropSource?.let { source ->
        AvatarCropDialog(source = source, onCancel = vm::cancelAvatarCrop, onConfirm = vm::applyCroppedAvatar)
    }

    if (showDatePicker) {
        val initialMillis = remember(state.birthday) {
            runCatching { LocalDate.parse(state.birthday).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli() }.getOrNull()
        }
        val pickerState = rememberDatePickerState(
            initialSelectedDateMillis = initialMillis,
            yearRange = 1900..LocalDate.now().year
        )
        DatePickerDialog(
            onDismissRequest = { showDatePicker = false },
            confirmButton = {
                TextAction(text = "确定", onClick = {
                    pickerState.selectedDateMillis?.let { millis ->
                        vm.setBirthday(Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate().toString())
                    }
                    showDatePicker = false
                })
            },
            dismissButton = { TextAction(text = "取消", onClick = { showDatePicker = false }) }
        ) {
            DatePicker(state = pickerState)
        }
    }
}

/** 相机原图落应用缓存,经 FileProvider 交给系统相机写入 */
private fun newAvatarCaptureUri(context: Context): Uri {
    val dir = File(context.cacheDir, "avatar").apply { mkdirs() }
    val file = File.createTempFile("capture_", ".jpg", dir)
    return FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
}