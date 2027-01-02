package com.yanzhong.app.ui.plan

import android.app.Application
import android.content.Context
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.yanzhong.app.YanZhongApp
import com.yanzhong.app.data.remote.AdjustmentDto
import com.yanzhong.app.data.remote.AdjustReq
import com.yanzhong.app.data.remote.AiQuotaDto
import com.yanzhong.app.data.remote.AiUsageFeatureDto
import com.yanzhong.app.data.remote.ApiClient
import com.yanzhong.app.data.remote.BriefSubjectPatch
import com.yanzhong.app.data.remote.ClarifyOptionDto
import com.yanzhong.app.data.remote.GeneratePlanReq
import com.yanzhong.app.data.remote.InterviewCompressReq
import com.yanzhong.app.data.remote.InterviewContextDto
import com.yanzhong.app.data.remote.InterviewMessageDto
import com.yanzhong.app.data.remote.InterviewReq
import com.yanzhong.app.data.remote.PatchBriefReq
import com.yanzhong.app.data.remote.PlanBriefDto
import com.yanzhong.app.data.remote.PlanBriefResp
import com.yanzhong.app.data.remote.PlanDto
import com.yanzhong.app.data.remote.PlanGenerationJobDto
import com.yanzhong.app.data.remote.PlanJobErrorDto
import com.yanzhong.app.data.remote.PlanJobProgressDto
import com.yanzhong.app.data.remote.PlanOverviewDto
import com.yanzhong.app.data.remote.ProfileDto
import com.yanzhong.app.data.remote.SelectOptionReq
import com.yanzhong.app.data.remote.SyncNotice
import com.yanzhong.app.data.remote.TokenStore
import com.yanzhong.app.data.remote.UsageSummaryDto
import java.time.LocalDate
import java.time.temporal.ChronoUnit
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import retrofit2.HttpException

/** 计划生成成功页是否提示去 AI 设置填自己的 Key:只有确认用站长模型(owner)才提示 */
internal fun shouldShowByokHint(mode: String?): Boolean = mode == "owner"

/** 草稿只在本页面预览；确认成功前不向计划页发送刷新事件。 */
enum class InterviewPhase { LOADING, NEED_PROFILE, CHATTING, DRAFT, SUCCESS }

/** 对话模式:BUILD=制定/重新生成计划;ADJUST=已有生效计划,对话即行程小助手 */
enum class InterviewMode { BUILD, ADJUST }

/** 容量不足时的三个出路:改作息 / 降目标 / 先出尽力版 */
enum class CapacityChoice { ADJUST_SCHEDULE, LOWER_TARGET, BEST_EFFORT }

data class InterviewUiState(
    val phase: InterviewPhase = InterviewPhase.LOADING,
    val messages: List<InterviewMessageDto> = emptyList(),
    val options: List<String> = emptyList(),
    val sending: Boolean = false,
    val generating: Boolean = false,
    val confirming: Boolean = false,
    val done: Boolean = false,
    val brief: PlanBriefDto? = null,
    val error: String? = null,
    val plan: PlanDto? = null,
    val activePlan: PlanDto? = null,
    /** 服务端档案:顶部副标题据此显示目标类型与两个考试日期 */
    val profile: ProfileDto? = null,
    val mode: InterviewMode = InterviewMode.BUILD,
    val adjustment: AdjustmentDto? = null,
    /** 结构性变化的路由(l2/profile_setup/brief_sheet);null 或 l2 不显示路由卡 */
    val route: String? = null,
    /** 路由原因(exam_date/availability/subjects/commitment/mastered/scope):决定卡片文案与按钮 */
    val routeReason: String? = null,
    val activeCompared: Boolean = false,
    /** 异步生成的进度(0–100);null 表示还没开始或已结束 */
    val progress: Int? = null,
    /** 当前生成阶段的说明(骨架/细化/校验/评审/文档) */
    val progressMessage: String? = null,
    /** 生成前口径:GET /plans/brief 的完整响应 */
    val briefResp: PlanBriefResp? = null,
    /** 是否正在读取/保存口径 */
    val briefLoading: Boolean = false,
    /** 口径确认面板是否可见 */
    val showBriefSheet: Boolean = false,
    /** 面板关闭后是否要继续生成(点击主按钮时置 true) */
    val pendingGenerate: Boolean = false,
    /** 容量缺口的结构化数据;非空时展示 CapacityOptionsDialog */
    val capacityIssue: PlanCapacityIssue? = null,
    val showCapacityDialog: Boolean = false,
    /** 生成耗时的展示区间(分钟) */
    val etaMinutes: IntRange? = null,
    val generationStartedAt: Long? = null,
    val elapsedSeconds: Int = 0,
    /** 追问时的可点选答案 */
    val clarifyOptions: List<ClarifyOptionDto> = emptyList(),
    /** 容量选择「调整作息」时请求页面跳转到档案页 */
    val openSetupRequested: Boolean = false,
    /** 锁定任务冲突的服务端说明;非空时弹窗提示先解锁 */
    val lockedConflict: String? = null,
    /** 正在切换多方案 */
    val selectingOption: Boolean = false,
    /** 草稿预算 overview:读取失败不阻塞草稿预览 */
    val draftOverview: PlanOverviewDto? = null,
    /** 最近一轮 AI 对话的 token 消耗;null 表示旧服务端或还没有结果 */
    val turnUsage: UsageSummaryDto? = null,
    /** 已折叠早期对话的摘要记忆;null=旧服务端/还没拿到过,空串=新客户端首轮(服务端据此启用折叠) */
    val memory: String? = null,
    /** 本地 messages 里已经折进摘要的前缀条数:发送时 drop 掉,避免同一批对话重复进模型 */
    val foldedCount: Int = 0,
    /** 上一轮服务端返回的 PlanBrief JSON 草案:下一轮原样带回,结构化事实不随折叠丢失 */
    val briefDraft: String? = null,
    /** 上下文占用估算(记忆面板);不持久化——恢复会话后等下一轮响应重新计算 */
    val contextStats: InterviewContextDto? = null,
    /** 「面谈记忆」面板是否展开 */
    val showMemorySheet: Boolean = false,
    /** 手动压缩进行中:面板按钮转圈并禁用 */
    val compressing: Boolean = false,
    /** 自动折叠的提示条数(>0 才提示「已把较早的 N 条对话收进记忆」);非持久,不写入消息历史 */
    val memoryNotice: Int? = null,
    /** 手动压缩失败的提示:只显示在记忆面板里(压缩按钮就是重试),不占用对话轮次的 [error] */
    val memoryError: String? = null,
    /** 今日累计 AI 用量(进入会话与每轮后刷新) */
    val todayUsage: UsageSummaryDto? = null,
    /** 本月累计与按功能分项:用量弹层用 */
    val monthUsage: UsageSummaryDto? = null,
    val usageByFeature: List<AiUsageFeatureDto> = emptyList(),
    /** AI 入口被额度拦下(402):弹「去填 API Key」对话框,而不是只显示一句错误 */
    val quotaExhausted: Boolean = false,
    /** 今日剩余额度;旧服务端不返回时为 null,用量弹层整行隐藏 */
    val todayQuota: AiQuotaDto? = null,
    /** 用量详情弹层是否可见 */
    val showUsageSheet: Boolean = false,
    /** 最近一次生成(异步或同步回退)的 token 消耗:草稿预览展示 */
    val jobUsage: UsageSummaryDto? = null,
    /** 计划生成成功页:给用站长模型的用户提示去填自己的 Key(读取模式失败时不提示) */
    val showByokHint: Boolean = false
) {
    // compressing 也算忙:压缩在飞的时候再发一轮消息,服务端按旧游标折叠,
    // 本地会把同一批对话重复折进摘要(fold cursor 错位),所以必须互斥。
    val busy: Boolean
        get() = sending || generating || confirming || briefLoading || selectingOption || compressing
    val canGenerate: Boolean get() = phase == InterviewPhase.CHATTING && done && !busy
    val canConfirm: Boolean get() = phase == InterviewPhase.DRAFT && plan?.status == "draft" && !busy
}

