import { HEURISTICS } from './pack.js';
import { isImage, loadSprite, frameName, ignoreTest, sameImage } from './sprites.js';
import { collect, prepareFor, sliceOf, sourceBox, pivotOf, assemble, packRects, renderPage, imageName, imageType, findSequences, sequenceName, spriteSettingsOf, canRotate, placedSize, IMAGE_TYPES, PIVOTS } from './atlas.js';
import { FORMATS, dataFiles, loaderCode, codeTitle } from './formats.js';
import { zip } from './zip.js';
import { guessCell, cellsOf, isEmpty, cut } from './sheet.js';
import { encodePng, toCanvas } from './pixels.js';
import { sampleFiles, makeArt } from './sample.js';
import { listProjects, loadProject, createProject, saveProject, renameProject, revealProject, duplicateProject, deleteProject, putFile, clearOutput, fetchSprite, thumbUrl, watchProject } from './projects.js';

const SETTINGS_KEY = 'atlas-packer:settings';
const LAST_KEY = 'atlas-packer:last-project';
const VIEW_KEY = 'atlas-packer:view';
const WATCH_MS = 1500;

const DEFAULTS = {
    name: 'atlas', format: 'phaser3', imageType: 'png', quality: 92, prettyJson: false,
    maxWidth: 2048, maxHeight: 2048, pot: false, square: false, fixed: false, multipleOf4: false,
    heuristic: 'auto', padding: 2, border: 0, extrude: 0, rotate: false,
    scale: 1, scaleMode: 'smooth', trim: true, threshold: 0, dedupe: true, stripExtension: true, keepFolders: true, pivot: 'none', bleed: false, animFps: 12, halfSize: false, source: '',
    trimMode: 'trim', trimMargin: 0, premultiply: false, ignore: '', spriteSettings: {},
};

const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

const $ = (selector) => document.querySelector(selector);

function withoutProject(settings) {
    return { ...settings, source: '', spriteSettings: {}, origins: undefined };
}

function h(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
        if (key.startsWith('on')) {
            node.addEventListener(key.slice(2), value);
            continue;
        }
        if (value !== false && value !== null && value !== undefined) {
            node.setAttribute(key, value === true ? '' : value);
        }
    }
    node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));

    return node;
}

function icon(name, className = '') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    svg.setAttribute('class', `icon ${className}`.trim());
    svg.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', `#i-${name}`);
    svg.append(use);

    return svg;
}

function iconButton(name, title, onclick) {
    return h('button', { class: 'button flat square small', title, 'aria-label': title, onclick }, icon(name));
}

function dialogOpen() {
    return Boolean(document.querySelector('dialog[open]'));
}

let lastAsk = Promise.resolve();

// resolves to true when the main button is pressed, anything else that closes it is a no.
// one at a time, two drops can both have a question
function ask(title, text, okLabel, { cancel = 'Cancel', danger = true } = {}) {
    const answer = lastAsk.then(() => openAsk({ title, text, okLabel, cancel, danger }));
    lastAsk = answer;

    return answer;
}

function openAsk({ title, text, okLabel, cancel, danger }) {
    const dialog = $('#ask');
    $('#ask-title').textContent = title;
    $('#ask-text').textContent = text;
    $('#ask-ok').textContent = okLabel;
    $('#ask-ok').className = `button ${danger ? 'danger' : 'primary'}`;
    $('#ask-cancel').textContent = cancel;
    dialog.returnValue = '';
    dialog.showModal();
    $('#ask-cancel').focus();

    return new Promise((resolve) => {
        dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
    });
}

class Question extends Error {
    constructor(details) {
        super(details.title);
        this.details = details;
    }
}

// finding a place for new sprites can't stop halfway to wait for an answer, the list could change meanwhile.
// so a question stops it before it has touched anything, and it starts over once there's an answer
async function withAnswers(run) {
    const answers = new Map();
    const question = (details) => {
        const key = details.title + details.text;
        if(!answers.has(key)) {
            throw new Question(details);
        }

        return answers.get(key);
    };
    for(;;) {
        try {
            return run(question);
        } catch(error) {
            if(!(error instanceof Question)) {
                throw error;
            }

            const { title, text, okLabel } = error.details;
            answers.set(title + text, await ask(title, text, okLabel, { cancel: 'Keep both', danger: false }));
        }
    }
}

const store = {
    get(key, fallback) {
        try {
            return { ...fallback, ...JSON.parse(localStorage.getItem(key) || '{}') };
        } catch (error) {
            return { ...fallback };
        }
    },
    set(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch (error) {
        }
    },
};

const state = {
    sprites: [],
    settings: withoutProject(store.get(SETTINGS_KEY, DEFAULTS)),
    view: store.get(VIEW_KEY, { background: 'checker', outlines: true, closed: ['Linked folder'], sort: 'name', list: 'list' }),
    result: null,
    pageImages: [],
    page: 0,
    zoom: 1,
    fitted: false,
    selected: null,
    error: '',
    project: null,
    uploaded: new Map(),
    stamps: new Map(),
    removed: new Set(),
    broken: new Map(),
    unreadable: new Set(),
    sourceError: '',
    loading: false,
    offline: false,
    tab: 'atlas',
    folded: new Set(),
    picked: new Set(),
};

async function readEntry(entry, prefix = '') {
    if (entry.isFile) {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        return [{ file, path: prefix + file.name }];
    }
    const reader = entry.createReader();
    const all = [];
    let batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    while (batch.length) {
        all.push(...batch);
        batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    }
    const nested = await Promise.all(all.map((child) => readEntry(child, prefix + entry.name + '/')));

    return nested.flat();
}

function withoutRoot(path) {
    const parts = path.split('/');

    return parts.length > 1 ? parts.slice(1).join('/') : path;
}

function freeFolder(folder) {
    const base = folder.replace(/^\.+/, '') || 'folder';
    const taken = (name) => state.sprites.some((sprite) => sprite.path.toLowerCase().startsWith(name.toLowerCase() + '/'));
    let idx = 1;
    let name = base;
    while(taken(name)) {
        idx++;
        name = `${base}_${idx}`;
    }

    return name + '/';
}

// sprites that came from folders with this name, one map of file -> path for each folder.
// origins look like run/run_01.png, or run//2/run_01.png for a second folder that's also called run
function foldersNamed(folder) {
    const origins = state.settings.origins || {};
    const ret = new Map();
    for(const sprite of state.sprites) {
        const [, key, file] = /^([^/]+(?:\/\/\d+)?)\/(.+)$/.exec(origins[sprite.path] || '') || [];
        if(key && key.split('//')[0] === folder) {
            ret.set(key, (ret.get(key) || new Map()).set(file, sprite));
        }
    }

    return ret;
}

function newFolderKey(folder) {
    const used = foldersNamed(folder);
    let idx = 1;
    let key = folder;
    while(used.has(key)) {
        idx++;
        key = `${folder}//${idx}`;
    }

    return key;
}

// the browser never says where a folder is, only its name, so two folders with the same name are told apart by
// their images. most of them being the same as last time means it's the same folder, otherwise it has to ask
function sameFolder(sprites, folder, question) {
    const found = [...foldersNamed(folder)].map(([key, files]) => {
        const shared = sprites.filter(({ path }) => files.has(path));
        const changed = shared.filter((sprite) => !sameImage(sprite, files.get(sprite.path)));

        return { key, files, shared: shared.length, changed };
    }).sort((a, b) => (b.shared - b.changed.length) - (a.shared - a.changed.length));
    const overlap = found.filter(({ shared }) => shared);
    if(!overlap.length) {
        return found[0];
    }

    return overlap.find(({ shared, changed }) => changed.length * 2 <= shared) || overlap.find(({ files, changed }) => {
        const [first] = changed.map(({ path }) => files.get(path).path).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        const more = changed.length > 1 ? ` and ${changed.length - 1} more` : '';

        return question({
            title: `Is this the same "${folder}" folder as before?`,
            text: `Its images look different now. Replacing changes ${first}${more}. If it's another folder that has the same name, keep both.`,
            okLabel: 'Replace',
        });
    });
}

// a folder added by itself goes in without its name, unless that would replace sprites from another folder.
// adding the same folder again updates its sprites wherever they went the first time.
// home is where its sprites go when nothing is in the way. returns the name its sprites are remembered by
function placeFolder(sprites, folder, home, question) {
    const origins = state.settings.origins || {};
    const same = sameFolder(sprites, folder, question);
    const another = !same && foldersNamed(folder).size > 0;
    const placed = same ? same.files : new Map();
    const mine = new Set([...placed.values()].map(({ path }) => path));
    const others = new Map(state.sprites.filter(({ path }) => !mine.has(path)).map(({ path }) => [path.toLowerCase(), path]));
    const start = same ? '' : home;
    const clashes = sprites.filter(({ path }) => !placed.has(path)).map(({ path }) => others.get((start + path).toLowerCase())).filter(Boolean);
    const before = [...placed].map(([file, { path }]) => path.slice(0, path.length - file.length)).find(Boolean);
    // projects from before folders were remembered, and images added one by one
    const unknown = !before && !another && clashes.length > 0 && clashes.every((path) => !origins[path]);
    const replace = unknown && question({
        title: `Replace ${clashes.length} sprite${clashes.length === 1 ? '' : 's'}?`,
        text: `"${folder}" has images with the same file name as sprites you already have. If you keep both, the new ones go into ${freeFolder(folder)}`,
        okLabel: 'Replace',
    });
    const prefix = before || (another || (clashes.length && !replace) ? freeFolder(folder) : start);
    const key = same ? same.key : newFolderKey(folder);

    for(const sprite of sprites) {
        sprite.path = placed.has(sprite.path) ? placed.get(sprite.path).path : prefix + sprite.path;
    }

    return key;
}

// loose images only have their file name to go by. the same picture again updates its sprite, a different one asks
// before it replaces anything. two different ones with the same name in one go are both kept
function placeLoose(sprites, question) {
    const exact = new Map(state.sprites.map((sprite) => [sprite.path, sprite]));
    // Hero.png and hero.png are the same file on Windows and Mac
    const lower = new Map(state.sprites.map((sprite) => [sprite.path.toLowerCase(), sprite]));
    const old = (path) => exact.get(path) || lower.get(path.toLowerCase());
    const slot = (path) => old(path) ? old(path).path : path.toLowerCase();
    const placed = new Map();
    const isTaken = (sprite) => (path) => {
        const other = placed.get(slot(path)) || old(path);

        return other ? !sameImage(sprite, other) : state.unreadable.has(path);
    };
    const clashes = sprites.filter((sprite) => old(sprite.path) && !sameImage(sprite, old(sprite.path)));
    const replace = clashes.length > 0 && question(replaceQuestion(clashes, freePath(clashes[0].path, isTaken(clashes[0]))));
    for(const sprite of sprites) {
        const other = old(sprite.path);
        const free = !placed.has(slot(sprite.path)) && (!other || replace || sameImage(sprite, other));
        const path = free ? sprite.path : freePath(sprite.path, isTaken(sprite));
        sprite.path = old(path) ? old(path).path : path;
        placed.set(slot(path), sprite);
    }
}

function replaceQuestion(clashes, renamed) {
    const [{ path }] = clashes;
    if(clashes.length === 1) {
        return {
            title: `Replace ${path}?`,
            text: `It's already in the project and the new one looks different. If you keep both, the new one is added as ${renamed}.`,
            okLabel: 'Replace',
        };
    }

    return {
        title: `Replace ${clashes.length} sprites?`,
        text: `These images have the same file names as sprites you already have, like ${path}, but look different. If you keep both, the new ones get a number, like ${renamed}.`,
        okLabel: 'Replace',
    };
}

function rememberOrigins(added) {
    const paths = new Set([...state.sprites.map((sprite) => sprite.path), ...state.unreadable]);
    const kept = Object.entries(state.settings.origins || {}).filter(([path]) => paths.has(path));
    state.settings = { ...state.settings, origins: { ...Object.fromEntries(kept), ...added } };
}

// projects being opened or started, the last one is where the page ends up
const switches = new Set();
// images still being read
const adding = new Set();
// the project the last finished switch went to, '' for a new one
let opened = '';

function addsDone() {
    return Promise.allSettled([...adding]);
}

// images already being read belong to the project that's on screen now, so they go in before it's left
function switchTo(target, run) {
    const done = addsDone().then(run).finally(() => switches.delete(target));
    target.done = done;
    switches.add(target);

    return done;
}

// images added while a project is opening wait for it, its own sprites replace everything on screen when it's done.
// false when some other project ended up open
async function projectReady() {
    const target = [...switches].pop();
    if(!target) {
        return true;
    }

    setStatus('Adding those images as soon as the project is open…');
    while(switches.size) {
        await Promise.allSettled([...switches].map(({ done }) => done));
    }

    return target.id === opened;
}

// adds one folder's sprites, or some loose images when there's no folder
function putSprites(sprites, { folder = '', home = '', pasted = false }, question) {
    if(pasted) {
        renamePasted(sprites);
    } else if(!folder) {
        placeLoose(sprites, question);
    }

    const files = sprites.map((sprite) => sprite.path);
    const key = folder ? placeFolder(sprites, folder, home, question) : '';
    // the same loose picture can be in there twice, one of them is enough
    const added = new Map(sprites.map((sprite) => [sprite.path, sprite]));
    state.sprites = [...state.sprites.filter((sprite) => !added.has(sprite.path)), ...added.values()];
    rememberOrigins(key ? Object.fromEntries(sprites.map((sprite, idx) => [sprite.path, `${key}/${files[idx]}`])) : {});
}

// each group is one folder, or images that aren't in one. paths don't have the folder's own name in them.
// takes a promise too, for a drop that's still being read
async function addGroups(groups) {
    if(switches.size && !await projectReady()) {
        setStatus('Didn\'t add those images, the project they were for isn\'t open. Add them again', true);
        return;
    }

    const task = readGroups(groups);
    adding.add(task);
    await task.finally(() => adding.delete(task));
}

async function readGroups(from) {
    const groups = await from;
    const entries = groups.flatMap((group) => group.entries.map((entry) => ({ ...entry, group })));
    const images = entries.filter(({ path, group }) => isImage((group.home || '') + path));
    const skipped = entries.length - images.length;
    setStatus(`Loading ${images.length} image${images.length === 1 ? '' : 's'}…`);
    const loaded = await Promise.all(images.map(({ file, path }) => loadSprite(file, path).catch(() => null)));
    const good = loaded.filter(Boolean);
    const change = { gone: [], added: [] };
    for(const group of groups) {
        const mine = loaded.filter((sprite, idx) => sprite && images[idx].group === group);
        const part = await withAnswers((question) => {
            const before = state.sprites;
            putSprites(mine, group, question);

            return spriteChange(before, state.sprites);
        });
        change.gone.push(...part.gone);
        change.added.push(...part.added);
    }
    remember(`adding ${countText(change.added.length)}`, change);

    state.sprites.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
    state.fitted = false;
    repack();
    const broken = loaded.length - good.length;
    if (skipped || broken) {
        setStatus(`Added ${good.length}. Skipped ${skipped + broken} file(s) that aren't images or couldn't be read.`);
    }
}

