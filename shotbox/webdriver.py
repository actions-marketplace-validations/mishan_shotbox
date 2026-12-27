"""A browser driven over WebDriver: the `webdriver` kind of target, one that's
already running somewhere, and the little of the protocol `walk` needs."""

import base64
import contextlib
import http.client
import json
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


@understood()
def ask(url, method="GET", body=None, timeout=None):
    request = urllib.request.Request(url, method=method, headers={"Content-Type": "application/json"},
                                     data=None if body is None else json.dumps(body).encode())
    # A proxy of the environment's would be told all that's typed.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        try:
            with opener.open(request, timeout=timeout or ANSWER) as r:
                return json.load(r)["value"]
        except urllib.error.HTTPError as e:
            with e:
                value = json.load(e)["value"]
            raise Refused(str(value["error"]), str(value.get("message") or "")) from None
    except TimeoutError:
        raise Silent(f"the browser stopped answering: nothing in {timeout or ANSWER} s") from None
    except (OSError, http.client.HTTPException) as e:
        raise Silent(f"the browser can't be reached: {getattr(e, 'reason', e)}") from None


class Running:
    actions = ()
    memory_gb = 0

    def __init__(self, conf):
        self.url, self.capabilities = conf["url"].rstrip("/"), conf.get("capabilities", {})

    def lacks(self):
        try:
            status = ask(self.url + "/status", timeout=5)
        except (Refused, Silent) as e:
            return str(e)
        if isinstance(status, dict) and status.get("ready") is False:
            return f"its driver isn't ready: {status.get('message')}"

    def start(self, lease):
        if lease.asked["ports"] and urlsplit(self.url).hostname not in LOOPBACK:
            raise SessionError("it's another machine, where localhost isn't this one")
        return {"webdriver": self.url, "capabilities": self.capabilities}


class Browser:
    def __init__(self, url, capabilities):
        got = ask(url + "/session", "POST", {"capabilities": {"alwaysMatch": capabilities}}, START)
        with understood():
            self.url, caps = f"{url}/session/{got['sessionId']}", got["capabilities"]
            self.name = " ".join(str(caps[k]) for k in ("browserName", "browserVersion", "platformName")
                                 if caps.get(k))
            self.taps = 0
            self.is_chrome = "goog:chromeOptions" in caps

    def post(self, path, timeout=None, **body):
        return ask(f"{self.url}/{path}", "POST", body, timeout)

    def go(self, url, seconds):
        self.post("timeouts", pageLoad=seconds * 1000, script=ANSWER * 1000)
        self.post("url", ANSWER + seconds, url=url)

    def run(self, script, *args):
        return self.post("execute/sync", script=script, args=args)

    def css(self, selector):
        with understood():
            return [e[ELEMENT] for e in self.post("elements", using="css selector", value=selector)]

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

    def late(self):
        """How many presses met a busy page since this was last asked."""
        with understood():
            return sum(LATE in e["message"] for e in self.post("se/log", type="browser"))

    def type(self, element, text):
        self.post(f"element/{element}/value", text=text)

    def press(self, key):
        self.post("actions", actions=[{"type": "key", "id": "keys", "actions": [
            {"type": "keyDown", "value": key}, {"type": "keyUp", "value": key}]}])

    def is_password(self, element):
        return ask(f"{self.url}/element/{element}/property/type") == "password"

    def title(self):
        return ask(self.url + "/title")

    def picture(self):
        with understood():
            return base64.b64decode(ask(self.url + "/screenshot"), validate=True)

    def quit(self):
        ask(self.url, "DELETE")
