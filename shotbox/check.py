"""One report of what `a11y lint`, `a11y contrast` and `a11y tabwalk
--visible` find wrong in a window: `shotbox check`."""

import json
import re
import sys

from . import color
from .a11y import Node, ignored, placed, unseen, walk_end
from .screen import SessionError
from .xtest import XError

CHECKS = ("name", "contrast", "focus")


def known(path):
    """The problems the file at `path` says are known: (check, regex,
    why) each, from lines `CHECK: RE` under the comment that says why."""
    out, why, under = [], [], False
    try:
        with open(path, encoding="utf-8") as f:
            lines = f.read().splitlines()
    except (OSError, UnicodeDecodeError) as e:
        raise SessionError(f"can't read {path}: {getattr(e, 'strerror', None) or e}") from None
    for i, line in enumerate(map(str.strip, lines), 1):
        if not line:
            why = []
        elif line.startswith("#"):
            why = [*([] if under else why), line.lstrip("# ")]
        else:
            what, colon, regex = (s.strip() for s in line.partition(":"))
            if what not in CHECKS or not colon or not regex:
                raise SessionError(f"{path}:{i}: not `CHECK: REGEX`, with a CHECK of "
                                   f"{', '.join(CHECKS)}: {line}")
            if not any(why):
                raise SessionError(f"{path}:{i}: no reason: say why in a # comment over it")
            try:
                re.compile(regex)
            except re.error as e:
                raise SessionError(f"{path}:{i}: {regex!r} isn't a regex: {e}") from None
            out.append((what, regex, " ".join(filter(None, why))))
        under = bool(line) and not line.startswith("#")
    return out


def check(screen, window, skip=(), knowns=(), edges=None, key="Tab", most=100, timeout=10,
          more="--max"):
    """What Screen.check() returns. Each check is a process of its own, so
    one that hangs or fails leaves what the others found."""
    if set(skip) >= set(CHECKS):
        raise SessionError("nothing to check: all of it's skipped")
    screen.wait_window(window, timeout)
    # Only one is raised, to be measured and walked.
    titles = [json.dumps(w[1], ensure_ascii=False) for w in screen.backend.shown(screen.env, window)]
    if len(titles) > 1:
        raise SessionError(f"{len(titles)} windows match {window!r}, and check takes one: {', '.join(titles)}")
    problems, notes, unchecked = [], [], {}
    counts = dict.fromkeys(("not measured", "changing", "behind a dialog", "not reached"), 0)
    rest = {"timeout": 90 + timeout}

    def ask(name, *args, **kw):
        got, why = screen._a11y_partial(*args, f"--window={window}", f"--timeout={timeout:g}", **kw)
        if why:
            # Its programs can say things on stderr too.
            said = [line for line in why.splitlines() if line.startswith("shotbox: ")]
            unchecked[name] = (said or why.splitlines())[-1].removeprefix("shotbox: ")
        return got

    def found(name, n, what):
        problems.append(Node({**(n or {}), "check": name, "problem": what}))

    if "name" not in skip:
        for n in ask("name", "lint", **rest) or []:
            found("name", n, n["problem"])
    if "contrast" not in skip:
        got = ask("contrast", "contrast", "--passes", *([f"--edges={edges:g}"] if edges else []), **rest)
        for n in got["problems"] if got else []:
            found("contrast", n, n["problem"])
        if got:
            notes += [Node({**n, "check": "contrast"}) for n in got["notes"] + got["behind"]]
            counts["changing"] = sum("range" in n for n in got["notes"])
            counts["not measured"] = len(got["notes"]) - counts["changing"]
            counts["behind a dialog"] = len(got["behind"])
            if not (got["problems"] or got["passes"] or counts["changing"]):
                unchecked.setdefault("contrast", "nothing measured")
    walk = None
    if "focus" not in skip:
        # Last, as it moves the focus, and what's focused is drawn otherwise.
        try:
            screen.focus_window(window)
            walk = ask("focus", "tabwalk", "--visible", f"--key={key}", f"--max={most}",
                       timeout=90 + timeout + most * 5)
        except (SessionError, XError) as e:   # it has closed
            unchecked["focus"] = str(e)
    if walk:
        end, stops = walk["end"], {}
        for n in map(Node, walk["focus"]):
            seen = stops.get(n.path)
            stops[n.path] = seen if seen and unseen(seen) or n.get("changed") is None and seen else n
        for n in filter(unseen, stops.values()):
            found("focus", n, f"focus not shown: {n.changed} pixels changed, {n.needed} needed")
        said = walk_end(key, most, [Node(n) for n in walk["focus"]], end, walk["unreached"],
                        began=walk["began"] and Node(walk["began"]), more=more)
        blind = sum(n.get("changed") is None for n in stops.values())
        counts["not measured"] += blind
        counts["not reached"] = len(walk["unreached"])
        if end in ("unfocused", "max"):
            unchecked["focus"] = said
        elif end != "cycle":
            found("focus", walk["focus"][-1] if walk["focus"] else walk["began"], said)
        # The one thing in a window that takes the focus never loses it, so
        # nothing changes to measure.
        elif len(stops) > 1 and blind == len(stops):
            unchecked["focus"] = "nothing measured"

    tests = [(name, regex, why, ignored([regex])) for name, regex, why in knowns]
    used, fails, let = set(), [], []
    for n in problems:
        hits = [t for t in tests if t[0] == n["check"] and (
            t[3](n, n.problem) if "path" in n else re.search(t[1], n.problem))]
        used.update(t[:2] for t in hits)
        if hits:
            let.append(Node({**n, "why_known": hits[0][2]}))
        else:
            fails.append(n)
    return {"problems": fails, "known": let, "notes": notes, "unchecked": unchecked,
            "skipped": [c for c in CHECKS if c in skip], "counts": counts,
            "unused": [f"{name}: {regex}" for name, regex, _ in knowns
                       if (name, regex) not in used and name not in skip and name not in unchecked]}


def status(got):
    return 2 if got["unchecked"] else int(bool(got["problems"]))


def lines(got, out=sys.stdout):
    """`got`, a line each: the verdict, each problem, and what else there was."""
    problems, unchecked = got["problems"], got["unchecked"]
    each = [f"{n} {c}" for c in CHECKS if (n := sum(p["check"] == c for p in problems))]
    verdict = (f"{len(problems)} problem{'s' * (len(problems) != 1)}: {', '.join(each)}" if problems
               else "" if unchecked else "ok")
    yield "; ".join(filter(None, [verdict, unchecked and "not checked: " + ", ".join(unchecked)]))
    for c, why in unchecked.items():
        yield f"{c:<9} not checked: {why}"
    for n in problems:
        where = n.line(bounds=True) + ": " if "path" in n else ""
        yield f"{n['check']:<9} {color.paint(out, where, 'dim') if where else ''}{n.problem}{placed(n)}"
    rest = [f"{n} {what}" for what, n in [*got["counts"].items(), ("known", len(got["known"]))] if n]
    rest += [f"{len(got['unused'])} in --known matched nothing"] if got["unused"] else []
    rest += [f"{', '.join(got['skipped'])} skipped"] if got["skipped"] else []
    if rest:
        yield ", ".join(rest)


def dumped(got):
    return json.dumps({**got, "status": status(got)})
