// Small pictures of models for the Recent tab (slicer/recent-models.js): the mesh seen from the front
// corner, flat-shaded, drawn back to front on an OffscreenCanvas. Off the main thread so a big STL
// doesn't stall the slicer. In: { id, positions (triangle soup), size, color }; out: { id, url } (a WebP
// data URL) or { id, error }.
const MAX_TRIS = 40000;

self.onmessage = async (e) => {
  const { id, positions: p, size = 96, color = [190, 196, 210] } = e.data;
  try {
    const tris = Math.floor(p.length / 9);
    if (!tris) throw new Error('no triangles');
    const step = Math.max(1, Math.ceil(tris / MAX_TRIS));
    // view: turned 35° about Z, tipped 30° toward the viewer (z up becomes y up)
    const yaw = (-35 * Math.PI) / 180;
    const pitch = (30 * Math.PI) / 180;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    let lo = [Infinity, Infinity, Infinity];
    let hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k += 1) { lo[k] = Math.min(lo[k], p[i + k]); hi[k] = Math.max(hi[k], p[i + k]); }
    const c = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2);
    const view = (x, y, z) => {
      x -= c[0]; y -= c[1]; z -= c[2];
      const x1 = x * cy - y * sy;
      const y1 = x * sy + y * cy;
      // screen x = x1; screen y = z·cos − y1·sin (up); depth = y1·cos + z·sin (away)
      return [x1, z * cp - y1 * sp, y1 * cp + z * sp];
    };
    const faces = [];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let t = 0; t < tris; t += step) {
      const o = t * 9;
      const a = view(p[o], p[o + 1], p[o + 2]);
      const b = view(p[o + 3], p[o + 4], p[o + 5]);
      const d = view(p[o + 6], p[o + 7], p[o + 8]);
      // normal in view space; facing the viewer means its depth component points back (negative)
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      // turned toward the viewer, whichever way the triangle was wound (painting back to front hides the rest)
      if (nz > 0) { nx = -nx; ny = -ny; nz = -nz; }
      const light = Math.max(0, -0.35 * nx + 0.75 * ny - 0.55 * nz);
      faces.push({ a, b, d, depth: (a[2] + b[2] + d[2]) / 3, shade: 0.42 + 0.58 * light });
      for (const q of [a, b, d]) { minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); minY = Math.min(minY, q[1]); maxY = Math.max(maxY, q[1]); }
    }
    faces.sort((f, g) => g.depth - f.depth); // far first
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext('2d');
    const pad = size * 0.08;
    const scale = (size - 2 * pad) / Math.max(maxX - minX, maxY - minY, 1e-6);
    const ox = (size - (maxX - minX) * scale) / 2;
    const oy = (size - (maxY - minY) * scale) / 2;
    const sx = (q) => ox + (q[0] - minX) * scale;
    const sy2 = (q) => size - (oy + (q[1] - minY) * scale);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 0.6;
    for (const f of faces) {
      const [r, g, b] = color.map((v) => Math.round(v * f.shade));
      ctx.fillStyle = ctx.strokeStyle = `rgb(${r},${g},${b})`;
      ctx.beginPath();
      ctx.moveTo(sx(f.a), sy2(f.a));
      ctx.lineTo(sx(f.b), sy2(f.b));
      ctx.lineTo(sx(f.d), sy2(f.d));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 }); // a third of a PNG's size, kept in localStorage
    const url = new FileReaderSync().readAsDataURL(blob);
    self.postMessage({ id, url });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
};
