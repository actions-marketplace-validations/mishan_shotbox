"""A finding's steps taken again: on the version it was found on, to show that
they find it, and on a new one, to say whether it's fixed. docs/replay.md."""

import contextlib
import functools
import hashlib
import json
import os
import secrets as tokens
import sqlite3
import sys
import tempfile
import time
from html import escape
from math import comb
from pathlib import Path
from typing import NamedTuple
from urllib.parse import urlsplit

from . import findings, targets
from .findings import each
from .options import Parser
from .page import STYLE, fresh, shell
from .session import SessionError
from .walk import (LOOKS, NOT_YET, WITHIN, Broken, Leased, Secrets, Touched, because, brief, do, guarded, heard,
                   is_there, leased, named, picture, until)
from .webdriver import LOOPBACK, Refused, Silent

FIXED, STILL, UNSURE = "fixed", "still there", "couldn't tell"
WORST = STILL, UNSURE, FIXED
RIGHT, WRONG, NEITHER, BOTH, BROKE, CHANGED = "right", "wrong", "neither", "both", "broke", "changed"
MEANWHILE = "its steps, what they use or the target changed meanwhile"
SHOWN, MOST = 3, 12     # how often the fault has to show for a proof, and in how many tries
HOLD_S = 1
STARTS = 3
ALIKE = 3       # tries in a row that couldn't tell, for one reason, after which more wouldn't either
WAIT_S = 10     # for another program that has the database
LOOKED = {"sideways": "sideways scrolling", "cut": "words cut off", "covered": "covered controls"}
OURS = 0x73627270   # "sbrp"
VERSION = 1
SCHEMA = f"""
CREATE TABLE run (             -- one command
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('prove', 'replay')),
  site TEXT NOT NULL,
  build TEXT NOT NULL,
  began TEXT NOT NULL,
  ended TEXT                    -- NULL while it goes on, or if it was cut short
);
CREATE TABLE sitting (         -- the tries of one finding on one target, one after the other
  id INTEGER PRIMARY KEY,
  run INTEGER NOT NULL REFERENCES run,
  finding TEXT NOT NULL,
  target TEXT NOT NULL,
  hash TEXT NOT NULL,           -- fingerprint()
  began TEXT NOT NULL,
  ended TEXT                    -- NULL if it was cut short: its tries count for nothing
);
CREATE TABLE picture (sha256 TEXT PRIMARY KEY, png BLOB NOT NULL);
CREATE TABLE try (
  id INTEGER PRIMARY KEY,
  sitting INTEGER NOT NULL REFERENCES sitting,
  saw TEXT NOT NULL CHECK (saw IN ('right', 'wrong', 'neither', 'both', 'broke', 'changed')),
  early INTEGER NOT NULL,       -- whether `right` was there before the last step
  took_ms INTEGER NOT NULL,     -- from the last step until the page showed that
  why TEXT NOT NULL,
  browser TEXT NOT NULL,
  picture TEXT REFERENCES picture,
  at TEXT NOT NULL
);
PRAGMA application_id = {OURS};
PRAGMA user_version = {VERSION};
"""


class Try(NamedTuple):
    saw: str
    early: bool = False
    took_ms: int = 0
    why: str = ""
    browser: str = ""


class Case(NamedTuple):
    """A finding, as a replay needs it."""
    id: str
    on: list
    told: dict      # as it's written, for the page
    look: str       # what a person is to say, where there's no right and wrong
    steps: list
    right: list
    wrong: list
    checks: dict
    files: list     # what the steps' commands name, by their hashes


def proof(tries):
    """Whether these tries prove that the steps find the fault, and why not;
    or None while it takes more of them."""
    for t in tries:
        if t.saw not in (RIGHT, WRONG):
            return False, t.why
    shown = sum(t.saw == WRONG for t in tries)
    if shown >= SHOWN:
        return True, f"the fault showed in {shown} of {len(tries)} tries" + next((f": {t.why}" for t in tries if t.saw == WRONG and t.why), "")
    if SHOWN - shown > MOST - len(tries):
        return False, f"the fault showed in {shown} of {len(tries)} tries, too seldom to tell a fix by"
    return None


