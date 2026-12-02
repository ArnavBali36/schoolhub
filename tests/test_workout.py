"""A task that is a workout (server.py, "workouts"): its cleaning on this Mac's server and the phone
view, held to tests/workout_vectors.json (QuantPrep's public site keeps an exact copy and is held to
it too); the marks of the things checked, which the door lets through as any mark and the Mac's
server takes away once their day is more than a week past; the sync that carries both to data.js;
and the page's checklist, whose last check marks the day done and whose every change is one step
to undo. Standard library only (Node for the page and the phone view); no real database.

    python3 -m unittest discover tests
"""
import json
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

TESTS = Path(__file__).resolve().parent
REPO = TESTS.parent
sys.path.insert(0, str(TESTS))
sys.path.insert(0, str(REPO))
import test_dashboard as td  # noqa: E402  (its helpers: the page's source, Node, the undo harness)
import test_seed as ts  # noqa: E402  (its server.py, with no cloud, and FakeDb)
import test_state_api as tsa  # noqa: E402  (the phone view's function, run in Node)

import sync  # noqa: E402

server = ts.server
VECTORS = json.loads((TESTS / "workout_vectors.json").read_text(encoding="utf-8"))
WORDS = {
    "workout must be an object",
    "workout needs at least one day's session",
    "a workout's day is a weekday from 0 (Sunday) to 6",
    "a workout's session must be an object with a title and items",
}


def body(v):
    """The task a vector is: a name, and its workout and repeat where it has them."""
    return {"name": "Gym", **{k: v[k] for k in ("workout", "repeat") if k in v}}


class VectorTest(unittest.TestCase):
    """server.py's clean_task, by the shared vectors."""

    def test_there_are_vectors_for_every_rule_each_with_a_note_of_its_own(self):
        self.assertGreaterEqual(len(VECTORS), 60)
        self.assertEqual(len({v["note"] for v in VECTORS}), len(VECTORS))
        self.assertTrue(WORDS <= {v.get("error") for v in VECTORS})
        self.assertTrue(all(("want" in v) != ("error" in v) for v in VECTORS))

    def test_every_vector(self):
        for v in VECTORS:
            with self.subTest(v["note"]):
                task, error = server.clean_task(json.loads(json.dumps(body(v))), None)
                if "error" in v:
                    self.assertEqual((task, error), (None, v["error"]))
                    continue
                self.assertIsNone(error)
                self.assertEqual({"workout": task.get("workout"), "repeat": task.get("repeat")}, v["want"])
                # Only a task with a workout has the key, after its repeat; its days in order.
                self.assertEqual("workout" in task, v["want"]["workout"] is not None)
                if task.get("workout"):
                    self.assertEqual(list(task)[-2:], ["repeat", "workout"])
                    self.assertEqual(json.dumps(task["workout"]), json.dumps(v["want"]["workout"]))
                    self.assertIsNone(task["due_at"])

    def test_the_learners_plan_shows_every_day(self):
        plan = next(v for v in VECTORS if v["note"].startswith("the learner's plan"))
        sessions = plan["want"]["workout"]["sessions"]
        self.assertEqual([sessions[d]["title"] for d in "0123456"],
                         ["Easy run", "Upper", "Lower", "Upper", "Lower", "Easy run", "4 x 4 intervals"])
        self.assertEqual([len(sessions[d]["items"]) for d in "0123456"], [1, 6, 4, 6, 4, 1, 3])
        self.assertEqual(plan["want"]["repeat"], {"days": [0, 1, 2, 3, 4, 5, 6], "until": None})


