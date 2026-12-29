
/*
 * A flow file checked against its pictures. A check reads pictures' names
 * alone, so the pictures here are empty files.
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { builtinModules } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { parse, stringify } from 'yaml';

import { checkFlow } from '../node/flows.mjs';
import { check } from '../node/flows/check.mjs';
import { readFlow } from '../node/flows/model.mjs';
import { readShots } from '../node/flows/shots.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(root, 'node/flows-cli.mjs');

let tmp;

before(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'shotbox-flows-')); });
after(() => fs.rm(tmp, { recursive: true, force: true }));

const folder = async (files = {}) =>
{
    const dir = await fs.mkdtemp(path.join(tmp, 'd-'));
    for (const [name, body] of Object.entries(files))
    {
        await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true });
        await fs.writeFile(path.join(dir, name), body);
    }
    return dir;
};
const pngs = (...names) => Object.fromEntries(names.map((n) => [`${n}.png`, '']));

/* Two groups, six screens, clean. */
const SMALL = `title: Small
start:
  - {to: a, say: Open it}
groups:
  - id: first
    title: First
    screens:
      - id: a
        title: A
        go:
          - {to: b, say: Next}
          - {to: second, say: One of these}
      - id: b
        title: B
        go:
          - {to: a, say: Back}
  - id: second
    title: Second
    go:
      - {to: a, say: Home}
    screens:
      - id: c
        title: C
      - id: d
        title: D
      - id: e
        title: E
      - id: f
        title: F
`;
const SHOTS = ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => `${n}-390-light`);

/* `from' must be in SMALL, so that no row checks the clean flow. */
const edit = (from, to, text = SMALL) =>
{
    assert.ok(text.includes(from), from);
    return text.replace(from, to);
};
const place = (text, marker) =>
{
    const at = text.indexOf(marker);
    assert.ok(at >= 0, marker);
    const before = text.slice(0, at).split('\n');
    return `${before.length}:${before.at(-1).length + 1}`;
};

const run = async (text, files = pngs(...SHOTS), more = {}) =>
{
    const dir = await folder(files), file = path.join(await folder(), 'flow.yaml');
    await fs.writeFile(file, text);
    return { dir, file, ...await checkFlow(file, { shots: dir, ...more }) };
};
const codes = (list) => list.map((f) => f.code);

test('a clean flow has no finding, and is counted', async () =>
{
    const got = await run(SMALL);
    assert.deepEqual([got.errors, got.warnings], [[], []]);
    assert.equal(got.text, '6 screens, 4 arrows (0 inferred): 0 errors, 0 warnings');
    assert.equal(got.arrows, 4);
});

test('a group\'s arrows are its screens\' ways: they reach what they name', async () =>
{
    const got = await run(edit('{to: b, say: Next}', '{to: a, say: Again}', edit('{to: a, say: Home}', '{to: b, say: Home}')));
    assert.deepEqual(got.errors, [], got.text);
});

/* Each breaks one rule: the flow's text, the one finding's code, where it
   points (text there, or a picture's name) and words of its message. */
