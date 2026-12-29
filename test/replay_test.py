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
from shotbox.replay import BOTH, BROKE, NEITHER, RIGHT, WAVERED, WRONG, Try  # noqa: E402
from walk_test import check, ended, serve, started, toml  # noqa: E402

SB = str(HERE.parent.parent / "bin/shotbox")
# What a try can come to.
R, W, EARLY, NO, AWAY = Try([[0, True, False]]), Try([[0, False, True]]), Try([[-9, True, False], [0, True, False]]), Try([[0, False, False]]), Try([], broke="a")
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
        (tmp / "ok.sh").write_text('test ! -e "broken-$1" && test "${SHOTBOX_SITE%:*}" = http://localhost\n')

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
            return [(finding, Try(json.loads(sights), broke=broke).saw(), Try(json.loads(sights)).early(RIGHT), picture) for finding, sights, broke, picture in
                    db.execute("SELECT finding, sights, broke, picture FROM try JOIN sitting ON sitting.id = sitting ORDER BY try.id")]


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

    for tries, good in (([], None), ([W] * 2, None), ([W] * 3, True), ([W, R, W, R, R, W], True), ([R] * 9 + [W] * 3, True), ([R] * 9, None), ([R] * 10, False), ([R] * 9 + [W, R], False),
                        *(([W, W, bad], False) for bad in (NO, AWAY, Try([[0, True, True]]), Try([[0, False, True], [9, True, False]]), W._replace(changed=True), W._replace(broke="x")))):
        got = replay.proof(tries)
        check((got and got[0]) == good, f"a proof of {''.join(t.saw()[0] for t in tries) or 'nothing'}: {got}")
    for sights, broke, comes in (
            ([[0, 0, 0], [5, 0, 1], [9, 0, 0]], "", WRONG), ([[0, 0, 0], [5, 0, 1]], "x", WRONG), ([[0, 1, 0], [5, 0, 1]], "", WRONG), ([[0, 0, 1], [5, 1, 0]], "", WAVERED), ([[0, 1, 1], [5, 1, 0]], "", WAVERED),
            ([[0, 0, 1], [5, 1, 0]], "x", BROKE), ([[0, 1, 0]], "x", BROKE), ([[0, 1, 0], [5, 0, 0]], "", NEITHER), ([[0, 1, 0], [5, 1, 1]], "", BOTH), ([[-5, 0, 1]], "", NEITHER),
            ([[-5, 0, 1], [0, 0, 1], [5, 0, 0]], "", NEITHER), ([[-5, 0, 1], [0, 0, 1]], "x", BROKE), ([[-5, 0, 1], [0, 0, 1]], "", WRONG),
            # What was there right before the step, and goes, is the old page's.
            ([[-5, 0, 1], [0, 0, 1], [5, 1, 0]], "", RIGHT), ([[-5, 0, 1], [0, 0, 1], [5, 1, 1], [9, 1, 0]], "", RIGHT), ([[-5, 0, 1], [0, 0, 1], [5, 0, 0], [9, 1, 0]], "", RIGHT),
            ([[-5, 0, 1], [0, 0, 1], [5, 0, 0], [7, 0, 1], [9, 1, 0]], "", WAVERED), ([[-5, 0, 1], [0, 0, 1], [5, 1, 0], [9, 0, 1]], "", WRONG), ([[-9, 0, 1], [-5, 0, 0], [0, 0, 1], [5, 1, 0]], "", WAVERED)):
        got = Try([[ms, bool(right), bool(wrong)] for ms, right, wrong in sights], broke=broke).saw()
        check(got == comes, f"{sights}{' and then it broke' * bool(broke)} is {comes}: {got}")

    told = Try([[0, False, False], [300, True, False], [2800, False, False]]).why()
    check(told == "what was expected went away after 2.5 s: look for something that stays", told)
    stays, old = W._replace(sights=[[-9, True, False], *W.sights]), W._replace(sights=[[-9, False, True], *W.sights])
    for tries, says in (([W, R, W, W], ""), ([W, stays, W], "nothing shows that the step did anything"), ([stays._replace(acted=True)] * 3, ""), ([old] * 3, "leave the step out"), ([EARLY, W, W, W], "")):
        got = replay.remark(tries)
        check(says in got and bool(says) == bool(got), f"what's said of a proof whose last step may have done nothing: {got!r}")

    secret = walk.Secrets(PW="hunter2")
    said = walk.brief("a \x1b]0;b\x07 \u202ec hun\u200eter\x1b2 \x01d\x02\nmore", secret)
    check(said == "a ]0;b c [PW] d", f"nothing that a terminal acts on is told, nor a secret that it was in {said!r}")
    said = walk.brief("it says al\u200epha", walk.Secrets(PW="al\u200epha"))
    check(said == "it says [PW]", f"nor one that has such a character itself {said!r}")
    lines = [replay.flat(line) for line in ("Unsaved changes. Try again.", "12 charges, 3.5 kg", "Step 1", "Charge your card", "Not paid", "Re-opened, -1 item", "Un\u00adsent", "Cafe\u0301", "\u4fdd\u5b58\u3057\u307e\u3057\u305f",
                                             "At 12:05, 1 234 seats, -$7 of .8, 6-9", "Room 42.")]
    for words, loose, whole in (("saved", 1, 0), ("unsaved changes", 1, 1), ("Try  AGAIN", 1, 1), ("2 charges", 1, 0), ("12 charges", 1, 1), ("5 kg", 1, 0), ("3.5 kg", 1, 1), ("1 charge", 0, 0), ("paid", 1, 1),
                                ("opened", 1, 0), ("1 item", 1, 0), ("-1 item", 1, 1), ("sent", 1, 0), ("caf", 1, 0), ("cafe", 0, 0), ("caf\u00e9", 1, 1), ("\u4fdd\u5b58", 1, 1), ("nowhere", 0, 0),
                                ("05", 1, 0), ("234 seats", 1, 0), ("1 234 seats", 1, 1), ("at 12", 1, 0), ("$7", 1, 0), ("8", 1, 0), ("6", 1, 0), ("9", 1, 0), ("room 42", 1, 1), ("4", 1, 0)):
        got = [replay.says(lines, words, how) for how in (False, True)]
        check(got == [loose, whole], f"{ascii(words)} is there {loose}, whole {whole}: {got}")

    for look, fault, right, there in (
            ({"see": "a"}, None, True, True), ({"see": ["a", "c"]}, None, True, False), ({"see": "a", "gone": "c"}, None, True, True), ({"see": "a", "gone": "a"}, None, True, False),
            ({"see": "part"}, None, True, False), ({"see": "part"}, None, False, True), ({"see": "a", "gone": "part"}, None, True, False), ({"see": "a", "gone": "part"}, None, False, True),
            ({"see": "drawn"}, None, False, False), ({"see": "a", "gone": "drawn"}, None, True, False), ({"see": "a", "gone": "drawn"}, None, False, True),
            *(({"see": "a", key: "cut"}, fault, True, fault is want) for key, want in (("has", True), ("no", False)) for fault in (True, False, None))):
        got = replay.shows(lambda at, whole, drawn=False: at == "a" or at == "part" and not whole or at == "drawn" and drawn, look, lambda _, fault=fault: fault, right)
        check(got == there, f"{'right' if right else 'wrong'} is {look} on a page with a, and with part inside a word, its fault {fault}: {there}")
    for found, why, is_ in ((["x"], "", True), (["x"], "y", True), ([], "", False), ([], "y", None)):
        with mock.patch.dict(replay.LOOKS, {"words cut off": lambda *_, found=found, why=why: (found, why)}):
            fault, unsure, seen = replay.faults(None, {}, [])
            check(fault("cut") is is_ and bool(unsure) == (is_ is None) and seen.get("cut", []) == found, f"a check that found {found} and couldn't tell {why!r}: {is_}")


