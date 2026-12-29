# Replays

Is it fixed? A finding can carry the steps that show it, for a browser to take,
and what to look for once they're taken. `shotbox replay` takes every finding's
on a new version and says of each: fixed, still there, or couldn't tell.

To try it, here is a shop with a fault in it, on this machine:

```sh
mkdir old new
cat > old/index.html <<'END'
<!doctype html><title>Shop</title><h1>Your order</h1>
<button onclick="out.textContent = ++charges + ' charged'">Pay</button><p id="out"></p>
<script>let charges = 0</script>
END
# And one in which that's mended.
sed 's/onclick="/&this.disabled = true; /' old/index.html > new/index.html
python3 -m http.server 8001 --bind 127.0.0.1 --directory old &
python3 -m http.server 8002 --bind 127.0.0.1 --directory new &
```

A [target](targets.md) in `~/.config/shotbox/targets.toml`, for which `shotbox
target found` prints the browsers here that can be driven:

```toml
[desk]
kind = "browser"
driver = "/opt/chromedriver/chromedriver"   # wherever yours is
```

And `shop.toml`, a file as [`shotbox findings`](findings.md) takes it, in which
the finding has an `id` and a `replay` too:

```toml
title = "Shop, before launch"
date = "2026-12-27"
summary = "A second press on Pay charges twice."

[[finding]]
id = "pay-twice"
title = "A second press on Pay charges twice"
severity = "critical"
on = ["desk"]
seen = "Two charges, and one order."
expected = "One charge, however often it is pressed."
steps = ["Open the order", "Press Pay twice, quickly"]

[finding.replay]
right = { see = ["Your order", "1 charged"] }
wrong = { see = ["Your order", "2 charged"] }

[[finding.replay.step]]
name = "Open the order"
go = "/"
see = "Pay"

[[finding.replay.step]]
name = "Press Pay twice"
tap = "Pay"
again = 150
```

```sh
# On the version they were found on: do the steps show it?
shotbox replay shop.toml --prove --site http://localhost:8001 --build old --on desk
# On the new one: is it gone?
shotbox replay shop.toml --site http://localhost:8002 --build new --on desk --out report
```

The first says "proven: pay-twice, on desk, build old: the fault showed in 3 of
3 tries", and the second "fixed: pay-twice, on desk, build new: it showed in 3
of 3 tries before, and in none of 3 now". `report/index.html` has it with a
picture of each.

`steps`, `seen` and `expected` are for people, as ever. The replay's steps are
those of [a walk](walk.md), but for `full`, `only`, `apart`, `away` and
`needs`. `on` has to name [targets](targets.md) of your config. What holds for
every replay in the file can be in a table of its own, none of which is needed:

```toml
[replay]
ready = "document.documentElement.dataset.ready"    # if your pages say so, as a walk's
checks = { shortened = ".name", console = ["favicon.ico"] }
```

Where only a person can say, a replay has a `look`, the question, instead of
`right` and `wrong`: `look = "Can the total be read beside the banner?"`. Its
steps are taken once on each version, for a picture at the end of the last one's
`within`, and the answer is "couldn't tell".

A command that a step runs before or after it gets `--site` as `$SHOTBOX_SITE`,
so that it can make what a try needs on the version that's being tried. With
`before = ["./basket.sh", "{run}"]` in a step that opens
`/checkout?basket={run}`, `basket.sh` could be:

```sh
#!/bin/sh
curl -fsS -d "name=$1" "$SHOTBOX_SITE/baskets"
```

## Right and wrong

`right` and `wrong` say what the page shows once the last step is taken, when
all is well and when the fault is there. Both are of something that's on the
page, so that a page that didn't load, or a button with another name, is
neither:

