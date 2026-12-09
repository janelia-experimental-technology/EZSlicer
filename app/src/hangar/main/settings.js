// Per-user settings, kept in %APPDATA%\jET Hangar\settings.json.
import fs from 'node:fs';
import path from 'node:path';
import { OPT_IN_SECTIONS } from '../renderer/js/core/sections.js';

export const DEFAULT_SETTINGS = Object.freeze({
  theme: 'dark',          // 'dark' | 'light' | 'system'
  darkColors: 'midnight', // Settings → Appearance → Dark colors: 'midnight' | 'graphite' | 'slate'
  sounds: true,
  volume: 0.6,
  displayName: '',        // your nickname: greetings and the name on records you add or edit ('' = your name from Windows sign-in)
  dataFolder: '',         // '' = team-config.json's folder, else this PC's own folder
  lastSection: 'home',
  liveliness: 2,          // Settings → Calmness: 0 calm … 4 max
  extreme: false,         // extreme airplane mode (only at liveliness 4)
  welcomed: false,        // the first-run welcome has been shown
  hiddenSections: ['console', 'workspace', 'requests'], // sections left out of the rail (Settings › General › Sections)
  moreSections: [],       // sections in the rail's More menu instead of the rail itself (Shown / More / Hidden; hidden wins)
  optInSections: [],      // opt-in sections already hidden once on this PC (so turning one on sticks)
  accessSeen: null,       // apps (sections) added on this PC under jET Releases' access table; one granted but not in here gets Add app (null: not asked yet)
  sectionsChosen: false,  // the first-run section picker has been answered
  lunchBell: false,       // Settings › General › Lunch bell: hear it and ring it (off: no bell anywhere)
  printerView: 'detailed', // 3D Print › Printers: 'detailed' or 'simple'
  printerAlerts: 'mine',  // Settings › 3D printing › Printer alerts: 'mine' (sent from this PC), 'all' (every team printer) or 'off'
  fdmLast: null,          // the FDM slicer's settings for the last plate (printer, quality, supports, filament …), to start with next time
  calibrations: {},       // 3D Print › Filaments › Calibrate: per team filament, the test put on the plate and waiting for its result to be picked
  lunchSeen: '',          // the last lunch bell this PC already showed (its time)
  modelFolders: [],       // folders models were opened from lately (3D Print's Recent tab looks there)
  resinPython: '',        // python.exe for the resin slicer picked by hand ('' = Hangar's own copy)
  uiScale: 'auto',        // Settings → Display size: 'auto' (fits the screen) or a zoom like 1.1
  mergedLocalInto: [],    // team folders this PC's own list entries were already copied into
  window: null,           // { x, y, width, height, isMaximized }
  sectionWindows: {},     // torn-off section windows: the size and place each kind was last left at (core/windows.js windowKind)
  workspaceApp: 'mail',   // Workspace: the Google app it opens on (the last one shown in the main window)
  openWindows: [],        // the torn-off section windows open when Hangar closed, reopened at start ({ section, app?, url?, bounds? })
  // jET Asset Loan (Loans and Console). '' = the jetliquid address. Keys and the console token
  // are not settings: they're kept encrypted in asset-loan-keys.json.
  loanListsHost: '',
  loanServiceHost: '',
  loanConsoleHost: '',
  gatewayHost: '',        // the jET Gateway (Windows sign-in); '' = jetliquid's (signin.js)
  devicesHost: '',        // jET Shop's devices; '' = the gateway's /shop route (devices-client.js; /devices is an old alias)
  shopHost: '',           // jET Shop; '' = the gateway's /shop route (shop-client.js)
  releasesHost: '',       // jET Releases; '' = the gateway's /releases route (updates/releases.js)
  engineVersions: {},     // per engine, the version picked in Updates ('' or missing = follow the safe version)
  staffOffice: '',        // your office in jET Offices ('' = your status isn't shown on the kiosk map)
  staffPresence: 'Available',
  awayWhenLocked: true,   // Away From Desk while this PC is locked
  kiosk: false,           // this PC is the kiosk at the front of the shop
  kioskPin: '',           // salted hash of the PIN that leaves kiosk mode
  updateDismissed: '',    // "Later" on the Hangar update banner: the newest commit it was hidden for
  // Purchases (Settings › Purchases). Your parts themselves are in %APPDATA%\jET Hangar\purchases, not here.
  purchasesFolder: '',    // your Purchase Request folder (the Excel PRs Hangar imports; it only reads there)
  purchaserEmail: '',     // who your purchase requests go to
  purchaserName: '',      // their name, for "Hi …," in the email
  purchasesRequester: '', // the name on your PRs ("<name> Purchase Request"); '' = your name in Hangar
});

// Settings saved by an older Hangar. Loans became four sections (Assets, Deliver, Team, Ask jET) in
// 2026-11: a PC that last showed Loans opens on Assets, and one that had hidden Loans has all four hidden.
const SPLIT_FROM = { loans: ['assets', 'deliver', 'team', 'ask'] };
export function migrate(values) {
  const out = { ...values };
  if (SPLIT_FROM[out.lastSection]) out.lastSection = SPLIT_FROM[out.lastSection][0];
  if (Array.isArray(out.hiddenSections)) {
    out.hiddenSections = [...new Set(out.hiddenSections.flatMap((id) => SPLIT_FROM[id] ?? [id]))];
  }
  // A new opt-in section (Google Workspace) starts hidden here too, once; after that it's the person's choice.
  const seen = new Set(Array.isArray(out.optInSections) ? out.optInSections : []);
  const fresh = OPT_IN_SECTIONS.filter((id) => !seen.has(id));
  if (fresh.length) {
    out.hiddenSections = [...new Set([...(Array.isArray(out.hiddenSections) ? out.hiddenSections : []), ...fresh])];
    out.optInSections = [...seen, ...fresh];
  }
  // The rail's More menu (added 2026-11): settings from before it have none, so every section stays where
  // it was (shown or hidden). A section in both lists is hidden.
  const off = new Set(Array.isArray(out.hiddenSections) ? out.hiddenSections : []);
  const more = Array.isArray(out.moreSections) ? out.moreSections.filter((id) => typeof id === 'string') : [];
  out.moreSections = [...new Set(more.flatMap((id) => SPLIT_FROM[id] ?? [id]))].filter((id) => !off.has(id));
  return out;
}

export class Settings {
  constructor(file) {
    this.file = file;
    this.values = migrate({ ...DEFAULT_SETTINGS }); // (a first run counts as having seen the opt-in sections)
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved && typeof saved === 'object') this.values = migrate({ ...DEFAULT_SETTINGS, ...saved });
    } catch {
      // first run or unreadable: keep defaults
    }
  }

  get(key) {
    return key ? this.values[key] : { ...this.values };
  }

  set(patch) {
    for (const [key, value] of Object.entries(patch ?? {})) {
      if (!(key in DEFAULT_SETTINGS)) continue;
      this.values[key] = value;
    }
    this.save();
    return this.get();
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.values, null, 2));
    fs.renameSync(tmp, this.file);
  }
}
