#!/usr/bin/env python3
"""shotbox replay, in a real headless Chrome where there's a chromedriver (as
test/walk_test.py finds it): a made-up shop with every sample's fault, and with none.
test/replay_test.py [WORDS]: only the groups with these in their names."""

import collections
import contextlib
import functools
import io
import itertools
import json
import os
import random
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from concurrent import futures
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve()
sys.path[:0] = [str(HERE.parent), str(HERE.parent.parent)]
import walk_test  # noqa: E402
from shotbox import replay, walk  # noqa: E402
from shotbox.replay import BOTH, BROKE, NEITHER, RIGHT, WRONG, Try  # noqa: E402
from walk_test import check, ended, serve, started, toml  # noqa: E402

SB = str(HERE.parent.parent / "bin/shotbox")
FRONT = "<h1>Shop</h1><a href=/basket>Basket</a>"
BASKET = """<h1>Your basket</h1><p id=busy>Loading</p><label>Name <input id=who></label>
    <button onclick="out.textContent = who.value ? 'Paid, CHARGES' : 'Who are you?'">Pay</button><p id=out></p>
    <script>setTimeout(() => busy.remove(), 200)</script>"""
SOUND = """<h1>Radio</h1><p id=out>Sound on</p><script>onkeydown = (e) => { if (e.key === 'Enter') out.textContent = 'KEY'; }</script>"""
LIST = """<h1>Items</h1><p style="width:WIDTH">One</p><p style="height:3000px">Two</p>"""
ROWS = """<ul><li>Pear</li></ul><button onclick="MOVE;out.textContent='Bought'">Buy</button><p id=out></p>"""
POKED = """<h1>Door</h1><p id=out></p><script>setInterval(async () => { out.textContent = await (await fetch('/poked')).text(); }, 50)</script>"""
LOUD = """<h1>News</h1><script>console.error('one that is always there')</script><button onclick="out.textContent='More news';NOISE">More</button><p id=out></p>"""
FAULTY = {"CHARGES": "2 charges", "KEY": "Sound on", "WIDTH": "3000px", "MOVE": "document.querySelector('ul').style.marginTop='60px'",
          "NOISE": "console.error('lost it')", "OPEN": "It fell off"}
MENDED = {"CHARGES": "1 charge", "KEY": "Sound off", "WIDTH": "auto", "MOVE": "", "NOISE": "", "OPEN": "It opened"}
PAGES = {"/": FRONT, "/basket": BASKET, "/sound": SOUND, "/list": LIST, "/rows": ROWS, "/door": POKED, "/news": LOUD}


class Shop(walk_test.Quiet):
    """`mend` is what this one has for the words in PAGES; `spoil` changes each answer of either."""
    spoil = staticmethod(lambda path, page: (200, page))
    poked = False

    def do_GET(self):
        path = self.path.partition("?")[0]
        if path in ("/poke", "/door"):
            Shop.poked = path == "/poke"
        if path in ("/poke", "/poked"):
            return self.reply(Shop.spoil(path, self.mend["OPEN"] if Shop.poked else "Shut")[1].encode())
        page = PAGES.get(path)
        status, page = (404, "Not found") if page is None else Shop.spoil(path, page)
        if status is None:      # and no answer at all
            return time.sleep(6)
        for word, what in self.mend.items():
            page = page.replace(word, what)
        self.reply(f"<!doctype html>{page}".encode(), status)


class Faulty(Shop):
    mend = FAULTY


class Mended(Shop):
    mend = MENDED


class Acts(walk_test.Here):
    """A target with an action of its own."""
    actions = ("poke",)

    def act(self, lease, info, action, args):
        with urllib.request.urlopen(f"http://localhost:{lease.asked['ports'][0]}/poke") as r:
            r.read()


# One for each way there is to take a step or to look; every kind of step is in one.
QUICK, OPEN = {"within": 1}, {"within": 4}      # a page takes longer to open where much else runs
OK = ["sh", "ok.sh"]
SAMPLES = {
    "pay": {"right": {"see": ["your basket", "1 charge"]}, "wrong": {"see": "2 charges"}, "step": [
        {"name": "Front", "go": "/", "see": "Shop", **OPEN},
        {"name": "Basket", "tap": "Basket", "see": "Your basket", "gone": "Loading", **OPEN},
        {"name": "Name", "type": "Ada {run}", "into": "Name", **QUICK},
        {"name": "Pay", "before": [*OK, "before"], "tap": "Pay", "after": [*OK, "after"], **QUICK}]},
    "sound": {"right": [{"see": "Silence"}, {"see": "Sound off"}], "wrong": {"see": "Sound on"}, "step": [
        {"name": "Radio", "go": "/sound", "see": "Sound on", **OPEN}, {"name": "Key", "press": "Enter", **QUICK}]},
    "wide": {"right": {"see": "Items", "no": "sideways"}, "wrong": {"see": "Items", "has": "sideways"}, "step": [
        {"name": "List", "go": "/list", "scroll": 300, "see": {"css": "h1"}, **OPEN}]},
    "moved": {"right": {"see": "Bought", "no": "moved"}, "wrong": {"see": "Bought", "has": "moved"}, "step": [
        {"name": "Rows", "go": "/rows", "mark": "li", **OPEN}, {"name": "Buy", "tap": "Buy", "still": "li", "see": "Bought", **QUICK}]},
    "loud": {"right": {"see": "More news", "no": "console"}, "wrong": {"see": "More news", "has": "console"}, "step": [
        {"name": "News", "go": "/news", **OPEN}, {"name": "More", "tap": "More", **QUICK}]},
    "door": {"right": {"see": "It opened"}, "wrong": {"see": "It fell off", "gone": "Shut"}, "step": [
        {"name": "Door", "go": "/door", "see": "Shut", **OPEN}, {"name": "Poke", "act": ["poke"], **QUICK}]},
}


