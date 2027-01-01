# Atlas Packer

A texture packer for Phaser that runs in your browser. You drop in a bunch of sprites and it packs them into texture atlases: one or more big PNGs plus the JSON file Phaser reads to cut them back out.

It has no build step and no dependencies. All the packing happens in the page. The small Node server is only there to serve the page and save your projects to disk.

## What it does

Every sprite gets its empty transparent edges trimmed off. Phaser puts the offsets back when it draws, so everything still lines up in game. Sprites that are pixel for pixel identical only get stored once.

The packing uses the MaxRects algorithm. By default it tries every layout method and sort order and keeps whichever result wastes the least space. If everything doesn't fit on one page it starts another one, and each page shrinks to the smallest size that still fits.

You can also set:

* a max page size, power of two sizes, sizes that divide by 4 (for compressed GPU formats like ETC2, DXT and ASTC) or square pages (these always stay inside the max size), or a fixed page size so every page comes out at exactly the max size
* padding between sprites and a border around the page
* extrude, which repeats edge pixels outward so tiles don't get seams
* scale (100%, 75%, 50% or 25%), with a Smooth or Fast scale mode like TexturePacker's: Fast picks the nearest pixel so pixel art stays crisp with no blended colours
* whether folder names become part of the frame names, like `hero/run_01`
* a pivot point, like bottom center for characters, which Phaser uses as the sprite's origin so you don't have to call `setOrigin` yourself
* a half size copy, like TexturePacker's scaling variants: the zip and Publish also get `atlas@0.5x` pages and data packed at half the scale, for phones and low-res screens
* a trim mode: Crop drops the offsets so every frame is just its trimmed size, like TexturePacker's Crop, flush position
* a trim margin, like TexturePacker's, which keeps a few clear pixels around each trimmed sprite for smooth edges or outline and glow shaders
* premultiplied alpha, for Spine and engines that want it (Phaser premultiplies by itself, so leave it off there)
* ignore patterns like `*_old.png` or `temp/**` for files that shouldn't go in the atlas
* reduce border artifacts, which gives the clear pixels around each sprite its edge colour so smoothed or scaled sprites don't get dark outlines (nothing visible changes)

Click a sprite and the Sprite tab lets you give it its own pivot point or 9-slice borders. The borders go into the JSON as `scale9Borders`, which Phaser's NineSlice reads straight from the atlas, so `this.add.nineslice(x, y, 'atlas', 'ui/panel', 300, 120)` stretches properly without passing the borders yourself. Pixi gets them as `borders`, Spine and libGDX as a `split` line, and Unity as the sprite borders in the .tpsheet.

If you already have a sprite sheet, add it, click it and press Split into frames. It guesses the frame size, and you can change that, the margin and the gap. Empty frames are left out, and the rest replace the sheet as numbered sprites, so they play as an animation right away.

Click a sprite's name in the Sprite tab to rename it. A slash puts it in a folder, like `hero/run_01`. Renaming and splitting are off while a folder is linked, because the sprites always match the files in it.

To change several sprites at once, hold Shift or Ctrl (Cmd on a Mac) while you click them, then set one pivot point for all of them or remove them together.

Ctrl+Z undoes the last change, like a removed sprite, a replaced image or a setting, and Ctrl+Shift+Z brings it back. The steps are forgotten when you open another project or reload the page.

Reset settings at the bottom of the Atlas tab puts everything back to the defaults, but keeps the atlas name and linked folder.

PNG output is lossless. Browsers quietly change the colour of half transparent pixels when you draw on a canvas, so the packer reads the images and writes the PNG itself to keep every pixel exactly as it was. WebP is there too if you want smaller files and don't mind a little loss, and JPEG for backgrounds and other art with no transparency (clear areas come out black). Both have a quality setting from 1 to 100, 92 by default, lower means smaller files.

You can export as a Phaser 3 multiatlas, or as TexturePacker style JSON Hash or JSON Array. There are also exports for other engines:

* Pixi.js, with your numbered frames grouped into `animations` ready for `AnimatedSprite`
* Spine and libGDX `.atlas`
* Godot 4, one `AtlasTexture` `.tres` per sprite that you can use anywhere a texture goes
* Unity `.tpsheet`, which needs the free TexturePacker Importer from the Asset Store
* CSS sprites, one class per sprite. Characters a class can't have turn into a dash, so `hero/run` is `atlas-hero-run`. If you also have a `hero-run`, that one keeps the class and `hero/run` gets `atlas-hero_2frun`, with its name in a comment next to it

