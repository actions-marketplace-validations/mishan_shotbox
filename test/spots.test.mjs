/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * spots(), in Playwright's browsers: a page for each kind, its faults beside
 * twins that are right. A fault's id is `bad' and a number; anything else
 * found is a false alarm. Without Chromium they skip, saying so; Firefox and
 * WebKit are used where they're installed.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { sealed, spots, sweep } from '../node/index.mjs';

const engines = [], browsers = [];
let seal, why = false;

try
{
    const { chromium, firefox, webkit } = await import('playwright');
    await fs.access(chromium.executablePath());
    for (const e of [chromium, firefox, webkit])
        await fs.access(e.executablePath()).then(() => engines.push(e), () => {});
}
catch (e)
{
    why = `no Playwright Chromium (${e.message.split('\n')[0]})`;
}

before(async () =>
{
    if (why)
        return;
    seal = await sealed();
    for (const e of engines)
        browsers.push(await e.launch({ env: seal.env }));
});

after(async () =>
{
    await Promise.all(browsers.map((b) => b.close()));
    await seal?.close();
});

const STYLE = `<!doctype html><html lang="en"><title>t</title><style>
    body { margin: 20px; font: 16px/1.4 sans-serif } section { margin: 0 0 24px } button { min-height: 32px; min-width: 60px }
    .card { position: relative; width: 300px; padding: 12px; border: 1px solid } .card > * { margin: 0 0 8px }
    .all::after { content: ""; position: absolute; inset: 0 }
    .up { position: relative; z-index: 1 }
    .lift:hover { background: #eee }
    </style>`;

const on = async (html, run, { width = 800, height = 600, only = browsers } = {}) =>
{
    for (const browser of only)
    {
        const page = await browser.newPage({ viewport: { width, height } });

        try
        {
            await page.setContent(STYLE + html);
            await run(page, browser.browserType().name());
        }
        finally
        {
            await page.close();
        }
    }
};

const brief = (list) => list.map((f) => `${f.kind} ${f.selector}`).sort();
const card = (inner, id = '', style = '') => `<div class="card" style="${style}"><h3><a class="all" href="#pet"${id && ` id="${id}"`}>Rex</a></h3>${inner}</div>`;