/**
 * 面谈会话的本地存档：退出页面（ViewModel 随之销毁）或进程被杀后还能接着聊，
 * 不用把同一批问题重答一遍。接口本身是无状态的——整段历史由客户端全量携带，
 * 所以本地留一份即可原样续上。
 */
@Serializable
private data class InterviewSessionSnapshot(
    /** 归属账号：换号登录后不认领别人的存档 */
    val accountGuid: String? = null,
    val messages: List<InterviewMessageDto> = emptyList(),
    val options: List<String> = emptyList(),
    val done: Boolean = false,
    val brief: PlanBriefDto? = null,
    /** 已折叠摘要、折叠游标与上一轮草案:不恢复的话续上的会话会忘掉记忆、把已折叠的对话再送一遍 */
    val memory: String? = null,
    val foldedCount: Int = 0,
    val briefDraft: String? = null,
    val mode: InterviewMode = InterviewMode.BUILD,
    /** 已生成但还没确认的草稿：退出后重进直接回到草稿预览，不用再点一次「生成」 */
    val plan: PlanDto? = null,
    /** 正在跑的异步生成任务:退出重进后接着看进度,而不是重新生成一份 */
    val jobId: String? = null,
    /** 生成开始时刻与 ETA 区间:恢复进度后继续显示真实耗时 */
    val generationStartedAt: Long? = null,
    val etaFrom: Int = 0,
    val etaTo: Int = 0
)

private class InterviewSessionStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("plan_interview", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    /** 存档损坏/结构升级导致解析失败时当作没有存档，绝不能因此让面谈页崩掉 */
    fun load(): InterviewSessionSnapshot? {
        val raw = prefs.getString(KEY_SESSION, null) ?: return null
        return runCatching { json.decodeFromString(InterviewSessionSnapshot.serializer(), raw) }.getOrNull()
    }

    fun save(snapshot: InterviewSessionSnapshot) {
        val raw = runCatching { json.encodeToString(InterviewSessionSnapshot.serializer(), snapshot) }.getOrNull() ?: return
        prefs.edit().putString(KEY_SESSION, raw).apply()
    }

    fun clear() { prefs.edit().remove(KEY_SESSION).apply() }

    /** 上次用户确认过的口径哈希:与 GET /plans/brief 返回值不同才重新弹确认面板 */
    fun confirmedBriefHash(): String? = prefs.getString(KEY_BRIEF_HASH, null)

    fun saveConfirmedBriefHash(hash: String) {
        prefs.edit().putString(KEY_BRIEF_HASH, hash).apply()
    }

    private companion object {
        const val KEY_SESSION = "session"
        const val KEY_BRIEF_HASH = "confirmed_brief_hash"
    }
}

class PlanInterviewViewModel(app: Application) : AndroidViewModel(app) {
    private val _ui = MutableStateFlow(InterviewUiState())
    val state: StateFlow<InterviewUiState> = _ui
    private var started = false
    private val session = InterviewSessionStore(app)
    private var accountGuid: String? = null
    /** 正在跟踪的异步生成任务:用于去重 WS 推送与轮询两条完成路径 */
    private var activeJobId: String? = null
    private var noticeJob: Job? = null
    private var elapsedJob: Job? = null
    private var prefillSent = false

    /** 恢复会话会整份替换 UI 状态;用量与额度是跨阶段的辅助信息,替换时保留已刷到的数据 */
    private fun setSessionUi(fresh: InterviewUiState) {
        _ui.value = fresh.copy(
            todayUsage = _ui.value.todayUsage,
            monthUsage = _ui.value.monthUsage,
            usageByFeature = _ui.value.usageByFeature,
            todayQuota = _ui.value.todayQuota,
            // 上下文估算不落盘:同一进程内重建 UI 时沿用已刷到的占用,等下一轮响应再刷新
            contextStats = _ui.value.contextStats,
            // 档案在会话开始时已读好;恢复会话时不必再拉一次,副标题继续显示目标与双日期
            profile = fresh.profile ?: _ui.value.profile
        )
    }

    /**
     * 把存档里的记忆游标/草案带进恢复出的状态。
     * 每个 saved != null 的分支都要套一层:漏一处,那次恢复的会话就会忘记摘要、把已折叠的对话再发一遍。
     */
    private fun InterviewUiState.withMemory(saved: InterviewSessionSnapshot?): InterviewUiState =
        if (saved == null) this else copy(
            memory = saved.memory,
            foldedCount = saved.foldedCount,
            briefDraft = saved.briefDraft
        )

