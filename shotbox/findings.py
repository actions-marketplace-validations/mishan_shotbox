"""What somebody found wrong, checked for completeness and made one page: docs/findings.md."""

import datetime
import json
import re
import sys
from html import escape
from pathlib import Path

from . import targets
from .options import Parser
from .page import STYLE, fresh, shell
from .session import SessionError
from .walk import BROKEN, FLAWED, is_place, read_checks, read_steps

SEVERITIES = ("critical", "major", "minor")
KINDS = {".png": rb"\x89PNG\r\n\x1a\n", ".jpg": rb"\xff\xd8\xff", ".webp": rb"RIFF.{4}WEBP"}


def words(v):
    return isinstance(v, str) and v.strip()


def some(v):
    return isinstance(v, list) and v and all(map(words, v))


def is_date(v):
    try:
        return re.fullmatch(r"\d{4}-\d\d-\d\d", v) and datetime.date.fromisoformat(v)
    except (TypeError, ValueError):
        return False


WORDS = (words, "words")
ON = (some, "a list of where, one or more")
TOP = {"title": WORDS, "date": (is_date, 'a real date, "YYYY-MM-DD"'), "summary": WORDS,
       "finding": (lambda v: isinstance(v, list), "[[finding]] tables"),
       "checked": (lambda v: isinstance(v, list), "[[checked]] tables"),
       "replay": (lambda v: isinstance(v, dict), "a table")}
FINDING = {"title": WORDS, "severity": (lambda v: v in SEVERITIES, "critical, major or minor"),
           "on": ON, "seen": WORDS, "expected": WORDS, "steps": (some, "a list of steps, one or more"),
           "pictures": (lambda v: isinstance(v, list), "a list of { file, shows }"), "test": WORDS,
           "id": (lambda v: isinstance(v, str) and re.fullmatch(r"[a-z0-9][a-z0-9-]*", v), "small letters, digits and -"),
           "replay": (lambda v: isinstance(v, dict), "a table")}
CHECKED = {"what": WORDS, "on": ON, "result": WORDS}
PICTURE = {"file": WORDS, "shows": WORDS}
# What a look can ask of the page beside what's on it: walk's checks, and its `still`.
FAULTS = ("sideways", "cut", "covered", "console", "moved")
PLACES = (lambda v: all(map(is_place, each(v))) and v, 'words, { css = "SELECTOR" }, or a list of them')
FAULT = (lambda v: v in FAULTS, f"one of {', '.join(FAULTS)}")
LOOK = {"see": PLACES, "gone": PLACES, "has": FAULT, "no": FAULT}
LOOKS = (lambda v: v and all(isinstance(one, dict) for one in each(v)), "a look, { see = ... }, or a list of them")
REPLAY = {"right": LOOKS, "wrong": LOOKS, "step": (lambda v: isinstance(v, list) and v, "[[finding.replay.step]] tables"),
          "look": (words, "a question, for whoever looks at the pictures")}
OF_WALKS = ("full", "only", "apart", "away", "needs")


def shape(table, shapes, no, optional=()):
    if not isinstance(table, dict):
        return no("it isn't a table")
    for key, value in table.items():
        if key not in shapes:
            no(f"no such thing as {key!r}")
        elif not shapes[key][0](value):
            no(f"{key} is {shapes[key][1]}")
    for key in shapes:
        if key not in table and key not in optional:
            no(f"it needs {key}")


def each(v):
    return v if isinstance(v, list) else [v]


def replay(it, no):
    """What's wrong with the steps of a finding and what they look for."""
    shape(it, REPLAY, no, ("right", "wrong") if "look" in it else ("look",))
    if "look" in it and {"right", "wrong"} & {*it}:
        no("look is instead of right and wrong")
    steps = it.get("step")
    if not REPLAY["step"][0](steps):
        return
    try:
        read_steps("replay", "http://site.invalid", steps)
    except SessionError as e:
        return no(str(e).removeprefix("replay: "))
    for n, step in enumerate(steps, 1):
        for key in (k for k in OF_WALKS if k in step):
            no(f"step {n}: {key} is for walks")
    for side in ("right", "wrong"):
        for one in each(it.get(side)) if LOOKS[0](it.get(side)) else []:
            shape(one, LOOK, lambda why, side=side: no(f"{side}: {why}"), ("gone", "has", "no"))
            if one.get("has") and one.get("has") == one.get("no"):
                no(f"{side}: has and no are the same")
            if "moved" in (one.get("has"), one.get("no")) and "still" not in steps[-1]:
                no(f"{side}: only what the last step holds still can have moved")


def picture(folder, name):
    """The picture's bytes, or why it can't be shown."""
    kind = Path(name).suffix.lower()
    if kind not in KINDS:
        raise ValueError("isn't a png, jpg or webp")
    if Path(name).is_absolute() or ".." in Path(name).parts:
        raise ValueError("has to be inside the file's folder")
    try:
        real = (folder / name).resolve(strict=True)
        if folder.resolve() not in real.parents:
            raise ValueError("leads out of the file's folder")
        data = real.read_bytes()
    except (OSError, RuntimeError) as e:    # a loop of links is the second, before Python 3.13
        raise ValueError(getattr(e, "strerror", None) or "can't be followed") from None
    if not re.match(KINDS[kind], data, re.S):
        raise ValueError(f"isn't a {kind[1:]} inside")
    return data


