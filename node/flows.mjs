/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * flows.mjs -- a flow file, the screens of a feature and the ways between
 * them, checked against their pictures and written as a page.
 *
 *     const { errors, text } = await checkFlow('docs/flows/signup.yaml', { shots: 'shots' });
 *     await flows(browser, 'docs/flows/signup.yaml', { shots: 'shots', out: 'flows-out/signup' });
 *
 * No session, and no browser of its own: checkFlow() needs none, and flows()
 * measures text in the one it is given.
 */

import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { readShots, sourcesOf } from './flows/shots.mjs';

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const line = ({ code, level, where, message }) => `${where ? `${where}: ` : ''}${code}: ${message}${level === 'warning' ? ' (warning)' : ''}`;

const report = (summary, { errors, warnings }) =>
{
    const found = `${count(errors.length, 'error')}, ${count(warnings.length, 'warning')}`;
    return [summary ? `${summary}: ${found}` : `${found}; nothing else was checked`, ...errors.map(line), ...warnings.map(line)].join('\n');
};

const examine = async (flow, shots, draft) =>
{
    const labels = sourcesOf(shots).map((s) => s.label);
    /* Loaded on use: the index imports this, and a linked checkout of
       shotbox has no `yaml' until it installs its own. */
    const [{ check }, { readFlow }] = await Promise.all([import('./flows/check.mjs'), import('./flows/model.mjs')]);
    const model = typeof flow === 'string' ? readFlow(await fs.readFile(flow, 'utf8'), flow) : readFlow(flow);
    const { errors, warnings, screens, arrows, inferred, pictures } = model.flow
        ? check(model, await readShots(shots, model.flow.sources), { labels, draft })
        /* What a flow of the wrong shape names can't be followed. */
        : { errors: model.findings.map((f) => ({ ...f, level: 'error' })), warnings: [], screens: 0, arrows: 0, inferred: 0 };

    const summary = `${count(screens, 'screen')}, ${count(arrows, 'arrow')} (${inferred} inferred)`;
    const text = report(model.flow && summary, { errors, warnings });
    return { flow: model.flow, pictures, labels, summary, result: { errors, warnings, screens, arrows, text } };
};

export async function checkFlow (flow, { shots, draft = false } = {})
{
    return (await examine(flow, shots, draft)).result;
}

/* Where `p' is, links followed, whether or not it's there yet. */
const real = async (p) =>
{
    try
    {
        return await fs.realpath(p);
    }
    catch (e)
    {
        if (e.code !== 'ENOENT' || path.dirname(p) === p)
            throw e;
        return path.join(await real(path.dirname(p)), path.basename(p));
    }
};
const within = (a, b) =>
{
    const way = path.relative(b, a);
    return way !== '..' && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way);
};

/* The pictures' folders, named so that nobody has one by accident, and how a
   page of ours starts: nothing else in `out' is ever removed. */
const PICTURES = 'flow-pictures', THUMBS = 'flow-thumbs';
/* The widest a thumbnail of each view is, and what they may weigh in all. */
const THUMB_PX = { phone: 440, wide: 840 };
const HEAVY_BYTES = 8 * 1024 * 1024;
const MARK = '<!doctype html>\n<!-- shotbox-flows page -->\n';

const ours = async (index) =>
{
    try
    {
        return (await fs.readFile(index, 'utf8')).startsWith(MARK);
    }
    catch (e)
    {
        if (e.code === 'ENOENT')
            return true;
        throw e;
    }
};

/* A page in `out'. An earlier one goes first, so that no failure leaves it
   standing for this run; then the pictures, then the page, under another name
   until it's whole. `make()' gives { html, files: [[name, bytes or the file
   to copy]] }, or null for no page. Returns the bytes written. */
const writePage = async (out, make) =>
{
    const index = path.join(out, 'index.html'), part = path.join(out, `.index.html.${randomUUID()}.part`);
    if (!await ours(index))
        throw new TypeError(`flows: ${index} is not a page flows wrote, so it is left as it is`);
    await fs.rm(index, { force: true });
    const made = await make();
    if (!made)
        return 0;

    for (const folder of [PICTURES, THUMBS])
    {
        await fs.rm(path.join(out, folder), { recursive: true, force: true });
        await fs.mkdir(path.join(out, folder), { recursive: true });
    }
    let bytes = 0;
    for (const [name, from] of made.files)
    {
        const body = typeof from === 'string' ? await fs.readFile(from) : from;
        await fs.writeFile(path.join(out, name), body);
        bytes += body.length;
    }
    const page = made.html.replace('<!doctype html>\n', MARK);
    try
    {
        await fs.writeFile(part, page);
        await fs.rename(part, index);
    }
    catch (e)
    {
        await fs.rm(part, { force: true });
        throw e;
    }
    return bytes + Buffer.byteLength(page);
};

