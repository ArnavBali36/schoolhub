"""Checks for server.py and the dashboard page, standard library only:

    python3 -m unittest discover tests

They run against a throwaway folder with a made-up data.js and config.json, never your own
config.json, state/ or data.js, and never the cloud database.
"""
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import types
import unittest
from datetime import date, timedelta
from html.parser import HTMLParser
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO))
# server.py connects to the optional cloud database when it is imported; the tests never do.
NO_CLOUD = "import sys, types; sys.modules['cloud'] = types.SimpleNamespace(connect=lambda: None, seed=lambda *a: None)"
sys.modules["cloud"] = types.SimpleNamespace(connect=lambda: None, seed=lambda *a: None)

PAGE_FILES = ("dashboard.html", "dashboard.js", "theme-init.js", "bar.js", "favicon.svg")
# The day planner's script (docs/planner.md), loaded after dashboard.js; checked once the page has it.
PLANNER = REPO / "planner.js"
FAKE_DATA = 'window.SCHOOL_DATA = {"generated_at": "2026-01-01T00:00:00+00:00", "errors": [], "new_files": [], "courses": []};\n'


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def make_hub(root):
    """A SchoolHub folder inside a School folder: the page's files, made-up data and config."""
    hub = root / "SchoolHub"
    hub.mkdir()
    for name in PAGE_FILES:
        shutil.copy2(REPO / name, hub / name)
    if PLANNER.exists():
        shutil.copy2(PLANNER, hub / "planner.js")
    (hub / "data.js").write_text(FAKE_DATA)
    (hub / "config.json").write_text(json.dumps({"school_root": str(root), "canvas_token": "not-a-real-token"}))
    (hub / "state").mkdir()
    return hub


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.port = free_port()
        os.environ["SCHOOLHUB_PORT"] = str(cls.port)
        import server
        cls.server_mod = server
        cls.tmp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.tmp.name).resolve()
        hub = make_hub(cls.root)
        # Point the server at the throwaway folder.
        server.HUB = hub
        server.MARKS, server.TASKS = hub / "state" / "marks.json", hub / "state" / "tasks.json"
        server.PLAN = hub / "state" / "plan.json"
        server.NOTES = hub / "state" / "notes.json"
        server.FILES = {"marks": server.MARKS, "tasks": server.TASKS, "plan": server.PLAN, "notes": server.NOTES}
        server.CLOUD = None
        course = cls.root / "Some Course"
        course.mkdir()
        (course / "notes.txt").write_text("hello")
        (course / "handout.js").write_text("alert(1)")
        (course / "week1.pdf").write_bytes(b"%PDF-1.4\n")
        (course / "diagram.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')
        (course / ".env").write_text("SECRET=1")
        (cls.root / ".git").mkdir()
        (cls.root / ".git" / "config").write_text("[core]")
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", cls.port), server.Handler)
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.tmp.cleanup()
        os.environ.pop("SCHOOLHUB_PORT", None)

    def request(self, method, path, body=None, headers=None, host=None, full=False):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=5)
        h = {"Host": host or f"127.0.0.1:{self.port}", **(headers or {})}
        conn.request(method, path, body=body, headers=h)
        r = conn.getresponse()
        data = r.read()
        conn.close()
        if full:
            return r.status, {k.lower(): v for k, v in r.getheaders()}, data
        return r.status, r.getheader("Content-Type") or "", data

    def file(self, p, name=None):
        """GET /file?p=<p> (or /file/<name>?p=<p>, as the dashboard links them)."""
        return self.request("GET", ("/file/" + quote(name) if name else "/file") + "?p=" + quote(str(p)), full=True)

    def test_a_sync_from_the_server_adds_its_output_to_state_sync_log(self):
        # Where the page's "Sync failed" points. The throwaway folder has no sync.py, so it fails.
        log = self.server_mod.HUB / "state" / "sync.log"
        log.unlink(missing_ok=True)
        self.server_mod.run_sync()
        self.assertIs(self.server_mod.sync_state["ok"], False)
        text = log.read_text()
        self.assertRegex(text, r"^--- sync from the server, \S+: failed\n")
        self.assertIn("sync.py", text)
        self.assertEqual(self.server_mod.sync_log(), log)
        # Each run adds to it.
        self.server_mod.run_sync()
        self.assertEqual(log.read_text().count("--- sync from the server"), 2)
        log.unlink()

    def test_a_sync_from_the_server_folds_old_daily_marks_too(self):
        # A ✓ made on the public site is stored there and sets off no fold; the Mac's own sync does.
        tid = "task:fold0000000s"
        day = lambda n: (date.today() - timedelta(days=n)).isoformat()
        self.plant({f"{tid}@{day(n)}": {"marked_at": "x"} for n in (21, 20, 2)})
        log = self.server_mod.HUB / "state" / "sync.log"
        self.server_mod.run_sync()          # the throwaway folder has no sync.py: it fails, and still tidies
        marks = json.loads(self.request("GET", "/api/marks")[2])
        self.assertEqual(marks[tid + "@done"]["days"], [f"{day(21)}..{day(20)}"])
        self.assertEqual(sorted(k for k in marks if k.startswith(tid + "@")), sorted([f"{tid}@{day(2)}", tid + "@done"]))
        self.daily_cleanup(tid)
        log.unlink(missing_ok=True)

    def test_pages_served(self):
        pages = [("/", "text/html"), ("/dashboard.html", "text/html"), ("/dashboard.js", "text/javascript"),
                 ("/theme-init.js", "text/javascript"), ("/bar.js", "text/javascript"),
                 ("/data.js", "text/javascript"), ("/favicon.svg", "image/svg+xml")]
        if PLANNER.exists():
            pages.append(("/planner.js", "text/javascript"))
        for path, ctype in pages:
            with self.subTest(path=path):
                status, got, body = self.request("GET", path)
                self.assertEqual(status, 200)
                self.assertTrue(got.startswith(ctype), got)
                self.assertTrue(body)

    def test_port_and_hosts_from_schoolhub_port(self):
        self.assertEqual(self.server_mod.PORT, self.port)
        self.assertEqual(self.server_mod.ALLOWED_HOSTS, {f"127.0.0.1:{self.port}", f"localhost:{self.port}"})
        status, _, _ = self.request("GET", "/", host=f"localhost:{self.port}")
        self.assertEqual(status, 200)

    def test_host_check(self):
        for host in ("evil.example", f"127.0.0.1:{self.port + 1}", "127.0.0.1:8722" if self.port != 8722 else "x"):
            with self.subTest(host=host):
                self.assertEqual(self.request("GET", "/", host=host)[0], 403)
                self.assertEqual(self.request("GET", "/api/marks", host=host)[0], 403)
                self.assertEqual(self.request("POST", "/api/mark", b"{}", {"X-SchoolHub": "1"}, host=host)[0], 403)

    def test_writes_need_the_schoolhub_header(self):
        body = json.dumps({"id": "a1", "done": True}).encode()
        self.assertEqual(self.request("POST", "/api/mark", body, {"Content-Type": "application/json"})[0], 403)
        status, _, data = self.request("POST", "/api/mark", body, {"Content-Type": "application/json", "X-SchoolHub": "1"})
        self.assertEqual(status, 200)
        self.assertIn("a1", json.loads(data))
        self.request("POST", "/api/mark", json.dumps({"id": "a1", "done": False}).encode(), {"X-SchoolHub": "1"})

    def test_config_and_own_folder_never_served(self):
        hub = self.server_mod.HUB
        for path in ("/config.json", "/state/marks.json", "/server.py", "/../config.json"):
            with self.subTest(path=path):
                self.assertEqual(self.request("GET", path)[0], 404)
        for p in (hub / "config.json", hub / "data.js", hub, self.root / ".." / "etc" / "passwd", "/etc/passwd"):
            with self.subTest(file=str(p)):
                for prefix in ("/file?p=", "/file/notes.txt?p="):
                    status, _, body = self.request("GET", prefix + str(p).replace(" ", "%20"))
                    self.assertEqual(status, 404)
                    self.assertNotIn(b"not-a-real-token", body)

    def test_own_folder_never_served_by_another_spelling(self):
        # The Mac's disk ignores case: schoolhub/config.json is SchoolHub/config.json.
        for spelling in ("schoolhub", "SCHOOLHUB", "schoolHub", "./schoolhub", "Some Course/../schoolhub"):
            for rest in ("config.json", "state/marks.json", "server.py"):
                p = f"{self.root}/{spelling}/{rest}"
                with self.subTest(p=p):
                    for name in (None, "notes.txt"):
                        status, _, body = self.file(p, name)
                        self.assertEqual(status, 404)
                        self.assertNotIn(b"not-a-real-token", body)
        self.assertIsNone(self.server_mod.allowed_path(f"{self.root}/schoolhub"))
        self.assertIsNone(self.server_mod.allowed_path(""))
        self.assertIsNone(self.server_mod.allowed_path("a\x00b"))
        for wrong in (123, None, ["x"], {"p": "x"}):  # a JSON body can carry any type
            self.assertIsNone(self.server_mod.allowed_path(wrong))

    def test_open_and_reveal_refuse_the_own_folder(self):
        opened = []
        saved = self.server_mod.subprocess.run
        self.server_mod.subprocess.run = lambda args, **kw: opened.append(args)
        try:
            for path in ("/api/open", "/api/reveal"):
                for p in (f"{self.root}/schoolhub/config.json", f"{self.root}/SchoolHub", f"{self.root}/.git/config"):
                    with self.subTest(path=path, p=p):
                        body = json.dumps({"path": p}).encode()
                        self.assertEqual(self.request("POST", path, body, {"X-SchoolHub": "1"})[0], 404)
            self.assertEqual(opened, [])
            body = json.dumps({"path": str(self.root / "Some Course" / "notes.txt")}).encode()
            self.assertEqual(self.request("POST", "/api/open", body, {"X-SchoolHub": "1"})[0], 200)
            self.assertEqual(len(opened), 1)
        finally:
            self.server_mod.subprocess.run = saved

    def test_hidden_files_never_served(self):
        for p in (self.root / "Some Course" / ".env", self.root / ".git" / "config", self.root / ".git"):
            with self.subTest(p=str(p)):
                self.assertEqual(self.file(p)[0], 404)

    def test_writes_take_a_json_object(self):
        for body in (b"[]", b'"a1"', b"1", b"null"):
            with self.subTest(body=body):
                self.assertEqual(self.request("POST", "/api/mark", body, {"X-SchoolHub": "1"})[0], 400)
        # The server is still answering.
        self.assertEqual(self.request("GET", "/api/marks")[0], 200)

    def post(self, path, body):
        status, _, data = self.request("POST", path, json.dumps(body).encode(), {"X-SchoolHub": "1"})
        return status, json.loads(data) if status == 200 else data

    def test_a_mark_put_back_keeps_the_time_it_was_made(self):
        # The page's undo of taking a mark away sends the mark's own time, so the last sync's
        # answer for that mark (data.js's marked_done) still applies to it.
        made = "2026-10-07T12:00:00.123456+00:00"
        status, marks = self.post("/api/mark", {"id": "canvas:77", "done": True, "name": "HW 7", "course": "15-122", "marked_at": made})
        self.assertEqual(status, 200)
        self.assertEqual(marks["canvas:77"], {"marked_at": made, "name": "HW 7", "course": "15-122"})
        # As the phone view writes a time, too.
        _, marks = self.post("/api/mark", {"id": "canvas:77", "done": True, "marked_at": "2026-10-07T12:00:00.123Z"})
        self.assertEqual(marks["canvas:77"]["marked_at"], "2026-10-07T12:00:00.123Z")
        # A mark made now, as ever, when no time is sent or it is not a past time with a zone.
        _, marks = self.post("/api/mark", {"id": "canvas:77", "done": True, "marked_at": "2026-10-07T12:00:00+00:00"})
        self.assertEqual(marks["canvas:77"]["marked_at"], "2026-10-07T12:00:00+00:00")
        # A mark made now, as ever, when no time is sent or it is not a real past time written that way.
        for given in (None, "", "yesterday", "2026-10-07T12:00:00", "2999-01-01T00:00:00+00:00", 5, ["2026-10-07T12:00:00+00:00"],
                      "2026-10-07T12:00:00+00:00\n", "2026-13-07T12:00:00+00:00", "2026-10-07 12:00:00+00:00",
                      "2026-10-07T12:00:00+05:00", "2026-10-07T12:00:00.1Z", "２０２６-10-07T12:00:00Z"):
            with self.subTest(given=given):
                before = self.server_mod.datetime.now(self.server_mod.timezone.utc)
                body = {"id": "canvas:78", "done": True} if given is None else {"id": "canvas:78", "done": True, "marked_at": given}
                _, marks = self.post("/api/mark", body)
                when = self.server_mod.datetime.fromisoformat(marks["canvas:78"]["marked_at"])
                self.assertGreaterEqual(when, before)
        # Taking a mark away is as before.
        _, marks = self.post("/api/mark", {"id": "canvas:77", "done": False, "marked_at": made})
        self.assertNotIn("canvas:77", marks)
        self.post("/api/mark", {"id": "canvas:78", "done": False})

    def test_a_deleted_task_comes_back_under_its_id(self):
        # The page's undo of a delete saves the task again as it was: the same id and fields and the
        # time it was made; only the server's own stamp of the save (updated_at) is new.
        _, made = self.post("/api/task", {"name": "Buy milk", "notes": "2%", "due_at": "2026-10-09T03:59:00.000Z", "all_day": True, "pinned": False})
        task = made["task"]
        _, gone = self.post("/api/task/delete", {"id": task["id"]})
        self.assertEqual(gone["removed"], task)
        self.assertNotIn(task["id"], gone["tasks"])
        _, back = self.post("/api/task", task)
        self.assertEqual({k: v for k, v in back["task"].items() if k != "updated_at"}, {k: v for k, v in task.items() if k != "updated_at"})
        self.assertEqual(back["tasks"][task["id"]], back["task"])
        self.post("/api/task/delete", {"id": task["id"]})

    def test_a_task_that_repeats_keeps_its_days_and_has_no_date(self):
        _, made = self.post("/api/task", {"name": "LeetCode", "due_at": "2026-10-09T03:59:00.000Z", "all_day": True,
                                          "repeat": {"days": [5, 1, 3, 1], "until": "2026-12-18"}})
        task = made["task"]
        self.assertEqual(task["repeat"], {"days": [1, 3, 5], "until": "2026-12-18"})
        self.assertEqual((task["due_at"], task["all_day"]), (None, False))
        # No end, and the repeat taken off again: a task like any other, stored without the key.
        _, open_ended = self.post("/api/task", {"id": task["id"], "name": "LeetCode", "repeat": {"days": [0, 6], "until": ""}})
        self.assertEqual(open_ended["task"]["repeat"], {"days": [0, 6], "until": None})
        _, plain = self.post("/api/task", {"id": task["id"], "name": "LeetCode", "repeat": None})
        self.assertNotIn("repeat", plain["task"])
        for repeat, why in (("daily", b"repeat must be an object"), ({"days": []}, b"repeat needs days, each a weekday from 0 (Sunday) to 6"),
                            ({"days": [7]}, b"repeat needs days, each a weekday from 0 (Sunday) to 6"),
                            ({"days": [True]}, b"repeat needs days, each a weekday from 0 (Sunday) to 6"),
                            ({"days": [1], "until": "2026-02-30"}, b"repeat's until must be a date written YYYY-MM-DD"),
                            ({"days": [1], "until": "tomorrow"}, b"repeat's until must be a date written YYYY-MM-DD")):
            with self.subTest(repeat=repeat):
                self.assertEqual(self.post("/api/task", {"name": "x", "repeat": repeat}), (400, why))
        self.post("/api/task/delete", {"id": task["id"]})

    def test_days_are_written_as_runs_and_read_back_as_the_shared_vectors_say(self):
        # The same file holds the page's runDays and QuantPrep's dayRuns and runDays (its copy is
        # app/packages/server/test/fixtures/daily_vectors.json, checked there to be this one).
        vectors = json.loads((REPO / "tests" / "daily_vectors.json").read_text(encoding="utf-8"))
        self.assertEqual(sorted(vectors), ["guard", "read_runs", "streak", "write_runs"])
        s = self.server_mod
        for v in vectors["write_runs"]:
            with self.subTest(write=v["note"]):
                self.assertEqual(s.day_runs(v["days"]), v["runs"])
                self.assertEqual(s.day_runs(s.run_days(v["runs"])), v["runs"])
        for v in vectors["read_runs"]:
            with self.subTest(read=v["note"]):
                self.assertEqual(s.run_days(v["runs"], v.get("limit", s.RUN_DAYS_LIMIT)), v["days"])
        # However long a run claims to be, no more days than the limit are read, the latest ones.
        days = s.run_days(["2000-01-01..2999-12-31"])
        self.assertEqual((len(days), days[-1]), (s.RUN_DAYS_LIMIT, "2999-12-31"))
        for no_day in ("2026-11-23\n", "２０２６-11-23", "1999-12-31", "2026-02-30", 20261123, None, ["2026-11-23"]):
            self.assertFalse(s.real_day(no_day), no_day)
        self.assertTrue(s.real_day("2028-02-29"))

    def test_the_door_decides_as_the_shared_vectors_say(self):
        # What api/mark does with a mark before anything is stored (daily_guard). QuantPrep's public
        # site and the phone view are held to the same cases.
        vectors = json.loads((REPO / "tests" / "daily_vectors.json").read_text(encoding="utf-8"))
        s = self.server_mod
        self.assertGreaterEqual(len(vectors["guard"]), 30)
        for v in vectors["guard"]:
            with self.subTest(v["note"]):
                got = s.daily_guard(v["id"], v["done"], date.fromisoformat(v["today"]))
                self.assertEqual(got or ("store" if v["done"] else "remove"), v["want"])
        self.assertEqual((s.FOLD_AFTER, s.TICK_AHEAD), (7, 2))

    def plant(self, marks):
        """Puts marks straight into the test's store, as days past left them: the door (api/mark)
        makes no ✓ for a day more than a week ago."""
        with self.server_mod.LOCK:
            for key, value in marks.items():
                self.server_mod.put("marks", key, value)

    def daily_cleanup(self, *tids):
        """Takes made-up daily tasks' marks and ledgers out of the test's store again."""
        with self.server_mod.LOCK:
            for key in [k for k in self.server_mod.load("marks") if k.split("@")[0] in tids]:
                self.server_mod.remove("marks", key)

    def test_a_daily_tick_is_made_and_taken_back_within_a_week_and_is_history_after(self):
        tid = "task:guard0000001"
        day = lambda n: (date.today() - timedelta(days=n)).isoformat()
        tick = lambda n: f"{tid}@{day(n)}"
        stored = lambda: json.loads(self.request("GET", "/api/marks")[2])
        # Today's, and one dated by a clock a day or two ahead: made, and taken back, as any ✓ is.
        for n in (0, -1, -2, 7):
            with self.subTest(days_ago=n):
                status, marks = self.post("/api/mark", {"id": tick(n), "done": True, "name": "LeetCode", "course": "Personal"})
                self.assertEqual(status, 200)
                self.assertEqual(marks[tick(n)]["name"], "LeetCode")
                status, marks = self.post("/api/mark", {"id": tick(n), "done": False})
                self.assertEqual((status, tick(n) in marks), (200, False))
        # No ✓ is made for a day long past, far ahead, or that is no day: nothing is stored.
        before = stored()
        for bad in (tick(8), tick(400), tick(-3), f"{tid}@2026-02-30", f"{tid}@1999-12-31"):
            with self.subTest(bad=bad):
                self.assertEqual(self.post("/api/mark", {"id": bad, "done": True, "name": "LeetCode"}), (400, b"bad day"))
        self.assertEqual(stored(), before)
        # A ✓ of a day long past is the task's history: taking it away changes nothing (a page from
        # before the ledger tidied such marks by deleting them), and the answer is the marks as they are.
        old = {tick(30): {"marked_at": "x", "name": "LeetCode"}, tick(8): {"marked_at": "x"}, tick(7): {"marked_at": "x"},
               f"{tid}@2026-02-30": {"marked_at": "x"}}
        self.plant(old)
        for n in (30, 8):
            status, marks = self.post("/api/mark", {"id": tick(n), "done": False})
            self.assertEqual((status, tick(n) in marks), (200, True))
        # One exactly a week old is still a ✓ like any other, and so is a mark for a day that is none.
        _, marks = self.post("/api/mark", {"id": tick(7), "done": False})
        self.assertNotIn(tick(7), marks)
        _, marks = self.post("/api/mark", {"id": f"{tid}@2026-02-30", "done": False})
        self.assertNotIn(f"{tid}@2026-02-30", marks)
        # The ledger itself is no ✓: it can be neither made nor taken away through api/mark.
        self.plant({tid + "@done": {"marked_at": "x", "days": ["2026-01-01"]}})
        for done in (True, False):
            self.assertEqual(self.post("/api/mark", {"id": tid + "@done", "done": done}), (400, b"bad id"))
        self.assertEqual(stored()[tid + "@done"]["days"], ["2026-01-01"])
        # An assignment's old ✓ is still taken away as ever.
        self.post("/api/mark", {"id": "canvas:guard-1", "done": True})
        _, marks = self.post("/api/mark", {"id": "canvas:guard-1", "done": False})
        self.assertNotIn("canvas:guard-1", marks)
        self.daily_cleanup(tid)

    def test_the_door_reads_its_day_under_the_lock_and_the_fold_uses_the_same(self):
        # An untick let through on one day must not meet a fold made on the next: the handler takes
        # today once, inside the lock, for both.
        src = (REPO / "server.py").read_text()
        handler = src[src.index('if path == "/api/mark":'):src.index('if path == "/api/task":')]
        self.assertLess(handler.index("with LOCK:"), handler.index("today = date.today()"))
        self.assertLess(handler.index("today = date.today()"), handler.index("guard = daily_guard(aid, done, today)"))
        self.assertIn("tidy_daily(today)", handler)
        self.assertEqual(handler.count("date.today()"), 1)

    def test_what_folds_and_when(self):
        s = self.server_mod
        today = date(2026, 12, 20)
        A, B = "task:aaaaaaaa0001", "task:bbbbbbbb0002"
        m = lambda tid, *days: {f"{tid}@{d}": {"marked_at": "x"} for d in days}
        self.assertEqual((s.FOLD_WHEN, s.FOLD_AT_ONCE), (14, 31))
        # Nothing old enough: a ✓ of the last week is a mark, and a task is left alone until its
        # oldest ✓ is more than two weeks past.
        self.assertIsNone(s.fold_plan({}, today))
        self.assertIsNone(s.fold_plan({"canvas:1": {"marked_at": "x"}, **m(A, "2026-12-13", "2026-12-20")}, today))
        self.assertIsNone(s.fold_plan(m(A, "2026-12-06", "2026-12-12", "2026-12-14"), today))
        # Then every ✓ of it more than a week past goes, the younger ones stay.
        self.assertEqual(s.fold_plan(m(A, "2026-12-05", "2026-12-12", "2026-12-13", "2026-12-14"), today),
                         (A, ["2026-12-05", "2026-12-12"], ["2026-12-05", "2026-12-12"]))
        # Its days join the ledger's runs.
        marks = {**m(A, "2026-11-06", "2026-11-07", "2026-11-12"),
                 A + "@done": {"marked_at": "x", "days": ["2026-11-01..2026-11-05", "2026-11-08"]}}
        self.assertEqual(s.fold_plan(marks, today),
                         (A, ["2026-11-06", "2026-11-07", "2026-11-12"], ["2026-11-01..2026-11-08", "2026-11-12"]))
        # A ledger that cannot be read counts as none: the days still fold, nothing is thrown.
        for broken in ("days", {"days": "2026-11-01"}, None, [], {"days": []}):
            with self.subTest(broken=broken):
                self.assertEqual(s.fold_plan({**m(A, "2026-11-06"), A + "@done": broken}, today), (A, ["2026-11-06"], ["2026-11-06"]))
        # An entry of it that reads as no day or run (edited by hand) is carried over, never dropped.
        hand = {"days": ["2026-10-01..2026-10-20", "2026-10-25 .. 2026-10-28", "2026-9-30", 7, None]}
        self.assertEqual(s.fold_plan({**m(A, "2026-11-06"), A + "@done": hand}, today),
                         (A, ["2026-11-06"], ["2026-10-01..2026-10-20", "2026-11-06", "2026-10-25 .. 2026-10-28", "2026-9-30", 7, None]))
        # The task whose oldest ✓ waits longest goes first; a tie goes by id.
        both = {**m(A, "2026-11-10", "2026-11-11"), **m(B, "2026-11-09")}
        self.assertEqual(s.fold_plan(both, today)[:2], (B, ["2026-11-09"]))
        self.assertEqual(s.fold_plan({**m(B, "2026-11-10"), **m(A, "2026-11-10")}, today)[0], A)
        # A mark for a day that is none is never folded and never holds up the rest.
        junk = {f"{A}@2026-02-30": {}, f"{A}@1999-12-31": {}, f"{A}@soon": {}, f"{A}@2026-11-06\n": {}, 7: {}, **m(A, "2026-11-06")}
        self.assertEqual(s.fold_plan(junk, today), (A, ["2026-11-06"], ["2026-11-06"]))
        self.assertIsNone(s.fold_plan({f"{A}@2026-02-30": {}, f"{A}@1999-12-31": {}}, today))
        # No more than a month of days at once, the oldest first.
        many = m(A, *[(date(2026, 10, 1) + timedelta(days=n)).isoformat() for n in range(40)])
        tid, days, runs = s.fold_plan(many, today)
        self.assertEqual((len(days), days[0], days[-1], runs), (31, "2026-10-01", "2026-10-31", ["2026-10-01..2026-10-31"]))
        # A ledger is read whole before it is written again: far more days than a page is ever sent.
        long = {**m(A, "2026-11-06"), A + "@done": {"marked_at": "x", "days": ["2000-01-01..2026-11-05"]}}
        self.assertEqual(s.fold_plan(long, today)[2], ["2000-01-01..2026-11-06"])
        self.assertGreater(s.LEDGER_LIMIT, 9807)

    def test_old_ticks_of_a_daily_task_are_folded_when_a_daily_tick_is_stored(self):
        A, B, C = "task:fold0000000a", "task:fold0000000b", "task:fold0000000c"
        day = lambda n: (date.today() - timedelta(days=n)).isoformat()
        mark = lambda tid, *ago: {f"{tid}@{day(n)}": {"marked_at": "x", "name": "LeetCode", "course": "Personal"} for n in ago}
        stored = lambda: json.loads(self.request("GET", "/api/marks")[2])
        of = lambda marks, tid: sorted(k.split("@")[1] for k in marks if k.startswith(tid + "@"))
        self.plant({**mark(A, 40, 39, 38, 20, 9, 8, 7, 3), **mark(B, 60), **mark(C, 10, 9),
                    A + "@done": {"marked_at": "x", "days": [f"{day(45)}..{day(41)}"]}})
        self.post("/api/mark", {"id": "canvas:fold-1", "done": True})
        # A ✓ that is no daily task's folds nothing.
        self.assertEqual(of(stored(), B), [day(60)])
        # A daily ✓ is stored, and with it one task is folded: the one whose oldest ✓ waits longest.
        status, marks = self.post("/api/mark", {"id": f"{A}@{day(0)}", "done": True, "name": "LeetCode", "course": "Personal"})
        self.assertEqual(status, 200)
        self.assertEqual(of(marks, B), ["done"])
        self.assertEqual(marks[B + "@done"]["days"], [day(60)])
        self.assertRegex(marks[B + "@done"]["marked_at"], r"^\d{4}-\d\d-\d\dT")
        self.assertEqual(len(of(marks, A)), 10)             # A's turn has not come
        self.assertEqual(marks, stored())                   # the answer is every mark, as ever
        # The next daily ✓ folds the next: every ✓ of A more than a week past joins its ledger's runs.
        self.post("/api/mark", {"id": f"{A}@{day(0)}", "done": False})
        _, marks = self.post("/api/mark", {"id": f"{A}@{day(0)}", "done": True, "name": "LeetCode"})
        self.assertEqual(marks[A + "@done"]["days"], [f"{day(45)}..{day(38)}", day(20), f"{day(9)}..{day(8)}"])
        self.assertEqual(of(marks, A), sorted([day(7), day(3), day(0), "done"]))
        self.assertIn("canvas:fold-1", marks)
        # C's oldest ✓ is not two weeks old: it waits, whatever is ticked.
        for _ in range(2):
            self.post("/api/mark", {"id": f"{A}@{day(0)}", "done": False})
            _, marks = self.post("/api/mark", {"id": f"{A}@{day(0)}", "done": True})
        self.assertEqual(of(marks, C), sorted([day(10), day(9)]))
        self.assertNotIn(C + "@done", marks)
        # No day was lost on the way: a task's days are its ledger's and its marks'.
        days = lambda tid: sorted(set(self.server_mod.ledger_days(marks, tid)) | {d for d in of(marks, tid) if d != "done"})
        self.assertEqual(days(A), sorted(day(n) for n in (45, 44, 43, 42, 41, 40, 39, 38, 20, 9, 8, 7, 3, 0)))
        self.assertEqual(days(B), [day(60)])
        self.post("/api/mark", {"id": "canvas:fold-1", "done": False})
        self.daily_cleanup(A, B, C)
        self.assertEqual([k for k in stored() if k.startswith("task:fold")], [])

    def test_notes_are_kept_as_typed_under_their_own_ids(self):
        status, data = self.post("/api/note", {"id": "note:abc123def456", "text": "Lab 4\n  bring goggles  \n\n"})
        self.assertEqual(status, 200)
        note = data["note"]
        # Kept as typed, the end's blank lines taken off.
        self.assertEqual((note["id"], note["text"]), ("note:abc123def456", "Lab 4\n  bring goggles"))
        self.assertEqual(data["notes"]["note:abc123def456"], note)
        self.assertEqual(json.loads(self.request("GET", "/api/notes")[2])["notes"]["note:abc123def456"], note)
        # Changed: the same note, made when it was.
        _, again = self.post("/api/note", {"id": note["id"], "text": "Lab 4"})
        self.assertEqual(again["note"]["created_at"], note["created_at"])
        self.assertEqual(again["note"]["text"], "Lab 4")
        # No id: the server makes one.
        _, fresh = self.post("/api/note", {"text": "Call home"})
        self.assertRegex(fresh["note"]["id"], r"^note:[a-z0-9]{12}$")
        # Refused: no text, not a string, too long, a bad id.
        for body, why in (({"text": "  \n "}, b"a note needs some text"), ({"text": 5}, b"a note's text must be a string"),
                          ({"text": "x" * 20001}, b"a note is at most 20000 characters"),
                          ({"id": "task:abc123def456", "text": "x"}, b"bad note id")):
            with self.subTest(body=str(body)[:40]):
                self.assertEqual(self.post("/api/note", body), (400, why))
        _, gone = self.post("/api/note/delete", {"id": note["id"]})
        self.assertEqual(gone["removed"]["text"], "Lab 4")
        self.assertNotIn(note["id"], gone["notes"])
        self.post("/api/note/delete", {"id": fresh["note"]["id"]})
        self.assertEqual(json.loads(self.request("GET", "/api/notes")[2]), {"notes": {}})

    def test_security_headers(self):
        status, h, _ = self.request("GET", "/", full=True)
        self.assertEqual(status, 200)
        self.assertEqual(h["content-security-policy"], self.server_mod.PAGE_CSP)
        self.assertIn("script-src 'self';", h["content-security-policy"])
        self.assertEqual(h["x-content-type-options"], "nosniff")
        # Course files: shown, never run. A script is plain text; an SVG or HTML file is sandboxed.
        course = self.root / "Some Course"
        status, h, body = self.file(course / "handout.js", "handout.js")
        self.assertEqual((status, h["content-type"]), (200, "text/plain; charset=utf-8"))
        self.assertEqual(h["content-security-policy"], self.server_mod.FILE_CSP)
        status, h, _ = self.file(course / "diagram.svg", "diagram.svg")
        self.assertEqual((h["content-type"], h["content-security-policy"]), ("image/svg+xml", self.server_mod.FILE_CSP))
        self.assertTrue(self.server_mod.FILE_CSP.startswith("sandbox;"))
        self.assertNotIn("allow-scripts", self.server_mod.FILE_CSP)
        status, h, _ = self.file(course / "week1.pdf", "week1.pdf")
        self.assertEqual((h["content-type"], h["content-security-policy"]), ("application/pdf", self.server_mod.PDF_CSP))
        self.assertIn("script-src 'none'", self.server_mod.PDF_CSP)
        self.assertEqual(h["x-content-type-options"], "nosniff")

    def test_course_files_served(self):
        p = str(self.root / "Some Course" / "notes.txt").replace(" ", "%20")
        # The page links file/<name>?p=… so a browser tab shows the name; the name is not what is read.
        for path in ("/file?p=" + p, "/file/notes.txt?p=" + p, "/file/other.pdf?p=" + p):
            with self.subTest(path=path):
                status, ctype, body = self.request("GET", path)
                self.assertEqual((status, body), (200, b"hello"))
                self.assertTrue(ctype.startswith("text/plain"))

    def test_platform_json_is_not_schoolhubs(self):
        # On its own server SchoolHub is not part of a platform: the page keeps its plain title.
        # A 204 says so without the error a browser logs for a 404.
        status, _, body = self.request("GET", "/platform.json")
        self.assertEqual((status, body), (204, b""))


