// SchoolHub's day planner (docs/planner.md, section 3): one day from 5 AM to midnight beside the
// list, with meals (where to eat comes from a weekly form), deep work, socializing and other blocks,
// each holding the work to get done in it. Loaded by dashboard.html after dashboard.js, whose small
// window.SchoolHub namespace gives it the list, the drawer, the toast and the requests. A file of its
// own, not inline, so the page runs under a Content-Security-Policy of script-src 'self'.
//
// It saves to api/plan, relative like every request to SchoolHub's own server so it works under
// /school/ too, one key per object: settings, week:<weekday> and day:<date>. Every value is cleaned
// here by the server's rules (plan.py) before it is sent, so a save never meets a 400 in normal use.
(() => {
  'use strict';
  const SH = window.SchoolHub;
  if (!SH) return;
  SH.plannerLoaded = true;
  const $ = s => document.querySelector(s);
  const esc = SH.esc, same = SH.same;

  // The whole day fits the planner (docs/planner.md, "the whole day always in view"): an hour is the
  // timeline's room divided by the hours shown, never under MIN_HOUR_PX (only then does it scroll).
  const MIN_HOUR_PX = 22;
  const DENSE_HOUR_PX = 30;      // under this the hour labels thin out and the half-hour lines go
  const MIN_BLOCK_PX = 20;       // a block is never drawn shorter, whatever its length…
  const SQUEEZE_PX = 16;         // …except down to this, to end where the next one starts ("place")
  const NARROW_COL_PX = 70;      // a column narrower than this shows only the kind's icon
  const ROOMY_PX = 275;          // a block wider than this has its icon in a bubble and a chip (dashboard.html's "@container pblock" line of 260 px, and the block's 15 px of padding)
  const FREE_MIN = 90;           // a free stretch between two blocks at least this long gets a card that says so
  const NOW_HIDE_PX = 9;         // an hour's label this near the now line's pill gives way to it,
  const NOW_CLEAR_PX = 16;       // and one nearer than this steps aside
  const EDGE_HOUR_PX = 3;        // the day's first and last hour labels are drawn this far in from their lines
  const ITEM_PX = 21;            // an item's line on a block
  const FLAG_LANE_PX = 92;       // the lane on the right kept for flags of things due at a time
  const TIME_PAD = 15;           // the timeline's margins above and below (.ptime) and the grid's border
  const SNAP = 15;              // minutes a drag on the timeline snaps to
  const MIN_LEN = 15;            // the shortest block a drag makes or leaves
  const LEAST = 5;               // the shortest block there is: one step of the clock (plan.py MIN_MINUTES)
  const CLICK_PX = 4;            // a pointer that moves less than this clicked
  const LONG_PRESS_MS = 450;     // a touch held this long without moving starts a drag
  const TOUCH_SLOP = 8;          // a touch that moves this far before then is a scroll
  // A phone (a screen worked by touch alone): a finger needs room the whole day in view cannot give
  // (about 27 px an hour on a phone's height), so there an hour is never under TOUCH_HOUR_PX and the
  // day scrolls. A block that tall has both its resize handles (24 px to the touch, drawn), one
  // this tall only its bottom one, so a long press still has room to move it; and a tap on empty
  // time this near a block is a tap on the block. A block narrower than GRIP_COL_PX has none: its
  // bottom handle sits in its bottom right corner, clear of its middle (where a long press moves
  // it) and of its to-dos' boxes (at the left) only on a block at least this wide.
  const TOUCH_HOUR_PX = 48;
  const TWO_GRIPS_PX = 70, ONE_GRIP_PX = 44, GRIP_COL_PX = 130;
  const NEAR_PX = 14;
  const LIMIT = {blocks: 40, items: 50, title: 120, place: 120, text: 200, course: 120, ref: 200};
  const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const WD_NAME = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MEALS = ['breakfast', 'lunch', 'dinner'];
  const MEAL_NAME = {breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner'};
  const KINDS = ['deep', 'social', 'other'];
  const KIND_NAME = {deep: 'Deep work', social: 'Socialize', other: 'Block'};
  const DEFAULT_SETTINGS = {day_start: 5, day_end: 24};
  const DEFAULT_MEALS = {breakfast: ['11:00', '12:00'], lunch: ['16:00', '17:00'], dinner: ['18:00', '19:00']};
  // What a row of the list carries when dragged onto the timeline: the assignment's or task's id.
  const ITEM_TYPE = 'application/x-schoolhub-item';

  // ---- times and dates ----
  const pad = n => String(n).padStart(2, '0');
  const toMin = t => { const m = /^(\d{2}):(\d{2})/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : NaN; };
  const toTime = m => pad(Math.floor(m / 60)) + ':' + pad(m % 60);
  const mer = m => Math.floor(m / 60) % 24 < 12 ? 'AM' : 'PM';
  // "4:00 PM"; midnight at either end of the day is 12:00 AM.
  const clock = (m, withMer = true) => `${Math.floor(m / 60) % 12 || 12}:${pad(m % 60)}` + (withMer ? ' ' + mer(m) : '');
  // "4:00–5:00 PM", or "11:00 AM–12:00 PM" across noon; sep ' to ' for screen readers.
  const range = (s, e, sep = '–') => mer(s) === mer(e) && e - s < 720 ? `${clock(s, false)}${sep}${clock(e)}` : `${clock(s)}${sep}${clock(e)}`;
  // The compact forms: "4", "4:30 PM"; "4–5 PM", "11 PM–12 AM".
  const shortClock = (m, withMer = true) => `${Math.floor(m / 60) % 12 || 12}${m % 60 ? ':' + pad(m % 60) : ''}` + (withMer ? ' ' + mer(m) : '');
  const shortRange = (s, e) => mer(s) === mer(e) && e - s < 720 ? `${shortClock(s, false)}–${shortClock(e)}` : `${shortClock(s)}–${shortClock(e)}`;
  // A length: "15 min", "1 hr", "1 hr 30 min".
  const duration = n => [Math.floor(n / 60) ? Math.floor(n / 60) + ' hr' : '', n % 60 ? n % 60 + ' min' : ''].filter(Boolean).join(' ') || '0 min';
  const hourLabel = h =>`${h % 12 || 12} ${h % 24 < 12 ? 'AM' : 'PM'}`;
  // The hour as the rail draws it: the numeral, and AM or PM small beside it.
  const hourMark = h => { const [n, m] = hourLabel(h).split(' '); return `<b>${n}</b><small>${m}</small>`; };
  const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const fromIso = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = fromIso(s); d.setDate(d.getDate() + n); return isoDate(d); };
  const todayIso = () => isoDate(new Date());
  const minutesNow = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const wdOf = s => WD[fromIso(s).getDay()];
  const wdName = s => WD_NAME[fromIso(s).getDay()];
  const longDate = s => fromIso(s).toLocaleDateString([], {weekday: 'long', month: 'long', day: 'numeric'});
  const shortDate = s => fromIso(s).toLocaleDateString([], {weekday: 'short', month: 'short', day: 'numeric'});
  const isToday = s => s === todayIso();
  // A day's own changes are named for it: "today", or "this day" for any other.
  const thisDay = s => isToday(s) ? 'today' : 'this day';
  const onDay = s => isToday(s) ? 'today' : 'on ' + shortDate(s);
  // A time input's value in minutes, rounded to the server's 5-minute steps, or null. A time input
  // cannot say 24:00, so an end of 00:00 is midnight at the end of the day.
  function readTime(input, isEnd){
    const m = toMin(input.value);
    if (isNaN(m)) return null;
    const r = Math.min(1440, Math.round(m / 5) * 5);
    return isEnd && r === 0 ? 1440 : r;
  }
  const timeValue = m => m >= 1440 ? '00:00' : toTime(m);
  function spanError(s, e){
    if (s == null || e == null) return 'Give a start and an end time.';
    if (e <= s) return 'The end must be after the start.';
    if (e - s < LEAST) return `A block lasts at least ${LEAST} minutes.`;
    return '';
  }

  // ---- cleaning, by the server's rules (plan.py) ----
  const ID_RE = /^[a-z0-9]{6,32}$/;
  const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
  function newId(){
    const b = new Uint8Array(10);
    crypto.getRandomValues(b);
    return Array.from(b, x => ID_CHARS[x % 36]).join('');
  }
  // An id the server takes and has not seen in this value: the one given, else a new one.
  function fresh(id, seen){
    let v = typeof id === 'string' && ID_RE.test(id) && !seen.has(id) ? id : newId();
    while (seen.has(v)) v = newId();
    seen.add(v);
    return v;
  }
  const cut = (s, n) => String(s ?? '').trim().slice(0, n);
  const clone = v => v == null ? null : JSON.parse(JSON.stringify(v));
  const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
  // off, done and skip as the server makes them true or false (plan.py _flag): true, a number other
  // than 0 or a string other than "" is true; anything else, a list or an object included, is false.
  const flag = v => v === true || (typeof v === 'number' && v !== 0) || (typeof v === 'string' && v !== '');
  // A value's blocks: only objects, at most the server's 40.
  const blocksOf = v => (Array.isArray(v?.blocks) ? v.blocks : []).filter(isObject).slice(0, LIMIT.blocks);
  // A start and end the server keeps: HH:MM in 5-minute steps within the day, the end at least 5
  // minutes after the start. The page's own checks come first; this only keeps a slip from a 400.
  function cleanSpan(start, end){
    let s = toMin(start), e = toMin(end);
    s = isNaN(s) ? 540 : Math.max(0, Math.min(1440 - LEAST, Math.round(s / 5) * 5));
    e = isNaN(e) ? s + 60 : Math.min(1440, Math.round(e / 5) * 5);
    if (e < s + LEAST) e = Math.min(1440, s + LEAST);
    return [toTime(s), toTime(e)];
  }
  function cleanItems(items, seen){
    const out = [];
    for (const it of Array.isArray(items) ? items : []) {
      if (out.length >= LIMIT.items) break;
      if (!it || typeof it !== 'object') continue;
      const kind = it.kind === 'work' ? 'work' : 'own', text = cut(it.text, LIMIT.text);
      if (kind === 'own' && !text) continue;
      const item = {id: fresh(it.id, seen), kind, text, done: flag(it.done)};
      if (kind === 'work') {
        // The server refuses a ref or course that is too long rather than cutting it.
        const ref = String(it.ref || '');
        if (!ref || ref.length > LIMIT.ref) continue;
        Object.assign(item, {ref, course: String(it.course || '').slice(0, LIMIT.course)});
      }
      out.push(item);
    }
    return out;
  }
  function cleanBlock(b, seen, dated){
    const type = KINDS.includes(b?.type) ? b.type : 'other';
    const [start, end] = cleanSpan(b.start, b.end);
    const out = {id: fresh(b.id, seen), type, title: cut(b.title, LIMIT.title) || KIND_NAME[type], start, end};
    if (dated) out.items = cleanItems(b.items, seen);
    return out;
  }
  function cleanSettings(v){
    const s = Number.isInteger(v?.day_start) && v.day_start >= 0 && v.day_start <= 23 ? v.day_start : DEFAULT_SETTINGS.day_start;
    const e = Number.isInteger(v?.day_end) && v.day_end >= 1 && v.day_end <= 24 ? v.day_end : DEFAULT_SETTINGS.day_end;
    return e - s >= 4 ? {day_start: s, day_end: e} : {...DEFAULT_SETTINGS};
  }
  // A weekday's template: all three meals, and its repeating blocks without items (items belong to
  // a date, never to the week).
  function cleanWeek(v){
    const meals = {};
    for (const m of MEALS) {
      const src = isObject(v?.meals?.[m]) ? v.meals[m] : {}, [ds, de] = DEFAULT_MEALS[m];
      const [start, end] = cleanSpan(src.start ?? ds, src.end ?? de);
      meals[m] = {start, end, place: cut(src.place, LIMIT.place), off: flag(src.off)};
    }
    const seen = new Set();
    return {meals, blocks: blocksOf(v).map(b => cleanBlock(b, seen, false))};
  }
  // A date's value with only what differs from its weekday kept, or null when nothing is left, which
  // deletes the key. A change to a block no longer in the week or among the blocks that repeat by a
  // rule (series: their list) is dropped (the server ignores it).
  function cleanDay(v, week, series){
    const repeating = [...week.blocks, ...(Array.isArray(series) ? series : [])];
    const ids = new Set(repeating.map(b => b.id));
    // A repeat's key is a week block's id, never one of the value's own; kept apart all the same.
    const seen = new Set(ids), out = {}, meals = {}, repeats = {};
    const times = (src, base, o) => {
      if (src.start == null && src.end == null) return;
      const [s, e] = cleanSpan(src.start ?? base.start, src.end ?? base.end);
      if (s !== base.start || e !== base.end) Object.assign(o, {start: s, end: e});
    };
    for (const m of MEALS) {
      const src = v?.meals?.[m];
      if (!isObject(src)) continue;
      const base = week.meals[m], o = {};
      times(src, base, o);
      if (src.place != null && cut(src.place, LIMIT.place) !== base.place) o.place = cut(src.place, LIMIT.place);
      if (src.off != null && flag(src.off) !== base.off) o.off = flag(src.off);
      const items = cleanItems(src.items, seen);
      if (items.length) o.items = items;
      if (Object.keys(o).length) meals[m] = o;
    }
    if (Object.keys(meals).length) out.meals = meals;
    const blocks = blocksOf(v).map(b => cleanBlock(b, seen, true));
    if (blocks.length) out.blocks = blocks;
    for (const [id, src] of Object.entries(isObject(v?.repeats) ? v.repeats : {})) {
      if (!ids.has(id) || !isObject(src)) continue;
      const o = {};
      times(src, repeating.find(b => b.id === id), o);
      if (flag(src.skip)) o.skip = true;
      const items = cleanItems(src.items, seen);
      if (items.length) o.items = items;
      if (Object.keys(o).length) repeats[id] = o;
    }
    if (Object.keys(repeats).length) out.repeats = repeats;
    return Object.keys(out).length ? out : null;
  }

  // ---- repeating by a rule (docs/planner.md, "Repeating by a rule") ----
  // A block of the series key repeats by a rule, as a calendar's events do: every N days, weeks (on
  // chosen weekdays), months (each of chosen dates, or "on the" first Monday, last weekday and so
  // on) or years (in chosen months), for good or until a date. A block may have had several rules
  // in turn: each is in force from its own start to its end, so a repeat changed today leaves the
  // days before it as they were. The server only checks a rule's shape (plan.py); which dates it
  // falls on is worked out here.
  const FREQS = ['day', 'week', 'month', 'year'];
  const NTH_WHICH = [1, 2, 3, 4, 5, -1];
  const NTH_DAYS = [...WD, 'day', 'weekday', 'weekend'];
  const SERIES = {blocks: 100, rules: 12, every: 999, count: 999};
  const DATES = Array.from({length: 31}, (_, i) => i + 1), MONTHS = Array.from({length: 12}, (_, i) => i + 1);
  const MONTH_NAME = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  // The start of the rule a week's block is given when it moves to the series (its repeat changed,
  // or it was ended): "since always", which a rule for every week on one weekday can say with any
  // early day.
  const LONG_AGO = '2000-01-01';
  const WALK_STEPS = 400000;     // the most dates one search asks a rule about
  const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && +s.slice(0, 4) >= 1000 && isoDate(fromIso(s)) === s;
  const dayNo = s => { const [y, m, d] = s.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); };
  const whole = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  // A list as the server takes it (each entry one of allowed, none twice), in allowed's order.
  const eachOnce = (v, allowed) => Array.isArray(v) ? allowed.filter(x => v.includes(x)) : [];
  // One rule in the server's own order of fields, or null for one the server would refuse.
  function cleanRule(r){
    if (!isObject(r) || !isDate(r.from) || !FREQS.includes(r.freq)) return null;
    const out = {from: r.from};
    if (r.until != null) {
      if (!isDate(r.until) || r.until < r.from) return null;
      out.until = r.until;
    }
    if (whole(r.count, 1, SERIES.count)) out.count = r.count;
    out.freq = r.freq;
    out.every = whole(r.every, 1, SERIES.every) ? r.every : 1;
    // "On the" nth day wins over the dates, as on the server.
    const onThe = () => {
      if (isObject(r.nth) && NTH_WHICH.includes(r.nth.which) && NTH_DAYS.includes(r.nth.day)) { out.nth = {which: r.nth.which, day: r.nth.day}; return true; }
      const dates = eachOnce(r.dates, DATES);
      if (dates.length) out.dates = dates;
      return dates.length > 0;
    };
    if (r.freq === 'week') {
      const days = eachOnce(r.days, WD);
      if (!days.length) return null;
      out.days = days;
    } else if (r.freq === 'year') {
      const months = eachOnce(r.months, MONTHS);
      if (!months.length) return null;
      out.months = months;
    }
    return r.freq === 'day' || r.freq === 'week' || onThe() ? out : null;
  }
  // A block's rules in turn: by their start, each ending before the next starts (a rule that
  // starts the same day as the next is replaced by it), and only the latest SERIES.rules of them.
  function cleanRules(list){
    const rules = (Array.isArray(list) ? list : []).map(cleanRule).filter(Boolean).sort((a, b) => a.from < b.from ? -1 : a.from > b.from ? 1 : 0);
    const out = [];
    rules.forEach((r, i) => {
      const next = rules[i + 1];
      if (next) {
        if (next.from === r.from) return;
        const last = addDays(next.from, -1);
        // Cut short, it no longer runs its count of times.
        if (!r.until || r.until > last) { r.until = last; delete r.count; }
      }
      out.push(cleanRule(r));
    });
    return out.slice(-SERIES.rules);
  }
  // The series as the server keeps it: blocks without items (those belong to a date), each with
  // its rules; a block left with no rule is dropped.
  function cleanSeries(v){
    const seen = new Set(), blocks = [];
    for (const b of (Array.isArray(v?.blocks) ? v.blocks : []).filter(isObject)) {
      if (blocks.length >= SERIES.blocks) break;
      const rules = cleanRules(b.rules);
      if (rules.length) blocks.push({...cleanBlock(b, seen, false), rules});
    }
    return {blocks};
  }
  // The rule a week's block has always had: every week on its weekday.
  const weekRule = wd => ({from: LONG_AGO, freq: 'week', every: 1, days: [wd]});
  // The day of the month "on the" nth kind of day falls on, or 0 in a month that has none (a fifth
  // Monday).
  function nthDay(y, m, nth){
    const n = new Date(y, m, 0).getDate(), hits = [];
    for (let d = 1; d <= n; d++) {
      const w = new Date(y, m - 1, d).getDay();
      if (nth.day === 'day' || (nth.day === 'weekday' ? w >= 1 && w <= 5 : nth.day === 'weekend' ? w === 0 || w === 6 : WD[w] === nth.day)) hits.push(d);
    }
    return (nth.which === -1 ? hits[hits.length - 1] : hits[nth.which - 1]) || 0;
  }
  // Whether a rule puts its block on a date. Weeks run Sunday to Saturday, as the week strip does;
  // "every 2 weeks" (months, years) counts from the week (month, year) the rule starts in. A date
  // a month does not have (the 31st, February 29) is passed over, as calendars do.
  function ruleOn(r, date){
    if (date < r.from || (r.until && date > r.until)) return false;
    if (r.freq === 'day') return (dayNo(date) - dayNo(r.from)) % r.every === 0;
    if (r.freq === 'week') {
      const w = fromIso(date).getDay();
      return r.days.includes(WD[w]) && ((dayNo(date) - w) - (dayNo(r.from) - fromIso(r.from).getDay())) / 7 % r.every === 0;
    }
    const [y, m, d] = date.split('-').map(Number), [fy, fm] = r.from.split('-').map(Number);
    if (!(r.nth ? nthDay(y, m, r.nth) === d : r.dates.includes(d))) return false;
    return r.freq === 'month' ? ((y - fy) * 12 + (m - fm)) % r.every === 0 : r.months.includes(m) && (y - fy) % r.every === 0;
  }
  // The rule that puts a block on a date, or null when it is not on that date.
  const ruleFor = (b, date) => b.rules.find(r => ruleOn(r, date)) || null;
  // The next date worth asking a rule about after d: the day after, or, where the rule skips whole
  // weeks, months or years, the first day of the next one it is in force in.
  function stepOn(r, d){
    const next = addDays(d, 1);
    if (r.freq === 'day') return addDays(d, r.every - (dayNo(d) - dayNo(r.from)) % r.every);
    const [y, m] = next.split('-').map(Number), [fy, fm] = r.from.split('-').map(Number);
    if (r.freq === 'week') {
      const w = fromIso(next).getDay(), k = ((dayNo(next) - w) - (dayNo(r.from) - fromIso(r.from).getDay())) / 7 % r.every;
      return k ? addDays(next, (r.every - k) * 7 - w) : next;
    }
    if (r.freq === 'month') {
      const k = ((y - fy) * 12 + (m - fm)) % r.every, t = y * 12 + m - 1 + r.every - k;
      return k ? `${Math.floor(t / 12)}-${pad(t % 12 + 1)}-01` : next;
    }
    const k = (y - fy) % r.every;
    return k ? `${y + r.every - k}-01-01` : next;
  }
  // The dates a rule falls on from `from` on, in order: at most `most` of them.
  function ruleDates(r, from, most){
    const out = [];
    let d = r.from > from ? r.from : from;
    for (let steps = 0; steps < WALK_STEPS && out.length < most && d < '9999' && (!r.until || d <= r.until); steps++) {
      if (ruleOn(r, d)) out.push(d);
      d = stepOn(r, d);
    }
    return out;
  }
  // The first date on or after `from` that one of a block's rules falls on, or null for none.
  function firstOn(rules, from){
    for (const r of rules) { const [d] = ruleDates(r, from, 1); if (d) return d; }
    return null;
  }
  // The date of a rule's nth time, counting from its start ("after 10 times" ends there), or null.
  function nthTime(r, n){
    const open = {...r};
    delete open.until;
    const dates = ruleDates(open, r.from, n);
    return dates.length === n ? dates[n - 1] : null;
  }
  // Two rules that say the same, whatever day each starts.
  const sameRule = (a, b) => JSON.stringify({...cleanRule({...a, from: LONG_AGO, until: null}), until: a.until, count: a.count}) === JSON.stringify({...cleanRule({...b, from: LONG_AGO, until: null}), until: b.until, count: b.count});
  // A rule in words: "Every day", "Every Monday and Wednesday", "Every 2 weeks on Tuesday", "Every
  // month on the 1st and 15th", "Every 3 months on the last weekday", "Every year on November 17",
  // "Every year on the first Monday of November"; then ", until Dec 19, 2026" or ", 10 times".
  const ORDINAL = ['first', 'second', 'third', 'fourth', 'fifth'];
  const NTH_NAME = {day: 'day', weekday: 'weekday', weekend: 'weekend day'};
  const nth = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
  const listOf = a => a.length < 3 ? a.join(' and ') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`;
  const nthText = n => `the ${n.which === -1 ? 'last' : ORDINAL[n.which - 1]} ${NTH_NAME[n.day] || WD_NAME[WD.indexOf(n.day)]}`;
  const untilText = s => fromIso(s).toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric'});
  function ruleText(r, withEnd = true){
    const n = r.every, each = unit => n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`;
    let s;
    if (r.freq === 'day') s = each('day');
    else if (r.freq === 'week') {
      const days = WD.filter(d => r.days.includes(d)), names = listOf(days.map(d => WD_NAME[WD.indexOf(d)]));
      const all = days.length === 7, school = days.join() === 'mon,tue,wed,thu,fri';
      s = n === 1 ? (all ? 'Every day' : school ? 'Every weekday' : `Every ${names}`) : `${each('week')} on ${all ? 'every day' : school ? 'weekdays' : names}`;
    } else if (r.freq === 'month') s = `${each('month')} on ${r.nth ? nthText(r.nth) : 'the ' + listOf(r.dates.map(nth))}`;
    else {
      const months = listOf(MONTHS.filter(m => r.months.includes(m)).map(m => MONTH_NAME[m - 1]));
      s = r.nth ? `${each('year')} on ${nthText(r.nth)} of ${months}`
        : r.months.length === 1 && r.dates.length === 1 ? `${each('year')} on ${months} ${r.dates[0]}`
        : `${each('year')} in ${months} on the ${listOf(r.dates.map(nth))}`;
    }
    if (withEnd && r.until) s += r.count ? `, ${r.count} ${r.count === 1 ? 'time' : 'times'}` : `, until ${untilText(r.until)}`;
    return s;
  }
  // "repeats every Monday" inside a sentence.
  const repeatsText = r => 'repeats ' + ruleText(r).replace(/^E/, 'e');

  // ---- a step taken back when something else changed too (undo) ----
  // A step of the undo keeps, for each key it saved, the value before and the value it left. Taking
  // it back when the stored value is still the one it left is simply the value before. When it is
  // not (the same date changed on another device meanwhile), rebase() takes back only what the step
  // itself changed and leaves the rest as stored: was is what the step left, now what is stored,
  // goal what the way back wants. Objects are merged field by field, and lists of blocks or items
  // by id. Where the step and the other change touched the same thing (a block the step moved was
  // moved again, or is gone), there is no right answer and it gives CONFLICT: nothing is saved.
  const CONFLICT = Symbol('conflict');
  const hasIds = list => list.every(x => isObject(x) && typeof x.id === 'string');
  function rebase(was, now, goal){
    if (same(was, goal)) return now;     // the step changed nothing here: as stored
    if (same(was, now)) return goal;     // nothing else changed here: the way back, exactly
    if (same(now, goal)) return now;     // already there
    // Nothing there is an empty list or an empty object: a date with no blocks, a meal with no change.
    const lists = [was, now, goal].map(v => v == null ? [] : v);
    if (lists.every(Array.isArray)) return lists.every(hasIds) ? rebaseList(...lists) : CONFLICT;
    const maps = [was, now, goal].map(v => v == null ? {} : v);
    if (!maps.every(isObject)) return CONFLICT;
    const out = {};
    for (const k of new Set(maps.flatMap(Object.keys))) {
      const v = rebase(maps[0][k], maps[1][k], maps[2][k]);
      if (v === CONFLICT) return CONFLICT;
      if (v != null) out[k] = v;
    }
    // A start and an end are one time. Merged apart (the step changed one, another device the
    // other) they may leave no block at all, an end at or before its start, which cleaning would
    // then quietly turn into a few minutes at a time nobody chose: that is a conflict too.
    if (out.start != null && out.end != null && !(toMin(out.end) - toMin(out.start) >= LEAST)) return CONFLICT;
    return out;
  }
  function rebaseList(was, now, goal){
    const W = new Map(was.map(x => [x.id, x])), N = new Map(now.map(x => [x.id, x])), G = new Map(goal.map(x => [x.id, x]));
    const out = [];
    for (const n of now) {
      const w = W.get(n.id), g = G.get(n.id);
      if (w && g) {
        const v = rebase(w, n, g);
        if (v === CONFLICT) return CONFLICT;
        out.push(v);
      } else if (w) {
        if (!same(w, n)) return CONFLICT;   // the way back takes it away, but only as the step left it
      } else if (g && !same(n, g)) return CONFLICT;
      else out.push(n);                     // added elsewhere (or already back): it stays
    }
    for (let i = 0; i < goal.length; i++) {
      const g = goal[i], w = W.get(g.id);
      if (N.has(g.id)) continue;
      if (w) { if (!same(w, g)) return CONFLICT; continue; }   // gone elsewhere and not the step's: it stays gone
      // Put back where it was: after the nearest of those before it that are still there.
      let at = 0;
      for (let j = i - 1; j >= 0 && !at; j--) at = out.findIndex(x => x.id === goal[j].id) + 1;
      out.splice(at, 0, g);
    }
    return out;
  }

  // ---- the plan, loaded and saved ----
  let plan = null;               // {settings, week: {sun: …}, series: {blocks}, days: {date: value}}
  let loaded = null;             // the dates plan.days covers: {from, to}
  let loadFailed = false;        // the first load failed: the planner offers to try again
  let loadSeq = 0, needReload = false;
  let pending = 0, saveFailed = false, saveSerial = 0;
  let chain = Promise.resolve();
  const latest = {};             // key → the number of its latest save, so an older answer never wins
  let shown = todayIso();
  // The plan on show is the copy kept from the last visit ("the copy kept from the last visit",
  // below), until the server's own answer comes: it is there to be read, and nothing in it changes.
  let copied = false;

  const settings = () => plan?.settings || DEFAULT_SETTINGS;
  const weekOf = wd => plan?.week?.[wd] || cleanWeek(null);
  // The blocks that repeat by a rule.
  const seriesBlocks = () => plan?.series?.blocks || [];
  const inRange = d => !!loaded && d >= loaded.from && d <= loaded.to;
  // The shown date's own value is known, so a change to it cannot lose what is stored. Never while
  // the plan is a copy: a change made to one would save over whatever the server has since.
  const editable = () => !!plan && inRange(shown) && !copied;

  function getKey(key){
    if (key === 'settings') return plan.settings;
    if (key === 'series') return plan.series || cleanSeries(null);
    if (key.startsWith('week:')) return weekOf(key.slice(5));
    return plan.days[key.slice(4)] || null;
  }
  // A key's value as the plan keeps it: the settings and the series cleaned, a weekday never empty,
  // a date's or null.
  const kept = (key, value) => key === 'settings' ? cleanSettings(value) : key === 'series' ? cleanSeries(value) : key.startsWith('week:') ? value || cleanWeek(null) : value || null;
  function setKey(key, value){
    if (key === 'settings') plan.settings = cleanSettings(value);
    else if (key === 'series') plan.series = cleanSeries(value);
    else if (key.startsWith('week:')) plan.week[key.slice(5)] = value || cleanWeek(null);
    else if (value) plan.days[key.slice(4)] = value;
    else delete plan.days[key.slice(4)];
  }
  // Changes show at once; the saves go one at a time, in order, so a week's change lands before the
  // date's change that depends on it. A failed save says so, puts back what the server last had for
  // the keys being saved, and loads the plan again. It answers a promise of whether this save went
  // through (the undo's step for a change goes when its save did not).
  const confirmed = new Map();   // key → its value as the server last had it, while saves are on their way
  function save(key, value){
    if (!confirmed.has(key)) confirmed.set(key, clone(getKey(key)));
    // Inside record(): what the step changes, key by key (the first value before, the last one left).
    const w = recording && (recording.writes.find(x => x.key === key) || recording.writes[recording.writes.push({key, before: clone(getKey(key))}) - 1]);
    setKey(key, value);
    if (w) w.after = clone(getKey(key));
    const n = latest[key] = (latest[key] || 0) + 1;
    pending++;
    saveSerial++;
    const sent = chain
      .then(() => SH.api('api/plan', {key, value}))
      .then(r => {
        if (r?.key !== key) return true;
        if (latest[key] === n) setKey(key, r.value);
        confirmed.set(key, clone(kept(key, r.value)));
        if (w) w.after = clone(kept(key, r.value));   // as the server keeps it
        return true;
      }, () => { saveFailed = true; return false; });
    chain = sent.then(() => {
      if (--pending) return;
      if (saveFailed) {
        saveFailed = false;
        SH.toast("Couldn't save the plan");
        needReload = true;
        for (const [k, v] of confirmed) setKey(k, v);
      }
      confirmed.clear();
      if (needReload) load(shown); else { keepPlan(); render(); }
    });
    recording?.sent.push(sent);
    render();
    return sent;
  }
  function editDay(date, fn){
    const v = clone(plan.days[date]) || {};
    if (fn(v) === false) return false;
    save('day:' + date, cleanDay(v, weekOf(wdOf(date)), seriesBlocks()));
    return true;
  }
  // The blocks that repeat by a rule; none left is no key at all, as before the first one.
  function editSeries(fn){
    const v = clone(getKey('series'));
    if (fn(v) === false) return false;
    const next = cleanSeries(v);
    save('series', next.blocks.length ? next : null);
    return true;
  }
  function editWeek(wd, fn){
    const v = clone(weekOf(wd));
    if (fn(v) === false) return false;
    save('week:' + wd, cleanWeek(v));
    return true;
  }
  // The object in a date's value that keeps an entry's changes and items, made when missing (null
  // for a one-off block that is gone).
  function holder(v, ref){
    const [type, id] = ref.split(':');
    if (type === 'meal') { v.meals ||= {}; return v.meals[id] ||= {}; }
    if (type === 'repeat') { v.repeats ||= {}; return v.repeats[id] ||= {}; }
    return (v.blocks || []).find(b => b.id === id) || null;
  }

  // ---- undo ----
  // One action of yours is one step of the page's undo (dashboard.js, "undo and redo"), whatever it
  // saves: record() notes every key saved inside fn, with its value before and the value left.
  // label says what was done, as the toast names it ("moved Lunch to 3:00 PM"); date and ref are
  // where it shows (taking the step back shows that date, and gives a lost focus to that block).
  // It answers the toast's Undo for the step, or null when nothing changed.
  let recording = null;
  function record(label, date, ref, fn){
    if (recording) { fn(); return null; }   // part of a larger action: that one's step
    const rec = recording = {writes: [], sent: []};
    try { fn(); } finally { recording = null; }
    // (No step with a dashboard.js from before the undo, should a browser hold on to an old one.)
    const writes = SH.addStep ? rec.writes.filter(w => !same(w.before, w.after)) : [];
    if (!writes.length) return null;
    const step = {label, date, ref, writes};
    step.undo = o => travelPlan(step, 'undo', o);
    step.redo = o => travelPlan(step, 'redo', o);
    return SH.offerStep(SH.addStep(step, Promise.all(rec.sent).then(all => all.every(Boolean))));
  }
  // What the server has now for a step's keys, taken into the plan: asked once no save is on its
  // way, and again if one started meanwhile (the answer could be older than that save). False when
  // the server cannot be asked.
  async function storedNow(step){
    const dates = step.writes.filter(w => w.key.startsWith('day:')).map(w => w.key.slice(4)).sort();
    const from = dates[0] || shown, to = dates[dates.length - 1] || shown;
    for (let tries = 0; tries < 4; tries++) {
      while (pending) await chain;
      const serial = saveSerial;
      let body = null;
      try {
        const r = await fetch(`api/plan?from=${from}&to=${to}`, {cache: 'no-store'});
        if (r.ok) body = await r.json();
      } catch {}
      if (!plan || !isObject(body)) return false;
      if (pending || serial !== saveSerial) continue;
      // The settings, all seven weekdays and the series come with every answer, and are taken too:
      // a date's value is cleaned against its weekday and the series (cleanDay), and against ones
      // this page has had for a while that would drop what another device has since added (a
      // repeating block's to-dos for the day, a meal's time kept for the day when the weekly time
      // moved).
      plan.settings = cleanSettings(body.settings);
      for (const wd of WD) plan.week[wd] = cleanWeek(body.week?.[wd]);
      plan.series = cleanSeries(body.series);
      for (const {key} of step.writes) if (key.startsWith('day:')) setKey(key, body.days?.[key.slice(4)]);
      return true;
    }
    return false;
  }
  // A step taken back ('undo') or made again ('redo'), through save() like the change itself.
  // Each key is stored whole, so saving its old value blindly would also undo whatever another
  // device saved to the same date since. So the stored values are asked for first. A key still as
  // the step left it gets the value it had, exactly: the block deleted is back with its id, its
  // fields, its items and their ticks, in its place. A key changed since gets only the step's own
  // change taken back (rebase), cleaned by the page's rules like any edit; if that cannot be done
  // without overwriting the other change, nothing is saved and the answer is 'conflict'.
  async function travelPlan(step, dir, o){
    const had = !focusLost();
    if (!plan || !await storedNow(step)) return {ok: false, why: 'failed'};
    const rank = key => key === 'settings' ? 0 : key.startsWith('day:') ? 2 : 1;
    const next = new Map();
    // The settings, the weeks and the series first: a date's value is cleaned against the week and
    // the series it will have, and their change lands before the date's change that depends on it.
    for (const w of [...step.writes].sort((a, b) => rank(a.key) - rank(b.key))) {
      const [from, to] = dir === 'undo' ? [w.after, w.before] : [w.before, w.after];
      const key = w.key, now = getKey(key);
      let v = to;
      if (!same(now, from)) {
        v = rebase(from, now, to);
        if (v === CONFLICT) { render(); return {ok: false, why: 'conflict'}; }
        const wd = key.startsWith('day:') && wdOf(key.slice(4));
        v = key === 'settings' ? cleanSettings(v) : key === 'series' ? cleanSeries(clone(v))
          : wd ? cleanDay(clone(v), next.get('week:' + wd) || weekOf(wd), next.has('series') ? next.get('series')?.blocks : seriesBlocks()) : cleanWeek(clone(v));
      }
      next.set(key, clone(v));
    }
    if (step.date && step.date !== shown) setDate(step.date);
    if (next.has('settings')) scrolledFor = null;
    const sent = [];
    for (const [key, v] of next) {
      if (same(getKey(key), v)) continue;
      // The settings and a weekday as the defaults, and a series with no block, are stored as no
      // key at all, which is what they were before their first change.
      const none = key === 'settings' ? same(v, DEFAULT_SETTINGS) : key === 'series' ? !v?.blocks?.length : key.startsWith('week:') && same(v, cleanWeek(null));
      sent.push(save(key, none ? null : v));
    }
    if (!sent.length) render();
    if (!(await Promise.all(sent)).every(Boolean)) return {ok: false, why: 'failed'};
    // Focus is not left on <body> when the toast's button, or the block that had it, went.
    if ((o?.refocus || had) && focusLost()) refocus(refSel(step.ref));
    return {ok: true};
  }
  // How an entry is named in a step's label: a meal by its name, a block by its title in quotes.
  const named = e => e.kind === 'meal' ? e.title : `“${e.title}”`;
  // What changed in a block's list of things to get done, in a few words.
  function itemsLabel(old, next, name){
    const was = new Map(old.map(i => [i.id, i])), is = new Map(next.map(i => [i.id, i]));
    const added = next.filter(i => !was.has(i.id)), removed = old.filter(i => !is.has(i.id));
    const ticked = next.filter(i => was.has(i.id) && was.get(i.id).done !== i.done);
    const things = n => n === 1 ? '1 thing' : n + ' things';
    if (added.length && !removed.length && !ticked.length) return added.length === 1 ? `added “${added[0].text}” to ${name}` : `added ${things(added.length)} to ${name}`;
    if (removed.length && !added.length && !ticked.length) return removed.length === 1 ? `removed “${removed[0].text}” from ${name}` : `removed ${things(removed.length)} from ${name}`;
    if (ticked.length === 1 && !added.length && !removed.length) return `${ticked[0].done ? 'ticked' : 'unticked'} “${ticked[0].text}” in ${name}`;
    return `changed the list in ${name}`;
  }
  // What the editor's save changed, in a few words: e is the entry as it was, next what it becomes
  // ({title, kind, start, end, place, items}; start and end in minutes).
  function changeLabel(e, next){
    const name = named({...e, title: next.title ?? e.title}), what = [];
    if (next.title != null && next.title !== e.title) what.push(`renamed “${e.title}” to “${next.title}”`);
    if (next.kind != null && next.kind !== e.kind) what.push(`changed ${name} to ${KIND_NAME[next.kind]}`);
    if (next.start !== e.start || next.end !== e.end)
      what.push(next.end - next.start === e.end - e.start ? `moved ${name} to ${clock(next.start)}` : `changed ${name} to ${range(next.start, next.end)}`);
    if (next.place != null && next.place !== e.place) what.push(next.place ? `set ${name}’s place to “${next.place}”` : `cleared ${name}’s place`);
    if (!same(next.items, e.items)) what.push(itemsLabel(e.items, next.items, name));
    return what.length === 1 ? what[0] : `edited ${name}`;
  }

  // The shown date ±7 days, again whenever the date leaves that range, and with the marks and tasks.
  // While a save is on its way an answer could be older than it, so the load waits for the saves.
  async function load(center = shown){
    if (pending) { needReload = true; return; }
    needReload = false;
    const from = addDays(center, -7), to = addDays(center, 7), n = ++loadSeq, serial = saveSerial;
    let r = null, body = null;
    try { r = await fetch(`api/plan?from=${from}&to=${to}`, {cache: 'no-store'}); } catch {}
    // The page turned out not to save here (it was drawn from the last visit's copy, and the server
    // did not answer: dashboard.js has taken the planner away).
    if (SH.mode.WRITE !== 'local') return;
    // A server from before the planner: no planner, rather than one that never saves.
    if (r?.status === 404) dropCopy();
    if (r?.status === 404 && !plan) return SH.setPlanner('off');
    if (r?.ok) try { body = await r.json(); } catch {}
    if (n !== loadSeq) return;
    if (!body || typeof body !== 'object') {
      // The server could not be asked: a copy is not left on show as the plan.
      dropCopy();
      if (!plan) { loadFailed = true; SH.setPlanner('on'); }
      return render();
    }
    if (pending || serial !== saveSerial) { needReload = true; if (!pending) load(shown); return; }
    const next = planOf(body);
    // The copy on show is what the server has: nothing is drawn again (unlock).
    const asShown = copied && same(plan, next) && same(loaded, {from, to});
    plan = next;
    loaded = {from, to};
    loadFailed = false;
    const done = uncopy();
    keepPlan();
    SH.setPlanner('on');
    if (asShown) unlock(); else render();
    // (Not under a form opened meanwhile.)
    if (done && !document.querySelector('dialog[open] form')) done();
  }
  // The plan as the page holds it, from the server's answer or the copy kept of one.
  function planOf(body){
    const p = {settings: cleanSettings(body.settings), week: {}, series: cleanSeries(body.series), days: {}};
    for (const wd of WD) p.week[wd] = cleanWeek(body.week?.[wd]);
    for (const [d, v] of Object.entries(isObject(body.days) ? body.days : {})) if (v && typeof v === 'object') p.days[d] = v;
    return p;
  }

  // ---- the copy kept from the last visit ----
  // The plan as the server last had it is kept in the browser (dashboard.js, "kept for the next
  // visit") with the dates it covers, after each load and each save that went through. The next
  // visit draws the planner from it at once, where it used to wait for two answers in turn, and
  // asks the server as before. Until the answer comes the copy is only read (copied: nothing is
  // editable, so nothing is saved from it); then the answer takes its place, drawn again only where
  // it differs. A date shows its own stored value, so a copy from yesterday shows today as it was
  // known then, never yesterday's blocks; a copy that does not cover today is not used.
  const COPY_QUIET_MS = 1200;     // a copy looks like the plan this long; then it shows it is waiting
  const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
  let waiting = false;            // the answer is taking long: the copy shows as loading (dimmed, its buttons off)
  let quietTimer = 0, wanted = null, whenLoaded = null;
  function keepPlan(){
    const today = todayIso();
    if (!plan || copied || !loaded || today < loaded.from || today > loaded.to) return;
    SH.kept?.write('plan', JSON.stringify({from: loaded.from, to: loaded.to, plan}));
  }
  function showKept(){
    const c = SH.kept?.read('plan'), today = todayIso();
    if (plan || !isObject(c) || !isObject(c.plan) || !ISO_DATE.test(c.from) || !ISO_DATE.test(c.to) || today < c.from || today > c.to) return;
    try {
      plan = planOf(c.plan);
      loaded = {from: c.from, to: c.to};
      copied = true;
      entriesOn(shown);            // a copy that cannot be read is no copy
    } catch (err) {
      console.error(err);
      plan = loaded = null;
      copied = false;
      return SH.kept.drop('plan');
    }
    quietTimer = setTimeout(() => { if (copied) { waiting = true; render(); } }, COPY_QUIET_MS);
    SH.setPlanner('on');
    render();
  }
  // The copy's time is over: the server's plan is here (load). It answers what was asked for while
  // the copy showed (+ Block, Every week), to be done once the plan is drawn.
  function uncopy(){
    if (!copied) return null;
    copied = waiting = false;
    clearTimeout(quietTimer);
    whenLoaded?.();
    const fn = wanted;
    wanted = whenLoaded = null;
    return fn;
  }
  // The copy is not the plan after all (the server could not be asked): it goes from the page.
  function dropCopy(){
    if (!copied) return;
    plan = loaded = null;
    uncopy();
  }
  // Something pressed while the copy shows is done once the plan is here.
  const afterCopy = fn => { if (copied) wanted = fn; else fn(); };
  // Waits for the server's plan while the copy shows.
  const loadedPlan = () => copied ? new Promise(done => { const before = whenLoaded; whenLoaded = () => { before?.(); done(); }; }) : Promise.resolve();

  // ---- what shows on a date ----
  // Meals (the date's change over the weekday's over the defaults), the repeating blocks that fall
  // on the date (the weekday's own, and those of the series whose rule puts them there) with the
  // date's changes, and the date's own blocks. Each entry's ref says where it is kept; a repeating
  // one carries its rule, and series for one kept in the series.
  function entriesOn(date){
    const week = weekOf(wdOf(date)), day = plan?.days[date] || {}, out = [];
    for (const m of MEALS) {
      const b = week.meals[m], o = day.meals?.[m] || {};
      out.push({ref: 'meal:' + m, kind: 'meal', meal: m, title: MEAL_NAME[m], start: toMin(o.start ?? b.start), end: toMin(o.end ?? b.end),
        place: o.place ?? b.place, off: o.off ?? b.off, dayOff: o.off === true, items: o.items || [], changed: o.start != null || o.end != null,
        placeChanged: o.place != null && o.place !== b.place});
    }
    const repeating = (b, rule, series) => {
      const r = day.repeats?.[b.id] || {};
      out.push({ref: 'repeat:' + b.id, kind: b.type, id: b.id, repeat: true, series, rule, title: b.title, start: toMin(r.start ?? b.start),
        end: toMin(r.end ?? b.end), skip: !!r.skip, items: r.items || [], changed: r.start != null || r.end != null});
    };
    for (const b of week.blocks) repeating(b, weekRule(wdOf(date)), false);
    for (const b of plan?.series?.blocks || []) {
      const rule = ruleFor(b, date);
      // (An id the week has too is the week's: never the same block twice.)
      if (rule && !week.blocks.some(w => w.id === b.id)) repeating(b, rule, true);
    }
    for (const b of day.blocks || [])
      out.push({ref: 'block:' + b.id, kind: b.type, id: b.id, title: b.title, start: toMin(b.start), end: toMin(b.end), items: b.items || []});
    return out;
  }
  const entryByRef = ref => entriesOn(shown).find(e => e.ref === ref) || null;
  const entryName = e => e.kind === 'meal' ? e.title : `${e.title}, ${range(e.start, e.end)}`;
  const workItem = a => ({id: newId(), kind: 'work', ref: a.id, text: cut(a.name, LIMIT.text),
    course: String(a.course?.short || a.course?.name || '').slice(0, LIMIT.course), done: false});
  const listDone = it => { const a = it.kind === 'work' && SH.byId(it.ref); return !!a && SH.isDone(a); };
  const dueOn = date => SH.items.filter(a => a.due_at && isoDate(new Date(a.due_at)) === date);
  const openItems = () => SH.items.filter(a => !SH.isDone(a) && a.id.length <= LIMIT.ref)
    .sort((x, y) => (x.due_at ? Date.parse(x.due_at) : Infinity) - (y.due_at ? Date.parse(y.due_at) : Infinity) || x.name.localeCompare(y.name));

  // Blocks that overlap share the width: each run of overlapping blocks gets as many columns as it
  // needs, and each block the first column free at its start. span gives a block's [from, to): its
  // times, or where it is drawn (place).
  function layout(list, span = e => [e.start, e.end]){
    const at = new Map(list.map(e => [e, span(e)]));
    list.sort((a, b) => at.get(a)[0] - at.get(b)[0] || at.get(b)[1] - at.get(a)[1]);
    let group = [], groupEnd = -Infinity;
    const flush = () => { const n = Math.max(...group.map(e => e.col)) + 1; for (const e of group) e.cols = n; group = []; groupEnd = -Infinity; };
    for (const e of list) {
      const [from, to] = at.get(e);
      if (group.length && from >= groupEnd) flush();
      const used = new Set(group.filter(g => at.get(g)[1] > from).map(g => g.col));
      let c = 0;
      while (used.has(c)) c++;
      e.col = c;
      group.push(e);
      groupEnd = Math.max(groupEnd, to);
    }
    if (group.length) flush();
  }
  // The hour's height for the room the timeline has: the room divided by the hours, in whole pixels
  // so the hour lines stay sharp. Under MIN_HOUR_PX (least: TOUCH_HOUR_PX on a phone) the hour stays
  // at that and the timeline scrolls.
  function fitHour(room, hours, least = MIN_HOUR_PX){
    const px = Math.floor(room / hours);
    return px >= least ? {px, scroll: false} : {px: least, scroll: true};
  }
  // Every how many hours a label is written: each hour, or every 2 (3) when the hours are short.
  const labelStep = px => px >= DENSE_HOUR_PX ? 1 : px >= 18 ? 2 : 3;
  // Where each block of the shown hours is drawn, in pixels from the top of the timeline. A block
  // running past the hours is cut at their edge (cutTop, cutBottom; its text keeps its real times),
  // none is shorter than MIN_BLOCK_PX, and one that would then run past the end of the day is moved
  // up to end there. Blocks share the width where they are drawn over each other, which a short
  // block drawn taller than its time can be; but not for a few pixels of that alone: one that ends
  // when the next starts ("Breakfast 7:30–8" over "Study 8–9:30", the learner 2026-12-02) is laid
  // out by its time, and drawn only down to the block under it, never shorter than SQUEEZE_PX.
  // Shorter than that it could not be read, so it keeps its height and the two share the width.
  function place(list, lo, hi, px){
    const H = (hi - lo) / 60 * px, y = m => (Math.max(lo, Math.min(hi, m)) - lo) / 60 * px;
    for (const e of list) {
      const top = y(e.start), real = y(e.end) - top - 2;
      e.h = Math.max(MIN_BLOCK_PX, real);
      e.fit = Math.min(e.h, Math.max(SQUEEZE_PX, real));   // the least it may be cut to
      e.top = Math.max(0, Math.min(top, H - e.h));
      e.cutTop = e.start < lo;
      e.cutBottom = e.end > hi;
    }
    layout(list, e => [e.top, e.top + e.fit + 1]);
    // A block drawn taller than its time stops 2 px over the first block under it in its width.
    const across = (a, b) => a.col / a.cols < (b.col + 1) / b.cols && b.col / b.cols < (a.col + 1) / a.cols;
    for (const e of list) {
      if (e.h <= e.fit) continue;
      const under = list.filter(f => f !== e && f.top > e.top && across(e, f)).map(f => f.top);
      if (under.length) e.h = Math.max(e.fit, Math.min(e.h, Math.min(...under) - e.top - 2));
    }
    return list;
  }
  // The free stretches of FREE_MIN minutes or more between two of the blocks place() drew, and where
  // the card that says so goes: from 5 px under the block before it to 4 px over the one after.
  // None that began before `from` (today: now, so only time still to come has one), and none too
  // short to hold its words.
  function freeGaps(list, from = -Infinity){
    const out = [];
    let end = null, bottom = 0;
    for (const e of [...list].sort((a, b) => a.start - b.start)) {
      const h = e.top - bottom - 9;
      if (end !== null && end >= from && e.start - end >= FREE_MIN && h >= 22) out.push({from: end, to: e.start, top: bottom + 5, h});
      end = Math.max(end ?? 0, e.end);
      bottom = Math.max(bottom, e.top + e.h);
    }
    return out;
  }
  // How a block is drawn for its height and width: 'nar' (a column too narrow for words: the kind's
  // icon), 'xs' and 'sm' (one line, "Lunch · Chipotle · 4–5 PM"), 'md' (the title and the time
  // on one line, items under it, where the line is wide enough) or '' (the title, the time under
  // it, then items).
  const blockForm = (h, w) => w < NARROW_COL_PX ? 'nar' : h < 26 ? 'xs' : h < 40 ? 'sm' : h < 64 && w >= 160 ? 'md' : '';
  // Whether a block's line has room for its whole title and its time after it (about 6.6 px a
  // character of the title, 6 of the time). extra: what else the line holds, the kind's icon and
  // the chip at its end.
  const timeFits = (w, title, time, extra = 0) => w - 16 - extra - (time.length * 6 + 10) >= title.length * 6.6;
  // The room the kind's icon takes at the start of a block's line (in its bubble, or alone), and a
  // chip at its end: [its class, its words], or none.
  const iconPx = w => w > ROOMY_PX ? 27 : 17;
  const chipPx = chip => chip ? chip[1].length * 6 + (chip[0] === 'pb-n' ? 20 : 28) : 0;
  // The room a tall block's second line has for its time, by dashboard.html's own numbers: the
  // block's 15 px of padding, and the line starts 6 px in on the narrowest columns (up to 110 px
  // inside, under the icon), 17 px in up to 260 px, 33 px beyond; less the "+N" beside the time
  // and the gap between them. A character of the time there is about 7 px wide.
  const SUB_CHAR_PX = 7.1;
  const subRoom = (w, chip) => w - 15 - (w - 15 <= 110 ? 6 : w - 15 <= 260 ? 17 : 33) - (chip ? chipPx(chip) + 6 : 0);
  // How many of a block's n items fit, and whether "+N more" goes after the time (where a line of
  // its own would cost an item, or does not fit). The one-line forms show none.
  function itemsFit(h, form, n){
    if (form !== 'md' && form !== '') return {fit: 0, inline: false};
    const room = h - (form === 'md' ? 23 : 40), all = Math.max(0, Math.floor(room / ITEM_PX));
    const below = Math.max(0, Math.floor((room - 16) / ITEM_PX)), inline = all < n && (below < all || room < 16);
    return {fit: all >= n ? n : inline ? all : below, inline};
  }
  // "Lunch, 4:00 to 5:00 PM, at Chipotle, 2 things to get done": a block as a screen reader reads it.
  function spoken(e){
    const name = e.kind === 'meal' || e.title === KIND_NAME[e.kind] ? e.title : `${KIND_NAME[e.kind]}: ${e.title}`;
    const parts = [name, range(e.start, e.end, ' to ')];
    if (e.kind === 'meal') parts.push(e.place ? 'at ' + e.place : 'no place set');
    const open = e.items.filter(i => !i.done).length;
    if (e.items.length) parts.push(open ? `${open} ${open === 1 ? 'thing' : 'things'} to get done` : 'all done');
    if (e.repeat) parts.push(repeatsText(e.rule));
    if (e.changed) parts.push('changed for ' + thisDay(shown));
    return parts.join(', ');
  }

  // ---- drawing ----
  const root = $('#planner');
  if (!root) return;
  // A screen worked by touch alone (a phone): taller hours, drawn resize handles, and a tap on empty
  // time that makes nothing (a long press does). A Mac, a desktop browser and a narrow window keep
  // the planner as it was, whatever their width.
  const TOUCH = matchMedia('(hover: none) and (pointer: coarse)');
  // The header: the date as a heading, the buttons with an icon each, then the week as a strip of
  // day chips between the day arrows. Icons are inline SVG in currentColor.
  const svg = d => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
  const ICON = {prev: svg('M10 3.5 5.5 8l4.5 4.5'), next: svg('M6 3.5 10.5 8 6 12.5'), plus: svg('M8 3.2v9.6M3.2 8h9.6'),
    today: svg('M4.5 3.5h7a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2zM2.5 7h11M5.5 2v3M10.5 2v3'),
    week: svg('M3 6.5A3.5 3.5 0 0 1 6.5 3H12m0 0-2-2m2 2-2 2M13 9.5A3.5 3.5 0 0 1 9.5 13H4m0 0 2 2m-2-2 2-2')};
  // The glance (bar.js): today's plan only to be read, with the time it is and what is on now.
  const GLANCE = document.documentElement.classList.contains('glance');
  root.innerHTML = `<div class="ph">
      <h2 class="ph-date" id="planDate" aria-live="polite"></h2>
      <p class="ph-clock" id="planClock" hidden></p>
      <p class="ph-on" id="planOn" hidden></p>
      <div class="ph-actions">
        <button type="button" class="btn small" id="planToday" title="Back to today (T)" hidden>${ICON.today}Today</button>
        <button type="button" class="btn small" id="planWeek" title="Meals and repeating blocks for every week (W)" disabled>${ICON.week}Week…</button>
        <button type="button" class="btn small primary" id="planAdd" aria-label="Add a block" title="Add a block (B)" disabled>${ICON.plus}Block</button>
      </div>
      <div class="ph-nav">
        <button type="button" class="ph-step" data-pstep="-1" aria-label="Previous day" title="Previous day ([)">${ICON.prev}</button>
        <div class="ph-week" id="planDays" role="group" aria-label="The week of this day">${WD_NAME.map(n => `<button type="button" class="pday"><span>${n.slice(0, 3)}</span><b></b></button>`).join('')}</div>
        <button type="button" class="ph-step" data-pstep="1" aria-label="Next day" title="Next day (])">${ICON.next}</button>
      </div>
    </div>
    <div class="pstrip" id="planStrip" role="group" aria-label="Also on this day" hidden></div>
    <div class="pscroll" id="planScroll">
      <p class="pmsg" id="planMsg">Loading the plan…</p>
      <div class="ptime" id="planTime" hidden>
        <div class="phours" id="planHours" aria-hidden="true"></div>
        <div class="pgrid" id="planGrid" role="list"></div>
      </div>
    </div>`;
  const els = {date: $('#planDate'), today: $('#planToday'), week: $('#planWeek'), add: $('#planAdd'), strip: $('#planStrip'),
    scroll: $('#planScroll'), msg: $('#planMsg'), time: $('#planTime'), hours: $('#planHours'), grid: $('#planGrid'), days: $('#planDays'),
    clock: $('#planClock'), on: $('#planOn')};
  const grid = els.grid;
  // The week strip, Sunday to Saturday around the day on show: seven buttons that stay, only their
  // date and state changing (.on: the day on show, .today), so one that has the focus keeps it.
  // Each shows its day through data-pday (the planner's click handler) and is read out as its full
  // date. They are one stop for Tab, on the day on show (aria-current); the arrow keys, Home and
  // End move the focus between them.
  const dayPills = [...els.days.children];
  const drawWeek = () => {
    const sun = addDays(shown, -fromIso(shown).getDay());
    dayPills.forEach((b, i) => {
      const d = addDays(sun, i), on = d === shown, today = isToday(d);
      b.className = 'pday' + (on ? ' on' : '') + (today ? ' today' : '');
      b.dataset.pday = d;
      b.tabIndex = on ? 0 : -1;
      b.setAttribute('aria-label', longDate(d) + (today ? ', today' : ''));
      if (on) b.setAttribute('aria-current', 'date'); else b.removeAttribute('aria-current');
      b.lastChild.textContent = fromIso(d).getDate();
    });
  };
  els.days.addEventListener('keydown', e => {
    const i = dayPills.indexOf(e.target), to = {ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: 6}[e.key];
    if (i < 0 || to == null || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    e.preventDefault();
    dayPills[Math.max(0, Math.min(6, to))].focus();
  });
  // The date in three lengths, for the room the header has (the page's CSS shows one): "Thursday,
  // November 12", "Thu, Nov 12", and "Nov 12" for a phone on another day than today, where Today
  // joins the buttons (the strip under it says the weekday).
  const drawDate = () => {
    const tiny = fromIso(shown).toLocaleDateString([], {month: 'short', day: 'numeric'});
    els.date.innerHTML = `<span class="long">${esc(longDate(shown))}</span><span class="short">${esc(shortDate(shown))}</span><span class="tiny">${esc(tiny)}</span>`;
    drawWeek();
  };
  drawDate();

  // The focused control, found again once the planner is drawn anew.
  const FOCUS_KEYS = ['data-open-ref', 'data-pitem', 'data-plan-due', 'data-pedit', 'data-pmeal-on', 'data-prepeat-on', 'data-plan-retry', 'id'];
  function focusKey(){
    const el = document.activeElement;
    if (!el || !root.contains(el)) return null;
    const k = FOCUS_KEYS.find(a => el.hasAttribute(a));
    return k ? `[${k}="${CSS.escape(el.getAttribute(k))}"]` : null;
  }
  // Where focus goes once a dialog or the details close, or a block goes: the block (a selector,
  // looked up after the planner is drawn anew), else fallback (+ Block). Never left on <body>.
  const refSel = ref => ref ? `[data-open-ref="${CSS.escape(ref)}"],[data-pedit="${CSS.escape(ref)}"]` : null;
  const focusLost = () => !document.activeElement || document.activeElement === document.body;
  function refocus(sel, fallback = els.add){
    const el = sel && root.querySelector(sel);
    (el || (fallback && !fallback.disabled && fallback.getClientRects().length ? fallback : root.querySelector('.ph-step')))?.focus();
  }
  // The block after (else before) ref on the timeline, for focus once ref is gone.
  function neighbourSel(ref){
    const all = [...grid.querySelectorAll('[data-open-ref]')].map(b => b.dataset.openRef), i = all.indexOf(ref);
    return refSel(i < 0 ? all[0] : all[i + 1] ?? all[i - 1]);
  }

  // A block where place() put it, in a grid gridW pixels wide. Every block is drawn and readable
  // (blockForm): tall ones show their title, time and as many items as fit; short ones one line;
  // a narrow column only the kind's icon and colour, its name in the button's label.
  function blockHtml(e, gridW){
    const {top, h} = e, w = gridW / e.cols - 4;
    let form = blockForm(h, w);
    const meal = e.kind === 'meal';
    const title = meal ? `${esc(e.title)} · ${e.place ? esc(e.place) : '<i>set a place</i>'}` : esc(e.title);
    const plain = meal ? `${e.title} · ${e.place || 'set a place'}` : e.title;
    const items = e.items;
    let {fit, inline} = itemsFit(h, form, items.length);
    // Title and time share a line (md) only where both fit whole after the icon (and before the
    // "+N" of a block too narrow for the chip); else the time goes on a line of its own, as on a
    // taller block.
    if (form === 'md' && !timeFits(w, plain, range(e.start, e.end), iconPx(w) + (w > ROOMY_PX || !inline ? 0 : chipPx(['pb-n', '+' + (items.length - fit)])))) {
      form = '';
      ({fit, inline} = itemsFit(h, form, items.length));
    }
    const rest = items.length - fit;
    // The kind is never told by colour alone (docs/planner.md, "the kind's name"): every block has
    // its kind's icon (the page's CSS draws it), and its label, its preview and its details say the
    // name. The name is also written on the bar, as the chip at the end of its head, where the
    // block has room for a chip, the title does not already say it (a meal's does, and so does a
    // block titled with it) and no count of items has the chip; never the plain "Block", which says
    // nothing of a block that has a title.
    // One chip, then, at the end of the head: how many items are done, else the kind's name; a
    // block too narrow for that says "+N" for the items it does not show. A title is never cut to
    // make room: the time is left out where it would not fit with the title and the chip (it shows
    // while the block is dragged), and the page's CSS drops the chip, then the time, before a title.
    const roomy = w > ROOMY_PX;
    const kindName = !meal && e.kind !== 'other' && e.title !== KIND_NAME[e.kind] ? KIND_NAME[e.kind] : '';
    const says = !roomy ? null : items.length && form !== 'xs' ? ['pb-st', `${items.filter(it => it.done || listDone(it)).length} of ${items.length} done`]
      : kindName && !items.length ? ['pb-kind', kindName] : null;
    const more = n => says || (n > 0 ? ['pb-n', '+' + n] : null);
    const chipHtml = chip => chip ? `<span class="${chip[0]}">${chip[1]}</span>` : '';
    let body = '', list = '', under = '';
    if (form === 'xs' || form === 'sm') {
      // One line: "Lunch · Chipotle · 4–5 PM", then the chip, or "+N" for its items.
      const short = shortRange(e.start, e.end), chip = more(rest);
      const tight = timeFits(w, plain, '· ' + short, iconPx(w) + chipPx(chip)) ? '' : ' data-tight="1"';
      body = `<div class="pb-head"><span class="pb-title">${title}</span><span class="pb-time" data-short="1"${tight}>· ${esc(short)}</span>${chipHtml(chip)}</div>`;
    } else if (form !== 'nar') {
      // As many items as fit under the title and the time, then "+2 more" on a line of its own; where
      // that line would cost an item, the chip's count stands for it, or "+2" after the time.
      // The time in full, or in its compact form ("4–5:30 PM") on a block too narrow for that
      // beside the "+2" on its line. Where not even that fits whole it is left out, as on the head
      // (data-tight: it shows while the block is dragged): cut short, "5–7…" would read as another
      // time. It is in the block's preview and its details.
      const chip = inline ? more(rest) : says;
      const full = range(e.start, e.end), compact = form === '' && !timeFits(w, '', full, iconPx(w) + (says ? 0 : chipPx(chip)));
      const short = shortRange(e.start, e.end), tight = compact && short.length * SUB_CHAR_PX > subRoom(w, says ? null : chip);
      const time = compact ? `<span class="pb-time" data-short="2"${tight ? ' data-tight="1"' : ''}>${esc(short)}</span>` : `<span class="pb-time">${esc(full)}</span>`;
      body = form === 'md' ? `<div class="pb-head"><span class="pb-title">${title}</span>${time}${chipHtml(chip)}</div>`
        : `<div class="pb-head"><span class="pb-title">${title}</span>${chipHtml(says)}</div><div class="pb-sub">${time}${says ? '' : chipHtml(chip)}</div>`;
      list = items.slice(0, fit).map(it => `<li><label class="pb-item${it.done ? ' done' : ''}"><input type="checkbox" data-pitem="${esc(it.id)}"${it.done ? ' checked' : ''}><span>${esc(it.text)}</span>${!it.done && listDone(it) ? '<small>done</small>' : ''}</label></li>`).join('');
      list = list ? `<ul class="pb-items">${list}</ul>` : '';
      // (Not under a chip that already counts them where the block shows none of them.)
      if (rest > 0 && !inline && !(says && !fit)) under = `<div class="pb-more" aria-hidden="true">+${rest} more</div>`;
    }
    const left = e.col / e.cols * 100, width = 100 / e.cols;
    const cls = ['pblock', 'k-' + e.kind, form, e.cutTop && 'cut-top', e.cutBottom && 'cut-bottom', det?.ref === e.ref && 'shown'].filter(Boolean).join(' ');
    // Where words are cut short, the whole of them is in the preview shown while the pointer rests on
    // the block or it has the keyboard's focus (data-tip, "a preview on hover"): no title, which
    // would say it twice.
    return `<div class="${cls}" role="listitem" data-ref="${esc(e.ref)}" data-tip="${esc('b:' + e.ref)}" style="top:${top}px;height:${h}px;left:calc((100% - var(--lane, 0px)) * ${left / 100} + 2px);width:calc((100% - var(--lane, 0px)) * ${width / 100} - 4px)">`
      + `<button type="button" class="pb-open" data-open-ref="${esc(e.ref)}" aria-label="${esc(spoken(e))}"></button>`
      + `<div class="pb-body" aria-hidden="true">${body}</div>${list}${under}`
      + '<span class="pb-rs top" data-edge="top" aria-hidden="true"></span><span class="pb-rs bottom" data-edge="bottom" aria-hidden="true"></span></div>';
  }
  function dueLabel(a, m){
    const when = a.all_day ? 'Due ' + onDay(shown) : 'Due ' + clock(m);
    return `${when}: ${a.name}, ${a.course?.short || a.course?.name || ''}${SH.isDone(a) ? ', done' : ''}`;
  }
  function flagHtml(a, m, top){
    return `<div class="pflag-wrap" role="listitem" data-tip="${esc('d:' + a.id)}" style="top:${top}px"><button type="button" class="pflag${SH.isDone(a) ? ' done' : ''}" data-plan-due="${esc(a.id)}" aria-label="${esc(dueLabel(a, m))}">${SH.dot(a.course)}<span><b>${esc(clock(m))}</b><span class="pf-name"> · ${esc(a.name)}</span></span></button></div>`;
  }
  // The hour's height now, and whether the day fits (fit) or the timeline scrolls; set by measure().
  let hourPx = 48, scrolling = false, padBottom = 7;
  let fitted = '', refitting = 0;   // the sizes the hour was last fitted to (measure, refit)
  // The + button (add a task), where it would cover the bottom of the timeline: room under the last
  // hour, so nothing hides behind it. The page keeps it clear of the planner where it can.
  // The room the floating buttons take at the foot of the Day view: the + button's, and on a phone
  // the Undo and Redo pad's (dashboard.js, "on a phone"), whichever reaches higher.
  function fabRoom(){
    const s = els.scroll.getBoundingClientRect();
    let room = 0;
    for (const id of ['fab', 'undoPad']) {
      const el = document.getElementById(id);
      if (!el || el.hidden || !el.getClientRects().length) continue;
      const f = el.getBoundingClientRect();
      if (f.left < s.right && f.right > s.left && f.top < s.bottom && f.bottom > s.top) room = Math.max(room, Math.ceil(s.bottom - f.top));
    }
    return room;
  }
  // The hour's height for the room under the header: the window's height on wide screens, the Day
  // view's on narrow ones (the planner's own height in CSS), less the strip and the margins.
  function measure(){
    const room = els.scroll.clientHeight;
    if (!room) return false;
    const fab = fabRoom(), s = settings();
    padBottom = fab ? fab + 4 : 7;
    ({px: hourPx, scroll: scrolling} = fitHour(room - TIME_PAD - (padBottom - 7), s.day_end - s.day_start, TOUCH.matches ? TOUCH_HOUR_PX : MIN_HOUR_PX));
    // The sizes this hour was fitted to: any change from them (the strip, the header, the window)
    // fits the day again (refit).
    fitted = sizeKey();
    return true;
  }
  const nowTop = () => (minutesNow() - settings().day_start * 60) / 60 * hourPx;
  function placeNow(){
    const line = grid.querySelector('.pnow'), s = settings(), m = minutesNow();
    const on = isToday(shown) && m >= s.day_start * 60 && m <= s.day_end * 60;
    // For the page's CSS: where today's hatching of the hours gone by ends (--now); the blocks that
    // are on now (.now shows a "Now" chip); the hour label the now line's pill sits on (data-now
    // "at": it gives way) or would touch ("above" or "below" the line: it steps aside); and a free
    // stretch that has begun, whose card goes (only time still to come has one).
    if (on) grid.style.setProperty('--now', nowTop() + 'px'); else grid.style.removeProperty('--now');
    const live = new Set(on ? entriesOn(shown).filter(e => !e.off && !e.skip && e.start <= m && m < e.end).map(e => e.ref) : []);
    for (const b of grid.querySelectorAll('.pblock[data-ref]')) b.classList.toggle('now', live.has(b.dataset.ref));
    for (const h of els.hours.children) {
      // Measured to where the label is drawn: the first and the last sit EDGE_HOUR_PX in from
      // their lines (dashboard.html, .phour:first-child and :last-child).
      const edge = h === els.hours.firstElementChild ? EDGE_HOUR_PX : h === els.hours.lastElementChild ? -EDGE_HOUR_PX : 0;
      const d = on ? parseFloat(h.style.top) + edge - nowTop() : Infinity;
      h.dataset.now = Math.abs(d) < NOW_HIDE_PX ? 'at' : Math.abs(d) < NOW_CLEAR_PX ? d < 0 ? 'above' : 'below' : '';
    }
    for (const f of grid.querySelectorAll('.pfree')) f.hidden = isToday(shown) && +f.dataset.from < m;
    if (GLANCE) drawGlance(m);
    if (!on) return line?.remove();
    const el = line || grid.appendChild(Object.assign(document.createElement('div'), {className: 'pnow'}));
    el.setAttribute('aria-hidden', 'true');
    el.style.top = nowTop() + 'px';
    el.dataset.now = clock(m, false);   // the time on the now line's pill
  }

  let scrolledFor = null;        // the date the timeline was last scrolled for
  let wasShown = false;          // a planner hidden (another view) loses its place: shown again, it scrolls again
  // The whole day fits: nothing to scroll. Only a window too short for that scrolls: today, the
  // current hour near the top; another day, its first block.
  function scrollToStart(){
    const el = els.scroll;
    if (!el.clientHeight || els.time.hidden) return false;
    if (!scrolling) { el.scrollTop = 0; return true; }
    const s = settings(), lo = s.day_start * 60;
    let m;
    if (isToday(shown)) m = minutesNow() - 45;
    else {
      const first = entriesOn(shown).filter(e => !e.off && !e.skip && e.end > lo).sort((a, b) => a.start - b.start)[0];
      m = (first ? first.start : 8 * 60) - 30;
    }
    el.scrollTop = Math.max(0, (m - lo) / 60 * hourPx);
    return true;
  }

  // Whether the planner shows that it cannot be changed (its buttons off, the day dimmed). A copy
  // from the last visit looks like the plan for a moment (COPY_QUIET_MS), since the server's answer
  // is usually the same and then nothing on the page changes; it is not editable meanwhile either.
  const locked = () => !editable() && !(copied && !waiting && inRange(shown));
  // The server's plan is the copy that was on show: only what may be changed now is.
  function unlock(){
    els.week.disabled = els.add.disabled = locked();
    grid.classList.toggle('loading', locked());
    syncDetails();
  }
  function render(){
    if (SH.plannerState !== 'on' || drag) return;
    const key = focusKey();
    drawDate();
    els.today.hidden = isToday(shown);
    els.week.disabled = els.add.disabled = locked();
    if (!plan) {
      els.strip.hidden = els.time.hidden = true;
      els.msg.hidden = false;
      els.msg.innerHTML = loadFailed ? `Couldn't load the plan.<br><button type="button" class="btn small" data-plan-retry="1">Try again</button>` : 'Loading the plan…';
      if (key) root.querySelector(key)?.focus({preventScroll: true});
      return;
    }
    els.msg.hidden = true;
    els.time.hidden = false;
    const s = settings(), lo = s.day_start * 60, hi = s.day_end * 60;

    // Blocks and assignment flags in time order, so a screen reader reads the day as a list.
    const entries = entriesOn(shown), showing = entries.filter(e => !e.off && !e.skip);
    const inView = showing.filter(e => e.end > lo && e.start < hi), outside = showing.filter(e => !(e.end > lo && e.start < hi));
    const timed = [], untimed = [];
    for (const a of dueOn(shown)) {
      const d = new Date(a.due_at), m = d.getHours() * 60 + d.getMinutes();
      (!a.all_day && m >= lo && m <= hi ? timed : untimed).push({a, m});
    }
    timed.sort((p, q) => p.m - q.m);

    // The strip, first: it takes room from the timeline, which measure() then shares out. Due with
    // no time (or outside the hours shown), blocks outside the hours shown, and a meal taken off or
    // a repeating block skipped this day, which can come back.
    const chips = [];
    for (const {a, m} of untimed.sort((p, q) => p.m - q.m))
      chips.push(`<button type="button" class="pchip${SH.isDone(a) ? ' done' : ''}" data-plan-due="${esc(a.id)}" data-tip="${esc('d:' + a.id)}" aria-label="${esc(dueLabel(a, m))}">${SH.dot(a.course)}<span>${a.all_day ? 'Due' : esc(clock(m))} · ${esc(a.name)}</span></button>`);
    for (const e of outside.sort((p, q) => p.start - q.start))
      chips.push(`<button type="button" class="pchip k-${e.kind}" data-pedit="${esc(e.ref)}" data-tip="${esc('b:' + e.ref)}" aria-label="${esc(spoken(e))}"><span>${esc(e.title)} · ${esc(range(e.start, e.end))}</span></button>`);
    for (const e of entries.filter(e => e.kind === 'meal' && e.dayOff))
      chips.push(`<button type="button" class="pchip" data-pmeal-on="${e.meal}"><span>No ${e.meal} ${thisDay(shown)} · <b>Bring it back</b></span></button>`);
    for (const e of entries.filter(e => e.repeat && e.skip))
      chips.push(`<button type="button" class="pchip" data-prepeat-on="${esc(e.id)}" aria-label="${esc(`${e.title} skipped ${thisDay(shown)}: bring it back`)}"><span>${esc(e.title)} skipped ${thisDay(shown)} · <b>Bring it back</b></span></button>`);
    els.strip.innerHTML = chips.join('');
    SH.markEmoji?.(els.strip);
    els.strip.hidden = !chips.length;

    const wasScrolling = scrolling;
    measure();
    if (scrolling !== wasScrolling) scrolledFor = null;   // a window now too short: scroll to now
    const H = (s.day_end - s.day_start) * hourPx;
    const y = m => (m - lo) / 60 * hourPx, step = labelStep(hourPx);
    els.time.style.height = H + 'px';
    els.time.style.marginBottom = padBottom + 'px';
    els.scroll.classList.toggle('fit', !scrolling);
    grid.style.height = H + 'px';
    grid.style.setProperty('--hour', hourPx + 'px');
    grid.classList.toggle('dense', hourPx < DENSE_HOUR_PX);
    els.hours.innerHTML = Array.from({length: s.day_end - s.day_start + 1}, (_, i) => i).filter(i => (s.day_start + i) % step === 0)
      .map(i => `<span class="phour" style="top:${i * hourPx}px">${hourMark(s.day_start + i)}</span>`).join('');
    grid.setAttribute('aria-label', 'Plan for ' + longDate(shown));
    grid.classList.toggle('loading', locked());

    // A day with things due at a time keeps a lane on the right for their flags, so no flag covers a
    // block; a flag shows its time there and its name too when pointed at or focused.
    const lane = timed.length ? FLAG_LANE_PX : 0;
    grid.style.setProperty('--lane', lane + 'px');
    place(inView, lo, hi, hourPx);
    const gridW = (grid.clientWidth || 400) - lane;
    const parts = inView.map(e => ({t: e.start, html: blockHtml(e, gridW)}));
    // A free stretch still to come gets a card that says how long it is: decoration, no more.
    for (const g of freeGaps(inView, isToday(shown) ? minutesNow() : -Infinity))
      parts.push({t: g.from, html: `<div class="pfree" aria-hidden="true" data-from="${g.from}" style="top:${g.top}px;height:${g.h}px"><span>${esc(duration(g.to - g.from))} free</span></div>`});
    // Flags at the same time stack instead of covering each other: downwards, and upwards from the
    // end of the day where that would run past it (most things are due at 11:59 PM).
    let prev = -Infinity;
    for (const f of timed) prev = f.top = Math.max(Math.max(11, Math.min(H - 11, y(f.m))), prev + 24);
    let limit = H - 11;
    for (const f of [...timed].reverse()) limit = (f.top = Math.min(f.top, limit)) - 24;
    for (const f of timed) parts.push({t: f.m, html: flagHtml(f.a, f.m, f.top)});
    parts.sort((p, q) => p.t - q.t);
    grid.innerHTML = parts.map(p => p.html).join('');
    // On a phone a block shows the handles a finger can hold (dashboard.html, "the day planner on a
    // phone"): both where it is tall, the bottom one alone where that leaves room to move it, none on
    // a short block or a narrow one, beside others (its editor still sets its times).
    if (TOUCH.matches) for (const b of grid.querySelectorAll('.pblock[data-ref]')) {
      const h = parseFloat(b.style.height);
      b.dataset.grips = b.classList.contains('nar') || b.offsetWidth < GRIP_COL_PX ? 0 : h >= TWO_GRIPS_PX ? 2 : h >= ONE_GRIP_PX ? 1 : 0;
    }
    SH.markEmoji?.(grid);
    placeNow();

    const onScreen = root.getClientRects().length > 0;
    if (onScreen && !wasShown) scrolledFor = null;
    wasShown = onScreen;
    if (scrolledFor !== shown && scrollToStart()) scrolledFor = shown;
    // Focus goes back where it was, and nothing scrolls for it: drawn anew while the page is
    // scrolled (new data from a sync, a ✓ from another device), a plain focus() on a control of
    // this pane, which sticks under the bar, sent the window to the end of the page.
    if (key) root.querySelector(key)?.focus({preventScroll: true});
    syncDetails();
    syncTip();
  }

  // The hour's height follows the room: on resize (the window, the phone's visible area, the strip or
  // the header taking another line) and when the settings change the range (render).
  const sizeKey = () => `${els.scroll.clientHeight}:${grid.clientWidth}:${fabRoom()}`;
  function refit(){
    if (refitting) return;
    refitting = requestAnimationFrame(() => {
      refitting = 0;
      if (SH.plannerState !== 'on' || !plan || drag || sizeKey() === fitted) return;
      render();
    });
  }
  if (typeof ResizeObserver === 'function') new ResizeObserver(refit).observe(els.scroll);
  window.addEventListener('resize', refit);
  window.visualViewport?.addEventListener('resize', refit);
  // A screen that starts or stops being worked by touch alone takes its own hour at once.
  TOUCH.addEventListener?.('change', () => { fitted = ''; refit(); });

  // ---- the glance ----
  // What is on now and what comes next, in a line: "Now: Deep work until 3:30 PM" and "Next: Lunch
  // at 4:00 PM"; between blocks, "Free until 4:00 PM" and "Then Lunch"; after the last, "Nothing
  // more today". list: the day's entries; m: the minutes since midnight.
  function nowWords(list, m){
    const day = list.filter(e => !e.off && !e.skip).sort((a, b) => a.start - b.start || a.end - b.end);
    const on = day.filter(e => e.start <= m && m < e.end), next = day.find(e => e.start > m);
    const names = on.length > 2 ? `${on[0].title} and ${on.length - 1} more` : on.map(e => e.title).join(' and ');
    const now = on.length ? `Now: ${names} until ${clock(Math.min(...on.map(e => e.end)))}` : next ? `Free until ${clock(next.start)}` : 'Nothing more today';
    return {now, next: !next ? (on.length ? 'Nothing after it today' : '') : on.length ? `Next: ${next.title} at ${clock(next.start)}` : `Then ${next.title}`};
  }
  // The glance's heading: the time it is, and what is on. Drawn with the now line, each minute.
  function drawGlance(m){
    els.clock.hidden = els.on.hidden = false;
    els.clock.textContent = clock(m);
    const w = plan ? nowWords(entriesOn(shown), m) : {now: '', next: ''};
    els.on.innerHTML = `<b>${esc(w.now)}</b>${w.next ? `<span>${esc(w.next)}</span>` : ''}`;
    SH.markEmoji?.(els.on);
  }
  // Opened again (the Mac app says so): today, whatever day it was last looked at, from the top of
  // what the day still holds. The plan itself comes fresh with the list (dashboard.js, 'reload').
  if (GLANCE) window.addEventListener('qp:glance', () => { scrolledFor = null; setDate(todayIso()); });

  function setDate(d){
    shown = d;
    if (!inRange(d)) load(d);
    render();
  }

  // The now line moves each minute. A planner that was showing today goes on to the new day when
  // the date changes (a page left open over midnight, or one a phone brings back the next morning);
  // one the learner moved to another day stays there. A glance always shows today.
  let lastToday = todayIso();
  function followToday(){
    const t = todayIso();
    if (t === lastToday) return;
    const was = lastToday;
    lastToday = t;
    if (GLANCE || shown === was) { scrolledFor = null; setDate(t); }
  }
  (function tick(){
    if (GLANCE && shown !== todayIso()) setDate(todayIso());
    followToday();
    if (SH.plannerState === 'on' && plan && !drag) placeNow();
    setTimeout(tick, 60000 - Date.now() % 60000 + 50);
  })();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) followToday(); });
  window.addEventListener('pageshow', followToday);

  // ---- changes from the timeline ----
  function addWork(date, entry, a){
    let outcome = 'added';
    const undo = record(`added “${a.name}” to ${entryName(entry)}`, date, entry.ref, () => editDay(date, v => {
      const h = holder(v, entry.ref);
      if (!h) { outcome = 'gone'; return false; }
      h.items ||= [];
      if (h.items.some(i => i.kind === 'work' && i.ref === a.id)) { outcome = 'there'; return false; }
      if (h.items.length >= LIMIT.items) { outcome = 'full'; return false; }
      h.items.push(workItem(a));
    }));
    if (outcome === 'added') SH.toast(`Added “${a.name}” to ${entryName(entry)}`, undo);
    else if (outcome === 'there') SH.toast(`“${a.name}” is already in ${entryName(entry)}`);
    else if (outcome === 'full') SH.toast(`${entryName(entry)} already holds ${LIMIT.items} things`);
  }
  // A new one-hour Deep work block holding an assignment, at start or as near it as the day allows.
  function newBlockWith(date, start, a){
    const s = settings(), lo = s.day_start * 60, hi = s.day_end * 60;
    const begin = Math.max(Math.min(start, hi - 60, 1380), Math.min(lo, 1380)), end = Math.min(1440, begin + 60);
    if ((plan.days[date]?.blocks || []).length >= LIMIT.blocks) return SH.toast(`This day already has ${LIMIT.blocks} blocks of its own`);
    const id = newId();
    const undo = record(`added “${a.name}” to a new Deep work block, ${range(begin, end)}`, date, 'block:' + id,
      () => editDay(date, v => { (v.blocks ||= []).push({id, type: 'deep', title: KIND_NAME.deep, start: toTime(begin), end: toTime(end), items: [workItem(a)]}); }));
    SH.toast(`Added “${a.name}” to a new Deep work block, ${range(begin, end)}`, undo);
  }
  // A block's new time from a drag (mode: 'move', or the edge that was dragged). A meal's or a
  // repeating block's changes that date only.
  // A repeating block or a meal moved or resized on the timeline asks first: only this day, or
  // every time it comes (the learner, 2026-12-02: "ask if it's just this one or if I want to change
  // the future ones too"). Until the answer it stays drawn where it was put; Cancel, Esc, Back or a
  // tap outside puts it back. A one-off block has only its day, and moves at once.
  const T = Object.fromEntries(['timeDialog', 'tdHeading', 'tdDay', 'tdAll', 'tdCancel'].map(id => [id, document.getElementById(id)]));
  let asking = null;       // {date, entry, start, end, mode} while the question is open
  function askTime(date, entry, start, end, mode){
    if (entry.ref.startsWith('block:') || !T.timeDialog) return commitTime(date, entry, start, end, mode);
    asking = {date, entry, start, end, mode};
    T.tdHeading.textContent = `${mode === 'move' ? 'Move' : 'Change'} ${named(entry)} to ${range(start, end)}?`;
    T.tdDay.textContent = `Only ${isToday(date) ? 'today' : shortDate(date)}`;
    T.tdAll.textContent = entry.series ? 'Every time it repeats' : `Every ${wdName(date)}`;
    T.timeDialog.showModal();
    T.tdDay.focus();
  }
  function answerTime(how){
    const a = asking;
    asking = null;
    if (T.timeDialog?.open) T.timeDialog.close();
    if (!a) return;
    if (how === 'day') commitTime(a.date, a.entry, a.start, a.end, a.mode);
    else if (how === 'all') { if (!setEvery(a.date, a.entry, a.start, a.end)) render(); }
    else render();
  }
  if (T.timeDialog) {
    T.tdDay.onclick = () => answerTime('day');
    T.tdAll.onclick = () => answerTime('all');
    T.tdCancel.onclick = () => answerTime(null);
    T.timeDialog.addEventListener('click', e => { if (e.target === T.timeDialog) answerTime(null); });
    // Closed another way (Esc, the phone's Back): put back.
    T.timeDialog.addEventListener('close', () => { if (asking) answerTime(null); });
  }
  // A block's or a meal's time set for every time it comes (its series, or its weekday's), and the
  // date's own time taken away; other dates' own times stay. The undo's step, or null.
  function setEvery(date, e, start, end){
    const {ref} = e, wd = wdOf(date), every = e.series ? 'every time it repeats' : 'every ' + wdName(date);
    const name = e.kind === 'meal' ? MEAL_NAME[e.meal] : e.title;
    const undo = record(`set ${named({kind: e.kind, title: name})} to ${range(start, end)} ${every}`, date, ref, () => {
      const set = t => { if (!t) return false; Object.assign(t, {start: toTime(start), end: toTime(end)}); };
      if (e.series) editSeries(v => set(v.blocks.find(b => 'repeat:' + b.id === ref)));
      else editWeek(wd, w => set(e.kind === 'meal' ? w.meals[e.meal] : w.blocks.find(b => 'repeat:' + b.id === ref)));
      editDay(date, v => { const h = holder(v, ref); delete h.start; delete h.end; });
    });
    if (undo) SH.toast(`${name} is ${range(start, end)} ${every} now`, undo);
    return undo;
  }
  function commitTime(date, entry, start, end, mode){
    const how = mode === 'move' ? `moved ${named(entry)} to ${clock(start)}` : `resized ${named(entry)} to ${range(start, end)}`;
    const undo = record(how, date, entry.ref, () => editDay(date, v => {
      const h = holder(v, entry.ref);
      if (!h) return false;
      Object.assign(h, {start: toTime(start), end: toTime(end)});
    }));
    if (!undo) return render();
    if (!entry.ref.startsWith('block:')) SH.toast(`${entry.title} changed for ${thisDay(date)} only`, undo);
    else SH.toast(`Moved “${entry.title}” to ${range(start, end)}`, undo);
  }
  // The drawer's Plan it: into the next deep work block today, or a new one at the next whole hour.
  async function planIt(id){
    const a = SH.byId(id);
    if (!a) return;
    // The first load failed: say so, and try again.
    if (!plan) { SH.toast("Couldn't load the plan"); loadFailed = false; render(); return load(shown); }
    const today = todayIso();
    if (shown !== today) { shown = today; scrolledFor = null; }
    // A load waits for the saves on their way (load), so wait for them first.
    while (pending) await chain;
    await loadedPlan();
    if (!plan) return SH.toast("Couldn't load the plan");
    if (!inRange(today)) await load(today);
    if (!editable()) return SH.toast("Couldn't load the plan");
    const now = minutesNow();
    const next = entriesOn(today).filter(e => e.kind === 'deep' && !e.skip && e.end > now).sort((x, y) => x.start - y.start)[0];
    if (next) addWork(today, next, a);
    else newBlockWith(today, Math.min(1380, Math.ceil((now + 1) / 60) * 60), a);
    render();
  }

  // ---- mouse, pen and touch on the timeline ----
  // With a mouse or a pen a drag starts at once. On a touch screen a vertical swipe scrolls the
  // timeline (the grid leaves pan-y to the browser), so a drag starts only after a touch is held
  // still for a moment; from then on the touch's moves are kept from scrolling. A tap is a click.
  // The click that follows a pointer's release is swallowed until then (a time, since a browser may
  // send none, say once the editor covers the grid).
  let drag = null, suppressUntil = 0, ghost = null;
  const suppressClick = () => { suppressUntil = performance.now() + 400; };
  const minuteAt = clientY => settings().day_start * 60 + (clientY - grid.getBoundingClientRect().top) / hourPx * 60;
  const snap = (m, round = Math.round) => round(m / SNAP) * SNAP;
  function showGhost(start, end, kind, label){
    const s = settings(), y = m => (m - s.day_start * 60) / 60 * hourPx;
    if (!ghost) {
      ghost = document.createElement('div');
      ghost.setAttribute('aria-hidden', 'true');
    }
    ghost.className = `pblock k-${kind} ghost`;
    Object.assign(ghost.style, {top: y(start) + 'px', height: Math.max(MIN_BLOCK_PX, y(end) - y(start) - 2) + 'px', left: '2px', width: 'calc(100% - var(--lane, 0px) - 4px)'});
    ghost.innerHTML = `<div class="pb-body"><div class="pb-head"><span class="pb-title">${esc(label)}</span></div><span class="pb-time">${esc(range(start, end))}</span></div>`;
    SH.markEmoji?.(ghost);
    if (!ghost.isConnected) grid.append(ghost);
  }
  const hideGhost = () => ghost?.remove();

  function update(){
    const d = drag, s = settings(), lo = s.day_start * 60, hi = s.day_end * 60, m = minuteAt(d.lastY);
    if (d.mode === 'create') {
      const a = d.anchor;
      let start, end;
      if (m >= a) { start = snap(a, Math.floor); end = Math.max(start + SNAP, snap(m, Math.ceil)); }
      else { start = snap(m, Math.floor); end = Math.max(start + SNAP, snap(a, Math.ceil)); }
      d.start = Math.max(lo, start);
      d.end = Math.min(hi, end);
      if (d.end - d.start < MIN_LEN) d.start = d.end - MIN_LEN;
      return showGhost(d.start, d.end, 'deep', KIND_NAME.deep);
    }
    const e = d.entry;
    // By the pointer's change since the press, as a handle or a block may be drawn away from its
    // times (MIN_BLOCK_PX, a block moved up to end with the day, one cut at the hours shown). Only
    // the change is kept within the hours, so a block running past them moves only into them.
    const delta = m - d.anchor;
    if (d.mode === 'move') {
      const change = Math.max(Math.min(0, lo - e.start), Math.min(Math.max(0, hi - e.end), snap(e.start + delta) - e.start));
      d.start = e.start + change;
      d.end = e.end + change;
    } else if (d.mode === 'top') {
      d.start = Math.max(Math.min(lo, e.start), Math.min(e.end - MIN_LEN, snap(e.start + delta)));
      d.end = e.end;
    } else {
      d.end = Math.min(Math.max(hi, e.end), Math.max(e.start + MIN_LEN, snap(e.end + delta)));
      d.start = e.start;
    }
    const y = v => (v - lo) / 60 * hourPx, H = (hi - lo) / 60 * hourPx;
    const h = Math.max(MIN_BLOCK_PX, y(d.end) - y(d.start) - 2);
    d.el.classList.add('dragging');
    d.el.classList.toggle('moving', d.mode === 'move');   // a move tilts the bar; a resize keeps it square
    d.el.style.top = Math.max(0, Math.min(y(d.start), H - h)) + 'px';
    d.el.style.height = h + 'px';
    const time = d.el.querySelector('.pb-time');
    // As the block writes it: compact after its title on one line ("· 4–5 PM"), compact on a narrow block, or in full.
    if (time) time.textContent = time.dataset.short ? (time.dataset.short === '1' ? '· ' : '') + shortRange(d.start, d.end) : range(d.start, d.end);
  }
  // Near the top or bottom edge, the timeline scrolls under the drag.
  function edgeScroll(clientY){
    const r = els.scroll.getBoundingClientRect(), zone = 36;
    const v = clientY < r.top + zone ? -(r.top + zone - clientY) : clientY > r.bottom - zone ? clientY - (r.bottom - zone) : 0;
    drag.vy = Math.max(-14, Math.min(14, Math.round(v / 3)));
    if (drag.vy && !drag.raf) drag.raf = requestAnimationFrame(stepScroll);
  }
  function stepScroll(){
    if (!drag || !drag.vy) { if (drag) drag.raf = 0; return; }
    els.scroll.scrollTop += drag.vy;
    update();
    drag.raf = requestAnimationFrame(stepScroll);
  }
  function arm(){
    if (!drag) return;
    drag.armed = true;
    try { grid.setPointerCapture(drag.id); } catch {}
    if (drag.el) { drag.el.classList.add('armed'); drag.el.classList.toggle('moving', drag.mode === 'move'); }
    // On a phone the press, held still, shows the hour its release makes (as a click on empty time
    // does with a mouse); moved, the block is drawn from where it began.
    else if (TOUCH.matches) { const start = dropStart(drag.anchor); showGhost(start, start + 60, 'deep', KIND_NAME.deep); }
    else { drag.lastY = drag.y; drag.moved = true; update(); }
  }
  // The block a tap on empty time nearly hit (a phone): the nearest within NEAR_PX, or null.
  function nearBlock(x, y){
    let best = null, least = NEAR_PX;
    for (const el of grid.querySelectorAll('.pblock[data-ref]')) {
      const r = el.getBoundingClientRect();
      const d = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
      const entry = d <= least && entryByRef(el.dataset.ref);
      if (entry) { best = {el, entry}; least = d; }
    }
    return best;
  }
  // A tap on empty time makes nothing on a phone; the first one of a visit says what does.
  let holdTold = false;
  function holdHint(){
    if (holdTold) return;
    holdTold = true;
    SH.toast('To make a block, press and hold on the timeline');
  }
  // Ends a drag. cancelled: put everything back as it was (Esc, or the browser took the pointer).
  function endDrag(cancelled){
    const d = drag;
    if (!d) return;
    clearTimeout(d.timer);
    if (d.raf) cancelAnimationFrame(d.raf);
    try { if (grid.hasPointerCapture(d.id)) grid.releasePointerCapture(d.id); } catch {}
    hideGhost();
    drag = null;
    d.el?.classList.remove('armed', 'dragging', 'moving');   // set down (a block only pressed is not drawn anew)
    if (cancelled) render();
  }
  grid.addEventListener('pointerdown', e => {
    if (drag || !editable() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (e.target.closest('.pb-item, .pflag-wrap')) return;
    const el = e.target.closest('.pblock:not(.ghost)');
    const entry = el ? entryByRef(el.dataset.ref) : null;
    if (el && !entry) return;
    const touch = e.pointerType === 'touch';
    drag = {mode: entry ? e.target.closest('.pb-rs')?.dataset.edge || 'move' : 'create', id: e.pointerId, x: e.clientX, y: e.clientY,
      lastY: e.clientY, entry, el, touch, armed: !touch, moved: false, anchor: minuteAt(e.clientY), vy: 0, raf: 0};
    if (touch) drag.timer = setTimeout(arm, LONG_PRESS_MS);
    else {
      try { grid.setPointerCapture(e.pointerId); } catch {}
      e.preventDefault();  // no text selection while dragging
    }
  });
  grid.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const moved = Math.hypot(e.clientX - drag.x, e.clientY - drag.y);
    if (!drag.armed) { if (moved > TOUCH_SLOP) endDrag(false); return; }
    drag.lastY = e.clientY;
    if (!drag.moved && moved < CLICK_PX) return;
    drag.moved = true;
    edgeScroll(e.clientY);
    update();
  });
  grid.addEventListener('pointerup', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    if (d.mode === 'create') {
      // A plain click (or tap) makes a one-hour block there; a drag, the block drawn. Either opens
      // the editor, where the kind is chosen.
      const click = !d.moved;
      endDrag(false);
      if (!d.armed && !d.touch) return;
      // On a phone only a long press makes a block, so a tap that only missed a short block opens
      // that block's details, and a tap on empty time elsewhere makes nothing (the first says how).
      if (d.touch && !d.armed && TOUCH.matches) {
        suppressClick();
        const near = nearBlock(d.x, d.y);
        return near ? openDetails(near.entry, near.el) : holdHint();
      }
      let start = d.start, end = d.end;
      if (click) {
        const s = settings();
        start = Math.max(s.day_start * 60, Math.min(s.day_end * 60 - 60, snap(d.anchor, Math.floor)));
        end = start + 60;
      }
      suppressClick();
      return openEditor(shown, null, {start, end});
    }
    endDrag(false);
    // A click opens the block's details here rather than through its button: while the grid holds
    // the pointer, the browser sends the click to the grid. The keyboard's click still reaches it.
    suppressClick();
    if (!d.moved) return openDetails(d.entry, d.el);
    if (d.start !== d.entry.start || d.end !== d.entry.end) askTime(shown, d.entry, d.start, d.end, d.mode);
    else render();
  });
  grid.addEventListener('pointercancel', e => { if (drag && e.pointerId === drag.id) endDrag(true); });
  grid.addEventListener('touchmove', e => { if (drag?.armed) e.preventDefault(); }, {passive: false});
  grid.addEventListener('contextmenu', e => { if (drag) e.preventDefault(); });
  // The click that ends a drag does nothing more.
  grid.addEventListener('click', e => {
    if (performance.now() > suppressUntil) return;
    suppressUntil = 0;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  // An item ticked or unticked, on its block or in the block's details.
  function tickItem(ref, id, done){
    const e = entryByRef(ref), text = e?.items.find(i => i.id === id)?.text;
    record(`${done ? 'ticked' : 'unticked'} “${text}” in ${e ? named(e) : 'the block'}`, shown, ref, () => editDay(shown, v => {
      const it = holder(v, ref)?.items?.find(i => i.id === id);
      if (!it) return false;
      it.done = done;
    }));
  }
  grid.addEventListener('change', e => {
    const box = e.target.closest('[data-pitem]');
    const ref = box?.closest('.pblock')?.dataset.ref;
    if (!ref) return;
    // Not now (the plan on show is still the last visit's copy): the tick goes back.
    if (!editable()) { box.checked = !box.checked; return; }
    tickItem(ref, box.dataset.pitem, box.checked);
  });

  // ---- dragging work in from the list ----
  const hasItem = e => [...(e.dataTransfer?.types || [])].includes(ITEM_TYPE);
  let dropHit = null;
  function setDropHit(el){
    if (dropHit === el) return;
    dropHit?.classList.remove('drop-hit');
    dropHit = el;
    el?.classList.add('drop-hit');
  }
  const clearDrop = () => { setDropHit(null); hideGhost(); };
  // An hour from where it is dropped, kept within the day.
  function dropStart(m){
    const s = settings();
    return Math.max(s.day_start * 60, Math.min(s.day_end * 60 - 60, snap(m, Math.floor)));
  }
  document.addEventListener('dragstart', e => {
    const row = e.target.closest?.('.row[draggable="true"]');
    const a = row && SH.byId(row.dataset.id);
    if (!a) return;
    e.dataTransfer.setData(ITEM_TYPE, a.id);
    e.dataTransfer.setData('text/plain', a.name);
    e.dataTransfer.effectAllowed = 'copy';
    row.classList.add('drag-src');
  });
  document.addEventListener('dragend', e => { e.target.closest?.('.row')?.classList.remove('drag-src'); clearDrop(); });
  grid.addEventListener('dragover', e => {
    if (!hasItem(e) || !editable()) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const el = e.target.closest('.pblock:not(.ghost)');
    if (el) { setDropHit(el); hideGhost(); return; }
    setDropHit(null);
    const start = dropStart(minuteAt(e.clientY));
    showGhost(start, start + 60, 'deep', 'New Deep work block');
  });
  grid.addEventListener('dragleave', e => { if (!grid.contains(e.relatedTarget)) clearDrop(); });
  grid.addEventListener('drop', e => {
    if (!hasItem(e) || !editable()) return;
    e.preventDefault();
    const a = SH.byId(e.dataTransfer.getData(ITEM_TYPE)), el = e.target.closest('.pblock:not(.ghost)'), m = minuteAt(e.clientY);
    clearDrop();
    if (!a) return;
    const entry = el && entryByRef(el.dataset.ref);
    if (entry) addWork(shown, entry, a);
    else newBlockWith(shown, dropStart(m), a);
  });

  // ---- the planner's buttons ----
  function newBlockAt(){
    const s = settings(), lo = s.day_start * 60, hi = s.day_end * 60;
    const want = isToday(shown) ? Math.ceil((minutesNow() + 1) / 60) * 60 : 9 * 60;
    const start = Math.max(lo, Math.min(hi - 60, want));
    openEditor(shown, null, {start, end: start + 60});
  }
  root.addEventListener('click', e => {
    const t = e.target;
    const step = t.closest('[data-pstep]');
    if (step) return setDate(addDays(shown, +step.dataset.pstep));
    if (t.closest('#planToday')) { scrolledFor = null; return setDate(todayIso()); }
    const day = t.closest('[data-pday]');   // a chip of the week strip shows its day
    if (day) { scrolledFor = null; return setDate(day.dataset.pday); }
    if (t.closest('#planWeek')) return afterCopy(openWeek);
    if (t.closest('#planAdd')) return afterCopy(newBlockAt);
    if (t.closest('[data-plan-retry]')) { loadFailed = false; render(); return load(shown); }
    const open = t.closest('.pb-open, [data-pedit]');
    if (open) {
      const entry = entryByRef(open.dataset.openRef || open.dataset.pedit);
      return entry && openDetails(entry, open.closest('.pblock') || open);
    }
    const due = t.closest('[data-plan-due]');
    // The drawer opens: the flag's or chip's preview goes, and stays away until it is left.
    if (due) quietTip('d:' + due.dataset.planDue);
    if (due) return SH.openDrawer(due.dataset.planDue, e.detail === 0);
    const back = t.closest('[data-pmeal-on]');
    if (back && editable()) {
      const m = back.dataset.pmealOn;
      const undo = record(`brought ${m} back ${onDay(shown)}`, shown, 'meal:' + m, () => editDay(shown, v => { holder(v, 'meal:' + m).off = false; }));
      SH.toast(`${MEAL_NAME[m]} is back ${onDay(shown)}`, undo);
      return refocus(refSel('meal:' + m));
    }
    // A repeating block skipped this day comes back (its skip goes; cleanDay drops what is left empty).
    const again = t.closest('[data-prepeat-on]');
    if (again && editable()) {
      const ref = 'repeat:' + again.dataset.prepeatOn, e = entryByRef(ref);
      const undo = record(`brought “${e?.title || 'the block'}” back ${onDay(shown)}`, shown, ref, () => {
        editDay(shown, v => { delete holder(v, ref).skip; });
      });
      SH.toast(`“${e?.title || 'The block'}” is back ${onDay(shown)}`, undo);
      return refocus(refSel(ref));
    }
  });
  // The drawer's Plan it.
  document.addEventListener('click', e => {
    const b = e.target.closest?.('[data-plan-it]');
    if (b) { e.preventDefault(); planIt(b.dataset.planIt); }
  });
  // Undo and redo wait while a block is being dragged.
  SH.holdUndo?.(() => !!drag);
  // The planner's keys, when not typing and nothing covers the planner: [ and ] for the day before
  // and after, T for today, B for a new block, W for the week's meals and repeats (each letter
  // presses its button, so a button that is off stays off). Esc puts a drag back.
  const PLAN_KEYS = ['[', ']', 't', 'b', 'w'];
  document.addEventListener('keydown', e => {
    if (drag && e.key === 'Escape') { e.preventDefault(); return endDrag(true); }
    if (det && e.key === 'Escape' && !card.matches(':modal') && !SH.drawerOpen()) { e.preventDefault(); return closeDetails(); }
    const k = String(e.key).toLowerCase();
    if (!PLAN_KEYS.includes(k) || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    if (SH.typingIn(document.activeElement) || document.querySelector('dialog[open]') || SH.drawerOpen()) return;
    if (SH.plannerState !== 'on' || !root.getClientRects().length) return;
    e.preventDefault();
    if (k === 't') { scrolledFor = null; return setDate(todayIso()); }
    if (k === 'b') return els.add.click();
    if (k === 'w') return els.week.click();
    setDate(addDays(shown, k === '[' ? -1 : 1));
  });

  // ---- the block editor ----
  const F = Object.fromEntries(['blockDialog', 'blockForm', 'bHeading', 'bKindField', 'bKind', 'bKindFixed', 'bTitleField', 'bTitle', 'bStart', 'bEnd',
    'bChanged', 'bChangedText', 'bUseWeek', 'bRepeatField', 'bRepeat', 'bCustom', 'bEvery', 'bFreq', 'bDays', 'bMonthly', 'bDates', 'bYearly', 'bMonths', 'bYearNth',
    'bNthRow', 'bNthWhich', 'bNthDay', 'bEndRow', 'bRepEnd', 'bRepUntil', 'bRepCountBox', 'bRepCount', 'bRepSummary',
    'bUnrepeat', 'bUnrepeatText', 'bSkipText', 'bEndText', 'bRemoveText',
    'bPlaceField', 'bPlace', 'bPlaceHint', 'bPlaceWeek', 'bItems', 'bNewItem', 'bPick', 'bPicker', 'bErr', 'bDelete', 'bCancel',
    'weekDialog', 'weekForm', 'wDays', 'wBlocks', 'wStart', 'wEnd', 'wErr', 'wCancel'].map(id => [id, document.getElementById(id)]));
  // The block being edited: {date, ref (null for a new one), kind, meal, repeat, series (it is kept
  // in the series), rule (its rule on this date), touched (its repeat was changed here), items, back}.
  let ed = null;

  function showErr(el, msg, focus){
    el.textContent = msg;
    el.hidden = !msg;
    focus?.focus();
    return false;
  }
  // init, for a new block: {start, end, items}.
  function openEditor(date, entry, init = {}){
    if (!editable() || !F.blockDialog) return;
    const e = entry || {ref: null, kind: 'deep', title: KIND_NAME.deep, start: init.start, end: init.end, items: init.items || []};
    const meal = e.kind === 'meal', wdN = wdName(date);
    // back: where focus goes when the editor closes (the block, once it is drawn anew).
    ed = {date, ref: e.ref, kind: e.kind, meal: e.meal, repeat: !!e.repeat, series: !!e.series, rule: e.repeat ? e.rule : null, touched: false,
      title: e.title, items: clone(e.items) || [], back: e.ref ? refSel(e.ref) : focusKey()};
    F.bHeading.textContent = !e.ref ? 'New block' : meal ? MEAL_NAME[e.meal] : 'Edit block';
    F.bKindField.hidden = meal;
    F.bKindFixed.hidden = !meal;
    F.bKind.value = meal ? 'deep' : e.kind;
    F.bTitleField.hidden = meal;
    // A title that is only the kind's name is left empty, so it follows the kind chosen.
    F.bTitle.value = meal || e.title === KIND_NAME[e.kind] ? '' : e.title;
    F.bTitle.placeholder = KIND_NAME[F.bKind.value];
    F.bStart.value = timeValue(e.start);
    F.bEnd.value = timeValue(e.end);
    F.bChanged.hidden = !e.changed;
    F.bChangedText.textContent = `Changed for ${thisDay(date)} only.`;
    F.bUseWeek.textContent = ed.series ? 'Use this time every time it repeats' : `Use this time every ${wdN}`;
    F.bRepeatField.hidden = meal;
    showRepeat(ed.rule, date);
    F.bUnrepeatText.textContent = ed.repeat ? `It ${repeatsText(ed.rule)}. Instead:` : '';
    F.bSkipText.textContent = `Only skip it ${thisDay(date)}`;
    F.bEndText.textContent = `Stop it from ${thisDay(date)} on, and keep the days before`;
    F.bRemoveText.textContent = ed.series ? 'Remove it from every day, the days before too' : `Remove it from every ${wdN}`;
    F.blockForm.querySelector('input[name="bUnrep"][value="skip"]').checked = true;
    F.bPlaceField.hidden = !meal;
    F.bPlace.value = meal ? e.place : '';
    F.bPlaceHint.textContent = `For ${thisDay(date)} only.`;
    F.bPlaceWeek.textContent = `Change it for every ${wdN}`;
    F.bDelete.hidden = !e.ref;
    F.bDelete.textContent = removeLabel(e, date);
    F.bNewItem.value = '';
    togglePicker(false);
    showErr(F.bErr, '');
    edItems();
    F.blockDialog.showModal();
    (!e.ref ? F.bKind : meal ? F.bPlace : F.bTitle).focus();
  }
  function edItems(){
    F.bItems.innerHTML = ed.items.map(it => `<li class="b-item${it.done ? ' done' : ''}">
        <label class="pin-check"><input type="checkbox" data-ed-done="${esc(it.id)}"${it.done ? ' checked' : ''}> <span class="txt"><span>${esc(it.text)}</span>${it.kind === 'work' && it.course ? `<small>${esc(it.course)}</small>` : ''}${listDone(it) ? '<small class="b-done">done</small>' : ''}</span></label>
        <button type="button" class="b-rm" data-ed-rm="${esc(it.id)}" aria-label="Remove ${esc(it.text)}" title="Remove">×</button></li>`).join('')
      || '<li class="b-none">Nothing yet. Add a to-do, pick from your list, or drag an assignment onto the block.</li>';
    SH.markEmoji?.(F.bItems);
    if (!F.bPicker.hidden) pickerList();
  }
  function togglePicker(on){
    F.bPicker.hidden = !on;
    F.bPick.setAttribute('aria-expanded', String(on));
    if (on) pickerList();
  }
  // Open assignments and tasks by due date, leaving out those already in the block.
  function pickerList(){
    const there = new Set(ed.items.filter(i => i.kind === 'work').map(i => i.ref));
    const list = openItems().filter(a => !there.has(a.id));
    F.bPicker.innerHTML = list.map(a => `<button type="button" class="b-pick" data-ed-pick="${esc(a.id)}">${SH.dot(a.course)}<span class="nm">${esc(a.name)}</span><span class="dd">${esc(a.course?.short || a.course?.name || '')} · ${esc(SH.fmtDue(a.due_at, false, a.all_day))}</span></button>`).join('')
      || '<p class="b-none" style="margin:0;padding:10px">No open assignments or tasks to add.</p>';
    SH.markEmoji?.(F.bPicker);
  }
  function addEdItem(item){
    if (ed.items.length >= LIMIT.items) return showErr(F.bErr, `A block holds at most ${LIMIT.items} things.`);
    ed.items.push(item);
    showErr(F.bErr, '');
    edItems();
    return true;
  }

  // ---- the editor's repeat ----
  // Repeat is a menu of the usual choices for this date (every day, every week on its weekday,
  // every 2 weeks, every month on its date, every year) and Custom, which opens the rest: every N
  // days, weeks on chosen weekdays, months on chosen dates or "on the" nth day, years in chosen
  // months; and, for any of them, when it ends. The pills and the menus' options are made once.
  const pill = (name, value, text, label) => `<label class="b-pill" title="${label}"><input type="checkbox" name="${name}" value="${value}" aria-label="${label}"><span aria-hidden="true">${text}</span></label>`;
  if (F.bDays) {
    F.bDays.innerHTML = WD.map((d, i) => pill('bDay', d, WD_NAME[i][0], WD_NAME[i])).join('');
    F.bDates.innerHTML = DATES.map(d => pill('bDate', d, d, 'The ' + nth(d))).join('');
    F.bMonths.innerHTML = MONTHS.map(m => pill('bMonth', m, MONTH_NAME[m - 1].slice(0, 3), MONTH_NAME[m - 1])).join('');
    F.bNthWhich.innerHTML = NTH_WHICH.map(w => `<option value="${w}">${w === -1 ? 'last' : ORDINAL[w - 1]}</option>`).join('');
    F.bNthDay.innerHTML = NTH_DAYS.map(d => `<option value="${d}">${NTH_NAME[d] || WD_NAME[WD.indexOf(d)]}</option>`).join('');
  }
  const ticked = box => [...box.querySelectorAll('input:checked')].map(i => i.value);
  const tick = (box, values) => { for (const i of box.querySelectorAll('input')) i.checked = values.map(String).includes(i.value); };
  const monthBy = () => F.blockForm.querySelector('input[name="bMonthBy"]:checked')?.value || 'each';
  // The menu's usual choices for a date, as rules starting on it.
  function usualRule(choice, date){
    const [, m, d] = date.split('-').map(Number), base = {from: date, every: choice === '2weeks' ? 2 : 1};
    if (choice === 'day') return {...base, freq: 'day'};
    if (choice === 'week' || choice === '2weeks') return {...base, freq: 'week', days: [wdOf(date)]};
    if (choice === 'month') return {...base, freq: 'month', dates: [d]};
    return {...base, freq: 'year', months: [m], dates: [d]};
  }
  // Which of the menu's choices a rule is on a date, when it is one of the usual ones.
  function usualChoice(rule, date){
    const open = {...rule, until: null, count: null};
    return ['day', 'week', '2weeks', 'month', 'year'].find(c => sameRule(open, usualRule(c, date))) || 'custom';
  }
  // The form shows a rule (null: Never) for a block on a date. Custom's fields start from the rule,
  // or from the date's own weekday, day of the month and month.
  function showRepeat(rule, date){
    const [, m, d] = date.split('-').map(Number);
    F.bRepeat.value = rule ? usualChoice(rule, date) : 'none';
    F.bEvery.value = rule?.every || 1;
    F.bFreq.value = rule?.freq || 'week';
    tick(F.bDays, rule?.days || [wdOf(date)]);
    tick(F.bDates, rule?.freq === 'month' && rule.dates || [d]);
    tick(F.bMonths, rule?.months || [m]);
    for (const i of F.blockForm.querySelectorAll('input[name="bMonthBy"]')) i.checked = i.value === (rule?.freq === 'month' && rule.nth ? 'nth' : 'each');
    F.bYearNth.checked = rule?.freq === 'year' && !!rule.nth;
    // "On the" starts as this date says it: the third Tuesday.
    F.bNthWhich.value = rule?.nth?.which ?? Math.min(5, Math.ceil(d / 7));
    F.bNthDay.value = rule?.nth?.day || wdOf(date);
    F.bRepEnd.value = !rule?.until ? 'never' : rule.count ? 'count' : 'date';
    F.bRepUntil.value = rule?.until || '';
    F.bRepUntil.min = date;
    F.bRepCount.value = rule?.count || 10;
    repeatShown();
  }
  // What of the repeat's fields shows for what is chosen, and the rule said in words.
  function repeatShown(){
    const choice = F.bRepeat.value, on = choice !== 'none', custom = choice === 'custom', freq = F.bFreq.value;
    F.bCustom.hidden = !custom;
    F.bDays.hidden = freq !== 'week';
    F.bMonthly.hidden = freq !== 'month';
    F.bYearly.hidden = freq !== 'year';
    const byNth = freq === 'month' ? monthBy() === 'nth' : freq === 'year' && F.bYearNth.checked;
    F.bNthRow.hidden = !byNth;
    F.bDates.classList.toggle('off', freq === 'month' && byNth);
    F.bEndRow.hidden = !on;
    F.bRepUntil.hidden = F.bRepEnd.value !== 'date';
    F.bRepCountBox.hidden = F.bRepEnd.value !== 'count';
    F.bUnrepeat.hidden = !(ed?.repeat && !on);
    // The rule in words under a custom repeat or one that ends; and what a change to a repeat means.
    const rule = on ? readRepeat(ed.date) : null, ok = rule && !rule.error;
    const changing = ok && ed.repeat && ed.touched && !sameRule(rule, ed.rule);
    const first = ok && firstOn([rule], ed.date);
    const words = !ok ? '' : [custom || rule.until || changing ? ruleText(rule) + '.' : '',
      first && first !== ed.date ? `First on ${shortDate(first)}.` : '',
      changing ? `From ${thisDay(ed.date)} on; the days before keep what they had.` : ''].filter(Boolean).join(' ');
    F.bRepSummary.textContent = words;
    F.bRepSummary.hidden = !words;
  }
  // The form's repeat as a rule starting on a date; null for Never; {error, focus} for one that
  // cannot be (no weekday chosen, an end before the start).
  function readRepeat(date){
    const choice = F.bRepeat.value;
    if (choice === 'none') return null;
    const [, , d] = date.split('-').map(Number);
    let r = choice === 'custom' ? {from: date, freq: F.bFreq.value, every: Number(F.bEvery.value)} : usualRule(choice, date);
    if (choice === 'custom') {
      if (!whole(r.every, 1, SERIES.every)) return {error: `“Every” takes a whole number from 1 to ${SERIES.every}.`, focus: F.bEvery};
      const byNth = r.freq === 'month' ? monthBy() === 'nth' : r.freq === 'year' && F.bYearNth.checked;
      if (r.freq === 'week') {
        r.days = ticked(F.bDays);
        if (!r.days.length) return {error: 'Pick at least one weekday.', focus: F.bDays.querySelector('input')};
      }
      if (r.freq === 'year') {
        r.months = ticked(F.bMonths).map(Number);
        if (!r.months.length) return {error: 'Pick at least one month.', focus: F.bMonths.querySelector('input')};
      }
      if (byNth) r.nth = {which: Number(F.bNthWhich.value), day: F.bNthDay.value};
      else if (r.freq === 'month') {
        r.dates = ticked(F.bDates).map(Number);
        if (!r.dates.length) return {error: 'Pick at least one day of the month.', focus: F.bDates.querySelector('input')};
      } else if (r.freq === 'year') r.dates = [d];   // a year's day of the month is this date's
    }
    if (F.bRepEnd.value === 'date') {
      if (!isDate(F.bRepUntil.value)) return {error: 'Give the last day it repeats.', focus: F.bRepUntil};
      if (F.bRepUntil.value < date) return {error: `It cannot end before ${shortDate(date)}.`, focus: F.bRepUntil};
      r.until = F.bRepUntil.value;
    } else if (F.bRepEnd.value === 'count') {
      const n = Number(F.bRepCount.value);
      if (!whole(n, 1, SERIES.count)) return {error: `“After” takes a whole number of times from 1 to ${SERIES.count}.`, focus: F.bRepCount};
      const last = nthTime(cleanRule(r), n);
      if (!last) return {error: 'That many times runs further ahead than the planner goes.', focus: F.bRepCount};
      Object.assign(r, {until: last, count: n});
    }
    r = cleanRule(r);
    return r || {error: 'That repeat cannot be saved. Check its days.', focus: F.bRepeat};
  }
  // "From this day on" for a repeating block: its rules are cut to end the day before `date` (one
  // that starts on it or later goes), then `rule` is added when one is given, and `patch` (its
  // kind and title) taken. A week's block moves to the series for it, with its id (so each date's
  // own changes to it stay where they are) and the rule it has had so far.
  function ruleFrom(series, id, date, rule, patch = {}){
    const last = addDays(date, -1);
    // (A rule left with no day at all, one that had not come up yet, goes too.)
    const cutBefore = rules => rules.filter(r => r.from < date).map(r => {
      if (r.until && r.until <= last) return r;
      const {count, ...rest} = r;   // cut short, it no longer runs its count of times
      return {...rest, until: last};
    }).filter(r => ruleDates(r, r.from, 1).length);
    if (series) return editSeries(v => {
      const b = v.blocks.find(x => x.id === id);
      if (!b) return false;
      Object.assign(b, patch, {rules: [...cutBefore(b.rules), ...(rule ? [rule] : [])]});
    });
    const wd = wdOf(date), wb = weekOf(wd).blocks.find(b => b.id === id);
    if (!wb) return false;
    editWeek(wd, w => { w.blocks = w.blocks.filter(b => b.id !== id); });
    return editSeries(v => { v.blocks.push({...wb, ...patch, rules: [...cutBefore([weekRule(wd)]), ...(rule ? [rule] : [])]}); });
  }

  // Saves the editor; false when something must be fixed first.
  function saveEditor(){
    // A to-do typed and not entered is kept: on a phone Save is the button in sight and return a
    // small key, and the block would be saved without it with nothing said.
    const typed = cut(F.bNewItem.value, LIMIT.text);
    if (typed) {
      if (!addEdItem({id: newId(), kind: 'own', text: typed, done: false})) return false;
      F.bNewItem.value = '';
    }
    const start = readTime(F.bStart, false), end = readTime(F.bEnd, true);
    const bad = spanError(start, end);
    if (bad) return showErr(F.bErr, bad, F.bEnd);
    const {date, ref, items} = ed, wd = wdOf(date), wdN = wdName(date), day = plan.days[date] || {};
    const times = {start: toTime(start), end: toTime(end)};
    // The entry as it was, for the name of the undo's step (changeLabel).
    const old = ref && entriesOn(date).find(e => e.ref === ref) || ed;
    if (ed.kind === 'meal') {
      const place = cut(F.bPlace.value, LIMIT.place);
      record(changeLabel(old, {start, end, place, items}), date, ref, () => editDay(date, v => { Object.assign(holder(v, ref), times, {place, items}); }));
      return closeEditor(refSel(ref));
    }
    const type = F.bKind.value, title = cut(F.bTitle.value, LIMIT.title) || KIND_NAME[type];
    const asked = readRepeat(date);
    if (asked?.error) return showErr(F.bErr, asked.error, asked.focus);
    // A repeat stays as it was unless its fields were changed here and now say something else.
    const was = ed.repeat ? ed.rule : null;
    const rule = asked && was && (!ed.touched || sameRule(asked, was)) ? was : asked;
    const repeat = !!rule, changed = repeat && rule !== was;
    const edited = changeLabel(old, {title, kind: type, start, end, items});
    let back = refSel(ref);
    const seriesFull = () => seriesBlocks().length >= SERIES.blocks && showErr(F.bErr, `There are already ${SERIES.blocks} repeating blocks. Remove one under Week… first.`) === false;
    const dayFull = () => (day.blocks || []).length >= LIMIT.blocks && showErr(F.bErr, `This day already has ${LIMIT.blocks} blocks of its own.`) === false;
    // A repeat set or changed here starts on this date: the first day it falls on, and whether
    // that is this one. What is to get done here needs the block to be here.
    let first = date;
    if (changed) {
      first = firstOn([rule], date);
      if (!first) return showErr(F.bErr, 'That repeat never comes up. Check its days and when it ends.', F.bRepeat);
      if (first !== date && items.length)
        return showErr(F.bErr, `${shortDate(date)} is not one of the days it would repeat on, so the things to get done here would have no block. Include this day, or remove them.`, F.bRepeat);
    }
    const here = first === date;
    const said = () => ruleText(rule).replace(/^E/, 'e') + (here ? '' : `, starting ${shortDate(first)}`);
    if (!ref) {
      const id = newId();
      if (repeat) {
        if (seriesFull()) return false;
        // The series first: the date's items for it are kept only once the block is in it.
        const undo = record(`added “${title}” ${said()}, ${range(start, end)}`, date, 'repeat:' + id, () => {
          editSeries(v => { v.blocks.push({id, type, title, ...times, rules: [rule]}); });
          if (items.length) editDay(date, v => { (v.repeats ||= {})[id] = {items}; });
        });
        if (!here) SH.toast(`“${title}” repeats ${said()}`, undo);
        back = refSel('repeat:' + id);
      } else {
        if (dayFull()) return false;
        record(`added “${title}”, ${range(start, end)}`, date, 'block:' + id, () => editDay(date, v => { (v.blocks ||= []).push({id, type, title, ...times, items}); }));
        back = refSel('block:' + id);
      }
    } else if (ref.startsWith('block:')) {
      const id = ref.slice(6);
      if (repeat) {
        // Setting a repeat moves a one-off block into the series, keeping this date's items.
        if (seriesFull()) return false;
        const undo = record(`made “${title}” repeat ${said()}`, date, 'repeat:' + id, () => {
          editSeries(v => { v.blocks.push({id, type, title, ...times, rules: [rule]}); });
          editDay(date, v => {
            v.blocks = (v.blocks || []).filter(b => b.id !== id);
            if (items.length) (v.repeats ||= {})[id] = {items};
          });
        });
        SH.toast(`“${title}” repeats ${said()} now`, undo);
        back = here ? refSel('repeat:' + id) : neighbourSel(ref);
      } else {
        record(edited, date, ref, () => editDay(date, v => { const b = holder(v, ref); if (!b) return false; Object.assign(b, {type, title, ...times, items}); }));
      }
    } else {
      const id = ref.slice(7), series = ed.series;
      // Where its kind, title and usual time are kept: the series, or its weekday.
      const base = (series ? seriesBlocks() : weekOf(wd).blocks).find(b => b.id === id);
      const how = repeat ? '' : F.blockForm.querySelector('input[name="bUnrep"]:checked')?.value || 'skip';
      // A week's block moves to the series when its repeat changes or ends.
      if (!series && (changed || how === 'end') && seriesFull()) return false;
      if (!repeat) {
        back = neighbourSel(ref);
        if (how === 'remove') {
          const undo = record(series ? `removed “${title}” from every day` : `removed “${title}” from every ${wdN}`, date, ref, () => {
            if (series) editSeries(v => { v.blocks = v.blocks.filter(b => b.id !== id); });
            else editWeek(wd, w => { w.blocks = w.blocks.filter(b => b.id !== id); });
            editDay(date, () => {});  // drops this date's changes to it
          });
          SH.toast(series ? `Removed “${title}” from every day` : `Removed “${title}” from every ${wdN}`, undo);
        } else if (how === 'end') {
          const from = isToday(date) ? 'today' : shortDate(date);
          const undo = record(`stopped “${title}” from ${from} on`, date, ref, () => {
            ruleFrom(series, id, date, null);
            editDay(date, v => { if (v.repeats) delete v.repeats[id]; });
          });
          SH.toast(`Stopped “${title}” from ${from} on`, undo);
        } else {
          const undo = record(`skipped “${title}” ${onDay(date)}`, date, ref, () => editDay(date, v => { Object.assign(holder(v, ref), {skip: true, items}); }));
          SH.toast(`Skipped “${title}” ${onDay(date)}`, undo);
        }
      } else if (changed) {
        // The new repeat holds from this date on; the days before keep the old one.
        const undo = record(`changed “${title}” to repeat ${said()}`, date, ref, () => {
          ruleFrom(series, id, date, rule, {type, title});
          editDay(date, v => {
            if (here) Object.assign(holder(v, ref), times, {items});
            else if (v.repeats) delete v.repeats[id];
          });
        });
        SH.toast(`“${title}” repeats ${said()} now`, undo);
        if (!here) back = neighbourSel(ref);
      } else {
        // The kind and title belong to the repeat; the time set here and the items, to this date.
        record(edited, date, ref, () => {
          if (base && (base.type !== type || base.title !== title)) {
            if (series) editSeries(v => { Object.assign(v.blocks.find(b => b.id === id), {type, title}); });
            else editWeek(wd, w => { Object.assign(w.blocks.find(b => b.id === id), {type, title}); });
          }
          editDay(date, v => { Object.assign(holder(v, ref), times, {items}); });
        });
      }
    }
    return closeEditor(back);
  }
  // Closes the editor with focus on back (the block saved, drawn anew), not left on <body>: the
  // dialog would give it back to the block's old button, which the save's redraw replaced.
  function closeEditor(back){
    ed.back = back;
    F.blockDialog.close();
    refocus(back);
    return true;
  }
  // Delete for a one-off block, skip this date for a repeating one, "No lunch today" for a meal; each
  // with the toast's Undo. From the editor or the details.
  const removeLabel = (e, date) => e.kind === 'meal' ? `No ${e.meal} ${thisDay(date)}` : e.repeat ? `Skip ${thisDay(date)}` : 'Delete';
  function removeEntry(date, e){
    // Undo puts the block back and focus on it (the toast's button goes with the toast): travelPlan.
    const {ref} = e, name = e.kind === 'meal' ? MEAL_NAME[e.meal] : e.title;
    if (ref.startsWith('block:')) {
      const undo = record(`deleted “${name}”`, date, ref, () => editDay(date, v => { v.blocks = (v.blocks || []).filter(b => 'block:' + b.id !== ref); }));
      SH.toast(`Deleted “${name}”`, undo);
    } else if (ref.startsWith('repeat:')) {
      const undo = record(`skipped “${name}” ${onDay(date)}`, date, ref, () => editDay(date, v => { holder(v, ref).skip = true; }));
      SH.toast(`Skipped “${name}” ${onDay(date)}`, undo);
    } else {
      const undo = record(`skipped ${e.meal} ${onDay(date)}`, date, ref, () => editDay(date, v => { holder(v, ref).off = true; }));
      SH.toast(`No ${e.meal} ${onDay(date)}`, undo);
    }
  }
  function deleteFromEditor(){
    const back = neighbourSel(ed.ref);
    removeEntry(ed.date, ed);
    closeEditor(back);
  }
  // "Use this time every Sunday": the time in the editor goes into the week, and this date's own
  // time goes, at once.
  function useForWeek(){
    const start = readTime(F.bStart, false), end = readTime(F.bEnd, true);
    const bad = spanError(start, end);
    if (bad) return showErr(F.bErr, bad, F.bEnd);
    setEvery(ed.date, ed, start, end);
    // The button goes with the note: focus stays in the dialog, on the start time.
    F.bChanged.hidden = true;
    F.bStart.focus();
    showErr(F.bErr, '');
  }
  if (F.blockDialog) {
    F.blockForm.addEventListener('submit', e => { e.preventDefault(); saveEditor(); });
    F.bCancel.onclick = () => F.blockDialog.close();
    F.blockDialog.addEventListener('click', e => { if (e.target === F.blockDialog) F.blockDialog.close(); });
    // However it closed, focus is not left on <body> (a redraw meanwhile may have replaced the block):
    // focus still in the closed dialog falls to <body> once the page is next drawn.
    F.blockDialog.addEventListener('close', () => { if (focusLost() || F.blockDialog.contains(document.activeElement)) refocus(ed?.back); });
    F.bDelete.onclick = deleteFromEditor;
    F.bUseWeek.onclick = useForWeek;
    F.bKind.onchange = () => { F.bTitle.placeholder = KIND_NAME[F.bKind.value]; };
    // Any change to the repeat's fields: what shows follows, and the repeat counts as changed here.
    const repeatChanged = e => {
      ed.touched = true;
      // A day of the month ticked means "each of these days", whichever was chosen.
      if (e.target.name === 'bDate') F.blockForm.querySelector('input[name="bMonthBy"][value="each"]').checked = true;
      showErr(F.bErr, '');
      repeatShown();
    };
    F.bRepeatField.addEventListener('change', repeatChanged);
    F.bRepeatField.addEventListener('input', e => { if (e.target.matches('input[type=number], input[type=date]')) repeatChanged(e); });
    F.bPlaceWeek.onclick = () => { const m = ed.meal, wd = wdOf(ed.date); if (saveEditor()) openWeek(`wk-${wd}-${m}-place`); };
    F.bPick.onclick = () => togglePicker(F.bPicker.hidden);
    F.bNewItem.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      const text = cut(F.bNewItem.value, LIMIT.text);
      if (text && addEdItem({id: newId(), kind: 'own', text, done: false})) F.bNewItem.value = '';
    });
    F.blockDialog.addEventListener('click', e => {
      const rm = e.target.closest('[data-ed-rm]');
      if (rm) {
        const at = ed.items.findIndex(i => i.id === rm.dataset.edRm);
        ed.items.splice(at, 1);
        edItems();
        // Focus stays in the list: on the next item's remove button, else the to-do input.
        (F.bItems.querySelectorAll('[data-ed-rm]')[at] || F.bItems.querySelector('[data-ed-rm]:last-of-type') || F.bNewItem).focus();
        return;
      }
      const pick = e.target.closest('[data-ed-pick]');
      if (pick) {
        const a = SH.byId(pick.dataset.edPick), next = pick.nextElementSibling?.dataset.edPick;
        if (a && addEdItem(workItem(a))) (next && F.bPicker.querySelector(`[data-ed-pick="${CSS.escape(next)}"]`) || F.bPick).focus();
      }
    });
    F.bItems.addEventListener('change', e => {
      const box = e.target.closest('[data-ed-done]'), it = box && ed.items.find(i => i.id === box.dataset.edDone);
      if (!it) return;
      it.done = box.checked;
      box.closest('.b-item').classList.toggle('done', it.done);
    });
  }

  // ---- a block's details ----
  // Clicking a block (or its chip in the strip) shows what it holds: a card beside it on wide screens,
  // a bottom sheet on narrow ones. Edit opens the block editor. Esc and a click outside close it, and
  // focus goes back to the block.
  const card = document.getElementById('planDetail');
  const SHEET = matchMedia('(max-width: 780px)');
  let det = null;                // {ref, back: the selector of the block's button or chip}
  let closedAt = null;           // {ref, t}: a click outside closed it, so the same click does not reopen it

  // ---- what the details say ----
  // A block's facts (its kind, title, time and length, a meal's place, what is particular to the day,
  // and its items, each with its tick and, for work, its course, due date and status) are written by
  // one function for the details card and for the preview shown while the pointer rests on the block
  // ("a preview on hover"), so the two never drift apart. The preview is only read: its ticks are
  // drawn rather than boxes to press, it has no Open, and it lists at most TIP_ITEMS items.
  const TIP_ITEMS = 6;
  // A work item's assignment as the list has it: "Done", "Overdue", "Due today", "Due in 2 days".
  function workStatus(a){
    if (SH.isDone(a)) return ['Done', 'good'];
    if (!a.due_at) return ['No due date', ''];
    const due = new Date(a.due_at), today = fromIso(todayIso());
    const days = Math.round((new Date(due.getFullYear(), due.getMonth(), due.getDate()) - today) / 864e5);
    if (days < 0 || (!a.all_day && due < new Date())) return ['Overdue', 'bad'];
    return [days === 0 ? 'Due today' : days === 1 ? 'Due tomorrow' : `Due in ${days} days`, days <= 1 ? 'warn' : ''];
  }
  // An assignment or task in a line: its course, when it is due and how it stands in the list. For a
  // work item in a block's details, and for the preview of a flag or chip of something due.
  function workLine(a, course = ''){
    const [st, cls] = workStatus(a);
    return `${SH.dot(a.course)}<span>${esc(a.course?.name || a.course?.short || course)}</span>`
      + `<span>${a.due_at ? 'Due ' + esc(SH.fmtDue(a.due_at, true, a.all_day)) : 'No due date'}</span>`
      // With no due date and not done, the status would only say "No due date" again.
      + (st === 'No due date' ? '' : `<span class="pd-st ${cls}">${esc(st)}</span>`);
  }
  function detailItem(it, can, preview){
    const a = it.kind === 'work' ? SH.byId(it.ref) : null;
    let work = '';
    if (it.kind === 'work') {
      if (a) {
        work = `<div class="pd-work">${workLine(a, it.course)}`
          + (preview ? '' : `<button type="button" class="linkish" data-pd-open="${esc(a.id)}" aria-label="Open ${esc(a.name)}">Open</button>`) + '</div>';
      } else {
        work = `<div class="pd-work">${it.course ? `<span>${esc(it.course)}</span>` : ''}<span>No longer in your list</span></div>`;
      }
    }
    const text = `<span class="pd-text">${esc(a ? a.name : it.text)}</span>`;
    // The preview takes no press: the tick is drawn, and named for a screen reader.
    const check = preview ? `<div class="pd-check"><span class="pd-tick${it.done ? ' on' : ''}" role="img" aria-label="${it.done ? 'Done' : 'To do'}"></span>${text}</div>`
      : `<label class="pd-check"><input type="checkbox" data-pd-item="${esc(it.id)}"${it.done ? ' checked' : ''}${can ? '' : ' disabled'}>${text}</label>`;
    return `<li class="pd-item${it.done ? ' done' : ''}">${check}${work}</li>`;
  }
  function detailsHtml(e, preview){
    const meal = e.kind === 'meal', wdN = wdName(shown), can = editable();
    const notes = [];
    if (e.repeat) notes.push('R' + repeatsText(e.rule).slice(1));
    if (e.changed) notes.push(`${e.repeat ? 'changed' : 'Changed'} for ${thisDay(shown)} only`);
    else if (meal && e.placeChanged) notes.push(`Place changed for ${thisDay(shown)} only`);
    else if (meal) notes.push(`Same every ${wdN}`);
    const s = settings();
    const lo = s.day_start * 60, hi = s.day_end * 60;
    if (e.end <= lo || e.start >= hi) notes.push('Outside the hours shown');
    else if (e.start < lo || e.end > hi) notes.push('Runs past the hours shown');
    const listed = preview ? e.items.slice(0, TIP_ITEMS) : e.items, rest = e.items.length - listed.length;
    const items = listed.map(it => detailItem(it, can, preview)).join('') + (rest ? `<li class="pd-rest">+${rest} more</li>` : '');
    // The card's title and list are named by id (aria-labelledby); the preview is a second copy of
    // them on the page, so it carries no ids. A block holding nothing says so only on the card,
    // where Edit is at hand.
    return `<div class="pd-kind k-${e.kind}"><i aria-hidden="true"></i>${meal ? 'Meal' : KIND_NAME[e.kind]}</div>
      <h3${preview ? '' : ' id="pdTitle"'}>${esc(e.title)}</h3>
      <p class="pd-line pd-time">${esc(range(e.start, e.end))} · ${esc(duration(e.end - e.start))}</p>
      ${meal ? `<p class="pd-line">${e.place ? 'At ' + esc(e.place) : 'No place set'}</p>` : ''}
      ${notes.length ? `<p class="pd-line pd-note">${esc(notes.join(' · '))}</p>` : ''}
      ${preview && !items ? '' : `<div class="pd-sec"${preview ? '' : ' id="pdItems"'}>Things to get done</div>`}
      ${items ? `<ul class="pd-items"${preview ? '' : ' aria-labelledby="pdItems"'}>${items}</ul>` : preview ? '' : '<p class="pd-none">Nothing yet. Edit the block to add a to-do or something from your list.</p>'}`;
  }
  // What the preview says of something due (a flag on the timeline, a chip in the strip): its name,
  // the line a work item has in a block's details, and a task's notes.
  function dueHtml(a){
    return `<h3>${esc(a.name)}</h3>
      <div class="pd-work">${workLine(a)}</div>
      ${a.is_task && a.notes ? `<p class="pd-line pd-notes">${esc(a.notes)}</p>` : ''}`;
  }

  // ---- the details card ----
  function fillDetails(e){
    const can = editable();
    // Keeps the focused control across a redraw (a box ticked here redraws the planner and the card).
    const el = document.activeElement, keep = card.contains(el) && el !== card
      ? ['data-pd-item', 'data-pd-open', 'data-pd-edit', 'data-pd-del', 'data-pd-close'].find(k => el.hasAttribute(k)) : null;
    const keepSel = keep && `[${keep}="${CSS.escape(el.getAttribute(keep))}"]`;
    card.className = 'pdetail' + (SHEET.matches ? ' sheet' : '');
    card.innerHTML = `<button type="button" class="close" data-pd-close="x" aria-label="Close">×</button>
      ${detailsHtml(e, false)}
      <div class="pd-buttons">
        <button type="button" class="btn small danger" data-pd-del="1"${can ? '' : ' disabled'}>${esc(removeLabel(e, shown))}</button><span class="grow"></span>
        <button type="button" class="btn small" data-pd-close="1">Close</button>
        <button type="button" class="btn small primary" data-pd-edit="1"${can ? '' : ' disabled'}>Edit</button>
      </div>`;
    SH.markEmoji?.(card);
    if (keepSel) card.querySelector(keepSel)?.focus();
  }
  // Beside the block where there is room (left of it first: the planner is on the right), else
  // under or over it, always wholly on screen. On a narrow screen, a sheet at the bottom (CSS).
  function placeDetails(anchor){
    card.style.left = card.style.top = '';
    if (SHEET.matches || !anchor?.isConnected) return;
    const r = anchor.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = window.innerHeight, m = 8, gap = 8;
    const w = card.offsetWidth, h = card.offsetHeight, clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    let left, top;
    if (r.left - gap - w >= m) left = r.left - gap - w;
    else if (r.right + gap + w <= vw - m) left = r.right + gap;
    if (left != null) top = clamp(r.top, m, vh - m - h);
    else {
      left = clamp(r.left, m, vw - m - w);
      top = r.bottom + gap + h <= vh - m ? r.bottom + gap : r.top - gap - h >= m ? r.top - gap - h : clamp(vh - m - h, m, vh);
    }
    card.style.left = Math.round(left) + 'px';
    card.style.top = Math.round(top) + 'px';
  }
  // The block whose details are open is outlined.
  const markShown = () => grid.querySelectorAll('.pblock[data-ref]').forEach(el => el.classList.toggle('shown', det?.ref === el.dataset.ref));
  const anchorOf = () => det && root.querySelector(det.back)?.closest('.pblock, .pchip');
  function openDetails(entry, anchor){
    if (!card) return openEditor(shown, entry);
    if (closedAt?.ref === entry.ref && performance.now() - closedAt.t < 400) { closedAt = null; return; }
    if (det) closeDetails(false);
    quietTip('b:' + entry.ref);
    const chip = anchor?.matches?.('.pchip');
    det = {ref: entry.ref, back: chip ? `[data-pedit="${CSS.escape(entry.ref)}"]` : `[data-open-ref="${CSS.escape(entry.ref)}"]`};
    fillDetails(entry);
    markShown();
    if (SHEET.matches) card.showModal(); else card.show();
    placeDetails(anchor);
    card.focus();
  }
  function closeDetails(restore = true){
    if (!det) return;
    const back = det.back;
    det = null;
    markShown();
    if (card.open) card.close();
    if (restore) root.querySelector(back)?.focus();
  }
  // Called after every render: the card follows the plan (an item ticked, the block moved or gone).
  function syncDetails(){
    if (!det) return;
    const e = entryByRef(det.ref);
    if (!e || e.off || e.skip) return closeDetails(false);
    fillDetails(e);
    placeDetails(anchorOf());
  }
  if (card) {
    card.tabIndex = -1;
    // The sheet's Esc, and a click on its backdrop.
    card.addEventListener('cancel', e => { e.preventDefault(); closeDetails(); });
    card.addEventListener('click', e => {
      const t = e.target;
      if (t === card) {
        // The click that follows the tap which opened the sheet lands on its backdrop (a tap holds no
        // pointer capture): it does not close it again.
        if (performance.now() <= suppressUntil) { suppressUntil = 0; return; }
        const r = card.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeDetails();
        return;
      }
      if (t.closest('[data-pd-close]')) return closeDetails();
      const entry = det && entryByRef(det.ref);
      if (!entry) return;
      if (t.closest('[data-pd-edit]')) { closeDetails(); return openEditor(shown, entry); }
      if (t.closest('[data-pd-del]')) {
        // Focus goes on to the next block, as this one goes.
        const back = neighbourSel(entry.ref);
        closeDetails(false);
        removeEntry(shown, entry);
        return refocus(back);
      }
      const open = t.closest('[data-pd-open]');
      if (open) {
        // The drawer's focus goes back to the block when it closes.
        closeDetails();
        SH.openDrawer(open.dataset.pdOpen, e.detail === 0);
      }
    });
    card.addEventListener('change', e => {
      const box = e.target.closest('[data-pd-item]');
      if (!box || !det || !editable()) return;
      tickItem(det.ref, box.dataset.pdItem, box.checked);
    });
    // A press anywhere outside the card closes it (on the block it came from too, which then stays
    // closed rather than opening again on release).
    document.addEventListener('pointerdown', e => {
      if (!det || card.matches(':modal') || card.contains(e.target)) return;
      const hit = e.target.closest?.('[data-ref], [data-pedit]'), ref = hit && (hit.dataset.ref || hit.dataset.pedit);
      closedAt = {ref: ref === det.ref ? ref : null, t: performance.now()};
      closeDetails(false);
    }, true);
    // The card beside a block is not modal: focus moving out of it (Tab, the drawer, another dialog)
    // closes it, so it never floats over what has focus.
    document.addEventListener('focusin', e => {
      if (det && !card.matches(':modal') && !card.contains(e.target)) closeDetails(false);
    });
    // It stays beside the block when the page or a timeline too short for the day scrolls.
    const follow = () => { if (det) placeDetails(anchorOf()); };
    window.addEventListener('resize', follow);
    window.addEventListener('scroll', follow, true);
    SHEET.addEventListener?.('change', () => closeDetails(false));
  }

  // ---- a preview on hover ----
  // A mouse, trackpad or pen pointer resting for a moment on a block, on a flag of something due or
  // on their chips in the strip shows its details beside it; so does the keyboard's focus, when Tab
  // brings it onto one.
  // The preview says what the details card says (detailsHtml, dueHtml) and is only read: it takes no
  // pointer and no focus, and a click still opens the card. It goes at once on a press (so making,
  // moving, resizing and dragging in go on as before), on a scroll, on Esc and when a dialog or the
  // drawer opens, and a moment after the pointer or the focus has left. A touch never shows it.
  // One element (#planTip, role="tooltip"), one timer, and listeners on the planner and the page
  // only: blocks are drawn anew often, so nothing is kept on a block but its data-tip, "b:" and the
  // block's ref or "d:" and the assignment's id.
  const tipEl = document.getElementById('planTip');
  const HOVER_MS = 350;          // the pointer rests this long before the preview shows
  const LEAVE_MS = 120;          // and the preview stays this long once it has left
  const TIP_GAP = 8;             // px between the preview and its block
  const TIP_EDGE = 8;            // px kept between the preview and the window's edges
  const TIP_MIN = 96;            // with less room than this on every side, no preview
  let tip = null;                // the preview shown: {key, by: 'pointer' or 'focus'}
  let aim = null;                // the one to show when the wait is over: {key, by}
  let tipTimer = 0;              // the one timer: the wait before it shows, or before it goes
  let quiet = null;              // a key pressed, opened or sent away with Esc: no preview until it is left
  let at = null;                 // where the pointer last moved: {key, x, y}
  let tabbed = false;            // Tab was the last key down, and no focus has moved since: the next is the keyboard's

  // Where the preview goes: beside the block's box r (left of it first: the planner is on the
  // right), else under or over it; always wholly in the window (vw by vh) and never over the block.
  // w and h are the preview's size. A flag (under) has its preview under or over it first, their
  // right edges in line: a flag grows to the left to show its name while pointed at, and its preview
  // must be where that growth cannot reach. Where no side has room for all of it, it takes the side
  // with the most and is cut to that room (maxW, maxH); with next to no room anywhere, null.
  function tipPlace(r, w, h, vw, vh, under = false){
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const fullW = vw - 2 * TIP_EDGE, fullH = vh - 2 * TIP_EDGE;
    // The room on each side of the block, within the window (a block may lie partly outside it).
    const room = {left: Math.min(r.left - TIP_GAP, vw - TIP_EDGE) - TIP_EDGE, right: vw - TIP_EDGE - Math.max(r.right + TIP_GAP, TIP_EDGE),
      below: vh - TIP_EDGE - Math.max(r.bottom + TIP_GAP, TIP_EDGE), above: Math.min(r.top - TIP_GAP, vh - TIP_EDGE) - TIP_EDGE};
    const beside = s => s === 'left' || s === 'right';
    const sides = under ? ['below', 'above', 'left', 'right'] : ['left', 'right', 'below', 'above'];
    // The share of the preview a side would show: all of it (1) where it fits.
    const share = s => beside(s) ? Math.min(1, room[s] / w) * Math.min(1, fullH / h) : Math.min(1, room[s] / h) * Math.min(1, fullW / w);
    const side = sides.find(s => share(s) === 1) || sides.reduce((best, s) => share(s) > share(best) ? s : best);
    if (room[side] < Math.min(TIP_MIN, beside(side) ? w : h)) return null;
    const maxW = Math.floor(Math.min(w, beside(side) ? room[side] : fullW)), maxH = Math.floor(Math.min(h, beside(side) ? fullH : room[side]));
    // A block partly out of the window still has its preview wholly in it (which only takes it
    // further from the block).
    const left = clamp(side === 'left' ? r.left - TIP_GAP - maxW : side === 'right' ? r.right + TIP_GAP : under ? r.right - maxW : r.left, TIP_EDGE, vw - TIP_EDGE - maxW);
    const top = clamp(side === 'below' ? r.bottom + TIP_GAP : side === 'above' ? r.top - TIP_GAP - maxH : r.top, TIP_EDGE, vh - TIP_EDGE - maxH);
    return {side, left: Math.round(left), top: Math.round(top), maxW: maxW < w ? maxW : 0, maxH: maxH < h ? maxH : 0};
  }

  const tipAnchor = key => root.querySelector(`[data-tip="${CSS.escape(key)}"]`);
  // The control a block, flag or chip is used through: the one the preview describes.
  const tipButton = el => el.matches('button') ? el : el.querySelector('button');
  const tipKey = t => { const el = t?.closest?.('[data-tip]'); return el && root.contains(el) ? el.dataset.tip : null; };
  // No preview while a block is dragged or anything is open over the page.
  const tipBlocked = () => !tipEl || SH.plannerState !== 'on' || !plan || !!drag || SH.drawerOpen() || !!document.querySelector('dialog[open]');
  // Whether el is still what the focus is on, or what lies under where the pointer last moved.
  function tipHolds(el, by){
    if (by === 'focus') return document.activeElement === tipButton(el);
    const r = el.getBoundingClientRect();
    return !!at && at.x >= r.left - 1 && at.x <= r.right + 1 && at.y >= r.top - 1 && at.y <= r.bottom + 1;
  }
  function tipHtml(key){
    if (key.startsWith('b:')) {
      const e = entryByRef(key.slice(2));
      return e && !e.off && !e.skip ? detailsHtml(e, true) : '';
    }
    const a = SH.byId(key.slice(2));
    return a ? dueHtml(a) : '';
  }
  const undescribe = () => root.querySelector('[aria-describedby="planTip"]')?.removeAttribute('aria-describedby');
  function showTip(key, by){
    const el = tipBlocked() ? null : tipAnchor(key), html = el ? tipHtml(key) : '';
    if (!html) return hideTip();
    undescribe();
    tip = {key, by};
    tipEl.innerHTML = html;
    SH.markEmoji?.(tipEl);
    Object.assign(tipEl.style, {left: '', top: '', maxWidth: '', maxHeight: ''});
    tipEl.hidden = false;
    // Measured at its own size, then put in its place; cut narrower, it is measured once more.
    const box = el.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = window.innerHeight, under = el.matches('.pflag-wrap');
    let to = tipPlace(box, tipEl.offsetWidth, tipEl.offsetHeight, vw, vh, under);
    if (to?.maxW) {
      tipEl.style.maxWidth = to.maxW + 'px';
      to = tipPlace(box, tipEl.offsetWidth, tipEl.offsetHeight, vw, vh, under);
    }
    if (!to) return hideTip();
    Object.assign(tipEl.style, {left: to.left + 'px', top: to.top + 'px', maxHeight: to.maxH ? to.maxH + 'px' : ''});
    // For the page's CSS: the side it grows from, and whether its end is cut off (it fades there).
    Object.assign(tipEl.dataset, {side: to.side, cut: to.maxH ? '1' : ''});
    tipButton(el)?.setAttribute('aria-describedby', 'planTip');
  }
  // Gone at once, and nothing waiting to show.
  function hideTip(){
    clearTimeout(tipTimer);
    tipTimer = 0;
    aim = null;
    if (!tip) return;
    tip = null;
    undescribe();
    tipEl.hidden = true;
    tipEl.innerHTML = '';
  }
  // A block pressed or opened, or its preview sent away with Esc: none for it until it is left.
  function quietTip(key){
    quiet = key;
    hideTip();
  }
  // The pointer or the focus (by) has come onto the thing with this key, or onto nothing that has a
  // preview (null). The first preview waits HOVER_MS; while one shows, the next shows at once, and
  // the one left stays LEAVE_MS, so going from block to block reads them one after another.
  function rest(key, by){
    if (!key || key === quiet || tipBlocked()) {
      if (aim?.by === by) { clearTimeout(tipTimer); tipTimer = 0; aim = null; }
      if (tip?.by === by && !tipTimer) tipTimer = setTimeout(hideTip, LEAVE_MS);
      return;
    }
    clearTimeout(tipTimer);
    tipTimer = 0;
    aim = null;
    if (tip) {
      if (tip.key === key) tip.by = by; else showTip(key, by);
      return;
    }
    aim = {key, by};
    tipTimer = setTimeout(() => {
      tipTimer = 0;
      aim = null;
      // Only if it is still there, and still under the pointer or focused: the planner may have been
      // drawn anew meanwhile.
      const el = tipAnchor(key);
      if (el && tipHolds(el, by)) showTip(key, by);
    }, HOVER_MS);
  }
  // Called after every render: the preview follows the plan as the details card does (an item
  // ticked, a step undone), and goes when its block went or is no longer under the pointer or
  // focused. Still on it, a leave that was only the old block being taken away is forgotten.
  function syncTip(){
    if (!tip) return;
    const el = tipAnchor(tip.key);
    if (!el || !tipHolds(el, tip.by)) return hideTip();
    clearTimeout(tipTimer);
    tipTimer = 0;
    showTip(tip.key, tip.by);
  }
  if (tipEl) {
    // The pointer counts only when it moves, with no button down: a block drawn under a pointer
    // that lies still shows nothing, and neither does a drag.
    root.addEventListener('pointermove', e => {
      if (e.pointerType === 'touch' || e.buttons) return;
      const key = tipKey(e.target), was = at ? at.key : null;
      at = {key, x: e.clientX, y: e.clientY};
      if (key === was) return;
      if (key !== quiet) quiet = null;
      rest(key, 'pointer');
    });
    root.addEventListener('pointerleave', e => {
      if (e.pointerType === 'touch') return;
      at = quiet = null;
      rest(null, 'pointer');
    });
    // The keyboard's focus, on the block's, flag's or chip's own button, and only when Tab brought
    // it there. Focus the page itself puts on a block (after a redraw, a dialog or the drawer
    // closing, the window coming back to the front) brings no preview; but put back on the block
    // whose preview it already shows (the block was drawn anew), the preview stays.
    root.addEventListener('focusin', e => {
      const el = e.target.closest('[data-tip]'), on = el ? el.dataset.tip : null, own = !!el && tipButton(el) === e.target;
      if (on !== quiet) quiet = null;
      const back = own && tip?.key === on && tip.by === 'focus';
      rest(back || (own && tabbed) ? on : null, 'focus');
    });
    root.addEventListener('focusout', e => { if (!root.contains(e.relatedTarget)) rest(null, 'focus'); });
    // Any press, anywhere: the preview goes before a click, a drag or a touch begins.
    document.addEventListener('pointerdown', e => { tabbed = false; quietTip(tipKey(e.target)); }, true);
    document.addEventListener('keydown', e => {
      tabbed = e.key === 'Tab';
      if (e.key === 'Escape' && (tip || aim)) quietTip((tip || aim).key);
    }, true);
    // Focus going anywhere outside the planner: a dialog or the drawer opened, or the keyboard moved
    // on. (The planner's own focusin, above, has run by now: the Tab is used up.)
    document.addEventListener('focusin', e => {
      tabbed = false;
      if (tip && !root.contains(e.target)) hideTip();
    });
    // A scroll moves what is under the pointer (a block focused from the keyboard may scroll into
    // view first: its preview still comes). A window resized or left: gone.
    window.addEventListener('scroll', () => { at = null; if (aim?.by !== 'focus') hideTip(); }, true);
    window.addEventListener('resize', hideTip);
    window.addEventListener('blur', () => { at = null; tabbed = false; hideTip(); });
  }

  // ---- the weekly form ----
  let wk = null;   // {weeks: {sun: …}, removed: Set of "wd:id", back: where focus goes on close}
  function mealCell(wd, i, m){
    const v = wk.weeks[wd].meals[m], base = `wk-${wd}-${m}`, nm = `${WD_NAME[i]} ${m}`;
    return `<div class="wk-meal${v.off ? ' off' : ''}">
        <span class="wk-meal-name" aria-hidden="true">${MEAL_NAME[m]}</span>
        <div class="wk-line"><input class="wk-place" id="${base}-place" maxlength="120" placeholder="Place" aria-label="${nm} place" value="${esc(v.place)}">
          <label class="wk-off"><input type="checkbox" id="${base}-off"${v.off ? ' checked' : ''} aria-label="${nm} off"> Off</label></div>
        <div class="wk-line"><input type="time" step="300" id="${base}-start" aria-label="${nm} start" value="${timeValue(toMin(v.start))}"><span aria-hidden="true">–</span><input type="time" step="300" id="${base}-end" aria-label="${nm} end" value="${timeValue(toMin(v.end))}"></div>
      </div>`;
  }
  function weekBlocks(){
    const rows = [];
    WD.forEach((wd, i) => {
      for (const b of wk.weeks[wd].blocks) {
        const key = `${wd}:${b.id}`, gone = wk.removed.has(key);
        const what = b.title === KIND_NAME[b.type] ? b.title : `${b.title} (${KIND_NAME[b.type]})`;
        rows.push(`<li class="${gone ? 'removed' : ''}"><span>${WD_NAME[i]} · ${esc(what)} · ${esc(range(toMin(b.start), toMin(b.end)))}</span>`
          + `<button type="button" class="btn small" data-wk-rm="${esc(key)}" aria-label="${gone ? 'Keep' : 'Remove'} ${esc(what)} on ${WD_NAME[i]}s">${gone ? 'Keep' : 'Remove'}</button></li>`);
      }
    });
    // Then those that repeat by a rule, each with its rule now (or the last it had).
    for (const b of wk.series) {
      const key = `series:${b.id}`, gone = wk.removed.has(key);
      const what = b.title === KIND_NAME[b.type] ? b.title : `${b.title} (${KIND_NAME[b.type]})`;
      rows.push(`<li class="${gone ? 'removed' : ''}"><span>${esc(ruleText(b.rules[b.rules.length - 1]))} · ${esc(what)} · ${esc(range(toMin(b.start), toMin(b.end)))}</span>`
        + `<button type="button" class="btn small" data-wk-rm="${esc(key)}" aria-label="${gone ? 'Keep' : 'Remove'} ${esc(what)}, on every day it repeats">${gone ? 'Keep' : 'Remove'}</button></li>`);
    }
    F.wBlocks.innerHTML = rows.join('') || '<li class="b-none">None yet. Set Repeat on a block to add one.</li>';
    SH.markEmoji?.(F.wBlocks);
  }
  function openWeek(focusId){
    if (!editable() || !F.weekDialog) return;
    wk = {weeks: Object.fromEntries(WD.map(wd => [wd, clone(weekOf(wd))])), series: clone(seriesBlocks()), removed: new Set(), back: focusKey()};
    F.wDays.innerHTML = WD.map((wd, i) => `<div class="wk-row" role="group" aria-labelledby="wk-${wd}"><div class="wk-day" id="wk-${wd}">${WD_NAME[i]}</div>${MEALS.map(m => mealCell(wd, i, m)).join('')}</div>`).join('');
    weekBlocks();
    const s = settings();
    const opt = (h, sel) => `<option value="${h}"${h === sel ? ' selected' : ''}>${h === 0 || h === 24 ? '12 AM (midnight)' : h === 12 ? '12 PM (noon)' : hourLabel(h)}</option>`;
    F.wStart.innerHTML = Array.from({length: 24}, (_, h) => opt(h, s.day_start)).join('');
    F.wEnd.innerHTML = Array.from({length: 24}, (_, h) => opt(h + 1, s.day_end)).join('');
    showErr(F.wErr, '');
    F.weekDialog.showModal();
    (focusId && document.getElementById(focusId) || F.wDays.querySelector('input')).focus();
  }
  function saveWeek(){
    const next = {};
    for (const [i, wd] of WD.entries()) {
      const w = clone(wk.weeks[wd]);
      for (const m of MEALS) {
        const at = f => document.getElementById(`wk-${wd}-${m}-${f}`);
        const start = readTime(at('start'), false), end = readTime(at('end'), true), bad = spanError(start, end);
        if (bad) return showErr(F.wErr, `${WD_NAME[i]} ${m}: ${bad[0].toLowerCase()}${bad.slice(1)}`, at(start == null ? 'start' : 'end'));
        w.meals[m] = {start: toTime(start), end: toTime(end), place: cut(at('place').value, LIMIT.place), off: at('off').checked};
      }
      w.blocks = w.blocks.filter(b => !wk.removed.has(`${wd}:${b.id}`));
      next[wd] = cleanWeek(w);
    }
    const ds = +F.wStart.value, de = +F.wEnd.value;
    if (de - ds < 4) return showErr(F.wErr, 'The day must be at least 4 hours long.', F.wEnd);
    const keys = WD.filter(wd => JSON.stringify(next[wd]) !== JSON.stringify(cleanWeek(weekOf(wd)))).map(wd => 'week:' + wd);
    const s = settings(), hours = ds !== s.day_start || de !== s.day_end;
    // The blocks of the series removed here go from every day they repeat on.
    const gone = id => wk.removed.has('series:' + id), series = seriesBlocks().some(b => gone(b.id));
    F.weekDialog.close();
    if (!keys.length && !hours && !series) return;
    const undo = record(keys.length || series ? 'changed your week' : 'changed the hours shown', null, null, () => {
      if (series) editSeries(v => { v.blocks = v.blocks.filter(b => !gone(b.id)); });
      for (const k of keys) save(k, next[k.slice(5)]);
      if (hours) { save('settings', {day_start: ds, day_end: de}); scrolledFor = null; render(); }
    });
    SH.toast('Saved your week', undo);
  }
  if (F.weekDialog) {
    F.weekForm.addEventListener('submit', e => { e.preventDefault(); saveWeek(); });
    F.wCancel.onclick = () => F.weekDialog.close();
    F.weekDialog.addEventListener('close', () => { if (focusLost() || F.weekDialog.contains(document.activeElement)) refocus(wk?.back, els.week); });
    F.weekDialog.addEventListener('click', e => {
      if (e.target === F.weekDialog) return F.weekDialog.close();
      const rm = e.target.closest('[data-wk-rm]');
      if (!rm) return;
      const key = rm.dataset.wkRm;
      if (wk.removed.has(key)) wk.removed.delete(key); else wk.removed.add(key);
      weekBlocks();
      F.wBlocks.querySelector(`[data-wk-rm="${CSS.escape(key)}"]`)?.focus();
    });
    F.wDays.addEventListener('change', e => {
      if (e.target.matches('input[type=checkbox]')) e.target.closest('.wk-meal').classList.toggle('off', e.target.checked);
    });
  }

  // ---- starting ----
  // Only where the page saves through SchoolHub's own server (on the Mac or the public site): not on
  // the phone site, from disk, or read-only.
  SH.on('ready', () => {
    const m = SH.mode;
    if (m.PHONE || m.LOCAL_FILES || m.WRITE !== 'local') return SH.setPlanner('off');
    showKept();
    load(shown);
  });
  SH.on('render', render);
  SH.on('reload', () => { if (SH.plannerState === 'on') load(shown); });
})();
