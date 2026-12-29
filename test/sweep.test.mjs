/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * sweep(), in Playwright's Chromium, on pages answered from here. Without
 * Chromium they skip, saying so. A page answered 304 is looked at in its
 * Firefox too, if it's installed: Chromium says 200 of one.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { sealed, shoot, sweep } from '../node/index.mjs';

let chromium = null, why = false;
const engines = [];

try
{
    const { chromium: c, firefox } = await import('playwright');
    chromium = c;
    await fs.access(chromium.executablePath());
    engines.push(chromium);
    await fs.access(firefox.executablePath()).then(() => engines.push(firefox), () => {});
}
catch (e)
{
    why = `no Playwright Chromium (${e.message.split('\n')[0]})`;
}

let seal, browser, dir;

before(async () =>
{
    if (why)
        return;
    seal = await sealed();
    browser = await chromium.launch({ env: seal.env });
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-sweep-'));
});

after(async () =>
{
    await browser?.close();
    await seal?.close();
    if (dir)
        await fs.rm(dir, { recursive: true });
});

/* `site' is each page's body by its name, or what to answer instead. */
const over = async (site, options = {}, more = {}, act = sweep) =>
{
    const context = await browser.newContext({ baseURL: 'http://site.test' });

    try
    {
        await context.route('**/*', (r) =>
        {
            const it = site[decodeURIComponent(new URL(r.request().url()).pathname.slice(1))] ?? { status: 404, body: 'Not here' };
            return r.fulfill(typeof it === 'string' ? { contentType: 'text/html', body: `<!doctype html><html lang="en"><title>t</title>
                <style>body { margin: 20px; font: 16px/1.4 sans-serif; color: #222; background: #fff }</style>${it}` } : it);
        });
        return await act(context, Object.keys(site).map((name) => ({ name, url: `/${name}`, ...more[name] })), options);
    }
    finally
    {
        await context.close();
    }
};
const brief = (list) => list.map((f) => `${f.kind} ${f.pages} ${f.where}`);
const CUT = '<div style="width:60px;overflow:hidden;white-space:nowrap">Words cut off here</div>';
const photo = (n) => `<ul>${'<li style="display:flex;align-items:start;gap:8px"><i class="photo" style="flex:none;width:SIZEpx;height:SIZEpx;background:teal"></i><b>Name</b></li>'.repeat(3)}</ul>`.replaceAll('SIZE', n);

test('sweep: a fault in many views is said once, with where and a small picture', { skip: why }, async () =>
{
    const out = path.join(dir, 'out');
    const { faults, fresh, text, views } = await over(
        { a: CUT, b: `<p>Fine</p>${CUT}`, c: '<style>@media (max-width: 500px) and (prefers-color-scheme: dark) { p { width: 900px } }</style><p>Wide</p>', d: '<p>Fine</p>' },
        { widths: [320, 800], themes: ['light', 'dark'], out });

    assert.equal(views, 16);
    assert.deepEqual(brief(faults), ['cut a,b 320, 800 px', 'outside c 320 px, dark']);
    assert.deepEqual(fresh, faults);
    assert.match(text, /^2 new, 0 known, 0 gone; 16 views of 4 pages/);

    const png = await fs.readFile(faults[0].crop);
    assert.equal(png.readUInt32BE(16), 60 + 2 * 12);
    assert.ok(png.readUInt32BE(20) < 60);
    assert.equal((await fs.readdir(path.join(out, 'crops'))).length, 2);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(out, 'report.json'), 'utf8')).faults, faults);
});

test('sweep: a crop shows the fault wherever on the page it is', { skip: why }, async () =>
{
    const red = '<p style="width:60px;height:22px;overflow:hidden;white-space:nowrap;background:red;color:red">Words cut off here</p>';
    const out = path.join(dir, 'where');

    for (const page of [`<div style="height:2500px"></div>${red}<div style="height:2500px"></div>`, `<div style="height:2500px"></div><div style="position:fixed;bottom:0">${red}</div>`,
                        `<div style="height:2500px"></div><div style="position:fixed;bottom:0">${red}</div><script>scrollTo(0, 700)</script>`,
                        `<div style="height:2500px"></div>${red}<div style="height:2500px"></div><script>scrollTo(0, 700)</script>`,
                        `<div style="height:200px;overflow:auto"><div style="height:2500px"></div>${red}</div>`])
    {
        const { faults } = await over({ a: page }, { widths: [400], kinds: ['cut'], out });
        const viewer = await browser.newPage();
        const middle = await viewer.evaluate(async (src) =>
        {
            const picture = Object.assign(new Image(), { src });
            await picture.decode();
            const at = new OffscreenCanvas(1, 1).getContext('2d');
            at.drawImage(picture, -picture.width >> 1, -picture.height >> 1);
            return [...at.getImageData(0, 0, 1, 1).data];
        }, `data:image/png;base64,${(await fs.readFile(faults[0].crop)).toString('base64')}`);
        await viewer.close();
        assert.deepEqual(middle, [255, 0, 0, 255]);
    }
});