class DefaultPortTest(unittest.TestCase):
    def test_default_port(self):
        env = {k: v for k, v in os.environ.items() if k != "SCHOOLHUB_PORT"}
        code = f"{NO_CLOUD}; sys.path.insert(0, {str(REPO)!r}); import server; print(server.PORT)"
        out = subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True, check=True)
        self.assertEqual(out.stdout.strip(), "8722")


class Scripts(HTMLParser):
    def __init__(self):
        super().__init__()
        self.scripts, self.handlers = [], []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "script":
            self.scripts.append(a.get("src"))
        self.handlers += [f"{tag} {k}" for k in a if k.lower().startswith("on")]


class PageTest(unittest.TestCase):
    """The page runs under a Content-Security-Policy of script-src 'self', at any path prefix."""

    def test_no_inline_script_or_handlers(self):
        parser = Scripts()
        html = (REPO / "dashboard.html").read_text(encoding="utf-8")
        parser.feed(html)
        self.assertEqual(parser.scripts, ["theme-init.js", "bar.js", "data.js", "dashboard.js"]
                         + (["planner.js"] if PLANNER.exists() else []))
        self.assertEqual(parser.handlers, [])
        # The theme and the bar are drawn before the first paint: both scripts are in <head>.
        head = html[:html.index("</head>")]
        self.assertIn('<script src="theme-init.js"></script>', head)
        self.assertIn('<script src="bar.js"></script>', head)
        self.assertIn('<link rel="icon" href="favicon.svg"', head)

    def test_requests_to_its_own_server_are_relative(self):
        js = (REPO / "dashboard.js").read_text(encoding="utf-8")
        absolute = set(re.findall(r"""['"`](/(?:api|file|data\.js|platform\.json|dashboard)[^'"`]*)['"`]""", js))
        # Only the phone site's cloud API is absolute.
        self.assertEqual(absolute, {"/api/state/"})
        for path in ("api/mark", "api/task", "api/task/delete", "api/marks", "api/tasks", "api/sync", "api/open", "file/"):
            self.assertIn(f"'{path}", js)
        if PLANNER.exists():
            planner = PLANNER.read_text(encoding="utf-8")
            self.assertEqual(set(re.findall(r"""['"`](/(?:api|file|data\.js|platform\.json)[^'"`]*)['"`]""", planner)), set())
            self.assertRegex(planner, r"""['"`]api/plan""")
        bar = (REPO / "bar.js").read_text(encoding="utf-8")
        self.assertIn("fetch('platform.json'", bar)
        self.assertEqual(set(re.findall(r"""['"`](/(?:api|file|platform\.json)[^'"`]*)['"`]""", bar)), set())

    def test_course_colors(self):
        html = (REPO / "dashboard.html").read_text(encoding="utf-8")
        light = html[html.index(":root{"):html.index(':root[data-theme="dark"]')]
        dark = html[html.index(':root[data-theme="dark"]'):]
        dark = dark[:dark.index("}")]
        count = int(re.search(r"const COURSE_COLORS = (\d+);", (REPO / "dashboard.js").read_text(encoding="utf-8")).group(1))
        self.assertEqual(count, 10)
        for block in (light, dark):
            self.assertEqual(sorted(int(n) for n in re.findall(r"--course-(\d+):", block)), list(range(1, count + 1)))

    def test_app_switch_widths_match_quantprep(self):
        # QuantPrep's styles.css narrows its switch at the same width (SWITCH_TIGHT_MAX in its
        # server/src/school.ts), so the switch sits still between the apps; on a phone both bars
        # are one slim row with the app button in the switch's place.
        html = (REPO / "dashboard.html").read_text(encoding="utf-8")
        self.assertIn("@media (min-width:641px) and (max-width:960px){.app-switch .brand-mark{display:none}", html)
        self.assertIn("  .app-switch > .brand-mark,.app-seg,.app-switch::after{display:none}\n  .app-btn{display:inline-flex}", html)

    def test_theme_tokens_for_both_themes(self):
        html = (REPO / "dashboard.html").read_text(encoding="utf-8")
        self.assertNotIn("prefers-color-scheme", html)  # System is followed by the scripts
        self.assertIn(':root[data-theme="dark"]', html)
        self.assertIn("qp.theme", (REPO / "theme-init.js").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