| | |
| --- | --- |
| `see` | words on the page, `{ css = "SELECTOR" }`, or a list of these, all of which are there; every look has it |
| `gone` | beside `see`: what isn't there |
| `has` | beside `see`: what's wrong with the page as a walk's [checks](walk.md#checks) find it, `"sideways"`, `"cut"`, `"covered"` or `"console"`; or `"moved"`, that what the last step holds `still` moved |
| `no` | beside `see`: which of these isn't wrong with it |

**Have `see` name what the fault was about**, not a heading beside it. Of a
list that was too wide:

```toml
right = { see = { css = ".tracks li" }, no = "sideways" }
wrong = { see = { css = ".tracks li" }, has = "sideways" }
```

With `see = "All tracks"`, the heading, a page whose list failed to load would
be right: nothing on it is too wide.

Either can be a list of looks, of which one is enough: there may be more than
one good way to put a thing right.

Words and what a selector finds are there if a person could see them, though
they may have to scroll: not if they're hidden, wholly transparent, off the
page, or cut off by a box they're in. A word counts if half of it is in sight, as
do words of the color behind them, under something else, or cut off by
`clip-path`. Those in a frame or a closed shadow root don't, nor do what's typed
in a field, an `<input>`'s own label, or what CSS adds as `content`.

Words are looked for in each block of the page by itself, whatever their case
and spacing. What's side by side in a flex box or a grid is one line if it's
less than a letter's height apart: "1" and "item" are "1 item". Parts that are
components or slots, or in a box with `display: contents`, are read one by one.
Where there's doubt it speaks against `right`: what's `gone` in it may not be
drawn at all, not even off the page or across two blocks, and its words have to
be whole ones, so "Saved" isn't there in "Unsaved changes", nor "1 charge" in
"11 charge", "-1 charge" or "2 341 charge", while `wrong` finds its words inside
others too. Only you can know what words mean: "Not paid" has the whole word
"paid", so give enough of them, or a selector.

What `has` found is printed with the proof. Read it: a missing icon's 404 is a
fault in the console too, and one of several things held `still` that's gone at
the end has `moved`.

## When it looks

Before the last step the page is watched until it has been the same for 1 s, or
for 10 s if it never is. **What it does by itself later than that is taken for
the step's doing**, so if it goes on loading, have `ready` say when it's done.
Then the step is taken, and the page is looked at 5 times a second or so for
that step's `within` (10 s). What it comes to counts: "Saved", with an error
after it, is wrong. But the fault, once it came after the last step, is never
forgotten: with what was expected after it, that's neither. In a step that taps
and then types, what comes after the tap is after the step. What was to be
`still` has moved if it rests somewhere else at any time while the page is
looked at, or if some of it isn't there at the end. If none of it is, or it
never comes to rest, the try breaks.

The fault may be that nothing happens: Add is pressed, and it still says "0
items". So a `wrong` that was there right before the last step is the old page,
until it goes: the fault if it never does, and forgotten if what's expected
comes. If it goes and comes back, that's the fault.

That's only while the page stays open. One that the last step opens and that
says "0 items" while its list still loads shows the fault. Have `ready` wait for
the list, or have `wrong` say what's only there without it: `gone = "Loading"`.

What's expected has to stay. Of a notice that goes after a few seconds, look for
what it leaves.

So put what brings the fault out in a last step of its own. A fault that's
there for less than a look takes can be missed.

## The proof

Each try is in a new browser, with a new `{run}`. The steps are proven once the
fault has shown in 3 tries, of 12 at most, as some faults show only now and
then. Every other try has to be right. One in which a step broke, or the page
was neither right nor wrong or both, ends it: mend the steps. The line printed
says which step, and why.

The line also says what the proof can't show:

- `right` was on the page before the last step, as where that step breaks
  something, and nothing shows that the step did anything. A version where the
  button does nothing would look mended. Give the step a `see` of what it
  changes on either version, such as "Added", or a `gone`; a `scroll` that moves
  the page will do, and so will an `act` that changes the window's size or
  brings up a keyboard.
- `wrong` was there before the last step. That's as it should be where the step
  is to mend it. If it would be there without that step, leave the step out.

Without a proof nothing is said to be fixed. A finding's tries on one target
are made in one sitting, on one build, and only a whole sitting proves
anything. It's of these very steps, looks, `ready` and checks, of the target as
your config has it, and of the files that the commands name, wherever a link
leads. Change any and it's to be proven again; change one meanwhile and that's
not proven. What a command uses without naming it as a word of its own, such as
a script inside `sh -c "..."` or what `basket.sh` calls, isn't looked at.

`--only ID` takes that finding alone. `--prove` exits 0 if every finding is
proven on every target it's `on`, 1 if the fault didn't show in one, and 2 if
that couldn't be told: a step broke, a finding has no steps, or this command
didn't try it on one of its targets.

## The answers

Of a finding on a target, the first of these that's so:

| | |
| --- | --- |
| its steps aren't proven there | couldn't tell |
| they, what they use, the target or their proof changed meanwhile | couldn't tell |
| the fault showed in a try | **still there** |
| in a try a step broke, or the page was neither right nor wrong, or both, or first wrong and then right | couldn't tell |
| `right` was on the page before the last step, and nothing shows, now and in the proof, that the step did anything | couldn't tell |
| fewer tries went right than it takes | couldn't tell |
| the fault was once seen on this build, in whatever try that wasn't stopped | couldn't tell |
| all went right | **fixed** |

So a page that didn't load, a button that was renamed or a run that was stopped
is never "fixed". `--build` is what tells one version from another; whether
that's the one that runs, only you know.

`right` has to stay for 3 s, or for twice as long as the fault took to show in
the proof if that's longer. **A fault that comes later than that is missed.**
And if the page itself comes to show `right` more than a second after it was at
rest, a button that does nothing looks mended: have `ready` wait for that, or
give the last step a `see` of its own.

If a fault now comes at an earlier step, that step may break, and then it isn't
known what became of the last: look at what the line says.

The fault counts as seen on a build whatever the steps and looks were then. So
if it was seen by looks that were wrong, mend them, prove them, and give the new
version another `--build`: `5d6e7f8-again` will do.

The tries end at the first that shows the fault. One that couldn't tell doesn't
end them, as the next may show it, but three in a row for the same reason do.
Else how many it takes depends on how often the fault showed in the proof:

| Showed in | Tries that have to go right |
| --- | --- |
| 3 of 3 | 3 |
| 3 of 4 | 5 |
| 3 of 6 | 9 |
| 3 of 9 | 14 |
| 3 of 12 | 19 |

With these, a fault that's still there is proven and then called fixed in under
4 of 100 cases, however often it shows. The likeliest to be is one that rarely
shows and got its proof by luck: of those that show in 1 try of 10 and are
proven, it's 1 in 4. So the line printed has both numbers.

A finding is fixed if it is on every target in its `on`, and still there if
it's still there on one. So one command has to be given them all, each with
`--on`: a target it didn't try couldn't be told.

It exits 0 if every finding is fixed, 1 if one is still there, and 2 if none is
and one couldn't be told. A finding without steps can't be told.

**What the steps do is really done, up to 12 times in a proof and 19 in a
replay**: what they buy, send or delete is bought, sent or deleted. So a site
that isn't on this machine is refused without `--not-local`. Have `before` make
what each try needs, with `{run}` in its name.

## The page

`--out DIR`, new or empty, gets `index.html` (no script, no server): what's
still there, then what couldn't be told and why, then what's fixed, each with a
picture from the proof and one from now, side by side. `results.json` holds the
same, and the pictures are beside it. They show whatever the page did, and
unlike the database, others on this machine may be able to read them.

The pictures are for a person to judge by, and decide nothing here. `right` can
be on a page for a reason nobody thought of: look at those that are fixed too.

## What's kept

The tries of both, and a picture of how they ended, are in a SQLite database
beside the file, `shop.replay.db`, which the first `--prove` makes. The answers
are worked out from it each time. A picture can show whatever the page did, so
it's for your user alone. If it's stopped, by ctrl-C, SIGTERM or SIGHUP, the
findings that were done keep their tries. A database that another version of
shotbox made is refused: move it away, and prove the findings again. A target is
lent for 2 h, and tries that go on for longer break. Secrets are typed and kept
out as [a walk's](walk.md#secrets) are.
