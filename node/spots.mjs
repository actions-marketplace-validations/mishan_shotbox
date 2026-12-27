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

const look = new Function('options', `return (${measure})(options, (${judge})(options));`);

/* What has a listener for a press: only Chromium's inspector says. A frame's
   isn't asked, whose document it may not be. */
const hear = async (page) =>
{
    const chrome = await page.context?.().newCDPSession(page).catch(() => null);
    await chrome?.send('Runtime.evaluate', { includeCommandLineAPI: true, expression: `{
        const walk = (home) => [...home.querySelectorAll('*')].flatMap((e) => e.shadowRoot ? [e, ...walk(e.shadowRoot)] : e);
        window[Symbol.for('shotbox: heard')] = new Set([window, document, ...walk(document)].filter((e) =>
            Object.keys(getEventListeners(e)).some((k) => /^(click|dblclick|(mouse|pointer)(down|up)|touch(start|end))$/.test(k))));
    }` });
    await chrome?.detach();
};

export async function spots (page, { ignore = [], scroll = true } = {})
{
    checkIgnores(ignore, SPOTS);
    await settle(page);

    const state = await page.evaluateHandle(() => ({ areas: new Map(), was: new Map(), scrolls: 0 }));
    const options = { kinds: SPOTS, ignore, faint: [], state, scroll };

    try
    {
        while ((await page.evaluate(look, options)).more)
            await settle(page);
    }
    finally
    {
        await page.evaluate(({ was }) => was.forEach(([left, top], e) => e.scrollTo({ left, top, behavior: 'instant' })), state);
    }
    await settle(page);
    await hear(page);
    const got = await page.evaluate(look, { ...options, tell: true });
    await page.evaluate(() => { delete window[Symbol.for('shotbox: heard')]; });
    await state.dispose();
    return sorted(got, ignore, SPOTS);
}