def timelines(b):
    """On pages that change by themselves at random, before the last step and after it: never fixed if the fault was once
    there after it, but as the old page that goes, or what's expected before it; and fixed if neither was, and what's
    expected stays."""
    rng, came, wrong = random.Random(5), collections.Counter(), []
    for _ in range(3000):
        clock, turns = [0.0], []
        sides = [[(rng.choice(["Saved", "Failed", "Unsaved", "", "Saved Failed"]), rng.uniform(0.25, 3)) for _ in range(rng.randrange(1, most))] for most in (3, 4)]
        if (kind := rng.random()) < 0.5:       # a while passes before it answers, or it never does
            sides[1].insert(0, (sides[0][-1][0], rng.uniform(0, 0.5) if kind < 0.4 else 99))

        def shown(since, until, sides=sides, turns=turns):
            """What the page said in this time."""
            said = []
            for n, turn in enumerate(turns):
                ends = turns[n + 1] if n + 1 < len(turns) else 1e9
                for k, (text, lasts) in enumerate(sides[n]):
                    if turn < until and (after := min(ends, turn + lasts if k + 1 < len(sides[n]) else ends)) > since:
                        said.append(text)
                        turn = after
                    elif turn < until:
                        turn += lasts
            return said
        page = mock.Mock(run=lambda script, *_, clock=clock, shown=shown: script != replay.NO_CSS and shown(clock[0], clock[0] + 1e-9)[0])
        case = mock.Mock(look=None, steps=[{"name": "a", "go": "/"}, {"name": "b", "tap": "x", "within": rng.choice([1, 4])}], right=[{"see": "Saved"}], wrong=[{"see": "Failed"}], checks={})
        with (mock.patch.object(replay.time, "monotonic", lambda clock=clock: clock[0]), mock.patch.object(replay.time, "sleep", lambda s, clock=clock: clock.__setitem__(0, clock[0] + s)),
              mock.patch.object(replay, "do", lambda *_, clock=clock, turns=turns: turns.append(clock[0]) or [])):
            tried = replay.steps_of(page, case, "", {}, None, replay.HOLD_S, "")
        before, after = shown(0, turns[1]), shown(turns[1], clock[0])
        old = "Failed" in before[-1]
        anew = [said for n, said in enumerate(after) if not old or not all("Failed" in one for one in after[:n + 1])]
        spoiled = any("Failed" in said for said in anew) or old and not anew or any("Saved" in said for said in before)
        got = replay.answer([W] * 3, [tried] * 3, False)[0]
        came[got, spoiled] += 1
        if got == replay.FIXED and spoiled or got != replay.FIXED and not spoiled and sides[1][-1][0] == after[-1] == "Saved" and turns[1] + sum(s for _, s in sides[1][:-1]) < clock[0] - replay.HOLD_S:
            wrong.append((before, after, got))
    check(not wrong and came[replay.FIXED, False] > 99 and came[replay.STILL, True] > 99, f"{dict(came)} {wrong[:2]}")

def page(b):
    odd = "</style><script>alert(1)</script> & more"
    look = {"look": f"Is it nice? {odd}", "step": SAMPLES["pay"]["step"][:2]}
    file = b.write("pay", "sound", "moved", "looks", "bare", name="page", looks=look, bare=SAMPLES["wide"])
    file.write_text(re.sub(r"\[finding.replay\](?!.*\[finding.replay\]).*", "", file.read_text(), flags=re.S).replace("About sound", odd))
    got = b.replay(file, b.old, "--prove")
    check(got == 2 and "3 of 5 proven" in b.said and "not proven: looks, on one, build old: for a person to say" in b.said, f"what's for a person to say isn't proven {got} {b.said}{b.err}")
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
    first = {row[0]: row[1][:16] + ".png" for row in kept.ask("SELECT finding, picture FROM try JOIN sitting ON sitting.id = sitting JOIN run ON run.id = run WHERE kind = 'prove' AND picture IS NOT NULL")}
    check(first == {name: pictures[name][0] for name in ("pay", "sound", "moved", "looks")}, "before is the fault, as the proof saw it")
    check(kept.picture([R._replace(picture="x"), W._replace(picture=kept.ask("SELECT sha256 FROM picture")[0][0]), R._replace(picture="y")])[0].startswith(b"\x89PNG"), "also where the proof saw it only now and then")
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


