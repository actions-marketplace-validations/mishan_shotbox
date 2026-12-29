/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * What shoot() and beforeAfter() say of one kind of page after another: those
 * that can't be known, those that only look the same, and ordinary ones.
 */

import assert from 'node:assert/strict';

import { doubtsOf } from '../node/verdict.mjs';
import { bar, go, join, near, opened, run, sale, scrolled, shell, spread, test, words, wrapped, write } from './before-after.mjs';

/* Each thing that can't be known, on a page that looks the same in both runs:
   what's before, what's after if it's another, the page's own options, and how
   it's told. */
const who = (style, more = '') => `<b class="who" style="position:absolute;top:50px;left:9px;width:60px;height:20px;${style}">Ann</b>${more}`;
const DOUBTS = {
    'a stream': ['<script>fetch("/never")</script>', null, {}, /^a stream: still waiting for \/never/],
    'one call after another': ['<script>setInterval(() => fetch("/fine"), 150)</script>', null, {}, /still waiting for \/fine/],
    'a call every so often': ['<script>setInterval(() => fetch("/fine"), 700)</script>', null, {}, /still waiting for \/fine/],
    'a frame with no page yet': ['<iframe src="/never"></iframe>', null, {}, /nothing is known of a frame/],
    'a picture asked for as it\'s opened': ['<p>Here</p>', null, { open: (page) => page.evaluate(() => { document.body.append(Object.assign(new Image(), { src: '/never' })); }) }, /still waiting for \/never/],
    'a picture not there': ['<img src="/none.png" alt="">', null, {}, /failed: \/none\.png \(404\)/],
    'a picture that\'s none': ['<img src="data:image/png;base64,AAAA" alt="None">', null, {}, /failed: data:image\/png;base64,AAAA \(no picture\)/],
    'a background not there': ['<p style="background:url(/none.png)">Here</p>', null, {}, /failed: \/none\.png \(404\)/],
    'a font not there': ['<style>@font-face { font-family: f; src: url(/none.woff) } p { font-family: f }</style><p>Here</p>', null, {}, /failed: \/none\.woff \(404\)/],
    'a style not there': ['<link rel="stylesheet" href="/none.css"><p>Here</p>', null, {}, /failed: \/none\.css \(404\)/],
    'a call cut off': ['<script>fetch("/cut").catch(() => {})</script>', null, {}, /failed: \/cut \(net::ERR_/],
    'a script that threw': ['<p>Here</p><script>undefined.name</script>', null, {}, /an error in its script: Cannot read/],
    'still loading': ['<p aria-busy="true">Wait</p>', null, {}, /it says it is still loading p/],
    'moving': [`<p>0</p><script>new Worker(URL.createObjectURL(new Blob(['let n = 0; setInterval(() => postMessage(++n), 40)']))).onmessage = (e) => { document.querySelector('p').textContent = e.data; }</script>`, null, {}, /still moving: \d+ x \d+ px at \d+,\d+/],
    'an app in a fixed frame': [`${shell}${words(60)}</main>`, `${shell}${words(59)}</main>`, {}, /only what shows was compared of main#list/],
    'a row that goes sideways': ['<div class="tabs" style="overflow-x:auto;white-space:nowrap"><p style="width:900px">Tabs</p></div>', null, {}, /compared of div\.tabs/],
    'a box in a shadow root': ['<x-list></x-list><script>document.querySelector("x-list").attachShadow({ mode: "open" }).innerHTML = "<ol style=\'height:50px;overflow:auto\'><li style=\'height:200px\'>One</ol>"</script>', null, {}, /compared of ol/],
    'a frame': [`<iframe srcdoc="${words(20)}"></iframe>`, null, {}, /compared of a frame/],
    'a page longer than a picture': ['<div style="height:17000px"></div>', null, {}, /only its first 16000 px were compared of 17040/],
    'a mask that moved': [who('left:9px'), who('left:15px'), {}, /masked on one side only: 70 x 24 px at 7,48/],
    'a mask that moved down': [who(''), who('top:300px'), {}, /masked on one side only: 64 x 274 px at 7,48/],
    'a mask that grew': [who(''), who('width:90px'), {}, /masked on one side only: 30 x 24 px at 71,48/],
    'a mask that\'s gone': [who(''), '<p></p>', {}, /masked on one side only: 64 x 24 px at 7,48/],
    'where it was opened to': ['<p>Here</p><script>const to = "/one"</script>', '<p>Here</p><script>const to = "/two"</script>', { open: (page) => page.evaluate('history.pushState(0, "", to)') }, /it ended at \/one before, and at \/two after/],
};

test('before-after: whatever can\'t be known of a page is told, and isn\'t called the same', async () =>
{
    const names = ['fine', ...Object.keys(DOUBTS)], more = Object.fromEntries(Object.entries(DOUBTS).map(([k, [, , m]]) => [k, m]));
    const site = (side) => ({ fine: words(3), never: () => new Promise(() => {}), cut: 'cut', ...Object.fromEntries(Object.entries(DOUBTS).map(([k, d]) => [k, d[side] ?? d[0]])) });
    const mask = [{ selector: '.who', reason: 'who is on' }];
    const result = await join(await spread(site(0), { mask }, names, more), await spread(site(1), { mask }, names, more));

    assert.deepEqual(result.same.map((v) => v.page), ['fine'], result.text);
    assert.deepEqual([result.changed.map((v) => v.page).filter((name) => name !== 'moving'), result.missing], [[], []], result.text);
    assert.match(result.text, new RegExp(`; ${names.length - 1} can't be vouched for`));
    await opened(result, {}, async (page) =>
    {
        assert.match(await page.locator('header').innerText(), new RegExp(`${result.changed.length ? `1 of ${names.length} pages changed` : 'No difference found in 1 view of 1 page'}, ${names.length - 1} pages can't be vouched for`));
        await page.getByText(/^\d+ pages can't be vouched for$/).last().click();
        const told = Object.fromEntries(await page.locator('.bad li').evaluateAll((all) => all.map((e) => [e.querySelector('b').textContent, e.textContent])));
        for (const [name, [, , , how]] of Object.entries(DOUBTS))
            assert.match(told[name] ?? '', how, name);
        /* Two that differ only under a mask are both there to look at. */
        for (const [name, count] of [['a mask that grew', 2], ['a frame', 1]])
            assert.equal(await page.locator('.bad li').filter({ hasText: `${name}:` }).locator('a').count(), count);
    });
});

/* Pages that aren't the same in both runs once they're finished, and look it
   until then: the page by its run, its options, and the doubt that says so if it
   isn't waited for and told as a change. */
const TWICE = /not the same twice in one run: /, STUCK = /^(the page didn't answer in 30 s|Timeout 30000ms exceeded\.)$/;
const UNFINISHED = {
    'told by what comes after a refusal': [(side) => `<p>Loading</p><script>fetch('/api/me').then(() => { ${write(side)}; })</script>`, {}, null],
    'busy in a box that scrolls': [() => '<div class="feed" aria-busy="true" style="height:50px;overflow:auto"><p style="height:90px">Loading</p></div>', {}, 'it says it is still loading div.feed'],
    'in a box named much as another': [() => ['feed', 'feeds-old'].map((name) => `<div class="${name}" style="height:50px;overflow:auto"><p style="height:90px">One</p></div>`).join(''), {}, 'only what shows was compared of div.feeds-old'],
    'a timer after a timer\'s call': [(side) => `<p>Loading</p><script>setTimeout(() => fetch('/fine').then(() => setTimeout(() => { ${write(side)}; }, 50)), 2000)</script>`, {}, null],
    'a timer after a timer': [(side) => `<p>Loading</p><script>setTimeout(() => setTimeout(() => { ${write(side)}; }, 900), 2000)</script>`, {}, null],
    'calls and timers in turn': [(side) => `<p>Loading</p><script>const turn = (n) => fetch('/fine').then(() => setTimeout(() => { if (n) turn(n - 1); else { ${write(side)}; } }, 300)); setTimeout(turn, 2000, 3)</script>`, {}, null],
    'a frame level with a mask': [(side) => `<div class="ad" style="width:340px;height:300px">Ad</div><div style="height:700px"></div><iframe style="display:block;height:100px" srcdoc="${words(20).replace('of 150', `of ${side}`)}"></iframe><div style="height:2000px"></div>`,
        { open: (page) => page.evaluate(() => scrollTo(0, 950)), mask: [{ selector: '.ad', reason: 'an ad' }] }, 'only what shows was compared of a frame'],
    'a frame beside a mask': [(side) => `<div class="ad" style="width:340px;height:300px">Ad</div><iframe style="position:absolute;left:1020px;top:50px;width:200px;height:100px" srcdoc="${words(20).replace('of 150', `of ${side}`)}"></iframe><div style="width:3000px;height:10px"></div>`,
        { open: (page) => page.evaluate(() => scrollTo(980, 0)), mask: [{ selector: '.ad', reason: 'an ad' }] }, 'only what shows was compared of a frame'],
    'a picture that never comes': ['<p>Here</p><img src="/never" alt="">', {}, 'still waiting for /never'],
    'a frame that never comes': ['<p>Here</p><iframe src="/never"></iframe>', {}, 'still waiting for /never'],
    'faded out but in view': [sale('e.style.opacity = +on'), {}, null],
    'hidden but in view': [sale('e.style.visibility = on ? "" : "hidden"'), {}, null],
    'hidden a while after': [sale('if (on) e.style.opacity = 1; else setTimeout(() => { e.style.opacity = 0; }, 400)'), {}, null],
    'there only in view': [(side) => `<div style="height:1500px"></div><section style="height:200px"></section><div style="height:1500px"></div>
        <script>const at = document.querySelector('section'); new IntersectionObserver(([e]) => { at.innerHTML = e.isIntersecting ? '<h2>Sale in ${side}</h2>' : ''; }).observe(at)</script>`, {}, null],
    'told by a service worker': [(side) => `<p>Loading</p><script>navigator.serviceWorker.onmessage = () => { ${write(side)}; }; navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).then((r) => r.active.postMessage(0))</script>`, {}, TWICE],
    'a task put off': [(side) => `<p>Loading</p><script>scheduler.postTask(() => { ${write(side)}; }, { delay: 3000 })</script>`, {}, TWICE],
    'a worker\'s timer': [(side) => `<p>Loading</p><script>new Worker(URL.createObjectURL(new Blob(['setTimeout(() => postMessage(0), 3000)']))).onmessage = () => { ${write(side)}; }</script>`, {}, TWICE],
    'timers set out of turn': [(side) => `<p>Loading</p><script>setTimeout(() => { ${write(side)}; }, 8000); setTimeout(() => { document.querySelector('p').textContent = 'Wait'; }, 4000)</script>`, {}, null],
    'timers out of turn, and a slow picture': [(side) => `<p>Loading</p><img src="/slow" alt=""><script>setTimeout(() => { ${write(side)}; }, 8000); setTimeout(() => { document.querySelector('p').textContent = 'Wait'; }, 4000)</script>`, {}, null],
    'busy all over': [() => '<p>Loading</p><script>document.documentElement.ariaBusy = "true"</script>', {}, 'it says it is still loading html'],
    'gone at the first scroll': [(side) => `<h2>Only at first, in ${side}</h2><div style="height:3000px"></div><script>addEventListener('scroll', () => document.querySelector('h2')?.remove())</script>`, {}, 'gone by the picture: h2'],
    'gone a while after the first scroll': [(side) => `<h2>Only at first, in ${side}</h2><div style="height:3000px"></div><script>addEventListener('scroll', () => setTimeout(() => document.querySelector('h2')?.remove(), 400))</script>`, {}, 'gone by the picture: h2'],
    'a mask that grew, as gray as the page': [(side) => `<body style="background:#888"><i class="who" style="display:block;height:20px;width:${side === 'one' ? 50 : 150}px"></i>`, {}, 'masked in other places on either side'],
    'a shade off, then another color, the second time': [() => { let times = 0; return () => { const n = +(times++ > 0); return `<i style="position:fixed;top:0;left:0;width:50px;height:50px;background:gray"></i><div style="height:3000px"></div>
        <script>onscroll = () => { document.querySelector('i').style.background = scrollY > 1200 && ${n} ? 'gold' : scrollY ? 'rgb(100 100 ${100 + n})' : 'gray'; }</script>`; }; }, {}, /not the same twice in one run, scrolled to /],
    'masked elsewhere the second time': [() => { let times = 0; return () => `<b class="who" style="display:block;width:${times++ ? 90 : 60}px">Ann</b>`; }, {}, 'not the same twice in one run: where it was masked'],
    'other words in view, on a page that was opened': [(side) => `<div style="height:1500px"></div><h2>Soon</h2><div style="height:1500px"></div>
        <script>const h = document.querySelector('h2'); new IntersectionObserver(([e]) => { h.textContent = e.isIntersecting ? 'Sale in ${side}' : 'Soon'; }).observe(h)</script>`, { open: async () => {} }, null],
    'asked for in view, on a page that was opened': [() => `<div style="height:1500px"></div><img alt="" width="50" height="50"><script>const i = document.querySelector('img'); new IntersectionObserver(([e]) => { if (e.isIntersecting) i.src = '/slow'; }).observe(i)</script>`, { open: async () => {} }, null],
    'in view, where a timer made the page that long': [(side) => `<main></main><script>setTimeout(() => { document.querySelector('main').innerHTML = '<div style="height:1500px"></div><h2 style="opacity:0">Sale in ${side}</h2><div style="height:1500px"></div>'; const h = document.querySelector('h2'); new IntersectionObserver(([e]) => { h.style.opacity = +e.isIntersecting; }).observe(h); }, 9000)</script>`, {}, null],
    'in view to the side': [(side) => `<div style="width:1500px;height:9px"></div><h2 style="position:absolute;left:1000px">Sale in ${side}</h2><script>const h = document.querySelector('h2'); new IntersectionObserver(([e]) => { h.style.opacity = +e.isIntersecting; }).observe(h)</script>`, {}, null],
    'under a bar at the foot': [(side) => `${words(60)}<p style="position:absolute;top:860px">Sale in ${side}</p><nav style="position:fixed;bottom:0;left:0;width:100%;height:60px;background:#ccc">Home</nav>`, {}, null],
    'under a bar that comes with a scroll': [(side) => `<div style="height:3000px"></div><p style="position:absolute;top:790px">Sale in ${side}</p><nav hidden style="position:fixed;top:0;left:0;width:100%;height:90px;background:#ccc">Home</nav><footer style="position:fixed;bottom:0;left:0;width:100%;height:120px;background:#ccc">Foot</footer>
        <script>onscroll = () => { document.querySelector('nav').hidden = !scrollY; }</script>`, {}, null],
    'drawn as it\'s scrolled to': [near((side) => `<canvas width="200" height="50"></canvas>`, (side) => `const at = e.getContext('2d'); at.clearRect(0, 0, 200, 50); if (on) at.fillText('Sale in ${side}', 9, 20)`), {}, null],
    'as long as it\'s scrolled to': [near(() => '<div style="height:9px;background:teal"></div>', (side) => `e.style.width = on ? '${side === 'one' ? 60 : 90}px' : '30px'`), {}, null],
    'of another color in view': [near(() => '<div style="height:90px"></div>', (side) => `e.style.background = on ? '${side === 'one' ? 'teal' : 'gold'}' : ''`), {}, null],
    'typed in view': [near(() => '<input>', (side) => `e.value = on ? 'Sale in ${side}' : ''`), {}, null],
    'told in a frame in view': [near(() => '<iframe srcdoc="<p>Soon</p>"></iframe>', (side) => `const p = e.contentDocument?.querySelector('p'); if (p) p.textContent = on ? 'Sale in ${side}' : 'Soon'`), {}, null],
    'told in a closed shadow root in view': [near(() => '<div style="height:50px"></div>', (side) => `e.root ??= e.attachShadow({ mode: 'closed' }); e.root.innerHTML = on ? '<p>Sale in ${side}</p>' : ''`), {}, null],
    'told a frame after a scroll': [(side) => scrolled('requestAnimationFrame(tell)', side), {}, null],
    'told once a scroll has ended': [(side) => scrolled('clearTimeout(window.late); window.late = setTimeout(tell, 500)', side), {}, null],
    'told by a call after a scroll': [(side) => scrolled("fetch('/soon').then(() => setTimeout(tell, 500))", side), {}, null],
    'told by what stays in the window': [(side) => scrolled('tell()', side, 'position:fixed;top:0'), {}, null],
    'told by what never stops moving': [(side) => `<style>@keyframes s { to { transform: translateX(20px) } }</style>${scrolled('tell()', side, 'animation:s 1.3s linear infinite')}`, {}, null],
    'told by what blinks': [(side) => `<style>@keyframes b { 50% { opacity: 1 } }</style><p>Here</p><h2 style="opacity:0;animation:b 1.3s infinite">Sale in ${side}</h2>`, {}, null],
    'told in a box that blinks': [(side) => `<style>@keyframes b { 50%, 70% { visibility: visible } }</style><p>Here</p><div style="visibility:hidden;animation:b 1.3s steps(1) infinite"><h2>Sale in ${side}</h2></div>`, {}, null],
    'one of the slides that take turns': [(side) => `<style>@keyframes b { 0%, 20%, 30%, 100% { opacity: 0 } 25% { opacity: 1 } }</style><p>Here</p><h2 style="opacity:0;animation:b 9s infinite">Sale in ${side}</h2>`, {}, null],
    'there at the end of what\'s begun by a scroll': [sale('e.style.transition = "opacity 60s step-end"; e.style.opacity = +on'), {}, null],
    'told by what blinks in a frame': [(side) => `<p>Here</p><iframe srcdoc="<style>@keyframes b { 50% { opacity: 1 } } h2 { opacity: 0; animation: b 9s infinite }</style><h2>Sale in ${side}</h2>"></iframe>`, {}, null],
    'told by what passes by': [(side) => `<style>@keyframes b { from { opacity: 1; transform: translateX(-400px) } to { opacity: 1; transform: translateX(400px) } }</style><p>Here</p><h2 style="opacity:0;animation:b 9s linear infinite">Sale in ${side}</h2>`, {}, null],
    'told by what blinks where none can reach': [(side) => `<p>Here</p><div></div><script>document.querySelector('div').attachShadow({ mode: 'closed' }).innerHTML = '<style>@keyframes b { 50% { opacity: 1 } } h2 { opacity: 0; animation: b 1.3s infinite }</style><h2>Sale in ${side}</h2>'</script>`, {}, null],
    'near the edge of the window': [(side) => `<p>Here</p><div style="height:1660px"></div><h2>Sale in ${side}</h2><div style="height:1500px"></div>
        <script>new IntersectionObserver(([e]) => { e.target.style.opacity = +e.isIntersecting; }, { rootMargin: '0px 0px -100px 0px' }).observe(document.querySelector('h2'))</script>`, {}, null],
    'there with most of its part in sight': [(side) => `<p>Here</p><div style="height:1340px"></div><section style="height:800px"></section><div style="height:1500px"></div>
        <script>const at = document.querySelector('section'); new IntersectionObserver(([e]) => { at.innerHTML = e.intersectionRatio >= 0.6 ? '<h2 style="padding-top:350px">Sale in ${side}</h2>' : ''; }, { threshold: 0.6 }).observe(at)</script>`, {}, null],
    'under bars in what fills the window': [wrapped('inset:0;pointer-events:none'), {}, null],
    'under bars in what has no height': [wrapped('top:0;left:0;width:100%'), {}, null],
    'told by a bar that comes on the way up': [(side) => `<nav hidden style="position:fixed;top:0;background:#ccc">Sale in ${side}</nav><div style="height:3000px"></div><p>End</p><script>let was = 0; onscroll = () => { document.querySelector('nav').hidden = !scrollY || scrollY >= was; was = scrollY; }</script>`, {}, null],
    'more without end': [() => `<main>${words(30)}</main><footer>More</footer><script>new IntersectionObserver(([e], o) => { if (!e.isIntersecting) return; document.querySelector('main').insertAdjacentHTML('beforeend', '<p style="height:1500px">More</p>'); o.unobserve(e.target); o.observe(e.target); }).observe(document.querySelector('footer'))</script>`, {}, /only its first 16000 px were compared of \d+$/],
    'passing by in a long line': [() => `<style>@keyframes s { to { transform: translateX(-100%) } } p { white-space: nowrap; width: max-content }</style><div style="overflow:hidden"><p style="animation:s 20s linear infinite">${'News as it comes. '.repeat(30)}</p></div>`, {}, 'only parts were looked at of what passes by: p'],
    'more once it\'s scrolled back up': [(side) => `<p>Here</p><main style="height:2000px"></main><script>let was = 0; onscroll = () => { if (scrollY && scrollY < was && was > 1000 && window.end) document.querySelector('main').insertAdjacentHTML('afterend', '<p style="height:900px">More in ${side}</p>'); window.end = scrollY + innerHeight >= document.documentElement.scrollHeight - 1; was = scrollY; }</script>`, { open: async () => {} }, /it grew once its end was reached, to \d+ px$/],
    'longer than a picture for a while': [() => '<p>Here</p><main style="height:9000px"></main><script>onscroll = () => { document.querySelector("main").style.height = scrollY > 3000 && scrollY < 5000 ? "17000px" : "9000px"; }</script>', {}, /only its first 16000 px were compared of \d+$/],
    'there once most of it was in sight': [(side) => `<p>Here</p><div style="height:1140px"></div><section style="height:800px"></section><div style="height:1500px"></div>
        <script>new IntersectionObserver(([e]) => { if (e.intersectionRatio >= 0.9) e.target.innerHTML = '<h2>Sale in ${side}</h2>'; }, { threshold: 0.9 }).observe(document.querySelector('section'))</script>`, {}, null],
    'under a bar at the very end': [(side) => `<div style="height:3000px"></div><p>Soon</p><div style="position:fixed;bottom:0;left:0;right:0;height:300px;background:#ccc">We keep some</div>
        <script>new IntersectionObserver(([e]) => { e.target.textContent = e.isIntersecting ? 'Sale in ${side}' : 'Soon'; }).observe(document.querySelector('p'))</script>`, {}, 'some of it is always under div'],
    'under a bar at the very start': [(side) => `<p>Sale in ${side}</p>${words(60)}<nav style="position:fixed;top:0;left:0;right:0;height:60px;background:#ccc">Home</nav>`, {}, 'some of it is always under nav'],
    'a color under a bar at the very start': [(side) => `<div style="height:40px;background:${side === 'one' ? 'red' : 'blue'}"></div>${words(60)}<nav style="position:fixed;top:0;left:0;right:0;height:60px;background:#ccc">Home</nav>`, {}, 'some of it is always under nav'],
    'in fields between tall bars': [(side) => `<div style="height:4000px;position:relative">${Array.from({ length: 80 }, (_, n) => `<input style="position:absolute;left:0;top:${n * 50}px;height:20px">`).join('')}</div>${bar('top:0;height:300px')}${bar('bottom:0;height:300px')}
        <script>onscroll = () => document.querySelectorAll('input').forEach((e, n) => { e.value = scrollY <= 500 ? '' : n % 9 === 4 ? '${side}' : 'x'; })</script>`, {}, null],
    'passing by after a rest': [() => `<style>@keyframes s { 0%, 50% { transform: none } to { transform: translateX(-100%) } } p { white-space: nowrap; width: max-content }</style><div style="overflow:hidden"><p style="animation:s 20s linear infinite">${'News as it comes. '.repeat(20)}</p></div>`, {}, 'only parts were looked at of what passes by: p'],
    'covered after a minute and a half': [(side) => `${scrolled('tell()', side)}<script>setTimeout(() => { document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0;background:#fff">Still there?</div>'); }, 90000)</script>`, {}, null],
    'signed out after a minute and a half': [(side) => `${scrolled('tell()', side)}<script>setTimeout(() => { document.body.innerHTML = '<p>Signed out</p>'; }, 90000)</script>`, {}, null],
    'nothing at all': [() => '<div style="height:300px"></div>', {}, 'nothing shows on it'],
    'still loading further down': [() => '<div style="height:1500px"></div><p>Soon</p><div style="height:1500px"></div><script>onscroll = () => { document.querySelector("p").ariaBusy = `${scrollY > 700 && scrollY < 1500}`; }</script>', {}, 'it says it is still loading p'],
    'stuck in a timer': [(side) => `<p>${side}</p><script>setTimeout(() => { for (;;) {} }, 58000)</script>`, {}, STUCK],
    'stuck as it loads': [(side) => `<p>${side}</p><script>for (;;) {}</script>`, {}, STUCK],
};

const ANY = { fine: words(1), soon: async () => { await new Promise((ok) => setTimeout(ok, 700)); return words(1); }, never: () => new Promise(() => {}), cut: 'cut', 'api/me': async () => { await new Promise((ok) => setTimeout(ok, 3000)); return { status: 401, body: '' }; },
    'sw.js': { contentType: 'text/javascript', body: 'onmessage = (e) => e.waitUntil(fetch("/slow").then(() => e.source.postMessage(0)))' } };
const slow = async (side) => { await new Promise((ok) => setTimeout(ok, 2500)); return { contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9" fill="${side === 'one' ? 'teal' : 'gold'}"/></svg>` }; };

for (const [name, [page, more, about]] of [...Object.entries(UNFINISHED), ...Object.entries(DOUBTS).map(([name, [was, is, more, how]]) => [name, [(side) => side === 'two' ? is ?? was : was, more, how]])])
    test(`before-after: never the same, whatever else about it is taken: ${name}`, async () =>
    {
        const stuck = about === STUCK, mask = [{ selector: '.who', reason: 'who is on' }];
        const look = async (accept) =>
        {
            const [a, b] = await Promise.all(['one', 'two'].map((side) => run({ ...ANY, slow: () => slow(side), [name]: typeof page === 'string' ? page : page(side) }, { mask, accept }, stuck ? [name, 'fine'] : [name], { [name]: more })));
            const result = await join(a, b), lines = [...new Set([...a.views, ...b.views].flatMap(doubtsOf))];
            const mine = (line) => about && (typeof about === 'string' ? line === about : about.test(`${name}: ${line}`));
            const told = `with ${accept.map((d) => d.doubt)}: ${result.text}`;
            /* What's drawn after one that's stuck is drawn in a tab of its own. */
            assert.deepEqual([result.same.map((v) => v.page), result.missing.length], [stuck ? ['fine'] : [], +stuck], told);
            assert.ok(stuck ? result.missing.some((v) => v.failed.every((how) => STUCK.test(how)))
                : result.changed.length || result.doubted.some((v) => v.doubts.some(({ doubt }) => mine(doubt))), told);
            return { others: lines.filter((line) => !mine(line)), own: lines.filter(mine) };
        };
        const { others, own } = await look([]);
        /* A part of the line of its own doubt isn't that line. */
        const parts = [...own, ...others].flatMap((line) => [line.slice(0, -1), line.slice(1), line.split(' ').at(-1), line.split(' ').at(-2)]).filter((part) => part && !own.includes(part));
        /* Nor is one that would take its failing leave not to wait. */
        const calls = about ? [] : [/fine/, /api.me/];
        await look([...others, ...parts, ...calls].map((doubt) => ({ doubt, reason: 'not that' })));
    });

/* What's on any site, and moves, comes with a scroll or covers what's under it,
   none of it a change or in doubt. */
const ORDINARY = {
    'short': words(3),
    'long': words(150),
    'a bar on top': `${bar('top:0')}<main style="padding-top:60px">${words(60)}</main>`,
    'a bar at the foot': `<main style="padding-bottom:60px">${words(60)}</main>${bar('bottom:0')}`,
    'an empty box to clear a bar at the foot': `${words(60)}<div style="height:80px"></div>${bar('bottom:0')}`,
    'both bars': `${bar('top:0')}<main style="padding:60px 0">${words(60)}</main>${bar('bottom:0')}`,
    'a bar that sticks': `<h1>Shop</h1><nav style="position:sticky;top:0;background:#ccc">Home</nav>${words(60)}`,
    'headings that stick': [0, 20, 40].map((n) => `<section><h2 style="position:sticky;top:0;background:#fff">From ${n}</h2>${words(20, n)}</section>`).join(''),
    'a table\'s head that sticks': `<table><thead style="position:sticky;top:0;background:#fff"><tr><th>Line</thead>${Array.from({ length: 90 }, (_, n) => `<tr><td>${n * 7919}`).join('')}</table>`,
    'a column at the side': `<div style="display:grid;grid-template-columns:100px 1fr"><aside style="position:sticky;top:0;height:500px">Contents</aside><main>${words(60)}</main></div>`,
    'a bar that hides going down': `${bar('top:0')}<main style="padding-top:60px">${words(90)}</main><script>let was = 0; onscroll = () => { document.querySelector('nav').style.transform = scrollY > was ? 'translateY(-100%)' : ''; was = scrollY; }</script>`,
    'a bar that shrinks': `${bar('top:0;transition:height .3s')}<main style="padding-top:60px">${words(60)}</main><script>onscroll = () => { document.querySelector('nav').style.height = scrollY > 50 ? '40px' : '60px'; }</script>`,
    'a way back up': `${words(60)}<button style="position:fixed;right:9px;bottom:9px" hidden>Up</button><script>onscroll = () => { document.querySelector('button').hidden = scrollY < 400; }</script>`,
    'how far it\'s read': `<i style="position:fixed;top:0;left:0;height:4px;background:teal"></i>${words(60)}<script>onscroll = () => requestAnimationFrame(() => { document.querySelector('i').style.width = 100 * scrollY / (document.documentElement.scrollHeight - innerHeight) + '%'; })</script>`,
    'which part is read': `<nav style="position:sticky;top:0;background:#fff"><a>One</a> <a>Two</a></nav><section>${words(30)}</section><section>${words(30, 30)}</section><script>const a = document.querySelectorAll('a'); document.querySelectorAll('section').forEach((s, n) => new IntersectionObserver(([e]) => { a[n].style.fontWeight = e.isIntersecting ? 700 : 400; }, { rootMargin: '-50% 0px' }).observe(s))</script>`,
    'parts that come in': `<style>section { opacity: 0; transition: opacity .4s } .in { opacity: 1 }</style>${[0, 20, 40].map((n) => `<section>${words(20, n)}</section>`).join('')}<script>const o = new IntersectionObserver((all) => all.forEach((e) => { if (e.isIntersecting) e.target.classList.add('in'); })); document.querySelectorAll('section').forEach((s) => o.observe(s))</script>`,
    'more as it\'s scrolled': `<main>${words(30)}</main><footer>Wait</footer><script>let n = 1; const o = new IntersectionObserver(async ([e]) => { if (!e.isIntersecting || n > 3) return; await fetch('/soon'); document.querySelector('main').insertAdjacentHTML('beforeend', Array.from({ length: 30 }, (_, i) => '<p>More ' + n + ', ' + i + '</p>').join('')); if (++n > 3) document.querySelector('footer').textContent = 'The end'; o.disconnect(); o.observe(document.querySelector('footer')); }); o.observe(document.querySelector('footer'))</script>`,
    'a call at each place': `${words(400)}<script>onscroll = () => { fetch('/soon'); }</script>`,
    'only the rows in sight': `<main style="position:relative;height:9000px"></main><script>const main = document.querySelector('main'), draw = () => { const from = Math.max(0, Math.floor(scrollY / 30) - 3); main.innerHTML = Array.from({ length: 40 }, (_, i) => from + i).filter((n) => n < 300).map((n) => '<p style="position:absolute;margin:0;top:' + 30 * n + 'px">Row ' + n + '</p>').join(''); }; addEventListener('scroll', () => requestAnimationFrame(draw)); draw()</script>`,
    'pictures as they come near': `${words(40)}${'<img loading="lazy" src="/red" alt="" width="50" height="50"><br>'.repeat(20)}`,
    'a count kept of what\'s read': `${words(60)}<script>onscroll = () => { clearTimeout(window.late); window.late = setTimeout(() => fetch('/fine?at=' + scrollY), 200); }</script>`,
    'a wheel that turns': `<style>@keyframes s { to { transform: rotate(1turn) } } i { display: block; width: 50px; height: 9px; background: red; animation: s .9s infinite linear }</style><i></i>${words(60)}`,
    'gray rows that shine': `<style>@keyframes s { from { background-position: 200% 0 } to { background-position: -200% 0 } } div { height: 30px; margin: 9px; background: linear-gradient(90deg, #eee, #fff, #eee) 0 0 / 200% 100%; animation: s 1.5s infinite }</style>${'<div></div>'.repeat(50)}<p>Soon</p>`,
    'a dot that pulses': `<style>@keyframes s { to { opacity: .3 } } i { position: fixed; bottom: 9px; right: 9px; width: 20px; height: 20px; background: red; animation: s 1.1s infinite alternate }</style><i></i>${words(60)}`,
    'words that pass by': `<style>@keyframes s { to { transform: translateX(-100%) } } p { white-space: nowrap; width: max-content } .by { overflow: hidden }</style><div class="by"><p style="animation:s 20s linear infinite">${'News as it comes. '.repeat(4)}</p></div>${words(50)}`,
    'slides that take turns': `<style>@keyframes s { 0%, 30% { opacity: 1 } 35%, 95% { opacity: 0 } } b { position: absolute; opacity: 0; animation: s 9s infinite }</style>${[0, 3, 6].map((n) => `<b style="animation-delay:-${n}s">Slide ${n}</b>`).join('')}<div style="height:99px"></div>${words(50)}`,
    'slides by a timer': `<script src="/late"></script><h2>Slide 0</h2>${words(60)}<script>let n = 0; setInterval(() => { document.querySelector('h2').textContent = 'Slide ' + ++n % 4; }, 5000)</script>`,
    'a bar by a timer of two minutes': `<script src="/late"></script>${bar('top:0')}<main style="padding-top:60px">${words(90)}</main><script>let n = 0; setInterval(() => { document.querySelector('nav').textContent = 'Slide ' + ++n; }, 120000)</script>`,
    ...Object.fromEntries([30, 90].map((s) => [`news asked for every ${s} s`, `${bar('top:0')}<main style="padding-top:60px">${words(60)}</main><script>setInterval(() => { const e = document.querySelector('nav'); e.textContent = 'Wait'; fetch('/poll').then(() => setTimeout(() => { e.textContent = 'News'; }, 300)); }, ${s * 1000})</script>`])),
    'a clock': `<nav style="position:fixed;top:0">Now</nav><main style="padding-top:60px">${words(60)}</main><script>setInterval(() => { document.querySelector('nav').textContent = new Date().toISOString(); }, 100)</script>`,
    'drawn frame by frame': `<canvas width="300" height="100"></canvas>${words(50)}<script>const at = document.querySelector('canvas').getContext('2d'); const draw = (t) => { at.clearRect(0, 0, 300, 100); at.fillRect(150 + 90 * Math.sin(Date.now() / 700), 30, 30, 30); requestAnimationFrame(draw); }; draw()</script>`,
    'a page at a time': `<style>html:root { scroll-snap-type: y mandatory !important; scroll-behavior: smooth } section { height: 100vh; scroll-snap-align: start }</style>${bar('top:0')}${[1, 2, 3, 4].map((n) => `<section><h2 style="padding-top:70px">Part ${n}</h2></section>`).join('')}`,
    'moved by the scroll itself': `<style>@keyframes s { from { opacity: 0; transform: translateY(30px) } } h2 { animation: s linear both; animation-timeline: view(); animation-range: entry }</style>${[0, 20, 40].map((n) => `<h2>From ${n}</h2>${words(20, n)}`).join('')}`,
    'a picture behind that lags': `<div style="height:300px;overflow:hidden"><div class="back" style="height:500px;background:linear-gradient(teal, gold)"></div></div>${words(60)}<script>onscroll = () => { document.querySelector('.back').style.transform = 'translateY(' + scrollY / 3 + 'px)'; }</script>`,
    'contents beside the text': [`${bar('top:0')}<div style="display:flex;padding-top:60px"><main style="flex:1">${words(90)}</main><aside style="width:250px"><div style="position:sticky;top:80px;height:700px">Contents<p style="padding-top:600px">More</p></div></aside></div>`, 1280],
    'a column, a bar and a foot': [`${bar('top:0')}<aside style="position:fixed;top:60px;bottom:60px;left:0;width:200px;overflow:hidden;background:#eee">${words(9, 200)}<b style="position:absolute;bottom:9px">Out</b></aside><main style="margin:60px 0 60px 220px">${words(90)}</main>${bar('bottom:0')}`, 1280],
    'two columns that stick': [`<div style="display:flex">${['One', 'Two'].map((name) => `<aside style="position:sticky;top:0;width:200px;height:700px"><p>${name}</p><p style="padding-top:500px">End</p></aside>`).join(`<main style="flex:1">${words(90)}</main>`)}</div>`, 1280],
    'a bar that cuts its list': `<nav style="position:fixed;top:0;left:0;width:100%;height:90px;overflow:hidden;background:#ccc">${words(40, 200)}</nav><main style="padding-top:90px">${words(60)}</main>`,
    'a closed drawer': `<nav style="position:fixed;left:-300px;top:0;width:300px;height:100%;overflow:auto">${words(80)}</nav>${words(30)}`,
    'a box over it all': `${words(60)}<div style="position:fixed;inset:0;background:#0008"></div><div role="dialog" aria-modal="true" style="position:fixed;inset:10% 20px;background:#fff">Sure?</div>`,
    'cookies to agree to': `<main style="padding-bottom:300px">${words(60)}</main><div style="position:fixed;bottom:0;left:0;right:0;height:300px;background:#fff">We keep some</div>`,
    'wider than the window': `<table>${Array.from({ length: 30 }, (_, n) => `<tr>${Array.from({ length: 20 }, (_, i) => `<td>${n * i * 7919}`).join('')}`).join('')}</table>`,
    'text of another size in view': `${words(30)}<h2 style="transition:font-size .3s">Big</h2>${words(30)}<script>new IntersectionObserver(([e]) => { e.target.style.fontSize = e.isIntersecting ? '40px' : '20px'; }).observe(document.querySelector('h2'))</script>`,
};

/* Late the first time it's asked for: the second may well be kept. */
const later = () => { let n = 0; return async () => { await new Promise((ok) => setTimeout(ok, n++ ? 0 : 900)); return { contentType: 'text/javascript', body: '' }; }; };
/* How often each is looked at again; once is enough in CI. */
const TIMES = +(process.env.SHOTBOX_TIMES || 3);
for (const [name, page] of Object.entries(ORDINARY).map(([name, page]) => [name, [page].flat()]))
    test(`before-after: an ordinary page is the same, each time: ${name}`, async () =>
    {
        const red = { contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><circle r="50" fill="red"/></svg>' };
        const [first, ...others] = await Promise.all(Array.from({ length: 1 + TIMES }, (_, n) => run({ ...ANY, red, late: later(), poll: async () => { await new Promise((ok) => setTimeout(ok, n ? 900 : 0)); return words(1); }, [name]: page[0] }, { widths: [page[1] ?? 390] }, [name])));
        assert.ok(others.length > 0);
        for (const { same, text } of await Promise.all(others.map((again) => join(first, again))))
            assert.deepEqual(same.map((v) => v.page), [name], text);
    });

go();
