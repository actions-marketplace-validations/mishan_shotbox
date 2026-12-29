/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * layout.mjs -- where a flow's boxes, arrows and labels go, in each of its
 * four drawings. dagre ranks the boxes, orders them and keeps room for lines
 * and labels; the grid inside a group, which arrows are drawn as lines and
 * the lines themselves are ours. The rest are stubs, which name where they go
 * from inside the box they leave.
 */

import dagre from '@dagrejs/dagre';

export const FONT = 'system-ui, sans-serif';
export const LINE = 1.3;
/* A diagram's label is cut past this many characters, and a line says no more
   than this many. */
const LABEL_CHARS = 40, LABELS = 3;
/* With more arrows than this into one box, their lines can't be told apart. */
const BUSY = 6;
/* Between a stub and its box's edges. */
const PAD = 8;
const SEGMENTER = new Intl.Segmenter();
/* What a reader takes for one character, so that none is split. */
const characters = (text) => Array.from(SEGMENTER.segment(text), (s) => s.segment);
/* Around the whole, and how far past a row of boxes a line stays straight. */
const MARGIN = 16, CLEAR = 10;
/* A phone's picture on a wide card is no wider than a phone's card. */
const PHONE_W = 220;

/* `card' is a screen's width; `open' draws the screens inside their groups and
   `shots' draws their pictures. */
const KINDS = {
    overview: { card: 150, head: 14, title: 14, label: 12, wrap: 130, pad: 8, gap: 10, nodesep: 24, ranksep: 56 },
    expanded: { open: true, card: 160, head: 18, title: 14, label: 13, wrap: 140, pad: 14, gap: 12, nodesep: 36, ranksep: 64 },
    'canvas-phone': { open: true, shots: 'phone', ratio: 9 / 19.5, card: PHONE_W, head: 40, title: 18, label: 24, wrap: 260, pad: 24, gap: 20, nodesep: 60, ranksep: 90 },
    'canvas-wide': { open: true, shots: 'wide', ratio: 16 / 9, card: 420, head: 40, title: 20, label: 24, wrap: 260, pad: 24, gap: 20, nodesep: 60, ranksep: 90 },
};
export const LAYOUTS = Object.keys(KINDS);

/* Text widths as the browser that draws them has them. */
export const measurer = async (browser) =>
{
    const page = await browser.newPage();
    return {
        measure: (texts, font) => page.evaluate(([texts, font]) =>
        {
            const pen = document.createElement('canvas').getContext('2d');
            pen.font = font;
            return texts.map((t) => pen.measureText(t).width);
        }, [texts, font]),
        close: () => page.close(),
    };
};

/* `text' in lines no wider than `max', each with its width: a drawing holds a
   line to that, whatever font it's read with. */
const wrapper = (measure) => async (text, size, max, weight = 400) =>
{
    const font = `${weight} ${size}px ${FONT}`;
    const words = text.split(/\s+/).filter(Boolean);
    const [space, ...widths] = await measure([' ', ...words], font);
    const parts = [];
    for (const [n, word] of words.entries())
    {
        if (widths[n] <= max)
        {
            parts.push([word, widths[n]]);
            continue;
        }
        const chars = characters(word), each = await measure(chars, font);
        let piece = '', wide = 0;
        chars.forEach((c, i) =>
        {
            if (piece && wide + each[i] > max)
            {
                parts.push([piece, wide]);
                piece = '';
                wide = 0;
            }
            piece += c;
            wide += each[i];
        });
        parts.push([piece, wide]);
    }
    const lines = [];
    let line = '', used = 0;
    for (const [part, width] of parts)
        if (line && used + space + width <= max)
        {
            line += ` ${part}`;
            used += space + width;
        }
        else
        {
            if (line)
                lines.push(line);
            line = part;
            used = width;
        }
    if (line)
        lines.push(line);
    const final = await measure(lines, font);
    const set = lines.map((t, n) => ({ text: t, width: Math.min(final[n], max) }));
    return { lines: set, size, weight, w: Math.max(0, ...set.map((l) => l.width)), h: set.length * size * LINE };
};

