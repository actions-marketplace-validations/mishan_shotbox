/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

import type { BrowserContext, Page } from 'playwright';

import type { Finding, Ignore, LayoutOptions } from './layout.mjs';
import type { SpotFinding, SpotIgnore, SpotsOptions } from './spots.mjs';

export interface SweepView
{
    page: string;
    width: number;
    theme: 'light' | 'dark';
    /** In percent. */
    textSize: number;
}

export interface SweepPage
{
    /** Its own; the saved list and the report go by it. */
    name: string;
    /** One that ends at another host, path or #, or with a changed query, is a fault. */
    url: string;
    /** After it loads: open a menu, wait for a row. */
    open? (page: Page, view: SweepView): Promise<unknown>;
    /** Of spots()'s kinds too, with `spots`. */
    ignore?: readonly (Ignore | SpotIgnore)[];
    /** Who sees it, if not sweep()'s own context: another account, or a guest. */
    context?: BrowserContext;
}

export interface SweepOptions extends Omit<LayoutOptions, 'ignore'>
{
    /** Of spots()'s kinds too, with `spots`. */
    ignore?: readonly (Ignore | SpotIgnore)[];
    /** spots() on each page too, with its `limit' if given: false. */
    spots?: boolean | Pick<SpotsOptions, 'limit'>;
    /** [390, 1280] */
    widths?: readonly number[];
    /** 900 */
    height?: number;
    /** ['light'] */
    themes?: readonly ('light' | 'dark')[];
    /** The browser's text size, in percent: [100]. Others need Chromium. */
    textSizes?: readonly number[];
    /** What should be the same on every page, by name: CSS selectors. */
    groups?: Readonly<Record<string, string>>;
    /** A folder for the report and its crops; `crops` in it is replaced. */
    out?: string | null;
    /** The saved list, as JSON. It has to be there unless `save` is set. */
    known?: string | null;
    /** Write `known` anew rather than compare with it. */
    save?: boolean;
}

export interface Fault extends Omit<Finding, 'kind'>
{
    /** `differs` is a group that isn't the same from page to page; `page`,
        one that couldn't be looked at. */
    kind: Finding['kind'] | SpotFinding['kind'] | 'differs' | 'page';
    spot?: SpotFinding['spot'];
    pages: string[];
    /** The widths, and the themes and text sizes if not in all. */
    where: string;
    crop: string | null;
    /** What the saved list has of it, one a page. */
    keys: string[];
}

export interface Sweep
{
    faults: Fault[];
    /** Those not in `known`: all of them without it. */
    fresh: Fault[];
    /** Those only in `known`, but for a page that couldn't be looked at. */
    gone: string[];
    /** Those only in `known` that weren't asked about this time, or can't be
        told now; `save` keeps them. */
    kept: string[];
    /** What it can't tell. */
    notes: Fault[];
    /** Whether spots() asked about every spot on every page; null without it. */
    whole: boolean | null;
    views: number;
    ms: number;
    /** All this for a person: what's known is a number. */
    text: string;
}

/** layout() on each page at each width, theme and text size. */
export function sweep (context: BrowserContext, pages: readonly SweepPage[],
                       options?: SweepOptions): Promise<Sweep>;
