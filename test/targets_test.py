#!/usr/bin/env python3
"""shotbox target's leases, with a made-up kind of target that is a real
process: how each ends, and that nothing is left. test/targets_test.py."""

import contextlib
import http.server
import json
import os
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve()
sys.path.insert(0, str(HERE.parent.parent))
from shotbox import android, session, targets, webdriver  # noqa: E402

SB = str(HERE.parent.parent / "bin/shotbox")
fails = 0


class Fake:
    actions = ("echo",)

    def __init__(self, conf):
        self.conf, self.memory_gb = conf, conf.get("memory_gb", 0)

    def lacks(self):
        return self.conf.get("lacks")

    def start(self, lease):
        # A session of its own, as a daemon's: only the unit has it still.
        proc = lease.spawn(["sleep", "300"], start_new_session=True)
        Path(self.conf["pid"]).write_text(str(proc.pid))
        if self.conf.get("hangs"):
            time.sleep(300)
        if self.conf.get("breaks"):
            raise RuntimeError("halfway")
        return {"webdriver": "none", "capabilities": {}}

    def act(self, lease, info, action, args):
        return " ".join(args)


class Deaf(Fake):
    """One whose end in order never comes."""

    def __init__(self, conf):
        super().__init__(conf)
        sys.modules["__main__"].STOP_S = 2      # in the keeper, that's shotbox.targets

    def stop(self):
        time.sleep(300)


def check(ok, what):
    global fails
    print(("ok    " if ok else "FAIL  ") + what, flush=True)
    fails += not ok


def peers():
    """Whose a connection is, for each family a client may use."""
    with socket.create_server(("127.0.0.1", 0)) as server, targets.tables() as tables:
        for family, host in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::ffff:127.0.0.1")):
            with socket.socket(family) as client:
                client.connect((host, server.getsockname()[1]))
                conn, _ = server.accept()
                with conn:
                    check(targets.owned(conn, tables, os.getuid())
                          and not targets.owned(conn, tables, os.getuid() + 1),
                          f"a peer is known by its uid, over {family.name}")
                    client.close()
                    check(not targets.owned(conn, tables, os.getuid())
                          and not targets.owned(conn, tables, 0), "one that's gone is nobody's")


def peers_at_once():
    with socket.create_server(("127.0.0.1", 0), backlog=99) as server, targets.tables() as tables:
        clients = [socket.create_connection(server.getsockname()) for _ in range(40)]
        conns = [server.accept()[0] for _ in clients]
        with ThreadPoolExecutor(20) as pool:
            known = [*pool.map(lambda c: targets.owned(c, tables, os.getuid()), conns * 10)]
        for c in clients + conns:
            c.close()
    check(all(known), f"peers asked of at once are all known: {known.count(False)} weren't")


