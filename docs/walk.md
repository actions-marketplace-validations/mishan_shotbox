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
| `before` | runs a command on this machine, a list of words, from the walk's folder |
| `go` | opens a path of the site |
| `tap` | presses the one visible thing with that text or accessible name, or `{ css = "SELECTOR" }` |
| `again` | with `tap`: a finger taps there twice, the second time coming down that many milliseconds after the first was lifted |
| `type`, `into` | types into the field with that name or selector |
| `press` | presses a key, such as `Enter`, `Tab` or `ArrowDown` |
| `act` | does one of the target's own actions, such as `["back"]`: see [targets.md](targets.md) |
| `scroll` | turns the wheel in the middle of the page by so many pixels, up if below 0; it breaks if nothing in the middle of the page moves that way |
| `see` | waits for words on the page, or `{ css = "SELECTOR" }` |
| `gone` | waits until they aren't there |
| `after` | runs a command, again and again until it exits 0 or `within` is over |
| `mark` | remembers where what this CSS selector finds is, for a later step's `still` |

And these say more about it:

| | |
| --- | --- |
| `in` | looks for what `tap` and `into` name only inside this CSS selector |
| `still` | what this CSS selector finds may not move on the screen, or go, during the step, or since a step that marked the same; what we scroll to press something, or a page opened again, doesn't count |
| `full = true` | left out for a target given as `--short` instead of `--on` |
| `only` | takes the step only on targets of these names, such as `["phone-*"]` |
| `needs` | what a target may [lack](#what-a-target-lacks), such as `["sound"]` |
| `away = true` | the page isn't in front after the step, as when a phone shows its home screen, so its [checks](#checks) aren't made; the report says of which steps |

`{run}` in a step is a word of the target's own, new for each walk, for what
must not be shared: an account's name, say. `before` and `after` are for what
no browser can do or know, such as another player's move or whether the
server really kept something. They are given no secret. What one leaves running
in the background goes on until the target's walk ends, or is killed. It's known by
a word in the variable `SHOTBOX_WALK`.

Case and spacing don't count in words. `within` is how many seconds `go`,
finding things and `see` each get (default 10). A `localhost` site is lent to the
target by its port; for any other, the target is given the internet, or with
`--proxy` that alone. A `browser` target has no internet to be given, so it
walks another site only by a proxy.

## A page that isn't ready

A page drawn by the server can show its buttons before its script hears a
press. `ready`, beside `site`, is JavaScript that's true once it does; each
`go` waits for that, up to `within`:

```toml
site = "http://localhost:8000"
ready = "document.documentElement.dataset.ready"
```

A walk with it won't find that a person's first press is lost.

## Checks

```toml
[checks]
shortened = ".name, .bio"           # may end in an ellipsis
over = "#toasts"                    # may cover things for a moment
console = ["favicon.ico"]           # errors with these words are fine
```

With a `[checks]` table, empty or not, each step's page is also looked over
for what's wrong though the step worked: it scrolls sideways, words are cut
off, something to press is covered at its middle, or the console had an error.
A fault that's still there in a later step is told there as "again, as in step
3".

What an open dialog, menu or popover covers is fine, and what a bar that stays
put covers counts only if scrolling can't clear it. Controls below the fold are
scrolled to and back again to be looked at.

Chrome's and Edge's drivers tell console errors with the capability
`"goog:loggingPrefs" = { browser = "ALL" }` (`ms:loggingPrefs` for Edge);
Firefox needs `webSocketUrl = true` and Python's `websockets`. Where they can't
be read, or stop coming, or any other check can't be made, the step is "not all
checked", never "works". An error counts for the step in which it's heard, a
broken one too.

What the walk doesn't see: text that a box folds away whole, such as a slide
that waits, or paragraphs below one that's cut; a control that a box has
scrolled or folded out of sight; something covered but at its middle; and what is
in a frame, the site's own too.

A phone's Firefox can't be scrolled there and back without a trace, so where a
page has controls out of sight there, its step is "not all checked".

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

## What a target lacks

`--lacks FILE` is what a program of yours found out of each target, in JSON: all
that it looked for, with why it's lacking, or null where it isn't:

```json
{ "phone": { "sound": "its audio clock stands still", "camera": null }, "desk": { "*": "it isn't sealed" } }
```

It's refused if it leaves out a target of the walk, or anything a step there
needs, or names a target that isn't in the config: a misspelled word would
else pass as one that's there.

A step with one of these in its `needs` isn't tried there, with the reason, and
nor are those after it that aren't `apart`. A target that lacks `*` isn't started.

`--config FILE` takes the targets from another file, `--port N` lends each more
ports than the site's, and `--proxy N` is [`target up`'s](targets.md): a target that can't be kept to it isn't walked.

`--findings FILE` puts what a person found, in the form of
[findings.md](findings.md), at the top of the page, and how many of each severity
in its first words. A critical or major one makes the exit status 1. `--join`
keeps those of the walks it joins, each once.

## Several machines

A walk takes its targets one after another. For targets that can be busy at
once, take a walk of each and join them:

```sh
shotbox walk --join linux --join windows --out report
```

They must be walks of the same steps, checks and site, from a steps file of the
same name, and of the same `--build TEXT`, what the site was built from, if they
were given one. The page has each
target's own date and pace. `--lost phone` is for a walk of `phone` that left no
results: the page has all its steps as not tried. `--note TEXT` puts words at the
top of the page, such as how the site was set up.

## Results

A step works, has a problem, is not all checked, is broken, is not tried, or was
left out by `--short` or `only`. It works only if every check of it was made and
passed. After a broken one, or one the target can't do, the rest of that target's
aren't tried, until a step with `apart = true`, which starts from its own `go`,
works. A target that can't start has none tried. A walk that's interrupted makes
its page all the same, and says which steps it cut short. If a target's lease,
or anything the walk started, may go on after it, the first sentence says so.

A target that would take no step, as each is `full` or `only` for others, is refused.

`--out` is a new or empty folder. `index.html` in it needs no server or
script, and `results.json` holds the same. The exit status is 0 if all
works, 1 if anything is broken or has a problem, or a finding given by
`--findings` is critical or major, and 2 if anything wasn't tried
or not all checked, something may still run, or the walk itself is wrong.

## Secrets

`type = { secret = "NAME" }` types what the variable `NAME` holds, and only
into a password field. Its value is replaced by `[NAME]` in all that's told.
No picture is taken of a page that shows it as text, and that step is broken.
What a page draws on a canvas, shows in another site's frame or shows only
for the moment the picture is taken isn't seen, so use a test account's.
