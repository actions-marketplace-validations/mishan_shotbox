#!/usr/bin/env python3
"""shotbox click --expect-change: what passes, what fails and what isn't
clicked at all. test/expect_test.py SHOTBOX, with GTK 3."""

import subprocess
import sys
import tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here.parent))
from shotbox.screen import Unchanged  # noqa: E402
from shotbox.session import Session  # noqa: E402

sb, fails = sys.argv[1], 0
WIDTH, HEIGHT = 120, 60

# Each button is WIDTH by HEIGHT, in a row; clicks are printed.
APP = """
import sys, gi
gi.require_version("Gdk", "3.0")
gi.require_version("Gtk", "3.0")
from gi.repository import Gdk, GLib, Gtk
css = Gtk.CssProvider()
css.load_from_data(b"* { transition: none; } .late:hover { transition: background 1ms linear 600ms; }"
                   b" button:hover { background: #fc8; } .late:hover { background: #8cf; }")
Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(), css, 800)
box, said = Gtk.Box(), Gtk.Label(label="closed")
other = Gtk.Window(title="other")
other.add(Gtk.Label(label="Outside the window that was clicked"))
other.move(300, 150)
def say(text, after=0, back=0):
    def now():
        said.set_text(text)
        if back:
            GLib.timeout_add(back, lambda: said.set_text("closed"))
    GLib.timeout_add(after, now) if after else now()
def clicked(b):
    name = b.get_label()
    print(name, flush=True)
    {"dead": lambda: 0, "late": lambda: 0, "tip": lambda: 0, "live": lambda: say("opened"),
     "slow": lambda: say("opened", 1000), "flash": lambda: say("saved", 0, 150),
     "other": other.show_all,
     "quit": Gtk.main_quit}[name]()
for name in sys.argv[1].split(","):
    b = Gtk.Button(label=name)
    b.set_size_request(%d, %d)
    b.get_style_context().add_class(name)
    if name == "tip":
        b.set_tooltip_text("A tooltip, which a click takes away")
    b.connect("clicked", clicked)
    box.add(b)
box.add(said)
if "ticks" in sys.argv:
    n = iter(range(10**6))
    tick = Gtk.Label(label="tick")
    GLib.timeout_add(1000, lambda: tick.set_text("tick %%d" %% next(n)) or True)
    box.add(tick)
w = Gtk.Window(title="expect")
w.add(box)
places = {"moves": [(300, 100)], "dodges": [(300, 100), (0, 0)] * 50}.get(sys.argv[-1], [])
def moves(b, e):   # as it's hovered
    if places:
        GLib.timeout_add(500, w.move, *places.pop(0))
box.get_children()[0].connect("enter-notify-event", moves)
w.connect("destroy", Gtk.main_quit)
w.show_all()
Gtk.main()
""" % (WIDTH, HEIGHT)
NAMES = ["dead", "late", "tip", "live", "slow", "flash", "other", "quit"]


def ok(good, what, got=""):
    global fails
    print(("ok    " if good else "FAIL  ") + what + ("" if good else f": {got}"))
    fails += not good


def at(name):
    return NAMES.index(name) * WIDTH + WIDTH // 2, HEIGHT // 2


def session(wayland):
    return Session(wayland=wayland, size=(1280, 300))


with tempfile.TemporaryDirectory() as tmp:
    for wayland in [False, True] if "--wayland" in sys.argv else [False]:
        how = "wayland: " if wayland else ""
        for name, secs, changes in [("dead", 1, False), ("late", 1, False), ("tip", 1, False),
                                    ("flash", 1, False), ("live", 5, True), ("slow", 5, True),
                                    ("other", 5, True), ("quit", 5, True)]:
            log = Path(tmp, "log")
            log.unlink(missing_ok=True)
            with session(wayland) as s:
                s.spawn([sys.executable, "-c", APP, ",".join(NAMES)], log=str(log))
                s.wait_window("expect")
                s.wait_stable()
                try:
                    got = s.click(*at(name), window="expect", expect_change=secs) is None
                except Unchanged as e:
                    got = str(e)
                clicked = [w for w in log.read_text().split() if w in NAMES]
                ok(clicked == [name] and (got is True if changes else "no change" in str(got)),
                   f"{how}click --expect-change: {name}, {'a change' if changes else 'none'}",
                   (got, clicked))

        def cli(*args, app, wayland=wayland):
            log = Path(tmp, "log")
            log.unlink(missing_ok=True)
            with session(wayland) as s:
                s.spawn([sys.executable, "-c", APP, *app], log=str(log))
                s.wait_window("expect")
                p = subprocess.run([sys.executable, sb, *args], env=s.env, capture_output=True,
                                   text=True, timeout=60)
                return p.returncode, p.stderr.strip(), log.read_text().split().count("live")
        live, dead = ("click", "60", "30"), ("click", "180", "30")
        for what, args, app, want in [
            ("a change", [*live, "--expect-change"], ["live,dead"], (0, "", 1)),
            ("none", [*dead, "--expect-change", "1"], ["live,dead"], (1, "clicked 180,30, and no change", 0)),
            ("a screen that ticks", [*live, "--expect-change"], ["live,dead", "ticks"],
             (2, "nothing was clicked", 0)),
            *([] if wayland else [("a window that moves as it's hovered", [
                *live, "--window", "expect", "--expect-change"], ["live,dead", "moves"], (0, "", 1)),
                ("one that moves each time", [*live, "--window", "expect", "--expect-change"],
                 ["live,dead", "dodges"], (2, "nothing was clicked", 0))]),
            ("no such window", [*live, "--window", "nosuch", "--expect-change"], ["live,dead"],
             (2, "nosuch", 0)),
            ("with --hold", [*live, "--hold", "1", "--expect-change"], ["live,dead"],
             (2, "not --hold, --down or --up", 0)),
        ]:
            st, err, clicks = cli(*args, app=app)
            ok((st, clicks) == (want[0], want[2]) and want[1] in err,
               f"{how}click --expect-change: {what}: exit {want[0]}", (st, err, clicks))
with session(False) as s:
    env = s.env
    env["SHOTBOX_SCRATCH"] = tempfile.gettempdir()
p = subprocess.run([sys.executable, sb, "click", "1", "1", "--expect-change"], capture_output=True,
                   text=True, env=env)
ok(p.returncode == 2 and "Traceback" not in p.stderr, "click --expect-change: a session that's ended: exit 2",
   (p.returncode, p.stderr))
p = subprocess.run([sys.executable, sb, "click", "1", "1", "--expect-change"], capture_output=True,
                   text=True, env={"PATH": "/usr/bin:/bin"})
ok(p.returncode == 2 and "only works inside" in p.stderr, "click --expect-change: no session: exit 2",
   (p.returncode, p.stderr))
sys.exit(bool(fails))
