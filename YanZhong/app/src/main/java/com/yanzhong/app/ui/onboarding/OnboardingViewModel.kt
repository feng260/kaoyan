package com.yanzhong.app.ui.onboarding

import android.app.Application
import android.content.Context
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.yanzhong.app.YanZhongApp
import com.yanzhong.app.data.remote.*
import com.yanzhong.app.data.util.compressImageToBase64
import com.yanzhong.app.ui.plan.isQuotaExhausted
import com.yanzhong.app.ui.plan.planServerError
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.format.DateTimeParseException

/**
 * 首次问卷的状态机。
 *
 * 五态是刻意分开的,因为它们对应五种完全不同的用户处境:
 * - LOADING    刚登录,还不知道要不要填;此时只显示过场,不要闪一下表单
 * - EDITING    确实缺档案(或刚填一半),用户在答问卷
 * - SUBMITTING 正在提交;此时按钮要锁住,但**不能**清空已填内容
 * - SUCCESS    档案齐了,放行主界面
 * - FALLBACK   服务器连不上/计划没排出来;绝不挡住用户学习,给重试入口即可
 *
 * 一条硬约束:任何失败路径都不许动本地的 468 天计划。本地计划是兜底,
 * 服务端计划是加成——顺序反了,用户在高铁上就会看到一个空白的计划页。
 */
enum class OnboardingPhase { LOADING, EDITING, SUBMITTING, SUCCESS, FALLBACK }

data class OnboardingUiState(
    val phase: OnboardingPhase = OnboardingPhase.LOADING,
    /** 0 = 目标与考期,1 = 正式科目,2 = 节奏与短板,3 = 真实空闲(含课表上传) */
    val step: Int = 0,
    val targetType: String = TARGET_TYPES.first(),
    val examDate: String = "",
    /** 法考的客观题日(可选);其他目标不用这个字段,保存时也不会发出去 */
    val checkpointExamDate: String = "",
    val studyWindows: Set<String> = setOf("上午", "下午", "晚上"),
    val foundation: String = "一般",
    val weakSubjects: Set<String> = emptySet(),
    /** 非考研类型的正式科目候选:题型预设在前,本地已有科目追加在后 */
    val subjectOptions: List<String> = emptyList(),
    /** 考研科目分组状态;正式科目由它派生,组内互斥防止选出矛盾组合 */
    val kaoyanSubjects: KaoyanSubjectSelection = KaoyanSubjectSelection(),
    /** 正式考试科目名;考研时是 kaoyanSubjects 的派生缓存,逐科进度与里程碑留给面谈 */
    val examSubjects: Set<String> = emptySet(),
    /** 按星期记的真实空闲:weekday(1=周一) → 自定义钟点窗口列表(参考真实课表,支持任意 HH:mm) */
    val availability: Map<Int, List<TimeWindow>> = emptyMap(),
    /** 固定占用(上课/上班/通勤),可由课表图片识别得到,也可手动补 */
    val commitments: List<BriefCommitmentDto> = emptyList(),
    /** 校历第 1 周的周一(YYYY-MM-DD);空串表示不启用单双周,服务端按每周都占算 */
    val termWeekOneStart: String = "",
    /** 课表识别的进行中/结果提示,和表单校验提示分开,免得互相覆盖 */
    val timetableBusy: Boolean = false,
    val timetableNotice: String = "",
    val timetableNoticeIsError: Boolean = false,
    /** 课表识别被额度拦下(402) */
    val quotaExhausted: Boolean = false,
    val message: String = "",
    val messageIsError: Boolean = false,
    /** 服务端已落库的档案(回填问卷用) */
    val profile: ProfileDto? = null,
    /** 本次会话是否已经把档案写进服务端:决定重试时是补档案还是只重排计划 */
    val profileSaved: Boolean = false,
    /** 生成好的服务端计划,成功页拿来报个数字 */
    val plan: PlanDto? = null,
    /**
     * 有一条需要用户当场看到的提示(目前只有"计划没排出来")。
     * 只有它挡住主界面;启动时连不上服务器不会挡人——那是 FALLBACK 但不需要用户做任何事。
     */
    val awaitingChoice: Boolean = false
) {
    val busy: Boolean get() = phase == OnboardingPhase.SUBMITTING
    /** 档案已存但计划没出来:只差最后一步 */
    val onlyPlanMissing: Boolean get() = profileSaved && plan == null
}

/**
 * 按 [TARGET_TYPES] 分型的科目预设(F3):选法考不该看到"数学"。
 * 用户仍可自由增删,本地已有科目会追加在预设之后供选择。
 * 考研不在这里走预设 —— 它用 [KaoyanSubjectSelection] 分组选择器,
 * 泛化的「英语/数学/专业课」正是上一版计划出错的根源。
 * 「其他」(事业编/考证/雅思等)没有统一科目结构,不给预设,完全由用户自己写,
 * 免得套一套考研味的泛称误导用户确认进不考的科目。
 */
private val SUBJECT_PRESETS: Map<String, List<String>> = mapOf(
    "法考" to listOf("民法", "刑法", "行政法", "理论法", "商经法", "三国法", "刑诉", "民诉"),
    "考公" to listOf("行测", "申论"),
    "专升本" to listOf("英语", "政治", "大学语文", "高等数学"),
)

/**
 * 科目候选清单:**题型预设在前**,本地已有科目追加在后。
 *
 * 不能"本地优先、为空才用预设"——本地科目在老安装里是首启硬编码种入的考研四科,
 * 本地永远不空,预设就永远轮不到,选了考公看到的还是 408(用户实测踩中)。
 * 预设先行保证选项跟着备考类型走;本地科目去重后追加,用户自建的不丢。
 * 没有预设的类型(其他/未知)只返回用户自建科目。
 */
internal fun subjectOptionsFor(targetType: String, localSubjects: List<String>): List<String> =
    ((SUBJECT_PRESETS[targetType] ?: emptyList()) + localSubjects).distinct()

/** 科目步的分型引导文案:贴合各自考试结构;「其他」无预设,引导用户自己写 */
internal fun subjectStepSubtitle(targetType: String): String = when (targetType) {
    "考公" -> "国考选行测+申论;省考、事业编按当地要求加科目"
    "法考" -> "按你报考的阶段选全;清单里没有的自己加"
    "专升本" -> "按你省份的统考科目选;不一样的自己加"
    "其他" -> "没有预设清单,直接把要考的科目写出来,一门也算"
    else -> "选全你要考的科目;清单里没有的自己加一门"
}

// ---------------- 考研科目分组 ----------------

/** 「不考数学」是数学组的占位选项,不是考试科目,不进派生结果 */
internal const val KAOYAN_NO_MATH = "不考数学"

