# EZSlicer engine

EZSlicer's slicer and resin-printer connections without the window, for jET Hangar and for
EZSlicer's own window. API version **1.0** (`resin_slicer/engine_info.py`).

## Two engines, one API

Since 0.4 there are two engines behind the same API:

- **`ezslicer-engine.exe`**, the Rust engine (`engine-rs/`). jET Hangar 0.4+ runs it, with no
  Python. It slices on every core, and the 6-ring test plate takes 0.4 s instead of the Python
  engine's 20 s. With supports off, its CTB files are byte-identical to the Python engine's. The
  contract tests (`tests/contract`) pass against both.
- **`resin_slicer`**, the Python engine. EZSlicer's window and older Hangars use it.

The Rust engine plans supports its own way (`engine-rs/src/supports/`):

- **Tips:** placed over new islands and overhangs about `spacing` apart, closer together on big
  flat areas (peel density). Or give densities in supports per cm²: `minDensity`, the fewest
  anywhere, and `maxDensity`, the most, which big flat areas approach (they set `spacing` =
  10 / √minDensity and `peelMaxBoost` = √(maxDensity / minDensity)).
- **Posts:** straight down to the plate, leaning (at most the support angle, 45° at worst) where
  the part is in the way, or standing on the part as a last resort.
- **Trees:** a post with a neighbour's trunk within reach leans onto it instead of running its own
  post to the plate (up to 6 tips on a trunk), and the trunk gets thicker toward the plate.
- **Perfect supports** (`support.perfect: true`, 0.6.7+; off by default, and Light / Normal / Heavy
  and Auto leave it off):
  - *Knees:* where the part is in the way of a post's straight drop, the post leans out from its
    joint only until it has a clear drop, and a trunk stands straight from there, rather than one
    long post leaning all the way to the plate.
  - *Trunks:* posts near each other merge where both can reach at the support angle, into a trunk
    that can merge again lower down, as long as that saves material. A trunk is a support with no
    tip of its own (`role: "column"`, its tip at its joint, `tipSphereRadius` 0); the posts that
    meet on it are `kind: "tree"` with their base there. A trunk is √load times a post (at most 2.5
    times) and carries up to 16 tips. `supportCount` and `tips` count tips, not trunks.
  - *Stiff posts:* a post is made thick enough that its longest unbraced stretch is at most 40
    times its width (braces along it split it), where the part leaves it room, up to 2 mm across.
  - Every plan's report has `slenderness`, the most slender post's stretch over width (after
    thickening, with Perfect).
  - Perfect goes with Auto too: `candidates` that each say `perfect: true`.
- **Shape:** posts are thicker at the plate (`baseTaper`), with a ball at every bend
  (`jointSphereScale`, default 1: as wide as the post) and a ball where each tip meets the part,
  as wide as the tip unless `tipSphereDiameter` (mm) says otherwise. `tipSphereDepth` (mm) sets
  how far its centre sits into the part along the surface's normal: 0 on the surface (default),
  positive into the part, negative out of it. A thinner tip on fine detail gets a ball smaller in
  step. The preview gives each support's `tipSphereRadius` and centre (`tipSphereX/Y/Z`).
- **Base:** the raft or skate is only under the posts that stand on the plate. `bedInterface`
  defaults to `skate`: a tray that gets wider going up. A thin pad (`bedInterfaceThickness`, default
  0.35 mm) sits inside a thicker rim (`skateRimHeight`, default 1.5 mm; `skateRimWidth` at its top,
  default 1 mm). The rim's outside leans out at `raftChamferAngle` from the plate (default 60°), so
  its top is a lip overhanging the plate and a scraper pushed under it pries the skate off. The
  rim's inside slopes down at 45° to the pad, and the rim stands outside the posts' feet.
  `skateRimHeight` at or below the pad's thickness gives a flat pad with the leaning edge. A raft
  is the flat pad. Edges are smooth: each pixel is read from a signed distance field.
  The preview's `raft` has `field` (the signed distance on a grid, u16 base64: see base.rs) and
  `slope`, `rimHeight`, `rimWidth`, `thickness`, from which a viewer builds the smooth shape;
  `tiers` (`z0`, `z1`, `rects`) and `rects` are the same as stepped slabs, for older viewers.
