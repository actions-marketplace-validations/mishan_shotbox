# Node

`node/` is a small package for browser checks with Playwright, from the
pieces several projects had copied between them:

```js
import { serve, checks, pageErrors, layout, launch, until, gif, sealed,
         dress, film, frames, steady, accessible, mutated, sweep, spots,
         shoot, beforeAfter, taps, checkFlow } from 'shotbox';
```

- `serve(dir, port = 0)`: a static server on localhost that serves ES
  modules with the right type; port 0 picks a free one.
  `shotbox-serve [DIR] [PORT] [PAGE]` runs it by hand (port 8080) and
  prints the address of PAGE, for a site whose page isn't at its top:
  `"demo": "shotbox-serve . 8080 demo/"` in a project's scripts.
- `checks()`: `check(cond, what)` and `skip(what)` print `ok`, `FAIL` or
  `skip` lines; `done()` prints the tally and returns the exit status.
- `pageErrors(page)`: every uncaught exception and `console.error`.
- `layout(page, { touch, kinds, ignore })`: what's cut off, covered, off
  the side, overlapping, too small, broken, squeezed, spilled or faint in the
  page as it stands: [Layout](#layout).
- `spots(page, { ignore, scroll, limit })`: what looks pressable but does nothing,
  and what a press works instead: [Spots](#spots).
- `sweep(context, pages, options)`: that for every page at every width, theme
  and text size, against the last release's list: [Sweep](#sweep).
- `shoot(context, pages, options)` and `beforeAfter(browser, before, after,
  options)`: one HTML page of what a change did to every screen:
  [Before and after](#before-and-after).
- `checkFlow(flow, { shots, draft })`: a feature's screens and the ways
  between them, checked against their pictures: [Flows](#flows).
- `launch(cmd, args)`: a program in its own process group, with `kill()`
  that reaches its children and `why()` that says how it ended and what it
  printed. `until(test, ms)` polls.
- `gif(film, out, { width, fps, from, colors, dither })`: a Playwright
  recording, or a directory from `frames()`, as a GIF, via ffmpeg, with its own palette. `from` cuts that
  many seconds off the start, `colors` caps the palette, and `dither` is
  ffmpeg's (`none` for flat pages with something moving on them).
- `sealed({ pass, env })`: an environment for a headless browser that
  nothing of yours gets into, as a session's but with no display.
  Otherwise Chromium's fonts come through your `~/.config/fontconfig` and
  `~/.local/share/fonts`, and your pictures aren't anybody else's. Give
  its `env` to `chromium.launch({ env })` and `close()` it afterwards.
  `pass` (a list of names) and `env` (an object) do what `--pass` and
  `--env` do.
- `dress(page, { hold })`: a pointer and captions for a recording, since
  a browser records neither its cursor nor a key pressed. A dot follows
  the mouse and shrinks while a button is down; `caption(text)` shows a
  caption at the bottom for `hold` ms (1300). Both come back after a
  reload; `remove()` takes them out for a still.
- `film(page)`: where the loop starts in a recording. Call it right after
  `newPage()`, `start()` when the loop begins, and `end()` closes the
  context and resolves to the video, for `gif(video, out, { from:
  reel.from })`. Playwright writes a frame only when the page repaints.

- `frames(page, { dir, fps, epoch, seed })`: a recording made a frame
  at a time that comes out the same each run, where `recordVideo` races
  the page and never does. The page's time stands still and moves a
  frame's worth between screenshots: timers, `Date`,
  `requestAnimationFrame`, CSS transitions and animations, and a seeded
  `Math.random`. Launch Chromium with `args: steady`, and call it before
  the page's first navigation. `run(ms)` lets page time pass unrecorded,
  `start()` starts keeping frames, `hold(ms)` stands in for
  `waitForTimeout` and `move(x, y, ms)` for `mouse.move({ steps })`;
  other input lands between frames. `end()` says where they are, for
  `gif(dir, out, { fps })`. Runs match frame for frame, give or take a
  few pixels one level apart; what is real-time and not a timer (a
  fetch, a worker, an iframe loading) is not stood still, though a
  frame that navigates is let load and paint before time moves on.

- `accessible`: Chromium's launch options for `shotbox run --a11y`,
  `chromium.launch({ ...accessible })`: headed, since a headless browser
  isn't on the bus, and without LCD text, whose tinted glyphs `shotbox
  a11y contrast` would measure low. And its pages' options,
  `browser.newPage({ ...accessible })` (or `newContext`): with
  `prefers-reduced-motion: reduce`, so a page that honors it holds still
  to be measured. Playwright's pages emulate no preference unless told,
  which a launch option can't change. To check the motion,
  `{ ...accessible, reducedMotion: 'no-preference' }`.
- `mutated(context)`: in a run of `shotbox mutate`, that run's change
  to the context's pages, and the proof it was made; anywhere else,
  nothing. Before the first page loads: [Mutation testing](mutate.md).
- `taps(page, options)`: taps a page as a person on a phone does, and says
  what became of each tap: [Taps](#taps).

```js
const context = await browser.newContext({ recordVideo: { dir } });
const page = await context.newPage();
const reel = film(page);
await page.goto(url);
const dressing = await dress(page);
reel.start();
await page.mouse.move(400, 300, { steps: 24 });
await dressing.caption('Alt  Enter');
await page.keyboard.press('Alt+Enter');
await gif(await reel.end(), 'demo.gif', { from: reel.from });
```

It has TypeScript declarations, written by hand beside each module and
checked by `npm run types`. `dress`, `film`, `layout`, `pageErrors`, `spots` and `taps` take
Playwright's `Page`, so they want Playwright's own types installed.

## Layout

```js
const { findings, notes } = await layout(page, {
    touch: 44,
    ignore: [{ selector: '.ticker', kind: 'cut', reason: 'it scrolls by' }],
});
for (const f of findings)
    console.log(`${f.selector} "${f.name}": ${f.detail}`);
t.check(findings.length === 0, 'nothing wrong with the layout');
```

Each finding is `{ id, kind, selector, name, box, detail }`, and `by`, the
other element, where there are two. `id` is the kind, for some how (`cut
across`), and the selectors, so the same fault has the same one at another
width and in another run, as long as the page's elements are the same;
`selector` is Playwright's (`>>` goes into a shadow root, and `css:light=`
keeps out of one); `box` is in the viewport, as `boundingBox()` is. Neither
`name` nor `detail` ever has what's typed in a field.

| Kind | What it finds | What it lets be |
|---|---|---|
| `cut` | text cut off by its box, one it's in, or a shape; a column or button pushed wholly out of its box; the words of a submit button, a placeholder or a select's choice; an ellipsis or clamp with the rest nowhere; a word broken in two; a picture (with `alt`) cut on one side | a scroller, a carousel, a ticker, a closed panel; an ellipsis whose link, `title`, `aria-label` or whole text elsewhere on the page gives the rest, or a button that says more (neither excuses a price), or a clamp beside a link or a button that opens it; a preview with an `aria-expanded` button beside it; an address, a code or a drop cap broken; a picture cropped evenly |
| `covered` | a control that a press at its middle doesn't reach, text with something drawn over it, the end of a page under a fixed bar, the focus behind a bar; under a status message or a dialog that came by itself too | what scrolls out from under it; an open menu, popover or modal dialog, a dialog with the focus, what an `aria-expanded` button says it controls; a control's label, or a clear input laid over its drawing |
| `outside` | what makes the page scroll sideways; what's past an edge nothing scrolls to; a fixed box that doesn't fit the screen | what's in a scroller; what's put wholly off the side by its position or a transform (a drawer, a skip link) |
| `overlap` | two texts, a text's own lines, or two controls, in one place; words pushed onto a picture's edge | words within a picture or put there by their position, tight lines, a faint word behind others, a button on a card or in a field, a row of faces, turned text |
| `small` | a control with less than `touch` px (24) either way for a finger, its label and `::after` counted | WCAG 2.2's exceptions: a link or button in a line of text or wrapped to the next, the browser's own check box and, at 24 px and under, room round it |
| `broken` | a picture that didn't load, a link or button that draws nothing, text such as `undefined`, `NaN`, `[object Object]` or `{{name}}` | `undefined` and `NaN` in code, and in the prose of a page that has code; "an undefined ..."; a swatch, or a link laid over its card |
| `squeezed` | a column so narrow that it breaks every few letters | lines broken by hand, scripts written without spaces |
| `contrast` | text under WCAG's ratio for its size, by [axe-core](https://github.com/dequelabs/axe-core) | what's disabled |
| `faint` | WCAG 1.4.11: under 3:1, an icon that is all a button or link shows, or the edge of a field, or of a check box, radio button or switch the page draws itself; `how` it is in the `id`, `icon` or `edge` | an icon beside words; a button's own edge; a swatch; what's disabled; the browser's own check box; a field whose border, line, fill or ring, or that of the box close round it, is plain enough |
| `spilled` | text, a control or a picture past the edge of a card, a button or anything else with a border or a color of its own | a badge or a face set over the edge by its position or margin; what floats |

All of them leave out what's hidden, `inert` or for screen readers only,
and what's behind an open modal dialog. Of what's `aria-hidden` they look
at the words, which are still there to see. `kinds` measures
only some. An `ignore` needs a `selector` (CSS, matched against the element
or the one in `by`), a `kind` and a `reason`; one that ignores nothing is
itself a finding, of kind `ignore`.

`notes` is what it can't tell, in the same form, so that no finding isn't
taken for all well: pictures still to load, animations still to end, an
iframe, which it doesn't look into (give `layout` the frame,
`page.frame(...)`), and how much is out of view.

It changes nothing: it doesn't scroll, focus, or add to the page. So what
covers what, and how much of a control a finger reaches, are asked of the
browser only in the viewport, but for bars at the end of the page; the rest
is measured by its boxes. Scroll and call it again, or open the page in a
tall viewport. Let what's moving finish first; what never stops, a ticker
say, is let be where it goes, but not a thing that pulses. A page of 3,000
elements takes about 0.5 s, and 1 s with all of it in view; more with
thousands of findings.

It can't see: something drawn over text with `pointer-events: none`; a
closed shadow root; a CSS background that didn't load; a list cut between
two rows.

`contrast` needs axe-core, which is optional: `npm install --save-dev
axe-core`. Without it a note says contrast wasn't measured. What axe isn't
sure of is a note too, and only with a ratio under the limit: a lone letter,
say, but not words on a picture, which have none. Axe takes a page with no
background for white, even in a dark `color-scheme`, and doesn't reckon
with a `filter`; `shotbox a11y contrast` measures the pixels.

`faint` needs no axe-core, which has no such rule. It goes by computed colors,
so an icon in an `<img>` or a background picture, and anything on a picture, a
gradient or a `filter`, is counted in a note and not measured; so is a field
that's plain enough while it has the focus. Any one part of an icon that's
plain enough is enough. A field with no edge at all is a note.
It can't tell a logo, which WCAG excuses: give it an `ignore`. It doesn't see a
check box drawn by its label's `::before`, a slider, or a `contenteditable`.

For names, roles, labels, `alt` and ARIA, use axe-core itself.

## Spots

```js
const { findings, notes } = await spots(page, {
    ignore: [{ selector: '.bio', kind: 'dead', reason: 'its words are there to select' }],
});
```

A press on part of a card can do nothing while the rest of the card opens a
page: something lies over the card's link. `spots` goes over every control,
and every block that looks as one, 12 px at a time, and asks the browser what
is on top there. It presses and focuses nothing. But it scrolls,
and what the page does then, it does: loads the next rows, counts a view, and,
if the pointer is on it, hovers over what passes under that.

| Kind | What it finds | Its words |
|---|---|---|
| `dead` | a spot that does nothing on a card its link's `::before` or `::after` is stretched over, in a block with a pointer cursor of its own, or in one that changes under the pointer and is mostly a link | "Rex": its link is stretched over div.card, but a press on 23% of that does nothing: p.note is on top, such as 120 px across and 44 px down |
| `covered` | a control wholly or partly under something that takes the press | "Send": 53% of it is under div.lid, which takes the press, such as 147 px across and 30 px down |
| `stray` | a spot of a control, or of such a card, that works a control somewhere else | "Buy": a press on all of it works "Rex" instead, such as 30 px across and 16 px down |

A finding has `layout`'s form, and `spot`, `{ x, y }` in the viewport as `box`
is. An `ignore` is matched against the control or what lies over it.

It lets be: round corners, a link over two lines, what's turned off, a button
or anything else that answers a press on a card, `pointer-events: none`, a
clear input over its drawing, what's under an open menu or behind a modal
dialog, a row that only lights up under the pointer, and fewer than three
spots, such as a badge on a corner. Two controls that share an edge are
`layout`'s `overlap`.

It scrolls since a spot under a sticky bar can be asked about only once it's
clear of it, and puts everything back. It goes to what was there at the start,
and never past where the page ended then, so a feed gets a few batches more and
a list that draws only the rows in view doesn't keep it from the rest.
`scroll: false` asks only about what's in view, as for a menu that scrolling
would close. After `limit`, 20,000 ms, it stops.

**What it didn't ask about** is a note, with how many of the controls and blocks
and why: `2127 of 3001 controls and blocks weren't wholly asked about: 2127 out
of view or never clear of what's over them; stopped at the limit of 20 s`. No
findings with such a note isn't a clean page. An iframe is one too (give
`spots` the frame), and in Chromium a closed shadow root. `counts` has them all,
`{ all, fine, found, unasked }`, those at `opacity: 0` or `visibility: hidden`
too but none hidden otherwise, turned off or only for screen readers. `whole` is
whether every spot was asked about, `unasked` the selectors of those with one
that wasn't, and `stopped` whether it came to its limit. Where not all was
asked, an `ignore` with no use isn't a finding.

**Who hears a press** on a block with a pointer cursor, React says by the
element, and Chromium by its inspector, which isn't asked in a frame. It's a
note and not a finding where that can't be told: in Firefox and WebKit, or
where something further up hears presses, or a closed shadow root is there.
Words over a card's link are a finding too where the browser can't say, so in
Firefox and WebKit accept those that do hear a press; and, if React drew them,
where only the document or the window hears one, as what closes a menu does; the
finding says so.

200 controls on 100 cards take about 2 s.

## Sweep

```js
const pages = [
    { name: 'home', url: '/' },
    { name: 'menu', url: '/', open: (page) => page.click('#menu') },
    { name: 'sign-in', url: '/login', context: guest },
];
const { fresh, text } = await sweep(context, pages, {
    widths: [320, 390, 768, 1280], themes: ['light', 'dark'], textSizes: [100, 200],
    groups: { "a row's photo": '.row img' },
    out: 'sweep', known: 'layout-known.json', save: process.argv.includes('--save'),
});
console.log(text);
process.exitCode = fresh.length ? 1 : 0;
```

A CommonJS project, such as Playwright tests in TypeScript with no
`"type": "module"`, imports it from `shotbox/sweep`.

It loads each page in each combination, waits for fonts and for animations
that end, calls `layout` at the top and at the end of the page (after
`open`, only as it stands), and says each fault once, with its pages,
widths, themes and text sizes. `textSizes` is the browser's own text size,
in percent, which text in `rem` follows and text in `px` doesn't; it needs
Chromium. `touch`, `kinds` and `ignore` are `layout`'s, and a page can have
an `ignore` of its own; an ignore is a fault only where it ignored nothing
on any page, and a page's own, nothing on that page.

**Zoomed in** (WCAG 1.4.10, and 1.4.4). A window of 1280 by 1024 px at 400%
is a page of 320 by 256, and at 200%, 640 by 512. Sweep those by themselves,
with the `height` too: at the 900 px it is otherwise, a cookie banner or a
fixed bar has room that it hasn't when zoomed in.

```js
for (const [width, height] of [[320, 256], [640, 512]]) {
    const { fresh, text } = await sweep(context, pages, {
        widths: [width], height, out: `zoom-${width}`, known: `zoom-${width}.json`, save: process.argv.includes('--save'),
    });
    console.log(text);
    if (fresh.length)
        process.exitCode = 1;
}
```

It doesn't notice a control that's hidden at that size with nothing to open it.

**The same thing on each page.** `groups` names CSS selectors whose size,
height, text size and gap to what comes next should be the same on every
page at one width. A page where they differ among themselves is left out of
that comparison, and so is the size of what has words in it. A difference
is a fault of kind `differs`: `size 120 x 120 px on home; 48 x 48 px on
pet`. A group that's on no page is a fault too.

**Only what's new.** `known` is a JSON file with one line a fault and page.
`fresh` has what isn't in it; the rest is a number in `text`. `save: true`
writes it anew, which is for after a release, and goes in the repository.
A fault keeps its line in another row of a list (but not in a `nav`), at
another width and with other words, so one that spreads to another row or
width isn't new. A difference has a line for each two pages, with what they
measure, so one that grows is new. A page that answers with an error, goes
to another address or whose `open` throws is always new (kind `page`), and
while there is one `save` leaves the file as it was and nothing of that
page is counted as gone. Without the file, and
without `save`, it throws. A known fault of `spots`' whose control wasn't asked
about, or any in a sweep without `spots`, is in `kept` and not in `gone`; `save`
keeps it and `text` names it. `whole` is whether all were asked about.

`out` gets `report.txt`, `report.json` and `crops`, a picture of each fault
no bigger than 480 by 320. `spots: true` looks for [those](#spots) too, with a
ring on the spot in the picture; an `ignore` can then be of their kinds. `kinds`
doesn't limit them, and after `open` they're asked without scrolling. `notes`
are theirs and `layout`'s, and never fail anything: read them, as what wasn't
asked about is there. `spots: { limit: 60000 }` gives each page longer.

## Before and after

```js
const pages = [
    { name: 'home', url: '/' },
    { name: 'menu', url: '/', open: (page) => page.click('#menu') },
];
const options = { widths: [390, 768, 1280], themes: ['light', 'dark'], textSizes: [100, 200],
                  mask: [{ selector: '.online', reason: 'who is on just now' }] };
for (const [out, baseURL] of [['before', oldBuild], ['after', newBuild]])
{
    const context = await browser.newContext({ baseURL });
    console.log((await shoot(context, pages, { ...options, out })).text);
    await context.close();
}
const { text, index } = await beforeAfter(browser, 'before', 'after', {
    out: 'before-after', title: 'Larger photos in lists',
    versions: ['main, 1a2b3c4', 'larger-photos, 5d6e7f8'], date: 'January 5, 2026',
});
```

`shoot` goes over the pages as `sweep` does and leaves a folder, so the two
builds needn't run at once, or on one day; on one machine, though, or the
fonts differ. `beforeAfter` makes `before-after/index.html` of two such
folders, with its pictures beside it. It asks nothing of the network, so the
folder can be zipped, or put on any static server. `out` must be new each run:
`sweep` replaces its own `out/crops`, but these refuse a folder with anything
in it.

The page has what couldn't be drawn on both sides at the top, a new page and
one that's gone among it, then what can't be vouched for, then each page that
changed, the most changed first, cropped to the change. A tap or a swipe flips
it in place; there's a slider, and side by side on a wide screen. Where no
difference was found is a number with the list behind it. How much is the
pixels that differ, against one screen. These don't count, and the page says
so: rows that only moved up or down, a color one level off, and, beside another
change, a single row of the background more or less, which is how a browser
rounds what moved by a part of a pixel. Another such row, as where a line went
from 1 px to 2, is told on the page's card.

Each page's section has the view it shows in `data-screen`, for a tool that
keeps comments: `home, 390 px, light, 100% text`, the same in every report
(without scripts, only the page's name).

**What it doesn't see.** The page is a report for a person to read, not a gate.
"No difference found" means that none of the pictures differs, place by place,
and that there's no doubt about either side. It isn't a promise that the page
is the same. These it can't tell:

- what shows only for a press, a pointer or the focus, unless `open` does it: a
  hover, a tooltip, a `title`, a closed `details`, a menu, an `alert`;
- what a box cuts off with no way to scroll to it, a dialog covers, or a field
  is too short for;
- what shows for less than half a window of scrolling, between two pictures;
- what a page does by itself later on: a socket's news still to come, a timer
  of a minute and a half or more. One that falls due while the page is scrolled
  may do so at another place in each run, a false difference; on a page that
  takes over 5 s to load, one of a minute may;
- what's under something that covers the page within its first minute, as it's
  there in every picture;
- slides that a timer changes, but for the one there; what an SVG animates, but
  for its start;
- in a closed shadow root, a box that scrolls, a bar, or what never stops
  moving: they're only pictured;
- a page that shows the wrong thing at the right address, or an `open` that
  takes both runs to the same wrong one;
- a request that was aborted, as by the page's own `AbortSignal.timeout`;
- what a worker, IndexedDB or a task put off by `scheduler` does by a clock of
  its own, if it comes later than both looks: some 4 s after the page does;
- two runs against one build by mistake.

A canvas that counts its frames, or a clock with seconds, may differ from run
to run with nothing changed: mask it.

**What's looked at.** Each view is one picture of the whole page, to 16,000 px,
then one of the window at every half of its height going down (less where bars
cover more than half, so that nothing is under one each time), across too where
the page is wide, and one more half a window back up from the end, all after
`open` if there's one. What a bar covers in the first, and what shows only in
sight or as the page is scrolled, are in the others. The page's clock stands at
`time` for the first and goes on by 0.6 s at each of these, for what waits for
a scroll to end. What never stops moving is held at its start, at half its way
and at each of its keyframes, a picture for each. Where only the window's
pictures differ, the report shows the pair that differs most and says how far
down it is. Where the whole page's do, the window's aren't compared, so more
may have changed than is outlined; but in the pair shown a bar at the window's
foot is put at the page's, and what it covered is there from the window's. (On
a page only a little taller than the window nothing shows that part clear: it
stays covered, with a doubt.)

**What can't be vouched for.** No difference is said to be found only if both
sides are known to be of the page asked for, whole and finished. Otherwise each
doubt is told beside the view, and its page is counted in the first line, on
the page and in `text`; `doubted` has them. These are doubts:

- something it asked for hadn't come by a picture (after 5 s of waiting as it
  loads, or at any one place), or failed: a call, a script, a style, a font, a
  picture; an error in a script; an element with `aria-busy`; what's still
  moving; a wait that ran out; a check that wasn't made, for whatever reason;
- something that came out another way the second time. Each view is looked at
  twice, 3 s longer the second time, so `open` is done twice too. What the
  server makes up, and what's told only on a first visit, need a `mask` or a
  context that has been there;
- something that showed at first and is in no picture, with nothing in its
  place, such as a message that goes away by itself or at the first scroll;
- a page on which nothing shows, or that grows once its end was reached; a place
  that can't be scrolled to; what's under a bar at the page's top or its end, or
  always; what never stops moving, with more than 8 keyframes, or going by
  further than can be seen between two of them, as a long line does;
- a box, a frame or a row that scrolls, since only what shows of it is in the
  picture: to see the rest, add a page whose `open` scrolls it. So is a page
  over 16,000 px, long or wide, which is cut there;
- something masked on one side only, as when it moved, grew or is gone, or
  elsewhere the second time; a mask only one run had; a page that `open` took
  to another path in each.

A doubt that doesn't matter can be taken, with a reason that's listed on the
page: `accept: [{ doubt: 'still waiting for /listen', reason: 'news as it
comes' }]`. A string is the whole of one doubt, just as a line of `shoot`'s
`text` has it after the view, and never a part of one. A RegExp is tried on
that whole line, its kind too (`failed: /api/me (401)`), so one with an address
alone takes whatever is said of it. A stream or a long poll whose `still
waiting for` line is taken as a string isn't waited for; anything else is, for
up to 5 s. The address is without its query, so taking `/api` lets every call
to it be, whatever it asks for. A picture taken so may be what the page waits
for to be loaded.

Runs with another `time`, `height`, `accept` or browser, or the same folder
twice, are refused.

**What moves by itself.** The page's clock starts some minute (66 s) before
`time`, noon on January 1, 2026, as it loads. It's put on to `time` before the
first picture, its timers going off in their turn for the first 20 s and then
once each, all together, so that every picture has the page at one age, however
long it took to load; `null` leaves it alone. So a clock says the same in each
run, and a message that goes away by itself is gone, but a time written as the
page loads, or what `setInterval` counts, can differ by as long as the server
took. `Math.random` is seeded, animations (CSS and SVG) are held, videos are at
their start and reduced motion is asked for. Lazy pictures are loaded, and the
page is scrolled to its end and back before its picture, but not after `open`.
The clock is the context's, so give `shoot` a context of its own. On a page
whose timers go off all the time, such as a game, those due within a second of
each other may go off together. A page that doesn't answer in 30 s is told as
not drawn.

A view takes about 7 s, and 2 s more for each window's height the page is long,
so some 40 s at 16,000 px. It's mostly waiting, but a run draws its views one
after another, as they share the context's clock.

What the server makes up, what counts as it loads and an animated GIF are for
`mask`, for all pages or one, with a `reason`. It's gray in the pictures, isn't
compared, nor 2 px round it, and is listed on the page. Mask a box that keeps
its size, as what's beside it moves with it. What's `not the same twice in one
run` needs one; to find the rest, shoot one build twice and join the two.

Pictures are WebP, without loss or at quality 80, whichever is smaller, one
pixel to a CSS pixel, with no metadata. They show what the page shows: names,
messages, what's typed in a field.

## Taps

```js
const context = await browser.newContext({ ...devices['Pixel 7'] });
...
const { wrong, text } = await taps(page, {
    target: (n) => n <= 8 ? `#pet-${n - 1} button` : null,
    count: 20,
    key: (el) => el.closest('li').id,
    request: (req, tap) => req.url().endsWith(`/buy/${tap.key}`),
    answered: (tap) => `#${tap.key} button:disabled`,
});
t.check(wrong.length === 0, text);
```

```
8 taps in 8.9 s: 4 answered, 1 late, 1 ignored, 2 covered
  tap 4, ignored: "Buy now!" (pet-3): a click reached it, and no request of its own left in 5000 ms
  tap 5, late: "Buy now!" (pet-4): its request left 1398 ms after the tap
  tap 6, covered: "Buy now!" (pet-5): "Bought pet-1" lay over it at the click
  tap 7, covered: "Buy now!" (pet-6): "Bought pet-1" lay over it at the click
slowest to be sent: 1398 ms (tap 5), 7 ms (tap 8), 5 ms (tap 1)
slowest to be answered: 1567 ms (tap 5), 166 ms (tap 2), 141 ms (tap 3)
covered by #toast "Bought pet-1": taps 6, 7
```

It needs Chromium and a context with `hasTouch`. Before each tap it looks
for the target anew, as a person looks again, and scrolls to it if it's out
of view; the finger comes down `reach` ms later where the target was, and
is lifted `press` ms after that, by the browser's own touch input. `pace`
is from one tap's lift to the next one's touch. All three are a number or
`[least, most]`, and with the same `seed` a run has the same places and
times. `delay` adds that many ms to what the network answers, in place of
any throttling of your own.

- `target`: a selector, a locator, or a function of the tap's number that
  gives one; the first that's visible is tapped. A function's `null` ends
  the run, and a run that taps nothing throws.
- `key(element)`: runs in the page, so it uses nothing from outside itself,
  and tells the target from others like it: its row's id, say. Without one
  they're told apart by their words and attributes.
- `request(req, tap)`: whether a request is that tap's own, `true` or
  `false`. `tap` has the target's `key`, `name` and `selector`, and `n`. One
  that doesn't look at `tap` would take the page's own traffic for a tap's,
  so it leaves a tap `unclear`, but for the only tap a page has had, with
  `answered`, where no such request left before the click.
- `answered(tap)`: what shows on the page once that tap is answered: a CSS
  selector, `{ selector, text }` where only the words tell, or `{ gone,
  still }`, what's gone and what still shows, since on a blank page
  everything is gone. It's read in the page as the click comes, which a
  locator can't be. Name what that tap changes, not a message that any
  would show.

A tap is fine only if everything given to tell by agrees, wasn't there
before the click, and couldn't be another tap's. Give both `request` and
`answered`: with only one, a page that says "Sold" and isn't, or sends and
never says, passes. An answer is looked at again 250 ms after the request is
over, so one that's taken back is not an answer; the next finger waits for
that look, so a tap can come up to 0.3 s later than its `pace`. A tap in
an earlier run on the same page counts as another tap.

| Outcome | |
|---|---|
| `answered` | a click reached it, its request left within `late` ms (1000) and was answered whole, under 400, and the page showed the answer after the click, and kept it |
| `sent` | the same without `answered`: its request was answered whole, under 400, by the address it was sent to |
| `late` | as those two, but its request left later than that |
| `unanswered` | its request left, and it failed, or no whole answer or none on the page came in `wait` ms (20000) |
| `ignored` | a click reached it, and no request of its own or no answer came of it |
| `swallowed` | the finger was on it, and no click came, or it was drawn anew under the finger and nothing came of it |
| `covered` | the finger or the click met something that lay over it, or another control in it |
| `moved` | they met something else, since it had moved, gone, or become another thing |
| `missing` | there was nothing to aim at, so no tap was made |
| `unclear` | it can't be told; `why` says why |

`wrong` is every tap but the `answered` and `sent`, with the `unclear`, so a
doubt fails a check too. Each tap has its `outcome` and `why`; `look`,
`down`, `up` and `click`, with what was under the finger at each, what had
become of the target and how far it had moved; its `requests`, with how long
after the lift each left; and `answeredMs`. `counts`, `covers` and `text`
sum them up. No name is what's typed in a field, and a request's address is
without its query; `key` is what you make it.

**What it can't tell.** A request or an answer that another tap could have
caused is said to be neither's: going by their order would give a lost tap
the next one's. So of two taps on one thing on a page, or on two that look
the same where neither a `key` nor what you gave tells them apart, the
second is `unclear`, and so is the first if its evidence came after the
second. Two answers are one if one message shows both, as "Bought pet-10"
does "Bought pet-1". Runs with different `key` functions can't be told
apart; a new page forgets them all.

These are `unclear` too: a click that arrives with neither `request` nor
`answered` given; a target whose words changed under the finger; a page that
sends or shows something before the click, as the finger comes down or, on
`pointerup` or `touchend`, as it's lifted (one that then keeps the click back
and clicks for itself, as FastClick did, comes out `swallowed` where
`answered` is all there is); a page that was left before the tap was settled;
and what a service worker answered, which may never have been sent
(`serviceWorkers: 'block'` in the context keeps them out).

A request counts only if it's known to have left after the click. The browser
times both, on one clock and to the microsecond, so one sent on `mouseup`,
just before the click, isn't taken for the click's, and Playwright's
`page.clock` changes nothing. A new document, from a link, a form or
`location`, is asked for before the browser times it, so what counts is
whether the page asked before the click. On a page that has a
`console.timeStamp` of its own the click's time isn't known, and every tap
whose `request` was sent is `unclear`: go by `answered` alone. So is one on a
page that sends from a click listener of its own on the window, for the
capture phase, added before `taps()` began: that runs before the click is
timed. A request counts for a fine only once its reply's own times prove
which of the browser's it was. When a worker's request left isn't known, nor
when one from a frame that has a process of its own did, so a tap that sends
only from those is always `unclear` with a `request`.

What it doesn't notice:

- a page that by itself sends the very request or shows the very answer asked
  for just after the click, or whose own traffic, which a `request` that
  doesn't look at `tap` would take, first leaves then;
- what a page starts before the click, as on `pointerup` or `touchend`, and
  that leaves after it: by a timer, an `await`, a lazy image, a style's
  background, a meta refresh, or a message to a frame or a worker;
- an answer that's taken back after the second look, or that blinks between
  two; or one that's drawn out of view or under something;
- a tap that does what it's for and another's work too;
- with no `request`, a page that shows an answer and is wrong, or sends more
  than 250 ms after it, and takes it back;
- without a `key`, one element used again for another row with the same words.

It doesn't see a web socket's messages or a new tab, looks for an answer in
the document and in the shadow roots of its targets, and refuses a target in
an iframe. It has one finger, and waits for a page that's busy before it
looks for the next target. A page that doesn't answer for `wait` ms, or
crashes, ends the run, with a note, and that tap is `unclear`, or if its
click had come, `ignored` or `unanswered`.

What Chromium does with a page that changes under a finger, Safari may not:
here a click goes to what's under the finger as it's lifted, even if it
wasn't there when it came down. Chromium also holds a page's timers back as
a finger comes down, so a redraw often lands between the lift and the
click: see `click`, not only `up`.

**What it costs the page.** Four passive listeners on the window, for pointer
events and clicks, which prevent, stop and delay nothing, and are taken out
at the end; nothing is added to the document or the window. On a page of
3,000 elements each took about 0.1 ms. The look before a tap reads the words
of everything of the target's kind: about 1 ms with a `key`, and up to about
12 ms without one on a page with thousands of buttons. While
taps wait for an answer, the page is asked for all of theirs every 50 ms,
which is also how exact `answeredMs` is. A page could notice only by having
replaced `addEventListener` or `console.timeStamp`.

`npm install --save-dev shotbox`. Its `package.json` is at the top of the
repository, since npm installs from the top of a git repository and
nowhere else, so `"shotbox": "github:mishan/shotbox"` in `devDependencies`
works too, or `"file:../shotbox"` for a checkout beside yours.

## Flows

A flow file names a feature's screens, what leads from each to the next,
and where people come in. `shotbox-flows` checks it against folders of
pictures, so it can't drift from them unnoticed:

```
shotbox-flows signup.yaml --shots shots --shots mockup=design/signup --check
shotbox-flows signup.yaml --shots shots --out flows-out/signup
```

It prints a count and then a finding a line, `file:line:column: code:
message`, with the picture's path first where it's about a picture, and exits 0, 1 on any error, or 2 where it couldn't check. With
`--draft`, screens still without their pictures are warnings. `checkFlow`
(also `shotbox/flows`) is the same in Node, and needs no browser. It reads YAML with the `yaml` package, so a
checkout used as `"file:../shotbox"` needs `npm ci` of its own for it.

With `--out`, or as `flows(browser, flow, { shots, out, version, date })`,
it also writes a page: a diagram, and a card for every screen with its
picture, its ways out and in, and links to its other views. At 1100 px and
wider the diagram shows every screen, the cards are a grid with the phone's
and the wide picture side by side, and the page opens on its Canvas tab: the
screens' pictures on a surface to pan and zoom, opened where people begin,
where a click or Tab selects a screen and a second click or Enter opens it. `out` gets `index.html`,
`flow-pictures/` and `flow-thumbs/` (WebP, made by the browser), each replaced, and nothing else there is
touched: an `index.html` flows didn't write is refused. One run at a time may
write an `out`. The folder can be zipped or served as it is, and the page
needs a script only for the canvas. A run that fails while reading or writing leaves no page; one
refused before that, or that can't start Chromium, leaves the last one, so go
by the exit status. Each screen's card, and its box where the diagram draws it
alone, has `data-screen="<id>"`, the same in every run, for whatever files
notes by screen. The command launches the Chromium of the Playwright in the
folder it's run in, which measures the diagram's text.

The format, every check and how pictures are found by name are in the
design, [flows-design.md](flows-design.md), sections 4, 6 and 8. A
`--shots` folder either has a `views.json`, a list of each view's page,
width, theme, text size and file, or is a hand-made one with pictures named
`<screen>-<width>-<light|dark>[-text<percent>].png` (or `.webp`, `.jpg`).
