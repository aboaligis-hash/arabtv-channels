package com.qanawati.world

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * التحديث التلقائي للتطبيق نفسه:
 * يقرأ آخر إصدار (Release) في مستودع GitHub الخاص بك، وإن كان أحدث يعرض تنزيله وتثبيته.
 * (القنوات نفسها تتحدث تلقائياً دون الحاجة لتحديث التطبيق.)
 */
object Updater {
    private const val PREFS = "updater"
    private const val CHECK_EVERY_MS = 6 * 60 * 60 * 1000L

    fun checkAsync(activity: Activity, force: Boolean) {
        val prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        if (!force && now - prefs.getLong("last", 0) < CHECK_EVERY_MS) return
        prefs.edit().putLong("last", now).apply()

        thread(isDaemon = true) {
            try {
                val json = JSONObject(httpGet("https://api.github.com/repos/${BuildConfig.UPDATE_REPO}/releases/latest"))
                val tag = json.optString("tag_name")                 // مثال: v57
                val code = tag.removePrefix("v").toIntOrNull() ?: return@thread
                if (code <= BuildConfig.VERSION_CODE) {
                    if (force) activity.runOnUiThread { toast(activity, "أنت تستخدم أحدث إصدار") }
                    return@thread
                }
                val assets = json.optJSONArray("assets") ?: return@thread
                var apkUrl: String? = null
                for (i in 0 until assets.length()) {
                    val a = assets.getJSONObject(i)
                    if (a.optString("name").endsWith(".apk")) { apkUrl = a.optString("browser_download_url"); break }
                }
                apkUrl ?: return@thread
                activity.runOnUiThread { ask(activity, code, apkUrl) }
            } catch (_: Exception) { /* لا اتصال — نحاول لاحقاً */ }
        }
    }

    private fun ask(activity: Activity, code: Int, url: String) {
        if (activity.isFinishing) return
        AlertDialog.Builder(activity)
            .setTitle("تحديث جديد متوفر")
            .setMessage("الإصدار 1.$code جاهز. هل تريد تنزيله وتثبيته الآن؟")
            .setPositiveButton("تحديث") { _, _ -> download(activity, url) }
            .setNegativeButton("لاحقاً", null)
            .show()
    }

    private fun download(activity: Activity, url: String) {
        toast(activity, "جارٍ تنزيل التحديث...")
        thread(isDaemon = true) {
            try {
                val dir = File(activity.cacheDir, "updates").apply { mkdirs() }
                val file = File(dir, "update.apk")
                openFollowingRedirects(url).inputStream.use { input ->
                    file.outputStream().use { input.copyTo(it) }
                }
                activity.runOnUiThread { install(activity, file) }
            } catch (e: Exception) {
                activity.runOnUiThread { toast(activity, "تعذر تنزيل التحديث، سيُعاد المحاولة لاحقاً") }
            }
        }
    }

    private fun install(activity: Activity, file: File) {
        if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) {
            toast(activity, "اسمح للتطبيق بتثبيت التحديثات ثم أعد المحاولة")
            activity.startActivity(
                Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
            )
            activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong("last", 0).apply()
            return
        }
        val uri = if (Build.VERSION.SDK_INT >= 24)
            FileProvider.getUriForFile(activity, "${activity.packageName}.files", file)
        else Uri.fromFile(file)
        val i = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        activity.startActivity(i)
    }

    private fun openFollowingRedirects(url: String): HttpURLConnection {
        var u = url
        repeat(6) {
            val c = (URL(u).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 15_000; readTimeout = 30_000
                setRequestProperty("User-Agent", "QanawatiWorld")
            }
            val code = c.responseCode
            if (code in 300..399) { u = c.getHeaderField("Location"); c.disconnect() } else return c
        }
        throw IllegalStateException("too many redirects")
    }

    private fun httpGet(url: String): String =
        openFollowingRedirects(url)
            .inputStream.bufferedReader().use { it.readText() }

    private fun toast(c: Context, s: String) = Toast.makeText(c, s, Toast.LENGTH_LONG).show()
}
