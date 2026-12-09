// Works out a part's rest planes (rest-planes.js) off the main thread, so a big mesh doesn't
// freeze the 3D view. Message in: { id, positions }; out: { id, planes } or { id, error }.
import { restingPlanes } from './rest-planes.js';

self.onmessage = (e) => {
  const { id, positions } = e.data;
  try {
    const planes = restingPlanes(positions);
    self.postMessage({ id, planes }, planes.map((p) => p.polygon.buffer));
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
};
