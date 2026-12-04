// Transactional application-level scene state: one committed truth for pose, camera, mode and restore data.
(function (root, factory) {
  const api = factory();
  root.POSA_SCENE_STATE = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const SCHEMA = 'posa.scene-state/1';
  const clonePose = (m) => new Map(Array.from(m, (kv) => [kv[0], kv[1].slice()]));
  const cloneJson = (v) => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)));

  function create(options) {
    const o = options || {};
    const adapter = o.adapter;
    if (!adapter) throw new Error('scene-state 需要 rig adapter');
    const caps = adapter.capabilities();

    let version = 0;
    let pose = clonePose(adapter.rest());
    let committed = null;
    let camera = cloneJson(o.camera || null);
    let cameraVersion = 0;
    let mode = 'photo';
    let idle = null;
    let garment = { id: o.garmentId || 'default', supported: true, capabilities: cloneJson(o.garmentCapabilities || []) };
    let seq = 0;
    let lastRequest = null;
    const history = [];
    const listeners = [];

    function identity() {
      return { characterId: caps.characterId, assetId: caps.assetId, rigId: caps.rigId, adapterId: caps.adapterId, jointCount: caps.jointCount, heightUnits: caps.heightUnits };
    }

    const api = {
      schema: SCHEMA,
      adapterId: caps.adapterId,
      identity,
      get version() { return version; },
      poseVersion: () => version,
      committedPose: () => clonePose(pose),
      committedEntry: () => (committed ? cloneJson(committed) : null),
      camera: () => cloneJson(camera),
      cameraVersion: () => cameraVersion,
      setCamera(next) { camera = cloneJson(next); cameraVersion += 1; return camera; },
      mode: () => mode,
      idleOwner: () => (idle ? idle.owner : null),
      // The idle layer may never own the pose: it is a separate, cancellable layer.
      acquireIdle(owner) {
        if (idle && idle.owner !== owner) return { ok: false, reason: 'idle-layer-busy', owner: idle.owner };
        idle = { owner: owner || 'idle', since: Date.now() };
        mode = 'idle';
        return { ok: true, owner: idle.owner };
      },
      releaseIdle(owner) {
        if (!idle) return { ok: true };
        if (owner && idle.owner !== owner) return { ok: false, reason: 'not-idle-owner' };
        idle = null;
        mode = 'photo';
        return { ok: true };
      },
      garment: () => cloneJson(garment),
      setGarment(next) { garment = Object.assign({}, garment, next || {}); garment.id = garment.id || 'default'; return cloneJson(garment); },
      begin(requestId) {
        seq += 1;
        const token = { requestId: requestId || ('anon-' + seq), seq, baseVersion: version, startedAt: Date.now() };
        lastRequest = { requestId: token.requestId, seq: token.seq, status: 'pending', at: token.startedAt };
        return token;
      },
      isCurrent: (token) => !!token && token.seq === seq && token.baseVersion === version,
      latestSeq: () => seq,
      acknowledge(token) {
        if (!api.isCurrent(token)) return false;
        lastRequest = { requestId: token.requestId, seq: token.seq, status: 'unchanged', version, at: Date.now() };
        return true;
      },
      commit(token, payload) {
        if (!api.isCurrent(token)) return { ok: false, reason: 'stale-request', currentSeq: seq, tokenSeq: token && token.seq };
        if (!payload || !payload.rots) return { ok: false, reason: 'no-pose' };
        const nextPose = clonePose(payload.rots);
        const nextIntent = cloneJson(payload.intent || null);
        const nextResult = payload.result ? cloneJson({ ...payload.result, committed: true, stateVersion: version + 1 }) : null;
        pose = nextPose;
        version += 1;
        if (idle) { idle = null; mode = 'photo'; } // a committed pose always wins over idle
        committed = {
          requestId: token.requestId, version, baseVersion: token.baseVersion,
          intent: nextIntent,
          result: nextResult,
          at: Date.now(),
          identity: identity(),
        };
        lastRequest = { requestId: token.requestId, seq: token.seq, status: 'committed', version, at: Date.now() };
        history.push({ kind: 'commit', requestId: token.requestId, version, at: lastRequest.at });
        api.emit();
        return { ok: true, version };
      },
      // Rejection and failure never touch the committed pose or its version.
      fail(token, result, reason) {
        if (!api.isCurrent(token)) return { ok: false, reason: 'stale-request' };
        lastRequest = { requestId: token.requestId, seq: token.seq, status: 'rejected', reason: reason || (result && result.status) || 'failed', version, at: Date.now() };
        history.push({ kind: 'rejected', requestId: lastRequest.requestId, reason: lastRequest.reason, at: lastRequest.at });
        api.emit();
        return { ok: true, version };
      },
      lastRequest: () => cloneJson(lastRequest),
      history: () => cloneJson(history),
      snapshot() {
        return {
          schema: SCHEMA, version, identity: identity(), camera: cloneJson(camera), cameraVersion, mode,
          idleOwner: idle ? idle.owner : null, garment: cloneJson(garment),
          committedRequestId: committed ? committed.requestId : null,
          fingerprint: identity().rigId + '@' + version,
        };
      },
      // Everything a favorite or a screenshot must read: the same committed state, not a re-derivation.
      exportCommitted() {
        return {
          schema: SCHEMA, version, identity: identity(), camera: cloneJson(camera), mode, garment: cloneJson(garment),
          pose: Array.from(pose, (kv) => [kv[0], kv[1].slice()]),
          intent: committed ? cloneJson(committed.intent) : null,
          result: committed ? cloneJson(committed.result) : null,
        };
      },
      // Exact restore is only allowed on the same asset; anything else must be re-solved from the intent.
      canRestoreExactly(entry) {
        if (!entry) return false;
        const id = identity();
        const e = entry.identity || entry;
        return e.characterId === id.characterId && e.rigId === id.rigId &&
          e.adapterId === id.adapterId && e.assetId === id.assetId;
      },
      restore(entry, token) {
        if (!api.canRestoreExactly(entry)) return { ok: false, reason: 'rig-mismatch' };
        if (!Array.isArray(entry.pose) || !entry.pose.length) return { ok: false, reason: 'no-pose-in-entry' };
        const map = new Map();
        for (const row of entry.pose) {
          if (!Array.isArray(row) || row.length !== 2) return { ok: false, reason: 'invalid-pose-entry' };
          const [bone, rotation] = row;
          if (typeof bone !== 'string' || !bone || map.has(bone) || !Array.isArray(rotation) ||
            rotation.length !== 4 || !rotation.every(Number.isFinite) || Math.abs(Math.hypot(...rotation) - 1) > .002) {
            return { ok: false, reason: 'invalid-pose-entry' };
          }
          map.set(bone, rotation);
        }
        const t = token || api.begin('restore');
        const res = api.commit(t, { rots: map, intent: entry.intent || null, result: { status: 'restored', reason: 'exact-rig-match' } });
        return res;
      },
      // legacy 写通道改了骨骼之后，把当前骨骼同步进「已提交姿势」。
      //
      // 为什么需要：语义通道的 edit 指令基线取的是 state.committedPose()。
      // legacy 通道（关键词指令）直接改骨骼、不碰语义状态 → 已提交姿势就停在旧值，
      // 下一条 edit 指令会拿旧基线求解，legacy 那一下的效果被整条抹掉。
      //
      syncPose(rots) {
        if (!rots || !rots.size) return { ok: false, reason: 'no-pose' };
        const changed=rots.size!==pose.size||Array.from(rots).some(([name,q])=>{
          const prev=pose.get(name);
          return !prev||Math.abs(prev.reduce((dot,value,i)=>dot+value*q[i],0))<0.9999996;
        });
        if (changed) {
          return api.commit(api.begin('legacy-pose'), {
            rots,
            result: { status: 'restored', reason: 'legacy-pose-snapshot' },
          });
        }
        return { ok: true, version };
      },
      // Going back to idle / resetting must clear the committed pose too.
      // Otherwise the next semantic command solves on top of a stale pose:
      // 「鞠躬 → 恢复待机 → 躺平」 would lie down with the spine still bent.
      reset() {
        pose = clonePose(adapter.rest());
        version += 1;
        committed = null;
        idle = null;
        mode = 'photo';
        lastRequest = { requestId: null, seq, status: 'reset', version, at: Date.now() };
        history.push({ kind: 'reset', version, at: Date.now() });
        api.emit();
        return { ok: true, version };
      },
      subscribe(fn) { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; },
      emit() { listeners.slice().forEach((fn) => { try { fn(api); } catch (e) { /* listener errors never break a transaction */ } }); },
    };
    return api;
  }

  return { SCHEMA, create };
});
