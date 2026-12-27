package com.yanzhong.app.ui.nav

import android.net.Uri
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.yanzhong.app.YanZhongApp
import com.yanzhong.app.timer.Phase
import com.yanzhong.app.ui.focus.FocusScreen
import com.yanzhong.app.ui.guide.GuideAnchor
import com.yanzhong.app.ui.guide.GuideAnchors
import com.yanzhong.app.ui.guide.GuideController
import com.yanzhong.app.ui.guide.GuideHost
import com.yanzhong.app.ui.guide.LocalGuideController
import com.yanzhong.app.ui.guide.LocalGuideTargets
import com.yanzhong.app.ui.home.HomeScreen
import com.yanzhong.app.ui.mine.MineScreen
import com.yanzhong.app.ui.plan.PlanScreen
import com.yanzhong.app.ui.stats.StatsScreen
import com.yanzhong.app.ui.theme.AppIcons
import com.yanzhong.app.ui.theme.AppMotion
import com.yanzhong.app.ui.theme.appScreenBrush
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import java.util.Locale

object Routes {
    const val HOME = "home"
    const val PLAN = "plan"
    const val FOCUS = "focus"
    const val STATS = "stats"
    const val MINE = "mine"
    const val SUPERMODE = "supermode"
    const val APP_PICKER = "apppicker/{subjectId}"
    /** 账号子页:登录/注册、多设备管理、退出与注销 */
    const val ACCOUNT = "account"
    /** 编辑个人资料子页:头像、昵称、签名、性别、生日 */
    const val EDIT_PROFILE = "edit_profile"
    /** AI 设置子页:额度卡片、自带 API Key */
    const val AI_SETTINGS = "ai_settings"
    /** 获取 API Key 指引子页:选平台 + 通用步骤 + 分厂商步骤 + 常见问题;focus 可直达某家厂商 / FAQ */
    const val API_KEY_GUIDE = "api_key_guide?focus={focus}"

    /** focus 只传 choose / faq / 厂商 id(deepseek 等),拼接后由 AppNav 解析 */
    fun apiKeyGuide(focus: String = ""): String =
        if (focus.isBlank()) "api_key_guide" else "api_key_guide?focus=${Uri.encode(focus)}"
    /**
     * 制定/调整备考档案页。
     *
     * 两种入口都只保存档案，随后进入面谈；profileOnly 表示来自面谈补档案。
     */
    const val PLAN_SETUP = "plan_setup?profileOnly={profileOnly}"
    /**
     * AI 备考面谈页:聊几轮问清情况,再据此排全程计划。
     *
     * mode 由入口在导航时写进路由:"build"=制定/重新生成,"adjust"=行程小助手,空=由面谈页自行判断。
     * prefill 是首页体检卡带过去的一句话调整描述(空串表示不预填输入框)。
     * 用路由参数而不是 savedStateHandle:后者要在 navigate() 之后回写 currentBackStackEntry,
     * 时机不受控,写不进去就会退化成「有生效计划就猜成行程小助手」。
     */
    const val PLAN_INTERVIEW = "plan_interview?mode={mode}&prefill={prefill}"
    /** 计划制定方式选择：AI 定制 vs 内置风格模板（无 AI） */
    const val PLAN_METHOD = "plan_method?targetType={targetType}"
    /** 模板生成与调整页（与 AI 面谈页完全隔离） */
    const val PLAN_TEMPLATE = "plan_template?targetType={targetType}&mode={mode}"

    fun planMethod(targetType: String = ""): String =
        if (targetType.isBlank()) "plan_method" else "plan_method?targetType=${Uri.encode(targetType)}"

