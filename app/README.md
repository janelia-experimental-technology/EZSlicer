# EZSlicer desktop app

EZSlicer's own window: **jET Hangar's resin slicer**, the same screen as in Hangar's 3D Print, in its purple, without
Hangar. It's what ezFDM's desktop app (janelia-experimental-technology/ezFDM, `ezfdm/app`) is for the FDM side. It has:

- **the resin slicer**: supports (with the team's support profiles), hollowing, the Layers and Peel views, Save .ctb /
  .goo, for the Elegoo Jupiter and Mars 5 Ultra;
- **the team's resins** (Resins tab) and **support profiles** (Supports tab), from jetliquid as in Hangar, with this
  PC's copies;
- **the team's resin printers**, live (Printers tab), and **Send to a Jupiter / Mars**.

It's resin only: FDM printing (the Bambu printers, filaments and the print queue) is ezFDM's and jET Hangar's.

The older EZSlicer window (the repo's `electron/` and `src/`, `npm run dev` at the top) is unchanged.

## How it's built

```
app/
  src/hangar/          jET Hangar's 3D Print, copied by tools/sync-hangar.mjs (don't edit)
  src/main/main.js     the part of Hangar's main process the resin slicer needs, answering its window.hangar calls
  src/preload.cjs      window.hangar: the calls the resin slicer makes, with Hangar's channel names
  src/host/            the window: 3D Print mounted on its own with ctx.resinOnly, like Hangar's torn-off window
  src/main/handoff.js  models handed over (ezslicer://open?file=…, --open FILE)
  tests/hangar/        Hangar's own tests for the copied files
```

- **Hangar is the source.** `src/hangar/` is a copy of Hangar's files: `modules/print.js` and everything it imports
  (the resin pane is `slicer/resin-pane.js`), the styles, and the main-process services behind it (`settings.js`,
  `store.js`, `resin/service.js`, `resin/team-profiles.js`, `assetloan/jet-lists.js`, `signin.js`, …), with
  Hangar's `integrations.json`. Change the resin slicer in Hangar, then sync it here:

  ```bash
  npm run sync-hangar          # from ../../jETHangar; or: node tools/sync-hangar.mjs --from <a Hangar checkout>
  npm test
  ```

  `src/hangar/VENDORED.json` records the Hangar commit, every file, and the patches. The sync stops if a patch no
  longer matches.
- **The patches** (in `tools/sync-hangar.mjs`) are the only changes to Hangar's code:
  - `ctx.resinOnly`: it opens on the resin slicer, with no Start, FDM, Filaments, Queue or History tabs, no
    OrcaSlicer badge, no Move to the FDM slicer, and the FDM engine never starts; the resin purple on every tab.
  - `HANGAR_ENGINE_ROOT`: the engine and Python go in `%LOCALAPPDATA%\EZSlicer\engine`, apart from Hangar's, so
    neither app's clean-up of old versions removes the other's.
  - `integrations.json` is read from `src/hangar/`.
- **The engine** is EZSlicer's engine package at the version Hangar pins (`src/hangar/integrations.json`, the one
  its resin slicer is tested with), downloaded from GitHub on first use and run by Hangar's own Python (python.org's
  embeddable build), exactly as in Hangar.
- **The team lists** are Hangar's (`jET Hangar lists.json` in the jET Core Data folder: `team-config.json`, the same
  as Hangar's). Saves use Hangar's `store.js`, with its lock. The team's resins and support profiles are jET Lists
  documents on jetliquid (`Hangar Profiles/*`), through the jET Gateway's Windows sign-in; off the network they come
  from the share's copy or this PC's last copy, read-only.
- **The purple:** the window sets `--sec` to Hangar's `--c-resin`, and `src/host/shell.css` makes it the accent
  everywhere. The icon (`tools/make-icon.ps1`) is the Inventor add-in's Send to EZSlicer icon without its arrow.
- **Not in EZSlicer:** FDM printing, the print queue's Bambu side, the other Hangar sections, importing Excel
  workbooks into the lists (CSV works), and Hangar's settings beyond your name, theme and the printer view.

## Updates

EZSlicer updates itself from **jET Releases** on jetliquid (app `ezslicer-app`), as ezFDM does
(`src/main/self-update.js`):

```
%LOCALAPPDATA%\EZSlicer\app\EZSlicer-<version>\EZSlicer.exe    one folder per version (the last 3 kept)
%LOCALAPPDATA%\EZSlicer\app\current  ->  one of them           the desktop shortcut starts current\EZSlicer.exe
```

Settings are in `%APPDATA%\jET EZSlicer` (apart from the older window's `%APPDATA%\EZSlicer`).

**Releasing a version:**
1. Bump `version` in `package.json`.
2. `npm run sync-hangar` (if Hangar's resin slicer changed), `npm test`.
3. `npm run package`, which writes `dist/EZSlicer-<version>-win-x64.zip` and `.sha256`.
4. Tag `ezslicer-app-v<version>` and make a GitHub release with those two files.
5. Publish it in jET Releases (`POST /releases/api/v1/apps/ezslicer-app/publish {"tag", "channel"}`, role dev). The
   app has to be added to jET Releases first; until then Settings says it isn't there yet.

## Running it

```bash
cd app && npm ci
npm start                    # from the source
npm run package              # dist/EZSlicer-win32-x64/EZSlicer.exe
```

### Off-screen check

```bash
electron . --smoke --smoke-out=<dir> [--smoke-model=<file> --smoke-slice] [--smoke-supports=Heavy] [--smoke-tab=resins|supports|printers]
```

The window opens off the screen and the resin slicer's own code opens the model, generates its supports and slices
it. Nothing on the desktop is clicked or typed. It writes `<dir>/smoke.json` (the tabs, the accent, the team's
resins and supports, the engine, the plate and the slice) and `<dir>/window.png`, then quits with exit code 0 when it
worked. It stays off jET Lists and jET Shop unless `HANGAR_SMOKE_SIGNIN=1`. `--user-data=<dir>` keeps its settings
apart, and `--data=<dir>` uses another lists folder. The packaged `EZSlicer.exe` takes the same switches.

## Licences

jET's code (this app and jET Hangar's). It uses three.js (MIT), fflate (MIT) and occt-import-js (LGPL-2.1, with
OpenCASCADE, used unmodified). EZSlicer's engine is MIT.