test('sweep: what should be the same on each page, and isn\'t', { skip: why }, async () =>
{
    const groups = { 'a row\'s photo': '.photo', 'a row\'s name': 'li b, li b span' };
    const differs = async (site) => (await over(site, { widths: [320, 800], groups })).faults.map((f) => [f.id, f.detail, f.where]);

    assert.deepEqual(await differs({ home: photo(120), pet: photo(48) }),
        [['differs a row\'s photo: size', 'size 120 x 120 px on home; 48 x 48 px on pet', '320, 800 px']]);
    assert.deepEqual((await differs({ a: photo(120), b: photo(48) + photo('48.6') })).map(([, d]) => d), ['size 120 x 120 px on a; 48 x 48 px on b']);
    assert.deepEqual((await differs({ a: photo(48), b: photo(48).replaceAll('gap:8px', 'gap:14px').replaceAll('<b>', '<b style="font-size:20px">') })).map(([, d]) => d),
        ['gap 8 px on a; 14 px on b', 'height 22 px on a; 28 px on b', 'text size 16 px on a; 20 px on b']);

    for (const [what, a, b] of [
        ['the same', photo(48), photo(48)],
        ['a part of a pixel, and not all alike', photo(48), photo('48.6') + photo(48)],
        ['a name in two lines, in a line of its own', photo(48).replaceAll('<b>', '<b><span>').replaceAll('</b>', '</span></b>'), photo(48).replaceAll('<b>', '<b><span>').replaceAll('Name', 'A<br>name')],
        ['a name in two lines', photo(48), photo(48).replaceAll('Name', 'A<br>name')],
        ['names of other lengths', photo(48), photo(48).replaceAll('Name', 'A longer one')],
        ['not on this page', photo(48), '<p>None</p>'],
        ['of any size on one page', photo(48), photo(48) + photo(90)],
    ])
        assert.deepEqual(await differs({ a, b }), [], what);
    const wide = (n, m) => `<style>@media (min-width: 500px) { .photo { width: ${m}px !important; height: ${m}px !important } }</style>${photo(n)}`;
    assert.deepEqual((await differs({ a: wide(64, 120), b: wide(48, 48) })).map(([, ...d]) => d),
        [['size 64 x 64 px on a; 48 x 48 px on b (320 px); 120 x 120 px on a; 48 x 48 px on b (800 px)', '320, 800 px']]);
    /* A tall button is one line high all the same. */
    const button = (h) => photo(48).replaceAll('<b>', `<b style="height:${h}px;box-sizing:border-box;padding:10px 0">`);
    assert.deepEqual((await differs({ a: button(44), b: button(64) })).map(([, d]) => d), ['height 44 px on a; 64 px on b']);
    /* Within a pixel of one but not of the other, whichever page is first. */
    const near = Object.entries({ a: photo(48), b: photo(49), c: photo(50) });
    for (const pages of [near, [near[1], near[0], near[2]], [...near].reverse()])
        assert.match((await differs(Object.fromEntries(pages))).map(([, d]) => d).join(), /^size .*48 x 48 px on (a, b|b, a)/);
    /* Not alike among themselves, in any order, so nothing to compare. */
    for (const sizes of [[49, 48, 50], [48, 49, 50]])
        assert.deepEqual(await differs({ a: sizes.map(photo).join(''), b: photo(60) }), [], sizes);
    /* One width against itself, not against another. */
    const each = `<style>@media (max-width: 500px) { .photo { width: 30px !important } }</style>${photo(48)}`;
    assert.deepEqual(await differs({ a: each, b: each }), []);
});