/** 管理类联考初试只考 199 + 外语,不考政治、没有专业课 */
internal const val KAOYAN_MANAGEMENT = "199管理类联考"

/** 外语组预设;其他语种(日语/俄语等)由用户自己写 */
internal val KAOYAN_FOREIGN_PRESETS = listOf("英语一", "英语二")

/** 数学·联考组:组内单选,选「不考数学」就不会混入任何数学科目 */
internal val KAOYAN_MATH_OPTIONS = listOf("数学一", "数学二", "数学三", "396经济类联考", KAOYAN_MANAGEMENT, KAOYAN_NO_MATH)

/** 专业课统考预设;自命题的名字猜不到,让用户自己写 */
internal val KAOYAN_MAJOR_PRESETS = listOf(
    "408计算机学科专业基础", "311教育学专业基础", "312心理学专业基础",
    "306西医综合", "法硕（非法学）", "法硕（法学）"
)

/** 回填时能认出的外语语种(含预设之外的常见小语种) */
private val KAOYAN_FOREIGN_LANGUAGES = setOf("英语一", "英语二", "日语", "俄语", "法语", "德语")

/** 旧档案里的泛称科目:不是真实科目名,回填时丢弃,逼用户重新显式选具体科目 */
private val GENERIC_SUBJECT_NAMES = setOf("英语", "数学", "专业课")

/**
 * 考研科目的分组选择状态。四组对应初试的真实结构:
 * 政治(可取消) / 外语(单选) / 数学或联考(单选) / 专业课(可多选,含自命题)。
 * 组内互斥,[deriveExamSubjects] 派生出的才是落库的正式科目。
 */
data class KaoyanSubjectSelection(
    val politics: Boolean = true,
    val foreign: String? = null,
    val math: String? = null,
    val majors: Set<String> = emptySet()
) {
    /** 选 199 自动取消政治(管综初试不考政治);从 199 切走恢复政治,其余切换不动政治 */
    fun withMath(value: String): KaoyanSubjectSelection = when {
        value == KAOYAN_MANAGEMENT -> copy(math = value, politics = false)
        math == KAOYAN_MANAGEMENT -> copy(math = value, politics = true)
        else -> copy(math = value)
    }

    /** 添加/移除专业课;派生总数超上限时添加无效(移除永远允许) */
    fun toggleMajor(name: String): KaoyanSubjectSelection {
        if (name in majors) return copy(majors = majors - name)
        if (deriveExamSubjects(copy(majors = majors + name)).size > MAX_EXAM_SUBJECTS) return this
        return copy(majors = majors + name)
    }
}

/** 分组状态 → 正式科目,顺序固定:政治 → 外语 → 数学/联考 → 专业课 */
internal fun deriveExamSubjects(selection: KaoyanSubjectSelection): Set<String> = buildSet {
    if (selection.politics) add("政治")
    selection.foreign?.takeIf { it.isNotBlank() }?.let { add(it) }
    selection.math?.takeIf { it != KAOYAN_NO_MATH }?.let { add(it) }
    addAll(selection.majors)
}

/**
 * 旧档案科目名 → 分组状态。只认具体科目名;
 * 「英语/数学/专业课」这种泛称一律丢弃 —— 它们正是计划出错的根源,留空让校验逼用户重选。
 */
internal fun kaoyanSelectionFromNames(names: Set<String>): KaoyanSubjectSelection {
    val cleaned = names.map { it.trim() }.filter { it.isNotEmpty() }.toSet()
    val foreign = cleaned.firstOrNull { it in KAOYAN_FOREIGN_LANGUAGES }
    val math = cleaned.firstOrNull { it in KAOYAN_MATH_OPTIONS && it != KAOYAN_NO_MATH }
    val majors = cleaned - GENERIC_SUBJECT_NAMES - setOfNotNull(foreign, math) - "政治" - KAOYAN_NO_MATH
    return KaoyanSubjectSelection(
        politics = "政治" in cleaned,
        foreign = foreign,
        math = math,
        majors = majors
    )
}

/** 科目步的闸门:考研四组必须显式作答(199 不要求专业课);其他类型至少一门 */
internal fun validateSubjectStep(
    targetType: String,
    kaoyan: KaoyanSubjectSelection,
    examSubjects: Set<String>
): String? {
    if (targetType != "考研") {
        return if (examSubjects.isEmpty()) "把要考的科目写全,一门也算" else null
    }
    if (kaoyan.foreign.isNullOrBlank()) return "外语还没选:英语一、英语二,或其他语种自己写"
    if (kaoyan.math == null) return "数学或联考选一项;不考数学就选「不考数学」"
    if (kaoyan.math != KAOYAN_MANAGEMENT && kaoyan.majors.isEmpty()) {
        return "专业课还没定:统考选代码,自命题自己写名字"
    }
    return if (examSubjects.isEmpty()) "把要考的科目写全,一门也算" else null
}

/** 问卷总步数:目标与考期 → 正式科目 → 节奏与短板 → 真实空闲 */
const val ONBOARDING_STEPS = 4

/** 本机记下「哪个账号明确跳过了首次问卷」;跳过不是账号事实,只免掉同一台设备上的再次拦截 */
private const val PREF_SKIPPED_ACCOUNT = "skipped_account"

/**
 * 这个账号是不是明确跳过过首次问卷。
 *
 * 换账号登录不能继承上一位的跳过;任一为空都按「没跳过」处理——
 * 多问一次最多烦人一下,少问一次就是把问卷藏起来。
 */
internal fun isSurveySkipped(skippedAccount: String?, currentAccount: String?): Boolean =
    !skippedAccount.isNullOrBlank() && skippedAccount == currentAccount

/** 周一~周日,给格子当行头 */
internal val WEEKDAY_LABELS = listOf("一", "二", "三", "四", "五", "六", "日")

/**
 * 时段名 → 钟点(快捷模板)。
 * 排容量必须落到钟点上;钟点课表支持自定义编辑,这组预设只是"一键起步"的快捷方式,
 * 点了之后仍可在生成的窗口上自行增删改。
 */
internal val WINDOW_CLOCK: Map<String, Pair<String, String>> = linkedMapOf(
    "早晨" to ("06:30" to "08:00"),
    "上午" to ("08:30" to "11:30"),
    "下午" to ("14:00" to "17:30"),
    "晚上" to ("19:00" to "22:00"),
    "深夜" to ("22:30" to "23:59")
)

/**
 * 时段交集为空时的兜底三段。
 * 第 2 步的闸门本来就要求至少勾一个时段,这里只是防御:
 * 万一铺出一张空网格,用户点下一步又会被同一个提示挡回去,那就白铺了。
 */
private val DEFAULT_SEED_WINDOWS = linkedSetOf("上午", "下午", "晚上")

