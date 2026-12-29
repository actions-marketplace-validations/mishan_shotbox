/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * The helpers that need a browser, but `mutated`, which has a file of its
 * own: Playwright's Chromium, if it is installed (`npm install && npx
 * playwright install chromium`), and Firefox, if it is. Without them they
 * skip, saying so.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { dress, film, frames, gif, pageErrors, sealed, steady } from '../node/index.mjs';

let chromium = null, why = false, fox = null;

try
{
    const { chromium: c, firefox } = await import('playwright');
    chromium = c;
    fox = await fs.access(firefox.executablePath()).then(() => firefox.executablePath(), () => null);
    await fs.access(chromium.executablePath());
}
catch (e)
{
    why = `no Playwright Chromium (${e.message.split('\n')[0]})`;
}

const has = (cmd) =>
{
    try { execFileSync(cmd, ['-version'], { stdio: 'ignore' }); return true; }
    catch { return false; }
};

let seal, browser;

before(async () =>
{
    if (why)
        return;
    seal = await sealed();
    browser = await chromium.launch({ env: seal.env, args: steady });
});

after(async () =>
{
    await browser?.close();
    await seal?.close();
});

const PAGE = 'data:text/html,<body style="margin:0;height:100vh"></body>';

test('dress draws a pointer that follows the mouse', { skip: why }, async () =>
{
    const page = await browser.newPage();

    try
    {
        await page.goto(PAGE);
        await dress(page);

        const pointer = page.locator('[data-shotbox=pointer]');

        await page.mouse.move(120, 80);
        assert.deepEqual(await pointer.evaluate((n) => [n.style.left, n.style.top]),
                         ['120px', '80px']);

        await page.mouse.down();
        assert.match(await pointer.evaluate((n) => n.style.transform), /0\.6/);
        await page.mouse.up();

        /* And it takes no events: a click lands on what is under it. */
        assert.equal(await page.evaluate(() =>
            document.elementFromPoint(120, 80).dataset.shotbox), undefined);

        /* Back after a reload, once there is a body to put it in. */
        await page.reload();
        assert.equal(await page.locator('[data-shotbox]').count(), 2);
    }
    finally
    {
        await page.close();
    }
});

test('dress captions fade on their own, and remove takes it all out',
     { skip: why }, async () =>
{
    const page = await browser.newPage();

    try
    {
        await page.goto(PAGE);

        const dressing = await dress(page, { hold: 200 });
        const shown = () => page.locator('[data-shotbox=caption]').evaluate(
            (n) => [n.textContent, n.style.opacity]);

        await dressing.caption('Alt  Enter');
        assert.deepEqual(await shown(), ['Alt  Enter', '1']);
        await page.waitForTimeout(400);
        assert.deepEqual(await shown(), ['Alt  Enter', '0']);

        await dressing.remove();
        assert.equal(await page.locator('[data-shotbox]').count(), 0);
    }
    finally
    {
        await page.close();
    }
});

test('dress is one set however often it is asked, and none in an iframe',
     { skip: why }, async () =>
{
    const page = await browser.newPage();
    const count = () => page.locator('[data-shotbox]').count();

    try
    {
        await page.goto(PAGE);
        await dress(page);

        const dressing = await dress(page);

        assert.equal(await count(), 2);
        await page.reload();
        assert.equal(await count(), 2);

        /* Out means out, and asked again, back. */
        await dressing.remove();
        assert.equal(await count(), 0);

        const again = await dress(page);

        assert.equal(await count(), 2);
        await again.caption('back');
        assert.equal(await page.locator('[data-shotbox=caption]').textContent(),
                     'back');

        /* An iframe loaded after, which the init script also runs in. */
        await page.evaluate(() => new Promise((ok) =>
        {
            const frame = document.createElement('iframe');

            frame.srcdoc = '<body>inside</body>';
            frame.onload = ok;
            document.body.append(frame);
        }));
        assert.equal(await page.frames()[1].locator('[data-shotbox]').count(), 0);
        await again.remove();
        assert.equal(await count(), 0);
    }
    finally
    {
        await page.close();
    }
});

test('pageErrors hears both a throw and a console.error', { skip: why }, async () =>
{
    const page = await browser.newPage();

    try
    {
        const errors = pageErrors(page);

        await page.goto(PAGE);
        await page.evaluate(() =>
        {
            console.error('said');
            setTimeout(() => { throw new Error('thrown'); });
        });
        await page.waitForTimeout(100);
        assert.equal(errors.length, 2, errors.join(' | '));
    }
    finally
    {
        await page.close();
    }
});

test('shotbox mutate, end to end: a test that checks its page catches every change that should matter, and no other; one that checks nothing is blind to them; one that clicks where a button is drawn is brittle when it moves',
     { skip: why }, async () =>
{
    const here = path.dirname(new URL(import.meta.url).pathname);
    const same = { 'size 1024x768': 'robust', 'size 1920x1080': 'robust', 'move button "Pay"': 'robust',
                   'hide button "Pay"': 'caught', 'dead button "Pay"': 'caught', 'number button "Pay"': 'UNAPPLIED',
                   'move text:/Total: .*/': 'robust', 'hide text:/Total: .*/': 'caught',
                   'dead text:/Total: .*/': 'UNAPPLIED', 'number text:/Total: .*/': 'caught' };

    for (const [test, status, unlike] of [
        ['good', 0, {}],
        ['blind', 1, { 'dead button "Pay"': 'BLIND', 'hide text:/Total: .*/': 'BLIND',
                       'number text:/Total: .*/': 'BLIND' }],
        ['brittle', 1, { 'move button "Pay"': 'BRITTLE', 'hide text:/Total: .*/': 'BLIND',
                         'number text:/Total: .*/': 'BLIND' }],
    ])
    {
        const run = spawnSync(path.join(here, '..', 'bin', 'shotbox'),
            ['mutate', '--target', 'button "Pay"', '--target', 'text:/Total: .*/', '--json', '--',
             'node', path.join(here, 'mutate', `${test}.mjs`)], { encoding: 'utf8', timeout: 900000 });
        const { runs = [], suspect } = run.stdout ? JSON.parse(run.stdout) : {};

        assert.deepEqual([test, run.status, suspect, Object.fromEntries(runs.map((r) => [r.label, r.verdict]))],
                         [test, status, false, { ...same, ...unlike }], run.stderr);
    }

    /* A test that catches the change and dies before it's proven, and
       targets that can't be found, said as such before any change. */
    const mutate = (...args) => spawnSync(path.join(here, '..', 'bin', 'shotbox'), ['mutate', ...args],
        { encoding: 'utf8', timeout: 900000 });
    const hasty = mutate('--target', 'text:/Total: .*/', '--kinds', 'number', '--json', '--',
                         'node', path.join(here, 'mutate', 'hasty.mjs'));

    assert.deepEqual([hasty.status, JSON.parse(hasty.stdout || '{"runs":[]}').runs.map((r) => r.verdict)],
                     [0, ['caught']], hasty.stderr);
    for (const [target, said] of [['css:#[', /css:#\[ isn't one the page can read: .*not a valid selector/],
                                  ['text:/Total/', /didn't both find text:\/Total\/ \(a regex matches all/]])
    {
        const run = mutate('--target', target, '--kinds', 'hide', '--', 'node', path.join(here, 'mutate', 'good.mjs'));

        assert.match(`${run.status} ${run.stderr}`, new RegExp(`^2 [^]*${said.source}`), target);
    }
});

test('film says where the loop starts, and gif cuts there',
     { skip: why || (!has('ffmpeg') && 'no ffmpeg') }, async () =>
{
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-test-'));
    const plain = await browser.newPage();

    try
    {
        assert.throws(() => film(plain), /not being recorded/);

        const context = await browser.newContext({
            viewport: { width: 160, height: 120 },
            recordVideo: { dir, size: { width: 160, height: 120 } },
        });
        const page = await context.newPage();
        const t0 = performance.now();
        const reel = film(page);
        const t1 = performance.now();

        /* Red for the part to cut, blue from the start of the loop. And
           something moving in the corner: Playwright writes a frame only
           when the page repaints, so a page that holds still leaves
           nothing after the cut. */
        await page.goto(PAGE);
        await page.evaluate(() =>
        {
            const tick = document.body.appendChild(document.createElement('i'));
            const on = () => { tick.textContent = performance.now(); requestAnimationFrame(on); };

            on();
            document.body.style.background = '#ff0000';
        });
        await page.waitForTimeout(1500);
        await page.evaluate(() => { document.body.style.background = '#0000ff'; });
        await page.waitForTimeout(100);
        const t2 = performance.now();

        reel.start();

        const t3 = performance.now();

        await page.waitForTimeout(1500);

        /* Seconds from film() to start(), not milliseconds, and not from
           anything else. */
        assert.ok(reel.from >= (t2 - t1) / 1000 && reel.from <= (t3 - t0) / 1000,
                  `from ${reel.from}`);

        const video = await reel.end();
        const first = async (name, from) =>
        {
            const out = await gif(video, path.join(dir, name),
                                  { width: 160, fps: 10, from });
            const px = execFileSync('convert', [`${out}[0]`, '-format',
                                                '%[fx:int(255*p{80,60}.r)],%[fx:int(255*p{80,60}.b)]',
                                                'info:']).toString();
            const [r, b] = px.split(',').map(Number);

            return r > 200 && b < 60 ? 'red' : r < 60 && b > 200 ? 'blue' : px;
        };

        /* Uncut, it starts before the loop; cut, at it. */
        assert.notEqual(await first('all.gif', 0), 'blue');
        assert.equal(await first('loop.gif', reel.from), 'blue');
    }
    finally
    {
        await plain.close();
        await fs.rm(dir, { recursive: true, force: true });
    }
});

/* A page with one of each thing frames() has to stand still: a CSS
   transition, a timer, Date, and Math.random. */
const BUSY = `<body style="margin:0">
<div id=box style="width:20px;height:20px;background:#f00;
                   transition:transform 1s linear"></div>
