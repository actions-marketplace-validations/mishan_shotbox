/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * shoot() and beforeAfter(), in Playwright's Chromium, on pages answered
 * from here. Without Chromium they skip, saying so.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import { beforeAfter, layout } from '../node/index.mjs';
import { compare } from '../node/compare-page.mjs';
import { readShots } from '../node/flows/shots.mjs';
import { doubtsOf } from '../node/verdict.mjs';
import { bar, both, browser, dir, go, join, opened, photo, run, sale, scrolled, shell, spread, test, words } from './before-after.mjs';

test('before-after: each kind of change is found, the most changed first, and only those', async () =>
{
    const button = (style) => `${words(3)}<button style="${style}">Save</button>${words(3, 9)}`;
    const { changed, same, missing } = await both(
        { same: words(5), letter: `${words(4)}<p>We read it all</p>${words(4, 9)}`, color: button('background:#ccc'), resized: photo(48) + words(3), moved: button(''), gone: words(2) },
        { same: words(5), letter: `${words(4)}<p>We reed it all</p>${words(4, 9)}`, color: button('background:#cce'), resized: photo(200) + words(3), moved: button('margin-left:200px'), new: words(2) });

    assert.equal(changed[0].page, 'resized');
    assert.equal(changed.at(-1).page, 'letter');
    assert.deepEqual(changed.map((v) => v.page).sort(), ['color', 'letter', 'moved', 'resized']);
    assert.deepEqual(same.map((v) => v.page), ['same']);
    assert.deepEqual(missing.map((v) => [v.page, ...v.failed]), [['new', 'answered 404', null], ['gone', null, 'answered 404']]);

    const letter = changed.at(-1).places;
    assert.equal(letter.length, 1);
    assert.ok(letter[0].width <= 24 && letter[0].after.height <= 24, JSON.stringify(letter));
    assert.equal(changed.find((v) => v.page === 'moved').places.length, 2, 'where it was, and where it is');
});

test('before-after: what only moved down isn\'t changed', async () =>
{
    const card = '<div style="height:61.3px;margin:10px 0;background:gold">The fair</div>';
    for (const [was, is, kind] of [[words(30), card + words(30), 'after'], [words(9) + card + words(30, 9), words(39), 'before']])
    {
        const { changed: [{ places, share }] } = await both({ a: was }, { a: is });
        assert.equal(places.length, 1, JSON.stringify(places));
        const other = kind === 'after' ? 'before' : 'after';
        assert.ok(places[0][kind].height > 55 && places[0][kind].height < 90 && places[0][other].height < 17, JSON.stringify(places));
        assert.ok(share < 0.15);
    }
    /* With no row that's only once to go by. */
    const alike = (n) => '<p>One like another</p>'.repeat(n);
    const { changed: [{ places }] } = await both({ a: alike(30) }, { a: alike(5) + card + alike(12) + card.replace('gold', 'teal') + alike(13) });
    assert.equal(places.length, 2, JSON.stringify(places));
    /* A pixel more is a change if it's all there is. */
    const { changed } = await both({ a: words(9) }, { a: words(9).replace('<p>Line 5', '<p style="margin-top:17px">Line 5') });
    assert.deepEqual(changed.map((v) => [v.pixels, v.places.length]), [[390, 1]]);
});

test('before-after: what isn\'t lined up is not lost', async () =>
{
    const card = '<div style="height:30px">The fair</div>', foot = '<p style="position:absolute;top:856px">The end</p>', lines = words(18).replaceAll('</p>', ' and more of it here</p>');
    const wide = '<div style="width:600px;height:20px;background:linear-gradient(90deg, #fff 390px, red 390px)"></div>';
    const { changed } = await both({ foot: lines + foot, wide: words(3) + wide.replace('600', '300') + words(3) }, { foot: card + lines, wide: words(3) + wide + words(3) });
    const places = (name) => changed.find((v) => v.page === name)?.places ?? [];

    assert.equal(places('foot').filter((p) => p.before.y > 800).length, 1, 'gone from where the page is pushed down');
    assert.ok(places('wide').some((p) => p.x + p.width > 600), 'a page that has come to scroll sideways');
});

test('compare: every pixel that differs is in a place, and the same picture has none', async () =>
{
    const page = await browser.newPage();
    const picture = (edits, seed) => page.evaluate(async ([edits, seed]) =>
    {
        const at = new OffscreenCanvas(200, 600).getContext('2d');
        at.fillStyle = '#fff';
        at.fillRect(0, 0, 200, 600);
        for (let n = 0; n < 40; n++)
        {
            at.fillStyle = `rgb(${n * 5}, ${seed}, 90)`;
            at.fillRect(n * 37 % 170, n * 15, 30, 8);
        }
        for (const [x, y, w, h] of edits)
        {
            at.fillStyle = '#f0f';
            at.fillRect(x, y, w, h);
        }
        const url = await (await at.canvas.convertToBlob()).arrayBuffer();
        return btoa(String.fromCharCode(...new Uint8Array(url)));
    }, [edits, seed]);
    let n = 7;
    const random = (most) => (n = n * 48271 % 0x7fffffff) % most;

    for (let c = 0; c < 25; c++)
    {
        const edits = Array.from({ length: 1 + random(5) }, () => [random(180), random(580), 1 + random(20), 1 + random(20)]);
        const before = { png: await picture([], c), masks: [] }, after = { png: await picture(edits, c), masks: [] };
        const { places, pixels } = await page.evaluate(compare, { before, after, most: 99 });
        assert.equal(places.reduce((sum, p) => sum + p.pixels, 0), pixels);
        for (const [x, y, w, h] of edits)
            assert.ok(places.some((p) => p.x <= x && p.x + p.width >= x + w && p.after.y <= y && p.after.y + p.after.height >= y + h),
                `${JSON.stringify([x, y, w, h])} in ${JSON.stringify(places)}`);
        assert.equal((await page.evaluate(compare, { before: after, after, most: 99 })).pixels, 0);
        const masks = edits.map(([x, y, width, height]) => ({ x, y, width, height }));
        assert.equal((await page.evaluate(compare, { before, after: { ...after, masks }, most: 99 })).pixels, 0, 'masked on one side');
    }
    await page.close();
});

