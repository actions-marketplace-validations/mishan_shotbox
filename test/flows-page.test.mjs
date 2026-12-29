/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * The page flows() writes from a flow and its pictures, as Chromium has it.
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parse, stringify } from 'yaml';

import { pageErrors } from '../node/errors.mjs';
import { flows } from '../node/flows.mjs';
import { render } from '../node/flows/doc.mjs';
import { layout } from '../node/layout.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(root, 'test/fixtures/flows/library.yaml');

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

let tmp, browser, png, shots;
const folder = () => fs.mkdtemp(path.join(tmp, 'd-'));
const pictures = async (names, dir) =>
{
    dir ??= await folder();
    for (const name of names)
        await fs.writeFile(path.join(dir, `${name}.png`), png);
    return dir;
};
const variants = (name, widths = [390, 1280]) => widths.flatMap((w) => [`${name}-${w}-light`, `${name}-${w}-dark`]);
const SCREENS = ['signed-out', 'search', 'help-holds', 'book', 'placed', 'waiting', 'refused', 'ready'];

before(async () =>
{
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-flows-page-'));
    if (why)
        return;
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 390, height: 1500 } });
    await page.setContent('<body style="background: #cdd">');
    png = await page.screenshot();
    await page.close();
    shots = [
        { label: 'built', dir: await pictures([...SCREENS.flatMap((s) => variants(s)), ...variants('help-small', [390]), 'book-390-light-text200']) },
        { label: 'mockup', dir: await pictures(variants('m-pick')) },
    ];
});
after(async () =>
{
    await browser?.close();
    await fs.rm(tmp, { recursive: true, force: true });
});

const write = async (flow = FIXTURE, more = {}) =>
{
    const out = more.out ?? await folder();
    const got = await flows(browser, flow, { shots, ...more, out });
    return { out, ...got };
};

/* The page open at `width', with what it asked for and what it complained of. */
const open = async (out, { width = 390, colorScheme = 'light', hash = '', ...more } = {}) =>
{
    const page = await browser.newPage({ viewport: { width, height: 844 }, colorScheme, ...more });
    const errors = pageErrors(page), asked = [];
    page.on('request', (r) => asked.push(new URL(r.url()).pathname.split('/').slice(-2).join('/')));
    await page.goto(pathToFileURL(path.join(out, 'index.html')).href + hash);
    return { page, errors, asked };
};

const listing = async (dir) => (await fs.readdir(dir, { recursive: true })).sort();

