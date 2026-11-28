package com.yanzhong.app.ui.theme

import androidx.compose.animation.core.CubicBezierEasing

/** 全局动效节奏：操作反馈快、状态切换稳、环境动画慢。 */
object AppMotion {
    const val Press = 120
    const val Tab = 180
    const val State = 240
    const val Progress = 300
    const val Page = 360
    const val Ambient = 2800

    val EnterEasing = CubicBezierEasing(0.16f, 1f, 0.3f, 1f)
    val StateEasing = CubicBezierEasing(0.25f, 1f, 0.5f, 1f)
}
