/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * layout(), in Playwright's Chromium: a page for each kind, its faults
 * beside twins that are right. A fault's id is `bad' and a number; anything
 * else found is a false alarm. Without Chromium they skip, saying so.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { layout, sealed } from '../node/index.mjs';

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

let seal, browser;

before(async () =>
{
    if (why)
        return;
    seal = await sealed();
    browser = await chromium.launch({ env: seal.env });
});

after(async () =>
{
    await browser?.close();
    await seal?.close();
});

const PNG = (w, h, fill = 'teal') => `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${fill}"/></svg>`)}`;

const on = async (html, run, { width = 800, height = 3000, ...options } = {}) =>
{
    const page = await browser.newPage({ viewport: { width, height }, ...options });

    try
    {
        await page.setContent(`<!doctype html><html lang="en"><style>
            body { margin: 20px; font: 16px/1.4 sans-serif; color: #222; background: #fff }
            section { position: relative; margin: 0 0 24px; } button { min-height: 32px; min-width: 32px }
            </style>${html}`);
        await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))));
        return await run(page);
    }
    finally
    {
        await page.close();
    }
};

const brief = (list) => list.map((f) => `${f.kind} ${f.selector}`).sort();

/* What's wrong, then what's meant and why it's let be. */
const PAGES = {
    cut: [
        ['a word past its box', '<div style="width:90px;overflow:hidden;white-space:nowrap"><b id="bad1">Confirmation sent</b></div>'],
        ['the lower half of a line', '<div id="bad2" style="height:32px;overflow:hidden;width:200px">Two lines of words in a box that has room for one and a half</div>'],
        ['an ellipsis with the rest nowhere', '<div id="bad3" style="width:90px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Delivery on Thursday morning</div>'],
        ['a clamp with the rest nowhere', '<div><p id="bad4" style="width:120px;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2">A long story that goes on for more than the two lines it was given</p></div>'],
        ['a word broken inside', '<p id="bad5" style="width:100px;overflow-wrap:anywhere">Our extraordinarily long word</p>'],
        ['a long word in brackets', '<p id="bad19" style="width:100px;overflow-wrap:anywhere">Not (OleanderMarzipanThistledownQuinceBo) yet</p>'],
        ['a picture cut on one side', `<div style="width:100px;height:60px;overflow:hidden"><img id="bad6" alt="A chart" width="160" height="60" src="${PNG(160, 60)}"></div>`],
        ['a picture bigger than its box', `<img id="bad7" alt="A map" style="object-fit:none;width:60px;height:60px" src="${PNG(200, 200)}">`],
        ['cut by a shape', '<p id="bad8" style="width:200px;clip-path:polygon(0 0, 50% 0, 50% 100%, 0 100%)">Half of these words show</p>'],
        ['cut by a round box', '<div id="bad9" style="width:120px;height:120px;border-radius:50%;overflow:hidden">Top corner words of it in a circle</div>'],
        ['a price behind a link', '<a href="#p" style="display:block"><span id="bad10" style="display:block;width:50px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">$1,299.00</span></a>'],
        ['a column wholly past its box', '<div id="bad11" style="width:200px;overflow:hidden"><div style="display:flex;width:420px"><span style="flex:1">Basket</span><button>Pay</button></div></div>'],
        ['a button wholly under the end of its box', '<div id="bad12" style="height:40px;overflow:hidden"><p style="margin:0 0 40px">A chair</p><button>Buy</button></div>'],
        ['the words of a submit button', '<input id="bad13" type="submit" value="Send the whole order now" style="width:70px;height:32px">'],
        ['a placeholder', '<input id="bad14" aria-label="Find" placeholder="Search by name, color or breed" style="width:120px">'],
        ['a choice', '<select id="bad15" aria-label="How" style="width:80px;height:32px"><option>Standard delivery, 3 to 5 days</select>'],
        ['words in what only pulses', '<style>@keyframes pulse { to { opacity: .5; transform: scale(1.01) } } .dot::after { content: ""; position: absolute; width: 4px; height: 4px; background: red; animation: run 1s infinite }</style><div class="dot" style="animation:pulse 1s infinite"><div id="bad16" style="width:60px;overflow:hidden;white-space:nowrap">Cut off words here</div></div>'],
        ['across and down, each said', '<div id="bad17" style="width:60px;height:20px;overflow:hidden;white-space:nowrap">Cut at the right here<br>and<br>below</div>', ['#bad17', '#bad17']],
        ['fields whose words fit', '<input type="submit" value="Send"><input aria-label="Find" placeholder="Search"><select aria-label="How" style="height:32px"><option>Standard delivery, 3 to 5 days</select>'],
        ['a button cut to its own first words', '<button id="bad18" style="width:90px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Send the whole order now</button>'],
        ['a field after one with other letters', '<input aria-label="Code" placeholder="000" style="font-size:30px;letter-spacing:12px"><input aria-label="Sum" placeholder="Amount in dollars" style="width:200px;font-variant-numeric:tabular-nums">'],
        ['a placeholder set smaller, or clear', '<style>.little::placeholder { font-size: 8px } .clear::placeholder { color: transparent }</style><input class="little" aria-label="Find" placeholder="Search by name, color" style="width:120px"><input class="clear" aria-label="Find" placeholder="Search by name, color or breed" style="width:120px">'],
        ['a link of short words with a number', '<a href="#t" style="display:block;width:90px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Tax for May 2024 - pay now or set it up</a>'],
        ['a row that opens the letter', '<button style="width:150px"><b>Ana</b><span style="display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Running late, grab the table by the window</span></button>'],
        ['a clamp with its button a step away', '<div><div><p style="width:120px;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2">A long story that goes on for more than the two lines it was given</p></div><button>Read more</button></div>'],
        ['a preview that a button opens', '<div style="height:32px;overflow:hidden;width:200px">Two lines of words in a box that has room for one and a half</div><button aria-expanded="false">Show more</button>'],
        ['a drop cap', '<style>.cap::first-letter { font-size: 3em; float: left }</style><p class="cap" style="display:flow-root;overflow-wrap:anywhere">Every morning</p>'],
        ['a bar with its words in two colors', '<p style="margin:0">45% sent</p><p style="position:absolute;top:0;left:0;margin:0;background:teal;color:#fff;clip-path:inset(0 60% 0 0)">45% sent</p>'],
        ['a drawer in its box, a button beside it', '<div style="width:200px;overflow:hidden"><div style="width:90px;transform:translateX(200px)"><button>Pay</button></div></div>'],
        ['slides with buttons beside them', '<div><div style="width:200px;overflow:hidden"><div style="display:flex;width:600px"><p style="width:100px">One</p><p style="width:100px">Two</p><p style="width:100px">Three</p></div></div><button>Next</button></div>'],
        ['slides as wide as what shows them', '<div style="width:200px;overflow:hidden"><div style="display:flex;width:600px"><p style="width:200px">One</p><p style="width:200px">Two</p></div></div>'],
        ['tags let wrap out of sight', '<div style="height:32px;overflow:hidden;width:180px;display:flex;flex-wrap:wrap"><button>One tag</button><button>Another tag</button><button>A third</button></div>'],
        ['a panel that opens', '<div style="height:20px;overflow:hidden;transition:max-height .2s"><p style="margin:0 0 40px">A chair</p><button>Buy</button></div>'],
        ['in the middle of one', '<div style="width:120px;height:120px;border-radius:50%;overflow:hidden;display:grid;place-items:center">Middle</div>'],
        ['the title gives it', '<div title="Delivery on Thursday morning" style="width:90px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Delivery on Thursday morning</div>'],
        ['a link leads to it', '<a href="#a" style="display:block;width:90px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Arrivals on Wednesday night</a>'],
        ['given whole beside it', '<div style="width:90px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Departures from Friday on</div><h3>Departures from Friday on</h3>'],
        ['a clamp beside its link', '<div><p style="width:120px;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2">A long story that goes on for more than the two lines it was given</p><a href="#b">Read on</a></div>'],
        ['a scroller with nothing to scroll, in a box that cuts', '<div style="width:80px;overflow:hidden"><div style="width:300px;overflow:auto;white-space:nowrap"><b id="bad20">Words the outer box cuts</b></div></div>'],
        ['the same, with enough to scroll', '<div style="width:80px;overflow:hidden"><div style="width:300px;overflow:auto;white-space:nowrap"><b>Words the inner box scrolls into sight</b><i style="display:inline-block;width:500px"></i></div></div>'],
        ['a box a script has moved on, in one that cuts', '<div style="width:120px;overflow:hidden"><div class="moved" style="width:120px;overflow:hidden;white-space:nowrap"><i style="display:inline-block;width:60px"></i><b>Fits in here</b><i style="display:inline-block;width:900px"></i></div></div><script>document.querySelector(".moved").scrollLeft = 40;</script>'],
        ['words before the start of a scroller, where it can\'t go', '<div style="width:80px;overflow:hidden"><div style="width:300px;overflow:auto;white-space:nowrap"><b id="bad21" style="position:relative;left:-20px">Before</b><i style="display:inline-block;width:900px"></i></div></div>'],
        ['the same way in one that starts at its right', '<div dir="rtl" style="width:80px;overflow:hidden"><div style="width:300px;overflow:auto;white-space:nowrap"><b>Words the inner box scrolls into sight</b><i style="display:inline-block;width:500px"></i></div></div>'],
        ['a scroller', '<div style="width:90px;overflow:auto;white-space:nowrap">Scroll along to read this</div>'],
        ['a carousel', '<div aria-roledescription="carousel" style="width:90px;overflow:hidden;white-space:nowrap">Slides moved by buttons</div>'],
        ['screen reader text', '<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap">Only said, not shown</span>'],
        ['words for a picture', '<div style="width:90px;height:30px;overflow:hidden;background:teal"><span style="display:block;width:30px;text-indent:-9999px">Logo words</span></div>'],
        ['a closed panel', '<div style="height:0;overflow:hidden">Not open yet</div><details><summary>More, on request</summary><p style="width:9px;overflow:hidden">Folded</p></details>'],
        ['a ticker', '<style>@keyframes run { to { transform: translateX(-50px) } }</style><div style="width:90px;overflow:hidden;white-space:nowrap"><span style="display:inline-block;animation:run 9s linear infinite">News that scrolls by itself</span></div>'],
        ['a ticker of several', '<div style="width:90px;overflow:hidden"><div style="display:flex;width:400px;animation:run 9s linear infinite"><p style="flex:none;width:40px">One</p><p style="flex:none;width:40px">Two</p><p style="flex:none;width:40px">Three</p></div></div>'],
        ['out of its box, not of what holds it', '<div style="width:90px;height:20px;overflow:hidden"><div style="position:absolute;left:60px">A menu held elsewhere</div></div>'],
        ['tight lines lose nothing', '<div style="font-size:40px;line-height:1;overflow:hidden">Tight typography</div>'],
        ['an address', '<p style="width:100px;overflow-wrap:anywhere">example.com/a/very-long-address/with/no/end</p>'],
        ['hyphens said', '<p style="width:100px;overflow-wrap:anywhere">extra&shy;ordi&shy;narily long words in lines of it</p>'],
        ['hyphens left to the browser', '<p style="width:100px;overflow-wrap:anywhere;hyphens:auto">Our extraordinarily long word</p>'],
        ['a code', '<p style="width:100px;overflow-wrap:anywhere">ORDER7731XK99201QZ</p>'],
        ['snapping slides', '<div style="width:90px;overflow:hidden;white-space:nowrap;scroll-snap-type:x mandatory">Slides moved by a script</div>'],
        ['words no press can find', '<p style="clip-path:inset(0);pointer-events:none">Shown whole</p>'],
        ['a crop from the middle', `<div style="width:60px;height:60px;overflow:hidden"><img alt="A face" style="margin-left:-20px;width:100px;height:60px" src="${PNG(100, 60)}"></div>`],
        ['cover', `<img alt="A view" style="object-fit:cover;width:60px;height:60px" src="${PNG(200, 90)}">`],
        ['decoration', '<div aria-hidden="true" style="width:30px;overflow:hidden;white-space:nowrap">* * * * * * * *</div>'],
    ],
    covered: [
        ['a button under a clear layer', '<button id="bad1">Send</button><div style="position:absolute;inset:0"></div>'],
        ['text under a box', '<p id="bad2">Words with a panel on them</p><div style="position:absolute;inset:0;background:#ddd"></div>'],
        ['the end of a page under its bar', '<p id="bad3" style="position:absolute;top:2915px">The last line</p>'],
        ['in a shadow root', '<x-card id="bad4"></x-card>', ['#bad4 >> div > button', '#bad4 >> div > p']],
        ['a button under another', '<button id="bad5" style="width:90px">Yes</button><button style="position:absolute;left:30px;top:0;width:90px">No</button>'],
        ['a button under a message', '<button id="bad6">Save</button><div role="status" style="position:absolute;inset:0;background:#ddd"></div>'],
        ['a button under a dialog nobody opened', '<button id="bad7">Pay</button><div role="dialog" aria-label="Cookies" style="position:absolute;inset:0;background:#ddd">We use cookies</div>'],
        ['a button under the words of a panel, by all of it', '<button id="bad10" style="width:200px">Save</button><div id="panel" style="position:absolute;inset:0;background:#ddd"><p style="margin:0;background:#eee">Words</p></div>'],
        ['and of a card laid over it by its margin', '<button id="bad11" style="width:200px">Save</button><div id="card" style="position:relative;margin-top:-34px;height:40px;background:#ddd"><p style="margin:0">Words</p></div>'],
        ['a button and its words, once', '<button id="bad8" style="width:200px">Save</button><div style="position:absolute;inset:0;background:#ddd"><b style="display:inline-block;margin-left:95px;width:40px">Saved</b></div>'],
        ['a button that glints, under a clear layer', '<style>@keyframes drift { to { transform: translateX(9px) } } .glint::after { content: ""; position: absolute; animation: drift 9s infinite }</style><button id="bad9" class="glint">Send</button><div style="position:absolute;inset:0"></div>'],
        ['a button that drifts under something', '<button style="animation:drift 9s infinite">Send</button><div style="position:absolute;inset:0"></div>'],
        ['words something drifts over', '<p>Words with snow on them</p><div style="position:absolute;inset:0;background:#ddd;animation:drift 9s infinite"></div>'],
        ['a button under a dialog with the focus', '<button>Sort</button><div role="dialog" style="position:absolute;inset:0;background:#ddd"><input data-focus aria-label="By"></div>'],
        ['a button under a dialog its button opened', '<button aria-expanded="true" aria-controls="sort">Sort</button><div id="sort" role="dialog" style="position:absolute;inset:0;background:#ddd"></div>'],
        ['a button something drifts over', '<button>Save</button><div style="position:absolute;inset:0;animation:drift 9s infinite"></div>'],
        ['words in a card its link\'s ::before fills', '<style>.fill::before { content: ""; position: absolute; inset: 0 }</style><a class="fill" href="#c" style="position:relative;display:block;background:#eee"><span>Card words</span></a>'],
        ['words under a list a button opened', '<button aria-expanded="true" aria-controls="list">Shop</button><p>Words under it</p><ul id="list" style="position:absolute;inset:32px 0 0;margin:0;background:#ddd"><li>Chairs</ul>'],
        ['a button under an open menu', '<button>Sort</button><div role="menu" style="position:absolute;inset:0;background:#ddd"><button role="menuitem">Name</button></div>'],
        ['a link over two lines, another in its corner', '<p style="width:200px">Many words <a href="#1">in it</a> <a href="#2">See the page of issues</a></p>'],
        ['a link over all of a card, its text in sight', '<p>Card words <a href="#c">Open it<span style="position:absolute;inset:0"></span></a></p>'],
        ['an input over its drawing', '<button>Pick a file</button><input type="file" aria-label="File" style="position:absolute;left:0;top:0;width:90px;height:32px;opacity:0">'],
        ['a label with its box drawn', '<label style="position:relative;display:inline-block;padding:8px">Agree<input type="checkbox"><span style="position:absolute;inset:0"></span></label>'],
        ['an open menu', '<p>Words under a menu</p><div role="menu" style="position:absolute;inset:0;background:#ddd"></div>'],
        ['words that take no press', '<p style="pointer-events:none">Words let through</p><div style="position:absolute;inset:0;z-index:-1;background:#eee"></div>'],
        ['a header its scroller goes under', '<div style="height:60px;overflow:auto"><div style="position:sticky;top:0;background:#ddd">Name</div><p style="margin:-18px 0 90px">First row</p></div>'],
    ],
    overlap: [
        ['two texts', '<p id="bad1">A line of words here</p><p style="position:absolute;top:4px;left:30px;margin:0">Another line over it</p>'],
        ['lines too tight', '<p id="bad2" style="width:120px;line-height:7px">Words in lines set far too tight to read</p>'],
        ['two buttons', '<button id="bad3" style="width:100px">One</button><button style="width:100px;margin-left:-30px">Two</button>'],
        ['labels on a chart', '<svg width="300" height="40"><text id="bad4" x="10" y="20">January</text><text x="40" y="20">February</text></svg>'],
        ['words and buttons that drift', '<style>@keyframes drift { to { transform: translateX(9px) } }</style><p>A line of words here</p><p style="position:absolute;top:4px;left:30px;margin:0;animation:drift 9s infinite">Another line over it</p><button style="width:100px">One</button><button style="width:100px;margin-left:-30px;animation:drift 9s infinite">Two</button>'],
        ['words pushed onto a picture', `<div style="display:grid;grid-template-columns:40px 1fr;gap:8px;width:200px"><img alt="A face" width="80" height="40" src="${PNG(80, 40)}"><b id="bad5">Biscuit the cat</b></div>`],
        ['the same, hidden from a screen reader', `<div aria-hidden="true" style="display:grid;grid-template-columns:40px 1fr;gap:8px;width:200px"><svg width="80" height="40"><rect width="80" height="40" fill="teal"/></svg><b id="bad6">Biscuit the cat</b></div>`],
        ['words set within a picture', `<div style="display:grid;width:200px"><img alt="A view" width="200" height="60" style="grid-area:1/1" src="${PNG(200, 60)}"><b style="grid-area:1/1;align-self:center">On the view</b></div>`],
        ['a caption put over an edge', `<div style="height:70px"><img alt="A view" width="90" height="60" src="${PNG(90, 60)}"><b style="position:absolute;left:40px;top:20px">Over the edge of it</b></div>`],
        ['tight headings', '<h2 style="line-height:1;margin:0">Heading</h2><h2 style="line-height:1;margin:0">Another</h2>'],
        ['a button in a field', '<input aria-label="Find" style="width:200px;height:32px"><button style="position:absolute;left:160px;top:2px">x</button>'],
        ['faces in a row', [0, 1, 2].map((n) => `<a href="#${n}" style="display:inline-block;margin-left:-8px"><img alt="Face ${n}" width="40" height="40" src="${PNG(40, 40)}"></a>`).join('')],
        ['a big number behind words', '<b style="position:absolute;font-size:60px;line-height:1;opacity:.1">01</b><p style="position:relative;margin:0">Words in front of it</p>'],
        ['words on a note drawn with ::before', '<style>.note::before { content: ""; position: absolute; inset: 0; background: #ffd; z-index: -1 }</style><p style="margin:0">Under the note</p><p class="note" style="position:absolute;top:0;left:20px;margin:0;z-index:1">On the note</p>'],
        ['words that lean', '<p style="position:absolute;margin:0;transform:rotate(45deg);left:200px">Up</p><p style="margin:0 0 0 220px">Along</p>'],
        ['words that lean, said another way', '<p style="position:absolute;margin:0;rotate:45deg;left:200px">Up</p><p style="margin:0 0 0 220px">Along</p>'],
        ['a menu open on part of a button', '<button style="width:100px">Sort</button><div role="menu" style="position:absolute;left:70px;top:8px"><button role="menuitem" style="width:100px">Name</button></div>'],
        ['borders shared', '<button style="border:1px solid">Left</button><button style="border:1px solid;margin-left:-1px">Right</button>'],
    ],
    small: [
        ['two small buttons side by side', '<button id="bad1" style="all:unset;font-size:9px">a</button><button id="bad2" style="all:unset;font-size:9px;margin-left:3px">b</button>'],
        ['a big one mostly under another', '<button id="bad3" style="height:40px;width:100px">Big</button><a href="#d" style="position:absolute;left:0;top:0;width:100px;height:12px;background:#ddd" aria-label="Over"></a><a href="#d2" style="position:absolute;left:0;top:29px;width:100px;height:11px;background:#ddd" aria-label="Over too"></a>', ['#bad3', ...[1, 2].map((n) => `body > section:nth-of-type(2) > a:nth-of-type(${n})`)]],
        ['two small buttons drawn as such beside words', '<p>News <button id="bad4" style="min-width:0;min-height:0;width:14px;height:14px;padding:0;font-size:9px">x</button><button id="bad5" style="min-width:0;min-height:0;width:14px;height:14px;padding:0;font-size:9px">?</button></p>'],
        ['a link in a sentence', '<p>Read <a href="#e">it</a> and <a href="#f">me</a> before you go</p>'],
        ['a skip link, until it has the focus', '<a href="#s" style="position:absolute;width:1px;height:1px;overflow:hidden">Skip</a><button>Menu</button>'],
        ['small ones turned off', '<button disabled style="all:unset;font-size:9px">a</button><button disabled style="all:unset;font-size:9px;margin-left:3px">b</button>'],
        ['a small one with room round it', '<button style="all:unset;font-size:9px">a</button>'],
        ['a small one its ::after makes bigger', '<style>.more::after { content: ""; position: absolute; inset: -12px }</style><p style="margin:14px"><button class="more" style="all:unset;display:inline-block;position:relative;font-size:9px">a</button> <button style="margin-left:9px">Next</button></p>'],
        ['a box its label makes bigger', '<label style="display:inline-block;padding:10px"><input type="checkbox" style="appearance:none;width:10px;height:10px;border:1px solid"> Yes</label><button>No</button>'],
        ['a button that reads as a link in a line', '<p>Read <a href="#e">it</a> and <button style="all:unset;display:inline-block;font-size:14px;line-height:15px">me</button>/<button style="all:unset;display:inline-block;font-size:14px;line-height:15px">us</button> before you go</p>'],
        ['links that wrap to a line of their own', '<p style="font-size:12px;line-height:20px">Words before links<br><a href="#e">me</a> <a href="#f">us</a></p>'],
        ['the browser\'s own box', '<input type="checkbox" aria-label="Row 1"><input type="checkbox" aria-label="Row 2">'],
    ],
    broken: [
        ['a picture not there', '<img id="bad1" alt="Gone" width="40" height="40" src="data:image/png,nope">'],
        ['a button with nothing', '<button id="bad2"></button>'],
        ['a link that draws nothing', '<a id="bad3" href="#g" aria-label="Help" style="display:inline-block;width:30px;height:30px"></a>'],
        ['a value gone missing', '<p id="bad4">Hello undefined, welcome back</p>'],
        ['not a number', '<p id="bad5">Total: $NaN</p>'],
        ['an object', '<p id="bad6">For [object Object]</p>'],
        ['words about it', '<p>The value is undefined until it loads, and <code>NaN</code> is a number.</p>'],
        ['a word about it', '<p>Returns undefined</p>'],
        ['prose of values', '<p>Find where <i>NaN</i> or <i>undefined</i> values are in a list, and how many of each there are</p>'],
        ['an icon in lines', '<style>.i::before { content: ""; display: block; width: 20px; border-top: 2px solid }</style><button aria-label="Menu" style="all:unset"><span class="i"></span></button>'],
        ['a chevron of borders, a burger of shadows', '<button aria-label="Next" style="all:unset"><span style="display:block;width:20px;height:20px;border-top:2px solid;rotate:45deg"></span></button><button aria-label="Menu" style="all:unset;margin-left:40px"><span style="display:block;width:20px;height:2px;box-shadow:0 6px"></span></button>'],
        ['a box drawn by hand, with its label', '<button id="daily" role="checkbox" aria-checked="false" style="border:1px solid"></button><label for="daily">Daily</label>'],
        ['a part of a chart', '<svg width="120" height="60"><a href="#n" aria-label="North"><rect width="60" height="60" fill="red"/></a></svg>'],
        ['a link laid over a drawing', '<svg aria-hidden="true" width="60" height="60"><rect width="60" height="60"/></svg><a href="#m" aria-label="Map" style="position:absolute;inset:0"></a>'],
        ['an icon in a shadow root', '<button aria-label="Delete" style="all:unset"><x-icon></x-icon></button>'],
        ['a swatch', '<button aria-label="Teal" style="background:teal;border:0"></button>'],
        ['a link laid over its card', '<p style="margin:0">A card</p><a href="#h" aria-label="Open" style="position:absolute;inset:0"></a>'],
        ['a picture not asked for yet', '<img alt="" width="40" height="40">'],
    ],
    contrast: [
        ['gray on white', '<p id="bad1" style="color:#999">Faint words</p>'],
        ['a submit button', '<input id="bad2" type="submit" value="Send" style="background:#ff0;color:#fff">'],
        ['an amount said another way to a screen reader', '<p style="background:#080;color:#fff;margin:0">Buy <b id="bad3" aria-hidden="true" style="color:#374">41,981 M</b><span style="position:absolute;width:1px;height:1px;overflow:hidden">41,981,353,000</span></p>'],
        ['large, over 3', '<p style="color:#888;font-size:24px">Large enough</p>'],
        ['turned off', '<button disabled style="color:#aaa;background:#fff">Not now</button>'],
        ['decoration', '<p aria-hidden="true" style="color:#ddd">~ ~ ~</p>'],
    ],
    faint: [
        ['an icon drawn in lines', '<button id="bad1" aria-label="Close" style="background:#fff;border:0"><svg aria-hidden="true" width="20" height="20" fill="none" stroke="#bbb" stroke-width="2"><path d="M2 2 18 18M18 2 2 18"/></svg></button>'],
        ['an icon the color of the words, through its button and its own', '<a id="bad2" href="#s" aria-label="Star" style="display:inline-block;opacity:.4"><svg width="24" height="24" fill="currentColor" color="#666"><circle cx="12" cy="12" r="9"/></svg></a>'],
        ['an icon from a sheet', '<svg style="display:none"><symbol id="bin" fill="none" stroke="currentColor"><path d="M2 2h16v16z"/></symbol></svg><button id="bad3" aria-label="Delete" style="background:#fff;border:0;color:#bbb"><svg width="20" height="20"><use href="#bin"/></svg></button>'],
        ['an icon cut from its color', '<button id="bad4" aria-label="Find" style="background:#fff;border:0"><i style="display:block;width:20px;height:20px;background:#ccc;mask-image:linear-gradient(#000,#000)"></i></button>'],
        ['an icon that is a letter of a font', '<style>.glyph::before { content: "\\2605"; color: #ccc }</style><button id="bad5" aria-label="Keep" class="glyph" style="background:#fff;border:0"></button>'],
        ['bars that make a menu', '<button id="bad6" aria-label="Menu" style="background:#fff;border:0"><i style="display:block;width:20px;height:2px;background:#ccc"></i><i style="display:block;width:20px;height:2px;margin-top:4px;background:#ccc"></i></button>'],
        ['white on a pale button', '<button id="bad7" aria-label="Add" style="background:#8cf;border:0"><svg width="20" height="20"><rect width="20" height="4" fill="#fff"/></svg></button>'],
        ['a field in a thin gray border', '<input id="bad8" aria-label="Name" style="border:1px solid #ccc">'],
        ['a field told only by its fill', '<input id="bad9" aria-label="Town" style="border:0;background:#eee">'],
        ['a border on what holds it', '<div style="width:220px;border:1px solid #ddd;padding:6px"><input id="bad10" aria-label="Find" style="border:0;outline:0;width:200px"></div>'],
        ['a choice with an arrow of its own', `<select id="bad11" aria-label="Size" style="appearance:none;border:1px solid #ccc;background:#fff url('${PNG(8, 8)}') no-repeat right">
            <option>Small</select>`],
        ['a check box of its own', '<input id="bad12" type="checkbox" aria-label="Agree" style="appearance:none;width:24px;height:24px;border:1px solid #ccc">'],
        ['a switch that is off', '<button id="bad13" role="switch" aria-checked="false" aria-label="Sound" style="width:44px;height:24px;border:0;border-radius:12px;background:#ddd"><i style="display:block;width:20px;height:20px;background:#fff"></i></button>'],
        ['a switch drawn beside its check box', '<label style="display:flex"><input type="checkbox" style="position:absolute;opacity:0"><span id="bad14" style="width:44px;height:24px;background:#ddd"></span> Email me</label>'],
        ['a line drawn only for the focus', `<style>.line::before { content: ""; position: absolute; inset: 0; border-bottom: 1px solid #ddd } .line::after { content: ""; position: absolute; inset: 0; border-bottom: 2px solid #06c; transform: scaleX(0) }</style><div class="line" style="position:relative;width:180px"><input id="bad15" aria-label="Name" style="border:0;width:170px"></div>`],
        ['a tick not shown yet', `<style>.tick::before { content: ""; display: block; width: 14px; height: 14px; background: #000; transform: scale(0) } .tock::after { content: ""; border: 5px solid #000; visibility: hidden }</style><input id="bad16" class="tick" type="checkbox" aria-label="One" style="appearance:none;width:24px;height:24px;border:1px solid #ddd"><input id="bad17" class="tock" type="checkbox" aria-label="Two" style="appearance:none;width:24px;height:24px;border:1px solid #ddd">`],
        ['a cross that is a letter, and one of an icon font', `<button id="bad18" aria-label="Close" style="background:#fff;border:0"><span aria-hidden="true" style="color:#ccc;font-size:24px">&times;</span></button><button id="bad19" aria-label="Close" style="background:#fff;border:0"><i aria-hidden="true" style="color:#ccc">&#xe5cd;</i></button>`],
        ['an icon beside a number, or words off the side', `<button id="bad20" aria-label="Likes" style="background:#fff;border:0"><svg width="20" height="20" fill="none" stroke="#ccc"><path d="M2 2 18 18M18 2 2 18"/></svg><span>3</span></button><button id="bad21" style="background:#fff;border:0"><svg width="20" height="20" fill="none" stroke="#ccc"><path d="M2 2 18 18M18 2 2 18"/></svg><span style="position:absolute;left:-9999px">Close</span></button>`],
        ['a dark field in a dark bar', `<div style="background:#222;padding:12px;width:240px"><input id="bad22" aria-label="Find" style="box-sizing:border-box;width:100%;background:#2a2a2a;border:1px solid #333"></div>`],
        ['a button past its panel, on what the panel is on', `<div style="background:#111;padding:60px"><div style="position:relative;width:200px;height:60px;background:#fff"><button id="bad23" aria-label="Close" style="position:absolute;top:-45px;right:0;background:none;border:0"><svg width="20" height="20" fill="none" stroke="#222"><path d="M2 2 18 18M18 2 2 18"/></svg></button></div></div>`],
        ['an icon from a sheet with rules', `<style>.pale { fill: #ddd }</style><svg style="display:none"><symbol id="dot"><path class="pale" d="M2 2h16v16z"/></symbol></svg><button id="bad24" aria-label="Dot" style="background:#fff;border:0"><svg width="20" height="20"><use href="#dot"/></svg></button>`],
        ['a soft shadow', `<input id="bad25" aria-label="Name" style="border:1px solid #eee;box-shadow:0 4px 20px -10px rgba(0,0,0,.6)">`],
        ['faint by its own opacity, beside a blank', `<style>.half::before { content: "\\2715"; opacity: .3; color: #222 } .half::after { content: " "; color: #000 }</style><button id="bad26" aria-label="Close" class="half" style="background:#fff;border:0"></button>`],
        ['a ring faint with its field', '<input id="bad27" aria-label="Name" style="opacity:.1;border:0;box-shadow:0 0 0 1px #000">'],
        ['an icon from a sheet, faint by what asks for it', '<svg style="display:none"><symbol id="ink"><path d="M2 2h16v16z"/></symbol></svg><button id="bad28" aria-label="Ink" style="background:#fff;border:0"><svg width="20" height="20"><use href="#ink" fill-opacity=".1"/></svg></button>'],
        ['two parts plain only against each other, apart', '<button id="bad29" aria-label="Two" style="background:#aaa;border:0"><svg width="20" height="20"><rect width="6" height="20" fill="#777"/><rect x="14" width="6" height="20" fill="#fff"/></svg></button>'],
        ['a dark icon, and one with a dark plate', '<button aria-label="Close" style="background:#fff;border:0"><svg width="20" height="20" stroke="#555"><path d="M2 2 18 18"/></svg></button><button aria-label="Add" style="background:#fff;border:0"><svg width="20" height="20"><circle cx="10" cy="10" r="10" fill="#060"/><rect width="20" height="4" fill="#fff"/></svg></button>'],
        ['a pale icon beside words that say it', '<button style="background:#fff;border:0"><svg aria-hidden="true" width="20" height="20" fill="#ccc"><circle cx="9" cy="9" r="9"/></svg> Close</button>'],
        ['a button in a pale border, with words', '<button style="background:#fff;border:1px solid #ddd">Send</button>'],
        ['turned off', '<button disabled aria-label="Next" style="background:#fff;border:0"><svg width="20" height="20" fill="#ccc"><circle cx="9" cy="9" r="9"/></svg></button><input disabled aria-label="Code" style="border:1px solid #ddd">'],
        ['the browser\'s own', '<input aria-label="Name"><input type="checkbox" aria-label="Agree"><select aria-label="Size"><option>Small</select><textarea aria-label="Note"></textarea>'],
        ['a dark line under a field, and a ring round one', '<input aria-label="Name" style="border:0;border-bottom:1px solid #666"><input aria-label="Town" style="border:0;box-shadow:0 0 0 1px #666">'],
        ['a pale border round a dark fill', '<input aria-label="Name" style="border:1px solid #ddd;background:#333;color:#fff">'],
        ['white past a white panel', `<div style="background:#111;padding:60px"><div style="position:relative;width:200px;height:60px;background:#fff"><button aria-label="Close" style="position:absolute;top:-45px;right:0;background:none;border:0"><svg width="20" height="20" fill="none" stroke="#fff"><path d="M2 2 18 18M18 2 2 18"/></svg></button></div></div>`],
        ['fields in one border', `<div style="display:inline-flex;border:1px solid #555;background:#fff"><select aria-label="In" style="width:60px;height:30px;appearance:none;border:0;background:#f3f4f6"><option>All</select><input aria-label="Find" style="border:0;width:300px"></div>`],
        ['a card with a strong border for a radio button', `<label style="display:inline-block;border:2px solid #333;padding:9px"><input type="radio" style="position:absolute;opacity:0"><svg width="20" height="20" fill="none" stroke="#ccc"><path d="M2 2 18 18M18 2 2 18"/></svg> List view</label>`],
        ['a white field on a dark layer beside it', `<div style="position:relative;padding:60px"><div style="position:absolute;inset:0;background:#222"></div><input aria-label="Name" style="position:relative;border:1px solid #ddd;background:#fff"></div>`],
        ['a dark icon under a ripple', `<style>.wave::before { content: ""; position: absolute; inset: 0; background: #000; opacity: 0 }</style><button aria-label="Close" style="background:#fff;border:0"><span class="wave"><svg width="20" height="20" fill="none" stroke="#333"><path d="M2 2 18 18M18 2 2 18"/></svg></span></button>`],
        ['a swatch in a button', `<button aria-label="Cream" style="background:#fff;border:0"><span style="display:block;width:24px;height:24px;background:#fef3c7"></span></button>`],
        ['a line under a filled field, plain against the page', `<style>.fill::before { content: ""; position: absolute; inset: 0; border-bottom: 1px solid rgba(0, 0, 0, .42) }</style><div class="fill" style="position:relative;width:180px;background:rgba(0,0,0,.06)"><input aria-label="Name" style="border:0;background:none;width:170px"></div>`],
        ['two parts plain against each other, touching', '<button aria-label="Two" style="background:#aaa;border:0"><svg width="20" height="20"><rect width="10" height="20" fill="#777"/><rect x="10" width="10" height="20" fill="#fff"/></svg></button>'],
        ['an icon whose sheet sets how faint it is', '<svg style="display:none"><symbol id="own"><path fill-opacity="1" d="M2 2h16v16z"/></symbol></svg><button aria-label="Ink" style="background:#fff;border:0"><svg width="20" height="20"><use href="#own" fill-opacity=".1"/></svg></button>'],
        ['a switch in a part that is inert', '<div inert><label style="display:flex"><input type="checkbox" style="position:absolute;opacity:0"><span style="width:44px;height:24px;background:#ddd"></span> Email me</label></div>'],
        ['a photo that is a link', `<a href="#p" aria-label="A dog" style="display:inline-block"><img alt="" width="90" height="90" src="${PNG(90, 90, '#eee')}"></a>`],
    ],
    spilled: [
        ['words past a card', '<div id="bad1" style="height:30px;width:150px;background:#eee">A few words about chairs for the garden, and more of them</div><p style="height:60px"></p>'],
        ['a table past a border', '<div id="bad2" style="width:140px;border:1px solid"><table style="width:360px"><tr><th>Date<th>Item<th>Amount<th>Status</table></div>'],
        ['a word past its button', '<button id="bad3" style="width:50px;white-space:nowrap">Send the order</button>'],
        ['a card that holds its words', '<div style="width:150px;background:#eee">A few words about chairs for the garden, and more of them</div>'],
        ['past a box nobody can see the edge of', '<div style="height:20px;width:150px;background:#fff">A few words about chairs for the garden, and more</div><p style="height:60px"></p>'],
        ['a badge on its corner', '<div style="width:150px;height:40px;background:#eee">Card<b style="position:absolute;left:130px;top:-9px">New</b></div>'],
        ['a face half out of its card', `<div style="margin-top:50px;padding-top:1px;width:150px;height:60px;background:#eee"><img alt="A face" width="40" height="40" style="display:block;margin-top:-20px" src="${PNG(40, 40)}"></div>`],
        ['a picture words run round', `<div style="width:150px;background:#eee"><img alt="A view" width="40" height="60" style="float:left" src="${PNG(40, 60)}">Short</div><p style="height:60px"></p>`],
        ['tight words in a chip', '<span style="display:inline-block;background:#eee;line-height:12px">Chip</span>'],
    ],
    squeezed: [
        ['a column a few letters wide', '<p id="bad1" style="width:34px;overflow-wrap:anywhere">Delivery information</p>'],
        ['a word to a line', '<p id="bad2" style="width:40px">It is on its way to you now, so sit</p>'],
        ['words in bold and in italics', '<p id="bad3" style="width:40px"><b>It is</b> <i>on its</i> <b>way to</b> <i>you now</i></p>'],
        ['links with words between', '<p>Next: <a href="#n">A chapter with a name long enough to fill a line or so, nearly</a>, Up: <a href="#u">Another chapter whose name takes up the rest of it</a>, <a href="#t">The top</a> [<a href="#i">Index of all the words in the whole of the book, by letter and page</a>]</p>'],
        ['verse', '<p>One<br>two<br>three<br>four<br>five</p>'],
        ['hours, a line each', '<div style="width:56px">9 AM<br>10 AM<br>11 AM<br>12 PM<br>1 PM</div>'],
        ['lines somebody broke', '<pre style="width:60px">a\nb\nc\nd\ne</pre>'],
        ['words set down the page', '<p style="writing-mode:vertical-rl;height:90px">Down the page</p>'],
        ['a script with no spaces', '<p style="width:70px;overflow-wrap:anywhere">\u6771\u4eac\u90fd\u5343\u4ee3\u7530\u533a\u4e38\u306e\u5185\u4e00\u4e01\u76ee\u4e5d\u756a</p>'],
        ['a narrow column that holds its words', '<p style="width:90px">Words that fit in it, a few to a line</p>'],
    ],
};

