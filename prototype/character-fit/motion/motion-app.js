/* motion-app.js — product entry: one semantic intent → one adapter → local solve → committed state → render.
 * It never bypasses scene-state, and it never lets a failed solve write bones. */
(function (root) {
  'use strict';
  const has = typeof require === 'function';
  const SKEL = root.POSA_SKELETON || (has ? require('./skeleton.js') : null);
  const STATE = root.POSA_SCENE_STATE || (has ? require('./scene-state.js') : null);
  const EXEC = root.POSA_MOTION_EXECUTOR || (has ? require('./motion-executor.js') : null);
  const INTENT = root.POSA_MOTION_INTENT || (has ? require('./intent.js') : null);
  const MOCK = root.POSA_MOCK_AGENT || (has ? require('./mock-agent.js') : null);
  const RENDER = root.POSA_RENDERER_THREE || (has ? require('./renderer-three.js') : null);
  const ADAPTERS = root.POSA_ADAPTERS || (has ? { yuyu: require('./adapters/yuyu.js') } : {});
  const GROUND = root.POSA_GROUND_CHECK || (has ? require('./ground-check.js') : null);
  const PROTOCOL = 'posa.motion-intent/1';
  const UNSAFE = /(?:执行|运行|eval|new\s+Function|import\(|require\()/i;

  /* Expression phrases are not pose intents: they drive morph targets, never bones,
   * and they never enter scene-state (a face does not move the body). */
  const EXPR_PHRASES = [
    [/睁(?:开)?眼|张开眼/, { name: 'blink', value: 0 }],
    [/眨(?:眨)?眼|闭眼|闭上眼/, { name: 'blink', value: 1 }],
    [/眯眼|眯起眼/, { name: 'squint', value: 1 }],
    [/张大嘴|大张嘴/, { name: 'jaw_wide', value: 1 }],
    [/张嘴|开口|张一下嘴/, { name: 'mouth_open', value: 1 }],
    [/微笑|笑一下|笑笑|笑/, { name: 'smile', value: 1 }],
    [/挑眉|抬眉|扬眉/, { name: 'brow_raise', value: 1 }],
    [/皱眉|生气|恼怒/, { name: 'brow_angry', value: 1 }],
    [/嘟嘴|撅嘴|鼓嘴/, { name: 'pout', value: 1 }],
    [/收起表情|没有表情|面无表情|恢复表情|表情还原/, { name: null, value: 0 }],
  ];

  const POSE_WORDS = /手|臂|腿|脚|转|坐|站|蹲|走|挥|伸|抬|举|指向|抱|掌/;

  function expressionFor(text) {
    const s = String(text || '');
    // a phrase that also asks for a body movement belongs to the pose pipeline, not here
    if (POSE_WORDS.test(s)) return null;
    for (const pair of EXPR_PHRASES) if (pair[0].test(s)) return pair[1];
    return null;
  }

  let app = null;
  let attachmentSequence = 0;

  function base64Bytes(uri) {
    const s = String(uri || '');
    const comma = s.indexOf(',');
    const bin = atob(comma >= 0 ? s.slice(comma + 1) : s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function attach(options) {
    const o = options || {};
    // 骨架必须跟着当前角色走：换角色后如果还用默认资产的骨架，
    // 求解器会给一个已经不在画面里的旧角色算姿势 —— 界面照样回「已执行」。
    const bytes = o.assetBytes || (root.PF_ASSET_GLB ? base64Bytes(root.PF_ASSET_GLB) : null);
    if (!bytes) throw new Error('缺少角色资产字节');
    const rig = SKEL.buildRig(SKEL.parseGlb(bytes));
    const adapterId = o.adapterId || 'yuyu';
    const factory = ADAPTERS[adapterId];
    if (!factory || typeof factory.create !== 'function') throw new Error('未知骨架适配器: ' + adapterId);
    const adapter = factory.create(rig, {
      characterId: o.characterId || 'posa-girl-tripo-v1',
      assetId: o.assetId || (root.POSA_RELEASE && root.POSA_RELEASE.assetId) || 'posa-character-1.62.glb',
    });
    const state = STATE.create({ adapter: adapter, camera: o.camera ? o.camera() : null, garmentId: o.garmentId });
    if (!root.__POSA_WRITE_LOG__) root.__POSA_WRITE_LOG__ = [];
    app = {
      rig: rig, adapter: adapter, state: state,
      bodyInstanceId: adapter.capabilities().characterId + '#' + (++attachmentSequence),
      bones: o.bones || [], objects: o.objects || [], render: o.render || function () {},
      // onBeforeWrite runs right before the bones are written. The host uses it to
      // stop its own animation mixer — the mixer writes the same bones every frame,
      // so a pose written while it is still alive is undone on the next frame.
      onBeforeWrite: o.onBeforeWrite || null,
      onCommit: o.onCommit || null,
      previewFloor:o.previewFloor||null,
      viewCamera: o.viewCamera || null,
      contactSurface:o.contactSurface||null,
      contactEvidence:o.contactEvidence||null,
    };
    return capabilities();
  }

  // 诊断（只读）：头部各接触锚点在世界坐标里的**实际位置**。
  // 校准托腮/碰耳这类锚点必须靠实测 —— 锚点是头部局部偏移，
  // 「y=-0.016 到底落在眼睛还是下颌」只能量出来，不能靠猜。
  //
  // **坐标系必须和画面一致**：
  // adapter 求出的锚点是在 **rig 空间**（角色模型自身坐标）里的，
  // 而画面上的模型会被 `groundModel()` 整体贴地平移（坐姿会整体下沉近 30cm）。
  // 直接把 rig 空间的锚点拿去和画面里的手比距离，会凭空多出几十厘米
  // （实测：坐姿托腮的 jaw 锚点偏高 28cm，看起来像「手离下颌 29cm」，
  //   实际手就托在下颌上）。
  // 所以这里统一加上「rig 空间 → 画面空间」的位移。
  function rigToSceneOffset() {
    // 用一个稳定的参考骨（髋）对比两个空间：rig 空间由 adapter 求，
    // 画面空间直接读真实骨骼的 matrixWorld。差值就是整体平移。
    try {
      const ref = boneOf(app.adapter.roles.hips);
      const e = worldElements(ref);
      if (!e) return null;
      const rig = app.adapter.evaluate(app.state && app.state.committedPose ? app.state.committedPose() : null);
      const rigPos = rig.pos.get(app.adapter.roles.hips);
      if (!rigPos) return null;
      return [e[12] - rigPos[0], e[13] - rigPos[1], e[14] - rigPos[2]];
    } catch (err) { return null; }
  }

  function contactPoints() {
    if (!app || !app.adapter) return null;
    const out = {};
    // 锚点要按**当前姿势**算：坐着的时候下颌线是跟着身体下去的，
    // 用静止姿势的锚点去量会凭空多出几十厘米。
    let current = null;
    try { current = app.state && app.state.committedPose ? app.state.committedPose() : null; } catch (e) { current = null; }
    const offset = rigToSceneOffset();
    const shift = (p) => (offset && p ? [p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]] : p);
    for (const part of ['nose', 'chin', 'jaw', 'cheek', 'ear', 'forehead', 'upper-chest', 'head', 'waist', 'knee', 'shoulder', 'elbow', 'wrist']) {
      for (const side of ['left', 'right']) {
        try {
          const a = app.adapter.contactAnchor(part, side, current, null);
          if (a && a.point) out[part + '.' + side] = shift(a.point).map((v) => +v.toFixed(4));
        } catch (e) { /* 该骨架没有这个锚点 */ }
      }
      try {
        const a = app.adapter.contactAnchor(part, null, current, null);
        if (a && a.point) out[part] = shift(a.point).map((v) => +v.toFixed(4));
      } catch (e) { /* ignore */ }
    }
    try {
      const w = app.adapter.evaluate(null);
      const h = w.pos.get(app.adapter.roles.head);
      if (h) out['@head'] = shift(h).map((v) => +v.toFixed(4));
      out['@heightUnits'] = +app.adapter.heightUnits.toFixed(4);
    } catch (e) { /* ignore */ }
    return out;
  }

  function capabilities() {
    return app ? app.adapter.capabilities() : null;
  }

  function ready() {
    return !!(app && app.bones && app.bones.length);
  }

  function parse(text, opts) {
    if (!app) return { intent: null, assumptions: [], unresolved: ['motion-app-not-attached'] };
    const o = opts || {};
    // A follow-up like 「再高一点」 only carries a magnitude, so the referent has to
    // come from the last committed intent. Without it the phrase stays unresolved
    // instead of guessing a body part.
    let previousIntent = o.previousIntent || null;
    if (!previousIntent) {
      try {
        const snap = app.state.exportCommitted();
        previousIntent = (snap && snap.intent) || null;
      } catch (e) { previousIntent = null; }
    }
    return MOCK.parse(String(text || ''), {
      characterId: app.adapter.capabilities().characterId,
      stateVersion: app.state.version,
      mode: o.mode || (app.state.version > 0 ? 'edit' : 'new'),
      previousIntent: previousIntent,
    });
  }

  function expressions() {
    return ready() ? RENDER.listExpressions(app.objects) : [];
  }

  function express(name, value) {
    if (!ready()) return { handled: false, reason: 'not-attached' };
    if (name === null || name === undefined) {
      const out = RENDER.clearExpressions(app.objects);
      app.render();
      return { handled: true, cleared: out.cleared, message: '已收起表情（姿势未变）' };
    }
    const known = expressions();
    const num = typeof value === 'number' ? value : 1;
    const applied = RENDER.setExpression({ objects: app.objects, name: name, value: num });
    if (!applied.found) return { handled: true, applied: applied, known: known, message: '这个角色的资产里没有名为 ' + name + ' 的表情形变' };
    app.render();
    return { handled: true, applied: applied, known: known, message: (num > 0 ? '已应用表情：' : '已关闭表情：') + name };
  }

  function handlesExpression(text) {
    return !!(ready() && expressionFor(text));
  }

  function runExpression(text) {
    const hit = expressionFor(text);
    if (!hit) return { handled: false, reason: 'no-expression' };
    const out = express(hit.name, hit.value);
    return Object.assign({ handled: true, source: 'expression' }, out);
  }

  function handles(text) {
    if (!ready() || UNSAFE.test(String(text || ''))) return false;
    if (expressionFor(text)) return false;
    const parsed = parse(text);
    return !!(parsed.intent && parsed.intent.goals && parsed.intent.goals.length && !parsed.unresolved.length);
  }

  /* ---- rendered-pose verification --------------------------------------------
   * The solver measures the pose on its own rig model. The user sees the three.js
   * scene. If those two disagree — or if the write was wiped after it happened —
   * the screen shows nothing while the solver happily reports "executed (measured 45°)".
   * So every commit is verified against the bones that are actually on screen. */
  const AXIS_TOLERANCE_DEGREES = 2.5;

  function matrixQuaternion(m) {
    // Rotation part of a world matrix -> quaternion (x,y,z,w). No THREE needed:
    // this layer stays free of renderer objects on purpose.
    if (!m) return null;
    const e = m.elements;
    const m11 = e[0], m12 = e[4], m13 = e[8];
    const m21 = e[1], m22 = e[5], m23 = e[9];
    const m31 = e[2], m32 = e[6], m33 = e[10];
    const trace = m11 + m22 + m33;
    let x, y, z, w;
    if (trace > 0) {
      const s = 0.5 / Math.sqrt(trace + 1);
      w = 0.25 / s; x = (m32 - m23) * s; y = (m13 - m31) * s; z = (m21 - m12) * s;
    } else if (m11 > m22 && m11 > m33) {
      const s = 2 * Math.sqrt(1 + m11 - m22 - m33);
      w = (m32 - m23) / s; x = 0.25 * s; y = (m12 + m21) / s; z = (m13 + m31) / s;
    } else if (m22 > m33) {
      const s = 2 * Math.sqrt(1 + m22 - m11 - m33);
      w = (m13 - m31) / s; x = (m12 + m21) / s; y = 0.25 * s; z = (m23 + m32) / s;
    } else {
      const s = 2 * Math.sqrt(1 + m33 - m11 - m22);
      w = (m21 - m12) / s; x = (m13 + m31) / s; y = (m23 + m32) / s; z = 0.25 * s;
    }
    return [x, y, z, w];
  }

  function worldQuaternion(bone) {
    if (!bone) return null;
    return bone.getWorldQuaternion ? bone.getWorldQuaternion(bone.quaternion.clone()).toArray()
      : bone.matrixWorld ? matrixQuaternion(bone.matrixWorld) : null;
  }

  function qAngle(a, b) {
    if (!a || !b) return null;
    const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
    return 2 * Math.acos(Math.min(1, d)) * 180 / Math.PI;
  }

  function verificationBone(goal) {
    if(goal.type==='turn')return goal.pivotBone;
    if(goal.type==='direction_offset')return goal.bone;
    if (goal.type === 'spine') return goal.bones?.at(-1);
    if (goal.type === 'posture' && goal.target === 'lie') return app.adapter.roles.hips;
    return null;
  }

  function applyCommitted() {
    // 写骨之前先让宿主把自带动作停掉。
    // AnimationMixer.stop() 会 restoreOriginalState()，把骨骼还原成绑定姿势；
    // 如果先写姿势再停 mixer，刚写进去的角度会被立刻抹掉 —— 画面纹丝不动，
    // 而求解器仍然报「已执行：躯干前屈 45°（实测 45°）」。
    if (app.onBeforeWrite) {
      try { app.onBeforeWrite(); } catch (e) { /* 停不下来也不能挡住写骨 */ }
    }
    const applied = RENDER.applyPose({ bones: app.bones, pose: app.state.committedPose(), source: 'motion-intent' });
    if (root && root.__POSA_DEBUG_RENDER__) {
      console.info('[motion-app] committed entries=' + (app.state.committedPose().size || 0) + ' applied=' + applied.applied.length + ' missing=' + applied.missing.length);
    }
    app.render();
    return applied;
  }

  /* ---- transient clips (oscillate / locomotion) -----------------------------------------
   * A clip is a motion shown once over time. It writes bones directly and never touches
   * scene-state: when it ends the committed pose is re-applied, so "save"/"favourite" can never
   * capture a half-finished swing. */
  const DEG = Math.PI / 180;
  // 瞬时片段用的骨名：跟着当前适配器的角色部位走，不能写死 J_Bip_*。
  function clipBones() {
    const roles = (app && app.adapter && app.adapter.roles) || {};
    return {
      head: roles.head, spine: roles.spine || roles.chest,
      hipL: roles.leftUpperLeg, hipR: roles.rightUpperLeg,
      kneeL: roles.leftLowerLeg, kneeR: roles.rightLowerLeg,
      footL: roles.leftFoot, footR: roles.rightFoot,
      armL: roles.leftUpperArm, armR: roles.rightUpperArm,
    };
  }
  let clipRun = null;
  let lastClip = null; // the most recent finished clip, kept so probes can read its measured metrics

  function poseEntries(pose) {
    if (!pose) return [];
    return typeof pose.forEach === 'function' && !Array.isArray(pose) ? Array.from(pose.entries()) : Object.entries(pose);
  }

  function baseQuat(base, name) {
    for (const [n, q] of poseEntries(base)) if (n === name) return q;
    return [0, 0, 0, 1];
  }

  function clipPose(clip, base, elapsed) {
    const out = new Map(poseEntries(base));
    const CLIP_BONES = clipBones();
    const add = (name, axis, angleRad) => {
      if (!name) return;
      out.set(name, SKEL.qMul(baseQuat(base, name), SKEL.qAxisAngle(axis, angleRad)));
    };
    if (clip.kind === 'oscillate') {
      const angle = clip.amplitudeDeg * DEG * Math.sin(2 * Math.PI * (elapsed / clip.periodMs));
      const axis = clip.axis === 'pitch' ? [1, 0, 0] : clip.axis === 'tilt' ? [0, 0, 1] : [0, 1, 0];
      add(clip.target === 'spine' ? CLIP_BONES.spine : CLIP_BONES.head, axis, angle);
      return out;
    }
    // locomotion: one step per period, the swinging leg lifts while the planted leg stays straight
    const swing = Math.sin(2 * Math.PI * (elapsed / clip.periodMs));
    const lift = Math.max(0, swing);
    const other = Math.max(0, -swing);
    add(CLIP_BONES.hipR, [1, 0, 0], 22 * DEG * lift);
    add(CLIP_BONES.kneeR, [1, 0, 0], 40 * DEG * lift);
    add(CLIP_BONES.hipL, [1, 0, 0], 22 * DEG * other);
    add(CLIP_BONES.kneeL, [1, 0, 0], 40 * DEG * other);
    add(CLIP_BONES.armR, [1, 0, 0], -14 * DEG * lift);
    add(CLIP_BONES.armL, [1, 0, 0], -14 * DEG * other);
    return out;
  }

  function boneOf(name) { return RENDER.resolve(app.bones, name); }
  // Headless harnesses attach bones without a matrixWorld; metrics then stay empty instead of throwing.
  function worldElements(bone) { return bone && bone.matrixWorld && bone.matrixWorld.elements ? bone.matrixWorld.elements : null; }
  function worldYawDeg(bone) { const e = worldElements(bone); return e ? Math.atan2(e[8], e[10]) / DEG : null; }
  function worldY(bone) { const e = worldElements(bone); return e ? e[13] : null; }

  function stopClip() {
    if (!clipRun) return { stopped: false };
    const run = clipRun;
    clipRun = null;
    if (run.raf && root.cancelAnimationFrame) root.cancelAnimationFrame(run.raf);
    applyCommitted();
    return { stopped: true, kind: run.clip.kind, frames: run.frames, metrics: run.metrics };
  }

  function clipStatus() {
    if (!clipRun) return lastClip ? { kind: lastClip.kind, frames: lastClip.frames, metrics: lastClip.metrics, finished: true } : null;
    return { kind: clipRun.clip.kind, frames: clipRun.frames, durationMs: clipRun.clip.durationMs, metrics: Object.assign({}, clipRun.metrics) };
  }

  function playClip(clip) {
    if (!ready()) return { played: false, reason: 'not-attached' };
    stopClip();
    // R5 曾在这里加过「先调 onBeforeWrite 停掉自带动作的 AnimationMixer」，
    // 理由是 mixamo 角色的 mixer 每帧写骨会覆盖 clip 写入。
    // **A/B 实测证明这个修复不必要，已回退**：用修复前后的两份页面在 m02 上对比，
    // 摇头头部摆幅 19.70° → 19.39°、踏步抬脚 0.176/0.134 → 0.158/0.140 —— 两者都正常。
    // 原因是语义提交路径早就通过 onBeforeWrite 停过 mixer，clip 路径不需要再停一次。
    // clip 叠加在提交姿势上：每帧从 committedPose 出发，播完原样还原。
    const base = app.state.committedPose();
    // CLIP_BONES 是 clipPose() 内部的局部常量，playClip() 在函数外引用它会抛
    // ReferenceError（摇头/走步这两个瞬态动作在正式构建里直接崩）。
    // 这里就地取一次：clipBones() 读的是 app.adapter.roles，随角色实时变化。
    const CB = clipBones();
    const feet = [boneOf(CB.footL) || boneOf(CB.kneeL), boneOf(CB.footR) || boneOf(CB.kneeR)];
    const restY = feet.map((b) => worldY(b));
    const head = boneOf(CB.head);
    const now = () => (root.performance && root.performance.now ? root.performance.now() : Date.now());
    const t0 = now();
    const run = { clip: clip, startedAt: t0, frames: 0, raf: 0, metrics: { headYawMin: null, headYawMax: null, headSwingDeg: null, footLiftL: 0, footLiftR: 0, finalHeadYawDeg: null } };
    clipRun = run;
    const frame = () => {
      if (clipRun !== run) return;
      const elapsed = now() - t0;
      const k = Math.min(1, elapsed / clip.durationMs);
      RENDER.applyPose({ bones: app.bones, pose: clipPose(clip, base, Math.min(elapsed, clip.durationMs)), source: 'clip' });
      app.render();
      run.frames++;
      const raw = head ? worldYawDeg(head) : null;
      if (raw !== null) {
        if (run.metrics.baseYaw === undefined) run.metrics.baseYaw = raw;
        let rel = raw - run.metrics.baseYaw;
        while (rel > 180) rel -= 360;
        while (rel < -180) rel += 360;
        run.metrics.headYawMin = run.metrics.headYawMin === null ? rel : Math.min(run.metrics.headYawMin, rel);
        run.metrics.headYawMax = run.metrics.headYawMax === null ? rel : Math.max(run.metrics.headYawMax, rel);
        run.metrics.finalHeadYawDeg = rel;
        // rel is unwrapped against the first frame, so half the peak-to-peak is the true amplitude even
        // when that first frame is already mid-swing (the matrix lags the pose by one render).
        run.metrics.headSwingDeg = (run.metrics.headYawMax - run.metrics.headYawMin) / 2;
      }
      feet.forEach((b, i) => {
        if (!b) return;
        const y = worldY(b);
        if (y === null || restY[i] === null) return;
        const lift = y - restY[i];
        if (i === 0) run.metrics.footLiftL = Math.max(run.metrics.footLiftL, lift);
        else run.metrics.footLiftR = Math.max(run.metrics.footLiftR, lift);
      });
      if (k >= 1) { clipRun = null; lastClip = { kind: clip.kind, frames: run.frames, metrics: Object.assign({}, run.metrics), finishedAt: Date.now() }; applyCommitted(); return; }
      run.raf = root.requestAnimationFrame ? root.requestAnimationFrame(frame) : root.setTimeout(frame, 16);
    };
    run.raf = root.requestAnimationFrame ? root.requestAnimationFrame(frame) : root.setTimeout(frame, 16);
    return { played: true, kind: clip.kind, durationMs: clip.durationMs };
  }

  function sampleContactSurfaces(scene, intent) {
    const surfaces = {};
    if (!scene.contactSurface) return surfaces;
    for (const goal of intent.goals) {
      if (goal.type !== 'contact') continue;
      const { part } = goal.target;
      const side = EXEC.contactSide(goal);
      const key = part + '.' + side;
      if (Object.hasOwn(surfaces, key)) continue;
      const sample = scene.contactSurface(part, side, scene.adapter.contactSampleSpec?.(part, side));
      surfaces[key] = intent.base.mode === 'edit' || sample?.skin ? sample : null;
    }
    return surfaces;
  }

  function previewIntent(intent) {
    if (!ready()) return { status:'unreachable', committed:false, reason:'motion-app-not-ready' };
    const expanded = EXEC.expandContactEdit(intent, app.state);
    return EXEC.execute({ adapter:app.adapter, state:app.state, intent, preview:true,
      camera:app.viewCamera?.() ?? app.state.camera(), contactSurfaces:sampleContactSurfaces(app,expanded) });
  }

  function executeIntent(intent, opts) {
    if (!ready()) return { handled: false, reason: 'not-attached' };
    const scene = app;
    intent = EXEC.expandContactEdit(intent, scene.state);
    if (intent.goals.some(goal => {
      if (goal.type !== 'joint') return false;
      const joint = app.adapter.jointAxis(goal.side, goal.jointAxis);
      return joint && !RENDER.resolve(app.bones, joint.bone);
    })) {
      return { handled: true, status: 'unsupported', committed: false, intent,
        message: '当前角色缺少这个关节，姿势保持原样。', stateVersion: app.state.version };
    }
    stopClip();
    const contactSurfaces=sampleContactSurfaces(scene,intent);
    let staged = null;
    let beforeStage = null;
    let restoreFloor = null;
    let stagingVersion = null;
    const verifyPose = (pose, result) => {
      if (app.onBeforeWrite) app.onBeforeWrite();
      stagingVersion = app.state.version;
      beforeStage = RENDER.capture(app.bones);
      const contactGoals=result.goals.filter(g=>g.type==='contact');
      const contacts=contactGoals.filter(g=>g.anchorSource==='skinned-mesh');
      const measurable = result.goals.filter(goal => ['joint', 'hand_height','transfer_hand','palm'].includes(goal.type) || verificationBone(goal));
      const previousWorld = measurable.some(g => g.type === 'hand_height') ? app.adapter.evaluate(app.state.committedPose()) : null;
      const nextWorld = measurable.length ? app.adapter.evaluate(pose) : null;
      const point = name => {
        const elements = RENDER.resolve(app.bones, name)?.matrixWorld?.elements;
        return elements ? [elements[12], elements[13], elements[14]] : null;
      };
      const positionLocks=(intent.locks||[]).filter(lock=>lock.mode==='world-position').flatMap(lock=>{
        const part=lock.part;
        const sides=['hand','foot'].includes(part)?lock.side==='both'||!lock.side?['left','right']:[lock.side]:[null];
        return sides.flatMap(side=>{
          const name=part==='hand'?app.adapter.chain(side,'arm').lowerEnd:
            part==='foot'?app.adapter.chain(side,'leg').lowerEnd:app.adapter.roles[part==='pelvis'?'hips':part];
          const names = [name];
          if (part === 'foot') {
            const toe = app.adapter.chain(side, 'leg').toe;
            if (toe && toe !== name) names.push(toe);
          }
          return names.map(bone => ({name:bone, position:bone ? point(bone) : null, tolerance:lock.tolerance??.02}));
        });
      });
      const heightBefore = new Map(measurable.filter(g => g.type === 'hand_height').map(goal => {
        const name = app.adapter.chain(goal.side, 'arm').lowerEnd;
        return [name, point(name)];
      }));
      staged = RENDER.applyPose({ bones: app.bones, pose, source: 'motion-intent' });
      const crossed = result.goals.find(goal=>goal.type==='cross_legged');
      if(crossed && !positionLocks.length) restoreFloor=app.previewFloor?.();
      app.render();
      let floorCheck=null;
      if(crossed){
        const crossing=EXEC.legCrossing(app.adapter,app.adapter.evaluate(pose),crossed.frontLeg);
        const floor=ground({groundY:0,contactFraction:.009});
        const hipsSupport=floor.ok&&floor.contactParts.some(part=>/hips|pelvis|thigh|up(?:per)?leg/i.test(part.bone));
        const touches=floor.ok&&floor.penetration<=.004&&floor.contactVertices>0;
        const supported=crossing.crossed&&hipsSupport&&touches&&floor.comInsideSupport===true;
        floorCheck={goal:'cross_legged',crossed:crossing.crossed,contactParts:floor.contactParts||[],
          groundOffsetY:floor.groundOffsetY??null,penetration:floor.penetration??null,centroidInside:floor.comInsideSupport??null,verified:supported};
        Object.assign(crossed,crossing,{ floor:floorCheck,status:supported?'success':'partial',
          reason:supported?null:'cross-legged-support-missing' });
        if(supported&&result.goals.every(goal=>goal.status==='success')&&result.locks.every(lock=>lock.satisfied)){
          result.status='success';result.reason=null;
        }
      }
      if(app.contactEvidence){
        const world=contacts.length?(nextWorld||app.adapter.evaluate(pose)):null;
        for(const goal of contacts){
          const landmark=goal.landmark||'palm';
          const wrist=app.adapter.chain(goal.side,'arm').lowerEnd;
          const source=app.adapter.contactEffector?.(goal.side,landmark,pose)?.point;
          if(!source)continue;
          const inverse=SKEL.qConj(world.quat.get(wrist));
          const offset=SKEL.vMul(SKEL.qRotate(inverse,SKEL.vSub(source,world.pos.get(wrist))),1/app.adapter.heightUnits);
          const surface=contactSurfaces[goal.part+'.'+goal.targetSide];
          goal.geometry=app.contactEvidence({part:goal.part,targetSide:goal.targetSide,landmark,side:goal.side,
            anchorSpec:app.adapter.contactSampleSpec?.(goal.part,goal.targetSide),surface,effector:wrist,effectorOffsetH:offset,gapH:goal.gapH});
          if(goal.geometry){
            const arm=app.adapter.chain(goal.side,'arm');
            const elbow=point(arm.lower), wristPosition=point(wrist);
            const middle=point(app.adapter.capabilities().palmFrames[goal.side]?.middle);
            if(elbow&&wristPosition&&middle)goal.geometry.wristBendDegrees=EXEC.angleBetween(
              SKEL.vSub(wristPosition,elbow),SKEL.vSub(middle,wristPosition));
            goal.geometry.elbowBendDegrees=EXEC.hingeDegrees(arm,point);
          }
        }
      }
      const measurements = measurable.map(goal => {
        if(goal.type==='transfer_hand'){
          const errors=['left','right'].map(side=>{
            const name=app.adapter.chain(side,'arm').lowerEnd;
            const bone=RENDER.resolve(app.bones,name);
            return bone&&pose.has(name)?qAngle(bone.quaternion.toArray(),pose.get(name)):null;
          });
          return {goal:goal.type,errors,ok:errors.every(error=>error!==null&&error<=.1)};
        }
        if(goal.type==='palm'){
          const errors=goal.sides.map(side=>{
            const name=app.adapter.chain(side,'arm').lowerEnd;
            const actual=worldQuaternion(RENDER.resolve(app.bones,name));
            const expected=nextWorld.quat.get(name);
            return actual&&expected?qAngle(SKEL.qNorm(actual),SKEL.qNorm(expected)):null;
          });
          return {goal:goal.type,errors,ok:errors.every(error=>error!==null&&error<=AXIS_TOLERANCE_DEGREES)};
        }
        if (verificationBone(goal)) {
          const bone = verificationBone(goal);
          const actual = worldQuaternion(RENDER.resolve(app.bones, bone));
          const expected = nextWorld.quat.get(bone);
          const error = actual && expected ? qAngle(SKEL.qNorm(actual), SKEL.qNorm(expected)) : null;
          return { bone, error, ok: error !== null && error <= AXIS_TOLERANCE_DEGREES };
        }
        if (goal.type === 'hand_height') {
          const bone = app.adapter.chain(goal.side, 'arm').lowerEnd;
          const prior = heightBefore.get(bone), after = point(bone);
          const expected = (nextWorld.pos.get(bone)[1] - previousWorld.pos.get(bone)[1]) / app.adapter.heightUnits;
          const measured = prior && after ? (after[1] - prior[1]) / app.adapter.heightUnits : null;
          return { bone, measured, expected, ok: measured !== null && Math.abs(measured - expected) <= 0.005 };
        }
        const bone = RENDER.resolve(app.bones, goal.bone);
        const measured = goal.hinge ? EXEC.hingeDegrees(goal.hinge, point)
          : bone ? EXEC.jointDegrees(app.rig.restQuat(goal.bone), bone.quaternion.toArray(), goal.axis) : null;
        return { bone: goal.bone, measured, expected: goal.achievedDegrees,
          ok: measured !== null && Math.abs(measured - goal.achievedDegrees) <= 0.1 };
      });
      const missing = new Set(staged.missing);
      for (const change of result.changes) {
        if (missing.has(change.bone)) measurements.push({ bone: change.bone, reason: 'missing-render-bone', ok: false });
      }
      if(intent.onConflict!=='partial')for(const lock of positionLocks){
        const actual=lock.name?point(lock.name):null;
        const displacement=actual&&lock.position?SKEL.vDist(actual,lock.position)/app.adapter.heightUnits:null;
        measurements.push({bone:lock.name,displacement,expected:lock.tolerance,ok:displacement!==null&&displacement<=lock.tolerance});
      }
      for(const goal of contactGoals){
        const geometry=goal.geometry;
        const expected=goal.gapH*165;
        const verified=!!geometry&&Math.abs(geometry.distanceCm-expected)<=2.5&&
          Number.isFinite(geometry.localPenetrationCm)&&geometry.localPenetrationCm<=1;
        const limits=EXEC.contactJointLimits;
        if(geometry&&(geometry.wristBendDegrees>limits.wrist+.1||geometry.elbowBendDegrees>limits.elbow+.1)){
          measurements.push({goal:'contact-joint-limit',ok:false});
        }
        if(!verified&&result.status==='success'){
          result.status='partial';
          result.reason='contact-not-fully-verified';
        }
        goal.surfaceMeasurement=verified?'within-tolerance':geometry?'outside-tolerance':'not-measured';
        if(!verified&&goal.status==='success'){
          goal.status='partial';
          goal.reason=geometry?'contact-outside-surface-tolerance':'contact-surface-unmeasured';
        }
      }
      const ok = measurements.every(item => item.ok)&&(!intent.requireAllGoals||result.status==='success');
      const contactVerified=contactGoals.length>0&&contactGoals.every(goal=>goal.status==='success'&&goal.geometry);
      if(floorCheck)measurements.push({...floorCheck,ok:floorCheck.crossed});
      return { ok, verified: ok && (!floorCheck||floorCheck.verified) && (measurements.length > 0||contactVerified), measurements,
        reason: !ok ? 'rendered-pose-mismatch' : measurements.length||contactVerified ? null : 'no-render-check' };
    };
    let out;
    try {
      out = EXEC.execute({ adapter: app.adapter, state: app.state, intent: intent, verifyPose,
        camera: opts?.camera ?? scene.viewCamera?.() ?? scene.state.camera(),contactSurfaces });
    } finally {
      // Previewing the solved pose is a temporary render write until the scene accepts it.
      if (beforeStage && !out?.committed) {
        const restore = scene.state.version === stagingVersion ? beforeStage : scene.state.committedPose();
        RENDER.applyPose({ bones: scene.bones, pose: restore, source: 'motion-rollback' });
        restoreFloor?.();
        if (app === scene) scene.render();
      }
    }
    if (out.transient && out.clip) {
      const played = playClip(out.clip);
      return { handled: true, status: out.status, committed: false, transient: true, clip: out.clip, played: played, message: out.message, intent: intent, assumptions: (opts && opts.assumptions) || intent.assumptions || [], unresolved: (opts && opts.unresolved) || intent.unresolved || [], result: out, rendered: null, stateVersion: app.state.version };
    }
    const committed = !!out.committed;
    let rendered = null;
    const verdict = out.verification || null;
    if (committed) {
      rendered = staged;
      if (app.onCommit) app.onCommit(app.state.committedEntry(), app.state);
    }
    const suffix = unverifiedSuffix(verdict);
    return {
      handled: true, status: out.status, committed: committed, message: out.message + suffix,
      intent: intent, assumptions: (opts && opts.assumptions) || intent.assumptions || [], unresolved: (opts && opts.unresolved) || intent.unresolved || [],
      result: out, rendered: rendered, verification: verdict, stateVersion: app.state.version,
    };
  }


  // 画面级复核做不了的目标（接触求解、手势、坐/站、转头…）：底层求解器已量过误差，
  // 但画面上没有可比对的单一量。如实标注「未做画面级复核」，不谎称已验证，也不谎称失败。
  function unverifiedSuffix(verdict) {
    if (!verdict || verdict.reason !== 'no-render-check') return '';
    return '（未做画面级复核）';
  }

  function run(text, opts) {
    if (!ready()) return { handled: false, reason: 'not-attached' };
    const parsed = parse(text, opts);
    if (!parsed.intent || !parsed.intent.goals || !parsed.intent.goals.length) return { handled: false, reason: parsed.unresolved.join(',') || 'no-intent' };
    return executeIntent(parsed.intent, Object.assign({}, opts, { assumptions: parsed.assumptions, unresolved: parsed.unresolved }));
  }

  // 计划先转成语义目标时走同一个执行器；转不动由调用方降级到快照通道。
  function runIntent(intent, opts) {
    if (!ready()) return { handled: false, reason: 'not-attached' };
    if (!intent || !intent.goals || !intent.goals.length) return { handled: false, reason: 'no-intent' };
    return executeIntent(intent, opts);
  }

  function ground(opts) {
    if (!ready()) return { ok: false, reason: 'not-attached' };
    return GROUND.measure(Object.assign({ objects: app.objects }, opts || {}));
  }

  function exportEntry() {
    if (!ready()) return null;
    const snap = app.state.exportCommitted();
    return { protocol: PROTOCOL, stateVersion: snap.version, identity: snap.identity, pose: snap.pose, intent: snap.intent, result: snap.result, camera: snap.camera };
  }

  function restoreEntry(entry, { favorite = false } = {}) {
    if (!ready() || !entry) return { ok: false, reason: 'no-entry' };
    const res = app.state.restore(entry);
    if (!res.ok) return { ok: false, reason: res.reason, identity: app.state.identity() };
    if (favorite) stopClip();
    applyCommitted();
    if (favorite) app.onCommit?.({ ...app.state.committedEntry(), intent: null }, app.state);
    return { ok: true, version: res.version };
  }

  function sourceAdapter(bytes, characterId, adapterId, assetId) {
    const factory = ADAPTERS[adapterId === 'mixamo-mixamorig' ? 'mixamo' : 'yuyu'];
    if (!factory) return null;
    return factory.create(SKEL.buildRig(SKEL.parseGlb(bytes)), { characterId, assetId });
  }

  function poseJoints(adapter) {
    const joints = new Map(Object.entries(adapter.roles).filter(([, bone]) => bone));
    for (const side of ['left', 'right']) {
      for (const bone of adapter.rig.jointNames) {
        const finger = bone.match(side === 'left'
          ? /^(?:mixamorig:LeftHand|J_Bip_L_)(Thumb|Index|Middle|Ring|Pinky|Little)([123])$/
          : /^(?:mixamorig:RightHand|J_Bip_R_)(Thumb|Index|Middle|Ring|Pinky|Little)([123])$/);
        if (finger) joints.set(side + finger[1].replace('Pinky', 'Little') + finger[2], bone);
      }
    }
    return joints;
  }

  function restoreRetargeted(entry, bytes) {
    if (!ready() || !entry?.identity || !Array.isArray(entry.pose)) return { ok: false, reason: 'no-pose' };
    const { characterId, adapterId, assetId } = entry.identity;
    const source = sourceAdapter(bytes, characterId, adapterId, assetId);
    if (!source) return { ok: false, reason: 'unsupported-source' };
    const fromJoints = poseJoints(source);
    const sourcePose = new Map(entry.pose);
    const sourceRest = source.rest();
    const fromWorld = source.evaluate(sourceRest).quat;
    const target = app.adapter;
    const targetPose = target.rest();
    const toWorld = target.evaluate(targetPose).quat;
    let matched = 0;
    for (const [role, to] of poseJoints(target)) {
      const from = fromJoints.get(role);
      const q = sourcePose.get(from);
      if (!q?.every(Number.isFinite) || q.length !== 4 || !sourceRest.has(from)) continue;
      const basis = SKEL.qMul(SKEL.qConj(toWorld.get(to)), fromWorld.get(from));
      const delta = SKEL.qMul(SKEL.qConj(sourceRest.get(from)), q);
      targetPose.set(to, SKEL.qNorm(SKEL.qMul(targetPose.get(to),
        SKEL.qMul(SKEL.qMul(basis, delta), SKEL.qConj(basis)))));
      matched++;
    }
    if (!matched) return { ok: false, reason: 'no-shared-joints' };
    return restoreEntry({ pose: [...targetPose], identity: app.state.identity() }, { favorite: true });
  }

  function remapLegacyPose(table, bytes, adapterId) {
    if (!ready()) return {};
    const source = sourceAdapter(bytes, null, adapterId);
    const targetJoints = poseJoints(app.adapter);
    const out = {};
    for (const [role, from] of poseJoints(source)) {
      const to = targetJoints.get(role);
      const rows = table[from] || table[from.replace(':', '')];
      if (to && rows?.length) out[to.replace(':', '')] = rows;
    }
    return out;
  }

  function state() {
    return app ? { ...app.state.snapshot(), bodyInstanceId: app.bodyInstanceId } : null;
  }

  function syncCamera(next) {
    if(!app)return;
    const previous=app.state.camera();
    if(previous&&previous.az===next.az&&previous.elevation===next.elevation&&previous.zoom===next.zoom&&
      next.pan.every((value,index)=>value===previous.pan?.[index]))return;
    app.state.setCamera(next);
  }

  function poseEvidence() {
    if(!ready())return null;
    const { adapter,state,bones }=app;
    const byName=new Map(bones.filter(Boolean).map(bone=>[bone.name,bone]));
    const parts={};
    for(const role of ['hips','chest','head','leftHand','rightHand','leftUpperArm','rightUpperArm','leftLowerArm','rightLowerArm','leftFoot','rightFoot']){
      const bone=byName.get(adapter.roles[role])||RENDER.resolve(bones,adapter.roles[role]);
      if(!bone)continue;
      bone.updateWorldMatrix(true,false);
      parts[role]={q:bone.quaternion.toArray(),p:bone.matrixWorld.elements.slice(12,15)};
    }
    return {version:state.version,height:adapter.heightUnits,parts};
  }

  function handHeights() {
    if (!ready()) return null;
    const { adapter, state } = app;
    const world = adapter.evaluate(state.committedPose());
    const origin = world.pos.get(adapter.roles.hips);
    return Object.fromEntries(['left', 'right'].map(side => [
      side, (adapter.landmark('hand.' + side, world)[1] - origin[1]) / adapter.heightUnits,
    ]));
  }

  // Back to rest: clears the committed pose and writes the rest rotation back to
  // the scene. Without this, the next command would solve on top of the old pose.
  function reset() {
    if (!ready()) return { handled: false, reason: 'not-attached' };
    stopClip();
    const res = app.state.reset();
    if (app.onBeforeWrite) { try { app.onBeforeWrite(); } catch (e) { /* ignore */ } }
    const applied = RENDER.applyPose({ bones: app.bones, pose: app.state.committedPose(), source: 'motion-intent' });
    if (app.onCommit) app.onCommit(null, app.state);
    else app.render();
    return { handled: true, ok: true, version: res.version, applied: applied.applied.length };
  }

  // 诊断：把 three.js 里骨骼的实际四元数和语义骨架的静止四元数逐根对照。
  // 两者对不上，说明写过去的姿势会被当成「换一个绑定姿势」而不是「在绑定姿势上加偏移」。
  function debugCompareBones(names) {
    if (!app) return null;
    const rest = app.rig.restRotations();
    const out = [];
    const list = names && names.length ? names : [...rest.keys()];
    for (const name of list) {
      const bone = RENDER.resolve(app.bones, name);
      const r = rest.get(name);
      if (!bone || !r) { out.push({ name, found: !!(bone && r) }); continue; }
      const q = bone.quaternion.toArray();
      const dot = Math.abs(q[0] * r[0] + q[1] * r[1] + q[2] * r[2] + q[3] * r[3]);
      const committed = app.state.committedPose().get(name);
      out.push({ name, three: q.map((v) => Number(v.toFixed(4))), rest: r.map((v) => Number(v.toFixed(4))), diffDeg: Number((2 * Math.acos(Math.min(1, dot)) * 180 / Math.PI).toFixed(2)),
        committed: committed ? committed.map((v) => Number(v.toFixed(4))) : null,
        committedDiffDeg: committed ? Number((2 * Math.acos(Math.min(1, Math.abs(committed[0] * r[0] + committed[1] * r[1] + committed[2] * r[2] + committed[3] * r[3]))) * 180 / Math.PI).toFixed(2)) : null });
    }
    return out;
  }

  // The idle layer is separate and cancellable: it may hold the screen, never the committed pose.
  function enterIdle(owner) {
    return ready() ? app.state.acquireIdle(owner || 'app-idle') : { ok: false, reason: 'not-attached' };
  }

  function exitIdle(owner) {
    return ready() ? app.state.releaseIdle(owner) : { ok: false, reason: 'not-attached' };
  }

  // read-only handle for acceptance probes: never writes, never renders
  function writeLog() {
    return (root.__POSA_WRITE_LOG__ || []).slice();
  }

  function writeStats() {
    const out = {};
    for (const e of writeLog()) out[e.source] = (out[e.source] || 0) + 1;
    return out;
  }

  function debugInfo() {
    if (!app) return null;
    const pose = app.state.committedPose();
    if (root) root.__POSA_DEBUG_RIG__ = app.rig; // the rig is circular; keep it in page scope only
    if (root) root.__POSA_DEBUG_ADAPTER__ = app.adapter;
    for (const bone of app.bones) bone?.updateWorldMatrix?.(true, false);
    // 只返回可序列化的纯数据：THREE 对象带循环引用，探针无法通过 CDP 取回。
    return {
      boneNames: app.bones.map((b) => b && b.name),
      // agent-ops 的骨骼解析（solve.ik / solve.fk / lib.save / 端点解析）要的是
      // 名字 + 四元数 + 世界矩阵。以前这里只给 boneNames（字符串数组），
      // 而 bonesByName() 读的是 info.bones → 永远是空表 → 「骨架里没有骨骼」。
      // 这三样都是纯数据，可以安全序列化（THREE 对象本身带循环引用，不能直接给）。
      bones: app.bones.map((b) => ({
        name: b && b.name,
        quaternion: b && b.quaternion ? { x: b.quaternion.x, y: b.quaternion.y, z: b.quaternion.z, w: b.quaternion.w } : null,
        matrixWorld: b && b.matrixWorld && b.matrixWorld.elements ? { elements: Array.from(b.matrixWorld.elements) } : null,
      })),
      version: app.state.version,
      committed: pose instanceof Map ? Array.from(pose.entries()).map(([k, v]) => [k, Array.from(v)]) : [],
    };
  }

  // 当前已提交姿势 → legacy 轴表。
  //
  // 为什么需要它：legacy pose 表只有走旧控制通道写姿势时才更新；
  // Motion Core 走 RENDER.applyPose，直接写骨骼四元数，legacy 表根本不动。
  // 于是镜子 / inspect_pose 读 legacy 表会得到「全零中立站姿」，
  // 而画面上鱼鱼明明坐着 —— 那是照错人（第二回）。
  //
  // 已提交的姿势是唯一真值（scene-state.committedPose），
  // 用渲染器早就写好但从未被调用的 toLegacyControls 转回 legacy 轴再读。
  // 待机 / 复位时没有提交姿势 → 返回 null，上层照旧读 legacy 表。
  function committedLegacyControls() {
    if (!app) return null;
    let committed = null;
    try { committed = app.state.committedPose(); } catch (e) { committed = null; }
    if (!committed || !committed.size) return null;
    try {
      const converted = RENDER.toLegacyControls({ rig: app.rig, pose: committed });
      if (!converted || !converted.controls) return null;
      return { controls: converted.controls, unmapped: converted.unmapped || [], version: app.state.version };
    } catch (e) {
      if (root) { try { console.warn('[motion-app] 提交姿势 → legacy 转换失败：', e); } catch (e2) {} }
      return null;
    }
  }

  // 把当前骨骼同步成语义层的「已提交姿势」。
  //
  // legacy 写通道（关键词指令、姿势库、手型预设…）直接改骨骼，不经过语义状态；
  // 不同步的话，下一条语义 edit 指令的基线还是旧姿势，legacy 那一下的效果会被抹掉。
  // 键名用语义骨架的骨名（不是 THREE 的），这样执行器算 diff 时对得上。
  function syncFromBones() {
    if (!ready() || !app || !app.rig) return { ok: false, reason: 'not-attached' };
    try {
      const rest = app.rig.restRotations();
      let boneCount = 0;
      for (const name of rest.keys()) {
        const bone = RENDER.resolve(app.bones, name);
        if (!bone?.quaternion) continue;
        rest.set(name, bone.quaternion.toArray());
        boneCount++;
      }
      if (!boneCount) return { ok: false, reason: 'no-bones' };
      const res = app.state.syncPose(rest);
      return res.ok ? { ok: true, version: res.version, bones: boneCount } : { ok: false, reason: res.reason };
    } catch (e) {
      return { ok: false, reason: String((e && e.message) || e) };
    }
  }

  const api = { PROTOCOL: PROTOCOL, debugInfo: debugInfo, contactPoints: contactPoints, reset: reset, writeLog: writeLog, writeStats: writeStats, attach: attach, capabilities: capabilities, ready: ready, parse: parse, handles: handles, run: run, playClip: playClip, stopClip: stopClip, clipStatus: clipStatus, expressions: expressions, express: express, handlesExpression: handlesExpression, runExpression: runExpression, runIntent: runIntent, ground, exportEntry: exportEntry, restoreEntry: restoreEntry, state: state, syncCamera, poseEvidence, enterIdle: enterIdle, exitIdle: exitIdle, debugCompareBones: debugCompareBones, committedLegacyControls: committedLegacyControls, syncFromBones: syncFromBones };
  root.POSA_MOTION_APP = api;
  Object.assign(api, { restoreRetargeted, remapLegacyPose });
  api.previewIntent = previewIntent;
  api.handHeights = handHeights;
  // Read-only bind-calibrated joint basis for authored photography recipes.
  api.authoredJointAxis = (side,name) => {
    if(name==='arm-twist' && app){
      const chain=app.adapter.chain(side,'arm'),world=app.rig.evaluate(app.rig.restRotations());
      const axis=SKEL.vNorm(SKEL.vSub(world.pos.get(chain.upperEnd),world.pos.get(chain.upper)));
      return {bone:chain.upper,axis:SKEL.qRotate(SKEL.qConj(world.quat.get(chain.upper)),SKEL.vMul(axis,side==='left'?-1:1))};
    }
    const joint=app?.adapter.jointAxis(side,name);
    return joint ? {bone:joint.bone,axis:joint.axis.slice()} : null;
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