test('every link on the page lands, and every screen and group has a place', { skip: why }, async () =>
{
    const { out, errors, index, bytes } = await write();
    assert.deepEqual(errors, []);
    assert.equal(index, path.join(out, 'index.html'));
    assert.ok(bytes > (await fs.stat(index)).size, `${bytes}`);
    const { page, errors: complaints } = await open(out);
    const got = await page.evaluate(() => ({
        ids: [...document.querySelectorAll('[id]')].map((e) => e.id),
        links: [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')),
        images: [...document.querySelectorAll('img')].map((i) => i.getAttribute('src')),
        later: [...document.querySelectorAll('image[data-href]')].map((i) => i.dataset.href),
        /* What a comment on the page is filed under, by screen. */
        cards: [...document.querySelectorAll('article')].map((a) => [a.id, a.dataset.screen]),
        boxes: [...document.querySelectorAll('.overview [data-screen]')].map((b) => [b.dataset.id, b.dataset.screen]),
    }));
    const flow = parse(await fs.readFile(FIXTURE, 'utf8'));
    for (const g of flow.groups)
    {
        for (const { id } of [g, ...g.screens])
            assert.ok(got.ids.includes(id), `nothing is ${id}`);
        assert.ok(got.links.includes(`#${g.id}`), `nothing leads to ${g.id}`);
    }
    assert.deepEqual(got.cards, flow.groups.flatMap((g) => g.screens.map((s) => [s.id, s.id])));
    assert.deepEqual(got.boxes, flow.overview.map((id) => [id, id]).sort((a, b) => got.boxes.findIndex((x) => x[0] === a[0]) - got.boxes.findIndex((x) => x[0] === b[0])));
    for (const link of [...got.links, ...got.images, ...got.later])
        if (link.startsWith('#'))
            assert.ok(got.ids.includes(link.slice(1)), `${link} lands nowhere`);
        else
            await fs.access(path.join(out, link));
    /* A card's thumbnails: the phone's, and the wide one but for the phone-only screen. */
    assert.equal(got.images.length, 19);
    assert.ok(got.images.every((src) => /^flow-thumbs\/.*-(390|1280)-light\.webp$/.test(src)), got.images.join());
    for (const other of ['flow-pictures/book-1280-dark.png', 'flow-pictures/book-390-light-text200.png', 'flow-pictures/branch-1280-light.png'])
        assert.ok(got.links.includes(other), other);
    assert.deepEqual(complaints, []);
    await page.close();
});

test('a card says the ways out, where people come from, and why there is no picture or way on', { skip: why }, async () =>
{
    const { out } = await write(FIXTURE, { version: 'main at abc123', date: '2026-01-02' });
    const { page } = await open(out);
    const text = (id) => page.locator(`[id="${id}"]`).innerText();
    const has = (all, ...parts) => parts.forEach((p) => assert.ok(all.includes(p), `${p} is not in:\n${all}`));
    has(await text('placed'), 'A librarian must approve it', 'Waiting for a librarian', 'Comes from', 'A book', 'Place a hold', '(inferred)');
    has(await text('refused'), 'Nothing to press; How holds work says why');
    has(await text('receipt'), 'paper, not a screen');
    has(await text('help-phone'), 'Shown on phones only', 'Back to searching');
    has(await text('branch'), '(mockup)');
    has(await page.locator('header').innerText(), 'main at abc123', '2026-01-02', 'A librarian may have to approve it.');
    has(await page.locator('body').innerText(), 'Should Hold refused offer a waiting list?');
    await page.close();
});

test('the same flow and pictures give the same folder, byte for byte', { skip: why }, async () =>
{
    const [a, b] = [await write(), await write()];
    assert.deepEqual(await listing(a.out), await listing(b.out));
    for (const file of await listing(a.out))
        if (!file.startsWith('flow-') || file.includes('/'))
            assert.ok((await fs.readFile(path.join(a.out, file))).equals(await fs.readFile(path.join(b.out, file))), file);
});

test('a flow with an error leaves no page, not even the last run\'s, and only its own entries are replaced', { skip: why }, async () =>
{
    const out = await folder();
    await fs.writeFile(path.join(out, 'mine.txt'), 'kept');
    await write(FIXTURE, { out });
    for (const own of ['flow-pictures', 'flow-thumbs'])
        await fs.writeFile(path.join(out, own, 'stale.png'), png);
    await write(FIXTURE, { out });
    assert.deepEqual((await listing(out)).filter((f) => f === 'mine.txt' || f.endsWith('stale.png')), ['mine.txt']);
    const flow = parse(await fs.readFile(FIXTURE, 'utf8'));
    for (const broken of [{ ...flow, title: 4 }, { ...flow, start: [{ to: 'nowhere', say: 'x' }] }])
    {
        await write(FIXTURE, { out });
        const got = await write(broken, { out });
        assert.ok(got.errors.length);
        assert.equal(got.index, null);
        await assert.rejects(fs.access(path.join(out, 'index.html')));
    }
});

test('an out that is, holds or is inside a source is refused, and nothing is touched', { skip: why }, async () =>
{
    const home = await folder(), dir = path.join(home, 'shots');
    await fs.mkdir(path.join(dir, 'flow-pictures'), { recursive: true });
    await pictures(['index'], dir);
    await fs.writeFile(path.join(home, 'index.html'), 'mine');
    await fs.symlink(dir, path.join(home, 'link'));
    const had = await listing(home);
    for (const out of [dir, home, path.join(dir, 'out'), path.join(home, 'link'), path.join(home, 'link/new/deep')])
        await assert.rejects(write(FIXTURE, { shots: dir, out }), /out .* source/, out);
    assert.deepEqual(await listing(home), had);
    await assert.rejects(flows(browser, FIXTURE, { shots }), /out/);
    await assert.rejects(write(FIXTURE, { shots: [{ label: 'built', pictures: [] }] }), /folder/);
});

test('every text in the flow is shown as it is, and runs nothing', { skip: why }, async () =>
{
    const hostile = '<script>x</script>"\'&[[';
    const flow = { title: hostile, about: hostile, questions: [hostile], start: [{ to: 'a', say: hostile }], groups: [
        { id: 'g', title: hostile, about: hostile, screens: [
            { id: 'a', title: hostile, about: hostile, go: [{ to: 'b', say: hostile }, { to: 'c', say: 'x', short: hostile }] },
            { id: 'b', title: 'B', end: hostile },
            { id: 'c', title: 'C', noShot: hostile, end: 'x' }] }] };
    const { out, errors } = await write(flow, { shots: await pictures(['a-390-light', 'b-390-light']), version: hostile, date: hostile });
    assert.deepEqual(errors, []);
    const { page, errors: complaints } = await open(out);
    /* The page's own, and none of the flow's. */
    assert.equal(await page.locator('script').count(), 1);
    assert.ok(!(await page.locator('script').textContent()).includes('<script>x'));
    assert.equal(await page.title(), hostile);
    for (const where of ['header', '#g', '#a', '#b', '#c'])
        assert.ok((await page.locator(where).innerText()).includes(hostile), where);
    assert.deepEqual(complaints, []);
    await page.close();
});

test('a shoot() folder: its doubts are on the card, its height shapes the thumbnail, and a theme is no path', { skip: why }, async () =>
{
    const dir = await pictures(['one', 'two']);
    const view = (file, more) => ({ page: 'a', width: 390, theme: 'light', textSize: 100, file, ...more });
    await fs.writeFile(path.join(dir, 'views.json'), JSON.stringify({ views: [
        view('one.png', { height: 780, doubts: ['still moving'] }), view('two.png', { theme: '/../../../escaped' })] }));
    const flow = { title: 'T', start: [{ to: 'a', say: 'x' }], groups: [{ id: 'g', title: 'G', screens: [{ id: 'a', title: 'A', end: 'x' }] }] };
    const { out, errors } = await write(flow, { shots: dir, out: path.join(await folder(), 'deep/out') });
    assert.deepEqual(errors, []);
    assert.deepEqual((await listing(out)).filter((f) => !f.includes('/')), ['flow-pictures', 'flow-thumbs', 'index.html']);
    assert.equal((await listing(path.join(out, 'flow-pictures'))).length, 2);
    await assert.rejects(fs.access(path.join(out, '../escaped.png')));
    const { page } = await open(out);
    assert.ok((await page.locator('#a').innerText()).includes('still moving'));
    const box = await page.locator('#a img').first().boundingBox();
    assert.ok(Math.abs(box.width / box.height - 390 / 780) < 0.01, JSON.stringify(box));
    await page.close();
});

test('on a phone: nothing off the side or too small to tap, in light or dark, and only phone pictures are asked for', { skip: why }, async () =>
{
    const { out } = await write();
    for (const colorScheme of ['light', 'dark'])
    {
        const { page, errors, asked } = await open(out, { colorScheme });
        assert.equal(await page.evaluate(() => document.scrollingElement.scrollWidth), 390);
        /* The diagram is a picture first: a tag lies on its box, and shrunk to a phone its links
           are under 44 px, so the contents and cards below have them again. */
        const { findings } = await layout(page, { touch: 44, ignore: [
            { selector: '.drawing *', kind: 'small', reason: 'the lists below have the links' },
            ...['covered', 'overlap'].map((kind) => ({ selector: '.drawing .stub', kind, reason: 'a tag lies on its box' }))] });
        assert.deepEqual(findings.map((f) => f.detail), []);
        /* Down the page, for the pictures that wait to be seen. */
        for (const image of await page.locator('img:visible').all())
            await image.scrollIntoViewIfNeeded();
        await page.waitForLoadState('networkidle');
        assert.ok(asked.some((f) => f.endsWith('-390-light.webp')), asked.join());
        assert.deepEqual(asked.filter((f) => f.startsWith('flow-pictures/') || f.includes('-1280-')), []);
        assert.deepEqual(errors, []);
        await page.close();
    }
});

test('a diagram wider than the phone scrolls by itself, its text still 11 px', { skip: why }, async () =>
{
    const ids = ['b', 'c', 'd', 'e', 'f', 'h'];
    const flow = { title: 'T', start: [{ to: 'a', say: 'x' }], overview: ['a', ...ids], groups: [{ id: 'g', title: 'G', screens: [
        { id: 'a', title: 'A', noShot: 'x', go: ids.map((to) => ({ to, say: `Choose the one called ${to}` })) },
        ...ids.map((id) => ({ id, title: `Screen ${id}`, noShot: 'x', end: 'x' }))] }] };
    const { out } = await write(flow, { shots: await folder() });
    const { page } = await open(out);
    const got = await page.evaluate(() =>
    {
        const drawing = document.querySelector('.drawing'), svg = drawing.querySelector('svg');
        return { page: document.scrollingElement.scrollWidth, scrolls: drawing.scrollWidth > drawing.clientWidth,
            text: 12 * svg.getBoundingClientRect().width / svg.viewBox.baseVal.width };
    });
    assert.deepEqual([got.page, got.scrolls], [390, true], JSON.stringify(got));
    assert.ok(got.text >= 11, `${got.text}`);
    await page.close();
    /* Past the column of text, the diagram takes the window. */
    const { page: wide } = await open(out, { width: 1366, hash: '#g' });
    const across = await wide.evaluate(() => [document.querySelector('.drawing.expanded').getBoundingClientRect().width,
        document.querySelector('header').getBoundingClientRect().width, document.scrollingElement.scrollWidth]);
    assert.ok(across[0] > 1300 && across[1] <= 640 && across[2] === 1366, `${across}`);
    await wide.close();
});

/* A flow of one group, its screens given; each ends where it is. */
const one = (screens, more = {}) => ({ title: 'T', start: screens.map((s) => ({ to: s.id, say: 'x' })),
    groups: [{ id: 'g', title: 'G', /* A screen with ways out has no end. */
        screens: screens.map((s) => ({ title: s.id.toUpperCase(), ...s.go ? {} : { end: 'x' }, ...s })) }], ...more });
const views = async (list) =>
{
    const dir = await folder();
    for (const v of list)
        await fs.writeFile(path.join(dir, v.file), png);
    await fs.writeFile(path.join(dir, 'views.json'), JSON.stringify({ views: list.map((v) => ({ page: 'a', width: 390, theme: 'light', textSize: 100, ...v })) }));
    return dir;
};

test('an out with a person\'s own page or pictures is safe: only ours are replaced, and never over the flow', { skip: why }, async () =>
{
    const out = await folder(), dir = await pictures(['a-390-light']), flow = one([{ id: 'a' }]);
    await fs.mkdir(path.join(out, 'pictures'));
    await fs.writeFile(path.join(out, 'pictures/holiday.png'), png);
    await write(flow, { shots: dir, out });
    await write(flow, { shots: dir, out });
    await fs.access(path.join(out, 'pictures/holiday.png'));

    await fs.writeFile(path.join(out, 'index.html'), '<!doctype html><title>mine</title>');
    await assert.rejects(write(flow, { shots: dir, out }), /index\.html is not a page flows wrote/);
    assert.equal(await fs.readFile(path.join(out, 'index.html'), 'utf8'), '<!doctype html><title>mine</title>');
    await fs.rm(path.join(out, 'index.html'));

    const file = path.join(out, 'flow-pictures/flow.yaml');
    for (const inside of [path.join(out, 'flow-thumbs/flow.yaml'), file])
    {
        await fs.writeFile(inside, stringify(flow));
        await assert.rejects(write(inside, { shots: dir, out }), /flow file/);
        await fs.access(inside);
    }

    /* Read through a link and `..', it's still the same file. */
    const home = await folder();
    await fs.mkdir(path.join(out, 'sub'));
    await fs.symlink(path.join(out, 'sub'), path.join(home, 'link'));
    await assert.rejects(write(`${home}/link/../flow-pictures/flow.yaml`, { shots: dir, out }), /flow file/);
    await fs.access(file);

    const source = path.join(out, 'flow-pictures/source');
    await fs.mkdir(path.join(source, 'sub'), { recursive: true });
    await pictures(['a-390-light'], source);
    await fs.symlink(path.join(source, 'sub'), path.join(home, 'deep'));
    await assert.rejects(write(flow, { shots: `${home}/deep/..`, out }), /out .* source/);
    await fs.access(path.join(source, 'a-390-light.png'));

    await fs.writeFile(path.join(out, '.index.html.part'), 'mine');
    await write(flow, { shots: dir, out });
    assert.equal(await fs.readFile(path.join(out, '.index.html.part'), 'utf8'), 'mine');
});

test('a run that cannot finish leaves no page, old or half written', { skip: why }, async (t) =>
{
    const dir = await pictures(['a-390-light']), flow = one([{ id: 'a' }]);
    const broken = await folder();
    await fs.writeFile(path.join(broken, 'views.json'), '{');
    for (const [what, file, from] of [['a broken views.json', flow, broken], ['a missing flow file', path.join(dir, 'absent.yaml'), dir]])
    {
        const { out } = await write(flow, { shots: dir });
        await assert.rejects(write(file, { shots: from, out }), what);
        await assert.rejects(fs.access(path.join(out, 'index.html')), what);
    }

    const { out } = await write(flow, { shots: dir });
    const real = fs.writeFile;
    t.mock.method(fs, 'writeFile', async (to, body, ...more) =>
    {
        if (!String(body).startsWith('<!doctype'))
            return real(to, body, ...more);
        await real(to, body.slice(0, body.length / 2), ...more);
        throw new Error('the disk is full');
    });
    await assert.rejects(write(flow, { shots: dir, out }), /disk is full/);
    assert.deepEqual(await listing(out), ['flow-pictures', 'flow-pictures/a-390-light.png', 'flow-thumbs', 'flow-thumbs/a-390-light.webp']);
});

test('a views.json naming what is no picture gives no page', { skip: why }, async () =>
{
    const got = await write(one([{ id: 'a' }]), { shots: await views([{ file: 'x."onload=alert(1)' }]) });
    assert.deepEqual(got.errors.map((e) => e.code), ['bad-shot-file'], got.text);
    assert.equal(got.index, null);
});

test('doubts, version and date of the wrong type are said plainly', { skip: why }, async () =>
{
    const flow = one([{ id: 'a' }]), dir = await pictures(['a-390-light']);
    for (const [more, said] of [
        [{ shots: await views([{ file: 'a.png', doubts: 'moving' }]) }, /views\.json: .*doubts/],
        [{ shots: await views([{ file: 'a.png', doubts: [4] }]) }, /views\.json: .*doubts/],
        [{ shots: dir, version: 4 }, /flows: version is text/],
        [{ shots: dir, date: new Date(0) }, /flows: date is text/],
    ])
        await assert.rejects(write(flow, more), said);
});

test('a href is escaped, whatever a picture is called', () =>
{
    const picture = { width: 390, theme: 'light', textSize: 100, source: 'built', doubts: [], href: 'flow-pictures/"><b>',
        thumb: { href: 'flow-thumbs/"><b>', w: 1, h: 1 } };
    const html = render({ flow: one([{ id: 'a' }]), pictures: new Map([['a', [picture, { ...picture, theme: 'dark' }, { ...picture, width: 1280 }]]]),
        labels: ['built'], drawings: {}, width: 100, summary: '', warnings: [] });
    assert.doesNotMatch(html, /"><b>/);
});

test('the card\'s picture is the phone\'s, else the narrowest, as a number', { skip: why }, async () =>
{
    const flow = one([{ id: 'a', widths: [800, 1280] }], { pictures: { expect: { widths: [390, 800, 1280] } } });
    const { out, errors } = await write(flow, { shots: await pictures(['a-800-light', 'a-1280-light']) });
    assert.deepEqual(errors, []);
    const { page } = await open(out);
    assert.equal(await page.locator('#a img').first().getAttribute('src'), 'flow-thumbs/a-800-light.webp');
    await page.close();
});

test('a card starts with its heading, folds its ways in after five, and the page lists its warnings', { skip: why }, async () =>
{
    const many = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: `m${n}`, noShot: 'x', go: [{ to: 'a', say: `From ${n}`, by: n % 2 ? 'other' : 'user', inferred: n === 1 }] }));
    const { out, errors, warnings } = await write(one([{ id: 'a' }, ...many, { id: 'late' }]), { shots: await pictures(['a-390-light']), draft: true });
    assert.deepEqual(errors, []);
    assert.deepEqual(warnings.map((w) => w.code), ['no-shot']);
    const { page } = await open(out);
    assert.equal(await page.locator('#a > :first-child').evaluate((e) => e.tagName), 'H3');
    /* Start, then the seven: five shown, three folded. */
    assert.equal(await page.locator('#a > ul > li').count(), 5);
    assert.equal(await page.locator('#a > details > summary').innerText(), '3 more');
    assert.equal(await page.locator('#a details li').count(), 3);
    const text = await page.locator('body').innerText();
    for (const said of ['dashed line: someone else', 'dotted line: inferred', 'no-shot: late has no picture named late'])
        assert.ok(text.includes(said), said);
    assert.ok(!text.includes(tmp), 'a path of this machine is on the page');
    await page.close();
});

