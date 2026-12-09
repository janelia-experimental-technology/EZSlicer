// A plate picture: the slicer's render of the parts on a transparent background, on a tile, with
// a high-contrast outline traced around the parts themselves (styles/printers.css: .part-pic), so
// a black part still stands out on a dark tile and a white one on a light tile.
import { h } from './dom.js';

export const partPic = (src, className = '') => h('span', { class: `${className} part-tile`.trim() }, h('img', { class: 'part-pic', src, alt: '' }));
