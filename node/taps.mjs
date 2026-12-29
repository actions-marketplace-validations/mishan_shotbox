/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * taps.mjs -- tap a page as a person on a phone does, and say what became
 * of every tap.
 *
 *     const { wrong, text } = await taps(page, {
 *         target: '.buy:enabled', count: 20,
 *         key: (el) => el.closest('li').id,
 *         request: (req, tap) => req.url().endsWith(`/buy/${tap.key}`),
 *         answered: (tap) => `#${tap.key} .sold`,
 *     });
 *     t.check(wrong.length === 0, text);
 *
 * A tap is fine when all that was given to tell by is there, wasn't before
 * the click, and is no other tap's: by their order alone, a lost tap would
 * get the next one's request.
 */

import { randomUUID } from 'node:crypto';

import { observe } from './taps-page.mjs';

export const OUTCOMES = ['answered', 'sent', 'late', 'unanswered', 'ignored', 'swallowed',
                         'covered', 'moved', 'missing', 'unclear'];
const FINE = ['answered', 'sent'];

/* How often the page is asked for an answer. */
const POLL_MS = 50;
/* How long a click may take to be heard of after the finger's lift. */
const CLICK_MS = 1000;
/* Down, up, and a click, twice where a label passes it on. */
const PARTS = 4;
/* An answer still there so long after the last reply is there to stay. */
const HOLD_MS = 250;
/* The browser's two accounts of when one request began are this near, however
   busy it is. */
const NEAR_MS = 100;
/* What's left to do as a run ends, on a page that may be frozen. */
const END_MS = 1000;
/* What Playwright says when a page was left under a question to it. */
const LEFT = /context was destroyed|navigat|detached|different document|JSHandle is disposed|not attached|Cannot find context/i;
/* So much of the target, from its middle, is where a finger lands. */
const SPREAD = 0.5;
const LINES = 10;
/* A `request' that takes this tap's requests too tells no tap from another. */
const NOBODY = { n: -1, key: randomUUID(), name: randomUUID(), selector: randomUUID() };

const STUCK = new Error('taps: the page stopped answering');
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

const random = (seed) => () =>
{
    seed = seed + 0x6d2b79f5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
};

/* A method written short in an object, `key (el) { }', is no expression. */
const source = (f) =>
{
    const text = f.toString();
    try { new Function(`(${text})`); return text; }
    catch { return `function ${text}`; }
};

const called = ({ name, key, selector }) => `${name ? `"${name}"` : selector}${key ? ` (${key})` : ''}`;
const plural = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

/* ---- what became of each ---- */

const landed = (t) => t.click && t.click.hit !== 'other';
const met = (o) => [o.down, o.up, o.click].flatMap((m) => m?.met ?? []);

/* Its finger met what it was for and nothing else. */
const true_ = (o) => [o.down, o.up, o.click].every((m) => !m || m.hit === 'target' || m.hit === 'replacement');

/* The other taps that could have caused what came by `at'. One that met its
   own target could if the same `fits' it; one that strayed, if it met this
   one's. */
const rivals = (t, at, all, fits) => all.filter((o) => o !== t && o.downAt !== null && o.downAt <= at
    && (!o.down || o.keyed !== t.keyed || met(o).includes(o.id) && fits(o) || !true_(o) && met(o).includes(t.id)));

/* A request counts only if it's known to have left after the click. */
const isAfter = (t, r) => r.left !== null && t.clicked !== null && r.left > t.clicked;

/* A tap's requests, by what they can prove. */
const requestsOf = (t, all, sent) =>
{
    const fit = sent.filter((r) => r.fits(t)), after = fit.filter((r) => isAfter(t, r));
    const own = [], shared = [], whose = new Set();
    for (const r of after)
    {
        /* As if it were this tap, or the same thing tapped twice would be two. */
        const could = rivals(t, r.at, all, (o) => r.fits(o) || r.fits(o, t.n));
        (could.length ? shared : own).push(r);
        could.forEach((o) => whose.add(o));
    }
    return { own, shared, early: fit.filter((r) => !isAfter(t, r)), rivals: [...whose] };
};

const others = (list) => `tap${list.length > 1 ? 's' : ''} ${list.map((t) => `${t.n}${t.past ? ' of an earlier run' : ''}`).join(', ')}`;
const pathOf = (url) => { const { origin, pathname } = new URL(url); return `${origin}${pathname}`; };

