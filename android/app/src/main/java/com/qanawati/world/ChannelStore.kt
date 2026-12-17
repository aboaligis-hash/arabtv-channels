package com.qanawati.world

import org.json.JSONArray

/** قناة واحدة كما تُرسلها الواجهة */
data class Channel(
    val name: String, val url: String, val logo: String,
    val group: String, val userAgent: String, val referrer: String,
    var fav: Boolean = false
)

/** مخزن مشترك بين الواجهة والمشغل (داخل نفس العملية، بدون حدود حجم Intent) */
object ChannelStore {
    @Volatile var channels: List<Channel> = emptyList()
    /** نتائج التشغيل التي تُعاد للواجهة: الرابط → true (يعمل) أو false (فشل) */
    val results = java.util.concurrent.ConcurrentHashMap<String, Boolean>()
    /** تغييرات المفضلة من داخل المشغل: الرابط → مضافة/مزالة */
    val favChanges = java.util.concurrent.ConcurrentHashMap<String, Boolean>()

    fun load(json: String) {
        val arr = JSONArray(json)
        channels = List(arr.length()) { i ->
            val o = arr.getJSONObject(i)
            Channel(
                o.optString("name"), o.optString("url"), o.optString("logo"),
                o.optString("group"), o.optString("ua"), o.optString("ref"),
                o.optBoolean("fav")
            )
        }
    }
}
