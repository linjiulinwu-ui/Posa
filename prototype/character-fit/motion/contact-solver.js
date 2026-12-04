'use strict';
// contact-solver: real linear-blend skinning (node world x inverse bind matrix), then
// geometric contact analysis against an explicit plane.
// Output fields: min_z / contact_parts / support_polygon_area / com_inside_support /
// unstable_shift_m / plane. Units are model units (NOT metres); height_units carries
// the character height in the same units.
const fs = require('fs');
const IO = require('./tools/glb-io.cjs');
const S = require('./skeleton.js');

function loadModel(file) {
  const buf = fs.readFileSync(file);
  const glb = IO.parseGlb(buf);
  const g = glb.json, bin = glb.bin;
  const prim = g.meshes[0].primitives[0], A = prim.attributes;
  const POS = IO.readAcc(g, bin, A.POSITION);
  const JNT = IO.readAcc(g, bin, A.JOINTS_0);
  const WGT = IO.readAcc(g, bin, A.WEIGHTS_0);
  const IDX = IO.readAcc(g, bin, prim.indices);
  const rig = S.buildRig(S.parseGlb(buf));
  const skin = g.skins[0], joints = skin.joints, NJ = joints.length;
  const IBMraw = IO.readAcc(g, bin, skin.inverseBindMatrices);
  const IBM = new Float64Array(NJ * 16);
  for (let j = 0; j < NJ; j++) for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) IBM[j * 16 + r * 4 + c] = IBMraw[j * 16 + c * 4 + r];
  const names = joints.map((n) => g.nodes[n].name);
  const N0 = POS.length / 3;
  const varea = new Float64Array(N0);
  for (let t = 0; t < IDX.length; t += 3) {
    const i = IDX[t] * 3, j = IDX[t + 1] * 3, k = IDX[t + 2] * 3;
    const ux = POS[j] - POS[i], uy = POS[j + 1] - POS[i + 1], uz = POS[j + 2] - POS[i + 2];
    const vx = POS[k] - POS[i], vy = POS[k + 1] - POS[i + 1], vz = POS[k + 2] - POS[i + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const a = Math.sqrt(cx * cx + cy * cy + cz * cz) / 6;
    varea[IDX[t]] += a; varea[IDX[t + 1]] += a; varea[IDX[t + 2]] += a;
  }
  const dom0 = new Int32Array(POS.length / 3);
  for (let v = 0; v < dom0.length; v++) { let best = 0, bw = -1; for (let k = 0; k < 4; k++) { const w = WGT[v * 4 + k]; if (w > bw) { bw = w; best = JNT[v * 4 + k]; } } dom0[v] = best; }
  const nameToNode = new Map();
  g.nodes.forEach((n, i) => { if (n.name) nameToNode.set(n.name, i); });
  return { g, bin, POS, JNT, WGT, IDX, rig, IBM, names, NJ, N: N0, jointNodes: joints, dom0, varea, nameToNode, E: buildEvalData(g) };
}