    fun planTemplate(targetType: String = "", mode: String = ""): String =
        "plan_template?targetType=${Uri.encode(targetType)}&mode=${Uri.encode(mode)}"
    /** 全程规划长文档页:AI 排出的 8 章文档,按参考计划的样子分段渲染 */
    const val PLAN_DOCUMENT = "plan_document"
    /** 历史计划页:按版本回看已归档的旧计划(只读) */
    const val PLAN_HISTORY = "plan_history"
    /** 只有草稿确认生效后才通知计划页刷新。 */
    const val EXTRA_PLAN_SETUP_DONE = "plan_setup_done"
    const val EXTRA_PLAN_PROFILE_SAVED = "plan_profile_saved"

    /** 应用白名单选择页:subjectId=-1 为全局,其余为科目定制 */
    fun appPicker(subjectId: Long) = "apppicker/$subjectId"

    /** 备考档案页的具体去向;必须用这个函数而不是直接拼 PLAN_SETUP,否则查询参数会被当成路径 */
    fun planSetup(profileOnly: Boolean = false) = "plan_setup?profileOnly=$profileOnly"

    /** 面谈页的具体去向;mode 为空表示不指定,由面谈页按「有没有生效计划」自行判断 */
    fun planInterview(mode: String = "", prefill: String = "") =
        "plan_interview?mode=$mode&prefill=${Uri.encode(prefill)}"
}

private data class TabSpec(
    val route: String,
    val label: String,
    val icon: ImageVector
)

