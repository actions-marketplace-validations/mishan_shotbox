"""`shotbox walk`: one list of steps in each target's browser, and one page of
what came of it. docs/walk.md."""

import argparse
import contextlib
import fnmatch
import json
import os
import re
import secrets as tokens
import shutil
import subprocess
import sys
import tempfile
import time
from html import escape
from pathlib import Path
from urllib.parse import urljoin, urlsplit

from . import leftover, targets
from .options import Parser
from .page import STYLE, fresh, shell
from .session import SessionError
from .webdriver import ELEMENT, LOOPBACK, Browser, Refused, Silent

WORKS, FLAWED, BROKEN = "works", "has a problem", "broken"
UNSURE, NOT_TRIED, LEFT_OUT = "not all checked", "not tried", "left out"
WITHIN = 10
SLOW_MS = 500
ALL = "*"       # what a target lacks that no step can do without
LONG = 60, 300   # characters shown of a name on the page, and of a line it said
KEYS = {"Enter": "\ue007", "Tab": "\ue004", "Escape": "\ue00c", "Space": " ", "Backspace": "\ue003",
        "Delete": "\ue017", "ArrowLeft": "\ue012", "ArrowUp": "\ue013", "ArrowRight": "\ue014",
        "ArrowDown": "\ue015", "PageUp": "\ue00e", "PageDown": "\ue00f", "Home": "\ue011",
        "End": "\ue010"}
NOT_YET = ("element click intercepted", "element not interactable", "stale element reference",
           "javascript error")    # after which nothing was pressed or typed

SCRIPT = r"""
const all = (root, frames) => [...root.querySelectorAll('*')].flatMap((e) => {
    const inner = e.shadowRoot || (frames && e.contentDocument);
    return inner ? [e, ...all(inner, frames)] : [e];
});
const flat = (s) => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();
const seen = (e) => {
    const r = e.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
};
const inside = (within) => within ? [...new Set(all(document).filter((e) => e.matches(within)).flatMap((r) => [...r.shadowRoot ? all(r.shadowRoot) : [], ...all(r)]))] : all(document);
"""
FIND = SCRIPT + r"""
const [words, what, within] = arguments, found = [], off = [];
for (const e of inside(within).filter((e) => e.matches(what))) {
    const button = e.matches('input[type=button], input[type=submit], input[type=reset]');
    const by = (e.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
        .map((id) => e.getRootNode().getElementById(id)?.textContent).join(' ');
    const names = [by, e.getAttribute('aria-label'), [...e.labels || []].map((l) => l.innerText).join(' '),
        button && e.value, e.alt, e.title, e.placeholder, e.matches('select, textarea') ? '' : e.innerText,
        [...e.querySelectorAll('img[alt]')].map((i) => i.alt).join(' ')];
    if (!names.some((n) => n && flat(n) === flat(words)))
        continue;
    /* A box drawn by its label is pressed there. */
    const at = seen(e) ? e : [...e.labels || []].find(seen);
    if (at)
        (e.matches(':disabled, [aria-disabled=true], [inert] *') ? off : found).push(at);
}
const inmost = found.filter((e) => !found.some((o) => o !== e && e.contains(o)));
return [inmost, inmost.map((e) => e.localName + (e.id && '#' + e.id)), off.length];
"""
WORDS = SCRIPT + r"""
const shown = all(document).filter((e) => e.shadowRoot).flatMap((e) => [...e.shadowRoot.children]).filter(seen);
return [document.body, ...shown].map((e) => flat(e?.innerText)).join('\n');
"""
# All a picture could show of what was typed.
SHOWN = SCRIPT + r"""
return all(document, true).flatMap((e) => [e.localName === 'body' || e.parentNode?.host ? e.innerText : '',
    e.type === 'password' ? '' : typeof e.value === 'string' ? e.value : '', e.placeholder || '']).join('\n');
"""
PRESSED = ", ".join(["a[href]", "button", "summary", "input:not([type=hidden])", "select", "textarea",
                     "[onclick]", *(f"[role={r}]" for r in (
                         "button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio",
                         "checkbox", "radio", "switch", "option"))])