test('two views that would take one file name each have their own', { skip: why }, async () =>
{
    const { out, errors } = await write(one([{ id: 'a' }]), { shots: await views(
        [{ file: 'one.png' }, { file: 'two.png', theme: 'a/b' }, { file: 'three.png', theme: 'a?b' }]) });
    assert.deepEqual(errors, []);
    assert.deepEqual(await listing(path.join(out, 'flow-pictures')), ['a-390-a_b.png', 'a-390-a_b_2.png', 'a-390-light.png']);
});

test('a hostile title on every screen adds no element', { skip: why }, async () =>
{
    const flow = parse(await fs.readFile(FIXTURE, 'utf8'));
    const count = async () =>
    {
        const { out, errors } = await write(flow);
        assert.deepEqual(errors, []);
        const { page } = await open(out);
        const n = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => !e.closest('svg, .drawing')).length);
        await page.close();
        return n;
    };
    const plain = await count();
    for (const g of flow.groups)
        for (const it of [g, ...g.screens])
            it.title = '</title></h3><img src=x><a href="#y">"\'&';
    assert.equal(await count(), plain);
});

test('the page\'s policy lets in its own style and pictures, and nothing else', { skip: why }, async () =>
{
    const { out } = await write();
    const { page, errors } = await open(out);
    const got = await page.evaluate(async () =>
    {
        const script = document.createElement('script'), style = document.createElement('style'), image = new Image();
        script.textContent = 'window.ran = true';
        style.textContent = 'body { display: none }';
        document.body.append(script, style);
        image.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
        await image.decode().catch(() => {});
        return [window.ran === true, getComputedStyle(document.body).display, image.naturalWidth,
            getComputedStyle(document.querySelector('article')).borderRadius];
    });
    assert.deepEqual(got, [false, 'block', 0, '8px']);
    assert.equal(errors.length, 3, errors.join('\n'));
    await page.close();
});