@unittest.skipUnless(tsa.NODE, "needs Node to run vercel/api/state.js")
class PhoneViewTest(unittest.TestCase):
    """The phone view's function (vercel/api/state.js) cleans a workout as server.py does."""

    def test_every_vector_through_the_request(self):
        got = tsa.run(r"""
(async () => {
  const out = [];
  for (const v of JSON.parse(process.argv[2])) {
    const body = {action: 'task', name: 'Gym'};
    for (const k of ['workout', 'repeat']) if (k in v) body[k] = v[k];
    const [status, answer] = await call(body);
    out.push(status === 200 ? {status, workout: answer.task.workout ?? null, repeat: answer.task.repeat ?? null, keys: Object.keys(answer.task)}
                            : {status, error: answer.error});
  }
  console.log(JSON.stringify(out));
})();
""", json.dumps(VECTORS))
        self.assertEqual(len(got), len(VECTORS))
        for v, g in zip(VECTORS, got):
            with self.subTest(v["note"]):
                if "error" in v:
                    self.assertEqual(g, {"status": 400, "error": v["error"]})
                    continue
                self.assertEqual({"workout": g["workout"], "repeat": g["repeat"]}, v["want"])
                self.assertEqual("workout" in g["keys"], v["want"]["workout"] is not None)

    def test_a_things_check_is_any_mark_at_the_door(self):
        out = tsa.run(r"""
(async () => {
  const tid = 'task:ab12cd34ef56', out = {};
  for (const day of ['2026-12-02', '2020-01-01', '2099-01-01']) {
    const id = `${tid}@${day}~3`;
    out[day] = [handler.dailyGuard(id, true, '2026-12-02'), handler.dailyGuard(id, false, '2026-12-02'),
                id in (await call({action: 'mark', id, done: true}))[1].marks, id in (await call({action: 'mark', id, done: false}))[1].marks];
  }
  console.log(JSON.stringify(out));
})();
""")
        self.assertEqual(out, {d: [None, None, True, False] for d in ("2026-12-02", "2020-01-01", "2099-01-01")})


class ServerMarksTest(unittest.TestCase):
    """The marks of things checked: through the door as any mark, and taken away by the Mac's server
    once their day is more than a week past, in the request that folds old ✓ marks or in one of
    their own (server.py, tidy_daily)."""

    TID = "task:gym000000001"
    TODAY = date(2026, 12, 20)

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        state = Path(self.tmp.name) / "state"
        state.mkdir()
        self.saved = {k: getattr(server, k) for k in ("CLOUD", "FILES", "SEEDED_FILE", "BACKUPS", "SEEDED", "log")}
        server.FILES = {name: state / f"{name}.json" for name in ("marks", "tasks", "plan")}
        server.SEEDED_FILE = state / "cloud-seeded.json"
        server.BACKUPS = state / "backups"
        server.SEEDED = {"marks": True, "tasks": True, "plan": True}
        self.logged = []
        server.log = self.logged.append

    def tearDown(self):
        for k, v in self.saved.items():
            setattr(server, k, v)
        self.tmp.cleanup()

    def use(self, marks):
        db = ts.FakeDb(marks=marks)
        server.CLOUD = db
        server.write_state(server.FILES["marks"], marks)
        return db

    def subs(self, day, n=3):
        return {f"{self.TID}@{day}~{i}": {"marked_at": day + "T18:00:00+00:00"} for i in range(n)}

    def test_the_door_lets_a_things_check_through_whatever_its_day(self):
        for day in ("2026-12-20", "2020-01-01", "2099-12-31", "2026-02-30"):
            for done in (True, False):
                self.assertIsNone(server.daily_guard(f"{self.TID}@{day}~4", done, self.TODAY))
        # Its day's own ✓ is a daily ✓ as ever.
        self.assertEqual(server.daily_guard(f"{self.TID}@2020-01-01", True, self.TODAY), "bad day")
        self.assertFalse(server.DAILY_MARK.fullmatch(f"{self.TID}@2026-12-20~0"))

    def test_checks_of_days_more_than_a_week_past_go_in_one_request_of_their_own(self):
        marks = {**self.subs("2026-12-12"), **self.subs("2026-12-13", 2), **self.subs("2026-12-19"),
                 f"{self.TID}@2026-12-12": {"marked_at": "x"}, "canvas:1": {"marked_at": "x"}}
        db = self.use(marks)
        server.tidy_daily(self.TODAY)
        self.assertEqual(db.calls, [("get_all", "marks"), ("remove_many", tuple(self.subs("2026-12-12")))])
        # A week ago to the day is kept, as a daily ✓ of that day can still be taken back; the day's
        # own ✓ stays (it is a week from being folded).
        self.assertEqual(set(db.data["marks"]), {*self.subs("2026-12-13", 2), *self.subs("2026-12-19"), f"{self.TID}@2026-12-12", "canvas:1"})
        self.assertEqual(server.read_state(server.FILES["marks"]), db.data["marks"])
        db.calls.clear()
        server.tidy_daily(self.TODAY)
        self.assertEqual(db.calls, [("get_all", "marks")])

    def test_with_a_fold_they_go_in_the_folds_own_request(self):
        old = ["2026-11-23", "2026-11-24"]
        marks = {**{f"{self.TID}@{d}": {"marked_at": "x"} for d in old}, **self.subs("2026-11-23"), **self.subs("2026-12-19", 1)}
        db = self.use(marks)
        server.tidy_daily(self.TODAY)
        self.assertEqual([c[0] for c in db.calls], ["get_all", "put", "get_all", "remove_many"])
        self.assertEqual(db.calls[3], ("remove_many", (f"{self.TID}@2026-11-23", f"{self.TID}@2026-11-24", *self.subs("2026-11-23"))))
        self.assertEqual(db.data["marks"][self.TID + "@done"]["days"], ["2026-11-23..2026-11-24"])
        self.assertEqual(set(db.data["marks"]), {self.TID + "@done", *self.subs("2026-12-19", 1)})

    def test_nothing_goes_when_the_database_cannot_be_read(self):
        db = self.use(self.subs("2026-11-01"))
        db.reads = 0
        server.tidy_daily(self.TODAY)
        self.assertEqual(db.calls, [("get_all", "marks")])
        self.assertEqual(len(db.data["marks"]), 3)

    def test_a_removal_that_fails_is_said_and_never_raised(self):
        db = self.use(self.subs("2026-11-01"))
        db.fail_removes = 1
        server.tidy_daily(self.TODAY)
        self.assertEqual(len(db.data["marks"]), 3)
        self.assertEqual(len(self.logged), 1)

    def test_a_check_with_no_real_day_or_place_is_left_as_it_is_unless_its_day_is_past(self):
        odd = {f"{self.TID}@2026-11-01~": {}, f"{self.TID}@2026-11-01~123": {}, f"{self.TID}@soon~1": {}, "canvas:1@2026-11-01~1": {}}
        self.assertEqual(server.old_sub_checks(odd, self.TODAY), [])
        self.assertEqual(server.old_sub_checks({f"{self.TID}@2026-02-30~1": {}}, self.TODAY), [f"{self.TID}@2026-02-30~1"])