    fun beginSession(
        profileJustSaved: Boolean = false,
        forcedMode: InterviewMode? = null,
        /** 从体检卡/教练卡带过来的调整描述:进入调整模式后自动发送一次 */
        prefill: String = ""
    ) {
        if (started && !profileJustSaved) return
        started = true
        prefillSent = false
        activeJobId = null
        noticeJob?.cancel()
        noticeJob = null
        stopElapsedTicker()
        _ui.value = InterviewUiState()
        viewModelScope.launch {
            accountGuid = runCatching { TokenStore.currentAccountGuid() }.getOrNull()
            refreshUsage()
            // 只有「问卷刚改过」才算从头来:入口要求重新生成不再清档,否则聊到一半退出重进会白白丢掉已聊的内容
            val regenerate = profileJustSaved
            if (regenerate) session.clear()
            val profile = runCatching { ApiClient.api().getProfile() }.getOrNull()?.profile
            // 副标题要显示目标类型与两个考期;档案不完整时也先记下,进 NEED_PROFILE 后照样能读到
            _ui.update { it.copy(profile = profile) }
            if (profile?.isComplete != true) {
                _ui.update { it.copy(phase = InterviewPhase.NEED_PROFILE) }
                return@launch
            }
            // 归属校验放宽:只有两边都拿得到账号且对不上时才拒绝,避免读不到 guid 就静默把上一场对话丢掉
            val resumed = if (regenerate) null else session.load()
                ?.takeIf { it.messages.isNotEmpty()
                    && (it.accountGuid == null || accountGuid == null || it.accountGuid == accountGuid) }
            val activePlan = runCatching { ApiClient.api().getActivePlan().plan }.getOrNull()
            // 模式来源:入口显式指定 > 续上一次的模式 > 有生效计划就走行程小助手,否则从头制定。
            // 入口优先是这次的关键修正——「调整档案并重新生成」进来必须走制定,不能再被猜成行程小助手。
            val mode = forcedMode ?: when {
                regenerate -> InterviewMode.BUILD
                resumed != null -> resumed.mode
                activePlan != null -> InterviewMode.ADJUST
                else -> InterviewMode.BUILD
            }
            _ui.update { it.copy(mode = mode) }
            // 存档模式与本次模式不符时不续:上次是制定对话、这次从「行程小助手」入口进来,续上会驴唇不对马嘴
            val saved = resumed?.takeIf { it.mode == mode }
            // 服务端已有未确认草稿(典型:生成完成时 App 被杀/服务重启,任务进度丢失):
            // 直接进草稿预览,让考生确认或继续纠正,而不是把已生成的计划晾在库里重新面谈一遍。
            val recoveredDraft = if (mode == InterviewMode.BUILD && !regenerate
                && saved?.plan?.status != "draft" && saved?.jobId.isNullOrBlank()) {
                runCatching { ApiClient.api().getLatestDraft().plan }
                    .getOrNull()?.takeIf { it.status == "draft" }
            } else {
                null
            }
            if (recoveredDraft != null) {
                setSessionUi(InterviewUiState(phase = InterviewPhase.DRAFT, mode = mode,
                    messages = saved?.messages ?: emptyList(),
                    options = saved?.options ?: emptyList(),
                    done = saved?.done ?: true, brief = saved?.brief, plan = recoveredDraft)
                    .withMemory(saved))
                runCatching { ApiClient.api().getActivePlan().plan }.onSuccess { active ->
                    _ui.update { it.copy(activePlan = active, activeCompared = true) }
                }
                loadDraftOverview(recoveredDraft.id)
                return@launch
            }
            if (mode == InterviewMode.ADJUST) {
                // 恢复优先级:存档里的草稿 → 直接回到草稿预览;生成任务还在跑 → 续看进度;
                // 否则回到对话。路由卡确认后会在 ADJUST 里发起 8–30 分钟的生成,进度恢复与 BUILD 共用一份逻辑。
                val action = adjustResumeAction(saved?.plan?.status == "draft", saved?.jobId)
                if (action == "draft" && saved?.plan != null) {
                    setSessionUi(InterviewUiState(phase = InterviewPhase.DRAFT, mode = mode,
                        messages = saved.messages, options = saved.options, done = saved.done,
                        brief = saved.brief, plan = saved.plan).withMemory(saved))
                    // 与 generate() 对齐:草稿预览顶部要显示与生效计划的今日对比
                    loadActiveComparison()
                    loadDraftOverview(saved.plan.id)
                    return@launch
                }
                if (action == "job" && saved != null && resumePendingJob(saved, mode)) return@launch
                if (saved != null) {
                    setSessionUi(InterviewUiState(phase = InterviewPhase.CHATTING, mode = mode,
                        messages = saved.messages, activePlan = activePlan).withMemory(saved))
                    // 存档停在「刚发完、AI 还没回」:补发一次
                    if (saved.messages.last().role == "user") adjust(saved.messages.last().content)
                } else {
                    setSessionUi(InterviewUiState(phase = InterviewPhase.CHATTING, mode = mode,
                        activePlan = activePlan,
                        messages = listOf(InterviewMessageDto("assistant",
                            "计划正在跑。临时有事、生病、换课表,直接跟我说一句,我帮你把近期计划调好——确认前不会改动现在的安排。"))))
                }
                // 恢复还没确认的调整单:冷启动、切页回来不断片
                runCatching { ApiClient.api().getLatestAdjustment() }.getOrNull()?.adjustment
                    ?.takeIf { it.status == "draft" }
                    ?.let { latest -> _ui.update { it.copy(adjustment = latest) } }
                maybeSendPrefill(prefill)
                return@launch
            }
            if (saved != null) {
                val draft = saved.plan?.takeIf { it.status == "draft" }
                if (draft != null) {
                    // 上次已经生成过草稿:直接恢复到草稿预览，不用再点一次「生成」
                    setSessionUi(InterviewUiState(phase = InterviewPhase.DRAFT, mode = mode,
                        messages = saved.messages, options = saved.options, done = saved.done,
                        brief = saved.brief, plan = draft).withMemory(saved))
                    // 与 generate() 对齐:草稿预览顶部要显示与生效计划的今日对比
                    runCatching { ApiClient.api().getActivePlan().plan }.onSuccess { active ->
                        _ui.update { it.copy(activePlan = active, activeCompared = true) }
                    }
                    loadDraftOverview(draft.id)
                    return@launch
                }
                // 上次已发起异步生成但还没回来:接着看进度,而不是让考生再点一次「生成」
                if (resumePendingJob(saved, mode)) return@launch
                setSessionUi(InterviewUiState(phase = InterviewPhase.CHATTING, mode = mode,
                    messages = saved.messages, options = saved.options, done = saved.done,
                    brief = saved.brief).withMemory(saved))
                // 存档停在"考生刚发完、AI 还没回"：补问一次，否则续上也没得可点
                if (saved.messages.last().role == "user") advance()
                return@launch
            }
            _ui.update { it.copy(phase = InterviewPhase.CHATTING) }
            advance()
        }
    }

    fun send(text: String) {
        val content = text.trim()
        if (content.isEmpty() || _ui.value.busy || _ui.value.phase != InterviewPhase.CHATTING) return
        _ui.update {
            it.copy(messages = it.messages + InterviewMessageDto("user", content),
                options = emptyList(), clarifyOptions = emptyList(), done = false, error = null)
        }
        // 先落盘再发请求：请求途中被杀，考生刚打的内容也不会白费
        persist()
        viewModelScope.launch {
            if (_ui.value.mode == InterviewMode.ADJUST) adjust(content) else advance()
        }
    }

    /**
     * 生成草稿前先确认口径:GET /plans/brief,与本机记录的上次确认哈希比对。
     * 哈希不同(或首次生成)就弹 PlanBriefSheet,用户确认后再带着 hash 发起生成,
     * 服务端据此证明「生成用的口径就是用户刚看过的这一份」。
     */
    fun requestGeneration() {
        if (!_ui.value.canGenerate) return
        noticeJob?.cancel()
        viewModelScope.launch {
            _ui.update { it.copy(briefLoading = true, error = null) }
            val resp = runCatching { ApiClient.api().getPlanBrief() }.getOrNull()
            _ui.update { it.copy(briefLoading = false) }
            if (resp == null || resp.briefHash.isBlank()) {
                // 旧服务端没有 /plans/brief:退回直接生成,不让新流程卡住老环境
                startGeneration(null, false)
                return@launch
            }
            if (session.confirmedBriefHash() != resp.briefHash) {
                _ui.update {
                    it.copy(briefResp = resp, showBriefSheet = true,
                        pendingGenerate = true, error = null)
                }
            } else {
                startGeneration(resp.briefHash, false)
            }
        }
    }

