// Finds a SharePoint folder on this PC through OneDrive sync, without anyone typing a path.
// When a SharePoint library is synced (SharePoint: Sync, or "Add shortcut to My files"),
// OneDrive records the local folder and its web address in the registry under
// HKCU\Software\SyncEngines\Providers\OneDrive. team-config.json names the site, library and
// folder; every PC turns that into its own local path (user names differ, the site doesn't).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const norm = (url) => decodeURIComponent(String(url ?? '')).replace(/\/+$/, '').toLowerCase();

function regQuery(key) {
  return new Promise((resolve) => {
    execFile('reg', ['query', key, '/s'], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => resolve(err ? '' : stdout));
  });
}

// [{ mount: 'C:\\Users\\…\\Howard Hughes Medical Institute\\jET - … - Documents', url: 'https://…/sites/…/Shared Documents' }]
export async function syncedLibraries() {
  if (process.platform !== 'win32') return [];
  const out = await regQuery('HKCU\\Software\\SyncEngines\\Providers\\OneDrive');
  const libs = [];
  for (const block of out.split(/\r?\n(?=HKEY_)/)) {
    const mount = block.match(/MountPoint\s+REG_SZ\s+(.+)/)?.[1]?.trim();
    const url = block.match(/UrlNamespace\s+REG_SZ\s+(.+)/)?.[1]?.trim();
    if (mount && url && !libs.some((l) => l.mount === mount && l.url === url)) libs.push({ mount, url });
  }
  return libs;
}

export function sharePointTarget(sp) {
  if (!sp?.site) return null;
  const site = String(sp.site).split('?')[0].replace(/\/+$/, '');
  const library = sp.library ?? 'Shared Documents';
  const folder = String(sp.folder ?? '').replace(/^[/\\]+|[/\\]+$/g, '');
  return { site, library, folder, url: [site, library, folder].filter(Boolean).join('/') };
}

// Local folder for team-config's sharepoint block, or null when it isn't synced on this PC.
export async function findSharePointFolder(sp) {
  const libs = await syncedLibraries();
  const onedrive = libs.find((l) => /-my\.sharepoint\.com\/personal\//i.test(l.url))?.mount ?? process.env.OneDriveCommercial;
  let shortcuts = [];
  try {
    if (onedrive) shortcuts = fs.readdirSync(onedrive, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    // no OneDrive folder
  }
  return localPathFor(sp, libs, { onedrive, shortcuts });
}

// Pure part, for tests: synced libraries (registry) first, then OneDrive shortcuts by name.
export function localPathFor(sp, libs, { onedrive, shortcuts = [] } = {}) {
  const target = sharePointTarget(sp);
  if (!target) return null;
  const want = norm(target.url);
  // the synced folder whose web address is the closest parent of the target
  const match = libs
    .filter((l) => want === norm(l.url) || want.startsWith(`${norm(l.url)}/`))
    .sort((a, b) => norm(b.url).length - norm(a.url).length)[0];
  if (match) {
    const full = decodeURIComponent(target.url);
    const rest = full.slice(decodeURIComponent(match.url).replace(/\/+$/, '').length).replace(/^\//, '');
    return { path: path.join(match.mount, ...rest.split('/').filter(Boolean)), mount: match.mount, via: 'sync' };
  }
  // "Add shortcut to My files" puts the library in OneDrive as "<site name> - <library>"
  if (onedrive) {
    const siteName = decodeURIComponent(target.site.split('/').pop()).toLowerCase().replace(/[\s-]+/g, '');
    const hit = shortcuts.find((name) => name.toLowerCase().replace(/[\s-]+/g, '').includes(siteName.slice(0, 12)));
    if (hit) return { path: path.join(onedrive, hit, ...(target.folder ? target.folder.split('/') : [])), mount: path.join(onedrive, hit), via: 'shortcut' };
  }
  return null;
}

// "%USERPROFILE%\…" in team-config paths
export function expandEnv(p) {
  return String(p ?? '').replace(/%([^%]+)%/g, (m, name) => process.env[name] ?? m);
}
