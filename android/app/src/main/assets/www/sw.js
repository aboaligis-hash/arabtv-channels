// Service Worker لنسخة الويب: يحفظ ملفات الواجهة لتعمل دون اتصال
var C = 'qanawati-v8';
var FILES = ['./', 'index.html', 'style.css', 'app.js', 'compat.js', 'countries.js', 'lib/hls.min.js', 'icon.svg', 'globe.svg', 'quran.svg', 'quran.json', 'lessons.svg', 'lessons.json', 'icons/live.svg', 'icons/quran.svg', 'icons/video.svg', 'icons/lessons.svg', 'icons/search.svg', 'icons/chevron.svg', 'icons/sunnah.svg', 'icons/stories.svg', 'icons/vlessons.svg', 'icons/fbwatch.svg'];
self.addEventListener('install', function (e) { e.waitUntil(caches.open(C).then(function (c) { return c.addAll(FILES); })); self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (e) {
  var u = new URL(e.request.url);
  if (u.origin !== location.origin) return;           // روابط البث والقوائم لا تُخزَّن هنا
  e.respondWith(fetch(e.request).then(function (r) {   // الشبكة أولاً ثم النسخة المخزنة
    var copy = r.clone(); caches.open(C).then(function (c) { c.put(e.request, copy); }); return r;
  }).catch(function () { return caches.match(e.request); }));
});