    /** 口径确认面板:保存改过的字段(没有改动就不发请求),再用最新哈希生成 */
    fun confirmBrief(patches: List<BriefSubjectPatch>) {
        if (_ui.value.busy) return
        viewModelScope.launch {
            _ui.update { it.copy(briefLoading = true, error = null) }
            val current = _ui.value.briefResp
            val saved = if (patches.isEmpty()) current else runCatching {
                ApiClient.api().patchPlanBrief(PatchBriefReq(examSubjects = patches))
            }.getOrElse { e ->
                _ui.update {
                    it.copy(briefLoading = false,
                        error = "口径保存失败：${e.userMessage()}")
                }
                return@launch
            }
            val hash = saved?.briefHash?.takeIf { it.isNotBlank() }
                ?: current?.briefHash?.takeIf { it.isNotBlank() }
            if (hash != null) session.saveConfirmedBriefHash(hash)
            _ui.update {
                it.copy(briefResp = saved ?: it.briefResp, briefLoading = false,
                    showBriefSheet = false, pendingGenerate = false)
            }
            startGeneration(hash, false)
        }
    }

    fun dismissBriefSheet() {
        if (_ui.value.briefLoading) return
        _ui.update { it.copy(showBriefSheet = false, pendingGenerate = false) }
    }

    /** 容量缺口三选一:调整作息 / 降低目标 / 生成尽力版 */
    fun chooseCapacity(choice: CapacityChoice) {
        val hash = _ui.value.briefResp?.briefHash
        when (choice) {
            CapacityChoice.ADJUST_SCHEDULE -> _ui.update {
                it.copy(showCapacityDialog = false, capacityIssue = null, openSetupRequested = true)
            }
            CapacityChoice.LOWER_TARGET -> _ui.update {
                it.copy(showCapacityDialog = false, showBriefSheet = true, pendingGenerate = true)
            }
            CapacityChoice.BEST_EFFORT -> {
                if (hash.isNullOrBlank()) {
                    // 没有口径哈希就不能走尽力版:先让用户确认口径,服务端也只接受「hash + allowShortfall」组合
                    _ui.update {
                        it.copy(showCapacityDialog = false, showBriefSheet = true, pendingGenerate = true)
                    }
                    return
                }
                viewModelScope.launch { startGeneration(hash, true) }
            }
        }
    }

    fun dismissCapacityDialog() {
        _ui.update { it.copy(showCapacityDialog = false, capacityIssue = null) }
    }

    fun consumeOpenSetup() {
        _ui.update { it.copy(openSetupRequested = false) }
    }

    fun dismissLockedConflict() {
        _ui.update { it.copy(lockedConflict = null) }
    }

    /** 从体检卡/教练卡带进来的话术只自动发一次：续档重进不应重复发 */
    private fun maybeSendPrefill(prefill: String) {
        val text = prefill.trim()
        if (text.isEmpty() || prefillSent) return
        // 存档停在「刚发完、还没回」时已经补发过一次,别让带进来的话术再叠一轮
        if (_ui.value.messages.lastOrNull()?.role == "user") return
        prefillSent = true
        viewModelScope.launch {
            delay(300)
            if (_ui.value.phase == InterviewPhase.CHATTING && !_ui.value.busy) send(text)
        }
    }

    private fun startElapsedTicker() {
        stopElapsedTicker()
        elapsedJob = viewModelScope.launch {
            while (true) {
                val startedAt = _ui.value.generationStartedAt ?: return@launch
                val seconds = ((System.currentTimeMillis() - startedAt) / 1000).toInt()
                _ui.update { it.copy(elapsedSeconds = seconds.coerceAtLeast(0)) }
                delay(1000)
            }
        }
    }

    private fun stopElapsedTicker() {
        elapsedJob?.cancel()
        elapsedJob = null
    }

    /** 生成没有真正开始(口径冲突/容量不足):清掉进度与计时,回到可再次发起的状态 */
    private fun resetGenerationProgress() {
        stopElapsedTicker()
        _ui.update {
            it.copy(generating = false, progress = null, progressMessage = null,
                etaMinutes = null, generationStartedAt = null, elapsedSeconds = 0)
        }
    }

    /**
     * 发起异步生成:立即返回 jobId,WS 推进度、轮询兜底;旧服务端没有异步路由时回退同步接口。
     * [briefHash] 为空表示老环境/老档案,服务端不做口径校验。
     */
    private suspend fun startGeneration(briefHash: String?, allowShortfall: Boolean) {
        _ui.update {
            it.copy(generating = true, error = null, activePlan = null, activeCompared = false,
                draftOverview = null, jobUsage = null, progress = 0, progressMessage = "正在创建生成任务…",
                showCapacityDialog = false, capacityIssue = null, elapsedSeconds = 0)
        }
        val body = GeneratePlanReq(
            briefHash = briefHash,
            allowShortfall = allowShortfall.takeIf { it }
        )
        runCatching { ApiClient.api().startPlanGeneration(body) }.fold({ resp ->
            val jobId = resp.jobId.ifBlank { resp.job.id }
            if (jobId.isBlank()) {
                failGeneration("草稿生成失败：服务端没有返回生成任务")
                return@fold
            }
            activeJobId = jobId
            _ui.update {
                it.copy(
                    etaMinutes = horizonDaysFrom(it.briefResp?.profile?.examDate)?.let(::etaRange),
                    generationStartedAt = System.currentTimeMillis()
                )
            }
            startElapsedTicker()
            // 先落盘 jobId:请求途中退出页面,回来还能接着看进度
            persist()
            watchGeneration(jobId)
            applyJob(jobId, resp.job)
            pollGeneration(jobId)
        }, { e ->
            val error = e.planServerError()
            when {
                error?.isQuotaExhausted() == true -> {
                    resetGenerationProgress()
                    _ui.update { it.copy(quotaExhausted = true) }
                }
                e is HttpException && (e.code() == 404 || e.code() == 405) ->
                    legacyGenerate(briefHash, allowShortfall)
                error?.code == "PLAN_BRIEF_CHANGED" -> {
                    // 口径在确认之后又被改过:重新拉一份让用户再看一眼,而不是把 409 直接甩出去
                    resetGenerationProgress()
                    reloadBriefForConfirm()
                }
                error?.code == "PLAN_CAPACITY_INSUFFICIENT" -> {
                    resetGenerationProgress()
                    _ui.update {
                        it.copy(
                            capacityIssue = error.capacityIssue()
                                ?: PlanCapacityIssue(availableMinutes = 0, requiredMinutes = 0),
                            showCapacityDialog = true
                        )
                    }
                }
                else -> failGeneration("草稿生成失败：${e.userMessage()}。可继续纠正后重试")
            }
        })
    }