/* [outcome, why, whether waiting longer could change it] */
const judge = (t, all, sent, { request, answered, late, wait, now }) =>
{
    const settled = t.upAt !== null && now - t.upAt >= CLICK_MS;
    const away = (seen, when) => seen.covered ? ['covered', `${called(seen.under)} lay over it ${when}`]
        : seen.through ? ['swallowed', 'it lets touches through to what it\'s in']
        : ['moved', `${{ kept: 'it had moved', replaced: 'it was drawn anew elsewhere', gone: 'it was gone',
                         changed: 'it had become another thing' }[seen.target]}${seen.moved && (seen.moved.x || seen.moved.y)
            ? ` (by ${seen.moved.x}, ${seen.moved.y} px)` : ''}, and ${seen.under ? called(seen.under) : 'nothing'} was under the finger ${when}`];

    if (t.stuck && !t.click)
        return ['unclear', 'the page stopped answering', false];
    if (t.left && !t.click)
        return ['unclear', `the page was left before ${t.target ? 'it said what the finger met' : 'there was anything to aim at'}`, false];
    if (!t.target)
        return ['missing', 'nothing on the page to aim at', false];
    if (!t.down)
        return ['unclear', 'the page\'s own code kept the touch from being seen', !settled];

    const { own, shared, early, rivals: whose } = request ? requestsOf(t, all, sent) : { own: [], shared: [], early: [], rivals: [] };
    const [first] = own, last = own.at(-1);

    if (!landed(t))
    {
        const seen = [[t.click, 'at the click'], [t.down, 'as the finger came down'], [t.up, 'as it was lifted']]
            .find(([m]) => m?.hit === 'other');
        const came = [...own, ...early].some((r) => r.at >= t.downAt && !r.anyones) ? 'its request left' : t.shownAt !== null && !seen ? 'the page showed an answer' : '';
        if (came)
            return ['unclear', `${seen ? away(...seen)[1] : 'no click came'}, and yet ${came}`, !settled];
        if (seen)
            return [...away(...seen), !settled];
        return ['swallowed', t.cancelled ? 'the browser took the touch for a scroll or another gesture'
            : (t.up ?? t.down).disabled ? 'it was disabled, so no click came' : 'the finger was on it, and no click came', now - t.upAt < wait];
    }
    if (t.click.hit === 'lookalike')
        return ['unclear', t.click.target === 'changed' ? 'its words changed under the finger: it may have become another thing'
            : 'it was drawn anew, and others look the same: whether the click met it or another needs a `key\' of its own', !settled];
    if (!request && !answered)
        return ['unclear', 'a click reached it; without `request\' or `answered\', whether it did anything isn\'t known', false];

    const redrawn = t.click.target === 'replaced' && t.down.target === 'kept';
    const nothing = (came) => { const what = `${came}${all.some((o) => o.stuck && !o.past) ? ', and the page froze' : ''}`; return redrawn ? ['swallowed', `it was drawn anew under the finger, and ${what}`, true]
        : ['ignored', `a click reached it${t.click.target === 'replaced' ? ', drawn anew before the finger came down' : ''}, and ${what}`, true]; };
    const { shows: before } = t.click, shown = t.shownAt !== null;

    if (request)
    {
        const alone = all.filter((o) => o.downAt !== null).length === 1;
        if (!(answered && alone) && [...own, ...shared, ...early].some((r) => r.anyones))
            return ['unclear', 'a request left, but `request\' would take it for any tap\'s, or the page\'s own: have it look at `tap\'', false];
        if (early.length)
            return ['unclear', t.clicked === null ? 'the browser didn\'t say when the click was (has the page a console.timeStamp of its own?), so whether its request left after it isn\'t known: go by `answered\' alone'
                : 'such a request, this tap\'s or an earlier one\'s, left before the click, or isn\'t known to have left after it, so the click may have sent none', !settled];
        if (!first && shared.length)
            return ['unclear', `${plural(shared.length, 'request')} could be its own or ${others(whose)}'s`, !settled];
        if (!first)
            return nothing(`no request of its own left in ${wait} ms${shown ? ', though the page showed an answer' : ''}`);
        if (own.some((r) => r.doneAt === null))
            return ['unanswered', `its request left after ${Math.round(first.at - t.upAt)} ms, and had no whole reply in ${wait} ms`, true];
        if (last.error || last.status >= 400)
            return ['unanswered', `its request left after ${Math.round(first.at - t.upAt)} ms: ${last.error ?? `answered ${last.status}`}`, true];
        if (!own.every((r) => r.proof))
            return ['unclear', 'when its request left isn\'t known: the browser doesn\'t say of a worker\'s, or of one it had the answer to', now - last.doneAt < CLICK_MS];
        if (last.worker)
            return ['unclear', 'a service worker answered its request, which may never have been sent: give the context serviceWorkers: \'block\'', false];
    }
    if (answered)
    {
        if (before)
            return ['unclear', `the page showed an answer ${t.down.shows ? 'before the finger came down' : 'during the press, before the click'}`, false];
        if (t.look?.shows || t.down.shows)
            return ['unclear', 'the page showed such an answer, and took it back, before the click', false];
        if (!shown)
            return request ? ['unanswered', `its request left after ${Math.round(first.at - t.upAt)} ms (answered ${last.status}), and no answer showed in ${wait} ms`, true]
                : nothing(`no answer showed in ${wait} ms`);
        const could = rivals(t, t.heldAt ?? t.shownAt, all, (o) => t.beside.has(o) || t.asks(o));
        if (could.length)
            return ['unclear', `the answer shown could be ${others(could)}'s`, false];
        if (t.held === null)
            return ['unclear', 'an answer showed, but requests that left since the finger came down weren\'t over', true];
        if (!t.held)
            return ['unclear', `an answer showed, and was gone again once its request was over${
                all.some((o) => o.downAt > t.shownAt && o.downAt < t.heldAt) ? ', or by the next tap' : ''}`, false];
    }
    else if (last.to !== null)
        return ['unclear', `its request was sent on to ${last.to}, which may be no answer to it: give \`answered'`, false];

    const after = first && Math.round(first.at - t.upAt);
    if (first && after > late)
        return ['late', `its request left ${after} ms after the tap`, false];
    return answered ? ['answered', `answered ${t.shownAt - t.upAt} ms after the tap`, false]
        : ['sent', `its request left after ${after} ms, answered ${last.status}${own.length > 1 ? ' when sent again' : ''}`, false];
};