test('dark is dark, and the reader\'s text size is kept', { skip: why }, async () =>
{
    const { out } = await write();
    const seen = [];
    for (const colorScheme of ['light', 'dark'])
    {
        const { page } = await open(out, { colorScheme });
        seen.push(await page.evaluate(() => [document.body, document.querySelector('article.problem'), document.querySelector('.drawing rect')]
            .map((e) => `${getComputedStyle(e).backgroundColor} ${getComputedStyle(e).fill} ${getComputedStyle(e).color}`)));
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Page.enable');
        await cdp.send('Page.setFontSizes', { fontSizes: { standard: 24 } });
        await page.reload();
        assert.equal(await page.evaluate(() => getComputedStyle(document.body).fontSize), '24px', colorScheme);
        await page.close();
    }
    for (const [n, light] of seen[0].entries())
        assert.notEqual(light, seen[1][n], `${n}`);
});

/* The canvas of a drawing mode: its scale, and which screens are inside it. */
const view = (page, mode) => page.evaluate((mode) =>
{
    const stage = document.querySelector('.stage').getBoundingClientRect(), svg = document.querySelector(`.flow.canvas-${mode}`);
    const nodes = [...svg.querySelectorAll('a.screen')].map((a) => [a.dataset.screen, a.querySelector('rect').getBoundingClientRect()]);
    return {
        shown: getComputedStyle(svg).display !== 'none',
        scale: svg.querySelector('.world').transform.baseVal.consolidate().matrix.a,
        screens: nodes.map(([id]) => id),
        inside: nodes.filter(([, r]) => r.left >= stage.left && r.right <= stage.right && r.top >= stage.top && r.bottom <= stage.bottom).length,
        /* How far each is from the middle. */
        off: Object.fromEntries(nodes.map(([id, r]) => [id, Math.round(Math.hypot(
            r.left + r.width / 2 - stage.left - stage.width / 2, r.top + r.height / 2 - stage.top - stage.height / 2))])),
    };
}, mode);
const ids = async () => parse(await fs.readFile(FIXTURE, 'utf8')).groups.flatMap((g) => g.screens.map((s) => s.id));
const full = (asked) => asked.filter((f) => f.startsWith('flow-pictures/'));
const node = (page, id, mode = 'wide') => page.locator(`.canvas-${mode} a[data-screen="${id}"]`);
const opacity = (page, id) => node(page, id).evaluate((e) => Number(getComputedStyle(e).opacity));
const fit = (page) => page.getByRole('button', { name: 'Fit' }).click();
const where = (page, mode = 'wide') => page.locator(`.canvas-${mode} .world`).getAttribute('transform');
const middle = async (locator) =>
{
    const b = await locator.boundingBox();
    return [b.x + b.width / 2, b.y + b.height / 2];
};
const settle = (page) => page.waitForLoadState('networkidle');

