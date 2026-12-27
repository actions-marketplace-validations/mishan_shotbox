"""Pressing keys and moving the pointer on the session's display.

A few X11 requests spoken over the display's socket, and the XTEST
extension's FakeInput, which every X server shotbox runs (Xvfb) has. No
Python X binding and no xdotool: the standard library and `xauth`.
"""

import os
import re
import socket
import struct
import subprocess
import time

# Keysyms for the names a chord can use. Printable ASCII is its own keysym.
KEYSYMS = {
    "Return": 0xFF0D, "Enter": 0xFF0D, "Escape": 0xFF1B, "Esc": 0xFF1B,
    "Tab": 0xFF09, "BackSpace": 0xFF08, "Delete": 0xFFFF, "Insert": 0xFF63,
    "Home": 0xFF50, "End": 0xFF57, "Page_Up": 0xFF55, "Page_Down": 0xFF56,
    "Left": 0xFF51, "Up": 0xFF52, "Right": 0xFF53, "Down": 0xFF54,
    "Menu": 0xFF67, **{f"F{n}": 0xFFBE + n - 1 for n in range(1, 13)},
    # X11's names for printable ASCII's symbols, which need no quoting in a
    # shell: each run of names starts at the code its first one has.
    **{name: start + i for start, names in (
        (0x20, "space exclam quotedbl numbersign dollar percent ampersand apostrophe "
               "parenleft parenright asterisk plus comma minus period slash"),
        (0x3A, "colon semicolon less equal greater question at"),
        (0x5B, "bracketleft backslash bracketright asciicircum underscore grave"),
        (0x7B, "braceleft bar braceright asciitilde"))
       for i, name in enumerate(names.split())},
}
MODIFIERS = {
    "ctrl": 0xFFE3, "control": 0xFFE3, "shift": 0xFFE1,
    "alt": 0xFFE9, "super": 0xFFEB, "meta": 0xFFE7,
}
SHIFT = 0xFFE1
# A plain click is held this long, as a hand's is: a touch interface's
# press recognizer ignores one let go the moment it came.
CLICK = 0.05
# A key let go and at once pressed again is, to SDL on X11 (and Xwayland),
# the server's auto-repeat: it drops the release, and the press is a repeat.
# It goes by keycode, so `a` and `A` are the same key, and Shift is one too.
AGAIN = 0.02

KEY_PRESS, KEY_RELEASE, BUTTON_PRESS, BUTTON_RELEASE, MOTION = 2, 3, 4, 5, 6


class XError(RuntimeError):
    pass


class Closed(XError):
    """The connection's gone: the X server stopped, or closed it."""


def parse_chord(spec):
    """A chord's (keysym, modifier keysyms): `ctrl+comma`, `Return`,
    `alt+shift+Tab`. A lone `+` is the plus key, a lone modifier (`shift`)
    that key."""
    *mods, key = spec.split("+") if spec != "+" else ["+"]
    if not mods and key.lower() in MODIFIERS:
        return MODIFIERS[key.lower()], []
    for m in mods:
        if m.lower() not in MODIFIERS:
            raise XError(f"unknown modifier {m!r} in {spec!r}")
    sym = KEYSYMS.get(key, ord(key) if len(key) == 1 else None)
    if sym is None:
        raise XError(f"unknown key {key!r} in {spec!r}")
    return sym, [MODIFIERS[m.lower()] for m in mods]


def _pad(n):
    return (4 - n % 4) % 4


def _cookie(display, xauthority):
    out = subprocess.run(["xauth", "-f", xauthority, "list", display],
                         capture_output=True, text=True).stdout
    for line in out.splitlines():
        parts = line.split()
        if len(parts) == 3 and parts[1] == "MIT-MAGIC-COOKIE-1":
            return bytes.fromhex(parts[2])
    return b""


# Over a frame at 60 Hz: GTK 4 takes a frame's motion as one, and a drag and
# drop needs some to begin and some over where it's dropped.
DRAG_STEP = 0.03


def connect(n):
    """A socket to display :`n`: its file, or where that couldn't be made
    (WSL mounts the dir read-only), the abstract one X servers have too."""
    path = f"/tmp/.X11-unix/X{n}"
    for where in (path, "\0" + path):
        sock = socket.socket(socket.AF_UNIX)
        try:
            sock.connect(where)
            return sock
        except OSError as e:
            sock.close()
            why = e
    raise why


