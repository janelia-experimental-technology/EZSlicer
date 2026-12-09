// Importing a spreadsheet (Excel or CSV, with a column-mapping preview) and CSV export for any list.
import { h } from '../ui/dom.js';
import { openModal, toast } from '../ui/popups.js';
import { flyPlane } from '../ui/fx.js';
import { play } from '../core/sounds.js';
import { csvToObjects, toCSV } from '../core/csv.js';
import { plural } from '../core/format.js';
import { IGNORE, NOTES, buildEntries, guessMapping } from '../core/import-map.js';

export async function importCsv({ schema, text, fileName, ctx }) {
  const { headers, records } = csvToObjects(text);
  return importTable({ schema, table: { headers, records, links: [] }, fileName, ctx });
}

// table: { headers, records: [{ header: text }], links: [{ header: hyperlink }] }
// original: where the untouched copy of the imported file was kept
export async function importTable({ schema, table, fileName, ctx, original }) {
  const { headers, records, links = [] } = table;
  if (!headers.length || !records.length) {
    play('error');
    toast(`${fileName ?? 'That file'} has no rows to import.`, { tone: 'error' });
    return;
  }
  const mapping = guessMapping(schema, headers);
  const existing = new Set(ctx.store.peek(schema.id).map((r) => String(r[schema.titleField] ?? '').trim().toLowerCase()));
  let skipDuplicates = true;

  const summary = h('p', { style: { marginBottom: '12px' } });
  const mapRows = headers.map((header) => {
    const sample = records.find((r) => r[header])?.[header] ?? '';
    const select = h('select', { class: 'select', style: { height: '32px' } },
      schema.fields.map((f) => h('option', { value: f.key, selected: mapping[header] === f.key }, f.label)),
      schema.fields.some((f) => f.key === 'notes') && h('option', { value: NOTES, selected: mapping[header] === NOTES }, 'Add to Notes'),
      h('option', { value: IGNORE, selected: mapping[header] === IGNORE }, 'Don’t import'));
    select.addEventListener('change', () => {
      mapping[header] = select.value;
      refresh();
    });
    return h('div', { class: 'dt-row', style: { '--cols': '1fr 1.2fr 1fr', cursor: 'default', animation: 'none' } },
      h('div', { class: 'dt-cell dt-title' }, header),
      h('div', { class: 'dt-cell muted', title: sample }, sample || '—'),
      h('div', { class: 'dt-cell', style: { overflow: 'visible' } }, select));
  });
  const dupToggle = h('button', { class: 'switch on', type: 'button', role: 'switch', 'aria-checked': 'true' });
  dupToggle.addEventListener('click', () => {
    skipDuplicates = !skipDuplicates;
    dupToggle.classList.toggle('on', skipDuplicates);
    dupToggle.setAttribute('aria-checked', String(skipDuplicates));
    refresh();
  });

  const plan = () => {
    const entries = buildEntries(schema, records, mapping, links);
    const named = entries.filter((e) => String(e[schema.titleField] ?? '').trim());
    const dupes = named.filter((e) => existing.has(String(e[schema.titleField]).trim().toLowerCase()));
    const toSave = skipDuplicates ? named.filter((e) => !dupes.includes(e)) : named;
    return { entries, named, dupes, toSave, noName: entries.length - named.length };
  };

  let importBtn;
  const refresh = () => {
    const p = plan();
    const title = schema.fields.find((f) => f.key === schema.titleField).label;
    summary.replaceChildren(
      `${plural(records.length, 'row')} in ${fileName ?? 'the file'}. `,
      h('b', {}, `${plural(p.toSave.length, schema.singular, schema.plural)} will be added`),
      p.dupes.length ? `, ${p.dupes.length} already in the list${skipDuplicates ? ' (skipped)' : ''}` : '',
      p.noName ? `, ${p.noName} without a ${title.toLowerCase()} (skipped)` : '',
      '.',
    );
    if (importBtn) {
      importBtn.disabled = !p.toSave.length;
      importBtn.querySelector('.label').textContent = `Import ${p.toSave.length}`;
    }
  };

  const body = h('div', {},
    summary,
    original && h('p', { class: 'faint', style: { fontSize: '12.5px', marginTop: '-6px', marginBottom: '12px' } }, 'The file itself isn’t changed.'),
    h('div', { class: 'dtable', style: { boxShadow: 'none', marginBottom: '14px' } },
      h('div', { class: 'dt-row dt-head', style: { '--cols': '1fr 1.2fr 1fr' } },
        h('div', { class: 'dt-cell' }, 'Column in file'), h('div', { class: 'dt-cell' }, 'Example'), h('div', { class: 'dt-cell' }, 'Goes to')),
      mapRows),
    h('div', { class: 'set-row' },
      h('div', { class: 'label' }, h('b', {}, 'Skip ones already in the list'), h('span', {}, `Matched by ${schema.fields.find((f) => f.key === schema.titleField).label.toLowerCase()}, ignoring case`)),
      dupToggle));

  const modal = openModal({
    title: `Import ${schema.plural}`,
    iconName: 'upload',
    tone: undefined,
    wide: true,
    body,
    actions: [
      { label: 'Cancel', ghost: true },
      {
        id: 'import',
        label: 'Import',
        icon: 'upload',
        primary: true,
        onClick: async () => {
          const { toSave } = plan();
          importBtn.disabled = true;
          let done = 0;
          let failed = 0;
          for (const entry of toSave) {
            try {
              const res = await ctx.store.save(schema.id, entry);
              if (!res.ok) failed += 1;
            } catch {
              failed += 1;
            }
            done += 1;
            importBtn.querySelector('.label').textContent = `Importing ${done}/${toSave.length}…`;
          }
          play(failed ? 'warning' : 'success');
          flyPlane(importBtn, { color: `var(--c-${schema.section})` });
          toast(failed
            ? `Imported ${toSave.length - failed}; ${failed} couldn’t be saved.`
            : `Imported ${plural(toSave.length, schema.singular, schema.plural)}.`, { tone: failed ? 'warning' : 'success' });
          return true;
        },
      },
    ],
  });
  modal.el.style.setProperty('--sec', `var(--c-${schema.section})`);
  importBtn = modal.el.querySelector('[data-action="import"]');
  refresh();
}

