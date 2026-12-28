#!/usr/bin/env python3
"""shotbox target's `browser` kind, with each browser here that can be driven:
what its pages reach, and what's left of one that didn't start.
test/browser_target_test.py."""

import contextlib
import http.server
import importlib.util
import io
import json
import os
import select
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from unittest import mock
from urllib.parse import quote, urlsplit

HERE = Path(__file__).resolve()
sys.path.insert(0, str(HERE.parent.parent))
import shotbox  # noqa: E402
from shotbox import browser, targets, walk, webdriver  # noqa: E402
from shotbox.session import SessionError  # noqa: E402

ASK = (HERE.parent / "fixtures/ask.html").read_bytes()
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
        body = ASK if self.path.startswith("/ask?") else b"<title>Here</title>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        self.rfile.read(int(self.headers["Content-Length"]))
        self.send_response(307)
        self.send_header("Location", self.path.partition("?")[2])
        self.end_headers()

    def log_message(self, *_):
        pass


def served(kind=Page):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), kind)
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
    with shotbox.lent(name, [lent.server_port] * 2, config=config, seconds=120) as page:
        check(json.loads(target("list", "--json", "--config", config)[1])[0]["why_not"], f"{name}: it's lent")
        page.go(f"http://localhost:{lent.server_port}/", 30)
        check(page.title() == "Here", f"{name}: a page of the port it was lent opens")
        ports = [lent.server_port, other.server_port, urlsplit(page.url).port]
        page.run("""window.said = {}; for (const port of arguments[0]) for (const host of ['localhost', '127.0.0.1'])
            fetch(`http://${host}:${port}/session`, port === arguments[0][2] ? { method: 'POST', mode: 'no-cors', body: arguments[1] } : { mode: 'no-cors' })
                .then(() => { said[host + port] = 'answered'; }, () => { said[host + port] = 'refused'; }); return true;""", ports, ask)
        end = time.monotonic() + 30
        while len(said := page.run("return said")) < 6 and time.monotonic() < end:
            time.sleep(.2)
        got_ = [[said.get(host + str(p)) for host in ("localhost", "127.0.0.1")] for p in ports]
        check(got_ == [["answered"] * 2, ["refused"] * 2, ["refused"] * 2] and not other.asked and not ran.exists(),
              f"{name}: it reaches that port, not another, nor its driver {got_} {other.asked} {ran.exists()}")
        if page.socket and not importlib.util.find_spec("websockets"):
            print(f"skip  {name}: its console is heard: no websockets")
        else:
            check(not page.socket or page.socket.count("/session/") == 1 and page_listens(page), f"{name}: its console is heard {page.deaf}")
    check(json.loads(target("list", "--json", "--config", config)[1])[0]["why_not"] is None, f"{name}: and it ends with the block")


def ended_by_another(tmp, name):
    """A lease that couldn't be ended is told of, and hides nothing."""
    said = io.StringIO()
    with contextlib.redirect_stderr(said), shotbox.lent(name, config=tmp / f"{name}.toml", seconds=60):
        check(target("down", "--all")[0] == 0 and not said.getvalue(), f"{name}: another ends its lease")
    check(f"{name} may have left something running" in said.getvalue() and "no lease" in said.getvalue(), f"and that we couldn't is told {said.getvalue()}")


def asked_for_both(tmp, name, conf):
    """What a script asks for is added to its config's, not put in its place."""
    config = tmp / f"{name}-both.toml"
    key, theirs, ours, see = {
        "chrome": ("goog:chromeOptions", {"args": ["--user-agent=theirs"]}, {"args": ["--force-device-scale-factor=3"]}, "return [navigator.userAgent, devicePixelRatio]"),
        "firefox": ("moz:firefoxOptions", {"prefs": {"general.useragent.override": "theirs"}}, {"prefs": {"layout.css.devPixelsPerPx": "3.0"}},
                    "return [navigator.userAgent, devicePixelRatio]")}[name]
    config.write_text(f'[{name}]\nkind = "browser"\ndriver = "{conf["driver"]}"\ncapabilities = {in_toml({"browserName": name, key: theirs})}\n')
    with shotbox.lent(name, config=config, capabilities={key: ours}, seconds=60) as page:
        got = page.run(see)
    check(got == ["theirs", 3], f"{name}: its config's capabilities and a script's {got}")