def looks(b):
    """What a person is asked comes with a page that had its time, whatever else becomes of it."""
    question = "Is it <nice>?"
    file = b.write("late", late={"look": question, "step": [{"name": "Front", "before": [*OK, "before"], "go": "/", "within": 2}]})
    late = lambda path, page: (200, page + "<p id=late></p><script>setTimeout(() => late.textContent = 'All here', 1000)</script>")
    pictured, picture, sit = [], replay.picture, replay.sit

    def pictures(browser, *rest):
        pictured.append("All here" in browser.run("return document.body.innerText"))
        return picture(browser, *rest)

    def then_changed(*args):
        sat = sit(*args)
        file.write_text(file.read_text().replace("<nice>", "<good>"))
        return sat

    def now(name):
        got, out = b.replay(file, b.new, "--out", b.tmp / name, build="new"), b.tmp / name
        return got, json.loads((out / "results.json").read_text())["findings"][0]["on"][0], (out / "index.html").read_text()
    with mock.patch.object(Shop, "spoil", staticmethod(late)), mock.patch.object(replay, "picture", pictures):
        b.replay(file, b.old, "--prove")
        got, on, text = now("whole")
    check(got == 2 and pictured == [True, True] and question in on["why"], f"its picture is of the page after its last step's `within` {got} {pictured} {on}")
    with mock.patch.object(replay, "sit", then_changed):
        got, on, text = now("changed")
    check(got == 2 and on["why"].startswith(replay.MEANWHILE) and on["now"]["tries"] == 1 and on["now"]["browser"] and "picture" in on["now"], f"changed after its try, it says so, and the try is as it was {got} {on}")
    (b.tmp / "broken-before").touch()
    got, on, text = now("broken")
    (b.tmp / "broken-before").unlink()
    asked = walk_test.html.escape("Is it <good>?")
    check(got == 2 and "good" not in on["why"] and asked in text, f"the question is on the page though a step broke {got} {on}")


