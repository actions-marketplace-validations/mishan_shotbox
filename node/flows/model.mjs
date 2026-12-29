/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * model.mjs -- the flow file: YAML parsed, every key and type checked, and
 * each finding's line and column.
 */

import { isAlias, isMap, isSeq, LineCounter, parseDocument, visit } from 'yaml';

const ID = /^[a-z0-9-]+$/;
export const LINK = /\[\[([^[\]]*)\]\]/g;

const kind = (v) => v === null ? 'empty' : Array.isArray(v) ? 'a list' : typeof v === 'object' ? 'a map'
    : typeof v === 'string' ? JSON.stringify(v) : `the ${typeof v} ${v}`;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/* Each takes a value, where it is, what to call it and `bad' to report. */
const is = (test, wanted) => (v, path, what, bad) => test(v) || bad(path, `${what} must be ${wanted}, not ${kind(v)}`);
const text = is((v) => typeof v === 'string', 'text');
const words = (v, path, what, bad) => text(v, path, what, bad) === true && (v.trim() !== '' || bad(path, `${what} must not be blank`));
/* A title or a diagram's label is shown where nothing can be followed. */
const plain = (v, path, what, bad) => words(v, path, what, bad) === true && (!v.match(LINK) || bad(path, `${what} takes no [[links]]`));
const id = is((v) => typeof v === 'string' && ID.test(v), 'an id of a-z, 0-9 and dashes, as text');
const flag = is((v) => typeof v === 'boolean', 'true or false');
const count = is((v) => Number.isInteger(v) && v > 0, 'a whole number over 0');
const oneOf = (...words) => is((v) => words.includes(v), words.join(' or '));
const theme = oneOf('light', 'dark');

const unique = (list) => (v, path, what, bad) =>
{
    list(v, path, what, bad);
    if (Array.isArray(v))
        v.forEach((x, n) => v.indexOf(x) === n || bad([...path, n], `${what} has ${x} twice`));
};
const listOf = (item, min = 0) => (v, path, what, bad) =>
{
    if (!Array.isArray(v) || v.length < min)
        return bad(path, `${what} must be a list${min ? ' with something in it' : ''}, not ${Array.isArray(v) ? 'an empty one' : kind(v)}`);
    /* By index: forEach would pass over a hole in a caller's array. */
    for (let n = 0; n < v.length; n++)
        item(v[n], [...path, n], `${what}[${n}]`, bad);
};
const map = (item) => (v, path, what, bad) =>
{
    if (!isObject(v))
        return bad(path, `${what} must be a map, not ${kind(v)}`);
    for (const [k, x] of Object.entries(v))
        item(x, [...path, k], `${what}.${k}`, bad);
};
const object = (keys, required = []) => (v, path, what, bad) =>
{
    if (!isObject(v))
        return bad(path, `${what} must be a map, not ${kind(v)}`);
    for (const k of required)
        if (!Object.hasOwn(v, k))
            bad(path, `${what} needs \`${k}\``);
    for (const [k, x] of Object.entries(v))
        if (!Object.hasOwn(keys, k))
            bad([...path, k], `${what} has an unknown key \`${k}\``, true);
        else
            keys[k](x, [...path, k], `${what}.${k}`, bad);
};

const arrow = object({ to: id, say: words, by: oneOf('user', 'system', 'other'), short: plain, inferred: flag, diagram: flag }, ['to', 'say']);
const tone = oneOf('good', 'problem');
const screen = object({ id, title: plain, about: text, tone, shot: id, source: text, widths: unique(listOf(count, 1)),
    noShot: words, end: words, unreached: words, go: listOf(arrow) }, ['id', 'title']);
