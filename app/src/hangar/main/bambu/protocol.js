// Bambu Lab printer messages over the local network (LAN). Pure functions, unit-tested.
//
//   MQTT  mqtts://<ip>:8883  user "bblp", password = the printer's LAN access code
//         device/<serial>/report   printer -> us (status, AMS, replies)
//         device/<serial>/request  us -> printer (commands)
//   FTPS  ftps://<ip>:990 (implicit TLS), same login, for uploading the .gcode.3mf
//
// Since Bambu's 2025 "authorization" firmware, starting prints from anything but Bambu's own
// apps needs Developer Mode on the printer (Settings > WLAN > LAN Only Mode > Developer Mode).
// Reading status and the AMS works without it.

let seq = 0;
const nextSeq = () => String((seq = (seq + 1) % 100000));

export const requests = {
  pushall: () => ({ pushing: { sequence_id: nextSeq(), command: 'pushall', version: 1, push_target: 1 } }),
  pause: () => ({ print: { sequence_id: nextSeq(), command: 'pause', param: '' } }),
  resume: () => ({ print: { sequence_id: nextSeq(), command: 'resume', param: '' } }),
  stop: () => ({ print: { sequence_id: nextSeq(), command: 'stop', param: '' } }),
  light: (on) => ({ system: { sequence_id: nextSeq(), command: 'ledctrl', led_node: 'chamber_light', led_mode: on ? 'on' : 'off', led_on_time: 500, led_off_time: 500, loop_times: 0, interval_time: 0 } }),
};

// Start printing a .gcode.3mf that was uploaded to the printer's storage root.
// mapping: for every filament in the file (in order), the AMS tray it should use:
//   { ams: 0-3 (AMS unit), slot: 0-3 } or { external: true }   (null = filament not used)
export function printProject({ fileName, plate = 1, md5 = '', name, mapping = [], useAms = true, timelapse = false, bedLevelling = true, flowCali = false, vibrationCali = false, layerInspect = false, h2 = false }) {
  const trayIndex = (m) => {
    if (!m) return -1;
    if (m.external) return 254;
    return m.ams * 4 + m.slot;
  };
  const print = {
    sequence_id: nextSeq(),
    command: 'project_file',
    param: `Metadata/plate_${plate}.gcode`,
    project_id: '0',
    profile_id: '0',
    task_id: '0',
    subtask_id: '0',
    subtask_name: name ?? fileName.replace(/\.gcode\.3mf$|\.3mf$/i, ''),
    file: '',
    url: `ftp:///${fileName}`,
    md5,
    timelapse,
    bed_type: 'auto',
    bed_levelling: bedLevelling,
    flow_cali: flowCali,
    vibration_cali: vibrationCali,
    layer_inspect: layerInspect,
    use_ams: useAms && mapping.some((m) => m && !m.external),
    ams_mapping: mapping.map(trayIndex),
  };
  if (h2) {
    // H2-series printers also want the AMS unit and slot spelled out (255 = not used)
    print.ams_mapping2 = mapping.map((m) => (!m ? { ams_id: 255, slot_id: 255 } : m.external ? { ams_id: m.id ?? 255, slot_id: 0 } : { ams_id: m.ams, slot_id: m.slot }));
  }
  return { print };
}

const STATES = {
  IDLE: 'Idle', PREPARE: 'Preparing', RUNNING: 'Printing', PAUSE: 'Paused', FINISH: 'Finished', FAILED: 'Failed', SLICING: 'Slicing',
};

// What the printer is busy with (stg_cur), for the ones worth showing.
export const STAGES = {
  1: 'Auto bed leveling', 2: 'Heating the bed', 3: 'Vibration compensation', 4: 'Changing filament', 5: 'Paused (M400)',
  6: 'Paused: filament ran out', 7: 'Heating the nozzle', 8: 'Calibrating extrusion', 9: 'Scanning the bed', 10: 'Inspecting the first layer',
  11: 'Identifying the plate', 12: 'Calibrating the lidar', 13: 'Homing', 14: 'Cleaning the nozzle', 15: 'Checking the nozzle temperature',
  16: 'Paused by someone', 17: 'Paused: front cover fell off', 18: 'Calibrating the lidar', 19: 'Calibrating flow', 20: 'Paused: nozzle temperature fault',
  21: 'Paused: bed temperature fault', 22: 'Unloading filament', 23: 'Paused: skipped steps', 24: 'Loading filament', 25: 'Calibrating motor noise',
  26: 'Paused: AMS lost', 27: 'Paused: heatbreak fan too slow', 28: 'Paused: chamber temperature fault', 29: 'Cooling the chamber',
  30: 'Paused by the G-code', 31: 'Motor noise check', 32: 'Paused: nozzle covered in filament', 33: 'Paused: cutter error',
  34: 'Paused: first layer problem', 35: 'Paused: nozzle clog',
};
export const SPEEDS = { 1: 'Silent', 2: 'Standard', 3: 'Sport', 4: 'Ludicrous' };
export const AMS_TYPES = { 1: 'AMS', 2: 'AMS lite', 3: 'AMS 2 Pro', 4: 'AMS HT' };

