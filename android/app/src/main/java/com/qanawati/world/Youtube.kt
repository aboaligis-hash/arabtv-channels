package com.qanawati.world

import android.net.Uri

/**
 * قنوات يوتيوب (مثل ماسبيرو زمان): لا يمكن تشغيلها بالمشغل العادي.
 * تُشغَّل داخل التطبيق في مشغل يوتيوب مدمج (IFrame الرسمي).
 */
object Youtube {
    private val RE = Regex("""(?i)^https?://(www\.|m\.)?(youtube\.com|youtu\.be)/""")
    /** نطاق الصفحة المضيفة للمشغل (يُرسل كـ Referer/origin كما تطلب يوتيوب) */
    const val ORIGIN = "https://appassets.androidplatform.net"

    fun isYoutube(url: String) = RE.containsMatchIn(url)

    /** رابط التضمين المناسب: فيديو محدد أو البث المباشر الحالي لقناة */
    fun embedUrl(url: String): String {
        val u = Uri.parse(url)
        val id = u.getQueryParameter("v")
            ?: Regex("""youtu\.be/([\w-]{6,})""").find(url)?.groupValues?.get(1)
            ?: Regex("""/(?:live|embed|shorts)/([\w-]{6,})""").find(url)?.groupValues?.get(1)?.takeIf { it != "live_stream" }
        if (id != null) return "https://www.youtube.com/embed/$id?autoplay=1&playsinline=1&rel=0&controls=0&enablejsapi=1&origin=$ORIGIN"
        val channel = Regex("""/channel/(UC[\w-]+)""").find(url)?.groupValues?.get(1)
        if (channel != null) return "https://www.youtube.com/embed/live_stream?channel=$channel&autoplay=1&playsinline=1&controls=0&enablejsapi=1&origin=$ORIGIN"
        return url
    }

    /** صفحة HTML تحتوي إطار يوتيوب بملء الشاشة */
    fun embedPage(url: String): String = """<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{position:fixed;top:0;left:0;width:100%;height:100%;border:0}</style>
</head><body><iframe id="f" src="${embedUrl(url)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></body></html>"""
}