class Bench(walk_test.Bench):
    def __init__(self, tmp, driver):
        super().__init__(tmp)
        self.driver = driver
        self.old, self.new = serve(Faulty), serve(Mended)
        kind = {"kind": "replay_test:Acts", "pid": str(tmp / "pid"), **driver}
        self.targets(one=kind, two=kind)
        (tmp / "ok.sh").write_text('test ! -e "broken-$1"\n')

    def write(self, *names, name="f", **changed):
        """A findings file with these samples, or with one of `changed`'s in a sample's place."""
        samples = {n: changed.get(n, SAMPLES.get(n)) for n in names}
        file = self.tmp / f"{name}.toml"
        file.write_text('title = "Shop"\ndate = "2026-12-28"\nsummary = "x"\n' + "".join(
            f'[[finding]]\nid = "{n}"\ntitle = "About {n}"\nseverity = "major"\non = {toml(s.get("on", ["one"]))}\nseen = "x"\nexpected = "y"\nsteps = ["z"]\n'
            "[finding.replay]\n" + "".join(f"{k} = {toml(v)}\n" for k, v in s.items() if k in ("right", "wrong", "look"))
            + "".join("[[finding.replay.step]]\n" + "".join(f"{k} = {toml(v)}\n" for k, v in step.items()) for step in s["step"])
            for n, s in samples.items()))
        file.with_suffix(".replay.db").unlink(missing_ok=True)
        return file

    def args(self, file, port, *more, on=("one",), build="old"):
        return [str(file), "--site", f"http://localhost:{port}", "--build", build, *(x for n in on for x in ("--on", n)), *map(str, more)]

    def replay(self, *args, **kw):
        """In this process, so that a test can put its own in the way."""
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, self.env), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            status = replay.main(self.args(*args, **kw))
        self.said, self.err = out.getvalue(), err.getvalue()
        return status

    def tries(self, file):
        with contextlib.closing(sqlite3.connect(f"file:{file.with_suffix('.replay.db')}?mode=ro", uri=True)) as db:
            return db.execute("SELECT finding, saw, early, picture FROM try JOIN sitting ON sitting.id = sitting ORDER BY try.id").fetchall()


# Every way a page has of spoiling a step. Each is a script at the page's end,
# which finds the control by the words a person would.
FIND = """const all = [...document.querySelectorAll('button, a, label')].filter((e) => e.textContent.trim().startsWith(%s)), it = all[0], field = it && (it.querySelector('input') || it);"""
CONTROL = {
    "renamed": "it.childNodes[0].data = 'Go on '",
    "hidden": "it.style.visibility = 'hidden'",
    "disabled": "field.disabled = true; field.removeAttribute('href'); field.ariaDisabled = 'true'",
    "there twice": "it.after(it.cloneNode(true))",
    "gone": "it.remove()",
    "under a lid": "it.insertAdjacentHTML('afterend', '<div style=\"position:fixed;inset:0;background:red\"></div>')",
}
ANSWERS = {
    "a 500": (500, "Something went wrong"), "blank": (200, ""), "a page to sign in": (200, "<h1>Sign in</h1><input type=password>"),
    "never done loading": (None, ""),
}
OPENS = {"/": "/", "/sound": "/sound", "/list": "/list", "/rows": "/rows", "/door": "/door", "/news": "/news", "Basket": "/basket"}


def spoiled(step):
    """What can go wrong with this one: each way's name, and the page it makes of (path, page)."""
    for at in (step.get("go"), step.get("tap")):
        for what, answer in ANSWERS.items() if at in OPENS else ():
            yield what, lambda path, page, at=at, answer=answer: answer if path == OPENS[at] else (200, page)

    def adding(script):
        return lambda path, page: (200, f"{page}<script>{script}</script>")
    for control in filter(None, (step.get("tap"), step.get("into"))):
        for what, script in CONTROL.items():
            if what == "under a lid" and "tap" not in step:
                continue        # typing goes to the field all the same
            yield f"{control} {what}", adding(FIND % json.dumps(control) + f"if (it) {{ {script} }}")
    if isinstance(step.get("see"), str):
        yield "what it sees has other words", lambda path, page, words=step["see"]: (200, page.replace(words, "Other words"))
    if isinstance(step.get("see"), dict):
        yield "what it sees isn't there", lambda path, page, tag=step["see"]["css"]: (200, page.replace(f"<{tag}>", "<h2>"))
    if "gone" in step:
        yield "what should go stays", adding(f"document.body.append({json.dumps(step['gone'])})")
    if "press" in step:
        yield "the key goes nowhere", adding("addEventListener('keydown', (e) => e.stopImmediatePropagation(), true); onkeydown = null")
    if "scroll" in step:
        yield "nothing scrolls", adding("document.documentElement.style.overflow = 'hidden'")
    if "mark" in step or "still" in step:
        yield "what should be still isn't there", lambda path, page: (200, page.replace("<li>", "<p>"))


KINDS = {"go", "tap", "type", "press", "scroll", "see", "gone", "mark"}     # those that `spoiled` spoils; the rest are below


def break_it(b, name, n, never):
    """Break this step of this sample in every way, and have `never` run it and say what came of it."""
    done, steps = replay.do, SAMPLES[name]["step"]
    step = steps[n - 1]
    for what, spoil in spoiled(step):
        with mock.patch.object(Shop, "spoil", staticmethod(spoil)):
            never(name, f"step {n}: {what}")
    for when in (w for w in ("before", "after") if w in step):
        (b.tmp / f"broken-{when}").touch()
        never(name, f"step {n}: its command {when} it fails")
        (b.tmp / f"broken-{when}").unlink()

    def at_this(happens):
        def do(browser, site, now, *rest):
            if now["name"] == step["name"]:
                happens(browser)
            return done(browser, site, now, *rest)
        return mock.patch.object(replay, "do", do)

    def stop(_):
        raise KeyboardInterrupt

    def lose(browser):
        browser.url = "http://127.0.0.1:9/session/x"

    def cannot(*_):
        raise walk.targets.Unable("one doesn't support poke")
    # Whatever the step, these come out of it the same way: one sample's first, middle and last will do.
    ends = {"the browser quits": lambda browser: browser.quit(), "its driver is gone": lose, "we're stopped": stop}
    for what, happens in {**(ends if name == "pay" and n in (1, 2, len(steps)) else {}), **({"the target can't": cannot} if "act" in step else {})}.items():
        with at_this(happens):
            never(name, f"step {n}: {what}")


@contextlib.contextmanager
def lent(b, *_):
    """The browser with no lease of it, which takes as long as all the rest."""
    yield {"webdriver": b.driver["url"], "capabilities": b.driver["capabilities"], "lease": "", "actions": ()}