const ROWS = [
    ['an unknown key', edit('title: A', 'title: A\n        heading: A'), 'schema', 'heading', /unknown key `heading`/],
    ['a capture step, not yet part of the format', edit('say: Next', 'say: Next, do: click'), 'schema', 'do:', /unknown key `do`/],
    ['a missing key', edit('title: Small\n', ''), 'schema', 'start:', /needs `title`/],
    ['an id read as a number', edit('- id: c', '- id: 404'), 'schema', '404', /not the number 404/],
    ['an id with capitals', edit('- id: c', '- id: Cee'), 'schema', 'Cee', /an id of a-z/],
    ['a wrong type', edit('say: Next', 'say: Next, inferred: yes'), 'schema', 'yes', /true or false/],
    ['an empty value', edit('title: B', 'title:'), 'schema', '\n        go:\n          - {to: a, say: Back', /not empty/],
    ['no start', edit('start:\n  - {to: a, say: Open it}', 'start: []'), 'schema', '[]', /something in it/],
    ['a width nothing is expected at', edit('title: C', 'title: C\n        widths: [391]'), 'schema', '391', /not one of the expected widths/],
    ['YAML that does not parse', edit('title: Small', 'title: Small\ntitle: Again'), 'schema', 'title: Again', /unique/i],
    ['an alias', edit('title: Small', 'title: &t Small\nabout: *t'), 'schema', '*t', /aliases/],
    ['an id used twice', edit('- id: second', '- id: b'), 'duplicate-id', 'b\n    title: Second', /used twice/,
        { text: (t) => edit('{to: second,', '{to: c,', t).replace('      - id: c', '      - id: c\n        title: C\n      - id: g'), also: true }],
    ['a screen with its group\'s id', edit('- id: c', '- id: second'), 'duplicate-id', 'second\n        title: C', /used twice/, { also: ['unused-shot'] }],
    ['a screen whose one arrow is to itself', edit('{to: a, say: Back}', '{to: b, say: Again}'), 'dead-end', 'b\n        title: B', /no way out/],
    ['a screen its group\'s arrow leads back to', edit('{to: a, say: Home}', '{to: c, say: Again}'), 'dead-end', 'c\n        title: C', /c has no way out/],
    ['noShot on a screen with its picture', edit('title: C', 'title: C\n        noShot: not yet'), 'stale-no-shot', 'not yet', /c has a picture/],
    ['a blank end', edit('title: C', 'title: C\n        end: " "'), 'schema', '" "', /blank/],
    ['a blank noShot', edit('title: C', 'title: C\n        noShot: ""'), 'schema', '""', /blank/],
    ['a blank title', edit('title: C', 'title: ""'), 'schema', '""', /blank/],
    ['a blank say', edit('say: Next', 'say: " "'), 'schema', '" "', /blank/],
    ['a width twice', edit('title: C', 'title: C\n        widths: [390, 390]'), 'schema', '390]', /twice/],
    ['an expected width twice', edit('start:', 'pictures: {expect: {widths: [390, 390]}}\nstart:'), 'schema', '390]}', /twice/],
    ['a link in a title', edit('title: C', 'title: "See [[a]]"'), 'schema', '"See', /takes no \[\[links\]\]/],
    ['a link in a label', edit('say: Next', 'say: Next, short: "[[a]]"'), 'schema', '"[[a]]"', /takes no \[\[links\]\]/],
    ['a bad id is shown', edit('- id: c', '- id: C_1'), 'schema', 'C_1', /not "C_1"/],
    ['expect without the phone\'s theme', edit('start:', 'pictures: {expect: {themes: [dark]}}\nstart:'), 'schema', '[dark]', /phone picture's theme, light/],
    ['expect without the phone\'s width', edit('start:', 'pictures: {expect: {widths: [1280]}}\nstart:'), 'schema', '[1280]', /phone picture's width, 390/],
    ['nesting too deep to read', edit('title: Small', `title: ${'['.repeat(20000)}`), 'schema', null, /too deeply/],
    ['what the parser warns of', edit('title: Small', 'title: !new Small'), 'schema', '!new', /tag/i],
    ['a rename no file uses', edit('start:', 'sources: {built: {rename: {old: c}}}\nstart:'), 'unused-mapping', 'old:', /no file is named old/],
    ['a source nobody passes', edit('start:', 'sources: {mokup: {strip: m-}}\nstart:'), 'unused-mapping', 'mokup', /no --shots is labeled mokup/],
    ['an arrow into a screen marked unreached', edit('title: B\n', 'title: B\n        unreached: kept for later\n'), 'unreachable', 'kept', /b has `unreached`, and an arrow from a leads to it/],
    ['a group\'s arrow into an unreached screen', edit('title: C', 'title: C\n        unreached: spare'), 'unreachable', 'spare', /c has `unreached`/,
        { text: (t) => edit('{to: a, say: Home}', '{to: second, say: Home}', edit('{to: second, say: One of these}', '{to: d, say: One}', t)
            .replace('- {to: a, say: Back}', '- {to: a, say: Back}\n          - {to: e, say: E}\n          - {to: f, say: F}')) }],
    ['a blank unreached', edit('title: C', 'title: C\n        unreached: ""'), 'schema', '""', /blank/],
    ['a link to nothing in unreached', edit('title: C', 'title: C\n        unreached: "[[zz]]"'), 'unknown-target', '"[[zz]]"', /names zz/,
        { text: (t) => edit('- {to: second, say: One of these}', '- {to: d, say: One}', t).replace('- {to: a, say: Back}', '- {to: a, say: Back}\n          - {to: e, say: E}\n          - {to: f, say: F}') }],
    ['an arrow to nothing', edit('{to: b,', '{to: zz,'), 'unknown-target', 'zz', /names zz/, { also: ['unreachable'] }],
    ['a group\'s arrow to nothing', edit('{to: a, say: Home}', '{to: zz, say: Home}'), 'unknown-target', 'zz', /from second names zz/],
    ['a start at nothing', edit('say: Open it}', 'say: Open it}\n  - {to: zz, say: x}'), 'unknown-target', 'zz', /start names zz/],
    ['an overview of nothing', edit('groups:', 'overview: [first]\ngroups:'), 'unknown-target', 'first]', /no screen/],
    ['a link to nothing', edit('say: Back', 'say: "See [[zz]]"'), 'unknown-target', '"See', /\[\[link\]\] names zz/],
    ['a rename to nothing', edit('start:', 'sources:\n  mockup: {rename: {x: zz}}\nstart:'), 'unknown-target', 'zz', /renames x to zz/, { also: ['unused-mapping'] }],
    ['a source there is not', edit('title: C', 'title: C\n        source: mokup'), 'unknown-target', 'mokup', /no source mokup/],
    ['a screen nothing leads to', edit('- {to: second, say: One of these}', '- {to: c, say: One}'), 'unreachable', 'd\n        title: D', /reaches d/,
        { also: ['unreachable', 'unreachable'] }],
    ['a screen with no way out', edit('        go:\n          - {to: a, say: Back}\n', ''), 'dead-end', 'b\n        title: B', /no way out/],
    ['a way out and an end', edit('title: C', 'title: C\n        end: Done'), 'dead-end', 'c\n        title: C', /both/],
    ['a screen without a picture', SMALL, 'no-shot', 'c\n        title: C', /no picture named c/, { drop: 'c' }],
    ['a screen without one size', edit('start:', 'pictures: {expect: {themes: [light, dark]}}\nstart:'), 'missing-variant', 'f\n        title: F',
        /f at 390 px, dark/, { add: ['a', 'b', 'c', 'd', 'e'].map((n) => `${n}-390-dark`) }],
    ['a picture no screen uses', SMALL, 'unused-shot', 'g-390-light.png', /no screen uses g/, { add: ['g-390-light'] }],
    ['a picture at an excluded width', edit('start:', 'pictures: {expect: {widths: [390, 1280]}}\nstart:').replaceAll(/title: ([A-F])\n/g, 'title: $1\n        widths: [390]\n'),
        'unwanted-variant', 'a-1280-light.png', /not shown at 1280/, { add: ['a-1280-light'] }],
    ['a name that does not parse', SMALL, 'unknown-shot-name', 'a-dark.png', /the name is not/, { add: ['a-dark'] }],
    ['two screens with one picture', edit('title: C', 'title: C\n        shot: d'), 'shot-conflict', 'd\n      - id: d', /another screen's/,
        { drop: 'c' }],
    ['two files that are one picture', SMALL, 'shot-conflict', 'a-390-light.webp', /two pictures are a at 390/, { files: { 'a-390-light.webp': '' } }],
    ['a group with no screens', edit('groups:', 'groups:\n  - {id: none, title: None, screens: []}'), 'empty-group', '[]', /no screens/],
    ['a crowded diagram', edit('groups:', `groups:\n${Array.from({ length: 29 }, (_, n) => `  - {id: g${n}, title: G, screens: [{id: s${n}, title: S, end: x, noShot: x}]}`).join('\n')}`)
        .replace('say: Open it}', `say: Open it}\n${Array.from({ length: 29 }, (_, n) => `  - {to: s${n}, say: x}`).join('\n')}`),
    'dense', '- {id: g0', /over 30 boxes/],
];
const WARNS = ['unwanted-variant', 'dense', 'shot-doubt', 'unused-mapping'];

for (const [what, flow, code, marker, message, more = {}] of ROWS)
    test(`${code}: ${what}`, async () =>
    {
        const text = more.text?.(flow) ?? flow;
        const files = { ...pngs(...SHOTS.filter((s) => s !== `${more.drop}-390-light`), ...more.add ?? []), ...more.files };
        const got = await run(text, files);
        const list = WARNS.includes(code) ? got.warnings : got.errors;
        const found = list.find((f) => f.code === code);
        assert.ok(found, got.text);
        /* The parser says where nesting gave out, which no marker is at. */
        const where = marker === null ? found.where
            : marker.endsWith('.png') || marker.endsWith('.webp') ? path.join(got.dir, marker) : `${got.file}:${place(text, marker)}`;
        assert.equal(found.where, where, got.text);
        assert.match(found.message, message);
        assert.ok(got.text.includes(`${where}: ${code}: `), got.text);
        /* Nothing else is wrong, but what the same break can't help doing. */
        if (more.also !== true)
            assert.deepEqual(codes([...got.errors, ...got.warnings]).sort(), [code, ...more.also ?? []].sort(), got.text);
    });

test('a self-arrow beside an end is no second way out; an unknown target is a way out', async () =>
{
    const ended = await run(edit('title: B\n', 'title: B\n        end: Done\n', edit('{to: a, say: Back}', '{to: b, say: Again}')));
    assert.deepEqual(ended.errors, [], ended.text);
    const unknown = await run(edit('{to: a, say: Back}', '{to: zz, say: Back}'));
    assert.deepEqual(codes(unknown.errors), ['unknown-target'], unknown.text);
});

test('a screen nothing leads to on purpose says why, and is not unreachable', async () =>
{
    const flow = edit('title: F\n', 'title: F\n        unreached: words that exist and are never sent\n',
        edit('- {to: second, say: One of these}', '- {to: c, say: C}\n          - {to: d, say: D}\n          - {to: e, say: E}'));
    const got = await run(flow);
    assert.deepEqual([got.errors, got.warnings], [[], []], got.text);
    /* Without the reason it is the error it was. */
    const bare = await run(edit('        unreached: words that exist and are never sent\n', '', flow));
    assert.deepEqual(codes(bare.errors), ['unreachable'], bare.text);
});

test('a hole in a list of a flow given as an object is told', async () =>
{
    const got = await checkFlow({ title: 'X', start: new Array(1), groups: [] }, { shots: [{ label: 'built', pictures: [] }] });
    assert.deepEqual(codes(got.errors), ['schema'], got.text);
});

test('only schema errors: it says that nothing else was checked', async () =>
{
    const got = await run(edit('title: Small', 'title: ""'), {});
    assert.equal(got.text.split('\n')[0], '1 error, 0 warnings; nothing else was checked');
});

test('draft: a missing picture or size is a warning, and nothing else is', async () =>
{
    const flow = edit('start:', 'pictures: {expect: {themes: [light, dark]}}\nstart:');
    const files = pngs(...SHOTS.filter((s) => s !== 'c-390-light'), 'g-390-light', 'a-390-dark', 'b-390-dark', 'd-390-dark', 'e-390-dark');
    const [strict, draft] = [await run(flow, files), await run(flow, files, { draft: true })];
    assert.deepEqual(codes(strict.errors).sort(), ['missing-variant', 'no-shot', 'unused-shot']);
    assert.deepEqual(codes(draft.errors), ['unused-shot']);
    assert.deepEqual(codes(draft.warnings).sort(), ['missing-variant', 'no-shot']);
});

const views = (list) => ({ 'views.json': JSON.stringify({ views: list }),
    ...Object.fromEntries(list.filter((v) => v.file?.startsWith('pictures/')).map((v) => [v.file, ''])) });
const view = (page, more = {}) => ({ page, width: 390, theme: 'light', textSize: 100, file: `pictures/${page}.png`, failed: null, doubts: [], ...more });

test('a shoot() folder: its page names, what failed and what is in doubt', async () =>
{
    const got = await run(SMALL, views([view('a'), view('b', { failed: 'answered 500', file: null }),
        view('c', { doubts: ['still moving'] }), view('d'), view('e'), view('f'), view('other', { failed: 'no' })]));
    assert.deepEqual(codes(got.errors).sort(), ['shot-failed', 'unused-shot'], got.text);
    assert.deepEqual(codes(got.warnings), ['shot-doubt']);
    assert.equal(got.errors.find((f) => f.code === 'shot-failed').where, path.join(got.dir, 'views.json'));
    assert.match(got.text, /b at 390 px, light, 100% text failed: answered 500/);
    assert.equal(got.warnings[0].where, path.join(got.dir, 'pictures/c.png'));
});

test('a views.json that is not one is named; a view may leave out doubts', async () =>
{
    for (const [body, said] of [['{', /JSON/], ['{"views": {}}', /views is not a list/], ['{"views": [null]}', /views is not a list/]])
    {
        const got = await run(SMALL, { 'views.json': body }).then(() => assert.fail(body), (e) => e);
        assert.match(got.message, /views\.json: /, body);
        assert.match(got.message, said);
    }
    const got = await run(SMALL, views(['a', 'b', 'c', 'd', 'e', 'f'].map((n) => view(n, { doubts: undefined }))));
    assert.deepEqual([got.errors, got.warnings], [[], []], got.text);
});

test('a picture must be a file inside its folder, by a link or not', async () =>
{
    const outside = path.join(await folder({ 'o.png': '' }), 'o.png');
    const rest = ['b', 'c', 'd', 'e', 'f'].map((n) => view(n));
    const bad = async (dir, said) =>
    {
        const got = await checkFlow(parse(SMALL), { shots: dir });
        assert.deepEqual(codes(got.errors), ['bad-shot-file'], `${said}\n${got.text}`);
        assert.match(got.errors[0].message, said);
    };
    const shoot = async (file, links = {}) =>
    {
        const dir = await folder(views([view('a', { file }), ...rest]));
        for (const [name, to] of Object.entries(links))
            await fs.symlink(to, path.join(dir, name));
        return dir;
    };
    await bad(await shoot(outside), /absolute/);
    await bad(await shoot(`../${path.basename(path.dirname(outside))}/o.png`), /\.\./);
    await bad(await shoot(null), /names no file/);
    await bad(await shoot('gone.png'), /no such file/);
    await bad(await shoot('pictures'), /not a file/);
    await bad(await shoot('l.png', { 'l.png': 'gone.png' }), /no such file/);
    await bad(await shoot('l.png', { 'l.png': outside }), /outside the folder/);
    assert.deepEqual((await checkFlow(parse(SMALL), { shots: await shoot('l.png', { 'l.png': 'pictures/b.png' }) })).errors, []);

    const pack = async (make) =>
    {
        const dir = await folder(pngs(...SHOTS.slice(1)));
        await make(path.join(dir, `${SHOTS[0]}.png`));
        return dir;
    };
    await bad(await pack((at) => fs.mkdir(at)), /not a file/);
    await bad(await pack((at) => fs.symlink('gone.png', at)), /no such file/);
    await bad(await pack((at) => fs.symlink(outside, at)), /outside the folder/);
    const inside = await pack((at) => fs.symlink(`${SHOTS[1]}.png`, at));
    assert.deepEqual((await checkFlow(parse(SMALL), { shots: inside })).errors, []);
});

test('strip and rename on a shoot() folder are said to do nothing', async () =>
{
    const got = await run(edit('start:', 'sources: {built: {strip: m-}}\nstart:'),
        views(['a', 'b', 'c', 'd', 'e', 'f'].map((n) => view(n))));
    assert.deepEqual(codes(got.warnings), ['unused-mapping'], got.text);
    assert.match(got.warnings[0].message, /views\.json/);
});

/* As an install of `file:../shotbox' has it: npm links the folder and
   installs nothing in it. */
test('the index imports where the flow libraries are not installed', async () =>
{
    const dir = await folder({ 'package.json': '{"type": "module"}' });
    await fs.cp(path.join(root, 'node'), path.join(dir, 'node'), { recursive: true });
    const load = (code) => promisify(execFile)(process.execPath, ['--input-type=module', '-e',
        `const m = await import(${JSON.stringify(path.join(dir, 'node/index.mjs'))}); ${code}`]);
    await load('');
    await assert.rejects(load("await m.checkFlow({}, { shots: '.' });"), /yaml/);
    await assert.rejects(load(`await m.flows({}, {}, ${JSON.stringify({ shots: path.join(dir, 'node'), out: path.join(dir, 'out') })});`), /yaml/);
});

test('what check() finds for each screen: its pictures, from the source it chose', async () =>
{
    const picture = (name) => ({ name, width: 390, theme: 'light', textSize: 100, path: name, failed: null, doubts: [], source: 'built' });
    const model = readFlow(edit('title: C', 'title: C\n        source: pack'), 'f.yaml');
    const { pictures } = check(model, { pictures: [picture('c'), { ...picture('c'), path: 'other', source: 'pack' }], unparsed: [], sources: [] },
        { labels: ['built', 'pack'] });
    assert.deepEqual([...pictures].map(([screen, list]) => [screen, list.map((p) => p.path)]), [['c', ['other']]]);
});

test('a hand-made pack: strip, then rename; a shoot() folder keeps its names', async () =>
{
    const flow = edit('start:', 'sources:\n  pack: {strip: "m-", rename: {see: c}}\nstart:');
    const rest = pngs(...SHOTS.filter((s) => s !== 'c-390-light' && s !== 'd-390-light'));
    const pack = await folder(pngs('m-see-390-light', 'd-390-light', 'm-a-390-light-text200'));
    const file = path.join(await folder({ 'f.yaml': flow }), 'f.yaml');
    const got = await checkFlow(file, { shots: [{ label: 'built', dir: await folder(rest) }, { label: 'pack', dir: pack }] });
    assert.deepEqual(got.errors, [], got.text);
    const shot = await checkFlow(file, { shots: [{ label: 'built', dir: await folder(rest) },
        { label: 'pack', dir: await folder(views([view('m-see'), view('d')])) }] });
    assert.deepEqual(codes(shot.errors).sort(), ['no-shot', 'unused-shot'], shot.text);
});

test('two sources with one picture: an error until the screen chooses', async () =>
{
    const shots = [{ label: 'built', dir: await folder(pngs(...SHOTS)) },
        { label: 'pack', pictures: [{ name: 'c', width: 390, theme: 'light', textSize: 100 }] }];
    const clash = await checkFlow(parse(SMALL), { shots });
    assert.deepEqual(codes(clash.errors), ['shot-conflict']);
    assert.equal(clash.errors[0].where, 'pack: c at 390 px, light, 100% text');
    assert.match(clash.errors[0].message, /`source` can choose/);
    const chosen = await checkFlow(parse(edit('title: C', 'title: C\n        source: pack')), { shots });
    assert.deepEqual(chosen.errors, [], chosen.text);
});

test('the pictures are read in one order, however a folder lists them', async () =>
{
    const dir = await folder(pngs(...SHOTS, 'a-390-light-text200'));
    const reversed = async (d) => (await fs.readdir(d)).sort().reverse();
    const [straight, back] = [await readShots(dir), await readShots(dir, {}, reversed)];
    assert.equal(straight.pictures.length, 7);
    assert.deepEqual(back, straight);
});

/* The library fixture and every picture it expects, as { source: files }. */
const library = async () =>
{
    const flow = parse(await fs.readFile(path.join(root, 'test/fixtures/flows/library.yaml'), 'utf8'));
    const built = [], mockup = [];
    for (const s of flow.groups.flatMap((g) => g.screens))
        for (const width of s.noShot ? [] : s.widths ?? [390, 1280])
            for (const theme of ['light', 'dark'])
                (s.source ? mockup : built).push(`${s.shot ?? s.id}-${width}-${theme}`);
    mockup.push('m-signin-390-light-text200', 'm-pick-390-light-text200');
    return { flow, built, mockup };
};
const against = async (flow, built, mockup) => checkFlow(flow, { shots: [
    { label: 'built', dir: await folder(pngs(...built)) }, { label: 'mockup', dir: await folder(pngs(...mockup)) }] });

test('the library fixture is clean', async () =>
{
    const { built, mockup } = await library();
    const got = await against(path.join(root, 'test/fixtures/flows/library.yaml'), built, mockup);
    assert.deepEqual([got.errors, got.warnings], [[], []], got.text);
    assert.deepEqual([got.screens, got.arrows], [11, 13]);
});

const told = (got, name) => assert.ok(got.errors.some((f) => new RegExp(`(^|[^a-z0-9-])${name}($|[^a-z0-9-])`).test(f.message)),
    `${name} is not named:\n${got.text}`);

test('every removal is told: each screen', async () =>
{
    const { flow, built, mockup } = await library();
    for (const [i, g] of flow.groups.entries())
        for (const [j, s] of g.screens.entries())
        {
            const less = structuredClone(flow);
            less.groups[i].screens.splice(j, 1);
            told(await against(less, built, mockup), s.shot ?? s.id);
        }
});

test('every removal is told: each expected picture', async () =>
{
    const { flow, built, mockup } = await library();
    for (const [list, n] of [built, mockup].flatMap((l) => l.flatMap((name, n) => name.includes('text200') ? [] : [[l, n]])))
    {
        const [gone] = list.splice(n, 1);
        const shot = gone.replace(/-\d+-(light|dark)$/, '');
        const screen = flow.groups.flatMap((g) => g.screens).find((s) => (s.shot ?? s.id) === shot);
        told(await against(flow, built, mockup), screen.id);
        list.splice(n, 0, gone);
    }
});

test('every removal is told: each arrow\'s target', async () =>
{
    const { flow, built, mockup } = await library();
    const lists = (f) => [f.start, ...f.groups.flatMap((g) => [g.go ?? [], ...g.screens.map((s) => s.go ?? [])])];
    let tried = 0;
    for (const [l, list] of lists(flow).entries())
        for (const n of list.keys())
        {
            const broken = structuredClone(flow);
            lists(broken)[l][n].to = `gone-${l}-${n}`;
            told(await against(broken, built, mockup), `gone-${l}-${n}`);
            tried++;
        }
    assert.equal(tried, 15);
});

test('every stray picture is told', async () =>
{
    const { flow, built, mockup } = await library();
    for (const stray of ['stray-390-light', 'book-old-1280-dark', 'help-phone-390-light'])
        told(await against(flow, [...built, stray], mockup), stray.replace(/-\d+-(light|dark)$/, ''));
});

const cli = (...args) => promisify(execFile)(process.execPath, [CLI, ...args])
    .then((r) => ({ code: 0, ...r }), (e) => e);

test('CLI: 0 when clean, 1 on an error, 2 where it cannot check', async () =>
{
    const file = path.join(await folder({ 'f.yaml': SMALL }), 'f.yaml');
    const all = await folder(pngs(...SHOTS)), some = await folder(pngs(...SHOTS.slice(1)));

    const clean = await cli(file, '--shots', all, '--check');
    assert.equal(clean.code, 0, clean.stderr);
    assert.match(clean.stdout, /^6 screens/);
    const bad = await cli(file, '--shots', `built=${some}`, '--check');
    assert.equal(bad.code, 1, bad.stderr);
    assert.match(bad.stdout, /f\.yaml:8:13: no-shot: /);
    assert.equal((await cli(file, '--shots', some, '--check', '--draft')).code, 0);

    for (const [args, said] of [
        [[file, '--shots', all], /usage/],
        [[file, '--check'], /usage/],
        [[file, '--shots', all, '--check', '--nope'], /nope/],
        [['absent.yaml', '--shots', all, '--check'], /ENOENT/],
        [[file, '--shots', path.join(all, 'absent'), '--check'], /ENOENT/],
        [[file, '--shots', all, '--shots', some, '--check'], /labels of their own/],
    ])
    {
        const got = await cli(...args);
        assert.equal(got.code, 2, args.join(' '));
        assert.match(got.stderr, said);
    }
});

/* So that node/flows/ and what it shares can move to a package of its own:
   nothing that starts a session, and nothing more to install. */
test('flows imports only itself, the shared pieces, its libraries and Node', async () =>
{
    const { default: ts } = await import('typescript');
    const shared = ['node/page-kit.mjs', 'node/variants.mjs', 'node/compare-page.mjs'];
    const libraries = ['yaml', '@dagrejs/dagre'];
    /* The command launches the caller's Playwright; nothing else loads it. */
    const callers = { 'node/flows-cli.mjs': ['playwright'] };
    const entries = ['node/flows.mjs', 'node/flows-cli.mjs'], todo = [...entries], seen = new Set(todo), outside = [];

    for (const file of todo)
    {
        const source = await fs.readFile(path.join(root, file), 'utf8');
        /* One that isn't a plain string can't be followed. */
        assert.doesNotMatch(source, /\b(import|require)\s*\(\s*(?!'[^']*'\s*\))/, file);
        for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles)
        {
            if (fileName.startsWith('node:') || builtinModules.includes(fileName) || libraries.includes(fileName) || callers[file]?.includes(fileName))
                continue;
            const to = fileName.startsWith('.') ? path.posix.join(path.posix.dirname(file), fileName) : fileName;
            if (!to.startsWith('node/flows/') && ![...shared, ...entries].includes(to))
                outside.push(`${file} imports ${fileName}`);
            else if (!seen.has(to))
                todo.push(to), seen.add(to);
        }
    }
    assert.deepEqual(outside, []);
    for (const file of ['check', 'model', 'shots', 'variants'])
        assert.ok(seen.has(`node/flows/${file}.mjs`), [...seen].join());
});
