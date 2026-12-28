#!/usr/bin/env python3
"""يبني data/lessons.json: دروس وخطب ومحاضرات صوتية لمشايخ مختارين من مكتبة Internet Archive.
التشغيل: python3 tools/build_lessons.py   (لإضافة شيخ: أضفه في قائمة SHEIKHS)"""
import json, re, subprocess, sys, urllib.parse

SHEIKHS = [  # بالترتيب المطلوب: (الاسم، [(اسم القائمة، معرّف المجموعة، [مرشّح اختياري بالاسم])])
    ('علي بن عبد الخالق القرني', [('خطب ومحاضرات', 'ali_alqarni1'),
                                  ('روائع الدروس والمحاضرات', 'Rawe3_Al-Dourouss_Ali_9arni_uP_bY_mUSLEm')]),
    ('عبد الحميد كشك', [('خطب ودروس', 'Keshik_uP_bY_mUSLEm')]),
    ('محمد صالح المنجد', [('دروس ومحاضرات', 'Mohammed_saleh_munajjid_mp3', None, 'M-Saleh_Al-Mounajid_901_Lectures_Mp3_up-by-muslem')]),
]
STORIES = [
    ('عبد الحميد كشك', [('قصص الأنبياء', 'StoriesOfTheProphets-mp3')]),
    ('محمد صالح المنجد', [('سلسلة قصص القرآن', 'Qasas_Al_Quran')]),
]
# مشايخ قسم «دروس وخطب مرئية» (بحث يوتيوب): مشايخ الدروس الصوتية + مشايخ للمرئيات فقط
VIDEO_ONLY = ['أبو إسحاق الحويني']
# الأقسام الفرعية لقسم «الدروس والخطب» (لإضافة قسم جديد: أضف سطراً هنا)
CATEGORIES = [
    ('خطب ومحاضرات', 'lessons', SHEIKHS),
    ('قصص الأنبياء والقرآن', 'stories', STORIES),
]

def meta(ident):
    out = subprocess.run(['curl', '-s', '-m', '180', 'https://archive.org/metadata/' + urllib.parse.quote(ident)],
                         capture_output=True, text=True).stdout
    return json.loads(out)

def fix_mojibake(t):
    if t and len(re.findall(r'[\u00c0-\u00ff]', t)) >= 2 and not re.search(r'[\u0600-\u06ff]', t):
        try:
            u = t.encode('latin-1').decode('cp1256')
            if re.search(r'[\u0600-\u06ff]', u): return u
        except (UnicodeEncodeError, UnicodeDecodeError): pass
    return t

def clean(title, name, sheikh):
    t = fix_mojibake(title) or re.sub(r'\.mp3$', '', name.split('/')[-1], flags=re.I)
    t = re.sub(r'_?up_?by_?muslem', '', t, flags=re.I)
    t = re.sub(r'\.(mp3|m4a)\b', '', t, flags=re.I)
    t = re.sub(r'^\s*\d{1,4}\s*[-_.]\s*', '', t)
    # حذف اسم الشيخ المكرر في العنوان
    for nm in {sheikh, 'الشيخ ' + sheikh, sheikh.split()[-1]}:
        t = re.sub(r'\s*[-–|]?\s*(للشيخ|الشيخ)?\s*' + re.escape(nm) + r'\s*[-–|]?\s*', ' ', t)
    t = t.replace('_', ' ')
    return re.sub(r'\s+', ' ', t).strip(' -–|') or name

def secs(v):
    if not v: return 0
    v = str(v)
    if ':' in v:
        s = 0
        for p in v.split(':'): s = s * 60 + float(p or 0)
        return int(s)
    try: return int(float(v))
    except ValueError: return 0

def natural(t):  # ترتيب طبيعي: «[2]» قبل «[10]»
    return [int(p) if p.isdigit() else p for p in re.split(r'(\d+)', t)]

def build(sheikhs):
  result = []
  for sheikh, cols in sheikhs:
      collections = []
      for col in cols:
          label, ident = col[0], col[1]
          filt = re.compile(col[2]) if len(col) > 2 and col[2] else None
          files = meta(ident).get('files', [])
          # عناوين احتياطية من مجموعة موازية بنفس الترقيم (مثل 063)
          alt = {}
          if len(col) > 3:
              for f in meta(col[3]).get('files', []):
                  m = re.match(r'(\d{3})-', f.get('title', ''))
                  if m and f['name'].lower().endswith('.mp3'): alt[m.group(1)] = f['title']
          mp3 = [f for f in files if f['name'].lower().endswith('.mp3') and f.get('source') == 'original']
          if filt: mp3 = [f for f in mp3 if filt.search(f['name'] + ' ' + f.get('title', ''))]
          tracks = []
          for f in mp3:
              d = secs(f.get('length'))
              if d and d < 60: continue
              title = f.get('title', '')
              num = re.match(r'(\d{3})', f['name'].split('/')[-1])
              if len(re.sub(r'[\d\s\[\]().-]', '', title)) < 3 and num and num.group(1) in alt: title = alt[num.group(1)]
              t = clean(title, f['name'], sheikh)
              if re.search(r'تم ر[َ]?ف[ْ]?ع|رفع هذه', t): continue
              n = re.match(r'\s*(\d+)', f.get('title') or f['name'].split('/')[-1])
              tracks.append({'t': t, 'u': 'https://archive.org/download/%s/%s' % (ident, urllib.parse.quote(f['name'])), 'd': d,
                             '_n': int(n.group(1)) if n else 10**6})
          # ترتيب السلسلة الأصلي إن كانت الملفات مرقمة، وإلا ترتيب طبيعي بالعنوان
          numbered = tracks and all(x['_n'] < 10**6 for x in tracks)
          tracks.sort(key=lambda x: (x['_n'] if numbered else 0, natural(x['t'])))
          for x in tracks: del x['_n']
          collections.append({'name': label, 'id': ident, 'tracks': tracks})
          print('%-26s %-26s %4d' % (sheikh, label, len(tracks)), file=sys.stderr)
      result.append({'name': sheikh, 'collections': collections})
  return result

cats = [{'name': n, 'icon': ic, 'readers': build(sh)} for n, ic, sh in CATEGORIES]
# readers = القسم الأول (للإصدارات القديمة من التطبيق)
video = [n for n, _ in SHEIKHS] + VIDEO_ONLY
json.dump({'source': 'Internet Archive (archive.org)', 'readers': cats[0]['readers'], 'categories': cats, 'video': video},
          open(sys.argv[1] if len(sys.argv) > 1 else 'data/lessons.json', 'w', encoding='utf8'), ensure_ascii=False, separators=(',', ':'))