class Display:
    """A connection to the display in `env`: DISPLAY and XAUTHORITY."""

    def __init__(self, env=None):
        env = os.environ if env is None else env
        display = env.get("DISPLAY", "")
        m = re.fullmatch(r":(\d+)(\.\d+)?", display)
        if not m:
            raise XError(f"can't use DISPLAY={display!r}: only a local :N display")
        self.sock = connect(m.group(1))
        self.seq = 0
        cookie = _cookie(display, env.get("XAUTHORITY", ""))
        name = b"MIT-MAGIC-COOKIE-1" if cookie else b""
        setup = struct.pack("<BxHHHHxx", 0x6C, 11, 0, len(name), len(cookie))
        setup += name + b"\0" * _pad(len(name)) + cookie + b"\0" * _pad(len(cookie))
        self.sock.sendall(setup)
        head = self._read(8)
        more = self._read(struct.unpack_from("<H", head, 6)[0] * 4)
        if head[0] != 1:
            reason = more[: head[1]].decode(errors="replace")
            raise XError(f"the X server refused the connection: {reason}")
        vendor_len, = struct.unpack_from("<H", more, 16)
        screens, formats = more[20], more[21]
        self.lsb_first = more[22] == 0      # images' byte order
        self.min_keycode, self.max_keycode = more[26], more[27]
        at = 32 + vendor_len + _pad(vendor_len) + 8 * formats
        self.root, = struct.unpack_from("<I", more, at) if screens else (0,)
        # The root's size: after it, a colormap, two pixels and an event mask.
        self.width, self.height = struct.unpack_from("<HH", more, at + 20) if screens else (0, 0)
        self.xtest = self._extension(b"XTEST")
        self.xfixes = None
        self.keymap = self._keymap()
        self.released = {}      # keycode: when it was let go

    # --- the wire -------------------------------------------------------------

    def _read(self, n):
        buf, got = bytearray(n), 0
        view = memoryview(buf)
        while got < n:
            k = self.sock.recv_into(view[got:])
            if not k:
                raise Closed("the X server closed the connection")
            got += k
        return bytes(buf)

    def _request(self, data):
        self.sock.sendall(data)
        self.seq = (self.seq + 1) & 0xFFFF

    def _reply(self):
        """The reply to the last request, skipping events on the way."""
        while True:
            head = self._read(32)
            kind = head[0]
            if kind == 0:
                raise XError(f"X error {head[1]} (request {head[10]}.{struct.unpack_from('<H', head, 8)[0]})")
            if kind == 1:
                extra = struct.unpack_from("<I", head, 4)[0] * 4
                body = head + (self._read(extra) if extra else b"")
                if struct.unpack_from("<H", head, 2)[0] == self.seq:
                    return body
            # anything else is an event; nobody asked for it

    def pixels(self, drawable, x, y, width, height):
        """The pixels of a rectangle of `drawable` (a window's id, or the
        root's) as the wire has them, blue, green, red and an unused byte
        each, a row at a time from the top: or XError if some of it isn't
        on the screen, or it isn't 24-bit color four bytes a pixel, least
        significant first, as Xvfb's is."""
        self._request(struct.pack("<BBHIhhHHI", 73, 2, 5, drawable, x, y, width, height,
                                  0xFFFFFFFF))     # GetImage, as a ZPixmap
        reply = self._reply()
        data = memoryview(reply)[32:]
        if not self.lsb_first or reply[1] != 24 or len(data) != width * height * 4:
            raise XError(f"a {reply[1]}-bit picture, {len(data)} bytes for {width}x{height}")
        return data

    def image(self, drawable, x, y, width, height):
        """The pixels as `pixels` has them, as red, green, blue bytes."""
        data = bytearray(self.pixels(drawable, x, y, width, height))
        del data[3::4]      # each pixel's fourth byte, unused
        data[0::3], data[2::3] = data[2::3], data[0::3]    # blue, green, red on the wire
        return bytes(data)

    def cursor(self):
        """The pointer's picture, as XFixes has it: (x, y, x hotspot, y
        hotspot, width, height, pixels), the pixels four bytes each, blue,
        green, red and alpha, the colors already multiplied by alpha."""
        if self.xfixes is None:
            self.xfixes = self._extension(b"XFIXES")
            # Asked for before any other: the server answers as that version.
            self._request(struct.pack("<BBHII", self.xfixes, 0, 3, 4, 0))   # QueryVersion
            self._reply()
        self._request(struct.pack("<BBH", self.xfixes, 4, 1))      # GetCursorImage
        reply = self._reply()
        x, y, w, h, xhot, yhot = struct.unpack_from("<hhHHHH", reply, 8)
        return x, y, xhot, yhot, w, h, reply[32:32 + w * h * 4]

    def sync(self):
        """Wait until the server has handled everything sent so far."""
        self._request(struct.pack("<BxH", 43, 1))   # GetInputFocus
        self._reply()

    def _extension(self, name):
        req = struct.pack("<BxHHxx", 98, 2 + (len(name) + _pad(len(name))) // 4, len(name))
        self._request(req + name + b"\0" * _pad(len(name)))
        reply = self._reply()
        if not reply[8]:
            raise XError(f"the X server has no {name.decode()} extension")
        return reply[9]

    def _keymap(self):
        count = self.max_keycode - self.min_keycode + 1
        self._request(struct.pack("<BxHBBxx", 101, 2, self.min_keycode, count))
        reply = self._reply()
        per = reply[1]
        syms = struct.unpack_from(f"<{count * per}I", reply, 32)
        keymap = {}
        for i in range(count):
            for col in (0, 1):
                sym = syms[i * per + col] if col < per else 0
                if sym and sym not in keymap:
                    keymap[sym] = (self.min_keycode + i, col == 1)
        return keymap

    def _fake(self, kind, detail, x=0, y=0):
        if kind == KEY_PRESS:
            wait = self.released.get(detail, 0) + AGAIN - time.monotonic()
            if wait > 0:
                self.sync()
                time.sleep(wait)
        elif kind == KEY_RELEASE:
            self.released[detail] = time.monotonic()
        self._request(struct.pack("<BBHBBxxIIIIhhIHBB", self.xtest, 2, 9, kind, detail,
                                  0, self.root if kind == MOTION else 0, 0, 0,
                                  x, y, 0, 0, 0, 0))

    # --- what callers use -----------------------------------------------------

    def keycode(self, keysym):
        if keysym not in self.keymap:
            raise XError(f"no key for keysym 0x{keysym:x} in this keymap")
        return self.keymap[keysym]

    def _codes(self, keysym, modifiers):
        """The key's keycode, and the modifiers' to hold with it: Shift too
        if the key's symbol is on its shifted level."""
        code, shifted = self.keycode(keysym)
        held = [self.keycode(m)[0] for m in modifiers]
        if shifted and SHIFT not in modifiers:
            held.append(self.keycode(SHIFT)[0])
        return code, held

    def press(self, keysym, modifiers=(), keep=()):
        """Press and release one key, holding the modifier keysyms down, and
        leaving down the keys the chords in `keep`, held, hold."""
        self.down(keysym, modifiers, sync=False)
        self.up(keysym, modifiers, keep)

    def down(self, keysym, modifiers=(), sync=True):
        """Press a key, modifiers first, and leave them all down. The X
        server keeps them down after this connection closes, until `up`."""
        code, held = self._codes(keysym, modifiers)
        for c in held:
            self._fake(KEY_PRESS, c)
        self._fake(KEY_PRESS, code)
        if sync:
            self.sync()

    def up(self, keysym, modifiers=(), keep=()):
        """Let go of a key pressed with `down`, then its modifiers, but for
        the keys the chords in `keep` hold: the server counts no presses, so
        a key another held chord still needs has to stay down."""
        code, held = self._codes(keysym, modifiers)
        kept = set()
        for spec in keep:
            k, mods = self._codes(*parse_chord(spec))
            kept.update(mods, [k])
        for c in [code, *reversed(held)]:
            if c not in kept:
                self._fake(KEY_RELEASE, c)
        self.sync()

    def chord_keys(self, spec):
        """What a chord presses, however it's spelled: its key's keycode and
        its modifiers', Shift's for a shifted symbol too; an XError if this
        keymap can't press it."""
        code, held = self._codes(*parse_chord(spec))
        return code, frozenset(held)

    def chord(self, spec, state=None, keep=()):
        """Press and release a chord: `ctrl+comma`, `Return`, `alt+shift+Tab`;
        or with `state` "down" or "up", only press it or only let it go
        (leaving down what the chords in `keep` hold)."""
        sym, mods = parse_chord(spec)
        if state == "down":
            self.down(sym, mods)
        else:
            (self.up if state == "up" else self.press)(sym, mods, keep)

    def type(self, text, keep=()):
        """Type text, one key at a time. ASCII only: a character is typed by
        the key its symbol is on. What the chords in `keep` hold stays down."""
        for ch in text:
            sym = {"\n": 0xFF0D, "\r": 0xFF0D, "\t": 0xFF09}.get(ch, ord(ch))
            self.press(sym, keep=keep)

    def move(self, x, y):
        self._fake(MOTION, 0, x, y)
        self.sync()

    def click(self, x, y, button=1, count=1):
        self.move(x, y)
        for _ in range(count):
            self._fake(BUTTON_PRESS, button)
            self.sync()
            time.sleep(CLICK)
            self._fake(BUTTON_RELEASE, button)
        self.sync()

    def button(self, x, y, button=1, state="down"):
        """Move to x, y and press a button, leaving it down, or let it go."""
        self.move(x, y)
        self._fake(BUTTON_PRESS if state == "down" else BUTTON_RELEASE, button)
        self.sync()

    def scroll(self, x, y, dy, dx=0):
        """Move to x, y and turn the wheel dy clicks down (up if negative)
        and dx right (left): buttons 5 and 4, 7 and 6."""
        self.move(x, y)
        for n, back, on in ((dy, 4, 5), (dx, 6, 7)):
            for _ in range(abs(n)):
                self._fake(BUTTON_PRESS, on if n > 0 else back)
                self._fake(BUTTON_RELEASE, on if n > 0 else back)
        self.sync()

    def drag(self, x1, y1, x2, y2, button=1, steps=10):
        """Press at one point, move to another in steps, release there: a
        divider, a slider, a drag and drop. Each step has DRAG_STEP to
        itself. Interrupted, it lets go where it is."""
        x, y = x1, y1
        self.button(x, y, button, "down")
        try:
            for i in range(1, steps + 1):
                x, y = x1 + (x2 - x1) * i // steps, y1 + (y2 - y1) * i // steps
                self.move(x, y)
                time.sleep(DRAG_STEP)
        finally:
            self.button(x, y, button, "up")

    def focus(self, wid):
        """Raise window `wid` and give it the keyboard (until the pointer's
        root takes it back, should the window go)."""
        self._request(struct.pack("<BxHIHxxI", 12, 4, wid, 0x40, 0))   # ConfigureWindow: Above
        self._request(struct.pack("<BBHII", 42, 1, 3, wid, 0))         # SetInputFocus
        self.sync()

    def atom(self, name):
        name = name.encode()
        self._request(struct.pack("<BxHHxx", 16, 2 + (len(name) + _pad(len(name))) // 4,
                                  len(name)) + name + b"\0" * _pad(len(name)))
        return struct.unpack_from("<I", self._reply(), 8)[0]

    def own_settings(self, ints):
        """Be the display's XSETTINGS manager, with `ints` ({name: value}),
        while this connection lasts: what a desktop tells X toolkits, Qt 6
        among them. The root window holds them: readers look for them on
        whatever window owns the selection."""
        data = struct.pack("<BxxxII", 0, 0, len(ints)) + b"".join(
            struct.pack("<BxH", 0, len(n)) + n.encode() + b"\0" * _pad(len(n))
            + struct.pack("<Ii", 0, v) for n, v in ints.items())
        prop = self.atom("_XSETTINGS_SETTINGS")
        self._request(struct.pack("<BBHIIIBxxxI", 18, 0, 6 + len(data) // 4, self.root, prop,
                                  prop, 8, len(data)) + data)          # ChangeProperty
        self._request(struct.pack("<BxHIII", 22, 4, self.root,
                                  self.atom("_XSETTINGS_S0"), 0))     # SetSelectionOwner
        self.sync()

    def close(self):
        self.sock.close()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()