/* What's wrong, then what's meant and why it's let be. */
const PAGES = {
    dead: [
        ['words over a card\'s link', card('<p class="up">Words lifted over the link of the card</p>', 'bad1')],
        ['the same, its ::before', `<style>.fore::before { content: ""; position: absolute; inset: 0 }</style><div class="card"><a class="fore" href="#p" id="bad2">Rex</a><p class="up">Words lifted over it</p></div>`],
        ['round a button over a card\'s link', card('<div class="up" style="height:60px"><button>Buy</button></div>', 'bad3')],
        ['a block with a pointer cursor and nothing to hear a press', '<div id="bad4" style="cursor:pointer;width:200px;height:60px">Open</div>'],
        ['the part of one that isn\'t its link', '<div id="bad5" style="cursor:pointer;width:200px;height:90px"><a href="#p" style="display:block;height:40px">Rex</a><p>More</p></div>'],
        ['the foot of a block that changes under the pointer', '<div id="bad6" class="lift" style="width:200px;height:120px"><a href="#p" style="display:block;height:80px">Rex</a>Foot of it</div>'],
        ['a label for nothing', '<label id="bad7" style="cursor:pointer;display:block;width:200px;height:40px">Agree</label>'],
        ['in a shadow root', '<x-card id="bad8"></x-card>', ['#bad8 >> div > a']],
        ['a card with a pointer cursor, whose link only draws a line on it', '<style>.line::after { content: ""; position: absolute; left: 0; bottom: 0; width: 100%; height: 2px; background: red }</style><div class="card" id="bad9" style="cursor:pointer"><a class="line" href="#p">Rex</a><p>Words</p></div>'],
        ['words let through', card('<p class="up" style="pointer-events:none">Words lifted over it</p>')],
        ['words under it', card('<p>Words of the card</p>')],
        ['a button on a card', card('<button class="up">Buy</button>')],
        ['a button turned off on a card', card('<button class="up" disabled>Buy</button>')],
        ['words that answer a press themselves', card('<p class="up" onclick="1">Words lifted over it</p>')],
        ['a card with a pointer cursor, all of it its link', `<div style="cursor:pointer">${card('<p>Words of the card</p>', '', 'cursor:pointer')}</div>`],
        ['a card with round corners', card('<p>Words of the card</p>', '', 'border-radius:60px;overflow:hidden;height:120px')],
        ['a link only drawn on by its ::after', '<div class="card"><a class="line" style="position:relative" href="#p">Rex</a><p>Words</p></div>'],
        ['a ::after that takes no press', '<style>.none::after { content: ""; position: absolute; inset: 0; pointer-events: none }</style><div class="card"><a class="none" href="#p">Rex</a><p>Words</p></div>'],
        ['a block that hears a press', '<div onclick="1" style="cursor:pointer;width:200px;height:60px">Open</div>'],
        ['one whose words do', '<div style="cursor:pointer;width:200px"><div onclick="1">Open</div></div>'],
        ['a label with its box', '<label style="cursor:pointer;display:block;width:200px;height:40px"><input type="checkbox"> Agree</label>'],
        ['a button\'s own cursor', '<button style="cursor:pointer">Send <b>now</b></button><button disabled style="cursor:pointer">Not now</button>'],
        ['a row that lights up', '<div class="lift" style="width:400px;height:40px"><a href="#p">Rex</a> and more</div>'],
        ['a block that takes no press', '<div style="cursor:pointer;pointer-events:none;width:200px;height:40px">Open</div>'],
        ['one that React hears for', '<div class="react" style="cursor:pointer;width:200px;height:40px">Open</div>'],
        ['a video with controls', '<div style="cursor:pointer;width:200px"><video controls width="200" height="100" style="display:block"></video></div>'],
    ],
    covered: [
        ['a button wholly under a clear layer', '<div style="position:relative"><button id="bad1">Send</button><i style="position:absolute;inset:0"></i></div>'],
        ['a third of one', '<div style="position:relative"><button id="bad2" style="width:300px;height:60px">Send</button><i style="position:absolute;left:200px;top:0;width:200px;height:60px"></i></div>'],
        ['a link laid over its card, under words', '<div class="card"><a id="bad3" href="#p" aria-label="Rex" style="position:absolute;inset:0"></a><p class="up">Words lifted over it</p></div>'],
        ['in a dialog that\'s open', '<div role="dialog" aria-modal="false" style="position:relative"><button id="bad4" data-focus>Yes</button><i style="position:absolute;inset:0"></i></div>'],
        ['a button under a menu that has only faded out', '<div style="position:relative"><button id="bad5" style="width:300px">Sort</button><div style="position:absolute;top:0;left:220px;width:200px;opacity:0"><a href="#n" style="display:block;height:32px">Name</a></div></div>'],
        ['a round button on a picture', '<div style="position:relative"><svg width="90" height="90" style="background:teal;display:block"></svg><button style="position:absolute;left:0;top:0;width:90px;height:90px;border-radius:50%">Go</button></div>'],
        ['a link over two lines', '<p style="width:200px">Many words and then <a href="#1">a link that goes on over the end of a line</a> and on</p>'],
        ['a small badge on a corner', '<div style="position:relative;width:60px"><button style="height:60px">Mail</button><i style="position:absolute;right:0;top:0;width:14px;height:14px;background:red"></i></div>'],
        ['a button under an open menu', '<div style="position:relative"><button>Sort</button><div role="menu" style="position:absolute;inset:0"><button role="menuitem">Name</button></div></div>'],
        ['a clear input over its drawing', '<div style="position:relative"><button>Pick a file</button><input type="file" aria-label="File" style="position:absolute;left:-4px;top:-4px;width:140px;height:44px;opacity:0"></div>'],
        ['a button turned off under a layer', '<div style="position:relative"><button disabled>Send</button><i style="position:absolute;inset:0"></i></div>'],
        ['a button in a link', '<a href="#a" style="display:block;width:200px"><button>Buy</button></a>'],
        ['one cut off by its box', '<div style="width:60px;height:32px;overflow:hidden"><button style="width:200px">Send</button></div><p>Words</p>'],
    ],
    stray: [
        ['a button under the link of its card', card('<button id="bad1">Buy</button>')],
        ['a button in reach of the next one\'s ::after', '<style>.wide::after { content: ""; position: absolute; inset: 0 0 0 -60px }</style><button id="bad2" style="width:120px">Save</button><button class="wide" style="position:relative">Delete</button>'],
        ['a button and the next, whose ::after ends before it', '<style>.near::after { content: ""; position: absolute; inset: 0 0 0 -3px }</style><button style="width:120px">Save</button><button class="near" style="position:relative">Delete</button>'],
        ['a clear button in a field', '<div style="position:relative;width:200px"><input aria-label="Find" style="width:200px;height:40px;box-sizing:border-box"><button style="position:absolute;right:4px;top:4px;min-width:30px">x</button></div>'],
        ['two that share an edge', '<button style="width:120px">One</button><button style="width:120px;margin-left:-50px;position:relative">Two</button>'],
        ['the same, with more room for a finger', '<style>.room::after { content: ""; position: absolute; inset: -14px }</style><div style="position:relative;width:200px"><input aria-label="Find" style="width:200px;height:40px;box-sizing:border-box"><button class="room" style="position:absolute;right:4px;top:4px;min-width:30px">x</button></div>'],
        ['a button on a card, with as much', card('<button class="up room" style="margin:20px">Buy</button>')],
    ],
};

