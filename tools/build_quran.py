#!/usr/bin/env python3
"""يبني data/quran.json: تلاوات مختارة (مقاطع صوتية، لا مصاحف كاملة) لكبار القراء من مكتبة Internet Archive،
مرتبة حسب ترتيب السور في المصحف. التشغيل: python3 tools/build_quran.py"""
import json, re, subprocess, sys, urllib.parse

READERS = [  # بالترتيب المطلوب
    ('مصطفى إسماعيل', [('الحفلات والتسجيلات الخارجية', 'Tasjilat-Mojawada_Kharijia_Mustapha_Ismail_uP_bY_mUSLEm'),
                        ('تلاوات خاشعة ونادرة', 'Mustafa_Ismaiil_uP_bY_mUSLEm')]),
    ('محمد صديق المنشاوي', [('الحفلات والتسجيلات الخارجية', 'Tasjilat-Mojawada_Kharijia_Mohamed-siddiq-al-minshawi_uP_bY_mUSLEm'),
                            ('تلاوات خاشعة ونادرة', 'Mohammad_Seddik_Al-Minchaoui_uP_bY_mUSLEm')]),
    ('أبو العينين شعيشع', [('الحفلات والتسجيلات الخارجية', 'Tasjilat-Mojawada_Kharijia_Abou_Il_Ainin_Chichaa_uP_bY_mUSLEm'),
                           ('تلاوات خاشعة ونادرة', 'Abou_Il_Ainin_Chiichaa_uP_bY_mUSLEm')]),
    ('عبد الباسط عبد الصمد', [('الحفلات والتسجيلات الخارجية', 'Tasjilat-Mojawada_Kharijia_Abdel-Baset_Abd-samed_uP_bY_mUSLEm'),
                              ('تسجيلات خارجية نادرة', 'Abdel_Baset_Abd-Samad_TilawaT-Nadira_uP_bY_mUSLEm'),
                              ('تلاوات خاشعة ونادرة', 'Abdel_Baset_Abd-Samad_uP_bY_mUSLEm')]),
    ('محمود علي البنا', [('الحفلات والتسجيلات الخارجية', 'Tasjilat-Mojawada_Kharijia_Mahmud_Ali_Al_Banna_uP_bY_mUSLEm'),
                         ('تلاوات خاشعة ونادرة', 'Mahmmud_Ali_Al_Banna_uP_bY_mUSLEm')]),
    ('عبد العزيز علي فرج', [('الحفلات والتسجيلات الخارجية', 'Tasjilat-Mojawada_Kharijia_Abdelaziz-Ali-Faradj_uP_bY_mUSLEm'),
                            ('تسجيلات نادرة', 'way2sona_20160405_2155')]),
    ('عبد العظيم زاهر', [('الحفلات والتسجيلات الخارجية', 'Tasjilat-Mojawada_Kharijia_Abdeladhim-Zaher_uP_bY_mUSLEm')]),
    ('منصور الشامي الدمنهوري', [('تلاوات مجودة', 'yolyo2014_yahoo_13557578578007805'),
                                ('تلاوات خاصة', '29_20211121')]),
    ('كامل يوسف البهتيمي', [('الحفلات والتسجيلات الخارجية', 'Tasjilat-Mojawada_Kharijia_Kamel_Yusuf_Albahtemy_uP_bY_mUSLEm'),
                            ('مكتبة التلاوات', '20250615_20250615_1737')]),
    ('عبد الفتاح الشعشاعي', [('الحفلات والتسجيلات الخارجية', 'Tasjilat-Mojawada_Kharijia_Abdul-Fatah-Alsheshai_uP_bY_mUSLEm'),
                             ('تلاوات خاشعة ونادرة', 'Abdul-Fatah-Alsheshai_uP_bY_mUSLEm')]),
    ('محمود عبد الحكم', [('الحفلات والتسجيلات الخارجية', 'Tasjilat-Mojawada_Kharijia_Mahmoud-Abd-Al-Hakam_uP_bY_mUSLEm'),
                         ('تلاوات نادرة (مكتبة الكندري)', 'HAKAM_KANDARY'),
                         # تلاوات متفرقة له داخل مجموعات كبار القراء (لا نأخذ تلاوات الشيخ عبد الحكم فهمي)
                         ('تلاوات متفرقة', 'Quran_Recitation_uP_bY_mUSLEm', r'محمود عبد ?الحكم'),
                         ('تلاوات متفرقة', 'Famous_Reciters-Egypt_uP_bY_mUSLEm', r'^\d+-عبد ?الحكم (?!فهم)')]),
    ('محمد رفعت', [('الحفلات والتسجيلات الخارجية', 'Tasjilat-Mojawada_Kharijia_Mohammed_Refat_uP_bY_mUSLEm'),
                   ('تلاوات خاشعة ونادرة', 'Mohammed_Refat_uP_bY_mUSLEm')]),
    ('محمد محمود الطبلاوي', [('تلاوات خاشعة ونادرة', 'Mohammad_Mahmoud_Tablaoui_uP_bY_mUSLEm'),
                             ('حفلات وتلاوات إذاعية نادرة', '20230814_20230814_1540'),
                             ('سهرات وأمسيات', 'way2sona_20160502_2302'),
                             ('نوادر التلاوات', 'RecitationRareSheikhTablaoui')]),
]

