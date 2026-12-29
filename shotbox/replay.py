"""A finding's steps taken again: on the version it was found on, to show that
they find it, and on a new one, to say whether it's fixed. docs/replay.md."""

import contextlib
import functools
import hashlib
import json
import os
import re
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
from .walk import (LOOKS, NOT_YET, PLACES, SCRIPT, WITHIN, Broken, Leased, Secrets, Touched, because, brief, do, guarded,
                   heard, leased, look, named, picture, plain, safe)
from .walk import moved as strayed
from .webdriver import LOOPBACK, Refused, Silent

FIXED, STILL, UNSURE = "fixed", "still there", "couldn't tell"
WORST = STILL, UNSURE, FIXED
RIGHT, WRONG, NEITHER, BOTH, WAVERED, BROKE = "right", "wrong", "neither", "both", "wavered", "broke"
WHY = {NEITHER: "neither the fault nor what was expected is on the page",
       BOTH: "both the fault and what was expected are on the page: the looks don't tell them apart",
       WAVERED: "the fault was on the page after the last step, and then what was expected"}
NO_SIGN = "what was expected was there before the last step, and nothing shows that the step did anything"
ADD = "Give the step a `see` of what it changes on either version"
NOT_TRIED = "not tried there, or not to the end"
MEANWHILE = "its steps, what they use, its proof or the target changed meanwhile"
SHOWN, MOST = 3, 12     # how often the fault has to show for a proof, and in how many tries
REST_S = 1      # how long a page is to be the same before the last step
HOLD_S = 3      # how long, at least, what's expected is watched for a fault that comes after it
ALIKE = 3       # tries in a row that couldn't tell, for one reason, after which more wouldn't either
WAIT_S = 10     # for another program that has the database
ACTS = {"tap", "type", "press", "act"}
LOOKED = {"sideways": "sideways scrolling", "cut": "words cut off", "covered": "covered controls"}
OURS = 0x73627270   # "sbrp"
VERSION = 1
SCHEMA = f"""
CREATE TABLE run (             -- one command
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('prove', 'replay')),
  site TEXT NOT NULL,
  build TEXT NOT NULL
);
CREATE TABLE sitting (         -- the tries of one finding on one target, one after the other
  id INTEGER PRIMARY KEY,
  run INTEGER NOT NULL REFERENCES run,
  finding TEXT NOT NULL,
  target TEXT NOT NULL,
  made_of TEXT NOT NULL,        -- fingerprint()
  began TEXT NOT NULL,
  ended TEXT                    -- NULL if it was cut short: its tries prove nothing, but what they saw was seen
);
CREATE TABLE picture (sha256 TEXT PRIMARY KEY, png BLOB NOT NULL);
CREATE TABLE try (             -- a Try, as it was; what it comes to is worked out
  id INTEGER PRIMARY KEY,
  sitting INTEGER NOT NULL REFERENCES sitting,
  sights TEXT NOT NULL,
  acted INTEGER NOT NULL,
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
    acted: bool = False     # whether the page changed as only the last step makes it, whatever became of the looks
    broke: str = ""         # why it couldn't go on
    note: str = ""          # what the looks' checks found, or why they couldn't
    changed: bool = False   # whether what it's made of did, meanwhile
    browser: str = ""
    picture: str = None

    def early(self, what):
        return any(ms < 0 and (right if what == RIGHT else wrong) for ms, right, wrong in self.sights)

    def fault_ms(self):
        """When the fault was first there after the last step, whatever came then, or None. What was there right before
        it is the old page's for as long as it stays, and the fault only if it never goes."""
        old = [wrong for ms, _, wrong in self.sights if ms < 0][-1:] == [True]
        after = [(ms, wrong) for ms, _, wrong in self.sights if ms >= 0]
        for ms, wrong in after:
            if wrong and not old:
                return ms
            old = old and wrong
        return after[0][0] if old and after and not self.broke else None

    def saw(self):
        after = [(right, wrong) for ms, right, wrong in self.sights if ms >= 0]
        told, fault = [one for one in after if any(one)], self.fault_ms() is not None
        if fault and told[-1] == (False, True):
            return WRONG
        if self.broke:
            return BROKE
        if not told or not any(after[-1]):
            return NEITHER
        return BOTH if all(after[-1]) else WAVERED if fault else RIGHT if after[-1][0] else NEITHER

    def clean(self):
        """Whether it went to its end, unchanged, and came to one or the other."""
        return not self.broke and not self.changed and self.saw() in (RIGHT, WRONG)

    def why(self):
        """Why it couldn't tell."""
        return self.broke or ": ".join(filter(None, [self.went() or WHY[self.saw()], self.note]))

    def went(self):
        """Of what was expected and didn't stay, for how long it was there."""
        came = [(ms, right) for ms, right, _ in self.sights if ms >= 0]
        turns = [ms for (_, was), (ms, right) in zip([(0, False), *came], came) if was != right]
        if self.saw() == NEITHER and turns:
            return f"what was expected went away after {(turns[-1] - turns[-2]) / 1000:.1f} s: look for something that stays"
        return ""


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


