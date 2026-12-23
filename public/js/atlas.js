import { pack } from './pack.js';
import { prepare, frameName, samePixels } from './sprites.js';
import { blank, blit, stretch, bleed, premultiply, turnRegion } from './pixels.js';

export const IMAGE_TYPES = {
    png: { label: 'PNG (lossless)', mime: 'image/png', ext: 'png' },
    webp: { label: 'WebP (lossy, smaller)', mime: 'image/webp', ext: 'webp', lossy: true },
    jpg: { label: 'JPEG (no transparency)', mime: 'image/jpeg', ext: 'jpg', lossy: true },
};

// Phaser reads frame.pivot and uses it as the default origin for anything using that frame
export const PIVOTS = {
    none: { label: 'Not set' },
    center: { label: 'Center', x: 0.5, y: 0.5 },
    'bottom-center': { label: 'Bottom center', x: 0.5, y: 1 },
    'top-center': { label: 'Top center', x: 0.5, y: 0 },
    'top-left': { label: 'Top left', x: 0, y: 0 },
    'bottom-left': { label: 'Bottom left', x: 0, y: 1 },
};

export function spriteSettingsOf(settings, path) {
    return (settings.spriteSettings && settings.spriteSettings[path]) || {};
}

export function sliceOf(per) {
    const slice = per.slice;

    return slice && (slice.left || slice.top || slice.right || slice.bottom) ? slice : null;
}

const TURNS = { pixi: 'cw', spine: 'ccw' };

export const canRotate = (format) => Boolean(TURNS[format]);

export function rotation(settings) {
    return settings.rotate ? TURNS[settings.format] || null : null;
}

export function placedSize(frame) {
    const { width, height } = frame.prep.trim;

    return frame.rotated ? { width: height, height: width } : { width, height };
}

export function prepareFor(sprite, settings) {
    const sliced = sliceOf(spriteSettingsOf(settings, sprite.path));

    return prepare(sprite, sliced ? { ...settings, trim: false } : settings);
}

export const APP = { app: 'Atlas Packer', version: '1.0.0', url: 'https://github.com/x7/Atlas-Packer' };

// one item per unique sprite, sized with padding and extrude so the packer only sees rectangles
export function collect(sprites, settings) {
    const extrude = settings.extrude;
    const items = new Map();
    for (const sprite of sprites) {
        const sliced = sliceOf(spriteSettingsOf(settings, sprite.path));
        const prep = prepareFor(sprite, settings);
        const name = frameName(sprite.path, settings);
        let key = settings.dedupe ? prep.hash : 'sprite' + sprite.id;
        const member = { name, id: sprite.id, prep, path: sprite.path };
        const twin = items.get(key);
        if(twin && samePixels(twin.prep, prep)) {
            twin.members.push(member);
            twin.rotatable = twin.rotatable && !sliced;
            continue;
        }

        if(twin) {
            key = 'sprite' + sprite.id;
        }

        items.set(key, {
            members: [member], prep, sprite, rotatable: !sliced,
            width: prep.trim.width + extrude * 2 + settings.padding,
            height: prep.trim.height + extrude * 2 + settings.padding,
        });
    }

    return [...items.values()];
}

// plain data in and out so it can run in a worker: [{ width, height, frames: [{ index, x, y }] }]
export function packRects(rects, settings) {
    const indexed = rects.map((rect, index) => ({ width: rect.width, height: rect.height, rotatable: rect.rotatable, index }));

    return pack(indexed, { ...settings, rotate: Boolean(rotation(settings)) }).map((page) => ({
        width: page.width,
        height: page.height,
        frames: page.frames.map(({ item, x, y, rotated }) => ({ index: item.index, x, y, rotated: Boolean(rotated) })),
    }));
}

export function assemble(sprites, items, packed, settings) {
    const extrude = settings.extrude;
    const turn = rotation(settings);
    const pages = packed.map((page) => ({
        width: page.width,
        height: page.height,
        frames: page.frames.map(({ index, x, y, rotated }) => {
            const item = items[index];

            return {
                members: item.members, names: item.members.map((member) => member.name), ids: item.members.map((member) => member.id),
                prep: item.prep, sprite: item.sprite, x: x + extrude, y: y + extrude, rotated: rotated && turn ? turn : false,
            };
        }),
    }));

    return { pages, stats: stats(sprites, pages) };
}

export function build(sprites, settings) {
    const items = collect(sprites, settings);

    return assemble(sprites, items, packRects(items, settings), settings);
}

function stats(sprites, pages) {
    const frames = pages.flatMap((page) => page.frames);
    const used = frames.reduce((sum, frame) => sum + frame.prep.trim.width * frame.prep.trim.height, 0);
    const total = pages.reduce((sum, page) => sum + page.width * page.height, 0);
    const before = sprites.reduce((sum, sprite) => sum + sprite.width * sprite.height, 0);

    return {
        sprites: sprites.length,
        frames: frames.length,
        duplicates: sprites.length - frames.length,
        pages: pages.length,
        fill: total ? used / total : 0,
        pixels: total,
        sourcePixels: before,
    };
}

