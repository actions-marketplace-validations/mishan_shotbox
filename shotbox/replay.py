"""A finding's steps taken again: on the version it was found on, to show that
they find it, and on a new one, to say whether it's fixed. docs/replay.md."""

import contextlib
import functools
import hashlib
import json
import os
import secrets as tokens
import signal
import sqlite3
import sys
import tempfile
import time
import unicodedata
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
from .walk import (CHOSEN, LOOKS, NOT_YET, SCRIPT, WITHIN, Broken, Leased, Secrets, Touched, because, brief, do, guarded,
                   heard, leased, named, picture, plain)
from .webdriver import LOOPBACK, Refused, Silent

FIXED, STILL, UNSURE = "fixed", "still there", "couldn't tell"
WORST = STILL, UNSURE, FIXED
RIGHT, WRONG, NEITHER, BOTH, WAVERED, BROKE = "right", "wrong", "neither", "both", "wavered", "broke"
WHY = {NEITHER: "neither the fault nor what was expected is on the page",
       BOTH: "both the fault and what was expected are on the page: the looks don't tell them apart",
       WAVERED: "the fault was on the page after the last step, and then what was expected"}
MEANWHILE = "its steps, what they use or the target changed meanwhile"
SHOWN, MOST = 3, 12     # how often the fault has to show for a proof, and in how many tries
REST_S = 1      # how long a page is to be the same before the last step
HOLD_S = 3      # how long, at least, what's expected is watched for a fault that comes after it
STARTS = 3
ALIKE = 3       # tries in a row that couldn't tell, for one reason, after which more wouldn't either
WAIT_S = 10     # for another program that has the database
LENT_S = 7200   # as leased() asks
ACTS = {"tap", "type", "press", "act"}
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
  ended TEXT                    -- NULL if it was cut short: its tries prove nothing, but what they saw was seen
);
CREATE TABLE picture (sha256 TEXT PRIMARY KEY, png BLOB NOT NULL);
CREATE TABLE try (             -- a Try, as it was; what it comes to is worked out
  id INTEGER PRIMARY KEY,
  sitting INTEGER NOT NULL REFERENCES sitting,
  sights TEXT NOT NULL,
  broke TEXT NOT NULL,
  note TEXT NOT NULL,
  changed INTEGER NOT NULL,
  browser TEXT NOT NULL,
  picture TEXT REFERENCES picture,
  at TEXT NOT NULL
);
PRAGMA application_id = {OURS};
PRAGMA user_version = {VERSION};
"""


class Try(NamedTuple):
    # [ms after the last step was taken, or below 0 before it was, whether `right`
    # is there, whether `wrong` is], each time that this was new.
    sights: list
    broke: str = ""         # why it couldn't go on
    note: str = ""          # what the looks' checks found, or why they couldn't
    changed: bool = False   # whether what it's made of did, meanwhile
    browser: str = ""
    picture: str = None

    def early(self, what):
        return any(ms < 0 and (right if what == RIGHT else wrong) for ms, right, wrong in self.sights)

    def fault_ms(self):
        """When the fault was first there after the last step, whatever came then, or None."""
        return next((ms for ms, _, wrong in self.sights if ms >= 0 and wrong), None)

    def saw(self):
        after = [(right, wrong) for ms, right, wrong in self.sights if ms >= 0]
        told = [one for one in after if any(one)]
        # What was there already, and went, may be the page from before the step.
        if told and told[-1] == (False, True) and (not self.early(WRONG) or after[-1] == told[-1] and not self.broke):
            return WRONG
        if self.broke:
            return BROKE
        if not told or not any(after[-1]):
            return NEITHER
        return BOTH if all(after[-1]) else RIGHT if self.fault_ms() is None else WAVERED

    def clean(self):
        """Whether it went to its end, unchanged, and came to one or the other."""
        return not self.broke and not self.changed and self.saw() in (RIGHT, WRONG)

    def why(self):
        """Why it couldn't tell."""
        return self.broke or ": ".join(filter(None, [WHY[self.saw()], self.note]))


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
        if not t.clean():
            return False, MEANWHILE if t.changed else t.why()
    shown = [t for t in tries if t.saw() == WRONG]
    so = f"the fault showed in {len(shown)} of {len(tries)} tries"
    if len(shown) >= SHOWN:
        return True, so + next((f": {t.note}" for t in shown if t.note), "")
    if SHOWN - len(shown) > MOST - len(tries):
        return False, f"{so}, too seldom to tell a fix by, and what was expected in the rest"
    return None


