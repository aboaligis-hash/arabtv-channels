/* حقيبة المؤمن — منطق التطبيق
 * - زرّان فقط: «الدول» و«الكل».
 * - القوائم تُجلب حيّة من مصدر iptv-org (يُحدَّث يومياً بقنوات جديدة) مع عدة مرايا احتياطية
 *   ونسخة مخزنة محلياً؛ فلا يتوقف التطبيق حتى لو تعطل أحد المصادر أو انقطع الإنترنت مؤقتاً.
 * - تنقل كامل بأسهم الريموت (D-pad) + دعم اللمس للمحمول.
 */
(function () {
  'use strict';

  // ===== المصادر (بالترتيب؛ إذا فشل الأول يُجرَّب التالي) =====
  var OWN_REPO = 'https://raw.githubusercontent.com/aboaligis-hash/arabtv-channels/main/';
  var MIRRORS = [
    'https://iptv-org.github.io/iptv/',
    'https://raw.githubusercontent.com/iptv-org/iptv/gh-pages/',
    'https://cdn.jsdelivr.net/gh/iptv-org/iptv@gh-pages/',
    OWN_REPO + 'mirror/'            // نسخة احتياطية تُحدَّث يومياً في مستودعك عبر GitHub Actions
  ];
  var FEATURED = [OWN_REPO + 'channels.m3u', 'featured.m3u'];
  // مصدر أساسي ثانٍ: مشروع Free-TV (قنوات مجانية رسمية فقط) + نسختان احتياطيتان
  var FREETV = [
    'https://raw.githubusercontent.com/Free-TV/IPTV/master/playlist.m3u8',
    'https://cdn.jsdelivr.net/gh/Free-TV/IPTV@master/playlist.m3u8',
    OWN_REPO + 'mirror/freetv.m3u'
  ];
  var REFRESH_MS = 3 * 60 * 60 * 1000;   // تحديث القوائم في الخلفية كل 3 ساعات
  var PAGE = 90;                           // عدد البطاقات التي تُرسم في كل دفعة

  var CATEGORY_AR = {
    animation: 'رسوم متحركة', auto: 'سيارات', business: 'أعمال', classic: 'كلاسيك', comedy: 'كوميديا',
    cooking: 'طبخ', culture: 'ثقافة', documentary: 'وثائقي', education: 'تعليم', entertainment: 'ترفيه',
    family: 'عائلة', general: 'عامة', kids: 'أطفال', legislative: 'برلمانية', lifestyle: 'لايف ستايل',
    movies: 'أفلام', music: 'موسيقى', news: 'أخبار', outdoor: 'طبيعة', public: 'عامة', relax: 'استرخاء',
    religious: 'دينية', science: 'علوم', series: 'مسلسلات', shop: 'تسوق', sports: 'رياضة', travel: 'سفر',
    weather: 'طقس', undefined: 'منوعة', interactive: 'تفاعلية'
  };

  var $ = function (id) { return document.getElementById(id); };
  var grid = $('grid'), titleEl = $('title'), countEl = $('count'), searchEl = $('search'),
      backBtn = $('back'), statusEl = $('status');
  var isNative = !!window.Android;
  var regionAr = null;
  try { regionAr = new Intl.DisplayNames(['ar'], { type: 'region' }); } catch (e) {}

  var state = {
    tab: 'countries',     // countries | all
    view: 'countries',    // countries | channels
    country: null,
    items: [],            // العناصر بعد الفلترة
    source: [],           // العناصر قبل البحث
    rendered: 0,
    lastFocus: {}         // آخر عنصر مُركَّز عليه في كل شاشة
  };
  var failed = loadJSON('failed', {});   // القنوات التي فشلت مؤخراً (تُنقل لآخر القائمة)
  var favs = loadJSON('favs', []);       // القنوات المفضلة (محفوظة في الجهاز وتبقى بعد التحديث)
  var lastPlayed = [];                   // آخر قائمة أُرسلت للمشغل (لإضافة المفضلة من داخله)

  // ===================== التخزين =====================
  function loadJSON(k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } }
  function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  var dbP = null;
  function db() {
    if (dbP) return dbP;
    dbP = new Promise(function (res) {
      if (!window.indexedDB) return res(null);
      var r = indexedDB.open('qanawati', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('cache'); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { res(null); };
    });
    return dbP;
  }
  function cacheGet(key) {
    return db().then(function (d) {
      if (!d) return null;
      return new Promise(function (res) {
        var q = d.transaction('cache').objectStore('cache').get(key);
        q.onsuccess = function () { res(q.result || null); };
        q.onerror = function () { res(null); };
      });
    });
  }
  function cachePut(key, text) {
    return db().then(function (d) {
      if (!d) return;
      try { d.transaction('cache', 'readwrite').objectStore('cache').put({ t: Date.now(), text: text }, key); } catch (e) {}
    });
  }

  // ===================== الجلب مع المرايا =====================
  function fetchText(url, ms) {
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { ctrl && ctrl.abort(); }, ms || 20000);
    return fetch(url, { cache: 'no-cache', signal: ctrl && ctrl.signal }).then(function (r) {
      clearTimeout(timer);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    }).then(function (t) {
      if (t.indexOf('#EXTINF') < 0 && t.indexOf('#EXTM3U') < 0) throw new Error('not m3u');
      return t;
    });
  }
  function fetchFirst(urls) {
    var i = 0;
    function next(err) {
      if (i >= urls.length) return Promise.reject(err || new Error('no source'));
      return fetchText(urls[i++]).catch(next);
    }
    return next();
  }
  /** يعيد النسخة المخزنة فوراً (إن وجدت) ثم يحدّث في الخلفية؛ onUpdate تُستدعى عند وصول نسخة أحدث */
  // روابط القوائم الخاصة: في تطبيق أندرويد تُجلب عبر وكيل داخلي (/proxy) لأن كثيراً من خوادم IPTV لا تسمح بالجلب من المتصفح
  function userUrl(u) { return isNative ? '/proxy?url=' + encodeURIComponent(u) : u; }
  var forceRefresh = false;   // يُفعَّل عند الضغط على زر التحديث
  function getPlaylist(path, onUpdate) {
    var urls = path === '@featured' ? FEATURED : path === '@freetv' ? FREETV : path.indexOf('user:') === 0 ? [userUrl(path.slice(5))] : MIRRORS.map(function (m) { return m + path; });
    return cacheGet(path).then(function (c) {
      var fresh = function () {
        // زر التحديث: نتجاوز النسخ المؤقتة في خوادم GitHub (تبقى حتى 5 دقائق بعد أي تعديل)
        var list = forceRefresh ? urls.map(function (u) {
          return /^https?:/.test(u) && u.indexOf('/proxy?') < 0 ? u + (u.indexOf('?') < 0 ? '?' : '&') + 't=' + Date.now() : u;
        }) : urls;
        return fetchFirst(list).then(function (t) { cachePut(path, t); return t; });
      };
      if (forceRefresh) return fresh().catch(function (e) { if (c && c.text) return c.text; throw e; });
      if (c && c.text) {
        if (Date.now() - c.t > REFRESH_MS) {
          fresh().then(function (t) { if (t !== c.text && onUpdate) onUpdate(t); }).catch(function () {});
        }
        return c.text;
      }
      return fresh();
    });
  }

  // ===================== قراءة M3U =====================
  function attr(line, name) {
    var m = line.match(new RegExp(name + '="([^"]*)"'));
    return m ? m[1] : '';
  }
  var EXTERNAL_RE = /^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be|twitch\.tv|facebook\.com|fb\.watch|dailymotion\.com\/video|vimeo\.com|tiktok\.com|instagram\.com|x\.com|twitter\.com|maspero\.eg\/stream)/i;
  function parseM3U(text, extra) {
    var out = [], lines = text.split(/\r?\n/), cur = null, seen = {};
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i].trim();
      if (!l) continue;
      if (l.indexOf('#EXTINF') === 0) {
        var comma = l.lastIndexOf('",');
        var name = comma > 0 ? l.slice(comma + 2) : l.slice(l.indexOf(',') + 1);
        cur = {
          name: cleanName(name),
          logo: attr(l, 'tvg-logo'),
          group: attr(l, 'group-title'),
          ua: attr(l, 'http-user-agent'),
          ref: attr(l, 'http-referrer'),
          id: attr(l, 'tvg-id'),
          country: attr(l, 'tvg-country')
        };
      } else if (l.indexOf('#EXTVLCOPT:http-user-agent=') === 0 && cur) {
        cur.ua = l.split('=').slice(1).join('=');
      } else if (l.indexOf('#EXTVLCOPT:http-referrer=') === 0 && cur) {
        cur.ref = l.split('=').slice(1).join('=');
      } else if (l[0] !== '#' && cur) {
        // قنوات تُحوَّل لمواقع خارجية (يوتيوب، Twitch، فيسبوك...) لا تُعرض
        if (EXTERNAL_RE.test(l) || /^unavailable:/i.test(l)) { cur = null; continue; }
        cur.url = l;
        if (!seen[l]) { seen[l] = 1; if (extra) extra(cur); out.push(cur); }
        cur = null;
      }
    }
    return out;
  }
  var freeCache = { text: null, list: [] };
  function freeList(text) {
    if (freeCache.text !== text) freeCache = { text: text, list: parseM3U(text || '', function (c) { c.src = 'Free-TV'; }) };
    return freeCache.list;
  }
  function freeForCountry(text, code) {
    var cc = code === 'uk' ? 'GB' : code.toUpperCase();
    return freeList(text).filter(function (c) { return (c.country || '').toUpperCase() === cc && !/^VOD/i.test(c.group || ''); });
  }
  function cleanName(n) {
    return n.replace(/\s*\[(Not 24\/7|Geo-blocked)\]\s*/gi, ' ').replace(/[\u24B6-\u24E9]/g, '')
            .replace(/\s*\((\d{3,4}p|SD|HD)\)\s*/gi, ' ').replace(/\s+/g, ' ').trim();
  }
  function groupAr(g) {
    if (!g) return '';
    return g.split(';').map(function (x) { return CATEGORY_AR[x.trim().toLowerCase()] || x.trim(); }).join(' • ');
  }
  function sortWorkingFirst(list) {
    // القنوات التي فشلت خلال آخر 12 ساعة تُنقل لآخر القائمة
    var now = Date.now();
    return list.map(function (c, i) { c._i = i; return c; }).sort(function (a, b) {
      var fa = failed[a.url] && now - failed[a.url] < 432e5 ? 1 : 0;
      var fb = failed[b.url] && now - failed[b.url] < 432e5 ? 1 : 0;
      return fa - fb || a._i - b._i;
    });
  }

  // ===================== واجهة =====================
  function countryName(code, en) {
    if (code === 'int') return 'قنوات دولية';
    try { return (regionAr && regionAr.of(code.toUpperCase())) || en; } catch (e) { return en; }
  }
  function colorFor(s) {
    var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    return 'linear-gradient(135deg,hsl(' + h + ',70%,45%),hsl(' + ((h + 40) % 360) + ',70%,35%))';
  }
  function placeholder(name) {
    var d = document.createElement('div');
    d.className = 'ph'; d.style.background = colorFor(name);
    d.textContent = ((name || '?').trim().replace(/^ال(?=..)/, '').charAt(0) || '?').toUpperCase();
    return d;
  }
  function makeCard(item, idx) {
    if (item.kind === 'section' || item.kind === 'sub') {
      var row = document.createElement('button');
      row.className = 'card section-row focusable';
      row.dataset.idx = idx;
      row.innerHTML = '<img class="sec-icon" alt="" src="icons/' + item.icon + '.svg"><span class="sec-text"><b></b><small></small></span><img class="sec-go" alt="" src="icons/chevron.svg">';
      row.querySelector('b').textContent = item.title;
      row.querySelector('small').textContent = item.sub;
      return row;
    }
    var b = document.createElement('button');
    b.className = 'card focusable' + (item.kind === 'country' ? ' country' : item.cover ? ' film' : '');
    b.dataset.idx = idx;
    var logo = document.createElement('div'); logo.className = 'logo';
    if (item.logo) {
      var img = new Image();
      img.loading = 'lazy'; img.decoding = 'async'; img.alt = ''; img.referrerPolicy = 'no-referrer';
      img.onerror = function () { logo.innerHTML = ''; logo.appendChild(placeholder(item.title)); };
      img.src = item.logo;
      logo.appendChild(img);
    } else logo.appendChild(placeholder(item.title));
    var n = document.createElement('div'); n.className = 'name'; n.textContent = item.title;
    b.appendChild(logo); b.appendChild(n);
    if (item.sub) { var s = document.createElement('div'); s.className = 'sub'; s.textContent = item.sub; b.appendChild(s); }
    if (item.kind === 'channel' && isFav(item.ch.url)) { var st = document.createElement('span'); st.className = 'fav-star'; st.textContent = '★'; b.appendChild(st); }
    if (item.badge) { var bd = document.createElement('span'); bd.className = 'badge'; bd.textContent = item.badge; b.appendChild(bd); }
    return b;
  }
  function showStatus(html) { statusEl.innerHTML = html; statusEl.classList.remove('hidden'); }
  function hideStatus() { statusEl.classList.add('hidden'); }
  function loading(msg) {
    grid.innerHTML = '';
    for (var i = 0; i < 12; i++) { var s = document.createElement('div'); s.className = 'skeleton'; grid.appendChild(s); }
    showStatus('<div class="spinner"></div>' + (msg || 'جارٍ التحميل...'));
  }
  var toastT;
  function toast(msg) {
    var t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toastT); toastT = setTimeout(function () { t.classList.add('hidden'); }, 3000);
  }

  function setItems(items, keepFocus) {
    state.source = items;
    applySearch(keepFocus);
  }
  /** توحيد النص للبحث: بلا أحرف كبيرة ولا علامات (é → e) ولا تشكيل عربي، وبلا مسافات أو رموز (+ . -)
   *  فيجد «CineÉmotion» قناة «Cine+ Emotion»، و«الجزيره» قناة «الجزيرة» */
  function norm(t) {
    t = String(t || '').toLowerCase();
    if (t.normalize) t = t.normalize('NFD');
    return t.replace(/[\u0300-\u036f\u064b-\u065f\u0670]/g, '')
            .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
            .replace(/[\s+._\-'’:|()\[\]/]+/g, '');
  }
  function applySearch(keepFocus) {
    var q = norm(searchEl.value);
    state.items = !q ? state.source : state.source.filter(function (it) {
      if (it._n === undefined) it._n = norm(it.title + ' ' + (it.sub || '') + ' ' + (it.alt || ''));
      return it._n.indexOf(q) >= 0;
    });
    countEl.textContent = state.items.length ? '(' + state.items.length + ')' : '';
    grid.innerHTML = ''; state.rendered = 0;
    grid.scrollTop = 0;
    hideStatus();
    if (!state.items.length) showStatus(q ? 'لا توجد نتائج' : 'لا توجد قنوات حالياً');
    renderMore(keepFocus ? (state.lastFocus[viewKey()] || 0) + 1 : PAGE);
  }
  function renderMore(min) {
    var target = Math.min(state.items.length, Math.max(state.rendered + PAGE, min || 0));
    var frag = document.createDocumentFragment();
    for (var i = state.rendered; i < target; i++) frag.appendChild(makeCard(state.items[i], i));
    grid.appendChild(frag);
    state.rendered = target;
  }
  grid.addEventListener('scroll', function () {
    if (grid.scrollTop + grid.clientHeight > grid.scrollHeight - 600) {
      renderMore();
    }
  });
  grid.addEventListener('focusin', function (e) {
    var idx = +e.target.dataset.idx;
    if (isNaN(idx)) return;
    state.lastFocus[viewKey()] = idx;
    if (idx > state.rendered - 25) renderMore();
  });
  grid.addEventListener('click', function (e) {
    var c = e.target.closest('.card'); if (!c) return;
    open(+c.dataset.idx);
  });

  function viewKey() { return state.tab + ':' + state.view + ':' + (state.country || ''); }

  // ===================== الشاشات =====================
  function setTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('active', t.dataset.tab === tab); });
    searchEl.value = '';
    saveJSON('tab', tab);
    if (['home', 'search', 'quran', 'qvideo', 'lessons', 'qlive'].indexOf(tab) < 0) tab = state.tab = 'home';
    grid.classList.toggle('home', tab === 'home'); document.body.classList.remove('at-subs');
    document.body.classList.toggle('at-home', tab === 'home');
    if (tab === 'home') { chipsEl.classList.add('hidden'); showHome(); return; }
    // الأقسام: زر الرجوع ظاهر دائماً للعودة للرئيسية
    setTimeout(function () { backBtn.classList.remove('hidden'); }, 0);
    if (SUB_TABS.indexOf(tab) >= 0) { showSubs(tab); return; }   // التطبيق: القرآن والمرئيات والدروس والبحث   // تبويب محذوف (مثل مكتبة الأفلام)
    document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('active', t.dataset.tab === tab); });
    chipsEl.classList.toggle('hidden', tab !== 'movies' && tab !== 'search');

    if (tab === 'countries') showCountries(); else if (tab === 'favorites') showFavorites(); else if (tab === 'movies') showMovies(); else if (tab === 'search') showSearch(); else showAll();
  }

  var countryCounts = loadJSON('countryCounts', {});
  function showCountries(keepFocus) {
    state.view = 'countries'; state.country = null;
    backBtn.classList.add('hidden');
    titleEl.textContent = 'اختر الدولة';
    searchEl.placeholder = 'ابحث عن دولة...';
    var list = window.COUNTRIES.map(function (c) {
      return {
        kind: 'country', code: c[0], title: countryName(c[0], c[1]), alt: c[1],
        logo: c[0] === 'int' ? 'globe.svg' : 'https://flagcdn.com/w160/' + c[0] + '.png',
        sub: countryCounts[c[0]] ? countryCounts[c[0]] + ' قناة' : ''
      };
    });
    // الدول العربية أولاً ثم الباقي أبجدياً بالعربية
    var arab = ['sa','eg','ae','kw','qa','bh','om','ye','iq','sy','jo','lb','ps','ly','tn','dz','ma','sd','mr','so','dj','km'];
    list.sort(function (a, b) {
      var ia = arab.indexOf(a.code), ib = arab.indexOf(b.code);
      if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      if (a.code === 'int') return -1; if (b.code === 'int') return 1;
      return a.title.localeCompare(b.title, 'ar');
    });
    setItems(list, keepFocus);
    focusGrid(keepFocus);
  }

  function showCountry(code, name) {
    state.view = 'channels'; state.country = code;
    backBtn.classList.remove('hidden');
    titleEl.textContent = name;
    searchEl.value = ''; searchEl.placeholder = 'ابحث عن قناة...';
    loading('جارٍ تحميل قنوات ' + name + '...');
    var token = viewKey();
    var main = null, free = null;
    var render = function (keep) {
      if (viewKey() !== token) return;
      var list = main ? parseM3U(main) : [], seen = {};
      list.forEach(function (c) { seen[c.url] = 1; });
      if (free) freeForCountry(free, code).forEach(function (c) { if (!seen[c.url]) { seen[c.url] = 1; list.push(c); } });
      if (!list.length && (!main || !free)) return;
      var items = sortWorkingFirst(list).map(toChannelItem);
      countryCounts[code] = items.length; saveJSON('countryCounts', countryCounts);
      setItems(items, keep);
      focusGrid(keep);
    };
    var pm = getPlaylist('countries/' + code + '.m3u', function (t) { main = t; render(true); }).then(function (t) { main = t; }).catch(function () {});
    var pf = getPlaylist('@freetv', function (t) { free = t; render(true); }).then(function (t) { free = t; }).catch(function () {});
    Promise.all([pm, pf]).then(function () {
      if (!main && !free) return offline(function () { showCountry(code, name); });
      render(false);
    });
  }

  function showAll() {
    state.view = 'channels'; state.country = null;
    backBtn.classList.add('hidden');
    titleEl.textContent = 'كل القنوات';
    searchEl.placeholder = 'ابحث في كل القنوات...';
    loading('جارٍ تحميل كل قنوات العالم...');
    var token = viewKey();
    var feat = '', all = '', free = '', mine = {};
    var render = function (keep) {
      if (viewKey() !== token) return;
      var items = [], userNames = {};
      // 1) قوائمي الخاصة أولاً
      userLists.forEach(function (l) {
        if (!mine[l.url]) return;
        parseM3U(mine[l.url], function (c) { c.featured = true; c.group = l.name + (c.group ? ' • ' + c.group : ''); userNames[nameKey(c.name)] = 1; })
          .forEach(function (c) { items.push(c); });
      });
      // 2) قنواتي المختارة (القناة المدرجة بالاسم فقط تُخفى إن وُجدت في قوائمي)
      if (feat) parseM3U(feat, function (c) { c.featured = true; }).forEach(function (c) {
        if (!(isPlaceholder(c.url) && userNames[nameKey(c.name)])) items.push(c);
      });
      var seen = {}; items.forEach(function (c) { seen[c.url] = 1; });
      if (all) parseM3U(all).forEach(function (c) { if (!seen[c.url]) { seen[c.url] = 1; items.push(c); } });
      if (free) freeList(free).forEach(function (c) { if (!seen[c.url]) { seen[c.url] = 1; items.push(c); } });
      if (!items.length) return;
      setItems(sortWorkingFirst(items).map(toChannelItem), keep);
      focusGrid(keep);
    };
    var pf = getPlaylist('@featured', function (t) { feat = t; render(true); }).then(function (t) { feat = t; }).catch(function () {});
    var pa = getPlaylist('index.m3u', function (t) { all = t; render(true); }).then(function (t) { all = t; }).catch(function () {});
    var pft = getPlaylist('@freetv', function (t) { free = t; render(true); }).then(function (t) { free = t; }).catch(function () {});
    var pu = userLists.map(function (l) {
      return getPlaylist('user:' + l.url, function (t) { mine[l.url] = t; render(true); })
        .then(function (t) { mine[l.url] = t; }).catch(function () {});
    });
    Promise.all([pf, pa, pft].concat(pu)).then(function () {
      if (!feat && !all && !free) return offline(showAll);
      render(false);
    });
  }

  // ===================== بحث الفيديو في منصات الإنترنت =====================
  // YouTube (عبر خوادم Invidious/Piped الوسيطة، بلا مفتاح) + Dailymotion + PeerTube + Internet Archive
  // النتائج تُشغَّل داخل التطبيق؛ X وإنستغرام وتيك توك وفيسبوك وGoogle تُفتح صفحات بحثها داخل التطبيق.
  var VS_SOURCES = [
    ['library', 'مكتبة التطبيق'], ['youtube', 'YouTube'], ['dailymotion', 'Dailymotion'], ['archive', 'Internet Archive'], ['peertube', 'PeerTube']
  ];
  var VS_EXTERNAL = [
    ['x', 'X', function (q) { return 'https://x.com/search?q=' + encodeURIComponent(q) + '&f=video'; }],
    ['instagram', 'Instagram', function (q) { return 'https://www.instagram.com/explore/search/keyword/?q=' + encodeURIComponent(q); }],
    ['tiktok', 'TikTok', function (q) { return 'https://www.tiktok.com/search/video?q=' + encodeURIComponent(q); }],
    ['facebook', 'Facebook', function (q) { return 'https://www.facebook.com/search/videos/?q=' + encodeURIComponent(q); }],
    ['google', 'Google فيديو', function (q) { return 'https://www.google.com/search?tbm=vid&q=' + encodeURIComponent(q); }]
  ];
  var vs = { q: '', filter: 'all', results: {}, errors: {}, token: 0 };

  function vsFetch(url, ms) {   // في تطبيق أندرويد عبر الوكيل الداخلي (بلا قيود CORS)
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { ctrl && ctrl.abort(); }, ms || 12000);
    return fetch(isNative ? '/proxy?url=' + encodeURIComponent(url) : url, { signal: ctrl && ctrl.signal })
      .then(function (r) { clearTimeout(timer); if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(function (t) { return JSON.parse(t); });
  }
  function fmtDur(s) {
    if (typeof s === 'string' && isNaN(+s)) return s;   // مدة جاهزة مثل «36:01» أو «مباشر»
    s = Math.round(+s || 0); if (!s) return '';
    var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60, p = function (n) { return (n < 10 ? '0' : '') + n; };
    return h ? h + ':' + p(m) + ':' + p(x) : m + ':' + p(x);
  }
  function vItem(src, title, url, thumb, dur, by) {
    return { kind: 'channel', cover: true, title: title, logo: thumb, badge: src, alt: src + ' ' + (by || ''), by: by || '',
             sub: [by, fmtDur(dur)].filter(Boolean).join(' • '),
             ch: { name: title, url: url, logo: thumb, group: src + (by ? ' • ' + by : '') }, src: src };
  }

  // ---- YouTube بلا مفتاح: نجرّب خوادم Invidious ثم Piped، ونتذكر آخر خادم نجح ----
  var INV_DEFAULT = ['https://inv.nadeko.net', 'https://invidious.nerdvpn.de', 'https://yewtu.be', 'https://invidious.privacyredirect.com'];
  var PIPED_DEFAULT = ['https://pipedapi.kavin.rocks', 'https://pipedapi.adminforge.de', 'https://api.piped.private.coffee'];
  function ytServers() {
    var saved = loadJSON('ytServers', null);
    if (saved && Date.now() - saved.t < 24 * 3600 * 1000) return Promise.resolve(saved);
    var inv = vsFetch('https://api.invidious.io/instances.json?sort_by=health', 10000).then(function (list) {
      return list.filter(function (x) { return x[1] && x[1].api && x[1].type === 'https'; }).map(function (x) { return x[1].uri; }).slice(0, 8);
    }).catch(function () { return []; });
    var pip = vsFetch('https://piped-instances.kavin.rocks/', 10000).then(function (list) {
      return list.map(function (x) { return x.api_url; }).filter(Boolean).slice(0, 6);
    }).catch(function () { return []; });
    return Promise.all([inv, pip]).then(function (r) {
      var s = { t: Date.now(), inv: r[0].length ? r[0] : INV_DEFAULT, piped: r[1].length ? r[1] : PIPED_DEFAULT };
      saveJSON('ytServers', s); return s;
    });
  }
  // الطريقة الأساسية (في تطبيق أندرويد): واجهة البحث الداخلية ليوتيوب نفسه (مثل تطبيق NewPipe)، بلا مفتاح
  function ytInner(q, params) {
    var body = JSON.stringify({
      context: { client: { clientName: 'WEB', clientVersion: '2.20241120.01.00', hl: 'ar', gl: 'EG' } },
      query: q, params: params
    });
    var url = 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false';
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { ctrl && ctrl.abort(); }, 12000);
    return fetch('/proxy?url=' + encodeURIComponent(url) + '&post=' + encodeURIComponent(body), { signal: ctrl && ctrl.signal })
      .then(function (r) { clearTimeout(timer); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }
  var ytRuns = function (o) { return o && o.runs ? o.runs.map(function (r) { return r.text; }).join('') : (o && (o.simpleText || o.content)) || ''; };
  /** يستخرج الفيديوهات وقوائم التشغيل من استجابة يوتيوب (الصيغة القديمة renderer والجديدة lockupViewModel) */
  function ytParse(d) {
    var vids = [], lists = [], seen = {};
    (function walk(o) {
      if (!o || typeof o !== 'object') return;
      var v = o.videoRenderer;
      if (v && v.videoId) {
        if (!seen[v.videoId]) { seen[v.videoId] = 1;
          vids.push(vItem('YouTube', ytRuns(v.title), 'https://www.youtube.com/watch?v=' + v.videoId,
                          'https://i.ytimg.com/vi/' + v.videoId + '/mqdefault.jpg', ytRuns(v.lengthText) || 'مباشر', ytRuns(v.ownerText))); }
        return;
      }
      var p = o.playlistRenderer;
      if (p && p.playlistId) {
        if (!seen[p.playlistId]) { seen[p.playlistId] = 1;
          var th = (p.thumbnails && p.thumbnails[0] && p.thumbnails[0].thumbnails || [])[0];
          var first = p.navigationEndpoint && p.navigationEndpoint.watchEndpoint && p.navigationEndpoint.watchEndpoint.videoId;
          lists.push(ytListItem(ytRuns(p.title), p.playlistId, th ? th.url : first ? 'https://i.ytimg.com/vi/' + first + '/mqdefault.jpg' : '',
                                p.videoCount || ytRuns(p.videoCountText), ytRuns(p.shortBylineText))); }
        return;
      }
      var lk = o.lockupViewModel;
      if (lk && lk.contentId && /PLAYLIST/i.test(lk.contentType || '')) {
        if (!seen[lk.contentId]) { seen[lk.contentId] = 1;
          var md = lk.metadata && lk.metadata.lockupMetadataViewModel || {};
          var title = md.title && (md.title.content || ytRuns(md.title)) || '';
          var img = '', count = '';
          JSON.stringify(lk.contentImage || {}).replace(/"url":"(https:[^"]+)"/, function (_, u) { img = img || u; });
          JSON.stringify(lk.contentImage || {}).replace(/"text":"([^"]*\d[^"]*)"/, function (_, t) { count = count || t; });
          var by = ''; JSON.stringify(md.metadata || {}).replace(/"content":"([^"]+)"/, function (_, t) { by = by || t; });
          lists.push(ytListItem(title, lk.contentId, img, count, by)); }
        return;
      }
      for (var k in o) if (o.hasOwnProperty(k)) walk(o[k]);
    })(d);
    return { vids: vids, lists: lists };
  }
  function ytListItem(title, id, thumb, count, by) {
    var it = vItem('YouTube', title, 'https://www.youtube.com/playlist?list=' + id, thumb, '', by);
    it.badge = 'قائمة تشغيل';
    it.sub = ['▶ ' + (count ? String(count).replace(/\s*videos?/i, '') + ' فيديو' : 'كل الحلقات'), by].filter(Boolean).join(' • ');
    return it;
  }
  function searchYouTubeInner(q) {
    var pv = ytInner(q, 'EgIQAQ%3D%3D').then(ytParse);                          // فيديوهات
    var pl = ytInner(q, 'EgIQAw%3D%3D').then(ytParse).catch(function () { return { vids: [], lists: [] }; });   // قوائم تشغيل
    return Promise.all([pv, pl]).then(function (r) {
      // قوائم التشغيل (مسلسلات كاملة) أولاً ثم الفيديوهات
      var out = r[1].lists.slice(0, 6).concat(r[0].vids);
      if (!out.length) throw new Error('empty');
      return out;
    });
  }
  function searchYouTube(q) {
    if (isNative) return searchYouTubeInner(q).catch(function () { return searchYouTubeMirrors(q); });
    return searchYouTubeMirrors(q);
  }
  // احتياطي: خوادم Invidious و Piped الوسيطة
  function searchYouTubeMirrors(q) {
    return ytServers().then(function (srv) {
      var good = loadJSON('ytGood', '');
      var tries = [];
      srv.inv.forEach(function (u) { tries.push(['inv', u]); });
      srv.piped.forEach(function (u) { tries.push(['piped', u]); });
      tries.sort(function (a, b) { return (b[1] === good) - (a[1] === good); });
      tries = tries.slice(0, 6);
      var i = 0;
      function next() {
        if (i >= tries.length) return Promise.reject(new Error('all servers failed'));
        var t = tries[i++];
        var url = t[0] === 'inv' ? t[1] + '/api/v1/search?type=video&q=' + encodeURIComponent(q)
                                 : t[1] + '/search?filter=videos&q=' + encodeURIComponent(q);
        return vsFetch(url, 9000).then(function (d) {
          var list = t[0] === 'inv' ? d : (d.items || []);
          var out = [];
          list.forEach(function (v) {
            var id = t[0] === 'inv' ? v.videoId : ((v.url || '').match(/v=([\w-]{6,})/) || [])[1];
            if (!id || (v.type && v.type !== 'video' && v.type !== 'stream')) return;
            out.push(vItem('YouTube', v.title, 'https://www.youtube.com/watch?v=' + id, 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg',
                           t[0] === 'inv' ? v.lengthSeconds : v.duration, t[0] === 'inv' ? v.author : v.uploaderName));
          });
          if (!out.length && list.length === 0) throw new Error('empty');
          saveJSON('ytGood', t[1]);
          return out;
        }).catch(next);
      }
      return next();
    });
  }
  function searchDailymotion(q) {
    return vsFetch('https://api.dailymotion.com/videos?fields=id,title,thumbnail_360_url,duration,owner.screenname&limit=40&search=' + encodeURIComponent(q))
      .then(function (d) {
        return (d.list || []).map(function (v) {
          return vItem('Dailymotion', v.title, 'https://www.dailymotion.com/video/' + v.id, v.thumbnail_360_url, v.duration, v['owner.screenname']);
        });
      });
  }
  function searchPeerTube(q) {
    return vsFetch('https://sepiasearch.org/api/v1/search/videos?count=40&sort=-match&search=' + encodeURIComponent(q))
      .then(function (d) {
        return (d.data || []).filter(function (v) { return v.embedUrl; }).map(function (v) {
          var by = v.channel && v.channel.displayName || v.account && v.account.displayName || '';
          return vItem('PeerTube', v.name, v.embedUrl, v.thumbnailUrl || v.previewUrl, v.duration, by);
        });
      });
  }
  function searchArchive(q) {
    var qq = 'mediatype:movies AND (title:(' + q.replace(/[()":]/g, ' ') + '))';
    return vsFetch('https://archive.org/advancedsearch.php?q=' + encodeURIComponent(qq) +
                   '&fl[]=identifier&fl[]=title&fl[]=year&sort[]=downloads+desc&rows=40&output=json')
      .then(function (d) {
        return ((d.response || {}).docs || []).map(function (v) {
          var t = Array.isArray(v.title) ? v.title[0] : v.title;
          return vItem('Internet Archive', t || v.identifier, 'https://archive.org/embed/' + v.identifier,
                       'https://archive.org/services/img/' + v.identifier, 0, v.year ? String(v.year).slice(0, 4) : '');
        });
      });
  }
  // البحث مقصور على القرآن الكريم والدروس والخطب
  var RELIGIOUS = /قران|قرءان|سوره|سور |تلاو|ترتيل|تجويد|ايه|ايات|مصحف|المقرئ|القارئ|قارئ|الشيخ|شيخ|خطب|خطيب|درس|دروس|محاضر|تفسير|حديث|السنه|النبوي|فقه|سيره|موعظ|مواعظ|ذكر|اذكار|دعاء|رقيه|فتاوي|فتوي|اسلام|ايمان|الصلاه|رمضان|الحج|العقيده|الانبياء|الصحابه|quran|koran|surah|surat|tilawa|recitation|khutba|khutbah|sermon|lecture|tafsir|hadith|islam|sheikh|shaykh/;
  function isReligious(it) { return RELIGIOUS.test(norm(it.title + ' ' + (it.by || ''))); }
  /** البحث في مكتبة التطبيق نفسها (التلاوات + الدروس) */
  function searchLibrary(q) {
    return Promise.all([loadQuran(), loadLessons()]).then(function () {
      var words = norm(q).split(/\s+/).filter(Boolean), out = [];
      var scan = function (people, logo, kind) {
        people.forEach(function (r) {
          r.collections.forEach(function (c) {
            c.tracks.forEach(function (t) {
              if (out.length >= 80) return;
              var hay = norm('الشيخ ' + r.name + ' ' + c.name + ' ' + t.t);
              if (!words.every(function (w) { return hay.indexOf(w) >= 0; })) return;
              out.push({ kind: 'channel', lib: true, title: t.t, logo: logo, badge: kind, sub: 'الشيخ ' + r.name + ' • ' + fmtDur(t.d),
                         ch: { name: t.t, url: t.u, logo: '', group: 'الشيخ ' + r.name + ' • ' + c.name, vod: true } });
            });
          });
        });
      };
      scan(qr.data.readers, 'quran.svg', 'تلاوة');
      lsCats().forEach(function (c) { scan(c.readers, 'lessons.svg', 'درس'); });
      return out;
    });
  }
  var VS_FN = { library: searchLibrary, youtube: searchYouTube, dailymotion: searchDailymotion, peertube: searchPeerTube, archive: searchArchive };

  function vsRenderChips() {
    chipsEl.innerHTML = '';
    var add = function (key, label, cls) {
      var b = document.createElement('button');
      b.className = 'chip focusable ' + (cls || '') + (vs.filter === key ? ' active' : '');
      b.dataset.vs = key; b.innerHTML = label; chipsEl.appendChild(b);
    };
    var total = 0; for (var k in vs.results) total += vs.results[k].length;
    add('all', 'كل المنصات' + (vs.q ? ' <small>' + total + '</small>' : ''));
    VS_SOURCES.forEach(function (s) {
      var n = vs.results[s[0]], err = vs.errors[s[0]];
      add(s[0], s[1] + (vs.q ? ' <small>' + (err ? '✕' : n ? n.length : '…') + '</small>' : ''));
    });
  }
  function vsShow(keep) {
    var keys = vs.filter === 'all' ? VS_SOURCES.map(function (s) { return s[0]; }) : [vs.filter];
    // دمج متناوب: في كل دورة نتيجتان من يوتيوب ونتيجة من كل منصة أخرى (الأكثر صلة أولاً)
    var out = [], pos = {}, left = true;
    keys.forEach(function (k) { pos[k] = 0; });
    while (left) {
      left = false;
      keys.forEach(function (k) {
        var l = vs.results[k] || [], n = k === 'library' ? 1e9 : k === 'youtube' && keys.length > 1 ? 2 : 1;   // نتائج المكتبة أولاً
        for (var j = 0; j < n && pos[k] < l.length; j++) out.push(l[pos[k]++]);
        if (pos[k] < l.length) left = true;
      });
    }
    state.source = out; state.items = out; state.rendered = 0;
    grid.innerHTML = ''; hideStatus();
    countEl.textContent = out.length ? '(' + out.length + ')' : '';
    if (!vs.q) showStatus('اكتب ما تبحث عنه في مربع البحث بالأعلى ثم اضغط OK<br><small>البحث مخصص للقرآن الكريم والدروس والخطب: في مكتبة التطبيق أولاً، ثم YouTube و Dailymotion و Internet Archive و PeerTube.<br>' +
                          'مثال: سورة يوسف عبد الباسط • خطبة كشك عن الوالدين • قصص الأنبياء</small>');
    else if (!out.length) {
      var pending = VS_SOURCES.some(function (s) { return !vs.results[s[0]] && !vs.errors[s[0]]; });
      showStatus(pending ? '<div class="spinner"></div>جارٍ البحث...' : 'لا توجد نتائج من التلاوات أو الدروس والخطب. جرّب كلمات أخرى');
    }
    renderMore(keep ? (state.lastFocus[viewKey()] || 0) + 1 : 0);
  }
  function videoSearch(q) {
    q = (q || '').trim(); if (!q) return;
    vs.q = q; vs.results = {}; vs.errors = {}; var token = ++vs.token;
    saveJSON('vsLast', q);
    vsRenderChips(); vsShow(false);
    VS_SOURCES.forEach(function (s) {
      VS_FN[s[0]](q).then(function (list) {
        if (token !== vs.token) return;
        vs.results[s[0]] = s[0] === 'library' ? list : list.filter(isReligious);
      }).catch(function () {
        if (token !== vs.token) return;
        vs.errors[s[0]] = 1; vs.results[s[0]] = [];
        if (s[0] === 'youtube') toast('يوتيوب: الخوادم الوسيطة مشغولة الآن، جرّب بعد قليل');
      }).then(function () {
        if (token !== vs.token || state.tab !== 'search') return;
        var ae = document.activeElement, hadFocus = ae && ae.classList.contains('card');
        var curItem = hadFocus ? state.items[+ae.dataset.idx] : null;
        var chipKey = ae && ae.classList.contains('chip') ? ae.dataset.vs : null;
        vsRenderChips(); vsShow(false);
        if (curItem) {   // نبقي التركيز على نفس الفيديو رغم وصول نتائج جديدة
          var ni = state.items.indexOf(curItem);
          if (ni >= 0) { renderMore(ni + 1); var el = grid.querySelector('[data-idx="' + ni + '"]'); if (el) el.focus({ preventScroll: true }); }
        } else if (chipKey) {
          var c2 = chipsEl.querySelector('[data-vs="' + chipKey + '"]'); if (c2) c2.focus();
        } else if (document.activeElement !== searchEl && state.items.length) focusGrid(false);
      });
    });
  }
  function showSearch() {
    state.view = 'channels'; state.country = null;
    backBtn.classList.add('hidden');
    titleEl.textContent = 'البحث في القرآن والخطب';
    searchEl.placeholder = 'ابحث عن تلاوة أو خطبة أو درس...';
    searchEl.value = vs.q || loadJSON('vsLast', '') || '';
    vsRenderChips(); vsShow(false);
    if (!vs.q) setTimeout(function () { searchEl.focus(); }, 50);
  }
  function openExternal(key) {
    var q = (searchEl.value || vs.q || '').trim();
    if (!q) { toast('اكتب كلمة البحث أولاً'); searchEl.focus(); return; }
    var e = VS_EXTERNAL.filter(function (x) { return x[0] === key; })[0];
    var url = e[2](q);
    if (isNative && Android.openBrowser) { toast('جارٍ فتح ' + e[1] + '...'); Android.openBrowser(url); }
    else window.open(url, '_blank');
  }

  // ===================== القرآن الكريم: تلاوات كبار القراء (صوت فقط) =====================
  // الفهرس: data/quran.json في مستودعك (يُبنى بـ tools/build_quran.py من مكتبة Internet Archive) + نسخة مضمّنة
  var qr = { data: null, reader: 0, col: -1 };
  function loadQuran() {
    if (qr.data) return Promise.resolve(qr.data);
    var fromRepo = fetch(OWN_REPO + 'data/quran.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw 0; return r.json(); });
    return fromRepo.catch(function () { return fetch('quran.json').then(function (r) { return r.json(); }); })
      .then(function (d) { qr.data = d; return d; });
  }
  function readerCount(r) { return r.collections.reduce(function (n, c) { return n + c.tracks.length; }, 0); }
  function showReaders(keepFocus) {
    state.view = 'readers'; state.country = null;
    backBtn.classList.remove('hidden'); chipsEl.classList.add('hidden');
    titleEl.textContent = 'تلاوات نادرة';
    searchEl.placeholder = 'ابحث عن قارئ...';
    if (!qr.data) loading('جارٍ تحميل التلاوات...');
    loadQuran().then(function (d) {
      if (state.tab !== 'quran' || state.view !== 'readers') return;
      var cards = [];
      setItems(cards.concat(d.readers.map(function (r, i) {
        return { kind: 'reader', idx: i, title: 'الشيخ ' + r.name, sub: readerCount(r) + ' تلاوة', logo: 'quran.svg' };
      })), keepFocus);
      focusGrid(keepFocus);
    }).catch(function () { offline(showReaders); });
  }
  /** قنوات القرآن الكريم والسنة النبوية (بث مباشر) */
  function showQuranLive(filter) {
    if (typeof filter === 'string') qr.liveFilter = filter;
    var f = qr.liveFilter || '';
    state.view = 'channels'; state.country = 'qlive';
    backBtn.classList.remove('hidden'); chipsEl.classList.add('hidden');
    titleEl.textContent = f === 'السنة' ? 'قنوات السنة النبوية' : f ? 'قنوات القرآن الكريم' : 'قنوات البث المباشر';
    searchEl.value = ''; searchEl.placeholder = 'ابحث عن قناة...';
    setItems(qr.data.live.filter(function (c) { return !f || c.name.indexOf(f) >= 0; }).map(function (c) {
      return { kind: 'channel', title: c.name, logo: 'quran.svg', sub: 'بث مباشر', ch: { name: c.name, url: c.url, logo: '', group: 'بث مباشر' } };
    }), false);
    focusGrid(false);
  }
  function showReader(i) {
    qr.reader = i; qr.col = -1;
    state.view = 'channels'; state.country = 'qr' + i;
    backBtn.classList.remove('hidden');
    titleEl.textContent = 'الشيخ ' + qr.data.readers[i].name;
    searchEl.value = ''; searchEl.placeholder = 'ابحث عن سورة...';
    qrRenderChips(); chipsEl.classList.remove('hidden');
    qrShowTracks(false);
  }
  function qrRenderChips() {
    var r = qr.data.readers[qr.reader];
    chipsEl.innerHTML = '';
    var add = function (key, label, n) {
      var b = document.createElement('button');
      b.className = 'chip focusable' + (qr.col === key ? ' active' : '');
      b.dataset.qc = key; b.innerHTML = label + ' <small>' + n + '</small>';
      chipsEl.appendChild(b);
    };
    add(-1, 'كل التلاوات', readerCount(r));
    r.collections.forEach(function (c, k) { add(k, c.name, c.tracks.length); });
  }
  function qrShowTracks(keep) {
    var r = qr.data.readers[qr.reader];
    var cols = qr.col < 0 ? r.collections : [r.collections[qr.col]];
    var items = [];
    cols.forEach(function (c) {
      c.tracks.forEach(function (t) {
        items.push({ kind: 'channel', title: t.t, logo: 'quran.svg', sub: [fmtDur(t.d), c.name].filter(Boolean).join(' • '),
                     ch: { name: t.t, url: t.u, logo: '', group: 'الشيخ ' + r.name + ' • ' + c.name, vod: true } });
      });
    });
    setItems(items, keep);
    focusGrid(keep);
  }

  // ===================== مرئيات القراء (فيديو من يوتيوب) =====================
  var qv = { reader: 0, filter: 'all', results: {}, token: 0, mode: 'quran', key: '' };
  var QV_LESSON_QUERIES = ['الشيخ {n} بالصوت والصورة', 'الشيخ {n} محاضرة', 'الشيخ {n} خطبة الجمعة', 'الشيخ {n} درس'];
  function qvPeople() {
    if (qv.mode !== 'lessons') return qr.data.readers;
    return (ls.data.video || ls.data.readers.map(function (r) { return r.name; })).map(function (n) { return { name: n }; });
  }
  function qvCacheKey(i) { return (qv.mode === 'lessons' ? 'qvl_' : 'qv2_') + i; }
  // نبحث عن التسجيلات المصوّرة فعلاً (الشيخ يظهر وهو يتلو)، لا الصوت مع صورة ثابتة
  var QV_QUERIES = ['الشيخ {n} بالصوت والصورة', 'الشيخ {n} ماسبيرو زمان', 'الشيخ {n} تسجيل تلفزيوني نادر', 'الشيخ {n} فيديو نادر'];
  var QV_REAL = /صوت\s*و\s*صور|بالصوت والصور|فيديو|فديو|مرئي|مرئيه|تلفزيون|تليفزيون|ماسبيرو|مصور(?!ه? ?ثابت)|بالصوره|video|tv/i;
  var QV_STATIC = /مصحف|مكتوب|كاريوكي|كاراوكي|صوره ثابته|صورة ثابتة|شاشه سوداء|شاشة سوداء|بدون صوره|خلفيه|خلفية|صوتي|mp3|audio|ستوري|حالات واتس|حالة واتس/i;
  var QV_CHANNELS = /ماسبيرو|maspero|التلفزيون المصري|التليفزيون المصري|egyptian tv|ERTU/i;
  function isRealVideo(it) {
    var t = norm(it.title);
    if (QV_STATIC.test(t) || QV_STATIC.test(it.title)) return false;
    return QV_CHANNELS.test(it.by || '') || QV_REAL.test(t) || QV_REAL.test(it.title);
  }
  function showVReaders(keepFocus) {
    state.view = 'readers'; state.country = null;
    backBtn.classList.remove('hidden'); chipsEl.classList.add('hidden');
    var lessons = qv.mode === 'lessons';
    titleEl.textContent = lessons ? 'دروس وخطب مرئية' : 'تلاوات مرئية';
    searchEl.placeholder = 'ابحث عن شيخ...';
    if (!qr.data || !ls.data) loading('جارٍ التحميل...');
    Promise.all([loadQuran(), loadLessons()]).then(function () {
      if (state.tab !== 'qvideo' || state.view !== 'readers') return;
      setItems(qvPeople().map(function (r, i) {
        return { kind: 'vreader', idx: i, title: 'الشيخ ' + r.name, sub: lessons ? 'محاضرات وخطب مصوّرة' : 'تسجيلات مصوّرة', logo: lessons ? 'lessons.svg' : 'quran.svg', badge: 'فيديو' };
      }), keepFocus);
      focusGrid(keepFocus);
    }).catch(function () { offline(showVReaders); });
  }
  /** هل العنوان يخص هذا القارئ؟ (اسم العائلة أو أول اسمين، بكل أشكال الكتابة) */
  function aboutReader(title, name) {
    var t = norm(title), w = name.split(' ');
    var keys = [w[w.length - 1], w.slice(0, 2).join(' ')].map(norm).filter(function (k) { return k.length > 3; });
    return keys.some(function (k) { return t.indexOf(k) >= 0; });
  }
  function showVReader(i) {
    var r = qvPeople()[i], lessons = qv.mode === 'lessons', key = qvCacheKey(i), here = 'qv' + key;
    qv.reader = i; qv.filter = 'all'; qv.key = key;
    state.view = 'channels'; state.country = here;
    backBtn.classList.remove('hidden');
    titleEl.textContent = 'الشيخ ' + r.name + (lessons ? ' - دروس وخطب مرئية' : ' - تلاوات مرئية');
    searchEl.value = ''; searchEl.placeholder = 'ابحث في النتائج...';
    var cached = qv.results[key] || (function () { var c = loadJSON(key, null); return c && Date.now() - c.t < 12 * 3600 * 1000 ? c.items : null; })();
    if (cached) { qv.results[key] = cached; qvRenderChips(); chipsEl.classList.remove('hidden'); qvShow(false); return; }
    chipsEl.classList.add('hidden');
    loading('جارٍ البحث عن ' + (lessons ? 'دروس وخطب' : 'تلاوات') + ' الشيخ ' + r.name + ' المرئية...');
    var token = ++qv.token;
    Promise.all((lessons ? QV_LESSON_QUERIES : QV_QUERIES).map(function (q) {
      return searchYouTube(q.replace('{n}', r.name)).catch(function () { return []; });
    })).then(function (lists) {
      if (token !== qv.token) return;
      var seen = {}, items = [];
      [].concat.apply([], lists).forEach(function (it) {
        if (seen[it.ch.url] || !aboutReader(it.title, r.name)) return;
        // التلاوات: تسجيلات مصوّرة فقط • الدروس: نستبعد الصوتيات والصور الثابتة
        if (lessons ? (QV_STATIC.test(norm(it.title)) || QV_STATIC.test(it.title)) : !isRealVideo(it)) return;
        seen[it.ch.url] = 1; items.push(it);
      });
      // قوائم التشغيل أولاً ثم الفيديوهات
      items.sort(function (a, b) { return (b.badge === 'قائمة تشغيل') - (a.badge === 'قائمة تشغيل'); });
      qv.results[key] = items;
      saveJSON(key, { t: Date.now(), items: items });
      if (state.tab !== 'qvideo' || state.country !== here) return;
      if (!items.length) { grid.innerHTML = ''; showStatus('لم أجد تسجيلات مصوّرة للشيخ ' + r.name + ' الآن<br><small>بعض المشايخ لم تُسجَّل لهم مقاطع بالفيديو، أو جرّب زر التحديث 🔄 بعد قليل</small>'); return; }
      qvRenderChips(); chipsEl.classList.remove('hidden'); qvShow(false);
    });
  }
  function qvRenderChips() {
    var all = qv.results[qv.key] || [];
    var nl = all.filter(function (x) { return x.badge === 'قائمة تشغيل'; }).length;
    chipsEl.innerHTML = '';
    [['all', 'الكل', all.length], ['lists', 'قوائم تشغيل', nl], ['videos', 'فيديوهات', all.length - nl]].forEach(function (c) {
      if (c[0] !== 'all' && !c[2]) return;
      var b = document.createElement('button');
      b.className = 'chip focusable' + (qv.filter === c[0] ? ' active' : '');
      b.dataset.qv = c[0]; b.innerHTML = c[1] + ' <small>' + c[2] + '</small>';
      chipsEl.appendChild(b);
    });
  }
  function qvShow(keep) {
    var all = qv.results[qv.key] || [];
    setItems(all.filter(function (x) {
      return qv.filter === 'all' || (qv.filter === 'lists') === (x.badge === 'قائمة تشغيل');
    }), keep);
    focusGrid(keep);
  }

  // ===================== الدروس والخطب (صوت) =====================
  // الفهرس: data/lessons.json في مستودعك (يُبنى بـ tools/build_lessons.py من مكتبة Internet Archive) + نسخة مضمّنة
  var ls = { data: null, sheikh: 0, col: -1, cat: 0 };
  function lsCats() { return ls.data.categories || [{ name: 'خطب ومحاضرات', icon: 'lessons', readers: ls.data.readers }]; }
  function lsReaders() { return (lsCats()[ls.cat] || lsCats()[0]).readers; }
  function loadLessons() {
    if (ls.data) return Promise.resolve(ls.data);
    return fetch(viaRepoSafe(OWN_REPO + 'data/lessons.json?t=' + Date.now()), { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .catch(function () { return fetch('lessons.json').then(function (r) { return r.json(); }); })
      .then(function (d) { ls.data = d; return d; });
  }
  function viaRepoSafe(u) { return typeof viaRepo === 'function' ? viaRepo(u) : u; }
  function showSheikhs(keepFocus) {
    state.view = 'readers'; state.country = null;
    backBtn.classList.remove('hidden'); chipsEl.classList.add('hidden');
    titleEl.textContent = ls.data ? (lsCats()[ls.cat] || lsCats()[0]).name : 'الدروس والخطب';
    searchEl.placeholder = 'ابحث عن شيخ...';
    if (!ls.data) loading('جارٍ تحميل الدروس...');
    loadLessons().then(function (d) {
      if (state.tab !== 'lessons' || state.view !== 'readers') return;
      titleEl.textContent = (lsCats()[ls.cat] || lsCats()[0]).name;
      setItems(lsReaders().map(function (r, i) {
        return { kind: 'sheikh', idx: i, title: 'الشيخ ' + r.name, sub: readerCount(r) + ' مادة صوتية', logo: 'lessons.svg' };
      }), keepFocus);
      focusGrid(keepFocus);
    }).catch(function () { offline(showSheikhs); });
  }
  function showSheikh(i) {
    ls.sheikh = i; ls.col = -1;
    state.view = 'channels'; state.country = 'ls' + i;
    backBtn.classList.remove('hidden');
    titleEl.textContent = 'الشيخ ' + lsReaders()[i].name;
    searchEl.value = ''; searchEl.placeholder = 'ابحث عن درس أو خطبة...';
    lsRenderChips(); chipsEl.classList.remove('hidden');
    lsShowTracks(false);
  }
  function lsRenderChips() {
    var r = lsReaders()[ls.sheikh];
    chipsEl.innerHTML = '';
    var add = function (key, label, n) {
      var b = document.createElement('button');
      b.className = 'chip focusable' + (ls.col === key ? ' active' : '');
      b.dataset.lc = key; b.innerHTML = label + ' <small>' + n + '</small>';
      chipsEl.appendChild(b);
    };
    if (r.collections.length > 1) add(-1, 'الكل', readerCount(r));
    r.collections.forEach(function (c, k) { add(k, c.name, c.tracks.length); });
    if (r.collections.length === 1) ls.col = 0;
  }
  function lsShowTracks(keep) {
    var r = lsReaders()[ls.sheikh];
    var cols = ls.col < 0 ? r.collections : [r.collections[ls.col]];
    var items = [];
    cols.forEach(function (c) {
      c.tracks.forEach(function (t) {
        items.push({ kind: 'channel', title: t.t, logo: 'lessons.svg', sub: [fmtDur(t.d), c.name].filter(Boolean).join(' • '),
                     ch: { name: t.t, url: t.u, logo: '', group: 'الشيخ ' + r.name + ' • ' + c.name, vod: true } });
      });
    });
    setItems(items, keep);
    focusGrid(keep);
  }

  // ===================== الأقسام الفرعية =====================
  // لإضافة قسم فرعي جديد: أضف عنصراً في subsFor (أو سطراً في CATEGORIES في tools/build_lessons.py للدروس)
  var SUB_TABS = ['qlive', 'quran', 'qvideo', 'lessons'];
  var SUB_TITLES = { qlive: 'البث المباشر', quran: 'التلاوات', qvideo: 'المرئيات', lessons: 'الدروس والخطب' };
  function sheikhs(n) { return n === 1 ? 'شيخ واحد' : n === 2 ? 'شيخان' : n <= 10 ? n.toLocaleString('ar') + ' مشايخ' : n.toLocaleString('ar') + ' شيخاً'; }
  function subsFor(tab) {
    var fmt = function (n) { return n.toLocaleString('ar'); };
    var q = qr.data, l = ls.data, S = function (icon, title, sub, go) { return { kind: 'sub', icon: icon, title: title, sub: sub, go: go }; };
    if (tab === 'qlive') return [
      S('live', 'قنوات القرآن الكريم', 'بث مباشر من المسجد الحرام بمكة المكرمة', function () { showQuranLive('القرآن'); }),
      S('sunnah', 'قنوات السنة النبوية', 'بث مباشر من المسجد النبوي بالمدينة المنورة', function () { showQuranLive('السنة'); })
    ];
    if (tab === 'quran') return [
      S('quran', 'تلاوات نادرة', sheikhs(q.readers.length) + ' • ' + fmt(q.readers.reduce(function (n, r) { return n + readerCount(r); }, 0)) + ' تلاوة من الحفلات والتسجيلات الإذاعية', function () { showReaders(); })
    ];
    if (tab === 'qvideo') return [
      S('video', 'تلاوات مرئية', 'تسجيلات مصوّرة لـ ' + sheikhs(q.readers.length) + ' وهم يتلون القرآن الكريم', function () { qv.mode = 'quran'; showVReaders(); }),
      S('vlessons', 'دروس وخطب مرئية', 'محاضرات وخطب مصوّرة لـ ' + sheikhs((l.video || l.readers).length), function () { qv.mode = 'lessons'; showVReaders(); })
    ];
    if (tab === 'lessons') return lsCats().map(function (c, k) {
      var n = c.readers.reduce(function (a, r) { return a + readerCount(r); }, 0);
      return S(c.icon || 'lessons', c.name, sheikhs(c.readers.length) + ' • ' + fmt(n) + ' مادة صوتية', function () { ls.cat = k; showSheikhs(); });
    });
    return [];
  }
  function showSubs(tab) {
    state.tab = tab; state.view = 'subs'; state.country = null;
    grid.classList.add('home'); document.body.classList.add('at-subs');
    backBtn.classList.remove('hidden'); chipsEl.classList.add('hidden');
    titleEl.textContent = SUB_TITLES[tab]; countEl.textContent = '';
    searchEl.value = '';
    if (!qr.data || !ls.data) loading('جارٍ التحميل...');
    Promise.all([loadQuran(), loadLessons()]).then(function () {
      if (state.tab !== tab || state.view !== 'subs') return;
      setItems(subsFor(tab), true);
      focusGrid(true);
    }).catch(function () { offline(function () { showSubs(tab); }); });
  }
  function leaveSubs() { grid.classList.remove('home'); document.body.classList.remove('at-subs'); }

  // ===================== الصفحة الرئيسية =====================
  function todayText() {
    var d = new Date(), out = [];
    try { out.push(new Intl.DateTimeFormat('ar-SA-u-ca-islamic-umalqura', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d)); } catch (e) {}
    try { out.push(new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' }).format(d)); } catch (e) {}
    return out.join('  •  ');
  }
  function showHome() {
    state.view = 'home'; state.country = null;
    backBtn.classList.add('hidden');
    titleEl.textContent = todayText() || 'حقيبة المؤمن';
    countEl.textContent = '';
    var q = qr.data, l = ls.data;
    var nTil = q ? q.readers.reduce(function (n, r) { return n + readerCount(r); }, 0) : 0;
    var nLes = 0, nSh = {};
    if (l) (l.categories || [{ readers: l.readers }]).forEach(function (c) { c.readers.forEach(function (r) { nSh[r.name] = 1; nLes += readerCount(r); }); });
    var fmt = function (n) { return n.toLocaleString('ar'); };
    setItems([
      { kind: 'section', key: 'qlive', icon: 'live', title: 'البث المباشر', sub: 'قناة القرآن الكريم من مكة المكرمة • قناة السنة النبوية من المدينة المنورة' },
      { kind: 'section', key: 'quran', icon: 'quran', title: 'التلاوات', sub: q ? fmt(q.readers.length) + ' شيخاً • ' + fmt(nTil) + ' تلاوة من الحفلات والتسجيلات النادرة' : 'تلاوات صوتية لكبار القراء' },
      { kind: 'section', key: 'qvideo', icon: 'video', title: 'المرئيات', sub: 'تسجيلات مصوّرة للمشايخ وهم يتلون القرآن الكريم' },
      { kind: 'section', key: 'lessons', icon: 'lessons', title: 'الدروس والخطب', sub: l ? sheikhs(Object.keys(nSh).length) + ' • ' + fmt(nLes) + ' درس وخطبة ومحاضرة' : 'دروس وخطب ومحاضرات صوتية' },
      { kind: 'section', key: 'search', icon: 'search', title: 'البحث', sub: 'ابحث عن تلاوة أو خطبة أو درس في مكتبة التطبيق ويوتيوب' }
    ], true);
    focusGrid(true);
    // تحديث الأعداد بعد تحميل الفهارس
    if (!q || !l) Promise.all([loadQuran(), loadLessons()]).then(function () { if (state.tab === 'home') showHome(); }).catch(function () {});
  }

  // ===================== المفضلة =====================
  function isFav(url) { for (var i = 0; i < favs.length; i++) if (favs[i].url === url) return true; return false; }
  function slim(c) { return { name: c.name, url: c.url, logo: c.logo || '', group: c.group || '', ua: c.ua || '', ref: c.ref || '', vod: !!c.vod }; }
  function setFav(c, on, silent) {
    favs = favs.filter(function (f) { return f.url !== c.url; });
    if (on) favs.push(slim(c));
    saveJSON('favs', favs);
    if (!silent) toast(on ? '★ أُضيفت «' + c.name + '» إلى المفضلة' : 'أُزيلت «' + c.name + '» من المفضلة');
  }
  function toggleFavAt(idx) {
    var it = state.items[idx]; if (!it || it.kind !== 'channel') return;
    setFav(it.ch, !isFav(it.ch.url));
    if (state.tab === 'favorites') { showFavorites(true); return; }
    // تحديث البطاقة الحالية فقط
    var old = grid.querySelector('[data-idx="' + idx + '"]');
    if (old) { var n = makeCard(it, idx); grid.replaceChild(n, old); n.focus({ preventScroll: true }); }
  }
  function showFavorites(keepFocus) {
    state.view = 'channels'; state.country = null;
    backBtn.classList.add('hidden');
    titleEl.textContent = 'المفضلة';
    searchEl.placeholder = 'ابحث في المفضلة...';
    setItems(favs.map(toChannelItem), keepFocus);
    if (!favs.length) showStatus('لا توجد قنوات مفضلة بعد<br><small>للإضافة: اضغط مطولاً على زر OK فوق أي قناة (أو زر القائمة ☰)<br>وعلى المحمول: المس القناة مطولاً</small>');
    focusGrid(keepFocus);
  }

  // ===================== الأفلام =====================
  var chipsEl = $('chips');
  var ARAB_CC = ['sa','ae','eg','lb','kw','qa','bh','om','jo','iq','sy','ps','ly','tn','dz','ma','sd','ye'];
  var WEST_CC = ['us','uk','gb','ca','au','ie','nz','de','fr','it','es','pt','nl','be','se','no','dk','fi','pl','cz','sk',
                 'at','ch','gr','hu','ro','bg','hr','rs','si','ee','lv','lt','is','lu','mt','cy'];
  // قنوات اشتراك مدفوعة: تظهر بعلامة «مدفوعة» وقد لا تعمل
  var PAID = /\b(bein|osn|star movies|fox movies|hbo|showtime|cinemax|sky cinema|starz|epix)\b|canal\+|paramount\+|cin[eé]\+/i;
  var GENRES = [
    ['all', 'كل الأفلام', null],
    ['arabic', 'عربية ومترجمة', null],
    ['action', 'أكشن ومغامرات', /action|adventure|martial|kung ?fu|hero|epic|legend|disaster|power/i],
    ['comedy', 'كوميديا', /comed|funny|laugh|humou?r|sitcom/i],
    ['horror', 'رعب', /horror|scream|terror|fright|zombie|chill|haunt|monster|scary/i],
    ['thriller', 'جريمة وإثارة', /thrill|crime|detective|mafia|gangster|mystery|suspense|noir|cops|spy/i],
    ['scifi', 'خيال علمي وفانتازيا', /sci.?fi|fantasy|space|galax|alien|future|fiction/i],
    ['drama', 'دراما ورومانسية', /drama|romance|romantic|love|hallmark|passion|lifetime/i],
    ['family', 'عائلي وأنيميشن', /family|kids|anim|cartoon|anime|disney|junior/i],
    ['classic', 'كلاسيك', /classic|retro|golden|vintage|oldies|\b(19)?[4-8]0s\b|black ?& ?white|western|cowboy/i],
    ['war', 'حروب وتاريخ', /\bwar\b|military|history|historic|battle/i],
    ['docs', 'وثائقية', /document|docu|true story|biograph/i],
    ['freetv', 'أفلام مجانية (Free-TV)', null],
    ['paid', 'قنوات مدفوعة', null],
    ['euro', 'أوروبية', null],
    ['usa', 'أمريكية', null]
  ];
  state.genre = 'all';

  function ccOf(c) {
    var m = (c.id || '').match(/\.([a-z]{2})(@|$)/i);
    var cc = m ? m[1].toLowerCase() : (c.country || '').toLowerCase();
    return cc === 'gb' ? 'uk' : cc;
  }
  function movieTags(c) {
    var cc = ccOf(c), t = { all: 1 };
    if (ARAB_CC.indexOf(cc) >= 0) t.arabic = 1;
    if (cc === 'us') t.usa = 1;
    if (WEST_CC.indexOf(cc) >= 0 && cc !== 'us' && cc !== 'ca' && cc !== 'au' && cc !== 'nz') t.euro = 1;
    GENRES.forEach(function (g) { if (g[2] && g[2].test(c.name)) t[g[0]] = 1; });
    return t;
  }
  function movieRank(c) {
    var cc = ccOf(c);
    if (ARAB_CC.indexOf(cc) >= 0) return 0;       // العربية (مترجمة) أولاً
    if (cc === 'us' || cc === 'uk' || cc === 'gb') return 1;
    if (WEST_CC.indexOf(cc) >= 0) return 2;        // ثم الأوروبية
    return 3;
  }
  var movieItems = [];
  function renderChips() {
    var counts = {};
    movieItems.forEach(function (it) { for (var k in it.tags) counts[k] = (counts[k] || 0) + 1; });
    chipsEl.innerHTML = '';
    GENRES.forEach(function (g) {
      if (g[0] !== 'all' && !counts[g[0]]) return;
      var b = document.createElement('button');
      b.className = 'chip focusable' + (state.genre === g[0] ? ' active' : '');
      b.dataset.genre = g[0];
      b.innerHTML = g[1] + ' <small>' + (counts[g[0]] || 0) + '</small>';
      chipsEl.appendChild(b);
    });
  }
  chipsEl.addEventListener('click', function (e) {
    var b = e.target.closest('.chip'); if (!b) return;
    if (state.tab === 'lessons') {
      ls.col = +b.dataset.lc; lsRenderChips(); lsShowTracks(false);
      var lb = chipsEl.querySelector('[data-lc="' + ls.col + '"]'); if (lb) lb.focus();
      return;
    }
    if (state.tab === 'qvideo') {
      qv.filter = b.dataset.qv; qvRenderChips(); qvShow(false);
      var vb = chipsEl.querySelector('[data-qv="' + qv.filter + '"]'); if (vb) vb.focus();
      return;
    }
    if (state.tab === 'quran') {
      qr.col = +b.dataset.qc; qrRenderChips(); qrShowTracks(false);
      var qb = chipsEl.querySelector('[data-qc="' + qr.col + '"]'); if (qb) qb.focus();
      return;
    }
    if (state.tab === 'search') {
      var key = b.dataset.vs;
      if (key.indexOf('ext:') === 0) { openExternal(key.slice(4)); return; }
      vs.filter = key; vsRenderChips(); vsShow(false);
      var nb = chipsEl.querySelector('[data-vs="' + key + '"]'); if (nb) nb.focus();
      return;
    }
    chipsEl.querySelectorAll('.chip').forEach(function (x) { x.classList.toggle('active', x === b); });
    state.genre = b.dataset.genre; filterMovies(false);
    b.focus();
  });
  function filterMovies(keep) {
    setItems(movieItems.filter(function (it) { return it.tags[state.genre]; }), keep);
  }
  function showMovies(keepFocus) {
    state.view = 'channels'; state.country = null;
    backBtn.classList.add('hidden');
    titleEl.textContent = 'أفلام';
    searchEl.placeholder = 'ابحث عن قناة أفلام...';
    if (!keepFocus) loading('جارٍ تحميل قنوات الأفلام...');
    var token = viewKey();
    var movText = null, freeText = null;
    var render = function (text, keep) {
      if (viewKey() !== token) return;
      if (text !== undefined) movText = text;
      var list = parseM3U(movText || '');   // كل القنوات كما في المصدر، ومنها قنوات الاشتراك المدفوعة
      var seenM = {}; list.forEach(function (c) { seenM[c.url] = 1; });
      if (freeText) freeList(freeText).forEach(function (c) {
        if ((/movie|cinema|film/i.test(c.group || '') || /movie|cinema|film|kino|cine\b/i.test(c.name)) && !seenM[c.url]) { seenM[c.url] = 1; list.push(c); }
      });
      list = list.map(function (c, i) { c._r = movieRank(c); c._o = i; return c; })
                 .sort(function (a, b) { return a._r - b._r || a._o - b._o; });
      movieItems = sortWorkingFirst(list).map(function (c) {
        var it = toChannelItem(c);
        it.tags = movieTags(c);
        if (PAID.test(c.name)) { it.tags.paid = 1; it.badge = 'مدفوعة'; }
        if (c.src === 'Free-TV') it.tags.freetv = 1;
        var cc = ccOf(c);
        // القنوات العربية التي تعرض أفلاماً أجنبية بترجمة عربية، مقابل قنوات الأفلام العربية
        var foreign = /max|hollywood|bollywood|action|thriller|cinema ?[12]|movies/i.test(c.name) && !/rotana|nile/i.test(c.name);
        it.sub = it.tags.arabic ? (foreign ? 'أفلام أجنبية • ترجمة عربية' : 'أفلام عربية') : (cc ? countryName(cc, cc.toUpperCase()) : 'أفلام');
        it.alt = (c.group || '') + ' ' + cc;
        return it;
      });
      renderChips();
      filterMovies(keep);
      if (!keep) focusGrid(false);
    };
    getPlaylist('@freetv', function (t) { freeText = t; render(undefined, true); })
      .then(function (t) { freeText = t; if (movText !== null) render(undefined, true); }).catch(function () {});
    getPlaylist('categories/movies.m3u', function (t) { render(t, true); })
      .then(function (t) { render(t, !!keepFocus); })
      .catch(function () { if (freeText) render('', false); else offline(showMovies); });
  }

  // ===================== شعارات مخصصة =====================
  // شعارات مضمّنة في التطبيق + ملف logos/logos.json في مستودعك (لإضافة شعارات جديدة دون تحديث التطبيق)
  var LOGOS = { cinefrisson: 'logos/cine-plus-frisson.png' };
  var remoteLogos = loadJSON('remoteLogos', {});
  fetch(OWN_REPO + 'logos/logos.json', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
    if (!j) return;
    var m = {};
    for (var k in j) if (k !== '_') m[norm(k)] = /^https?:/.test(j[k]) ? j[k] : OWN_REPO + 'logos/' + j[k];
    remoteLogos = m; saveJSON('remoteLogos', m);
  }).catch(function () {});
  function nameKey(name) { return norm(String(name || '').replace(/\s*\((\d{3,4}p|sd|hd|fhd|4k)\)\s*/gi, ' ')); }
  function logoFor(c) {
    var k = nameKey(c.name);
    return LOGOS[k] || remoteLogos[k] || c.logo;
  }

  function toChannelItem(c) {
    return {
      kind: 'channel', ch: c, title: c.name, logo: logoFor(c), alt: c.src || '',
      sub: c.featured ? (c.group || 'مختارة') : groupAr(c.group),
      badge: isPlaceholder(c.url) ? 'اشتراك' : (failed[c.url] && Date.now() - failed[c.url] < 432e5 ? 'غير متاحة مؤقتاً' : '')
    };
  }

  function offline(retry) {
    grid.innerHTML = '';
    showStatus('تعذّر الاتصال بالإنترنت أو بمصادر القنوات.<br>سيُعاد المحاولة تلقائياً خلال 10 ثوانٍ...');
    var token = viewKey();
    setTimeout(function () { if (viewKey() === token) retry(); }, 10000);
  }

  // ===================== تسلسل الحلقات =====================
  var ORD = { 'الاولي': 1, 'الاولى': 1, 'الثانيه': 2, 'الثالثه': 3, 'الرابعه': 4, 'الخامسه': 5, 'السادسه': 6, 'السابعه': 7, 'الثامنه': 8, 'التاسعه': 9, 'العاشره': 10 };
  function toLatinDigits(t) { return String(t).replace(/[٠-٩]/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'.indexOf(d); }); }
  /** رقم الحلقة من العنوان: «الحلقة 5» «حلقة ٥» «ح5» «Episode 5» «EP05» «الحلقة الأولى» */
  function episodeNo(title) {
    var t = toLatinDigits(title || '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
    var m = t.match(/(?:الحلقه|حلقه|episode|ep\.?|ح)\s*[:\-#]?\s*(\d{1,4})/i);
    if (m) return +m[1];
    m = t.match(/(?:الحلقه|حلقه)\s+(ال\S+)/);
    if (m && ORD[m[1]]) return ORD[m[1]];
    return null;
  }
  /** اسم المسلسل تقريباً: العنوان بلا رقم الحلقة والكلمات العامة */
  function seriesKey(title) {
    var t = toLatinDigits(title || '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').toLowerCase();
    t = t.replace(/(?:الحلقه|حلقه|episode|ep\.?)\s*[:\-#]?\s*\S*/gi, ' ').replace(/\d+/g, ' ')
         .replace(/مسلسل|كامله?|hd|full|الجزء|جزء|[|()\[\]\-_:،,.!"'«»]/gi, ' ');
    return t.split(/\s+/).filter(function (w) { return w.length > 1; });
  }
  function sameSeries(a, b) {
    var A = seriesKey(a), B = seriesKey(b); if (!A.length || !B.length) return false;
    var hit = A.filter(function (w) { return B.indexOf(w) >= 0; }).length;
    return hit / Math.min(A.length, B.length) >= 0.6;
  }
  function episodeQueue(items, idx) {
    var it = items[idx], n = episodeNo(it.title);
    if (n === null || it.src !== 'YouTube') return null;
    var byNo = {};
    items.forEach(function (x) {
      if (x.src !== 'YouTube' || x.badge === 'قائمة تشغيل') return;
      var k = episodeNo(x.title);
      if (k !== null && !byNo[k] && sameSeries(x.title, it.title)) byNo[k] = x;
    });
    byNo[n] = it;
    var nums = Object.keys(byNo).map(Number).filter(function (k) { return k >= n; }).sort(function (a, b) { return a - b; });
    return nums.length > 1 ? nums.map(function (k) { return byNo[k].ch; }) : null;
  }

  function open(idx) {
    var it = state.items[idx]; if (!it) return;
    state.lastFocus[viewKey()] = idx;
    if (it.kind === 'section') { state.lastFocus['home::'] = idx; return setTab(it.key); }
    if (it.kind === 'sub') { leaveSubs(); return it.go(); }
    if (it.kind === 'country') return showCountry(it.code, it.title);
    if (it.kind === 'reader') return showReader(it.idx);
    if (it.kind === 'qlive') return showQuranLive();
    if (it.kind === 'vreader') return showVReader(it.idx);
    if (it.kind === 'sheikh') return showSheikh(it.idx);
    if (state.tab === 'search' && it.lib) {
      var libs = state.items.filter(function (x) { return x.lib; });
      return play(libs.map(function (x) { return x.ch; }), libs.indexOf(it));
    }
    if (state.tab === 'search') {
      var n = it.src === 'YouTube' ? episodeNo(it.title) : null;
      if (n !== null) {
        // نبحث عن الحلقات التالية لملء الناقص، ثم نشغّل بالترتيب (بحد أقصى 7 ثوانٍ انتظار)
        toast('جارٍ تجهيز الحلقات بالترتيب...');
        var name = seriesKey(it.title).join(' '), items = state.items.slice();
        var extra = [n + 1, n + 3, n + 6].map(function (k) {
          return searchYouTube(name + ' الحلقة ' + k).catch(function () { return []; });
        });
        var started = false, go = function (more) {
          if (started) return; started = true;
          var q = episodeQueue(items.concat(more || []), idx);
          if (q) { toast('تشغيل الحلقات بالترتيب: ' + q.length + ' حلقة (من الحلقة ' + n + ')'); play(q, 0); }
          else play(state.items.map(function (x) { return x.ch; }), idx);
        };
        setTimeout(function () { go([]); }, 7000);
        Promise.all(extra).then(function (r) { go([].concat.apply([], r)); });
        return;
      }
      if (it.badge === 'قائمة تشغيل') toast('تشغيل كل حلقات القائمة بالترتيب');
    }
    var list = state.items.map(function (x) { return x.ch; });
    play(list, idx);
  }

  function back() {
    if (!dlg.classList.contains('hidden')) { closeLists(); return true; }
    if (!$('player').classList.contains('hidden')) { closeWebPlayer(); return true; }
    if (document.activeElement === searchEl && searchEl.value) { searchEl.value = ''; if (state.tab !== 'search') applySearch(); return true; }
    if (state.tab === 'countries' && state.view === 'channels') { searchEl.value = ''; showCountries(true); return true; }
    if (state.country === 'qlive') { showSubs('qlive'); return true; }
    if (state.view === 'readers' && SUB_TABS.indexOf(state.tab) >= 0) { searchEl.value = ''; showSubs(state.tab); return true; }
    if (state.tab === 'quran' && state.view === 'channels') { searchEl.value = ''; showReaders(true); return true; }
    if (state.tab === 'qvideo' && state.view === 'channels') { searchEl.value = ''; showVReaders(true); return true; }
    if (state.tab === 'lessons' && state.view === 'channels') { searchEl.value = ''; showSheikhs(true); return true; }
    if (state.tab !== 'home') { setTab('home'); return true; }   // من أي قسم ← الصفحة الرئيسية
    return false;   // لا يوجد رجوع داخلي ← يغلق التطبيق (يقرره الطرف الأصلي)
  }

  // ===================== التشغيل =====================
  var YT_RE = /^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i;
  function isYT(url) { return YT_RE.test(url || ''); }
  function isEmbed(url) { return isYT(url) || /dailymotion\.com\/video\/|\/videos\/embed\/|archive\.org\/embed\/|maspero\.eg\/stream\//i.test(url || ''); }
  function ytEmbed(url) {
    var dm = url.match(/dailymotion\.com\/video\/([a-z0-9]+)/i);
    if (dm) return 'https://www.dailymotion.com/embed/video/' + dm[1] + '?autoplay=1';
    if (/\/videos\/embed\/|archive\.org\/embed\//i.test(url)) return url + (url.indexOf('?') < 0 ? '?' : '&') + 'autoplay=1';
    var m = url.match(/[?&]v=([\w-]{6,})/) || url.match(/youtu\.be\/([\w-]{6,})/);
    var pl = url.match(/[?&]list=([\w-]+)/);
    if (pl && !m) return 'https://www.youtube.com/embed/videoseries?list=' + pl[1] + '&autoplay=1&playsinline=1&cc_load_policy=0';
    if (m) return 'https://www.youtube.com/embed/' + m[1] + '?autoplay=1&rel=0&playsinline=1&cc_load_policy=0&iv_load_policy=3';
    var ch = url.match(/\/channel\/(UC[\w-]+)/);
    if (ch) return 'https://www.youtube.com/embed/live_stream?channel=' + ch[1] + '&autoplay=1&playsinline=1';
    return url;
  }
  // قنوات مدرجة بالاسم فقط (اشتراك مدفوع بلا بث مجاني)، رابطها يبدأ بـ unavailable:
  function isPlaceholder(url) { return /^unavailable:/i.test(url || ''); }
  function play(list, idx) {
    if (isPlaceholder(list[idx] && list[idx].url)) {
      toast('«' + list[idx].name + '» قناة اشتراك مدفوعة، ولا يتوفر لها بث مجاني حالياً');
      return;
    }
    // لا نرسل هذه القنوات للمشغل حتى لا يتوقف التنقل عندها
    var target = list[idx];
    list = list.filter(function (c) { return !isPlaceholder(c.url); });
    idx = list.indexOf(target);
    lastPlayed = list;
    if (isNative) {
      // مشغل أندرويد الأصلي (ExoPlayer): أسرع وأقوى، ويدعم روابط http وكل الصيغ
      try {
        Android.play(JSON.stringify(list.map(function (c) {
          return { name: c.name, url: c.url, logo: c.logo || '', group: groupAr(c.group), ua: c.ua || '', ref: c.ref || '', fav: isFav(c.url), vod: !!c.vod, sub: c.sub || '', subLang: c.subLang || '' };
        })), idx);
        return;
      } catch (e) {}
    }
    webPlay(list, idx);
  }

  // يستدعيها التطبيق الأصلي عند فشل قناة، لنقلها لآخر القائمة
  window.onChannelFailed = function (url) { failed[url] = Date.now(); saveJSON('failed', failed); };
  // يستدعيها المشغل الأصلي عند إضافة/إزالة قناة من المفضلة أثناء المشاهدة
  window.onFavSet = function (url, on) {
    var c = null;
    for (var i = 0; i < lastPlayed.length; i++) if (lastPlayed[i].url === url) { c = lastPlayed[i]; break; }
    if (!c) for (var j = 0; j < favs.length; j++) if (favs[j].url === url) { c = favs[j]; break; }
    if (c) setFav(c, on, true);
    if (state.tab === 'favorites') showFavorites(true); else applySearch(true);
    if (state.view === 'channels') focusGrid(true);
  };
  window.onChannelOk = function (url) { if (failed[url]) { delete failed[url]; saveJSON('failed', failed); } };

  var hls = null, wp = { list: [], idx: 0, dir: 1, streak: 0, skipT: 0 }, osdT, retryN = 0;
  function webPlay(list, idx) {
    wp.list = list; wp.idx = (idx + list.length) % list.length; retryN = 0;
    $('player').classList.remove('hidden');
    startWeb();
  }
  function startWeb() {
    var c = wp.list[wp.idx], v = $('video'), msg = $('player-msg');
    msg.classList.add('hidden');
    $('osd-name').textContent = (isFav(c.url) ? '★ ' : '') + c.name;
    $('osd-sub').textContent = (wp.idx + 1) + ' / ' + wp.list.length + (c.group ? ' • ' + groupAr(c.group) : '');
    $('osd-logo').src = c.logo || 'icon.svg';
    showOsd();
    if (hls) { hls.destroy(); hls = null; }
    var fail = function () {
      if (retryN++ < 2) return setTimeout(startWeb, 1500);
      window.onChannelFailed(c.url);
      if (wp.list.length > 1 && wp.streak < 12) {
        // التخطي التلقائي للقناة التالية في نفس اتجاه التنقل
        wp.streak++;
        msg.textContent = '«' + c.name + '» لا تعمل حالياً — الانتقال إلى القناة التالية...';
        msg.classList.remove('hidden');
        clearTimeout(wp.skipT);
        wp.skipT = setTimeout(function () { wp.idx = (wp.idx + wp.dir + wp.list.length) % wp.list.length; retryN = 0; startWeb(); }, 2000);
        return;
      }
      wp.streak = 0;
      msg.textContent = 'عدة قنوات متتالية لا تعمل — تحقق من الإنترنت، أو استخدم ▲ ▼ للتنقل';
      msg.classList.remove('hidden');
    };
    // قنوات يوتيوب: تُعرض داخل التطبيق في مشغل مدمج
    var yf = $('yt-frame');
    if (isEmbed(c.url)) {
      v.pause(); v.removeAttribute('src'); v.style.display = 'none';
      if (!yf) { yf = document.createElement('iframe'); yf.id = 'yt-frame'; yf.setAttribute('allow', 'autoplay; encrypted-media; fullscreen');
        yf.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin'); yf.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;border:0';
        $('player').insertBefore(yf, $('osd')); }
      yf.style.display = 'block'; yf.src = ytEmbed(c.url);
      return;
    }
    if (yf) { yf.src = 'about:blank'; yf.style.display = 'none'; }
    v.style.display = '';
    v.controls = !!c.vod;
    Array.prototype.slice.call(v.querySelectorAll('track')).forEach(function (t) { t.remove(); });
    if (c.vod) {
      $('osd-sub').textContent = c.group || '';
      v.src = c.url; v.onerror = function () { msg.textContent = 'تعذّر تشغيل الفيلم'; msg.classList.remove('hidden'); };
      v.onended = function () {   // الانتقال تلقائياً للجزء التالي من الفيلم
        var n = wp.list[wp.idx + 1];
        if (n && n.vod && n.id === c.id) zap(1);
      };
      var pos = loadJSON('resume', {})[c.url];
      if (pos) v.currentTime = pos;
      if (c.sub) srtToVtt(c.sub).then(function (u) {
        var tr = document.createElement('track'); tr.kind = 'subtitles'; tr.src = u; tr.srclang = c.subLang || 'ar'; tr.default = true;
        v.appendChild(tr); if (v.textTracks[0]) v.textTracks[0].mode = 'showing';
      }).catch(function () {});
      v.play().catch(function () {});
      return;
    }
    if (window.Hls && Hls.isSupported() && !/\.(mp4|mkv)(\?|$)/i.test(c.url)) {
      hls = new Hls({ maxBufferLength: 30, liveSyncDurationCount: 3, manifestLoadingMaxRetry: 3, levelLoadingMaxRetry: 4 });
      hls.on(Hls.Events.ERROR, function (_, d) {
        if (!d.fatal) return;
        if (d.type === Hls.ErrorTypes.MEDIA_ERROR) return hls.recoverMediaError();
        fail();
      });
      hls.on(Hls.Events.MANIFEST_PARSED, function () { retryN = 0; wp.streak = 0; window.onChannelOk(c.url); v.play().catch(function () {}); });
      hls.loadSource(c.url); hls.attachMedia(v);
    } else {
      v.src = c.url; v.onerror = fail;
      v.play().catch(function () {});
    }
  }
  function srtToVtt(url) {
    return fetch(url).then(function (r) { return r.text(); }).then(function (t) {
      var vtt = /^WEBVTT/.test(t) ? t : 'WEBVTT\n\n' + t.replace(/\r/g, '').replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, '$1.$2');
      return URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
    });
  }
  // حفظ موضع المشاهدة للأفلام لاستكمالها لاحقاً
  setInterval(function () {
    var v = $('video'), c = wp.list[wp.idx];
    if (!c || !c.vod || $('player').classList.contains('hidden') || !v.duration) return;
    var r = loadJSON('resume', {});
    if (v.currentTime > 30 && v.currentTime < v.duration - 60) r[c.url] = Math.floor(v.currentTime); else delete r[c.url];
    saveJSON('resume', r);
  }, 5000);
  function zap(d) { clearTimeout(wp.skipT); wp.dir = d < 0 ? -1 : 1; wp.streak = 0; wp.idx = (wp.idx + d + wp.list.length) % wp.list.length; retryN = 0; startWeb(); }
  function showOsd() {
    var o = $('osd'); o.classList.remove('fade');
    clearTimeout(osdT); osdT = setTimeout(function () { o.classList.add('fade'); }, 4000);
  }
  function closeWebPlayer() {
    clearTimeout(wp.skipT);
    var yf = $('yt-frame'); if (yf) { yf.src = 'about:blank'; yf.style.display = 'none'; }
    if (hls) { hls.destroy(); hls = null; }
    var v = $('video'); v.pause(); v.removeAttribute('src'); v.load();
    $('player').classList.add('hidden');
    focusGrid(true);
  }
  $('player').addEventListener('click', showOsd);

  // ===================== التنقل بالريموت (Spatial Navigation) =====================
  function focusables() {
    var root = dlg && !dlg.classList.contains('hidden') ? dlg : document;
    return Array.prototype.filter.call(root.querySelectorAll('.focusable'), function (el) {
      return el.offsetParent !== null;
    });
  }
  function focusGrid(keep) {
    if (dlg && !dlg.classList.contains('hidden')) return;   // لا نسحب التركيز من نافذة «قوائمي»
    var idx = keep ? (state.lastFocus[viewKey()] || 0) : 0;
    var el = grid.querySelector('[data-idx="' + idx + '"]') || grid.querySelector('.card');
    if (el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'center' }); }
    else document.querySelector('.tab.active').focus();
  }
  function moveFocus(dir) {
    var cur = document.activeElement;
    if (!cur || !cur.classList.contains('focusable')) { focusGrid(true); return; }
    var r = cur.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    var best = null, bestScore = Infinity;
    focusables().forEach(function (el) {
      if (el === cur) return;
      var b = el.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2;
      var dx = x - cx, dy = y - cy, main, cross;
      if (dir === 'left')  { if (b.right > r.left + 1) return; main = -dx; cross = Math.abs(dy); if (Math.abs(dy) > r.height / 2) cross *= 4; }
      if (dir === 'right') { if (b.left < r.right - 1) return; main = dx; cross = Math.abs(dy); if (Math.abs(dy) > r.height / 2) cross *= 4; }
      if (dir === 'up')    { if (b.bottom > r.top + 1) return; main = -dy; cross = Math.abs(dx); }
      if (dir === 'down')  { if (b.top < r.bottom - 1) return; main = dy; cross = Math.abs(dx); }
      var score = main + cross * 2;
      if (score < bestScore) { bestScore = score; best = el; }
    });
    if (best) {
      best.focus({ preventScroll: true });
      if (grid.contains(best)) best.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  document.addEventListener('keydown', function (e) {
    var k = e.key, playerOpen = !$('player').classList.contains('hidden');
    if (playerOpen) {
      var cur = wp.list[wp.idx], vv = $('video');
      if (cur && cur.vod) {
        if (k === 'ArrowRight' || k === 'MediaFastForward') { vv.currentTime += 10; e.preventDefault(); showOsd(); return; }
        if (k === 'ArrowLeft' || k === 'MediaRewind') { vv.currentTime = Math.max(0, vv.currentTime - 10); e.preventDefault(); showOsd(); return; }
        if (k === 'Enter' || k === ' ' || k === 'MediaPlayPause') { if (vv.paused) vv.play(); else vv.pause(); e.preventDefault(); return; }
        if (k === 'ArrowUp' || k === 'ArrowDown') { showOsd(); e.preventDefault(); return; }
      }
      if (k === 'ArrowUp' || k === 'ChannelUp' || k === 'PageUp') { zap(-1); e.preventDefault(); }
      else if (k === 'ArrowDown' || k === 'ChannelDown' || k === 'PageDown') { zap(1); e.preventDefault(); }
      else if (k === 'Escape' || k === 'Backspace' || k === 'GoBack' || k === 'BrowserBack') { closeWebPlayer(); e.preventDefault(); }
      else if (k === 'f' || k === 'F' || k === 'ContextMenu') { var pc = wp.list[wp.idx]; setFav(pc, !isFav(pc.url)); showOsd(); }
      else showOsd();
      return;
    }
    var inSearch = document.activeElement === searchEl;
    var ae = document.activeElement, inField = ae && ae.tagName === 'INPUT' && ae !== searchEl;
    if (inField) {   // حقول نافذة القوائم
      if (k === 'Enter') { e.preventDefault(); if (ae === lName) lUrl.focus(); else addList(); return; }
      if (k === 'ArrowUp' || k === 'ArrowDown') { e.preventDefault(); moveFocus(k === 'ArrowUp' ? 'up' : 'down'); return; }
      if (k === 'Escape' || k === 'GoBack' || k === 'BrowserBack') { e.preventDefault(); back(); }
      return;
    }
    var card = document.activeElement && document.activeElement.classList.contains('card') ? document.activeElement : null;
    if (card && (k === 'Enter' || k === ' ')) {
      // ضغطة قصيرة = تشغيل، ضغطة مطوّلة = إضافة/إزالة من المفضلة
      e.preventDefault();
      if (!e.repeat && !holdT) {
        var idx = +card.dataset.idx;
        holdT = setTimeout(function () { holdT = 'done'; toggleFavAt(idx); }, 650);
      }
      return;
    }
    if (card && (k === 'ContextMenu' || k === 'f' || k === 'F' || k === 'ColorF2Yellow' || k === 'BrowserFavorites')) {
      e.preventDefault(); toggleFavAt(+card.dataset.idx); return;
    }
    var dirs = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
    if (dirs[k]) {
      if (inSearch && (k === 'ArrowLeft' || k === 'ArrowRight') && searchEl.value) return; // تحريك المؤشر داخل النص
      e.preventDefault(); moveFocus(dirs[k]);
    } else if (k === 'Enter' && inSearch) {
      e.preventDefault(); searchEl.blur();
      if (state.tab === 'search') { videoSearch(searchEl.value); return; }
      focusGrid(false);
    } else if (k === 'Escape' || k === 'GoBack' || k === 'BrowserBack' || (k === 'Backspace' && !inSearch)) {
      e.preventDefault(); back();
    }
  });

  var holdT = null;
  document.addEventListener('keyup', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (holdT && holdT !== 'done') {
      clearTimeout(holdT);
      var c = document.activeElement;
      if (c && c.classList.contains('card')) open(+c.dataset.idx);
    }
    holdT = null;
  });
  // المحمول: اللمس المطوّل
  grid.addEventListener('contextmenu', function (e) {
    var c = e.target.closest('.card'); if (!c) return;
    e.preventDefault(); toggleFavAt(+c.dataset.idx);
  });

  // إطار واضح حول مربع البحث عند التركيز (بديل :focus-within غير المدعوم في الأجهزة القديمة)
  searchEl.addEventListener('focus', function () { searchEl.parentNode.className += ' focused'; });
  searchEl.addEventListener('blur', function () { searchEl.parentNode.className = searchEl.parentNode.className.replace(/\s*focused/g, ''); });

  // ===================== قوائمي (روابط M3U يضيفها المستخدم) =====================
  var userLists = loadJSON('userLists', []);
  var dlg = $('lists-dlg'), lName = $('list-name'), lUrl = $('list-url'), lItems = $('list-items'), lastFocusBeforeDlg = null;
  function renderLists() {
    lItems.innerHTML = '';
    if (!userLists.length) { lItems.innerHTML = '<p class="empty">لم تُضف أي قائمة بعد.</p>'; return; }
    userLists.forEach(function (l, i) {
      var row = document.createElement('div'); row.className = 'lrow';
      var info = document.createElement('div'); info.className = 'linfo';
      info.innerHTML = '<b></b><small></small>';
      info.firstChild.textContent = l.name + (l.count ? ' (' + l.count + ' قناة)' : '');
      info.lastChild.textContent = l.url.length > 60 ? l.url.slice(0, 57) + '...' : l.url;
      var del = document.createElement('button'); del.className = 'btn danger focusable'; del.textContent = 'حذف';
      del.addEventListener('click', function () {
        userLists.splice(i, 1); saveJSON('userLists', userLists); renderLists(); toast('حُذفت القائمة');
        (dlg.querySelector('.lrow .btn') || lUrl).focus();
      });
      row.appendChild(info); row.appendChild(del); lItems.appendChild(row);
    });
  }
  function openLists() {
    lastFocusBeforeDlg = document.activeElement;
    renderLists(); dlg.classList.remove('hidden'); lUrl.focus();
  }
  function closeLists() {
    dlg.classList.add('hidden');
    if (state.tab === 'all') showAll(); else setTab('all');   // عرض القنوات بعد التعديل
  }
  function addList() {
    var url = lUrl.value.trim(), name = lName.value.trim();
    if (!/^https?:\/\//i.test(url)) { toast('اكتب رابطاً صحيحاً يبدأ بـ http:// أو https://'); lUrl.focus(); return; }
    for (var i = 0; i < userLists.length; i++) if (userLists[i].url === url) { toast('هذه القائمة مضافة من قبل'); return; }
    if (!name) name = 'قائمتي ' + (userLists.length + 1);
    var btn = $('list-add'); btn.disabled = true; btn.textContent = 'جارٍ التحميل...';
    fetchText(userUrl(url), 45000).then(function (t) {
      var n = parseM3U(t).length;
      if (!n) throw new Error('empty');
      cachePut('user:' + url, t);
      userLists.push({ name: name, url: url, count: n }); saveJSON('userLists', userLists);
      lName.value = ''; lUrl.value = ''; renderLists();
      toast('تمت إضافة «' + name + '»: ' + n + ' قناة ✓');
    }).catch(function () {
      toast('تعذّر تحميل القائمة. تأكد من الرابط ومن الاتصال بالإنترنت');
    }).then(function () { btn.disabled = false; btn.textContent = 'إضافة'; });
  }
  if ($('lists-btn')) $('lists-btn').addEventListener('click', openLists);
  $('list-add').addEventListener('click', addList);
  $('list-close').addEventListener('click', closeLists);

  // ===================== زر التحديث =====================
  var refreshBtn = $('refresh'), lastEl = $('last-update');
  function showLast() {
    var t = loadJSON('lastUpdate', 0);
    if (!t) { lastEl.textContent = ''; return; }
    var d = new Date(t), p = function (n) { return (n < 10 ? '0' : '') + n; };
    lastEl.textContent = 'آخر تحديث ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function refreshAll(silent) {
    if (refreshBtn.className.indexOf('spin') >= 0) return;
    refreshBtn.className += ' spin';
    forceRefresh = true;
    if (!silent) toast('جارٍ التحديث...');
    var done = function (ok) {
      forceRefresh = false;
      refreshBtn.className = refreshBtn.className.replace(/\s*spin/g, '');
      if (ok) { saveJSON('lastUpdate', Date.now()); showLast(); }
      if (!silent) toast(ok ? 'تم التحديث ✓' : 'تعذّر التحديث، تحقق من الإنترنت');
    };
    // جلب أحدث فهرس للتلاوات ثم إعادة عرض الشاشة الحالية
    qr.data = null;
    loadQuran().then(function () { return true; }, function () { return false; }).then(function (ok) {
      var v = state.view;
      if (v === 'home') showHome();
      else if (v === 'subs') { ls.data = null; showSubs(state.tab); }
      else if (state.tab === 'qlive') showQuranLive();
      else if (state.tab === 'quran') { if (v === 'readers') showReaders(true); else showReader(qr.reader); }
      else if (state.tab === 'lessons') { ls.data = null; loadLessons().then(function () { if (state.tab !== 'lessons') return; if (state.view === 'readers') showSheikhs(true); else showSheikh(ls.sheikh); }).catch(function () {}); }
      else if (state.tab === 'qvideo' && v === 'channels') { delete qv.results[qv.key]; saveJSON(qv.key, null); showVReader(qv.reader); }
      setTimeout(function () { done(ok); }, 800);
    });
    if (isNative && Android.checkUpdate && !silent) Android.checkUpdate();   // والتحقق من إصدار جديد للتطبيق
  }
  refreshBtn.addEventListener('click', function () { refreshAll(false); });
  showLast();
  // تحديث تلقائي مرة يومياً عند فتح التطبيق
  if (Date.now() - loadJSON('lastUpdate', 0) > 24 * 3600 * 1000) setTimeout(function () { refreshAll(true); }, 4000);

  var searchT;
  searchEl.addEventListener('input', function () {
    clearTimeout(searchT);
    if (state.tab === 'search') return;   // في بحث الفيديو: البحث عند الضغط على OK فقط
    searchT = setTimeout(function () { applySearch(); }, 250);
  });
  document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () { if (state.tab !== t.dataset.tab || state.country) setTab(t.dataset.tab); });
  });
  backBtn.addEventListener('click', back);

  // واجهة يستدعيها التطبيق الأصلي
  window.App = {
    back: back,
    refresh: function () { refreshAll(false); },
    toast: toast
  };

  // تحديث القوائم تلقائياً إن بقي التطبيق مفتوحاً لفترة طويلة


  // تسجيل Service Worker لنسخة الويب (يعمل دون اتصال)
  if (!isNative && 'serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }

  setTab('home');
})();