test('sweep: only what isn\'t in the saved list is new', { skip: why }, async () =>
{
    const known = path.join(dir, 'known.json');
    const row = (words) => `<li style="width:60px;overflow:hidden;white-space:nowrap">${words}</li>`;
    const go = (list, options) => over({ a: `<ul>${list.map(row).join('')}</ul>` }, { widths: [400], known, ...options });

    await assert.rejects(go(['Ann'], {}), /ENOENT/);
    await go(['Ann', 'A name far too long for it'], { save: true });

    const same = await go(['Another one too long for it', 'Bo', 'Cy'], {});
    assert.deepEqual([same.faults.length, same.fresh, same.gone], [1, [], []], 'in another row');
    assert.equal(same.text, `0 new, 1 known, 0 gone; 1 views of 1 pages in ${Math.round(same.ms / 1000)} s`);

    const more = await over({ a: `<ul>${row('A name far too long for it')}</ul>${CUT}` }, { widths: [400], known });
    assert.deepEqual([more.faults.length, more.fresh.map((f) => f.name)], [2, ['Words cut off here']]);

    const fixed = await go(['Ann'], {});
    assert.deepEqual([fixed.fresh, fixed.gone.length], [[], 1]);
});

test('sweep: what the saved list tells apart', { skip: why }, async () =>
{
    const known = path.join(dir, 'apart.json');
    const groups = { photo: '.photo' };
    const nav = (...words) => `<nav><ul>${words.map((w) => `<li>${w}</li>`).join('')}</ul></nav>`;
    const fresh = async (was, is) =>
    {
        const saved = await over(was, { widths: [400], known, groups, save: true });
        assert.deepEqual(saved.fresh, [], 'what is saved is not new');
        return (await over(is, { widths: [400], known, groups })).fresh.map((f) => f.kind);
    };

    assert.deepEqual(await fresh({ a: nav('undefined', 'Two') }, { a: nav('undefined', 'NaN') }), ['broken'], 'another item of a menu');
    assert.deepEqual(await fresh({ a: '<p>Hello undefined</p>' }, { a: '<p>Hello {{name}}</p>' }), ['broken'], 'another word');
    const three = { a: photo(100), b: photo(100), c: photo(48) };
    assert.deepEqual(await fresh(three, { ...three, c: photo(10) }), ['differs'], 'further off');
    assert.deepEqual(await fresh(three, { ...three, b: photo(48) }), ['differs'], 'another page too');
    assert.deepEqual(await fresh(three, { a: three.a, c: three.c }), [], 'a page less');
});

test('sweep: each view is a page just loaded, to its real end', { skip: why }, async () =>
{
    const toggle = `<button onclick="this.nextElementSibling.hidden ^= 1">Menu</button><div hidden>${CUT}</div>`;
    const { faults } = await over({ hash: toggle, smooth: '<style>html { scroll-behavior: smooth }</style><p style="height:2000px">Down</p><p>Low</p><script>onscroll = () => { if (scrollY > 900) document.querySelector("p + p").textContent = "Total NaN"; }</script>' },
        { widths: [400, 500, 600] }, { hash: { url: '/hash#top', open: (page) => page.click('button') } });

    assert.deepEqual(brief(faults), ['cut hash 400, 500, 600 px', 'broken smooth 400, 500, 600 px']);

    const { faults: [moved] } = await over({ app: '<script>setTimeout(() => location.replace("#/login"))</script>' }, { widths: [400] }, { app: { url: '/app#/mine' } });
    assert.equal(moved.detail, '/app#/mine: went to /app#/login');
});

test('sweep: refuses what can\'t work before it loads a page', { skip: why }, async () =>
{
    let asked = 0;
    const bad = { ignore: [{ selector: 'p', kind: 'cut' }] };

    await assert.rejects(over({ a: '<p>Fine</p>', get b () { asked++; return ''; } }, { widths: [400] }, { a: bad, b: {} }), /needs a reason/);
    assert.equal(asked, 0);
    await assert.rejects(sweep({ browser: () => ({ browserType: () => ({ name: () => 'firefox' }) }) }, [{ name: 'a', url: '/' }], { textSizes: [200] }), /only Chromium/);

    const fox = { browser: () => ({ browserType: () => ({ name: () => 'firefox' }) }) };
    await assert.rejects(over({ a: '<p>Fine</p>' }, { textSizes: [200] }, { a: { context: fox } }), /only Chromium/);

    const known = path.join(dir, 'kept.json');
    await fs.writeFile(known, '["a: cut"]');
    for (const none of ['widths', 'themes', 'textSizes', 'kinds'])
        await assert.rejects(over({ a: CUT }, { known, save: true, [none]: [] }), new RegExp(`${none} is empty`));
    assert.equal(await fs.readFile(known, 'utf8'), '["a: cut"]');
});

