/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

/*
 * compare-page.mjs -- what differs between two pictures of a page. Both
 * functions run in a browser, which reads the pictures: they use nothing
 * from outside themselves.
 */

/* `before' and `after' are { png, masks }: base64, and boxes left out.
   Resolves to how many pixels differ and the places they're in, the biggest
   first, each with its rows in either picture. What a banner put in at the
   top moves down isn't changed, so rows are matched first; nor, where a
   picture is `cut' short of the page's end, is what's pushed off it. What it
   can't tell is said: where only one side is masked, and which rows it took
   for rounding. */
export const compare = async ({ before, after, most, cut = false }) =>
{
    const CELL = 8, REACH = 5, ALIGN = 4e7;
    const read = async ({ png, masks }, width) =>
    {
        const picture = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
        width ??= picture.width;
        const at = new OffscreenCanvas(width, picture.height).getContext('2d', { willReadFrequently: true });
        /* What only the wider one has is a change. */
        at.fillStyle = '#f0f';
        at.fillRect(picture.width, 0, width, picture.height);
        at.drawImage(picture, 0, 0);
        /* No picture of a page has a clear pixel, so one is a mask. */
        for (const m of masks)
            at.clearRect(m.x, m.y, m.width, m.height);
        return { width: picture.width, height: picture.height, data: new Uint32Array(at.getImageData(0, 0, width, picture.height).data.buffer) };
    };
    let a = await read(before), b = await read(after);
    const width = Math.max(a.width, b.width), shared = Math.min(a.width, b.width);
    if (a.width !== b.width)
        [a, b] = [await read(before, width), await read(after, width)];

    /* A level a channel is what two drawings of one thing can differ by. */
    const near = (p, q) => p === q || !p || !q || [0, 8, 16].every((s) => Math.abs((p >> s & 255) - (q >> s & 255)) <= 1);
    /* Each row as a number: which are alike is only a guess at what goes
       with what, and every pixel is compared after. */
    const plain = new Map();
    const [ha, hb] = [a, b].map(({ data, height }) => Uint32Array.from({ length: height }, (_, y) =>
    {
        let h = 0, flat = true;
        for (let i = y * width, end = i + shared, first = data[i]; i < end; i++)
        {
            h = Math.imul(h ^ data[i], 0x01000193) ^ h >>> 15;
            flat &&= data[i] === first;
        }
        if (flat)
            plain.set(h >>> 0, (plain.get(h >>> 0) ?? 0) + 1);
        return h;
    }));
    /* The page's own background: most of its rows of one color are that. */
    const [ground] = [...plain].reduce((p, q) => q[1] > p[1] ? q : p, [null, 0]);
    /* To its end, where that page is the wider one. */
    const blank = (page, hashes, y) => hashes[y] === ground && page.data.subarray(y * width + shared, y * width + page.width).every((v) => v === page.data[y * width]);
    const once = (list) =>
    {
        const at = new Map();
        list.forEach((h, y) => at.set(h, at.has(h) ? -1 : y));
        return at;
    };

    /* The longest run of rows that are only once in each and in the same
       order in both. */
    const there = once(hb), tails = [];
    for (const [h, i] of once(ha))
    {
        const p = { i, j: there.get(h) ?? -1 };
        if (i < 0 || p.j < 0)
            continue;
        let lo = 0, hi = tails.length;
        while (lo < hi)
            if (tails[lo + hi >> 1].j < p.j)
                lo = (lo + hi >> 1) + 1;
            else
                hi = lo + hi >> 1;
        p.last = tails[lo - 1];
        tails[lo] = p;
    }
    const run = [];
    for (let p = tails.at(-1); p; p = p.last)
        run.unshift(p);

    /* Every row of both, in one list: those between two matches side by side
       from the top, and what's over is only in one. */
    const rows = [];
    let i = 0, j = 0;
    const upTo = (to, too) =>
    {
        while (i < to || j < too)
            rows.push([i < to ? i++ : -1, j < too ? j++ : -1]);
    };
    /* Between those, the most rows that are alike, blank or not. */
    const between = (to, too) =>
    {
        while (i < to && j < too && ha[i] === hb[j])
            rows.push([i++, j++]);
        let tail = 0;
        while (to - tail > i && too - tail > j && ha[to - tail - 1] === hb[too - tail - 1])
            tail++;
        const n = to - tail - i, m = too - tail - j, from = i, start = j;
        if (n && m && n * m <= ALIGN)
        {
            const best = new Uint16Array((n + 1) * (m + 1)), wide = m + 1;
            for (let y = n - 1; y >= 0; y--)
                for (let z = m - 1, at = y * wide + z; z >= 0; z--, at--)
                    best[at] = ha[from + y] === hb[start + z] ? best[at + wide + 1] + 1 : Math.max(best[at + wide], best[at + 1]);
            for (let y = 0, z = 0; y < n && z < m;)
                if (ha[from + y] === hb[start + z])
                {
                    upTo(from + y++, start + z++);
                    rows.push([i++, j++]);
                }
                else if (best[(y + 1) * wide + z] >= best[y * wide + z + 1])
                    y++;
                else
                    z++;
        }
        upTo(to - tail, too - tail);
        while (i < to)
            rows.push([i++, j++]);
    };
    for (const to of run)
    {
        between(to.i, to.j);
        rows.push([i++, j++]);
    }
    /* Under a page shorter than its window there's only the window, and what a
       cut one had further down than the other's end isn't gone from it. */
    const off = (h, most) =>
    {
        let n = 0;
        while (n < most && (cut || a.height === b.height && h[h.length - 1 - n] === h[h.length - 1]))
            n++;
        return n;
    };
    const down = run.length ? run.at(-1).j - run.at(-1).i : 0;
    between(a.height - off(ha, a.height + down - b.height), b.height - off(hb, b.height - down - a.height));

    /* A row only in one and the same as its neighbor: where a page below
       something new is moved by a part of a pixel, spaces round to one more
       or one less. A line gone from 1 px to 2 looks the same, so only the
       background's go unsaid. */
    const alike = (h, y) => y >= 0 && (h[y] === h[y - 1] || h[y] === h[y + 1]);
    const rounded = (n) =>
    {
        const [y, z] = rows[n], lone = (r) => !r || r[0] >= 0 && r[1] >= 0;
        return (y < 0 ? alike(hb, z) : z < 0 && alike(ha, y)) && lone(rows[n - 1]) && lone(rows[n + 1]);
    };

    const across = Math.ceil(width / CELL);
    const count = (rows, skip) =>
    {
        const lines = Math.ceil(rows.length / CELL), cells = new Uint32Array(across * lines);
        /* Where in each line of cells there's more than one color: what's put
           in is as wide as what's drawn in it, not as the page. */
        const drawn = Array.from({ length: lines }, () => [across, -1]);
        /* And which side what differs is from: 1, 2, or 3 for both, and 0 for
           nothing but `empty' rows, of the page's background. */
        const sides = new Uint8Array(lines), empty = new Uint8Array(lines);
        let pixels = 0, half = null;
        for (const [n, [y, z]] of rows.entries())
        {
            const side = y >= 0 && z >= 0 || !(y < 0 ? blank(b, hb, z) : blank(a, ha, y)) ? (y >= 0) | (z >= 0) << 1 : 0;
            if (!side && !skip(n))
            {
                empty[n / CELL | 0]++;
                pixels += width;
                continue;
            }
            for (let x = skip(n) ? width : 0; x < width; x++)
            {
                if (y >= 0 && z >= 0 && !a.data[y * width + x] !== !b.data[z * width + x])
                {
                    half ??= [x, z, x, z];
                    half = [Math.min(half[0], x), Math.min(half[1], z), Math.max(half[2], x), Math.max(half[3], z)];
                }
                if (y < 0 || z < 0 || !near(a.data[y * width + x], b.data[z * width + x]))
                {
                    const line = n / CELL | 0, c = x / CELL | 0;
                    pixels++;
                    cells[line * across + c]++;
                    sides[line] |= side;
                    if (y >= 0 && z >= 0 || (y < 0 ? b.data[z * width + x] !== b.data[z * width] : a.data[y * width + x] !== a.data[y * width]))
                        drawn[line] = [Math.min(drawn[line][0], c), Math.max(drawn[line][1], c)];
                }
            }
        }
        return { rows, cells, drawn, sides, empty, pixels, half };
    };
    let found = count(rows, rounded), rounding = [...rows.keys()].filter((n) => rounded(n) && !(rows[n][0] < 0 ? blank(b, hb, rows[n][1]) : blank(a, ha, rows[n][0])));
    /* With nothing else, a pixel more is the change. */
    if (!found.pixels)
        [found, rounding] = [count(rows, () => false), []];
    /* A mask that's wider on one side makes its rows match others. */
    if (found.pixels && a.height === b.height)
    {
        const straight = count(Array.from(ha, (_, y) => [y, y]), () => false);
        if (straight.pixels <= found.pixels)
            [found, rounding] = [straight, []];
    }
    const { cells, drawn, sides, empty, pixels, half } = found;
    /* Background between two parts of what's in only one is a part of it too.
       Other such rows are told by the place they're next to, and are none of
       its size. */
    for (let c = 0; c < cells.length; c++)
        if (!sides[c / across | 0])
            cells[c] = empty[c / across | 0] * Math.min(CELL, width - c % across * CELL);
    for (let n = 0, from = 0; n < sides.length; n++)
        if (sides[n])
        {
            if (from && sides[n] !== 3 && sides[from - 1] === sides[n])
                sides.fill(sides[n], from, n);
            from = n + 1;
        }

    const places = [], bare = (c) => !sides[c / across | 0], all = [...cells.keys()].filter((c) => cells[c]);
    for (const c of [...all.filter((c) => !bare(c)), ...all.filter(bare)])
    {
        if (!cells[c])
            continue;
        const own = bare(c);
        let left = across, right = 0, top = cells.length, bottom = 0, count = 0;
        const todo = [c];
        const take = (n) => { count += own || !bare(n) ? cells[n] : 0; cells[n] = 0; };
        take(c);
        while (todo.length)
        {
            const n = todo.pop(), x = n % across, y = n / across | 0;
            if (own || !bare(n))
                [left, right, top, bottom] = [Math.min(left, x), Math.max(right, x), Math.min(top, y), Math.max(bottom, y)];
            for (let v = Math.max(0, y - REACH); v <= y + REACH && v * across < cells.length; v++)
                for (let u = Math.max(0, x - REACH); u <= Math.min(across - 1, x + REACH); u++)
                    if (cells[v * across + u] && (!bare(n) || bare(v * across + u)))
                    {
                        take(v * across + u);
                        todo.push(v * across + u);
                    }
        }
        const ink = drawn.slice(top, bottom + 1).filter(([, to]) => to >= 0);
        if (ink.length)
            [left, right] = [Math.max(left, Math.min(...ink.map(([n]) => n))), Math.min(right, Math.max(...ink.map(([, n]) => n)))];
        const from = top * CELL, to = Math.min(found.rows.length, (bottom + 1) * CELL);
        /* Where it's in only one, the other has a place it would be. */
        const [y, z] = [0, 1].map((side) =>
        {
            const has = found.rows.slice(from, to).map((r) => r[side]).filter((n) => n >= 0);
            const next = () => { let n = from; while (n && found.rows[n - 1][side] < 0) n--; return n && found.rows[n - 1][side] + 1; };
            return { y: has.length ? has[0] : next(), height: has.length };
        });
        places.push({ x: left * CELL, width: Math.min(width, (right + 1) * CELL) - left * CELL, before: y, after: z, pixels: count });
    }
    places.sort((p, q) => q.pixels - p.pixels);
    return { pixels, rounding: rounding.map((n) => found.rows[n].find((y) => y >= 0)), masked: half && { x: half[0], y: half[1], width: half[2] - half[0] + 1, height: half[3] - half[1] + 1 }, places: places.slice(0, most), more: Math.max(0, places.length - most) };
};