# What a person would call wrong with a page that does all it's asked. A name
# on the page is between two marks, to be shortened once secrets are out of it.
ABOUT = SCRIPT + r"""
const view = document.documentElement, up = (e) => e.parentElement || e.getRootNode().host;
const about = (e) => {
    const name = flat(e.getAttribute('aria-label') || e.innerText || e.getAttribute('name')).replace(/[\x01\x02]/g, '');
    return e.localName + (e.id && '#' + e.id) + (name && ` "\x01${name}\x02"`);
};
/* The window scrolls as the page's outermost box says, or else its body. */
const across = [view, document.body].map((e) => e ? getComputedStyle(e).overflowX : 'visible').find((x) => x !== 'visible');
const wide = /hidden|clip/.test(across) ? 0 : view.scrollWidth - view.clientWidth;
"""
SIDEWAYS = ABOUT + "return wide > 1 ? [`it scrolls sideways, by ${wide} px`] : [];"
CUT = ABOUT + r"""
const hides = /hidden|clip/, scrolls = /auto|scroll/;
/* A line, by the boxes it's in: all in sight, cut, or, where none of it shows, away. */
const line = (r, e) => {
    let across = wide > 1, down = false, shown = 'whole';
    for (let c = e; c && c !== document.body && c !== view; c = up(c)) {
        const s = getComputedStyle(c), b = c.getBoundingClientRect();
        across ||= scrolls.test(s.overflowX);
        down ||= scrolls.test(s.overflowY);
        const x = Math.min(r.right, b.right) - Math.max(r.left, b.left), y = Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top);
        /* A box for screen readers alone. */
        if (hides.test(s.overflowX) && (b.width <= 1 || b.height <= 1)) return 'away';
        if (!across && hides.test(s.overflowX) && r.width - x > 1) shown = x > 0 && shown !== 'away' ? 'cut' : 'away';
        if (!down && hides.test(s.overflowY) && y < r.height * .7) shown = y > 0 && shown !== 'away' ? 'cut' : 'away';
        if (s.position === 'fixed') return shown;
    }
    return shown === 'whole' && !across && r.left >= 0 && r.left < view.clientWidth && r.right - view.clientWidth > 1 ? 'cut' : shown;
};
const range = document.createRange();
return all(document).filter((e) => {
    if (!seen(e) || arguments[0] && e.closest(arguments[0]) || e.matches('option, script, style')) return false;
    const lines = [...e.childNodes].filter((t) => t.nodeType === 3 && t.data.trim()).flatMap((t) => {
        range.selectNodeContents(t);
        return [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1).map((r) => line(r, e));
    });
    /* All of it away is folded, not cut. */
    return lines.includes('cut') || lines.includes('away') && lines.includes('whole');
}).map((e) => `${about(e)} is cut off`);
"""
COVERED = ABOUT + r"""
const [pressed, over] = arguments, found = [];
let unseen = false;
/* A phone's Firefox, scrolled and back, shows the page off by the height of its bar. */
const stays = /Android.*Firefox/.test(navigator.userAgent);
const pinned = (e) => { for (; e; e = up(e)) if (/fixed|sticky/.test(getComputedStyle(e).position)) return e; };
const every = all(document), modal = every.filter((e) => e.matches(':modal')).pop(), from = [scrollX, scrollY];
/* Whether a box it's in has it scrolled or folded out of sight. */
const away = (e, x, y) => {
    for (let c = up(e); c && c !== document.body && c !== view; c = up(c)) {
        const s = getComputedStyle(c), b = c.getBoundingClientRect();
        if (s.overflowX !== 'visible' && (x < b.left || x > b.right) || s.overflowY !== 'visible' && (y < b.top || y > b.bottom)) return true;
        if (s.position === 'fixed') return false;
    }
};
const middle = (e) => { const r = e.getClientRects()[0]; return r && [r.left + r.width / 2, r.top + r.height / 2, r]; };
for (const e of modal ? all(modal) : every) {
    if (!e.matches(pressed) || !seen(e) || !middle(e) || e.matches(':disabled, [aria-disabled=true], [inert] *')) continue;
    /* Looked at where a person would have it. Back before the page draws. */
    if (!modal && !stays && !pinned(e))
        scrollBy({ top: middle(e)[1] - innerHeight / 2, behavior: 'instant' });
    const [x, y, r] = middle(e);
    unseen ||= stays && !modal && !pinned(e) && (y < 0 || y >= innerHeight) && !away(e, x, y);
    if (x < 0 || y < 0 || x >= view.clientWidth || y >= innerHeight || away(e, x, y)) continue;
    let hit = document.elementFromPoint(x, y);
    for (let in_; (in_ = hit?.shadowRoot?.elementFromPoint(x, y)) && in_ !== hit;) hit = in_;
    if (!hit || e.contains(hit) || hit.contains(e) || [...e.labels || []].some((l) => l.contains(hit)) || over && hit.closest(over)) continue;
    /* What was opened over the page covers it by design. */
    if (hit.closest('dialog, [popover], [role=dialog], [role=menu], [role=listbox]')) continue;
    /* What stays put while the page scrolls covers only what can't be scrolled clear of it. */
    const bar = pinned(hit);
    if (bar && !pinned(e)) {
        const b = bar.getBoundingClientRect(), low = b.top + b.bottom > innerHeight;
        if (low ? view.scrollHeight - innerHeight - scrollY >= r.bottom - b.top : scrollY >= b.bottom - r.top) continue;
    }
    found.push(`${about(e)} is covered by ${about(hit)}`);
}
if (!stays) scrollTo({ left: from[0], top: from[1], behavior: 'instant' });
return [found, unseen];
"""
# What a wheel or a finger in the middle of the page could scroll.
UNDER = r"""
const boxes = new Set([document.scrollingElement]), x = innerWidth / 2;
for (const y of [.25, .5, .75].map((part) => innerHeight * part)) {
    let e = document.elementFromPoint(x, y);
    for (let in_; (in_ = e?.shadowRoot?.elementFromPoint(x, y)) && in_ !== e;) e = in_;
    for (; e; e = e.parentElement || e.getRootNode().host) boxes.add(e);
}
return [...boxes].filter(Boolean);
"""
# Those that can be seen, or all, as a box can be drawn by its label.
CHOSEN = SCRIPT + r"""
const found = inside(arguments[2]).filter((e) => e.matches(arguments[0])), shown = found.filter(seen);
return arguments[1] || shown.length ? shown : found;
"""
# Where each is on the screen, by what it links to or says, which a redraw
# keeps, and which of those of that name it is.
PLACES = SCRIPT + r"""
const times = {};
return all(document).filter((e) => e.matches(arguments[0]) && seen(e)).map((e) => {
    const link = e.matches('a[href]') ? e : e.querySelector('a[href]'), r = e.getBoundingClientRect();
    const name = e.id || link?.getAttribute('href') || flat(e.innerText);
    times[name] = (times[name] || 0) + 1;
    return [times[name] > 1 ? `${name} (${times[name]})` : name, r.left, r.top];
});
"""
FIELD = "input:not([type=hidden]), textarea, [contenteditable]"


# In the screen's pixels: Firefox knows where on it the page is.
GLASS = """
const v = visualViewport, s = devicePixelRatio * v.scale;
const corner = window.mozInnerScreenX === undefined ? null : [mozInnerScreenX * devicePixelRatio, mozInnerScreenY * devicePixelRatio];
"""
# Where a finger meets it, the middle of what shows of it, from the page's
# corner, with how much of the page's height shows, and the corner; or [].
MET = GLASS + r"""
const [e] = arguments, r = e.getClientRects()[0] || new DOMRect();
const mid = (a, b, from, size) => (Math.max(from, a) + Math.min(from + size, b)) / 2;
const x = mid(r.left, r.right, v.offsetLeft, v.width), y = mid(r.top, r.bottom, v.offsetTop, v.height);
const hit = e.getRootNode().elementFromPoint(x, y);
return hit && (e.contains(hit) || [...e.labels || []].some((l) => l.contains(hit))) ? [(x - v.offsetLeft) * s, (y - v.offsetTop) * s, v.height * s, corner] : [];
"""
SCROLLED = "return [scrollX, scrollY];"
BRING = "arguments[0].scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); return true;"


class Broken(Exception):
    pass


def any_way(c):
    """A character as it is, or escaped in JSON, Python, HTML or an address:
    each writer chooses which it escapes, and may choose others next time."""
    units = c.encode("utf-16-be", "surrogatepass").hex()
    forms = {c, json.dumps(c)[1:-1], repr(c)[1:-1], escape(c), "\\" + c, f"&#{ord(c)};", f"&#x{ord(c):x};",
             "".join(rf"\u{units[i:i + 4]}" for i in range(0, len(units), 4)),
             "".join(f"%{b:02x}" for b in c.encode("utf-8", "surrogatepass"))}
    return f"(?:{'|'.join(map(re.escape, sorted(forms, key=len, reverse=True)))})"


# Any whitespace for any other, as a page may fold it. All of it is below U+3001.
GAP = rf"(?:{'|'.join(any_way(c) for c in map(chr, range(0x3001)) if c.isspace())}|\+|&nbsp;|\\v)+"


class Secrets(dict):
    """The values by their names, and how each is kept out of what's told."""

    def read(self, name, needed):
        # Out of the environment, as what we start would be given it too.
        value = self.get(name) or os.environ.pop(name, "")
        if value.strip():
            self[name] = value
        elif needed:
            raise SessionError(f"the secret {name} isn't set")

    def clean(self, value):
        if isinstance(value, dict):
            return {k: v if k in ("result", "picture") else self.clean(v)
                    for k, v in value.items()}
        if isinstance(value, list):
            return [self.clean(v) for v in value]
        if not isinstance(value, str):
            return value
        for name, secret in sorted(self.items(), key=lambda s: -len(s[1])):
            anyhow = GAP.join("".join(map(any_way, word)) for word in secret.split())
            value = re.sub(anyhow, lambda _, n=name: f"[{n}]", value, flags=re.I)
        return value

    def shown(self, browser):
        text = "".join(browser.run(SHOWN).split()).lower()
        return next((n for n, s in self.items() if "".join(s.split()).lower() in text), None)


