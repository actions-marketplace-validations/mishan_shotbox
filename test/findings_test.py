#!/usr/bin/env python3
"""shotbox findings: what it refuses, the page it makes, and a walk's draft. test/findings_test.py."""

import json
import subprocess
import sys
import tempfile
from html import escape
from pathlib import Path

if sys.version_info < (3, 11):
    print("skip  findings, which need Python 3.11")
    sys.exit(0)
import tomllib  # noqa: E402

HERE = Path(__file__).resolve()
SB = str(HERE.parent.parent / "bin/shotbox")
PNG = b"\x89PNG\r\n\x1a\n stand-in"
TOP = 'title = "Shop"\ndate = "2026-12-27"\nsummary = "Mostly fine."\n'
fails = 0


def check(what, good, more=""):
    global fails
    print(f"ok    {what}" if good else f"FAIL  {what}: {more}")
    fails += not good


def finding(**new):
    fields = {"title": "Pay charges twice", "severity": "major", "on": ["phone"], "seen": "Two charges",
              "expected": "One charge", "steps": ["Press Pay twice"]} | new
    return "\n[[finding]]\n" + "".join(f"{k} = {v if k == 'pictures' else json.dumps(v)}\n"
                                       for k, v in fields.items() if v is not None)


def findings(*args):
    return subprocess.run([SB, "findings", *map(str, args)], capture_output=True, text=True)