    /** 旧服务端(无 /plans/generate/jobs):保持升级前的同步生成行为 */
    private suspend fun legacyGenerate(briefHash: String?, allowShortfall: Boolean) {
        val body = GeneratePlanReq(
            briefHash = briefHash,
            allowShortfall = allowShortfall.takeIf { it }
        )
        val resp = runCatching { ApiClient.aiApi().generatePlan(body) }.getOrElse { e ->
            failGeneration("草稿生成失败：${e.userMessage()}。可继续纠正后重试")
            return
        }
        val draft = resp.plan?.takeIf { p -> p.status == "draft" }
        if (draft == null) {
            failGeneration("草稿生成失败：服务端没有返回草稿。可继续纠正后重试")
            return
        }
        stopElapsedTicker()
        _ui.update { it.copy(phase = InterviewPhase.DRAFT, plan = draft, generating = false,
            progress = null, progressMessage = null, etaMinutes = null,
            generationStartedAt = null, elapsedSeconds = 0, error = null, jobUsage = resp.usage) }
        // 草稿仍留在服务端；本地只记「面谈已完成」，退出后再进来还能一键重新拉草稿
        persist()
        loadActiveComparison()
        loadDraftOverview(draft.id)
    }

    /** 重新拉口径并打开确认面板(409 PLAN_BRIEF_CHANGED 后) */
    private suspend fun reloadBriefForConfirm() {
        runCatching { ApiClient.api().getPlanBrief() }.getOrNull()?.let { resp ->
            _ui.update {
                it.copy(briefResp = resp, showBriefSheet = true, pendingGenerate = true, error = null)
            }
        }
    }

    /** 异步任务的进度同时来自 WS 推送与轮询,这里统一落到 UI */
    private suspend fun applyJob(jobId: String, job: PlanGenerationJobDto) {
        if (activeJobId != jobId) return
        _ui.update {
            it.copy(progress = job.progress.percent,
                progressMessage = job.progress.message.takeIf { msg -> msg.isNotBlank() },
                jobUsage = job.usage ?: it.jobUsage)
        }
        when (job.status) {
            "done" -> if (claimGeneration(jobId)) loadDraft(job.planId)
            "failed" -> if (claimGeneration(jobId)) {
                val detail = job.error?.message?.takeIf { it.isNotBlank() }
                failGeneration(detail?.let { "草稿生成失败：$it。可继续纠正后重试" } ?: "草稿生成失败，请重试")
            }
        }
    }

    /** 同一次生成只允许一条完成路径(WS 与轮询可能同时到达) */
    private fun claimGeneration(jobId: String): Boolean {
        if (activeJobId != jobId) return false
        activeJobId = null
        noticeJob?.cancel()
        noticeJob = null
        return true
    }

    private suspend fun loadDraft(planId: Long?) {
        val draft = runCatching {
            val id = planId ?: error("生成任务没有返回计划 id")
            ApiClient.api().getPlanById(id).plan?.takeIf { p -> p.status == "draft" }
                ?: error("服务端没有返回草稿")
        }.getOrElse { e ->
            failGeneration("草稿生成失败：${e.userMessage()}。可继续纠正后重试")
            return
        }
        applyDraft(draft)
    }

    private suspend fun applyDraft(draft: PlanDto) {
        stopElapsedTicker()
        _ui.update {
            it.copy(phase = InterviewPhase.DRAFT, plan = draft, generating = false,
                progress = null, progressMessage = null, etaMinutes = null,
                generationStartedAt = null, elapsedSeconds = 0, error = null)
        }
        persist()
        loadActiveComparison()
        loadDraftOverview(draft.id)
    }

    /**
     * 生成任务丢失(服务端重启/超过 30 分钟 TTL)时,草稿通常已经落库;
     * 回捞最近一份未确认草稿,别让考生白等一次生成。
     */
    private suspend fun recoverDraftAfterJobLoss(): Boolean {
        val draft = runCatching { ApiClient.api().getLatestDraft().plan }
            .getOrNull()?.takeIf { it.status == "draft" } ?: return false
        applyDraft(draft)
        return true
    }

    private suspend fun loadActiveComparison() {
        // 对比只是辅助信息；读取失败不阻塞草稿预览或确认。
        runCatching { ApiClient.api().getActivePlan().plan }.onSuccess { active ->
            _ui.update { it.copy(activePlan = active, activeCompared = true) }
        }
    }

    /** 预算 overview 与草稿预览并行读取;失败只是少了预算表,不影响确认 */
    private fun loadDraftOverview(planId: Long) {
        viewModelScope.launch {
            val overview = runCatching { ApiClient.api().getPlanOverview(planId) }.getOrNull()
                ?: return@launch
            if (_ui.value.plan?.id == planId) _ui.update { it.copy(draftOverview = overview) }
        }
    }

    private fun failGeneration(message: String) {
        activeJobId = null
        noticeJob?.cancel()
        noticeJob = null
        stopElapsedTicker()
        _ui.update {
            it.copy(generating = false, progress = null, progressMessage = null,
                etaMinutes = null, generationStartedAt = null, elapsedSeconds = 0, error = message)
        }
        persist()
    }

    /**
     * 恢复存档里仍在跑的异步生成任务:接着看原任务进度,而不是重新生成一份。
     * BUILD 与 ADJUST 共用;没有任务(jobId 为空)时返回 false,由调用方继续各自的恢复分支。
     */
    private suspend fun resumePendingJob(saved: InterviewSessionSnapshot, mode: InterviewMode): Boolean {
        val pendingJob = saved.jobId?.takeIf { it.isNotBlank() } ?: return false
        // 存档里的 ETA 合理就沿用;旧存档没有就按考期重算,进度条的预计耗时不留白
        val restoredEta = if (saved.etaFrom in 8..30 && saved.etaTo in saved.etaFrom..30) {
            saved.etaFrom..saved.etaTo
        } else {
            runCatching { ApiClient.api().getPlanBrief() }.getOrNull()
                ?.let { horizonDaysFrom(it.profile.examDate)?.let(::etaRange) }
        }
        setSessionUi(InterviewUiState(phase = InterviewPhase.CHATTING, mode = mode,
            messages = saved.messages, options = saved.options, done = saved.done,
            brief = saved.brief, generating = true, progress = 0,
            progressMessage = "正在恢复生成进度…", etaMinutes = restoredEta,
            generationStartedAt = saved.generationStartedAt ?: System.currentTimeMillis())
            .withMemory(saved))
        startElapsedTicker()
        activeJobId = pendingJob
        watchGeneration(pendingJob)
        pollGeneration(pendingJob)
        return true
    }

