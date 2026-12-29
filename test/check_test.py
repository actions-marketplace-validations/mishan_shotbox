#!/usr/bin/env python3
"""shotbox check: what it says of a window with one problem of each kind
and more, and that what it couldn't check never passes.
test/check_test.py SHOTBOX, with GTK 4 and an accessibility bus."""

import contextlib
import json
import shlex
import subprocess
import sys
import tempfile
import time
from pathlib import Path

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here.parent))
from shotbox import __main__ as cli, xtest  # noqa: E402
from shotbox.check import known  # noqa: E402
from shotbox.screen import Screen, SessionError  # noqa: E402
from shotbox.session import Session  # noqa: E402
from shotbox.x import windows as x_windows  # noqa: E402

sb, app, fails = sys.argv[1], str(here / "a11y_app.py"), 0
tmp = tempfile.TemporaryDirectory()
listed = Path(tmp.name) / "known"


def ok(good, what, got=""):
    global fails
    print(("ok    " if good else "FAIL  ") + "check: " + what + ("" if good else f": {got}"))
    fails += not good


def run(*args):
    p = subprocess.run([sys.executable, sb, *args], capture_output=True, text=True, timeout=180)
    return p.returncode, p.stdout, p.stderr


def check(*args, cmd=(app,), window="a11y-test"):
    """Its status, its JSON, and what it said on stderr."""
    st, out, err = run("check", "--window", window, "--json", *args, "--", *cmd)
    return st, json.loads(out) if out else None, err


@contextlib.contextmanager
def lasting(*cmd):
    """The name of a session left open, with `cmd` in it."""
    name = run("start", "--a11y")[1].strip().splitlines()[-1]
    try:
        run("spawn", "--session", name, "--", *cmd)
        yield name
    finally:
        run("stop", name)


def kinds(problems):
    return [n["check"] for n in problems]


# --- the list of known problems ---------------------------------------------

for text, want in [
    ("# Flat.\nname: a\ncontrast: b: c\n", [("name", "a", "Flat."), ("contrast", "b: c", "Flat.")]),
    ("# One,\n# two.\nname: a\n# Three.\nfocus: b", [("name", "a", "One, two."), ("focus", "b", "Three.")]),
    ("\n\n  # Why.\n  name:   a b  \n", [("name", "a b", "Why.")]),
    ("# Why.\nname: a#b", [("name", "a#b", "Why.")]),
    ("", []),
    ("name: a", ":1: no reason"),
    ("# Why.\nname: a\n\nname: b", ":4: no reason"),
    ("#\nname: a", ":2: no reason"),
    ("# Why.\nname:", ":2: not `CHECK: REGEX`"),
    ("# Why.\nlint: a", ":2: not `CHECK: REGEX`"),
    ("# Why.\nname: (", ":2: '(' isn't a regex"),
]:
    listed.write_text(text)
    try:
        got = known(str(listed))
    except SessionError as e:
        got = str(e)
    ok(want in got if isinstance(want, str) else got == want, f"--known {text!r}", got)

# --- what it finds -----------------------------------------------------------

FOUND = ["name"] * 3 + ["contrast", "focus"]
st, out, err = run("check", "--window", "a11y-test", "--", app, "faint")
ok(st == 1 and out.startswith("5 problems: 3 name, 1 contrast, 1 focus\n")
   and [line.split()[0] for line in out.splitlines()[1:6]] == FOUND
   and 'label "Faint words" @' in out,
   "each problem a line, of its control, after how many", (st, out, err))

listed.write_text('# Why.\nname: with no name\ncontrast: ^label "Faint words"\nfocus: ^panel ""\nname: nowhere')
st, got, err = check("--known", str(listed), cmd=(app, "faint"))
ok(st == 0 and got["problems"] == [] and kinds(got["known"]) == FOUND
   and {n["why_known"] for n in got["known"]} == {"Why."} and got["unused"] == ["name: nowhere"],
   "what's known doesn't fail, and is still said; what matched nothing is too", (st, got, err))

listed.write_text("# Why.\nname: Faint words\nfocus: Faint words")
st, got, err = check("--known", str(listed), "--skip", "focus", cmd=(app, "faint"))
ok(st == 1 and kinds(got["problems"]) == FOUND[:4] and got["skipped"] == ["focus"]
   and got["unused"] == ["name: Faint words"],
   "known in one check isn't in another; one skipped isn't looked at, nor its known unused", (st, got, err))

