/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

import type { BrowserContext } from 'playwright';

import type { SweepPage, SweepView } from './sweep.mjs';

/** What's not to be compared: gray in the pictures, and listed on the page. */
export interface Mask
{
    /** Playwright's. */
    selector: string;
    reason: string;
}

/** A doubt that's known and doesn't matter: a stream that never ends, a list
    that scrolls. Listed on the page. */
export interface Accept
{
    /** One whole doubt as `text` has it, `still waiting for /listen`, which
        then isn't waited for; or a RegExp tried on that line. */
    doubt: string | RegExp;
    reason: string;
}

export interface ShootPage extends Omit<SweepPage, 'ignore'>
{
    mask?: readonly Mask[];
}

export interface ShootOptions
{
    /** A folder for the run; a new one, or an empty one. */
    out: string;
    /** [390, 1280] */
    widths?: readonly number[];
    /** 900 */
    height?: number;
    /** ['light'] */
    themes?: readonly ('light' | 'dark')[];
    /** The browser's text size, in percent: [100]. Others need Chromium. */
    textSizes?: readonly number[];
    mask?: readonly Mask[];
    accept?: readonly Accept[];
    /** What the page's clock says in the picture of the whole page, the same
        for both runs: 2026-01-01T12:00:00Z. `null` leaves the clock alone. */
    time?: string | number | Date | null;
}

export interface ShotBox { x: number; y: number; width: number; height: number }

export interface ShotView extends SweepView
{
    height: number;
    /** In the run's folder. */
    file: string | null;
    /** Why there's no picture. */
    failed: string | null;
    /** Longer than a picture can be. */
    cut: boolean;
    masks: (Mask & { boxes: ShotBox[] })[];
    /** The window from each place the page scrolls to, once for each `part' of
        what never stops moving, and what's masked in it, by mask. */
    windows: { x: number; y: number; part: number; file: string; boxes: ShotBox[][] }[];
    /** Why the pictures may not be of the whole page, finished, by what was
        looked at: something still asked for or failed, a box that scrolls, still
        moving, cut short, another picture the second time. A check that isn't
        here wasn't made. */
    checks: Record<string, string[]>;
    /** Those of `accept` that were of use here. */
    accepted: string[];
    /** Where the page ended. */
    path: string | null;
}

export interface Shoot
{
    views: ShotView[];
    failed: ShotView[];
    ms: number;
    /** All this for a person. */
    text: string;
}

/** A picture of each page at each width, theme and text size, and of its window
    from each place it scrolls to, for beforeAfter(). Each view is looked at twice, so `open` is done twice. It
    sets the context's clock, so give it one of its own. */
export function shoot (context: BrowserContext, pages: readonly ShootPage[],
                       options: ShootOptions): Promise<Shoot>;
