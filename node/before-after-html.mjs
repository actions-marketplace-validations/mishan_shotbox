/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * before-after-html.mjs -- the page beforeAfter() writes. It loads only its
 * own pictures and runs only its own script, and says so to the browser.
 */

import { createHash } from 'node:crypto';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const SIDES = ['Before', 'After'];
const DOUBTS = 6;
const at = (v) => `${v.width} px, ${v.theme}, ${v.textSize}% text`;
const some = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const much = (v) => v.share < 0.01 ? 'under 1% of a screen' : `${Math.round(100 * v.share)}% of a screen`;

const group = (list, key) =>
{
    const by = new Map();
    for (const v of list)
        by.set(key(v), [...by.get(key(v)) ?? [], v]);
    return [...by.values()];
};

const STYLE = `
:root { color-scheme: light dark; --back: #fff; --fore: #1c1c1e; --soft: #56565c; --card: #f3f3f5; --line: #85858c; --link: #0a56b8; --bad: #a61b1b; --on: #1c1c1e; --onfore: #fff; --void: #d9d9de }
@media (prefers-color-scheme: dark) { :root { --back: #131315; --fore: #ececef; --soft: #aeaeb6; --card: #212124; --line: #7c7c85; --link: #86b7ff; --bad: #ff9c94; --on: #ececef; --onfore: #131315; --void: #38383d } }
* { box-sizing: border-box }
body { margin: 0 auto; max-width: 1500px; padding: 12px; font: 1rem/1.45 system-ui, sans-serif; color: var(--fore); background: var(--back); overflow-wrap: anywhere }
h1 { font-size: 1.4rem; line-height: 1.2; margin: 4px 0 8px } h2 { font-size: 1.15rem; margin: 0 } p { margin: 6px 0 }
a { color: var(--link) } .soft, small { color: var(--soft) } small { font-size: .875rem }
dl { margin: 0; display: grid; grid-template-columns: auto 1fr; gap: 0 10px } dd { margin: 0 } dt { color: var(--soft) }
.bad { border: 2px solid var(--bad); border-radius: 10px; padding: 10px 12px; margin: 12px 0 } .bad h2 { color: var(--bad) }
ul, ol { margin: 6px 0; padding-left: 24px } li { margin: 6px 0 }
li a, details a { display: inline-block; padding: 3px 0 }
summary { padding: 10px 0; cursor: pointer; font-weight: 600 }
#bar { position: sticky; top: 0; z-index: 3; display: flex; flex-wrap: wrap; gap: 8px; padding: 8px 0; background: var(--back) }
fieldset { border: 0; margin: 0; padding: 0; display: flex; min-width: 0 }
legend { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%) }
label.pick { position: relative; display: flex; align-items: center; min-height: 44px; padding: 0 12px; border: 1px solid var(--line); margin-left: -1px; cursor: pointer }
label.pick:first-of-type { border-radius: 8px 0 0 8px; margin: 0 } label.pick:last-of-type { border-radius: 0 8px 8px 0 }
label.pick input { position: absolute; inset: 0; opacity: 0; margin: 0; cursor: pointer }
label.pick:has(:checked), button[aria-pressed=true] { background: var(--on); color: var(--onfore) }
label.pick:has(:focus-visible), button:focus-visible, select:focus-visible, a:focus-visible, summary:focus-visible, input:focus-visible { outline: 3px solid var(--link); outline-offset: 2px; z-index: 1 }
button, select { font: inherit; color: inherit; background: var(--back); border: 1px solid var(--line); border-radius: 8px; min-height: 44px; min-width: 44px; padding: 0 12px }
button:disabled { opacity: .45 }
select { max-width: 100% }
section.page { background: var(--card); border-radius: 12px; padding: 12px; margin: 0 0 18px; scroll-margin-top: 64px }
.stage { display: grid; margin: 8px auto; touch-action: pan-y pinch-zoom; user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent; cursor: pointer }
.side { grid-area: 1 / 1; margin: 0; min-width: 0 }
.side[hidden] { display: block !important; visibility: hidden }
.side figcaption { display: flex; padding: 4px 0; background: var(--card) }
.side figcaption b { padding: 2px 10px; border-radius: 6px; font-size: .875rem; background: #1c1c1e; color: #fff; border: 1px solid #fff }
.side.after figcaption b { background: #ffd54a; color: #1c1c1e; border-color: #1c1c1e }
.win { position: relative; overflow: hidden; border: 1px solid var(--line); background: repeating-linear-gradient(45deg, var(--void) 0 6px, var(--card) 6px 12px) }
.pic { position: absolute; background: var(--card) }
.pic img { display: block; width: 100%; height: 100%; -webkit-user-drag: none }
.note { position: absolute; inset: 0; display: flex; flex-wrap: wrap; gap: 4px 12px; align-content: center; align-items: center; justify-content: center; margin: 0; padding: 8px; color: var(--soft); background: var(--card) }
.note:empty, .win:has(.note:not(:empty)) .mark { display: none }
.mark { position: absolute; outline: 2px solid #e0219b; box-shadow: 0 0 0 3px #fff; pointer-events: none }
[data-how=slide] .side.after figcaption { justify-content: end }
[data-how=slide] .stage { cursor: ew-resize }
[data-how=both] .stage { grid-template-columns: 1fr 1fr; gap: 12px; cursor: auto } [data-how=both] .side.after { grid-column: 2 }
.hand { position: sticky; bottom: 0; z-index: 2; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: center; padding: 8px 0; background: var(--card) }
.hand input { width: 100%; height: 44px; margin: 0; accent-color: var(--link) }
.hand button svg { display: block; margin: auto }
#say { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%) }
[hidden] { display: none !important }
body:not([data-how=flip]) .tap { display: none }
@media (max-width: 799px) { .wide { display: none !important } }
`;

