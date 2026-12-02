// SchoolHub's dashboard. Loaded by dashboard.html, from a file rather than inline so the page runs
// under a Content-Security-Policy of script-src 'self'. data.js (the last sync) is asked for by the
// page too, without waiting for it: when it is here first the page starts from it, and otherwise
// from the copy kept from the last visit ("kept for the next visit", "starting"). The app bar
// (theme, app switch, the O key) is bar.js's, drawn before the first paint, and the day planner is
// planner.js's, loaded after this file (it uses window.SchoolHub, at the end).
//
// Every request to SchoolHub's own server uses a relative URL (api/marks, file?p=…), so the page
// works at http://localhost:8722/ and under a path prefix such as /school/ on a platform that
// forwards to it. Only the phone site's cloud API (/api/state/) is absolute.
let D = window.SCHOOL_DATA || null;                // the last sync: data.js, or until it comes the copy kept of it ("starting")
const $ = s => document.querySelector(s);
let LIVE = false;                                   // true once server.py answers: file opening, Sync now
// Reached from another device through a platform (platform.json says "remote": true): files and
// folders never open on the Mac's screen from here. Set together with LIVE.
let REMOTE = false;
// A public copy of a platform on the internet (platform.json says "public": true): it saves marks and
// tasks but has none of your files and runs no syncs. Like REMOTE, with files by name only (as on the
// phone site) and no Sync now: LIVE stays false.
let PUBLIC = false;
let WRITE = null;                                   // where ✓ marks and tasks save: 'local' (your Mac) or 'cloud' (phone site)
// Still asking where the page is (platform.json and api/marks, below): no read-only banner yet, so a
// slow first answer does not show one on a page that can save.
let PROBING = false;
// publish.py marks the phone site's page; only there is the first path segment its secret.
const PHONE = document.querySelector('meta[name="schoolhub-site"]')?.content === 'phone';
const SITE_KEY = PHONE ? location.pathname.split('/').filter(Boolean)[0] || '' : '';
const LOCAL_FILES = location.protocol === 'file:';  // opened straight off disk: file:// links work
const UNDO_MS = 6000;
const COURSE_COLORS = 10;                           // --course-1 … --course-10 in dashboard.html
const mem = {
  get(k, d){ try { const v = localStorage.getItem('sh:' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v){ try { localStorage.setItem('sh:' + k, JSON.stringify(v)); } catch {} },
};

// ---- kept for the next visit ----
// What the server last answered is kept in this browser (localStorage), so the next visit draws the
// page at once and asks quietly, where a load used to wait for each answer in turn: the last sync's
// data ('data', what data.js holds), the marks and tasks with where the page saves ('state'), and
// the planner's days ('plan', planner.js). A copy is only ever shown. Nothing is saved from one: a
// change made while one shows waits for the server's own answer (sending, below), and that answer
// takes the copy's place, on the page too where it differs. One copy per place: the kind of site
// (the phone site or a server) and the page's path. Each carries the time it was kept: older than
// KEPT_DAYS, longer than KEPT_MAX or not what it should hold, it is not used. Where the browser
// keeps nothing (a private window, a full disk) the page loads as it did before there were copies.
const KEPT = 'sh:kept:1:';                         // 1: the form of the copies. Another form, another number, and these are never read.
const KEPT_DAYS = 3;
const KEPT_MAX = {data: 1500000, state: 200000, plan: 200000};   // characters
const keptKey = what => `${KEPT}${what}:${PHONE ? 'phone' : 'server'}:${location.pathname}`;
const kept = {
  // A copy as kept: {at, text} (text is JSON), or null. Never from a file on disk.
  get(what){
    if (LOCAL_FILES) return null;
    try {
      const v = localStorage.getItem(keptKey(what)), cut = v ? v.indexOf('\n') : -1;
      const at = cut > 0 ? Number(v.slice(0, cut)) : NaN, age = Date.now() - at;
      return age >= 0 && age < KEPT_DAYS * 864e5 ? {at, text: v.slice(cut + 1)} : null;
    } catch { return null; }
  },
  read(what){ try { return JSON.parse(this.get(what)?.text ?? null); } catch { return null; } },
  // Keeps text, and answers whether it did. Too long, or refused by the browser, the copy before it
  // goes too, so an older one is never taken for the last.
  write(what, text){
    if (LOCAL_FILES) return false;
    try {
      if (typeof text !== 'string' || text.length > KEPT_MAX[what]) throw new Error('not kept');
      localStorage.setItem(keptKey(what), Date.now() + '\n' + text);
      return true;
    } catch { this.drop(what); return false; }
  },
  drop(what){ try { localStorage.removeItem(keptKey(what)); } catch {} },
  // Copies no visit will read again go: those of another form, and those past their time.
  tidy(){
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (!k?.startsWith('sh:kept:')) continue;
        const age = k.startsWith(KEPT) ? Date.now() - parseInt(localStorage.getItem(k), 10) : NaN;
        if (!(age >= 0 && age < KEPT_DAYS * 864e5)) localStorage.removeItem(k);
      }
    } catch {}
  },
};
const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v);
// The last sync's data as the page needs it: courses, each with its assignments.
const dataShaped = d => isMap(d) && Array.isArray(d.courses)
  && d.courses.every(c => isMap(c) && typeof c.id === 'string' && Array.isArray(c.assignments) && c.assignments.every(a => isMap(a) && typeof a.id === 'string'));
// The marks and tasks kept from the last visit, with where the page saved then (at; none on the
// phone site, which saves in one place), or null.
function keptState(){
  const c = kept.read('state');
  return isMap(c) && isMap(c.marks) && Object.values(c.marks).every(m => isMap(m) && typeof m.marked_at === 'string')
    && isMap(c.tasks) && Object.entries(c.tasks).every(([id, t]) => isMap(t) && t.id === id && typeof t.name === 'string')
    && (PHONE || (isMap(c.at) && typeof c.at.remote === 'boolean' && typeof c.at.public === 'boolean')) ? c : null;
}
// The marks and the tasks as the server last gave them, each whole. Every answer that holds all of
// one, a read or a save, is noted here (heard) and kept for the next visit: the server's own
// answers, never what the page shows, which may hold a ✓ not saved yet. Kept only once the server
// itself has said where the page saves (placed, "starting"), never on the word of a copy.
const server = {marks: null, tasks: null};
let placed = false;
function keepState(){
  if (!placed || !server.marks || !server.tasks) return;
  kept.write('state', JSON.stringify({at: PHONE ? null : {remote: REMOTE, public: PUBLIC}, marks: server.marks, tasks: server.tasks}));
}
function heard(path, r){
  const got = path === 'cloud' ? r : path === 'api/marks' || path === 'api/mark' ? {marks: r}
    : path === 'api/tasks' || path === 'api/task' || path === 'api/task/delete' ? {tasks: r?.tasks} : null;
  if (isMap(got?.marks)) server.marks = got.marks;
  if (isMap(got?.tasks)) server.tasks = got.tasks;
  if (isMap(got?.marks) || isMap(got?.tasks)) keepState();
  return r;
}
// ---- end of kept for the next visit ----

const VIEWS = ['upcoming', 'courses', 'day'];
const state = { view: VIEWS.includes(mem.get('view', 'upcoming')) ? mem.get('view', 'upcoming') : 'upcoming', showDone: mem.get('showDone', false), course: mem.get('course', null) };
// The moment the list is dated by: renewed each time it is built (rebuild), so a page the phone
// brings back a day later, or a page left open over midnight, is not dated the day it was loaded.
let now = new Date();
// From 1100 px the planner has a column of its own beside the list; narrower, it is the Day view.
const WIDE = matchMedia('(min-width: 1100px)');
// A screen worked by touch alone (a phone, a tablet without a pointer): what is only for a finger
// ("on a phone", below) asks this, never the width, so the Mac app, a desktop browser and a narrow
// window are left as they were.
const TOUCH = matchMedia('(hover: none) and (pointer: coarse)');
// Whether the page has the planner: 'unknown' until planner.js knows (it asks api/plan once the
// page knows where it saves), then 'on' or 'off'. Never on the phone site or from disk.
let plannerState = PHONE || LOCAL_FILES ? 'off' : 'unknown';
// Day only where it is offered: a remembered Day shows Upcoming beside the planner's own column,
// and wherever there is no planner.
const shownView = () => state.view === 'day' && (WIDE.matches || plannerState === 'off') ? 'upcoming' : state.view;

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const typingIn = el => !!el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable);

// The app switch's own option, clicked: back to the top of the dashboard without a page load
// (QuantPrep's goes to Today). A middle click or Cmd-click still opens it in a new tab.
$('#brand').addEventListener('click', e => {
  if (!e.target.closest('a[aria-current]') || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  if (D) closeDrawer();
  window.scrollTo(0, 0);
});

// ---- the dashboard ----
const num = n => n == null ? '' : (Math.round(n * 100) / 100).toString();
const size = b => b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
const sod = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const dayDiff = d => Math.round((sod(d) - sod(now)) / 864e5);
// ---- asking and saving ----
// Nothing is sent to be saved before the server itself has said where the page saves (known,
// settled in "starting"). A page drawn from the copy kept from the last visit shows its ✓ buttons
// at once, and a change made in that moment waits here: then it goes as it would have, or fails as
// any save does when the server turns out not to answer. While it waits its toast says so (UNSENT).
//
// With one exception: the page put away before that answer (leaving: the tab hidden or closed,
// the phone locked, another page opened). A change still waiting then would be lost with the page,
// after it had shown as made. So what waits is sent at that moment, to where the copy says the
// page saves, in a request that outlives the page (keepalive). The server takes it or refuses it
// as it would any save, and where there turns out to be none it fails as any save does.
let nowKnown, nowLeaving;
const known = new Promise(done => { nowKnown = done; });
const leaving = new Promise(done => { nowLeaving = done; });
let answered = false;      // the server has said where the page saves (or has not answered)
let held = true;           // until then, and until the page is put away, saves wait
known.then(() => { answered = true; });
const UNSENT = ' · waiting to save';
Promise.race([known, leaving]).then(() => { held = false; $('#toast')?.querySelector('.unsent')?.remove(); });
// It answers whether the save leaves early: before the server's own answer.
const sending = to => Promise.race([known, leaving]).then(() => { if (WRITE !== to) throw new Error('nowhere to save'); return !answered; });
document.addEventListener('visibilitychange', () => { if (document.hidden) nowLeaving(); });
window.addEventListener('pagehide', () => nowLeaving());
const answer = r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
// Counts every save of a mark or a task as it is sent and as it is answered: marks and tasks read
// before either moment may be older than the save's own answer, which holds them all, and are not
// taken (reloadState).
let saves = 0;
const saved = (path, sent) => {
  if (!/^(api\/(mark|task)|cloud)\b/.test(path)) return sent;
  saves++;
  return sent.finally(() => { saves++; });
};
const api = (path, body) => sending('local').then(early => saved(path, fetch(path, {
  method: 'POST', headers: {'Content-Type': 'application/json', 'X-SchoolHub': '1'}, body: JSON.stringify(body), keepalive: early,
}))).then(answer).then(r => heard(path, r));
const getJson = path => fetch(path).then(answer).then(r => heard(path, r));
const cloudApi = body => {
  const ask = early => fetch('/api/state/', {
    method: body ? 'POST' : 'GET',
    headers: {'Content-Type': 'application/json', 'X-SchoolHub-Key': SITE_KEY},
    body: body ? JSON.stringify(body) : undefined,
    keepalive: !!early,
  });
  return (body ? sending('cloud').then(early => saved('cloud', ask(early))) : ask()).then(answer).then(r => heard('cloud', r));
};
// Two saves of one thing (a ✓ and its taking back, a task saved twice) go in the order they were
// made, the second once the first is answered. Sent together, as two that waited for the server's
// first answer would be, either could arrive last, and the last to arrive is what stays. Only a
// page being put away sends them at once (leaving): the second could not wait for an answer the
// page will not be there to hear.
const turns = {};
function inTurn(id, send){
  if (!id) return send();
  const mine = turns[id] = Promise.race([turns[id], leaving]).then(send, send);
  const done = () => { if (turns[id] === mine) delete turns[id]; };
  mine.then(done, done);
  return mine;
}
// ---- end of asking and saving ----
// Same calls whether saving through your Mac's server or the phone site's cloud database.
const backend = {
  // as: a mark an undo puts back as it was, with its own time and names (a server that does not take
  // the time gives it the time of the undo).
  async mark(id, done, a, as){
    const body = {id, done, name: as?.name ?? a?.name, course: as?.course ?? a?.course?.short};
    if (done && as?.marked_at) body.marked_at = as.marked_at;
    return inTurn(id, async () => WRITE === 'cloud' ? (await cloudApi({action: 'mark', ...body})).marks : api('api/mark', body));
  },
  saveTask: body => inTurn(body.id, () => WRITE === 'cloud' ? cloudApi({action: 'task', ...body}) : api('api/task', body)),
  deleteTask: id => inTurn(id, () => WRITE === 'cloud' ? cloudApi({action: 'deleteTask', id}) : api('api/task/delete', {id})),
  // What is stored now: an undo asks before it changes anything (see "undo and redo").
  marks: async () => WRITE === 'cloud' ? (await cloudApi()).marks : getJson('api/marks'),
  tasks: async () => WRITE === 'cloud' ? (await cloudApi()).tasks : (await getJson('api/tasks')).tasks,
};

// ---- files and folders ----
// Through the local server when live. On the Mac, PDFs, pictures and text open in a tab, everything
// else in its Mac app (api/open), and folders in Finder. From another device (REMOTE) nothing opens
// on the Mac's screen: what the browser shows opens in a tab, anything else downloads, and a folder
// is only named ("On your Mac: …"). Opened from disk, file:// links; on the phone site, names only,
// and on a public copy (PUBLIC) names only, with folders named as from another device.
const VIEWABLE = /\.(pdf|png|jpe?g|gif|svg|txt|md)$/i;
// Through the server the file's name sits in the path too (file/<name>?p=…), so a PDF's tab is
// titled with it; the server only reads p. A backslash, which a forwarding server may refuse in a
// path, is left out of that name.
const baseName = p => p.split('/').pop().replace(/\\/g, '_') || 'file';
const fileUrl = p => LIVE
  ? 'file/' + encodeURIComponent(baseName(p)) + '?p=' + encodeURIComponent(p)
  : 'file://' + p.split('/').map(encodeURIComponent).join('/');
const openOnMac = p => `href="#" data-open="${esc(p)}"`;
// A file saved to the device the page is on, marked so (a small ↓ and a tooltip) before the tap.
const downloads = p => `href="${fileUrl(p)}" download="${esc(baseName(p))}" class="dl" title="Downloads to this device"`;
function fileAttrs(p){
  if (LIVE) {
    if (VIEWABLE.test(p)) return `href="${fileUrl(p)}" target="_blank"`;
    return REMOTE ? downloads(p) : openOnMac(p);
  }
  if (LOCAL_FILES) return `href="${fileUrl(p)}"`;
  return null;  // read-only view: the file only exists on your Mac
}
const folderAttrs = p => LIVE ? (REMOTE ? null : openOnMac(p)) : LOCAL_FILES ? `href="${fileUrl(p)}"` : null;
// A course's saved instructions page (Instructions.html): opened in the Mac's browser, or from disk.
// From another device the drawer's own copy of the instructions is the one to read.
const instructionsAttrs = p => LIVE ? (REMOTE ? null : openOnMac(p)) : LOCAL_FILES ? `href="${fileUrl(p)}"` : null;
const onMac = p => 'On your Mac: ' + p.replace(/^\/Users\/[^/]+(?=\/|$)/, '~');
const linked = (inner, path) => {
  const attrs = fileAttrs(path);
  return attrs ? `<a ${attrs}>${inner}</a>` : `<span class="offsite" title="On your Mac: ${esc(path)}">${inner}</span>`;
};
// A folder: Open folder where it can open, its place on the Mac as plain text from another device.
function folderLink(p, cls){
  const attrs = folderAttrs(p);
  if (attrs) return `<a${cls ? ` class="${cls}"` : ''} ${attrs}>Open folder</a>`;
  return REMOTE ? `<span class="where">${esc(onMac(p))}</span>` : '';
}
// Where platform.json's answer says the page is: reached from another device (remote), or a public
// copy of the platform (public, which is remote too). SchoolHub's own server answers 204 (no platform:
// this Mac). Any other answer, or one that cannot be read, counts as another device, so the page then
// offers only what works from anywhere. Except where the page was last known to be a public copy
// (was: the place the copy or an earlier answer gave): there platform.json comes from the same site
// as everything else, so an error answer is that site failing for a moment, and the page stays the
// public copy rather than turning into another device with a Sync now that cannot work.
async function platformMode(r, was){
  if (r.status !== 200) return was?.public === true && r.status !== 204 && r.status !== 404
    ? {remote: true, public: true} : {remote: r.status !== 204 && r.status !== 404, public: false};
  const p = await r.json(), isPublic = p?.public === true;
  return {remote: p?.remote === true || isPublic, public: isPublic};
}
// ---- end of files and folders ----
function siteName(url){
  if (!url) return '';
  if (url.includes('gradescope')) return 'Gradescope';
  if (url.includes('autolab')) return 'Autolab';
  if (url.includes('instructure') || url.includes('canvas')) return 'Canvas';
  return 'course site';
}

function fmtDue(iso, long, allDay){
  if (!iso) return 'No due date';
  const d = new Date(iso), days = dayDiff(d);
  const t = allDay ? '' : d.toLocaleTimeString([], {hour:'numeric', minute:'2-digit'});
  if (long) return d.toLocaleDateString([], {weekday:'long', month:'short', day:'numeric'}) + (t ? ', ' + t : '');
  if (days === 0) return ('Today ' + t).trim();
  if (days === 1) return ('Tomorrow ' + t).trim();
  if (days === -1) return ('Yesterday ' + t).trim();
  if (days > 1 && days <= 7) return (d.toLocaleDateString([], {weekday:'short'}) + ' ' + t).trim();
  return d.toLocaleDateString([], {month:'short', day:'numeric', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined});
}
function ago(iso){
  const h = (Date.now() - new Date(iso)) / 36e5;
  return h < 1 ? Math.max(1, Math.round(h * 60)) + ' min ago' : h < 48 ? Math.round(h) + 'h ago' : Math.round(h / 24) + 'd ago';
}

// Your own tasks, live from server.py. null means use the copy the last sync baked into data.js.
let tasks = null;
// Whether a task stays at the top: its own choice, or, for one saved before the choice existed,
// having no date (as all undated tasks were then).
const pinnedTask = t => typeof t.pinned === 'boolean' ? t.pinned : !t.due_at;
let courses = [], all = [], byId = {};
function taskItem(t){
  const due = t.due_at ? new Date(t.due_at) : null;
  return {id: t.id, name: t.name, due_at: t.due_at, all_day: !!t.all_day, points: null,
    status: due && due < now ? 'overdue' : 'todo', score: null, grade: null, submitted_at: null, late: false,
    platform: 'My task', verifiable: false, url: null, folder: null, files: [], submitted_files: [],
    description_html: '', comments: [], notes: t.notes || '', is_task: true, course_id: t.course_id || 'personal',
    created_at: t.created_at || '', pinned: pinnedTask(t), ...(t.repeat ? {repeat: t.repeat} : {}), ...(t.workout ? {workout: t.workout} : {})};
}
// ---- daily tasks ----
// A task that repeats (its repeat: the weekdays it is on, 0 for Sunday, and a last day or none) is
// not in the list by a date. Each day it is on, it shows fresh under Daily as an item of that day
// alone: its id is the task's with the day ("task:ab12cd34@2026-11-23"), so its ✓ is that day's
// and the next day's starts unticked. On its other days, and once its last day has passed, it
// waits among the done (Show done), where it can still be edited or deleted. A workout (its workout:
// a session for each weekday it is on, "workouts" below) is named on its days for the day's session,
// "Gym · Upper", and carries that session.
const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const repeatOf = t => t?.repeat && Array.isArray(t.repeat.days) && t.repeat.days.length ? t.repeat : null;
let shownDay = dayKey();     // the day the list was last built for
// A workout's session of a weekday, or null: one that reads as a session (its items a list).
const sessionOf = (t, wd) => { const s = t?.workout?.sessions?.[wd]; return s && typeof s === 'object' && Array.isArray(s.items) ? s : null; };
function dailyItem(a){
  const r = repeatOf(a);
  if (!r) return a;
  const today = new Date(), day = dayKey(today);
  const ended = !!r.until && r.until < day, on = !ended && r.days.includes(today.getDay());
  const session = on ? sessionOf(a, today.getDay()) : null;
  return {...a, task_id: a.id, id: on ? `${a.id}@${day}` : a.id, daily: true, off: !on, ended, due_at: null, all_day: false,
    status: on ? 'todo' : 'rest', platform: 'Daily', pinned: false, ...(session ? {name: `${a.name} · ${session.title || 'Workout'}`, session} : {})};
}
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// "Every day", "Weekdays", "Mon, Wed, Fri"; long: with its last day.
function repeatText(r, long){
  const d = [...r.days].sort((x, y) => x - y), key = d.join('');
  const days = key === '0123456' ? 'Every day' : key === '12345' ? 'Weekdays' : key === '06' ? 'Weekends' : d.map(i => DAY_NAMES[i]).join(', ');
  if (!long || !r.until) return days;
  const [y, m, n] = r.until.split('-').map(Number);
  return `${days}, until ${new Date(y, m - 1, n).toLocaleDateString([], {month: 'short', day: 'numeric', year: y !== new Date().getFullYear() ? 'numeric' : undefined})}`;
}
// ---- the run of a daily task ----
// How many days in a row a task that repeats was done, the best such run, and its last days: the
// row's badge, the drawer's line and the toast's words. Its days are read from the marks: its own
// ✓ marks ("<task id>@<day>"), and its ledger ("<task id>@done"), into which the Mac's server folds
// the marks of days more than a week past, written as runs ("2026-11-03", or
// "2026-11-09..2026-11-13" for days in a row), so that years of them stay a few characters
// (server.py, tidy_daily). The page only reads a ledger: nothing here writes or deletes one.
//
// The run: the task begins with its first ✓. From then on each of its days up to yesterday either
// has a ✓ or breaks the run. A day that is not one of its days is passed over, a ✓ on a day that
// is no longer one of its days still counts, and today does not break the run before it is over.
// A ✓ dated after today (a device ahead of this one) waits for its day. The Dashboard works out
// the same figures (QuantPrep packages/shared/src/dash.ts, dailyStreak), and both are held to
// tests/daily_vectors.json.
const DAILY_MARK = /^(task:[a-z0-9]{8,32})@([0-9]{4}-[0-9]{2}-[0-9]{2})$/;
// Days are counted as whole numbers (the days since 1 January 1970), worked out from the text and
// never through a clock's midnight: no time zone can skip or repeat one, and a walk over years of
// days costs nothing. dayOf is only for saying a day in words.
const dayNum = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5;
const numDay = n => new Date(n * 864e5).toISOString().slice(0, 10);
const dayOf = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
// A day on the calendar written YYYY-MM-DD, of the year 2000 or later (server.py's real_day).
const realDay = s => typeof s === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s) && s >= '2000-01-01' && numDay(dayNum(s)) === s;
// The days of a list of runs, each once, sorted. What is no day or run is left out; at most `limit`
// days are read, from the end of the list back, so a list too long keeps its latest days.
function runDays(runs, limit = 5000){
  const days = new Set();
  for (const r of Array.isArray(runs) ? [...runs].reverse() : []) {
    if (typeof r !== 'string') continue;
    const parts = r.split('..'), from = parts[0], to = parts.length > 1 ? parts[1] : from;
    if (parts.length > 2 || !realDay(from) || !realDay(to) || to < from) continue;
    for (let n = dayNum(to), stop = dayNum(from); n >= stop && days.size < limit; n--) days.add(n);
  }
  return [...days].sort((x, y) => x - y).map(numDay);
}
// r: the task's repeat; done: the days it has a ✓ for, real days all (daysDone gives them); today:
// the day it is. It answers the run now, the best run, and the last `span` days, oldest first,
// each 'done', 'missed', 'off' (not one of its days) or 'open' (today, not done yet).
function dailyStreak(r, done, today, span = 14){
  if (!realDay(today)) return {current: 0, best: 0, doneToday: false, onToday: false, ended: false, strip: []};
  const t = dayNum(today), until = r.until || null, ticked = new Set();
  let start = t;
  for (const d of done) { const n = dayNum(d); if (n <= t) { ticked.add(n); if (n < start) start = n; } }
  // Its last day is compared as the list compares it (dailyItem), as text: a last day that is no
  // real day (a year typed with two digits) still ends it where the list says it ended.
  const last = until === null ? Infinity : realDay(until) ? dayNum(until) : null;
  const isOn = n => n >= start && (last === null ? numDay(n) <= until : n <= last) && r.days.includes(((n + 4) % 7 + 7) % 7);
  let current = 0, best = 0;
  for (let n = start; n <= t; n++) {
    if (ticked.has(n)) best = Math.max(best, ++current);
    else if (n < t && isOn(n)) current = 0;
  }
  const strip = [];
  for (let n = t - span + 1; n <= t; n++)
    strip.push({day: numDay(n), state: ticked.has(n) ? 'done' : !isOn(n) ? 'off' : n === t ? 'open' : 'missed'});
  return {current, best, doneToday: ticked.has(t), onToday: isOn(t), ended: until !== null && until < today, strip};
}
// The days a daily task has a ✓ for, from the marks: its ledger's and its own marks'.
function daysDone(tid, from = marks){
  const days = runDays(from[`${tid}@done`]?.days);
  for (const id in from) { const m = DAILY_MARK.exec(id); if (m && m[1] === tid && realDay(m[2])) days.push(m[2]); }
  return days;
}
// A daily item's run as it stands this minute, from the marks as they are (a ✓ just made is in
// them): by today's date, never the moment the page was opened, which may be days ago. It is
// asked for while a row is drawn and inside a ✓'s own save, so it never throws: marks it cannot
// read are no run.
function streakOf(a, span){
  try { return dailyStreak(a.repeat, daysDone(a.task_id), dayKey(), span); }
  catch (err) { console.error(err); return {current: 0, best: 0, doneToday: false, onToday: false, ended: false, strip: []}; }
}
const runWords = n => `${n} ${n === 1 ? 'day' : 'days'} in a row`;
// ---- end of daily tasks ----
// A course's dot: the color set for it in config.json if any, else one of the theme's course colors.
// The theme's own is kept too (slot): Night's red uses it in place of a set color, which may be blue.
const courseSlot = (c, i) => c.id === 'personal' ? 'var(--course-personal)' : `var(--course-${i % COURSE_COLORS + 1})`;
const courseColor = (c, i) => c.id === 'personal' ? courseSlot(c) : c.color || courseSlot(c, i);
function rebuild(){
  now = new Date();
  shownDay = dayKey(now);
  let base = D.courses;
  if (tasks) base = base.filter(c => c.id !== 'personal').map(c => ({...c, assignments: c.assignments.filter(a => !a.is_task)}));
  courses = base.map((c, i) => ({...c, color: courseColor(c, i), slot: courseSlot(c, i), assignments: c.assignments.map(dailyItem)}));
  if (tasks) {
    const personal = {id: 'personal', source: 'personal', name: 'Personal tasks', short: 'Personal', color: courseColor({id: 'personal'}), slot: courseSlot({id: 'personal'}),
                      assignments: [], materials: []};
    // In the order they were made, wherever the store keeps them: a task an undo puts back is stored
    // last, and still shows where it was.
    const made = t => Date.parse(t.created_at) || 0;
    for (const t of Object.values(tasks).sort((x, y) => made(x) - made(y))) (courses.find(c => c.id === t.course_id) || personal).assignments.push(dailyItem(taskItem(t)));
    if (personal.assignments.length) courses.push(personal);
  }
  all = courses.flatMap(c => c.assignments.map(a => ({...a, course: c})));
  byId = Object.fromEntries(all.map(a => [a.id, a]));
}
const dot = c => `<i class="dot" style="--dot:${esc(c.color)};--dot-theme:${esc(c.slot || c.color)}"></i>`;

