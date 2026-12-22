/**
 * Accuracy / stability simulation of the ArUco field tracker (js/arucoPose.js). No dependencies:
 *
 *   node tests/arucoPose.sim.js                    check the tracker against the limits below
 *   node tests/arucoPose.sim.js other/arucoPose.js run another version (e.g. an older one) to compare
 *
 * A hand-held camera is moved around a field whose markers are not placed perfectly. The marker corners get
 * detection noise, markers drop out, and the tracker sees only those corners. What is measured is what the
 * user sees: how far (in pixels of a 1280 px wide image) points of the 3D course are drawn from where they
 * really are.
 *   err    = RMS distance from the true position
 *   shake  = RMS change of that error between two frames, i.e. the course trembling on the video
 *   p99    = 99th percentile of the same change: sudden jumps
 */
'use strict';
const path = require('path');
const file = require.main === module && process.argv[2] ? path.resolve(process.argv[2]) : path.join(__dirname, '..', 'js', 'arucoPose.js');
const { ArUcoFieldTracker, markerLayout, CORNER_SIGNS, CAMERA_MOUNTS, math } = require(file);
const { mul, mulVec, transpose, expSO3 } = math;

const DEG = Math.PI / 180, W = 1280, H = 720;

function rng(seed) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { u, n: () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u()) };
}

/** World -> camera pose of a camera at `pos` looking at `target` (ground frame), rolled by `roll`. */
function lookAt(pos, target, roll) {
  const f = target.map((v, i) => v - pos[i]);
  const n = Math.hypot(...f); f.forEach((v, i) => { f[i] = v / n; });
  const rl = Math.hypot(f[1], f[0]);
  const r = [f[1] / rl, -f[0] / rl, 0];
  const d = [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]];
  const R = mul(expSO3([0, 0, roll]), [...r, ...d, ...f]);
  const t = mulVec(R, pos).map(v => -v);
  return { R, t };
}

// Hand tremor: a few incommensurate sines, in degrees
const tremor = (s, ph) => 0.12 * Math.sin(2 * Math.PI * 1.1 * s + ph) + 0.07 * Math.sin(2 * Math.PI * 3.3 * s + 2 * ph)
  + 0.03 * Math.sin(2 * Math.PI * 7.1 * s + 3 * ph);

const SCENARIOS = {
  // Desk-size layout: 40 x 20 field at 1:50, 80 x 40 cm, camera 60 cm away. Numbers are in field meters.
  'desk, 3+ markers, hand-held': { field: [40, 20], size: 3, cam: s => [[2 * Math.sin(s * 0.5), -28, 22], [1, 0, 0]] },
  'desk, 1 marker': { field: [40, 20], size: 3, only: ['bottom_mid'], warmup: 3, cam: s => [[1.5 * Math.sin(s * 0.5), -28, 14], [0, -8, 0]] },
  'desk, markers flicker': { field: [40, 20], size: 3, drop: 0.35, cam: s => [[2 * Math.sin(s * 0.5), -28, 22], [1, 0, 0]] },
  'desk, false detections': { field: [40, 20], size: 3, ghosts: 0.05, cam: s => [[2 * Math.sin(s * 0.5), -28, 22], [1, 0, 0]] },
  'desk, fast pan': { field: [40, 20], size: 3, cam: s => [[0, -28, 22], [9 * Math.sin(s * 2.5), 0, 0]] },
  'desk, fast pan + sensor': { field: [40, 20], size: 3, gyro: true, cam: s => [[0, -28, 22], [9 * Math.sin(s * 2.5), 0, 0]] },
  // Real field with standing markers, walking with the phone at eye level
  'field 20x10, upright, walking': { field: [20, 10], size: 0.4, setSize: 0.4, upright: true, only: ['top_left', 'top_mid', 'top_right'],
    cam: s => [[0.5 * s - 3, -9, 1.55 + 0.03 * Math.sin(s * 11)], [0.2 * s - 1, 5, 1]] },
  'field 12x8, flat, walking': { field: [12, 8], size: 0.4, setSize: 0.4,
    cam: s => [[0.5 * s - 3, -7.5, 1.6 + 0.03 * Math.sin(s * 11)], [0, -0.5, 0]] }
};