/* Runs in the page. What's from the app or the caller goes in as text only. */
const script = () =>
{
    const { changed } = JSON.parse(document.getElementById('data').textContent);
    const PAD = 60, NARROWEST = 390, LOWEST = 200;
    const make = (tag, props = {}, ...inside) =>
    {
        const { style, ...rest } = props, e = document.createElement(tag);
        Object.assign(e, rest);
        Object.assign(e.style, style);
        e.append(...inside);
        return e;
    };
    /* One for the page, or a press that draws every card would say them all. */
    const cards = [], say = document.getElementById('say'), wide = matchMedia('(min-width: 800px)');
    const choice = (name) => document.querySelector(`input[name=${name}]:checked`).value;

    for (const root of document.querySelectorAll('section.page'))
    {
        const views = changed.filter((v) => v.page === changed[root.dataset.first].page);
        /* On a phone, one that can be read there, if any changed. */
        let view = views.find((v) => wide.matches || v.wide < 2 * innerWidth) ?? views[0], place = 0, side = 1;

        const names = ['Before', 'After'], label = (e, words) => { e.setAttribute('aria-label', `${words}: ${view.page}`); return e; };
        const wins = names.map(() => make('div', { className: 'win' }));
        const sides = names.map((name, s) => make('figure', { className: `side ${name.toLowerCase()}` },
            make('figcaption', {}, make('b', { textContent: name })), wins[s]));
        const stage = make('div', { className: 'stage' }, ...sides);
        const pick = names.map((name, s) => label(make('button', { type: 'button', textContent: name, onclick: () => show(s) }), name));
        const slider = make('input', { type: 'range', min: 0, max: 100, value: 50, oninput: () => slide(slider.value) });
        label(slider, 'How much of the picture is before');
        const arrow = (step, words, d) =>
        {
            const b = make('button', { type: 'button', onclick: () => { place += step; draw(); say.textContent = `${which.textContent}: ${where.textContent}`; } });
            label(b, words);
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            for (const [k, v] of Object.entries({ width: 20, height: 20, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.5, 'aria-hidden': 'true' }))
                svg.setAttribute(k, v);
            line.setAttribute('d', d);
            svg.append(line);
            b.append(svg);
            return b;
        };
        const back = arrow(-1, 'Previous change', 'M13 3 6 10l7 7'), next = arrow(1, 'Next change', 'M7 3l7 7-7 7');
        const where = make('p'), which = make('span'), notes = make('div'), whole = make('p');

        /* A picture and what's said till it's there, which are kept, so that a
           press doesn't load it again. Its size is on it before it's loaded: a
           browser that loads what's near the window finds one of no height far
           off, as its place is far down it. Nor is it drawn later than the rest
           once it's loaded, as one decoded meanwhile is. */
        const pictures = new Map();
        const picture = (s) =>
        {
            const src = view.pictures[s], kept = pictures.get(src);
            if (kept)
                return kept;
            const note = make('div', { className: 'note', textContent: 'Loading' });
            const img = make('img', { loading: 'lazy', decoding: 'sync', draggable: false, alt: `${names[s]}: ${view.page}, ${view.at}`, src,
                onload: () => note.replaceChildren(),
                onerror: () => note.replaceChildren('This picture didn\'t load.', label(make('button', { type: 'button', textContent: 'Try again',
                    /* Not a tap on the picture, to see the other side. */
                    onpointerdown: (e) => e.stopPropagation(),
                    onclick: () => { note.textContent = 'Loading'; img.src = src; } }), 'Try again')) });
            const made = [make('div', { className: 'pic' }, img), note];
            pictures.set(src, made);
            return made;
        };
        const show = (s) =>
        {
            const how = document.body.dataset.how;
            side = s;
            sides.forEach((e, n) => { e.hidden = how === 'flip' && n !== s; });
            pick.forEach((b, n) => b.setAttribute('aria-pressed', n === s));
        };
        const slide = (n) =>
        {
            slider.value = n;
            sides[1].style.clipPath = document.body.dataset.how === 'slide' ? `inset(0 0 0 ${slider.value}%)` : '';
        };
        const percent = (n, of) => `${100 * n / of}%`;
        const draw = () =>
        {
            const how = document.body.dataset.how, { places } = view, at = places[place];
            root.dataset.screen = `${view.page}, ${view.at}`;
            const near = choice('zoom') === 'near';
            const width = near ? Math.min(view.wide, Math.max(NARROWEST, at.width + 2 * PAD)) : view.wide;
            const x = near ? Math.min(view.wide - width, Math.max(0, at.x + (at.width - width) / 2)) : 0;
            /* The same above it on both sides, so what's round it doesn't move. */
            const above = near ? Math.min(PAD, at.before.y, at.after.y) : 0;
            const height = near ? Math.min(Math.max(...view.heights), Math.max(LOWEST, above + Math.max(at.before.height, at.after.height) + PAD)) : Math.max(...view.heights);

            stage.style.maxWidth = how === 'both' ? `${2 * width + 12}px` : `${width}px`;
            for (const [s, key] of ['before', 'after'].entries())
            {
                const y = near ? at[key].y - above : 0;
                const [pic, note] = picture(s);
                Object.assign(pic.style, { left: percent(-x, width), top: percent(-y, height), width: percent(view.widths[s], width), height: percent(view.heights[s], height) });
                wins[s].style.aspectRatio = `${width} / ${height}`;
                wins[s].replaceChildren(pic, note, ...places.map((p) => make('div', { className: 'mark',
                    style: { left: percent(p.x - x, width), top: percent(p[key].y - y, height), width: percent(p.width, width), height: percent(p[key].height, height) } })));
            }

            const kind = at.before.height < 8 && at.after.height > 8 ? 'added' : at.after.height < 8 && at.before.height > 8 ? 'gone' : 'changed';
            const box = kind === 'gone' ? at.before : at.after;
            where.textContent = near ? `${kind[0].toUpperCase()}${kind.slice(1)}: ${at.width} x ${box.height} px, ${box.y} px down${view.stop ? ' the window' : ''}` : `${places.length + view.more} ${places.length + view.more === 1 ? 'place' : 'places'} outlined`;
            which.textContent = `${place + 1} of ${places.length}${view.more ? ` (and ${view.more} more)` : ''}`;
            for (const e of [back, which, next])
                e.hidden = !near || places.length < 2;
            back.disabled = !place;
            next.disabled = place >= places.length - 1;
            pick.forEach((b) => { b.hidden = how !== 'flip'; });
            slider.hidden = how !== 'slide';
            hand.hidden = how === 'both' && back.hidden;
            notes.replaceChildren(...view.said.map((t) => make('p', {}, make('small', { textContent: t }))));
            whole.replaceChildren(...names.flatMap((name, s) => [s ? ' - ' : 'Whole picture: ', make('a', { href: view.pictures[s], textContent: name.toLowerCase() })]));
            slide(slider.value);
            show(side);
        };

        const hand = make('div', { className: 'hand' }, slider, ...pick, back, which, next);
        const select = make('select', { onchange: () => { view = views[select.value]; place = 0; draw(); } },
            ...views.map((v, n) => make('option', { value: n, selected: v === view, textContent: `${v.at} - ${v.much.replace(' of a screen', '')}` })));
        /* With one there's nothing to choose. */
        label(select, `Changed in ${views.length} views`);
        const chosen = views.length > 1 ? make('label', {}, make('small', { textContent: `Changed in ${views.length} views: ` }), select)
            : make('small', { textContent: `${view.at} - ${view.much}` });

        let from = null;
        const along = (e) => { const r = stage.getBoundingClientRect(); slide(Math.min(100, Math.max(0, 100 * (e.clientX - r.left) / r.width))); };
        stage.onpointerdown = (e) =>
        {
            if (e.button || !e.isPrimary)
                from = null;
            else
                from = { x: e.clientX, y: e.clientY };
            if (from && document.body.dataset.how === 'slide')
            {
                stage.setPointerCapture(e.pointerId);
                along(e);
            }
        };
        stage.onpointermove = (e) => { if (from && document.body.dataset.how === 'slide') along(e); };
        stage.onpointercancel = () => { from = null; };
        stage.onpointerup = (e) =>
        {
            const down = from;
            from = null;
            if (!down || document.body.dataset.how !== 'flip')
                return;
            const x = e.clientX - down.x, y = e.clientY - down.y;
            /* The next picture comes from the right, as in any album. */
            if (Math.abs(x) > 30 && Math.abs(x) > Math.abs(y))
                show(x < 0 ? 1 : 0);
            else if (Math.hypot(x, y) < 10)
                show(1 - side);
        };

        root.querySelector('.plain').remove();
        root.append(make('p', {}, chosen), where, make('div', {}, stage, hand), notes, whole);
        cards.push(draw);
    }

    const all = () =>
    {
        if (!wide.matches && choice('how') === 'both')
            document.querySelector('input[name=how][value=flip]').checked = true;
        document.body.dataset.how = choice('how');
        cards.forEach((draw) => draw());
    };
    const bar = document.getElementById('bar');
    if (!bar)
        return;
    document.querySelector(`input[name=how][value=${wide.matches ? 'both' : 'flip'}]`).checked = true;
    wide.onchange = all;
    bar.onchange = all;
    bar.hidden = false;
    all();
};

