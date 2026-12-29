/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * shoot.mjs -- a picture of each page at each width, theme and text size,
 * the same each run, for beforeAfter() to compare with another run's.
 *
 *     const context = await browser.newContext({ baseURL });
 *     const { failed, text } = await shoot(context, [
 *         { name: 'home', url: '/' },
 *         { name: 'menu', url: '/', open: (page) => page.click('#menu') },
 *     ], { out: 'after', widths: [390, 1280], themes: ['light', 'dark'],
 *          mask: [{ selector: '.online', reason: 'who is on just now' }] });
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { blank, compare } from './compare-page.mjs';
import { network, sum } from './doubts.mjs';
import { SEED } from './frames.mjs';
import { eyes } from './look-page.mjs';
import { CHECKS, doubtsOf, LOOKS } from './verdict.mjs';
import { checkPages, enlarge, enlarged, fresh, load, sizeIs, tabs, views as viewsOf, whyNot, within } from './visit.mjs';

/* A WebP's side is 16,383 at most. */
const TALLEST = 16000;
const TRIES = 5, TRY_MS = 200;
/* Enough for what a scroll or a timer asks for to be asked. */
const ASKED_MS = 100;
/* For what a timer's call sets once it's answered, a stopped clock goes the
   last of the way in steps: always as many, so that it says the same in each
   run. */
const STEPS = 6, STEP_MS = 500;
/* The rest of the way it goes so far at a time, each timer in its turn, but
   for a page whose timers take longer than so long over it: from there on, as
   in the last hop on any page, those due within one go off once, and together. */
const RUN_MS = 3000, IN_TURN_MS = 3000, HOP_MS = 1000;
/* How much longer the second look at a page takes. What the page's clock
   doesn't hold, such as a worker's timer, comes at another point in it. */
const LINGER_MS = 3000;
/* From when a page's clock starts to when its first picture is taken, however
   long it took to load. Timers of a minute have gone off by then, and those of
   a minute and a half don't yet at the last place of the longest page. */
const AGE_MS = 66000;
/* Up to here its timers go off in their turn; then, but for STEPS, all that's
   due goes off once, and together. What goes off every so often does from when
   the page loaded, sooner or later, but from there on as it does in each run. */
const EARLY_MS = 20000;
/* How far the page's clock goes on at each place it's scrolled to: longer than
   what waits for a scroll to end does, half a second mostly. */
const STOP_MS = 600;
/* More than a frame. */
const LAST_MS = 20;
/* Pictures of one place, for what never stops moving. */
const PARTS = 8;

export const nameOf = (v) => `${v.page} at ${v.width} px, ${v.theme}, ${v.textSize}% text`;

/* A stopped clock so far on, all that's due in its turn, but for the last of it
   at the very end: a page that draws in each frame has its frames elsewhere in
   the second each time. */
const pass = async (of, ms) =>
{
    await within(of.clock.runFor(ms - LAST_MS));
    await within(of.clock.fastForward(LAST_MS));
};

/* The frames that show, but for those under a mask, which is measured from the
   top of the page and not of the window. */
const framesIn = async (page, masks) =>
{
    const shown = [], [left, top] = await within(page.evaluate(() => [scrollX, scrollY]));
    for (const f of page.frames().slice(1))
    {
        const r = await within(f.frameElement().then((e) => e.boundingBox()));
        if (r?.width && r.height && !masks.some((m) => m.x <= r.x + left && m.y <= r.y + top && m.x + m.width >= r.x + left + r.width && m.y + m.height >= r.y + top + r.height))
            shown.push(f);
    }
    return shown;
};

/* A frame still waiting for its page answers nothing, ever. */
const FRAME_MS = 1000;
const NOTHING = 'nothing is known of';
const inFrame = (answer) => Promise.race([answer, new Promise((ok) => setTimeout(ok, FRAME_MS, null))]);

/* A browser draws only what's new, and may leave a letter's last edge out where
   another was before. A layer of its own and back has it all drawn again. */
