package com.qanawati.world

import android.app.PendingIntent
import android.content.Intent
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

/**
 * خدمة تشغيل التلاوات الصوتية في الخلفية:
 * تستمر التلاوة والشاشة مطفأة أو عند الخروج من التطبيق (على الجوال)،
 * مع أزرار تحكم في شريط الإشعارات وشاشة القفل وسماعات البلوتوث.
 */
@androidx.annotation.OptIn(UnstableApi::class)
class AudioService : MediaSessionService() {
    private var session: MediaSession? = null

    companion object {
        /** هل الخدمة تعمل الآن (لإيقاف التلاوة عند تشغيل قناة أو فيديو) */
        @Volatile var running = false
    }

    override fun onCreate() {
        super.onCreate()
        running = true
        val http = DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(20_000).setReadTimeoutMs(30_000)
            .setUserAgent("QanawatiWorld/1.0 (Android)")
        val player = ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(http))
            // صوت كلام، وإيقاف تلقائي عند فصل السماعة، وإبقاء المعالج والشبكة يعملان مع إطفاء الشاشة
            .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_SPEECH).build(), true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()
        // الضغط على الإشعار يفتح شاشة التشغيل
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, PlayerActivity::class.java).putExtra("attach", true).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        session = MediaSession.Builder(this, player).setSessionActivity(open).build()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    /** إن أُغلق التطبيق من قائمة التطبيقات الأخيرة والتلاوة متوقفة، نوقف الخدمة */
    override fun onTaskRemoved(rootIntent: Intent?) {
        val p = session?.player
        if (p == null || !p.playWhenReady || p.mediaItemCount == 0) stopSelf()
    }

    override fun onDestroy() {
        running = false
        session?.run { player.release(); release() }
        session = null
        super.onDestroy()
    }
}