// folder is set when it's the only thing being added
function addFiles(entries, folder = '') {
    return addGroups([{ entries, folder }]);
}

function fromInput(input, folder) {
    const entries = [...input.files].map((file) => ({ file, path: folder ? withoutRoot(file.webkitRelativePath) : file.name }));
    const root = folder && input.files.length ? input.files[0].webkitRelativePath.split('/')[0] : '';
    input.value = '';
    addFiles(entries, root);
}

function freePath(name, isTaken) {
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let idx = 1;
    let path = name;
    while(isTaken(path)) {
        idx++;
        path = `${base}_${idx}${ext}`;
    }

    return path;
}

// everything pasted tends to be called image.png
function renamePasted(sprites) {
    const taken = new Set(state.sprites.map((sprite) => sprite.path));
    for(const sprite of sprites) {
        sprite.path = freePath(sprite.path, (path) => taken.has(path));
        taken.add(sprite.path);
    }
}

function fromPaste(event) {
    if(/^(INPUT|SELECT|TEXTAREA)$/.test(event.target.tagName) || dialogOpen()) {
        return;
    }

    const files = [...event.clipboardData.files].filter((file) => /^image\//.test(file.type));
    if(!files.length) {
        return;
    }

    event.preventDefault();
    addGroups([{ entries: files.map((file) => ({ file, path: isImage(file.name) ? file.name : 'pasted.png' })), pasted: true }]);
}

async function readDrop(items) {
    const nested = await Promise.all(items.map((entry) => readEntry(entry)));

    const folders = items.map((item, idx) => ({ item, entries: nested[idx] })).filter(({ item }) => item.isDirectory);
    const loose = nested.filter((_, idx) => !items[idx].isDirectory).flat();

    return [{ entries: loose }, ...folders.map(({ item, entries }) => ({
        entries: entries.map(({ file, path }) => ({ file, path: withoutRoot(path) })),
        folder: item.name,
        home: items.length > 1 ? item.name + '/' : '',
    }))];
}

function fromDrop(event) {
    const items = [...event.dataTransfer.items].map((item) => item.webkitGetAsEntry && item.webkitGetAsEntry()).filter(Boolean);
    if (!items.length) {
        addFiles([...event.dataTransfer.files].map((file) => ({ file, path: file.name })));
        return;
    }
    addGroups(readDrop(items));
}

function countText(count) {
    return `${count} sprite${count === 1 ? '' : 's'}`;
}

// --- undo: each step says what changed, not how everything looked, so undoing one
// never brings back an old version of a file that was edited on disk since ---

const HISTORY_MAX = 100;
const MERGE_MS = 900;
const history = { done: [], undone: [] };

function spriteChange(before, after) {
    const old = new Set(before);
    const now = new Set(after);

    return { gone: before.filter((sprite) => !now.has(sprite)), added: after.filter((sprite) => !old.has(sprite)) };
}

function settingsChange(before, after) {
    const keys = Object.keys(after).filter((key) => key !== 'origins' && before[key] !== after[key]);
    const pick = (from) => Object.fromEntries(keys.map((key) => [key, from[key]]));

    return keys.length ? { keys: keys.join(), before: pick(before), after: pick(after) } : null;
}

function remember(label, { gone = [], added = [], settings = null }) {
    if(!gone.length && !added.length && !settings) {
        return;
    }

    const last = history.done[history.done.length - 1];
    const now = Date.now();
    history.undone = [];
    // dragging a slider is one step
    if(settings && last && last.settings && last.settings.keys === settings.keys && now - last.time < MERGE_MS) {
        last.settings.after = settings.after;
        last.time = now;
        return;
    }

    history.done = [...history.done, { label, gone, added, settings, time: now }].slice(-HISTORY_MAX);
    renderHistory();
}

function clearHistory() {
    history.done = [];
    history.undone = [];
    renderHistory();
}

function renderHistory() {
    for(const [id, list, word, keys] of [['#undo', history.done, 'Undo', `${MOD} Z`], ['#redo', history.undone, 'Redo', `${MOD} Shift Z`]]) {
        const last = list[list.length - 1];
        $(id).disabled = !last;
        $(id).title = last ? `${word} ${last.label} (${keys})` : `Nothing to ${word.toLowerCase()}`;
    }
}

// returns how many couldn't come back because something else has their name now
function swapSprites(out, back) {
    const gone = new Set(out);
    const leaving = state.sprites.filter((sprite) => gone.has(sprite));
    const staying = state.sprites.filter((sprite) => !gone.has(sprite));
    const taken = new Set([...staying.map(({ path }) => path), ...state.unreadable].map((path) => path.toLowerCase()));
    const fits = back.filter(({ path }) => !taken.has(path.toLowerCase()));
    forget(leaving);
    for(const { path } of fits) {
        // their files may be gone from the project by now, so they're saved again
        state.removed.delete(path);
        state.uploaded.delete(path);
        state.stamps.delete(path);
    }
    state.sprites = [...staying, ...fits].sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));

    return back.length - fits.length;
}

function stepHistory(from, to, word) {
    const step = history[from].pop();
    if(!step || state.loading) {
        if(step) {
            history[from].push(step);
        }

        return;
    }

    const isUndo = from === 'done';
    const skipped = swapSprites(isUndo ? step.added : step.gone, isUndo ? step.gone : step.added);
    if(step.settings) {
        state.settings = { ...state.settings, ...(isUndo ? step.settings.before : step.settings.after) };
        store.set(SETTINGS_KEY, state.settings);
        renderSettings();
    }
    // or the next change would be merged into a step that was undone
    step.time = 0;
    history[to].push(step);
    if(!state.sprites.some((sprite) => sprite.id === state.selected)) {
        state.selected = null;
    }
    renderHistory();
    repack();
    toast(skipped ? `${word} ${step.label}, except ${countText(skipped)} whose name is taken now` : `${word} ${step.label}`, { error: skipped > 0 });
}

function undo() {
    stepHistory('done', 'undone', 'Undid');
}

function redo() {
    stepHistory('undone', 'done', 'Redid');
}

function forget(sprites) {
    for(const sprite of sprites) {
        state.removed.add(sprite.path);
    }
}

function removeSprites(ids) {
    const gone = new Set(ids);
    const leaving = state.sprites.filter((sprite) => gone.has(sprite.id));
    if(!leaving.length) {
        return;
    }

    forget(leaving);
    state.sprites = state.sprites.filter((sprite) => !gone.has(sprite.id));
    if(gone.has(state.selected)) {
        state.selected = null;
    }

    remember(`removing ${countText(leaving.length)}`, { gone: leaving });
    toast(`Removed ${countText(leaving.length)}`, { action: { label: 'Undo', run: undo } });
    repack();
}

function removeSprite(id) {
    removeSprites([id]);
}

// the one that was clicked last, and any picked along with it
function pickedSprites() {
    if(!state.selected) {
        return [];
    }

    return state.sprites.filter((sprite) => sprite.id === state.selected || state.picked.has(sprite.id));
}

function removeSelected() {
    const ids = new Set(pickedSprites().map((sprite) => sprite.id));
    if(!ids.size) {
        return;
    }

    const rows = [...document.querySelectorAll('.sprite-row')].map((row) => Number(row.dataset.id));
    const last = rows.findLastIndex((id) => ids.has(id));
    const next = rows.slice(last + 1)[0] || rows.slice(0, Math.max(0, last)).findLast((id) => !ids.has(id));
    removeSprites(ids);
    if(next) {
        selectSprite(next);
    }
}

function removeShown() {
    const shown = filteredSprites();
    $('#search').value = '';
    removeSprites(shown.map((sprite) => sprite.id));
}

async function clearSprites() {
    const before = opened;
    const count = countText(state.sprites.length);
    const sure = await ask(`Remove ${count}?`, 'This empties the project. The images you added them from stay where they are, and you can still undo it.', 'Remove all');
    if(!sure || opened !== before) {
        return;
    }

    state.unreadable = new Set();
    removeSprites(state.sprites.map((sprite) => sprite.id));
}

async function addSamples() {
    addFiles(await sampleFiles());
}

let packTimer = null;

function repack() {
    clearTimeout(packTimer);
    packTimer = setTimeout(runPack, 60);
}

let packing = null;

function runPack() {
    clearTimeout(packTimer);
    packTimer = null;
    packing = packNow();

    return packing;
}

// exports wait here, or a setting changed right before the click would still go out with the old atlas
async function finishPack() {
    let last = null;
    while(packTimer || packing !== last) {
        last = packTimer ? runPack() : packing;
        await last;
    }

    // the atlas on screen is still the previous project's
    if(state.loading) {
        setStatus(`Still opening ${state.project.name}, try again in a moment`, true);
        return false;
    }

    return Boolean(state.result && state.result.pages.length);
}

let packer = null;
let packId = 0;
const waiting = new Map();

let workerFailed = false;

function packOnPage(rects, settings) {
    try {
        return { pages: packRects(rects, settings) };
    } catch(error) {
        return { error: error.message };
    }
}

// a worker that can't load only says so later through onerror, finish whatever was waiting on it here
function dropWorker() {
    workerFailed = true;
    packer.terminate();
    packer = null;
    for(const [id, job] of waiting) {
        waiting.delete(id);
        job.resolve(packOnPage(job.rects, job.settings));
    }
}

function packInWorker(rects, settings) {
    if(!packer) {
        packer = new Worker(new URL('./pack-worker.js', import.meta.url), { type: 'module' });
        packer.onerror = dropWorker;
        packer.onmessage = ({ data }) => {
            const job = waiting.get(data.id);
            waiting.delete(data.id);
            if(job) {
                job.resolve(data);
            }
        };
    }

    const id = ++packId;
    const plain = rects.map(({ width, height, rotatable }) => ({ width, height, rotatable }));
    packer.postMessage({ id, rects: plain, settings });

    return new Promise((resolve) => waiting.set(id, { resolve, rects: plain, settings }));
}

// no worker when opened from file:// or a very old browser, pack on the page instead
async function packRectsAsync(rects, settings) {
    if(workerFailed) {
        return packOnPage(rects, settings);
    }

    try {
        return await packInWorker(rects, settings);
    } catch(error) {
        return packOnPage(rects, settings);
    }
}

let packRun = 0;

async function packNow() {
    const run = ++packRun;
    const started = performance.now();
    const settings = state.settings;
    const sprites = packable(state.sprites, settings);
    let result = null;
    let error = '';
    if (sprites.length) {
        const items = collect(sprites, settings);
        const packed = await packRectsAsync(items, settings);
        error = packed.error || '';
        result = packed.pages ? assemble(sprites, items, packed.pages, settings) : null;
    }

    // something changed while we were packing, a newer run will finish the job
    if (run !== packRun) {
        return;
    }

    state.error = error;
    state.result = result;
    state.pageImages = result ? renderPages(result.pages, settings) : [];
    if (result) {
        result.ms = Math.round(performance.now() - started);
    }

    if (result && !state.fitted) {
        fitZoom();
        state.fitted = true;
    }

    state.page = Math.min(state.page, Math.max(0, state.pageImages.length - 1));
    renderAll();
    scheduleSave();
}

function renderPages(pages, settings) {
    return pages.map((page) => {
        const image = renderPage(page, settings);
        image.canvas = toCanvas(image);

        return image;
    });
}

function packable(sprites, settings) {
    const ignored = ignoreTest(settings.ignore);

    return sprites.filter((sprite) => !ignored(sprite.path));
}

function nameClashes() {
    const seen = new Map();
    for (const sprite of packable(state.sprites, state.settings)) {
        const name = frameName(sprite.path, state.settings);
        seen.set(name, (seen.get(name) || 0) + 1);
    }

    return [...seen].filter(([, count]) => count > 1).map(([name]) => name);
}

function setStatus(text, isError = false) {
    $('#status').replaceChildren(h('span', { class: isError ? 'error' : '' }, text));
}

const TOAST_MS = 3200;

// for things that just finished, the status line is easy to miss
function toast(text, { error = false, action = null } = {}) {
    const close = () => node.remove();
    const button = action ? h('button', { onclick: () => {
        action.run();
        close();
    } }, action.label) : null;
    const node = h('div', { class: 'toast' + (error ? ' error' : '') }, icon(error ? 'alert' : 'check'), h('span', {}, text), button);
    $('#toasts').replaceChildren(node);
    setTimeout(close, action || error ? TOAST_MS * 2 : TOAST_MS);
}

function copyText(text, message) {
    return navigator.clipboard.writeText(text).then(() => {
        setStatus(message);
        toast('Copied');
    }, () => setStatus('Couldn\'t copy to the clipboard', true));
}

function savedText({ sourcePixels, pixels }) {
    const saved = Math.round((1 - pixels / sourcePixels) * 100);

    return saved > 0 ? `${saved}% fewer pixels than the loose images` : null;
}

function stat(label, value, title) {
    return h('div', { class: 'stat', title }, h('span', {}, label), h('b', {}, value));
}

