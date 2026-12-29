/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * taps(), in Playwright's Chromium: a small page for each thing that can
 * become of a tap. Without Chromium they skip, saying so.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { after, before, test } from 'node:test';

import { sealed, taps } from '../node/index.mjs';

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

let seal, browser, server, body = '';

/* A shop: a press on a row's button sends /buy/ROW and marks the row sold.
   `during' is what a page does by itself while the finger is down. */
const HEAD = `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>t</title>
    <style>body { margin: 0; font: 16px sans-serif } ul { margin: 0; padding: 0 } li { height: 60px; list-style: none }
    button { width: 200px; height: 50px } .over { position: fixed; inset: 0 0 auto; height: 300px; background: #ccc }</style>
    <script>
    const $ = (s) => document.querySelector(s);
    const send = (id) => fetch('/buy/' + id, { method: 'POST' });
    const sold = (id) => { $('#' + id).insertAdjacentHTML('beforeend', '<b class="sold">Sold</b>'); };
    let buy = (id) => send(id).then(() => sold(id));
    const during = (f, ms = 20) => addEventListener('pointerdown', () => setTimeout(f, ms));
    const rows = (...ids) => ids.map((id) => '<li id="' + id + '"><button onclick="buy(this.parentNode.id)">Buy now!</button></li>').join('');
    </script>`;

before(async () =>
{
    if (why)
        return;
    seal = await sealed();
    browser = await chromium.launch({ env: seal.env });
    server = http.createServer((req, res) =>
    {
        if (req.url === '/buy/empty')
            return res.writeHead(204).end();
        const to = { '/buy/tobad': '/buy/bad', '/buy/tologin': '/login' }[req.url];
        const { pathname } = new URL(req.url, 'http://site.test');
        if (pathname === '/buy/hang')
            return;
        if (to)
            return res.writeHead(303, { location: to }).end();
        if (pathname === '/buy/drip' && !req.headers['x-for'])
        {
            res.writeHead(200).write('o');
            return setTimeout(() => res.end('k'), 1500);
        }
        if (pathname === '/buy/slow')
            return setTimeout(() => res.end('ok'), 200);
        if (pathname === '/buy/cut')
        {
            res.writeHead(200, { 'content-length': 100 }).write('half');
            return setTimeout(() => res.destroy(), 100);
        }
        if (req.url === '/buy/badslow')
            return setTimeout(() => res.writeHead(500).end(), 500);
        if (req.url === '/worker.js')
            return res.writeHead(200, { 'content-type': 'text/javascript' }).end(`
                addEventListener('install', () => skipWaiting());
                addEventListener('activate', (e) => e.waitUntil(clients.claim()));
                addEventListener('fetch', (e) => { if (e.request.method === 'POST') e.respondWith(new Response('ok')); });`);
        const bad = req.url.startsWith('/buy/bad');
        res.writeHead(bad ? 500 : 200, { 'content-type': 'text/html' });
        res.end(req.method === 'POST' ? 'ok' : req.url === '/next' ? `${HEAD}<h1>Next</h1>` : HEAD + body);
    });
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
});

after(async () =>
{
    await browser?.close();
    await seal?.close();
    server?.closeAllConnections();
    server?.close();
});

const on = async (html, run, options = {}) =>
{
    const context = await browser.newContext({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true,
                                               baseURL: `http://127.0.0.1:${server?.address().port}`, ...options });
    try
    {
        const page = await context.newPage();
        body = html;
        await page.goto('/');
        return await run(page);
    }
    finally
    {
        await context.close();
    }
};

const QUICK = { count: 1, press: [60, 80], pace: [150, 200], reach: [60, 80], wait: 1000 };
const KEY = { key: (el) => el.closest('li').id };
const REQUEST = { request: (req, tap) => req.url().endsWith(`/buy/${tap.key}`) };
const ANSWERED = { answered: (tap) => `#${tap.key} .sold` };
const ALL = { ...KEY, ...REQUEST, ...ANSWERED };
const shop = (...ids) => `<ul></ul><script>$('ul').innerHTML = rows(${ids.map((i) => `'${i}'`)})</script>`;

const tapped = (html, options = {}) => on(html, (page) => taps(page, { target: 'button', ...QUICK, ...html.includes('during(') ? HELD : {}, ...ALL, ...options }));
const outcomes = (r) => r.taps.map((t) => t.outcome);
/* Long enough for `during': Chromium holds a page's timers back as a finger
   comes down. */
const HELD = { press: 200 };
/* What the page does between the look and the finger. */
const meanwhile = (page, f) => ({ answered: (tap) => { setTimeout(() => page.evaluate(f), 20); return `#${tap.key} .sold`; } });

test('taps: a tap that did nothing is never fine, whatever was given to tell by', { skip: why }, async () =>
{
    const dead = '<li id="a"><button onclick="fetch(\'/seen\')">Buy now!</button></li>';

    for (const [what, options, outcome] of [
        ['a request and an answer', ALL, 'ignored'],
        ['a request', { ...KEY, ...REQUEST }, 'ignored'],
        ['an answer', { ...KEY, ...ANSWERED }, 'ignored'],
        ['nothing', {}, 'unclear'],
        ['an answer that was there before', { answered: () => 'button' }, 'unclear'],
        ['the absence of what never was', { answered: () => ({ gone: '.spinner', still: 'button' }) }, 'unclear'],
    ])
    {
        const r = await on(dead, (page) => taps(page, { target: 'button', ...QUICK, ...options }));
        assert.deepEqual(outcomes(r), [outcome], what);
        assert.equal(r.taps[0].click.hit, 'target', `${what}: a click did arrive`);
        assert.equal(r.wrong.length, 1, what);
    }
});

test('taps: a page that sends by itself lends a dead button nothing', { skip: why }, async () =>
{
    const beat = '<li id="a"><button>Buy now!</button></li><script>setInterval(() => send(\'beat\'), 100)</script>';
    const any = { request: (req) => req.method() === 'POST' };

    const loose = await tapped(beat, { ...any, answered: undefined });
    assert.deepEqual(outcomes(loose), ['unclear'], loose.text);
    assert.match(loose.taps[0].why, /a request left, but/);
    assert.deepEqual(outcomes(await tapped(beat)), ['ignored']);
});

test('taps: answered: what was sent, when, and when the page showed it', { skip: why }, async () =>
{
    const r = await tapped(shop('a', 'b', 'c'), { target: 'li:not(:has(.sold)) button', count: 3, pace: 400 });

    assert.deepEqual(outcomes(r), ['answered', 'answered', 'answered'], r.text);
    assert.deepEqual(r.taps.map((t) => t.target.key), ['a', 'b', 'c']);
    assert.deepEqual(r.wrong, []);
    const [{ requests: [sent], down, up, click, target, answeredMs }] = r.taps;
    assert.equal(target.name, 'Buy now!');
    assert.equal(target.selector, '#a > button');
    assert.deepEqual([sent.method, new URL(sent.url).pathname, sent.status], ['POST', '/buy/a', 200]);
    assert.ok(sent.afterMs >= 0 && sent.afterMs < 500 && answeredMs >= sent.afterMs && answeredMs < 1000, r.text);
    for (const m of [down, up, click])
        assert.deepEqual([m.under, m.hit, m.moved], [target, 'target', { x: 0, y: 0 }]);
    assert.match(r.text, /^3 taps in [\d.]+ s: 3 answered\nslowest to be sent: \d+ ms \(tap \d\)/);
});

test('taps: answered by what goes away, and by a control its label covers', { skip: why }, async () =>
{
    const gone = await tapped('<li id="a"><button onclick="this.parentNode.remove()">Buy now!</button></li>',
        { request: undefined, answered: (tap) => ({ gone: `#${tap.key}`, still: 'body' }) });
    assert.deepEqual(outcomes(gone), ['answered'], gone.text);

    const label = await on('<input id="i" type="checkbox" style="position:absolute;top:20px;left:20px"><label for="i" style="position:absolute;inset:0">News</label>',
        (page) => taps(page, { target: 'input', ...QUICK, answered: () => 'input:checked' }));
    assert.deepEqual(outcomes(label), ['answered'], label.text);
    assert.equal(label.taps[0].down.hit, 'target');
});

test('taps: sent: the network answered, and nobody said how the page shows it', { skip: why }, async () =>
{
    const r = await tapped(shop('a'), { answered: undefined });
    assert.deepEqual(outcomes(r), ['sent'], r.text);
    assert.equal(r.taps[0].answeredMs, null);

    const again = await tapped(`${shop('a')}<script>buy = (id) => fetch('/buy/bad?/buy/' + id, { method: 'POST' }).then(() => send(id))</script>`,
        { answered: undefined, wait: 1000 });
    assert.deepEqual(outcomes(again), ['sent'], again.text);
    assert.deepEqual(again.taps[0].requests.map((q) => q.status), [500, 200]);
    assert.match(again.taps[0].why, /200 when sent again/);
});

