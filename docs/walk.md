# Walks

`shotbox walk` takes one list of steps in each target's browser
([targets.md](targets.md)), one target after another, and makes one page of
how it went, with a picture after every step.

```sh
shotbox walk sign-in.toml --on phone --on desk --out report
```

```toml
site = "http://localhost:8000"

[[step]]
name = "Open the sign-in page"
go = "/login"
see = "Welcome back"

[[step]]
name = "Sign in"
type = { secret = "TEST_PASSWORD" }
into = "Password"
press = "Enter"
see = "Your account"

[[step]]
name = "Open the menu"
tap = { css = "#menu" }

[[step]]
name = "Read the help"
apart = true
go = "/help"
see = "How can we help?"
```

A step has a name and does one or more of these, in this order:

| | |
| --- | --- |
| `go` | opens a path of the site |
| `tap` | presses the one visible thing with that text or accessible name, or `{ css = "SELECTOR" }` |
| `again` | with `tap`: a finger taps there twice, the second time coming down that many milliseconds after the first was lifted |
| `type`, `into` | types into the field with that name or selector |
| `press` | presses a key, such as `Enter`, `Tab` or `ArrowDown` |
| `see` | waits for words on the page |

Case and spacing don't count in words. `within` is how many seconds `go`,
finding things and `see` each get (default 10). A `localhost` site is lent to the
target by its port; for any other, the target is given the internet.

## A slow phone

On a slow phone a press is handled long after the finger came down, and by
then the page may have moved. `--slow` keeps the page busy for 500 ms as each
tap begins, `--slow 800` for 800, so the same walk shows what breaks then:

```sh
shotbox walk market.toml --on desk --out fast
shotbox walk market.toml --on desk --out slow --slow
```

```toml
[[step]]
name = "Two quick taps on Close"
tap = "Close"
again = 150
see = "Nothing bought"
```

The page and the printed line say how many taps did meet a busy page, and
`results.json` has it for each step (`taps`, and `late` where the driver could
say), and `slow_ms`, 0 without. A page that calls `document.open()` drops what keeps it busy, so taps
on it aren't late; a key's `press` never is. It needs Chrome, on this machine
or the Android phone; any other browser's steps are not tried, as Firefox's
driver waits for the page before it moves the finger on. `again` without
`--slow` works there too.

The events keep the time the finger moved in `timeStamp`, however late they're
handled: within a few milliseconds on this machine, and some tens of them on
the phone, whose clock is set to this machine's. What to know of them:

- In Chrome a click's `timeStamp` is when the finger was lifted. On an iPhone,
  Safari's is when it sends the click, so a page that tells an old press by
  its click's stamp can pass here and fail there. `pointerdown`'s and
  `pointerup`'s are the finger's in both.
- While the page is busy Chrome may hand it both fingers' `pointerdown` and
  `pointerup` before the first `click`. The second click still goes to what
  is there by then.
- With `--slow` or `again` a tap is a finger's. Else it's the driver's own
  click, a mouse's, on the phone too. So a slow run differs by more than lateness:
  `pointerType` is `touch`, and `mouseover`, `mousedown` and the focus come
  after `pointerup`, not before.
- One slow tap finds rows that move by themselves while the page is busy, as
  the finger's click goes to what is there by then. Its `pointerdown` still
  goes to what was there before.
- Where a page doesn't rule zooming out with `touch-action: manipulation`,
  the phone's Chrome may take two quick taps for a zoom, and click nothing.
- The page is busy before its own listeners hear of the tap, not after,
  and its network and the rest of the machine are as fast as ever.

## Results

A step works, is broken, or is not tried. After a broken one the rest of that
target's aren't tried, but for a step with `apart = true`, which starts from
its own `go`. A target that can't start has none tried.

`--out` is a new or empty folder. `index.html` in it needs no server or
script, and `results.json` holds the same. The exit status is 0 if all
works, 1 if anything is broken, and 2 if anything wasn't tried for another
reason, or the walk itself is wrong.

## Secrets

`type = { secret = "NAME" }` types what the variable `NAME` holds, and only
into a password field. Its value is replaced by `[NAME]` in all that's told.
No picture is taken of a page that shows it as text, and that step is broken.
What a page draws on a canvas, shows in another site's frame or shows only
for the moment the picture is taken isn't seen, so use a test account's.
