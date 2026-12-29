/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * Where a flow's drawings put things: on random flows with made-up text
 * widths, and, where there is Playwright's Chromium, as it draws them.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import fc from 'fast-check';
import { parse } from 'yaml';

import { layouts, LAYOUTS, measurer } from '../node/flows/layout.mjs';
import { STYLE, svg } from '../node/flows/svg.mjs';
import { lost, problems } from './flows-geometry.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = async () => parse(await fs.readFile(path.join(root, 'test/fixtures/flows/library.yaml'), 'utf8'));

/* Wider and narrower letters, in Node. */
const measure = async (texts, font) =>
{
    const size = Number(/([\d.]+)px/.exec(font)[1]);
    return texts.map((t) => [...t].reduce((w, c) => w + size * ('il. '.includes(c) ? 0.3 : 'MW@'.includes(c) ? 0.95 : 0.55), 0));
};
const image = (id, mode) => id.endsWith('3') ? null : { href: `thumbs/${id}-${mode}.webp`, ratio: mode === 'wide' ? 1280 / 900 : 390 / 900 };

const words = fc.array(fc.constantFrom('a', 'open', 'the', 'Sign-in', 'WWWWWWWW', 'unbrokenlongwordthatgoesonandonandonandon', '<b>&"'),
    { minLength: 1, maxLength: 14 }).map((w) => w.join(' '));

/* Up to 60 screens in 8 groups with 150 arrows, to screens and to groups. */
const flows = fc.record({
    sizes: fc.array(fc.integer({ min: 1, max: 12 }), { minLength: 1, maxLength: 8, size: 'max' }),
    texts: fc.array(words, { minLength: 8, maxLength: 8 }),
    arrows: fc.array(fc.record({ from: fc.nat(), to: fc.nat(), say: words, group: fc.boolean(),
        by: fc.constantFrom('user', 'system', 'other'), inferred: fc.boolean(), diagram: fc.boolean() }, { noNullPrototype: true }), { maxLength: 150, size: 'max' }),
    alone: fc.array(fc.nat(), { maxLength: 9, size: 'max' }),
    starts: fc.array(fc.nat(), { minLength: 1, maxLength: 3 }),
}).map(({ sizes, texts, arrows, alone, starts }) =>
{
    let n = 0;
    const groups = sizes.map((size, g) => ({ id: `g${g}`, title: texts[g % 8],
        screens: Array.from({ length: Math.min(size, 60 - sizes.slice(0, g).reduce((a, b) => a + b, 0)) },
            () => ({ id: `s${n}`, title: texts[n % 8], ...n++ % 7 === 5 ? { noShot: texts[(n + 1) % 8] } : {}, go: [] })) })).filter((g) => g.screens.length);
    const screens = groups.flatMap((g) => g.screens), ids = [...screens, ...groups].map((s) => s.id);
    for (const { from, to, group, say, by, inferred, diagram } of arrows)
    {
        const arrow = { to: ids[to % ids.length], say, by, inferred: inferred && diagram, diagram: diagram || from % 3 > 0 };
        if (group)
            (groups[from % groups.length].go ??= []).push(arrow);
        else
            screens[from % screens.length].go.push(arrow);
    }
    return { title: 'Random', start: starts.map((i) => ({ to: ids[i % ids.length], say: 'x' })), overview: alone.map((i) => screens[i % screens.length].id), groups };
});

const sound = async (flow, options) =>
{
    const all = await layouts(flow, options);
    assert.deepEqual(Object.keys(all), LAYOUTS);
    for (const [kind, layout] of Object.entries(all))
    {
        assert.deepEqual(problems(layout).slice(0, 5), [], kind);
        assert.deepEqual(lost(flow, layout).slice(0, 5), [], `${kind} leaves arrows out`);
    }
    return all;
};

test('random flows: nothing cut, covered or lost, in any of the four drawings', async () =>
{
    await fc.assert(fc.asyncProperty(flows, async (flow) => { await sound(flow, { measure, image }); }), { numRuns: 100, seed: 403 });
});

test('the same flow always gives the same drawings', async () =>
{
    const flow = await fixture();
    const [first, second] = [await layouts(flow, { measure, image }), await layouts(structuredClone(flow), { measure, image })];
    for (const kind of LAYOUTS)
        assert.equal(svg(first[kind]), svg(second[kind]), kind);
});

