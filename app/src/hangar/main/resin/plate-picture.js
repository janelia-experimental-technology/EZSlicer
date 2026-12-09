// The picture a sliced resin plate carries: the .ctb's big preview (400 x 300), the one the printer shows
// in its file list and while printing. EZSlicer's engine draws it since 0.3.4 (before, it was all black).
// Hangar keeps it as a PNG for each plate it sends, so the Printers tab's card shows what's printing.
//   npm test (tests/resin.test.js)
import zlib from 'node:zlib';

const SIZE = { width: 400, height: 300 };
const REPEAT = 0x20; // a pixel word with this bit set is followed by a run length (its 12 low bits + 1)

// The preview's header is width, height (u32 each), then where its bytes are and how many. The settings
// that point to it are encrypted, so it's found by its size, near the start of the file.
export function ctbPicture(buf, { width = SIZE.width, height = SIZE.height } = {}) {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(width, 0);
  head.writeUInt32LE(height, 4);
  const at = buf.subarray(0, 1 << 20).indexOf(head);
  if (at < 0 || at + 16 > buf.length) return null;
  const offset = buf.readUInt32LE(at + 8);
  const length = buf.readUInt32LE(at + 12);
  if (!length || offset + length > buf.length) return null;
  const data = buf.subarray(offset, offset + length);
  const rgb = Buffer.alloc(width * height * 3);
  let out = 0;
  for (let i = 0; i + 1 < data.length && out < rgb.length;) {
    const word = data[i] | (data[i + 1] << 8);
    i += 2;
    let count = 1;
    if (word & REPEAT) {
      count += (data[i] | (data[i + 1] << 8)) & 0xfff;
      i += 2;
    }
    const r = ((word >> 11) & 0x1f) << 3;
    const g = ((word >> 6) & 0x1f) << 3;
    const b = (word & 0x1f) << 3;
    for (let k = 0; k < count && out < rgb.length; k += 1) {
      rgb[out] = r;
      rgb[out + 1] = g;
      rgb[out + 2] = b;
      out += 3;
    }
  }
  // all one colour (an older engine's black picture): nothing to show
  if (rgb.every((v, i) => v === rgb[i % 3])) return null;
  return { width, height, rgb };
}

let crcTable = null;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, crc]);
}

// The picture's background: the colour in its corner (the engine leaves a margin round the parts).
export const backgroundOf = ({ rgb }) => [rgb[0], rgb[1], rgb[2]];

// An RGB picture as PNG file bytes. clear: a colour to make see-through (the background), so the card's
// outline traces the parts the way it does on the FDM plates' pictures (ui/part-pic.js).
export function pngBytes({ width, height, rgb }, { clear = null } = {}) {
  const channels = clear ? 4 : 3;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits per channel
  header[9] = clear ? 6 : 2; // RGBA : RGB
  const stride = width * channels + 1;
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      const o = y * stride + 1 + x * channels;
      rows[o] = rgb[i];
      rows[o + 1] = rgb[i + 1];
      rows[o + 2] = rgb[i + 2];
      if (clear) rows[o + 3] = rgb[i] === clear[0] && rgb[i + 1] === clear[1] && rgb[i + 2] === clear[2] ? 0 : 255;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