test('compare: empty rows are only those empty to the end of a wider page, and count for no more than they are', async () =>
{
    const page = await browser.newPage();
    const [narrow, longer, wide] = await page.evaluate(() => Promise.all([[390, 600], [390, 608], [780, 800, 500, 700]].map(async ([width, height, x, y]) =>
    {
        const at = new OffscreenCanvas(width, height).getContext('2d');
        at.fillStyle = '#fff';
        at.fillRect(0, 0, width, height);
        at.fillStyle = 'teal';
        at.fillRect(x ?? 0, y ?? 0, 20, 20);
        return btoa(String.fromCharCode(...new Uint8Array(await (await at.canvas.convertToBlob()).arrayBuffer())));
    })));
    const against = (after) => page.evaluate(compare, { before: { png: narrow, masks: [] }, after: { png: after, masks: [] }, most: 99 });
    const { places } = await against(wide), more = await against(longer);
    await page.close();
    assert.ok(places.some((p) => p.x <= 500 && p.x + p.width >= 520 && p.after.y <= 700 && p.after.y + p.after.height >= 720), JSON.stringify(places));
    assert.deepEqual([more.pixels, more.places.map((p) => p.pixels)], [3120, [3120]]);
});

test('before-after: empty rows that only one side has stretch no mark, and are one where nothing else is near', async () =>
{
    const foot = (size) => `<i style="display:block;width:${size}px;height:9px;background:teal"></i>`, gap = (n) => `<div style="height:${n}px"></div>`;
    const { changed } = await both(
        { block: words(30), beside: words(30) + foot(60) + gap(200) + words(9, 40), alone: words(9) + gap(200) + words(30, 9) + foot(60) },
        { block: words(9) + foot(60) + gap(90) + foot(80) + words(21, 9), beside: words(30) + foot(61) + gap(20) + words(9, 40), alone: words(9) + gap(20) + words(30, 9) + foot(61) });
    const places = (name) => changed.find((v) => v.page === name).places.map(({ before, after }) => [before.height, after.height]);

    assert.ok(places('beside').length === 1 && places('beside')[0].every((h) => h > 0 && h <= 24), JSON.stringify(places('beside')));
    assert.ok(changed.find((v) => v.page === 'beside').places[0].pixels < 20, 'as big as what differs in it');
    assert.ok(places('block').length === 1 && places('block')[0][1] >= 108, `one part, with what's empty in it: ${JSON.stringify(places('block'))}`);
    assert.ok(places('alone').length === 2 && places('alone')[0][0] >= 176 && places('alone')[1].every((h) => h > 0 && h <= 24), JSON.stringify(places('alone')));
});

test('before-after: what a bar at the foot covers in the whole page is shown and outlined, and the bar is no change where the page got longer', async () =>
{
    const page = (first, under, rows = 60) => `<h1>${first}</h1>${words(rows)}<p style="position:absolute;top:860px">Sale in ${under}</p>
        <div style="height:60px"></div>`, sticky = (body) => `<main>${body}<nav style="position:sticky;bottom:0;height:60px;background:#ccc">Home</nav></main>`;
    const fixed = (body, name = 'Home') => `${body}${bar('bottom:0').replace('Home', name)}`;
    const sites = ['one', 'two'].map((side, n) => ({
        under: fixed(page('Shop', side)), both: fixed(page(side, side)), sticky: sticky(page(side, side)),
        longer: fixed(page('Shop', 'May', 60 + 9 * n)), renamed: fixed(page(side, 'May'), side) }));
    const { changed, doubted } = await both(...sites);
    const at = (name) => changed.find((v) => v.page === name).places.map(({ after }) => after.y).sort((p, q) => p - q);

    assert.deepEqual([doubted, changed.length], [[], 5]);
    for (const name of ['both', 'sticky'])
        assert.ok(at(name).length === 2 && Math.abs(at(name)[1] - 860) <= 24, JSON.stringify([name, at(name)]));
    assert.equal(at('longer').length, 1, JSON.stringify(at('longer')));
    assert.ok(at('renamed').length === 2 && at('renamed')[1] > 1500, `the bar itself, once, at the end: ${JSON.stringify(at('renamed'))}`);
});

test('before-after: what\'s masked in a bar at the foot is masked where the bar is shown', async () =>
{
    const site = (first, who) => ({ a: `<h1>${first}</h1>${words(60)}<div style="height:60px"></div>${bar('bottom:0').replace('Home', `<b class="who" style="float:left">${who}</b>`)}` });
    const { changed } = await both(site('one', 'Al'), site('two', 'Alexandra'), { mask: [{ selector: '.who', reason: 'who is on' }] });
    assert.deepEqual(changed.map((v) => v.places.map(({ after }) => after.y < 100)), [[true]], JSON.stringify(changed[0]?.places));
});

test('before-after: a page isn\'t altered for its pictures: what it sees of itself, and its own animations, are as they were', async () =>
{
    const told = [], page = `<style>header:not([style]) { background: gold }</style>${words(60)}<div style="height:60px"></div>
        <main><header style="position:sticky;bottom:60px">Shop</header></main><header class="stuck">Shop</header>${bar('bottom:0')}
        <style>.stuck { position: sticky; bottom: 60px }</style><script>
            const nav = document.querySelector('nav'), was = {};
            const same = (what, is) => { if ((was[what] ??= is) !== is) tell('nav: ' + what + ' ' + is); };
            new MutationObserver((all) => all.forEach((m) => tell(m.target.localName + ' has another ' + m.attributeName))).observe(document.body, { attributes: true, childList: true, subtree: true });
            /* Chromium may have the window 1 x 1 px for a moment as it draws the first picture. */
            new IntersectionObserver((all) => all.forEach((e) => e.rootBounds.width > 1 && same('in sight', String(e.isIntersecting)))).observe(nav);
            new ResizeObserver((all) => all.forEach((e) => same('height', e.contentRect.height))).observe(nav);
            const slide = nav.animate({ translate: '0 -60px' }, { duration: 100, fill: 'forwards' });
            slide.onremove = slide.oncancel = () => tell('its animation is gone');
            onscroll = () => { if (nav.getAnimations().length !== 1) tell('it has other animations'); };
            onload = () => tell('here');
        </script>`;
    const { views } = await run({ a: page }, {}, ['a'], {}, (context) => context.exposeBinding('tell', (_, what) => told.push(what)));
    assert.ok(told.length && views[0].windows.length > 2);
    assert.deepEqual([...new Set(told)], ['here']);
});