class SyncTest(unittest.TestCase):
    """sync.py carries a workout into data.js with its task, and bakes the marks of things checked."""

    def test_a_task_keeps_its_workout(self):
        workout = {"sessions": {"1": {"title": "Upper", "items": [{"name": "Bench", "detail": "3 x 6-10"}]}}}
        tasks = {"task:gym000000001": {"id": "task:gym000000001", "name": "Gym", "course_id": "personal", "due_at": None,
                                       "repeat": {"days": [1], "until": None}, "workout": workout},
                 "task:milk00000001": {"id": "task:milk00000001", "name": "Milk", "due_at": None, "workout": "no plan"}}
        courses = []
        with mock.patch.object(sync, "load_user_state", lambda name: tasks):
            sync.add_tasks(courses, None)
        got = {a["id"]: a for a in courses[0]["assignments"]}
        self.assertEqual(got["task:gym000000001"]["workout"], workout)
        self.assertNotIn("workout", got["task:milk00000001"])

    def test_the_checks_are_baked_with_the_days(self):
        tid = "task:gym000000001"
        marks = {f"{tid}@2026-12-02~0": {"marked_at": "t", "name": "Bench"}, f"{tid}@2026-12-02~19": {"marked_at": "t"},
                 f"{tid}@2026-12-02": {"marked_at": "t"}, f"{tid}@2026-12-02~": {"marked_at": "t"},
                 f"{tid}@2026-12-02~123": {"marked_at": "t"}, f"{tid}@done~1": {"marked_at": "t"}}
        self.assertEqual(sync.daily_marks(marks), {f"{tid}@2026-12-02~0": {"marked_at": "t"}, f"{tid}@2026-12-02~19": {"marked_at": "t"},
                                                   f"{tid}@2026-12-02": {"marked_at": "t"}})


