/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

import type { Browser } from 'playwright';

import type { SweepView } from './sweep.mjs';

export interface Place
{
    x: number;
    width: number;
    /** Its rows in either picture; a height of 0 where it isn't there. */
    before: { y: number; height: number };
    after: { y: number; height: number };
    pixels: number;
}

export interface ComparedView extends SweepView
{
    /** `same` has no difference in any picture; `doubted` neither, but with a
        doubt about them. */
    kind: 'missing' | 'changed' | 'doubted' | 'same';
    /** Why there's no picture: before, after. */
    failed: [string | null, string | null];
    /** In `out`. */
    pictures: [string | null, string | null];
    /** Where the window was scrolled to in the `pictures`, for a change that the
        picture of the whole page doesn't have, and how many such there are. */
    stop: { x: number; y: number; count: number } | null;
    pixels: number;
    /** `pixels` against one screen, the window's width by its height. */
    share: number;
    /** The biggest first, 30 at most, and how many more there are. */
    places: Place[];
    more: number;
    /** The rows a pixel high taken for rounding and not counted, by how far
        down they are. */
    rounding: number[];
    /** Why it can't be told what changed; a side of `null` is both. */
    doubts: { side: 0 | 1 | null; doubt: string }[];
}

export interface BeforeAfterOptions
{
    /** A folder for the page; a new one, or an empty one. */
    out: string;
    title?: string;
    /** What the two are, before and after: a branch, a commit. */
    versions?: readonly [string, string];
    /** As it should read. */
    date?: string;
}

export interface BeforeAfter
{
    /** The most changed first. */
    changed: ComparedView[];
    /** No difference found, and no doubt about either side. */
    same: ComparedView[];
    /** Not drawn, or not asked for, on one side or both. */
    missing: ComparedView[];
    /** Those with any doubt, whether they changed or not: a run with one isn't
        all clear. */
    doubted: ComparedView[];
    /** Of all the pictures. */
    bytes: number;
    ms: number;
    /** The page. */
    index: string;
    /** All this for a person. */
    text: string;
}

/** One HTML page of what changed between two folders from shoot(). */
export function beforeAfter (browser: Browser, before: string, after: string,
                             options: BeforeAfterOptions): Promise<BeforeAfter>;
