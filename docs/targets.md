# Targets

`shotbox target` lends a test a clean machine with a real browser on it.
Today that is an Android phone in the emulator, with its own Chrome, or a
real [phone or tablet](#a-real-phone-or-tablet) that's plugged in.

```sh
shotbox target list                      # what's in the config, and whether it could start now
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

A browser that's already running, on this machine or another, is a target too:

```toml
[desk]
kind = "webdriver"
url = "http://localhost:4444"       # its driver's
capabilities = { browserName = "firefox" }
```

Its lease keeps others off it, but starts and seals nothing, so what follows
about networks and actions isn't true of it. With another machine's address,
`--port` fails, as `localhost` isn't this machine there.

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
monitoring" turned on in Developer options.

**Nothing of it is sealed.** It's on its own network, `--internet` changes
nothing, and this machine's other users can reach its adb and chromedriver. Use a
device kept for tests, with no personal account on it: Chrome's data isn't
cleared, so cookies stay from one lease to the next.

When a lease ends, however it does, what it changed is put back: rotation,
text size, theme, the keyboard's and stay-awake settings, and the ports. If the
device is unplugged by then, `down` says so and its next lease does it. Two
small files stay in its `/data/local/tmp`.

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

The phone reaches the ports it was given and nothing else: not this
machine's others, the LAN or the internet. `--internet` lets it reach the
web, ports 80 and 443, by an HTTP proxy that refuses this machine and its
networks. What ignores the system's proxy, and IPv6, stay cut off. One way
in remains: a router may loop its own public address back, so the phone can
reach what the router serves or forwards there on those two ports.

Only your own programs can use the `webdriver` URL; other accounts' are cut
off. The emulator, adb and chromedriver see no home folder, `/run/user` or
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

An action a target doesn't support exits 77, for a test to skip by name.