def unsigned(t):
    """Whether nothing in this try shows that the last step did anything: what was expected was there before it."""
    return t.early(RIGHT) and not t.acted


def remark(proven_by):
    """What to know of a proof beside that it's one."""
    shown = [t for t in proven_by if t.saw() == WRONG]
    if any(unsigned(t) for t in shown):
        return f". But {NO_SIGN}: a version where it does nothing would look as good as a mended one. {ADD}"
    if any(t.early(WRONG) for t in shown):
        return ". The fault was on the page before the last step already, as it is where that step should mend it and doesn't. If it would be there without that step, leave the step out"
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
    signs = all(t.acted for t in proven_by if t.saw() == WRONG)

    def doubt(t):
        """Of what kind, and in words, which can differ by the time that something took."""
        if t.saw() != RIGHT:
            return t.broke or t.saw() + t.went()[:1], t.why()
        return (NO_SIGN, f"{NO_SIGN}. {ADD}, and prove it again") if t.early(RIGHT) and not (t.acted and signs) else ("", "")
    kinds, why = zip(*map(doubt, tries)) if tries else ((), ())
    alike = len(tries) >= ALIKE and kinds[-1] and len({*kinds[-ALIKE:]}) == 1
    if len(tries) < needed(len(proven_by)) and not alike:
        return None
    if any(kinds):
        first = next(n for n, kind in enumerate(kinds) if kind)
        return UNSURE, f"in {kinds.count(kinds[first])} of {len(tries)} tries: {why[first]}"
    if seen_here:
        return UNSURE, "all went right, but the fault was seen on this very build before. If that was for looks that have been mended since, give this version another --build"
    return FIXED, f"it showed in {SHOWN} of {len(proven_by)} tries before, and in none of {len(tries)} now"


# The page