/**
 * 进第 3 步时把空闲网格铺满七天。
 *
 * 为什么要铺:课表识别只往「固定占用」里写,而服务端算净空闲是「窗口 - 占用」
 * (document.ts 的 netAvailableMinutes)—— 只有占用、没有窗口,净空闲恒为 0。
 * 用户上传完课表看到「认到 12 段固定占用」,却仍被「至少给一天加一段空闲时段」拦住,
 * 就是因为这两个字段谁也不推导谁。铺上窗口之后,课表的课会自动挖成洞。
 *
 * 只在 [existing] 为空时生效:用户删改过的网格是他的真实答案,不能被预设覆盖回去。
 * 顺序按 [STUDY_WINDOWS] 而不是 Set 的迭代序 —— 勾「晚上、上午」和勾「上午、晚上」
 * 应该铺出一样的结果。
 */
internal fun seedAvailability(
    studyWindows: Set<String>,
    existing: Map<Int, List<TimeWindow>>
): Map<Int, List<TimeWindow>> {
    if (existing.isNotEmpty()) return existing
    val picked = STUDY_WINDOWS.filter { it in studyWindows && it in WINDOW_CLOCK }
    val names = picked.ifEmpty { STUDY_WINDOWS.filter { it in DEFAULT_SEED_WINDOWS } }
    val windows = names.mapNotNull { name ->
        WINDOW_CLOCK[name]?.let { (start, end) -> TimeWindow(start, end) }
    }
    if (windows.isEmpty()) return emptyMap()
    return (1..7).associateWith { windows }
}

/**
 * 档案加载完，这一屏的网格该长什么样。
 *
 * 只有「直接落在最后一题」时才在这里铺预设:从第 1 题走起的人不铺 ——
 * 他的网格要等第 2 题勾完时段、由 [nextStepAvailability] 去铺,
 * 提前铺只会拿默认时段盖住他还没做的选择(这个坑真踩过一次)。
 *
 * [profileGrid] 是档案里存过的真实空闲,不管铺不铺预设都要先回填,
 * 所以两条臂共用同一份 [fromProfile],差别只在要不要再走一遍 [seedAvailability]。
 */
internal fun resolveLoadedAvailability(
    landsOnLastStep: Boolean,
    profileWindows: Set<String>?,
    profileGrid: Map<Int, List<TimeWindow>>?,
    fallbackStudyWindows: Set<String>,
    currentGrid: Map<Int, List<TimeWindow>>
): Map<Int, List<TimeWindow>> {
    val fromProfile = profileGrid?.takeIf { it.isNotEmpty() } ?: currentGrid
    if (!landsOnLastStep) return fromProfile
    val windows = profileWindows?.takeIf { it.isNotEmpty() } ?: fallbackStudyWindows
    return seedAvailability(windows, fromProfile)
}

/**
 * 点「下一步」时这一屏的网格该长什么样。
 *
 * 只有目的地是最后一题才铺,而且 [seedAvailability] 见到非空网格会原样返回 ——
 * 用户在第 3 题删掉的某一天,回第 2 题再进来也不会被重新铺回。
 */
internal fun nextStepAvailability(
    landsOnLastStep: Boolean,
    studyWindows: Set<String>,
    currentGrid: Map<Int, List<TimeWindow>>
): Map<Int, List<TimeWindow>> =
    if (landsOnLastStep) seedAvailability(studyWindows, currentGrid) else currentGrid

/** 一段空闲窗口(HH:mm 24 小时制);问卷课表的原子单位,直接对应服务端 BriefWindowDto */
data class TimeWindow(val start: String, val end: String) {
    override fun toString(): String = "$start-$end"
}

/** 课表截图最长边压到 1600 像素:再大也只是让上传变慢,小字照样认得出 */
private const val TIMETABLE_MAX_SIDE = 1600

/** 固定占用上限,和服务端 fixedCommitmentsSchema 保持一致 */
private const val MAX_COMMITMENTS = 20

/** 正式科目上限,和服务端 examSubjectsSchema 保持一致 */
private const val MAX_EXAM_SUBJECTS = 12

/** 法考客观题日在档案里的展示名:服务端只做透传,固定值由客户端给 */
internal const val CHECKPOINT_EXAM_LABEL = "客观题"

/** 只有法考填两次考试日期;它也是唯一会出现客观题日校验的目标类型 */
internal const val CHECKPOINT_TARGET_TYPE = "法考"

/** 服务端与 OCR 约定的单双周取值;其它一律退化成「每周都占」 */
private val WEEK_PARITY_VALUES = setOf("odd", "even")

/**
 * 收敛单双周标记:只认 odd/even,其它(含模型写成「单周」、大写、空串)都退化成 null。
 *
 * 为什么退化而不是丢弃整条:一门课标错单双周,最坏结果是那一周少算/多算 100 分钟;
 * 整条占用消失则会把它当成空闲,任务会被直接排进上课时间。
 */
internal fun normalizeWeekParity(raw: String?): String? =
    raw?.trim()?.takeIf { it in WEEK_PARITY_VALUES }

/** 界面上说人话:odd/even 是给服务端的,备考者看的是单周/双周/每周 */
internal fun parityLabel(weekParity: String?): String = when (normalizeWeekParity(weekParity)) {
    "odd" -> "单周"
    "even" -> "双周"
    else -> "每周"
}

/**
 * 校历第 1 周的周一。只接受完整的 YYYY-MM-DD 且是真实存在的日子,否则归一为空串
 * (空串 = 不启用单双周,服务端会保守按每周都占计算)。
 */
internal fun normalizeTermAnchor(raw: String): String {
    val text = raw.trim()
    if (!Regex("^\\d{4}-\\d{2}-\\d{2}$").matches(text)) return ""
    return try {
        LocalDate.parse(text).toString()
    } catch (e: DateTimeParseException) {
        ""
    }
}

/**
 * 回填校历第 1 周:档案里有合法锚点就用它,否则沿用当前值。
 *
 * 服务端把空串当「用户显式清除」,而 App 每次保存都会把状态里的锚点发出去 ——
 * 档案里的空串不能拿来覆盖用户本次输入,否则一次「补档案」就悄悄抹掉开学周。
 */
internal fun resolveLoadedTermAnchor(profileAnchor: String?, current: String): String {
    val loaded = normalizeTermAnchor(profileAnchor.orEmpty())
    return if (loaded.isEmpty()) current else loaded
}

class OnboardingViewModel(app: Application) : AndroidViewModel(app) {
    private val yanzhongApp = app as YanZhongApp
    private val repo = yanzhongApp.repository
    private val _ui = MutableStateFlow(OnboardingUiState(examDate = suggestedExamDate(TARGET_TYPES.first())))
    val state: StateFlow<OnboardingUiState> = _ui