// Marks as of the last sync (syncedMarks, once its data is here); replaced by the live copy from
// server.py when available.
const syncedMarks = () => ({...Object.fromEntries(Object.entries(isMap(D?.daily_marks) ? D.daily_marks : {}).filter(([, m]) => isMap(m) && typeof m.marked_at === 'string')), ...Object.fromEntries(all.filter(a => a.marked_done && !a.daily).map(a => [a.id, {marked_at: a.marked_done}]))});
let marks = {};

const SOURCE_DONE = ['submitted','graded','excused'];
const past = a => a.due_at && new Date(a.due_at) < now;
function eff(a){
  const m = marks[a.id];
  if (m && !SOURCE_DONE.includes(a.status)) {
    // The last sync's check of a mark only applies if it saw this exact mark.
    return a.marked_done === m.marked_at && a.mark_check === 'not_found' ? 'flagged' : 'marked';
  }
  if (a.status === 'todo' && a.due_at && new Date(a.due_at) - now < 48 * 36e5) return 'soon';
  return a.status;
}
// Your ✓ is your word: a mark the last sync could not confirm ('flagged') still counts as done,
// with a note on the item, rather than sitting in Needs attention. A check-in or a paper hand-in
// leaves nothing on Canvas to find.
const isDone = a => { const s = eff(a); return [...SOURCE_DONE, 'expired', 'marked', 'flagged', 'rest'].includes(s) || (s === 'offline' && (!a.due_at || past(a))); };
const needsAttention = a => ['missing','overdue','check'].includes(eff(a));
const canMark = a => WRITE && !a.off && !SOURCE_DONE.includes(a.status);

function pillText(a, s){
  if (s === 'graded' && a.score != null) return num(a.score) + (a.points ? ' / ' + num(a.points) : '');
  if (s === 'graded' && a.grade) return a.grade;
  if (s === 'rest') return a.ended ? 'Ended' : 'Not today';
  return {missing:'Missing', soon:'Due soon', todo:'To do', submitted:'Submitted', graded:'Graded', offline:'Offline',
          excused:'Excused', expired:'Old', marked:'Done ✓', flagged:'Done ✓', check:'Confirm', overdue:'Overdue'}[s];
}
const PILL_TIP = {
  flagged: 'Marked done by you. The last sync found no submission, which is fine if it was handed in another way',
  check: "SchoolHub can't see this course's submissions yet. If you turned it in, click ✓",
  marked: 'Marked done by you',
};

// An open item can be dragged onto the planner (planner.js reads the drag), with a grip on hover.
// Not on a phone: a long press there would lift the row with no planner on screen to drop it on
// ("Plan it" in the drawer does that there).
const GRIP = '<span class="grip" aria-hidden="true" title="Drag onto the planner"><svg viewBox="0 0 6 14" fill="currentColor"><circle cx="1" cy="1.5" r="1"/><circle cx="5" cy="1.5" r="1"/><circle cx="1" cy="7" r="1"/><circle cx="5" cy="7" r="1"/><circle cx="1" cy="12.5" r="1"/><circle cx="5" cy="12.5" r="1"/></svg></span>';
const draggable = a => plannerState === 'on' && !TOUCH.matches && !isDone(a);
// A daily task's run on its row: a flame and the number of days, from a run of one, with the
// words in its title and, for a screen reader, after the name. Worked out as the row is drawn, so
// a ✓ just made counts.
const FLAME = '<svg viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M6 1c.4 2-2 3.2-2.6 5C2.6 8.4 4 11 6 11s3.4-2.2 2.8-4.4c-.3-1-.8-1.6-1.2-2-.1 1-.6 1.6-1.2 1.8C6.9 4.6 6.7 2.6 6 1Z" fill="currentColor"/></svg>';
function streakBadge(a){
  const s = streakOf(a, 1);
  return s.current ? `<small class="streak" title="${esc(`${runWords(s.current)}, best ${s.best}`)}">${FLAME}<span aria-hidden="true">${s.current}</span><span class="sr-only">, ${esc(runWords(s.current))}</span></small>` : '';
}
// The same in the drawer, with the best run and the last fourteen days: done, missed (hatched), not
// one of its days (an outline), and today still open (a ring).
const STREAK_DAY = {done: 'done', missed: 'missed', off: 'not one of its days', open: 'not done yet'};
function streakBlock(a){
  const s = streakOf(a, 14), n = {done: 0, missed: 0, off: 0, open: 0};
  if (!s.strip.length) return '';
  for (const c of s.strip) n[c.state]++;
  const cells = s.strip.map(c => `<i class="sd-${c.state}" title="${esc(dayOf(c.day).toLocaleDateString([], {weekday: 'short', month: 'short', day: 'numeric'}))}: ${STREAK_DAY[c.state]}"></i>`).join('');
  return `<h4>Streak</h4><div class="streakbox"><b>${s.current}</b><span>${s.current === 1 ? 'day' : 'days'} in a row · best ${s.best}</span>
    <div class="sdays" role="img" aria-label="The last 14 days: ${n.done} done, ${n.missed} missed.">${cells}</div></div>`;
}
function row(a){
  const s = eff(a), nf = (a.files?.length || 0), m = !!marks[a.id], drag = draggable(a);
  return `<div class="row" data-id="${esc(a.id)}"${drag ? ' draggable="true"' : ''}>${drag ? GRIP : ''}
    <span class="chip">${dot(a.course)}${esc(a.course.short || a.course.name)}</span>
    <button type="button" class="name" data-drawer="${esc(a.id)}">${esc(a.name)}${a.daily ? streakBadge(a) : ''}${workoutCount(a)}${nf ? `<small>📎 ${nf}</small>` : ''}${a.late ? '<small>late</small>' : ''}${a.due_changed_from ? '<small>📅 date changed</small>' : ''}</button>
    <span class="plat">${esc(a.platform)}</span>
    <span class="due">${a.daily ? esc(repeatText(a.repeat)) : fmtDue(a.due_at, false, a.all_day)}</span>
    <span class="pill s-${s}" title="${esc(PILL_TIP[s] || '')}">${esc(pillText(a, s))}</span>
    ${canMark(a) ? `<button class="check ${m ? 'on' : ''}" data-mark="${esc(a.id)}" title="${m ? 'Unmark' : 'Mark as done'}" aria-label="${m ? 'Unmark' : 'Mark as done'}">✓</button>` : '<span></span>'}
  </div>${workoutUnder(a)}`;
}

const byDue = (x, y) => (x.due_at ? new Date(x.due_at) : Infinity) - (y.due_at ? new Date(y.due_at) : Infinity);
// Your own tasks you chose to keep at the top stay there, under My tasks, by date and then in the
// order you added them; the rest go in the list by date like any other item.
const pinnedItem = a => a.is_task && pinnedTask(a);
const listOrder = (x, y) => (pinnedItem(y) - pinnedItem(x)) || byDue(x, y)
  || (pinnedItem(x) ? String(x.created_at).localeCompare(String(y.created_at)) : 0);

// Today's workout stays in the list once it is done, its checklist folded under it ("workouts"): the
// learner sees the day's training was done. It goes from the top of the list to its end, under Done
// today, with any other daily task done today that Show done shows ("done today").
const keptDone = a => a.daily && !!a.session;
// A daily task on today whose ✓ for today is in: out of the way, at the end of the list.
const doneToday = a => !!a.daily && !a.off && isDone(a);
function visible(){
  return a => state.showDone || !isDone(a) || needsAttention(a) || keptDone(a);
}
// Show done, quietly at the end of a list: "Show 8 done" for the done items it leaves out of it,
// "Hide done" once they show. Nothing when there are none to show.
function doneToggle(items){
  const hidden = items.filter(a => isDone(a) && !needsAttention(a) && !keptDone(a)).length;
  if (!state.showDone && !hidden) return '';
  return `<button type="button" class="done-toggle" id="doneToggle">${state.showDone ? 'Hide done' : `Show ${hidden} done`}</button>`;
}

function upcomingView(vis){
  const order = ['Daily','My tasks','Needs attention','Today','Tomorrow','Next 7 days','Later','No due date','Earlier','Done today'];
  const G = Object.fromEntries(order.map(k => [k, []]));
  for (const a of all.filter(vis)) {
    // Today's own, first: what repeats, fresh each day ("daily tasks").
    // Done for today, it leaves the top for the end of the list ("done today").
    if (a.daily) { G[doneToday(a) ? 'Done today' : 'Daily'].push(a); continue; }
    if (pinnedItem(a)) { G['My tasks'].push(a); continue; }
    if (needsAttention(a)) { G['Needs attention'].push(a); continue; }
    if (!a.due_at) { G['No due date'].push(a); continue; }
    const d = dayDiff(new Date(a.due_at));
    G[d < 0 ? 'Earlier' : d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : d <= 7 ? 'Next 7 days' : 'Later'].push(a);
  }
  G['Needs attention'].sort((x, y) => byDue(y, x));
  G['Earlier'].sort((x, y) => byDue(y, x));
  G['My tasks'].sort(listOrder);
  for (const k of ['Daily', 'Done today']) G[k].sort((x, y) => (x.off - y.off) || String(x.created_at).localeCompare(String(y.created_at)));
  for (const k of ['Today','Tomorrow','Next 7 days','Later']) G[k].sort(byDue);
  const html = order.filter(k => G[k].length).map(k =>
    `<section class="group"><h2>${k} · ${G[k].length}</h2><div class="list">${G[k].map(row).join('')}</div></section>`).join('');
  // Before a hosted copy's first sync there is nothing to be caught up on: the banner says why.
  return (html || (D.generated_at ? '<p class="empty">Nothing to show. You’re all caught up 🎉</p>' : '')) + doneToggle(all);
}