class Leased(Browser):
    """A target's browser, and what else the target can do."""

    def __init__(self, got, guard):
        super().__init__(got["webdriver"], got["capabilities"], got.get("window"), guard)
        self.lease = got["lease"]
        # By a selector: where what it finds was, and how far the page was
        # scrolled then, by more than we did ourselves since.
        self.marks, self.scrolled = {}, {}

    def act(self, *words):
        return (targets.do(self.lease, words[0], [*map(str, words[1:])]) or "").strip()

    def mark(self, what, places, scrolled=None):
        self.marks[what], self.scrolled[what] = places, scrolled or self.run(SCROLLED)

    def forget(self, what):
        del self.marks[what], self.scrolled[what]

    def reach(self, element):
        """Where a finger meets it. If we must scroll to it first, what is
        marked didn't move by that."""
        it = {ELEMENT: element}
        if at := self.run(MET, it):
            return at
        across, down = self.run(SCROLLED)
        before = {what: {n: at for n, *at in self.run(PLACES, what)} for what in self.marks}
        self.run(BRING, it)
        now_across, now_down = self.run(SCROLLED)
        for what, (x, y) in self.scrolled.items():
            self.scrolled[what] = [x + now_across - across, y + now_down - down]
        for what, was in before.items():
            for name, *now in self.run(PLACES, what):
                if name in was and name in self.marks[what]:
                    self.marks[what][name] = [m + n - w for m, n, w in zip(self.marks[what][name], now, was[name])]
        return self.run(MET, it)

    def click(self, element):
        self.reach(element)
        super().click(element)

    def finger(self, element, again_ms):
        if not self.reach(element):
            raise Refused(NOT_YET[0], "something lies over it")
        self.tap(element, again_ms)


class Touched(Leased):
    """A browser on a target with a glass: what the page is given comes by a
    finger and the target's own keyboard, and a picture is of all the screen."""

    def __init__(self, got, guard):
        super().__init__(got, guard)
        self.corners = {}

    def corner(self, height, known):
        """Asked once for each height of the page that shows, as a bar of the
        browser's comes and goes: a target may not say while the page moves."""
        if not known and height not in self.corners:
            self.corners[height] = [float(n) for n in self.act("page").split()]
        return known or self.corners[height]

    def click(self, element):
        at = self.run(MET, {ELEMENT: element})
        if not at:      # the next try may meet it, once a bar of the browser's has settled from the scroll
            self.reach(element)
            raise Refused(NOT_YET[0], "it isn't in sight, or something lies over it")
        left, top = self.corner(*at[2:])
        self.act("touch", round(left + at[0]), round(top + at[1]))

    def finger(self, element, again_ms):
        # Two taps a set time apart are the driver's, as an action may take any time.
        if again_ms:
            return super().finger(element, again_ms)
        self.click(element)
        self.taps += 1

    def type(self, element, text, secret=False):
        for _ in range(3):      # the first touch may give a field the focus and no keyboard
            self.click(element)
            with contextlib.suppress(Broken):
                until(4, self.keyboard_up)
                break
        else:
            raise Broken("touched three times, and no keyboard came up")
        if secret:      # an action's words can be read by any program here
            return super().type(element, text)
        had = self.value(element)
        self.act("keys", text)

        def typed():
            if not holds(self.value(element), had, text):
                raise Broken(f'the field holds "{self.value(element)}"')
        try:
            until(5, typed)
        except (Broken, Refused) as e:      # typing it again would only add to it
            raise SessionError(f'"{text}" was typed, and {e}') from None

    def keyboard_up(self):
        if self.act("keyboard") != "shown":
            raise Broken("no keyboard")

    def scroll(self, down):
        middle, height, scale, known = self.run(GLASS + "return [v.width / 2 * s, v.height * s, s, corner]")
        left, top = self.corner(height, known)
        far = down * scale
        while abs(far) >= 1:
            now = max(-height * .5, min(height * .5, far))
            y = top + height * (.75 if now > 0 else .25)
            self.act("swipe", round(left + middle), round(y), round(left + middle), round(y - now))
            far -= now

    def picture(self):
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder) / "screen.png"
            self.act("screenshot", file)
            try:
                return file.read_bytes()
            except OSError as e:
                raise Broken(f"the target made no picture: {e.strerror}") from None


def holds(value, had, text):
    """Whether what was typed went into what the field had, or in its place. The
    page may set it out its own way, as (555) 12-34."""
    if any(c.isalnum() for c in text):      # else what it's made of is all there is to go by
        value, had, text = ("".join(c for c in s.casefold() if c.isalnum()) for s in (value, had, text))
    before, after = (len(os.path.commonprefix(pair)) for pair in ((had, value), (had[::-1], value[::-1])))
    return value == text or (len(value) == len(had) + len(text)
                             and value.find(text, len(had) - after, before + len(text)) != -1)


def is_place(at):
    return isinstance(at, str) and at.strip() or (
        isinstance(at, dict) and [*at] == ["css"] and isinstance(at["css"], str))


def is_text(text):
    return isinstance(text, str) or (
        isinstance(text, dict) and [*text] == ["secret"] and isinstance(text["secret"], str)
        and re.fullmatch(r"[A-Za-z_]\w*", text["secret"]))


def is_command(words):
    return isinstance(words, list) and words and all(isinstance(w, str) and w.strip() for w in words)


CHECKS = {
    "shortened": (lambda v: isinstance(v, str), "a CSS selector"),
    "over": (lambda v: isinstance(v, str), "a CSS selector"),
    "console": (lambda v: isinstance(v, list) and all(isinstance(w, str) and w.strip() for w in v), "a list of words, none of them empty"),
}
DOES = {"go", "tap", "type", "press", "act", "scroll", "see", "gone", "mark", "before", "after"}
SHAPES = {
    "name": (lambda v: isinstance(v, str) and v.strip(), "words"),
    "go": (lambda v: isinstance(v, str) and v.startswith("/"), "a path, from /"),
    "tap": (is_place, 'words, or { css = "SELECTOR" }'),
    "again": (lambda v: type(v) is int and 0 < v <= 2000, "milliseconds, 1 to 2000"),
    "type": (is_text, 'text, or { secret = "VARIABLE" }'),
    "into": (is_place, 'words, or { css = "SELECTOR" }'),
    "press": (lambda v: isinstance(v, str) and v in KEYS, f"one of {', '.join(KEYS)}"),
    "see": (is_place, 'words, or { css = "SELECTOR" }'),
    "gone": (is_place, 'words, or { css = "SELECTOR" }'),
    "mark": (lambda v: isinstance(v, str) and v.strip(), "a CSS selector"),
    "in": (lambda v: isinstance(v, str) and v.strip(), "a CSS selector"),
    "scroll": (lambda v: type(v) is int and v, "pixels, down, or up if below 0"),
    "act": (lambda v: is_command(v), "a target's action, as a list of words"),
    "still": (lambda v: isinstance(v, str) and v.strip(), "a CSS selector"),
    "before": (lambda v: is_command(v), "a command, as a list of words"),
    "after": (lambda v: is_command(v), "a command, as a list of words"),
    "full": (lambda v: isinstance(v, bool), "true or false"),
    "only": (lambda v: is_command(v), "a list of targets' names, * for any letters"),
    "needs": (lambda v: is_command(v), "a list of what a target may lack"),
    "within": (lambda v: type(v) is int and 0 < v <= 600, "seconds, 1 to 600"),
    "apart": (lambda v: isinstance(v, bool), "true or false"),
    "away": (lambda v: isinstance(v, bool), "true or false"),
}