    /** 跳过问卷的本机标记;不进 DataStore 云同步凭证,它只是这台设备上的体验偏好 */
    private val onboardingPrefs = app.getSharedPreferences("onboarding", Context.MODE_PRIVATE)

    /** 本地已有科目名:追加在题型预设之后供选择(预设在前,见 subjectOptionsFor) */
    private var localSubjectNames: List<String> = emptyList()

    init {
        viewModelScope.launch {
            // 本地科目只是候选的"补充项"而不是主体:选项主体永远跟着备考类型的预设走,
            // 本地的(可能是历史预置的考研四科)去重后追加在后
            val names = runCatching {
                repo.observeSubjects().first().map { it.name.trim() }.filter { it.isNotEmpty() }
            }.getOrDefault(emptyList())
            localSubjectNames = names
            _ui.update {
                it.copy(subjectOptions = subjectOptionsFor(it.targetType, names))
            }
        }
    }

    // ---------------- 状态流转 ----------------

    /**
     * 进门第一步:把上一个账号留下的痕迹抹掉,再去问服务端。
     *
     * 为什么需要这一步:`viewModel()` 是跟着 Activity 走的,同一个实例会跨越
     * "退出登录 → 换个人登录"。上一位用户留下的 SUCCESS 会在新用户进门的第一帧
     * 直接放行主界面——而且那一帧里显示的是上一个人的计划,这既尴尬又不对。
     * 所以进门的瞬间先清零,把判定权交回给服务端。
     */
    fun beginSession() {
        _ui.update {
            it.copy(
                phase = OnboardingPhase.LOADING,
                step = 0,
                profile = null,
                profileSaved = false,
                plan = null,
                awaitingChoice = false,
                kaoyanSubjects = KaoyanSubjectSelection(),
                examSubjects = emptySet(),
                availability = emptyMap(),
                commitments = emptyList(),
                termWeekOneStart = "",
                timetableBusy = false,
                timetableNotice = "",
                timetableNoticeIsError = false,
                message = "",
                messageIsError = false
            )
        }
        load()
    }

    /**
     * 登录后调用:问服务端要档案,决定是放行还是弹问卷。
     * 只在"第一次登录"或"用户手动重试"时调用,不做轮询。
     */
    fun load() = loadInternal(manage = false)

    /**
     * 从「计划」页进来调整备考档案时调用。
     *
     * 与登录门的区别只有一点:档案再完整也要停在问卷里,不能自动放行——
     * 用户是主动来改东西的,直接把他弹回主界面等于没给他改的机会。
     */
    fun startManage() = loadInternal(manage = true)

    private fun loadInternal(manage: Boolean) {
        _ui.update { it.copy(phase = OnboardingPhase.LOADING, message = "", messageIsError = false) }
        viewModelScope.launch {
            runCatching { ApiClient.api().getProfile() }.fold({ resp ->
                val p = resp.profile
                if (p != null && p.isComplete && !manage) {
                    // 档案里带着用户真实的考期:顺手把本地倒计时节点的日子对齐一次,
                    // 免得首页一直显示首启预置的那个占位日期
                    runCatching { repo.syncExamCountdown(p.targetType, p.examDate) }
                    _ui.update { s -> s.copy(phase = OnboardingPhase.SUCCESS, profile = p) }
                } else if (!manage && isSurveySkipped(
                        onboardingPrefs.getString(PREF_SKIPPED_ACCOUNT, null),
                        runCatching { TokenStore.currentUsername() }.getOrNull()
                    )
                ) {
                    // 本人上次明确跳过了问卷:进门不再拦人。档案还是缺的,
                    // 补填留给「生成计划」时的面谈入口(NEED_PROFILE)或「我的 → 备考档案」
                    _ui.update { s -> s.copy(phase = OnboardingPhase.SUCCESS, profile = p) }
                } else {
                    // 老账号可能只有半份档案:能回填的全部回填,别让人重填一遍
                    // 只有「直接落在最后一题」这一种情况才在这里铺网格:从第 1 题走起的人不铺,
                    // 他的网格要等第 2 题勾完时段、由 next() 去铺 —— 提前铺只会拿默认时段盖住他的选择
                    val landsOnLastStep = manage && p?.isComplete == true
                    _ui.update { s ->
                        val targetType = p?.targetType?.takeIf { it in TARGET_TYPES } ?: s.targetType
                        val loadedSubjects = p?.brief?.examSubjects?.map { it.name }?.toSet()?.takeIf { it.isNotEmpty() }
                        // 考研回填需要过一遍分组映射:旧档案的泛称(英语/数学/专业课)在这里被丢弃,
                        // 派生缓存同步重建,摘要条与分组看到的才是同一份事实
                        val kaoyan = if (targetType == "考研" && loadedSubjects != null)
                            kaoyanSelectionFromNames(loadedSubjects) else s.kaoyanSubjects
                        val examSubjects = when {
                            targetType == "考研" && loadedSubjects != null -> deriveExamSubjects(kaoyan)
                            loadedSubjects != null -> loadedSubjects
                            else -> s.examSubjects
                        }
                        s.copy(
                            phase = OnboardingPhase.EDITING,
                            // 主动来改档案、且档案本来就完整:直接落在最后一题。
                            // 上次的答案已全部回填,没必要再从第 1 题一路点「下一步」重走一遍;
                            // 真要改前面的题,点「返回上一步」即可。
                            step = if (landsOnLastStep) ONBOARDING_STEPS - 1 else 0,
                            profile = p,
                            profileSaved = p != null,
                            targetType = targetType,
                            examDate = p?.examDate?.takeIf { it.isNotBlank() } ?: s.examDate,
                            // 法考的客观题日一并回填;旧档案/非双日期目标没有这个字段,保持现状
                            checkpointExamDate = p?.checkpointExamDate?.takeIf { it.isNotBlank() } ?: s.checkpointExamDate,
                            studyWindows = p?.studyWindows?.toSet()?.takeIf { it.isNotEmpty() } ?: s.studyWindows,
                            foundation = p?.foundation?.takeIf { it in FOUNDATION_LEVELS } ?: s.foundation,
                            weakSubjects = (p?.weakSubjects?.toSet() ?: s.weakSubjects) intersect examSubjects,
                            subjectOptions = (subjectOptionsFor(targetType, localSubjectNames) + s.subjectOptions).distinct(),
                            kaoyanSubjects = kaoyan,
                            // 之前答过的正式科目与真实空闲一并回填:重填问卷不该把上次确认过的事实抹掉
                            examSubjects = examSubjects,
                            availability = resolveLoadedAvailability(
                                landsOnLastStep,
                                p?.studyWindows?.toSet(),
                                p?.brief?.let { briefToGrid(it.availability) },
                                s.studyWindows,
                                s.availability
                            ),
                            commitments = p?.brief?.fixedCommitments?.takeIf { it.isNotEmpty() } ?: s.commitments,
                            termWeekOneStart = resolveLoadedTermAnchor(p?.brief?.termWeekOneStart, s.termWeekOneStart)
                        )
                    }
                }
            }, { e ->
                // 网络不通不该变成"你必须先填问卷":本地计划照常用,只是没有云端的加成
                _ui.update { s ->
                    s.copy(
                        phase = OnboardingPhase.FALLBACK,
                        message = if (manage) {
                            "暂时连不上服务器(${e.apiErrorMessage()}),档案没能调出来。网络好了再试一次就行,你自己的计划没受影响"
                        } else {
                            "暂时连不上服务器(${e.apiErrorMessage()})。你本机的计划不受影响,可以照常学,回头在「我的」里重试就行"
                        },
                        messageIsError = false
                    )
                }
            })
        }
    }