function coursesView(vis){
  const cur = courses.find(c => c.id === state.course) || courses[0];
  const left = courses.map(c => {
    const open = all.filter(a => a.course === c && !isDone(a)).length;
    return `<button type="button" data-course="${esc(c.id)}" class="${c === cur ? 'on' : ''}"${c === cur ? ' aria-current="true"' : ''}>${dot(c)}<span>${esc(c.short || c.name)}</span><span class="n">${open || ''}</span></button>`;
  }).join('');
  const list = all.filter(a => a.course === cur && vis(a)).sort((x, y) => (doneToday(x) - doneToday(y)) || listOrder(x, y));
  const mats = (cur.materials || []).map(m => `<details class="mod"><summary>${esc(m.name)} <span class="muted">· ${m.items.length}</span></summary><ul>${
    m.items.map(it => it.path
      ? `<li>${linked(esc(it.name), it.path)} <span class="muted">${size(it.size)}</span></li>`
      : `<li><a href="${esc(it.url || '#')}" target="_blank">${esc(it.name)}</a> <span class="muted">${esc(it.type)}</span></li>`).join('')
  }</ul></details>`).join('');
  return `<div class="courses"><nav class="clist" aria-label="Courses">${left}</nav><div>
    <div class="chead"><h2>${esc(cur.name)}</h2>${cur.stale ? '<span class="note warn">Showing the last good copy (the last sync could not read it; see the issue above)</span>' : ''}
      ${cur.url ? `<a href="${esc(cur.url)}" target="_blank">Open ${siteName(cur.url)} ↗</a>` : ''}
      ${cur.folder ? folderLink(cur.folder) : ''}</div>
    ${list.length ? `<div class="list">${list.map(row).join('')}</div>` : '<p class="empty">No assignments to show.</p>'}
    ${doneToggle(all.filter(a => a.course === cur))}
    ${mats ? `<div class="sub">Course materials</div><div class="mat">${mats}</div>` : ''}
  </div></div>`;
}

function stats(){
  const open = all.filter(a => !isDone(a));
  const attention = all.filter(needsAttention).length;
  const soon = open.filter(a => eff(a) === 'soon').length;
  const week = open.filter(a => a.due_at && !past(a) && dayDiff(new Date(a.due_at)) <= 7).length;
  // The Mac app (desktop/School.swift) shows what needs you on its Dock icon: these two tiles' sum.
  try { window.webkit?.messageHandlers?.schoolhub?.postMessage({badge: attention + soon}); } catch {}
  const banner = LIVE || WRITE || PROBING ? '' : LOCAL_FILES
    ? `<div class="banner">To mark assignments done and open files in their apps, use <a href="http://localhost:8722">localhost:8722</a>.</div>`
    // The first questions were not answered (no signal, or the site could not answer): asked again
    // by themselves ("asked again"), so the page says that rather than that it cannot save.
    : unreached ? `<div class="banner">School can't be reached right now, so ✓ marks and tasks can't be saved yet. It tries again by itself; this page shows the last sync.</div>`
    : `<div class="banner">Read-only view. Your files and the ✓ buttons live on your Mac; this page shows the last sync.</div>`;
  const none = D.generated_at ? '' : '<div class="banner">No assignments yet: your Mac sends them with its next sync.</div>';
  // A newer sync's data.js that could not be read ("a sync that ran by itself"): yours to load.
  const newer = unread ? '<div class="banner">New data · <button type="button" class="linkish" id="newData">Refresh</button></div>' : '';
  const errs = D.errors?.length ? `<div class="errors"><b>Last sync had ${D.errors.length} issue(s)</b><ul>${D.errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '';
  return banner + none + newer + errs + `<div class="stats">
    <div class="stat ${attention ? 'red' : ''}"><b>${attention}</b><span>Need attention</span></div>
    <div class="stat ${soon ? 'amber' : ''}"><b>${soon}</b><span>Due in the next 48h</span></div>
    <div class="stat"><b>${week}</b><span>Due in the next 7 days</span></div>
    <div class="stat"><b>${D.new_files?.length || 0}</b><span>New files in the last day</span></div>
  </div>`;
}
// On a phone the first screen is the list's: the four tiles leave the list for the sync row above
// it, where they share one compact row with the last sync (bar.js puts that there), in place of a
// row of their own and two rows of tiles (dashboard.html, "A phone"). They are drawn with the list
// as everywhere, and moved; a wider window takes them back at the next drawing.
const STAT_ROW = matchMedia('(max-width: 640px)');
function placeStats(){
  const row = $('#syncrow'), tiles = $('#main > .stats');
  if (!row) return;
  for (const old of row.querySelectorAll(':scope > .stats')) if (old !== tiles) old.remove();
  if (tiles && STAT_ROW.matches) row.prepend(tiles);
}
STAT_ROW.addEventListener?.('change', () => render());

// The control with keyboard focus, as selectors that find it again once it is drawn anew: itself,
// else (it went, say an assignment just marked done) the same control on the next row, or the last.
const FOCUS_KEYS = ['data-mark', 'data-sub', 'data-fold', 'data-drawer', 'data-course', 'data-edit-task', 'data-delete-task', 'id'];
function focusKey(within){
  const el = document.activeElement;
  if (!el || el === document.body || !within.contains(el)) return null;
  const attr = FOCUS_KEYS.find(k => el.hasAttribute(k));
  if (!attr) return null;
  const sel = el => `[${attr}="${CSS.escape(el.getAttribute(attr))}"]`;
  const all = [...within.querySelectorAll(`[${attr}]`)], at = all.indexOf(el);
  return [sel(el), ...all.slice(at + 1).map(sel), ...all.slice(0, at).reverse().map(sel)];
}
// Nothing scrolls for it: the control is where the one before it was, in view or not, and a page
// drawn anew while you read further down (a sync's new data, another device's ✓) stays where it is.
function refocus(within, keys){
  for (const key of keys || []) {
    const el = within.querySelector(key);
    if (el) return el.focus({preventScroll: true});
  }
}

// When the data on show was synced, by its own time: said anew with each drawing, and when the page
// is asked again with nothing to draw (reloadState).
function showSynced(){
  // A public copy gives data with no sync time before the Mac's first sync has reached it.
  // (By the time it is now, not the time the page was opened: a page may stay open for days.)
  const hrs = D.generated_at ? (Date.now() - new Date(D.generated_at)) / 36e5 : Infinity;
  $('#sync').textContent = D.generated_at ? 'Synced ' + ago(D.generated_at) : 'Not synced yet';
  // Its tooltip: the time itself, and when the Mac syncs next by itself ("the next sync").
  $('#sync').title = [D.generated_at ? new Date(D.generated_at).toLocaleString() : '', noteHere()].filter(Boolean).join('\n');
  $('#sync').classList.toggle('stale', hrs > 30);
}
function render(){
  if (!D) return;   // not started: data.js has not come, and there is no copy of it ("starting")
  const view = shownView();
  document.querySelectorAll('#views button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  // Day is offered once the planner is known to be there (or while Day is the view on show, as
  // bar.js drew it); dashboard.html's styles hide it where the planner has its own column.
  $('#views [data-view="day"]').hidden = plannerState === 'off' || (plannerState === 'unknown' && view !== 'day');
  $('.page').dataset.view = view;
  $('.page').dataset.plan = plannerState;
  showSynced();
  const vis = visible(), main = $('#main'), key = focusKey(main);
  // The page stays where it was scrolled to. WebKit (Safari, the Mac app) moves it when the rows
  // are drawn anew in place: a ✓ far down the list sent the page back to its top.
  const x = window.scrollX, y = window.scrollY;
  main.innerHTML = stats() + (view === 'courses' ? coursesView(vis) : upcomingView(vis));
  placeStats();
  markEmoji(main);
  phoneRender();
  refocus(main, key);
  if (window.scrollY !== y || window.scrollX !== x) window.scrollTo(x, y);
  emit('render');
}

// Emoji are drawn in their own colors whatever the theme's, so Night (red from 9 PM, bar.js) would
// leave a green 📗 in an assignment's name. Each run of emoji in what the page has just drawn goes in
// a <span class="emo">, which Night sends through the same red filter as pictures (dashboard.html);
// other themes show it as it is. It runs right after each part is drawn, never by watching the page,
// so it cannot start a loop with code that redraws. Text in a form control is skipped: an input's
// value or an <option> cannot hold a span (a known limit of Night, as are the system's own menus
// and tooltips).
// Only what is drawn as a color emoji: a flag (two regional letters), a keycap (1️⃣ #️⃣), a character
// shown as emoji by default (📗, not one asking for text with U+FE0E), or a symbol asking for emoji
// with U+FE0F (❤️, not ↗ © ™ ✔, which stay text in the theme's color). Each may carry a skin tone,
// tag letters (🏴󠁧󠁢󠁥󠁮󠁧󠁿) and further emoji joined by U+200D (👨‍👩‍👧, 🏳️‍🌈).
const EMOJI_ONE = String.raw`(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|(?:\p{Emoji_Presentation}(?!\uFE0E)|\p{Extended_Pictographic}\uFE0F)(?:\p{Emoji_Modifier}|\uFE0F|\u20E3|[\u{E0020}-\u{E007E}]+\u{E007F})*(?:\u200D\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\uFE0F)*)*)`;
const EMOJI = new RegExp(`${EMOJI_ONE}+`, 'gu');
// Only for asking whether a text has any: not global, so it keeps no place between calls (a global
// regex's lastIndex, left by test(), would make matchAll below start partway in and skip emoji).
const HAS_EMOJI = new RegExp(EMOJI_ONE, 'u');
const NO_EMO = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'OPTION', 'SELECT', 'TITLE']);
function markEmoji(root){
  if (!root) return root;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const found = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const parent = n.parentElement;
    if (parent && !NO_EMO.has(parent.tagName) && !parent.closest('.emo') && HAS_EMOJI.test(n.data)) found.push(n);
  }
  for (const n of found) {
    // In a flex or grid box the text was one item; split into text and spans it would become several,
    // each with the box's gap between them. So there the pieces stay together in one plain span.
    const display = n.parentElement.isConnected ? getComputedStyle(n.parentElement).display : '';
    const holder = /flex|grid/.test(display) ? document.createElement('span') : document.createDocumentFragment();
    let last = 0;
    for (const m of n.data.matchAll(new RegExp(EMOJI))) {
      if (m.index > last) holder.append(n.data.slice(last, m.index));
      holder.append(Object.assign(document.createElement('span'), {className: 'emo', textContent: m[0]}));
      last = m.index + m[0].length;
    }
    if (last < n.data.length) holder.append(n.data.slice(last));
    n.replaceWith(holder);
  }
  return root;
}

// Instructions are written for a white page, often with colored text and highlights: shown as they
// are, black text vanishes on the dark theme and the theme's light text on a yellow highlight. So
// their colors become the theme's: colored text keeps its hue as one of the theme's text colors, a
// highlight keeps its hue as a soft fill, and black, grey and white are left to the theme.
const colorProbe = document.createElement('canvas').getContext('2d');
function hueOf(value){
  if (!colorProbe || !value) return null;
  colorProbe.fillStyle = '#010203';
  colorProbe.fillStyle = value;  // the browser reads any CSS color and gives it back as #rrggbb or rgba()
  const v = colorProbe.fillStyle;
  const hex = /^#(..)(..)(..)$/.exec(v), rgba = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(v);
  const [r, g, b, alpha] = hex ? [...hex.slice(1).map(x => parseInt(x, 16)), 1] : rgba ? rgba.slice(1).map(Number) : [];
  if (r === undefined || alpha < 0.2) return null;
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  if (d < 40) return null;  // black, grey, white
  const h = (60 * (max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4) + 360) % 360;
  return h < 15 || h >= 330 ? 'red' : h < 70 ? 'yellow' : h < 170 ? 'green' : 'blue';
}
function themeColors(el){
  const text = hueOf(el.style?.color || el.getAttribute('color'));
  const fill = hueOf(el.style?.backgroundColor || el.getAttribute('bgcolor'));
  el.style?.removeProperty('color');
  el.style?.removeProperty('background');
  el.style?.removeProperty('background-color');
  el.removeAttribute('color');
  el.removeAttribute('bgcolor');
  if (el.getAttribute('style')?.trim() === '') el.removeAttribute('style');
  if (fill) el.classList.add('hl-' + fill);
  if (text) el.classList.add('tc-' + text);
}

// Instructions come from course pages, so strip anything executable before showing them inline.
function safeHtml(html){
  const doc = new DOMParser().parseFromString(html, 'text/html');
  // base would re-point every relative URL on the page (on the phone site, its cloud API calls).
  doc.querySelectorAll('script,style,iframe,object,embed,form,input,button,link,meta,base,animate,set').forEach(el => el.remove());
  for (const el of doc.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      // Browsers ignore tabs, newlines and control characters inside a URL scheme ("java\tscript:").
      const name = attr.name.toLowerCase(), value = attr.value.replace(/[\u0000-\u0020]/g, '').toLowerCase();
      const isUrl = ['href','src','xlink:href','action'].includes(name);
      if (name.startsWith('on') || (isUrl && (value.startsWith('javascript:') || value.startsWith('data:text/html'))))
        el.removeAttribute(attr.name);
    }
    if (el.tagName === 'A') { el.target = '_blank'; el.rel = 'noopener noreferrer'; }
    themeColors(el);
  }
  return doc.body.innerHTML;
}

function fileList(title, files){
  if (!files?.length) return '';
  return `<h4>${title}</h4><div class="files">${files.map(f =>
    linked(`📄 ${esc(f.name)}<span class="sz">${size(f.size)}</span>`, f.path)).join('')}</div>`;
}

function markNote(a, s){
  const m = marks[a.id];
  if (a.is_task) return m ? `<div class="note">Done ${ago(m.marked_at)}.</div>` : '';
  if (!m) return s === 'check'
    ? `<div class="note warn">SchoolHub can't see ${esc(a.platform)} submissions for this course (no Gradescope login yet), so it can't confirm this on its own. If you turned it in, mark it done.</div>`
    : '';
  if (s === 'flagged') return `<div class="note warn">You marked this done ${ago(m.marked_at)}. ${esc(a.platform)} shows no submission, which is fine if it was handed in another way (in person, on paper, by email). If it wasn't, undo the mark and turn it in.</div>`;
  if (!a.verifiable) return `<div class="note">Marked done ${ago(m.marked_at)}. SchoolHub can't see ${esc(a.platform)} submissions, so this one is on your word.</div>`;
  if (a.marked_done === m.marked_at && a.mark_check === 'confirmed') return '<div class="note">Confirmed by the last sync.</div>';
  return `<div class="note">Marked done ${ago(m.marked_at)}. The next sync will double-check ${esc(a.platform)} for your submission.</div>`;
}

// The drawer is a modal dialog: the page behind it is inert while it is open, focus starts in it
// (on Close when it was opened from the keyboard), and goes back to the assignment it was opened
// from when it closes.
let drawerId = null, drawerOpener = null;
const BEHIND_DRAWER = ['.topbar', 'main', '#fab', '#undoPad'];
function openDrawer(id, fromKeyboard = false){
  const a = byId[id]; if (!a) return;
  const drawer = $('#drawer'), first = drawerId === null;
  const key = first ? null : focusKey(drawer);
  // Drawn again for the same item (a mark, or newer answers from the server), it stays where it was read.
  const top = drawerId === id ? drawer.scrollTop : 0;
  if (first) drawerOpener = document.activeElement;
  drawerId = id;
  const s = eff(a), m = marks[a.id];
  const instructions = a.folder && a.description_html ? `${a.folder}/Instructions.html` : null;
  drawer.innerHTML = `<button type="button" class="close" id="close" aria-label="Close">×</button>
    <span class="chip">${dot(a.course)}${esc(a.course.name)}</span>
    <h3 id="drawerTitle">${esc(a.name)}</h3>
    <div class="meta"><span class="pill s-${s}">${esc(pillText(a, s))}</span>
      <span>${a.daily ? esc(repeatText(a.repeat, true)) : a.due_at ? (a.all_day ? 'On ' : 'Due ') + esc(fmtDue(a.due_at, true, a.all_day)) : 'No due date'}</span>
      ${a.due_changed_from ? `<span>· moved from ${esc(fmtDue(a.due_changed_from, true, a.all_day))}</span>` : ''}<span>· ${esc(a.platform)}</span>${a.points ? `<span>· ${num(a.points)} pts</span>` : ''}${a.late ? '<span>· Late</span>' : ''}</div>
    <div class="actions">
      ${canMark(a) ? `<button type="button" class="btn ${m ? '' : 'primary'}" data-mark="${esc(a.id)}">${m ? 'Unmark done' : '✓ Mark as done'}</button>` : ''}
      ${a.is_task && WRITE ? `<button type="button" class="btn" data-edit-task="${esc(a.task_id || a.id)}">Edit</button><button type="button" class="btn" data-delete-task="${esc(a.task_id || a.id)}">Delete</button>` : ''}
      ${plannerState === 'on' && !isDone(a) ? `<button type="button" class="btn" data-plan-it="${esc(a.id)}" title="Add it to the next deep work block today">Plan it</button>` : ''}
      ${a.url ? `<a class="btn" href="${esc(a.url)}" target="_blank">Open on ${siteName(a.url)} ↗</a>` : ''}
      ${a.gradescope_url ? `<a class="btn" href="${esc(a.gradescope_url)}" target="_blank">Open on Gradescope ↗</a>` : ''}
      ${a.folder && folderAttrs(a.folder) ? folderLink(a.folder, 'btn') : ''}
      ${instructions && instructionsAttrs(instructions) ? `<a class="btn" ${instructionsAttrs(instructions)}>Offline instructions</a>` : ''}
    </div>
    ${a.folder && REMOTE ? `<div class="note">${folderLink(a.folder)}</div>` : ''}
    ${markNote(a, s)}
    ${workoutBlock(a)}
    ${a.daily ? streakBlock(a) : ''}
    ${a.is_task && a.notes ? `<h4>Notes</h4><div class="comment">${esc(a.notes)}</div>` : ''}
    ${a.submitted_at ? `<h4>Submission</h4><div>Submitted ${esc(fmtDue(a.submitted_at, true))}${a.late ? ' (late)' : ''}</div>` : ''}
    ${fileList('Your submitted files', a.submitted_files)}
    ${a.comments?.length ? `<h4>Feedback</h4>${a.comments.map(c => `<div class="comment"><b>${esc(c.author)}</b> · <span class="muted">${esc(fmtDue(c.at))}</span>\n${esc(c.text)}</div>`).join('')}` : ''}
    ${fileList('Assignment files', a.files)}
    ${a.description_html ? `<h4>Instructions</h4><div class="doc">${safeHtml(a.description_html)}</div>` : ''}`;
  markEmoji(drawer);
  drawer.hidden = $('#scrim').hidden = false;
  drawer.scrollTop = top;
  $('#close').onclick = closeDrawer;
  for (const sel of BEHIND_DRAWER) { const el = $(sel); if (el) el.inert = true; }
  if (first) (fromKeyboard ? $('#close') : drawer).focus(); else refocus(drawer, key);
  // On a phone, Back closes it ("on a phone": layers).
  if (first) layerOpened(drawer, closeDrawer);
}
function closeDrawer(){
  if (drawerId === null) return;
  const id = drawerId;
  drawerId = null;
  $('#drawer').hidden = $('#scrim').hidden = true;
  for (const sel of BEHIND_DRAWER) { const el = $(sel); if (el) el.inert = false; }
  layerClosed($('#drawer'));
  // Back to where it was opened from; the list may have been drawn anew meanwhile.
  const back = drawerOpener?.isConnected ? drawerOpener : document.querySelector(`[data-drawer="${CSS.escape(id)}"]`);
  drawerOpener = null;
  back?.focus?.();
}