def read_checks(path, checks):
    for key, value in checks.items() if isinstance(checks, dict) else [("checks", checks)]:
        if key not in CHECKS or not CHECKS[key][0](value):
            raise SessionError(f"{path}: checks: {key} is " + (CHECKS[key][1] if key in CHECKS else "nothing known"))


def read(path):
    """The walk's site, steps and checks, or why it can't be one."""
    walk = targets.toml(path)
    site, steps, checks, ready = map(walk.get, ("site", "step", "checks", "ready"))
    if (not {"site", "step"} <= {*walk} <= {"site", "step", "checks", "ready"} or not isinstance(site, str)
            or not isinstance(ready, str | None) or not steps or not isinstance(steps, list)):
        raise SessionError(f"{path}: a walk is a site and one [[step]] or more, and maybe [checks] and what makes "
                           "a page ready, in JavaScript, and nothing else")
    if checks is not None:
        read_checks(path, checks)
    read_steps(path, site, steps)
    if urlsplit(site).scheme not in ("http", "https") or not urlsplit(site).hostname:
        raise SessionError(f"{path}: site is an address, http:// or https://")
    for step in steps if ready else []:
        step["ready"] = ready
    return site, steps, checks


def read_steps(path, site, steps):
    for n, step in enumerate(steps, 1):
        def no(why, n=n):
            raise SessionError(f"{path}: step {n}: {why}")
        if not isinstance(step, dict) or "name" not in step:
            no("it needs a name")
        # Before anything that would quote it.
        for address in (site, urljoin(site, str(step.get("go", "")))):
            try:
                if "@" in urlsplit(address).netloc:
                    no("an address can't hold a user or password")
            except ValueError:
                no("its address isn't one")
        for key, value in step.items():
            if key not in SHAPES:
                no(f"no such thing as {key!r}")
            if not SHAPES[key][0](value):
                no(f"{key} is {SHAPES[key][1]}")
        if not DOES & {*step}:
            no("it does nothing")
        if ("type" in step) != ("into" in step):
            no("type and into need each other")
        if "again" in step and "tap" not in step:
            no("again needs a tap")
        if "still" in step and "go" in step:
            no("nothing is still while a page opens")
        if step.get("apart") and "go" not in step:
            no("one apart needs a go of its own")
        if urlsplit(urljoin(site, step.get("go", "")))[:2] != urlsplit(site)[:2]:
            no("go leaves the site")


def until(seconds, attempt):
    """What `attempt` returns once it neither breaks nor comes too early."""
    end = time.monotonic() + seconds
    while True:
        try:
            return attempt()
        except (Broken, Refused) as e:
            if isinstance(e, Refused) and e.code not in NOT_YET or time.monotonic() > end:
                raise
        time.sleep(0.25)


def the_one(browser, at, what, within=None):
    if isinstance(at, dict):
        found, off, called = [e[ELEMENT] for e in browser.run(CHOSEN, at["css"], False, within)], 0, at["css"]
        names = [f"{len(found)} elements"]
    else:
        found, names, off = browser.run(FIND, at, what, within)
        found, called = [e[ELEMENT] for e in found], f'"{at}"'
    if len(found) == 1:
        return found[0]
    if found:
        raise Broken(f"{called} is several: {', '.join(names)}")
    raise Broken(f"{called} is there, but disabled" if off else f"nothing to use is {called}")


def named(value, run):
    """`value` with this target's own word where it says {run}."""
    if isinstance(value, str):
        return value.replace("{run}", run)
    if isinstance(value, list):
        return [named(v, run) for v in value]
    return {k: named(v, run) for k, v in value.items()} if isinstance(value, dict) else value


def command(words, seconds, folder):
    """Run one of the user's own, from the walk's folder."""
    try:
        code, out, err, _ = targets.finish(words, seconds, cwd=folder)
    except subprocess.TimeoutExpired:
        raise Broken(f"no end to {' '.join(words)} in {seconds} s") from None
    except OSError as e:
        raise Broken(f"{words[0]}: {e.strerror}") from None
    if code:
        raise Broken(f"{' '.join(words)}: {(err or out or f'exit {code}').splitlines()[-1]}")


def moved(was, now):
    far = []
    for what, at in was.items():
        if what not in now:
            far.append(f"\x01{what}\x02 is gone")
            continue
        for by, way in zip([b - a for a, b in zip(at, now[what])], (" sideways", "")):
            if abs(by) > 1:
                far.append(f"\x01{what}\x02 moved by {round(by)} px{way}")
    return [f"what should be still isn't: {', '.join(far[:3])}" + (f" and {len(far) - 3} more" if far[3:] else "")
            ] if far else []


def is_ready(browser, ready):
    if ready and not browser.run(f"return !!({ready})"):
        raise Broken(f"the page never was ready: {ready}")


def do(browser, site, step, secrets, folder, slow, glance=lambda acted: None):
    """Take a step, and say what was wrong with it all the same. `glance` is
    called whenever we wait, with whether the step has acted yet."""
    within, scope, marks, acted = step.get("within", WITHIN), step.get("in"), browser.marks, False

    def places(what):
        """Where they are once they rest, as a scroll or an animation may still run."""
        before, end = None, time.monotonic() + within
        while time.monotonic() < end:
            glance(acted)
            now = browser.run(PLACES, what)
            if now and now == before:
                return {name: at for name, *at in now}
            before = now
            time.sleep(0.2)
        raise Broken(f"{what} never came to rest in {within} s" if before else f"nothing on the page is {what}")

    def tap():
        glance(False)
        it = the_one(browser, step["tap"], PRESSED, scope)
        # The driver's own click is a mouse's, whose place is settled as it comes
        # down: only a finger's click goes to what has moved there since.
        browser.finger(it, step.get("again")) if slow or "again" in step else browser.click(it)
    if "before" in step:
        command(step["before"], max(within, 60), folder)
    still = step.get("still")
    marked = still in marks
    if still and not marked:
        browser.mark(still, places(still))
    if "go" in step:
        opened(browser, urljoin(site, step["go"]), within, step.get("ready"))
    if "tap" in step:
        until(within, tap)
        acted = True
    if "type" in step:
        text = step["type"]

        def enter():
            glance(acted)
            field = the_one(browser, step["into"], FIELD, scope)
            if isinstance(text, dict) and not browser.is_password(field):
                raise Broken("a secret goes only into a password field, and this isn't one")
            secret = isinstance(text, dict)
            browser.type(field, secrets[text["secret"]] if secret else text, secret)
        until(within, enter)
    if "press" in step:
        browser.press(KEYS[step["press"]])
    if "act" in step:
        browser.act(*step["act"])
    if "scroll" in step:
        tops, under = "return arguments[0].map((e) => e.scrollTop);", browser.run(UNDER)
        was = browser.run(tops, under)
        browser.scroll(step["scroll"])

        def scrolled():
            glance(True)
            if not any((now - then) * step["scroll"] > 0 for then, now in zip(was, browser.run(tops, under))):
                raise Broken("the scroll moved nothing")
        until(within, scrolled)
    acted = True
    for what, there in (("see", True), ("gone", False)):
        if what in step:
            until(within, lambda at=step[what], there=there: [glance(True), look(browser, at, there, within)])
    if "after" in step:
        until(within, lambda: [glance(True), command(step["after"], max(within, 60), folder)])
    found = []
    if still:
        found = moved(marks[still], places(still))
        if not marked:
            browser.forget(still)
    if "mark" in step:
        browser.mark(step["mark"], places(step["mark"]))
    return found


