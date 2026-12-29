/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * variants.mjs -- one picture of a screen: the page's name, width, theme and
 * text size, as read in a file name and as said to a person.
 */

export const nameOf = ({ name, width, theme, textSize }) => `${name} at ${width} px, ${theme}, ${textSize}% text`;

/* `<name>-<width>-<theme>[-text<percent>]', read from the right, so a name
   may hold digits and dashes. */
const FILE = /^(.+)-([1-9]\d*)-(light|dark)(?:-text([1-9]\d*))?\.(?:png|webp|jpg)$/;

export const parseName = (file) =>
{
    const m = FILE.exec(file);
    return m && { name: m[1], width: Number(m[2]), theme: m[3], textSize: Number(m[4] ?? 100) };
};
