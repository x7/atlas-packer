import { blank, blit } from './pixels.js';

// splitting a sprite sheet back into frames

const MIN_CELL = 8;

function divisors(size) {
    const ret = [];
    for (let cell = MIN_CELL; cell < size; cell++) {
        if (size % cell === 0) {
            ret.push(cell);
        }
    }

    return ret;
}

function emptyLines(image, count, length, alphaAt) {
    return Array.from({ length: count }, (_, line) => {
        for (let idx = 0; idx < length; idx++) {
            if (image.data[alphaAt(line, idx)] > 0) {
                return false;
            }
        }

        return true;
    });
}

// the smallest size where no cut goes through a picture. a cut is fine when one side of it is empty
function guessSize(empty) {
    const total = empty.length;
    const clear = (cell) => {
        for (let at = cell; at < total; at += cell) {
            if (!empty[at - 1] && !empty[at]) {
                return false;
            }
        }

        return true;
    };

    return divisors(total).find(clear) || total;
}

function gcd(a, b) {
    return b ? gcd(b, a % b) : a;
}

export function guessCell(image) {
    const { width, height } = image;
    const size = {
        width: guessSize(emptyLines(image, width, height, (x, y) => (y * width + x) * 4 + 3)),
        height: guessSize(emptyLines(image, height, width, (y, x) => (y * width + x) * 4 + 3)),
    };
    if (size.width !== width || size.height !== height) {
        return size;
    }

    // tiles touch each other, so there's nothing to see. they're usually square
    const square = gcd(width, height);

    return square >= MIN_CELL && (square < width || square < height) ? { width: square, height: square } : size;
}

function starts(total, cell, margin, spacing) {
    const ret = [];
    for (let at = margin; at + cell <= total - margin; at += cell + spacing) {
        ret.push(at);
    }

    return ret;
}

// row by row, the order people read them in
export function cellsOf(image, { width, height, margin = 0, spacing = 0 }) {
    if (!(width >= 1 && height >= 1)) {
        return [];
    }

    const lefts = starts(image.width, width, margin, spacing);

    return starts(image.height, height, margin, spacing).flatMap((y) => lefts.map((x) => ({ x, y, width, height })));
}

export function isEmpty(image, cell) {
    for (let y = cell.y; y < cell.y + cell.height; y++) {
        for (let x = cell.x; x < cell.x + cell.width; x++) {
            if (image.data[(y * image.width + x) * 4 + 3] > 0) {
                return false;
            }
        }
    }

    return true;
}

export function cut(image, cell) {
    const ret = blank(cell.width, cell.height);
    blit(image, cell.x, cell.y, cell.width, cell.height, ret, 0, 0);

    return ret;
}
