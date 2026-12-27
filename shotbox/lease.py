"""A target's browser for a script to drive: `shotbox.lent`. docs/targets.md."""

import contextlib
import sys

from . import leftover, targets
from .session import SessionError
from .webdriver import Browser, Refused, Silent, around, merged


@contextlib.contextmanager
def lent(name, ports=(), *, config=None, proxy=None, capabilities=None, seconds=1800):
    """The browser of the target `name`, that reaches these ports of ours, for
    so long at most; asked for `capabilities` besides its config's. It, and
    all it started, ends with the block."""
    if proxy and (it := around(capabilities or {})):
        raise SessionError(f"these capabilities would keep {name} from the proxy: {it}")
    got = targets.take(name, "--for", f"{seconds}s", *targets.reach(ports, config, proxy))
    guard, left = None, []
    try:
        guard = leftover.Guard()
        browser = Browser(got["webdriver"], merged(got["capabilities"], capabilities or {}), got.get("window"), guard)
        try:
            yield browser
        finally:
            with contextlib.suppress(Refused, Silent):
                browser.quit()
    finally:
        if guard and not guard.close():
            left.append("what its browser started goes on")
        try:
            targets.main(["down", got["lease"]])
        except SessionError as e:
            left.append(str(e))
        if left:    # not raised, as it would hide what went wrong before
            sys.stderr.write(f"shotbox: {name} may have left something running: {'; '.join(left)}\n")
