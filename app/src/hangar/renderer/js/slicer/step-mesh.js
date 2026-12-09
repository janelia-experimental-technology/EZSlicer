// A STEP model for the resin slicer, which prints a part as one mesh: its bodies (main: slicer/step.js,
// { bodies: [{ name, color, positions }] }) joined where the file puts them, as Inventor's own STL export
// does. Anything else (an STL, 3MF or OBJ entry) passes through.   npm test
export function asOneMesh(item) {
  if (!Array.isArray(item?.bodies)) return item;
  const { bodies, ...rest } = item;
  const total = bodies.reduce((n, b) => n + (b.positions?.length ?? 0), 0);
  const positions = new Float32Array(total);
  let at = 0;
  for (const b of bodies) {
    if (!b.positions?.length) continue;
    positions.set(b.positions, at);
    at += b.positions.length;
  }
  return { ...rest, positions };
}