test('before-after: a bar that an animation of its own has moved elsewhere is changed', async () =>
{
    const page = (to) => ({ a: `${words(60)}${bar('bottom:0')}<script>document.querySelector('nav').animate({ translate: '0 ${to}px' }, { duration: 100, fill: 'forwards' })</script>` });
    const { changed } = await both(page(-60), page(-75));
    assert.equal(changed.length, 1);
});

test('before-after: two runs of one build have no changes, however slow its server', async () =>
{
    let n = 0;
    const film = `<video autoplay muted loop></video><script>(async () =>
        {
            const c = Object.assign(document.createElement('canvas'), { width: 60, height: 60 }), at = c.getContext('2d'), parts = [];
            const paint = (color) => { at.fillStyle = color; at.fillRect(0, 0, 60, 60); };
            paint('red');
            const tape = new MediaRecorder(c.captureStream(30), { mimeType: 'video/webm' });
            tape.ondataavailable = (e) => parts.push(e.data);
            tape.onstop = () => { document.querySelector('video').src = URL.createObjectURL(new Blob(parts)); };
            tape.start();
            for (let i = 0; i < 40; i++)
            {
                await new Promise(requestAnimationFrame);
                paint(i < 10 ? 'red' : i % 2 ? 'blue' : 'lime');
            }
            tape.stop();
        })()</script>`;
    const site = {
        clock: '<p></p><script>const tell = () => { document.querySelector("p").textContent = new Date().toISOString(); }; tell(); setInterval(tell, 70)</script>',
        dice: '<p></p><script>document.querySelector("p").textContent = Math.random()</script>',
        spin: '<style>@keyframes s { to { transform: rotate(1turn) } } i { display: block; width: 50px; height: 9px; background: red; animation: s 1.7s infinite linear }</style><i></i><input autofocus>',
        svg: '<svg width="99" height="20"><rect width="9" height="9"><animate attributeName="x" from="0" to="90" dur="1.3s" repeatCount="indefinite"/></rect></svg>',
        film,
        slides: '<p>Slide 0</p><script>let n = 0; setInterval(() => { document.querySelector("p").textContent = `Slide ${++n % 5}`; }, 20000)</script>',
        lazy: '<div style="height:3000px"></div><p>More</p><script>new IntersectionObserver(([e]) => { if (e.isIntersecting) fetch("/picture").then(() => { document.querySelector("p").textContent = "Here"; }); }).observe(document.querySelector("p"))</script>',
        late: '<p>Wait</p><script>fetch("/picture").then(() => { document.querySelector("p").textContent = "Here"; })</script>',
        server: () => `<p>Drawn ${process.hrtime.bigint()}</p><b class="who" style="display:inline-block;width:90px">${n}</b>`,
    };
    const pages = Object.keys(site), more = { server: { mask: [{ selector: 'p', reason: 'the server\'s time' }] },
        film: { open: (page) => page.waitForFunction(() => document.querySelector('video').currentTime > 0) } };
    const slowly = (all) => Object.fromEntries(Object.entries(all).map(([name, it]) => [name, async () =>
    {
        await new Promise((ok) => setTimeout(ok, [20, 350, 120][n++ % 3]));
        return typeof it === 'function' ? it() : it;
    }]));
    const go = (o, m) => spread(slowly({ ...site, picture: { contentType: 'text/plain', body: 'here' } }), o, pages, m);

    const options = { themes: ['light', 'dark'], mask: [{ selector: '.who', reason: 'who is on' }] };
    const { same, text } = await join(...await Promise.all([go(options, more), go(options, more)]));
    assert.equal(same.length, pages.length * 2, text);

    /* They do differ, left alone. */
    const loose = await join(...await Promise.all([go({ time: null }, { film: more.film }), go({ time: null }, { film: more.film })]));
    assert.deepEqual([...new Set(loose.changed.map((v) => v.page))].sort(), ['clock', 'server']);
    assert.deepEqual([...new Set(loose.doubted.map((v) => v.page))].sort(), ['clock', 'server']);
});

/* Everything a run says of a view, each left out, emptied or made other, on one
   side and on both. */
const amiss = (view) =>
{
    const at = (v, [key, ...rest], to) => { const it = Array.isArray(v) ? [...v] : { ...v }; if (rest.length) it[key] = at(v[key], rest, to); else if (to === undefined) delete it[key]; else it[key] = to; return it; };
    const other = (v) => Array.isArray(v) ? [...v, 'a doubt'] : typeof v === 'string' ? `${v}x` : typeof v === 'number' ? v + 1 : typeof v === 'boolean' ? !v : v ? {} : 'a doubt';
    const keys = [...Object.keys(view).filter((key) => !['page', 'width', 'theme', 'textSize'].includes(key)).map((key) => [key]),
        ...Object.keys(view.checks).map((name) => ['checks', name]), ['masks', 0, 'selector'], ['masks', 0, 'boxes'], ['masks', 0, 'boxes', 0, 'width'], ['masks', 0, 'boxes', 0, 'x'], ['windows', 0, 'file'], ['windows', 0, 'boxes'], ['windows', 0, 'y']];
    return keys.flatMap((key) =>
    {
        const was = key.reduce((v, k) => v[k], view), told = `${key.join('.')}`;
        return [['without', undefined], ['no', null], ['another', other(was)]].filter(([, to]) => to !== was)
            .flatMap(([how, to]) => [[1, 0], [0, 1], [1, 1]].map((sides) => [`${how} ${told} ${sides}`, sides.map((s) => s ? at(view, key, to) : view)]))
            /* What was accepted is only for the page to tell; and a window or
               an end that's another is another on both sides alike. */
            .filter(([name]) => !/^another accepted|^another (height|path|cut|masks\.0\..*|windows\.0\.y) 1,1$|masks\.0\.boxes\.0\..* 1,1$|masks\.0\.selector 1,1$/.test(name));
    });
};

