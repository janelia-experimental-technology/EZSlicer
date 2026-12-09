// Logos sit on a white tile, since most are drawn for a white page. Some are made for a dark
// site header instead (white lettering on a clear background, maybe with a colored mark) and
// all but vanish on white: once such an image has loaded, its tile gets the class "on-dark".
// Checked once per image, on a 32 px canvas.
const seen = new Map(); // src -> true / false

// RGBA pixels -> does the logo show more of itself on a dark tile than on a white one?
// Counted: pixels that stand out on white (luminance < 0.75) and on dark (> 0.35). Images
// without much clear background have a backdrop of their own and keep the white tile.
// (Tuned on the team's 116 vendor logos, 2026-11-12.)
export function isLightOnClear(data) {
  let clear = 0;
  let onWhite = 0;
  let onDark = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 40) {
      clear += 1;
      continue;
    }
    const lum = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
    if (lum < 0.75) onWhite += 1;
    if (lum > 0.35) onDark += 1;
  }
  const n = data.length / 4;
  return n > 0 && clear < n && clear / n >= 0.25 && onDark >= 1.15 * onWhite;
}

function measure(img) {
  try {
    const size = 32;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, size, size);
    return isLightOnClear(g.getImageData(0, 0, size, size).data);
  } catch {
    return false; // an image from elsewhere can't be read back: leave the tile as it is
  }
}

export function watchLightLogo(img, box) {
  const apply = () => {
    const src = img.currentSrc || img.src;
    if (!seen.has(src)) seen.set(src, measure(img));
    box.classList.toggle('on-dark', seen.get(src));
  };
  if (img.complete && img.naturalWidth) apply();
  else img.addEventListener('load', apply, { once: true });
}
