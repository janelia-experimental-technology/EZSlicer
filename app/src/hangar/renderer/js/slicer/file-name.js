// The name a sliced plate goes to a printer (or the queue) under. It starts as the parts' names; Send
// and Add to queue let you type another. A name typed for a slice sticks to that slice (sending it
// again, or queueing it, starts from it). The printer's own extension is added when the file is made.
//   npm test (tests/slicer.test.js)
import { h } from '../ui/dom.js';

const typed = new Map(); // job id -> the name typed for it

export const MAX_NAME = 60;

// What was typed, made fit for a file name: the extension left off if it was typed too, characters no
// file name may hold taken out, spaces tidied, cut to MAX_NAME. '' when nothing usable is left.
export function cleanFileName(text, { ext = [] } = {}) {
  let name = String(text ?? '').trim();
  const lower = name.toLowerCase();
  const typedExt = [].concat(ext).filter(Boolean).sort((a, b) => b.length - a.length).find((e) => lower.endsWith(e.toLowerCase()));
  if (typedExt) name = name.slice(0, -typedExt.length);
  name = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return name.slice(0, MAX_NAME).trim().replace(/[. ]+$/, '');
}

// The name typed for a slice ('' if none), and the name for it: that, else its part's name (the
// first part on the plate: partName, set by the slicers), else the slice's own ("Bracket + 2").
export const typedName = (job) => (job?.id && typed.get(job.id)) || '';
export const nameFor = (job) => typedName(job) || job?.partName || job?.name || '';

export function rememberName(job, name) {
  if (job?.id && name) typed.set(job.id, name);
}

// The field: "File name", the name to edit and the extension after it. ext: shown after the box
// (the first one), and taken off if typed. Returns { el, input, value() }: value() is the cleaned
// name, or the slice's own when the box is left empty.
export function fileNameField(job, { ext = [] } = {}) {
  const exts = [].concat(ext);
  const input = h('input', {
    class: 'input', value: nameFor(job), maxlength: String(MAX_NAME + 12), spellcheck: 'false', 'aria-label': 'File name',
    title: 'The name the file goes to the printer under',
  });
  const el = h('div', { class: 'field' }, h('label', {}, 'File name'),
    h('div', { class: 'fname' }, input, exts[0] ? h('span', { class: 'fname-ext' }, exts[0]) : null));
  return {
    el,
    input,
    value: () => cleanFileName(input.value, { ext: exts }) || cleanFileName(job?.partName || job?.name, { ext: exts }) || 'plate',
  };
}
