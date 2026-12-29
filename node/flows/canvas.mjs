/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * canvas.mjs -- the page's Canvas tab: its markup, its style and its script,
 * which pans and zooms a drawing, selects a screen and opens it. What the
 * dialog shows is read from the screen's card, so nothing is said twice.
 * Ids with an underscore are the page's own: no screen's id has one.
 */

export const STYLE = `.tabs, .tools { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 0 0 8px }
[hidden] { display: none !important }
button { min-width: 44px; min-height: 44px; font: inherit; color: var(--fg); background: var(--box); border: 1px solid var(--line);
  border-radius: 8px; cursor: pointer }
button:disabled { opacity: 0.45; cursor: default }
button[aria-pressed="true"] { border: 2px solid var(--link); font-weight: 700 }
body.canvas { max-width: none; margin: 0; box-sizing: border-box; height: 100dvh; display: flex; flex-direction: column }
#canvas_ { flex: 1; display: flex; flex-direction: column; min-height: 0 }
#canvas_ h1 { margin: 0 0 8px; font-size: 1.1rem }
.stage { position: relative; overflow: hidden; flex: 1; min-height: 320px; touch-action: none;
  cursor: grab; user-select: none; -webkit-user-select: none; border: 1px solid var(--line); border-radius: 8px }
.stage svg { position: absolute; inset: 0; width: 100%; height: 100% }
.stage svg.off { display: none }
.stage a { cursor: pointer }
/* Seen small, a line keeps its width on the screen and a label stays dark. */
.stage .flow path[data-from] { stroke: var(--fg); vector-effect: non-scaling-stroke }
.stage .flow .labels text { font-weight: 600 }
.stage a.sel > rect, .stage a:focus-visible > rect { stroke: var(--link); stroke-width: 3; vector-effect: non-scaling-stroke }
.stage .flow path.lit { stroke: var(--link); stroke-width: 2.5 }
.picking a:not(.lit), .picking path[data-from]:not(.lit), .picking .labels g:not(.lit) { opacity: 0.45 }
@media (min-width: 1100px) { .narrow { display: none !important } }
@media print { #canvas_, #tabs_ { display: none !important } #doc_ { display: block !important } body.canvas { display: block; height: auto } }
dialog { box-sizing: border-box; width: min(1320px, 96vw); max-height: 94vh; overflow: auto; padding: 12px; color: var(--fg);
  background: var(--bg); border: 1px solid var(--line); border-radius: 10px }
dialog::backdrop { background: rgb(0 0 0 / 0.6) }
dialog h2 { margin: 4px 0; font-size: 1.2rem }
dialog p a { display: inline-block; min-width: 44px; line-height: 44px }
dialog ul { list-style: none; padding: 0 }
dialog li button { width: 100%; text-align: left; margin: 2px 0 }
dialog img { display: block; max-width: 100%; height: auto; margin: 8px auto 0; border: 1px solid var(--line) }
`;

export const TABS = '<nav class="tabs" id="tabs_" aria-label="Views" hidden>'
    + '<button type="button" data-tab="doc" aria-pressed="true">Document</button>'
    + '<button type="button" data-tab="canvas" aria-pressed="false">Canvas</button></nav>';

/* `title' is already escaped. */
export const board = (title, drawings) => `<main id="canvas_" hidden><h1>${title}</h1>`
    + '<div class="tools"><button type="button" data-mode="phone">Phone</button><button type="button" data-mode="wide">Desktop</button>'
    + '<button type="button" id="fit_">Fit</button><button type="button" id="out_" aria-label="Zoom out">-</button>'
    + '<button type="button" id="in_" aria-label="Zoom in">+</button><button type="button" id="open_" disabled>Open</button>'
    + '<span class="mut narrow">Best on a wide screen.</span></div>'
    + `<div class="stage" id="stage_" tabindex="0" role="region" aria-label="Canvas: arrow keys pan, plus and minus zoom, 0 fits">${drawings}</div></main>`
    + '<dialog id="box_" aria-labelledby="title_"><button type="button" id="close_">Close</button><h2 id="title_"></h2>'
    + '<p><a id="card_">Its card</a></p><ul id="ways_"></ul><div class="tools" id="views_"></div><div id="picture_"></div></dialog>';

