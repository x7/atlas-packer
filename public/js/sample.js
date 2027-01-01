// a few pixel art sprites to try the packer with, drawn from text so there are no image files to ship

const COLORS = {
    k: '#3d3650', w: '#ffffff', r: '#e2434b', R: '#a82a3c', p: '#ff8f8a',
    y: '#ffd24a', Y: '#d98b1f', o: '#fff0a8', b: '#3d7df0', B: '#2450ab', c: '#8fc4ff',
    g: '#4cb563', G: '#2c7f4b', l: '#98e07a', n: '#8a5a3b', N: '#5f3b2a', t: '#b98355',
    s: '#f4bf95', a: '#a9afbd', A: '#737a8c', e: '#dfe3ec',
};

const ITEMS = {
    'items/heart': [
        '..............',
        '..kkk....kkk..',
        '.krrrk..krrrk.',
        'krpprrkkrrrrRk',
        'krpprrrrrrrrRk',
        'krrrrrrrrrrrRk',
        'krrrrrrrrrrRRk',
        '.krrrrrrrrRRk.',
        '..krrrrrrRRk..',
        '...krrrrRRk...',
        '....krrRRk....',
        '.....kRRk.....',
        '......kk......',
    ],
    'items/potion': [
        '....kkkk....',
        '....ktnk....',
        '....kkkk....',
        '....kaek....',
        '....kaek....',
        '...kkaekk...',
        '..kaaaaeek..',
        '.kaaaaaaeek.',
        '.kbbbbbbbbk.',
        'kbbcbbbbbbBk',
        'kbccbbbbbbBk',
        'kbcbbbbbbBBk',
        '.kbbbbbBBBk.',
        '..kkkkkkkk..',
    ],
    'items/sword': [
        '...........kkk',
        '..........keek',
        '.........keeak',
        '........keeak.',
        '.......keeak..',
        '......keeak...',
        '.kk..keeak....',
        'kyyk.keak.....',
        '.kyykeak......',
        '..kyykk.......',
        '..knkyyk......',
        '.knk.kyyk.....',
        'kYk...kk......',
        '.k............',
    ],
    'items/key': [
        '..kkkk..........',
        '.kyyyyk.........',
        'kyokkyYk........',
        'kyk..kYkkkkkkkk.',
        'kyk..kyyyyyyyyYk',
        'kyykkyYkkkYkYkk.',
        '.kyyYYk..kYkYk..',
        '..kkkk....k.k...',
    ],
    'items/gem': [
        '..kkkkkkkk..',
        '.klllggggGk.',
        'kllllggggGGk',
        'kggggggggGGk',
        '.kgglggGGGk.',
        '..kgglgGGk..',
        '...kgggGk...',
        '....kgGk....',
        '.....kk.....',
    ],
};

const BODY = [
    '...kkkkkk...',
    '..krrrrrrk..',
    '.krrrrrrrRk.',
    '.kkkkkkkkkk.',
    '.kssksskssk.',
    '.kssksskssk.',
    '.kssssssssk.',
    '..kkkkkkkk..',
    '.kbbbbbbbBk.',
    'ksbbbbbbbBsk',
    'kskbbbbbBksk',
    '.kkyyyyyykk.',
];

const LEGS = [
    ['..kNNkkNNk..', '..kNNkkNNk..', '..kkkkkkkk..'],
    ['.kNNkkkkNNk.', 'kNNk....kNNk', 'kkk......kkk'],
    ['.kNNk..kNNkk', '.kkk....kkNk', '..........kk'],
    ['..kNNkkNNk..', '..kkkkkkkk..', '............'],
    ['.kNNkkkkNNk.', 'kNNk....kNNk', 'kkk......kkk'],
    ['kkNNk..kNNk.', 'kNkk....kkk.', 'kk..........'],
];

function grid(rows, scale) {
    const canvas = document.createElement('canvas');
    canvas.width = rows[0].length * scale;
    canvas.height = rows.length * scale;
    const ctx = canvas.getContext('2d');
    rows.forEach((row, y) => [...row].forEach((key, x) => {
        if (COLORS[key]) {
            ctx.fillStyle = COLORS[key];
            ctx.fillRect(x * scale, y * scale, scale, scale);
        }
    }));

    return canvas;
}

function padded(rows, pad) {
    const empty = '.'.repeat(rows[0].length + pad * 2);
    const side = '.'.repeat(pad);
    const edge = Array(pad).fill(empty);

    return [...edge, ...rows.map((row) => side + row + side), ...edge];
}

function shape(width, height, colorAt) {
    return Array.from({ length: height }, (_, y) => Array.from({ length: width }, (__, x) => colorAt(x, y)).join(''));
}