// Lean node evaluator: same result as rig.evaluate but allocation-free, so a pose
// refresh does not pay for Maps and objects on every frame.
function buildEvalData(g) {
  const nodes = g.nodes, n = nodes.length;
  const parent = new Int32Array(n).fill(-1);
  nodes.forEach((nd, i) => (nd.children || []).forEach((c) => { parent[c] = i; }));
  const T = new Float64Array(n * 3), Q = new Float64Array(n * 4), S = new Float64Array(n * 3).fill(1);
  let matrixNodes = 0;
  for (let i = 0; i < n; i++) {
    const nd = nodes[i];
    if (nd.matrix) { matrixNodes++; }
    const t = nd.translation || [0, 0, 0], q = nd.rotation || [0, 0, 0, 1], s = nd.scale || [1, 1, 1];
    T[i * 3] = t[0]; T[i * 3 + 1] = t[1]; T[i * 3 + 2] = t[2];
    Q[i * 4] = q[0]; Q[i * 4 + 1] = q[1]; Q[i * 4 + 2] = q[2]; Q[i * 4 + 3] = q[3];
    S[i * 3] = s[0]; S[i * 3 + 1] = s[1]; S[i * 3 + 2] = s[2];
  }
  const order = [], stack = [];
  for (let i = 0; i < n; i++) if (parent[i] < 0) stack.push(i);
  while (stack.length) { const i = stack.pop(); order.push(i); const kids = nodes[i].children || []; for (let k = kids.length - 1; k >= 0; k--) stack.push(kids[k]); }
  return { parent, T, Q, S, order, matrixNodes, n };
}
function leanEval(E, rots) {
  const n = E.n;
  if (!E._buf) E._buf = { p: new Float64Array(n * 3), q: new Float64Array(n * 4) };
  const outP = E._buf.p, outQ = E._buf.q;
  for (let oi = 0; oi < E.order.length; oi++) {
    const i = E.order[oi], p = E.parent[i];
    let qx = E.Q[i * 4], qy = E.Q[i * 4 + 1], qz = E.Q[i * 4 + 2], qw = E.Q[i * 4 + 3];
    if (rots && rots.size) {
      const r = rots.get(i);
      if (r) {
        // pose rotations are deltas from the bind pose (Blender pose-bone semantics):
        // world_local = rest_local * delta, not a replacement of the rest orientation.
        const bx = r[0], by = r[1], bz = r[2], bw = r[3];
        const nx = qw * bx + qx * bw + qy * bz - qz * by;
        const ny = qw * by - qx * bz + qy * bw + qz * bx;
        const nz = qw * bz + qx * by - qy * bx + qz * bw;
        const nw = qw * bw - qx * bx - qy * by - qz * bz;
        qx = nx; qy = ny; qz = nz; qw = nw;
      }
    }
    if (p < 0) {
      outQ[i * 4] = qx; outQ[i * 4 + 1] = qy; outQ[i * 4 + 2] = qz; outQ[i * 4 + 3] = qw;
      outP[i * 3] = E.T[i * 3]; outP[i * 3 + 1] = E.T[i * 3 + 1]; outP[i * 3 + 2] = E.T[i * 3 + 2];
    } else {
      const px = outQ[p * 4], py = outQ[p * 4 + 1], pz = outQ[p * 4 + 2], pw = outQ[p * 4 + 3];
      outQ[i * 4] = pw * qx + px * qw + py * qz - pz * qy;
      outQ[i * 4 + 1] = pw * qy - px * qz + py * qw + pz * qx;
      outQ[i * 4 + 2] = pw * qz + px * qy - py * qx + pz * qw;
      outQ[i * 4 + 3] = pw * qw - px * qx - py * qy - pz * qz;
      const sx = E.T[i * 3] * E.S[p * 3], sy = E.T[i * 3 + 1] * E.S[p * 3 + 1], sz = E.T[i * 3 + 2] * E.S[p * 3 + 2];
      const tx = px * sx + py * sz - pz * sy, ty = py * sx - px * sz + pz * sx, tz = pz * sx + px * sy - py * sx;
      outP[i * 3] = outP[p * 3] + rotX(px, py, pz, pw, sx, sy, sz);
      outP[i * 3 + 1] = outP[p * 3 + 1] + rotY(px, py, pz, pw, sx, sy, sz);
      outP[i * 3 + 2] = outP[p * 3 + 2] + rotZ(px, py, pz, pw, sx, sy, sz);
    }
  }
  return { pos: outP, quat: outQ };
}
function rotX(x, y, z, w, sx, sy, sz) {
  const vx = sx, vy = sy, vz = sz;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return vx + w * tx + (y * tz - z * ty);
}
function rotY(x, y, z, w, sx, sy, sz) {
  const vx = sx, vy = sy, vz = sz;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return vy + w * ty + (z * tx - x * tz);
}
function rotZ(x, y, z, w, sx, sy, sz) {
  const vx = sx, vy = sy, vz = sz;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return vz + w * tz + (x * ty - y * tx);
}
// skin matrix per joint = world(node, pose) * inverseBind  (row-major)
// rotations may arrive keyed by bone name or by node index; names are resolved here and
// unknown names are returned so a typo can never be mistaken for "no rotation".
function resolveRots(model, rots) {
  if (!rots || !rots.size) return { map: null, ignored: [] };
  let byName = false;
  for (const k of rots.keys()) { if (typeof k === 'string') { byName = true; break; } }
  if (!byName) return { map: rots, ignored: [] };
  const map = new Map(), ignored = [];
  for (const [k, v] of rots) {
    const idx = model.nameToNode.get(k);
    if (idx === undefined) ignored.push(k); else map.set(idx, v);
  }
  return { map, ignored };
}
function skinMatrices(model, rots) {
  const { IBM, NJ, jointNodes } = model;
  const ev = leanEval(model.E, rots || null);
  if (!model._M) model._M = new Float64Array(NJ * 16);
  const M = model._M;
  if (!model._TW) model._TW = new Float64Array(16);
  const W = model._TW, pos = ev.pos, quat = ev.quat;
  for (let j = 0; j < NJ; j++) {
    const i = jointNodes[j];
    const x = quat[i * 4], y = quat[i * 4 + 1], z = quat[i * 4 + 2], w = quat[i * 4 + 3];
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
    W[0] = 1 - (yy + zz); W[1] = xy - wz; W[2] = xz + wy; W[3] = pos[i * 3];
    W[4] = xy + wz; W[5] = 1 - (xx + zz); W[6] = yz - wx; W[7] = pos[i * 3 + 1];
    W[8] = xz - wy; W[9] = yz + wx; W[10] = 1 - (xx + yy); W[11] = pos[i * 3 + 2];
    W[12] = 0; W[13] = 0; W[14] = 0; W[15] = 1;
    const bo = j * 16, o = j * 16;
    for (let r = 0; r < 4; r++) {
      const r0 = W[r * 4], r1 = W[r * 4 + 1], r2 = W[r * 4 + 2], r3 = W[r * 4 + 3];
      for (let c = 0; c < 4; c++) {
        M[o + r * 4 + c] = r0 * IBM[bo + c] + r1 * IBM[bo + 4 + c] + r2 * IBM[bo + 8 + c] + r3 * IBM[bo + 12 + c];
      }
    }
  }
  return M;
}