# The page's checklist: the daily section, the workouts section and the undo history, with the
# server stood in for as the undo tests stand it in (marks kept, each request recorded).
PAGE = td.UNDO_PAGE + r"""
let WRITE = 'local', clock = 0, down = false;
const leaving = new Promise(() => {});
const server = {marks: {}}, sent = [];
const copy = v => JSON.parse(JSON.stringify(v));
const stamp = () => '2026-11-11T10:00:' + String(clock++).padStart(2, '0') + '+00:00';
const api = async (path, body) => {
  await null;
  if (down) throw new Error('down');
  sent.push([body.done ? '+' : '-', body.id.replace(/^.*@[0-9-]+/, '')]);
  if (body.done) server.marks[body.id] = {marked_at: body.marked_at || stamp(), name: body.name ?? null};
  else delete server.marks[body.id];
  return copy(server.marks);
};
const getJson = async path => { if (down) throw new Error('down'); return copy(server.marks); };
const cloudApi = async () => { throw new Error('not here'); };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
let byId = {};
"""


def page_script():
    js = td.JS
    daily = js[js.index("// ---- daily tasks ----"):js.index("// ---- end of daily tasks ----")]
    workouts = js[js.index("// ---- workouts ----"):js.index("// ---- end of workouts ----")]
    return "\n".join([PAGE, daily, td.source_of("const turns = {};"), td.source_of("const backend = {"),
                      td.source_of("async function setMark(id, done, as){"), td.source_of("const unsavedMark = {};"),
                      td.undo_section(), workouts])