def needed(tries):
    """How many have to go right once the fault showed in SHOWN of so many: the
    fewest for which, had nothing changed, all it showed in would be among the
    first by chance 1 time in 20 or less."""
    more = 1
    while comb(tries, SHOWN) * 20 > comb(tries + more, SHOWN):
        more += 1
    return more


def answer(proven_by, tries, seen_here):
    """What these tries say of the finding, and why; or None while it takes more
    of them. `seen_here`: another sitting saw the fault on this very build."""
    good = proof(proven_by)
    if not good or not good[0]:
        return UNSURE, "its steps aren't proven there" + (f": {good[1]}" if good else "")
    if changed := [t.why for t in tries if t.saw == CHANGED]:
        return UNSURE, changed[0]
    shown = sum(t.saw == WRONG for t in tries)
    if shown:
        return STILL, f"the fault showed in {'the only try' if len(tries) == 1 else f'{shown} of {len(tries)} tries'}"
    early = "what was expected was there before the last step, and wasn't when the steps were proven"
    if all(t.early for t in proven_by if t.saw == WRONG):
        early = ""
    doubts = [t.why if t.saw != RIGHT else early if t.early else "" for t in tries]
    alike = len(tries) >= ALIKE and doubts[-1] and len({*doubts[-ALIKE:]}) == 1
    if len(tries) < needed(len(proven_by)) and not alike:
        return None
    if doubt := next(filter(None, doubts), ""):
        return UNSURE, f"{doubt}, in {doubts.count(doubt)} of {len(tries)} tries"
    if seen_here:
        return UNSURE, "all went right, but the fault was seen on this very build before"
    return FIXED, f"it showed in {SHOWN} of {len(proven_by)} tries before, and in none of {len(tries)} now"


# The page

NO_CSS = "try { document.createDocumentFragment().querySelector(arguments[0]); return false; } catch { return true; }"


def selectors(tables):
    for table in tables:
        for key, value in table.items():
            if key in ("in", "mark", "still"):
                yield value
            yield from (at["css"] for at in each(value) if isinstance(at, dict) and "css" in at)


def shows(browser, look, fault):
    """Whether the page is as this look says. A check that can't be made says neither yes nor no."""
    return (all(is_there(browser, at) for at in each(look["see"]))
            and not any(is_there(browser, at) for at in each(look.get("gone", [])))
            and ("has" not in look or fault(look["has"]) is True)
            and ("no" not in look or fault(look["no"]) is False))


def saw(browser, right, wrong, fault):
    try:
        found = tuple(any(shows(browser, look, fault) for look in side) for side in (right, wrong))
    except Refused as e:
        if e.code not in NOT_YET:
            raise
        return NEITHER      # a page on its way to another
    return {(True, False): RIGHT, (False, True): WRONG, (True, True): BOTH}.get(found, NEITHER)


def settle(look, within, hold):
    """What the page comes to, and how long it took to: right once it has been
    for `hold` seconds, as a fault may follow; else what it is when `within` is over."""
    start = time.monotonic()
    was = since = None
    while True:
        now, at = look(), time.monotonic()
        if now != was:
            was, since = now, at
        if at - since >= hold if now == RIGHT else at - start >= within:
            return now, since - start
        time.sleep(0.2)


def faults(browser, checks, moved):
    """Asks for one of findings.FAULTS: whether the page has it, or None where that can't be told."""
    noise, unsure, seen = [], {}, {"moved": moved}

    def fault(name):
        if name == "moved":
            return bool(moved)
        try:
            found, why = heard(browser, checks) if name == "console" else LOOKS[LOOKED[name]](browser, checks)
        except Broken as e:
            found, why = [], str(e)
        if name == "console":       # told once each
            noise.extend(found)
            found = noise
        unsure.pop(name, None)
        if not found and why:
            unsure[name] = f"{name} couldn't be told: {why}"
            return None
        seen[name] = found
        return bool(found)
    return fault, unsure, seen