function scratch(model) {
  if (!model._scratch) model._scratch = { P: new Float32Array(model.N * 3), dom: new Int32Array(model.N), cxz: new Float64Array(model.N * 2) };
  return model._scratch;
}
function skinVertices(model, M) {
  const { POS, JNT, WGT, N } = model;
  const sc = scratch(model), P = sc.P, dom = sc.dom;
  for (let v = 0; v < N; v++) {
    const x = POS[v * 3], y = POS[v * 3 + 1], z = POS[v * 3 + 2];
    let ox = 0, oy = 0, oz = 0, best = 0, bw = -1;
    for (let k = 0; k < 4; k++) {
      const w = WGT[v * 4 + k];
      if (w <= 0) continue;
      const j = JNT[v * 4 + k];
      if (w > bw) { bw = w; best = j; }
      const o = j * 16;
      ox += w * (M[o] * x + M[o + 1] * y + M[o + 2] * z + M[o + 3]);
      oy += w * (M[o + 4] * x + M[o + 5] * y + M[o + 6] * z + M[o + 7]);
      oz += w * (M[o + 8] * x + M[o + 9] * y + M[o + 10] * z + M[o + 11]);
    }
    P[v * 3] = ox; P[v * 3 + 1] = oy; P[v * 3 + 2] = oz; dom[v] = best;
  }
  return { P, dom };
}

function hullArea2D(pts) {
  if (pts.length < 3) return { area: 0, hull: pts.slice() };
  const p = pts.slice().sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  let a = 0;
  for (let i = 0; i < hull.length; i++) { const j = (i + 1) % hull.length; a += hull[i][0] * hull[j][1] - hull[j][0] * hull[i][1]; }
  return { area: Math.abs(a) / 2, hull };
}

function pointInHull(pt, hull) {
  let pos = 0, neg = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const c = (b[0] - a[0]) * (pt[1] - a[1]) - (b[1] - a[1]) * (pt[0] - a[0]);
    if (c > 1e-12) pos++; else if (c < -1e-12) neg++;
  }
  return pos === 0 || neg === 0;
}

function distToHull2(pt, hull) { return distToHull(pt, hull); }
function distToHull(pt, hull) {
  let d = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz;
    let t = L2 > 0 ? ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dz) / L2 : 0;
    t = Math.max(0, Math.min(1, t));
    d = Math.min(d, Math.hypot(pt[0] - (a[0] + dx * t), pt[1] - (a[1] + dz * t)));
  }
  return d;
}