const pick = (name, legend, choices) => `<fieldset><legend>${legend}</legend>${choices.map(([value, words, cls = ''], n) =>
    `<label class="pick ${cls}"><input type="radio" name="${name}" value="${value}"${n ? '' : ' checked'}>${words}</label>`).join('')}</fieldset>`;

export const reportHtml = ({ title, versions, date, changed, same, missing, doubted, accepted, bytes, pages, time }) =>
{
    const cards = group(changed, (v) => v.page), views = [...changed, ...same, ...missing];
    const link = (v, s) => `<a href="${v.pictures[s]}">${esc(at(v))}</a>`;
    /* A list of thirty rows that scroll says no more than of a few. */
    const doubts = (v) => [...v.doubts.slice(0, DOUBTS).map(({ side, doubt }) => `${side === null ? '' : `${SIDES[side].toLowerCase()}, `}${doubt}`),
        ...v.doubts.length > DOUBTS ? [`and ${v.doubts.length - DOUBTS} more, which the run's own text has`] : []];
    /* A view by its one picture, or by both. */
    const pair = (v) => v.pictures[0] === v.pictures[1] ? link(v, 1)
        : `${esc(at(v))} (${v.pictures.map((p, s) => p && `<a href="${p}">${SIDES[s].toLowerCase()}</a>`).filter(Boolean).join(', ')})`;
    const unsure = group(doubted, (v) => JSON.stringify([v.page, doubts(v)])).map((l) =>
        `<li><b>${esc(l[0].page)}</b>${l.some((v) => v.pixels) ? ' (changed)' : ''}: ${esc(doubts(l[0]).join('; '))}<br><small>${l.map(pair).join('; ')}</small></li>`);
    const count = (list) => new Set(list.map((v) => v.page)).size;
    const masks = group([...new Set([...views, ...doubted])].flatMap((v) => v.masks), (m) => JSON.stringify([m.selector, m.reason]))
        .map((l) => ({ ...l[0], count: Math.max(...l.map((m) => Math.max(...m.counts))), views: l.filter((m) => m.counts.some(Boolean)).length }));

    const lost = group(missing, (v) => JSON.stringify([v.page, v.failed])).map((l) =>
        `<li><b>${esc(l[0].page)}</b>: ${l[0].failed.map((f, s) => f && `${SIDES[s].toLowerCase()}: ${esc(f)}`).filter(Boolean).join('; ')}
${l[0].pictures.map((p, s) => p && `<br><small>${SIDES[s]}: ${l.map((v) => link(v, s)).join('; ')}</small>`).filter(Boolean).join('') || `<br><small>${l.map((v) => esc(at(v))).join('; ')}</small>`}</li>`);

    const data = JSON.stringify({ changed: changed.map((v) => ({
        page: v.page, at: at(v), much: much(v), pictures: v.pictures, wide: Math.max(...v.widths), widths: v.widths, heights: v.heights, places: v.places, stop: Boolean(v.stop), more: v.more,
        said: [
            ...v.stop ? [`The picture of the whole page has no difference. This is the window scrolled ${v.stop.y} px down${v.stop.x ? `, ${v.stop.x} across` : ''}${v.stop.count > 1 ? `, the most changed of ${v.stop.count} such pictures` : ''}.`] : [],
            ...v.heights[0] !== v.heights[1] ? [`The page is ${v.heights[1]} px long; it was ${v.heights[0]}.`] : [],
            ...doubts(v).map((d) => `In doubt: ${d}.`),
            ...v.rounding.length ? [`${some(v.rounding.length, 'row')} one pixel high, the same as the one beside, taken for rounding and not counted: ${v.rounding.slice(0, 5).join(', ')}${v.rounding.length > 5 ? ' ...' : ''} px down.`] : [],
            ...v.masks.filter((m) => m.counts.some(Boolean)).map((m) => `Masked: ${m.selector} (${m.counts[0] === m.counts[1] ? m.counts[0] : `${m.counts[0]} before, ${m.counts[1]} after`}), ${m.reason}.`),
        ],
    })) }).replaceAll('<', '\\u003c');
    const run = `(${script})();`, hash = (s) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;
    const policy = `default-src 'none'; img-src 'self' file:; style-src ${hash(STYLE)}; script-src ${hash(run)}; base-uri 'none'; form-action 'none'`;

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${STYLE}</style>
</head>
<body data-how="flip">
<header>
<h1>${esc(title)}</h1>
<dl>${versions.map((v, s) => v && `<dt>${SIDES[s]}</dt><dd>${esc(v)}</dd>`).filter(Boolean).join('')}${date && `<dt>Date</dt><dd>${esc(date)}</dd>`}</dl>
<p><b>${changed.length ? `${cards.length} of ${some(pages, 'page')} changed` : same.length ? `No difference found in ${some(same.length, 'view')} of ${some(count(same), 'page')}` : 'No page was compared without a doubt'}</b>${lost.length ? `, <b>${count(missing)} not drawn on both sides</b>` : ''}${doubted.length ? `, <b>${some(count(doubted), 'page')} can't be vouched for</b>` : ''}.${changed.length ? ' <span class="soft">Most changed first.</span>' : ''}</p>
</header>
<main>
${lost.length ? `<section class="bad"><h2>Not drawn on both sides</h2><ul>${lost.join('\n')}</ul></section>` : ''}
${unsure.length ? `<details class="bad"${unsure.length > 3 ? '' : ' open'}><summary>${some(count(doubted), 'page')} can't be vouched for</summary><p>Their pictures may be unfinished, or not show it all, so one with no difference in them may have changed.</p><ul>${unsure.join('\n')}</ul></details>` : ''}
${cards.length > 3 ? `<details><summary>The ${cards.length} pages that changed</summary><ol>${cards.map((l, n) => `<li><a href="#page-${n + 1}">${esc(l[0].page)}</a> <small>${much(l[0])}</small></li>`).join('\n')}</ol></details>` : ''}
${cards.length ? `<div id="bar" hidden>${pick('how', 'How to compare', [['flip', 'Flip'], ['slide', 'Slider'], ['both', 'Side by side', 'wide']])}${pick('zoom', 'How much to show', [['near', 'Change'], ['whole', 'Whole page']])}</div>
<p class="soft tap"><small>Tap a picture, or swipe it, to see the other side.</small></p>` : ''}
${cards.map((l, n) => `<section class="page" id="page-${n + 1}" data-screen="${esc(l[0].page)}" data-first="${changed.indexOf(l[0])}"><h2>${esc(l[0].page)}</h2><p class="plain">${l.map(pair).join('; ')}</p></section>`).join('\n')}
${same.length ? `<details><summary>No difference found in ${some(same.length, 'view')}</summary><ul>${group(same, (v) => v.page).map((l) => `<li><b>${esc(l[0].page)}</b>${cards.some((c) => c[0].page === l[0].page) ? ' (but changed in others)' : ''}: ${l.map((v) => link(v, 1)).join('; ')}</li>`).join('\n')}</ul></details>` : ''}
<details${masks.length || accepted.length ? ' open' : ''}><summary>What was left out, and how it was made</summary>
${masks.length ? `<p>Masked (gray in the pictures) and not compared, nor 2 px round it:</p><ul>${masks.map((m) => `<li><code>${esc(m.selector)}</code>: ${esc(m.reason)} <small>(${m.count ? `up to ${m.count} in a view, in ${some(m.views, 'view')}` : 'nothing anywhere matches it'})</small></li>`).join('\n')}</ul>` : '<p>Nothing was masked.</p>'}
${accepted.length ? `<p>Doubts whoever ran this takes for granted:</p><ul>${accepted.map((a) => `<li><code>${esc(a.doubt)}</code>: ${esc(a.reason)} <small>(${a.views ? `in ${some(a.views, 'view')}` : 'there was no such doubt'})</small></li>`).join('\n')}</ul>` : ''}
<p>Animations were ended or held before each picture, and the page's random numbers were the same on both sides. ${time ? `Its clock ran from a minute before ${esc(time)} as it loaded, then stood still, but for 0.6 s at each place the page was scrolled to: a time or a count it wrote while it loaded may differ by some seconds.` : 'Its clock was left alone, so what tells the time may differ.'} A screen is the width by the height of the window; how much changed is how many pixels differ, against that.</p>
<p>Not counted as a change: rows that only moved up or down; a color one level off in 255; and, beside another change, a single row of the background more or less, which is rounding. Any other such row is told on its card. What was compared is a picture of the whole page, to 16,000 px, and where that has no difference, of the window at every half of its height going down, and once more on the way up; where the whole page changed, more may have than is outlined. Not looked at: what shows between those places, or at other moments of what moves; what a box cuts off with no way to scroll to it; and what takes a press, a pointer or the focus, such as a menu or a tooltip.</p>
<p>The pictures are ${(bytes / 1e6).toFixed(1)} MB of WebP, one pixel to a CSS pixel: exact, or quality 80 where that is smaller. They were compared before that.</p>
</details>
</main>
<p id="say" role="status"></p>
<script type="application/json" id="data">${data}</script>
<script>${run}</script>
</body>
</html>
`;
};
