// Supports that follow their parts. Once supports are generated, moving a part on the plate (in x or
// y) or turning it about z moves its supports, braces and skate with it, with no new plan. Tipping it
// over (about x or y), laying it on a face, scaling it or removing it drops that part's supports at
// once: they no longer fit it.
//
// A plan (EZSlicer's preview answer, screen mm) has no idea which support holds which part, so
// tagParts marks each support and brace with its part's id when the plan arrives, and poseOf records
// each part's pose then. followParts compares the parts with those poses after a change.
//
// A part's pose: world = R(rotZ) · base · scale + (x, y). A move or a turn is the same rigid motion for
// everything under the part: p' = R(rotZ' - rotZ) · (p - (x, y)) + (x', y').

const rot = (a, x, y) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];

// the rigid motion from one pose to another: { angle, from: [x, y], to: [x, y] }
export const motion = (was, now) => ({ angle: now.rotZ - was.rotZ, from: [was.x, was.y], to: [now.x, now.y] });

export function apply(m, x, y) {
  const [rx, ry] = rot(m.angle, x - m.from[0], y - m.from[1]);
  return [rx + m.to[0], ry + m.to[1]];
}

// the same rigid motion (even written from different poses): it sends two points to the same places
const sameMotion = (a, b) => [[0, 0], [100, 0]].every(([x, y]) => {
  const p = apply(a, x, y);
  const q = apply(b, x, y);
  return Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6;
});

// what of a part's pose decides whether its supports still fit it (its mesh, scale and tilt)
export const poseOf = (o) => ({ x: o.x, y: o.y, rotZ: o.rotZ, scale: o.scale, base: o.base, rot: o.rot ?? null });

// Which part each support and brace holds. parts: [{ id, box: { minX, maxX, minY, maxY } }] (their
// footprints on the plate). A support goes to the part whose footprint its tip is over (the smallest,
// where they overlap), else the nearest; a brace to the part of the support its end is nearest.
export function tagParts(plan, parts) {
  if (!plan || !parts.length) return plan;
  const away = (b, x, y) => Math.hypot(Math.max(b.minX - x, 0, x - b.maxX), Math.max(b.minY - y, 0, y - b.maxY));
  const area = (b) => (b.maxX - b.minX) * (b.maxY - b.minY);
  const owner = (x, y) => {
    let best = null;
    for (const p of parts) {
      const d = away(p.box, x, y);
      const key = [d, area(p.box)];
      if (!best || key[0] < best.key[0] - 1e-9 || (Math.abs(key[0] - best.key[0]) <= 1e-9 && key[1] < best.key[1])) best = { id: p.id, key };
    }
    return best?.id ?? null;
  };
  for (const s of plan.supports ?? []) s.part = owner(s.x, s.y);
  for (const hole of plan.hollow?.holes ?? []) hole.part = owner(hole.x, hole.y);
  const ends = (plan.supports ?? []).map((s) => [s.jointX ?? s.x, s.jointY ?? s.y, s.baseX ?? s.x, s.baseY ?? s.y, s.part]);
  for (const b of plan.braces ?? []) {
    let best = null;
    for (const [jx, jy, bx, by, part] of ends) {
      const d = Math.min(Math.hypot(jx - b.x0, jy - b.y0), Math.hypot(bx - b.x0, by - b.y0));
      if (!best || d < best.d) best = { d, part };
    }
    b.part = best?.part ?? owner(b.x0, b.y0);
  }
  return plan;
}

function moveSupport(s, m) {
  const out = { ...s };
  [out.x, out.y] = apply(m, s.x, s.y);
  if (s.baseX != null) [out.baseX, out.baseY] = apply(m, s.baseX, s.baseY);
  if (s.jointX != null) [out.jointX, out.jointY] = apply(m, s.jointX, s.jointY);
  if (s.tipSphereX != null) [out.tipSphereX, out.tipSphereY] = apply(m, s.tipSphereX, s.tipSphereY);
  if (s.normal && typeof s.normal === 'object') {
    const [nx, ny] = rot(m.angle, s.normal.x ?? 0, s.normal.y ?? 0);
    out.normal = { ...s.normal, x: nx, y: ny };
  }
  return out;
}