function formatMemory(pixels) {
    const bytes = pixels * 4;
    if (bytes >= 1048576) {
        return `${(bytes / 1048576).toFixed(1)} MB`;
    }

    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function renderStats() {
    const result = state.result;
    const ready = Boolean(result && result.pages.length);
    for (const id of ['#download-zip', '#download-image', '#download-data', '#publish', '#export-more']) {
        $(id).disabled = !ready;
    }
    $('#clear').disabled = !state.sprites.length;
    $('#stats').hidden = !ready;
    if (!ready) {
        $('#stats').replaceChildren();
        return;
    }

    const page = result.pages[state.page] || result.pages[0];
    const fill = Math.round(result.stats.fill * 100);
    $('#stats').replaceChildren(
        stat('Pages', String(result.stats.pages)),
        stat('Page size', `${page.width}×${page.height}`),
        stat('Space used', `${fill}%`, 'How much of the atlas is covered by sprites'),
        stat('Texture memory', formatMemory(result.stats.pixels), 'What the pages take up on the graphics card, uncompressed'),
        h('div', { class: 'meter' }, h('i', { style: `width: ${fill}%` })));
}

const THUMB_SIZE = 96;

const thumbs = new WeakMap();

function thumbOf(sprite) {
    if (thumbs.has(sprite)) {
        return thumbs.get(sprite);
    }

    const ratio = Math.min(THUMB_SIZE / sprite.width, THUMB_SIZE / sprite.height, 1);
    const thumb = h('canvas', { class: ratio === 1 ? 'pixels' : '' });
    thumb.width = Math.max(1, Math.round(sprite.width * ratio));
    thumb.height = Math.max(1, Math.round(sprite.height * ratio));
    thumb.getContext('2d').drawImage(sprite.source, 0, 0, thumb.width, thumb.height);
    thumbs.set(sprite, thumb);

    return thumb;
}

// shift picks everything in between, ctrl or cmd adds or takes away one
function pickSprite(id, event) {
    if (event.shiftKey && state.selected) {
        const rows = [...document.querySelectorAll('.sprite-row')].map((row) => Number(row.dataset.id));
        const [from, to] = [rows.indexOf(state.selected), rows.indexOf(id)].sort((a, b) => a - b);
        if (from >= 0) {
            setPicked(state.selected, rows.slice(from, to + 1));
            return;
        }
    }
    if ((event.ctrlKey || event.metaKey) && state.selected) {
        const ids = new Set(pickedSprites().map((sprite) => sprite.id));
        if (ids.has(id) && ids.size > 1) {
            ids.delete(id);
            setPicked(ids.has(state.selected) ? state.selected : [...ids][0], ids);
            return;
        }
        setPicked(state.selected, [...ids, id]);
        return;
    }
    selectSprite(id);
}

function setPicked(id, ids) {
    selectSprite(id);
    state.picked = new Set(ids);
    markRows();
    renderSpritePanel();
    queueDraw();
}

function pickAll() {
    const shown = filteredSprites();
    if (shown.length) {
        const first = shown.find((sprite) => sprite.id === state.selected) || shown[0];
        setPicked(first.id, shown.map((sprite) => sprite.id));
    }
}

function markRows() {
    const ids = new Set(pickedSprites().map((sprite) => sprite.id));
    for (const row of document.querySelectorAll('.sprite-row')) {
        row.classList.toggle('selected', ids.has(Number(row.dataset.id)));
    }
}

function spriteRow(sprite, { frameOf, isIgnored, picked }, inFolder = false) {
    const prep = prepareFor(sprite, state.settings);
    const frame = frameOf.get(sprite.id);
    const isDup = frame && frame.sprite.id !== sprite.id;
    const ignored = isIgnored(sprite.path);
    const trimmed = prep.trim.width !== prep.sourceW || prep.trim.height !== prep.sourceH;
    const name = frameName(sprite.path, state.settings);
    const slash = name.lastIndexOf('/') + 1;
    const tip = `${sprite.path}\n${prep.sourceW}×${prep.sourceH}${trimmed ? `, trimmed to ${prep.trim.width}×${prep.trim.height}` : ''}`;
    const remove = (event) => {
        event.stopPropagation();
        removeSprite(sprite.id);
    };

    return h('div', { class: 'sprite-row' + (picked.has(sprite.id) ? ' selected' : '') + (ignored ? ' ignored' : ''), 'data-id': sprite.id, title: tip, onclick: (event) => pickSprite(sprite.id, event), ondblclick: () => copyText(name, `Copied the frame name ${name}`) },
        h('span', { class: 'sprite-thumb' }, thumbOf(sprite)),
        h('span', { class: 'sprite-name' },
            slash && !inFolder ? h('span', { class: 'folder' }, name.slice(0, slash)) : null, name.slice(slash),
            isDup ? h('span', { class: 'tag', title: 'Same pixels as ' + frame.names[0] }, 'same') : null,
            ignored ? h('span', { class: 'tag', title: 'Left out by the Ignore setting' }, 'ignored') : null),
        h('span', { class: 'sprite-meta' + (trimmed ? ' trimmed' : '') }, `${prep.sourceW}×${prep.sourceH}`),
        h('button', { class: 'remove', title: 'Remove (Del)', 'aria-label': `Remove ${name}`, onclick: remove }, icon('x')));
}

// hover and the animation preview ask for these all the time, so build them once per pack
function perResult(build) {
    let cache = { result: undefined, value: null };

    return () => {
        if(cache.result !== state.result) {
            cache = { result: state.result, value: build() };
        }

        return cache.value;
    };
}

function eachFrame(run) {
    const pages = state.result ? state.result.pages : [];
    pages.forEach((page, pageIdx) => page.frames.forEach((frame) => run(frame, pageIdx)));
}

const framesBySprite = perResult(() => {
    const ret = new Map();
    eachFrame((frame, page) => frame.ids.forEach((id) => ret.set(id, { ...frame, page })));

    return ret;
});

const framesByName = perResult(() => {
    const ret = new Map();
    eachFrame((frame, page) => frame.members.forEach((member) => ret.set(member.name, { page, x: frame.x, y: frame.y, rotated: frame.rotated, prep: member.prep, path: member.path })));

    return ret;
});

const animSequences = perResult(() => findSequences([...framesByName().keys()]));

function filterText() {
    return $('#search').value.trim().toLowerCase();
}

function filteredSprites() {
    const filter = filterText();

    return state.sprites.filter((sprite) => !filter || sprite.path.toLowerCase().includes(filter));
}

const SORTS = {
    name: () => 0,
    size: (a, b) => b.width * b.height - a.width * a.height,
};

function renderList() {
    const shown = filteredSprites().sort(SORTS[state.view.sort] || SORTS.name);
    $('#remove-shown').hidden = !filterText() || !shown.length;
    $('#remove-shown').textContent = `Remove ${shown.length} matching`;
    $('#sprite-count').textContent = state.sprites.length ? String(state.sprites.length) : '';
    if (!state.sprites.length) {
        $('#sprite-list').replaceChildren(h('div', { class: 'list-empty' },
            'Your sprites are listed here. Drop images anywhere in the window, or paste one. Already have a sprite sheet? Add it, click it and split it into frames.',
            h('button', { class: 'button', onclick: addSamples }, 'Try sample sprites')));
        return;
    }
    if (!shown.length) {
        $('#sprite-list').replaceChildren(h('div', { class: 'list-empty' }, `Nothing matches "${filterText()}".`));
        return;
    }
    const info = {
        frameOf: framesBySprite(),
        isIgnored: ignoreTest(state.settings.ignore),
        picked: new Set(pickedSprites().map((sprite) => sprite.id)),
    };
    if (state.view.sort !== 'name' || !shown.some((sprite) => folderOf(sprite))) {
        $('#sprite-list').replaceChildren(...shown.map((sprite) => spriteRow(sprite, info)));
        return;
    }

    $('#sprite-list').replaceChildren(...byFolder(shown).flatMap(([folder, sprites]) => folderRows(folder, sprites, info)));
}

function folderOf(sprite) {
    return sprite.path.slice(0, Math.max(0, sprite.path.lastIndexOf('/')));
}

// sprites that aren't in a folder go first
function byFolder(sprites) {
    const ret = new Map([['', []]]);
    for (const sprite of sprites) {
        const folder = folderOf(sprite);
        if (!ret.has(folder)) {
            ret.set(folder, []);
        }
        ret.get(folder).push(sprite);
    }

    return [...ret].filter(([, list]) => list.length);
}

function folderRows(folder, sprites, info) {
    // a filter looks inside closed folders too
    const folded = state.folded.has(folder) && !filterText();
    const rows = folded ? [] : sprites.map((sprite) => spriteRow(sprite, info, Boolean(folder)));
    if (!folder) {
        return rows;
    }

    const head = h('button', { class: 'folder-row' + (folded ? ' folded' : ''), 'aria-expanded': String(!folded), onclick: () => foldFolder(folder, !folded) },
        icon('chevron', 'fold'), icon('folder', 'folder-icon'), h('span', {}, folder), h('small', {}, String(sprites.length)));

    return [head, ...rows];
}

function foldFolder(folder, folded) {
    if (folded) {
        state.folded.add(folder);
    } else {
        state.folded.delete(folder);
    }
    renderList();
}

function showPage(step) {
    const count = state.pageImages.length;
    if(count < 2) {
        return;
    }

    state.page = (state.page + step + count) % count;
    renderAll();
}

function renderTabs() {
    const pages = state.result ? state.result.pages : [];
    if (!pages.length) {
        $('#page-tabs').replaceChildren(h('span', { class: 'tabs-empty' }, 'No pages yet'));
        return;
    }

    $('#page-tabs').replaceChildren(...pages.map((page, idx) => h('button', {
        class: idx === state.page ? 'active' : '',
        onclick: () => {
            state.page = idx;
            renderAll();
        },
    }, `${imageName(state.settings, idx, pages.length)}`, h('span', {}, `${page.width}×${page.height}`))));
}

function fitZoom() {
    const page = state.result && state.result.pages[state.page];
    if (!page) {
        return;
    }
    const viewport = $('#viewport');
    const fit = Math.min((viewport.clientWidth - 56) / page.width, (viewport.clientHeight - 114) / page.height);
    state.zoom = Math.max(0.05, Math.min(4, fit));
}

function setZoom(value, anchor) {
    const view = $('#viewport').getBoundingClientRect();
    const spot = anchor || { x: view.left + view.width / 2, y: view.top + view.height / 2 };
    const before = $('#canvas-wrap').getBoundingClientRect();
    const old = state.zoom;
    state.zoom = Math.max(0.05, Math.min(16, value));
    renderPreview();

    const after = $('#canvas-wrap').getBoundingClientRect();
    $('#viewport').scrollLeft += after.left + (spot.x - before.left) / old * state.zoom - spot.x;
    $('#viewport').scrollTop += after.top + (spot.y - before.top) / old * state.zoom - spot.y;
}

// the wrap is the full zoomed size so scrolling works, the canvas only covers what's on screen.
// a canvas the size of the whole page went past 10000px when zoomed in and ate the gpu
function renderPreview() {
    const source = state.pageImages[state.page]?.canvas;
    const page = state.result && state.result.pages[state.page];
    const wrap = $('#canvas-wrap');
    $('#drop-hint').hidden = Boolean(source);
    $('#drop-error-text').textContent = state.error;
    $('#drop-error').hidden = !state.error;
    $('#drop-zone').hidden = Boolean(state.error);
    $('#engine-section').hidden = Boolean(state.error);
    $('#toolbar').hidden = !source;
    wrap.hidden = !source;
    $('#viewport').className = 'viewport bg-' + state.view.background;
    if (!source) {
        return;
    }

    wrap.style.width = Math.round(page.width * state.zoom) + 'px';
    wrap.style.height = Math.round(page.height * state.zoom) + 'px';
    $('#zoom-label').textContent = Math.round(state.zoom * 100) + '%';
    drawVisible();
    showSelected();
}

function visibleArea() {
    const view = $('#viewport');
    const outer = view.getBoundingClientRect();
    const rect = $('#canvas-wrap').getBoundingClientRect();
    const left = Math.max(rect.left, outer.left + view.clientLeft);
    const top = Math.max(rect.top, outer.top + view.clientTop);
    const right = Math.min(rect.right, outer.left + view.clientLeft + view.clientWidth);
    const bottom = Math.min(rect.bottom, outer.top + view.clientTop + view.clientHeight);

    return { x: Math.floor(left - rect.left), y: Math.floor(top - rect.top), width: Math.max(0, Math.ceil(right - left)), height: Math.max(0, Math.ceil(bottom - top)) };
}

function drawVisible() {
    const source = state.pageImages[state.page]?.canvas;
    const page = state.result && state.result.pages[state.page];
    if (!source || !page) {
        return;
    }

    const canvas = $('#page-canvas');
    const area = visibleArea();
    const dpr = window.devicePixelRatio || 1;
    const zoom = state.zoom;
    canvas.style.left = area.x + 'px';
    canvas.style.top = area.y + 'px';
    canvas.style.width = area.width + 'px';
    canvas.style.height = area.height + 'px';
    canvas.width = Math.round(area.width * dpr);
    canvas.height = Math.round(area.height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = zoom < 1;
    ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, -area.x * dpr, -area.y * dpr);
    ctx.drawImage(source, 0, 0);
    if (state.view.outlines || filterText() || pickedSprites().length > 1) {
        ctx.setTransform(dpr, 0, 0, dpr, -area.x * dpr, -area.y * dpr);
        drawOutlines(ctx, page, zoom, area);
    }
}

let drawQueued = false;

function queueDraw() {
    if (drawQueued) {
        return;
    }

    drawQueued = true;
    requestAnimationFrame(() => {
        drawQueued = false;
        drawVisible();
    });
}

function drawOutlines(ctx, page, zoom, area) {
    const hits = new Set(filterText() ? filteredSprites().map((sprite) => sprite.id) : []);
    const several = pickedSprites();
    const picked = new Set(several.length > 1 ? several.map((sprite) => sprite.id) : []);
    ctx.lineWidth = 1;
    for (const frame of page.frames) {
        const { width, height } = placedSize(frame);
        const x = Math.round(frame.x * zoom);
        const y = Math.round(frame.y * zoom);
        const w = Math.round(width * zoom);
        const h = Math.round(height * zoom);
        // off screen
        if (x > area.x + area.width || y > area.y + area.height || x + w < area.x || y + h < area.y) {
            continue;
        }

        const hit = frame.ids.some((id) => hits.has(id));
        const isPicked = frame.ids.some((id) => picked.has(id));
        if(!hit && !isPicked && !state.view.outlines) {
            continue;
        }

        if(hit || isPicked) {
            ctx.fillStyle = isPicked ? 'rgba(68, 128, 245, 0.16)' : 'rgba(245, 166, 35, 0.35)';
            ctx.fillRect(x, y, w, h);
        }

        ctx.lineWidth = isPicked ? 2 : 1;
        ctx.strokeStyle = hit ? 'rgb(245, 166, 35)' : 'rgba(68, 128, 245, 0.7)';
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    }
}

function renderSettingsCode() {
    const code = $('#loader-code');
    if (!code) {
        return;
    }
    const pages = state.result ? state.result.pages : [];
    code.textContent = pages.length ? loaderCode(pages, state.settings) : '// add some sprites first';
    renderFiles(pages);
}

// building the data files again on every change is slow with lots of sprites, so only while it's on screen
function renderFiles(pages) {
    if (state.tab !== 'code') {
        return;
    }

    const images = pages.map((_, idx) => ({ name: imageName(state.settings, idx, pages.length), type: 'image' }));
    const data = pages.length ? dataFiles(pages, state.settings).map(({ name }) => ({ name, type: 'file' })) : [];
    const files = [...data, ...images];
    const shown = files.slice(0, 12).map(({ name, type }) => h('li', {}, icon(type, type), name));
    const more = files.length > 12 ? h('li', { class: 'hint' }, `and ${files.length - 12} more`) : null;
    $('#export-files').hidden = !files.length;
    $('#file-list').replaceChildren(...[...shown, more].filter(Boolean));
}

function renderStatus() {
    if (state.error) {
        setStatus(state.error, true);
        return;
    }
    if (!state.result) {
        setStatus('PNG, JPEG, GIF, WebP, BMP and AVIF images all work');
        return;
    }
    const stat = state.result.stats;
    const clashes = nameClashes();
    const parts = [
        `${stat.sprites} sprites`,
        stat.duplicates ? `${stat.duplicates} duplicate${stat.duplicates === 1 ? '' : 's'} stored once` : null,
        savedText(stat),
        `packed in ${state.result.ms} ms`,
        clashes.length ? `name clash: ${clashes.slice(0, 3).join(', ')}${clashes.length > 3 ? '…' : ''} (turn on "Keep folders")` : null,
    ];
    setStatus(parts.filter(Boolean).join('  ·  '), clashes.length > 0);
}

function renderAll() {
    renderAnimations();
    renderSpritePanel();
    renderStats();
    renderList();
    renderTabs();
    renderPreview();
    renderSettingsCode();
    renderStatus();
}

function frameAt(event) {
    const page = state.result && state.result.pages[state.page];
    if (!page) {
        return null;
    }
    const rect = $('#canvas-wrap').getBoundingClientRect();
    const x = (event.clientX - rect.left) / state.zoom;
    const y = (event.clientY - rect.top) / state.zoom;

    return page.frames.find((frame) => x >= frame.x && y >= frame.y && x < frame.x + placedSize(frame).width && y < frame.y + placedSize(frame).height) || null;
}

function placeBox(frame, name = '') {
    const box = $('#hover-box');
    const page = state.result && state.result.pages[state.page];
    box.hidden = !frame || !page;
    if (box.hidden) {
        return;
    }
    const scale = state.zoom;
    const size = placedSize(frame);
    box.style.left = frame.x * scale + 'px';
    box.style.top = frame.y * scale + 'px';
    box.style.width = size.width * scale + 'px';
    box.style.height = size.height * scale + 'px';

    // on the right half it grows to the left, or it would make the page scroll
    const isRight = frame.x + size.width / 2 > page.width / 2;
    $('#hover-label').classList.toggle('right', isRight);
    $('#hover-label').replaceChildren(name || frame.names[0], h('small', {}, `${size.width}×${size.height}`));
}

function describe(frame, id) {
    const member = frame.members.find((item) => item.id === id) || frame.members[0];
    const { trim, sourceW, sourceH } = member.prep;
    const others = frame.names.filter((name) => name !== member.name);
    const extra = others.length ? `  ·  also ${others.join(', ')}` : '';
    const turned = frame.rotated ? ' (rotated)' : '';

    return `${member.name}  ·  frame ${frame.x}, ${frame.y}, ${trim.width}×${trim.height}${turned}  ·  source ${sourceW}×${sourceH}, offset ${trim.x}, ${trim.y}${extra}`;
}

function onHover(event) {
    const frame = frameAt(event);
    placeBox(frame);
    if (frame) {
        setStatus(describe(frame));
        return;
    }
    showSelected();
}

function setTab(tab) {
    state.tab = tab;
    for (const button of document.querySelectorAll('#inspector-tabs button')) {
        button.classList.toggle('active', button.dataset.tab === tab);
        button.setAttribute('aria-pressed', String(button.dataset.tab === tab));
    }
    for (const pane of document.querySelectorAll('.pane')) {
        pane.hidden = pane.dataset.pane !== tab;
    }
    playAnimation();
    renderSettingsCode();
}

function unselect() {
    state.selected = null;
    document.querySelectorAll('.sprite-row.selected').forEach((row) => row.classList.remove('selected'));
    placeBox(null);
    queueDraw();
    renderSpritePanel();
    renderStatus();
    if (state.tab === 'sprite') {
        setTab('atlas');
    }
}

function selectSprite(id) {
    const hadMore = state.picked.size > 1;
    state.selected = id;
    state.picked = new Set([id]);
    if (hadMore) {
        queueDraw();
    }
    if (state.tab === 'atlas') {
        setTab('sprite');
    }
    const sprite = state.sprites.find((item) => item.id === id);
    if (sprite && state.folded.has(folderOf(sprite))) {
        foldFolder(folderOf(sprite), false);
    }
    const frame = framesBySprite().get(id);
    if (frame && frame.page !== state.page) {
        state.page = frame.page;
        renderTabs();
        renderStats();
        renderPreview();
    }
    markRows();
    showSelected();
    renderSpritePanel();
}

function showSelected() {
    const frame = state.selected ? framesBySprite().get(state.selected) : null;
    const member = frame && frame.members.find((item) => item.id === state.selected);
    placeBox(frame && frame.page === state.page ? frame : null, member ? member.name : '');
    if (frame) {
        setStatus(describe(frame, state.selected));
    }
}

function moveSelection(step) {
    const rows = [...document.querySelectorAll('.sprite-row')];
    if(!rows.length) {
        return;
    }

    const idx = rows.findIndex((row) => Number(row.dataset.id) === state.selected);
    const next = rows[idx < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, idx + step))];
    selectSprite(Number(next.dataset.id));
    next.scrollIntoView({ block: 'nearest' });
}