// ---- mark as done, with undo ----
let toastTimer = null;
// action: what the toast's button does, named by label (Undo, unless said). ms: how long it stays.
// wait: it only says that something is on its way ("Undoing…"), until what came of it takes its place.
function toast(msg, action, {label = 'Undo', ms = UNDO_MS, wait = false} = {}){
  clearTimeout(toastTimer);
  $('#toast')?.remove();
  const el = document.createElement('div');
  el.className = 'toast'; el.id = 'toast'; el.setAttribute('role', 'status');
  // A button for a step of the undo history (offerStep) goes when the next change is made.
  if (action?.step) el.dataset.step = '1';
  if (wait) el.dataset.wait = '1';
  // A change made before the server's first answer has not been sent yet ("asking and saving"):
  // its toast says so, until it is.
  const unsent = held && action?.step ? `<span class="unsent">${esc(UNSENT)}</span>` : '';
  el.innerHTML = `<span>${esc(msg)}${unsent}</span>${action ? `<button type="button">${esc(label)}</button>` : ''}<i class="timer" style="animation-duration:${ms}ms"></i>`;
  markEmoji(el);
  document.body.append(el);
  if (action) el.querySelector('button').onclick = () => { clearTimeout(toastTimer); el.remove(); action(); };
  toastTimer = setTimeout(() => el.remove(), ms);
}
// as: a mark put back as it was (an undo's or a redo's), in place of one made now. It answers the
// marks as the server has them after the save, or false when it failed.
async function setMark(id, done, as){
  const a = byId[id], prev = marks[id];
  if (done) marks[id] = as ? {...as} : {marked_at: new Date().toISOString()}; else delete marks[id];
  refresh();
  try {
    const stored = marks = await backend.mark(id, done, a, as);
    refresh();
    return stored;
  } catch {
    if (prev) marks[id] = prev; else delete marks[id];
    refresh();
    toast("Couldn't save. Check your connection and try again.");
    return false;
  }
}
const unsavedMark = {};   // id → the step of a ✓ whose save has not answered yet
function toggleMark(id){
  // A workout's own ✓ checks or clears its checklist with it ("workouts").
  if (byId[id]?.daily && byId[id].session) return toggleWorkout(id);
  const done = !marks[id], a = byId[id], was = marks[id] || null, before = unsavedMark[id];
  // The step and the toast's Undo are there right away (an undo asked for before the server answers
  // waits for it); setMark swaps in an error toast if the save fails, and the step goes.
  const saved = setMark(id, done);
  const step = unsavedMark[id] = addStep(markStep(done ? `marked “${a.name}” done` : `unmarked “${a.name}”`, id, was), saved.then(async stored => {
    step.now = stored && stored[id] || null;
    if (unsavedMark[id] === step) delete unsavedMark[id];
    // The ✓ clicked again before its first save answered: the mark before this step is the one that
    // save left on the server (or, if it failed, the one before it), not the page's stand-in for it.
    if (before) step.was = await before.settled ? before.now : before.was;
    return !!stored;
  }));
  // A daily task's ✓ says its run with it (the ✓ is in the marks already: setMark put it there).
  const run = done && a.daily ? streakOf(a, 1).current : 0;
  toast(done ? `Marked “${a.name}” done${run ? ` · ${runWords(run)}` : ''}` : `Unmarked “${a.name}”`, offerStep(step));
}
function refresh(){ render(); if (drawerId) openDrawer(drawerId); }

document.addEventListener('click', e => {
  const mk = e.target.closest('[data-mark]');
  if (mk) { e.preventDefault(); e.stopPropagation(); return toggleMark(mk.dataset.mark); }
  const et = e.target.closest('[data-edit-task]'); if (et) { e.preventDefault(); return openTaskForm(et.dataset.editTask); }
  const dt = e.target.closest('[data-delete-task]'); if (dt) { e.preventDefault(); return deleteTask(dt.dataset.deleteTask); }
  const op = e.target.closest('[data-open]');
  // Never from another device: what opens there would open on the Mac's screen.
  // (Asked again once the server has said where the page is: a link drawn from the last visit's copy.)
  if (op) { e.preventDefault(); if (REMOTE) return; return known.then(() => REMOTE || api('api/open', {path: op.dataset.open})).catch(() => toast("Couldn't open that file.")); }
  // A click the keyboard made (Enter or Space on a name) has no click count.
  const r = e.target.closest('.row'); if (r) return openDrawer(r.dataset.id, e.detail === 0);
  // (Pressed by you: the page never loads again by itself for new data.)
  if (e.target.closest('#newData')) return location.reload();
  if (e.target.closest('#doneToggle')) { state.showDone = !state.showDone; mem.set('showDone', state.showDone); return render(); }
  const c = e.target.closest('[data-course]'); if (c) { state.course = c.dataset.course; mem.set('course', state.course); render(); }
  const v = e.target.closest('#views button'); if (v) { state.view = v.dataset.view; mem.set('view', state.view); render(); }
});
$('#scrim').onclick = closeDrawer;
// A modal dialog open (a task's, or the planner's) has Escape and the keys to itself. The planner's
// details card beside a block is not modal: it leaves them to the page.
const dialogOpen = () => [...document.querySelectorAll('dialog[open]')].some(d => d.matches(':modal'));
// The page's keys (README "Keys"): N for a new task, U, C and D for the views, ? for the list of
// every key. Never while typing, with a modifier, held down, or under a dialog; the planner has
// its own (planner.js), and the app switch's O is bar.js's.
const VIEW_KEYS = {u: 'upcoming', c: 'courses', d: 'day'};
document.addEventListener('keydown', e => {
  const typing = typingIn(document.activeElement);
  if (e.key === 'Escape' && !dialogOpen()) closeDrawer();
  // Nor in the Notes window, whose keys are its own.
  if (typing || dialogOpen() || $('#notesPop')?.contains(document.activeElement)) return;
  if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || e.defaultPrevented) return;
  const k = String(e.key).toLowerCase();
  if (k === 'n' && WRITE) { e.preventDefault(); return openTaskForm(); }
  if (k === '?') { e.preventDefault(); return showKeys(); }
  // A view by its letter, where its button is offered: Day is one only where the planner has no
  // column of its own, and none while the drawer covers the list.
  const b = VIEW_KEYS[k] && drawerId === null ? $(`#views [data-view="${VIEW_KEYS[k]}"]`) : null;
  if (b && !b.hidden && b.getClientRects().length) { e.preventDefault(); b.click(); }
});

// ---- the list of keys ----
// What the ? key shows, and the Mac app's Help menu (it sends the page "qp:shortcuts"): the keys of
// the Mac app when the page is shown there, the keys every app of the platform has, and School's
// own. Prep and the Dashboard show the same list for themselves (QuantPrep web/src/lib/shortcutList.ts).
const MAC_APP_KEYS = {quant: '⌘1', school: '⌘2', dash: '⌘3'};
const inMacApp = () => document.documentElement.classList.contains('in-mac-app');
function keyGroups(){
  // The platform's apps, as the bar drew them in its switch (bar.js); none when School is on its own.
  const apps = [...document.querySelectorAll('#brand .app-seg a[data-app]')].map(a => ({id: a.dataset.app, name: a.textContent}));
  const at = apps.findIndex(a => a.id === 'school');
  const next = at >= 0 && apps.length > 1 ? apps[(at + 1) % apps.length] : null;
  const mac = inMacApp(), planner = plannerState !== 'off';
  const groups = [];
  if (mac) groups.push(['In the Mac app', [
    ...apps.filter(a => MAC_APP_KEYS[a.id]).map(a => [[MAC_APP_KEYS[a.id]], a.name]),
    [['⌘['], 'Back'], [['⌘]'], 'Forward'], [['⌘R'], 'Reload this page'],
    [['⌘Z'], 'Undo your last change'], [['⇧⌘Z'], 'Redo'], [['⌘/'], 'This list']]]);
  groups.push(['In every app', [
    ...(next ? [[['O'], `Next app: ${next.name}`]] : []),
    [['?'], 'This list'], [['Esc'], 'Close what is open']]]);
  groups.push(['School', [
    [['U'], 'Upcoming'], [['C'], 'By course'],
    ...(planner ? [[['D'], 'Day, in a narrow window']] : []),
    ...(WRITE ? [[['N'], 'New task']] : []),
    ...(planner ? [[['B'], 'New block'], [['['], 'Day before'], [[']'], 'Day after'], [['T'], 'Today'], [['W'], 'The week: meals and repeats']] : []),
    ...(WRITE && !mac ? [[['⌘Z'], 'Undo (Ctrl+Z)'], [['⇧⌘Z'], 'Redo (Ctrl+Y)']] : [])]]);
  return groups;
}
const keysHtml = groups => groups.map(([title, rows]) => `<section><h4>${esc(title)}</h4><dl>${rows.map(([keys, what]) =>
  `<div><dt>${keys.map(k => `<kbd>${esc(k)}</kbd>`).join('')}</dt><dd>${esc(what)}</dd></div>`).join('')}</dl></section>`).join('');
