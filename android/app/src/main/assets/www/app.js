/* قنواتي العالمية — منطق التطبيق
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
  function getPlaylist(path, onUpdate) {
    var urls = path === '@featured' ? FEATURED : MIRRORS.map(function (m) { return m + path; });
    return cacheGet(path).then(function (c) {
      var fresh = function () {
        return fetchFirst(urls).then(function (t) { cachePut(path, t); return t; });
      };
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
          id: attr(l, 'tvg-id')
        };
      } else if (l.indexOf('#EXTVLCOPT:http-user-agent=') === 0 && cur) {
        cur.ua = l.split('=').slice(1).join('=');
      } else if (l.indexOf('#EXTVLCOPT:http-referrer=') === 0 && cur) {
        cur.ref = l.split('=').slice(1).join('=');
      } else if (l[0] !== '#' && cur) {
        cur.url = l;
        if (!seen[l]) { seen[l] = 1; if (extra) extra(cur); out.push(cur); }
        cur = null;
      }
    }
    return out;
  }
  function cleanName(n) {
    return n.replace(/\s*\[(Not 24\/7|Geo-blocked)\]\s*/gi, ' ')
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
    var b = document.createElement('button');
    b.className = 'card focusable' + (item.kind === 'country' ? ' country' : item.kind === 'film' ? ' film' : '');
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
  function applySearch(keepFocus) {
    var q = searchEl.value.trim().toLowerCase();
    state.items = (!q || state.tab === 'library') ? state.source : state.source.filter(function (it) {
      return (it.title + ' ' + (it.sub || '') + ' ' + (it.alt || '')).toLowerCase().indexOf(q) >= 0;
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
      if (state.tab === 'library' && state.rendered >= state.items.length) libNextPage();
    }
  });
  grid.addEventListener('focusin', function (e) {
    var idx = +e.target.dataset.idx;
    if (isNaN(idx)) return;
    state.lastFocus[viewKey()] = idx;
    if (idx > state.rendered - 25) renderMore();
    if (state.tab === 'library' && idx > state.items.length - 15) libNextPage();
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
    chipsEl.classList.toggle('hidden', tab !== 'movies' && tab !== 'library');
    if (tab === 'countries') showCountries(); else if (tab === 'favorites') showFavorites(); else if (tab === 'movies') showMovies(); else if (tab === 'library') showLibrary(); else showAll();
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
    var render = function (text, keep) {
      if (viewKey() !== token) return;
      var items = sortWorkingFirst(parseM3U(text)).map(toChannelItem);
      countryCounts[code] = items.length; saveJSON('countryCounts', countryCounts);
      setItems(items, keep);
      focusGrid(keep);
    };
    getPlaylist('countries/' + code + '.m3u', function (t) { render(t, true); })
      .then(function (t) { render(t, false); })
      .catch(function () { offline(function () { showCountry(code, name); }); });
  }

  function showAll() {
    state.view = 'channels'; state.country = null;
    backBtn.classList.add('hidden');
    titleEl.textContent = 'كل القنوات';
    searchEl.placeholder = 'ابحث في كل القنوات...';
    loading('جارٍ تحميل كل قنوات العالم...');
    var token = viewKey();
    var feat = '', all = '';
    var render = function (keep) {
      if (viewKey() !== token) return;
      var items = [];
      if (feat) items = parseM3U(feat, function (c) { c.featured = true; });
      var seen = {}; items.forEach(function (c) { seen[c.url] = 1; });
      if (all) parseM3U(all).forEach(function (c) { if (!seen[c.url]) items.push(c); });
      if (!items.length) return;
      setItems(sortWorkingFirst(items).map(toChannelItem), keep);
      focusGrid(keep);
    };
    var pf = getPlaylist('@featured', function (t) { feat = t; render(true); }).then(function (t) { feat = t; }).catch(function () {});
    var pa = getPlaylist('index.m3u', function (t) { all = t; render(true); }).then(function (t) { all = t; }).catch(function () {});
    Promise.all([pf, pa]).then(function () {
      if (!feat && !all) return offline(showAll);
      render(false);
    });
  }

  // ===================== المفضلة =====================
  function isFav(url) { for (var i = 0; i < favs.length; i++) if (favs[i].url === url) return true; return false; }
  function slim(c) { return { name: c.name, url: c.url, logo: c.logo || '', group: c.group || '', ua: c.ua || '', ref: c.ref || '' }; }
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
  // قنوات اشتراك مدفوعة لا يوجد لها بث مجاني رسمي — تُستبعد
  var PAID = /\b(bein|osn|star movies|fox movies|hbo|showtime|cinemax|sky cinema|starz|epix)\b|canal\+|paramount\+/i;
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
    ['euro', 'أوروبية', null],
    ['usa', 'أمريكية', null]
  ];
  state.genre = 'all';

  function ccOf(c) { var m = (c.id || '').match(/\.([a-z]{2})@/i); return m ? m[1].toLowerCase() : ''; }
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
    chipsEl.querySelectorAll('.chip').forEach(function (x) { x.classList.toggle('active', x === b); });
    if (state.tab === 'library') { lib.genre = b.dataset.genre; showLibrary(); }
    else { state.genre = b.dataset.genre; filterMovies(false); }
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
    var render = function (text, keep) {
      if (viewKey() !== token) return;
      var list = parseM3U(text).filter(function (c) { return !PAID.test(c.name); });
      list = list.map(function (c, i) { c._r = movieRank(c); c._o = i; return c; })
                 .sort(function (a, b) { return a._r - b._r || a._o - b._o; });
      movieItems = sortWorkingFirst(list).map(function (c) {
        var it = toChannelItem(c);
        it.tags = movieTags(c);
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
    getPlaylist('categories/movies.m3u', function (t) { render(t, true); })
      .then(function (t) { render(t, !!keepFocus); })
      .catch(function () { offline(showMovies); });
  }

  // ===================== مكتبة الأفلام (عند الطلب) =====================
  // المصدر: Internet Archive — آلاف الأفلام الكاملة المتاحة قانونياً ومجاناً (أغلبها كلاسيكية أمريكية وأوروبية)
  var IA = 'https://archive.org/';
  var LIB_EXCLUDE = ' AND NOT subject:(nudity OR nude OR sexploitation OR "nudie cutie" OR erotic OR erotica OR adult OR stag OR burlesque OR striptease OR "sex hygiene" OR exploitation OR sexploitation OR pinup) AND NOT title:(sex OR nude OR naked OR nudist OR strip)';
  var LIB_GENRES = [
    ['top', 'الأكثر مشاهدة', ''],
    ['subs', 'بترجمة', 'format:SubRip'],
    ['arabic', 'عربي', '(subject:arabic OR language:ara OR language:arabic)'],
    ['action', 'أكشن ومغامرات', 'subject:(action OR adventure OR swashbuckler)'],
    ['comedy', 'كوميديا', 'subject:(comedy OR comedies OR slapstick)'],
    ['horror', 'رعب', 'subject:(horror OR zombie OR vampire OR monster)'],
    ['scifi', 'خيال علمي', 'subject:("science fiction" OR sci-fi OR scifi OR space)'],
    ['crime', 'جريمة ونوار', 'subject:("film noir" OR noir OR crime OR gangster OR detective OR mystery)'],
    ['thriller', 'إثارة وتشويق', 'subject:(thriller OR suspense OR hitchcock)'],
    ['drama', 'دراما', 'subject:drama'],
    ['romance', 'رومانسية', 'subject:(romance OR romantic)'],
    ['western', 'ويسترن', 'subject:(western OR westerns OR cowboy)'],
    ['war', 'حروب', 'subject:(war OR "world war" OR military)'],
    ['family', 'عائلي ورسوم', 'subject:(family OR animation OR cartoon OR children OR kids)'],
    ['silent', 'سينما صامتة', 'subject:("silent film" OR silent OR chaplin OR keaton)'],
    ['musical', 'موسيقي', 'subject:(musical OR music)']
  ];
  var lib = { genre: 'top', page: 0, done: false, busy: false, token: 0 };

  function libQuery() {
    var q = 'collection:feature_films AND mediatype:movies' + LIB_EXCLUDE;
    var g = LIB_GENRES.filter(function (x) { return x[0] === lib.genre; })[0];
    if (g && g[2]) q += ' AND ' + g[2];
    var s = searchEl.value.trim().replace(/[()":]/g, ' ');
    if (s) q += ' AND (title:(' + s + ') OR subject:(' + s + '))';
    return IA + 'advancedsearch.php?q=' + encodeURIComponent(q) +
      '&fl[]=identifier&fl[]=title&fl[]=year&fl[]=downloads&sort[]=downloads+desc&rows=60&page=' + lib.page + '&output=json';
  }
  function filmItem(d) {
    var t = Array.isArray(d.title) ? d.title[0] : (d.title || d.identifier);
    return { kind: 'film', id: d.identifier, title: t, alt: d.identifier, logo: IA + 'services/img/' + d.identifier,
             sub: d.year ? String(d.year).slice(0, 4) : 'فيلم كامل', badge: lib.genre === 'arabic' ? 'عربي' : '' };
  }
  function renderLibChips() {
    chipsEl.innerHTML = '';
    LIB_GENRES.forEach(function (g) {
      var b = document.createElement('button');
      b.className = 'chip focusable' + (lib.genre === g[0] ? ' active' : '');
      b.dataset.genre = g[0]; b.textContent = g[1];
      chipsEl.appendChild(b);
    });
  }
  function showLibrary() {
    state.view = 'channels'; state.country = null;
    backBtn.classList.add('hidden');
    titleEl.textContent = 'مكتبة الأفلام';
    searchEl.placeholder = 'ابحث باسم الفيلم (بالإنجليزية)...';
    renderLibChips();
    lib.page = 0; lib.done = false; lib.busy = false; lib.token++;
    var keepChip = document.activeElement && document.activeElement.classList.contains('chip');
    loading('جارٍ تحميل الأفلام...');
    libNextPage(function () { if (!keepChip && document.activeElement !== searchEl) focusGrid(false); });
  }
  function libNextPage(cb) {
    if (lib.busy || lib.done) return;
    lib.busy = true; lib.page++;
    var token = lib.token, first = lib.page === 1;
    fetchJSON(libQuery()).then(function (d) {
      if (token !== lib.token || state.tab !== 'library') return;
      var r = d.response || {}, docs = (r.docs || []).map(filmItem);
      lib.busy = false;
      if (lib.page * 60 >= (r.numFound || 0) || !docs.length) lib.done = true;
      if (first) {
        state.source = docs; state.items = docs; state.rendered = 0;
        grid.innerHTML = ''; hideStatus();
        countEl.textContent = '(' + (r.numFound || 0).toLocaleString('ar') + ' فيلم)';
        if (!docs.length) showStatus('لا توجد أفلام مطابقة');
        renderMore();
      } else {
        Array.prototype.push.apply(state.source, docs);
        if (state.items !== state.source) Array.prototype.push.apply(state.items, docs);
        renderMore();
      }
      if (cb) cb();
    }).catch(function () {
      lib.busy = false; lib.page--;
      if (first && token === lib.token) offline(showLibrary);
    });
  }
  function fetchJSON(url) {
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { ctrl && ctrl.abort(); }, 20000);
    return fetch(url, { signal: ctrl && ctrl.signal }).then(function (r) {
      clearTimeout(timer); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json();
    });
  }
  /** يختار ملفات الفيديو (مع دعم الأفلام المقسّمة لأجزاء) والترجمة: العربية أولاً ثم الإنجليزية ثم التلقائية */
  var LANG_AR = { ar: 'العربية', en: 'الإنجليزية', fr: 'الفرنسية', de: 'الألمانية', es: 'الإسبانية', it: 'الإيطالية', ru: 'الروسية' };
  function pickFiles(meta) {
    var files = meta.files || [], groups = {};
    var md = meta.metadata || {}, filmLang = String([].concat(md.language || '')[0]).toLowerCase();
    var langCode = /^ar|arab/.test(filmLang) ? 'ar' : /^(en|eng)/.test(filmLang) || !filmLang ? 'en' : filmLang.slice(0, 2);
    // تجميع ملفات mp4 حسب الصيغة؛ ثم اختيار أفضل صيغة (h.264 حتى 720p)
    files.forEach(function (f) {
      if (!/\.(mp4|m4v)$/i.test(f.name || '')) return;
      var key = f.format || 'mp4';
      (groups[key] = groups[key] || []).push(f);
    });
    var best = null, bestScore = -1;
    Object.keys(groups).forEach(function (k) {
      var g = groups[k], h = +g[0].height || 0;
      var score = (h ? (h <= 720 ? h : 720 - (h - 720) / 4) : 300) + (/h\.264|mpeg4/i.test(k) ? 50 : 0);
      if (score > bestScore) { bestScore = score; best = g; }
    });
    if (!best) {
      var alt = files.filter(function (f) { return /\.(ogv|webm)$/i.test(f.name); });
      if (alt.length) best = [alt[0]];
    }
    if (!best) return { parts: [] };
    var natural = function (x, y) { return x.name.localeCompare(y.name, undefined, { numeric: true }); };
    best.sort(natural);
    var subs = files.filter(function (f) { return /\.(srt|vtt)$/i.test(f.name || ''); }).map(function (f) { return f.name; });
    var base = 'https://archive.org/download/' + encodeURIComponent(md.identifier) + '/';
    var enc = function (n) { return n.split('/').map(encodeURIComponent).join('/'); };
    var stem = function (n) { return n.replace(/(_512kb)?\.(mp4|m4v|ogv|webm)$/i, '').toLowerCase(); };
    var tag = function (n) { var m = n.toLowerCase().match(/\.([a-z]{2,7})\.(srt|vtt)$/); return m ? m[1] : ''; };
    var langOf = function (n) {
      var t = tag(n);
      if (t === 'asr') return { code: langCode, auto: true };
      if (/^(ar|ara|arabic)$/.test(t) || /arab|عرب/i.test(n)) return { code: 'ar' };
      if (/^(en|eng|english)$/.test(t) || /english/i.test(n)) return { code: 'en' };
      return { code: t.slice(0, 2) || langCode };
    };
    var rank = function (n) {
      var l = langOf(n);
      return (l.code === 'ar' ? 0 : l.code === 'en' ? 2 : 4) + (l.auto ? 1 : 0);
    };
    return {
      parts: best.map(function (f) {
        var st = stem(f.name);
        var own = subs.filter(function (n) { return n.toLowerCase().indexOf(st + '.') === 0; });
        if (!own.length && best.length === 1) own = subs.slice();
        own.sort(function (x, y) { return rank(x) - rank(y); });
        var sub = own[0] || '', l = sub ? langOf(sub) : null;
        return { video: base + enc(f.name), sub: sub ? base + enc(sub) : '', subLang: l ? l.code : '', subAuto: !!(l && l.auto) };
      })
    };
  }
  function playFilm(it) {
    toast('جارٍ تجهيز الفيلم...');
    fetchJSON(IA + 'metadata/' + encodeURIComponent(it.id)).then(function (meta) {
      var parts = pickFiles(meta).parts;
      if (!parts.length) { toast('عذراً، لا يتوفر ملف تشغيل لهذا الفيلم'); return; }
      var p0 = parts[0];
      if (p0.sub) toast('الترجمة: ' + (LANG_AR[p0.subLang] || p0.subLang) + (p0.subAuto ? ' (تلقائية)' : '') + (parts.length > 1 ? ' • الفيلم ' + parts.length + ' أجزاء' : ''));
      else toast('لا تتوفر ترجمة لهذا الفيلم' + (parts.length > 1 ? ' • الفيلم ' + parts.length + ' أجزاء' : ''));
      play(parts.map(function (p, i) {
        return { name: it.title + (parts.length > 1 ? ' — الجزء ' + (i + 1) : ''), url: p.video, logo: it.logo, group: it.sub,
                 vod: true, sub: p.sub, subLang: p.subLang, id: it.id };
      }), 0);
    }).catch(function () { toast('تعذّر تحميل الفيلم، تحقق من الاتصال وحاول مجدداً'); });
  }

  function toChannelItem(c) {
    return {
      kind: 'channel', ch: c, title: c.name, logo: c.logo,
      sub: (isYT(c.url) ? '▶ يوتيوب • ' : '') + (c.featured ? (c.group || 'مختارة') : groupAr(c.group)),
      badge: failed[c.url] && Date.now() - failed[c.url] < 432e5 ? 'غير متاحة مؤقتاً' : ''
    };
  }

  function offline(retry) {
    grid.innerHTML = '';
    showStatus('تعذّر الاتصال بالإنترنت أو بمصادر القنوات.<br>سيُعاد المحاولة تلقائياً خلال 10 ثوانٍ...');
    var token = viewKey();
    setTimeout(function () { if (viewKey() === token) retry(); }, 10000);
  }

  function open(idx) {
    var it = state.items[idx]; if (!it) return;
    state.lastFocus[viewKey()] = idx;
    if (it.kind === 'country') return showCountry(it.code, it.title);
    if (it.kind === 'film') return playFilm(it);
    var list = state.items.map(function (x) { return x.ch; });
    play(list, idx);
  }

  function back() {
    if (!$('player').classList.contains('hidden')) { closeWebPlayer(); return true; }
    if (document.activeElement === searchEl && searchEl.value) { searchEl.value = ''; if (state.tab === 'library') showLibrary(); else applySearch(); return true; }
    if (state.tab === 'countries' && state.view === 'channels') { searchEl.value = ''; showCountries(true); return true; }
    return false;   // لا يوجد رجوع داخلي ← يغلق التطبيق (يقرره الطرف الأصلي)
  }

  // ===================== التشغيل =====================
  var YT_RE = /^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i;
  function isYT(url) { return YT_RE.test(url || ''); }
  function play(list, idx) {
    // قنوات يوتيوب (مثل ماسبيرو زمان) تُفتح في تطبيق YouTube
    var target = list[idx];
    if (target && isYT(target.url)) {
      if (isNative && Android.openYoutube) { toast('جارٍ فتح القناة في يوتيوب...'); Android.openYoutube(target.url); }
      else window.open(target.url, '_blank');
      return;
    }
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

  var hls = null, wp = { list: [], idx: 0 }, osdT, retryN = 0;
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
      msg.textContent = 'هذه القناة لا تعمل حالياً — استخدم ▲ ▼ للتنقل بين القنوات';
      msg.classList.remove('hidden');
    };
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
      hls.on(Hls.Events.MANIFEST_PARSED, function () { retryN = 0; window.onChannelOk(c.url); v.play().catch(function () {}); });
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
  function zap(d) { wp.idx = (wp.idx + d + wp.list.length) % wp.list.length; retryN = 0; startWeb(); }
  function showOsd() {
    var o = $('osd'); o.classList.remove('fade');
    clearTimeout(osdT); osdT = setTimeout(function () { o.classList.add('fade'); }, 4000);
  }
  function closeWebPlayer() {
    if (hls) { hls.destroy(); hls = null; }
    var v = $('video'); v.pause(); v.removeAttribute('src'); v.load();
    $('player').classList.add('hidden');
    focusGrid(true);
  }
  $('player').addEventListener('click', showOsd);

  // ===================== التنقل بالريموت (Spatial Navigation) =====================
  function focusables() {
    return Array.prototype.filter.call(document.querySelectorAll('.focusable'), function (el) {
      return el.offsetParent !== null;
    });
  }
  function focusGrid(keep) {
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
      e.preventDefault(); searchEl.blur(); focusGrid(false);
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

  var searchT;
  searchEl.addEventListener('input', function () {
    clearTimeout(searchT);
    if (state.tab === 'library') { searchT = setTimeout(function () { showLibrary(); }, 700); return; }
    searchT = setTimeout(function () { applySearch(); }, 250);
  });
  document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () { if (state.tab !== t.dataset.tab || state.country) setTab(t.dataset.tab); });
  });
  backBtn.addEventListener('click', back);

  // واجهة يستدعيها التطبيق الأصلي
  window.App = {
    back: back,
    refresh: function () { setTab(state.tab); },
    toast: toast
  };

  // تحديث القوائم تلقائياً إن بقي التطبيق مفتوحاً لفترة طويلة
  setInterval(function () {
    if ($('player').classList.contains('hidden') && state.view === 'channels') {
      if (state.tab === 'all') showAll(); else if (state.tab === 'movies') showMovies(true); else if (state.country) showCountry(state.country, titleEl.textContent);
    }
  }, REFRESH_MS + 60000);

  // تسجيل Service Worker لنسخة الويب (يعمل دون اتصال)
  if (!isNative && 'serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }

  setTab(loadJSON('tab', 'countries'));
})();