test('sweep: a crop puts back every scroller it moved', { skip: why }, async () =>
{
    const cut = (words) => `<p style="width:60px;overflow:hidden;white-space:nowrap">${words}</p>`;
    const list = `<div id="list" style="height:200px;overflow:auto">${cut('First of the words')}<div style="height:900px"></div>${cut('Last of the words')}</div>`;

    const { faults } = await over({ a: `${list}<p id="down" style="height:2000px">Down</p><script>addEventListener('scroll', () =>
        { if (scrollY > 900) document.querySelector('#down').textContent = 'list at ' + document.querySelector('#list').scrollTop + ' undefined'; })</script>` },
        { widths: [400], out: path.join(dir, 'nested') });
    assert.deepEqual(faults.map((f) => f.name), ['First of the words', 'Last of the words', 'list at 0 undefined']);
});

test('sweep: taking crops changes nothing else', { skip: why }, async () =>
{
    const site = { a: `<div style="position:fixed;left:1500px"><input aria-label="Find" placeholder="Search by name, color or breed" style="width:80px"></div>${CUT}`,
        b: `<p>Top</p><div style="height:2000px"></div>${CUT.replace('Words', 'Others')}<script>onscroll = () => { if (scrollY > 900) document.querySelector('p').textContent = 'Total NaN'; }</script>` };
    const kinds = async (options) => (await over(site, { widths: [400], ...options })).faults.map((f) => f.kind);

    assert.deepEqual(await kinds({ out: path.join(dir, 'far') }), await kinds({}));
});

test('sweep: a page that can\'t be looked at is always new', { skip: why }, async () =>
{
    const known = path.join(dir, 'broken.json');
    const site = { gone: { status: 500, body: '' }, moved: '<script>history.replaceState(0, "", "/fine")</script>', shut: '<p>Shut</p>', fine: '<p>Fine</p>' };
    const more = { shut: { open: async () => { throw new Error('\x1b[2mno menu\nat all'); } } };
    const run = (options) => over(site, { widths: [400], known, ...options }, more);

    /* And a list saved without it would forget what it had. */
    await fs.writeFile(known, '["page: page /shut"]');
    assert.match((await run({ save: true })).text, /not saved/);
    assert.equal(await fs.readFile(known, 'utf8'), '["page: page /shut"]');
    const { fresh } = await run({});
    assert.deepEqual(fresh.map((f) => [f.kind, f.pages[0], f.detail]),
        [['page', 'gone', '/gone: answered 500'], ['page', 'moved', '/moved: went to /fine'], ['page', 'shut', '/shut: no menu']]);
});

/* A page that leaves, by `how', while the first thing after `open' is asked of it. */
const leaves = (how) => ({ open: async (page) =>
{
    const { evaluate } = page;
    page.evaluate = () =>
    {
        page.evaluate = evaluate;
        return Promise.all([page.evaluate(() => new Promise(() => {})), page.evaluate(how)]);
    };
} });
const LEAVING = { gone: leaves(() => { location = '/fine?a=1#b'; }), far: leaves(() => { location = 'http://login.test/fine'; }), again: leaves(() => { location.reload(); }) };
const LEFT = { gone: 'went to /fine?a=1#b', far: 'went to http://login.test/fine', again: 'loaded again while it was looked at' };

test('sweep, shoot: a page that leaves while it\'s looked at is told by where it went', { skip: why }, async () =>
{
    const site = { gone: '<p>Here</p>', far: '<p>Here</p>', again: '<p>Here</p>', fine: '<p>Fine</p>' };
    const { faults } = await over(site, { widths: [400] }, LEAVING);
    assert.deepEqual(faults.map((f) => f.detail), Object.entries(LEFT).map(([name, went]) => `/${name}: ${went}`));

    const { views } = await over(site, { widths: [400], out: path.join(dir, 'left') }, LEAVING, shoot);
    assert.deepEqual(views.map((v) => [v.page, v.failed]), [...Object.entries(LEFT), ['fine', null]]);
});