NO_CSS = "try { document.createDocumentFragment().querySelector(arguments[0]); return false; } catch { return true; }"
# What a person could see of the page, if they scroll: not what's off it, or cut off by a box it's in.
DRAWN = SCRIPT + r"""
const view = document.documentElement, ports = new Map();
const up = (e) => e.assignedSlot || e.parentElement || e.getRootNode().host, style = (e) => getComputedStyle(e);
const both = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const some = ([left, top, right, bottom]) => right - left > 1 && bottom - top > 1;
const box = (r) => [r.left, r.top, r.right, r.bottom];
const stuck = (s) => /hidden|clip/.test(s), rolls = (s) => /auto|scroll/.test(s);
/* Where what's in a box can be drawn. */
const port = (e) => {
    if (!ports.has(e)) ports.set(e, port_(e));
    return ports.get(e);
};
const port_ = (e) => {
    // A body scrolls by itself where the root has an overflow of its own; else the window has the body's.
    if (!e || e === view || e === document.body && style(view).overflowX === 'visible') {
        const [x, y] = ['overflowX', 'overflowY'].map((o) => [view, document.body].map((b) => b ? style(b)[o] : 'visible').find((v) => v !== 'visible'));
        const back = style(view).direction === 'rtl';
        return [stuck(x) ? 0 : back ? -Infinity : -scrollX, stuck(y) ? 0 : -scrollY, stuck(x) || back ? innerWidth : Infinity, stuck(y) ? innerHeight : Infinity];
    }
    const s = style(e), around = place(e), b = box(e.getBoundingClientRect());
    if (/^(inline|contents)$/.test(s.display)) return around;
    const on = both(around, b), x = rolls(s.overflowX), y = rolls(s.overflowY), back = s.direction === 'rtl';
    if (x || y) {
        if (!some(on)) return [0, 0, 0, 0];
        return [x ? back ? -Infinity : b[0] - e.scrollLeft : on[0], y ? b[1] - e.scrollTop : on[1], x ? Infinity : on[2], y ? Infinity : on[3]];
    }
    return [stuck(s.overflowX) ? on[0] : around[0], stuck(s.overflowY) ? on[1] : around[1], stuck(s.overflowX) ? on[2] : around[2], stuck(s.overflowY) ? on[3] : around[3]];
};
/* Whether what's fixed or absolute in it goes by it. */
const holds = (s) => [s.transform, s.translate, s.rotate, s.scale, s.perspective, s.filter, s.backdropFilter].some((v) => v && v !== 'none')
    || /transform|translate|rotate|scale|perspective|filter/.test(s.willChange) || /paint|layout|strict|content/.test(s.contain) || s.contentVisibility === 'auto';
/* And where the box itself can. */
const place = (e) => {
    const at = style(e).position;
    let in_ = up(e);
    while (/fixed|absolute/.test(at) && in_ && !holds(style(in_)) && (at === 'fixed' || style(in_).position === 'static')) in_ = up(in_);
    return at === 'fixed' && !in_ ? [0, 0, innerWidth, innerHeight] : port(in_);
};
const shown = (e) => {
    if (style(e).visibility !== 'visible') return false;
    while (e && style(e).display === 'contents') e = up(e);
    return !!e && e.checkVisibility({ checkOpacity: true });
};
"""
# Block by block, a line each, as innerText has them, but for what's side by side in a flex or a grid. With an
# argument that's true, what's drawn where nobody gets to is in it too.
TEXT = DRAWN + r"""
const range = document.createRange(), reached = (at, r) => some(arguments[0] ? box(r) : both(at, box(r)));
/* Where its words are: a padding around them isn't. */
const inked = (n) => {
    const texts = document.createTreeWalker(n, NodeFilter.SHOW_TEXT), rects = [];
    for (let t = n.nodeType === 3 ? n : texts.nextNode(); t; t = texts.nextNode()) {
        range.selectNodeContents(t);
        if (t.data.trim()) rects.push(...range.getClientRects());
    }
    const [left, top, right, bottom] = ['left', 'top', 'right', 'bottom'].map((k, i) => Math[i < 2 ? 'min' : 'max'](...rects.map((r) => r[k])));
    return { left, top, right, bottom };
};
/* What's between two that are read as one line, `a` first, or undefined. */
const between = (a, b, s) => {
    const [p, q] = [a, b].map(inked), gap = s.direction === 'rtl' ? p.left - q.right : q.left - p.right, em = parseFloat(s.fontSize);
    if (Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > Math.min(p.bottom - p.top, q.bottom - q.top) / 2 && gap >= -1 && gap < em) return gap < em / 10 ? '' : ' ';
};
const together = (nodes, s) => {
    if (!/flex|grid/.test(s.display)) return nodes.map(read).join('');
    const lines = [];
    let last, was = '';
    for (const n of nodes) {
        const one = read(n).trim();
        if (!one) continue;
        const near = last && !/\n/.test(was + one), after = near ? between(last, n, s) : undefined, before = near ? between(n, last, s) : undefined;
        lines.push(after !== undefined ? lines.pop() + after + one : before !== undefined ? one + before + lines.pop() : one);
        [last, was] = [n, one];
    }
    return lines.join('\n');
};
const read = (n) => {
    if (n.nodeType === 3) {
        const e = n.parentElement || n.getRootNode().host, pre = /^(pre|break)/.test(style(e).whiteSpace);
        if (!n.data.trim()) return pre ? n.data : ' ';
        range.selectNodeContents(n);
        const at = port(e), all_ = [...range.getClientRects()];
        if (!shown(e) || !all_.some((r) => reached(at, r))) return '';
        const cut = !arguments[0] && all_.some((r) => both(at, box(r)).some((edge, i) => Math.abs(edge - box(r)[i]) > 1));
        const data = !cut ? n.data : n.data.replace(/\S+/g, (word, from) => {
            range.setStart(n, from);
            range.setEnd(n, from + word.length);
            const rects = [...range.getClientRects()].map(box), sum = (boxes) => boxes.reduce((all_, [l, t, r, b]) => all_ + Math.max(0, r - l) * Math.max(0, b - t), 0);
            return sum(rects.map((r) => both(at, r))) >= sum(rects) / 2 ? word : '';
        });
        return pre ? data : data.replace(/\s+/g, ' ');
    }
    if (n.nodeType !== 1) return '';
    if (n.localName === 'br') return '\n';
    if (n.localName === 'select' && !n.multiple && n.size < 2)
        return shown(n) && reached(place(n), n.getBoundingClientRect()) ? `\n${n.selectedOptions[0]?.label || ''}\n` : '';
    const in_ = n.shadowRoot || n, slotted = n.localName === 'slot' ? n.assignedNodes() : [];
    const folded = n.localName === 'details' && !n.open;
    const text = together(folded ? [...n.children].filter((c) => c.localName === 'summary').slice(0, 1) : [...slotted.length ? slotted : in_.childNodes], style(n));
    return /^(inline|contents|ruby)/.test(style(n).display) ? text : `\n${text}\n`;
};
return document.body ? read(document.body) : '';
"""
PICKED = DRAWN + "return all(document).some((e) => e.matches(arguments[0]) && shown(e) && some(arguments[1] ? box(e.getBoundingClientRect()) : both(place(e), box(e.getBoundingClientRect()))));"
# What a page can't change by itself: the window, and whether a keyboard is over it, which is more than a scrollbar.
SHAPE = "return [innerWidth, innerHeight, innerHeight - visualViewport.height * visualViewport.scale > 60];"
UNSPACED = ("CJK", "IDEOGRAPHIC", "HIRAGANA", "KATAKANA", "HALFWIDTH KATAKANA", "THAI", "LAO", "KHMER", "MYANMAR", "TIBETAN")


