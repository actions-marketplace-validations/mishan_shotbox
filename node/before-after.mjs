/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * before-after.mjs -- two runs of shoot() as one page for a person: what
 * changed first, by how much, and the rest as a number.
 *
 *     const { changed, text } = await beforeAfter(browser, 'before', 'after', {
 *         out: 'before-after', title: 'Larger photos in lists',
 *         versions: ['main, 1a2b3c4', 'larger-photos, 5d6e7f8'], date: 'January 5, 2026',
 *     });
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { reportHtml } from './before-after-html.mjs';
import { compare, patched, size, smaller } from './compare-page.mjs';
import { nameOf } from './shoot.mjs';
import { verdict } from './verdict.mjs';
import { fresh, why, within } from './visit.mjs';

/* Places shown in a view. A page with more is another page. */
const PLACES = 30;
const AT_ONCE = 4;

const read = async (dir) =>
{
    const { settings, accept, views } = JSON.parse(await fs.readFile(path.join(dir, 'views.json'), 'utf8'));
    return { settings: { ...settings, accept }, views: new Map(views.map((v) => [nameOf(v), { ...v, dir }])) };
};

export async function beforeAfter (browser, before, after, {
    out, title = 'Before and after', versions = ['', ''], date = '',
} = {})
{
    if (!out)
        throw new TypeError('beforeAfter: say where the page goes (out)');
    const [was, is] = await Promise.all([before, after].map((dir) => fs.realpath(dir).catch(() => path.resolve(dir))));
    if (was === is)
        throw new TypeError(`beforeAfter: ${before} is both runs`);
    const start = Date.now(), runs = [await read(before), await read(after)];
    const [a, b] = runs.map((r) => r.settings);
    for (const what of Object.keys({ ...a, ...b }))
        if (!isDeepStrictEqual(a[what], b[what]))
            throw new Error(`beforeAfter: the runs differ in ${what}: ${JSON.stringify(a[what])}, ${JSON.stringify(b[what])}`);
    for (const what of ['height', 'browser', 'accept', 'time'])
        if (a[what] === undefined || a[what] === null && what !== 'time')
            throw new Error(`beforeAfter: neither run says its ${what}`);
    const names = [...new Set([...runs[1].views.keys(), ...runs[0].views.keys()])];
    if (!names.length)
        throw new Error('beforeAfter: no views in either run');

    await fresh('beforeAfter', out);

    let bytes = 0;
    const one = async (ask, name, n) =>
    {
        const sides = runs.map((r) => r.views.get(name)), { page, width, theme, textSize } = sides[1] ?? sides[0];
        const made = async ({ pngs, alike }, what) =>
        {
            const all = [];
            for (const [s, png] of pngs.entries())
                all.push(s && alike ? all[0] : png && await ask(what, png.toString('base64')).catch(() => null));
            return all;
        };
        const both = async (files) =>
        {
            const pngs = await Promise.all(files.map((file, s) => file ? fs.readFile(path.join(sides[s].dir, file)).catch(() => null) : null));
            const pair = { pngs, alike: pngs[0]?.equals(pngs[1] ?? Buffer.alloc(0)) };
            return { ...pair, sizes: (await made(pair, size)).map((it) => it ?? [0, 0]) };
        };
        const against = async ({ pngs, alike, sizes }, masks) => ({ sizes, ...!sizes[0][0] || !sizes[1][0] ? null : alike ? { pixels: 0, masked: null }
            : await ask(compare, { ...Object.fromEntries(['before', 'after'].map((side, s) => [side, { png: pngs[s].toString('base64'), masks: masks[s] }])),
                most: PLACES, cut: sides.some((v) => v.cut) }).catch((e) => ({ why: why(e) })) });

        /* The picture of a whole page has a bar at the window's foot across its
           middle. What's under it is in the window's pictures, and the bar at the
           page's end in the last: put there, it covers nothing between. */
        const uncovered = async ({ dir, windows }, png, masks) =>
        {
            const all = windows.filter((w) => !w.x && !w.part), foot = Math.max(...all.map((w) => w.foot).filter((n) => n <= a.height / 2));
            const top = a.height - foot, last = all.reduce((p, q) => q.y > p.y ? q : p), over = all.find((w) => w.y + w.top <= top && w.y + a.height - w.foot >= top + foot);
            if (!(foot > 0) || !over)
                return { png, masks };
            const moved = [[over, top - over.y, top], [last, top, last.y + top]];
            const patches = moved.map(async ([w, y, to]) => ({ png: (await fs.readFile(path.join(dir, w.file))).toString('base64'), y, to, height: foot }));
            /* What's masked goes with its pixels. */
            const rows = (all, from, end, to) => all.map((m) => ({ ...m, y: Math.max(m.y, from) + to - from, height: Math.min(m.y + m.height, end) - Math.max(m.y, from) })).filter((m) => m.height > 0);
            for (const [w, y, to] of moved)
                masks = [...rows(masks, 0, to, 0), ...rows(masks, to + foot, Infinity, to + foot), ...rows(w.boxes.flat(), y, y + foot, to)];
            return { png: Buffer.from(await ask(patched, { png: png.toString('base64'), patches: await Promise.all(patches) }), 'base64'), masks };
        };
        let shown = await both(sides.map((v) => v?.file)), stop = null;
        const boxes = sides.map((v) => (v?.masks ?? []).flatMap((m) => m.boxes ?? [])), found = await against(shown, boxes);
        let most = found;
        /* What the picture of the whole page doesn't have, the window's may. */
        if (found.pixels === 0)
        {
            const windows = sides.map((v) => Array.isArray(v.windows) ? v.windows : []);
            found.windows = [];
            for (const [n, { x, y }] of windows[0].entries())
            {
                const pair = await both(windows.map((all) => all[n]?.file)), its = await against(pair, windows.map((all) => all[n]?.boxes?.flat() ?? []));
                found.windows.push(its);
                if (its.pixels > most.pixels)
                    [shown, most, stop] = [pair, its, { x, y }];
            }
            if (stop)
                stop.count = found.windows.filter((w) => w.pixels > 0).length;
        }
        else if (found.pixels)
        {
            const clear = await Promise.all(sides.map((v, s) => uncovered(v, shown.pngs[s], boxes[s]).catch(() => ({ png: shown.pngs[s], masks: boxes[s] })))), sizes = shown.sizes;
            const pngs = clear.map((v) => v.png), pair = { pngs, sizes, alike: pngs[0].equals(pngs[1]) }, its = await against(pair, clear.map((v) => v.masks));
            /* The page is changed by its own picture; this is only where. */
            if (its.pixels)
                [shown, most] = [pair, its];
        }
        /* One that can't be read is as good as not drawn. */
        const small = await made(shown, smaller);
        const { kind, failed, doubts } = verdict(sides.map((v, s) => v?.failed === null && !small[s] ? { ...v, failed: 'its picture can\'t be read' } : v), found);
        const view = { kind, page, width, theme, textSize, failed, doubts, pictures: [null, null],
            stop, pixels: most.pixels ?? 0, share: (most.pixels ?? 0) / (width * a.height), places: most.places ?? [], more: most.more ?? 0, rounding: most.rounding ?? [],
            heights: most.sizes.map(([, h]) => h), widths: most.sizes.map(([w]) => w),
            masks: [...new Map(sides.flatMap((v) => v?.masks ?? []).map((m) => [m.selector, m])).values()].map(({ selector, reason }) => ({ selector, reason,
                counts: sides.map((v) => v?.masks?.find((m) => m.selector === selector)?.boxes?.length ?? 0) })) };

        const save = async ({ type, data }, side) =>
        {
            const file = `pictures/${n + 1}-${side}.${type}`, body = Buffer.from(data, 'base64');
            await fs.writeFile(path.join(out, file), body);
            bytes += body.length;
            return file;
        };
        if (kind === 'same' || kind === 'doubted' && shown.alike)
            view.pictures.fill(await save(small[1], 'same'));
        else
            for (const [s, picture] of small.entries())
                view.pictures[s] = picture && await save(picture, ['before', 'after'][s]);
        return view;
    };

    const views = [], todo = names.entries(), context = await browser.newContext();
    try
    {
        await Promise.all(Array.from({ length: AT_ONCE }, async () =>
        {
            let tab = await within(context.newPage());
            /* A page that has crashed, or doesn't answer, answers nothing more. */
            const ask = (what, of) => within(tab.evaluate(what, of)).catch(async (e) =>
            {
                await within(tab.close()).catch(() => {});
                tab = await within(context.newPage());
                throw e;
            });
            for (const [n, name] of todo)
                views[n] = await one(ask, name, n);
        }));
    }
    finally
    {
        await context.close();
    }

    const of = (kind) => views.filter((v) => v.kind === kind);
    const missing = of('missing'), same = of('same'), doubted = views.filter((v) => v.doubts.length);
    const changed = of('changed').sort((a, b) => Math.round(1000 * b.share) - Math.round(1000 * a.share));
    const pages = (list) => new Set(list.map((v) => v.page)).size;

    /* There whole, or not at all. */
    const index = path.join(out, 'index.html');
    await fs.writeFile(`${index}.part`,
        reportHtml({ title, versions, date, changed, same, missing, doubted, bytes, pages: pages(views), time: runs[0].settings.time,
            accepted: a.accept.map((a) =>
                ({ ...a, views: names.filter((name) => runs.some((r) => r.views.get(name)?.accepted?.includes(a.doubt))).length })) }));

    await fs.rename(`${index}.part`, index);

    const text = [
        `${pages(changed)} of ${pages(views)} pages changed, in ${changed.length} of ${views.length} views; ${missing.length} not drawn on both sides${doubted.length ? `; ${pages(doubted)} can't be vouched for, in ${doubted.length} views` : ''}`,
        ...missing.map((v) => `  ${nameOf(v)}: ${v.failed.map((f, s) => f && `${['before', 'after'][s]}: ${f}`).filter(Boolean).join('; ')}`),
        ...changed.map((v) => `  ${nameOf(v)}: ${Math.ceil(100 * v.share)}% of a screen, most at ${v.places[0].x},${v.places[0].after.y}${v.stop ? ` of the window, scrolled to ${v.stop.x},${v.stop.y}` : ''}`),
        ...doubted.flatMap((v) => v.doubts.map(({ side, doubt }) => `  ${nameOf(v)}: in doubt: ${side === null ? '' : `${['before', 'after'][side]}: `}${doubt}`)),
    ].join('\n');
    return { changed, same, missing, doubted, bytes, ms: Date.now() - start, index, text };
}
