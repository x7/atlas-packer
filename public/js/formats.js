import { APP, imageName, pageEntries, findSequences, sequenceName } from './atlas.js';

function json(value, settings) {
    return JSON.stringify(value, null, settings.prettyJson ? 2 : 0);
}

function numbered(settings, idx, count, ext) {
    return count > 1 ? `${settings.name}${idx}.${ext}` : `${settings.name}.${ext}`;
}

function allNames(pages) {
    return pages.flatMap((page) => page.frames.flatMap((frame) => frame.names));
}

function animKey(seq, fallback) {
    return sequenceName(seq) || fallback;
}

// sprite names end up inside string literals, so a name like bob's_01 can't break the code
function str(text) {
    return `'${String(text).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function toHash(entries) {
    return Object.fromEntries(entries.map(({ filename, ...rest }) => [filename, rest]));
}

function sides(box, size) {
    return { left: box.x, top: box.y, right: size.w - box.x - box.w, bottom: size.h - box.y - box.h };
}

function pageMeta(settings, page, idx, count) {
    return { ...APP, image: imageName(settings, idx, count), format: 'RGBA8888', size: { w: page.width, h: page.height }, scale: String(settings.scale) };
}

// --- phaser ---

function atlasFiles(pages, settings) {
    const count = pages.length;
    if(settings.format === 'phaser3') {
        const textures = pages.map((page, idx) => ({
            image: imageName(settings, idx, count), format: 'RGBA8888', size: { w: page.width, h: page.height }, scale: settings.scale,
            frames: pageEntries(page, settings),
        }));

        return [{ name: `${settings.name}.json`, text: json({ textures, meta: APP }, settings) }];
    }

    return pages.map((page, idx) => {
        const entries = pageEntries(page, settings);
        const frames = settings.format === 'hash' ? toHash(entries) : entries;

        return { name: numbered(settings, idx, count, 'json'), text: json({ frames, meta: pageMeta(settings, page, idx, count) }, settings) };
    });
}

// the texture key each frame gets in phaserCode: one multiatlas, or one atlas per page as key0, key1...
function textureKeys(pages, settings) {
    const perPage = settings.format !== 'phaser3' && pages.length > 1;

    return new Map(pages.flatMap((page, idx) => page.frames.flatMap((frame) => frame.names.map((name) => [name, perPage ? settings.name + idx : settings.name]))));
}

function animsName(settings) {
    return `${settings.name}_anims.json`;
}

function animsFile(pages, sequences, settings) {
    const keys = textureKeys(pages, settings);
    const anims = sequences.map((seq) => ({
        key: animKey(seq, settings.name), type: 'frame', frames: seq.names.map((frame) => ({ key: keys.get(frame), frame })), frameRate: settings.animFps || 12, repeat: -1,
    }));

    return { name: animsName(settings), text: json({ anims }, settings) };
}

function phaserFiles(pages, settings) {
    const sequences = findSequences(allNames(pages));
    const files = atlasFiles(pages, settings);

    return sequences.length ? [...files, animsFile(pages, sequences, settings)] : files;
}

function phaserCode(pages, settings) {
    const key = settings.name;
    const count = pages.length;
    const lines = ['// preload()'];
    if(settings.format === 'phaser3') {
        lines.push(`this.load.multiatlas(${str(key)}, ${str(`assets/${key}.json`)}, 'assets/');`);
    }

    if(settings.format !== 'phaser3') {
        lines.push(...pages.map((page, idx) => `this.load.atlas(${str(count > 1 ? key + idx : key)}, ${str('assets/' + imageName(settings, idx, count))}, ${str('assets/' + numbered(settings, idx, count, 'json'))});`));
    }

    const sequences = findSequences(allNames(pages));
    if(sequences.length) {
        const first = textureKeys(pages, settings).get(sequences[0].names[0]);
        lines.push(`this.load.animation(${str(key + '_anims')}, ${str('assets/' + animsName(settings))});`, '',
            '// create()', `this.add.sprite(400, 300, ${str(first)}).play(${str(animKey(sequences[0], key))});`);
    }

    return lines.join('\n');
}

// --- pixi: json hash plus animations, extra pages linked through related_multi_packs ---

function pixiEntry({ pivot, scale9Borders, ...rest }) {
    const ret = { ...rest };
    if(pivot) {
        ret.anchor = pivot;
    }

    if(scale9Borders) {
        ret.borders = sides(scale9Borders, rest.sourceSize);
    }

    return ret;
}

// pixi builds a sheet's animations from that sheet's own textures, so only animations with every frame on the page
function pixiAnimations(page, sequences, settings) {
    const here = new Set(page.frames.flatMap((frame) => frame.names));

    return Object.fromEntries(sequences
        .filter((seq) => seq.names.every((name) => here.has(name)))
        .map((seq) => [animKey(seq, settings.name), seq.names]));
}

function pixiFiles(pages, settings) {
    const count = pages.length;
    const sequences = findSequences(allNames(pages));

    return pages.map((page, idx) => {
        const entries = pageEntries(page, settings).map(pixiEntry);
        const animations = pixiAnimations(page, sequences, settings);
        const meta = pageMeta(settings, page, idx, count);
        if(idx === 0 && count > 1) {
            meta.related_multi_packs = pages.slice(1).map((_, rest) => numbered(settings, rest + 1, count, 'json'));
        }

        return { name: numbered(settings, idx, count, 'json'), text: json({ frames: toHash(entries), animations, meta }, settings) };
    });
}

function pixiCode(pages, settings) {
    const sequences = findSequences(allNames(pages));
    const first = allNames(pages)[0];
    const lines = [
        "import { Assets, Sprite, AnimatedSprite } from 'pixi.js';",
        '',
        `const sheet = await Assets.load(${str('assets/' + numbered(settings, 0, pages.length, 'json'))});`,
        `const sprite = new Sprite(sheet.textures[${str(first)}]);`,
    ];
    // Assets.load hands back page 0, the other pages are its linkedSheets in related_multi_packs order
    const keys = sequences.map((seq) => animKey(seq, settings.name));
    const listed = pages.map((page) => keys.find((key) => Object.hasOwn(pixiAnimations(page, sequences, settings), key)));
    const idx = listed.findIndex((key) => key !== undefined);
    if(idx >= 0) {
        const from = idx ? `sheet.linkedSheets[${idx - 1}]` : 'sheet';
        // AnimatedSprite steps one frame per 60 fps tick unless told otherwise, so match the preview's frame rate
        lines.push(`const anim = new AnimatedSprite(${from}.animations[${str(listed[idx])}]);`, `anim.animationSpeed = ${settings.animFps || 12} / 60;`, 'anim.play();');
    }

    return lines.join('\n');
}

// --- spine / libgdx .atlas text, offsets are measured from the bottom left ---

function spineSplit(entry) {
    if(!entry.scale9Borders) {
        return [];
    }

    const { left, right, top, bottom } = sides(entry.scale9Borders, entry.sourceSize);

    return [`  split: ${left}, ${right}, ${top}, ${bottom}`];
}

function spineFiles(pages, settings) {
    const count = pages.length;
    const lines = [];
    pages.forEach((page, idx) => {
        lines.push(...(idx ? [''] : []), imageName(settings, idx, count), `size: ${page.width}, ${page.height}`, 'format: RGBA8888', 'filter: Linear, Linear', 'repeat: none', ...(settings.premultiply ? ['pma: true'] : []));
        for(const entry of pageEntries(page, settings)) {
            const { frame, spriteSourceSize: trim, sourceSize: orig } = entry;
            lines.push(entry.filename, `  rotate: ${entry.rotated}`, `  xy: ${frame.x}, ${frame.y}`, `  size: ${frame.w}, ${frame.h}`,
                ...spineSplit(entry), `  orig: ${orig.w}, ${orig.h}`, `  offset: ${trim.x}, ${orig.h - trim.y - trim.h}`, '  index: -1');
        }
    });

    return [{ name: `${settings.name}.atlas`, text: lines.join('\n') + '\n' }];
}

function spineCode(pages, settings) {
    return [
        `// Spine: put ${settings.name}.atlas next to your skeleton and the page images`,
        `// libGDX:`,
        `TextureAtlas atlas = new TextureAtlas(Gdx.files.internal("${settings.name}.atlas"));`,
        `Sprite sprite = atlas.createSprite(${JSON.stringify(allNames(pages)[0])});`,
    ].join('\n');
}