    fun next() {
        val s = _ui.value
        val err = validate(s, s.step)
        if (err != null) {
            _ui.update { it.copy(message = err, messageIsError = true) }
            return
        }
        val to = (s.step + 1).coerceAtMost(ONBOARDING_STEPS - 1)
        // 走进「真实空闲」这一屏就把网格按上一屏勾的时段铺满:
        // 课表识别只产出占用,而净空闲是「窗口 - 占用」,不铺窗口就永远是 0,
        // 用户传完课表照样被闸门拦住。已填过的不覆盖。
        val availability = nextStepAvailability(to == ONBOARDING_STEPS - 1, s.studyWindows, s.availability)
        _ui.update {
            it.copy(
                step = to,
                availability = availability,
                message = "",
                messageIsError = false
            )
        }
    }

    fun back() {
        _ui.update { it.copy(step = (it.step - 1).coerceAtLeast(0), message = "", messageIsError = false) }
    }

    /**
     * 用户选择先不填问卷,直接开始用。
     *
     * 档案缺失只影响「排 AI 计划」,不挡本机计划与计时。跳过按账号记在本机,
     * 下次启动不再拿同一份问卷拦同一个人;之后去生成计划时,
     * 面谈入口会要求先补齐(PlanInterviewScreen 的 NEED_PROFILE)。
     */
    fun skipOnboarding() {
        if (_ui.value.phase == OnboardingPhase.SUBMITTING) return
        _ui.update {
            it.copy(phase = OnboardingPhase.SUCCESS, message = "", messageIsError = false)
        }
        viewModelScope.launch {
            runCatching { TokenStore.currentUsername() }.getOrNull()?.let { name ->
                onboardingPrefs.edit().putString(PREF_SKIPPED_ACCOUNT, name).apply()
            }
        }
    }

    /** 旧入口只保存档案，计划必须经面谈和草稿确认。 */
    fun submit() = saveProfileOnly()

    /**
     * 只把档案存到服务端,不排计划。
     *
     * 首次问卷和 AI 面谈前的"补档案"走这条路:一份几百天的计划得先和 AI 聊清楚才排得出来,
     * 问卷这一屏只负责把可结构化的那部分(考什么、考期、真实空闲)落库,真正的排计划交给面谈。
     */
    fun saveProfileOnly() {
        val s = _ui.value
        if (s.phase == OnboardingPhase.SUBMITTING) return
        val err = validate(s, ONBOARDING_STEPS - 1)
        if (err != null) {
            _ui.update { it.copy(message = err, messageIsError = true) }
            return
        }
        _ui.update { it.copy(phase = OnboardingPhase.SUBMITTING, message = "", messageIsError = false) }

        viewModelScope.launch {
            val body = ProfileReq(
                targetType = s.targetType,
                examDate = s.examDate.trim(),
                studyWindows = STUDY_WINDOWS.filter { it in s.studyWindows },
                foundation = s.foundation,
                weakSubjects = s.weakSubjects.toList(),
                examSubjects = s.examSubjects.toList(),
                availability = availabilityPayload(s.availability),
                fixedCommitments = s.commitments,
                termWeekOneStart = s.termWeekOneStart,
                // 走到这一步就已经把科目、空闲和占用逐条看过并确认了,面谈不用再复问同一批问题
                availabilityConfirmed = true,
                commitmentsConfirmed = true,
                // 客观题日的三种语义:日期 = 设置;空串 = 用户显式清除(服务端把日期和标签一起置空);
                // 缺键 = 保留服务端旧值。所以这里恒发字符串 —— 非法考也发空串,
                // 切目标后历史残留的客观题日才不会在下次切回法考时复活。
                // （ProfileReq 的字段是 "String? = null + EncodeDefault(NEVER)":null 才省略键,
                //   空串与日期都不同于默认值,照常序列化。）
                checkpointExamDate = if (s.targetType == CHECKPOINT_TARGET_TYPE) s.checkpointExamDate.trim() else "",
                checkpointExamLabel = if (s.targetType == CHECKPOINT_TARGET_TYPE && s.checkpointExamDate.isNotBlank()) {
                    CHECKPOINT_EXAM_LABEL
                } else {
                    // 日期清空/非目标时也显式发空串,服务端据此把展示标签一并清掉
                    ""
                }
            )
            runCatching { ApiClient.api().putProfile(body) }.fold({ saved ->
                // 档案落库即完成:计划由「AI 面谈 → 生成」这条独立的路去产生
                // 考期同时落到本地倒计时节点,首页显示的是用户自己填的日子
                // 档案已经全了,跳过标记没有意义了,顺手清掉
                onboardingPrefs.edit().remove(PREF_SKIPPED_ACCOUNT).apply()
                runCatching { repo.syncExamCountdown(s.targetType, s.examDate) }
                // 本地科目与确认结果对齐:确认的建出来,历史预置的考研科目(未被真实使用)清掉。
                // 「我的」页头像下的科目标志、问卷的科目候选,读的都是本地科目 —— 必须对齐。
                runCatching { repo.syncLocalSubjects(s.examSubjects) }
                    .onSuccess {
                        localSubjectNames = runCatching {
                            repo.observeSubjects().first().map { it.name.trim() }.filter { it.isNotEmpty() }
                        }.getOrDefault(localSubjectNames)
                    }
                _ui.update {
                    it.copy(
                        phase = OnboardingPhase.SUCCESS,
                        profile = saved.profile,
                        profileSaved = true,
                        message = "",
                        messageIsError = false
                    )
                }
            }, { e ->
                _ui.update { st ->
                    st.copy(
                        phase = OnboardingPhase.EDITING,
                        step = ONBOARDING_STEPS - 1,
                        message = "档案没存上:${e.apiErrorMessage()}。你填的内容都还在,网络好了再点一次就好",
                        messageIsError = true
                    )
                }
            })
        }
    }