test('on a wide screen the document has the expanded diagram and a grid of cards, both views on each', { skip: why }, async () =>
{
    const { out } = await write();
    for (const colorScheme of ['light', 'dark'])
    {
        const { page, errors, asked } = await open(out, { width: 1280, colorScheme, hash: '#arrive' });
        assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.drawing')].filter((d) => d.offsetParent).map((d) => d.className)),
            ['drawing expanded']);
        assert.deepEqual(await page.locator('.expanded a[data-screen]').evaluateAll((all) => all.map((a) => a.dataset.screen)), await ids());
        const seen = await page.locator('article').evaluateAll((all) => all.map((a) =>
            [a.id, [...a.querySelectorAll('img')].filter((i) => i.getBoundingClientRect().width > 0).length]));
        assert.deepEqual(await page.locator('#book img').evaluateAll((all) => all.map((i) => i.alt)),
            ['A book, as it looks', 'A book, as it looks on a wide screen']);
        for (const [id, n] of seen)
            assert.equal(n, id === 'help-phone' ? 1 : ['receipt', 'refused'].includes(id) ? n : 2, id);
        const tops = await page.locator('#arrive article').evaluateAll((all) => all.map((a) => Math.round(a.getBoundingClientRect().top)));
        assert.ok(new Set(tops).size < tops.length, `no two side by side: ${tops}`);
        const { findings } = await layout(page, { ignore: [{ selector: '.drawing .stub', kind: 'overlap', reason: 'a tag lies on its box' }] });
        assert.deepEqual(findings.map((f) => f.detail), []);
        for (const image of await page.locator('img:visible').all())
            await image.scrollIntoViewIfNeeded();
        await settle(page);
        assert.ok(asked.some((f) => f.endsWith('-1280-light.webp')), asked.join());
        assert.deepEqual(full(asked), []);
        assert.deepEqual(errors, []);
        await page.close();
    }
});

test('a wide screen opens on the canvas: thumbnails only, fitted, with a layer for each size', { skip: why }, async () =>
{
    const { out } = await write();
    const { page, errors, asked } = await open(out, { width: 1280 });
    await settle(page);
    assert.equal(await page.locator('#doc_').isVisible(), false);
    let got = await view(page, 'wide');
    assert.deepEqual(got.screens, await ids());
    /* Opened where people begin, at a size to read, not whole. */
    assert.ok(got.scale >= 0.69 && got.inside < got.screens.length, `${got.scale}, ${got.inside}`);
    await fit(page);
    got = await view(page, 'wide');
    assert.equal(got.inside, got.screens.length, 'fit leaves some outside');
    /* Each layer has its own size's pictures; a phone-only screen has one. */
    const drawn = (mode) => page.locator(`.canvas-${mode} image`).evaluateAll((all) =>
        all.map((i) => [i.closest('a').dataset.screen, /-(\d+)-light\.webp$/.exec(i.getAttribute('href') ?? i.dataset.href)[1]]));
    for (const [mode, width] of [['wide', '1280'], ['phone', '390']])
        for (const [id, seen] of await drawn(mode))
            assert.equal(seen, id === 'help-phone' ? '390' : width, `${mode} ${id}`);
    assert.ok(asked.some((f) => f.startsWith('flow-thumbs/')), asked.join());
    assert.deepEqual(full(asked), []);
    /* The other layer's pictures wait until it is seen. */
    assert.ok(await page.locator('.canvas-phone image[data-href]').count() > 0);

    await page.getByRole('button', { name: 'Zoom in' }).click();
    assert.ok((await view(page, 'wide')).scale > got.scale);
    await page.getByRole('button', { name: 'Phone' }).click();
    await settle(page);
    got = await view(page, 'phone');
    assert.deepEqual([got.shown, (await view(page, 'wide')).shown], [true, false]);
    assert.ok(got.scale >= 0.69, `${got.scale}`);
    await fit(page);
    got = await view(page, 'phone');
    assert.equal(got.inside, got.screens.length, 'the other layer is not fitted');
    assert.deepEqual(got.screens, await ids());
    assert.equal(await page.locator('.canvas-phone image[data-href]').count(), 0);
    assert.deepEqual(full(asked), []);

    await page.getByRole('button', { name: 'Document' }).click();
    assert.equal(await page.locator('#doc_').isVisible(), true);
    assert.equal(await page.locator('.stage').isVisible(), false);
    assert.deepEqual(errors, []);
    await page.close();
});

test('a large flow opens readable where its first way in is, whatever is drawn before it', { skip: why }, async () =>
{
    /* A group of many, begun at the one last in the file, and then at the first. */
    const screens = Array.from({ length: 30 }, (_, n) => ({ id: `s${n}`, title: `Screen ${n}`, noShot: 'x', ...n ? { go: [{ to: `s${n - 1}`, say: 'Next' }] } : {} }));
    const { out, errors } = await write({ ...one(screens), start: [{ to: 's29', say: 'x' }, { to: 's0', say: 'x' }] }, { shots: await folder() });
    assert.deepEqual(errors, []);
    for (const [width, mode] of [[1280, 'wide'], [390, 'phone']])
    {
        const { page } = await open(out, { width, hash: '#g' });
        await page.getByRole('button', { name: 'Canvas' }).click();
        const stage = await page.locator('.stage').boundingBox(), first = await node(page, 's29', mode).boundingBox();
        assert.ok((await view(page, mode)).scale >= 0.69, mode);
        assert.ok(first.y >= stage.y && first.y < stage.y + 40, `${mode} ${first.y}`);
        assert.ok(first.x >= stage.x && first.x + first.width <= stage.x + stage.width, `${mode} ${first.x}`);
        await page.close();
    }
});

test('a way in that names a group whose screens all stand alone opens at them', { skip: why }, async () =>
{
    const screens = Array.from({ length: 30 }, (_, n) => ({ id: `s${n}`, title: `Screen ${n}`, noShot: 'x', ...n < 29 ? { go: [{ to: `s${n + 1}`, say: 'Next' }] } : {} }));
    const flow = { ...one(screens), start: [{ to: 'g', say: 'x' }], overview: screens.map((s) => s.id) };
    const { out, errors } = await write(flow, { shots: await folder() });
    assert.deepEqual(errors, []);
    const { page, errors: complaints } = await open(out, { width: 1280 });
    const stage = await page.locator('.stage').boundingBox(), first = await node(page, 's0').boundingBox();
    assert.ok(first && first.y >= stage.y && first.y < stage.y + 40, JSON.stringify(first));
    assert.deepEqual(complaints, []);
    await page.close();
});

