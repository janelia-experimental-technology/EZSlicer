// The build plate in 3D (three.js, Z up like the printers). Prepare mode: objects you can click
// and drag around the bed. Preview mode: the sliced toolpaths, layer by layer.
//   left-drag an object: move it · left-drag empty space: orbit (down past the plate to look at
//   the parts from underneath; the plate goes see-through) · right/middle-drag: pan
//   wheel: zoom · double-click empty space: reset the view
//   "Lay on face" mode: hover highlights a flat face, click lays the object on it
//
// The preview draws every extrusion as a shaded bead at the width and height it was printed
// (one instanced six-sided tube per segment, built in the vertex shader), so the layers, walls
// and infill read like they will on the printer.
import { creasedNormals } from './normals.js';
let T = null;

// One per feature in gcode3mf.js FEATURES, picked to stay apart from each other on the dark plate.
const FEATURE_COLORS = [
  '#ff9e4a', // Outer wall
  '#ffd166', // Inner wall
  '#4f7bff', // Overhang wall
  '#b06cf2', // Sparse infill
  '#e4507a', // Internal solid infill
  '#ff5a5a', // Top surface
  '#5cc98a', // Bottom surface
  '#4cc9f0', // Bridge
  '#f1f1f1', // Gap infill
  '#3fbf5f', // Support
  '#8be08b', // Support interface
  '#2f8f5f', // Support transition
  '#3ec7b8', // Brim
  '#3ec7b8', // Skirt
  '#9aa5c4', // Prime tower
  '#ff99c8', // Ironing
  '#7c8398', // Start / end
  '#a0a6b4', // Other
];

const PREVIEW_VERTEX = /* glsl */ `
  attribute vec3 iStart;
  attribute vec3 iEnd;
  attribute float iFeature;
  attribute float iTool;
  attribute float iWidth;
  attribute float iHeight;
  uniform vec3 uPalette[18];
  uniform vec3 uTools[16];
  uniform float uVisible[18];
  uniform float uByTool;
  uniform float uLayerStart;
  uniform float uOnlyLayer;
  uniform float uDim;
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vColor;
  void main() {
    int f = int(iFeature + 0.5);
    float below = float(gl_InstanceID) < uLayerStart ? 1.0 : 0.0;
    if (uVisible[f] < 0.5 || (uOnlyLayer > 0.5 && below > 0.5)) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // hidden: off screen
      return;
    }
    vec2 d = iEnd.xy - iStart.xy;
    float len = length(d);
    vec2 dir = len > 1e-5 ? d / len : vec2(1.0, 0.0);
    vec2 side = vec2(-dir.y, dir.x);
    float w = max(iWidth, 1.0) * 0.005;  // half the line width, mm
    float hh = max(iHeight, 1.0) * 0.005; // half the layer height, mm
    float u = position.x;
    vec2 prof = position.yz;               // the bead's cross-section
    vec3 c = mix(iStart, iEnd, u);
    c.xy += dir * (u * 2.0 - 1.0) * w * 0.55; // overlap the corners
    c.z -= hh;                              // the nozzle is at the top of the bead
    vec3 p = c + vec3(side * prof.x * w, prof.y * hh);
    vec3 n = normalize(vec3(side * prof.x * hh, prof.y * w));
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vView = -mv.xyz;
    vNormal = normalize(normalMatrix * n);
    vec3 col = uByTool > 0.5 ? uTools[int(iTool + 0.5)] : uPalette[f];
    vColor = below > 0.5 ? col * uDim : col;
    gl_Position = projectionMatrix * mv;
  }
`;

const PREVIEW_FRAGMENT = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vColor;
  void main() {
    vec3 n = normalize(vNormal);
    if (!gl_FrontFacing) n = -n;
    vec3 key = normalize(vec3(0.35, 0.6, 0.7));   // lights move with the camera
    vec3 rim = normalize(vec3(-0.7, -0.25, 0.45));
    float diffuse = max(dot(n, key), 0.0) * 0.78 + max(dot(n, rim), 0.0) * 0.22;
    vec3 v = normalize(vView);
    float spec = pow(max(dot(n, normalize(key + v)), 0.0), 36.0) * 0.22;
    gl_FragColor = vec4(vColor * (0.3 + diffuse) + spec, 1.0);
    #include <colorspace_fragment>
  }