def looks_and_proof(b):
    """What needs no browser."""
    check({k for s in SAMPLES.values() for step in s["step"] for k in step} >= walk.DOES and KINDS | {"act", "before", "after"} == walk.DOES,
          "every kind of step there is is in a sample, and is broken")

    def after(*said, within=10, hold=1):
        """settle(), on a clock of its own: what the page shows, each for so many seconds."""
        clock = [0.0]
        with mock.patch.object(replay.time, "monotonic", lambda: clock[0]), mock.patch.object(replay.time, "sleep", lambda s: clock.__setitem__(0, clock[0] + s)):
            def look():
                at = 0
                for what, seconds in said:
                    at += seconds
                    if clock[0] < at:
                        return what
                return said[-1][0]
            return replay.settle(look, within, hold), clock[0]
    long = 99
    (found, took), at = after((WRONG, 2), (RIGHT, long))
    check(found == RIGHT and 2 <= took < 2.5 and at < 4, f"right counts once it holds {found, took, at}")
    (found, took), at = after((NEITHER, 1), (RIGHT, 2), (WRONG, long), hold=4)
    check(found == WRONG and 3 <= took < 3.5 and 10 <= at < 11, f'"Saved", and then an error, is wrong {found, took, at}')
    check(after((NEITHER, 9.9), (RIGHT, long))[0][0] == RIGHT, "right that comes at the last moment has its time to hold")
    check(after((NEITHER, 9.9), (RIGHT, .5), (WRONG, long))[0][0] == WRONG, "and to turn")
    check(after((BOTH, long))[0][0] == BOTH, "both is both")
    r, w = Try(RIGHT), Try(WRONG)
    for tries, good in (([], None), ([w] * 2, None), ([w] * 3, True), ([w, r, w, r, r, w], True), ([r] * 9 + [w] * 3, True), ([r] * 9, None),
                        ([r] * 10, False), ([r] * 9 + [w, r], False), *(([w, w, Try(bad, why="x")], False) for bad in (NEITHER, BOTH, BROKE)),
                        ([w, w, Try(BROKE, why="x"), w], False)):
        got = replay.proof(tries)
        check((got and got[0]) == good, f"a proof of {''.join(t.saw[0] for t in tries) or 'nothing'}: {got}")
    tries = [w, r, w, w]
    check(replay.proof([*tries, Try(replay.CHANGED, why="x")])[0] is False, "nor is anything that changed meanwhile")

    with mock.patch.object(replay, "is_there", lambda page, at: at in page):
        for look, fault, there in (({"see": "a"}, None, True), ({"see": ["a", "c"]}, None, False), ({"see": "a", "gone": "b"}, None, False), ({"see": "a", "gone": "c"}, None, True),
                                   *(({"see": "a", key: "cut"}, fault, fault is want) for key, want in (("has", True), ("no", False)) for fault in (True, False, None))):
            check(replay.shows("ab", look, lambda _, fault=fault: fault) == there, f"{look} on a page with a and b, its fault {fault}: {there}")
    for found, why, is_ in ((["x"], "", True), (["x"], "y", True), ([], "", False), ([], "y", None)):
        with mock.patch.dict(replay.LOOKS, {"words cut off": lambda *_, found=found, why=why: (found, why)}):
            fault, unsure, seen = replay.faults(None, {}, [])
            check(fault("cut") is is_ and bool(unsure) == (is_ is None) and seen.get("cut", []) == found, f"a check that found {found} and couldn't tell {why!r}: {is_}")


def page(b):
    odd = "</style><script>alert(1)</script> & more"
    look = {"look": f"Is it nice? {odd}", "step": SAMPLES["pay"]["step"][:2]}
    file = b.write("pay", "sound", "moved", "looks", "bare", name="page", looks=look, bare=SAMPLES["wide"])
    file.write_text(re.sub(r"\[finding.replay\](?!.*\[finding.replay\]).*", "", file.read_text(), flags=re.S).replace("About sound", odd))
    got = b.replay(file, b.old, "--prove")
    check(got == 2 and "3 of 5 proven" in b.said and "not proven: looks, on one, build old: for a person to say" in b.said, f"what's for a person to say isn't proven {got} {b.said}")
    out = b.tmp / "report"
    spoil = {"/sound": lambda page: page.replace("KEY", "Sound on"), "/rows": lambda page: page.replace(">Buy<", ">Get it<")}
    with mock.patch.object(Shop, "spoil", staticmethod(lambda path, page: (200, spoil.get(path, str)(page)))):
        got = b.replay(file, b.new, "--out", out, build="new")
    report, text = json.loads((out / "results.json").read_text()), (out / "index.html").read_text()
    order = [(f["answer"], f["finding"]["id"]) for f in report["findings"]]
    check(got == 1 and order == [("still there", "sound"), ("couldn't tell", "moved"), ("couldn't tell", "looks"), ("couldn't tell", "bare"), ("fixed", "pay")]
          and report["summary"] == "5 findings: 1 still there, 3 couldn't tell, 1 fixed" == b.said.splitlines()[-2], f"the worst first, as it's printed {got} {order} {b.said}")
    at = [text.find(f'<section id="{name}">') for _, name in order]
    check(-1 not in at and at == sorted(at) and "<h1>5 findings: 1 still there" in text and text.index("nothing to use is") > 0, f"and on the page {at}")
    check("<script" not in text and text.count("</style>") == 1 and walk_test.html.escape(odd) in text and "default-src 'none'" in text, "what's written shows as text")
    sides = {f["finding"]["id"]: f["on"][0] for f in report["findings"]}
    pictures = {name: [side.get(when, {}).get("picture") for when in ("before", "now")] for name, side in sides.items()}
    check(all(None not in pictures[name] and len({*pictures[name]}) == 2 for name in ("pay", "moved")), f"before and now {pictures}")
    check(all((out / p).read_bytes().startswith(b"\x89PNG\r") and text.count(f'<img src="{p}"') for two in pictures.values() for p in two if p) and all(pictures["looks"]) and pictures["bare"] == [None, None]
          and {p.name for p in out.iterdir()} == {"index.html", "results.json", *(p for two in pictures.values() for p in two if p)}, "each beside the page, and in it")
    kept = replay.Kept(file.with_suffix(".replay.db"), False)
    first = {row[0]: row[1][:16] + ".png" for row in kept.ask("SELECT finding, picture FROM try JOIN sitting ON sitting.id = sitting JOIN run ON run.id = run WHERE kind = 'prove' AND saw = 'wrong' AND picture IS NOT NULL")}
    check(first == {name: pictures[name][0] for name in ("pay", "sound", "moved")}, "before is the fault, as the proof saw it")
    sitting = kept.new("sitting", run=kept.new("run", kind="prove", site="x", build="x", began="x"), finding="x", target="x", hash="x", began="x")
    for saw in (RIGHT, WRONG, RIGHT):
        kept.add(sitting, Try(saw), saw.encode())
    check(kept.picture(sitting)[0] == b"wrong", "also where the proof saw it only now and then")
    check((sides["pay"]["before"]["build"], sides["pay"]["now"]["build"], sides["pay"]["now"]["tries"], sides["pay"]["before"]["showed"]) == ("old", "new", 3, 3), f"with what each was of {sides['pay']}")
    had = len(b.tries(file))
    got = b.replay(file, b.new, "--out", out, build="new")
    check(got == 2 and "isn't empty" in b.err and len(b.tries(file)) == had, f"a folder with something in it is refused before anything is tried {got} {b.err}")
    got = b.replay(file, b.old, "--prove", "--out", b.tmp / "none")
    check(got == 2 and "--prove gives none" in b.err and not (b.tmp / "none").exists(), "a proof has no page")

    def stop(*_):
        raise KeyboardInterrupt
    with mock.patch.object(replay, "take", stop):
        got = b.replay(file, b.new, "--out", b.tmp / "stopped", build="newer")
    text = (b.tmp / "stopped/index.html").read_text()
    check(got == 2 and "5 findings: 5 couldn't tell" in text and "<p>stopped</p>" in text and "not tried there" in text, f"a run that's stopped has its page, which says so {got}")