test('a first click highlights and moves nothing; a second in the same place opens', { skip: why }, async () =>
{
    const { out } = await write();
    const { page, errors, asked } = await open(out, { width: 1280 });
    await fit(page);
    const had = await where(page);
    const [x, y] = await middle(node(page, 'book'));
    await page.mouse.click(x, y);
    assert.equal(await page.locator('dialog').isVisible(), false);
    assert.equal(await where(page), had, 'the click moved the drawing');
    assert.equal(await opacity(page, 'book'), 1);
    assert.equal(await opacity(page, 'placed'), 1, 'where it leads');
    assert.ok(await opacity(page, 'signed-out') < 0.6);
    assert.ok(await opacity(page, 'signed-out') >= 0.4, 'the rest is too faint to see');
    const lines = await page.locator('.canvas-wide path[data-from]').evaluateAll((all) => all.map((p) =>
        [p.dataset.from === 'book' || p.dataset.to === 'book', Number(getComputedStyle(p).opacity) === 1, getComputedStyle(p).vectorEffect]));
    assert.ok(lines.some(([own]) => own) && lines.some(([own]) => !own), 'the fixture has no line to tell apart');
    for (const [own, lit, effect] of lines)
        assert.deepEqual([lit, effect], [own, 'non-scaling-stroke']);
    assert.equal(await node(page, 'book').locator('rect').evaluate((r) => getComputedStyle(r).vectorEffect), 'non-scaling-stroke');
    assert.deepEqual(full(asked), []);

    await page.mouse.click(x, y);
    const dialog = page.locator('dialog');
    await dialog.locator('img').waitFor();
    assert.equal(await where(page), had);
    assert.equal(await dialog.getAttribute('data-screen'), 'book');
    await settle(page);
    assert.deepEqual(full(asked), ['flow-pictures/book-1280-light.png']);
    assert.equal(await dialog.locator('img').getAttribute('alt'), 'A book, Wide');
    assert.deepEqual(await dialog.locator('#views_ button').allTextContents(), ['Phone', 'Wide', '200% text', 'Dark', 'Wide dark']);
    await dialog.getByRole('button', { name: 'Dark', exact: true }).click();
    assert.match(await dialog.locator('img').getAttribute('src'), /book-390-dark\.png$/);
    assert.equal(await dialog.getByRole('button', { name: 'Dark', exact: true }).getAttribute('aria-pressed'), 'true');
    /* A way out selects where it goes, shows it and takes the keys there. */
    await dialog.getByRole('button', { name: /^Place a hold/ }).click();
    assert.equal(await dialog.isVisible(), false);
    assert.ok((await view(page, 'wide')).off.placed < 3);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.screen), 'placed');

    await page.getByRole('button', { name: 'Open' }).click();
    await dialog.getByRole('link', { name: 'Its card' }).click();
    assert.equal(await page.locator('#placed').isVisible(), true);
    assert.equal(await page.locator('.stage').isVisible(), false);
    await page.getByRole('button', { name: 'Canvas' }).click();
    /* A click on nothing clears the choice. */
    await fit(page);
    await page.locator('.stage').click({ position: { x: 3, y: 3 } });
    assert.equal(await opacity(page, 'signed-out'), 1);
    assert.equal(await page.getByRole('button', { name: 'Open' }).isDisabled(), true);
    assert.deepEqual(errors, []);
    await page.close();
});

test('a tag selects where it leads and brings it to the middle', { skip: why }, async () =>
{
    const { out } = await write();
    const { page } = await open(out, { width: 1280 });
    await fit(page);
    const tag = page.locator('.canvas-wide a.stub').first(), to = await tag.getAttribute('data-to'), had = await where(page);
    await page.mouse.click(...await middle(tag));
    assert.equal(await page.locator('.canvas-wide a.sel').getAttribute('data-id'), to);
    assert.notEqual(await where(page), had);
    await page.close();
});

test('Back, a reload and a link to a card keep the document\'s place', { skip: why }, async () =>
{
    const { out } = await write();
    const { page, errors } = await open(out, { width: 1280 });
    const shown = () => page.evaluate(() => document.querySelector('#canvas_').hidden ? 'doc' : 'canvas');
    assert.equal(await shown(), 'canvas');
    await page.getByRole('button', { name: 'Document' }).click();
    await page.locator('#ready').scrollIntoViewIfNeeded();
    const at = await page.evaluate(() => scrollY);
    await page.reload();
    await page.waitForFunction((y) => Math.abs(scrollY - y) < 5, at, { timeout: 5000 });
    assert.equal(await shown(), 'doc');

    await page.getByRole('button', { name: 'Canvas' }).click();
    await page.reload();
    assert.equal(await shown(), 'canvas');
    await page.evaluate(() => { location.hash = '#placed'; });
    await page.waitForFunction(() => !document.querySelector('#doc_').hidden);
    assert.ok(await page.locator('#placed').evaluate((e) => Math.abs(e.getBoundingClientRect().top) < innerHeight / 2));
    /* Back and Forward bring each entry's tab, over whichever is shown. */
    await page.goBack();
    await page.waitForFunction(() => !location.hash && !document.querySelector('#canvas_').hidden, null, { timeout: 5000 });
    await page.goForward();
    await page.waitForFunction(() => location.hash && !document.querySelector('#doc_').hidden, null, { timeout: 5000 });
    assert.deepEqual(errors, []);
    await page.close();

    /* An entry whose tab was never chosen is shown as it first was. */
    const { page: phone } = await open(out);
    await phone.locator('a[href="#holding"]').first().click();
    await phone.getByRole('button', { name: 'Canvas' }).click();
    await phone.goBack();
    await phone.waitForFunction(() => !location.hash && !document.querySelector('#doc_').hidden, null, { timeout: 5000 });
    await phone.close();
});

test('the canvas keeps its middle when resized, stops at its zoom limits, and print shows the document', { skip: why }, async () =>
{
    const { out } = await write();
    const { page, errors } = await open(out, { width: 1280 });
    assert.equal(await page.getByRole('main').count(), 1);
    assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), 'Holds: flows and screens');
    await page.locator('.stage').focus();
    await page.keyboard.press('Tab');
    await page.setViewportSize({ width: 900, height: 1200 });
    await page.waitForFunction(() => document.querySelector('.stage').clientWidth < 900);
    await page.waitForTimeout(100);
    const [id] = await ids();
    assert.ok((await view(page, 'wide')).off[id] < 3, 'what was in the middle has gone');

    const scale = async () => (await view(page, 'wide')).scale;
    /* A mouse's wheel with Ctrl held is one step, not a leap. */
    await fit(page);
    const fitted = await scale();
    await page.mouse.move(...await middle(page.locator('.stage')));
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -500);
    await page.keyboard.up('Control');
    await page.waitForFunction((k) => document.querySelector('.canvas-wide .world').transform.baseVal.consolidate().matrix.a > k, fitted);
    assert.ok(await scale() < fitted * 1.3, `${fitted} to ${await scale()}`);

    for (let n = 0; n < 30; n++)
        await page.getByRole('button', { name: 'Zoom in' }).click();
    assert.equal(await scale(), 2);
    for (let n = 0; n < 60; n++)
        await page.getByRole('button', { name: 'Zoom out' }).click();
    const least = await scale();
    assert.ok(least > 0.01 && least <= 0.041, `${least}`);

    await page.emulateMedia({ media: 'print' });
    assert.equal(await page.locator('#doc_').isVisible(), true);
    assert.equal(await page.locator('.stage').isVisible(), false);
    assert.deepEqual(errors, []);
    await page.close();
});