test('taps: late: its request waited behind others', { skip: why }, async () =>
{
    const queue = `${shop('a')}<script>const now = buy; buy = (id) => setTimeout(() => now(id), 600)</script>`;
    const r = await tapped(queue, { late: 400 });

    assert.deepEqual(outcomes(r), ['late'], r.text);
    assert.ok(r.taps[0].requests[0].afterMs >= 550, r.text);
    assert.deepEqual(outcomes(await tapped(queue, { late: 3000 })), ['answered']);
    assert.deepEqual(outcomes(await tapped(queue, { late: 400, answered: undefined })), ['late']);
});

test('taps: late: presses in a line, each with its own wait and none with another\'s request', { skip: why }, async () =>
{
    const r = await tapped(`${shop('a', 'b', 'c', 'd')}<script>
        let line = Promise.resolve();
        buy = (id) => { if (id !== 'c') line = line.then(() => send(id)).then(() => sold(id)).then(() => new Promise((ok) => setTimeout(ok, 1000))); };
        </script>`, { target: (n) => `li:nth-child(${n}) button`, count: 4, late: 300, wait: 2000 });
    assert.deepEqual(outcomes(r), ['answered', 'late', 'ignored', 'late'], r.text);
    assert.ok(r.taps[3].requests[0].afterMs > r.taps[1].requests[0].afterMs, r.text);
});

test('taps: unanswered: sent, and nothing came of it', { skip: why }, async () =>
{
    const silent = await tapped(`${shop('a')}<script>buy = send</script>`);
    assert.deepEqual(outcomes(silent), ['unanswered'], silent.text);
    assert.equal(silent.taps[0].requests[0].status, 200);

    const bad = await tapped(shop('bad'), { answered: undefined });
    assert.deepEqual(outcomes(bad), ['unanswered'], bad.text);
    assert.match(bad.taps[0].why, /answered 500/);
});

test('taps: a page that shows an answer and never sends it is ignored, not answered', { skip: why }, async () =>
{
    const r = await tapped(`${shop('a')}<script>buy = sold</script>`);
    assert.deepEqual(outcomes(r), ['ignored'], r.text);
    assert.match(r.taps[0].why, /though the page showed an answer/);

    const later = await tapped(`${shop('a')}<script>buy = (id) => { sold(id); setTimeout(() => send(id), 600); }</script>`, { late: 400 });
    assert.deepEqual(outcomes(later), ['late'], later.text);
});

test('taps: swallowed: disabled under the finger, or drawn anew there and deaf', { skip: why }, async () =>
{
    const off = await tapped(`${shop('a')}<script>during(() => { $('button').disabled = true })</script>`);
    assert.deepEqual(outcomes(off), ['swallowed'], off.text);
    assert.equal(off.taps[0].click, null);
    assert.match(off.taps[0].why, /disabled/);

    const redrawn = await tapped(`${shop('a')}<script>during(() => { $('ul').innerHTML = '<li id="a"><button>Buy now!</button></li>' })</script>`);
    assert.deepEqual(outcomes(redrawn), ['swallowed'], redrawn.text);
    assert.deepEqual([redrawn.taps[0].down.target, redrawn.taps[0].up.target, redrawn.taps[0].up.hit], ['kept', 'replaced', 'replacement']);

    const through = await tapped(`${shop('a')}<style>button { pointer-events: none }</style>`);
    assert.deepEqual(outcomes(through), ['swallowed'], through.text);

    const before = await on(shop('a'), (page) => taps(page, { target: 'button', ...QUICK, ...ALL,
        ...meanwhile(page, () => { document.querySelector('ul').innerHTML = '<li id="a"><button>Buy now!</button></li>'; }) }));
    assert.deepEqual(outcomes(before), ['ignored'], before.text);
    assert.match(before.taps[0].why, /drawn anew before the finger/);

    /* Drawn anew and still listening is no fault. */
    const well = await tapped(`${shop('a')}<script>during(() => { $('ul').innerHTML = rows('a') })</script>`);
    assert.deepEqual(outcomes(well), ['answered'], well.text);
    assert.equal(well.taps[0].click.hit, 'replacement');
});

test('taps: swallowed: the browser took the touch for a scroll', { skip: why }, async () =>
{
    const r = await on(`${shop('a')}<div style="height:3000px"></div>`, (page) =>
    {
        /* A finger that slips: taps() itself holds it still. */
        const context = page.context(), session = context.newCDPSession.bind(context);
        context.newCDPSession = async (p) =>
        {
            const chrome = await session(p), send = chrome.send.bind(chrome);
            chrome.send = async (method, params) =>
            {
                if (params?.type === 'touchEnd')
                    for (const y of [-20, -60, -100])
                        await send(method, { type: 'touchMove', touchPoints: [{ x: 100, y: 200 + y, id: 1 }] });
                return send(method, params);
            };
            return chrome;
        };
        return taps(page, { target: 'button', ...QUICK, ...ALL });
    });
    assert.deepEqual(outcomes(r), ['swallowed'], r.text);
    assert.ok(r.taps[0].cancelled);
});

test('taps: covered: by what, whether at down or only at up', { skip: why }, async () =>
{
    const toast = '<div class="over" role="status"><p style="margin:0;height:100%">Bought for 100 coins</p></div>';

    for (const [when, page, down] of [
        ['from the start', `${shop('a')}${toast}`, 'other'],
        ['during the press', `${shop('a')}<script>during(() => document.body.insertAdjacentHTML('beforeend', '${toast}'))</script>`, 'target'],
    ])
    {
        const r = await tapped(page);
        assert.deepEqual(outcomes(r), ['covered'], `${when}: ${r.text}`);
        assert.equal(r.taps[0].down.hit, down, when);
        assert.equal(r.covers.length, 1);
        assert.deepEqual([r.covers[0].name, r.covers[0].taps], ['Bought for 100 coins', [1]]);
        assert.match(r.text, /covered by html > body > div "Bought for 100 coins": tap 1/);
    }

    const cleared = await tapped(`${shop('a')}${toast}<script>during(() => $('.over').remove())</script>`);
    assert.deepEqual(outcomes(cleared), ['answered'], cleared.text);
});

test('taps: moved: before the finger came down, or under it, and onto what', { skip: why }, async () =>
{
    const early = await on(shop('a', 'b'), (page) => taps(page, { target: '#a button', ...QUICK, ...ALL,
        ...meanwhile(page, () => document.querySelector('ul').append(document.querySelector('#a'))) }));
    assert.deepEqual(outcomes(early), ['moved'], early.text);
    assert.deepEqual([early.taps[0].down.under.key, early.taps[0].click.under.key, early.taps[0].down.moved], ['b', 'b', { x: 0, y: 60 }]);
    assert.equal(early.taps[0].look.hit, 'target');

    const under = await tapped(`${shop('a', 'b')}<style>ul { display: flex; flex-direction: column }</style><script>during(() => { $('#a').style.order = 1 })</script>`, { target: '#a button' });
    assert.deepEqual(outcomes(under), ['moved'], under.text);
    assert.deepEqual([under.taps[0].down.hit, under.taps[0].up.hit, under.taps[0].click.under.key], ['target', 'other', 'b']);

    const gone = await tapped(`${shop('a', 'b')}<script>during(() => $('#a').remove())</script>`);
    assert.deepEqual(outcomes(gone), ['moved'], gone.text);
    assert.equal(gone.taps[0].click.target, 'gone');
});

test('taps: moved: one element, now another row\'s', { skip: why }, async () =>
{
    const reused = `${shop('a')}<script>during(() => { $('li').id = 'b' })</script>`;
    const r = await tapped(reused);
    assert.deepEqual(outcomes(r), ['moved'], r.text);
    assert.equal(r.taps[0].up.target, 'changed');

    const words = `${shop('a')}<script>during(() => { $('button').textContent = 'Buy Rex' })</script>`;
    const bare = await tapped(words, { key: undefined, request: () => true, answered: undefined });
    assert.deepEqual(outcomes(bare), ['unclear'], bare.text);
});

test('taps: missing: nothing to aim at, and a function that ends the run', { skip: why }, async () =>
{
    const r = await tapped(shop('a'), { target: 'button:not(:enabled)', count: 2 });
    assert.deepEqual(outcomes(r), ['missing', 'missing']);
    assert.equal(r.wrong.length, 2);

    const ended = await tapped(shop('a', 'b'), { target: (n) => n === 1 ? '#b button' : null, count: 5 });
    assert.deepEqual(outcomes(ended), ['answered']);
    await assert.rejects(tapped(shop('a'), { target: () => null }), /nothing was tapped/);
});

test('taps: unclear: without a key, a row that slid in looks like the one drawn anew', { skip: why }, async () =>
{
    const slid = `${shop('a', 'b', 'c')}<script>during(() => { $('ul').innerHTML = rows('b', 'c') })</script>`;
    const loose = await tapped(slid, { key: undefined, request: () => true, answered: undefined });
    assert.deepEqual(outcomes(loose), ['unclear'], loose.text);
    assert.equal(loose.taps[0].click.hit, 'lookalike');

    const keyed = await tapped(slid);
    assert.deepEqual(outcomes(keyed), ['moved'], keyed.text);
    assert.equal(keyed.taps[0].click.under.key, 'b');
});

