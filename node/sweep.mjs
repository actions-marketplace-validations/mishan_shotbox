/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * sweep.mjs -- layout() on each page at each width, theme and text size,
 * as one report, and the same thing compared from page to page.
 *
 *     const { fresh, text } = await sweep(context, [
 *         { name: 'home', url: '/' },
 *         { name: 'menu', url: '/', open: (page) => page.click('#menu') },
 *     ], { widths: [390, 1280], themes: ['light', 'dark'], textSizes: [100, 200],
 *          groups: { 'a row\'s photo': '.row img' }, known: 'layout-known.json' });
 *     console.log(text);
 *     process.exitCode = fresh.length ? 1 : 0;
 *
 * `known' is what the last release had: only what isn't in it is fresh.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

import { KINDS, checkIgnores, layout } from './layout.mjs';
import { SPOTS, spots } from './spots.mjs';
import { checkPages, each, load, settle, tabs, views as viewsOf, whyNot } from './visit.mjs';

const CROP = { margin: 12, width: 480, height: 320 };

/* A row's place in its list is no part of the fault: next time another row
   has the long name. A menu's items are each their own. */
const anyRow = (id) => /\bnav\b/.test(id) ? id
    : id.replace(/\b(li|tr|option|dd|dt|article)(\[[^\]]*\])?:nth-of-type\(\d+\)/g, '$1$2');

/* What a group's elements have in common on this page. What differs among
   them, as widths of names do, is their content's and is left out. */
const measureGroups = (groups) =>
{
    const one = (values) =>
    {
        const least = values[0]?.map((_, i) => Math.min(...values.map((v) => v[i])));
        return least && values.every((v) => v.every((n, i) => n - least[i] <= 1)) ? least : null;
    };
    const gap = (e) =>
    {
        const a = e.getBoundingClientRect();
        let n = e.nextElementSibling;
        while (n && !n.getClientRects().length)
            n = n.nextElementSibling;
        const b = n?.getBoundingClientRect();
        const space = b && Math.max(b.top - a.bottom, b.left - a.right, a.left - b.right);
        /* What's laid over it isn't beside it. */
        return b && space > -1 ? [[space]] : [];
    };
    const found = {};

    for (const [name, selector] of Object.entries(groups))
    {
        const all = [...document.querySelectorAll(selector)].filter((e) => e.checkVisibility() && e.getClientRects().length);
        const words = all.filter((e) => e.innerText?.trim());
        const size = all.map((e) => { const r = e.getBoundingClientRect(); return [r.width, r.height]; });
        /* Words make a thing as wide as they are, and as high once they wrap. */
        const flat = words.every((e) =>
        {
            const range = document.createRange();
            range.selectNodeContents(e);
            const lines = [...range.getClientRects()].filter((q) => q.width);
            return Math.max(...lines.map((q) => q.bottom)) - Math.min(...lines.map((q) => q.top)) < 1.6 * Math.max(...lines.map((q) => q.height));
        });

        if (all.length)
            found[name] = {
                size: words.length ? null : one(size),
                height: words.length && flat ? one(size.map(([, h]) => [h])) : null,
                'text size': one(words.map((e) => [parseFloat(getComputedStyle(e).fontSize)])),
                gap: one(all.flatMap(gap)),
            };
    }
    return found;
};

const collect = (list, key) =>
{
    const by = new Map();
    for (const v of list)
        by.set(key(v), [...by.get(key(v)) ?? [], v]);
    return by;
};

/* The pages a line of the saved list is about, by the names there are, since
   a name may have anything in it. */
const about = (key, names) =>
{
    const pair = /^differs: .*: (?:size|height|text size|gap): (.*)$/.exec(key)?.[1];
    if (!pair)
        return names.filter((n) => key.startsWith(`${n}: `)).sort((a, b) => b.length - a.length).slice(0, 1);
    for (const n of names)
    {
        const rest = pair.startsWith(`${n} `) && /^-?\d+(?: x \d+)?, (.*) -?\d+(?: x \d+)?$/.exec(pair.slice(n.length + 1));
        /* `48 x 48' could be a name and 48 too. */
        const other = rest && names.find((m) => m === rest[1].replace(/ -?\d+ x$/, ''));
        if (other)
            return [n, other];
    }
    return [];
};