@unittest.skipUnless(td.NODE, "needs Node to run dashboard.js")
class PageTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.out = td.run_node(page_script() + r"""
const wd = new Date().getDay(), today = dayKey();
const items = [{name: 'Incline bench', detail: '3 x 6-10'}, {name: 'Lat pulldown', detail: '3 x 8-12'}, {name: 'Lateral raise', detail: ''}];
const task = {id: 'task:gym000000001', name: 'Gym', is_task: true, due_at: null, repeat: {days: [wd], until: null},
  workout: {sessions: {[wd]: {title: 'Upper', items}, [(wd + 1) % 7]: {title: 'Lower', items: []}}}};
const a = {...dailyItem(task), course: {short: 'Personal'}};
byId[a.id] = a;
const day = a.id, sub = n => subId(day, n);
const has = () => [day, sub(0), sub(1), sub(2)].map(id => id in server.marks ? 1 : 0).join('');
const settle = async () => { await Promise.all([...steps.undo, ...steps.redo].map(s => s.settled)); await new Promise(r => setTimeout(r, 0)); };
const last = () => toasts[toasts.length - 1];
const out = {name: a.name, day, task: a.task_id, rest: dailyItem({...task, repeat: {days: [(wd + 2) % 7], until: null}}).name,
  plain: dailyItem({...task, workout: undefined}).name};
(async () => {
  out.drawn = {under: workoutUnder(a), count: workoutCount(a), block: workoutBlock(a)};
  // One by one: the last thing checked marks the day, sent after it.
  toggleSub(sub(0)); out.shownAtOnce = [sub(0) in marks, last()]; await settle();
  toggleSub(sub(1)); await settle();
  sent.length = 0;
  toggleSub(sub(2)); out.doneAtOnce = [day in marks, last()]; await settle();
  out.done = {has: has(), sent: [...sent], steps: steps.undo.map(s => s.label), under: workoutUnder(a), count: workoutCount(a)};
  // Undo takes the day's ✓ away first, then the thing; redo makes the thing, then the day.
  sent.length = 0; await travel('undo');
  out.undone = {has: has(), sent: [...sent], toast: last()};
  sent.length = 0; await travel('redo');
  out.redone = {has: has(), sent: [...sent], toast: last()};
  // One unchecked takes the day's ✓ away with it.
  sent.length = 0; toggleSub(sub(1)); await settle();
  out.unchecked = {has: has(), sent: [...sent], toast: last()};
  // The item's own ✓: every thing and the day; taken away, all of it; undone, back with their times.
  sent.length = 0; toggleMark(day); out.allAtOnce = Object.keys(marks).filter(k => k.startsWith(day)).length; await settle();
  out.ticked = {has: has(), sent: [...sent], toast: last()};
  const times = copy(server.marks);
  sent.length = 0; toggleMark(day); await settle();
  out.cleared = {has: has(), sent: [...sent], toast: last()};
  await travel('undo');
  out.back = {has: has(), same: Object.keys(times).every(k => JSON.stringify(server.marks[k]) === JSON.stringify(times[k]))};
  // Folded by hand stays folded; opened by hand stays open, done or not.
  wkFolded.set(day, true); out.foldedByHand = workoutUnder(a).includes(' open>');
  wkFolded.set(day, false); out.openByHand = workoutUnder(a).includes(' open>');
  wkFolded.clear();
  // Changed on another device since: the way back changes nothing. (The step before is the item's
  // own ✓, which checked the one thing not checked then and marked the day.)
  delete server.marks[sub(1)];
  const before = has();
  await travel('undo');
  out.conflict = [last(), has() === before];
  // A save that fails: the page shows the marks as they were, says so, and keeps no step.
  steps.undo.length = steps.redo.length = 0;
  marks = copy(server.marks); down = true;
  toggleSub(sub(2)); await settle();
  out.failed = {asStored: JSON.stringify(Object.keys(marks).sort()) === JSON.stringify(Object.keys(server.marks).sort()), toast: last(), steps: steps.undo.length, unsaved: Object.keys(unsavedMark).length};
  down = false;
  // Read only: the checklist's buttons are there, and do nothing.
  WRITE = null; out.readOnly = checklist(a).split('disabled').length - 1; const n = sent.length; toggleSub(sub(0)); out.readOnlySent = sent.length - n;
  console.log(JSON.stringify(out));
})();
""")

    def test_on_its_days_it_is_named_for_the_days_session(self):
        o = self.out
        self.assertEqual(o["name"], "Gym · Upper")
        self.assertEqual(o["task"], "task:gym000000001")
        self.assertTrue(o["day"].startswith("task:gym000000001@"))
        self.assertEqual(o["rest"], "Gym")      # a day with no session: the task's own name, and no checklist
        self.assertEqual(o["plain"], "Gym")

    def test_its_checklist_is_drawn_under_the_row_on_the_row_and_in_the_drawer(self):
        d = self.out["drawn"]
        self.assertIn('<details class="wk-under" open>', d["under"])
        self.assertEqual(d["under"].count('class="wk-item'), 3)
        self.assertIn('data-sub="' + self.out["day"] + '~2"', d["under"])
        self.assertIn('aria-pressed="false"', d["under"])
        self.assertIn('<span class="wk-detail">3 x 6-10</span>', d["under"])
        self.assertEqual(d["under"].count('class="wk-detail"'), 2)   # none for a thing with no detail
        self.assertEqual(d["count"], '<small class="wk-count">0 of 3</small>')
        self.assertTrue(d["block"].startswith("<h4>Upper · 0 of 3</h4>"))

    def test_the_last_check_marks_the_day_and_says_its_run(self):
        o = self.out
        self.assertEqual(o["shownAtOnce"], [True, "Checked “Incline bench” · 1 of 3 [Undo]"])
        self.assertEqual(o["doneAtOnce"], [True, "Workout done: “Gym · Upper” · 1 day in a row [Undo]"])
        self.assertEqual(o["done"]["has"], "1111")
        self.assertEqual(o["done"]["sent"], [["+", "~2"], ["+", ""]])
        self.assertEqual(o["done"]["steps"], ["checked “Incline bench”", "checked “Lat pulldown”", "checked “Lateral raise”"])
        # Done: folded, with every thing checked.
        self.assertIn('<details class="wk-under">', o["done"]["under"])
        self.assertEqual(o["done"]["count"], '<small class="wk-count">3 of 3</small>')

    def test_a_check_is_undone_and_redone_as_one_change(self):
        o = self.out
        self.assertEqual(o["undone"], {"has": "0110", "sent": [["-", ""], ["-", "~2"]], "toast": "Undid: checked “Lateral raise” [Redo]"})
        self.assertEqual(o["redone"], {"has": "1111", "sent": [["+", "~2"], ["+", ""]], "toast": "Redid: checked “Lateral raise” [Undo]"})

    def test_one_unchecked_takes_the_days_tick_away_first(self):
        self.assertEqual(self.out["unchecked"], {"has": "0101", "sent": [["-", ""], ["-", "~1"]],
                                                 "toast": "Unchecked “Lat pulldown” · 2 of 3 [Undo]"})

    def test_the_items_own_tick_checks_and_clears_them_all(self):
        o = self.out
        self.assertEqual(o["allAtOnce"], 4)
        self.assertEqual(o["ticked"], {"has": "1111", "sent": [["+", "~1"], ["+", ""]], "toast": "Workout done: “Gym · Upper” · 1 day in a row [Undo]"})
        self.assertEqual(o["cleared"], {"has": "0000", "sent": [["-", ""], ["-", "~0"], ["-", "~1"], ["-", "~2"]], "toast": "Unmarked “Gym · Upper” [Undo]"})
        # Put back as they were: the same marks, with the times they were made.
        self.assertEqual(o["back"], {"has": "1111", "same": True})

    def test_folding_by_hand_is_kept(self):
        self.assertFalse(self.out["foldedByHand"])
        self.assertTrue(self.out["openByHand"])

    def test_a_change_made_elsewhere_since_is_not_overwritten(self):
        self.assertEqual(self.out["conflict"], ["Can't undo: marked “Gym · Upper” done. It was changed somewhere else since.", True])

    def test_a_failed_save_leaves_nothing_behind(self):
        self.assertEqual(self.out["failed"], {"asStored": True, "toast": "Couldn't save. Check your connection and try again.", "steps": 0, "unsaved": 0})

    def test_a_page_that_cannot_save_shows_the_checklist_and_sends_nothing(self):
        self.assertEqual(self.out["readOnly"], 3)
        self.assertEqual(self.out["readOnlySent"], 0)


