export const HEURISTICS = {
    'short-side': 'Best short side fit',
    'long-side': 'Best long side fit',
    area: 'Best area fit',
    'bottom-left': 'Bottom left',
    contact: 'Contact point',
};

const ORDERS = {
    area: (a, b) => b.width * b.height - a.width * a.height,
    'max-side': (a, b) => Math.max(b.width, b.height) - Math.max(a.width, a.height),
    height: (a, b) => b.height - a.height || b.width - a.width,
    width: (a, b) => b.width - a.width || b.height - a.height,
    perimeter: (a, b) => b.width + b.height - (a.width + a.height),
};

function overlaps(a, b) {
    return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function contains(outer, inner) {
    return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

function freeRect(x, y, width, height) {
    return { x, y, width, height, area: width * height };
}

// the parts of a free area that are still free around a new sprite, they can overlap each other
function splitFree(free, used) {
    const right = used.x + used.width;
    const bottom = used.y + used.height;
    const pieces = [];
    if (used.x > free.x) {
        pieces.push(freeRect(free.x, free.y, used.x - free.x, free.height));
    }
    if (right < free.x + free.width) {
        pieces.push(freeRect(right, free.y, free.x + free.width - right, free.height));
    }
    if (used.y > free.y) {
        pieces.push(freeRect(free.x, free.y, free.width, used.y - free.y));
    }
    if (bottom < free.y + free.height) {
        pieces.push(freeRect(free.x, bottom, free.width, free.y + free.height - bottom));
    }

    return pieces;
}

// biggest first, without the ones that are inside another. areas the new sprite didn't touch weren't inside
// another before and can't be now, so only the fresh pieces need checking
function updateFree(free, used) {
    const all = [];
    const fresh = new Set();
    for (const rect of free) {
        if (!overlaps(rect, used)) {
            all.push(rect);
            continue;
        }
        for (const piece of splitFree(rect, used)) {
            all.push(piece);
            fresh.add(piece);
        }
    }

    const kept = [];
    for (const rect of all.sort((a, b) => b.area - a.area)) {
        if (!fresh.has(rect) || !kept.some((big) => contains(big, rect))) {
            kept.push(rect);
        }
    }

    return kept;
}

function addEdge(edges, at, from, to) {
    const list = edges.get(at);
    if (list) {
        list.push(from, to);
        return;
    }

    edges.set(at, [from, to]);
}

// how much of from..to the edges at this position cover
function touching(edges, at, from, to) {
    const list = edges.get(at);
    if (!list) {
        return 0;
    }

    let ret = 0;
    for (let idx = 0; idx < list.length; idx += 2) {
        ret += Math.max(0, Math.min(list[idx + 1], to) - Math.max(list[idx], from));
    }

    return ret;
}

function contactScore(bin, x, y, width, height) {
    let ret = 0;
    ret += x === 0 || x + width === bin.width ? height : 0;
    ret += y === 0 || y + height === bin.height ? width : 0;
    ret += touching(bin.lefts, x + width, y, y + height) + touching(bin.rights, x, y, y + height);
    ret += touching(bin.tops, y + height, x, x + width) + touching(bin.bottoms, y, x, x + width);

    return ret;
}

// two numbers, the second one decides when the first is the same. lower is better
const SCORES = {
    'short-side': [(bin, free, w, h) => Math.min(free.width - w, free.height - h), (bin, free, w, h) => Math.max(free.width - w, free.height - h)],
    'long-side': [(bin, free, w, h) => Math.max(free.width - w, free.height - h), (bin, free, w, h) => Math.min(free.width - w, free.height - h)],
    area: [(bin, free, w, h) => free.area - w * h, (bin, free, w, h) => Math.min(free.width - w, free.height - h)],
    'bottom-left': [(bin, free, w, h) => free.y + h, (bin, free) => free.x],
    contact: [(bin, free, w, h) => -contactScore(bin, free.x, free.y, w, h), () => 0],
};

function createBin(width, height) {
    return { width, height, free: [freeRect(0, 0, width, height)], lefts: new Map(), rights: new Map(), tops: new Map(), bottoms: new Map() };
}

function bestSpot(bin, width, height, heuristic, rotated, start) {
    const [first, second] = SCORES[heuristic];
    let best = start;
    for (const free of bin.free) {
        if (free.width < width || free.height < height) {
            continue;
        }
        const score = first(bin, free, width, height);
        if (best && score > best.score) {
            continue;
        }
        const tie = second(bin, free, width, height);
        if (!best || score < best.score || tie < best.tie) {
            best = { x: free.x, y: free.y, width, height, rotated, score, tie };
        }
    }

    return best;
}

function findSpot(bin, item, heuristic, rotate) {
    const upright = bestSpot(bin, item.width, item.height, heuristic, false, null);
    if(!turns(item, rotate)) {
        return upright;
    }

    return bestSpot(bin, item.height, item.width, heuristic, true, upright);
}

function turns(item, rotate) {
    return rotate && item.rotatable !== false && item.width !== item.height;
}

function placedWidth(frame) {
    return frame.rotated ? frame.item.height : frame.item.width;
}

function placedHeight(frame) {
    return frame.rotated ? frame.item.width : frame.item.height;
}

function fits(item, width, height, rotate) {
    if(item.width <= width && item.height <= height) {
        return true;
    }

    return turns(item, rotate) && item.height <= width && item.width <= height;
}

function place(bin, rect) {
    addEdge(bin.lefts, rect.x, rect.y, rect.y + rect.height);
    addEdge(bin.rights, rect.x + rect.width, rect.y, rect.y + rect.height);
    addEdge(bin.tops, rect.y, rect.x, rect.x + rect.width);
    addEdge(bin.bottoms, rect.y + rect.height, rect.x, rect.x + rect.width);
    bin.free = updateFree(bin.free, rect);
}

// needAll gives up at the first sprite that doesn't fit and returns null
function fillBin(sorted, width, height, heuristic, rotate, needAll) {
    const bin = createBin(width, height);
    const frames = [];
    let area = 0;
    for (const item of sorted) {
        const spot = findSpot(bin, item, heuristic, rotate);
        if (!spot && needAll) {
            return null;
        }
        if (!spot) {
            continue;
        }
        place(bin, spot);
        frames.push({ item, x: spot.x, y: spot.y, rotated: spot.rotated });
        area += item.width * item.height;
    }

    return { frames, area };
}

function sortAll(items) {
    return Object.fromEntries(Object.entries(ORDERS).map(([name, order]) => [name, items.slice().sort(order)]));
}

function extent(frames) {
    const width = Math.max(...frames.map((frame) => frame.x + placedWidth(frame)));
    const height = Math.max(...frames.map((frame) => frame.y + placedHeight(frame)));

    return { width, height };
}

function strategies(heuristic) {
    const heuristics = heuristic && heuristic !== 'auto' ? [heuristic] : Object.keys(HEURISTICS);

    return heuristics.flatMap((name) => Object.keys(ORDERS).map((order) => [name, order]));
}

function bestFill(items, width, height, heuristic, rotate) {
    const sorted = sortAll(items);
    let best = null;
    for (const [name, order] of strategies(heuristic)) {
        const fill = fillBin(sorted[order], width, height, name, rotate, false);
        if (!best || fill.area > best.area) {
            best = fill;
        }
        // nothing later can beat having everything
        if (best.frames.length === items.length) {
            return best;
        }
    }

    return best;
}

function nextPot(value) {
    let ret = 1;
    while (ret < value) {
        ret *= 2;
    }

    return ret;
}

function largestPot(value) {
    let ret = 1;
    while(ret * 2 <= value) {
        ret *= 2;
    }

    return ret;
}

// pot and square pages get rounded up after packing, so shrink the limit first or they end up past the max
function roundTo4(value, up) {
    return (up ? Math.ceil(value / 4) : Math.floor(value / 4)) * 4;
}

function pageLimit(opts) {
    let width = opts.pot ? largestPot(opts.maxWidth) : opts.maxWidth;
    let height = opts.pot ? largestPot(opts.maxHeight) : opts.maxHeight;
    if(opts.multipleOf4) {
        width = roundTo4(width, false);
        height = roundTo4(height, false);
    }

    if(opts.square) {
        width = height = Math.min(width, height);
    }

    return { width, height };
}

function pageSize(frames, options) {
    const used = extent(frames);
    let width = used.width - options.padding + options.border * 2;
    let height = used.height - options.padding + options.border * 2;
    if (options.pot) {
        width = nextPot(width);
        height = nextPot(height);
    }
    if(options.multipleOf4) {
        width = roundTo4(width, true);
        height = roundTo4(height, true);
    }

    if (options.square) {
        width = height = Math.max(width, height);
    }

    return { width, height };
}

function trialSizes(items, maxWidth, maxHeight, rotate) {
    const total = items.reduce((sum, item) => sum + item.width * item.height, 0);
    const shortSide = (item) => Math.min(item.width, item.height);
    const minW = Math.max(...items.map((item) => (turns(item, rotate) ? shortSide(item) : item.width)));
    const minH = Math.max(...items.map((item) => (turns(item, rotate) ? shortSide(item) : item.height)));
    const steps = (min, max) => {
        const ret = new Set([max]);
        for (let size = 16; size < max; size = Math.ceil(size * 1.15)) {
            ret.add(Math.max(min, size));
        }

        return [...ret].filter((size) => size <= max);
    };
    const sizes = [];
    for (const width of steps(minW, maxWidth)) {
        sizes.push(...steps(minH, maxHeight).filter((height) => width * height >= total).map((height) => ({ width, height })));
    }

    const longSide = (size) => Math.max(size.width, size.height);

    return sizes.sort((a, b) => longSide(a) - longSide(b) || a.width * a.height - b.width * b.height);
}

function tightest(items, maxWidth, maxHeight, heuristic, rotate) {
    const sorted = sortAll(items);
    for (const size of trialSizes(items, maxWidth, maxHeight, rotate).slice(0, 60)) {
        for (const [name, order] of strategies(heuristic)) {
            const fill = fillBin(sorted[order], size.width, size.height, name, rotate, true);
            if (fill) {
                return fill;
            }
        }
    }

    return null;
}

export function pack(items, options) {
    const opts = { maxWidth: 2048, maxHeight: 2048, border: 0, padding: 0, pot: false, square: false, fixed: false, multipleOf4: false, heuristic: 'auto', rotate: false, ...options };
    const limit = pageLimit(opts);
    const binWidth = limit.width - opts.border * 2 + opts.padding;
    const binHeight = limit.height - opts.border * 2 + opts.padding;
    const tooBig = items.filter((item) => !fits(item, binWidth, binHeight, opts.rotate));
    if (tooBig.length) {
        const why = limit.width !== opts.maxWidth || limit.height !== opts.maxHeight ? ` (the biggest ${opts.square ? 'square ' : ''}${opts.pot ? 'power of two ' : ''}${opts.multipleOf4 ? 'multiple of 4 ' : ''}page that fits in ${opts.maxWidth}×${opts.maxHeight})` : '';
        throw new Error(`${tooBig.length} sprite(s) are bigger than the ${limit.width}×${limit.height} page${why}`);
    }

    const pages = [];
    let remaining = items.slice();
    while (remaining.length) {
        const fill = tightest(remaining, binWidth, binHeight, opts.heuristic, opts.rotate) || bestFill(remaining, binWidth, binHeight, opts.heuristic, opts.rotate);
        const placed = new Set(fill.frames.map((frame) => frame.item));
        const frames = fill.frames.map((frame) => ({ ...frame, x: frame.x + opts.border, y: frame.y + opts.border }));
        pages.push({ ...(opts.fixed ? limit : pageSize(fill.frames, opts)), frames });
        remaining = remaining.filter((item) => !placed.has(item));
    }

    return pages;
}