    /** WS 推送优先:进度变化即时可见;连不上时下面的轮询仍然兜底 */
    private fun watchGeneration(jobId: String) {
        val container = getApplication<Application>() as? YanZhongApp ?: return
        noticeJob = viewModelScope.launch {
            container.statusSync.notices.collect { notice ->
                if (notice !is SyncNotice.PlanGeneration || notice.jobId != jobId) return@collect
                applyJob(jobId, PlanGenerationJobDto(
                    id = notice.jobId,
                    status = notice.status,
                    progress = PlanJobProgressDto(percent = notice.percent, message = notice.message),
                    planId = notice.planId,
                    error = notice.errorMessage?.let { PlanJobErrorDto(message = it) }
                ))
            }
        }
    }

    private suspend fun pollGeneration(jobId: String) {
        var misses = 0
        while (activeJobId == jobId) {
            delay(if (misses == 0) 1500L else 3000L)
            val result = runCatching { ApiClient.api().getPlanGenerationJob(jobId).job }
            val job = result.getOrNull()
            if (job == null) {
                val notFound = (result.exceptionOrNull() as? HttpException)?.code() == 404
                if (notFound || ++misses >= 8) {
                    if (claimGeneration(jobId) && !recoverDraftAfterJobLoss()) {
                        failGeneration("生成任务已过期，请重新生成")
                    }
                    return
                }
                continue
            }
            misses = 0
            applyJob(jobId, job)
        }
    }

    fun confirm() {
        val draft = _ui.value.plan?.takeIf { _ui.value.canConfirm } ?: return
        viewModelScope.launch {
            _ui.update { it.copy(confirming = true, error = null, showByokHint = false) }
            runCatching { ApiClient.api().confirmPlan(draft.id).plan?.takeIf { it.status == "active" }
                ?: error("服务端没有返回生效计划") }.fold({ active ->
                _ui.update { it.copy(phase = InterviewPhase.SUCCESS, plan = active, confirming = false) }
                // 计划已生效，面谈存档用完即弃：下次进来该从新计划出发，而不是看到一份过期对话
                persist()
                // 用站长模型生成首份计划的用户,提示以后调整走自己的 Key(已有 BYOK / 读取失败不打扰)
                viewModelScope.launch {
                    val config = runCatching {
                        ApiClient.api().getAiConfig(deviceUtcOffsetMinutes(), null)
                    }.getOrNull()
                    _ui.update { it.copy(showByokHint = shouldShowByokHint(config?.mode)) }
                }
            }, { e ->
                _ui.update { it.copy(confirming = false, error = "确认失败(${e.userMessage()})，草稿仍可查看，请重试") }
            })
        }
    }

    fun backToChat() {
        if (_ui.value.phase != InterviewPhase.DRAFT || _ui.value.busy) return
        // 能进 DRAFT 说明面谈已经问完，回来纠正时保留「已完成」：
        // 否则既没有可点的选项、也没有「生成计划草稿」按钮，只能干瞪眼。
        _ui.update { it.copy(phase = InterviewPhase.CHATTING, plan = null, activePlan = null,
            activeCompared = false, draftOverview = null, done = true, options = emptyList(), error = null) }
        persist()
    }

    /** 调整模式的一轮:这句话交给 POST /plans/adjust,回来的是追问、闲聊或一张待确认调整单 */
    private suspend fun adjust(message: String) {
        _ui.update { it.copy(sending = true, error = null) }
        // 带上最近几轮对话:上一轮刚问「是今天下午吗」,考生答「对」——
        // 没有历史的话服务端只能回「抱歉没接住上下文」再问一遍
        val history = _ui.value.messages
            .dropLast(1) // 最后一条就是本次要发的 message 本身
            .filter { it.content.isNotBlank() }
            .takeLast(8)
        runCatching { ApiClient.aiApi().adjustPlan(AdjustReq(message = message, history = history)) }.fold({ resp ->
            _ui.update {
                it.copy(messages = it.messages + InterviewMessageDto("assistant", resp.reply.orEmpty()),
                    adjustment = resp.adjustment ?: it.adjustment, sending = false,
                    clarifyOptions = resp.clarifyOptions.orEmpty(), lockedConflict = null,
                    // 结构变化只带回 route:展示去档案/口径的卡片;l2 与旧服务端(null)都不显示
                    route = resp.route, routeReason = resp.routeReason,
                    turnUsage = resp.usage)
            }
            persist()
            refreshUsage()
        }, { e ->
            val serverError = e.planServerError()
            if (serverError?.isQuotaExhausted() == true) {
                _ui.update { it.copy(sending = false, quotaExhausted = true) }
            } else if (serverError?.code == "LOCKED_ITEMS_CONFLICT") {
                // 锁定冲突不是「没算好」:列出冲突日,让考生先去解锁再试
                _ui.update {
                    it.copy(sending = false,
                        lockedConflict = serverError.message.ifBlank { "锁定任务和这次调整冲突，需要先解锁" })
                }
            } else {
                _ui.update { it.copy(sending = false, error = "这次没算好(${e.userMessage()})，点重试继续或换个说法") }
            }
            persist()
        })
    }

    /** 确认调整单:服务端就地改写计划项并广播 planChanged,计划页自动更新 */
    fun confirmAdjustment() {
        val adjustment = _ui.value.adjustment?.takeIf { it.status == "draft" } ?: return
        if (_ui.value.busy) return
        viewModelScope.launch {
            _ui.update { it.copy(confirming = true, error = null) }
            runCatching { ApiClient.api().confirmAdjustment(adjustment.id).plan }
                .fold({ plan ->
                    _ui.update {
                        it.copy(confirming = false, adjustment = null,
                            phase = InterviewPhase.SUCCESS, plan = plan)
                    }
                    persist()
                }, { e ->
                    val serverError = e.planServerError()
                    if (serverError?.code == "LOCKED_ITEMS_CONFLICT") {
                        _ui.update {
                            it.copy(confirming = false,
                                lockedConflict = serverError.message.ifBlank { "锁定任务和这次调整冲突，需要先解锁" })
                        }
                    } else {
                        _ui.update { it.copy(confirming = false, error = "确认失败(${e.userMessage()})，请重试或重新描述") }
                    }
                })
        }
    }

    /** 多方案切换:服务端把 adjustment.changes 换成所选方案,确认前仍然零副作用 */
    fun selectOption(optionId: String) {
        val adjustment = _ui.value.adjustment?.takeIf {
            it.status == "draft" && !it.options.isNullOrEmpty() && it.selectedOption != optionId
        } ?: return
        if (_ui.value.busy) return
        viewModelScope.launch {
            _ui.update { it.copy(selectingOption = true, error = null) }
            runCatching {
                ApiClient.api().selectAdjustmentOption(adjustment.id, SelectOptionReq(optionId)).adjustment
            }.fold({ updated ->
                _ui.update { it.copy(selectingOption = false, adjustment = updated ?: it.adjustment) }
                persist()
            }, { e ->
                _ui.update { it.copy(selectingOption = false, error = "方案切换失败：${e.userMessage()}") }
            })
        }
    }