<p id=text></p>
<script>
setInterval(() => { text.textContent = Date.now() + ' ' + Math.random(); }, 100);
</script>
</body>`;

const record = async (dir) =>
{
    const context = await browser.newContext({ viewport: { width: 200, height: 100 } });
    const page = await context.newPage();

    try
    {
        const rec = await frames(page, { fps: 10, dir });

        await page.setContent(BUSY);
        await rec.run(200);
        rec.start();
        await rec.hold(300);
        await page.evaluate(() => { box.style.transform = 'translateX(150px)'; });
        await rec.hold(500);
        await rec.move(100, 50, 300);

        return { ...(await rec.end()),
                 text: await page.locator('#text').textContent() };
    }
    finally
    {
        await context.close();
    }
};

test('frames: the same frames each run, a frame per step of page time',
     { skip: why || (!has('ffmpeg') && 'no ffmpeg') }, async () =>
{
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-test-'));
    const px = (file, y) => execFileSync('convert', [file, '-crop', `200x1+0+${y}`,
                                                     'txt:-']).toString();

    try
    {
        const a = await record(path.join(dir, 'a'));
        const b = await record(path.join(dir, 'b'));

        /* 300 + 500 + 300 ms at 10 fps; Date is the epoch and 1.3s. */
        assert.equal(a.count, 11);
        assert.equal(b.count, 11);
        assert.equal(a.text, b.text);
        assert.match(a.text, /^1767225601300 /);

        for (let i = 0; i < a.count; i++)
        {
            const name = `${String(i).padStart(5, '0')}.png`;
            /* compare says how many on stderr, and exits 1 for any. */
            const diff = spawnSync('compare', [
                '-metric', 'AE', '-fuzz', '1%',
                path.join(a.dir, name), path.join(b.dir, name), 'null:',
            ]).stderr.toString();

            assert.equal(Number(diff.split(' ')[0]), 0, `${name}: ${diff}`);
        }

        /* The transition runs on page time: 150px a second is 15 a frame. */
        const left = (i) =>
        {
            const row = px(path.join(a.dir, `${String(i).padStart(5, '0')}.png`), 10);
            const red = row.split('\n').filter((l) => /#FF0000/i.test(l));

            return Number(red[0]?.split(',')[0]);
        };

        assert.equal(left(6) - left(4), 30);

        /* And the gif has a frame for each, no more, no fewer. */
        const out = await gif(a.dir, path.join(dir, 'a.gif'), { fps: 10, width: 200 });

        assert.equal(execFileSync('identify', [out]).toString().trim()
                         .split('\n').length, 11);
    }
    finally
    {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

/* What an --a11y session needs, as test/api.py asks it. */
const atspi = () =>
{
    const launcher = ['/usr/libexec', '/usr/lib/at-spi2-core', '/usr/lib/at-spi2']
        .some((d) => spawnSync('test', ['-x', `${d}/at-spi-bus-launcher`]).status === 0);
    const gir = spawnSync('python3', ['-c',
        'import gi; gi.require_version("Atspi", "2.0")']).status === 0;

    return launcher && gir ? false : 'no at-spi (at-spi2-core, gir1.2-atspi-2.0)';
};

test('Chromium on an --a11y session: its tree, a click by name or by its action, a node waited for, contrast, behind a modal too, a page\'s text all in a field, a line and a run at a time, text fading or held still, the page\'s own Tab order, live regions, no page, a big page, a crashed tab',
     { skip: why || atspi() }, () =>
{
    const here = path.dirname(new URL(import.meta.url).pathname);
    const shotbox = path.join(here, '..', 'bin', 'shotbox');

    const out = execFileSync(shotbox, [
        'run', '--a11y', '--',
        'node', path.join(here, 'a11y_browser.mjs'), shotbox,
    ], { encoding: 'utf8' });
    const { tree, clicked, pressed, picked, below, contrast, ignored, behind, field, typedLint, typedTree, runs, fading, walk, around, long, further, nearest, ends, said, hint, whole, crash, replays } = JSON.parse(out);

    assert.match(tree, /button "Save"/);
    /* Scrolled out of view: not showing, but still in a page's tree. */
    assert.match(tree, /button "Below"/);
    assert.deepEqual(clicked, ['yes', 'yes']);
    assert.match(pressed, /^(push )?button "Send" \[focusable\], by its action "press"\n$/);
    assert.equal(picked[0], 1);
    assert.match(picked[1], /^combo box "Pick" .*, by its action "open"\n$/);
    assert.match(picked[2], /^menu item "Beta" .*, by its action "select"\n$/);
    assert.match(picked[3], /^check box "Agree" .*, by its action "check"\n$/);
    assert.match(picked[4], /^check box "Remember" /);
    assert.match(picked[5], /^entry "Email" /);
    assert.deepEqual(picked[6], ['Beta', true, true, 'email']);
    assert.match(below, /after 0\.5s: (push )?button "Below" \[focusable\] matches, but isn't showing$/m);
    assert.match(contrast, /^\S.*paragraph\[\d+\]\/static\[0\]: text 2\.8[45]:1, #999999 on #ffffff.*  <- p "Faint words" in div#intro$/m);
    /* Large text, 18pt or 14pt bold, passes at 3.45:1. */
    assert.equal(contrast.trim().split('\n').length, 1);
    assert.deepEqual(ignored, { status: 0, out: '' });
    assert.deepEqual(behind['a11y-modal'].problems, []);
    assert.deepEqual(behind['a11y-modal'].behind.map((n) => [n.name, n.behind, n.dom, n.text]),
                     [['Faint words', 'text behind a modal dialog "Settings"', { tag: 'p' },
                       'Faint words']]);
    assert.deepEqual(behind['a11y-unshown'].behind, []);
    assert.deepEqual(behind['a11y-unshown'].problems.map((n) => n.name), ['Faint words']);
    /* Wrapped, a line each; and not by the emoji's colors. */
    const page = runs.problems.filter((n) => n.path.includes('/document web['));

    assert.ok(page.filter((n) => n.dom?.tag === 'a').length >= 2, JSON.stringify(page));
    assert.deepEqual(page.map((n) => [n.text, n.problem.match(/#\w+/)[0]]).sort(),
                     [...page.filter((n) => n.dom?.tag === 'a').map((n) => [n.text, '#cccccc']),
                      ['Faint', '#bbbbbb'], ['emoji words', '#bbbbbb']].sort());
    assert.equal(field.status, 0);
    assert.match(field.out, /^\S.*document web\[\d+\]: text not measured: none of the page's text was  <- "a11y-typed"$/m);
    /* A field with no name is said by where it is, never by what's typed in it. */
    assert.equal(typedLint.status, 1);
    assert.match(typedLint.out, /^\S.*\/entry\[\d+\]: entry with no name  <- input$/m);
    /* From its saved tree, outside the session, the same; and ignored by
       where it is in the page. */
    const saved = path.join(mkdtempSync(path.join(os.tmpdir(), 'shotbox-test-')), 'tree.json');

    writeFileSync(saved, typedTree);
    const fromFile = (...args) => spawnSync(shotbox, ['a11y', 'lint', '--from', saved, ...args],
                                            { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.deepEqual([fromFile().status, fromFile().stdout], [typedLint.status, typedLint.out]);
    assert.deepEqual([fromFile('--ignore', '<- input$').status, fromFile('--ignore', '<- input$').stdout],
                     [0, '']);
    /* Each said once, in its list, as this, in every run. */
    const verdicts = (got, name) => ['problems', 'passes', 'notes'].flatMap((list) => got[list]
        .filter((n) => n.name === name).map((n) => [list, n.problem ?? n.contrast ?? n.note]));
    const [held] = fading['a11y-still'];
    const r = '\\d+\\.\\d\\d';
    const at = '#[0-9a-f]{6} on #ffffff \\(at least 4\\.5\\)';

    for (const [name, list, fades, still] of [
        ['Fading fails', 'problems', `text ${r}:1 at best, changing from ${r}:1, ${at}`,
         'text 1\\.6\\d:1, #c8c8c8'],
        ['Fading passes', 'passes', `text passes at ${r}:1 at worst, changing to ${r}:1, ${at}`,
         'text passes at 7\\.\\d\\d:1, #595959'],
        ['Fading words', 'notes', `text changing: ${r}:1 to ${r}:1 \\(at least 4\\.5\\)`,
         'text 2\\.6\\d:1, #a0a0a0'],
        ['Blinking words', 'notes', 'text changing: 2\\.6\\d:1 to 1[56]\\.\\d\\d:1',
         'text 2\\.6\\d:1, #a0a0a0'],
        ['Flashing words', 'notes', 'text changing: 1\\.6\\d:1 to 21\\.00:1',
         'text 1\\.6\\d:1, #c8c8c8'],
    ])
    {
        for (const run of fading['a11y-fading'])
        {
            const [[got, what], ...more] = verdicts(run, name);

            assert.deepEqual([got, more], [list, []], name);
            assert.match(what, new RegExp(`^${fades}`), name);
        }
        assert.match(verdicts(held, name).map((s) => s[1]).join('\n'), new RegExp(`^${still}`),
                     name);
    }
    /* A caret blinks only in what's being edited, which isn't measured. */
    assert.deepEqual(fading['a11y-fading'].map((run) => verdicts(run, 'Typed words')),
                     Array(10).fill(verdicts(held, 'Typed words')));
    const [fade] = fading['a11y-fading'][0].notes.filter((n) => n.name === 'Fading words');

    assert.ok(fade.range[0] < 4.5 && fade.range[1] >= 4.5, JSON.stringify(fade.range));
    assert.match(fade.why, /^Its contrast changed over 6 pictures 0\.37 s apart/);
    assert.deepEqual([walk.end, walk.focus.map((n) => n.name), walk.unreached.map((n) => n.name)],
                     ['cycle', ['Notes', 'Two', 'One'], ['Off']]);
    assert.ok(around.unreached.some((n) => n.name === 'Off'), JSON.stringify(around.unreached));
    assert.match(long.text, /^….+Drawn.+…$/);
    assert.equal(long.text.length, 82);
    assert.match(further, /: paragraph "", its text "Further down", matches, but isn't showing$/m);
    assert.match(nearest, /The nearest: "….*ipsum\. Drawn Lorem/);
    assert.deepEqual(ends, { editor: ['escaped', 'escaped'], empty: ['cycle'],
                             allneg: ['trap'], trapdoc: ['trap'] });
    assert.equal(said, 'polite: Saved to notes\nassertive: Connection lost\n' +
                       'polite: Done\n');
    assert.match(hint, /"a11y-unread.*": no page in the browser's accessible tree \(a crashed tab, .*--force-renderer-accessibility/);
    assert.match(whole, /button "b2999"/);
    assert.equal(crash.status, 0, crash.err);
    assert.match(crash.err, /"a11y-crashed.*": no page in the browser's accessible tree \(a crashed tab/);
    assert.match(crash.out, /button "Save"/);
    /* contrast --from what --save wrote, outside the session, says what
       the live run did; nothing saved but its pictures has what's typed
       in a field (a contenteditable's text is its nodes' names, in any
       tree). */
    assert.deepEqual(Object.keys(replays).sort(),
                     ['a11y-fading', 'a11y-modal', 'a11y-still', 'a11y-unshown', 'faint', 'typed']);
    for (const [key, { live, from, typed }] of Object.entries(replays))
    {
        assert.ok(live.out, `${key}: ${live.err}`);
        assert.deepEqual(from, live, key);
        assert.ok(!typed || ['a11y-fading', 'a11y-still'].includes(key), key);
    }
});

test('Firefox on an --a11y session: contrast by the runs of a node\'s own text',
     { skip: (spawnSync('sh', ['-c', 'command -v firefox']).status && 'no Firefox') || atspi() },
     async () =>
{
    const shotbox = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'bin',
                              'shotbox');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-test-'));
    /* Firefox keeps text in what it's in, as runs between the objects in
       it and the emoji, drawn in their own colors, a line each: each
       measured where it is, not by its node's whole box, nor a canvas's
       fallback text; and a line break, a soft hyphen or a zero-width
       space doesn't make a line of its own. */
    const faint = 'style="color: #bbb"';

    await fs.writeFile(path.join(dir, 'page.html'), `<title>a11y-firefox</title>
        <div id="intro"><p style="color: #999">Faint words</p></div>
        <p id="around" ${faint}>Faint around <a href="#" style="color: #000">a dark link</a> in
          here.</p>
        <p id="span" ${faint}>Faint <span style="color: #000">dark span</span> faint again.</p>
        <p id="box" ${faint}>Faint by a ticked box <input type="checkbox" checked
          aria-label="tick"></p>
        <p id="slider" ${faint}><input type="range" aria-label="level"> faint by a slider</p>
        <ul><li id="item" ${faint}>Faint item</li></ul>
        <table><tr><td id="cell" ${faint}>Faint cell</td></tr></table>
        <canvas width="200" height="30">Canvas words</canvas>
        <p id="br" ${faint}>Faint first line<br>faint second line</p>
        <p id="emoji" ${faint}>Faint \u{1F600}\u{1F600} emoji words</p>
        <p id="dark" style="width: 300px">Dark words dark words dark <a id="wrap" href="#"
          style="color: #ccc">a faint link that wraps across lines</a> dark words.</p>
        <p id="shy" style="color: #bbb; width: 120px">Extra&shy;ordinarily&shy;long&#8203;zero
          &#8203;width&#8203;spaced</p>
        <span ${faint}>Faint body words</span> <b style="color: #000">Dark bold words</b>`);
    try
    {
        /* Straight after it's in the tree: Firefox says where a node is
           a moment after. */
        const got = spawnSync(shotbox, ['run', '--a11y', '--', 'sh', '-c', `
            mkdir "$1/profile"
            firefox --kiosk --new-instance --profile "$1/profile" --width 1280 --height 900 \
              "file://$1/page.html" 2>/dev/null &
            "$0" wait node '^Faint words$' --window 'a11y-firefox.*' --timeout 60 >/dev/null
            "$0" a11y contrast --json --passes --window 'a11y-firefox.*' --save "$1/saved"
            kill $!`, shotbox, dir],
                              { encoding: 'utf8' });

        assert.ok(got.stdout.trim(), `contrast said nothing (status ${got.status}): ${got.stderr}`);
        const out = JSON.parse(got.stdout);
        /* What's said of each element by its id (or the nearest's), in a
           list, the page's own text by none. */
        const said = {};

        for (const list of ['problems', 'passes'])
        {
            for (const n of out[list].filter((m) => m.path.includes('/document web[')))
            {
                (said[n.dom?.id ?? n.dom?.in?.id ?? ''] ??= []).push([list, n.text,
                                                                      n.problem ?? n.contrast]);
            }
        }
        const texts = (id) => said[id]?.map(([list, text]) => [list, text]).sort();

        assert.deepEqual(Object.fromEntries(['intro', 'around', 'span', 'box', 'slider', 'item',
                                             'cell', 'br', 'emoji', ''].map((id) => [id, texts(id)])),
                         {
                             intro: [['problems', 'Faint words']],
                             around: [['passes', 'a dark link'], ['problems', 'Faint around'],
                                      ['problems', 'in here.']],
                             span: [['passes', 'dark span'], ['problems', 'Faint'],
                                    ['problems', 'faint again.']],
                             box: [['problems', 'Faint by a ticked box']],
                             slider: [['problems', 'faint by a slider']],
                             item: [['problems', 'Faint item']],
                             cell: [['problems', 'Faint cell']],
                             br: [['problems', 'Faint first line'],
                                  ['problems', 'faint second line']],
                             emoji: [['problems', 'Faint'], ['problems', 'emoji words']],
                             '': [['passes', 'Dark bold words'], ['problems', 'Faint body words']],
                         });
        /* Wrapped, a line each, all of it faint, and none of what's round
           it. */
        assert.ok(said.wrap.length >= 2 && said.shy.length >= 2, JSON.stringify(said));
        assert.ok(said.dark.every(([list]) => list === 'passes'), JSON.stringify(said.dark));
        /* Antialiasing differs a little from one Firefox build to the
           next: near the text's own color, not its dark neighbors'. */
        for (const [id, look] of [['intro', /^text 2\.[7-9]\d:1, #9[0-9a-f]{5} on #ffffff/],
                                  ['wrap', /^text 1\.[56]\d:1, #c[0-9a-f]{5} on #ffffff/],
                                  ...['around', 'span', 'box', 'slider', 'item', 'cell', 'br',
                                      'emoji', 'shy', '']
                                      .map((i) => [i, /^text 1\.[89]\d:1, #b[0-9a-f]{5} on #ffffff/])])
        {
            for (const [list, text, what] of said[id].filter(([l]) => l === 'problems'))
            {
                assert.match(what, look, `${id} ${list} ${text}`);
            }
        }
        /* From what it saved, outside the session, the same. */
        const from = spawnSync(shotbox, ['a11y', 'contrast', '--json', '--passes', '--from',
                                         path.join(dir, 'saved')],
                               { encoding: 'utf8', env: { PATH: process.env.PATH } });

        assert.equal(from.stdout, got.stdout, from.stderr);
        assert.equal(from.status, 0, from.stderr);
    }
    finally
    {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('Firefox on an --a11y session: a check box inside its <label> clicked by its name, by the pointer and by its action',
     { skip: (spawnSync('sh', ['-c', 'command -v firefox']).status && 'no Firefox') || atspi() },
     async () =>
{
    const shotbox = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'bin',
                              'shotbox');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-test-'));

    /* Firefox has the label, named as the check box is, round it. */
    await fs.writeFile(path.join(dir, 'page.html'), `<title>a11y-label</title>
        <label><input type="checkbox">Agree</label>
        <label><input type="checkbox">Subscribe</label>`);
    try
    {
        const got = spawnSync(shotbox, ['run', '--a11y', '--', 'sh', '-c', `
            mkdir "$1/profile"
            firefox --kiosk --new-instance --profile "$1/profile" --width 800 --height 600 \
              "file://$1/page.html" 2>/dev/null &
            "$0" a11y click Agree --window 'a11y-label.*' --timeout 60 &&
              "$0" a11y click Subscribe --action check --window 'a11y-label.*' &&
              "$0" a11y tree --window 'a11y-label.*'
            st=$?; kill $!; exit $st`, shotbox, dir], { encoding: 'utf8' });

        assert.equal(got.status, 0, got.stderr);
        const [agree, subscribe] = got.stdout.split('\n');

        assert.match(agree, /^check box "Agree" /);
        assert.match(subscribe, /^check box "Subscribe" .*, by its action "check"$/);
        for (const name of ['Agree', 'Subscribe'])
        {
            assert.match(got.stdout, new RegExp(`^ +check box "${name}" \\[.*\\bchecked\\]$`, 'm'));
        }
    }
    finally
    {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

/* Chromium names one itself, and Firefox says the first thing asked about has
   no size. */
const BROWSERS = [
    ['Chromium', why, `"${chromium?.executablePath()}" --no-sandbox --no-first-run --user-data-dir="$1/profile" --app=`],
    ['Firefox', spawnSync('sh', ['-c', 'command -v firefox']).status && 'no Firefox',
     'firefox --kiosk --new-instance --profile "$1/profile" '],
];
for (const [name, no, start] of BROWSERS)
{
    test(`${name} on an --a11y session: lint finds a picture with no alt, and lets one with it be`,
         { skip: no || atspi() }, async () =>
    {
        const shotbox = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'bin', 'shotbox');
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-test-'));
        const src = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22200%22 height=%22200%22/%3E';

        await fs.writeFile(path.join(dir, 'page.html'), `<title>a11y-alt</title><h1>Pictures</h1>
            <img id="none" src="${src}"><img alt="A cat" src="${src}">`);
        try
        {
            const got = spawnSync(shotbox, ['run', '--a11y', '--', 'sh', '-c', `
                mkdir "$1/profile"
                ${start}"file://$1/page.html" >/dev/null 2>&1 &
                "$0" wait node '^A cat$' --window 'a11y-alt.*' --timeout 60 >/dev/null
                "$0" a11y lint --window 'a11y-alt.*'
                st=$?
                "$0" a11y tree --json --window 'a11y-alt.*' > "$1/tree.json"
                "$0" a11y diff "$1/tree.json" --window 'a11y-alt.*' >&2
                [ $? -lt 2 ] && echo compared >&2
                kill $!; exit $st`, shotbox, dir], { encoding: 'utf8' });

            assert.match(got.stdout, /^\S.*\/image\[\d+\]: image with no name .*  <- img#none\n$/, got.stderr);
            assert.equal(got.status, 1);
            /* Nor does it change between a saved tree and the live one. */
            assert.match(got.stderr, /^compared$/m);
            assert.doesNotMatch(got.stderr, /image/);
            const from = spawnSync(shotbox, ['a11y', 'lint', '--from', path.join(dir, 'tree.json')], { encoding: 'utf8' });

            assert.deepEqual([from.status, from.stdout], [1, got.stdout]);
        }
        finally
        {
            await fs.rm(dir, { recursive: true, force: true });
        }
    });
}

/* A new profile for Firefox, whose Mozilla builds open their Terms of Use over
   the page in one, which leaves it out of the tree. */
const profile = async (dir) =>
{
    await fs.mkdir(path.join(dir, 'profile'));
    await fs.writeFile(path.join(dir, 'profile', 'user.js'), ['termsofuse.bypassNotification', 'datareporting.policy.dataSubmissionPolicyBypassNotification']
        .map((name) => `user_pref("${name}", true);\n`).join(''));
};

/* Playwright's Firefox marks the page's button focused as Tab comes into it, but
   leaves its toolbar's marked too, and the keys there; and from the page into an
   iframe, only the mark. Only it does, so nothing is said to be skipped where it
   isn't installed. */
if (fox)
    test('Playwright\'s Firefox on an --a11y session: check walks from the toolbar into the page, and through its iframes', { skip: atspi() }, async () =>
    {
        const shotbox = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'bin', 'shotbox');
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-test-'));

        await profile(dir);
        await fs.writeFile(path.join(dir, 'page.html'), `<!doctype html><title>a11y-three</title>
            <style>button:focus { outline: 3px solid #06c } #none:focus { outline: none }</style>
            <button>First</button> <button id="none">Second</button>
            <iframe srcdoc="<button>One</button>"></iframe>
            <iframe srcdoc="<style>button:focus { outline: none }</style><button>Two</button>"></iframe> <button>Third</button>`);
        try
        {
            const got = spawnSync(shotbox, ['run', '--a11y', '--', 'sh', '-c', `
                "$2" --new-instance --profile "$1/profile" "file://$1/page.html" >/dev/null 2>&1 &
                "$0" wait node '^Third$' --window 'a11y-three.*' --timeout 60 >/dev/null &&
                "$0" focus 'a11y-three.*' && "$0" key ctrl+l &&
                "$0" wait node Search --window 'a11y-three.*' --state focused >/dev/null &&
                "$0" check --window 'a11y-three.*' --skip name --json
                st=$?; kill $!; exit $st`, shotbox, dir, fox], { encoding: 'utf8' });

            assert.equal(got.status, 1, got.stderr);
            const { problems, unchecked } = JSON.parse(got.stdout);
            /* The address bar's suggestions are over some of the page's text. */
            assert.deepEqual([problems.filter((n) => n.check === 'focus').map((n) => [n.name, n.problem.split(':')[0]]), unchecked], [[['Second', 'focus not shown'], ['Two', 'focus not shown']], {}]);
        }
        finally
        {
            await fs.rm(dir, { recursive: true, force: true });
        }
    });

/* What moves between being read and pictured, which no timer hits each time, is
   moved as the picture is asked for, by a key: one for each thing to happen. */
const EDGES = ['--edges', '3'];
const AS_IT_IS = { still: 'fails', dark: 'passes', faint: 'fails', field: 'passes' };
const LOOKS = [
    /* what, each look's keys (as it begins/as its picture's asked for/as it ends),
       how many looks there are, and what's said otherwise than of a still page */
    ['nothing moves', ['//'], 1, {}],
    ['all that can move does once', ['/MOVES/', '//'], 2, {}],
    ['some move each time, and a still one that fails turns black', ['/def/', 'b/def/'], 2, { dark: 'moved', field: 'moved' }],
    ['of what moved, one is gone by the second look and a failing one moves away in it, and a still one that fails is gone', ['/df/', 'gh/F/'], 2, { dark: 'moved' }],
    ['the window is gone by the second look', ['/de/', 'gone//'], 2, { dark: 'moved once', field: 'moved once' }],
    ['a slow look', ['/d/'], 1, { dark: 'moved once' }, { how: 'SLOW = 0' }],
    ['no time before the watchdog', ['/df/'], 1, { dark: 'moved once' }, { how: 'ENDS = 0' }],
    ['one moves, and the program hangs', ['/d/STOP'], 1, { dark: 'fails' }],
    ['a field moves, with no edges asked for till --from', ['/e/'], 1, { field: 'moved once' }, { from: EDGES }],
    /* As Firefox does now and then. */
    ['a page\'s field is placed only once it\'s asked again', ['//'], 1, {}, { web: true, how: `place = (lambda place, asked: lambda at, n, *more: None
        if n.name == "field words" and not asked and not asked.append(1) else place(at, n, *more))(a11y.place, [])` }],
];
/* In a page: a text wraps anew, one is replaced by one like it, a sliver of one is
   left where it was, and a list steps by a row, a failing one where a black one was.
   Of what's replaced, Chromium says it's nowhere, and Firefox nothing. */
const PAGE_MOVES = 'defwxsm', PAGE_REPLACED = { again: /^(fails|fails,moved)$/ };
const PAGE_IS = { wrap: 'fails', again: 'fails', sliver: 'passes', upper: 'passes', lower: 'fails', last: 'passes' };
const GTK3 = `
import gi, os
gi.require_version("Gdk", "3.0")
gi.require_version("Gtk", "3.0")
from gi.repository import Gdk, Gtk
w = Gtk.Window(title="a11y-moves gtk")
w.set_default_size(600, 500)
css = Gtk.CssProvider()
css.load_from_data(b"window { background: #fff } label { color: #000 } .faint { color: #ccc } entry { background: #fff; border: 2px solid #000; border-radius: 0; box-shadow: none }")
Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(), css, 900)
f, at = Gtk.Fixed(), {"still": 20, "dark": 80, "faint": 300, "field": 420}
all = {id: Gtk.Entry(can_focus=False) if id == "field" else Gtk.Label(label=f"{id} words") for id in at}
all["field"].get_accessible().set_name("field words")
all["still"].get_style_context().add_class("faint")
all["faint"].get_style_context().add_class("faint")
def down(id, by):
    f.move(all[id], 20, f.child_get_property(all[id], "y") + by)
