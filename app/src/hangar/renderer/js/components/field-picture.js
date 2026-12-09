// A picture beside a field while it's pointed at or has the keyboard: the support settings' drawings
// in the profile editor (record-editor.js, schema.pictures) and on 3D Print's Supports card.
import { h } from '../ui/dom.js';

// A picture of what a setting changes (SVG markup, e.g. support-pictures.js), shown beside it (left of
// it when there's room) while the pointer is over the field or it has the keyboard. One at a time,
// made on first use.
//
// It belongs to the field showing it (owner), and goes as soon as that field does: a drawer that's
// saved or closed under the pointer removes its fields without a mouseleave, so the picture is also
// taken down when its field leaves the page, on any click, Escape, scroll or the window losing focus.
let pictureEl = null;
let owner = null;
let watch = 0;

function hidePicture() {
  owner = null;
  clearInterval(watch);
  watch = 0;
  pictureEl?.classList.remove('on');
}

let listening = false;
function listenOnce() {
  if (listening) return;
  listening = true;
  const away = () => hidePicture();
  document.addEventListener('pointerdown', away, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') away(); }, true);
  document.addEventListener('scroll', away, true);
  window.addEventListener('blur', away);
}

export function showsPicture(wrap, svgMarkup, label) {
  const show = () => {
    listenOnce();
    if (!pictureEl) {
      pictureEl = h('div', { class: 'support-picture', role: 'tooltip', 'aria-hidden': 'true' });
      document.body.append(pictureEl);
    }
    owner = wrap;
    pictureEl.innerHTML = svgMarkup; // our own drawings (support-pictures.js), never typed text
    pictureEl.append(h('div', { class: 'support-picture-label' }, label));
    const r = wrap.getBoundingClientRect();
    const w = 260;
    // to the left of the drawer when there's room, else just under the field
    const left = r.left - w - 14 > 8 ? r.left - w - 14 : Math.min(window.innerWidth - w - 8, r.left);
    const top = r.left - w - 14 > 8 ? Math.max(8, Math.min(window.innerHeight - 200, r.top + r.height / 2 - 95)) : r.bottom + 6;
    Object.assign(pictureEl.style, { left: `${left}px`, top: `${top}px`, width: `${w}px` });
    pictureEl.classList.add('on');
    // its field gone (the drawer saved or closed, the card redrawn) or hidden: the picture goes too
    clearInterval(watch);
    watch = setInterval(() => {
      if (owner !== wrap) return;
      if (!wrap.isConnected || wrap.offsetParent === null) hidePicture();
    }, 150);
  };
  const hide = () => { if (owner === wrap) hidePicture(); };
  wrap.addEventListener('mouseenter', show);
  wrap.addEventListener('mouseleave', () => { if (!wrap.contains(document.activeElement)) hide(); });
  wrap.addEventListener('focusin', show);
  wrap.addEventListener('focusout', hide);
}

// for tests: whether a picture is showing
export const pictureShowing = () => Boolean(pictureEl?.classList.contains('on'));
