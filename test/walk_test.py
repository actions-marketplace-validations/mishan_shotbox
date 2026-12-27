#!/usr/bin/env python3
"""shotbox walk, through a made-up kind of target: in a real headless Chrome
where there's a chromedriver (on PATH, or SHOTBOX_CHROMEDRIVER, and
SHOTBOX_CHROME), and with a stand-in driver for what a real one won't do on
demand. test/walk_test.py."""

import base64
import contextlib
import html
import http.server
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve()
sys.path.insert(0, str(HERE.parent.parent))
from shotbox import walk, webdriver  # noqa: E402

SB = str(HERE.parent.parent / "bin/shotbox")
SECRET = 'hunter2 "<&> pass'
PNG = base64.b64encode(b"\x89PNG stand-in").decode()
PAGES = {
    "/": """<title><script>alert(1)</script></title><h1>Front</h1>
        <button onclick="document.title='x';out.textContent='Pressed'">Save</button><p id=out></p>
        <button>Twin</button><a href=/ id=other>Twin</a><button disabled>Off</button>
        <button style="visibility:hidden" aria-label="Ghost">x</button><button aria-label="Close it">x</button>""",
    "/login": """<label>Password <input type=password id=p></label><label>Name <input id=n></label>""",
    "/echo": """<label>Password <input type=password oninput="out.textContent=this.value"></label>
        <p id=out></p>""",
    "/reveal": """<label>Password <input type=password oninput="this.type='text'"></label>""",
}
# A press the page makes up, and one it hears of first and keeps to itself.
FAR = """<p id=out></p><button style="margin-top: 3000px">Far</button><script>
const from = performance.now(), button = document.querySelector('button');
dispatchEvent(new PointerEvent('pointerdown'));
const own = performance.now() - from;
button.onpointerdown = (e) => {
    e.stopPropagation();
    out.textContent = [own, performance.now() - e.timeStamp].map((ms) => ms > 400 ? 'late' : 'at once').join(', ');
};
</script>"""
REOPENED = """<script>onload = () => {
    document.open(); document.write('<a href=/>Reopened</a>'); document.close(); };</script>"""
SLIDE = (HERE.parent / "fixtures/slide.html").read_text()
PAGES |= {"/slide": SLIDE, "/far": FAR, "/reopened": REOPENED}
fails = 0


class Here:
    """A driver the test runs, and a process that lasts as long as the lease."""
    actions, memory_gb = (), 0

    def __init__(self, conf):
        self.conf = conf

    def lacks(self):
        return self.conf.get("lacks")

    def start(self, lease):
        proc = lease.spawn(["sleep", "300"], start_new_session=True)
        Path(self.conf["pid"]).write_text(str(proc.pid))
        return {"webdriver": self.conf["url"], "capabilities": self.conf.get("capabilities", {})}


def check(ok, what):
    global fails
    print(("ok    " if ok else "FAIL  ") + what, flush=True)
    fails += not ok


class Quiet(http.server.BaseHTTPRequestHandler):
    def reply(self, body, status=200, kind="text/html; charset=utf-8"):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        with contextlib.suppress(OSError):
            self.wfile.write(body)

    def log_message(self, *_):
        pass


class Site(Quiet):
    def do_GET(self):
        self.reply(PAGES.get(self.path, "").encode())


class StandIn(Quiet):
    """Quotes what's typed when it refuses it, and never answers a go to /hang."""
    def answer(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or "{}")
        path, status, value = self.path, 200, None
        if path.startswith("/odd"):
            odd = b'{"value": "!!!"}' if path.endswith("/screenshot") else b'{"value": 7}'
            return self.reply(odd, kind="application/json")
        if path == "/session":
            value = {"sessionId": "s", "capabilities": {"browserName": "stand-in"}}
        elif path.endswith("/url") and body["url"].endswith("/hang"):
            hung.set()
            time.sleep(4)
        elif path.endswith("/sync"):
            value = [[{webdriver.ELEMENT: "e"}], ["input"], 0] if body["args"] else ""
        elif path.endswith("/type"):
            value = "password"
        elif path.endswith("/value"):
            status, value = 400, {"error": "unknown error", "message":
                                  f"can't type {body['text']} or {json.dumps(body['text'])}\nstack"}
        elif path.endswith("/screenshot"):
            value = PNG
        elif path.endswith("/title"):
            value = "Page"
        self.reply(json.dumps({"value": value}).encode(), status, "application/json")
    do_GET = do_POST = do_DELETE = answer


