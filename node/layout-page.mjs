/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * layout-page.mjs -- the part of layout() that runs in the page. It's sent
 * as source, so it's one function that uses nothing from out here. What
 * else it's given to do, spots()'s part, takes what it needs from it.
 */

export const measure = ({ touch, kinds, ignore, faint: pale }, instead) =>
{
    const FAR = 1e7;
    const ALL = { l: -FAR, t: -FAR, r: FAR, b: FAR };
    const PICTURES = 'img, video, canvas, iframe, object, embed';
    const CONTROLS = 'a[href], button, input:not([type=hidden]), select, textarea, summary, '
        + ['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option']
            .map((r) => `[role=${r}]`).join();
    /* Opened by somebody, so over the page on purpose. */
    const OPENED = ':modal, :popover-open, [aria-modal=true], [role=menu], [role=listbox], [role=tooltip]';
    const PHRASE = 'a, abbr, b, cite, code, em, i, kbd, label, mark, q, s, small, span, strong, sub, sup, time, u';

    const own = (of, name) => { const { get } = Object.getOwnPropertyDescriptor(of.prototype, name); return (el) => get.call(el); };
    const root = document.documentElement;
    const W = root.clientWidth, H = window.innerHeight;
    const found = [], used = new Set(), items = [], runs = [], at = new Map();

    /* ---- boxes ---- */

    const box = (r) => ({ l: r.left, t: r.top, r: r.right, b: r.bottom });
    const meet = (a, b) => ({ l: Math.max(a.l, b.l), t: Math.max(a.t, b.t),
                              r: Math.min(a.r, b.r), b: Math.min(a.b, b.b) });
    const wide = (a) => Math.max(0, a.r - a.l);
    const high = (a) => Math.max(0, a.b - a.t);
    const some = (a, by = 0) => wide(a) > by && high(a) > by;
    const holds = (a, b) => a.l <= b.l + 1 && a.t <= b.t + 1 && a.r >= b.r - 1 && a.b >= b.b - 1;
    const mid = (a) => [(a.l + a.r) / 2, (a.t + a.b) / 2];
    const inside = (a, x, y) => x > a.l && x < a.r && y > a.t && y < a.b;
    /* A line's box is taller than its letters, by what tight lines share. */
    const ink = (a) => ({ ...a, t: a.t + high(a) * 0.2, b: a.b - high(a) * 0.2 });

    /* ---- the tree as drawn: slots filled, shadow roots open ---- */

    /* Asked of the prototype: a form's field named `children', say, takes
       the form's own answer away. */
    const [slotOf, shadowOf, childrenOf] = ['assignedSlot', 'shadowRoot', 'children'].map((k) => own(Element, k));
    const [parentOf, homeOf, nodesOf] = ['parentElement', 'parentNode', 'childNodes'].map((k) => own(Node, k));
    const is = (el, sel) => Element.prototype.matches.call(el, sel);
    const siblings = (el) => { const home = homeOf(el); return home instanceof Element ? [...childrenOf(home)] : [...home?.children ?? []]; };
    const up = (el) => slotOf(el) ?? parentOf(el) ?? el.getRootNode().host ?? null;
    const shadowed = [...document.querySelectorAll('*')].some((e) => e.shadowRoot);
    const under = (el, a) =>
    {
        if (!shadowed || !el || !a)
            return Boolean(a && Node.prototype.contains.call(a, el));
        for (; el; el = up(el))
            if (el === a)
                return true;
        return false;
    };
    const closest = (el, sel) => { for (; el; el = up(el)) if (is(el, sel)) return el; return null; };
    const blockOf = (el) => { while (/^(inline|contents)$/.test(css(el).display) && up(el)) el = up(el); return el; };
    const kids = (el) => shadowOf(el) ? shadowOf(el).childNodes
        : el.localName === 'slot' && el.assignedNodes().length ? el.assignedNodes() : nodesOf(el);

    const styles = new Map();
    const css = (el) =>
    {
        if (!styles.has(el))
            styles.set(el, getComputedStyle(el));
        return styles.get(el);
    };

    /* ---- what paints ---- */

    const ink2d = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
    const colors = new Map();
    const rgba = (c) =>
    {
        if (!colors.has(c))
        {
            const m = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(c);

            if (m)
                colors.set(c, [+m[1], +m[2], +m[3], +(m[4] ?? 1)]);
            else
            {
                ink2d.clearRect(0, 0, 1, 1);
                ink2d.fillStyle = c;
                ink2d.fillRect(0, 0, 1, 1);
                const d = ink2d.getImageData(0, 0, 1, 1).data;
                colors.set(c, [d[0], d[1], d[2], d[3] / 255]);
            }
        }
        return colors.get(c);
    };
    const faint = (el) => { let o = 1; for (; el; el = up(el)) o *= css(el).opacity; return o; };
    const pseudo = (el, which) =>
    {
        const s = getComputedStyle(el, which);
        return s.content !== 'none' && s.content !== 'normal' && s.display !== 'none' ? s : null;
    };
    const lined = (s) => ['Top', 'Right', 'Bottom', 'Left'].some((e) => parseFloat(s[`border${e}Width`]) > 0);
    const filled = (s) => rgba(s.backgroundColor)[3] > 0 || s.backgroundImage !== 'none';
    /* Whether what's under it is hard to see through it. */
    const paints = (el) =>
    {
        const s = css(el);
        /* Words on words are an overlap. */
        if (/^(text|tspan|textPath)$/.test(el.localName))
            return false;
        if (el.ownerSVGElement)
            return s.fill !== 'none' && faint(el) * s.fillOpacity >= 0.5;
        return (is(el, PICTURES) || s.backgroundImage !== 'none'
                || rgba(s.backgroundColor)[3] >= 0.5) && faint(el) >= 0.5;
    };

    const backed = (el) => ['::before', '::after'].some((p) => { const q = pseudo(el, p); return q && filled(q); });

    /* ---- what a finding says ---- */

    const said = (s) => { s = s.replace(/\s+/g, ' ').trim(); return s.length > 40 ? `${s.slice(0, 39).trim()}...` : s; };
    /* Never what's typed in a field, which can be anything. */
    const typed = (el) => el.isContentEditable || is(el, 'textarea, select') || el.querySelector('[contenteditable]');
    const quoted = (el, words) => el.isContentEditable ? 'a word' : `"${words}"`;
    const name = (el) => said(el === root ? document.title : el.getAttribute('aria-label') || el.getAttribute('alt')
        || (typed(el) ? '' : el.textContent)
        || (is(el, 'input[type=submit], input[type=button], input[type=reset]') ? el.value : '') || el.getAttribute('title')
        || el.getAttribute('placeholder') || '');

    /* The same at every width and in every run, so no class (they come and
       go with state) and no id that looks made up as the page was,
       or a row's own. */
    const selectors = new Map();
    /* How many Playwright finds, which looks through open shadow roots. */
    const below = (home, s) => home.querySelectorAll(s).length
        + [...home.querySelectorAll('*')].reduce((n, e) => shadowOf(e) ? n + below(shadowOf(e), s) : n, 0);
    const matches = (home, s) => below(home, s) + (home.host ? below(home.host, s) : 0);
    const selector = (el) =>
    {
        if (selectors.has(el))
            return selectors.get(el);
        const home = el.getRootNode(), steps = [];
        let named = false, through = false;

        for (let e = el; e; e = parentOf(e))
        {
            const id = /^[a-z][\w-]*$/i.test(e.id) && !(e.closest('li, tr, article') ? /\d/ : /\d{3}/).test(e.id) && `#${e.id}`;
            const test = e.dataset?.testid && `[data-testid=${JSON.stringify(e.dataset.testid)}]`;
            const own = [test, id].find((s) => s && home.querySelectorAll(s).length === 1
                && (!home.host || matches(home, s) === 1));

            if (own || e === document.body || e === root)
            {
                steps.unshift(own || e.localName);
                named = Boolean(own);
                break;
            }
            through ||= Boolean(shadowOf(parentOf(e) ?? e));
            const twins = siblings(e).filter((c) => c.localName === e.localName);
            steps.unshift(CSS.escape(e.localName)
                          + (twins.length > 1 ? `:nth-of-type(${twins.indexOf(e) + 1})` : ''));
        }
        /* A script can put a second body in the first. */
        if (!home.host && steps[0] === 'body' && home.querySelectorAll('body').length > 1)
            steps.unshift('html');
        const path = steps.join(' > ');
        /* A path is the one there is if nothing on it has a root of its own,
           and it starts where nothing else does: at the page's one body, at
           a name, or in a root alone with its host. */
        const alone = () => !home.host.childElementCount && ![...home.querySelectorAll('*')].some(shadowOf)
            && home.querySelectorAll(path).length === 1 && !steps.some((s) => is(home.host, s));
        const one = !shadowed || !through && (named ? matches(home, steps[0]) === 1 : home.host ? alone() : matches(home, 'body') < 2);
        /* Or else only the page's own; or in a root, only what is there, from
           its top, and not in what its host holds. */
        const own = `${path}:light(${path})`;
        const strict = home.host && (named ? own : `:scope > ${own}:not(:light(${CSS.escape(home.host.localName)} > ${path}))`);
        selectors.set(el, home.host ? `${selector(home.host)} >> ${one ? path : strict}` : `${one ? '' : 'css:light='}${path}`);
        return selectors.get(el);
    };

    const told = new Set();
    const add = (kind, el, b, detail, { by, unsure, how, spot } = {}) =>
    {
        if (!kinds.includes(kind) && KINDLESS !== kind)
            return;
        /* What's in it goes wrong with it. */
        if (['cut', 'covered', 'outside'].includes(kind))
            for (let a = up(el); a && a !== root; a = up(a))
                if (told.has(a) && told.has(`${kind} ${selector(a)}`))
                    return;

        const one = { id: '', kind, selector: selector(el), name: name(el),
                      box: b && { x: Math.round(b.l), y: Math.round(b.t),
                                  width: Math.round(wide(b)), height: Math.round(high(b)) },
                      detail };
        if (by)
            one.by = selector(by);
        if (spot)
            one.spot = { x: Math.round(spot[0]), y: Math.round(spot[1]) };
        one.id = [kind, how, one.selector, one.by].filter(Boolean).join(' ');
        if (unsure)
            one.unsure = true;
        if (told.has(one.id))
            return;
        told.add(one.id).add(el).add(`${kind} ${one.selector}`);

        const skips = ignore.flatMap((g, n) =>
            g.kind === kind && (is(el, g.selector) || by?.matches(g.selector)) ? [n] : []);
        skips.forEach((n) => used.add(n));
        if (!skips.length)
            found.push(one);
    };
    const KINDLESS = 'unseen';

    /* ---- one walk down, each box with what cuts it ---- */

    /* `hard' is what nobody can scroll past, `shown' what's in sight of its
       scrollers too, `by' what cuts, `scrolls' the scrollers it's in. */
    const page = { hard: ALL, shown: ALL, by: null, scrolls: [], pinned: null };
    const bodyScrolls = css(root).overflowX === 'visible' && css(root).overflowY === 'visible';
    const pageStyle = bodyScrolls && document.body ? css(document.body) : css(root);
    const pageCuts = /hidden|clip/.test(pageStyle.overflowX);
    const running = document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.target);
    const endless = running.filter((a) => a.effect.getTiming().iterations === Infinity);
    /* What travels without end is somewhere else each time it's asked; what
       pulses or blinks stays where it is. */
    const roamers = new Set(endless.filter((a) => !a.effect.pseudoElement && a.effect.getKeyframes().some((k) =>
        /translate|matrix/.test(k.transform) || ['translate', 'offsetDistance', 'left', 'right', 'top', 'bottom',
                                                 'marginLeft', 'marginTop'].some((p) => p in k)))
        .map((a) => a.effect.target));

    const within = (el, s, r, clip) =>
    {
        if (el === root || el === document.body && bodyScrolls)
            return clip;

        const [ox, oy] = [s.overflowX, s.overflowY];
        if (ox === 'visible' && oy === 'visible' || s.display === 'inline')
            return clip;

        /* A carousel moves what it cuts, by its buttons if not by scrolling. */
        const moves = s.scrollSnapType !== 'none' || closest(el, '[aria-roledescription=carousel]');
        const pad = { l: r.l + el.clientLeft, t: r.t + el.clientTop };
        pad.r = el.clientWidth ? pad.l + el.clientWidth * (wide(r) / (el.offsetWidth || wide(r))) : r.r;
        pad.b = el.clientHeight ? pad.t + el.clientHeight * (high(r) / (el.offsetHeight || high(r))) : r.b;
        const x = ox === 'visible' ? {} : { l: pad.l, r: pad.r };
        const y = oy === 'visible' ? {} : { t: pad.t, b: pad.b };
        const free = (o) => moves || o === 'auto' || o === 'scroll';
        /* As far as it scrolls, what's round it doesn't cut what's in it. */
        const range = (o, whole, seen) => moves ? FAR : free(o) ? whole - seen : 0;
        const dx = range(ox, el.scrollWidth, el.clientWidth), dy = range(oy, el.scrollHeight, el.clientHeight);
        /* Back and on from where it is; both all the way if it may start at
           its other end. */
        const either = moves || /reverse/.test(`${s.flexDirection} ${s.flexWrap}`) || s.writingMode !== 'horizontal-tb';
        const ways = (d, at, ends) => either || !d ? [d, d] : ends ? [d + at, -at] : [at, d - at];
        const [left, right] = ways(dx, el.scrollLeft, s.direction === 'rtl'), [top, bottom] = ways(dy, el.scrollTop, false);
        const hard = meet({ l: clip.hard.l - left, r: clip.hard.r + right, t: clip.hard.t - top, b: clip.hard.b + bottom },
                          { ...ALL, ...(!free(ox) && x), ...(!free(oy) && y) });

        return { ...clip, hard, shown: meet(clip.shown, { ...ALL, ...x, ...y }),
                 by: free(ox) && free(oy) ? clip.by : el,
                 scrolls: dx > 0 || dy > 0 ? [...clip.scrolls, el] : clip.scrolls };
    };

    const unseen = (s, r) =>
        s.opacity === '0'
        || s.overflowX !== 'visible' && s.display !== 'inline' && (wide(r) <= 1 || high(r) <= 1)
        || s.position === 'absolute' && /^rect\((0px|1px)(, \1){3}\)$/.test(s.clip)
        || /^inset\((50|100)%/.test(s.clipPath);

    const walk = (el, from) =>
    {
        if (!Element.prototype.checkVisibility.call(el))
        {
            /* Boxless itself, its children may not be. */
            if (css(el).display !== 'contents')
                return;
        }

        const s = css(el), r = box(el.getBoundingClientRect());
        const boxed = s.display !== 'contents';
        /* One a script has still to show is something spots() has to ask about. */
        const faded = instead && s.opacity === '0' && !is(el, 'input');
        if (boxed && !faded && unseen(s, r))
            return;

        const held = s.position === 'fixed' ? from.fixed : s.position === 'absolute' ? from.abs : from.flow;
        let clip = held;
        if (s.position === 'fixed' && !clip.pinned && clip === from.fixed)
            clip = { ...clip, pinned: el };
        const flow = boxed ? within(el, s, r, clip) : clip;
        const turns = s.transform !== 'none' || s.rotate !== 'none' || s.scale !== 'none' || s.translate !== 'none';
        const carries = turns || s.filter !== 'none' || s.perspective !== 'none' || /paint|layout|strict|content/.test(s.contain);
        const matrix = turns ? new DOMMatrix(s.transform === 'none' ? '' : s.transform) : null;
        const item = {
            el, s, r, clip, flow, boxed, parent: from.item,
            modal: is(el, ':modal, [aria-modal=true]') && boxed ? el : from.item?.modal,
            /* Hidden from a screen reader only, words are still there to see. */
            mute: from.item?.mute || el.getAttribute('aria-hidden') === 'true',
            quiet: from.item?.quiet || el.inert || el.getAttribute('aria-hidden') === 'true' && !/[\p{L}\p{N}]{2}/u.test(el.textContent),
            roams: from.item?.roams ?? (roamers.has(el) ? el : null),
            tilted: from.item?.tilted || Boolean(matrix && (Math.abs(matrix.b) > 0.01 || Math.abs(matrix.c) > 0.01))
                || !['none', '0deg'].includes(s.rotate),
            hidden: s.visibility !== 'visible',
            faded: from.item?.faded || faded,
            anchors: s.position !== 'static' || carries,
            off: from.item?.off || is(el, ':disabled, [aria-disabled=true]')
                || el.localName === 'label' && el.control?.disabled,
        };

        item.order = items.push(item);
        at.set(el, item);
        const next = { item, flow, abs: item.anchors ? flow : from.abs,
                       fixed: carries ? flow : from.fixed };
        const texts = [];
        if (!/^(iframe|object|video|canvas|select|textarea)$/.test(el.localName))
            for (const k of kids(el))
                if (k.nodeType === 1)
                    walk(k, next);
                else if (k.nodeType === 3 && !instead && k.data.trim())
                    texts.push(k);
        if (texts.length && !item.hidden)
        {
            const lines = [];
            for (const t of texts)
                for (const q of spans(t))
                    lines.push(q);
            if (lines.length)
                runs.push({ item, texts, lines, text: texts.map((t) => t.data).join(' ').replace(/\s+/g, ' ').trim() });
        }
    };

    const range = document.createRange();
    /* One box to a line, however many pieces (two directions, say) it's in. */
    const spans = (t, from = 0, to = t.length) =>
    {
        const lines = [];
        range.setStart(t, from);
        range.setEnd(t, to);
        for (const q of range.getClientRects())
        {
            const b = box(q), last = lines.at(-1);
            if (!some(b))
                continue;
            if (last && Math.abs(last.t - b.t) < 2)
                Object.assign(last, { l: Math.min(last.l, b.l), r: Math.max(last.r, b.r) });
            else
                lines.push(b);
        }
        return lines;
    };

    walk(root, { item: null, flow: page, abs: page, fixed: page });

    /* ---- what's at a point ---- */

    const stackAt = (x, y, home = document) =>
        home.elementsFromPoint(x, y).filter((e) => e.getRootNode() === home)
            .flatMap((e) => e.shadowRoot ? [...stackAt(x, y, e.shadowRoot), e] : [e]);
    const topAt = (x, y) =>
    {
        let e = document.elementFromPoint(x, y);
        for (let n; e?.shadowRoot && (n = e.shadowRoot.elementFromPoint(x, y)) && n !== e;)
            e = n;
        return e;
    };
    const view = { l: 0, t: 0, r: W, b: H };

    /* With a modal dialog open, the page is the dialog. */
    const modals = new Set(items.filter((i) => i.modal === i.el && !i.hidden && some(meet(i.r, view))).map((i) => i.el));
    const modal = [...modals].findLast((m) => under(topAt(...mid(meet(at.get(m).r, view))), m));
    const live = (i) => !i.quiet && (!modal || under(i.el, modal));

    const text = runs.filter((t) => live(t.item));
    const controls = items.filter((i) => live(i) && !i.mute && i.boxed && (instead || !i.hidden) && !i.off && some(i.r)
                                         && i.s.pointerEvents !== 'none' && is(i.el, CONTROLS));
    for (const c of controls)
    {
        c.rects = [...c.el.getClientRects()].map(box).filter((b) => some(b));
        /* A link over two lines is in neither corner of the box round it. */
        c.most = c.rects.reduce((a, r) => wide(r) * high(r) > wide(a) * high(a) ? r : a, c.rects[0] ?? c.r);
    }

    /* What a press at `hit' works: the control itself, or its label. */
    const works = (hit, el) => under(hit, el) || [...el.labels ?? []].some((l) => under(hit, l));

    /* Whether scrolling can bring `r' of `i' out from behind `by', which
       doesn't scroll with it: what passes under a bar isn't lost there. */
    const stays = (by, s) =>
    {
        for (let e = by; e && e !== s; e = up(e))
            if (/fixed|sticky/.test(css(e).position))
                return true;
        return !under(by, s);
    };
    const clears = (i, r, by, over) => [...(i.flow.pinned ? [] : [root]), ...i.flow.scrolls].some((s) =>
    {
        if (!stays(by, s))
            return false;
        const see = s === root ? view : box(s.getBoundingClientRect());
        const fits = (a, z, cur, max, back, va, vz, oa, oz) =>
        {
            const lo = cur - (back ? 0 : max), hi = cur + (back ? max : 0);
            const can = (from, to) => Math.max(from - a, lo) <= Math.min(to - z, hi) + 1;
            return can(va, oa) || can(oz, vz);
        };
        const rtl = css(s).direction === 'rtl';
        return fits(r.t, r.b, s.scrollTop, s.scrollHeight - s.clientHeight, false, see.t, see.b, over.t, over.b)
            || fits(r.l, r.r, s.scrollLeft, s.scrollWidth - s.clientWidth, rtl, see.l, see.r, over.l, over.r);
    });
    /* A dialog may have come by itself, as one about cookies does: opened
       is one with the focus, or whose button says so. */
    const expanded = new Set([...document.querySelectorAll('[aria-expanded=true]')].flatMap((b) =>
        document.getElementById(b.getAttribute('aria-controls')) ?? []));
    const passing = (el) =>
    {
        const d = closest(el, 'dialog, [role=dialog], [role=alertdialog]');
        return closest(el, OPENED) || d?.matches(':focus-within') && d || [...expanded].find((e) => under(el, e));
    };
    const label = (el) => el.localName + (el.getAttribute('id') ? `#${el.getAttribute('id')}` : el.classList[0] ? `.${el.classList[0]}` : '');
    const px = (n) => `${Math.round(n)} px`;

    /* All of a bar or a panel, and not the word of it that's on top here. */
    const wholeOf = (by, el) =>
    {
        let bar = null, card = null;
        for (let a = by; a && !under(el, a); a = up(a))
        {
            card ??= paints(a) ? a : null;
            bar = /fixed|sticky|absolute/.test(css(a).position) ? a : bar;
        }
        return bar ?? card ?? by;
    };

    for (const i of items.filter((p) => live(p) && p.el.localName === 'iframe' && some(p.r)))
        add(KINDLESS, i.el, i.r, 'an iframe, not looked into: give its frame instead', { unsure: true });
    if (modal)
        add(KINDLESS, modal, at.get(modal).r, 'a modal dialog is open, and only it was measured', { unsure: true });

    if (instead)
    {
        const more = instead({ CONTROLS, W, H, root, view, items, at, controls, live, css, pseudo, is, up, under,
                               box, some, wide, high, holds, mid, inside, topAt, stackAt, works, passing, clears, wholeOf, selector,
                               add: (...a) => add(...a), away: KINDLESS, name, label });
        return { found, used: [...used], more };
    }

    /* ---- outside ---- */

    const sx = window.scrollX, sy = window.scrollY;
    const rtl = css(root).direction === 'rtl';
    const past = (b) => rtl ? -(b.l + sx) : b.r + sx - W;
    const extra = root.scrollWidth - W;
    /* Said once of a block, not of each word in it. */
    const wrong = new Map();

    if (extra > 1 && !pageCuts && !modal)
    {
        const sticks = (i, b) => !i.clip.pinned && some(b) && past(b) > 1;
        const reach = (i) => i.boxed && sticks(i, meet(i.r, i.clip.shown));
        const note = (i, b) =>
        {
            let el = i.el;
            /* By what it is and not how it's drawn, which can change with
               the width. */
            while (is(el, PHRASE) && up(el))
                el = up(el);
            if (past(b) > (wrong.get(el) ?? 1))
                wrong.set(el, past(b));
        };

        for (const i of items)
            if (reach(i) && !(i.parent && reach(i.parent)))
                note(i, meet(i.r, i.clip.shown));
        for (const { item, lines } of runs)
            if (!reach(item))
                lines.map((l) => meet(l, item.flow.shown)).filter((l) => sticks(item, l)).forEach((l) => note(item, l));
        for (const [el, by] of wrong)
            add('outside', el, at.get(el).r, `${px(by)} of it past the page's side, which scrolls sideways`);
        if (!wrong.size)
            add('outside', root, { l: 0, t: 0, r: W, b: H }, `the page scrolls sideways by ${px(extra)}`);
    }

    const pinnedOut = new Map();
    const pieces = [...controls.map((c) => ({ item: c, parts: c.rects, clip: c.clip })),
                    ...text.map((t) => ({ item: t.item, parts: t.lines, clip: t.item.flow })),
                    ...items.filter((i) => live(i) && is(i.el, 'img[alt]:not([alt=""]), video') && some(i.r))
                        .map((i) => ({ item: i, parts: [i.r], clip: i.clip }))];
    for (const { item, parts, clip } of pieces)
    {
        const drawn = parts.map((b) => meet(b, clip.hard)).filter((b) => some(b));
        if (!drawn.length || item.tilted || item.roams)
            continue;
        if (clip.pinned)
        {
            const p = at.get(clip.pinned), on = meet(p.r, view);
            const free = clip.scrolls.length || wide(on) * high(on) < 0.3 * wide(p.r) * high(p.r);
            const gone = drawn.filter((b) => { const m = ink(b); return m.t < -1 || m.b > H + 1 || m.l < -2 || m.r > W + 2; });
            if (!free && gone.length)
                pinnedOut.set(p, [...pinnedOut.get(p) ?? [], item]);
            continue;
        }
        if (clip.scrolls.length)
            continue;
        for (const b of drawn)
        {
            /* All of it off the side is put there: a drawer, a skip link. */
            const all = b.r + sx <= 0 || b.l + sx >= W || b.b + sy <= 0;
            const cut = Math.max(rtl && !pageCuts ? 0 : -(b.l + sx), pageCuts || rtl ? b.r + sx - W : 0,
                                 -(ink(b).t + sy));
            if (!all && cut > 2)
                add('outside', item.el, b, `${px(cut)} of it past the page's edge, where nothing scrolls to it`);
        }
    }
    for (const [p, what] of pinnedOut)
        add('outside', p.el, p.r, `doesn't fit the screen and doesn't scroll: "${name(what[0].el)}"`
            + (what.length > 1 ? ` and ${what.length - 1} more` : '') + ' past its edge');

    /* ---- cut and squeezed ---- */

    const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
    /* A word in two lines with nothing to say it's one: not an address or a
       code, which have nowhere better to break, and not hyphenated. */
    const brokenWord = ({ item: { s }, texts, lines }) =>
    {
        if (lines.length < 2 || s.hyphens === 'auto'
            || s.overflowWrap === 'normal' && !/break/.test(s.wordBreak))
            return null;
        const cap = getComputedStyle(blockOf(parentOf(texts[0]) ?? up(texts[0])), '::first-letter');
        const capped = cap.float !== 'none' || cap.fontSize !== s.fontSize;
        for (const t of texts)
            for (const m of t.data.matchAll(/[^\s\-/\u200b\u2010-\u2014]+/g))
                if (/^[("\u201c]*[\p{L}\p{M}'\u2019]{2,40}[.,:;!?)"\u201d]*$/u.test(m[0]) && !NO_SPACES.test(m[0])
                    && !(capped && t === texts[0] && !t.data.slice(0, m.index).trim())
                    && spans(t, m.index, m.index + m[0].length).length > 1)
                    return m[0];
        return null;
    };
    const whole = new Set();
    const cuts = [], words = [], blocks = new Map();

    for (const t of text)
    {
        const { item, lines } = t, { hard, by } = item.flow;
        if (item.tilted)
            continue;

        const slack = 2 + (parseFloat(item.s.letterSpacing) || 0);
        const lost = lines.map((b) => ({ right: b.r - hard.r - slack, left: hard.l - b.l - slack,
                                         bottom: b.b - hard.b - high(b) * 0.2 - 1,
                                         top: hard.t - b.t - high(b) * 0.2 - 1 }));
        /* None of it in sight is a closed panel, or words for a picture. */
        t.gone = lines.every((b) => !some(meet(b, hard), 1));
        if (t.gone)
            continue;

        /* Across and down are two faults, each with its own way out. */
        const sides = [['left', 'right'], ['top', 'bottom']].map((two) =>
            two.flatMap((side) => lost.map((l) => [side, l[side]])).reduce((a, l) => l[1] > a[1] ? l : a))
            .filter(([, n]) => n > 0);
        if (!sides.length)
            whole.add(t.text);
        else if (by && !(item.roams && by !== item.roams && under(item.roams, by)))
            cuts.push(...sides.map((side) => [t, side, by]));

        const word = brokenWord(t), block = blockOf(item.el);
        if (word)
            words.push([block, t, word]);
        if (!blocks.has(block))
            blocks.set(block, { all: '', lines: [] });
        blocks.get(block).all += t.text.replace(/\s/g, '');
        blocks.get(block).lines.push(...lines);
    }
    /* By the block, whose lines the links and bold words in it share. */
    for (const [el, { all, lines }] of blocks)
    {
        const mids = lines.map((l) => mid(l)[1]).sort((a, b) => a - b), s = css(el);
        const count = mids.filter((y, n) => !n || y - mids[n - 1] > parseFloat(s.fontSize) / 2).length;
        const byHand = el.querySelectorAll('br').length, each = all.length / count, broken = words.some(([b]) => b === el);
        if (!/^pre/.test(s.whiteSpace) && el.clientWidth < 6 * parseFloat(s.fontSize)
            && (broken && count > 2 && each <= 5 || count - byHand > 4 && each < (NO_SPACES.test(all) ? 2 : 6)))
            add('squeezed', el, box(el.getBoundingClientRect()),
                `${count} lines of about ${Math.max(1, Math.round(each))} letters`);
    }
    for (const [block, { item }, word] of words)
        if (!told.has(`squeezed ${selector(block)}`))
            add('cut', item.el, item.r, `${quoted(item.el, word)} is broken in two`, { how: 'word' });
    /* A name goes on where its link leads; a price is read here or not at all. */
    const amount = (words) => /^[^\p{L}\p{M}]*[\p{L}\p{M}]{0,4}[^\p{L}\p{M}]*$/u.test(words) && /\d/.test(words);
    /* Nor does a button say more than its own words, unless it holds others too. */
    const leads = (el, words) => { const c = closest(el, CONTROLS); return c && (is(c, 'a[href]') || c.textContent.trim().length > words.length); };
    for (const [{ item, text: words }, [side, by], el] of cuts)
    {
        const s = css(el), clamp = s.webkitLineClamp !== 'none';
        const short = clamp || s.textOverflow === 'ellipsis' && /left|right/.test(side);
        const full = !amount(words) && leads(item.el, words) || whole.has(words)
            || ['title', 'aria-label'].some((a) =>
                closest(item.el, `[${a}]`)?.getAttribute(a).replace(/\s+/g, ' ').includes(words))
            || clamp && (up(up(el) ?? el) ?? el).querySelector('a[href], button, [aria-expanded]');
        const folds = /top|bottom/.test(side) && siblings(el).some((e) => is(e, '[aria-expanded]'));
        if (folds)
            continue;
        if (!short)
            add('cut', item.el, item.r, `${px(by + 2)} of its text cut off at the ${side} by ${label(el)}`,
                { how: /left|right/.test(side) ? 'across' : 'down' });
        else if (!full)
            add('cut', item.el, item.r, 'shortened with an ellipsis, and nothing gives it in full', { how: 'short' });
    }
    for (const i of items.filter((p) => live(p) && !p.tilted && !p.hidden && is(p.el, 'img[alt]:not([alt=""])') && some(p.r)))
    {
        const { hard, by } = i.clip, seen = meet(i.r, hard);
        const [l, r, t, b] = [seen.l - i.r.l, i.r.r - seen.r, seen.t - i.r.t, i.r.b - seen.b];
        /* As much off each side is a crop somebody chose. */
        const lopsided = Math.max(Math.abs(l - r) / wide(i.r), Math.abs(t - b) / high(i.r));
        const el = i.el;
        if (some(seen) && by && lopsided > 0.1)
            add('cut', el, i.r, `${Math.round(100 - 100 * wide(seen) * high(seen) / (wide(i.r) * high(i.r)))}% of the picture cut off by ${label(by)}`);
        else if (i.s.objectFit === 'none' && (el.naturalWidth > el.clientWidth * 1.1 || el.naturalHeight > el.clientHeight * 1.1))
            add('cut', el, i.r, `the picture is ${el.naturalWidth}x${el.naturalHeight}, in a box of ${el.clientWidth}x${el.clientHeight}`);
    }

    for (const { el, s, r } of controls)
    {
        /* A field's words are in no text node. */
        const button = is(el, 'input[type=submit], input[type=button], input[type=reset]');
        const words = el.localName === 'select' ? el.selectedOptions[0]?.text : el.value ? '' : el.placeholder;
        let over = button ? Math.max(el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight) : 0;
        if (words && el.localName !== 'textarea' && !el.multiple)
        {
            const f = words === el.placeholder ? getComputedStyle(el, '::placeholder') : s;
            /* The whole `font' is empty where a part of it has no short form. */
            ink2d.font = `${f.fontStyle} ${f.fontWeight} ${f.fontSize} ${f.fontFamily}`;
            ink2d.letterSpacing = f.letterSpacing === 'normal' ? '0px' : f.letterSpacing;
            over = !rgba(f.color)[3] || f.opacity === '0' ? 0
                : ink2d.measureText(f.textTransform === 'uppercase' ? words.toUpperCase() : words).width
                - (el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
                   - (el.localName === 'select' && s.appearance !== 'none' ? 20 : 0));
        }
        if (over > 2)
            add('cut', el, r, `${px(over)} of its ${button ? 'text' : words === el.placeholder ? 'placeholder' : 'choice'} cut off`, { how: 'field' });
    }

    /* ---- wholly out of sight, and spilled ---- */

    /* Set where it is by hand, rather than pushed there by what's before it. */
    const put = ({ s }) => /absolute|fixed/.test(s.position)
        || [s.transform, s.translate].some((t) => t !== 'none')
        || parseFloat(s.marginLeft) < -20 || parseFloat(s.marginRight) < -20
        || parseFloat(s.marginTop) < -1 || parseFloat(s.marginBottom) < -1 || Math.abs(parseFloat(s.textIndent)) > 99;
    /* A panel that opens, or slides that move: by a transition, a control
       beside it, slides as wide as what shows them, or moved already. */
    const opens = (el, branch, r) => !some(r, 2) || el.scrollLeft || el.scrollTop || wide(branch.r) > 0.6 * wide(r)
        || /height|width|grid/.test(css(el).transitionProperty)
        || siblings(el).some((e) => e !== el
            && (is(e, 'button, [role=button], [aria-expanded]') || e.querySelector(':scope > button, :scope > [aria-expanded]')));
    const lostIn = new Map();
    const pageBox = { l: -sx, r: W - sx, t: -FAR, b: FAR };
    for (const { item, parts, clip } of pieces)
    {
        if (item.tilted || clip.pinned)
            continue;
        const press = is(item.el, CONTROLS), b = parts[0];
        for (let i = item, branch = item; i; i = i.parent)
        {
            const on = i.el === root ? pageBox : i.r;
            const cuts = i.el === root ? pageCuts : i !== item && i.flow.by === i.el;
            const side = b.l >= on.r - 1 ? 'right' : b.r <= on.l + 1 ? 'left'
                : press && b.t >= on.b - 1 && css(branch.parent?.el ?? root).flexWrap === 'nowrap' ? 'bottom' : '';
            if (cuts && side)
            {
                if (i.el === root || !opens(i.el, branch, on))
                {
                    const at = i.el === root ? branch.parent : i;
                    lostIn.set(at, [...lostIn.get(at) ?? [], { el: item.el, side, page: i.el === root }]);
                }
                break;
            }
            if (put(i) || i.clip.scrolls.length)
                break;
            if (!some(meet(i.r, i.clip.hard)) || i.el !== root && (i.r.l >= pageBox.r || i.r.r <= pageBox.l))
                branch = i;
        }
    }
    for (const [i, lost] of lostIn)
        add(lost[0].page ? 'outside' : 'cut', i.el, i.r, `"${name(lost[0].el)}"`
            + `${lost.length > 1 ? ` and ${lost.length - 1} more` : ''} wholly out of sight past its ${lost[0].side}, where nothing scrolls`, { how: 'whole' });

    /* A card is a box somebody can see the edge of. */
    const behind = (el) => { for (el = up(el); el; el = up(el)) if (filled(css(el))) return css(el).backgroundColor; return 'rgb(255, 255, 255)'; };
    const edged = ({ el, s }) => ['Top', 'Right', 'Bottom', 'Left'].filter((e) => parseFloat(s[`border${e}Width`]) > 0
            && rgba(s[`border${e}Color`])[3] > 0.1).length > 2
        || s.backgroundImage !== 'none' || rgba(s.backgroundColor)[3] >= 0.1 && s.backgroundColor !== behind(el);
    const spills = new Map();
    for (const { item, parts, clip } of pieces)
        for (let i = item; i && i.el !== document.body && !item.roams && !item.tilted; i = i.parent)
        {
            if (i.boxed && i.s.display !== 'inline' && !(i === item && is(item.el, 'img, video')) && edged(i))
            {
                for (const part of parts)
                {
                    const b = ink(meet(part, clip.shown));
                    const [side, by] = Object.entries({ right: b.r - i.r.r, left: i.r.l - b.l, bottom: b.b - i.r.b, top: i.r.t - b.t })
                        .reduce((a, e) => e[1] > a[1] ? e : a);
                    if (some(b) && by > 2 && by > (spills.get(i)?.by ?? 0))
                        spills.set(i, { by, side, el: item.el });
                }
                break;
            }
            if (put(i) || i.s.float !== 'none' || i !== item && i.s.overflowX !== 'visible')
                break;
        }
    /* What makes the page scroll sideways is said already. */
    for (const [i, { by, side, el }] of spills)
        if (![...wrong.keys()].some((w) => under(w, i.el)))
            add('spilled', i.el, i.r, `"${name(el)}" goes ${px(by)} past its ${side}`);

    /* ---- covered ---- */

    const points = (b, across, down) => down.flatMap((y) => across.map((x) => [b.l + wide(b) * x, b.t + high(b) * y]));
    let away = 0;
    const hidden = new Set();
    const report = (i, b, by, say) =>
    {
        hidden.add(i.el);
        by = wholeOf(by, i.el);
        add('covered', i.el, b, say(by), { by });
    };

    for (const c of controls)
    {
        if (c.roams)
            continue;
        const b = meet(c.most, meet(c.clip.shown, view));
        if (!some(b, 2))
        {
            away++;
            continue;
        }
        const taken = points(b, [0.5], [0.5]).concat(points(b, [0.25, 0.75], [0.25, 0.75]))
            .map(([x, y]) => topAt(x, y)).filter((h) => h && !works(h, c.el) && !under(c.el, h)
                /* A see-through field laid over a drawn one takes the press for it. */
                && !(css(h).opacity === '0' && is(h, 'input')));
        const by = taken[0];
        /* Another control on its edge is an overlap, or leaves it small. */
        if (taken.length < 2 || passing(by) || at.get(by)?.roams || closest(by, CONTROLS) && under(topAt(...mid(b)), c.el))
            continue;
        if (document.activeElement === c.el && taken.length === 5)
            report(c, c.r, by, (e) => `has the focus, behind ${label(e)}`);
        else if (!clears(c, c.r, by, box(by.getBoundingClientRect())))
            report(c, c.r, by, (e) => `${taken.length === 5 ? 'all' : 'part'} of it is under ${label(e)}, which takes the press`);
    }
    for (const t of text)
    {
        /* One text in two colors, each layer showing its part. */
        if (text.some((o) => o !== t && o.text === t.text && Math.abs(o.lines[0].l - t.lines[0].l) < 2 && Math.abs(o.lines[0].t - t.lines[0].t) < 2))
            continue;
        if (t.gone || t.item.roams || t.item.s.pointerEvents === 'none' || [...hidden].some((el) => under(t.item.el, el)))
            continue;
        for (const line of t.lines)
        {
            const b = meet(line, meet(t.item.flow.shown, meet(t.item.flow.hard, view)));
            if (!some(b, 2))
            {
                away++;
                continue;
            }
            const el = t.item.el, shape = [];
            const taken = points(b, [0.04, 0.2, 0.35, 0.5, 0.65, 0.8, 0.96], [0.3, 0.7]).flatMap(([x, y]) =>
            {
                if (under(topAt(x, y), el))
                    return [];
                const all = stackAt(x, y), n = all.findIndex((e) => under(e, el));
                if (n < 0)
                {
                    shape.push(1);
                    return [];
                }
                /* What it's in comes first only by its ::before or ::after. */
                return all.slice(0, n).filter((e) => under(el, e) ? backed(e) : paints(e)).slice(0, 1);
            });
            const cutter = shape.length > 2 && shapedBy(el);
            if (cutter)
                add('cut', el, line, `part of its text cut off by the shape of ${label(cutter)}`);
            if (taken.length > 2 && !passing(taken[0]) && !at.get(taken[0])?.roams
                && !clears(t.item, line, taken[0], box(taken[0].getBoundingClientRect())))
            {
                report(t.item, line, taken[0], (e) => `its text is under ${label(e)}`);
                break;
            }
        }
    }
    function shapedBy (el)
    {
        for (; el; el = up(el))
        {
            const s = css(el);
            if (s.clipPath !== 'none' || s.overflowX !== 'visible' && parseFloat(s.borderTopLeftRadius))
                return el;
        }
        return null;
    }

    /* What a bar fixed to the screen covers at the end of the page, seen
       from anywhere in it. */
    const bars = items.filter((i) => i.clip.pinned && live(i) && !i.hidden && paints(i.el) && !passing(i.el)
        && some(meet(i.r, view)) && wide(i.r) * high(i.r) < 0.6 * W * H
        && under(topAt(...mid(meet(i.r, view))), i.el));
    for (const bar of bars)
        for (const { item, parts, clip } of pieces)
            if (!clip.pinned && !clip.scrolls.length && !hidden.has(item.el) && !is(item.el, 'img, video'))
            {
                const b = parts.find((p) => some(meet(p, clip.hard)) && p.r + sx > 0 && p.l + sx < W && p.b + sy > 0
                                            && high(p) < H / 2 && !clears(item, p, bar.el, bar.r)
                                            && some(meet({ ...p, t: 0, b: 1 }, { ...bar.r, t: 0, b: 1 })));
                if (b)
                    report(item, b, bar.el, (e) => `under ${label(e)} however far the page is scrolled`);
            }

    /* ---- overlap ---- */

    const apart = (a, b, x, y) =>
    {
        const all = inside(view, x, y) ? stackAt(x, y) : [];
        const [n, m] = [a, b].map((e) => all.indexOf(e));
        if (n >= 0 && m >= 0)
            return all.slice(Math.min(n, m), Math.max(n, m)).some((e) => paints(e) || backed(e));
        const between = (e, other) => { for (; e && !under(other, e); e = up(e)) if (paints(e) && inside(box(e.getBoundingClientRect()), x, y)) return true; return false; };
        return between(a, b) || between(b, a);
    };
    const pairs = (list, each) =>
    {
        list.sort((a, b) => a.b.t - b.b.t);
        list.forEach((p, n) =>
        {
            for (let m = n + 1; m < list.length && list[m].b.t < p.b.b; m++)
                if (some(meet(p.b, list[m].b), 2))
                {
                    const [a, b] = p.order <= list[m].order ? [p, list[m]] : [list[m], p];
                    each(a, b, meet(p.b, list[m].b));
                }
        });
    };
    const settles = (a, b) => passing(a.i.el) || passing(b.i.el)
        || clears(a.i, a.b, b.i.el, b.b) || clears(b.i, b.b, a.i.el, a.b);

    pairs(text.filter((t) => !t.gone && !t.item.roams && !t.item.tilted
        /* A big number or word behind the rest, there to be seen through. */
        && rgba(t.item.s.color)[3] * faint(t.item.el) > 0.25).flatMap((t) => t.lines.map((l) =>
        ({ i: t.item, order: t.item.order, b: ink(meet(l, meet(t.item.flow.hard, t.item.flow.shown))) }))),
          (a, b, both) =>
    {
        if (!apart(a.i.el, b.i.el, ...mid(both)) && !settles(a, b))
            add('overlap', a.i.el, a.b, a.i === b.i ? 'its lines run into each other'
                : `its text runs into "${name(b.i.el)}"`, { by: a.i === b.i ? null : b.i.el });
    });
    /* Words pushed onto a picture's edge; those laid over it on purpose are
       within it, or put there. */
    const placed = (i, other) => { for (; i && !under(other.el, i.el); i = i.parent) if (put(i)) return true; return false; };
    const pictures = items.filter((i) => live(i) && !i.hidden && is(i.el, 'img, svg, video') && wide(i.r) >= 24 && high(i.r) >= 24);
    for (const t of text)
        for (const p of pictures)
        {
            const l = !t.gone && !t.item.tilted && !under(t.item.el, p.el) && t.lines.find((b) => some(meet(meet(ink(b), t.item.flow.shown), meet(p.r, p.clip.shown)), 4));
            if (l && !holds(p.r, ink(l)) && !placed(t.item, p) && !placed(p, t.item) && !settles({ i: t.item, b: l }, { i: p, b: p.r }))
                add('overlap', t.item.el, l, `its text runs onto the edge of ${name(p.el) ? `"${name(p.el)}"` : label(p.el)}`, { by: p.el });
        }
    pairs(controls.filter((c) => !c.roams).flatMap((c) => c.rects.map((r) =>
        ({ i: c, order: c.order, b: meet(c.s.display === 'inline' ? ink(r) : r, c.clip.shown) }))),
          (a, b, both) =>
    {
        const [e, f] = [a.i.el, b.i.el];
        /* One wholly in the other is a button on a card, or in a field. */
        if (under(e, f) || under(f, e) || holds(a.b, b.b) || holds(b.b, a.b)
            || works(e, f) || works(f, e) || hidden.has(e) || hidden.has(f) || settles(a, b))
            return;
        /* A row of faces, each a little over the last. */
        if (up(up(e)) === up(up(f))
            && [e, f].every((c) => !c.innerText?.trim() && c.querySelector('img')))
            return;
        add('overlap', e, a.b, `shares ${px(wide(both))} by ${px(high(both))} with "${name(f)}", so a press there is for one of them`, { by: f });
    });

    /* ---- small ---- */

    const reach = (c, b) =>
    {
        const [x, y] = mid(b);
        const go = (dx, dy) =>
        {
            for (let n = 1; n <= touch; n++)
            {
                const h = topAt(x + dx * n, y + dy * n);
                if (!h)
                    return n - 0.5;
                if (!works(h, c.el))
                    /* Behind a bar only for now, it's as big as its box. */
                    return !under(c.el, h) && (passing(h) || clears(c, c.r, h, box(h.getBoundingClientRect())))
                        ? Math.max(n, dx ? wide(b) / 2 : high(b) / 2) : n - 0.5;
            }
            return touch;
        };
        return [go(-1, 0) + go(1, 0), go(0, -1) + go(0, 1)];
    };
    /* On its line or the next, since where a line breaks changes with the width. */
    const wordsRound = (c) =>
    {
        const block = blockOf(up(c.el));
        return text.some((t) => t.lines.some((l) => c.rects.some((r) => l.t < r.b + high(r) && l.b > r.t - high(r)))
                                && under(t.item.el, block) && /[\p{L}\p{N}]/u.test(t.text)
                                && !closest(t.item.el, CONTROLS));
    };

    for (const c of controls)
    {
        const inView = holds(view, c.r) && holds(c.clip.shown, c.r);
        const labels = [...c.el.labels ?? []].map((l) => at.get(l)).filter((l) => l && some(l.r));
        const b = c.most;
        const drawn = [...c.el.querySelectorAll('img, svg')].flatMap((e) => at.get(e) ?? []);
        const boxes = [b, ...[...labels, ...drawn].map((l) => l.r)].map((r) => [wide(r), high(r)]);
        const [w, h] = inView && !hidden.has(c.el) ? reach(c, b)
            : boxes.reduce((a, r) => Math.min(...r) > Math.min(...a) ? r : a);

        if (hidden.has(c.el) || w >= touch - 1 && h >= touch - 1)
            continue;
        /* WCAG's exceptions: in a line of text, the browser's own size, and
           for its 24 px, room round it. */
        if ((c.s.display === 'inline' || /^inline/.test(c.s.display) && !filled(c.s) && !lined(c.s) && high(b) < 1.6 * parseFloat(c.s.fontSize)) && wordsRound(c)
            || is(c.el, '[type=checkbox], [type=radio], [type=range]') && c.s.appearance === 'auto' && high(b) <= 16)
            continue;
        const [x, y] = mid(b), half = touch / 2;
        if (touch <= 24 && !controls.some((o) => o !== c && !under(o.el, c.el) && !under(c.el, o.el) && o.rects.some((r) =>
        {
            const near = [Math.min(Math.max(x, r.l), r.r) - x, Math.min(Math.max(y, r.t), r.b) - y];
            const [ox, oy] = mid(r), little = wide(r) < touch || high(r) < touch;
            return Math.hypot(...near) < half || little && Math.hypot(ox - x, oy - y) < touch;
        })
            /* What only passes under a bar is no neighbor of what's on it. */
            && !clears(c, c.r, o.el, o.r) && !clears(o, o.r, c.el, c.r)))
            continue;
        /* Out of view, what a pseudo-element adds to it can't be asked. */
        const near = { l: c.r.l - half, t: c.r.t - half, r: c.r.r + half, b: c.r.b + half };
        const more = !(inView && holds(view, near)) && ['::before', '::after'].some((p) => pseudo(c.el, p)?.position === 'absolute');
        add('small', c.el, c.r, more ? 'may be too small to press: out of view or at its edge, its ::before or ::after not measured'
            : `${px(w < touch ? w : Math.max(w, wide(b)))} by ${px(h < touch ? h : Math.max(h, high(b)))} to press, under ${touch}`, { unsure: more });
    }

    /* ---- broken ---- */

    /* Where nothing is about code, NaN is never a word, and undefined only
       after `an' or the like. */
    const code = document.querySelector('code, pre, kbd, samp');
    const junk = (words, block) =>
    {
        const long = block.textContent.trim().length > 60, prose = code && long;
        for (const m of words.matchAll(/\[object \w+\]|\bInvalid Date\b|\{\{.*?\}\}|\b(?:undefined|NaN)\b/g))
        {
            const before = words.slice(0, m.index);
            const word = code ? /\b(is|are|was|were|be|been|an|the|or|not|left|returns?)\s$/i
                : m[0] === 'NaN' ? /^\b$/ : long ? /\b(an|the|or|of|to|is|are|left|leaves? \w+|remains?)\s$/i
                    : /\b(an|the|or|of|left|remains?)\s$/i;
            if (!/^(undefined|NaN)$/.test(m[0]) || /[$#%\u20ac\u00a3]$/.test(before) || !prose && !word.test(before))
                return m[0];
        }
        return null;
    };
    for (const t of text)
    {
        const m = !t.gone && !t.item.el.isContentEditable && !closest(t.item.el, 'code, pre, kbd, samp, tt, var') && junk(t.text, blockOf(t.item.el));
        if (m)
            add('broken', t.item.el, t.item.r, `says "${m}"`, { how: /^\{/.test(m) ? 'template' : m });
    }
    for (const i of items.filter((p) => live(p) && !p.hidden && p.boxed))
    {
        const el = i.el;
        if (el.localName === 'img' && (el.hasAttribute('src') || el.srcset) && el.complete && !el.naturalWidth)
            add('broken', el, i.r, `the picture didn't load${el.getAttribute('src') ? `: ${said(el.getAttribute('src'))}` : ', its src is empty'}`);
        else if (is(el, 'a[href], button, [role=button], [role=link]'))
        {
            const drawn = runs.some((t) => under(t.item.el, el)) || items.some((d) => under(d.el, el)
                && (d.el.ownerSVGElement || d.el !== el && (is(d.el, `${PICTURES}, svg, input`) || filled(d.s)
                        || lined(d.s) || d.s.boxShadow !== 'none')
                || d.s.backgroundImage !== 'none' || (d.s.maskImage ?? 'none') !== 'none'
                || ['::before', '::after'].some((p) => { const q = pseudo(d.el, p); return q && (q.content !== '""' || filled(q) || lined(q)); })));
            if (drawn)
                continue;
            const named = el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.title || el.labels?.length;
            const edged = filled(i.s) || lined(i.s);
            /* Clear, but laid over something: a card that's all one link. */
            const laid = some(i.r) && (text.some((t) => t.lines.some((l) => holds(i.r, l)))
                || items.some((p) => is(p.el, `${PICTURES}, svg`) && some(p.r) && holds(i.r, p.r)));
            if (!(named && (edged || laid)))
                add('broken', el, i.r, named ? 'draws nothing' : 'empty: no words, picture or name');
        }
    }

    /* ---- contrast ---- */

    for (const { target, detail, unsure } of pale)
    {
        /* A list within the list goes down through shadow roots, which may
           have gone since axe looked. */
        const el = [target[0]].flat().reduce((home, s) => (home?.shadowRoot ?? home)?.querySelector(s), document);
        if (el && at.has(el) && live(at.get(el)))
            add('contrast', el, at.get(el).r, detail, { unsure });
    }

    /* ---- faint ---- */

    /* By computed colors, like the rest, so nothing has to be drawn or
       scrolled to: what lies on a picture is counted, not guessed at. */
    const LEAST = 3, CLEAR = [0, 0, 0, 0];
    const SHAPES = 'path, rect, circle, ellipse, line, polyline, polygon, use';
    const TOGGLES = ['checkbox', 'radio', 'switch'].map((k) => `input[type=${k}], [role=${k}]`).join();
    const FIELDS = 'select, textarea, input:not([type=button], [type=submit], [type=reset], [type=image], '
        + '[type=checkbox], [type=radio], [type=range], [type=color], [type=file])';
    const scheme = css(root).colorScheme === 'normal' ? document.querySelector('meta[name=color-scheme]')?.content ?? '' : css(root).colorScheme;
    const canvas = /dark/.test(scheme) && (!/light/.test(scheme) || matchMedia('(prefers-color-scheme: dark)').matches)
        ? [18, 18, 18, 1] : [255, 255, 255, 1];
    const masked = (s) => (s.maskImage ?? 'none') !== 'none';
    const over = (a, b) =>
    {
        const o = a[3] + b[3] * (1 - a[3]);
        return o ? [...[0, 1, 2].map((n) => (a[n] * a[3] + b[n] * b[3] * (1 - a[3])) / o), o] : CLEAR;
    };
    const thin = ([r, g, b, a], o) => [r, g, b, a * o];
    /* The ::before and ::after there are to see. */
    const pseudos = (el) => ['::before', '::after'].flatMap((p) => pseudo(el, p) ?? []).filter((q) => +q.opacity
        && q.visibility === 'visible' && !/^0( 0)?$/.test(q.scale) && !/^matrix\((0,|[^,]+, 0, 0, 0,)/.test(q.transform));
    const tinted = (el) => pseudos(el).some(filled);
    const layers = !kinds.includes('faint') ? [] : items.filter((i) => !i.hidden && !i.el.ownerSVGElement && some(i.r)
        && (is(i.el, PICTURES) || filled(i.s) || tinted(i.el)));
    /* What `ink' drawn on `el' comes out as, at the middle of `from', or
       null if that can't be told. */
    const seen = (ink, el, from) =>
    {
        const [x, y] = mid(from.r);
        let laid = null;
        for (let e = el, last = null; ink && e; last = e, e = up(e))
        {
            const s = css(e), ground = rgba(s.backgroundColor);
            if (ink[3] < 0.99)
                laid ??= layers.filter((i) => (i.order < from.order || i.s.zIndex < 0) && inside(i.r, x, y) && !under(from.el, i.el));
            /* What else is in `e', over its own color. */
            for (const i of ink[3] < 0.99 ? laid.filter((l) => l.el !== e && under(l.el, e) && !(last && under(l.el, last))).reverse() : [])
            {
                if (i.s.zIndex < 0 || is(i.el, PICTURES) || i.s.backgroundImage !== 'none' || +i.s.opacity !== 1 || masked(i.s) || tinted(i.el))
                    return null;
                ink = over(ink, rgba(i.s.backgroundColor));
            }
            /* The page's own color goes past its box. */
            if (ink[3] < 0.99 && (e === root || e === document.body || inside(at.get(e)?.r ?? view, x, y)))
            {
                /* A field's picture is its arrow or its tick. */
                const plain = s.backgroundImage === 'none'
                    || is(e, 'input, select') && !/gradient/.test(s.backgroundImage) && ground[3] === 1;
                if (!plain || masked(s) || e !== el && tinted(e))
                    return null;
                ink = over(ink, ground);
            }
            if (s.filter !== 'none' || s.mixBlendMode !== 'normal')
                return null;
            ink = thin(ink, +s.opacity);
        }
        return ink && over(ink, canvas);
    };
    const light = (c) => [0.2126, 0.7152, 0.0722].reduce((sum, k, n) =>
        sum + k * (c[n] <= 10.31475 ? c[n] / 255 / 12.92 : ((c[n] / 255 + 0.055) / 1.055) ** 2.4), 0);
    const ratio = (a, b) => { const [p, q] = [light(a), light(b)]; return (Math.max(p, q) + 0.05) / (Math.min(p, q) + 0.05); };
    const hex = (c) => `#${c.slice(0, 3).map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`;

    let untold = 0;
    /* `pairs': two colors side by side, either null where it can't be told.
       One pair that's plain enough is enough. */
    const judge = (el, r, what, pairs) =>
    {
        const best = pairs.filter(([a, b]) => a && b).map(([a, b]) => ({ a, b, by: ratio(a, b) }))
            .reduce((m, p) => p.by > (m?.by ?? 0) ? p : m, null);
        /* The focus may be all that marks it, for now. */
        if (best?.by >= LEAST && what === 'edge' && document.activeElement === el)
            untold++;
        if (best?.by >= LEAST || what === 'icon' && !pairs.length)
            return;
        if (pairs.some(([a, b]) => !a || !b))
            untold++;
        else if (what === 'edge' && !(best?.by >= 1.02))
            add('faint', el, r, 'has no edge: nothing drawn says where it is', { unsure: true, how: what });
        else
            add('faint', el, r, `its ${what}: ${Math.floor(best.by * 100) / 100}:1, ${hex(best.a)} on ${hex(best.b)} (at least ${LEAST})`, { how: what });
    };
    const on = (ink, el, from) => [seen(ink, el, from), seen(CLEAR, el, from)];
    const SIDES = ['Top', 'Right', 'Bottom', 'Left'];
    const borders = (s) => SIDES.filter((e) => parseFloat(s[`border${e}Width`]) > 0).map((e) => rgba(s[`border${e}Color`]));
    const quote = (q) => /^("[\s\u200b\ufeff]*"|counter|open-quote|close-quote)/.test(q.content);
    /* A shadow that's sharp enough to be a line. */
    const sharp = (w) =>
    {
        const [x = 0, y = 0, blur = 0, spread = 0] = (w.replace(/[a-z-]+\([^)]*\)/, '').match(/-?[\d.]+px/g) ?? []).map(parseFloat);
        return Math.max(Math.abs(x), Math.abs(y)) + spread - blur / 2 > 0;
    };

    /* What a box's edge is told by: its border, its fill, a ring round it.
       Each on what's under `from', the one asked about. */
    const edges = (i, from = i) =>
    {
        if (!some(i.r))
            return { lines: [], fill: [] };
        const out = up(i.el), rings = i.s.boxShadow === 'none' ? [] : i.s.boxShadow.split(/,(?![^(]*\))/)
            .filter(sharp).map((w) => /[a-z-]+\([^)]*\)/.exec(w)?.[0]).filter(Boolean).map(rgba);
        if (i.s.outlineStyle !== 'none' && parseFloat(i.s.outlineWidth) > 0)
            rings.push(rgba(i.s.outlineColor));
        const lines = borders(i.s).map((c) => seen(c, i.el, from));
        const round = lines.length || rings.length || filled(i.s) ? seen(CLEAR, out, from) : null;
        const plate = lines.length || filled(i.s) ? seen(CLEAR, i.el, from) : null;
        return { lines: [...lines.flatMap((c) => [[c, round], [c, plate]]), ...rings.map((c) => [seen(thin(c, +i.s.opacity), out, from), round]),
                         ...pseudos(i.el).flatMap((q) => [...borders(q), ...filled(q) ? [q.backgroundImage === 'none' ? rgba(q.backgroundColor) : null] : []]
                             .flatMap((c) => { const line = seen(c && thin(c, +q.opacity), i.el, from); return [[line, seen(CLEAR, i.el, from)], [line, seen(CLEAR, out, from)]]; }))],
                 fill: filled(i.s) ? [[plate, round]] : [] };
    };
    const allEdges = (i) => Object.values(edges(i)).flat();

    /* The colors a <use> draws in, as what it names has them from it. */
    const borrowed = (el) =>
    {
        const id = (el.getAttribute('href') ?? el.getAttribute('xlink:href') ?? '').trim();
        const of = id.startsWith('#') && [el.getRootNode(), document].map((h) => h.getElementById?.(id.slice(1))).find(Boolean);
        if (!of)
            return [null];
        const { color } = css(el);
        return [of, ...of.querySelectorAll('*')].filter((e) => is(e, SHAPES)).flatMap((e) => ['fill', 'stroke'].flatMap((k) =>
        {
            /* Its own is one it's given, or one its parent hasn't. */
            const clear = `${k}Opacity`;
            let v = css(el)[k], o = 1, set = false, given = false;
            for (let a = e; a; a = a === of ? null : parentOf(a))
            {
                const mine = css(a)[k], said = (a.style?.[k] || a.getAttribute(k) || '').toLowerCase();
                o *= css(a).opacity;
                given ||= a.style?.[clear] || a.hasAttribute(`${k}-opacity`) || css(a)[clear] !== css(parentOf(a) ?? a)[clear];
                if (set || said === 'inherit' || !said && mine === css(parentOf(a) ?? a)[k])
                    continue;
                set = true;
                /* In a rule, currentColor can't be told from the same color. */
                v = said === 'currentcolor' ? color : !said && mine === css(a).color && mine !== color ? 'url' : mine;
            }
            return v === 'none' ? [] : /^(url|context)/.test(v) ? [null] : [thin(rgba(v), o * css(given ? e : el)[clear])];
        }));
    };
    const shapeInks = (i) =>
    {
        if (i.el.localName === 'use')
            return borrowed(i.el);
        const { fill, stroke, strokeWidth, fillOpacity, strokeOpacity } = i.s;
        const flat = i.el.getBBox?.();
        return [flat && !(flat.width && flat.height) ? 'none' : fill, parseFloat(strokeWidth) ? stroke : 'none'].flatMap((v, n) =>
            v === 'none' ? [] : /^(url|context)/.test(v) ? [null] : [thin(rgba(v), +[fillOpacity, strokeOpacity][n])]);
    };
    /* What's drawn in `inner', each on what it's drawn on. One with so many
       shapes is a drawing, not an icon. */
    const drawnIn = (inner) => inner.filter((i) => i.el.ownerSVGElement).length > 100 ? [[null, null]] : inner.flatMap((i) =>
    {
        const { el, s } = i;
        if (el.ownerSVGElement)
            return el.localName === 'image' ? [[null, null]]
                : is(el, SHAPES) && (wide(i.r) || high(i.r)) && !el.closest('defs, clipPath, mask, symbol, pattern, marker')
                    ? shapeInks(i).filter((c) => !c || c[3]).map((c) => [...on(c, el, i), i.r]) : [];
        if (!some(i.r))
            return [];
        if (is(el, 'img, canvas, video, object, embed, iframe'))
            return [[null, null]];
        return [
            ...masked(s) ? [[...on(thin(rgba(s.backgroundColor), +s.opacity), up(el), i), i.r]]
                : s.backgroundImage !== 'none' ? [[null, null]] : [],
            ...(glyphs.get(el) ?? []).map((c) => [...on(c, el, i), i.r]),
            ...pseudos(el).flatMap((q) => (masked(q) ? [rgba(q.backgroundColor)] : /^url/.test(q.content) ? [null]
                : !quote(q) ? [rgba(q.color)] : q.backgroundImage === 'none'
                    ? [...filled(q) ? [rgba(q.backgroundColor)] : [], ...borders(q)] : [null])
                .map((c) => c && thin(c, +q.opacity)))
                .filter((c) => !c || c[3]).map((c) => [...on(c, el, i), i.r]),
        ];
    });
    /* Words say what a control is; a cross, or a letter of an icon font, is
       an icon, and a number is neither. */
    const worded = new Set(), glyphs = new Map();
    for (const t of kinds.includes('faint') ? runs : [])
        if (/\p{L}/u.test(t.text))
            for (let e = t.lines.some((l) => l.r + sx > 0 && l.b + sy > 0) && t.item.el; e && !worded.has(e); e = up(e))
                worded.add(e);
        else if (!/\p{N}/u.test(t.text))
            glyphs.set(t.item.el, [rgba(t.item.s.color)]);
    const wordy = (el) => worded.has(el);
    /* What's in it was walked right after it. */
    const inIt = (el) =>
    {
        const from = at.get(el).order;
        let end = from;
        while (end < items.length && under(items[end].el, el))
            end++;
        return items.slice(from, end).filter((i) => !i.hidden && i.boxed);
    };

    const drawnBox = (c) => [c, ...inIt(c.el)].flatMap((i) => i.el.ownerSVGElement ? [] : allEdges(i)).concat(drawnIn([c, ...inIt(c.el)]));

    const looked = kinds.includes('faint') ? controls.filter((c) => !c.roams && !c.el.ownerSVGElement) : [];
    const fields = looked.filter((c) => is(c.el, FIELDS));
    const boxes = items.filter((i) => fields.length && i.boxed && !i.hidden && !i.el.ownerSVGElement && high(i.r) < H);
    for (const c of looked)
    {
        if (is(c.el, FIELDS))
        {
            /* A border or a line is often on what holds the field. Once
               something marks it out, a bar it's in says no more. */
            const round = boxes.filter((i) => i !== c && holds(i.r, c.r)
                && (high(i.r) <= high(c.r) + 24 && wide(i.r) < W * 0.98
                    || wide(i.r) <= wide(c.r) + 120 && high(i.r) <= high(c.r) + 60 && !fields.some((o) => o !== c && under(o.el, i.el))))
                .sort((a, b) => wide(a.r) * high(a.r) - wide(b.r) * high(b.r));
            const pairs = [];
            for (const i of [c, ...round])
            {
                const { lines, fill } = edges(i, c), marked = pairs.some(([a, b]) => a && b && ratio(a, b) >= 1.02);
                pairs.push(...lines, ...marked ? [] : fill);
            }
            judge(c.el, c.r, 'edge', pairs);
        }
        else if (is(c.el, TOGGLES))
        {
            if (!(c.el.localName === 'input' && c.s.appearance !== 'none') && !wordy(c.el))
                judge(c.el, c.r, 'edge', drawnBox(c));
        }
        else if (!is(c.el, 'input') && !wordy(c.el))
        {
            const inner = inIt(c.el);
            /* One with a photo in it isn't an icon. */
            if (inner.some((i) => is(i.el, PICTURES) && Math.max(wide(i.r), high(i.r)) > 64))
                continue;
            /* Thin bars make an icon too; anything bigger may be a swatch. */
            const drawn = drawnIn([c, ...inner]).concat(inner.filter((i) => !i.el.ownerSVGElement && !i.el.childElementCount
                && Math.min(wide(i.r), high(i.r)) <= 8 && !masked(i.s) && i.s.backgroundImage === 'none').flatMap((i) => allEdges(i).map(([a, b]) => [a, b, i.r])));
            /* Two parts mark each other out only where they meet. */
            const inks = drawn.filter(([a]) => a);
            judge(c.el, c.r, 'icon', drawn.concat(inks.flatMap(([a,, r], n) => inks.slice(n + 1).flatMap(([b,, q]) =>
                a.some((v, k) => v !== b[k]) && r.l <= q.r + 1 && q.l <= r.r + 1 && r.t <= q.b + 1 && q.t <= r.b + 1 ? [[a, b]] : []))));
        }
    }
    /* A check box or switch drawn in the label of its own, which is out of sight. */
    const homes = kinds.includes('faint') ? [document, ...items.flatMap((i) => shadowOf(i.el) ?? [])] : [];
    for (const el of homes.flatMap((h) => [...h.querySelectorAll('input[type=checkbox], input[type=radio]')]))
    {
        if (at.has(el) || el.disabled)
            continue;
        const labels = [...el.labels ?? []].flatMap((l) => at.get(l) ?? []);
        const i = labels.flatMap((l) => inIt(l.el)).find((n) => live({ ...n, quiet: closest(n.el, '[inert]') }) && !n.off && !n.el.ownerSVGElement
            && some(n.r, 7) && wide(n.r) <= 72 && high(n.r) <= 48 && !wordy(n.el));
        if (i)
            judge(i.el, i.r, 'edge', drawnBox(i).concat(labels.flatMap(allEdges)));
    }
    if (untold)
        add(KINDLESS, root, view, `icons and edges whose contrast wasn't measured (pictures, on one, a gradient or a filter, or with the focus): ${untold}`, { unsure: true, how: 'faint' });

    /* ---- what wasn't looked at ---- */

    const waits = items.filter((i) => live(i) && i.el.localName === 'img' && !i.el.complete);
    if (waits.length && kinds.includes('broken'))
        add(KINDLESS, waits[0].el, waits[0].r, `pictures that haven't loaded yet: ${waits.length}`, { unsure: true });
    const moving = running.length - endless.length;
    if (moving)
        add(KINDLESS, running.find((a) => !endless.includes(a)).effect.target, null,
            `animations that haven't ended: ${moving}, and what they move was measured on its way`, { unsure: true });
    if (away && kinds.includes('covered'))
        add(KINDLESS, root, view, `${away} controls and lines of text are out of view, where nothing says what covers them`, { unsure: true });

    return { found, used: [...used] };
};
