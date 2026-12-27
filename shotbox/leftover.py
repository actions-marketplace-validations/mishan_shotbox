"""Ends a walk's browser, however the walk came to its end: a process beside
it, whose stdin closes with the walk's own. Each line of that is a word of the
browser's command line that no other has."""

import contextlib
import os
import signal
import sys
import time

START_S = 5     # how long a browser that was only asked for may take to come up
END_S = 10


def processes():
    """Each one's parent, and what it was started with."""
    found = {}
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as cmdline, open(f"/proc/{pid}/stat", "rb") as stat:
                state, parent = stat.read().rpartition(b")")[2].split()[:2]
                if state != b"Z":
                    found[int(pid)] = int(parent), cmdline.read()
        except OSError:     # gone meanwhile
            pass
    return found


def ours(words):
    """The browsers', and all that they started."""
    every = processes()
    mine = {pid for pid, (_, said) in every.items() if any(w in said for w in words)}
    while more := {pid for pid, (parent, _) in every.items() if parent in mine} - mine:
        mine |= more
    return mine - {os.getpid()}


def end(words, seconds):
    """Kill them until none is left, and none came for so long."""
    quiet = time.monotonic() + seconds
    last = quiet + END_S
    while (left := ours(words)) or time.monotonic() < quiet:
        held = {}
        for pid in left:
            with contextlib.suppress(OSError):
                held[pid] = os.pidfd_open(pid)
        # A number may have become another's before we held on to it.
        still = ours(words)
        for pid, handle in held.items():
            if pid in still:
                with contextlib.suppress(OSError):
                    signal.pidfd_send_signal(handle, signal.SIGKILL)
            os.close(handle)
        if time.monotonic() > last:
            return
        time.sleep(0.05)


if __name__ == "__main__":
    for ignored in signal.SIGINT, signal.SIGTERM, signal.SIGHUP:
        signal.signal(ignored, signal.SIG_IGN)
    said = sys.stdin.buffer.read().split(b"\n")
    end([w for w in said if w and w != b"up"], 0 if b"up" in said else START_S)