@Composable
fun YanZhongAppRoot(startDestination: String = Routes.HOME) {
    val navController = rememberNavController()
    val app = androidx.compose.ui.platform.LocalContext.current.applicationContext as YanZhongApp
    // 首次分页引导:已看页来自本机 DataStore;结束(跳过/看完)即回写
    val seenPages by remember {
        app.settingsRepo.guideSeenPages
    }.collectAsStateWithLifecycle(initialValue = emptySet())
    val guideController = remember {
        GuideController { page ->
            app.appScope.launch { app.settingsRepo.markGuideSeen(page.key) }
        }
    }
    // 只订阅低频的 isRunning:remainingMs 每秒变化,若在根部收集整包状态会引发整树每秒重组
    val timerRunning by remember {
        app.engine.state.map { it.isRunning }.distinctUntilChanged()
    }.collectAsState(initial = false)
    val tablet = com.yanzhong.app.ui.theme.isTablet()
    // 深层页(学霸模式/白名单选择)隐藏导航,防止误触 tab 丢弃未保存勾选
    val backStack by navController.currentBackStackEntryAsState()
    val currentRoute = backStack?.destination?.route
    val deepPage = currentRoute == Routes.SUPERMODE || currentRoute == Routes.ACCOUNT ||
        currentRoute == Routes.EDIT_PROFILE || currentRoute == Routes.AI_SETTINGS ||
        currentRoute == Routes.API_KEY_GUIDE ||
        currentRoute == Routes.PLAN_SETUP || currentRoute == Routes.PLAN_HISTORY ||
        currentRoute == Routes.PLAN_INTERVIEW || currentRoute == Routes.PLAN_DOCUMENT ||
        currentRoute == Routes.PLAN_METHOD || currentRoute == Routes.PLAN_TEMPLATE ||
        currentRoute?.startsWith("apppicker") == true
    val showNav = !deepPage && !(currentRoute == Routes.FOCUS && timerRunning)

    CompositionLocalProvider(
        LocalGuideController provides guideController,
        LocalGuideTargets provides guideController.targets
    ) {
        Box(Modifier.fillMaxSize().background(appScreenBrush())) {
            Row(Modifier.fillMaxSize()) {
                // 平板:左侧导航栏(Material 适配规范);手机:底部导航栏
                if (tablet && showNav) {
                    YanZhongNavRail(navController)
                }
                Scaffold(
                    containerColor = Color.Transparent,
                    contentColor = MaterialTheme.colorScheme.onBackground,
                    bottomBar = {
                        if (!tablet && showNav) {
                            YanZhongBottomBar(navController)
                        }
                    }
                ) { padding ->
                    Box(Modifier.fillMaxSize()) {
                        NavHost(
                            navController = navController,
                            startDestination = startDestination,
                            modifier = Modifier.fillMaxSize(),
                            // 深层页转场:淡入 + 轻微横向位移,方向感来自位移而非整屏横滑。
                            // 时长压在 250ms 内,Compose 会自动尊重系统的动画缩放设置。
                            // 专注运行中(timerRunning)会令底部导航隐藏 / Scaffold 高度突变,
                            // 那种情况下横向位移会和高度变化叠加成一次跳动,所以强制退化为纯淡入。
                            enterTransition = {
                                if (timerRunning) fadeIn(tween(AppMotion.Tab))
                                else fadeIn(tween(AppMotion.Tab)) +
                                    slideInHorizontally(tween(AppMotion.State, easing = AppMotion.EnterEasing)) { it / 12 }
                            },
                            exitTransition = { fadeOut(tween(120)) },
                            popEnterTransition = { fadeIn(tween(AppMotion.Tab)) },
                            popExitTransition = {
                                if (timerRunning) fadeOut(tween(AppMotion.Tab))
                                else fadeOut(tween(AppMotion.Tab)) +
                                    slideOutHorizontally(tween(AppMotion.State, easing = AppMotion.EnterEasing)) { it / 12 }
                            }
                        ) {
                            // 5 个 tab 之间只做淡入淡出:横滑会让人误以为它们是左右相邻的页面
                            composable(Routes.HOME, enterTransition = { fadeIn(tween(AppMotion.Tab)) },
                                exitTransition = { fadeOut(tween(AppMotion.Press)) }) {
                                HomeScreen(padding, navController)
                            }
                            composable(Routes.PLAN, enterTransition = { fadeIn(tween(AppMotion.Tab)) },
                                exitTransition = { fadeOut(tween(AppMotion.Press)) }) {
                                PlanScreen(padding, navController)
                            }
                            composable(Routes.FOCUS, enterTransition = { fadeIn(tween(AppMotion.Tab)) },
                                exitTransition = { fadeOut(tween(AppMotion.Press)) }) {
                                FocusScreen(padding)
                            }
                            composable(Routes.STATS, enterTransition = { fadeIn(tween(AppMotion.Tab)) },
                                exitTransition = { fadeOut(tween(AppMotion.Press)) }) {
                                StatsScreen(padding)
                            }
                            composable(Routes.MINE, enterTransition = { fadeIn(tween(AppMotion.Tab)) },
                                exitTransition = { fadeOut(tween(AppMotion.Press)) }) {
                                MineScreen(padding, navController)
                            }
                            composable(Routes.SUPERMODE) {
                                com.yanzhong.app.ui.supermode.SuperModeScreen(padding, navController)
                            }
                            composable(Routes.ACCOUNT) {
                                com.yanzhong.app.ui.account.AccountScreen(padding, navController)
                            }
                            composable(Routes.EDIT_PROFILE) {
                                com.yanzhong.app.ui.profile.EditProfileScreen(padding, navController)
                            }
                            composable(Routes.AI_SETTINGS) {
                                com.yanzhong.app.ui.ai.AiSettingsScreen(padding, navController)
                            }
                            composable(
                                Routes.API_KEY_GUIDE,
                                arguments = listOf(
                                    androidx.navigation.navArgument("focus") {
                                        type = androidx.navigation.NavType.StringType
                                        defaultValue = ""
                                    }
                                )
                            ) { entry ->
                                com.yanzhong.app.ui.ai.ApiKeyGuideScreen(
                                    padding,
                                    navController,
                                    focus = entry.arguments?.getString("focus").orEmpty()
                                )
                            }
                            composable(
                                Routes.PLAN_SETUP,
                                arguments = listOf(
                                    androidx.navigation.navArgument("profileOnly") {
                                        type = androidx.navigation.NavType.BoolType
                                        defaultValue = false
                                    }
                                )
                            ) { entry ->
                                com.yanzhong.app.ui.plan.PlanSetupScreen(
                                    padding,
                                    navController,
                                    profileOnly = entry.arguments?.getBoolean("profileOnly") ?: false
                                )
                            }
                            composable(
                                Routes.PLAN_INTERVIEW,
                                arguments = listOf(
                                    androidx.navigation.navArgument("mode") {
                                        type = androidx.navigation.NavType.StringType
                                        defaultValue = ""
                                    },
                                    androidx.navigation.navArgument("prefill") {
                                        type = androidx.navigation.NavType.StringType
                                        defaultValue = ""
                                    }
                                )
                            ) { entry ->
                                com.yanzhong.app.ui.plan.PlanInterviewScreen(
                                    padding,
                                    navController,
                                    mode = entry.arguments?.getString("mode").orEmpty(),
                                    prefill = entry.arguments?.getString("prefill").orEmpty()
                                )
                            }
                            composable(
                                Routes.PLAN_METHOD,
                                arguments = listOf(
                                    androidx.navigation.navArgument("targetType") {
                                        type = androidx.navigation.NavType.StringType
                                        defaultValue = ""
                                    }
                                )
                            ) { entry ->
                                com.yanzhong.app.ui.plan.GenerateMethodScreen(
                                    padding,
                                    navController,
                                    targetType = entry.arguments?.getString("targetType").orEmpty(),
                                )
                            }
                            composable(
                                Routes.PLAN_TEMPLATE,
                                arguments = listOf(
                                    androidx.navigation.navArgument("targetType") {
                                        type = androidx.navigation.NavType.StringType
                                        defaultValue = ""
                                    },
                                    androidx.navigation.navArgument("mode") {
                                        type = androidx.navigation.NavType.StringType
                                        defaultValue = ""
                                    }
                                )
                            ) { entry ->
                                com.yanzhong.app.ui.plan.TemplatePlanScreen(
                                    padding,
                                    navController,
                                    initialTargetType = entry.arguments?.getString("targetType").orEmpty(),
                                    initialMode = entry.arguments?.getString("mode").orEmpty(),
                                )
                            }
                            composable(Routes.PLAN_DOCUMENT) {
                                com.yanzhong.app.ui.plan.PlanDocumentScreen(padding, navController)
                            }
                            composable(Routes.PLAN_HISTORY) {
                                com.yanzhong.app.ui.plan.PlanHistoryScreen(padding, navController)
                            }
                            composable(
                                Routes.APP_PICKER,
                                arguments = listOf(
                                    androidx.navigation.navArgument("subjectId") {
                                        type = androidx.navigation.NavType.LongType
                                    }
                                )
                            ) { entry ->
                                com.yanzhong.app.ui.supermode.AppPickerScreen(
                                    padding,
                                    navController,
                                    entry.arguments?.getLong("subjectId") ?: -1L
                                )
                            }
                        }
                    }
                }
            }

            // 深层页(导航栏已隐藏):右下角悬浮迷你倒计时,点击回到专注屏
            if (timerRunning && deepPage) {
                RunningTimerPill(
                    navController,
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .padding(20.dp)
                )
            }

            GuideHost(
                controller = guideController,
                currentRoute = currentRoute,
                deepPage = deepPage,
                seenPages = seenPages
            )
        }
    }
}

