/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * What test/before-after*.test.mjs share: a browser, pages answered from
 * here, and all their tests at once.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test as testOne } from 'node:test';
import { pathToFileURL } from 'node:url';

import { beforeAfter, sealed, shoot } from '../node/index.mjs';

let chromium = null;
export let why = false;

try
{
    ({ chromium } = await import('playwright'));
    await fs.access(chromium.executablePath());
}
catch (e)
{
    why = `no Playwright Chromium (${e.message.split('\n')[0]})`;
}

let seal, runs = 0;
export let browser, dir;

/* All the tests at once, as a view is mostly waiting, but only so many contexts:
   more to a processor, and pages take too long to answer. */
const tests = [];
export const test = (name, act) => tests.push([name, { skip: why }, act]);
export const go = () => describe('before-after', { concurrency: tests.length }, () => tests.forEach((one) => testOne(...one)));
const CPUS = os.availableParallelism();
const limited = (most) =>
{
    const waiting = [];
    let busy = 0;
    return async (act) =>
    {
        if (busy === most)
            await new Promise((ok) => waiting.push(ok));
        else
            busy++;
        try
        {
            return await act();
        }
        finally
        {
            if (waiting.length)
                waiting.shift()();
            else
                busy--;
        }
    };
};
const drawing = limited(Math.min(8 * CPUS, 48)), joining = limited(CPUS);

before(async () =>
{
    if (why)
        return;
    seal = await sealed();
    browser = await chromium.launch({ env: seal.env });
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-before-after-'));
});

after(async () =>
{
    await browser?.close();
    await seal?.close();
    if (dir)
        await fs.rm(dir, { recursive: true });
});

/* `site' is each page's body by its name, or a function giving it anew each
   time, or what to answer instead. */
export const run = (site, options = {}, names = Object.keys(site), more = {}, set = () => {}) => drawing(async () =>
{
    const context = await browser.newContext({ baseURL: 'https://site.test' }), out = options.out ?? path.join(dir, `run-${++runs}`);

    try
    {
        set(context);
        await context.route('**/*', async (r) =>
        {
            const page = site[decodeURIComponent(new URL(r.request().url()).pathname.slice(1))] ?? { status: 404, body: 'Not here' };
            const it = typeof page === 'function' ? await page() : page;
            if (it === 'cut')
                return r.abort('connectionreset');
            return r.fulfill(typeof it === 'string' ? { contentType: 'text/html', body: `<!doctype html><html lang="en"><title>t</title>
                <style>body { margin: 20px; font: 16px/1.4 sans-serif; color: #222; background: #fff }</style>${it}` } : it);
        });
        return { out, ...await shoot(context, names.map((name) => ({ name, url: `/${encodeURIComponent(name)}`, ...more[name] })), { widths: [390], ...options, out }) };
    }
    finally
    {
        await context.close();
    }
});

/* The same, a few pages at a time and each few in a context of its own, as one
   run: a view is mostly waiting. */
export const spread = async (site, options, names, more) =>
{
    const few = await Promise.all(Array.from({ length: Math.ceil(names.length / 3) }, (_, n) => run(site, options, names.slice(3 * n, 3 * n + 3), more)));
    const out = path.join(dir, `run-${++runs}`), views = [];
    await fs.mkdir(path.join(out, 'pictures'), { recursive: true });
    const lists = await Promise.all(few.map(async (r) => JSON.parse(await fs.readFile(path.join(r.out, 'views.json'), 'utf8'))));
    for (const [n, list] of lists.entries())
    {
        const at = (it) => ({ ...it, file: it.file?.replace('pictures', `pictures/${n}`) ?? null });
        await fs.rename(path.join(few[n].out, 'pictures'), path.join(out, 'pictures', `${n}`));
        views.push(...list.views.map((v) => ({ ...at(v), windows: v.windows.map(at) })));
    }
    await fs.writeFile(path.join(out, 'views.json'), JSON.stringify({ ...lists[0], views }));
    return { out, views };
};
export const join = (a, b, options = {}) => joining(() => beforeAfter(browser, a.out, b.out, { out: path.join(dir, `page-${++runs}`), ...options }));
export const both = async (was, is, options = {}, more = {}) =>
{
    const names = [...new Set([...Object.keys(is), ...Object.keys(was)])];
    return join(...await Promise.all([was, is].map((site) => run(site, options, names, more))), more.join);
};
/* An app that scrolls in a box of its own. */
export const shell = '<body style="margin:0;height:100vh;overflow:hidden"><main id="list" style="height:100%;overflow-y:auto">';
export const words = (n, from = 0) => Array.from({ length: n }, (_, i) => `<p>Line ${from + i} of ${(from + i) * 7919}</p>`).join('');
export const photo = (n) => `<i style="display:block;width:${n}px;height:${n}px;background:teal"></i>`;
export const opened = async (result, options, use) =>
{
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, ...options });
    try
    {
        const page = await context.newPage(), wrong = [];
        page.on('console', (m) => wrong.push(m.text()));
        page.on('pageerror', (e) => wrong.push(e.message));
        page.on('request', (r) => { if (!r.url().startsWith(pathToFileURL(path.dirname(result.index)).href)) wrong.push(r.url()); });
        await page.goto(pathToFileURL(result.index).href);
        await use(page);
        assert.deepEqual(wrong, []);
    }
    finally
    {
        await context.close();
    }
};

export const write = (side) => `document.querySelector('p').textContent = 'Here in ${side}'`;
/* A page that does something to `what' as it comes in sight and goes. */
export const near = (what, does) => (side) => `<div style="height:1500px"></div>${what(side)}<div style="height:1500px"></div>
    <script>const e = document.currentScript.previousElementSibling.previousElementSibling; new IntersectionObserver(([{ isIntersecting: on }]) => { ${does(side)} }).observe(e)</script>`;
export const sale = (does) => near((side) => `<h2>Sale in ${side}</h2>`, () => does);
/* One that tells something only from down the page. */
export const scrolled = (when, side, style = '') => `<div style="height:1500px"></div><h2 style="${style}">Soon</h2><div style="height:1500px"></div>
    <script>const tell = () => { document.querySelector('h2').textContent = scrollY > 700 && scrollY < 1500 ? 'Sale in ${side}' : 'Soon'; }; onscroll = () => { ${when}; }</script>`;
/* Text where the window's foot has a bar at first, and its top later on. */
export const wrapped = (style) => (side) => `${words(90)}<p style="position:absolute;top:660px">Sale in ${side}</p><div style="position:fixed;${style}">
    ${['top:0', 'top:650px'].map((at) => `<nav style="position:absolute;left:0;width:100%;height:250px;background:#ccc;${at}">Home</nav>`).join('')}</div>`;
export const bar = (style) => `<nav style="position:fixed;left:0;width:100%;height:60px;background:#ccc;${style}">Home</nav>`;