function run(sc, seed) {
  const rnd = rng(seed);
  const tracker = new ArUcoFieldTracker({ markerSizeMeters: sc.setSize || 0.25, fovDegrees: 65, markerPlacement: sc.upright ? 'upright' : 'flat' });
  const [fw, fl] = sc.field;
  const field = { widthMeters: fw, lengthMeters: fl };
  const layout = markerLayout(field);
  const f = (W / 2) / Math.tan(sc.fov ? sc.fov * DEG / 2 : 67 * DEG / 2);
  const hz = sc.upright ? 1.0 : 0;
  // Imperfect placement: position off by 0.3% of the field, angle by about 3 degrees
  const real = {};
  for (const k of Object.keys(layout)) {
    const g = layout[k], a = (sc.upright ? Math.atan2(-g[1], -g[0]) : 0) + 3 * DEG * rnd.n();
    const c = Math.cos(a) * sc.size / 2, s = Math.sin(a) * sc.size / 2;
    const o = [g[0] + 0.003 * fw * rnd.n(), g[1] + 0.003 * fw * rnd.n()];
    real[k] = CORNER_SIGNS.map(([x, y]) => sc.upright
      ? [o[0] - s * x, o[1] + c * x, hz + sc.size / 2 * y]
      : [o[0] + c * x - s * y, o[1] + s * x + c * y, 0]);
  }
  const probes = [];
  for (const x of [-0.3, 0, 0.3]) for (const y of [-0.3, 0, 0.3]) for (const z of [0, 1]) probes.push([x * fw, y * fl, z]);
  const project = (P, K, p) => {
    const c = mulVec(P.R, p).map((v, i) => v + P.t[i]);
    return c[2] > 0.1 ? [K.cx + K.f * c[0] / c[2], K.cy + K.f * c[1] / c[2]] : null;
  };
  const K = { f, cx: W / 2, cy: H / 2 };
  const truthAt = (s) => {
    const [pos, target] = sc.cam(s);
    const T = lookAt(pos, target, 0);
    const G = expSO3([tremor(s, 1) * DEG, tremor(s, 2) * DEG, tremor(s, 4) * DEG]);
    return { R: mul(G, T.R), t: mulVec(G, T.t) };
  };
  const deviceAt = (s) => mul(transpose(truthAt(s).R), transpose(CAMERA_MOUNTS[1]));

  const errs = [], steps = [];
  let prev = null, shown = 0, total = 0, seen = 0;
  const seconds = 12, warm = 4;
  let cpu = 0, frames = 0;
  for (let i = 0; i < seconds * 30; i++) {
    const s = i / 30, T = truthAt(s);
    const markers = [];
    for (const k of Object.keys(real)) {
      if (sc.only && s > (sc.warmup || 0) && !sc.only.includes(k)) continue;
      if (sc.drop && rnd.u() < sc.drop) continue;
      const px = real[k].map(p => project(T, K, p));
      if (px.some(p => !p || p[0] < 4 || p[0] > W - 4 || p[1] < 4 || p[1] > H - 4)) continue;
      let area = 0;
      for (let j = 0; j < 4; j++) { const a = px[j], b = px[(j + 1) % 4]; area += (a[0] * b[1] - a[1] * b[0]) / 2; }
      if (Math.abs(area) < 60) continue; // too small / oblique to be detected
      markers.push({ key: k, corners: px.map(p => ({ x: p[0] + 0.35 * rnd.n(), y: p[1] + 0.35 * rnd.n() })) });
    }
    if (sc.ghosts && rnd.u() < sc.ghosts) {
      const gone = Object.keys(real).filter(k => !markers.some(m => m.key === k));
      const x = 100 + 1000 * rnd.u(), y = 100 + 500 * rnd.u();
      if (gone.length) markers.push({ key: gone[0], corners: CORNER_SIGNS.map(([a, b]) => ({ x: x + 20 * a, y: y - 20 * b })) });
    }
    seen += markers.length;
    const t0 = process.hrtime.bigint();
    const res = tracker.update({ markers, width: W, height: H, field, time: 1000 + s * 1000,
      deviceRotation: sc.gyro ? deviceAt(s) : null });
    cpu += Number(process.hrtime.bigint() - t0) / 1e6; frames++;
    if (s < warm) continue;
    total++;
    if (!res.pose) { prev = null; continue; }
    shown++;
    const e = probes.map(p => {
      const a = project(T, K, p), b = project(res.pose, res.intrinsics, p);
      return a && b && a[0] > 0 && a[0] < W && a[1] > 0 && a[1] < H ? [b[0] - a[0], b[1] - a[1]] : null;
    });
    for (let j = 0; j < e.length; j++) {
      if (!e[j]) continue;
      errs.push(Math.hypot(...e[j]));
      if (prev && prev[j]) steps.push(Math.hypot(e[j][0] - prev[j][0], e[j][1] - prev[j][1]));
    }
    prev = e;
  }
  const rms = a => Math.sqrt(a.reduce((x, y) => x + y * y, 0) / Math.max(1, a.length));
  steps.sort((a, b) => a - b);
  return { err: rms(errs), shake: rms(steps), p99: steps[Math.floor(steps.length * 0.99)] || 0,
    shown: shown / total, ms: cpu / frames, seen: seen / frames };
}

module.exports = { run, SCENARIOS };
if (require.main === module) {
  console.log('scenario'.padEnd(34) + 'err px  shake px  p99 px  shown  markers  ms/frame');
  // What the tracker has to stay under: [err, shake, p99] in pixels
  const LIMITS = {
    'desk, 3+ markers, hand-held': [4, 0.3, 0.7],
    'desk, 1 marker': [6, 1.05, 2.5],
    'desk, markers flicker': [4, 0.6, 2],
    'desk, false detections': [6, 0.45, 1.6],
    'desk, fast pan': [4.5, 0.8, 3],
    'desk, fast pan + sensor': [4.5, 0.8, 3],
    // One marker in view, never two: which way it faces is unknown, so only steadiness can be asked for
    'field 20x10, upright, walking': [Infinity, 3, 9],
    'field 12x8, flat, walking': [6, 0.55, 1.6]
  };
  let failed = 0;
  for (const name of Object.keys(SCENARIOS)) {
    const N = 12, m = { err: 0, shake: 0, p99: 0, shown: 0, ms: 0, seen: 0 };
    for (let i = 0; i < N; i++) { const r = run(SCENARIOS[name], 100 + i); for (const k in m) m[k] += r[k] / N; }
    console.log(name.padEnd(34) + `${m.err.toFixed(2).padStart(6)}  ${m.shake.toFixed(2).padStart(8)}  ${m.p99.toFixed(2).padStart(6)}  ${(m.shown * 100).toFixed(0).padStart(4)}%  ${m.seen.toFixed(1).padStart(7)}  ${m.ms.toFixed(2).padStart(8)}`);
    const over = ['err', 'shake', 'p99'].filter((k, i) => !(m[k] <= LIMITS[name][i]) || m.shown < 0.99);
    if (over.length) { failed++; console.log(`  FAILED: ${over.join(', ')} (limits ${LIMITS[name].join(' / ')} px)`); }
  }
  process.exitCode = failed ? 1 : 0;
}