/* Runs in the page, from its own source: it may name nothing outside itself. */
export const script = () =>
{
    const $ = (s) => document.querySelector(s), all = (s, e = document) => [...e.querySelectorAll(s)];
    const tabs = $('#tabs_'), doc = $('#doc_'), board = $('#canvas_'), stage = $('#stage_'), box = $('#box_'), opener = $('#open_');
    const wide = matchMedia('(min-width: 1100px)');
    /* The scale at which a drawing's text can be read. */
    const READABLE = 0.7;
    let mode = wide.matches ? 'wide' : 'phone', at = { x: 0, y: 0, k: 1 }, picked = null, fitted = false;
    const drawing = () => $(`.flow.canvas-${mode}`);
    const node = (id) => drawing().querySelector(`a[data-id="${id}"]`);

    const apply = () => drawing().querySelector('.world').setAttribute('transform', `translate(${at.x} ${at.y}) scale(${at.k})`);
    const whole = () =>
    {
        const { w, h } = drawing().dataset;
        return Math.min(stage.clientWidth / w, stage.clientHeight / h) * 0.98;
    };
    const zoom = (f, cx = stage.clientWidth / 2, cy = stage.clientHeight / 2) =>
    {
        /* A large flow fits only below the usual least. */
        const k = Math.min(2, Math.max(Math.min(0.04, whole()), at.k * f)), r = k / at.k;
        at = { x: cx - (cx - at.x) * r, y: cy - (cy - at.y) * r, k };
        apply();
    };
    const fit = () =>
    {
        const { w, h } = drawing().dataset, k = Math.min(2, whole());
        at = { x: (stage.clientWidth - w * k) / 2, y: (stage.clientHeight - h * k) / 2, k };
        apply();
    };

    /* A small flow whole; a large one where people begin, its text readable:
       all of the starts if they can be seen at once, else where the first is. */
    const begin = () =>
    {
        if (whole() >= READABLE)
            return fit();
        const box = (r) => ({ x: r.x.baseVal.value, y: r.y.baseVal.value, w: r.width.baseVal.value, h: r.height.baseVal.value });
        const starts = all('a[data-begin]', drawing()).sort((a, b) => a.dataset.begin - b.dataset.begin)
            .map((a) => box(a.querySelector('rect'))), [first] = starts;
        const left = Math.min(...starts.map((s) => s.x)), right = Math.max(...starts.map((s) => s.x + s.w));
        const top = Math.min(...starts.map((s) => s.y)), foot = Math.max(...starts.map((s) => s.y + s.h));
        const { x, y, w } = (right - left) * READABLE <= stage.clientWidth && (foot - top) * READABLE <= stage.clientHeight - 16
            ? { x: left, y: top, w: right - left } : first;
        at = { x: w * READABLE <= stage.clientWidth ? stage.clientWidth / 2 - (x + w / 2) * READABLE : 16 - x * READABLE,
            y: 16 - y * READABLE, k: READABLE };
        apply();
    };

    /* Its own lines, which for a screen in a group are the group's, and the
       boxes at their ends and on its card stay as they are; the rest dims. */
    const select = (id, center) =>
    {
        picked = id;
        const svg = drawing(), one = id && node(id);
        all('.lit, .sel', svg).forEach((e) => e.classList.remove('lit', 'sel'));
        svg.classList.toggle('picking', !!one);
        /* Never shown or hidden: that could move the drawing under a pointer. */
        opener.disabled = !one?.classList.contains('screen');
        if (!one)
            return;
        one.classList.add('sel');
        const own = one.dataset.in ?? id;
        const lit = new Set([id, own]);
        for (const e of all('[data-from]', svg))
            if (e.dataset.from === own || e.dataset.to === own)
            {
                e.classList.add('lit');
                lit.add(e.dataset.from).add(e.dataset.to);
            }
        for (const a of all('ul.go a', document.getElementById(id)))
            lit.add(a.hash.slice(1));
        for (const a of all('a[data-id]', svg))
            a.classList.toggle('lit', lit.has(a.dataset.id) || a.dataset.in === id);
        if (center)
        {
            const r = one.querySelector('rect');
            at.x = stage.clientWidth / 2 - (r.x.baseVal.value + r.width.baseVal.value / 2) * at.k;
            at.y = stage.clientHeight / 2 - (r.y.baseVal.value + r.height.baseVal.value / 2) * at.k;
            apply();
        }
    };

    const button = (text, act) => Object.assign(document.createElement('button'), { type: 'button', textContent: text, onclick: act });
    const open = (id) =>
    {
        const card = document.getElementById(id), views = all('a.shot, .variants a:not(.narrow)', card);
        const label = (view) => view.dataset.label ?? view.textContent;
        box.dataset.screen = id;
        $('#title_').textContent = card.querySelector('h3').textContent;
        $('#card_').href = `#${id}`;
        $('#ways_').replaceChildren(...all('ul.out a', card).map((a) =>
        {
            const item = document.createElement('li');
            item.append(button(a.textContent, () =>
            {
                box.close();
                select(a.hash.slice(1), true);
                node(picked)?.focus({ preventScroll: true });
            }));
            return item;
        }));
        const show = (view) =>
        {
            const picture = Object.assign(new Image(), { src: view.getAttribute('href'),
                alt: `${$('#title_').textContent}, ${label(view)}` });
            $('#picture_').replaceChildren(picture);
            all('button', $('#views_')).forEach((b, n) => b.setAttribute('aria-pressed', views[n] === view));
        };
        $('#views_').replaceChildren(...views.map((view) => button(label(view), () => show(view))));
        const first = card.querySelector(`a.shot[data-mode="${mode}"]`) ?? views[0];
        if (!box.open)
            box.showModal();
        if (first)
            show(first);
        else
            $('#picture_').replaceChildren(card.querySelector('.none').cloneNode(true));
    };

    const layer = (to) =>
    {
        mode = to;
        for (const svg of all('svg', stage))
            svg.classList.toggle('off', svg !== drawing());
        /* A layer's pictures are asked for when it's first seen. */
        for (const image of all('image[data-href]', drawing()))
        {
            image.setAttribute('href', image.dataset.href);
            delete image.dataset.href;
        }
        all('[data-mode]', board).forEach((b) => b.setAttribute('aria-pressed', b.dataset.mode === mode));
        select(picked);
        begin();
    };
    /* Tab goes from screen to screen; a group's box and a tag are clicked. */
    for (const a of all('a:not(.screen)', stage))
        a.setAttribute('tabindex', '-1');
    const tab = (name) =>
    {
        board.hidden = name !== 'canvas';
        doc.hidden = !board.hidden;
        document.body.classList.toggle('canvas', !board.hidden);
        /* For Back and a reload. */
        history.replaceState(name, '');
        all('button', tabs).forEach((b) => b.setAttribute('aria-pressed', b.dataset.tab === name));
        if (!board.hidden && !fitted)
        {
            fitted = true;
            layer(mode);
        }
    };

    /* A tap or a click selects; on what is selected, it opens. Only a stub,
       which is a way to somewhere else, moves the drawing. */
    const act = (a, again) =>
    {
        if (!a)
            select(null);
        else if (a.classList.contains('stub'))
            select(a.dataset.to, true);
        else if (a.classList.contains('screen') && (again || picked === a.dataset.id))
        {
            select(a.dataset.id);
            open(a.dataset.id);
        }
        else
            select(a.dataset.id);
    };

    stage.addEventListener('wheel', (e) =>
    {
        e.preventDefault();
        const r = stage.getBoundingClientRect();
        /* A trackpad pinch arrives as a wheel with ctrlKey and much smaller
           steps. A mouse's wheel with Ctrl held has large ones, so they're cut. */
        const d = e.deltaY * (e.deltaMode ? 16 : 1);
        zoom(Math.exp(-(e.ctrlKey ? Math.max(-25, Math.min(25, d)) * 0.01 : d * 0.0015)), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    const fingers = new Map();
    let moved = 0, pressed = null;
    stage.addEventListener('pointerdown', (e) =>
    {
        if (e.button)
            return;
        if (!fingers.size)
        {
            moved = 0;
            pressed = e.target.closest('a');
        }
        else
            moved = Infinity;
        fingers.set(e.pointerId, e);
        stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener('pointermove', (e) =>
    {
        const was = fingers.get(e.pointerId);
        if (!was)
            return;
        const other = [...fingers.values()].find((p) => p.pointerId !== e.pointerId);
        const dx = e.clientX - was.clientX, dy = e.clientY - was.clientY;
        moved += Math.abs(dx) + Math.abs(dy);
        fingers.set(e.pointerId, e);
        if (other)
        {
            /* The fingers come one at a time: what was between them is taken to
               where their middle is now, then scaled about it. */
            const r = stage.getBoundingClientRect(), before = Math.hypot(was.clientX - other.clientX, was.clientY - other.clientY);
            at.x += dx / 2;
            at.y += dy / 2;
            zoom(Math.hypot(e.clientX - other.clientX, e.clientY - other.clientY) / (before || 1),
                (e.clientX + other.clientX) / 2 - r.left, (e.clientY + other.clientY) / 2 - r.top);
        }
        else
        {
            at.x += dx;
            at.y += dy;
            apply();
        }
    });
    stage.addEventListener('pointerup', (e) => fingers.delete(e.pointerId));
    stage.addEventListener('pointercancel', (e) => fingers.delete(e.pointerId));
    /* A link here selects, it doesn't go. On the click, not the pointer's
       release, or a tap's click would press what the dialog puts under the
       finger. A key's click has no detail. */
    stage.addEventListener('click', (e) =>
    {
        e.preventDefault();
        if (!e.detail)
            act(e.target.closest('a'), true);
        else if (moved < 6)
            act(pressed);
    });
    stage.addEventListener('focusin', (e) =>
    {
        if (e.target.matches('a.screen:focus-visible'))
        {
            stage.scrollTo(0, 0);
            select(e.target.dataset.id, true);
        }
    });
    stage.addEventListener('keydown', (e) =>
    {
        if (e.ctrlKey || e.metaKey || e.altKey)
            return;
        const pan = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
        if (pan)
        {
            at.x += pan[0];
            at.y += pan[1];
            apply();
        }
        else if (e.key === '+' || e.key === '=')
            zoom(1.3);
        else if (e.key === '-')
            zoom(1 / 1.3);
        else if (e.key === '0')
            fit();
        else
            return;
        e.preventDefault();
    });

    opener.onclick = () => open(picked);
    $('#fit_').onclick = fit;
    $('#in_').onclick = () => zoom(1.3);
    $('#out_').onclick = () => zoom(1 / 1.3);
    for (const b of all('[data-mode]', board))
        b.onclick = () => layer(b.dataset.mode);
    for (const b of all('button', tabs))
        b.onclick = () => tab(b.dataset.tab);
    $('#close_').onclick = () => box.close();
    box.addEventListener('click', (e) =>
    {
        if (e.target === box)
            box.close();
    });
    $('#card_').onclick = () =>
    {
        box.close();
        tab('doc');
    };
    /* A window resized or turned keeps what was in its middle there. */
    let size = null;
    new ResizeObserver(() =>
    {
        const { clientWidth: w, clientHeight: h } = stage;
        if (!w)
            return;
        if (size)
        {
            at.x += (w - size.w) / 2;
            at.y += (h - size.h) / 2;
            apply();
        }
        size = { w, h };
    }).observe(stage);
    /* The tab an entry was left on; else a link to a card, and a phone, get
       the document. */
    const left = () => history.state ?? (wide.matches && !location.hash ? 'canvas' : 'doc');
    /* Back, Forward, and a link to a card from anywhere. */
    addEventListener('popstate', () =>
    {
        /* A link's new entry has no tab yet: its card is to be shown. */
        const card = !history.state && location.hash && document.getElementById(location.hash.slice(1));
        box.close();
        tab(left());
        if (card && doc.contains(card))
            card.scrollIntoView();
    });
    tabs.hidden = false;
    if (left() === 'canvas')
        tab('canvas');
};