test('taps: unclear: a request or an answer that could be two taps\'', { skip: why }, async () =>
{
    /* The first press is lost; the second's request is on its way late. */
    const lossy = `${shop('a', 'b')}<script>const now = buy; buy = (id) => { if (id === 'b') setTimeout(() => now(id), 100) }</script>`;
    const target = (n) => `li:nth-child(${n}) button`;

    const loose = await tapped(lossy, { target, count: 2, request: () => true, answered: undefined });
    assert.deepEqual(outcomes(loose), ['unclear', 'unclear'], loose.text);
    assert.deepEqual(outcomes(await tapped(lossy, { target, count: 2 })), ['ignored', 'answered']);

    const toast = await tapped(lossy, { target, count: 2, request: undefined, answered: () => '.sold' });
    assert.deepEqual(outcomes(toast), ['unclear', 'unclear'], toast.text);

    /* Counting presses says nothing of which was lost. */
    const counter = '<button onclick="this.n = (this.n ?? 0) + 1; if (this.n > 1) $(\'output\').textContent = this.n - 1">+</button><output></output>';
    const counted = await on(counter, (page) => taps(page, { target: 'button', ...QUICK, count: 2, answered: ({ n }) => ({ selector: 'output', text: `${n}` }) }));
    assert.equal(outcomes(counted).includes('answered'), false, counted.text);
});

test('taps: a tap that pressed its neighbor lends that one no answer', { skip: why }, async () =>
{
    /* The first press, meant for a, lands on b and is sent late; b is then
       aimed at and deaf. */
    const r = await tapped(`${shop('a', 'b')}<script>
        let first = true;
        buy = (id) => { if (first) setTimeout(() => send(id).then(() => sold(id)), 600); first = false; };
        during(() => { if (first) $('ul').append($('#a')) });
        </script>`, { target: (n) => n === 1 ? '#a button' : '#b button', count: 2 });
    assert.deepEqual(outcomes(r), ['moved', 'unclear'], r.text);
});

test('taps: the page goes elsewhere, and its last click is still told', { skip: why }, async () =>
{
    const r = await tapped('<li id="a"><a href="/next" style="display:block;height:50px">Go</a></li>',
        { target: (n) => n === 1 ? 'a' : 'h1', count: 2, pace: 500, key: undefined, request: (req, tap) => tap.name === 'Go' && req.url().endsWith('/next'), answered: ({ n }) => n === 1 ? 'h1' : 'h2' });
    assert.deepEqual(outcomes(r), ['answered', 'ignored'], r.text);

    const early = await tapped(`${shop('a')}<script>during(() => { location = '/next' })</script>`);
    assert.deepEqual(outcomes(early), ['unclear'], early.text);
    assert.match(early.taps[0].why, /the page was left/);
});

test('taps: scrolls to what is out of view', { skip: why }, async () =>
{
    const r = await tapped(`<div style="height:2000px"></div>${shop('a')}`);
    assert.deepEqual(outcomes(r), ['answered'], r.text);
    assert.ok(r.taps[0].scrolled);
});

test('taps: a thing\'s key is its own, not that of what is in it', { skip: why }, async () =>
{
    const r = await tapped('<button id="buy" onclick="this.className = \'done\'"><span id="icon" style="display:block;height:50px">Buy</span></button>',
        { key: (el) => el.id, request: undefined, answered: () => '.done' });
    assert.deepEqual(outcomes(r), ['answered'], r.text);
    assert.deepEqual(r.taps[0].click.under, r.taps[0].target);
});

test('taps: into a shadow root', { skip: why }, async () =>
{
    const r = await on(`<x-buy id="host"></x-buy><script>$('x-buy').attachShadow({ mode: 'open' }).innerHTML = '<button><i>Buy</i></button>';
        $('x-buy').shadowRoot.querySelector('button').onclick = () => { $('x-buy').className = 'done' }</script>`,
        (page) => taps(page, { target: 'button', ...QUICK, answered: () => '.done' }));
    assert.deepEqual(outcomes(r), ['answered'], r.text);
    assert.equal(r.taps[0].target.selector, '#host >> button');
    assert.equal(r.taps[0].up.hit, 'target');
});

test('taps: a slow network, and an answer that never crossed it', { skip: why }, async () =>
{
    const slow = await tapped(shop('a'), { delay: 400 });
    assert.deepEqual(outcomes(slow), ['answered'], slow.text);
    assert.ok(slow.taps[0].requests[0].afterMs < 300 && slow.taps[0].requests[0].tookMs >= 400, slow.text);
    assert.deepEqual(slow.notes, []);

    const routed = await on(shop('a'), async (page) =>
    {
        await page.route('**/buy/*', (r) => r.fulfill({ body: 'ok' }));
        return taps(page, { target: 'button', ...QUICK, ...ALL, delay: 400 });
    });
    assert.match(routed.notes[0], /^1 request answered sooner than the 400 ms delay/);
    assert.ok(routed.text.endsWith(routed.notes[0]));
});

test('taps: a page that is busy holds up its answer, not the finger', { skip: why }, async () =>
{
    const r = await tapped(`${shop('a')}<script>addEventListener('pointerdown', () => { const end = Date.now() + 700; while (Date.now() < end); })</script>`, { late: 400 });
    assert.deepEqual(outcomes(r), ['late'], r.text);
});

test('taps: the same seed taps the same places', { skip: why }, async () =>
{
    const places = async (seed) => (await tapped(shop('a', 'b', 'c'), { target: (n) => `li:nth-child(${n}) button`, count: 3, seed }))
        .taps.map((t) => [t.point, t.pressMs]);
    const one = await places(7);
    assert.equal(new Set(one.map(String)).size > 0 && new Set(one.map((p) => JSON.stringify(p))).size, 3);
    assert.deepEqual(await places(7), one);
    assert.notDeepEqual(await places(8), one);
});

test('taps: the page is as it would be untold: the same events, and nothing added', { skip: why }, async () =>
{
    const page = `${shop('a')}<script>
        window.log = [];
        for (const t of ['touchstart', 'touchend', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'focusin', 'scroll'])
            document.addEventListener(t, (e) => log.push(t + ' ' + e.target.localName + ' ' + e.defaultPrevented), true);
        new MutationObserver((l) => l.forEach((m) => log.push(m.type + ' ' + m.target.localName))).observe(document, { subtree: true, childList: true, attributes: true });
        </script>`;
    const state = (p) => p.evaluate(() => [log, Object.keys(window).sort(), document.documentElement.outerHTML]);

    const watched = await on(page, async (p) => { const r = await taps(p, { target: 'button', ...QUICK, ...ALL }); assert.deepEqual(outcomes(r), ['answered']); return state(p); });
    const alone = await on(page, async (p) => { await p.touchscreen.tap(100, 25); await p.waitForSelector('.sold'); return state(p); });
    assert.ok(alone[0].includes('click button false'));
    assert.deepEqual(watched, alone);
});

test('taps: what is typed is never told', { skip: why }, async () =>
{
    const r = await on(`<form><label>Find<input id="q" value="SECRET"></label><textarea aria-label="Note">SECRET</textarea><button>Go</button></form>
        <div id="note" contenteditable>SECRET</div><a id="under" href="#x">Under</a>
        <div class="over" style="top:250px"><p style="margin:0;height:100%">Reply <span contenteditable>SECRET</span></p></div>
        <script>$('#q').value = 'SECRET'; $('#under').style = 'position:absolute;top:300px;left:20px'; $('form').onsubmit = (e) => { e.preventDefault(); fetch('/find?q=' + $('#q').value) };</script>`,
        (page) => taps(page, { target: (n) => ['button', 'input', 'textarea', '#note', '#under'][n - 1], ...QUICK, count: 5, request: (req, tap) => tap.name === 'Go' && req.url().includes('/find') }));
    assert.equal(r.taps[0].requests.length, 1, r.text);
    assert.deepEqual(r.taps.map((t) => t.target.name), ['Go', 'Find', 'Note', '', 'Under']);
    assert.equal(r.covers[0].name, 'Reply');
    assert.doesNotMatch(JSON.stringify(r), /SECRET/);
});

/* ---- fine needs all its evidence, this tap's alone ---- */

const never = (r, what) => assert.equal(r.taps.at(-1).outcome === 'answered' || r.taps.at(-1).outcome === 'sent', false, `${what}: ${r.text}`);