/** 专注运行中的悬浮迷你倒计时:导航栏隐藏期间的全局返回专注入口;内部订阅引擎状态,秒级重组仅限本组件 */
@Composable
private fun RunningTimerPill(navController: NavHostController, modifier: Modifier = Modifier) {
    val app = androidx.compose.ui.platform.LocalContext.current.applicationContext as YanZhongApp
    val timer by app.engine.state.collectAsState()
    if (!timer.isRunning) return
    val prefix = when (timer.phase) {
        Phase.PAUSED -> "已暂停 "
        Phase.SHORT_BREAK, Phase.LONG_BREAK -> "休息 "
        else -> ""
    }
    Surface(
        onClick = { navController.navigate(Routes.FOCUS) { launchSingleTop = true } },
        shape = RoundedCornerShape(999.dp),
        color = MaterialTheme.colorScheme.primary,
        contentColor = MaterialTheme.colorScheme.onPrimary,
        shadowElevation = 6.dp,
        modifier = modifier
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)
        ) {
            Icon(
                AppIcons.TabFocus,
                contentDescription = "返回专注",
                modifier = Modifier.size(18.dp)
            )
            Spacer(Modifier.width(8.dp))
            Text(
                prefix + formatPillTime(timer.remainingMs),
                style = MaterialTheme.typography.labelLarge
            )
        }
    }
}

