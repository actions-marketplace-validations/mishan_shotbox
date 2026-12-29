# Flow documents: design

Status: design. Tier: service (a library others use; no money, accounts or
player data; screenshots are of made-up data). Tracked in
mishan/shotbox#403. Slices 3 to 5 of section 14 (the flow file with its
checks, the layout with its drawing, and the document with `flows()`) are
built; the rest isn't. The document has no `thumbs/` yet: cards show the
pictures themselves, cut to their viewport's shape by CSS, until
`smaller()` can scale and crop (slice 1).

**Decided** (not open):
- It is built in shotbox, as its own module with no dependency on sealed
  sessions, sharing the before-and-after page's shell, picture handling and
  variant naming, so it could be split out later (section 3).
- Besides the phone document: an expanded desktop view, and a canvas that
  stitches the real screenshots together (section 7).
- A later slice, not the first: the flow file drives capture itself (open,
  follow each arrow, shoot each screen) (section 14, "Later").

## 1. Frame

**Problem.** A change with several screens reaches the design gate as a
pile of pictures. Seeing how the screens connect takes a hand-made page
(summary, flow diagram, a card per screen with its ways out, a canvas of
the screenshots, open questions), and a page made by a one-off script
drifts: putting one into a checked format can find screens no arrow reaches
and pictures named for screens that don't exist.

**Success.**
- One flow file per feature, written by a person, plus folders of
  screenshots, makes the page with one command.
- It fails loudly rather than drifting: an unknown target, an unreachable
  screen, a screen without its pictures, or a picture no screen uses stops it.
- The output works offline (a zip, `file://`, any static server), with
  three views (section 7): the phone document, the expanded desktop
  document, and a canvas of the real screenshots with labeled arrows.
