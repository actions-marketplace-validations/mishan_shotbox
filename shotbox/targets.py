"""`shotbox target`: a clean phone or another machine's browser, on a lease.

A lease is a unit of the user's systemd with a process of ours in it, the
keeper. What a target starts stays in the unit, so ending the unit ends all
of it, whoever asks, and however the keeper goes. The database says who
holds which target; whether a lease is still on is the unit's to say.

What a kind of target needs is its adapter's, a class made with the target's
config, with:
  actions     the names `act` takes
  memory_gb   what it needs free
  sealed      if it has one, whether its browser reaches only what it's lent
  lacks()     why it can't start here, or None
  start(l)    start it, given a Lease, and return, once a press works, what
              `up` prints: at least webdriver (a port in the lease's
              network) and capabilities
  act(l, info, action, args)   do one, given what start returned
  restore(lease)   if it has one: undo what the lease of that id changed,
              once its unit runs nothing. It's called for what's in `devices`
  stop()      if it has one, ends in order what the unit's end would cut off
"""

import argparse
import ctypes
import importlib
import io
import ipaddress
import json
import os
import re
import secrets
import select
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import closing, contextmanager, redirect_stdout, suppress
from pathlib import Path

from . import kept
from .options import Parser
from .session import SessionError, in_network, own_network
from .webdriver import UNASKED

KINDS = {"android": "shotbox.android:Android", "android-device": "shotbox.device:Device",
         "browser": "shotbox.browser:Local", "command": "shotbox.command:Command",
         "webdriver": "shotbox.webdriver:Running"}
STOP_S = 20     # for a kind that ends in order
UNSUPPORTED = 77    # what automake's tests, and others since, exit with to be skipped


def finish(words, seconds, **how):
    """Run it to its end: its exit code and what it said. It and all it
    started end with a run that's cut short; else what it left behind stays,
    in the process group of the number that's returned too."""
    with tempfile.TemporaryFile("w+", errors="replace") as out, tempfile.TemporaryFile("w+", errors="replace") as err:
        # Not pipes, which something left behind would hold open.
        proc = subprocess.Popen(words, stdin=subprocess.DEVNULL, stdout=out, stderr=err, start_new_session=True, **how)
        try:
            code = proc.wait(seconds)
        except BaseException:
            end_group(proc.pid)
            proc.wait()
            raise
        for said in (out, err):
            said.seek(0)
        return code, out.read().strip(), err.read().strip(), proc.pid


def end_group(number):
    with suppress(ProcessLookupError, PermissionError):
        os.killpg(number, signal.SIGKILL)


class Unable(SessionError):
    """What a target can't do, here or at all, which is no fault of what is tested."""


def home(kind, default):
    return Path(os.environ.get(f"XDG_{kind}_HOME") or Path.home() / default) / "shotbox"


def toml(path):
    try:
        import tomllib
    except ImportError:
        raise SessionError(f"reading {path} needs Python 3.11 or later") from None
    try:
        return tomllib.loads(path.read_text())
    except FileNotFoundError:
        raise SessionError(f"there's no {path}") from None
    except (OSError, ValueError) as e:
        raise SessionError(f"{path}: {e}") from None


def config(file=None):
    """The user's targets; or a file's own, and those of the user's that its `use` names."""
    path = home("CONFIG", ".config") / "targets.toml"
    if not file:
        return toml(path)
    here = toml(file)
    use = here.pop("use", [])
    if not isinstance(use, list) or not all(isinstance(n, str) for n in use):
        raise SessionError(f"{file}: use is a list of targets' names")
    theirs = toml(path) if use else {}
    if lost := [n for n in use if n not in theirs]:
        raise SessionError(f"{file}: use: {path} has no {', '.join(lost)}")
    return {n: theirs[n] for n in use} | here