/* The boxes of one drawing and the arrows between them, unplaced. */
const graph = (flow, spec) =>
{
    const broken = new Set(flow.overview), boxOf = new Map(), titles = new Map();
    for (const g of flow.groups)
    {
        titles.set(g.id, g.title);
        for (const s of g.screens)
        {
            titles.set(s.id, s.title);
            boxOf.set(s.id, broken.has(s.id) ? s.id : g.id);
        }
    }
    const plain = (text) => text.replace(/\[\[([^[\]]*)\]\]/g, (_, id) => titles.get(id));
    const labelOf = (a) =>
    {
        const said = characters(plain(a.short ?? a.say));
        const cut = said.length > LABEL_CHARS ? `${said.slice(0, LABEL_CHARS - 3).join('').trimEnd()}...` : said.join('');
        return a.inferred ? `${cut} (inferred)` : cut;
    };

    /* Those from one box to another are one line, which says each of theirs:
       a line for each is more than can be followed. */
    const arrows = new Map();
    for (const g of flow.groups)
        for (const s of g.screens)
            for (const a of [...s.go ?? [], ...g.go ?? []])
            {
                const from = boxOf.get(s.id), to = boxOf.get(a.to) ?? a.to;
                if (a.diagram === false || from === to || a.to === g.id)
                    continue;
                const arrow = { from, to, by: a.by ?? 'user', inferred: a.inferred === true };
                const key = JSON.stringify(arrow);
                if (!arrows.has(key))
                    arrows.set(key, { ...arrow, says: new Set() });
                arrows.get(key).says.add(labelOf(a));
            }

    const ends = new Set([...arrows.values()].flatMap((a) => [a.from, a.to]));
    const boxes = flow.groups.flatMap((g) =>
    {
        const screen = (s) => ({ ...s, kind: 'screen', tone: s.tone ?? g.tone });
        const within = g.screens.filter((s) => !broken.has(s.id));
        /* A group whose screens all stand alone has nothing to show, unless
           an arrow names it. */
        const own = within.length || ends.has(g.id)
            ? [{ id: g.id, kind: 'group', title: g.title, tone: g.tone, screens: spec.open ? within.map(screen) : [] }] : [];
        return [...own, ...g.screens.filter((s) => broken.has(s.id)).map(screen)];
    });
    return { boxes, boxOf, plain, titles, arrows: [...arrows.values()].map(({ says, ...a }) =>
        ({ ...a, says: says.size > LABELS ? [...[...says].slice(0, LABELS - 1), `+ ${says.size - LABELS + 1} more`] : [...says] })) };
};

/* The box's stubs, one under another at its foot. */
const foot = async (box, stubs, spec, wrap) =>
{
    box.stubs = [];
    for (const { text, ...arrow } of stubs)
    {
        const set = await wrap(text, spec.label, box.w - 4 * PAD);
        box.stubs.push({ ...arrow, text: set, x: PAD, y: box.h, w: box.w - 2 * PAD, h: set.h + PAD / 2 });
        box.h += set.h + PAD;
    }
    return box;
};

/* A screen's card, with its parts measured from its own corner. */
const card = async (s, spec, wrap, image, plain, ways) =>
{
    const title = await wrap(s.title, spec.title, spec.card - 2 * PAD, 700);
    const box = { id: s.id, kind: 'screen', tone: s.tone, unreached: s.unreached !== undefined, w: spec.card, h: title.h + 2 * PAD,
        title: { ...title, x: PAD, y: PAD }, ways: null, picture: null, note: null };
    if (ways)
    {
        const set = await wrap(ways, spec.label, spec.card - 2 * PAD);
        box.ways = { ...set, x: PAD, y: box.h - PAD };
        box.h += set.h;
    }
    if (!spec.shots)
        return box;
    const shot = image(s.id, spec.shots);
    if (shot)
    {
        const ratio = shot.ratio ?? spec.ratio, w = ratio < 1 ? Math.min(PHONE_W, spec.card) : spec.card;
        box.picture = { href: shot.href, x: (spec.card - w) / 2, y: box.h, w, h: w / ratio };
        box.h += box.picture.h;
    }
    else
    {
        const note = await wrap(plain(s.noShot ?? 'No picture'), spec.title, spec.card - 2 * PAD);
        box.note = { ...note, x: PAD, y: box.h };
        box.h += Math.max(note.h + PAD, spec.card / spec.ratio);
    }
    return box;
};