def serve(handler):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_address[1]


def ended(pid):
    for _ in range(100):
        if not Path(f"/proc/{pid}").exists():
            return True
        time.sleep(0.1)
    return False


class Bench:
    def __init__(self, tmp):
        self.tmp, self.count, self.site = tmp, 0, serve(Site)
        self.env = {**os.environ, "XDG_CONFIG_HOME": str(tmp), "XDG_STATE_HOME": str(tmp / "state"),
                    "PYTHONPATH": str(HERE.parent), "PW": SECRET}
        (tmp / "shotbox").mkdir()

    def targets(self, **confs):
        self.pid = self.tmp / "pid"
        kind = {"kind": "walk_test:Here", "pid": str(self.pid)}
        (self.tmp / "shotbox/targets.toml").write_text("".join(
            f"[{n}]\n" + "".join(f"{k} = {toml(v)}\n" for k, v in {**kind, **c}.items())
            for n, c in confs.items()))

    def command(self, steps, *on, site=None):
        self.count += 1
        self.out = self.tmp / f"out{self.count}"
        path = self.tmp / f"walk{self.count}.toml"
        path.write_text(f"site = {json.dumps(site or f'http://localhost:{self.site}')}\n" + ("".join(
            "[[step]]\n" + "".join(f"{k} = {toml(v)}\n" for k, v in s.items()) for s in steps) or "step = []\n"))
        return [SB, "walk", str(path), *(x for n in on for x in ("--on", n)), "--out", str(self.out)]

    def walk(self, steps, *on, more=(), **kw):
        r = subprocess.run([*self.command(steps, *on, **kw), *more], env=self.env, capture_output=True, text=True)
        self.said = r.stdout + r.stderr
        done = self.out / "results.json"
        self.page = (self.out / "index.html").read_text() if done.exists() else ""
        self.results = json.loads(done.read_text())["targets"] if done.exists() else []
        return r.returncode, [[s["result"] for s in t["results"]] for t in self.results]

    def why(self, step, target=0):
        return self.results[target]["results"][step].get("why", "") if self.results else self.said

    def leaks(self):
        told = self.said + "".join(html.unescape(f.read_text()) for f in self.out.glob("*.[jh]*")
                                   if f.suffix in (".json", ".html"))
        return "hunter2" in told


def toml(value):
    if isinstance(value, dict):
        return "{" + ", ".join(f"{json.dumps(k)} = {toml(v)}" for k, v in value.items()) + "}"
    return "[" + ", ".join(map(toml, value)) + "]" if isinstance(value, list) else json.dumps(value)


W, B, N = walk.WORKS, walk.BROKEN, walk.NOT_TRIED
FRONT = {"name": "Front", "go": "/", "see": "front"}