# قنوات البث المباشر للقرآن الكريم والسنة (بث رسمي مجاني من هيئة الإذاعة والتلفزيون السعودية)، مع روابط احتياطية
LIVE = [
    {'name': 'القرآن الكريم - مكة المكرمة', 'url': 'https://win.holol.com/live/quran/playlist.m3u8'},
    {'name': 'القرآن الكريم - مكة المكرمة (رابط احتياطي)', 'url': 'https://cdn-globecast.akamaized.net/live/eds/saudi_quran/hls_roku/index.m3u8'},
    {'name': 'السنة النبوية - المدينة المنورة', 'url': 'https://win.holol.com/live/sunnah/playlist.m3u8'},
    {'name': 'السنة النبوية - المدينة المنورة (رابط احتياطي)', 'url': 'https://cdn-globecast.akamaized.net/live/eds/saudi_sunnah/hls_roku/index.m3u8'},
]

SURAS = ('الفاتحة البقرة آل_عمران النساء المائدة الأنعام الأعراف الأنفال التوبة يونس هود يوسف الرعد إبراهيم الحجر النحل الإسراء الكهف مريم طه '
         'الأنبياء الحج المؤمنون النور الفرقان الشعراء النمل القصص العنكبوت الروم لقمان السجدة الأحزاب سبأ فاطر يس الصافات ص الزمر غافر فصلت الشورى '
         'الزخرف الدخان الجاثية الأحقاف محمد الفتح الحجرات ق الذاريات الطور النجم القمر الرحمن الواقعة الحديد المجادلة الحشر الممتحنة الصف الجمعة '
         'المنافقون التغابن الطلاق التحريم الملك القلم الحاقة المعارج نوح الجن المزمل المدثر القيامة الإنسان المرسلات النبأ النازعات عبس التكوير '
         'الانفطار المطففين الانشقاق البروج الطارق الأعلى الغاشية الفجر البلد الشمس الليل الضحى الشرح التين العلق القدر البينة الزلزلة العاديات '
         'القارعة التكاثر العصر الهمزة الفيل قريش الماعون الكوثر الكافرون النصر المسد الإخلاص الفلق الناس').split()
ALIASES = {'الاسراء': 17, 'بني إسرائيل': 17, 'الدهر': 76, 'الانسان': 76, 'المؤمن': 40, 'فصلت': 41, 'السجده': 32, 'الانشراح': 94,
           'المعارج': 70, 'التحريم': 66, 'عم': 78, 'النبا': 78, 'الاخلاص': 112, 'الصمد': 112, 'تبارك': 67, 'الكهف': 18, 'الزلزال': 99}

def norm(t):
    t = re.sub('[أإآٱ]', 'ا', t).replace('ة', 'ه').replace('ى', 'ي')
    return re.sub('[\u064b-\u065f\u0670]', '', t)

SURA_KEYS = []
for i, s in enumerate(SURAS, 1):
    SURA_KEYS.append((norm(s.replace('_', ' ')), i))
for k, i in ALIASES.items():
    SURA_KEYS.append((norm(k), i))
SURA_KEYS.sort(key=lambda x: -len(x[0]))   # الأطول أولاً (آل عمران قبل عمران...)

def sura_of(title):
    t = ' ' + norm(title) + ' '
    best = None
    for k, i in SURA_KEYS:
        kk = k if k.startswith('ال') or len(k) > 3 else k
        m = re.search(r'(?<![\u0621-\u064a])' + re.escape(kk) + r'(?![\u0621-\u064a])', t)
        if not m and not k.startswith('ال') and len(k) > 2:
            m = re.search(r'(?<![\u0621-\u064a])ال' + re.escape(k) + r'(?![\u0621-\u064a])', t)
        if m and (best is None or m.start() < best[0]):
            best = (m.start(), i)
    return best[1] if best else 999

