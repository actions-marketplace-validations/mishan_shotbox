# Findings

`shotbox findings` checks that what somebody found after testing is complete,
and makes one page of it, for a reader who wasn't there.

```sh
shotbox findings shop.toml --out report
```

```toml
title = "Shop, before launch"
date = "2026-12-27"
summary = "People can buy, but a second press on Pay charges them twice."

[[finding]]
title = "A second press on Pay charges twice"
severity = "critical"              # critical, major or minor
on = ["phone", "desk"]             # where it was seen
seen = "Two charges, and one order."
expected = "One charge, however often it is pressed."
steps = ["Fill the basket and open the checkout", "Press Pay twice, quickly"]
pictures = [{ file = "pay.png", shows = "Two charges in the list" }]   # optional
test = "test/pay.test.ts"          # optional: the test that fails because of it

[[checked]]
what = "Signing in"
on = ["phone", "desk"]
result = "works"                   # or words saying what held it back
```

It needs a title, a date, a summary and at least one finding or checked.
A finding can have an `id` and a `replay`, steps that show it by themselves:
[replay.md](replay.md).
A picture is a png, jpg or webp inside the file's folder, and `shows` is its
caption. All that's wrong is told at once.

DIR, new or empty, gets `index.html` (no script, no server), the pictures and
`results.json`. It exits 0 if written and 2 if the file is wrong: findings
aren't a failure.

## From a walk

```sh
shotbox findings --draft walk-out > walk-out/findings.toml
```

prints a file to fill in from what [`shotbox walk`](walk.md) left: a finding
for each step that broke or in which a problem was first seen, and a checked for
where it did anything else.
It's refused until you've written the summary, and each finding's severity,
what was seen and what was expected. Keep it in the walk's folder, where its
pictures are.