- It sits beside before-and-after (shotbox PR #404): it reads the same
  `shoot()` folders and links to that page for the screens a change touched.
- A project's process can make it part of the design gate and of each PR
  that changes the ways between screens.

**Out of scope (v1).** The flow file driving capture, and a diff of the
flow file between two versions (both under "Later"); non-browser programs;
editing the flow in the page.

**Effort.** Service tier: all stages. Hardening: a property test on layout
and checks (fast-check), the invariant checks in section 12, an axe and
layout pass on the pages. No extras proposed: no model (no concurrency or
stored state), no mutation testing, no second reviewer.

## 2. Choices

- **Where a page is kept.** The output is a self-contained folder, shown or
  zipped by the project; nothing here hosts it.
- **When a flow document is required.** A change with more than one screen a
  person moves between, or that adds, removes or reroutes a way from one
  screen to another, at any tier. Not for a restyle whose paths don't change;
  before-and-after covers that.

## 3. Shape, the module boundary, and where each piece lives

```
shotbox (generic core, npm package)               a project (thin adapter)
  node/flows/model.mjs   parse, schema              docs/flows/<feature>.yaml
  node/flows/check.mjs   graph and picture checks   docs/flows/<feature>-mockup/  (hand-made pictures, if any)
  node/flows/shots.mjs   find pictures, variants    e2e/flows/<feature>.ts        (screen -> how to reach it)
  node/flows/layout.mjs  dagre -> coordinates       e2e/flows.spec.ts             (shoot(), beforeAfter(), flows())
  node/flows/doc.mjs     the document views         scripts/flows-check.ts        (no browser; in the lint step)
  node/flows/canvas.mjs  the canvas view
  node/flows.mjs         checkFlow(), flows()
  node/flows-cli.mjs     bin: shotbox-flows
shared with before-after (moved out of it in slice 1):
  node/page-kit.mjs      esc, base style, CSP builder, out-folder sequence
  node/variants.mjs      a view's key and names: (page, width, theme, textSize)
  node/compare-page.mjs  smaller(): WebP encoding, gaining scale and crop
```

**The boundary, so it can be split out later.** `node/flows/` imports only
from itself, `page-kit.mjs`, `variants.mjs`, `compare-page.mjs` (for
`smaller()`), its two libraries, and Node. It doesn't import `shoot()`: it
reads `shoot()`'s output, `views.json`, as data. It never imports
`sealed.mjs`, `launch.mjs`, the Python package or anything that starts a
session; the `Browser` it uses to measure and encode is the caller's plain
Playwright one. A test walks the import graph from `flows.mjs` and fails on
any module outside that list (section 12). Splitting it out then means
moving `node/flows/` and the three shared files into a package that
shotbox depends on.

**Node, not the Python CLI.** before-and-after is in the Node package and
the pictures come from `shoot()` (Playwright). A Python `shotbox flows`
would only shell out to Node. The command is a bin in the npm package,
`shotbox-flows`, as `shotbox-serve` is.

**State.** None that programs change: the flow file is edited by people
and read by programs; pictures are written once per run; flows replaces
only its own entries in the output folder. No database is needed.

**Dependencies.** The npm package has none today. flows adds two plain
`dependencies`, small and permissive: `@dagrejs/dagre` (MIT, layout,
section 7.4) and `yaml` (ISC, eemeli/yaml: line and column for every node,
YAML 1.2 core schema so `no` and `on` stay strings). Pan and zoom are the
page's own ~50 lines, not a library; text is measured in the Chromium
flows is given.

## 4. The flow file

YAML. Every key is listed here; any other key is an error (typos fail), and
so is an alias.

```yaml
title: string                       # required
about: text                         # optional; paragraphs, [[id]] links
pictures:
  phone: {width, theme, textSize}   # card thumbnail on phones; default {390, light, 100}
  wide:  {width, theme, textSize}   # second picture in a desktop card; default {1280, light, 100}
  expect: {widths: [..], themes: [..], textSizes: [..]}   # every screen must have all; default: phone's alone
sources:                            # optional: how a hand-made folder's names map to screens
  <label>: {strip: prefix, rename: {their-name: screen-name, ...}}
start:                              # required, at least one: where people come in
  - {to: id, say: text}
overview: [screen-id, ...]          # optional: screens drawn alone in the phone diagram
groups:                             # required; every screen is in exactly one group, by nesting
  - id: group-id
    title: string
    about: text                     # optional
    tone: good | problem            # optional default for its screens
    go: [arrow, ...]                # optional: ways out every screen in the group has
    screens:
      - id: screen-id               # [a-z0-9-]+, unique across screens and groups
        title: string
        about: text                 # optional
        tone: good | problem        # optional
        shot: name                  # optional: picture name if not the id ([a-z0-9-]+)
        source: label               # optional: take its pictures from this source first
        widths: [..]                # optional: narrows expect.widths (a phone-only screen)
        noShot: text                # optional: no picture, and why; listed on the page
        end: text                   # optional: no way out on purpose, and why
        unreached: text             # optional: nothing leads to it on purpose, and why
        go: [arrow, ...]            # its ways out, in the order people meet them
questions: [text, ...]              # optional; open questions, [[id]] links

arrow:
  to: screen-id | group-id          # a group: "to one of these" (the help pages)
  say: text                         # what the person does, or what the system answers
  by: user | system | other         # default user; other = another person (a moderator)
  short: text                       # optional label in diagrams; else say, cut at 40 characters
  inferred: true                    # nobody has seen it happen; marked "(inferred)"
  diagram: false                    # left out of diagrams (still on the cards)
```

Text is plain, escaped on output: blank lines make paragraphs, `[[id]]`
links to a screen or group and is checked. Links go in `about`, `say`,
`noShot`, `end`, `unreached` and `questions`; a `title` or `short` takes none. No
Markdown, no outside links. `title`, `say`, `end`, `noShot` and `unreached`
may not be blank.

The format leaves room for the later capture slice: `start` and `go`
entries will gain an optional `do:` and screens a `heading:`; until then
both are unknown keys and errors, so nobody writes half of it.

**Worked example** (excerpt; `test/fixtures/flows/library.yaml` is a whole
flow that uses every key):

```yaml
title: "Holds: flows and screens"
pictures:
  phone: {width: 390, theme: light, textSize: 100}
  wide: {width: 1280, theme: light, textSize: 100}
  expect: {widths: [390, 1280], themes: [light, dark]}
sources:
  mockup: {strip: "m-", rename: {signin: signed-out, pick: branch}}
start:
  - {to: signed-out, say: Open the catalog}
overview: [search, book, waiting]
groups:
  - id: help
    title: Help
    go:
      - {to: search, say: Back to searching}
    screens:
      - id: help-phone
        title: Holds from a phone
        widths: [390]
  - id: holding
    title: Placing a hold
    screens:
      - id: waiting
        title: Waiting for a librarian
        go:
          - {to: ready, by: other, say: The librarian approves it}
          - {to: refused, by: other, say: The librarian turns it down, inferred: true}
      - id: ready
        title: Ready to collect
        end: The reader collects it
questions:
  - Should [[refused]] offer a waiting list?
```

## 5. Format decisions

- A link to a whole section ("see the guides") is an arrow to a group.
- A way out every screen of a section shares is the group's `go`.
- Two states whose words differ are two screens, with `noShot` until both are
  captured: one picture standing for two states is the one drift no check can
  see.
- A screen with no button has an `end:` reason rather than a made-up arrow.
- Words that exist and never come up get an `unreached:` reason, likewise.

## 6. Checks

Every finding has a code, a place (`file:line:column` of the YAML node, or
the picture's path) and one sentence. Errors fail; warnings are printed and
listed on the page.

**What "uses" means.** A screen uses every picture of its name (after
`shot`, `strip` and `rename`), at every width, theme and text size found.
The sizes `expect` names are required; others found are shown as variants
(the mockup's 200% text). A picture at a width the screen excludes with
`widths` is unwanted.

| Code | Kind | Rule |
|---|---|---|
| `schema` | error | unknown key, missing required key, wrong type (an id `404` read as a number), id not `[a-z0-9-]+`, blank text, a link where none goes, a width, theme or text size listed twice, a screen's width that `expect` doesn't have, `expect` without the phone picture's width or theme, YAML the parser refuses or warns of, or nested too deeply. When there is one, nothing else is checked |
| `duplicate-id` | error | an id used twice across screens and groups |
| `unknown-target` | error | an arrow, a `start` entry, an `overview` entry, a `rename` target, a screen's `source` or an `[[id]]` names nothing |
| `unreachable` | error | a screen not reached from `start` and without `unreached`, or one with `unreached` that an arrow or a `start` entry leads to; an arrow to a group reaches all its screens |
| `dead-end` | error | a screen with no way out (its own or its group's) and no `end`, or one with both; an arrow that only leads back to the screen is no way out |
| `no-shot` | error | a screen without any picture of its name, and no `noShot`; a warning with `--draft` |
| `missing-variant` | error | a screen without one of `expect`'s width x theme x text size, as narrowed by its `widths`; a warning with `--draft` |
| `stale-no-shot` | error | a screen with `noShot` and a picture |
| `bad-shot-file` | error | in a folder, a picture that isn't a file inside it: no file named or found, an absolute path, a `..`, a directory, or a link that leads outside |
| `unused-shot` | error | a picture whose name no screen uses |
| `unused-mapping` | warning | a `sources` label no `--shots` has, a `rename` no file uses, or `strip` or `rename` for a folder with `views.json` |
| `unwanted-variant` | warning | a picture at a width its screen excludes |
| `unknown-shot-name` | error | a hand-made file whose name doesn't parse (section 8) |
| `shot-failed` | error | `shoot()` recorded `failed` for a view a screen uses |
| `shot-doubt` | warning | `shoot()` recorded a doubt for a used view; shown on its card |
| `shot-conflict` | error | a `shot` equal to another screen's id or picture name, or two sources with one name at one size and no `source` to choose |
| `empty-group` | error | a group with no screens |
| `dense` | warning | the phone diagram has over 30 boxes |
| `heavy-thumbs` | warning | the thumbnails weigh over 8 MB; names the biggest. From `flows()`, which makes them, not the check |

Arrows to a screen itself or to its own group are allowed and listed on its
card, not drawn. One to its own group is a way out if the group has another
screen.

Checks are pure functions of the parsed flow and a list of pictures (name,
width, theme, text size, failed, doubts), so `checkFlow()` needs no browser
and runs in milliseconds; a project's lint can feed it the names its
capture script would produce (section 13).

## 7. The output: three views on one page

One folder: `index.html`, `flow-pictures/`, `flow-thumbs/`. The page has two tabs, **Document** and **Canvas**. The document is plain
HTML and works without script; the Canvas tab needs script and is hidden
without it. A CSP built by the shared page shell, as before-and-after's is
(`default-src 'none'`, style and script pinned by hash, `img-src 'self'
file:`), keeps it to its own files.

### 7.1 Document on a phone (under 1100 px)

Title and `about`; the **overview diagram**; a contents
line of groups; one section per group, one card per screen in flow order;
the questions.

A card and, in a diagram, a screen's box carry `data-screen="<id>"`, which
stays the same from run to run. The page's header lists the check's warnings.

The overview draws every group as one box, except screens listed in
`overview`, which break out and are drawn alone. A group all of whose
screens break out is drawn only if an arrow names it. Arrows run between
boxes: those from one box to another, of one `by` and alike in `inferred`,
are one line, which says each of their labels (past three, two and "+ N
more"). Arrows inside one box aren't drawn. Boxes link to their group's
section or screen's card.

Not every one is a line. An arrow that goes back up, or into a box with
more than six arrows in, is a **stub**: a tag at the foot of the box it
leaves, "to <target>: <labels>", which links to the target. Lines then only
go down, and can be followed. The canvas views have the same stubs. A box
says under its title how many arrows reach it as stubs: "11 ways in", or
"+3 ways in" where lines arrive too. A box where people come in has a
heavier border.

A card: the `phone` thumbnail from `flow-thumbs/` (`loading="lazy"`; tap for
the full picture), title, `about`, "Shown on phones only" when `widths`
excludes the wide width, its ways out as "say -> target" links, **"Comes
from"** (incoming arrows, folded after five), variant links (Dark, Wide,
Wide dark, 200% text, with the source's label when not the first), `end` or
`noShot` reasons, doubts from `shoot()`, and with before-after a "changed"
mark and link (section 9).

Dashed lines are `by: other`; italic labels are `by: system`; `inferred`
arrows are dotted and say "(inferred)". The legend lists only kinds used.

### 7.2 Document on a desktop (1100 px and wider)

The same page, by media query, no script:
- the **expanded diagram** replaces the overview: each group is a labeled
  cluster with its screens in a grid inside it, as on the
  canvas. Arrows run between clusters, merged as in 7.1, except that a
  screen in `overview` is drawn with its own arrows. Boxes link to cards.
  It's drawn at natural size in a scroller as wide as the window.
- cards sit in a **grid** (`repeat(auto-fill, minmax(560px, 1fr))`), each
  showing the `wide` and `phone` thumbnails side by side, then the text. A
  phone-only screen shows one picture; so does a desktop-only one.

Cards use `flow-thumbs/` with `loading="lazy"`, so a phone never fetches the
wide pictures the media query hides, and nobody fetches a full picture
until it's opened.

### 7.3 Canvas

The screenshots themselves as nodes on a surface to pan and zoom, groups
as clusters with their screens in a grid, labeled arrows between clusters
(and from `overview` screens), merged as above. It's what opens at 1100 px
and wider, unless the address names a card (`#id`) or the tab was left on
the document. Its view is a `main` with the flow's title as its `h1`.
- **It opens where people begin**, at 0.7 of natural size, so that titles
  and labels can be read: the screens `start` names if they can all be seen
  at once, else the first of them. A flow that fits whole at that size is
  fitted. **Fit** (and `0`) shows everything.
- Wheel and trackpad pinch zoom (a step is capped, so a mouse's wheel with
  Ctrl doesn't leap), touch pinch and two-finger pan, `+`/`-` buttons; drag
  to pan; keys: arrows pan, `+`/`-` zoom. A resize or rotation keeps what
  was in the middle there.
- **Phone / desktop toggle**: nodes show the `phone` or `wide` thumbnail.
  Each has its own layout, computed at build time since sizes differ; the
  toggle shows the other layer as it opens. Opens on phone pictures under
  1100 px. A screen with one of the two shows that one on both.
- **Select a screen** with a click or tap: it's highlighted and what has
  nothing to do with it dims, and **nothing moves**. Tab, a stub and a way
  out in the dialog also bring it to the middle, at the zoom as it is, since
  it may be out of sight. Lines run between boxes, so a screen in a group
  keeps its group's lines, with the boxes at their ends and the screens its
  card names. A click on nothing clears it.
- **Open** (a second click or tap on the selected screen, Enter, or the
  "Open" button, which is always there and disabled with nothing selected)
  shows the full picture in a `<dialog>` with a link to its card, its ways
  out (each closes the dialog, selects that screen and puts the focus on
  it) and its variants; Esc closes.
- Tab goes through the screens in the flow's order; group boxes and stubs
  are clicked, not tabbed to.
- Seen small, lines keep their width on the screen and labels are heavier.
  Labels still shrink with the drawing: at a large flow's fit they're read
  by zooming.
- Each tab is kept in the history entry, so Back and a reload return to it;
  a link to a card (`#id`) shows the document there. Print gives the
  document.
- With before-after, changed screens carry a badge.

One SVG a layer: clusters are `<rect>` and a title, nodes `<a
data-screen><image href="flow-thumbs/...">` with a caption, arrows `<path>`
with a `<text>` label; pan and zoom transform one `<g>`, with a little code
of its own (wheel, `ctrlKey` trackpad pinch, pointer drag, two-pointer
pinch, fit, center on a node). The dialog reads what it shows from the
screen's card. The script is `canvas.mjs`'s, inline and pinned by hash.

**On phones** the Document tab is the default; the Canvas tab says "best
on a wide screen" but works: phone pictures, fitted, touch pan and pinch,
the dialog showing the full picture at screen width.

**Many large pictures.** Nodes never load full pictures, and a layer's
thumbnails are asked for when it's first seen. Each view a card shows gets
one thumbnail at build time, cropped from the top to its viewport's shape
(width by the `height` `views.json` records, 900 by default; a hand-made
picture by its own width at 16:9 for wide, 9:19.5 for phone), no wider than
440 px for a phone's and 840 px for a wide one, twice what a node draws it
at, as WebP. `thumbs.mjs` encodes them in the browser flows is given, until
the shared encoder (`smaller()`, slice 1) takes scale and crop. A flow of 67
screens at two widths made 120 thumbnails of 3 MB. Over 8 MB warns, naming
the biggest.

### 7.4 Layout: dagre

Four layouts per run, at build time: overview, expanded, canvas-phone,
canvas-wide. The page gets coordinates and draws static SVG, so the
document needs no script.

The model that makes a large flow
readable: **a cluster is one node to the layout**, sized to hold its
screens in a grid (columns chosen to keep it near square); arrows attach to
clusters, or to screens listed in `overview`, and merge as in 7.1. Such a flow then lays out its groups and broken-out screens
rather than every screen and arrow. Only the grid inside a cluster is ours (rows and columns
of equal cells: a few lines, not a layout engine).

**`@dagrejs/dagre`** (MIT, the maintained fork) for the graph of clusters
and broken-out screens: layered, top to bottom, edge labels and long arrows
as dummy nodes, so room is kept for both, deterministic for the same input
order. It was tried on this model on a flow of that size.

What it doesn't do, and `layout.mjs` does:
- *Put the start at the top.* It can't be told where people come in, and
  with many arrows back the start can end up in the middle or at the
  bottom. Boxes are ordered by their fewest arrows from `start`, which also
  says which arrows go back up. A box left with no line into it is held
  under what leads to it by an edge that isn't drawn.
- *Route lines.* Its points, joined, cut the corners of boxes. A line runs
  straight through each row of boxes or labels at dagre's x for it, which
  takes it through its own label and past the others, and slants only between
  rows. The ends at one box are spread along its edge.
- *Keep lines apart.* Nothing does: many arrows into one box run close
  together and cross. Merging and stubs are what keep their number down.

Considered:
- **elkjs** (EPL-2.0 OR GPL-3.0-or-later, per its package.json): better
  edge-label placement, model order kept across edits, and real compound
  nodes with edges across cluster borders. Under the cluster-as-node model
  the compound support isn't needed, and it is 8 MB unpacked against
  dagre's 1.4 MB. It's the fallback if dagre's labels prove poor: the
  layout module returns plain coordinates, so it swaps in one file.
- **Graphviz** (`@hpcc-js/wasm-graphviz`): wants to draw the SVG itself;
  links, CSS variables for dark mode, dimming and picture nodes would mean
  post-processing.
- **Mermaid**: needs a DOM, lays out with dagre or ELK anyway, little
  control over links and picture nodes.

**Text sizes.** Labels and captions are measured with `measureText` in the
Chromium flows is given, with the page's font stack; lines wrap at a fixed
width. Each label line also gets `textLength` with
`lengthAdjust="spacingAndGlyphs"` as a guard, so a reader's wider font
squeezes rather than overflows. A label has a background, so a line passing
under it doesn't strike it out. A thumbnail is cut from the top to its
viewport's shape, and a phone's picture on a wide card stays as wide as a
phone's card. Output is byte-identical for the same
inputs on the same machine and browser, the promise before-and-after makes.

**Readability on a phone.** The overview's `viewBox` scales to the screen
width down to where text would be under 11 px, then keeps that size and
scrolls sideways in its own scroller (`dense` warns first).

## 8. Finding pictures and variants

**Shared variant naming.** `node/variants.mjs` (slice 1) owns a view's key,
(page, width, theme, text size), and its names: the label people read
(`nameOf`, today in `shoot.mjs`: "ready at 390 px, light, 100% text"), the
short label on a page (`at()`, today in `before-after-html.mjs`), and the
file form `<name>-<width>-<theme>[-text<percent>]`, formatted and parsed.
`shoot()`, `beforeAfter` and flows all use it, so a variant is named one
way everywhere: in `text`, on both pages, in thumbnail file names, and in
hand-made packs.

A **source** is a folder with a label: `--shots DIR` (label `built`) or
`--shots LABEL=DIR`, repeatable; the first is the default. A screen's
pictures are looked up by its `shot` name (default: its id), in its
`source` first, then the others; a variant from another source is shown
with that source's label ("200% text (mockup)").

Two kinds of folder, told apart by `views.json`:
1. **A `shoot()` folder** (preferred): `views.json` lists each view's page
   name, width, theme, text size, height, file, `failed` and `doubts`. The
   page name is the picture name.
2. **A hand-made folder** (a designer's image pack, mockups): names parsed
   in the shared file form, from the right, so a name may hold digits and
   dashes (`hold-390-light-1280-dark.png` is `hold-390-light`, 1280,
   dark), with `.png`, `.webp` or `.jpg`. Then the flow file's
   `sources.<label>` applies: `strip` a prefix, then `rename`. A file that
   still doesn't parse is `unknown-shot-name`; a pack whose names carry no
   width or theme is renamed into this form once, by hand, when it's added
   (the rename is the review of what each picture is).

A card's thumbnail is `pictures.phone`, the desktop card's second is
`pictures.wide`; a screen with neither width (desktop-only) uses the first
width it expects.

## 9. With before-and-after

Both read `shoot()` folders, so one capture serves both. For a PR: shoot
main's build and the branch's on one machine (`beforeAfter` refuses runs
whose settings differ: time, height, browser version, accepted doubts; the
machine is on the caller), run `beforeAfter`, then `flows` with
`beforeAfter:` pointing at its folder.

Folder layout, fixed so relative links work in a zip:
```
flows-out/<feature>/
  before/        shoot() of main (only for a PR)
  shots/         shoot() of this build
  before-after/  beforeAfter(before, shots)
  doc/           flows(): index.html, flow-pictures/, flow-thumbs/
```
flows deletes only its own entries in `out` (index.html, flow-pictures/,
flow-thumbs/), refuses an index.html it didn't write, and refuses an `out` that
is, holds, or sits inside a source or the before-after folder, or a flow
file under what it replaces. One run at a time may write an `out`.

Changes to before-after (slice 2):
- `beforeAfter` also writes `report.json`: for each page name, the view
  keys under `changed`, `same`, `missing` and `doubted` (they overlap: a
  changed view can be doubted), a derived `changed: true|false`, and its
  anchor, or `null` for a page with no section.
- page sections get name-based ids, `page-<slug>` (lowercase, other
  characters to `-`, a counter on a clash), so a link survives a reorder.
  Only changed pages have sections; for missing or doubted-only pages,
  flows links the top of the page and says why.

flows with `beforeAfter`: changed screens get a mark on their box, node and
card, and the card links `../before-after/index.html#page-<slug>`; the
summary counts changed, new and gone screens.

**Shared with before-after** (moved in slice 1, no change in behavior):
`page-kit.mjs` takes `esc`, the base style (colors, dark mode, focus ring,
44 px targets), the CSP builder and the output sequence (remove the page
first, write pictures, write the page last) out of `before-after-html.mjs`
and `before-after.mjs`; `variants.mjs` takes `nameOf` and `at()`;
`smaller()` stays in `compare-page.mjs` and gains scale and crop.

Also in slice 1, for phone-only screens: `ShootPage` gains optional
`widths` (and `themes`), narrowing the run's for that page. Today `views()`
in `visit.mjs` crosses every page with every width, so a phone-only screen
would be shot at 1280 too.

## 10. API and CLI

```ts
interface FlowFinding { code: string; level: 'error' | 'warning'; where: string | null; message: string }
interface FlowPicture { name: string; width: number; theme: 'light' | 'dark'; textSize: number; failed?: string | null; doubts?: string[] }

interface FlowCheckOptions {
  /** Folders, or for a check without files, the pictures a run would make. */
  shots: string | ({ label: string; dir: string } | { label: string; pictures: FlowPicture[] })[];
  draft?: boolean;
}
interface FlowCheck { errors: FlowFinding[]; warnings: FlowFinding[]; screens: number; arrows: number; text: string }
function checkFlow (flow: string | object, options: FlowCheckOptions): Promise<FlowCheck>;

interface FlowsOptions extends FlowCheckOptions {
  out: string;
  beforeAfter?: string;      // a folder beforeAfter() wrote
  version?: string;          // in the header: branch, commit
  date?: string;
}
interface Flows extends FlowCheck { index: string | null; bytes: number; ms: number }
/** Writes no page, and removes an earlier one, if there is any error. */
function flows (browser: Browser, flow: string | object, options: FlowsOptions): Promise<Flows>;
```

Exported as `shotbox/flows` (its own entry in `package.json` `exports`, as
`shotbox/before-after` is) and from the index. `flows` takes a Playwright
`Browser`, as `beforeAfter` does, to measure text and encode pictures.
Usage errors (no `out`, a bad `out`) throw before anything is removed.

```
shotbox-flows FLOW.yaml --shots [LABEL=]DIR ... --out DIR
              [--before-after DIR] [--draft] [--version TEXT] [--date TEXT]
shotbox-flows FLOW.yaml --shots [LABEL=]DIR ... --check [--draft]
```
Prints `text`: a summary, then one line per finding,
`file:line:col: code: message`. Exit 0 when clean (warnings allowed), 1 on
any error, 2 on usage or I/O. The CLI launches Chromium through the
caller's Playwright and says how to install it if it can't.

## 11. Failure modes

| What | What happens |
|---|---|
| Any error | No page written; an earlier `index.html` in `out` is removed first, so no stale page survives |
| Crash mid-write | The page is written last; a folder without it is visibly unfinished |
| `out` is, holds or is inside a source | Refused before anything is removed |
| One picture standing for two states, or a stale picture under the right name | Not detectable by name; the PR rule regenerates from the e2e pages, and before-after shows what changed |
| A view failed or doubted in `shoot()` | `shot-failed` error; a doubt is shown on its card and counted |
| Reader's font wider than the build's | `textLength` squeezes the line to its laid-out width |
| Big flow | Clusters keep the layout graph small; `dense` warns for the phone diagram; thumbnails keep the canvas light |
| Thumbnails too heavy | Over 8 MB warns, naming the biggest screens |
| YAML type surprises | 1.2 core schema; ids must be strings; `404` is a `schema` error at its line |
| Hostile text in the flow file | Every field escaped; no Markdown or outside links; CSP blocks any script but the page's own |
| Two sources hold one name at one size | `shot-conflict` unless the screen's `source` chooses |
| `file://` in a browser that blocks local pictures | CSP allows `file:` as before-after's does; any static server works |
| A later change makes flows import a session module | The import-boundary test fails |

## 12. Test plan

shotbox uses Node's test runner (`test/*.test.mjs` from `test/run.sh`);
browser tests run Chromium headless through Playwright, as the
before-after tests do. Fixtures: a small hand-made flow (6 screens, 2
groups) and a larger made-up one, with empty files or tiny generated PNGs
under its names.

**Checks, table-driven.** One row per code: a fixture breaking exactly
that rule, the expected code and `file:line:col`. Each row is seen failing
by deleting that check's branch on purpose (restored from a copy) and
watching only that row go red. `--draft` rows: exactly `no-shot` and
`missing-variant` become warnings, nothing else does. Valid fixtures give
no finding.

**Invariants, over every element rather than chosen cases:**
- *Every removal is told*: in the larger fixture, remove each screen in
  turn, each picture `expect` requires in turn, and retarget each arrow to
  a fresh id; every run gives an error naming the element. A stray picture
  under any name not used gives `unused-shot`.
- *A failed run writes nothing*: for every error row, `flows()` leaves `out`
  with no `index.html`, also when an earlier run wrote one; and a bad `out`
  (a source, inside one, holding one) leaves every folder as it was.
- *Same input, same bytes*: two runs give identical output, and so does a
  run where the folder listing is reversed; `shots.mjs` takes its
  `readdir` as a parameter, which the test passes reversed.
- *Every link lands*: every `href="#x"` has an element `x`, every
  `src`/`href` into the folder exists, every box and node leads to its card
  or picture; checked in Chromium from the DOM.
- *Layout geometry* (fast-check, 100 runs, flows up to 60 screens, 8
  groups, 150 arrows, plus the fixtures; under a minute): no two boxes overlap;
  every cluster holds its screens; every arrow starts on its source's
  border, ends on its target's, shares neither end, goes through no box, runs
  under no other arrow's label and comes to its own;
  no label is over a box or another label; every line goes down, and no box
  has more than six in; stubs stay inside their box, over nothing; everything
  lies inside the SVG; lines and stubs together are the flow's arrows, each
  once.
- *Text fits*: pages rendered with the default font and a forced wide one
  (DejaVu Sans); every label's box lies inside its node. Seen failing by
  removing the `textLength` guard and forcing the wide font.
- *No escape*: every text field set to `<script>x</script>"'&[[`; the page
  has only its own scripts, no CSP violation (shotbox's `pageErrors`), and
  shows the text literally.
- *The boundary holds*: a test follows every static and dynamic `import`
  from `node/flows.mjs` and `node/flows-cli.mjs` and fails on any module
  outside `node/flows/`, the three shared files, `yaml`, `@dagrejs/dagre`
  and `node:` built-ins. Seen failing by adding an import of `sealed.mjs`.
- *One way to name a variant*: a table test of `variants.mjs` (format then
  parse gives back the key, for names with digits and dashes; names that
  must not parse), and the before-after tests unchanged after slice 1 show
  its text and page didn't move.

**Pages.**
- 390 px: no sideways scroll outside the diagram scroller, targets of at
  least 44 px (shotbox `layout()`), axe clean (`accessible()`), light and
  dark; no request for a wide thumbnail or a full picture on load.
- 1280 px: the expanded diagram and grid show and the overview doesn't;
  each card has both pictures, or one for a phone-only or desktop-only
  screen.
- Canvas: only thumbnails requested, each layer its own size's, a full
  picture only after Open; it opens readable where people begin; Fit puts
  every node in the window; a click or tap moves nothing and a second in the
  same place opens; a stub and a way out bring their target to the middle;
  Tab reaches every node in flow order; Back, reload, resize, print and the
  zoom limits; at 390 px a two-finger pinch sent with CDP
  `Input.dispatchTouchEvent` scales about the fingers.
- Sources: `strip` and `rename` tables; two sources holding one name at
  one size give `shot-conflict`.
- With `shoot()`: a real run over two test pages; one removed gives
  `no-shot`, one made to fail gives `shot-failed`; a page with `widths:
  [390]` makes no 1280 view.
- With before-after: one page changed between two runs; its screen is
  marked and its link reaches that section; a doubted-only page links the
  top with its reason.
- CLI: exit 0, 1 and 2, each seen.
- The 8 MB warning, with a fixture of large thumbnails.

**An adapter** has its check seen failing once, by hand, when it lands:
remove a page from its capture list (fails `no-shot`), add one (fails
`unused-shot`). Its flows spec is the integration test.

## 13. A project's adapter

Thin; everything generic is in shotbox.
- `shotbox` in `devDependencies`.
- `docs/flows/<feature>.yaml` committed; `docs/flows/<feature>-mockup/`
  holds a hand-made pack if the flow has one.
- A capture list per feature: for each screen its address, widths and an
  `open` that drives the page there. Each `open` starts with
  `page.unrouteAll()`, since `shoot()` reuses one tab per context. The list's
  names and widths import without a browser, so the lint step can check the
  flow file against them.
- A spec that runs `shoot()` into `flows-out/<feature>/shots`, `beforeAfter()`
  for a PR, then `flows()` into `doc/`, and fails on any error.
- A check script that lists the pictures the capture list would make and runs
  `checkFlow`.
- `.gitignore`: `flows-out/`.

**Cost.** `shoot()` looks at each view twice, about 6 s a view: 60 screens at
two widths and two themes is about 25 minutes. Shooting only `pictures.phone`
is a quick pass, with `missing-variant` a warning and the page saying the run
was partial.

## 14. Slices

Each at most about 1,500 lines, reviewable and revertible alone. All
shotbox slices reference mishan/shotbox#403.

| # | Repo | Slice | Blocked by | ~Lines |
|---|---|---|---|---|
| 1 | shotbox | shared pieces moved out of before-after with no change in behavior: `page-kit.mjs`, `variants.mjs` (taking over `node/flows/variants.mjs`, with its table test); `smaller()` scale and crop; `ShootPage.widths`/`themes` with a test | #404 merged | 500 |
| 2 | shotbox | before-after `report.json` and slug anchors | 1 | 200 |
| 3 | shotbox | (built) `node/flows/`: model, schema, sources and both folder kinds, every check, `checkFlow`, `shotbox-flows --check`, the `shotbox/flows` export; check table, removal invariant, boundary test, CLI exits | none | 1,300 |
| 4 | shotbox | (built) layout: cluster grids, dagre, the four layouts, measuring; SVG drawing; geometry property test | 3 | 800 |
| 5 | shotbox | (built) phone document, `flows()`, CLI writing; link, escape, determinism and 390 px tests | 4 | 1,100 |
| 6 | shotbox | (built, but for the npm release) desktop document (expanded diagram, card grid) and the canvas tab (pan and zoom layers, select and open, dialog); 1280 and canvas tests; docs/node.md, CHANGELOG; npm release | 5 | 1,200 |
| 7 | shotbox | before-after marks and links in all three views | 2, 6 | 350 |

Slice 3 doesn't wait for 1 or 2.

**Later** (decided, not first; each gets its own design note at its turn):
- **The flow file drives capture.** `start` and `go` entries gain `do:`, a
  short list of steps in a fixed vocabulary that needs no code: `goto`,
  `click` and `fill` by accessible role and name, `press`, `wait` for a
  heading. A step the vocabulary can't say (a mocked server answer, a file
  to choose) is `{step: name}`, a function the project registers. Capture
  walks the flow from each `start`: each screen is reached by the shortest
  path of `do:` steps and shot with `shoot()`'s settings and doubts, and
  each arrow is followed once from its screen and must land on its target,
  known by a `heading:` the screen declares. An arrow that lands elsewhere
  fails the run; one with no `do:` stays `inferred`. It stays in
  `node/flows/` and drives the caller's Playwright browser, still without
  sealed sessions, reusing `shoot()`'s page preparation (clock, seed,
  settle) through `visit.mjs`, which the boundary test then allows. It replaces most
  of an adapter's capture list.
- **Flow diff in a PR**: new and removed screens and arrows against main's
  flow file, marked in the three views.
