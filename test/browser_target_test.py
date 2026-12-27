#!/usr/bin/env python3
"""shotbox target's `browser` kind, with each browser here that can be driven:
what its pages reach, and what's left of one that didn't start.
test/browser_target_test.py."""

import http.server
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from unittest import mock
from urllib.parse import urlsplit

HERE = Path(__file__).resolve()
sys.path.insert(0, str(HERE.parent.parent))
from shotbox import browser, targets, walk, webdriver  # noqa: E402
from shotbox.session import SessionError  # noqa: E402

SB = str(HERE.parent.parent / "bin/shotbox")
fails = 0


def check(ok, what):
    global fails
    print(("ok    " if ok else "FAIL  ") + what, flush=True)
    fails += not ok


def target(*args):
    r = subprocess.run([SB, "target", *map(str, args)], capture_output=True, text=True)
    return r.returncode, r.stdout, r.stderr


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.asked.append(self.path)
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(b"<title>Here</title>")

    def log_message(self, *_):
        pass


def served():
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
    server.asked = []
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def program(path, script):
    path.parent.mkdir(exist_ok=True)
    path.write_text(f"#!/bin/sh\n{script}\n")
    path.chmod(0o755)
    return path


def reaches(tmp, name, driver):
    """A page sees the port that was lent, not another of this machine's, and
    can't ask the driver to start a program of its own as a browser."""
    config, ran = tmp / f"{name}.toml", tmp / f"{name}-ran"
    config.write_text(f'[{name}]\nkind = "browser"\ndriver = "{driver}"\n')
    theirs = program(tmp / f"{name}-program", f"echo 'Mozilla Firefox 150.0'\ntouch '{ran}'")
    options = {"chrome": "goog:chromeOptions", "firefox": "moz:firefoxOptions"}[name]
    ask = json.dumps({"capabilities": {"alwaysMatch": {options: {"binary": str(theirs)}}}})
    lent, other = served(), served()
    code, out, err = target("up", name, "--config", config, "--port", lent.server_port, "--owner", os.getpid())
    check(code == 0, f"{name}: it starts {err}")
    got = json.loads(out)
    try:
        with walk.guarded({}) as guard:
            page = webdriver.Browser(got["webdriver"], got["capabilities"], got["window"], guard)
            page.go(f"http://localhost:{lent.server_port}/", 30)
            check(page.title() == "Here", f"{name}: a page of the port it was lent opens")
            ports = [lent.server_port, other.server_port, urlsplit(got["webdriver"]).port]
            page.run("""window.said = {}; for (const port of arguments[0]) for (const host of ['localhost', '127.0.0.1'])
                fetch(`http://${host}:${port}/session`, port === arguments[0][2] ? { method: 'POST', mode: 'no-cors', body: arguments[1] } : { mode: 'no-cors' })
                    .then(() => { said[host + port] = 'answered'; }, () => { said[host + port] = 'refused'; }); return true;""", ports, ask)
            end = time.monotonic() + 30
            while len(said := page.run("return said")) < 6 and time.monotonic() < end:
                time.sleep(.2)
            got_ = [[said.get(host + str(p)) for host in ("localhost", "127.0.0.1")] for p in ports]
            check(got_ == [["answered"] * 2, ["refused"] * 2, ["refused"] * 2] and not other.asked and not ran.exists(),
                  f"{name}: it reaches that port, not another, nor its driver {got_} {other.asked} {ran.exists()}")
            page.quit()
    finally:
        target("down", got["lease"])