export async function flows (browser, flow, { shots, draft = false, out, version, date } = {})
{
    const started = Date.now();
    if (typeof out !== 'string' || !out)
        throw new TypeError('flows: say where the page goes (out)');
    for (const [key, value] of Object.entries({ version, date }))
        if (value !== undefined && typeof value !== 'string')
            throw new TypeError(`flows: ${key} is text`);
    const at = await real(path.resolve(out));
    /* Each source is read where the check below looks, which for a `..' after
       a link is not where its letters say. */
    const sources = [];
    for (const s of sourcesOf(shots))
    {
        if (typeof s.dir !== 'string')
            throw new TypeError('flows: a page needs its pictures, so each source is a folder');
        const dir = await fs.realpath(s.dir).catch(() => path.resolve(s.dir));
        if (within(at, dir) || within(dir, at))
            throw new TypeError(`flows: out ${out} is, holds or is inside the source ${s.dir}`);
        sources.push({ ...s, dir });
    }
    /* By the system's own reading of it: a `..' after a link leads elsewhere
       than the letters say. */
    if (typeof flow === 'string')
    {
        const file = await fs.realpath(flow).catch(() => path.resolve(flow));
        const replaced = [PICTURES, THUMBS].find((folder) => within(file, path.join(at, folder)));
        if (replaced)
            throw new TypeError(`flows: the flow file ${flow} is in ${replaced}, which each run replaces`);
    }

    let result;
    const bytes = await writePage(at, async () =>
    {
        const examined = await examine(flow, sources, draft);
        const { flow: model, pictures, labels, summary } = examined;
        result = examined.result;
        if (result.errors.length)
            return null;

        /* They load dagre, which is why they're loaded here. */
        const [{ layouts, measurer }, { svg }, { render, choose, views }, { thumbnails }] = await Promise.all(
            [import('./flows/layout.mjs'), import('./flows/svg.mjs'), import('./flows/doc.mjs'), import('./flows/thumbs.mjs')]);
        const sizes = views(model);
        const taken = new Set(), files = [], copied = new Map(), shown = [], wanted = [];
        for (const [screen, found] of pictures)
        {
            const own = found.map((p) =>
            {
                /* A views.json may say anything for a theme. */
                const stem = `${p.name}-${p.width}-${p.theme}${p.textSize === 100 ? '' : `-text${p.textSize}`}`.replace(/[^a-z0-9-]+/g, '_');
                let name = stem;
                for (let n = 2; taken.has(name); n++)
                    name = `${stem}_${n}`;
                taken.add(name);
                const href = `${PICTURES}/${name}${path.extname(p.path).toLowerCase()}`;
                files.push([href, p.path]);
                return { ...p, width: Number(p.width), href, stem: name };
            });
            copied.set(screen, own);
            const { first, second } = choose(own, sizes);
            for (const p of [first, second].filter(Boolean))
            {
                const wide = p.width === sizes.wide.width;
                const tall = p.height ?? Math.round(wide ? p.width * 9 / 16 : p.width * 19.5 / 9);
                wanted.push({ from: p.path, ratio: p.width / tall, most: THUMB_PX[wide ? 'wide' : 'phone'] });
                shown.push({ screen, picture: p });
            }
        }
        const made = await thumbnails(browser, wanted);
        made.forEach(({ body, w, h }, n) =>
        {
            const { picture } = shown[n];
            picture.thumb = { href: `${THUMBS}/${picture.stem}.webp`, w, h };
            files.push([picture.thumb.href, body]);
        });
        const heavy = made.reduce((all, t) => all + t.body.length, 0);
        if (heavy > HEAVY_BYTES)
        {
            const biggest = made.map((t, n) => [shown[n].screen, t.body.length]).sort((a, b) => b[1] - a[1]).slice(0, 3);
            result.warnings.push({ code: 'heavy-thumbs', level: 'warning', where: null,
                message: `the thumbnails weigh ${(heavy / 1024 / 1024).toFixed(1)} MB; the biggest are of ${[...new Set(biggest.map(([s]) => s))].join(', ')}` });
            result.text = report(summary, result);
        }

        /* A screen's picture on the canvas: the wide one where there is one. */
        const image = (id, mode) =>
        {
            const { first, second } = choose(copied.get(id) ?? [], sizes);
            const thumb = (mode === 'wide' && second || first)?.thumb;
            return thumb ? { href: thumb.href, ratio: thumb.w / thumb.h } : null;
        };
        const ruler = await measurer(browser);
        let all;
        try
        {
            all = await layouts(model, { measure: ruler.measure, image });
        }
        finally
        {
            await ruler.close();
        }
        const drawings = Object.fromEntries(Object.entries(all).map(([kind, l]) => [kind, svg(l, { pan: kind.startsWith('canvas') })]));
        return { files, html: render({ flow: model, pictures: copied, labels, drawings, width: all.overview.width,
            summary, warnings: result.warnings, version, date }) };
    });
    return { ...result, index: result.errors.length ? null : path.join(out, 'index.html'), bytes, ms: Date.now() - started };
}
