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
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { sealed, spots, sweep } from '../node/index.mjs';
import { settle } from '../node/visit.mjs';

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
        ['in an element of the page\'s own, with no shadow root', `<x-row>${card('<p class="up">Words lifted over it</p>', 'bad10')}</x-row>`],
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
        ['a block that changes under the pointer on paper only', '<style>@media print { .paper:hover { color: red } }</style><div class="paper" style="width:200px;height:120px"><a href="#p" style="display:block;height:80px">Rex</a>Foot of it</div>'],
        ['a label with its box', '<label style="cursor:pointer;display:block;width:200px;height:40px"><input type="checkbox"> Agree</label>'],
        ['a button\'s own cursor', '<button style="cursor:pointer">Send <b>now</b></button><button disabled style="cursor:pointer">Not now</button>'],
        ['a row that lights up', '<div class="lift" style="width:400px;height:40px"><a href="#p">Rex</a> and more</div>'],
        ['a block that takes no press', '<div style="cursor:pointer;pointer-events:none;width:200px;height:40px">Open</div>'],
        ['a block turned off', '<div aria-disabled="true" style="cursor:pointer;width:200px;height:40px">Open</div>'],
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
        ['a button something drifts over, and one that drifts', '<style>@keyframes drift { to { transform: translateX(9px) } }</style><div style="position:relative"><button>Save</button><i style="position:absolute;inset:0;animation:drift 9s infinite"></i></div><div style="position:relative"><button style="animation:drift 9s infinite">Send</button><i style="position:absolute;inset:0"></i></div>'],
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
            assert.deepEqual(notes.filter((n) => n.kind === 'unseen').map((n) => n.detail.replace(/^\d+ of \d+/, 'N')), kind === 'covered'
                ? ['N controls and blocks weren\'t wholly asked about: 1 not drawn, by opacity or visibility; 2 cut off, or under something open or moving; 1 never still'] : [], engine);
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
    ])
        await on(`<main>${block}</main><script>${script}</script>`, async (page) =>
        {
            const { findings, notes } = await spots(page);
            assert.deepEqual([findings.length, notes.length], { note: [0, 1], neither: [0, 0], finding: [1, 0] }[want], script);
            assert.ok(want !== 'note' || /unless something/.test(notes[0].detail));
            assert.equal(await page.evaluate(() => Object.getOwnPropertySymbols(window).filter((s) => /shotbox/.test(s.description)).length), 0);
        }, { only: browsers.slice(0, 1) });
});

