// Copies jET Hangar's 3D Print into this app, so EZSlicer's desktop window is Hangar's resin slicer (the same
// screen, in its purple), with the team's resins, support profiles and resin printers. ezFDM's desktop app is
// made the same way from the FDM side (janelia-experimental-technology/ezFDM, ezfdm/app). Hangar stays the
// source: change it there, then run this again. Nothing in src/hangar/ is edited by hand.
//
//   node tools/sync-hangar.mjs --from ../../jETHangar
//
// What it copies (keeping Hangar's own folder layout under src/hangar/, so its imports work unchanged):
//   - renderer: modules/print.js and everything it imports, plus core/store.js, the styles 3D Print
//     uses, theme-boot.js and the assets they name
//   - main: the services behind the window.hangar calls the resin slicer makes (settings, the team lists
//     store, EZSlicer's engine service and Hangar's own Python, the team's resin and support profiles on
//     jET Lists, jET Shop and the Windows sign-in, models, notifications, updates) and everything they import
//   - integrations.json: the EZSlicer engine version Hangar pins (the one its resin slicer is tested with)
//   - tests: Hangar's tests whose imports are all copied files (run with npm test)
// Then it applies PATCHES (exact text that must be found once, or the sync stops) and writes
// src/hangar/VENDORED.json with Hangar's commit.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FINAL = path.join(APP, 'src', 'hangar');
// built beside it and swapped in only when every patch matched, so a failed sync leaves the last one
const OUT = `${FINAL}.new`;
const fromArg = process.argv.find((a) => a.startsWith('--from='))?.slice(7) ?? process.argv[process.argv.indexOf('--from') + 1];
if (!fromArg || fromArg.startsWith('--')) throw new Error('Say where jET Hangar is: --from <path to a jETHangar checkout>');
const HANGAR = path.resolve(fromArg);
const SRC = path.join(HANGAR, 'src');