/* When what the page shows of a tap has nothing more to wait for: its own
   request's reply, or with no `request' to go by, all that left since
   the finger came down, or was heard of since if when it left is a guess. */
const restsAt = (t, sent, request) =>
{
    const since = sent.filter((r) => request ? r.fits(t) && isAfter(t, r) : r.at <= t.shownAt + HOLD_MS && r.heardAt >= t.downAt && (!r.proof || r.at >= t.downAt));
    return since.some((r) => r.doneAt === null) || request && !since.length ? Infinity
        : Math.max(t.shownAt, ...since.map((r) => r.doneAt)) + HOLD_MS;
};

/* ---- what was given ---- */

const visible = (page, what) => (typeof what === 'string' ? page.locator(what) : what).locator('visible=true');
const answerOf = (what) =>
{
    const a = typeof what === 'string' ? { selector: what } : what, is = (v) => typeof v === 'string' && v !== '';
    if (is(a?.selector) && (a.text === undefined || is(a.text)))
        return { selector: a.selector, text: a.text };
    if (is(a?.gone) && is(a.still))
        return { gone: a.gone, still: a.still };
    throw new TypeError(`taps: answered gives a CSS selector, { selector, text } or { gone, still }, not ${JSON.stringify(what) ?? what}`);
};

const range = (name, value) =>
{
    const [from, to] = Array.isArray(value) ? value : [value, value];
    if (![from, to].every(Number.isFinite) || !(from >= 0 && to >= from))
        throw new TypeError(`taps: ${name} is milliseconds, or [least, most], not ${JSON.stringify(value)}`);
    return (r) => Math.round(from + (to - from) * r);
};

