/* engine.js — the schedule engine shared by the website, the app and the SMS responder.
   MinyanEngine(cfg) returns functions that turn the config into minyanim for any date. Needs cal.js. */
var MinyanEngine = (function () {
  'use strict';
  var TEFILLA_DEFAULTS = [
    { id: 'shacharis', name: 'שחרית', milestone: 'הודו', offset: 10, period: 'am' },
    { id: 'mincha', name: 'מנחה', milestone: 'שמונה עשרה', offset: 8, period: 'pm' },
    { id: 'maariv', name: 'מעריב', milestone: 'שמונה עשרה', offset: 5, period: 'pm' }];
  var FALLBACK = {}, TYPE_NAME = {}, TYPE_NAME_EN = {};
  Cal.DAY_TYPES.forEach(function (t) { FALLBACK[t[0]] = t[2]; TYPE_NAME[t[0]] = t[1]; TYPE_NAME_EN[t[0]] = t[3]; });
  var ZMAN_ALIAS = { 'הדלקה־ערש״ק': 'fricandles', 'הדלקה_ערש"ק': 'fricandles', 'fricandles': 'fricandles', 'שקיעה': 'sunset', 'sunset': 'sunset', 'נץ': 'sunrise', 'sunrise': 'sunrise', 'הדלקה': 'candles', 'candles': 'candles',
    'צאת': 'tzeis', 'tzeis': 'tzeis', 'פלג': 'plag', 'plag': 'plag', 'חצות': 'chatzos', 'chatzos': 'chatzos', 'עלות': 'alos', 'alos': 'alos',
    'ר״ת': 'tzeis72', 'ר"ת': 'tzeis72', 'rt': 'tzeis72', 'tzeis60': 'tzeis60', 'צאת60': 'tzeis60', 'minchag': 'minchag', 'מנחה־גדולה': 'minchag', 'minchak': 'minchak', 'מנחה־קטנה': 'minchak', 'שמע': 'shema', 'shema': 'shema', 'tefilla': 'tefilla', 'תפילה': 'tefilla' };
  var WEEKLY_TYPES = { weekday: 1, sunday: 1, rosh_chodesh: 1, fast: 1, chanukah: 1, purim: 1, chol_hamoed: 1 };
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function isoDate(rd) { var g = Cal.gregFromRD(rd); return g.y + '-' + pad2(g.m) + '-' + pad2(g.d); }
  function gregStr(rd) { var g = Cal.gregFromRD(rd); return g.d + '.' + g.m + '.' + g.y; }
  function sameEntry(a, b) { return !!(a && b && a.rd === b.rd && a.tefilla.id === b.tefilla.id && a.start === b.start && a.room === b.room); }

  function parseSpec(tok, tefilla) {
    var m = /^(\d{1,2})[:.](\d{2})$/.exec(tok);
    if (m) {
      var h = +m[1], mi = +m[2], exact = m[1].length === 2 && m[1].charAt(0) === '0'; /* "01:00" is a 24-hour time, as the time picker writes it */
      if (h > 24 || mi > 59) return null;
      if (tefilla.period === 'pm' && !exact && h >= 1 && h < 12) h += 12; /* 6:45 means 6:45 PM for Mincha/Maariv */
      /* a Maariv at 00:30 is still last night: before the night cut-off (4:00 unless the tefilla says otherwise) it sorts at the end of the day's list and happens after midnight */
      if (tefilla.period === 'pm' && h < (tefilla.nightUntil == null || tefilla.nightUntil === '' ? 4 : +tefilla.nightUntil)) h += 24;
      return { kind: 'fixed', min: h * 60 + mi };
    }
    /* "sunset-20~5" rounds down to 5 minutes, "sunset-20^5" rounds up */
    m = /^([^+\-~^]+?)\s*(?:([+-])\s*(\d+))?\s*(?:([~^])(\d+))?$/.exec(tok);
    if (!m) return null;
    var z = ZMAN_ALIAS[m[1].trim()];
    if (!z) return null;
    return { kind: 'zman', zman: z, offset: m[2] ? (+m[3]) * (m[2] === '-' ? -1 : 1) : 0, round: m[5] ? +m[5] : 0, roundUp: m[4] === '^' };
  }
  /* "6:20 ברך משה // הערה" -> {spec, room, note}. A trailing "until <zman>" / "after <zman>" (עד / אחרי) is a condition:
     the minyan is listed only while it starts before (or from) that zman on that day, so a late Shacharis drops away in summer by itself. */
  function parseLine(line, tefilla) {
    var s = line.trim();
    if (!s || s.charAt(0) === '#') return null;
    var note = '', i = s.indexOf('//');
    if (i >= 0) { note = s.slice(i + 2).trim(); s = s.slice(0, i).trim(); }
    /* "… big": a big minyan (a big shul, a crowd): a screen gives it a bigger box. The word is the last on the line, before any note. */
    /* "… gold": a minyan of its own kind (מנין במתינות): its tile keeps its place and size among the others, in gold, and its note
       stands in larger letters. "… +15": this one minyan's second time (הודו) is 15 minutes after its start, whatever the tefilla's
       usual is (a slow minyan). Any of them, in any order, at the end of the line. */
    var big = false, gold = false, msOff = null, bg;
    while ((bg = /^(.*\S)\s+(big|גרויס|gold|גאלד|\+\d{1,3})$/i.exec(s))) { if (bg[2].charAt(0) === '+') msOff = +bg[2].slice(1); else if (/^(big|גרויס)$/i.test(bg[2])) big = true; else gold = true; s = bg[1]; }
    var cond = null, cm = /^(.*?)\s+(until|after|עד|אחרי)\s+(\S+)$/i.exec(s);
    if (cm) { var cs = parseSpec(cm[3], tefilla); if (cs && (cs.kind === 'zman' || cs.kind === 'fixed')) { cond = { op: /^(until|עד)$/i.test(cm[2]) ? 'until' : 'after', spec: cs }; s = cm[1].trim(); } }
    /* "… rooms A, B @clock": the rooms go by the clock, not by the count, so a time has the same room every day though the run starts by a zman */
    var byClock = false, bm = /^(every\s.*\srooms\s.*?)\s+@clock$/i.exec(s);
    if (bm) { byClock = true; s = bm[1]; }
    var m = /^every\s+(\d+)\s+from\s+(\S+)\s+(?:to\s+(\S+)|count\s+(\d+))(?:\s+rooms\s+(.*))?$/i.exec(s);
    if (m) {
      var start = parseSpec(m[2], tefilla), end = m[3] ? parseSpec(m[3], tefilla) : null;
      var rooms = (m[5] || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
      var ok = !!start && +m[1] > 0 && (m[3] ? !!end : +m[4] > 0);
      return { raw: line, tok: s, series: true, spec: ok ? { kind: 'series', every: +m[1], start: start, end: end, count: m[4] ? +m[4] : 0 } : null, room: '', rooms: rooms, byClock: byClock, note: note, cond: cond, big: big, gold: gold, msOff: msOff };
    }
    var parts = s.split(/\s*\|\s*|\s+/), tok = parts.shift();
    return { raw: line, tok: tok, spec: parseSpec(tok, tefilla), room: parts.join(' '), note: note, cond: cond, big: big, gold: gold, msOff: msOff };
  }

  function create(cfg) {
    cfg = cfg || {};
    var zCache = {};
    function loc() {
      var L = cfg.location || {};
      return { lat: +L.lat || 0, lng: +L.lng || 0, tz: L.tz || 'America/New_York', elev: +L.elev || 0,
        candles: cfg.candles == null || cfg.candles === '' ? 18 : +cfg.candles,
        tzeisMinutes: cfg.tzeisMinutes ? +cfg.tzeisMinutes : 0, tzeisDeg: cfg.tzeisDeg ? +cfg.tzeisDeg : 8.5, minchaGedola: cfg.minchaGedola || 'later' };
    }
    function zmanimFor(rd) { if (!zCache[rd]) zCache[rd] = Cal.zmanim(rd, loc()); return zCache[rd]; }
    function weeklyBase(rd, zman) {
      var start = rd - Cal.mod(rd, 7), best = Infinity, i, v;
      for (i = 0; i < 5; i++) { v = zmanimFor(start + i)[zman]; if (!isNaN(v) && v < best) best = v; }
      return best;
    }
    function resolveMin(spec, rd, type, exact) {
      if (spec.kind === 'fixed') return spec.min;
      /* fricandles: this week's Friday candle lighting, so a Shabbos Mincha written as fricandles+35 matches the weekly sheet */
      var base = spec.zman === 'fricandles' ? zmanimFor(rd - Cal.mod(Cal.mod(rd, 7) - 5, 7)).candles : (cfg.weeklyEarliest && WEEKLY_TYPES[type]) ? weeklyBase(rd, spec.zman) : zmanimFor(rd)[spec.zman];
      if (isNaN(base) || !isFinite(base)) return NaN;
      var v = Math.round(base) + spec.offset; /* start from the zman as the zmanim list shows it (to the minute), then add the offset */
      if (exact) exact.v = spec.round ? NaN : base + spec.offset; /* the unrounded time, for a ותיקין countdown that runs to the second */
      return spec.round ? (spec.roundUp ? Math.ceil(v / spec.round) : Math.floor(v / spec.round)) * spec.round : v;
    }
    /* the zman a line's "until"/"after" condition resolves to on day rd (NaN when the line has none) */
    function condLimit(p, rd, type) { return p && p.cond ? resolveMin(p.cond.spec, rd, type) : NaN; }
    function applyCond(p, list, rd, type) {
      if (!p || !p.cond || !list.length) return list;
      var lim = condLimit(p, rd, type);
      if (isNaN(lim)) return list;
      return list.filter(function (e) { return p.cond.op === 'until' ? e.start < lim : e.start >= lim; });
    }
    /* A parsed line -> the minyanim it produces on day rd: [{start, room, note}] (a repeating line gives many). */
    function expand(p, rd, type) { return applyCond(p, expandAll(p, rd, type), rd, type); }
    function expandAll(p, rd, type) {
      if (!p || !p.spec) return [];
      var ex = {}; if (p.spec.kind !== 'series') { var st = resolveMin(p.spec, rd, type, ex); return isNaN(st) ? [] : [{ start: st, exact: ex.v, room: p.room, note: p.note, big: !!p.big, gold: !!p.gold, msOff: p.msOff }]; }
      var out = [], start = resolveMin(p.spec.start, rd, type, ex);
      if (isNaN(start)) return out;
      var end = p.spec.end ? resolveMin(p.spec.end, rd, type) : NaN;
      if (p.spec.end && isNaN(end)) return out;
      /* "until 00:15" after a 22:15 start runs past midnight; but a run whose end has passed before it starts (summer: "from rt+14 to 20:00"
         when rt+14 is already 9:50 PM) simply does not take place that day, instead of running on for a day */
      if (p.spec.end && end < start) { if (end + 1440 - start <= 6 * 60) end += 1440; else return out; }
      var n = 0, m = start, limit = p.spec.count || 500, rnd = p.spec.start.round || 0, rUp = !!p.spec.start.roundUp, t;
      while (n < limit && n < 500 && (!p.spec.end || m <= end)) {
        t = rnd ? (rUp ? Math.ceil(m / rnd) : Math.floor(m / rnd)) * rnd : m;
        if (!out.length || out[out.length - 1].start !== t) out.push({ start: t, exact: n === 0 && !rnd ? ex.v : undefined, room: p.rooms.length ? p.rooms[(p.byClock ? Math.floor(t / p.spec.every) : out.length) % p.rooms.length] : '', note: p.note, big: !!p.big, gold: !!p.gold, msOff: p.msOff });
        m += p.spec.every; n++;
      }
      return out;
    }
    function tefillos() { return (cfg.tefillos && cfg.tefillos.length) ? cfg.tefillos : TEFILLA_DEFAULTS; }
    /* sponsor notices that are on today: non-empty body, and inside their from/to dates when set */
    /* The donations on the board on a day. With `min` (minutes since midnight by the shul's clock) a donation for part of a day is
       held to its hours: from fromTime on its first day until toTime on its last. Without it, the whole day counts. */
    function clockMin(v) { var m = /^(\d{1,2}):(\d{2})$/.exec(v || ''); return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null; }
    function activeNotices(rd, min) {
      var iso = isoDate(rd);
      return (cfg.notices || []).filter(function (n) {
        if (n.off) return false; /* switched off in the back end: kept, not shown */
        if (!((n.body || '') + (n.name || '') + (n.lead || '')).trim()) return false; /* a name on its own is a sponsor too */
        var sp = noticeSpan(n, rd); /* a donation that comes back every year: this year's days for its Hebrew dates */
        if (sp.from && iso < sp.from) return false;
        if (sp.to && iso > sp.to) return false;
        if (min != null) {
          var a = clockMin(n.fromTime), b = clockMin(n.toTime);
          if (a != null && sp.from && iso === sp.from && min < a) return false;
          if (b != null && sp.to && iso === sp.to && min >= b) return false;
        }
        return true;
      });
    }
    /* the temporary banner, or null before its start or after its end (from / until = "YYYY-MM-DDTHH:MM" in the shul's time zone) */
    function wallMs(v) { var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v || ''); return m ? Cal.epochFromWall(Cal.rdFromGreg(+m[1], +m[2], +m[3]), +m[4] * 60 + +m[5], loc().tz) : null; }
    function activeBanner(nowMs) {
      var b = cfg.banner;
      if (!b || !(b.text || '').trim()) return null;
      var from = wallMs(b.from), until = wallMs(b.until);
      if (from != null && nowMs < from) return null;
      if (until != null && nowMs >= until) return null;
      return b;
    }
    /* Does an override apply to this day? date (one civil day) > hebrew date (every year) > calendar day name (every year). */
    function overrideMatches(o, rd, info) {
      if (o.date) return o.date === isoDate(rd);
      if (o.hm != null && o.hd) {
        var h = info.heb, leap = Cal.hebLeap(h.y), m = o.hm === 'adar' ? (leap ? 13 : 12) : o.hm === 'adar1' ? (leap ? 12 : -1) : +o.hm;
        return h.m === m && h.d === +o.hd;
      }
      if (o.calLabel) return info.labels.some(function (l) { return l === o.calLabel || l.indexOf(o.calLabel) === 0; });
      return false;
    }
    function pickOverride(rd, info) {
      var list = (cfg.overrides || []).filter(function (o) { return overrideMatches(o, rd, info); });
      list.sort(function (a, b) { return (a.date ? 0 : a.hm != null ? 1 : 2) - (b.date ? 0 : b.hm != null ? 1 : 2); });
      return list[0] || null;
    }
    /* a day type with no list of its own follows a more general one; Rosh Chodesh, Chanukah, a fast, Purim or Chol Hamoed that lands on a Sunday follows the Sunday list, not the weekday one */
    function fallbackFor(k, info) { var f = FALLBACK[k]; return f === 'weekday' && info.dow === 0 && k !== 'sunday' ? 'sunday' : f; }
    /* An extra schedule: a named list that takes over for the days it covers. The one with the highest priority wins; a special date
       still beats them all, and a tefilla the schedule says nothing about falls back to the day type's own list. */
    function pickRoll(rd, info, type) {
      var list = cfg.rolls || [], iso = isoDate(rd), best = null, i, r;
      for (i = 0; i < list.length; i++) {
        r = list[i];
        if (!r || r.active === false) continue;
        if (r.type && r.type !== 'any' && r.type !== type) continue;
        if (r.from && iso < r.from) continue;
        if (r.to && iso > r.to) continue;
        if (r.dows && r.dows.length && r.dows.indexOf(info.dow) < 0) continue;
        if (!r.lines || !Object.keys(r.lines).some(function (k) { return (r.lines[k] || '').trim(); })) continue;
        if (!best || (+r.priority || 0) >= (+best.priority || 0)) best = r;
      }
      return best;
    }
    /* The kind of day one tefilla goes by. Yom Tov on a Friday: Shabbos comes in that evening, so its afternoon and evening
       tefillos are Erev Shabbos's, not the Yom Tov's own (whose Maariv is a night-after-Yom-Tov Maariv, long after candle lighting). */
    function kindFor(type, info, t) { return type === 'yomtov' && info.dow === 5 && t.period === 'pm' ? 'friday' : type; }
    /* What a tefilla is called, and what its second time is, can differ by the kind of day (Schedule → a kind of day → a tefilla →
       "On …"): on Shabbos שחרית may have another second time or none, Friday's מעריב may be called קבלת שבת.
       The second time: a kind of day that sets nothing follows the one it follows for its lists (Yom Tov → Shabbos; Rosh Chodesh on a
       Sunday → Sunday), and in the end the tefilla as it is every day. The name belongs to its own kind of day only: קבלת שבת is
       Friday's, and must not turn up on Erev Yom Tov because that day borrows Friday's times. */
    function tefillaOn(t, kind, info) {
      var set = cfg.dayTefilla || {}, k = kind, name = null, second = null, o = set[kind] && set[kind][t.id], d = null;
      if (o && o.name != null && String(o.name).trim()) name = String(o.name).trim();
      while (k && second == null) {
        o = set[k] && set[k][t.id];
        if (o && (o.second === 'none' || o.second === 'own')) second = o;
        k = fallbackFor(k, info);
      }
      if (name == null && second == null) return t;
      d = {}; Object.keys(t).forEach(function (key) { d[key] = t[key]; });
      if (name != null) d.name = name;
      if (second) {
        var label = second.second === 'own' ? String(second.milestone == null ? '' : second.milestone).trim() : '';
        d.milestone = label; d.offset = label ? Math.max(0, +second.offset || 0) : 0; /* "its own" with no name given is no second time, not a nameless one */
      }
      return d;
    }
    function dayTexts(rd, info) {
      var type = Cal.dayType(info), iso = isoDate(rd);
      var ovr = pickOverride(rd, info), roll = pickRoll(rd, info, type);
      var out = { type: type, override: ovr, roll: roll, texts: {} };
      tefillos().forEach(function (t) {
        var text = null, src = null, k = kindFor(type, info, t), s;
        if (ovr && ovr.lines && ovr.lines[t.id] && ovr.lines[t.id].trim()) { text = ovr.lines[t.id]; src = 'override'; }
        if (text == null && roll && roll.lines && (roll.lines[t.id] || '').trim()) { text = roll.lines[t.id]; src = 'roll'; }
        while (text == null && k) {
          s = cfg.schedules && cfg.schedules[k];
          if (s && s[t.id] && s[t.id].trim()) { text = s[t.id]; src = k; } else k = fallbackFor(k, info);
        }
        out.texts[t.id] = { text: text || '', source: src };
      });
      return out;
    }
    function roomRank() {
      var m = {}; (cfg.rooms || '').split(',').forEach(function (x, i) { x = x.trim(); if (x && m[x] == null) m[x] = i; });
      return function (room) { return m[room] == null ? 1e6 : m[room]; };
    }
    /* A Shacharis that would just miss סוף זמן תפילה (its שמונה עשרה, הודו + the minutes to שמונה עשרה, a minute or two after the zman)
       starts that much earlier on its own, so it makes it: 1 minute short -> 1 minute earlier, 2 -> 2. Further off it stays as written.
       Weekdays only, as the "last minyan before סוף זמן תפילה" mark: on Shabbos and Yom Tov the davening runs at another pace.
       Settings: tefillaNudge = the most minutes it may move (default 2, 0 = never). */
    /* A one-day change (typed or texted) that keeps a minyan at the time and room the regular schedule has it keeps that minyan's note
       ("מנין ותיקין" …): the change usually only moves another row, and the note should not drop off with it. */
    function keepNotes(list, t, info, rd, type) {
      var k = kindFor(type, info, t), s, text = '', base = [];
      while (k) { s = cfg.schedules && cfg.schedules[k]; if (s && s[t.id] && s[t.id].trim()) { text = s[t.id]; break; } k = fallbackFor(k, info); }
      if (!text) return;
      text.split('\n').forEach(function (line) { var p = parseLine(line, t); expand(p, rd, type).forEach(function (x) { if (x.note) base.push(x); }); });
      list.forEach(function (e) { if (e.note) return; var m = base.filter(function (x) { return x.start === e.start && x.room === e.room; })[0]; if (m) e.note = m.note; });
    }
    function nudgeMax() { var m = cfg.tefillaNudge; return m == null || m === '' || isNaN(+m) ? 2 : Math.max(0, Math.min(5, +m)); }
    function nudge(list, t, info, rd, tz) {
      var max = nudgeMax(), am = cfg.amidahMinutes == null || cfg.amidahMinutes === '' || isNaN(+cfg.amidahMinutes) ? 15 : Math.max(0, +cfg.amidahMinutes);
      if (!max || !list.length || !t.milestone || t.period !== 'am' || t.kind === 'event' || info.shabbos || info.yomtov) return;
      var lim = zmanimFor(rd).tefilla;
      if (lim == null || isNaN(lim)) return;
      list.forEach(function (e) {
        var miss = e.milestone + am - lim, by = Math.ceil(miss - 1e-9);
        if (miss <= 0 || by > max) return;
        e.movedFrom = e.start; e.movedBy = by; e.start -= by; e.milestone -= by; e.ms = Cal.epochFromWall(rd, e.start, tz); if (e.exactMs) e.exactMs -= by * 60000;
      });
    }
    function scheduleFor(rd) {
      var info = Cal.dayInfo(rd, !!cfg.israel), dt = dayTexts(rd, info), tz = loc().tz, byT = {}, tefOf = {}, all = [], rank = roomRank();
      tefillos().forEach(function (t0) {
        var list = [], t = tefillaOn(t0, kindFor(dt.type, info, t0), info); /* the tefilla as it is on this kind of day */
        var offset = (t.offset == null || t.offset === '') ? 0 : +t.offset;
        dt.texts[t.id].text.split('\n').forEach(function (line, li) {
          var p = parseLine(line, t), items = expand(p, rd, dt.type);
          /* a repeating line ("every 10 from … to …") marks its minyanim, so a screen can write the run as one line instead of a tile each */
          var run = p && p.spec && p.spec.kind === 'series' && items.length ? { id: t.id + ':' + li, every: p.spec.every, rooms: p.rooms || [], from: items[0].start, to: items[items.length - 1].start, count: items.length } : null;
          items.forEach(function (x) {
            list.push({ tefilla: t, room: x.room, note: x.note, big: !!x.big, gold: !!x.gold, msOff: x.msOff, start: x.start, ms: Cal.epochFromWall(rd, x.start, tz), exactMs: x.exact != null && isFinite(x.exact) ? Cal.epochFromWall(rd, x.start, tz) + (x.exact - x.start) * 60000 : 0, milestone: x.start + (x.msOff != null ? x.msOff : offset), rd: rd, series: run,
              zman: p.spec.kind === 'zman' ? p.spec.zman : '', zoff: p.spec.kind === 'zman' ? p.spec.offset : 0 }); /* the zman a single minyan goes by ("minchag", "sunset" …), for a screen that names it */
          });
        });
        if (dt.texts[t.id].source === 'override' || dt.texts[t.id].source === 'roll') keepNotes(list, t, info, rd, dt.type);
        nudge(list, t, info, rd, tz);
        list.sort(function (a, b) { return a.start - b.start || rank(a.room) - rank(b.room); });
        byT[t.id] = list; tefOf[t.id] = t; all = all.concat(list);
      });
      all.sort(function (a, b) { return a.start - b.start || rank(a.room) - rank(b.room); });
      return { rd: rd, info: info, type: dt.type, override: dt.override, roll: dt.roll, byTefilla: byT, tefillos: tefOf, all: all }; /* tefillos: each tefilla as this day has it (name, second time) */
    }
    /* All minyanim after nowMs within the next `days` days, in order. */
    function after(nowMs, nowRd, days, tefillaId) {
      var out = [], i, j, s, list;
      for (i = -1; i < (days || 10); i++) { /* from yesterday: a Maariv after midnight is still ahead */
        s = scheduleFor(nowRd + i);
        list = tefillaId ? (s.byTefilla[tefillaId] || []) : s.all;
        for (j = 0; j < list.length; j++) if (list[j].ms > nowMs && (tefillaId || list[j].tefilla.kind !== 'event')) out.push({ entry: list[j], sched: s, daysAhead: i });
      }
      return out;
    }
    function upcoming(nowMs, nowRd) {
      var i, j, s;
      for (i = -1; i < 10; i++) { /* from yesterday: a Maariv after midnight is still ahead */
        s = scheduleFor(nowRd + i);
        for (j = 0; j < s.all.length; j++) if (s.all[j].ms > nowMs && s.all[j].tefilla.kind !== 'event') return { entry: s.all[j], sched: s, daysAhead: i };
      }
      return null;
    }
    function fmtTime(min) {
      if (isNaN(min) || !isFinite(min)) return '—';
      var m = Math.round(min), h = Math.floor(m / 60) % 24, mm = m % 60;
      if (cfg.clock24) return pad2(h) + ':' + pad2(mm);
      return (h % 12 || 12) + ':' + pad2(mm);
    }
    function fmtCountdown(ms) {
      var s = Math.max(0, Math.floor(ms / 1000)), d = Math.floor(s / 86400);
      s -= d * 86400;
      var core = pad2(Math.floor(s / 3600)) + ':' + pad2(Math.floor((s % 3600) / 60)) + ':' + pad2(s % 60);
      return d ? d + (d === 1 ? ' יום ' : ' ימים ') + core : core;
    }
    /* the civil date as people here write it: cfg.dateFormat 'mdy' (10/25/2026), 'dmy' (25.10.2026) or 'iso'; US time zones default to mdy */
    function fmtDate(rd) {
      var g = Cal.gregFromRD(rd), f = cfg.dateFormat || (/^America\//.test(loc().tz) ? 'mdy' : 'dmy');
      return f === 'mdy' ? g.m + '/' + g.d + '/' + g.y : f === 'iso' ? isoDate(rd) : g.d + '.' + g.m + '.' + g.y;
    }
    function dayLine(info, rd) {
      var parsha = Cal.parshaOfWeek(rd, !!cfg.israel);
      return Cal.DAY_NAMES[info.dow] + (parsha ? ' פרשת ' + parsha : '');
    }
    function typeLabel(s) {
      if (s.override) return 'לוח מיוחד' + (s.override.label ? ': ' + s.override.label : '');
      return 'לוח ' + (TYPE_NAME[s.type] || s.type);
    }
    return { cfg: cfg, loc: loc, zmanimFor: zmanimFor, resolveMin: resolveMin, expand: expand, condLimit: condLimit, tefillos: tefillos, activeNotices: activeNotices, activeBanner: activeBanner, dayTexts: dayTexts, scheduleFor: scheduleFor, fmtDate: fmtDate,
      after: after, upcoming: upcoming, fmtTime: fmtTime, fmtCountdown: fmtCountdown, dayLine: dayLine, typeLabel: typeLabel, parseLine: parseLine };
  }
  /* One-day changes that were texted in (src/edit.js) are kept by the text service, not in the published settings. This lays them
     over the settings: days = { '2026-11-22': { mincha: { line, base, at } } }, where line is that tefilla's list for that day as a
     special date writes it (null: no list of its own), and base is the line the settings themselves had for it when the text came.
     A change holds only while the settings still have that same line: once the back end has given the day another list for that
     tefilla, the back end's stands. The settings object itself is never altered. */
  /* The days a donation is on, as { from, to } civil dates. One marked `yearly` (with a first and a last day) comes back every year
     on the same Hebrew dates: this gives the round that holds day rd, else the next one to come, else the last one gone by. A day
     that a year does not have (30 Kislev) becomes that month's last day; Adar of a plain year is Adar II of a leap year. */
  function noticeSpan(n, rd) {
    var plain = { from: n.from || '', to: n.to || '' };
    if (!n.yearly || !n.from || !n.to) return plain;
    function rdOfIso(v) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v); return m ? Cal.rdFromGreg(+m[1], +m[2], +m[3]) : null; }
    var a = rdOfIso(n.from), b = rdOfIso(n.to);
    if (a == null || b == null || b < a) return plain;
    var hf = Cal.hebFromRD(a), ht = Cal.hebFromRD(b);
    function inYear(h, y) { /* cal.js counts the year from Tishrei: month 7 opens year y, month 6 closes it */
      var m = h.m;
      if (m === 12 || m === 13) m = Cal.hebLeap(y) ? (h.m === 12 && Cal.hebLeap(h.y) ? 12 : 13) : 12;
      return Cal.rdFromHeb(y, m, Math.min(h.d, Cal.hebMonthLength(y, m)));
    }
    var dy = ht.y - hf.y, now = Cal.hebFromRD(rd).y, best = null, last = null, y, f, t;
    for (y =Math.max(hf.y, now - 1 - dy); y <= now + 1; y++) {
      f = inYear(hf, y); t = inYear(ht, y + dy);
      if (t < f) continue;
      if (rd >= f && rd <= t) { best = [f, t]; break; }
      if (f > rd && !best) best = [f, t];
      if (t < rd) last = [f, t];
    }
    best = best || last;
    return best ? { from: isoDate(best[0]), to: isoDate(best[1]) } : plain;
  }
  function withDayLines(cfg, days) {
    var isos = Object.keys(days || {}), touched = false;
    if (!isos.length) return cfg;
    var list = (cfg.overrides || []).map(function (o) { var c = {}, k; for (k in o) c[k] = o[k]; c.lines = {}; for (k in (o.lines || {})) c.lines[k] = o.lines[k]; return c; }), emptied = [];
    isos.forEach(function (iso) {
      Object.keys(days[iso] || {}).forEach(function (tef) {
        var e = days[iso][tef]; if (!e) return;
        var ovr = list.filter(function (o) { return o.date === iso; })[0], own = ovr && Object.prototype.hasOwnProperty.call(ovr.lines, tef) ? ovr.lines[tef] : null;
        if (own !== (e.base == null ? null : e.base)) return;
        if (e.line == null) { if (own != null) { delete ovr.lines[tef]; if (!Object.keys(ovr.lines).length) emptied.push(ovr); touched = true; } return; }
        if (!ovr) { ovr = { date: iso, label: 'שינוי', lines: {} }; list.push(ovr); }
        ovr.lines[tef] = e.line; touched = true;
      });
    });
    if (!touched) return cfg;
    var out = {}, k; for (k in cfg) out[k] = cfg[k];
    out.overrides = list.filter(function (o) { return emptied.indexOf(o) < 0 || Object.keys(o.lines).length; });
    return out;
  }
  create.withDayLines = withDayLines;
  create.parseLine = parseLine; create.parseSpec = parseSpec; create.sameEntry = sameEntry; create.gregStr = gregStr; create.isoDate = isoDate; create.noticeSpan = noticeSpan;
  create.TEFILLA_DEFAULTS = TEFILLA_DEFAULTS; create.FALLBACK = FALLBACK; create.TYPE_NAME = TYPE_NAME; create.TYPE_NAME_EN = TYPE_NAME_EN;
  return create;
})();
if (typeof module !== 'undefined') module.exports = MinyanEngine;