test('what each drawing has: groups, the screens that stand alone, pictures where they are drawn', async () =>
{
    const flow = await fixture();
    const all = await sound(flow, { measure, image: (id) => id === 'search' ? null : { href: `thumbs/${id}.webp`, ratio: 1 } });
    const ids = (kind, type) => all[kind].boxes.filter((b) => b.kind === type).map((b) => b.id).sort();
    assert.deepEqual(ids('overview', 'screen'), ['book', 'search', 'waiting']);
    assert.deepEqual(ids('overview', 'group'), ['arrive', 'help', 'holding']);
    assert.equal(ids('expanded', 'screen').length, 11);
    const card = (id) => all['canvas-phone'].boxes.find((b) => b.id === id);
    assert.equal(card('book').picture.href, 'thumbs/book.webp');
    assert.deepEqual([card('search').picture, card('receipt').in], [null, 'holding']);
    assert.ok(all.expanded.boxes.every((b) => !b.picture));
    /* A label is its `short', or what is said, cut; links read as titles. */
    const labels = [...all.overview.arrows.map((a) => a.label), ...all.overview.stubs.map((s) => s.text)]
        .map((t) => t.lines.map((l) => l.text).join(' '));
    /* Its arrow to itself, within one box, isn't drawn. */
    assert.ok(!labels.includes('Closed') && labels.includes('Ask how holds work'), labels.join('|'));
    assert.ok(labels.some((l) => l.endsWith('The librarian turns it down (inferred)')), labels.join('|'));
});

test('where people come in is at the top, though every other screen goes back to it', async () =>
{
    const screen = (id, ...to) => ({ id, title: id, go: to.map((t) => ({ to: t, say: t })) });
    const flow = { title: 'T', start: [{ to: 'a', say: 'x' }], overview: ['a', 'b', 'c', 'd', 'n'], groups: [{ id: 'g', title: 'G',
        screens: [screen('n', 'a'), screen('d', 'a'), screen('c', 'd', 'a'), screen('b', 'c', 'a'), screen('a', 'b')] }] };
    const { overview } = await sound(flow, { measure });
    const down = overview.boxes.filter((b) => b.kind === 'screen').sort((p, q) => p.y - q.y).map((b) => b.id);
    assert.deepEqual(down.filter((id) => id !== 'n'), ['a', 'b', 'c', 'd']);
    /* Nothing leads to `n', which still doesn't come before the start. */
    assert.notEqual(down[0], 'n');
});

test('a phone\'s picture on a wide card is as wide as a phone\'s card, in the middle of it', async () =>
{
    const flow = { title: 'T', start: [{ to: 'a', say: 'x' }], groups: [{ id: 'g', title: 'G', screens: [{ id: 'a', title: 'A', end: 'x' }] }] };
    const all = await sound(flow, { measure, image: () => ({ href: 'a.webp', ratio: 0.5 }) });
    const { w, picture } = all['canvas-wide'].boxes.find((b) => b.id === 'a');
    assert.deepEqual([picture.w, picture.h, picture.x], [220, 440, (w - 220) / 2]);
});

