"""A target that a program of the user's own starts: the `command` kind."""

import json
import os
import secrets
import shutil
import subprocess
import sys
import threading

from . import leftover
from .session import SessionError
from .targets import UNSUPPORTED, Unable, end_group, finish
from .webdriver import exposed

START_S, ACT_S = 600, 120


class Command:
    def __init__(self, conf):
        self.run, self.does = conf["run"], conf.get("act", [])
        self.actions = tuple(conf.get("actions", ()))
        self.memory_gb = conf.get("memory_gb", 0)
        self.start_s, self.act_s = conf.get("start_s", START_S), conf.get("act_s", ACT_S)
        self.how = {"cwd": conf.get("folder"), "env": {**os.environ, **conf.get("env", {})}}

    def lacks(self):
        if self.how["cwd"] and not os.path.isdir(self.how["cwd"]):
            return f"there's no {self.how['cwd']}"
        # As it's found once it's run: from its folder, on its own PATH.
        folder = self.how["cwd"] or ""
        program = os.path.join(folder, self.run[0]) if "/" in self.run[0] else self.run[0]
        if not shutil.which(program, path=os.pathsep.join(os.path.join(folder, p) for p in os.get_exec_path(self.how["env"]))):
            return f"there's no {self.run[0]}"

    def start(self, lease):
        ports = " ".join(map(str, lease.asked["ports"]))
        self.how["env"]["SHOTBOX_PORTS"] = ports
        if lease.asked["proxy"]:
            self.how["env"]["SHOTBOX_PROXY"] = str(lease.asked["proxy"])
        proc = subprocess.Popen(self.run, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, text=True, errors="replace", **self.how)
        said = []
        reader = threading.Thread(target=lambda: said.append(proc.stdout.readline()), daemon=True)
        reader.start()
        reader.join(self.start_s)
        if not said:    # the lease's end is the program's too
            raise SessionError(f"{self.run[0]} said nothing in {self.start_s} s")
        line = said[0]
        try:
            info = json.loads(line)
            if not isinstance(info["webdriver"], str) or not isinstance(info["capabilities"], dict):
                raise ValueError
        except (ValueError, KeyError, TypeError):
            raise SessionError(f"{self.run[0]} said {line.strip()[:200]!r}, not how to drive it") from None
        if why := exposed(info["webdriver"], info["capabilities"]):
            raise SessionError(why)
        if (port := lease.asked["proxy"]) and info.get("proxy") != port:
            raise SessionError(f'{self.run[0]} didn\'t say that its browser goes by the proxy: with SHOTBOX_PROXY set, what it says needs "proxy": {port}')
        # What else it says goes to the log: unread, it would stop the program.
        threading.Thread(target=shutil.copyfileobj, args=(proc.stdout, sys.stdout), daemon=True).start()
        return info

    def act(self, lease, info, action, args):
        # By this, what has left the action's process group is found too.
        word = self.how["env"]["SHOTBOX_ACTION"] = secrets.token_hex(16)
        try:
            code, out, err, group = finish([*self.does, action, *args], self.act_s, **self.how)
        except subprocess.TimeoutExpired:
            raise SessionError(f"{action}: no end to it in {self.act_s} s") from None
        except OSError as e:
            raise SessionError(f"{action}: {self.does[:1]}: {e.strerror}") from None
        finally:
            leftover.end(word.encode(), 0)
        end_group(group)
        if code:
            why = f"{action}: {(err or out or f'exit {code}').splitlines()[-1]}"
            raise Unable(why) if code == UNSUPPORTED else SessionError(why)
        return out