with tempfile.TemporaryDirectory(prefix="findings-") as tmp:
    tmp = Path(tmp)
    here = tmp / "in"
    here.mkdir()
    (tmp / "secret.png").write_bytes(PNG)
    (here / "pay.png").write_bytes(PNG)
    (here / "text.png").write_text("not a picture")
    (here / "way-out.png").symlink_to(tmp / "secret.png")
    (here / "loop.png").symlink_to("loop.png")

    def make(text, out="out"):
        (here / "f.toml").write_text(text)
        return findings(here / "f.toml", "--out", tmp / out)

    def shows(file):
        return finding(pictures=f'[{{ file = "{file}", shows = "x" }}]')

    for text, why in {
            TOP: "it needs a [[finding]] or a [[checked]]",
            TOP.replace("12-27", "02-30") + finding(): "date is a real date",
            TOP.replace("Shop", " ") + finding(): "title is words",
            TOP + finding() + finding(severity="bad"): "finding 2: severity is critical, major or minor",
            TOP + finding(steps=[]): "finding 1: steps is a list of steps",
            TOP + finding(seen=None): "finding 1: it needs seen",
            TOP + finding(cost="high"): "finding 1: no such thing as 'cost'",
            TOP + '[[checked]]\nwhat = "Signing in"\non = ["desk"]\n': "checked 1: it needs result",
            TOP + shows("../secret.png"): "has to be inside the file's folder",
            TOP + shows(tmp / "secret.png"): "has to be inside the file's folder",
            TOP + shows("way-out.png"): "leads out of the file's folder",
            TOP + shows("text.png"): "isn't a png inside",
            TOP + shows("none.png"): "No such file",
            TOP + shows("loop.png"): "finding 1: picture 1: 'loop.png' ",
            TOP + finding(pictures='[{ file = "pay.png" }]'): "picture 1: it needs shows"}.items():
        ran = make(text)
        check(f"refused, with nothing written: {why}",
              ran.returncode == 2 and why in ran.stderr and not (tmp / "out").exists(), ran.stderr)
    ran = make(TOP.replace("Shop", "") + finding(seen="", on=[]) + finding(severity="bad"))
    check("all that's wrong is told at once", len(ran.stderr.splitlines()) == 4, ran.stderr)

    odd = '</style><script>alert("1")</script> & \'more\''
    ran = make(TOP + finding(title="Small", severity="minor") + finding(title=odd, seen=odd)
               + finding(title="First of two", severity="critical", test="test/pay.test.ts",
                         pictures='[{ file = "pay.png", shows = "Two \\"charges\\"" }]')
               + finding(title="Second of two", severity="critical")
               + '\n[[checked]]\nwhat = "Signing in"\non = ["desk"]\nresult = "no account to try"\n')
    page = (tmp / "out/index.html").read_text()
    check("the counts are told", ran.returncode == 0 and ran.stdout.startswith("2 critical, 1 major, 1 minor\n"), ran.stdout)
    at = [page.find(f"{n}. {t}</h3>") for n, t in enumerate(["First of two", "Second of two", escape(odd), "Small"], 1)]
    check("the worst comes first, and the file's order holds within one severity", -1 not in at and at == sorted(at), at)
    check("what's written shows as text", page.count(escape(odd)) == 3 and "<script" not in page and page.count("</style>") == 1)
    check("what was checked is told", "no account to try" in page)
    check("a picture is kept beside the page, with its words",
          (tmp / "out/3-1.png").read_bytes() == PNG and 'src="3-1.png"' in page and ">Two &quot;charges&quot;</figcaption>" in page)
    check("the same is there as data", json.loads((tmp / "out/results.json").read_text())["finding"][1]["seen"] == odd)

    before = {p.name: p.read_bytes() for p in (tmp / "out").iterdir()}
    ran = make(TOP + finding())
    check("a folder with something in it is left alone",
          ran.returncode == 2 and "isn't empty" in ran.stderr
          and before == {p.name: p.read_bytes() for p in (tmp / "out").iterdir()}, ran.stderr)

    names = ["Open the shop", 'Say "hi" # \\ \n\x00\x1f\x7f\u2028 \U0001f43b', "Pay", "Log out"]
    works, broken, off, flawed, out = ({"result": r} for r in ("works", "broken", "not tried", "has a problem", "left out"))
    broken |= {"why": "gone\n[[finding]]\x00", "picture": "2-2.png"}
    walked = tmp / "walk"
    walked.mkdir()
    (walked / "2-2.png").write_bytes(PNG)
    (walked / "results.json").write_text(json.dumps({
        "walk": "shop", "summary": "x", "steps": names, "targets": [
            {"target": "desk", "browser": "b", "date": "2026-12-27 10:00 PST", "results": [works, works, works, {**flawed, "fault": True}], "left": ["lease a1 is still on"]},
            {"target": "phone", "browser": "b", "date": "2026-12-27 10:09 PST", "results": [works, broken, off, {**flawed, "away": True}]},
            {"target": "lost", "browser": "", "date": "", "results": [out, off, off, off]}]}))
    drafted = findings("--draft", walked).stdout
    draft = tomllib.loads(drafted)
    check("a draft has what broke or first had a problem, and the way there",
          [(f["title"], f["on"], f["steps"]) for f in draft["finding"]] == [(names[1], ["phone"], names[:2]), (names[3], ["desk"], names)], drafted)
    check("a draft tells how else each step went, and where",
          [(c["what"], c["on"], c["result"]) for c in draft["checked"]] == [
              (names[0], ["desk", "phone"], "works"), (names[0], ["lost"], "left out"), (names[1], ["desk"], "works"), (names[1], ["lost"], "not tried"),
              (names[2], ["desk"], "works"), (names[2], ["phone", "lost"], "not tried"),
              (names[3], ["phone"], "has a problem, its page not looked over"), (names[3], ["lost"], "not tried"),
              ("The end of the walk", ["desk"], "may have left something running: lease a1 is still on")], drafted)
    file = walked / "f.toml"
    file.write_text(drafted)
    ran = findings(file, "--out", tmp / "drafted")
    check("a draft is refused for what only a person can say",
          ran.returncode == 2 and [w for w in ("summary", "severity", "seen", "expected") if f"{w} is " in ran.stderr]
          == ["summary", "severity", "seen", "expected"] and len(ran.stderr.splitlines()) == 7, ran.stderr)
    file.write_text(drafted.replace('severity = ""', 'severity = "minor"').replace('= ""', '= "Said"'))
    ran = findings(file, "--out", tmp / "drafted")
    check("a draft that's filled in makes a page, with the walk's picture",
          ran.returncode == 0 and (tmp / "drafted/1-1.png").exists(), ran.stderr)
    (walked / "results.json").write_text(json.dumps({"walk": "shop", "date": "2026-12-27 10:00 PST", "steps": ["Pay"],
                                                     "targets": [{"target": "desk", "results": [works]}]}))
    ran = findings("--draft", walked)
    check("the first walks' form is read too", 'date = "2026-12-27"' in ran.stdout and 'result = "works"' in ran.stdout, ran.stderr)
    (walked / "results.json").write_text("[]")
    ran = findings("--draft", walked)
    check("what isn't a walk's is refused", ran.returncode == 2 and "isn't a walk's" in ran.stderr and not ran.stdout, ran.stderr)

sys.exit(bool(fails))