function moveBrace(b, m) {
  const out = { ...b };
  [out.x0, out.y0] = apply(m, b.x0, b.y0);
  [out.x1, out.y1] = apply(m, b.x1, b.y1);
  return out;
}

// The skate's place: how it is moved from where the engine made it (world = R(angle) · p + t).
function movePlace(place, m) {
  const p = place ?? { angle: 0, tx: 0, ty: 0 };
  const [tx, ty] = apply(m, p.tx, p.ty);
  // the origin's image under m ∘ place, and the angles add
  return { angle: p.angle + m.angle, tx, ty };
}

// After a change: the plan with each part's supports moved, turned or dropped to fit the parts now.
// plan: tagged (tagParts); poses: Map(id → poseOf at planning); objects: the parts now.
// → { plan, poses, dropped: Set of ids, moved: Set of ids, complete (every part on the plate is
//   covered, none dropped), raftStale (the skate can't simply be moved: it needs the engine) } or
// null when nothing about the parts changed.
export function followParts(plan, poses, objects) {
  if (!plan || !poses) return null;
  const now = new Map(objects.map((o) => [o.id, o]));
  const dropped = new Set();
  const motions = new Map();
  for (const [id, was] of poses) {
    const o = now.get(id);
    if (!o || o.base !== was.base || o.scale !== was.scale || (o.rot ?? null) !== was.rot) {
      dropped.add(id);
      continue;
    }
    if (o.x !== was.x || o.y !== was.y || o.rotZ !== was.rotZ) motions.set(id, motion(was, o));
  }
  const added = objects.some((o) => !poses.has(o.id));
  if (!dropped.size && !motions.size) return { plan, poses, dropped, moved: new Set(), complete: !added, raftStale: Boolean(plan.raft?.stale) };
  const supports = (plan.supports ?? []).filter((s) => !dropped.has(s.part)).map((s) => (motions.has(s.part) ? moveSupport(s, motions.get(s.part)) : s));
  const braces = (plan.braces ?? []).filter((b) => !dropped.has(b.part)).map((b) => (motions.has(b.part) ? moveBrace(b, motions.get(b.part)) : b));
  // the skate moves as one piece when every part standing on it moved the same way
  let raft = plan.raft ?? null;
  if (raft) {
    const standing = new Set((plan.supports ?? []).filter((s) => s.kind === 'bed' || s.kind == null).map((s) => s.part));
    const ms = [...standing].map((id) => motions.get(id) ?? null);
    const allSame = !dropped.size && ms.length > 0 && ms.every((m) => m && sameMotion(m, ms[0]));
    const noneMoved = !dropped.size && ms.every((m) => !m);
    if (allSame) raft = { ...raft, place: movePlace(raft.place, ms[0]) };
    else if (!noneMoved) raft = { ...raft, stale: true };
  }
  // drain holes move with their part too, and go with it
  const hollow = plan.hollow ? {
    ...plan.hollow,
    holes: (plan.hollow.holes ?? []).filter((x) => !dropped.has(x.part)).map((x) => {
      if (!motions.has(x.part)) return x;
      const [hx, hy] = apply(motions.get(x.part), x.x, x.y);
      return { ...x, x: hx, y: hy };
    }),
  } : plan.hollow;
  const next = { ...plan, supports, braces, raft, hollow, supportCount: supports.length };
  const nextPoses = new Map(poses);
  for (const id of dropped) nextPoses.delete(id);
  for (const id of motions.keys()) nextPoses.set(id, poseOf(now.get(id)));
  return { plan: supports.length || braces.length ? next : null, poses: nextPoses, dropped, moved: new Set(motions.keys()), complete: !dropped.size && !added, raftStale: Boolean(raft?.stale) };
}
