"""A browser driven over WebDriver: the `webdriver` kind of target, one that's
already running somewhere, and the little of the protocol `walk` needs."""

import base64
import contextlib
import http.client
import json
import socket
import threading
import urllib.error
import urllib.request
from urllib.parse import urlsplit

from .session import SessionError

ELEMENT = "element-6066-11e4-a52e-4f735466cecf"
ANSWER = 30     # seconds a driver gets for what should take it none
START = 120     # and to start its browser
PRESS_MS = 60
LATE = "shotbox: a tap was handled late"
# On the window and first of all, so a press's every listener is late, and
# its events, already stamped, wait in the browser's own queue. A warning is
# kept by the driver when the tap leaves the page.
BUSY = f"""addEventListener('pointerdown', (e) => {{
    if (!e.isTrusted)
        return;
    const end = performance.now() + %d;
    while (performance.now() < end);
    console.warn('{LATE}');
}}, {{ capture: true }});"""
LOOPBACK = ("localhost", "127.0.0.1", "::1")
# Of the ports that no browser lets a page ask, by any means: those of
# https://fetch.spec.whatwg.org/#port-blocking that Chrome keeps to too.
UNASKED = 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080


class Refused(Exception):
    """The driver's own no, with the protocol's code for why."""

    def __init__(self, code, said):
        super().__init__(f"{code}: {said}" if said else code)
        self.code = code


class Silent(Exception):
    """Nothing, or nonsense, from the driver: no use asking it more."""


@contextlib.contextmanager
def understood():
    try:
        yield
    except (ValueError, KeyError, TypeError, AttributeError):
        raise Silent("what answered isn't a WebDriver") from None


def whole(value):
    """What JSON can hold and no file or terminal can, half a character, taken out."""
    if isinstance(value, dict):
        return {whole(k): whole(v) for k, v in value.items()}
    if isinstance(value, list):
        return [whole(v) for v in value]
    return value.encode("utf-16", "surrogatepass").decode("utf-16", "replace") if isinstance(value, str) else value


@understood()
def ask(url, method="GET", body=None, timeout=None):
    request = urllib.request.Request(url, method=method, headers={"Content-Type": "application/json"},
                                     data=None if body is None else json.dumps(body).encode())
    # A proxy of the environment's would be told all that's typed.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        try:
            with opener.open(request, timeout=timeout or ANSWER) as r:
                return whole(json.load(r)["value"])
        except urllib.error.HTTPError as e:
            with e:
                value = whole(json.load(e)["value"])
            raise Refused(str(value["error"]), str(value.get("message") or "")) from None
    except TimeoutError:
        raise Silent(f"the browser stopped answering: nothing in {timeout or ANSWER} s") from None
    except (OSError, http.client.HTTPException) as e:
        raise Silent(f"the browser can't be reached: {getattr(e, 'reason', e)}") from None


def is_here(host):
    """Whether a URL's host is this machine, by any name or address of its own."""
    host = (host or "").lower().rstrip(".")
    if host == "localhost" or host.endswith(".localhost"):
        return True
    with contextlib.suppress(OSError, UnicodeError):
        for family, kind, _, _, address in socket.getaddrinfo(host, 0, type=socket.SOCK_STREAM):
            with contextlib.suppress(OSError), socket.socket(family, kind) as s:
                s.bind(address)   # which only an address of ours lets us
                return True
    return False


def exposed(url, capabilities):
    """Why a web page could have this driver start programs, or None. Chrome's
    and Edge's do it for any page of localhost, so one that may be theirs has
    to be where no browser lets a page ask."""
    with understood():
        parts = urlsplit(url)
        port = parts.port
        name = str(capabilities.get("browserName") or "").lower()
        other = name and name not in ("chrome", "chromium", "microsoftedge", "msedge") and not any(k.startswith(("goog:", "ms:")) for k in capabilities)
    if other or port in UNASKED or not is_here(parts.hostname):
        return None
    return (f"a web page could have {'its' if name else 'a Chrome or Edge'} driver start programs: have it listen on one of the ports "
            f"{', '.join(map(str, UNASKED))}, which browsers don't let a page ask"
            + ("" if name else ", or name its browser in capabilities if it's another"))


