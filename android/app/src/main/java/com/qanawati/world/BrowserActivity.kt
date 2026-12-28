package com.qanawati.world

import android.annotation.SuppressLint
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity

/**
 * متصفح داخلي لفتح صفحات البحث في X وإنستغرام وتيك توك وفيسبوك وGoogle.
 * يحفظ تسجيل الدخول (الكوكيز)، ويدعم تشغيل الفيديو بملء الشاشة، وزر الرجوع يعود للصفحة السابقة.
 */
private const val DESKTOP_UA =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

class BrowserActivity : AppCompatActivity() {
    private lateinit var web: WebView
    private lateinit var root: FrameLayout
    private var fullView: View? = null
    private var fullCallback: WebChromeClient.CustomViewCallback? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }
        web = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.loadWithOverviewMode = true
            settings.useWideViewPort = true
            settings.setSupportMultipleWindows(false)
            // الشاشات الكبيرة (التلفاز/الـ TV Box/التابلت): نطلب نسخة الكمبيوتر من المواقع، فتملأ الشاشة
            // بحجم مناسب بدلاً من نسخة الجوال المكبّرة
            if (bigScreen()) {
                settings.userAgentString = DESKTOP_UA
                settings.textZoom = 100
                setInitialScale(0)
            }
            isFocusable = true; isFocusableInTouchMode = true
            webViewClient = WebViewClient()
            webChromeClient = object : WebChromeClient() {
                // تشغيل الفيديو بملء الشاشة
                override fun onShowCustomView(view: View, callback: CustomViewCallback) {
                    fullView = view; fullCallback = callback
                    root.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
                    web.visibility = View.GONE
                }
                override fun onHideCustomView() = exitFull()
            }
        }
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true)
        root.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
        web.loadUrl(intent.getStringExtra("url") ?: return finish())
        web.requestFocus()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    fullView != null -> exitFull()
                    web.canGoBack() -> web.goBack()
                    else -> finish()
                }
            }
        })
    }

    private fun bigScreen(): Boolean {
        val tv = packageManager.hasSystemFeature("android.software.leanback") ||
            !packageManager.hasSystemFeature("android.hardware.touchscreen") ||
            (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_TYPE_MASK) ==
                android.content.res.Configuration.UI_MODE_TYPE_TELEVISION
        return tv || resources.configuration.smallestScreenWidthDp >= 600
    }

    private fun exitFull() {
        fullView?.let { root.removeView(it) }
        fullView = null
        fullCallback?.onCustomViewHidden(); fullCallback = null
        web.visibility = View.VISIBLE
    }

    override fun onPause() { CookieManager.getInstance().flush(); web.onPause(); super.onPause() }
    override fun onResume() { super.onResume(); web.onResume() }
    override fun onDestroy() { web.destroy(); super.onDestroy() }
}