def held_meanwhile(tmp):
    """A lease made between a look that finds none and what follows it."""
    db = sqlite3.connect(tmp / "held.db", isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute("CREATE TABLE leases (id TEXT, target TEXT)")

    class Late:
        def execute(self, sql, args):
            got = db.execute(sql, args).fetchall()
            if sql.startswith("SELECT"):
                db.execute("INSERT INTO leases VALUES ('new', 'phone')")
            return mock.Mock(fetchone=lambda: got[0] if got else None)
    targets.holder(Late(), "phone")
    check([*map(tuple, db.execute("SELECT id FROM leases"))] == [("new",)],
          "a look at a free target forgets no lease made meanwhile")


def adb_view(tmp):
    """adb reads what a phone says, so it sees no more than the phone's emulator."""
    if not os.access("/dev/kvm", os.R_OK | os.W_OK):
        return print("skip  adb's view: no /dev/kvm")
    sdk, link = tmp / "real-sdk", tmp / "sdk"
    (sdk / "platform-tools").mkdir(parents=True)
    adb = sdk / "platform-tools/adb"
    adb.write_text("#!/bin/sh\nls -d /usr /run /var 2>/dev/null\n")
    adb.chmod(0o755)
    link.symlink_to(sdk)
    for d in ("base", "scratch"):
        (tmp / d).mkdir()
    phone = android.Android({"sdk": str(link), "chromedriver": str(adb), "image": "a/b/c"})
    lease = mock.Mock(base=tmp / "base", scratch=tmp / "scratch",
                      run=lambda cmd, env: subprocess.run(cmd, env=env, stdout=subprocess.PIPE).stdout)
    out = phone.adb(lease, "devices")
    check(out == b"/usr\n", f"adb of a linked SDK runs, and sees only what it needs {out}")


def relayed():
    """The host's way in, with the lease's owner and with another uid as it."""
    class Page(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            asked.append(self.path)
            self.send_response(200)
            self.end_headers()

        def log_message(self, *_):
            pass
    asked = []
    proc, net = session.own_network()
    lease = targets.Lease({"id": "x", "target": "x", "net": net, "asked": "{}"})
    server = http.server.HTTPServer(("127.0.0.1", 0), Page, bind_and_activate=False)
    server.socket.close()
    server.socket = lease.listen()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        ports, mine = [], os.getuid()
        for uid in (mine, mine + 1):
            with mock.patch("os.getuid", return_value=uid):
                ports.append(lease.expose(server.socket.getsockname()[1]))
            with contextlib.suppress(OSError):
                urllib.request.urlopen(f"http://127.0.0.1:{ports[-1]}/{uid}", timeout=10).close()
        check(asked == [f"/{mine}"], f"only its owner gets through to a lease {asked}")
        check(len({*ports} & {*webdriver.UNASKED}) == 2, f"by ports that browsers don't let a page ask {ports}")
        for page, headers in ((False, "X: y"), (False, "Connection: Upgrade\r\nUpgrade: websocket"), (True, "Origin: null"), (True, "oRigin: http://localhost:1"),
                              (True, "Sec-Fetch-Site: none"), (True, "Connection: Upgrade\r\nUpgrade: websocket\r\nOrigin: http://localhost:1")):
            asked.clear()
            with socket.create_connection(("127.0.0.1", ports[0]), 10) as s:
                s.sendall(f"GET /x HTTP/1.1\r\nHost: x\r\n{headers}\r\n\r\n".encode())
                with contextlib.suppress(OSError):
                    while s.recv(999):
                        pass
            check(asked == ([] if page else ["/x"]), f"and {'nothing' if page else 'all'} that says {headers!r} {asked}")
        with contextlib.ExitStack() as held:
            for port in webdriver.UNASKED:
                with contextlib.suppress(OSError):
                    held.enter_context(socket.create_server(("127.0.0.1", port)))
            said = ""
            try:
                lease.expose(1)
            except session.SessionError as e:
                said = str(e)
        check("no port is free" in said and "6566" in said, f"or says that none is free: {said}")
    finally:
        os.killpg(proc.pid, signal.SIGKILL)
        for pid in Path(f"/proc/self/task/{os.getpid()}/children").read_text().split():
            os.kill(int(pid), signal.SIGKILL)


def by_address():
    """Whose driver a page could use is known from its address and browser, and nothing is asked."""
    chrome, edge, firefox = ({"browserName": n} for n in ("chrome", "MicrosoftEdge", "firefox"))
    here = ("localhost", "LocalHost.", "a.localhost", "a.localhost.", "127.0.0.1", "127.8.9.1", "127.1", "0x7f.1", "2130706433", "[::ffff:127.0.0.1]", "0.0.0.0", socket.gethostname())
    try:
        with socket.create_server(("::1", 0), family=socket.AF_INET6):
            here += "[::1]", "[0:0::1]"
    except OSError:
        print("skip  a driver's address as ::1: this machine doesn't have it")
    with mock.patch.object(webdriver, "ask") as ask:
        for host, port, caps, want in (
                *((h, 4444, chrome, True) for h in here), *((h, 6697, chrome, False) for h in here), ("localhost", 4444, edge, True), ("localhost", 6679, chrome, True),
                ("localhost", None, chrome, True), ("localhost", 4444, {}, True), ("localhost", 4444, {"goog:chromeOptions": {}}, True),
                ("localhost", 4444, firefox | {"ms:edgeOptions": {}}, True), ("localhost", 4444, firefox, False),
                *((h, 4444, chrome, False) for h in ("192.0.2.7", "example.org", "localhost.example.org", "notlocalhost", "[2001:db8::1]"))):
            why = webdriver.exposed(f"http://{host}{f':{port}' if port else ''}/x", caps)
            if bool(why) != want or want and "6566" not in why:
                return check(False, f"{host} {port} {caps}: {why}")
        check(not ask.called, "a driver a page could use is known by its address and browser alone")


def interrupted():
    made = []

    def interrupt(fd, proc):
        made.append((proc, real(fd, proc)))
        raise KeyboardInterrupt
    real = session.sandboxed_pid
    with mock.patch.object(session, "sandboxed_pid", interrupt):
        try:
            session.own_network()
        except KeyboardInterrupt:
            pass
    (proc, pid), = made
    end = time.monotonic() + 5      # init reaps what bwrap ran
    while (left := [p for p in (proc.pid, pid) if Path(f"/proc/{p}").exists()]) \
            and time.monotonic() < end:
        time.sleep(0.1)
    check(pid != proc.pid and not left, "an interrupted own_network leaves nothing")
    if left:
        os.killpg(proc.pid, signal.SIGKILL)


def web_ports():
    with mock.patch("socket.create_connection") as connect:
        for port in (22, 80, 443, 8080):
            try:
                targets.public("1.1.1.1", port)
            except OSError:
                pass
        tried = [c.args[0][1] for c in connect.call_args_list]
        check(tried == [80, 443], f"--internet is the web's ports only {tried}")
        connect.reset_mock()
        out = json.loads(subprocess.check_output(["ip", "-4", "-j", "addr"]))
        ours = [a["local"] for link in out for a in link["addr_info"]]
        for host in ("localhost", "10.1.2.3", "192.168.1.1", "169.254.169.254", *ours):
            for port in (80, 443):
                try:
                    targets.public(host, port)
                except OSError:
                    pass
        check(ours and not connect.called, f"nor on them this machine or a LAN {connect.call_args_list}")


def main(tmp):
    for test in (peers, peers_at_once, relayed, by_address, interrupted, web_ports,
                 partial(held_meanwhile, tmp), partial(adb_view, tmp)):
        try:
            test()
        except Exception as e:
            check(False, f"{test}: {e!r}")
    (tmp / "bin").mkdir()
    (tmp / "bin/bwrap").write_text("#!/bin/sh\nexit 1\n")
    (tmp / "bin/bwrap").chmod(0o755)
    r = subprocess.run([SB, "run", "--net", "loopback", "--", "true"], capture_output=True,
                       text=True, env=dict(os.environ, PATH=f"{tmp}/bin:{os.environ['PATH']}"))
    check("--net loopback needs bubblewrap" in r.stderr, f"--net loopback's error names it {r.stderr}")
    pid = tmp / "pid"
    (tmp / "shotbox").mkdir()
    (tmp / "shotbox/targets.toml").write_text(f'[deaf]\nkind = "targets_test:Deaf"\npid = "{pid}"\n' + "".join(
        f'[{name}]\nkind = "targets_test:Fake"\npid = "{pid}"\n{more}\n' for name, more in (
            ("one", ""), ("breaks", "breaks = true"), ("hangs", "hangs = true"),
            ("big", "memory_gb = 99999"),
            ("bare", 'lacks = "there is no such thing"'))))
    env = dict(os.environ, XDG_CONFIG_HOME=str(tmp), XDG_STATE_HOME=str(tmp / "state"),
               PYTHONPATH=str(HERE.parent))

    def sb(*args):
        return subprocess.run([SB, "target", *args], capture_output=True, text=True, env=env)

    def gone(timeout=10):
        """The target's process has ended, having run, and left no files."""
        end = time.monotonic() + timeout
        dirs = tmp / "state/shotbox/targets"
        while time.monotonic() < end:
            if not Path(f"/proc/{pid.read_text()}").exists() \
                    and not [d for d in dirs.iterdir() if d.is_dir()]:
                return True
            time.sleep(0.1)
        return False

    try:
        r = sb("up", "one", "--port", "8000")
        got = json.loads(r.stdout or "{}")
        check(got.get("ports") == [8000] and got["actions"] == ["echo"]
              and Path(f"/proc/{pid.read_text()}").exists(), f"up says what it started {r.stderr}")
        r = sb("up", "one")
        check(r.returncode == 1 and got["lease"] in r.stderr, "a target that's leased isn't again")
        check(sb("act", got["lease"], "echo", "a", "b").stdout == "a b\n", "act does an action")
        r = sb("act", got["lease"], "fly")
        check(r.returncode == 77 and "doesn't support fly" in r.stderr,
              "one it doesn't support has a status of its own")
        check(sb("down", got["lease"]).returncode == 0 and gone(0.5), "down ends all of it")
        check(sb("act", got["lease"], "echo").returncode == 1, "act needs a lease that's on")

        both = [subprocess.Popen([SB, "target", "up", "one"], env=env, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, text=True) for _ in range(2)]
        said = [p.communicate() for p in both]
        check(sorted(p.returncode for p in both) == [0, 1]
              and sum("has it" in err for _, err in said) == 1, "of two askers at once, one gets it")
        check(sb("down", "--all").returncode == 0 and gone(0.5), "down --all ends it")

        r = subprocess.run(["sh", "-c", '"$@"; exit $?', "sh", SB, "target", "up", "one"],
                           env=env, capture_output=True, text=True)
        check(r.returncode == 0 and not gone(1), "with no owner, it outlasts the shell too")
        sb("down", "--all")
        owner = subprocess.Popen(["sleep", "300"])
        r = sb("up", "one", "--owner", str(owner.pid))
        check(r.returncode == 0 and not gone(1), "a lease outlasts the command that asked")
        owner.kill()
        owner.wait()
        check(gone(), "a lease ends with its owner")
        owner = subprocess.Popen(["sleep", "300"])
        r = sb("up", "deaf", "--owner", str(owner.pid))
        check(r.returncode == 0 and not gone(1), f"one that's to end in order starts {r.stderr}")
        owner.kill()
        owner.wait()
        check(gone(), "and ends with its owner though its keeper can't")
        r = sb("up", "one", "--for", "5s")
        check(r.returncode == 0 and gone(15), "a lease ends at its time limit")

        r = sb("up", "breaks")
        check(r.returncode == 1 and "halfway" in r.stderr and gone(0.5),
              "a start that fails halfway says why, and leaves nothing")
        for how in (signal.SIGTERM, signal.SIGHUP, signal.SIGKILL):
            pid.unlink()
            asking = subprocess.Popen([SB, "target", "up", "hangs"], env=env)
            while not pid.exists() or not pid.read_text():
                time.sleep(0.1)
            asking.send_signal(how)
            asking.wait()
            check(gone(5 if how == signal.SIGKILL else 0.5),
                  f"{how.name} to up as it waits ends the lease")
            sb("down", "--all")
        r = sb("up", "big")
        check(r.returncode == 1 and "needs 99999 GB" in r.stderr and " GB is" in r.stderr,
              "too little memory is refused, with both numbers")
        said = sb("list").stdout
        check("one: ready\n" in said and "bare: no: there is no such thing\n" in said,
              "list says which could start, and why not")
    finally:
        sb("down", "--all")
    return 1 if fails else 0


if __name__ == "__main__":
    if subprocess.run(["systemctl", "--user", "show-environment"], capture_output=True).returncode \
            or sys.version_info < (3, 11):
        print("skip  target's leases: no systemd of the user's, or Python before 3.11")
        sys.exit(0)
    with tempfile.TemporaryDirectory() as d:
        sys.exit(main(Path(d)))
