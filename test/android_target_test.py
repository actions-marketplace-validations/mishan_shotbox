#!/usr/bin/env python3
"""shotbox target's Android phone: that a touch, its actions and its network
are what docs/targets.md says, from inside it. test/android_target_test.py.
Needs a target of kind android in the config, which SHOTBOX_ANDROID names."""

import http.server
import json
import os
import re
import shlex
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from shotbox import targets, webdriver  # noqa: E402

SB = str(Path(__file__).resolve().parent.parent / "bin/shotbox")
NAME = os.environ.get("SHOTBOX_ANDROID")
SLIDE = (Path(__file__).parent / "fixtures/slide.html").read_bytes()
fails = 0


def check(ok, what):
    global fails
    print(("ok    " if ok else "FAIL  ") + what, flush=True)
    fails += not ok


def sb(*args):
    return subprocess.run([SB, "target", *args], capture_output=True, text=True)


def up(*args):
    r = sb("up", NAME, "--for", "8m", *args)
    if r.returncode:
        sys.exit(f"FAIL  up: {r.stderr}")
    got = json.loads(r.stdout)
    with targets.closing(targets.database()) as db:
        row = db.execute("SELECT * FROM leases WHERE id = ?", (got["lease"],)).fetchone()
    lease = targets.Lease(row)
    phone = targets.adapter(NAME, lease.asked["config"])
    return got, lambda command: phone.shell(lease, command)


def ask(got, method, path, body=None):
    req = urllib.request.Request(got["webdriver"] + path, method=method,
                                 data=None if body is None else json.dumps(body).encode())
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)["value"]


def soon(test):
    end = time.monotonic() + 15
    while not (got := test()) and time.monotonic() < end:
        time.sleep(0.3)
    return got


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        if self.path == "/slide":
            return self.wfile.write(SLIDE)
        self.wfile.write(b"<title>served</title><input style='width:100%;height:50vh'>"
                         b"<button style='width:100%;height:40vh' onclick='navigator.geolocation"
                         b".getCurrentPosition(() => {}, e => { document.title = e.code })'>where")

    def log_message(self, *_):
        pass


def reaches(sh, host, port):
    """Whether bytes come back to the guest: a connection alone may be to
    something that only pretends to be there."""
    said = sh(f"(printf 'GET / HTTP/1.0\\r\\n\\r\\n'; sleep 2) | timeout 5 nc -w 3 {shlex.quote(host)} "
              f"{port} 2>&1 | head -c 200; true")
    return "200 OK" in said


def emulator(lease):
    """The pid of a lease's emulator, and what listens in its network."""
    group = targets.systemctl("show", "-P", "ControlGroup", targets.unit(lease)).stdout.strip()
    pid, = (p for p in Path(f"/sys/fs/cgroup{group}/cgroup.procs").read_text().split()
            if Path(f"/proc/{p}/comm").read_text().startswith("qemu-system"))
    rows = [line.split() for t in ("tcp", "tcp6")
            for line in Path(f"/proc/{pid}/net/{t}").read_text().splitlines()[1:]]
    return pid, sorted({int(r[1].split(":")[1], 16) for r in rows if r[3] == "0A"})


def lan():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.connect(("192.0.2.1", 9))
        return s.getsockname()[0]


def slow(port):
    """That a page is kept busy, and the second finger of two still on time."""
    for more, said, late in ((), "Refused a press", "at once"), (("--slow", "1000"), "Took Row one", "late"):
        with tempfile.TemporaryDirectory() as d:
            walk = Path(d, "walk.toml")
            walk.write_text(f"""site = "http://localhost:{port}"
[[step]]
name = "Close"
go = "/slide"
tap = "Close"
again = 140
see = "{said}"
[[step]]
name = "Stamps"
see = "Press 2, 200 ms apart, {late}"
""")
            r = subprocess.run([SB, "walk", str(walk), "--on", NAME, "--out", f"{d}/out", *more],
                               capture_output=True, text=True)
            done = Path(d, "out/results.json")
            told = "2 of 2 taps met" if more else "taps not slowed"
            check(r.returncode == 0 and told in r.stdout, f"two taps {[*more]}: {said}, {late}; {r.stdout}{r.stderr}"
                  f"{'' if r.returncode == 0 or not done.exists() else done.read_text()}")