def flat(text):
    """As it's compared: without case, spacing, or what isn't seen, such as a soft hyphen."""
    text = "".join(c for c in unicodedata.normalize("NFC", text) if unicodedata.category(c) != "Cf")
    return " ".join(text.split()).lower()


def goes_on(before, words, after):
    """Whether these words are part of longer ones: "saved" in "unsaved", "5" in "3.5", "-5" or "12:05". Not in a script
    without spaces, where nothing would say."""
    def letter(c):
        return bool(c) and (c.isalnum() or c == "_" or unicodedata.category(c)[0] == "M") and not unicodedata.name(c, "").startswith(UNSPACED)

    def beside(edge, near, far):
        return letter(edge) and (letter(near) or near != "" and near in "-\u2212'\u2019.," and letter(far))
    return bool(beside(words[0], before[-1:], before[-2:-1]) or beside(words[-1], after[:1], after[1:2])
                or re.match(r"[^\w\s]?\d", words) and re.search(r"[-\u2212\u2013.,]$|\d[:/]$", before)
                or re.search(r"\d$", words) and re.match(r"[-\u2212\u2013:/]\d", after)
                # 1 234
                or re.match(r"\d{3}(?!\d)", words) and re.search(r"\d $", before)
                or re.search(r"(?<!\d)\d{1,3}$", words) and re.match(r" \d{3}(?!\d)", after))


def says(lines, words, whole):
    """Whether one of the lines has these words, not as part of longer ones if they're to be `whole`."""
    words = flat(words)
    return any(not whole or not goes_on(line[:at], words, line[at + len(words):])
               for line in lines for at in range(len(line)) if line.startswith(words, at))


