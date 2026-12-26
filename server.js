#!/usr/bin/env node
const fs = require('fs');
const fsp = require('fs/promises');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const PUBLIC_DIR = path.join(__dirname, 'public');
const TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif',
};

const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;

const argv = process.argv.slice(2);

function arg(name, fallback) {
    const idx = argv.indexOf(name);

    return idx >= 0 ? argv[idx + 1] : fallback;
}

const port = Number(arg('--port', 8095));
const PROJECTS_DIR = path.resolve(arg('--projects', path.join(process.cwd(), 'projects')));

function inside(root, ...parts) {
    const ret = path.resolve(root, ...parts);

    return ret === root || ret.startsWith(root + path.sep) ? ret : null;
}

function send(response, status, body, type = 'application/json') {
    response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    response.end(type === 'application/json' ? JSON.stringify(body) : body);
}

function fail(response, status, message) {
    send(response, status, { error: message });
}

async function readBody(request) {
    const chunks = [];
    for await (const chunk of request) {
        chunks.push(chunk);
    }

    return Buffer.concat(chunks);
}

async function readJson(file) {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
}

async function exists(file) {
    return fsp.access(file).then(() => true, () => false);
}

function slugify(name) {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'untitled';
}

async function freeFolder(name, except = null) {
    const base = slugify(name);
    let idx = 1;
    let id = base;
    while (id !== except && await exists(path.join(PROJECTS_DIR, id))) {
        idx++;
        id = `${base}-${idx}`;
    }

    return id;
}

function projectDir(id) {
    return /^[a-z0-9-]+$/.test(id || '') ? path.join(PROJECTS_DIR, id) : null;
}

function hidden(rel) {
    return rel.split('/').some((part) => part.startsWith('.'));
}

// can't be read right now, which isn't the same as gone or a link that only points at itself
function unreadable(error) {
    return error.code !== 'ENOENT' && error.code !== 'ELOOP';
}

async function walk(dir, prefix = '', links = null) {
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch((error) => {
        if (links && (!prefix || unreadable(error)) && !hidden(prefix)) {
            links.unread.push(prefix);
        }

        return [];
    });
    const nested = await Promise.all(entries.map(async (entry) => {
        const rel = prefix + entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            return walk(full, rel + '/', links && { ...links, real: path.join(links.real, entry.name), seen: [...links.seen, path.join(links.real, entry.name)] });
        }

        const real = links && entry.isSymbolicLink() ? await fsp.realpath(full).catch((error) => {
            if (unreadable(error) && !hidden(rel)) {
                links.unread.push(rel + '/');
            }

            return null;
        }) : null;
        const stat = real && await fsp.stat(real).catch(() => null);
        if (!stat || !stat.isDirectory()) {
            return [rel];
        }

        // a link back up the tree or into the project would never end
        const loops = links.seen.includes(real) || links.avoid.some((item) => inside(real, item) || inside(item, real));

        return loops ? [] : walk(full, rel + '/', { ...links, real, seen: [...links.seen, real] });
    }));

    return nested.flat();
}

// symlinked folders are followed in a linked folder, where shared art often comes from. never in sprites/,
// where pruning would reach through the link and delete files outside the project
// whatever can't be read ends up in unread
async function walkLinked(dir, avoid, unread) {
    const real = await fsp.realpath(dir);
    const projects = await Promise.all(avoid.map((item) => fsp.realpath(item).catch(() => path.resolve(item))));

    return walk(dir, '', { real, seen: [real], avoid: projects, unread });
}

// file names as the disk lists them, macOS can hand back é as e plus an accent
function diskName(rel) {
    return String(rel).normalize('NFC');
}

// only files the user removed in the app, anything new on disk is left for the watcher to pick up
async function pruneSprites(dir, before, keep) {
    const spriteDir = path.join(dir, 'sprites');
    const wanted = new Set(keep);
    // the name has to be on disk as written: on Mac and Windows Hero.png also opens hero.png, so after a
    // rename that only changes capitals the old name would delete the renamed file
    const listed = new Set((await walk(spriteDir)).map(diskName));
    // project.json can be edited or copied in by hand, so never delete outside sprites/
    const stale = before.filter((rel) => !wanted.has(rel) && listed.has(diskName(rel))).map((rel) => inside(spriteDir, String(rel))).filter((file) => file && file !== spriteDir);
    await Promise.all(stale.map((file) => fsp.rm(file, { force: true })));
    await removeEmptyDirs(spriteDir);
}

async function removeEmptyDirs(dir) {
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.filter((item) => item.isDirectory())) {
        const sub = path.join(dir, entry.name);
        await removeEmptyDirs(sub);
        await fsp.rmdir(sub).catch(() => {});
    }
}

async function writeFileIn(root, rel, data) {
    const file = inside(root, rel);
    if (!file) {
        throw new Error('bad path ' + rel);
    }
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, data);
}