test('by keys: Tab goes through every screen in the flow\'s order, Enter opens, Esc closes, and the canvas moves', { skip: why }, async () =>
{
    const { out } = await write();
    const { page, errors } = await open(out, { width: 1280 });
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.locator('.stage').focus();
    const reached = [];
    for (let n = 0; n < (await ids()).length; n++)
    {
        await page.keyboard.press('Tab');
        const id = await page.evaluate(() => document.activeElement.dataset.screen);
        reached.push(id);
        assert.ok((await view(page, 'wide')).off[id] < 3, `${id} is not in the middle`);
    }
    assert.deepEqual(reached, await ids());
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('dialog').getAttribute('data-screen'), reached.at(-1));
    assert.equal(await page.locator('dialog').isVisible(), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('dialog').isVisible(), false);

    await page.locator('.stage').focus();
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '-', '0'])
    {
        if (key === '0')
            await page.keyboard.press('ArrowLeft');
        const had = await where(page);
        await page.keyboard.press(key);
        assert.notEqual(await where(page), had, key);
    }
    const got = await view(page, 'wide');
    assert.equal(got.inside, got.screens.length);
    assert.deepEqual(errors, []);
    await page.close();
});

test('by wheel and drag: zooms about the pointer, pans, and a drag opens nothing', { skip: why }, async () =>
{
    const { out } = await write();
    const { page } = await open(out, { width: 1280 });
    await fit(page);
    await node(page, 'book').click();
    const rect = () => node(page, 'book').locator('rect').boundingBox();
    const had = await rect(), middle = [had.x + had.width / 2, had.y + had.height / 2];
    await page.mouse.move(...middle);
    await page.mouse.wheel(0, -200);
    await page.waitForFunction((w) => document.querySelector('.canvas-wide a[data-screen="book"] rect').getBoundingClientRect().width > w, had.width);
    const zoomed = await rect();
    assert.ok(Math.abs(zoomed.x + zoomed.width / 2 - middle[0]) < 2, `${zoomed.x}`);
    await page.mouse.down();
    await page.mouse.move(middle[0] + 100, middle[1], { steps: 5 });
    await page.mouse.up();
    assert.ok(Math.abs((await rect()).x - zoomed.x - 100) < 2);
    assert.equal(await page.locator('dialog').isVisible(), false);
    await page.close();
});

test('on a phone the canvas works by touch: tap selects, a second opens, two fingers pinch', { skip: why }, async () =>
{
    const { out } = await write();
    const { page, errors, asked } = await open(out, { hasTouch: true, isMobile: true, colorScheme: 'dark' });
    assert.equal(await page.locator('#doc_').isVisible(), true);
    await page.getByRole('button', { name: 'Canvas' }).tap();
    await settle(page);
    let got = await view(page, 'phone');
    assert.ok(got.shown);
    assert.ok(got.scale >= 0.69, `${got.scale}`);
    assert.match(await page.locator('#canvas_').innerText(), /Best on a wide screen/);

    /* Pinched over a screen, that screen stays under the fingers. */
    await fit(page);
    got = await view(page, 'phone');
    const cdp = await page.context().newCDPSession(page);
    const [x, y] = await middle(node(page, 'book', 'phone'));
    const touch = (type, ...points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([px, py], id) => ({ x: px, y: py, id: id + 1 })) });
    const fingers = (type, apart) => touch(type, [x - apart, y], [x + apart, y]);
    await fingers('touchStart', 30);
    for (const apart of [45, 60, 90])
        await fingers('touchMove', apart);
    await touch('touchEnd');
    const pinched = (await view(page, 'phone')).scale;
    assert.ok(pinched > got.scale * 2, `${got.scale} to ${pinched}`);
    const now = await middle(node(page, 'book', 'phone'));
    assert.ok(Math.hypot(now[0] - x, now[1] - y) < 4, `from ${x},${y} to ${now}`);
    assert.equal(await page.locator('dialog').isVisible(), false);

    /* A finger the system takes away is gone: the next one alone pans. */
    await touch('touchStart', [x, y]);
    await touch('touchCancel');
    const before = await middle(node(page, 'book', 'phone'));
    await touch('touchStart', [x, y + 60]);
    for (const dx of [20, 40])
        await touch('touchMove', [x + dx, y + 60]);
    await touch('touchEnd');
    assert.equal((await view(page, 'phone')).scale, pinched);
    assert.ok(Math.abs((await middle(node(page, 'book', 'phone')))[0] - before[0] - 40) < 2);

    await page.getByRole('button', { name: 'Fit' }).tap();
    const stage = () => page.locator('.stage').boundingBox();
    const [tx, ty] = await middle(node(page, 'book', 'phone')), had = [await stage(), await where(page, 'phone')];
    await page.touchscreen.tap(tx, ty);
    assert.equal(await page.locator('dialog').isVisible(), false);
    assert.deepEqual([await stage(), await where(page, 'phone')], had, 'the tap moved the drawing');
    /* The canvas ends where the window does. */
    assert.ok(await page.evaluate(() => document.scrollingElement.scrollHeight) <= 844);
    await page.touchscreen.tap(tx, ty);
    await page.locator('dialog img').waitFor();
    await settle(page);
    assert.deepEqual(full(asked), ['flow-pictures/book-390-light.png']);
    await page.locator('dialog img').evaluate((i) => i.decode());
    const shown = await page.locator('dialog img').boundingBox();
    assert.ok(shown.width > 300 && shown.x >= 0 && shown.x + shown.width <= 390, JSON.stringify(shown));
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollWidth), 390);
    const { findings } = await layout(page, { touch: 44 });
    assert.deepEqual(findings.filter((f) => f.kind === 'small').map((f) => f.detail), []);
    assert.deepEqual(errors, []);
    await page.close();
});