const pan = { space: false, drag: null };

function bindPan() {
    const view = $('#viewport');
    window.addEventListener('keydown', (event) => {
        if(event.code !== 'Space' || /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(event.target.tagName)) {
            return;
        }

        event.preventDefault();
        pan.space = true;
        view.classList.add('pan');
    });
    const release = () => {
        pan.space = false;
        pan.drag = null;
        view.classList.remove('pan');
    };
    window.addEventListener('keyup', (event) => {
        if(event.code === 'Space') {
            release();
        }
    });
    window.addEventListener('blur', release);
    view.addEventListener('mousedown', (event) => {
        if(event.button !== 1 && !(event.button === 0 && pan.space)) {
            return;
        }

        event.preventDefault();
        pan.drag = { x: event.clientX, y: event.clientY, left: view.scrollLeft, top: view.scrollTop };
    });
    window.addEventListener('mousemove', (event) => {
        if(!pan.drag) {
            return;
        }

        view.scrollLeft = pan.drag.left - (event.clientX - pan.drag.x);
        view.scrollTop = pan.drag.top - (event.clientY - pan.drag.y);
    });
    window.addEventListener('mouseup', () => {
        pan.drag = null;
    });
}

function focusSelected() {
    const frame = state.selected ? framesBySprite().get(state.selected) : null;
    if(!frame || frame.page !== state.page) {
        return;
    }

    const view = $('#viewport');
    const { width, height } = placedSize(frame);
    state.zoom = Math.max(0.05, Math.min(16, (view.clientWidth - 96) / width, (view.clientHeight - 96) / height));
    renderPreview();

    const wrap = $('#canvas-wrap').getBoundingClientRect();
    const outer = view.getBoundingClientRect();
    view.scrollLeft += wrap.left + (frame.x + width / 2) * state.zoom - (outer.left + view.clientWidth / 2);
    view.scrollTop += wrap.top + (frame.y + height / 2) * state.zoom - (outer.top + view.clientHeight / 2);
}

function onCanvasClick(event) {
    if(pan.space) {
        return;
    }

    const frame = frameAt(event);
    if (!frame) {
        return;
    }
    pickSprite(frame.sprite.id, event);
    document.querySelector(`.sprite-row[data-id="${frame.sprite.id}"]`)?.scrollIntoView({ block: 'nearest' });
}

// every setting has a name on screen, use that for undo
function settingLabel(key) {
    const named = GROUPS.flatMap((group) => [
        ...group.fields.flatMap((field) => (field.keys || [field.key]).map((item) => [item, field.label])),
        ...(group.toggles || []),
    ]).find(([item]) => item === key);

    return named ? named[1].toLowerCase() : 'sprite settings';
}

function changeSettings(next, label) {
    const change = settingsChange(state.settings, next);
    state.settings = next;
    store.set(SETTINGS_KEY, state.settings);
    remember(label, { settings: change });
}

function update(key, value) {
    changeSettings({ ...state.settings, [key]: value }, `the ${settingLabel(key)} change`);
    if(key === 'format' || key === 'imageType' || key === 'source') {
        renderSettings();
    }

    renderPresets();
    repack();
}

async function resetSettings() {
    const before = opened;
    const sure = await ask('Reset every setting?', 'Everything goes back to its default. The atlas name and linked folder stay.', 'Reset');
    if(!sure || opened !== before) {
        return;
    }

    const { name, source, spriteSettings, origins } = state.settings;
    changeSettings({ ...DEFAULTS, name, source, spriteSettings, origins }, 'the settings reset');
    renderSettings();
    repack();
}

const PRESETS = [
    { label: 'Pixel art', icon: 'pixel', title: 'Hard edges stay crisp, and tiles don\'t get seams', settings: { scaleMode: 'fast', extrude: 1, padding: 2, bleed: false, pot: false, multipleOf4: false, halfSize: false } },
    { label: 'Smooth art', icon: 'smooth', title: 'Painted or vector art, without dark outlines when it\'s scaled', settings: { scaleMode: 'smooth', extrude: 0, padding: 2, bleed: true, pot: false, multipleOf4: false, halfSize: false } },
    { label: 'Mobile', icon: 'phone', title: 'Page sizes that phones can compress, plus a half size copy', settings: { scaleMode: 'smooth', extrude: 0, padding: 2, bleed: true, pot: true, multipleOf4: true, halfSize: true } },
];

function applySettings(changes, label) {
    changeSettings({ ...state.settings, ...changes }, label);
    renderSettings();
    repack();
}

function usesPreset(preset) {
    return Object.entries(preset.settings).every(([key, value]) => state.settings[key] === value);
}

function renderPresets() {
    const box = $('#presets');
    if (!box) {
        return;
    }

    box.replaceChildren(...PRESETS.map((preset) => h('button', {
        class: 'preset' + (usesPreset(preset) ? ' active' : ''),
        title: preset.title,
        'aria-pressed': String(usesPreset(preset)),
        onclick: () => applySettings(preset.settings, `the ${preset.label.toLowerCase()} setup`),
    }, icon(preset.icon), preset.label)));
}

const ENGINES = [
    { format: 'phaser3', name: 'Phaser 3', about: 'One file for every page', file: '.json', color: 'violet' },
    { format: 'pixi', name: 'Pixi.js', about: 'Animations included', file: '.json', color: 'pink' },
    { format: 'godot', name: 'Godot 4', about: 'A file for each sprite', file: '.tres', color: 'blue' },
    { format: 'unity', name: 'Unity', about: 'With the free importer', file: '.tpsheet', color: 'teal' },
    { format: 'spine', name: 'Spine, libGDX', about: 'Rotated frames work too', file: '.atlas', color: 'amber' },
    { format: 'css', name: 'Websites', about: 'A class for each sprite', file: '.css', color: 'green' },
];

function renderEngines() {
    $('#engines').replaceChildren(...ENGINES.map((engine) => h('button', {
        class: 'engine' + (state.settings.format === engine.format ? ' active' : ''),
        'aria-pressed': String(state.settings.format === engine.format),
        onclick: () => update('format', engine.format),
    },
    h('span', { class: 'engine-text' }, h('b', {}, engine.name), h('small', {}, engine.about)),
    h('span', { class: 'engine-file', style: `--color: var(--${engine.color})` }, engine.file))));
}

function numberInput(key, min, max) {
    const input = h('input', { type: 'number', min, max, value: state.settings[key] });
    input.addEventListener('change', () => {
        const value = Math.max(min, Math.min(max, Math.round(Number(input.value) || 0)));
        input.value = value;
        update(key, value);
    });

    return input;
}

function paintRange(range) {
    const part = (range.value - range.min) / (range.max - range.min);
    range.style.setProperty('--part', `${part * 100}%`);
}

function sliderInput({ key, label, min, max }) {
    const number = numberInput(key, min, max);
    const range = h('input', { type: 'range', min, max, 'aria-label': label });
    range.value = state.settings[key];
    paintRange(range);
    range.addEventListener('input', () => {
        number.value = range.value;
        paintRange(range);
        update(key, Number(range.value));
    });
    number.addEventListener('change', () => {
        range.value = number.value;
        paintRange(range);
    });

    return h('div', { class: 'slider' }, range, number);
}

const CONTROLS = {
    text(field) {
        const input = h('input', { type: 'text', value: state.settings[field.key], spellcheck: 'false' });
        input.addEventListener('change', () => {
            input.value = input.value.trim().replace(/[^\w.-]+/g, '_').replace(/^\.+/, '') || DEFAULTS[field.key];
            update(field.key, input.value);
        });

        return input;
    },
    path(field) {
        const input = h('input', { type: 'text', value: state.settings[field.key], spellcheck: 'false', placeholder: field.placeholder });
        input.addEventListener('change', () => update(field.key, input.value.trim()));

        return input;
    },
    number: (field) => sliderInput(field),
    select(field) {
        const input = h('select', {}, field.options.map(([value, label]) => h('option', { value: String(value) }, label)));
        input.value = String(state.settings[field.key]);
        input.addEventListener('change', () => update(field.key, field.numeric ? Number(input.value) : input.value));

        return input;
    },
    size: (field) => h('div', { class: 'pair' }, numberInput(field.keys[0], 16, 8192), '×', numberInput(field.keys[1], 16, 8192)),
};

function toggle(key, label, title) {
    const input = h('input', { type: 'checkbox' });
    input.checked = Boolean(state.settings[key]);
    input.addEventListener('change', () => update(key, input.checked));

    return h('label', { class: 'check', title }, h('span', {}, label), input);
}