def remark(proven_by):
    """What to know of a proof beside that it's one."""
    if any(t.early(WRONG) for t in proven_by):
        return ". When it was proven the fault was on the page before the last step: if it doesn't take that step, leave it out"
    return ""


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
    shown = sum(t.saw() == WRONG for t in tries)
    if any(t.changed for t in tries):
        return UNSURE, MEANWHILE + (", and the fault showed" if shown else "")
    if shown:
        return STILL, f"the fault showed in {'the only try' if len(tries) == 1 else f'{shown} of {len(tries)} tries'}"
    early = "" if any(t.early(RIGHT) for t in proven_by if t.saw() == WRONG) else (
        "what was expected was there before the last step, and wasn't when the steps were proven")
    doubts = [t.why() if t.saw() != RIGHT else early if t.early(RIGHT) else "" for t in tries]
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
# Block by block, a line each. Of a page that isn't drawn, innerText is all it's made of, its scripts too.
TEXT = SCRIPT + r"""
const shown = all(document).filter((e) => e.shadowRoot).flatMap((e) => [...e.shadowRoot.children]).filter(seen);
const body = [document.body].filter((e) => e && (e.checkVisibility() || getComputedStyle(e).display === 'contents'));
return [...body, ...shown].map((e) => e.innerText).join('\n');
"""
UNSPACED = ("CJK", "IDEOGRAPHIC", "HIRAGANA", "KATAKANA", "HALFWIDTH KATAKANA", "THAI", "LAO", "KHMER", "MYANMAR", "TIBETAN")


def flat(text):
    """As it's compared: without case, spacing, or what isn't seen, such as a soft hyphen."""
    text = "".join(c for c in unicodedata.normalize("NFC", text) if unicodedata.category(c) != "Cf")
    return " ".join(text.split()).lower()


def goes_on(edge, near, far):
    """Whether a word that ends in `edge` goes on in what's beside it, `near` and then `far`: "un" before "saved",
    "3." before "5", "-" before "1". Not in a script without spaces, where nothing would say."""
    def letter(c):
        return bool(c) and (c.isalnum() or c == "_" or unicodedata.category(c)[0] == "M") and not unicodedata.name(c, "").startswith(UNSPACED)
    if not letter(edge) or not near:
        return False
    return letter(near) or near in "-\u2212'\u2019.," and letter(far) or near in "-\u2212" and edge.isdigit()


def says(lines, words, whole):
    """Whether one of the lines has these words, not as part of longer ones if they're to be `whole`."""
    words = flat(words)
    for line in lines:
        for at in (n for n in range(len(line)) if line.startswith(words, n)):
            before, after = line[:at][::-1], line[at + len(words):]
            if not whole or not (goes_on(words[0], before[:1], before[1:2]) or goes_on(words[-1], after[:1], after[1:2])):
                return True
    return False


def selectors(tables):
    for table in tables:
        for key, value in table.items():
            if key in ("in", "mark", "still"):
                yield value
            yield from (at["css"] for at in each(value) if isinstance(at, dict) and "css" in at)


def shows(is_there, look, fault, right):
    """Whether the page is as this look says. A check that can't be made says neither yes nor no. Where it's in
    doubt whether words are there, that speaks against `right` and for `wrong`."""
    return (all(is_there(at, right) for at in each(look["see"]))
            and not any(is_there(at, not right) for at in each(look.get("gone", [])))
            and ("has" not in look or fault(look["has"]) is True)
            and ("no" not in look or fault(look["no"]) is False))


def saw(browser, right, wrong, fault):
    """The page's words, and whether it's as one of `right` says, and of `wrong`."""
    try:
        text = browser.run(TEXT)
        lines = [flat(line) for line in text.replace("\t", "\n").split("\n")]

        def is_there(at, whole):
            return bool(browser.run(CHOSEN, at["css"], True, None)) if isinstance(at, dict) else says(lines, at, whole)
        return text, any(shows(is_there, look, fault, True) for look in right), any(shows(is_there, look, fault, False) for look in wrong)
    except Refused as e:
        if e.code not in NOT_YET:
            raise
        return "", False, False      # a page on its way to another


def rest(glance):
    """Watch until the page has been the same for a while, or never is: what it does by itself isn't the last step's."""
    start, was = time.monotonic(), None
    while True:
        now, at = glance(False), time.monotonic()
        if now != was:
            was, since = now, at
        if at - since >= REST_S or at - start >= WITHIN:
            return
        time.sleep(0.2)