def steps_of(browser, case, site, secrets, folder, hold, word):
    """Take the steps and say what came of them, as a Try without its browser."""
    last = len(case.steps)
    steps, right, wrong = (named(what, word) for what in (case.steps, case.right, case.wrong))
    asked = {look.get(key) for look in right + wrong for key in ("has", "no")}
    early, moved = False, []
    try:
        for css in {*selectors(steps + right + wrong)}:
            if browser.run(NO_CSS, css):
                raise Broken(f"{css} isn't a CSS selector")
    except Exception as e:
        return Try(BROKE, why=f"before the first step: {because(e)}")
    if "console" in asked:
        browser.listen()
    before, *_ = faults(browser, case.checks, [])
    fault, unsure, seen = faults(browser, case.checks, moved)
    for n, step in enumerate(steps, 1):
        try:
            if n == last:
                early = until(WITHIN, lambda: any(shows(browser, look, before) for look in right))
                if "console" in asked:      # what it said before isn't of this step
                    heard(browser, case.checks)
            moved += do(browser, site, step, secrets, folder, 0)
            if moved and not (n == last and "moved" in asked):
                raise Broken(moved[0])
        except Exception as e:
            return Try(BROKE, early, 0, f'step {n}, "{step["name"]}": {because(e)}')
    if case.look:
        return Try(NEITHER, early, 0, f"for a person to say: {case.look}")
    within = steps[-1].get("within", WITHIN)
    try:
        found, took = settle(lambda: saw(browser, right, wrong, fault), within, hold(within))
    except Exception as e:
        return Try(BROKE, early, 0, f"after the last step: {because(e)}")
    why = {NEITHER: "neither the fault nor what was expected is on the page",
           BOTH: "both the fault and what was expected are on the page: the looks don't tell them apart"}.get(found, "")
    more = unsure.values() if found == NEITHER else [f for look in wrong if "has" in look for f in seen.get(look["has"], [])] if found == WRONG else []
    return Try(found, early, round(took * 1000), "; ".join(filter(None, [why, *dict.fromkeys(more)])))


class NoStart(Exception):
    pass


def take(got, case, site, secrets, folder, hold, left):
    """One try, in a browser of its own, and a picture of how it ended, or None."""
    with guarded(left) as guard:
        try:
            browser = (Touched if "touch" in got["actions"] else Leased)(got, guard)
        except (Refused, Silent) as e:
            raise NoStart(brief(because(e), secrets)) from None
        try:
            word = tokens.token_hex(4)
            tried = steps_of(browser, case, site, secrets, folder, hold, word)
            png, why = None, tried.why.replace(word, "{run}")       # the same reason is the same in each try
            with tempfile.TemporaryDirectory() as scratch:
                file = Path(scratch) / "page.png"
                try:
                    picture(browser, secrets, file)
                    png = file.read_bytes()
                except Exception as e:
                    why = "; ".join(filter(None, [why, f"no picture: {because(e)}"]))
            return tried._replace(why=brief(why, secrets), browser=browser.name), png
        finally:
            with contextlib.suppress(Refused, Silent):
                browser.quit()


# What's kept