test('sweep: a page answered 304 is no fault if the browser has it already, and one if not', { skip: why }, async (t) =>
{
    const answers = [];
    const server = createServer((req, res) =>
    {
        answers.push(req.url === '/never' || req.headers['if-none-match'] === '"1"' ? 304 : 200);
        res.writeHead(answers.at(-1), { ETag: '"1"', 'Cache-Control': 'no-cache', 'Content-Type': 'text/html' });
        res.end(answers.at(-1) === 200 ? '<!doctype html><html lang="en"><title>t</title><p>Fine</p>' : undefined);
    });
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    t.after(() => server.close());

    for (const engine of engines)
        await t.test(engine.name(), async () =>
        {
            answers.length = 0;
            const own = await engine.launch({ env: seal.env });
            try
            {
                const look = async (name) => (await sweep(await own.newContext(), [{ name, url: `http://127.0.0.1:${server.address().port}/${name}` }], { widths: [390, 1280] })).faults;
                assert.deepEqual(await look('tag'), []);
                assert.ok(answers.includes(304), `${answers}`);
                assert.deepEqual((await look('never')).map((f) => f.kind), ['page']);
            }
            finally
            {
                await own.close();
            }
        });
});

test('sweep: goes by the address asked for, and not by where it came', { skip: why }, async () =>
{
    const { faults } = await over({ 'in/here': '<p>Fine</p>', away: '<script>if (location.host === "site.test") location.replace("http://login.test/away")</script>' },
        { widths: [400] }, { 'in/here': { url: 'in/here' } });
    assert.deepEqual(faults.map((f) => f.detail), ['/away: went to http://login.test/away']);

    /* Taken off or added to, an address is still the one asked for. */
    const query = (to) => over({ a: `<script>history.replaceState(0, '', '/a${to}')</script>` }, { widths: [400] }, { a: { url: '/a?view=billing' } });
    assert.deepEqual((await query('?view=login')).faults.map((f) => f.detail), ['/a?view=billing: went to /a?view=login']);
    assert.equal((await over({ a: '<script>history.replaceState(0, "", "/a?tag=red&tag=blue")</script>' }, { widths: [400] }, { a: { url: '/a?tag=red%2Cblue' } })).faults.length, 1);
    for (const fine of ['', '?tab=1&view=billing'])
        assert.deepEqual((await query(fine)).faults, []);
});

test('sweep: a page that wasn\'t looked at says nothing of what it had', { skip: why }, async () =>
{
    const known = path.join(dir, 'silent.json');
    const ignore = [{ selector: 'div', kind: 'cut', reason: 'it scrolls by' }];
    const options = { widths: [400], known, groups: { 'b photo': '.photo', words: '.words', old: '.old' } };
    const site = { a: `${photo(48)}<p>Hello undefined</p>`, b: `${photo(120)}<p>Total NaN</p><b class="words">Words</b>${CUT}`, c: photo(90),
        /* Names with what comes between names in the list. */
        'b: c': '<p>Hello undefined</p>', 'c 1, b': photo(70) };

    await over(site, { ...options, save: true });
    const { fresh, gone } = await over({ a: '<p>Fine</p>', b: { status: 500, body: '' }, c: photo(90), 'b: c': '<p>Fine</p>', 'c 1, b': '<p>Fine</p>' }, { ...options, ignore });
    assert.deepEqual(fresh.map((f) => f.kind), ['page']);
    assert.deepEqual(gone, ['a: broken undefined body > p', 'b: c: broken undefined body > p', 'differs: b photo: size: a 48 x 48, c 1, b 70 x 70',
        'differs: b photo: size: a 48 x 48, c 90 x 90', 'differs: b photo: size: c 1, b 70 x 70, c 90 x 90']);
});

