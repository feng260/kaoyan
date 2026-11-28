package com.yanzhong.app.ui.theme

import androidx.compose.ui.graphics.Color

// 科目色(PRD 4.1):贯穿任务标签、专注环、图表
val MathColor = Color(0xFF5865F2)
val SubjectCsColor = Color(0xFF18A999)
val EnglishColor = Color(0xFFFF8A5C)
val PoliticsColor = Color(0xFFE8618C)

// 预警色(PRD 6.4):30 天琥珀 / 10 天红
val WarnAmber = Color(0xFFB8860B)
val WarnAmberContainer = Color(0xFFFFF3D6)
val WarnRed = Color(0xFFD32F2F)
val WarnRedContainer = Color(0xFFFFDAD6)
val WarnAmberContent = Color(0xFF5C4400)
val WarnRedContent = Color(0xFF5A0F0F)

// 中性标签色:未匹配学科时的默认彩点/标签色
val NeutralTagColor = Color(0xFF64748B)

// 品牌色:低饱和靛蓝系
val BrandPrimary = Color(0xFF57508E)
val BrandPrimaryDark = Color(0xFFB9B4D6)
val BrandContainer = Color(0xFFEAE8F5)
val BrandContainerDark = Color(0xFF393754)

/** 品牌深靛 → 雾紫:用于目标、专注与成就等核心视觉 */
val BrandGradientStart = Color(0xFF323554)
val BrandGradientEnd = Color(0xFF7269A2)
val BrandGradient = listOf(BrandGradientStart, BrandGradientEnd)

/** 珊瑚行动渐变:白字 ≥ 4.7:1;深色模式降一档但保持对比度 */
val CtaStart = Color(0xFFD9482E)
val CtaEnd = Color(0xFFB3321F)
val CtaStartDark = Color(0xFFB3321F)
val CtaEndDark = Color(0xFF8F2717)

// 深色模式底色:低亮靛紫,非纯黑
val DarkBackground = Color(0xFF12131F)
val DarkSurface = Color(0xFF1B1C2C)
val DarkSurfaceVariant = Color(0xFF252638)
val DarkOutline = Color(0xFF383A50)

val TomatoOrange = Color(0xFFFF7043)
val SuccessGreen = Color(0xFF2E9E5B)
// 浅色主题下的成功态文字色:白底约 6.3:1,12% 绿色底上约 5.4:1
val SuccessContentGreen = Color(0xFF1B6E3D)
// 深色主题下的成功态文字色:成功绿提亮,12% 绿色底上约 7.9:1
val SuccessContentGreenDark = Color(0xFF6BD69B)

// ---- 功能卡色板(参考番茄ToDo 一功能一色)----
// 薄荷绿:放松 / 小憩类功能
val MintGreen = Color(0xFF00B8A9)
// 珊瑚红:立即行动 / 番茄专注类
val CoralRed = Color(0xFFFF7059)

// ---- 参考计划(468 天全程作战计划)设计语言 ----
val PlanAccent = Color(0xFF4F46E5)   // --accent 靛蓝
val PlanAccent2 = Color(0xFF7C3AED)  // --accent2 紫