const group = object({ id, title: plain, about: text, tone, go: listOf(arrow), screens: listOf(screen) }, ['id', 'title', 'screens']);
const picture = object({ width: count, theme, textSize: count });
const flow = object({
    title: plain,
    about: text,
    pictures: object({ phone: picture, wide: picture,
        expect: object({ widths: unique(listOf(count, 1)), themes: unique(listOf(theme, 1)), textSizes: unique(listOf(count, 1)) }) }),
    sources: map(object({ strip: text, rename: map(id) })),
    start: listOf(object({ to: id, say: words }, ['to', 'say']), 1),
    overview: listOf(id),
    groups: listOf(group),
    questions: listOf(text),
}, ['title', 'start', 'groups']);

/* The sizes every screen needs a picture at: unless `expect' says, the
   phone's alone. */
export const expected = ({ phone, expect } = {}) =>
{
    const { width = 390, theme = 'light', textSize = 100 } = phone ?? {};
    return { widths: [width], themes: [theme], textSizes: [textSize], ...expect };
};

/* The YAML's value, and where in it a path is: its value's line and column,
   or its key's. */
const parse = (source, file) =>
{
    const lines = new LineCounter();
    const doc = parseDocument(source, { lineCounter: lines, version: '1.2', prettyErrors: false });
    const place = (offset) =>
    {
        const { line, col } = lines.linePos(offset);
        return `${file}:${line}:${col}`;
    };
    /* One cause, told by the parser at every level of it. */
    const deep = doc.errors.find((e) => e.code === 'RESOURCE_EXHAUSTION');
    if (deep)
        return { value: null, errors: [{ where: place(deep.pos[0]), message: 'the flow is nested too deeply to read' }], at: () => null };
    const errors = [...doc.errors, ...doc.warnings].map((e) => ({ where: place(e.pos[0]), message: e.message }));
    /* An alias can hold itself, and a finding in one would have two places. */
    visit(doc, (key, node) =>
    {
        if (isAlias(node))
            errors.push({ where: place(node.range[0]), message: 'aliases are not part of the format' });
    });
    const at = (path, onKey = false) =>
    {
        let node = doc.contents, found = node;
        for (const [n, step] of path.entries())
        {
            if (isSeq(node))
                node = node.items[step];
            else if (isMap(node))
            {
                const pair = node.items.find((p) => String(p.key?.value) === String(step));
                node = onKey && n === path.length - 1 ? pair?.key : pair?.value;
            }
            else
                node = null;
            if (!node?.range)
                break;
            found = node;
        }
        return place(found?.range?.[0] ?? 0);
    };
    return { value: errors.length ? null : doc.toJS(), errors, at };
};

/* `source' is the file's text, or the flow already as an object, which has no
   places. */
export const readFlow = (source, file) =>
{
    const { value, errors, at } = typeof source === 'string' ? parse(source, file)
        : { value: source, errors: [], at: () => null };
    const findings = errors.map(({ where, message }) => ({ code: 'schema', where, message }));
    const bad = (path, message, onKey) => { findings.push({ code: 'schema', where: at(path, onKey), message }); };

    if (!findings.length)
        flow(value, [], 'the flow', bad);
    /* The card's picture has to be one every screen has. */
    if (!findings.length)
    {
        const { width = 390, theme = 'light' } = value.pictures?.phone ?? {};
        for (const [key, what, one] of [['widths', 'width', width], ['themes', 'theme', theme]])
            if (value.pictures?.expect?.[key]?.includes(one) === false)
                bad(['pictures', 'expect', key], `the phone picture's ${what}, ${one}, is not in pictures.expect.${key}`);
    }
    /* A width nothing is expected at would narrow a screen to none. */
    if (!findings.length)
    {
        const { widths } = expected(value.pictures);
        value.groups.forEach((g, i) => g.screens.forEach((s, j) =>
        {
            for (const [n, w] of (s.widths ?? []).entries())
                if (!widths.includes(w))
                    bad(['groups', i, 'screens', j, 'widths', n], `${s.id}: ${w} px is not one of the expected widths (${widths.join(', ')})`);
        }));
    }
    return { flow: findings.length ? null : value, findings, at };
};
