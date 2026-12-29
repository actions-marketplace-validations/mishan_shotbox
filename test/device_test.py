#!/usr/bin/env python3
"""shotbox target's plugged-in Android devices, with a stand-in adb and
chromedriver: which can be leased, and that each is put back as it was.
test/device_test.py."""

import contextlib
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve()
sys.path.insert(0, str(HERE.parent.parent))
from shotbox import webdriver  # noqa: E402
from shotbox.device import Device  # noqa: E402

SB = str(HERE.parent.parent / "bin/shotbox")
SERIAL = "R5CT-SECRET"
ADB = """#!/usr/bin/env python3
import json, os, shlex, sys, time
from pathlib import Path
at = Path(__file__).with_name("device.json")
if at.with_name("slow").exists() and sys.argv[1:] == ["shell", "wm size"]:
    at.with_name("slow").unlink()
    time.sleep(2)
if at.with_name("hung").exists():
    time.sleep(30)
d = json.loads(at.read_text())
def keep():
    # Whole at once: the test reads it meanwhile.
    new = at.with_name(f"device.{os.getpid()}")
    new.write_text(json.dumps(d))
    new.replace(at)
args, said = sys.argv[1:], []
if args == ["devices"]:
    said = ["List of devices attached"] + ([f"{d['serial']}\\t{d['state']}"] if d["state"] else [])
elif d["state"] != "device" or os.environ["ANDROID_SERIAL"] != d["serial"]:
    sys.exit(f"adb: device '{d['serial']}' not found")
elif args[0] == "reverse":
    if args[1] == "--list":
        said = [f"UsbFfs {a} {b}" for a, b in d["ports"].items()]
    elif args[1] == "--remove":
        del d["ports"][args[2]]
    else:
        d["ports"][args[1]] = args[2]
elif args[0] == "forward":
    if args[1] == "--list":
        said = [f"{s} {a} {b}" for s, a, b in d["forwards"]]
    else:
        d["forwards"] = [f for f in d["forwards"] if f[1] != args[2]]
elif args[0] == "exec-out":
    said = ["png"]
for one in " ".join(args[1:]).split(";") if args[0] == "shell" else []:
    w = shlex.split(one)
    if w[:2] == ["settings", "get"]:
        said.append(d["settings"].get(w[3], "null"))
    elif w[:2] == ["settings", "put"] and d["guarded"]:
        keep()
        sys.exit("SecurityException: writing to settings requires:android.permission.WRITE_SECURE_SETTINGS\\n\\tat a.b")
    elif w[:2] == ["settings", "put"]:
        d["settings"][w[3]] = w[4]
    elif w[:2] == ["settings", "delete"]:
        d["settings"].pop(w[3], None)
    elif w[:3] == ["cmd", "uimode", "night"]:
        d["night"] = (w[3:] or [d["night"]])[0]
        said.append("Night mode: " + d["night"])
    elif w[:3] == ["svc", "power", "stayon"]:
        d["settings"]["stay_on_while_plugged_in"] = "15"
    elif w == ["wm", "size"]:
        said.append("Physical size: " + d["size"])
    elif w == ["dumpsys", "trust"]:
        said.append(f"deviceLocked={d['locked']}")
    elif w[:2] == ["input", "tap"]:
        d["question"] = False
    elif w[:2] == ["uiautomator", "dump"] and d["question"]:
        said.append('<node text="Allow while visiting the site" resource-id="" bounds="[0,0][9,9]"/>')
d["calls"].append(args)
keep()
print("\\n".join(said))
"""
DRIVER = """#!/usr/bin/env python3
import http.server, json, os, subprocess, sys, time
from pathlib import Path
at = Path(__file__).with_name("asked.json")
port = int(sys.argv[1].partition("=")[2])
if at.with_name("taken").exists():      # by another, before it could be ours
    at.with_name("taken").unlink()
    at.with_name("decoy").write_text(str(port))
    subprocess.Popen([sys.executable, "-m", "http.server", "--bind", "127.0.0.1", str(port)])
    time.sleep(1)
    sys.exit(1)
at.with_name("port").write_text(str(port))
at.with_name("pid").write_text(str(os.getpid()))
class Driver(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        value = {"ready": True, "sessionId": "1"}
        if self.path.split("?")[0].rstrip("/") == "/session":
            at.write_bytes(body)
            serial = json.loads(body)["capabilities"]["alwaysMatch"]["goog:chromeOptions"][
                "androidDeviceSerial"]
            value["device"] = serial
            subprocess.run([Path(__file__).with_name("adb"), "shell",
                            "settings put global debug_app com.android.chrome; settings put global wait_for_debugger 0"],
                           env={"ANDROID_SERIAL": serial, "PATH": "/usr/bin:/bin"})
        said = json.dumps({"value": "pressed" if self.path.endswith("/title") else value}).encode()
        self.send_response(500 if at.with_name("broken").exists() else 200)
        self.send_header("Content-Length", str(len(said)))
        self.end_headers()
        self.wfile.write(said)
    do_GET = do_DELETE = do_POST
http.server.HTTPServer(("127.0.0.1", port), Driver).serve_forever()
"""
ARGS = {"text-size": "1.5", "rotate": "landscape", "theme": "dark", "permission": "allow"}
SAYS = {None: "not plugged in", "unauthorized": "allow USB debugging", "offline": "offline"}
fails = 0