function showKeys(){
  let d = $('#keysDialog');
  if (!d) {
    d = document.createElement('dialog');
    d.id = 'keysDialog';
    d.className = 'task keys';
    d.setAttribute('aria-labelledby', 'keysHeading');
    d.addEventListener('click', e => { if (e.target === d) d.close(); });   // a click outside closes it
    document.body.append(d);
  }
  d.innerHTML = `<form method="dialog"><h3 id="keysHeading">Keyboard shortcuts</h3><div class="keys-cols">${keysHtml(keyGroups())}</div>
    <div class="buttons"><button class="btn primary" value="close">Done</button></div></form>`;
  if (!d.open) d.showModal();
}
window.addEventListener('qp:shortcuts', showKeys);
WIDE.addEventListener('change', () => render());
// ---- your own tasks ----
const taskDialog = $('#taskDialog');
let editingTask = null;
let taskForms = 0;          // counts the form's openings: a save's answer closes only the form it was pressed in
let savingTask = false;     // Save was pressed and has not been answered: pressed again, nothing more is sent
const pad = n => String(n).padStart(2, '0');
function openTaskForm(id){
  const t = id ? tasks?.[id] : null;
  editingTask = t ? t.id : null;
  taskForms++;
  $('#taskHeading').textContent = t ? 'Edit task' : 'New task';
  const preferred = t?.course_id || (state.view === 'courses' && state.course) || 'personal';
  $('#tCourse').innerHTML = [['personal', 'Personal'], ...courses.filter(c => c.id !== 'personal').map(c => [c.id, c.short || c.name])]
    .map(([value, label]) => `<option value="${esc(value)}"${value === preferred ? ' selected' : ''}>${esc(label)}</option>`).join('');
  const d = t?.due_at ? new Date(t.due_at) : null;
  $('#tName').value = t?.name || '';
  $('#tDate').value = d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : '';
  $('#tTime').value = d && !t.all_day ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : '';
  $('#tNotes').value = t?.notes || '';
  // A new task is kept at the top until you choose otherwise.
  $('#tPinned').checked = t ? pinnedTask(t) : true;
  // Its repeat ("daily tasks"): every day until you choose the days.
  const r = repeatOf(t);
  $('#tRepeat').checked = !!r;
  for (const box of taskDialog.querySelectorAll('[name="tDay"]')) box.checked = r ? r.days.includes(+box.value) : true;
  $('#tUntil').value = r?.until || '';
  showWorkout(t);
  showRepeat();
  taskDialog.showModal();
  // (Back closes it on a phone, "on a phone": also where a dialog does not say it opened.)
  layerOpened(taskDialog, () => closeDialog(taskDialog));
  // On a phone the keyboard comes up when the learner taps a field, not over a form just opened.
  if (!TOUCH.matches) $('#tName').focus();
}
// The form shows the days and the last day of a task that repeats, or the date and the pin of one
// that does not.
function showRepeat(){
  const on = $('#tRepeat').checked, workout = on && $('#tWorkout').checked;
  $('#tRepeatBox').hidden = !on;
  $('#tOnce').hidden = on;
  // A workout's days are its sessions' ("a workout in the task form").
  $('#tDays').hidden = workout;
  $('#tWorkoutBox').hidden = !workout;
}
$('#tRepeat').addEventListener('change', showRepeat);
// ---- a workout in the task form ----
// "A workout", under "Repeat it every day", makes the task a workout ("workouts"): a plan for each
// weekday takes the place of the days to choose, a session's title and its exercises, each a name
// and a detail ("3 x 6-10"). The days with a session are the days it shows on; a day left empty is
// a rest day. A new workout starts from an empty week, and a saved one is changed here the same
// way. Each day folds to one line that says its session, so the week reads at a glance on a phone.
// Made here rather than in dashboard.html: it is all this file's.
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];       // a training week reads from Monday
const WORKOUT_ITEMS = 20;                       // server.py's WORKOUT_ITEMS
let wkWeek = {}, wkOpen = new Set();            // the plan being edited, by weekday, and its days open
const wkPick = document.createElement('label');
wkPick.className = 'pin-check';
wkPick.innerHTML = '<input id="tWorkout" type="checkbox"> A workout<span class="hint">A plan for each day of the week: the session and its exercises, checked off one by one. The last one checked marks the day done.</span>';
$('#tRepeat').closest('label').after(wkPick);
const wkBox = document.createElement('div');
wkBox.className = 't-workout';
wkBox.id = 'tWorkoutBox';
wkBox.hidden = true;
wkBox.setAttribute('role', 'group');
wkBox.setAttribute('aria-label', 'The week');
$('#tDays').after(wkBox);
const wkNamed = s => s.items.filter(i => i.name.trim());
const wkHas = s => !!s && (!!s.title.trim() || wkNamed(s).length > 0);
function wkSummary(d){
  const s = wkWeek[d];
  if (!wkHas(s)) return 'Rest';
  const n = wkNamed(s).length;
  return `${s.title.trim() || 'Workout'}${n ? ` · ${n} ${n === 1 ? 'exercise' : 'exercises'}` : ''}`;
}
// A day's Add and "Same as…", which lists the other days with a session as they are now.
function wkTools(d){
  const s = wkWeek[d], day = WEEKDAYS[d], others = WEEK_ORDER.filter(o => o !== d && wkHas(wkWeek[o]));
  return `<div class="wk-tools"><button type="button" class="btn small" data-wk-add${s.items.length >= WORKOUT_ITEMS ? ' disabled' : ''}>Add an exercise</button>${others.length ? `<select data-wk-copy aria-label="Copy another day's session to ${day}"><option value="">Same as…</option>${others.map(o => `<option value="${o}">${WEEKDAYS[o]}: ${esc(wkSummary(o))}</option>`).join('')}</select>` : ''}</div>`;
}
const wkRetool = but => { for (const o of WEEK_ORDER) if (o !== but) wkBox.querySelector(`.wk-day[data-day="${o}"] .wk-tools`).outerHTML = wkTools(o); };
function wkDay(d){
  const s = wkWeek[d] ||= {title: '', items: []}, day = WEEKDAYS[d];
  return `<details class="wk-day" data-day="${d}"${wkOpen.has(d) ? ' open' : ''}><summary><b>${day}</b><span class="wk-sum">${esc(wkSummary(d))}</span></summary>
    <div class="wk-body">
      <label>Session<input data-wk="title" maxlength="60" placeholder="e.g. Upper. Empty for a rest day" value="${esc(s.title)}"></label>
      ${s.items.length ? `<ol class="wk-rows">${s.items.map((it, n) => `<li><input data-wk="name" data-n="${n}" maxlength="120" placeholder="Exercise" aria-label="${day}, exercise ${n + 1}" value="${esc(it.name)}"><input data-wk="detail" data-n="${n}" maxlength="80" placeholder="3 x 8-12" aria-label="${day}, exercise ${n + 1}: sets and reps" value="${esc(it.detail)}"><button type="button" class="wk-x" data-wk-remove="${n}" aria-label="Remove ${esc(it.name.trim() || `exercise ${n + 1}`)}" title="Remove">×</button></li>`).join('')}</ol>` : ''}
      ${wkTools(d)}
    </div></details>`;
}
const wkDraw = () => { wkBox.innerHTML = WEEK_ORDER.map(wkDay).join(''); markEmoji(wkBox); };
// One day drawn again (an exercise added or removed, a day copied), focus on what follows it.
function wkRedraw(d, focus){
  wkOpen.add(d);
  wkBox.querySelector(`.wk-day[data-day="${d}"]`).outerHTML = wkDay(d);
  const el = wkBox.querySelector(`.wk-day[data-day="${d}"]`);
  markEmoji(el);
  // The other days' "Same as…" lists name this one as it is now.
  wkRetool(d);
  if (focus) el.querySelector(focus)?.focus();
}
wkBox.addEventListener('input', e => {
  const f = e.target.dataset.wk, d = +e.target.closest('.wk-day')?.dataset.day;
  if (!f || !wkWeek[d]) return;
  if (f === 'title') wkWeek[d].title = e.target.value; else wkWeek[d].items[+e.target.dataset.n][f] = e.target.value;
  e.target.closest('.wk-day').querySelector('.wk-sum').textContent = wkSummary(d);
  wkUnsaid();
  wkRetool(d);
});
wkBox.addEventListener('click', e => {
  const d = +e.target.closest('.wk-day')?.dataset.day, s = wkWeek[d];
  wkUnsaid();
  if (!s) return;
  if (e.target.closest('[data-wk-add]') && s.items.length < WORKOUT_ITEMS) {
    s.items.push({name: '', detail: ''});
    wkRedraw(d, `[data-wk="name"][data-n="${s.items.length - 1}"]`);
  }
  const x = e.target.closest('[data-wk-remove]');
  if (x) { const n = +x.dataset.wkRemove; s.items.splice(n, 1); wkRedraw(d, s.items.length ? `[data-wk-remove="${Math.min(n, s.items.length - 1)}"]` : '[data-wk-add]'); }
});
wkBox.addEventListener('change', e => {
  wkUnsaid();
  if (!e.target.matches('[data-wk-copy]') || e.target.value === '') return;
  const d = +e.target.closest('.wk-day').dataset.day, from = wkWeek[+e.target.value];
  wkWeek[d] = {title: from.title, items: from.items.map(i => ({...i}))};
  wkRedraw(d, '[data-wk="title"]');
});
// A day opened or folded by hand stays so while the form is drawn again.
wkBox.addEventListener('toggle', e => { const d = +e.target.dataset.day; if (e.target.open) wkOpen.add(d); else wkOpen.delete(d); }, true);
// The plan as it is sent: the days with a session, each exercise with a name.
function formWorkout(){
  const sessions = {};
  for (const d of WEEK_ORDER) {
    const s = wkWeek[d];
    if (wkHas(s)) sessions[d] = {title: s.title.trim(), items: wkNamed(s).map(i => ({name: i.name.trim(), detail: i.detail.trim()}))};
  }
  return {sessions};
}
// The form opened: the task's plan, or an empty week.
function showWorkout(t){
  const sessions = t?.workout?.sessions || {};
  wkWeek = Object.fromEntries(WEEK_ORDER.map(d => [d, {title: sessions[d]?.title || '', items: (sessions[d]?.items || []).map(i => ({name: i.name, detail: i.detail || ''}))}]));
  wkOpen = new Set();
  $('#tWorkout').checked = !!t?.workout;
  wkDraw();
}
// Ticked, a workout repeats, and an empty week opens at its first day; the repeat taken off takes
// the workout with it.
$('#tWorkout').addEventListener('change', () => {
  wkUnsaid();
  if ($('#tWorkout').checked) {
    $('#tRepeat').checked = true;
    if (!WEEK_ORDER.some(d => wkHas(wkWeek[d]))) { wkOpen.add(WEEK_ORDER[0]); wkDraw(); }
  }
  showRepeat();
});
$('#tRepeat').addEventListener('change', () => { if (!$('#tRepeat').checked) $('#tWorkout').checked = false; wkUnsaid(); showRepeat(); });
// Saved with no day's session: said on the first day, opened. The form holds its Save while a field
// says something, so the saying is taken back at any change to the week, on whichever day, and to
// the repeat or the workout ticked: Monday's title (which may be folded or hidden by then) never
// keeps the form from saving a week that now has a session.
const wkUnsaid = () => wkBox.querySelectorAll('[data-wk="title"]').forEach(i => i.setCustomValidity(''));
function noSession(){
  const d = WEEK_ORDER[0];
  if (!wkOpen.has(d)) wkRedraw(d);
  const title = wkBox.querySelector(`.wk-day[data-day="${d}"] [data-wk="title"]`);
  title.setCustomValidity('Give at least one day a session.');
  title.reportValidity();
}
// ---- end of a workout in the task form ----
// A day chosen (or the repeat taken off) answers "choose at least one day".
taskDialog.addEventListener('change', e => { if (e.target.matches?.('#tRepeat, [name="tDay"]')) taskDialog.querySelector('[name="tDay"]').setCustomValidity(''); });
function refreshTasks(next){
  tasks = next;
  rebuild();
  // The open drawer's task is gone (an undo took it away, or another device deleted it): it closes.
  if (drawerId !== null && !byId[drawerId]) closeDrawer();
  refresh();
}
// The marks and tasks as the server has them now (asked at the start, and on coming back to the
// tab), taken in place. A ✓ whose save is still on its way stays as the page shows it: its own
// answer follows. When nothing differs from what is on show, nothing is drawn again. It answers
// whether anything was.
function took(m, t){
  const next = {...m};
  for (const id in unsavedMark) { if (marks[id]) next[id] = marks[id]; else delete next[id]; }
  const changed = !same(marks, next) || !same(tasks, t);
  marks = next;
  if (changed) refreshTasks(t); else tasks = t;
  return changed;
}
// Save shows that it is on its way and takes no second press until it is answered (the answer may
// be a while coming: on a slow connection, and for as long as the server's first answer is awaited).
// Pressed twice it would make the task twice.
function taskSaving(on){
  savingTask = on;
  const btn = $('#taskForm button[type="submit"]');
  if (btn) { btn.disabled = on; btn.textContent = on ? 'Saving…' : 'Save'; }
}
async function saveTask(e){
  e.preventDefault();
  if (savingTask) return;
  const name = $('#tName').value.trim();
  if (!name) return $('#tName').focus();
  const date = $('#tDate').value, time = $('#tTime').value;
  const days = [...taskDialog.querySelectorAll('[name="tDay"]:checked')].map(b => +b.value);
  // A workout shows on the days of its sessions ("a workout in the task form").
  const workout = $('#tRepeat').checked && $('#tWorkout')?.checked ? formWorkout() : null;
  if (workout && !Object.keys(workout.sessions).length) return noSession();
  const repeat = $('#tRepeat').checked ? {days: workout ? Object.keys(workout.sessions).map(Number) : days, until: $('#tUntil').value || null} : null;
  // Said on the days themselves: a toast would lie under the form.
  const firstDay = taskDialog.querySelector('[name="tDay"]');
  firstDay.setCustomValidity(repeat && !repeat.days.length ? 'Choose at least one day for it to show on.' : '');
  if (repeat && !repeat.days.length) return firstDay.reportValidity();
  const body = repeat ? {name, course_id: $('#tCourse').value, notes: $('#tNotes').value, due_at: null, all_day: false, pinned: false, repeat, ...(workout ? {workout} : {})}
    : {name, course_id: $('#tCourse').value, notes: $('#tNotes').value,
      due_at: date ? new Date(`${date}T${time || '23:59'}`).toISOString() : null, all_day: !!date && !time,
      pinned: $('#tPinned').checked};
  // The task and the form this Save is for: the answer may come after another form was opened.
  const editing = editingTask, form = taskForms;
  if (editing) body.id = editing;
  const was = editing && tasks?.[editing] || null;
  taskSaving(true);
  try {
    const r = await backend.saveTask(body);
    if (taskForms === form) taskDialog.close();
    refreshTasks(r.tasks);
    // One step for undo, unless Save changed nothing.
    const step = sameTask(was, r.task) ? null : addStep(taskStep(was ? taskEdit(was, r.task) : `added “${name}”`, r.task.id, was, r.task));
    toast(editing ? `Saved “${name}”` : `Added “${name}”`, offerStep(step));
  } catch {
    toast("Couldn't save the task. Check your connection and try again.");
  } finally { taskSaving(false); }
}
function deleteTask(id){
  const removed = tasks?.[id];
  if (!removed) return;
  // The step is there at once, so an undo asked for before the server answers waits for the delete.
  const saved = backend.deleteTask(id).then(r => {
    if (drawerId === id) closeDrawer();
    refreshTasks(r.tasks);
    toast(`Deleted “${removed.name}”`, offerStep(step));
    return true;
  }, () => { toast("Couldn't delete the task."); return false; });
  const step = addStep(taskStep(`deleted “${removed.name}”`, id, removed, null), saved);
}
$('#taskForm').addEventListener('submit', saveTask);
$('#taskCancel').onclick = () => taskDialog.close();
taskDialog.addEventListener('click', e => { if (e.target === taskDialog) taskDialog.close(); });
$('#fab').onclick = () => openTaskForm();

// ---- undo and redo ----
// Every change you make to your marks, tasks and plan is a step here. Cmd+Z (Ctrl+Z) takes the last
// one back and Shift+Cmd+Z (Shift+Ctrl+Z, Ctrl+Y) makes it again: about a hundred steps, for as long
// as the page is open. The view and the theme are not changes to your data, so they are not steps.
//
// A step is {label, undo(), redo()}. label says what was done, as the toast names it ("moved Lunch
// to 3:00 PM"). undo and redo save through the same paths as the change itself (backend here, the
// plan's queue in planner.js) and answer {ok: true}, or {ok: false, why}:
//   'failed'    the save did not go through: nothing changed, and the step stays to try again;
//   'conflict'  what is stored is no longer what the step left (changed on another device, say), and
//               taking the step back would overwrite that: nothing changes, the step goes, and the
//               toast says so;
//   'kept'      the server took the request and kept the ✓: a daily task's ✓ of a day more than a
//               week past is its history (server.py, daily_guard). The step goes, and the toast
//               says so.
// Before it changes anything a step asks the server what is stored now, so it never goes by a copy
// the page has had for a while.
const UNDO_STEPS = 100;
const steps = {undo: [], redo: []};
// Told each time the steps that can be taken back or made again may have changed: a phone's Undo
// and Redo buttons ("on a phone") follow them.
const stepWatchers = [];
const stepsChanged = () => { for (const fn of stepWatchers) fn(); };
let stepsMade = 0, travelling = Promise.resolve();
let travels = 0;    // ways back asked for and not done with yet: the one running, and those waiting behind it
const holds = [];   // while one of these answers true (a drag on the planner), the keys do nothing
// Equal as stored: the same values whatever the order of an object's keys. Nothing there is null.
function same(a, b){
  if (a == null || b == null) return a == null && b == null;
  if (typeof a !== 'object' || typeof b !== 'object') return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  const keys = o => Object.keys(o).filter(k => o[k] !== undefined);
  const ka = keys(a), kb = keys(b);
  return ka.length === kb.length && ka.every(k => b[k] !== undefined && same(a[k], b[k]));
}
// A change just made, as a step. saved: a promise of whether its save went through; a change whose
// save failed was never made, so its step goes.
function addStep(step, saved = true){
  steps.undo.push(step);
  if (steps.undo.length > UNDO_STEPS) steps.undo.shift();
  steps.redo.length = 0;
  stepsMade++;
  // A toast still offering an earlier step goes: that one is no longer the next.
  const old = $('#toast');
  if (old?.dataset.step) { clearTimeout(toastTimer); old.remove(); }
  const settle = ok => {
    if (ok !== false) return true;
    for (const list of [steps.undo, steps.redo]) { const i = list.indexOf(step); if (i >= 0) list.splice(i, 1); }
    stepsChanged();
    return false;
  };
  step.settled = Promise.resolve(saved).then(settle, () => settle(false));
  stepsChanged();
  return step;
}
// A toast's button for a step: Undo (or Redo), for as long as that step is the next one. The button
// goes with its toast, so the step is asked to give focus a place (refocus).
function offerStep(step, dir = 'undo'){
  return step ? Object.assign(() => { if (steps[dir][steps[dir].length - 1] === step) travel(dir, {refocus: true}); }, {step: true}) : null;
}
const DID = {undo: 'Undid', redo: 'Redid'}, DOING = {undo: 'Undoing…', redo: 'Redoing…'}, BACK = {undo: 'redo', redo: 'undo'};
const WAIT_MS = 30000;      // "Undoing…" stays this long at most, should nothing ever come of it
// The toast that says a way back is on its way goes, where nothing has taken its place.
const endWait = () => { const el = $('#toast'); if (el?.dataset.wait) { clearTimeout(toastTimer); el.remove(); } };
// One step back (or forward again). They run one at a time, in the order asked. o: {refocus} from a
// toast's button.
function travel(dir, o){
  travels++;
  return travelling = travelling.then(async () => {
    try {
      const from = steps[dir], to = steps[BACK[dir]], step = from.pop(), at = from.length, toAt = to.length, made = stepsMade;
      if (!step) return toast(`Nothing to ${dir}`, null, {ms: 2000});
      // Said at once. The step waits for its own save and asks the server what is stored before it
      // changes anything, and with a slow server the page would show nothing of the request until
      // then (which invites a second press, and that one takes back an older step).
      toast(DOING[dir], null, {ms: WAIT_MS, wait: true});
      let r;
      try { r = await step.settled ? await step[dir](o) : {ok: false, why: 'gone'}; }
      catch (err) { console.error(err); r = {ok: false, why: 'failed'}; }
      // A change made while this ran is the newest step: it cleared what could be redone.
      const newest = made === stepsMade;
      if (r.ok) {
        if (dir === 'redo') to.splice(Math.min(toAt, to.length), 0, step);
        else if (newest) to.push(step);
        toast(`${DID[dir]}: ${step.label}`, newest ? offerStep(step, BACK[dir]) : null, {label: dir === 'undo' ? 'Redo' : 'Undo'});
      } else if (r.why === 'failed') {
        if (dir === 'undo' || newest) from.splice(Math.min(at, from.length), 0, step);
        toast(`Couldn't ${dir} that. Check your connection and try again.`);
      } else if (r.why === 'conflict') {
        toast(`Can't ${dir}: ${step.label}. It was changed somewhere else since.`);
      } else if (r.why === 'kept') {
        toast(`Can't ${dir}: ${step.label}. A daily ✓ more than a week old stays in its run of days.`);
      } else endWait();     // the change itself was never saved, and has said so
    } finally { travels--; stepsChanged(); }
  });
}
// Where the keys are the field's own undo while typing: text, not a checkbox or a button.
const NOT_TEXT = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image']);
const editingText = el => !!el && (!!el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !NOT_TEXT.has(el.type)));
// Undo or redo, asked by the keys or by the Mac app's Edit menu (SchoolHub.undo, SchoolHub.redo).
// true: the page took it: it did it, or left it out on purpose (a form is open over the page, and
// nothing changes underneath an open form). false: typing in a field, where it is the field's own.
// Each step asks the server before it changes anything, so with a slow one requests could pile up
// and the page go on undoing for seconds after the keys were up, into steps nobody meant. So at
// most one waits behind the one that is running (MAX_TRAVELS), and the rest are left out; a key
// held down (again: the keyboard's own repeat) asks once.
const MAX_TRAVELS = 2;
function requestStep(dir, again){
  if (editingText(document.activeElement)) return false;
  if (!again && travels < MAX_TRAVELS && !document.querySelector('dialog[open] form') && !holds.some(fn => fn())) travel(dir);
  return true;
}
document.addEventListener('keydown', e => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
  const k = String(e.key).toLowerCase();
  const dir = k === 'z' ? (e.shiftKey ? 'redo' : 'undo') : k === 'y' && e.ctrlKey && !e.metaKey && !e.shiftKey ? 'redo' : '';
  if (dir && requestStep(dir, e.repeat)) e.preventDefault();
});
// Focus for a step taken back or made again from a toast's button, which went with its toast: the
// thing's own ✓ (in the open drawer first: the list behind a drawer takes no focus), else other
// (a selector), without scrolling. Never moved from where you put it meanwhile.
function focusMark(id, other){
  const sel = `[data-mark="${CSS.escape(id)}"]`;
  for (const s of ['#drawer:not([hidden]) ' + sel, sel, other]) {
    if (document.activeElement !== document.body) return;
    if (s) document.querySelector(s)?.focus({preventScroll: true});
  }
}

// A ✓ made or taken away. was: the mark before (null for none); now: the one the step left, known
// once its save has answered. A mark is stored on its own under the assignment's id, so the way
// back touches only that one: it takes away the mark the step made, or puts back the one it took
// away, with the time it had (where the server takes it), so the last sync's answer for that
// mark still applies. Only while the stored mark is still the one the step left.
function markStep(label, id, was){
  const step = {label, id, was, now: null};
  const go = async (to, from, side, o) => {
    let stored;
    try { stored = await backend.marks(); } catch { return {ok: false, why: 'failed'}; }
    marks = stored;
    if ((stored[id]?.marked_at || null) !== (from?.marked_at || null)) { refresh(); return {ok: false, why: 'conflict'}; }
    const left = await setMark(id, !!to, to);
    if (!left) return {ok: false, why: 'failed'};
    // Asked to take the ✓ away, and the server's answer still holds it: it was not taken back.
    if (!to && left[id]) return {ok: false, why: 'kept'};
    step[side] = left[id] || null;   // as the server keeps it now, for the way back
    // A toast's button went with the toast: focus goes to the assignment's ✓.
    if (o?.refocus) focusMark(id);
    return {ok: true};
  };
  step.undo = o => go(step.was, step.now, 'was', o);
  step.redo = o => go(step.now, step.was, 'now', o);
  return step;
}
// A task added, edited or deleted. was and now: the task before and after (null for none). A task
// is stored on its own under its id, so the way back touches only that one: it saves the task as
// it was under the same id (after a delete too: the server keeps the id and the time it was made,
// and the ✓ of a deleted task was never taken away), or deletes the one the step added. Only while
// the stored task is still as the step left it. The server stamps each save (updated_at), which is
// not something you set, so it is not compared.
const TASK_FIELDS = ['name', 'course_id', 'due_at', 'all_day', 'notes', 'created_at', 'repeat', 'workout'];
const sameTask = (a, b) => !a || !b ? !a && !b : pinnedTask(a) === pinnedTask(b) && TASK_FIELDS.every(k => same(a[k], b[k]));
const taskEdit = (was, now) => sameTask({...was, pinned: pinnedTask(now)}, now)
  ? `${pinnedTask(now) ? 'pinned' : 'unpinned'} “${now.name}”` : `edited “${now.name}”`;