`;

// A six-sided tube from u = 0 to u = 1, flat on top and bottom like a printed bead.
// position = (u, profile x, profile y).
function beadGeometry() {
  const ring = [[1, 0], [0.5, 1], [-0.5, 1], [-1, 0], [-0.5, -1], [0.5, -1]];
  const pos = [];
  for (let end = 0; end < 2; end += 1) for (const [px, py] of ring) pos.push(end, px, py);
  const index = [];
  for (let k = 0; k < 6; k += 1) {
    const k2 = (k + 1) % 6;
    index.push(k, k2, 6 + k, k2, 6 + k2, 6 + k);
  }
  const g = new T.InstancedBufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  return g;
}

function css(name, fallback) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

// onContextMenu(id or null, { clientX, clientY }): a right-click that didn't drag (a drag pans).
// onTowerMove({ x, y }): the prime tower dragged (where its front-left corner would go); onTowerMoveEnd()
// onRotate(id, axis 'x' | 'y' | 'z', radians): the selected part turned with its rotation rings (they
// show only with onRotate given, and while setRings(true)): about the plate's axis through its middle.
// onPlatePick(i): another build plate was clicked; onPlateDrop(id, i, x, y): a part was dragged onto plate i
// (x, y on that plate). See setPlates.
export async function createPlateView(container, { onSelect, onMove, onMoveEnd, onContextMenu, onTowerMove, onTowerMoveEnd, onRotate, onPlatePick, onPlateDrop } = {}) {
  if (!T) T = await import('/vendor/three/three.module.js');
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = T.SRGBColorSpace;
  container.prepend(renderer.domElement);
  const canvas = renderer.domElement;

  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(36, 1, 1, 20000);
  camera.up.set(0, 0, 1);
  scene.add(new T.HemisphereLight(0xffffff, 0x303850, 1.45));
  const sun = new T.DirectionalLight(0xffffff, 2.2);
  sun.position.set(-0.6, -1, 1.6);
  scene.add(sun);
  const fill = new T.DirectionalLight(0xbcbbd2, 0.9);
  fill.position.set(1, 0.8, 0.6);
  scene.add(fill);

  const bedGroup = new T.Group();
  const objectGroup = new T.Group();
  const previewGroup = new T.Group();
  const extraGroup = new T.Group(); // the resin slicer's supports and layer image (setExtras)
  // the whole plate, so a new one can blow in (blowIn): turned about its middle (platePivot), the
  // plate itself offset back by as much (plateInner); both at rest the rest of the time
  const platePivot = new T.Group();
  const plateInner = new T.Group();
  const towerGroup = new T.Group(); // the FDM plate's prime tower, dragged around like a part (setTower)
  plateInner.add(bedGroup, objectGroup, towerGroup, previewGroup, extraGroup);
  platePivot.add(plateInner);
  scene.add(platePivot);
  // build plates: the job's other plates, side by side with this one along x (setPlates)
  const othersGroup = new T.Group();
  plateInner.add(othersGroup); // at rest plateInner is where the scene is, so this is the same place
  const hiddenPlates = new Set(); // plates folded away into paper planes (setPlateHidden)
  const thisPlate = [bedGroup, objectGroup, towerGroup, previewGroup, extraGroup]; // the plate being worked on
  let plates = { count: 1, active: 0 };
  const PLATE_GAP = 0.25; // of the bed's width, between plates
  const plateStep = () => bed.width * (1 + PLATE_GAP);
  const plateX = (i) => (i - plates.active) * plateStep(); // where plate i's front-left corner is
  // clipping at a height (the resin slicer's layer preview): objects and extras above it are cut away
  renderer.localClippingEnabled = true;
  const clipPlane = new T.Plane(new T.Vector3(0, 0, -1), 1e6);
  let clipping = false;
  const clipList = () => (clipping ? [clipPlane] : null);

  let bed = { width: 256, depth: 256, height: 250, exclude: [] };
  let keepOut = [];
  let nozzleOnly = []; // H2D: [{ minX, maxX, side: 'left' | 'right', label }] (setBed)
  let tower = null; // { minX, maxX, minY, maxY, bad } (setTower)
  let towerHover = false;
  const meshes = new Map(); // id -> mesh
  let selected = null;
  let mode = 'prepare';
  let preview = null;
  let colorBy = 'feature';
  let filamentColors = [];
  const view = { yaw: -0.55, pitch: 0.78, dist: 520, target: new T.Vector3(128, 128, 0) };
  let atHome = true; // still on the opening view: it's fitted again when the stage is resized
  const corner = new T.Vector3();

  // ---- camera ------------------------------------------------------------------------------
  function placeCamera() {
    const cp = Math.cos(view.pitch);
    camera.position.set(
      view.target.x + view.dist * cp * Math.sin(view.yaw),
      view.target.y - view.dist * cp * Math.cos(view.yaw),
      view.target.z + view.dist * Math.sin(view.pitch),
    );
    camera.lookAt(view.target);
  }

  // every corner of the bed on screen, clear of the stage's tools along the top and bottom
  let fitAll = true; // homeView: every build plate (false: only the one being worked on)
  function bedFits() {
    placeCamera();
    camera.updateMatrixWorld();
    const x0 = fitAll ? plateX(0) : 0;
    const x1 = fitAll ? plateX(plates.count - 1) + bed.width : bed.width;
    for (const [x, y] of [[x0, 0], [x1, 0], [x0, bed.depth], [x1, bed.depth]]) {
      corner.set(x, y, 0).project(camera);
      if (Math.abs(corner.x) > 0.88 || corner.y > 0.62 || corner.y < -0.85) return false;
    }
    return true;
  }

  // The opening view: the whole bed, as close as the stage's shape allows (a tall, narrow stage
  // cut its corners off when this was a fixed distance).
  function homeView({ all = true } = {}) {
    atHome = true;
    fitAll = all;
    view.target.set(all ? (plateX(0) + plateX(plates.count - 1) + bed.width) / 2 : bed.width / 2, bed.depth / 2, 0);
    view.yaw = -0.35;
    view.pitch = 0.82;
    let near = 40;
    let far = Math.max(bed.width * (fitAll ? plates.count * (1 + PLATE_GAP) : 1), bed.depth) * 12;
    for (let i = 0; i < 22; i += 1) {
      view.dist = (near + far) / 2;
      if (bedFits()) far = view.dist;
      else near = view.dist;
    }
    view.dist = far;
  }

  function resize() {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (atHome) homeView();
  }
  new ResizeObserver(resize).observe(container);
  resize();

  // ---- bed -----------------------------------------------------------------------------------
  let plateMesh = null; // the plate's surface (buildBed)
  let gridLines = []; // [material, its usual opacity] for the fine and bold grid

  // Looking up from under the plate (orbit down past it): the plate fades to a faint tint so the
  // undersides of the parts show through, and the grid gets a little stronger so it still reads.
  // The fade runs over the last few degrees above the plate, so a level view doesn't flicker.
  function seeThroughFromBelow() {
    if (!plateMesh) return;
    const s = Math.sin(view.pitch); // > 0: the camera is above the plate
    const t = Math.min(1, Math.max(0, (0.06 - s) / 0.1));
    const k = t * t * (3 - 2 * t); // 0 above … 1 below
    const m = plateMesh.material;
    m.opacity = 1 - 0.86 * k;
    m.depthWrite = k < 0.02; // see-through: the grid and parts behind it must still draw
    for (const [lm, base] of gridLines) lm.opacity = Math.min(0.9, base * (1 + 0.8 * k));
  }

  function disposeGroup(group) {
    for (const child of [...group.children]) {
      group.remove(child);
      child.traverse((o) => {
        if (!o.userData?.sharedGeometry) o.geometry?.dispose();
        for (const m of [].concat(o.material ?? [])) {
          m.map?.dispose();
          m.dispose();
        }
      });
    }
  }

  function buildBed() {
    disposeGroup(bedGroup);
    const dark = document.documentElement.dataset.theme !== 'light';
    // the bed's colours come from the theme (styles/theme.css: --plate, --plate-line, --plate-grid*)
    const plateColor = css('--plate', dark ? '#1b2238' : '#d9dce8');
    const lineColor = css('--plate-line', dark ? '#8a94b8' : '#5d6683');
    const gridFine = Number(css('--plate-grid', '0.16')) || 0.16;
    const gridBold = Number(css('--plate-grid-bold', '0.38')) || 0.38;
    // two-sided and able to fade: from underneath it turns see-through (seeThroughFromBelow)
    const plate = new T.Mesh(
      new T.PlaneGeometry(bed.width, bed.depth),
      new T.MeshStandardMaterial({ color: new T.Color(plateColor), roughness: 0.95, metalness: 0.05, side: T.DoubleSide, transparent: true }),
    );
    plate.position.set(bed.width / 2, bed.depth / 2, -0.05);
    // Drawn before every other see-through thing, as when it was solid. three sorts see-through objects
    // by how far their middles are from the camera, so at some angles the plate came after the H2D's
    // nozzle-only strips, their labels and the keep-out zones (which don't write depth) and painted over
    // them: they popped in and out as the view turned.
    plate.renderOrder = -1;
    bedGroup.add(plate);
    plateMesh = plate;

    const fine = [];
    const bold = [];
    for (let x = 0; x <= bed.width + 0.01; x += 10) (x % 50 === 0 ? bold : fine).push(x, 0, 0, x, bed.depth, 0);
    for (let y = 0; y <= bed.depth + 0.01; y += 10) (y % 50 === 0 ? bold : fine).push(0, y, 0, bed.width, y, 0);
    const lines = (arr, color, opacity) => {
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(arr, 3));
      return new T.LineSegments(g, new T.LineBasicMaterial({ color, transparent: true, opacity }));
    };
    const fineLines = lines(fine, new T.Color(lineColor), gridFine);
    const boldLines = lines(bold, new T.Color(lineColor), gridBold);
    gridLines = [[fineLines.material, gridFine], [boldLines.material, gridBold]];
    bedGroup.add(fineLines);
    bedGroup.add(boldLines);
    bedGroup.add(lines([0, 0, 0, bed.width, 0, 0, bed.width, 0, 0, bed.width, bed.depth, 0, bed.width, bed.depth, 0, 0, bed.depth, 0, 0, bed.depth, 0, 0, 0, 0], css('--c-print', '#ff9452'), 0.9));

    // H2D: the strips along the sides only one nozzle reaches, lighter and labelled along their length
    // ("Left nozzle only area" reads up the left strip, "Right nozzle only area" down the right one)
    for (const s of nozzleOnly) {
      const w = s.maxX - s.minX;
      if (w < 0.5) continue;
      const band = new T.Mesh(new T.PlaneGeometry(w, bed.depth), new T.MeshBasicMaterial({ color: new T.Color(lineColor), transparent: true, opacity: dark ? 0.2 : 0.16, depthWrite: false, side: T.DoubleSide }));
      band.position.set((s.minX + s.maxX) / 2, bed.depth / 2, 0.02);
      bedGroup.add(band);
      const c = document.createElement('canvas');
      c.width = 1024;
      c.height = 96;
      const g = c.getContext('2d');
      g.font = '700 58px "Segoe UI", system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = dark ? 'rgba(220, 226, 240, 0.78)' : 'rgba(40, 46, 62, 0.62)';
      g.fillText(s.label, c.width / 2, c.height / 2);
      const tex = new T.CanvasTexture(c);
      tex.colorSpace = T.SRGBColorSpace;
      tex.anisotropy = 4;
      const textH = Math.min(w * 0.62, 12);
      const label = new T.Mesh(new T.PlaneGeometry(textH * (c.width / c.height), textH), new T.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
      label.position.set((s.minX + s.maxX) / 2, bed.depth / 2, 0.06);
      label.rotation.z = s.side === 'left' ? Math.PI / 2 : -Math.PI / 2;
      label.renderOrder = 1; // over its strip, whatever the angle
      bedGroup.add(label);
    }

    // keep-out zones (bed exclude areas, prime tower)
    for (const [zones, color, opacity] of [[bed.exclude, 0xff5f8a, 0.28], [keepOut, 0xbcbbd2, 0.22]]) {
      for (const z of zones) {
        const m = new T.Mesh(new T.PlaneGeometry(z.maxX - z.minX, z.maxY - z.minY), new T.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: T.DoubleSide }));
        m.position.set((z.minX + z.maxX) / 2, (z.minY + z.maxY) / 2, 0.05);
        bedGroup.add(m);
      }
    }
    // the printable height, as a faint box
    const box = new T.LineSegments(
      new T.EdgesGeometry(new T.BoxGeometry(bed.width, bed.depth, bed.height)),
      new T.LineBasicMaterial({ color: dark ? 0x8a94b8 : 0x5d6683, transparent: true, opacity: 0.1 }),
    );
    box.position.set(bed.width / 2, bed.depth / 2, bed.height / 2);
    bedGroup.add(box);
  }

  // ---- the prime tower --------------------------------------------------------------------------
  // A low see-through block with "Prime tower" on top, where the slicer will print it; drag it to move
  // it (red: it's on a part). Its body (userData.tower) is what a click hits.
  const TOWER_H = 6;
  let towerLabel = null; // the label's texture, kept between moves
  function towerLabelTexture() {
    if (towerLabel) return towerLabel;
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 128;
    const g = c.getContext('2d');
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = 'rgba(255, 255, 255, 0.92)';
    g.font = '700 64px "Segoe UI", system-ui, sans-serif';
    g.fillText('Prime tower', c.width / 2, 50);
    g.fillStyle = 'rgba(255, 255, 255, 0.7)';
    g.font = '500 34px "Segoe UI", system-ui, sans-serif';
    g.fillText('drag to move', c.width / 2, 102);
    towerLabel = new T.CanvasTexture(c);
    towerLabel.colorSpace = T.SRGBColorSpace;
    towerLabel.anisotropy = 4;
    return towerLabel;
  }
  function buildTower() {
    for (const child of [...towerGroup.children]) {
      towerGroup.remove(child);
      child.traverse((o) => {
        if (!o.userData?.sharedGeometry) o.geometry?.dispose();
        for (const m of [].concat(o.material ?? [])) m.dispose(); // the label's texture is kept
      });
    }
    if (!tower) return;
    const w = tower.maxX - tower.minX;
    const d = tower.maxY - tower.minY;
    const color = new T.Color(tower.bad ? 0xff4d6d : css('--c-print', '#ff9452'));
    const body = new T.Mesh(new T.BoxGeometry(w, d, TOWER_H), new T.MeshBasicMaterial({ color, transparent: true, opacity: towerHover || drag?.kind === 'tower' ? 0.42 : 0.26, depthWrite: false }));
    body.userData.tower = true;
    const edges = new T.LineSegments(new T.EdgesGeometry(body.geometry), new T.LineBasicMaterial({ color, transparent: true, opacity: 0.95 }));
    const labelW = Math.min(w * 0.86, d * 3.4);
    const label = new T.Mesh(new T.PlaneGeometry(labelW, labelW / 4), new T.MeshBasicMaterial({ map: towerLabelTexture(), transparent: true, depthWrite: false }));
    label.position.z = TOWER_H / 2 + 0.05;
    const block = new T.Group();
    block.add(body, edges, label);
    block.position.set((tower.minX + tower.maxX) / 2, (tower.minY + tower.maxY) / 2, TOWER_H / 2);
    towerGroup.add(block);
  }
  const towerBody = () => towerGroup.children[0]?.children[0] ?? null;
  // is the tower under the pointer? (ray(e) first)
  const onTower = () => Boolean(towerBody() && raycaster.intersectObject(towerBody(), false).length);

  // ---- objects ----------------------------------------------------------------------------------
  const isDark = (color) => {
    const hex = new T.Color(color).getHexString(); // sRGB
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    return 0.299 * r + 0.587 * g + 0.114 * b < 0.3;
  };
  // Black filament lit like any other colour stays a flat silhouette (there's almost no colour for
  // the light to change), so dark colours are drawn a little lighter, keeping their hue: their faces
  // then shade the way a white part's do. Only what's drawn; the filament's colour is unchanged.
  const DARK_FLOOR = 0.22; // the lightness (HSL, sRGB) a dark colour is drawn at, at least
  function shown(color) {
    const c = new T.Color(color);
    if (!isDark(color)) return c;
    const hsl = {};
    c.getHSL(hsl, T.SRGBColorSpace);
    return c.setHSL(hsl.h, hsl.s, Math.max(hsl.l, DARK_FLOOR), T.SRGBColorSpace);
  }

  // hardware: inserted hardware (steel, not printed); seeThrough: a printed body with hardware inside it;
  // off: a body left off the print (faint, see-through)
  function materialFor(color, { isSelected, bad, hardware = false, seeThrough = false, off = false }) {
    const darkBody = !hardware && isDark(color);
    return new T.MeshStandardMaterial({
      color: hardware ? new T.Color('#a9b1ba') : shown(color),
      roughness: hardware ? 0.3 : darkBody ? 0.42 : 0.55, // a dark part shows its shape mostly by its sheen
      metalness: hardware ? 0.85 : 0.05,
      ...(off ? { transparent: true, opacity: 0.14, depthWrite: false } : seeThrough ? { transparent: true, opacity: 0.45, depthWrite: false } : {}),
      polygonOffset: true, // a hair back, so the outlines on it win (edgeMaterial)
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      emissive: new T.Color(bad ? 0xff2244 : isSelected ? css('--accent', '#a6a4ff') : 0x000000),
      emissiveIntensity: bad ? 0.55 : isSelected ? 0.35 : 0,
      clippingPlanes: clipList(),
      clipShadows: true,
      side: clipping ? T.DoubleSide : T.FrontSide, // the cut shows the inside
    });
  }

  // a mesh's material, or one per body for a part made of several (an array)
  const materialsOf = (mesh) => [].concat(mesh.material ?? []);

  // ---- outlines on dark parts ----
  // Black or dark filament reads as a flat silhouette, so its creases (edges sharper than
  // EDGE_ANGLE) get thin grey lines. In Prepare they sit on the part; in Preview, coloured by
  // filament, they outline the toolpaths up to the layer on the slider. Built once per body,
  // only when its colour is dark.
  const EDGE_ANGLE = 28;
  const edgeGroup = new T.Group(); // follows objectGroup (lift), one LineSegments per dark body
  plateInner.add(edgeGroup);
  const edgeClip = new T.Plane(new T.Vector3(0, 0, -1), 1e6); // Preview: the layer on the slider
  // Lines behind the part are hidden by its faces; the faces (and the toolpaths) are pushed a
  // hair back with polygonOffset, so the lines lying on them don't flicker.
  function edgeMaterial() {
    const dark = document.documentElement.dataset.theme !== 'light';
    return new T.LineBasicMaterial({ color: new T.Color(dark ? '#9aa1b0' : '#8c93a3'), transparent: true, opacity: dark ? 0.5 : 0.7 });
  }
  function edgeClipping() {
    return mode === 'preview' ? [edgeClip] : clipList();
  }
  // bodies: [{ key, color, hardware, tri0, tris }] of one part (tri0/tris: its triangles in obj.base)
  function updateEdges(mesh, obj, bodies) {
    const cache = mesh.userData.edges ?? (mesh.userData.edges = new Map());
    for (const b of bodies) {
      const want = !b.hardware && isDark(b.color);
      let lines = cache.get(b.key);
      if (want && !lines) {
        const g = new T.BufferGeometry();
        g.setAttribute('position', new T.BufferAttribute(obj.base.subarray(b.tri0 * 9, (b.tri0 + b.tris) * 9), 3));
        lines = new T.LineSegments(new T.EdgesGeometry(g, EDGE_ANGLE), edgeMaterial());
        g.dispose();
        lines.raycast = () => {}; // never catches a click
        cache.set(b.key, lines);
        edgeGroup.add(lines);
      }
      if (!lines) continue;
      lines.visible = want;
      lines.position.copy(mesh.position);
      lines.rotation.copy(mesh.rotation);
      lines.scale.copy(mesh.scale);
      lines.material.clippingPlanes = edgeClipping();
    }
  }
  function dropEdges(mesh) {
    for (const lines of mesh.userData.edges?.values() ?? []) {
      edgeGroup.remove(lines);
      lines.geometry.dispose();
      lines.material.dispose();
    }
    mesh.userData.edges = null;
  }
  // after a mode or colour change: where the outlines show, and how they're cut
  function refreshEdges() {
    edgeGroup.visible = mode === 'prepare' || (mode === 'preview' && colorBy === 'filament' && Boolean(preview));
    for (const lines of edgeGroup.children) lines.material.clippingPlanes = edgeClipping();
  }

  // activeBodies: of the selected part made of several bodies, the ones that are picked (only they light up)
  // allSelected: every part is selected (Ctrl+A in the FDM slicer): all of them light up
  function setObjects(objects, { colors, badIds = new Set(), activeBodies = null, allSelected = false } = {}) {
    const keep = new Set(objects.map((o) => o.id));
    for (const [id, mesh] of meshes) {
      if (keep.has(id)) continue;
      objectGroup.remove(mesh);
      mesh.geometry.dispose();
      for (const m of materialsOf(mesh)) m.dispose();
      dropEdges(mesh);
      meshes.delete(id);
    }
    for (const obj of objects) {
      let mesh = meshes.get(obj.id);
      if (!mesh || mesh.userData.base !== obj.base) {
        if (mesh) {
          objectGroup.remove(mesh);
          mesh.geometry.dispose();
          dropEdges(mesh);
        }
        const g = new T.BufferGeometry();
        g.setAttribute('position', new T.BufferAttribute(obj.base, 3));
        // smooth where the surface curves, sharp at real edges (computeVertexNormals would light
        // every facet flat, and a round hole would read as a fan of lines)
        g.setAttribute('normal', new T.BufferAttribute(creasedNormals(obj.base), 3));
        g.computeBoundingSphere();
        // a part made of several bodies: one draw group (and material) per body
        (obj.parts ?? []).forEach((p, k) => g.addGroup(p.tri0 * 3, p.tris * 3, k));
        planesFor(g); // ready by the time "Lay on face" is clicked
        mesh = new T.Mesh(g, materialFor('#cccccc', {}));
        mesh.userData = { id: obj.id, base: obj.base };
        meshes.set(obj.id, mesh);
        objectGroup.add(mesh);
      }
      mesh.position.set(obj.x, obj.y, 0);
      mesh.rotation.set(0, 0, obj.rotZ);
      mesh.scale.setScalar(obj.scale);
      for (const m of materialsOf(mesh)) m.dispose();
      const look = { isSelected: allSelected || obj.id === selected, bad: badIds.has(obj.id) };
      const lit = (k) => look.isSelected && (!activeBodies?.length || activeBodies.includes(k));
      mesh.material = obj.parts?.length
        ? obj.parts.map((p, k, all) => materialFor(colors?.[p.filament] ?? '#cccccc', { ...look, isSelected: lit(k), hardware: Boolean(p.hardware), off: Boolean(p.off), seeThrough: !p.hardware && all.some((q) => q.hardware) }))
        : materialFor(colors?.[obj.filament] ?? '#cccccc', look);
      updateEdges(mesh, obj, obj.parts?.length
        ? obj.parts.map((p, k) => ({ key: k, color: colors?.[p.filament] ?? '#cccccc', hardware: Boolean(p.hardware || p.off), tri0: p.tri0, tris: p.tris }))
        : [{ key: 0, color: colors?.[obj.filament] ?? '#cccccc', tri0: 0, tris: obj.base.length / 9 }]);
    }
    refreshEdges();
    if (facePick) showRestPlanes();
  }

  // ---- preview -----------------------------------------------------------------------------------
  // Recoloring, hiding a feature and moving through the layers only change uniforms.
  let previewUniforms = null;
  let hiddenFeatures = new Set();
  let onlyLayer = false;

  function paletteUniform() {
    return FEATURE_COLORS.map((h2) => new T.Color(h2));
  }

  function toolUniform() {
    return Array.from({ length: 16 }, (_, i) => shown(filamentColors[i] || '#cccccc')); // dark ones lifted, as on the parts
  }

  function buildPreview() {
    disposeGroup(previewGroup);
    previewUniforms = null;
    if (!preview?.features?.length) return;
    const n = preview.features.length;
    const g = beadGeometry();
    const ends = new T.InstancedInterleavedBuffer(preview.positions, 6);
    g.setAttribute('iStart', new T.InterleavedBufferAttribute(ends, 3, 0));
    g.setAttribute('iEnd', new T.InterleavedBufferAttribute(ends, 3, 3));
    g.setAttribute('iFeature', new T.InstancedBufferAttribute(preview.features, 1));
    g.setAttribute('iTool', new T.InstancedBufferAttribute(preview.tools, 1));
    // older slices have no widths/heights: 0.42 mm lines, 0.2 mm layers
    g.setAttribute('iWidth', new T.InstancedBufferAttribute(preview.widths ?? new Uint8Array(n).fill(42), 1));
    g.setAttribute('iHeight', new T.InstancedBufferAttribute(preview.heights ?? new Uint8Array(n).fill(20), 1));
    g.instanceCount = n;
    previewUniforms = {
      uPalette: { value: paletteUniform() },
      uTools: { value: toolUniform() },
      uVisible: { value: FEATURE_COLORS.map((_, i) => (hiddenFeatures.has(i) ? 0 : 1)) },
      uByTool: { value: colorBy === 'filament' ? 1 : 0 },
      uLayerStart: { value: 0 },
      uOnlyLayer: { value: onlyLayer ? 1 : 0 },
      uDim: { value: 1 },
    };
    // pushed a hair back like the parts, so the outlines on dark ones show (edgeMaterial)
    const material = new T.ShaderMaterial({ vertexShader: PREVIEW_VERTEX, fragmentShader: PREVIEW_FRAGMENT, uniforms: previewUniforms, side: T.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    const mesh = new T.Mesh(g, material);
    mesh.name = 'toolpaths';
    mesh.frustumCulled = false; // the tubes are made in the shader; three can't size them
    previewGroup.add(mesh);
  }

  function showLayer(index) {
    const mesh = previewGroup.getObjectByName('toolpaths');
    if (!mesh || !preview?.layers.length) return;
    const last = preview.layers.length - 1;
    const i = Math.max(0, Math.min(last, index));
    const layer = preview.layers[i];
    mesh.geometry.instanceCount = layer.end;
    previewUniforms.uLayerStart.value = layer.start;
    previewUniforms.uDim.value = i < last ? 0.62 : 1; // the layer you're on stands out
    // the outlines on dark parts stop at this layer (the top layer: all of them)
    edgeClip.constant = i < last && Number.isFinite(layer.z) ? layer.z + 0.01 : 1e6;
  }

  // Build plates: plate i off the stage (folded into a paper plane) or back; i = null: every plate back
  function setPlateHidden(i, on) {
    if (i === null) hiddenPlates.clear();
    else if (on) hiddenPlates.add(i);
    else hiddenPlates.delete(i);
    for (const g of thisPlate) g.visible = !hiddenPlates.has(plates.active);
    if (hiddenPlates.has(plates.active)) edgeGroup.visible = false;
    else applyMode(); // the preview or the parts (and their edges), as the mode says
    for (const g of othersGroup.children) g.visible = !hiddenPlates.has(g.userData.plate);
  }

  function applyMode() {
    objectGroup.visible = mode === 'prepare';
    towerGroup.visible = mode === 'prepare'; // the preview shows the tower the slicer made
    previewGroup.visible = mode === 'preview';
    refreshEdges();
  }

  // ---- input -------------------------------------------------------------------------------------
  const raycaster = new T.Raycaster();
  const pointer = new T.Vector2();
  const bedPlane = new T.Plane(new T.Vector3(0, 0, 1), 0);
  let drag = null;

  function ray(e) {
    const r = canvas.getBoundingClientRect();
    pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
  }

  function onBed(e) {
    ray(e);
    const hit = new T.Vector3();
    return raycaster.ray.intersectPlane(bedPlane, hit) ? hit : null;
  }

  // ---- rotation rings ----------------------------------------------------------------------------
  // Three rings around the selected part, one per axis of the plate: X red, Y green, Z blue (the axis
  // goes through the ring's middle). Dragging a ring turns the part about that axis through its middle,
  // in 5° steps (Shift: 1°). The part turns on screen while dragging; onRotate gets the turn when it's
  // let go. They're drawn over everything (like a protractor laid on the view) and keep about the same
  // thickness on screen however near the view is. Each ring has a fatter invisible twin to catch the
  // pointer (three.js picks objects whatever their visibility).
  const DEG2RAD = Math.PI / 180;
  const RINGS = {
    x: { color: '#e5484d', axis: new T.Vector3(1, 0, 0), u: new T.Vector3(0, 1, 0), v: new T.Vector3(0, 0, 1) },
    y: { color: '#3fae5a', axis: new T.Vector3(0, 1, 0), u: new T.Vector3(0, 0, 1), v: new T.Vector3(1, 0, 0) },
    z: { color: '#3d7cf5', axis: new T.Vector3(0, 0, 1), u: new T.Vector3(1, 0, 0), v: new T.Vector3(0, 1, 0) },
  };
  const ringGroup = new T.Group();
  ringGroup.visible = false;
  plateInner.add(ringGroup);
  let ringsWanted = false;
  let ringBuilt = { radius: 0, tube: 0 };
  let ringHover = null; // the axis under the pointer
  const ringCenter = new T.Vector3();
  const ringBox = new T.Box3();
  const ringLabel = document.createElement('div');
  ringLabel.className = 'ring-angle';
  ringLabel.hidden = true;
  container.append(ringLabel);

  function buildRings(radius, tube) {
    disposeGroup(ringGroup);
    for (const [axis, r] of Object.entries(RINGS)) {
      const shown = new T.Mesh(new T.TorusGeometry(radius, tube, 8, 160), new T.MeshBasicMaterial({ color: new T.Color(r.color), transparent: true, opacity: 0.9, depthTest: false, depthWrite: false }));
      const grab = new T.Mesh(new T.TorusGeometry(radius, tube * 5, 6, 80), new T.MeshBasicMaterial({ visible: false }));
      for (const m of [shown, grab]) {
        // a torus lies in its XY plane: turn it square to its axis
        if (axis === 'x') m.rotation.y = Math.PI / 2;
        if (axis === 'y') m.rotation.x = Math.PI / 2;
        m.renderOrder = 20;
        m.userData = { ring: axis, grab: m === grab };
        ringGroup.add(m);
      }
    }
    ringBuilt = { radius, tube };
    paintRings();
  }

  // the ring under the pointer (or being dragged) stands out; the others fade
  function paintRings() {
    const active = drag?.kind === 'ring' ? drag.axis : ringHover;
    for (const m of ringGroup.children) {
      if (m.userData.grab) continue;
      const on = m.userData.ring === active;
      m.visible = drag?.kind !== 'ring' || on;
      m.material.opacity = !active || on ? 0.92 : 0.35;
      m.material.color.set(RINGS[m.userData.ring].color);
      if (on) m.material.color.lerp(new T.Color('#ffffff'), 0.25);
    }
  }

  const ringsShown = () => Boolean(onRotate) && ringsWanted && mode === 'prepare' && !facePick && objectGroup.visible && meshes.has(selected);

  // each frame: round the selected part, sized to it and about 2 px thick on screen
  function updateRings() {
    const show = ringsShown();
    ringGroup.visible = show;
    if (!show) {
      if (ringHover) {
        ringHover = null;
        canvas.style.cursor = '';
      }
      return;
    }
    if (drag?.kind === 'ring') return; // stays put while the part turns inside it
    const mesh = meshes.get(selected);
    ringBox.setFromObject(mesh);
    ringBox.getCenter(ringCenter);
    const radius = Math.max(4, ringBox.getSize(new T.Vector3()).length() / 2 * 1.08);
    const perPx = (2 * camera.position.distanceTo(ringCenter) * Math.tan((camera.fov * DEG2RAD) / 2)) / Math.max(1, canvas.clientHeight);
    const tube = Math.max(perPx * 1.1, radius * 0.004);
    if (Math.abs(radius - ringBuilt.radius) > ringBuilt.radius * 0.01 || Math.abs(tube - ringBuilt.tube) > ringBuilt.tube * 0.2) buildRings(radius, tube);
    ringGroup.position.copy(plateInner.worldToLocal(ringCenter.clone()));
  }

  function ringUnder(e) {
    if (!ringGroup.visible) return null;
    ray(e);
    const hit = raycaster.intersectObjects(ringGroup.children.filter((m) => m.userData.grab), false)[0];
    return hit ? hit.object.userData.ring : null;
  }

  // where the pointer is around the ring, as an angle: in the ring's own plane when the view looks
  // at it well enough, else around its middle on the screen
  function ringAngle(e, d) {
    if (d.flat) {
      ray(e);
      const p = new T.Vector3();
      if (raycaster.ray.intersectPlane(d.plane, p)) {
        p.sub(d.center);
        return Math.atan2(p.dot(RINGS[d.axis].v), p.dot(RINGS[d.axis].u));
      }
    }
    const r = canvas.getBoundingClientRect();
    return d.sign * Math.atan2(-(e.clientY - r.top - d.screen.y), e.clientX - r.left - d.screen.x);
  }

  function startRingDrag(e, axis) {
    const mesh = meshes.get(selected);
    const ring = RINGS[axis];
    const center = ringCenter.clone(); // world
    const toCamera = camera.position.clone().sub(center).normalize();
    const facing = ring.axis.dot(toCamera);
    const s = center.clone().project(camera);
    const r = canvas.getBoundingClientRect();
    const d = {
      kind: 'ring', axis, id: selected, mesh,
      center, plane: new T.Plane().setFromNormalAndCoplanarPoint(ring.axis, center),
      flat: Math.abs(facing) > 0.3, sign: facing >= 0 ? 1 : -1,
      screen: { x: ((s.x + 1) / 2) * r.width, y: ((1 - s.y) / 2) * r.height },
      pivot: objectGroup.worldToLocal(center.clone()),
      position: mesh.position.clone(), quaternion: mesh.quaternion.clone(),
      total: 0, angle: 0,
    };
    d.last = ringAngle(e, d);
    drag = d;
    extraGroup.visible = false; // the supports were planned for the part as it was
    canvas.style.cursor = 'grabbing';
    paintRings();
    showRingLabel(e);
  }

  const ringTurn = new T.Quaternion();
  function turnMesh(d, angle) {
    ringTurn.setFromAxisAngle(RINGS[d.axis].axis, angle);
    d.mesh.quaternion.copy(ringTurn).multiply(d.quaternion);
    d.mesh.position.copy(d.position).sub(d.pivot).applyQuaternion(ringTurn).add(d.pivot);
    for (const lines of d.mesh.userData.edges?.values() ?? []) {
      lines.position.copy(d.mesh.position);
      lines.quaternion.copy(d.mesh.quaternion);
    }
  }

  function moveRingDrag(e) {
    const d = drag;
    const now = ringAngle(e, d);
    let step = now - d.last;
    if (step > Math.PI) step -= 2 * Math.PI;
    if (step < -Math.PI) step += 2 * Math.PI;
    d.last = now;
    d.total += step;
    const snap = (e.shiftKey ? 1 : 5) * DEG2RAD;
    d.angle = Math.round(d.total / snap) * snap;
    turnMesh(d, d.angle);
    showRingLabel(e);
  }

  function showRingLabel(e) {
    const r = container.getBoundingClientRect();
    const deg = Math.round(drag.angle / DEG2RAD);
    ringLabel.hidden = false;
    ringLabel.textContent = `${drag.axis.toUpperCase()} ${deg > 0 ? '+' : ''}${deg}°`;
    ringLabel.style.color = RINGS[drag.axis].color;
    ringLabel.style.left = `${e.clientX - r.left + 16}px`;
    ringLabel.style.top = `${e.clientY - r.top + 16}px`;
  }

  // let go: the part goes back as it was, and onRotate turns it for real (the screen redraws it)
  function endRingDrag() {
    const d = drag;
    drag = null;
    turnMesh(d, 0);
    extraGroup.visible = true;
    ringLabel.hidden = true;
    canvas.style.cursor = ringHover ? 'grab' : '';
    paintRings();
    if (d.angle) onRotate?.(d.id, d.axis, d.angle);
  }

  // ---- lay on face: the flat region under the pointer ------------------------------------------
  let facePick = null;
  let faceHover = null; // { id, normal, mesh }
  const planes = new WeakMap(); // geometry -> per-triangle normals and plane offsets

  function trianglePlanes(geometry) {
    let p = planes.get(geometry);
    if (p) return p;
    const pos = geometry.attributes.position.array;
    const count = pos.length / 9;
    const normals = new Float32Array(count * 3);
    const offsets = new Float32Array(count);
    for (let t = 0; t < count; t += 1) {
      const o = t * 9;
      const ux = pos[o + 3] - pos[o];
      const uy = pos[o + 4] - pos[o + 1];
      const uz = pos[o + 5] - pos[o + 2];
      const vx = pos[o + 6] - pos[o];
      const vy = pos[o + 7] - pos[o + 1];
      const vz = pos[o + 8] - pos[o + 2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
      normals.set([nx, ny, nz], t * 3);
      offsets[t] = nx * pos[o] + ny * pos[o + 1] + nz * pos[o + 2];
    }
    p = { normals, offsets };
    planes.set(geometry, p);
    return p;
  }

  function clearFaceHighlight() {
    if (faceHover?.overlay) {
      faceHover.mesh.remove(faceHover.overlay);
      faceHover.overlay.geometry.dispose();
      faceHover.overlay.material.dispose();
    }
    if (faceHover?.plane && restMats) paintPlane(faceHover.plane, false);
    faceHover = null;
  }

  // ---- lay on face: the planes each part can rest on ---------------------------------------------
  // The flat faces of its convex hull that it would stay put on (slicer/rest-planes.js), drawn faint
  // over the part while "Lay on face" is on; the one under the pointer lights up and a click lays the
  // part on it. They're worked out once per mesh, in a worker (rest-worker.js) so a big part doesn't
  // freeze the view, starting as soon as the part is on the plate.
  const restCache = new WeakMap(); // geometry -> planes, or the promise of them
  let restWorker = null;           // the worker; false when it can't run (then on this thread)
  let restAsked = 0;
  const restWaiting = new Map();   // id -> { resolve, positions }
  let restShown = [];              // plane meshes drawn now (children of the part meshes)
  let restMats = null;             // { idle, hot }
  let restRound = 0;

  async function planesHere(positions) {
    const { restingPlanes } = await import('./rest-planes.js');
    return restingPlanes(positions);
  }

  function workOutPlanes(positions) {
    if (restWorker === null) {
      try {
        restWorker = new Worker(new URL('./rest-worker.js', import.meta.url), { type: 'module' });
        restWorker.onmessage = (e) => {
          const job = restWaiting.get(e.data.id);
          restWaiting.delete(e.data.id);
          if (job) job.resolve(e.data.error ? [] : e.data.planes);
        };
        restWorker.onerror = () => {
          // the worker wouldn't start: do the waiting ones here
          restWorker = false;
          for (const [id, job] of restWaiting) {
            restWaiting.delete(id);
            planesHere(job.positions).then(job.resolve, () => job.resolve([]));
          }
        };
      } catch {
        restWorker = false;
      }
    }
    if (!restWorker) return planesHere(positions).catch(() => []);
    return new Promise((resolve) => {
      const id = ++restAsked;
      restWaiting.set(id, { resolve, positions });
      restWorker.postMessage({ id, positions });
    });
  }

  function planesFor(geometry) {
    let entry = restCache.get(geometry);
    if (!entry) {
      entry = workOutPlanes(geometry.attributes.position.array).then((planes) => {
        restCache.set(geometry, planes);
        return planes;
      });
      restCache.set(geometry, entry);
    }
    return Promise.resolve(entry);
  }

  function hideRestPlanes() {
    for (const m of restShown) {
      m.parent?.remove(m);
      m.geometry.dispose();
      m.children[0]?.geometry.dispose();
    }
    restShown = [];
    if (restMats) {
      for (const mat of Object.values(restMats)) mat.dispose();
      restMats = null;
    }
  }

  // a plane and its outline: lit (under the pointer) or not
  function paintPlane(m, hot) {
    m.material = hot ? restMats.hot : restMats.idle;
    if (m.children[0]) m.children[0].material = hot ? restMats.hotLine : restMats.idleLine;
  }

  function showRestPlanes() {
    if (faceHover?.plane) clearFaceHighlight();
    hideRestPlanes();
    if (!facePick) return;
    const round = ++restRound;
    const dark = document.documentElement.dataset.theme !== 'light';
    const lit = new T.Color(css('--c-print', '#ff9452'));
    // grey planes with a thin outline, so they show on a light part as well as a dark one
    const tone = new T.Color(dark ? '#e8ebf2' : '#3d4562');
    const mats = {
      idle: new T.MeshBasicMaterial({ color: tone, transparent: true, opacity: dark ? 0.26 : 0.2, side: T.DoubleSide, depthWrite: false }),
      hot: new T.MeshBasicMaterial({ color: lit, transparent: true, opacity: 0.62, side: T.DoubleSide, depthWrite: false }),
      idleLine: new T.LineBasicMaterial({ color: new T.Color(dark ? '#8a93a8' : '#3d4562'), transparent: true, opacity: 0.9 }),
      hotLine: new T.LineBasicMaterial({ color: lit }),
    };
    restMats = mats;
    for (const mesh of meshes.values()) {
      planesFor(mesh.geometry).then((planes) => {
        if (round !== restRound || !facePick || meshes.get(mesh.userData.id) !== mesh) return;
        // a hair off the hull, so a plane on the part's own face doesn't flicker with it
        const lift = 0.15 + (mesh.geometry.boundingSphere?.radius ?? 50) * 0.003;
        for (const plane of planes) {
          const poly = plane.polygon;
          const k = poly.length / 3;
          const [nx, ny, nz] = plane.normal;
          const pos = new Float32Array((k - 2) * 9);
          for (let i = 1; i < k - 1; i += 1) {
            [0, i, i + 1].forEach((c, j) => {
              pos[(i - 1) * 9 + j * 3] = poly[c * 3] + nx * lift;
              pos[(i - 1) * 9 + j * 3 + 1] = poly[c * 3 + 1] + ny * lift;
              pos[(i - 1) * 9 + j * 3 + 2] = poly[c * 3 + 2] + nz * lift;
            });
          }
          const g = new T.BufferGeometry();
          g.setAttribute('position', new T.BufferAttribute(pos, 3));
          const m = new T.Mesh(g, mats.idle);
          m.userData = { rest: true, id: mesh.userData.id, normal: plane.normal };
          m.renderOrder = 2;
          const edge = new Float32Array(k * 3);
          for (let i = 0; i < k; i += 1) {
            edge[i * 3] = poly[i * 3] + nx * lift;
            edge[i * 3 + 1] = poly[i * 3 + 1] + ny * lift;
            edge[i * 3 + 2] = poly[i * 3 + 2] + nz * lift;
          }
          const eg = new T.BufferGeometry();
          eg.setAttribute('position', new T.BufferAttribute(edge, 3));
          const outline = new T.LineLoop(eg, mats.idleLine);
          outline.renderOrder = 3;
          m.add(outline);
          mesh.add(m);
          restShown.push(m);
        }
      });
    }
  }

  // every triangle in the same flat face as triangle t (same plane, within a hair)
  function flatRegion(mesh, t) {
    const geometry = mesh.geometry;
    const { normals, offsets } = trianglePlanes(geometry);
    const nx = normals[t * 3];
    const ny = normals[t * 3 + 1];
    const nz = normals[t * 3 + 2];
    const d = offsets[t];
    const pos = geometry.attributes.position.array;
    const picked = [];
    for (let k = 0; k < offsets.length; k += 1) {
      if (normals[k * 3] * nx + normals[k * 3 + 1] * ny + normals[k * 3 + 2] * nz < 0.9994) continue; // ~2°
      if (Math.abs(offsets[k] - d) > 0.05) continue;
      for (let j = 0; j < 9; j += 1) picked.push(pos[k * 9 + j] + [nx, ny, nz][j % 3] * 0.04);
    }
    return { normal: [nx, ny, nz], positions: new Float32Array(picked) };
  }

  function hoverFace(e) {
    ray(e);
    // a rest plane first (when it's in front of the part), else a flat face of the part itself
    const hit = raycaster.intersectObjects([...restShown, ...meshes.values()], false)[0];
    if (hit?.object.userData.rest) {
      if (faceHover?.plane === hit.object) return;
      clearFaceHighlight();
      if (restMats) paintPlane(hit.object, true);
      faceHover = { id: hit.object.userData.id, normal: hit.object.userData.normal, plane: hit.object };
      return;
    }
    if (!hit || hit.faceIndex === undefined) {
      if (faceHover) clearFaceHighlight();
      return;
    }
    const id = hit.object.userData.id;
    if (faceHover && faceHover.id === id && faceHover.tri === hit.faceIndex) return;
    const region = flatRegion(hit.object, hit.faceIndex);
    if (faceHover && faceHover.id === id && faceHover.normal.every((v, i) => Math.abs(v - region.normal[i]) < 1e-4) && faceHover.count === region.positions.length) {
      faceHover.tri = hit.faceIndex;
      return; // same face, other triangle
    }
    clearFaceHighlight();
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(region.positions, 3));
    const overlay = new T.Mesh(g, new T.MeshBasicMaterial({ color: new T.Color(css('--c-print', '#ff9452')), transparent: true, opacity: 0.6, side: T.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
    hit.object.add(overlay);
    faceHover = { id, tri: hit.faceIndex, normal: region.normal, count: region.positions.length, mesh: hit.object, overlay };
  }

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  // ---- build plates -------------------------------------------------------------------------------
  // The job's other plates, drawn beside this one: the plate, a "Plate n" label at its front edge and its
  // parts (not to be dragged: click the plate to work on it). This plate gets a label too.
  const plateGeometry = new WeakMap(); // a part's base positions -> its geometry, shared between redraws
  function geometryOf(base) {
    let g = plateGeometry.get(base);
    if (!g) {
      g = new T.BufferGeometry();
      g.setAttribute('position', new T.BufferAttribute(base, 3));
      g.setAttribute('normal', new T.BufferAttribute(creasedNormals(base), 3));
      g.computeBoundingSphere();
      plateGeometry.set(base, g);
    }
    return g;
  }
  function labelMesh(text, { on = false, done = false } = {}) {
    const dark = document.documentElement.dataset.theme !== 'light';
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 96;
    const g = c.getContext('2d');
    g.font = '700 56px "Segoe UI", system-ui, sans-serif';
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillStyle = on ? css('--c-print', '#ff9452') : dark ? 'rgba(220, 226, 240, 0.85)' : 'rgba(40, 46, 62, 0.75)';
    g.fillText(text, 8, c.height / 2);
    if (done) {
      g.fillStyle = css('--success', '#3ecf8e');
      g.fillText('✓', 16 + g.measureText(text).width, c.height / 2);
    }
    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = 4;
    const h = Math.max(14, bed.width * 0.09);
    const m = new T.Mesh(new T.PlaneGeometry(h * (c.width / c.height), h), new T.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
    m.position.set(h * (c.width / c.height) / 2, -h * 0.9, 0.05);
    m.renderOrder = 1;
    return m;
  }
  const otherPicks = []; // [mesh, plate index]: what a click on another plate hits
  function buildPlates(list) {
    disposeGroup(othersGroup);
    otherPicks.length = 0;
    if (plates.count < 2) return;
    const dark = document.documentElement.dataset.theme !== 'light';
    const plateColor = css('--plate', dark ? '#1b2238' : '#d9dce8');
    const lineColor = css('--plate-line', dark ? '#8a94b8' : '#5d6683');
    for (const pl of list) {
      const g = new T.Group();
      g.position.set(plateX(pl.index), 0, 0);
      g.userData.plate = pl.index;
      g.visible = !hiddenPlates.has(pl.index);
      g.add(labelMesh(`Plate ${pl.index + 1}`, { on: pl.index === plates.active, done: pl.sliced }));
      if (pl.index !== plates.active) {
        const plate = new T.Mesh(new T.PlaneGeometry(bed.width, bed.depth), new T.MeshStandardMaterial({ color: new T.Color(plateColor), roughness: 0.95, metalness: 0.05, transparent: true, opacity: 0.75, side: T.DoubleSide }));
        plate.position.set(bed.width / 2, bed.depth / 2, -0.05);
        plate.renderOrder = -1;
        g.add(plate);
        otherPicks.push([plate, pl.index]);
        const border = new T.BufferGeometry();
        border.setAttribute('position', new T.Float32BufferAttribute([0, 0, 0, bed.width, 0, 0, bed.width, 0, 0, bed.width, bed.depth, 0, bed.width, bed.depth, 0, 0, bed.depth, 0, 0, bed.depth, 0, 0, 0, 0], 3));
        g.add(new T.LineSegments(border, new T.LineBasicMaterial({ color: new T.Color(lineColor), transparent: true, opacity: 0.6 })));
        for (const obj of pl.objects ?? []) {
          if (!obj.base) continue;
          const parts = obj.parts ?? [];
          const mats = parts.length
            ? parts.map((q) => materialFor(pl.colors?.[q.filament] ?? '#cccccc', { hardware: Boolean(q.hardware), off: Boolean(q.off) }))
            : materialFor(pl.colors?.[obj.filament] ?? '#cccccc', {});
          const geo = geometryOf(obj.base);
          if (parts.length && !geo.groups.length) parts.forEach((q, k) => geo.addGroup(q.tri0 * 3, q.tris * 3, k));
          // shared geometry: only the materials are this mesh's own (disposeGroup must not free the geometry)
          const mesh = new T.Mesh(geo, mats);
          mesh.userData.sharedGeometry = true;
          mesh.position.set(obj.x, obj.y, 0);
          mesh.rotation.set(0, 0, obj.rotZ ?? 0);
          mesh.scale.setScalar(obj.scale ?? 1);
          g.add(mesh);
          otherPicks.push([mesh, pl.index]);
        }
      }
      othersGroup.add(g);
    }
  }
  // the other plate under a screen point (its plate or a part on it), or undefined
  function otherPlateAt(e) {
    if (plates.count < 2 || !otherPicks.length) return undefined;
    ray(e);
    const hit = raycaster.intersectObjects(otherPicks.map(([m]) => m), false)[0];
    return hit ? otherPicks.find(([m]) => m === hit.object)?.[1] : undefined;
  }
  // the plate a point (this plate's coordinates) is over, or null between plates
  function plateUnder(x, y) {
    if (y < 0 || y > bed.depth) return null;
    for (let i = 0; i < plates.count; i += 1) if (x >= plateX(i) && x <= plateX(i) + bed.width) return i;
    return null;
  }

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    if (facePick && e.button === 0 && mode === 'prepare') {
      hoverFace(e);
      if (faceHover) {
        drag = { kind: 'face', x: e.clientX, y: e.clientY, id: faceHover.id, normal: faceHover.normal };
        return;
      }
    }
    if (e.button === 0 && mode === 'prepare') {
      // the selected part's rotation rings come first: they're drawn over everything
      const axis = ringUnder(e);
      if (axis) {
        startRingDrag(e, axis);
        return;
      }
      ray(e);
      const hit = raycaster.intersectObjects([...meshes.values()], false)[0];
      if (hit) {
        const id = hit.object.userData.id;
        const at = onBed(e);
        const mesh = meshes.get(id);
        drag = { kind: 'move', id, dx: mesh.position.x - (at?.x ?? 0), dy: mesh.position.y - (at?.y ?? 0), moved: false };
        // a part made of several bodies: which body was clicked (its draw group); Ctrl or Shift adds it
        onSelect?.(id, mesh.userData.base && Array.isArray(mesh.material) ? hit.face?.materialIndex ?? 0 : undefined, { add: e.ctrlKey || e.shiftKey || e.metaKey });
        return;
      }
      // the prime tower (a part on top of it is picked first, so it can be dragged off)
      if (onTower()) {
        const at = onBed(e);
        drag = { kind: 'tower', dx: tower.minX - (at?.x ?? 0), dy: tower.minY - (at?.y ?? 0), moved: false };
        canvas.style.cursor = 'grabbing';
        buildTower();
        return;
      }
      // the view turns even if the window's reaction to the click goes wrong
      drag = { kind: 'orbit', x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, plate: otherPlateAt(e) };
      onSelect?.(null);
      return;
    }
    drag = { kind: e.button === 0 ? 'orbit' : 'pan', x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, button: e.button, plate: e.button === 0 ? otherPlateAt(e) : undefined };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) {
      if (facePick && mode === 'prepare') hoverFace(e);
      else if (ringGroup.visible && (ringUnder(e) || ringHover)) {
        // over a rotation ring: a hand, and that ring lights up
        const axis = ringUnder(e);
        if (axis !== ringHover) {
          ringHover = axis;
          canvas.style.cursor = axis ? 'grab' : '';
          paintRings();
        }
      } else if (tower && mode === 'prepare') {
        // over the tower (and not a part in front of it): a hand, and the tower lights up
        ray(e);
        const t = towerBody() ? raycaster.intersectObject(towerBody(), false)[0] : null;
        const part = t ? raycaster.intersectObjects([...meshes.values()], false)[0] : null;
        const over = Boolean(t && (!part || part.distance > t.distance));
        if (over !== towerHover) {
          towerHover = over;
          canvas.style.cursor = over ? 'grab' : '';
          buildTower();
        }
      }
      return;
    }
    if (drag.kind === 'tower') {
      const at = onBed(e);
      if (!at) return;
      drag.moved = true;
      onTowerMove?.({ x: at.x + drag.dx, y: at.y + drag.dy });
      return;
    }
    if (drag.kind === 'ring') {
      moveRingDrag(e);
      return;
    }
    if (drag.kind === 'face') {
      // moved too far for a click: orbit instead
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 5) drag = { kind: 'orbit', x: e.clientX, y: e.clientY };
      return;
    }
    if (drag.kind === 'move') {
      const at = onBed(e);
      if (!at) return;
      drag.moved = true;
      onMove?.(drag.id, Math.round((at.x + drag.dx) * 10) / 10, Math.round((at.y + drag.dy) * 10) / 10);
      return;
    }
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    atHome = false;
    if (drag.kind === 'orbit') {
      view.yaw -= dx * 0.006;
      // down past the plate to look at the parts from underneath (the plate goes see-through)
      view.pitch = Math.max(-1.53, Math.min(1.53, view.pitch + dy * 0.006));
    } else {
      const k = view.dist / 900;
      const right = new T.Vector3(Math.cos(view.yaw), Math.sin(view.yaw), 0);
      const fwd = new T.Vector3(-Math.sin(view.yaw), Math.cos(view.yaw), 0);
      view.target.addScaledVector(right, -dx * k).addScaledVector(fwd, dy * k);
    }
  });
  const end = () => {
    if (drag?.kind === 'ring') {
      endRingDrag();
      return;
    }
    if (drag?.kind === 'tower') {
      const moved = drag.moved;
      drag = null;
      canvas.style.cursor = towerHover ? 'grab' : '';
      buildTower();
      if (moved) onTowerMoveEnd?.();
      return;
    }
    if (drag?.kind === 'move' && drag.moved) {
      // let go over another build plate: it goes there
      const mesh = meshes.get(drag.id);
      const over = mesh && plates.count > 1 ? plateUnder(mesh.position.x, mesh.position.y) : null;
      if (over !== null && over !== plates.active && onPlateDrop) {
        const id = drag.id;
        drag = null;
        onPlateDrop(id, over, mesh.position.x - plateX(over), mesh.position.y);
        return;
      }
      onMoveEnd?.(drag.id);
    }
    if (drag?.kind === 'face' && facePick) {
      const { id, normal } = drag;
      clearFaceHighlight();
      facePick.onPick?.(id, normal);
    }
    drag = null;
  };
  canvas.addEventListener('pointerup', (e) => {
    // a click (no drag) on another build plate: work on that one
    if (drag && drag.plate !== undefined && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 5) {
      const i = drag.plate;
      drag = null;
      onPlatePick?.(i);
      return;
    }
    // a right-click that didn't drag: the menu for the part under the pointer (or the plate)
    if (drag?.button === 2 && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 5 && onContextMenu) {
      ray(e);
      const hit = raycaster.intersectObjects([...meshes.values()], false)[0];
      drag = null;
      onContextMenu(hit ? hit.object.userData.id : null, { clientX: e.clientX, clientY: e.clientY });
      return;
    }
    end();
  });
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    atHome = false;
    view.dist = Math.max(60, Math.min(4000, view.dist * (1 + Math.sign(e.deltaY) * 0.1)));
  }, { passive: false });
  canvas.addEventListener('dblclick', (e) => {
    ray(e);
    if (!raycaster.intersectObjects([...meshes.values()], false).length) homeView();
  });

  let running = true;
  const frame = () => {
    if (!running) return;
    requestAnimationFrame(frame);
    if (!container.isConnected || container.offsetParent === null) return;
    placeCamera();
    seeThroughFromBelow();
    updateRings();
    renderer.render(scene, camera);
  };
  requestAnimationFrame(frame);

  buildBed();
  homeView();

  return {
    // tower: the prime tower's box (and bad: it's on a part), or null for none
    setBed(next, { keepOut: zones = [], nozzleOnly: strips = [], tower: box = null } = {}) {
      const changed = next.width !== bed.width || next.depth !== bed.depth;
      bed = next;
      keepOut = zones;
      nozzleOnly = strips;
      buildBed();
      this.setTower(box);
      if (changed) homeView();
    },
    setTower(box) {
      const same = JSON.stringify(box ?? null) === JSON.stringify(tower);
      tower = box ? { minX: box.minX, maxX: box.maxX, minY: box.minY, maxY: box.maxY, bad: Boolean(box.bad) } : null;
      if (!tower && towerHover) {
        towerHover = false;
        canvas.style.cursor = '';
      }
      if (!same) buildTower();
    },
    setObjects,
    // Build plates: active, the one being worked on (at the origin); list: every plate as
    // { index, objects, colors, sliced } (the active one's objects aren't drawn here: setObjects does).
    // When the active plate changes, the camera moves with it, so nothing on screen jumps.
    setPlates({ active = 0, list = [] } = {}) {
      const count = Math.max(1, list.length);
      const moved = (plates.active - active) * plateStep();
      const grew = count !== plates.count;
      plates = { count, active };
      if (moved) view.target.x += moved;
      buildPlates(list);
      if (grew && atHome) homeView();
    },
    // the bed point under a screen point (a model dropped on the plate), or null off the bed
    bedAt(clientX, clientY) {
      const hit = onBed({ clientX, clientY });
      if (!hit || hit.x < 0 || hit.y < 0 || hit.x > bed.width || hit.y > bed.depth) return null;
      return { x: hit.x, y: hit.y };
    },
    select(id) {
      selected = id;
    },
    setMode(next) {
      mode = next;
      applyMode();
    },
    setPreview(data, { colors, by } = {}) {
      preview = data;
      filamentColors = colors ?? filamentColors;
      colorBy = by ?? colorBy;
      buildPreview();
      if (preview) showLayer(preview.layers.length - 1);
      refreshEdges();
    },
    recolorPreview(by) {
      colorBy = by;
      refreshEdges();
      if (previewUniforms) {
        previewUniforms.uByTool.value = by === 'filament' ? 1 : 0;
        previewUniforms.uTools.value = toolUniform();
      }
    },
    // features (indexes into FEATURES) to leave out of the preview
    setHiddenFeatures(set) {
      hiddenFeatures = new Set(set);
      if (previewUniforms) previewUniforms.uVisible.value = FEATURE_COLORS.map((_, i) => (hiddenFeatures.has(i) ? 0 : 1));
    },
    // true: only the layer on the slider; false: everything up to it
    setOnlyLayer(on) {
      onlyLayer = Boolean(on);
      if (previewUniforms) previewUniforms.uOnlyLayer.value = onlyLayer ? 1 : 0;
    },
    // "Lay on face": the planes each part can rest on show (or hover any flat face of the part); a
    // click calls onPick(id, normal), the outward normal in the object's own (unturned) coordinates
    setFacePick(on, onPick) {
      facePick = on ? { onPick } : null;
      canvas.classList.toggle('face-pick', Boolean(on));
      clearFaceHighlight();
      if (on) showRestPlanes();
      else {
        restRound += 1;
        hideRestPlanes();
      }
    },
    // the rest planes of each part (tests): [{ id, planes: [{ normal, area }] }]
    async restPlanes() {
      return Promise.all([...meshes.values()].map(async (m) => ({ id: m.userData.id, planes: (await planesFor(m.geometry)).map((p) => ({ normal: p.normal, area: p.area })) })));
    },
    showLayer,
    // ---- for the resin slicer ----
    three: T,
    // parts drawn raised by this much (resin: the support lift)
    // onPlate: ids of parts that stand on the plate anyway (no supports under them: per-part supports)
    setLift(z, { onPlate = null } = {}) {
      const lift = Number(z) || 0;
      const each = Boolean(onPlate?.size);
      objectGroup.position.z = each ? 0 : lift;
      edgeGroup.position.z = objectGroup.position.z;
      for (const [id, mesh] of meshes) {
        const at = each ? (onPlate.has(id) ? 0 : lift) : 0;
        mesh.position.z = at;
        for (const lines of mesh.userData.edges?.values() ?? []) lines.position.z = at;
      }
    },
    // anything else to draw (a three.js object, or null); the old one is disposed
    setExtras(object) {
      disposeGroup(extraGroup);
      if (object) extraGroup.add(object);
    },
    // cut away everything above height z (null: no cut); objects and extras that use clipPlanes()
    setClip(z) {
      const on = z !== null && z !== undefined;
      if (on) clipPlane.constant = z;
      if (on !== clipping) {
        clipping = on;
        for (const mesh of meshes.values()) {
          for (const m of materialsOf(mesh)) {
            m.clippingPlanes = clipList();
            m.side = on ? T.DoubleSide : T.FrontSide;
            m.needsUpdate = true;
          }
        }
        extraGroup.traverse((o) => {
          if (!o.material || o.userData.noClip) return;
          o.material.clippingPlanes = clipList();
          o.material.needsUpdate = true;
        });
        refreshEdges();
      }
    },
    clipPlanes: () => clipList(),
    // the selected part's rotation rings (with onRotate given): on while the parts can be placed
    setRings(on) {
      ringsWanted = Boolean(on);
    },
    // for tests: the rings' middle and size, or null when they don't show (drawn first)
    rings() {
      placeCamera();
      camera.updateMatrixWorld();
      updateRings();
      return ringGroup.visible ? { x: ringGroup.position.x, y: ringGroup.position.y, z: ringGroup.position.z, radius: ringBuilt.radius } : null;
    },
    // look at a box on the plate (mm) from the current direction, close enough to fill the view
    // (dist: how far away, mm, and pitch: how far above, radians, for a closer look in tests)
    frame({ minX, maxX, minY, maxY, maxZ = 0, dist = null, pitch = null }) {
      const size = Math.max(maxX - minX, maxY - minY, maxZ, 10);
      atHome = false;
      view.target.set((minX + maxX) / 2, (minY + maxY) / 2, maxZ * 0.35);
      view.dist = dist ?? Math.max(60, size * 3.2);
      if (pitch != null) view.pitch = pitch;
    },
    // where a point on the plate (mm) is on screen, in page pixels (used by tests to aim)
    screenOf(x, y, z = 0) {
      placeCamera();
      camera.updateMatrixWorld();
      const v = new T.Vector3(x, y, z).project(camera);
      const r = canvas.getBoundingClientRect();
      return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
    },
    homeView,
    refreshTheme() {
      buildBed();
      // the outlines' grey follows the theme
      for (const lines of edgeGroup.children) {
        const fresh = edgeMaterial();
        lines.material.color.copy(fresh.color);
        lines.material.opacity = fresh.opacity;
        fresh.dispose();
      }
    },
    // for tests: how many dark-part outlines are showing
    edgeCount: () => (edgeGroup.visible ? edgeGroup.children.filter((l) => l.visible).length : 0),
    // a picture of the view now (drawn first: the canvas doesn't keep its last frame)
    snapshot: () => {
      placeCamera();
      seeThroughFromBelow();
      renderer.render(scene, camera);
      return canvas.toDataURL('image/png');
    },
    // ---- sending the plate off (slicer/plate-fold.js) ----
    // back to the opening view (the whole plate), smoothly
    // all: every build plate in the picture (queueing them all), else only this one
    animateHome(ms = 450, { all = false } = {}) {
      const from = { yaw: view.yaw, pitch: view.pitch, dist: view.dist, target: view.target.clone() };
      homeView({ all });
      const to = { yaw: view.yaw, pitch: view.pitch, dist: view.dist, target: view.target.clone() };
      Object.assign(view, { yaw: from.yaw, pitch: from.pitch, dist: from.dist });
      view.target.copy(from.target);
      const dyaw = ((((to.yaw - from.yaw + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
      const still = Math.abs(dyaw) < 1e-3 && Math.abs(to.pitch - from.pitch) < 1e-3 && Math.abs(to.dist - from.dist) < 1 && from.target.distanceTo(to.target) < 1;
      if (still) {
        homeView({ all });
        return Promise.resolve();
      }
      const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
      return new Promise((resolve) => {
        const t0 = performance.now();
        const step = (now) => {
          const k = Math.min(1, (now - t0) / ms);
          const e = ease(k);
          view.yaw = from.yaw + dyaw * e;
          view.pitch = from.pitch + (to.pitch - from.pitch) * e;
          view.dist = from.dist + (to.dist - from.dist) * e;
          view.target.lerpVectors(from.target, to.target, e);
          if (k < 1) requestAnimationFrame(step);
          else {
            homeView({ all });
            resolve();
          }
        };
        requestAnimationFrame(step);
      });
    },
    // The plate as it is, to fold: a picture straight down onto it (its colors, the parts on it, no
    // toolpaths), and where the camera is, so the sheet can start exactly where the plate is drawn.
    grab({ size = 1024 } = {}) {
      placeCamera();
      camera.updateMatrixWorld();
      const r = canvas.getBoundingClientRect();
      const shot = {
        fov: camera.fov, aspect: camera.aspect, near: camera.near, far: camera.far,
        position: camera.position.toArray(), quaternion: camera.quaternion.toArray(),
        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      };
      const iw = size;
      const ih = Math.max(1, Math.round((size * bed.depth) / bed.width));
      const top = new T.OrthographicCamera(0, bed.width, bed.depth, 0, 1, 10000);
      top.position.set(0, 0, 4000);
      top.up.set(0, 1, 0);
      top.lookAt(0, 0, 0);
      const was = { ratio: renderer.getPixelRatio(), objects: objectGroup.visible, preview: previewGroup.visible, pitch: view.pitch };
      objectGroup.visible = true;
      previewGroup.visible = false;
      // the picture is from above: a solid plate, even if the view is looking up from underneath
      view.pitch = Math.PI / 2;
      seeThroughFromBelow();
      view.pitch = was.pitch;
      renderer.setPixelRatio(1);
      renderer.setSize(iw, ih, false);
      renderer.render(scene, top);
      const image = canvas.toDataURL('image/png');
      renderer.setPixelRatio(was.ratio);
      objectGroup.visible = was.objects;
      previewGroup.visible = was.preview;
      resize();
      placeCamera();
      seeThroughFromBelow();
      renderer.render(scene, camera);
      return { image, bed: { width: bed.width, depth: bed.depth }, camera: shot };
    },
    // the plate off the stage (it's being folded) or back
    setHidden(on) {
      platePivot.visible = !on;
    },
    setPlateHidden,
    // A new plate (the same parts) blows in on the wind from the left, tumbling a little, and settles.
    blowIn({ ms = 1150, gentle = false } = {}) {
      const cx = bed.width / 2;
      const cy = bed.depth / 2;
      const span = Math.max(bed.width, bed.depth);
      const right = new T.Vector3(Math.cos(view.yaw), Math.sin(view.yaw), 0); // the screen's right, on the bed
      const start = new T.Vector3(cx, cy, 0).addScaledVector(right, -span * (gentle ? 1.1 : 1.9));
      const end = new T.Vector3(cx, cy, 0);
      const lift = span * (gentle ? 0.12 : 0.32);
      plateInner.position.set(-cx, -cy, 0);
      platePivot.position.copy(start);
      platePivot.visible = true;
      // the new plate is whole: plates folded away (setPlateHidden) come back now, to fly in with it,
      // not pop in once it has landed
      if (hiddenPlates.size) setPlateHidden(null);
      const dur = gentle ? ms * 0.6 : ms;
      return new Promise((resolve) => {
        const t0 = performance.now();
        const step = (now) => {
          const k = Math.min(1, (now - t0) / dur);
          const e = 1 - (1 - k) ** 3; // carried in fast, then floating down
          platePivot.position.lerpVectors(start, end, e);
          // high on the gust, then down, with a little bounce as it lands
          const fall = (1 - e) ** 1.6;
          platePivot.position.z = lift * fall + (k > 0.7 ? Math.sin(((k - 0.7) / 0.3) * Math.PI) * span * 0.012 : 0);
          const wob = gentle ? 0 : (1 - k) ** 2;
          platePivot.rotation.set(Math.sin(k * 11) * 0.32 * wob, Math.cos(k * 8) * 0.24 * wob, -0.55 * (1 - e) * (gentle ? 0.4 : 1));
          if (k < 1) requestAnimationFrame(step);
          else {
            platePivot.position.set(0, 0, 0);
            platePivot.rotation.set(0, 0, 0);
            plateInner.position.set(0, 0, 0);
            resolve();
          }
        };
        requestAnimationFrame(step);
      });
    },
    dispose() {
      running = false;
      renderer.dispose();
      canvas.remove();
    },
  };
}

export { FEATURE_COLORS };
