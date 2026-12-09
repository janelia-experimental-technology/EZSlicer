// Themed toasts, dialogs, drawers and popovers (no browser alert/confirm anywhere).
// Esc closes the top-most layer.
import { h } from './dom.js';
import { icon } from './icons.js';
import { play } from '../core/sounds.js';

const layers = [];

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !layers.length) return;
  event.preventDefault();
  event.stopPropagation();
  layers.at(-1).dismiss();
}, true);

function pushLayer(layer) {
  layers.push(layer);
  return () => {
    const i = layers.indexOf(layer);
    if (i >= 0) layers.splice(i, 1);
  };
}

export function hasOpenLayer() {
  return layers.length > 0;
}

function animateOut(el, cls = 'closing', ms = 200) {
  return new Promise((resolve) => {
    if (!el?.isConnected) return resolve();
    el.classList.add(cls);
    const done = () => {
      el.remove();
      resolve();
    };
    el.addEventListener('animationend', done, { once: true });
    setTimeout(done, ms + 60);
  });
}

// ---- toast ----------------------------------------------------------------------------
const TOAST_ICONS = { info: 'info', success: 'check', error: 'alert', warning: 'alert' };

export function toast(message, { tone = 'info', iconName, action, timeout = 3800 } = {}) {
  let stack = document.querySelector('.toast-stack');
  if (!stack) {
    stack = h('div', { class: 'toast-stack', 'aria-live': 'polite' });
    document.body.append(stack);
  }
  let timer;
  const dismiss = () => {
    clearTimeout(timer);
    animateOut(el, 'leaving', 200).then(() => {
      if (!stack.children.length) stack.remove();
    });
  };
  const el = h('div', { class: `toast ${tone}`, role: 'status' },
    icon(iconName ?? TOAST_ICONS[tone] ?? 'info'),
    h('div', { class: 'toast-msg' }, message),
    action && h('button', {
      class: 'btn btn-sm',
      type: 'button',
      onclick: () => {
        dismiss();
        action.run();
      },
    }, action.label),
    h('button', { class: 'icon-btn sm', type: 'button', title: 'Dismiss', onclick: dismiss }, icon('x')),
  );
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(dismiss, timeout);
  };
  el.addEventListener('mouseenter', () => clearTimeout(timer));
  el.addEventListener('mouseleave', arm);
  stack.append(el);
  arm();
  return { dismiss };
}

// ---- modal ------------------------------------------------------------------------------
export function openModal({ title, iconName, tone, body, actions = [], wide = false, dismissable = true, onClose, focus } = {}) {
  const returnFocus = document.activeElement;
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });
  let closed = false;

  const backdrop = h('div', { class: 'layer-backdrop' });
  const actionBar = h('footer', { class: 'modal-actions' });
  const modal = h('section', {
    class: `modal${wide ? ' wide' : ''}`,
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title,
    style: tone ? { '--tone': `var(--${tone})` } : undefined,
  },
  h('header', { class: 'modal-head' },
    iconName && h('div', { class: 'modal-icon' }, icon(iconName)),
    h('h2', {}, title),
    dismissable && h('button', { class: 'icon-btn', type: 'button', title: 'Close', onclick: () => close(undefined) }, icon('x'))),
  h('div', { class: 'modal-body' }, body),
  actions.length ? actionBar : null);
  const wrap = h('div', { class: 'modal-wrap' }, modal);

  for (const action of actions) {
    const btn = h('button', {
      type: 'button',
      class: `btn${action.primary ? ' btn-primary' : ''}${action.danger ? ' btn-danger-solid' : ''}${action.ghost ? ' btn-ghost' : ''}${action.left ? ' left' : ''}`,
      onclick: async () => {
        if (action.onClick) {
          const keepOpen = (await action.onClick()) === false;
          if (keepOpen) return;
        }
        close(action.value);
      },
    }, action.icon && icon(action.icon), h('span', { class: 'label' }, action.label));
    if (action.id) btn.dataset.action = action.id;
    actionBar.append(btn);
  }

  const removeLayer = pushLayer({ dismiss: () => dismissable && close(undefined) });

  function close(value) {
    if (closed) return;
    closed = true;
    removeLayer();
    play('modal-close');
    animateOut(modal, 'closing', 160);
    animateOut(backdrop, 'closing', 160).then(() => wrap.remove());
    onClose?.(value);
    resolveDone(value);
    if (returnFocus?.isConnected) returnFocus.focus();
  }

  if (dismissable) backdrop.addEventListener('click', () => close(undefined));
  document.body.append(backdrop, wrap);
  play('modal-open');
  requestAnimationFrame(() => {
    // first match by priority, not by document order (the header's close button comes first)
    const order = [focus, '[autofocus]', '.modal-body input:not([type=range])', '.modal-body textarea', '.modal-actions .btn-primary', '.modal-actions .btn-danger-solid', '.modal-actions button', 'button'];
    for (const selector of order.filter(Boolean)) {
      const el = modal.querySelector(selector);
      if (el) {
        el.focus();
        break;
      }
    }
  });
  return { el: modal, close, done };
}

