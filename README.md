# shotbox

<!-- mcp-name: io.github.mishan/shotbox -->

[![PyPI](https://img.shields.io/pypi/v/shotbox)](https://pypi.org/project/shotbox/)
[![npm](https://img.shields.io/npm/v/shotbox)](https://www.npmjs.com/package/shotbox)
[![CI](https://github.com/mishan/shotbox/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/mishan/shotbox/actions/workflows/ci.yml)
[![Glama](https://glama.ai/mcp/servers/mishan/shotbox/badges/score.svg)](https://glama.ai/mcp/servers/mishan/shotbox)

<img align="right" width="112" alt="" src="https://raw.githubusercontent.com/mishan/shotbox/main/docs/logo.png">

Eyes, ears and hands on a real program or web page, for an AI agent, a
script or CI.

- **Programs with a window.** shotbox runs one in a sealed session of its own,
  X11 or Wayland, and lets whatever drives it look, listen and act: read the
  accessible tree, take pictures, record sound, click by a button's name, type,
  work a gamepad, and wait until it's actually ready. Then it measures: names
  and contrast, the Tab order, changed pixels, flicker, latency, dropouts.
- **Web pages.** With Playwright, it finds what's cut off, covered, too small
  or too faint at every width and theme, what a tap really does, and what a
  change did to every screen. It takes the same steps in many browsers, a
  clean Android phone's among them, and says on the next version whether what
  testing found is fixed.

Nothing in a session reaches your desktop or speakers by accident, and with
`--net loopback`, not your network either.

![shotbox finding an unnamed button and faint text and hearing what Orca says of them, comparing pictures, hearing a dropout, catching flicker, driving a game with a gamepad and finding a brittle, blind test](https://raw.githubusercontent.com/mishan/shotbox/main/docs/demo.gif)

Made with shotbox: each scene is a [`play` script](https://github.com/mishan/shotbox/tree/main/demo) in a sealed
session, recorded by `shotbox record`. [With sound](https://github.com/mishan/shotbox/blob/main/docs/demo.mp4).

Worked examples: [recipes](https://github.com/mishan/shotbox/blob/main/docs/recipes.md). Other tools that drive a GUI:
[how it compares](https://github.com/mishan/shotbox/blob/main/docs/comparison.md).

## Install

On Debian, with what every command and option can use:

```
sudo apt install xvfb xauth dbus-daemon imagemagick x11-utils python3-gi gir1.2-vte-2.91 \
  at-spi2-core gir1.2-atspi-2.0 python3-gi-cairo gir1.2-pango-1.0 libglib2.0-bin pipewire \
  wireplumber ffmpeg bubblewrap libfaketime
pipx install --system-site-packages shotbox
```

`--system-site-packages` lets it see the system's PyGObject, which
`shotbox term` and `--a11y` use; `pip install shotbox` works too. Or run
it from a checkout: `ln -s "$PWD/bin/shotbox" ~/.local/bin/shotbox`.

`shotbox doctor` says what's here and what's missing, a line each, and
how to get it. What each command and option needs:
[Needs](https://github.com/mishan/shotbox/blob/main/docs/commands.md#needs).

No Python packages: it's the standard library and those tools. Wayland
sessions need more; see [Wayland](https://github.com/mishan/shotbox#wayland).

For web pages, the Node package:

```
npm install --save-dev shotbox playwright axe-core
npx playwright install chromium
```

axe-core is for `layout` and `sweep` to measure text's contrast; without it
they do the rest.

In a GitHub Actions job on Ubuntu, the Action installs it and what it
runs, as of the release (or branch) it's used at, with what each
feature needs asked for by name (all off unless set), and lets
bubblewrap make its sandbox, which Ubuntu's AppArmor holds back:

```yaml
- uses: mishan/shotbox@v0.13.0
  with:
    a11y: true        # --a11y and `shotbox a11y`
    speak: true       # `shotbox a11y speak`: Orca, and what a11y installs
    term: true        # `shotbox term`
    # wayland, audio, record, gamepads and clock too
- run: shotbox shoot app.png --window 'My App' -- ./my-app
```

## A quick tour

```
shotbox shoot app.png --window 'My App' -- ./my-app          # a picture, once it's up
shotbox shoot app.png --twice --window 'My App' -- ./my-app  # the same every time?
shotbox check --window 'My App' -- ./my-app                  # names, contrast, Tab order
shotbox compare ref.png app.png --diff diff.png              # what changed, and where
shotbox run -- ./take-pictures.sh       # a script that waits, clicks and captures inside
shotbox exec --audio -- npx playwright test        # sealed, with no display
shotbox start --name ed --a11y          # a session to come back to
shotbox spawn --session ed -- gnome-text-editor
shotbox --session ed a11y click Open
shotbox --session ed capture open.png
shotbox stop ed
```

## Web pages

In a script or a test with Playwright:

```js
import { sweep } from 'shotbox';

const { faults, text } = await sweep(context, [
    { name: 'home', url: '/' },
    { name: 'sign-in', url: '/login' },
], { widths: [390, 1280], themes: ['light', 'dark'] });
console.log(text);
process.exitCode = faults.length ? 1 : 0;
```

- [`layout`](https://github.com/mishan/shotbox/blob/main/docs/node.md#layout) and [`sweep`](https://github.com/mishan/shotbox/blob/main/docs/node.md#sweep): what's cut
  off, covered, overlapping, too small or too faint, on one page as it stands,
  or on all of them at each width, theme and text size
- [`spots`](https://github.com/mishan/shotbox/blob/main/docs/node.md#spots): what looks pressable but does nothing
- [`taps`](https://github.com/mishan/shotbox/blob/main/docs/node.md#taps): what became of each tap: answered, late, covered,
  ignored
- [`shoot` and `beforeAfter`](https://github.com/mishan/shotbox/blob/main/docs/node.md#before-and-after): one page of what a
  change did to every screen
- [`flows`](https://github.com/mishan/shotbox/blob/main/docs/node.md#flows), or `shotbox-flows` from the command line: a flow diagram of a
  feature, from its screens' pictures and a file of the ways between them, with
  a canvas to pan and zoom, and a check for screens that nothing leads to

From the command line, [`walk`](https://github.com/mishan/shotbox/blob/main/docs/walk.md) takes the same steps in each
[target](https://github.com/mishan/shotbox/blob/main/docs/targets.md)'s browser: a clean Android phone in the emulator, a real
one plugged in by USB, or a sealed browser on this machine. It makes one page of
what works and what's broken. [`findings`](https://github.com/mishan/shotbox/blob/main/docs/findings.md) makes one of what
testing found, and [`replay`](https://github.com/mishan/shotbox/blob/main/docs/replay.md) says on a new version whether each
finding is fixed.

## For agents

```
claude mcp add shotbox -- shotbox mcp --allow ~/src/app/shotbox-programs
```

`shotbox mcp --allow PROGRAMS` gives an agent sealed sessions over the Model
Context Protocol (stdio). It can start only the programs listed in PROGRAMS
(`NAME = COMMAND` a line). It reads the accessible tree, takes
screenshots, clicks by name, types, works a gamepad, waits, checks
accessibility, and records and hears sound. That's enough to check its own
change in a GUI, test a game by playing it, or reproduce a bug report in a
session that's the same each time. Its sessions stop when the server does. The
tools, and how it's built: [docs/mcp.md](https://github.com/mishan/shotbox/blob/main/docs/mcp.md).

An agent that runs a program from its shell runs it on your desktop: a window
opens on your screen, a sound plays through your speakers. To keep it in a
session, put this in the project's `CLAUDE.md` or `AGENTS.md`, or your own:

```markdown
## Graphical programs, browsers and sound

Never run a graphical program, a browser (headless too) or anything that
makes sound straight on this machine: it reaches my desktop and speakers.
Run it in a shotbox session:

- a picture: `shotbox shoot OUT.png --window RE -- COMMAND`
- a script or a test suite with windows: `shotbox run [--audio] -- COMMAND`
- with none, a headless browser say: `shotbox exec [--audio] -- COMMAND`;
  the shotbox package's `sealed()` seals a browser's environment, but
  not the speakers
- a session to come back to: `shotbox start --name NAME`, then
  `shotbox spawn --session NAME -- COMMAND`, and `shotbox stop NAME`

Not `xvfb-run`: it lets `WAYLAND_DISPLAY` and the session bus through. A
server started for a test listens on 127.0.0.1, not 0.0.0.0.
```

## Why

An agent checking its change, a screenshot for a README, and a test in CI
all want the same things, and every project was growing its own copy:

- **Sealed.** Nothing of yours leaks in by accident, and nothing the program
  does reaches your desktop or speakers.
- **Ready, not slept.** Waits are for things: a window mapped, a port open, a
  file written, text on a terminal's screen, or the picture holding still.
  No `sleep 6` and hope.
- **Deterministic.** The same picture every time: a software renderer, a set
  language and time zone, carets that don't blink, no timestamps in the PNGs.
  Not the same as on a desktop: [the differences](https://github.com/mishan/shotbox/blob/main/docs/desktop.md).
- **Cleaned up.** Every program runs in its own process group, and the group
  is killed on the way out, children and all.

## Commands

**A session, and programs in it**

| Command | What it does |
|---|---|
| [`shoot`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#shoot) | runs a program, waits, takes the picture; `--twice` proves it comes out the same |
| [`run`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#run-wait-capture-and-record) | runs a command in a sealed session and exits with its status |
| [`exec`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#exec) | the same, with no display: a headless browser, a test suite |
| [`start`, `spawn`, `stop`, `sessions`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#start-spawn-stop-and-sessions) | a session that lasts, the programs in it, stopping one, listing them |
| [`term`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#term) | a terminal to take pictures of |

**Look, listen and act**

| Command | What it does |
|---|---|
| [`wait`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#run-wait-capture-and-record) | waits for a window, a port, a file, stillness, a picture, a change, a log line |
| [`capture`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#run-wait-capture-and-record) | takes a picture, or a burst of them |
| [`record`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#run-wait-capture-and-record) | records a video, the sound, or both |
| [`key`, `type`, `click`, `move`, `scroll`, `drag`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#key-type-click-move-scroll-drag-park-and-focus) | presses keys, types, works the pointer; [held](https://github.com/mishan/shotbox/blob/main/docs/commands.md#holding-keys-and-buttons) too |
| [`park`, `focus`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#key-type-click-move-scroll-drag-park-and-focus) | moves the pointer out of the way; gives a window the keyboard |
| [`play`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#play) | plays a script of timed input, on one clock |
| [`pad`](https://github.com/mishan/shotbox/blob/main/docs/gamepads.md) | works a virtual gamepad |

**Check a program**

| Command | What it does |
|---|---|
| [`check`](https://github.com/mishan/shotbox/blob/main/docs/accessibility.md#everything-at-once) | says in one report what's wrong with a window's names, contrast and Tab order |
| [`a11y`, `wait announce`, `wait node`](https://github.com/mishan/shotbox/blob/main/docs/accessibility.md#commands) | the accessible tree: read, lint, Tab order, click by name, contrast, announcements, a node to show |
| [`compare`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#compare) | counts the pixels that differ, picture by picture or directory by directory |
| [`flicker`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#flicker) | finds a part of the screen that flickers or flashes |
| [`latency`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#latency) | how fast what's drawn follows the pointer |
| [`listen`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#listen) | a recording's level, clipping and dropouts |
| [`vision`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#vision) | a picture as colorblind eyes see it |

**Test a web page**

| Command | What it does |
|---|---|
| [`target`](https://github.com/mishan/shotbox/blob/main/docs/targets.md) | lends a test a clean Android phone, with its real Chrome, or a sealed browser of this machine, for WebDriver to drive |
| [`walk`](https://github.com/mishan/shotbox/blob/main/docs/walk.md) | takes the same steps in each target's browser, and makes one page of what works, what's broken and what wasn't tried |
| [`findings`](https://github.com/mishan/shotbox/blob/main/docs/findings.md) | checks that what testing found is written up completely, and makes one page of it |
| [`replay`](https://github.com/mishan/shotbox/blob/main/docs/replay.md) | takes each finding's steps again on a new version: fixed, still there, or couldn't tell, with a picture from before and now |
| [`mutate`](https://github.com/mishan/shotbox/blob/main/docs/mutate.md) | runs a browser test against small changes to its page: is it brittle, or blind? |

**Setting up**

| Command | What it does |
|---|---|
| [`mcp`](https://github.com/mishan/shotbox/blob/main/docs/mcp.md) | sessions for an agent, over MCP |
| [`doctor`](https://github.com/mishan/shotbox/blob/main/docs/commands.md#needs) | what's here of what each command needs |

The options sessions take, `--wayland`, `--a11y`, `--audio`,
`--gamepads`, `--net loopback`, `--identity`, `--clock`, `--dark` and
the rest: [Session options](https://github.com/mishan/shotbox/blob/main/docs/commands.md#session-options).

## What's sealed

A session keeps a program from reaching your desktop by accident, not one
that sets out to. Its environment, home, display, buses and sound server are
its own, and where bubblewrap can make a sandbox (it says when it can't),
nothing reaches the machine's sound devices or your desktop's sockets.

Not sealed: the files outside the scratch home, your X server, and other
processes; and your network, user and host name, and the real time, unless
`--net loopback`, `--identity` and `--clock` say so. All of it, and what each
option covers: [docs/sealed.md](https://github.com/mishan/shotbox/blob/main/docs/sealed.md).

## Accessibility

`--a11y` gives a session an accessibility (AT-SPI) bus of its own, so what a
screen reader would hear can be read and checked, in GTK, Qt, AccessKit's
toolkits, Chromium and Firefox. Your desktop's bus is never touched. What each
check can and can't tell: [docs/accessibility.md](https://github.com/mishan/shotbox/blob/main/docs/accessibility.md).

## Wayland

`--wayland` runs the program under a headless sway instead of on Xvfb, and
`--xwayland` adds an Xwayland for X clients: `sudo apt install sway grim
xwayland wf-recorder`. What differs from X11: [docs/wayland.md](https://github.com/mishan/shotbox/blob/main/docs/wayland.md).

## Docs

- **Using it:** [commands](https://github.com/mishan/shotbox/blob/main/docs/commands.md), [recipes](https://github.com/mishan/shotbox/blob/main/docs/recipes.md),
  [Python](https://github.com/mishan/shotbox/blob/main/docs/python.md), [Node](https://github.com/mishan/shotbox/blob/main/docs/node.md), [MCP](https://github.com/mishan/shotbox/blob/main/docs/mcp.md)
- **Programs:** [accessibility](https://github.com/mishan/shotbox/blob/main/docs/accessibility.md), [gamepads](https://github.com/mishan/shotbox/blob/main/docs/gamepads.md),
  [Wayland](https://github.com/mishan/shotbox/blob/main/docs/wayland.md), [what's sealed](https://github.com/mishan/shotbox/blob/main/docs/sealed.md),
  [differences from a desktop](https://github.com/mishan/shotbox/blob/main/docs/desktop.md)
- **Web pages:** [targets](https://github.com/mishan/shotbox/blob/main/docs/targets.md), [walks](https://github.com/mishan/shotbox/blob/main/docs/walk.md),
  [findings](https://github.com/mishan/shotbox/blob/main/docs/findings.md), [replay](https://github.com/mishan/shotbox/blob/main/docs/replay.md),
  [mutation testing](https://github.com/mishan/shotbox/blob/main/docs/mutate.md)
- **The project:** [how it compares](https://github.com/mishan/shotbox/blob/main/docs/comparison.md),
  [changelog](https://github.com/mishan/shotbox/blob/main/CHANGELOG.md),
  [contributing](https://github.com/mishan/shotbox/blob/main/CONTRIBUTING.md),
  [releasing](https://github.com/mishan/shotbox/blob/main/docs/releasing.md),
  [code of conduct](https://github.com/mishan/shotbox/blob/main/CODE_OF_CONDUCT.md),
  [security](https://github.com/mishan/shotbox/blob/main/SECURITY.md),
  [accessibility statement](https://github.com/mishan/shotbox/blob/main/ACCESSIBILITY.md)

## License

MIT. See [LICENSE](https://github.com/mishan/shotbox/blob/main/LICENSE).