EN_SURAS = ('fatiha baqara imran nisa maida anam araf anfal tawba yunus hud yusuf rad ibrahim hijr nahl isra kahf maryam taha '
            'anbiya hajj muminun nur furqan shuara naml qasas ankabut rum luqman sajda ahzab saba fatir yasin saffat sad zumar ghafir '
            'fussilat shura zukhruf dukhan jathiya ahqaf muhammad fath hujurat qaf dhariyat tur najm qamar rahman waqia hadid mujadila '
            'hashr mumtahana saff jumua munafiqun taghabun talaq tahrim mulk qalam haqqa maarij nuh jinn muzzammil muddathir qiyama insan '
            'mursalat naba naziat abasa takwir infitar mutaffifin inshiqaq buruj tariq ala ghashiya fajr balad shams layl duha sharh tin '
            'alaq qadr bayyina zalzala adiyat qaria takathur asr humaza fil quraysh maun kawthar kafirun nasr masad ikhlas falaq nas').split()

def latin_sura(t):
    # «2-An-Naba» أو «Al-Aaraf1» ← «سورة النبأ» / «سورة الأعراف 1»
    if re.search(r'[\u0600-\u06ff]', t) or not re.search(r'[A-Za-z]', t): return t
    key = re.sub(r'^(al|an|ar|as|at|ad|az|ash|ath|adh)[-\s]?', '', re.sub(r'^\d+\s*[-_.]\s*', '', t.lower()))
    key = re.sub(r'[^a-z]', '', key).replace('aa', 'a').replace('ee', 'i').replace('ou', 'u')
    num = re.search(r'(\d+)\s*$', t)
    for i, n in enumerate(EN_SURAS, 1):
        if key.rstrip('0123456789').startswith(n[:5]) or n.startswith(key.rstrip('0123456789')[:5] or '#'):
            return 'سورة ' + SURAS[i - 1].replace('_', ' ') + ((' ' + num.group(1)) if num and not t.strip().startswith(num.group(1)) else '')
    return t

def fix_mojibake(t):
    # عناوين عربية محفوظة بترميز Windows-1256 وقُرئت كـ Latin-1 (مثل «ÇáäÓÇÁ»)
    if t and len(re.findall(r'[\u00c0-\u00ff]', t)) >= 2 and not re.search(r'[\u0600-\u06ff]', t):
        try:
            u = t.encode('latin-1').decode('cp1256')
            if re.search(r'[\u0600-\u06ff]', u): return u
        except (UnicodeEncodeError, UnicodeDecodeError): pass
    return t

def clean(title, name):
    t = fix_mojibake(title) or re.sub(r'\.mp3$', '', name.split('/')[-1], flags=re.I)
    t = re.sub(r'_?up_?by_?muslem', '', t, flags=re.I)
    t = re.sub(r'\.(mp3|mp4|m4a)\b', '', t, flags=re.I)
    t = re.sub(r'[\U0001F300-\U0001FAFF\u2600-\u27BF\uFE0F]', '', t)        # رموز تعبيرية
    t = re.sub(r'#\S+', '', t)                                                 # وسوم
    t = re.sub(r'^\s*\d+\s+s\s+\d*\s*', '', t)                              # «001 s 3 ...»
    t = re.sub(r'(?<![\w\u0600-\u06ff])s(?![\w\u0600-\u06ff])', ' ', t)      # حرف s زائد
    t = re.sub(r'[!؟?]{2,}|\.{2,}|-{2,}', ' ', t)
    t = re.sub(r'\s*(جودة|بجودة)\s+\S+.*$', '', t)                              # «جودة عالية ...»
    t = re.sub(r'^\s*\d{1,4}\s*[-_.]\s*', '', t)
    t = t.replace('_', ' ')
    t = re.sub(r'\s+', ' ', t).strip(' -!') or name
    return latin_sura(t)

def secs(v):
    if not v: return 0
    v = str(v)
    if ':' in v:
        s = 0
        for p in v.split(':'): s = s * 60 + float(p or 0)
        return int(s)
    try: return int(float(v))
    except ValueError: return 0

def meta(ident):
    out = subprocess.run(['curl', '-s', '-m', '120', 'https://archive.org/metadata/' + urllib.parse.quote(ident)],
                         capture_output=True, text=True).stdout
    return json.loads(out)

