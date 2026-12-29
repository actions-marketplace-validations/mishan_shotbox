/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

import type { Frame, Page } from 'playwright';

export type Kind = 'cut' | 'covered' | 'outside' | 'overlap' | 'small'
                 | 'broken' | 'squeezed' | 'spilled' | 'contrast' | 'faint';

export interface Ignore
{
    /** CSS, matched against the element found or what lies over it. */
    selector: string;
    kind: Kind;
    /** Why it's meant; it can't be left out or empty. */
    reason: string;
}

export interface LayoutOptions
{
    /** The least a finger needs, in pixels each way: 24. */
    touch?: number;
    /** Only these; all of them by default, `contrast` if axe-core is installed. */
    kinds?: readonly Kind[];
    ignore?: readonly Ignore[];
}

export interface Finding
{
    /** The kind, how, and the selectors: the same at another width or run. */
    id: string;
    /** `ignore` is an ignore that ignored nothing; `unseen`, in notes,
        what wasn't looked at. */
    kind: Kind | 'ignore' | 'unseen';
    /** Playwright's: `>>` goes into a shadow root. */
    selector: string;
    /** Its words or label, cut short; never what's typed in a field. */
    name: string;
    /** In the viewport, in CSS pixels; null for an ignore. */
    box: { x: number; y: number; width: number; height: number } | null;
    /** Never what's typed in a field either. */
    detail: string;
    /** The other element's selector, where there are two. */
    by?: string;
}

export interface Layout
{
    findings: Finding[];
    /** What couldn't be told, such as a picture still to load or a faint single letter. */
    notes: Finding[];
}

/** What's wrong with the page's layout as it stands. Changes nothing. */
export function layout (page: Page | Frame, options?: LayoutOptions): Promise<Layout>;