def settle(glance, within, hold):
    """Watch until `right` alone has been there for `hold` seconds, as a fault may follow, or else `within` is over."""
    start, since = time.monotonic(), None
    while True:
        (_, right, wrong), at = glance(True), time.monotonic()
        since = None if wrong or not right else at if since is None else since
        if at - start >= within if since is None else at - since >= hold:
            return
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
        if found:
            seen[name] = found
        return bool(found)
    return fault, unsure, seen


def parted(step):
    """The last step, and before it on its own what isn't its doing: a command, a page that opens."""
    first = {key: step[key] for key in ("before", "go", "ready") if key in step}
    if not {*first} - {"ready"} or not ACTS & {*step}:
        return [step]
    return [{"name": step["name"], "within": step.get("within", WITHIN), **first}, {k: v for k, v in step.items() if k not in first}]


def steps_of(browser, case, site, secrets, folder, hold, word):
    """Take the steps and write down what the page shows, as a Try without its browser."""
    steps, right, wrong = (named(what, word) for what in (case.steps, case.right, case.wrong))
    asked = {look.get(key) for look in right + wrong for key in ("has", "no")}
    *parts, last = [(n, part) for n, step in enumerate(steps, 1) for part in (parted(step) if n == len(steps) else [step])]
    glances, moved = [], []
    before, *_ = faults(browser, case.checks, [])
    fault, unsure, seen = faults(browser, case.checks, moved)

    def glance(acted):
        shown = saw(browser, right, wrong, fault if acted else before)
        if not glances or glances[-1][1:] != (acted, *shown[1:]):
            glances.append((time.monotonic(), acted, *shown[1:]))
        return shown

    def ended(broke=""):
        zero = next((at for at, acted, *_ in glances if acted), time.monotonic())
        sights = [[round((at - zero) * 1000) if acted else min(-1, round((at - zero) * 1000)), *what] for at, acted, *what in glances]
        found = [f for look in wrong if "has" in look for f in seen.get(look["has"], [])]
        return Try(sights, broke, "; ".join(dict.fromkeys(found or unsure.values())))

    def taken(part, *glance):
        moved.extend(do(browser, site, part, secrets, folder, 0, *glance))
        if moved and not (glance and "moved" in asked):
            raise Broken(moved[0])
    where = "before the first step"
    try:
        for css in {*selectors(steps + right + wrong)}:
            if browser.run(NO_CSS, css):
                raise Broken(f"{css} isn't a CSS selector")
        if "console" in asked:
            browser.listen()
        for n, part in parts:
            where = f'step {n}, "{part["name"]}"'
            taken(part)
        n, part = last
        where = f'step {n}, "{part["name"]}"'
        if parts:
            rest(glance)
        if "console" in asked:      # what it said before isn't of this step
            heard(browser, case.checks)
        taken(part, glance)
        if case.look:
            return ended(f"for a person to say: {case.look}")
        where, within = "after the last step", part.get("within", WITHIN)
        settle(glance, within, within if hold is None else hold)
        return ended()
    except Exception as e:
        return ended(f"{where}: {because(e)}")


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
            png, note = None, tried.note
            with tempfile.TemporaryDirectory() as scratch:
                file = Path(scratch) / "page.png"
                try:
                    picture(browser, secrets, file)
                    png = file.read_bytes()
                except Exception as e:
                    note = "; ".join(filter(None, [note, f"no picture: {because(e)}"]))
            # The same reason is to be the same in each try.
            broke, note = (brief(said.replace(word, "{run}"), secrets) for said in (tried.broke, note))
            return tried._replace(broke=broke, note=note, browser=plain(browser.name)), png
        finally:
            with contextlib.suppress(Refused, Silent):
                browser.quit()


# What's kept

