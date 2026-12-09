// How lively Hangar is: Settings → Calmness, from 0 (calm) to 4 (max). Holding the slider at
// max breaks through into extreme airplane mode, which counts as level 5 here.
export const LEVELS = [
  { name: 'Calm', text: 'No animations and no flying planes.' },
  { name: 'Gentle', text: 'Soft animations. The paper planes stay parked.' },
  { name: 'Normal', text: 'A paper plane takes off when you save.' },
  { name: 'Lively', text: 'More planes, longer throws, easier loop-the-loops.' },
  { name: 'Max', text: 'Everything turned up. Keep holding…' },
];

export const EXTREME = {
  name: 'Extreme airplane mode',
  text: 'Planes everywhere. Drag the slider back down to land.',
};

export const MAX_LEVEL = LEVELS.length - 1;
export const DEFAULT_LEVEL = 2;

const root = () => document.documentElement;

export function applyMotion({ liveliness = DEFAULT_LEVEL, extreme = false } = {}) {
  const level = Math.max(0, Math.min(MAX_LEVEL, Math.round(Number(liveliness))));
  root().dataset.liveliness = String(level);
  root().classList.toggle('reduce-motion', level === 0);
  root().classList.toggle('extreme', Boolean(extreme) && level === MAX_LEVEL);
}

// 0 … 4, or 5 in extreme airplane mode. Windows "show animations" off counts as calm.
export function motionLevel() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return 0;
  if (root().classList.contains('extreme')) return 5;
  const level = Number(root().dataset.liveliness);
  return Number.isFinite(level) ? level : DEFAULT_LEVEL;
}

export function isCalm() {
  return motionLevel() === 0;
}