    /** 兼容旧调用方；不允许绕过面谈及草稿确认。 */
    fun regenerate() = saveProfileOnly()

    fun retry() = load()

    /**
     * 用户选择「先不管,照样开始学」。
     * 档案其实已经存到服务端了,缺的只是一份计划;放行进主界面不会让任何事变坏,
     * 用户想补的时候在账户页点一下就行。
     */
    fun dismissFallback() {
        _ui.update { it.copy(phase = OnboardingPhase.SUCCESS, awaitingChoice = false, message = "", messageIsError = false) }
    }

    /** 校验失败时的提示清理(用户开始改输入时可以主动调用) */
    fun clearMessage() {
        if (_ui.value.message.isNotEmpty()) _ui.update { it.copy(message = "", messageIsError = false) }
    }

    // ---------------- 表单编辑 ----------------

    fun setTargetType(value: String) {
        _ui.update { s ->
            val oldSuggestion = suggestedExamDate(s.targetType)
            val switched = value != s.targetType
            // 换备考类型是大改:已选科目不能带过去(考公不该挂着考研的政治/英语),
            // 但候选清单保留用户敲过的名字,重选时不用再打一遍
            val kaoyan = if (switched) KaoyanSubjectSelection() else s.kaoyanSubjects
            val examSubjects = when {
                !switched -> s.examSubjects
                value == "考研" -> deriveExamSubjects(kaoyan)
                else -> emptySet()
            }
            s.copy(
                targetType = value,
                // 只在日期还是"上一步的自动建议"或空着时才跟着换,已经手填过的日期不动
                examDate = if (s.examDate.isBlank() || s.examDate == oldSuggestion) suggestedExamDate(value) else s.examDate,
                // 客观题日只属于法考:换到别的目标就清掉,免得带着上一种考试的日期去面谈
                checkpointExamDate = if (switched && value != CHECKPOINT_TARGET_TYPE) "" else s.checkpointExamDate,
                subjectOptions = (subjectOptionsFor(value, localSubjectNames) + s.subjectOptions).distinct(),
                kaoyanSubjects = kaoyan,
                examSubjects = examSubjects,
                weakSubjects = if (switched) emptySet() else s.weakSubjects,
                message = "",
                messageIsError = false
            )
        }
    }

    fun setExamDate(value: String) {
        // 只留数字和连字符,顺手把用户从系统日历粘过来的 "2026/12/19" 归一化
        val cleaned = value.replace('/', '-').filter { it.isDigit() || it == '-' }.take(10)
        _ui.update { it.copy(examDate = cleaned, message = "", messageIsError = false) }
    }

    /** 法考的客观题日;清洗规则与主观题日期一致,合法性交给 [validateCheckpointDate] */
    fun setCheckpointExamDate(value: String) {
        val cleaned = value.replace('/', '-').filter { it.isDigit() || it == '-' }.take(10)
        _ui.update { it.copy(checkpointExamDate = cleaned, message = "", messageIsError = false) }
    }

    fun toggleStudyWindow(window: String) {
        _ui.update { s ->
            val next = if (window in s.studyWindows) s.studyWindows - window else s.studyWindows + window
            s.copy(studyWindows = next, message = "", messageIsError = false)
        }
    }

    fun setFoundation(value: String) {
        _ui.update { it.copy(foundation = value, message = "", messageIsError = false) }
    }

    // ---------------- 考研科目分组 ----------------

    /** 分组变更的统一入口:派生正式科目,并把薄弱科目收敛到仍有效的范围内 */
    private fun updateKaoyanSubjects(next: KaoyanSubjectSelection, message: String = "") {
        _ui.update { s ->
            val subjects = deriveExamSubjects(next)
            s.copy(
                kaoyanSubjects = next,
                examSubjects = subjects,
                weakSubjects = s.weakSubjects intersect subjects,
                message = message,
                messageIsError = false
            )
        }
    }

    fun toggleKaoyanPolitics() {
        val current = _ui.value.kaoyanSubjects
        updateKaoyanSubjects(current.copy(politics = !current.politics))
    }

    fun setKaoyanForeign(value: String) {
        updateKaoyanSubjects(_ui.value.kaoyanSubjects.copy(foreign = value))
    }

    /** 其他语种自己写;空输入不算选择,保留原值 */
    fun setCustomForeign(name: String) {
        val trimmed = name.trim().take(16)
        if (trimmed.isEmpty()) return
        setKaoyanForeign(trimmed)
    }

    fun setKaoyanMath(value: String) {
        val next = _ui.value.kaoyanSubjects.withMath(value)
        // 199 初试不考政治,联动取消时说明一句,免得用户以为政治丢了
        val notice = if (value == KAOYAN_MANAGEMENT) "管理类联考初试不考政治,已帮你取消" else ""
        updateKaoyanSubjects(next, notice)
    }

    fun toggleKaoyanMajor(name: String) {
        val current = _ui.value.kaoyanSubjects
        val next = current.toggleMajor(name)
        if (next == current && name !in current.majors) {
            _ui.update { it.copy(message = "科目最多 $MAX_EXAM_SUBJECTS 门,先填最要紧的", messageIsError = true) }
        } else {
            updateKaoyanSubjects(next)
        }
    }

    /** 自命题专业课的名字猜不到,让用户自己写;已加过的重复添加不算移除 */
    fun addKaoyanMajor(name: String) {
        val trimmed = name.trim().take(16)
        if (trimmed.isEmpty() || trimmed in _ui.value.kaoyanSubjects.majors) return
        toggleKaoyanMajor(trimmed)
    }

    fun toggleWeakSubject(name: String) {
        _ui.update { s ->
            val next = if (name in s.weakSubjects) s.weakSubjects - name else s.weakSubjects + name
            s.copy(weakSubjects = next, message = "", messageIsError = false)
        }
    }

    // ---------------- 正式科目与真实空闲 ----------------

    fun toggleExamSubject(name: String) {
        _ui.update { s ->
            val next = if (name in s.examSubjects) s.examSubjects - name else s.examSubjects + name
            if (next.size > MAX_EXAM_SUBJECTS) {
                s.copy(message = "科目最多 $MAX_EXAM_SUBJECTS 门,先填最要紧的", messageIsError = true)
            } else {
                s.copy(
                    examSubjects = next,
                    weakSubjects = s.weakSubjects intersect next,
                    message = "",
                    messageIsError = false
                )
            }
        }
    }