def real(b, driver):
    b.targets(one=driver, two=driver, gone={**driver, "lacks": "it's away"})
    markup = "<img src=x onerror=alert(1)>"
    got = b.walk([{**FRONT, "name": markup}, {"name": "Save", "tap": "save", "see": "Pressed"},
                  {"name": "Named", "tap": "Close it"}], "one")
    check(got == (0, [[W] * 3]) and len([*b.out.glob("*.png")]) == 3
          and all(p.read_bytes().startswith(b"\x89PNG\r") for p in b.out.glob("*.png")),
          f"all works: 0, and a picture of each step {got} {b.why(0)}")
    check(markup not in b.page and html.escape(markup) in b.page and "<script" not in b.page
          and "default-src 'none'" in b.page, "a step's name is words on the page, not markup")
    check(ended(b.pid.read_text()), "the lease is given back")

    steps = [FRONT, {"name": "Twin", "tap": "Twin", "within": 1}, {"name": "After", "see": "Front"},
             {**FRONT, "name": "Apart", "apart": True}, {"name": "Still after", "see": "Front"}]
    got = b.walk(steps, "gone", "one")
    check(got == (1, [[N] * 5, [W, B, N, W, N]]), f"broken, not tried, and a step apart {got}")
    check([t["target"] for t in b.results] == ["gone", "one"], "columns are in --on's order")
    check("several: button, a#other" in b.why(1, 1), f"several are named: {b.why(1, 1)}")
    check("step 2 broke" in b.why(2, 1) and "it's away" in b.why(0), "both reasons for not tried")
    check("1 of 10 broken: 1 on one; 7 of 10 not tried: 5 on gone, 2 on one" in b.page
          and "&lt;script&gt;alert(1)" in b.page, "a sentence first, and a page's title as words")
    got = b.walk([FRONT], "gone", "one")
    check(got == (2, [[N], [W]]), f"only a target that can't start: 2 {got}")
    for words, why in (("Ghost", "nothing to use"), ("Off", "disabled")):
        b.walk([FRONT, {"name": "x", "tap": words, "within": 1}], "one")
        check(why in b.why(1), f"tap {words}: {b.why(1)}")

    secret = {"type": {"secret": "PW"}, "into": "Password"}
    got = b.walk([{"name": SECRET, "go": "/login", **secret}], "one")
    check(got == (0, [[W]]) and not b.leaks() and "[PW]" in b.page, f"a secret is typed, not told {got}")
    b.walk([{"name": "x", "go": "/login", **secret, "into": "Name", "within": 1}], "one")
    check("password field" in b.why(0) and not b.leaks(), "a secret goes into no other field")
    for page in ("/echo", "/reveal"):
        got = b.walk([{"name": "x", "go": page, **secret}], "one")
        check(got == (1, [[B]]) and "shows the secret PW" in b.why(0) and not b.leaks()
              and not [*b.out.glob("*.png")], f"no picture of a page that shows it: {page} {got}")