/** 毫秒 → "mm:ss"(超 1 小时为 "h:mm:ss") */
private fun formatPillTime(ms: Long): String {
    val totalSec = ms / 1000
    val h = totalSec / 3600
    val m = (totalSec % 3600) / 60
    val s = totalSec % 60
    return if (h > 0) String.format(Locale.US, "%d:%02d:%02d", h, m, s)
    else String.format(Locale.US, "%02d:%02d", m, s)
}

/** 平板左侧导航栏:顶部专注 FAB + 四个页签(专注入口由 FAB 承担;专注运行时整栏隐藏) */
@Composable
private fun YanZhongNavRail(navController: NavHostController) {
    val tabs = listOf(
        TabSpec(Routes.HOME, "今日", AppIcons.TabToday),
        TabSpec(Routes.PLAN, "计划", AppIcons.TabPlan),
        TabSpec(Routes.STATS, "统计", AppIcons.TabStats),
        TabSpec(Routes.MINE, "我的", AppIcons.TabMine)
    )
    val backStack by navController.currentBackStackEntryAsState()
    val currentRoute = backStack?.destination?.route

    GuideAnchor(GuideAnchors.NAV_BAR) {
        NavigationRail(
            containerColor = MaterialTheme.colorScheme.surface,
            header = {
                FocusFab(navController, Modifier.padding(top = 8.dp))
            }
        ) {
            tabs.forEach { tab ->
                NavigationRailItem(
                    selected = currentRoute == tab.route,
                    onClick = { navigateTab(navController, tab.route) },
                    icon = {
                        Icon(
                            tab.icon,
                            contentDescription = tab.label
                        )
                    },
                    label = { Text(tab.label) }
                )
            }
        }
    }
}

@Composable
private fun YanZhongBottomBar(navController: NavHostController) {
    val backStack by navController.currentBackStackEntryAsState()
    val currentRoute = backStack?.destination?.route
    val colors = MaterialTheme.colorScheme
    GuideAnchor(GuideAnchors.NAV_BAR, expandTop = 38.dp) {
        Box(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 18.dp)) {
            Surface(
                color = colors.surface.copy(alpha = 0.97f),
                shape = RoundedCornerShape(22.dp),
                shadowElevation = 12.dp,
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(Modifier.navigationBarsPadding()) {
                    Box(Modifier.fillMaxWidth().height(64.dp), contentAlignment = Alignment.BottomCenter) {
                        Row(Modifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
                            BottomTab(
                                selected = currentRoute == Routes.HOME,
                                label = "今日",
                                icon = AppIcons.TabToday,
                                onClick = { navigateTab(navController, Routes.HOME) },
                                modifier = Modifier.weight(1f)
                            )
                            BottomTab(
                                selected = currentRoute == Routes.PLAN,
                                label = "计划",
                                icon = AppIcons.TabPlan,
                                onClick = { navigateTab(navController, Routes.PLAN) },
                                modifier = Modifier.weight(1f)
                            )
                            Spacer(Modifier.weight(1f))
                            BottomTab(
                                selected = currentRoute == Routes.STATS,
                                label = "统计",
                                icon = AppIcons.TabStats,
                                onClick = { navigateTab(navController, Routes.STATS) },
                                modifier = Modifier.weight(1f)
                            )
                            BottomTab(
                                selected = currentRoute == Routes.MINE,
                                label = "我的",
                                icon = AppIcons.TabMine,
                                onClick = { navigateTab(navController, Routes.MINE) },
                                modifier = Modifier.weight(1f)
                            )
                        }
                        Text(
                            "专注",
                            style = MaterialTheme.typography.labelSmall,
                            color = if (currentRoute == Routes.FOCUS) colors.primary else colors.onSurfaceVariant,
                            modifier = Modifier.padding(bottom = 6.dp)
                        )
                    }
                }
            }
            FocusFab(
                navController = navController,
                modifier = Modifier.align(Alignment.TopCenter).offset(y = (-18).dp)
            )
        }
    }
}