test('sweep: at the browser\'s larger text, and with a menu open', { skip: why }, async () =>
{
    const { faults } = await over({
        text: '<p style="font-size:1rem;width:200px;height:26px;overflow:hidden;line-height:1.4">Some words here now</p>',
        menu: `<body onscroll="document.querySelector('p').textContent = 'undefined'"><button style="font-size:16px;min-height:30px" onclick="this.nextElementSibling.hidden = false">Menu</button><div hidden>${CUT}</div><p style="height:2000px">Scrolled</p>`,
    }, { widths: [400], textSizes: [100, 200] }, { menu: { open: (page) => page.click('button') } });

    assert.deepEqual(brief(faults), ['cut text 400 px, 200% text', 'cut menu 400 px']);

    /* A picture of a long page puts the size back. */
    const { faults: [small] } = await over({ a: '<p style="height:3000px">Fine</p>' }, { widths: [400], textSizes: [200] }, { a: { open: (page) => page.screenshot({ fullPage: true }) } });
    assert.match(small?.detail ?? '', /its text didn't stay at 200%/);

    /* A part of a pixel, for either of its two sizes, is refused. */
    assert.deepEqual((await over({ a: '<p>Fine</p>' }, { widths: [400], textSizes: [110, 125, 150] })).faults, []);
});

test('sweep: what comes in moving has stopped first', { skip: why }, async () =>
{
    const { faults, notes } = await over({ a: '<style>@keyframes in { from { width: 50px } }</style><p style="overflow:hidden;white-space:nowrap;animation:in .5s">Words here</p>' }, { widths: [400] });
    assert.deepEqual([faults, notes], [[], []]);
});

test('sweep: a page that failed does nothing to the next, and one that never comes is given up', { skip: why }, async () =>
{
    /* Its steps go on after it has failed. */
    const late = async (page) =>
    {
        setTimeout(() => page.evaluate((cut) => { document.body.innerHTML = cut; }, CUT).catch(() => {}), 1200);
        throw new Error('no menu');
    };
    const { faults } = await over({ a: '<p>Fine</p>', b: `<p>Fine</p><script>onload = () => { document.body.animate([{ opacity: 1 }, { opacity: 1 }], 2500); };</script>` }, { widths: [400] }, { a: { open: late } });
    assert.deepEqual(brief(faults), ['page a 400 px']);

    const never = await browser.newContext({ baseURL: 'http://site.test' });
    never.setDefaultNavigationTimeout(0);
    await never.route('**/*', () => {});
    const { faults: [slow] } = await sweep(never, [{ name: 'a', url: '/' }], { widths: [400] });
    await never.close();
    assert.match(slow.detail, /30000ms/);
});

test('sweep: a page seen by somebody else', { skip: why }, async () =>
{
    const guest = await browser.newContext();

    await guest.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html>${CUT}` }));
    const { faults } = await over({ mine: '<p>Fine</p>', theirs: '<p>Fine</p>' }, { widths: [400] },
                                  { theirs: { context: guest, url: 'http://site.test/theirs' } });
    assert.deepEqual(brief(faults), ['cut theirs 400 px']);
    assert.equal(guest.pages().length, 0);

    guest.newCDPSession = async () => { throw new Error('no session'); };
    const { faults: [shut] } = await over({ a: '<p>Fine</p>' }, { widths: [400, 500], textSizes: [200] }, { a: { context: guest } });
    assert.match(shut.detail, /no session/);
    assert.equal(guest.pages().length, 0);
    await guest.close();
});

test('sweep: an ignore or a group that nothing anywhere is in is a fault', { skip: why }, async () =>
{
    const ignore = [{ selector: 'div', kind: 'cut', reason: 'it scrolls by' }, { selector: '.old', kind: 'cut', reason: 'long fixed' },
                    { selector: 'p', kind: 'contrast', reason: 'long fixed too' }];
    const { faults } = await over({ a: `${CUT}<p style="height:2000px">Long</p>`, b: '<p>Fine</p>' }, { widths: [400], ignore, groups: { none: '.none', words: 'div' } });

    assert.deepEqual(faults.map((f) => f.id), ['ignore cut .old', 'ignore contrast p', 'group none']);

    /* A page's own is for that page, whatever the same one does on another. */
    const own = { ignore: [ignore[0]] };
    const each = await over({ a: '<p>Fine</p>', b: CUT }, { widths: [400] }, { a: own, b: own });
    assert.deepEqual(each.faults.map((f) => [f.id, f.pages]), [['ignore cut div', ['a']]]);
});

test('sweep: what it isn\'t sure of is told and fails nothing', { skip: why }, async () =>
{
    const { faults, fresh, notes, text } = await over({ a: '<button style="color:#999;background:#fff">x</button><p style="height:2000px">A long page</p>' }, { widths: [400] });

    assert.deepEqual([faults, fresh], [[], []]);
    assert.deepEqual(notes.map((n) => n.kind), ['contrast']);
    assert.match(text, /1 it can't tell, which fail nothing:/);
});
