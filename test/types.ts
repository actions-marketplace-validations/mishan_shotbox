/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * types.ts -- the declarations, used the way a consumer would use them.
 *
 * node/*.d.mts are hand-written, so nothing but this notices when one
 * drifts from the module beside it. Every name is reached through the
 * package's own exports map, not by relative path, which is how
 * TypeScript finds each declaration: beside the file the map names.
 * Compiled and never run: `npm run types'.
 */

import { chromium } from 'playwright';

import { accessible, beforeAfter, checks, dress, film, frames, gif, launch, layout, mutated, pageErrors,
         sealed, serve, shoot, spots, steady, sweep, taps, until } from 'shotbox';
import type { BeforeAfter, Checks, Dressing, Finding, GifOptions, Launched, Layout, Recorder, Reel,
              Seal, Shoot, Spots, Sweep, Tap, Taps } from 'shotbox';
import { serve as serveToo } from 'shotbox/serve';
import { accessible as accessibleToo } from 'shotbox/a11y';
import { checks as checksToo } from 'shotbox/check';
import { dress as dressToo } from 'shotbox/dress';
import { pageErrors as pageErrorsToo } from 'shotbox/errors';
import { film as filmToo } from 'shotbox/film';
import { frames as framesToo } from 'shotbox/frames';
import { gif as gifToo } from 'shotbox/gif';
import { launch as launchToo } from 'shotbox/launch';
import { layout as layoutToo } from 'shotbox/layout';
import { mutated as mutatedToo } from 'shotbox/mutate';
import { sealed as sealedToo } from 'shotbox/sealed';
import { spots as spotsToo } from 'shotbox/spots';
import { sweep as sweepToo } from 'shotbox/sweep';
import { shoot as shootToo } from 'shotbox/shoot';
import { beforeAfter as beforeAfterToo } from 'shotbox/before-after';
import { taps as tapsToo } from 'shotbox/taps';
import { checkFlow, flows } from 'shotbox';
import type { FlowCheck, FlowCheckOptions, FlowPicture, Flows } from 'shotbox';
import { checkFlow as checkFlowToo } from 'shotbox/flows';

void [serveToo, accessibleToo, checksToo, dressToo, pageErrorsToo, filmToo, framesToo, gifToo,
      launchToo, layoutToo, mutatedToo, sealedToo, spotsToo, sweepToo, shootToo, beforeAfterToo, tapsToo, checkFlowToo];

const picture: FlowPicture = { name: 'a', width: 390, theme: 'light', textSize: 100, failed: null, doubts: ['moving'] };
const checking: FlowCheckOptions = { shots: [{ label: 'built', pictures: [picture] }], draft: true };
const checked: FlowCheck = await checkFlow('flow.yaml', checking);
void checked.errors[0]?.where;
const written: Flows = await flows(await chromium.launch(), 'flow.yaml', { shots: 'shots', out: 'doc', version: 'main', date: 'today' });
void written.index?.length;

const t: Checks = checks(process.stderr);
const held: boolean = t.check(1 + 1 === 2, 'arithmetic');
const failed: number = t.failures;
t.skip('nothing to skip');

const site = await serve('.', 0, '127.0.0.1');
const port = (site.address() as { port: number }).port;

const seal: Seal = await sealed({ pass: ['DISPLAY'], env: { A: 'b' } });
const home: string | undefined = seal.env.HOME;
const browser = await chromium.launch({ env: seal.env });
const context = await browser.newContext({ recordVideo: { dir: seal.dir } });
await mutated(context);
const page = await context.newPage();
const reel: Reel = film(page);
const errors: string[] = pageErrors(page);
const dressing: Dressing = await dress(page, { hold: 800 });

await page.goto(`http://127.0.0.1:${port}/`);
reel.start();
await dressing.caption('Alt  Enter');
await dressing.remove();

const laid: Layout = await layout(page, { touch: 44, kinds: ['cut', 'small'],
                                          ignore: [{ selector: '.ticker', kind: 'cut', reason: 'it scrolls' }] });
const first: Finding | undefined = laid.findings[0];
const where: number | undefined = first?.box?.x;
await layout(page.mainFrame());

const asked: Spots = await spots(page, { scroll: false, ignore: [{ selector: '.bio', kind: 'dead', reason: 'to select' }] });
const across: number | undefined = asked.findings[0]?.spot?.x;
await sweep(context, [], { spots: true, ignore: [{ selector: '.bio', kind: 'dead', reason: 'to select' }] });