const RENDERER_ENTRIES = ['renderer/js/modules/print.js', 'renderer/js/core/store.js', 'renderer/js/theme-boot.js', 'renderer/js/core/windows.js'];
const STYLES = ['theme.css', 'app.css', 'modules.css', 'slicer.css', 'printers.css', 'queue.css', 'resin.css', 'windows.css', 'settings.css'];
const MAIN_ENTRIES = [
  'main/settings.js', 'main/store.js', 'main/sharepoint.js', 'main/notify.js', 'main/signin.js', 'main/shop-client.js',
  'main/slicer/models.js', 'main/slicer/recent-models.js', 'main/bambu/shop-printers.js', 'main/engines/manager.js',
  // the resin slicer: EZSlicer's engine (run by Hangar's own Python) and the team's profiles on jET Lists
  'main/resin/service.js', 'main/resin/team-profiles.js', 'main/assetloan/jet-lists.js',
  'renderer/js/slicer/resin-printers.js', 'renderer/js/slicer/send-rule.js', 'renderer/js/core/csv.js',
  // EZSlicer's own updates from jET Releases, the way Hangar updates itself (src/main/self-update.js)
  'main/updates/releases.js', 'main/updates/versions.js', 'main/engines/install.js', 'main/hidden.js',
];
// relative module specifiers in a JS file: import/export … from, import(), new Worker(new URL(…))
const SPECS = /(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|new\s+(?:Worker|URL)\(\s*(?:new URL\(\s*)?['"](\.[^'"]+)['"]/g;

// Fixes for running 3D Print outside Hangar: [file, find, replace, why]. Each find must match once.
// ctx.resinOnly (src/host/shell.js): the resin slicer only, as ezFDM's ctx.fdmOnly is the FDM slicer only.
const PATCHES = [
  ['renderer/js/modules/print.js', "      tab: 'home', // the Start tab: pick FDM or resin; neither is the default",
    "      tab: ctx.resinOnly ? 'resin' : 'home', // the Start tab: pick FDM or resin; neither is the default (EZSlicer: resin only)",
    'EZSlicer is the resin slicer: it opens on it, not on the FDM-or-resin Start tab'],
  ['renderer/js/modules/print.js', "      tabs.replaceChildren(...groups.map(([group, items]) => ",
    "      tabs.replaceChildren(...groups.filter(([group]) => !ctx.resinOnly || !['start', 'fdm'].includes(group)).map(([group, items]) => ",
    'no Start (FDM or resin) and no FDM / Filaments tabs in EZSlicer (FDM printing is ezFDM’s)'],
  ['renderer/js/modules/print.js', "        items.filter(Boolean).map((item) => h('button', {",
    "        items.filter((item) => item && !(ctx.resinOnly && ['queue', 'history'].includes(item[0]))).map((item) => h('button', {",
    'no Queue or History tabs in EZSlicer: they are the Bambu printers’ (jET Shop)'],
  ['renderer/js/modules/print.js', "        else setTab('home');",
    "        else setTab(ctx.resinOnly ? 'resin' : 'home');",
    'no Start tab in EZSlicer'],
  ['renderer/js/modules/print.js', "      engineBadge.hidden = ['home', 'resin',",
    "      engineBadge.hidden = Boolean(ctx.resinOnly) || ['home', 'resin',",
    'no OrcaSlicer badge in EZSlicer'],
  ['renderer/js/modules/print.js', "      el.classList.toggle('resin-pane', ['resin', 'resins', 'supports'].includes(state.tab));",
    "      el.classList.toggle('resin-pane', Boolean(ctx.resinOnly) || ['resin', 'resins', 'supports'].includes(state.tab));",
    'the resin slicer’s purple on every EZSlicer tab (the Printers tab too)'],
  ['renderer/js/modules/print.js', "    PAGE_TEXT.resins = PAGE_TEXT.resin;",
    "    PAGE_TEXT.resins = PAGE_TEXT.resin;\n    if (ctx.resinOnly) PAGE_TEXT.printers = 'The team’s resin printers, live.';",
    'the Printers tab’s line in EZSlicer is about the resin printers'],
  ['renderer/js/modules/print.js', "        h('div', { class: 'page-icon' }, icon('print')),\n        h('div', { class: 'page-title' }, h('h1', {}, '3D Print', engineBadge), pageText),",
    "        h('div', { class: 'page-icon' }, icon(ctx.resinOnly ? 'sparkle' : 'print')),\n        h('div', { class: 'page-title' }, h('h1', {}, ctx.resinOnly ? 'EZSlicer' : '3D Print', engineBadge), pageText),",
    'EZSlicer’s name over the page'],
  ['renderer/js/modules/print.js', "      toFdm: async (paths, meshes) => {",
    "      toFdm: ctx.resinOnly ? null : async (paths, meshes) => {",
    'no Move to the FDM slicer in EZSlicer (there is no FDM slicer here; use ezFDM or jET Hangar)'],
  ['renderer/js/modules/print.js', "      await loadEngine();\n      await Promise.all(['filaments', 'printers']",
    "      if (!ctx.resinOnly) await loadEngine();\n      await Promise.all(['filaments', 'printers']",
    'EZSlicer never starts the FDM engine (ezFDM)'],
  ['renderer/js/slicer/resin-pane.js', "icon('print'), 'To FDM') : null,",
    "icon('print'), 'To FDM') : '',",
    'without To FDM the part’s tools showed the word null (objectTools.append writes it as text)'],
  // EZSlicer keeps its engine and Python in its own folder (main.js sets HANGAR_ENGINE_ROOT), so Hangar's and
  // EZSlicer's clean-ups of older versions never remove each other's copies
  ['main/engines/install.js', "export function engineRoot() {\n  return path.join(",
    "export function engineRoot() {\n  if (process.env.HANGAR_ENGINE_ROOT) return process.env.HANGAR_ENGINE_ROOT;\n  return path.join(",
    'EZSlicer’s engine and Python go in its own folder, apart from jET Hangar’s'],
  // Hangar's integrations.json sits at its repo root; here it is copied into src/hangar/
  ['main/engines/packages.js', "path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'integrations.json')",
    "path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'integrations.json')",
    'integrations.json is src/hangar/integrations.json in EZSlicer'],
];

function graph(entries) {
  const seen = new Set();
  const external = new Set();
  const walk = (rel) => {
    rel = rel.split(path.sep).join('/');
    if (seen.has(rel)) return;
    const file = path.join(SRC, rel);
    if (!fs.existsSync(file)) throw new Error(`Hangar has no ${rel}`);
    seen.add(rel);
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(SPECS)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (spec.startsWith('.')) walk(path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)));
      else if (spec.startsWith('/')) external.add(spec);
      else external.add(spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/'));
    }
  };
  entries.forEach(walk);
  return { files: [...seen].sort(), external: [...external].sort() };
}

const renderer = graph(RENDERER_ENTRIES);
const main = graph(MAIN_ENTRIES);
const files = [...new Set([...renderer.files, ...main.files, ...STYLES.map((s) => `renderer/styles/${s}`)])].sort();
const assetRefs = new Set();
for (const rel of files) {
  for (const m of fs.readFileSync(path.join(SRC, rel), 'utf8').matchAll(/\/assets\/([A-Za-z0-9_./-]+\.[a-z0-9]+)/g)) assetRefs.add(m[1]);
}
const assets = [...assetRefs].filter((a) => fs.existsSync(path.join(SRC, 'assets', a))).sort();
// the sound kit as a whole (sound-player.js reads its manifest and sounds)
const soundKit = fs.readdirSync(path.join(SRC, 'assets', 'sound-kit'), { recursive: true }).filter((f) => fs.statSync(path.join(SRC, 'assets', 'sound-kit', f)).isFile()).map((f) => `sound-kit/${String(f).split(path.sep).join('/')}`);
const allAssets = [...new Set([...assets.filter((a) => !a.startsWith('sound-kit/')), ...soundKit])].sort();

fs.rmSync(OUT, { recursive: true, force: true });
// text with LF line endings (as git keeps it), so patches match on any checkout
const copyText = (from, to) => fs.writeFileSync(to, fs.readFileSync(from, 'utf8').replace(/\r\n/g, '\n'));
for (const rel of files) {
  fs.mkdirSync(path.dirname(path.join(OUT, rel)), { recursive: true });
  copyText(path.join(SRC, rel), path.join(OUT, rel));
}
copyText(path.join(HANGAR, 'integrations.json'), path.join(OUT, 'integrations.json'));
for (const a of allAssets) {
  fs.mkdirSync(path.dirname(path.join(OUT, 'assets', a)), { recursive: true });
  fs.copyFileSync(path.join(SRC, 'assets', a), path.join(OUT, 'assets', a));
}

// Hangar's tests that only import copied files (paths moved from ../src/ to ../src/hangar/)
const TESTS_FINAL = path.join(APP, 'tests', 'hangar');
const TESTS = `${TESTS_FINAL}.new`;
fs.rmSync(TESTS, { recursive: true, force: true });
const tests = [];
for (const name of fs.readdirSync(path.join(HANGAR, 'tests')).filter((n) => n.endsWith('.test.js'))) {
  const text = fs.readFileSync(path.join(HANGAR, 'tests', name), 'utf8');
  const specs = [...text.matchAll(SPECS)].map((m) => m[1] ?? m[2] ?? m[3]);
  const local = specs.filter((s) => s.startsWith('.'));
  const ok = local.every((s) => s.startsWith('../src/') && files.includes(s.slice('../src/'.length)))
    && specs.filter((s) => !s.startsWith('.')).every((s) => s.startsWith('node:') || ['fflate', 'three'].includes(s.split('/')[0]));
  if (!ok || !local.length) continue;
  fs.mkdirSync(TESTS, { recursive: true });
  fs.writeFileSync(path.join(TESTS, name), text.replaceAll("'../src/", "'../../src/hangar/").replaceAll('"../src/', '"../../src/hangar/').replaceAll("'..', 'node_modules'", "'..', '..', 'node_modules'").replaceAll("fileURLToPath(import.meta.url)), '..')", "fileURLToPath(import.meta.url)), '..', '..')"));
  tests.push(name);
}

// the test data those tests read (small)
for (const dir of ['data', 'fixtures']) {
  if (tests.length && fs.existsSync(path.join(HANGAR, 'tests', dir))) fs.cpSync(path.join(HANGAR, 'tests', dir), path.join(TESTS, dir), { recursive: true });
}

for (const [rel, find, replace, why] of PATCHES) {
  const file = path.join(OUT, rel);
  const text = fs.readFileSync(file, 'utf8');
  const count = text.split(find).length - 1;
  if (count !== 1) throw new Error(`Patch for ${rel} (${why}) matched ${count} times; Hangar changed there. Update PATCHES.`);
  fs.writeFileSync(file, text.replace(find, replace));
}

const git = (...args) => execFileSync('git', args, { cwd: HANGAR, encoding: 'utf8' }).trim();
let commit = '';
let dirty = false;
let remote = '';
try {
  commit = git('rev-parse', 'HEAD');
  dirty = Boolean(git('status', '--porcelain', '--untracked-files=no', '--', 'src'));
  remote = git('remote', 'get-url', 'origin');
} catch {
  // not a git checkout
}
const lines = (rel) => fs.readFileSync(path.join(OUT, rel), 'utf8').split('\n').length;
const record = {
  about: 'jET Hangar’s 3D Print, copied by tools/sync-hangar.mjs. Don’t edit these files: change Hangar, then sync again.',
  hangar: { repo: remote, commit, dirty, syncedAt: new Date().toISOString() },
  patches: PATCHES.map(([file, , , why]) => ({ file, why })),
  packages: [...new Set([...renderer.external, ...main.external].filter((e) => !e.startsWith('node:') && !e.startsWith('/') && e !== 'electron'))].sort(),
  files: files.map((f) => ({ file: f, lines: lines(f) })),
  assets: allAssets,
  tests,
};
fs.writeFileSync(path.join(OUT, 'VENDORED.json'), `${JSON.stringify(record, null, 2)}\n`);
// every patch matched: swap the new copy in
for (const [from, to] of [[OUT, FINAL], [TESTS, TESTS_FINAL]]) {
  fs.rmSync(to, { recursive: true, force: true });
  if (fs.existsSync(from)) fs.renameSync(from, to);
}
console.log(`${files.length} files (${record.files.reduce((n, f) => n + f.lines, 0)} lines), ${allAssets.length} assets, ${tests.length} tests from Hangar ${commit.slice(0, 7)}${dirty ? ' (with uncommitted changes)' : ''}`);
console.log(`packages: ${record.packages.join(', ')}`);
console.log(`EZSlicer engine pinned by Hangar: ${JSON.parse(fs.readFileSync(path.join(FINAL, 'integrations.json'), 'utf8')).integrations.find((x) => x.id === 'ezslicer')?.builtWith}`);
console.log(`absolute paths used: ${[...new Set([...renderer.external, ...main.external].filter((e) => e.startsWith('/')))].join(', ')}`);