def selectors(tables):
    for table in tables:
        for key, value in table.items():
            if key in ("in", "mark", "still"):
                yield value
            yield from (at["css"] for at in each(value) if isinstance(at, dict) and "css" in at)


def shows(is_there, look, fault, right):
    """Whether the page is as this look says. A check that can't be made says neither yes nor no. Where it's in
    doubt whether words are there, that speaks against `right` and for `wrong`. So of what's `gone`, where it's
    `right`, nothing is drawn at all, not even where nobody gets to."""
    return (all(is_there(at, right) for at in each(look["see"]))
            and not any(is_there(at, not right, right) for at in each(look.get("gone", [])))
            and ("has" not in look or fault(look["has"]) is True)
            and ("no" not in look or fault(look["no"]) is False))


def saw(browser, right, wrong, fault, hid=None):
    """The page's words, and whether it's as one of `right` says, and of `wrong`. `hid` gets what isn't gone, though
    nobody sees it."""
    hid = {} if hid is None else hid
    hid.clear()
    try:
        text = browser.run(TEXT)
        lines = [flat(line) for line in text.split("\n")]

        def is_drawn(at):
            if isinstance(at, dict):
                return browser.run(PICKED, at["css"], True)
            all_ = [flat(line) for line in browser.run(TEXT, True).split("\n")]
            return says(all_, at, False) or says([" ".join(filter(None, all_))], at, True)

        def is_there(at, whole, drawn=False):
            there = browser.run(PICKED, at["css"], False) if isinstance(at, dict) else says(lines, at, whole)
            if there or not drawn or not is_drawn(at):
                return there
            hid["gone"] = f"{at['css'] if isinstance(at, dict) else repr(at)} isn't gone: it's out of sight, or across blocks"
            return True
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


def faults(browser, checks, moved, acted=True):
    """Asks for one of findings.FAULTS: whether the page has it, or None where that can't be told. What the console
    said before the last step `acted` isn't of it."""
    noise, unsure, seen = [], {}, {"moved": moved}

    def fault(name):
        if name == "moved":
            return bool(moved)
        try:
            found, why = heard(browser, checks) if name == "console" else LOOKS[LOOKED[name]](browser, checks)
        except Broken as e:
            found, why = [], str(e)
        if name == "console":       # told once each
            noise.extend(found if acted else [])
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


def met(browser, step):
    """Whether what the step waits for is so already, or it waits for nothing."""
    try:
        for what, there in (("see", True), ("gone", False)):
            if what in step:
                look(browser, step[what], there, 0)
    except Broken:
        return False
    except Refused as e:
        if e.code not in NOT_YET:
            raise
    return True