def reset():
    for id, y in at.items():
        f.move(all[id], 20, y)
        all[id].show()
    all["still"].get_style_context().add_class("faint")
does = {"r": reset, "d": lambda: down("dark", 40), "f": lambda: down("faint", 1), "F": lambda: down("faint", 40), "e": lambda: down("field", 40),
        "b": lambda: all["still"].get_style_context().remove_class("faint"), "g": all["still"].hide, "h": all["dark"].hide}
for id, y in at.items():
    f.put(all[id], 20, y)
w.add(f)
w.connect("key-press-event", lambda _, e: does.get(chr(e.keyval), lambda: None)())
w.show_all()
Gtk.main()
`;
for (const [name, no, start, is, moves, replaced] of [
    ...BROWSERS.map(([n, no, s]) => [n, no, `${s}"file://$1/page.html"`, { ...AS_IT_IS, ...PAGE_IS }, PAGE_MOVES, PAGE_REPLACED]),
    ['GTK 3', false, 'python3 "$1/app.py"', AS_IT_IS, 'def', {}],
])
    test(`${name} on an --a11y session: contrast looks again at what moved before its picture, and hides nothing it measured`,
         { skip: no || atspi() }, async (t) =>
    {
        const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
        const shotbox = path.join(root, 'bin', 'shotbox');
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-test-')), its = LOOKS.filter(([, , , , o]) => !o?.web || is.wrap);

        await profile(dir);
        await fs.writeFile(path.join(dir, 'app.py'), GTK3);
        await fs.writeFile(path.join(dir, 'page.html'), `<!doctype html><title>a11y-moves</title>
            <style>body { margin: 0; background: #fff } main * { position: absolute; left: 20px; margin: 0; font: 16px/20px sans-serif }</style><main></main>
            <script>
            const main = document.querySelector('main'), $ = (id) => document.getElementById(id);
            const p = (id, top, style = '') => '<p id="' + id + '" style="top:' + top + 'px;' + style + '">' + (id === 'wrap' ? 'wrap words '.repeat(6) : id + ' words') + '</p>';
            const faint = 'color:#ccc';
            const reset = () => { main.innerHTML = p('still', 20, faint) + p('dark', 80) + p('wrap', 160, faint + ';width:200px') + p('again', 100, faint + ';left:300px') + p('faint', 300, faint)
                + p('sliver', 380) + '<input id="field" aria-label="field words" style="top:420px;border:2px solid #000;width:200px;height:26px">' + p('upper', 540) + p('lower', 580, faint) + p('last', 620); };
            const down = (id, by) => { const s = $(id).style; s.top = parseInt(s.top) + by + 'px'; };
            const does = { r: reset, d: () => down('dark', 40), f: () => down('faint', 1), F: () => down('faint', 40), e: () => down('field', 40), b: () => { $('still').style.color = '#000'; },
                           g: () => $('still').remove(), h: () => $('dark').remove(), w: () => { $('wrap').style.width = '110px'; }, s: () => down('sliver', 15),
                           x: () => { $('again').remove(); main.insertAdjacentHTML('beforeend', p('again', 140, faint + ';left:300px')); }, m: () => ['upper', 'lower', 'last'].forEach((id) => down(id, -40)) };
            addEventListener('keydown', (e) => does[e.key]?.());
            reset();
            </script>`);
        await fs.writeFile(path.join(dir, 'looks.py'), `
import contextlib, io, json, math, os, signal, sys, time
from shotbox import a11y
from shotbox.screen import Screen, SessionError
screen, window = Screen(), "a11y-moves.*"
backend, raised, slow = screen.backend, a11y.raise_window, getattr(a11y, "SLOW", None)
pixels, windows = backend.pixels, backend.windows
pid = a11y.tree(window, 30)[0]._top.get_process_id()
a11y.watchdog = lambda *_: None
def press(keys):
    if keys == "STOP":
        return os.kill(pid, signal.SIGSTOP)
    for k in keys:
        was = pixels(screen.env)
        screen.key(k)
        screen.until(f"{k} to change the page", lambda: pixels(screen.env) != was, 10)
def places():
    return [n.bounds for n in a11y.tree(window, bounds=True)]
def pictured(env):
    backend.pixels = pixels
    for k in keys[1]:
        was = places()
        press(k)
        screen.until(f"the tree to say {k} moved something", lambda: places() != was, 10)
    backend.windows = ended
    return pixels(env)
def ended(env):
    backend.windows = windows
    press(keys[2])
    return windows(env)
def look(s, w):
    global looks, keys
    keys = at[looks].split("/")
    looks += 1
    if keys[0] == "gone":
        raise SessionError("no window")
    raised(s, w)
    press(keys[0])
    time.sleep(0.5 * bool(keys[0]))   # Chromium says so a moment after
    backend.pixels = pictured
a11y.raise_window = look
screen.focus_window(window)
got = []
for i, (at, how, args) in enumerate(json.loads(sys.argv[2])):
    screen.key("r")
    a11y.tree(window, 30)   # one that hung answers a while after it goes on
    time.sleep(1)
    looks, a11y.SLOW, a11y.ENDS = 0, slow, math.inf
    exec(f"a11y.{how}" if how else "")
    out = io.StringIO()
    try:
        with contextlib.redirect_stdout(out):
            a11y.main(["contrast", "--passes", "--json", "--timeout", "2", "--window", window, "--save", f"{sys.argv[1]}/{i}", *args])
    finally:
        os.kill(pid, signal.SIGCONT)
        backend.pixels, backend.windows = pixels, windows
    got.append([looks, json.loads(out.getvalue())])
print(json.dumps(got))
`);
        try
        {
            const got = spawnSync(shotbox, ['run', '--a11y', '--env', `PYTHONPATH=${root}`, '--', 'sh', '-c', `
                ${start} >/dev/null 2>&1 &
                "$0" wait node '^faint words$' --window 'a11y-moves.*' --timeout 60 >/dev/null
                python3 "$1/looks.py" "$1" "$2"
                st=$?; kill $!; exit $st`, shotbox, dir, JSON.stringify(its.map(([, at, , , o]) => [at.map((k) => k.replace('MOVES', moves)), o?.how ?? '', o?.from ? [] : EDGES]))], { encoding: 'utf8' });

            assert.equal(got.status, 0, got.stderr);
            const ran = JSON.parse(got.stdout);
            for (const [i, [what, [first], looks, moved, o]] of its.entries())
                await t.test(what, () =>
                {
                    const [looked, live] = ran[i];
                    const from = (...args) => spawnSync(shotbox, ['a11y', 'contrast', '--passes', '--from', path.join(dir, `${i}`), ...args, ...(o?.from ?? EDGES)], { encoding: 'utf8' });
                    const saved = JSON.parse(from('--json').stdout);
                    const said = (id) => [...new Set(Object.entries(o?.from ? saved : live).flatMap(([list, those]) => those.filter((n) => (n.text ?? n.name).split(' ').includes(id) || n.dom?.id === id)
                        .map((n) => ({ problems: 'fails', passes: 'passes', notes: /not looked at again$/.test(n.note) ? 'moved once' : /it moved while/.test(n.note) ? 'moved' : n.note })[list])))].join();

                    const but = first === '/MOVES/' ? replaced : moved;

                    assert.deepEqual(Object.fromEntries(Object.keys(is).map((id) => [id, but[id]?.test?.(said(id)) ? but[id] : said(id)])), { ...is, ...but }, JSON.stringify(live, null, 1));
                    assert.equal(looked, looks);
                    assert.equal(from().status, 1);
                    if (!o?.from)
                        assert.deepEqual(saved, live);
                });
        }
        finally
        {
            await fs.rm(dir, { recursive: true, force: true });
        }
    });

for (const [name, no, start] of BROWSERS)
{
    test(`${name} on an --a11y session: contrast that fails each time it's looked at is told, whatever moves`,
         { skip: no || atspi() }, async () =>
    {
        const shotbox = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'bin', 'shotbox');
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-test-'));

        await profile(dir);
        await fs.writeFile(path.join(dir, 'page.html'), `<!doctype html><title>a11y-restless</title>
            <style>body { background: #fff; color: #ccc; font: 16px/24px sans-serif } div { height: 60px }
            button, input { background: #fff; color: #ccc; border: 2px solid #ddd }
            @keyframes grow { to { padding-bottom: 12px } } @keyframes slide { to { transform: translateX(3px) } }
            .grow { animation: grow 1.3s infinite alternate linear } .slide { animation: slide 1.3s infinite alternate linear }</style>
            <div><button class="grow">Growing button</button></div><div><p class="grow">Growing words</p></div>
            <div><input class="grow" aria-label="Growing field"></div><p class="slide">Sliding words</p>`);
        try
        {
            const got = spawnSync(shotbox, ['run', '--a11y', '--', 'sh', '-c', `
                ${start}"file://$1/page.html" >/dev/null 2>&1 &
                "$0" wait node '^Growing button$' --window 'a11y-restless.*' --timeout 60 >/dev/null
                "$0" check --skip focus --edges 3 --json --window 'a11y-restless.*'
                st=$?; kill $!; exit $st`, shotbox, dir], { encoding: 'utf8' });

            assert.equal(got.status, 1, got.stderr);
            const { problems, notes } = JSON.parse(got.stdout);
            assert.deepEqual(problems.filter((n) => n.path.includes('/document web[')).map((n) => `${n.text ?? n.name}: ${n.problem.split(' ')[0]}`).sort(),
                ['Growing button: edge', 'Growing button: text', 'Growing field: edge', 'Growing words: text', 'Sliding words: text'], got.stdout);
            assert.deepEqual(notes.filter((n) => n.path.includes('/document web[')), []);
        }
        finally
        {
            await fs.rm(dir, { recursive: true, force: true });
        }
    });
}