listed.write_text("# Why.\nfocus: ^text .*: stuck in a text view")
only = ("--skip", "name", "--skip", "contrast", "--known", str(listed))
st, got, err = check(*only[:4], cmd=(app, "trap"))
ok(st == 1 and [(n.get("role"), n["problem"][:5]) for n in got["problems"]] == [("text", "stuck")],
   "a trap is a problem, of the control it's in", (st, got, err))
st, got, err = check(*only, cmd=(app, "trap"))
ok(st == 0 and kinds(got["known"]) == ["focus"], "a trap can be known, by its control", (st, got, err))
st, got, err = check("--skip", "name", "--skip", "contrast", cmd=(app, "one"))
ok(st == 0 and got["counts"]["not measured"] == 1,
   "the one control there is never loses the focus: not measured, not a failure", (st, got, err))

# --- what it couldn't check -------------------------------------------------

BLANK = """
import sys, gi
gi.require_version("Gtk", "4.0")
from gi.repository import GLib, Gtk
w = Gtk.Window(title="blank")
box = Gtk.Box()
w.set_child(box)
if "closes" in sys.argv:
    first, second = Gtk.Button(label="First"), Gtk.Button(label="Second")
    box.append(first)
    box.append(second)
    focus = Gtk.EventControllerFocus()
    focus.connect("enter", lambda c: loop.quit())
    second.add_controller(focus)
w.present()
loop = GLib.MainLoop()
loop.run()
"""
for what, args, cmd, window, unchecked in [
    ("a window with nothing on the accessibility bus", ("--timeout", "3"),
     ("env", "GTK_A11Y=none", app), "a11y-test", ["name", "contrast", "focus"]),
    ("no text or icon to measure", ("--skip", "focus"),
     (sys.executable, "-c", BLANK), "blank", ["contrast"]),
    ("a walk that isn't round in --max", ("--skip", "name", "--skip", "contrast", "--max", "1"),
     (app, "fixed"), "a11y-test", ["focus"]),
    ("a window that closes as it's walked", ("--skip", "name", "--skip", "contrast"),
     (sys.executable, "-c", BLANK, "closes"), "blank", ["focus"]),
]:
    st, got, err = check(*args, cmd=cmd, window=window)
    ok(st == 2 and got and list(got["unchecked"]) == unchecked and got["problems"] == [],
       f"{what}: 2, not 0", (st, got, err))
    if "--max" in args:
        ok("--max" in got["unchecked"]["focus"], "a walk cut short says how to go further", got)

# When the window goes can't be timed from here, so the walk is told it has.
real = Screen.focus_window
try:
    with Session(a11y=True) as s:
        s.spawn([app, "faint"])

        for error in SessionError("no window"), xtest.XError("BadWindow"):
            def closed(self, name, error=error):
                raise error
            Screen.focus_window = closed
            got = s.check("a11y-test", skip=["contrast"])
            ok(kinds(got["problems"]) == ["name"] * 3 and got["unchecked"] == {"focus": str(error)},
               f"a window gone before the walk ({error}): what was found first is kept", got)
finally:
    Screen.focus_window = real

# A contrast check that dies as it writes its answer, a toolkit's warning last.
real, dies = cli.self_command, """
[ "$2" = contrast ] || exec "$0" "$@"
printf '{"problems": ['
printf 'shotbox: it broke\\nGtk-WARNING: noise\\n' >&2
exit 1
"""
wrap = Path(tmp.name) / "wrap"
try:
    with Session(a11y=True) as s:
        s.spawn([app, "faint"])
        cmd = real()
        wrap.write_text("#!/bin/sh\n" + dies.replace('"$0"', shlex.join(cmd)))
        wrap.chmod(0o755)
        cli.self_command = lambda: [str(wrap)]
        got = s.check("a11y-test", skip=["focus"])
        ok(kinds(got["problems"]) == ["name"] * 3 and got["unchecked"] == {"contrast": "it broke"},
           "a check that dies part way: why, and what the others found", got)
finally:
    cli.self_command = real

two = """
import gi
gi.require_version("Gtk", "4.0")
from gi.repository import GLib, Gtk
for title in ("same one", "same two"):
    Gtk.Window(title=title, child=Gtk.Button(label=title)).present()
GLib.MainLoop().run()
"""
st, got, err = check(cmd=(sys.executable, "-c", two), window="same two")
ok(st in (0, 1) and got["unchecked"] == {}, "one window of two", (st, got, err))
with lasting(sys.executable, "-c", two) as name:
    for title in ("same one", "same two"):
        run("--session", name, "wait", "window", title)
    got = run("--session", name, "check", "--window", "same.*")