The Code tab shows the code to load whichever one you picked. For Phaser, if you have numbered frames like `run_01` and `run_02`, they also go into an `atlas_anims.json` file that `this.load.animation` reads, so every animation is ready to `play` without writing `anims.create` yourself.

Numbered frames also show up in the Animation tab, where you can watch them play. The frame rate you set there is the one the Phaser animation file and the Pixi code use.

## Running it

You need Node 18 or newer.

```
git clone https://github.com/x7/Atlas-Packer.git
cd Atlas-Packer
npm start
```

That starts the server on port 8095 and opens it in your browser. If the browser doesn't open by itself, go to http://127.0.0.1:8095/

To use a different port, run `node server.js --port 3000` instead.

## Using it

Drag some images or a whole folder onto the window, or use the Add images and Add folder buttons. The atlas packs straight away and updates live whenever you change a setting. You can also paste images with Ctrl+V, like a screenshot or an image copied from an editor; a pasted image whose name is already taken gets a number added (image_2.png). If you add an image whose file name is already taken by a different picture, it asks whether to replace the old one or keep both. PNG, JPEG, GIF, WebP, BMP and AVIF files all work. Hidden files and folders (starting with a dot) are skipped.

A folder you add by itself goes in without its own name, so `hero/run_01.png` becomes `run_01`. If you then add another folder that has the same file names, that one keeps its name (`enemy/run_01`) so nothing gets replaced. Adding the same folder again updates its sprites. Two folders can have the same name too, like `hero/run` and `enemy/run`: if most of the images are different from last time, it asks whether to replace the old ones or keep both.

Hover a sprite on the page to see where it sits, its trimmed size and its offset. Click it to find it in the list on the left, and double-click a sprite in the list to copy its frame name for your code. Typing in the filter box highlights the matching sprites on the page too, and the Remove button next to it drops all of them at once. The list can be sorted by name or with the biggest sprites first. The up and down arrow keys step through the sprite list. Press Delete or Backspace to remove the selected sprite, the next one gets selected so you can keep going. The plus and minus keys zoom, Ctrl+wheel zooms in on the spot under the mouse, Space+drag or the middle mouse button pans, Page Up and Page Down switch between pages, 0 fits the page to the window, F zooms in on the selected sprite and T switches between dark and light mode.

When you're happy with it, click Export .zip to download the atlas, or Publish to write it into the project folder.

## Projects

Your work saves by itself as soon as you add a sprite or link a folder, and the last project opens again next time. Projects live in a `projects` folder inside wherever you started the server, one folder per project:

```
projects/heroes/
  project.json    the name, settings and sprite list
  thumb.png       a small preview for the project list
  sprites/        copies of your original images
  output/         the finished atlas, written when you hit Publish
```

Click the project name at the top to rename it, and the folder gets renamed with it. Ctrl+O opens the project list, Ctrl+S saves right away and Ctrl+P publishes. Show folder in the project list opens that project's folder in your file manager, and Duplicate makes a copy with the same sprites and settings.

The `sprites` folder is watched while the project is open. Edit a PNG in Aseprite or drop a new one in and the atlas re-packs by itself, delete one and it's gone from the atlas.

You can also link the project to a folder in your game, under Linked folder in the settings. The atlas then follows that folder: whatever images are in it (subfolders included) are what gets packed, and it keeps up as they change.

If you'd rather keep projects somewhere else, start it with `node server.js --projects /path/to/folder`.

You can also put the `public` folder on any static host like GitHub Pages. Packing and exporting work fine there, you just can't save projects without the server.

## Loading it in Phaser

Put the exported files in your game's `assets` folder, then:

```js
// in preload
this.load.multiatlas('atlas', 'assets/atlas.json', 'assets/');

// in create
this.add.sprite(400, 300, 'atlas', 'hero/run_01');
```

If you picked JSON Hash or JSON Array instead, use `this.load.atlas('atlas', 'assets/atlas.png', 'assets/atlas.json')`.

## How the code is laid out

`server.js` serves the page and reads and writes the project folders.

Everything else is in `public/js`:

* `app.js` is the page itself: sprite list, preview, settings, projects and downloads
* `pack.js` does the MaxRects packing
* `sprites.js` loads, trims and fingerprints sprites
* `pixels.js` handles the raw pixels, the scaling and the PNG encoder
* `atlas.js` builds the pages and the frame list
* `formats.js` writes the data file for each engine
* `projects.js` talks to the server about projects
* `zip.js` is a tiny zip writer for the download
