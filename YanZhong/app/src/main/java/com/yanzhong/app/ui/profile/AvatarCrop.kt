package com.yanzhong.app.ui.profile

import android.graphics.Bitmap
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.yanzhong.app.ui.theme.TextAction
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt

/**
 * 圆形裁剪的取景数学:纯函数便于 JVM 单测;坐标都是像素。
 * 取景方式为 cover —— 源图最短边至少盖满取景框,平移永远不露出空边。
 */

data class AvatarCropRect(val x: Int, val y: Int, val size: Int)

/** 缩放下限 1(恰好盖满),上限 4。 */
const val AVATAR_CROP_MAX_ZOOM = 4f

fun avatarBaseScale(imageW: Int, imageH: Int, viewport: Float): Float =
    maxOf(viewport / imageW, viewport / imageH)

/** 把平移钳在「图像始终盖满取景框」的范围内。 */
fun clampAvatarPan(
    imageW: Int, imageH: Int, viewport: Float, zoom: Float, panX: Float, panY: Float
): Pair<Float, Float> {
    val scale = avatarBaseScale(imageW, imageH, viewport) * zoom
    val maxX = ((imageW * scale - viewport) / 2f).coerceAtLeast(0f)
    val maxY = ((imageH * scale - viewport) / 2f).coerceAtLeast(0f)
    return panX.coerceIn(-maxX, maxX) to panY.coerceIn(-maxY, maxY)
}

/** 取景框对应的源图像素方形区域;结果保证落在图内。 */
fun avatarCropRect(
    imageW: Int, imageH: Int, viewport: Float, zoom: Float, panX: Float, panY: Float
): AvatarCropRect {
    val z = zoom.coerceIn(1f, AVATAR_CROP_MAX_ZOOM)
    val scale = avatarBaseScale(imageW, imageH, viewport) * z
    val (px, py) = clampAvatarPan(imageW, imageH, viewport, z, panX, panY)
    val left = (viewport - imageW * scale) / 2f + px
    val top = (viewport - imageH * scale) / 2f + py
    val size = (viewport / scale).roundToInt().coerceIn(1, minOf(imageW, imageH))
    val x = ((0f - left) / scale).roundToInt().coerceIn(0, imageW - size)
    val y = ((0f - top) / scale).roundToInt().coerceIn(0, imageH - size)
    return AvatarCropRect(x, y, size)
}

/**
 * 全屏圆形裁剪页:拖动平移、双指缩放,「完成」回调 512px 方图。
 * 与微信/QQ 的换头像流程一致 —— 先选图再裁剪,确认后回到资料页即时预览。
 */
@Composable
fun AvatarCropDialog(source: Bitmap, onCancel: () -> Unit, onConfirm: (Bitmap) -> Unit) {
    var zoom by remember { mutableFloatStateOf(1f) }
    var panX by remember { mutableFloatStateOf(0f) }
    var panY by remember { mutableFloatStateOf(0f) }
    var viewport by remember { mutableFloatStateOf(0f) }
    var working by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val sourceImage = remember(source) { source.asImageBitmap() }

    fun confirm() {
        if (working || viewport <= 0f) return
        working = true
        failed = false
        val rect = avatarCropRect(source.width, source.height, viewport, zoom, panX, panY)
        scope.launch {
            val cropped = withContext(Dispatchers.Default) {
                runCatching {
                    val part = Bitmap.createBitmap(source, rect.x, rect.y, rect.size, rect.size)
                    if (part.width > 512) {
                        Bitmap.createScaledBitmap(part, 512, 512, true).also { if (it !== part) part.recycle() }
                    } else part
                }.getOrNull()
            }
            working = false
            if (cropped != null) onConfirm(cropped) else failed = true
        }
    }

    Dialog(
        onDismissRequest = onCancel,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)
    ) {
        Surface(Modifier.fillMaxSize(), color = Color.Black) {
            Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    TextAction(text = "取消", onClick = onCancel)
                    Text(
                        "裁剪头像",
                        color = Color.White,
                        style = MaterialTheme.typography.titleMedium,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.weight(1f)
                    )
                    TextAction(text = "完成", onClick = ::confirm, enabled = !working)
                }
                Box(
                    Modifier.weight(1f).fillMaxWidth().padding(horizontal = 20.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Box(Modifier.fillMaxWidth().aspectRatio(1f).clipToBounds()) {
                        Image(
                            bitmap = sourceImage,
                            contentDescription = null,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier
                                .fillMaxSize()
                                .onSizeChanged { viewport = it.width.toFloat() }
                                .graphicsLayer {
                                    scaleX = zoom
                                    scaleY = zoom
                                    translationX = panX
                                    translationY = panY
                                }
                        )
                        Canvas(
                            Modifier.fillMaxSize().pointerInput(source.width, source.height) {
                                detectTransformGestures { centroid, panChange, zoomChange, _ ->
                                    val v = viewport
                                    if (v <= 0f) return@detectTransformGestures
                                    val newZoom = (zoom * zoomChange).coerceIn(1f, AVATAR_CROP_MAX_ZOOM)
                                    // 围绕手势中心缩放:先换算出中心下的源内容坐标,再按新缩放反推平移
                                    val center = Offset(v / 2f, v / 2f)
                                    val content = (centroid - center - Offset(panX, panY)) / zoom
                                    val target = centroid - center - content * newZoom + panChange
                                    val (cx, cy) = clampAvatarPan(source.width, source.height, v, newZoom, target.x, target.y)
                                    zoom = newZoom
                                    panX = cx
                                    panY = cy
                                }
                            }
                        ) {
                            val radius = size.minDimension / 2f
                            val scrim = Path().apply {
                                fillType = PathFillType.EvenOdd
                                addRect(Rect(Offset.Zero, size))
                                addOval(Rect(center - Offset(radius, radius), center + Offset(radius, radius)))
                            }
                            drawPath(scrim, Color.Black.copy(alpha = 0.55f))
                            drawCircle(
                                Color.White.copy(alpha = 0.85f),
                                radius = radius - 0.5.dp.toPx(),
                                style = Stroke(width = 1.dp.toPx())
                            )
                        }
                    }
                }
                Text(
                    if (failed) "裁剪失败，换一张试试" else "双指缩放，拖动调整画面",
                    color = if (failed) Color(0xFFFF8A80) else Color.White.copy(alpha = 0.6f),
                    style = MaterialTheme.typography.bodySmall,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth().padding(vertical = 16.dp)
                )
            }
        }
    }
}