for (const [kind, cases] of Object.entries(PAGES))
    test(`layout: ${kind}: each planted fault, and nothing else`, { skip: why }, async () =>
    {
        /* The end of a page can't be scrolled out from under a bar there. */
        const bar = kind === 'covered'
            ? '<div style="height:200px"></div><div style="position:fixed;left:0;right:0;bottom:0;height:90px;background:#ccc"><div style="height:90px;background:#ccc"></div></div><div style="position:fixed;inset:0;z-index:-1;background:#fefefe"></div>' : '';

        await on(cases.map(([, html]) => `<section>${html}</section>`).join('') + bar, async (page) =>
        {
            await page.evaluate(() =>
            {
                document.querySelector('[data-focus]')?.focus();
                document.querySelector('x-icon')?.attachShadow({ mode: 'open' }).setHTMLUnsafe('<svg width="20" height="20"><path d="M0 0h20v20z"/></svg>');
                const card = document.querySelector('x-card');
                card?.attachShadow({ mode: 'open' }).setHTMLUnsafe(
                    `<div style="position:relative"><button>In here</button><div style="position:absolute;inset:0"></div>
                        <p>And words</p><div style="position:absolute;inset:40px 0 0;background:#ddd"></div></div>`);
            });
            const findings = (await layout(page)).findings
                /* The other pages' words are any color. */
                .filter((f) => f.kind === kind || f.kind !== 'contrast');
            const want = cases.flatMap(([, html, also]) =>
                also ?? [...html.matchAll(/id="(bad\d+)"/g)].map((m) => `#${m[1]}`));
            assert.deepEqual(brief(findings), want.map((w) => `${kind} ${w}`).sort());
            if (kind === 'covered')
                assert.deepEqual(['#bad10', '#bad11'].map((s) => findings.find((f) => f.selector === s).by), ['#panel', '#card']);
        });
    });