@unittest.skipUnless(td.NODE, "needs Node to run dashboard.js")
class FormTest(unittest.TestCase):
    """The task form's week, dashboard.js's own, with the form stood in for: an empty week is refused
    on Monday's title, and that saying never holds the form once the week or the repeat changes (a
    browser holds a form's Save while any field of it says something)."""

    @classmethod
    def setUpClass(cls):
        js = td.JS
        week = js[js.index("// ---- a workout in the task form ----"):js.index("// ---- end of a workout in the task form ----")]
        cls.out = td.run_node(r"""
class El {
  constructor(){ this.on = {}; this.dataset = {}; this.checked = false; this.hidden = false; this.innerHTML = ''; }
  addEventListener(type, fn){ (this.on[type] ||= []).push(fn); }
  fire(type, target){ for (const fn of this.on[type] || []) fn({target}); }
  setAttribute(){} closest(){ return this; } after(){}
}
const document = {createElement: () => new El()};
const els = {'#tRepeat': new El(), '#tWorkout': new El(), '#tDays': new El(), '#tName': {value: 'Gym', focus(){}}, '#tDate': {value: ''},
  '#tTime': {value: ''}, '#tCourse': {value: 'personal'}, '#tNotes': {value: ''}, '#tPinned': {checked: false}, '#tUntil': {value: ''},
  '#taskForm button[type="submit"]': {}};
const $ = sel => els[sel] || null;
const esc = s => String(s ?? ''), markEmoji = () => {}, showRepeat = () => {};
const firstDay = {setCustomValidity(){}, reportValidity(){}};
const taskDialog = {close(){}, querySelectorAll: () => [], querySelector: () => firstDay};
let editingTask = null, taskForms = 1, savingTask = false, tasks = {};
const sent = [];
const backend = {saveTask: async body => { sent.push(body); return {task: {id: 'task:1', name: body.name}, tasks: {}}; }};
const toast = () => {}, refreshTasks = () => {}, sameTask = () => false, taskEdit = () => '', taskStep = l => ({l}), addStep = s => s, offerStep = () => null;
""" + week + "\n" + td.source_of("function taskSaving(on){") + "\n" + td.source_of("async function saveTask(e){") + r"""
// Each day's Session title, which can say something, and every other field a stand-in.
const sink = {outerHTML: '', textContent: '', querySelector: () => sink, focus(){}};
const said = {};
const titles = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, {setCustomValidity(s){ said[d] = s; }, reportValidity(){}}]));
wkBox.querySelector = sel => { const m = /data-day="(\d)"\] \[data-wk="title"\]/.exec(sel); return m ? titles[m[1]] : sink; };
wkBox.querySelectorAll = () => Object.values(titles);
const held = () => Object.values(said).some(Boolean);
const day = d => ({dataset: {day: String(d)}, querySelector: () => sink});
const field = (d, wk, value, n) => ({dataset: {wk, ...(n === undefined ? {} : {n: String(n)})}, value, closest: () => day(d), setCustomValidity(){}});
const button = (d, attr) => ({closest: sel => sel === '.wk-day' ? day(d) : sel === attr ? {dataset: {}} : null, matches: () => false});
const press = () => saveTask({preventDefault(){}});
// A new workout, ticked, saved with an empty week.
const refused = async () => {
  showWorkout(null); els['#tRepeat'].checked = false;
  els['#tWorkout'].checked = true; els['#tWorkout'].fire('change');
  const n = sent.length; await press();
  return {sent: sent.length - n, said: said[1], held: held()};
};
const out = {};
(async () => {
  out.first = await refused();
  // Another day given a session: the form is free, and Save sends it.
  wkBox.fire('input', field(2, 'title', 'Lower'));
  out.titled = held();
  wkBox.fire('click', button(2, '[data-wk-add]'));
  wkBox.fire('input', field(2, 'name', 'Squat', 0));
  wkBox.fire('input', field(2, 'detail', '3 x 6-10', 0));
  await press();
  out.saved = sent[sent.length - 1];
  // An exercise added, a day copied, the workout or the repeat unticked: each frees the form.
  await refused(); wkBox.fire('click', button(4, '[data-wk-add]')); out.added = held();
  await refused(); wkBox.fire('change', {matches: () => true, value: '', closest: () => day(3)}); out.copied = held();
  await refused(); els['#tWorkout'].checked = false; els['#tWorkout'].fire('change'); out.unworked = held();
  await refused(); els['#tRepeat'].checked = false; els['#tRepeat'].fire('change'); out.unrepeated = [held(), els['#tWorkout'].checked];
  console.log(JSON.stringify(out));
})();
""")

    def test_an_empty_week_is_refused_on_mondays_title(self):
        self.assertEqual(self.out["first"], {"sent": 0, "said": "Give at least one day a session.", "held": True})

    def test_another_day_given_a_session_frees_the_form_and_saves(self):
        o = self.out
        self.assertFalse(o["titled"])
        self.assertEqual(o["saved"]["workout"], {"sessions": {"2": {"title": "Lower", "items": [{"name": "Squat", "detail": "3 x 6-10"}]}}})
        self.assertEqual(o["saved"]["repeat"], {"days": [2], "until": None})

    def test_any_change_to_the_week_or_the_repeat_frees_the_form(self):
        o = self.out
        self.assertFalse(o["added"])
        self.assertFalse(o["copied"])
        self.assertFalse(o["unworked"])
        self.assertEqual(o["unrepeated"], [False, False])