def opened(browser, url, within, ready):
    """A page opens at its top, wherever the last one had been scrolled to."""
    browser.go(url, within)
    until(within, lambda: is_ready(browser, ready))
    now = browser.run(SCROLLED) if browser.marks else ()
    for what, was in browser.marks.items():
        across, down = (then - at for then, at in zip(browser.scrolled[what], now))
        browser.mark(what, {n: [x + across, y + down] for n, (x, y) in was.items()}, now)


def look(browser, at, there, within):
    if isinstance(at, dict):
        found, called = bool(browser.run(CHOSEN, at["css"], True, None)), at["css"]
    else:
        found, called = " ".join(at.split()).lower() in browser.run(WORDS), f'"{at}"'
    if found != there:
        wrong = "isn't" if there else "is still"
        raise Broken(f"{called} {wrong} on the page after {within} s")


def heard(browser, checks):
    errors, deaf = browser.errors()
    return [f"in the console: {e}" for e in errors if not any(w in e for w in checks.get("console", []))], deaf


def covered(browser, checks):
    found, unseen = browser.run(COVERED, PRESSED, checks.get("over", ""))
    return found, "not those out of sight, as this browser can't be scrolled there and back" if unseen else None


# What a page is looked over for: what's wrong with it, and why that may not be all.
LOOKS = {
    "sideways scrolling": lambda b, checks: (b.run(SIDEWAYS), None),
    "words cut off": lambda b, checks: (b.run(CUT, checks.get("shortened", "")), None),
    "covered controls": covered,
    "errors in the console": heard,
}


def look_over(browser, checks):
    """What is wrong with the page, and what couldn't be looked for."""
    found, missed = [], []
    for what, looks in LOOKS.items():
        try:
            wrong, why = until(WITHIN, lambda looks=looks: looks(browser, checks))
            found += wrong
        except (Broken, Refused) as e:
            why = str(e)
        if why:
            missed.append(f"{what}: {why}")
    return [*dict.fromkeys(found)], missed


def plain(text):
    """Without what a terminal acts on, or what turns the order of what's read."""
    return re.sub(r"[\x00\x03-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]", "", text)


def safe(text, secrets):
    """Plain, and without secrets: one can have in it what isn't plain, and what isn't can hide one."""
    return plain(secrets.clean(plain(secrets.clean(text))))


def brief(text, secrets):
    """Shortened only once secrets are out of it: part of one is still telling."""
    def short(s, most):
        return s if len(s) <= most else s[:most - 3] + "..."
    said, *more = safe(text, secrets).split("\n")     # a driver's stack follows
    if more and more[0].startswith("from "):    # but first what it was
        said += f" {more[0]}"
    return short(re.sub("\x01(.*?)\x02", lambda m: short(m[1], LONG[0]), said), LONG[1])


def picture(browser, secrets, path):
    # Asked again after, as the page may have changed meanwhile.
    shown = secrets.shown(browser)
    png = None if shown else browser.picture()
    shown = shown or secrets.shown(browser)
    if shown:
        raise Broken(f"the page shows the secret {shown}, so there's no picture")
    path.write_bytes(png)
    return path.name


def one_step(browser, n, site, step, secrets, path, folder, checks, told, slow):
    """`told` has what this target was already found to have wrong, by the
    step that found it. What goes wrong in here breaks this step, no more."""
    got, wrong, missed, taps, lost = {"result": WORKS}, [], [], browser.taps, False
    marked = {*browser.marks}
    try:
        wrong = do(browser, site, step, secrets, folder, slow)
    except targets.Unable as e:
        got = {"result": NOT_TRIED, "why": str(e)}
    except Exception as e:
        got, lost = {"result": BROKEN, "why": because(e)}, isinstance(e, Silent)
    if got["result"] != WORKS:      # what it marked for itself alone
        for what in {*browser.marks} - marked:
            browser.forget(what)
    # A broken step's page too: its errors may say why, and aren't the next one's.
    for look in (lambda: look_over(browser, checks) if checks is not None and not step.get("away") else ([], []),
                 lambda: lateness(browser, taps, got) if slow else ([], []),
                 lambda: pictured(browser, secrets, path, got)):
        if lost:
            break
        try:
            more, unsure = look()
            wrong += more
            missed += unsure
        except Exception as e:
            if got["result"] != BROKEN:
                got["result"] = NOT_TRIED if isinstance(e, targets.Unable) else BROKEN
            lost = isinstance(e, Silent)
            got["why"] = "; ".join(filter(None, [got.get("why"), because(e)]))
    if "why" in got:
        got["why"] = brief(got["why"], secrets)
    judge(got, n, wrong, missed, told, secrets)
    if checks is not None and step.get("away"):
        got["away"] = True
        got["why"] = "; ".join(filter(None, [got.get("why"), "its page was away, and wasn't looked over"]))
    if lost:
        got["silent"] = True
    return got


def judge(got, n, wrong, missed, told, secrets):
    """Tell in step n's result what was found wrong, and what couldn't be looked for."""
    wrong = [brief(w, secrets) for w in wrong]
    new, again = [w for w in wrong if w not in told], [w for w in wrong if told.get(w, n) != n]
    why = new + [f"again, as in step {told[w]}: {w}" for w in again]
    told.update(dict.fromkeys(new, n))
    if missed:
        why.append("not checked: " + "; ".join(missed))
        got["unchecked"] = True
    if new:
        got["fault"] = True     # to be shown at the top
    if got["result"] in (WORKS, UNSURE):
        got["result"] = FLAWED if wrong else UNSURE if missed else got["result"]
    if why:
        got["why"] = "; ".join([*filter(None, [got.get("why")]), *(brief(w, secrets) for w in why)])


def the_rest(browser, checks, n, got, told, secrets):
    """What the console said once the last step taken had been looked over."""
    try:
        wrong, deaf = heard(browser, checks)
    except Exception as e:
        wrong, deaf = [], because(e)
    judge(got, n, wrong, [] if "unchecked" in got or not deaf else [f"errors in the console: {deaf}"], told, secrets)


def because(e):
    return str(e) if isinstance(e, (Broken, Refused, Silent, SessionError)) else f"shotbox itself failed: {e!r}"


def lateness(browser, taps, got):
    if browser.taps == taps:
        return [], []
    got["taps"] = browser.taps - taps
    try:
        got["late"] = browser.late()
    except Refused as e:
        return [], [f"how many taps were late: {e}"]
    return [], []


def pictured(browser, secrets, path, got):
    got["picture"] = picture(browser, secrets, path)
    got["title"] = brief(browser.title(), secrets)
    return [], []


