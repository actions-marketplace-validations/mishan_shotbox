/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * visit.mjs -- a list of pages, each at its widths, themes and text sizes:
 * what sweep() and shoot() both go over.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

/* How long what's moving gets to stop. */
const STILL_MS = 3000;

/* How long a page gets to answer: one whose script never ends never does. */
const ANSWER_MS = 30000;
/* The caller's own steps, each with a limit of its own. */
const OPEN_MS = 120000;

export const within = async (answer, ms = ANSWER_MS) =>
{
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`the page didn't answer in ${ms / 1000} s`)), ms); });
    try
    {
        return await Promise.race([answer, late]);
    }
    finally
    {
        clearTimeout(timer);
    }
};

/* A folder to write in, with one for `pictures'. Whatever is in it already is
   somebody's, if only an earlier run's, so there may be nothing. */
export const fresh = async (who, out) =>
{
    await fs.mkdir(out, { recursive: true });
    if ((await fs.readdir(out)).length)
        throw new Error(`${who}: ${out} has something in it: name a new folder, or empty it first`);
    await fs.mkdir(path.join(out, 'pictures'));
};

export const each = (list, key) => [...new Set(list.map(key))];

export const settle = (page) => within(page.evaluate(async (most) =>
{
    const late = new Promise((ok) => setTimeout(ok, most));

    /* What a scroll or a load sets off starts with the next frame. */
    await Promise.race([late, new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))]);
    /* Paused, or going by the scroll, it ends when somebody makes it. */
    const ends = document.getAnimations().filter((a) => a.playState === 'running' && a.playbackRate && a.timeline instanceof DocumentTimeline
        && a.effect?.getTiming().iterations !== Infinity);

    await Promise.race([late, Promise.all([document.fonts.ready, ...ends.map((a) => a.finished.catch(() => {}))])]);
}, STILL_MS));

/* Refuses, as `who', what can't work. `lists' may not be empty: nothing
   looked at would be nothing wrong, and saved as that. */
export const checkPages = (who, context, pages, textSizes, lists) =>
{
    if (!pages.length || each(pages, (p) => p.name).length !== pages.length)
        throw new TypeError(`${who}: pages need names of their own: ${pages.map((p) => p.name).join(', ')}`);
    for (const [what, list] of Object.entries({ ...lists, textSizes }))
        if (list?.length === 0)
            throw new TypeError(`${who}: ${what} is empty`);
    if (textSizes.some((t) => t !== 100) && [context, ...pages.flatMap((p) => p.context ?? [])]
        .some((c) => (c.browser()?.browserType().name() ?? 'chromium') !== 'chromium'))
        throw new TypeError(`${who}: only Chromium lets a text size be set`);
};

export const views = (pages, { widths, themes, textSizes }) =>
    pages.flatMap((p) => textSizes.flatMap((textSize) => themes.flatMap((theme) =>
        widths.map((width) => [p, { page: p.name, width, theme, textSize }]))));

/* A tab for each context, so for each person signed in, and `ready' done to
   each once, whose answer goes with it. */
export const tabs = (textSizes, ready = async () => {}) =>
{
    const open = new Map();

    return {
        async of (context)
        {
            if (!open.has(context))
            {
                const page = await within(context.newPage());
                try
                {
                    const more = await ready(page);
                    open.set(context, { page, more, chrome: textSizes.some((t) => t !== 100) && await context.newCDPSession(page) });
                }
                catch (e)
                {
                    await page.close();
                    throw e;
                }
            }
            return open.get(context);
        },
        /* So that the next asked for is a new one: this one's page may be stuck. */
        async drop (context)
        {
            const tab = open.get(context);
            open.delete(context);
            await within(tab?.page.close()).catch(() => {});
        },
        close: () => Promise.all([...open.values()].map(({ page }) => within(page.close()))),
    };
};

export const why = (e) => stripVTControlCharacters(e.message).split('\n')[0];

const wentTo = (came, asked) => `went to ${asked.host === came.host ? '' : came.origin}${came.pathname}${came.search}${came.hash}`;

