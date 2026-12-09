// 3D Print › History: every Bambu print that ended, from jET Shop's print history (GET /api/v1/history, jET Shop
// 0.6.0 / API 1.4, feature history.list). jET Shop logs each print it sees end, whoever started it (its queue, Bambu
// Studio or the printer's screen). Newest first, a day at a time; filter by printer, how it ended, or words in the
// name or the person; Load more pages back; Save as CSV keeps what's shown.
import { fill, h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { toast } from '../ui/popups.js';
import { hm } from '../core/shop-plan.js';

const PAGE = 100;
const OUTCOME = { done: ['Done', 'ok'], failed: ['Failed', 'bad'], cancelled: ['Stopped', 'off'] };

const dayOf = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const timeOf = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const usedOf = (j) => [j.material, j.grams ? `${Math.round(j.grams * 10) / 10} g` : '', j.parts ? `${j.parts} part${j.parts === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');

export function printHistory(ctx) {
  const shop = ctx.shop;
  const root = h('div', { class: 'ph' });
  const f = { printer: '', outcome: '', q: '' };
  let jobs = [];
  let more = false;
  let total = 0;
  let loading = false;
  let error = '';
  let missing = false; // jET Shop older than 0.6.0

  const query = (before = '') => {
    const p = new URLSearchParams({ limit: String(PAGE) });
    if (before) p.set('before', before);
    for (const k of ['printer', 'outcome', 'q']) if (f[k]) p.set(k, f[k]);
    return `/api/v1/history?${p}`;
  };

  let again = null; // asked for while a load was under way: run it when that one ends (the newest ask wins)
  async function load({ next = false } = {}) {
    if (loading) {
      again = { next };
      return;
    }
    loading = true;
    error = '';
    render();
    try {
      const r = await shop.call('GET', query(next ? jobs.at(-1)?.endedAt ?? '' : ''));
      if (r?.status === 404) missing = true;
      else if (!r?.ok) error = r?.data?.error?.message ?? r?.error ?? `jET Shop answered ${r?.status ?? 'nothing'}.`;
      else {
        missing = false;
        jobs = next ? [...jobs, ...(r.data.jobs ?? [])] : (r.data.jobs ?? []);
        more = Boolean(r.data.more);
        total = Number(r.data.total) || jobs.length;
      }
    } catch (err) {
      error = err.message;
    } finally {
      loading = false;
      render();
      if (again) {
        const a = again;
        again = null;
        load(a);
      }
    }
  }

  let typing = null;
  const search = h('input', {
    class: 'input ph-search', type: 'search', placeholder: 'Search names and people', 'aria-label': 'Search the history',
    oninput: (e) => { clearTimeout(typing); typing = setTimeout(() => { f.q = e.target.value.trim(); load(); }, 300); },
  });

  function saveCsv() {
    const cell = (v) => (/[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ''));
    const head = ['Ended', 'Started', 'Printer', 'Print', 'Plate', 'Person', 'Minutes', 'Outcome', 'Material', 'Grams', 'Parts'];
    const rows = jobs.map((j) => [j.endedAt, j.startedAt, j.printer, j.name, j.plate, j.person, Math.round((j.seconds ?? 0) / 60), j.outcome, j.material, j.grams, j.parts]);
    const text = [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
    ctx.api.files.saveText({ title: 'Save the print history', defaultName: `Print history ${new Date().toISOString().slice(0, 10)}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }], text })
      .then((file) => { if (file) toast('Saved.', { tone: 'success' }); })
      .catch((err) => toast(`Couldn’t save it: ${err.message}`, { tone: 'error' }));
  }

  function render() {
    const printers = shop.printers().filter((p) => p.kind === 'bambu-printer' || /Bambu/.test(p.model ?? ''));
    const select = (key, options, label) => h('select', { class: 'input ph-select', 'aria-label': label, onchange: (e) => { f[key] = e.target.value; load(); } },
      options.map(([v, t]) => h('option', { value: v, selected: f[key] === v }, t)));
    const bar = h('div', { class: 'ph-bar' },
      select('printer', [['', 'Every printer'], ...printers.map((p) => [p.id, p.name])], 'Printer'),
      select('outcome', [['', 'However it ended'], ['done', 'Done'], ['failed', 'Failed'], ['cancelled', 'Stopped']], 'How it ended'),
      search,
      h('span', { class: 'faint ph-count' }, jobs.length ? `${jobs.length}${total > jobs.length ? ` of ${total}` : ''} print${total === 1 ? '' : 's'}` : ''),
      h('button', { class: 'btn btn-sm btn-ghost', type: 'button', title: 'Look again', onclick: () => load() }, icon('rotate'), 'Refresh'),
      h('button', { class: 'btn btn-sm', type: 'button', disabled: !jobs.length, title: 'The prints shown here, as a spreadsheet', onclick: saveCsv }, icon('download'), 'Save as CSV'));
    if (missing) {
      return fill(root, h('div', { class: 'notice' }, icon('info'), h('div', { class: 'notice-body' },
        h('p', {}, 'The print history needs jET Shop 0.6.0 or newer on jetliquid.'),
        h('p', { class: 'faint' }, 'Once it’s there, every print that ends is kept here, whoever started it.'))));
    }
    // a heading for each day
    const body = [];
    let day = '';
    for (const j of jobs) {
      const d = dayOf(j.endedAt);
      if (d !== day) {
        day = d;
        body.push(h('div', { class: 'ph-day' }, d));
      }
      const [word, tone] = OUTCOME[j.outcome] ?? [j.outcome, ''];
      body.push(h('div', { class: `ph-row ${tone}` },
        h('span', { class: 'ph-time', title: `Started ${new Date(j.startedAt).toLocaleString()}${j.estimated ? ' (about: jET Shop first saw it mid-print)' : ''}` }, timeOf(j.endedAt)),
        h('span', { class: `ph-outcome ${tone}` }, word),
        h('b', { class: 'ph-name', title: j.name }, j.name || '(no name)', j.plate > 1 ? h('span', { class: 'faint' }, ` · plate ${j.plate}`) : null),
        h('span', { class: 'ph-printer' }, j.printer ?? ''),
        h('span', { class: 'ph-person' }, j.person ?? h('span', { class: 'faint', title: 'Started in Bambu Studio or on the printer, so nobody is named' }, '—')),
        h('span', { class: 'ph-took' }, hm(Math.round((j.seconds ?? 0) / 60))),
        h('span', { class: 'ph-used faint' }, usedOf(j))));
    }
    fill(root, bar,
      error ? h('div', { class: 'notice warn' }, icon('alert'), h('div', { class: 'notice-body' }, h('p', {}, `Couldn’t read the history: ${error}`))) : null,
      !jobs.length && !loading && !error ? h('p', { class: 'faint ph-empty' }, f.printer || f.outcome || f.q ? 'No prints match.' : 'No prints have ended since jET Shop started keeping the history.') : null,
      jobs.length ? h('div', { class: 'ph-list' },
        h('div', { class: 'ph-row ph-head' }, h('span', {}, 'Ended'), h('span', {}, 'How'), h('span', {}, 'Print'), h('span', {}, 'Printer'), h('span', {}, 'Who'), h('span', {}, 'Took'), h('span', {}, 'Used')),
        body) : null,
      more ? h('button', { class: 'btn ph-more', type: 'button', disabled: loading, onclick: () => load({ next: true }) }, loading ? 'Loading…' : 'Load more') : null,
      loading && !jobs.length ? h('p', { class: 'faint ph-empty' }, 'Reading the history…') : null);
    // keep the search box (and what's typed) as it is
    if (document.activeElement !== search) search.value = f.q;
  }

  load();
  // a print that just ended shows up without a refresh (jET Shop's events carry queue.finished for queued plates;
  // a print from Bambu Studio is noticed when a printer stops printing)
  let printing = new Set();
  const off = shop.onChange((s) => {
    const now = new Set((s?.printers ?? []).filter((p) => p.state === 'printing').map((p) => p.id));
    const ended = [...printing].some((id) => !now.has(id)) || (s?.events ?? []).some((e) => e.type === 'queue.finished');
    printing = now;
    if (ended && root.isConnected) setTimeout(() => load(), 3000);
  });
  root.dispose = () => { off?.(); };
  return root;
}
