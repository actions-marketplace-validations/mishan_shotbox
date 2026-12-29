"""A plugged-in Android phone or tablet as a target of `shotbox target`.
Nothing of it is sealed, so what a lease changes is saved first and put back."""

import fcntl
import http.server
import json
import os
import re
import shlex
import subprocess
import threading
import urllib.error
import urllib.request
from contextlib import closing, contextmanager, suppress
from pathlib import Path

from . import targets
from .android import CHROME, Android, until
from .session import SessionError

# Without androidKeepAppDataDir, chromedriver clears all of Chrome's data.
OPTIONS = {"androidPackage": CHROME, "androidKeepAppDataDir": True}
# In the order they're put back: a rotation counts once auto-rotate is off.
SETTINGS = (("system", "user_rotation"), ("system", "accelerometer_rotation"),
            ("system", "font_scale"), ("secure", "show_ime_with_hard_keyboard"),
            ("global", "stay_on_while_plugged_in"),
            ("global", "debug_app"), ("global", "wait_for_debugger"))   # chromedriver's



def listens(pid, port):
    """Whether it's this process that has the port of 127.0.0.1, and no other."""
    held = set()
    with suppress(OSError):
        for fd in Path(f"/proc/{pid}/fd").iterdir():
            with suppress(OSError):
                held.add(os.readlink(fd))
    rows = (x.split() for x in Path("/proc/net/tcp").read_text().splitlines()[1:])
    return any(r[1] == f"0100007F:{port:04X}" and r[3] == "0A" and f"socket:[{r[9]}]" in held for r in rows)


@contextmanager
def alone(lease):
    """One at a time of what a lease does to its device and what undoes it."""
    try:
        fd = os.open(targets.home("STATE", ".local/state") / "targets" / lease, os.O_DIRECTORY)
    except FileNotFoundError:
        raise SessionError(f"lease {lease} has ended") from None
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


