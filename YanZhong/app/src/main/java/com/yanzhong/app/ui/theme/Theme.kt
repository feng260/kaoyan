package com.yanzhong.app.ui.theme

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import com.yanzhong.app.data.prefs.ThemeMode

/** 圆角体系(参考番茄ToDo):卡片大圆角 20dp → 控件 14dp → 标签 8dp */
val AppShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(14.dp),
    large = RoundedCornerShape(20.dp),
    extraLarge = RoundedCornerShape(28.dp)
)

private val LightScheme = lightColorScheme(
    primary = BrandPrimary,
    onPrimary = Color.White,
    primaryContainer = BrandContainer,
    onPrimaryContainer = Color(0xFF2E2C4B),
    secondary = Color(0xFF716E92),
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFEEEEF5),
    onSecondaryContainer = Color(0xFF343247),
    tertiary = Color(0xFF825A7A),
    onTertiary = Color.White,
    tertiaryContainer = Color(0xFFF4E5EF),
    onTertiaryContainer = Color(0xFF442236),
    background = Color(0xFFF8F9FC),
    onBackground = Color(0xFF202238),
    surface = Color.White,
    onSurface = Color(0xFF202238),
    surfaceVariant = Color(0xFFEFF0F6),
    onSurfaceVariant = Color(0xFF707487),
    outline = Color(0xFF9B9DAC),
    error = WarnRed,
    errorContainer = WarnRedContainer,
    onError = Color.White,
    onErrorContainer = WarnRedContent,
    outlineVariant = Color(0xFFE3E4EB),
    inverseSurface = Color(0xFF202238),
    inverseOnSurface = Color(0xFFF2F2F7),
    inversePrimary = BrandPrimaryDark,
    surfaceTint = BrandPrimary,
    scrim = Color(0x52000000)
)

/** 深色:低饱和靛蓝底,非纯灰(PRD 5.4) */
private val DarkScheme = darkColorScheme(
    primary = BrandPrimaryDark,
    onPrimary = Color(0xFF25243B),
    primaryContainer = BrandContainerDark,
    onPrimaryContainer = Color(0xFFF0EEFA),
    secondary = Color(0xFFB8B5CC),
    onSecondary = Color(0xFF2E2C40),
    secondaryContainer = Color(0xFF303145),
    onSecondaryContainer = Color(0xFFE4E2EF),
    tertiary = Color(0xFFE0B7D0),
    onTertiary = Color(0xFF432537),
    tertiaryContainer = Color(0xFF5C3A4E),
    onTertiaryContainer = Color(0xFFF4E5EF),
    background = DarkBackground,
    onBackground = Color(0xFFEDEEF6),
    surface = DarkSurface,
    onSurface = Color(0xFFEDEEF6),
    surfaceVariant = DarkSurfaceVariant,
    onSurfaceVariant = Color(0xFFB2B4C5),
    outline = Color(0xFF85889E),
    error = Color(0xFFFFB4AB),
    errorContainer = Color(0xFF93000A),
    onError = Color(0xFF690005),
    onErrorContainer = Color(0xFFFFDAD6),
    outlineVariant = DarkOutline,
    inverseSurface = Color(0xFFEDEEF6),
    inverseOnSurface = Color(0xFF2A2C3C),
    inversePrimary = BrandPrimary,
    surfaceTint = BrandPrimaryDark,
    scrim = Color(0x8A000000)
)

@Composable
fun YanZhongTheme(
    themeMode: Int = ThemeMode.SYSTEM,
    content: @Composable () -> Unit
) {
    val dark = when (themeMode) {
        ThemeMode.LIGHT -> false
        ThemeMode.DARK -> true
        else -> isSystemInDarkTheme()
    }
    // 系统栏图标跟随「App 内实际主题」,而不是系统深浅。
    // enableEdgeToEdge() 只在启动时按系统 uiMode 定一次色;用户在「我的」里切浅色后,
    // 透明状态栏上的图标仍是白色,浅色背景上几乎看不见。
    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val window = view.context.findActivity()?.window ?: return@SideEffect
            WindowCompat.getInsetsController(window, view).apply {
                isAppearanceLightStatusBars = !dark
                isAppearanceLightNavigationBars = !dark
            }
        }
    }
    MaterialTheme(
        colorScheme = if (dark) DarkScheme else LightScheme,
        typography = AppTypography,
        shapes = AppShapes,
        content = content
    )
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

/**
 * 立即行动类功能卡渐变(珊瑚行动):深色模式自动降一档但仍保持白字对比度。
 * 判定用当前主题背景亮度——跟随系统与手动选择深色两种来源都能覆盖。
 */
@Composable
fun actionCardGradient(): List<Color> {
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    return if (dark) listOf(CtaStartDark, CtaEndDark) else listOf(CtaStart, CtaEnd)
}

/** 主界面环境背景：顶部轻微品牌环境光，向下迅速回落到阅读底色。 */
@Composable
fun appScreenBrush(): Brush {
    val colors = MaterialTheme.colorScheme
    val dark = colors.background.luminance() < 0.5f
    val glow = colors.primaryContainer.copy(alpha = if (dark) 0.5f else 0.62f)
        .compositeOver(colors.background)
    return Brush.verticalGradient(
        colorStops = arrayOf(
            0f to glow,
            0.34f to colors.background,
            1f to colors.background
        )
    )
}

/** 内嵌槽统一底色:图表底、次级块、输入框底色都从这里取 */
@Composable
fun insetSurfaceColor(): Color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)

/** 成功态文字色:浅色主题用深绿、深色主题用提亮绿,12% 绿底上都 ≥4.5:1 */
val successContentColor: Color
    @Composable get() = if (MaterialTheme.colorScheme.background.luminance() < 0.5f) SuccessContentGreenDark else SuccessContentGreen

/** 倒计时预警档位(PRD 6.4):>30 正常 / ≤30 琥珀 / ≤10 红 / ≤3 红+呼吸 */
enum class CountdownAlertLevel { NORMAL, AMBER, RED, CRITICAL }

fun alertLevelOf(daysLeft: Long): CountdownAlertLevel = when {
    daysLeft <= 3 -> CountdownAlertLevel.CRITICAL
    daysLeft <= 10 -> CountdownAlertLevel.RED
    daysLeft <= 30 -> CountdownAlertLevel.AMBER
    else -> CountdownAlertLevel.NORMAL
}
