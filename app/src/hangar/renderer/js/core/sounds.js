// UI sounds from the jET sound kit, used sparingly: navigation, saves, deletes, drops,
// pop-ups and errors. Never on hover or on every click.
import { createSoundPlayer } from '/assets/sound-kit/sound-player.js';

const PRELOAD = [
  'click-soft', 'confirm', 'error', 'notification', 'save', 'delete', 'undo', 'drop',
  'modal-open', 'modal-close', 'drawer-open', 'drawer-close', 'navigation-forward',
  'toggle-on', 'toggle-off', 'success', 'app-ready', 'warning',
];

let player = null;
let enabled = true;
let volume = 0.6;

export async function initSounds(options = {}) {
  enabled = options.enabled ?? true;
  volume = options.volume ?? 0.6;
  try {
    player = await createSoundPlayer({ enabled, volume });
    player.preload(PRELOAD).catch(() => {});
  } catch (err) {
    console.warn('Sounds unavailable:', err.message);
  }
}

export function play(id, opts) {
  if (!player || !enabled) return;
  player.play(id, opts).catch(() => {});
}

export function setSoundsEnabled(value) {
  enabled = Boolean(value);
  player?.setEnabled(enabled);
}

export function setVolume(value) {
  volume = Number(value);
  player?.setVolume(volume);
}

export function soundsEnabled() {
  return enabled;
}