test('an arrow back up, or into a box with more than six in, is a stub at its source that names the target', async () =>
{
    const screen = (id, ...to) => ({ id, title: id.toUpperCase(), go: to.map((t) => ({ to: t, say: `On to ${t}` })) });
    const many = [1, 2, 3, 4, 5, 6, 7].map((n) => `m${n}`);
    const flow = { title: 'T', start: [{ to: 'a', say: 'x' }], overview: ['a', 'b', 'hub', ...many], groups: [{ id: 'g', title: 'G',
        screens: [screen('a', 'b', ...many), screen('b', 'a'), ...many.map((m) => screen(m, 'hub', ...m === 'm2' ? ['m1'] : [])), screen('hub')] }] };
    const { overview } = await sound(flow, { measure });
    const pairs = (list) => list.map((a) => `${a.from} ${a.to}`).sort();
    assert.deepEqual(pairs(overview.stubs), ['b a', 'm1 hub', 'm2 hub', 'm2 m1', ...many.slice(2).map((m) => `${m} hub`)]);
    assert.deepEqual(pairs(overview.arrows), ['a b', ...many.map((m) => `a ${m}`)]);
    assert.equal(overview.stubs.find((s) => s.from === 'b').text.lines.map((l) => l.text).join(' '), 'to A: On to a');
    const ways = (id) => overview.boxes.find((b) => b.id === id).ways?.lines.map((l) => l.text).join(' ') ?? null;
    assert.deepEqual(['hub', 'a', 'm1', 'b'].map(ways), ['7 ways in', '1 way in', '+1 way in', null]);
    assert.match(svg(overview), />7 ways in<\/text>/);
    /* A tag's text has as much above it as below. */
    const [tag] = overview.stubs, { size, lines } = tag.text;
    const baselines = [...svg(overview).split('class="stub ')[1].split('</a>')[0].matchAll(/<text x="[\d.]+" y="([\d.]+)"/g)].map((m) => Number(m[1]));
    const above = baselines[0] - size - tag.y, below = tag.y + tag.h - (baselines.at(-1) + 0.3 * size);
    assert.ok(baselines.length === lines.length && Math.abs(above - below) < 0.1, `${above} above, ${below} below`);
    /* With no line into it, the hub is still under what leads to it. */
    const y = (id) => overview.boxes.find((b) => b.id === id).y;
    assert.ok(y('hub') > y('m1') && y('m1') > y('a'));
    assert.match(svg(overview), /<a href="#a" data-from="b" data-to="a" class="stub user">/);
});

test('a start that names a group whose screens all stand alone puts those screens at the top', async () =>
{
    const screen = (id, ...to) => ({ id, title: id, go: to.map((t) => ({ to: t, say: t })) });
    const flow = { title: 'T', start: [{ to: 'in', say: 'x' }], overview: ['o1', 'o2', 'a', 'b'], groups: [
        { id: 'other', title: 'O', screens: [screen('o1', 'o2'), screen('o2', 'a')] },
        { id: 'in', title: 'I', screens: [screen('a', 'o1'), screen('b', 'o1')] }] };
    const { overview } = await sound(flow, { measure });
    const y = (id) => overview.boxes.find((box) => box.id === id).y;
    assert.ok(y('a') < y('o1') && y('b') < y('o1') && y('o1') < y('o2'), JSON.stringify([y('a'), y('b'), y('o1'), y('o2')]));
    assert.deepEqual(overview.boxes.filter((box) => box.start).map((box) => box.id), ['a', 'b']);
    assert.match(svg(overview), /<a href="#a" data-id="a" class="screen start"/);
});

test('the drawing\'s own ids are none a screen could have', async () =>
{
    const drawn = Object.values(await layouts(await fixture(), { measure })).map(svg).join('');
    const own = [...drawn.matchAll(/ id="([^"]*)"/g)].map((m) => m[1]);
    assert.ok(own.length && own.every((id) => !/^[a-z0-9-]+$/.test(id)), own.join());
});

test('neither a broken word nor a cut label splits a character made of several', async () =>
{
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    const flow = { title: 'T', start: [{ to: 'a', say: 'x' }], groups: [
        { id: 'g', title: 'G', screens: [{ id: 'a', title: family.repeat(30), go: [{ to: 'h', say: family.repeat(50) }] }] },
        { id: 'h', title: 'H', screens: [{ id: 'b', title: 'B', end: 'x' }] }] };
    const { expanded } = await layouts(flow, { measure });
    const texts = [...expanded.boxes.find((box) => box.id === 'a').title.lines, ...expanded.arrows[0].label.lines].map((l) => l.text);
    assert.ok(texts.length > 2 && texts.every((t) => t.replace(/\.\.\.$/, '').replaceAll(family, '') === ''), JSON.stringify(texts));
});

test('an arrow to the screen\'s own group is not drawn, though the screen stands alone', async () =>
{
    const flow = { title: 'T', start: [{ to: 'a', say: 'x' }], overview: ['a'], groups: [
        { id: 'g', title: 'G', screens: [{ id: 'a', title: 'A', go: [{ to: 'g', say: 'Again' }, { to: 'c', say: 'On' }] }] },
        { id: 'h', title: 'H', screens: [{ id: 'c', title: 'C', end: 'x' }] }] };
    const { overview } = await sound(flow, { measure });
    assert.deepEqual([...overview.arrows, ...overview.stubs].map((a) => `${a.from} ${a.to}`), ['a h']);
    assert.deepEqual(overview.boxes.map((box) => box.id).sort(), ['a', 'h']);
});