def steps_of(browser, case, site, secrets, folder, hold, word):
    """Take the steps and write down what the page shows, as a Try without its browser."""
    steps, right, wrong = (named(what, word) for what in (case.steps, case.right, case.wrong))
    asked = {look.get(key) for look in right + wrong for key in ("has", "no")}
    *parts, last = [(n, part) for n, step in enumerate(steps, 1) for part in (parted(step) if n == len(steps) else [step])]
    glances, moved, was, hid = [], [], {}, {}
    before, *_ = faults(browser, case.checks, [], False)
    fault, unsure, seen = faults(browser, case.checks, moved)

    def follow(still, end=False):
        """Where what's to be still is now, and whether it rests there. It has moved if it isn't where it was; it may
        be gone only at the end, as a list can be drawn anew."""
        try:
            at = {name: where for name, *where in browser.run(PLACES, still)}
        except Refused as e:
            if e.code not in NOT_YET:
                raise
            return False      # a page on its way to another
        rests, was["at"] = at == was.get("at"), at
        if rests and at and not moved and (end or was["marks"].keys() <= at.keys()):
            moved.extend(strayed(was["marks"], at))
        return rests

    def stilled(still):
        end = time.monotonic() + within
        time.sleep(0.2)     # since the last look: two at once would see it rest
        while not follow(still, True):
            if time.monotonic() > end:
                raise Broken(f"{still} never came to rest in {within} s")
            time.sleep(0.2)
        if not was["at"]:
            raise Broken(f"nothing on the page is {still} any more")
        glance(True)

    def glance(acted):
        if "moved" in asked:
            still = last[1]["still"]
            if still in browser.marks:
                was["marks"] = browser.marks[still]
            if was.get("taken"):
                follow(still)
        shown = saw(browser, right, wrong, fault if acted else before, hid)
        if not acted:
            was.update(met=met(browser, last[1]), shape=browser.run(SHAPE))
        if not glances or glances[-1][1:] != (acted, *shown[1:]):
            glances.append((time.monotonic(), acted, *shown[1:]))
        return shown

    def ended(broke="", acted=False):
        zero = next((at for at, acted, *_ in glances if acted), time.monotonic())
        sights = [[round((at - zero) * 1000) if acted else min(-1, round((at - zero) * 1000)), *what] for at, acted, *what in glances]
        found = [f for look in wrong if "has" in look for f in seen.get(look["has"], [])]
        return Try(sights, acted, broke, "; ".join(dict.fromkeys(found or [*unsure.values(), *hid.values()])))

    def taken(part, *glance):
        found = do(browser, site, part, secrets, folder, 0, *glance)
        if found and not (glance and "moved" in asked):     # else it's looked at below, for longer
            raise Broken(found[0])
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
        if parts and "go" not in part:      # what another page showed says nothing of the one it opens
            rest(glance)
        if "console" in asked:      # what it said before isn't of this step
            heard(browser, case.checks)
        was["shape"] = browser.run(SHAPE)
        taken(part, glance)
        where, within = "after the last step", part.get("within", WITHIN)
        was["taken"] = True
        settle(glance, within, within if hold is None else hold)
        if case.look:
            return ended(f"for a person to say: {case.look}")
        if "moved" in asked:
            stilled(part["still"])
        # A step that only scrolls breaks if nothing moved.
        return ended("", was.get("met") is False or "scroll" in part and not ACTS & {*part} or "act" in part and browser.run(SHAPE) != was["shape"])
    except Exception as e:
        return ended(f"{where}: {because(e)}")


def take(got, case, site, secrets, folder, hold, left):
    """One try, in a browser of its own, and a picture of how it ended, or None."""
    with guarded(left) as guard:
        try:
            browser = (Touched if "touch" in got["actions"] else Leased)(got, guard)
        except (Refused, Silent) as e:
            raise SessionError(f"its browser didn't start: {brief(because(e), secrets)}") from None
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
        self.path = path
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
                raise SessionError(f"{path} isn't this shotbox's: " + (f"it's of version {version}, not {VERSION}. Move it away, and prove the findings again" if ours == OURS else "it's empty, or something else made it"))
            if (said := self.ask("PRAGMA quick_check")[0][0]) != "ok":
                raise SessionError(f"{path} is damaged: {said}")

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

    def sit(self, run, case, target, made_of):
        return self.new("sitting", run=run, finding=case.id, target=target, made_of=made_of, began=now())

    def end(self, sitting):
        self.ask("UPDATE sitting SET ended = ? WHERE id = ?", now(), sitting)

    def add(self, sitting, tried, png):
        """The try as it's kept, and its picture first, which means nothing without it."""
        tried = tried._replace(picture=hashlib.sha256(png).hexdigest() if png else None)
        if png:
            self.ask("INSERT OR IGNORE INTO picture VALUES (?, ?)", tried.picture, png)
        self.new("try", **tried._asdict() | {"sitting": sitting, "sights": json.dumps(tried.sights), "at": now()})
        return tried

    def tries(self, sitting):
        return [Try(json.loads(sights), bool(acted), broke, note, bool(changed), *more) for sights, acted, broke, note, changed, *more in self.ask(
            "SELECT sights, acted, broke, note, changed, browser, picture FROM try WHERE sitting = ? ORDER BY id", sitting)]

    def proofs(self, case, target):
        """The sittings that were to prove it there and weren't cut short, the newest first: each with its build and what it's of."""
        return self.ask("SELECT sitting.id, build, made_of FROM sitting JOIN run ON run.id = run WHERE kind = 'prove' AND finding = ? AND target = ? AND ended IS NOT NULL ORDER BY sitting.id DESC",
                        case.id, target)

    def seen(self, case, target, build):
        """Whether any try so far saw the fault there on this build, by whatever steps, and whatever came of it."""
        return any(Try(json.loads(sights), broke=broke).fault_ms() is not None for sights, broke in self.ask(
            "SELECT sights, broke FROM try JOIN sitting ON sitting.id = sitting JOIN run ON run.id = run WHERE finding = ? AND target = ? AND build = ?", case.id, target, build))

    def picture(self, tries):
        """Of how one of these ended, best one that didn't go right: its bytes and its hash, or None."""
        shas = [t.picture for t in sorted(tries, key=lambda t: t.saw() != RIGHT) if t.picture]
        return self.ask("SELECT png, sha256 FROM picture WHERE sha256 = ?", shas[-1])[0] if shas else None

    def about(self, sitting):
        return dict(zip(("build", "began"), self.ask("SELECT build, began FROM sitting JOIN run ON run.id = run WHERE sitting.id = ?", sitting)[0]))


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