// --- godot 4: one AtlasTexture .tres per sprite, the texture path is relative so the folder can go anywhere ---

function godotTres(entry, image) {
    const { frame, spriteSourceSize: trim, sourceSize: orig } = entry;
    const up = '../'.repeat(entry.filename.split('/').length);

    return [
        '[gd_resource type="AtlasTexture" load_steps=2 format=3]',
        '',
        `[ext_resource type="Texture2D" path="${up}${image}" id="1"]`,
        '',
        '[resource]',
        'atlas = ExtResource("1")',
        `region = Rect2(${frame.x}, ${frame.y}, ${frame.w}, ${frame.h})`,
        `margin = Rect2(${trim.x}, ${trim.y}, ${orig.w - frame.w}, ${orig.h - frame.h})`,
        '',
    ].join('\n');
}

function godotFiles(pages, settings) {
    const count = pages.length;

    return pages.flatMap((page, idx) => pageEntries(page, settings).map((entry) => ({
        name: `${settings.name}/${entry.filename}.tres`,
        text: godotTres(entry, imageName(settings, idx, count)),
    })));
}

function godotCode(pages, settings) {
    return [
        `# Copy the images and the ${settings.name}/ folder into your project, e.g. res://art/`,
        `$Sprite2D.texture = load(${JSON.stringify(`res://art/${settings.name}/${allNames(pages)[0]}.tres`)})`,
    ].join('\n');
}