export function confirmDialog({ title, message, confirmLabel = 'OK', cancelLabel = 'Cancel', destructive = false, iconName, tone } = {}) {
  const modal = openModal({
    title,
    iconName: iconName ?? (destructive ? 'trash' : 'info'),
    tone: tone ?? (destructive ? 'danger' : undefined),
    body: typeof message === 'string' ? h('p', {}, message) : message,
    actions: [
      { label: cancelLabel, value: false, ghost: true },
      { label: confirmLabel, value: true, primary: !destructive, danger: destructive },
    ],
  });
  return modal.done.then((v) => v === true);
}

export function choiceDialog({ title, message, choices, iconName, tone } = {}) {
  const modal = openModal({
    title,
    iconName,
    tone,
    body: typeof message === 'string' ? h('p', {}, message) : message,
    actions: choices.map((c) => ({ ...c })),
  });
  return modal.done.then((v) => (v === undefined ? null : v));
}

// ---- drawer -----------------------------------------------------------------------------
export function openDrawer({ title, sub, lead, body, foot, accent, onRequestClose, onClosed } = {}) {
  const returnFocus = document.activeElement;
  let closed = false;
  const backdrop = h('div', { class: 'layer-backdrop' });
  const titleEl = h('h2', {}, title);
  const subEl = h('div', { class: 'sub' }, sub ?? '');
  const drawer = h('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, style: accent ? { '--sec': accent } : undefined },
    h('header', { class: 'drawer-head' },
      lead,
      h('div', { style: { flex: '1', minWidth: '0' } }, titleEl, subEl),
      h('button', { class: 'icon-btn', type: 'button', title: 'Close (Esc)', onclick: () => requestClose() }, icon('x'))),
    h('div', { class: 'drawer-body' }, body),
    foot ? h('footer', { class: 'drawer-foot' }, foot) : null);

  const removeLayer = pushLayer({ dismiss: () => requestClose() });

  async function requestClose() {
    if (closed) return;
    if (onRequestClose && (await onRequestClose()) === false) return;
    close();
  }

  function close() {
    if (closed) return;
    closed = true;
    removeLayer();
    play('drawer-close');
    animateOut(drawer, 'closing', 200);
    animateOut(backdrop, 'closing', 200);
    onClosed?.();
    if (returnFocus?.isConnected) returnFocus.focus();
  }

  backdrop.addEventListener('click', () => requestClose());
  document.body.append(backdrop, drawer);
  play('drawer-open');
  return {
    el: drawer,
    close,
    requestClose,
    setTitle(text) { titleEl.textContent = text; },
    setSub(text) { subEl.textContent = text; },
  };
}

// ---- popover ----------------------------------------------------------------------------
export function openPopover(anchor, content, { onClose, width } = {}) {
  const pop = h('div', { class: 'popover', role: 'dialog', style: width ? { width: `${width}px` } : undefined }, content);
  document.body.append(pop);
  const rect = anchor.getBoundingClientRect();
  const pr = pop.getBoundingClientRect();
  let left = rect.left;
  if (left + pr.width > innerWidth - 12) left = innerWidth - pr.width - 12;
  let top = rect.bottom + 6;
  if (top + pr.height > innerHeight - 12) top = Math.max(12, rect.top - pr.height - 6);
  pop.style.left = `${Math.max(12, left)}px`;
  pop.style.top = `${top}px`;

  let closed = false;
  const removeLayer = pushLayer({ dismiss: () => close() });
  const onDown = (e) => {
    if (!pop.contains(e.target) && !anchor.contains(e.target)) close();
  };
  setTimeout(() => document.addEventListener('pointerdown', onDown, true));

  function close() {
    if (closed) return;
    closed = true;
    removeLayer();
    document.removeEventListener('pointerdown', onDown, true);
    pop.remove();
    onClose?.();
  }
  return { el: pop, close };
}
