/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * doc.mjs -- a checked flow as one page that needs no script: its diagram,
 * and a card for every screen with its pictures and its ways in and out. On a
 * wide screen the diagram is the expanded one and the cards are a grid. With
 * a script, there's also a canvas of the screens (canvas.mjs).
 */

import { createHash } from 'node:crypto';

import { board, script, STYLE as CANVAS, TABS } from './canvas.mjs';
import { LINK } from './model.mjs';
import { esc, STYLE as DRAWING } from './svg.mjs';

/* Ways in shown before the rest are folded away. */
const COMES_FROM = 5;
/* The diagram's smallest text, and the least it may be shrunk to. */
const TEXT_PX = 12, LEAST_PX = 11;

const STYLE = `:root { color-scheme: light dark; --bg: #fff; --fg: #17171c; --mut: #5b5b66; --line: #c9c9d2; --box: #f1f1f5;
  --ok: #e2f3e6; --problem: #fdf0d8; --link: #1b55c4 }
@media (prefers-color-scheme: dark) { :root { --bg: #141418; --fg: #ececf1; --mut: #a5a5b0; --line: #4a4a55; --box: #22222a;
  --ok: #17331f; --problem: #3a2e14; --link: #8fb4ff } }
body { margin: 0 auto; max-width: 40rem; padding: 12px; font: 1rem/1.45 system-ui, sans-serif; background: var(--bg);
  color: var(--fg); overflow-wrap: anywhere }
a { color: var(--link) }
:focus-visible { outline: 3px solid var(--link); outline-offset: 2px }
nav a, .go a, .variants a, summary { display: block; box-sizing: border-box; min-height: 44px; padding: 10px 0 }
.drawing { overflow-x: auto; border: 1px solid var(--line); border-radius: 8px; width: calc(100vw - 32px);
  margin-left: calc(50% - 50vw + 16px); box-sizing: border-box }
.drawing svg { display: block; height: auto; margin: 0 auto }
.mut { color: var(--mut); font-size: 0.875rem }
article { border: 1px solid var(--line); border-radius: 8px; padding: 12px; margin: 16px 0 }
article.good { background: var(--ok) }
article.problem { background: var(--problem) }
article h3 { margin: 8px 0 }
article ul.go { list-style: none; padding: 0; margin: 4px 0 }
.shot { display: block; margin: 0 auto; max-width: 390px }
.shot img { display: block; width: 100%; height: auto; border: 1px solid var(--line) }
.shot.wide, .drawing.expanded { display: none }
.variants { display: flex; flex-wrap: wrap; gap: 0 20px }
.variants a { min-width: 44px }
@media (min-width: 1100px) {
body { max-width: none }
header { max-width: 40rem }
.drawing.overview { display: none }
.drawing.expanded { display: block }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(560px, 1fr)); gap: 16px; align-items: start }
.cards article { margin: 0 }
.shots { display: flex; gap: 12px; align-items: flex-start; justify-content: center }
.shot { margin: 0; flex: 0 1 220px }
.shot.wide { display: block; order: -1; flex: 1 1 0; max-width: none }
}
`;

/* The views a flow calls a phone's and a wide screen's. */
export const views = (flow) => ({
    phone: { width: 390, theme: 'light', textSize: 100, ...flow.pictures?.phone },
    wide: { width: 1280, theme: 'light', textSize: 100, ...flow.pictures?.wide },
});

/* Of a screen's pictures: the one its card shows first, the phone's view or
   else the narrowest; the wide one beside it, if there is another; and all
   the rest but the first. */
export const choose = (found, { phone, wide }) =>
{
    const nearest = (want) => (a, b) =>
    {
        const rank = (p) => [p.width !== want.width, p.width, p.theme !== want.theme, p.textSize !== want.textSize].map(Number);
        return rank(a).map((v, n) => v - rank(b)[n]).find(Boolean) ?? 0;
    };
    const [first, ...others] = [...found].sort(nearest(phone));
    const [second] = others.filter((p) => p.width === wide.width).sort(nearest(wide));
    return { first, second: first?.width === wide.width ? undefined : second, others };
};