test('taps: an answer shown before the reply is no answer if the reply fails, never comes or takes it back', { skip: why }, async () =>
{
    const early = (id) => `${shop(id)}<script>buy = async (i) => {
        sold(i);
        try { if (!(await send(i)).ok) throw 0; if (i === 'denied') throw 0; } catch { setTimeout(() => $('.sold')?.remove(), 100); } };</script>`;

    assert.deepEqual(outcomes(await tapped(early('bad'))), ['unanswered']);
    assert.deepEqual(outcomes(await tapped(early('hang'))), ['unanswered']);
    const denied = await tapped(early('denied'));
    assert.deepEqual(outcomes(denied), ['unclear'], denied.text);
    assert.match(denied.taps[0].why, /gone again/);
    assert.deepEqual(outcomes(await tapped(early('a'))), ['answered']);

    /* Taken back, and shown again by the next press. */
    const twice = await tapped(early('badslow'), { request: undefined, count: 2, pace: 600 });
    assert.deepEqual(outcomes(twice), ['unclear', 'unclear'], twice.text);

    /* With no `request' to go by, whatever left since has to be over. */
    assert.deepEqual(outcomes(await tapped(early('badslow'), { request: undefined })), ['unclear']);
    for (const on_ of ['onpointerdown', 'onpointerup'])
    {
        const press = await tapped(`${shop('a')}<script>buy = sold; $('button').${on_} = () => { send('badslow').then(() => $('.sold').remove()) }</script>`, { request: undefined });
        assert.deepEqual(outcomes(press), ['unclear'], `${on_}: ${press.text}`);
    }

    /* Nor is a worker's taken for the page's own, that was over long before. */
    const worker = await tapped(`${shop('a')}<script>setTimeout(() => send('badslow'), 300); buy = (id) => { sold(id); const w = new Worker(URL.createObjectURL(new Blob([
        'fetch("' + location.origin + '/buy/badslow", { method: "POST" }).then((r) => postMessage(r.ok))']))); w.onmessage = () => $('.sold').remove(); }</script>`, { request: undefined, reach: 1000 });
    assert.deepEqual(outcomes(worker), ['unclear'], worker.text);
});

test('taps: another tap\'s message, come while this finger is down, is not this one\'s', { skip: why }, async () =>
{
    const r = await tapped(`${shop('a', 'b')}<script>
        buy = (id) => { if (id === 'a') addEventListener('pointerdown', () => { document.body.insertAdjacentHTML('beforeend', '<p class="toast">Bought</p>'); }, { once: true }); };
        </script>`, { target: (n) => `li:nth-child(${n}) button`, count: 2, request: undefined, answered: () => '.toast' });
    assert.deepEqual(outcomes(r), ['unclear', 'unclear'], r.text);
});

test('taps: an answer that comes during the press is not the click\'s, and is said to have come then', { skip: why }, async () =>
{
    for (const [what, page] of [
        ['by itself, on a dead button', `${shop('a')}<script>buy = () => {}; during(() => sold('a'))</script>`],
        ['by a page that acts on the touch', `${shop('a')}<script>buy = () => {}; $('button').onpointerdown = () => sold('a')</script>`],
    ])
    {
        const r = await tapped(page, { request: undefined });
        assert.deepEqual(outcomes(r), ['unclear'], `${what}: ${r.text}`);
        assert.match(r.taps[0].why, /during the press/, what);
    }
    const before = await tapped(`${shop('a')}<script>sold('a')</script>`, { request: undefined });
    assert.match(before.taps[0].why, /before the finger came down/);
});

test('taps: a request sent again by the page is not the next press\'s', { skip: why }, async () =>
{
    const r = await tapped(`${shop('a')}<script>let n = 0; buy = (id) => { if (!n++) { send(id); setTimeout(() => send(id), 700); } }</script>`,
        { count: 2, pace: 400, answered: undefined });
    assert.deepEqual(outcomes(r), ['sent', 'unclear'], r.text);

    /* The first press waits; the second is dropped. */
    const line = await tapped(`${shop('a')}<script>let n = 0; buy = (id) => { if (!n++) setTimeout(() => send(id), 700); }</script>`,
        { count: 2, pace: 400, answered: undefined });
    assert.deepEqual(outcomes(line), ['unclear', 'unclear'], line.text);
});

test('taps: sent needs a whole reply, from the address asked, that is no error', { skip: why }, async () =>
{
    for (const [id, outcome] of [['tobad', 'unanswered'], ['tologin', 'unclear'], ['cut', 'unanswered'], ['empty', 'sent'], ['a', 'sent']])
    {
        const r = await tapped(shop(id), { answered: undefined });
        assert.deepEqual(outcomes(r), [outcome], `${id}: ${r.text}`);
    }
    /* What the page then shows can still settle it. */
    assert.deepEqual(outcomes(await tapped(shop('tologin'))), ['answered']);
});

test('taps: a request that left before the click is not the click\'s', { skip: why }, async () =>
{
    const only = { answered: undefined };
    for (const [what, page] of [
        ['fetched ahead as the finger came down', `${shop('a')}<script>buy = () => {}; $('button').onpointerdown = () => { send('a') }</script>`],
        ['and no click', `${shop('a')}<script>$('button').onpointerdown = () => { send('a'); $('button').disabled = true }</script>`],
        ['sent as the finger is lifted', `${shop('a')}<script>buy = () => {}; $('button').onpointerup = () => { send('a') }</script>`],
        ['and at the touch\'s end', `${shop('a')}<script>buy = () => {}; $('button').ontouchend = () => { send('a') }</script>`],
        ['or by the mouse button that follows', `${shop('a')}<script>buy = () => {}; $('button').onmouseup = () => { send('a') }</script>`],
        ['asked for all the time', `${shop('a')}<script>buy = () => {}; send('a'); setInterval(() => send('a'), 100)</script>`],
    ])
    {
        const r = await tapped(page, { ...only, reach: 250, pace: 300 });
        assert.deepEqual(outcomes(r), ['unclear'], `${what}: ${r.text}`);
    }
});

/* The browser times what goes to another page only once it's on its way. */
test('taps: whatever sends it, a request counts from the click on and never from just before', { skip: why }, async () =>
{
    const sends = {
        fetch: `fetch('/buy/a', { method: 'POST' })`,
        beacon: `navigator.sendBeacon('/buy/a')`,
        location: `location.href = '/buy/a#now'`,
        link: `$('a').click()`,
        'form, posted': `$('form').submit()`,
        'form, asked for': `$('form').method = 'get'; $('form').requestSubmit()`,
        frame: `$('iframe').src = '/buy/a'`,
    };
    for (const clock of [false, true])
        for (const [what, js] of Object.entries(sends))
            for (const [handler, outcome] of [['pointerup', 'unclear'], ['mouseup', 'unclear'], ['click', 'sent']])
                await on(`${shop('a')}<a href="/buy/a"></a><form action="/buy/a" method="post"></form><iframe></iframe>
                    <script>buy = () => {}; $('button').on${handler} = () => { ${js} }</script>`, async (page) =>
                {
                    if (clock)
                    {
                        await page.clock.install();
                        await page.reload();
                    }
                    const r = await taps(page, { target: 'button', ...QUICK, request: (req, tap) => tap.name === 'Buy now!' && new URL(req.url()).pathname === '/buy/a' });
                    assert.deepEqual(outcomes(r), [outcome], `${what} on ${handler}${clock ? ', by a clock of its own' : ''}: ${r.text}`);
                });
});

test('taps: of requests to one address, each has its own time, or the earliest it could have', { skip: why }, async () =>
{
    const post = (body) => `fetch('/graphql', { method: 'POST', body: ${body} })`, json = (id) => post(`JSON.stringify({ id: '${id}' })`);
    const blob = (id) => post(`new Blob(['{"id":"${id}"}'])`);
    const own = { request: (req, tap) => (req.postData() ?? '').includes(`"${tap.key}"`) };
    for (const [what, up, click, outcome, routed] of [
        ['a dead tap\'s before the click, and another after', json('a'), json('log'), 'unclear'],
        ['another before the click, and its own after', json('log'), json('a'), 'fine'],
        ['the same before and after', json('a'), json('a'), 'unclear'],
        ['bodies the browser doesn\'t tell', blob('a'), blob('log'), 'unclear', true],
    ])
        for (const answered of [ANSWERED.answered, undefined])
            for (let i = 0; i < 3; i++)
                await on(`${shop('a')}<script>buy = () => { ${click}.then(() => sold('a')) }; $('button').onmouseup = () => { ${up} }</script>`, async (page) =>
                {
                    if (routed)
                        await page.route('**/graphql', (r) => r.continue());
                    const r = await taps(page, { target: 'button', ...QUICK, ...KEY, ...own, answered });
                    assert.deepEqual(outcomes(r), [outcome !== 'fine' ? outcome : answered ? 'answered' : 'sent'], `${what}: ${r.text}`);
                });
});

