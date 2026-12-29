/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * svg.mjs -- one layout as SVG, the same bytes for the same layout. It needs
 * no script; its colors are the page's, or those here.
 */

import { FONT, LINE } from './layout.mjs';

export const STYLE = `.flow { font-family: ${FONT}; fill: var(--fg, #17171c) }
.flow rect { fill: var(--box, #f1f1f5); stroke: var(--line, #c9c9d2); stroke-width: 1.5 }
.flow .group > rect { fill-opacity: 0.5; stroke-dasharray: 8 6 }
.flow .good > rect { fill: var(--ok, #e2f3e6) }
.flow .problem > rect { fill: var(--problem, #fdf0d8) }
.flow .unreached > rect { stroke-dasharray: 2 4 }
.flow .start > rect { stroke: var(--fg, #17171c); stroke-width: 3 }
.flow path { fill: none; stroke: var(--mut, #5b5b66); stroke-width: 1.5 }
.flow marker path { fill: var(--mut, #5b5b66); stroke: none }
.flow path.other { stroke-dasharray: 8 6 }
.flow path.inferred { stroke-dasharray: 2 4 }
.flow .labels rect { fill: var(--bg, #fff); stroke: none }
.flow .labels .system, .flow .stub.system { font-style: italic }
.flow .stub rect { fill: var(--bg, #fff); stroke: var(--mut, #5b5b66); stroke-width: 1 }
.flow .stub.other rect { stroke-dasharray: 8 6 }
.flow .stub.inferred rect { stroke-dasharray: 2 4 }
`;

const ENTITY = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (text) => text.replace(/[&<>"']/g, (c) => ENTITY[c]);
const num = (v) => Math.round(v * 100) / 100;

/* Lines centered in `width' from (x, y). Each is held to the width it was
   measured at, so a wider font squeezes it rather than spills. */
const lines = ({ lines: all, size, weight }, x, y, width) => all.map((l, n) =>
    `<text x="${num(x + (width - l.width) / 2)}" y="${num(y + size * (LINE * n + 1))}" font-size="${size}" font-weight="${weight}"`
    + ` textLength="${num(l.width)}" lengthAdjust="spacingAndGlyphs">${esc(l.text)}</text>`).join('');

const box = (b, pan) =>
{
    const names = [b.kind, b.tone, b.unreached && 'unreached', b.start && 'start'].filter(Boolean).join(' ');
    const title = lines(b.title, b.x + b.title.x, b.y + b.title.y, b.w - 2 * b.title.x);
    /* On the canvas a picture is asked for when its layer is seen. */
    const picture = b.picture ? `<image ${pan ? 'data-href' : 'href'}="${esc(b.picture.href)}" x="${num(b.x + b.picture.x)}" y="${num(b.y + b.picture.y)}"`
        + ` width="${num(b.picture.w)}" height="${num(b.picture.h)}" preserveAspectRatio="xMidYMin slice"/>` : '';
    const ways = b.ways ? lines(b.ways, b.x + b.ways.x, b.y + b.ways.y, b.w - 2 * b.ways.x) : '';
    const note = b.note ? lines(b.note, b.x + b.note.x, b.y + b.note.y, b.w - 2 * b.note.x) : '';
    const screen = (b.kind === 'screen' ? ` data-screen="${b.id}"` : '') + (b.in ? ` data-in="${b.in}"` : '')
        + (b.begin >= 0 ? ` data-begin="${b.begin}"` : '');
    return `<a href="#${b.id}" data-id="${b.id}" class="${names}"${screen}><rect x="${b.x}" y="${b.y}" width="${num(b.w)}" height="${num(b.h)}" rx="8"/>`
        + `${title}${ways}${picture}${note}</a>`;
};

const stub = (s) => `<a href="#${s.to}" data-from="${s.from}" data-to="${s.to}" class="stub ${s.by}${s.inferred ? ' inferred' : ''}">`
    + `<rect x="${s.x}" y="${s.y}" width="${num(s.w)}" height="${num(s.h)}" rx="4"/>${lines(s.text, s.x, s.y + (s.h - s.text.h) / 2, s.w)}</a>`;

/* With `pan', the drawing is one group in a surface of any size, for the
   page's script to move. */
export const svg = ({ kind, width, height, boxes, arrows, stubs }, { pan = false } = {}) =>
{
    /* No screen's id has an underscore, so the page's cards can't clash. */
    const head = `head_${kind}`;
    const ends = (a) => `data-from="${a.from}" data-to="${a.to}"`;
    const paths = arrows.map((a) => `<path ${ends(a)} class="${a.by}${a.inferred ? ' inferred' : ''}" d="M${a.points.map((p) => p.join(' ')).join('L')}"`
        + ` marker-end="url(#${head})"/>`);
    /* A line shows no further than the edge of a label. */
    const labels = arrows.map((a) => `<g ${ends(a)} class="${a.by}"><rect x="${a.label.x}" y="${a.label.y}" width="${num(a.label.w)}"`
        + ` height="${num(a.label.h)}"/>${lines(a.label, a.label.x, a.label.y, a.label.w)}</g>`);
    const size = pan ? `data-w="${width}" data-h="${height}"` : `viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"`;
    const each = (which) => boxes.filter((b) => b.kind === which).map((b) => box(b, pan)).join('');
    /* Cards over lines, and labels over both. */
    const drawn = `${each('group')}${paths.join('')}${each('screen')}${stubs.map(stub).join('')}<g class="labels">${labels.join('')}</g>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" class="flow ${kind}" ${size}>`
        + `<defs><marker id="${head}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">`
        + `<path d="M0 0L8 4L0 8z"/></marker></defs>${pan ? `<g class="world">${drawn}</g>` : drawn}</svg>`;
};