    /** 清单里没有的科目(自命题专业课的名字我们猜不到)让用户自己加 */
    fun addExamSubject(name: String) {
        val trimmed = name.trim().take(16)
        if (trimmed.isEmpty()) return
        _ui.update { s ->
            if (trimmed in s.examSubjects) {
                s.copy(message = "", messageIsError = false)
            } else if (s.examSubjects.size >= MAX_EXAM_SUBJECTS) {
                s.copy(message = "科目最多 $MAX_EXAM_SUBJECTS 门,先填最要紧的", messageIsError = true)
            } else {
                s.copy(
                    subjectOptions = (s.subjectOptions + trimmed).distinct(),
                    examSubjects = s.examSubjects + trimmed,
                    message = "",
                    messageIsError = false
                )
            }
        }
    }

    /**
     * 给某天加一段自定义钟点空闲(如 07:00-11:30)。
     * [start]/[end] 是用户敲的钟点,这里只做格式与先后校验,不猜。
     * 返回是否真的记下,好让对话框只在成功时关闭 —— 校验没过就留着让用户改。
     */
    fun addAvailability(weekday: Int, start: String, end: String): Boolean {
        val from = normalizeClock(start) ?: return false
        val to = normalizeClock(end) ?: return false
        if (from >= to) return false
        var added = false
        _ui.update { s ->
            val day = s.availability[weekday].orEmpty()
            if (TimeWindow(from, to) in day) return@update s
            added = true
            val next = (day + TimeWindow(from, to)).sortedBy { it.start }
            s.copy(availability = s.availability + (weekday to next), message = "", messageIsError = false)
        }
        return added
    }

    fun removeAvailability(weekday: Int, window: TimeWindow) {
        _ui.update { s ->
            val day = s.availability[weekday].orEmpty() - window
            val grid = if (day.isEmpty()) s.availability - weekday else s.availability + (weekday to day)
            s.copy(availability = grid, message = "", messageIsError = false)
        }
    }

    fun removeCommitment(index: Int) {
        _ui.update { s ->
            if (index !in s.commitments.indices) s
            else s.copy(commitments = s.commitments.filterIndexed { i, _ -> i != index })
        }
    }

    /**
     * 手动补一条固定占用(没传课表或课表上没印全的时候用)。
     * [start]/[end] 是用户敲的钟点,[weekParity] 是单双周标记(null = 每周都占)。
     * 这里只做格式与先后校验,不猜。
     * 返回是否真的记下,好让输入框只在成功时清空 —— 校验没过就留着让用户改。
     */
    fun addCommitment(weekday: Int, start: String, end: String, label: String, weekParity: String? = null): Boolean {
        val s = _ui.value
        val from = normalizeClock(start)
        val to = normalizeClock(end)
        val name = label.trim().take(16)
        val parity = normalizeWeekParity(weekParity)
        val error = when {
            name.isEmpty() -> "这条占用是什么事,写两个字就行(比如 上课)"
            from == null || to == null -> "时间按 8:00 或 08:00 这样填"
            from >= to -> "结束时间要晚于开始时间"
            s.commitments.size >= MAX_COMMITMENTS -> "固定占用最多 $MAX_COMMITMENTS 条"
            s.commitments.any {
                it.weekday == weekday && it.start == from && it.end == to && it.label == name
                    && normalizeWeekParity(it.weekParity) == parity
            } -> "这条已经记下了"
            else -> null
        }
        if (error != null) {
            _ui.update { it.copy(message = error, messageIsError = true) }
            return false
        }
        _ui.update {
            it.copy(
                commitments = it.commitments + BriefCommitmentDto(
                    weekday = weekday,
                    start = from!!,
                    end = to!!,
                    label = name,
                    weekParity = parity
                ),
                message = "",
                messageIsError = false
            )
        }
        return true
    }

    /** 单双周要靠校历第 1 周才能落到具体日期;非法输入提示格式并保留原值,留空才清空锚点 */
    fun setTermWeekOneStart(raw: String) {
        val normalized = normalizeTermAnchor(raw)
        _ui.update {
            if (raw.isNotBlank() && normalized.isEmpty()) {
                it.copy(message = "校历第 1 周要写成 2026-09-07 这样(年月日全都要)", messageIsError = true)
            } else {
                it.copy(termWeekOneStart = normalized, message = "", messageIsError = false)
            }
        }
    }

    /** 占用列表上点单双周标记时轮换:每周 → 单周 → 双周 → 每周 */
    fun cycleCommitmentParity(index: Int) {
        _ui.update { s ->
            if (index !in s.commitments.indices) return@update s
            val current = normalizeWeekParity(s.commitments[index].weekParity)
            val next = when (current) {
                null -> "odd"
                "odd" -> "even"
                else -> null
            }
            val updated = s.commitments.toMutableList().also {
                it[index] = it[index].copy(weekParity = next)
            }
            s.copy(commitments = updated)
        }
    }

    /**
     * 课表截图 → 每周固定占用。
     *
     * 识图是可选路径:用户没课表、或者图太糊,都能跳过手动补。
     * 识别结果只往 [OnboardingUiState.commitments] 里加,不直接落库——
     * 落库要等用户看到列表、把认错的那几条删掉之后,随问卷一起提交。
     */
    fun parseTimetable(uri: Uri) {
        if (_ui.value.timetableBusy) return
        _ui.update {
            it.copy(timetableBusy = true, timetableNotice = "正在认这张课表,可能要十几秒…", timetableNoticeIsError = false)
        }
        viewModelScope.launch {
            val payload = runCatching { compressToBase64(uri) }.getOrNull()
            if (payload == null) {
                _ui.update {
                    it.copy(
                        timetableBusy = false,
                        timetableNotice = "这张图读不出来。换一张相册里的课表截图,或者干脆手动补几条",
                        timetableNoticeIsError = true
                    )
                }
                return@launch
            }
            runCatching { ApiClient.aiApi().parseTimetable(TimetableReq(image = payload, mimeType = "image/jpeg")) }
                .fold({ resp ->
                    _ui.update { s ->
                        val merged = (s.commitments + resp.fixedCommitments)
                            .distinctBy { "${it.weekday}-${it.start}-${it.end}-${it.label}-${normalizeWeekParity(it.weekParity)}" }
                            .take(MAX_COMMITMENTS)
                        s.copy(
                            commitments = merged,
                            timetableBusy = false,
                            timetableNotice = buildString {
                                append(resp.summary.ifBlank { "认到 ${resp.fixedCommitments.size} 段固定占用" })
                                if (resp.warnings.isNotEmpty()) {
                                    append("\n有几处没看清,自己核对一下:")
                                    append(resp.warnings.joinToString("；"))
                                }
                            },
                            timetableNoticeIsError = false
                        )
                    }
                }, { e ->
                    if (e.planServerError()?.isQuotaExhausted() == true) {
                        _ui.update { it.copy(timetableBusy = false, quotaExhausted = true) }
                        return@fold
                    }
                    val http = e as? retrofit2.HttpException
                    val notice = when {
                        http?.code() == 503 -> "服务端还没配认课表的模型,先手动把占用补上就行"
                        else -> "课表没认出来(${e.apiErrorMessage()})。手动补几条,或者先跳过"
                    }
                    _ui.update { it.copy(timetableBusy = false, timetableNotice = notice, timetableNoticeIsError = true) }
                })
        }
    }