@contextlib.contextmanager
def leased(name, site, column, ours):
    there = urlsplit(site)
    port = there.port or {"http": 80, "https": 443}[there.scheme]
    # A proxy is the way out by itself.
    reach = ["--port", str(port)] if there.hostname in LOOPBACK else [] if "--proxy" in ours else ["--internet"]
    got = targets.take(name, "--for", "2h", *reach, *ours)
    try:
        yield got
    finally:
        try:
            targets.main(["down", got["lease"]])
        except Exception as e:
            column.setdefault("left", []).append(because(e))


@contextlib.contextmanager
def guarded(column):
    guard = leftover.Guard()
    # From here on, so that the guard isn't one of those it ends.
    os.environ[leftover.NAME] = guard.word
    try:
        yield guard
    finally:
        del os.environ[leftover.NAME]
        if not guard.close():
            column.setdefault("left", []).append(f"some of what the walk started goes on: it has {leftover.NAME} in its environment, or --shotbox-walk= in its command line")


def lacking(path, known, needed):
    """What each target lacks, by its name, and why, from a program that found
    out. It tells of all that steps need, so that no word is misspelled unseen."""
    try:
        said = json.loads(path.read_text())
        if not all(why is None or isinstance(why, str) for looked in said.values() for why in looked.values()):
            raise ValueError("isn't an object of targets, each of what was looked for and why it's lacking, in words, or null")
    except (OSError, ValueError, AttributeError) as e:
        raise SessionError(f"{path}: {e}") from None
    if unknown := {*said} - known:
        raise SessionError(f"{path}: there's no target {', '.join(sorted(unknown))}")
    for name, needs in needed.items():
        if name not in said:
            raise SessionError(f"{path} says nothing of {name}")
        if said[name].get(ALL) is None and (untold := needs - {*said[name]}):
            raise SessionError(f"{path} doesn't say of {name} if it has {', '.join(sorted(untold))}, which a step needs")
    return {name: {what: why for what, why in looked.items() if why is not None} for name, looked in said.items()}


def left_out(step, name, short):
    return short and step.get("full") or "only" in step and not any(fnmatch.fnmatchcase(name, p) for p in step["only"])


def say_where(columns):
    """Of each step that was left out, on which targets of the page it was taken."""
    for results in zip(*(c["results"] for c in columns)):
        on = [c["target"] for c, r in zip(columns, results) if r["result"] not in (LEFT_OUT, NOT_TRIED)]
        for r in results:
            if r["result"] == LEFT_OUT:
                r["why"] = f"Skipped here on purpose. Checked in {', '.join(on) or 'none of these'}."


def walk_on(name, number, site, steps, secrets, out, folder, checks, short, slow, column, lacks, ours):
    """Fill a target's column: what its browser is, and a result for each step."""
    results, told, run = column["results"], {}, f"{tokens.token_hex(3)}{number}"

    def rest(n, why):
        results[n:] = [{"result": NOT_TRIED, "why": brief(why, secrets)} for _ in results[n:]]
    n = last = 0
    if ALL in lacks:
        return rest(0, lacks[ALL])
    try:
        with leased(name, site, column, ours) as got, guarded(column) as guard:
            browser = (Touched if "touch" in got["actions"] else Leased)(got, guard)
            column["browser"] = browser.name
            try:
                if slow:
                    browser.slow(slow)
                if checks is not None:
                    browser.listen()
                broken = None
                for n, step in enumerate(steps, 1):
                    if left_out(step, name, short):
                        results[n - 1] = {"result": LEFT_OUT}
                        continue
                    if broken and not step.get("apart"):
                        results[n - 1] = {"result": NOT_TRIED, "why": broken}
                        continue
                    if missing := [f"it needs {need}: {lacks[need]}" for need in step.get("needs", []) if need in lacks]:
                        results[n - 1] = {"result": NOT_TRIED, "why": brief("; ".join(missing), secrets)}
                        broken = f"step {n} couldn't be tried"
                        continue
                    last = n
                    result = results[n - 1] = one_step(browser, n, site, named(step, run), secrets,
                                                       out / f"{n}-{number}.png", folder, checks, told, slow)
                    if result["result"] in (BROKEN, NOT_TRIED):
                        broken = f"step {n} " + ("broke" if result["result"] == BROKEN else "couldn't be tried")
                    elif step.get("apart"):
                        broken = None
                    if result.pop("silent", False):
                        return rest(n, f"the browser was lost in step {n}")
                if checks is not None and last and not steps[last - 1].get("away"):
                    the_rest(browser, checks, last, results[last - 1], told, secrets)
            finally:
                with contextlib.suppress(Refused, Silent):
                    browser.quit()
    except Exception as e:
        rest(n, f"it didn't start: {because(e)}")


MARKS = {WORKS: ("works", "&#10003;"), UNSURE: ("major", "?"), FLAWED: ("major", "!"), BROKEN: ("broken", "&#10007;"),
         NOT_TRIED: ("off", "&#8211;"), LEFT_OUT: ("off", "&#8211;")}


def is_(r, what):
    """A broken step, or one not tried, may have more to it."""
    return (r["result"] == what or what == UNSURE and "unchecked" in r
            or what == FLAWED and r["result"] == NOT_TRIED and "fault" in r)


def sentence(columns):
    every = [r["result"] for c in columns for r in c["results"]]
    said = []
    for what in (BROKEN, FLAWED, UNSURE, NOT_TRIED, LEFT_OUT):
        on = [(c["target"], sum(is_(r, what) for r in c["results"])) for c in columns]
        if any(n for _, n in on):
            said.append(f"{sum(n for _, n in on)} of {len(every)} {what}: "
                        + ", ".join(f"{n} on {t}" for t, n in on if n))
    said += [f"{c['target']} may have left something running" for c in columns if "left" in c]
    taken = every.count(WORKS) + every.count(UNSURE)
    if taken and said and not any(is_(r, what) for c in columns for r in c["results"] for what in (BROKEN, FLAWED)):
        said.insert(0, f"Nothing wrong found in the {taken} taken")
    return "; ".join(said) or f"All {len(every)} work"


def pace(report):
    said, walked = [], [c for c in report["targets"] if "slow_ms" in c]
    for ms in dict.fromkeys(c["slow_ms"] for c in walked):
        tapped = [r for c in walked if c["slow_ms"] == ms for r in c["results"] if "taps" in r]
        late, told = (sum(r[k] for r in tapped if "late" in r) for k in ("late", "taps"))
        unknown = sum(r["taps"] for r in tapped) - told
        on = "" if len({c["slow_ms"] for c in walked}) == 1 else " on " + ", ".join(c["target"] for c in walked if c["slow_ms"] == ms)
        said.append((f"{late} of {told} taps met a page kept busy for {ms} ms" + (f", not known for {unknown} more" if unknown else "") if ms else "taps not slowed") + on)
    return "; ".join(said)


