import { decode, scale, toCanvas } from './pixels.js';

const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;

let nextId = 1;

export function isImage(path) {
    return IMAGE_FILE.test(path) && !path.split('/').some((part) => part.startsWith('.'));
}

// **/ also matches no folder at all, so **/x.png catches a top level x.png too
function globRule(glob) {
    const body = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\u0001').replace(/\*\*/g, '\u0002').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')
        .replace(/\u0001/g, '(?:.*/)?').replace(/\u0002/g, '.*');

    return new RegExp(`^${body}$`, 'i');
}

export function ignoreTest(text) {
    const rules = String(text || '').split(/[,\n]/).map((part) => part.trim()).filter(Boolean).map(globRule);

    return (path) => rules.some((rule) => rule.test(path) || rule.test(path.split('/').pop()));
}

export function frameName(path, { keepFolders, stripExtension }) {
    const parts = path.split('/').filter(Boolean);
    const name = keepFolders ? parts.join('/') : parts[parts.length - 1];

    return stripExtension ? name.replace(/\.[^./]+$/, '') : name;
}

export async function loadSprite(file, path) {
    // a dropped file can't be read anymore once it's edited, moved or deleted on disk, and undo and rename save it again
    const blob = new Blob([await file.arrayBuffer()], { type: file.type });
    const image = await decode(blob);

    return { id: nextId++, path, blob, file: file.name || path.split('/').pop(), bytes: file.size, image, source: toCanvas(image), width: image.width, height: image.height, cache: new Map() };
}

function opaqueBounds(data, width, height, threshold) {
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
        const row = y * width * 4;
        for (let x = 0; x < width; x++) {
            const solid = data[row + x * 4 + 3] > threshold;
            minX = solid && x < minX ? x : minX;
            maxX = solid && x > maxX ? x : maxX;
            minY = solid && y < minY ? y : minY;
            maxY = solid && y > maxY ? y : maxY;
        }
    }
    if (maxX < 0) {
        return null;
    }

    return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

function fingerprint(image, bounds) {
    let hash = 0x811c9dc5;
    for (let row = 0; row < bounds.height; row++) {
        const from = ((bounds.y + row) * image.width + bounds.x) * 4;
        hash = hashBytes(hash, image.data.subarray(from, from + bounds.width * 4));
    }

    return `${bounds.width}x${bounds.height}:${(hash >>> 0).toString(16)}`;
}

function hashBytes(hash, bytes) {
    let ret = hash;
    for (const byte of bytes) {
        ret ^= byte;
        ret = Math.imul(ret, 0x01000193);
    }

    return ret;
}

function sameBytes(a, aFrom, b, bFrom, len) {
    for(let idx = 0; idx < len; idx++) {
        if(a[aFrom + idx] !== b[bFrom + idx]) {
            return false;
        }
    }

    return true;
}

export function sameImage(a, b) {
    return a.width === b.width && a.height === b.height && sameBytes(a.image.data, 0, b.image.data, 0, a.image.data.length);
}

// the hash is only 32 bits, so two sprites that share one still get compared pixel by pixel
export function samePixels(a, b) {
    const { width, height } = a.trim;
    if(width !== b.trim.width || height !== b.trim.height) {
        return false;
    }

    for(let row = 0; row < height; row++) {
        const fromA = ((a.trim.y + row) * a.image.width + a.trim.x) * 4;
        const fromB = ((b.trim.y + row) * b.image.width + b.trim.x) * 4;
        if(!sameBytes(a.image.data, fromA, b.image.data, fromB, width * 4)) {
            return false;
        }
    }

    return true;
}

function grow(bounds, margin, width, height) {
    const x = Math.max(0, bounds.x - margin);
    const y = Math.max(0, bounds.y - margin);

    return { x, y, width: Math.min(width, bounds.x + bounds.width + margin) - x, height: Math.min(height, bounds.y + bounds.height + margin) - y };
}

function trimBounds(image, threshold, margin) {
    const found = opaqueBounds(image.data, image.width, image.height, threshold);
    if(!found) {
        return { x: 0, y: 0, width: 1, height: 1 };
    }

    return grow(found, margin, image.width, image.height);
}

export function prepare(sprite, { scale: factor = 1, scaleMode = 'smooth', trim = true, threshold = 0, trimMargin = 0 }) {
    const key = `${factor}|${scaleMode}|${trim}|${threshold}|${trimMargin}`;
    if (sprite.cache.has(key)) {
        return sprite.cache.get(key);
    }
    const image = factor === 1 ? sprite.image : scale(sprite.image, factor, scaleMode);
    const { width, height } = image;
    const bounds = trim ? trimBounds(image, threshold, trimMargin) : { x: 0, y: 0, width, height };
    const ret = { image, sourceW: width, sourceH: height, trim: bounds, hash: fingerprint(image, bounds) };
    sprite.cache.set(key, ret);

    return ret;
}