def rule(b):
    """Every short row of tries, against the rule written a second time; and by how much chance can fool it."""
    r, w = Try(RIGHT), Try(WRONG)
    kinds = [r, w, Try(RIGHT, True), *(Try(bad, why=bad) for bad in (NEITHER, BROKE, replay.CHANGED))]
    proofs = {"none": [], "cut": [w, w], "seldom": [r] * 10, "broke": [w, w, Try(BROKE, why="x")], "3 of 3": [w] * 3, "3 of 4": [w, r, w, w], "early": [Try(WRONG, True)] * 3}
    differ, said, many = [], set(), {"3 of 3": 3, "early": 3, "3 of 4": 5}
    for (name, by), n, seen in itertools.product(proofs.items(), range(6), (False, True)):
        for tries in itertools.product(kinds, repeat=n):
            tries = [*tries]
            got = replay.answer(by, tries, seen)
            doubts = [None if t == r or t.saw == RIGHT and name == "early" else t for t in tries]
            alike = n > 2 and doubts[-1] and doubts[-1] == doubts[-2] == doubts[-3]
            if name not in many or any(t.saw == replay.CHANGED for t in tries):
                want = replay.UNSURE
            elif w in tries:
                want = replay.STILL
            elif n < many[name] and not alike:
                want = None
            else:
                want = replay.UNSURE if any(doubts) or seen else replay.FIXED
            said.add(want)
            if (got and got[0]) != want:
                differ.append((name, tries, seen, got, want))
    check(not differ and said == {replay.FIXED, replay.STILL, replay.UNSURE, None}, f"the rule is what it's said to be, for every row of up to 5 tries {differ[:2]}")
    check([replay.needed(n) for n in (3, 4, 6, 9, 12)] == [3, 5, 9, 14, 19], "so many tries, as the docs say")
    worst = max(sum(replay.comb(n - 1, 2) * p**3 * (1 - p)**(n - 3) * (1 - p)**replay.needed(n) for n in range(3, replay.MOST + 1)) for p in (k / 100 for k in range(1, 100)))
    check(0.03 < worst < 0.04, f"a fault that's still there is proven and then called fixed in {worst:.1%} at most, however often it shows")


def refused(b):
    def wrong(why, at="pay", port=None, args=(), **changed):
        sample = {**SAMPLES[at], **changed}
        file = b.write(at, name="refused", **{at: sample})
        got = b.replay(file, port or b.old, "--prove", *args)
        check(got == 2 and why in b.err and not file.with_suffix(".replay.db").exists(), f"refused, and nothing made: {why}: {b.err.strip()[-90:]}")
    step = {"name": "x", "go": "/"}
    wrong("right: it needs see", right={"gone": "Error"})
    wrong("right: it needs see", right={"no": "sideways"})
    wrong("wrong is a look", wrong="2 charges")
    wrong("right: no such thing as 'tap'", right={"see": "x", "tap": "y"})
    wrong("has is one of sideways", wrong={"see": "x", "has": "ugly"})
    wrong("only what the last step holds still", wrong={"see": "x", "has": "moved"})
    wrong("has and no are the same", wrong={"see": "x", "has": "cut", "no": "cut"})
    wrong("there's no target elsewhere", on=["one", "elsewhere"])
    wrong("it needs step", step=[])
    wrong("look is instead of right and wrong", look="Is it nice?")
    wrong("step 1: no such thing as 'tpa'", step=[{**step, "tpa": "x"}])
    wrong("step 1: only is for walks", step=[{**step, "only": ["one"]}])
    wrong("go leaves the site", step=[{**step, "go": "//example.com/"}])
    wrong("isn't set", step=[{**step, "type": {"secret": "UNSET_ONE"}, "into": "y"}])
    wrong("no finding has the id nope", args=("--only", "nope"))
    wrong("none of these findings is on one", on=["two"])
    file = b.write("pay", name="refused")
    plain = b.args(file, b.old, "--prove")
    for at, instead, why in ((2, "http://shop.example", "bought, sent or deleted each time"), (2, "http://me:pw@localhost/", "no user in it"), (2, "http://localhost/?key=pw", "no ? or #"), (4, " ", "--build says"),
                             (6, "three", "no target three")):
        with mock.patch.dict(os.environ, b.env), contextlib.redirect_stderr(io.StringIO()) as err:
            got = replay.main([*plain[:at], instead, *plain[at + 1:]])
        check(got == 2 and why in err.getvalue() and "pw" not in err.getvalue(), f"refused: {err.getvalue().strip()[-90:]}")
    file.write_text(file.read_text().replace('id = "pay"\n', ""))
    b.replay(file, b.old, "--prove")
    check("it needs an id" in b.err, b.err.strip())
    file.write_text(b.write("pay", "sound").read_text().replace('id = "sound"', 'id = "pay"') + '[replay]\nready = ""\nchecks = { loud = 1 }\n')
    b.replay(file, b.old, "--prove")
    check(all(w in b.err for w in ("two findings have the id pay", "ready is words", "checks: loud is nothing known")), f"and all of it at once {b.err}")


def all_proven(b):
    """Every sample, proven on the faulty shop."""
    file, began = b.write(*SAMPLES, name="all"), time.monotonic()
    got = b.replay(file, b.old, "--prove")
    b.said_old, tries = b.said, b.tries(file)
    check(got == 0 and f"{len(SAMPLES)} of {len(SAMPLES)} proven" in b.said and [t[:2] for t in tries] == [(n, WRONG) for n in SAMPLES for _ in range(3)],
          f"each sample's steps find its fault, 3 times {got} {b.said} {b.err}")
    print(f"      {len(tries)} tries took {time.monotonic() - began:.0f} s")
    return file


