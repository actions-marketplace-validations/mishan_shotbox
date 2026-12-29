/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * verdict.mjs -- what two runs say of one view, and the only place that says
 * "same". That takes knowing: each check was made on both sides and found
 * nothing, and the two pictures of the page, and the two of its window at each
 * place it scrolls to, are of one size, masked in the same places and without
 * a pixel's difference. What isn't known is a doubt.
 */

import { isDeepStrictEqual } from 'node:util';

/* What shoot() looks at in each view, both times it looks at it. */
export const LOOKS = ['address', 'network', 'clock', 'still', 'whole', 'size', 'masks', 'contents', 'frames', 'scroll'];
export const CHECKS = [...LOOKS, 'twice'];

/* A view's doubts, by its checks: one that wasn't made is one too. */
export const doubtsOf = (view) => [...new Set(CHECKS.flatMap((name) =>
    Array.isArray(view.checks?.[name]) ? view.checks[name].map(String) : [`it wasn't looked at: ${name}`]))];

/* What else a view that was drawn says of itself. */
const KNOWN = {
    height: Number.isInteger,
    cut: (it) => typeof it === 'boolean',
    masks: (it) => Array.isArray(it) && it.every((m) => Array.isArray(m.boxes)),
    accepted: Array.isArray,
    path: (it) => typeof it === 'string',
    windows: (it, { masks }) => Array.isArray(it) && it.length > 0 && it.every((w) => [w?.x, w?.y, w?.part].every(Number.isFinite) && Array.isArray(w.boxes)
        && w.boxes.length === masks?.length && w.boxes.every(Array.isArray)),
};

/* What two pictures leave to doubt: `found' is what compare() says of them, and
   their `sizes'; `boxes' what's masked in either. */
const unknown = (found, boxes) =>
{
    const { pixels, masked, sizes, why } = found ?? {}, told = [];
    if (!Number.isInteger(pixels) || pixels < 0)
        told.push(`the pictures couldn't be compared${why ? `: ${why}` : ''}`);
    if (masked)
        told.push(`masked on one side only: ${masked.width} x ${masked.height} px at ${masked.x},${masked.y}`);
    /* On a page that changed, what's masked may well have moved with it. */
    else if (!pixels && !isDeepStrictEqual(boxes[0], boxes[1]))
        told.push('masked in other places on either side');
    if (!pixels && (!sizes?.[0]?.every((n) => n > 0) || !isDeepStrictEqual(sizes[0], sizes[1])))
        told.push(`the pictures are of other sizes: ${sizes?.map((s) => s.join(' x ')).join(', ')}`);
    return told;
};

const list = (it) => Array.isArray(it) ? it : [];

/* `sides' are the view in either run, or undefined; `found' what's known of its
   pictures, and in `windows' of those of its window, for which nobody asks
   where the page's own have changed. */
export const verdict = (sides, found) =>
{
    const failed = sides.map((v) => !v ? 'not in this run' : v.failed || (v.failed === null && v.file ? null : 'nothing says it was drawn'));
    const each = sides.map((v, s) => failed[s] ? [] : [...new Set([...doubtsOf(v),
        ...Object.keys(KNOWN).filter((key) => !KNOWN[key](v[key], v)).map((key) => `nothing is known of its ${key}`)])]);
    const doubts = [...new Set(each.flat())].map((doubt) => ({ side: each[0].includes(doubt) && each[1].includes(doubt) ? null : +!each[0].includes(doubt), doubt }));
    if (failed.some(Boolean))
        return { kind: 'missing', failed, doubts };

    const [a, b] = sides, told = [], pixels = found?.pixels;
    if (a.path !== b.path)
        told.push(`it ended at ${a.path} before, and at ${b.path} after`);
    if (a.height !== b.height)
        told.push(`the window was ${a.height} px high before, and ${b.height} after`);
    if (a.cut !== b.cut)
        told.push('cut short on one side only');
    const [was, is] = sides.map((v) => list(v.masks).map((m) => m.selector)), other = [...new Set([...was, ...is])].filter((s) => !was.includes(s) || !is.includes(s));
    told.push(...other.map((s) => `masked in one run only: ${s}`),
        ...unknown(found, other.length ? [] : sides.map((v) => list(v.masks).map((m) => m.boxes))));
    if (!pixels)
    {
        const [before, after] = sides.map((v) => list(v.windows));
        if (!isDeepStrictEqual(...[before, after].map((all) => all.map((w) => [w?.x, w?.y, w?.part]))))
            told.push('it scrolls to other places on either side');
        else
            told.push(...before.flatMap((w, n) => unknown(found?.windows?.[n], [w, after[n]].map((it) => it?.boxes)).map((how) => `${how}, scrolled to ${w?.x},${w?.y}`)));
    }
    doubts.push(...told.map((doubt) => ({ side: null, doubt })));
    return { kind: pixels > 0 || found?.windows?.some((w) => w?.pixels > 0) ? 'changed' : doubts.length ? 'doubted' : 'same', failed, doubts };
};
