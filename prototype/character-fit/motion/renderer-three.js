/* Posa 2.0 renderer bridge — writes a committed pose onto THREE bones by name.
 * Keeps the core (intent / adapters / executor / state) free of THREE objects: this file is the
 * only place that knows about THREE, and it accepts whatever THREE the page already loaded. */
(function (root) {
  'use strict';
  const S = root.POSA_SKELETON || (typeof require === 'function' ? require('./skeleton.js') : null);
  const RAD = Math.PI / 180;

  function entries(pose) {
    if (!pose) return [];
    if (typeof pose.forEach === 'function' && !Array.isArray(pose)) {
      const out = [];
      pose.forEach((q, name) => out.push([name, q]));
      return out;
    }
    return Object.entries(pose);
  }

  // THREE's PropertyBinding.sanitizeNodeName strips [ ] . : / — GLTFLoader stores "upperarm01.R" as
  // "upperarm01R". Rig-side names keep the authoring form, so resolve through a sanitized index.
  const sanitize = (name) => String(name).replace(/[\[\]\.:\/]/g, '');
  const indexes = new WeakMap();

  function indexOf(bones) {
    let idx = indexes.get(bones);
    if (idx) return idx;
    idx = new Map();
    const add = (key, bone) => { if (key && !idx.has(key)) idx.set(key, bone); };
    // The app passes a plain array of bones (each with its own .name); a Map passes name -> bone.
    if (Array.isArray(bones)) bones.forEach((b) => add(b && b.name, b && b.isBone ? b : b && b.bone));
    else if (bones.forEach) bones.forEach((v, k) => add(k, v && v.isBone ? v : v && v.bone));
    else Object.keys(bones).forEach((k) => add(k, bones[k] && bones[k].isBone ? bones[k] : bones[k] && bones[k].bone));
    if (Array.isArray(bones)) bones.forEach((b) => add(sanitize(b && b.name), b && b.isBone ? b : b && b.bone));
    else if (bones.forEach) bones.forEach((v, k) => add(sanitize(k), v && v.isBone ? v : v && v.bone));
    else Object.keys(bones).forEach((k) => add(sanitize(k), bones[k] && bones[k].isBone ? bones[k] : bones[k] && bones[k].bone));
    indexes.set(bones, idx);
    return idx;
  }

  /* Public name resolution so callers can measure the same bones the renderer writes. */
  function resolve(bones, name) {
    const idx = indexOf(bones);
    return idx.get(name) || idx.get(sanitize(name)) || null;
  }

  /* Apply absolute local quaternions onto real bones. Unknown bone names are reported, never created. */
  function applyPose(input) {
    const bones = input.bones, pose = input.pose;
    const applied = [], missing = [], skipped = [];
    const idx = indexOf(bones);
    for (const [name, q] of entries(pose)) {
      const bone = idx.get(name) || idx.get(sanitize(name));
      if (!bone || !bone.isBone) { missing.push(name); continue; }
      const before = bone.quaternion.toArray();
      bone.quaternion.set(q[0], q[1], q[2], q[3]);
      if (Math.abs(before[3] - q[3]) < 1e-9 && Math.abs(before[0] - q[0]) < 1e-9) skipped.push(name);
      applied.push(name);
    }
    const log = root && root.__POSA_WRITE_LOG__;
    if (log && log.length < 500) log.push({ source: input.source || 'motion-intent', kind: 'motion-render', bones: applied.length, at: Date.now() });
    if (root && root.__POSA_DEBUG_RENDER__) {
      console.info('[pose-render] applied=' + applied.length + ' missing=' + missing.length + ' sample=' + (applied.slice(0, 3).join(',') || '-') + ' miss=' + (missing.slice(0, 3).join(',') || '-'));
    }
    return { applied, missing, skipped, boneCount: applied.length };
  }

  /* Convert a committed pose back to the legacy control vocabulary (bone -> [[worldAxis, degrees]]),
   * so the existing app commit path (setBones/apply) can stay the single write point for favourites,
   * framing and UI while the pose itself was solved by the semantic executor. */
  function toLegacyControls(input) {
    const rig = input.rig, pose = input.pose;
    const rest = rig.restRotations();
    const restWorld = rig.evaluate(rest);
    const out = {}, unmapped = [];
    for (const [name, q] of entries(pose)) {
      if (!rest.has(name)) { unmapped.push(name); continue; }
      const restLocal = rest.get(name);
      const delta = S.qMul(S.qConj(restLocal), q);
      const w = Math.max(-1, Math.min(1, delta[3]));
      const degrees = 2 * Math.acos(w) / RAD;
      if (!isFinite(degrees) || degrees < 1e-4) continue;
      const s = Math.sqrt(Math.max(0, 1 - w * w));
      const axisLocal = s < 1e-6 ? [0, 1, 0] : [delta[0] / s, delta[1] / s, delta[2] / s];
      // setBones() in pose-only.js maps a world axis through inv(bone world rest quaternion):
      // local = inv(worldRest) * axis, so the inverse is axis = worldRest * local.
      const worldRest = restWorld.quat.get(name) || S.qIdentity();
      const axisWorld = S.qRotate(worldRest, axisLocal);
      out[name] = [[axisWorld.map((v) => Number(v.toFixed(9))), Number(degrees.toFixed(6))]];
    }
    return { controls: out, unmapped };
  }

  function capture(bones) {
    const out = new Map();
    bones.forEach((entry, key) => {
      const bone = entry?.isBone ? entry : entry?.bone;
      if (bone?.quaternion) out.set(typeof key === 'string' ? key : bone.name, bone.quaternion.toArray());
    });
    return out;
  }


  /* Expression morphs (posa 2.1): the GLB carries baked shape keys; this is the only write point
   * for morphTargetInfluences. Unknown expressions are reported, never invented. */
  function morphTargets(objects) {
    const found = [];
    const walk = (o) => {
      if (!o) return;
      if (o.isMesh && o.morphTargetDictionary && o.morphTargetInfluences) found.push(o);
      (o.children || []).forEach(walk);
    };
    if (Array.isArray(objects)) objects.forEach(walk); else walk(objects);
    return found;
  }

  function listExpressions(objects) {
    const names = new Set();
    morphTargets(objects).forEach((m) => Object.keys(m.morphTargetDictionary).forEach((n) => names.add(n)));
    return Array.from(names).sort();
  }

  function setExpression(input) {
    const name = input && input.name;
    const value = Math.max(0, Math.min(1, Number(input && input.value != null ? input.value : 1)));
    const meshes = morphTargets(input && input.objects);
    const applied = [];
    const known = [];
    meshes.forEach((m) => {
      Object.keys(m.morphTargetDictionary).forEach((n) => { if (known.indexOf(n) < 0) known.push(n); });
      const idx = m.morphTargetDictionary[name];
      if (idx == null) return;
      m.morphTargetInfluences[idx] = value;
      applied.push(m.name || 'mesh');
    });
    return { name, value, applied, known: known.sort(), found: applied.length > 0 };
  }

  function clearExpressions(objects) {
    const meshes = morphTargets(objects);
    let cleared = 0;
    meshes.forEach((m) => {
      m.morphTargetInfluences.forEach((v, i) => { if (v) { m.morphTargetInfluences[i] = 0; cleared++; } });
    });
    return { cleared, meshes: meshes.length };
  }

  const api = { applyPose, toLegacyControls, capture, resolve, listExpressions, setExpression, clearExpressions, morphTargets };
  root.POSA_RENDERER_THREE = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