@unittest.skipUnless(td.NODE, "needs Node to run dashboard.js")
class KeptDoneTest(unittest.TestCase):
    """Today's workout, done, stays in the list with its checklist folded; other done items wait
    under Show done, and Show done does not count the workout among them."""

    def test_a_done_workout_stays_and_is_not_counted_as_hidden(self):
        KEPT = "const keptDone = a => a.daily && !!a.session;"
        self.assertIn(KEPT, td.JS)
        out = td.run_node(r"""
const state = {showDone: false};
const isDone = a => !!a.done, needsAttention = () => false;
""" + KEPT + "\n" + td.source_of("function visible(){")
            + "\n" + td.source_of("function doneToggle(items){") + r"""
const gym = {daily: true, session: {title: 'Upper'}, done: true}, read = {daily: true, done: true}, essay = {done: true}, open = {daily: true, session: {}};
const vis = visible();
console.log(JSON.stringify({shown: [gym, read, essay, open].map(a => !!vis(a)), toggle: doneToggle([gym, read, essay, open])}));
""")
        self.assertEqual(out["shown"], [True, False, False, True])
        self.assertIn("Show 2 done", out["toggle"])


@unittest.skipUnless(td.NODE, "needs Node to run dashboard.js")
class DoneTodayTest(unittest.TestCase):
    """A daily task done today leaves the top of the list for Done today at its end; one not done,
    or not on today, stays under Daily."""

    def test_done_dailies_go_to_the_end(self):
        DONE = "const doneToday = a => !!a.daily && !a.off && isDone(a);"
        self.assertIn(DONE, td.JS)
        out = td.run_node(r"""
const isDone = a => !!a.done, needsAttention = () => false, pinnedItem = () => false;
const byDue = () => 0, listOrder = () => 0, dayDiff = () => 0, D = {generated_at: 'x'};
const doneToggle = () => '', row = a => `[${a.name}]`;
""" + DONE + "\n" + td.source_of("function upcomingView(vis){") + r"""
var all = [
  {name: 'Gym', daily: true, off: false, done: true, created_at: '1'},
  {name: 'Read', daily: true, off: false, done: false, created_at: '2'},
  {name: 'Rest', daily: true, off: true, done: true, created_at: '3'},
  {name: 'Essay', due_at: '2026-12-02T12:00:00Z', done: false},
];
const html = upcomingView(() => true);
console.log(JSON.stringify({heads: [...html.matchAll(/<h2>([^<]*)<\/h2>/g)].map(m => m[1]), html}));
""")
        self.assertEqual(out["heads"], ["Daily · 2", "Today · 1", "Done today · 1"])
        self.assertLess(out["html"].index("[Essay]"), out["html"].index("[Gym]"))
        self.assertLess(out["html"].index("[Read]"), out["html"].index("[Rest]"))