def check(ok, what):
    global fails
    print(("ok    " if ok else "FAIL  ") + what, flush=True)
    fails += not ok


class Bench:
    def __init__(self, tmp):
        self.tmp, self.said = tmp, ""
        for name, text in (("adb", ADB), ("chromedriver", DRIVER)):
            (tmp / name).write_text(text)
            (tmp / name).chmod(0o755)
        (tmp / "conf/shotbox").mkdir(parents=True)
        (tmp / "conf/shotbox/targets.toml").write_text(
            f'[tablet]\nkind = "android-device"\nserial = "{SERIAL}"\n'
            f'adb = "{tmp}/adb"\nchromedriver = "{tmp}/chromedriver"\n')
        device = {"serial": SERIAL, "state": "device", "locked": 0, "size": "1600x2560",
                       "night": "auto", "ports": {"tcp:8000": "tcp:9", "tcp:7": "tcp:7"},
                       "forwards": [[SERIAL, "tcp:5", "tcp:5"]],
                       "settings": {"user_rotation": "3", "font_scale": "1.15", "debug_app": ""}, "question": False,
                       "guarded": False, "calls": []}
        (tmp / "device.json").write_text(json.dumps(device))

    def write(self, **changes):
        at = self.tmp / "device.json"
        at.write_text(json.dumps(json.loads(at.read_text()) | changes))

    def now(self):
        d = json.loads((self.tmp / "device.json").read_text())
        return {k: v for k, v in d.items() if k not in ("calls", "question")}, d["calls"]

    def env(self):
        return dict(os.environ, XDG_CONFIG_HOME=str(self.tmp / "conf"),
                    XDG_STATE_HOME=str(self.tmp / "state"))

    def sb(self, *args):
        r = subprocess.run([SB, "target", *args], capture_output=True, text=True, timeout=60,
                           env=self.env())
        self.said += r.stdout + r.stderr
        return r

    def up(self, *args):
        r = self.sb("up", "tablet", "--port", "8000", "--port", "8001", *args)
        return json.loads(r.stdout) if r.returncode == 0 else sys.exit(f"up: {r.stderr}")