def main():
    if not NAME:
        print("skip  target's Android phone: SHOTBOX_ANDROID names no target in the config")
        return 0
    phone = targets.adapter(NAME, targets.config()[NAME])
    why = phone.lacks()
    if why:
        print(f"skip  target's Android phone: {why}")
        return 0
    servers = [http.server.ThreadingHTTPServer(("0.0.0.0", 0), Page) for _ in range(2)]
    for s in servers:
        threading.Thread(target=s.serve_forever, daemon=True).start()
    port, other = (s.server_port for s in servers)
    here = lan()
    base = targets.home("STATE", ".local/state") / "targets" / f"base-{NAME}"

    def files():
        return {p: (p.stat().st_size, p.stat().st_mtime_ns) for p in base.rglob("*") if p.is_file()}
    sb("down", up()[0]["lease"])    # the base is made by now
    before = files()

    got, sh = up("--port", str(port))
    check(reaches(sh, "localhost", port), "the guest reaches the port it was given")
    check(webdriver.exposed(got["webdriver"], got["capabilities"]) is None, "no page of this machine can ask its driver")
    want = phone.ram_mb
    total = int(sh("grep MemTotal /proc/meminfo").split()[1]) // 1024
    check(want * 0.8 < total <= want, f"the phone has the {want} MB it's given: {total} MB")
    # What it tries is really there to be reached, from out here.
    for host in ("127.0.0.1", here):
        with urllib.request.urlopen(f"http://{host}:{other}/", timeout=5) as r:
            check(r.status == 200, f"the other listener answers the host at {'its LAN address' if host == here else host}")
    for what, host, p in (("the host's other ports", "localhost", other),
                          ("them by the emulator's name for the host", "10.0.2.2", other),
                          ("the host's LAN address", here, other),
                          ("chromedriver", "10.0.2.2", 9515), ("adb's server", "10.0.2.2", 5037),
                          ("the internet", "1.1.1.1", 80)):
        out = sh(f"timeout 5 nc -w 3 {host} {p} </dev/null >/dev/null 2>&1; echo $?")
        check(out != "0" and not reaches(sh, host, p), f"the guest doesn't reach {what}")

    pid, ports = emulator(got["lease"])
    out = sh(f"for p in {' '.join(map(str, ports))}; do timeout 5 nc -w 3 10.0.2.2 $p "
             "</dev/null >/dev/null 2>&1 && echo $p; done; true").split()
    check({5554, 5555} < set(ports) and not out,
          f"of what listens beside the emulator, {ports}, the guest reaches none: {out}")
    seen = Path(f"/proc/{pid}/root")
    hidden = [d for d in (Path.home(), Path("/run/user"), Path("/var")) if any(d.iterdir())]
    # What it's given, written down here apart from view(): the SDK, what
    # links in it lead to, chromedriver, the base and its scratch folder;
    # and of what's above them, only the folders on the way.
    scratch = next(Path(v[7:]) for v in Path(f"/proc/{pid}/environ").read_bytes().decode().split("\0")
                   if v.startswith("TMPDIR="))
    given = [p.resolve() for p in (phone.sdk, *phone.sdk.iterdir(), phone.driver, base, scratch)]

    def leaks(d):
        inside = seen / str(d)[1:]
        for p in inside.iterdir() if inside.is_dir() else ():
            real = d / p.name
            if any(real.is_relative_to(g) for g in given):
                continue
            if any(g.is_relative_to(real) for g in given):
                yield from leaks(real)
            else:
                yield str(real)
    out = [x for d in hidden for x in leaks(d)]
    check(hidden and not out, f"the emulator sees nothing in {hidden} but what it's given: {out}")
    # A read-only one can still be connected to, and some, as docker's, give root.
    rows = Path("/proc/net/unix").read_text().splitlines()[1:]
    sockets = {r.split()[7] for r in rows if len(r.split()) > 7 and r.split()[7][0] == "/"}
    sockets = [p for p in sockets if os.access(p, os.W_OK)]
    out = [p for p in sockets if (seen / p[1:]).exists()]
    check(sockets and not out, f"of {len(sockets)} sockets here, the emulator sees none: {out}")
    check(reaches(sh, "localhost", port), "and the port it was given still answers")

    s = "/session/" + ask(got, "POST", "/session", {
        "capabilities": {"alwaysMatch": got["capabilities"]}})["sessionId"]
    ask(got, "POST", s + "/url", {"url": f"http://localhost:{port}/"})
    check(ask(got, "GET", s + "/title") == "served", "WebDriver opens a page of the host's")

    def js(script):
        return ask(got, "POST", s + "/execute/sync", {"script": "return " + script, "args": []})

    def act(*args):
        r = sb("act", got["lease"], *args)
        if r.returncode:
            check(False, f"act {' '.join(args)}: {r.stderr}")
        return r.stdout.strip()
    check(act("keyboard") == "hidden", "the keyboard is hidden to start with")
    sh("input tap 540 700")
    check(soon(lambda: act("keyboard") == "shown"), "a touch on a field shows it")
    act("back")
    check(soon(lambda: act("keyboard") == "hidden"), "back hides it")
    act("theme", "dark")
    dark = "matchMedia('(prefers-color-scheme: dark)').matches"
    check(soon(lambda: js(dark)), "theme dark reaches the page")
    act("theme", "light")
    check(soon(lambda: not js(dark)), "theme light too")
    act("rotate", "landscape")
    check(soon(lambda: js("innerWidth > innerHeight")), "rotate landscape turns the page")
    act("rotate", "portrait")
    check(soon(lambda: js("innerWidth < innerHeight")), "rotate portrait turns it back")
    time.sleep(1)
    sh("input tap 540 1100")
    act("permission", "deny")
    check(soon(lambda: ask(got, "GET", s + "/title") == "1"), "permission deny reaches the page")
    with tempfile.TemporaryDirectory() as d:
        act("screenshot", f"{d}/s.png")
        check(Path(f"{d}/s.png").read_bytes()[:4] == b"\x89PNG", "screenshot writes a picture")
    act("text-size", "1.3")
    check(sh("settings get system font_scale") == "1.3", "text-size sets the system's")
    act("home")
    check(soon(lambda: "launcher" in sh("dumpsys window | grep mCurrentFocus").lower()),
          "home leaves the browser")
    sh("touch /data/local/tmp/left")
    sb("down", got["lease"])
    check(files() == before, "a lease writes nothing to the snapshot")

    got, sh = up("--internet", "--port", str(port))
    check(sh("ls /data/local/tmp/left 2>/dev/null; settings get system font_scale") != "1.3"
          and not sh("ls /data/local/tmp/left 2>/dev/null; true"), "the next lease is a clean one")
    proxy = re.search(r":(\d+)", sh("settings get global http_proxy"))[1]

    def via(url):
        host = url.split("/")[2]
        return sh(f"(printf 'GET {url} HTTP/1.1\\r\\nHost: {host}\\r\\n\\r\\n'; sleep 5) | "
                  f"timeout 25 nc -w 20 localhost {proxy} | head -1; true")
    check(re.match(r"HTTP/1\.1 [23]", via("http://example.com/")), "--internet reaches the web")
    s = "/session/" + ask(got, "POST", "/session", {
        "capabilities": {"alwaysMatch": got["capabilities"]}})["sessionId"]
    ask(got, "POST", s + "/url", {"url": "https://example.com/"})
    check("Example" in ask(got, "GET", s + "/title"), "and so does its browser")
    ask(got, "POST", s + "/url", {"url": f"http://localhost:{port}/"})
    time.sleep(1)
    sh("input tap 540 1100")
    r = sb("act", got["lease"], "permission", "allow")
    state = "return navigator.permissions.query({name: 'geolocation'}).then(p => p.state)"
    check(soon(lambda: ask(got, "POST", s + "/execute/sync", {"script": state, "args": []})
               == "granted"), f"permission allow reaches the page {r.stderr}")
    for host in ("localhost", here):
        check("502 Not on" in via(f"http://{host}:{other}/"),
              f"--internet doesn't reach {'the LAN' if host == here else 'the host'}")
    sb("down", got["lease"])

    asked = []

    class Proxy(Page):
        def do_CONNECT(self):
            asked.append(self.path)
            self.send_error(502)

        def do_GET(self):
            asked.append(self.path)
            super().do_GET()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Proxy)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    r = sb("up", NAME, "--internet", "--proxy", str(server.server_port))
    check(r.returncode and "one of the two" in r.stderr, f"--internet and --proxy aren't both had {r.stderr}")
    got, sh = up("--port", str(port), "--proxy", str(server.server_port))
    s = "/session/" + ask(got, "POST", "/session", {"capabilities": {"alwaysMatch": got["capabilities"]}})["sessionId"]
    ask(got, "POST", s + "/url", {"url": "http://canary.invalid/x"})
    check(ask(got, "GET", s + "/title") == "served" and "http://canary.invalid/x" in asked, f"its browser goes by the proxy {asked}")
    try:
        ask(got, "POST", s + "/url", {"url": "https://canary.invalid/"})
    except urllib.error.HTTPError:
        pass
    check("canary.invalid:443" in asked, f"for https too {asked}")
    ask(got, "POST", s + "/url", {"url": f"http://localhost:{port}/"})
    check(ask(got, "GET", s + "/title") == "served" and not any(str(port) in a for a in asked), "and to the port it was lent directly")
    sb("down", got["lease"])

    slow(port)
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