def proves(b):
    file = all_proven(b)
    tries = b.tries(file)
    lines = b.said_old.splitlines()
    check("lost it" in lines[4] and "moved" in lines[3] and all(", build old: the fault showed in 3 of 3" in line for line in lines[:-1]), f"with the fault that was found, and the build {lines}")
    check(all(bool(p) == (n % 3 == 0) for n, (_, _, _, p) in enumerate(tries)), "a picture is kept of the first")
    with contextlib.closing(sqlite3.connect(file.with_suffix(".replay.db"))) as db:
        check(all(png.startswith(b"\x89PNG\r") for png, in db.execute("SELECT png FROM picture")), "and it's a picture")
    file = b.write(*SAMPLES, name="mended")
    with mock.patch.object(replay, "MOST", replay.SHOWN):
        got = b.replay(file, b.new, "--prove")
    check(got == 1 and f"0 of {len(SAMPLES)} proven" in b.said and [t[:3] for t in b.tries(file)] == [(n, RIGHT, 0) for n in SAMPLES], f"on the mended shop each is right {got} {b.said} {b.err}")
    check("one that is always" not in b.said, "what the console said before the last step isn't of it")
    check(ended((b.tmp / "pid").read_text()), "the lease is given back")
    buy, last = SAMPLES["moved"]["step"], {"name": "Key", "press": "Enter", **QUICK}
    for name, sample, saw, early, why in (
            ("pay", {"right": {"see": "Your basket"}}, BOTH, 1, "both the fault"),
            ("moved", {"right": {"see": "Never"}, "wrong": {"see": "Bought"}, "step": [*buy, last]}, BROKE, 0, 'step 2, "Buy": '),
            ("pay", {"wrong": {"see": {"css": "p["}}}, BROKE, 0, "before the first step: p[ isn't a CSS selector")):
        file = b.write(name, name="odd", **{name: {**SAMPLES[name], **sample}})
        got = b.replay(file, b.old, "--prove")
        check(got == 2 and [t[1:3] for t in b.tries(file)] == [(saw, early)] and why in b.said, f"{name}: {saw}, early {early}: {got} {b.said}")


def said_of(b):
    return [line.partition(",")[0] for line in b.said.splitlines()[:-1]]


def fixed_is_fixed(b):
    """Or all that follows could pass by never saying so."""
    file, began = all_proven(b), time.monotonic()
    got = b.replay(file, b.new, build="new")
    check(got == 0 and said_of(b) == [f"fixed: {n}" for n in SAMPLES] and "6 findings: 6 fixed" in b.said, f"on the mended shop each is fixed {got} {b.said}{b.err}")
    print(f"      {3 * len(SAMPLES)} tries took {time.monotonic() - began:.0f} s")
    had = len(b.tries(file))
    got = b.replay(file, b.old, build="other")
    check(got == 1 and said_of(b) == [f"still there: {n}" for n in SAMPLES] and len(b.tries(file)) == had + len(SAMPLES),
          f"on another that has them, each is still there, at the first try {got} {b.said}")
    for build in ("other", "old"):
        got = b.replay(file, b.new, "--only", "sound", build=build)
        check(got == 2 and "seen on this very build before" in b.said and "fixed" not in b.said, f"no build it was seen on, or proven on, can show it fixed: {build} {got} {b.said}")
    path = file.with_suffix(".replay.db")
    path.unlink()
    got = b.replay(file, b.new, build="new")
    check(got == 2 and "nothing has been proven yet" in b.err and not b.said and not path.exists(), f"with no proofs there are no answers {got} {b.err}")


def words(b):
    """What counts as on the page."""
    page = "<title>x</title><style>body.away { display: none }</style><body%s><p>12 charges, 3.5 kg</p><p style='display:none'>Hidden</p><script>const x = 'In a script'</script>"
    for body, there in (("", ["12 charges", "charges", "3.5 kg", "arge", "12"]), (" class=away", []), (" style='display:contents'", ["12 charges", "charges", "3.5 kg", "arge", "12"])):
        with lent(b) as got, walk.guarded({}) as guard:
            browser = walk.Leased(got, guard)
            try:
                browser.go("data:text/html," + urllib.parse.quote(page % body), 5)
                found = [w for w in ("12 charges", "charges", "3.5 kg", "arge", "2 charges", "5 kg", "3", "12", "Hidden", "In a script") if walk.is_there(browser, w)]
            finally:
                browser.quit()
        check(found == [w for w in ("12 charges", "charges", "3.5 kg", "arge", "12") if w in there], f"<body{body}> shows {found}")


def nothing_broken_is_fixed(b, name, n):
    file = b.write(name, name="broken")
    leased = contextlib.nullcontext() if name == "door" else mock.patch.object(replay, "leased", functools.partial(lent, b))
    with leased:
        check(b.replay(file, b.old, "--prove") == 0, f"{name} is proven {b.said}")
        proof = file.with_suffix(".replay.db").read_bytes()

        def never(name, what, why=""):
            file.with_suffix(".replay.db").write_bytes(proof)
            with mock.patch.object(replay, "ALIKE", 1):
                got = b.replay(file, b.new, build="new")
            say = b.said.splitlines()[0]
            check(got in (1, 2) and not say.startswith("fixed") and "fixed" not in b.said.splitlines()[-1] and why in say
                  and any(w in b.said + b.err for w in (": step ", "after the last step: ", "neither", "both", "before the last step", "stopped", "showed in the only try")), f"{name}, {what}: {got} {say}")
        break_it(b, name, n, never)
        for sample, what, why, others in (
                ("sound", "right before the last step", "there before the last step", {"/sound": SOUND.replace("Sound on</p>", "Sound on, Sound off</p>").replace("KEY", "Sound off")}),
                ("pay", "both", "both the fault", {"/basket": BASKET.replace("CHARGES", "1 charge, 2 charges")}),
                ("pay", "neither", "neither the fault", {"/basket": BASKET.replace("CHARGES", "thanks")}),
                ("pay", "right, and then wrong", "the fault showed", {"/basket": BASKET.replace("Paid,", "1 charge").replace(" : 'Who are you?'", " : ''; setTimeout(() => { out.textContent = '2 charges' }, 500)")})):
            if (sample, len(SAMPLES[sample]["step"])) == (name, n):
                with mock.patch.object(Shop, "spoil", staticmethod(lambda path, page, others=others: (200, others.get(path, page)))):
                    never(name, what, why)
        file.with_suffix(".replay.db").write_bytes(proof)
        check(b.replay(file, b.new, build="new") == 0, f"with nothing broken it's fixed all the same {b.said}")


