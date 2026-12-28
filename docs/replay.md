# Replays

A finding can carry the steps that show it, for a browser to take, and what to
look for once they're taken. `shotbox replay --prove` takes them on the version
it was found on, to see that they do show it.

```sh
shotbox replay shop.toml --prove --site http://localhost:8001 --build 1a2b3c4 --on desk
```

`shop.toml` is the file [`shotbox findings`](findings.md) takes. A finding in
it gains an `id` and a `replay`:

```toml
[[finding]]
id = "pay-twice"
title = "A second press on Pay charges twice"
severity = "critical"
on = ["desk"]
seen = "Two charges, and one order."
expected = "One charge, however often it is pressed."
steps = ["Fill the basket and open the checkout", "Press Pay twice, quickly"]

[finding.replay]
right = { see = ["Your order", "1 charge"] }
wrong = { see = ["Your order", "2 charges"] }

[[finding.replay.step]]
name = "Open a checkout with a basket"
before = ["./basket.sh", "{run}"]
go = "/checkout?basket={run}"
see = "Pay"

[[finding.replay.step]]
name = "Press Pay twice"
tap = "Pay"
again = 150
```

`steps`, `seen` and `expected` are for people, as ever. The replay's steps are
those of [a walk](walk.md), but for `full`, `only`, `apart` and `away`. `on`
has to name [targets](targets.md) of your config. What holds for every replay
in the file is a table of its own:

```toml
[replay]
ready = "document.documentElement.dataset.ready"    # as a walk's
checks = { shortened = ".name", console = ["favicon.ico"] }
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

Words are looked for in each block of the page by itself, whatever their case
and spacing. Where there's doubt it speaks against `right`: its words have to
be whole ones, so "Saved" isn't there in "Unsaved changes", nor "1 charge" in
"11 charge", while `wrong` finds its words inside others too. Only you can know
what words mean: "Not paid" has the whole word "paid", so give enough of them,
or a selector.

What `has` found is printed with the proof. Read it: a missing icon's 404 is a
fault in the console too, and what's gone from the page has `moved`.

## When it looks

Before the last step the page is watched until it has been the same for 1 s, or
for 10 s if it never is, so that what it does by itself isn't taken for the
step's doing. Then the step is taken, and the page is looked at 5 times a
second or so for that step's `within` (10 s). What it comes to counts: "Saved",
with an error after it, is wrong. But the fault, once it was there after the
last step, is never forgotten: with what was expected after it, that's neither.

So put what brings the fault out in a last step of its own. A fault that's
there for less than a look takes can be missed.

## The proof

Each try is in a new browser, with a new `{run}`. The steps are proven once the
fault has shown in 3 tries, of 12 at most, as some faults show only now and
then. Every other try has to be right. One in which a step broke, or the page
was neither right nor wrong or both, ends it: mend the steps. The line printed
says which step, and why.

If the fault was on the page before the last step already, that's said: a step
that does nothing would prove as much. Leave it out, unless the fault needs it.

A finding's tries on one target are made in one sitting, on one build, and only
a whole sitting proves anything. It's of these very steps, looks, `ready` and
checks, of the target as your config has it, and of the files that the commands
name, wherever a link leads. Change any and it's to be proven again; change one
meanwhile and that's not proven. What a command uses without naming it as a
word of its own, such as a script inside `sh -c "..."` or what `basket.sh`
calls, isn't looked at.

A proof stays good when a later `--prove` breaks, or doesn't find the fault on
another build, which it says. On the same build, a later one that went right
where the fault should have been takes its place.

`--only ID` takes that finding alone. `--prove` exits 0 if every finding is
proven on every target it's `on`, 1 if the fault didn't show in one, and 2 if
that couldn't be told: a step broke, a finding has no steps, or it wasn't tried
on one of its targets on this build.

**What the steps do is really done, up to 12 times**: what they buy, send or
delete is bought, sent or deleted. So a site that isn't on this machine is
refused without `--not-local`. Have `before` make what each try needs, with
`{run}` in its name.

## What's kept

The tries, and a picture of how they ended, are in a SQLite database beside the
file, `shop.replay.db`. A picture can show whatever the page did, so it's for
your user alone. If it's stopped, by ctrl-C, SIGTERM or SIGHUP, the same
command, given next, keeps the findings that were done and begins the one it
was at again. A target is lent for 2 h: a finding whose tries could take longer
is refused. Secrets are typed and kept out as [a walk's](walk.md#secrets) are.