def read(path):
    """The file and its pictures by the names they're written under, or all that's wrong."""
    report, wrong, pictures = targets.toml(path), [], {}

    def teller(where):
        return lambda why: wrong.append(f"{path}: {where}{why}")
    shape(report, TOP, teller(""), ("finding", "checked", "replay"))
    if isinstance(whole := report.get("replay"), dict):
        shape(whole, {"ready": WORDS, "checks": (lambda v: isinstance(v, dict), "a table")}, teller("replay: "), ("ready", "checks"))
        if isinstance(whole.get("checks"), dict):
            try:
                read_checks("replay", whole["checks"])
            except SessionError as e:
                teller("")(str(e))
    if not report.get("finding") and not report.get("checked"):
        teller("")("it needs a [[finding]] or a [[checked]]")
    found, checked = (v if isinstance(v, list) else []
                      for v in (report.get("finding", []), report.get("checked", [])))
    for n, finding in enumerate(found, 1):
        no = teller(f"finding {n}: ")
        shape(finding, FINDING, no, ("pictures", "test", "id", "replay"))
        if isinstance(finding, dict) and isinstance(finding.get("replay"), dict):
            if "id" not in finding:
                no("it needs an id, by which its replays are kept")
            replay(finding["replay"], teller(f"finding {n}: replay: "))
        shown = finding.get("pictures") if isinstance(finding, dict) else None
        for k, pic in enumerate(shown if isinstance(shown, list) else [], 1):
            of = teller(f"finding {n}: picture {k}: ")
            shape(pic, PICTURE, of)
            if isinstance(pic, dict) and words(pic.get("file")):
                try:
                    data = picture(path.parent, pic["file"])
                    name = f"{n}-{k}{Path(pic['file']).suffix.lower()}"
                    pictures[name], pic["file"] = data, name
                except ValueError as e:
                    of(f"{pic['file']!r} {e}")
    ids = [f["id"] for f in found if isinstance(f, dict) and words(f.get("id"))]
    for name in {name for name in ids if ids.count(name) > 1}:
        teller("")(f"two findings have the id {name}")
    for n, check in enumerate(checked, 1):
        shape(check, CHECKED, teller(f"checked {n}: "))
    if wrong:
        raise SessionError("\n".join(wrong))
    return report, pictures


FIGURES = """.pictures { display: flex; flex-wrap: wrap; gap: 12px; align-items: start } figure { margin: 0; flex: 0 1 auto; max-width: 14rem } figure img { max-height: 24rem; margin-top: 4px }
li { margin: 4px 0 }
"""
MORE = """body { max-width: 46rem } h3 { margin-top: 28px } th, td { min-width: 0; padding: 6px }
@media print {
:root { color-scheme: light; --back: #fff; --fore: #000; --soft: #333; --card: #fff; --line: #777; --link: #000; --bad: #a61b1b }
h2, h3, .where { break-after: avoid } figure, tr { break-inside: avoid } figure { max-width: 5.5cm }
.is.broken { background: none; color: var(--bad) }
}
"""
CLASSES = {"critical": "broken", "major": "major", "minor": "off"}


def counts(found):
    return ", ".join(f"{sum(f['severity'] == s for f in found)} {s}" for s in SEVERITIES)


def listing(report):
    """The findings, worst first, and what was checked."""
    found = sorted(report.get("finding", []), key=lambda f: SEVERITIES.index(f["severity"]))

    def mark(f):
        return f'<span class="is {CLASSES[f["severity"]]}">{f["severity"]}</span>'

    def on(places):
        return escape(", ".join(places))

    def section(n, f):
        steps = "".join(f"<li>{escape(s)}</li>" for s in f["steps"])
        pictures = "".join(
            f'<figure><figcaption id="p{n}-{k}">{escape(p["shows"])}</figcaption><a href="{p["file"]}" '
            f'aria-labelledby="p{n}-{k}"><img src="{p["file"]}" alt=""></a></figure>'
            for k, p in enumerate(f.get("pictures", []), 1))
        test = f'<p><strong>Test:</strong> {escape(f["test"])}</p>' if "test" in f else ""
        return f"""<section>
<h3 id="f{n}">{n}. {escape(f["title"])}</h3>
<p class="where">{mark(f)} on {on(f["on"])}</p>
<p><strong>Seen:</strong> {escape(f["seen"])}</p>
<p><strong>Expected:</strong> {escape(f["expected"])}</p>
<p class="where"><strong>Steps:</strong></p><ol>{steps}</ol>
<div class="pictures">{pictures}</div>{test}
</section>"""
    body = [f"<p><strong>{counts(found)}</strong></p>"]
    if found:
        body += ["<h2>Findings</h2>", "<ol>" + "".join(
            f'<li><a href="#f{n}">{escape(f["title"])}</a> {mark(f)}</li>'
            for n, f in enumerate(found, 1)) + "</ol>"]
        body += [section(n, f) for n, f in enumerate(found, 1)]
    if report.get("checked"):
        rows = "".join(f'<tr><th scope="row">{escape(c["what"])}</th><td>{on(c["on"])}</td>'
                       f'<td>{escape(c["result"])}</td></tr>' for c in report["checked"])
        body += ["<h2>What was checked</h2>", '<table><thead><tr><th scope="col">What</th>'
                 f'<th scope="col">On</th><th scope="col">Result</th></tr></thead><tbody>{rows}</tbody></table>']
    return "\n".join(body)