def how_many(b):
    """Which tries are made, and what's said of them, whatever they saw."""
    file, a, z = b.write("sound"), Try(BROKE, why="a"), Try(NEITHER, why="z")
    r, w, early = Try(RIGHT), Try(WRONG), Try(RIGHT, True)
    three, six, most = [w] * 3, [w, r, r, r, w, w], [w, w, *[r] * 9, w]

    with mock.patch.object(replay, "leased", lambda *_: contextlib.nullcontext({})):
        for proof, saw, says, made in (
                (three, [r] * 3, "fixed", 3), (six, [r] * 9, "fixed", 9), (most, [r] * 19, "fixed", 19),
                (three, [w], "still there", 1), (three, [a, w], "still there", 2), (three, [r, r, w], "still there", 3), (most, [a, a, z, z, early, w], "still there", 6),
                (three, [a, r, r], "couldn't tell", 3), (three, [r, r, early], "couldn't tell", 3), (six, [a, z] * 4 + [a], "couldn't tell", 9),
                (most, [a] * 3, "couldn't tell", 3), (most, [r, z, a, a, a], "couldn't tell", 5), (most, [early] * 3, "couldn't tell", 3)):
            file.with_suffix(".replay.db").unlink(missing_ok=True)
            for *args, tries in ((b.old, "--prove", proof), (b.new, saw)):
                left = iter(tries)
                with mock.patch.object(replay, "take", lambda *_, left=left: (next(left), None)):
                    b.replay(file, *args, build="new" if tries is saw else "old")
            word = "".join(t.saw[0] + "e" * t.early for t in saw)
            check(b.said.startswith(says + ": ") and len(b.tries(file)) == len(proof) + made and not [*left], f"after 3 of {len(proof)}, {word}: {b.said.splitlines()[:1]} {b.err}")
    # What a try is told with has the try's own word in it.
    file.with_suffix(".replay.db").unlink()
    with mock.patch.object(replay, "leased", functools.partial(lent, b)):
        left = iter(most)
        with mock.patch.object(replay, "take", lambda *_: (next(left), None)):
            b.replay(file, b.old, "--prove")
        with mock.patch.object(replay, "steps_of", lambda *args: Try(BROKE, why=f'"basket {args[-1]}" isn\'t on the page')):
            b.replay(file, b.new, build="new")
    check(len(b.tries(file)) == 15 and '"basket {run}" isn\'t on the page, in 3 of 3 tries' in b.said, f"the same reason is known in each try {b.said}")


def made_of(b):
    """All that a try is made of is in its fingerprint, and nothing else."""
    file = b.write("pay", "sound", "ask", ask={"look": "Is it nice?", "step": SAMPLES["loud"]["step"]})
    config, helper, outside = b.tmp / "shotbox/targets.toml", b.tmp / "ok.sh", b.tmp / "outside"
    outside.mkdir()
    (outside / "far.sh").write_text("true\n")
    (b.tmp / "far.sh").symlink_to(outside / "far.sh")
    file.write_text(file.read_text().replace('"after"]', '"after", "far.sh"]') + '[replay]\nready = "1"\nchecks = { console = ["x"] }\n')

    def prints():
        with mock.patch.dict(os.environ, b.env):
            return {(case.id, on): replay.fingerprint(case, on) for case in replay.cases(file, [])[1] for on in ("one", "two")}
    first = prints()
    check(first["pay", "one"] != first["sound", "one"], "each finding has its own")
    pay, sound, ask = ({(name, on) for on in ("one", "two")} for name in ("pay", "sound", "ask"))
    one = {of for of in first if of[1] == "one"}
    for what, at, old, new, whose in (
            ("a step", file, '"Radio"', '"The radio"', sound), ("right", file, "Silence", "Quiet", sound), ("wrong", file, "2 charges", "3 charges", pay),
            ("a look", file, "nice?", "good?", ask),
            ("ready", file, 'ready = "1"', 'ready = "2"', {*first}), ("a check", file, '["x"]', '["y"]', {*first}), ("within", file, "within = 1", "within = 2", {*first}),
            ("a command's file", helper, "test", "test ", pay), ("one that a link leads to", outside / "far.sh", "true", "false", pay),
            ("the target", config, "900,700", "390,700", one), ("the title", file, "About pay", "Of pay", set()), ("another file", b.tmp / "pid", "", "9", set())):
        text = at.read_text() if at.exists() else ""
        at.write_text(text.replace(old, new, 1 if at == config else -1) if old else new)
        now = prints()
        at.write_text(text)
        check({k for k in first if now[k] != first[k]} == whose, f"{what} changed: new for {sorted({k for k in first if now[k] != first[k]})}")
    check(prints() == first, "and with all of it put back they're the same")