/**
 * 底部页签的导航选项。
 *
 * 非 inclusive 的 `popUpTo(HOME) { saveState = true }` 会把刚弹出的栈登记到 HOME 名下
 * (navigation-runtime executePopOperations 的既定行为),若同一次 navigate 的目标又带
 * restoreState,被弹掉的页面会被立即恢复——首页正是锚点本身,所以回首页必须关掉恢复,
 * 否则退出专注后点「今日」会原地弹回专注页。
 */
internal data class TabNavPlan(
    val popUpToRoute: String,
    val saveState: Boolean,
    val restoreState: Boolean
)

internal fun tabNavPlan(target: String) = TabNavPlan(
    popUpToRoute = Routes.HOME,
    saveState = true,
    restoreState = target != Routes.HOME
)

internal fun navigateTab(navController: NavHostController, route: String) {
    val plan = tabNavPlan(route)
    navController.navigate(route) {
        launchSingleTop = true
        popUpTo(plan.popUpToRoute) { saveState = plan.saveState }
        restoreState = plan.restoreState
    }
}

@Composable
private fun BottomTab(
    selected: Boolean,
    label: String,
    icon: ImageVector,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val color by animateColorAsState(
        targetValue = if (selected) MaterialTheme.colorScheme.primary
        else MaterialTheme.colorScheme.onSurfaceVariant,
        animationSpec = tween(AppMotion.State),
        label = "tab-color"
    )
    val scale by animateFloatAsState(
        targetValue = if (selected) 1.06f else 1f,
        animationSpec = tween(AppMotion.State, easing = AppMotion.StateEasing),
        label = "tab-icon"
    )
    Column(
        modifier = modifier
            .fillMaxHeight()
            .clickable(onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Icon(
            icon,
            contentDescription = label,
            tint = color,
            modifier = Modifier.size(22.dp).scale(scale)
        )
        Spacer(Modifier.height(3.dp))
        Text(label, style = MaterialTheme.typography.labelSmall, color = color)
    }
}

/** 中央 56dp 专注 FAB：计时中显示 mm:ss；切换只做一次淡入淡出，文字每秒更新不触发动画 */
@Composable
private fun FocusFab(navController: NavHostController, modifier: Modifier = Modifier) {
    val app = androidx.compose.ui.platform.LocalContext.current.applicationContext as YanZhongApp
    val timer by app.engine.state.collectAsState()
    AnimatedContent(
        targetState = timer.isRunning,
        transitionSpec = {
            fadeIn(tween(AppMotion.State, easing = AppMotion.EnterEasing)) togetherWith
                fadeOut(tween(AppMotion.Tab))
        },
        label = "focus-fab",
        modifier = modifier
    ) { running ->
        FloatingActionButton(
            onClick = { navigateTab(navController, Routes.FOCUS) },
            shape = RoundedCornerShape(18.dp),
            containerColor = MaterialTheme.colorScheme.primary,
            contentColor = MaterialTheme.colorScheme.onPrimary,
            modifier = Modifier.size(56.dp)
        ) {
            if (running) {
                Text(
                    formatPillTime(timer.remainingMs),
                    style = MaterialTheme.typography.labelSmall,
                    maxLines = 1
                )
            } else {
                Icon(AppIcons.TabFocus, contentDescription = "专注", modifier = Modifier.size(24.dp))
            }
        }
    }
}