/* A group that isn't the same on every page, one width at a time. Each two
   pages that differ are a line in the saved list, with what they measure,
   so that a third page, or a worse difference, is new. */
const differences = (views, groups) =>
    Object.entries(groups).flatMap(([name, selector]) => ['size', 'height', 'text size', 'gap'].flatMap((what) =>
    {
        const uneven = [...collect(views.filter((v) => v.groups[name]?.[what]), (v) => `${v.width}/${v.theme}/${v.textSize}`).values()].flatMap((set) =>
        {
            /* From the least up, so that which page came first is nothing to it. */
            const sorts = [], like = (got) => sorts.find((s) => s.every((n, i) => Math.abs(n - got[i]) <= 1));
            for (const got of set.map((v) => v.groups[name][what]).sort((a, b) => a[0] - b[0] || a[1] - b[1]))
                if (!like(got))
                    sorts.push(got);
            const by = [...collect(set, (v) => like(v.groups[name][what]).map(Math.round).join(' x '))];
            return by.length < 2 ? [] : [{ set, detail: by.map(([value, l]) => `${value} px on ${each(l, (v) => v.page).join(', ')}`).join('; '),
                keys: by.flatMap(([a, l], n) => by.slice(n + 1).flatMap(([b, m]) => l.flatMap((v) => m.map((w) =>
                    `differs: ${name}: ${what}: ${[`${v.page} ${a}`, `${w.page} ${b}`].sort().join(', ')}`)))) }];
        });
        if (!uneven.length)
            return [];

        const at = [...collect(uneven, (d) => d.detail)].map(([detail, same]) => [detail, where(same.flatMap((d) => d.set), views)]);
        return [{ id: `differs ${name}: ${what}`, kind: 'differs', selector, name, box: null, views: each(uneven.flatMap((d) => d.set), (v) => v),
                  keys: each(uneven.flatMap((d) => d.keys), (k) => k),
                  detail: `${what} ${at.length > 1 ? at.map(([d, w]) => `${d} (${w})`).join('; ') : at[0][0]}` }];
    }));

/* Which of the views it's in: `320, 390 px, dark, 200% text'. */
const where = (views, all) =>
{
    const some = (key, unit = '') =>
    {
        const has = each(views, (v) => v[key]);
        return has.length < each(all, (v) => v[key]).length ? `${has.join(', ')}${unit}` : '';
    };
    return [`${each(views, (v) => v.width).join(', ')} px`, some('theme'), some('textSize', '% text')].filter(Boolean).join(', ');
};

/* A ring round a spot, over whatever is on top. */
const ring = ([x, y]) =>
{
    const e = document.createElement('div');
    e.popover = 'manual';
    e.style.cssText = `all: initial; position: fixed; inset: auto; left: ${x - 9}px; top: ${y - 9}px; width: 12px; height: 12px;
        border: 3px solid #e00; border-radius: 50%; outline: 2px solid #fff; background: none; pointer-events: none`;
    document.documentElement.append(e);
    e.showPopover();
    return e;
};