def looked(report):
    walked = [c for c in report["targets"] if "looked_over" in c]
    not_ = [c["target"] for c in walked if not c["looked_over"]]
    away = sorted({n for c in walked for n, r in enumerate(c["results"], 1) if "away" in r})
    left = f", and not where the page was away, in step{'s' * (len(away) > 1)} {', '.join(map(str, away))}" if away else ""
    if not not_:
        some = any("unchecked" in r for c in report["targets"] for r in c["results"])
        return f"each page looked over for {', '.join(LOOKS)}" + (", but where a step says not checked" if some else "") + left
    return "pages not looked over, as the walk has no [checks]" + (f": {', '.join(not_)}" if len(not_) < len(walked) else "")


def html(report):
    steps, columns = report["steps"], report["targets"]

    def mark(r):
        cls, sign = MARKS[r["result"]]
        return f'<span class="is {cls}"><span aria-hidden="true">{sign}</span> {r["result"]}</span>'

    def pic(r, step, target):
        if "picture" not in r:
            return ""
        alt = escape(f"{step}, on {target}: {r['result']}")
        return f'<a href="{r["picture"]}"><img src="{r["picture"]}" alt="{alt}" loading="lazy"></a>'

    def why(r):
        return f'<p>{escape(r["why"])}</p>' if "why" in r else ""

    def title(r):
        return f'<p><small>Page: {escape(r["title"])}</small></p>' if r.get("title") else ""
    broken = "\n".join(
        f'<section class="card"><h3>{n}. {escape(step)} <small>on {c["target"]}</small></h3>'
        f"{mark(r)}{why(r)}{title(r)}{pic(r, step, c['target'])}</section>"
        for n, step in enumerate(steps, 1) for c in columns
        for r in [c["results"][n - 1]] if r["result"] == BROKEN or "fault" in r)
    unstarted = "\n".join(
        f'<section class="card off"><h3>All of {c["target"]}</h3>{mark(r)}{why(r)}</section>'
        for c in columns for r in c["results"][:1] if all(r["result"] == NOT_TRIED for r in c["results"]))
    unstarted += "".join(f"""<section class="card"><h3>{c['target']} may have left something running</h3><p>{escape('; '.join(c['left']))}</p></section>"""
                         for c in columns if "left" in c)
    skipped = []
    for c in columns:
        by = {}
        for n, r in enumerate(c["results"], 1):
            if r["result"] in (UNSURE, NOT_TRIED, LEFT_OUT):
                by.setdefault(r["why"], []).append(str(n))
        skipped += [f"<li>{c['target']}: step{'s' * (len(n) > 1)} {', '.join(n)}: {escape(w)}</li>" for w, n in by.items()]
    head = "".join(f'<th scope="col">{c["target"]}<br><small>{escape(c["browser"])}<br>{c["date"]}</small></th>'
                   for c in columns)
    rows = "\n".join(
        f'<tr><th scope="row">{n}. {escape(step)}</th>' + "".join(
            f"<td>{mark(r)}{why(r)}{pic(r, step, c['target'])}</td>"
            for c in columns for r in [c["results"][n - 1]]) + "</tr>"
        for n, step in enumerate(steps, 1))
    style, found = STYLE, ""
    if "findings" in report:
        from .findings import FIGURES, listing
        style, found = STYLE + FIGURES, f'<p>{escape(report["findings"]["summary"])}</p>' + listing(report["findings"])
    problems = f'<h2>Problems</h2><div class="cards">{broken}{unstarted}</div>'
    return shell(f'{escape(report["walk"])}: {report["summary"]}', style, f"""<header><h1>{report["summary"]}</h1><p><small>{escape(report["walk"])}, {escape(report["site"])}, {", ".join(dict.fromkeys(c["date"] for c in columns))}, {pace(report)}, {looked(report)}</small></p>
{"".join(f"<p>{escape(n)}</p>" for n in [*([f"Built from {report['build']}"] if report["build"] else []), *report["notes"]])}</header>
<main>
{found}
{problems if broken or unstarted else ""}
{f"<h2>Not tried, or not all checked</h2><ul>{''.join(skipped)}</ul>" if skipped else ""}
<h2>Every step</h2>
<div class="wide" tabindex="0" role="region" aria-label="Every step, on every target">
<table><thead><tr><th scope="col">Step</th>{head}</tr></thead><tbody>
{rows}
</tbody></table></div>
</main>""")


def tell(report, out):
    from .findings import SEVERITIES
    severe = [f["severity"] for f in report.get("findings", {}).get("finding", [])]
    if severe:      # or "All work" would stand over a critical one
        report["summary"] = f"Found by hand: {', '.join(f'{severe.count(s)} {s}' for s in SEVERITIES if s in severe)}. In the steps: {report['summary']}"
    (out / "results.json").write_text(json.dumps(report, indent=2) + "\n")
    (out / "index.html").write_bytes(html(report).encode("utf-8", "replace"))
    print(f"{report['summary']} ({pace(report)}; {looked(report)})\n{out / 'index.html'}")
    def any_(*what):
        return any(is_(r, w) for c in report["targets"] for r in c["results"] for w in what)
    return 1 if any_(BROKEN, FLAWED) or {*severe} & {"critical", "major"} else 2 if any_(UNSURE, NOT_TRIED) or any("left" in c for c in report["targets"]) else 0


def noted(path):
    """What a person found, checked now, and put on the page and beside it later."""
    if not path:
        return lambda out: {}
    from .findings import read as findings
    report, pictures = findings(path)

    def put(out):
        for name, data in pictures.items():
            (out / f"finding-{name}").write_bytes(data)
        for p in (p for f in report.get("finding", []) for p in f.get("pictures", [])):
            p["file"] = f"finding-{p['file']}"
        return {"findings": json.loads(json.dumps(report))}
    return put


def together(ours, folders, reports, out, notes):
    """The findings of joined walks and of the join, each once, as one report's."""
    all_, seen = [ours["findings"]] if "findings" in ours else [], set()
    for n, (folder, theirs) in enumerate([(f, r["findings"]) for f, r in zip(folders, reports) if "findings" in r], 1):
        for p in (p for f in theirs.get("finding", []) for p in f.get("pictures", [])):
            was, p["file"] = Path(p["file"]).name, f"joined-{n}-{Path(p['file']).name}"
            try:
                shutil.copyfile(folder / was, out / p["file"])
            except OSError as e:
                p["file"] = None
                notes.append(f"A finding's picture is lost: {p['shows']}: {e.strerror}")
        all_.append(theirs)
    if not all_:
        return {}
    one = {"title": all_[0]["title"], "date": max(f["date"] for f in all_), "summary": " ".join(dict.fromkeys(f["summary"] for f in all_))}
    for kind in ("finding", "checked"):
        one[kind] = []
        for f in (f for r in all_ for f in r.get(kind, [])):
            if "pictures" in f:
                f["pictures"] = [p for p in f["pictures"] if p["file"]]
            same = json.dumps({k: [p["shows"] for p in v] if k == "pictures" else v for k, v in f.items()}, sort_keys=True)
            if same not in seen:
                seen.add(same)
                one[kind].append(f)
    return {"findings": one}


