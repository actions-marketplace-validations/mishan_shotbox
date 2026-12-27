/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

import type { Frame, Page } from 'playwright';

import type { Finding, Ignore } from './layout.mjs';

export type SpotKind = 'dead' | 'covered' | 'stray';

export interface SpotIgnore extends Omit<Ignore, 'kind'>
{
    kind: SpotKind;
}

export interface SpotsOptions
{
    ignore?: readonly SpotIgnore[];
    /** Whether it may scroll, and back, to what's out of view: true. */
    scroll?: boolean;
    /** In milliseconds, after which it stops, and a note says so: 20000. */
    limit?: number;
}

export interface SpotFinding extends Omit<Finding, 'kind'>
{
    kind: SpotKind | 'ignore' | 'unseen';
    /** One of the spots, in the viewport as `box` is; not for an ignore. */
    spot?: { x: number; y: number };
}

export interface Spots
{
    findings: SpotFinding[];
    /** What couldn't be told, such as a block whose press a script may hear. */
    notes: SpotFinding[];
}

/** What looks pressable but does nothing, is covered, or works something else. Presses nothing. */
export function spots (page: Page | Frame, options?: SpotsOptions): Promise<Spots>;
