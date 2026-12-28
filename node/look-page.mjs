/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * look-page.mjs -- what a page is told, and asked, for its pictures. It runs
 * in the page, so it uses nothing from outside itself, and remembers what it
 * saw from one call to the next.
 */

export const eyes = () =>
{
    const walk = (root) => [...root.querySelectorAll('*')].flatMap((e) => e.shadowRoot ? [e, ...walk(e.shadowRoot)] : e);
    const name = (e) => `${e.localName}${e.id && `#${e.id}`}${[...e.classList].slice(0, 2).map((c) => `.${c}`).join('')}`;
    const up = (e) => e.parentElement ?? e.getRootNode().host;
    const shows = (e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    const drawn = (e) => e.matches('img, svg, canvas, video');
    const texts = (e) => [...e.childNodes].filter((n) => n.nodeType === 3 && n.data.trim());
    const leaf = (e) => drawn(e) || texts(e).length > 0;
    /* Only takes up room, as what's left at the end for a bar to cover. */
    const room = (e) =>
    {
        const s = getComputedStyle(e);
        return e.matches('div, p, span, section, footer') && s.backgroundImage === 'none' && /^rgba\(.*, 0\)$/.test(s.backgroundColor)
            && s.boxShadow === 'none' && ['Top', 'Right', 'Bottom', 'Left'].every((side) => s[`border${side}Width`] === '0px')
            && ['::before', '::after'].every((part) => ['none', 'normal'].includes(getComputedStyle(e, part).content));
    };
    const place = (r) => ({ x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height });
    const spotsOf = (e) => (drawn(e) ? [e.getBoundingClientRect()] : texts(e).flatMap((n) =>
    {
        const range = document.createRange();
        range.selectNodeContents(n);
        return [...range.getClientRects()];
    })).map(place);
    const meet = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
    const within = (r, masks) => masks.some((m) => m.x <= r.x && m.y <= r.y && m.x + m.width >= r.x + r.width && m.y + m.height >= r.y + r.height);
    /* Three frames, for what a scroll sets off to show. The page's own clock
       may be stopped and its timers with it, but not an observer. */
    const frames = async () =>
    {
        for (let n = 0; n < 3; n++)
            await new Promise((ok) => new IntersectionObserver((_, o) => { o.disconnect(); ok(); }).observe(document.documentElement));
    };
    const inWindow = (r) => r.width && r.height && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
    const here = () => walk(document).filter((e) => leaf(e) && inWindow(e.getBoundingClientRect()) && shows(e));

    /* What has shown, and where, till it's in a picture. */
    const seen = new Map();
    /* Whoever else looks at this page, or a frame, has paused the same. */
    const endless = window[Symbol.for('shotbox: endless')] ??= new Set();
    const settled = [];
    /* Whether what's fixed in it is fixed to it, and not to the window. */
    const holds = (e) =>
    {
        const s = getComputedStyle(e);
        return ['transform', 'translate', 'scale', 'rotate', 'perspective', 'filter', 'backdropFilter'].some((name) => (s[name] ?? 'none') !== 'none')
            || /paint|layout|strict|content/.test(s.contain) || /transform|translate|scale|rotate|perspective|filter/.test(s.willChange);
    };
    const note = () =>
    {
        for (const e of here())
            if (!seen.has(e))
                seen.set(e, place(e.getBoundingClientRect()));
    };
    /* Nor is it missed if there's something in its place. */
    const found = (shown) =>
    {
        const all = new Set(shown), spots = seen.size ? shown.flatMap(spotsOf) : [];
        for (const [e, r] of seen)
            if (all.has(e) || spots.some((s) => meet(s, r)))
                seen.delete(e);
    };

    /* What moves by itself at its end, or held if it has none. What starts as
       another ends is, in turn. What goes by the scroll, or is paused, is the
       page's own. */
    const still = async () =>
    {
        for (let n = 0, some = true; some && n < 5; n++)
        {
            some = false;
            for (const a of [document, ...walk(document).map((e) => e.shadowRoot).filter(Boolean)].flatMap((root) => root.getAnimations()))
            {
                if (a.timeline !== document.timeline || a.playState !== 'running' || !a.playbackRate)
                    continue;
                some = true;
                if (Number.isFinite(a.effect?.getComputedTiming().endTime ?? 0))
                    a.finish();
                else
                {
                    endless.add(a);
                    a.pause();
                }
            }
            if (some)
                await frames();
        }
    };

    return {
        /* Pictures asked for only once they're near, and what shows itself only
           as it's scrolled to. What reduced motion and Playwright leave moving
           is put at its start. */
        async wake (scroll)
        {
            for (const i of document.querySelectorAll('img[loading="lazy"]'))
                i.loading = 'eager';
            for (const v of document.querySelectorAll('video'))
            {
                v.pause();
                /* Till that's on the screen, not only sought: a busy browser may
                   leave the frame before there. */
                let there = !v.requestVideoFrameCallback || v.readyState < 2;
                if (!there)
                    v.requestVideoFrameCallback(() => { there = true; });
                v.currentTime = 0;
                for (let n = 0; !there && n < 20; n++)
                    await frames();
            }
            for (const s of document.querySelectorAll('svg'))
            {
                s.pauseAnimations();
                s.setCurrentTime(0);
            }
            note();
            if (!scroll)
                return;
            const was = scrollY, end = document.documentElement.scrollHeight;
            for (let y = innerHeight / 4; y < end; y += innerHeight / 4)
            {
                scrollTo({ top: y, behavior: 'instant' });
                await frames();
                note();
            }
            scrollTo({ top: was, behavior: 'instant' });
            await frames();
        },

        /* The picture of the whole page has all that shows. */
        rest: () => found(walk(document).filter((e) => leaf(e) && shows(e))),

        gone: (masks) => [...seen].filter(([, r]) => !within(r, masks)).map(([e]) => ['gone by the picture:', name(e)]),

        async go (x, y)
        {
            for (const e of [document.documentElement, document.body])
                e?.style.setProperty('scroll-snap-type', 'none', 'important');
            scrollTo({ left: x, top: y, behavior: 'instant' });
            await frames();
        },

        frames,

        /* What stays at the window's top or foot put at the page's, where someone
           scrolled there has it: in a picture of the whole page it would lie across
           the middle, over what's there. By an animation, which adds to the page's own
           style and starts no transition of it. */
        settle ()
        {
            const end = Math.max(0, document.documentElement.scrollHeight - innerHeight), put = new Set();
            for (const e of walk(document))
            {
                const { position } = getComputedStyle(e), r = e.getBoundingClientRect(), over = [];
                for (let p = up(e); p; p = up(p))
                    over.push(p);
                if (!/fixed|sticky/.test(position) || over.some((p) => put.has(p)) || e.closest('dialog:modal, [aria-modal=true]'))
                    continue;
                let by = 0;
                if (position === 'sticky')
                {
                    /* One in a box that scrolls stays in that. */
                    if (over.some((p) => p !== document.body && p !== document.documentElement && !/^(visible|clip)$/.test(getComputedStyle(p).overflowY)))
                        continue;
                    const was = [e.style.getPropertyValue('position'), e.style.getPropertyPriority('position')];
                    e.style.setProperty('position', 'static', 'important');
                    by = e.getBoundingClientRect().top - r.top;
                    e.style.setProperty('position', ...was);
                }
                /* One in a box that's transformed goes with the page. */
                else if (r.height <= 0.9 * innerHeight && !over.some(holds))
                    by = (innerHeight - r.bottom < r.top / 2 ? end : 0) - scrollY;
                if (by)
                {
                    put.add(e);
                    settled.push(e.animate({ translate: `0 ${by}px` }, { duration: 0, fill: 'forwards', composite: 'add' }));
                }
            }
        },

        unsettle: () => settled.splice(0).forEach((a) => a.cancel()),

        /* Where the window is, and how much of its top and its foot is under what
           stays there as the page is scrolled, or what's in that: a column with
           nothing of the page under it is no bar. Nor is what fills the window, and
           what's behind a dialog isn't to be reached. */
        async stand ()
        {
            await still();
            const page = document.documentElement, at = { x: scrollX, y: scrollY, wide: page.scrollWidth, tall: page.scrollHeight, top: 0, foot: 0, by: null };
            const all = walk(document), stays = new Set(all.filter((e) =>
            {
                const { position, top, bottom } = getComputedStyle(e), r = e.getBoundingClientRect();
                return position === 'fixed' || position === 'sticky' && (r.top <= parseFloat(top) + 1 || r.bottom >= innerHeight - parseFloat(bottom) - 1);
            }));
            /* Each is after what it's in. */
            for (const e of all)
                if (stays.has(up(e)))
                    stays.add(e);
            /* What shows of one, which a box round it may cut. */
            const shown = (e) =>
            {
                let { left, top, right, bottom } = e.getBoundingClientRect();
                for (let p = up(e); stays.has(p); p = up(p))
                    if (getComputedStyle(p).overflow !== 'visible')
                    {
                        const r = p.getBoundingClientRect();
                        [left, top, right, bottom] = [Math.max(left, r.left), Math.max(top, r.top), Math.min(right, r.right), Math.min(bottom, r.bottom)];
                    }
                return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
            };
            const under = stays.size ? all.filter((e) => !stays.has(e) && (leaf(e) || !e.childElementCount && !room(e)) && inWindow(e.getBoundingClientRect()) && shows(e))
                .flatMap((e) => leaf(e) ? spotsOf(e) : place(e.getBoundingClientRect())) : [];
            for (const e of stays)
            {
                const r = shown(e), from = Math.max(0, r.top), to = Math.min(innerHeight, r.bottom), low = from + to > innerHeight;
                if (!inWindow(r) || to - from > 0.9 * innerHeight || !shows(e) || e.closest('dialog:modal, [aria-modal=true]') || !under.some((u) => meet(u, place(r))))
                    continue;
                if (low ? innerHeight - from > at.foot : to > at.top)
                    at.by = name(e);
                at[low ? 'foot' : 'top'] = Math.max(at[low ? 'foot' : 'top'], Math.ceil(low ? innerHeight - from : to));
            }
            return at;
        },

        /* What never stops moving put at `part' of its way, and which parts there
           are to look at: half, and where its keyframes are, as what blinks shows
           at some of them only. The whole is drawn again after: a browser draws
           only what's new, and may leave a letter's last edge out where another
           was before. */
        async hold (part)
        {
            const parts = new Set([0]), passed = [];
            await still();
            /* One that's no longer paused was the page's to end. */
            for (const a of [...endless].filter((a) => a.playState === 'paused'))
            {
                const { delay, duration, direction } = a.effect.getTiming();
                const { target } = a.effect, own = [0];
                const put = (at) => { a.currentTime = delay + (Number.isFinite(duration) ? at * duration : 0); };
                for (const at of [0.5, ...(a.effect.getKeyframes?.() ?? []).map((k) => k.computedOffset)])
                    if (at < 1 || direction.startsWith('alternate'))
                        own.push(direction.endsWith('reverse') ? 1 - at : at);
                own.forEach((at) => parts.add(at));
                /* What goes by more than all there's to see of it between two parts,
                   or from the last to its end, isn't seen whole. */
                if (target && !part)
                {
                    const box = target.parentElement ?? document.documentElement, wide = Math.min(innerWidth, box.clientWidth || innerWidth);
                    const at = [...own.sort((p, q) => p - q), 0.9999].map((at) => { put(at); return target.getBoundingClientRect(); });
                    if (at.some((r, n) => n && (Math.abs(r.x - at[n - 1].x) > wide + 1 || Math.abs(r.y - at[n - 1].y) > innerHeight + 1)))
                        passed.push(name(target));
                }
                put(part);
            }
            for (const s of walk(document).filter((e) => e.localName === 'svg'))
            {
                s.pauseAnimations();
                s.setCurrentTime(0);
            }
            const sheet = new CSSStyleSheet();
            sheet.replaceSync(':root { will-change: opacity }');
            document.adoptedStyleSheets.push(sheet);
            await frames();
            document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
            await frames();
            found(here());
            return { parts: [...parts], passed };
        },

        /* What in the picture says the page isn't whole, or unfinished. `masks'
           are boxes that aren't looked at. */
        async inspect ({ masks, inner })
        {
            const found = [], top = document.documentElement, PART = 'only what shows was compared of';
            /* A page is drawn whole, a frame as big as it is. */
            if (inner && (top.scrollHeight > innerHeight + 1 || top.scrollWidth > innerWidth + 1))
                found.push([PART, 'a frame']);

            for (const e of walk(document))
            {
                const r = e.getBoundingClientRect();
                if (e.ariaBusy === 'true' && e.checkVisibility({ visibilityProperty: true }) && !within(place(r), masks))
                    found.push(['it says it is still loading', name(e)]);
                /* A closed drawer waits beside the page. */
                if (r.right + scrollX <= 0 || r.bottom + scrollY <= 0 || r.left + scrollX >= Math.max(innerWidth, top.scrollWidth) || r.top + scrollY >= Math.max(innerHeight, top.scrollHeight))
                    continue;
                if (!r.width || !r.height || !e.checkVisibility({ visibilityProperty: true }) || within(place(r), masks))
                    continue;
                const { overflowX, overflowY } = getComputedStyle(e), scrolls = /auto|scroll/;
                /* A body's own scrolling is its page's, unless <html> has some. */
                if (e !== top && (e !== document.body || getComputedStyle(top).overflow !== 'visible')
                    && (e.scrollHeight > e.clientHeight + 1 && scrolls.test(overflowY) || e.scrollWidth > e.clientWidth + 1 && scrolls.test(overflowX)))
                    found.push([PART, inner ? `${name(e)} in a frame` : name(e)]);
                if (e.localName === 'img' && (e.currentSrc || e.src))
                {
                    if (!e.complete)
                        found.push(['not loaded', e.currentSrc || e.src]);
                    else if (!await e.decode().then(() => true, () => false))
                        found.push(['failed', e.currentSrc || e.src]);
                }
            }
            return found;
        },
    };
};
