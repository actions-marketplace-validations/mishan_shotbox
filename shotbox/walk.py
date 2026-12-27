"""`shotbox walk`: one list of steps in each target's browser, and one page of
what came of it. docs/walk.md."""

import argparse
import base64
import contextlib
import hashlib
import io
import json
import os
import re
import sys
import time
from html import escape
from pathlib import Path
from urllib.parse import quote, quote_plus, urljoin, urlsplit

from . import targets
from .session import SessionError
from .webdriver import ELEMENT, LOOPBACK, Browser, Refused, Silent

WORKS, BROKEN, NOT_TRIED = "works", "broken", "not tried"
WITHIN = 10
SLOW_MS = 500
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
"""
FIND = SCRIPT + r"""
const [words, what] = arguments, found = [], off = [];
for (const e of all(document).filter((e) => e.matches(what))) {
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
# As a driver's own click does: into view, and whether it's what a finger there meets.
REACHED = r"""
const [e] = arguments, middle = () => {
    const r = e.getClientRects()[0] || new DOMRect(), mid = (a, b, most) => (Math.max(0, a) + Math.min(most, b)) / 2;
    return [mid(r.left, r.right, innerWidth), mid(r.top, r.bottom, innerHeight)];
};
const met = () => { const at = e.getRootNode().elementFromPoint(...middle()); return at && e.contains(at); };
if (!met())
    e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
return Boolean(met());
"""
PRESSED = ", ".join(["a[href]", "button", "summary", "input:not([type=hidden])", "select", "textarea",
                     "[onclick]", *(f"[role={r}]" for r in (
                         "button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio",
                         "checkbox", "radio", "switch", "option"))])
FIELD = "input:not([type=hidden]), textarea, [contenteditable]"


class Broken(Exception):
    pass


class Secrets(dict):
    """The values by their names, and how each is kept out of what's told."""

    def read(self, name):
        # Out of the environment, as what we start would be given it too.
        value = self.get(name) or os.environ.pop(name, "")
        if not value.strip():
            raise SessionError(f"the secret {name} isn't set")
        self[name] = value

    def clean(self, value):
        if isinstance(value, dict):
            return {k: v if k in ("result", "picture") else self.clean(v)
                    for k, v in value.items()}
        if isinstance(value, list):
            return [self.clean(v) for v in value]
        if not isinstance(value, str):
            return value
        for name, secret in sorted(self.items(), key=lambda s: -len(s[1])):
            forms = {secret, json.dumps(secret)[1:-1], json.dumps(secret, ensure_ascii=False)[1:-1],
                     quote(secret), quote(secret, safe=""), quote_plus(secret), escape(secret),
                     repr(secret)[1:-1]}
            for form in sorted(forms, key=len, reverse=True):
                loose = r"\s+".join(map(re.escape, form.split()))
                value = re.sub(loose, lambda _, n=name: f"[{n}]", value, flags=re.I)
        return value

    def shown(self, browser):
        text = "".join(browser.run(SHOWN).split()).lower()
        return next((n for n, s in self.items() if "".join(s.split()).lower() in text), None)


def is_place(at):
    return isinstance(at, str) and at.strip() or (
        isinstance(at, dict) and [*at] == ["css"] and isinstance(at["css"], str))


def is_text(text):
    return isinstance(text, str) or (
        isinstance(text, dict) and [*text] == ["secret"] and isinstance(text["secret"], str)
        and re.fullmatch(r"[A-Za-z_]\w*", text["secret"]))


SHAPES = {
    "name": (lambda v: isinstance(v, str) and v.strip(), "words"),
    "go": (lambda v: isinstance(v, str) and v.startswith("/"), "a path, from /"),
    "tap": (is_place, 'words, or { css = "SELECTOR" }'),
    "again": (lambda v: type(v) is int and 0 < v <= 2000, "milliseconds, 1 to 2000"),
    "type": (is_text, 'text, or { secret = "VARIABLE" }'),
    "into": (is_place, 'words, or { css = "SELECTOR" }'),
    "press": (lambda v: isinstance(v, str) and v in KEYS, f"one of {', '.join(KEYS)}"),
    "see": (lambda v: isinstance(v, str) and v.strip(), "words"),
    "within": (lambda v: type(v) is int and 0 < v <= 600, "seconds, 1 to 600"),
    "apart": (lambda v: isinstance(v, bool), "true or false"),
}


def read(path):
    """The walk's site and steps, or why it can't be one."""
    walk = targets.toml(path)
    site, steps = walk.get("site"), walk.get("step")
    if {*walk} != {"site", "step"} or not isinstance(site, str) or not steps or not isinstance(steps, list):
        raise SessionError(f"{path}: a walk is a site and one [[step]] or more, and nothing else")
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
        if not {"go", "tap", "type", "press", "see"} & {*step}:
            no("it does nothing")
        if ("type" in step) != ("into" in step):
            no("type and into need each other")
        if "again" in step and "tap" not in step:
            no("again needs a tap")
        if step.get("apart") and "go" not in step:
            no("one apart needs a go of its own")
        if urlsplit(urljoin(site, step.get("go", "")))[:2] != urlsplit(site)[:2]:
            no("go leaves the site")
    if urlsplit(site).scheme not in ("http", "https") or not urlsplit(site).hostname:
        raise SessionError(f"{path}: site is an address, http:// or https://")
    return site, steps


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


def the_one(browser, at, what):
    if isinstance(at, dict):
        found, off, called = browser.css(at["css"]), 0, at["css"]
        names = [f"{len(found)} elements"]
    else:
        found, names, off = browser.run(FIND, at, what)
        found, called = [e[ELEMENT] for e in found], f'"{at}"'
    if len(found) == 1:
        return found[0]
    if found:
        raise Broken(f"{called} is several: {', '.join(names)}")
    raise Broken(f"{called} is there, but disabled" if off else f"nothing to use is {called}")


def tap(browser, step, slow):
    it = the_one(browser, step["tap"], PRESSED)
    # The driver's own click is a mouse's, whose place is settled as it comes
    # down: only a finger's click goes to what has moved there since.
    if not slow and "again" not in step:
        return browser.click(it)
    if not browser.run(REACHED, {ELEMENT: it}):
        raise Broken("something lies over what's to be tapped")
    browser.tap(it, step.get("again"))


def do(browser, site, step, secrets, slow):
    within = step.get("within", WITHIN)
    if "go" in step:
        browser.go(urljoin(site, step["go"]), within)
    if "tap" in step:
        until(within, lambda: tap(browser, step, slow))
    if "type" in step:
        text = step["type"]

        def enter():
            field = the_one(browser, step["into"], FIELD)
            if isinstance(text, dict) and not browser.is_password(field):
                raise Broken("a secret goes only into a password field, and this isn't one")
            browser.type(field, secrets[text["secret"]] if isinstance(text, dict) else text)
        until(within, enter)
    if "press" in step:
        browser.press(KEYS[step["press"]])
    if "see" in step:
        def look():
            if " ".join(step["see"].split()).lower() not in browser.run(WORDS):
                raise Broken(f'"{step["see"]}" isn\'t on the page after {within} s')
        until(within, look)


def picture(browser, secrets, path):
    # Asked again after, as the page may have changed meanwhile.
    shown = secrets.shown(browser)
    png = None if shown else browser.picture()
    shown = shown or secrets.shown(browser)
    if shown:
        raise Broken(f"the page shows the secret {shown}, so there's no picture")
    path.write_bytes(png)
    return path.name


def one_step(browser, site, step, secrets, path, slow):
    got, before = {"result": WORKS}, browser.taps
    try:
        do(browser, site, step, secrets, slow)
    except (Broken, Refused, Silent) as e:
        got = {"result": BROKEN, "why": str(e), "silent": isinstance(e, Silent)}
    if not got.get("silent"):
        try:
            got["picture"] = picture(browser, secrets, path)
            got["title"] = browser.title()
        except (Broken, Refused, Silent) as e:
            why = "; ".join(filter(None, [got.get("why"), str(e)]))
            got |= {"result": BROKEN, "why": why, "silent": isinstance(e, Silent)}
    if slow and browser.taps > before:
        got["taps"] = browser.taps - before
        with contextlib.suppress(Refused, Silent):
            got["late"] = browser.late()
    return got


@contextlib.contextmanager
def leased(name, site):
    there = urlsplit(site)
    port = there.port or {"http": 80, "https": 443}[there.scheme]
    reach = ["--port", str(port)] if there.hostname in LOOPBACK else ["--internet"]
    said = io.StringIO()
    with contextlib.redirect_stdout(said):
        targets.main(["up", name, "--owner", str(os.getpid()), "--for", "2h", *reach])
    got = json.loads(said.getvalue())
    try:
        yield got
    finally:
        try:
            targets.main(["down", got["lease"]])
        except SessionError as e:
            sys.stderr.write(f"shotbox: {name}: {e}\n")


def walk_on(name, number, site, steps, secrets, out, slow):
    """A target's column: what its browser is, and a result for each step."""
    results = []

    def rest(why):
        return [{"result": NOT_TRIED, "why": why}] * (len(steps) - len(results))
    try:
        with leased(name, site) as got:
            browser = Browser(got["webdriver"], got["capabilities"])
            try:
                if slow:
                    browser.slow(slow)
                broken = None
                for n, step in enumerate(steps, 1):
                    if broken and not step.get("apart"):
                        results.append({"result": NOT_TRIED, "why": f"step {broken} broke"})
                        continue
                    results.append(one_step(browser, site, step, secrets, out / f"{n}-{number}.png", slow))
                    if results[-1]["result"] == BROKEN:
                        broken = broken or n
                    if results[-1].pop("silent", False):
                        return browser.name, results + rest(f"the browser was lost in step {n}")
            finally:
                with contextlib.suppress(Refused, Silent):
                    browser.quit()
            return browser.name, results
    except (SessionError, Refused, Silent) as e:
        return "", results + rest(f"it didn't start: {e}")


STYLE = """
:root { color-scheme: light dark; --back: #fff; --fore: #1c1c1e; --soft: #56565c; --card: #f3f3f5; --line: #85858c; --link: #0a56b8; --bad: #a61b1b; --good: #17652f; --onfore: #fff }
@media (prefers-color-scheme: dark) { :root { --back: #131315; --fore: #ececef; --soft: #aeaeb6; --card: #212124; --line: #7c7c85; --link: #86b7ff; --bad: #ff9c94; --good: #86d99c; --onfore: #131315 } }
* { box-sizing: border-box }
body { margin: 0 auto; max-width: 1500px; padding: 12px; font: 1rem/1.45 system-ui, sans-serif; color: var(--fore); background: var(--back); overflow-wrap: anywhere }
h1 { font-size: 1.4rem; line-height: 1.2; margin: 4px 0 8px } h2 { font-size: 1.15rem; margin: 18px 0 8px } h3 { font-size: 1rem; margin: 0 } p { margin: 6px 0 }
a { color: var(--link) } a:focus-visible, .wide:focus-visible { outline: 3px solid var(--link); outline-offset: 2px } small { color: var(--soft); font-size: .875rem; font-weight: 400 }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr)); gap: 12px }
.card { border: 2px solid var(--bad); border-radius: 10px; padding: 10px 12px } .card.off { border: 2px dashed var(--line) }
img { display: block; max-width: 100%; border: 1px solid var(--line); margin-top: 8px } .card img { max-height: 420px } td img { max-height: 120px; max-width: 160px }
.is { display: inline-block; padding: 1px 8px; border-radius: 6px; font-weight: 600; white-space: nowrap; border: 2px solid var(--good); color: var(--good) }
.is.broken { border-color: var(--bad); background: var(--bad); color: var(--onfore) } .is.off { border: 2px dashed var(--fore); color: var(--fore) }
.wide { overflow-x: auto } table { border-collapse: collapse; width: 100% }
th, td { border: 1px solid var(--line); padding: 8px; text-align: left; vertical-align: top; min-width: 130px } thead th { background: var(--card) }
"""
MARKS = {WORKS: ("works", "&#10003;"), BROKEN: ("broken", "&#10007;"), NOT_TRIED: ("off", "&#8211;")}


def sentence(columns):
    every = [r["result"] for c in columns for r in c["results"]]
    said = []
    for what in (BROKEN, NOT_TRIED):
        on = [(c["target"], sum(r["result"] == what for r in c["results"])) for c in columns]
        if what in every:
            said.append(f"{every.count(what)} of {len(every)} {what}: "
                        + ", ".join(f"{n} on {t}" for t, n in on if n))
    return "; ".join(said) or f"All {len(every)} work"


def pace(report):
    if not report["slow_ms"]:
        return "taps not slowed"
    tapped = [r for c in report["targets"] for r in c["results"] if "taps" in r]
    late, told = (sum(r[k] for r in tapped if "late" in r) for k in ("late", "taps"))
    unknown = sum(r["taps"] for r in tapped) - told
    return (f"{late} of {told} taps met a page kept busy for {report['slow_ms']} ms"
            + (f", not known for {unknown} more" if unknown else ""))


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
        for r in [c["results"][n - 1]] if r["result"] == BROKEN)
    unstarted = "\n".join(
        f'<section class="card off"><h3>All of {c["target"]}</h3>{mark(r)}{why(r)}</section>'
        for c in columns for r in c["results"][:1] if r["result"] == NOT_TRIED)
    head = "".join(f'<th scope="col">{c["target"]}<br><small>{escape(c["browser"])}</small></th>'
                   for c in columns)
    rows = "\n".join(
        f'<tr><th scope="row">{n}. {escape(step)}</th>' + "".join(
            f"<td>{mark(r)}{why(r)}{pic(r, step, c['target'])}</td>"
            for c in columns for r in [c["results"][n - 1]]) + "</tr>"
        for n, step in enumerate(steps, 1))
    digest = base64.b64encode(hashlib.sha256(STYLE.encode()).digest()).decode()
    problems = f'<h2>Problems</h2><div class="cards">{broken}{unstarted}</div>'
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'sha256-{digest}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escape(report["walk"])}: {report["summary"]}</title>
<style>{STYLE}</style>
</head>
<body>
<header><h1>{report["summary"]}</h1><p><small>{escape(report["walk"])}, {report["date"]}, {pace(report)}</small></p></header>
<main>
{problems if broken or unstarted else ""}
<h2>Every step</h2>
<div class="wide" tabindex="0" role="region" aria-label="Every step, on every target">
<table><thead><tr><th scope="col">Step</th>{head}</tr></thead><tbody>
{rows}
</tbody></table></div>
</main>
</body>
</html>
"""


def run(a, secrets):
    site, steps = read(a.walk)
    if len({*a.on}) < len(a.on):
        raise SessionError("each target is walked once")
    for name in a.on:
        if not re.fullmatch(r"\w[\w-]*", name):
            raise SessionError(f"no target {name!r}")
    for step in steps:
        if isinstance(step.get("type"), dict):
            secrets.read(step["type"]["secret"])
    try:
        a.out.mkdir(parents=True, exist_ok=True)
        if any(a.out.iterdir()):
            raise SessionError(f"{a.out} isn't empty")
    except OSError as e:
        raise SessionError(f"{a.out}: {e.strerror}") from None
    columns = []
    for number, name in enumerate(a.on, 1):
        browser, results = walk_on(name, number, site, steps, secrets, a.out, a.slow)
        columns.append({"target": name, "browser": browser, "results": results})
    report = secrets.clean({"walk": a.walk.stem, "date": time.strftime("%Y-%m-%d %H:%M %Z"),
                            "summary": sentence(columns), "slow_ms": a.slow,
                            "steps": [s["name"] for s in steps],
                            "targets": columns})
    for r in (r for c in report["targets"] for r in c["results"] if "why" in r):
        r["why"] = r["why"].split("\n")[0]      # a driver's stack follows
    (a.out / "results.json").write_text(json.dumps(report, indent=2) + "\n")
    (a.out / "index.html").write_text(html(report), encoding="utf-8")
    print(f"{report['summary']} ({pace(report)})\n{a.out / 'index.html'}")
    every = [r["result"] for c in columns for r in c["results"]]
    return 1 if BROKEN in every else 2 if NOT_TRIED in every else 0


def busy_ms(text):
    if not text.isdecimal() or not 0 < int(text) <= 2000:
        raise argparse.ArgumentTypeError(f"milliseconds, 1 to 2000, not {text}")
    return int(text)


def main(argv):
    p = argparse.ArgumentParser(prog="shotbox walk", description="Take the same steps in each "
                                "target's browser, and make one page of how it went: docs/walk.md.",
                                epilog="Exits 0 if all works, 1 if anything is broken, 2 if "
                                "anything wasn't tried for another reason.")
    p.add_argument("walk", type=Path, metavar="WALK.toml")
    p.add_argument("--on", action="append", required=True, metavar="TARGET",
                   help="a target of the config's (repeatable)")
    p.add_argument("--out", type=Path, required=True, metavar="DIR", help="a new or empty folder")
    p.add_argument("--slow", type=busy_ms, nargs="?", const=SLOW_MS, default=0, metavar="MS",
                   help=f"keep the page busy for so long at each tap, as a slow phone is ({SLOW_MS}); "
                   "Chrome only")
    secrets = Secrets()
    try:
        return run(p.parse_args(argv), secrets)
    except Exception as e:      # whatever it is may quote what was typed
        said = str(e) if isinstance(e, SessionError) else repr(e)
        sys.stderr.write(f"shotbox: {secrets.clean(said)}\n")
        return 2