async function listProjects(request, response) {
    const dirs = await fsp.readdir(PROJECTS_DIR, { withFileTypes: true }).catch(() => []);
    const all = await Promise.all(dirs.filter((dir) => dir.isDirectory()).map(async (dir) => {
        const meta = await readJson(path.join(PROJECTS_DIR, dir.name, 'project.json')).catch(() => null);

        return meta && { id: dir.name, name: meta.name, created: meta.created, updated: meta.updated, summary: meta.summary };
    }));
    send(response, 200, { folder: PROJECTS_DIR, projects: all.filter(Boolean).sort((a, b) => b.updated - a.updated) });
}

async function getProject(request, response, dir, id) {
    const meta = await readJson(path.join(dir, 'project.json'));
    send(response, 200, { ...meta, id, folder: dir });
}

function sameMeta(a, b) {
    const pick = (meta) => JSON.stringify([meta.name, meta.created, meta.settings, meta.summary, meta.sprites]);

    return pick(a) === pick(b);
}

async function sameThumb(dir, thumb) {
    if(!thumb) {
        return true;
    }

    const prev = await fsp.readFile(path.join(dir, 'thumb.png')).catch(() => null);

    return Boolean(prev) && prev.equals(thumb);
}

async function putProject(request, response, dir, id) {
    const body = JSON.parse(await readBody(request));
    const old = await readJson(path.join(dir, 'project.json')).catch(() => null);
    await fsp.mkdir(dir, { recursive: true });
    const thumb = body.thumb ? Buffer.from(body.thumb.replace(/^data:[^,]*,/, ''), 'base64') : null;
    const meta = { name: body.name, created: body.created, updated: Date.now(), settings: body.settings, summary: body.summary, sprites: body.sprites };
    const unchanged = old && sameMeta(old, meta) && await sameThumb(dir, thumb);
    if(unchanged) {
        meta.updated = old.updated;
    }

    await fsp.writeFile(path.join(dir, 'project.json'), JSON.stringify(meta, null, 2));
    if (thumb && !unchanged) {
        await fsp.writeFile(path.join(dir, 'thumb.png'), thumb);
    }
    await pruneSprites(dir, old && old.sprites ? old.sprites : [], body.sprites);
    send(response, 200, { id, folder: dir });
}

async function createProject(request, response) {
    const body = JSON.parse(await readBody(request));
    const id = await freeFolder(body.name || 'untitled');
    await fsp.mkdir(path.join(PROJECTS_DIR, id), { recursive: true });
    send(response, 200, { id, folder: path.join(PROJECTS_DIR, id) });
}

async function renameProject(request, response, dir, id) {
    const body = JSON.parse(await readBody(request));
    const next = await freeFolder(body.name, id);
    if (next !== id) {
        await fsp.rename(dir, path.join(PROJECTS_DIR, next));
    }
    send(response, 200, { id: next, folder: path.join(PROJECTS_DIR, next) });
}

function openPath(target) {
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    execFile(opener, [target], () => {});
}

async function revealProject(request, response, dir) {
    openPath(dir);
    send(response, 200, { ok: true });
}

async function duplicateProject(request, response, dir) {
    const meta = await readJson(path.join(dir, 'project.json'));
    const name = `${meta.name} copy`;
    const id = await freeFolder(name);
    const target = path.join(PROJECTS_DIR, id);
    await fsp.cp(dir, target, { recursive: true });
    const now = Date.now();
    await fsp.writeFile(path.join(target, 'project.json'), JSON.stringify({ ...meta, name, created: now, updated: now }, null, 2));
    send(response, 200, { id, folder: target });
}

async function deleteProject(request, response, dir) {
    await fsp.rm(dir, { recursive: true, force: true });
    send(response, 200, { ok: true });
}

async function projectFile(request, response, dir, area, rel) {
    const root = path.join(dir, area);
    if (request.method === 'DELETE' && !rel) {
        await fsp.rm(root, { recursive: true, force: true });
        send(response, 200, { ok: true });
        return;
    }
    if (request.method === 'PUT') {
        await writeFileIn(root, rel, await readBody(request));
        send(response, 200, { ok: true, stamp: await stampOf(path.join(root, rel)) });
        return;
    }
    serveFile(response, inside(root, rel));
}

// floor, not round: copied files get a whole-ms mtime and have to match the source afterwards
async function stampOf(file) {
    const stat = await fsp.stat(file);

    return `${Math.floor(stat.mtimeMs)}:${stat.size}`;
}

async function imageStamps(dir, list = walk(dir), unread = []) {
    const files = (await list).filter((rel) => IMAGE_FILE.test(rel) && !hidden(rel));
    const stamps = await Promise.all(files.map((rel) => stampOf(path.join(dir, rel)).catch((error) => {
        if (unreadable(error)) {
            unread.push(rel);
        }

        return null;
    })));

    return new Map(files.map((rel, idx) => [rel, stamps[idx]]).filter(([, stamp]) => stamp));
}

function expandHome(dir) {
    return dir.replace(/^~(?=$|[\\/])/, os.homedir());
}

