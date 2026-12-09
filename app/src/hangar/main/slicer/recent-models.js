// The STL and STEP files this PC used or made lately, for the FDM slicer's Recent tab: drag one onto the
// plate instead of finding it in Explorer. Where they come from:
// - Windows' recent items (%APPDATA%\Microsoft\Windows\Recent): models saved or opened lately (an
//   export from Inventor lands there too), the folders of recent Inventor files (.ipt, .iam, .dwg …),
//   which is where their STL and STEP exports usually are, and folders opened lately;
// - Downloads, Desktop and Documents;
// - the folders Hangar has opened models from (settings.modelFolders).
// Each folder is looked at with its subfolders one level down; only files changed in the last `days`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MODEL_EXT = new Set(['.stl', '.step', '.stp']);
// Inventor's own files: their folders are where the STL and STEP exports usually are
const CAD_EXT = new Set(['.ipt', '.iam', '.idw', '.dwg', '.ipn']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'oldversions', '$recycle.bin', 'appdata', '.vs']);
const MAX_LINKS = 400;
const MAX_FOLDERS = 40;

async function entries(dir, limit = 3000) {
  try {
    const list = await fs.promises.readdir(dir, { withFileTypes: true });
    return list.slice(0, limit);
  } catch {
    return [];
  }
}

// readShortcut(lnk): a shortcut's target path, or null (Electron's shell.readShortcutLink in the app).
// standard: Downloads, Desktop and Documents (the app passes Windows' own, which may be on OneDrive).
export async function recentModels({
  readShortcut = () => null, folders = [], standard, days = 60, max = 30, now = Date.now(), home = os.homedir(), recentDir,
} = {}) {
  const since = now - days * 24 * 3600e3;
  const found = new Map(); // path (lower case) -> item
  const add = (file, st) => {
    const ext = path.extname(file).toLowerCase();
    if (!MODEL_EXT.has(ext) || st.mtimeMs < since) return;
    found.set(file.toLowerCase(), { path: file, name: path.basename(file, path.extname(file)), ext, size: st.size, mtime: Math.round(st.mtimeMs), folder: path.dirname(file) });
  };
  // folders to look in, best first: where recent models and Inventor files are, the ones Hangar opened
  // models from, Downloads / Desktop / Documents, then folders opened lately in Explorer
  const scan = { cad: new Set(), hangar: new Set(), standard: new Set(), opened: new Set() };
  const want = (kind, dir) => { if (dir) scan[kind].add(path.resolve(dir)); };

  // Windows' recent items, newest first. Their names don't say what they are ("Bracket (3).lnk", the
  // extension left off), so each one's target is read.
  const recent = recentDir ?? path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Recent');
  const links = [];
  for (const e of await entries(recent, 5000)) {
    if (!e.isFile() || !e.name.toLowerCase().endsWith('.lnk')) continue;
    try {
      const at = (await fs.promises.stat(path.join(recent, e.name))).mtimeMs;
      if (at >= since) links.push({ file: path.join(recent, e.name), at });
    } catch {
      // gone
    }
  }
  links.sort((a, b) => b.at - a.at);
  for (const { file } of links.slice(0, MAX_LINKS)) {
    let target = null;
    try {
      target = readShortcut(file);
    } catch {
      // not a file shortcut (a screen clip, a web page)
    }
    if (!target) continue;
    const ext = path.extname(target).toLowerCase();
    try {
      const st = await fs.promises.stat(target);
      if (st.isDirectory()) want('opened', target);
      else if (MODEL_EXT.has(ext)) {
        add(target, st);
        want('cad', path.dirname(target));
      } else if (CAD_EXT.has(ext)) want('cad', path.dirname(target));
    } catch {
      // moved or deleted since
    }
  }

  for (const d of folders) want('hangar', d);
  for (const d of standard ?? ['Downloads', 'Desktop', 'Documents'].map((n) => path.join(home, n))) want('standard', d);
  const order = [...new Set([...scan.cad, ...scan.hangar, ...scan.standard, ...scan.opened])];

  const look = async (dir, depth) => {
    for (const e of await entries(dir)) {
      const full = path.join(dir, e.name);
      if (e.isFile()) {
        if (!MODEL_EXT.has(path.extname(e.name).toLowerCase())) continue;
        try {
          add(full, await fs.promises.stat(full));
        } catch {
          // gone
        }
      } else if (e.isDirectory() && depth > 0 && !SKIP_DIRS.has(e.name.toLowerCase()) && !e.name.startsWith('.')) {
        await look(full, depth - 1);
      }
    }
  };
  for (const dir of order.slice(0, MAX_FOLDERS)) await look(dir, 1);

  return [...found.values()].sort((a, b) => b.mtime - a.mtime).slice(0, max);
}

// Remember the folder a model was opened from (newest first, a dozen kept).
export function withFolder(folders, file, keep = 12) {
  const dir = path.dirname(String(file ?? ''));
  if (!file || !dir) return folders ?? [];
  return [dir, ...(folders ?? []).filter((d) => d.toLowerCase() !== dir.toLowerCase())].slice(0, keep);
}