function taskStep(label, id, was, now){
  const step = {label, id, was, now};
  const go = async (to, from, side, o) => {
    let stored;
    try { stored = await backend.tasks(); } catch { return {ok: false, why: 'failed'}; }
    if (!sameTask(stored?.[id], from)) { refreshTasks(stored || {}); return {ok: false, why: 'conflict'}; }
    let r;
    try { r = to ? await backend.saveTask(to) : await backend.deleteTask(id); } catch { return {ok: false, why: 'failed'}; }
    refreshTasks(r.tasks);
    step[side] = to ? r.task : null;   // as the server keeps it now, for the way back
    // A toast's button went with the toast: focus goes to the task's ✓ where it is there again,
    // else to the + button, never left on <body>.
    if (o?.refocus) focusMark(id, '#fab');
    return {ok: true};
  };
  step.undo = o => go(step.was, step.now, 'was', o);
  step.redo = o => go(step.now, step.was, 'now', o);
  return step;
}
// ---- end of undo and redo ----

// ---- workouts ----
// A task with a workout (server.py, "workouts") shows on each of its days as the day's session,
// "Gym · Upper" (dailyItem), and the things to do in that session are a checklist: under its row
// while the day's workout is not done, folded once it is, and in the drawer. Each thing checked is
// an ordinary mark under the day's item id and its place, "<task id>@<day>~<n>" (n counts from 0
// in that day's session), and the day's own ✓ is the workout done, which its run of days counts as
// any daily ✓. So the last thing checked marks the day, and one unchecked takes the day's ✓ away;
// the item's own ✓ checks every thing and marks the day, and taken away clears them. Each of those
// is one change: one toast, and one step to undo. No request is new: each mark is saved as any ✓
// is, one after another. The Mac's server takes away the checks of days more than a week past
// (server.py, tidy_daily): the day's ✓ is what lasts.
const subId = (id, n) => `${id}~${n}`;
const isSub = id => id.includes('~');
// The things of the day's session, or null for an item that is no workout today.
const workoutItems = a => a?.daily && a.session ? a.session.items : null;
const subsOf = a => (workoutItems(a) || []).map((_, n) => subId(a.id, n));
const countText = a => `${subsOf(a).filter(id => marks[id]).length} of ${workoutItems(a).length}`;
// Folded or open by the learner's own hand, by item: kept while the page is open, whatever the
// day's state would say.
const wkFolded = new Map();
function checklist(a){
  return `<ul class="wk-list">${workoutItems(a).map((it, n) => {
    const id = subId(a.id, n), on = !!marks[id];
    return `<li><button type="button" class="wk-item${on ? ' on' : ''}" data-sub="${esc(id)}" aria-pressed="${on}"${WRITE ? '' : ' disabled'}><span class="wk-box" aria-hidden="true">✓</span><span class="wk-text"><span class="wk-name">${esc(it.name)}</span>${it.detail ? `<span class="wk-detail">${esc(it.detail)}</span>` : ''}</span></button></li>`;
  }).join('')}</ul>`;
}
// On the row: how far today's session has got.
const workoutCount = a => workoutItems(a)?.length ? `<small class="wk-count">${countText(a)}</small>` : '';
// Under the row: the checklist, open until the day is done, with a bar of its things in its summary.
function workoutUnder(a){
  const items = workoutItems(a);
  if (!items?.length) return '';
  const folded = wkFolded.has(a.id) ? wkFolded.get(a.id) : !!marks[a.id];
  const bar = items.map((_, n) => `<i${marks[subId(a.id, n)] ? ' class="on"' : ''}></i>`).join('');
  return `<details class="wk-under"${folded ? '' : ' open'}><summary data-fold="${esc(a.id)}"><span class="wk-title">${esc(a.session.title || 'Workout')}</span><span class="wk-bar" aria-hidden="true">${bar}</span><span class="wk-of">${countText(a)}</span></summary>${checklist(a)}</details>`;
}
// In the drawer: the same checklist, never folded.
const workoutBlock = a => workoutItems(a)?.length ? `<h4>${esc(a.session.title || 'Workout')} · ${countText(a)}</h4>${checklist(a)}` : '';
// The order a change's marks are saved in: the day's ✓ taken away first and made last, so that a
// save that fails part way never leaves the day done beside a thing unchecked.
const inOrder = list => [...list.filter(c => !isSub(c.id) && !c.done), ...list.filter(c => isSub(c.id)), ...list.filter(c => !isSub(c.id) && c.done)];
// The marks of one change ({id, done, as}: as, a mark put back as it was), saved one after another
// as one: the page shows them all at once, and takes the server's marks once the last is answered
// (an answer between would hold only those before it). Others still on their way stay as the page
// shows them, as in took(). It answers the marks after the last, or false when one failed: those
// not saved yet are put back as they were.
async function saveMarks(list, a, token){
  const prev = {};
  for (const c of list) {
    prev[c.id] = marks[c.id];
    if (c.done) marks[c.id] = {marked_at: c.as?.marked_at || new Date().toISOString()}; else delete marks[c.id];
    unsavedMark[c.id] = token;
  }
  refresh();
  let stored = null, at = 0;
  const take = next => {
    for (const c of list) if (unsavedMark[c.id] === token) delete unsavedMark[c.id];
    const m = {...next};
    for (const id in unsavedMark) { if (marks[id]) m[id] = marks[id]; else delete m[id]; }
    marks = m;
    refresh();
  };
  try {
    for (; at < list.length; at++) stored = await backend.mark(list[at].id, list[at].done, a, list[at].as);
  } catch {
    // What was saved stays (the last answer holds it); the rest is as it was.
    for (const c of list.slice(at)) { if (prev[c.id]) marks[c.id] = prev[c.id]; else delete marks[c.id]; }
    take(stored || marks);
    toast("Couldn't save. Check your connection and try again.");
    return false;
  }
  take(stored);
  return stored;
}
// One change to a workout's marks, as a step: was and now, each mark before and after (null for
// none). Its way back asks what is stored first, and goes only while every one of them is still as
// the step left it, as a single ✓'s does (markStep).
function marksStep(label, a, ids, was){
  const step = {label, ids, was, now: null};
  const pick = from => Object.fromEntries(ids.map(id => [id, from[id] || null]));
  const go = async (to, from, side, o) => {
    let stored;
    try { stored = await backend.marks(); } catch { return {ok: false, why: 'failed'}; }
    marks = stored;
    if (ids.some(id => (stored[id]?.marked_at || null) !== (from[id]?.marked_at || null))) { refresh(); return {ok: false, why: 'conflict'}; }
    const list = inOrder(ids.map(id => ({id, done: !!to[id], as: to[id] || undefined})));
    const left = await saveMarks(list, byId[a.id] || a, step);
    if (!left) return {ok: false, why: 'failed'};
    // Asked to take the day's ✓ away, and the server's answer still holds it: it was not taken back.
    if (list.some(c => !c.done && left[c.id])) return {ok: false, why: 'kept'};
    step[side] = pick(left);
    if (o?.refocus) focusMark(a.id);
    return {ok: true};
  };
  step.pick = pick;
  step.undo = o => go(step.was, step.now, 'was', o);
  step.redo = o => go(step.now, step.was, 'now', o);
  return step;
}
// list: the marks to change, in any order; say: the toast's words, asked once the page shows them.
function changeMarks(a, list, label, say){
  if (!list.length) return;
  const ids = list.map(c => c.id), step = marksStep(label, a, ids, Object.fromEntries(ids.map(id => [id, marks[id] || null])));
  const saved = saveMarks(inOrder(list), a, step);
  addStep(step, saved.then(stored => { if (stored) step.now = step.pick(stored); return !!stored; }));
  toast(say(), offerStep(step));
}
const doneWords = a => { const run = streakOf(a, 1).current; return `Workout done: “${a.name}”${run ? ` · ${runWords(run)}` : ''}`; };
// A thing checked or unchecked: with it, the day's ✓ when it is the last, or its taking away.
function toggleSub(sub){
  const cut = sub.lastIndexOf('~'), id = sub.slice(0, cut), n = +sub.slice(cut + 1), a = byId[id], item = workoutItems(a)?.[n];
  if (!item || !WRITE) return;
  const done = !marks[sub], last = done && subsOf(a).every(s => s === sub || marks[s]);
  const list = [{id: sub, done}, ...(done ? (last && !marks[id] ? [{id, done: true}] : []) : marks[id] ? [{id, done: false}] : [])];
  changeMarks(a, list, `${done ? 'checked' : 'unchecked'} “${item.name}”`,
    () => last ? doneWords(a) : `${done ? 'Checked' : 'Unchecked'} “${item.name}” · ${countText(a)}`);
}
// The item's own ✓: every thing checked and the day marked, or all of it cleared.
function toggleWorkout(id){
  const a = byId[id], done = !marks[id];
  const list = [{id, done}, ...subsOf(a).filter(s => !marks[s] === done).map(s => ({id: s, done}))];
  changeMarks(a, list, done ? `marked “${a.name}” done` : `unmarked “${a.name}”`, () => done ? doneWords(a) : `Unmarked “${a.name}”`);
}
document.addEventListener('click', e => {
  const sub = e.target.closest('[data-sub]');
  if (sub) { e.preventDefault(); return toggleSub(sub.dataset.sub); }
  // Folded or opened by hand: kept so, through the list's next drawing.
  const fold = e.target.closest('summary[data-fold]');
  if (fold) wkFolded.set(fold.dataset.fold, fold.parentElement.open);
});
// ---- end of workouts ----

// ---- sync now ----
// Never on a public copy: syncs run on the Mac, which has your Canvas login.
const syncBtn = $('#syncBtn');
function showSyncing(on){
  syncBtn.disabled = on;
  syncBtn.textContent = on ? 'Syncing…' : 'Sync now';
  if (on) hideSyncNote();
}
// Sync now pressed on this page (pressed): the page waits for that sync, and when it ends takes its
// data in place, as it does for a sync that ran by itself (heardSync, below), and says how it
// went. The page is not loaded again for it: a form being filled in and the undo history stay.
let pressed = false;
// How a sync went, in a line, from api/sync's answer.
function syncSaid(s){
  const lines = (s.output || '').split('\n');
  const summary = lines.find(l => l.startsWith('[schoolhub]'))?.replace('[schoolhub] ', '') || '';
  const issues = lines.filter(l => /^(⚠️|🔎|❌)/.test(l)).length;
  return s.ok ? `Sync finished${summary ? ' · ' + summary : ''}${issues ? ` · ${issues} alert(s)` : ''}` : 'Sync failed. See state/sync.log';
}
async function pollSync(){
  let s;
  try { s = await getJson('api/sync'); } catch {
    pressed = false;
    showSyncing(false);
    watchSync();
    return toast("Couldn't reach the SchoolHub server.");
  }
  if (s.running) { showSyncing(true); return setTimeout(pollSync, 2000); }
  pressed = running = false;
  showSyncing(false);
  // The new data.js, if the sync left one (a failed one may have, too).
  try { await heardSync(s); } catch (err) { console.error(err); }
  toast(syncSaid(s));
  watchSync();
}

// The next sync. The Mac's server syncs by itself once the last good sync is over 12 hours old
// (server.py, autosync.py) and says in api/sync's answer when it will (auto). One quiet line says
// it on the page: in the tooltip of "Synced 2h ago" (showSynced), and in the page's own tooltip
// (#syncNote in dashboard.html, the surface of the planner's previews) under Sync now while the
// pointer rests on that button or the keyboard's focus is on it. The same element describes the
// button to a screen reader. No line where the server does not sync by itself (auto.state "off")
// or while a sync runs, and never on a public copy or the phone site, where no sync runs by itself.
const clockTime = iso => {
  const d = iso ? new Date(iso) : null;
  return d && !isNaN(d) ? d.toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'}) : '';
};
function nextSyncNote(s){
  const auto = s?.auto, at = clockTime(auto?.next_at);
  if (!auto || s.running) return '';
  if (auto.state === 'waiting') return `Syncs by itself every ${auto.every_hours || 12} hours` + (at ? ` · next around ${at}` : '');
  if (auto.state === 'retrying') return "Last sync didn't finish · trying again " + (at ? `at ${at}` : 'soon');
  if (auto.state === 'settling' || auto.state === 'due') return 'Syncing in a moment';
  if (auto.state === 'offline') return 'Will sync when the network is back';
  return '';
}
const noteEl = $('#syncNote');
let syncNote = '';
// The line as it may be said here: only where your Mac's own server answers the page.
const noteHere = () => LIVE && !PUBLIC && !PHONE ? syncNote : '';
// In its element: one line of the previews' own kind, small and quiet (.ptip .pd-line).
const noteHtml = note => note ? `<div class="pd-line">${esc(note)}</div>` : '';
function setSyncNote(note){
  if (note === syncNote) return;
  syncNote = note;
  if (noteEl) noteEl.innerHTML = noteHtml(note);
  if (note) syncBtn.setAttribute('aria-describedby', 'syncNote'); else syncBtn.removeAttribute('aria-describedby');
  if (!note) hideSyncNote();
  if (D) showSynced();
}
const NOTE_REST_MS = 350;      // the pointer rests on Sync now this long before the line shows (as the planner's previews)
const NOTE_GAP = 8;            // px between the line and the button, and kept to the window's edges
let noteTimer = 0;
function showSyncNote(){
  const tip = noteEl, note = noteHere();
  clearTimeout(noteTimer);
  noteTimer = 0;
  if (!tip || !note || syncBtn.hidden || syncBtn.disabled) return;
  tip.innerHTML = noteHtml(note);
  // One line wherever the window has the width for it (a preview is no wider than 300 px).
  Object.assign(tip.style, {left: '', top: '', maxWidth: `calc(100vw - ${2 * NOTE_GAP}px)`});
  tip.hidden = false;
  // Measured at its own size, then put under the button with their right edges in line (over it
  // where there is no room under), wholly in the window.
  const b = syncBtn.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  const under = b.bottom + NOTE_GAP + h <= vh - NOTE_GAP;
  tip.dataset.side = under ? 'below' : 'above';
  Object.assign(tip.style, {left: Math.round(Math.max(NOTE_GAP, Math.min(b.right - w, vw - NOTE_GAP - w))) + 'px',
    top: Math.round(under ? b.bottom + NOTE_GAP : Math.max(NOTE_GAP, b.top - NOTE_GAP - h)) + 'px'});
}
function hideSyncNote(){
  if (!noteTimer && noteEl?.hidden !== false) return;    // nothing shows or waits (every scroll asks)
  clearTimeout(noteTimer);
  noteTimer = 0;
  if (noteEl) noteEl.hidden = true;
}
syncBtn.addEventListener('pointerenter', e => {
  if (e.pointerType === 'touch') return;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(showSyncNote, NOTE_REST_MS);
});
syncBtn.addEventListener('pointerleave', hideSyncNote);
// The keyboard's focus only: a click puts focus on the button too, and is not asking to read.
syncBtn.addEventListener('focus', () => { if (syncBtn.matches(':focus-visible')) showSyncNote(); });
syncBtn.addEventListener('blur', hideSyncNote);
syncBtn.addEventListener('click', hideSyncNote);
document.addEventListener('keydown', e => { if (e.key === 'Escape') hideSyncNote(); });
window.addEventListener('scroll', hideSyncNote, {passive: true});
window.addEventListener('resize', hideSyncNote);

// A sync that ran by itself. One may run while the page is open: the server's own every 12 hours,
// one started in Terminal, or Sync now pressed in another window. So where your Mac's server
// answers the page (LIVE: never a public copy, never the phone site) it asks api/sync about once a
// minute while it is on show, and when it comes back on show ("back on show"); never while it is
// hidden, when no timer runs. While a sync runs, Sync now says so. When the data on the Mac is no
// longer the data on the page (data_at is not its generated_at), data.js is asked for again and
// taken in place (takeData, as when data.js follows the copy a visit opened from): the list, the
// planner's chips and an open drawer are drawn from it, and where you had scrolled to, an open
// form and the undo history stay as they were. The page never loads again by itself for it. Only a
// data.js that cannot be read leaves the page as it is, with a quiet "New data · Refresh" above
// the list (stats) for you to press.
//
// A public copy runs no syncs, but your Mac's reach it, and a phone keeps the page for days with no
// reload control (an icon on the Home Screen). So it looks too, only when it comes back on show
// (back), with no timer. Its api/sync may not say data_at: then its finished_at, the moment the
// Mac's last sync reached the site, tells whether that was after the page got its data.js (dataAt),
// and data.js is asked for again; one that turns out to hold the same sync changes nothing.
const WATCH_MS = 60000;           // between two looks
const WATCH_SOON_MS = 3000;       // while a sync runs (to see it end), or a drag holds new data back
let watchTimer = 0, looking = false, running = false, soon = false;
let unread = null;                // the data_at of a data.js that could not be read: "New data · Refresh"
const watches = () => LIVE && !PUBLIC && !PHONE && !pressed && !document.hidden;
// A public copy that saves (WRITE: its first answer came), back on show.
const looksBack = () => PUBLIC && !!WRITE && !document.hidden;
const REACHED_SLACK_MS = 60000;   // the site's clock and the phone's may differ by this much
let dataAt = Date.now();          // when the page asked for the data.js it shows (with the page itself, at first)
let followed = null;              // the last look's word (data_at or finished_at) whose data.js was read
// The next look, a while from now: none while the page is hidden, or where it does not watch.
function watchSync(){
  clearTimeout(watchTimer);
  watchTimer = watches() ? setTimeout(lookAtSync, running || soon ? WATCH_SOON_MS : WATCH_MS) : 0;
}
// back: the page has just come back on show (backOnShow).
async function lookAtSync(back = false){
  clearTimeout(watchTimer);
  watchTimer = 0;
  if (looking || !(watches() || (back === true && looksBack()))) return;
  looking = true;
  let s = null;
  try { s = await getJson('api/sync'); } catch {}
  try {
    if (s) await heardSync(s);
    // No answer: Sync now is not left saying "Syncing…" for a sync nobody can see end.
    else if (running && !pressed) { running = false; showSyncing(false); }
    // "Synced 2h ago" is said for now at every look: a page left open keeps its data across syncs
    // (it is not loaded again), and the label is what says how old that data is.
    if (D) showSynced();
  } catch (err) { console.error(err); }
  looking = false;
  watchSync();
}
async function heardSync(s){
  setSyncNote(nextSyncNote(s));
  if (pressed) return;            // Sync now's own wait is on, and takes the data itself when it ends (pollSync)
  soon = false;
  if (s.running) { running = true; return showSyncing(true); }
  if (running) { running = false; showSyncing(false); }
  // Not before data.js itself has come (or failed): until then the page may show the copy kept of
  // an older sync, and data.js is on its way already. Not in the middle of a drag: soon after.
  // A public copy whose answer has no data_at: when the Mac's last sync reached it (see above).
  const reached = PUBLIC && !s.data_at && s.finished_at !== followed && Date.parse(s.finished_at) > dataAt - REACHED_SLACK_MS ? s.finished_at : null;
  const at = s.data_at || reached;
  if (!dataSeen || !D || !at || at === D.generated_at || at === unread) return;
  if (holds.some(fn => fn())) { soon = true; return; }
  await newData(at);
}
// data.js as text is one statement, `window.SCHOOL_DATA = {…};` (sync.py): what it holds, or null.
function readData(text){
  try {
    const d = JSON.parse(text.slice(text.indexOf('=') + 1).trim().replace(/;$/, ''));
    return dataShaped(d) ? d : null;
  } catch { return null; }
}
// data.js as text, as the server has it now: null when it does not answer.
async function dataText(){
  try {
    const r = await fetch('data.js', {cache: 'no-store'});
    return r.ok ? await r.text() : null;
  } catch { return null; }
}
// at: the data_at that told of it.
async function newData(at){
  const asked = Date.now();
  const text = await dataText();
  if (text === null) return;      // not answered: asked again at the next look
  dataAt = asked;
  followed = at;
  const fresh = readData(text), was = D;
  if (fresh && fresh.generated_at === was.generated_at) return;
  try {
    if (!fresh) throw new Error('data.js could not be read');
    unread = null;                // (before it is drawn: an offer made for an earlier sync goes)
    takeData(fresh);
  } catch (err) {
    // Not taken: the page stays on the data it had, and offers the load.
    console.error(err);
    unread = at;
    if (D !== was) { D = was; rebuild(); }
    return refresh();
  }
  keepData(JSON.stringify(fresh));
  // The sync also checked your ✓ marks: what is stored now follows, as on coming back to the tab.
  reloadState();
}

