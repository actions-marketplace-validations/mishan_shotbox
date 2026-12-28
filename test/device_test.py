#!/usr/bin/env python3
"""shotbox target's plugged-in Android devices, with a stand-in adb and
chromedriver: which can be leased, and that each is put back as it was.
test/device_test.py."""

import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve()
sys.path.insert(0, str(HERE.parent.parent))
from shotbox import webdriver  # noqa: E402
from shotbox.device import Device  # noqa: E402

SB = str(HERE.parent.parent / "bin/shotbox")
SERIAL = "R5CT-SECRET"
ADB = """#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
at = Path(__file__).with_name("device.json")
d = json.loads(at.read_text())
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
elif args[0] == "exec-out":
    said = ["png"]
for one in " ".join(args[1:]).split(";") if args[0] == "shell" else []:
    w = one.split()
    if w[:2] == ["settings", "get"]:
        said.append(d["settings"].get(w[3], "null"))
    elif w[:2] == ["settings", "put"] and d["guarded"]:
        at.write_text(json.dumps(d))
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
at.write_text(json.dumps(d))
print("\\n".join(said))
"""
DRIVER = """#!/usr/bin/env python3
import http.server, json, subprocess, sys
from pathlib import Path
at = Path(__file__).with_name("asked.json")
Path(__file__).with_name("port").write_text(sys.argv[1].partition("=")[2])
class Driver(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        value = {"ready": True, "sessionId": "1"}
        if self.path == "/session":
            at.write_bytes(body)
            serial = json.loads(body)["capabilities"]["alwaysMatch"]["goog:chromeOptions"][
                "androidDeviceSerial"]
            value["device"] = serial
            subprocess.run([Path(__file__).with_name("adb"), "shell",
                            "settings put global debug_app com.android.chrome"],
                           env={"ANDROID_SERIAL": serial, "PATH": "/usr/bin:/bin"})
        said = json.dumps({"value": "pressed" if self.path.endswith("/title") else value}).encode()
        self.send_response(500 if at.with_name("broken").exists() else 200)
        self.send_header("Content-Length", str(len(said)))
        self.end_headers()
        self.wfile.write(said)
    do_GET = do_DELETE = do_POST
http.server.HTTPServer(("127.0.0.1", int(sys.argv[1].split("=")[1])), Driver).serve_forever()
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
                       "settings": {"user_rotation": "3", "font_scale": "1.15"}, "question": False,
                       "guarded": False, "calls": []}
        (tmp / "device.json").write_text(json.dumps(device))

    def write(self, **changes):
        at = self.tmp / "device.json"
        at.write_text(json.dumps(json.loads(at.read_text()) | changes))

    def now(self):
        d = json.loads((self.tmp / "device.json").read_text())
        return {k: v for k, v in d.items() if k not in ("calls", "question")}, d["calls"]

    def sb(self, *args):
        r = subprocess.run([SB, "target", *args], capture_output=True, text=True, timeout=60,
                           env=dict(os.environ, XDG_CONFIG_HOME=str(self.tmp / "conf"),
                                    XDG_STATE_HOME=str(self.tmp / "state")))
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
    b.write(locked=0, guarded=True)
    before = b.now()[0]
    r = b.sb("up", "tablet")
    check(r.returncode and "permission monitoring" in r.stderr and "\tat " not in r.stderr,
          f"one that guards its settings is refused, saying what to turn off: {r.stderr}")
    check(b.now()[0] == before, "and is left as it was")
    b.write(guarded=False)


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

    (b.tmp / "broken").touch()
    r = b.sb("up", "tablet")
    (b.tmp / "broken").unlink()
    check(r.returncode and b.now()[0] == before, "and an up that fails")

    lease = b.up()["lease"]
    during = b.now()[0]
    b.write(state=None)
    check("isn't put back" in b.sb("down", lease).stderr, "down says that an unplugged one isn't")
    b.write(state="device")
    check(b.now()[0] == during != before, "which is then as it was left")
    b.sb("down", b.up()["lease"])
    check(b.now()[0] == before, "and is put back by the next lease")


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