test('one line from a box to another says each of theirs, a long one cut and a short one instead', async () =>
{
    const flow = { title: 'T', start: [{ to: 'a', say: 'x' }], groups: [
        { id: 'g', title: 'G', screens: [{ id: 'a', title: 'A', go: [{ to: 'h', say: 'w'.repeat(60) }, { to: 'h', say: 'Not this', short: 'This [[a]]' }] }] },
        { id: 'h', title: 'H', screens: [{ id: 'b', title: 'B', end: 'x' }] }] };
    const { overview } = await sound(flow, { measure });
    assert.deepEqual(overview.arrows.map((a) => a.says), [[`${'w'.repeat(37)}...`, 'This A']]);
    flow.groups[0].screens[0].go.push(...['c', 'd'].map((say) => ({ to: 'h', say })), { to: 'h', say: 'c' });
    const more = await sound(flow, { measure });
    assert.deepEqual(more.overview.arrows.map((a) => a.says.slice(1)), [['This A', '+ 2 more']]);
});

test('text is escaped, and each line is held to the width it was measured at', async () =>
{
    const long = { title: 'T', start: [{ to: 'a', say: 'x' }], groups: [{ id: 'g', title: 'G', screens: [{ id: 'a', title: 'x'.repeat(80), end: 'x' }] }] };
    const { title } = (await layouts(long, { measure })).expanded.boxes[1];
    /* A word too long for a line is split, not squeezed onto one. */
    const natural = await measure(title.lines.map((l) => l.text), `700 ${title.size}px x`);
    assert.ok(title.lines.length > 1 && natural.every((w, n) => w <= title.lines[n].width + 0.01), JSON.stringify(title.lines));

    const flow = { title: 'T', start: [{ to: 'a', say: 'x' }], groups: [{ id: 'g', title: 'G', screens: [{ id: 'a', title: '<script>"&\'', end: 'x' }] }] };
    const drawn = svg((await layouts(flow, { measure })).expanded);
    assert.ok(drawn.includes('&lt;script&gt;&quot;&amp;&#39;</text>'), drawn);
    assert.doesNotMatch(drawn, /<script/);
    assert.match(drawn, /textLength="[\d.]+" lengthAdjust="spacingAndGlyphs"/);
});

let chromium = null, why = false;
try
{
    ({ chromium } = await import('playwright'));
    await fs.access(chromium.executablePath());
}
catch (e)
{
    why = `no Playwright Chromium (${e.message.split('\n')[0]})`;
}

let browser;
before(async () => { if (!why) browser = await chromium.launch(); });
after(() => browser?.close());

test('in Chromium, no line of text leaves its box, with the page\'s font or a wider one', { skip: why }, async () =>
{
    const flow = await fixture();
    flow.groups[0].screens[0].title = 'A title WWWW with unbrokenlongwordthatgoesonandonandonandonandonandon';
    const ruler = await measurer(browser);
    const all = await sound(flow, { measure: ruler.measure });
    await ruler.close();
    const page = await browser.newPage();
    for (const font of ['', '.flow text { font-family: "DejaVu Sans Mono", monospace; letter-spacing: 1px }'])
        for (const kind of LAYOUTS)
        {
            await page.setContent(`<style>${STYLE}${font}</style>${svg(all[kind])}`);
            const out = await page.evaluate(() => [...document.querySelectorAll('a')].flatMap((a) =>
            {
                const box = a.querySelector('rect').getBBox();
                return [...a.querySelectorAll('text')].filter((t) =>
                {
                    const at = t.getBBox();
                    return at.x < box.x - 1 || at.x + at.width > box.x + box.width + 1 || at.y + at.height > box.y + box.height + 2;
                }).map((t) => t.textContent);
            }));
            assert.deepEqual(out, [], `${kind} ${font}`);
            /* A line passes under a label, and isn't seen through it. */
            const bare = await page.evaluate(() =>
            {
                const drawing = document.querySelector('svg');
                drawing.style.cssText = 'width: 100vw; height: 100vh';
                return [...drawing.querySelectorAll('.labels > g')].filter((g) =>
                {
                    const at = g.getBoundingClientRect();
                    return !g.contains(document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2));
                }).map((g) => g.textContent);
            });
            assert.deepEqual(bare, [], `${kind} ${font}`);
        }
    await page.close();
});
