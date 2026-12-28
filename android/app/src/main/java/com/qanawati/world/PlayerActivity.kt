package com.qanawati.world

import android.annotation.SuppressLint
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.GestureDetector
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.PlayerView
import android.graphics.Color
import android.graphics.Typeface
import android.widget.Toast
import kotlin.math.abs

/**
 * مشغل البث (ExoPlayer):
 * - ▲ / ▼ أو CH+ / CH- : القناة السابقة / التالية
 * - OK : إظهار معلومات القناة أو إعادة المحاولة
 * - ضغطة مطوّلة على OK (أو زر القائمة ☰) : إضافة/إزالة من المفضلة
 * - رجوع : العودة للقائمة
 * - على المحمول: اسحب للأعلى/للأسفل للتنقل، والمس لإظهار المعلومات
 * إعادة اتصال تلقائية عند انقطاع الشبكة أو تعثر البث، فلا يتوقف التشغيل.
 *
 * وضع الأفلام (مكتبة الأفلام):
 * - ◄ / ► : ترجيع / تقديم 10 ثوانٍ (⏪ ⏩ : 30 ثانية)
 * - OK : إيقاف مؤقت / تشغيل
 * - ▲ / ▼ : إظهار شريط التحكم
 * - الترجمة تظهر تلقائياً (العربية أولاً)، ويُستكمل الفيلم من حيث توقفت
 */
@androidx.annotation.OptIn(UnstableApi::class)
class PlayerActivity : AppCompatActivity() {

    private var player: ExoPlayer? = null
    private lateinit var playerView: PlayerView
    private lateinit var osd: LinearLayout
    private lateinit var osdName: TextView
    private lateinit var osdSub: TextView
    private lateinit var message: TextView
    private lateinit var loading: ProgressBar

    private val ui = Handler(Looper.getMainLooper())
    private var index = 0
    private var retries = 0
    private val maxRetries = 4
    private var wasPlaying = false
    private val hideOsd = Runnable { osd.animate().alpha(0f).setDuration(400).start() }
    private val zapRunnable = Runnable { startChannel() }

    private val channels get() = ChannelStore.channels
    private val isVod get() = channels.getOrNull(index)?.vod == true
    private val resumePrefs by lazy { getSharedPreferences("resume", MODE_PRIVATE) }
    private var resumeAsked = false
    private val saveRunnable = object : Runnable {
        override fun run() { savePosition(); ui.postDelayed(this, 10_000) }
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContentView(R.layout.activity_player)
        playerView = findViewById(R.id.playerView)
        osd = findViewById(R.id.osd)
        osdName = findViewById(R.id.osdName)
        osdSub = findViewById(R.id.osdSub)
        message = findViewById(R.id.message)
        loading = findViewById(R.id.loading)
        hideSystemBars()

        // attach: فُتحت الشاشة من إشعار التلاوة الجارية في الخلفية
        val attach = intent.getBooleanExtra("attach", false)
        if (channels.isEmpty() && !attach) { finish(); return }
        if (channels.isNotEmpty()) index = intent.getIntExtra("index", 0).coerceIn(0, channels.size - 1)

        // إيماءات اللمس للمحمول
        val gestures = GestureDetector(this, object : GestureDetector.SimpleOnGestureListener() {
            override fun onDown(e: MotionEvent) = true
            override fun onLongPress(e: MotionEvent) { if (!isVod) toggleFav() }
            override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
                if (isVod) {
                    if (playerView.isControllerFullyVisible) playerView.hideController() else playerView.showController()
                    return true
                }
                if (message.visibility == View.VISIBLE) retryNow() else showOsd(); return true
            }
            override fun onFling(e1: MotionEvent?, e2: MotionEvent, vx: Float, vy: Float): Boolean {
                if (e1 == null || isVod) return false
                val dy = e2.y - e1.y
                if (abs(dy) > 120 && abs(dy) > abs(e2.x - e1.x)) { zap(if (dy < 0) 1 else -1); return true }
                return false
            }
        })
        playerView.setOnTouchListener { _, ev -> gestures.onTouchEvent(ev) }

        // ترجمة واضحة: خط أبيض عريض بخلفية شبه شفافة
        playerView.subtitleView?.apply {
            setStyle(CaptionStyleCompat(Color.WHITE, Color.argb(140, 0, 0, 0), Color.TRANSPARENT,
                CaptionStyleCompat.EDGE_TYPE_OUTLINE, Color.BLACK, Typeface.DEFAULT_BOLD))
            setFractionalTextSize(0.055f)
            setBottomPaddingFraction(0.06f)
        }
        ui.postDelayed(saveRunnable, 10_000)
        setupBar()
        ui.postDelayed(barTicker, 500)