def joined(a):
    """One page of walks of the same steps, taken on several machines."""
    reports = []
    for one in a.join:
        try:
            reports.append(json.loads((one / "results.json").read_text()))
        except (OSError, ValueError) as e:
            raise SessionError(f"{one}: no walk's results: {e}") from None
    first = reports[0]
    for what, told in (("steps", "steps and checks"), ("site", "site"), ("build", "build"), ("does", "steps and checks"), ("walk", "steps file")):
        if any(what not in r or r[what] != first[what] for r in reports):
            raise SessionError(f"these walks aren't of the same {told}")
    ours = noted(a.findings)
    names = [c["target"] for r in reports for c in r["targets"]] + [*map(proper, a.lost)]
    if len({*names}) < len(names):
        raise SessionError("a target is in two of these walks")
    fresh(a.out)
    for n, (one, report) in enumerate(zip(a.join, reports), 1):
        for r in (r for c in report["targets"] for r in c["results"] if "picture" in r):
            was, r["picture"] = Path(r["picture"]).name, f"{n}-{Path(r['picture']).name}"
            try:
                shutil.copyfile(one / was, a.out / r["picture"])
            except OSError as e:
                del r["picture"]
                r |= {"result": UNSURE if r["result"] == WORKS else r["result"], "unchecked": True,
                      "why": "; ".join(filter(None, [r.get("why"), f"its picture is lost: {e.strerror}"]))}
    columns = [c for r in reports for c in r["targets"]] + [
        column(name, len(first["steps"]), "its walk left no results") for name in a.lost]
    say_where(columns)
    notes = [*dict.fromkeys(n for r in [*reports, {"notes": a.note}] for n in r.get("notes", []))]
    return tell({k: first[k] for k in ("walk", "site", "build", "steps", "does")} | {"notes": notes,
                 "summary": sentence(columns), "targets": columns} | together(ours(a.out), a.join, reports, a.out, notes), a.out)


def proper(name):
    if not re.fullmatch(r"\w[\w-]*", name):
        raise SessionError(f"no target {name!r}")
    return name


def column(name, steps, why, **more):
    return {"target": name, "browser": "", "date": "", **more, "results": [{"result": NOT_TRIED, "why": why} for _ in range(steps)]}


def run(a, secrets):
    if a.join:
        if a.walk or a.on or a.build:
            raise SessionError("--join takes the results of walks, and walks nothing itself")
        return joined(a)
    if a.lost:
        raise SessionError("--lost goes with --join")
    if not (a.walk and a.on):
        raise SessionError("a walk needs a WALK.toml and an --on or a --short, or a --join")
    shorts, a.on = {n for n, short in a.on if short}, [n for n, _ in a.on]
    site, steps, checks = read(a.walk)
    if len({*a.on}) < len(a.on):
        raise SessionError("each target is walked once")
    for name in a.on:
        if all(left_out(step, proper(name), name in shorts) for step in steps):
            raise SessionError(f"{name} would take no step of it")
    for step in steps:
        if isinstance(step.get("type"), dict):
            secrets.read(step["type"]["secret"], any(not left_out(step, name, name in shorts) for name in a.on))
    known = targets.config(a.config)
    notes = [*a.note, *(n for name in a.on if name in known for n in targets.by_its_word(name, known[name], a.proxy))]
    lacks = lacking(a.lacks, {*known}, {name: {need for step in steps for need in step.get("needs", [])} for name in a.on}) if a.lacks else {}
    if not a.proxy and urlsplit(site).hostname not in LOOPBACK:
        for name in a.on:
            if targets.kind_of(known.get(name)) == "browser" and ALL not in lacks.get(name, {}):
                raise SessionError(f"{name} reaches only ports of this machine, not {site}: give the walk a --proxy that does, or take another kind of target")
    found = noted(a.findings)
    ours = targets.reach(a.port, a.config, a.proxy)
    fresh(a.out)
    columns = [column(name, len(steps), "the walk was cut short before it", slow_ms=a.slow, looked_over=checks is not None) for name in a.on]
    with contextlib.suppress(KeyboardInterrupt, SystemExit), targets.signals_fail():
        for number, one in enumerate(columns, 1):
            one["date"] = time.strftime("%Y-%m-%d %H:%M %Z")
            walk_on(one["target"], number, site, steps, secrets, a.out, a.walk.resolve().parent, checks,
                    one["target"] in shorts, a.slow, one, lacks.get(one["target"], {}), ours)
    say_where(columns)
    return tell(secrets.clean({"walk": a.walk.stem, "site": site, "build": a.build, "does": [steps, checks], "notes": notes, "summary": sentence(columns), **found(a.out),
                               "steps": [s["name"] for s in steps], "targets": columns}), a.out)


def busy_ms(text):
    if not text.isdecimal() or not 0 < int(text) <= 2000:
        raise argparse.ArgumentTypeError(f"milliseconds, 1 to 2000, not {text}")
    return int(text)


def main(argv):
    p = Parser(prog="shotbox walk", description="Take the same steps in each "
               "target's browser, and make one page of how it went: docs/walk.md.",
               epilog="Exits 0 if all works, 1 if anything is broken or wrong, or a finding is critical or major, 2 if "
               "anything wasn't tried, or not all of it was checked.")
    p.add_argument("walk", type=Path, metavar="WALK.toml", nargs="?")
    p.add_argument("--on", action="append", type=lambda n: (n, False), metavar="TARGET",
                   help="a target of the config's (repeatable)")
    p.add_argument("--short", action="append", dest="on", type=lambda n: (n, True), metavar="TARGET",
                   help="the same, without the steps marked full")
    p.add_argument("--join", action="append", type=Path, metavar="DIR",
                   help="instead of walking, make one page of the --out folders of walks of the same steps")
    p.add_argument("--lost", action="append", default=[], metavar="TARGET",
                   help="with --join, a target whose walk left no results: none of its steps was tried (repeatable)")
    p.add_argument("--build", default="", metavar="TEXT",
                   help="what the site was built from, for the page; walks of different builds aren't joined")
    p.add_argument("--note", action="append", default=[], metavar="TEXT",
                   help="words for the top of the page: what was walked, or how it was set up (repeatable)")
    p.add_argument("--out", type=Path, required=True, metavar="DIR", help="a new or empty folder")
    p.add_argument("--slow", type=busy_ms, nargs="?", const=SLOW_MS, default=0, metavar="MS",
                   help=f"keep the page busy for so long at each tap, as a slow phone is ({SLOW_MS}); "
                   "Chrome only")
    p.add_argument("--config", type=Path, metavar="FILE", help="a file of targets, instead of the user's config")
    p.add_argument("--port", action="append", type=targets.tcp_port, default=[], metavar="N",
                   help="lend each target this port too, besides the site's (repeatable)")
    p.add_argument("--proxy", type=targets.tcp_port, metavar="N", help="have each browser go by the HTTP proxy on this port; one that can't be isn't walked")
    p.add_argument("--lacks", type=Path, metavar="FILE",
                   help="JSON: by target, each thing that steps need, and why it's lacking there or null; \"*\" is for every step")
    p.add_argument("--findings", type=Path, metavar="FILE",
                   help="a findings file, for the top of the page: docs/findings.md; a critical or major one makes it exit 1")
    secrets = Secrets()
    try:
        return run(p.parse_args(argv), secrets)
    except Exception as e:      # whatever it is may quote what was typed
        said = str(e) if isinstance(e, SessionError) else repr(e)
        sys.stderr.write(f"shotbox: {secrets.clean(said)}\n")
        return 2