class PageSourceTest(unittest.TestCase):
    """Where the checklist and the form's workout sit in the page's code and its styles."""

    def test_the_row_the_drawer_and_the_items_tick(self):
        js = td.JS
        self.assertIn("${esc(a.name)}${a.daily ? streakBadge(a) : ''}${workoutCount(a)}", js)
        self.assertIn("  </div>${workoutUnder(a)}`;", js)
        self.assertIn("    ${workoutBlock(a)}\n", js)
        self.assertIn("  if (byId[id]?.daily && byId[id].session) return toggleWorkout(id);", js)
        # A thing's button keeps its focus through a drawing, and a task's workout is compared as
        # any of its fields when a save is checked for a change.
        self.assertIn("'data-sub', 'data-fold'", js)
        self.assertIn("'repeat', 'workout'];", js)
        self.assertIn("...(t.workout ? {workout: t.workout} : {})", js)

    def test_the_form_sends_a_workout_with_its_sessions_days(self):
        js = td.JS
        self.assertIn("const workout = $('#tRepeat').checked && $('#tWorkout')?.checked ? formWorkout() : null;", js)
        self.assertIn("days: workout ? Object.keys(workout.sessions).map(Number) : days", js)
        self.assertIn("pinned: false, repeat, ...(workout ? {workout} : {})}", js)
        self.assertIn("const WORKOUT_ITEMS = 20;", js)
        self.assertIn("WORKOUT_ITEMS = 60, 120, 80, 20", (REPO / "server.py").read_text(encoding="utf-8"))

    def test_the_styles_are_one_block_of_tokens(self):
        html = td.HTML
        start, end = html.index("/* ---- the gym ---- */"), html.index("/* ---- end of the gym ---- */")
        block = html[start:end]
        self.assertNotRegex(block, r"#[0-9a-fA-F]{3,8}\b")
        self.assertNotRegex(block, r"rgba?\(|hsla?\(")
        self.assertEqual(html.count("/* ---- the gym ---- */"), 1)
        # A finger's target: 44 px on a screen worked by touch.
        self.assertIn(".wk-item{min-height:44px;", block)


if __name__ == "__main__":
    unittest.main()
