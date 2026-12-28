"""Ends what a walk or an action started. For a walk, however it came to its
end: a process beside it, whose stdin closes with the walk's own. What it ends
has a word that nothing else has, in its environment or, a browser that a driver
started, on its command line."""

import contextlib
import os
import secrets
import signal
import subprocess
import sys
import time

NAME = "SHOTBOX_WALK"
START_S = 5     # how long what was only just asked for may take to come up
END_S = 10


class Guard:
    def __init__(self):
        self.word = secrets.token_hex(16)
        self.beside = subprocess.Popen([sys.executable, __file__], stdin=subprocess.PIPE, start_new_session=True)
        self.beside.stdin.write(f"{self.word}\n".encode())
        self.beside.stdin.flush()
        # From here on, so that the guard isn't one of those it ends.
        os.environ[NAME] = self.word
        self.awaited = False    # whether a browser may still be to come

    def close(self):
        """End all of it, and say whether it's gone."""
        del os.environ[NAME]
        with contextlib.suppress(OSError):
            self.beside.communicate(b"" if self.awaited else b"up\n")
        # The guard may itself have been killed.
        return self.beside.wait() == 0 or end(self.word.encode(), START_S if self.awaited else 0)


def processes():
    """Each one's parent, and what it was started with."""
    found = {}
    for pid in filter(str.isdigit, os.listdir("/proc")):
        said = b""
        try:
            with open(f"/proc/{pid}/stat", "rb") as stat:
                state, parent = stat.read().rpartition(b")")[2].split()[:2]
            for what in "cmdline", "environ":   # the second may be kept from us
                with open(f"/proc/{pid}/{what}", "rb") as it:
                    said += it.read()
        except OSError:     # gone meanwhile
            if not said:
                continue
        if state != b"Z":
            found[int(pid)] = int(parent), said
    return found


def ours(word):
    """Those with the word, and all that they started."""
    every = processes()
    mine = {pid for pid, (_, said) in every.items() if word in said}
    while more := {pid for pid, (parent, _) in every.items() if parent in mine} - mine:
        mine |= more
    return mine - {os.getpid()}


def end(word, seconds):
    """Kill them until none is left, and none came for so long: whether that was so."""
    quiet = time.monotonic() + seconds
    last = quiet + END_S
    while (left := ours(word)) or time.monotonic() < quiet:
        held = {}
        for pid in left:
            with contextlib.suppress(OSError):
                held[pid] = os.pidfd_open(pid)
        # A number may have become another's before we held on to it.
        still = ours(word)
        for pid, handle in held.items():
            if pid in still:
                with contextlib.suppress(OSError):
                    signal.pidfd_send_signal(handle, signal.SIGKILL)
            os.close(handle)
        if time.monotonic() > last:
            return False
        time.sleep(0.05)
    return True


if __name__ == "__main__":
    for ignored in signal.SIGINT, signal.SIGTERM, signal.SIGHUP:
        signal.signal(ignored, signal.SIG_IGN)
    word, *said = sys.stdin.buffer.read().split(b"\n")
    sys.exit(bool(word) and not end(word, 0 if b"up" in said else START_S))