// --- unity: TexturePacker's .tpsheet, read by the free TexturePacker Importer. y runs bottom up ---

function round(value) {
    return String(Math.round(value * 1e6) / 1e6);
}

function unityName(name) {
    return name.replace(/%/g, '%25').replace(/#/g, '%23').replace(/:/g, '%3A').replace(/;/g, '%3B').replace(/[\\/]/g, '-');
}

function unityLine(entry, page) {
    const { frame, spriteSourceSize: trim, sourceSize: orig } = entry;
    const pivot = entry.pivot || { x: 0.5, y: 0.5 };
    // pivot is relative to the trimmed rect in unity
    const px = (pivot.x * orig.w - trim.x) / frame.w;
    const py = ((1 - pivot.y) * orig.h - (orig.h - trim.y - trim.h)) / frame.h;

    const { left, right, top, bottom } = entry.scale9Borders ? sides(entry.scale9Borders, orig) : { left: 0, right: 0, top: 0, bottom: 0 };

    return `${unityName(entry.filename)};${frame.x};${page.height - frame.y - frame.h};${frame.w};${frame.h}; ${round(px)};${round(py)}; ${left};${right};${top};${bottom}`;
}

function unityFiles(pages, settings) {
    const count = pages.length;

    return pages.map((page, idx) => {
        const image = imageName(settings, idx, count);
        const entries = pageEntries(page, settings);
        const borders = entries.some((entry) => entry.scale9Borders) ? 'enabled' : 'disabled';
        const head = [
            '#',
            '# Sprite sheet data for Unity.',
            '#',
            '# To import these sprites into your Unity project, download "TexturePackerImporter":',
            '# https://assetstore.unity.com/packages/tools/sprite-management/texturepacker-importer-16641',
            '#',
            `# created with ${APP.app} v${APP.version}`,
            '#',
            ':format=40300',
            `:texture=${image}`,
            `:size=${page.width}x${page.height}`,
            ':pivotpoints=enabled',
            `:borders=${borders}`,
            '',
        ];

        return { name: image.replace(/\.\w+$/, '.tpsheet'), text: [...head, ...entries.map((entry) => unityLine(entry, page))].join('\n') + '\n' };
    });
}

function unityCode(pages, settings) {
    return [
        '// Needs the free TexturePacker Importer from the Unity Asset Store',
        `// Drop the .tpsheet and image files into Assets/, the sprites show up under ${imageName(settings, 0, pages.length)}`,
    ].join('\n');
}

// --- css: trimmed space goes into margins so the element keeps the original size ---

function cssSafe(text) {
    return text.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '-');
}