test('layout: outside: each page with one, and those that are right', { skip: why }, async () =>
{
    const wide = '<p style="width:900px">A line in too wide a box</p>';
    const words = 'width:300px;white-space:nowrap;position:absolute';
    const pages = [
        ['a box too wide', `<div id="bad1" style="width:900px">${wide}</div>`, ['#bad1']],
        ['a word too long', `<p id="bad1">${'long'.repeat(60)}</p>`, ['#bad1']],
        ['words of a block too wide, once', `<pre id="bad1">${'<b>long</b> <i>words</i> '.repeat(20)}</pre>`, ['#bad1']],
        ['cut off by a page that doesn\'t scroll', `<style>html { overflow-x: hidden }</style><p id="bad1" style="${words};left:600px">These words run off the side of it, and further</p>`, ['#bad1']],
        ['the same, in a scroller with nothing to scroll', '<style>html { overflow-x: hidden }</style><div style="width:1200px;overflow:auto"><p id="bad1" style="margin-left:600px;width:300px;white-space:nowrap">These words run off the side of it</p></div>', ['#bad1']],
        ['off the side nothing scrolls to', `<p id="bad1" style="${words};left:-60px">These start before the page does</p>`, ['#bad1']],
        ['a dialog taller than the screen', '<div id="bad1" role="dialog" style="position:fixed;top:20px;left:0;width:300px;height:700px;background:#fff"><button style="margin-top:640px">OK</button></div>', ['#bad1']],
        ['right to left', '<script>document.dir = "rtl"</script><div id="bad1" style="width:900px">Wide</div>', ['#bad1']],
        ['nothing to name but the page', '<style>p::after { content: ""; position: absolute; left: 0; width: 900px; height: 2px }</style><p>Words</p>', ['html']],
        ['a button and its words, once', `<style>html { overflow-x: hidden }</style><button id="bad1" style="${words};left:600px"><b>These words run off the side of it, and further</b></button>`, ['#bad1']],
        ['a button wholly past a page that doesn\'t scroll', '<style>html { overflow-x: hidden }</style><div id="bad1" style="display:flex;width:1000px"><span style="flex:1">Basket</span><button>Pay</button></div>', ['#bad1']],
        ['the same, right to left', '<style>html { overflow-x: hidden }</style><script>document.dir = "rtl"</script><div id="bad1" style="display:flex;width:1000px"><span style="flex:1">Basket</span><button>Pay</button></div>', ['#bad1']],
        ['what drifts past the edge', `<style>html { overflow-x: hidden } @keyframes drift { to { transform: translateX(9px) } }</style><p style="${words};left:600px;animation:drift 9s infinite">These words run off the side of it, and further</p>`, []],
        ['a table past its card and the page, once', '<div id="bad1" style="background:#eee;width:300px"><table style="width:900px"><tr><th>Date<th>Item</table></div>', ['#bad1 > table']],
        ['what has no name, and a dialog that doesn\'t fit', '<style>body::after { content: ""; position: absolute; left: 0; width: 900px; height: 2px }</style><div id="bad1" role="dialog" style="position:fixed;top:20px;left:0;width:300px;height:700px;background:#fff"><button style="margin-top:640px">OK</button></div>', ['#bad1', 'html']],
        ['a drawer with its handle showing', '<div style="position:fixed;left:-280px;top:0;width:300px;background:#eee"><button>Filters</button><button style="margin-left:180px">x</button></div>', []],
        ['a wide table in a scroller', `<div style="overflow-x:auto">${wide}</div>`, []],
        ['a wide one cut on purpose', '<div style="overflow:hidden"><div style="width:900px">Short</div></div>', []],
        ['a drawer and a skip link put off the side', `<style>html { overflow-x: hidden }</style><a href="#a" style="${words};left:-999px">Skip</a><p style="${words};left:800px">Drawer</p>`, []],
        ['a dialog that scrolls', '<div role="dialog" style="position:fixed;inset:20px;overflow:auto;background:#fff"><button style="margin-top:900px">OK</button></div>', []],
        ['right to left, and fits', '<script>document.dir = "rtl"</script><p>Fits</p>', []],
    ];

    for (const [what, html, want] of pages)
        await on(html, async (page) =>
        {
            const { findings } = await layout(page, { kinds: ['outside', 'spilled'] });
            assert.deepEqual(brief(findings), want.map((w) => `outside ${w}`), what);
        }, { height: 600 });
});