class Kept:
    """The tries, in a file beside the findings. Answers are worked out from
    them each time, and aren't in it."""

    def __init__(self, path, make):
        self.path, self.made = path, set()      # the sittings that are this command's
        if not path.exists():
            if not make:
                raise SessionError(f"there's no {path}: nothing has been proven yet, which is what --prove does")
            self.make()
        try:
            path.chmod(0o600)
        except OSError as e:
            raise SessionError(f"{path}: {e.strerror}") from None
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

    def sit(self, run, case, target, made_of):
        sitting = self.new("sitting", run=run, finding=case.id, target=target, hash=made_of, began=now())
        self.made.add(sitting)
        return sitting

    def add(self, sitting, tried, png):
        """The try as it's kept, and its picture first, which means nothing without it."""
        tried = tried._replace(picture=hashlib.sha256(png).hexdigest() if png else None)
        if png:
            self.ask("INSERT OR IGNORE INTO picture VALUES (?, ?)", tried.picture, png)
        self.new("try", **tried._asdict() | {"sitting": sitting, "sights": json.dumps(tried.sights), "at": now()})
        return tried

    def tries(self, sitting):
        return [Try(json.loads(sights), broke, note, bool(changed), *more) for sights, broke, note, changed, *more in self.ask(
            "SELECT sights, broke, note, changed, browser, picture FROM try WHERE sitting = ? ORDER BY id", sitting)]

    def whole(self, case, target, made_of, **of):
        """The sittings of these that weren't cut short, the newest first, each with its build, in runs that are what `of` says."""
        return self.ask("SELECT sitting.id, build FROM sitting JOIN run ON run.id = run WHERE finding = ? AND target = ? AND hash = ? AND sitting.ended IS NOT NULL"
                        + "".join(f" AND run.{name} = ?" for name in of) + " ORDER BY sitting.id DESC", case.id, target, made_of, *of.values())

    def about(self, sitting):
        return dict(zip(("build", "began", "hash"), self.ask("SELECT build, sitting.began, hash FROM sitting JOIN run ON run.id = run WHERE sitting.id = ?", sitting)[0]))

    def seen(self, case, target, build):
        """Whether any try so far saw the fault there on this build, by whatever steps, and whatever came of it."""
        return any(Try(json.loads(sights)).fault_ms() is not None for sights, in self.ask(
            "SELECT sights FROM try JOIN sitting ON sitting.id = sitting JOIN run ON run.id = run WHERE finding = ? AND target = ? AND build = ?", case.id, target, build))

    def picture(self, tries):
        """Of how one of these ended, best one that didn't go right: its bytes and its hash, or None."""
        shas = [t.picture for t in sorted(tries, key=lambda t: t.saw() != RIGHT) if t.picture]
        return self.ask("SELECT png, sha256 FROM picture WHERE sha256 = ?", shas[-1])[0] if shas else None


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
    made_of = {key: value for key, value in case._asdict().items() if value and key not in ("id", "on", "told")} | {"target": targets.config().get(target)}
    return hashlib.sha256(json.dumps(made_of, sort_keys=True, default=str).encode()).hexdigest()


def as_it_is(path, case, target):
    """The fingerprint again, from the disk; None if it can't be told."""
    with contextlib.suppress(SessionError, OSError):
        return fingerprint(cases(path, [case.id])[1][0], target)


class Plan(NamedTuple):
    """How a finding is tried on a target."""
    enough: object      # of the tries so far: something, once it takes no more
    hold: float         # as settle() takes it, or None for all of `within`
    most: int           # tries


def plan(a, kept, case, target):
    if case.look:
        return Plan(lambda tries: tries, None, 1)
    if not a.prove:
        by = proof_of(kept, case, target, fingerprint(case, target))[1]
        return Plan(functools.partial(answer, by, seen_here=kept.seen(case, target, a.build)),
                    max([HOLD_S, *(2 * t.fault_ms() / 1000 for t in by if t.saw() == WRONG)]), needed(max(SHOWN, len(by))))
    return Plan(proof, None, MOST)      # all of `within`, as how long the fault takes to show is what this finds out


def in_time(case, how):
    """Refuse what the target's lease would end amid."""
    longest = how.most * (REST_S + sum(s.get("within", WITHIN) for s in case.steps) + (how.hold or case.steps[-1].get("within", WITHIN)))
    if longest > LENT_S:
        raise SessionError(f"{case.id}: {how.most} tries of its steps can take {longest / 3600:.1f} h, and a target is lent for {LENT_S // 3600}: give them less `within`")


def sit(a, kept, run, case, target, how, secrets, left):
    """The sitting in which this run tried it there until its tries were enough, or None. One that was cut short isn't gone on with."""
    made_of = fingerprint(case, target)
    for done, _ in kept.whole(case, target, made_of, id=run):
        return done
    if how.enough([]):      # there's nothing that a try could say
        return None
    with leased(target, a.site, left) as got:
        sitting, tries = kept.sit(run, case, target, made_of), []
        while not how.enough(tries):
            for start in range(1, STARTS + 1):
                try:
                    tried, png = take(got, case, a.site, secrets, a.file.resolve().parent, how.hold, left)
                    break
                except NoStart as e:
                    if start == STARTS:
                        raise SessionError(f"its browser didn't start, {STARTS} times over: {e}") from None
            if tried.saw() in {t.saw() for t in tries if t.picture}:
                png = None      # one of each is enough
            tries.append(kept.add(sitting, tried._replace(changed=as_it_is(a.file, case, target) != made_of), png))
    kept.end("sitting", sitting)
    return sitting


