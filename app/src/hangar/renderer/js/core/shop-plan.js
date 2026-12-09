// The Queue tab's arithmetic (components/shop-queue.js), kept free of the DOM so it can be tested.
export const STATE_TEXT = {
  printing: 'Printing', 'paused-planned': 'Paused for you', 'paused-fault': 'Paused: a problem', 'finished-clear-bed': 'Done: clear the bed',
  ready: 'Ready', offline: 'Offline', unknown: 'Unknown',
};
export const ACTIVE = ['waiting', 'sending', 'sent', 'printing'];
export const hm = (min) => {
  const m = Math.max(0, Math.round(Number(min) || 0));
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 60)} h`;
};


// When each bar sits, in minutes from now: the current print, then the waiting plates one after another.
export function rowPlan(p, entries) {
  const bars = [];
  let t = 0;
  const running = ['printing', 'paused-planned', 'paused-fault'].includes(p.state) && p.job;
  if (running) {
    const done = Math.min(0.99, Math.max(0, (Number(p.progress) || 0) / 100));
    // the printer's own estimate; while it's paused that can read 0, so fall back on the sliced time
    const sliced = Number(p.current?.minutes) || 0;
    const left = Math.max(1, Number(p.remainingMin) > 1 ? Number(p.remainingMin) : sliced * (1 - done));
    const total = done > 0 ? left / (1 - done) : left;
    bars.push({ kind: 'current', name: p.job, start: -(total - left), end: left, done, entry: p.current ?? null, paused: p.state !== 'printing' });
    t = left;
  }
  for (const e of entries) {
    if (running && p.current && e.id === p.current.id) continue;
    const len = Math.max(10, Number(e.minutes) || 30);
    bars.push({ kind: e.state === 'waiting' ? 'waiting' : 'sending', name: e.name, start: t, end: t + len, entry: e });
    t += len;
  }
  return bars;
}


// The Queue board's time line in clock times: a tick on each round `step` minutes of the local clock ("3 PM",
// "3:30", every 6 h "6 PM"; midnight shows the day, "Wed"), as minutes from now, up to `toMin`. A tick closer
// to now than `skipMin` is left out (its label would run into "now"). → [{ m, text, minor }]
export function clockTicks(nowMs, step, toMin, skipMin = 0) {
  const now = new Date(nowMs);
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const sinceMidnight = (nowMs - midnight) / 60000;
  const out = [];
  for (let k = Math.floor(sinceMidnight / step) + 1; ; k += 1) {
    const t = new Date(midnight); // by the local clock: setHours keeps a DST day's ticks on the hour
    t.setHours(0, k * step, 0, 0);
    const m = (t.getTime() - nowMs) / 60000;
    if (m > toMin) break;
    if (m < skipMin) continue;
    const day = t.getHours() === 0 && t.getMinutes() === 0;
    const text = day
      ? t.toLocaleDateString(undefined, { weekday: 'short' })
      : t.toLocaleTimeString(undefined, t.getMinutes() ? { hour: 'numeric', minute: '2-digit' } : { hour: 'numeric' });
    out.push({ m, text, minor: t.getMinutes() !== 0, day });
  }
  return out;
}