    /** 「重说一次」:只收起卡片;服务端的 draft 会被下一次 adjust 原地覆盖 */
    fun dismissAdjustmentCard() { _ui.update { it.copy(adjustment = null) } }

    /** 路由卡「先不用」:只收起卡片,不改档案,也不触发生成 */
    fun dismissRoute() { _ui.update { it.copy(route = null, routeReason = null) } }

    /**
     * 路由卡 brief_sheet 的「去确认章节掌握」:只打开现有口径面板(PlanBriefSheet),
     * 不自动重新生成——勾选已掌握章节后由考生在面板里自行确认。
     * 读取失败时保留路由卡,考生可再点一次。
     */
    fun openBriefSheetFromRoute() {
        if (_ui.value.busy) return
        viewModelScope.launch {
            _ui.update { it.copy(briefLoading = true, error = null) }
            val resp = runCatching { ApiClient.api().getPlanBrief() }.getOrNull()
            _ui.update {
                if (resp != null) {
                    it.copy(briefLoading = false, briefResp = resp, showBriefSheet = true,
                        route = null, routeReason = null, error = null)
                } else {
                    it.copy(briefLoading = false, error = "章节口径读取失败，请稍后再试")
                }
            }
        }
    }

    fun retry() {
        if (_ui.value.busy) return
        when {
            _ui.value.phase == InterviewPhase.DRAFT -> confirm()
            _ui.value.canGenerate -> requestGeneration()
            _ui.value.phase == InterviewPhase.CHATTING -> viewModelScope.launch {
                if (_ui.value.mode == InterviewMode.ADJUST) {
                    val last = _ui.value.messages.lastOrNull { it.role == "user" }?.content
                    if (last != null) adjust(last) else advance()
                } else {
                    advance()
                }
            }
        }
    }

    fun dismissError() { _ui.update { it.copy(error = null) } }

    fun openUsageSheet() {
        _ui.update { it.copy(showUsageSheet = true) }
        viewModelScope.launch { refreshUsage() }
    }

    fun dismissUsageSheet() { _ui.update { it.copy(showUsageSheet = false) } }

    fun dismissQuotaDialog() { _ui.update { it.copy(quotaExhausted = false) } }

    /** 打开面板即视为看过上一次压缩结果/错误,旧提示不再占位 */
    fun openMemorySheet() { _ui.update { it.copy(showMemorySheet = true) } }

    fun dismissMemorySheet() { _ui.update { it.copy(showMemorySheet = false) } }

    /** 自动折叠提示条只点一次就该消失;它不是消息,不进对话历史 */
    fun dismissMemoryNotice() { _ui.update { it.copy(memoryNotice = null) } }

    /**
     * 手动压缩早期对话:把除最近 4 条外的消息交给服务端折进摘要。
     * 成功才前移游标并更新摘要/占用;失败(含摘要模型抖动)保留原状态,只在面板内提示重试——
     * 绝不写对话轮次的 [InterviewUiState.error](那条的「重试」是重发一轮,对压缩没有意义)。
     * 额度耗尽(402)走现有 quota 弹层,给填 API Key 的出路。
     */
    fun compressMemory() {
        val s = _ui.value
        if (s.compressing || s.busy) return
        viewModelScope.launch {
            _ui.update { it.copy(compressing = true, memoryError = null) }
            val toSend = interviewMessagesToSend(s.messages, s.foldedCount)
            runCatching {
                ApiClient.aiApi().compressInterview(
                    InterviewCompressReq(messages = toSend, memory = s.memory ?: ""))
            }.fold({ resp ->
                _ui.update {
                    it.copy(
                        compressing = false,
                        // 没有可折叠内容时服务端回空串:保留旧摘要,不能被空串覆盖掉
                        memory = resp.memory.ifBlank { it.memory },
                        foldedCount = it.foldedCount + resp.foldedCount,
                        contextStats = resp.context ?: it.contextStats,
                        turnUsage = resp.usage ?: it.turnUsage,
                        // 手动压缩不亮「已把较早对话收进记忆」提示条:面板里已经反映了变化,
                        // 聊天区那条提示只留给 advance() 里的自动折叠
                        memoryError = null,
                    )
                }
                persist()
            }, { e ->
                if (e.planServerError()?.isQuotaExhausted() == true) {
                    _ui.update { it.copy(compressing = false, quotaExhausted = true) }
                } else {
                    _ui.update {
                        it.copy(compressing = false, memoryError = "压缩失败(${e.userMessage()})，稍后再试")
                    }
                }
            })
        }
    }

    /** 今日/本月用量是辅助信息:失败静默,不影响对话 */
    private suspend fun refreshUsage() {
        val usage = runCatching { ApiClient.api().getAiUsage(deviceUtcOffsetMinutes()) }.getOrNull() ?: return
        _ui.update {
            it.copy(todayUsage = usage.today, monthUsage = usage.month, usageByFeature = usage.byFeature,
                todayQuota = usage.quota)
        }
    }

    private suspend fun advance() {
        _ui.update { it.copy(sending = true, error = null) }
        val s = _ui.value
        val snapshot = s.messages
        // 已折进摘要的前缀不再重发;超过 200 条只取最近 200 条(服务端 schema 上限,摘要反复失败时的安全网)。
        // memory 总是发送(首轮空串):服务端以「带不带这个键」区分新旧客户端,新客户端才启用折叠。
        val toSend = interviewMessagesToSend(snapshot, s.foldedCount)
        runCatching {
            ApiClient.aiApi().interview(
                InterviewReq(messages = toSend, memory = s.memory ?: "", briefDraft = s.briefDraft))
        }.fold({ resp ->
            if (resp.needProfile) {
                // 服务端判定档案未就绪(F4):切回补档案阶段,渲染「填写备考档案」按钮。
                // 本轮可能已经折叠过摘要,游标与记忆必须带回,补完档案后不重折。
                _ui.update {
                    it.copy(
                        phase = InterviewPhase.NEED_PROFILE, sending = false,
                        memory = resp.memory ?: it.memory,
                        foldedCount = it.foldedCount + (resp.foldedCount ?: 0),
                        briefDraft = resp.briefDraft ?: it.briefDraft,
                        contextStats = resp.context ?: it.contextStats,
                    )
                }
                persist()
                return
            }
            val folded = resp.foldedCount ?: 0
            _ui.update {
                it.copy(messages = snapshot + InterviewMessageDto("assistant", resp.reply),
                    options = if (resp.done) emptyList() else resp.options,
                    // 中途也保留 brief：顶部副标题要显示「已确认了什么」
                    done = resp.done, brief = resp.brief ?: it.brief, sending = false,
                    // 折叠游标只增不减:服务端说折了几条,本地就往前挪几条
                    memory = resp.memory ?: it.memory,
                    foldedCount = it.foldedCount + folded,
                    briefDraft = resp.briefDraft ?: it.briefDraft,
                    contextStats = resp.context ?: it.contextStats,
                    memoryNotice = folded.takeIf { n -> n > 0 },
                    turnUsage = resp.usage)
            }
            persist()
            refreshUsage()
        }, { e ->
            if (e.planServerError()?.isQuotaExhausted() == true) {
                _ui.update { it.copy(sending = false, quotaExhausted = true) }
            } else {
                _ui.update { it.copy(sending = false, error = "AI 这次没回上话(${e.userMessage()})，点重试继续") }
            }
            // 失败也要落盘：下次进来是接着这轮重试，而不是从头再答一遍
            persist()
        })
    }

