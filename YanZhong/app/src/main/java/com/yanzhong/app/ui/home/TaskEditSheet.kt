package com.yanzhong.app.ui.home

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.yanzhong.app.data.db.RepeatRule
import com.yanzhong.app.data.db.SubjectEntity
import com.yanzhong.app.data.db.TaskEntity
import com.yanzhong.app.data.plan.isServerPlanItem
import com.yanzhong.app.ui.plan.cadenceLabel
import com.yanzhong.app.ui.plan.planTaskBadges
import com.yanzhong.app.ui.theme.AppSheet
import com.yanzhong.app.ui.theme.AppTextField
import com.yanzhong.app.ui.theme.PrimaryButton
import com.yanzhong.app.ui.theme.SegmentedChips
import com.yanzhong.app.ui.theme.TextAction
import com.yanzhong.app.ui.theme.ToggleChip
import com.yanzhong.app.util.TimeUtils
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset

/** 新增 / 编辑任务:3 个字段即可创建,其余可后补(PRD 3.3);云端计划任务只读,只能删除或去计划页调整 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaskEditSheet(
    initial: TaskEntity?,
    subjects: List<SubjectEntity>,
    onSave: (TaskEntity) -> Unit,
    onDelete: ((TaskEntity) -> Unit)? = null,
    onDismiss: () -> Unit
) {
    var title by remember { mutableStateOf(initial?.title ?: "") }
    var subjectId by remember { mutableStateOf(initial?.subjectId ?: subjects.firstOrNull()?.id ?: 0L) }
    var priority by remember { mutableIntStateOf(initial?.priority ?: 1) }
    var pomodoroEstimate by remember { mutableIntStateOf(initial?.pomodoroEstimate ?: 1) }
    var repeatRule by remember { mutableIntStateOf(initial?.repeatRule ?: RepeatRule.NONE) }
    var repeatDays by remember { mutableIntStateOf(initial?.repeatDays ?: 0) }
    var note by remember { mutableStateOf(initial?.note ?: "") }
    var dueAt by remember { mutableStateOf(initial?.dueAt) }
    var showDatePicker by remember { mutableStateOf(false) }
    /** 删除二次确认:防止误触丢失任务及其专注记录 */
    var showDeleteConfirm by remember { mutableStateOf(false) }
    /** 云端计划任务在首页不可编辑:只读说明 + 删除(删除走服务端) */
    val planTask = initial?.takeIf { it.isServerPlanItem() }

    val save: () -> Unit = {
        val trimmed = title.trim()
        if (trimmed.isNotEmpty()) {
            onSave(
                (initial ?: TaskEntity(subjectId = subjectId, title = trimmed)).copy(
                    subjectId = subjectId,
                    title = trimmed,
                    priority = priority,
                    pomodoroEstimate = pomodoroEstimate,
                    dueAt = dueAt,
                    repeatRule = repeatRule,
                    repeatDays = repeatDays,
                    note = note
                )
            )
            onDismiss()
        }
    }

    AppSheet(
        title = when {
            planTask != null -> "计划任务"
            initial == null -> "新增任务"
            else -> "编辑任务"
        },
        onDismiss = onDismiss
    ) {
        if (planTask != null) {
            PlanTaskReadOnlyBody(task = planTask, onDelete = onDelete, onDismiss = onDismiss)
        } else {
            AppTextField(
                value = title,
                onValueChange = { title = it },
                label = "标题"
            )
            Spacer(Modifier.height(14.dp))

            FormLabel("科目")
            SegmentedChips(
                options = subjects.map { it.name },
                selectedIndex = subjects.indexOfFirst { it.id == subjectId },
                onSelect = { index -> subjects.getOrNull(index)?.let { subjectId = it.id } }
            )
            Spacer(Modifier.height(14.dp))

            FormLabel("截止日期")
            SegmentedChips(
                options = listOf("无", "今天", "明天", "选择日期"),
                selectedIndex = when (val due = dueAt) {
                    null -> 0
                    else -> when (TimeUtils.daysBetween(TimeUtils.now(), due)) {
                        0L -> 1
                        1L -> 2
                        else -> -1
                    }
                },
                onSelect = { index ->
                    when (index) {
                        0 -> dueAt = null
                        1 -> dueAt = TimeUtils.dayStartOf() + 9 * 3600_000L
                        2 -> dueAt = TimeUtils.dayStartOf() + 24 * 3600_000L + 9 * 3600_000L
                        3 -> showDatePicker = true
                    }
                }
            )
            Spacer(Modifier.height(14.dp))

            FormLabel("优先级")
            SegmentedChips(
                options = listOf("高", "中", "低"),
                selectedIndex = priority,
                onSelect = { priority = it }
            )
            Spacer(Modifier.height(14.dp))

            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("预计番茄数", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                TextAction(
                    text = "−",
                    onClick = { if (pomodoroEstimate > 1) pomodoroEstimate-- },
                    enabled = pomodoroEstimate > 1
                )
                Text(
                    "$pomodoroEstimate",
                    style = MaterialTheme.typography.titleMedium,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.widthIn(min = 36.dp)
                )
                TextAction(
                    text = "+",
                    onClick = { if (pomodoroEstimate < 20) pomodoroEstimate++ },
                    enabled = pomodoroEstimate < 20
                )
            }
            Spacer(Modifier.height(14.dp))

            FormLabel("重复")
            SegmentedChips(
                options = listOf("不重复", "每日", "每周"),
                selectedIndex = repeatRule,
                onSelect = { repeatRule = it }
            )
            if (repeatRule == RepeatRule.WEEKLY) {
                Spacer(Modifier.height(10.dp))
                Row(
                    Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    listOf("一", "二", "三", "四", "五", "六", "日").forEachIndexed { i, day ->
                        val bit = 1 shl i
                        ToggleChip(
                            text = day,
                            selected = (repeatDays and bit) != 0,
                            onClick = {
                                repeatDays = if ((repeatDays and bit) != 0) repeatDays and bit.inv()
                                else repeatDays or bit
                            }
                        )
                    }
                }
            }
            Spacer(Modifier.height(14.dp))

            AppTextField(
                value = note,
                onValueChange = { note = it },
                label = "备注（可选）",
                singleLine = false,
                minLines = 1
            )
            Spacer(Modifier.height(16.dp))

            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (initial != null && onDelete != null) {
                    TextAction(text = "删除", onClick = { showDeleteConfirm = true }, danger = true)
                }
                PrimaryButton(
                    text = "保存",
                    onClick = save,
                    enabled = title.isNotBlank(),
                    modifier = Modifier.weight(1f)
                )
            }
        }
    }

    if (showDatePicker) {
        val datePickerState = rememberDatePickerState(
            initialSelectedDateMillis = dueAt ?: TimeUtils.now()
        )
        DatePickerDialog(
            onDismissRequest = { showDatePicker = false },
            confirmButton = {
                TextButton(onClick = {
                    datePickerState.selectedDateMillis?.let { millis ->
                        val zone = ZoneId.systemDefault()
                        dueAt = Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate()
                            .atTime(9, 0).atZone(zone).toInstant().toEpochMilli()
                    }
                    showDatePicker = false
                }) { Text("确定") }
            },
            dismissButton = { TextButton(onClick = { showDatePicker = false }) { Text("取消") } }
        ) {
            DatePicker(state = datePickerState)
        }
    }

    if (showDeleteConfirm && initial != null && onDelete != null) {
        AlertDialog(
            onDismissRequest = { showDeleteConfirm = false },
            title = { Text("删除这个任务？") },
            text = {
                Text("「${initial.title}」及其专注记录将被永久删除，删除后无法恢复。")
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        showDeleteConfirm = false
                        onDelete(initial)
                        onDismiss()
                    }
                ) { Text("删除", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteConfirm = false }) { Text("取消") }
            }
        )
    }
}

