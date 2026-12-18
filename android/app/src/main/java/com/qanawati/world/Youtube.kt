package com.qanawati.world

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.appcompat.app.AppCompatActivity

/**
 * قنوات يوتيوب (مثل ماسبيرو زمان): لا يمكن تشغيلها بالمشغل العادي.
 * نفتحها في تطبيق YouTube الرسمي إن كان مثبتاً، وإلا في مشغل يوتيوب مدمج داخل التطبيق.
 */
object Youtube {
    private val RE = Regex("""(?i)^https?://(www\.|m\.)?(youtube\.com|youtu\.be)/""")
    // تطبيقات يوتيوب للتلفاز والمحمول (بالترتيب)
    private val APPS = listOf(
        "com.google.android.youtube.tv", "com.google.android.youtube",
        "com.google.android.youtube.googletv", "com.liskovsoft.smarttubetv.beta", "com.liskovsoft.smarttubetv"
    )

    fun isYoutube(url: String) = RE.containsMatchIn(url)

    fun open(activity: Activity, url: String) {
        val uri = Uri.parse(url)
        for (pkg in APPS) {
            try {
                activity.packageManager.getPackageInfo(pkg, 0)
                activity.startActivity(Intent(Intent.ACTION_VIEW, uri).setPackage(pkg))
                return
            } catch (_: Exception) { /* غير مثبت — نجرب التالي */ }
        }
        activity.startActivity(Intent(activity, YoutubeActivity::class.java).putExtra("url", url))
    }

    /** رابط التضمين المناسب: فيديو محدد أو البث المباشر الحالي لقناة */
    fun embedUrl(url: String): String {
        val u = Uri.parse(url)
        val id = u.getQueryParameter("v")
            ?: Regex("""youtu\.be/([\w-]{6,})""").find(url)?.groupValues?.get(1)
            ?: Regex("""/(?:live|embed|shorts)/([\w-]{6,})""").find(url)?.groupValues?.get(1)?.takeIf { it != "live_stream" }
        if (id != null) return "https://www.youtube.com/embed/$id?autoplay=1&playsinline=0&rel=0"
        val channel = Regex("""/channel/(UC[\w-]+)""").find(url)?.groupValues?.get(1)
        if (channel != null) return "https://www.youtube.com/embed/live_stream?channel=$channel&autoplay=1"
        return url
    }
}

/** مشغل يوتيوب احتياطي داخل التطبيق (عند عدم وجود تطبيق YouTube) */
class YoutubeActivity : AppCompatActivity() {
    private lateinit var web: WebView

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        web = WebView(this).apply {
            setBackgroundColor(Color.BLACK)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            webChromeClient = WebChromeClient()
            webViewClient = WebViewClient()
        }
        setContentView(web)
        val url = intent.getStringExtra("url") ?: return finish()
        web.loadUrl(Youtube.embedUrl(url), mapOf("Referer" to "https://appassets.androidplatform.net/"))
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        // OK = إيقاف/تشغيل عبر مفتاح المسافة داخل مشغل يوتيوب
        if (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER) {
            web.evaluateJavascript("(function(){var v=document.querySelector('video');if(v){v.paused?v.play():v.pause();}})()", null)
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onDestroy() { web.destroy(); super.onDestroy() }
}