class Kept:
    """The tries, in a file beside the findings. Answers are worked out from
    them each time, and aren't in it."""

    def __init__(self, path, make):
        self.path = path
        if not path.exists():
            if not make:
                raise SessionError(f"there's no {path}: nothing has been proven yet, which is what --prove does")
            self.make()
        with self.told():
            self.db = sqlite3.connect(path, timeout=WAIT_S, isolation_level=None)
            self.db.execute("PRAGMA foreign_keys = ON")
            self.db.execute("PRAGMA synchronous = FULL")
            ours, version = (self.ask(f"PRAGMA {what}")[0][0] for what in ("application_id", "user_version"))
            if ours != OURS or version != VERSION:
                raise SessionError(f"{path} isn't this shotbox's: " + (f"it's of version {version}, not {VERSION}" if ours == OURS else "it's empty, or something else made it"))
            if (said := self.ask("PRAGMA quick_check")[0][0]) != "ok":
                raise SessionError(f"{path} is damaged: {said}")
            if any(hashlib.sha256(png).hexdigest() != sha for sha, png in self.db.execute("SELECT * FROM picture")):
                raise SessionError(f"{path} is damaged: a picture in it has changed")

    def make(self):
        """Whole before it has its name, and for its owner alone, as pictures can show anything."""
        new = self.path.with_name(f".{self.path.name}.{tokens.token_hex(4)}")
        try:
            os.close(os.open(new, os.O_CREAT | os.O_EXCL, 0o600))
            with self.told(), contextlib.closing(sqlite3.connect(new)) as db:
                db.executescript(f"BEGIN; {SCHEMA} COMMIT;")
            with contextlib.suppress(FileExistsError):      # another was as quick
                os.link(new, self.path)
        except OSError as e:
            raise SessionError(f"{self.path}: {e.strerror}") from None
        finally:
            new.unlink(missing_ok=True)

    @contextlib.contextmanager
    def told(self):
        try:
            yield
        except sqlite3.Error as e:
            raise SessionError(f"{self.path}: {e}") from None

    def ask(self, sql, *args):
        with self.told():
            return self.db.execute(sql, args).fetchall()

    def new(self, table, **row):
        return self.ask(f"INSERT INTO {table} ({', '.join(row)}) VALUES ({', '.join('?' * len(row))}) RETURNING rowid", *row.values())[0][0]

    def run(self, kind, site, build):
        """A new one, or the last there was, if it was these and cut short."""
        for run, *was, ended in self.ask("SELECT id, kind, site, build, ended FROM run ORDER BY id DESC LIMIT 1"):
            if was == [kind, site, build] and not ended:
                return run
        return self.new("run", kind=kind, site=site, build=build, began=now())

    def end(self, table, row):
        self.ask(f"UPDATE {table} SET ended = ? WHERE id = ?", now(), row)

    def add(self, sitting, tried, png):
        """A picture is kept for the first of a sitting's tries that ended the same."""
        with self.told():
            self.db.execute("BEGIN IMMEDIATE")
            try:
                sha = None
                if png and not self.ask("SELECT 1 FROM try WHERE sitting = ? AND saw = ? AND picture IS NOT NULL", sitting, tried.saw):
                    sha = hashlib.sha256(png).hexdigest()
                    self.ask("INSERT OR IGNORE INTO picture VALUES (?, ?)", sha, png)
                self.new("try", sitting=sitting, **tried._asdict(), picture=sha, at=now())
                self.db.execute("COMMIT")
            except BaseException:
                with contextlib.suppress(sqlite3.Error):
                    self.db.execute("ROLLBACK")
                raise

    def tries(self, sitting):
        return [Try(s, bool(e), *more) for s, e, *more in self.ask("SELECT saw, early, took_ms, why, browser FROM try WHERE sitting = ? ORDER BY id", sitting)]

    def whole(self, finding, target, hash_, **of):
        """The last sitting of these that wasn't cut short, in a run that is what `of` says, or None."""
        return self.ask("SELECT max(sitting.id) FROM sitting JOIN run ON run.id = run WHERE finding = ? AND target = ? AND hash = ? AND sitting.ended IS NOT NULL"
                        + "".join(f" AND run.{name} = ?" for name in of), finding, target, hash_, *of.values())[0][0]

    def made_of(self, sitting):
        return self.ask("SELECT hash FROM sitting WHERE id = ?", sitting)[0][0]

    def seen(self, case, target, build):
        """Whether any sitting so far saw the fault there on this build, by whatever steps."""
        return bool(self.ask("SELECT 1 FROM try JOIN sitting ON sitting.id = sitting JOIN run ON run.id = run WHERE saw = 'wrong' "
                             "AND finding = ? AND target = ? AND build = ? LIMIT 1", case.id, target, build))

    def about(self, sitting):
        return dict(zip(("build", "began"), self.ask("SELECT build, sitting.began FROM sitting JOIN run ON run.id = run WHERE sitting.id = ?", sitting)[0]))

    def picture(self, sitting):
        """One of how the sitting's tries ended, or None."""
        got = self.ask("SELECT png, sha256 FROM try JOIN picture ON sha256 = picture WHERE sitting = ? ORDER BY saw = 'right', try.id DESC LIMIT 1", sitting)
        return got[0] if got else None


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


