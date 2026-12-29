/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * thumbs.mjs -- a flow page's small pictures: each cut from the top to its
 * viewport's shape and encoded as WebP by the browser flows is given, so that
 * the page needs no image library.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

const TYPES = { '.png': 'png', '.webp': 'webp', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.gif': 'gif', '.avif': 'avif' };

/* In the page. */
const shrink = async ([url, ratio, most]) =>
{
    const picture = new Image();
    picture.src = url;
    await picture.decode();
    const tall = Math.min(picture.naturalHeight, Math.round(picture.naturalWidth / ratio));
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(picture.naturalWidth, most);
    canvas.height = Math.max(1, Math.round(tall * canvas.width / picture.naturalWidth));
    /* In software, so that two runs give the same bytes. */
    const pen = canvas.getContext('2d', { willReadFrequently: true });
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(picture, 0, 0, picture.naturalWidth, tall, 0, 0, canvas.width, canvas.height);
    return { data: canvas.toDataURL('image/webp', 0.8).split(',')[1], w: canvas.width, h: canvas.height };
};

/* `wanted' is [{ from, ratio, most }]: a picture's file, its viewport's width
   over its height, and the widest its thumbnail may be. */
export const thumbnails = async (browser, wanted) =>
{
    const page = await browser.newPage();
    try
    {
        const made = [];
        for (const { from, ratio, most } of wanted)
        {
            const url = `data:image/${TYPES[path.extname(from).toLowerCase()]};base64,${(await fs.readFile(from)).toString('base64')}`;
            const { data, w, h } = await page.evaluate(shrink, [url, ratio, most]).catch((cause) =>
            {
                throw new Error(`flows: ${from} is not a picture the browser can read`, { cause });
            });
            made.push({ body: Buffer.from(data, 'base64'), w, h });
        }
        return made;
    }
    finally
    {
        await page.close();
    }
};
