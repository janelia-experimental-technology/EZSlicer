// Models handed to EZSlicer's desktop window by another program, as a link it registers for itself (the Inventor
// add-in's Send to EZSlicer goes through jET Hangar's link today; this is for PCs and programs without Hangar):
//
//   ezslicer://open?file=<path>[&file=<path>…]
//
// or on the command line: EZSlicer.exe --open <path> [--open <path>…]
//
// Windows starts EZSlicer with the link (or hands it to the running EZSlicer, which comes to the front), and the files go
// on the plate as if they were dropped there. Only files that exist on this PC with a model's extension are
// taken; nothing else in the link does anything. Inventor's add-in finds EZSlicer by this link being registered.
import fs from 'node:fs';
import path from 'node:path';

export const PROTOCOL = 'ezslicer';
export const MODEL_EXTS = ['.stl', '.3mf', '.obj', '.step', '.stp'];

const isModel = (p) => MODEL_EXTS.includes(path.extname(String(p)).toLowerCase());
const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

// argv → { files: [abs paths], rejected: [{ file, why }] }
export function filesFrom(argv, { exists = isFile } = {}) {
  const asked = [];
  const list = Array.isArray(argv) ? argv.map(String) : [];
  for (let i = 0; i < list.length; i += 1) {
    const a = list[i];
    if (a.toLowerCase().startsWith(`${PROTOCOL}:`)) {
      let url;
      try {
        url = new URL(a);
      } catch {
        continue;
      }
      // ezslicer://open?file=… (host "open"), or ezslicer:open?file=…
      const what = (url.hostname || url.pathname.replace(/^\/+/, '')).toLowerCase().replace(/\/+$/, '');
      if (what !== 'open') continue;
      asked.push(...url.searchParams.getAll('file'));
    } else if (a === '--open' && list[i + 1]) {
      asked.push(list[i + 1]);
      i += 1;
    } else if (a.startsWith('--open=')) {
      asked.push(a.slice('--open='.length));
    }
  }
  const files = [];
  const rejected = [];
  for (const raw of asked) {
    const file = path.resolve(raw.replace(/^"(.*)"$/, '$1'));
    if (!isModel(file)) rejected.push({ file, why: `not a model EZSlicer opens (${MODEL_EXTS.join(', ')})` });
    else if (!exists(file)) rejected.push({ file, why: 'not on this PC' });
    else if (!files.some((f) => f.toLowerCase() === file.toLowerCase())) files.push(file);
  }
  return { files, rejected };
}

// Make ezslicer:// open this EZSlicer: the packaged exe, or electron.exe with this app's folder (run from source).
export function registerProtocol(app, { root, isPackaged }) {
  if (process.platform !== 'win32') return false;
  try {
    return isPackaged
      ? app.setAsDefaultProtocolClient(PROTOCOL)
      : app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(root)]);
  } catch {
    return false;
  }
}