- **Name on the skate:** each part's name (the model's `name`, else its file name) is raised
  `skateLabelDepth` (default 0.3 mm) on the top of the skate's rim under it, along the rim's middle
  line, centred on its straightest stretch toward the front, upright when read from outside. Letters
  are a stroke font, most of the rim's width tall; several parts on one skate are listed with
  ` / `. `skateLabel: false` turns it off. The preview's `raft.label` has `strokes` (polylines, mm),
  `radius`, `z0` and `z1`.
- **jET planes on the skate** (0.6.8+): the jET logo's paper plane, raised `skateLogoLayers` layers
  (default 3) on the skate's floor inside the rim, in a staggered pattern on the plate's own grid,
  each plane `skateLogoSize` mm wide (default 5). A plane is kept where it lies on the floor whole,
  0.3 mm clear of the rim's inside slope, and the pattern leaves a 0.3 mm clear ring round every
  foot. `skateLogo: false` turns it off. The preview's `raft.logo` has `polygons` (mm), `z0` (the
  floor), `z1` and `clear` (`[x, y, radius]` rings).
- **Tips:** each tip stands perpendicular to the surface it holds (up to 80° from straight down).
  Where the surface turns within twice the tip's width, a thinner tip (60%) along the normal;
  rougher than that, a thin tip along the area's average normal. Each support's `tipRadius` says
  which.

The preview answer's supports carry `baseRadius`, `jointRadius` and `jointSphereRadius`. Preview
with supports off and `"checkIslands": true` returns the parts' mid-air islands in `report`.

## Starting it

| How | Command |
| --- | --- |
| The Rust engine (the engine package) | `ezslicer-engine.exe --engine` |
| From the engine package (any Python 3.10+, embeddable too) | `python <package folder>/ezslicer_engine.py --engine` |
| From the source | `python -m resin_slicer.engine --engine` (run in the folder that holds `resin_slicer`) |
| From the portable app | `EZSlicer.exe --engine` |

- **Embeddable Python:** python.org's embeddable build has a `._pth` file, so it imports only from
  the folders listed there, never the current folder. `python -m resin_slicer.engine` then fails
  with "No module named 'resin_slicer'"; use `ezslicer_engine.py`, which finds its own folder.
  (Adding the package folder to the `._pth` file works too.) The engine's own child processes
  find the package the same way, so they work either way.
- Set `JET_ENGINE_TOKEN` to a secret first. The engine won't start without it.
- It listens on `127.0.0.1` on a free port, then prints one JSON line on stdout:
  `{"engine": "ezslicer", "version": "0.2.0", "api": "1.0", "port": 51234}`.
  `EZSlicer.exe --engine` prints a blank line first (Electron does that on Windows), so read the
  first non-blank line.
- It exits when the process that started it exits. `--parent-pid N` or `JET_ENGINE_PARENT_PID`
  watches a different process instead.
- Optional: `--port`, `--host` (or `EZSLICER_ENGINE_PORT` and `EZSLICER_ENGINE_HOST`), and
  `RESIN_SLICER_STEP_PYTHON` (a Python with the CAD kernel, for STEP models).
- `EZSLICER_ENGINE_LOG=1` logs each request to stderr.

## Sign-in

`/api/health`, `/api/version`, `/api/capabilities` and `/api/openapi.json` answer anyone. Every
other route needs `Authorization: Bearer <JET_ENGINE_TOKEN>` and answers `401 unauthorized`
without it.

## Routes

The full description is at `GET /api/openapi.json`. Results have the same shape as the JSON-lines
bridge's messages, including the `type` field.

