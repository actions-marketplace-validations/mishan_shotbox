#!/usr/bin/env python3
"""shotbox walk, through a made-up kind of target: in a real headless Chrome
where there's a chromedriver (on PATH, or SHOTBOX_CHROMEDRIVER, and
SHOTBOX_CHROME), and with a stand-in driver for what a real one won't do on
demand. test/walk_test.py."""

import base64
import contextlib
import html
import http.server
import io
import itertools
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from unittest import mock
from urllib.parse import quote, quote_plus, urlsplit

HERE = Path(__file__).resolve()
sys.path.insert(0, str(HERE.parent.parent))
from shotbox import leftover, targets, walk, webdriver  # noqa: E402

SB = str(HERE.parent.parent / "bin/shotbox")
SECRET = 'hunter2 "<&> pass'
PNG = base64.b64encode(b"\x89PNG stand-in").decode()
PAGES = {
    "/": """<title><script>alert(1)</script></title><h1>Front</h1>
        <button onclick="document.title='x';out.textContent='Pressed'">Save</button><p id=out></p>
        <button>Twin</button><a href=/ id=other>Twin</a><button disabled>Off</button>
        <button style="visibility:hidden" aria-label="Ghost">x</button><button aria-label="Close it">x</button>""",
    "/login": """<body style="height:3000px"><label>Password <input type=password id=p></label><label>Name <input id=n></label>""",
    "/echo": """<label>Password <input type=password oninput="out.textContent=this.value"></label>
        <p id=out></p>""",
    # Each has what's named, and beside it what looks like it and is fine.
    "/wide": """<div style="width:3000px">wide</div>""",
    "/cut": """<p style="width:60px;overflow:hidden;white-space:nowrap">Cut off words here</p>
        <p class=short style="width:60px;overflow:hidden;white-space:nowrap">Meant to be shortened</p>
        <div style="height:0;overflow:hidden"><p>Folded away</p></div>
        <div style="width:60px;overflow:auto;white-space:nowrap">Words that scroll in a box</div>""",
    "/covered": """<style>body{margin:0;height:3000px}button{position:absolute;left:0;width:90px;height:40px}</style>
        <button style="top:0">Under</button><div style="position:absolute;top:0;width:90px;height:40px;background:red">Lid</div>
        <button style="top:100px"><span>Free</span></button><button style="top:660px">Scrolls clear</button>
        <div style="position:fixed;bottom:0;height:200px;width:100%;background:blue">Bar</div>
        <button style="top:200px">Behind</button><div role=dialog style="position:absolute;top:200px;width:90px;height:40px;background:red">Asks</div>""",
    "/console": """<h1>Loud</h1><script>console.error('a known noise');console.error('a new fault');console.warn('a warning')</script>""",
    "/rows": """<style>li{height:40px}</style><button onclick="out.textContent='Done'">Stay</button><p style="height:20px" id=out></p>
        <button onclick="a.before(document.createElement('hr'));out.textContent='Done'">Shift</button>
        <button onclick="document.querySelector('ul').style.marginTop='90px';out.textContent='Slid'">Slide</button>
        <ul style="margin:0;transition:margin 1s"><li id=a>A</li><li id=b>B</li></ul>
        <section><button onclick="out.textContent='In'">Go</button></section><aside><button>Go</button></aside>""",
    "/late": """<button onclick="this.textContent='Heard'">Tap</button><script>
        const [b] = document.querySelectorAll('button'), hears = b.onclick; b.onclick = null;
        setTimeout(() => { b.onclick = hears; window.up = 1; }, 1500)</script>""",
    "/hand": """<a href="#x" onclick="out2.textContent='Tall pressed'" style="position:absolute;top:3000px;left:0;width:90px;height:2000px;display:block">Tall</a><p id=out2></p>
        <label>Held <input value="was here"></label><label>Phone <input onkeyup="this.value = this.value.replace(/^(...)(...)(.*)$/, '($1) $2-$3')"></label><label>Name <input></label><label>Swapped <input onkeyup="const n = this.cloneNode(); n.value = this.value; n.removeAttribute('onkeyup'); this.replaceWith(n); n.focus()"></label><label>Shy <input style="position:absolute;top:100px;left:0" onchange="" onkeyup="if (this.value === 'shy') this.value = 'shyshy'"></label><label>Password <input type=password></label><button style="position:absolute;top:300px;left:0;width:90px;height:40px">Under</button>
        <div style="position:absolute;top:300px;left:0;width:90px;height:40px;background:red">Lid</div>
        <button style="position:absolute;top:2500px" onclick="out.textContent='Pressed'">Far down</button><p id=out></p>""",
    "/settles": """<body style="height:4000px" onscroll="setTimeout(() => settles.style.marginTop = '150px', 100)">
        <button id=settles style="position:absolute;top:2500px" onclick="this.textContent='Done'">Far off</button>""",
    # All that's fine, and only looks wrong.
    "/fine": """<!doctype html><style>body{margin:0;overflow-x:hidden}.row{overflow-x:auto;display:flex;white-space:nowrap}.row p{margin:0 20px}</style>
        <div style="position:absolute;top:0;left:0;width:3000px;height:1px"></div>
        <div class=row>""" + "<p>A chip that is wide</p>" * 20 + """</div>
        <div style="height:60px;overflow:auto"><div style="height:300px"></div><button>Scrolled out of its box</button></div><p style="height:500px;margin:0">What is below that box</p>
        <div style="height:200px;overflow:hidden"><p style="margin:0 0 300px">Shown</p><p>A slide that waits</p></div>
        <div style="position:absolute;width:1px;height:1px;overflow:hidden;white-space:nowrap"><span>For screen readers alone</span></div>""",
    # What a phone's Firefox says of itself.
    "/phone": """<!doctype html><title>Still</title><body style="height:3000px"><script>Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Android 16; Mobile; rv:162.0) Gecko/162.0 Firefox/162.0' });
        onscroll = () => { document.title = 'Scrolled'; };</script><button style="position:absolute;top:2000px">Down there</button>""",
    "/bar": """<!doctype html><body style="height:3000px"><button style="position:absolute;top:1200px">Clear of it if scrolled</button>
        <div style="position:fixed;bottom:0;height:70vh;width:100%;background:blue">Bar</div>""",
    "/worse": """<!doctype html><style>body{margin:0;height:3000px;overflow-x:hidden}button{position:absolute;left:0;width:90px;height:40px}p{margin:0}</style>
        <p style="height:36px;overflow:hidden;font:16px/18px sans-serif;width:200px">two lines are here and then there is a third, cut whole by its box</p>
        <p style="position:absolute;top:60px;left:700px;white-space:nowrap">Past the edge of a page that hides what is there</p>
        <button style="top:1500px">Below</button><div style="position:absolute;top:1500px;width:90px;height:40px;background:red">Lid</div>
        <button style="top:1700px">Excused</button><div class=toast style="position:absolute;top:1700px;width:90px;height:40px;background:red">Toast</div>
        <button style="top:2950px">Last</button><div style="position:fixed;bottom:0;height:200px;width:100%;background:blue">Bar</div>
        <button style="top:2000px">Behind</button><div role=dialog style="position:absolute;top:2000px;width:90px;height:40px;background:red">Asks</div>""",
    # One box scrolls itself, out of the way; or one is all there is to scroll.
    "/itself": """<body style="margin:0"><div id=box style="height:60px;width:90px;overflow:auto"><p style="height:9000px">Off</p></div>
        <script>setInterval(() => { box.scrollTop += 20; }, 50)</script>""",
    "/inner": """<!doctype html><body style="margin:0"><div style="height:100vh;overflow:auto"><p style="height:3000px">Long</p></div>""",
    "/host": """<button>Go</button><x-box><button>Light</button></x-box><script>
        document.querySelector('x-box').attachShadow({ mode: 'open' }).innerHTML =
            `<slot></slot><button onclick="this.textContent='In'">Go</button><label>Name <input onchange="this.after('Hello ' + this.value)"></label>`;
        </script><label>Name <input></label>""",
    "/noisy": """<script>console.error('the reason')</script>""",
    "/long": """<label>Password <input type=password onblur="for (let n = 230; n < 300; n += 3) console.error('x'.repeat(n) + this.value)"></label>""",
    "/links": """<style>body{height:3000px}</style><button style="position:absolute;top:2500px" onclick="out.textContent='Done'">Far</button>
        <h1>Top</h1><p id=out></p><button onclick="one.style.marginLeft='40px';out.textContent='Done'">Aside</button>
        <button onclick="two.style.marginTop='25px';out.textContent='Done'">Second</button><button onclick="window.scrollTo(0,500);out.textContent='Done'">Jump</button>
        <div style="position:absolute;top:200px"><a href=/x id=>One</a></div><div id=one style="position:absolute;top:230px"><a href=/x>Two</a></div>
        <div style="position:absolute;top:260px"><a href=/y>Y</a></div><div id=two style="position:absolute;top:290px"><a href=/y>Y again</a></div>""",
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
ASK = (HERE.parent / "fixtures/ask.html").read_bytes()
SLIDE = (HERE.parent / "fixtures/slide.html").read_text()
PAGES |= {"/slide": SLIDE, "/far": FAR, "/reopened": REOPENED}
fails = checks = 0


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
        Path(f"{self.conf['pid']}.asked").write_text(json.dumps(lease.asked))
        return {"webdriver": self.conf["url"], "capabilities": self.conf.get("capabilities", {}),
                "window": self.conf.get("window")}


def check(ok, what):
    global fails, checks
    checks += 1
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
    def do_POST(self):
        self.rfile.read(int(self.headers["Content-Length"]))
        self.send_response(307)
        self.send_header("Location", self.path.partition("?")[2])
        self.end_headers()

    def do_GET(self):
        self.reply(ASK if self.path.startswith("/ask?") else PAGES.get(self.path, "").encode())


class StandIn(Quiet):
    """Quotes what's typed when it refuses it, and never answers a go to /hang."""
    def answer(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or "{}")
        path, status, value = self.path, 200, None
        if path.startswith("/odd"):
            odd = b'{"value": "!!!"}' if path.endswith("/screenshot") else b'{"value": 7}'
            return self.reply(odd, kind="application/json")
        if self.command == "DELETE":
            closed.append(path)
        elif path == "/session":
            value = {"sessionId": "s", "capabilities": {"browserName": "stand-in"}}
        elif path.endswith("/url") and body["url"].endswith("/hang"):
            hung.set()
            time.sleep(4)
        elif path.endswith("/window/rect"):
            status, value = 400, {"error": "unsupported operation", "message": "no window here"}
        elif path.endswith("/se/log"):
            return self.reply(b"no such page", 404, "text/plain")
        elif path.endswith("/sync"):
            asked.append(1)
            value = (None if len(asked) == 1 else [[], False] if "let unseen" in body["script"] else [] if "const about" in body["script"] else [[{webdriver.ELEMENT: "e"}], ["input"], 0]
                     if body["args"] else "")
        elif path.endswith("/type"):
            value = "password"
        elif path.endswith("/value"):
            status, value = 400, {"error": "unknown error", "message":
                                  f"can't type {body['text']} or {json.dumps(body['text'])}\nstack"}
        elif path.endswith("/screenshot"):
            value = PNG
        elif path.endswith("/title"):
            value = "Half a letter: \ud83d"
        self.reply(json.dumps({"value": value}).encode(), status, "application/json")
    do_GET = do_POST = do_DELETE = answer


def serve(handler):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_address[1]


def ended(pid):
    for _ in range(100):
        if not Path(f"/proc/{int(pid)}").exists():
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

    def command(self, steps, *on, site=None, checks=None, short=(), note=None, ready=None):
        self.count += 1
        self.out = self.tmp / f"out{self.count}"
        path = self.tmp / "walk.toml"
        path.write_text(f"site = {json.dumps(site or f'http://localhost:{self.site}')}\n" + (f"ready = {json.dumps(ready)}\n" if ready else "") + ("".join(
            "[[step]]\n" + "".join(f"{k} = {toml(v)}\n" for k, v in s.items()) for s in steps) or "step = []\n")
                        + ("[checks]\n" + "".join(f"{k} = {toml(v)}\n" for k, v in checks.items()) if checks is not None else ""))
        return [SB, "walk", str(path), *(x for n in on for x in ("--short" if n in short else "--on", n)), *(["--note", note] if note else []), "--out", str(self.out)]

    def walk(self, steps, *on, more=(), **kw):
        r = subprocess.run([*self.command(steps, *on, **kw), *more], env=self.env, capture_output=True, text=True)
        self.said = r.stdout + r.stderr
        done = self.out / "results.json"
        self.page = (self.out / "index.html").read_text() if done.exists() else ""
        self.results = json.loads(done.read_text())["targets"] if done.exists() else []
        return r.returncode, [[s["result"] for s in t["results"]] for t in self.results]

    def why(self, step, target=0):
        return self.results[target]["results"][step].get("why", "") if self.results else self.said

    def headline(self):
        return json.loads((self.out / "results.json").read_text())["summary"]

    def leaks(self):
        told = self.said + "".join(html.unescape(f.read_text()) for f in self.out.glob("*.[jh]*")
                                   if f.suffix in (".json", ".html"))
        return "hunter2" in told


def toml(value):
    if isinstance(value, dict):
        return "{" + ", ".join(f"{json.dumps(k)} = {toml(v)}" for k, v in value.items()) + "}"
    return "[" + ", ".join(map(toml, value)) + "]" if isinstance(value, list) else json.dumps(value)


W, B, N, F, L, U = walk.WORKS, walk.BROKEN, walk.NOT_TRIED, walk.FLAWED, walk.LEFT_OUT, walk.UNSURE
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
    check(got == (1, [[N] * 5, [W, B, N, W, W]]), f"broken, not tried, and a step apart {got}")
    check([t["target"] for t in b.results] == ["gone", "one"], "columns are in --on's order")
    check("several: button, a#other" in b.why(1, 1), f"several are named: {b.why(1, 1)}")
    check("step 2 broke" in b.why(2, 1) and "it's away" in b.why(0), "both reasons for not tried")
    check("1 of 10 broken: 1 on one; 6 of 10 not tried: 5 on gone, 1 on one" in b.page
          and "&lt;script&gt;alert(1)" in b.page, "a sentence first, and a page's title as words")
    got = b.walk([FRONT], "gone", "one")
    check(got == (2, [[N], [W]]), f"only a target that can't start: 2 {got}")
    for words, why in (("Ghost", "nothing to use"), ("Off", "disabled")):
        b.walk([FRONT, {"name": "x", "tap": words, "within": 1}], "one")
        check(why in b.why(1), f"tap {words}: {b.why(1)}")

    checks = {"shortened": ".short", "console": ["a known noise"]}
    for page, *whys in (("/wide", "it scrolls sideways, by"), ("/cut", 'p "cut off words here" is cut off'),
                        ("/covered", 'button "under" is covered by div "lid"'), ("/console", "a new fault")):
        got = b.walk([{"name": "x", "go": page}, {"name": "again", "go": page}], "one", checks=checks)
        why = b.why(0)
        check(got == (1, [[F, F]]) and whys[0] in why and ";" not in why
              and b.why(1) == f"again, as in step 1: {why}" and b.page.count('<section class="card">') == 1,
              f"{page}: the one fault, and that it's there again {got} {why} {b.why(1)}")
        check(b.walk([{"name": "x", "go": page}], "one") == (0, [[W]]) and "not looked over" in b.page + b.said,
              f"{page}: not looked for unless asked, and that said")
    got = b.walk([{"name": "x", "go": "/wide", "act": ["fly"]}, {"name": "again", "go": "/wide", "apart": True}], "one", checks={})
    check(got == (1, [[N, F]]) and "sideways" in b.why(0) and b.page.count('<section class="card">') == 1,
          f"a fault first seen in a step that couldn't be tried is shown {got} {b.why(0)}")
    for page in ("/", "/fine", "/bar"):
        got = b.walk([{"name": "x", "go": page}], "one", checks={})
        check(got == (0, [[W]]), f"{page}: a page with nothing wrong has no fault {got} {b.why(0)}")
    got = b.walk([{"name": "x", "go": "/phone"}, {"name": "On", "see": {"css": "button"}}], "one", checks={})
    check(got == (2, [[U, U]]) and b.results[0]["results"][1]["title"] == "Still" and "covered controls: not those out of sight" in b.why(0)
          and "but where a step says not checked" in b.page,
          f"a phone's Firefox isn't scrolled to look it over, and that's said {got} {b.results[0]['results'][1]}")
    got = b.walk([{"name": "x", "go": "/worse"}], "one", checks={"over": ".toast"})
    why = b.why(0)
    check(got == (1, [[F]]) and [*re.findall(r'p?button "(\w+)', why)] == ["below", "last"] and 'p "two lines' in why
          and 'p "past the edge' in why and why.count("cut off") == 2,
          f"what is covered below the fold or by a bar that can't be cleared, and lines cut whole or at the edge {why}")
    noisy = {"name": "x", "go": "/noisy", "see": "nothing", "within": 1}
    got = b.walk([noisy, {**FRONT, "see": "Front", "apart": True}], "one", checks={})
    check(got == (1, [[B, W]]) and "the reason" in b.why(0), f"a broken step has its page's errors, and the next one hasn't {got} {b.why(0)}")
    got = b.walk([{"name": "x", "go": "/long", "type": {"secret": "PW"}, "into": "Password", "press": "Tab"}], "one", checks={})
    check(got[1] == [[F]] and "xxx..." in b.why(0) and "hunter" not in b.said + b.page + json.dumps(b.results),
          f"a secret is out of what's told before that is shortened {b.why(0)}")

    rows = {"name": "Rows", "go": "/rows"}
    got = b.walk([rows, {"name": "Stay", "tap": "Stay", "see": "Done", "still": "li"},
                  {"name": "Shift", "tap": "Shift", "see": "Done", "still": "li"},
                  {"name": "Scoped", "tap": "Go", "in": "section", "see": "In", "gone": "Done"},
                  {"name": "By CSS", **rows, "tap": {"css": "button"}, "in": "section", "see": "In"}], "one")
    check(got == (1, [[W, W, F, W, W]]) and "a moved by" in b.why(2), f"what should be still, and isn't {got} {b.why(2)}")
    host = {"name": "Host", "go": "/host", "in": "x-box", "within": 2, "apart": True}
    got = b.walk([{**host, "tap": "Go", "see": "In"}, {**host, "tap": {"css": "label + button, slot + button"}, "see": "In"},
                  {**host, "type": "Ann", "into": "Name", "press": "Tab", "see": "Hello Ann"}, {**host, "tap": "Light"}], "one")
    check(got == (0, [[W] * 4]), f"in a shadow host is in its shadow, and its own children {got} {b.why(0)}")
    got = b.walk([{**rows, "mark": "li"}, {"name": "Shift", "tap": "Shift", "see": {"css": "hr"}},
                  {"name": "Late", "tap": "Stay", "still": "li"}], "one")
    check(got == (1, [[W, W, F]]), f"a mark is where still counts from {got} {b.why(2)}")
    got = b.walk([rows, {"name": "Breaks", "see": "nothing", "still": "li", "within": 1}, {**rows, "apart": True},
                  {"name": "Shift", "tap": "Shift", "see": {"css": "hr"}}, {"name": "Stay", "tap": "Stay", "still": "li"}], "one")
    check(got == (1, [[W, B, W, W, W]]), f"a step that broke leaves no mark for a later one {got} {b.why(4)}")
    got = b.walk([{**rows, "mark": "li"}, {"name": "Shift", "tap": "Shift", "see": {"css": "hr"}},
                  {"name": "Slide", "tap": "Slide", "see": "Slid", "mark": "li"},
                  {"name": "Late", "tap": "Stay", "still": "li"},
                  {"name": "Not gone", "gone": "Stay", "within": 1}], "one")
    check(got == (1, [[W, W, W, W, B]]) and "still on the page" in b.why(4), f"a mark is where things came to rest {got} {b.why(4)}")
    got = b.walk([{"name": "x", "go": "/covered"}, {"name": "Down", "scroll": 300, "within": 3,
                  "after": ["true"]}, {"name": "Still down", "still": "button", "scroll": 200}], "one")
    check(got == (1, [[W, W, F]]) and "moved by -200 px" in b.why(2), f"a scroll scrolls {got} {b.why(2)}")
    got = b.walk([{"name": "x", "go": "/covered", "scroll": -300, "within": 1}, {"name": "Box", "go": "/fine", "apart": True},
                  {"name": "Short", "go": "/", "scroll": 300, "within": 1}], "one")
    check(got == (1, [[B, W, B]]) and "the scroll moved nothing" in b.why(0), f"a scroll that moves nothing is broken {got} {b.why(0)}")
    got = b.walk([{"name": "x", "go": "/itself", "scroll": 300, "within": 1}, {"name": "Inner", "go": "/inner", "scroll": 300, "apart": True},
                  {"name": "Back", "scroll": 300}], "one")
    check(got == (1, [[B, W, W]]), f"what scrolls itself elsewhere isn't our scroll, and a box in the middle is {got} {b.why(0)}{b.why(1)}")
    got = b.walk([{"name": "x", "go": "/covered", "away": True}, {"name": "Back", "see": "under"}], "one", checks={})
    check(got == (1, [[W, F]]), f"a page that's away isn't looked over until it's back {got} {b.why(0)}")
    got = b.walk([{"name": "x", "go": "/wide", "away": True}], "one", checks={})
    said = "and not where the page was away, in step 1"
    check(got == (0, [[W]]) and said in b.said and said in b.page and "wasn't looked over" in b.why(0), f"and that is said {got} {b.said}")
    got = b.walk([FRONT, {"name": "x", "go": "/noisy", "away": True}], "one", checks={})
    check(got == (0, [[W, W]]), f"nor at the end of the walk {got} {b.why(1)}")

    links = {"name": "x", "go": "/links", "mark": "a"}
    got = b.walk([links, {"name": "Far", "tap": "Far", "still": "a", "see": "Done"}], "one")
    check(got == (0, [[W, W]]), f"links to one place stay, though we scroll to press {got} {b.why(1)}")
    got = b.walk([links, {"name": "Down", "scroll": 300}, {"name": "Back", "go": "/links"}, {"name": "Still", "see": "Top", "still": "a"}], "one")
    check(got[1][0][3] == W, f"a page opened again is at its top {got} {b.why(3)}")
    got = b.walk([{**links, "scroll": 300}, {"name": "Back", "go": "/links"}, {"name": "Still", "see": "Top", "still": "a"}], "one")
    check(got == (0, [[W] * 3]), f"and so is what was marked further down {got} {b.why(2)}")
    for button, said in ("Aside", "moved by 40 px sideways"), ("Second", "(2) moved by 25 px"), ("Jump", "moved by -"):
        got = b.walk([links, {"name": button, "tap": button, "still": "a", "see": "Done"}], "one")
        check(got == (1, [[W, F]]) and said in b.why(1), f"what the page itself moves is told: {button} {got} {b.why(1)}")
    got = b.walk([links] + [{"name": "Aside", "tap": "Aside", "still": "a"}] * 2, "one")
    check(got == (1, [[W, F, F]]) and "again" in b.why(2), f"moving the same way twice is told twice {got} {b.why(2)}")

    tap = [{"name": "x", "go": "/late", "tap": "Tap", "see": "Heard", "within": 3}]
    got = b.walk(tap, "one"), b.walk(tap, "one", ready="window.up"), b.walk(tap, "one", ready="window.never")
    check(got == ((1, [[B]]), (0, [[W]]), (1, [[B]])) and "never was ready: window.never" in b.why(0),
          f"a press waits for a page that's ready {got} {b.why(0)}")

    secret = {"type": {"secret": "PW"}, "into": "Password"}
    got = b.walk([{"name": SECRET, "go": "/login", **secret}], "one")
    check(got == (0, [[W]]) and not b.leaks() and "[PW]" in b.page, f"a secret is typed, not told {got}")
    b.walk([{"name": "x", "go": "/login", **secret, "into": "Name", "within": 1}], "one")
    check("password field" in b.why(0) and not b.leaks(), "a secret goes into no other field")
    for page in ("/echo", "/reveal"):
        got = b.walk([{"name": "x", "go": page, **secret}], "one")
        check(got == (1, [[B]]) and "shows the secret PW" in b.why(0) and not b.leaks()
              and not [*b.out.glob("*.png")], f"no picture of a page that shows it: {page} {got}")


def hand(driver, action, *args):
    """A command target's `act`, on a desktop browser: what a finger does, by another client of its driver."""
    session = f"{driver}/session/{webdriver.ask(driver + '/sessions')[0]['id']}"

    def move(x, y, ms=0):
        return {"type": "pointerMove", "duration": ms, "x": int(x), "y": int(y)}

    def pointer(*moves):
        webdriver.ask(session + "/actions", "POST", {"actions": [
            {"type": "pointer", "id": "f", "parameters": {"pointerType": "touch"}, "actions": moves}]})
    down, up = {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}
    if action == "page":
        print("0 0")
    elif action == "keyboard":
        focused = webdriver.ask(session + "/execute/sync", "POST", {"script":
                                "return document.activeElement.matches('input')", "args": []})
        print("shown" if focused else "hidden")
    elif action == "touch":
        pointer(move(*args), down, up)
    elif action == "swipe":
        pointer(move(*args[:2]), down, move(*args[2:], 300), up)
    elif action == "keys":
        webdriver.ask(session + "/actions", "POST", {"actions": [{"type": "key", "id": "k", "actions": [
            {"type": t, "value": c} for c in args[0] for t in ("keyDown", "keyUp")]}]})
    elif action == "hang":
        Path(os.environ["HAND_LOG"]).with_name("hung").write_text(str(os.getpid()))
        time.sleep(300)
    elif action == "screenshot" and "BLIND" in os.environ:
        sys.exit(int(os.environ["BLIND"]))
    elif action == "leave":
        Path(os.environ["HAND_LOG"]).with_name("left").write_text(" ".join(
            str(subprocess.Popen(["sleep", "300"], start_new_session=away).pid) for away in (False, True)))
    elif action == "screenshot":
        Path(args[0]).write_bytes(base64.b64decode(webdriver.ask(session + "/screenshot")))
    elif action == "call":
        print("no service here")
        sys.exit(77)
    else:
        sys.exit(f"no {action}")
    with open(os.environ["HAND_LOG"], "a") as log:
        print(action, *args, file=log)


def by_hand(b, driver):
    """A target whose own program starts it, and whose glass is touched."""
    log = b.tmp / "hand.log"
    up = f"echo '{json.dumps({'webdriver': driver['url'], 'capabilities': driver['capabilities']})}'; echo $$ $SHOTBOX_PORTS > {b.pid}; exec sleep 300"
    command = {"kind": "command", "run": ["sh", "-c", up], "env": {"HAND_LOG": str(log)},
               "act": [sys.executable, str(HERE), "hand", driver["url"]],
               "actions": ["page", "touch", "swipe", "keys", "keyboard", "screenshot", "call", "fall", "leave"]}
    b.targets(phone=command, dumb={**command, "run": ["echo", "hello"]}, gone={**command, "run": ["no-such-program"]})
    got = b.walk([{"name": "Far", "go": "/hand", "tap": "Far down", "see": "Pressed"},
                  {"name": "Type", "type": "two words", "into": "Name"},
                  {"name": "Secret", "type": {"secret": "PW"}, "into": "Password"},
                  {"name": "Act", "act": ["keys", "x"]}, {"name": "Falls", "act": ["fall"]},
                  {"name": "Lid", "go": "/hand", "tap": "Under", "within": 2, "apart": True}], "phone")
    did = log.read_text()
    check(got == (1, [[W, W, W, W, B, B]]) and "lies over it" in b.why(5) and "no fall" in b.why(4),
          f"taps, types and acts by hand {got} {b.why(3)}{b.why(4)}{b.why(5)}")
    check(did.count("touch") == 3 and "keys two words" in did and "hunter2" not in did and did.count("screenshot") == 6 and "keys x" in did,
          f"each by the target's own action, but for the secret {did.split()}")
    pid, port = b.pid.read_text().split()
    check(port == str(b.site) and ended(pid), "its program is told the port, and ends with the lease")
    got = b.walk([{"name": "x", "go": "/hand", "mark": "button"}, {"name": "Far", "tap": "Far down", "still": "button"},
                   {"name": "Shy", "type": "shy", "into": "Shy"}], "phone")
    check(got[1] == [[W, W, B]] and 'and the field holds "shyshy"' in b.why(2),
          f"what we scroll to press hasn't moved, and what is typed is read back {got} {b.why(1)}{b.why(2)}")
    log.unlink()
    got = b.walk([{"name": "Swapped", "go": "/hand", "type": "x", "into": "Swapped"}], "phone")
    check(got == (1, [[B]]) and '"x" was typed, and' in b.why(0) and log.read_text().count("keys") == 1,
          f"what can't be read back isn't typed again {got} {b.why(0)}; {log.read_text().split()}")
    got = b.walk([{"name": "x", "go": "/covered", "mark": "body > *"}, {"name": "Swipe", "scroll": 300, "still": "body > *"}], "phone")
    check(got[1] == [[W, F]] and re.search(r"moved by -[23]\d\d px", b.why(1)), f"a scroll is a swipe {got} {b.why(1)}")
    got = b.walk([{"name": "Dash", "go": "/hand", "type": "-abc", "into": "Name"}, {"name": "Held", "type": "now", "into": "Held"},
                  {"name": "Phone", "type": "5551234", "into": "Phone"}, {"name": "Tall", "tap": "Tall", "see": "Tall pressed"}], "phone")
    check(got == (0, [[W] * 4]), f"a dash, a field with words in it, one set out by the page, and a link taller than the screen {got} "
          f"{b.why(0)}{b.why(1)}{b.why(2)}{b.why(3)}")
    log.unlink()
    got = b.walk([{"name": "Far", "go": "/hand", "tap": "Far down"}], "phone", more=("--slow",))
    check(got == (0, [[W]]) and "touch" in log.read_text() and b.results[0]["results"][0]["taps"] == 1,
          f"a slow tap is the target's own finger's too, and counted {got} {b.why(0)}")
    got = b.walk([{"name": "Settles", "go": "/settles", "tap": "Far off", "see": "Done", "within": 4}], "phone")
    check(got == (0, [[W]]), f"a touch waits for what a scroll sets off {got} {b.why(0)}")
    slow_ = {**command, "act_s": 2}
    b.targets(phone={**slow_, "actions": [*command["actions"], "hang"]}, blind={**slow_, "env": {**command["env"], "BLIND": "0"}},
              unable={**slow_, "env": {**command["env"], "BLIND": "77"}},
              mute={**command, "run": ["sh", "-c", "sleep 300"], "start_s": 1})
    got = b.walk([{"name": "Hang", "go": "/hand", "act": ["hang"]}], "phone", "blind", "mute")
    check(got == (1, [[B], [B], [N]]) and "no end to it in 2 s" in b.why(0) and "said nothing in 1 s" in b.why(0, 2)
          and ended(b.tmp.joinpath("hung").read_text()), f"what hangs or says nothing has an end {got} {b.why(0)}; {b.why(0, 2)}")
    got = b.walk([{"name": "x", "go": "/hand"}, {"name": "On", "go": "/hand", "apart": True}], "blind")
    check(got == (1, [[B, B]]) and "made no picture" in b.why(0), f"a picture that isn't there costs its step, not the page {got} {b.why(0)}")
    got = b.walk([{"name": "x", "go": "/hand"}], "unable")
    check(got == (2, [[N]]), f"a target that can't take pictures is no fault {got} {b.why(0)}")
    (b.tmp / "near").mkdir()
    (b.tmp / "near/up").write_text("#!/bin/sh\n" + up)
    (b.tmp / "near/up").chmod(0o755)
    near = {**command, "folder": str(b.tmp / "near")}
    b.targets(phone={**near, "run": ["./up"]}, path={**near, "run": ["up"], "env": {**command["env"], "PATH": f".:{os.environ['PATH']}"}})
    got = b.walk([{"name": "Marks", "go": "/hand", "type": "!?", "into": "Held"}], "phone", "path")
    check(got == (0, [[W], [W]]), f"a program found from its folder, by its PATH too, and marks alone typed after words {got} {b.why(0)}{b.why(0, 1)}")
    got = b.walk([{"name": "Leave", "go": "/hand", "act": ["leave"]}, {"name": "Ended", "within": 3, "after": [
        "sh", "-c", f"for p in $(cat {b.tmp}/left); do ! kill -0 $p || exit 1; done"]}], "phone")
    check(got == (0, [[W, W]]) and len((b.tmp / "left").read_text().split()) == 2,
          f"what an action leaves running is ended with it, in a session of its own too {got} {b.why(1)}")
    b.targets(phone=command, dumb={**command, "run": ["echo", "hello"]}, gone={**command, "run": ["no-such-program"]})
    got = b.walk([{"name": "x", "go": "/"}, {"name": "Call", "act": ["call"]}, {"name": "Then", "go": "/"},
                  {"name": "Fly", "go": "/", "act": ["fly"], "apart": True}, {"name": "On", "go": "/", "apart": True}], "phone")
    check(got == (2, [[W, N, N, N, W]]) and "no service here" in b.why(1) and b.why(2) == "step 2 couldn't be tried"
          and "doesn't support fly" in b.why(3) and "Nothing wrong found in the 2 taken" in b.page,
          f"what the target can't do here isn't tried, and isn't a fault {got} {b.why(1)}; {b.why(2)}; {b.why(3)}")
    b.walk([{"name": "x", "go": "/"}], "dumb", "gone")
    check("said 'hello', not how to drive it" in b.why(0) and "there's no no-such-program" in b.why(0, 1),
          f"a program that doesn't say how to drive it, or isn't there {b.why(0)}; {b.why(0, 1)}")
    # Last, as the driver goes on telling of a session whose browser is gone.
    b.tmp.joinpath("hung").unlink()
    b.targets(phone={**command, "actions": [*command["actions"], "hang"]})
    proc = subprocess.Popen(b.command([{"name": "Hang", "go": "/hand", "act": ["hang"]}], "phone"), env=b.env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(200):
        if b.tmp.joinpath("hung").exists():
            break
        time.sleep(0.1)
    proc.kill()
    proc.wait()
    check(ended(b.tmp.joinpath("hung").read_text()) and ended(b.pid.read_text().split()[0]), "a walk that's killed leaves no action, and its target ends")


def honest(b, driver):
    """However a check, a source of errors or the driver fails, the page is
    made, says so, and never says that all works."""
    b.targets(one=driver, two=driver)
    steps = [{"name": "Rows", "go": "/rows", "mark": "li"}, {"name": "Press", "tap": "Stay", "see": "Done", "still": "li"},
             {"name": "Type", "go": "/login", "type": "Ada", "into": "Name", "press": "Tab", "scroll": 5}]

    def take(steps=steps, on="one"):
        command = b.command(steps, on, checks={})[2:]
        with mock.patch.dict(os.environ, b.env), contextlib.redirect_stdout(io.StringIO()):
            status = walk.main(command)
        done = b.out / "results.json"
        report = json.loads(done.read_text()) if done.exists() else {"summary": "", "targets": [{"results": []}]}
        return status, report["summary"], report["targets"][0]["results"]

    def same_joined(status):
        """Beside a walk where all works, on one page."""
        both = b.tmp / f"{b.out.name}-joined"
        with contextlib.redirect_stdout(io.StringIO()):
            got = walk.main(["--join", str(good), "--join", str(b.out), "--out", str(both)])
        return got == status and "All " not in json.loads((both / "results.json").read_text())["summary"]

    def never(what, steps=steps):
        status, summary, results = take(steps)
        why = " ".join(r.get("why", "") for r in results)
        check(status and summary and "All " not in summary and "made up" in why and {r["result"] for r in results} != {W},
              f"never all works: {what}: {summary}; {why[:80]}")
        if steps is all_steps:
            check(same_joined(status), f"nor once joined: {what}")
    all_steps = steps
    check(take(on="two")[:2] == (0, "All 3 work"), "all works on another target")
    good = b.out
    check(take()[:2] == (0, "All 3 work"), "all works where nothing fails")
    for what in walk.LOOKS:
        for how, looks in (("finds a fault", lambda *_: (["made up"], None)), ("isn't sure", lambda *_: ([], "made up")),
                           ("is refused", mock.Mock(side_effect=webdriver.Refused("no", "made up"))),
                           ("fails", mock.Mock(side_effect=RuntimeError("made up")))):
            with mock.patch.dict(walk.LOOKS, {what: looks}):
                never(f"{what} {how}")
                if how == "isn't sure":
                    never(f"{what} {how}, on a broken step", [{"name": "x", "go": "/", "see": "nothing", "within": 1}])
                    check("1 of 1 not all checked" in b.headline(), "the headline has that of a broken step too")
    def says_late(self, _real=walk.Leased.title):
        title = _real(self)
        self.run("if (document.querySelector('#n')) console.error('made up'); return 1")
        return title
    with mock.patch.object(walk.Leased, "title", says_late):
        never("an error once the last page was looked over")
    status, summary, _ = take([{**s, "only": ["none"]} for s in steps])
    check(status and not summary, f"never all works: a target that would take no step {status} {summary}")
    called = set()
    kind = walk.Leased
    for name in [n for n in dir(kind) if callable(getattr(kind, n)) and not n.startswith("_") and n != "quit"]:
        real_one = getattr(kind, name)
        for error, after in ((webdriver.Refused("no", "made up"), 0), (webdriver.Refused("no", "made up"), 2),
                             (webdriver.Silent("made up"), 1), (OSError("made up"), 0)):
            calls = []

            def fails(self, *a, _calls=calls, _error=error, _after=after, _real=real_one, **k):
                _calls.append(1)
                if len(_calls) > _after:
                    raise _error
                return _real(self, *a, **k)
            with mock.patch.object(kind, name, fails):
                before = b.count
                take_ = take()
                if len(calls) > after:
                    called.add(name)
                    status, summary, results = take_
                    why = " ".join(r.get("why", "") for r in results)
                    check(status and summary and "All " not in summary and "made up" in why and same_joined(status),
                          f"never all works: {name} raises {type(error).__name__} after {after}: {summary}; {why[:80]}")
                assert b.count == before + 1
    check({"go", "run", "click", "type", "press", "scroll", "listen", "errors", "title", "picture"} <= called,
          f"each was made to fail {sorted(called)}")


def console(b):
    """The errors that come over a socket, which can end at any time."""
    try:
        from websockets.sync.server import serve as sockets
    except ImportError:
        return print("skip  the console over a socket: no websockets")

    def tell(ws):
        ws.recv()
        ws.send(json.dumps({"type": "success", "id": 1}))
        for level, text in ("error", "one"), ("info", "chatter"), ("error", "two"):
            ws.send(json.dumps({"method": "log.entryAdded", "params": {"level": level, "text": text}}))
        ends.wait(20)
    ends = threading.Event()
    with sockets(tell, "127.0.0.1", 0) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = webdriver.Browser.__new__(webdriver.Browser)
        browser.log, browser.heard, browser.socket = [], None, f"ws://127.0.0.1:{server.socket.getsockname()[1]}"
        browser.listen()
        got = []
        for _ in range(50):
            errors, deaf = browser.errors()
            got += errors
            if len(got) > 1:
                break
            time.sleep(0.1)
        check(got == ["one", "two"] and deaf is None, f"a socket's errors, and only those {got} {deaf}")
        with mock.patch.object(webdriver.Browser, "drain"):
            browser.log = [("INFO", webdriver.LATE), ("SEVERE", "three")]
            got = browser.late(), browser.errors()[0], browser.log
        check(got == (1, ["three"], []), f"counting late presses loses no error {got}")
        ends.set()
        for _ in range(50):
            if browser.errors()[1]:
                break
            time.sleep(0.1)
        check("stopped telling" in (browser.errors()[1] or ""), f"a socket that ends is said {browser.errors()}")
        server.shutdown()


def of(folder):
    """The processes that were started with it, or for something in it."""
    found = {}
    for pid in filter(str.isdigit, os.listdir("/proc")):
        with contextlib.suppress(OSError):
            said = [Path(f"/proc/{pid}/{what}").read_bytes() for what in ("cmdline", "environ")]
            if said[0] and str(folder).encode() in b"".join(said) and int(pid) != os.getpid():
                found[int(pid)] = said[0][:120]
    return found


@contextlib.contextmanager
def started(program, folder, *args, unasked=False):
    """A driver, and its address. Its browsers are known by the folder, and
    without the session's bus Chrome can't leave the group that ends with us."""
    folder.mkdir(exist_ok=True)
    # Without IPv6, chromedriver doesn't say which port it chose.
    with targets.unasked() if unasked else socket.create_server(("127.0.0.1", 0)) as free:
        port = free.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    proc = subprocess.Popen([program, f"--port={port}", *args], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
                            env={**os.environ, "TMPDIR": str(folder), "DBUS_SESSION_BUS_ADDRESS": "disabled:"})
    try:
        for _ in range(100):
            with contextlib.suppress(webdriver.Silent):
                webdriver.ask(url + "/status")
                break
            time.sleep(0.1)
        yield proc, url
    finally:
        proc.kill()
        proc.wait()


def heard(ports):
    """What is asked at each of these ports, by its path, till it's closed."""
    said, servers = {p: set() for p in ports}, []

    def answer(conn, port):
        with conn, contextlib.suppress(OSError):
            conn.settimeout(5)
            if first := conn.recv(999):
                said[port].add(first.split(b" ")[1].decode() if first.count(b" ") > 1 else repr(first))
            conn.sendall(b"HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")

    def serve_(server):
        with contextlib.suppress(OSError):
            while True:
                threading.Thread(target=answer, args=(server.accept()[0], server.getsockname()[1]), daemon=True).start()
    for port in ports:
        servers.append(socket.create_server(("127.0.0.1", port)))
        threading.Thread(target=serve_, args=(servers[-1],), daemon=True).start()
    return said, servers


def by_a_page(b, program, name, url, capabilities):
    """A page in this browser can't have a chromedriver of localhost start a
    program, by any way it has to ask: on a port where it could, it's refused."""
    b.targets(one={"url": url, "capabilities": capabilities})

    def ask(on, wait, **what):
        steps = [{"name": "Ask", "go": "/ask?" + quote(json.dumps(what)), "see": "Asked"}, {"name": "Wait", "after": ["sleep", str(wait)]}]
        return b.walk(steps, on)
    free = []
    for port in webdriver.UNASKED:
        with contextlib.suppress(OSError):
            socket.create_server(("127.0.0.1", port)).close()
            free.append(port)
    with socket.create_server(("127.0.0.1", 0)) as s:
        other = s.getsockname()[1]
    said, servers = heard([other, *free])
    got = ask("one", 6, ports=[other, *free], body="{}")
    for server in servers:
        server.shutdown(socket.SHUT_RDWR)
        server.close()
    ways = {f"/{w}" for w in re.findall(r"^    (\w+): \(u\)", ASK.decode(), re.M)}
    check(got[1] == [["works"] * 2] and len(ways) > 15 and said.pop(other) >= ways, f"{name}: a page asks a port in {len(ways)} ways {got} {b.why(0)}")
    check(len(free) > 1 and not any(said.values()), f"{name}: and none reaches {free} {said}")

    wrote, script = b.tmp / f"{name}-wrote", b.tmp / f"{name}.sh"
    script.write_text(f"#!/bin/sh\ntouch {wrote}\n")
    script.chmod(0o755)
    body = json.dumps({"capabilities": {"alwaysMatch": {"goog:chromeOptions": {"binary": str(script)}}}})
    chrome = {"browserName": "chrome"} | (capabilities if name == "chrome" else {})
    with started(program, b.tmp / f"{name}-open", "--url-base=/word") as (_, at):
        port = urlsplit(at).port
        for path, only in (("word/session", ["fetch"]), ("word/session", ["form"]), ("session", ["socket"])):
            ask("one", 3, ports=[port], body=body, at=path, only=only)
            check(wrote.exists(), f"{name}: on any port, a page starts a program by {only[0]}")
            wrote.unlink(missing_ok=True)
        said = json.dumps({"webdriver": f"{at}/word", "capabilities": chrome})
        b.targets(one={"kind": "webdriver", "url": f"{at}/word", "capabilities": chrome},
                  two={"kind": "command", "run": ["sh", "-c", f"echo '{said}'; sleep 60"]})
        for on in ("one", "two"):
            got = ask(on, 3, ports=[port], body=body, at="session")
            check(got == (2, [["not tried"] * 2]) and "6697" in b.why(0) and not wrote.exists(), f"{name}: so {on} isn't walked with its driver there {got} {b.why(0)}")
    with started(program, b.tmp / f"{name}-shut", unasked=True) as (_, at):
        # The driver of the browser that's walked, if that's Chrome.
        b.targets(one={"kind": "webdriver", "url": at if name == "chrome" else url, "capabilities": capabilities})
        got = ask("one", 5, ports=[urlsplit(at).port], body=body, at="session")
        check(got[1] == [["works"] * 2] and not wrote.exists(), f"{name}: and at {at} no page starts any {got} {b.why(0)}")


def left_over(b, program, args, capabilities):
    """However a walk ends, or its driver does, no browser is left when it's gone."""
    name = Path(program).name
    for how in ("the walk is killed", "both are killed, the driver first", "both are killed, the walk first", "the walk is ended", "the driver is killed", "it's done"):
        with started(program, b.tmp / f"b{b.count}", *args) as (driver, url):
            folder = b.tmp / f"b{b.count}"
            b.targets(one={"url": url, "capabilities": capabilities})
            up, go = b.tmp / f"up{b.count}", b.tmp / f"go{b.count}"
            proc = subprocess.Popen(b.command([{"name": "x", "go": "/"}, {"name": "y", "within": 60, "after": ["sh", "-c", f"touch {up}; until test -e {go}; do sleep .1; done"]},
                                               {"name": "z", "go": "/"}], "one"), env=b.env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            for _ in range(300):
                if up.exists():
                    break
                time.sleep(0.1)
            there = len(set(of(folder)) - {driver.pid})
            for whom in {"the walk is killed": [proc], "both are killed, the driver first": [driver, proc], "both are killed, the walk first": [proc, driver], "the driver is killed": [driver]}.get(how, []):
                whom.kill()
            if how == "the walk is ended":
                proc.terminate()
            go.touch()
            proc.wait(60)
            # A walk that was killed can't wait for it.
            for _ in range(100 if proc.returncode == -signal.SIGKILL else 1):
                left = set(of(folder)) - {driver.pid}
                if not left:
                    break
                time.sleep(0.1)
            check(there and not left, f"{name}: {how}: its {there} processes are gone {[*of(folder).values()] if left else ''}")


def groups(b, driver):
    """What a command starts ends with it, if it's cut short."""
    b.targets(one=driver)
    child = b.tmp / "child"
    def step(script, **more):
        child.unlink(missing_ok=True)
        return [{"name": "x", "go": "/", "before": ["sh", "-c", script.format(f"sh -c 'echo $$ > {child}; exec sleep 300'")], **more}]
    began = time.monotonic()
    got = b.walk(step("{} & until test -s " + str(child) + "; do sleep .1; done"), "one")
    check(got == (0, [[W]]) and time.monotonic() - began < 20 and ended(child.read_text()),
          f"a command may leave something running, until the walk ends {got}")
    with mock.patch.object(walk.targets, "finish", lambda words, seconds, _real=walk.targets.finish, **k: _real(words, 1, **k)), \
            mock.patch.dict(os.environ, b.env), contextlib.redirect_stdout(io.StringIO()):
        status = walk.main(b.command(step("{} & wait"), "one")[2:])
    check(status == 1 and ended(child.read_text()), "one with no end is ended, with its children")
    for sig in (signal.SIGINT, signal.SIGTERM):
        proc = subprocess.Popen(b.command(step("{} & wait") + [{"name": "Next", "see": "x"}], "one"), env=b.env, stdout=subprocess.DEVNULL)
        for _ in range(200):
            if child.exists() and child.read_text().strip():
                break
            time.sleep(0.1)
        proc.send_signal(sig)
        proc.wait(20)
        page = b.out / "index.html"
        check(proc.returncode and ended(child.read_text()) and page.exists() and "cut short" in page.read_text(),
              f"{sig.name} ends a command's children, and the page says the walk was cut short")
    for how, script in ("", "{} & wait"), (", in a session of their own", "setsid {} & wait"):
        proc = subprocess.Popen(b.command(step(script), "one"), env=b.env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(200):
            if child.exists() and child.read_text().strip():
                break
            time.sleep(0.1)
        proc.kill()
        proc.wait()
        check(ended(child.read_text()), f"a walk that's killed leaves none of a command's children{how}")

    def stuck(argv, _real=walk.targets.main):
        _real(argv)
        if argv[0] == "down":
            raise walk.SessionError("lease abc is still on")
    with mock.patch.object(walk.targets, "main", stuck), mock.patch.dict(os.environ, b.env), contextlib.redirect_stdout(io.StringIO()):
        status = walk.main(b.command([{"name": "x", "go": "/"}], "one")[2:])
    check((status, b.headline()) == (2, "Nothing wrong found in the 1 taken; one may have left something running")
          and "lease abc is still on" in (b.out / "index.html").read_text(), f"a lease that didn't end is told {status} {b.headline()}")

    unguarded = step("pkill -9 -P $PPID -f leftover[.]py; {} & until test -s " + str(child) + "; do sleep .1; done")
    got = b.walk(unguarded, "one")
    check(got == (0, [[W]]) and ended(child.read_text()), f"with its guard killed, a walk ends what it started itself {got}")
    child.unlink()
    with mock.patch.object(leftover, "end", lambda *_: False), mock.patch.dict(os.environ, b.env), contextlib.redirect_stdout(io.StringIO()):
        status = walk.main(b.command(unguarded, "one")[2:])
    check((status, b.headline()) == (2, "Nothing wrong found in the 1 taken; one may have left something running")
          and "goes on" in (b.out / "index.html").read_text(), f"and tells what it couldn't end {status} {b.headline()}")
    os.kill(int(child.read_text()), signal.SIGKILL)
    word = f"{b.tmp.name}-{time.time()}"
    sleeper = subprocess.Popen(["sleep", "300"], env={"WORD": word}, start_new_session=True)
    with mock.patch.object(leftover, "END_S", 0.2), mock.patch.object(leftover.signal, "pidfd_send_signal"):
        gave_up = leftover.end(word.encode(), 0)
    check(gave_up is False and leftover.end(word.encode(), 0) is True and sleeper.wait() == -signal.SIGKILL, "giving up isn't told as done")


def commands(b, driver):
    b.targets(one=driver, two=driver)
    note = b.tmp / "notes"
    steps = [{"name": "x", "go": "/", "before": ["sh", "-c", f"echo {{run}} $PW >> {note}"]},
             {"name": "Late", "after": ["sh", "-c", f"echo . >> {b.tmp}/late; test $(wc -l < {b.tmp}/late) -gt 3"]},
             {"name": "Secret", "type": {"secret": "PW"}, "into": "Password", "only": ["none"]}]
    got = b.walk(steps, "one", "two")
    runs = note.read_text().split()
    check(got == (0, [[W, W, L]] * 2) and len({*runs}) == 2 and "hunter2" not in runs,
          f"a command before, with a word of each target's own and no secret, and one after until it works {got} {runs}")
    unset = {"name": "Unset", "type": {"secret": "UNSET_ONE"}, "into": "Password", "full": True}
    got = b.walk([steps[0], unset], "one", short=["one"])
    check(got == (0, [[W, L]]), f"a secret only a step left out needs may be unset {got} {b.said}")
    got = b.walk([steps[0], unset], "one", "two", short=["one"])
    check(got == (2, []) and "isn't set" in b.said, f"but not if any target takes that step {got}")
    got = b.walk([{"name": "x", "after": ["sh", "-c", "echo why >&2; exit 3"], "within": 1},
                  {"name": "y", "go": "/"}], "one")
    check(got == (1, [[B, N]]) and b.why(0).endswith(": why"), f"a command that fails breaks its step {got} {b.why(0)}")

    page = page_ = {"name": "x", "go": "/"}
    steps = [page, {**page, "full": True}, {**page, "only": ["t*"]}]
    got = b.walk(steps, "one", "two", short=["two"], note="How it <was>")
    check("<p>How it &lt;was&gt;</p>" in b.page, "a note is at the top, as words")
    check(got == (0, [[W, W, L], [W, L, W]]) and b.why(1, 1) == "Skipped here on purpose. Checked in one." and b.why(2) == "Skipped here on purpose. Checked in two."
          and "<h1>Nothing wrong found in the 4 taken; 2 of 6 left out: 1 on one, 1 on two" in b.page
          and "<h2>Not tried, or not all checked</h2>" in b.page, f"steps left out are said to be {got}")
    got = b.walk([{"name": "x", "go": "/"}], "one", checks={})
    check(got == (2, [[U]]) and "not checked: errors in the console" in b.why(0) and "1 of 1 not all checked" in b.page,
          f"a check a browser can't have is said {got} {b.why(0)}")

    outs = []
    for on in ("one", "two"):
        b.walk(steps[:1], on, more=("--build", "abc <1>"))
        outs.append(b.out)
    both = b.tmp / "both"
    def join(*dirs, more=()):
        return subprocess.run([SB, "walk", *(x for d in dirs for x in ("--join", str(d))), *more, "--out", str(both)],
                              env=b.env, capture_output=True, text=True)
    r = join(*outs)
    page = (both / "index.html").read_text()
    check(r.returncode == 0 and "All 2 work" in page and all((both / p).exists() for p in ("1-1-1.png", "2-1-1.png")),
          f"two walks on one page {r.stdout}{r.stderr}")
    check(f"http://localhost:{b.site}" in page, "the page says which site it was")
    check("<p>Built from abc &lt;1&gt;</p>" in page, "and what it was built from")
    both = b.tmp / "gone"
    r = join(*outs, more=("--lost", "three"))
    page = (both / "index.html").read_text()
    said = "Nothing wrong found in the 2 taken; 1 of 3 not tried: 1 on three"
    check(r.returncode == 2 and r.stdout.startswith(said) and f"<h1>{said}</h1>" in page and f": {said}</title>" in page
          and "All of three" in page, f"a target whose walk was lost is not tried {r.stdout}{r.stderr}")
    b.walk([page_, {**page_, "only": ["two"]}], "one")
    parts = [b.out]
    b.walk([page_, {**page_, "only": ["two"]}], "two")
    both = b.tmp / "where"
    join(*parts, b.out)
    got = json.loads((both / "results.json").read_text())["targets"][0]["results"][1]
    check(got["why"] == "Skipped here on purpose. Checked in two.", f"where a step was taken instead is told of all that are joined {got}")
    for what, step, kw in (("build", page_, {"more": ("--build", "def")}), ("steps", {**page_, "go": "/fine"}, {}), ("site", page_, {"site": f"http://127.0.0.1:{b.site}"}),
                           ("steps and checks", page_, {"checks": {"over": "p"}})):
        b.walk([step], "two", **{"more": ("--build", "abc <1>"), **kw})
        both = b.tmp / f"other{b.count}"
        r = join(outs[0], b.out)
        check(r.returncode == 2 and f"aren't of the same {what}" in r.stderr and not both.exists(), f"walks that differ in {what} aren't joined {r.stdout}{r.stderr}")
    old = json.loads((outs[1] / "results.json").read_text())
    shutil.copytree(outs[1], b.tmp / "named")
    (b.tmp / "named/results.json").write_text(json.dumps(old | {"walk": "another"}))
    both = b.tmp / "othername"
    r = join(outs[0], b.tmp / "named")
    check(r.returncode == 2 and "aren't of the same steps file" in r.stderr and not both.exists(), f"nor walks of two steps files, though they do the same {r.stdout}{r.stderr}")
    old = json.loads((outs[0] / "results.json").read_text())
    old["targets"][0] |= {"date": "2001-02-03 04:05 PST", "slow_ms": 500}
    (outs[0] / "results.json").write_text(json.dumps(old))
    (outs[1] / "1-1.png").unlink()
    both = b.tmp / "lost"
    r = join(*outs)
    page = (both / "index.html").read_text()
    check(r.returncode == 2 and "2001-02-03" in page and page.count(time.strftime("%Y-")) >= 2 and "its picture is lost" in page
          and "busy for 500 ms on one; taps not slowed on two" in page, f"each walk's date and pace, and a picture that's gone {r.stdout}{r.stderr}")
    both = b.tmp / "twice"
    r = join(outs[0], outs[0])
    check(r.returncode == 2 and "in two of these" in r.stderr and not both.exists(), "a target is in one of them")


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
        ms = json.loads((b.out / "results.json").read_text())["targets"][0]["slow_ms"]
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
    with mock.patch.dict(os.environ, b.env), mock.patch.object(webdriver.Browser, "late", side_effect=webdriver.Refused("no", "")), \
            contextlib.redirect_stdout(io.StringIO()):
        status = walk.main([*b.command([{"name": "Link", "go": "/", "tap": {"css": "#other"}}], "one")[2:], "--slow"])
    check(status == 2 and "0 of 0 taps met a page kept busy for 500 ms, not known for 1 more" in (b.out / "index.html").read_text(),
          "a count of late taps that can't be had isn't told as none")
    PAGES["/over"] = SLIDE + "<div style='position:fixed;inset:0'></div>"
    got = b.walk([{"name": "x", "go": "/over", "tap": "Close", "again": 100, "within": 1}], "one")
    check(got == (1, [[B]]) and "lies over" in b.why(0), f"what's covered isn't tapped twice {b.why(0)}")


def lacking(b, driver):
    """What a target lacks, what a person found, and what is asked of `target up`."""
    b.targets(one=driver, two=driver, none=driver)
    steps = [{"name": "Plain", "go": "/"}, {"name": "Loud", "go": "/", "needs": ["camera", "sound"], "apart": True},
             {"name": "After", "go": "/"}, {"name": "Fresh", "go": "/", "apart": True}]
    lacks, own = b.tmp / "lacks.json", b.tmp / "own.toml"
    lacks.write_text(json.dumps({"one": {"sound": "its <clock> stands", "camera": None, "extra": None}, "two": {"sound": None, "camera": None, "*": None}, "none": {"*": "it isn't sealed"}}))
    got = b.walk(steps, "one", "two", more=("--lacks", str(lacks)))
    check(got[0] == 2 and got[1] == [[W, N, N, W], [W] * 4], f"a step that needs what a target lacks isn't tried there {got}")
    check(b.why(1) == "it needs sound: its <clock> stands" and "step 2 couldn't be tried" in b.why(2) and "its &lt;clock&gt; stands" in b.page,
          f"and it says why {b.why(1)} {b.why(2)}")
    b.pid.unlink(missing_ok=True)
    got = b.walk(steps, "none", more=("--lacks", str(lacks)))
    check(got == (2, [[N] * 4]) and b.why(3) == "it isn't sealed" and not b.pid.exists(), f"one that lacks all isn't even started {got} {b.why(3)}")
    for said, why in ({"one": ["sound"]}, "lacks.json"), ({"one": {"sound": 1}}, "or null"), ({"one": {"soud": "x", "camera": None}}, "if it has sound"), \
            ({"two": {}}, "says nothing of one"), ({"one": {"sound": None, "camera": None}, "won": {"sound": "x"}}, "no target won"):
        lacks.write_text(json.dumps(said))
        check(b.walk(steps, "one", more=("--lacks", str(lacks))) == (2, []) and why in b.said, f"a word it doesn't know, or that's missing, is told {b.said}")

    own.write_text((b.tmp / "shotbox/targets.toml").read_text().replace("[two]", "[mine]"))
    got = b.walk(steps[:1], "mine", more=("--config", str(own), "--port", "4001", "--port", "4002", "--proxy", "4003"))
    asked = json.loads(Path(f"{b.pid}.asked").read_text())
    check(got[1] == [[W]] and asked["ports"] == [b.site, 4001, 4002, 4003] and asked["proxy"] == 4003, f"a file's target, ports and a proxy {got} {asked}")

    away = "http://192.0.2.1"
    for more, ports, internet in (("--proxy", "4003"), [4003], False), ((), [], True):
        b.walk(steps[:1], "one", site=away, more=more)
        asked = json.loads(Path(f"{b.pid}.asked").read_text())
        check(asked["ports"] == ports and asked["internet"] == internet, f"another site is reached by the proxy or the internet, not both {more} {asked}")
    own.write_text('[sealed]\nkind = "browser"\ndriver = "true"\n')
    got = b.walk(steps[:1], "sealed", site=away, more=("--config", str(own)))
    check(got == (2, []) and "sealed reaches only ports of this machine" in b.said and away in b.said and not b.out.exists(), f"a sealed browser that can't reach it is told before anything starts {got} {b.said}")

    heeds = json.dumps({"webdriver": driver["url"], "capabilities": {"browserName": "firefox"}, "proxy": 4003})
    own.write_text(f"""[heeds]\nkind = "command"\nrun = {json.dumps(["sh", "-c", f"echo '{heeds}'; exec sleep 60"])}\n""")
    for more, told in (("--proxy", "4003"), True), ((), False):
        got = b.walk(steps[:1], "heeds", more=("--config", str(own), *more))
        check(got == (0, [[W]]) and ("Chrome can still send WebRTC past" in b.page) == told, f"what isn't known of a proxy is on the page {told} {got} {b.why(0)}")

    (b.tmp / "shot.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    found = b.tmp / "found.toml"
    found.write_text("""title = "T"\ndate = "2026-12-27"\nsummary = "It loses <work>"
[[finding]]\ntitle = "Gone"\nseverity = "major"\non = ["one"]\nseen = "s"\nexpected = "e"\nsteps = ["Reload"]
pictures = [{ file = "shot.png", shows = "Empty" }]\n""")
    got = b.walk(steps[:1], "one", more=("--findings", str(found)))
    check(got == (1, [[W]]) and b.headline() == "Found by hand: 1 major. In the steps: All 1 work" and b.page.index("It loses &lt;work&gt;") < b.page.index("Gone") < b.page.index("Every step")
          and 'src="finding-1-1.png"' in b.page and (b.out / "finding-1-1.png").exists() and (b.out / "1-1.png").exists(), "what a person found is on the page, before the steps")
    first = b.out
    b.walk(steps[:1], "two")
    plain = b.out
    (b.tmp / "more.toml").write_text(found.read_text().replace("It loses <work>", "It <also> stutters").replace('"Gone"', '"Slow"').replace('"major"', '"critical"'))
    (b.tmp / "small.toml").write_text(found.read_text().replace('"major"', '"minor"'))

    def join(*folders, more=()):
        join.n += 1
        out = b.tmp / f"joined{join.n}"
        r = subprocess.run([SB, "walk", *(w for f in folders for w in ("--join", str(f))), *more, "--out", str(out)], env=b.env, capture_output=True, text=True)
        got = json.loads((out / "results.json").read_text())
        return r.returncode, got["summary"], got, (out / "index.html").read_text(), out
    join.n = 0
    code, said, got, page, out = join(plain, first)
    file = got["findings"]["finding"][0]["pictures"][0]["file"]
    check(code == 1 and said == "Found by hand: 1 major. In the steps: All 2 work" and "Gone" in page and f'src="{file}"' in page and (out / file).exists(),
          f"what was found in a walk is on the joined page too, and in its status {code} {said}")
    code, said, got, page, again = join(out, more=("--findings", str(b.tmp / "more.toml")))
    check(code == 1 and said.startswith("Found by hand: 1 critical, 1 major.") and "Slow" in page and "Gone" in page and "It &lt;also&gt; stutters It loses" in page, f"and beside a join's own, joined again {code} {said}")
    check(join(plain, first, more=("--findings", str(found)))[1] == "Found by hand: 1 major. In the steps: All 2 work", "the same one is told once")
    (first / "finding-1-1.png").unlink()
    _, _, got, _, _ = join(first)
    check(got["findings"]["finding"][0]["pictures"] == [] and "picture is lost: Empty" in got["notes"][-1], f"one whose picture is gone stays {got['notes']}")
    got = b.walk(steps[:1], "one", more=("--findings", str(b.tmp / "small.toml")))
    check(got[0] == 0 and b.headline() == "Found by hand: 1 minor. In the steps: All 1 work", f"a minor one is told, and is no failure {got} {b.headline()}")
    found.write_text('title = "T"')
    got = b.walk(steps[:1], "one", more=("--findings", str(found)))
    check(got == (2, []) and "it needs summary" in b.said and not b.out.exists(), "a findings file that's wrong is told before anything is walked")


def first_lines():
    """Of what a driver says, its reason, and none of its stack."""
    clean = walk.Secrets()
    for said, want in (("session not created: x\nfrom chrome not reachable\n#0 0x55", "session not created: x from chrome not reachable"),
                       ("no such element\n#0 0x55", "no such element"), ("one line", "one line")):
        check(walk.brief(said, clean) == want, f"a driver's reason is told whole: {walk.brief(said, clean)}")


def stand_in(b, driver):
    b.targets(one=driver, two=driver, gone={**driver, "url": "http://127.0.0.1:9"})
    typed = {"name": "Type", "go": "/", "type": {"secret": "PW"}, "into": "Password"}
    asked.clear()
    got = b.walk([{"name": "x", "go": "/", "gone": "words"}], "one")
    check(got == (0, [[W]]) and len(asked) > 1, f"a page that gives no answer once is asked again {got} {b.said}")
    got = b.walk([typed], "one")
    check(got == (1, [[B]]) and b.why(0).endswith("can't type [PW] or \"[PW]\"") and not b.leaks(),
          f"a driver's quote of the secret is taken out: {b.why(0)}")
    check("Half a letter: \ufffd" in b.page, "half a letter in a page's title leaves a report")
    closed.clear()
    b.targets(one={**driver, "window": [800, 600]}, two=driver, gone={**driver, "url": "http://127.0.0.1:9"})
    got = b.walk([{"name": "x", "go": "/"}], "one")
    check(got == (2, [[N]]) and "no window here" in b.why(0) and closed == ["/session/s"], f"a session is closed where its window can't be set {got} {b.why(0)} {closed}")
    b.targets(one=driver, two=driver, gone={**driver, "url": "http://127.0.0.1:9"})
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
    with mock.patch.dict(os.environ, b.env), mock.patch.object(webdriver, "ANSWER", 1):
        b.command([])
        steps = [{**hang[0], "within": 1}, {**FRONT, "apart": True}]
        # The killed walk's lease may take a moment to be given up.
        for _ in range(20):
            began = time.monotonic()
            status = walk.main(b.command(steps, "one")[2:])
            results = json.loads((b.out / "results.json").read_text())["targets"][0]["results"]
            if " has it" not in results[0].get("why", ""):
                break
            time.sleep(0.5)
    got = [r["result"] for r in results]
    check(status == 1 and got == [B, N] and time.monotonic() - began < 12,
          f"a browser that stops answering is a broken step {got} {results[0]}")

    b.targets(one={"kind": "webdriver", "url": driver["url"], "capabilities": {"browserName": "stand-in"}},
              far={"kind": "webdriver", "url": "http://192.0.2.1:1"})
    got = b.walk([{"name": "x", "go": "/"}], "one")
    check(got == (0, [[W]]), f"a webdriver target is one already running {got} {b.said}")


    b.targets(odd={**driver, "url": driver["url"] + "/odd"}, one=driver)
    got = b.walk([{"name": "x", "go": "/"}], "odd", "one")
    check(got == (2, [[N], [W]]) and "isn't a WebDriver" in b.why(0),
          f"an odd answer to a start leaves the other targets be {got} {b.why(0)}")
    odd = webdriver.Browser.__new__(webdriver.Browser)
    odd.url = driver["url"] + "/odd"
    for what in (odd.picture,):
        try:
            what()
            said = ""
        except webdriver.Silent as e:
            said = str(e)
        check("isn't a WebDriver" in said, "an odd answer is one that says nothing")


def secrets():
    """However a writer escapes it."""
    for secret in ("p@ss!word", "a'b/c (d)*~+&\"<\\ \u00e9\U0001f600 z"):
        known = walk.Secrets(PW=secret)
        forms = {"as it is": secret, "encodeURIComponent": quote(secret, safe="!'()*~"), "encodeURI": quote(secret, safe=";,/?:@&=+$!'()*~#"),
                 "quote": quote(secret), "a form's": quote_plus(secret), "lower": re.sub("%..", lambda m: m[0].lower(), quote(secret, safe="")),
                 "every byte": "".join(f"%{b:02X}" for b in secret.encode()), "JSON": json.dumps(secret)[1:-1],
                 "JSON as it is": json.dumps(secret, ensure_ascii=False)[1:-1], "repr": repr(secret)[1:-1], "HTML": html.escape(secret),
                 "HTML by number": "".join(f"&#{ord(c)};" if not c.isalnum() and c != " " else c for c in secret)}
        told = {k: v for k, form in forms.items() if (v := known.clean(f"at x={form}.")) != "at x=[PW]."}
        check(not told, f"a secret is taken out in every form {told}")
    told = {}
    for space in filter(str.isspace, map(chr, range(sys.maxunicode + 1))):
        secret = f"hunter{space}two"
        for form in (secret, quote(secret), quote_plus(secret), json.dumps(secret)[1:-1], repr(secret)[1:-1],
                     f"hunter&#{ord(space)};two", f"hunter&#x{ord(space):x};two"):
            if (v := walk.Secrets(PW=secret).clean(f"at x={form}.")) != "at x=[PW].":
                told[form] = v
    check(not told, f"and with any whitespace in it {told}")


def typed_into():
    words = ["".join(w) for n in range(5) for w in itertools.product("ab", repeat=n)]
    put = {(had, text): {text, *(had[:n] + text + had[n:] for n in range(len(had) + 1))} for had in words for text in words[1:7]}
    wrong = [(v, *k) for k, right in put.items() for v in words if walk.holds(v, *k) != (v in right)]
    check(not wrong, f"what was typed is found wherever it went in, and only there {wrong[:3]}")
    long, start = "a" * 2 ** 20, time.monotonic()
    check(walk.holds(long + "z", long, "z") and not walk.holds(long, long, "z") and time.monotonic() - start < 5, "a long text's end is found at once")


def refused(b, driver):
    b.targets(one=driver)
    go = {"name": "x", "go": "/"}
    for what, steps, kw in (
            ("password", [go], {"site": "http://u:hunter2@localhost"}),
            ("password", [{"name": "x", "go": "//u:hunter2@localhost/"}], {}),
            ("leaves the site", [{"name": "x", "go": "//example.com/"}], {}),
            ("go of its own", [{"name": "x", "see": "y", "apart": True}], {}),
            ("nothing is still", [{**go, "still": "li"}], {}),
            ("before is", [{**go, "before": "rm x"}], {}),
            ("checks: loud is nothing known", [go], {"checks": {"loud": "x"}}),
            ("none of them empty", [go], {"checks": {"console": [""]}}),
            ("would take no step", [{**go, "only": ["two"]}, {**go, "full": True}], {"short": ["one"]}),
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


# Each group is a run of its own, so that they can go at once.
GROUPS = "quick", "chrome", "fails", "pages"


def main(on):
    if subprocess.run(["systemctl", "--user", "show-environment"], capture_output=True).returncode:
        return "all of it: no systemd of the user's"
    if sys.version_info < (3, 11):
        return "all of it: Python 3.11 reads its files"
    with tempfile.TemporaryDirectory() as tmp:
        b = Bench(Path(tmp))
        fake = {"url": f"http://127.0.0.1:{serve(StandIn)}"}
        if "quick" in on:
            secrets()
            typed_into()
            refused(b, fake)
            stand_in(b, fake)
            lacking(b, fake)
            first_lines()
            commands(b, fake)
            console(b)
            groups(b, fake)
        program = os.environ.get("SHOTBOX_CHROMEDRIVER") or shutil.which("chromedriver")
        chrome = os.environ.get("SHOTBOX_CHROME") or shutil.which("google-chrome")
        if on != {"quick"} and not (program and chrome):
            return "in a real browser: no chromedriver and Chrome"
        capabilities = {"goog:chromeOptions": {
            "binary": chrome, "args": ["--headless=new", "--window-size=900,700"]}}
        if on & {"chrome", "fails"}:
            with started(program, Path(tmp) / "b", "--disable-build-check", unasked=True) as (_, url):
                driver = {"url": url, "capabilities": capabilities}
                if "chrome" in on:
                    real(b, driver)
                    slow(b, driver)
                    by_hand(b, driver)
                    left_over(b, program, ["--disable-build-check"], capabilities)
                if "fails" in on:
                    honest(b, driver)
        gecko, firefox = os.environ.get("SHOTBOX_GECKODRIVER") or shutil.which("geckodriver"), os.environ.get("SHOTBOX_FIREFOX") or shutil.which("firefox")
        if "pages" in on:
            with started(program, Path(tmp) / "c") as (_, url):
                by_a_page(b, program, "chrome", url, {"browserName": "chrome", **capabilities})
        if "pages" in on and gecko and firefox:
            options = {"browserName": "firefox", "moz:firefoxOptions": {"binary": firefox, "args": ["-headless"]}}
            with started(gecko, Path(tmp) / "g", "--websocket-port", "0") as (_, url):
                by_a_page(b, program, "firefox", url, options)
            left_over(b, gecko, ["--websocket-port", "0"], {"moz:firefoxOptions": {"binary": firefox, "args": ["-headless"]}})
        for _ in range(50):
            if not of(tmp):
                break
            time.sleep(0.1)
        check(not of(tmp), f"nothing that these tests started is left {[*of(tmp).values()] or ''}")
        if "pages" in on and not (gecko and firefox):
            return "that no Firefox is left: no geckodriver and Firefox"


hung, asked, closed = threading.Event(), [], []
if __name__ == "__main__":
    if sys.argv[1:2] == ["hand"]:
        sys.exit(hand(*sys.argv[2:]))
    if unknown := {*sys.argv[1:]} - {*GROUPS}:
        sys.exit(f"no group {', '.join(sorted(unknown))}: {', '.join(GROUPS)}")
    not_run = main({*(sys.argv[1:] or GROUPS)})
    print(f"{'skip' if not_run else '    '}  walk: {checks} checks, {fails} failed" + (f"; NOT RUN: {not_run}" if not_run else ""))
    sys.exit(bool(fails))
