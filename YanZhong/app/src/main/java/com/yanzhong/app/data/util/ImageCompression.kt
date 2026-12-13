package com.yanzhong.app.data.util

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import android.util.Base64
import androidx.exifinterface.media.ExifInterface
import java.io.ByteArrayOutputStream

/** 相册图 → 缩放 → JPEG → 裸 base64;失败返回 null。课表用 1600/82,头像用 512/85。 */
internal fun compressImageToBase64(context: Context, uri: Uri, maxSide: Int, quality: Int): String? {
    val raw = context.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: return null
    val decoded = BitmapFactory.decodeByteArray(raw, 0, raw.size) ?: return null
    val longest = maxOf(decoded.width, decoded.height)
    val scaled = if (longest <= maxSide) decoded else {
        val ratio = maxSide.toFloat() / longest
        Bitmap.createScaledBitmap(
            decoded,
            (decoded.width * ratio).toInt().coerceAtLeast(1),
            (decoded.height * ratio).toInt().coerceAtLeast(1),
            true
        )
    }
    val out = ByteArrayOutputStream()
    val ok = scaled.compress(Bitmap.CompressFormat.JPEG, quality, out)
    if (scaled !== decoded) scaled.recycle()
    decoded.recycle()
    if (!ok) return null
    return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
}

/**
 * 头像裁剪的源图:先按 bounds 下采样(长边 ≤ maxSide,防大图 OOM),
 * 再按 EXIF 方向转正 —— 相机写出的 JPEG 像素常是横的,方向只记在 EXIF 里。
 */
internal fun decodeBitmapForCrop(context: Context, uri: Uri, maxSide: Int = 2048): Bitmap? {
    val resolver = context.contentResolver
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    val sized = runCatching {
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    }.getOrNull()
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / sample > maxSide) sample *= 2
    val bitmap = runCatching {
        resolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
        }
    }.getOrNull() ?: return null

    val rotation = runCatching {
        resolver.openInputStream(uri)?.use { ExifInterface(it).getRotationDegrees() }
    }.getOrNull() ?: 0
    if (rotation % 360 == 0) return bitmap

    val rotated = runCatching {
        Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, Matrix().apply { postRotate(rotation.toFloat()) }, true)
    }.getOrNull() ?: return bitmap
    if (rotated !== bitmap) bitmap.recycle()
    return rotated
}

/** 位图 → JPEG 裸 base64;失败返回 null。 */
internal fun bitmapToBase64(bitmap: Bitmap, quality: Int = 85): String? {
    val out = ByteArrayOutputStream()
    if (!bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)) return null
    return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
}