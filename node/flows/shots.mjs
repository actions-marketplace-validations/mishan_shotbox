/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * shots.mjs -- the pictures there are, from each source: a folder shoot()
 * wrote, a hand-made one, or the list of what a run would make.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

import { nameOf, parseName } from './variants.mjs';

const PICTURE = /\.(png|webp|jpe?g|gif|avif)$/i;

export const sourcesOf = (shots) =>
{
    const list = typeof shots === 'string' ? [{ label: 'built', dir: shots }] : shots;
    if (!list?.length)
        throw new TypeError('flows: say where the pictures are (shots)');
    if (new Set(list.map((s) => s.label)).size !== list.length)
        throw new TypeError(`flows: sources need labels of their own: ${list.map((s) => s.label).join(', ')}`);
    for (const s of list)
        if (!s.label || (typeof s.dir === 'string') === Array.isArray(s.pictures))
            throw new TypeError('flows: a source is a label with a dir or with pictures');
    return list;
};

const outside = (from) => from === '..' || from.startsWith(`..${path.sep}`) || path.isAbsolute(from);

/* Why `file' isn't a picture in `dir', or null. A page copies what it names,
   so it may not name what is outside the folder, by a link either. */
const wrong = async (dir, file) =>
{
    if (typeof file !== 'string' || !file)
        return 'it names no file';
    if (path.isAbsolute(file))
        return 'its file is an absolute path';
    if (file.split(/[\\/]/).includes('..'))
        return 'its path has a ..';
    try
    {
        const real = await fs.realpath(path.join(dir, file));
        if (outside(path.relative(await fs.realpath(dir), real)))
            return 'its link leads outside the folder';
        if (!(await fs.stat(real)).isFile())
            return 'it is not a file';
        /* A page takes its copy's type from the name. */
        return PICTURE.test(file) ? null : 'its name is not a picture\'s';
    }
    catch (e)
    {
        if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(e.code))
            return 'there is no such file';
        throw e;
    }
};

const fromViews = async (dir) =>
{
    const list = path.join(dir, 'views.json');
    let views;
    try
    {
        ({ views } = JSON.parse(await fs.readFile(list, 'utf8')));
        if (!Array.isArray(views) || !views.every((v) => v && typeof v === 'object'))
            throw new Error('views is not a list of views');
        /* shoot() has them by what it looked at, each a list. */
        views = views.map((v) => ({ ...v, doubts: v.doubts ?? (v.checks && Object.values(v.checks).flat()) }));
        if (!views.every((v) => v.doubts == null || Array.isArray(v.doubts) && v.doubts.every((d) => typeof d === 'string')))
            throw new Error('a view\'s doubts is not a list of texts');
    }
    catch (e)
    {
        throw new Error(`${list}: ${e.message}`);
    }
    return Promise.all(views.map(async (v) => ({ name: v.page, width: v.width, theme: v.theme, textSize: v.textSize,
        height: Number(v.height) > 0 ? Math.round(v.height) : 900,
        path: typeof v.file === 'string' && v.file ? path.resolve(dir, v.file) : list, failed: v.failed, doubts: v.doubts,
        /* A view that failed has no file to name. */
        bad: v.failed && v.file == null ? null : await wrong(dir, v.file) })));
};

/* `mapping' is the flow file's sources.<label>: how a pack's names become the
   screens'. shoot() took its names from the caller, so it needs none. */
const fromPack = async (dir, files, { strip = '', rename = {} }, unparsed, renamed) =>
{
    const found = [];
    for (const file of files)
    {
        if (file.startsWith('.') || !PICTURE.test(file))
            continue;
        const at = path.join(dir, file), view = parseName(file);
        if (!view)
        {
            unparsed.push(at);
            continue;
        }
        let name = view.name.startsWith(strip) ? view.name.slice(strip.length) : view.name;
        if (Object.hasOwn(rename, name))
        {
            renamed.add(name);
            name = rename[name];
        }
        found.push({ ...view, name, path: at, bad: await wrong(dir, file) });
    }
    return found;
};

export const readShots = async (shots, mappings = {}, readdir = fs.readdir) =>
{
    const pictures = [], unparsed = [], sources = [];
    for (const { label, dir, pictures: listed } of sourcesOf(shots))
    {
        const renamed = new Set();
        let found, kind = 'list';
        if (listed)
            found = listed.map((p) => ({ ...p, path: `${label}: ${nameOf(p)}` }));
        else
        {
            const files = (await readdir(dir)).sort();
            kind = files.includes('views.json') ? 'views' : 'pack';
            found = kind === 'views' ? await fromViews(dir)
                : await fromPack(dir, files, Object.hasOwn(mappings, label) ? mappings[label] : {}, unparsed, renamed);
        }
        sources.push({ label, kind, renamed });
        pictures.push(...found.map((p) => ({ ...p, failed: p.failed ?? null, doubts: p.doubts ?? [], source: label })));
    }
    return { pictures, unparsed, sources };
};
