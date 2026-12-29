#!/usr/bin/env python3
"""shotbox.usage's slice for --usage: which slice it goes under, and,
where the user's systemd makes slices, that one started in a capped slice
of its own nests there, capped. test/usage_test.py."""

import json
import os
import shutil
import subprocess
import sys
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from shotbox import usage  # noqa: E402

fails = 0


def check(ok, what):
    global fails
    print(("ok    " if ok else "FAIL  ") + what)
    fails += not ok


def inside():
    """Run in the test's slice: a Slice's programs, one over the cap, and
    one spared as the Slice closes, each said where it ran."""
    mine = Path(f"/proc/{os.getpid()}/cgroup").read_text().split("0::", 1)[1].split("\n")[0]
    if not (Path("/sys/fs/cgroup" + mine).parent / "memory.peak").exists():
        print(json.dumps({"skip": True}))
        return
    s = usage.Slice(f"t{os.getpid()}")
    spared = None
    try:
        where = subprocess.run(s.wrap(["cat", "/proc/self/cgroup"]), capture_output=True,
                               text=True).stdout
        big = subprocess.run(s.wrap([sys.executable, "-c", "x = b'x' * 256 * 2**20"]),
                             stderr=subprocess.DEVNULL).returncode
        spared = subprocess.Popen(s.wrap(["sleep", "60"]), stdin=subprocess.DEVNULL)
        end = time.monotonic() + 5
        while not s._holds(spared.pid) and time.monotonic() < end:
            time.sleep(0.02)
    finally:
        s.close(lambda: [spared.pid] if spared else [])
    after = Path(f"/proc/{spared.pid}/cgroup").read_text()
    spared.kill()
    print(json.dumps({"where": where, "big": big, "spared": after}))


if sys.argv[1:] == ["inside"]:
    inside()
    sys.exit(0)

uid = os.getuid()
user = f"0::/user.slice/user-{uid}.slice/user@{uid}.service"
for cgroup, want, what in [
        (f"{user}/job-3\\x2dab12.slice/job-3\\x2dab12.scope\n", "job-3\\x2dab12.slice",
         "a scope in a slice of its launcher's: that slice, escapes kept"),
        (f"{user}/small.slice/small-x.slice/run-r1.scope\n", "small-x.slice",
         "a scope in a nested slice: the innermost"),
        (f"{user}/__job.slice/run-r1.scope\n", "_job.slice",
         "a slice named with a leading _: the unit's name, not its cgroup's"),
        (f"{user}/small.slice/job.service\n", "small.slice",
         "a service: the slice it's in"),
        (f"1:name=systemd:/x\n{user}/small.slice/run-r1.scope\n", "small.slice",
         "only the unified hierarchy's line"),
        (f"{user}/app.slice/vte-spawn-1.scope\n", None, "a terminal, in app.slice: top level"),
        (f"{user}/session.slice/vte-spawn-1.scope\n", None,
         "a terminal, in session.slice: top level"),
        (f"{user}/background.slice/x.service\n", None, "background.slice: top level"),
        (f"{user}/app.slice/app-org.gnome.Terminal.slice/vte-spawn-1.scope\n", None,
         "an app's own slice under app.slice: top level"),
        (f"{user}/init.scope\n", None, "the user manager's own scope: no slice, top level"),
        (f"0::/user.slice/user-{uid}.slice/session-4.scope\n", None,
         "an ssh login, not under the user manager: top level"),
        (f"0::/user.slice/user-{uid + 1}.slice/user@{uid + 1}.service/small.slice/r.scope\n",
         None, "another user's manager: top level"),
        ("0::/system.slice/x.service\n", None, "a system service: top level"),
        ("1:name=systemd:/user.slice/small.slice\n", None, "no unified hierarchy: top level"),
]:
    got = usage.parent(cgroup, uid)
    check(got == want, f"parent: {what}" + ("" if got == want else f": {got!r}"))

# Live: a test-owned slice, capped, with this test in a scope in it; one
# named with a leading _ too, whose cgroup systemd names with one more.
ctl = ["systemctl", "--user"]


def live(test):
    """True where the user's systemd let the test cap a slice."""
    if not shutil.which("systemctl") or subprocess.run(
            [*ctl, "set-property", "--runtime", test, "MemoryMax=96M", "MemorySwapMax=0"],
            stderr=subprocess.DEVNULL).returncode != 0:
        print("skip  a Slice nested in its launcher's slice: no user systemd to set a slice's caps")
        return False
    cgroup = "_" + test if test.startswith("_") else test
    try:
        out = subprocess.run(["systemd-run", "--user", "--scope", "--quiet", f"--slice={test}",
                              sys.executable, __file__, "inside"], capture_output=True,
                             text=True, timeout=60)
        try:
            got = json.loads(out.stdout)
        except ValueError:
            got = None
        if got and got.get("skip"):
            print("skip  a Slice nested in its launcher's slice: no slice with memory.peak")
            return False
        check(got is not None,
              f"a Slice in a capped slice ran ({test})" + ("" if got else f": {out.stderr.strip()}"))
        if got:
            check(f"/{cgroup}/" in got["where"],
                  f"a program goes under the slice shotbox was started in: {got['where'].strip()}")
            check(got["big"] == -9, f"a program over that slice's cap is killed: status {got['big']}")
            check(f"/{cgroup}/" in got["spared"] and "-finishing-" in got["spared"],
                  f"what finishes after the session stays in that slice: {got['spared'].strip()}")
    finally:
        for what in (["kill", "--signal=KILL"], ["stop"], ["revert"]):
            subprocess.run([*ctl, *what, test], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        # The scope of the program killed over the cap is left failed.
        failed = subprocess.run([*ctl, "list-units", "--failed", "--plain", "--no-legend"],
                                capture_output=True, text=True).stdout.splitlines()
        for unit in (line.split()[0] for line in failed if line.strip()):
            where = subprocess.run([*ctl, "show", "-P", "Slice", unit], capture_output=True,
                                   text=True).stdout
            if where.startswith(test.removesuffix(".slice")):
                subprocess.run([*ctl, "reset-failed", unit])
    return True


tag = uuid.uuid4().hex[:12]
if live(f"sbtest\\x2d{tag}.slice"):
    live(f"_sbtest\\x2d{tag}.slice")
sys.exit(fails > 0)