ok(got[0] == 2 and "2 windows match" in got[2], "two windows matched: 2, naming them", got)

# A program's name, set, names its tooltip's window too, which isn't a second.
tipped = """
import gi
gi.require_version("Gtk", "4.0")
from gi.repository import GLib, Gtk
GLib.set_application_name("tipped")
Gtk.Window(title="tipped", default_width=300, default_height=200,
           child=Gtk.Button(label="Tipped", tooltip_text="A tip")).present()
GLib.MainLoop().run()
"""
with Session(a11y=True) as s:
    s.spawn([sys.executable, "-c", tipped])
    s.wait_window("tipped")
    for at in (140, 150):
        s.move(at, at - 50)
        time.sleep(1)
    shown = [w for w in x_windows(s.env) if w[1] == "tipped" and w[2] > 1]
    try:
        got = s.check("tipped", skip=["contrast", "focus"])
    except SessionError as e:
        got = {"unchecked": str(e)}
ok(len(shown) == 2 and got["unchecked"] == {}, "a tooltip named as its window is: one window", (shown, got))

# Nothing's drawn in a text view with nothing in it, whatever it's named.
empty = """
import gi
gi.require_version("Gtk", "4.0")
from gi.repository import GLib, Gtk
box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
box.append(Gtk.Label(label="News"))
for text in ("", "Some words"):
    view = Gtk.TextView(editable=False)
    view.get_buffer().set_text(text)
    view.update_property([Gtk.AccessibleProperty.LABEL], ["Unread news"])
    view.set_size_request(300, 90)
    box.append(view)
Gtk.Window(title="empty", child=box).present()
GLib.MainLoop().run()
"""
st, got, err = check("--skip", "name", "--skip", "focus", cmd=(sys.executable, "-c", empty), window="empty")
ok(st == 0 and got["problems"] == [] and got["counts"]["not measured"] == 1,
   "an empty text view isn't measured, but one with text is looked at", (st, got, err))

# Keys go to a modal dialog, not the window behind it, so it can't be walked.
behind = """
import gi
gi.require_version("Gtk", "4.0")
from gi.repository import GLib, Gtk
w = Gtk.Window(title="behind", child=Gtk.Button(label="Behind"), default_width=300)
w.present()
d = Gtk.Window(title="Settings", modal=True, transient_for=w, child=Gtk.Button(label="Close"))
d.present()
GLib.MainLoop().run()
"""
st, got, err = check("--skip", "name", "--skip", "contrast", cmd=(sys.executable, "-c", behind),
                     window="behind")
ok(st == 2 and got["problems"] == [] and "Settings" in got["unchecked"].get("focus", ""),
   "a window behind a modal dialog isn't walked: 2, naming the dialog", (st, got, err))

st, got, err = check(cmd=("sh", "-c", "echo boom; exit 3"))
ok(st == 2 and "status 3" in err and "boom" in err, "a program that exits: 2, with what it said", (st, err))
listed.write_text("name: a")
st, got, err = check("--known", str(listed), cmd=("touch", f"{tmp.name}/ran"))
ok(st == 2 and "no reason" in err and not Path(tmp.name, "ran").exists(),
   "a bad --known: 2, before anything's started", (st, err))
st, got, err = check("--skip", "name", "--skip", "contrast", "--skip", "focus")
ok(st == 2 and "all of it" in err, "everything skipped: 2", (st, err))
st, out, err = run("exec", "--", sys.executable, sb, "check", "--window", "x")
ok(st == 2 and "no display" in err, "a session with no display: 2", (st, err))
st, out, err = run("check", "--window", "x", "--env", "FOO", "--", "true")
ok(st == 2 and "NAME=VALUE" in err, "a bad --env: 2", (st, err))
st, out, err = run("check", "--window", "x")
ok(st == 2 and "only works inside" in err, "no COMMAND and no session: 2", (st, err))

# --- a session that's open ----------------------------------------------------

with lasting(app, "faint") as name:
    st, out, err = run("--session", name, "check", "--window", "a11y-test", "--skip", "contrast")
    st2, out2, err2 = run("--session", name, "check", "--window", "a11y-test", "--skip", "contrast")
    ok(st == st2 == 1 and out == out2 and out.startswith("4 problems: 3 name, 1 focus"),
       "in an open session, the same twice", (st, out, err, st2, out2, err2))
    st, out, err = run("--session", name, "check", "--window", "a11y-test", "--", app)
    ok(st == 2 and "session of its own" in err, "--session with a COMMAND is refused", (st, err))

sys.exit(bool(fails))
