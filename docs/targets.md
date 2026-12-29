# Targets

`shotbox target` lends a test a clean machine with a real browser on it.
That is an Android phone in the emulator, with its own Chrome, a real
[phone or tablet](#a-real-phone-or-tablet) that's plugged in, or a browser of
this machine in a sealed session.

```sh
shotbox target list                      # what's in the config, and whether it could start now
shotbox target found                     # the browsers here that can be driven, as tables for the config
shotbox target up phone --port 8000      # prints JSON once a press works
shotbox target act LEASE rotate landscape
shotbox target down LEASE                # or --all
```

`up` prints one JSON object: `lease`, `webdriver` (the URL), `capabilities`
to ask a session for, `ports`, and the `actions` it supports. Any WebDriver
client drives it. In the guest, `http://localhost:8000` is this machine's
port 8000, which browsers trust as they do https.

## The config

`~/.config/shotbox/targets.toml`, a table for each target:

```toml
[phone]
kind = "android"
sdk = "/opt/android-sdk"                    # with platform-tools, emulator and the image
image = "android-37.2/google_apis/x86_64"   # under the SDK's system-images
chromedriver = "/opt/chromedriver"          # of the image's Chrome's major version
memory_gb = 4      # refuse to start with less free (default 4)
ram_mb = 2048      # the phone's own (default 2048)
cores = 3
```

It needs Python 3.11, the user's systemd, bubblewrap, nftables and `/dev/kvm`. The
image has to be one whose Chrome lets itself be debugged, as `google_apis`
ones do. The wrong chromedriver fails `up`, which says which Chrome it met.

A browser of this machine, started by its driver in a sealed session:

```toml
[chrome]
kind = "browser"
driver = "/opt/chromedriver/chromedriver"   # of its Chrome's major version; or geckodriver, 0.30 or later
capabilities = {}                           # to ask for besides
window = [1280, 800]
```

It reaches the ports it was lent and nothing else, so `--internet` fails, and
its sound goes nowhere. Its pages can't reach its driver, which would start any
program for them, and nor can those of your other browsers. It needs what a session with `--net loopback` does, and
nftables. `shotbox doctor` says what's missing to drive Chrome and Firefox, and
where to get it.

A browser that's already running, on this machine or another, is a target too:

```toml
[desk]
kind = "webdriver"
url = "http://localhost:6697"       # its driver's
capabilities = { browserName = "firefox" }
window = [1280, 800]                # its size, if it can be set
```

Its lease keeps others off it, but starts and seals nothing, so what follows
about networks and actions isn't true of it. With another machine's address,
`--port` fails, as `localhost` isn't this machine there.

Chrome's and Edge's drivers start programs for any web page on `localhost`, in
any browser of yours, that asks them. So have such a driver listen on a port
that browsers don't let a page ask: 6566, 6665 to 6669, 6697 or 10080. On this
machine a target on another is refused, a `command` target's too, unless its
`capabilities` name another browser. It's by the port you give: a tunnel to
another machine's driver needs one of these too. Current geckodrivers refuse
pages themselves, and old ones don't: use a current one.

Node's `fetch` doesn't ask these ports either; its `http` module does.

A walk ends the Chrome, Edge or Firefox it had the driver start on this machine,
even if the walk or the driver is killed. It knows it by a word it adds to the
browser's options, so `capabilities` must have those or a `browserName`. Start
chromedriver with `DBUS_SESSION_BUS_ADDRESS=disabled:`, or its Chrome moves to a
systemd scope of its own, which ending the driver's own unit or cgroup misses.

One that a program of yours starts, such as a virtual machine:

```toml
[tablet]
kind = "command"
run = ["my-tablet", "up"]           # stays, and says how to drive it
act = ["my-tablet", "act"]          # is given an action and its words
actions = ["page", "touch", "swipe", "keys", "keyboard", "screenshot"]
folder = "/home/me/tablet"          # where both run
env = { TABLET = "small" }
memory_gb = 4                       # refuse to start with less free (default 0)
start_s = 600                       # how long run may take to say so (default 600)
act_s = 120                         # and act to end (default 120)
```

`run` is given the ports to lend in `SHOTBOX_PORTS`. Its first line is a JSON
object with `webdriver` and `capabilities`, once both work; Chrome's or Edge's
driver has to be on one of the ports above. It and all it
started are killed when the lease ends, and what an action leaves running when
the action does. Nothing seals it.

`shotbox walk` uses these actions where a target has `touch`, so that a finger
and the target's own keyboard do what a person's would:

| Action | |
| --- | --- |
| `page` | prints the screen's pixels left of the page and above it |
| `touch X Y` | on the screen |
| `swipe X Y X2 Y2` | |
| `keys TEXT` | types it |
| `keyboard` | prints `shown` or `hidden` |
| `screenshot FILE` | the whole screen, a PNG |

A secret is typed by WebDriver all the same, as an action's words can be read
by any program on the machine, and so are a step's two taps with `again`. What
was typed is read back: its letters and digits must be all that the field gained.

`--config FILE`, for `list` and `up`, takes the targets from another file. A
line above its tables, `use = ["phone"]`, adds those of your own config.

`list --json` is for programs: a list of objects with `name`, `kind`, `why_not`
(null if it could start now) and `sealed`, whether its browser reaches only what
it's lent.

`up --proxy PORT` has the browser go by an HTTP proxy of yours on this machine,
or fails:

| | |
| --- | --- |
| `webdriver` | its driver is told to by `capabilities`, so they have to name Chrome, Edge or Firefox, and have only what's known to leave the proxy be, such as a window's size, a language or `--headless`: a profile or an extension, say, is refused. It goes to `localhost` by the proxy too, and is told to send no UDP past it for WebRTC. Tried with Chrome 159 and Firefox 162, not with Edge |
| `command` | `run` is given the port in `SHOTBOX_PROXY`, and has to say `"proxy": PORT` in its first line. That's its word, which nothing checks, as `up` and a walk's page say: a Chrome still sends WebRTC's UDP past a proxy unless its `webrtc.ip_handling_policy` is `disable_non_proxied_udp` |
| `browser`, `android` | the proxy is set, but they go to the ports they're lent directly. Those and the proxy are all they reach |

A browser that isn't sealed can still leak. In Chrome, a page that names a TURN
server has that name looked up in this machine's DNS, not by the proxy, so it can
send out data in names. Nor is its driver kept to the proxy, or what a page has
another program on this machine do. Where nothing may leak, use a `browser`
target.

## A real phone or tablet

```toml
[tablet]
kind = "android-device"
serial = "..."                      # as `adb devices` shows it; told to nobody
adb = "/opt/android-sdk/platform-tools/adb"
chromedriver = "/opt/chromedriver"  # of the device's Chrome's major version
```

Turn on USB debugging, plug it in and allow this machine on its screen.
`list` says what's missing if it isn't ready. A PIN or pattern has to be
unlocked by hand. A OnePlus, Oppo or Realme also needs "Disable permission
monitoring" turned on in Developer options, and then a restart.

**Nothing of it is sealed.** It's on its own network, `--internet` changes
nothing, `--proxy` is refused, and this machine's other users can reach its adb
and chromedriver. Use a device kept for tests, with no personal account on it:
Chrome's data isn't cleared, so cookies stay from one lease to the next.

When a lease ends, however it does, what it changed is put back: rotation,
text size, theme, the keyboard's and stay-awake settings, and the ports. If the
device is unplugged by then, `down` says so and its next lease does it. Two
small files stay in its `/data/local/tmp`.

## From Python

```python
import shotbox

with shotbox.lent("chrome", ports=[8000], seconds=300) as browser:
    browser.go("http://localhost:8000/", 30)
    print(browser.title(), browser.run("return innerWidth"))
```

The lease, and all it started, ends with the block, or after `seconds` (1800).
`config` is a file of targets, `proxy` is as `up`'s, and `capabilities` are
added to the target's, their lists and tables too. It raises `shotbox.Refused` where the driver says no, and
`shotbox.Silent` where nothing answers. `shotbox.on_the_internet(address)` is
whether an IP address is there, and not this machine's or of a network it's on.

## Leases

A lease ends at `down`, or when its time is up, counted from asking
(`--for 90s`, `30m`, `2h`; 30 minutes by default). In a script, add
`--owner $$`: the lease then ends with the script too, however that ends.
Only you can tell which process lasts, so without it none is watched. It
is a unit of the user's systemd, `shotbox-target-LEASE`, so all it started
ends with it. One target has one lease at a time; another `up` fails,
naming it.

The first `up` boots the phone and keeps a snapshot, under
`~/.local/state/shotbox/targets`, about 5 GB. Each lease resumes a copy,
dropped at the end, so it takes that much disk again while it's on. Its clock is
set to this machine's.

## Its network

This is of the `android` kind; `browser` is lent its ports alone, and nothing
seals the others. The phone reaches the ports it was given and nothing else: not this
machine's others, the LAN or the internet. `--internet` lets it reach the
web, ports 80 and 443, by an HTTP proxy that refuses this machine and its
networks. What ignores the system's proxy, and IPv6, stay cut off. One way
in remains: a router may loop its own public address back, so the phone can
reach what the router serves or forwards there on those two ports.

Only your own programs can use the `webdriver` URL; other accounts' are cut
off, and so is what a browser marks as a page's. It's on one of the ports
above, so as many leases can be on as are free. The emulator, adb and chromedriver see no home folder, `/run/user` or
`/tmp`, and write only to the lease's own files.

## Actions

| Action | |
| --- | --- |
| `back`, `home` | the system's own |
| `keyboard` | prints `shown` or `hidden` |
| `text-size 1.3` | the system's, times the usual |
| `rotate portrait`, `landscape` | |
| `theme dark`, `light` | |
| `permission allow`, `deny` | answers the question on screen; Chrome's, in English |
| `screenshot FILE` | the whole screen, a PNG |

An action a target doesn't support, or a `command` target's own program that
exits 77, exits 77, for a test to skip by name; `shotbox walk` shows the step as
not tried, with what the program last said.
