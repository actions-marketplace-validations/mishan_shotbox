"""A browser of this machine as a target of `shotbox target`: started by its
driver, in a sealed session whose network has only the ports it was lent."""

import os
import re
import shutil
import socket
import subprocess
from pathlib import Path

from .android import until
from .session import NEEDS, Session, SessionError
from .targets import no_nft, unasked
from .webdriver import Refused, Silent, ask, proxied

# What each driver is told, by its name, and asked for unless the config says else.
DRIVERS = {
    "chromedriver": (["--port={port}"], {"browserName": "chrome", "goog:loggingPrefs": {"browser": "ALL"}}),
    "geckodriver": (["--port={port}", "--websocket-port={socket}"], {"browserName": "firefox", "webSocketUrl": True}),
}
CHROMES = "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"
CHROMEDRIVERS = "https://googlechromelabs.github.io/chrome-for-testing/"
GECKO = 0, 30    # the first geckodriver that can be told its browser's port
GECKODRIVERS = "https://github.com/mozilla/geckodriver/releases"


def version(program):
    try:
        said = subprocess.run([program, "--version"], capture_output=True, text=True, timeout=20).stdout
    except (OSError, subprocess.TimeoutExpired):
        return None
    return m[0] if (m := re.search(r"\d+(\.\d+)+", said)) else None


def chrome_lacks():
    """Why there's no Chrome or Chromium here to drive, or None."""
    chrome, driver = next(filter(None, map(shutil.which, CHROMES)), None), shutil.which("chromedriver")
    if not chrome:
        return "there's no Chrome or Chromium"
    has = version(chrome)
    if not driver:
        return f"there's no chromedriver on PATH: get the one for {has or 'your Chrome'} at {CHROMEDRIVERS}"
    drives = version(driver)
    if has and drives and has.split(".")[0] != drives.split(".")[0]:
        return f"{driver} is for {drives}, and {chrome} is {has}: get its own at {CHROMEDRIVERS}"


def firefox_lacks():
    if not shutil.which("firefox"):
        return "there's no Firefox"
    if not shutil.which("geckodriver"):
        return f"there's no geckodriver on PATH: get it at {GECKODRIVERS}"
    has = version(shutil.which("geckodriver"))
    if has and tuple(map(int, has.split(".")[:2])) < GECKO:
        return f"{shutil.which('geckodriver')} is {has}, too old: get a later one at {GECKODRIVERS}"


HERE = {"chrome": ("chromedriver", chrome_lacks), "firefox": ("geckodriver", firefox_lacks)}


def found():
    """The browsers here that can be driven, by name, as targets' configs; and why the rest can't."""
    lacks = {name: why for name, (_, look) in HERE.items() if (why := look())}
    return {name: {"kind": "browser", "driver": shutil.which(driver)}
            for name, (driver, _) in HERE.items() if name not in lacks}, lacks


class Ended(Exception):
    pass


class Local:
    actions, sealed = (), True

    def __init__(self, conf):
        self.driver = conf["driver"]
        args, asked = DRIVERS.get(Path(self.driver).name, DRIVERS["chromedriver"])
        self.args = conf.get("args", args)
        self.capabilities = conf.get("capabilities", {})
        if "browserName" not in self.capabilities:
            self.capabilities = asked | self.capabilities
        self.window, self.memory_gb = conf.get("window", [1280, 800]), conf.get("memory_gb", 1)
        self.session = None

    def lacks(self):
        if not shutil.which(self.driver):
            return f"there's no {self.driver}"
        return next(filter(None, (NEEDS[n]() for n in ("sessions", "X11", "--net", "--net on X11"))), None) or no_nft()

    def start(self, lease):
        ports = lease.asked["ports"]
        if lease.asked["internet"]:
            raise SessionError("a browser of this kind has no network but the ports it's lent")
        self.session = Session(tuple(self.window), audio=not NEEDS["--audio"](), net="loopback").__enter__()
        lease.net = self.session._net_pid
        for port in ports:
            lease.forward(port, port)
        # Drivers and browsers look at the port they're asked by, and name their
        # own, so each is the same in there as out here.
        listeners = unasked(), socket.create_server(("127.0.0.1", 0))
        port, told = (s.getsockname()[1] for s in listeners)
        driver = self.session.spawn([self.driver, *(a.format(port=port, socket=told) for a in self.args)])
        # A page could else have the driver start any program, with all our files.
        lease.guard(lease.net, port, told)
        for listener, at in zip(listeners, (port, told)):
            lease.hand(listener, at, lease.net, os.getuid())
        url = f"http://127.0.0.1:{port}"

        def ready():
            if driver.poll() is not None:
                raise Ended(f"{self.driver} ended, status {driver.returncode}")
            try:
                return ask(url + "/status", timeout=5)["ready"]
            except (Refused, Silent) as e:
                raise SessionError(str(e)) from None
        try:
            until(ready, Path(self.driver).name, 30)
        except Ended as e:
            raise SessionError(str(e)) from None
        return {"webdriver": url, "capabilities": proxied(self.capabilities, lease.asked["proxy"], True), "window": self.window}

    def stop(self):
        if self.session:
            self.session.__exit__(None, None, None)