# The command

def files_of(steps, folder):
    """What the steps' commands name: with another basket.sh, they're other steps."""
    for word in sorted({w for s in steps for k in ("before", "after") for w in s.get(k, [])}):
        file = folder / word
        with contextlib.suppress(ValueError):       # no name for a file
            if file.is_file():
                yield word, hashlib.sha256(file.read_bytes()).hexdigest()


def cases(path, only):
    """The findings with steps, and those without."""
    report, _ = findings.read(path)
    whole, found, without = report.get("replay", {}), [], []
    known = {f.get("id") for f in report.get("finding", [])}
    if missing := [name for name in only if name not in known]:
        raise SessionError(f"{path}: no finding has the id {', '.join(missing)}")
    for f in report.get("finding", []):
        if only and f.get("id") not in only:
            continue
        if "replay" not in f:
            without.append(f)
            continue
        it = f["replay"]
        steps = [{**s, "ready": whole["ready"]} if "ready" in whole else s for s in it["step"]]
        found.append(Case(f["id"], f["on"], f, it.get("look"), steps, each(it.get("right", [])), each(it.get("wrong", [])), whole.get("checks", {}),
                          [*files_of(steps, path.resolve().parent)]))
    if not found:
        raise SessionError(f"{path}: none of these findings has a replay: docs/replay.md")
    return report["title"], found, without


def fingerprint(case, target):
    """Of all that a try of it there is made of."""
    made_of = [case.look, case.steps, case.right, case.wrong, case.checks, case.files, targets.config().get(target)]
    return hashlib.sha256(json.dumps(made_of, sort_keys=True, default=str).encode()).hexdigest()


def as_it_is(path, case, target):
    """The fingerprint again, from the disk; None if it can't be told."""
    with contextlib.suppress(SessionError, OSError):
        return fingerprint(cases(path, [case.id])[1][0], target)


def sit(a, kept, run, case, target, enough, hold, secrets, left):
    """The sitting in which this run tried it there until its tries were `enough`, or None. One that was cut short isn't gone on with."""
    made_of = fingerprint(case, target)
    if done := kept.whole(case.id, target, made_of, id=run):
        return done
    if enough([]):      # there's nothing that a try could say
        return None
    with leased(target, a.site, left) as got:
        sitting, tries = kept.new("sitting", run=run, finding=case.id, target=target, hash=made_of, began=now()), []
        while not enough(tries):
            for start in range(1, STARTS + 1):
                try:
                    tried, png = take(got, case, a.site, secrets, a.file.resolve().parent, hold, left)
                    break
                except NoStart as e:
                    if start == STARTS:
                        raise SessionError(f"its browser didn't start, {STARTS} times over: {e}") from None
            if as_it_is(a.file, case, target) != made_of:
                tried = tried._replace(saw=CHANGED, why=MEANWHILE)
            kept.add(sitting, tried, png)
            tries.append(tried)
    kept.end("sitting", sitting)
    return sitting