/* What a page's own script would have done. */
const prepare = (page) => page.evaluate(() =>
{
    document.querySelector('[data-focus]')?.focus();
    document.querySelector('x-card')?.attachShadow({ mode: 'open' }).setHTMLUnsafe(`<div style="position:relative;width:200px">
        <style>a::after { content: ""; position: absolute; inset: 0 }</style><a href="#p">Rex</a><p style="position:relative">Words lifted over it</p></div>`);
    const react = document.querySelector('.react');
    if (react)
        react.__reactProps$abc = { onClick () {} };
});

for (const [kind, cases] of Object.entries(PAGES))
    test(`spots: ${kind}: each planted fault, and nothing else`, { skip: why }, async () =>
    {
        /* Higher than the window, so it scrolls. */
        await on(cases.map(([, html]) => `<section>${html}</section>`).join(''), async (page, engine) =>
        {
            await prepare(page);
            const { findings, notes } = await spots(page);
            const want = cases.flatMap(([, html, also]) => also ?? [...html.matchAll(/id="(bad\d+)"/g)].map((m) => `#${m[1]}`));
            /* Only Chromium says nothing hears a press. */
            const told = engine === 'chromium' ? findings : [...findings, ...notes.filter((n) => n.kind !== 'unseen')];
            assert.deepEqual(brief(told), want.map((w) => `${kind} ${w}`).sort(), engine);
            assert.deepEqual(notes.filter((n) => n.kind === 'unseen'), [], engine);
            assert.deepEqual(await page.evaluate(() => [scrollX, scrollY, document.activeElement.id || document.activeElement.localName]),
                [0, 0, kind === 'covered' ? 'bad4' : 'body'], engine);
        });
    });