test('the canvas and its dialog show the flow\'s text as it is', { skip: why }, async () =>
{
    const hostile = '<img src=x onerror=alert(1)>"\'&';
    const flow = one([{ id: 'a', title: hostile, go: [{ to: 'b', say: hostile }] }, { id: 'b', title: hostile, noShot: hostile }]);
    const { out, errors } = await write(flow, { shots: await pictures(['a-390-light']) });
    assert.deepEqual(errors, []);
    const { page, errors: complaints } = await open(out, { width: 1280 });
    await node(page, 'a').click();
    await node(page, 'a').click();
    assert.equal(await page.getByRole('heading', { level: 1, includeHidden: true }).last().textContent(), 'T');
    const dialog = page.locator('dialog');
    assert.equal(await dialog.locator('h2').innerText(), hostile);
    assert.equal(await dialog.locator('li button').innerText(), `${hostile} \u2192 ${hostile}`);
    await dialog.locator('li button').click();
    await page.getByRole('button', { name: 'Open' }).click();
    assert.ok((await dialog.innerText()).includes(`No picture: ${hostile}`));
    assert.equal(await dialog.locator('img').count(), 0);
    assert.deepEqual(complaints, []);
    await page.close();
});

test('a long flow is fitted whole, every screen on both layers', { skip: why }, async () =>
{
    const screens = Array.from({ length: 70 }, (_, n) => ({ id: `s${n}`, title: `Screen ${n}`, noShot: 'x', ...n < 69 ? { go: [{ to: `s${n + 1}`, say: 'Next' }] } : {} }));
    const { out, errors } = await write(one(screens), { shots: await folder() });
    assert.deepEqual(errors, []);
    for (const [width, mode] of [[1280, 'wide'], [390, 'phone']])
    {
        const { page } = await open(out, { width, hash: '#g' });
        await page.getByRole('button', { name: 'Canvas' }).click();
        await fit(page);
        const got = await view(page, mode);
        assert.deepEqual([got.screens.length, got.inside], [70, 70], mode);
        await page.close();
    }
});

test('a thumbnail is cut from the top to its view\'s shape and shrunk to how wide it is shown', { skip: why }, async () =>
{
    /* A phone's screen at 2x, in bands 300 rows high, each 25 lighter than the one above. */
    const painter = await browser.newPage({ viewport: { width: 780, height: 3000 } });
    await painter.setContent(`<body style="margin: 0">${Array.from({ length: 10 }, (_, n) =>
        `<div style="height: 300px; background: rgb(${n * 25} ${n * 25} ${n * 25})"></div>`).join('')}`);
    const dir = await folder();
    await painter.screenshot({ path: path.join(dir, 'a-390-light.png') });
    await fs.writeFile(path.join(dir, 'a-1280-light.png'), png);
    const { out } = await write(one([{ id: 'a' }], { pictures: { expect: { widths: [390, 1280] } } }), { shots: dir });

    const read = async (name) => painter.evaluate(async (data) =>
    {
        const image = new Image();
        image.src = data;
        await image.decode();
        const canvas = Object.assign(document.createElement('canvas'), { width: image.naturalWidth, height: image.naturalHeight });
        const pen = canvas.getContext('2d');
        pen.drawImage(image, 0, 0);
        const grey = (y) => Math.round(pen.getImageData(5, y, 1, 1).data[0] / 25);
        return [canvas.width, canvas.height, grey(5), grey(canvas.height - 5)];
    }, `data:image/webp;base64,${(await fs.readFile(path.join(out, 'flow-thumbs', name))).toString('base64')}`);
    /* Cut at row 1690 of 3000, which is in the sixth band, and 440 px wide. */
    assert.deepEqual(await read('a-390-light.webp'), [440, 953, 0, 5]);
    /* Narrower than it may be: as it was, cut to 16:9. */
    assert.deepEqual((await read('a-1280-light.webp')).slice(0, 2), [390, 219]);
    await painter.close();
});

test('thumbnails over 8 MB are warned of, naming the biggest', { skip: why }, async () =>
{
    const dir = await folder(), page = await browser.newPage();
    const noise = await page.evaluate(() =>
    {
        const canvas = Object.assign(document.createElement('canvas'), { width: 440, height: 952 }), pen = canvas.getContext('2d');
        const pixels = pen.createImageData(440, 952);
        for (let n = 0, seed = 1; n < pixels.data.length; n++)
            pixels.data[n] = n % 4 === 3 ? 255 : (seed = seed * 48271 % 2147483647) % 256;
        pen.putImageData(pixels, 0, 0);
        return canvas.toDataURL().split(',')[1];
    });
    await page.close();
    await fs.writeFile(path.join(dir, 's0-390-light.png'), Buffer.from(noise, 'base64'));
    const screens = Array.from({ length: 45 }, (_, n) => ({ id: `s${n}` }));
    for (const { id } of screens.slice(1))
        await fs.link(path.join(dir, 's0-390-light.png'), path.join(dir, `${id}-390-light.png`));
    const got = await write(one(screens), { shots: dir });
    assert.deepEqual(got.warnings.map((w) => w.code).filter((c) => c !== 'dense'), ['heavy-thumbs']);
    assert.match(got.text, /heavy-thumbs: the thumbnails weigh [\d.]+ MB; the biggest are of s\d+, s\d+, s\d+ \(warning\)/);
    assert.ok((await fs.readFile(got.index, 'utf8')).includes('<li>heavy-thumbs: '));
});

const cli = (...args) => cliIn(undefined, ...args);
const cliIn = (cwd, ...args) => new Promise((done) => execFile(process.execPath, [path.join(root, 'node/flows-cli.mjs'), ...args], { cwd },
    (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr })));

test('the command writes the page: 0 when clean, 1 on an error, 2 where it cannot', { skip: why }, async () =>
{
    const args = shots.flatMap((s) => ['--shots', `${s.label}=${s.dir}`]), out = await folder();
    const clean = await cli(FIXTURE, ...args, '--out', out, '--version', 'v9');
    assert.equal(clean.code, 0, clean.stderr);
    assert.ok((await fs.readFile(path.join(out, 'index.html'), 'utf8')).includes('v9'));
    const bad = await cli(FIXTURE, '--shots', shots[0].dir, '--out', out);
    assert.equal(bad.code, 1, bad.stderr);
    await assert.rejects(fs.access(path.join(out, 'index.html')));
    for (const [more, said] of [[[...args, '--out', out, '--check'], /usage/], [args, /usage/], [[...args, '--out', shots[0].dir], /source/]])
    {
        const got = await cli(FIXTURE, ...more);
        assert.equal(got.code, 2, more.join(' '));
        assert.match(got.stderr, said);
    }
});

test('the command takes the Playwright of the project it is run in', async () =>
{
    const project = await folder(), own = path.join(project, 'node_modules/playwright');
    await fs.mkdir(own, { recursive: true });
    await fs.writeFile(path.join(own, 'index.js'), 'exports.chromium = { launch: async () => { throw new Error("the project\'s own"); } };');
    const got = await cliIn(project, FIXTURE, '--shots', project, '--out', path.join(project, 'out'));
    assert.equal(got.code, 2, got.stderr);
    assert.match(got.stderr, /the project's own/);
});