def adapter(name, conf):
    if not re.fullmatch(r"[\w-]+", name):
        raise SessionError(f"target {name!r}: a name is letters, digits, - and _")
    kind = conf.get("kind", "") if isinstance(conf, dict) else ""
    module, _, cls = KINDS.get(kind, kind).partition(":")
    try:
        return getattr(importlib.import_module(module), cls)(conf)
    except (ImportError, AttributeError, ValueError):
        raise SessionError(f"target {name}: no kind {kind!r}") from None
    except KeyError as e:
        raise SessionError(f"target {name}: its config has no {e}") from None


def database():
    state = home("STATE", ".local/state")
    state.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(state / "targets.db", timeout=30, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute("CREATE TABLE IF NOT EXISTS leases (id TEXT PRIMARY KEY, target TEXT UNIQUE NOT "
               "NULL, asked TEXT NOT NULL, net INTEGER, info TEXT, error TEXT)")
    db.execute("CREATE TABLE IF NOT EXISTS bases (target TEXT PRIMARY KEY, made TEXT NOT NULL)")
    db.execute("CREATE TABLE IF NOT EXISTS devices (serial TEXT PRIMARY KEY, lease TEXT NOT "
               "NULL, config TEXT NOT NULL, was TEXT NOT NULL)")
    return db


def unit(lease):
    return f"shotbox-target-{lease}.service"


def systemctl(*args):
    return subprocess.run(["systemctl", "--user", *args], capture_output=True, text=True)


def on(lease):
    """Whether any of it may still run: a unit that's stopping is."""
    return systemctl("is-active", unit(lease)).stdout.strip() in (
        "active", "activating", "deactivating")


def holder(db, target):
    """The lease on it, if there is one; one that ended is forgotten."""
    row = db.execute("SELECT id FROM leases WHERE target = ?", (target,)).fetchone()
    if row and on(row["id"]):
        return row["id"]
    if row:     # by its id: another may have been made since
        db.execute("DELETE FROM leases WHERE id = ?", (row["id"],))


def free_gb():
    kb = re.search(r"MemAvailable:\s+(\d+)", Path("/proc/meminfo").read_text())[1]
    return int(kb) / 2**20


def why_not(db, name, a):
    held = holder(db, name)
    if held:
        return f"lease {held} has it"
    for program in ("systemd-run", "bwrap", "nsenter"):
        if not shutil.which(program):
            return f"there's no {program}"
    if systemctl("show-environment").returncode:
        return "there's no systemd of the user's to run it in"
    if free_gb() < a.memory_gb:
        return f"it needs {a.memory_gb:g} GB of memory free, and {free_gb():.1f} GB is"
    return a.lacks()


def born(pid):
    """When a process started, which tells it from a later one of its pid."""
    try:
        stat = Path(f"/proc/{pid}/stat").read_text()
    except OSError:
        return None
    return stat[stat.rindex(")") + 2:].split()[19]


class Lease:
    """What an adapter starts a target with."""

    def __init__(self, row):
        self.id, self.target, self.net = row["id"], row["target"], row["net"]
        self.asked = json.loads(row["asked"])
        state = home("STATE", ".local/state") / "targets"
        self.scratch = state / self.id          # gone with the lease
        self.base = state / f"base-{self.target}"   # the clean snapshot

    def base_is(self, made):
        with closing(database()) as db:
            row = db.execute("SELECT made FROM bases WHERE target = ?", (self.target,)).fetchone()
        return bool(row) and row["made"] == made

    def new_base(self):
        with closing(database()) as db:
            db.execute("DELETE FROM bases WHERE target = ?", (self.target,))
        shutil.rmtree(self.base, ignore_errors=True)
        self.base.mkdir(parents=True)

    def base_done(self, made):
        with closing(database()) as db:
            db.execute("INSERT INTO bases VALUES (?, ?)", (self.target, made))

    def spawn(self, cmd, net=None, **kw):
        """Start `cmd` in the lease's network, or another own_network() made;
        its output is the lease's log."""
        return subprocess.Popen(in_network(net or self.net, cmd), stdin=subprocess.DEVNULL, **kw)

    def run(self, cmd, timeout=60, **kw):
        """What `cmd` prints, in bytes, run in the lease's network."""
        try:
            return subprocess.run(in_network(self.net, cmd), stdin=subprocess.DEVNULL, check=True,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  timeout=timeout, **kw).stdout
        except subprocess.CalledProcessError as e:
            said = (e.stderr or e.stdout).decode(errors="replace").strip()
            raise SessionError(f"{Path(cmd[0]).name} {' '.join(cmd[1:])}: {said}") from None
        except subprocess.TimeoutExpired:
            raise SessionError(f"{Path(cmd[0]).name} {' '.join(cmd[1:])}: "
                               f"no answer in {timeout}s") from None

    def listen(self, port=0):
        """A listening socket in the lease's network, held out here."""
        ours, theirs = socket.socketpair()
        with ours, theirs:
            # A socket stays in the network it was made in, whoever holds it.
            self.run([sys.executable, "-c",
                      "import socket, sys; "
                      "s = socket.create_server(('127.0.0.1', int(sys.argv[2]))); "
                      "c = socket.socket(fileno=int(sys.argv[1])); "
                      "socket.send_fds(c, [b'.'], [s.fileno()])", str(theirs.fileno()), str(port)],
                     pass_fds=(theirs.fileno(),))
            return socket.socket(fileno=socket.recv_fds(ours, 1, 1)[1][0])

    def let_in(self, upstream, port=0):
        """A port in the lease's network whose connections go where
        `upstream`, given each, connects to outside it."""
        listener = self.listen(port)
        threading.Thread(target=relay, args=(listener, upstream), daemon=True).start()
        return listener.getsockname()[1]

    def forward(self, port, inside=0):
        """A port in the lease's network, any or `inside`, that is the host's `port`."""
        return self.let_in(lambda _: socket.create_connection(("localhost", port), 10), inside)

    def expose(self, port):
        """A port of the host's that is a driver's `port` in the lease's network."""
        listener = unasked()
        here = listener.getsockname()[1]
        self.hand(listener, port, self.net, os.getuid())
        return here

    def hand(self, listener, port, net, uid=""):
        """Send `listener`'s connections to `port` in the network `net`: with
        a `uid` it's a driver's, and only requests that are its, from the host,
        and that no page made."""
        with listener:
            return subprocess.Popen([sys.executable, "-m", "shotbox.targets", "relay", str(net),
                                     str(listener.fileno()), str(port), str(uid)],
                                    stdin=subprocess.DEVNULL, pass_fds=(listener.fileno(),))

    def guard(self, net, *ports):
        """Let nothing but our relays connect to what listens in `net`, or on these ports of it."""
        subprocess.run([sys.executable, "-m", "shotbox.targets", "guard", str(net), *map(str, ports)],
                       stdin=subprocess.DEVNULL, check=True)


def unasked():
    """A listening socket for a driver, on a port that browsers don't let a page ask."""
    for port in UNASKED:
        with suppress(OSError):
            return socket.create_server(("127.0.0.1", port))
    raise SessionError(f"no port is free for its driver: it has to be one of {', '.join(map(str, UNASKED))}")


def join(pid):
    """Move this process into an own_network(). What in_network() runs has no
    rights over it: they go at exec."""
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.setns(os.pidfd_open(pid), 0x10000000 | 0x40000000):     # CLONE_NEWUSER, CLONE_NEWNET
        raise OSError(ctypes.get_errno(), "setns")


MARK = 1    # on our relays' sockets


def no_nft():
    if not shutil.which("nft", path=f"{os.environ['PATH']}:/usr/sbin"):
        return "there's no nft: install nftables"


def guard(ports):
    to = f"tcp dport {{ {', '.join(ports)} }}" if ports else ""
    udp = "" if ports else f"meta mark != {MARK} meta l4proto udp drop"
    nft = ctypes.CDLL("libnftables.so.1")
    nft.nft_ctx_new.restype = ctypes.c_void_p
    # Only what opens a connection: those made before stay.
    return nft.nft_run_cmd_from_buffer(ctypes.c_void_p(nft.nft_ctx_new(0)), f"""
        table inet shotbox {{
            chain out {{
                type filter hook output priority 0;
                meta mark != {MARK} {to} tcp flags & (syn | ack) == syn reject with tcp reset
                {udp}
            }}
        }}
        """.encode())


@contextmanager
def tables():
    """This network's connections, wherever this process goes next."""
    with open("/proc/net/tcp") as four, open("/proc/net/tcp6") as six:
        yield four, six


reading = threading.Lock()  # each connection has a thread, and all share the tables


def owned(conn, tables, uid):
    """Whether the other end of `conn`, on this machine, is `uid`'s."""
    def end(address):   # as the kernel writes it, at the end of an IPv6 one too
        ip = int.from_bytes(socket.inet_aton(address[0]), sys.byteorder)
        return f"{ip:08X}:{address[1]:04X}"
    here, there = end(conn.getsockname()), end(conn.getpeername())
    with reading:
        for table in tables:
            table.seek(0)
            for row in map(str.split, table):
                if row[1].endswith(there) and row[2].endswith(here):
                    # One that's closed has no inode, and says it's root's.
                    return row[9] != "0" and int(row[7]) == uid
    return False


def request(conn):
    """What `conn` asks for first: the verb, address, version, headers and what follows."""
    head = b""
    while b"\r\n\r\n" not in head:
        data = conn.recv(65536)
        if not data or len(head) > 2**20:
            raise OSError("no request")
        head += data
    head, body = head.split(b"\r\n\r\n", 1)
    first, *lines = head.split(b"\r\n")
    return *first.split(b" "), lines, body


def alone(verb, url, version, lines, body):
    """The same, as the only request of its connection."""
    lines = [n for n in lines if not re.match(rb"(proxy-)?connection:", n, re.I)]
    return b"\r\n".join([b" ".join([verb, url, version]), *lines, b"Connection: close", b"", body])


def by_a_program(conn):
    """What to ask a driver for `conn`, unless a browser marked it as a page's doing."""
    verb, url, version, lines, body = request(conn)
    names = {n.split(b":")[0].strip().lower() for n in lines}
    if any(n == b"origin" or n.startswith(b"sec-fetch-") for n in names):
        raise OSError("a page's")
    if b"upgrade" in names:
        return b"\r\n".join([b" ".join([verb, url, version]), *lines, b"", body])
    return alone(verb, url, version, lines, body)


def relay_to(net, listener, port, uid):
    def upstream(conn):
        if uid and not owned(conn, host, int(uid)):
            raise OSError("not the owner's")
        asked = by_a_program(conn) if uid else b""
        s = socket.socket()
        s.setsockopt(socket.SOL_SOCKET, socket.SO_MARK, MARK)
        s.settimeout(10)
        s.connect(("127.0.0.1", port))
        s.sendall(asked)
        return s
    with tables() as host:
        join(net)
        relay(listener, upstream)


def relay(listener, upstream):
    def pump(a, b):
        try:
            while data := a.recv(65536):
                b.sendall(data)
            b.shutdown(socket.SHUT_WR)
        except OSError:
            for s in (a, b):
                try:
                    s.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass

    def one(conn):
        with conn:
            try:
                there = upstream(conn)
            except (OSError, ValueError):
                return
            with there:
                there.settimeout(None)
                back = threading.Thread(target=pump, args=(there, conn), daemon=True)
                back.start()
                pump(conn, there)
                back.join()

    while True:
        conn, _ = listener.accept()
        threading.Thread(target=one, args=(conn,), daemon=True).start()


def public(host, port):
    """A connection to `host`, if it's on the internet: never this
    machine or a network it's on. IPv4 only, since a LAN's IPv6 addresses
    look like anyone's."""
    if port not in (80, 443):
        raise OSError(f"{port} isn't a port of the web's")
    # Connected to by the address that was checked: a second lookup may differ.
    ip = socket.getaddrinfo(host, port, socket.AF_INET)[0][4][0]
    if not on_the_internet(ip):
        raise OSError(f"{host} is {ip}, which isn't on the internet")
    return socket.create_connection((ip, port), 20)


def on_the_internet(address):
    """Whether an address is, and isn't this machine's nor of a network it's on."""
    out = subprocess.run(["ip", "-4", "-j", "addr"], capture_output=True, check=True).stdout
    near = [ipaddress.ip_network(f"{a['local']}/{a['prefixlen']}", strict=False)
            for link in json.loads(out) for a in link["addr_info"]]
    ip = ipaddress.ip_address(address)
    return ip.is_global and not ip.is_multicast and not any(ip in n for n in near)


def web(conn):
    """An HTTP proxy's upstream for what `conn` asks for first."""
    verb, url, version, lines, body = request(conn)
    try:
        if verb == b"CONNECT":
            host, port = url.decode().rsplit(":", 1)
            there = public(host, int(port))
            conn.sendall(b"HTTP/1.1 200 OK\r\n\r\n")
            there.sendall(body)
            return there
        host, port, path = re.fullmatch(rb"http://([^/:?]+)(?::(\d+))?(.*)", url).groups()
        there = public(host.decode(), int(port or 80))
    except (OSError, AttributeError):
        conn.sendall(b"HTTP/1.1 502 Not on the internet\r\nContent-Length: 0\r\n\r\n")
        raise OSError("refused") from None
    # The connection's next may be for another host.
    there.sendall(alone(verb, path or b"/", version, lines, body))
    return there


def forget_ended():
    """The scratch folders of keepers that were killed, which had no time to."""
    for folder, made in kept.stale():
        words = (made or {}).get("command", [])
        if len(words) > 1 and words[1] == "keep" and Path(words[0]).name == "targets.py":
            shutil.rmtree(folder, ignore_errors=True)


def keep(lease):
    """The unit's own process: starts the target, and lasts as long as the
    processes it's for: `up`, until that has told of the lease, and its owner."""
    db = database()
    db.execute("BEGIN IMMEDIATE")   # once `up` has committed it
    row = db.execute("SELECT * FROM leases WHERE id = ?", (lease,)).fetchone()
    db.execute("COMMIT")
    asked = json.loads(row["asked"])
    needs = {}
    for who in {"up", "owner"} & asked.keys():
        pid, since = asked[who]
        try:
            needs[who] = os.pidfd_open(pid)
        except OSError:
            return
        if born(pid) != since:
            return

    def watch():
        ended = select.select([*needs.values()], [], [])[0]
        if ended == [needs["up"]]:
            with closing(database()) as db:
                row = db.execute("SELECT asked FROM leases WHERE id = ?", (lease,)).fetchone()
            if row and "up" not in json.loads(row["asked"]):
                select.select([needs["owner"]] if "owner" in needs else [], [], [])
        if not stop:
            os._exit(0)
        os.kill(os.getpid(), signal.SIGTERM)    # the main thread's to do
        time.sleep(STOP_S)      # and ours, if it can't
        os._exit(1)
    kind = adapter(row["target"], asked["config"])
    stop = getattr(kind, "stop", None)
    if stop:
        def finish_up(*_):
            signal.signal(signal.SIGTERM, signal.SIG_IGN)   # a second would cut it off
            sys.exit("SIGTERM ended it as it started")
        signal.signal(signal.SIGTERM, finish_up)
        forget_ended()
    threading.Thread(target=watch, daemon=True).start()
    try:
        _, net = own_network()
        db.execute("UPDATE leases SET net = ? WHERE id = ?", (net, lease))
        row = db.execute("SELECT * FROM leases WHERE id = ?", (lease,)).fetchone()
        info = kind.start(Lease(row))
        db.execute("UPDATE leases SET info = ? WHERE id = ?", (json.dumps(info), lease))
        # Not one long wait: a signal that comes just as it begins doesn't end it.
        while True:
            time.sleep(1)
    except (Exception, SystemExit) as e:
        db.execute("UPDATE leases SET error = ? WHERE id = ? AND info IS NULL", (str(e) or repr(e), lease))
        raise
    finally:
        if stop:
            signal.signal(signal.SIGTERM, signal.SIG_IGN)   # `up` ends the unit once it's told of an error
            stop()


@contextmanager
def signals_fail():
    """A signal that would end us raises meanwhile, so that a lease nobody has
    been told of ends as by any failure. Only the main thread can set that, and
    a script's own handlers are back afterwards."""
    was = {}
    try:
        if threading.current_thread() is threading.main_thread():
            for sig in (signal.SIGTERM, signal.SIGHUP):
                was[sig] = signal.signal(sig, lambda n, _: sys.exit(128 + n))
        yield
    finally:
        for sig, handler in was.items():
            signal.signal(sig, handler or signal.SIG_DFL)   # None is one that Python didn't set


def kind_of(conf):
    return conf.get("kind") if isinstance(conf, dict) else None


def by_its_word(name, conf, proxy):
    """What isn't known of a target that's to go by a proxy, as notes."""
    return [f"That {name}'s browser goes by the proxy is its program's word: Chrome can still send WebRTC past one."] if proxy and kind_of(conf) == "command" else []


@signals_fail()
def up(a):
    conf = config(a.config).get(a.name)
    if conf is None:
        raise SessionError(f"no target {a.name} in the config")
    kind = adapter(a.name, conf)
    asked = {"config": conf, "ports": [*dict.fromkeys([*a.port, *([a.proxy] if a.proxy else [])])], "internet": a.internet, "proxy": a.proxy,
             "up": [os.getpid(), born(os.getpid())]}
    if a.owner:
        asked["owner"] = [a.owner, born(a.owner)]
        if asked["owner"][1] is None:
            raise SessionError(f"there's no process {a.owner} to hold the lease")
    lease = secrets.token_hex(4)
    state = home("STATE", ".local/state") / "targets"
    log = state / f"{a.name}.log"
    db = database()
    db.execute("BEGIN IMMEDIATE")
    try:
        why = why_not(db, a.name, kind)
        if why:
            raise SessionError(f"can't start {a.name}: {why}")
        (state / lease).mkdir(parents=True)
        db.execute("INSERT INTO leases (id, target, asked) VALUES (?, ?, ?)",
                   (lease, a.name, json.dumps(asked)))
    except BaseException:
        db.execute("ROLLBACK")
        raise
    env = {"PYTHONPATH": ":".join([str(Path(__file__).resolve().parent.parent),
                                   *filter(None, sys.path)]), "PATH": os.environ["PATH"],
           "XDG_STATE_HOME": str(state.parent.parent),
           **{k: os.environ[k] for k in ("TMPDIR",) if k in os.environ}}
    restore = [f'--property=ExecStopPost=-"{sys.executable}" -m shotbox.targets restore {lease}'
               ] if hasattr(kind, "restore") else []
    try:
        # "truncate:" would empty it again for ExecStopPost.
        log.unlink(missing_ok=True)
        # Before the commit, or another asker would see a lease with no unit.
        got = subprocess.run(
            ["systemd-run", "--user", "--quiet", "--collect", "--service-type=exec",
             f"--unit={unit(lease)}", f"--property=RuntimeMaxSec={a.seconds}",
             # Nothing it leaves is kept, so nothing gets to save it.
             *(["--property=KillMode=mixed", f"--property=TimeoutStopSec={STOP_S}"] if hasattr(kind, "stop")
               else ["--property=KillSignal=SIGKILL"]), f"--property=StandardOutput=append:{log}",
             "--property=StandardError=inherit", *restore,
             f'--property=ExecStopPost=/bin/rm -rf -- "{state / lease}"',
             *[f"--setenv={k}={v}" for k, v in env.items()],
             "--", sys.executable, "-m", "shotbox.targets", "keep", lease],
            capture_output=True, text=True)
        db.execute("COMMIT")
        if got.returncode:
            shutil.rmtree(state / lease, ignore_errors=True)
            raise SessionError(f"systemd-run: {got.stderr.strip()}")
        while True:
            alive = on(lease)
            row = db.execute("SELECT info, error FROM leases WHERE id = ?", (lease,)).fetchone()
            if row is None or row["error"] or not alive:
                said = row and row["error"] or "it ended before it was ready"
                raise SessionError(f"{a.name} didn't start: {said}; its log is {log}")
            if row["info"]:
                break
            time.sleep(0.2)
        info = json.loads(row["info"])
        print(json.dumps({"lease": lease, "target": a.name, **info, "ports": [*dict.fromkeys(a.port)],
                          "actions": sorted(kind.actions)}), flush=True)
        for note in by_its_word(a.name, conf, a.proxy):
            print(note, file=sys.stderr)
        del asked["up"]
        db.execute("UPDATE leases SET asked = ? WHERE id = ?", (json.dumps(asked), lease))
    except BaseException:
        end(db, lease)
        raise
    return 0


def reach(ports, config=None, proxy=None):
    """The words that ask `up` for them."""
    return [*(w for p in ports for w in ("--port", str(p))), *(["--config", str(config)] if config else []),
            *(["--proxy", str(proxy)] if proxy else [])]


def take(name, *options):
    """What `up` prints of a lease of this process's."""
    said = io.StringIO()
    with redirect_stdout(said):
        main(["up", name, "--owner", str(os.getpid()), *options])
    return json.loads(said.getvalue())


def end(db, lease):
    systemctl("stop", unit(lease))
    if on(lease):
        raise SessionError(f"lease {lease} is still on: systemctl --user status {unit(lease)}")
    db.execute("DELETE FROM leases WHERE id = ?", (lease,))
    if db.execute("SELECT 1 FROM devices WHERE lease = ?", (lease,)).fetchone():
        sys.stderr.write(f"shotbox: lease {lease}'s device isn't put back; its next up will\n")


def restore(lease):
    """Run by the unit as it stops, however it stops."""
    with closing(database()) as db:
        row = db.execute("SELECT config FROM devices WHERE lease = ?", (lease,)).fetchone()
    if row:
        adapter("device", json.loads(row["config"])).restore(lease)


def down(a):
    db = database()
    leases = [r["id"] for r in db.execute("SELECT id FROM leases")]
    if not a.all:
        if a.lease not in leases:
            raise SessionError(f"no lease {a.lease}")
        leases = [a.lease]
    for lease in leases:
        end(db, lease)
    return 0


def do(lease, action, args):
    """What the target says to it, or Unable."""
    row = database().execute("SELECT * FROM leases WHERE id = ?", (lease,)).fetchone()
    if row is None or not row["info"] or not on(lease):
        raise SessionError(f"no lease {lease}, or it has ended")
    lease = Lease(row)
    kind = adapter(row["target"], lease.asked["config"])
    if action not in kind.actions:
        raise Unable(f"{row['target']} doesn't support {action}, only {', '.join(sorted(kind.actions))}")
    return kind.act(lease, json.loads(row["info"]), action, args)


def act(a):
    try:
        said = do(a.lease, a.action, a.args)
    except Unable as e:
        sys.stderr.write(f"shotbox: {e}\n")
        return UNSUPPORTED
    if said:
        print(said)
    return 0


def list_(a):
    db, all_ = database(), []
    for name, conf in config(a.config).items():
        kind = None
        try:
            kind = adapter(name, conf)
            why = why_not(db, name, kind)
        except SessionError as e:
            why = str(e)
        all_.append({"name": name, "kind": kind_of(conf), "why_not": why,
                     "sealed": getattr(kind, "sealed", False)})
    if a.json:
        print(json.dumps(all_))
    else:
        for t in all_:
            print(f"{t['name']}: " + (f"no: {t['why_not']}" if t["why_not"] else "ready"))
    return 0


def found(_):
    from .browser import found as here
    can, why_not = here()
    for name, conf in can.items():
        print(f"[{name}]\n" + "".join(f"{k} = {json.dumps(v)}\n" for k, v in conf.items()))
    for name, why in why_not.items():
        sys.stderr.write(f"shotbox: no {name}: {why}\n")
    return 0 if can else 1


def seconds(text):
    m = re.fullmatch(r"([1-9]\d*)([smh])", text)
    if not m:
        raise argparse.ArgumentTypeError(f"a time is 90s, 30m or 2h, not {text!r}")
    return int(m[1]) * {"s": 1, "m": 60, "h": 3600}[m[2]]


def tcp_port(text):
    if not (text.isdigit() and 0 < int(text) < 65536):
        raise argparse.ArgumentTypeError(f"no port {text!r}")
    return int(text)


def main(argv):
    p = Parser(prog="shotbox target", description="A clean phone or another "
               "machine's browser, on a lease: docs/targets.md.")
    sub = p.add_subparsers(required=True, metavar="COMMAND")
    q = sub.add_parser("list", help="the config's targets, and whether each could start now")
    where = {"type": Path, "metavar": "FILE", "help": "a file of targets, instead of the user's config"}
    q.add_argument("--config", **where)
    q.add_argument("--json", action="store_true", help="a list of objects: name, kind, why_not, and "
                   "sealed if its browser reaches only what it's lent")
    q.set_defaults(run=list_)
    q = sub.add_parser("found", help="the browsers here that can be driven, as a config's tables")
    q.set_defaults(run=found)
    q = sub.add_parser("up", help="start a clean one, and say how to drive it, in JSON")
    q.add_argument("name")
    q.add_argument("--config", **where)
    q.add_argument("--port", type=tcp_port, action="append", default=[], metavar="N",
                   help="the host's port N, as http://localhost:N there (repeatable)")
    q.add_argument("--for", type=seconds, default=1800, dest="seconds", metavar="TIME",
                   help="end it this long after asking: 90s, 30m, 2h (default 30m)")
    q.add_argument("--proxy", type=tcp_port, metavar="N",
                   help="have its browser go by the HTTP proxy on the host's port N, or fail")
    q.add_argument("--internet", action="store_true",
                   help="let it reach the web, though never the LAN")
    q.add_argument("--owner", type=int, metavar="PID",
                   help="end it when this process does too")
    q.set_defaults(run=up)
    q = sub.add_parser("act", help=f"do what WebDriver can't; exits {UNSUPPORTED} if this "
                                   "target can't either")
    q.add_argument("lease")
    q.add_argument("action")
    q.add_argument("args", nargs="*")
    q.set_defaults(run=act)
    q = sub.add_parser("down", help="end a lease")
    which = q.add_mutually_exclusive_group(required=True)
    which.add_argument("lease", nargs="?")
    which.add_argument("--all", action="store_true", help="every lease of yours")
    q.set_defaults(run=down)
    a = p.parse_args(argv)
    return a.run(a)


if __name__ == "__main__":
    if sys.argv[1] == "keep":
        keep(sys.argv[2])
    elif sys.argv[1] == "restore":
        restore(sys.argv[2])
    elif sys.argv[1] == "guard":
        join(int(sys.argv[2]))
        sys.exit(guard(sys.argv[3:]))
    else:
        net, fd, to = map(int, sys.argv[2:5])
        relay_to(net, socket.socket(fileno=fd), to, sys.argv[5])