const swept: Sweep = await sweep(context, [{ name: 'home', url: '/', open: (p, view) => p.click(`#w${view.width}`) }],
                                 { widths: [320], themes: ['dark'], textSizes: [200], groups: { photo: 'img' }, known: 'k.json' });

const shot: Shoot = await shoot(context, [{ name: 'home', url: '/', mask: [{ selector: 'time', reason: 'now' }] }],
                                { out: 'before', textSizes: [100, 200], time: null, accept: [{ doubt: /listen/, reason: 'news' }] });
const compared: BeforeAfter = await beforeAfter(browser, 'before', 'after', { out: 'page', title: 't', versions: ['a', 'b'], date: 'today' });
const doubt: string | undefined = compared.doubted[0]?.doubts[0]?.doubt;
const place: number | undefined = compared.changed[0]?.places[0]?.after.y;
const tapped: Taps = await taps(page, { target: (n) => n < 9 ? page.locator('.buy') : null, count: 20,
    key: (el) => el.closest('li').id, request: (req, tap) => req.url().endsWith(`/${tap.key}`),
    answered: ({ key }) => ({ gone: `#${key}`, still: 'ul' }), pace: [200, 400], press: 80 });
const lost: Tap | undefined = tapped.wrong.find((tap) => tap.outcome === 'swallowed');
const went: string | null | undefined = lost?.click?.under?.key;
const late: number = tapped.counts.late + (lost?.requests[0]?.afterMs ?? 0);

const options: GifOptions = { width: 840, fps: 8, from: reel.from, colors: 64,
                              dither: 'none' };
const out: string = await gif(await reel.end(), 'demo.gif', options);

const steadyPage = await (await chromium.launch({ args: [...steady] })).newPage();
void (await chromium.launch({ ...accessible })).newPage({ ...accessible });
void chromium.launch({ ...accessible, args: [...accessible.args, ...steady] });
const rec: Recorder = await frames(steadyPage, { dir: 'frames', fps: 8, seed: 1 });
await rec.run(1000);
rec.start();
await rec.hold(500);
await rec.move(10, 20, 300);
const took: { dir: string; count: number; fps: number } = await rec.end();
const sofar: number = rec.time + rec.count;
await gif(took.dir, 'frames.gif', { fps: took.fps });

const app: Launched = launch('true', [], { keep: 100 });
const came: boolean = await until(() => app.done, 1000, 50);
const why: string = app.why(1000);
app.kill();

await browser.close();
await seal.close();
site.close();

void [went, late, shot.failed, place, doubt, swept.fresh[0]?.where, where, held, failed, home, errors, out, came, why, sofar];
process.exitCode = t.done();

/* And what it should refuse. */

// @ts-expect-error: a source is a label with a folder or pictures
void checkFlow('flow.yaml', { shots: [{ label: 'built' }] });
// @ts-expect-error: a page needs a folder to go to
void flows(await chromium.launch(), 'flow.yaml', { shots: 'shots' });
// @ts-expect-error: the palette is a number of colors
void gif('a.webm', 'a.gif', { colors: '64' });
// @ts-expect-error: a mask says why
void shoot(context, [], { out: 'a', mask: [{ selector: '.a' }] });
// @ts-expect-error: an ignore says why
void layout(page, { ignore: [{ selector: '.a', kind: 'cut' }] });
// @ts-expect-error: a spot isn't cut
void spots(page, { ignore: [{ selector: '.a', kind: 'cut', reason: 'no' }] });
// @ts-expect-error: a locator can't be read at the click
void taps(page, { target: 'a', answered: () => page.locator('b') });
// @ts-expect-error: something has to be aimed at
void taps(page, { count: 3 });
// @ts-expect-error: film() takes a page, not a context
void film(context);
// @ts-expect-error: a seal's env is set once
seal.env = {};
// @ts-expect-error: `from' is read, and start() is how it is set
reel.from = 2;
// @ts-expect-error: pass is a list of names
void sealed({ pass: 'DISPLAY' });
// @ts-expect-error: frames needs somewhere to put them
void frames(steadyPage, { fps: 8 });
// @ts-expect-error: steady is Chromium's flags, not to be changed
steady.push('--enable-gpu');
