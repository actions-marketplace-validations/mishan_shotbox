/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * check.mjs -- what's wrong between a flow's screens, arrows and pictures.
 */

import { expected, LINK } from './model.mjs';
import { nameOf } from './variants.mjs';

/* Boxes in the phone diagram past which it's hard to read. */
const DENSE_BOXES = 30;

export const check = ({ flow, at }, { pictures, unparsed, sources }, { labels, draft = false }) =>
{
    const errors = [], warnings = [];
    const error = (code, where, message) => errors.push({ code, level: 'error', where, message });
    const warn = (code, where, message) => warnings.push({ code, level: 'warning', where, message });
    const missing = draft ? warn : error;

    const groups = new Map(), screens = new Map(), names = new Map();
    const links = (value, path) =>
    {
        for (const [, to] of value?.matchAll(LINK) ?? [])
            names.set(path, [...names.get(path) ?? [], to]);
    };

    /* Ids first, so that an arrow may name what comes after it. */
    flow.groups.forEach((g, i) =>
    {
        const members = g.screens.map((s, j) => ({ ...s, group: g, path: ['groups', i, 'screens', j] }));
        for (const [it, set, path] of [[g, groups, ['groups', i]], ...members.map((s) => [s, screens, s.path])])
            if (groups.has(it.id) || screens.has(it.id))
                error('duplicate-id', at([...path, 'id']), `the id ${it.id} is used twice`);
            else
                set.set(it.id, it);
        if (!g.screens.length)
            error('empty-group', at(['groups', i, 'screens']), `group ${g.id} has no screens`);
    });
    const reaches = (to) => screens.has(to) ? [to] : groups.get(to)?.screens.map((s) => s.id).filter((s) => screens.has(s)) ?? [];
    const known = (to, path, what) =>
    {
        if (!screens.has(to) && !groups.has(to))
            error('unknown-target', at(path), `${what} names ${to}, which is no screen or group`);
    };

    let arrows = 0, inferred = 0;
    const each = (list, path, what) => list?.forEach((a, n) =>
    {
        arrows++;
        inferred += a.inferred ? 1 : 0;
        known(a.to, [...path, n, 'to'], `an arrow from ${what}`);
        links(a.say, [...path, n, 'say']);
    });
    flow.start.forEach((a, n) =>
    {
        known(a.to, ['start', n, 'to'], 'start');
        links(a.say, ['start', n, 'say']);
    });
    flow.groups.forEach((g, i) =>
    {
        each(g.go, ['groups', i, 'go'], g.id);
        links(g.about, ['groups', i, 'about']);
        g.screens.forEach((s, j) =>
        {
            each(s.go, ['groups', i, 'screens', j, 'go'], s.id);
            for (const key of ['about', 'noShot', 'end', 'unreached'])
                links(s[key], ['groups', i, 'screens', j, key]);
        });
    });
    links(flow.about, ['about']);
    flow.questions?.forEach((q, n) => links(q, ['questions', n]));
    for (const [path, list] of names)
        for (const to of list)
            known(to, path, '[[link]]');
    flow.overview?.forEach((to, n) =>
    {
        if (!screens.has(to))
            error('unknown-target', at(['overview', n]), `overview names ${to}, which is no screen`);
    });

    const seen = new Set(flow.start.flatMap((a) => reaches(a.to)));
    for (const s of seen)
    {
        const { go = [], group } = screens.get(s);
        for (const a of [...go, ...group.go ?? []])
            reaches(a.to).forEach((to) => seen.add(to));
    }
    /* What leads to each screen, itself aside. */
    const into = new Map(flow.start.flatMap((a) => reaches(a.to)).map((to) => [to, 'start']));
    for (const s of screens.values())
        for (const a of [...s.go ?? [], ...s.group.go ?? []])
            reaches(a.to).filter((to) => to !== s.id).forEach((to) => into.set(to, s.id));
    for (const s of screens.values())
    {
        const where = at([...s.path, 'id']);
        /* One that only comes back here leaves a person where they were. */
        const ways = [...s.go ?? [], ...s.group.go ?? []].some((a) =>
            !screens.has(a.to) && !groups.has(a.to) || reaches(a.to).some((to) => to !== s.id));
        if (s.unreached === undefined && !seen.has(s.id))
            error('unreachable', where, `no way from start reaches ${s.id}`);
        if (s.unreached !== undefined && into.has(s.id))
            error('unreachable', at([...s.path, 'unreached']), `${s.id} has \`unreached\`, and an arrow from ${into.get(s.id)} leads to it`);
        if (!ways && s.end === undefined)
            error('dead-end', where, `${s.id} has no way out: give it \`go\`, or \`end\` with why not`);
        if (ways && s.end !== undefined)
            error('dead-end', where, `${s.id} has both a way out and \`end\``);
    }

    /* A picture name is one screen's, or one picture would stand for two. */
    const shots = new Map(), taken = new Set();
    for (const s of screens.values())
    {
        const name = s.shot ?? s.id;
        if (s.shot !== undefined && s.shot !== s.id && screens.has(s.shot) || shots.has(name))
        {
            error('shot-conflict', at([...s.path, s.shot === undefined ? 'id' : 'shot']), `${s.id}: the picture name ${name} is another screen's`);
            taken.add(s.id);
        }
        else
            shots.set(name, s);
        if (s.source !== undefined && !labels.includes(s.source) && !Object.hasOwn(flow.sources ?? {}, s.source))
            error('unknown-target', at([...s.path, 'source']), `${s.id}: there is no source ${s.source}`);
    }
    for (const [label, { rename = {} }] of Object.entries(flow.sources ?? {}))
        for (const [from, to] of Object.entries(rename))
            if (!shots.has(to))
                error('unknown-target', at(['sources', label, 'rename', from]), `sources.${label} renames ${from} to ${to}, which is no screen's picture name`);

    for (const [label, { strip, rename }] of Object.entries(flow.sources ?? {}))
    {
        const source = sources.find((s) => s.label === label), key = ['sources', label];
        if (!source)
            warn('unused-mapping', at(key, true), `sources.${label}: no --shots is labeled ${label}`);
        else if (source.kind === 'views' && (strip !== undefined || rename))
            warn('unused-mapping', at(key, true), `sources.${label}: strip and rename don't apply to a folder with views.json`);
        else if (source.kind === 'pack')
            for (const from of Object.keys(rename ?? {}).filter((f) => !source.renamed.has(f)))
                warn('unused-mapping', at([...key, 'rename', from], true), `sources.${label}: no file is named ${from}`);
    }

    for (const p of pictures)
        if (p.bad)
            error('bad-shot-file', p.path, `${nameOf(p)}: ${p.bad}`);

    for (const file of unparsed)
        error('unknown-shot-name', file, 'the name is not <name>-<width>-<theme>[-text<percent>].png, .webp or .jpg');

    const views = new Map();
    for (const p of pictures)
        if (shots.has(p.name))
            views.set(nameOf(p), [...views.get(nameOf(p)) ?? [], p]);
        else
            error('unused-shot', p.path, `no screen uses ${nameOf(p)}`);

    const have = new Map();
    for (const [view, found] of views)
    {
        const s = shots.get(found[0].name);
        const chosen = found.filter((p) => p.source === s.source);
        const [p, other] = chosen.length ? chosen : found;
        if (other)
            error('shot-conflict', other.path, `two pictures are ${view}: ${p.path} and this${chosen.length || new Set(found.map((f) => f.source)).size < 2 ? '' : `; the screen's \`source\` can choose`}`);
        have.set(s.id, [...have.get(s.id) ?? [], p]);
        if (p.failed)
            error('shot-failed', p.path, `${view} failed: ${p.failed}`);
        if (p.doubts.length)
            warn('shot-doubt', p.path, `${view} is in doubt: ${p.doubts.join('; ')}`);
        if (s.widths && !s.widths.includes(p.width))
            warn('unwanted-variant', p.path, `${s.id} is not shown at ${p.width} px`);
    }

    const { widths, themes, textSizes } = expected(flow.pictures);
    for (const s of screens.values())
    {
        const where = at([...s.path, 'id']), found = have.get(s.id);
        if (!found)
        {
            if (s.noShot === undefined && !taken.has(s.id))
                missing('no-shot', where, `${s.id} has no picture named ${s.shot ?? s.id}`);
            continue;
        }
        if (s.noShot !== undefined)
            error('stale-no-shot', at([...s.path, 'noShot']), `${s.id} has a picture, so \`noShot\` is out of date`);
        const got = new Set(found.map(nameOf));
        for (const width of widths.filter((w) => s.widths?.includes(w) ?? true))
            for (const theme of themes)
                for (const textSize of textSizes)
                {
                    const view = nameOf({ name: s.shot ?? s.id, width, theme, textSize });
                    if (!got.has(view))
                        missing('missing-variant', where, `${s.id} has no picture of ${view}`);
                }
    }

    if (groups.size + new Set(flow.overview?.filter((s) => screens.has(s))).size > DENSE_BOXES)
        warn('dense', at(['groups']), `the phone diagram has over ${DENSE_BOXES} boxes`);

    return { errors, warnings, screens: screens.size, arrows, inferred, pictures: have };
};
