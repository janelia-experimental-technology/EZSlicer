// Dark / light / follow Windows, and the dark theme's colors (Midnight, Graphite or Slate:
// data-dark on <html>, see theme.css). Switching from a button plays a circular reveal from that
// button (View Transitions), and the native window buttons are recolored to match.
const media = window.matchMedia('(prefers-color-scheme: dark)');
let preference = 'dark';
let darkColors = 'midnight';
const listeners = new Set();

// The dark theme's colors, in the order Settings shows them. Keep in step with theme.css,
// main.js (THEME_CHROME) and theme-boot.js.
export const DARK_COLORS = [
  { id: 'midnight', label: 'Midnight', note: 'Navy, the jET colors' },
  { id: 'graphite', label: 'Graphite', note: 'Neutral grey, solid panels' },
  { id: 'slate', label: 'Slate', note: 'Lighter blue-grey, solid panels' },
];
const isDarkColors = (id) => DARK_COLORS.some((c) => c.id === id);

export function resolve(pref = preference) {
  if (pref === 'system') return media.matches ? 'dark' : 'light';
  return pref === 'light' ? 'light' : 'dark';
}

export function currentTheme() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

export function themePreference() {
  return preference;
}

export function currentDarkColors() {
  return darkColors;
}

function syncTitlebar() {
  const css = getComputedStyle(document.documentElement);
  window.hangar?.window.setTitleBarColors({
    color: css.getPropertyValue('--titlebar').trim(),
    symbolColor: css.getPropertyValue('--text-2').trim(),
  });
}

// pref: 'dark' | 'light' | 'system'. dark: the dark theme's colors (left as they are when not given).
export function applyTheme(pref, { from, dark } = {}) {
  preference = pref;
  if (dark !== undefined) darkColors = isDarkColors(dark) ? dark : 'midnight';
  const root = document.documentElement;
  const next = resolve(pref);
  const shows = (theme, colors) => (theme === 'dark' ? `dark:${colors}` : 'light');
  const looksTheSame = shows(next, darkColors) === shows(currentTheme(), root.dataset.dark ?? 'midnight');
  const change = () => {
    root.dataset.theme = next;
    root.dataset.dark = darkColors;
    syncTitlebar();
    for (const fn of listeners) fn(next);
  };
  if (looksTheSame) {
    change();
    return;
  }
  const reduce = root.classList.contains('reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!from || reduce || !document.startViewTransition) {
    change();
    return;
  }
  const rect = from.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const transition = document.startViewTransition(change);
  transition.ready.then(() => {
    root.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration: 560, easing: 'cubic-bezier(.4,0,.2,1)', pseudoElement: '::view-transition-new(root)' },
    );
  }).catch(() => {});
}

export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

media.addEventListener('change', () => {
  if (preference === 'system') applyTheme('system');
});
