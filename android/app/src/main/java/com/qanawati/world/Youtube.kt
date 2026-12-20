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

    // منصات تُشغَّل عبر مشغلها المدمج: YouTube و Dailymotion و PeerTube و Internet Archive
    private val EMBED_RE = Regex("""(?i)dailymotion\.com/video/|/videos/embed/|archive\.org/embed/""")
    /** صفحات بث رسمية تُفتح كما هي (مثل maspero.eg/stream/6) لأن أصحابها يقصرون البث على موقعهم */
    private val PAGE_RE = Regex("""(?i)^https?://(www\.)?maspero\.eg/stream/\d+""")
    fun isPage(url: String) = PAGE_RE.containsMatchIn(url)
    fun isYoutube(url: String) = RE.containsMatchIn(url) || EMBED_RE.containsMatchIn(url) || isPage(url)

    /** سكربت يُحقن في صفحة البث الرسمية: يعرض المشغل فقط بملء الشاشة ويشغّله بالصوت */
    val PAGE_INJECT = """(function(){
  /* صفحة البث الرسمية: نعرض مشغل البث فقط بملء الشاشة ونخفي باقي الصفحة */
  if (!document.getElementById('qw-style')) {
    var st = document.createElement('style'); st.id = 'qw-style';
    st.textContent =
      'html,body{background:#000!important;overflow:hidden!important;margin:0!important}' +
      'body *{visibility:hidden!important}' +
      '.dailymotion-player-root,.dailymotion-player-root *{visibility:visible!important}' +
      '.dailymotion-player-root{position:fixed!important;top:0!important;left:0!important;width:100vw!important;height:100vh!important;' +
      'padding:0!important;margin:0!important;z-index:2147483647!important;background:#000!important}' +
      '.dailymotion-player-wrapper{position:absolute!important;top:0!important;left:0!important;right:auto!important;bottom:auto!important;' +
      'width:100%!important;height:100%!important;transform:none!important;border-radius:0!important;box-shadow:none!important}' +
      'iframe.dailymotion-player{width:100%!important;height:100%!important}' +
      '.dailymotion-player-close-compliant-button{display:none!important}';
    (document.head || document.documentElement).appendChild(st);
  }
  var root = document.querySelector('.dailymotion-player-root');
  if (root) root.scrollIntoView({ block: 'start' });
  /* تشغيل بالصوت عبر واجهة مشغل Dailymotion الرسمية في الصفحة */
  try { if (window.dailymotion && dailymotion.getPlayer) dailymotion.getPlayer().then(function (p) { p.setMute(false); p.play(); }); } catch (e) {}
  return !!root;
})();"""

    /** رابط التضمين المناسب: فيديو محدد أو البث المباشر الحالي لقناة */
    fun embedUrl(url: String): String {
        Regex("""(?i)dailymotion\.com/video/([a-z0-9]+)""").find(url)?.let {
            return "https://www.dailymotion.com/embed/video/${it.groupValues[1]}?autoplay=1"
        }
        if (Regex("""(?i)/videos/embed/|archive\.org/embed/""").containsMatchIn(url))
            return url + (if ('?' in url) "&" else "?") + "autoplay=1"
        val u = Uri.parse(url)
        val id = u.getQueryParameter("v")
            ?: Regex("""youtu\.be/([\w-]{6,})""").find(url)?.groupValues?.get(1)
            ?: Regex("""/(?:live|embed|shorts)/([\w-]{6,})""").find(url)?.groupValues?.get(1)?.takeIf { it != "live_stream" }
        // قائمة تشغيل (مسلسل كامل): يوتيوب يشغّل الحلقات تباعاً بنفسه
        val list = u.getQueryParameter("list")
        if (id == null && list != null && u.getQueryParameter("v") == null)
            return "https://www.youtube.com/embed/videoseries?list=$list&autoplay=1&playsinline=1&rel=0&controls=0&cc_load_policy=0&iv_load_policy=3&enablejsapi=1&origin=$ORIGIN"
        if (id != null) return "https://www.youtube.com/embed/$id?autoplay=1&playsinline=1&rel=0&controls=0&cc_load_policy=0&iv_load_policy=3&enablejsapi=1&origin=$ORIGIN"
        val channel = Regex("""/channel/(UC[\w-]+)""").find(url)?.groupValues?.get(1)
        if (channel != null) return "https://www.youtube.com/embed/live_stream?channel=$channel&autoplay=1&playsinline=1&controls=0&cc_load_policy=0&iv_load_policy=3&enablejsapi=1&origin=$ORIGIN"
        return url
    }

    /** صفحة HTML تحتوي إطار يوتيوب بملء الشاشة */
    fun embedPage(url: String): String = """<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{position:fixed;top:0;left:0;width:100%;height:100%;border:0}</style>
</head><body><iframe id="f" src="${embedUrl(url)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>
<script>
// إيقاف الترجمة النصية التلقائية في يوتيوب: نرسل الأمر عدة مرات لأن وحدة الترجمة تُحمَّل بعد بدء التشغيل
(function(){var f=document.getElementById('f'),n=0;
function cmd(fn,args){try{f.contentWindow.postMessage(JSON.stringify({event:'command',func:fn,args:args||[]}),'*');}catch(e){}}
// إبلاغ التطبيق عند انتهاء الفيديو لينتقل للحلقة التالية
var done=false,cur=0,dur=0,ps=-1;
// إرسال الوقت الحالي والمدة وحالة التشغيل للتطبيق كل نصف ثانية (لشريط التقدم)
setInterval(function(){try{Host.progress(cur,dur,ps);}catch(x){}},500);
window.addEventListener('message',function(e){var d;try{d=typeof e.data==='string'?JSON.parse(e.data):e.data;}catch(x){return;}
  if(!d)return;var st=d.event==='onStateChange'?d.info:(d.event==='infoDelivery'&&d.info?d.info.playerState:null);
  if((d.event==='infoDelivery'||d.event==='initialDelivery')&&d.info){var i=d.info;
    if(typeof i.currentTime==='number')cur=i.currentTime; if(typeof i.duration==='number'&&i.duration>0)dur=i.duration;
    if(typeof i.playerState==='number')ps=i.playerState;}
  if(typeof st==='number')ps=st;
  if(st===0&&!done){done=true;try{Host.ended();}catch(x){}}
  if(st===1)done=false;});
var t=setInterval(function(){
  try{f.contentWindow.postMessage(JSON.stringify({event:'listening',id:1}),'*');}catch(e){}
  cmd('unloadModule',['captions']);cmd('unloadModule',['cc']);cmd('setOption',['captions','track',{}]);
  if(++n>40)clearInterval(t);},1500);
// نبقي الاستماع للأحداث فعّالاً
setInterval(function(){try{f.contentWindow.postMessage(JSON.stringify({event:'listening',id:1}),'*');}catch(e){}},10000);})();
</script></body></html>"""
}