def two_at_once(tmp, name):
    """Blocks inside each other end by themselves, tell the script's own
    error, and leave alone what the script started."""
    config = tmp / f"{name}-two.toml"
    config.write_text("".join(f'[{one}]\nkind = "browser"\ndriver = "{shutil.which(browser.HERE[name][0])}"\n' for one in ("a", "b")))
    said, before, inside = "", dict(os.environ), None
    try:
        with shotbox.lent("a", config=config, seconds=60) as a:
            with shotbox.lent("b", config=config, seconds=60) as b:
                inside = subprocess.Popen(["sleep", "50"])
                check(a.run("return 1") == b.run("return 1") == 1, f"{name}: two are lent at once")
            check(inside.poll() is None and a.run("return 2") == 2, f"{name}: the first, and a program of the script's, outlive the second {inside.poll()}")
            raise ZeroDivisionError("the script's own")
    except Exception as e:
        said = repr(e)
    check(said == "ZeroDivisionError(\"the script's own\")", f"{name}: what went wrong in the block is what's raised {said}")
    check(inside.poll() is None, f"{name}: the script's program goes on after both {inside.poll()}")
    inside.kill()
    inside.wait()
    on = [t["name"] for t in json.loads(target("list", "--json", "--config", config)[1]) if t["why_not"]]
    check(not on and os.environ == before, f"{name}: neither lease is left {on}")
    target("down", "--all")


def signals_kept(tmp, name):
    """A script's handlers are its own again once it has its browser, or can't
    have one; and one is lent to a thread, which can't set any."""
    heard, got = [], []

    def mine(*_):
        heard.append(1)
    was = {sig: signal.signal(sig, mine) for sig in (signal.SIGTERM, signal.SIGHUP)}

    def kept():
        return all(signal.getsignal(sig) is mine for sig in was)
    try:
        with shotbox.lent(name, config=tmp / f"{name}.toml", seconds=60) as page:
            inside = kept()
            os.kill(os.getpid(), signal.SIGTERM)
            check(inside and heard == [1] and page.run("return 1") == 1, f"{name}: a script's own handler hears a signal in the block, and it goes on {heard}")
        check(kept(), f"{name}: and after it")
        (tmp / "ends.toml").write_text(f'[ends]\nkind = "browser"\ndriver = "{program(tmp / "ends/chromedriver", "exit 3")}"\n')
        for bad in ("none", "ends"):
            try:
                with shotbox.lent(bad, config=tmp / "ends.toml", seconds=60):
                    got.append("lent")
            except SessionError as e:
                got.append(str(e))
        check(kept() and "no target none" in got[0] and "ends didn't start" in got[1], f"{name}: and where none can start {got}")

        def in_a_thread():
            with shotbox.lent(name, config=tmp / f"{name}.toml", seconds=60) as page:
                got.append(page.run("return 2"))
        thread = threading.Thread(target=in_a_thread)
        thread.start()
        thread.join()
        check(got[2:] == [2] and kept(), f"{name}: one is lent to a thread {got[2:]}")
    finally:
        for sig, handler in was.items():
            signal.signal(sig, handler)


def in_toml(value):
    """A dict of dicts, lists and strings, as TOML has it in a line."""
    return "{" + ", ".join(f"{json.dumps(k)} = {in_toml(v)}" for k, v in value.items()) + "}" if isinstance(value, dict) else json.dumps(value)


INSIDE = """import socket, sys
from shotbox import targets
targets.join(int(sys.argv[1]))
for port in sys.argv[2:]:
    try:
        socket.create_connection(("127.0.0.1", int(port)), 5).close()
        print("came in")
    except ConnectionRefusedError:
        print("refused")"""