test('before-after: nothing is the same but by every check of either side', async () =>
{
    const page = { a: `<b class="who">Ann</b>${words(3)}` }, mask = [{ selector: '.who', reason: 'who is on' }];
    const [a, b] = await Promise.all([run(page, { mask }), run(page, { mask })]);
    assert.deepEqual((await join(a, b)).same.map((v) => v.page), ['a']);

    const said = await Promise.all([a, b].map(async (r) => JSON.parse(await fs.readFile(path.join(r.out, 'views.json'), 'utf8'))));
    const cases = amiss(said[0].views[0]);
    assert.ok(cases.length > 100);
    const pictures = { empty: () => Buffer.alloc(0), half: (png) => png.subarray(0, png.length / 2), other: () => Buffer.from('GIF89a') };
    const outs = await Promise.all(said.map(async (list, s) =>
    {
        const out = path.join(dir, `amiss-${s}`), png = await fs.readFile(path.join([a, b][s].out, list.views[0].file));
        await fs.cp(path.join([a, b][s].out, 'pictures'), path.join(out, 'pictures'), { recursive: true });
        const views = [...cases.map(([name, sides]) => ({ ...sides[s], page: name })), { ...list.views[0], page: 'whole' }];
        for (const [how, make] of Object.entries(pictures))
            for (const sides of [[1, 0], [0, 1], [1, 1]])
            {
                const file = `pictures/${how}-${sides}.png`;
                await fs.writeFile(path.join(out, file), sides[s] ? make(png) : png);
                views.push({ ...list.views[0], page: `${how} picture ${sides}`, file });
            }
        await fs.writeFile(path.join(out, 'views.json'), JSON.stringify({ ...list, views }));
        return { out };
    }));
    const result = await join(...outs);
    assert.deepEqual(result.same.map((v) => v.page), ['whole']);
    assert.equal(result.changed.length, 0);
});

/* `context' with the `n'th thing its pages answer lost on the way. */
const losing = (n) =>
{
    let count = 0;
    const lost = async (answer) =>
    {
        const it = await answer;
        return it !== undefined && ++count === n ? undefined : it;
    };
    const wrap = (it) =>
    {
        for (const how of ['evaluate', 'evaluateAll', 'evaluateHandle', 'screenshot'])
            if (it?.[how])
            {
                const does = it[how].bind(it);
                it[how] = async (...all) => { const got = await lost(does(...all)); return how === 'evaluateHandle' ? wrap(got) : got; };
            }
        return it;
    };
    return { count: () => count, set: (context) =>
    {
        const open = context.newPage.bind(context);
        context.newPage = async () =>
        {
            const page = wrap(await open()), find = page.locator.bind(page);
            page.locator = (...all) => wrap(find(...all));
            return page;
        };
    } };
};

test('before-after: nothing is the same with any answer of a page lost', async () =>
{
    /* A level apart, which no eye sees, so the pictures are compared. */
    const page = (color) => ({ a: `<b class="who" style="display:block;color:#eee">Ann</b><p style="color:${color}">Here</p><div style="height:1200px"></div>` });
    const options = { mask: [{ selector: '.who', reason: 'who is on' }] }, all = losing(0);
    const [a, b] = await Promise.all([run(page('#222'), options, undefined, {}, all.set), run(page('#232323'), options)]);
    assert.deepEqual((await join(a, b)).same.length, 1);
    assert.ok(all.count() > 20, `${all.count()}`);

    const wrong = [];
    await Promise.all(Array.from({ length: all.count() }, async (_, n) =>
    {
        const it = losing(n + 1), r = await run(page('#222'), options, undefined, {}, it.set), twin = { out: `${r.out}-twin` };
        await fs.cp(r.out, twin.out, { recursive: true });
        for (const pair of [[r, b], [b, r], [r, twin]])
            if ((await join(...pair)).same.length)
                wrong.push(`${n + 1} of ${all.count()}: ${r.text}`);
    }));
    assert.deepEqual(wrong, []);

    const joined = losing(0), by = (it) => ({ newContext: async () => { const context = await browser.newContext(); it.set(context); return context; } });
    await beforeAfter(by(joined), a.out, b.out, { out: path.join(dir, 'answers') });
    assert.ok(joined.count() >= 3);
    for (let n = 1; n <= joined.count(); n++)
        assert.equal((await beforeAfter(by(losing(n)), a.out, b.out, { out: path.join(dir, `answers-${n}`) })).same.length, 0, `answer ${n}`);
});

test('before-after: a page over the size limit is a doubt in a finished report', async () =>
{
    const tall = `<div style="height:15000px;background:linear-gradient(red, blue)"></div>${words(200)}`, wide = '<div style="width:20000px;height:50px;background:linear-gradient(90deg, red, blue)"></div>';
    const site = { grew: [words(20), tall], shrank: [tall, words(20)], tall: [tall, tall], wide: [wide, wide], widened: [words(3), wide], fine: [words(3), words(3)] };
    const [a, b] = await Promise.all([0, 1].map((side) => run(Object.fromEntries(Object.entries(site).map(([name, pages]) => [name, pages[side]])))));
    const result = await join(a, b), names = (list) => list.map((v) => v.page).sort();
    assert.deepEqual(names(result.same), ['fine'], result.text);
    assert.deepEqual(names([...result.doubted, ...result.missing]), ['grew', 'shrank', 'tall', 'wide', 'widened'], result.text);
    assert.ok(names(result.changed).includes('grew') && names(result.changed).includes('shrank'), result.text);
    assert.ok(await fs.stat(result.index));
});

test('before-after: a change that\'s only in the window is shown from where it was seen', async () =>
{
    const [was, is] = ['one', 'two'].map((side) => ({ a: scrolled('tell()', side), b: words(3) }));
    const result = await both(was, is), [view] = result.changed;
    assert.deepEqual([result.changed.length, result.same.length, view.heights], [1, 1, [900, 900]]);
    assert.ok(view.stop.y > 700 && view.stop.y < 1500, JSON.stringify(view.stop));
    assert.match(result.text, new RegExp(`of the window, scrolled to 0,${view.stop.y}`));
    await opened(result, {}, async (page) =>
        assert.match(await page.locator('section.page').innerText(), new RegExp(`px down the window[^]*The picture of the whole page has no difference\\. This is the window scrolled ${view.stop.y} px down, the most changed of \\d+ such pictures\\.`)));
});

test('shoot: what a page does as it\'s left isn\'t the next one\'s doing', async () =>
{
    const leaves = `<p>Here</p><script>addEventListener('pagehide', () => { fetch('/none', { keepalive: true }); }); setInterval(() => fetch('/none').catch(() => {}), 40)</script>`;
    const { views } = await run({ a: leaves, b: words(2), c: leaves, d: words(2) }, { time: null });
    assert.deepEqual(views.map((v) => doubtsOf(v).length > 0), [true, false, true, false], JSON.stringify(views.map(doubtsOf)));
});