const report = (all, notes, ms) =>
{
    const counts = Object.fromEntries(OUTCOMES.map((o) => [o, all.filter((t) => t.outcome === o).length]));
    const wrong = all.filter((t) => !FINE.includes(t.outcome));
    const covers = [];
    for (const { n, outcome, click, down, up } of all.filter((t) => t.outcome === 'covered'))
    {
        const { under } = [click, down, up].find((m) => m?.covered);
        const like = covers.find((c) => c.selector === under.selector && c.name === under.name);
        if (like)
            like.taps.push(n);
        else
            covers.push({ selector: under.selector, name: under.name, taps: [n] });
    }
    const slowest = (what, of) =>
    {
        const timed = all.filter((t) => of(t) !== null).sort((a, b) => of(b) - of(a));
        return timed.length ? [`slowest ${what}: ${timed.slice(0, 3).map((t) => `${of(t)} ms (tap ${t.n})`).join(', ')}`] : [];
    };
    const text = [
        `${plural(all.length, 'tap')} in ${(ms / 1000).toFixed(1)} s: ${OUTCOMES.filter((o) => counts[o]).map((o) => `${counts[o]} ${o}`).join(', ')}`,
        ...wrong.slice(0, LINES).map((t) => `  tap ${t.n}, ${t.outcome}: ${t.target ? `${called(t.target)}: ` : ''}${t.why}`),
        ...wrong.length > LINES ? [`  and ${wrong.length - LINES} more`] : [],
        ...slowest('to be sent', (t) => t.requests[0]?.afterMs ?? null),
        ...slowest('to be answered', (t) => t.answeredMs),
        ...covers.map((c) => `covered by ${c.selector}${c.name && ` "${c.name}"`}: ${others(c.taps.map((n) => ({ n })))}`),
        ...notes,
    ].join('\n');
    return { taps: all, wrong, counts, covers, notes, ms, text };
};

export async function taps (page, {
    target, count = 10, key, request, answered, delay = 0,
    press = [60, 140], pace = [250, 600], reach = [80, 200], late = 1000, wait = 20000, seed = 1, ...unknown
} = {})
{
    for (const name of Object.keys(unknown))
        throw new TypeError(`taps: no option ${name}`);
    for (const [k, f] of Object.entries({ key, request, answered }))
        if (f !== undefined && typeof f !== 'function')
            throw new TypeError(`taps: ${k} is a function, not ${typeof f}`);
    if (!target)
        throw new TypeError('taps: no target: a selector, a locator, or a function that gives one');
    if (!Number.isInteger(seed))
        throw new TypeError(`taps: seed is a whole number, not ${seed}`);
    if (!(Number.isInteger(count) && count > 0))
        throw new TypeError(`taps: count is how many taps, not ${count}`);
    const [pressOf, paceOf, reachOf] = Object.entries({ press, pace, reach }).map(([k, v]) => range(k, v));
    for (const [k, v] of Object.entries({ delay, late, wait }))
        if (!(Number.isFinite(v) && v >= 0))
            throw new TypeError(`taps: ${k} is milliseconds, not ${v}`);
    if ((page.context().browser()?.browserType().name() ?? 'chromium') !== 'chromium')
        throw new TypeError('taps: only Chromium takes touches one part at a time');
    if (running.has(page))
        throw new Error('taps: already tapping this page');
    running.add(page);
    try { return await run(page, { target, count, key, request, answered, delay, pressOf, paceOf, reachOf, late, wait, seed }); }
    finally { running.delete(page); }
}

const running = new WeakSet();
/* Each page's taps in earlier runs, whose requests may be late yet. */
const pasts = new WeakMap();