// Bit fields in the reports: numbers, or hex strings for the AMS info.
export const bits = (v, start, count) => Math.floor((Number(v) || 0) / 2 ** start) % 2 ** count;
const hexBits = (s, start, count) => bits(parseInt(String(s ?? ''), 16) || 0, start, count);

// Two-nozzle printers (H2D). Extruder 0 is Bambu's "main" nozzle, the right one; 1 is the
// left. External spools: 255 feeds the right nozzle, 254 the left.
export const SIDES = ['right', 'left'];
const EXT_NOZZLE = { 255: 0, 254: 1 };

// An extruder's filament source on an H2D: (AMS << 8) | slot, 0xFFFF = none.
export function feedOf(code) {
  const n = Number(code);
  if (!Number.isFinite(n) || n < 0) return null;
  const ams = bits(n, 8, 8);
  const slot = bits(n, 0, 8);
  if (slot === 255) return null;
  if (ams === 254 || ams === 255) return { external: true, id: ams };
  return { ams, slot };
}

// One-nozzle printers say which tray is loaded in ams.tray_now: AMS * 4 + slot, 254 = external.
export function trayNowFeed(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n === 255 || n < 0) return null;
  if (n === 254) return { external: true, id: 254 };
  return { ams: Math.floor(n / 4), slot: n % 4 };
}

// A nozzle's type, as the printer reports it. Newer printers (H2D) send a code like "HS01": its
// second letter is the flow (S Standard, H High Flow, …) and its last two digits the material. The
// letters are OrcaSlicer's own (DevNozzleSystem.cpp, s_parse_nozzle_type); the flow names are the
// slicer's nozzle_volume_type values, which a plate has to match or the printer warns that the
// nozzle "is not matched with the slicing profile". Older printers (X1) send a name: "hardened_steel".
const FLOW_CODES = { S: 'Standard', A: 'Standard', X: 'Standard', H: 'High Flow', E: 'High Flow', U: 'TPU High Flow', B: 'E3D High Flow' };
const MATERIAL_CODES = { '00': 'stainless steel', '01': 'hardened steel', '05': 'tungsten carbide' };
const MATERIAL_NAMES = { hardened_steel: 'hardened steel', stainless_steel: 'stainless steel', tungsten_carbide: 'tungsten carbide' };
// null when the printer doesn't say (a named type, "N/A", nothing)
export function nozzleFlow(type) {
  const t = String(type ?? '');
  return t.length >= 4 && !MATERIAL_NAMES[t] ? FLOW_CODES[t[1]] ?? null : null;
}
export function nozzleKind(type) {
  const t = String(type ?? '');
  if (MATERIAL_NAMES[t]) return MATERIAL_NAMES[t];
  const flow = nozzleFlow(t);
  const material = t.length >= 4 ? MATERIAL_CODES[t.slice(2, 4)] ?? '' : '';
  return [material, flow && flow !== 'Standard' ? flow.toLowerCase() : ''].filter(Boolean).join(', ');
}

function colorOf(raw) {
  const v = String(raw ?? '').replace(/^#/, '');
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v)) return '';
  return `#${v.slice(0, 6).toUpperCase()}`;
}

function tray(raw, amsId) {
  const slot = Number(raw?.id);
  const empty = !raw || !raw.tray_type;
  // spools without a Bambu tag report 0 or -1: how much is left isn't known
  const tagged = /[1-9a-f]/i.test(String(raw?.tag_uid ?? ''));
  const remain = Number(raw?.remain);
  return {
    ams: amsId,
    slot,
    empty,
    type: raw?.tray_type ?? '',
    brand: raw?.tray_sub_brands ?? '',
    color: colorOf(raw?.tray_color),
    colors: (raw?.cols ?? []).map(colorOf).filter(Boolean),
    filamentId: raw?.tray_info_idx ?? '', // e.g. GFA00 = Bambu PLA Basic
    remain: Number.isFinite(remain) && remain >= 0 && (tagged || remain > 0) ? remain : null,
    tempMin: Number(raw?.nozzle_temp_min) || null,
    tempMax: Number(raw?.nozzle_temp_max) || null,
  };
}