const afresh = async (page, take) =>
{
    const sheet = await within(page.evaluateHandle(() =>
    {
        const s = new CSSStyleSheet();
        s.replaceSync(':root { will-change: opacity }');
        document.adoptedStyleSheets.push(s);
        return s;
    }));
    const drawn = await take();
    await within(page.evaluate((s) =>
    {
        const rest = document.adoptedStyleSheets.filter((o) => o !== s);
        if (rest.length === document.adoptedStyleSheets.length)
            throw new Error('it was not drawn afresh');
        document.adoptedStyleSheets = rest;
    }, sheet));
    if (!drawn)
        throw new Error('it was not drawn afresh');
};

/* What's of the network, though a page's own pictures tell it. */
const PICTURE = /^(failed|not loaded)$/;

/* A letter's ink reaches a little past its box. */
const ROUND = 2;
const boxes = (page, selector) => within(page.locator(selector).evaluateAll((all, round) =>
    all.filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height).map((r) =>
    {
        /* A part of a pixel is drawn as a whole one. */
        const x = Math.floor(r.left + scrollX) - round, y = Math.floor(r.top + scrollY) - round;
        return { x, y, width: Math.ceil(r.right + scrollX) + round - x, height: Math.ceil(r.bottom + scrollY) + round - y };
    }), ROUND));