// area-weighted surface centroid (the mesh is not watertight, so surface density is
// the well-defined approximation; both the value and the method are reported)
function comOf(P, IDX, triStep) {
  const step = (triStep || 1) * 3;
  let ax = 0, ay = 0, az = 0, at = 0;
  for (let t = 0; t < IDX.length; t += step) {
    const i = IDX[t] * 3, j = IDX[t + 1] * 3, k = IDX[t + 2] * 3;
    const ux = P[j] - P[i], uy = P[j + 1] - P[i + 1], uz = P[j + 2] - P[i + 2];
    const vx = P[k] - P[i], vy = P[k + 1] - P[i + 1], vz = P[k + 2] - P[i + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const a = Math.sqrt(cx * cx + cy * cy + cz * cz) * 3;
    if (a === 0) continue;
    ax += a * (P[i] + P[j] + P[k]); ay += a * (P[i + 1] + P[j + 1] + P[k + 1]); az += a * (P[i + 2] + P[j + 2] + P[k + 2]);
    at += a;
  }
  return { com: [ax / at / 3, ay / at / 3, az / at / 3], area: at / 6 };
}

function solve(model, rots, opts) {
  const o = opts || {};
  const t0 = process.hrtime.bigint();
  const rr = resolveRots(model, rots);
  const M = skinMatrices(model, rr.map);
  const t1 = process.hrtime.bigint();
  let P, dom, N;
  if (o.subset) { const s = skinSubset(model, M, o.subset); P = s.P; dom = s.dom; N = s.n; }
  else { const s = skinVertices(model, M); P = s.P; dom = s.dom; N = model.N; }
  const t2 = process.hrtime.bigint();
  const names = model.names;
  const type = o.planeType || 'ground';
  const axis = type === 'wall' ? (o.wallAxis || 2) : 1; // horizontal planes use +Y; wall uses the normal axis
  const coord = (v) => (axis === 0 ? P[v * 3] : axis === 2 ? P[v * 3 + 2] : P[v * 3 + 1]);
  let minY = Infinity, maxY = -Infinity;
  for (let v = 0; v < N; v++) { const y = P[v * 3 + 1]; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  // ground is the character's floor (y = 0): it must NOT be re-fitted per pose, or a
  // floating character would report min_z = 0 and the lift-off would disappear.
  let planeY, autoPlane = false;
  if (o.planeY !== undefined) planeY = o.planeY;
  else if (type === 'ground') planeY = 0;
  else { planeY = minY; autoPlane = true; }
  if (type === 'wall') {
    let mn = Infinity, mx = -Infinity;
    for (let v = 0; v < N; v++) { const c = coord(v); if (c < mn) mn = c; if (c > mx) mx = c; }
    if (o.planeY === undefined) { planeY = o.wallSide === 'max' ? mx : mn; autoPlane = true; }
  }
  const tol = o.tolerance === undefined ? 0.003 : o.tolerance;
  const NJ = model.NJ;
  // only feet (toe/ball/foot/ankle) can carry the body; hands count only when the caller
  // declares an inverted pose. Skirt/hair/ribbon/sleeve contacts are reported separately.
  const BEARING = /(toe|ball|foot|ankle)/i, HAND = /hand/i;
  const bearing = new Uint8Array(NJ);
  for (let b = 0; b < NJ; b++) bearing[b] = (BEARING.test(names[b]) || (o.allowHands && HAND.test(names[b]))) ? 1 : 0;
  const cnt = new Int32Array(NJ), ccount = new Int32Array(NJ), bmin = new Float64Array(NJ).fill(Infinity);
  const sx = new Float64Array(NJ), sy = new Float64Array(NJ), sz = new Float64Array(NJ);
  const cxz = model._scratch ? model._scratch.cxz : new Float64Array(N * 2);
  let nc = 0, nb = 0, nonBearingVerts = 0;
  const nonBearing = new Int32Array(NJ);
  // ground: a vertex is in contact when it reaches the plane from above;
  // seat/wall: the surface must be touched, so the distance is unsigned.
  const dist = (v) => { const d = coord(v) - planeY; return (type === 'wall' || type === 'seat') ? Math.abs(d) : d; };
  for (let v = 0; v < N; v++) {
    const y = P[v * 3 + 1], b = dom[v], d = dist(v);
    cnt[b]++;
    if (d < bmin[b]) bmin[b] = d;
    sx[b] += P[v * 3]; sy[b] += y; sz[b] += P[v * 3 + 2];
    if (d <= tol) {
      ccount[b]++;
      if (bearing[b]) {
        if (type === 'wall') { cxz[nb * 2] = axis === 2 ? P[v * 3] : P[v * 3 + 2]; cxz[nb * 2 + 1] = P[v * 3 + 1]; }
        else { cxz[nb * 2] = P[v * 3]; cxz[nb * 2 + 1] = P[v * 3 + 2]; }
        nb++; nc++;
      } else { nonBearing[b]++; nonBearingVerts++; }
    }
  }
  const cpts = new Array(nb);
  for (let i = 0; i < nb; i++) cpts[i] = [cxz[i * 2], cxz[i * 2 + 1]];
  // hull over the raw contact points (single allocation, no per-point objects)

  const contactParts = [];
  const nonBearingParts = [];
  for (let b = 0; b < NJ; b++) if (nonBearing[b] > 0) nonBearingParts.push({ bone: names[b], contact_verts: nonBearing[b] });
  for (let b = 0; b < NJ; b++) if (ccount[b] > 0) contactParts.push({ bone: names[b], contact_verts: ccount[b], verts: cnt[b], min_dev: Number(bmin[b].toFixed(6)), bearing: bearing[b] === 1, centroid: [sx[b] / cnt[b], sy[b] / cnt[b], sz[b] / cnt[b]].map((x) => Number(x.toFixed(5))) });
  contactParts.sort((a, b) => b.contact_verts - a.contact_verts);
  const t3 = process.hrtime.bigint();
  const { area: hullArea, hull } = hullArea2D(cpts);
  const { com, area: surfArea } = comOf(P, model.IDX, o.triStep || 1);
  const inside = hull.length >= 3 ? pointInHull([com[0], com[2]], hull) : false;
  const dEdge = hull.length >= 3 ? distToHull([com[0], com[2]], hull) : 0;
  const unstable = Number.isFinite(dEdge) ? (inside ? dEdge : -dEdge) : 0;
  const t4 = process.hrtime.bigint();
  const ms = (a, b) => Number(Number(b - a) / 1e6).toFixed(3);
  return {
    min_z: Number(minY.toFixed(6)),
    contact_parts: contactParts,
    support_polygon_area: Number(hullArea.toFixed(6)),
    com_inside_support: inside,
    unstable_shift_m: Number(unstable.toFixed(6)),
    plane: { type, normal: type === 'wall' ? [axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0] : [0, 1, 0], offset: Number(planeY.toFixed(6)), auto: autoPlane, up_axis: '+Y' },
    support_source: nb >= 3 ? 'bearing-contacts' : 'none',
    contact_verts_all: nc + nonBearingVerts,
    non_bearing_contact_verts: nonBearingVerts,
    non_bearing_contact_parts: nonBearingParts,
    com: com.map((x) => Number(x.toFixed(5))),
    com_method: 'area-weighted surface centroid',
    support_polygon: hull.slice(0, 24).map((p) => [Number(p[0].toFixed(5)), Number(p[1].toFixed(5))]),
    height_units: Number((maxY - minY).toFixed(6)), ignored_bones: rr.ignored,
    surface_area: Number(surfArea.toFixed(6)),
    units: 'model-unit',
    mode: o.subset ? 'realtime-tier' : 'exact',
    contact_verts: nc,
    ms: { matrices: ms(t0, t1), skin: ms(t1, t2), contact: ms(t2, t3), hull_com: ms(t3, t4), total: ms(t0, t4) },
  };
}

// Realtime tier: for every bone keep the vertices farthest from that bone's segment
// (the outer shell is what can touch a plane) plus the lowest few in rest pose.
function buildTier(model, keepPerBone) {
  const keep = keepPerBone || 64, N = model.N, NJ = model.NJ, names = model.names;
  const restP = model.POS;
  const segA = new Float64Array(NJ * 3), segB = new Float64Array(NJ * 3);
  const rest = model.rig.evaluate(null).pos;
  for (let b = 0; b < NJ; b++) {
    const p = rest.get(names[b]) || [0, 0, 0];
    let best = 0, q = p;
    for (const c of model.rig.childrenOf(names[b]) || []) { const r = rest.get(c); if (!r) continue; const d = Math.hypot(r[0] - p[0], r[1] - p[1], r[2] - p[2]); if (d > best) { best = d; q = r; } }
    segA.set(p, b * 3); segB.set(q, b * 3);
  }
  const buckets = new Map();
  for (let v = 0; v < N; v++) {
    const b = model.dom0[v];
    const x = restP[v * 3], y = restP[v * 3 + 1], z = restP[v * 3 + 2];
    const ax = segA[b * 3], ay = segA[b * 3 + 1], az = segA[b * 3 + 2];
    const dx = segB[b * 3] - ax, dy = segB[b * 3 + 1] - ay, dz = segB[b * 3 + 2] - az;
    const L2 = dx * dx + dy * dy + dz * dz;
    let t = L2 > 0 ? ((x - ax) * dx + (y - ay) * dy + (z - az) * dz) / L2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const d = Math.hypot(x - (ax + dx * t), y - (ay + dy * t), z - (az + dz * t));
    if (!buckets.has(b)) buckets.set(b, []);
    buckets.get(b).push([d, y, v]);
  }
  const picked = new Set();
  for (const [b, list] of buckets) {
    list.sort((p, q) => (q[0] - p[0]) || (p[1] - q[1]));
    for (let i = 0; i < Math.min(keep, list.length); i++) picked.add(list[i][2]);
    list.sort((p, q) => (p[1] - q[1]) || (q[0] - p[0]));
    for (let i = 0; i < Math.min(8, list.length); i++) picked.add(list[i][2]);
  }
  return Uint32Array.from(picked).sort();
}

function skinSubset(model, M, subset) {
  const { POS, JNT, WGT } = model, n = subset.length;
  const P = new Float64Array(n * 3), dom = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    const v = subset[s], x = POS[v * 3], y = POS[v * 3 + 1], z = POS[v * 3 + 2];
    let ox = 0, oy = 0, oz = 0, best = 0, bw = -1;
    for (let k = 0; k < 4; k++) {
      const w = WGT[v * 4 + k]; if (w <= 0) continue;
      const j = JNT[v * 4 + k]; if (w > bw) { bw = w; best = j; }
      const o = j * 16;
      ox += w * (M[o] * x + M[o + 1] * y + M[o + 2] * z + M[o + 3]);
      oy += w * (M[o + 4] * x + M[o + 5] * y + M[o + 6] * z + M[o + 7]);
      oz += w * (M[o + 8] * x + M[o + 9] * y + M[o + 10] * z + M[o + 11]);
    }
    P[s * 3] = ox; P[s * 3 + 1] = oy; P[s * 3 + 2] = oz; dom[s] = best;
  }
  return { P, dom, n };
}

// Fast path: exact lowest-Y pass (one matrix row per influence) locates the lowest
// point and the contact candidate set; only candidates get the full XYZ transform.
// COM uses a stratified vertex sample weighted by rest vertex area (reported as an
// estimate, never as exact).
function solveFast(model, rots, opts) {
  const o = opts || {};
  const t0 = process.hrtime.bigint();
  const rr = resolveRots(model, rots);
  const M = skinMatrices(model, rr.map);
  const POS = model.POS, JNT = model.JNT, WGT = model.WGT, N = model.N, names = model.names, NJ = model.NJ;
  const sc = scratch(model);
  const yAll = sc.yAll || (sc.yAll = new Float32Array(N));
  let minY = Infinity, maxY = -Infinity;
  for (let v = 0; v < N; v++) {
    const x = POS[v * 3], y = POS[v * 3 + 1], z = POS[v * 3 + 2];
    let oy = 0;
    for (let k = 0; k < 4; k++) {
      const w = WGT[v * 4 + k]; if (w <= 0) continue;
      const off = JNT[v * 4 + k] * 16;
      oy += w * (M[off + 4] * x + M[off + 5] * y + M[off + 6] * z + M[off + 7]);
    }
    yAll[v] = oy; if (oy < minY) minY = oy; if (oy > maxY) maxY = oy;
  }
  const t1 = process.hrtime.bigint();
  const tol = o.tolerance === undefined ? 0.003 : o.tolerance;
  const type = o.planeType || 'ground';
  let planeY, autoPlane = false;
  if (o.planeY !== undefined) planeY = o.planeY;
  else if (type === 'ground') planeY = 0;
  else { planeY = minY; autoPlane = true; }
  const BEARING = /(toe|ball|foot|ankle)/i, HAND = /hand/i;
  const bearing = new Uint8Array(NJ);
  for (let b = 0; b < NJ; b++) bearing[b] = (BEARING.test(names[b]) || (o.allowHands && HAND.test(names[b]))) ? 1 : 0;
  const nonBearing = new Int32Array(NJ);
  let nonBearingVerts = 0;
  const cnt = new Int32Array(NJ), bmin = new Float64Array(NJ).fill(Infinity);
  const sx = new Float64Array(NJ), sy = new Float64Array(NJ), sz = new Float64Array(NJ);
  const cpts = [];
  for (let v = 0; v < N; v++) {
    if (yAll[v] - planeY > tol) continue;
    const x = POS[v * 3], y = POS[v * 3 + 1], z = POS[v * 3 + 2];
    let ox = 0, oy = 0, oz = 0, bw = -1, best = 0;
    for (let k = 0; k < 4; k++) {
      const w = WGT[v * 4 + k]; if (w <= 0) continue;
      const j = JNT[v * 4 + k]; if (w > bw) { bw = w; best = j; }
      const off = j * 16;
      ox += w * (M[off] * x + M[off + 1] * y + M[off + 2] * z + M[off + 3]);
      oy += w * (M[off + 4] * x + M[off + 5] * y + M[off + 6] * z + M[off + 7]);
      oz += w * (M[off + 8] * x + M[off + 9] * y + M[off + 10] * z + M[off + 11]);
    }
    const d = oy - planeY;
    if (bearing[best]) { cnt[best]++; if (d < bmin[best]) bmin[best] = d; sx[best] += ox; sy[best] += oy; sz[best] += oz; cpts.push([ox, oz]); }
    else { nonBearing[best]++; nonBearingVerts++; }
  }
  const contactParts = [], nonBearingParts = [];
  for (let b = 0; b < NJ; b++) if (nonBearing[b] > 0) nonBearingParts.push({ bone: names[b], contact_verts: nonBearing[b] });
  for (let b = 0; b < NJ; b++) if (cnt[b] > 0) contactParts.push({ bone: names[b], contact_verts: cnt[b], min_dev: Number(bmin[b].toFixed(6)), bearing: bearing[b] === 1, centroid: [sx[b] / cnt[b], sy[b] / cnt[b], sz[b] / cnt[b]].map((x) => Number(x.toFixed(5))) });
  contactParts.sort((a, b) => b.contact_verts - a.contact_verts);
  const t2 = process.hrtime.bigint();
  const hres = hullArea2D(cpts), hull = hres.hull, hullArea = hres.area;
  const stride = o.stride || 16;
  let cw = 0, cx = 0, cy = 0, cz = 0;
  for (let v = 0; v < N; v += stride) {
    const w0 = model.varea[v]; if (w0 <= 0) continue;
    const x = POS[v * 3], y = POS[v * 3 + 1], z = POS[v * 3 + 2];
    let ox = 0, oy = 0, oz = 0;
    for (let k = 0; k < 4; k++) {
      const w = WGT[v * 4 + k]; if (w <= 0) continue;
      const off = JNT[v * 4 + k] * 16;
      ox += w * (M[off] * x + M[off + 1] * y + M[off + 2] * z + M[off + 3]);
      oy += w * (M[off + 4] * x + M[off + 5] * y + M[off + 6] * z + M[off + 7]);
      oz += w * (M[off + 8] * x + M[off + 9] * y + M[off + 10] * z + M[off + 11]);
    }
    cw += w0; cx += w0 * ox; cy += w0 * oy; cz += w0 * oz;
  }
  const com = [cx / cw, cy / cw, cz / cw];
  const inside = hull.length >= 3 ? pointInHull([com[0], com[2]], hull) : false;
  const dEdge = hull.length >= 3 ? distToHull([com[0], com[2]], hull) : 0;
  const unstable = Number.isFinite(dEdge) ? (inside ? dEdge : -dEdge) : 0;
  const t3 = process.hrtime.bigint();
  const ms = (a, b) => Number(Number(b - a) / 1e6).toFixed(3);
  return { min_z: Number(minY.toFixed(6)), contact_parts: contactParts,
    support_polygon_area: Number(hullArea.toFixed(6)), com_inside_support: inside,
    unstable_shift_m: Number(unstable.toFixed(6)),
    plane: { type, normal: [0, 1, 0], offset: Number(planeY.toFixed(6)), auto: autoPlane, up_axis: '+Y' },
    support_source: cpts.length >= 3 ? 'bearing-contacts' : 'none',
    contact_verts_all: cpts.length + nonBearingVerts,
    non_bearing_contact_verts: nonBearingVerts,
    non_bearing_contact_parts: nonBearingParts,
    com: com.map((x) => Number(x.toFixed(5))), com_method: 'rest-area-weighted vertex sample 1/' + stride,
    support_polygon: hull.slice(0, 24).map((p) => [Number(p[0].toFixed(5)), Number(p[1].toFixed(5))]),
    height_units: Number((maxY - minY).toFixed(6)), units: 'model-unit', mode: 'fast', ignored_bones: rr.ignored,
    contact_verts: cpts.length, ms: { matrices: ms(t0, t1), contact: ms(t1, t2), com_hull: ms(t2, t3), total: ms(t0, t3) } };
}


// ---------------------------------------------------------------- CLI
// node motion/contact-solver.js --glb X.glb --poses poses.json --out out.json [--mode both]
function qmul(a, b) {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}
function eulerDegToQuat(rx, ry, rz) {
  const d = Math.PI / 180;
  const qx = [Math.sin(rx * d / 2), 0, 0, Math.cos(rx * d / 2)];
  const qy = [0, Math.sin(ry * d / 2), 0, Math.cos(ry * d / 2)];
  const qz = [0, 0, Math.sin(rz * d / 2), Math.cos(rz * d / 2)];
  return qmul(qz, qmul(qy, qx)); // Blender XYZ euler order (Rz*Ry*Rx)
}
function poseToRots(entry) {
  const rots = new Map();
  const bones = entry.bones || entry.rots || {};
  for (const [name, v] of Object.entries(bones)) {
    if (!Array.isArray(v)) continue;
    rots.set(name, v.length === 4 ? v : eulerDegToQuat(v[0], v[1], v[2]));
  }
  return rots;
}
function cli(argv) {
  const fs = require('fs'), path = require('path');
  const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d; };
  const glb = opt('glb'), posesFile = opt('poses'), out = opt('out', 'motion/out/contact-cli.json');
  if (!glb || !posesFile) {
    console.error('usage: node motion/contact-solver.js --glb <glb> --poses <poses.json> --out <out.json> [--mode exact|fast|both] [--plane ground|seat|wall] [--plane-y auto|N] [--tolerance N]');
    process.exit(2);
  }
  const model = loadModel(glb);
  const spec = JSON.parse(fs.readFileSync(posesFile, 'utf8'));
  const poses = spec.poses || spec;
  const mode = opt('mode', 'both');
  const planeType = opt('plane', 'ground');
  const planeYArg = opt('plane-y', 'auto');
  const tolerance = opt('tolerance') === undefined ? undefined : Number(opt('tolerance'));
  const rows = [];
  const timeIt = (fn, reps) => { let best = Infinity, val = null; for (let i = 0; i < reps; i++) { const t = process.hrtime.bigint(); const v = fn(); const ms = Number(process.hrtime.bigint() - t) / 1e6; if (ms < best) { best = ms; val = v; } } return { ms: best, val }; };
  for (const entry of poses) {
    const rots = poseToRots(entry);
    const base = { planeType, tolerance };
    const record = { id: entry.id, label: entry.label || entry.id, bones: [...rots.keys()], bone_count: rots.size, plane_type: planeType };
    const autoOpts = Object.assign({}, base, planeYArg === 'auto' ? {} : { planeY: Number(planeYArg) });
    if (mode === 'exact' || mode === 'both') {
      const r = timeIt(() => solve(model, rots, autoOpts), 2);
      record.exact = r.val; record.ms_exact = Number(r.ms.toFixed(2));
    }
    if (mode === 'fast' || mode === 'both') {
      const r = timeIt(() => solveFast(model, rots, autoOpts), 3);
      record.fast = r.val; record.ms_fast = Number(r.ms.toFixed(2));
    }
    if (planeType === 'ground') {
      const r = timeIt(() => solveFast(model, rots, Object.assign({}, base, { planeY: 0 })), 2);
      record.fast_floor_y0 = { min_z: r.val.min_z, contact_verts: r.val.contact_verts, contact_parts: r.val.contact_parts, support_polygon_area: r.val.support_polygon_area, com_inside_support: r.val.com_inside_support, unstable_shift_m: r.val.unstable_shift_m, plane: r.val.plane };
    }
    record.ignored_bones = (record.exact || record.fast || {}).ignored_bones || [];
    rows.push(record);
  }
  const num = (arr) => { const s = arr.slice().sort((a, b) => a - b), q = (p) => s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))]; return { n: s.length, mean: Number((s.reduce((a, b) => a + b, 0) / s.length).toFixed(2)), p50: Number(q(0.5).toFixed(2)), p95: Number(q(0.95).toFixed(2)), max: Number(s[s.length - 1].toFixed(2)), min: Number(s[0].toFixed(2)) }; };
  const report = {
    tool: 'contact-solver', glb, glb_bytes: fs.statSync(glb).size, poses_file: posesFile, pose_count: rows.length,
    units: 'model-unit (NOT metres; height_units normalises by the same unit)', mode, plane_type: planeType, plane_y: planeYArg,
    ms_exact: num(rows.filter((r) => r.ms_exact).map((r) => r.ms_exact)),
    ms_fast: num(rows.filter((r) => r.ms_fast).map((r) => r.ms_fast)),
    poses: rows,
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 1));
  console.log(JSON.stringify({ out, pose_count: rows.length, ms_exact: report.ms_exact, ms_fast: report.ms_fast, first: rows[0] && { id: rows[0].id, auto: rows[0].exact && { min_z: rows[0].exact.min_z, contact_verts: rows[0].exact.contact_verts, area: rows[0].exact.support_polygon_area, inside: rows[0].exact.com_inside_support, shift: rows[0].exact.unstable_shift_m }, floor0: rows[0].fast_floor_y0 && { min_z: rows[0].fast_floor_y0.min_z, contact_verts: rows[0].fast_floor_y0.contact_verts } } }, null, 1));
}
if (require.main === module) cli(process.argv.slice(2));

function nodeWorld(model, rots) {
  const rr = resolveRots(model, rots);
  const ev = leanEval(model.E, rr.map);
  const out = {};
  for (let j = 0; j < model.NJ; j++) { const i = model.jointNodes[j]; out[model.names[j]] = [ev.pos[i * 3], ev.pos[i * 3 + 1], ev.pos[i * 3 + 2]].map((x) => Number(x.toFixed(4))); }
  return out;
}
module.exports = { loadModel, solve, solveFast, nodeWorld, buildTier, skinSubset, skinMatrices, skinVertices, hullArea2D, comOf, pointInHull };