// The nozzles: two on an H2D (left first, as they sit on the printer), else one.
function nozzlesOf(r) {
  const ext = r.device?.extruder;
  const sizes = new Map((r.device?.nozzle?.info ?? []).map((n) => [Number(n.id), n]));
  if (Array.isArray(ext?.info) && ext.info.length > 1) {
    const active = bits(ext.state, 4, 4);
    return ext.info.map((x) => {
      const id = Number(x.id);
      const n = sizes.get(id) ?? {};
      const feed = feedOf(x.snow);
      return {
        id,
        side: SIDES[id] ?? '',
        temp: bits(x.temp, 0, 16),
        target: bits(x.temp, 16, 16),
        loaded: Boolean(bits(x.info, 1, 1)) || Boolean(feed),
        feed,
        active: id === active,
        diameter: Number(n.diameter) || null,
        kind: nozzleKind(n.type),
        flow: nozzleFlow(n.type),
      };
    }).sort((a, b) => b.id - a.id);
  }
  const feed = trayNowFeed(r.ams?.tray_now);
  return [{
    id: 0,
    side: '',
    temp: Number(r.nozzle_temper ?? 0),
    target: Number(r.nozzle_target_temper ?? 0),
    loaded: Boolean(feed),
    feed,
    active: true,
    diameter: Number(r.nozzle_diameter) || null,
    kind: nozzleKind(r.nozzle_type),
    flow: nozzleFlow(r.nozzle_type),
  }];
}

