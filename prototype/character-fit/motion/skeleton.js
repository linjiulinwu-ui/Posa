// Rig math and glTF skeleton loading. No Three.js, no renderer objects.
(function (root, factory) {
  const api = factory();
  root.POSA_SKELETON = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const EPS = 1e-9;
  const DEG = 180 / Math.PI;
  const RAD = Math.PI / 180;

  function vAdd(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function vSub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function vMul(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
  function vDot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function vCross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function vLen(a) { return Math.hypot(a[0], a[1], a[2]); }
  function vNorm(a) { const l = vLen(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
  function vDist(a, b) { return vLen(vSub(a, b)); }
  function vLerp(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }

  function qMul(a, b) {
    const ax = a[0], ay = a[1], az = a[2], aw = a[3], bx = b[0], by = b[1], bz = b[2], bw = b[3];
    return [
      aw * bx + ax * bw + ay * bz - az * by,
      aw * by - ax * bz + ay * bw + az * bx,
      aw * bz + ax * by - ay * bx + az * bw,
      aw * bw - ax * bx - ay * by - az * bz,
    ];
  }
  function qConj(q) { return [-q[0], -q[1], -q[2], q[3]]; }
  function qNorm(q) { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; }
  function qAxisAngle(axis, rad) {
    const a = vNorm(axis), s = Math.sin(rad / 2);
    return [a[0] * s, a[1] * s, a[2] * s, Math.cos(rad / 2)];
  }
  function qRotate(q, v) {
    const x = q[0], y = q[1], z = q[2], w = q[3], vx = v[0], vy = v[1], vz = v[2];
    const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
    return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
  }
  function qFromUnitVectors(from, to) {
    const a = vNorm(from), b = vNorm(to);
    let r = vDot(a, b) + 1;
    let q;
    if (r < 1e-6) {
      r = 0;
      q = Math.abs(a[0]) > Math.abs(a[2]) ? [-a[1], a[0], 0, 0] : [0, -a[2], a[1], 0];
    } else {
      q = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0], r];
    }
    return qNorm(q);
  }
  function qAngle(a, b) {
    const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
    return Math.acos(Math.min(1, d)) * 2;
  }
  function qIdentity() { return [0, 0, 0, 1]; }

  function parseGlb(bytes) {
    const view = bytes instanceof DataView ? bytes : new DataView(bytes.buffer || bytes, bytes.byteOffset || 0, bytes.byteLength || bytes.length);
    if (view.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB container');
    const version = view.getUint32(4, true);
    let off = 12, json = null, bin = null;
    const total = view.byteLength;
    while (off + 8 <= total) {
      const len = view.getUint32(off, true);
      const type = view.getUint32(off + 4, true);
      const start = off + 8, end = start + len;
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset + start, len)));
      else if (type === 0x004e4942) bin = new Uint8Array(view.buffer, view.byteOffset + start, len);
      off = end + ((4 - (len % 4)) % 4);
    }
    if (!json) throw new Error('GLB has no JSON chunk');
    return { version, json, bin };
  }

  function decomposeMatrix(m) {
    const t = [m[12], m[13], m[14]];
    const sx = Math.hypot(m[0], m[1], m[2]) || 1;
    const sy = Math.hypot(m[4], m[5], m[6]) || 1;
    const sz = Math.hypot(m[8], m[9], m[10]) || 1;
    const r00 = m[0] / sx, r01 = m[4] / sy, r02 = m[8] / sz;
    const r10 = m[1] / sx, r11 = m[5] / sy, r12 = m[9] / sz;
    const r20 = m[2] / sx, r21 = m[6] / sy, r22 = m[10] / sz;
    const trace = r00 + r11 + r22;
    let q;
    if (trace > 0) {
      const s = Math.sqrt(trace + 1) * 2;
      q = [(r21 - r12) / s, (r02 - r20) / s, (r10 - r01) / s, 0.25 * s];
    } else if (r00 > r11 && r00 > r22) {
      const s = Math.sqrt(1 + r00 - r11 - r22) * 2;
      q = [0.25 * s, (r01 + r10) / s, (r02 + r20) / s, (r21 - r12) / s];
    } else if (r11 > r22) {
      const s = Math.sqrt(1 + r11 - r00 - r22) * 2;
      q = [(r01 + r10) / s, 0.25 * s, (r12 + r21) / s, (r02 - r20) / s];
    } else {
      const s = Math.sqrt(1 + r22 - r00 - r11) * 2;
      q = [(r02 + r20) / s, (r12 + r21) / s, 0.25 * s, (r10 - r01) / s];
    }
    return { t, q: qNorm(q), s: [sx, sy, sz] };
  }

  // Builds an immutable rest skeleton plus FK evaluation over a mutable rotation map.
  function buildRig(glb, options) {
    const opts = options || {};
    const json = glb.json;
    const nodes = json.nodes || [];
    const parent = new Array(nodes.length).fill(-1);
    nodes.forEach((n, i) => (n.children || []).forEach((c) => { parent[c] = i; }));
    const trs = nodes.map((n) => {
      if (n.matrix) { const d = decomposeMatrix(n.matrix); return { t: d.t, q: d.q, s: d.s }; }
      return {
        t: n.translation ? [n.translation[0], n.translation[1], n.translation[2]] : [0, 0, 0],
        q: n.rotation ? qNorm([n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3]]) : qIdentity(),
        s: n.scale ? [n.scale[0], n.scale[1], n.scale[2]] : [1, 1, 1],
      };
    });
    const nameIndex = new Map();
    nodes.forEach((n, i) => { if (n.name) nameIndex.set(n.name, i); });
    const skinIndex = opts.skin !== undefined ? opts.skin : 0;
    const skin = (json.skins || [])[skinIndex] || null;
    const jointSet = new Set(skin ? skin.joints : []);
    const roots = [];
    parent.forEach((p, i) => { if (p < 0) roots.push(i); });
    const order = [];
    const stack = roots.slice().reverse();
    while (stack.length) {
      const i = stack.pop();
      order.push(i);
      const kids = nodes[i].children || [];
      for (let k = kids.length - 1; k >= 0; k--) stack.push(kids[k]);
    }

    const rest = new Map();
    order.forEach((i) => { const n = nodes[i]; if (n.name) rest.set(n.name, trs[i].q.slice()); });

    function evaluate(rots) {
      const quat = new Array(nodes.length);
      const pos = new Array(nodes.length);
      const scale = new Array(nodes.length);
      for (const i of order) {
        const p = parent[i];
        const localQ = rots && nodes[i].name && rots.has(nodes[i].name) ? rots.get(nodes[i].name) : trs[i].q;
        if (p < 0) {
          quat[i] = localQ;
          pos[i] = trs[i].t.slice();
          scale[i] = trs[i].s.slice();
        } else {
          quat[i] = qMul(quat[p], localQ);
          const scaled = [trs[i].t[0] * scale[p][0], trs[i].t[1] * scale[p][1], trs[i].t[2] * scale[p][2]];
          pos[i] = vAdd(pos[p], qRotate(quat[p], scaled));
          scale[i] = [scale[p][0] * trs[i].s[0], scale[p][1] * trs[i].s[1], scale[p][2] * trs[i].s[2]];
        }
      }
      const outPos = new Map(), outQuat = new Map();
      order.forEach((i) => { const n = nodes[i]; if (n.name) { outPos.set(n.name, pos[i]); outQuat.set(n.name, quat[i]); } });
      return { pos: outPos, quat: outQuat, raw: pos, rawQuat: quat };
    }

    function meshBounds() {
      const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
      const world = evaluate(null);
      nodes.forEach((n, i) => {
        if (n.mesh === undefined) return;
        const mesh = json.meshes[n.mesh];
        const wp = world.raw[i], wq = world.rawQuat[i], ws = world.rawScale;
        (mesh.primitives || []).forEach((prim) => {
          const acc = json.accessors[prim.attributes.POSITION];
          if (!acc || !acc.min) return;
          for (let cx = 0; cx < 2; cx++) for (let cy = 0; cy < 2; cy++) for (let cz = 0; cz < 2; cz++) {
            const corner = [cx ? acc.max[0] : acc.min[0], cy ? acc.max[1] : acc.min[1], cz ? acc.max[2] : acc.min[2]];
            const p = vAdd(wp, qRotate(wq, corner));
            for (let k = 0; k < 3; k++) { box.min[k] = Math.min(box.min[k], p[k]); box.max[k] = Math.max(box.max[k], p[k]); }
          }
        });
      });
      return box;
    }

    function premulWorld(rots, world, boneName, R) {
      const idx = nameIndex.get(boneName);
      if (idx === undefined) throw new Error('骨架上不存在骨骼: ' + boneName);
      const newWorld = qMul(R, world.rawQuat[idx]);
      const p = parent[idx];
      const parentQ = p < 0 ? qIdentity() : world.rawQuat[p];
      const local = qNorm(qMul(qConj(parentQ), newWorld));
      const next = new Map(rots);
      next.set(boneName, local);
      return next;
    }

    // Rotates one bone so that the world direction (end - bone) matches dirWorld.
    function aim(rots, boneName, endName, dirWorld) {
      const world = evaluate(rots);
      const from = vNorm(vSub(world.pos.get(endName), world.pos.get(boneName)));
      const to = vNorm(dirWorld);
      const R = qFromUnitVectors(from, to);
      const next = premulWorld(rots, world, boneName, R);
      const after = evaluate(next);
      const achieved = vNorm(vSub(after.pos.get(endName), after.pos.get(boneName)));
      return {
        rots: next,
        errorDegrees: Math.acos(Math.max(-1, Math.min(1, vDot(achieved, to)))) * DEG,
        achieved,
      };
    }

    // Rotates one bone by a world-space rotation about its own head.
    function rotateWorld(rots, boneName, axisWorld, radians) {
      const world = evaluate(rots);
      return premulWorld(rots, world, boneName, qAxisAngle(axisWorld, radians));
    }

    function copyRotations(map) { return new Map(map); }
    // 「算不算改动」的阈值。
    //
    // 原来用 1e-4 度 —— 那是浮点噪声级，不是物理变化。
    // 求解器重算一条链（premulWorld 里 qNorm(qMul(qConj(parentQ), newWorld)) 的往返）
    // 会在没碰过的骨上留下 0.0001°–0.02° 的数值误差；edit 模式的「不许改无关部位」
    // 校验把这些误差当成越界改动 → 整条指令被拒（unrelated-bone-changed）。
    // 于是同一条指令在站立基线上成功、在复杂基线上失败 —— 这就是 D5「成败取决于姿势残留」的真根因。
    //
    // 0.05° 比实测噪声上限（0.0115°）高一个数量级，比求解器自身容差（0.5°–3°）低一个数量级。
    const CHANGE_EPSILON_DEG = 0.05;
    function diffRotations(a, b) {
      const names = new Set([...a.keys(), ...b.keys()]);
      const out = [];
      for (const n of names) {
        const qa = a.get(n) || rest.get(n) || qIdentity();
        const qb = b.get(n) || rest.get(n) || qIdentity();
        const deg = qAngle(qa, qb) * DEG;
        if (deg > CHANGE_EPSILON_DEG) out.push({ bone: n, degrees: deg });
      }
      out.sort((x, y) => y.degrees - x.degrees);
      return out;
    }

    const bounds = meshBounds();
    return {
      name: opts.name || (skin && skin.name) || 'rig',
      json, nodes, parent, trs, order, skin,
      jointNames: (skin ? skin.joints : []).map((i) => nodes[i].name),
      jointCount: skin ? skin.joints.length : 0,
      has: (n) => nameIndex.has(n),
      indexOf: (n) => nameIndex.get(n),
      restRotations: () => copyRotations(rest),
      restQuat: (n) => trs[nameIndex.get(n)].q.slice(),
      restPositions: () => evaluate(null).pos,
      evaluate, aim, rotateWorld, premulWorld, copyRotations, diffRotations,
      boneBounds: bounds,
      heightUnits: bounds.max[1] - bounds.min[1],
      isJoint: (n) => jointSet.has(nameIndex.get(n)),
      childrenOf: (n) => (nodes[nameIndex.get(n)].children || []).map((i) => nodes[i].name),
      parentOf: (n) => { const p = parent[nameIndex.get(n)]; return p < 0 ? null : nodes[p].name; },
    };
  }

  // Law-of-cosines placement of a mid joint (elbow/knee) toward a pole direction.
  function twoBoneTarget(shoulderPos, targetPos, len1, len2, poleDir) {
    const toTarget = vSub(targetPos, shoulderPos);
    const rawDist = vLen(toTarget);
    const u = vNorm(toTarget);
    const minDist = Math.abs(len1 - len2) + 1e-4;
    const maxDist = len1 + len2 - 1e-4;
    const clamped = Math.min(maxDist, Math.max(minDist, rawDist));
    const cosA = (len1 * len1 + clamped * clamped - len2 * len2) / (2 * len1 * clamped);
    const angleAtShoulder = Math.acos(Math.max(-1, Math.min(1, cosA)));
    let pole = vSub(poleDir, vMul(u, vDot(poleDir, u)));
    if (vLen(pole) < 1e-5) pole = vSub([0, -1, 0], vMul(u, vDot([0, -1, 0], u)));
    const w = vNorm(pole);
    const dir = vNorm(vAdd(vMul(u, Math.cos(angleAtShoulder)), vMul(w, Math.sin(angleAtShoulder))));
    const mid = vAdd(shoulderPos, vMul(dir, len1));
    const reachable = rawDist <= maxDist;
    const impliedTarget = vAdd(shoulderPos, vMul(u, clamped));
    return { midPos: mid, reachable, distance: rawDist, maxReach: maxDist, achievedTarget: impliedTarget, shortfall: Math.max(0, rawDist - maxDist) };
  }

  return {
    DEG, RAD, EPS, vAdd, vSub, vMul, vDot, vCross, vLen, vNorm, vDist, vLerp,
    qMul, qConj, qNorm, qAxisAngle, qRotate, qFromUnitVectors, qAngle, qIdentity,
    parseGlb, buildRig, twoBoneTarget,
  };
});
