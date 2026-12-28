/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * spots-page.mjs -- the part of spots() that runs in the page, given what
 * measure() in layout-page.mjs knows of it. It's sent as source, so it's one
 * function that uses nothing from out here. `state' is kept from one call to
 * the next: a call judges the spots that are in view now, and scrolls to one
 * that still waits; with `tell' it says what was found.
 */

export const judge = ({ state, scroll, tell, late }) => ({
    CONTROLS, W, H, root, view, items, at, controls, live, css, pseudo, is, up, under,
    box, some, wide, high, holds, mid, inside, topAt, stackAt, works, passing, clears, wholeOf, selector, add, away, name, label,
}) =>
{
    const STEP = 12, MOST = 150;
    /* Fewer than this is a badge on a corner or a gap no finger is as thin as. */
    const LEAST = 3;
    const HEARD = /^(click|(dbl|double)click|(mouse|pointer)(down|up)|touch(start|end))$/i;
    /* A press does something here too, or what it does can't be seen from here. */
    const PRESSABLE = `${CONTROLS}, area[href], [onclick], [contenteditable]:not([contenteditable=false]), audio[controls], video[controls], `
        + 'iframe, object, embed, ' + ['slider', 'spinbutton', 'combobox', 'textbox', 'searchbox', 'treeitem', 'menuitemcheckbox', 'menuitemradio']
            .map((r) => `[role=${r}]`).join();

    const pressable = (el) =>
    {
        for (; el; el = up(el))
            if (is(el, PRESSABLE))
                return el;
            else if (el.localName === 'label' && el.control)
                return el.control;
        return null;
    };

    /* ---- where a press is expected to do something ---- */

    /* What a rule changes as the pointer is on it. */
    const hovered = () =>
    {
        const all = [];
        const subject = /(?<!\\):hover(?![^(]*\))[^\s>+~]*$/;
        const read = (rules, outer) =>
        {
            for (const r of rules)
            {
                if (r.media && !matchMedia(r.media.mediaText).matches)
                    continue;
                const own = r.selectorText?.replaceAll('&', `:is(${outer})`) ?? outer;
                if (r.style?.length)
                    all.push(...own.split(/,(?![^(]*\))/).map((s) => s.trim()).filter((s) => subject.test(s))
                        .map((s) => s.replace(/(?<!\\):hover/g, '')).map((s) => /(^|[\s>+~])$/.test(s) ? `${s}*` : s));
                const inner = r.styleSheet ?? r;
                /* Another site's can't be read. */
                try { read(inner.cssRules ?? [], own); } catch { /* Then it isn't known. */ }
            }
        };
        for (const sheet of document.styleSheets)
            try { read(sheet.cssRules, ':root'); } catch { /* Nor here. */ }
        return [...new Set(all)].filter((s) => { try { return document.querySelector(s); } catch { return false; } }).join();
    };
    const hover = state.hover ??= hovered();

    /* Each is `el' and how it's one: `own', its box; `card', all that a link's
       ::before or ::after is stretched over; `block', no control but looks as one. */
    const areas = [];
    for (const c of controls)
    {
        areas.push({ i: c, how: 'own', rects: c.rects });
        if (c.anchors || !['::before', '::after'].some((p) => pseudo(c.el, p)?.position === 'absolute'))
            continue;
        let on = c.parent;
        while (on && !on.anchors)
            on = on.parent;
        if (on && on.el !== document.body && on.el !== root)
            areas.push({ i: c, how: 'card', on, rects: [on.r] });
    }
    for (const i of items)
    {
        if (!i.boxed || !live(i) || i.off || !some(i.r) || i.s.pointerEvents === 'none' || i.el === root || i.el === document.body)
            continue;
        const points = i.s.cursor === 'pointer' && css(i.parent.el).cursor !== 'pointer';
        if ((points || hover && is(i.el, hover)) && !pressable(i.el))
            areas.push({ i, how: 'block', points, rects: [i.r] });
    }
    for (const a of areas)
    {
        const had = state.areas.get(a.i.el) ?? state.areas.set(a.i.el, {}).get(a.i.el);
        a.kept = had[a.how] ??= { looks: 0, first: !state.begun, selector: selector(a.i.el), spots: a.rects.flatMap((r, n) =>
        {
            const [across, down] = [wide(r), high(r)].map((s) => Math.min(MOST, Math.max(3, Math.round(s / STEP))));
            return Array.from({ length: across * down }, (_, k) => ({ n, x: (k % across + 0.5) / across, y: (Math.floor(k / across) + 0.5) / down }));
        }) };
    }
    state.begun = true;
    const place = ({ rects }, s) => { const r = rects[s.n]; return r && [r.l + wide(r) * s.x, r.t + high(r) * s.y]; };

    /* ---- one spot ---- */

    /* What a press there does, by `what', and the element that gets it; null
       while that can't be asked. */
    const ask = ({ i, how, on }, [x, y]) =>
    {
        const { el } = i, none = { what: 'none' }, clip = how === 'card' ? on.flow : i.clip;
        if (i.faded || i.hidden || i.roams)
            return null;
        if (!inside(clip.hard, x, y))
            return none;
        if (!inside(view, x, y) || !inside(clip.shown, x, y))
            return null;
        const hit = topAt(x, y);
        if (!hit)
            return none;
        const to = pressable(hit);
        if (how === 'block' ? to || under(hit, el) : works(hit, el))
            return { what: how !== 'block' || to ? 'works' : 'dead', by: hit };
        /* A round corner, the gap between two lines of a link: it isn't there. */
        const opened = passing(hit);
        if (!stackAt(x, y).some((e) => under(e, el)) || opened && !under(el, opened) || at.get(hit)?.roams)
            return none;
        /* With a size, or it would fit in no room at all at the window's edge. */
        if (clears(i, { l: x - 2, r: x + 2, t: y - 2, b: y + 2 }, hit, box(hit.getBoundingClientRect())))
            return null;
        /* A see-through field laid over a drawn one takes the press for it. */
        if (to && (under(to, el) || under(el, to) || css(to).opacity === '0' && is(to, 'input')
                   /* A Buy on a card, a clear button in a field. */
                   || (how === 'card' ? under(to, on.el) : i.rects.some((r) => holds(r, box(to.getBoundingClientRect()))))))
            return { what: 'works' };
        /* One that nobody can see, as in a menu that has only faded out, is no control to them. */
        if (!to || !at.has(to) || at.get(to).faded)
            return { what: how === 'own' ? 'covered' : 'dead', by: hit };
        return { what: [...to.getClientRects()].some((r) => inside(box(r), x, y)) ? 'shared' : 'stray', by: hit, to };
    };

    const wrong = (s) => s.got && !/none|works/.test(s.got.what);
    for (const a of areas)
        for (const s of a.kept.spots)
        {
            const p = place(a, s);
            /* What was on top has gone since, or takes no press now, or the spot has gone. */
            if (tell && wrong(s) && !(p && s.got.by.checkVisibility({ visibilityProperty: true }) && css(s.got.by).pointerEvents !== 'none'))
                s.got = null;
            if (!s.got)
                s.got = p && ask(a, p);
        }

    if (!tell)
    {
        const page = document.scrollingElement ?? root;
        /* What comes as it scrolls, such as a list's next rows, has no end.
           From end to end of the rest takes so many looks, and one it never
           comes clear at would take them all. */
        for (let a; scroll && (a = areas.find(({ i: { clip, roams }, rects, kept }) => kept.first && !roams && (clip.scrolls.length || !clip.pinned)
            && kept.looks < 3 + rects.reduce((n, r) => n + high(r) / H + wide(r) / W, 0) && kept.spots.some((s) => !s.got)));)
        {
            const { i, how, on, kept } = a, s = kept.spots.find((t) => !t.got);
            const now = () => place({ rects: how === 'own' ? [...i.el.getClientRects()].map(box).filter((b) => some(b)) : [box((on ?? i).el.getBoundingClientRect())] }, s) ?? [-1, -1];
            /* Not always to the middle, where a panel may be. */
            const part = [0.5, 0.2, 0.8][kept.looks++ % 3];
            for (const e of [...i.clip.scrolls.toReversed(), ...i.clip.pinned ? [] : [page]])
            {
                if (!state.was.has(e))
                    state.was.set(e, [e.scrollLeft, e.scrollTop, e.scrollHeight]);
                const [x, y] = now(), see = e === page ? view : box(e.getBoundingClientRect());
                /* Pushed on by what was added on the way: to follow it would add more. */
                if (e.scrollTop + y - see.t > state.was.get(e)[2])
                {
                    state.grew = true;
                    break;
                }
                e.scrollBy({ left: x > see.l && x < see.r ? 0 : x - mid(see)[0], top: y - see.t - part * high(see), behavior: 'instant' });
            }
            if (inside(view, ...now()))
                return true;
            kept.looks = Infinity;
        }
        return false;
    }

    /* ---- what was found ---- */

    /* Whether a press on `el' is heard: true if in `on', 'maybe' if further up or
       by what can't be looked into, false if nothing hears it, null if that
       can't be known, 'document' if only that hears it, or the window. React
       hears on its root, or a portal's, and keeps what to do by the element. */
    const has = (e, key) => Object.keys(e).find((k) => k.startsWith(key));
    const heard = window[Symbol.for('shotbox: heard')] ?? null;
    const own = (e) => (typeof e.onclick === 'function' || heard?.has(e)) && !has(e, '__reactContainer$') && !(e !== document && has(e, '_reactListening'));
    const hears = (el, on) =>
    {
        for (let e = el, inner = true; e; e = up(e))
        {
            const props = e[has(e, '__reactProps$')] ?? {};
            if (heard ? heard.get(e) === 'closed' : e === el && e.localName.includes('-') && !e.shadowRoot)
                return 'maybe';
            if (own(e) || Object.keys(props).some((k) => HEARD.test(k.replace(/^on|Capture$/g, '')) && props[k]))
                return inner || 'maybe';
            inner &&= e !== on;
        }
        /* On a page of React's such a one mostly closes a menu, and what's
           to do with an element is said by it. */
        return own(document) || own(window) ? has(el, '__reactProps$') ? 'document' : 'maybe' : heard ? false : null;
    };
    /* All that lies over it by its position, or by itself. */
    const layer = (by, el) =>
    {
        let top = null;
        for (let a = by; a && !under(el, a); a = up(a))
            top = at.get(a)?.anchors ? a : top;
        return top ?? wholeOf(by, el);
    };

    /* Said of the link already, unless its ::after only draws something. */
    const partial = (a) => a.kept.spots.some((s) => !s.got);
    const cards = areas.filter((a) => a.how === 'card' && (partial(a) || a.kept.spots.filter((s) => s.got.what === 'works').length > a.kept.spots.length / 2));
    const corner = (e) => { const { l, t } = box(e.getBoundingClientRect()); return `${Math.round(l)}, ${Math.round(t)}`; };
    const told = new Set(), unsettled = new Set();
    for (const a of areas)
    {
        const { i, how, on, points, kept: { spots } } = a, { el } = i;
        const mine = how === 'block' ? cards.filter((c) => under(c.on.el, el) || under(el, c.on.el)) : [];
        if (mine.some(partial))
            unsettled.add(a.kept);
        if (mine.length)
            continue;
        /* With those still to be asked, so that no share is overstated. */
        const most = spots.filter((s) => s.got?.what !== 'none').length, sets = new Map();
        for (const s of spots.filter(wrong))
        {
            const { what, by, to } = s.got;
            const heeds = what === 'dead' && hears(by, how === 'card' ? on.el : el);
            if (heeds === true)
                continue;
            /* The link says already that a press here is meant for it. */
            const sure = how === 'card' ? heeds !== 'maybe' : heeds === false;
            const over = to ?? (what === 'covered' ? wholeOf(by, el) : how === 'block' && under(by, el) ? null : layer(by, el));
            const key = [what, sure, over && items.indexOf(at.get(over))].join();
            sets.set(key, [...sets.get(key) ?? [], { s, what, over, sure, heeds }]);
        }
        for (const set of sets.values())
        {
            const [{ what, over, sure, heeds }] = set, half = set.length > most / 2;
            /* Two that share an edge are layout()'s overlap; a row that only
               lights up under the pointer may be nothing to press. */
            if (set.length < LEAST || what === 'shared' && !half || how === 'block' && !points && (half || partial(a)))
                continue;
            const places = set.map(({ s }) => place(a, s)), [xs, ys] = [0, 1].map((n) => places.map((p) => p[n]));
            const [x, y] = [xs, ys].map((v) => v.reduce((n, m) => n + m, 0) / v.length);
            const spot = places.reduce((p, q) => Math.hypot(q[0] - x, q[1] - y) < Math.hypot(p[0] - x, p[1] - y) ? q : p);
            const near = { l: Math.min(...xs) - STEP / 2, r: Math.max(...xs) + STEP / 2, t: Math.min(...ys) - STEP / 2, b: Math.max(...ys) + STEP / 2 };
            const part = set.length === most ? 'all' : `${Math.max(1, Math.round(100 * set.length / most))}%`;
            const from = how === 'card' ? on.r : i.r;
            const where = `such as ${Math.round(spot[0] - from.l)} px across and ${Math.round(spot[1] - from.t)} px down`;
            const words = {
                dead: how === 'card' ? `its link is stretched over ${label(on.el)}, but a press on ${part} of that does nothing: ${label(over ?? el)} is on top, ${where}`
                    : `looks pressable (${points ? 'a pointer cursor' : 'it changes under the pointer'}), but a press on ${part} of it does nothing${over ? `: ${label(over)} is on top` : ''}, ${where}`,
                covered: `${part} of it is under ${label(over ?? el)}, which takes the press, ${where}`,
            }[what] ?? `a press on ${part} of it works ${name(over) ? `"${name(over)}"` : `${label(over)}, which has no name, at ${corner(over)}`} instead, ${where}`;
            told.add(a.kept);
            add(what === 'shared' ? 'covered' : what, el, near, sure ? `${words}${heeds === 'document' ? '; only the document hears presses here' : ''}` : `${words}, unless something that can't be seen from here hears it`,
                { by: over, spot, unsure: !sure });
        }
    }
    /* Each that there ever was is one of three: fine, found, or not asked, and
       why. Only what was asked at every spot, and was there to press, is fine. */
    const now = new Map(areas.map((a) => [a.kept, a.i])), why = new Map(), counts = { all: 0, fine: 0, found: 0, unasked: 0 }, unasked = new Set();
    let partly = 0;
    for (const [el, had] of state.areas)
        for (const kept of Object.values(had))
        {
            const i = now.get(kept), whole = !unsettled.has(kept) && kept.spots.every((s) => s.got && (i || !wrong(s)));
            counts.all++;
            if (!whole)
                unasked.add(kept.selector);
            if (told.has(kept))
            {
                counts.found++;
                partly += !whole;
            }
            else if (whole && kept.spots.some((s) => s.got.what !== 'none'))
                counts.fine++;
            else
            {
                const reason = !el.isConnected ? 'gone as it scrolled' : !i ? 'hidden as it scrolled' : i.roams ? 'never still' : i.faded || i.hidden ? 'not drawn, by opacity or visibility'
                    : whole ? 'cut off, or under something open or moving' : 'out of view or never clear of what\'s over them';
                counts.unasked++;
                unasked.add(kept.selector);
                why.set(reason, (why.get(reason) ?? 0) + 1);
            }
        }
    if (counts.unasked || partly)
        add(away, root, view, `${counts.unasked} of ${counts.all} controls and blocks weren't wholly asked about: `
            + [...[...why].map(([reason, n]) => `${n} ${reason}`), partly && `${partly} more, with a finding, only in part`,
               state.grew && 'the page grew as it scrolled, and wasn\'t followed', late && `stopped at the limit of ${late / 1000} s`].filter(Boolean).join('; '), { unsure: true });
    for (const i of items.filter((p) => live(p) && some(p.r) && heard?.get(p.el) === 'closed'))
        add(away, i.el, i.r, 'a closed shadow root, not looked into', { unsure: true });
    return { counts, unasked: [...unasked] };
};