        if (attach) startAudio(attachOnly = true) else startChannel()
    }

    private fun buildPlayer(ch: Channel): ExoPlayer {
        val http = DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(true)          // تحويلات http ↔ https
            .setConnectTimeoutMs(15_000)
            .setReadTimeoutMs(20_000)
            .setUserAgent(ch.userAgent.ifBlank {
                "Mozilla/5.0 (Linux; Android 10; TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"
            })
        if (ch.referrer.isNotBlank()) http.setDefaultRequestProperties(mapOf("Referer" to ch.referrer))

        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(15_000, 50_000, 2_000, 4_000)
            .build()

        return ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(http))
            .setLoadControl(loadControl)
            .build().also { p ->
                p.playWhenReady = true
                p.addListener(listener)
            }
    }

    private fun startChannel() {
        val ch = channels[index]
        // التلاوات والملفات الصوتية: تُشغَّل عبر خدمة الخلفية (تستمر والشاشة مطفأة)
        if (isAudio(ch.url)) { startAudio(attachOnly = false); return }
        // قناة أو فيديو: نوقف أي تلاوة تعمل في الخلفية حتى لا يتداخل الصوت
        stopBackgroundAudio()
        ui.removeCallbacks(retryRunnable)
        ui.removeCallbacks(watchdog); ui.removeCallbacks(skipRunnable)
        // قنوات يوتيوب (مثل ماسبيرو زمان) تُشغَّل داخل التطبيق في مشغل يوتيوب مدمج
        if (Youtube.isYoutube(ch.url)) {
            player?.release(); player = null; playerView.player = null
            message.visibility = View.GONE
            showYoutube(ch.url)
            showOsd()
            return
        }
        hideYoutube()
        message.visibility = View.GONE
        loading.visibility = View.VISIBLE
        showOsd()

        player?.release()
        val p = buildPlayer(ch)
        player = p
        playerView.player = p

        val item = MediaItem.Builder().setUri(Uri.parse(ch.url)).apply {
            val u = ch.url.lowercase()
            when {
                ".m3u8" in u || "m3u8" in u -> setMimeType(MimeTypes.APPLICATION_M3U8)
                ".mpd" in u -> setMimeType(MimeTypes.APPLICATION_MPD)
            }
            if (ch.vod) {
                if (ch.sub.isNotBlank()) {
                    val mime = if (ch.sub.lowercase().endsWith(".vtt")) MimeTypes.TEXT_VTT else MimeTypes.APPLICATION_SUBRIP
                    setSubtitleConfigurations(listOf(
                        MediaItem.SubtitleConfiguration.Builder(Uri.parse(ch.sub))
                            .setMimeType(mime)
                            .setLanguage(ch.subLang.ifBlank { null })
                            .setSelectionFlags(C.SELECTION_FLAG_DEFAULT)
                            .build()
                    ))
                }
            } else {
                setLiveConfiguration(MediaItem.LiveConfiguration.Builder().setTargetOffsetMs(C.TIME_UNSET).build())
            }
        }.build()

        // التلاوات الصوتية: صورة المصحف بدل الشاشة السوداء
        playerView.defaultArtwork = if (isAudio(ch.url)) androidx.core.content.ContextCompat.getDrawable(this, R.drawable.quran_art) else null

        // الأفلام: شريط تحكم (تقديم/ترجيع) + اختيار الترجمة تلقائياً
        playerView.useController = ch.vod
        if (ch.vod) {
            playerView.controllerShowTimeoutMs = 4_000
            playerView.setShowSubtitleButton(true)
            p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
                .setPreferredTextLanguage(ch.subLang.ifBlank { "ar" })
                .setSelectUndeterminedTextLanguage(true)
                .build()
        }
        p.setMediaItem(item)
        p.prepare()

        // مراقبة: إن لم تبدأ القناة خلال 20 ثانية (تعلق دون خطأ) نعتبرها لا تعمل
        everReady = false
        ui.removeCallbacks(watchdog)
        if (!ch.vod) ui.postDelayed(watchdog, 20_000)

        // استكمال الفيلم من حيث توقفت
        if (ch.vod) {
            val pos = resumePrefs.getLong(ch.url, 0L)
            if (pos > 30_000) {
                p.seekTo(pos)
                Toast.makeText(this, "استكمال المشاهدة من ${fmt(pos)}", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private val listener = object : Player.Listener {
        override fun onPlaybackStateChanged(state: Int) {
            when (state) {
                Player.STATE_BUFFERING -> loading.visibility = View.VISIBLE
                Player.STATE_READY -> {
                    loading.visibility = View.GONE
                    message.visibility = View.GONE
                    retries = 0
                    everReady = true; skipStreak = 0
                    ui.removeCallbacks(watchdog)
                    if (!isVod) ChannelStore.results[channels[index].url] = true
                }
                Player.STATE_ENDED -> {
                    if (isVod) {
                        // انتهى الفيلم (أو الجزء): ننتقل للجزء التالي أو نعود للقائمة
                        val cur = channels[index]
                        resumePrefs.edit().remove(cur.url).apply()
                        val next = channels.getOrNull(index + 1)
                        if (next != null && next.vod) { index++; startChannel() } else finish()
                    } else scheduleRetry(1_000)   // البث المباشر لا يجب أن ينتهي؛ إن انتهى نعيد الاتصال
                }
                else -> {}
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            val p = player ?: return
            if (error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
                p.seekToDefaultPosition(); p.prepare(); return
            }
            // قناة لم تعمل إطلاقاً: محاولتان سريعتان ثم ننتقل للقناة التالية تلقائياً
            if (!isVod && !everReady && isOnline()) {
                if (retries < 2) { retries++; scheduleRetry(1_000L * retries) } else channelDead()
                return
            }
            if (retries < maxRetries) {
                retries++
                scheduleRetry(1_500L * retries)
            } else {
                loading.visibility = View.GONE
                if (isVod) {
                    message.text = "تعذّر تحميل الفيلم — جارٍ إعادة المحاولة تلقائياً...\nاضغط رجوع للعودة للمكتبة"
                    message.visibility = View.VISIBLE
                    scheduleRetry(15_000)
                    return
                }
                ChannelStore.results[channels[index].url] = false
                val offline = error.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED ||
                        error.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT
                message.text = if (offline)
                    "انقطع الاتصال — جارٍ إعادة المحاولة تلقائياً...\nأو استخدم ▲ ▼ للتنقل"
                else "هذه القناة لا تعمل حالياً\nاضغط OK لإعادة المحاولة أو ▲ ▼ للتنقل"
                message.visibility = View.VISIBLE
                // نستمر بالمحاولة كل 20 ثانية دون توقف
                scheduleRetry(20_000)
            }
        }
    }

    private val retryRunnable = Runnable {
        // الأفلام تُستأنف من نفس الموضع، والبث المباشر من اللحظة الحالية
        player?.let { if (!isVod) it.seekToDefaultPosition(); it.prepare(); it.play() }
    }

    private fun savePosition() {
        val p = player ?: return
        val ch = channels.getOrNull(index) ?: return
        if (!ch.vod) return
        val pos = p.currentPosition; val dur = p.duration
        val e = resumePrefs.edit()
        if (pos > 30_000 && (dur <= 0 || pos < dur - 60_000)) e.putLong(ch.url, pos) else if (dur > 0) e.remove(ch.url)
        e.apply()
    }

    private fun fmt(ms: Long): String {
        val s = ms / 1000; val h = s / 3600; val m = (s % 3600) / 60; val sec = s % 60
        return if (h > 0) "%d:%02d:%02d".format(h, m, sec) else "%d:%02d".format(m, sec)
    }

    private fun seekBy(delta: Long) {
        val p: Player = player ?: controller ?: return
        val dur = p.duration
        var t = p.currentPosition + delta
        if (t < 0) t = 0
        if (dur > 0 && t > dur - 1_000) t = dur - 1_000
        p.seekTo(t)
        playerView.showController()
    }

    /** في وضع الأفلام نلتقط أزرار الريموت قبل شريط التحكم ليبقى التحكم بسيطاً */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (!isVod) return super.dispatchKeyEvent(event)
        val k = event.keyCode
        val handled = when (k) {
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_MEDIA_REWIND,
            KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_MEDIA_FAST_FORWARD,
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN,
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER,
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_MEDIA_PLAY, KeyEvent.KEYCODE_MEDIA_PAUSE,
            KeyEvent.KEYCODE_SPACE -> true
            else -> false
        }
        if (!handled) return super.dispatchKeyEvent(event)
        if (event.action != KeyEvent.ACTION_DOWN) return true
        val p: Player = player ?: controller ?: return true
        when (k) {
            KeyEvent.KEYCODE_DPAD_LEFT -> seekBy(-10_000)
            KeyEvent.KEYCODE_DPAD_RIGHT -> seekBy(10_000)
            KeyEvent.KEYCODE_MEDIA_REWIND -> seekBy(-30_000)
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> seekBy(30_000)
            // في التلاوات: ▲ ▼ التلاوة السابقة / التالية
            KeyEvent.KEYCODE_DPAD_UP -> { if (controller != null) controller?.seekToPreviousMediaItem() else playerView.showController(); showOsd() }
            KeyEvent.KEYCODE_DPAD_DOWN -> { if (controller != null) controller?.seekToNextMediaItem() else playerView.showController(); showOsd() }
            KeyEvent.KEYCODE_MEDIA_PLAY -> p.play()
            KeyEvent.KEYCODE_MEDIA_PAUSE -> p.pause()
            else -> {
                if (event.repeatCount == 0) {
                    if (message.visibility == View.VISIBLE) retryNow()
                    else if (p.isPlaying) p.pause() else p.play()
                    playerView.showController()
                }
            }
        }
        return true
    }

    private fun scheduleRetry(delay: Long) {
        ui.removeCallbacks(retryRunnable)
        ui.postDelayed(retryRunnable, delay)
    }

    // ===== مشغل يوتيوب المدمج =====
    private var yt: android.webkit.WebView? = null
    private var ytPlaying = true

    @SuppressLint("SetJavaScriptEnabled")
    private fun ytView(): android.webkit.WebView {
        yt?.let { return it }
        val w = android.webkit.WebView(this).apply {
            setBackgroundColor(android.graphics.Color.BLACK)
            isFocusable = false                       // أزرار الريموت تبقى للمشغل (▲ ▼ للتنقل)
            isFocusableInTouchMode = false
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            webChromeClient = android.webkit.WebChromeClient()
            webViewClient = object : android.webkit.WebViewClient() {
                override fun onPageFinished(view: android.webkit.WebView, url: String) {
                    if (Youtube.isPage(url)) {
                        // نكرر الحقن عدة مرات لأن مشغل الصفحة يُنشأ بعد تحميلها بقليل
                        for (d in longArrayOf(0, 1500, 3000, 5000, 8000, 12000))
                            ui.postDelayed({ if (yt?.visibility == View.VISIBLE) view.evaluateJavascript(Youtube.PAGE_INJECT, null) }, d)
                        ui.postDelayed({ loading.visibility = View.GONE }, 3000)
                    } else loading.visibility = View.GONE
                }
            }
        }
        // اللمس على الفيديو (مثل يوتيوب): نقرة تُظهر/تُخفي الشريط، ونقرتان على الجانب تقدّم أو ترجع 10 ثوانٍ
        val taps = GestureDetector(this, object : GestureDetector.SimpleOnGestureListener() {
            override fun onDown(e: MotionEvent) = true
            override fun onSingleTapConfirmed(e: MotionEvent): Boolean { toggleBar(); return true }
            override fun onDoubleTap(e: MotionEvent): Boolean {
                if (e.x < w.width / 2f) { ytSeekBy(-10.0); flash("⏪  10 ثوانٍ") } else { ytSeekBy(10.0); flash("10 ثوانٍ  ⏩") }
                return true
            }
        })
        @SuppressLint("ClickableViewAccessibility")
        w.setOnTouchListener { _, ev -> taps.onTouchEvent(ev); true }   // اللمس للتطبيق لا لصفحة يوتيوب
        // إشعار انتهاء الفيديو من صفحة المشغل → الحلقة التالية
        w.addJavascriptInterface(object {
            @android.webkit.JavascriptInterface fun ended() { runOnUiThread { onEmbedEnded() } }
            @android.webkit.JavascriptInterface fun progress(cur: Double, dur: Double, state: Int) { runOnUiThread { onEmbedProgress(cur, dur, state) } }
        }, "Host")
        // نضيفه فوق مشغل الفيديو وتحت شريط المعلومات
        (playerView.parent as android.widget.FrameLayout).addView(w, 1,
            android.widget.FrameLayout.LayoutParams(android.widget.FrameLayout.LayoutParams.MATCH_PARENT,
                android.widget.FrameLayout.LayoutParams.MATCH_PARENT))
        yt = w
        return w
    }

    private fun showYoutube(url: String) {
        loading.visibility = View.VISIBLE
        playerView.visibility = View.INVISIBLE
        val w = ytView()
        w.visibility = View.VISIBLE
        ytPlaying = true
        ytCur = 0.0; ytDur = 0.0; seekingUntil = 0L
        if (::ytBar.isInitialized) { ytSeekRow.visibility = View.GONE; ytPlayBtn.text = "⏸"; showBar() }
        if (Youtube.isPage(url)) w.loadUrl(url)   // الصفحة الرسمية نفسها كما يفتحها المتصفح
        else w.loadDataWithBaseURL(Youtube.ORIGIN + "/", Youtube.embedPage(url), "text/html", "utf-8", null)
        ui.postDelayed({ loading.visibility = View.GONE }, 6_000)
    }

    /** انتهى فيديو يوتيوب: ننتقل للعنصر التالي (الحلقة التالية) دون الرجوع لأول القائمة */
    private fun onEmbedEnded() {
        val ch = channels.getOrNull(index) ?: return
        if ("list=" in ch.url && "v=" !in ch.url) return   // قائمة التشغيل يتابعها يوتيوب بنفسه
        if (index + 1 < channels.size) {
            message.visibility = View.GONE
            index++
            android.widget.Toast.makeText(this, "الحلقة التالية: ${channels[index].name}", android.widget.Toast.LENGTH_LONG).show()
            startChannel()
        } else {
            message.text = "انتهت الحلقات المتاحة\nاضغط رجوع للعودة"
            message.visibility = View.VISIBLE
        }
    }

    private fun hideYoutube() {
        if (::ytBar.isInitialized) { ui.removeCallbacks(hideBar); ytBar.visibility = View.GONE }
        yt?.let { it.loadUrl("about:blank"); it.visibility = View.GONE }
        playerView.visibility = View.VISIBLE
    }

    /** إيقاف/تشغيل فيديو يوتيوب عبر واجهة IFrame الرسمية */
    private fun ytCmd(func: String, args: String = "[]") {
        yt?.evaluateJavascript("(function(){var f=document.getElementById('f');if(f)f.contentWindow.postMessage(JSON.stringify({event:'command',func:'$func',args:$args}),'*');})()", null)
    }

    private fun ytToggle() {
        val cmd = if (ytPlaying) "pauseVideo" else "playVideo"
        ytPlaying = !ytPlaying
        ytCmd(cmd)
        ytPlayBtn.text = if (ytPlaying) "⏸" else "▶"
        showOsd(); showBar()
    }

    // ===== شريط التقدم والتحكم (يوتيوب والحلقات) =====
    private lateinit var ytBar: View
    private lateinit var ytSeekRow: View
    private lateinit var ytSeek: android.widget.SeekBar
    private lateinit var ytTime: TextView
    private lateinit var ytDurText: TextView
    private lateinit var ytPlayBtn: TextView
    private var ytCur = 0.0
    private var ytDur = 0.0
    private var seekingUntil = 0L        // لا نحدّث الشريط من الصفحة مباشرة بعد التقديم اليدوي
    // يختفي الشريط بعد 5 ثوانٍ، إلا أثناء الإيقاف المؤقت (مثل يوتيوب)
    private val hideBar: Runnable = object : Runnable {
        override fun run() { if (ytPlaying) ytBar.visibility = View.GONE else ui.postDelayed(this, 5_000) }
    }

    private fun toggleBar() {
        if (ytBar.visibility == View.VISIBLE) { ui.removeCallbacks(hideBar); ytBar.visibility = View.GONE }
        else { showBar(); showOsd() }
    }

    private fun setupBar() {
        ytBar = findViewById(R.id.ytBar); ytSeekRow = findViewById(R.id.ytSeekRow)
        ytSeek = findViewById(R.id.ytSeek); ytTime = findViewById(R.id.ytTime); ytDurText = findViewById(R.id.ytDur)
        ytPlayBtn = findViewById(R.id.ytPlay)
        findViewById<View>(R.id.ytPrev).setOnClickListener { episodeStep(-1) }
        findViewById<View>(R.id.ytNext).setOnClickListener { episodeStep(1) }
        findViewById<View>(R.id.ytBack).setOnClickListener { ytSeekBy(-10.0) }
        findViewById<View>(R.id.ytFwd).setOnClickListener { ytSeekBy(10.0) }
        ytPlayBtn.setOnClickListener { ytToggle() }
        if (!isTv) phoneBar()
        ytSeek.setOnSeekBarChangeListener(object : android.widget.SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(s: android.widget.SeekBar, v: Int, fromUser: Boolean) {
                if (fromUser) { ytTime.text = fmt(v * 1000L); showBar() }
            }
            override fun onStartTrackingTouch(s: android.widget.SeekBar) { seekingUntil = Long.MAX_VALUE }
            override fun onStopTrackingTouch(s: android.widget.SeekBar) { ytSeekTo(s.progress.toDouble()) }
        })
    }

    /** الجوال: أزرار كبيرة سهلة اللمس موزعة على عرض الشاشة، دون تلميحات الريموت */
    private fun phoneBar() {
        val dp = resources.displayMetrics.density
        findViewById<View>(R.id.ytHint).visibility = View.GONE
        ytBar.setPadding((12 * dp).toInt(), (28 * dp).toInt(), (12 * dp).toInt(), (18 * dp).toInt())
        val labels = mapOf(R.id.ytPrev to "⏮\nالسابق", R.id.ytBack to "⏪\n10 ث", R.id.ytPlay to "⏸",
                           R.id.ytFwd to "⏩\n10 ث", R.id.ytNext to "⏭\nالتالي")
        for ((id, text) in labels) {
            val b = findViewById<android.widget.TextView>(id)
            b.text = text
            b.textSize = if (id == R.id.ytPlay) 30f else 15f
            b.setLineSpacing(0f, 1.05f)
            b.minHeight = (60 * dp).toInt()
            b.setPadding(0, (6 * dp).toInt(), 0, (6 * dp).toInt())
            b.layoutParams = android.widget.LinearLayout.LayoutParams(0, android.widget.LinearLayout.LayoutParams.WRAP_CONTENT,
                if (id == R.id.ytPlay) 1.2f else 1f).apply { marginStart = (4 * dp).toInt(); marginEnd = (4 * dp).toInt() }
        }
        ytTime.textSize = 14f; ytDurText.textSize = 14f
        ytTime.minWidth = (50 * dp).toInt(); ytDurText.minWidth = (50 * dp).toInt()
        ytSeek.setPadding((14 * dp).toInt(), (16 * dp).toInt(), (14 * dp).toInt(), (16 * dp).toInt())   // مساحة لمس أكبر للمؤشر
    }

    /** مؤشر سريع وسط الشاشة عند التقديم/الترجيع باللمس المزدوج */
    private val hideFlash = Runnable { findViewById<View>(R.id.message).visibility = View.GONE }
    private fun flash(text: String) {
        val m = findViewById<android.widget.TextView>(R.id.message)
        m.text = text; m.visibility = View.VISIBLE
        ui.removeCallbacks(hideFlash); ui.postDelayed(hideFlash, 700)
    }

    private fun showBar() {
        if (yt?.visibility != View.VISIBLE) return
        ytBar.visibility = View.VISIBLE
        ui.removeCallbacks(hideBar)
        ui.postDelayed(hideBar, 5_000)
    }

    private fun onEmbedProgress(cur: Double, dur: Double, state: Int) {
        if (yt?.visibility != View.VISIBLE) return
        if (state == 1) ytPlaying = true else if (state == 2) { if (ytPlaying) { ytPlaying = false; showBar() } }
        ytPlayBtn.text = if (ytPlaying) "⏸" else "▶"
        if (dur > 0) ytDur = dur
        if (System.currentTimeMillis() < seekingUntil) return
        // الصفحة تكرر آخر وقت وصلها؛ لا نعتمد إلا على وقت جديد فعلاً، وإلا يكمل المؤقت التحريك
        if (cur != lastPageCur) {
            lastPageCur = cur
            lastProgressAt = System.currentTimeMillis()
            ytCur = cur
        }
        renderBar()
    }

    // إن توقفت الصفحة عن إرسال الوقت مؤقتاً، نكمل تحريك الشريط بأنفسنا أثناء التشغيل
    private var lastProgressAt = 0L
    private var lastPageCur = -1.0
    private val barTicker = object : Runnable {
        override fun run() {
            if (yt?.visibility == View.VISIBLE && ytPlaying && ytDur > 0 &&
                System.currentTimeMillis() - lastProgressAt > 1_200 && System.currentTimeMillis() > seekingUntil) {
                ytCur = (ytCur + 0.5).coerceAtMost(ytDur); renderBar()
            }
            ui.postDelayed(this, 500)
        }
    }

    private fun renderBar() {
        // البث المباشر بلا مدة: نخفي شريط التقدم ونبقي أزرار السابقة/التالية
        ytSeekRow.visibility = if (ytDur > 0) View.VISIBLE else View.GONE
        if (ytDur > 0) {
            ytSeek.max = ytDur.toInt(); ytSeek.progress = ytCur.toInt()
            ytTime.text = fmt((ytCur * 1000).toLong()); ytDurText.text = fmt((ytDur * 1000).toLong())
        }
    }

    private fun ytSeekTo(sec: Double) {
        val t = if (ytDur > 0) sec.coerceIn(0.0, ytDur - 1) else sec.coerceAtLeast(0.0)
        ytCur = t
        seekingUntil = System.currentTimeMillis() + 1_500
        ytCmd("seekTo", "[$t,true]")
        if (ytDur > 0) { ytSeek.progress = t.toInt(); ytTime.text = fmt((t * 1000).toLong()) }
        showBar()
    }

    private fun ytSeekBy(delta: Double) = ytSeekTo(ytCur + delta)

    /** الحلقة السابقة/التالية دون الدوران من آخر القائمة لأولها */
    private fun episodeStep(d: Int) {
        val n = index + d
        if (n < 0 || n >= channels.size) {
            android.widget.Toast.makeText(this, if (d < 0) "لا يوجد مقطع سابق" else "لا يوجد مقطع تالٍ", android.widget.Toast.LENGTH_SHORT).show()
            return
        }
        zap(d)
    }

    private fun retryNow() {
        channels.getOrNull(index)?.let { if (Youtube.isYoutube(it.url)) { startChannel(); return } }
        retries = 0
        startChannel()
    }

    // ===== التخطي التلقائي للقنوات التي لا تعمل =====
    private var everReady = false        // هل عملت القناة الحالية ولو لحظة؟
    private var skipStreak = 0           // عدد القنوات المتتالية التي تم تخطيها
    private var lastDir = 1              // آخر اتجاه تنقّل (لنكمل في نفس الاتجاه)
    private val skipRunnable = Runnable { autoZap() }
    private val watchdog = Runnable { if (!everReady && !isVod && isOnline()) channelDead() }

    private fun isOnline(): Boolean {
        val cm = getSystemService(CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
        @Suppress("DEPRECATION")
        return cm.activeNetworkInfo?.isConnected == true
    }

    private fun channelDead() {
        val ch = channels.getOrNull(index) ?: return
        ui.removeCallbacks(retryRunnable); ui.removeCallbacks(watchdog)
        player?.stop()
        loading.visibility = View.GONE
        ChannelStore.results[ch.url] = false
        if (channels.size < 2 || skipStreak >= 12) {
            // قنوات كثيرة متتالية لا تعمل: غالباً مشكلة اتصال، فنتوقف عن التخطي ونعيد المحاولة
            message.text = "عدة قنوات متتالية لا تعمل — تحقق من الإنترنت\nجارٍ إعادة المحاولة تلقائياً... أو ▲ ▼ للتنقل"
            message.visibility = View.VISIBLE
            skipStreak = 0
            scheduleRetry(20_000)
            return
        }
        skipStreak++
        message.text = "«${ch.name}» لا تعمل حالياً\nالانتقال إلى القناة التالية..."
        message.visibility = View.VISIBLE
        ui.removeCallbacks(skipRunnable)
        ui.postDelayed(skipRunnable, 2_000)
    }

    private fun autoZap() {
        index = (index + lastDir + channels.size) % channels.size
        retries = 0
        startChannel()
    }

    private fun zap(delta: Int) {
        if (channels.isEmpty()) return
        lastDir = if (delta < 0) -1 else 1
        skipStreak = 0
        ui.removeCallbacks(skipRunnable)
        index = (index + delta + channels.size) % channels.size
        retries = 0
        showOsd()
        // تأخير بسيط يسمح بالتنقل السريع بين عدة قنوات قبل بدء التحميل
        ui.removeCallbacks(zapRunnable)
        ui.postDelayed(zapRunnable, 350)
    }

    // ===== التلاوات الصوتية عبر خدمة الخلفية =====
    private var controller: androidx.media3.session.MediaController? = null
    private val isTv by lazy { packageManager.hasSystemFeature("android.software.leanback") }

    private fun startAudio(attachOnly: Boolean) {
        hideYoutube()
        player?.release(); player = null
        message.visibility = View.GONE
        loading.visibility = View.VISIBLE
        playerView.useController = true
        playerView.controllerShowTimeoutMs = 4_000
        playerView.defaultArtwork = androidx.core.content.ContextCompat.getDrawable(this, R.drawable.quran_art)
        askNotificationPermission()
        val c0 = controller
        if (c0 != null) { if (!attachOnly) loadAudioList(c0); return }
        val token = androidx.media3.session.SessionToken(this, android.content.ComponentName(this, AudioService::class.java))
        val future = androidx.media3.session.MediaController.Builder(this, token).buildAsync()
        future.addListener({
            val c = try { future.get() } catch (e: Exception) { loading.visibility = View.GONE; return@addListener }
            if (isDestroyed) { c.release(); return@addListener }
            controller = c
            playerView.player = c
            c.addListener(object : Player.Listener {
                override fun onMediaItemTransition(item: MediaItem?, reason: Int) {
                    item?.mediaId?.toIntOrNull()?.let { if (it in channels.indices) index = it }
                    showOsd()
                }
                override fun onPlaybackStateChanged(state: Int) {
                    loading.visibility = if (state == Player.STATE_BUFFERING) View.VISIBLE else View.GONE
                }
                override fun onPlayerError(error: PlaybackException) {
                    // تلاوة لا تعمل: ننتقل للتي بعدها
                    if (c.hasNextMediaItem()) { c.seekToNextMediaItem(); c.prepare(); c.play() }
                }
            })
            if (attachOnly) { loading.visibility = View.GONE; c.currentMediaItem?.mediaId?.toIntOrNull()?.let { if (it in channels.indices) index = it }; showOsd() }
            else loadAudioList(c)
        }, androidx.core.content.ContextCompat.getMainExecutor(this))
    }

    private fun stopBackgroundAudio() {
        controller?.let { it.stop(); it.release(); controller = null; playerView.player = player; return }
        if (!AudioService.running) return
        val token = androidx.media3.session.SessionToken(this, android.content.ComponentName(this, AudioService::class.java))
        val f = androidx.media3.session.MediaController.Builder(this, token).buildAsync()
        f.addListener({ try { f.get().run { stop(); release() } } catch (_: Exception) {} },
            androidx.core.content.ContextCompat.getMainExecutor(this))
    }

    /** قائمة التلاوات كلها في الخدمة لتُكمل تلقائياً من تلاوة إلى أخرى */
    private fun loadAudioList(c: androidx.media3.session.MediaController) {
        val items = channels.mapIndexed { i, ch ->
            MediaItem.Builder().setUri(ch.url).setMediaId(i.toString())
                .setMediaMetadata(androidx.media3.common.MediaMetadata.Builder()
                    .setTitle(ch.name).setArtist(ch.group).setDisplayTitle(ch.name).build())
                .build()
        }
        c.setMediaItems(items, index, 0L)
        c.prepare(); c.play()
        showOsd()
    }

    /** أندرويد 13+: إذن الإشعارات لتظهر أزرار التحكم في شريط الإشعارات وشاشة القفل */
    private fun askNotificationPermission() {
        if (android.os.Build.VERSION.SDK_INT >= 33 && !isTv &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED)
            requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 7)
    }

    private fun isAudio(url: String) = Regex("(?i)\\.(mp3|m4a|aac|ogg|opus|wav)(\\?|$)").containsMatchIn(url)

    private fun showOsd() {
        val ch = channels.getOrNull(index) ?: run {
            // فُتحت من الإشعار بعد فقدان القائمة: نعرض بيانات التلاوة من الخدمة
            controller?.mediaMetadata?.let { osdName.text = it.title ?: ""; osdSub.text = it.artist ?: ""; osd.alpha = 1f }
            return
        }
        osdName.text = if (ch.fav) "★ ${ch.name}" else ch.name
        osdSub.text = buildString {
            if (!ch.vod) append("${index + 1} / ${channels.size}")
            if (ch.group.isNotBlank()) { if (isNotEmpty()) append("  •  "); append(ch.group) }
            if (ch.vod && ch.sub.isNotBlank()) {
                if (isNotEmpty()) append("  •  ")
                append(if (ch.subLang == "ar") "ترجمة عربية" else "ترجمة: ${ch.subLang.ifBlank { "متوفرة" }}")
            }
        }
        osd.animate().cancel()
        osd.alpha = 1f
        ui.removeCallbacks(hideOsd)
        // أثناء الاستماع لتلاوة صوتية يبقى اسم التلاوة والقارئ ظاهراً
        if (!isAudio(ch.url)) ui.postDelayed(hideOsd, 4_000)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (yt?.visibility == View.VISIBLE) {
            when (keyCode) {
                KeyEvent.KEYCODE_DPAD_UP -> { episodeStep(-1); return true }
                KeyEvent.KEYCODE_DPAD_DOWN -> { episodeStep(1); return true }
                KeyEvent.KEYCODE_DPAD_LEFT -> { ytSeekBy(-10.0); return true }
                KeyEvent.KEYCODE_DPAD_RIGHT -> { ytSeekBy(10.0); return true }
                KeyEvent.KEYCODE_MEDIA_REWIND -> { ytSeekBy(-30.0); return true }
                KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> { ytSeekBy(30.0); return true }
                KeyEvent.KEYCODE_MEDIA_PREVIOUS -> { episodeStep(-1); return true }
                KeyEvent.KEYCODE_MEDIA_NEXT -> { episodeStep(1); return true }
                KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_MEDIA_PAUSE, KeyEvent.KEYCODE_MEDIA_PLAY -> { ytToggle(); return true }
                KeyEvent.KEYCODE_INFO -> { showOsd(); showBar(); return true }
            }
        }
        when (keyCode) {
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_CHANNEL_UP, KeyEvent.KEYCODE_PAGE_UP -> { zap(-1); return true }
            KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_CHANNEL_DOWN, KeyEvent.KEYCODE_PAGE_DOWN -> { zap(1); return true }
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
                event.startTracking()          // لتمييز الضغطة المطوّلة
                return true
            }
            KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_BOOKMARK, KeyEvent.KEYCODE_PROG_YELLOW -> { toggleFav(); return true }
            KeyEvent.KEYCODE_INFO, KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT -> { showOsd(); return true }
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_MEDIA_PAUSE, KeyEvent.KEYCODE_MEDIA_PLAY -> {
                player?.let { if (it.isPlaying) it.pause() else { it.seekToDefaultPosition(); it.play() } }
                return true
            }
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onKeyLongPress(keyCode: Int, event: KeyEvent): Boolean {
        if (isOk(keyCode)) { toggleFav(); return true }
        return super.onKeyLongPress(keyCode, event)
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
        if (isOk(keyCode)) {
            // ضغطة قصيرة: إعادة المحاولة إن كانت القناة متعطلة، وإلا إظهار المعلومات
            if (event.isTracking && !event.isCanceled) {
                if (yt?.visibility == View.VISIBLE) { if (ytBar.visibility == View.VISIBLE) ytToggle() else { showBar(); showOsd() } }
                else if (message.visibility == View.VISIBLE) retryNow() else showOsd()
            }
            return true
        }
        return super.onKeyUp(keyCode, event)
    }

    private fun isOk(k: Int) = k == KeyEvent.KEYCODE_DPAD_CENTER || k == KeyEvent.KEYCODE_ENTER ||
            k == KeyEvent.KEYCODE_NUMPAD_ENTER

    /** إضافة/إزالة القناة الحالية من المفضلة (تُحفظ في الواجهة عند الرجوع) */
    private fun toggleFav() {
        val ch = channels.getOrNull(index) ?: return
        ch.fav = !ch.fav
        ChannelStore.favChanges[ch.url] = ch.fav
        showOsd()
        android.widget.Toast.makeText(
            this, if (ch.fav) "★ أُضيفت إلى المفضلة" else "أُزيلت من المفضلة", android.widget.Toast.LENGTH_SHORT
        ).show()
    }

    override fun onStart() {
        super.onStart()
        if (wasPlaying && channels.getOrNull(index)?.let { Youtube.isYoutube(it.url) } == true) { startChannel(); return }
        if (wasPlaying) player?.let { if (!isVod) it.seekToDefaultPosition(); it.prepare(); it.play() }
    }

    override fun onStop() {
        if (controller != null) { super.onStop(); return }   // التلاوة تستمر في الخلفية والشاشة مطفأة
        wasPlaying = player != null || yt?.visibility == View.VISIBLE
        yt?.loadUrl("about:blank")
        ui.removeCallbacks(skipRunnable); ui.removeCallbacks(watchdog)
        savePosition()
        player?.pause()
        super.onStop()
    }

    override fun onResume() { super.onResume(); hideSystemBars() }

    override fun onDestroy() {
        ui.removeCallbacksAndMessages(null)   // يشمل التخطي التلقائي والمراقبة
        controller?.let {
            if (isTv && isFinishing) it.stop()        // التلفاز: الخروج يوقف التلاوة (لا شريط إشعارات)
            it.release()                               // الجوال: الخدمة تكمل التشغيل في الخلفية
        }
        controller = null
        player?.release()
        player = null
        yt?.destroy()
        super.onDestroy()
    }

    private fun hideSystemBars() {
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = (View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_STABLE or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION)
    }
}