test('layout: what\'s fixed is cut by what it\'s in only where that is transformed', { skip: why }, async () =>
{
    const box = (style) => `<div style="${style};width:90px;height:40px;overflow:hidden">
        <p id="bad1" style="position:fixed;top:30px;left:60px;margin:0">Put somewhere else</p></div>`;

    await on(box(''), async (page) =>
        assert.deepEqual(brief((await layout(page)).findings), []));
    await on(box('transform:translateX(1px)'), async (page) =>
        assert.deepEqual(brief((await layout(page)).findings), ['cut #bad1', 'cut #bad1']));
});

test('layout: a bar hides only what can\'t be scrolled out from under it, or has the focus',
     { skip: why }, async () =>
{
    await on(`<div style="position:sticky;top:0;height:60px;background:#ddd;z-index:1"><button style="margin:14px 0 0 20px">Bar</button></div>
        ${'<p><button>Row</button></p>'.repeat(60)}`, async (page) =>
    {
        for (let y = 480; y < 540; y += 6)
        {
            await page.evaluate((to) => scrollTo(0, to), y);
            assert.deepEqual(brief((await layout(page, { touch: 30 })).findings), [], `scrolled to ${y}`);
        }
        await page.evaluate(() => scrollTo(0, 505));
        await page.evaluate(() =>
        {
            const under = [...document.querySelectorAll('p button')]
                .find((b) => b.getBoundingClientRect().top >= 0);
            under.focus({ preventScroll: true });
        });

        const { findings, notes } = await layout(page);
        assert.equal(findings.length, 1);
        assert.match(findings[0].detail, /has the focus, behind div/);
        /* And what it couldn't ask about is said, not passed over. */
        assert.match(notes.map((n) => n.detail).join(), /\d+ controls and lines of text are out of view/);
    }, { height: 400 });
});