def refused(b):
    for state, says in SAYS.items():
        b.write(state=state)
        r = b.sb("up", "tablet")
        check(r.returncode and says in r.stderr and says in b.sb("list").stdout,
              f"a device that's {state or 'absent'} is refused, saying {says!r}")
    b.write(state="device", locked=1)
    r = b.sb("up", "tablet")
    check(r.returncode and "unlock it by hand" in r.stderr, "a locked one is refused")
    changes = [c for c in b.now()[1] if c != ["devices"] and "dumpsys" not in c[-1]]
    check(not changes, f"and nothing is changed on any: {changes}")
    b.write(locked=0)
    r = b.sb("up", "tablet", "--proxy", "8000")
    check(r.returncode and "can't be kept to a proxy" in r.stderr, f"a proxy it wouldn't keep to is refused: {r.stderr}")
    listed = json.loads(b.sb("list", "--json").stdout)
    check([(t["sealed"], t["why_not"]) for t in listed] == [(False, None)], f"one that's ready isn't called sealed: {listed}")
    b.write(guarded=True)
    before = b.now()[0]
    r = b.sb("up", "tablet")
    check(r.returncode and "permission monitoring" in r.stderr and "\tat " not in r.stderr,
          f"one that guards its settings is refused, saying what to turn off: {r.stderr}")
    check(b.now()[0] == before, "and is left as it was")
    b.write(guarded=False)
    (b.tmp / "hung").touch()
    began = time.monotonic()
    r = b.sb("list")
    (b.tmp / "hung").unlink()
    check("no answer" in r.stdout and time.monotonic() - began < 15, f"one that hangs is given up on soon: {r.stdout}")