def shut_twice(tmp, name):
    """Each of the two that keep pages from a driver, by itself: nothing in
    the session connects to it, and nothing a browser marks passes from outside."""
    config = tmp / f"{name}.toml"
    with shotbox.lent(name, config=config, seconds=60) as page:
        ports = [urlsplit(u).port for u in (page.url, page.socket) if u]
        relays = [words for p in Path("/proc").glob("[0-9]*") if (words := words_of(p))[2:4] == ["shotbox.targets", "relay"] and words[6] in map(str, ports)]
        net = {words[4] for words in relays}
        said = subprocess.run([sys.executable, "-c", INSIDE, *net, *map(str, ports)], capture_output=True, text=True, cwd=HERE.parent.parent)
        check(len(net) == 1 and said.stdout.split("\n")[:-1] == ["refused"] * len(ports), f"{name}: nothing in there gets to its driver by {len(ports)} ports {said.stdout.split()} {said.stderr}")
        for port in ports:
            got = []
            for mark in ("X: y", "Origin: http://localhost:1", "Sec-Fetch-Mode: no-cors"):
                with socket.create_connection(("127.0.0.1", port), 10) as s, contextlib.suppress(OSError):
                    s.sendall(f"GET /status HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{mark}\r\n\r\n".encode())
                    got.append(b"HTTP/1.1" in s.recv(999))
                    continue
                got.append(False)
            check(got == [True, False, False], f"{name}: from outside, by {port}, all but what a browser marks {got}")


def words_of(process):
    try:
        return process.joinpath("cmdline").read_bytes().decode(errors="replace").split("\0") + [""] * 8
    except OSError:
        return [""] * 8


def page_listens(page):
    page.listen()
    page.run("console.error('a fault'); return 1")
    time.sleep(1)
    return any("a fault" in said for said in page.errors()[0])


HEADLESS = {"chrome": {"browserName": "chrome", "goog:chromeOptions": {"args": ["--headless=new"]}},
            "firefox": {"browserName": "firefox", "moz:firefoxOptions": {"args": ["-headless"]}}}


