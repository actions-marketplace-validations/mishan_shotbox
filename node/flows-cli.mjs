#!/usr/bin/env node
/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * flows-cli.mjs -- shotbox-flows. Exit 0 when clean, 1 on any error in the
 * flow, 2 where it couldn't be checked or written.
 */

import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { checkFlow, flows } from './flows.mjs';

const USAGE = `usage: shotbox-flows FLOW.yaml --shots [LABEL=]DIR ... --out DIR [--draft] [--version TEXT] [--date TEXT]
       shotbox-flows FLOW.yaml --shots [LABEL=]DIR ... --check [--draft]`;

/* The caller's Playwright: that of the project it's run in, which a plain
   import from here misses when shotbox is a linked checkout. */
const playwright = async () =>
{
    try
    {
        return createRequire(path.resolve('package.json'))('playwright');
    }
    catch (e)
    {
        if (e.code !== 'MODULE_NOT_FOUND')
            throw e;
        return import('playwright');
    }
};

const launch = async () =>
{
    try
    {
        return await (await playwright()).chromium.launch();
    }
    catch (e)
    {
        throw new Error(`--out needs Playwright's Chromium (npm install playwright && npx playwright install chromium): ${e.message.split('\n')[0]}`);
    }
};

try
{
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
        shots: { type: 'string', multiple: true }, check: { type: 'boolean' },
        draft: { type: 'boolean' }, help: { type: 'boolean' },
        out: { type: 'string' }, version: { type: 'string' }, date: { type: 'string' },
    } });
    if (values.help)
        console.log(USAGE);
    else
    {
        if (positionals.length !== 1 || !values.shots || !values.check === !values.out)
            throw new TypeError(USAGE);
        const shots = values.shots.map((s) =>
        {
            const [, label = 'built', dir] = /^(?:([\w-]+)=)?(.*)$/s.exec(s);
            return { label, dir };
        });
        const options = { shots, draft: values.draft, out: values.out, version: values.version, date: values.date };
        let got;
        if (values.check)
            got = await checkFlow(positionals[0], options);
        else
        {
            const browser = await launch();
            try
            {
                got = await flows(browser, positionals[0], options);
            }
            finally
            {
                await browser.close();
            }
        }
        const { errors, text, index } = got;
        console.log(text);
        if (index)
            console.log(index);
        process.exitCode = errors.length ? 1 : 0;
    }
}
catch (e)
{
    console.error(`shotbox-flows: ${e.message}`);
    process.exitCode = 2;
}