function inEllipse(x, y, rx, ry) {
    return (x * x) / (rx * rx) + (y * y) / (ry * ry) <= 1;
}

function coin(half) {
    return shape(14, 14, (px, py) => {
        const x = px - 6.5;
        const y = py - 6.5;
        if (!inEllipse(x, y, half, 6.8)) {
            return '.';
        }
        if (!inEllipse(x, y, half - 1.2, 5.6)) {
            return 'k';
        }
        if (x > half * 0.45) {
            return 'Y';
        }

        return x < -half * 0.3 && y < 0 ? 'o' : 'y';
    });
}

function slime(rx, ry) {
    return shape(20, 16, (px, py) => {
        const x = px - 9.5;
        const y = py - 15;
        if (!inEllipse(x, y, rx, ry)) {
            return '.';
        }
        if (!inEllipse(x, y, rx - 1.1, ry - 1.1) || py === 15) {
            return 'k';
        }
        const eye = Math.abs(Math.abs(x) - 3.5) < 1 && Math.abs(y + ry * 0.42) < 1.6;
        if (eye) {
            return 'k';
        }
        if (x < -rx * 0.2 && y < -ry * 0.68) {
            return 'l';
        }

        return y > -ry * 0.25 ? 'G' : 'g';
    });
}

// the same speckles every time
function noise(x, y, seed) {
    const value = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;

    return value - Math.floor(value);
}

function ground(x, y) {
    return noise(x, y, 2) > 0.82 ? 'N' : 'n';
}

function grass(x, y) {
    const edge = 4 + Math.floor(noise(x, 0, 5) * 3);
    if (y < edge) {
        return noise(x, y, 3) > 0.78 ? 'l' : 'g';
    }

    return y === edge ? 'G' : ground(x, y);
}

function bricks(x, y) {
    const shift = Math.floor(y / 4) % 2 ? 4 : 0;
    if (y % 4 === 3 || (x + shift) % 8 === 7) {
        return 'A';
    }

    return y % 4 === 0 ? 'e' : 'a';
}

function water(x, y) {
    const wave = Math.round(Math.sin((x / 16) * Math.PI * 2) * 1.2);
    if ((y + wave + 16) % 8 === 2) {
        return 'c';
    }

    return y > 11 ? 'B' : 'b';
}

function sprites() {
    const ret = new Map();
    LEGS.forEach((legs, idx) => ret.set(`hero/run_0${idx + 1}`, padded([...BODY, ...legs], 2)));
    [6.8, 5.2, 3, 1.8, 3, 5.2].forEach((half, idx) => ret.set(`coin/spin_0${idx + 1}`, coin(half)));
    [[8, 11], [9, 9.5], [9.8, 8], [9, 9.5]].forEach(([rx, ry], idx) => ret.set(`slime/idle_0${idx + 1}`, slime(rx, ry)));
    Object.entries(ITEMS).forEach(([name, rows]) => ret.set(name, rows));
    Object.entries({ grass, dirt: ground, bricks, water }).forEach(([name, run]) => ret.set(`tiles/${name}`, shape(16, 16, run)));

    return ret;
}

export async function sampleFiles() {
    const jobs = [...sprites()].map(async ([name, rows]) => {
        const blob = await new Promise((resolve) => grid(rows, 4).toBlob(resolve, 'image/png'));
        const file = new File([blob], name.split('/').pop() + '.png', { type: 'image/png' });

        return { file, path: name + '.png' };
    });

    return Promise.all(jobs);
}

// the picture on the start screen, in rows of four. the ones with frames move
const ART = [
    { name: 'hero/run', frames: 6 }, { name: 'coin/spin', frames: 6 }, { name: 'items/heart' }, { name: 'tiles/grass' },
    { name: 'tiles/bricks' }, { name: 'items/potion' }, { name: 'items/sword' }, { name: 'items/key' },
    { name: 'items/gem' }, { name: 'tiles/water' }, { name: 'slime/idle', frames: 4 }, { name: 'tiles/dirt' },
];
const ART_CELL = 20;

// returns a function that draws one step of it
export function makeArt(canvas) {
    const all = sprites();
    const ctx = canvas.getContext('2d');
    const parts = ART.map(({ name, frames }, place) => {
        const names = frames ? Array.from({ length: frames }, (_, idx) => `${name}_0${idx + 1}`) : [name];
        const images = names.map((item) => grid(all.get(item), 1));
        const x = (place % 4) * ART_CELL + Math.floor((ART_CELL - images[0].width) / 2);
        const y = Math.floor(place / 4) * ART_CELL + Math.floor((ART_CELL - images[0].height) / 2);

        return { x, y, images };
    });

    return (step) => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        for (const { x, y, images } of parts) {
            ctx.drawImage(images[step % images.length], x, y);
        }
    };
}
