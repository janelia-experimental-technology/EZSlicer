// Auto orient for the resin slicer (3D Print → Resin). First the way that sits flattest with the least
// overhang, as on the FDM plate (plate.js autoOrient). Printed straight on the plate (no supports),
// that's it. On supports, the part is then tipped 30°, the tilt the Resin tab's "30° tilt" gives, so
// no big flat face meets the screen all at once (smaller layers peel off more gently). It tips about
// whichever of the plate's axes keeps it lowest (fewer layers, a shorter print), then the way that
// needs the least support.   npm test (tests/resin.test.js)
import { I3, autoOrient, mul3, orientationScore, rotationAbout, tilt } from './plate.js';

export const RESIN_TILT_DEG = 30;
const DEG = Math.PI / 180;

// where the plate's "up" points in the part's own coordinates: the same for two orientations that
// differ only by a turn on the plate
function upOf(obj) {
  const m = mul3(rotationAbout('z', obj.rotZ ?? 0), obj.rot ?? I3);
  return [m[6], m[7], m[8]];
}

// supports: whether the part sits on supports (the Supports card isn't on None).
// Returns { obj, changed }: the part turned (or as it was when it's already that way).
export function resinOrient(obj, { supports = true } = {}) {
  const flat = autoOrient(obj).obj;
  let best = flat;
  if (supports) {
    best = null;
    let bestKey = null;
    for (const axis of ['x', 'y']) {
      for (const sign of [1, -1]) {
        const turned = tilt(flat, axis, sign * RESIN_TILT_DEG * DEG);
        // lowest first (to half a millimetre), then the least overhang to support
        const key = [Math.round(turned.size[2] * 2), orientationScore(turned.base, [0, 0, -1]).overhang];
        if (!bestKey || key[0] < bestKey[0] || (key[0] === bestKey[0] && key[1] < bestKey[1] - 1e-6)) {
          best = turned;
          bestKey = key;
        }
      }
    }
  }
  const before = upOf(obj);
  const after = upOf(best);
  const same = before.every((v, i) => Math.abs(v - after[i]) < 1e-3);
  return same ? { obj, changed: false } : { obj: best, changed: true };
}