/**
 * 云端计划任务的首页只读视图:不提供任何本地编辑,只说明归属(章节/类型/节奏)并给删除入口。
 * 复习节奏任务(cadence)删除后再过一道确认,与计划页同一套文案口径。
 */
@Composable
private fun PlanTaskReadOnlyBody(
    task: TaskEntity,
    onDelete: ((TaskEntity) -> Unit)?,
    onDismiss: () -> Unit
) {
    /** 0=无弹窗;1=首次确认;2=复习节奏任务二次确认 */
    var deleteStep by remember { mutableIntStateOf(0) }
    /** 删除已提交:防止确认按钮被极快双击时发出两次 DELETE */
    var deleting by remember { mutableStateOf(false) }

    Text("这是云端计划任务", style = MaterialTheme.typography.titleSmall)
    Spacer(Modifier.height(4.dp))
    Text(
        "「${task.title}」由计划生成，首页只能删除或去计划页调整。",
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant
    )
    task.planChapter?.let {
        Spacer(Modifier.height(8.dp))
        Text(it, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.tertiary)
    }
    planTaskBadges(task.planChapterKind, task.planMastered, task.planCadence).forEach { badge ->
        Spacer(Modifier.height(6.dp))
        Text(
            badge.text,
            style = MaterialTheme.typography.labelSmall,
            color = if (badge.emphasized) MaterialTheme.colorScheme.primary
            else MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
    Spacer(Modifier.height(16.dp))
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        if (onDelete != null) {
            TextAction(text = "删除", onClick = { deleteStep = 1 }, danger = true, enabled = !deleting)
        }
        PrimaryButton(text = "知道了", onClick = onDismiss, modifier = Modifier.weight(1f))
    }

    if (deleteStep == 1) {
        AlertDialog(
            onDismissRequest = { deleteStep = 0 },
            title = { Text(if (task.planCadence != null) "删除复习节奏任务？" else "删除这项计划任务？") },
            text = {
                Text(
                    if (task.planCadence != null) {
                        // 节奏代码可能是脏值(cadenceLabel 返回 null),回落「复习节奏」而不是渲染 "这是null任务"
                        "这是${cadenceLabel(task.planCadence) ?: "复习节奏"}任务，由复习节奏自动生成；" +
                            "删除后不会自动补回，确认后不可恢复。"
                    } else {
                        "「${task.title}」会从云端计划中删除，所有设备同步移除。"
                    }
                )
            },
            confirmButton = {
                TextButton(
                    enabled = !deleting,
                    onClick = {
                        if (task.planCadence != null) {
                            deleteStep = 2
                        } else if (!deleting) {
                            deleting = true
                            deleteStep = 0
                            onDelete?.invoke(task)
                            onDismiss()
                        }
                    }
                ) { Text(if (task.planCadence != null) "仍要删除" else "删除", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { deleteStep = 0 }) { Text("取消") } }
        )
    }
    if (deleteStep == 2) {
        AlertDialog(
            onDismissRequest = { deleteStep = 0 },
            title = { Text("再次确认删除？") },
            text = { Text("复习节奏任务删除后不会自动补回，确认删除？") },
            confirmButton = {
                TextButton(
                    enabled = !deleting,
                    onClick = {
                        if (!deleting) {
                            deleting = true
                            deleteStep = 0
                            onDelete?.invoke(task)
                            onDismiss()
                        }
                    }
                ) { Text("确定删除", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { deleteStep = 0 }) { Text("取消") } }
        )
    }
}

/** 弹层内小节标签:表单区块不再用 16sp 标题,避免多级标题压垮表单 */
@Composable
private fun FormLabel(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(bottom = 6.dp)
    )
}