const viewLabel = (p, phone, wide, plain = 'This view') =>
{
    const words = [p.width === phone.width ? '' : p.width === wide.width ? 'wide' : `${p.width} px`,
        p.theme === phone.theme ? '' : p.theme, p.textSize === phone.textSize ? '' : `${p.textSize}% text`].filter(Boolean).join(' ');
    return words ? words[0].toUpperCase() + words.slice(1) : plain;
};

/* `pictures' is each screen's, as the checks chose them, each with the `href'
   it was copied to and, where a card shows it, its `thumb' { href, w, h }.
   `drawings' are the four of layout.mjs as SVG; `width' is the overview's. */
export const render = ({ flow, pictures, labels, drawings, width, summary, warnings, version, date }) =>
{
    const screens = flow.groups.flatMap((g) => g.screens.map((s) => ({ ...s, group: g })));
    const titles = new Map([...flow.groups, ...screens].map((s) => [s.id, s.title]));
    const sizes = views(flow), { phone, wide } = sizes;

    const plain = (text) => text.replace(LINK, (_, id) => titles.get(id));
    const rich = (text) => text.split(LINK).map((part, n) => n % 2 ? `<a href="#${part}">${esc(titles.get(part))}</a>` : esc(part)).join('');
    const prose = (text) => (text ?? '').split(/\n\s*\n/).filter((p) => p.trim()).map((p) => `<p>${rich(p.trim())}</p>`).join('');
    const marks = (a) => [a.by === 'system' && 'the system', a.by === 'other' && 'someone else', a.inferred && 'inferred']
        .filter(Boolean).map((m) => ` <span class="mut">(${m})</span>`).join('');
    const way = (to, text, a) => `<li><a href="#${to}">${text}${marks(a)}</a></li>`;

    /* Who leads to each id. A group's own arrows are told once for the group. */
    const from = new Map();
    const comes = (a, source, text) => from.set(a.to, [...from.get(a.to) ?? [], way(source, `${esc(text)}: ${esc(plain(a.say))}`, a)]);
    for (const a of flow.start)
        from.set(a.to, [...from.get(a.to) ?? [], `<li>Start: ${esc(plain(a.say))}</li>`]);
    for (const g of flow.groups)
    {
        for (const a of g.go ?? [])
            comes(a, g.id, `Any of ${g.title}`);
        for (const s of g.screens)
            for (const a of s.go ?? [])
                if (a.to !== s.id)
                    comes(a, s.id, s.title);
    }
    const comesFrom = (id) =>
    {
        const all = from.get(id) ?? [];
        const rest = all.slice(COMES_FROM);
        return all.length ? `<p class="mut">Comes from</p><ul class="go">${all.slice(0, COMES_FROM).join('')}</ul>`
            + (rest.length ? `<details><summary>${rest.length} more</summary><ul class="go">${rest.join('')}</ul></details>` : '') : '';
    };

    const card = (s) =>
    {
        const found = pictures.get(s.id) ?? [];
        const { first, second, others } = choose(found, sizes);
        const source = (p) => p.source === labels[0] ? '' : ` (${esc(p.source)})`;
        const link = (p, mode, more) => `<a class="shot${more}" data-mode="${mode}" data-label="${esc(viewLabel(p, phone, wide, 'Phone'))}${source(p)}" href="${esc(p.href)}">`
            + `<img src="${esc(p.thumb.href)}" width="${Number(p.thumb.w)}" height="${Number(p.thumb.h)}"`
            + ` alt="${esc(s.title)}, as it looks${more ? ' on a wide screen' : ''}" loading="lazy"></a>`;
        let shot = `<p class="mut none">${s.noShot === undefined ? 'No picture yet' : `No picture: ${rich(s.noShot)}`}</p>`;
        if (first)
            shot = `<div class="shots">${link(first, first.width === wide.width ? 'wide' : 'phone', '')}${second ? link(second, 'wide', ' wide') : ''}</div>`
                + (source(first) ? `<p class="mut">Picture from${source(first)}</p>` : '');
        const ways = [...s.go ?? [], ...s.group.go ?? []].map((a) => way(a.to, `${esc(plain(a.say))} &rarr; ${esc(titles.get(a.to))}`, a));
        const variants = others.filter((p) => p !== second)
            .map((p) => `<a href="${esc(p.href)}">${esc(viewLabel(p, phone, wide))}${source(p)}</a>`);
        /* The wide picture's link, which a phone has no card picture for. */
        if (second)
            variants.unshift(`<a class="narrow" href="${esc(second.href)}">${esc(viewLabel(second, phone, wide))}${source(second)}</a>`);
        const doubts = found.flatMap((p) => p.doubts.map((d) => `<p class="mut">In doubt, ${esc(viewLabel(p, phone, wide))}: ${esc(String(d))}</p>`));
        return `<article id="${s.id}" data-screen="${s.id}" class="${s.tone ?? s.group.tone ?? ''}"><h3>${esc(s.title)}</h3>${shot}${prose(s.about)}`
            + (s.widths && !s.widths.includes(wide.width) ? '<p class="mut">Shown on phones only</p>' : '')
            + (ways.length ? `<ul class="go out">${ways.join('')}</ul>` : '')
            + (s.end === undefined ? '' : `<p>Ends here: ${rich(s.end)}</p>`)
            + (s.unreached === undefined ? '' : `<p>Nothing leads here: ${rich(s.unreached)}</p>`)
            + comesFrom(s.id)
            + (variants.length ? `<p class="variants">${variants.join('')}</p>` : '')
            + `${doubts.join('')}</article>`;
    };

    const groups = flow.groups.map((g) => `<section id="${g.id}"><h2>${esc(g.title)}</h2>${prose(g.about)}${comesFrom(g.id)}`
        + `<div class="cards">${g.screens.map((s) => card({ ...s, group: g })).join('')}</div></section>`).join('');
    const arrows = screens.flatMap((s) => [...s.go ?? [], ...s.group.go ?? []]);
    const legend = [arrows.some((a) => a.by === 'other') && 'dashed line: someone else', arrows.some((a) => a.by === 'system') && 'italic: the system',
        arrows.some((a) => a.inferred) && 'dotted line: inferred, not seen to happen', 'heavy border: where people come in'].filter(Boolean);
    const questions = flow.questions?.length
        ? `<h2>Open questions</h2><ol>${flow.questions.map((q) => `<li>${rich(q)}</li>`).join('')}</ol>` : '';

    const style = STYLE + DRAWING + CANVAS
        + `.overview svg { width: 100%; max-width: ${width}px; min-width: ${Math.ceil(width * LEAST_PX / TEXT_PX)}px }\n`;
    const code = `(${script})();`;
    const hash = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
    const policy = `default-src 'none'; style-src ${hash(style)}; script-src ${hash(code)}; img-src 'self' file:; base-uri 'none'; form-action 'none'`;
    const warned = warnings.length
        ? `<ul class="mut">${warnings.map((w) => `<li>${esc(`${w.code}: ${w.message}`)}</li>`).join('')}</ul>` : '';
    const stamp = [version, date].filter(Boolean).map(esc).join(', ');
    const diagram = (name, label) => `<div class="drawing ${name}" tabindex="0" role="region" aria-label="${label}">${drawings[name]}</div>`;
    return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">`
        + `<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(flow.title)}</title><style>${style}</style></head>`
        + `<body>${TABS}<div id="doc_"><header><h1>${esc(flow.title)}</h1><p class="mut">${esc(summary)}${stamp && `. ${stamp}`}</p>${warned}${prose(flow.about)}</header>`
        + `<main>${diagram('overview', 'Diagram')}${diagram('expanded', 'Diagram of every screen')}<p class="mut">${legend.join('; ')}.</p>`
        + `<nav aria-label="Groups">${flow.groups.map((g) => `<a href="#${g.id}">${esc(g.title)}</a>`).join('')}</nav>`
        + `${groups}${questions}</main></div>${board(esc(flow.title), drawings['canvas-phone'] + drawings['canvas-wide'])}<script>${code}</script></body></html>\n`;
};
