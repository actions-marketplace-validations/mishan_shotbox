/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * layout.mjs -- what's wrong with a page's layout, measured as it stands.
 *
 *     const { findings, notes } = await layout(page, {
 *         touch: 44,
 *         ignore: [{ selector: '.ticker', kind: 'cut', reason: 'it scrolls by' }],
 *     });
 *     t.check(findings.length === 0, `layout ${findings.map((f) => f.detail)}`);
 *
 * It scrolls nothing, focuses nothing and adds nothing, so a check can
 * call it between two steps. The price is that what lies over what can
 * only be asked of the browser where the page is in view.
 */

import { measure } from './layout-page.mjs';

/* Asked for when it's needed: an await out here would keep a CommonJS
   project from require()ing this. */
const axeCore = () => import('axe-core').then((m) => m.default, () => null);

export const KINDS = ['cut', 'covered', 'outside', 'overlap', 'small', 'broken',
                      'squeezed', 'spilled', 'contrast', 'faint'];

/* axe-core's findings by the page's own elements, for measure() to name. A
   ratio under the limit that axe isn't sure matters is unsure here too. */
const faint = async (page, axe) =>
{
    /* It takes a `module' or a `define' for its own if there is one, and
       leaves itself in the window. */
    const { violations, incomplete } = await page.evaluate(`(async () =>
    {
        const was = Object.getOwnPropertyDescriptor(window, 'axe'), module = { exports: {} };
        let define;
        try { ${axe.source}; }
        finally { if (was) { if (was.configurable || was.writable) Object.defineProperty(window, 'axe', was); } else delete window.axe; }
        return module.exports.run({ runOnly: ['color-contrast'], resultTypes: ['violations', 'incomplete'], iframes: false });
    })()`);
    return [[violations, false], [incomplete, true]].flatMap(([rules, unsure]) =>
        rules.flatMap((rule) => rule.nodes).flatMap(({ target, any: [{ data } = {}] }) =>
            data?.contrastRatio > 0 && data.contrastRatio < parseFloat(data.expectedContrastRatio)
                ? [{ target, unsure, detail: `${data.contrastRatio}:1, ${data.fgColor} on ${data.bgColor} (at least ${parseFloat(data.expectedContrastRatio)})` }] : []));
};

export const checkIgnores = (ignore, kinds = KINDS) =>
{
    for (const i of ignore)
    {
        if (!i.selector || !kinds.includes(i.kind))
            throw new TypeError('layout: an ignore needs a selector and a kind: '
                                + JSON.stringify(i));
        if (!i.reason?.trim())
            throw new TypeError(`layout: ignoring ${i.kind} at ${i.selector} needs a reason`);
    }
};

/* What measure() found, as it's told, and which of `ignore' ignored nothing. */
export const sorted = ({ found, used }, ignore, kinds) =>
{
    const findings = found.filter((f) => !f.unsure);
    const notes = found.filter((f) => f.unsure);

    /* One left behind after its fault is fixed would hide the next. */
    ignore.forEach(({ selector, kind, reason }, n) =>
    {
        if (kinds.includes(kind) && !used.includes(n))
            findings.push({ id: `ignore ${kind} ${selector}`, kind: 'ignore', selector,
                            name: '', box: null,
                            detail: `ignores no ${kind} finding (${reason})` });
    });
    for (const n of notes)
        delete n.unsure;
    return { findings, notes };
};

export async function layout (page, { touch = 24, kinds, ignore = [] } = {})
{
    const axe = !kinds || kinds.includes('contrast') ? await axeCore() : null;
    if (kinds?.includes('contrast') && !axe)
        throw new Error('layout: contrast needs axe-core: npm install --save-dev axe-core');
    const bare = !kinds && !axe;
    kinds ??= KINDS.filter((k) => axe || k !== 'contrast');
    if (!(touch > 0))
        throw new TypeError(`layout: touch is a size in pixels, not ${touch}`);
    for (const k of kinds)
        if (!KINDS.includes(k))
            throw new TypeError(`layout: no kind ${k}: ${KINDS.join(', ')}`);
    checkIgnores(ignore);

    const { findings, notes } = sorted(await page.evaluate(measure,
        { touch, kinds, ignore, faint: kinds.includes('contrast') ? await faint(page, axe) : [] }), ignore, kinds);
    if (bare)
        notes.push({ id: 'unseen contrast', kind: 'unseen', selector: 'html', name: '', box: null,
                     detail: 'contrast: axe-core isn\'t installed' });
    return { findings, notes };
}