export async function exportCsv({ schema, rows, ctx }) {
  const headers = [...schema.fields.map((f) => f.label), 'Added by', 'Added', 'Last edited by', 'Last edited'];
  const body = rows.map((r) => [
    ...schema.fields.map((f) => (Array.isArray(r[f.key]) ? r[f.key].join('; ') : r[f.key] ?? '')),
    r.createdBy ?? '', r.createdAt ?? '', r.updatedBy ?? '', r.updatedAt ?? '',
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const saved = await ctx.api.files.saveText({
    title: `Export ${schema.plural}`,
    defaultName: `jET ${schema.title} ${today}.csv`,
    filters: [{ name: 'CSV', extensions: ['csv'] }],
    text: toCSV([headers, ...body]),
  });
  if (!saved) return;
  play('save');
  toast(`Exported ${plural(rows.length, schema.singular, schema.plural)} to ${saved.name}.`, {
    tone: 'success',
    action: { label: 'Show', run: () => ctx.api.shell.showItem(saved.path) },
  });
}

// Pick an Excel workbook or CSV and import it. The file itself is never changed: a copy is kept
// in the lists folder's _originals.
export async function pickAndImport({ schema, ctx }) {
  let file;
  try {
    file = await ctx.api.files.openTable({ title: `Import ${schema.plural} from Excel or CSV` });
  } catch (err) {
    play('error');
    toast(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), { tone: 'error', timeout: 8000 });
    return;
  }
  if (file) await importFile({ schema, file, ctx });
}

export async function importFile({ schema, file, ctx }) {
  const tables = file.tables ?? [];
  if (!tables.length) {
    play('error');
    toast(`${file.name} has no rows to import.`, { tone: 'error' });
    return;
  }
  let table = tables[0];
  if (tables.length > 1) {
    const { choiceDialog } = await import('../ui/popups.js');
    const pick = await choiceDialog({
      title: `Which sheet of ${file.name}?`,
      iconName: 'upload',
      message: 'The workbook has more than one sheet with rows in it.',
      choices: tables.map((t, i) => ({ label: `${t.sheet} (${t.records.length})`, value: String(i), primary: i === 0 })),
    });
    if (pick === null) return;
    table = tables[Number(pick)];
  }
  await importTable({ schema, table, fileName: tables.length > 1 ? `${file.name} · ${table.sheet}` : file.name, ctx, original: file.original });
}