# The command

def files_of(steps, folder):
    """What the steps' commands name: with another basket.sh, they're other steps."""
    for word in sorted({w for s in steps for k in ("before", "after") for w in s.get(k, [])}):
        file = folder / word
        with contextlib.suppress(ValueError):       # no name for a file
            if file.is_file():
                yield f"the file {word}", hashlib.sha256(file.read_bytes()).hexdigest()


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
    """Of all that a try of it there is made of, a hash of each."""
    made_of = {key: value for key, value in case._asdict().items() if value and key not in ("id", "on", "told", "files")} | {"target": targets.config().get(target)}
    return json.dumps({key: hashlib.sha256(json.dumps(value, sort_keys=True, default=str).encode()).hexdigest()[:32] for key, value in made_of.items()} | dict(case.files), sort_keys=True)


def as_it_is(path, case, target):
    """The fingerprint again, from the disk; None if it can't be told."""
    with contextlib.suppress(SessionError, OSError):
        return fingerprint(cases(path, [case.id])[1][0], target)


class Plan(NamedTuple):
    """How a finding is tried on a target."""
    enough: object      # of the tries so far: something, once it takes no more
    hold: float         # as settle() takes it, or None for all of `within`
    by: int = None      # the proof's sitting that both are from


def plan(a, kept, case, target):
    if case.look:
        return Plan(lambda tries: tries, None)
    if not a.prove:
        sitting, by = proof_of(kept, case, target, fingerprint(case, target))
        return Plan(functools.partial(answer, by, seen_here=kept.seen(case, target, a.build)), max([HOLD_S, *(2 * t.fault_ms() / 1000 for t in by if t.saw() == WRONG)]), sitting)
    return Plan(proof, None)      # all of `within`, as how long the fault takes to show is what this finds out


def sit(a, kept, run, case, target, how, secrets, left):
    """The sitting in which this run tried it there until its tries were enough, and what it's of."""
    made_of = fingerprint(case, target)
    with leased(target, a.site, left, []) as got:
        sitting, tries = kept.sit(run, case, target, made_of), []
        while not how.enough(tries):
            tried, png = take(got, case, a.site, secrets, a.file.resolve().parent, how.hold, left)
            if tried.saw() in {t.saw() for t in tries if t.picture}:
                png = None      # one of each is enough
            tries.append(kept.add(sitting, tried._replace(changed=as_it_is(a.file, case, target) != made_of), png))
    kept.end(sitting)
    return sitting, made_of


def go(a, kept, found, secrets, left, sat):
    """Fill `sat` with each finding's sitting on each target."""
    # As ctrl-C would. A lease puts its own there, which exits.
    for number in signal.SIGTERM, signal.SIGHUP:
        signal.signal(number, signal.default_int_handler)
    run = kept.new("run", kind="prove" if a.prove else "replay", site=a.site, build=a.build)
    for target in a.on:
        for case in (c for c in found if target in c.on):
            how = plan(a, kept, case, target)
            if not how.enough([]):      # else there's nothing that a try could say
                sat[case.id, target] = *sit(a, kept, run, case, target, how, secrets, left[target]), how.by