class Running:
    actions = ()
    memory_gb = 0

    def __init__(self, conf):
        self.url, self.capabilities = conf["url"].rstrip("/"), conf.get("capabilities", {})
        self.window = conf.get("window")

    def lacks(self):
        try:
            if why := exposed(self.url, self.capabilities):
                return why
            status = ask(self.url + "/status", timeout=5)
        except (Refused, Silent) as e:
            return str(e)
        if isinstance(status, dict) and status.get("ready") is False:
            return f"its driver isn't ready: {status.get('message')}"

    def start(self, lease):
        if lease.asked["ports"] and urlsplit(self.url).hostname not in LOOPBACK:
            raise SessionError("it's another machine, where localhost isn't this one")
        return {"webdriver": self.url, "capabilities": proxied(self.capabilities, lease.asked["proxy"], False), "window": self.window}


CHROMES = {"chrome": "goog:chromeOptions", "chromium": "goog:chromeOptions", "microsoftedge": "ms:edgeOptions", "msedge": "ms:edgeOptions"}
FIREFOX = "moz:firefoxOptions"
# What leaves a browser with its proxy. All else is refused beside one: there
# are more ways around it than could be listed.
ASKED = {"browserName", "browserVersion", "platformName", "acceptInsecureCerts", "pageLoadStrategy", "timeouts", "unhandledPromptBehavior", "webSocketUrl",
         "goog:loggingPrefs", FIREFOX, *CHROMES.values()}
OPTIONS = {"args", "binary", "log", "mobileEmulation", "prefs"}
ARGS = {"headless", "window-size", "window-position", "start-maximized", "width", "height", "force-device-scale-factor", "hide-scrollbars", "lang", "user-agent", "mute-audio",
        "autoplay-policy", "use-fake-device-for-media-stream", "use-fake-ui-for-media-stream", "no-sandbox", "disable-gpu", "disable-dev-shm-usage"}
PREFS = ("intl.", "layout.css.", "general.useragent.", "ui.", "media.autoplay.")


def around(capabilities):
    """The first of these that isn't known to leave a browser with its proxy, or None."""
    options = [v for k, v in capabilities.items() if k.endswith("Options") and isinstance(v, dict)]
    return next((str(name) for name in [
        *(k for k in capabilities if k not in ASKED),
        *(k for o in options for k in o if k not in OPTIONS),
        *(a for o in options for a in o.get("args", []) if not str(a).isdecimal() and str(a).lstrip("-").split("=")[0] not in ARGS),
        *(p for o in options for p in o.get("prefs", {}) if not p.startswith(PREFS))]), None)


def proxied(capabilities, port, sealed):
    """The same, for a browser that goes by the proxy on our `port`, if there's
    one. One that isn't sealed is told to go to localhost by it too, and to
    send no UDP past it for WebRTC, which browsers do unless they're told."""
    if not port:
        return capabilities
    if it := around(capabilities):
        raise SessionError(f"it can't be given a proxy: its capabilities have {it}, which may go around one")
    at = f"127.0.0.1:{port}"
    asked = capabilities | {"proxy": {"proxyType": "manual", "httpProxy": at, "sslProxy": at}}
    if sealed:
        return asked
    name = str(capabilities.get("browserName") or "").lower()
    if name in CHROMES:
        return merged(asked, {CHROMES[name]: {"args": ["--proxy-bypass-list=<-loopback>"], "prefs": {"webrtc.ip_handling_policy": "disable_non_proxied_udp"}}})
    if name == "firefox":
        return merged(asked, {FIREFOX: {"prefs": {"network.proxy.allow_hijacking_localhost": True, "media.peerconnection.ice.proxy_only": True}}})
    raise SessionError("it can't be kept to a proxy: only Chrome, Edge and Firefox can, and its capabilities' browserName is "
                       + (repr(capabilities["browserName"]) if name else "missing"))


