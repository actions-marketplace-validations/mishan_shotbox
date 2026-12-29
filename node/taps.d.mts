/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

import type { Locator, Page, Request } from 'playwright';

/**
 * - `answered`: a click reached it, its request left in time and was
 *   answered whole, and the page then showed the answer, and kept it.
 * - `sent`: the same, with no `answered` to ask the page by.
 * - `late`: as those, but its request left more than `late` ms after.
 * - `unanswered`: its request left, and failed or got no whole answer, or
 *   the page showed none.
 * - `ignored`: a click reached it, and nothing came of it.
 * - `swallowed`: the finger was on it, and no click came, or it was drawn
 *   anew under the finger and nothing came of it.
 * - `covered`: something lay over it.
 * - `moved`: it had moved, gone, or become another thing.
 * - `missing`: there was nothing to aim at, so no tap was made.
 * - `unclear`: it can't be told, and `why` says why.
 */
export type Outcome = 'answered' | 'sent' | 'late' | 'unanswered' | 'ignored' | 'swallowed'
                    | 'covered' | 'moved' | 'missing' | 'unclear';

export interface Thing
{
    /** Playwright's: `>>` goes into a shadow root. */
    selector: string;
    /** Its words or label, cut short; never what's typed in a field. */
    name: string;
    /** What `key` said of it; null without one. */
    key: string | null;
}

/** What `request` and `answered` are told of a tap. */
export interface Aim extends Thing
{
    /** From 1. */
    n: number;
}

/** What was under the finger, and where the target was, at one time. */
export interface Moment
{
    under: Thing | null;
    /** `replacement` is the target drawn anew; `lookalike` may be that or
        another thing. */
    hit: 'target' | 'replacement' | 'lookalike' | 'other';
    /** What became of the target since it was looked at. */
    target: 'kept' | 'replaced' | 'changed' | 'gone';
    /** The target is there, under what was hit. */
    covered: boolean;
    /** It's there, and lets touches through to what it's in. */
    through: boolean;
    disabled: boolean;
    /** How far since it was looked at, in CSS pixels; null if it's gone. */
    moved: { x: number; y: number } | null;
}

export interface TapRequest
{
    method: string;
    /** Without its query, where what's typed can be. */
    url: string;
    /** From the finger's lift; less than 0 if the press itself sent it. */
    afterMs: number;
    status: number | null;
    error: string | null;
    /** From leaving to the answer or the failure. */
    tookMs: number | null;
}

export interface Tap
{
    n: number;
    outcome: Outcome;
    why: string;
    target: Thing | null;
    point: { x: number; y: number } | null;
    /** The page was scrolled to bring it into view. */
    scrolled: boolean;
    /** When the finger came down, from the start. */
    atMs: number | null;
    pressMs: number;
    look: Moment | null;
    down: Moment | null;
    up: Moment | null;
    /** Null if none came. */
    click: Moment | null;
    /** The browser took the touch for a gesture of its own. */
    cancelled: boolean;
    /** Its own, and those sent again. */
    requests: TapRequest[];
    /** From the finger's lift to the answer on the page, to about 50 ms; null
        unless it's surely the tap's. */
    answeredMs: number | null;
}

/** What shows on the page once a tap is answered: a CSS selector, with words
    it has if the selector can't tell; or what's `gone` while `still` shows
    that the page is whole. CSS, since it's read in the page at the click. */
export type Answer = string | { selector: string; text?: string } | { gone: string; still: string };

/** In milliseconds: always that, or [least, most]. */
export type Range = number | readonly [number, number];

export interface TapsOptions
{
    /** Looked for anew before each tap; the first that's visible is
        tapped. A function's null ends the run. */
    target: string | Locator
          | ((n: number) => string | Locator | null | Promise<string | Locator | null>);
    /** How many taps: 10. */
    count?: number;
    /** Run in the page, on the target, its likes and what's under the finger:
        what tells it from others, such as its row's id. Uses nothing from
        outside itself. */
    key? (element: any): string | number;
    /** Whether a request is this tap's own. It has to look at `tap`, or its
        taps are `unclear`, but for a page's only one with `answered`. */
    request? (request: Request, tap: Aim): boolean;
    answered? (tap: Aim): Answer;
    /** Added to each answer of the network: 0. */
    delay?: number;
    /** Finger down to finger up: [60, 140]. */
    press?: Range;
    /** Finger up to the next one down: [250, 600]. More where the last
        tap's answer is still to be looked at again. */
    pace?: Range;
    /** The part of `pace` between the look and the finger: [80, 200]. */
    reach?: Range;
    /** A request that leaves later than this is `late`: 1000. */
    late?: number;
    /** How long after the last tap to wait for what's to come: 20000. */
    wait?: number;
    /** The same one gives the same places, presses and pace: 1. */
    seed?: number;
}

export interface Taps
{
    taps: Tap[];
    /** All but the `answered` and `sent`: the `unclear` too. */
    wrong: Tap[];
    counts: Record<Outcome, number>;
    /** What lay over the targets, and in which taps. */
    covers: { selector: string; name: string; taps: number[] }[];
    /** What to know of the run itself. */
    notes: string[];
    ms: number;
    /** All this for a person. */
    text: string;
}

/** Taps the page as a finger does, and says what became of each tap. Needs
    Chromium and a context with `hasTouch`. */
export function taps (page: Page, options: TapsOptions): Promise<Taps>;