/* A group: its title, and under it its screens in a grid of equal cells, with
   as many columns as bring it nearest to a square. */
const cluster = async (g, spec, wrap, image, plain, ways, stubbed) =>
{
    const cards = await Promise.all(g.screens.map((s) => card(s, spec, wrap, image, plain)));
    const n = cards.length, tall = Math.max(0, ...cards.map((c) => c.h));
    const across = (cols) => cols * spec.card + (cols - 1) * spec.gap;
    const down = (cols) => Math.ceil(n / cols) * (tall + spec.gap) - spec.gap;
    const off = (cols) => Math.abs(Math.log(across(cols) / down(cols)));
    const cols = cards.map((_, i) => i + 1).reduce((best, c) => off(c) < off(best) ? c : best, 1);

    const room = n ? across(cols) : spec.wrap;
    const title = await wrap(g.title, spec.head, room, 700), count = ways ? await wrap(ways, spec.label, room) : null;
    const inner = Math.max(title.w, count?.w ?? 0, n ? across(cols) : 0, stubbed ? spec.wrap : 0);
    const w = inner + 2 * spec.pad, head = spec.pad + title.h + (count?.h ?? 0), top = head + (n ? spec.gap : 0);
    cards.forEach((c, i) =>
    {
        c.in = g.id;
        c.x = spec.pad + (i % cols) * (spec.card + spec.gap);
        c.y = top + Math.floor(i / cols) * (tall + spec.gap);
    });
    return { id: g.id, kind: 'group', tone: g.tone, w, h: top + (n ? down(cols) : 0) + spec.pad,
        title: { ...title, x: spec.pad, y: spec.pad }, ways: count && { ...count, x: spec.pad, y: spec.pad + title.h }, cards };
};

/* The rows that boxes and labels stand in: what's between two has neither, so
   a line may slant there and nowhere else. */
const bandsOf = (boxes) => boxes.map((b) => [b.y, b.y + b.h]).sort((a, b) => a[0] - b[0]).reduce((all, [top, bottom]) =>
{
    const last = all.at(-1);
    if (last && top <= last.bottom)
        last.bottom = Math.max(last.bottom, bottom);
    else
        all.push({ top, bottom });
    return all;
}, []);

/* Where dagre's line is at `y'. */
const xAt = (points, y) =>
{
    for (let n = 1; n < points.length; n++)
    {
        const [a, b] = [points[n - 1], points[n]];
        if ((y - a.y) * (y - b.y) <= 0 && a.y !== b.y)
            return a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y);
    }
    return points.reduce((best, p) => Math.abs(p.y - y) < Math.abs(best.y - y) ? p : best).x;
};

/* Where a line goes from one box down to another: straight down through every
   row between them, at dagre's x for it, which is where it has kept room, and
   at its own label's row through the label. Joining dagre's own points would
   cut corners off boxes and pass under labels. */
const passage = (from, to, points, bands) =>
{
    const bandOf = (box) => bands.findIndex((b) => box.y >= b.top && box.y < b.bottom);
    const a = bandOf(from), b = bandOf(to);
    return { a: bands[a], b: bands[b], between: bands.slice(a + 1, b).map((band) => [xAt(points, (band.top + band.bottom) / 2), band]) };
};

/* The ends at one edge of a box, spread along it in the order their lines go
   on in, so that no two share a point. */
const spread = (box, ends) => ends.sort((a, b) => a.toward - b.toward)
    .forEach((end, n) => { end.x = box.x + box.w * (n + 1) / (ends.length + 1); });