class Device(Android):
    sealed = False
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
            lines = self.adb(None, "devices", timeout=5).decode().splitlines()
            state = dict(x.split("\t", 1) for x in lines if "\t" in x).get(self.serial)
            if state is None:
                return "it's not plugged in: connect it by USB"
            if state == "unauthorized":
                return "unauthorized: allow USB debugging on its screen"
            if state != "device":
                return f"it's {state}: unplug it and plug it in again"
            if "deviceLocked=1" in self.shell(None, "dumpsys trust", timeout=5):
                return "it's locked with a PIN or pattern: unlock it by hand"
        except SessionError as e:
            return str(e)

    def natural_wide(self, lease):
        w, h = self.shell(lease, "wm size").splitlines()[0].split()[-1].split("x")
        return int(w) > int(h)

    def reversed(self):
        lines = self.adb(None, "reverse", "--list").decode().splitlines()
        return dict(x.split()[-2:] for x in lines if x.strip())

    def forwards(self):
        """The host's ports that go to its Chrome."""
        rows = (x.split() for x in self.adb(None, "forward", "--list").decode().splitlines())
        return [r[1] for r in rows if len(r) == 3 and r[0] == self.serial and "devtools" in r[2]]

    def save(self, lease):
        """Claim the device and note how it is, before anything changes it."""
        with closing(targets.database()) as db:
            row = db.execute("SELECT lease FROM devices WHERE serial = ?",
                             (self.serial,)).fetchone()
        if row:
            if targets.on(row["lease"]):
                raise SessionError(f"lease {row['lease']} has it")
            # One that couldn't be put back at its end is ours to, and nobody else's.
            with closing(targets.database()) as db:
                if not db.execute("UPDATE devices SET lease = ? WHERE serial = ? AND lease = ?",
                                  (lease.id, self.serial, row["lease"])).rowcount:
                    raise SessionError("another lease has just taken it")
            self.restore(lease.id)
        before = self.reversed()
        was = {"settings": [self.shell(None, f"settings get {a} {b}") for a, b in SETTINGS],
               "forwards": self.forwards(),
               "night": self.shell(None, "cmd uimode night").split()[-1],
               "ports": {f"tcp:{p}": before.get(f"tcp:{p}") for p in lease.asked["ports"]}}
        with closing(targets.database()) as db:
            db.execute("INSERT INTO devices VALUES (?, ?, ?, ?)",
                       (self.serial, lease.id, json.dumps(self.conf), json.dumps(was)))

    def act(self, lease, info, action, args):
        with alone(lease.id):
            with closing(targets.database()) as db:
                held = db.execute("SELECT 1 FROM devices WHERE lease = ?", (lease.id,)).fetchone()
            # Its unit is still on for a moment after the device is put back.
            if not held or not targets.on(lease.id):
                raise SessionError(f"lease {lease.id} has ended")
            return super().act(lease, info, action, args)

    def restore(self, lease):
        with alone(lease):
            self.put_back(lease)

    def put_back(self, lease):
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
        for port in set(self.forwards()) - set(was["forwards"]):
            self.adb(None, "forward", "--remove", port)
        for (space, key), value in zip(SETTINGS, was["settings"]):
            if self.shell(None, f"settings get {space} {key}") != value:
                self.shell(None, f"settings delete {space} {key}" if value == "null"
                           else f"settings put {space} {key} {shlex.quote(value)}")
        if self.shell(None, "cmd uimode night").split()[-1] != was["night"]:
            self.shell(None, f"cmd uimode night {was['night']}")
        with closing(targets.database()) as db:
            db.execute("DELETE FROM devices WHERE lease = ?", (lease,))

    def start(self, lease):
        self.name = lease.target
        if lease.asked["proxy"]:
            raise SessionError("it can't be kept to a proxy: it's on a network of its own")
        self.save(lease)
        self.shell(None, "input keyevent WAKEUP; wm dismiss-keyguard; svc power stayon true; "
                         "settings put secure show_ime_with_hard_keyboard 1")
        for port in lease.asked["ports"]:
            self.adb(None, "reverse", f"tcp:{port}", f"tcp:{port}")
        for _ in targets.UNASKED:
            port = self.drive()
            if port:
                break       # or another took it first
        else:
            raise SessionError(f"chromedriver ends as it starts, with status {self.proc.returncode}")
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

    def drive(self):
        """Start chromedriver, and say on which port, or None if it ended."""
        with targets.unasked() as free:
            port = free.getsockname()[1]
        # Not in the lease's network: its adb forwards are the host's. What it
        # says would have the serial, in the lease's log.
        self.proc = subprocess.Popen([self.driver, f"--port={port}"], stdin=subprocess.DEVNULL,
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        until(lambda: self.proc.poll() is not None or listens(self.proc.pid, port), "chromedriver", 20)
        return port if self.proc.poll() is None else None

    def front(self, driver):
        """chromedriver's URL for clients, who aren't told the serial: it's put
        into what they send, and taken out of what they're answered."""
        device = self

        class Front(http.server.BaseHTTPRequestHandler):
            def pass_on(self):
                here = self.server.socket.getsockname()[1]
                if (any(re.match(r"origin$|sec-fetch-", k, re.I) for k in self.headers)
                        or self.headers.get("Host") not in (f"127.0.0.1:{here}", f"localhost:{here}")):
                    return self.send_error(403)     # a web page's doing
                if device.proc.poll() is not None:
                    return self.send_error(502)     # its port may be another's by now
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                if self.command == "POST" and self.path.split("?")[0].rstrip("/") == "/session":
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
        asked.pop("desiredCapabilities", None)
        caps = asked.setdefault("capabilities", {})
        always, first = caps.setdefault("alwaysMatch", {}), caps.get("firstMatch") or []
        key = "goog:chromeOptions"
        for c in first if any(key in c for c in first) else [always]:
            c[key] = dict(c.get(key, {}), **OPTIONS, androidDeviceSerial=self.serial)
            c[key].pop("w3c", None)
        return json.dumps(asked).encode()