def slow(b, driver):
    b.targets(one=driver)

    def twice(page, said, stamps):
        return [{"name": "Close", "go": page, "tap": "Close", "again": 140, "see": said},
                {"name": "Stamps", "see": stamps}]
    # A press lasts 60 ms, so the fingers come down 200 apart.
    for more, page, said, stamps in (
            ((), "/slide", "Refused a press", "Press 2, 200 ms apart, at once"),
            (("--slow", "1000"), "/slide", "Took Row one", "Press 2, 200 ms apart, late"),
            (("--slow", "1000"), "/slide#stamped", "Refused a press", "Press 2, 200 ms apart, late")):
        got = b.walk(twice(page, said, stamps), "one", more=more)
        check(got == (0, [[W] * 2]), f"two taps {[*more]} {page}: {said}; {stamps} {got} {b.why(0)} {b.why(1)}")
        ms = json.loads((b.out / "results.json").read_text())["slow_ms"]
        told = "2 of 2 taps met a page kept busy for 1000 ms" if more else "taps not slowed"
        check(ms == (1000 if more else 0) and told in b.page and told in b.said, f"it says which it was: {told}")
    got = b.walk([{"name": "Close", "go": "/slide", "tap": "Close", "see": "Press 1, late"}], "one", more=("--slow",))
    check(got == (0, [[W]]), f"a single tap is late too {got} {b.why(0)}")
    moves = {"name": "Row", "go": "/slide#moves", "tap": "Row one"}
    for more, row in ((), "one"), (("--slow", "2000"), "two"):
        got = b.walk([{**moves, "see": f"Took Row {row}"}], "one", more=more)
        check(got == (0, [[W]]), f"a tap {[*more]} on a row that then moves takes row {row} {got} {b.why(0)}")
    got = b.walk([{"name": "Far", "go": "/far", "tap": "Far", "again": 140, "see": "at once, late"},
                  {"name": "Leave", "go": "/slide", "see": "Row"},
                  {"name": "Link", "go": "/", "tap": {"css": "#other"}},
                  {"name": "Reopened", "go": "/reopened", "tap": "Reopened", "see": "Front"}],
                 "one", more=("--slow",))
    told = [(s.get("taps"), s.get("late")) for s in b.results[0]["results"]]
    check(got == (0, [[W] * 4]) and told == [(2, 2), (None, None), (1, 1), (1, 0)]
          and "3 of 4 taps met" in b.said and "3 of 4 taps met" in b.page,
          f"it counts the taps that were late {got} {told} {b.why(0)} {b.said}")
    from unittest import mock
    with mock.patch.dict(os.environ, b.env), mock.patch.object(webdriver.Browser, "late", side_effect=webdriver.Refused("no", "")):
        walk.main([*b.command([{"name": "Link", "go": "/", "tap": {"css": "#other"}}], "one")[2:], "--slow"])
    page = (b.out / "index.html").read_text()
    check("0 of 0 taps met" in page and "not known for 1 more" in page, "a count of late taps that can't be had isn't told as none")
    PAGES["/over"] = SLIDE + "<div style='position:fixed;inset:0'></div>"
    got = b.walk([{"name": "x", "go": "/over", "tap": "Close", "again": 100, "within": 1}], "one")
    check(got == (1, [[B]]) and "lies over" in b.why(0), f"what's covered isn't tapped twice {b.why(0)}")


def stand_in(b, driver):
    b.targets(one=driver, two=driver, gone={**driver, "url": "http://127.0.0.1:9"})
    typed = {"name": "Type", "go": "/", "type": {"secret": "PW"}, "into": "Password"}
    got = b.walk([typed], "one")
    check(got == (1, [[B]]) and b.why(0).endswith("can't type [PW] or \"[PW]\"") and not b.leaks(),
          f"a driver's quote of the secret is taken out: {b.why(0)}")
    got = b.walk([{"name": "x", "go": "/"}, typed], "two", "gone")
    check(got == (1, [[W, B], [N, N]]) and "didn't start" in b.why(0, 1),
          f"a driver that isn't there is a column of not tried {got}")
    check(ended(b.pid.read_text()), "the lease is given back after an error")

    hang = [{"name": "Hang", "go": "/hang"}]
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGKILL):
        hung.clear()
        b.pid.unlink(missing_ok=True)
        proc = subprocess.Popen(b.command(hang, "one"), env=b.env, stderr=subprocess.PIPE)
        there = hung.wait(20) and Path(f"/proc/{b.pid.read_text()}").exists()
        proc.send_signal(sig)
        proc.communicate(timeout=20)
        check(there and proc.returncode and ended(b.pid.read_text()), f"the lease ends after {sig.name}")
    from unittest import mock
    with mock.patch.dict(os.environ, b.env), mock.patch.object(webdriver, "ANSWER", 1):
        b.command([])
        steps = [{**hang[0], "within": 1}, {**FRONT, "apart": True}]
        began = time.monotonic()
        status = walk.main(b.command(steps, "one")[2:])
    got = [r["result"] for r in json.loads((b.out / "results.json").read_text())["targets"][0]["results"]]
    check(status == 1 and got == [B, N] and time.monotonic() - began < 12,
          f"a browser that stops answering is a broken step {got}")

    b.targets(one={"kind": "webdriver", "url": driver["url"]},
              far={"kind": "webdriver", "url": "http://192.0.2.1:1"})
    got = b.walk([{"name": "x", "go": "/"}], "one")
    check(got == (0, [[W]]), f"a webdriver target is one already running {got} {b.said}")

    got = b.walk([{"name": "x", "go": "/"}], "one", more=("--slow",))
    check(got == (2, [[N]]) and "needs Chrome" in b.why(0), f"slow in a browser that can't be: {b.why(0)}")

    b.targets(odd={**driver, "url": driver["url"] + "/odd"}, one=driver)
    got = b.walk([{"name": "x", "go": "/"}], "odd", "one")
    check(got == (2, [[N], [W]]) and "isn't a WebDriver" in b.why(0),
          f"an odd answer to a start leaves the other targets be {got} {b.why(0)}")
    odd = webdriver.Browser.__new__(webdriver.Browser)
    odd.url = driver["url"] + "/odd"
    for what in (lambda: odd.css("a"), odd.picture):
        try:
            what()
            said = ""
        except webdriver.Silent as e:
            said = str(e)
        check("isn't a WebDriver" in said, "an odd answer is one that says nothing")