const route = (arrows, byId, bands) =>
{
    const ways = arrows.map(({ from, to, points }) =>
    {
        const way = passage(byId.get(from), byId.get(to), points, bands);
        return { ...way, from, to, first: { toward: way.between[0][0] }, last: { toward: way.between.at(-1)[0] } };
    });
    for (const [id, box] of byId)
    {
        spread(box, ways.filter((w) => w.from === id).map((w) => w.first));
        spread(box, ways.filter((w) => w.to === id).map((w) => w.last));
    }
    return ways.map(({ a, b, between, from, to, first, last }) =>
    {
        const start = byId.get(from), end = byId.get(to);
        return [[first.x, start.y + start.h], [first.x, a.bottom + CLEAR],
            ...between.flatMap(([x, band]) => [[x, band.top - CLEAR], [x, band.bottom + CLEAR]]),
            [last.x, b.top - CLEAR], [last.x, end.y]];
    });
};

/* How far down each box comes: by the fewest arrows from where people come in,
   which dagre has no way to be told. */
const heights = (starts, boxes, arrows) =>
{
    const depth = new Map(starts.map((id) => [id, 0]));
    for (const [from, down] of depth)
        for (const a of arrows)
            if (a.from === from && !depth.has(a.to))
                depth.set(a.to, down + 1);
    /* Ties, and what nothing leads to, go in the file's order: no two boxes
       are level, so every arrow goes up or down. */
    const order = boxes.map((b, n) => [b.id, depth.get(b.id) ?? boxes.length, n]).sort((a, b) => a[1] - b[1] || a[2] - b[2]);
    return new Map(order.map(([id], n) => [id, n]));
};

const round = (v) => Math.round(v * 100) / 100;