const GROUPS = [
    { title: 'Output', icon: 'file', color: 'blue', fields: [
        { key: 'name', label: 'Name', type: 'text' },
        { key: 'format', label: 'Data format', type: 'select', options: Object.entries(FORMATS).map(([key, format]) => [key, format.label]) },
        { key: 'imageType', label: 'Image format', type: 'select', options: Object.entries(IMAGE_TYPES).map(([key, type]) => [key, type.label]) },
        { key: 'quality', label: 'Quality', type: 'number', min: 1, max: 100, when: (settings) => imageType(settings).lossy },
    ], toggles: [
        ['prettyJson', 'Readable JSON'],
        ['premultiply', 'Premultiply alpha', 'For Spine and engines that want premultiplied textures. Phaser does this by itself, so leave it off there'],
        ['halfSize', 'Half size copy (@0.5x)', 'Packs everything again at half the scale into name@0.5x files, for phones and low-res screens'],
    ] },
    { title: 'Size', icon: 'size', color: 'green', fields: [
        { keys: ['maxWidth', 'maxHeight'], label: 'Max page', type: 'size' },
    ], toggles: [['pot', 'Power of two sizes', 'Pages are 256, 512, 1024 … wide and high'], ['square', 'Square pages'], ['multipleOf4', 'Multiple of 4 sizes', 'Page width and height divide by 4, which compressed GPU formats like ETC2, DXT and ASTC need'], ['fixed', 'Fixed page size', 'Every page comes out exactly at the max page size instead of shrinking to fit']] },
    { title: 'Layout', icon: 'layout', color: 'violet', fields: [
        { key: 'heuristic', label: 'Algorithm', type: 'select', options: [['auto', 'Best of all (slower)'], ...Object.entries(HEURISTICS)] },
        { key: 'padding', label: 'Padding', type: 'number', min: 0, max: 64 },
        { key: 'border', label: 'Border', type: 'number', min: 0, max: 64 },
        { key: 'extrude', label: 'Extrude', type: 'number', min: 0, max: 16 },
    ], toggles: [
        ['rotate', 'Allow rotation', 'Turns sprites 90° when that packs tighter. Only for formats whose engine draws rotated frames: Pixi and Spine / libGDX', (settings) => canRotate(settings.format)],
    ], hint: 'Padding is space between sprites, border is space at the page edge. Extrude repeats edge pixels outward to stop seams on tiles.' },
    { title: 'Sprites', icon: 'image', color: 'amber', fields: [
        { key: 'scale', label: 'Scale', type: 'select', numeric: true, options: [[1, '100%'], [0.75, '75%'], [0.5, '50%'], [0.25, '25%']] },
        { key: 'scaleMode', label: 'Scale mode', type: 'select', options: [['smooth', 'Smooth'], ['fast', 'Fast (pixel art)']] },
        { key: 'trimMode', label: 'Trim mode', type: 'select', options: [['trim', 'Trim (keep offsets)'], ['crop', 'Crop (drop offsets)']] },
        { key: 'trimMargin', label: 'Trim margin', type: 'number', min: 0, max: 16 },
        { key: 'threshold', label: 'Alpha cut-off', type: 'number', min: 0, max: 254 },
        { key: 'ignore', label: 'Ignore', type: 'path', placeholder: '*_old.png, temp/*' },
        { key: 'pivot', label: 'Pivot point', type: 'select', options: Object.entries(PIVOTS).map(([key, pivot]) => [key, pivot.label]) },
    ], toggles: [
        ['trim', 'Trim transparent edges', 'Phaser puts the offsets back, so trimmed sprites still line up'],
        ['dedupe', 'Store identical sprites once'],
        ['bleed', 'Reduce border artifacts', 'Clear pixels around each sprite take its edge colour, so smoothed or scaled sprites don\'t get dark outlines'],
        ['keepFolders', 'Keep folder names'],
        ['stripExtension', 'Drop file extensions'],
    ], hint: 'Crop drops the empty space for good, the frame becomes the trimmed size. Trim margin keeps that many clear pixels around each trimmed sprite. Ignore takes file patterns like *_old.png or temp/**, separated by commas.' },
    { title: 'Linked folder', icon: 'link', color: 'teal', fields: [
        { key: 'source', label: 'Folder', type: 'path', placeholder: '/home/you/game/art' },
    ], hint: 'Optional. The atlas follows this folder: new, edited and deleted images show up by themselves. Without one, the project\'s own sprites/ folder is watched.' },
];

function section({ title, icon: name, color }, ...body) {
    const closed = state.view.closed.includes(title);
    const node = h('div', { class: 'group' + (closed ? ' closed' : '') });
    const mark = icon(name);
    mark.style.color = `var(--${color})`;
    const head = h('button', { class: 'group-head', 'aria-expanded': String(!closed), onclick: () => {
        const isClosed = node.classList.toggle('closed');
        head.setAttribute('aria-expanded', String(!isClosed));
        state.view.closed = isClosed ? [...state.view.closed, title] : state.view.closed.filter((item) => item !== title);
        store.set(VIEW_KEY, state.view);
    } }, mark, title, icon('chevron', 'fold'));
    node.append(head, h('div', { class: 'group-body' }, ...body));

    return node;
}

function fieldRow(label, control) {
    return h('div', { class: 'field' }, h('label', {}, label), control);
}

// --- animation preview: numbered frames like run_01, run_02 play in the Animation tab ---

const anim = { key: '', timer: null, paused: false, frame: 0 };

function seqKey(seq) {
    return seq.prefix + '|' + seq.suffix;
}

function seqLabel(seq) {
    return `${sequenceName(seq) || 'frames'}${seq.suffix}`;
}

function animBox(frame) {
    const box = sourceBox(frame.prep, state.settings);
    const pivot = pivotOf(state.settings, frame.path) || { x: 0.5, y: 0.5 };

    return { ...box, px: pivot.x * box.w, py: pivot.y * box.h };
}

function drawAnimFrame(canvas, seq, idx) {
    const lookup = framesByName();
    const frames = seq.names.map((name) => lookup.get(name)).filter(Boolean);
    const frame = frames[idx % frames.length];
    if(!frame) {
        return;
    }

    const boxes = frames.map(animBox);
    const before = { x: Math.max(...boxes.map((box) => box.px)), y: Math.max(...boxes.map((box) => box.py)) };
    const width = before.x + Math.max(...boxes.map((box) => box.w - box.px));
    const height = before.y + Math.max(...boxes.map((box) => box.h - box.py));
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
    const fit = Math.min(canvas.width / width, canvas.height / height, 4 * dpr);
    // whole steps when blowing pixel art up, so it stays crisp
    const ratio = fit >= 1 ? Math.floor(fit) : fit;
    const left = Math.round((canvas.width - width * ratio) / 2);
    const top = Math.round((canvas.height - height * ratio) / 2);
    const box = animBox(frame);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = ratio < 1;
    drawFrame(ctx, state.pageImages[frame.page].canvas, frame, left + (before.x - box.px + box.x) * ratio, top + (before.y - box.py + box.y) * ratio, ratio);
}

function drawFrame(ctx, page, frame, dx, dy, ratio) {
    const { trim } = frame.prep;
    const w = trim.width * ratio;
    const h = trim.height * ratio;
    if(!frame.rotated) {
        ctx.drawImage(page, frame.x, frame.y, trim.width, trim.height, dx, dy, w, h);
        return;
    }

    ctx.save();
    ctx.translate(dx + w / 2, dy + h / 2);
    ctx.rotate(frame.rotated === 'cw' ? -Math.PI / 2 : Math.PI / 2);
    ctx.drawImage(page, frame.x, frame.y, trim.height, trim.width, -h / 2, -w / 2, h, w);
    ctx.restore();
}

function playAnimation() {
    clearTimeout(anim.timer);
    const canvas = $('#anim-canvas');
    const seq = animSequences().find((item) => seqKey(item) === anim.key);
    // no size to draw at while the tab is hidden, opening it starts this again
    if(!canvas || !seq || !canvas.clientWidth) {
        return;
    }

    const step = 1000 / (state.settings.animFps || 12);
    if(!anim.paused) {
        anim.frame = Math.floor(performance.now() / step) % seq.names.length;
        anim.timer = setTimeout(playAnimation, step);
    }

    anim.frame = Math.min(anim.frame, seq.names.length - 1);
    drawAnimFrame(canvas, seq, anim.frame);
    renderAnimBar(seq);
}

function renderAnimBar(seq) {
    const range = $('#anim-frame');
    range.max = seq.names.length - 1;
    range.value = anim.frame;
    paintRange(range);
    $('#anim-count').textContent = `${anim.frame + 1} / ${seq.names.length}`;
}

function setPaused(paused) {
    anim.paused = paused;
    const label = paused ? 'Play' : 'Pause';
    $('#anim-play').replaceChildren(icon(paused ? 'play' : 'pause'));
    $('#anim-play').title = label;
    $('#anim-play').setAttribute('aria-label', label);
    playAnimation();
}

function animBar() {
    const range = h('input', { type: 'range', min: 0, max: 1, id: 'anim-frame', 'aria-label': 'Frame' });
    range.addEventListener('input', () => {
        anim.frame = Number(range.value);
        setPaused(true);
    });

    return h('div', { class: 'anim-bar' },
        h('button', { class: 'button square', id: 'anim-play', onclick: () => setPaused(!anim.paused) }, icon('pause')),
        range,
        h('span', { id: 'anim-count' }));
}

function animItem(seq) {
    const key = seqKey(seq);

    return h('button', {
        class: 'anim-item' + (key === anim.key ? ' active' : ''),
        'aria-pressed': String(key === anim.key),
        onclick: () => {
            anim.key = key;
            renderAnimations();
        },
    }, h('span', {}, seqLabel(seq)), h('span', {}, `${seq.count} frames`));
}

function renderAnimations() {
    const box = $('#anim-list');
    if(!box) {
        return;
    }

    const list = animSequences();
    $('#anim-box').hidden = !list.length;
    $('#anim-empty').hidden = list.length > 0;
    if(!list.some((seq) => seqKey(seq) === anim.key)) {
        anim.key = list.length ? seqKey(list[0]) : '';
    }

    box.replaceChildren(...list.map(animItem));
    playAnimation();
}

function setAnimFps(input) {
    const fps = Math.max(1, Math.min(60, Math.round(Number(input.value) || 12)));
    input.value = fps;
    // the preview and the exported anims code both use it, nothing needs packing again
    state.settings = { ...state.settings, animFps: fps };
    store.set(SETTINGS_KEY, state.settings);
    renderSettingsCode();
    scheduleSave();
    playAnimation();
}

function renderAnimPanel() {
    const fps = h('input', { type: 'number', min: 1, max: 60, value: state.settings.animFps || 12, 'aria-label': 'Frame rate' });
    fps.addEventListener('change', () => setAnimFps(fps));
    anim.paused = false;
    $('#anim-panel').replaceChildren(
        h('div', { class: 'pane-body', id: 'anim-box' },
            h('canvas', { class: 'anim-canvas', id: 'anim-canvas' }),
            animBar(),
            fieldRow('Frame rate', fps),
            h('div', { class: 'anim-list', id: 'anim-list' }),
            h('p', { class: 'hint' }, 'The Phaser and Pixi exports use this frame rate too.')),
        h('div', { class: 'pane-body', id: 'anim-empty' },
            h('h3', { class: 'sprite-title' }, 'No animations yet'),
            h('p', { class: 'hint' }, 'Sprites with numbered names, like run_01 and run_02, are found by themselves and play here.')));
}

function setSpriteSetting(path, key, value) {
    const all = { ...(state.settings.spriteSettings || {}) };
    all[path] = { ...(all[path] || {}), [key]: value };
    update('spriteSettings', all);
}

const SIDES = ['left', 'top', 'right', 'bottom'];

function readSlice(inputs) {
    const slice = Object.fromEntries(SIDES.map((side, idx) => [side, Math.max(0, Math.round(Number(inputs[idx].value) || 0))]));
    inputs.forEach((input, idx) => {
        input.value = slice[SIDES[idx]];
    });

    return slice;
}

function sliceInputs(sprite, per) {
    const inputs = SIDES.map((side) => h('input', { type: 'number', min: 0, max: 4096, value: (per.slice && per.slice[side]) || 0, title: side, 'aria-label': side }));
    for(const input of inputs) {
        input.addEventListener('change', () => setSpriteSetting(sprite.path, 'slice', readSlice(inputs)));
    }

    const names = SIDES.map((side) => h('label', {}, side[0].toUpperCase() + side.slice(1)));

    return h('div', { class: 'quad' }, inputs, names);
}

const PREVIEW = { width: 292, height: 190, pad: 18 };

// the sprite with its pivot point and 9-slice borders drawn on top
function drawSpritePreview(sprite) {
    const canvas = $('#sprite-preview');
    const dpr = window.devicePixelRatio || 1;
    const fit = Math.min((PREVIEW.width - PREVIEW.pad * 2) / sprite.width, (PREVIEW.height - PREVIEW.pad * 2) / sprite.height, 8);
    const ratio = fit >= 1 ? Math.floor(fit) : fit;
    const box = { w: sprite.width * ratio, h: sprite.height * ratio };
    box.x = Math.round((PREVIEW.width - box.w) / 2);
    box.y = Math.round((PREVIEW.height - box.h) / 2);
    canvas.width = PREVIEW.width * dpr;
    canvas.height = PREVIEW.height * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.imageSmoothingEnabled = ratio < 1;
    ctx.drawImage(sprite.source, box.x, box.y, box.w, box.h);
    const slice = sliceOf(spriteSettingsOf(state.settings, sprite.path));
    drawSliceGuides(ctx, box, ratio, slice);
    drawStretched(sprite, slice);
    drawPivot(ctx, box, sprite);
}

function drawSliceGuides(ctx, box, ratio, slice) {
    if(!slice) {
        return;
    }

    const lines = [
        [box.x + slice.left * ratio, box.y, 0, box.h],
        [box.x + box.w - slice.right * ratio, box.y, 0, box.h],
        [box.x, box.y + slice.top * ratio, box.w, 0],
        [box.x, box.y + box.h - slice.bottom * ratio, box.w, 0],
    ];
    ctx.strokeStyle = '#4480f5';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 3]);
    for(const [x, y, w, h] of lines) {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + w, y + h);
        ctx.stroke();
    }
    ctx.setLineDash([]);
}

// the same nine parts an engine draws: corners keep their size, the rest stretches
function drawStretched(sprite, slice) {
    const fits = slice && slice.left + slice.right < sprite.width && slice.top + slice.bottom < sprite.height;
    $('#stretch').hidden = !fits;
    if(!fits) {
        return;
    }

    const size = { width: PREVIEW.width, height: 92 };
    const dpr = window.devicePixelRatio || 1;
    const ratio = Math.min(1, size.width / 2 / (slice.left + slice.right + 1), size.height / 1.4 / (slice.top + slice.bottom + 1));
    const canvas = $('#stretch-canvas');
    canvas.width = size.width * dpr;
    canvas.height = size.height * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.imageSmoothingEnabled = state.settings.scaleMode !== 'fast';
    const columns = stretchParts(sprite.width, slice.left, slice.right, size.width, ratio);
    const rows = stretchParts(sprite.height, slice.top, slice.bottom, size.height, ratio);
    for(const row of rows) {
        for(const column of columns) {
            ctx.drawImage(sprite.source, column.from, row.from, column.length, row.length, column.to, row.to, column.size, row.size);
        }
    }
}

function stretchParts(length, before, after, size, ratio) {
    const start = Math.round(before * ratio);
    const end = Math.round(after * ratio);
    const parts = [
        { from: 0, length: before, to: 0, size: start },
        { from: before, length: length - before - after, to: start, size: size - start - end },
        { from: length - after, length: after, to: size - end, size: end },
    ];

    return parts.filter((part) => part.length > 0 && part.size > 0);
}

function drawPivot(ctx, box, sprite) {
    const pivot = pivotOf(state.settings, sprite.path);
    if(!pivot) {
        return;
    }

    // cropped frames are only as big as what's left after trimming
    const { trim, sourceW, sourceH } = prepareFor(sprite, state.settings);
    const area = state.settings.trimMode === 'crop' ? trim : { x: 0, y: 0, width: sourceW, height: sourceH };
    const x = box.x + (area.x + area.width * pivot.x) / sourceW * box.w;
    const y = box.y + (area.y + area.height * pivot.y) / sourceH * box.h;
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#4480f5';
    ctx.stroke();
}

const LINKED_TIP = 'Not with a linked folder, the sprites always match the files in it';