async function copyStamped(from, to) {
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.copyFile(from, to);
    const stat = await fsp.stat(from);
    await fsp.utimes(to, stat.atime, stat.mtime);
}

// mirror a linked folder into sprites/, the linked folder always wins. what can't be read there (no permission,
// a network drive that dropped out) keeps the sprites it had, they might be the only copies left
async function syncFolder(source, target) {
    const stat = await fsp.stat(source).catch(() => null);
    if (!stat || !stat.isDirectory()) {
        throw new Error(`can't find the folder ${source}`);
    }

    if(inside(source, target) || inside(target, source)) {
        throw new Error('the linked folder and the project can\'t be inside each other');
    }

    const unread = [];
    const from = await imageStamps(source, walkLinked(source, [path.dirname(target)], unread), unread);
    if (unread.includes('')) {
        throw new Error(`can't read the folder ${source}`);
    }

    const to = await imageStamps(target);
    const copies = [...from].filter(([rel, stamp]) => to.get(rel) !== stamp);
    const stale = [...to.keys()].filter((rel) => !from.has(rel) && !unread.some((item) => rel.startsWith(item)));
    // stale ones first: on Mac and Windows a rename that only changes capitals would copy over the old file and then delete it
    await Promise.all(stale.map((rel) => fsp.rm(path.join(target, rel), { force: true })));
    await removeEmptyDirs(target);
    await Promise.all(copies.map(([rel]) => copyStamped(path.join(source, rel), path.join(target, rel))));
    if (unread.length) {
        const more = unread.length > 1 ? ` and ${unread.length - 1} more` : '';
        throw new Error(`can't read ${unread[0].replace(/\/$/, '')}${more}, kept the sprites from before`);
    }
}

async function watchProject(request, response, dir) {
    const meta = await readJson(path.join(dir, 'project.json')).catch(() => ({}));
    const source = meta.settings && meta.settings.source;
    const spriteDir = path.join(dir, 'sprites');
    let error = '';
    if (source) {
        error = await syncFolder(path.resolve(expandHome(source)), spriteDir).then(() => '', (err) => err.message);
    }

    send(response, 200, { files: [...await imageStamps(spriteDir)], error });
}

const PROJECT_ACTIONS = {
    'GET ': getProject,
    'GET watch': watchProject,
    'PUT ': putProject,
    'DELETE ': deleteProject,
    'POST rename': renameProject,
    'POST reveal': revealProject,
    'POST duplicate': duplicateProject,
};

async function api(request, response, pathname) {
    const parts = pathname.split('/').slice(3);
    if (!parts[0]) {
        const run = { GET: listProjects, POST: createProject }[request.method];
        return run ? run(request, response) : fail(response, 405, 'method not allowed');
    }
    const id = parts[0];
    const dir = projectDir(id);
    if (!dir) {
        return fail(response, 400, 'bad project id');
    }
    if (parts[1] === 'sprites' || parts[1] === 'output' || parts[1] === 'thumb.png') {
        const area = parts[1] === 'thumb.png' ? '' : parts[1];
        const rel = parts[1] === 'thumb.png' ? 'thumb.png' : parts.slice(2).join('/');
        return projectFile(request, response, dir, area, rel);
    }
    const action = PROJECT_ACTIONS[`${request.method} ${parts[1] || ''}`];
    if (!action) {
        return fail(response, 404, 'unknown route');
    }
    if (request.method !== 'PUT' && !await exists(dir)) {
        return fail(response, 404, 'no such project');
    }

    return action(request, response, dir, id);
}

function serveFile(response, file) {
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        send(response, 404, 'not found', 'text/plain');
        return;
    }
    response.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(response);
}

function decodePath(url) {
    try {
        return decodeURIComponent(new URL(url, 'http://localhost').pathname);
    } catch {
        return null;
    }
}

function hostOf(value) {
    try {
        return new URL('http://' + value).hostname;
    } catch {
        return '';
    }
}

const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

function trusted(request) {
    if(!LOCAL_HOSTS.includes(hostOf(request.headers.host || ''))) {
        return false;
    }

    const origin = request.headers.origin;
    if(!origin) {
        return true;
    }

    return origin === `http://${request.headers.host}`;
}

const server = http.createServer((request, response) => {
    if(!trusted(request)) {
        fail(response, 403, 'only this computer can use Atlas Packer');
        return;
    }

    const pathname = decodePath(request.url);
    if(pathname === null) {
        fail(response, 400, 'bad url');
        return;
    }

    if (pathname.startsWith('/api/projects')) {
        api(request, response, pathname).catch((error) => fail(response, 500, error.message));
        return;
    }
    serveFile(response, inside(PUBLIC_DIR, pathname === '/' ? 'index.html' : '.' + pathname));
});

server.listen(port, '127.0.0.1', () => {
    const address = `http://127.0.0.1:${port}/`;
    console.log('Atlas Packer running at ' + address);
    console.log('Projects folder: ' + PROJECTS_DIR);
    if (argv.includes('--open')) {
        openPath(address);
    }
});