const place = async (flow, kind, wrap, image) =>
{
    const spec = KINDS[kind], { boxes: wanted, boxOf, arrows: all, plain, titles } = graph(flow, spec);
    /* A start that names a group starts at each box its screens are in. */
    const starts = [...new Set(flow.start.flatMap(({ to }) => boxOf.has(to) ? [boxOf.get(to)]
        : flow.groups.find((g) => g.id === to).screens.map((s) => boxOf.get(s.id))))];
    const height = heights(starts, wanted, all);
    const into = new Map();
    for (const a of all)
        into.set(a.to, (into.get(a.to) ?? 0) + 1);
    const stubbed = (a) => height.get(a.to) < height.get(a.from) || into.get(a.to) > BUSY;
    const arrows = all.filter((a) => !stubbed(a));

    const boxes = await Promise.all(wanted.map(async (b) =>
    {
        const stubs = all.filter((a) => a.from === b.id && stubbed(a))
            .map((a) => ({ ...a, text: `to ${titles.get(a.to)}: ${a.says.join('; ')}` }));
        /* Those that come by no line, which would otherwise go unseen here. */
        const unseen = all.filter((a) => a.to === b.id && stubbed(a)).length;
        const more = arrows.some((a) => a.to === b.id) ? '+' : '';
        const ways = unseen ? `${more}${unseen} ${unseen === 1 ? 'way' : 'ways'} in` : null;
        const box = b.kind === 'group'
            ? await cluster(b, spec, wrap, image, plain, ways, stubs.length) : await card(b, spec, wrap, image, plain, ways);
        box.start = starts.includes(b.id);
        return foot(box, stubs, spec, wrap);
    }));
    const labels = await Promise.all(arrows.map(async ({ says }) =>
    {
        const each = await Promise.all(says.map((s) => wrap(s, spec.label, spec.wrap)));
        return { ...each[0], lines: each.flatMap((b) => b.lines), w: Math.max(...each.map((b) => b.w)), h: each.reduce((h, b) => h + b.h, 0) };
    }));

    /* The ids are the flow's, and `constructor' is one an object has already. */
    const g = new dagre.graphlib.Graph({ multigraph: true });
    g.setGraph({ rankdir: 'TB', nodesep: spec.nodesep, ranksep: spec.ranksep, edgesep: spec.gap });
    g.setDefaultEdgeLabel(() => ({}));
    for (const b of boxes)
        g.setNode(`:${b.id}`, { width: b.w, height: b.h });
    arrows.forEach((a, n) => g.setEdge(`:${a.from}`, `:${a.to}`,
        { width: labels[n].w + 8, height: labels[n].h + 4, labelpos: 'c' }, `${n}`));
    /* A box no line comes into would float to the top: it's held under the
       highest box with an arrow to it, or under the start, by an edge that
       isn't drawn. */
    for (const { id } of boxes)
        if (!starts.includes(id) && !arrows.some((a) => a.to === id))
        {
            const above = all.filter((a) => a.to === id && height.get(a.from) < height.get(id))
                .map((a) => a.from).sort((a, b) => height.get(a) - height.get(b));
            g.setEdge(`:${above[0] ?? starts[0]}`, `:${id}`, {}, 'held');
        }
    dagre.layout(g);

    for (const b of boxes)
    {
        const at = g.node(`:${b.id}`);
        b.x = at.x - b.w / 2;
        b.y = at.y - b.h / 2;
    }
    const edges = arrows.map((a, n) => g.edge(`:${a.from}`, `:${a.to}`, `${n}`));
    const placed = edges.map(({ x, y }, n) =>
    {
        const w = labels[n].w + 8, h = labels[n].h + 4;
        return { ...labels[n], x: x - w / 2, y: y - h / 2, w, h };
    });
    const order = flow.groups.flatMap((g) => [g.id, ...g.screens.map((s) => s.id)]);
    const byId = new Map(boxes.map((b) => [b.id, b])), taken = [...boxes, ...placed];
    const paths = route(arrows.map((a, n) => ({ ...a, points: edges[n].points })), byId, bandsOf(taken));
    const drawn = arrows.map((a, n) => ({ ...a, points: paths[n], label: placed[n] }));

    /* Moved so that everything has a positive place. */
    const xs = [...taken.flatMap((b) => [b.x, b.x + b.w]), ...drawn.flatMap((a) => a.points.map((p) => p[0]))];
    const ys = [...taken.flatMap((b) => [b.y, b.y + b.h]), ...drawn.flatMap((a) => a.points.map((p) => p[1]))];
    const left = Math.min(...xs) - MARGIN, top = Math.min(...ys) - MARGIN;
    const moved = (b) => ({ ...b, x: round(b.x - left), y: round(b.y - top) });
    /* In the flow's order, which is the order Tab goes in. */
    const inOrder = boxes.flatMap(({ cards = [], stubs, ...b }) =>
    {
        const at = moved(b);
        return [at, ...cards.map((c) => ({ ...c, x: round(at.x + c.x), y: round(at.y + c.y) }))];
    }).sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    /* Which way in each is named by, where one does: the canvas opens there. A
       group with no box of its own is its screens. */
    const drawnIds = new Set(inOrder.map((b) => b.id));
    const named = flow.start.map(({ to }) => drawnIds.has(to) ? [to] : flow.groups.find((g) => g.id === to)?.screens.map((s) => s.id) ?? []);

    return {
        kind,
        width: Math.ceil(Math.max(...xs) - left + MARGIN),
        height: Math.ceil(Math.max(...ys) - top + MARGIN),
        boxes: inOrder.map((b) => ({ ...b, begin: named.findIndex((ids) => ids.includes(b.id)) })),
        stubs: boxes.flatMap((b) => b.stubs.map((s) => moved({ ...s, x: b.x + s.x, y: b.y + s.y }))),
        arrows: drawn.map((a) => ({ ...a, points: a.points.map(([x, y]) => [round(x - left), round(y - top)]), label: moved(a.label) })),
    };
};

/* Each of `LAYOUTS' for a flow that has passed its checks. `measure(texts,
   font)' gives their widths; `image(screen, 'phone' | 'wide')' gives a
   screen's picture as { href, ratio }, or null. `ratio' is its viewport's
   width over its height: a longer picture is cut to that, from the top. */
export const layouts = async (flow, { measure, image = () => null, kinds = LAYOUTS }) =>
{
    const wrap = wrapper(measure), all = {};
    for (const kind of kinds)
        all[kind] = await place(flow, kind, wrap, image);
    return all;
};