function extrudeEdges(page, frame, art, extrude) {
    const { image, trim } = art;
    const { x, y } = frame;
    const w = trim.width;
    const h = trim.height;
    const right = trim.x + w - 1;
    const bottom = trim.y + h - 1;
    const strips = [
        [trim.x, trim.y, w, 1, x, y - extrude, w, extrude],
        [trim.x, bottom, w, 1, x, y + h, w, extrude],
        [trim.x, trim.y, 1, h, x - extrude, y, extrude, h],
        [right, trim.y, 1, h, x + w, y, extrude, h],
        [trim.x, trim.y, 1, 1, x - extrude, y - extrude, extrude, extrude],
        [right, trim.y, 1, 1, x + w, y - extrude, extrude, extrude],
        [trim.x, bottom, 1, 1, x - extrude, y + h, extrude, extrude],
        [right, bottom, 1, 1, x + w, y + h, extrude, extrude],
    ];
    for (const [sx, sy, sw, sh, dx, dy, dw, dh] of strips) {
        stretch(image, sx, sy, sw, sh, page, dx, dy, dw, dh);
    }
}

const BLEED_LAYERS = 16;

function bleedArea(page, frame, settings) {
    const { width, height } = placedSize(frame);
    const grow = settings.extrude + Math.floor(settings.padding / 2);
    const x = Math.max(0, frame.x - grow);
    const y = Math.max(0, frame.y - grow);

    return { x, y, w: Math.min(page.width, frame.x + width + grow) - x, h: Math.min(page.height, frame.y + height + grow) - y };
}

function pixelsOf(frame) {
    const { image, trim } = frame.prep;
    if(!frame.rotated) {
        return { image, trim };
    }

    return { image: turnRegion(image, trim, frame.rotated === 'cw'), trim: { x: 0, y: 0, width: trim.height, height: trim.width } };
}

export function renderPage(page, settings) {
    const out = blank(page.width, page.height);
    for (const frame of page.frames) {
        const art = pixelsOf(frame);
        if (settings.extrude > 0) {
            extrudeEdges(out, frame, art, settings.extrude);
        }
        blit(art.image, art.trim.x, art.trim.y, art.trim.width, art.trim.height, out, frame.x, frame.y);
    }

    // after every sprite is down, so a sprite's colour never spills into its neighbour
    if(settings.bleed) {
        page.frames.forEach((frame) => bleed(out, bleedArea(out, frame, settings), BLEED_LAYERS));
    }

    if(settings.premultiply) {
        premultiply(out);
    }

    return out;
}

export function imageType(settings) {
    return IMAGE_TYPES[settings.imageType] || IMAGE_TYPES.png;
}

export function imageName(settings, index, count) {
    const ext = imageType(settings).ext;

    return count > 1 || settings.format === 'phaser3' ? `${settings.name}${index}.${ext}` : `${settings.name}.${ext}`;
}

function scale9(slice, size, factor) {
    const [left, top, right, bottom] = [slice.left, slice.top, slice.right, slice.bottom].map((value) => Math.round((value || 0) * factor));

    return { x: left, y: top, w: Math.max(0, size.w - left - right), h: Math.max(0, size.h - top - bottom) };
}

export function sourceBox(prep, settings) {
    const { trim, sourceW, sourceH } = prep;
    if(settings.trimMode === 'crop') {
        return { x: 0, y: 0, w: trim.width, h: trim.height };
    }

    return { x: trim.x, y: trim.y, w: sourceW, h: sourceH };
}

export function pivotOf(settings, path) {
    const pivot = PIVOTS[spriteSettingsOf(settings, path).pivot || settings.pivot];

    return pivot && pivot.x !== undefined ? { x: pivot.x, y: pivot.y } : null;
}

function frameEntry(frame, member, settings) {
    const { trim } = member.prep;
    const box = sourceBox(member.prep, settings);
    const ret = {
        filename: member.name,
        frame: { x: frame.x, y: frame.y, w: trim.width, h: trim.height },
        rotated: Boolean(frame.rotated),
        trimmed: trim.width !== box.w || trim.height !== box.h,
        spriteSourceSize: { x: box.x, y: box.y, w: trim.width, h: trim.height },
        sourceSize: { w: box.w, h: box.h },
    };
    const pivot = pivotOf(settings, member.path);
    if(pivot) {
        ret.pivot = pivot;
    }

    const slice = sliceOf(spriteSettingsOf(settings, member.path));
    if(slice) {
        ret.scale9Borders = scale9(slice, ret.sourceSize, settings.scale || 1);
    }

    return ret;
}

export function pageEntries(page, settings) {
    return page.frames.flatMap((frame) => frame.members.map((member) => frameEntry(frame, member, settings)))
        .sort((a, b) => a.filename.localeCompare(b.filename, undefined, { numeric: true }));
}

export function sequenceName(seq) {
    return seq.prefix.replace(/[_\-/. ([]+$/, '');
}

export function findSequences(names) {
    const groups = new Map();
    for (const name of names) {
        // the frame number is the last run of digits, so hero2.walk_01 is frame 1 of hero2.walk
        const match = name.match(/^(.*\D)?(\d+)[)\]]?(\.\w+)?$/);
        if (!match) {
            continue;
        }
        const [, prefix = '', digits, suffix = ''] = match;
        const key = `${prefix}|${suffix}`;
        const group = groups.get(key) || { prefix, suffix, digits: [], names: [] };
        group.digits.push(digits);
        group.names.push(name);
        groups.set(key, group);
    }

    return [...groups.values()].filter((group) => group.digits.length > 1).map((group) => {
        const numbers = group.digits.map(Number);
        const widths = new Set(group.digits.map((text) => text.length));
        const padded = widths.size === 1 && group.digits.some((text) => text.startsWith('0'));

        return {
            prefix: group.prefix, suffix: group.suffix, pad: padded ? group.digits[0].length : 0,
            start: Math.min(...numbers), end: Math.max(...numbers), count: numbers.length,
            names: group.names.slice().sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
        };
    });
}