test('spots: a finding is a sentence, with the spot and what is on top', { skip: why }, async () =>
{
    await on(`<div class="card" style="width:200px;height:200px;padding:0;border:0"><a class="all" href="#p">Rex</a>
        <p id="bio" class="up" style="position:absolute;left:0;top:100px;width:200px;height:50px;margin:0"><b>Good</b> <i>boy</i></p></div>
        <div style="position:relative"><button style="width:200px;height:60px">Send</button><i id="lid" style="position:absolute;left:100px;top:0;width:100px;height:60px"></i></div>`, async (page) =>
    {
        const { findings } = await spots(page);
        const [dead, covered] = ['dead', 'covered'].map((k) => findings.find((f) => f.kind === k));

        assert.equal(findings.length, 2);
        assert.equal(dead.name, 'Rex');
        assert.equal(dead.by, '#bio');
        assert.match(dead.detail, /^its link is stretched over div\.card, but a press on 2\d% of that does nothing: p#bio is on top, such as \d+ px across and 1[0-4]\d px down$/);
        assert.match(covered.detail, /^5\d% of it is under i#lid, which takes the press, such as 1\d\d px across and \d+ px down$/);
        /* What was said of the spot is so. */
        for (const f of findings)
            assert.equal(await page.evaluate(({ x, y }) => `#${document.elementFromPoint(x, y).closest('[id]').id}`, f.spot), f.by);
    });
});

test('spots: what might hear a press from further up is a note', { skip: why }, async () =>
{
    const block = '<div class="open" style="cursor:pointer;width:200px;height:60px">Open</div>';
    for (const [script, want] of [
        ['document.addEventListener("click", () => {})', 'note'],
        ['document.querySelector("main").addEventListener("click", () => {})', 'note'],
        ['document.querySelector(".open").addEventListener("pointerdown", () => {})', 'neither'],
        ['document.addEventListener("scroll", () => {})', 'finding'],
        /* React hears everything on its root, and says by the element what it does. */
        ['document.addEventListener("click", () => {}); document.querySelector(".open").__reactProps$abc = {}', 'finding'],
    ])
        await on(`<main>${block}</main><script>${script}</script>`, async (page) =>
        {
            const { findings, notes } = await spots(page);
            assert.deepEqual([findings.length, notes.length], { note: [0, 1], neither: [0, 0], finding: [1, 0] }[want], script);
            assert.ok(want !== 'note' || /unless a script/.test(notes[0].detail));
            assert.equal(await page.evaluate(() => Object.getOwnPropertySymbols(window).filter((s) => /shotbox/.test(s.description)).length), 0);
        }, { only: browsers.slice(0, 1) });
});

test('spots: each spot is asked clear of what stays over the page, and all is put back', { skip: why }, async () =>
{
    const bars = '<div style="position:sticky;top:0;height:90px;background:#ddd;z-index:5">Bar</div>';
    const fault = card('<p class="up">Words lifted over it</p>', 'bad1');
    const list = `<div id="list" style="height:200px;overflow:auto">${'<p><button>Row</button></p>'.repeat(20)}${fault}${'<p><button>Row</button></p>'.repeat(20)}</div>`;

    for (const [what, html, want] of [
        ['under a bar', `${bars}${'<p><button>Row</button></p>'.repeat(60)}${fault}<p style="height:900px"></p>`, ['dead #bad1']],
        ['in a scroller', `<p style="height:900px"></p>${list}`, ['dead #bad1']],
        ['one taller than the window', card('<p style="height:1500px">Long</p><p class="up">Words lifted over it</p>', 'bad1'), ['dead #bad1']],
        ['the end of the page, always under a bar', '<p style="height:900px"></p><button id="bad1">Pay</button><div style="position:fixed;left:0;right:0;bottom:0;height:90px;background:#ddd"></div>', ['covered #bad1']],
        ['under a drawer\'s backdrop', `<dialog>${fault}</dialog><div class="card">${'<button>Behind</button>'.repeat(3)}<i style="position:absolute;inset:0"></i></div>`, ['dead #bad1']],
    ])
        await on(html, async (page, engine) =>
        {
            await page.evaluate(() => { document.querySelector('dialog')?.showModal(); scrollTo(0, 505); document.querySelector('#list')?.scrollTo(0, 40); });
            const where = () => page.evaluate(() => [scrollY, document.querySelector('#list')?.scrollTop]);
            const was = await where();
            assert.deepEqual(brief((await spots(page)).findings), want, `${engine}: ${what}`);
            assert.deepEqual(await where(), was, what);
        });
});

test('spots: without scrolling, what is out of view is said and not guessed', { skip: why }, async () =>
{
    await on(`<button>Here</button><p style="height:900px"></p>${card('<p class="up">Words lifted over it</p>')}`, async (page) =>
    {
        const { findings, notes } = await spots(page, { scroll: false });
        assert.deepEqual(findings, []);
        assert.match(notes[0].detail, /^2 controls or blocks .*out of view/);
    });
});

test('spots: what is accepted, with a reason', { skip: why }, async () =>
{
    const bio = { selector: '.bio', kind: 'dead', reason: 'its words are there to select' };

    await on(card('<p class="up bio">Words lifted over it</p>'), async (page) =>
    {
        assert.deepEqual((await spots(page, { ignore: [bio] })).findings, []);
        assert.deepEqual((await spots(page, { ignore: [bio, { ...bio, kind: 'stray' }] })).findings.map((f) => f.id), ['ignore stray .bio']);
        await assert.rejects(spots(page, { ignore: [{ ...bio, reason: '' }] }), /needs a reason/);
        await assert.rejects(spots(page, { ignore: [{ ...bio, kind: 'cut' }] }), /a selector and a kind/);
    }, { only: browsers.slice(0, 1) });
});

test('spots: in a frame, given it; and from outside it is said', { skip: why }, async () =>
{
    await on('<iframe title="Map" width="400" height="300"></iframe>', async (page) =>
    {
        await page.frames()[1].setContent(STYLE + card('<p class="up">Words lifted over it</p>', 'bad1'));
        assert.deepEqual(brief((await spots(page.frames()[1])).findings), ['dead #bad1']);
        assert.match((await spots(page)).notes[0].detail, /an iframe, not looked into/);
    });
});

test('sweep: spots, by its own list and with a picture of the spot', { skip: why }, async () =>
{
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-spots-'));
    const context = await browsers[0].newContext({ baseURL: 'http://site.test' });
    const low = `<p style="height:1200px"></p>${card('<p class="up">Words lifted over it</p>', 'bad1', 'height:400px')}<p style="height:900px"></p>`;
    const site = { '/a': low, '/b': low.replace('up', 'down') };
    const bio = { selector: 'p.up', kind: 'dead', reason: 'its words are there to select' };
    const pages = [{ name: 'a', url: '/a' }, { name: 'b', url: '/b' }];
    const all = { widths: [390], kinds: ['covered'], out: dir };

    try
    {
        await context.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: STYLE + site[new URL(r.request().url()).pathname] }));
        assert.deepEqual((await sweep(context, pages, all)).faults, []);

        const { faults, text } = await sweep(context, pages, { ...all, spots: true });
        assert.deepEqual(faults.map((f) => `${f.kind} ${f.selector} ${f.pages}`), ['dead #bad1 a']);
        assert.match(text, /dead: "Rex": its link is stretched over/);
        const viewer = await browsers[0].newPage();
        const red = await viewer.evaluate(async (src) =>
        {
            const picture = Object.assign(new Image(), { src });
            await picture.decode();
            const at = new OffscreenCanvas(picture.width, picture.height).getContext('2d');
            at.drawImage(picture, 0, 0);
            const { data } = at.getImageData(0, 0, picture.width, picture.height);
            return data.filter((v, i) => i % 4 === 0 && v > 200 && data[i + 1] < 40).length;
        }, `data:image/png;base64,${(await fs.readFile(faults[0].crop)).toString('base64')}`);
        await viewer.close();
        assert.ok(red > 80, `${red} red pixels`);

        assert.deepEqual((await sweep(context, pages, { ...all, spots: true, ignore: [bio] })).faults, []);
        assert.deepEqual((await sweep(context, pages.slice(1), { ...all, spots: true, ignore: [bio] })).faults.map((f) => f.kind), ['ignore']);
        await assert.rejects(sweep(context, pages, { ...all, ignore: [bio] }), /a selector and a kind/);
    }
    finally
    {
        await context.close();
        await fs.rm(dir, { recursive: true });
    }
});