// (The tasks are asked for with the marks, in "starting". Called again when the server's answer
// names another place than the copy the page was drawn from: Sync now comes or goes.)
function enableServerFeatures(){
  $('#fab').hidden = false;
  // Notes save where marks and tasks do on your Mac's server or the public site; not on the old
  // phone site, whose cloud database keeps only marks and tasks.
  const nb = $('#notesBtn');
  if (nb) nb.hidden = WRITE !== 'local';
  syncBtn.hidden = PUBLIC;
  if (PUBLIC || syncBtn.onclick) return;
  syncBtn.onclick = () => api('api/sync', {}).then(() => { pressed = true; watchSync(); showSyncing(true); setTimeout(pollSync, 1500); })
    .catch(() => toast("Couldn't start a sync. Is the SchoolHub server running?"));
  // Whether a sync is running now and when the next will; from here on, whether one ran.
  lookAtSync();
}
// ---- end of sync now ----

// ---- notes ----
// Short text notes, the way Notes on the Mac keeps them: the Notes button in the bar opens a small
// window with the notes at the left, newest first, and the one chosen at the right. A note saves
// itself a moment after you stop typing, when another is chosen, and when the window closes or the
// page is put away; its first line is its title. A note left empty goes. Each note is stored on its
// own under its id (api/note), made here so a note being typed is never saved twice as two.
const NOTE_PAUSE = 700;
const notesPop = $('#notesPop'), notesBtn = $('#notesBtn'), ntText = $('#ntText');
let notes = {};            // as the server last gave them
let note = null;           // the note shown: {id, text, sent}, sent the text the server has (null: none yet)
let notePause = null;
const noteId = () => 'note:' + [...crypto.getRandomValues(new Uint8Array(6))].map(b => b.toString(16).padStart(2, '0')).join('');
const noteLines = text => String(text).split('\n').map(l => l.trim()).filter(Boolean);
const noteTitle = text => noteLines(text)[0]?.slice(0, 120) || 'New note';
// When a note changed, as Notes says it: the time today, the weekday this week, else the date.
function noteWhen(iso, long){
  const d = iso ? new Date(iso) : new Date();
  if (long) return d.toLocaleString(undefined, {month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit'});
  const days = -dayDiff(d);
  return days <= 0 ? d.toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'})
    : days < 7 ? d.toLocaleDateString(undefined, {weekday: 'long'})
    : d.toLocaleDateString(undefined, {month: 'numeric', day: 'numeric', year: '2-digit'});
}
// The notes newest first, with the one being typed as it is now.
function noteRows(){
  const all = Object.values(notes).filter(n => isMap(n) && typeof n.id === 'string' && typeof n.text === 'string');
  const rows = all.map(n => n.id === note?.id ? {...n, text: note.text, updated_at: note.sent === note.text ? n.updated_at : new Date().toISOString()} : n);
  if (note && !notes[note.id]) rows.push({id: note.id, text: note.text, updated_at: new Date().toISOString()});
  return rows.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}
function drawNotes(){
  const rows = noteRows();
  $('#ntList').innerHTML = rows.map(n => `<li><button type="button" data-note="${esc(n.id)}" aria-current="${n.id === note?.id}">
    <b>${esc(noteTitle(n.text))}</b><span><time>${esc(noteWhen(n.updated_at))}</time>${esc(noteLines(n.text)[1] || 'No additional text')}</span></button></li>`).join('');
  $('#ntNone').hidden = rows.length > 0;
  markEmoji($('#ntList'));
  const shown = note && rows.find(n => n.id === note.id);
  $('#ntWhen').textContent = shown ? noteWhen(shown.updated_at, true) : '';
  $('#ntDelete').hidden = !note;
}
function showNote(n, pane = 'note'){
  note = n ? {id: n.id, text: n.text, sent: notes[n.id] ? notes[n.id].text : null} : null;
  ntText.value = note ? note.text : '';
  ntText.disabled = !note;
  notesPop.dataset.pane = note ? pane : 'list';
  drawNotes();
}
// Sends the note shown if it changed: saved, or deleted when it was emptied. With keepalive true
// the page is going away, and the save must outlive it.
function saveNote(keepalive = false){
  clearTimeout(notePause);
  const n = note;
  if (!n || n.text === n.sent) return Promise.resolve();
  const empty = !n.text.trim();
  if (empty && n.sent === null) return Promise.resolve();
  const text = n.text;
  const path = empty ? 'api/note/delete' : 'api/note';
  const body = empty ? {id: n.id} : {id: n.id, text};
  n.sent = empty ? null : text;
  const send = () => fetch(path, {method: 'POST', keepalive,
    headers: {'Content-Type': 'application/json', 'X-SchoolHub': '1'}, body: JSON.stringify(body)}).then(answer);
  return inTurn(n.id, send).then(r => {
    if (isMap(r?.notes)) notes = r.notes;
    if (notesPop.open) drawNotes();
  }, () => {
    if (note === n && n.sent === (empty ? null : text)) n.sent = empty ? text : null;
    toast("Couldn't save the note. Check your connection and try again.");
  });
}
async function loadNotes(){
  try {
    const r = await getJson('api/notes');
    if (isMap(r?.notes)) notes = r.notes;
  } catch { toast("Couldn't load your notes. Check your connection and try again."); }
}
async function openNotes(){
  notesPop.show();
  notesBtn.setAttribute('aria-expanded', 'true');
  notesCover();
  layerOpened(notesPop, closeNotes);
  drawNotes();
  await loadNotes();
  if (!notesPop.open) return;
  // The note last changed, as Notes opens; none yet, a new one to type in.
  const newest = noteRows()[0];
  if (newest) showNote(newest, notesNarrow() ? 'list' : 'note'); else newNote();
  // On a phone a note opens to be read: the keyboard comes up when the learner taps into it.
  if (notesPop.dataset.pane === 'note' && !TOUCH.matches) ntText.focus();
}
// Narrow, the window is the whole screen (dashboard.html): one pane at a time, and the page behind
// it is out of reach, as behind the drawer.
const notesNarrow = () => matchMedia('(max-width:600px)').matches;
function notesCover(){
  const on = notesPop.open && notesNarrow();
  for (const sel of BEHIND_DRAWER) { const el = $(sel); if (el) el.inert = on || drawerId !== null; }
}
// A phone turned on its side, or a narrow window widened, with Notes open turns the whole screen
// back into the small window: the page behind it is the learner's again, and the other way round.
matchMedia('(max-width:600px)').addEventListener?.('change', notesCover);
function closeNotes(){
  if (!notesPop.open) return;
  saveNote();
  // An empty new note is not kept, as in Notes.
  if (note && !note.text.trim()) note = null;
  notesPop.close();
  notesBtn.setAttribute('aria-expanded', 'false');
  notesCover();
  if (notesPop.contains(document.activeElement) || document.activeElement === document.body) notesBtn.focus({preventScroll: true});
}
function newNote(){
  saveNote();
  showNote({id: noteId(), text: ''});
  ntText.focus();
}
notesBtn.addEventListener('click', () => notesPop.open ? closeNotes() : openNotes());
$('#ntNew').addEventListener('click', newNote);
$('#ntBack').addEventListener('click', () => { saveNote(); notesPop.dataset.pane = 'list'; drawNotes(); });
$('#ntList').addEventListener('click', e => {
  const b = e.target.closest('[data-note]');
  if (!b) return;
  saveNote();
  const n = noteRows().find(r => r.id === b.dataset.note);
  if (n) { showNote(n); if (!TOUCH.matches) ntText.focus(); }
});
// Narrow, each pane has its own New, and Done to close the window (it covers the Notes button).
notesPop.addEventListener('click', e => {
  if (e.target.closest('[data-nt-done]')) closeNotes();
  else if (e.target.closest('[data-nt-new]')) newNote();
});
ntText.addEventListener('input', () => {
  if (!note) return;
  note.text = ntText.value;
  drawNotes();
  clearTimeout(notePause);
  notePause = setTimeout(saveNote, NOTE_PAUSE);
});
$('#ntDelete').addEventListener('click', () => {
  if (!note) return;
  const gone = {id: note.id, text: note.text};
  const stored = note.sent !== null;
  clearTimeout(notePause);
  const next = noteRows().find(r => r.id !== gone.id);
  note = null;
  if (stored) inTurn(gone.id, () => api('api/note/delete', {id: gone.id})).then(r => {
    if (isMap(r?.notes)) notes = r.notes;
    if (notesPop.open) drawNotes();
  }, () => toast("Couldn't delete the note. Check your connection and try again."));
  delete notes[gone.id];
  // Narrow, back to the list: the next note opened in the editor would keep the keyboard up on it.
  showNote(next || null, notesNarrow() ? 'list' : 'note');
  if (gone.text.trim()) toast(`Deleted “${noteTitle(gone.text)}”`, () => {
    // Back as it was, under its own id.
    notes[gone.id] = {...gone, updated_at: new Date().toISOString()};
    showNote(gone);
    note.sent = null;
    saveNote();
    if (!notesPop.open) openNotesOn(gone.id);
  });
});
// Opened again on one note (an undo after the window closed).
function openNotesOn(id){
  notesPop.show();
  notesBtn.setAttribute('aria-expanded', 'true');
  notesCover();
  layerOpened(notesPop, closeNotes);
  const n = noteRows().find(r => r.id === id);
  if (n) showNote(n);
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && notesPop.open && !dialogOpen()) { e.preventDefault(); closeNotes(); }
});
// A click anywhere else closes the window, as a popover does (the toast's Undo excepted).
document.addEventListener('pointerdown', e => {
  if (notesPop.open && !notesPop.contains(e.target) && !notesBtn.contains(e.target) && !e.target.closest?.('#toast')) closeNotes();
});
// The page put away (the tab hidden or closed): what is typed is sent at once.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) saveNote(true);
  else if (notesPop.open && (!note || note.text === note.sent)) loadNotes().then(() => notesPop.open && showNote(note && (noteRows().find(r => r.id === note.id) || null), notesPop.dataset.pane));
});
window.addEventListener('pagehide', () => saveNote(true));
// ---- end of notes ----

// ---- a new day ----
// A page left open over midnight (the Mac app's stays for days) builds its list again when the day
// changes, so what repeats shows fresh and Today, Tomorrow and Overdue are the present's (rebuild
// renews now): looked at once a minute, and on coming back to the tab. A phone brings the page back
// exactly as it was left, from the background or from the browser's back/forward cache (pageshow),
// so on coming back after a while away (back) the list is built again for the present even on the
// same day: what fell due meanwhile shows as overdue, and "Due in the next 48h" counts from now.
// Never under an open form, whose task the list may be about to take.
const STALE_LIST_MS = 10 * 60000;
function newDay(back){
  if (back === true && D && !dialogOpen() && Date.now() - now >= STALE_LIST_MS) return refreshTasks(tasks);
  if (dayKey() === shownDay || !D || dialogOpen()) return;
  refreshTasks(tasks);
}
setInterval(newDay, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) newDay(true); });
window.addEventListener('pageshow', e => { if (e.persisted) newDay(true); });
// (A daily task's ✓ marks of days long past are its history: the page never takes one away. The
// Mac's server folds them into the task's ledger when a daily ✓ is made there: server.py, tidy_daily.)
// ---- end of a new day ----

// Pick up changes made on your other device when you come back to this tab.
async function reloadState(tries = 3){
  try {
    const before = saves;
    let s = null;
    if (WRITE === 'cloud') s = await cloudApi();
    else if (WRITE === 'local') s = {marks: await getJson('api/marks'), tasks: (await getJson('api/tasks')).tasks};
    // A save went out or came back meanwhile: its answer is the newer one, and this one is left.
    // (Asked once or twice more: on your Mac a save's own answer holds the marks or the tasks, not both.)
    if (s && before !== saves) { if (tries > 1) return reloadState(tries - 1); }
    // Nothing changed: nothing is drawn again, but "Synced 2h ago" is said for now.
    else if (s && !took(s.marks, s.tasks)) showSynced();
  } catch {}
  emit('reload');
}

// ---- back on show ----
// Back in view (the tab, the Mac app's window or its School view, the app on a phone): what changed
// meanwhile is taken in quietly, the marks and tasks from your other devices (reloadState; the
// planner follows it) and a sync that ran (lookAtSync, "sync now"; on a public copy too). The same
// when the browser brings the page back from its back/forward cache (pageshow, persisted): it is
// shown as it was left, however long ago, and would say nothing of it. Asked once though both
// events tell of one return. A page whose first questions were never answered asks them again
// (askAgain, "starting") instead: until they are, it has nowhere to ask for marks and tasks.
let returning = null;
function backOnShow(){
  if (!D && dataSeen) return dataAgain(true);   // nothing drawn: data.js could not be had ("data.js asked again")
  if (unreached) return askAgain(true);
  if (!returning) returning = reloadState().finally(() => { returning = null; });
  lookAtSync(true);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) watchSync(); else backOnShow(); });
window.addEventListener('pageshow', e => { if (e.persisted) backOnShow(); });
// The Mac app's glance (bar.js) stays loaded behind its menu bar icon and is told each time it is
// opened, since nothing else says so: a window that was never the tab in front has no return. And
// a tap on "Synced 2h ago" on a phone (bar.js) asks the same, as the app there has no reload.
window.addEventListener('qp:glance', backOnShow);
window.addEventListener('qp:look', backOnShow);
// ---- end of back on show ----

// ---- on a phone ----
// A screen worked by touch alone (TOUCH) gets what a finger and an app with no browser bars need.
// Nothing here runs in the Mac app or a desktop browser: each part asks TOUCH first.
//
// Layers. The drawer, Notes and every dialog (a form's sheet, a block's details, the list of keys)
// are each one entry in the browser's history while they are open, so Back (Android's, the edge
// swipe of an app on an iPhone's Home Screen, a browser's own button) closes the one on top instead
// of leaving School. One closed any other way (its own button, a save, Esc) takes its entry back.
// The entries carry nothing: only their number is kept equal to the layers open. The views are not
// layers, and stay as they are.
const layers = [];         // open, oldest first: {el, close}
let goingBack = 0;         // the page's own history.back(), whose popstate is no Back
const unmade = [];         // layers opened while one of those is on its way: their entries follow it
function layerOpened(el, close){
  if (!TOUCH.matches || layers.some(l => l.el === el)) return;
  const layer = {el, close};
  layers.push(layer);
  if (goingBack) unmade.push(layer); else history.pushState({schoolLayer: true}, '');
}
function layerClosed(el){
  const i = layers.findIndex(l => l.el === el);
  if (i < 0) return;
  const [layer] = layers.splice(i, 1), u = unmade.indexOf(layer);
  if (u >= 0) return void unmade.splice(u, 1);
  goingBack++;
  history.back();
}
window.addEventListener('popstate', () => {
  if (goingBack) {
    if (--goingBack === 0) for (const l of unmade.splice(0)) history.pushState({schoolLayer: true}, '');
    return;
  }
  // Back: the layer on top closes (it is already off the list, so it takes no entry back).
  layers.pop()?.close();
});
// A dialog closed by Back closes as its Esc closes it (a block's details through planner.js's own
// cancel), and Notes through its own closing, which saves the note.
function closeDialog(d){
  if (d === notesPop) return closeNotes();
  if (d.dispatchEvent(new Event('cancel', {cancelable: true})) && d.open) d.close();
}
// Every dialog, the planner's too, says when it opens and closes (toggle; close as well, for an
// engine that does not say toggle for a dialog). A form's changes are counted from its opening.
document.addEventListener('toggle', e => {
  const d = e.target;
  if (!(d instanceof HTMLDialogElement)) return;
  if (e.newState === 'open') { changedForms.delete(d); layerOpened(d, () => closeDialog(d)); }
  else layerClosed(d);
}, true);
document.addEventListener('close', e => { if (e.target instanceof HTMLDialogElement) layerClosed(e.target); }, true);