test('a11y lint of a page whose browser hangs once its tree is read: not all checked, and it waits once',
     { skip: why || atspi() }, async () =>
{
    const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-test-'));

    await fs.writeFile(path.join(dir, 'page.html'), '<title>a11y-hung</title>' + Array.from({ length: 20 }, (_, i) =>
        `<img alt="Cat ${i}" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="20" height="20">`).join(''));
    await fs.writeFile(path.join(dir, 'hang.py'), `
import json, os, signal, time
from shotbox import a11y
nodes = a11y.tree("a11y-hung.*", 30)
pid = nodes[0]._top.get_process_id()
os.kill(pid, signal.SIGSTOP)
start = time.monotonic()
try:
    problems = a11y.lint(a11y.for_lint(a11y.atspi(), nodes))
finally:
    os.kill(pid, signal.SIGCONT)
print(json.dumps([sum(n.role == "image" for n in nodes), len(problems), pid in a11y.CUT, time.monotonic() - start]))
`);
    try
    {
        const got = spawnSync(path.join(root, 'bin/shotbox'), ['run', '--a11y', '--env', `PYTHONPATH=${root}`, '--', 'sh', '-c', `
            "$2" --no-sandbox --no-first-run --user-data-dir="$1/profile" --app="file://$1/page.html" >/dev/null 2>&1 &
            "$0" wait node '^Cat 19$' --window 'a11y-hung.*' --timeout 60 >/dev/null; python3 "$1/hang.py"
            st=$?; kill $!; exit $st`, path.join(root, 'bin/shotbox'), dir, chromium.executablePath()], { encoding: 'utf8' });

        assert.equal(got.status, 0, got.stderr);
        const [images, problems, noticed, took] = JSON.parse(got.stdout);

        assert.deepEqual([images, problems, noticed], [20, 0, true]);
        /* libatspi gives a program that just started 15 s; one wait a picture would be over a minute. */
        assert.ok(took < 45, `${took} s`);
    }
    finally
    {
        await fs.rm(dir, { recursive: true, force: true });
    }
});
