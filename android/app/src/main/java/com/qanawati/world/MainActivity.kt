package com.qanawati.world

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

/** الشاشة الرئيسية: واجهة HTML (assets/www) داخل WebView مع جسر للمشغل الأصلي */
class MainActivity : AppCompatActivity() {

    private lateinit var web: WebView
    private var lastBack = 0L

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        hideSystemBars()

        // تحميل الملفات المحلية عبر نطاق https وهمي (يتجنب قيود file://)
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        web = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#0B0F1A"))
            isFocusable = true
            isFocusableInTouchMode = true
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            settings.textZoom = 100
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest): WebResourceResponse? =
                    loader.shouldInterceptRequest(r.url)

                @Deprecated("Deprecated in Java")
                override fun shouldInterceptRequest(v: WebView, url: String): WebResourceResponse? =
                    loader.shouldInterceptRequest(android.net.Uri.parse(url))

                // إن تعطلت عملية WebView لا يُغلق التطبيق؛ نعيد إنشاء الواجهة
                override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
                    recreate(); return true
                }
            }
            addJavascriptInterface(Bridge(), "Android")
        }
        setContentView(web)
        web.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")
        web.requestFocus()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                web.evaluateJavascript("window.App ? App.back() : false") { handled ->
                    if (handled == "true") return@evaluateJavascript
                    val now = System.currentTimeMillis()
                    if (now - lastBack < 2500) finish()
                    else {
                        lastBack = now
                        Toast.makeText(this@MainActivity, "اضغط رجوع مرة أخرى للخروج", Toast.LENGTH_SHORT).show()
                    }
                }
            }
        })

        Updater.checkAsync(this, force = false)
    }

    override fun onResume() {
        super.onResume()
        hideSystemBars()
        web.onResume()
        // إبلاغ الواجهة بالقنوات التي عملت/فشلت لترتيب القائمة
        if (ChannelStore.results.isNotEmpty()) {
            val sb = StringBuilder()
            for ((url, ok) in ChannelStore.results) {
                val q = JSONObject.quote(url)
                sb.append(if (ok) "window.onChannelOk&&onChannelOk($q);" else "window.onChannelFailed&&onChannelFailed($q);")
            }
            ChannelStore.results.clear()
            web.evaluateJavascript(sb.toString(), null)
        }
        // مزامنة المفضلة التي تغيّرت أثناء المشاهدة
        if (ChannelStore.favChanges.isNotEmpty()) {
            val sb = StringBuilder()
            for ((url, on) in ChannelStore.favChanges) sb.append("window.onFavSet&&onFavSet(${JSONObject.quote(url)},$on);")
            ChannelStore.favChanges.clear()
            web.evaluateJavascript(sb.toString(), null)
        }
    }

    override fun onPause() { web.onPause(); super.onPause() }

    private fun hideSystemBars() {
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = (View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_STABLE or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION)
    }

    /** دوال تستدعيها الواجهة عبر window.Android */
    inner class Bridge {
        @JavascriptInterface
        fun play(json: String, index: Int) {
            ChannelStore.load(json)
            runOnUiThread {
                startActivity(Intent(this@MainActivity, PlayerActivity::class.java).putExtra("index", index))
            }
        }

        @JavascriptInterface
        fun openYoutube(url: String) = runOnUiThread { Youtube.open(this@MainActivity, url) }

        @JavascriptInterface
        fun checkUpdate() = runOnUiThread { Updater.checkAsync(this@MainActivity, force = true) }

        @JavascriptInterface
        fun version(): String = BuildConfig.VERSION_NAME

        @JavascriptInterface
        fun isTv(): Boolean = Build.VERSION.SDK_INT >= 21 &&
                packageManager.hasSystemFeature("android.software.leanback")
    }
}