result = []
for reader, cols in READERS:
    collections = []
    for col in cols:
        label, ident = col[0], col[1]
        filt = re.compile(col[2]) if len(col) > 2 else None
        d = meta(ident)
        files = d.get('files', [])
        mp3 = [f for f in files if f['name'].lower().endswith('.mp3') and f.get('source') == 'original']
        if not mp3: mp3 = [f for f in files if f['name'].lower().endswith('.mp3') and not re.search(r'_(64|32|128)kb', f['name'])]
        tracks = []
        # إن كان كل الملفات تحمل نفس العنوان (عنوان المجموعة)، نسمي التلاوة من اسم الملف
        from collections import Counter
        common = Counter(f.get('title', '') for f in mp3).most_common(1)
        same = common[0][0] if common and common[0][1] > 3 else None
        if filt: mp3 = [f for f in mp3 if filt.search(clean(f.get('title'), f['name']) or '') or filt.search(f.get('title', ''))]
        for f in mp3:
            if same is not None and f.get('title', '') == same: f = dict(f, title='')
            dur = secs(f.get('length'))
            if dur and dur < 60: continue          # مقاطع قصيرة جداً (تنبيهات/فواصل)
            t = clean(f.get('title'), f['name'])
            # حذف اسم القارئ المكرر في العنوان (مثل «... - مصطفى إسماعيل»)
            for nm in {reader, reader.replace('إ', 'ا'), reader.replace('عبد ', 'عبد')}:
                t = re.sub(r'\s*[-–|]?\s*(للشيخ|الشيخ|للقارئ|القارئ)?\s*' + re.escape(nm) + r'\s*', ' ', t)
            lastw = norm(reader.split()[-1])
            pat = ''.join('[يى]' if ch == 'ي' else '[هة]' if ch == 'ه' else re.escape(ch) for ch in lastw)
            t = re.sub(r'\s*[-–]?\s*(للشيخ|الشيخ|للقارئ|القارئ|بصوت)?\s*(محمد\s+)?(محمود\s+)?' + pat + r'\b\s*[-–]?\s*', ' ', t) if len(lastw) > 4 else t
            # وحذف اسم العائلة في بداية العنوان (مثل «عبد الحكم الرحمن» ← «الرحمن»)
            last = reader.split(' ', 1)[1] if ' ' in reader else reader
            t = re.sub(r'^\s*' + re.escape(last).replace('\\ ', ' ?') + r'\s*[-–]?\s*', '', t)
            t = re.sub(r'\s+', ' ', t).strip(' -–|_')
            if len(t) < 3: t = ('تلاوة نادرة ' + t).strip()
            if re.fullmatch(r'(?i)track\s*\d*', t): t = 'تلاوة نادرة ' + re.sub(r'\D', '', t).lstrip('0')
            if re.search(r'تم رفع|رفع هذه', t): continue
            parts = f['name'].split('/')
            folder = parts[-2].strip() if len(parts) > 2 else ''
            tracks.append({'t': t, 'u': 'https://archive.org/download/%s/%s' % (ident, urllib.parse.quote(f['name'])), 'd': dur,
                           's': sura_of(t), 'f': folder})
        # مجموعة مقسّمة لمجلدات (مثل «التلاوات الإذاعية»): كل مجلد قائمة مستقلة باسمه
        groups = {}
        for x in tracks: groups.setdefault(x.pop('f'), []).append(x)
        # لا مصاحف ولا ختمات كاملة: مقاطع وتلاوات فقط
        groups = {k: v for k, v in groups.items() if not re.search(r'ختم|مصحف', k)}
        # المجلدات الصغيرة جداً (شرائط قديمة) تُجمع في قائمة واحدة
        small = [k for k, v in groups.items() if k and len(v) < 5]
        if len(small) > 1:
            merged = []
            for k in small: merged += groups.pop(k)
            groups['تسجيلات متنوعة'] = merged
        for folder, items in sorted(groups.items(), key=lambda g: -len(g[1])):
            items.sort(key=lambda x: (x['s'], x['t']))
            for x in items: x.pop('s')
            name = folder if (folder and len(groups) > 1) else label
            collections.append({'name': name, 'id': ident, 'tracks': items})
            print('%-24s %-28s %4d' % (reader, name, len(items)), file=sys.stderr)
    merged = []
    for c in collections:
        same_name = next((m for m in merged if m['name'] == c['name']), None)
        if same_name: same_name['tracks'] += c['tracks']
        else: merged.append(c)
    result.append({'name': reader, 'collections': merged})

json.dump({'source': 'Internet Archive (archive.org)', 'live': LIVE, 'readers': result}, open(sys.argv[1] if len(sys.argv) > 1 else 'data/quran.json', 'w', encoding='utf8'),
          ensure_ascii=False, separators=(',', ':'))