/* A small picture of a fault, scrolled to if it's out of view, and back. */
const crop = async (page, { selector, box, spot }, file) =>
{
    const [w, h] = await page.evaluate(() => [innerWidth, innerHeight]);
    let moved = null, mark = null, at = box, on = spot;
    if (spot)
    {
        const x = Math.max(box.x, spot.x + CROP.margin - CROP.width / 2), y = Math.max(box.y, spot.y + CROP.margin - CROP.height / 2);
        at = { x, y, width: box.x + box.width - x, height: box.y + box.height - y };
    }

    const away = at.y < 0 || at.y + Math.min(at.height, CROP.height) > h || at.x < 0 || at.x >= w;
    if (away || spot)
    {
        moved = await page.locator(selector).evaluateHandle((e, { spot, away }) =>
        {
            const was = [], from = e.getBoundingClientRect(), by = () => { const r = e.getBoundingClientRect(); return [r.x - from.x, r.y - from.y]; };
            for (let a = e; a; a = a.assignedSlot ?? a.parentElement ?? a.getRootNode().host)
                was.push([a, a.scrollLeft, a.scrollTop]);
            if (!spot)
                e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
            /* It can be far from its link's own words, in a scroller too. */
            for (const [a] of spot ? was : [])
            {
                const page = a === document.scrollingElement, s = getComputedStyle(a);
                if (!page && (a === document.documentElement || a === document.body || !/auto|scroll/.test(s.overflowX + s.overflowY)))
                    continue;
                const { x, y, width, height } = page ? { x: 0, y: 0, width: innerWidth, height: innerHeight } : a.getBoundingClientRect();
                const [dx, dy] = by(), left = spot.x + dx - x, top = spot.y + dy - y;
                a.scrollBy({ left: left > 0 && left < width ? 0 : left - width / 2,
                    top: top > 0 && top < height && !(page && away) ? 0 : top - height / 2, behavior: 'instant' });
            }
            return { was, by: by() };
        }, { spot, away });
    }

    try
    {
        if (moved && spot)
        {
            const [dx, dy] = await moved.evaluate((m) => m.by);
            at = { ...at, x: at.x + dx, y: at.y + dy };
            on = { x: spot.x + dx, y: spot.y + dy };
        }
        else if (moved)
            at = await page.locator(selector).boundingBox();
        mark = spot && await page.evaluateHandle(ring, [on.x, on.y]);
        const left = Math.max(0, at.x - CROP.margin), top = Math.max(0, at.y - CROP.margin);
        await page.screenshot({ path: file, clip: { x: left, y: top,
            width: Math.min(CROP.width, at.x + at.width + CROP.margin - left, w - left),
            height: Math.min(CROP.height, at.y + at.height + CROP.margin - top, h - top) } });
    }
    finally
    {
        await mark?.evaluate((e) => e.remove());
        await moved?.evaluate(({ was }) => was.forEach(([e, left, top]) => e.scrollTo({ left, top, behavior: 'instant' })));
    }
    return file;
};