// a name someone typed, as a path that's safe to save
function cleanPath(text) {
    return text.replace(/\\/g, '/').split('/').map((part) => part.trim().replace(/^\.+/, '').replace(/[<>:"|?*\u0000-\u001f]/g, '_')).filter(Boolean).join('/');
}

function splitExtension(path) {
    const [ext] = /\.[^./]+$/.exec(path) || [''];

    return { base: path.slice(0, path.length - ext.length), ext };
}

function pathTaken(path, except = null) {
    const wanted = path.toLowerCase();
    const isSprite = state.sprites.some((sprite) => sprite !== except && sprite.path.toLowerCase() === wanted);

    return isSprite || [...state.unreadable].some((item) => item.toLowerCase() === wanted);
}

function startSpriteRename(sprite) {
    const button = $('#sprite-rename');
    const { base, ext } = splitExtension(sprite.path);
    const input = h('input', { class: 'rename', value: base, spellcheck: 'false', 'aria-label': 'Sprite name' });
    let isDone = false;
    const finish = (keep) => {
        if(isDone) {
            return;
        }

        isDone = true;
        input.replaceWith(button);
        const wanted = cleanPath(input.value);
        const name = wanted.toLowerCase().endsWith(ext.toLowerCase()) ? wanted.slice(0, wanted.length - ext.length) : wanted;
        if(keep && name && name !== base) {
            renameSprite(sprite, name + ext);
        }
    };
    input.addEventListener('keydown', (event) => {
        if(event.key === 'Enter' || event.key === 'Escape') {
            event.stopPropagation();
            finish(event.key === 'Enter');
        }
    });
    input.addEventListener('blur', () => finish(true));
    button.replaceWith(input);
    input.focus();
    input.setSelectionRange(base.lastIndexOf('/') + 1, base.length);
}

function renameSprite(old, path) {
    if(!state.sprites.includes(old)) {
        return;
    }
    // on Mac and Windows both names are the same file, so there's nothing to rename it to
    if(path.toLowerCase() === old.path.toLowerCase()) {
        toast('Change more than the capitals, they count as the same file name', { error: true });
        return;
    }
    if(pathTaken(path, old)) {
        toast(`There's already a sprite called ${path}`, { error: true });
        return;
    }

    const before = state.settings;
    const sprite = { ...old, path, file: path.split('/').pop() };
    const own = before.spriteSettings && before.spriteSettings[old.path];
    const origin = before.origins && before.origins[old.path];
    const next = { ...before };
    if(own) {
        next.spriteSettings = { ...before.spriteSettings, [path]: own };
    }
    if(origin) {
        next.origins = { ...before.origins, [path]: origin };
    }
    state.settings = next;
    store.set(SETTINGS_KEY, state.settings);
    swapSprites([old], [sprite]);
    remember('the new name', { gone: [old], added: [sprite], settings: settingsChange(before, next) });
    repack();
}

// --- splitting a sprite sheet ---

const split = { sprite: null, cells: [], frames: [] };
const SPLIT_MAX = 2000;

function splitNumber(id, min) {
    return Math.max(min, Math.round(Number($(id).value) || 0));
}

function openSplit(sprite) {
    const cell = guessCell(sprite.image);
    split.sprite = sprite;
    $('#split-name').value = splitExtension(sprite.path).base;
    $('#split-width').value = cell.width;
    $('#split-height').value = cell.height;
    $('#split-margin').value = 0;
    $('#split-spacing').value = 0;
    $('#split-skip').checked = true;
    $('#split').showModal();
    renderSplit();
    $('#split-width').focus();
}

function renderSplit() {
    const { image } = split.sprite;
    const all = cellsOf(image, {
        width: splitNumber('#split-width', 0),
        height: splitNumber('#split-height', 0),
        margin: splitNumber('#split-margin', 0),
        spacing: splitNumber('#split-spacing', 0),
    });
    const tooMany = all.length > SPLIT_MAX;
    split.cells = tooMany ? [] : all;
    split.frames = split.cells.filter((cell) => !$('#split-skip').checked || !isEmpty(image, cell));
    drawSplit();

    const count = split.frames.length;
    const skipped = split.cells.length - count;
    const left = skipped ? `, ${skipped} empty one${skipped === 1 ? '' : 's'} left out` : '';
    let info = `${image.width}×${image.height} image, ${split.cells.length} frames${left}. They replace the sheet in the list, and you can undo it.`;
    if(tooMany) {
        info = `That makes ${all.length} frames, the most is ${SPLIT_MAX}. Try a bigger size.`;
    } else if(!count) {
        info = `No frame fits. The image is ${image.width}×${image.height}.`;
    }
    $('#split-info').textContent = info;
    $('#split-ok').disabled = count < 1 || (count === 1 && split.cells.length === 1);
    $('#split-ok').textContent = count > 1 ? `Split into ${count} sprites` : 'Split';
}

function drawSplit() {
    const { sprite, frames } = split;
    const dpr = window.devicePixelRatio || 1;
    const fit = Math.min(460 / sprite.width, 380 / sprite.height, 6);
    const ratio = fit >= 1 ? Math.floor(fit) : fit;
    const canvas = $('#split-canvas');
    const width = Math.max(1, Math.round(sprite.width * ratio));
    const height = Math.max(1, Math.round(sprite.height * ratio));
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.imageSmoothingEnabled = ratio < 1;
    ctx.globalAlpha = 0.3;
    ctx.drawImage(sprite.source, 0, 0, width, height);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = '#4480f5';
    ctx.lineWidth = 1;
    for(const cell of frames) {
        const x = cell.x * ratio;
        const y = cell.y * ratio;
        const w = cell.width * ratio;
        const h = cell.height * ratio;
        ctx.clearRect(x, y, w, h);
        ctx.drawImage(sprite.source, cell.x, cell.y, cell.width, cell.height, x, y, w, h);
        ctx.strokeRect(x + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, h - 1));
    }
}

function runSplit() {
    const { sprite, frames } = split;
    const base = cleanPath($('#split-name').value) || splitExtension(sprite.path).base;
    $('#split').close();
    const task = splitSheet(sprite, frames, base).catch((error) => toast(`Couldn't split it: ${error.message}`, { error: true }));
    // opening another project waits for it, like for images being added
    adding.add(task);
    task.finally(() => adding.delete(task));
}

async function splitSheet(sheet, cells, base) {
    setStatus(`Splitting into ${countText(cells.length)}…`);
    const digits = Math.max(2, String(cells.length).length);
    const loaded = await Promise.all(cells.map(async (cell, idx) => {
        const path = `${base}_${String(idx + 1).padStart(digits, '0')}.png`;
        const bytes = await encodePng(cut(sheet.image, cell));

        return loadSprite(new File([bytes], path.split('/').pop(), { type: 'image/png' }), path);
    }));
    // edited on disk or removed while the frames were being made
    if(!state.sprites.includes(sheet)) {
        toast('The sheet changed meanwhile, split it again', { error: true });
        return;
    }

    const used = new Set();
    for(const sprite of loaded) {
        sprite.path = freePath(sprite.path, (path) => used.has(path.toLowerCase()) || pathTaken(path, sheet));
        used.add(sprite.path.toLowerCase());
    }
    swapSprites([sheet], loaded);
    remember('the split', { gone: [sheet], added: loaded });
    toast(`Split into ${countText(loaded.length)}`, { action: { label: 'Undo', run: undo } });
    state.fitted = false;
    setPicked(loaded[0].id, loaded.map((sprite) => sprite.id));
    repack();
}

function bindSplit() {
    for(const id of ['#split-width', '#split-height', '#split-margin', '#split-spacing', '#split-skip']) {
        $(id).addEventListener('input', renderSplit);
    }
    $('#split').addEventListener('keydown', (event) => {
        if(event.key === 'Enter' && event.target.tagName === 'INPUT' && !$('#split-ok').disabled) {
            event.preventDefault();
            runSplit();
        }
    });
    $('#split-ok').addEventListener('click', runSplit);
    $('#split-close').addEventListener('click', () => $('#split').close());
    closeOnBackdrop($('#split'));
}

function pivotSelect(value, onchange) {
    const options = [['', 'Same as the atlas'], ...Object.entries(PIVOTS).map(([key, item]) => [key, item.label])];
    const select = h('select', { 'aria-label': 'Pivot point' }, options.map(([key, label]) => h('option', { value: key }, label)));
    select.value = value;
    select.addEventListener('change', () => onchange(select.value));

    return select;
}

function setPivots(sprites, pivot) {
    const all = { ...(state.settings.spriteSettings || {}) };
    for(const { path } of sprites) {
        all[path] = { ...(all[path] || {}), pivot };
    }
    update('spriteSettings', all);
}

function renderSeveral(box, sprites) {
    const key = sprites.map((sprite) => sprite.id).join();
    if(box.dataset.id === key) {
        return;
    }

    box.dataset.id = key;
    const pivots = new Set(sprites.map(({ path }) => spriteSettingsOf(state.settings, path).pivot || ''));
    const pivot = pivotSelect('', (value) => setPivots(sprites, value));
    if(pivots.size > 1) {
        pivot.prepend(h('option', { value: 'mixed', disabled: true }, 'Different ones'));
        pivot.value = 'mixed';
    } else {
        pivot.value = [...pivots][0];
    }
    const pictures = sprites.slice(0, 15).map((sprite) => {
        const thumb = thumbOf(sprite);
        const copy = h('canvas', { class: thumb.className });
        copy.width = thumb.width;
        copy.height = thumb.height;
        copy.getContext('2d').drawImage(thumb, 0, 0);

        return h('span', { class: 'sprite-thumb' }, copy);
    });
    const more = sprites.length - pictures.length;
    box.replaceChildren(h('div', { class: 'pane-body' },
        h('div', { class: 'picked-grid' }, pictures, more ? h('span', { class: 'sprite-thumb' }, `+${more}`) : null),
        h('h3', { class: 'sprite-title' }, `${sprites.length} sprites selected`),
        fieldRow('Pivot point', pivot),
        h('div', { class: 'row' }, h('button', { class: 'button', onclick: removeSelected }, icon('trash'), `Remove ${sprites.length}`)),
        h('p', { class: 'hint' }, `Hold Shift to pick everything in between, or ${MOD === '⌘' ? 'Command' : 'Ctrl'} to add one at a time.`)));
}

// where the sprite ended up changes with every pack, the inputs below it stay so typing isn't interrupted
function renderFacts(sprite) {
    drawSpritePreview(sprite);
    const { trim, sourceW, sourceH } = prepareFor(sprite, state.settings);
    const frame = framesBySprite().get(sprite.id);
    const trimmed = trim.width !== sourceW || trim.height !== sourceH;
    const name = frameName(sprite.path, state.settings);
    const others = frame ? frame.names.filter((item) => item !== name) : [];
    const facts = [
        ['Size', `${sourceW}×${sourceH}`],
        ['Trimmed to', trimmed ? `${trim.width}×${trim.height}` : 'Nothing to trim'],
        ['Position', frame ? `${frame.x}, ${frame.y}${frame.rotated ? ', rotated' : ''}` : 'Not in the atlas'],
        ['Page', frame ? `${frame.page + 1} of ${state.result.pages.length}` : null],
        ['Same as', others.length ? others.join(', ') : null],
    ];
    $('#sprite-facts').replaceChildren(...facts.filter(([, value]) => value).flatMap(([label, value]) => [h('dt', {}, label), h('dd', {}, value)]));
}

function renderSpritePanel() {
    const box = $('#sprite-panel');
    const several = pickedSprites();
    if(several.length > 1) {
        renderSeveral(box, several);
        return;
    }

    const sprite = several[0];
    const key = sprite ? `${sprite.id} ${sprite.path}` : 'none';
    if(box.dataset.id === key) {
        if(sprite) {
            renderFacts(sprite);
        }

        return;
    }

    box.dataset.id = key;
    if(!sprite) {
        box.replaceChildren(h('div', { class: 'pane-body' },
            h('h3', { class: 'sprite-title' }, 'No sprite selected'),
            h('p', { class: 'hint' }, 'Click one in the list or on the page to see its details, and to give it its own pivot point or 9-slice borders.')));
        return;
    }

    const per = spriteSettingsOf(state.settings, sprite.path);
    const name = frameName(sprite.path, state.settings);
    const pivot = pivotSelect(per.pivot || '', (value) => setSpriteSetting(sprite.path, 'pivot', value));
    box.replaceChildren(h('div', { class: 'pane-body' },
        h('canvas', { class: 'sprite-preview', id: 'sprite-preview' }),
        h('button', { class: 'sprite-rename', id: 'sprite-rename', title: state.settings.source ? LINKED_TIP : 'Rename', disabled: Boolean(state.settings.source), onclick: () => startSpriteRename(sprite) }, h('span', {}, sprite.path), icon('pencil')),
        h('div', { class: 'row' },
            h('button', { class: 'button', onclick: () => copyText(name, `Copied the frame name ${name}`) }, icon('copy'), 'Copy name'),
            h('button', { class: 'button', title: 'Zoom to this sprite (F)', onclick: focusSelected }, icon('fit'), 'Zoom to it'),
            h('button', { class: 'button', id: 'split-open', title: state.settings.source ? LINKED_TIP : 'For a sprite sheet: cut it into one sprite for each frame', disabled: Boolean(state.settings.source), onclick: () => openSplit(sprite) }, icon('split'), 'Split into frames')),
        h('dl', { class: 'facts', id: 'sprite-facts' }),
        h('div', { class: 'divider' }),
        fieldRow('Pivot point', pivot),
        fieldRow('9-slice', sliceInputs(sprite, per)),
        h('div', { class: 'stretch', id: 'stretch', hidden: true }, h('canvas', { id: 'stretch-canvas' }), h('span', { class: 'hint' }, 'How it looks stretched')),
        h('p', { class: 'hint' }, '9-slice keeps the borders of panels and buttons sharp when they stretch. Values are pixels of the original image. Phaser\'s NineSlice reads them by itself, and these sprites never get trimmed.')));
    renderFacts(sprite);
}

function renderCodePanel() {
    const code = h('pre', { class: 'code', id: 'loader-code' });
    const copy = () => copyText(code.textContent, `${codeTitle(state.settings)} copied to the clipboard`);
    $('#code-panel').replaceChildren(h('div', { class: 'pane-body' },
        h('div', { class: 'pane-title' }, h('h3', {}, codeTitle(state.settings)), h('button', { class: 'button', onclick: copy }, icon('copy'), 'Copy')),
        code,
        h('div', { id: 'export-files' },
            h('div', { class: 'pane-title' }, h('h3', {}, 'Files you get')),
            h('ul', { class: 'file-list', id: 'file-list' }))));
}

function renderSettings() {
    const groups = GROUPS.map((group) => section(group,
        group.fields.filter((field) => !field.when || field.when(state.settings)).map((field) => fieldRow(field.label, CONTROLS[field.type](field))),
        group.toggles ? h('div', { class: 'toggles' }, group.toggles.filter(([, , , when]) => !when || when(state.settings)).map(([key, label, title]) => toggle(key, label, title))) : null,
        group.hint ? h('p', { class: 'hint' }, group.hint) : null));
    const reset = h('button', { class: 'button flat', title: 'Back to the default settings, the name and linked folder stay', onclick: resetSettings }, icon('reset'), 'Reset settings');
    $('#settings').replaceChildren(
        h('div', { class: 'presets' }, h('h3', {}, 'Quick setup'), h('div', { class: 'preset-row', id: 'presets' })),
        ...groups,
        h('div', { class: 'settings-foot' }, reset));
    delete $('#sprite-panel').dataset.id;
    renderAnimPanel();
    renderCodePanel();
    renderPresets();
    renderEngines();
    renderAnimations();
    renderSpritePanel();
    renderSettingsCode();
}

function imageBytes(image) {
    const type = imageType(state.settings);
    if(!type.lossy) {
        return encodePng(image);
    }

    return new Promise((resolve) => image.canvas.toBlob(resolve, type.mime, (state.settings.quality || DEFAULTS.quality) / 100)).then((blob) => blob.arrayBuffer()).then((buffer) => new Uint8Array(buffer));
}

function save(blob, name) {
    const link = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}

async function filesFor(pages, images, settings) {
    const encoder = new TextEncoder();
    const pngs = await Promise.all(images.map(async (image, idx) => ({ name: imageName(settings, idx, pages.length), data: await imageBytes(image) })));
    const data = dataFiles(pages, settings).map((file) => ({ name: file.name, data: encoder.encode(file.text) }));

    return [...data, ...pngs];
}

// like TexturePacker's scaling variants: same sprites, half the scale, its own pages and data
async function halfSizeFiles() {
    const settings = { ...state.settings, scale: state.settings.scale * 0.5, name: state.settings.name + '@0.5x' };
    const sprites = packable(state.sprites, settings);
    const items = collect(sprites, settings);
    const packed = await packRectsAsync(items, settings);
    if(packed.error) {
        return { files: [], skipped: packed.error };
    }

    const { pages } = assemble(sprites, items, packed.pages, settings);

    return { files: await filesFor(pages, renderPages(pages, settings), settings), skipped: '' };
}

async function outputFiles() {
    const files = await filesFor(state.result.pages, state.pageImages, state.settings);
    if(!state.settings.halfSize) {
        return { files, skipped: '' };
    }

    const half = await halfSizeFiles();

    return { files: [...files, ...half.files], skipped: half.skipped };
}

function doneStatus(text, skipped, short, action) {
    if(skipped) {
        setStatus(`${text}. Skipped the half size copy: ${skipped}`, true);
        toast(`${short}, but not the half size copy: ${skipped}`, { error: true, action });
        return;
    }

    setStatus(text);
    toast(short, { action });
}

async function downloadZip() {
    if(!await finishPack()) {
        return;
    }

    const { files, skipped } = await outputFiles();
    save(zip(files), state.settings.name + '.zip');
    doneStatus(`Downloaded ${state.settings.name}.zip: ${files.map((file) => file.name).join(', ')}`, skipped, `Exported ${state.settings.name}.zip`);
}

async function downloadImage() {
    if(!await finishPack()) {
        return;
    }

    const pages = state.result.pages;
    const bytes = await imageBytes(state.pageImages[state.page]);
    save(new Blob([bytes], { type: imageType(state.settings).mime }), imageName(state.settings, state.page, pages.length));
}

async function downloadData() {
    if(!await finishPack()) {
        return;
    }

    const files = dataFiles(state.result.pages, state.settings);
    // godot writes a file per sprite, nobody wants 200 downloads
    if(files.length > 3) {
        const encoder = new TextEncoder();
        save(zip(files.map((file) => ({ name: file.name, data: encoder.encode(file.text) }))), `${state.settings.name}-data.zip`);
        return;
    }

    for (const file of files) {
        save(new Blob([file.text], { type: 'text/plain' }), file.name);
    }
}

let saveTimer = null;
let queue = Promise.resolve();

function serial(task) {
    const ret = queue.then(task);
    queue = ret.catch(() => {});

    return ret;
}

function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
}

function thumbnail() {
    const first = state.pageImages[0];
    if (!first) {
        return '';
    }
    const ratio = Math.min(1, 160 / Math.max(first.width, first.height));
    const canvas = h('canvas', { width: Math.max(1, Math.round(first.width * ratio)), height: Math.max(1, Math.round(first.height * ratio)) });
    canvas.getContext('2d').drawImage(first.canvas, 0, 0, canvas.width, canvas.height);

    return canvas.toDataURL('image/png');
}

function summary() {
    const pages = state.result ? state.result.pages : [];

    return { sprites: state.sprites.length, pages: pages.length, size: pages[0] ? `${pages[0].width}×${pages[0].height}` : '' };
}

async function uploadSprites(id) {
    const { uploaded, stamps } = state;
    const pending = state.sprites.filter((sprite) => uploaded.get(sprite.path) !== sprite.id);
    await Promise.all(pending.map(async (sprite) => {
        const res = await putFile(id, 'sprites', sprite.path, sprite.blob);
        uploaded.set(sprite.path, sprite.id);
        stamps.set(sprite.path, res.stamp);
    }));
}

async function writeProject() {
    // a linked folder is synced through the project, so linking one makes the project before there are any sprites
    if (state.loading || state.offline || (!state.project && !state.sprites.length && !state.settings.source)) {
        return;
    }
    if (!state.project) {
        const made = await createProject('Untitled');
        state.project = { id: made.id, name: 'Untitled', created: Date.now(), folder: made.folder };
        state.uploaded = new Map();
        renderProjectName();
    }
    const { id, name, created } = state.project;
    const removed = [...state.removed];
    const sprites = [...new Set([...state.sprites.map((sprite) => sprite.path), ...state.unreadable])];
    // all taken before the upload, another project can be on screen by the time that's done
    const meta = { name, created, settings: state.settings, summary: summary(), sprites, thumb: thumbnail() };
    await uploadSprites(id);
    await saveProject(id, meta);
    // the server has deleted those files now, so the watcher can stop ignoring the paths
    removed.forEach((rel) => state.removed.delete(rel));
    store.set(LAST_KEY, { id });
}

function saveNow() {
    clearTimeout(saveTimer);

    return serial(writeProject).then(() => true, (error) => {
        setStatus(`Couldn't save the project: ${error.message}`, true);
        return false;
    });
}

let openAsked = 0;
let openRun = 0;

function openProject(id) {
    return switchTo({ id }, () => showProject(id));
}

async function showProject(id) {
    const run = ++openAsked;
    await saveNow();
    const project = await loadProject(id);
    if (!project) {
        setStatus('That project folder is gone or unreadable', true);
        return;
    }

    // a project picked after this one is already open or loading
    if (run < openRun) {
        return;
    }

    openRun = run;
    state.loading = true;
    clearHistory();
    state.project = { id: project.id, name: project.name, created: project.created, folder: project.folder };
    state.settings = { ...DEFAULTS, ...project.settings };
    state.selected = null;
    state.page = 0;
    state.fitted = false;
    renderSettings();
    renderProjectName();
    setStatus(`Opening ${project.name}…`);
    const loaded = await Promise.all(project.sprites.map((rel) => fetchSprite(id, rel).then((blob) => loadSprite(blob, rel)).catch(() => null)));
    // another project was opened meanwhile, putting these sprites in it would replace the files it has on disk
    if (run !== openRun) {
        return;
    }

    state.sprites = loaded.filter(Boolean);
    resetTracking();
    state.uploaded = new Map(state.sprites.map((sprite) => [sprite.path, sprite.id]));
    state.unreadable = new Set(project.sprites.filter((rel, idx) => !loaded[idx]));
    state.sourceError = '';
    state.loading = false;
    opened = id;
    store.set(LAST_KEY, { id });
    await runPack();
    const missing = project.sprites.length - state.sprites.length;
    if (missing) {
        setStatus(`${missing} sprite file(s) missing from ${project.folder}/sprites`, true);
    }
}

function resetTracking() {
    state.uploaded = new Map();
    state.stamps = new Map();
    state.removed = new Set();
    state.broken = new Map();
}

function newProject() {
    return switchTo({ id: '' }, startProject);
}

async function startProject() {
    await saveNow();
    // drops a project that's still loading
    openRun = ++openAsked;
    state.loading = false;
    opened = '';
    clearHistory();
    state.project = null;
    state.sprites = [];
    resetTracking();
    state.unreadable = new Set();
    state.selected = null;
    state.fitted = false;
    state.settings = withoutProject(state.settings);
    store.set(SETTINGS_KEY, state.settings);
    store.set(LAST_KEY, {});
    renderSettings();
    renderProjectName();
    closeProjects();
    runPack();
    renderRecent();
}

function reopenLast() {
    const target = { id: store.get(LAST_KEY, {}).id || '' };

    return switchTo(target, () => findLast(target));
}

async function findLast(target) {
    const last = target.id;
    const list = await fetchList();
    state.offline = Boolean(list.offline);
    const found = list.projects.some((project) => project.id === last);
    if(!list.offline && !found) {
        store.set(LAST_KEY, {});
    }

    if(found) {
        await openProject(last);
    } else {
        target.id = '';
    }

    renderRecent();
}

async function publish() {
    if (!await finishPack()) {
        return;
    }
    await saveNow();
    const project = state.project;
    if (!project || !await finishPack()) {
        return;
    }
    setStatus('Publishing…');
    const { files, skipped } = await outputFiles();
    // these files belong to the project that was open when they were made
    if (state.project !== project) {
        setStatus(`Didn't publish ${project.name}, another project was opened`, true);
        return;
    }

    await serial(async () => {
        // read here, a rename ahead in the queue moves the folder
        const { id } = project;
        await clearOutput(id);
        await Promise.all(files.map((file) => putFile(id, 'output', file.name, file.data)));
    });
    doneStatus(`Published ${files.length} files to ${project.folder}/output`, skipped, `Published ${files.length} files`, { label: 'Show folder', run: () => showFolder(project) });
}

function tryPublish() {
    return publish().catch((error) => {
        setStatus(`Couldn't publish: ${error.message}`, true);
        toast(`Couldn't publish: ${error.message}`, { error: true });
    });
}

function renderProjectName() {
    $('#project-name').textContent = state.project ? state.project.name : 'Untitled';
    $('#project-name').classList.toggle('unsaved', !state.project);
    $('#project-name').title = state.project ? `Rename (saved in ${state.project.folder})` : 'Saved automatically once you add sprites or link a folder';
}

async function applyName(name) {
    const project = state.project;
    const before = project.name;
    project.name = name;
    renderProjectName();
    // the new folder has to be set before the next task in the queue starts, a save would bring the old one back
    await serial(async () => {
        const moved = await renameProject(project.id, name);
        project.id = moved.id;
        project.folder = moved.folder;
    }).catch((error) => {
        // unless it was renamed again meanwhile
        if(project.name === name) {
            project.name = before;
        }

        throw error;
    }).finally(renderProjectName);
    await saveNow();
}

function startRename() {
    if (!state.project) {
        return;
    }
    const button = $('#project-name');
    const input = h('input', { class: 'rename', value: state.project.name, spellcheck: 'false' });
    const finish = (keep) => {
        const name = input.value.trim();
        input.replaceWith(button);
        if (keep && name && name !== state.project.name) {
            applyName(name).catch((error) => setStatus(`Couldn't rename: ${error.message}`, true));
        }
    };
    input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === 'Escape') {
            input.onblur = null;
            finish(event.key === 'Enter');
        }
    });
    input.onblur = () => finish(true);
    button.replaceWith(input);
    input.select();
}