const STACK = '<p class="up">Words lifted over it</p>';
const LID = '<i style="position:absolute;inset:0"></i>';
const ROWS = '<p><button>Row</button></p>';
const LIST = `<div id="list" style="height:200px;overflow:auto">${ROWS.repeat(20)}${card(STACK, 'bad1')}${ROWS.repeat(20)}</div>`;
const WIDE = `<div id="list" style="width:300px;overflow:auto"><div style="display:flex;justify-content:space-between;width:2000px"><button>Near</button><div style="position:relative"><button id="bad1">Far</button>${LID}</div></div></div>`;
const SCROLLED = [
    ['under a bar', `<div style="position:sticky;top:0;height:90px;background:#ddd;z-index:5">Bar</div>${ROWS.repeat(60)}${card(STACK, 'bad1')}<p style="height:900px"></p>`, ['dead #bad1']],
    ['in a scroller', `<p style="height:900px"></p>${LIST}`, ['dead #bad1']],
    ['far to the side of one', WIDE, ['covered #bad1']],
    ['one taller than the window', card(`<p style="height:1500px">Long</p>${STACK}`, 'bad1'), ['dead #bad1']],
    ['the end of the page, always under a bar', '<p style="height:900px"></p><button id="bad1">Pay</button><div style="position:fixed;left:0;right:0;bottom:0;height:90px;background:#ddd"></div>', ['covered #bad1']],
    ['beside a dialog that says the page waits for it', '<div role="dialog" aria-modal="true" style="position:fixed;right:0;top:0;width:200px;height:200px;background:#ddd"><button>OK</button></div><div style="cursor:pointer;width:200px;height:200px">Open</div>', []],
    ['under a drawer\'s backdrop', `<dialog>${card(STACK, 'bad1')}</dialog><div class="card">${'<button>Behind</button>'.repeat(3)}${LID}</div>`, ['dead #bad1']],
    ['cards that show once they are scrolled to', `<style>.late { opacity: 0 } .late.in { opacity: 1 }</style>${ROWS.repeat(20)}<div class="late">${card(STACK, 'bad1')}</div><p style="height:900px"></p>
        <script>new IntersectionObserver((all) => all.forEach((e) => e.isIntersecting && e.target.classList.add('in'))).observe(document.querySelector('.late'))</script>`, ['dead #bad1']],
    ['the same, by visibility', `<style>.late { visibility: hidden } .late.in { visibility: visible }</style>${ROWS.repeat(20)}<div class="late">${card(STACK, 'bad1')}</div><p style="height:900px"></p>
        <script>new IntersectionObserver((all) => all.forEach((e) => e.isIntersecting && e.target.classList.add('in'))).observe(document.querySelector('.late'))</script>`, ['dead #bad1']],
    ['in view all along, but shown only by a scroll', `<p style="height:560px"></p><div id="late" style="visibility:hidden">${card(STACK, 'bad1')}</div><p style="height:2000px"></p>
        <script>addEventListener('scroll', () => { if (scrollY !== 505) document.querySelector('#late').style.visibility = ''; })</script>`, ['dead #bad1']],
    ...['display:none', 'visibility:hidden', 'pointer-events:none'].map((how) => [`under a message that goes by ${how}`, `<div style="position:relative"><button>Send</button><i id="lid" style="position:absolute;inset:0"></i></div><p style="height:2000px"></p><button>Foot</button>
        <script>addEventListener('scroll', () => { if (scrollY > 700) document.querySelector('#lid').style.cssText += ';${how}'; })</script>`, []]),
    ['under a message that goes', `<div style="position:relative"><button>Send</button><i id="lid" style="position:absolute;inset:0"></i></div><p style="height:2000px"></p><button>Foot</button>
        <script>addEventListener('scroll', () => scrollY > 700 && document.querySelector('#lid')?.remove())</script>`, []],
];
const ready = (page) => page.evaluate(() =>
{
    document.querySelector('dialog')?.showModal();
    scrollTo(0, 505);
    document.querySelector('#list')?.scrollTo(40, 40);
});
const where = (page) => page.evaluate(() => [scrollY, document.querySelector('#list')?.scrollTop, document.querySelector('#list')?.scrollLeft]);

/* The page, with `turn' called before each look at it, by its number. */
const watched = (page, turn) =>
{
    let looks = 0;
    return new Proxy(page, { get (of, k)
    {
        if (k === 'evaluate')
            return async (f, a) => { if (a?.state) turn(++looks); return of.evaluate(f, a); };
        return typeof of[k] === 'function' ? of[k].bind(of) : of[k];
    } });
};

test('spots: each spot is asked clear of what stays over the page, and all is put back', { skip: why }, async () =>
{
    for (const [what, html, want] of SCROLLED)
        await on(html, async (page, engine) =>
        {
            await ready(page);
            const was = await where(page);
            assert.deepEqual(brief((await spots(page)).findings), want, `${engine}: ${what}`);
            assert.deepEqual(await where(page), was, what);
        });
});

test('spots: all is put back after an error too', { skip: why }, async () =>
{
    await on(WIDE + ROWS.repeat(40), async (page) =>
    {
        await ready(page);
        const was = await where(page);
        let moved = false;
        await assert.rejects(spots(watched(page, (n) => { if (n === 4) { moved = true; throw new Error('gone wrong'); } })), /gone wrong/);
        assert.ok(moved);
        assert.deepEqual(await where(page), was);
    });
});

