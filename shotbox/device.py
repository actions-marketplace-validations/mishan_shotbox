"""A plugged-in Android phone or tablet as a target of `shotbox target`.
Nothing of it is sealed, so what a lease changes is saved first and put back."""

import http.server
import json
import os
import subprocess
import threading
import urllib.error
import urllib.request
from contextlib import closing
from pathlib import Path

from . import targets
from .android import CHROME, Android
from .session import SessionError

# Without androidKeepAppDataDir, chromedriver clears all of Chrome's data.
OPTIONS = {"androidPackage": CHROME, "androidKeepAppDataDir": True}
# In the order they're put back: a rotation counts once auto-rotate is off.
SETTINGS = (("system", "user_rotation"), ("system", "accelerometer_rotation"),
            ("system", "font_scale"), ("secure", "show_ime_with_hard_keyboard"),
            ("global", "stay_on_while_plugged_in"), ("global", "debug_app"))   # chromedriver's


class Device(Android):
    capabilities = {"browserName": "chrome", "goog:chromeOptions": OPTIONS}

    def __init__(self, conf):
        self.conf, self.serial = conf, str(conf["serial"])
        self.adb_path, self.driver = (Path(conf[k]).resolve() for k in ("adb", "chromedriver"))
        self.memory_gb = conf.get("memory_gb", 0)
        self.name = "the device"

    def clean(self, text):
        return text.replace(self.serial, self.name)

    def adb(self, lease, *args, timeout=60):
        # By the environment, so no command line that's quoted has the serial.
        try:
            return subprocess.run([self.adb_path, *args], check=True, capture_output=True,
                                  stdin=subprocess.DEVNULL, timeout=timeout,
                                  env=dict(os.environ, ANDROID_SERIAL=self.serial)).stdout
        except subprocess.CalledProcessError as e:
            said = (e.stderr or e.stdout).decode(errors="replace").strip()
        except subprocess.TimeoutExpired:
            said = f"no answer in {timeout}s"
        if "WRITE_SECURE_SETTINGS" in said:
            raise SessionError("it won't let adb change its settings: on a OnePlus, Oppo or Realme, "
                               'turn on "Disable permission monitoring" in Developer options, then restart it')
        raise SessionError(self.clean(f"adb {' '.join(args)}: {said}"))

    def lacks(self):
        for path in (self.adb_path, self.driver):
            if not path.exists():
                return f"there's no {path}"
        try:
            lines = self.adb(None, "devices").decode().splitlines()
            state = dict(x.split("\t", 1) for x in lines if "\t" in x).get(self.serial)
            if state is None:
                return "it's not plugged in: connect it by USB"
            if state == "unauthorized":
                return "unauthorized: allow USB debugging on its screen"
            if state != "device":
                return f"it's {state}: unplug it and plug it in again"
            if "deviceLocked=1" in self.shell(None, "dumpsys trust"):
                return "it's locked with a PIN or pattern: unlock it by hand"
        except SessionError as e:
            return str(e)

    def natural_wide(self, lease):
        w, h = self.shell(lease, "wm size").splitlines()[0].split()[-1].split("x")
        return int(w) > int(h)

    def reversed(self):
        lines = self.adb(None, "reverse", "--list").decode().splitlines()
        return dict(x.split()[-2:] for x in lines if x.strip())

    def save(self, lease):
        """Claim the device and note how it is, before anything changes it."""
        with closing(targets.database()) as db:
            row = db.execute("SELECT lease FROM devices WHERE serial = ?",
                             (self.serial,)).fetchone()
        if row:
            if targets.on(row["lease"]):
                raise SessionError(f"lease {row['lease']} has it")
            self.restore(row["lease"])   # one that couldn't be, at its end
        before = self.reversed()
        was = {"settings": [self.shell(None, f"settings get {a} {b}") for a, b in SETTINGS],
               "night": self.shell(None, "cmd uimode night").split()[-1],
               "ports": {f"tcp:{p}": before.get(f"tcp:{p}") for p in lease.asked["ports"]}}
        with closing(targets.database()) as db:
            db.execute("INSERT INTO devices VALUES (?, ?, ?, ?)",
                       (self.serial, lease.id, json.dumps(self.conf), json.dumps(was)))

    def restore(self, lease):
        with closing(targets.database()) as db:
            row = db.execute("SELECT * FROM devices WHERE lease = ?", (lease,)).fetchone()
        if not row:
            return
        was = json.loads(row["was"])
        now = self.reversed()
        for port, to in was["ports"].items():
            if to:
                self.adb(None, "reverse", port, to)
            elif port in now:
                self.adb(None, "reverse", "--remove", port)
        for (space, key), value in zip(SETTINGS, was["settings"]):
            if self.shell(None, f"settings get {space} {key}") != value:
                self.shell(None, f"settings delete {space} {key}" if value == "null"
                           else f"settings put {space} {key} {value}")
        if self.shell(None, "cmd uimode night").split()[-1] != was["night"]:
            self.shell(None, f"cmd uimode night {was['night']}")
        with closing(targets.database()) as db:
            db.execute("DELETE FROM devices WHERE lease = ?", (lease,))

    def start(self, lease):
        self.name = lease.target
        self.save(lease)
        self.shell(None, "input keyevent WAKEUP; wm dismiss-keyguard; svc power stayon true; "
                         "settings put secure show_ime_with_hard_keyboard 1")
        for port in lease.asked["ports"]:
            self.adb(None, "reverse", f"tcp:{port}", f"tcp:{port}")
        with targets.unasked() as free:
            port = free.getsockname()[1]
        # Not in the lease's network: its adb forwards are the host's. What it
        # says would have the serial, in the lease's log.
        subprocess.Popen([self.driver, f"--port={port}"], stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        url = f"http://127.0.0.1:{port}"
        self.capabilities = {"browserName": "chrome", "goog:chromeOptions": dict(
            OPTIONS, androidDeviceSerial=self.serial)}
        side = min(map(int, self.shell(None, "wm size").splitlines()[0].split()[-1].split("x")))
        self.tap = f"{side // 2} {side // 2}"   # on the screen whichever way it's turned
        try:
            self.works(lease, url)
        except (SessionError, OSError) as e:
            raise SessionError(self.clean(str(e))) from None
        return {"webdriver": self.front(url), "capabilities": Device.capabilities}

    def front(self, driver):
        """chromedriver's URL for clients, who aren't told the serial: it's put
        into what they send, and taken out of what they're answered."""
        device = self

        class Front(http.server.BaseHTTPRequestHandler):
            def pass_on(self):
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                if self.command == "POST" and self.path == "/session":
                    body = device.choose(body)
                req = urllib.request.Request(driver + self.path, method=self.command,
                                             data=body or None,
                                             headers={"Content-Type": "application/json"})
                try:
                    r = urllib.request.urlopen(req, timeout=300)
                except urllib.error.HTTPError as e:
                    r = e
                with r:
                    said = r.read().replace(device.serial.encode(), device.name.encode())
                self.send_response(r.status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(said)))
                self.end_headers()
                self.wfile.write(said)

            do_GET = do_POST = do_DELETE = pass_on

            def log_message(self, *_):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Front, bind_and_activate=False)
        server.socket.close()
        server.socket = targets.unasked()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{server.socket.getsockname()[1]}"

    def choose(self, body):
        """A new session's request, made to be for this device and to keep
        Chrome's data, whatever it asked."""
        asked = json.loads(body)
        caps = asked.setdefault("capabilities", {})
        always = caps.setdefault("alwaysMatch", {})
        found = [c for c in (always, *caps.get("firstMatch", [])) if "goog:chromeOptions" in c]
        for c in found or [always]:
            c["goog:chromeOptions"] = dict(c.get("goog:chromeOptions", {}), **OPTIONS,
                                           androidDeviceSerial=self.serial)
        return json.dumps(asked).encode()