def orders(b):
    """Commands in any order, with edits and stops between and amid the tries, against the rule written a second
    time: a proof is made of one sitting's tries, on this build, of what is on the disk now; and so is an answer,
    which has the last proof of the same to go by."""
    rng = random.Random(7)
    file, config, helper = b.write("pay", "sound", pay={**SAMPLES["pay"], "on": ["one", "two"]}, sound={**SAMPLES["sound"], "on": ["one", "two"]}), b.tmp / "shotbox/targets.toml", b.tmp / "ok.sh"
    texts = {at: at.read_text() for at in (file, config, helper)}
    edits = {"look": (file, "Silence", "Quiet"), "helper": (helper, "test", "test "), "target": (config, "900,700", "390,700")}
    state = dict.fromkeys(edits, 0)

    def edit(what):
        state[what] ^= 1
        for at, text in texts.items():
            for name, (where, old, new) in edits.items():
                text = text.replace(old, new, 1) if where == at and state[name] else text
            at.write_text(text)

    def of(finding, target):
        return state["look"] if finding == "sound" else state["helper"], target == "one" and state["target"]
    shown = {"old": [WRONG], "good": [RIGHT], "now and then": [WRONG, RIGHT], "broken": [WRONG, BROKE], "gone": [BROKE], "shaky": [BROKE, RIGHT], "other": [RIGHT]}
    did, seen, run, was, all_ = [], collections.Counter(), 0, None, [(f, t) for f in ("pay", "sound") for t in ("one", "two")]

    def right_or_wrong(s):
        return not {*s["saws"]} - {RIGHT, WRONG}

    def whole(s):
        if replay.CHANGED in s["saws"]:
            return True
        if s["kind"] == "prove":
            return not right_or_wrong(s) or s["saws"].count(WRONG) >= 3 or s["saws"].count(RIGHT) > 9
        return WRONG in s["saws"] or len(s["saws"]) >= s["needs"] or s["saws"][-3:] == [BROKE] * 3

    def good(s):
        return s["saws"].count(WRONG) >= 3 and right_or_wrong(s)

    def needs(proof):
        return {3: 3, 5: 7}[len(proof["saws"])]

    def proven_by(one, version):
        last = [s for s in did if (s["kind"], s["of"], s["version"]) == ("prove", one, version) and whole(s)][-1:]
        return last and good(last[0]) and last[0]
    wrong = []
    for n in range(220):
        build, on = rng.choice([*shown, "old", "old"]), rng.choice([["one"], ["two"], ["one", "two"], ["two", "one"]])
        kind = rng.choice(["prove", "replay"]) if n else "prove"
        if was and rng.random() < 0.8:
            kind, build = rng.choice([was[0], was[0], kind]), was[1]
        if rng.random() < 0.2:
            edit(rng.choice([*edits]))
        event, at, count, now = rng.choice([None, None, "stop", "no browser", *edits]), rng.randrange(1, 14), 0, {}
        run += was != (kind, build)     # one that was cut short is gone on with, if it's the last
        was, begun, first = None, dict(state), len(did)

        @contextlib.contextmanager
        def leased(target, *_, now=now):
            now["target"], now["one's"] = target, state["target"]
            now["new"] = True
            yield {}

        def take(got, case, *_, kind=kind, build=build, event=event, at=at, now=now, run=run, begun=begun):
            nonlocal count, was
            count += 1
            if now.pop("new", False):
                version = begun["look"] if case.id == "sound" else begun["helper"], now["target"] == "one" and now["one's"]
                by = proven_by((case.id, now["target"]), version)
                did.append({"kind": kind, "of": (case.id, now["target"]), "build": build, "run": run, "version": version, "saws": [],
                            "needs": needs(by) if by and kind == "replay" else 0})
            if event in ("stop", "no browser") and count >= at:
                was = kind, build
                raise KeyboardInterrupt if event == "stop" else replay.NoStart("none")
            if count == at and event:
                edit(event)
            saws, saw = did[-1]["saws"], shown[build][len(did[-1]["saws"]) % len(shown[build])]
            saws.append(saw if of(*did[-1]["of"]) == did[-1]["version"] else replay.CHANGED)
            return Try(saw, why="x"), None
        with mock.patch.object(replay, "leased", leased), mock.patch.object(replay, "take", take):
            got = b.replay(file, 1, *["--prove"] * (kind == "prove"), on=on, build=build)

        order = [(f, t) for t in on for f in ("pay", "sound")]
        reached = order[:order.index(did[-1]["of"])] if was else order
        good_ones, faults = set(), set()
        for one in all_:
            last = [s for s in did if (s["kind"], s["of"], s["build"]) == (kind, one, build) and whole(s) and (s["run"] == run or one[1] not in on)
                    and (s["version"] == of(*one) or s in did[first:])][-1:]
            if not last or last[0]["version"] != of(*one) or replay.CHANGED in last[0]["saws"] or one[1] in on and one not in reached:
                continue
            if kind == "prove" and good(last[0]):
                good_ones.add(one)
            elif kind == "replay" and (by := proven_by(one, of(*one))):
                if WRONG in last[0]["saws"]:
                    faults.add(one)
                elif {*last[0]["saws"]} == {RIGHT} and len(last[0]["saws"]) >= needs(by) and not any(s["of"] == one and s["build"] == build and WRONG in s["saws"] for s in did):
                    good_ones.add(one)

        def said(what, build=build):
            return {one for one in all_ if any(line.startswith(f"{what}: {one[0]}, on {one[1]}, build {build}: ") for line in b.said.splitlines())}
        right = (said("proven") | said("fixed"), said("still there")) == (good_ones, faults) and not said("fixed" if kind == "prove" else "proven")
        twice = [s["of"] for s in did[first:] for o in did[:first] if (o["of"], o["run"], o["version"]) == (s["of"], run, s["version"]) and whole(o)]
        status = (len(good_ones) == 4 and not was, bool(faults)) == (got == 0, got == 1) or kind == "prove" and got == 1 and len(good_ones) < 4
        if not right or twice or not status:
            wrong.append((n, kind, build, on, event, at, sorted(good_ones), sorted(faults), twice, got, b.said, b.err))
        seen.update({"proven" if kind == "prove" else "fixed": len(good_ones), "still there": len(faults), "gone on with": first and did[first - 1]["run"] == run, "cut short": bool(was),
                     "changed": any(replay.CHANGED in s["saws"] for s in did[first:]), "not given": any(t not in on for _, t in good_ones)})
    check(not wrong, f"in {n + 1} commands only what one sitting shows is proven, or fixed {dict(seen)} {wrong[:2]}")
    check(all(seen[what] > 9 for what in ("proven", "fixed", "still there", "gone on with", "cut short", "changed", "not given")), f"with enough of each {dict(seen)}")
    for at, text in texts.items():
        at.write_text(text)