test('before-after: a doubt the caller takes is listed with why, and nothing waits for it', async () =>
{
    const accept = [{ doubt: 'still waiting for /never', reason: 'news <as> it comes' }, { doubt: /compared of main#list\b/g, reason: 'the list has pages of its own' }, { doubt: 'nav', reason: 'no longer' }, { doubt: /for \/news/, reason: 'waited for all the same' }];
    const site = { a: `<script>fetch("/never")</script>${shell}${words(60)}</main>`, b: '<p>Here</p><script>fetch("/never"); undefined.name</script>', c: '<p>Here</p><script>fetch("/news")</script>', never: () => new Promise(() => {}), news: () => new Promise(() => {}) };
    const [first, second] = await Promise.all([0, 1].map(() => run(site, { accept }, ['a', 'b', 'c']))), result = await join(first, second);

    assert.deepEqual(first.views.map((v) => doubtsOf(v).filter((d) => d.startsWith('still busy'))), [[], [], ['still busy with the network after 5 s']]);
    assert.deepEqual([result.same.map((v) => v.page), result.doubted.map((v) => [v.page, v.doubts.length])], [['a'], [['b', 1], ['c', 1]]], result.text);
    /* checkFlow() reads the same folder. */
    assert.deepEqual((await readShots(first.out)).pictures.map((p) => p.doubts), first.views.map(doubtsOf));
    await opened(result, {}, async (page) =>
    {
        const last = await page.locator('main > details').last().innerText();
        assert.match(last, /\/never: news <as> it comes \(in 2 views\)/);
        assert.match(last, /main#list.*: the list has pages of its own \(in 1 view\)/);
        assert.match(last, /nav: no longer \(there was no such doubt\)/);
    });
});

test('before-after: a changed page in doubt says so on its card', async () =>
{
    const bad = '<img src="/none.png" alt="">';
    const result = await both({ a: words(3), b: words(3) }, { a: words(4) + bad, b: words(4) });
    assert.deepEqual([result.changed.length, result.doubted.map((v) => v.page)], [2, ['a']]);
    await opened(result, {}, async (page) =>
    {
        assert.match(await page.locator('header').innerText(), /2 of 2 pages changed, 1 page can't be vouched for/);
        assert.deepEqual(await page.locator('section.page').evaluateAll((all) => all.map((e) => /In doubt: after, failed: \/none\.png/.test(e.innerText))), result.changed.map((v) => v.page === 'a'));
    });
});

test('shoot: draws what comes with a scroll, and what was opened as it is', async () =>
{
    const reveal = '<div style="height:3000px"></div><p>Low</p><script>onscroll = () => { document.body.dataset.at = scrollY; document.querySelector("p").style.background = "red"; }</script>';
    const menu = '<button onclick="this.nextElementSibling.hidden = false">Menu</button><nav hidden style="background:red">Items</nav><div style="height:3000px"></div><script>onscroll = () => { document.querySelector("nav").hidden = true; }</script>';
    /* What's far down a page that isn't scrolled, and what comes late. */
    const far = '<div style="height:14000px"></div><img loading="lazy" src="/red" alt="" width="50" height="50">', late = '<p>Wait</p><script>fetch("/red").then(() => { document.querySelector("p").textContent = "Here"; })</script>';
    const red = () => new Promise((ok) => setTimeout(() => ok({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><circle r="50" fill="red"/></svg>' }), 450));
    const calm = '<p>Here</p><script>if (matchMedia("(prefers-reduced-motion: reduce)").matches) document.querySelector("p").style.background = "red"</script>';
    /* What stays once it has come, a way back up that only follows the window,
       and a picture's place taken by the picture. */
    const once = `${sale('e.style.opacity = +(on || e.style.opacity === "1")')('one')}<button style="position:fixed;bottom:0;visibility:hidden">Up</button>
        <h3>Wait</h3><script>addEventListener('scroll', () => { document.querySelector('button').style.visibility = scrollY ? 'visible' : 'hidden'; if (!scrollY) document.querySelector('h3')?.replaceWith('Here'); })</script>`;
    const site = { reveal, menu, far, late, calm, once, red }, more = { menu: { open: (page) => page.click('button') }, far: { open: async () => {} } };
    const { out, views } = await spread(site, {}, ['reveal', 'menu', 'far', 'late', 'calm', 'once'], more);
    const plain = await spread({ once, reveal: reveal.replace('"red"', '""'), menu: menu.replace('background:red', ''), far: far.replace('src="/red"', ''), late: '<p>Here</p>', calm: '<p>Here</p>' }, {}, ['reveal', 'menu', 'far', 'late', 'calm', 'once'], more);

    assert.deepEqual(views.map((v) => [v.failed, ...doubtsOf(v)]), [[null], [null], [null], [null], [null], [null]]);
    assert.deepEqual((await join({ out }, plain)).changed.map((v) => v.page).sort(), ['calm', 'far', 'menu', 'reveal']);
});

test('shoot: a page longer than the window is drawn at its text size', async () =>
{
    const page = (size) => ({ a: `<style>html { font-size: ${size} } body { font-size: 1rem }</style><b class="who">Ann</b>${words(60)}<p style="height:10vh;background:teal">Low</p>` });
    const mask = [{ selector: '.who', reason: 'who is on' }];
    /* Its first pictures are measured at its size and drawn at another. */
    let lost = 0;
    const losing = (context) => context.on('page', (p) =>
    {
        const { screenshot } = p, { newCDPSession } = context;
        let losing = false;
        p.screenshot = async (o) =>
        {
            losing = lost < 4 && /^@media/.test(o.style);
            lost += losing;
            return screenshot.call(p, o).finally(() => { losing = false; });
        };
        context.newCDPSession = async (of) =>
        {
            const session = await newCDPSession.call(context, of), { send } = session;
            session.send = (what, how) => losing && what === 'Page.setFontSizes' ? new Promise((ok) => setTimeout(ok, 5)) : send.call(session, what, how);
            return session;
        };
    });
    const [large, pixels] = await Promise.all([run({ ...page('medium'), empty: '<p style="height:200vh"></p>' }, { mask, textSizes: [200] }, undefined, {}, losing), run(page('32px'), { mask })]);
    assert.equal(lost, 4);
    assert.match(large.text, /empty at 390 px, light, 200% text: nothing shows on it/);
    const [a, b] = await Promise.all([large, pixels].map((r) => fs.readFile(path.join(r.out, r.views[0].file ?? 'views.json'))));
    assert.ok(a.readUInt32BE(20) > 4000);
    assert.ok(a.equals(b), large.text);
});

test('before-after: a page that couldn\'t be drawn is said at the top', async () =>
{
    const leaves = (ms) => `<p>Here</p><script>fetch("/x").then(() => setTimeout(() => { location = "/_login"; }, ${ms}))</script>`;
    const a = await run({ fine: words(2), down: { status: 500, body: '' }, moved: '<script>history.replaceState(0, "", "/login")</script>', old: words(2), opened: leaves(300), later: leaves(3000), _login: words(1) }, {}, ['fine', 'down', 'moved', 'old', 'opened', 'later'], { opened: { open: async () => {} } });
    const b = await run({ fine: words(2), down: words(2), moved: words(1), opened: words(2), later: words(2), shut: words(2) }, {}, undefined, { shut: { open: async () => { throw new Error('\x1b[2mno <menu>\nat all'); } } });
    const result = await join(a, b);

    assert.deepEqual(Object.fromEntries(result.missing.map((v) => [v.page, v.failed])), {
        down: ['answered 500', null], moved: ['went to /login', null], opened: ['went to /_login', null], later: ['went to /_login', null], shut: ['not in this run', 'no <menu>'], old: [null, 'not in this run'] });
    assert.match(result.text, /^0 of 7 pages changed, in 0 of 7 views; 6 not drawn on both sides/);
    await opened(result, {}, async (page) =>
    {
        const first = page.locator('main > *').first();
        assert.match(await first.innerText(), /^Not drawn on both sides/);
        assert.match(await first.innerText(), /shut: before: not in this run; after: no <menu>/);
        assert.equal(await first.locator('a').count(), 5);
        assert.match(await page.locator('header').innerText(), /No difference found in 1 view of 1 page, 6 not drawn/);
    });
});

test('before-after: what\'s masked is on the card, and an idle mask is said', async () =>
{
    const mask = [{ selector: '.who', reason: 'who is <on>' }, { selector: '.busy', reason: 'only on a page in doubt' }, { selector: '.old', reason: 'long gone' }];
    const busy = '<b class="busy">Ann</b><p aria-busy="true">Wait</p>';
    const result = await both({ a: `<b class="who">Ann</b>${words(2)}`, busy }, { a: `<b class="who">Ann</b>${words(3)}`, busy }, { mask });

    assert.deepEqual(result.doubted.map((v) => v.page), ['busy']);
    await opened(result, {}, async (page) =>
    {
        assert.match(await page.locator('section.page').innerText(), /Masked: \.who \(1\), who is <on>\./);
        const left = await page.locator('main > details').last().innerText();
        assert.match(left, /\.old: long gone \(nothing anywhere matches it\)/);
        assert.match(left, /\.busy: only on a page in doubt \(up to 1 in a view, in 1 view\)/);
    });
});

test('before-after: a row more or less is let go only where it\'s background', async () =>
{
    const page = (rule) => `${words(9)}<hr style="border:0;margin:0 -20px;height:${rule}px;background:red">${words(9, 9)}`;
    const { changed: [view] } = await both({ a: page(1) }, { a: `<div style="height:60px;background:gold"></div>${page(2)}` });
    assert.deepEqual([view.places.length, view.rounding.length], [1, 1], JSON.stringify(view));
});

test('before-after: a long page is cut, and what\'s pushed off its end isn\'t gone', async () =>
{
    const { changed, text } = await both({ a: words(700) }, { a: '<h1>New here</h1>' + words(700) });
    assert.equal(changed[0].places.length, 1);
    assert.match(text, /after: only its first 16000 px were compared of \d+/);
});

test('before-after: words from the app or the caller are only words', async () =>
{
    const bad = '</script><img src="http://evil.test/x" onerror="document.title = \'got in\'">&amp;';
    const site = (n) => ({ [bad]: words(n) });
    const result = await both(site(2), site(3), { mask: [{ selector: 'p:nth-child(99)', reason: bad }] },
        { join: { title: bad, versions: [bad, bad], date: bad } });

    await opened(result, {}, async (page) =>
    {
        assert.equal(await page.title(), bad);
        assert.deepEqual(await page.locator('h1, h2, dd, main li').evaluateAll((all) => all.map((e) => e.textContent.includes('<img src'))), [true, true, true, true, true, true]);
        assert.equal(await page.locator('img[src*=evil], [onerror]').count(), 0);
        assert.equal(await page.locator('img').count(), 2);
    });
});

test('before-after: the pictures are only pixels, exact or smaller', async () =>
{
    const noise = '<canvas width="300" height="300"></canvas><script>const at = document.querySelector("canvas").getContext("2d"), d = at.createImageData(300, 300); for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : 128 + 60 * Math.random(); at.putImageData(d, 0, 0)</script>';
    const result = await both({ flat: photo(48), photo: noise }, { flat: photo(90), photo: noise });
    const out = path.dirname(result.index), kinds = {};

    assert.deepEqual((await fs.readdir(path.join(out, 'pictures'))).sort(), ['1-after.webp', '1-before.webp', '2-same.webp']);
    assert.deepEqual((await fs.readdir(out)).sort(), ['index.html', 'pictures']);
    for (const file of await fs.readdir(path.join(out, 'pictures')))
    {
        const body = await fs.readFile(path.join(out, 'pictures', file)), chunks = [];
        assert.equal(body.readUInt32LE(4), body.length - 8);
        for (let at = 12; at < body.length; at += 8 + body.readUInt32LE(at + 4) + body.readUInt32LE(at + 4) % 2)
            chunks.push(body.toString('latin1', at, at + 4));
        kinds[file] = chunks;
    }
    assert.deepEqual(kinds, { '1-after.webp': ['VP8L'], '1-before.webp': ['VP8L'], '2-same.webp': ['VP8 '] });
    await opened(result, {}, async (page) => assert.deepEqual(await page.locator('img').evaluateAll((all) => Promise.all(all.map((i) => i.decode().then(() => i.naturalWidth)))), [390, 390]));
});

test('before-after: flips by a tap, a swipe and the keyboard, in the same place', async () =>
{
    const button = (color) => `${words(20)}<button style="background:${color}">Save</button>${words(9)}<b style="background:${color}">Two</b>${words(9)}`;
    const result = await both({ a: button('#ccc') }, { a: button('#f00') }, { widths: [390, 1280] });

    await opened(result, { hasTouch: true, isMobile: true }, async (page) =>
    {
        const shown = () => page.locator('.side:not([hidden]) img').evaluateAll((all) => all.map((i) => i.alt.split(':')[0]));
        const stage = page.locator('.stage'), box = await stage.boundingBox();
        const screen = () => page.locator('section.page').getAttribute('data-screen'), views = page.getByRole('combobox');
        assert.equal(await screen(), 'a, 390 px, light, 100% text');
        await views.selectOption({ index: Number(await views.inputValue()) ? 0 : 1 });
        assert.equal(await screen(), 'a, 1280 px, light, 100% text');
        await views.selectOption({ index: Number(await views.inputValue()) ? 0 : 1 });
        await page.evaluate(() =>
        {
            window.said = [];
            new MutationObserver((all) => all.forEach((m) => window.said.push(m.target.textContent))).observe(document.body, { subtree: true, childList: true });
        });
        const said = () => page.evaluate(() => { const live = [...document.querySelectorAll('[role=status], [aria-live]')].map((e) => e.textContent); return [live, window.said.filter((t) => live.includes(t)).length]; });
        for (const side of await page.locator('.side').all())
            assert.ok((await side.locator('b').boundingBox()).y + (await side.locator('b').boundingBox()).height <= (await side.locator('.win').boundingBox()).y, 'its name is over none of it');
        assert.deepEqual(await shown(), ['After']);
        await stage.tap();
        assert.deepEqual(await shown(), ['Before']);
        assert.deepEqual(await stage.boundingBox(), box);

        const chrome = await page.context().newCDPSession(page), y = box.y + 80;
        const swipe = async (...xs) =>
        {
            for (const [n, x] of xs.entries())
                await chrome.send('Input.dispatchTouchEvent', { type: n ? 'touchMove' : 'touchStart', touchPoints: [{ x, y }] });
            await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        await swipe(300, 250, 150);
        assert.deepEqual(await shown(), ['After']);
        await swipe(300, 250, 150);
        assert.deepEqual(await shown(), ['After'], 'the same way again');
        await swipe(100, 180, 250);
        assert.deepEqual(await shown(), ['Before']);

        await page.getByRole('button', { name: 'After: a' }).press('Enter');
        assert.deepEqual(await shown(), ['After']);
        assert.equal(await page.getByRole('button', { name: 'After', pressed: true }).count(), 1);
        assert.deepEqual(await said(), [[''], 0], 'a button that is pressed says so itself');
        await page.getByRole('button', { name: 'Next change: a' }).press('Enter');
        assert.deepEqual(await said(), [[`2 of 2: ${await page.locator('section.page > p').nth(1).innerText()}`], 1]);
        assert.match(await page.locator('.hand').innerText(), /2 of 2/);

        await page.getByRole('radio', { name: 'Flip' }).press('ArrowRight');
        assert.deepEqual(await shown(), ['Before', 'After']);
        const clip = () => page.locator('.side.after').evaluate((e) => e.style.clipPath);
        const was = await clip();
        await page.getByRole('slider').press('ArrowRight');
        assert.notEqual(await clip(), was);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    });
    await opened(result, { viewport: { width: 1280, height: 900 } }, async (page) =>
    {
        const [a, b] = await page.locator('.win').evaluateAll((all) => all.map((e) => e.getBoundingClientRect().toJSON()));
        assert.ok(b.left >= a.right && a.top === b.top, 'side by side');
        assert.equal(await page.evaluate(() => { document.documentElement.style.fontSize = '24px'; const { fontSize } = getComputedStyle(document.body); document.documentElement.style.fontSize = ''; return fontSize; }), '24px', 'as large as its reader has text');
        await page.getByRole('radio', { name: 'Slider' }).check();
        const box = await page.locator('.stage').boundingBox(), at = () => page.locator('.side.after').evaluate((e) => e.style.clipPath);
        const to = (part) => page.mouse.move(box.x + part * box.width, box.y + 50), first = await at();
        await to(0.3);
        await page.mouse.down();
        await to(0.6);
        const left = await at();
        assert.notEqual(left, first);
        await page.mouse.up();
        await to(0.9);
        assert.equal(await at(), left, 'let go of');
        await page.getByRole('radio', { name: 'Side by side' }).check();
        /* Made narrow, there's no room for that. */
        await page.setViewportSize({ width: 390, height: 844 });
        await page.locator('.side.before[hidden]').waitFor({ state: 'attached' });
    });
});

/* A place's picture reaches far over its window, by more than a browser looks ahead. */
test('before-after: a picture a long way down its page comes before it\'s scrolled to, at any width', async () =>
{
    const lines = (n) => words(90).replace('Line 80 ', `${'Row'.repeat(n)} 80 `);
    const result = await both({ a: photo(48) + words(60), b: photo(48) + words(60), c: lines(1) }, { a: photo(300) + words(60), b: photo(300) + words(60), c: lines(2) });
    for (const width of [360, 448, 799])
        await opened(result, { viewport: { width, height: 844 } }, async (page) =>
        {
            const far = page.locator('section.page').last();
            assert.ok((await far.locator('.win').last().boundingBox()).y > 844 && (await far.locator('.mark').last().evaluate((e) => e.offsetTop)) > 0);
            await page.waitForFunction(() => [...document.querySelectorAll('section.page:last-of-type .win img')].every((i) => i.naturalWidth), null, { timeout: 5000 })
                .catch(() => assert.fail(`not asked for at ${width} px`));
        });
});

test('before-after: a picture on its way says so, one that failed can be tried again, and only what isn\'t there is striped', async () =>
{
    const result = await both({ a: words(3) }, { a: words(60) }), root = path.dirname(result.index), context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    let come, times = 0;
    const slow = new Promise((ok) => { come = ok; });
    try
    {
        await context.route('**/*', async (r) =>
        {
            const file = new URL(r.request().url()).pathname.slice(1) || 'index.html';
            if (/before/.test(file) && !times++)
                return r.fulfill({ status: 503 });
            if (/after/.test(file))
                await slow;
            return r.fulfill({ path: path.join(root, file) });
        });
        const page = await context.newPage(), win = page.locator('.side:not([hidden]) .win'), drawn = () => win.locator('img').evaluate((i) => i.naturalWidth > 0 && getComputedStyle(i).visibility === 'visible');
        await page.goto('https://report.test/');
        assert.equal(await win.innerText(), 'Loading');
        assert.equal(await win.locator('.mark').first().isVisible(), false);

        await page.getByRole('button', { name: 'Before: a' }).click();
        await win.getByText('This picture didn\'t load.').waitFor();
        await win.getByRole('button', { name: 'Try again' }).click();
        await win.locator('.mark').first().waitFor();
        assert.deepEqual([await win.innerText(), await drawn(), times], ['', true, 2], 'and it\'s still the same side');

        await page.getByRole('button', { name: 'After: a' }).click();
        assert.equal(await win.innerText(), 'Loading');
        come();
        await win.locator('.mark').first().waitFor();
        assert.deepEqual([await win.innerText(), await drawn()], ['', true]);

        /* The older page is shorter than the newer: striped is what's under it, and no more. */
        await page.getByRole('radio', { name: 'Whole page' }).check();
        const { before: [has, all], after } = await page.evaluate(() => Object.fromEntries(['before', 'after'].map((name) =>
            [name, [`.${name} .pic`, `.${name} .win`].map((at) => document.querySelector(at).getBoundingClientRect().height)])));
        assert.ok(has < all / 2, `${has} of ${all}`);
        assert.ok(Math.abs(after[0] - after[1]) < 3, `${after}`);
        assert.notEqual(await page.locator('.after .pic').evaluate((e) => getComputedStyle(e).backgroundColor), 'rgba(0, 0, 0, 0)');
    }
    finally
    {
        come();
        await context.close();
    }
});

test('before-after: without scripts, each view\'s pictures are a link away', async () =>
{
    const result = await both({ a: words(3), b: words(3) }, { a: words(4), b: words(3) }, { widths: [390, 800] });
    await opened(result, { javaScriptEnabled: false }, async (page) =>
        assert.deepEqual(await page.locator('section.page a').evaluateAll((all) => all.map((e) => e.getAttribute('href'))),
            ['pictures/1-before.webp', 'pictures/1-after.webp', 'pictures/2-before.webp', 'pictures/2-after.webp']));
});

test('before-after: the page itself has nothing cut, small, faint or unnamed', async () =>
{
    const axe = createRequire(import.meta.url)('axe-core').source;
    const site = (n) => ({ a: words(n), b: words(2 * n), c: words(3 * n), d: words(4 * n), same: words(2), ...n > 3 ? { new: words(2) } : {} });
    const result = await both(site(3), { ...site(4), odd: '<img src="/none.png" alt="">', b: `${words(8)}<img src="/none.png" alt="">` }, { accept: [{ doubt: '/other', reason: 'the other' }], themes: ['light', 'dark'], mask: [{ selector: 'p:first-child', reason: 'the first' }] });

    for (const width of [390, 1280])
        for (const colorScheme of ['light', 'dark'])
            await opened(result, { viewport: { width, height: 900 }, colorScheme, bypassCSP: true }, async (page) =>
            {
                for (const s of await page.locator('summary').all())
                    if (!await s.evaluate((e) => e.parentElement.open))
                        await s.click();
                const { findings } = await layout(page, { ignore: [{ selector: '.win img', kind: 'cut', reason: 'only the part that changed is shown' }] });
                assert.deepEqual(findings.map((f) => [f.id, f.name, f.detail]), []);
                await page.evaluate(axe);
                for (const how of await page.locator('input[name=how]:visible').all())
                {
                    await how.check();
                    assert.deepEqual(await page.evaluate(async () => (await window.axe.run()).violations.map((v) => [v.id, v.nodes[0].html])), []);
                }
            });
});

test('before-after: refuses what can\'t work, and keeps no half of a run', async () =>
{
    await assert.rejects(run({ a: words(1) }, { mask: [{ selector: 'p' }] }), /mask needs a selector and a reason/);
    await assert.rejects(run({ a: words(1) }, { time: 'noon' }), /no such time: noon/);
    await assert.rejects(run({ a: words(1) }, { widths: [] }), /shoot: widths is empty/);

    const a = await run({ a: words(1) }), b = await run({ a: words(1) });
    /* Nothing that was there is touched, whosever it is. */
    const full = path.join(dir, 'full'), kept = path.join(full, 'pictures', 'run'), all = async () => (await fs.readdir(full, { recursive: true })).sort();
    await fs.cp(a.out, kept, { recursive: true });
    const there = await all();
    for (const act of [() => join({ out: kept }, b, { out: full }), () => join(b, { out: kept }, { out: full }), () => join(a, b, { out: kept }), () => run({ a: words(1) }, { out: full })])
        await assert.rejects(act(), /has something in it/);
    assert.deepEqual(await all(), there);

    await assert.rejects(join(a, a), /is both runs/);
    for (const [what, options] of [['accept', { accept: [{ doubt: 'a', reason: 'b' }] }], ['time', { time: '2026-01-02T12:00:00Z' }], ['height', { height: 800 }]])
        await assert.rejects(join(a, await run({ a: words(1) }, options)), new RegExp(`the runs differ in ${what}: `));

    /* What one run doesn't say of itself isn't known to be the other's. */
    const said = JSON.parse(await fs.readFile(path.join(a.out, 'views.json'), 'utf8')), odd = path.join(dir, 'odd');
    for (const browser of [null, undefined])
    {
        await fs.mkdir(odd, { recursive: true });
        await fs.writeFile(path.join(odd, 'views.json'), JSON.stringify({ ...said, settings: { ...said.settings, browser } }));
        for (const pair of [[a, { out: odd }], [{ out: odd }, a]])
            await assert.rejects(join(...pair), /the runs differ in browser: /);
    }

    const [odder, oddest] = ['odder', 'oddest'].map((name) => path.join(dir, name));
    for (const what of ['height', 'browser', 'time'])
    {
        const { [what]: _, ...settings } = said.settings;
        for (const out of [odder, oddest])
        {
            await fs.mkdir(out, { recursive: true });
            await fs.writeFile(path.join(out, 'views.json'), JSON.stringify({ ...said, settings }));
        }
        await assert.rejects(join({ out: odder }, { out: oddest }), new RegExp(`neither run says its ${what}`));
    }

    /* As a run that's killed would leave it. */
    let half;
    const out = path.join(dir, 'half');
    await run({ a: words(1) }, { out }, ['a'], { a: { open: async () => { half = await join({ out }, b).catch((e) => e.message); } } });
    assert.match(half, /ENOENT.*views\.json/);
});

go();
