/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * taps-page.mjs -- the part of taps() that runs in the page. It's sent as
 * source, so it's one function that uses nothing from out here. What it
 * returns is held by a handle, not by the window, for the page not to see.
 */

export const observe = (keyOf, run) =>
{
    const NOTABLE = 'a[href], button, input, select, textarea, summary, label, dialog, [role], [id], [data-testid]';
    /* Each takes a tap for itself, whatever it's in. */
    const CONTROL = `a[href], button, input, select, textarea, summary, [onclick], [contenteditable], ${
        ['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option'].map((r) => `[role=${r}]`).join()}`;
    const TYPED = 'textarea, select, [contenteditable]';
    const LONGEST = 200;

    const up = (el) => el.assignedSlot ?? el.parentElement ?? el.getRootNode().host ?? null;
    const holds = (a, el) => { for (; el; el = up(el)) if (el === a) return true; return false; };
    const deepest = (x, y) =>
    {
        let el = document.elementFromPoint(x, y);
        for (let in_; (in_ = el?.shadowRoot?.elementFromPoint(x, y)) && in_ !== el;)
            el = in_;
        return el;
    };

    /* Its own part, and not what it was given to hold. */
    const partOf = (el, e) => { for (let h; (h = e.getRootNode().host); e = h) if (h === el) return true; return false; };

    /* ---- names ---- */

    /* Never what's typed in a field, which can be anything. */
    const words = (el, most) =>
    {
        if (el.closest(TYPED) || el === document.body || el === document.documentElement)
            return '';
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) =>
            n.nodeType === 3 ? NodeFilter.FILTER_ACCEPT
            : n.matches(`${TYPED}, script, style`) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP);
        let s = '';
        while (s.length < most && walk.nextNode())
            s += `${walk.currentNode.data} `;
        return s.replace(/\s+/g, ' ').trim().slice(0, most);
    };
    const nameOf = (el) =>
    {
        const s = el.getAttribute('aria-label') || words(el, LONGEST) || el.getAttribute('alt')
            || (el.matches('input[type=submit], input[type=button], input[type=reset]') ? el.value : '')
            || (el.labels?.[0] ? words(el.labels[0], LONGEST) : '')
            || el.getAttribute('title') || el.getAttribute('placeholder') || '';
        return s.length > 40 ? `${s.slice(0, 39).trim()}...` : s;
    };
    const selectorOf = (el) =>
    {
        const root = el.getRootNode(), parts = [];
        for (let e = el; e; e = e.parentElement)
        {
            /* A form's own `id' may be a field of it. */
            const id = `#${CSS.escape(e.getAttribute('id') ?? '')}`;
            if (id !== '#' && root.querySelectorAll(id).length === 1)
            {
                parts.unshift(id);
                break;
            }
            const like = e.parentElement ? [...e.parentElement.children].filter((c) => c.localName === e.localName) : [];
            parts.unshift(like.length > 1 ? `${e.localName}:nth-of-type(${like.indexOf(e) + 1})` : e.localName);
        }
        return `${root.host ? `${selectorOf(root.host)} >> ` : ''}${parts.join(' > ')}`;
    };
    const ownKey = (el) =>
    {
        try { const k = keyOf(el); return /^(string|number)$/.test(typeof k) && k !== '' ? String(k) : null; }
        catch { return null; }
    };
    const thing = (el, key = null) => ({ selector: selectorOf(el), name: nameOf(el), key });

    /* ---- the thing aimed at, and what became of it ---- */

    const looks = (el) => JSON.stringify([el.localName,
        ...['id', 'data-testid', 'href', 'name', 'type', 'aria-label'].map((a) => el.getAttribute(a)), words(el, LONGEST)]);
    /* With a key too, since a row's Buy may become its Cancel. */
    const same = (aim, el) => el.localName === aim.tag && (!keyOf || ownKey(el) === aim.key) && looks(el) === aim.looks;
    const likes = (aim) => [...aim.root.querySelectorAll(aim.tag)].filter((e) => same(aim, e));
    const boxOf = (el) => { const { x, y, width, height } = el.getBoundingClientRect(); return { x, y, width, height }; };
    const at = (el, x, y) => [...el.getClientRects()].some((r) => x >= r.left && x < r.right && y >= r.top && y < r.bottom);
    const chain = (el) => { const all = []; for (; el; el = up(el)) all.push(el); return all; };

    const moment = (aim, x, y, under) =>
    {
        const over = chain(under), keyed = keyOf && aim.el.isConnected ? ownKey(aim.el) : aim.key;
        let now = aim.el, target = 'kept', sure = true;

        if (!now.isConnected || !same(aim, now))
        {
            target = now.isConnected ? 'changed' : 'replaced';
            const alike = now.isConnected && keyed === aim.key ? now : null;
            now = alike ?? over.find((e) => same(aim, e)) ?? (aim.sole ? likes(aim)[0] : null) ?? null;
            sure = aim.sole && !alike;
            if (!now && keyOf)
            {
                now = over.find((e) => e.localName === aim.tag && ownKey(e) === aim.key) ?? null;
                [target, sure] = [now ? 'changed' : target, false];
            }
        }
        if (!now?.getClientRects().length)
            [now, target] = [null, target === 'changed' ? target : 'gone'];

        const label = under?.closest('label');
        const inner = over.slice(0, Math.max(0, over.indexOf(now))).find((e) => e.matches(CONTROL) && e !== now.control && !partOf(now, e));
        const on = now && !inner && (over.includes(now) || label?.control === now);
        const here = Boolean(now && at(now, x, y));
        const around = Boolean(now && under && holds(under, now));
        const box = now && boxOf(now);
        /* What a person would call it: the message, not its third word. */
        const seen = on ? now : inner ?? over.find((e) => e.matches(NOTABLE) && !(now && holds(e, now))) ?? under;

        return {
            under: seen && thing(seen, keyOf ? ownKey(seen) : null),
            hit: !on ? 'other' : target === 'kept' ? 'target' : sure ? 'replacement' : 'lookalike',
            target,
            covered: !on && here && !around,
            through: !on && here && around,
            disabled: Boolean(now?.matches(':disabled')),
            moved: box && { x: Math.round(box.x - aim.box.x), y: Math.round(box.y - aim.box.y) },
            met: [...over, ...label?.control ? [label.control] : []].map(keyOf ? ownKey : looks).filter((k) => k !== null),
            shows: showing(aim.answer),
        };
    };

    /* ---- the answer ---- */

    const roots = new Set([document]);
    const visible = ({ selector, text = '' }) => [...roots].flatMap((root) => [...root.querySelectorAll(selector)].filter((e) =>
        e.getClientRects().length && e.checkVisibility({ opacityProperty: true, visibilityProperty: true })
        && (!text || e.textContent.replace(/\s+/g, ' ').includes(text))));
    /* What was last seen of what's to go, with all it was in then. */
    const were = new Map();
    const showing = (answer) =>
    {
        if (!answer?.gone)
            return answer ? visible(answer).length > 0 : null;
        const left = visible({ selector: answer.gone });
        if (left.length)
            were.set(answer.gone, new Map(left.map((e) => [e, chain(e)])));
        return visible({ selector: answer.still }).length > 0 && !left.length;
    };
    /* Which of the answers show, and the others each shows by one element, or
       by one in another, as a message's words are in it, or a row in what a
       tap takes away. */
    const answers = (list) =>
    {
        const shows = list.map(showing), by = new Map(), chains = new Map(), wits = list.map(() => new Set());
        list.forEach((a, i) =>
        {
            for (const [e, over] of a.gone ? were.get(a.gone) ?? [] : visible(a).map((v) => [v, chain(v)]))
            {
                by.set(e, [...by.get(e) ?? [], i]);
                chains.set(e, over);
            }
        });
        for (const [e, mine] of by)
            for (const j of chains.get(e).flatMap((a) => by.get(a) ?? []))
                for (const i of mine)
                {
                    wits[i].add(j);
                    wits[j].add(i);
                }
        return list.map((_, i) => ({ shows: shows[i], beside: [...wits[i]] }));
    };

    /* ---- what's told, and when ---- */

    const told = [], asked = [], aims = [], fingers = new Map();
    let clicks = 0;
    const tell = (n, what, seen) => { told.push({ n, what, seen }); asked.shift()?.(told.splice(0)); };

    const heard = {
        pointerdown (e)
        {
            const i = aims.findIndex((a) => Math.abs(a.x - e.clientX) < 1 && Math.abs(a.y - e.clientY) < 1);
            if (i < 0 || !e.isTrusted || e.pointerType !== 'touch')
                return;
            const [aim] = aims.splice(i, 1);
            fingers.set(e.pointerId, aim);
            tell(aim.n, 'down', moment(aim, aim.x, aim.y, e.composedPath()[0]));
        },
        /* Its target is still what the finger came down on. */
        pointerup (e, aim) { tell(aim.n, 'up', moment(aim, aim.x, aim.y, deepest(aim.x, aim.y))); },
        pointercancel (e, aim) { tell(aim.n, 'cancel', null); },
        click (e, aim)
        {
            const stamp = `${run} ${aim.n} ${++clicks}`;
            /* The browser tells us when, to the microsecond, and the page and
               its console nothing. A page's own may do anything. */
            try { console.timeStamp(stamp); } catch { /* Then it isn't known. */ }
            tell(aim.n, 'click', { ...moment(aim, aim.x, aim.y, e.composedPath()[0]), stamp });
        },
    };
    const hear = (e) =>
    {
        const aim = fingers.get(e.pointerId);
        if (e.type === 'pointerdown' || aim && e.isTrusted)
            heard[e.type](e, aim);
    };
    const how = { capture: true, passive: true };
    for (const type of Object.keys(heard))
        window.addEventListener(type, hear, how);

    let aim = null;
    return {
        look (el, n)
        {
            const { visualViewport: v } = window;
            const middle = (r) => [r.x + r.width / 2, r.y + r.height / 2];
            const shown = ([x, y]) => x > 0 && y > 0 && x < v.width && y < v.height;
            const largest = () => [...el.getClientRects()].sort((a, b) => b.width * b.height - a.width * a.height)[0];

            /* Drawn anew since it was found: looked for again. */
            if (!el.isConnected)
                throw new Error('not attached');
            if (!largest())
                return null;
            const scrolled = !shown(middle(largest()));
            if (scrolled)
                el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            const { x, y, width, height } = largest();
            if (!shown(middle({ x, y, width, height })))
                return null;

            /* One that throws here is the caller's mistake, and says so. */
            const k = keyOf?.(el);
            if (keyOf && (!/^(string|number)$/.test(typeof k) || k === ''))
                throw new TypeError(`taps: key gave no string or number for ${selectorOf(el)}`);
            roots.add(el.getRootNode());
            aim = { n, el, tag: el.localName, root: el.getRootNode(), key: keyOf ? String(k) : null, looks: looks(el), box: boxOf(el) };
            aim.sole = likes(aim).length === 1;
            return { target: thing(el, aim.key), id: aim.key ?? aim.looks, scrolled, box: { x, y, width, height } };
        },
        reach (x, y, answer)
        {
            try { showing(answer); }
            catch (e) { throw new TypeError(`taps: answered: ${e.message}`); }
            Object.assign(aim, { x, y, answer });
            aims.push(aim);
            return moment(aim, x, y, deepest(x, y));
        },
        answers,
        next: () => told.length ? told.splice(0) : new Promise((ok) => { asked.push(ok); }),
        stop ()
        {
            for (const type of Object.keys(heard))
                window.removeEventListener(type, hear, how);
            for (const ok of asked.splice(0))
                ok([]);
        },
    };
};