    fun clearTimetableNotice() {
        if (_ui.value.timetableNotice.isNotEmpty()) {
            _ui.update { it.copy(timetableNotice = "", timetableNoticeIsError = false) }
        }
    }

    fun dismissQuotaDialog() { _ui.update { it.copy(quotaExhausted = false) } }

    // ---------------- 校验 ----------------

    /**
     * 客户端先按服务端同一套规则挡一遍。
     * 不是为了替服务端把关,而是为了让人在自己填的那一页就看到问题,
     * 而不是点了提交、转了三秒圈、再被告知"日期格式错误"。
     */
    private fun validate(s: OnboardingUiState, step: Int): String? {
        if (s.targetType !in TARGET_TYPES) return "先选一个备考目标吧"
        if (step >= 1) {
            validateSubjectStep(s.targetType, s.kaoyanSubjects, s.examSubjects)?.let { return it }
        }
        if (step >= 2) {
            if (s.studyWindows.isEmpty()) return "至少选一个你真能固定下来的时段,哪怕只有「晚上」"
            if (s.weakSubjects.isEmpty()) return "挑一门最想补的科目,后面对它的排课会多一些"
            if (s.weakSubjects.size > 6) return "薄弱科目最多 6 门,先抓最要紧的几门"
            if (s.foundation !in FOUNDATION_LEVELS) return "选一下你现在的基础情况"
        }
        if (step >= 3) {
            if (s.availability.isEmpty()) return "七天里至少给一天加一段空闲时段,点那天的「+」就行"
        }
        validateExamDate(s.examDate)?.let { return it }
        return validateCheckpointDate(s.targetType, s.examDate, s.checkpointExamDate)
    }

    private fun validateExamDate(raw: String): String? {
        val text = raw.trim()
        if (text.isEmpty()) return "考试日期还没填,按 2026-12-19 这样写就行"
        val date = try {
            LocalDate.parse(text)
        } catch (e: DateTimeParseException) {
            return "考试日期要写成 2026-12-19 这样的格式(年月日全都要)"
        }
        val today = LocalDate.now()
        if (!date.isAfter(today)) return "考试日期得晚于今天,至少给自己留一天"
        if (date.toEpochDay() - today.toEpochDay() > 365L * 3) return "这个日期有点远,先填三年以内的目标"
        return null
    }

    // ---------------- 载荷与图片 ----------------

    /** 课表 → 服务端要的按星期窗口表;一天都没加窗口的星期不出现在载荷里 */
    private fun availabilityPayload(grid: Map<Int, List<TimeWindow>>): List<BriefAvailabilityDto> =
        (1..7).mapNotNull { weekday ->
            val windows = grid[weekday].orEmpty()
                .map { BriefWindowDto(start = it.start, end = it.end) }
            if (windows.isEmpty()) null else BriefAvailabilityDto(weekday = weekday, windows = windows)
        }

    /**
     * 把相册里的图压成能上传的 base64。
     *
     * 为什么要自己压:课表截图动辄好几 MB,服务端 JSON 上限 8mb,原图直传十有八九被拒;
     * 缩到最长边 1600、按 JPEG 82 编码后通常只剩几百 KB,课表上的字照样认得出。
     */
    private fun compressToBase64(uri: Uri): String? =
        compressImageToBase64(getApplication(), uri, TIMETABLE_MAX_SIDE, 82)
}

/**
 * 法考客观题日的纯校验(供表单与单测)。
 *
 * 返回 null 表示通过。只有法考需要第二次考试日期,其余目标一律放行;
 * 允许留空 —— 客观题日是可选信息,旧档案和只关心主观题的考生都不受影响。
 * 填了就必须是一个真实日期,且晚于今天、早于主观题日 ——
 * 与服务端 profileInputSchema 的 superRefine 同一套规则。
 */
internal fun validateCheckpointDate(targetType: String, examDate: String, checkpoint: String): String? {
    if (targetType != CHECKPOINT_TARGET_TYPE || checkpoint.isBlank()) return null
    val exam = runCatching { LocalDate.parse(examDate.trim()) }.getOrNull()
        ?: return "主观题日期格式不正确"
    val cp = runCatching { LocalDate.parse(checkpoint.trim()) }.getOrNull()
        ?: return "客观题日期格式不正确"
    if (!cp.isAfter(LocalDate.now())) return "客观题日期需要晚于今天"
    if (!cp.isBefore(exam)) return "客观题日期必须早于主观题日期"
    return null
}

/** 把落库的钟点窗口翻回编辑器列表;逐条原样还原(课表支持任意 HH:mm,不再丢弃预设之外的窗口) */
internal fun briefToGrid(availability: List<BriefAvailabilityDto>): Map<Int, List<TimeWindow>> =
    availability.mapNotNull { slot ->
        val windows = slot.windows
            .mapNotNull { w ->
                val start = normalizeClock(w.start) ?: return@mapNotNull null
                val end = normalizeClock(w.end) ?: return@mapNotNull null
                if (start < end) TimeWindow(start, end) else null
            }
            .sortedBy { it.start }
        if (windows.isEmpty()) null else slot.weekday to windows
    }.toMap()

/** "8:00" / "08:00" / "8：00" → "08:00";认不出来给 null */
internal fun normalizeClock(raw: String): String? {
    val match = Regex("^(\\d{1,2})[:：](\\d{2})$").find(raw.trim()) ?: return null
    val hour = match.groupValues[1].toIntOrNull() ?: return null
    val minute = match.groupValues[2].toIntOrNull() ?: return null
    if (hour !in 0..23 || minute !in 0..59) return null
    return "%02d:%02d".format(hour, minute)
}

/**
 * 考研初试在 12 月下旬,先替用户填一个最可能的日期。
 * 只是个起点:拖着日期选择器改两下,比从空白开始敲 10 个字符轻松得多。
 */
internal fun suggestedExamDate(targetType: String): String {
    if (targetType != "考研") return ""
    val today = LocalDate.now()
    val thisYear = LocalDate.of(today.year, 12, 20)
    return (if (thisYear.isAfter(today)) thisYear else LocalDate.of(today.year + 1, 12, 20)).toString()
}