def go(a, kept, found, secrets, left, sat):
    """Fill `sat` with each finding's sitting on each target."""
    run = kept.run("prove" if a.prove else "replay", a.site, a.build)
    for target in a.on:
        for case in (c for c in found if target in c.on):
            if case.look:
                enough, hold = (lambda tries: tries or None), None
            elif a.prove:     # all of `within`, as how long the fault takes to show is what this finds out
                enough, hold = proof, lambda within: within
            else:
                by = proof_of(kept, case, target, fingerprint(case, target))[1]
                s = max([HOLD_S, *(2 * t.took_ms / 1000 for t in by if t.saw == WRONG)])
                enough, hold = functools.partial(answer, by, seen_here=kept.seen(case, target, a.build)), lambda _, s=s: s
            sat[case.id, target] = sit(a, kept, run, case, target, enough, hold, secrets, left[target])
    kept.end("run", run)


def proof_of(kept, case, target, made_of):
    """The last whole sitting that tried to prove it there, on whatever build, and its tries."""
    sitting = kept.whole(case.id, target, made_of, kind="prove")
    return sitting, kept.tries(sitting) if sitting else []


def tries_of(a, kept, kind, case, target, sat):
    """The sitting that counts, this command's own, or for a target it wasn't given the last on the same build; and its tries."""
    made_of = as_it_is(a.file, case, target)
    sitting = sat.get((case.id, target)) if target in a.on else kept.whole(case.id, target, made_of, kind=kind, site=a.site, build=a.build)
    if not sitting:
        return None, []
    return sitting, kept.tries(sitting) + ([] if kept.made_of(sitting) == made_of else [Try(CHANGED, why=MEANWHILE)])


def told(line):
    print(line, flush=True)


def proven(a, kept, found, without, sat):
    """Say how each finding stands, and the exit status."""
    stands = []
    for case in found:
        for target in case.on:
            _, tries = tries_of(a, kept, "prove", case, target, sat)
            good, why = proof(tries) or (None, "not tried there, or not to the end")
            stands.append(1 if good is False and all(t.saw in (RIGHT, WRONG) for t in tries) else 0 if good else 2)
            told(f"{'proven' if good else 'not proven'}: {case.id}, on {target}, build {a.build}: {why}")
    for f in without:
        stands.append(2)
        told(f"not proven: {f['title']}: it has no steps")
    told(f"{stands.count(0)} of {len(stands)} proven")
    return 1 if 1 in stands else 2 if 2 in stands else 0


def answers(a, kept, found, without, sat):
    """What became of each finding, the worst first, with its pictures' bytes."""
    whole = []
    for case in found:
        said = []
        for target in case.on:
            before, by = proof_of(kept, case, target, as_it_is(a.file, case, target))
            after, tries = tries_of(a, kept, "replay", case, target, sat)
            if case.look:
                got = (UNSURE, tries[-1].why) if tries else None
            else:
                got = answer(by, tries, kept.seen(case, target, a.build))
            what, why = got or (UNSURE, "not tried there, or not to the end")
            said.append({"target": target, "answer": what, "why": why} | {
                when: {**kept.about(sitting), "browser": some[-1].browser, "tries": len(some), "showed": sum(t.saw == WRONG for t in some), "picture": kept.picture(sitting)}
                for when, sitting, some in (("before", before, by), ("now", after, tries)) if sitting})
        whole.append({"answer": min((one["answer"] for one in said), key=WORST.index), "finding": case.told, "on": sorted(said, key=lambda one: WORST.index(one["answer"]))})
    whole += [{"answer": UNSURE, "finding": f, "on": [{"target": t, "answer": UNSURE, "why": "it has no steps"} for t in f["on"]]} for f in without]
    return sorted(whole, key=lambda one: WORST.index(one["answer"]))


def in_all(whole):
    had = [one["answer"] for one in whole]
    return f"{len(had)} finding{'s' * (len(had) != 1)}: " + ", ".join(f"{had.count(what)} {what}" for what in WORST if what in had)


# Its page