def proof_of(kept, case, target, made_of):
    """The last sitting that proved it there, on whatever build, and its tries; or the last that didn't, if none did, or if that
    one was on the same build and nothing broke in it."""
    others = []
    for sitting, build, of in kept.proofs(case, target):
        if of != made_of:
            continue
        tries = kept.tries(sitting)
        if (proof(tries) or [False])[0]:
            return next(((s, theirs) for s, on, theirs in others if on == build and all(t.clean() for t in theirs)), (sitting, tries))
        others.append((sitting, build, tries))
    return (others[0][0], others[0][2]) if others else (None, [])


def since(kept, case, target, made_of):
    """What changed since it was last proven there, or nothing if it never was."""
    called = {"steps": "its steps or `ready`", "right": "`right`", "wrong": "`wrong`", "checks": "`checks`", "look": "`look`", "target": "the target's config"}
    now = json.loads(made_of or "{}")
    for sitting, build, of in kept.proofs(case, target):
        if (proof(kept.tries(sitting)) or [False])[0]:
            then = json.loads(of)
            return f". They were by build {build}, and since then this changed: " + ", ".join(called.get(key, key) for key in sorted(now.keys() | then.keys()) if now.get(key) != then.get(key))
    return ""


def tries_of(a, kept, case, target, sat):
    """Of this command's sitting, if it tried it there to the end."""
    if (case.id, target) not in sat:
        return []
    sitting, made_of, by = sat[case.id, target]
    same = made_of == as_it_is(a.file, case, target) and (a.prove or case.look or by == proof_of(kept, case, target, made_of)[0])
    return kept.tries(sitting) + ([] if same else [Try([], changed=True)])


def told(line):
    print(plain(str(line)), flush=True)


def proven(a, kept, found, without, sat):
    """Say how each finding stands, and the exit status."""
    stands = []
    for case in found:
        for target in case.on:
            tries = tries_of(a, kept, case, target, sat)
            good, why = proof(tries) or (None, NOT_TRIED)
            stands.append(1 if good is False and all(t.clean() for t in tries) else 0 if good else 2)
            why += remark(tries) if good else ""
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
            made_of = as_it_is(a.file, case, target)
            before, by = proof_of(kept, case, target, made_of)
            (after, *_), tries = sat.get((case.id, target), (None,)), tries_of(a, kept, case, target, sat)
            if case.look:
                got = (UNSURE, MEANWHILE if any(t.changed for t in tries) else tries[-1].why()) if tries else None
            else:
                got = answer(by, tries, kept.seen(case, target, a.build))
            what, why = got or (UNSURE, NOT_TRIED)
            said.append({"target": target, "answer": what, "why": why + ("" if by else since(kept, case, target, made_of))} | {
                when: {"build": kept.about(sitting)["build"], "began": kept.about(sitting)["began"], "browser": some[-1].browser, "tries": len(some), "showed": sum(t.saw() == WRONG for t in some), "picture": kept.picture(some)}
                for when, sitting in (("before", before), ("now", after)) if sitting for some in [kept.tries(sitting)]})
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
        rows = [("Seen", f["seen"]), ("Expected", f["expected"]), ("Steps", "; ".join(f["steps"])), *([("To judge", replay_["look"])] if "look" in replay_ else []),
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
    a.site = a.site.rstrip("/")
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
    os.environ["SHOTBOX_SITE"] = a.site      # for what the steps' commands make there
    kept = Kept(a.file.with_suffix(".replay.db"), a.prove)
    if a.out:
        fresh(a.out)
    left, sat = {target: {} for target in a.on}, {}
    wrong = None
    try:
        go(a, kept, found, secrets, left, sat)
    except (SessionError, KeyboardInterrupt, SystemExit) as e:
        wrong = str(e) if isinstance(e, SessionError) else "stopped"
    notes = [safe(said, secrets) for said in [wrong, *(line for one in left.values() for line in one.get("left", []))] if said]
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
        sys.stderr.write("".join(f"shotbox: {line}\n" for line in safe(said, secrets).split("\n")))
        return 2