const run = async (page, { target, count, key, request, answered, delay, pressOf, paceOf, reachOf, late, wait, seed }) =>
{
    const roll = random(seed), all = [], sent = [], byReq = new Map(), notes = [];
    const id = randomUUID(), expression = `(${observe})(${key ? source(key) : 'null'}, '${id}')`;
    const kept = pasts.get(page) ?? [], past = kept.map((t) => Object.assign(t, { past: true })), keyed = String(key);
    pasts.set(page, kept);
    const limit = Math.max(wait, CLICK_MS), start = Date.now();
    let watch, chrome, settled = false, over = false, failed = null, crash;
    const crashed = new Promise((ok) => { crash = () => ok(STUCK); });

    /* A page that's frozen or crashed answers nothing, ever. */
    const within = async (promise, ms = limit) =>
    {
        let timer;
        promise.catch(() => {});
        try
        {
            const got = await Promise.race([promise, crashed, new Promise((ok) => { timer = setTimeout(ok, ms, STUCK); })]);
            if (got === STUCK)
                throw STUCK;
            return got;
        }
        catch (e) { throw /Target crashed/i.test(e.message) ? STUCK : e; }
        finally { clearTimeout(timer); }
    };

    const boolean = (req, tap) =>
    {
        const is = request(req, tap);
        if (typeof is !== 'boolean')
            throw new TypeError(`taps: request says true or false, not ${is instanceof Promise ? 'a promise' : is}`);
        return is;
    };
    /* When the page sent it, by the browser's clock: this process hears of it
       later, and a finger's lift and its click are less than 1 ms apart.
       Playwright doesn't say which of the browser's requests is which, and a
       worker's aren't told of here. The reply's own times, to the microsecond,
       prove it, unless more requests than were told of have the same. Until
       then it's guessed to be the last of its address before it was heard of,
       which is never enough for a fine. */
    const left = new Map(), byId = new Map(), replies = new Map(), toOf = (method, url) => `${method} ${url}`;
    const likesOf = (to) => { if (!left.has(to)) left.set(to, []); return left.get(to); };
    const repliesOf = (reply) => { if (!replies.has(reply)) replies.set(reply, { told: [], heard: [] }); return replies.get(reply); };
    const proofOf = (r) =>
    {
        if (!r.reply)
            return null;
        const [told, heard] = Object.values(repliesOf(r.reply)).map((all) => all.filter((o) => Math.abs(o.start - r.start) < NEAR_MS));
        return told.length >= heard.length ? told.reduce((a, b) => a.left === null || b.left !== null && a.left <= b.left ? a : b) : null;
    };
    const timesOf = (r) =>
    {
        const proof = proofOf(r), all = proof ? [] : r.likes ??= likesOf(r.asks);
        /* Heard of in whole milliseconds, so up to one early. */
        for (; r.met < all.length && all[r.met].at < r.heardAt + 1; r.met++)
            r.guess = all[r.met];
        return proof ?? r.guess ?? { at: r.heardAt, left: null };
    };
    const replied = ({ requestId, response: { timing } }) =>
    {
        const l = byId.get(requestId);
        byId.delete(requestId);
        if (!l || !timing)
            return;
        l.start = (timing.requestTime - l.sentAt) * 1000 + l.at;
        repliesOf(`${l.to} ${timing.sendStart} ${timing.receiveHeadersEnd}`).told.push(l);
    };
    /* When each click was, by its stamp, on the clock requests are timed by. */
    const clicks = new Map();
    const stamped = ({ title, metrics }) =>
    {
        if (title.startsWith(id))
            clicks.set(title, metrics.find((m) => m.name === 'Timestamp').value * 1000);
    };
    /* The browser times a request for a document late, once it's on its way,
       but the page's process tells of asking for it and of clicks in order:
       it left after the last click told of before it, if any. */
    const goings = new Map();
    const goes = ({ frameId, url }) =>
    {
        const to = `${frameId} ${url.split('#')[0]}`;
        const { n = 0, at = Math.max(0, ...clicks.values()) + 0.001 } = goings.get(to) ?? {};
        goings.set(to, { n: n + 1, at });
    };
    const leftAt = ({ requestId, loaderId, frameId, timestamp, request: { url } }) =>
    {
        if (requestId !== loaderId)
            return timestamp * 1000;
        const to = `${frameId} ${url}`, { n = 0, at = null } = goings.get(to) ?? {};
        if (n > 1)
            goings.set(to, { n: n - 1, at });
        else
            goings.delete(to);
        return at;
    };
    const leaves = (sending) =>
    {
        const { requestId, request: { method, url }, wallTime, timestamp, redirectResponse } = sending, to = toOf(method, url);
        if (redirectResponse)
            return replied({ requestId, response: redirectResponse });
        const l = { to, at: wallTime * 1000, sentAt: timestamp, left: leftAt(sending) };
        byId.set(requestId, l);
        likesOf(to).push(l);
    };
    const began = (req) =>
    {
        const known = new Map();
        const says = (o, n) => { const k = `${past.indexOf(o)} ${o.n} ${n}`; if (!known.has(k)) known.set(k, boolean(req, { ...o.aim, n })); return known.get(k); };
        const r = { req, heardAt: Date.now(), get at () { return timesOf(this).at; }, get left () { return timesOf(this).left; },
                    asks: toOf(req.method(), req.url()), likes: null, met: 0, guess: null, get proof () { return proofOf(this); }, reply: null, start: null,
                    doneAt: null, status: null, error: null, worker: false, to: null,
                    get anyones () { try { return boolean(req, NOBODY); } catch { return false; } },
                    fits: (t, n = t.n) => Boolean(t.aim) && says(t, n) };
        /* Where it's sent on to is part of its answer, not another request. */
        const from = byReq.get(req.redirectedFrom());
        if (!from && !settled)
            sent.push(r);
        byReq.set(req, from ?? r);
    };
    /* As the browser tells of its own, before the body: one whose body is slow
       has to count beside another of the same times. */
    const answering = (res) =>
    {
        const r = byReq.get(res.request()), { startTime, requestStart, responseStart } = res.request().timing();
        if (!r || r.reply || r.req !== res.request() || responseStart < 0)
            return;
        Object.assign(r, { reply: `${r.asks} ${requestStart} ${responseStart}`, start: startTime });
        repliesOf(r.reply).heard.push(r);
    };
    const ended = async (req, error) =>
    {
        const r = byReq.get(req);
        if (!r || req.redirectedTo())
            return;
        const at = Date.now(), got = error && r.req.timing().responseStart < 0 ? null : await req.response().catch(() => null);
        /* Chromium calls a reply with no body to read an aborted one. */
        if ([204, 205].includes(got?.status()))
            error = null;
        const res = error ? null : got;
        /* What it's sent on to is still to be heard of. */
        if (res && res.status() >= 300 && res.status() < 400 && res.status() !== 304)
            return;
        Object.assign(r, { status: res?.status() ?? null, worker: res?.fromServiceWorker() ?? false,
                           error: error ?? (res ? null : 'no reply'), to: pathOf(req.url()) === pathOf(r.req.url()) ? null : pathOf(req.url()), doneAt: at });
    };
    const heard = {
        request: began,
        response: answering,
        requestfinished: (req) => ended(req, null),
        requestfailed: (req) => ended(req, req.failure()?.errorText ?? 'failed'),
        crash,
    };

    /* As many questions stay open as a tap has answers, so that what a click
       that leaves the page has to say is out before the page is. */
    const stop = async (w) =>
    {
        await within(w.evaluate((o) => o.stop()), END_MS).catch(() => {});
        await within(w.dispose(), END_MS).catch(() => {});
    };
    const open = async () =>
    {
        const opened = await page.evaluateHandle(expression);
        /* The page may answer after the run has given up on it. */
        if (over)
            return stop(opened);
        watch = opened;
    };
    const hear = async () =>
    {
        while (!over)
            for (const { n, what, seen } of await watch.evaluate((w) => w.next()))
            {
                const t = all[n - 1];
                if (what === 'cancel')
                    t.cancelled = true;
                else if (what !== 'click' || !landed(t))
                    t[what] = seen;
            }
    };
    const listen = async () =>
    {
        while (!over)
            try
            {
                await Promise.all(Array.from({ length: PARTS }, hear));
            }
            catch (e)
            {
                if (over || /Target crashed/i.test(e.message))
                    return;
                if (page.isClosed() || !LEFT.test(e.message))
                    throw e;
                for (const t of all.filter((o) => o.target && !(o.upAt && Date.now() - o.upAt >= (o.click ? limit : CLICK_MS))))
                    t.left = true;
                await within(page.waitForLoadState('domcontentloaded')).catch(() => {});
                await within(open()).catch(() => sleep(POLL_MS));
            }
    };

    /* What the caller's own code threw, which is never the page's doing. */
    const theirs = new Set();
    const look = async (n) =>
    {
        const what = typeof target === 'function' ? await (async () => target(n))().catch((e) => { theirs.add(e); throw e; }) : target;
        if (what === null || what === undefined)
            return null;
        const [el] = await visible(page, what).first().elementHandles();
        if (!el)
            return {};
        const frame = await el.ownerFrame();
        if (frame && frame !== page.mainFrame())
            throw new TypeError('taps: the target is in an iframe, which isn\'t watched');
        /* The rest of the tap is for the page that was looked at. */
        const on = watch, seen = await on.evaluate((w, [e, i]) => w.look(e, i), [el, n]);
        await el.dispose();
        return { ...seen, on };
    };
    /* The page may be left between two steps; the next one has a new watch. */
    const again = async (step) =>
    {
        for (let tries = 0; ; tries++)
            try { return await step(); }
            catch (e)
            {
                if (tries === 5 || page.isClosed() || !LEFT.test(e.message))
                    throw e;
                await sleep(2 * POLL_MS);
            }
    };

    const ask = async () =>
    {
        while (!over)
        {
            const from = Date.now();
            const open_ = all.filter((t) => t.answer && t.click && t.click.shows === false && t.held === null
                && (t.shownAt === null || from >= restsAt(t, sent, request)));
            const every = [...open_, ...[...past, ...all].filter((o) => o.answer && o.downAt !== null && !open_.includes(o))];
            const shows = open_.length ? await watch.evaluate((w, a) => w.answers(a), every.map((t) => t.answer))
                .catch((e) => { if (over || LEFT.test(e.message) || /Target crashed/i.test(e.message)) return null; throw e; }) : [];
            open_.forEach((t, i) =>
            {
                if (!shows)
                    return;
                for (const j of shows[i].beside)
                    t.beside.add(every[j]);
                if (t.shownAt !== null)
                    [t.held, t.heldAt] = [shows[i].shows, Date.now()];
                else if (shows[i].shows)
                    t.shownAt = Date.now();
            });
            await sleep(Math.max(1, POLL_MS - (Date.now() - from)));
        }
    };
    const verdicts = () => all.map((t) =>
    {
        const [outcome, why, more] = judge(t, [...past, ...all], sent, { request, answered, late, wait, now: Date.now() });
        return t.left && ['ignored', 'swallowed', 'unanswered'].includes(outcome) ? ['unclear', `the page was left, and ${why}`, more] : [outcome, why, more];
    });

    /* A finger that comes down now could take away the last answer. */
    const looked = async () =>
    {
        while (!over && !failed && all.some((t) => t.shownAt !== null && t.held === null && restsAt(t, sent, request) < Infinity))
            await sleep(POLL_MS / 5);
    };
    const touch = (type, points) => chrome.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    const stuck = (t) => { t.stuck = true; notes.push(`the page stopped answering at tap ${t.n}, so the run ended there`); return false; };
    const tap = async (n, before) =>
    {
        const [fx, fy, ...times] = Array.from({ length: 5 }, roll);
        const [pressMs, paceMs, reachMs] = [pressOf(times[0]), paceOf(times[1]), reachOf(times[2])];
        await sleep(before === null ? 0 : Math.max(0, before + paceMs - reachMs - Date.now()));
        await within(looked()).catch(() => {});

        const t = { n, aim: null, target: null, id: null, answer: null, point: null, scrolled: false, pressMs,
                    downAt: null, upAt: null, get clicked () { return clicks.get(this.click?.stamp) ?? null; }, look: null, down: null, up: null, click: null,
                    cancelled: false, left: false, stuck: false, shownAt: null, held: null, heldAt: null, beside: new Set(), keyed, past: false };
        let seen;
        try { seen = await within(again(() => look(n))); }
        catch (e)
        {
            if (e !== STUCK && (theirs.has(e) || page.isClosed() || !LEFT.test(e.message)))
                throw e;
            all.push(t);
            t.left = e !== STUCK;
            return t.left || stuck(t);
        }
        if (!seen)
            return false;
        Object.assign(t, { target: seen.target ?? null, id: seen.id ?? null, scrolled: seen.scrolled ?? false });
        all.push(t);
        if (!t.target)
        {
            await sleep(reachMs);
            return true;
        }

        const { box } = seen, part = (r) => 0.5 + SPREAD * (r - 0.5);
        t.aim = { n, ...t.target };
        t.point = { x: Math.round(box.x + box.width * part(fx)), y: Math.round(box.y + box.height * part(fy)) };
        t.answer = answered ? answerOf(answered(t.aim)) : null;
        /* Whether another's thing, tapped in this one's turn, has this answer. */
        const asked = new Map();
        t.asks = (o) => { if (!asked.has(o)) asked.set(o, JSON.stringify(answerOf(answered({ ...o.aim, n }))) === JSON.stringify(t.answer)); return asked.get(o); };
        try
        {
            t.look = await within(seen.on.evaluate((w, [p, a]) => w.reach(p.x, p.y, a), [t.point, t.answer])
                .catch((e) => { if (!LEFT.test(e.message)) throw e; t.left = true; return null; }));
            await sleep(reachMs);
            await within(looked());

            /* Not waited for: a page that's busy doesn't hold a finger down. */
            t.downAt = Date.now();
            const down = touch('touchStart', [{ ...t.point, id: 1 }]);
            /* It may fail before it's waited for. */
            down.catch(() => {});
            await sleep(pressMs);
            t.upAt = Date.now();
            await within(Promise.all([down, touch('touchEnd', [])]));
        }
        catch (e)
        {
            if (e !== STUCK)
                throw e;
            return stuck(t);
        }
        return true;
    };

    try
    {
        await within((async () =>
        {
            if (!await again(() => page.evaluate(() => navigator.maxTouchPoints)))
                throw new TypeError('taps: the page has no touch: give its context hasTouch: true');
            if (over)
                return;
            chrome = await page.context().newCDPSession(page);
            if (over)
                return chrome.detach();
            chrome.on('Network.requestWillBeSent', leaves);
            chrome.on('Network.responseReceived', replied);
            await chrome.send('Network.enable');
            chrome.on('Performance.metrics', stamped);
            await chrome.send('Performance.enable');
            chrome.on('Page.frameRequestedNavigation', goes);
            await chrome.send('Page.enable');
            if (delay && !over)
                await chrome.send('Network.emulateNetworkConditions', { offline: false, latency: delay, downloadThroughput: -1, uploadThroughput: -1 });
            if (!over)
                await again(open);
        })()).catch((e) => { throw e === STUCK ? new Error(`taps: the page didn't answer in ${limit} ms`) : e; });
        for (const [name, f] of Object.entries(heard))
            page.on(name, f);
        const going = Promise.all([listen(), ask()].map((p) => p.catch((e) => { failed ??= e; })));

        let last = null;
        for (let n = 1; n <= count && !failed && await tap(n, last); n++)
            last = all.at(-1).upAt ?? Date.now();
        if (!all.length && !failed)
            throw new Error('taps: nothing was tapped: target gave nothing');

        last ??= Date.now();
        while (!failed && !all.at(-1)?.stuck && Date.now() - last < limit && verdicts().some(([, , more]) => more))
            await sleep(POLL_MS);
        settled = true;
        /* It may have frozen with nothing left to ask it. */
        if (!failed && !all.at(-1)?.stuck)
            await within(watch.evaluate(() => 0), END_MS).catch((e) => { if (e === STUCK) stuck(all.at(-1)); });
        over = true;
        await stop(watch);
        await within(going, END_MS).catch(() => {});
        if (failed)
            throw failed;
    }
    finally
    {
        over = true;
        kept.push(...all.filter((t) => t.downAt !== null));
        for (const [name, f] of Object.entries(heard))
            page.off(name, f);
        if (watch)
            await stop(watch);
        if (chrome)
            await within(chrome.detach(), END_MS).catch(() => {});
    }

    const fast = delay && request ? sent.filter((r) => r.status !== null && r.doneAt - r.at < delay * 0.9 && all.some((t) => r.fits(t))) : [];
    if (fast.length)
        notes.push(`${plural(fast.length, 'request')} answered sooner than the ${delay} ms delay: it doesn't slow what page.route() answers itself`);

    const said = verdicts();
    const seen = (m) => { if (!m) return null; const { met: _, shows: __, stamp: ___, ...rest } = m; return rest; };
    const plain = (r, t) => ({ method: r.req.method(), url: pathOf(r.req.url()), afterMs: Math.round(r.at - t.upAt), status: r.status, error: r.error,
                               tookMs: r.doneAt === null ? null : Math.round(r.doneAt - r.at) });
    return report(all.map((t, i) => ({
        n: t.n, outcome: said[i][0], why: said[i][1], target: t.target, point: t.point, scrolled: t.scrolled,
        atMs: t.downAt === null ? null : t.downAt - start, pressMs: t.pressMs,
        look: seen(t.look), down: seen(t.down), up: seen(t.up), click: seen(t.click), cancelled: t.cancelled,
        requests: request && t.down ? requestsOf(t, [...past, ...all], sent).own.map((r) => plain(r, t)) : [],
        answeredMs: FINE.includes(said[i][0]) || said[i][0] === 'late' ? t.shownAt && t.shownAt - t.upAt : null,
    })), notes, Date.now() - start);
};
