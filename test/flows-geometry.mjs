/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * What no drawing of a flow may do, asked of a layout.
 */

/* Touching isn't over. */
const SLACK = 0.5;
/* How far a label may be from its line, and how many lines a box takes. */
const NEAR = 24, BUSY = 6;

const over = (a, b) => a.x + SLACK < b.x + b.w && b.x + SLACK < a.x + a.w && a.y + SLACK < b.y + b.h && b.y + SLACK < a.y + a.h;
const inside = (a, b) => a.x >= b.x - SLACK && a.y >= b.y - SLACK && a.x + a.w <= b.x + b.w + SLACK && a.y + a.h <= b.y + b.h + SLACK;

/* Whether the segment goes through the box's inside, by clipping it to it. */
const through = ([x1, y1], [x2, y2], box) =>
{
    let from = 0, to = 1;
    for (const [p, q] of [[x1 - x2, x1 - box.x - SLACK], [x2 - x1, box.x + box.w - SLACK - x1],
        [y1 - y2, y1 - box.y - SLACK], [y2 - y1, box.y + box.h - SLACK - y1]])
        if (p === 0)
        {
            if (q < 0)
                return false;
        }
        else if (p < 0)
            from = Math.max(from, q / p);
        else
            to = Math.min(to, q / p);
    return from < to;
};

const onBorder = ([x, y], b) => x >= b.x - SLACK && x <= b.x + b.w + SLACK && (Math.abs(y - b.y) <= SLACK || Math.abs(y - b.y - b.h) <= SLACK);

export const problems = ({ width, height, boxes, arrows, stubs }) =>
{
    const found = [], page = { x: 0, y: 0, w: width, h: height };
    const byId = new Map(boxes.map((b) => [b.id, b]));
    const name = (a) => `${a.from} -> ${a.to} "${a.label.lines.map((l) => l.text).join(' ')}"`;

    for (const [n, a] of boxes.entries())
    {
        if (!inside(a, page))
            found.push(`${a.id} is cut`);
        /* A screen is in its group's box, and in no other. */
        if (a.in && !inside(a, byId.get(a.in)))
            found.push(`${a.id} sticks out of ${a.in}`);
        for (const b of boxes.slice(n + 1))
            if (a.in !== b.id && b.in !== a.id && over(a, b))
                found.push(`${a.id} overlaps ${b.id}`);
        for (const part of [a.title, a.ways, a.note])
            for (const [i, line] of (part?.lines ?? []).entries())
                if (!inside({ x: a.x + part.x, y: a.y + part.y + i * part.size * 1.3, w: line.width, h: part.size * 1.3 }, a))
                    found.push(`${a.id}: "${line.text}" spills`);
        if (a.picture && !inside({ ...a.picture, x: a.x + a.picture.x, y: a.y + a.picture.y }, a))
            found.push(`${a.id}: its picture spills`);
    }
    for (const [n, s] of stubs.entries())
    {
        const stub = `the stub ${s.from} -> ${s.to}`, own = byId.get(s.from);
        if (!inside(s, own))
            found.push(`${stub} sticks out`);
        for (const other of stubs.slice(n + 1))
            if (over(s, other))
                found.push(`${stub} is over another`);
        const parts = [own.title, own.ways, own.note, own.picture].filter(Boolean)
            .map((p) => ({ x: own.x + p.x, y: own.y + p.y, w: p.w, h: p.h }));
        if ([...parts, ...boxes.filter((b) => b.in === s.from)].some((p) => over(s, p)))
            found.push(`${stub} covers what's in its box`);
        for (const [i, line] of s.text.lines.entries())
            if (!inside({ x: s.x, y: s.y + i * s.text.size * 1.3, w: line.width, h: s.text.size * 1.3 }, s))
                found.push(`${stub}: "${line.text}" spills`);
    }
    for (const id of byId.keys())
        if (arrows.filter((a) => a.to === id).length > BUSY)
            found.push(`too many lines into ${id}`);
    const ends = arrows.flatMap((a) => [a.points[0], a.points.at(-1)]).map(([x, y]) => `${Math.round(x)},${Math.round(y)}`);
    for (const end of new Set(ends.filter((e, n) => ends.indexOf(e) !== n)))
        found.push(`two arrows end at ${end}`);
    for (const [n, a] of arrows.entries())
    {
        if (a.points.at(-1)[1] <= a.points[0][1] || a.points.some((p, i) => i && p[1] < a.points[i - 1][1]))
            found.push(`${name(a)} goes back up`);
        if (!onBorder(a.points[0], byId.get(a.from)))
            found.push(`${name(a)} doesn't start on its box`);
        if (!onBorder(a.points.at(-1), byId.get(a.to)))
            found.push(`${name(a)} doesn't end on its box`);
        for (const [x, y] of a.points)
            if (!inside({ x, y, w: 0, h: 0 }, page))
                found.push(`${name(a)} leaves the drawing`);
        for (let i = 1; i < a.points.length; i++)
            for (const b of boxes)
                if (through(a.points[i - 1], a.points[i], b))
                    found.push(`${name(a)} goes through ${b.id}`);
        for (const b of arrows)
            if (b !== a && a.points.some((p, i) => i && through(a.points[i - 1], p, b.label)))
                found.push(`${name(a)} runs under the label of ${name(b)}`);
        /* A label is read as its line's only if the line comes to it. */
        const near = { x: a.label.x - NEAR, y: a.label.y - NEAR, w: a.label.w + 2 * NEAR, h: a.label.h + 2 * NEAR };
        if (!a.points.some((p, i) => i && through(a.points[i - 1], p, near)))
            found.push(`${name(a)}: its label is off its line`);
        if (!inside(a.label, page))
            found.push(`${name(a)}: its label is cut`);
        for (const b of boxes)
            if (over(a.label, b))
                found.push(`${name(a)}: its label is over ${b.id}`);
        for (const b of arrows.slice(n + 1))
            if (over(a.label, b.label))
                found.push(`the labels of ${name(a)} and ${name(b)} overlap`);
    }
    return found;
};

/* What the drawing's lines and stubs miss of the flow's arrows, or have twice
   or besides them. */
export const lost = (flow, { arrows, stubs }) =>
{
    const alone = new Set(flow.overview);
    const boxOf = new Map(flow.groups.flatMap((g) => g.screens.map((s) => [s.id, alone.has(s.id) ? s.id : g.id])));
    const key = (from, to, by, inferred) => `${from} -> ${to}, ${by}${inferred ? ', inferred' : ''}`;
    const wanted = new Set(flow.groups.flatMap((g) => g.screens.flatMap((s) => [...s.go ?? [], ...g.go ?? []]
        .filter((a) => a.diagram !== false && a.to !== g.id && boxOf.get(s.id) !== (boxOf.get(a.to) ?? a.to))
        .map((a) => key(boxOf.get(s.id), boxOf.get(a.to) ?? a.to, a.by ?? 'user', a.inferred === true)))));
    const drawn = [...arrows, ...stubs].map((a) => key(a.from, a.to, a.by, a.inferred));
    return [...[...wanted].filter((k) => !drawn.includes(k)).map((k) => `no ${k}`),
        ...drawn.filter((k, n) => !wanted.has(k) || drawn.indexOf(k) !== n).map((k) => `extra ${k}`)];
};
