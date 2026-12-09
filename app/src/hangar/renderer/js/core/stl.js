// STL reader (binary and ASCII). Returns flat triangle positions plus the measurements the
// 3D Print tab shows: bounding box, size, volume, surface area.

export function parseSTL(buffer) {
  const bytes = buffer instanceof ArrayBuffer ? buffer : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  if (bytes.byteLength < 15) throw new Error('That file is too small to be an STL.');
  const view = new DataView(bytes);
  const declared = bytes.byteLength >= 84 ? view.getUint32(80, true) : -1;
  const exactBinary = declared >= 0 && 84 + declared * 50 === bytes.byteLength;
  const head = new TextDecoder().decode(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 512)));
  const looksAscii = /^\s*solid\b/i.test(head) && /facet|endsolid/i.test(new TextDecoder().decode(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 4096))));

  let positions;
  if (exactBinary || (!looksAscii && declared > 0 && 84 + declared * 50 <= bytes.byteLength)) {
    positions = readBinary(view, declared);
  } else if (looksAscii) {
    positions = readAscii(new TextDecoder().decode(bytes));
  } else {
    throw new Error('This doesn\'t look like an STL file.');
  }
  if (!positions.length) throw new Error('The STL has no triangles.');
  return { positions, ...measure(positions) };
}

function readBinary(view, count) {
  const out = new Float32Array(count * 9);
  let o = 84;
  for (let t = 0; t < count; t += 1) {
    o += 12; // facet normal: recomputed later
    for (let k = 0; k < 9; k += 1) {
      out[t * 9 + k] = view.getFloat32(o, true);
      o += 4;
    }
    o += 2;
  }
  return out;
}

function readAscii(text) {
  const values = [];
  const re = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g;
  let m;
  while ((m = re.exec(text))) values.push(+m[1], +m[2], +m[3]);
  const usable = values.length - (values.length % 9);
  return Float32Array.from(values.slice(0, usable));
}

export function measure(p) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let volume = 0;
  let area = 0;
  for (let i = 0; i < p.length; i += 9) {
    const ax = p[i], ay = p[i + 1], az = p[i + 2];
    const bx = p[i + 3], by = p[i + 4], bz = p[i + 5];
    const cx = p[i + 6], cy = p[i + 7], cz = p[i + 8];
    for (let k = 0; k < 9; k += 3) {
      for (let a = 0; a < 3; a += 1) {
        const v = p[i + k + a];
        if (v < min[a]) min[a] = v;
        if (v > max[a]) max[a] = v;
      }
    }
    // signed volume of the tetrahedron (origin, a, b, c)
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    area += Math.sqrt(nx * nx + ny * ny + nz * nz) / 2;
  }
  return {
    triangles: p.length / 9,
    min,
    max,
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
    volume: Math.abs(volume),  // mm³ when the STL is in mm (the usual case)
    area,                      // mm²
  };
}