function cssBase(settings) {
    const base = cssSafe(settings.name);

    return /^-?(\d|$)/.test(base) ? `_${base}` : base;
}

function cssClass(settings, name) {
    return `${cssBase(settings)}-${cssSafe(name)}`;
}

// like cssSafe, but every replaced character keeps its code: hero/run is hero_2frun
function cssCoded(text) {
    return text.replace(/[^\p{L}\p{M}\p{N}_-]/gu, (char) => `_${char.codePointAt(0).toString(16)}`);
}

// hero/run and hero-run both come out as hero-run. the name that needs no change keeps it, the others get the coded one.
// only the names count, not the packing, so a class stays the same when the sprites move around
function cssClasses(pages, settings) {
    const names = [...new Set(allNames(pages))].sort((a, b) => (cssSafe(b) === b) - (cssSafe(a) === a) || (a < b ? -1 : 1));
    const plain = new Set(names.map(cssSafe));
    const taken = new Set();

    return new Map(names.map((name) => {
        let safe = cssSafe(name);
        if(taken.has(safe)) {
            safe = cssCoded(name);
            while(taken.has(safe) || plain.has(safe)) {
                safe += '_';
            }
        }

        taken.add(safe);

        return [name, cssClass(settings, safe)];
    }));
}

// says which sprite it is when the class isn't the usual one
function cssNote(settings, name, className) {
    return className === cssClass(settings, name) ? '' : ` /* ${name.replace(/\*\//g, '* /')} */`;
}

function offset(value) {
    return value ? `-${value}px` : '0';
}

function cssRule(settings, entry, image, className) {
    const { frame, spriteSourceSize: trim, sourceSize: orig } = entry;
    const margin = [trim.y, orig.w - trim.x - frame.w, orig.h - trim.y - frame.h, trim.x].map((value) => (value ? value + 'px' : '0')).join(' ');

    return `.${className} { background-image: url(${image}); background-position: ${offset(frame.x)} ${offset(frame.y)}; width: ${frame.w}px; height: ${frame.h}px; margin: ${margin}; }${cssNote(settings, entry.filename, className)}`;
}

function cssFiles(pages, settings) {
    const count = pages.length;
    const classes = cssClasses(pages, settings);
    const rules = pages.flatMap((page, idx) => pageEntries(page, settings).map((entry) => cssRule(settings, entry, imageName(settings, idx, count), classes.get(entry.filename))));
    const base = cssBase(settings);
    const head = [`/* ${APP.app}: use class="${base} ${cssClass(settings, 'name')}" */`, `.${base} { display: inline-block; background-repeat: no-repeat; }`];

    return [{ name: `${settings.name}.css`, text: [...head, ...rules].join('\n') + '\n' }];
}

function cssCode(pages, settings) {
    return [
        `<link rel="stylesheet" href="${settings.name}.css">`,
        '',
        `<span class="${cssBase(settings)} ${cssClasses(pages, settings).get(allNames(pages)[0])}"></span>`,
    ].join('\n');
}

const PHASER = { files: phaserFiles, code: phaserCode, title: 'Phaser code' };

export const FORMATS = {
    phaser3: { label: 'Phaser 3 (multiatlas)', ...PHASER },
    hash: { label: 'JSON Hash (TexturePacker)', ...PHASER },
    array: { label: 'JSON Array (TexturePacker)', ...PHASER },
    pixi: { label: 'Pixi.js', files: pixiFiles, code: pixiCode, title: 'Pixi code' },
    spine: { label: 'Spine / libGDX (.atlas)', files: spineFiles, code: spineCode, title: 'Usage' },
    godot: { label: 'Godot 4 (.tres)', files: godotFiles, code: godotCode, title: 'Godot code' },
    unity: { label: 'Unity (.tpsheet)', files: unityFiles, code: unityCode, title: 'Usage' },
    css: { label: 'CSS sprites', files: cssFiles, code: cssCode, title: 'HTML' },
};

function format(settings) {
    return FORMATS[settings.format] || FORMATS.phaser3;
}

export function dataFiles(pages, settings) {
    return format(settings).files(pages, settings);
}

export function loaderCode(pages, settings) {
    return format(settings).code(pages, settings);
}

export function codeTitle(settings) {
    return format(settings).title;
}
