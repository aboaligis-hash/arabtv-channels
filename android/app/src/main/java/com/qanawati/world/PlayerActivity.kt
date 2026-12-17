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
import androidx.media3.ui.PlayerView
import kotlin.math.abs

/**
 * مشغل البث (ExoPlayer):
 * - ▲ / ▼ أو CH+ / CH- : القناة السابقة / التالية
 * - OK : إظهار معلومات القناة أو إعادة المحاولة
 * - ضغطة مطوّلة على OK (أو زر القائمة ☰) : إضافة/إزالة من المفضلة
 * - رجوع : العودة للقائمة
 * - على المحمول: اسحب للأعلى/للأسفل للتنقل، والمس لإظهار المعلومات
 * إعادة اتصال تلقائية عند انقطاع الشبكة أو تعثر البث، فلا يتوقف التشغيل.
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

        if (channels.isEmpty()) { finish(); return }
        index = intent.getIntExtra("index", 0).coerceIn(0, channels.size - 1)

        // إيماءات اللمس للمحمول
        val gestures = GestureDetector(this, object : GestureDetector.SimpleOnGestureListener() {
            override fun onDown(e: MotionEvent) = true
            override fun onLongPress(e: MotionEvent) = toggleFav()
            override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
                if (message.visibility == View.VISIBLE) retryNow() else showOsd(); return true
            }
            override fun onFling(e1: MotionEvent?, e2: MotionEvent, vx: Float, vy: Float): Boolean {
                if (e1 == null) return false
                val dy = e2.y - e1.y
                if (abs(dy) > 120 && abs(dy) > abs(e2.x - e1.x)) { zap(if (dy < 0) 1 else -1); return true }
                return false
            }
        })
        playerView.setOnTouchListener { _, ev -> gestures.onTouchEvent(ev) }

        startChannel()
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
        ui.removeCallbacks(retryRunnable)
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
            setLiveConfiguration(MediaItem.LiveConfiguration.Builder().setTargetOffsetMs(C.TIME_UNSET).build())
        }.build()
        p.setMediaItem(item)
        p.prepare()
    }

    private val listener = object : Player.Listener {
        override fun onPlaybackStateChanged(state: Int) {
            when (state) {
                Player.STATE_BUFFERING -> loading.visibility = View.VISIBLE
                Player.STATE_READY -> {
                    loading.visibility = View.GONE
                    message.visibility = View.GONE
                    retries = 0
                    ChannelStore.results[channels[index].url] = true
                }
                // البث المباشر لا يجب أن ينتهي؛ إن انتهى نعيد الاتصال
                Player.STATE_ENDED -> scheduleRetry(1_000)
                else -> {}
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            val p = player ?: return
            if (error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
                p.seekToDefaultPosition(); p.prepare(); return
            }
            if (retries < maxRetries) {
                retries++
                scheduleRetry(1_500L * retries)
            } else {
                loading.visibility = View.GONE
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
        player?.let { it.seekToDefaultPosition(); it.prepare(); it.play() }
    }

    private fun scheduleRetry(delay: Long) {
        ui.removeCallbacks(retryRunnable)
        ui.postDelayed(retryRunnable, delay)
    }

    private fun retryNow() {
        retries = 0
        startChannel()
    }

    private fun zap(delta: Int) {
        if (channels.isEmpty()) return
        index = (index + delta + channels.size) % channels.size
        retries = 0
        showOsd()
        // تأخير بسيط يسمح بالتنقل السريع بين عدة قنوات قبل بدء التحميل
        ui.removeCallbacks(zapRunnable)
        ui.postDelayed(zapRunnable, 350)
    }

    private fun showOsd() {
        val ch = channels[index]
        osdName.text = if (ch.fav) "★ ${ch.name}" else ch.name
        osdSub.text = buildString {
            append("${index + 1} / ${channels.size}")
            if (ch.group.isNotBlank()) append("  •  ").append(ch.group)
        }
        osd.animate().cancel()
        osd.alpha = 1f
        ui.removeCallbacks(hideOsd)
        ui.postDelayed(hideOsd, 4_000)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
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
                if (message.visibility == View.VISIBLE) retryNow() else showOsd()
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
        if (wasPlaying) player?.let { it.seekToDefaultPosition(); it.prepare(); it.play() }
    }

    override fun onStop() {
        wasPlaying = player != null
        player?.pause()
        super.onStop()
    }

    override fun onResume() { super.onResume(); hideSystemBars() }

    override fun onDestroy() {
        ui.removeCallbacksAndMessages(null)
        player?.release()
        player = null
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