| Route | Does | Bridge command |
| --- | --- | --- |
| `GET /api/v1/info` | engine id, version, API version, commit, date, Python | `info` |
| `GET /api/v1/profiles` | built-in machine profiles | `profiles` |
| `POST /api/v1/preview` | plans supports for the viewport (streams `support` and `progress`); with `previewPlan` (`supports`, `braces`, as for slice) it plans nothing and makes only the base and the name again for those supports (0.6.0+) | `preview` |
- **Supports per part:** a model can carry its own `support` (a support object), `{ enabled: false }`
  (no supports: it stands on the plate) or `{ candidates: [...] }` (Auto, judged on that part's own
  biggest layer and tips). When any model has one, each part is planned on its own with its choice
  (a model without one takes the plate's `support`), the supports are put together, and one base is
  made under all of them from the plate's `support`, kept 1 mm out from under parts on the plate.
  Preview adds `parts: [{ index, choice: none|profile|auto, picked, tried, tips, peelStressMpa, holds }]`.
  Slice takes the same `models` (and `previewPlan`), so each part stands at its own height.
- **Hollowing** (`hollow`, preview and slice): `{ enabled, wallThickness (2 mm), infill: "gyroid" | "none",
  infillCell (8 mm), infillWall (0.8 mm), drainHoles (true), drainDiameter (3 mm) }`. The part keeps a
  shell `wallThickness` thick all round, top and bottom too: a cell is emptied when it's further than
  that from the layer's outline in its own layer and in every layer within that distance above and
  below. A gyroid lattice (sin x cos y + sin y cos z + sin z cos x = 0, `infillCell` its period, about
  `infillWall` thick) stays inside: it holds the shell's inner ceilings up and lets resin through. Each
  closed cavity gets a drain hole at its lowest point (straight down through the wall to the outside,
  from the lowest layer the hole's width fits in) and a vent as far from it as fits, so it doesn't
  act as a suction cup. Supports whose tips would land in a hole are dropped. The answer's
  `hollow: { cavities, removedMm3, wallThickness, holes: [{ x, y, zTop, zBottom, radius }] }`.
- **Auto supports:** give `support.candidates` (support objects, lightest first) and preview tries
  them in turn. It keeps the first whose tips hold the biggest layer's peel, else the last, and adds
  `auto: { picked, tried: [{ index, peelStressMpa, tips, holds }], limitMpa, pressureMpa }`. The
  metric (`peel_stress`, planner.rs): a peel pulls about 0.03 MPa on the layer's area (a layer
  under 400 mm², which peels from its edge, counts as area × √(area / 400)). It reaches the plate
  through every tip, so stress = 0.03 × that area ÷ the tips' contact area (π r² each). A tip
  holds 3 MPa (cured resin breaks at 30–60 MPa; a green, notched tip pulled every layer gets a wide
  margin). Every plan's report has `peakLayerMm2`, `tipContactMm2` and `peelStressMpa`.
| `POST /api/v1/slice` | writes a `.ctb` or `.goo` file; `previewDir` and `previewScale` choose where the layer images go and their size | `slice` |
| `POST /api/v1/printers/discover` | `{targets, timeout, broadcast}` → `{printers}` | `printer-discover` |
| `POST /api/v1/printers/status` | `{printer}` → `{status}` | `printer-status` |
| `POST /api/v1/printers/status-all` | `{printers}` → `{statuses}`; a printer that doesn't answer gets `ok:false`, the request itself doesn't fail | `printer-status-all` |
| `POST /api/v1/printers/control` | `{printer, action: pause, resume or stop}` | `printer-control` |
| `POST /api/v1/printers/send` | `{printer, path, start, loadedMaterial, allowMaterialMismatch}`; refuses the wrong format for that printer, a file sliced for another resin than `loadedMaterial` (409 `material_mismatch`), and refuses while it's printing (streams `progress` with `fraction`); the result has the file's `material` | `printer-send` |
| `POST /api/v1/files/material` | `{path}` → `{material}`: the resin a `.ctb`/`.goo` was sliced for (null if it doesn't say). See [MATERIALS.md](MATERIALS.md) | `file-material` |

- **Long jobs** (preview, slice, send): send `Accept: application/x-ndjson`, or add `?stream=1`,
  to get every message as it happens, one per line, with the result last. Blank lines are
  keep-alives. Without either, the response is just the result.
- **Hanging up:** preview and slice each run in their own Python process. A client that hangs up
  during a stream stops the job.
- **Printer connections:** the engine owns them, and talks to each printer one call at a time.
- **Which file a ChiTu board prints:** ChiTu boards (the Jupiter) report only how far into the file
  they are (byte N of the file's size), not its name. The engine and the window keep a list of
  the files this PC sent to each ChiTu printer (`%LOCALAPPDATA%\EZSlicer\sent-files.json`,
  `EZSLICER_DATA_DIR` overrides). When the size being printed matches one of them, status gives
  its `filename`, `total_layers` and `current_layer` (from the CTB's layer table) and a layer-based
  `progress`. A file sent from another PC, or from a USB stick, stays nameless. SDCP printers
  report all of this themselves.
- **Errors** always look like `{"error": {"code", "message", "details"}}`:

  | Status | Codes |
  | --- | --- |
  | 400 | `invalid_request`, `invalid_json` |
  | 401 | `unauthorized` |
  | 404 | `not_found` |
  | 405 | `method_not_allowed` |
  | 409 | `material_mismatch` (details `fileMaterial`, `loadedMaterial`) |
  | 422 | `failed` (the slicer couldn't do it) |
  | 502 | `printer_error`, `unreachable` |

  In a stream, the last line is `{"type": "error", "message", "error": {...}}`.

## Capabilities

`engine.info`, `profiles.list`, `supports.preview`, `slice.run`, `slice.layer-images`,
`formats.ctb`, `formats.goo`, `printers.discover`, `printers.status`, `printers.status-all`,
`printers.send`, `printers.control`.

## JSON-lines bridge (unchanged, still supported)

`python -m resin_slicer.electron_bridge <command>` (or, from the engine package with any Python,
`python <package folder>/ezslicer_engine.py bridge <command>`), with the JSON request on stdin. It accepts
the same commands as the table above (`info`, `profiles`, `preview`, `slice`,
`printer-discover`, `printer-status`, `printer-status-all`, `printer-send`, `printer-control`)
and prints the same messages. These are the commands jET Hangar's `hangar_bridge.py` copy
provided, so Hangar can run them straight from the engine package.

## Contract tests

```bash
python -m pytest tests/contract
```

That starts a local engine and tests it. To test an engine that's already running:

```bash
EZSLICER_ENGINE_URL=http://127.0.0.1:51234 JET_ENGINE_TOKEN=<secret> python -m pytest tests/contract
```

They never reach a real printer; printer calls go to `127.0.0.1`. `npm run release` runs them
(they're part of `pytest`) before it tags.

## Release packages

A `v*` tag builds these in GitHub Actions (`.github/workflows/release.yml`) and attaches them to
the release:

| Package | Contents |
| --- | --- |
| `EZSlicer-Engine-<version>.zip` + `.sha256` | `resin_slicer/` (with `BUILD.json`: version, commit, date, tag), `ezslicer_engine.py`, `version.txt`, `ENGINE.md`, `LICENSE`. Runs on any Python 3.10+, with nothing to install. |
| `EZSlicer-Windows-Portable-<version>.zip` + `.sha256` | the app with its own Python. `version.txt` is next to `EZSlicer.exe`. |

To build the engine package locally, run `python tools/package_engine.py`. It refuses
uncommitted changes in `resin_slicer` unless you pass `--allow-dirty`.

## For jET Hangar: moving off the vendored copy

- Hangar's `hangar_bridge.py` commands map one to one onto the routes above, and
  `resin_slicer.electron_bridge` accepts them too.
- **Differences from `hangar_bridge.py`:**
  - `slice` defaults to `format: "goo"`, where Hangar's copy defaulted to `"ctb"`. Always send
    `format`; the Jupiter needs `ctb`.
  - `info` no longer reads `UPSTREAM.json`. It returns `app`, `version`, `api`, `commit`, `date`
    and `python`, and still includes `engine: "EZSlicer"`.
  - `slice` also returns `previewLayerCount`.
- **Nothing was removed or renamed:** every message type Hangar handles (`progress`, `support`,
  `preview`, `done`, `info`, `printer-statuses`, `printers`, `printer-status`, `printer-sent`,
  `error`) is unchanged.