export async function shoot (context, pages, {
    out, widths = [390, 1280], height = 900, themes = ['light'], textSizes = [100],
    mask = [], accept = [], time = '2026-01-01T12:00:00Z',
} = {})
{
    checkPages('shoot', context, pages, textSizes, { widths, themes });
    if (!out)
        throw new TypeError('shoot: say where the pictures go (out)');
    for (const m of [...mask, ...pages.flatMap((p) => p.mask ?? [])])
        if (!m.selector || !m.reason?.trim())
            throw new TypeError(`shoot: a mask needs a selector and a reason: ${JSON.stringify(m)}`);
    for (const a of accept)
        if (!a.doubt || !a.reason?.trim())
            throw new TypeError(`shoot: a doubt to accept needs its words and a reason: ${JSON.stringify(a)}`);
    const until = time === null ? null : new Date(time).getTime();
    if (Number.isNaN(until))
        throw new TypeError(`shoot: no such time: ${time}`);

    const start = Date.now(), views = [], list = path.join(out, 'views.json');
    let agent = null;
    await fresh('shoot', out);

    const open = tabs(textSizes, async (page) =>
    {
        await page.addInitScript(SEED, 0x5eed);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        return network(page, accept);
    });

    /* What a page of nobody's makes of a picture. */
    const ask = async (of, what, about) =>
    {
        const page = await within(of.newPage());
        try
        {
            return await within(page.evaluate(what, about));
        }
        finally
        {
            await within(page.close());
        }
    };
    /* What differs between two pictures, to be told as `kind'. */
    const apart = async (of, kind, before, after) =>
    {
        const { places } = await ask(of, compare, { before, after, most: 3 });
        return places.map((p) => [kind, `${p.width} x ${p.after.height} px at ${p.x},${p.after.y}`]);
    };
    const side = (png, masks) => ({ png: png.toString('base64'), masks });

    const picture = async (of, tab, view, masks, check) =>
    {
        const { page } = tab;
        const tall = await within(page.evaluate(() => Math.max(document.documentElement.scrollHeight, innerHeight)));
        const wide = await within(page.evaluate(() => Math.max(document.documentElement.scrollWidth, innerWidth)));
        const shot = (style) => within(page.screenshot({ fullPage: true, scale: 'css', animations: 'disabled', caret: 'hide', style,
            clip: { x: 0, y: 0, width: Math.min(wide, TALLEST), height: Math.min(tall, TALLEST) },
            mask: masks.map((m) => page.locator(m.selector)), maskColor: '#888' }));
        /* For a picture of more than the window Chromium puts the text size
           back to 100%. It's set again until that's taken, and a page drawn at
           another size is left blank, so that none such is taken for it: as
           small as the window, or at the page's size if that was asked for
           before the text size went. */
        const more = tab.chrome && view.textSize !== 100 && (tall > view.height || wide > view.width);
        const take = async () =>
        {
            if (!more)
                return shot();
            let png, whole;
            for (let n = 0; n < TRIES; n++)
            {
                let done = false;
                const taken = shot(`@media ${sizeIs(view).map((q) => `not all and ${q}`).join(', ')} { :root { display: none !important } }`).finally(() => { done = true; });
                taken.catch(() => {});
                while (!done)
                    await enlarge(tab, view);
                png = await taken;
                await enlarge(tab, view);
                whole = png.readUInt32BE(20) > view.height || png.readUInt32BE(16) > view.width;
                if (!await ask(of, blank, png.toString('base64')))
                    return png;
            }
            /* A page can be blank by itself. */
            if (whole)
                return png;
            throw new Error(`its text didn't stay at ${view.textSize}%`);
        };
        view.cut = tall > TALLEST;
        await check('whole', () => [[tall, ''], [wide, ' across']].filter(([px]) => !(px <= TALLEST))
            .map(([px, way]) => [`only its first ${TALLEST} px${way} were compared of`, `${px}`]));

        await afresh(page, take);
        let last = await take(), older;
        await check('still', async () =>
        {
            for (let n = 0; n < TRIES; n++)
            {
                await new Promise((ok) => setTimeout(ok, TRY_MS));
                [older, last] = [last, await take()];
                if (last.equals(older))
                    return [];
            }
            return apart(of, 'still moving:', side(older, []), side(last, []));
        });
        await check('size', async () =>
        {
            await enlarged(tab, view);
            const [asked, is] = [[wide, tall].map((px) => Math.min(px, TALLEST)), [16, 20].map((at) => last.readUInt32BE(at))];
            return asked[0] === is[0] && asked[1] === is[1] && is[0] >= view.width && is[1] >= view.height ? []
                : [['its picture is of another size:', `${is[0]} x ${is[1]} px`]];
        });
        return last;
    };

    /* The page's clock to `time' and stopped there, by way of all it has set
       for the time between. */
    const wind = async (of, page, net) =>
    {
        const from = until - AGE_MS, stop = until - STEPS * STEP_MS, start = Date.now();
        /* A time gone by stops it where it is. What it says to that is no fault. */
        const past = (e) => { if (!/to the past/.test(e.message)) throw e; };
        await within(of.clock.pauseAt(from).catch(past));
        const now = await within(page.evaluate(() => Date.now()));
        if (!(now <= stop))
            throw new Error(`took over ${(stop - from) / 1000} s to load`);
        let left = from + EARLY_MS - now;
        for (; left > HOP_MS && Date.now() - start <= IN_TURN_MS; left -= RUN_MS)
            await within(of.clock.runFor(Math.min(RUN_MS, left)));
        /* The odd part first, as an interval goes on from the last whole one. */
        while (left > 0)
        {
            left -= left % HOP_MS || HOP_MS;
            await within(of.clock.pauseAt(from + EARLY_MS - left).catch(past));
        }
        await within(of.clock.pauseAt(stop).catch(past));
        net.again();
        await net.quiet(ASKED_MS);
        for (let n = 0; n < STEPS; n++)
        {
            net.asked();
            await pass(of, STEP_MS);
            await net.quiet(ASKED_MS / 2);
        }
    };

    /* A picture of the window from everywhere the page scrolls to, each a while
       after it came there, and what's told of the page there by `whole'. Each is
       half a window on from the last, or less, to go on from what that had clear
       of any bar: what's near an edge may not know that it's in sight. */
    const stops = async (of, { page, more: net }, view, see, masks, whole) =>
    {
        const windows = [], doubts = [];
        let gone = 0;
        const stand = async (x, y) =>
        {
            net.asked();
            net.again();
            await within(see.evaluate((e, [x, y]) => e.go(x, y), [x, y]));
            let asked;
            for (let n = 0; n < STEPS && (!n || asked.size); n++)
            {
                if (until === null)
                    await new Promise((ok) => setTimeout(ok, STOP_MS));
                else
                    await pass(of, STOP_MS);
                gone += STOP_MS;
                await within(see.evaluate((e) => e.frames()));
                await net.quiet(ASKED_MS / 2);
                asked = net.asked();
            }
            return { ...await within(see.evaluate((e) => e.stand())), asked };
        };
        const draw = async ({ x, y, top, foot, asked }) =>
        {
            let parts = [0];
            for (let n = 0; n < parts.length; n++)
            {
                const all = [await within(see.evaluate((e, part) => e.hold(part), parts[n]))];
                for (const f of page.frames().slice(1))
                    all.push(await inFrame(f.evaluateHandle(eyes).then((e) => e.evaluate((e, part) => e.hold(part), parts[n])).catch(() => null)) ?? { parts: [], passed: [] });
                doubts.push(...all.flatMap(({ passed }) => passed).map((what) => ['only parts were looked at of what passes by:', what]));
                if (!n)
                    parts = [...new Set(all.flatMap((it) => it.parts))].sort((p, q) => p - q);
                if (parts.length > PARTS)
                    doubts.push(['it moves without end, in more ways than were looked at:', `${parts.splice(PARTS).length + PARTS}`]);
                const hidden = [];
                for (const { selector } of masks)
                    hidden.push(await boxes(page, selector));
                if (!n)
                    await whole(hidden.flat());
                const png = await net.during(asked, () => within(page.screenshot({ scale: 'css', caret: 'hide',
                    mask: masks.map((m) => page.locator(m.selector)), maskColor: '#888' })));
                windows.push({ x, y, part: parts[n], top, foot, png, boxes: hidden.map((all) => all.map((b) => ({ ...b, x: b.x - x, y: b.y - y }))) });
            }
        };

        let longest = 0;
        for (let x = 0, wide = 1; x < Math.min(wide, TALLEST); x += view.width)
            for (let y = 0, clear = 0, tall = 1; y < Math.min(tall, TALLEST);)
            {
                let at = await stand(x, y);
                const last = () => at.y + height >= at.tall - 1, under = () => at.y && at.y + at.top > clear + 1, short = () => at.y < y - 1 && !last();
                /* A bar that has come since may cover more, and a page may have grown
                   once its end was in sight. */
                for (let n = 0; n < 2 && (under() || short()); n++)
                    at = await stand(x, under() ? Math.max(0, clear - at.top) : y);
                ({ tall, wide } = at);
                longest = Math.max(longest, tall);
                await draw(at);
                if (Math.abs(at.x - Math.min(x, Math.max(0, wide - view.width))) > 1 || under() || short())
                {
                    doubts.push(['it could not be scrolled to', `${x},${y}`]);
                    break;
                }
                /* There's no scrolling past either end. */
                const room = height - at.top - at.foot, covered = room < height / 4;
                if (covered || !at.y && at.top || last() && at.foot)
                    doubts.push(['some of it is always under', at.by]);
                if (last())
                {
                    /* Some bars come only on the way up. */
                    const up = at.y ? await stand(x, Math.max(0, at.y - height / 2)) : at;
                    if (at.y)
                        await draw(up);
                    /* Not what's only larger while it's in sight. */
                    const { tall: now } = up.tall > at.tall + 1 ? await stand(x, at.y) : at;
                    if (now > at.tall + 1)
                        doubts.push(['it grew once its end was reached, to', `${now} px`]);
                    break;
                }
                clear = at.y + height - (covered ? 0 : at.foot);
                y = at.y + Math.round(Math.max(height / 4, Math.min(height / 2, room)));
            }
        if (longest > TALLEST && !view.cut)
            doubts.push([`only its first ${TALLEST} px were compared of`, `${longest}`]);
        return { windows, doubts, gone };
    };

    const look = async (view, p, linger) =>
    {
        const of = p.context ?? context, tab = await open.of(of), { page, more: net } = tab, checks = {};
        const check = async (name, how) => { checks[name] = await how(); };

        if (until !== null)
        {
            await within(of.clock.install({ time: until - AGE_MS }));
            await within(of.clock.resume());
        }
        const arrived = await load(tab, p, view, height, () => net.quiet(), net.clear);
        const eyesOf = (frame, scroll) => within(frame.evaluateHandle(eyes).then(async (e) => { await e.evaluate((e, scroll) => e.wake(scroll), scroll); return e; }));
        let see = await eyesOf(page, !p.open);
        for (const f of page.frames().slice(1))
            await inFrame(eyesOf(f, false));
        if (linger)
            await new Promise((ok) => setTimeout(ok, linger));
        await net.quiet(ASKED_MS);
        if (until !== null)
            await wind(of, page, net);

        const masks = [...mask, ...p.mask ?? []], covered = [], asked = net.asked();
        const png = await net.during(until === null ? [] : asked, () => picture(of, tab, view, masks, check));
        await check('masks', async () =>
        {
            for (const { selector, reason } of masks)
                covered.push({ selector, reason, boxes: await boxes(page, selector) });
            return covered.every((m) => Array.isArray(m.boxes)) ? [] : null;
        });
        const hidden = covered.flatMap((m) => m.boxes);
        arrived();

        /* It saw the page as it was opened, and that may have led to another. */
        const lost = await within(see.evaluate((e) => e.rest())).then(() => [], async () =>
        {
            see = await within(page.evaluateHandle(eyes));
            await within(see.evaluate((e) => e.rest()));
            return [[NOTHING, 'what showed before the page left for another']];
        });
        const parts = [], told = { contents: [], frames: [] };
        const whole = async (hidden) =>
        {
            const found = { contents: await within(see.evaluate((e, o) => e.inspect(o), { masks: hidden, inner: false })), frames: [] };
            for (const f of await framesIn(page, hidden))
                found.frames.push(...await inFrame(f.evaluateHandle(eyes).then((e) => e.evaluate((e, o) => e.inspect(o), { masks: [], inner: true }))) ?? [[NOTHING, 'a frame']]);
            for (const [name, list] of Object.entries(found))
            {
                parts.push(...list);
                told[name].push(...list.filter(([kind]) => !PICTURE.test(kind)));
            }
        };
        await whole(hidden);
        const { windows, doubts, gone } = await stops(of, tab, view, see, masks, whole);
        await check('contents', async () => [...told.contents, ...await ask(of, blank, png.toString('base64')) === false ? [] : [['nothing shows on it']]]);
        await check('frames', () => told.frames);
        await check('scroll', async () => [...lost, ...doubts, ...await within(see.evaluate((e, masks) => e.gone(masks), hidden))]);
        await check('clock', async () =>
        {
            const off = until === null ? 0 : await within(page.evaluate(() => Date.now())) - until - gone;
            return off === 0 ? [] : [['its clock was off by', `${off} ms`]];
        });
        await check('network', () => net.doubts({ broken: parts.filter(([kind]) => kind === 'failed').map(([, url]) => url),
            unloaded: parts.filter(([kind]) => kind === 'not loaded').map(([, url]) => url) }));
        /* After those, or a page that left meanwhile would be taken for this one. */
        await check('address', () => { arrived(); return []; });
        const at = new URL(page.url()).pathname;
        if (!context.browser())
            agent ??= await within(page.evaluate(() => navigator.userAgent));
        return { of, png, windows, masks: covered, hidden, checks, path: at };
    };

    /* What the window had another time, if the whole page had the same. */
    const twice = async (first, again) =>
    {
        const TWICE = 'not the same twice in one run, scrolled to', places = ({ windows }) => windows.map(({ x, y, part, boxes }) => [x, y, part, boxes]);
        if (!isDeepStrictEqual(places(first), places(again)))
            return [['not the same twice in one run:', 'where it scrolls to, or was masked there']];
        for (const [n, { x, y, png, boxes }] of first.windows.entries())
        {
            /* Other bytes may only be a rounding. */
            const told = png.equals(again.windows[n].png) ? [] : await apart(first.of, `${TWICE} ${x},${y}:`, ...[png, again.windows[n].png].map((png) => side(png, boxes.flat())));
            if (told.length)
                return told;
        }
        return [];
    };

    const visit = async (view, p) =>
    {
        const TWICE = 'not the same twice in one run:', first = await look(view, p, 0), again = await look(view, p, LINGER_MS);
        const checks = Object.fromEntries(LOOKS.filter((name) => [first, again].every((l) => Array.isArray(l.checks[name])))
            .map((name) => [name, [first, again].flatMap((l) => l.checks[name])]));
        const alike = isDeepStrictEqual(first.hidden, again.hidden);
        checks.twice = [
            ...alike ? [] : [[TWICE, 'where it was masked']],
            ...alike && first.png.equals(again.png) ? [] : await apart(first.of, TWICE, ...[first, again].map((l) => side(l.png, l.hidden))),
            ...await twice(first, again),
            ...first.path === again.path ? [] : [[TWICE, `${first.path}, and then ${again.path}`]]];

        const taken = new Set();
        view.checks = Object.fromEntries(CHECKS.filter((name) => checks[name]).map((name) =>
        {
            const { lines, used } = sum(checks[name], accept);
            used.forEach((by) => taken.add(by));
            return [name, lines];
        }));
        view.masks = first.masks;
        view.accepted = [...taken].map(({ doubt }) => `${doubt}`);
        view.path = first.path;
        view.file = `pictures/${views.length}.png`;
        await fs.writeFile(path.join(out, view.file), first.png);
        for (const [n, { png, ...at }] of first.windows.entries())
        {
            view.windows.push({ ...at, file: `pictures/${views.length}-${n + 1}.png` });
            await fs.writeFile(path.join(out, view.windows[n].file), png);
        }
    };

    try
    {
        for (const [p, at] of viewsOf(pages, { widths, themes, textSizes }))
        {
            const view = { ...at, height, file: null, failed: null, cut: false, masks: [], windows: [], checks: {}, accepted: [], path: null };
            views.push(view);
            await visit(view, p).catch(async (e) =>
            {
                view.failed = (await whyNot(e, open, p.context ?? context)).replace(/^page\.goto: /, '').replace(/ at https?:\S+$/, '') || 'failed';
                await open.drop(p.context ?? context);
            });
        }
    }
    finally
    {
        await open.close();
        if (until !== null)
            for (const of of new Set([context, ...pages.flatMap((p) => p.context ?? [])]))
                await within(of.clock.resume()).catch(() => {});
    }
    const browser = context.browser();
    await fs.writeFile(list, `${JSON.stringify({
        settings: { time: until === null ? null : new Date(until).toISOString(), height, browser: browser ? `${browser.browserType().name()} ${browser.version()}` : agent ?? 'not known' },
        accept: accept.map(({ doubt, reason }) => ({ doubt: `${doubt}`, reason })), views }, null, 1)}\n`);

    const failed = views.filter((v) => v.failed), unsure = views.filter((v) => !v.failed && doubtsOf(v).length), ms = Date.now() - start;
    const text = [
        `${views.length - failed.length} of ${views.length} views drawn in ${Math.round(ms / 1000)} s${unsure.length ? `, ${unsure.length} in doubt` : ''}`,
        ...failed.map((v) => `  ${nameOf(v)}: ${v.failed}`),
        ...unsure.flatMap((v) => doubtsOf(v).map((n) => `  ${nameOf(v)}: ${n}`)),
    ].join('\n');
    return { views, failed, ms, text };
}