def refused(b, driver):
    b.targets(one=driver)
    go = {"name": "x", "go": "/"}
    for what, steps, kw in (
            ("password", [go], {"site": "http://u:hunter2@localhost"}),
            ("password", [{"name": "x", "go": "//u:hunter2@localhost/"}], {}),
            ("leaves the site", [{"name": "x", "go": "//example.com/"}], {}),
            ("go of its own", [{"name": "x", "see": "y", "apart": True}], {}),
            ("need each other", [{"name": "x", "type": "y"}], {}),
            ("again needs a tap", [{**go, "again": 100}], {}),
            ("no such thing", [{**go, "tpa": "y"}], {}),
            ("one [[step]] or more", [], {}),
            ("isn't set", [{**go, "type": {"secret": "UNSET_ONE"}, "into": "y"}], {})):
        got = b.walk(steps, "one", **kw)
        check(got == (2, []) and what in b.said and not b.leaks() and not b.out.exists(),
              f"refused, and nothing made: {b.said.strip()[-70:]}")
    command = b.command([go], "one")
    b.out.mkdir()
    (b.out / "mine").write_text("kept")
    r = subprocess.run(command, env=b.env, capture_output=True, text=True)
    check(r.returncode == 2 and "isn't empty" in r.stderr and [p.name for p in b.out.iterdir()] == ["mine"],
          "a folder with something in it is left as it is")


def main():
    if subprocess.run(["systemctl", "--user", "show-environment"], capture_output=True).returncode:
        return print("skip  walk: no systemd of the user's")
    if sys.version_info < (3, 11):
        return print("skip  walk: Python 3.11 reads its files")
    with tempfile.TemporaryDirectory() as tmp:
        b = Bench(Path(tmp))
        fake = {"url": f"http://127.0.0.1:{serve(StandIn)}"}
        refused(b, fake)
        stand_in(b, fake)
        program = os.environ.get("SHOTBOX_CHROMEDRIVER") or shutil.which("chromedriver")
        chrome = os.environ.get("SHOTBOX_CHROME") or shutil.which("google-chrome")
        if not (program and chrome):
            return print("skip  walk in a real browser: no chromedriver and Chrome")
        proc = subprocess.Popen([program, "--port=0", "--disable-build-check"],
                                stdout=subprocess.PIPE, text=True)
        try:
            port = next(m[1] for m in (re.search(r"on port (\d+)", line) for line in proc.stdout)
                        if m and m[1] != "0")
            driver = {"url": f"http://127.0.0.1:{port}", "capabilities": {"goog:chromeOptions": {
                "binary": chrome, "args": ["--headless=new", "--window-size=900,700"]}}}
            real(b, driver)
            slow(b, driver)
            print("      the real browser ran")
        finally:
            proc.terminate()
            proc.wait()


hung = threading.Event()
if __name__ == "__main__":
    main()
    sys.exit(bool(fails))