@contextlib.contextmanager
def running(driver, folder):
    """The address of a driver whose browsers have all this machine's network."""
    folder.mkdir()
    with targets.unasked() as one, socket.create_server(("127.0.0.1", 0)) as two:
        port, told = one.getsockname()[1], two.getsockname()[1]
    args, _ = browser.DRIVERS[Path(driver).name]
    proc = subprocess.Popen([driver, *(a.format(port=port, socket=told) for a in args)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            env={**os.environ, "TMPDIR": str(folder), "DBUS_SESSION_BUS_ADDRESS": "disabled:"}, start_new_session=True)
    url = f"http://127.0.0.1:{port}"
    try:
        for _ in range(50):
            with contextlib.suppress(webdriver.Silent):
                webdriver.ask(url + "/status")
                break
            time.sleep(.1)
        yield url
    finally:
        proc.kill()
        proc.wait()


@contextlib.contextmanager
def unsealed(name, driver, folder):
    """A page in one of those, without a window."""
    with running(driver, folder) as url, walk.guarded({}) as guard:
        page = webdriver.Browser(url, HEADLESS[name], None, guard)
        yield page
        page.quit()


def from_outside(tmp, name, here):
    """A page in another browser of the user's can't have a lent one's driver
    start a program, before a session or in one, though a program of theirs can."""
    config, ran, site = tmp / f"{name}.toml", tmp / f"{name}-outside", served()
    theirs = program(tmp / f"{name}-outsider", f"echo 'Mozilla Firefox 150.0'\ntouch '{ran}'")
    options = {"chrome": "goog:chromeOptions", "firefox": "moz:firefoxOptions"}[name]
    ask = {"capabilities": {"alwaysMatch": {options: {"binary": str(theirs)}}}}
    for other, conf in here.items():
        got = targets.take(name, "--config", str(config))
        url, caps = got["webdriver"], got["capabilities"]
        try:
            check(urlsplit(url).port in webdriver.UNASKED, f"{name}: its driver is where no page may ask {url}")
            with unsealed(other, conf["driver"], tmp / f"{name}-{other}") as page:

                def tried(*ports):
                    page.go(f"http://localhost:{site.server_port}/ask?" + quote(json.dumps({"ports": ports, "body": json.dumps(ask), "at": "session"})), 30)
                    time.sleep(3)
                    return ran.exists()
                idle = tried(urlsplit(url).port)
                session = webdriver.ask(url + "/session", "POST", {"capabilities": {"alwaysMatch": caps}}, 60)
                heard = session["capabilities"].get("webSocketUrl")
                busy = tried(urlsplit(url).port, *([urlsplit(heard).port] if isinstance(heard, str) else []))
                webdriver.ask(f"{url}/session/{session['sessionId']}", "DELETE")
                check(page.title() == "Ask" and not idle and not busy, f"{name}: a page in another {other} can't use its driver {idle} {busy}")
            with contextlib.suppress(webdriver.Refused, webdriver.Silent):
                webdriver.ask(url + "/session", "POST", ask, 20)
            check(ran.exists(), "though a program can")
        finally:
            targets.main(["down", got["lease"]])
        ran.unlink(missing_ok=True)


class Proxy(Page):
    def do_CONNECT(self):
        self.server.asked.append(self.path)
        self.send_error(502)


def by_proxy(tmp, name, conf):
    """One that isn't sealed goes by the proxy, to localhost too."""
    theirs, proxy = tmp / f"{name}-theirs.toml", served(Proxy)
    with running(conf["driver"], tmp / f"{name}-proxied") as url:
        theirs.write_text(f'[theirs]\nkind = "webdriver"\nurl = "{url}"\ncapabilities = {in_toml(HEADLESS[name])}\n')
        with shotbox.lent("theirs", config=theirs, proxy=proxy.server_port, seconds=120) as page:
            page.go("http://localhost:18099/x", 30)
            check(page.title() == "Here" and "http://localhost:18099/x" in proxy.asked, f"{name}: localhost is asked for by the proxy")
            page.run("""fetch('http://canary.invalid/').catch(() => 0); fetch('https://canary.invalid/').catch(() => 0);
                new WebSocket('ws://localhost:18098/'); return true;""")
            want = {"http://canary.invalid/", "canary.invalid:443", "localhost:18098"}
            end = time.monotonic() + 20
            while not want <= {*proxy.asked} and time.monotonic() < end:
                time.sleep(.1)
            check(want <= {*proxy.asked}, f"{name}: and all else {want - {*proxy.asked}}")
            check(not (got := past_it(page)), f"{name}: and nothing goes past it for WebRTC or WebTransport {got}")
        said = ""
        try:
            with shotbox.lent("theirs", config=theirs, proxy=proxy.server_port, capabilities={"goog:chromeOptions": {"args": ["--proxy-bypass-list=*"]}}):
                pass
        except SessionError as e:
            said = str(e)
        check("--proxy-bypass-list" in said and "theirs" in said, f"{name}: a script's capabilities can't undo it {said}")
        check(json.loads(target("list", "--json", "--config", theirs)[1])[0]["why_not"] is None, f"{name}: which is told before it's lent")


def sealed_by_proxy(tmp, name):
    """What a sealed one is asked for beyond its ports goes to the proxy."""
    proxy = served(Proxy)
    with shotbox.lent(name, config=tmp / f"{name}.toml", proxy=proxy.server_port, seconds=60) as page, contextlib.suppress(shotbox.Refused):
        page.go("http://canary.invalid/x", 30)
    check("http://canary.invalid/x" in proxy.asked, f"{name}: a sealed one goes by the proxy {proxy.asked}")


def past_it(page):
    """What reaches a UDP port and a TCP port of this machine that a page asks of as WebRTC and WebTransport do."""
    came = []
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp, socket.create_server(("", 0)) as tcp, socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as to:
        udp.bind(("", 0))
        to.connect(("192.0.2.1", 9))    # sends nothing, and says which address is this machine's: Firefox leaves loopback out
        page.run("""const [hosts, udp, tcp] = arguments, us = { username: 'a', credential: 'b' };
            window.kept = hosts.flatMap((h) => [{ urls: `stun:${h}:${udp}` }, { urls: `turn:${h}:${udp}`, ...us }, { urls: `turn:${h}:${tcp}?transport=tcp`, ...us }]).map((server) => {
                const c = new RTCPeerConnection({ iceServers: [server] });
                c.createDataChannel('x');
                c.createOffer().then((offer) => c.setLocalDescription(offer));
                return c;
            });
            for (const h of hosts) {
                const t = new WebTransport(`https://${h}:${udp}/`);
                t.ready.catch(() => 0); t.closed.catch(() => 0);
            }
            return true;""", ["127.0.0.1", to.getsockname()[0]], udp.getsockname()[1], tcp.getsockname()[1])
        end = time.monotonic() + 7
        while time.monotonic() < end:
            for s in select.select([udp, tcp], [], [], .5)[0]:
                came.append("UDP" if s is udp else "TCP")
                s.recv(2000) if s is udp else s.accept()[0].close()
    return sorted({*came})


def unproxied(tmp):
    """One that can't be kept to a proxy isn't lent with one."""
    config = tmp / "unproxied.toml"
    tables = {"unnamed": ("webdriver", {}, "missing"), "safari": ("webdriver", {"browserName": "safari"}, "'safari'"),
              "own": ("webdriver", {"browserName": "firefox", "proxy": {"proxyType": "direct"}}, "have proxy"),
              "args": ("webdriver", {"browserName": "chrome", "goog:chromeOptions": {"args": ["--no-proxy-server"]}}, "--no-proxy-server"),
              "pref": ("webdriver", {"browserName": "firefox", "moz:firefoxOptions": {"prefs": {"network.proxy.type": 0}}}, "network.proxy.type"),
              "attached": ("webdriver", {"browserName": "chrome", "goog:chromeOptions": {"debuggerAddress": "localhost:1"}}, "debuggerAddress"),
              "bare": ("webdriver", {"browserName": "chrome", "goog:chromeOptions": {"args": ["no-proxy-server"]}}, "no-proxy-server"),
              "bypass": ("webdriver", {"browserName": "chrome", "goog:chromeOptions": {"args": ["proxy-bypass-list=*"]}}, "proxy-bypass-list=*"),
              "extended": ("webdriver", {"browserName": "chrome", "goog:chromeOptions": {"extensions": ["AAAA"]}}, "extensions"),
              "unswitched": ("webdriver", {"browserName": "chrome", "goog:chromeOptions": {"excludeSwitches": ["proxy-server"]}}, "excludeSwitches"),
              "nested": ("webdriver", {"browserName": "chrome", "goog:chromeOptions": {"prefs": {"webrtc": {"ip_handling_policy": "default"}}}}, "webrtc"),
              "profile": ("webdriver", {"browserName": "firefox", "moz:firefoxOptions": {"profile": "AAAA"}}, "profile"),
              "profiled": ("webdriver", {"browserName": "firefox", "moz:firefoxOptions": {"args": ["-profile", "/x"]}}, "-profile"),
              "plain": ("webdriver", {"browserName": "chrome", "acceptInsecureCerts": True, "goog:chromeOptions": {"binary": "/x", "args": ["--headless=new", "window-size=800,600"], "prefs": {"intl.accept_languages": "fr"}}}, None),
              "silent": ("command", None, '"proxy": 4003'), "heeds": ("command", 4003, None)}
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Ready, bind_and_activate=False) as driver:
        driver.socket.close()
        driver.socket = targets.unasked()
        threading.Thread(target=driver.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{driver.socket.getsockname()[1]}"

        def table(name, kind, more):
            if kind == "webdriver":
                return f'[{name}]\nkind = "webdriver"\nurl = "{url}"\ncapabilities = {in_toml(more)}\n'
            said = {"webdriver": url, "capabilities": {"browserName": "firefox"}} | ({"proxy": more} if more else {})
            run = ["sh", "-c", f"echo '{json.dumps(said)}'; exec sleep 60"]
            return f'[{name}]\nkind = "command"\nrun = {json.dumps(run)}\n'
        config.write_text("".join(table(name, kind, more) for name, (kind, more, _) in tables.items()))
        for name, (_, _, want) in tables.items():
            for proxy in (4003, None):
                code, out, err = target("up", name, "--config", config, *(["--proxy", proxy] if proxy else []), "--for", "60s")
                ok = code == 0 if not (proxy and want) else code != 0 and want in err
                ok = ok and ("WebRTC" in err) == (name == "heeds" and proxy is not None)
                check(ok, f"{name}, {'with' if proxy else 'without'} a proxy: {code} {err.strip()[:200]}")
                target("down", "--all")
        driver.shutdown()


class Ready(Page):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"value": {"ready": true}}')