/* A PNG with rows of others put over it, each `height' of them from `y' to `to'. */
export const patched = async ({ png, patches }) =>
{
    const read = async (it) => createImageBitmap(await (await fetch(`data:image/png;base64,${it}`)).blob());
    const base64 = (blob) => new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.readAsDataURL(blob); });
    const picture = await read(png), canvas = new OffscreenCanvas(picture.width, picture.height), at = canvas.getContext('2d');
    at.drawImage(picture, 0, 0);
    for (const { png, y, to, height } of patches)
    {
        const from = await read(png);
        at.drawImage(from, 0, y, from.width, height, 0, to, from.width, height);
    }
    return base64(await canvas.convertToBlob());
};

/* Whether a PNG is of one color. */
export const blank = async (png) =>
{
    const picture = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const at = new OffscreenCanvas(picture.width, picture.height).getContext('2d', { willReadFrequently: true });
    at.drawImage(picture, 0, 0);
    return new Uint32Array(at.getImageData(0, 0, picture.width, picture.height).data.buffer).every((p, _, all) => p === all[0]);
};

/* A PNG's width and height, if it's one that can be read whole. */
export const size = async (png) =>
{
    const { width, height } = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    return [width, height];
};

/* A PNG as the smaller of a WebP without loss and one of quality 80, in
   base64, without the color profile Chromium adds; or the PNG again where a
   browser writes no WebP. */
export const smaller = async (png) =>
{
    const picture = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const canvas = new OffscreenCanvas(picture.width, picture.height);
    canvas.getContext('2d', { alpha: false }).drawImage(picture, 0, 0);
    const [whole, lossy] = await Promise.all([1, 0.8].map((quality) => canvas.convertToBlob({ type: 'image/webp', quality })));
    if (whole.type !== 'image/webp')
        return { type: 'png', data: png };

    const file = new Uint8Array(await (whole.size <= lossy.size ? whole : lossy).arrayBuffer()), view = new DataView(file.buffer);
    let from = 12;
    const size = () => 8 + view.getUint32(from + 4, true);
    while (!/^VP8[ L]$/.test(String.fromCharCode(...file.subarray(from, from + 4))))
        from += size() + size() % 2;
    const drawing = file.subarray(from, from + size() + size() % 2), head = new Uint8Array(12);
    head.set(file.subarray(0, 12));
    new DataView(head.buffer).setUint32(4, 4 + drawing.length, true);

    const url = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(new Blob([head, drawing])); });
    return { type: 'webp', data: url.slice(url.indexOf(',') + 1) };
};