test('spots: each control and block is fine, found, or said not to have been asked about', { skip: why }, async (t) =>
{
    let clock = 0;
    const pages = [...Object.entries(PAGES).map(([kind, cases]) => [kind, cases.map(([, html]) => `<section>${html}</section>`).join('')]), ...SCROLLED,
        ['hidden as it scrolls', `<div id="bar">${card(STACK, 'bad1')}</div>${ROWS.repeat(40)}<script>addEventListener('scroll', () => { if (scrollY > 700) document.querySelector('#bar').style.display = 'none'; })</script>`],
        ['never shown', `<div style="opacity:0">${card(STACK, 'bad1')}</div>`],
        ['hidden till scrolled to', `<div id="late" style="visibility:hidden">${card(STACK, 'bad1')}</div>${ROWS.repeat(40)}`],
        ['cut off by a panel', '<div style="height:20px;overflow:hidden"><button style="margin-top:40px">Go</button></div>']];

    for (const [what, html] of pages)
    {
        let all = null;
        /* Stopped after each look there is, then not at all, then with none. */
        for (let last = 1, more = true; more !== null; last++)
            await on(html, async (page) =>
            {
                await prepare(page);
                await ready(page);
                const there = await page.evaluate(() => [...document.querySelectorAll('a[href], button:enabled')].filter((e) => e.checkVisibility()).length);
                let looks = 0;
                clock = 0;
                const how = more ? { limit: last - 0.5 } : { scroll: false };
                const mock = t.mock.method(Date, 'now', () => clock);
                const got = await spots(watched(page, (n) => { looks = n; clock = n; }), { ...how, ignore: [{ selector: '.nowhere', kind: 'stray', reason: 'to see it told' }] }).finally(() => mock.mock.restore());
                const { all: count, fine, found, unasked } = got.counts, at = `${what}, ${JSON.stringify(how)}`;
                const said = got.notes.find((n) => / controls and blocks weren't wholly asked about/.test(n.detail))?.detail;

                assert.equal(fine + found + unasked, count, at);
                if (!/dialog|backdrop/.test(what))
                    assert.ok(count >= there, `${at}: ${count} of ${there}`);
                assert.equal(Boolean(said), !got.whole, at);
                if (said)
                    assert.ok(said.startsWith(`${unasked} of ${count} `), at);
                /* An ignore with no use is a finding only where all was asked. */
                assert.equal(got.findings.some((f) => f.kind === 'ignore'), got.whole, at);
                all ??= new Set();
                got.findings.filter((f) => f.kind !== 'ignore').forEach((f) => all.add(f.id));
                if (got.whole)
                    for (const id of all)
                        assert.ok(got.findings.some((f) => f.id === id), `${at}: ${id}`);
                more = !more ? null : looks > last && last < 40;
            }, { only: browsers.slice(0, 1) });
    }
});

test('spots: what was asked only in part is neither fine nor judged by that part', { skip: why }, async () =>
{
    const line = '<style>.line::after { content: ""; position: absolute; left: 0; bottom: 0; width: 100%; height: 2px }</style>';
    for (const [html, cut, counts, full] of [
        ['<div style="position:relative"><button id="bad1" style="width:200px;height:900px">Send</button><i style="position:absolute;left:0;top:0;width:200px;height:100px"></i></div>',
            ['covered #bad1'], { all: 1, fine: 0, found: 1, unasked: 0 }, ['covered #bad1']],
        ['<div class="lift" style="width:200px;height:1400px"><a href="#p" style="display:block;height:500px">Rex</a>Foot of it</div>',
            [], { all: 2, fine: 1, found: 0, unasked: 1 }, []],
        [`${line}<div id="bad1" style="cursor:pointer;width:300px;height:100px"><div class="card" style="height:1400px"><a class="line" href="#p">Rex</a><p>Words</p></div></div>`,
            [], { all: 3, fine: 1, found: 0, unasked: 2 }, ['dead #bad1']],
    ])
        await on(html, async (page) =>
        {
            const got = await spots(page, { scroll: false });
            assert.deepEqual([brief(got.findings), got.counts, got.whole], [cut, counts, false]);
            assert.equal(got.notes.some((n) => /1 more, with a finding, only in part/.test(n.detail)), counts.found > 0);
            assert.deepEqual(brief((await spots(page)).findings), full);
        }, { only: browsers.slice(0, 1) });
});

test('spots: a heart on a card, by a listener on the document or on a shadow root', { skip: why }, async () =>
{
    const heart = card('<b class="up heart" style="display:block;width:40px;height:40px">Like</b>');
    const block = (inner) => `<div style="cursor:pointer;width:200px;height:60px">${inner}</div>`;
    for (const [html, script, want] of [[heart, 'document.addEventListener("click", () => {})', [0, 1]], [heart, 'document.querySelector(".heart").addEventListener("click", () => {})', [0, 0]], [heart, '', [1, 0]],
        ['<x-a></x-a>', `document.querySelector('x-a').attachShadow({ mode: 'open' }).innerHTML = '${block('Open')}'; document.querySelector('x-a').shadowRoot.addEventListener('click', () => {})`, [0, 1]],
        ['<x-a></x-a>', `document.querySelector('x-a').attachShadow({ mode: 'open' }).innerHTML = '${block('Open')}'; document.querySelector('x-a').shadowRoot.firstChild.addEventListener('click', () => {})`, [0, 0]]])
        await on(`${html}<script>${script}</script>`, async (page) =>
        {
            const { findings, notes } = await spots(page);
            assert.deepEqual([findings.length, notes.length], want, script);
        }, { only: browsers.slice(0, 1) });
});

test('spots: with React, what hears a press, and what only looks as if it did', { skip: why }, async () =>
{
    const { resolve } = createRequire(import.meta.url), files = ['react', 'react-dom'].map((n) => path.join(path.dirname(resolve(`${n}/package.json`)), `umd/${n}.production.min.js`));
    const block = { className: 'open', style: { cursor: 'pointer', width: 200, height: 60 } };

    for (const [what, onRow, onBlock, want] of [['itself', false, 'onPointerDown', [0, 0]], ['itself, a finger', false, 'onTouchStart', [0, 0]], ['itself, twice', false, 'onDoubleClick', [0, 0]],
        ['what it is in', true, null, [0, 1]], ['nothing', false, null, [1, 0]], ['nothing, in a portal', false, null, [1, 0]]])
        await on('<main></main><aside></aside>', async (page) =>
        {
            for (const f of files)
                await page.addScriptTag({ path: f });
            await page.evaluate(([block, onRow, onBlock, portal]) =>
            {
                const { React, ReactDOM } = window, press = () => { window.pressed = true; };
                ReactDOM.createRoot(document.querySelector('main')).render(React.createElement('section', { onClick: onRow ? press : undefined },
                    ((e) => portal ? ReactDOM.createPortal(e, document.querySelector('aside')) : e)(React.createElement('div', { ...block, ...(onBlock && { [onBlock]: press }) }, 'Open'))));
            }, [block, onRow, onBlock, /portal/.test(what)]);
            await page.waitForSelector('.open');
            const { findings, notes } = await spots(page);
            assert.deepEqual([findings.length, notes.length], want, what);
            await page.locator('.open').dblclick();
            await page.dispatchEvent('.open', 'touchstart');
            assert.equal(await page.evaluate(() => Boolean(window.pressed)), Boolean(onRow || onBlock));
        }, { only: browsers.slice(0, 1) });
});

test('spots: with React, a listener on the document is no excuse for what lies on a card', { skip: why }, async () =>
{
    await on(`${card(STACK, 'bad1')}<script>document.addEventListener('click', () => {}); document.querySelector('.up').__reactProps$abc = {}</script>`, async (page) =>
    {
        const { findings } = await spots(page);
        assert.deepEqual(brief(findings), ['dead #bad1']);
        assert.match(findings[0].detail, /; only the document hears presses here$/);
    }, { only: browsers.slice(0, 1) });
});

test('spots: what is in a closed shadow root is a note', { skip: why }, async () =>
{
    const block = (tag) => `<${tag} class="host" style="display:block;cursor:pointer;width:200px;height:60px"></${tag}>`;
    await on(`${block('x-buy')}${block('div')}${card('<x-buy class="host up" style="display:block"></x-buy>')}`, async (page, engine) =>
    {
        await page.evaluate(() => document.querySelectorAll('.host').forEach((e) =>
            e.attachShadow({ mode: 'closed' }).setHTMLUnsafe('<button style="width:200px;height:60px">Buy</button>')));
        const { findings, notes } = await spots(page), said = notes.filter((n) => n.kind === 'unseen').map((n) => n.detail);
        assert.deepEqual([findings, notes.length - said.length], [[], 3], engine);
        /* The rest can't tell that there is one. */
        assert.deepEqual(said, engine === 'chromium' ? Array(3).fill('a closed shadow root, not looked into') : []);
    });
});

test('spots: what comes as it scrolls doesn\'t keep it from the rest', { skip: why }, async () =>
{
    const rows = (js) => `<div id="list"></div><script>const list = document.querySelector('#list'); let n = 0;
        const row = (at) => { const p = document.createElement('p'); p.style.cssText = 'margin:0;height:50px;' + at; p.innerHTML = '<button>Row</button>'; n++; return p; }; ${js}</script>`;
    const fault = '<div style="position:relative"><button id="bad1">Send</button><i style="position:absolute;inset:0"></i></div>';

    /* Rows are drawn only where the window is. */
    await on(`${rows(`list.style.cssText = 'position:relative;height:3000000px';
        const draw = () => { const from = Math.floor(Math.max(0, scrollY) / 50); list.replaceChildren(...Array.from({ length: 14 }, (_, k) => row('position:absolute;top:' + (from + k) * 50 + 'px'))); };
        draw(); addEventListener('scroll', draw);`)}${fault}`, async (page, engine) =>
    {
        const { findings, notes } = await spots(page);
        assert.deepEqual(brief(findings), ['covered #bad1'], engine);
        assert.match(notes[0].detail, /\d+ gone as it scrolled/);
    });

    await on('<p style="height:900px"></p><button>Go</button><script>addEventListener("scroll", () => document.querySelector("button").remove())</script>', async (page) =>
        assert.match((await spots(page)).notes[0]?.detail, /^1 of 1 .*: 1 gone as it scrolled$/));

    /* More are added as its end nears. */
    await on(`${rows(`const more = () => { for (let k = 0; k < 20; k++) list.append(row('')); }; more();
        new IntersectionObserver(([e]) => e.isIntersecting && more(), { rootMargin: '200px' }).observe(document.body.appendChild(document.createElement('hr')));`)}
        <footer>${'<p><button>Foot</button></p>'.repeat(20)}</footer>`, async (page, engine) =>
    {
        const { findings, notes } = await spots(page);
        assert.deepEqual(findings, [], engine);
        assert.match(notes[0].detail, /the page grew as it scrolled, and wasn't followed/);
        assert.ok(await page.evaluate(() => n) <= 160, engine);
    });
});

test('spots: what never ends, or never comes in view, isn\'t waited for', { skip: why }, async () =>
{
    await on(`<style>@keyframes go { to { opacity: .5 } } @supports (animation-timeline: scroll()) { .bar { animation: go linear; animation-timeline: scroll() } }</style>
        <i class="bar" style="position:fixed;top:0;height:3px;width:100%"></i><b style="animation:go 1s paused">Paused</b>
        ${'<a href="#off" style="position:absolute;left:-900px;top:0;width:600px;height:500px">Off</a>'.repeat(30)}
        ${'<p style="height:300px"><button>Row</button></p>'.repeat(20)}`, async (page, engine) =>
    {
        await page.evaluate(() => { window.moves = 0; addEventListener('scroll', () => { window.moves++; }); });
        const start = Date.now(), { notes } = await spots(page);
        assert.ok(Date.now() - start < 2500, `${engine}: ${Date.now() - start} ms`);
        assert.match(notes[0].detail, /^30 of 50 .*: 30 out of view/);
        assert.ok(await page.evaluate(() => window.moves) < 120, engine);
    });
});

test('settle: what a timeline of the page\'s own moves is waited for', { skip: why }, async () =>
{
    await on('<b>Moves</b>', async (page, engine) =>
    {
        await page.evaluate(() => { window.moves = new Animation(new KeyframeEffect(document.querySelector('b'), { opacity: [0, 1] }, 500), new DocumentTimeline()); window.moves.play(); });
        assert.equal(await page.evaluate(() => window.moves.playState), 'running', engine);
        await settle(page);
        assert.equal(await page.evaluate(() => window.moves.playState), 'finished', engine);
    });
});

test('spots: a panel that stays in the middle is gone round, if there is room', { skip: why }, async () =>
{
    for (const [top, want] of [[200, []], [40, [/^1 of 1 .*never clear/]]])
        await on(`<p style="height:900px"></p><button>Pay</button><p style="height:900px"></p>
            <div style="position:fixed;left:0;right:0;top:${top}px;bottom:${top}px;background:#ddd"></div>`, async (page, engine) =>
        {
            const { findings, notes } = await spots(page);
            assert.deepEqual(findings, [], engine);
            assert.equal(notes.length, want.length, engine);
            want.forEach((w, n) => assert.match(notes[n].detail, w));
            assert.ok(!notes.some((n) => /limit/.test(n.detail)), engine);
        });
});

test('spots: at its limit it stops, and says what is left', { skip: why }, async () =>
{
    await on('<p style="height:900px"><button>Row</button></p>'.repeat(9), async (page) =>
    {
        const { findings, notes } = await spots(page, { limit: 1 });
        assert.deepEqual(findings, []);
        assert.match(notes[0].detail, /^[78] of 9 .*; stopped at the limit of 0\.001 s$/);
        await assert.rejects(spots(page, { limit: 0 }), /limit is a time/);
    }, { only: browsers.slice(0, 1) });
});

test('spots: a control with no name is said by what and where it is', { skip: why }, async () =>
{
    await on('<div style="position:relative"><button>Buy</button></div><style>.reach::after { content: ""; position: absolute; inset: -300px }</style><button class="reach" style="position:absolute;left:300px;top:40px"></button>', async (page) =>
    {
        const { findings: [{ detail }] } = await spots(page);
        assert.match(detail, /^a press on all of it works button\.reach, which has no name, at 300, 40 instead, such as/);
    });
});

test('spots: without scrolling, what is out of view is said and not guessed', { skip: why }, async () =>
{
    await on(`<button>Here</button><p style="height:900px"></p>${card('<p class="up">Words lifted over it</p>')}`, async (page) =>
    {
        const { findings, notes } = await spots(page, { scroll: false });
        assert.deepEqual(findings, []);
        assert.match(notes[0].detail, /^2 of 3 controls and blocks weren't wholly asked about: 2 out of view/);
    });
});

test('spots: what is accepted, with a reason', { skip: why }, async () =>
{
    const bio = { selector: '.bio', kind: 'dead', reason: 'its words are there to select' };

    await on(`${card('<p class="up bio">Words lifted over it</p>')}<p style="height:900px"></p><button>Foot</button>`, async (page) =>
    {
        await page.evaluate(() => { window.moves = 0; addEventListener('scroll', () => { window.moves++; }); });
        await assert.rejects(spots(page, { ignore: [{ ...bio, selector: '.a >>> .b' }] }), /not a valid selector/);
        assert.equal(await page.evaluate(() => window.moves), 0);
        assert.deepEqual((await spots(page, { ignore: [bio] })).findings, []);
        assert.deepEqual((await spots(page, { ignore: [bio, { ...bio, kind: 'stray' }] })).findings.map((f) => f.id), ['ignore stray .bio']);
        await assert.rejects(spots(page, { ignore: [{ ...bio, reason: '' }] }), /needs a reason/);
        await assert.rejects(spots(page, { ignore: [{ ...bio, kind: 'cut' }] }), /a selector and a kind/);
        assert.equal(await page.evaluate(() => Symbol.for('shotbox: heard') in window), false);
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

/* A ring's pixels in a picture. */
const count = async (file) =>
{
    const viewer = await browsers[0].newPage();
    try
    {
        return await viewer.evaluate(async (src) =>
        {
            const picture = Object.assign(new Image(), { src });
            await picture.decode();
            const at = new OffscreenCanvas(picture.width, picture.height).getContext('2d');
            at.drawImage(picture, 0, 0);
            const { data } = at.getImageData(0, 0, picture.width, picture.height);
            return data.filter((v, i) => i % 4 === 0 && v > 200 && data[i + 1] < 40).length;
        }, `data:image/png;base64,${(await fs.readFile(file)).toString('base64')}`);
    }
    finally
    {
        await viewer.close();
    }
};

test('sweep: spots, by its own list and with a picture of the spot', { skip: why }, async () =>
{
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-spots-'));
    const context = await browsers[0].newContext({ baseURL: 'http://site.test' });
    const low = `<p style="height:1200px"></p>${card('<p class="up">Words lifted over it</p>', 'bad1', 'height:400px')}<p style="height:900px"></p>`;
    const site = { '/a': low, '/b': low.replace('up', 'down'),
        '/long': `<style>@media (min-width: 800px) { .more { display: none } }</style>${ROWS.repeat(30)}<div class="more">${ROWS.repeat(30)}</div>`,
        '/c': card('<p class="up" style="margin:0">Words lifted over it</p><p id="too" class="up">And more</p>') + card('<p style="height:1500px">Long</p><p class="up">Words lifted over it</p>') };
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
        assert.match(text, /\nall controls and blocks were asked about at every spot; those hidden/);
        const red = await count(faults[0].crop);
        assert.ok(red > 80, `${red} red pixels`);

        /* What wasn't asked isn't taken for all well. */
        const closes = { ...pages[0], open: (page) => page.evaluate(() => addEventListener('scroll', () => document.body.replaceChildren())) };
        const opened = await sweep(context, [closes], { ...all, spots: true });
        assert.deepEqual(opened.faults, []);
        assert.match(opened.text, /1 it can't tell.*\n.*2 of 2 controls and blocks weren't wholly asked about: 2 out of view/);
        assert.match((await sweep(context, pages, { ...all, spots: { limit: 1 } })).text, /stopped at the limit/);

        /* Nor told gone, dropped from the list, or taken for an ignore with no use. */
        const known = path.join(dir, 'known.json'), list = { ...all, known }, short = { ...list, spots: { limit: 0.001 } };
        await sweep(context, pages, { ...list, spots: true, save: true });
        const saved = JSON.parse(await fs.readFile(known, 'utf8'));
        assert.equal(saved.length, 1);
        for (const options of [short, list])
        {
            const { gone, kept, text: said, whole } = await sweep(context, pages, options);
            assert.deepEqual([gone, kept, whole], [[], saved, options.spots ? false : null]);
            assert.ok(said.includes(`1 known kept, as they weren't asked about or can't be told now:\n  ${saved[0]}`));
        }
        await sweep(context, pages, { ...short, save: true });
        assert.deepEqual(JSON.parse(await fs.readFile(known, 'utf8')), saved);
        /* Nor what it stopped too soon to see at all. */
        const unseen = ['a: spots dead #later p.up'];
        await fs.writeFile(known, JSON.stringify(unseen));
        assert.deepEqual((await sweep(context, pages, short)).kept, unseen);
        await fs.writeFile(known, JSON.stringify(saved));
        assert.deepEqual((await sweep(context, pages, { ...short, ignore: [bio] })).faults, []);
        site['/a'] = `${low}<script>document.addEventListener('click', () => {})</script>`;
        assert.deepEqual((await sweep(context, pages, { ...list, spots: true })).gone, []);
        site['/a'] = site['/b'];
        assert.deepEqual((await sweep(context, pages, { ...list, spots: true })).gone, saved);
        /* One control that's never in view keeps its own, not the page's others. */
        const skip = '<a id="skip" href="#a" style="position:absolute;left:-900px">Skip</a>';
        site['/a'] = skip + site['/b'];
        const others = ['a: spots covered #skip #x', 'a: spots covered #skipped #x', 'a: spots covered #skip > b #x'];
        await fs.writeFile(known, JSON.stringify([...saved, ...others]));
        const some = await sweep(context, pages, { ...list, spots: true });
        assert.deepEqual([some.gone, some.kept, some.whole], [[...saved, ...others.slice(1)], [others[0]], false]);
        await sweep(context, pages, { ...list, spots: true, save: true });
        site['/a'] = skip + low;
        assert.deepEqual((await sweep(context, pages, { ...list, spots: true })).fresh.map((f) => f.kind), ['dead']);
        site['/a'] = low;

        /* What spots() alone finds covered isn't gone for a sweep without it; what layout() finds too is one fault, and is. */
        const lid = (by) => `<div style="position:relative"><button id="bad1" style="width:300px;height:60px">Send</button><i style="position:absolute;left:${by}px;top:0;width:300px;height:60px"></i></div>`;
        for (const [by, want] of [[230, { gone: 0, kept: 1 }], [0, { gone: 1, kept: 0 }]])
        {
            site['/a'] = lid(by);
            const { faults: found, whole } = await sweep(context, pages, { ...list, spots: true, save: true });
            assert.deepEqual([found.map((f) => `${f.kind} ${f.keys.length}`), whole], [['covered 1'], true]);
            assert.match(found[0].detail, /such as/);
            site['/a'] = site['/b'];
            const { gone, kept } = await sweep(context, pages, list);
            assert.deepEqual({ gone: gone.length, kept: kept.length }, want, `${by}`);
        }
        /* It's the same fault whichever of them finds it. */
        const told = async (by, options) => { site['/a'] = lid(by); const { fresh, gone, kept } = await sweep(context, pages, { ...list, ...options }); return [fresh, gone, kept].map((l) => l.length); };
        for (const [was, now, pressed] of [[230, 0, true], [230, 0, false], [0, 230, true]])
        {
            await told(was, { spots: true, save: true });
            assert.deepEqual(await told(now, { spots: pressed }), [0, 0, 0], `${was} to ${now}, ${pressed}`);
        }
        /* Nor lost by a save in between, when layout() sees it too. */
        await told(230, { spots: true, save: true });
        await told(0, { save: true });
        assert.deepEqual(await told(230), [0, 0, 1]);
        site['/a'] = low;

        /* Two of one title each say their own. */
        const apart = await sweep(context, [closes, { name: 'long', url: '/long' }], { ...all, spots: { limit: 0.001 } });
        assert.equal(apart.notes.length, 2);
        assert.match(apart.text, /of 2 controls.*[^]*of 60 controls/);
        const widths = await sweep(context, [{ name: 'long', url: '/long' }], { ...all, widths: [390, 1000], spots: { limit: 0.001 } });
        assert.deepEqual(widths.notes.map((n) => [/of (\d+) controls/.exec(n.detail)[1], n.where]), [['60', '390 px'], ['30', '1000 px']]);

        /* Near each other, each has its own ring; and one is far from its link's words. */
        const two = await sweep(context, [{ name: 'c', url: '/c' }], { ...all, spots: true });
        assert.equal(two.faults.length, 3);
        for (const f of two.faults)
            assert.ok(Math.abs(await count(f.crop) - red) < red / 3, `${await count(f.crop)} red pixels, not ${red}`);

        /* And one far along, or down, in a scroller of its own. */
        for (const [size, words] of [['width:1000px', 'margin-left:680px;width:100px'], ['height:900px', 'top:600px;width:100px']])
        {
            site['/c'] = `<div style="width:300px;height:300px;overflow:auto">${card(`<p class="up" style="${words}">Words lifted over it</p>`, 'bad1', size)}</div>`;
            const { faults: [f] } = await sweep(context, [{ name: 'c', url: '/c' }], { ...all, spots: true });
            assert.ok(f.crop && Math.abs(await count(f.crop) - red) < red / 3, `${size}: ${f.crop && await count(f.crop)} red pixels, not ${red}`);
        }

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
