/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * spots.mjs -- ask, spot by spot, what a press would reach, and say what
 * looks pressable but does nothing. It presses nothing.
 *
 *     const { findings } = await spots(page, {
 *         ignore: [{ selector: '.bio', kind: 'dead', reason: 'its text is there to select' }],
 *     });
 *     t.check(findings.length === 0, `spots ${findings.map((f) => f.detail)}`);
 *
 * Unlike layout() it scrolls, as a spot under a bar or out of view can't be
 * asked about, and puts everything back where it was.
 */

import { checkIgnores, sorted } from './layout.mjs';
import { measure } from './layout-page.mjs';
import { judge } from './spots-page.mjs';
import { settle } from './visit.mjs';

export const SPOTS = ['dead', 'covered', 'stray'];

/* After what the last scroll set off, which comes with the next frame. */
const look = new Function('options', `return new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))
    .then(() => (${measure})(options, (${judge})(options)));`);

/* What has a listener for a press, or a closed shadow root: only Chromium's
   inspector says. A frame's isn't asked, whose document it may not be. Playwright
   has listeners of its own on the window, once it has looked for something. */
const hear = async (page) =>
{
    const chrome = await page.context?.().newCDPSession(page).catch(() => null);
    if (!chrome)
        return;
    await chrome.send('Runtime.evaluate', { includeCommandLineAPI: true, expression: `{
        const walk = (home) => [...home.querySelectorAll('*')].flatMap((e) => e.shadowRoot ? [e, ...walk(e.shadowRoot)] : e);
        window[Symbol.for('shotbox: heard')] = new Map([window, document, ...walk(document).flatMap((e) => e.shadowRoot ? [e, e.shadowRoot] : e)].filter((e) =>
            Object.entries(getEventListeners(e)).some(([k, all]) => /^(click|dblclick|(mouse|pointer)(down|up)|touch(start|end))$/.test(k)
                && all.some((l) => !/_hitTargetInterceptor/.test(l.listener)))).map((e) => [e.host && !e.localName ? e.host : e, 'heard']));
    }` });
    const hosts = (n) => [...n.shadowRoots?.some((r) => r.shadowRootType === 'closed') ? [n] : [], ...[...n.children ?? [], ...n.shadowRoots ?? []].flatMap(hosts)];
    for (const { backendNodeId } of hosts((await chrome.send('DOM.getDocument', { depth: -1, pierce: true })).root))
    {
        const { object } = await chrome.send('DOM.resolveNode', { backendNodeId });
        await chrome.send('Runtime.callFunctionOn', { objectId: object.objectId,
            functionDeclaration: 'function () { window[Symbol.for("shotbox: heard")].set(this, "closed"); }' });
    }
    await chrome.detach();
};

export async function spots (page, { ignore = [], scroll = true, limit = 20000 } = {})
{
    checkIgnores(ignore, SPOTS);
    if (!(limit > 0))
        throw new TypeError(`spots: limit is a time in milliseconds, not ${limit}`);
    /* One that's no selector throws here, before anything is moved. */
    await page.evaluate((all) => all.forEach((s) => document.querySelector(s)), ignore.map((i) => i.selector));
    const start = Date.now();
    await settle(page);

    const state = await page.evaluateHandle(() => ({ areas: new Map(), was: new Map() }));
    const options = { kinds: SPOTS, ignore, faint: [], state, scroll };
    const back = ({ was }) => was.forEach(([left, top], e) => e.scrollTo({ left, top, behavior: 'instant' }));

    try
    {
        while ((await page.evaluate(look, options)).more)
            if (Date.now() - start > limit)
            {
                options.late = limit;
                break;
            }
        await page.evaluate(back, state);
        await hear(page);
        const got = await page.evaluate(look, { ...options, tell: true }), { counts, unasked } = got.more, whole = !unasked.length;
        /* An ignore may be for what wasn't asked. */
        return { ...sorted(got, ignore, whole ? SPOTS : []), counts, whole, unasked, stopped: Boolean(options.late) };
    }
    finally
    {
        await page.evaluate(back, state);
        await page.evaluate(() => { delete window[Symbol.for('shotbox: heard')]; });
        await state.dispose();
    }
}