function timeAgo(time) {
    const mins = Math.round((Date.now() - time) / 60000);
    const steps = [[1, 'just now'], [60, `${mins} min ago`], [1440, `${Math.round(mins / 60)} h ago`], [10080, `${Math.round(mins / 1440)} d ago`]];
    const hit = steps.find(([limit]) => mins < limit);

    return hit ? hit[1] : new Date(time).toLocaleDateString();
}

function describeContents(project) {
    const info = project.summary || { sprites: 0 };
    const pages = info.pages ? `${info.pages} page${info.pages === 1 ? '' : 's'}` : null;

    return [`${info.sprites} sprite${info.sprites === 1 ? '' : 's'}`, pages, info.size].filter(Boolean).join(', ');
}

async function removeProject(project) {
    const sure = await ask(`Delete "${project.name}"?`, `Its folder, projects/${project.id}, is deleted with every sprite and export in it. This can't be undone.`, 'Delete project');
    if (!sure) {
        return;
    }
    await addsDone();
    await serial(() => deleteProject(project.id));
    if (state.project && state.project.id === project.id) {
        state.project = null;
        state.sprites = [];
        // still linked, it would be saved again as a new project
        state.settings = withoutProject(state.settings);
        await newProject();
        showProjects();
        return;
    }
    renderProjects();
    renderRecent();
}

async function copyProject(project) {
    await saveNow();
    const made = await serial(() => duplicateProject(project.id)).catch((error) => {
        setStatus(`Couldn't duplicate the project: ${error.message}`, true);
        return null;
    });
    if(!made) {
        return;
    }

    setStatus(`Copied "${project.name}" to projects/${made.id}`);
    renderProjects();
    renderRecent();
}

function showFolder(project) {
    return revealProject(project.id).catch((error) => setStatus(`Couldn't open the folder: ${error.message}`, true));
}

function projectImage(project) {
    const hasPages = project.summary && project.summary.pages;

    return hasPages ? h('img', { src: thumbUrl(project), alt: '' }) : null;
}

function projectCard(project) {
    const isOpen = state.project && state.project.id === project.id;
    const open = () => {
        closeProjects();
        openProject(project.id);
    };

    return h('div', { class: 'project-card' + (isOpen ? ' open' : '') },
        h('button', { class: 'project-thumb', 'aria-label': `Open ${project.name}`, onclick: open }, projectImage(project)),
        h('div', { class: 'project-text' },
            h('button', { class: 'project-title', title: `projects/${project.id}`, onclick: open }, project.name, isOpen ? h('span', { class: 'tag' }, 'Open') : null),
            h('span', { class: 'project-meta' }, describeContents(project)),
            h('span', { class: 'project-meta' }, `Edited ${timeAgo(project.updated)}`)),
        h('div', { class: 'project-actions' },
            iconButton('copy', 'Duplicate this project', () => copyProject(project)),
            iconButton('folder', 'Show its folder', () => showFolder(project)),
            iconButton('trash', 'Delete this project', () => removeProject(project))));
}

async function fetchList() {
    try {
        return await listProjects();
    } catch (error) {
        return { folder: '', projects: [], offline: true };
    }
}