test('layout: with a modal dialog open, the page is the dialog', { skip: why }, async () =>
{
    await on(`<p style="width:900px">Behind it, undefined</p><button>Behind</button>
        <dialog><p id="bad1">In it, undefined</p></dialog>`, async (page) =>
    {
        await page.evaluate(() => document.querySelector('dialog').showModal());
        assert.deepEqual(brief((await layout(page)).findings), ['broken #bad1']);
    });
});

test('layout: what can\'t be told is a note, not a finding', { skip: why }, async () =>
{
    const note = async (html, want) => on(html, async (page) =>
    {
        const { findings, notes } = await layout(page);
        assert.deepEqual(findings, [], html);
        assert.match(notes.map((n) => n.detail).join(), want);
    });

    await note('<style>button::after { content: ""; position: absolute; inset: -12px }</style><p style="height:3000px"></p>'
        + '<button style="all:unset;display:inline-block;position:relative;font-size:9px">a</button><b><button style="all:unset;display:inline-block;position:relative;font-size:9px">b</button></b>',
               /may be too small.*::before or ::after/);
    await note('<iframe title="Map" srcdoc="<p>NaN"></iframe>', /an iframe, not looked into/);
    await note('<button style="color:#999;background:#fff">x</button>', /2\.8\d*:1, #999999 on #ffffff/);
    await note('<p style="color:#777;background:linear-gradient(#fff,#000)">Words</p><iframe></iframe>', /^an iframe[^:]*: give[^:]*$/);
    const faint = '<button aria-label="Close" style="border:0;background:none"><svg width="20" height="20" fill="#ccc"><circle cx="9" cy="9" r="9"/></svg></button>';
    await note(`<div style="background:linear-gradient(#fff,#000)">${faint}</div>`, /icons and edges whose contrast wasn't measured.*: 1/);
    await note(`<img alt="" src="${PNG(90, 90)}" style="position:absolute;inset:0;width:200px;height:200px"><div style="position:relative">${faint}</div>`, /icons and edges whose contrast wasn't measured.*: 1/);
    await note('<input aria-label="Name" style="border:0;background:none">', /has no edge/);
    await note('<input autofocus aria-label="Name" style="border:1px solid #ddd">', /contrast wasn't measured.*: 1/);
    await note(`<button aria-label="Map" style="border:0">${'<svg><path d="M0 0h9v9z"/></svg>'.repeat(101)}</button>`, /contrast wasn't measured.*: 1/);
    await note('<style>@keyframes in { from { transform: translateX(-90px) } }</style><p style="animation:in 60s">Words</p>', /haven't ended: 1/);
});

test('layout: without axe-core it says contrast wasn\'t measured, and refuses to be asked for it',
     { skip: why }, async () =>
{
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-layout-'));

    try
    {
        /* Found first, and can't be loaded. */
        await fs.mkdir(path.join(dir, 'node_modules/axe-core'), { recursive: true });
        await fs.writeFile(path.join(dir, 'node_modules/axe-core/package.json'), '{ "exports": {} }');
        for (const f of ['layout.mjs', 'layout-page.mjs'])
            await fs.copyFile(new URL(`../node/${f}`, import.meta.url), path.join(dir, f));
        const alone = await import(pathToFileURL(path.join(dir, 'layout.mjs')));

        await on('<p style="color:#ccc">Faint</p>', async (page) =>
        {
            assert.deepEqual((await alone.layout(page)).findings, []);
            assert.match((await alone.layout(page)).notes.map((n) => n.detail).join(), /axe-core isn't installed/);
            await assert.rejects(alone.layout(page, { kinds: ['contrast'] }), /needs axe-core/);
        });
    }
    finally
    {
        await fs.rm(dir, { recursive: true });
    }
});

test('layout and sweep: a CommonJS project can require() them', { skip: !process.features.require_module && 'this Node can\'t' }, () =>
{
    assert.equal(typeof createRequire(import.meta.url)('../node/sweep.mjs').sweep, 'function');
});

test('layout: a page dark by its meta alone', { skip: why }, async () =>
{
    await on(`<meta name="color-scheme" content="dark"><style>body { background: none }</style>
        <button id="bad1" aria-label="Close" style="border:0;background:none"><svg width="20" height="20" fill="#222"><circle cx="9" cy="9" r="9"/></svg></button>
        <button aria-label="Close" style="border:0;background:none"><svg width="20" height="20" fill="#eee"><circle cx="9" cy="9" r="9"/></svg></button>`,
             async (page) => assert.deepEqual(brief((await layout(page, { kinds: ['faint'] })).findings), ['faint #bad1']));
});

test('layout: pages that take a name it needs', { skip: why }, async () =>
{
    const fields = ['children', 'parentElement', 'parentNode', 'childNodes', 'assignedSlot', 'matches', 'contains', 'checkVisibility', 'id', 'title'];

    await on(`<form>${fields.map((n) => `<input type="hidden" name="${n}">`).join('')}<p>Total: $NaN</p></form>
        <script>window.module = { exports: 'mine' }; window.define = Object.assign(() => { window.asked = true; }, { amd: true }); window.axe = 'mine';</script>
        <p style="color:#bbb">Faint</p>`, async (page) =>
    {
        assert.deepEqual(brief((await layout(page)).findings), ['broken body > form > p', 'contrast body > p']);
        assert.deepEqual(await page.evaluate(() => [window.module.exports, window.asked, window.axe]), ['mine', undefined, 'mine']);
    });
});

test('layout: a selector finds one thing, as Playwright looks through shadow roots', { skip: why }, async () =>
{
    /* Trees of twins: any element may be a host, with things of its own
       beside what it holds, and ids come again in other roots. */
    let all = 0;

    for (let seed = 1; seed <= 20; seed++)
        await on('<main></main>', async (page) =>
        {
            const words = await page.evaluate((at) =>
            {
                const pick = (n) => (at = at * 48271 % 2147483647) % n;
                let count = 0;
                const grow = (home, depth, ids) =>
                {
                    for (let n = 1 + pick(3); n > 0; n--)
                    {
                        const e = home.appendChild(document.createElement(depth && pick(4) ? ['div', 'section', 'body', 'main'][pick(4)] : 'p'));
                        const id = ['wrap', 'note'][pick(5)];
                        if (id && !ids.has(id))
                            ids.add(e.id = id);
                        if (e.localName === 'p')
                            e.textContent = `undefined ${++count}`;
                        else
                        {
                            grow(e, depth - 1, ids);
                            if (!pick(3))
                            {
                                const root = e.attachShadow({ mode: 'open' });
                                grow(root, depth - 1, new Set());
                                root.append(document.createElement('slot'));
                            }
                        }
                    }
                };
                grow(document.querySelector('main'), 4, new Set());
                return count;
            }, seed);
            const { findings } = await layout(page, { kinds: ['broken'] });
            assert.equal(findings.length, words);
            all += words;
            for (const f of findings)
                assert.equal(await page.locator(f.selector).textContent({ timeout: 1000 }), f.name, `${seed}: ${f.selector}`);
        });
    assert.ok(all > 60, `${all} in all`);
});

test('layout: what goes away between axe\'s look and its own is let go', { skip: why }, async () =>
{
    await on('<x-card></x-card>', async (page) =>
    {
        await page.evaluate(() => document.querySelector('x-card').attachShadow({ mode: 'open' }).setHTMLUnsafe('<p style="color:#bbb">Faint</p>'));
        assert.deepEqual(brief((await layout(page)).findings), ['contrast body > x-card >> p']);

        const gone = { evaluate: async (...a) => { const r = await page.evaluate(...a); await page.evaluate(() => document.querySelector('x-card')?.remove()); return r; } };
        assert.deepEqual((await layout(gone)).findings, []);
    });
});

test('layout: a drawing by itself, and a page of nothing', { skip: why }, async () =>
{
    const page = await browser.newPage();

    for (const src of ['image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"><text y="20">Words</text></svg>', 'text/html,'])
    {
        await page.goto(`data:${src}`);
        assert.deepEqual((await layout(page)).findings, []);
    }
    await page.close();
});

test('layout: a picture not asked for yet is a note', { skip: why }, async () =>
{
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });

    await page.route('**/*', (r) => r.request().url().endsWith('.png') ? r.fulfill({ status: 404, body: '' })
        : r.fulfill({ contentType: 'text/html', body: '<!doctype html><p style="height:9000px">Far</p><img loading="lazy" alt="A chair" width="90" height="90" src="/no.png">' }));
    await page.goto('http://x.test/');

    const { findings, notes } = await layout(page);
    assert.deepEqual(findings, []);
    assert.match(notes.map((n) => n.detail).join(), /haven't loaded yet: 1/);
    await page.close();
});

test('layout: undefined and NaN in a sentence are faults where nothing is about code', { skip: why }, async () =>
{
    const long = 'Thanks for your order. We will send it on Friday, and you can follow it here.';

    for (const [words, want] of [[`Hello undefined! ${long}`, 1], ['Your total is NaN', 1],
                                 [`The rules leave it undefined. ${long}`, 0], [`An undefined number of chairs. ${long}`, 0], [`Division by zero is undefined. ${long}`, 0],
                                 [`The value is NaN where <code>x</code> is undefined. ${long}`, 0]])
        await on(`<p>${words}</p>`, async (page) =>
            assert.equal((await layout(page)).findings.length, want, words));
});

test('layout: an ignore needs its reason, and one that ignores nothing is a finding',
     { skip: why }, async () =>
{
    await on('<p class="a">undefined</p><p class="b">Clear</p>', async (page) =>
    {
        const all = [{ selector: '.a', kind: 'broken', reason: 'its name' },
                     { selector: '.b', kind: 'broken', reason: 'long fixed' }];
        const { findings } = await layout(page, { ignore: all });
        assert.deepEqual(findings, [{ id: 'ignore broken .b', kind: 'ignore', selector: '.b', name: '',
                                      box: null, detail: 'ignores no broken finding (long fixed)' }]);

        /* By what lies over it too. */
        await page.evaluate(() => { document.body.innerHTML = '<button>Send</button><div class="c" style="position:fixed;inset:0"></div>'; });
        assert.deepEqual((await layout(page, { ignore: [{ selector: '.c', kind: 'covered', reason: 'a demo' }] })).findings, []);

        /* Not measured this time isn't matching nothing. */
        assert.deepEqual((await layout(page, { ignore: all, kinds: ['cut'] })).findings, []);

        await assert.rejects(layout(page, { ignore: [{ selector: '.a', kind: 'broken', reason: ' ' }] }), /needs a reason/);
        await assert.rejects(layout(page, { ignore: [{ selector: '.a', reason: 'x' }] }), /selector and a kind/);
        await assert.rejects(layout(page, { kinds: ['ugly'] }), /no kind ugly/);
    });
});

test('layout: touch sets the size, and past 24 px room round a target doesn\'t excuse it',
     { skip: why }, async () =>
{
    await on('<button>Save</button><p style="margin-top:99px">Or <a href="#a">go</a> back</p>', async (page) =>
    {
        assert.deepEqual((await layout(page)).findings, []);

        const { findings } = await layout(page, { touch: 44 });
        assert.equal(findings.length, 1);
        assert.match(findings[0].detail, /by 32 px to press, under 44/);
    });
    /* The window's edge is no room, but what's drawn past it can't be asked. */
    const corner = 'all:unset;position:absolute;width:10px;height:10px;background:teal';
    for (const at of ['left:0;top:0', 'right:0;bottom:0'])
        await on(`<style>.more::after { content: ""; position: absolute; inset: -20px }</style><button aria-label="Go" style="${corner};${at}"></button>`, async (page) =>
        {
            assert.deepEqual((await layout(page, { touch: 44 })).findings.map((f) => f.detail), ['10 px by 10 px to press, under 44'], at);
            await page.evaluate(() => { document.querySelector('button').className = 'more'; });
            const { findings, notes } = await layout(page, { touch: 44, kinds: ['small'] });
            assert.deepEqual([findings, notes.length], [[], 1], at);
        }, { height: 600 });
});

test('layout: what passes under a bar isn\'t crowding what\'s on it', { skip: why }, async () =>
{
    const little = 'all:unset;font-size:9px';

    await on(`<div style="position:sticky;top:0;height:20px;background:#ddd;z-index:1"><button style="${little}">a</button></div>
        <p style="margin:300px 0 3000px"><button style="${little}">b</button></p>`, async (page) =>
    {
        for (let y = 290; y < 330; y += 5)
        {
            await page.evaluate((to) => scrollTo(0, to), y);
            assert.deepEqual(brief((await layout(page)).findings), [], `scrolled to ${y}`);
        }
    }, { height: 400 });
});

test('layout: a link is as big as the picture in it, out of view too', { skip: why }, async () =>
{
    await on(`<p style="height:900px">Far</p><p><a href="#a"><img alt="A maker" width="96" height="48" src="${PNG(96, 48)}"></a></p>`, async (page) =>
        assert.deepEqual((await layout(page, { touch: 44 })).findings, []), { height: 600 });
});

test('layout: a name never has what\'s typed', { skip: why }, async () =>
{
    await on(`<div contenteditable style="width:40px;overflow:hidden;white-space:nowrap">Secret plans</div>
        <button style="width:900px"><b contenteditable>Secret words</b></button>
        <div contenteditable style="width:60px;overflow-wrap:anywhere">Secretrecoveryphrase</div>
        <p contenteditable>{{Secret}}</p>`, async (page) =>
    {
        const { findings } = await layout(page);
        assert.deepEqual(findings.map((f) => f.kind), ['outside', 'cut', 'cut']);
        assert.doesNotMatch(JSON.stringify(findings), /Secret/);
    });
});

test('layout: a finding has the same id at another width, and a selector that finds it',
     { skip: why }, async () =>
{
    const html = `<style>@media (min-width: 600px) { b { display: inline-block } }</style>
        <main><p>Fine</p><p style="width:90px;height:32px;overflow:hidden">Words in a paragraph long enough to be cut</p>
        <p id="r-48213">undefined</p><p><b><i style="display:inline-block;width:1500px">Wide</i></b></p><ul><li><p id="row-7">NaN</p></ul></main>`;
    const ids = [];

    for (const width of [320, 1280])
        await on(html, async (page) =>
        {
            const { findings } = await layout(page);
            ids.push(findings.map((f) => f.id));
            for (const f of findings)
                assert.match(await page.locator(f.selector).textContent(), new RegExp(`^${f.name.slice(0, 5)}`));
        }, { width });
    assert.deepEqual(ids[0], ['outside body > main > p:nth-of-type(4)', 'cut down body > main > p:nth-of-type(2)',
                              'broken undefined body > main > p:nth-of-type(3)', 'broken NaN body > main > ul > li > p']);
    assert.deepEqual(ids[0], ids[1]);
});

test('layout leaves the page as it was, and sets off nothing in it', { skip: why }, async () =>
{
    const every = Object.values(PAGES).flat().map(([, html]) => `<section>${html}</section>`).join('');

    await on(`${every}<div id="s" style="height:50px;overflow:auto"><p style="height:500px">In a scroller</p></div>`, async (page) =>
    {
        await page.evaluate(() =>
        {
            scrollTo(0, 333);
            document.querySelector('#s').scrollTop = 40;
            document.querySelector('input').focus({ preventScroll: true });
        });
        await page.waitForTimeout(100);
        await page.evaluate(() =>
        {
            window.seen = [];
            for (const n in window)
                if (/^on/.test(n) && !/^on(animation|device|pointerraw)/.test(n))
                    addEventListener(n.slice(2), (e) => window.seen.push(e.type), true);
            new MutationObserver((m) => window.seen.push(...m.map((r) => r.type)))
                .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        });

        const state = () => page.evaluate(() => [scrollX, scrollY, document.querySelector('#s').scrollTop,
            document.activeElement.outerHTML, String(getSelection()), document.documentElement.outerHTML,
            document.styleSheets.length, Object.keys(window).length, window.seen.join()]);
        const was = await state();

        assert.ok((await layout(page)).findings.length > 10);
        await page.waitForTimeout(100);
        assert.deepEqual(await state(), was);
        assert.equal(was.at(-1), '');
    }, { height: 600 });
});