// Taps. What the learner last pressed (pointerdown) and when a key was last pressed, for the two
// guards below.
let lastDown = null, downAt = 0, keyAt = 0;
document.addEventListener('pointerdown', e => { lastDown = e.target; downAt = performance.now(); }, true);
document.addEventListener('keydown', () => { keyAt = performance.now(); }, true);
// The dialogs whose fields the learner has changed since they opened.
const changedForms = new WeakSet();
for (const type of ['input', 'change']) document.addEventListener(type, e => { const d = e.target.closest?.('dialog'); if (d) changedForms.add(d); }, true);
// A click in a dialog that the learner did not begin in it is the one that follows the tap which
// opened it (the planner opens a block's details or its editor as the finger lifts, and the click
// then lands on what is under it in the dialog: its backdrop, or Delete): it does nothing. And a
// tap on the dim strip above a sheet, where a learner puts the keyboard away, never throws away a
// form with changes in it: Cancel is always in reach on its bar.
document.addEventListener('click', e => {
  if (!TOUCH.matches || !e.isTrusted || e.detail === 0) return;
  const d = e.target.closest?.('dialog[open]');
  if (!d || d === notesPop) return;
  const late = !!lastDown?.isConnected && !d.contains(lastDown);
  const away = e.target === d && changedForms.has(d) && !!d.querySelector('form');
  if (late || away) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);
// No field of a form takes the focus by itself (the dialog's own first focus, or a form moving it
// after a tap elsewhere): the keyboard comes up when the learner taps the field or its label. A key
// (a keyboard attached to a tablet) moves the focus as it does anywhere, and so does a move from
// one field of the form to the next, which the keyboard's own arrows (iOS) or Next (Android) make
// without a key or a tap.
document.addEventListener('focusin', e => {
  const f = e.target;
  if (!TOUCH.matches || !editingText(f) || !f.closest?.('dialog.task') || keyAt > downAt) return;
  if (editingText(e.relatedTarget) && e.relatedTarget.closest('dialog') === f.closest('dialog')) return;
  if (lastDown && (f.contains(lastDown) || lastDown.closest?.('label')?.control === f)) return;
  f.blur();
}, true);
// iOS gives a control its pressed look (:active) only on a page that listens to touches.
if (TOUCH.matches) document.addEventListener('touchstart', () => {}, {passive: true});
// Where a file is on the Mac is a tooltip on a computer; a tap says it on a phone.
document.addEventListener('click', e => {
  const o = TOUCH.matches && e.target.closest?.('.offsite[title]');
  if (o) toast(o.title);
});

// The keyboard. A phone's keyboard covers the page without making it smaller (only the visual
// viewport shrinks), so the part of the screen still in sight is written on <html> for the sheets,
// Notes and the toast (dashboard.html, "School on a phone"): --vv-top and --vv-h, the top and
// height of what is in sight, and --kb, what the keyboard covers at the bottom. Pinched in, the
// page is the learner's to move, and nothing follows it.
if (TOUCH.matches && window.visualViewport) {
  const vv = window.visualViewport, css = document.documentElement.style;
  let kb = 0;
  const follow = () => {
    if (vv.scale > 1.01) { for (const k of ['--kb', '--vv-top', '--vv-h']) css.removeProperty(k); return; }
    const was = kb;
    kb = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    css.setProperty('--kb', kb + 'px');
    css.setProperty('--vv-top', Math.round(vv.offsetTop) + 'px');
    css.setProperty('--vv-h', Math.round(vv.height) + 'px');
    // The sheet just got shorter for the keyboard: the field being typed in stays in its sight.
    const f = document.activeElement;
    if (kb > was && editingText(f) && f.closest('dialog.task')) requestAnimationFrame(() => f.scrollIntoView({block: 'nearest'}));
  };
  vv.addEventListener('resize', follow);
  vv.addEventListener('scroll', follow);
  follow();
}

// Undo and Redo, always in reach: two buttons at the bottom left, beside the + button's corner,
// taking a step back or forward as Cmd+Z and Shift+Cmd+Z do (requestStep), each off while there is
// nothing to take. Only on a phone, which has no keys for it, and only where the page saves.
const STEP_ICON = {
  undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
  redo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/></svg>',
};
let undoPad = null;
if (TOUCH.matches) {
  undoPad = document.createElement('div');
  undoPad.className = 'undo-pad';
  undoPad.id = 'undoPad';
  undoPad.setAttribute('role', 'group');
  undoPad.setAttribute('aria-label', 'Undo and redo');
  undoPad.hidden = true;
  undoPad.innerHTML = ['undo', 'redo'].map(dir => `<button type="button" data-undo="${dir}" aria-label="${dir === 'undo' ? 'Undo' : 'Redo'}" disabled>${STEP_ICON[dir]}</button>`).join('');
  undoPad.addEventListener('click', e => { const b = e.target.closest('[data-undo]'); if (b && !b.disabled) requestStep(b.dataset.undo); });
  $('#fab').after(undoPad);
  stepWatchers.push(showSteps);
}
function showSteps(){
  if (!undoPad) return;
  for (const b of undoPad.querySelectorAll('[data-undo]')) b.disabled = !steps[b.dataset.undo].length;
}
// After each drawing of the list: the buttons show where the page saves. (And Notes goes where the
// page has turned out not to save after all, as the + button does: a page drawn from the copy kept
// from the last visit whose server then did not answer.)
function phoneRender(){
  if (WRITE !== 'local' && !notesBtn.hidden) { notesBtn.hidden = true; closeNotes(); }
  if (!undoPad) return;
  undoPad.hidden = !WRITE;
  showSteps();
}
// A screen that starts or stops being worked by touch alone: the rows' drag follows.
TOUCH.addEventListener?.('change', () => render());
// ---- end of on a phone ----

// ---- what planner.js uses ----
// The day planner reads the list, opens the drawer and saves through this small namespace rather
// than reaching into this file, and hears of changes through on(): 'render' after each drawing of
// the list (marks, tasks, the view), 'reload' after reloadState, and 'ready' once the page knows
// where it saves. 'ready' is kept: a handler added after it ran is called at once, since planner.js
// may load after the first answer.
const hooks = {render: [], reload: [], ready: []};
let readied = false;
function emit(name){
  if (name === 'ready') readied = true;
  for (const fn of hooks[name]) try { fn(); } catch (err) { console.error(err); }
}
window.SchoolHub = {
  get items(){ return all; },
  byId: id => byId[id],
  get mode(){ return {WRITE, LIVE, REMOTE, PUBLIC, PHONE, LOCAL_FILES}; },
  get view(){ return shownView(); },
  get plannerState(){ return plannerState; },
  // planner.js says whether the page has the planner ('on' or 'off'): the Day view, the rows' drag
  // and the drawer's Plan it follow.
  setPlanner(next){
    if (next === plannerState) return;
    plannerState = next;
    refresh();
  },
  isDone, needsAttention, fmtDue, esc, dot, typingIn, toast, openDrawer, api, markEmoji,
  drawerOpen: () => drawerId !== null,
  // Undo and redo ("undo and redo", above). planner.js adds the plan's changes as steps (addStep,
  // offerStep for a toast's button, same to compare values) and holds the keys during a drag
  // (holdUndo). undo() and redo() are also for the Mac app's Edit menu: each answers true when the
  // page took the request and false when it is the focused field's own (typing).
  same, addStep, offerStep, holdUndo: fn => { holds.push(fn); },
  undo: () => requestStep('undo'),
  redo: () => requestStep('redo'),
  // The copies kept for the next visit ("kept for the next visit"): planner.js keeps the plan there.
  kept,
  on(name, fn){ hooks[name].push(fn); if (name === 'ready' && readied) fn(); },
};
// planner.js not there at all (a server that does not serve it): no planner, rather than a Day view
// that never fills in.
window.addEventListener('load', () => { if (!window.SchoolHub.plannerLoaded && plannerState === 'unknown') window.SchoolHub.setPlanner('off'); });
// ---- end of what planner.js uses ----

// ---- starting ----
// The page starts once it has the last sync's data. dashboard.html asks for data.js without waiting
// for it (async): here already, the page starts from it; not yet, from the copy kept of it at the
// last visit, and data.js takes the copy's place when it comes (dataHere); with neither (a first
// visit) the page starts when data.js arrives, as it always did.
//
// Then your Mac's server or a platform is asked where the page is and what is stored (the phone
// site: its cloud database), unless the page is a file on disk. With the answers kept from the last
// visit the page is drawn from those at once, ✓ buttons, tasks, planner and all, and the server's
// own answer follows quietly: the same as the copy, nothing is drawn again; different, the page
// takes it in place (took). Without a copy the list shows as of the last sync meanwhile.

// Where the page is, by platform.json's answer or the copy kept of it; no answer (at is null): a
// page that does not save. A public copy serves no files (LIVE stays false).
function setPlace(at){
  REMOTE = !!at?.remote;
  PUBLIC = !!at?.public;
  LIVE = !!at && !PUBLIC;
  WRITE = at ? 'local' : null;
}
// The first drawing: the list as of the last sync, or (copy) with the marks and tasks kept from the
// last visit and the ✓ buttons where the page saved then.
function drawFirst(copy){
  tasks = copy ? copy.tasks : null;
  rebuild();
  marks = copy ? copy.marks : syncedMarks();
  if (PHONE) WRITE = copy ? 'cloud' : null; else setPlace(copy?.at);
  // Your Mac's server or a platform is asked below, unless the page is the phone site or a file on
  // disk: no read-only banner meanwhile.
  PROBING = !PHONE && !LOCAL_FILES;
  render();
}
// The last sync shows once it is known whether Sync now goes with it, so the two appear together.
const showSyncbox = () => { $('#syncbox').hidden = false; };
function start(){
  let copy = keptState();
  try { drawFirst(copy); } catch (err) {
    // A copy that cannot be drawn is no copy: as on a first visit.
    if (!copy) throw err;
    console.error(err);
    kept.drop('state');
    drawFirst(copy = null);
  }
  setTimeout(() => kept.tidy(), 3000);
  if (PHONE || LOCAL_FILES) { showSyncbox(); emit('ready'); }
  if (LOCAL_FILES) return nowKnown();
  // Drawn from the copy: what goes with a page that saves shows with it.
  if (copy && PHONE) $('#fab').hidden = false;
  if (copy && !PHONE) { enableServerFeatures(); showSyncbox(); emit('ready'); }
  lastAt = copy?.at ?? platformCache();
  askWhere(copy, false);
}
// The first questions: where the page is and what is stored. The phone site: the cloud database
// saves marks and tasks when it is connected; without it the page stays a read-only view. Anywhere
// else your Mac's server answers api/marks and api/tasks, at / on its own port or under a
// platform's prefix, and a platform says in platform.json whether the page was reached from
// another device or is public. Asked at the start (copy: what the page was drawn from), and again
// (again, with no copy) while they have not been answered ("asked again", below): then each answer
// tells the planner where the page saves ('ready'), which turns it on once the page does.
let asking = false;
let lastAt = null;         // where the page was last known to be: the copy's place, then each answer's
// Without a copy (a first School visit, one older than the copy lasts, or the visit after a failed
// answer), the platform's own word as this browser keeps it for the app switch: bar.js keepPlatform
// and QuantPrep's pages write it with "public" on the public site. Only that mark is read, so a
// platform.json that fails there for a moment does not turn the page into another device.
function platformCache(){
  try { return JSON.parse(localStorage.getItem('qp.platform'))?.public === true ? {remote: true, public: true} : null; } catch { return null; }
}
// Asked, and not answered (no signal, or a site that could not answer for a moment): read-only for
// now, the page says so (stats) and asks again by itself ("asked again"). Never on the phone site.
let unreached = false;
function askWhere(copy, again){
  asking = true;
  // bar.js asked platform.json already, for the app switch: its answer serves the first time.
  const first = !again && window.schoolHubPlatform;
  const where = PHONE ? null : (first || fetch('platform.json', {cache: 'no-store'})).then(r => platformMode(r, lastAt))
    .catch(() => lastAt?.public === true ? {remote: true, public: true} : {remote: true, public: false});
  // (The tasks not answering alone leaves those of the last sync, as it always did.)
  const asked = PHONE ? cloudApi()
    : Promise.all([getJson('api/marks'), where, getJson('api/tasks').catch(() => null)]).then(([m, at, t]) => ({marks: m, tasks: t?.tasks ?? null, at}));
  const sent = saves;      // (a save leaves before the answer only when the page is put away: "asking and saving")
  asked.then(got => {
    // Another place than the copy's (or no copy): the page is drawn again whatever the marks are.
    const moved = !copy || (!PHONE && !same(copy.at, got.at));
    asking = unreached = false;
    askTries = 0;
    if (!PHONE) lastAt = got.at;
    if (again) window.dispatchEvent?.(new Event('qp:placed'));   // bar.js: the app switch, if it was not answered either
    if (PHONE) WRITE = 'cloud'; else setPlace(got.at);
    placed = true;
    keepState();
    PROBING = false;
    if (PHONE) $('#fab').hidden = false; else enableServerFeatures();
    // A save that left before this answer may be newer than the marks and tasks in it, as on
    // coming back to a tab: they are asked for again (reloadState) rather than taken.
    if (saves !== sent) { if (moved) refresh(); reloadState(); }
    else if (!took(got.marks, got.tasks) && moved) refresh();
    // The data.js of that start could not be had either: now that the page saves, its look asks.
    if (again && !dataAt) lookAtSync(true);
  }, () => {
    // Asked, and not answered: drawn again without the banner's wait, so a page that cannot save
    // says so (that it will try again, but on the phone site). One drawn from a copy goes back to
    // what it is without it.
    asking = false;
    unreached = !PHONE;
    PROBING = false;
    if (copy) forgetCopy(); else render();
    askAgain();
  }).finally(() => {
    if (!copy && !PHONE) { showSyncbox(); emit('ready'); }
    nowKnown();
  });
}
// ---- asked again ----
// One failed first answer (the app opened with no signal, or the site busy for a moment) would
// leave the page read-only until it is loaded again, which an app on a phone's Home Screen never
// is by itself. So the questions are asked again: after a pause that grows, while the page is on
// show; at once when it comes back on show (backOnShow) and when the device is back online. Never
// on the phone site or from disk, and never once answered.
const ASK_AGAIN_MS = [3000, 10000, 30000, 60000, 300000];
let askTimer = 0, askTries = 0;
function askAgain(atOnce = false){
  clearTimeout(askTimer);
  askTimer = 0;
  if (!unreached || asking) { if (!unreached) askTries = 0; return; }
  if (atOnce === true && !document.hidden) return askWhere(null, true);
  if (!document.hidden) askTimer = setTimeout(() => askAgain(true), ASK_AGAIN_MS[Math.min(askTries++, ASK_AGAIN_MS.length - 1)]);
}
// Back online: whatever was not had is asked for at once, the first questions, data.js with nothing
// drawn (dataAgain), or the data.js a drawn page could not have (its look).
window.addEventListener('online', () => { askAgain(true); dataAgain(true); if (D && !dataAt && !unreached) lookAtSync(true); });
// The server did not answer after all: the page as it is without the copy, which cannot save (a
// change made meanwhile fails as a save does, and is put back). The copy goes: the next visit asks
// first, as a first visit does.
function forgetCopy(){
  kept.drop('state');
  tasks = null;
  rebuild();
  marks = syncedMarks();
  if (PHONE) WRITE = null; else setPlace(null);
  $('#fab').hidden = syncBtn.hidden = true;
  if (drawerId !== null && !byId[drawerId]) closeDrawer();
  plannerState = PHONE ? plannerState : 'off';
  refresh();
}
// ---- data.js asked again ----
// A visit with nothing kept to draw (a first one, or one whose copy has run out) whose data.js
// could not be had has no list, and nothing else asks for it: the first questions wait for the data.
// So data.js itself is asked for again, after the same growing pauses while the page is on show, and
// at once when it comes back on show (backOnShow) and when the device is back online; once read, the
// page starts as it would have. Never from disk.
let dataTimer = 0, dataTries = 0, dataAsking = false;
async function dataAgain(atOnce = false){
  clearTimeout(dataTimer);
  dataTimer = 0;
  if (D || LOCAL_FILES || dataAsking) return;
  if (atOnce !== true || document.hidden) {
    if (!document.hidden) dataTimer = setTimeout(() => dataAgain(true), ASK_AGAIN_MS[Math.min(dataTries++, ASK_AGAIN_MS.length - 1)]);
    return;
  }
  dataAsking = true;
  const asked = Date.now();
  const text = await dataText(), fresh = text === null ? null : readData(text);
  dataAsking = false;
  if (D) return;
  if (!fresh) return dataAgain();
  dataAt = asked;
  D = fresh;
  start();
  keepData(JSON.stringify(fresh));
}

// data.js: here before this file ran, or awaited (its script's load or error, or the window's load
// when that was missed). Its text, as JSON, is what is kept, and what tells a new sync from the copy.
let shownData = null;      // the kept copy's text, while the page shows that copy
let dataSeen = false;
function keepData(text){
  const had = kept.get('data');
  // (Kept again once a day though nothing changed, so a copy in use does not run out of time.)
  if (had?.text === text && Date.now() - had.at < 864e5) return;
  if (dataShaped(D)) kept.write('data', text); else kept.drop('data');
}
// Another sync's data than the page shows, taken in place: the list is built and drawn from it with
// the marks and tasks the page has, and an open drawer stays unless its item is gone. For data.js
// when it follows the copy a visit opened from (dataHere), and for a sync that ran while the page
// was open ("sync now": newData).
function takeData(fresh){
  D = fresh;
  rebuild();
  if (!WRITE) marks = syncedMarks();
  if (drawerId !== null && !byId[drawerId]) closeDrawer();
  refresh();
}
function dataHere(){
  if (dataSeen) return;
  dataSeen = true;
  const fresh = window.SCHOOL_DATA;
  if (!fresh) {
    // No data.js to be had. A page drawn from the copy stays as it is, under the copy's own sync
    // time, and its next look asks for data.js whatever sync it hears of (dataAt 0: none has been
    // read). With nothing to draw, it says what to do (on the public site, that it will try again:
    // there is no sync.py to run on a phone) and asks again by itself.
    dataAt = 0;
    if (!D) {
      $('#main').innerHTML = platformCache()
        ? '<p class="empty">Couldn\'t load School. It tries again by itself, and when you come back.</p>'
        : '<p class="empty">No data yet. Run <code>python3 sync.py</code> in the SchoolHub folder.</p>';
      dataAgain();
    }
    return;
  }
  const text = LOCAL_FILES ? '' : JSON.stringify(fresh);
  if (!D) { D = fresh; start(); }
  // A newer sync than the copy the page was drawn from.
  else if (D !== fresh && text !== shownData) takeData(fresh);
  shownData = null;
  if (!LOCAL_FILES) keepData(text);
}
if (!D) {
  const had = LOCAL_FILES ? null : kept.get('data');
  let copy = null;
  try { copy = had && JSON.parse(had.text); } catch {}
  if (dataShaped(copy)) {
    D = copy;
    shownData = had.text;
    try { start(); } catch (err) {
      // A copy that cannot be drawn is no copy: the page waits for data.js, as on a first visit.
      console.error(err);
      kept.drop('data');
      D = shownData = null;
      $('#main').innerHTML = '';
    }
  }
  const script = document.querySelector('script[src="data.js"]');
  script?.addEventListener('load', dataHere);
  script?.addEventListener('error', dataHere);
  if (document.readyState === 'complete') dataHere(); else window.addEventListener('load', dataHere);
} else {
  start();
  // Kept for the next visit once the page is drawn.
  setTimeout(dataHere, 0);
}