def listed(tmp):
    config = tmp / "listed.toml"
    config.write_text('[here]\nkind = "browser"\ndriver = "/none"\n[there]\nkind = "webdriver"\nurl = "http://127.0.0.1:9"\n[odd]\nkind = "x"\n')
    got = {t["name"]: t for t in json.loads(target("list", "--json", "--config", config)[1])}
    check([(got[n]["kind"], got[n]["sealed"], bool(got[n]["why_not"])) for n in ("here", "there", "odd")]
          == [("browser", True, True), ("webdriver", False, True), ("x", False, True)] and "/none" in got["here"]["why_not"], f"a list for programs {got}")
    check(shotbox.on_the_internet("8.8.8.8") and not shotbox.on_the_internet("127.0.0.1") and issubclass(shotbox.Refused, Exception), "what a script may ask for is there")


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
        check(browser.found()[0] == {} and "no Chrome" in browser.chrome_lacks(), "no browser here")
        program(path / "google-chrome", "echo Google Chrome 159.0.1.2 built")
        why = browser.chrome_lacks()
        check(all(w in why for w in ("no chromedriver", "159.0.1.2", "https://")), f"its driver is missing: {why}")
        program(path / "chromedriver", "echo 'ChromeDriver 158.0.9.9 (x)'")
        why = browser.chrome_lacks()
        check(all(w in why for w in ("158.0.9.9", "159.0.1.2")), f"it's another version's: {why}")
        program(path / "chromedriver", "echo 'ChromeDriver 159.0.9.9 (x)'")
        program(path / "firefox", "echo Mozilla Firefox 162.0")
        program(path / "geckodriver", f"echo asked >> '{tmp}/asked'; echo 'geckodriver 0.29.0 (x)'")
        check([*browser.found()[0]] == ["chrome"] and "0.29.0, too old" in browser.firefox_lacks(), "one is there, and the other's driver is too old")
        (tmp / "asked").unlink()
    with mock.patch.dict(os.environ, {"PATH": f"{path}:{os.environ['PATH']}"}):
        code, out, err = target("found")
        check(code == 0 and out == f'[chrome]\nkind = "browser"\ndriver = "{path}/chromedriver"\n\n' and "no firefox" in err, f"found prints a config {out} {err}")
        check((tmp / "asked").read_text() == "asked\n", "and asks each program once")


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
    listed(tmp)
    unproxied(tmp)
    if why := browser.Local({"driver": "true"}).lacks():
        print(f"skip  a browser's leases: {why}")
        return
    unstarted(tmp)
    here, lacks = browser.found()
    for name, conf in here.items():
        reaches(tmp, name, conf["driver"])
        from_outside(tmp, name, here)
        asked_for_both(tmp, name, conf)
        shut_twice(tmp, name)
        by_proxy(tmp, name, conf)
        sealed_by_proxy(tmp, name)
        two_at_once(tmp, name)
    for name, why in lacks.items():
        print(f"skip  {name}: {why}")
    for name in [*here][:1]:
        ended_by_another(tmp, name)
        signals_kept(tmp, name)


if __name__ == "__main__":
    if subprocess.run(["systemctl", "--user", "show-environment"], capture_output=True).returncode or sys.version_info < (3, 11):
        print("skip  a browser's leases: no systemd of the user's, or Python before 3.11")
        sys.exit(0)
    with tempfile.TemporaryDirectory() as d:
        main(Path(d))
    sys.exit(bool(fails))