test('taps: where the page keeps the click\'s time back, no request is known to be the click\'s', { skip: why }, async () =>
{
    for (const [options, outcome] of [[ALL, 'unclear'], [{ ...ALL, answered: undefined }, 'unclear'], [{ ...ALL, request: undefined }, 'answered']])
    {
        const r = await tapped(`${shop('a')}<script>console.timeStamp = () => { throw new Error('no') }</script>`, options);
        assert.deepEqual(outcomes(r), [outcome], r.text);
        if (outcome === 'unclear')
            assert.match(r.taps[0].why, /go by `answered' alone/);
    }
});

/* A page whose every question, and those of what it gives, waits for `ask'. */
const asking = (page, ask) =>
{
    const KINDS = /^_?(Page|BrowserContext|CDPSession|Locator|ElementHandle|JSHandle|Frame)\d*$/, wrapped = new Map(), raw = new Map();
    const bare = (v) => Array.isArray(v) ? v.map(bare) : raw.get(v) ?? v;
    const wrap = (v) =>
    {
        if (Array.isArray(v))
            return v.map(wrap);
        if (!KINDS.test(v?.constructor?.name))
            return v;
        if (!wrapped.has(v))
        {
            const w = new Proxy(v, { get (o, name)
            {
                if (typeof o[name] !== 'function')
                    return o[name];
                const call = (args) => o[name](...args.map(bare));
                return /^(evaluate|evaluateHandle|elementHandles|ownerFrame|dispose|newCDPSession|send|waitForLoadState)$/.test(name)
                    ? async (...args) => { await ask(name); return wrap(await call(args)); } : (...args) => wrap(call(args));
            } });
            wrapped.set(v, w);
            raw.set(w, v);
        }
        return wrapped.get(v);
    };
    return wrap(page);
};

test('taps: a page left before or during any step is unclear or done, and never a throw', { skip: why }, async () =>
{
    const left = (step, during) => on(shop('a'), async (page) =>
    {
        let n = 0, going, where = '';
        const watched = asking(page, async (name) =>
        {
            if (++n !== step)
                return;
            where = `${during ? 'during' : 'before'} step ${step}, ${name}`;
            going = page.goto(page.url());
            going.catch(() => {});
            if (!during)
                await going;
        });
        const r = await taps(watched, { target: 'button', ...QUICK, ...ALL }).catch((e) => assert.fail(`${where}: ${e.message}`));
        await going?.catch(() => {});
        if (r.taps[0].outcome === 'answered')
            assert.equal(r.taps[0].requests.length, 1, where);
        else
            assert.deepEqual(outcomes(r), ['unclear'], `${where}: ${r.text}`);
        return where && r.taps[0].outcome;
    });

    const all = [];
    for (let step = 1; step <= 40; step += 5)
        all.push(...await Promise.all([0, 1, 2, 3, 4].flatMap((n) => [left(step + n, false), left(step + n, true)])));
    assert.ok(all.filter((o) => o === 'unclear').length > 4 && all.includes('answered'), `${all}`);
});

test('taps: a page that never stays leaves its taps unclear', { skip: why }, async () =>
{
    const r = await on(shop('a'), (page) =>
    {
        let leaving = false;
        const watched = asking(page, () => leaving && page.goto(page.url()).catch(() => {}));
        return taps(watched, { target: (n) => { leaving = n > 1; return 'button'; }, ...QUICK, ...ALL, count: 3, wait: 5000 });
    });
    assert.deepEqual(outcomes(r), ['answered', 'unclear', 'unclear'], r.text);
    assert.match(r.taps[1].why, /the page was left/);
});

test('taps: what the page sends as the run ends is not waited for, nor held against a tap', { skip: why }, async () =>
{
    let disposed = 0, sent = 0;
    const r = await on(shop('slow'), (page) =>
    {
        page.on('request', () => { sent++; });
        /* The button's handle is let go of, and then, at the end, the page's. */
        const watched = asking(page, async (name) => { if (name === 'dispose' && ++disposed === 2) await page.evaluate(() => { send('slow'); }); });
        return taps(watched, { target: 'button', ...QUICK, ...ALL });
    });
    assert.equal(sent, 2);
    assert.deepEqual(outcomes(r), ['answered'], r.text);
});

test('taps: what was tapped is let go of', { skip: why }, async () =>
{
    await on(shop('a'), async (page) =>
    {
        assert.deepEqual(outcomes(await taps(page, { target: 'button', ...QUICK, ...ALL })), ['answered']);
        await page.evaluate(() => { window.was = new WeakRef(document.querySelector('button')); document.querySelector('ul').remove(); });
        const chrome = await page.context().newCDPSession(page);
        await chrome.send('HeapProfiler.collectGarbage');
        assert.equal(await page.evaluate(() => window.was.deref() === undefined), true);
    });
});

test('taps: a request that would be any tap\'s proves nothing beside an answer either', { skip: why }, async () =>
{
    const r = await tapped(`${shop('a')}<script>buy = (id) => { sold(id); send('beat'); }; send('beat'); setInterval(() => send('beat'), 60)</script>`, { request: (req) => req.method() === 'POST' });
    assert.deepEqual(outcomes(r), ['unclear'], r.text);
});

test('taps: a button that became another of the same key is not the one aimed at', { skip: why }, async () =>
{
    for (const [what, change] of [
        ['its words', '$(\'button\').textContent = \'Cancel order\''],
        ['drawn anew as another', '$(\'li\').innerHTML = \'<button onclick="buy(this.parentNode.id)">Sell</button>\''],
        ['another put in its place', '$(\'button\').insertAdjacentHTML(\'beforebegin\', \'<button onclick="buy(this.parentNode.id)">Sell</button>\')'],
    ])
        never(await tapped(`${shop('a')}<style>button { display: block }</style><script>during(() => { ${change} })</script>`), what);
});

test('taps: what is gone with the whole page was not answered', { skip: why }, async () =>
{
    const only = { request: undefined, answered: (tap) => ({ gone: `#${tap.key}`, still: 'ul' }) };
    assert.deepEqual(outcomes(await tapped(`${shop('a', 'b')}<script>buy = (id) => $('#' + id).remove()</script>`, only)), ['answered']);
    never(await tapped(`${shop('a', 'b')}<script>buy = () => { document.body.innerHTML = '' }</script>`, only), 'blank');
    never(await tapped(`${shop('a', 'b')}<script>buy = () => { location = 'about:blank' }</script>`, only), 'elsewhere');
});

test('taps: ends on a page that freezes or crashes, and says so', { skip: why, timeout: 60000 }, async () =>
{
    const stop = 'for (;;);';
    for (const [what, page, taps_] of [
        ['at the click', `${shop('a', 'b')}<script>buy = () => { ${stop} }</script>`, 2],
        ['during the press', `${shop('a', 'b')}<script>addEventListener('pointerdown', () => { ${stop} })</script>`, 1],
        ['before the look', `${shop('a', 'b')}<script>setTimeout(() => { ${stop} }, 150)</script>`, 1],
    ])
    {
        const start = Date.now();
        const context = await browser.newContext({ hasTouch: true, baseURL: `http://127.0.0.1:${server.address().port}` });
        const p = await context.newPage();
        body = page;
        await p.goto('/');
        const r = await taps(p, { target: (n) => `li:nth-child(${n}) button`, ...QUICK, ...ALL, count: 5, reach: 250, pace: 300 });
        assert.ok(Date.now() - start < 9000, `${what}: ${Date.now() - start} ms`);
        assert.equal(r.taps.length <= taps_, true, `${what}: ${r.text}`);
        assert.equal(r.wrong.length, r.taps.length, `${what}: ${r.text}`);
        assert.match(r.notes.join(), /stopped answering/, what);
        if (what === 'at the click')
            assert.match(r.taps[0].why, /the page froze/);
        await Promise.race([context.close(), new Promise((ok) => setTimeout(ok, 3000))]);
    }

    const crashed = await on(shop('a', 'b'), async (page) =>
    {
        const run = taps(page, { target: (n) => `li:nth-child(${n}) button`, ...QUICK, ...ALL, count: 9, wait: 3000 });
        setTimeout(() => page.goto('chrome://kill').catch(() => {}), 250);
        return run;
    });
    assert.ok(crashed.wrong.length, crashed.text);
    assert.match(crashed.notes.join(), /stopped answering/);
});

test('taps: a page that answers too late to start on is left as it was', { skip: why }, async () =>
{
    const listening = `${shop('a')}<script>let n = 0;
        for (const [name, by] of [['addEventListener', 1], ['removeEventListener', -1]])
        {
            const real = window[name];
            window[name] = function (...args) { n += by; return real.apply(this, args); };
        }</script>`;
    for (const at of ['evaluate', 'evaluateHandle'])
        await on(listening, async (page) =>
        {
            let held;
            const watched = asking(page, async (name) =>
            {
                if (name !== at || held)
                    return;
                held = page.evaluate(() => new Promise((ok) => setTimeout(() => { const end = Date.now() + 1800; while (Date.now() < end); ok(); }, 30)));
                await new Promise((ok) => setTimeout(ok, 200));
            });
            await assert.rejects(taps(watched, { target: 'button', ...QUICK, ...ALL }), /didn't answer in 1000 ms/, at);
            await held;
            await new Promise((ok) => setTimeout(ok, 500));
            assert.equal(await page.evaluate('n'), 0, at);
            assert.deepEqual(outcomes(await taps(page, { target: 'button', ...QUICK, ...ALL })), ['answered']);
        });
});

test('taps: without a key, the request of one like it is not a dead one\'s', { skip: why }, async () =>
{
    const r = await tapped(`${shop('a', 'b')}<script>buy = (id) => { if (id === 'a') setTimeout(() => send(id), 400) }</script>`,
        { target: (n) => `li:nth-child(${n}) button`, count: 2, key: undefined, answered: undefined,
          request: (req, tap) => tap.name === 'Buy now!' && req.url().includes('/buy/') && tap.n === 2 });
    never(r, 'the second');
});

test('taps: a mistake in what was given is the caller\'s, not the page\'s', { skip: why }, async () =>
{
    const refused = (options, how) => assert.rejects(tapped(shop('a'), options), how);
    await refused({ answered: () => '#a >> [' }, /answered/);
    await refused({ answered () { return undefined.key; } }, /undefined/);
    await refused({ target: () => { throw new Error('no route to navigate by'); } }, /no route/);
    await refused({ request: async () => false }, /true or false/);
    await refused({ request: (req) => req.postData()?.includes('a') }, /true or false/);
    await refused({ request: '/buy' }, /request is a function/);
    await refused({ key: async (el) => el.id }, /key gave/);
    await refused({ late: '400' }, /late is milliseconds/);
    await refused({ press: ['60', '80'] }, /press is milliseconds/);
    await refused({ anwsered: () => '.sold' }, /no option anwsered/);
    await refused({ answered: () => ({ gone: '#a' }) }, /still/);
    await on(shop('a'), async (page) =>
    {
        const first = taps(page, { target: 'button', ...QUICK, ...ALL });
        await assert.rejects(taps(page, { target: 'button', ...QUICK, ...ALL }), /already/);
        assert.deepEqual(outcomes(await first), ['answered']);
        assert.deepEqual((await taps(page, { target: 'button', ...QUICK })).taps.length, 1);
    });
});

test('taps: what a service worker answers may never have been sent', { skip: why }, async () =>
{
    const r = await on(shop('a'), async (page) =>
    {
        await page.evaluate(async () =>
        {
            await navigator.serviceWorker.register('/worker.js');
            await navigator.serviceWorker.ready;
            if (!navigator.serviceWorker.controller)
                await new Promise((ok) => navigator.serviceWorker.addEventListener('controllerchange', ok, { once: true }));
        });
        return taps(page, { target: 'button', ...QUICK, ...ALL });
    });
    assert.deepEqual(outcomes(r), ['unclear'], r.text);
    assert.match(r.taps[0].why, /service worker/);
});

test('taps: a button in what was aimed at is another thing', { skip: why }, async () =>
{
    const r = await tapped(`<li id="a" onclick="buy('a')" style="display:flex"><button style="width:100%;height:60px" onclick="event.stopPropagation()">Delete</button></li>`, { target: 'li', key: (el) => el.id });
    assert.deepEqual(outcomes(r), ['covered'], r.text);
    assert.equal(r.covers[0].name, 'Delete');

    const plain = await tapped(`<li id="a" onclick="buy('a')"><b>Rex</b></li>`, { target: 'li', key: (el) => el.id });
    assert.deepEqual(outcomes(plain), ['answered'], plain.text);
});

test('taps: one message that answers two taps is neither\'s', { skip: why }, async () =>
{
    const toast = (ids) => `${shop(...ids)}<script>buy = (id) => { if (id === '${ids[0]}') setTimeout(() =>
        document.body.insertAdjacentHTML('beforeend', '<div class="toast"><p class="said">Bought ' + id + '</p></div>'), 500); };</script>`;
    const options = { target: (n) => `li:nth-child(${n}) button`, count: 2, request: undefined };

    for (const [what, answered] of [
        ['shared words', (tap) => ({ selector: '.said', text: `Bought ${tap.key}` })],
        ['one element by two selectors', ({ n }) => n === 1 ? '.said' : 'p.said'],
        ['a message and what it is in', ({ n }) => n === 1 ? '.toast' : '.said'],
    ])
        assert.deepEqual(outcomes(await tapped(toast(['pet-10', 'pet-1']), { ...options, answered })), ['unclear', 'unclear'], what);

    const apart = await tapped(`${shop('pet-1', 'pet-2')}<script>buy = sold</script>`, { ...options, answered: (tap) => ({ selector: 'li', text: tap.n === 1 ? 'Sold' : 'Buy now! Sold' }) });
    assert.equal(apart.taps[0].outcome, 'answered', apart.text);
});

test('taps: an earlier run\'s late request is not a later run\'s', { skip: why }, async () =>
{
    const late = `${shop('a', 'b')}<script>const now = buy; let n = 0; buy = (id) => { if (id === 'b') now(id); else if (!n++) setTimeout(() => now(id), 1600); }</script>`;
    for (const [what, second] of [['the same key', KEY], ['another key', { key: (el) => el.parentNode.id }]])
        await on(late, async (page) =>
        {
            const press = (id, more) => taps(page, { ...QUICK, ...ALL, target: `#${id} button`, ...more });
            assert.deepEqual(outcomes(await press('a')), ['ignored']);
            const again = await press('a', second);
            assert.deepEqual(outcomes(again), ['unclear'], `${what}: ${again.text}`);
            assert.match(again.taps[0].why, /earlier run/);
            if (second === KEY)
                assert.deepEqual(outcomes(await press('b')), ['answered']);
        });
});

test('taps: the next finger waits for the last answer\'s second look', { skip: why }, async () =>
{
    const r = await tapped(`${shop('a', 'b', 'c')}<output></output><script>buy = (id) => { $('output').textContent = ''; setTimeout(() => { $('output').textContent = id; }, 80); }</script>`,
        { target: (n) => `li:nth-child(${n}) button`, count: 3, request: undefined, answered: (tap) => ({ selector: 'output', text: tap.key }) });
    assert.deepEqual(outcomes(r), ['answered', 'answered', 'answered'], r.text);
});

test('taps: a page\'s one tap may have a request that would be any tap\'s, with an answer', { skip: why }, async () =>
{
    const save = { key: undefined, request: (req) => req.url().endsWith('/save'), answered: () => '.sold' };
    const form = '<div id="save"><button onclick="buy(\'save\')">Save</button></div>';

    await on(form, async (page) =>
    {
        const press = () => taps(page, { target: 'button', ...QUICK, ...save });
        assert.deepEqual(outcomes(await press()), ['answered']);
        await page.evaluate(() => document.querySelector('.sold').remove());
        assert.deepEqual(outcomes(await press()), ['unclear']);
    });
    assert.deepEqual(outcomes(await tapped(form, { ...save, answered: undefined })), ['unclear']);
    assert.deepEqual(outcomes(await tapped(`${form}<script>setInterval(() => send('save'), 50)</script>`, save)), ['unclear']);
});

test('taps: a component\'s own button is the component', { skip: why }, async () =>
{
    const part = (inside) => `<x-buy id="host">${inside}</x-buy><script>$('x-buy').attachShadow({ mode: 'open' }).innerHTML = '<div><button style="width:200px;height:50px">Buy</button><slot></slot></div>';
        $('x-buy').onclick = () => { $('x-buy').className = 'done' }</script>`;
    const host = (html) => on(html, (page) => taps(page, { target: 'x-buy', ...QUICK, answered: () => '.done' }));

    assert.deepEqual(outcomes(await host(`<style>x-buy { display: block; width: 200px; height: 50px }</style>${part('')}`)), ['answered']);
    const slotted = await host(`<style>x-buy { display: block; width: 200px; height: 50px }</style>${part('<button style="position:absolute;top:0;left:0" onclick="event.stopPropagation()">Delete</button>')}`);
    assert.deepEqual(outcomes(slotted), ['covered'], slotted.text);
});

test('taps: two controls of one key are two things, if their requests and answers are', { skip: why }, async () =>
{
    const two = '<li id="a" style="display:flex"><button onclick="buy(\'like\')">Like</button><button onclick="buy(\'have\')">Buy</button></li><p id="like"></p><p id="have"></p>';
    const own = { target: (n) => `button:nth-of-type(${n})`, count: 2, request: (req, tap) => req.url().endsWith({ Like: '/like', Buy: '/have' }[tap.name] ?? '/none'),
                  answered: (tap) => tap.name === 'Like' ? '#like .sold' : '#have .sold' };
    const r = await tapped(`${two}<script>const now = buy; buy = (id) => setTimeout(() => now(id), 250)</script>`, own);
    assert.deepEqual(outcomes(r), ['answered', 'answered'], r.text);

    /* Like's finger lands on Buy, whose request is late; Buy is then dead. */
    const slid = await tapped(`${two}<script>let n = 0; const now = buy; buy = (id) => { if (!n++) setTimeout(() => now(id), 700) };
        during(() => { if (!n) $('button').style.order = 1 })</script>`, own);
    assert.deepEqual(outcomes(slid), ['moved', 'unclear'], slid.text);
});

test('taps: what one tap takes away does not answer another whose thing was in it', { skip: why }, async () =>
{
    const page = (redraw) => `<main><div id="list">${'<li id="a"><button onclick="send(\'a\')">Buy now!</button></li>'}</div></main><p id="b"><button onclick="send('b').then(() => $('#list').remove())">Clear</button></p>
        <script>if (${redraw}) setInterval(() => { const l = $('#list'); if (l) l.innerHTML = l.innerHTML; }, 60)</script>`;
    for (const redraw of [false, true])
    {
        const r = await tapped(page(redraw), { target: (n) => ['#a button', '#b button'][n - 1], count: 2, key: (el) => el.closest('[id]').id,
            answered: (tap) => ({ gone: tap.key === 'a' ? '#a' : '#list', still: 'main' }) });
        assert.deepEqual(outcomes(r), ['unclear', 'unclear'], r.text);
    }

    const apart = await tapped(`<main>${shop('a', 'b')}</main><script>buy = (id) => send(id).then(() => $('#' + id + ' button').remove())</script>`,
        { target: (n) => ['#a button', '#b button'][n - 1], count: 2, answered: (tap) => ({ gone: `#${tap.key} button`, still: 'main' }) });
    assert.deepEqual(outcomes(apart), ['answered', 'answered'], apart.text);
});

test('taps: a key that has a part of a common word is no less its own', { skip: why }, async () =>
{
    const r = await tapped(shop('no'), { request: (req, tap) => tap.key.includes(new URL(req.url()).pathname.split('/').pop()), answered: undefined });
    assert.deepEqual(outcomes(r), ['sent'], r.text);
});

/* A page from random parts, that keeps account of what each press did. What
   shows with no press, or takes back later, it never does where `answered' is
   all there is. */
const PARTS = `<ul></ul><div id="said"></div><script>
    const state = {}, log = [], no = (n) => P.includes(n);
    const draw = () => { $('ul').innerHTML = ['a', 'b', 'a2'].map((id) => '<li id="' + id + '"><button>Buy now!</button>' + (state[id] ? '<b class="sold">Sold</b>' : '') + '</li>').join(''); };
    const wire = () => document.querySelectorAll('button').forEach((b) => { b.onclick = () => press(b.parentNode.id); });
    const mark = (id, on) => { state[id] = on; const li = $('#' + id); li?.querySelector('.sold')?.remove(); if (on) li?.insertAdjacentHTML('beforeend', '<b class="sold">Sold</b>');
        $('#said ' + '.' + id)?.remove(); if (on) $('#said').insertAdjacentHTML('beforeend', '<p class="' + id + '">Bought ' + id + '</p>'); };
    const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
    let line = Promise.resolve();
    const press = (id) =>
    {
        const it = { id, at: Date.now(), acted: false, sent: null, ok: false };
        log.push(it);
        if (no('dead ' + id) || no('guard') && log.some((o) => o !== it && o.id === id && o.acted))
            return;
        it.acted = true;
        if (no('freeze')) { const end = Date.now() + 250; while (Date.now() < end); }
        const act = async () =>
        {
            if (no('late')) await wait(500);
            if (no('very late')) await wait(2000);
            if (no('early answer')) mark(id, true);
            it.sent = Date.now();
            const to = no('fails') ? 'bad' : no('is cut') ? 'cut' : no('hangs') && id === 'b' ? 'hang' : '';
            try { const res = await fetch('/buy/' + to + '?' + id, { method: 'POST' }); await res.text(); it.ok = res.ok; } catch { }
            if (no('slow')) await wait(700);
            if (!no('silent')) mark(id, it.ok);
            if (no('toast')) { const p = document.createElement('p'); p.className = 'over'; p.textContent = 'Bought ' + id; document.body.append(p); setTimeout(() => p.remove(), 400); }
            if (no('sends again')) setTimeout(() => fetch('/buy/?' + id, { method: 'POST' }).then(() => { it.ok = true; }), 500);
            if (no('moves')) $('ul').prepend($('ul').lastChild);
        };
        if (no('in a line')) line = line.then(act).then(() => wait(300)); else act();
    };
    draw(); wire();
    if (no('redraw')) setInterval(() => { draw(); setTimeout(wire, 40); }, 170);
    if (no('heartbeat')) setInterval(() => send('beat'), 90);
    if (no('polls')) setInterval(() => fetch('/buy/?a', { method: 'POST' }), 150);
    if (no('sold elsewhere')) setTimeout(() => mark('b', true), 500);
    if (no('fetches ahead')) addEventListener('pointerdown', (e) => fetch('/buy/?' + e.target.closest('li')?.id, { method: 'POST' }));
    </script>`;
const NAMES = ['dead a', 'dead b', 'guard', 'freeze', 'late', 'early answer', 'fails', 'is cut', 'hangs', 'silent', 'toast', 'sends again',
               'moves', 'in a line', 'redraw', 'heartbeat', 'polls', 'sold elsewhere', 'fetches ahead'];

const wrongly = async (seed) =>
{
    let x = seed * 7919 + 1;
    const roll = () => (x = x * 48271 % 2147483647) / 2147483647;
    roll();
    const parts = NAMES.filter(() => roll() < 0.2);
    const twice = roll() < 0.3, apart = roll() < 0.3, words = roll() < 0.3, how = words && roll() < 0.6 ? 2 : Math.floor(roll() * 4);
    const own = { request: (req, tap) => req.url().endsWith(`?${tap.key}`) };
    const [asks, given] = [['both', { ...own, ...ANSWERED }], ['request', own], ['answer', { ...ANSWERED }], ['any request', { request: (req) => req.method() === 'POST', ...ANSWERED }]][how];
    /* What another tap can be taken for takes more than one part. */
    if (apart && twice && roll() < 0.7)
        parts.push('guard', 'very late');
    if (words && given.answered)
    {
        given.answered = (tap) => ({ selector: '#said p', text: `Bought ${tap.key}` });
        if (roll() < 0.7)
            parts.push('dead a', 'slow');
    }
    /* By the page's word alone, nobody could tell of these. */
    const told = given.request ? parts : parts.filter((p) => !['sold elsewhere', 'late', 'very late', 'in a line', ...parts.includes('slow') ? ['early answer'] : []].includes(p));

    const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 700 } });
    try
    {
        const page = await context.newPage(), { port } = server.address();
        await page.route('**/parts', (r) => r.fulfill({ contentType: 'text/html', body: `${HEAD}<script>const P = ${JSON.stringify(told)}</script>${PARTS}` }));
        await page.goto(`http://127.0.0.1:${port}/parts`);
        const from = Date.now(), ids = twice ? ['a', 'a', 'b'] : roll() < 0.5 ? ['a', 'b', 'a2'] : ['a2', 'a', 'b'], runs = [];
        for (const some of apart ? ids.map((id) => [id]) : [ids])
        {
            const start = Date.now() - from;
            const { taps: got, text, wrong } = await taps(page, { target: (n) => `#${some[n - 1]} button`, count: some.length, ...KEY, ...given, seed,
                                                                  press: [60, 200], pace: [350, 500], reach: [60, 200], late: 400, wait: 1500 });
            got.forEach((t) => { t.atMs += start; });
            runs.push({ got, text, wrong });
        }
        const r = { taps: runs.flatMap((o) => o.got), wrong: runs.flatMap((o) => o.wrong), text: runs.map((o) => o.text).join('\n') };
        const [log, state] = await page.evaluate(() => [window.eval('log'), window.eval('state')]);
        const lifts = r.taps.map((t) => t.target ? from + t.atMs + t.pressMs : Infinity);
        const false_ = r.taps.filter((t, i) =>
        {
            if (r.wrong.includes(t))
                return false;
            const did = log.find((p) => p.id === t.target.key && p.at >= lifts[i] - 20 && p.at < (lifts[i + 1] ?? Infinity) - 20);
            return !did?.acted || given.request && (!did.ok || did.sent - lifts[i] > 450) || given.answered && !((did.ok || !given.request) && state[did.id]);
        });
        return { fine: r.taps.length - r.wrong.length, false_: false_.map((t) => `seed ${seed} (${told}; ${asks}${twice ? ', a twice' : ''}${apart ? ', a run each' : ''}${words ? ', by words' : ''}): ${r.text}\n${JSON.stringify(log)}`) };
    }
    finally
    {
        await context.close();
    }
};

test('taps: no page of random parts gets a fine for a press that did not do it', { skip: why }, async () =>
{
    const seeds = process.env.TAPS_SEEDS?.split('-').map(Number) ?? [33, 72], all = [];
    for (let s = seeds[0]; s <= seeds[1]; s += 10)
        all.push(...await Promise.all(Array.from({ length: Math.min(10, seeds[1] - s + 1) }, (_, i) => wrongly(s + i))));
    assert.deepEqual(all.flatMap((r) => r.false_), []);
    /* Calling everything unclear would pass too. */
    assert.ok(all.reduce((n, r) => n + r.fine, 0) >= all.length / 2, `${all.reduce((n, r) => n + r.fine, 0)} fine`);
});

test('taps: a page that sends thousands alike holds up no tap', { skip: why }, async () =>
{
    const r = await tapped(`${shop('a', 'b', 'c')}<script>const body = 'x'.repeat(1024);
        buy = (id) => { sold(id); if (id === 'a') for (let n = 0; n < 8000; n++) fetch('/buy/log', { method: 'POST', body }).then((r) => r.text()); }</script>`,
        { target: (n) => `li:nth-child(${n}) button`, count: 3, request: undefined, wait: 14000 });
    assert.deepEqual(outcomes(r), ['answered', 'answered', 'answered'], r.text);
});

/* Every reply's times the same, as by a clock too coarse to tell them apart. */
const coarsely = (page) =>
{
    page.on('request', (req) => { const real = req.timing; req.timing = () => { const t = real.call(req); return t.responseStart < 0 ? t : { ...t, requestStart: 1, responseStart: 2 }; }; });
    const context = page.context(), open = context.newCDPSession;
    context.newCDPSession = async (...args) =>
    {
        const chrome = await open.apply(context, args), { on: hear } = chrome;
        chrome.on = (name, f) => hear.call(chrome, name, name !== 'Network.responseReceived' ? f
            : (e) => f({ ...e, response: { ...e.response, timing: { ...e.response.timing, sendStart: 1, receiveHeadersEnd: 2 } } }));
        return chrome;
    };
};

test('taps: of requests with the same times, more than the browser told of, none is known', { skip: why }, async () =>
{
    for (const [id, apart] of [['a', 0], ['drip', 30]])
        await on(`${shop('a')}<script>const w = new Worker(URL.createObjectURL(new Blob(['onmessage = () => fetch("' + location.origin + '/buy/${id}", { method: "POST", headers: { "x-for": "a" } }).then((r) => r.text())'])));
            $('button').onmouseup = () => { w.postMessage(1); }; buy = () => { setTimeout(() => send('${id}').then((r) => r.text()), ${apart}); };</script>`, async (page) =>
        {
            coarsely(page);
            const r = await taps(page, { target: 'button', ...QUICK, ...KEY, reach: 300, request: (req, tap) => req.headers()['x-for'] === tap.key });
            assert.deepEqual(outcomes(r), ['unclear'], `${id}: ${r.text}`);
        });
});

/* A page that sends one address requests that only a header, the body or the
   frame tells apart, from the page, a frame or a worker, whose requests the
   browser doesn't time. `own' are what `request' takes: with a dead button,
   all begun before the click. */
const twins = async (seed, live) =>
{
    let x = seed * 6007 + 3;
    const roll = () => (x = x * 48271 % 2147483647) / 2147483647, one = (all) => all[Math.floor(roll() * all.length)];
    roll();
    const by = one(['header', 'body', 'frame']), routed = one(['', 'continue', 'fulfill']), shown = roll() < 0.4, blob = by !== 'body' && roll() < 0.3, coarse = !live && roll() < 0.3;
    const send = (own, from) =>
    {
        const init = { method: 'POST', headers: by === 'header' ? { 'x-for': own ? 'a' : 'log' } : {}, body: by === 'body' ? own ? 'for a' : 'for log' : 'same' };
        const of = by === 'frame' && own ? 'frames.a' : 'window';
        return `${of}.${from === 'worker' ? 'work.postMessage' : 'send'}(['/buy/${one(['', 'late'])}', ${JSON.stringify(init)}, ${blob}]);`;
    };
    const on_ = { pointerdown: '', pointerup: '', mouseup: '', click: '' }, begun = [];
    const add = (own, from, at, ms = 0) => { begun.push(`${own ? 'own' : 'other'} from ${from} on ${at}${ms ? ` + ${ms}` : ''}`); on_[at] += ms ? `setTimeout(() => { ${send(own, from)} }, ${ms});` : send(own, from); };
    if (live)
        add(true, 'page', 'click');
    else
        for (let n = 1 + Math.floor(roll() * 2); n; n--)
            add(true, one(['page', 'worker', 'worker']), one(['pointerdown', 'pointerup', 'mouseup', 'mouseup']));
    for (let n = 1 + Math.floor(roll() * 3); n; n--)
        add(false, one(['page', 'page', 'worker']), one(Object.keys(on_)), one([0, 0, 0, 5, 40]));
    const fit = { header: (req, tap) => req.headers()['x-for'] === tap.key, body: (req, tap) => req.postData() === `for ${tap.key}`,
                  frame: (req, tap) => req.frame().name() === tap.key }[by];

    const html = `${HEAD}${shop('a')}<iframe name="a" src="/next"></iframe><script>buy = () => {};
        const ready = (w) => { w.send = ([to, init, blob]) => w.fetch(to, blob ? { ...init, body: new Blob([init.body]) } : init).catch(() => {}); w.work = new w.Worker(URL.createObjectURL(new Blob([
            'onmessage = ({ data: [to, init, blob] }) => fetch("' + location.origin + '" + to, blob ? { ...init, body: new Blob([init.body]) } : init).catch(() => {})']))); };
        ready(window); $('iframe').onload = () => { ready(frames.a); setTimeout(() => { window.set = true; }, 100); };
        ${Object.entries(on_).map(([type, js]) => `$('button').addEventListener('${type}', () => { ${js}${shown && type === 'click' ? 'setTimeout(() => sold("a"), 20);' : ''} });`).join('\n')}</script>`;
    /* Many at once, and `on' serves one page at a time. */
    return on('', async (page) =>
    {
        await page.route('**/twins', (r) => r.fulfill({ contentType: 'text/html', body: html }));
        await page.goto('/twins');
        if (routed)
            await page.route('**/buy/*', (r) => routed === 'continue' ? r.continue() : r.fulfill({ body: 'ok' }));
        await page.waitForFunction('window.set');
        if (coarse)
            coarsely(page);
        let began = 0;
        page.on('request', (req) => { began += Number(req.url().includes('/buy/') && fit(req, { key: 'a' })); });
        const r = await taps(page, { target: 'button', ...QUICK, ...KEY, request: (req, tap) => req.url().includes('/buy/') && fit(req, tap), answered: shown ? () => '.sold' : undefined });
        return { outcome: r.taps[0].outcome, began, text: `seed ${seed}, by ${by}${routed && `, ${routed}`}${blob ? ', blobs' : ''}${coarse ? ', a coarse clock' : ''}: ${begun.join('; ')}\n${r.text}` };
    });
};

/* A page with only its answer to go by, that shows it at the click and, unless
   it's `live', takes it back when the reply says so. It asked the same address
   before the finger came down, from any of its parts. */
const takenBack = async (seed, live) =>
{
    let x = seed * 7001 + 5;
    const roll = () => (x = x * 48271 % 2147483647) / 2147483647, one = (all) => all[Math.floor(roll() * all.length)];
    roll();
    const PARTS_ = ['window', 'frames.a'], ask = (how, part) => `${part}.${how}('/buy/${live ? 'slow' : 'badslow'}')`;
    const before = Array.from({ length: Math.floor(roll() * 3) }, () => ask(one(['page', 'worker']), one(PARTS_)));
    const [press, how, part, ms, routed] = [one(['pointerdown', 'pointerup', 'mouseup', 'click', 'click']), one(['page', 'worker', 'worker']), one(PARTS_), one([0, 0, 5, 40]), roll() < 0.3];
    const html = `${HEAD}${shop('a')}<iframe name="a" src="/next"></iframe><script>buy = sold;
        const ready = (w) => { w.page = (to) => w.fetch(to, { method: 'POST' }).then((r) => r.ok); w.worker = (to) => new Promise((ok) => { const k = new w.Worker(URL.createObjectURL(new Blob([
            'fetch("' + location.origin + to + '", { method: "POST" }).then((r) => postMessage(r.ok))']))); k.onmessage = (e) => ok(e.data); }); };
        ready(window); $('iframe').onload = () => { ready(frames.a); window.set = true; setTimeout(() => { ${before.join('; ')} }, 300); };
        $('button').addEventListener('${press}', () => setTimeout(() => ${ask(how, part)}.then((ok) => { if (!ok) $('.sold').remove(); }), ${ms}));</script>`;
    return on('', async (page) =>
    {
        await page.route('**/back', (r) => r.fulfill({ contentType: 'text/html', body: html }));
        await page.goto('/back');
        if (routed)
            await page.route('**/buy/*', (r) => r.continue());
        await page.waitForFunction('window.set');
        let began = 0;
        page.on('request', () => { began++; });
        const r = await taps(page, { target: 'button', ...QUICK, ...KEY, ...ANSWERED, reach: 1000, wait: 2000 });
        return { outcome: r.taps[0].outcome, began, text: `seed ${seed}: before: ${before}; ${ask(how, part)} on ${press} + ${ms}${routed ? ', routed' : ''}\n${r.text}` };
    });
};

test('taps: no request the browser didn\'t time, or another\'s time, makes a dead tap fine', { skip: why }, async () =>
{
    const [from, to] = process.env.TAPS_SEEDS?.split('-').map(Number) ?? [1, 40];
    for (const page of [twins, takenBack])
    {
        const dead = [], live = [];
        for (let s = from; s <= to; s += 10)
            await Promise.all(Array.from({ length: Math.min(10, to - s + 1) }, async (_, i) => { dead.push(await page(s + i, false)); live.push(await page(s + i, true)); }));
        assert.deepEqual(dead.filter((r) => r.outcome === 'answered' || r.outcome === 'sent').map((r) => r.text), []);
        assert.deepEqual(dead.filter((r) => !r.began).map((r) => r.text), []);
        assert.deepEqual(live.filter((r) => r.outcome !== 'answered' && r.outcome !== 'sent').map((r) => r.text), []);
    }
});

test('taps: refuses what it could not do', { skip: why }, async () =>
{
    const refused = (options, how) => assert.rejects(tapped(shop('a'), options), how);
    await refused({ target: undefined }, /no target/);
    await refused({ count: 0 }, /count is how many/);
    await refused({ press: [90, 40] }, /press is milliseconds/);
    await refused({ late: -1 }, /late is milliseconds/);
    await refused({ key: () => null }, /key gave no string/);
    await refused({ answered: () => 7 }, /answered gives a CSS selector/);
    await refused({ request () { throw new Error('mine'); } }, /mine/);
    await assert.rejects(on(shop('a'), (page) => taps(page, { target: 'button' }), { hasTouch: false }), /has no touch/);
    await assert.rejects(on('<iframe srcdoc="<button>Buy</button>"></iframe>', async (page) =>
        taps(page, { target: page.frameLocator('iframe').locator('button'), ...QUICK })), /in an iframe/);
});