def merged(ours, more):
    """Both: a list goes on in the other's, and of two that can't both be, `more`'s is it."""
    if isinstance(ours, dict) and isinstance(more, dict):
        return ours | {k: merged(ours[k], v) if k in ours else v for k, v in more.items()}
    return [*ours, *more] if isinstance(ours, list) and isinstance(more, list) else more


def marked(capabilities, word):
    """The same, for a browser that has the word where another program on this machine can see it."""
    asked = json.loads(json.dumps(capabilities))
    for key, names in {"goog:chromeOptions": ("chrome",), "ms:edgeOptions": ("MicrosoftEdge", "msedge"), "moz:firefoxOptions": ("firefox",)}.items():
        if key not in asked and asked.get("browserName") not in names:
            continue
        options = asked.setdefault(key, {})
        if "androidPackage" in options or "debuggerAddress" in options:
            continue    # not on this machine, or not ours to end
        options["args"] = [*options.get("args", []), f"--shotbox-walk={word}"]
    return asked


class Browser:
    def __init__(self, url, capabilities, window, guard):
        # Ends the browser if we can't: a driver that's gone, or killed, leaves it running.
        self.guard = guard
        self.url, self.taps, self.log = None, 0, []
        # The console's errors since they were last asked for, and why any may be missing.
        self.heard, self.deaf = None, "it was never listened to"
        try:
            self.begin(url, marked(capabilities, guard.word), window)
        except BaseException:
            with contextlib.suppress(Refused, Silent):
                self.quit()
            raise

    def begin(self, url, capabilities, window):
        self.guard.awaited = True
        try:
            got = ask(url + "/session", "POST", {"capabilities": {"alwaysMatch": capabilities}}, START)
        except Refused:
            self.guard.awaited = False
            raise
        self.guard.awaited = False
        with understood():
            self.url, caps = f"{url}/session/{got['sessionId']}", got["capabilities"]
            self.name = " ".join(str(caps[k]) for k in ("browserName", "browserVersion", "platformName")
                                 if caps.get(k))
            self.socket = caps.get("webSocketUrl")
            self.is_chrome = "goog:chromeOptions" in caps
        if window:
            self.post("window/rect", x=0, y=0, width=window[0], height=window[1])

    def post(self, path, timeout=None, **body):
        return ask(f"{self.url}/{path}", "POST", body, timeout)

    def go(self, url, seconds):
        self.post("timeouts", pageLoad=seconds * 1000, script=ANSWER * 1000)
        self.post("url", ANSWER + seconds, url=url)

    def run(self, script, *args):
        got = self.post("execute/sync", script=script, args=args)
        if got is None:     # all of ours answer, but a page on its way out doesn't
            raise Refused("javascript error", "the page gave no answer")
        return got

    def click(self, element):
        self.post(f"element/{element}/click")

    def tap(self, element, again_ms=None):
        """By a finger, that comes down again so long after it's lifted."""
        def wait(ms):
            return {"type": "pause", "duration": ms}
        press = [{"type": "pointerDown", "button": 0}, wait(PRESS_MS), {"type": "pointerUp", "button": 0}]
        finger = [{"type": "pointerMove", "duration": 0, "x": 0, "y": 0, "origin": {ELEMENT: element}},
                  *press, *([wait(again_ms), *press] if again_ms else [])]
        # chromedriver holds the second press back until a busy page has
        # handled the first, unless another finger has something left to do.
        idle = [wait(0)] * (len(finger) + 2)
        self.post("actions", actions=[
            {"type": "pointer", "id": name, "parameters": {"pointerType": "touch"}, "actions": actions}
            for name, actions in (("finger", finger), ("idle", idle))])
        self.taps += 2 if again_ms else 1

    def slow(self, ms):
        """Keep each page to come busy for so long as each press on it begins."""
        if not self.is_chrome:
            raise SessionError(f"--slow needs Chrome, and this is {self.name}")
        self.post("goog/cdp/execute", cmd="Page.addScriptToEvaluateOnNewDocument",
                  params={"source": BUSY % ms, "worldName": "shotbox"})

    def drain(self):
        """What the driver kept of the console. It tells it once, so all that
        need any of it take it from `log`."""
        with understood():
            self.log += [(e["level"], e["message"]) for e in self.post("se/log", type="browser")]

    def late(self):
        """How many presses met a busy page since this was last asked."""
        self.drain()
        return len(self.take(True))

    def take(self, late):
        """The late presses, or all else, out of the log, which a thread may be adding to."""
        old = self.log[:]
        self.log[:len(old)] = [e for e in old if (LATE in e[1]) != late]
        return [e for e in old if (LATE in e[1]) == late]

    def type(self, element, text, secret=False):
        self.post(f"element/{element}/value", text=text)

    def press(self, key):
        self.post("actions", actions=[{"type": "key", "id": "keys", "actions": [
            {"type": "keyDown", "value": key}, {"type": "keyUp", "value": key}]}])

    def scroll(self, down):
        with understood():
            width, height = self.run("return [innerWidth, innerHeight]")
        self.post("actions", actions=[{"type": "wheel", "id": "wheel", "actions": [
            {"type": "scroll", "x": width // 2, "y": height // 2, "deltaX": 0, "deltaY": down, "duration": 300}]}])

    def listen(self):
        """Hear the console's errors from here on."""
        self.deaf = None
        if not isinstance(self.socket, str):
            try:
                self.drain()
            except (Refused, Silent) as e:  # one without it may answer in no way of WebDriver's
                self.deaf = f"this browser's driver doesn't tell them: {e}"
            self.log = []
            return
        try:
            from websockets.sync.client import connect
        except ImportError:
            self.deaf = "Python's websockets isn't here"
            return
        try:
            self.heard = connect(self.socket, open_timeout=ANSWER, proxy=None, max_size=None)
            self.heard.send(json.dumps({"id": 1, "method": "session.subscribe",
                                        "params": {"events": ["log.entryAdded"]}}))
            if json.loads(self.heard.recv(ANSWER)).get("type") != "success":
                self.deaf = "this browser refused to tell them"
                return
        except Exception as e:      # websockets has many of its own
            self.deaf = str(e) or type(e).__name__
            return

        def hear():
            why = "the browser stopped telling them"
            try:
                for message in self.heard:
                    entry = json.loads(message).get("params", {})
                    if entry.get("level") == "error":
                        self.log.append(("SEVERE", whole(str(entry.get("text")))))
            except Exception as e:
                why = f"{why}: {e or type(e).__name__}"
            self.deaf = why
        threading.Thread(target=hear, daemon=True).start()

    def errors(self):
        """The console's errors since this was last asked, and why there may be more."""
        deaf = self.deaf
        if not deaf and not self.heard:
            try:
                self.drain()
            except Refused as e:
                deaf = str(e)
        return [said for level, said in self.take(False) if level == "SEVERE"], deaf

    def value(self, element):
        return self.run("return arguments[0].value ?? arguments[0].textContent", {ELEMENT: element})

    def is_password(self, element):
        return ask(f"{self.url}/element/{element}/property/type") == "password"

    def title(self):
        return ask(self.url + "/title")

    def picture(self):
        with understood():
            return base64.b64decode(ask(self.url + "/screenshot"), validate=True)

    def quit(self):
        if self.heard:
            with contextlib.suppress(Exception):
                self.heard.close()
        if self.url:
            ask(self.url, "DELETE")