MORE = """body { max-width: 64rem } section { border-top: 1px solid var(--line); margin-top: 20px; padding-top: 14px } h2 { margin: 0 0 6px } h3 { margin-top: 14px }
.both { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 12px; align-items: start; margin-top: 8px } figure { margin: 0 } figure img { max-height: 32rem; margin-top: 4px }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; margin: 8px 0 } dt { color: var(--soft) } dd { margin: 0 }
"""
CLASSES = {STILL: "broken", UNSURE: "off", FIXED: "works"}


def in_words(looks):
    """What a side of a replay looks for, for a reader."""
    def places(some):
        return " and ".join(at["css"] if isinstance(at, dict) else f'"{at}"' for at in each(some))
    return "; or ".join(", ".join(filter(None, [
        places(look["see"]), "gone" in look and f"without {places(look['gone'])}",
        "has" in look and f"with a fault: {look['has']}", "no" in look and f"with no fault: {look['no']}"])) for look in looks)


def html(report):
    def mark(what):
        return f'<span class="is {CLASSES[what]}">{what}</span>'

    def figure(when, side, n):
        if not side:
            return f"<figure><figcaption>{when}: not tried</figcaption></figure>"
        caption = f"{when}: {side['build']}, {side['browser']}, {side['began'][:10]}"
        image = (f'<a href="{side["picture"]}" aria-labelledby="{n}"><img src="{side["picture"]}" alt=""></a>' if "picture" in side else "<p>There's no picture.</p>")
        return f'<figure><figcaption id="{n}"><small>{escape(caption)}</small></figcaption>{image}</figure>'

    def section(n, one):
        f, replay_ = one["finding"], one["finding"].get("replay", {})
        rows = [("Seen", f["seen"]), ("Expected", f["expected"]), ("Steps", "; ".join(f["steps"])),
                *((name, in_words(each(replay_[key]))) for name, key in (("If right", "right"), ("If wrong", "wrong")) if key in replay_)]
        return f"""<section id="{escape(f.get('id', f'f{n}'))}">
<h2>{escape(f["title"])} {mark(one["answer"])}</h2>
<dl>{"".join(f"<dt>{name}</dt><dd>{escape(what)}</dd>" for name, what in rows)}</dl>
{"".join(f'<h3>On {escape(on["target"])}: {on["answer"]}</h3><p>{escape(on["why"])}</p>' + (f'<div class="both">{figure("Before", on.get("before"), f"b{n}-{k}")}{figure("Now", on.get("now"), f"n{n}-{k}")}</div>' if "before" in on or "now" in on else "") for k, on in enumerate(one["on"]))}
</section>"""
    return shell(f'{escape(report["title"])}: {report["summary"]}', STYLE + MORE, f"""<header><h1>{report["summary"]}</h1>
<p>{escape(report["title"])}, build {escape(report["build"])}, as it was given. <small>{escape(report["site"])}, {report["date"]}</small></p>
{"".join(f"<p>{escape(note)}</p>" for note in report["notes"])}</header>
<main>
{"".join(section(n, one) for n, one in enumerate(report["findings"], 1))}
</main>""")


def write(report, out):
    """The page and the same as data, with each picture beside them once."""
    for side in (one[when] for f in report["findings"] for one in f["on"] for when in ("before", "now") if when in one):
        png, sha = side.pop("picture") or (None, None)
        if png:
            side["picture"] = f"{sha[:16]}.png"
            (out / side["picture"]).write_bytes(png)
    (out / "results.json").write_text(json.dumps(report, indent=2) + "\n")
    (out / "index.html").write_bytes(html(report).encode("utf-8", "replace"))