/* Why a page of `open', its tabs, couldn't be looked at. One that leaves
   meanwhile breaks off whatever is being asked of it, which says not where to. */
export const whyNot = async (e, open, context) =>
{
    if (!/Execution context was destroyed/.test(e.message))
        return why(e);
    const { page, asked } = await open.of(context), bare = (url) => url.href.replace(/#.*/, '');
    /* Answered by the page it's at once that has come, which may leave too. */
    for (let n = 0; n < 3; n++)
    {
        const at = await within(page.evaluate(() => location.href)).catch(() => null);
        if (at && asked)
            return bare(new URL(at)) === bare(asked) ? 'loaded again while it was looked at' : wentTo(new URL(at), asked);
    }
    return why(e);
};

const pixels = (size, textSize) => Math.round(size * textSize / 100);

export const enlarge = async ({ chrome }, { textSize }) =>
{
    if (chrome)
        await within(chrome.send('Page.setFontSizes', { fontSizes: { standard: pixels(16, textSize), fixed: pixels(13, textSize) } }));
};

/* Media queries that all match at a text size and not at others: an `em' in
   one is the browser's own size, whatever the page's styles. */
export const sizeIs = ({ textSize }) => [`1em - ${pixels(16, textSize) + 0.5}px`, `${pixels(16, textSize) - 0.5}px - 1em`]
    .map((over) => `(min-width: calc((${over}) * 1e6))`);

/* Other things than this set it too. */
export const enlarged = async ({ page, chrome }, view) =>
{
    if (chrome && !await within(page.evaluate((all) => all.every((q) => matchMedia(q).matches), sizeIs(view))))
        throw new Error(`its text didn't stay at ${view.textSize}%`);
};

/* The page of a view, loaded, still and, if it's to be, opened. Throws if it
   isn't the page asked for, and gives what throws if it's no longer that.
   `left' is called once the last page has gone, whose doings aren't this one's.
   With `quiet', which waits for the network, a picture that never comes doesn't
   keep the rest from being looked at. */
export const load = async (tab, p, view, height, quiet = null, left = () => {}) =>
{
    const { page } = tab, { width, theme } = view;

    await within(page.setViewportSize({ width, height }));
    await within(page.emulateMedia({ colorScheme: theme }));
    await enlarge(tab, view);

    /* From elsewhere, or an address with a # in it wouldn't load again. */
    await page.goto('about:blank', { timeout: ANSWER_MS });
    left();
    const answer = await page.goto(p.url, { waitUntil: quiet ? 'domcontentloaded' : 'load', timeout: ANSWER_MS });
    let first = answer?.request();
    while (first?.redirectedFrom())
        first = first.redirectedFrom();
    const asked = tab.asked = new URL(first?.url() ?? page.url());
    if (answer && !answer.ok() && answer.status() !== 304)
        throw new Error(`answered ${answer.status()}`);
    await settle(page);
    await quiet?.();
    /* Firefox answers 304 for a page it has already, which itself says 200, and
       for one it hasn't, which is empty. */
    if (answer?.status() === 304
        && await within(page.evaluate(() => performance.getEntriesByType('navigation')[0]?.responseStatus)) === 304)
        throw new Error('answered 304');
    /* A sign-in page has none of the faults of the page asked for. */
    const hash = /#.*/.exec(p.url)?.[0];
    const arrived = () =>
    {
        const came = new URL(page.url());
        /* What it asks for may be used and taken off, but not changed. */
        const other = [...asked.searchParams].some(([k]) => came.searchParams.has(k)
            && JSON.stringify(asked.searchParams.getAll(k)) !== JSON.stringify(came.searchParams.getAll(k)));
        if (asked.host !== came.host || asked.pathname !== came.pathname || other || hash && hash !== came.hash)
            throw new Error(wentTo(came, asked));
    };
    arrived();
    await enlarged(tab, view);
    if (p.open)
    {
        await within(p.open(page, view), OPEN_MS);
        await settle(page);
        await enlarged(tab, view);
    }
    /* Where a page goes as it's opened is its own affair. */
    return p.open ? () => {} : arrived;
};