def html(report):
    return shell(escape(report["title"]), STYLE + FIGURES + MORE,
                 f"""<header><h1>{escape(report["title"])}</h1><p><small>{report["date"]}</small></p></header>
<main>
<p>{escape(report["summary"])}</p>
{listing(report)}</main>""")


def quoted(text):
    """A TOML string: JSON's, but for the two things TOML won't take raw."""
    text = text.encode("utf-8", "replace").decode()
    return json.dumps(text, ensure_ascii=False).replace("\x7f", "\\u007f")


def listed(texts):
    return f"[{', '.join(map(quoted, texts))}]"


def draft(out):
    """A file to fill in, from what a walk left in its folder."""
    try:
        walked = json.loads((out / "results.json").read_text(encoding="utf-8"))
        columns, names = walked["targets"], walked["steps"]
        lines = ["# Save this in the walk's folder: pictures are found from the file's own.",
                 f"title = {quoted(walked['walk'])}", f"date = {quoted(max([walked.get('date', '')] + [c.get('date', '') for c in columns])[:10])}",
                 'summary = ""']
        for n, name in enumerate(names):
            results = [(c["target"], c["results"][n]) for c in columns]
            broke = [(t, r) for t, r in results if r["result"] == BROKEN or "fault" in r]
            if broke:
                # A comment can't hold control characters.
                lines += ["", "[[finding]]"] + [
                    "# " + re.sub(r"[\x00-\x1f\x7f\ud800-\udfff]", " ", f"{t}: {r.get('why', '')}")
                    for t, r in broke]
                pictures = ", ".join(
                    f"{{ file = {quoted(r['picture'])}, shows = {quoted(f'{name}, on {t}: ' + r['result'])} }}"
                    for t, r in broke if "picture" in r)
                lines += [f"title = {quoted(name)}", 'severity = ""',
                          f"on = {listed(t for t, _ in broke)}", 'seen = ""', 'expected = ""',
                          f"steps = {listed(names[:n + 1])}"]
                lines += [f"pictures = [{pictures}]"] if pictures else []
            # Told even where it broke elsewhere, or the page would claim more than was tried.
            rest = [(t, r["result"] + ", its page not looked over" * ("away" in r)) for t, r in results if r["result"] != BROKEN and not (r["result"] == FLAWED and "fault" in r)]
            for result in dict.fromkeys(result for _, result in rest):
                lines += ["", "[[checked]]", f"what = {quoted(name)}",
                          f"on = {listed(t for t, r in rest if r == result)}", f"result = {quoted(result)}"]
        for c in columns:
            if "left" in c:
                lines += ["", "[[checked]]", 'what = "The end of the walk"', f"on = {listed([c['target']])}",
                          f"result = {quoted('may have left something running: ' + '; '.join(c['left']))}"]
    except OSError as e:
        raise SessionError(f"{out / 'results.json'}: {e.strerror}") from None
    except (ValueError, KeyError, TypeError, IndexError, AttributeError):
        raise SessionError(f"{out / 'results.json'} isn't a walk's") from None
    return "\n".join(lines) + "\n"


def main(argv):
    p = Parser(prog="shotbox findings", description="Check what was found, and "
               "make one page of it: docs/findings.md.",
               epilog="Exits 0 if written, 2 if the file is wrong.")
    p.add_argument("file", type=Path, nargs="?", metavar="FILE.toml")
    p.add_argument("--out", type=Path, metavar="DIR", help="a new or empty folder")
    p.add_argument("--draft", type=Path, metavar="WALK_OUT",
                   help="print a file to fill in, from a walk's folder")
    a = p.parse_args(argv)
    if bool(a.file) != bool(a.out) or bool(a.file) == bool(a.draft):
        p.error("give FILE.toml and --out DIR, or --draft WALK_OUT")
    try:
        if a.draft:
            sys.stdout.write(draft(a.draft))
            return 0
        report, pictures = read(a.file)
        fresh(a.out)
        for name, data in pictures.items():
            (a.out / name).write_bytes(data)
        (a.out / "results.json").write_text(json.dumps(report, indent=2) + "\n")
        (a.out / "index.html").write_text(html(report), encoding="utf-8")
    except (SessionError, OSError) as e:
        sys.stderr.write("".join(f"shotbox: {line}\n" for line in str(e).split("\n")))
        return 2
    print(f"{counts(report.get('finding', []))}\n{a.out / 'index.html'}")
    return 0