def kept(b):
    file = b.write("sound", "loud")
    done, count = replay.take, itertools.count(1)

    def stopped(*args):
        if next(count) == 5:
            raise KeyboardInterrupt
        return done(*args)
    with mock.patch.object(replay, "take", stopped):
        got = b.replay(file, b.old, "--prove")
    check(got == 2 and "stopped" in b.err and "\nnot proven: loud, on one, build old: not tried there, or not to the end" in b.said and len(b.tries(file)) == 4, f"stopped, and that's said {got} {b.said}")
    got = b.replay(file, b.old, "--prove")
    check(got == 0 and [t[0] for t in b.tries(file)] == ["sound"] * 3 + ["loud"] * 4, f"what was whole is kept, and the one cut short begun again {got}")
    got = b.replay(file, b.old, "--prove")
    check(got == 0 and len(b.tries(file)) == 13, "a run that ended isn't gone on with")

    path = file.with_suffix(".replay.db")
    check(path.stat().st_mode & 0o777 == 0o600 and not [*b.tmp.glob(".*.db.*")], "it's its owner's alone, and nothing is left of making it")
    pages = path.read_bytes()

    def refused(what, data, why):
        path.write_bytes(data)
        got = b.replay(file, b.old, "--prove")
        check(got == 2 and why in b.err and path.read_bytes() == data, f"{what}: refused, and left as it is {got} {b.err}")
    refused("cut off", pages[:len(pages) // 2], "malformed")
    refused("something else", b"not a database" * 99, "not a database")
    refused("empty", b"", "it's empty, or something else made it")
    refused("of another version", pages[:60] + (9).to_bytes(4, "big") + pages[64:], "it's of version 9, not 1")
    size, passed = int.from_bytes(pages[16:18], "big"), []
    for n in range(len(pages) // size):
        path.write_bytes(pages[:n * size] + bytes(size) + pages[(n + 1) * size:])
        with contextlib.suppress(replay.SessionError):
            replay.Kept(path, False)
            passed.append(n + 1)
    check(not passed and n > 5, f"whichever of its {n + 1} pages is lost, it's refused {passed}")
    path.write_bytes(pages)
    before = b.tries(file)
    with contextlib.closing(sqlite3.connect(path, isolation_level=None)) as db, mock.patch.object(replay, "WAIT_S", 0.2):
        db.execute("BEGIN IMMEDIATE")
        got = b.replay(file, b.old, "--prove")
        check(got == 2 and "locked" in b.err, f"one that's locked is waited for, and then that's said {got} {b.err}")
    check(b.tries(file) == before, "with nothing written")

    # Whichever write fails, nothing is proven by it, and the next command does it all.
    file, png = b.write("sound"), b"\x89PNG\r"
    with mock.patch.object(replay, "leased", lambda *_: contextlib.nullcontext({})), mock.patch.object(replay, "take", lambda *_: (Try(WRONG), png)):
        for n in range(1, 99):
            writes = itertools.count(1)

            def ask(self, sql, *args, writes=writes, n=n, real=replay.Kept.ask):
                if not sql.startswith(("SELECT", "PRAGMA")) and next(writes) == n:
                    raise replay.SessionError("made up")
                return real(self, sql, *args)
            file.with_suffix(".replay.db").unlink(missing_ok=True)
            with mock.patch.object(replay.Kept, "ask", ask):
                got = b.replay(file, b.old, "--prove")
            if next(writes) <= n:
                break
            failed, had = b.err, b.tries(file)
            pictured = all(t[3] for t in had[:1])
            again = b.replay(file, b.old, "--prove")
            check(got == 2 and "made up" in failed and pictured and again == 0 and "1 of 1 proven" in b.said, f"write {n} fails: {got} {failed.strip()} with {len(had)} tries, and then {again}")
    check(n > 6, f"{n - 1} writes were made to fail")


def killed(b):
    file = b.write("sound")
    proc = subprocess.Popen([SB, "replay", *b.args(file, b.old, "--prove")], env=b.env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(300):
        with contextlib.suppress(sqlite3.Error):
            if b.tries(file):
                break
        time.sleep(0.1)
    proc.send_signal(signal.SIGKILL)
    proc.wait()
    had = len(b.tries(file))
    check(0 < had < 3, f"killed after a try {had}")
    check(ended((b.tmp / "pid").read_text()), "its lease ends with it")
    got = subprocess.run([SB, "replay", *b.args(file, b.old, "--prove")], env=b.env, capture_output=True, text=True)
    check(got.returncode == 0 and len(b.tries(file)) == had + 3 and "3 of 3 tries" in got.stdout, f"and the next begins it again {got.stdout}{got.stderr}")


def told(b):
    secret = {"right": {"see": "Never"}, "wrong": {"see": "Your basket"}, "step": [
        {"name": "Name", "go": "/basket", "type": {"secret": "PW"}, "into": "Name", **QUICK}]}
    file = b.write("pay", pay=secret)
    with mock.patch.dict(os.environ, {}):
        got = b.replay(file, b.old, "--prove")
    check(got == 2 and "password field" in b.said and "hunter2" not in b.said + b.err and b"hunter2" not in file.with_suffix(".replay.db").read_bytes(),
          f"a secret goes into a password's field alone, and isn't told {got} {b.said}")
    file = b.write("pay", "sound")
    file.write_text(re.sub(r"\[finding.replay\](?!.*\[finding.replay\]).*", "", file.read_text(), flags=re.S))
    got = b.replay(file, b.old, "--prove")
    check(got == 2 and "About sound: it has no steps" in b.said and "1 of 2 proven" in b.said, f"a finding without steps isn't passed over {got} {b.said}")
    file = b.write("sound")
    with mock.patch.object(walk.Leased, "__init__", side_effect=replay.Silent("no browser today")) as begun:
        got = b.replay(file, b.old, "--prove")
    check(got == 2 and begun.call_count == 3 and "didn't start, 3 times over: no browser today" in b.err and "not tried there" in b.said and not b.tries(file),
          f"a browser that won't start is no try {got} {b.said}{b.err}")
    with mock.patch.object(replay, "take", side_effect=ValueError("odd")):
        got = b.replay(file, b.old, "--prove")
    check(got == 2 and "odd" in b.err and not b.said, f"whatever else goes wrong says nothing of the findings {got} {b.said}{b.err}")


GROUPS = {f.__name__: f for f in (looks_and_proof, rule, refused, made_of, orders, how_many, words, proves, fixed_is_fixed, page, kept, killed, told)} | {
    f"broken_{name}_{n}": functools.partial(nothing_broken_is_fixed, name=name, n=n) for name, s in SAMPLES.items() for n, _ in enumerate(s["step"], 1)}
SIDE_BY_SIDE = 6


def main():
    if subprocess.run(["systemctl", "--user", "show-environment"], capture_output=True).returncode:
        return "all of it: no systemd of the user's"
    if sys.version_info < (3, 11):
        return "all of it: Python 3.11 reads its files"
    program = os.environ.get("SHOTBOX_CHROMEDRIVER") or shutil.which("chromedriver")
    chrome = os.environ.get("SHOTBOX_CHROME") or shutil.which("google-chrome")
    if not (program and chrome):
        return "all of it: no chromedriver and Chrome"
    asked = [name for name in GROUPS if all(w in name for w in sys.argv[1:])]
    if driver := os.environ.get("REPLAY_TEST_DRIVER"):
        for name in asked:
            began = time.monotonic()
            with tempfile.TemporaryDirectory() as tmp:
                GROUPS[name](Bench(Path(tmp), {"url": driver, "capabilities": {
                    "goog:loggingPrefs": {"browser": "ALL"}, "goog:chromeOptions": {"binary": chrome, "args": ["--headless=new", "--window-size=900,700"]}}}))
            print(f"      {name}: {time.monotonic() - began:.0f} s")
        return None

    # Each group in a process of its own, as they put their own in place of the program's.
    with tempfile.TemporaryDirectory() as tmp, started(program, Path(tmp), "--disable-build-check", unasked=True) as (_, url), futures.ThreadPoolExecutor(SIDE_BY_SIDE) as pool:
        def group(name):
            return name, subprocess.run([sys.executable, __file__, name], env={**os.environ, "REPLAY_TEST_DRIVER": url}, capture_output=True, text=True)
        for done in futures.as_completed([pool.submit(group, name) for name in asked]):
            name, r = done.result()
            print(r.stdout + r.stderr, end="", flush=True)
            tally = re.search(r"replay: (\d+) checks, (\d+) failed", r.stdout)
            walk_test.checks += int(tally[1]) if tally else 0
            walk_test.fails += int(tally[2]) if tally else 0
            if not tally or r.returncode and not int(tally[2]):
                check(False, f"{name} ended with {r.returncode}")
    return None


if __name__ == "__main__":
    not_run = main()
    print(f"{'skip' if not_run else '    '}  replay: {walk_test.checks} checks, {walk_test.fails} failed" + (f"; NOT RUN: {not_run}" if not_run else ""))
    sys.exit(bool(walk_test.fails))