    /**
     * 落盘当前会话；计划一旦生效就清空存档——那份对话已经用完了，
     * 下次进来该从新计划出发，而不是把旧面谈再推给考生。
     */
    private fun persist() {
        val s = _ui.value
        if (s.phase == InterviewPhase.SUCCESS) { session.clear(); return }
        if (s.messages.isEmpty()) return
        session.save(InterviewSessionSnapshot(accountGuid = accountGuid, messages = s.messages,
            options = s.options, done = s.done, brief = s.brief, mode = s.mode, plan = s.plan,
            memory = s.memory, foldedCount = s.foldedCount, briefDraft = s.briefDraft,
            jobId = activeJobId, generationStartedAt = s.generationStartedAt,
            etaFrom = s.etaMinutes?.first ?: 0, etaTo = s.etaMinutes?.last ?: 0))
    }

    /** 把异常翻译成人话；不要把服务端原始 body / HTTP 400 直接甩给考生 */
    private fun Throwable.userMessage(): String {
        planServerError()?.friendlyPlanError()?.takeIf { it.isNotBlank() }?.let { return it }
        return when (this) {
            is HttpException -> when (val code = code()) {
                400, 422 -> "这次请求没被接受，多半是输入太长，精简一下再试"
                401, 403 -> "登录已过期，请重新登录"
                503 -> "服务端还没配置好 AI"
                in 500..599 -> "服务端暂时不可用($code)"
                else -> "请求失败($code)"
            }
            else -> message ?: "未知错误"
        }
    }
}

/** 考试日期 → 计划跨度(天);缺失或格式错误返回 null,ETA 就不显示区间 */
internal fun horizonDaysFrom(examDate: String?, today: LocalDate = LocalDate.now()): Int? {
    val exam = examDate?.takeIf { it.isNotBlank() }
        ?.let { runCatching { LocalDate.parse(it) }.getOrNull() } ?: return null
    return ChronoUnit.DAYS.between(today, exam).toInt().takeIf { it > 0 }
}

/**
 * ADJUST 会话的恢复优先级:存档里的草稿 > 还在跑的生成任务 > 普通对话。
 * 空串 jobId 与 null 等价(旧存档没有任务),免得恢复出一段空的生成进度。
 */
internal fun adjustResumeAction(hasDraft: Boolean, jobId: String?): String = when {
    hasDraft -> "draft"
    !jobId.isNullOrBlank() -> "job"
    else -> "chat"
}

/**
 * 结构性变化的路由卡是否该出现:l2(已有重排单,聊天区有调整卡)与旧服务端(null)都不显示。
 */
internal fun shouldShowRouteCard(route: String?): Boolean = route != null && route != "l2"

/**
 * 路由 → 卡片主按钮文案;null 表示不展示按钮(未知路由/旧服务端)。
 * 未知原因回落到「去档案修改」,保证 profile_setup 一定能点到入口。
 */
internal fun routeActionLabel(route: String?, reason: String?): String? = when (route) {
    "profile_setup" -> when (reason) {
        "exam_date" -> "去档案修改日期"
        "availability" -> "去档案更新作息"
        "subjects" -> "去档案更新科目"
        "commitment" -> "去档案更新固定占用"
        else -> "去档案修改"
    }
    "brief_sheet" -> if (reason == "scope") "去口径调整目标" else "去确认章节掌握"
    else -> null
}

/** 路由卡标题:scope/commitment 与章节掌握分开,避免所有 brief_sheet 都写成「先确认章节口径」 */
internal fun routeCardTitle(route: String?, reason: String?): String? = when (route) {
    "brief_sheet" -> if (reason == "scope") "需要先调整计划目标" else "需要先确认章节口径"
    "profile_setup" -> if (reason == "commitment") "需要先更新固定占用" else "需要先去档案修改"
    else -> null
}

/**
 * CHATTING 底部生成进度条的可见条件:生成任务在跑(或进度还在)就必须可见。
 * 不能只看 done——ADJUST 会话的 done 永远为 false(=旧逻辑里进度条被藏起来),
 * 从路由卡确认口径后发起的 8–30 分钟生成会只剩一个被禁用的输入框,看起来像卡死。
 * DRAFT/SUCCESS 各自渲染,不受这一条影响。
 */
internal fun shouldShowChatGenerationStrip(
    phase: InterviewPhase,
    generating: Boolean,
    progress: Int?
): Boolean = phase == InterviewPhase.CHATTING && (generating || progress != null)

/**
 * 路由卡的说明文案:告诉考生为什么这一步不能在这里直接改;
 * 与服务端 reply 互补,短一句,不重复整段对话。
 */
internal fun routeCardText(route: String?, reason: String?): String? = when (route) {
    "profile_setup" -> when (reason) {
        "exam_date" -> "考试日期变了，需要去档案改日期并重新生成计划。"
        "availability" -> "长期作息变化请更新档案里的空闲时段。"
        "subjects" -> "科目变化请先更新档案。"
        "commitment" -> "长期/每周固定占用属于计划层面的大改，更新档案后重新排方案。"
        else -> "这项变化要去档案里修改，再重新生成计划。"
    }
    "brief_sheet" -> if (reason == "scope") {
        "科目目标/里程碑属于计划层面的大改，去口径页修改后重新排方案。"
    } else {
        "去确认已掌握章节，生成时会排成回顾。"
    }
    else -> null
}

/**
 * 面谈发送窗口:丢掉已折进摘要的前缀([foldedCount] 是服务端逐轮返回的折叠条数累加),
 * 剩余仍超过 [max] 时只带最近 [max] 条——服务端 schema 上限 200 条,
 * 正常只发未折叠窗口,超限只发生在摘要连续失败、游标停住的时候。
 */
internal fun interviewMessagesToSend(
    messages: List<InterviewMessageDto>,
    foldedCount: Int,
    max: Int = 200,
): List<InterviewMessageDto> {
    val rest = messages.drop(foldedCount.coerceAtLeast(0))
    return if (rest.size > max) rest.takeLast(max) else rest
}

/** 顶部「记忆 N%」胶囊文案;null=还没有上下文估算(旧服务端/首轮未回),胶囊整颗隐藏 */
internal fun memoryChipLabel(stats: InterviewContextDto?): String? =
    stats?.let { "记忆 ${it.percent}%" }
