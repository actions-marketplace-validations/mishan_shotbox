"""shotbox, from Python: `Session` starts a sealed session, `here()` is the
display of the `shotbox run` a script is inside, and both are a `Screen`, to
wait on, drive and take pictures of. See shotbox/screen.py."""

__version__ = "0.13.0"

import importlib  # noqa: E402

from .mutation import MutationReport, mutate  # noqa: E402
from .screen import Screen, SessionError, Unchanged, here  # noqa: E402
from .session import Session  # noqa: E402

__all__ = ["MutationReport", "Refused", "Screen", "Session", "SessionError", "Silent", "Unchanged",
           "here", "lent", "mutate", "on_the_internet", "__version__"]

# Not imported before they're asked for, as shotbox.targets runs as a program of its own too.
LATER = {"Refused": "webdriver", "Silent": "webdriver", "lent": "lease", "on_the_internet": "targets"}


def __getattr__(name):
    if name in LATER:
        return getattr(importlib.import_module(f"{__name__}.{LATER[name]}"), name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