def run(a, secrets):
    there = urlsplit(a.site)
    if there.scheme not in ("http", "https") or not there.hostname or "@" in there.netloc or there.query or there.fragment:
        raise SessionError("--site is an address, http:// or https://, with no user in it, and no ? or #")
    if there.hostname not in LOOPBACK and not a.not_local:
        raise SessionError(f"{there.hostname} isn't this machine. Each finding's steps are taken up to {MOST if a.prove else needed(MOST)} times, and what they buy, send or delete "
                           "there is really bought, sent or deleted each time. With --not-local that's fine")
    if a.prove and a.out:
        raise SessionError("--out is for the answers, and --prove gives none")
    if not a.build.strip():
        raise SessionError("--build says what the site was built from, in words that differ for each version")
    if len({*a.on}) < len(a.on):
        raise SessionError("each target is given once")
    title, found, without = cases(a.file, a.only)
    known = targets.config()
    for target in [*a.on, *(t for c in found for t in c.on)]:
        if target not in known:
            raise SessionError(f"there's no target {target} in the config: docs/targets.md")
    for target in a.on:
        if not any(target in case.on for case in found):
            raise SessionError(f"none of these findings is on {target}: their `on` has {', '.join(sorted({t for c in found for t in c.on}))}")
    for step in (s for c in found for s in c.steps):
        if isinstance(step.get("type"), dict):
            secrets.read(step["type"]["secret"], True)
    kept = Kept(a.file.with_suffix(".replay.db"), a.prove)
    if a.out:
        fresh(a.out)
    left, sat = {target: {} for target in a.on}, {}
    wrong = None
    try:
        go(a, kept, found, secrets, left, sat)
    except (SessionError, KeyboardInterrupt) as e:
        wrong = "stopped" if isinstance(e, KeyboardInterrupt) else str(e)
    notes = [secrets.clean(said) for said in [wrong, *(line for one in left.values() for line in one.get("left", []))] if said]
    if a.prove:
        status = proven(a, kept, found, without, sat)
    else:
        whole = answers(a, kept, found, without, sat)
        for one in whole:
            for on in one["on"]:
                told(f"{on['answer']}: {one['finding'].get('id', one['finding']['title'])}, on {on['target']}, build {a.build}: {on['why']}")
        told(in_all(whole))
        status = {FIXED: 0, STILL: 1, UNSURE: 2}[whole[0]["answer"]]
        if a.out:
            write({"title": title, "summary": in_all(whole), "site": a.site, "build": a.build, "date": time.strftime("%Y-%m-%d %H:%M %Z"),
                   "notes": notes, "findings": whole}, a.out)
            told(a.out / "index.html")
    for note in notes:
        sys.stderr.write(f"shotbox: {note}\n")
    return status or (2 if notes else 0)


def main(argv):
    p = Parser(prog="shotbox replay", description="Take each finding's steps again on a new version, and say whether "
               "it's fixed, still there or couldn't be told: docs/replay.md.",
               epilog="Exits 0 if every finding is fixed, 1 if one is still there, 2 if none is and one couldn't be told. "
               "With --prove: 0 if every finding is proven, 1 if one didn't show its fault, 2 if that couldn't be told.")
    p.add_argument("file", type=Path, metavar="FILE.toml", help="findings, as `shotbox findings` takes them, with their replays")
    p.add_argument("--prove", action="store_true",
                   help="this is the version they were found on: see that the steps show the fault, without which nothing is said to be fixed")
    p.add_argument("--site", required=True, metavar="URL", help="where this version is")
    p.add_argument("--build", required=True, metavar="TEXT", help="what it was built from")
    p.add_argument("--on", action="append", required=True, metavar="TARGET", help="a target of the config's that findings are on (repeatable)")
    p.add_argument("--out", type=Path, metavar="DIR", help="a new or empty folder, for a page of the answers with pictures from before and now")
    p.add_argument("--only", action="append", default=[], metavar="ID", help="this finding alone (repeatable)")
    p.add_argument("--not-local", action="store_true", help="the site isn't on this machine, and the steps can be taken there again and again")
    secrets = Secrets()
    try:
        return run(p.parse_args(argv), secrets)
    except Exception as e:      # whatever it is: 1 would say something of the findings
        said = str(e) if isinstance(e, SessionError) else repr(e)
        sys.stderr.write("".join(f"shotbox: {line}\n" for line in secrets.clean(said).split("\n")))
        return 2
