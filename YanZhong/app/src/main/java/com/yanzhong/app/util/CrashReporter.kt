package com.yanzhong.app.util

import android.content.Context
import android.os.Build
import com.yanzhong.app.BuildConfig
import com.yanzhong.app.data.remote.ApiClient
import com.yanzhong.app.data.remote.FeedbackReq
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/**
 * 崩溃留痕:未捕获异常先写本地文件,再交回系统默认处理器(照常弹「已停止运行」)。
 *
 * 只做留痕,不拦崩溃、不上报第三方:
 * - 写文件必须包 runCatching,写不进去也不能影响原崩溃流程;
 * - 文件只留最近 [KEEP] 份,避免长期不清理把磁盘写满;
 * - 下次启动补报,失败就留着下次再试,不弹任何提示打扰用户。
 */
object CrashReporter {

    private const val DIR_NAME = "crash"
    private const val KEEP = 5
    private const val MAX_STACK = 6000

    fun install(context: Context) {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            runCatching { write(context, thread, throwable) }
            previous?.uncaughtException(thread, throwable)
        }
    }

    private fun crashDir(context: Context): File =
        File(context.filesDir, DIR_NAME).apply { mkdirs() }

    private fun write(context: Context, thread: Thread, throwable: Throwable) {
        val stack = throwable.stackTraceToString().take(MAX_STACK)
        val body = buildString {
            appendLine("app=${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})")
            appendLine("android=${Build.VERSION.RELEASE} (${Build.VERSION.SDK_INT})")
            appendLine("model=${Build.MANUFACTURER} ${Build.MODEL}")
            appendLine("thread=${thread.name}")
            appendLine("at=${System.currentTimeMillis()}")
            appendLine()
            append(stack)
        }
        val dir = crashDir(context)
        File(dir, "crash-${System.currentTimeMillis()}.txt").writeText(body)
        dir.listFiles()
            ?.sortedBy { it.name }
            ?.dropLast(KEEP)
            ?.forEach { it.delete() }
    }

    /** 最近一次崩溃的首行摘要,给反馈对话框预填;没有就返回 null */
    fun lastCrashSummary(context: Context): String? = runCatching {
        crashDir(context).listFiles()
            ?.maxByOrNull { it.name }
            ?.useLines { lines -> lines.take(5).joinToString(" | ") }
    }.getOrNull()

    /** 异常类名,作为反馈里的 errorCode(比堆栈短,足够定位) */
    fun lastCrashCode(context: Context): String? = runCatching {
        crashDir(context).listFiles()
            ?.maxByOrNull { it.name }
            ?.useLines { lines -> lines.dropWhile { it.isNotBlank() }.firstOrNull { it.isNotBlank() } }
            ?.substringBefore(':')
            ?.trim()
    }.getOrNull()

    /** 启动后补报:逐个上传,成功的删文件,失败的留着下次再试 */
    suspend fun flushPending(context: Context) = withContext(Dispatchers.IO) {
        val dir = crashDir(context)
        val files = dir.listFiles()?.sortedBy { it.name } ?: return@withContext
        files.forEach { file ->
            val text = runCatching { file.readText() }.getOrNull() ?: return@forEach
            val sent = runCatching {
                ApiClient.api().submitFeedback(
                    FeedbackReq(
                        category = "crash",
                        message = text,
                        appVersion = BuildConfig.VERSION_NAME,
                        osVersion = "Android ${Build.VERSION.RELEASE}",
                        errorCode = text.lineSequence()
                            .dropWhile { it.isNotBlank() }
                            .firstOrNull { it.isNotBlank() }
                            ?.substringBefore(':')?.trim(),
                    ),
                )
            }.isSuccess
            if (sent) file.delete()
        }
    }
}