export async function sweep (context, pages, {
    widths = [390, 1280], height = 900, themes = ['light'], textSizes = [100], groups = {},
    touch, kinds, ignore = [], out = null, known = null, save = false, spots: pressed = false,
} = {})
{
    checkPages('sweep', context, pages, textSizes, { widths, themes, kinds });
    pages.forEach((p) => checkIgnores([...ignore, ...p.ignore ?? []], pressed ? [...KINDS, ...SPOTS] : KINDS));
    /* A list that isn't there is a mistake, and not an empty one. */
    const before = new Set(known && !save ? JSON.parse(await fs.readFile(known, 'utf8')) : []);
    const old = known && save ? JSON.parse(await fs.readFile(known, 'utf8').catch((e) => { if (e.code === 'ENOENT') return '[]'; throw e; })) : [];
    const start = Date.now(), views = [], faults = new Map(), unsure = new Map(), partial = new Map(), untold = new Set(), crops = new Map(), idle = new Map();

    if (out)
    {
        await fs.rm(path.join(out, 'crops'), { recursive: true, force: true });
        await fs.mkdir(path.join(out, 'crops'), { recursive: true });
    }

    const open = tabs(textSizes);
    const note = (map, view, finding, key = `${view.page}: ${anyRow(finding.id)}`) =>
    {
        if (!map.has(key))
            map.set(key, { key, ...finding, views: [] });
        if (!map.get(key).views.includes(view))
            map.get(key).views.push(view);
    };
    const look = async (page, view, { ignore: own = [], open }) =>
    {
        const mine = [...ignore, ...own];
        const hear = async (kinds, run) =>
        {
            const asked = mine.map((g, n) => ({ g, own: n >= ignore.length })).filter(({ g }) => kinds.includes(g.kind));
            const { findings, notes, unasked = [], stopped } = await run(asked.map(({ g }) => g));
            /* What only spots() finds is kept apart, as not each sweep has it look. */
            const keyOf = (id) => `${view.page}: ${kinds === SPOTS ? 'spots ' : ''}${anyRow(id)}`;
            for (const s of stopped ? [...unasked, ''] : unasked)
                partial.set(view.page, (partial.get(view.page) ?? new Set()).add(s).add(anyRow(s)));
            const unused = new Set(findings.filter((f) => f.kind === 'ignore').map((f) => f.id));
            for (const { g, own } of asked)
            {
                /* A page's own is unused if that page has no use for it. */
                const id = `ignore ${g.kind} ${g.selector}`, key = own ? `${view.page}: ${id}` : id;
                idle.set(key, unused.has(id) && idle.get(key) !== null ? { view, own, finding: findings.find((f) => f.id === id) } : null);
            }
            for (const f of findings.filter((g) => g.kind !== 'ignore'))
            {
                const same = `${anyRow(f.id)} ${f.name}`;
                note(faults, view, f, keyOf(f.id));
                if (out && f.box && !crops.has(same))
                    crops.set(same, await crop(page, f, path.join(out, 'crops', `${crops.size + 1}.png`)).catch(() => null));
            }
            for (const n of notes)
            {
                const key = keyOf(n.id);
                untold.add(key);
                /* Each says something of its own, such as how much wasn't asked. */
                if (kinds === SPOTS || !/out of view/.test(n.detail))
                    note(unsure, view, n, `${key}: ${n.detail}`);
            }
        };

        /* First, as its picture has the spot marked. */
        if (pressed)
            await hear(SPOTS, (accepted) => spots(page, { ...pressed, ignore: accepted, scroll: !open }));
        for (const end of [false, true])
        {
            /* The end too, where a fixed bar covers most; scrolling would
               close what was opened. */
            if (end && (open || !await page.evaluate(() => { const y = scrollY; scrollTo({ top: 1e7, behavior: 'instant' }); return scrollY !== y; })))
                break;
            if (end)
                await settle(page);

            /* Colors are the same from anywhere on the page. */
            const now = end ? (kinds ?? KINDS).filter((k) => k !== 'contrast') : kinds;
            await hear(now ?? KINDS, (accepted) => layout(page, { touch, ignore: accepted, kinds: now }));
        }
    };
    const visit = async (view, p) =>
    {
        const tab = await open.of(p.context ?? context), { page } = tab;

        await load(tab, p, view, height);
        view.groups = await page.evaluate(measureGroups, groups);
        await look(page, view, p);
    };

    try
    {
        for (const [p, at] of viewsOf(pages, { widths, themes, textSizes }))
        {
            const view = { ...at, groups: {} };
            views.push(view);
            await visit(view, p).catch(async (e) =>
            {
                note(faults, view, { id: `page ${p.url}`, kind: 'page', selector: 'html', name: '', box: null, detail: `${p.url}: ${await whyNot(e, open, p.context ?? context)}` });
                await open.drop(p.context ?? context);
            });
        }
    }
    finally
    {
        await open.close();
    }

    /* What a page that wasn't looked at has, or has no more, nobody knows;
       nor whether it's where an ignore or a group belongs. */
    const blind = each([...faults.values()].filter((f) => f.kind === 'page').flatMap((f) => f.views), (v) => v.page);
    const names = pages.map((p) => p.name);
    /* The key of the same fault as layout() has it. */
    const bare = (key) => { const [page] = about(key, names); return page && key.startsWith(`${page}: spots `) ? `${page}: ${key.slice(page.length + 8)}` : key; };
    /* Found by layout() too, it's as layout() has it. */
    for (const [key, f] of [...faults])
    {
        const plain = bare(key);
        if (plain !== key && faults.has(plain))
        {
            faults.set(plain, { ...f, key: plain, views: each([...f.views, ...faults.get(plain).views], (v) => v) });
            faults.delete(key);
        }
    }
    /* What spots() didn't ask about this time, or can't tell now. */
    const unasked = (key) =>
    {
        const [page] = about(key, names), id = bare(key) !== key && key.slice(page.length + 8);
        const by = id && id.slice(id.indexOf(' ') + 1);
        /* `body > p' is asked about though `body > p > a' wasn't. */
        return untold.has(key) || by && (!pressed || [...partial.get(page) ?? []].some((s) => !s || by === s || by.startsWith(`${s} `) && by[s.length + 1] !== '>'));
    };
    const unknown = (key) => unasked(key) || blind.length && /^(ignore|group) /.test(key) || about(key, names).some((n) => blind.includes(n));
    for (const [key, { view, own, finding }] of [...idle].filter(([, i]) => i))
        if (own ? !blind.includes(view.page) : !blind.length)
            note(faults, view, finding, key);
    for (const [name, selector] of Object.entries(groups))
        if (!blind.length && !views.some((v) => v.groups[name]))
            note(faults, views[0], { id: `group ${name}`, kind: 'ignore', selector, name, box: null, detail: 'a group nothing on any page is in' }, `group ${name}`);

    /* One line for what's on many pages, such as a footer. */
    const merged = (map, more = () => '') => [...collect([...map.values()], (f) => `${anyRow(f.id)} ${f.name}${more(f)}`)].map(([same, list]) =>
    {
        const { key: _, views: __, ...first } = list[0], all = list.flatMap((f) => f.views);
        return { ...first, pages: each(all, (v) => v.page), where: where(all, views),
                 crop: crops.get(same) ?? null, keys: list.map((f) => f.key) };
    });
    const wrong = merged(faults), notes = merged(unsure, (f) => ` ${f.detail}`);
    const list = [...wrong, ...differences(views, groups).map(({ views: v, ...f }) => ({ ...f, pages: each(v, (w) => w.page), where: where(v, views), crop: null }))];
    const keys = new Set(list.flatMap((f) => f.keys));
    /* Which of the two found it can change with how much is covered. */
    const same = (list) => { const all = new Set([...list].map(bare)); return (k) => all.has(bare(k)); };
    const found = same(keys), had = same(before), untouched = [...before, ...old].filter((k) => !keys.has(k) && unasked(k));
    const kept = untouched.filter((k) => !found(k)), held = same(kept);
    /* A list made while a page was down would lose what's known of it. */
    if (known && save && !blind.length)
        await fs.writeFile(known, `${JSON.stringify([...keys, ...untouched].sort(), null, 1)}\n`);
    /* A page that couldn't be looked at is never an old story. */
    const fresh = list.filter((f) => f.kind === 'page' || !save && f.keys.some((k) => !had(k)));
    const gone = [...before].filter((k) => !found(k) && !held(k) && !unknown(k));

    /* Without spots(), nobody knows. */
    const whole = pressed ? !partial.size && !blind.length : null;
    const ms = Date.now() - start;
    const lines = (f) => [`  ${f.kind}: ${f.name && `"${f.name}": `}${f.detail}`, `      ${f.pages.join(', ')}; ${f.where}`,
                          `      ${f.selector}`, ...f.crop ? [`      ${f.crop}`] : []];
    const text = [
        `${fresh.length} new, ${list.length - fresh.length} known, ${gone.length} gone; ${views.length} views of ${pages.length} pages in ${Math.round(ms / 1000)} s`,
        ...known && save ? [blind.length ? `${known} not saved: a page couldn't be looked at` : `saved in ${known}`] : [],
        ...pressed ? [`${whole ? 'all' : 'not all'} controls and blocks were asked about at every spot; those hidden by more than opacity or visibility, turned off or only for screen readers aren't counted`] : [],
        ...fresh.flatMap(lines),
        ...kept.length ? [`${kept.length} known kept, as they weren't asked about or can't be told now:`, ...kept.map((k) => `  ${k}`)] : [],
        ...notes.length ? [`${notes.length} it can't tell, which fail nothing:`, ...notes.flatMap(lines)] : [],
    ].join('\n');
    const report = { faults: list, fresh, gone, kept, notes, whole, views: views.length, ms, text };

    if (out)
    {
        await fs.writeFile(path.join(out, 'report.json'), `${JSON.stringify(report, null, 1)}\n`);
        await fs.writeFile(path.join(out, 'report.txt'), `${text}\n`);
    }
    return report;
}