def unstarted(tmp):
    """However one ends as it starts, it's told, and leaves nothing for long."""
    scratch, config = tmp / "scratch", tmp / "ends.toml"
    scratch.mkdir()
    driver = program(tmp / "chromedriver", "exit 3")
    config.write_text(f'[ends]\nkind = "browser"\ndriver = "{driver}"\n')
    with mock.patch.dict(os.environ, {"TMPDIR": str(scratch)}):
        code, _, err = target("up", "ends", "--config", config)
        check(code and "chromedriver ended, status 3" in err and not [*scratch.iterdir()], f"a driver that ends is told of, and leaves nothing {err}")
        program(driver, "exec sleep 60")
        killed = theirs = None
        for name in ("KILL", "TERM"):
            proc = subprocess.Popen([SB, "target", "up", "ends", "--config", str(config)], stderr=subprocess.PIPE, text=True)
            # Sleeping as the driver, it's being waited for.
            while not (at := [d for d in scratch.iterdir() if d not in (killed, theirs) and (d / "run/system_bus_socket").exists()]):
                time.sleep(.2)
            time.sleep(3)
            lease = targets.database().execute("SELECT id FROM leases").fetchone()["id"]
            targets.systemctl("kill", f"--signal={name}", "--kill-whom=main", targets.unit(lease))
            err = proc.communicate(timeout=60)[1]
            check(at[0].exists() == (name == "KILL") and ("SIGTERM ended it" in err) == (name == "TERM"), f"SIG{name} as it starts: {err}")
            if name == "KILL":
                killed, theirs = at[0], scratch / "shotbox-aaaaaaaa"
                theirs.mkdir()
                (theirs / "shotbox.json").write_text(json.dumps(json.loads((killed / "shotbox.json").read_text()) | {"command": ["shotbox", "run"]}))
        check(not killed.exists() and theirs.exists(), "a killed one's folder goes at the next start, and nobody else's")
        code, _, err = target("up", "ends", "--config", config, "--internet")
        check(code and "no network but the ports" in err, "it can't be given the internet")


def told(tmp):
    """What can be driven here, and why not."""
    path = tmp / "path"
    path.mkdir()
    with mock.patch.dict(os.environ, {"PATH": str(path)}):
        check(browser.found() == {} and "no Chrome" in browser.chrome_lacks(), "no browser here")
        program(path / "chromium", "echo Chromium 159.0.1.2 built")
        why = browser.chrome_lacks()
        check(all(w in why for w in ("no chromedriver", "159.0.1.2", "https://")), f"its driver is missing: {why}")
        program(path / "chromedriver", "echo 'ChromeDriver 158.0.9.9 (x)'")
        why = browser.chrome_lacks()
        check(all(w in why for w in ("158.0.9.9", "159.0.1.2")), f"it's another version's: {why}")
        program(path / "chromedriver", "echo 'ChromeDriver 159.0.9.9 (x)'")
        program(path / "firefox", "echo Mozilla Firefox 162.0")
        program(path / "geckodriver", "echo 'geckodriver 0.29.0 (x)'")
        check([*browser.found()] == ["chrome"] and "0.29.0, too old" in browser.firefox_lacks(), "one is there, and the other's driver is too old")
    with mock.patch.dict(os.environ, {"PATH": f"{path}:{os.environ['PATH']}"}):
        code, out, err = target("found")
        check(code == 0 and out == f'[chrome]\nkind = "browser"\ndriver = "{path}/chromedriver"\n\n' and "no firefox" in err, f"found prints a config {out} {err}")


def of_a_file(tmp):
    (tmp / "shotbox").mkdir()
    (tmp / "shotbox/targets.toml").write_text('[mine]\nkind = "webdriver"\nurl = "x"\n[other]\nkind = "x"\n')
    (tmp / "here.toml").write_text('use = ["mine"]\n[chrome]\nkind = "browser"\ndriver = "x"\n')
    (tmp / "bad.toml").write_text('use = ["none"]\n')
    with mock.patch.dict(os.environ, {"XDG_CONFIG_HOME": str(tmp)}):
        check([*targets.config(tmp / "here.toml")] == ["mine", "chrome"], "a file has its own targets, and those of the user's it names")
        said = ""
        try:
            targets.config(tmp / "bad.toml")
        except SessionError as e:
            said = str(e)
        check("has no none" in said, f"or says which isn't there: {said}")


def main(tmp):
    os.environ["XDG_STATE_HOME"] = str(tmp / "state")
    told(tmp)
    of_a_file(tmp)
    if why := browser.Local({"driver": "true"}).lacks():
        print(f"skip  a browser's leases: {why}")
        return
    unstarted(tmp)
    here = browser.found()
    for name, (_, lacks) in browser.HERE.items():
        if name in here:
            reaches(tmp, name, here[name]["driver"])
        else:
            print(f"skip  {name}: {lacks()}")


if __name__ == "__main__":
    if subprocess.run(["systemctl", "--user", "show-environment"], capture_output=True).returncode or sys.version_info < (3, 11):
        print("skip  a browser's leases: no systemd of the user's, or Python before 3.11")
        sys.exit(0)
    with tempfile.TemporaryDirectory() as d:
        main(Path(d))
    sys.exit(bool(fails))