def go(a, kept, found, secrets, left, sat):
    """Fill `sat` with each finding's sitting on each target."""
    # As ctrl-C would. A lease puts its own there, which exits.
    for number in signal.SIGTERM, signal.SIGHUP:
        signal.signal(number, signal.default_int_handler)
    plans = [(case, target, plan(a, kept, case, target)) for target in a.on for case in found if target in case.on]
    for case, _, how in plans:
        in_time(case, how)
    run = kept.run("prove" if a.prove else "replay", a.site, a.build)
    for case, target, how in plans:
        sat[case.id, target] = sit(a, kept, run, case, target, how, secrets, left[target])
    kept.end("run", run)


def proof_of(kept, case, target, made_of):
    """The last sitting that proved it there, on whatever build, and its tries; or the last that didn't, if none did, or if that
    one was on the same build and nothing broke in it."""
    others = []
    for sitting, build in kept.whole(case, target, made_of, kind="prove"):
        tries = kept.tries(sitting)
        if (proof(tries) or [False])[0]:
            return next(((s, theirs) for s, on, theirs in others if on == build and all(t.clean() for t in theirs)), (sitting, tries))
        others.append((sitting, build, tries))
    return (others[0][0], others[0][2]) if others else (None, [])


def tries_of(a, kept, kind, case, target, sat):
    """The sitting that counts, this command's own, or for a target it wasn't given the last on the same build; and its tries."""
    made_of = as_it_is(a.file, case, target)
    sitting = sat.get((case.id, target)) if target in a.on else next((s for s, _ in kept.whole(case, target, made_of, kind=kind, site=a.site, build=a.build)), None)
    if not sitting:
        return None, []
    return sitting, kept.tries(sitting) + ([] if kept.about(sitting)["hash"] == made_of else [Try([], changed=True)])


def told(line):
    print(plain(str(line)), flush=True)


def when(kept, sitting):
    """Said of tries that an earlier command made."""
    return f" (tried {kept.about(sitting)['began']})" if sitting and sitting not in kept.made else ""


def proven(a, kept, found, without, sat):
    """Say how each finding stands, and the exit status."""
    stands = []
    for case in found:
        for target in case.on:
            sitting, tries = tries_of(a, kept, "prove", case, target, sat)
            good, why = proof(tries) or (None, "not tried there, or not to the end")
            stands.append(1 if good is False and all(t.clean() for t in tries) else 0 if good else 2)
            why += when(kept, sitting) + (remark(tries) if good else "")
            if not good:
                other, by = proof_of(kept, case, target, as_it_is(a.file, case, target))
                if (proof(by) or [False])[0]:
                    why += f". It stays proven by build {kept.about(other)['build']}"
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
                got = (UNSURE, tries[-1].why()) if tries else None
            else:
                got = answer(by, tries, kept.seen(case, target, a.build))
            what, why = got or (UNSURE, "not tried there, or not to the end")
            said.append({"target": target, "answer": what, "why": why + when(kept, after) + remark(by)} | {
                when: {"build": kept.about(sitting)["build"], "began": kept.about(sitting)["began"], "browser": some[-1].browser, "tries": len(some), "showed": sum(t.saw() == WRONG for t in some), "picture": kept.picture(some)}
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
    if there.scheme not in ("http", "https") or not there.hostname or "@" in there.netloc or there.path.strip("/") or there.query or there.fragment:
        raise SessionError("--site is an address, http:// or https://, with no user in it, and nothing after the host and port: a step's `go` says the path")
    if there.hostname not in LOOPBACK and not a.not_local:
        raise SessionError(f"{there.hostname} isn't this machine. Each finding's steps are taken up to {MOST if a.prove else needed(MOST)} times, and what they buy, send or delete "
                           "there is really bought, sent or deleted each time. With --not-local that's fine")
    if a.prove and a.out:
        raise SessionError("--out is for the answers, and --prove gives none")
    a.build = a.build.strip()
    if not a.build:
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
    except (SessionError, KeyboardInterrupt, SystemExit) as e:
        wrong = str(e) if isinstance(e, SessionError) else "stopped"
    notes = [plain(secrets.clean(plain(said))) for said in [wrong, *(line for one in left.values() for line in one.get("left", []))] if said]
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
        sys.stderr.write("".join(f"shotbox: {line}\n" for line in plain(secrets.clean(plain(said))).split("\n")))
        return 2