def rule(b):
    """Every short row of tries, against the rule written a second time; and by how much chance can fool it."""
    signed = EARLY._replace(acted=True)
    kinds = [R, W, EARLY, signed, NO, AWAY, R._replace(changed=True)]
    proofs = {"none": [], "cut": [W, W], "seldom": [R] * 10, "broke": [W, W, AWAY], "3 of 3": [W] * 3, "3 of 4": [W, R, W, W], "signed": [W._replace(acted=True)] * 3}
    differ, said, many = [], set(), {"3 of 3": 3, "signed": 3, "3 of 4": 5}
    for (name, by), n, seen in itertools.product(proofs.items(), range(6), (False, True)):
        for tries in itertools.product(kinds, repeat=n):
            got = replay.answer(by, [*tries], seen)
            doubts = [None if t is R or t is signed and name == "signed" else EARLY if t is signed else t for t in tries]
            alike = n > 2 and doubts[-1] and doubts[-1] is doubts[-2] is doubts[-3]
            if name not in many or any(t.changed for t in tries):
                want = replay.UNSURE
            elif W in tries:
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
    wrong("go leaves the site", step=[{**step, "go": "//localhost/"}])
    wrong("isn't set", step=[{**step, "type": {"secret": "UNSET_ONE"}, "into": "y"}])
    wrong("no finding has the id nope", args=("--only", "nope"))
    wrong("none of these findings is on one", on=["two"])
    file = b.write("pay", name="refused")
    plain = b.args(file, b.old, "--prove")
    for at, instead, why in ((2, "http://shop.example", "bought, sent or deleted each time"), (2, "http://me:pw@localhost/", "no user in it"), (2, "http://localhost/?key=pw", "nothing after the host"), (2, "http://localhost/shop", "nothing after the host"), (4, " ", "--build says"),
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
    check("lost it" in lines[4] and "moved" in lines[3] and all(", build old: the fault showed in 3 of 3" in line for line in lines[:-1]) and ["on the page before the last step" in line for line in lines[:-1]] == [n == "sound" for n in SAMPLES], f"with the fault that was found, and the build {lines}")
    check(all(bool(p) == (n % 3 == 0) for n, (_, _, _, p) in enumerate(tries)), "a picture is kept of the first")
    with contextlib.closing(sqlite3.connect(file.with_suffix(".replay.db"))) as db:
        check(all(png.startswith(b"\x89PNG\r") for png, in db.execute("SELECT png FROM picture")), "and it's a picture")
    file = b.write(*SAMPLES, name="mended")
    with mock.patch.object(replay, "MOST", replay.SHOWN):
        got = b.replay(file, b.new, "--prove")
    check(got == 1 and f"0 of {len(SAMPLES)} proven" in b.said and [t[:3] for t in b.tries(file)] == [(n, RIGHT, False) for n in SAMPLES], f"on the mended shop each is right {got} {b.said} {b.err}")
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
        check(got == 2 and "seen on this very build before" in b.said and "another --build" in b.said and "fixed" not in b.said, f"no build it was seen on, or proven on, can show it fixed: {build} {got} {b.said}")
    text, helper = file.read_text(), b.tmp / "ok.sh"
    file.write_text(text.replace("Silence", "Quiet"))
    helper.write_text(helper.read_text() + "true\n")
    got = b.replay(file, b.new, build="new")
    changed = [line.rpartition(" changed: ")[2] for line in b.said.splitlines()[:-1] if "aren't proven there. They were by build old" in line]
    check(got == 2 and changed == ["the file ok.sh", "`right`"], f"what isn't proven any more says what changed {got} {b.said}")
    file.write_text(text)
    path = file.with_suffix(".replay.db")
    path.unlink()
    got = b.replay(file, b.new, build="new")
    check(got == 2 and "nothing has been proven yet" in b.err and not b.said and not path.exists(), f"with no proofs there are no answers {got} {b.err}")


def glances(b):
    """What the page shows while a step still waits is seen too."""
    after = "<h1>Shop</h1><p id=out>Wait</p><script>const say = (words, ms) => setTimeout(() => { out.textContent = words; }, ms); %s</script>"
    button, tap = "<button onclick=\"%s\">Buy</button>", {"name": "Buy", "tap": "Buy", **OPEN}
    open_, press = {"name": "Shop", "go": "/rows", **OPEN}, {"name": "Buy", "tap": "Buy", "within": 2}
    noise, list_, order = "<script>console.error('at load')</script>", "<ul id=u><li>Pear</li></ul>", "<h1>Order</h1><p id=ok></p>" + button % "ok.textContent = 'Sent'; out.textContent = 'Declined'"
    declined = {"right": {"see": ["Order", "Sent"], "gone": "Declined"}, "wrong": {"see": "Declined"}}
    for what, page, steps, comes, *looks in (
            ("a button that does nothing, on a page with an error of its own", noise + button % "", [open_, press], (RIGHT, True), {"right": {"see": "Buy", "no": "console"}, "wrong": {"see": "Buy", "has": "console"}}),
            ("what moves a second after the step", list_ + button % "out.textContent = 'Bought'; setTimeout(() => u.style.marginTop = '60px', 1200)" + "<p id=out></p>",
             [{**open_, "mark": "li"}, {**press, "still": "li", "see": "Bought"}], (WRONG, False), {key: SAMPLES["moved"][key] for key in ("right", "wrong")}),
            *((f"a list that is redrawn {when} it's bought", list_ + button % f"u.innerHTML = '<li>...</li>'; setTimeout(() => u.innerHTML = '<li>Pear</li>', 800); setTimeout(() => out.textContent = 'Bought', {ms})" + "<p id=out></p>",
               [{**open_, "mark": "li"}, {**press, "still": "li", "see": "Bought"}], (RIGHT, False), {key: SAMPLES["moved"][key] for key in ("right", "wrong")}) for when, ms in (("before", 900), ("after", 0))),
            ("a list that slides for longer than it's looked at", "<style>ul { position: relative; top: 0; transition: top 20s steps(110) .8s }</style>" + list_ + button % "out.textContent = 'Bought'; u.style.top = '400px'" + "<p id=out></p>",
             [{**open_, "mark": "li"}, {**press, "still": "li", "see": "Bought"}], (BROKE, False), {key: SAMPLES["moved"][key] for key in ("right", "wrong")}),
            ("what should be still and goes later", list_ + button % "out.textContent = 'Bought'; setTimeout(() => u.remove(), 1200)" + "<p id=out></p>",
             [{**open_, "mark": "li"}, {**press, "still": "li", "see": "Bought"}], (BROKE, False), {key: SAMPLES["moved"][key] for key in ("right", "wrong")}),
            ("an error below the fold of a body that scrolls", "<style>html { height: 100%; overflow: hidden } body { height: 100%; overflow: auto }</style>" + order + "<div style='height:2000px'></div><p id=out></p>",
             [open_, press], (WRONG, False), declined),
            ("an error that is drawn where nobody gets to", order + "<div style='height:0;overflow:hidden'><p id=out></p></div>", [open_, press], (NEITHER, False), declined),
            ("the fault that the tap brings, before what's typed", button % "say('Failed', 0); setTimeout(() => { f.innerHTML = '<input aria-label=Name oninput=say(`Saved`,0)>'; }, 1200)" + "<p id=f></p>" + after % "",
             [open_, {**press, "type": "Ada", "into": "Name", **OPEN}], (WAVERED, False)),
            ("the fault, till what the step waits for", button % "say('Failed', 0); say('Saved', 900)" + after % "", [{"name": "Shop", "go": "/rows"}, {**tap, "see": "Saved"}], (WAVERED, False)),
            ("what's expected, before a step's own page is pressed", button % "" + after % "say('Saved', 400)", [{"name": "Shop", "go": "/rows", **tap}], (RIGHT, True)),
            ("and while the button isn't there yet", after % "say('Saved', 2200); setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<button>Buy</button>'), 3200)",
             [{"name": "Shop", "go": "/rows"}, tap], (RIGHT, True))):
        file = b.write("moved", name="glances", moved={"right": {"see": "Saved"}, "wrong": {"see": "Failed"}, **dict(*looks), "step": steps})
        with mock.patch.object(Shop, "spoil", staticmethod(lambda path, _, page=page: (200, page))), mock.patch.object(replay, "MOST", replay.SHOWN):
            b.replay(file, b.new, "--prove")
        check({t[1:3] for t in b.tries(file)} == {comes}, f"{what}: {b.tries(file)} {b.said}{b.err}")


def words(b):
    """What of a page counts as on it, in lines as it's drawn."""
    page = """<title>x</title><style>body.away { display: none }</style><body%s><h2>Step 1</h2><p>Charge <b>your</b> card</p><table><tr><td>2<td>items</table>
        <p style='display:flex;gap:4px'><span>7</span> <span>pears</span></p><p style='display:flex;gap:90px'><b>8</b><b>plums</b></p><p style='display:flex'><b>9</b><b>5 figs</b></p>
        <ul style='display:flex'><li><a style='display:block;padding:9px'>6 limes</a></li><li><a style='display:block;padding:9px'>Total</a></li></ul>
        <p>You have <span style='display:inline-flex'>3</span> dates</p><p style='display:flex;flex-direction:row-reverse;justify-content:flex-end;gap:4px'><b>paid</b><b>Not</b></p><details><summary>Help</summary>Folded</details><p style='width:11ch;overflow:hidden;white-space:nowrap;font-family:monospace'>Order nr Failed</p>
        <p style='display:none'>Hidden</p><script>const x = 'In a script'</script>"""
    for body, there in (("", True), (" class=away", False), (" style='display:contents'", True)):
        with lent(b) as got, walk.guarded({}) as guard:
            browser = walk.Leased(got, guard)
            try:
                browser.go("data:text/html," + urllib.parse.quote(page % body), 5)
                found = [w for w in ("step 1", "charge your card", "1 charge", "2 items", "7 pears", "8 plums", "5 figs", "6 limes", "You have 3 dates", "not paid", "Help", "Folded", "Order nr", "Failed", "Hidden", "In a script") if replay.saw(browser, [{"see": w}], [], None)[1]]
            finally:
                browser.quit()
        check(found == ["step 1", "charge your card", "7 pears", "6 limes", "You have 3 dates", "not paid", "Help", "Order nr"] * there, f"<body{body}> shows {found}")


def acted(b):
    """Whether what the last step does shows, where what's expected was there before it."""
    page = "<h1>Cart</h1><button onclick=\"%s\">Add</button><p id=out></p><p style='height:3000px'></p>"
    grows = "<h1>Cart</h1><p id=out style='height:3000px'></p><script>setInterval(async () => { if (await (await fetch('/poked')).text() !== 'Shut') out.style.height = '%s'; }, 50)</script>"
    add, opens, poke = {"name": "Add", "tap": "Add", "within": 2}, {"name": "Cart", "go": "/door", **OPEN}, {"name": "Poke", "act": ["poke"], "within": 2}
    done = replay.do

    def turning(browser, site, step, *rest):
        found = done(browser, site, step, *rest)
        if "act" in step:
            browser.post("window/rect", width=700, height=900)
        return found
    file = b.write("moved", name="alone", moved={"right": {"see": "Cart"}, "wrong": {"see": "Lost"}, "step": [poke]})

    def arriving(browser, site, step, *rest):
        browser.go("data:text/html,<h1>Cart</h1>", 5)
        return done(browser, site, step, *rest)
    with mock.patch.object(replay, "do", arriving), mock.patch.object(replay, "MOST", replay.SHOWN):
        b.replay(file, b.new, "--prove")
    check([t[1] for t in b.tries(file)] == [RIGHT], f"an act that's the only step {b.tries(file)} {b.said}{b.err}")
    for what, does, last, comes in (
            ("nothing says", "out.textContent = 'Added'", add, False), ("what it waits for came", "out.textContent = 'Added'", {**add, "see": "Added"}, True), ("it was there already", "", {**add, "see": "Cart"}, False),
            ("it went", "this.remove()", {**add, "gone": {"css": "button"}}, True), ("a scroll", "", {"name": "Down", "scroll": 300}, True), ("a scroll and a dead button", "", {**add, "scroll": 300}, False),
            ("an act while the page gets longer", "4000px", poke, False), ("an act that turns the screen", None, poke, True)):
        file = b.write("moved", name="acted", moved={"right": {"see": "Cart"}, "wrong": {"see": "Lost"}, "step": [opens, last]})
        with mock.patch.object(Shop, "spoil", staticmethod(lambda path, answer, does=does, page=grows if last is poke else page: (200, page % (does or "3000px") if path == "/door" else answer))), mock.patch.object(replay, "MOST", replay.SHOWN), \
                mock.patch.object(replay, "do", turning if does is None else replay.do):
            b.replay(file, b.new, "--prove")
        with contextlib.closing(sqlite3.connect(file.with_suffix(".replay.db"))) as db:
            got = db.execute("SELECT acted FROM try").fetchall()
        check([bool(n) for n, in got] == [comes] and [t[1:3] for t in b.tries(file)] == [(RIGHT, True)], f"{what}: {comes} {got} {b.tries(file)} {b.said}{b.err}")


UNSEEN = {
    "opacity": "<p style='opacity:0'>IT</p>", "in one of no opacity": "<div style='opacity:0'><p>IT</p></div>", "visibility": "<p style='visibility:hidden'>IT</p>", "display": "<p style='display:none'>IT</p>",
    "off the page": "<p style='position:absolute;left:-9999px'>IT</p>", "above it": "<p style='position:absolute;top:-500px'>IT</p>", "off the window for good": "<p style='position:fixed;left:3000px'>IT</p>",
    "a box of 1 px": "<p style='position:absolute;width:1px;height:1px;overflow:hidden'>IT</p>", "a box shut": "<div style='height:0;overflow:hidden'><p>IT</p></div>", "folded": "<details><summary>More</summary>IT</details>",
    "another slide": "<div style='width:100px;overflow:hidden;white-space:nowrap'><span style='display:inline-block;width:100px'>1</span><span style='display:inline-block'>IT</span></div>",
    "the slide before": "<div style='margin-left:300px;width:100px;overflow:hidden'><p style='margin-left:-100px;width:100px'>IT</p></div>",
    "past a page that can't be scrolled there": "<style>body { overflow-x: hidden }</style><p style='position:absolute;left:3000px'>IT</p>",
    "no size": "<p style='font-size:0'>IT</p>", "a choice not made": "<select><option>One<option>IT</select>"}
UNDRAWN = {"opacity", "in one of no opacity", "visibility", "display", "folded", "no size", "a choice not made"}      # the rest are only out of sight
SEEN = {
    "plain": "<p>IT</p>", "further down": "<p style='margin-top:4000px'>IT</p>", "in a list that scrolls": "<div style='height:50px;overflow:auto'><p style='margin-top:400px'>IT</p></div>",
    "a notice over it": "<div style='overflow:hidden;height:0'><p style='position:absolute;top:80px'>IT</p></div>", "fixed": "<p style='position:fixed;bottom:0'>IT</p>", "the choice made": "<select><option selected>IT</select>",
    "contents": "<div style='display:contents'>IT</div>", "in a shadow": "<div><template shadowrootmode=open><p><slot></slot></p></template>IT</div>", "right to left": "<div dir=rtl>IT</div>",
    "fixed in what moves it": "<div style='will-change:transform;height:3000px'><p style='position:fixed;bottom:0'>IT</p></div>", "in a body that scrolls": "<style>html { height: 100%; overflow: hidden } body { height: 100%; overflow: auto }</style><p style='margin-top:3000px'>IT</p>"}


def seen(b):
    """Words, and what a selector picks, are there only where a person could see them."""
    with lent(b) as got, walk.guarded({}) as guard:
        browser = walk.Leased(got, guard)
        try:
            for how, page, there in ((how, page, there) for some, there in ((SEEN, True), (UNSEEN, False)) for how, page in some.items()):
                browser.go("data:text/html," + urllib.parse.quote("<!doctype html><h1>Shop</h1>" + page.replace("IT", "<b>Saved</b>" if "option" not in page else "Saved")), 5)
                found = [replay.saw(browser, [{"see": look}], [], None)[1] for look in ("Saved", {"css": "b"} if "option" not in page else "Saved")]
                check(found == [there, there], f"{how}: {there}, by its words and by a selector {found}")
                gone = [replay.saw(browser, [{"see": "Shop", "gone": look}], [], None)[1] for look in ("Saved", {"css": "b"} if "option" not in page else "Saved")]
                check(gone == [how in UNDRAWN] * 2, f"{how}: what's drawn at all isn't gone {gone}")
        finally:
            browser.quit()


def mended_or_not(b, count=40, seed=11):
    """Pages in the browser that are mended or not at random, each with a kind of fault that's common: none that isn't
    mended is fixed, and each that is, is. Beside those that look mended: a button that does nothing, words that nobody
    can see, an answer that comes and goes."""
    rng, came, wrong = random.Random(seed), collections.Counter(), []
    add = {"name": "Add", "tap": "Add", "within": 2}
    # What's right and wrong, what the last step waits for; the page before it; and what the button shows when it's faulty, and mended.
    kinds = {
        "nothing comes of it": ("1 item", "0 items", {}, "0 items", "0 items", "1 item"),
        "it does too much": ("1 item", "2 items", {}, "", "2 items", "1 item"),
        "it breaks what was there": ("Your cart", "Failed", {"see": "Pressed"}, "Your cart", "Failed", "Your cart"),
        "that, and nothing says it was pressed": ("Your cart", "Failed", {}, "Your cart", "Failed", "Your cart")}
    with lent(b) as got, walk.guarded({}) as guard, mock.patch.object(replay, "HOLD_S", 0.8), mock.patch.object(replay, "REST_S", 0.3):
        browser = walk.Leased(got, guard)

        def tried(case, page):
            with mock.patch.object(Shop, "spoil", staticmethod(lambda *_: (200, page))):
                return replay.steps_of(browser, case, f"http://localhost:{b.new}", {}, None, replay.HOLD_S, "")
        try:
            for _ in range(count):
                kind = rng.choice([*kinds])
                right, fault, waits, first, faulty, mended = kinds[kind]
                how = rng.choice(["mended", "mended", "mended", "faulty", "dead", "unseen", "it flashes", "no better"])
                ms, hides = rng.randrange(0, 501), UNSEEN[rng.choice([u for u in UNSEEN if u not in ("folded", "a choice not made")])]

                def page(after, first=first, ms=ms, waits=waits, pressed=True):
                    """What each of `after` shows, one after the other, once it's answered."""
                    says = "".join(f"setTimeout(() => {{ out.innerHTML = {json.dumps(what)}; }}, {ms + n * 800});" for n, what in enumerate(after))
                    does = ("said.textContent = 'Pressed';" if waits or rng.random() < 0.5 else "") + says if pressed else ""
                    return f"<h1>Shop</h1><button id=add>Add</button><p id=said></p><div id=out>{first}</div><script>add.onclick = () => {{ {does} }}</script>"
                hidden = hides.replace("IT", right)
                old, new = page([faulty]), {
                    "mended": lambda mended=mended, too=rng.choice(["", "", hides.replace("IT", fault)]): page([mended + too]), "faulty": lambda faulty=faulty: page([faulty]), "dead": lambda: page([], pressed=False),
                    "unseen": lambda hidden=hidden, first=first, right=right: page([hidden], first=first if first != right else hidden), "it flashes": lambda fault=fault, right=right: page(["", fault, right]), "no better": lambda hidden=hidden, fault=fault: page([hidden + fault])}[how]()
                # What a step waits for isn't there after a dead one, which breaks it: without that, there's no telling.
                case = mock.Mock(look=None, steps=[{"name": "Shop", "go": "/rows", **OPEN}, {**add, **waits}], right=[{"see": right}], wrong=[{"see": fault}], checks={})
                by, now = tried(case, old), tried(case, new)
                answer = replay.answer([by] * 3, [now] * 3, False)[0]
                told = "nothing says" not in kind
                came[how == "mended" and ("ordinary" if told else "can't be told"), answer] += 1
                if (answer == replay.FIXED) != (how == "mended" and told) or by.saw() != WRONG:
                    wrong.append((kind, how, ms, answer, by.sights, now))
        finally:
            browser.quit()
    print(f"      {dict(came)}")
    check(not wrong and all(came[key] > count / 20 for key in (("ordinary", replay.FIXED), (False, replay.STILL), (False, replay.UNSURE))), f"{len(wrong)} of {count} {wrong[:2]}")


def nothing_broken_is_fixed(b, name, n):
    file = b.write(name, name="broken")
    leased = contextlib.nullcontext() if name == "door" else mock.patch.object(replay, "leased", functools.partial(lent, b))
    with leased:
        check(b.replay(file, b.old, "--prove") == 0, f"{name} is proven {b.said}{b.err}")
        proof = file.with_suffix(".replay.db").read_bytes()

        def never(name, what, why=""):
            file.with_suffix(".replay.db").write_bytes(proof)
            with mock.patch.object(replay, "ALIKE", 1):
                got = b.replay(file, b.new, build="new")
            say = b.said.splitlines()[0]
            check(got in (1, 2) and not say.startswith("fixed") and "fixed" not in b.said.splitlines()[-1] and why in say
                  and any(w in b.said + b.err for w in (": step ", "after the last step: ", "neither", "both", "before the last step", "stopped", "showed in the only try", "then what was")), f"{name}, {what}: {got} {say} {b.err}")
        break_it(b, name, n, never)
        for sample, what, why, others in (
                ("sound", "right before the last step", "there before the last step", {"/sound": SOUND.replace("Sound on</p>", "Sound on, Sound off</p>").replace("KEY", "Sound off")}),
                ("sound", "right by itself, and the last step does nothing", "there before the last step", {"/sound": SOUND.replace("out.textContent = 'KEY'", "") + "<script>setTimeout(() => { out.textContent = 'Sound off' }, 700)</script>"}),
                ("pay", "a word that's part of another", "neither the fault", {"/basket": BASKET.replace("CHARGES", "11 charge")}),
                ("pay", "wrong, and then right", "and then what was expected", {"/basket": BASKET.replace("Paid,", "2 charges").replace(" : 'Who are you?'", " : ''; setTimeout(() => { out.textContent = '1 charge' }, 500)")}),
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
    file, r, w, early, a, z = b.write("sound"), R, W, EARLY, AWAY, NO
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
            word = "".join(t.saw()[0] + "e" * t.early(RIGHT) for t in saw)
            check(b.said.startswith(says + ": ") and len(b.tries(file)) == len(proof) + made and not [*left], f"after 3 of {len(proof)}, {word}: {b.said.splitlines()[:1]} {b.err}")
    # What a try is told with has the try's own word in it.
    file.with_suffix(".replay.db").unlink()
    with mock.patch.object(replay, "leased", functools.partial(lent, b)):
        left = iter(most)
        with mock.patch.object(replay, "take", lambda *_: (next(left), None)):
            b.replay(file, b.old, "--prove")
        with mock.patch.object(replay, "steps_of", lambda *args: Try([], broke=f'"basket {args[-1]}" isn\'t on the page')):
            b.replay(file, b.new, build="new")
    slow = [Try([[0, False, False], [ms, False, True]]) for ms in (900, 2500, 100)]
    for by, hold in (([W] * 3, 3), (slow, 5)):
        with mock.patch.object(replay, "proof_of", lambda *_, by=by: (1, by)), mock.patch.dict(os.environ, b.env):
            check(replay.plan(mock.Mock(prove=False), mock.Mock(), replay.cases(file, [])[-2][0], "one").hold == hold, f"what's expected has to stay for {hold} s")
    check(len(b.tries(file)) == 15 and 'in 3 of 3 tries: "basket {run}" isn\'t on the page' in b.said, f"the same reason is known in each try {b.said}")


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
            return {(case.id, on): replay.fingerprint(case, on) for case in replay.cases(file, [])[-2] for on in ("one", "two")}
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
    shown = {"old": [WRONG], "good": [RIGHT], "now and then": [WRONG, RIGHT], "rarely": [RIGHT, RIGHT, RIGHT, WRONG], "broken": [WRONG, BROKE], "gone": [BROKE], "shaky": [BROKE, RIGHT], "other": [RIGHT]}
    did, seen, was, all_ = [], collections.Counter(), None, [(f, t) for f in ("pay", "sound") for t in ("one", "two")]

    def right_or_wrong(s):
        return not s["changed"] and not {*s["saws"]} - {RIGHT, WRONG}

    def whole(s):
        if s["changed"]:
            return True
        if s["kind"] == "prove":
            return not right_or_wrong(s) or s["saws"].count(WRONG) >= 3 or s["saws"].count(RIGHT) > 9
        return WRONG in s["saws"] or len(s["saws"]) >= s["needs"] or s["saws"][-3:] == [BROKE] * 3

    def good(s):
        return s["saws"].count(WRONG) >= 3 and right_or_wrong(s)

    def needs(proof):
        return {3: 3, 5: 7, 12: 19}[len(proof["saws"])]

    def proven_by(one, version):
        """The last that proved it, unless as whole a one on the same build since then didn't."""
        tried = [s for s in did if (s["kind"], s["of"], s["version"]) == ("prove", one, version) and whole(s)]
        last = max((n for n, s in enumerate(tried) if good(s)), default=None)
        return last is not None and not any(s["build"] == tried[last]["build"] and right_or_wrong(s) for s in tried[last + 1:]) and tried[last]
    wrong = []
    for n in range(260):
        build, on = rng.choice([*shown, "old", "old", *[f"once {n // 12}"] * 4, *[f"thrice {n // 12}"] * 5]), rng.choice([["one"], ["two"], ["one", "two"], ["two", "one"]])
        kind, site = rng.choice(["prove", "replay"]) if n else "prove", rng.choice([1, 1, 1, 2])
        if was and rng.random() < 0.8:
            kind, build, site = rng.choice([was[0], was[0], kind]), was[1], rng.choice([was[2], was[2], was[2], site])
        if rng.random() < 0.2:
            edit(rng.choice([*edits]))
        event, at, count, now = rng.choice([None, None, "stop", "no browser", *edits]), rng.choice([1, 1, 2, rng.randrange(1, 14)]), 0, {}
        was, begun, first = None, dict(state), len(did)

        @contextlib.contextmanager
        def leased(target, *_, now=now):
            now["target"], now["one's"] = target, state["target"]
            now["new"] = True
            yield {}

        def take(got, case, *_, kind=kind, build=build, site=site, event=event, at=at, now=now, begun=begun):
            nonlocal count, was
            count += 1
            if now.pop("new", False):
                version = begun["look"] if case.id == "sound" else begun["helper"], now["target"] == "one" and now["one's"]
                by = proven_by((case.id, now["target"]), version)
                did.append({"kind": kind, "site": site, "changed": False, "ended": True, "of": (case.id, now["target"]), "build": build, "version": version, "saws": [],
                            "needs": needs(by) if by and kind == "replay" else 0})
            if event in ("stop", "no browser") and count >= at:
                was = kind, build, site
                did[-1]["ended"] = False
                raise KeyboardInterrupt if event == "stop" else replay.SessionError("none")
            if count == at and event:
                edit(event)
            saws = did[-1]["saws"]
            if build in shown:
                saw = shown[build][len(saws) % len(shown[build])]
            else:       # the fault shows the first times it's tried there, and never again
                before = sum(len(s["saws"]) for s in did if (s["of"], s["build"]) == (did[-1]["of"], build))
                saw = WRONG if before < (3 if "thrice" in build else 1) else RIGHT
            saws.append(saw)
            did[-1]["changed"] |= of(*did[-1]["of"]) != did[-1]["version"]
            return {RIGHT: R, WRONG: W, BROKE: AWAY}[saw], None
        with mock.patch.object(replay, "leased", leased), mock.patch.object(replay, "take", take):
            got = b.replay(file, site, *["--prove"] * (kind == "prove"), on=on, build=build)

        good_ones, faults = set(), set()
        for one in all_:
            last = [s for s in did[first:] if s["of"] == one and whole(s)]
            if not last or last[0]["version"] != of(*one) or last[0]["changed"]:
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
        status = (len(good_ones) == 4 and not was, bool(faults)) == (got == 0, got == 1) or kind == "prove" and got == 1 and len(good_ones) < 4
        # Whatever else: once it was seen on a build, no later command makes it fixed there.
        right &= not any(s["of"] in said("fixed") and s["build"] == build and WRONG in s["saws"] for s in did)
        if not right or not status:
            wrong.append((n, kind, build, on, event, at, sorted(good_ones), sorted(faults), got, b.said, b.err))
        seen.update({"proven" if kind == "prove" else "fixed": len(good_ones), "still there": len(faults), "cut short": bool(was),
                     "changed": any(s["changed"] for s in did[first:])})
    check(not wrong, f"in {n + 1} commands only what one sitting shows is proven, or fixed {dict(seen)} {wrong[:2]}")
    check(all(seen[what] > 9 for what in ("proven", "fixed", "still there", "cut short", "changed")), f"with enough of each {dict(seen)}")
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
    check(got == 0 and [t[0] for t in b.tries(file)] == ["sound"] * 3 + ["loud"] + ["sound"] * 3 + ["loud"] * 3, f"the next begins anew {got}")

    path = file.with_suffix(".replay.db")
    path.chmod(0o644)
    replay.Kept(path, False)
    check(path.stat().st_mode & 0o777 == 0o600 and not [*b.tmp.glob(".*.db.*")], "it's its owner's alone, also when it wasn't, and nothing is left of making it")
    pages = path.read_bytes()

    def refused(what, data, why):
        path.write_bytes(data)
        got = b.replay(file, b.old, "--prove")
        check(got == 2 and why in b.err and path.read_bytes() == data, f"{what}: refused, and left as it is {got} {b.err}")
    refused("cut off", pages[:len(pages) // 2], "malformed")
    refused("something else", b"not a database" * 99, "not a database")
    refused("empty", b"", "it's empty, or something else made it")
    refused("of another version", pages[:60] + (9).to_bytes(4, "big") + pages[64:], "it's of version 9, not 1. Move it away")
    path.write_bytes(pages)
    size, passed, before = int.from_bytes(pages[16:18], "big"), [], b.tries(file)
    for n in range(len(pages) // size):
        path.write_bytes(pages[:n * size] + bytes(size) + pages[(n + 1) * size:])
        with contextlib.suppress(replay.SessionError):
            replay.Kept(path, False)
            if b.tries(file) != before:     # and not only part of a picture
                passed.append(n + 1)
    check(not passed and n > 5, f"whichever of its {n + 1} pages is lost, it's refused, or the tries are whole {passed}")
    path.write_bytes(pages)
    with contextlib.closing(sqlite3.connect(path, isolation_level=None)) as db, mock.patch.object(replay, "WAIT_S", 0.2):
        db.execute("BEGIN IMMEDIATE")
        got = b.replay(file, b.old, "--prove")
        check(got == 2 and "locked" in b.err, f"one that's locked is waited for, and then that's said {got} {b.err}")
    check(b.tries(file) == before, "with nothing written")


def proven_meanwhile(b):
    """Tries were watched for as long as the proof they began with asks, not one that comes amid them."""
    file, late, count = b.write("sound"), Try([[0, False, False], [4000, False, True]]), itertools.count(1)

    def take(*_):
        if next(count) == 2:
            with mock.patch.object(replay, "take", lambda *_: (late, None)):
                again.append(b.replay(file, b.old, "--prove", build="older"))
        return R, None
    again = []
    with mock.patch.object(replay, "leased", functools.partial(lent, b)):
        with mock.patch.object(replay, "take", lambda *_: (W, None)):
            b.replay(file, b.old, "--prove")
        with mock.patch.object(replay, "take", take):
            got = b.replay(file, b.new, build="new")
        check(again == [0] and got == 2 and said_of(b) == ["couldn't tell: sound"] and "changed meanwhile" in b.said, f"proven again amid a replay's tries: {again} {got} {b.said}{b.err}")
        with mock.patch.object(replay, "take", lambda *_: (R, None)):
            got = b.replay(file, b.new, build="new")
        check(got == 0, f"and one that begins with that proof can say fixed {got} {b.said}{b.err}")


def killed(b):
    file = b.write("sound", "loud")
    for how, ends in ((signal.SIGKILL, -9), (signal.SIGTERM, 2), (signal.SIGHUP, 2)):
        file.with_suffix(".replay.db").unlink(missing_ok=True)
        proc = subprocess.Popen([SB, "replay", *b.args(file, b.old, "--prove")], env=b.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        for _ in range(300):
            with contextlib.suppress(sqlite3.Error):
                if len(b.tries(file)) > 3:
                    break
            time.sleep(0.1)
        proc.send_signal(how)
        out, err = proc.communicate()
        had = len(b.tries(file))
        check(3 < had < 6 and proc.returncode == ends and ended((b.tmp / "pid").read_text()), f"{how.name} after {had} tries: it ends with {proc.returncode}, and its lease with it")
        check(ends < 0 or "stopped" in err and "proven: sound" in out and "not proven: loud" in out, f"and says how it stands {out}{err}")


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
    check(got == 2 and begun.call_count == 1 and "didn't start: no browser today" in b.err and "not tried there" in b.said and not b.tries(file),
          f"a browser that won't start is no try {got} {b.said}{b.err}")
    file = b.write("sound")
    with mock.patch.object(replay, "take", side_effect=ValueError("odd")):
        got = b.replay(file, b.old, "--prove")
    check(got == 2 and "odd" in b.err and not b.said, f"whatever else goes wrong says nothing of the findings {got} {b.said}{b.err}")


GROUPS = {f.__name__: f for f in (looks_and_proof, timelines, rule, refused, made_of, orders, how_many, glances, words, seen, acted, mended_or_not, proves, fixed_is_fixed, page, looks, kept, proven_meanwhile, killed, told)} | {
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
            replay.HOLD_S = 1 if name.startswith("broken") else replay.HOLD_S       # what's broken doesn't need as long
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
