// What in a Bambu printer's new report is worth telling someone about, once (components/printer-hub.js
// shows it, in Hangar and as a Windows notification):
// - it stopped at a pause added in the slicer (the G-code's own pause: stg_cur 5 or 30): time to put
//   the magnets or parts in and resume;
// - it stopped for a problem it names itself (filament ran out, the front cover fell off, a clog …);
// - the print failed (only when it was printing a moment ago, not a failure from before);
// - a new error code: the print's error, or a fatal or serious HMS message.
// Each alert has a key (the print, the kind, the layer or the code), so the same thing isn't told twice.
const PAUSE_STAGES = new Set([5, 30]); // "Paused (M400)", "Paused by the G-code": our pauses
const SOMEONE = 16; // "Paused by someone": they know
const BUSY = ['Printing', 'Preparing', 'Paused', 'Slicing'];

// before, now: the printer's status (main/bambu/protocol.js mergeReport). seen: keys told already.
// Returns [{ kind: 'pause' | 'problem' | 'failed' | 'error', key, tone, title, body }].
export function printerAlerts(name, before, now, seen = new Set()) {
  if (!now?.updatedAt) return [];
  const out = [];
  const print = now.job ? `“${now.job}”` : 'The print';
  const at = now.layer ? ` at layer ${now.layer}${now.totalLayers ? ` of ${now.totalLayers}` : ''}` : '';
  const key = (k) => `${now.jobKey || now.job || ''}|${k}`;
  const add = (a) => {
    if (seen.has(a.key) || out.some((x) => x.key === a.key)) return;
    out.push(a);
  };
  const code = now.errorCode || '';
  if (now.state === 'Paused') {
    if (PAUSE_STAGES.has(now.stageId)) {
      add({ kind: 'pause', key: key(`pause@${now.layer}`), tone: 'warning', title: `${name} reached its pause`, body: `${print} is paused${at}. Put the parts in, then resume it.` });
    } else if (now.stageId !== SOMEONE && (/^Paused:/.test(now.stage ?? '') || code)) {
      const why = /^Paused: /.test(now.stage ?? '') ? now.stage.slice(8) : `error ${code}`;
      add({ kind: 'problem', key: key(`problem:${now.stageId}:${code}@${now.layer}`), tone: 'error', title: `${name} stopped: ${why}`, body: `${print} is paused${at}${code && !why.includes(code) ? ` (error ${code})` : ''}. Sort it out on the printer, then resume.` });
    }
  }
  if (now.state === 'Failed' && before?.updatedAt && BUSY.includes(before.state)) {
    add({ kind: 'failed', key: key('failed'), tone: 'error', title: `${name}: the print failed`, body: `${print} stopped${at}${code ? ` with error ${code}` : ''}.` });
  }
  // an error code while it's busy (a stop above already says it)
  if (code && BUSY.includes(now.state) && !out.length) {
    add({ kind: 'error', key: key(`error:${code}`), tone: 'error', title: `${name} reports an error`, body: `Error ${code}${now.stage ? ` (${now.stage.toLowerCase()})` : ''}${at}. See the printer’s screen.` });
  }
  // HMS messages belong to the printer, not the print: told once, when they show up. Not again when a
  // new print starts with them still listed, nor the ones already there when Hangar connected; the
  // ones that come up together are one alert. Codes with dashes, the way the printer's HMS screen and
  // Bambu's wiki search write them.
  const had = new Set((before?.hms ?? []).map((m) => m.code));
  const fresh = before?.updatedAt ? (now.hms ?? []).filter((m) => (m.level === 1 || m.level === 2) && !had.has(m.code)) : [];
  if (fresh.length) {
    const worst = fresh.some((m) => m.level === 1) ? 'fatal' : 'serious';
    const codes = fresh.map((m) => m.code.replace(/_/g, '-'));
    const list = codes.length > 1 ? `${codes.slice(0, -1).join(', ')} and ${codes.at(-1)}` : codes[0];
    add({
      kind: 'error',
      key: `hms:${fresh.map((m) => m.code).sort().join(',')}@${now.updatedAt}`,
      tone: 'error',
      title: `${name}: ${codes.length === 1 ? `a ${worst} HMS message` : `${codes.length} ${worst} HMS messages`}`,
      body: `${list}${at}. The printer’s HMS screen says what ${codes.length === 1 ? 'it is' : 'they are'} (or search Bambu’s wiki for the code).`,
    });
  }
  return out;
}