def put_back(b):
    before, _ = b.now()
    for action in Device.actions:
        lease = b.up()["lease"]
        during, calls = b.now()
        args = [str(b.tmp / "shot")] if action == "screenshot" else ARGS.get(action, "").split()
        b.write(question=action == "permission")
        did = b.sb("act", lease, action, *args)
        after, more = b.now()
        check(did.returncode == 0 and len(more) > len(calls), f"{action} is done: {did.stderr}")
        if action in ("text-size", "rotate", "theme"):
            check(after != during, f"{action} changes the device")
        check(during != before and during["ports"]["tcp:8001"] == "tcp:8001",
              "a lease has the ports asked for")
        b.sb("down", lease)
        check(b.now()[0] == before, f"down puts all back after {action}")

    lease = b.up()["lease"]
    b.sb("act", lease, "theme", "dark")
    unit = f"shotbox-target-{lease}"
    subprocess.run(["systemctl", "--user", "kill", "-s", "KILL", unit], check=True)
    end = time.monotonic() + 20
    while b.now()[0] != before and time.monotonic() < end:
        time.sleep(0.2)
    check(b.now()[0] == before, "so does a lease that's killed")
    b.sb("down", lease)

    lease = b.up()["lease"]
    (b.tmp / "slow").touch()
    late = subprocess.Popen([SB, "target", "act", lease, "rotate", "portrait"], env=b.env(),
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    end = time.monotonic() + 10
    while (b.tmp / "slow").exists() and time.monotonic() < end:
        time.sleep(0.05)
    b.sb("down", lease)
    late.wait(20)
    check(not (b.tmp / "slow").exists() and b.now()[0] == before, "and an action that a lease's end overtook")

    lease = b.up()["lease"]
    subprocess.run([sys.executable, "-m", "shotbox.targets", "restore", lease], check=True,
                   cwd=HERE.parent.parent, env=b.env())
    r = b.sb("act", lease, "rotate", "portrait")
    check(r.returncode and "has ended" in r.stderr and b.now()[0] == before,
          f"an action between that and the unit's end is refused: {r.stderr}")
    b.sb("down", lease)

    python = b.tmp / "100% mine/python3"
    python.parent.mkdir()
    python.symlink_to(sys.executable)
    r = subprocess.run([python, SB, "target", "up", "tablet"], capture_output=True, text=True, env=b.env())
    check(r.returncode == 0 and b.now()[0] != before, f"a Python in a folder with a space leases it: {r.stderr}")
    b.sb("down", "--all")
    check(b.now()[0] == before, "and puts it back")

    lease = b.up()["lease"]
    b.write(forwards=[*before["forwards"], [SERIAL, "tcp:6", "localabstract:chrome_devtools_remote"]])
    b.sb("down", lease)
    check(b.now()[0] == before, "and what the driver forwarded to Chrome")

    (b.tmp / "broken").touch()
    r = b.sb("up", "tablet")
    (b.tmp / "broken").unlink()
    check(r.returncode and b.now()[0] == before, "and an up that fails")

    lease = b.up()["lease"]
    during = b.now()[0]
    b.write(state=None)
    check("isn't put back" in b.sb("down", lease).stderr, "down says that an unplugged one isn't")
    left = [x for x in (b.tmp / "state/shotbox/targets").iterdir() if x.is_dir()]
    check(not left, f"though its scratch is gone: {left}")
    b.write(state="device")
    check(b.now()[0] == during != before, "which is then as it was left")
    b.sb("down", b.up()["lease"])
    check(b.now()[0] == before, "and is put back by the next lease")


def asked(url, body=None, **headers):
    try:
        with urllib.request.urlopen(urllib.request.Request(
                url, body, {k.replace("_", "-"): v for k, v in headers.items()})) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code


def one_lease(b):
    got = b.up()
    r = b.sb("up", "tablet")
    check(r.returncode and got["lease"] in r.stderr, "a device in use is refused, naming its lease")
    for url in got["webdriver"], f"http://127.0.0.1:{(b.tmp / 'port').read_text()}":
        check(webdriver.exposed(url, got["capabilities"]) is None, "no web page can ask its driver")
    ask = json.dumps({"capabilities": {"alwaysMatch": {"goog:chromeOptions": {
        "androidKeepAppDataDir": False, "args": ["--x"]}}}}).encode()
    with urllib.request.urlopen(got["webdriver"] + "/session", ask) as answer:
        b.said += answer.read().decode()
    sent = json.loads((b.tmp / "asked.json").read_text())["capabilities"]["alwaysMatch"][
        "goog:chromeOptions"]
    check(sent == {"androidPackage": "com.android.chrome", "androidKeepAppDataDir": True,
                   "androidDeviceSerial": SERIAL, "args": ["--x"]},
          f"a session is on this device and keeps Chrome's data: {sent}")
    for body in ({"desiredCapabilities": {"browserName": "chrome"}, "capabilities": {}},
                 {"capabilities": {"alwaysMatch": {}, "firstMatch": [
                     {"goog:chromeOptions": {"w3c": False}}, {"browserName": "chrome"}]}}):
        (b.tmp / "asked.json").unlink()
        with contextlib.suppress(OSError):   # the stand-in can't read them all
            asked(got["webdriver"] + "/session/?x", json.dumps(body).encode())
        sent = json.loads((b.tmp / "asked.json").read_text())
        caps = sent["capabilities"]
        each = [c.get("goog:chromeOptions", {}) for c in caps.get("firstMatch") or [caps["alwaysMatch"]]]
        check("desiredCapabilities" not in sent and all(
            c.get("androidDeviceSerial") == SERIAL and "w3c" not in c for c in each),
            f"however it's asked, it's on this device: {sent}".replace(SERIAL, "it"))
    for name, value in (("Origin", "http://localhost"), ("Sec-Fetch-Site", "same-site"), ("Host", "a.example")):
        check(asked(got["webdriver"] + "/status", **{name: value}) == 403, f"a request with {name} {value} is refused")
    check(asked(got["webdriver"] + "/status") == 200, "a program's isn't")

    port = int((b.tmp / "port").read_text())
    os.kill(int((b.tmp / "pid").read_text()), signal.SIGKILL)
    other = subprocess.Popen([sys.executable, "-m", "http.server", "--bind", "127.0.0.1", str(port)],
                             cwd=b.tmp, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    check(other.poll() is None and asked(got["webdriver"] + "/device.json") == 502,
          "one whose driver is gone asks nobody else's")
    other.kill()
    other.wait()
    b.sb("down", got["lease"])

    (b.tmp / "taken").touch()
    got = b.up()
    check((b.tmp / "decoy").read_text() != (b.tmp / "port").read_text(),
          "a driver whose port was taken first is started on another")
    b.sb("down", got["lease"])


with tempfile.TemporaryDirectory() as made:
    bench = Bench(Path(made))
    try:
        refused(bench)
        put_back(bench)
        one_lease(bench)
    finally:
        bench.sb("down", "--all")
    check("tablet" in bench.said and SERIAL not in bench.said, "nothing said has the serial")
sys.exit(bool(fails))
