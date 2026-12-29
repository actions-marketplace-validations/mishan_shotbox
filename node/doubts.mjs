/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * doubts.mjs -- why a picture may not be of the whole page, finished. Two
 * pictures that are the same say nothing if either is in doubt, so whatever
 * shoot() can't tell is one of these, and none is dropped but by the caller's
 * own `accept'.
 */

/* How long nothing is asked for before a page is taken to be done, and how
   long a view is waited for in all. */
const QUIET_MS = 500;
const MOST_MS = 5000;

/* Which of `accept' takes a doubt: a string is the whole of one, or it would
   take others that happen to have it in them. */
const taken = (accept, line) => accept.find(({ doubt }) => typeof doubt === 'string' ? line === doubt : new RegExp(doubt).test(line));
const WAITING = 'still waiting for';

const parsed = (url) =>
{
    try
    {
        return new URL(url);
    }
    catch
    {
        return null;
    }
};

/* What a page asked for, by the address it's told by: without its query, which
   may be anybody's, and without the page's own host. One isn't waited for only
   where `accept' has the whole line saying it's waited for: what takes its
   failing, or a RegExp, says nothing of not waiting. */
export const network = (page, accept) =>
{
    const out = new Map(), failed = new Map(), errors = new Set(), missed = new Set();
    let taking = false, last = 0, left = MOST_MS, asked = new Set(), spent = false;
    const name = (url) =>
    {
        const at = parsed(url), here = parsed(page.url());
        return !at || at.protocol === 'data:' ? url.slice(0, 40) : `${at.host === here?.host ? '' : at.origin}${at.pathname}`;
    };
    const known = (what) => accept.some(({ doubt }) => doubt === `${WAITING} ${what}`);
    const stir = (what) =>
    {
        if (!known(what))
            last = Date.now();
    };
    const over = (r) =>
    {
        stir(name(r.url()));
        return out.delete(r);
    };

    page.on('request', (r) =>
    {
        /* A page doesn't wait for a ping. */
        if (r.resourceType() === 'ping')
            return;
        stir(name(r.url()));
        out.set(r, name(r.url()));
        if (!known(name(r.url())))
            asked.add(name(r.url()));
        if (taking)
            missed.add(name(r.url()));
    });
    page.on('response', (r) =>
    {
        if (out.has(r.request()) && r.status() >= 400)
            failed.set(name(r.url()), `${r.status()}`);
    });
    page.on('requestfinished', over);
    page.on('requestfailed', (r) =>
    {
        const { errorText = 'failed' } = r.failure() ?? {};
        /* One the page itself gave up isn't missed. */
        if (over(r) && !/abort|cancel/i.test(errorText))
            failed.set(name(r.url()), errorText);
    });
    page.on('pageerror', (e) => errors.add(String(e?.message ?? e).split('\n')[0].slice(0, 200)));

    return {
        /* What's known of it by now, and of the page's own pictures. */
        doubts ({ broken, unloaded })
        {
            for (const url of broken)
                if (!failed.has(name(url)))
                    failed.set(name(url), 'no picture');
            return [
                ...[...missed, ...unloaded.map(name)].map((what) => [WAITING, what]),
                ...spent ? [['still busy with the network', `after ${MOST_MS / 1000} s`]] : [],
                ...[...failed].map(([what, how]) => ['failed:', `${what} (${how})`]),
                ...[...errors].map((what) => ['an error in its script:', what]),
            ];
        },
        clear ()
        {
            [out, failed, errors, asked, missed].forEach((s) => s.clear());
            left = MOST_MS;
            spent = false;
        },
        /* Until nothing's asked for, or for so long. */
        async quiet (still = QUIET_MS)
        {
            const start = Date.now(), done = () => [...out.values()].every(known) && Date.now() - last >= still;
            last = start;
            while (!done() && Date.now() - start < left + still)
                await new Promise((ok) => setTimeout(ok, 25));
            /* What comes after isn't waited for, even if it's asked for later. */
            spent ||= !done();
            /* To see that it's still is no wait. */
            left -= Math.max(0, Date.now() - start - still);
        },
        /* As long to wait again, but not for what never ends. */
        again () { left = spent ? 0 : MOST_MS; },
        /* What's been asked for since the last call. */
        asked ()
        {
            const all = asked;
            asked = new Set();
            return all;
        },
        /* A picture taken while anything's out, however briefly, or `still' being
           asked for, may be from before it came. */
        async during (still, take)
        {
            for (const what of [...still, ...out.values()])
                missed.add(what);
            taking = true;
            try
            {
                return await take();
            }
            finally
            {
                taking = false;
            }
        },
    };
};

/* A view's doubts, a line each so that one can be taken by its line, less those
   the caller takes, and which of `accept' took them. */
export const sum = (doubts, accept) =>
{
    const lines = new Set(), used = new Set();
    for (const doubt of doubts)
    {
        const line = doubt.join(' '), by = taken(accept, line);
        if (by)
            used.add(by);
        else
            lines.add(line);
    }
    return { lines: [...lines], used };
};
