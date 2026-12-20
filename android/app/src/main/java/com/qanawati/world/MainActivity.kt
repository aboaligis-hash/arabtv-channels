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
                    intercept(r.url)

                @Deprecated("Deprecated in Java")
                override fun shouldInterceptRequest(v: WebView, url: String): WebResourceResponse? =
                    intercept(android.net.Uri.parse(url))

                private fun intercept(u: android.net.Uri): WebResourceResponse? =
                    if (u.host == "appassets.androidplatform.net" && u.path == "/proxy") proxy(u.getQueryParameter("url"), u.getQueryParameter("post"))
                    else loader.shouldInterceptRequest(u)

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

    /**
     * وكيل داخلي لجلب قوائم M3U التي يضيفها المستخدم: كثير من خوادم IPTV لا تسمح بالجلب من صفحة ويب (CORS)،
     * فنجلبها هنا من التطبيق نفسه ونعيدها للواجهة. يعمل في خيط الخلفية الذي يستدعي منه WebView هذه الدالة.
     */
    private fun proxy(target: String?, postBody: String? = null): WebResourceResponse {
        val headers = mapOf("Access-Control-Allow-Origin" to "*", "Cache-Control" to "no-store")
        fun fail(code: Int, msg: String) =
            WebResourceResponse("text/plain", "utf-8", code, msg, headers, java.io.ByteArrayInputStream(ByteArray(0)))
        if (target == null || !(target.startsWith("http://") || target.startsWith("https://"))) return fail(400, "Bad Request")
        return try {
            var url = target
            var conn: java.net.HttpURLConnection? = null
            for (i in 0 until 6) {   // متابعة التحويلات بما فيها http ↔ https
                val c = (java.net.URL(url).openConnection() as java.net.HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = 20_000; readTimeout = 40_000
                    setRequestProperty("Accept", "*/*")
                    if (postBody != null) {
                        // طلب POST بجسم JSON (مثل بحث يوتيوب الداخلي) بهوية متصفح عادي
                        setRequestProperty("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36")
                        setRequestProperty("Content-Type", "application/json")
                        requestMethod = "POST"; doOutput = true
                        outputStream.use { it.write(postBody.toByteArray(Charsets.UTF_8)) }
                    } else {
                        setRequestProperty("User-Agent", "VLC/3.0.20 LibVLC/3.0.20")
                    }
                }
                val code = c.responseCode
                if (code in 300..399 && c.getHeaderField("Location") != null) {
                    url = java.net.URL(java.net.URL(url), c.getHeaderField("Location")).toString(); c.disconnect(); continue
                }
                conn = c; break
            }
            val c = conn ?: return fail(508, "Too many redirects")
            if (c.responseCode !in 200..299) return fail(c.responseCode, "Upstream error")
            WebResourceResponse("text/plain", "utf-8", 200, "OK", headers, c.inputStream)
        } catch (e: Exception) {
            fail(502, "Bad Gateway")
        }
    }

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
        fun openBrowser(url: String) = runOnUiThread {
            if (url.startsWith("https://") || url.startsWith("http://"))
                startActivity(Intent(this@MainActivity, BrowserActivity::class.java).putExtra("url", url))
        }

        @JavascriptInterface
        fun checkUpdate() = runOnUiThread { Updater.checkAsync(this@MainActivity, force = true) }

        @JavascriptInterface
        fun version(): String = BuildConfig.VERSION_NAME

        @JavascriptInterface
        fun isTv(): Boolean = Build.VERSION.SDK_INT >= 21 &&
                packageManager.hasSystemFeature("android.software.leanback")
    }
}