// The printer's own error codes, the way its screen and Bambu's wiki write them.
// print_error: one 32-bit number → "0300_400C" (0 = none).
const hex4 = (n) => (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
export function errorCode(n) {
  const v = Number(n) >>> 0;
  if (!v) return '';
  const h = hex4(v);
  return `${h.slice(0, 4)}_${h.slice(4)}`;
}
// hms: [{ attr, code }] → [{ code: "0300_0100_0001_0007", level }] (level 1 fatal, 2 serious, 3 common, 4 info)
const HMS_LEVELS = { 1: 'fatal', 2: 'serious', 3: 'common', 4: 'info' };
export function hmsOf(list) {
  if (!Array.isArray(list)) return [];
  return list.map((e) => {
    const a = hex4(Number(e?.attr) || 0);
    const c = hex4(Number(e?.code) || 0);
    const level = (Number(e?.code) >>> 16) & 0xffff;
    return { code: `${a.slice(0, 4)}_${a.slice(4)}_${c.slice(0, 4)}_${c.slice(4)}`, level, severity: HMS_LEVELS[level] ?? '' };
  }).filter((e) => e.code !== '0000_0000_0000_0000');
}

const mergeObject = (a, b) => (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(b) ? { ...a, ...b } : b ?? a);

// Merge a report into the status we keep (some printers only send what changed).
export function mergeReport(status, message) {
  const p = message?.print;
  if (!p) return status;
  const old = status.raw ?? {};
  const r = { ...old, ...p, ams: mergeObject(old.ams, p.ams), device: mergeObject(old.device, p.device) };
  if (old.device && p.device) for (const k of Object.keys(p.device)) r.device[k] = mergeObject(old.device[k], p.device[k]);
  const next = { ...status, raw: r };
  delete next.error; // it's talking again
  next.state = STATES[r.gcode_state] ?? r.gcode_state ?? next.state ?? 'Unknown';
  next.progress = Number(r.mc_percent ?? next.progress ?? 0);
  next.remainingMin = Number(r.mc_remaining_time ?? 0);
  next.layer = Number(r.layer_num ?? 0);
  next.totalLayers = Number(r.total_layer_num ?? 0);
  next.job = r.subtask_name ?? '';
  next.plate = Number(String(r.gcode_file ?? '').match(/plate_(\d+)\.gcode/i)?.[1] ?? r.plate_idx ?? 1) || 1;
  // a key per print, to fetch what's printing once
  next.jobKey = next.job ? `${next.job}|${next.plate}|${r.task_id ?? ''}` : '';
  const stage = Number(r.stg_cur);
  next.stage = STAGES[stage] ?? '';
  next.stageId = Number.isFinite(stage) ? stage : 0;
  next.speed = SPEEDS[Number(r.spd_lvl)] ?? '';
  next.printError = Number(r.print_error) || 0;
  next.errorCode = errorCode(next.printError);
  next.hms = hmsOf(r.hms);
  next.nozzles = nozzlesOf(r);
  next.nozzleTemp = next.nozzles.find((n) => n.active)?.temp ?? Number(r.nozzle_temper ?? 0);
  next.bedTemp = Number(r.bed_temper ?? 0);
  next.bedTarget = Number(r.bed_target_temper ?? 0);
  const ctc = r.device?.ctc?.info?.temp;
  next.chamberTemp = ctc !== undefined ? bits(ctc, 0, 16) : Number(r.chamber_temper ?? 0);
  next.chamberTarget = ctc !== undefined ? bits(ctc, 16, 16) : 0;
  next.wifi = r.wifi_signal ?? '';
  const twoNozzles = next.nozzles.length > 1;
  if (p.ams?.ams) {
    next.ams = p.ams.ams.map((unit) => ({
      id: Number(unit.id),
      type: unit.info !== undefined ? AMS_TYPES[hexBits(unit.info, 0, 4)] ?? 'AMS' : 'AMS',
      // which nozzle it feeds (two-nozzle printers)
      nozzle: twoNozzles && unit.info !== undefined ? hexBits(unit.info, 8, 4) : 0,
      humidity: unit.humidity ?? '',
      humidityPct: unit.humidity_raw !== undefined && unit.humidity_raw !== '' ? Number(unit.humidity_raw) : null,
      temp: unit.temp ?? '',
      dryMin: Number(unit.dry_time) || 0,
      trays: (unit.tray ?? []).map((t) => tray(t, Number(unit.id))),
    }));
  }
  if (p.vt_tray) next.external = [{ ...tray(p.vt_tray, null), external: true, id: 254, nozzle: 0 }];
  if (Array.isArray(p.vir_slot)) {
    next.external = p.vir_slot.map((t) => {
      const id = Number(t.id);
      return { ...tray(t, null), external: true, id, nozzle: twoNozzles ? EXT_NOZZLE[id] ?? 0 : 0 };
    });
  }
  // the tray feeding each nozzle right now
  const feeds = next.nozzles.map((n) => n.feed).filter(Boolean);
  const feeding = (t) => feeds.some((f) => (f.external ? t.external && (f.id === t.id || !twoNozzles) : !t.external && f.ams === t.ams && f.slot === t.slot));
  next.ams = (next.ams ?? []).map((u) => ({ ...u, trays: u.trays.map((t) => ({ ...t, feeding: feeding(t) })) }));
  next.external = (next.external ?? []).map((t) => ({ ...t, feeding: feeding(t) }));
  next.updatedAt = Date.now();
  return next;
}

// Bambu filament ids (tray_info_idx) -> preset family, for the common ones the AMS reads off
// Bambu spools. Unknown ids fall back to "Generic <type>".
export const FILAMENT_IDS = {
  GFA00: 'Bambu PLA Basic', GFA01: 'Bambu PLA Matte', GFA02: 'Bambu PLA Metal', GFA05: 'Bambu PLA Silk', GFA06: 'Bambu PLA Silk+',
  GFA07: 'Bambu PLA Marble', GFA08: 'Bambu PLA Sparkle', GFA09: 'Bambu PLA Tough', GFA11: 'Bambu PLA Aero', GFA12: 'Bambu PLA Glow',
  GFA13: 'Bambu PLA Dynamic', GFA15: 'Bambu PLA Galaxy', GFA50: 'Bambu PLA-CF', GFB00: 'Bambu ABS', GFB01: 'Bambu ASA', GFB50: 'Bambu ABS-GF',
  GFG00: 'Bambu PETG Basic', GFG01: 'Bambu PETG Translucent', GFG02: 'Bambu PETG HF', GFG50: 'Bambu PETG-CF', GFU01: 'Bambu TPU 95A',
  GFU02: 'Bambu TPU for AMS', GFN03: 'Bambu PA-CF', GFN04: 'Bambu PAHT-CF', GFN05: 'Bambu PA6-CF', GFC00: 'Bambu PC', GFS00: 'Bambu Support W',
  GFS01: 'Bambu Support G', GFS02: 'Bambu Support For PLA', GFS04: 'Bambu PVA', GFS06: 'Bambu Support for ABS', GFL99: 'Generic PLA', GFG99: 'Generic PETG', GFB99: 'Generic ABS',
  GFL95: 'Generic PLA High Speed', GFU99: 'Generic TPU', GFN99: 'Generic PA', GFC99: 'Generic PC', GFS99: 'Generic PVA',
};

export function familyForTray(t) {
  return FILAMENT_IDS[t.filamentId] ?? (t.type ? `Generic ${t.type}` : '');
}