async function renderProjects() {
    const { folder, projects, offline } = await fetchList();
    const empty = offline ? 'Projects need the local server: run npm start in the Atlas Packer folder.' : 'No projects yet. One gets saved as soon as you add sprites or link a folder.';
    $('#project-list').replaceChildren(...(projects.length ? projects.map(projectCard) : [h('p', { class: 'list-empty' }, empty)]));
    $('#projects-folder').textContent = folder || '(no server)';
}

async function renderRecent() {
    const projects = (await fetchList()).projects.slice(0, 4);
    $('#recent').hidden = !projects.length;
    $('#recent-list').replaceChildren(...projects.map((project) => h('button', { class: 'recent', title: describeContents(project), onclick: () => openProject(project.id) },
        h('span', { class: 'project-thumb' }, projectImage(project)),
        h('span', { class: 'recent-text' }, h('b', {}, project.name), h('small', {}, describeRecent(project))))));
}

function describeRecent(project) {
    const count = project.summary ? project.summary.sprites : 0;

    return `${count} sprite${count === 1 ? '' : 's'}, ${timeAgo(project.updated)}`;
}

function showProjects() {
    $('#projects').showModal();
    renderProjects();
}

function closeProjects() {
    if ($('#projects').open) {
        $('#projects').close();
    }
}

function bindProjects() {
    $('#projects-new').addEventListener('click', newProject);
    $('#projects-close').addEventListener('click', closeProjects);
    closeOnBackdrop($('#projects'));
}

const ART_MS = 130;

function playArt() {
    const canvas = $('#drop-art');
    const draw = makeArt(canvas);
    let step = 0;
    draw(step);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return;
    }

    setInterval(() => {
        if (canvas.clientWidth && !document.hidden) {
            step++;
            draw(step);
        }
    }, ART_MS);
}

function closeOnBackdrop(dialog) {
    dialog.addEventListener('click', (event) => {
        if (event.target === dialog) {
            dialog.close();
        }
    });
}

const SHORTCUTS = [
    ['Zoom in or out', ['+', '−']],
    ['Zoom with the wheel', [MOD, 'Scroll']],
    ['Fit the page', ['0']],
    ['Zoom to the selected sprite', ['F']],
    ['Move around', ['Space', 'Drag']],
    ['Previous or next page', ['PgUp', 'PgDn']],
    ['Pick the sprite above or below', ['↑', '↓']],
    ['Pick several sprites', ['Shift', MOD, 'Click']],
    ['Pick every sprite', [MOD, 'A']],
    ['Unselect', ['Esc']],
    ['Undo', [MOD, 'Z']],
    ['Redo', [MOD, 'Shift', 'Z']],
    ['Remove the selected sprite', ['Del']],
    ['Copy a sprite\'s name', ['Double-click']],
    ['Paste images', [MOD, 'V']],
    ['Projects', [MOD, 'O']],
    ['Save now', [MOD, 'S']],
    ['Publish', [MOD, 'P']],
    ['Dark or light mode', ['T']],
    ['This list', ['?']],
];

function showKeys() {
    $('#keys').showModal();
}

function bindDialogs() {
    $('#key-list').replaceChildren(...SHORTCUTS.flatMap(([label, keys]) => [
        h('span', {}, label),
        h('span', {}, keys.flatMap((key) => [h('kbd', {}, key), ' '])),
    ]));
    $('#open-keys').addEventListener('click', showKeys);
    $('#keys-close').addEventListener('click', () => $('#keys').close());
    $('#ask-cancel').addEventListener('click', () => $('#ask').close());
    $('#ask-ok').addEventListener('click', () => $('#ask').close('ok'));
    closeOnBackdrop($('#keys'));
    closeOnBackdrop($('#ask'));
}

function toggleMenu(open) {
    $('#export-menu').hidden = !open;
    $('#export-more').setAttribute('aria-expanded', String(open));
}

function bindMenu() {
    $('#export-more').addEventListener('click', () => toggleMenu($('#export-menu').hidden));
    window.addEventListener('click', (event) => {
        if (!event.target.closest('#export-more')) {
            toggleMenu(false);
        }
    });
}

function setListView(name) {
    state.view.list = name;
    store.set(VIEW_KEY, state.view);
    $('#sprite-list').classList.toggle('grid', name === 'grid');
    for (const button of document.querySelectorAll('#list-view button')) {
        button.classList.toggle('active', button.dataset.view === name);
        button.setAttribute('aria-pressed', String(button.dataset.view === name));
    }
}

// on small windows the side panels slide over the page
function bindPanels() {
    for (const button of document.querySelectorAll('#inspector-tabs button')) {
        button.addEventListener('click', () => setTab(button.dataset.tab));
    }
    for (const button of document.querySelectorAll('#list-view button')) {
        button.addEventListener('click', () => setListView(button.dataset.view));
    }
    $('#toggle-sprites').addEventListener('click', () => {
        document.body.classList.toggle('show-sprites');
        document.body.classList.remove('show-inspector');
    });
    $('#toggle-inspector').addEventListener('click', () => {
        document.body.classList.toggle('show-inspector');
        document.body.classList.remove('show-sprites');
        playAnimation();
    });
    setListView(state.view.list === 'grid' ? 'grid' : 'list');
    setTab('atlas');
}

function setTheme(theme) {
    state.view.theme = theme;
    store.set(VIEW_KEY, state.view);
    document.documentElement.dataset.theme = theme;
}

function toggleTheme() {
    setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
}

function bindView() {
    for (const button of document.querySelectorAll('#background button')) {
        button.classList.toggle('active', button.dataset.bg === state.view.background);
        button.addEventListener('click', () => {
            state.view.background = button.dataset.bg;
            store.set(VIEW_KEY, state.view);
            document.querySelectorAll('#background button').forEach((item) => item.classList.toggle('active', item === button));
            renderPreview();
        });
    }
    $('#outlines').checked = state.view.outlines;
    $('#outlines').addEventListener('change', () => {
        state.view.outlines = $('#outlines').checked;
        store.set(VIEW_KEY, state.view);
        renderPreview();
    });
    $('#zoom-in').addEventListener('click', () => setZoom(state.zoom * 1.25));
    $('#zoom-out').addEventListener('click', () => setZoom(state.zoom / 1.25));
    $('#zoom-fit').addEventListener('click', () => {
        fitZoom();
        renderPreview();
    });
    const canvas = $('#page-canvas');
    canvas.addEventListener('mousemove', onHover);
    canvas.addEventListener('mouseleave', () => showSelected());
    canvas.addEventListener('click', onCanvasClick);
    $('#viewport').addEventListener('scroll', queueDraw, { passive: true });
    window.addEventListener('resize', queueDraw);
    $('#viewport').addEventListener('wheel', (event) => {
        if (!event.ctrlKey && !event.metaKey) {
            return;
        }
        event.preventDefault();
        setZoom(state.zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15), { x: event.clientX, y: event.clientY });
    }, { passive: false });
}

function bindDrop() {
    const viewport = $('#viewport');
    window.addEventListener('dragover', (event) => {
        event.preventDefault();
        viewport.classList.add('drop-target');
    });
    window.addEventListener('dragleave', (event) => {
        if (!event.relatedTarget) {
            viewport.classList.remove('drop-target');
        }
    });
    window.addEventListener('drop', (event) => {
        event.preventDefault();
        viewport.classList.remove('drop-target');
        if(dialogOpen()) {
            setStatus('Close the window on top first, then drop the images', true);
            return;
        }

        fromDrop(event);
    });
}

function bindButtons() {
    const clicks = {
        '#add-files': () => $('#file-input').click(),
        '#add-folder': () => $('#folder-input').click(),
        '#clear': clearSprites,
        '#undo': undo,
        '#redo': redo,
        '#project-name': startRename,
        '#open-projects': showProjects,
        '#download-zip': downloadZip,
        '#download-image': downloadImage,
        '#download-data': downloadData,
        '#publish': tryPublish,
        '#theme': toggleTheme,
        '#remove-shown': removeShown,
    };
    for (const [selector, run] of Object.entries(clicks)) {
        $(selector).addEventListener('click', run);
    }
    for (const button of document.querySelectorAll('[data-sample]')) {
        button.addEventListener('click', addSamples);
    }
    for (const button of document.querySelectorAll('[data-click]')) {
        button.addEventListener('click', () => $('#' + button.dataset.click).click());
    }
    $('#file-input').addEventListener('change', () => fromInput($('#file-input'), false));
    $('#folder-input').addEventListener('change', () => fromInput($('#folder-input'), true));
    $('#sort').value = state.view.sort || 'name';
    $('#sort').addEventListener('change', () => {
        state.view.sort = $('#sort').value;
        store.set(VIEW_KEY, state.view);
        renderList();
    });
    $('#search').addEventListener('input', () => {
        renderList();
        queueDraw();
    });
    window.addEventListener('paste', fromPaste);
}

function bindKeys() {
    const keys = {
        '+': () => setZoom(state.zoom * 1.25),
        '=': () => setZoom(state.zoom * 1.25),
        '-': () => setZoom(state.zoom / 1.25),
        0: () => {
            fitZoom();
            renderPreview();
        },
        Delete: removeSelected,
        Backspace: removeSelected,
        PageDown: () => showPage(1),
        PageUp: () => showPage(-1),
        ArrowDown: () => moveSelection(1),
        ArrowUp: () => moveSelection(-1),
        t: toggleTheme,
        f: focusSelected,
        '?': showKeys,
        Escape: unselect,
    };
    const ctrlKeys = {
        s: () => saveNow().then((saved) => saved && setStatus(state.project ? `Saved "${state.project.name}"` : 'Nothing to save yet')),
        o: showProjects,
        p: tryPublish,
    };
    // these already mean something while typing
    const editKeys = {
        z: (event) => (event.shiftKey ? redo() : undo()),
        y: redo,
        a: pickAll,
    };
    const isTyping = (target) => target.matches('input:not([type=range], [type=checkbox]), textarea');
    window.addEventListener('keydown', (event) => {
        const editRun = (event.ctrlKey || event.metaKey) && !isTyping(event.target) && editKeys[event.key.toLowerCase()];
        if (editRun && !dialogOpen()) {
            event.preventDefault();
            editRun(event);
            return;
        }
        const ctrlRun = (event.ctrlKey || event.metaKey) && ctrlKeys[event.key.toLowerCase()];
        if (ctrlRun) {
            event.preventDefault();
            if (!dialogOpen()) {
                ctrlRun();
            }
            return;
        }
        if (/^(INPUT|SELECT|TEXTAREA)$/.test(event.target.tagName) || event.ctrlKey || event.metaKey) {
            return;
        }

        // something is open on top, don't delete sprites behind it
        if(dialogOpen()) {
            return;
        }

        if(event.key === 'Escape' && !$('#export-menu').hidden) {
            toggleMenu(false);
            return;
        }

        if (keys[event.key]) {
            event.preventDefault();
            keys[event.key]();
        }
    });
}

// --- watching the sprites folder ---

function diskChanges(files) {
    const onDisk = new Map(files);
    const byPath = new Map(state.sprites.map((sprite) => [sprite.path, sprite]));
    const changed = files.filter(([rel, stamp]) => {
        if(state.removed.has(rel) || state.broken.get(rel) === stamp) {
            return false;
        }

        const known = state.stamps.get(rel);
        if(byPath.has(rel) && !known) {
            state.stamps.set(rel, stamp);
            return false;
        }

        return !byPath.has(rel) || known !== stamp;
    });
    // only sprites we know made it to disk, a fresh drop might still be uploading
    const gone = state.sprites.filter((sprite) => state.stamps.has(sprite.path) && !onDisk.has(sprite.path));

    return { changed, gone };
}

function applyDisk(fresh, gone) {
    const touched = new Set([...fresh.map(({ sprite }) => sprite.path), ...gone.map((sprite) => sprite.path)]);
    const selected = state.sprites.find((sprite) => sprite.id === state.selected);
    state.sprites = [...state.sprites.filter((sprite) => !touched.has(sprite.path)), ...fresh.map(({ sprite }) => sprite)];
    state.sprites.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
    for(const { sprite, stamp } of fresh) {
        state.uploaded.set(sprite.path, sprite.id);
        state.stamps.set(sprite.path, stamp);
        state.unreadable.delete(sprite.path);
    }

    for(const sprite of gone) {
        state.uploaded.delete(sprite.path);
        state.stamps.delete(sprite.path);
    }

    const again = selected && state.sprites.find((sprite) => sprite.path === selected.path);
    state.selected = again ? again.id : null;

    return runPack();
}

function showSourceError(error) {
    if(error === state.sourceError) {
        return;
    }

    state.sourceError = error;
    if(error) {
        setStatus(`Linked folder: ${error}`, true);
    }
}

async function checkDisk() {
    if(!state.project || state.loading || document.hidden) {
        return;
    }

    const id = state.project.id;
    const disk = await watchProject(id);
    if(!state.project || state.project.id !== id || state.loading) {
        return;
    }

    showSourceError(disk.error);
    const onDisk = new Set(disk.files.map(([rel]) => rel));
    state.unreadable = new Set([...state.unreadable].filter((rel) => onDisk.has(rel)));
    state.broken = new Map([...state.broken].filter(([rel]) => onDisk.has(rel)));
    const { changed, gone } = diskChanges(disk.files);
    if(!changed.length && !gone.length) {
        return;
    }

    const loaded = await Promise.all(changed.map(([rel, stamp]) => fetchSprite(id, rel)
        .then((blob) => loadSprite(blob, rel))
        .then((sprite) => ({ sprite, stamp }))
        .catch(() => null)));
    if(!state.project || state.project.id !== id) {
        return;
    }

    const fresh = loaded.filter(Boolean);
    const broken = changed.filter((_, idx) => !loaded[idx]);
    broken.forEach(([rel, stamp]) => state.broken.set(rel, stamp));
    if(fresh.length || gone.length) {
        await applyDisk(fresh, gone);
    }

    setStatus(diskStatus(fresh.length + gone.length, broken.map(([rel]) => rel)), broken.length > 0);
}

function diskStatus(count, broken) {
    const text = count ? `Picked up ${count} change${count === 1 ? '' : 's'} from the sprites folder` : '';
    if(!broken.length) {
        return text;
    }

    return text ? `${text}. Couldn't read ${broken.join(', ')}` : `Couldn't read ${broken.join(', ')} from the sprites folder`;
}

function watchDisk() {
    const tick = () => serial(checkDisk).catch(() => {}).finally(() => setTimeout(tick, WATCH_MS));
    setTimeout(tick, WATCH_MS);
}

renderSettings();
renderHistory();
bindSplit();
bindPanels();
bindMenu();
bindDialogs();
playArt();
bindView();
bindPan();
bindDrop();
bindButtons();
bindKeys();
bindProjects();
renderProjectName();
renderAll();
reopenLast();
watchDisk();
window.atlasPacker = { state, addFiles, findSequences, saveNow, openProject };
