// Rig adapter: turns one skeleton into semantic humanoid capabilities. No renderer objects.
(function (root, factory) {
  const S = root.POSA_SKELETON || (typeof require === 'function' ? require('./skeleton.js') : null);
  const api = factory(S);
  root.POSA_RIG_ADAPTER = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (S) {
  const DEG = 180 / Math.PI;
  const RAD = Math.PI / 180;

  const FINGER_ORDER = ['thumb', 'index', 'middle', 'ring', 'little'];
  const GESTURE_NAMES = ['wave', 'clap', 'salute', 'fist', 'punch', 'heart', 'finger-heart', 'cross', 'handshake'];
  // ---- 双手胸前大爱心（CP-0003）几何参数 ------------------------------------
  // 单位 = 模型单位（角色身高 ≈0.9，臂长 ≈0.27，1 单位 ≈ 1 米）。
  //
  // 根因：通用手势求解器只解「手腕到哪」，**不解手朝哪** ——
  // 手掌的法线与手指方向完全由骨架 rest 姿势 + IK 决定。
  // 实测（CP-0003）：左手法线 +z（已朝观众）但手指方向是 +x（朝侧平摊），
  // 右手法线 -z（手背朝观众）—— 所以画面上根本不是心形。
  // 这里把「掌心法线 + 手指方向」当成**显式约束**解出来。
  const HEART = {
    wristUp: 0.020,        // 腕点高于胸骨（≈3.3cm）—— 原来 0.060（10cm）把整颗心举到下巴高度，
                           // 实测画面上手掌压在嘴鼻前，心形中心比胸骨高 13.7cm、离身体 25cm。
    wristForward: 0.095,   // 腕点离身体前伸（≈15.7cm）—— 原来 0.150（25cm），手飘在脸前面
    wristSide: 0.010,      // 双腕分居身体中线两侧（各半距 ≈1.65cm）
                           // **页内实测扫描**（out/posa-photo/pose5/scan-gesture/）：
                           //   腕距 3.3cm → 两拇指尖相距 2.6cm（几乎交叠）、两食指尖 5.2cm、
                           //   两掌心 4.6cm、心形高 13.9cm、心形中心在胸骨上方 8.3cm、前伸 16.7cm、
                           //   心形顶端在下巴下方 11.5cm（脸完全露出来）。
                           //   腕距 8.6cm（上一版）→ 拇指尖相距 7.6cm、食指尖 10.4cm，**拇指够不着中线**。
    handTilt: 0.14,        // 手指方向往外倾（tan ≈ 8°）
    // 扇形刻意收得很小：真正的心形两瓣靠的是**指节圆弧 + 卷起的指尖**，
    // 不是把手指摊成一把扇子（摊开就成了「平摊一排」，一眼不是心形）。
    fan: { middle: 2, ring: 8, little: 14 },  // 往小指侧（= 外侧）张开成圆瓣
    // 食指尖**并拢成尖**（≈1.5cm）：心形顶部那个尖就是两根食指并出来的，
    // 顶上的 V 形缺口靠中指/无名指/小指扇开形成的圆瓣去围。
    indexGap: 0.015,       // 两食指尖目标间距（≈1.5cm）
    indexAdductMax: 40,    // 食指内收的**总**上限（度）—— 超过就会把食指转成横着指出去
                           // 28° 时两食指尖还差 1cm（verify-24 的 B 判据要求 ≤6cm，实测 6.08cm）；
                           // 40° 时指尖偏竖直约 24°，仍然朝上，判据也能过。
    thumbAim: 50,          // 拇指往中线方向压到水平线下多少度（对掌）
    thumbFlatten: 0.90,    // 拇指压进掌心平面的比例（0=保持原样，1=完全摊平）
    zBias: 0.007,          // 右手略靠前一点，两颗拇指交叠时不会互穿
    // 拇指**交叠**在心形下尖：两颗拇指尖各自越过中线一点点（互相压过去）。
    thumbCross: 0.006,     // 每颗拇指尖越过中线 0.6cm
    thumbDrop: 0.025,      // 拇指尖落在两腕中点下方 2.5cm（再往下拇指够不着 —— 实测 5.5cm 时两拇指相距 7.6cm）
    thumbForward: 0.018,   // 拇指尖朝镜头方向再前 1.8cm（贴着镜头平面交叠才看得见）
  };
  const HAND_SHAPES = {
    relaxed: { curl: [12, 18, 24, 30], thumb: 15, spread: 4 },
    open: { curl: [0, 0, 0, 0], thumb: 12, spread: 8 },
    fist: { curl: [80, 82, 84, 85], thumb: 65, spread: 0 },
    peace: { curl: [0, 0, 80, 85], thumb: 55, spread: 18 },
    point: { curl: [0, 80, 82, 85], thumb: 55, spread: 0 },
    // 双手大爱心的「半只手」：食指伸直（它是心形中间那道缺口的两条边），
    // 中指/无名指/小指由心形专用管线**向外**扇开并逐级卷起（fanFinger + curl），
    // 每只手的轮廓就是心形的一团圆瓣；
    // 拇指不蜷 —— 蜷起来的拇指只是一根短桩，撑不出心形的下尖。
    //
    // curl 是**每节**的基准角，handShape 会按 [0.65,0.9,0.65] 分配到三节，
    // 所以总和 ≈ curl×2.2：想要总弯 30° 左右，curl 只能给到 14 左右
    // （给 58 会让小指总弯 127°，指尖直接翻到手腕后面去 ✗）。
    heart: { curl: [0, 10, 18, 26], thumb: 0, spread: 0, spreadWeights: { index: 0, middle: 0, ring: 0, little: 0 } },
    // 指尖小爱心（单手）：食指微屈、拇指横过来压住指尖，其余三指收拢。
    //
    // **2026-11-15 页内实测扫描**（out/posa-photo/pose5/scan-gesture/）：
    //   拇指能不能横到食指尖，取决于**食指弯多少** ——
    //   拇指根离食指尖有 6~9cm，拇指本身只有 ~6cm，
    //   食指只弯 57°（curl 26）时拇指尖离食指尖还有 5.4~7.5cm（够不着，画面上就是普通的手指）；
    //   食指弯到 curl 62 时拇指尖离食指尖只剩 **1.93cm**、并压在食指尖**前面** 0.53cm
    //   —— 这才读得出「拇指横过食指尖」的小三角。
    //   thumb 取 40（不是 70）：拇指 opposition 越小，拇指尖越贴近食指尖。
    //   代价：食指比「微屈」更弯（指尖相对竖直偏 68°）—— 这是这套骨架里
    //   「拇指够到食指尖」的必要条件，如实记录，不假装「微屈也能交叉」。
    'finger-heart': { curl: [62, 78, 82, 85], thumb: 40, spread: 6, spreadWeights: { index: 0, middle: 0.2, ring: -0.3, little: -0.5 } },
  };

  function createAdapter(spec) {
    if (!S) throw new Error('POSA_SKELETON 未加载');
    const rig = spec.rig;
    const roles = spec.roles;
    const chains = spec.chains;
    const palmFrames = spec.palmFrames;
    const fingers = spec.fingers || {};
    const support = Object.assign({ handShapes: Object.keys(HAND_SHAPES), expressions: [], floorLock: 'unsupported', seatSupport: 'unsupported' }, spec.support);
    const height = rig.heightUnits;

    const restWorld = rig.evaluate(null);
    const rest = rig.restRotations();

    function need(name, label) {
      if (!name || !rig.has(name)) throw new Error((spec.id || 'adapter') + ' 缺少' + label + '骨骼: ' + name);
      return name;
    }
    Object.keys(roles).forEach((k) => { if (roles[k]) need(roles[k], ' ' + k + ' '); });
    need(roles.hips, 'hips');

    // Measured character basis at rest: +X left, +Y up, +Z forward, right-handed.
    const shoulderL = restWorld.pos.get(chains.left.arm.upper);
    const shoulderR = restWorld.pos.get(chains.right.arm.upper);
    const left = S.vNorm(S.vSub(shoulderL, shoulderR));
    const rawUp = S.vNorm(S.vSub(restWorld.pos.get(roles.head), restWorld.pos.get(roles.hips)));
    let up = S.vNorm(S.vSub(rawUp, S.vMul(left, S.vDot(rawUp, left))));
    const forward = S.vNorm(S.vCross(left, up));
    up = S.vNorm(S.vCross(forward, left));
    const basis = {
      left, up, forward, back: S.vMul(forward, -1),
      upAlignmentErrorDegrees: Math.acos(Math.min(1, Math.abs(S.vDot(rawUp, up)))) * DEG,
    };

    const charToWorld = (v) => [
      left[0] * v[0] + up[0] * v[1] + forward[0] * v[2],
      left[1] * v[0] + up[1] * v[1] + forward[1] * v[2],
      left[2] * v[0] + up[2] * v[1] + forward[2] * v[2],
    ];
    const worldToChar = (v) => [S.vDot(v, left), S.vDot(v, up), S.vDot(v, forward)];

    function chain(side, kind) {
      const c = chains[side] && chains[side][kind];
      if (!c) throw new Error('适配器缺少 ' + side + ' ' + kind + ' 链');
      return c;
    }
    function lengths(side, kind) {
      const c = chain(side, kind);
      const w = restWorld;
      return { l1: S.vDist(w.pos.get(c.upper), w.pos.get(c.upperEnd)), l2: S.vDist(w.pos.get(c.lower), w.pos.get(c.lowerEnd)) };
    }

    function landmark(id, world) {
      const w = world || rig.evaluate(rest);
      const [kind, side] = id.split('.');
      if (kind === 'hand') return w.pos.get(chain(side, 'arm').lowerEnd);
      if (kind === 'elbow') return w.pos.get(chain(side, 'arm').upperEnd);
      if (kind === 'shoulder') return w.pos.get(chain(side, 'arm').upper);
      if (kind === 'knee') return w.pos.get(chain(side, 'leg').lower);
      if (kind === 'ankle' || kind === 'foot') return w.pos.get(chain(side, 'leg').lowerEnd);
      if (kind === 'hip') return w.pos.get(chain(side, 'leg').upper);
      if (kind === 'toe') return w.pos.get(chains[side].leg.toe || chain(side, 'leg').lowerEnd);
      if (kind === 'head') return w.pos.get(roles.head);
      if (kind === 'hips') return w.pos.get(roles.hips);
      if (kind === 'chest') return w.pos.get(roles.chest || roles.spine);
      if (kind === 'neck') return w.pos.get(roles.neck);
      if (kind === 'pelvis') return w.pos.get(roles.hips);
      throw new Error('未知关键点: ' + id);
    }

    function palmFrame(side, world) {
      const f = palmFrames[side];
      const w = world || rig.evaluate(rest);
      const hand = w.pos.get(f.hand), index = w.pos.get(f.index), middle = w.pos.get(f.middle), little = w.pos.get(f.little);
      const raw = S.vCross(S.vSub(little, index), S.vSub(middle, hand));
      const normal = S.vMul(S.vNorm(raw), f.normalSign);
      const fingerDir = S.vNorm(S.vSub(middle, hand));
      const spread = S.vNorm(S.vSub(little, index));
      return {
        normal, fingerDir, spread,
        palmCenter: S.vLerp(hand, middle, 0.5),
        hand, index, middle, little,
        fingerSpread: Math.acos(Math.max(-1, Math.min(1, S.vDot(fingerDir, spread)))) * DEG,
      };
    }

    function applyWorld(rots, bone, R) { const w = rig.evaluate(rots); return rig.premulWorld(rots, w, bone, R); }

    function jointAxis(side, name) {
      const arm = chain(side, 'arm'), leg = chain(side, 'leg');
      const outward = S.vMul(left, side === 'left' ? 1 : -1);
      const along = (from, to) => S.vNorm(S.vSub(restWorld.pos.get(to), restWorld.pos.get(from)));
      let bone, axis, range, landmark;
      if (name === 'arm-flexion' || name === 'arm-abduction') {
        bone = arm.upper;
        // In an arms-out bind pose, sagittal flexion is defined by the current
        // arm direction and the anatomical forward vector.
        axis = name === 'arm-flexion' ? S.vCross(along(arm.upper, arm.upperEnd), forward) : S.vCross(outward, up);
        range = name === 'arm-flexion' ? [-60, 170] : [-45, 160];
      } else if (name === 'shoulder-elevation') {
        bone = roles[side + 'Shoulder'];
        if (!bone) return null;
        landmark = arm.upper;
        axis = S.vCross(along(bone, arm.upper), up);
        range = [-18, 28];
      } else if (name === 'elbow-flexion') {
        bone = arm.lower; range = [0, 150];
        axis = S.vCross(along(arm.upper, arm.upperEnd), forward);
      } else if (name === 'forearm-supination' || name === 'wrist-flexion') {
        const frame = palmFrames[side];
        if (!frame || ![frame.hand, frame.index, frame.middle, frame.little].every(n => rig.has(n))) return null;
        const palm = palmFrame(side, restWorld);
        if (name === 'forearm-supination') {
          bone = arm.lower; range = [-90, 90];
          const limb = along(arm.lower, arm.lowerEnd);
          const thumbSide = S.vSub(palm.index, palm.little);
          axis = S.vMul(limb, S.vDot(S.vCross(limb, thumbSide), palm.normal) > 0 ? -1 : 1);
        } else {
          bone = arm.lowerEnd; range = [-70, 80];
          axis = S.vCross(palm.fingerDir, palm.normal);
        }
      } else {
        if (name === 'hip-flexion' || name === 'hip-abduction') {
          bone = leg.upper;
          axis = S.vCross(S.vMul(up, -1), name === 'hip-flexion' ? forward : outward);
          range = name === 'hip-flexion' ? [-25, 120] : [-30, 45];
        } else if (name === 'knee-flexion') {
          bone = leg.lower; range = [0, 140];
          axis = S.vCross(along(leg.upper, leg.lower), basis.back);
        } else if (name === 'ankle-dorsiflexion') {
          if (!rig.has(leg.toe)) return null;
          bone = leg.lowerEnd; range = [-50, 20];
          axis = S.vCross(along(bone, leg.toe), up);
        }
      }
      if (!bone || S.vLen(axis) < 1e-5) return null;
      const calibratedRange = spec.jointRanges?.[name];
      return { bone, landmark, range: calibratedRange ? calibratedRange.slice() : range,
        axis: S.qRotate(S.qConj(restWorld.quat.get(bone)), S.vNorm(axis)) };
    }

    function aimChain(side, kind, rots, targetPoint, poleDirWorld) {
      const c = chain(side, kind);
      const { l1, l2 } = lengths(side, kind);
      const w0 = rig.evaluate(rots);
      const rootPos = w0.pos.get(c.upper);
      const plan = S.twoBoneTarget(rootPos, targetPoint, l1, l2, poleDirWorld);
      let r = rig.aim(rots, c.upper, c.upperEnd, S.vSub(plan.midPos, rootPos));
      const w1 = rig.evaluate(r.rots);
      const midNow = w1.pos.get(c.lower);
      r = rig.aim(r.rots, c.lower, c.lowerEnd, S.vSub(targetPoint, midNow));
      const w2 = rig.evaluate(r.rots);
      const achieved = w2.pos.get(c.lowerEnd);
      return {
        rots: r.rots,
        error: S.vDist(achieved, targetPoint),
        reachable: plan.reachable,
        distance: plan.distance,
        maxReach: plan.maxReach,
        shortfall: plan.shortfall,
        achievedPoint: achieved,
        midPoint: midNow,
        aimErrorDegrees: r.errorDegrees,
      };
    }

    // 「掌心朝向某个方向」→ 该手实际需要的法线目标。
    //
    // palmFrame 的法线带 normalSign 修正（左手 +1、右手 -1），
    // 所以左右手的 palm.normal 在同一姿势下**方向相反**。
    // 直接把同一个世界向量传给 setPalmNormal，右手就会被拧到反方向：
    // 「双手大爱心」要求两只手心都朝观众，结果右手掌心朝了身体
    // （实测左手法线 +z 0.998、右手 -z 0.998，画面上右手只见手背）。
    //
    // 这里按 normalSign 换算，调用方只说「掌心朝哪」，不用记左右差异。
    function palmFacing(side, world, dirWorld) {
      const sign = (palmFrames[side] && palmFrames[side].normalSign) || 1;
      return S.vMul(S.vNorm(dirWorld), sign);
    }

    // Same three measured points as the calibrated legacy palm correction, but rig-agnostic.
    //
    // **目标法线的语义**：desiredWorldNormal 与 palmFrame().normal 同一口径
    // （palmFrame 的法线带 normalSign：左手 +1、右手 -1）。
    // 调用方要「掌心朝观众」时，传的必须是**该手 palmFrame 口径下的**方向，
    // 不是世界方向 —— 否则右手会被拧到反方向。
    //
    // flipAxis：可选的**翻转轴**。qFromUnitVectors 给的是最小旋转，
    // 180° 翻转时轴不唯一，右手会被挑到把整条手臂甩向侧面的轴上
    // （实测右手被拧成 72.7° 侧向）。指定轴后手只做原地翻面。
    function setPalmNormal(side, rots, desiredWorldNormal, flipAxis) {
      const before = palmFrame(side, rig.evaluate(rots));
      const desired = S.vNorm(desiredWorldNormal);
      let R;
      if (flipAxis && S.vDot(before.normal, desired) < -0.999) {
        const axis = S.vNorm(flipAxis);
        R = S.qAxisAngle(axis, Math.PI);
      } else {
        R = S.qFromUnitVectors(before.normal, desired);
      }
      const next = applyWorld(rots, palmFrames[side].hand, R);
      const after = palmFrame(side, rig.evaluate(next));
      const error = Math.acos(Math.max(-1, Math.min(1, S.vDot(after.normal, desired)))) * DEG;
      return { rots: next, errorDegrees: error, wristRotationDegrees: S.qAngle(S.qIdentity(), R) * DEG };
    }

    // **真的人体协同翻掌**。
    //
    // 旧路径 setPalmNormal 把整个角度（约 160°）**全部施加在手骨上**：
    // 掌心方向读数好看（0° 误差），但袖口和手腕明显变形 —— 画面上一只手像被拧断。
    //
    // 人体实际怎么翻掌：
    //   1. **前臂自旋**（supination / pronation）承担大部分角度 —— 绕前臂自身轴转，肘和肩完全不动；
    //   2. **腕关节**补一点余量（掌屈/背伸 + 尺偏/桡偏）；
    //   3. 只有前臂+腕仍不够时，才动手指根骨。
    //
    // 每一段的分配都回报给调用方：AI 要能看见「哪些关节参与了、各转了多少」，
    // 才能判断姿势自不自然（方向达标 ≠ 姿态自然）。
    //
    // opts.allowedParts：AI 计划里授权参与的部位（arm.* / hand.*）。
    // 没授权前臂时，前臂自旋量会被压到 0，角度改由腕部承担（并如实回报没做到）。
    //
    // opts.allow：更细的授权（由执行器按 **AI 声明的 allowedParts / preserveParts** 算好）：
    //   forearm=false → 不许前臂自旋；hand=false → 不许动腕/手骨。
    // 两者同时给时以 allow 为准。
    function setPalmNormalCoordinated(side, rots, desiredWorldNormal, opts) {
      const options = opts || {};
      const arm = chain(side, 'arm');
      // **目标法线按这只手自己的语义换算**：
      // palmFrame.normal 带 normalSign（左手 +1、右手 -1），
      // 所以左右手「掌心朝观众」对应的 palm.normal 方向是相反的。
      // 调用方给的是**世界方向**（观众方向），这里换算成 palmFrame 口径。
      const sign = (palmFrames[side] && palmFrames[side].normalSign) || 1;
      const desired = S.vMul(S.vNorm(desiredWorldNormal), sign);
      const allowed = Array.isArray(options.allowedParts) ? options.allowedParts : null;
      const allow = options.allow || null;
      const armAllowed = allow ? allow.forearm !== false : (!allowed || allowed.includes('arm.' + side));
      const handAllowed = allow ? allow.hand !== false : (!allowed || allowed.includes('hand.' + side));
      const before = palmFrame(side, rig.evaluate(rots));
      const beforeNormal = before.normal;
      const startErr = Math.acos(Math.max(-1, Math.min(1, S.vDot(beforeNormal, desired)))) * DEG;
      const startElbow = elbowWorldPos(arm, rots);
      const startWrist = wristWorldPos(arm, rots);

      let out = rots;
      const allocation = { forearmSupinationDegrees: 0, wristFlexionDegrees: 0, handBoneDegrees: 0 };

      // ---- 1) 前臂自旋：绕前臂自身轴，把掌心法线转到目标 ----
      // 绕前臂轴转只能改「垂直于该轴」的分量；先量出能转多少。
      if (armAllowed) {
        const world = rig.evaluate(out);
        const elbow = world.pos.get(arm.lower), wrist = world.pos.get(arm.lowerEnd);
        if (elbow && wrist) {
          const axis = S.vNorm(S.vSub(wrist, elbow));
          const n = beforeNormal, t = desired;
          const np = S.vSub(n, S.vMul(axis, S.vDot(n, axis)));
          const tp = S.vSub(t, S.vMul(axis, S.vDot(t, axis)));
          if (S.vLen(np) > 1e-3 && S.vLen(tp) > 1e-3) {
            const ang = Math.atan2(S.vDot(axis, S.vCross(np, tp)), S.vDot(np, tp));
            if (Number.isFinite(ang)) {
              const deg = ang * DEG;
              // 前臂自旋的解剖范围约 ±90°；超出就把余量留给腕部。
              const used = Math.max(-90, Math.min(90, deg));
              allocation.forearmSupinationDegrees = r4local(used);
              out = applyWorld(out, arm.lower, S.qAxisAngle(axis, used * RAD));
            }
          }
        }
      }

      // ---- 2) 腕关节补余量 ----
      const afterForearm = palmFrame(side, rig.evaluate(out));
      if (handAllowed) {
        const errNow = Math.acos(Math.max(-1, Math.min(1, S.vDot(afterForearm.normal, desired)))) * DEG;
        if (errNow > 0.5) {
          const wristBone = arm.lowerEnd;
          // 腕的屈伸轴：掌心法线 × 手指方向（横跨掌面、垂直于指头的那根轴）。
          // 绕它转 = 掌屈/背伸：掌心法线与手指方向**一起**在（法线, 手指）平面里转。
          const axis = S.vNorm(S.vCross(afterForearm.normal, afterForearm.fingerDir));
          if (axis.every((x) => Number.isFinite(x)) && S.vLen(axis) > 1e-5) {
            // **转多少度**：要绕 axis 把**掌心法线**转到目标方向，
            // 角度 = 从法线到目标、绕 axis 的有符号夹角。
            //
            // 旧实现算的是「手指方向 → 目标在掌心平面内的投影」的夹角，
            // 却拿 axis（= 法线 × 手指方向）当参考轴：
            // 那两个向量都**垂直于法线**，叉乘后必然平行于法线，
            // 于是 dot(axis, cross(d, want)) **恒等于 0** → atan2 只可能给出 0 或 ±180°，
            // 真正需要腕部出力时就被钳到 ±70°，而且**朝错方向拧**。
            //
            // 实测（2026-11-15，mixamo 水手制服，掌心朝上/朝镜头）：
            //   左掌初始朝上 —— 前臂自旋已经把误差压到 2.4°，
            //   却被这个假角度拧了 +70°，误差反而涨到 141.83°；
            //   右手多数情况没事，是因为它常常前臂自旋就到位、**根本走不到这一步**。
            // 这也是「左手永远差 92–142°、右手 0°」的真正来源：
            // 不是左右轴没镜像，而是**这一步的角度算错了**。
            //
            // 改成世界向量自洽的算法后，左右手自动一致（没有手写 ± 号）。
            const ang = Math.atan2(
              S.vDot(axis, S.vCross(afterForearm.normal, desired)),
              S.vDot(afterForearm.normal, desired)
            ) * DEG;
            const used = Math.max(-70, Math.min(70, ang));
            if (Number.isFinite(used) && Math.abs(used) > 0.2) {
              allocation.wristFlexionDegrees = r4local(used);
              out = applyWorld(out, wristBone, S.qAxisAngle(axis, used * RAD));
            }
          }
        }
      }

      // ---- 3) 还差一点才动手指根骨（最小干预） ----
      const afterWrist = palmFrame(side, rig.evaluate(out));
      const errBeforeHand = Math.acos(Math.max(-1, Math.min(1, S.vDot(afterWrist.normal, desired)))) * DEG;
      // **手骨最多承担 90°**：超过这个量，方向虽然能凑到，
      // 但画面上就是手腕被拧断（实测：只允许手时手骨承担 165.9°，姿态明显变形）。
      // 宁可如实报「没做到」，也不要给一个方向达标、形态崩坏的姿势。
      const HAND_BONE_MAX_DEG = 90;
      let handClamped = false;
      if (handAllowed && errBeforeHand > 0.5) {
        const R = S.qFromUnitVectors(afterWrist.normal, desired);
        const deg = S.qAngle(S.qIdentity(), R) * DEG;
        if (deg <= HAND_BONE_MAX_DEG) {
          allocation.handBoneDegrees = r4local(deg);
          out = applyWorld(out, palmFrames[side].hand, R);
        } else {
          // 超出上限：转满上限，然后**如实回报**没做到。
          const axis = S.vNorm(S.vCross(afterWrist.normal, afterWrist.fingerDir));
          if (axis.every((x) => Number.isFinite(x)) && S.vLen(axis) > 1e-5) {
            const dir = S.vDot(S.vCross(axis, S.vSub(afterWrist.fingerDir, afterWrist.normal)), desired) >= 0 ? 1 : -1;
            allocation.handBoneDegrees = r4local(HAND_BONE_MAX_DEG);
            out = applyWorld(out, palmFrames[side].hand, S.qAxisAngle(axis, dir * HAND_BONE_MAX_DEG * RAD));
          }
          handClamped = true;
        }
      }

      const after = palmFrame(side, rig.evaluate(out));
      const error = Math.acos(Math.max(-1, Math.min(1, S.vDot(after.normal, desired)))) * DEG;
      // 没做到的原因要说清楚：哪一侧、还差多少度、卡在哪根骨。
      const blocked = handClamped && error > 20
        ? { side, reason: 'hand-bone-range-exceeded', residualErrorDegrees: r4local(error),
            note: '手腕与前臂的可动范围不足以把掌心转到目标方向；手骨单段最多承担 90°，再多就是拧断手腕。' }
        : null;
      const endElbow = elbowWorldPos(arm, out);
      const endWrist = wristWorldPos(arm, out);
      // 肘部漂移（厘米）：前臂自旋不该把肘挪走，肘动得多说明姿势不自然。
      const elbowDriftCm = endElbow && startElbow ? S.vDist(endElbow, startElbow) * height * 100 : null;
      const wristDriftCm = endWrist && startWrist ? S.vDist(endWrist, startWrist) * height * 100 : null;
      return {
        rots: out,
        errorDegrees: error,
        startErrorDegrees: startErr,
        allocation,
        // 哪些环节**没有授权**（AI 没让这些部位参与）—— 回执要如实说。
        notAuthorized: { forearm: !armAllowed, wrist: !handAllowed, hand: !handAllowed },
        participatingJoints: {
          forearm: allocation.forearmSupinationDegrees !== 0 ? arm.lower : null,
          wrist: allocation.wristFlexionDegrees !== 0 ? arm.lowerEnd : null,
          hand: allocation.handBoneDegrees !== 0 ? palmFrames[side].hand : null,
        },
        elbowDriftCm: elbowDriftCm === null ? null : r4local(elbowDriftCm),
        wristDriftCm: wristDriftCm === null ? null : r4local(wristDriftCm),
        blocked,
      };
    }

    // 本文件没有 r4（那是执行器的辅助函数），这里给协同翻掌用一个小工具。
    const r4local = (v) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(4)) : null);
    function elbowWorldPos(arm, rots) {
      const w = rig.evaluate(rots);
      return w.pos.get(arm.lower) || null;
    }
    function wristWorldPos(arm, rots) {
      const w = rig.evaluate(rots);
      return w.pos.get(arm.lowerEnd) || null;
    }

    function worldSurface(world, bone, surface) {
      const q = world.quat.get(bone), origin = world.pos.get(bone);
      if (!q || !origin || !surface?.offset || !surface?.normal) return null;
      const referenceNormal=S.qRotate(q,surface.normal);
      const patch=surface.patch;
      if(surface.skin&&patch?.bary&&surface.skin.every(vertex=>vertex.length&&vertex.every(influence=>world.pos.has(influence.bone)))){
        const vertices=surface.skin.map(vertex=>vertex.reduce((point,{bone,offset,weight})=>
          S.vAdd(point,S.vMul(S.vAdd(world.pos.get(bone),S.qRotate(world.quat.get(bone),S.vMul(offset,height))),weight)),[0,0,0]));
        const point=vertices.reduce((sum,vertex,i)=>S.vAdd(sum,S.vMul(vertex,patch.bary[i])),[0,0,0]);
        const normal=S.vNorm(S.vCross(S.vSub(vertices[1],vertices[0]),S.vSub(vertices[2],vertices[0])));
        if(S.vLen(normal)>.5)return {point,normal:S.vDot(normal,referenceNormal)<0?S.vMul(normal,-1):normal,source:'skinned-mesh'};
      }
      return {
        point: S.vAdd(origin, S.qRotate(q, S.vMul(surface.offset, height))),
        normal: S.vNorm(referenceNormal),
        source: 'skinned-mesh',
      };
    }

    function fingerTip(side, finger, world) {
      const segments = (fingers[side]?.[finger] || []).filter(bone => rig.has(bone));
      if (segments.length < 3) return null;
      const bone = segments.at(-1), previous = segments.at(-2);
      const origin = world.pos.get(bone);
      const end = rig.childrenOf(bone).find(child => /(?:end|tip)$/i.test(child || '') && world.pos.has(child));
      if (end && S.vDist(world.pos.get(end), origin) > 1e-6) {
        const point = world.pos.get(end);
        return { bone, point, normal: S.vNorm(S.vSub(point, origin)), source: 'terminal-bone' };
      }
      const delta = S.vSub(restWorld.pos.get(bone), restWorld.pos.get(previous));
      const localDirection = S.qRotate(S.qConj(restWorld.quat.get(bone)), S.vNorm(delta));
      const normal = S.vNorm(S.qRotate(world.quat.get(bone), localDirection));
      const point = S.vAdd(origin, S.vMul(normal, S.vLen(delta) * 0.75));
      return { bone, point, normal, source: 'bone-declared-estimate' };
    }

    function contactEffector(side, landmark, rots, surface) {
      const world = rots ? rig.evaluate(rots) : restWorld;
      const bone = chain(side, 'arm').lowerEnd;
      const wrist = world.pos.get(bone);
      if (!wrist) return null;
      if (surface) {
        const sample = worldSurface(world, surface.bone || bone, surface);
        if (sample) return { ...sample, bone, wrist };
      }
      if (landmark === 'palm') {
        const frame = palmFrames[side];
        if (!frame || ![frame.hand, frame.index, frame.middle, frame.little].every(name => world.pos.has(name))) return null;
        const palm = palmFrame(side, world);
        return { bone, wrist, point: S.vLerp(wrist, palm.middle, 0.65), normal: palm.normal, source: 'bone-declared-estimate' };
      }
      if (landmark === 'index-tip') {
        const tip = fingerTip(side, 'index', world);
        return tip ? { ...tip, wrist } : null;
      }
      if (landmark === 'fingertips') {
        const tips = FINGER_ORDER.slice(1).map(finger => fingerTip(side, finger, world));
        if (tips.some(tip => !tip)) return null;
        const mean = key => S.vMul(tips.reduce((sum, tip) => S.vAdd(sum, tip[key]), [0, 0, 0]), 1 / tips.length);
        const source = tips.every(tip => tip.source === 'terminal-bone') ? 'terminal-bone' : 'bone-declared-estimate';
        return { bone, wrist, point: mean('point'), normal: S.vNorm(mean('normal')), source };
      }
      return null;
    }

    // 手指外展（张合）：绕 MCP 的外展轴旋转。
    // 方向以「食指往外」为正，中指/无名指/小指按权重决定往哪边（负值 = 另一侧）。
    // **权重是手型的一部分**：大爱心的食指不能外张（它是心形的尖），
    // 所以 heart 的 index 权重是 0，扇形交给中指/无名指/小指。
    function spreadFingers(side, rots, degrees, weights) {
      const map = fingers[side];
      if (!map) return rots;
      const w = weights || { index: 1, middle: 0.25, ring: -0.35, little: -1 };
      const world = rig.evaluate(rots);
      const palm = palmFrame(side, world);
      if (!palm) return rots;
      const midBase = (map.middle && map.middle[0]) ? world.pos.get(map.middle[0]) : null;
      const indexBones = map.index || [];
      const indexBase = indexBones.length ? world.pos.get(indexBones[0]) : null;
      const indexTip = indexBones.length ? fingerTip(side, 'index', world) : null;
      if (!midBase || !indexBase || !indexTip) return rots;
      const dir = S.vNorm(S.vSub(indexTip.point, indexBase));
      const flexAxis = S.vNorm(S.vCross(dir, palm.normal));
      const abdAxis = S.vNorm(S.vCross(flexAxis, dir));
      // 外展轴算不出来时（退化/NaN）**直接跳过张合**，
      // 绝不能把 NaN 写进骨骼 —— 那会让整条姿势变成 non-finite-transform。
      if (!abdAxis.every((v) => Number.isFinite(v)) || !dir.every((v) => Number.isFinite(v))
          || !palm.normal.every((v) => Number.isFinite(v)) || S.vLen(abdAxis) < 1e-6) return rots;
      const away = S.vSub(indexTip.point, midBase);
      const velocity = S.vCross(abdAxis, S.vSub(indexTip.point, indexBase));
      const sign = S.vDot(velocity, away) >= 0 ? 1 : -1;
      let out = rots;
      for (const finger of ['index', 'middle', 'ring', 'little']) {
        const weight = w[finger];
        if (!weight) continue;
        const bones = map[finger] || [];
        if (!bones.length) continue;
        out = applyWorld(out, bones[0], S.qAxisAngle(abdAxis, sign * weight * degrees * RAD));
      }
      return out;
    }

    function handShape(side, rots, shapeId) {
      const shape = HAND_SHAPES[shapeId];
      if (!shape) throw new Error('未知手型: ' + shapeId);
      const map = fingers[side];
      if (!map) throw new Error('适配器缺少 ' + side + ' 手指映射');
      let out = rots;
      const write = (bone, degrees) => {
        if (!bone || degrees === 0) return;
        if (!rig.has(bone)) return;
        const w = rig.evaluate(out);
        const palm = palmFrame(side, w);
        const bonePos = w.pos.get(bone);
        const childName = rig.childrenOf(bone).find((n) => n && w.pos.has(n));
        if (!childName) return;
        const dir = S.vNorm(S.vSub(w.pos.get(childName), bonePos));
        const axis = S.vNorm(S.vCross(dir, palm.normal));
        // 轴算不出来（退化/NaN）就跳过这根骨：
        // 旧实现只判 S.vLen(axis) < 1e-4，而 NaN 比较恒为 false →
        // NaN 四元数被写进骨骼，整条姿势变成 non-finite-transform（实测 2026-11-15 心形手势）。
        if (!dir.every((v) => Number.isFinite(v)) || !axis.every((v) => Number.isFinite(v))) return;
        if (S.vLen(axis) < 1e-4) return;
        out = applyWorld(out, bone, S.qAxisAngle(axis, Math.sign(degrees) * degrees * RAD));
      };
      FINGER_ORDER.slice(1).forEach((finger, i) => {
        const bones = map[finger] || [];
        const per = shape.curl[i];
        bones.forEach((bone, seg) => {
          const base = [90, 105, 75][Math.min(seg, 2)];
          const scale = per >= 70 ? [1.05, 1.2, 0.8][Math.min(seg, 2)] : [0.65, 0.9, 0.65][Math.min(seg, 2)];
          write(bone, per === 0 ? 0 : Math.min(base, per * scale));
        });
      });
      (map.thumb || []).forEach((bone, seg) => write(bone, shape.thumb * (seg === 0 ? 0.65 : 0.75)));
      // 手指张合：旧实现把 shape.spread 写在表里却**从来没用过** ——
      // 所以「双手大爱心」的扇形根本张不开，出来的是两只并排的手。
      // 这里按解剖补上：绕「外展轴」把每根手指往外掰，方向由几何决定
      // （远离中指），左右手自动镜像。
      if (shape.spread) out = spreadFingers(side, out, shape.spread, shape.spreadWeights);
      return out;
    }

    // ---- 心形手势专用：手掌坐标系求解 + 扇形 + 拇指 -----------------------
    //
    // 为什么以前不像心形（实测，CP-0003）：
    //   通用手势求解器只解「手腕到哪」，**不解手朝哪** —— 手掌的法线与
    //   手指方向完全由骨架 rest 姿势 + IK 决定。实测左手掌心法线 +z
    //   （已朝观众）但手指方向是 +x（朝侧平摊），右手掌心法线 -z（手背朝观众）。
    //   两只手再靠近，指尖间距再小，画面上也不是心形。
    //
    // 所以这里把「掌心法线 + 手指方向」当**显式约束**解出来：
    //   1) 前臂自旋（解剖上的 supination）→ 掌心朝观众，腕点不动；
    //   2) 腕关节定向 → 手指朝上（绕掌心法线 = 腕的屈伸轴，解剖上真实）；
    //   3) 扇形 → 中指/无名指/小指向外张开成两团圆瓣；
    //   4) 食指落到中线旁、拇指在下方交叠成心尖（都是自适应求解）。
    //
    // 四元数：旋转矩阵的三列向量 (c1,c2,c3)（列向量即基向量）。
    function qFromBasis(c1, c2, c3) {
      return S.qNorm([
        c2[2] - c3[1],
        c3[0] - c1[2],
        c1[1] - c2[0],
        1 + c1[0] + c2[1] + c3[2],
      ]);
    }

    // 这只手**真实掌心**的法线方向（世界坐标）。
    //
    // raw 法线 = cross(little−index, middle−hand) 只描述「小指侧×中指方向」，
    // 它不等于掌心 —— 掌心在**拇指的反侧**，而左右手的拇指相对位置是镜像的。
    // 实测（用拇指侧点积判定）：
    //   左手 → 掌心 = −raw ；右手 → 掌心 = +raw。
    //
    // 过去用 normalSign（左+1/右−1）去猜，等于把「记账符号」当「几何事实」，
    // 结果心形的左手被解成手背朝观众（画面上确实如此）。
    // 这里直接用几何判定：拇指在 raw 的哪一侧，掌心就在反侧。
    function palmFacingDir(side, rots) {
      const world = rig.evaluate(rots);
      const palm = palmFrame(side, world);
      if (!palm) return S.vNorm(forward);
      const thumbBone = (fingers[side] || {}).thumb && fingers[side].thumb[0];
      const indexBone = (fingers[side] || {}).index && fingers[side].index[0];
      const thumb = thumbBone ? world.pos.get(thumbBone) : null;
      const index = indexBone ? world.pos.get(indexBone) : null;
      const raw = S.vNorm(S.vCross(palm.spread, palm.fingerDir));
      if (!thumb || !index) return raw;
      const thumbVec = S.vSub(thumb, index);
      // 点积 > 0 → 拇指在 raw 这一侧 → 掌心在反侧
      return S.vDot(raw, thumbVec) > 0 ? S.vMul(raw, -1) : raw;
    }

    // 把手掌坐标系（掌心法线 + 手指方向）同时对准目标姿态。
    //
    // **左右手口径必须一致**：palmFrame().normal 带 normalSign（左手 +1、右手 -1），
    // 所以左右手在同一姿势下的 palm.normal 是**相反**的。
    // 如果拿「左手口径的源法线」去对「世界目标法线」，右手会差整整 180°，
    // 解出来的旋转把手掌翻到背面 —— 画面上就是「手背朝观众」，
    // 而数据上（法线点积）却看着是对的（实测：右手语义法线 −z，画面却是手背）。
    //
    // 这里把源法线**反解回 raw 语义**（去掉 normalSign），
    // 再用「raw 语义 → 目标」构造旋转，两只手口径统一。
    function orientHandFrame(side, rots, targetNormal, targetFingerDir, sourceNormal) {
      const frame = palmFrames[side];
      if (!frame) return rots;
      const before = palmFrame(side, rig.evaluate(rots));
      if (!before) return rots;
      // 源法线用**真实掌心法线**（拇指侧几何判定，见 palmFacingDir）。
      // 用 raw 或用 normalSign 语义都会让左右手差 180° —— 手被翻到背面。
      const n0 = sourceNormal || palmFacingDir(side, rots);
      const f0 = before.fingerDir;
      const n1 = S.vNorm(targetNormal), f1 = S.vNorm(targetFingerDir);
      const finite = (v) => v && v.every((x) => Number.isFinite(x));
      if (!finite(n0) || !finite(f0) || !finite(n1) || !finite(f1)) return rots;
      // 正交化：法线与手指方向必须互相垂直，否则基向量不构成正交系。
      const ortho = (n, f) => {
        const p = S.vSub(f, S.vMul(n, S.vDot(f, n)));
        return S.vLen(p) < 1e-6 ? null : S.vNorm(p);
      };
      const f0o = ortho(n0, f0), f1o = ortho(n1, f1);
      if (!f0o || !f1o) return rots;
      // **用两次向量对齐，不用基变换相乘**。
      // 基变换 (n, f, n×f) 的手性在左右手之间是相反的（右手的 raw 法线在静止姿态朝下，
      // cross(n,f) 的符号与左手相反），相乘得到的是**镜像**而不是旋转 ——
      // 手会被翻到背面（画面上手背朝观众）。
      // 「先把法线转到位，再绕法线把手指方向转到目标」是纯旋转，天然没有手性问题。
      const Rn = S.qFromUnitVectors(n0, n1);
      if (!Rn.every((x) => Number.isFinite(x))) return rots;
      // 转到法线对齐后，手指方向在新法线平面内的投影
      const fAfter = S.vNorm(S.vSub(S.qRotate(Rn, f0o), S.vMul(n1, S.vDot(S.qRotate(Rn, f0o), n1))));
      if (!fAfter.every((x) => Number.isFinite(x))) return rots;
      const axisN = n1;
      const cosA = Math.max(-1, Math.min(1, S.vDot(fAfter, f1o)));
      const sinA = S.vDot(axisN, S.vCross(fAfter, f1o));
      const Rf = S.qAxisAngle(axisN, Math.atan2(sinA, cosA));
      if (!Rf.every((x) => Number.isFinite(x))) return rots;
      const R = S.qMul(Rf, Rn);
      if (!R.every((x) => Number.isFinite(x))) return rots;
      return applyWorld(rots, frame.hand, R);
    }

    // 前臂自旋（解剖上的 supination）：绕**前臂自身轴**转前臂骨。
    // 只改掌心朝向、腕点不动 —— 真人比大爱心靠的就是这个动作。
    // （整只手绕手掌轴翻 180° 会把手指方向也一起翻掉，正是以前不像心形的原因。）
    function supinateForearm(side, rots, targetNormal) {
      const arm = chain(side, 'arm');
      const world = rig.evaluate(rots);
      const elbow = world.pos.get(arm.lower), wrist = world.pos.get(arm.lowerEnd);
      if (!elbow || !wrist) return rots;
      const axis = S.vNorm(S.vSub(wrist, elbow));
      const palm = palmFrame(side, world);
      const frame = palmFrames[side];
      if (!palm || !axis.every((x) => Number.isFinite(x))) return rots;
      // 源法线用**真实掌心法线**（拇指侧几何判定），与 orientHandFrame 同一口径。
      const n = palmFacingDir(side, rots), t = S.vNorm(targetNormal);
      // 只看垂直于前臂轴的分量（绕轴转只改这部分）
      const np = S.vSub(n, S.vMul(axis, S.vDot(n, axis)));
      const tp = S.vSub(t, S.vMul(axis, S.vDot(t, axis)));
      if (S.vLen(np) < 1e-3 || S.vLen(tp) < 1e-3) return rots;
      const ang = Math.atan2(S.vDot(axis, S.vCross(np, tp)), S.vDot(np, tp));
      if (!Number.isFinite(ang) || Math.abs(ang) < 1e-3) return rots;
      return applyWorld(rots, arm.lower, S.qAxisAngle(axis, ang));
    }

    // 手指在**掌心平面内**转（MCP 骨绕掌心法线）。正角度 = 往小指侧张。
    // 方向不写死：用实测的「食指根→小指根」向量定符号，左右手自动镜像。
    function fanFinger(side, rots, finger, degrees) {
      const bones = (fingers[side] || {})[finger];
      if (!bones || !bones.length || !degrees) return rots;
      const base = bones[0];
      if (!rig.has(base)) return rots;
      const world = rig.evaluate(rots);
      const palm = palmFrame(side, world);
      const tip = fingerTip(side, finger, world);
      const mcp = world.pos.get(base);
      if (!palm || !tip || !mcp) return rots;
      // 轴用**真实掌心法线**（与 orientHandFrame 同一口径）：
      // 左右手的手掌朝向不同，用错口径会让右手的散开方向反过来。
      const axis = palmFacingDir(side, rots);
      const dir = S.vNorm(S.vSub(tip.point, mcp));
      if (!axis.every((x) => Number.isFinite(x)) || !dir.every((x) => Number.isFinite(x))) return rots;
      // 符号：转完之后指尖要**远离中指**（解剖上的「往小指侧张」）。
      // 不能用 palm.spread 直接定符号：左右手的食指根→小指根向量是镜像的，
      // 而轴现在统一成掌心法线（两侧同向），沿用旧符号会让一只手散开、另一只手拧回去。
      // 判法：把当前指尖绕轴转 degrees 后，看它离中指更远还是更近。
      const midBone = (fingers[side] || {}).middle && fingers[side].middle[0];
      const midPos = midBone ? world.pos.get(midBone) : null;
      if (!midPos) return rots;
      const awayNow = S.vDot(dir, S.vNorm(S.vSub(tip.point, midPos)));
      const probe = S.qRotate(S.qAxisAngle(axis, degrees * RAD), dir);
      const probeTip = S.vAdd(mcp, S.vMul(probe, S.vLen(S.vSub(tip.point, mcp))));
      const awayAfter = S.vDot(probe, S.vNorm(S.vSub(probeTip, midPos)));
      const sgn = awayAfter >= awayNow ? 1 : -1;
      return applyWorld(rots, base, S.qAxisAngle(axis, sgn * degrees * RAD));
    }

    // 自适应：把某根手指的指尖挪到目标横坐标（画面中线两侧）。
    // 量一次实际偏差 → 按比例反算角度 → 最多 8 轮（只转这根手指，不动整只手）。
    //
    // maxDeg：**总**旋转上限（度）。心形的两根食指要「并拢成尖」，
    // 但如果手腕分得太开，单纯让指尖的横坐标对上就会把食指转到**横着**指出去
    // （实测：腕距 8.6cm 时需要 92° 的掌心平面内旋转 → 食指不再朝上，心形没了）。
    // 所以这里给一个解剖上合理的上限，超了就停（宁可心形小一点，也不要手指横飞）。
    function solveFingerX(side, rots, bone, finger, targetX, maxDeg) {
      const limit = Number.isFinite(maxDeg) ? Math.abs(maxDeg) : 30;
      const tipAt = (r) => { const t = fingerTip(side, finger, rig.evaluate(r)); return t ? t.point : null; };
      const turn = (r, deg) => {
        const palm = palmFrame(side, rig.evaluate(r));
        if (!palm) return r;
        const axis = S.vNorm(palm.normal);
        if (!axis.every((x) => Number.isFinite(x))) return r;
        return applyWorld(r, bone, S.qAxisAngle(axis, deg * RAD));
      };
      let cur = rots;
      let used = 0;
      for (let i = 0; i < 8; i++) {
        const p = tipAt(cur);
        if (!p) return cur;
        const err = targetX - p[0];
        if (Math.abs(err) < 0.0015) return cur;   // 0.0015 模型单位 ≈ 0.25cm
        const p2 = tipAt(turn(cur, 2));
        if (!p2) return cur;
        const slope = (p2[0] - p[0]) / 2;         // 每 1° 带来的横坐标变化
        if (!Number.isFinite(slope) || Math.abs(slope) < 1e-4) return cur;
        let deg = err / slope;
        if (!Number.isFinite(deg)) return cur;
        deg = Math.max(-15, Math.min(15, deg));   // 单步不超过 15°
        if (used + deg > limit) deg = limit - used;
        if (used + deg < -limit) deg = -limit - used;
        if (Math.abs(deg) < 1e-6) return cur;
        used += deg;
        cur = turn(cur, deg);
      }
      return cur;
    }

    // 自适应：把**拇指尖**挪到目标点（**位置**求解，不是角度）。
    //
    // 为什么需要它（实测 2026-11-15，五个重点姿势专项）：
    //   · 双手大爱心：两颗拇指必须在下方中线**交叠**。只给方向（aimThumb）时，
    //     拇指尖停在离中线 2cm 以外的地方，画面上根本没有交叠、更没有心形下尖。
    //   · 指尖小爱心：拇指尖必须**横过食指尖**。拇指根离食指尖有 4~6cm，
    //     靠 opposition 角度根本够不着 —— 画面上就是「一根手指指着，拇指压在根部」。
    //
    // 拇指的自由度有两个：拇指根绕掌心法线转（**对掌**方向）、
    // 拇指第二三节绕自身屈伸轴转（**伸展**）。这里用**两维数值搜索**找最近的组合：
    // 先粗扫（15° 步长）再在最优解附近细扫（5° 步长）。
    // 拇指够不到就是够不到 —— 返回的是**实测**最接近的姿态，误差由调用方如实汇报。
    function solveThumbTo(side, rots, target) {
      const bones = (fingers[side] || {}).thumb;
      if (!bones || bones.length < 2 || !target) return { rots: rots, error: null };
      const base = bones[0];
      if (!rig.has(base) || !rig.has(bones[1])) return { rots: rots, error: null };
      const tipOf = (r) => { const t = fingerTip(side, 'thumb', rig.evaluate(r)); return t ? t.point : null; };
      const axis = palmFacingDir(side, rots);
      if (!axis || !axis.every((x) => Number.isFinite(x))) return { rots: rots, error: null };
      const sweep = (start, aRange, aStep, cRange, cStep) => {
        let best = null;
        for (let a = aRange[0]; a <= aRange[1] + 1e-9; a += aStep) {
          const r1 = applyWorld(start, base, S.qAxisAngle(axis, a * RAD));
          const w1 = rig.evaluate(r1);
          const p1 = w1.pos.get(base), p2 = w1.pos.get(bones[1]);
          if (!p1 || !p2) continue;
          const dir = S.vNorm(S.vSub(p2, p1));
          // 拇指的屈伸轴：在掌心平面内、垂直于拇指方向
          const flex = S.vNorm(S.vCross(dir, axis));
          if (!flex.every((x) => Number.isFinite(x))) continue;
          for (let c = cRange[0]; c <= cRange[1] + 1e-9; c += cStep) {
            const r2 = Math.abs(c) < 1e-9 ? r1 : applyWorld(r1, bones[1], S.qAxisAngle(flex, c * RAD));
            const t = tipOf(r2);
            if (!t) continue;
            const d = S.vDist(t, target);
            if (!best || d < best.d) best = { rots: r2, d: d, a: a, c: c };
          }
        }
        return best;
      };
      const coarse = sweep(rots, [-120, 120], 15, [-80, 80], 15);
      if (!coarse) return { rots: rots, error: null };
      const fine = sweep(
        coarse.rots,
        [coarse.a - 14, coarse.a + 14], 7,
        [coarse.c - 14, coarse.c + 14], 7
      );
      const best = (fine && fine.d <= coarse.d) ? fine : coarse;
      return { rots: best.rots, error: best.d, oppositionDegrees: best.a, flexionDegrees: best.c };
    }

    // 把拇指在掌心平面内转到指定方向（解剖上就是拇指的**对掌**）。
    //
    // 为什么不用「指尖落到某个点」：拇指根在掌根、拇指只有 3cm 长，
    // 心形要求的那个点在它的圆弧可达范围之外，数值迭代会卡住。
    // 直接给**方向**（往中线、往下）更稳：两颗拇指自然伸到中线下方交叠。
    function aimThumb(side, rots, desiredDir) {
      const bones = (fingers[side] || {}).thumb;
      if (!bones || !bones.length) return rots;
      const base = bones[0];
      if (!rig.has(base)) return rots;
      const world = rig.evaluate(rots);
      const palm = palmFrame(side, world);
      const t1 = world.pos.get(base), t2 = world.pos.get(bones[1]);
      if (!palm || !t1 || !t2) return rots;
      const axis = S.vNorm(palm.normal);
      const d = S.vNorm(S.vSub(t2, t1));
      const want = S.vNorm(desiredDir);
      const finite = (v) => v && v.every((x) => Number.isFinite(x));
      if (!finite(axis) || !finite(d) || !finite(want)) return rots;
      const ang = Math.atan2(S.vDot(axis, S.vCross(d, want)), S.vDot(d, want));
      if (!Number.isFinite(ang)) return rots;
      return applyWorld(rots, base, S.qAxisAngle(axis, ang));
    }

    // 把拇指从「翘在掌心外」压进掌心平面（ratio=1 完全摊平）。
    // 掌心朝观众时，翘着的拇指在画面里只剩一小截 —— 撑不出心形的下尖。
    function flattenThumb(side, rots, ratio) {
      const bones = (fingers[side] || {}).thumb;
      if (!bones || !bones.length || !ratio) return rots;
      const base = bones[0];
      if (!rig.has(base)) return rots;
      const world = rig.evaluate(rots);
      const palm = palmFrame(side, world);
      const t1 = world.pos.get(base), t2 = world.pos.get(bones[1]);
      if (!palm || !t1 || !t2) return rots;
      const d = S.vNorm(S.vSub(t2, t1));
      const n = palmFacingDir(side, rots);
      const sin = S.vDot(d, n);
      if (!Number.isFinite(sin) || Math.abs(sin) < 1e-3) return rots;
      const raw = S.vCross(n, d);
      if (S.vLen(raw) < 1e-6) return rots;
      const axis = S.vMul(S.vNorm(raw), sin > 0 ? 1 : -1);
      const ang = Math.asin(Math.max(-1, Math.min(1, Math.abs(sin))));
      return applyWorld(rots, base, S.qAxisAngle(axis, ang * ratio));
    }

    // 心形：单手姿态 —— 掌心朝观众 + 手指朝上 + 指形 + 扇形。
    function heartHandPose(side, rots) {
      const outward = S.vMul(left, side === 'left' ? 1 : -1);
      // 手指方向：朝上、略往外倾（画面平面内，与掌心法线垂直）。
      const fingerDir = S.vNorm(S.vAdd(up, S.vMul(outward, HEART.handTilt)));
      // **掌心朝观众的方向，每只手不一样**。
      //
      // 掌心法线（真实的那一面）不是 raw 法线：
      // raw = cross(little−index, middle−hand) 只是「小指侧×中指方向」，
      // 掌心在**拇指的反侧** —— 而左右手的拇指相对位置是镜像的。
      // 实测（用拇指侧判定）：
      //   左手 → 掌心 = −raw ；右手 → 掌心 = +raw。
      // 所以「掌心朝镜头(+z)」对左手是 raw=−z、对右手是 raw=+z。
      // 之前两手都按 raw=+z 解 → **左手被解成了手背朝观众**（画面上正是这样）。
      //
      // 这里用 `palmFacingDir` 显式给出该手的掌心法线方向，不再靠 normalSign 猜。
      // 目标：掌心朝**镜头**（世界 forward），手指朝上。
      // 源：当前真实掌心法线（每只手方向不同，用几何判定，不用 normalSign 猜）。
      const srcPalm = palmFacingDir(side, rots);
      // 掌心朝观众：前臂自旋（腕点不动）→ 腕关节定向（手指朝上）。
      let out = supinateForearm(side, rots, forward);
      // 自旋后手掌已经转过位，源法线要重新取当前值。
      out = orientHandFrame(side, out, forward, fingerDir, palmFacingDir(side, out));
      // 指形：食指伸直（心形的尖），其余逐级卷。
      out = handShape(side, out, 'heart');
      // 扇形：中指/无名指/小指向外张开成两团圆瓣。
      out = fanFinger(side, out, 'middle', HEART.fan.middle);
      out = fanFinger(side, out, 'ring', HEART.fan.ring);
      out = fanFinger(side, out, 'little', HEART.fan.little);
      return out;
    }

    // 指尖小爱心（单手）：掌心朝观众 + 食指微屈 + **拇指尖横过食指尖**。
    //
    // 实测（2026-11-15 修复前）：拇指尖离食指尖 4.9cm、拇指尖还落在食指尖**后面** 4.1cm，
    // 画面上就是「一根手指斜指着，拇指压在食指根部」。
    // 根因有两个：
    //   ① 通用手势求解器只解「手腕到哪」，**不解手朝哪** —— 掌心朝向靠运气；
    //   ② 拇指的 opposition 只是**角度**，够不到食指尖那个位置。
    // 所以这里和心形一样，把「掌心法线 + 手指方向 + 拇指尖落点」当**显式约束**解出来。
    function fingerHeartHandPose(side, rots) {
      const outward = S.vMul(left, side === 'left' ? 1 : -1);
      // 手指朝上、略向身体中线倾（食指要立起来才有「小三角」的竖边）。
      const fingerDir = S.vNorm(S.vAdd(up, S.vMul(outward, -0.10)));
      // 掌心朝镜头：前臂自旋（腕点不动）→ 腕关节定向（手指朝上）。
      let out = supinateForearm(side, rots, forward);
      out = orientHandFrame(side, out, forward, fingerDir, palmFacingDir(side, out));
      // 指形：食指弯（竖边）、其余三指收拢成拳。
      out = handShape(side, out, 'finger-heart');
      // 拇指尖：**位置**求解 —— 落到食指尖上（往小指侧偏一点点、往掌心侧偏一点点）。
      const world = rig.evaluate(out);
      const idx = fingerTip(side, 'index', world);
      if (!idx) return { rots: out, thumbError: null };
      const palm = palmFrame(side, world);
      const realPalm = palmFacingDir(side, out);
      // spread = 小指侧 − 食指侧：拇指要「横过」食指尖，就得落到小指那一侧去。
      const target = S.vAdd(idx.point, S.vAdd(S.vMul(palm.spread, 0.006), S.vMul(realPalm, 0.004)));
      const solved = solveThumbTo(side, out, target);
      return { rots: solved.rots, thumbError: solved.error };
    }
    // Contact anchors are bone-declared offsets baked into each bone's local frame ONCE at rest,
    // then re-applied with the bone's current world rotation so they ride the pose.
    const headAnchor = (offset, normal, description, maxDistanceH) => ({
      bone: () => roles.head,
      offset: side => S.vMul(charToWorld(typeof offset === 'function' ? offset(side) : offset), height),
      normal: side => S.vNorm(charToWorld(typeof normal === 'function' ? normal(side) : normal)),
      description, maxDistanceH,
    });
    const sideSign = side => side === 'left' ? 1 : -1;
    const anchorSpecs = {
      knee: { bone: (side) => chains[side].leg.lower, orientationBone: (side) => chains[side].leg.upper, offset: () => S.vAdd(S.vMul(basis.forward, 0.020 * height), S.vMul(basis.up, 0.012 * height)), normal: () => basis.forward, description: '膝前上表面（随大腿朝向，骨骼锚点推算）' },
      shoulder: {
        bone: side => roles[side+'Shoulder']||roles.upperChest||roles.chest,
        offset: side => {
          const clavicle=roles[side+'Shoulder']||roles.upperChest||roles.chest;
          const shoulder=restWorld.pos.get(chains[side].arm.upper),base=restWorld.pos.get(clavicle);
          const outward=sideSign(side)*.008*height;
          return S.vAdd(S.vSub(shoulder,base),S.vAdd(S.vMul(left,outward),S.vMul(up,.018*height)));
        },
        normal: side=>S.vNorm(S.vAdd(S.vMul(up,.85),S.vMul(left,sideSign(side)*.35))),
        description:'锁骨外端上方的肩顶表面',
      },
      head: { bone: () => roles.head, offset: () => S.vAdd(S.vMul(basis.up, 0.065 * height), S.vMul(basis.back, 0.012 * height)), normal: () => basis.up, description: '头顶表面（骨骼锚点推算）' },
      // 腰侧锚点往外挪一点：原来 0.030×身高 约 5cm，是「扶腰」的接触面；
      // 「手插袋」的手在口袋位置（更靠外、更低），原来的锚点够不到 → 报 unreachable。
      waist: { bone: () => roles.spine || roles.hips, offset: (side) => S.vAdd(S.vAdd(S.vMul(basis.forward, 0.026 * height), S.vMul(basis.left, (side === 'left' ? 1 : -1) * 0.042 * height)), S.vMul(basis.up, -0.030 * height)), normal: (side) => S.vNorm(S.vAdd(S.vMul(basis.forward, 0.7), S.vMul(basis.left, (side === 'left' ? 0.7 : -0.7)))), description: '腰侧表面（骨骼锚点推算）' },
      elbow: { bone: (side) => chains[side].arm.lower, offset: () => S.vMul(basis.back, 0.018 * height), normal: () => basis.back, description: '肘后表面（骨骼锚点推算）' },
      nose: headAnchor([0, 0.020, 0.049], [0, 0, 1], '鼻尖附近的表面采样起点', 0.008),
      chin: headAnchor([0, -0.001, 0.027], [0, -0.35, 1], '下巴附近的表面采样起点', 0.013),
      // 耳朵锚点实测够不到（x=0.065 太外）：手伸过去被判 unreachable。
      // 收到 0.052 与脸颊同量级，接触点仍在耳侧。
      ear: headAnchor(side => [0.052 * sideSign(side), 0.022, -0.004], side => [sideSign(side), 0, 0], '对应侧耳朵外沿附近的表面采样起点'),
      // 脸颊：**托腮**这类摄影美姿必须有这个接触点。
      // 2026-11-14 的 500 题实测暴露：托腮是用户高频摄影需求，
      // 但 contact 的部位词表里没有 cheek → 语义通道表达不了「手撑脸颊」。
      // 脸颊偏移要够近，手才够得到：0.052/0.030 的实测锚点会判 unreachable。
      cheek: headAnchor(side => [0.040 * sideSign(side), 0.014, 0.034], side => [sideSign(side) * 0.75, -0.05, 0.62], '对应侧脸颊附近的表面采样起点（颧骨高度，不是太阳穴）', 0.012),
      // 下颌线（jaw）：**托腮**要撑的是下巴/下颌，不是脸颊。
      // 2026-11-15 独立视觉复核：托腮用 cheek 锚点时，手落在眼侧/太阳穴（cheek 锚点与下巴同高、
      // 只偏 4.6cm 外侧），看着像遮眼或敬礼，完全不是托腮。
      // jaw 锚点：**实测校准**（2026-11-15）。
      // 头部骨锚点世界高度：头顶 90.6 / 额头 89.9 / 耳 86.3 / 鼻 86.1 / 下巴 84.0（单位 cm）。
      // 所以下颌线在 **84.5 左右**、下巴尖外侧一点、往前 3cm —— 手掌托在这里，
      // 手指自然沿脸颊向上，才是「托腮」；再往下就变成托脖子了。
      jaw: headAnchor(side => [0.026 * sideSign(side), 0.004, 0.030], side => [sideSign(side) * 0.6, -0.15, 0.7], '对应侧下颌线附近的表面采样起点', 0.012),
      // 额头锚点原来在头前方 0.056×身高（约 9cm）——太远，手够不到，
      // 「遮阳，手搭额头上」三次实测全部 unreachable（实测 2026-11-14）。
      // 收到 0.040，并把法线略微下压，像真的搭在额头上。
      forehead: headAnchor([0, 0.058, 0.040], [0, 0.25, 1], '额头附近的表面采样起点', 0.014),
      'back-of-head': headAnchor([0, 0.047, -0.07], [0, 0, -1], '后脑附近的表面采样起点'),
      'upper-chest': {
        bone: () => roles.upperChest || roles.chest || roles.spine,
        offset: () => S.vMul(charToWorld([0, 0.023, 0.044]), height),
        normal: () => basis.forward, description: '胸口上方附近的表面采样起点',
      },
      wrist: {
        bone: side => chains[side].arm.lowerEnd,
        offset: () => S.vMul(forward,.005*height),
        normal: () => forward, description: '对应侧手腕朝前的表面采样起点',
      },
    };

    const anchorCache = new Map();
    function anchorLocal(part, side) {
      const key = part + '|' + (side || '');
      const cached = anchorCache.get(key);
      if (cached) return cached;
      const spec1 = anchorSpecs[part];
      if (!spec1 || (['knee', 'shoulder', 'waist', 'elbow', 'ear', 'wrist'].includes(part) && !['left', 'right'].includes(side))) return null;
      const boneName = spec1.bone(side);
      const orientationBone = spec1.orientationBone ? spec1.orientationBone(side) : boneName;
      if (!restWorld.quat.has(boneName) || !restWorld.quat.has(orientationBone)) return null;
      const conj = S.qConj(restWorld.quat.get(orientationBone));
      const entry = {
        spec: spec1, side, bone: boneName, orientationBone,
        offsetLocal: S.qRotate(conj, spec1.offset(side)),
        normalLocal: S.qRotate(conj, spec1.normal(side)),
      };
      anchorCache.set(key, entry);
      return entry;
    }

    function contactAnchor(part, side, rots, surface) {
      const e = anchorLocal(part, side);
      if (!e) return null;
      const w = rots ? rig.evaluate(rots) : restWorld;
      const sampled = worldSurface(w, surface?.bone || e.bone, surface);
      if (sampled) return { part, side, bone: e.bone, ...sampled };
      const q = w.quat.get(e.orientationBone);
      return {
        id: part + (side ? '_' + side : ''),
        part, side, bone: e.bone,
        point: S.vAdd(w.pos.get(e.bone), S.qRotate(q, e.offsetLocal)),
        normal: S.vNorm(S.qRotate(q, e.normalLocal)),
        source: 'bone-declared-estimate',
        description: e.spec.description,
      };
    }

    function contactSampleSpec(part, side) {
      const entry = anchorLocal(part, side);
      if (!entry) return null;
      const basisToBone = S.qMul(S.qConj(restWorld.quat.get(entry.bone)), restWorld.quat.get(entry.orientationBone));
      return {
        bone: entry.bone,
        offsetH: S.vMul(S.qRotate(basisToBone, entry.offsetLocal), 1 / height),
        normalLocal: S.qRotate(basisToBone, entry.normalLocal),
        maxDistanceH: entry.spec.maxDistanceH,
      };
    }

    function transferHand(fromSide, rots) {
      if (!['left', 'right'].includes(fromSide)) return null;
      const toSide = fromSide === 'left' ? 'right' : 'left';
      const source = chain(fromSide, 'arm'), target = chain(toSide, 'arm');
      const main = ['upper', 'lower', 'lowerEnd'];
      if (main.some(key => !rest.has(source[key]) || !rest.has(target[key]))) return null;
      const before = rig.evaluate(rots);
      const torso = roles.chest || roles.spine || roles.hips;
      const bodyDelta = S.qMul(before.quat.get(torso), S.qConj(restWorld.quat.get(torso)));
      const bodyLeft = S.qRotate(bodyDelta, left);
      const reflect = vector => S.vSub(vector, S.vMul(bodyLeft, 2 * S.vDot(vector, bodyLeft)));
      const sourceShoulder = before.pos.get(source.upper);
      const wristOffset = reflect(S.vSub(before.pos.get(source.lowerEnd), sourceShoulder));
      const elbowOffset = reflect(S.vSub(before.pos.get(source.lower), sourceShoulder));
      const pairs = main.map(key => [source[key], target[key]]);
      pairs.push([roles[fromSide + 'Shoulder'], roles[toSide + 'Shoulder']]);
      for (const finger of FINGER_ORDER) {
        const origin = fingers[fromSide]?.[finger] || [];
        const destination = fingers[toSide]?.[finger] || [];
        for (let index = 0; index < origin.length; index++) pairs.push([origin[index], destination[index]]);
      }
      let out = new Map(rots);
      for (const [from, to] of pairs) {
        if (!rest.has(from) || !rest.has(to)) continue;
        const delta = S.qMul(S.qConj(rest.get(from)), rots.get(from) || rest.get(from));
        const worldAxis = S.qRotate(restWorld.quat.get(from), delta);
        const mirrored = S.vSub(S.vMul(left, 2 * S.vDot(worldAxis, left)), worldAxis);
        const local = S.qRotate(S.qConj(restWorld.quat.get(to)), mirrored);
        out.set(to, S.qNorm([...local, delta[3]]));
        out.set(from, rest.get(from));
      }
      const world = rig.evaluate(out);
      const mirroredWrist = S.vAdd(world.pos.get(target.upper), wristOffset);
      const mirroredArm = aimChain(toSide, 'arm', out, mirroredWrist, elbowOffset);
      out = mirroredArm.rots;
      if (palmFrames[fromSide] && palmFrames[toSide]) {
        const previousPalm = palmFrame(fromSide, before);
        const pose = rig.evaluate(out);
        const currentPalm = palmFrame(toSide, pose);
        const finger = reflect(previousPalm.fingerDir);
        const normal = reflect(previousPalm.normal);
        const aimFinger = S.qFromUnitVectors(currentPalm.fingerDir, finger);
        const twistedNormal = S.qRotate(aimFinger, currentPalm.normal);
        const twist = Math.atan2(S.vDot(finger, S.vCross(twistedNormal, normal)), S.vDot(twistedNormal, normal));
        const wristRotation = S.qMul(S.qAxisAngle(finger, twist), aimFinger);
        out = rig.premulWorld(out, pose, target.lowerEnd, wristRotation);
      }
      const direction = S.qRotate(bodyDelta, S.vNorm(charToWorld([0.16 * sideSign(fromSide), -1, 0.045])));
      const pole = S.qRotate(bodyDelta, charToWorld([0.2 * sideSign(fromSide), 0, -1]));
      const { l1, l2 } = lengths(fromSide, 'arm');
      const lowered = S.vAdd(world.pos.get(source.upper), S.vMul(direction, (l1 + l2) * 0.995));
      const neutral = aimChain(fromSide, 'arm', out, lowered, pole);
      return { rots: neutral.rots, fromSide, toSide, errorH: Math.max(neutral.error, mirroredArm.error) / height,
        sourceWrist: source.lowerEnd, targetWrist: target.lowerEnd };
    }

    function turn(rots, yawDegrees, pivot) {
      const bone = pivot === 'chest' ? (roles.chest || roles.upperChest || roles.spine) : roles.hips;
      const axis = basis.up;
      return { rots: applyWorld(rots, bone, S.qAxisAngle(axis, yawDegrees * RAD)), pivotBone: bone, axisWorld: axis, yawDegrees };
    }

    function headRotate(rots, options) {
      let out = rots;
      const o = options || {};
      if (o.yawDegrees) out = applyWorld(out, roles.head, S.qAxisAngle(basis.up, o.yawDegrees * RAD));
      if (o.tiltDegrees) out = applyWorld(out, roles.head, S.qAxisAngle(basis.forward, o.tiltDegrees * RAD));
      if (o.nodDegrees) out = applyWorld(out, roles.head, S.qAxisAngle(basis.left, o.nodDegrees * RAD));
      return out;
    }

    function sit(rots, options) {
      const o = Object.assign({ hipDegrees: 80, kneeDegrees: 85, ankleDegrees: 0 }, options);
      let out = rots;
      for (const side of ['left', 'right']) {
        out = applyWorld(out, chains[side].leg.upper, S.qAxisAngle(basis.left, -o.hipDegrees * RAD));
        out = applyWorld(out, chains[side].leg.lower, S.qAxisAngle(basis.left, o.kneeDegrees * RAD));
        if (o.ankleDegrees) out = applyWorld(out, chains[side].leg.lowerEnd, S.qAxisAngle(basis.left, o.ankleDegrees * RAD));
      }
      return out;
    }

    // "Stand up" means dropping the leg-chain deltas the sit solver wrote while everything else the
    // session already committed (arms, spine, head) stays put — that is what the phrase asks for in an
    // edit session, and it leaves the feet back at their rest height, which is what we can verify.
    function posture(rots, options) {
      const o = options || {};
      const target = o.target || 'stand';
      if (target !== 'stand' && target !== 'lie') throw new Error('unsupported posture target: ' + target);
      let out = new Map(rots);
      const restored = [];
      for (const side of ['left', 'right']) {
        const c = chains[side].leg;
        for (const bone of [c.upper, c.lower, c.lowerEnd]) {
          // the pose map carries a rotation for every bone, rest included: "standing" means putting the
          // leg bones back to their rest rotation, not dropping the keys (a missing key reads as identity
          // and would show up as a 180° difference against rest).
          if (rest.has(bone)) { out.set(bone, rest.get(bone)); restored.push(bone); }
          else if (out.delete(bone)) restored.push(bone);
        }
      }
      if (target === 'stand') {
        // Standing up from a lie has to undo the hips tilt, otherwise the legs are straight but the body
        // still points forward and the ankles stay 0.45 body-heights away from their rest height.
        const hipsNow = roles.hips;
        if (rest.has(hipsNow)) {
          const w = rig.evaluate(out);
          const torso = S.vNorm(S.vSub(w.pos.get(roles.head), w.pos.get(hipsNow)));
          const tilt = Math.acos(Math.max(-1, Math.min(1, S.vDot(torso, basis.up)))) * 180 / Math.PI;
          if (tilt > 45) { out.set(hipsNow, rest.get(hipsNow)); restored.push(hipsNow); }
        }
      }
      if (target === 'lie') {
        // Lying on the back = the hips carry the whole skeleton backwards by 90°, legs straight at rest.
        // Vertical placement is not solved here: the renderer drops the result onto the floor by min Y.
        const hips = roles.hips;
        if (!rest.has(hips)) throw new Error('lie requires a hips rest rotation');
        // The spine has to go straight again first: a body that keeps its previous
        // bend ("bow, then lie down") would land bent, and the torso axis would
        // never reach horizontal. Same reason the leg bones are restored above.
        for (const bone of spineChain()) {
          if (rest.has(bone)) { out.set(bone, rest.get(bone)); restored.push(bone); }
          else if (out.delete(bone)) restored.push(bone);
        }
        out = applyWorld(out, hips, S.qAxisAngle(basis.left, -RAD * 90));
        restored.push(hips);
      }
      return { rots: out, restored, target };
    }

    function spineChain() {
      const names = [];
      let cur = roles.spine && rig.has(roles.spine) ? roles.spine : null;
      while (cur) {
        names.push(cur);
        const kids = (rig.childrenOf(cur) || []).filter((n) => n !== roles.neck && n !== roles.head);
        cur = kids.length === 1 ? kids[0] : null;
      }
      return names;
    }

    function spine(rots, options) {
      const o = options || {};
      const bones = spineChain();
      const per = (v) => (v || 0) * RAD / Math.max(1, bones.length);
      let out = rots;
      for (const b of bones) {
        if (o.forwardDegrees) out = applyWorld(out, b, S.qAxisAngle(basis.left, per(o.forwardDegrees)));
        if (o.sideDegrees) out = applyWorld(out, b, S.qAxisAngle(basis.forward, per(o.sideDegrees)));
        if (o.twistDegrees) out = applyWorld(out, b, S.qAxisAngle(basis.up, per(o.twistDegrees)));
      }
      return { rots: out, bones, segments: bones.length };
    }

    function gesture(name, rots, options) {
      const o = options || {};
      const id = String(name || '');
      if (GESTURE_NAMES.indexOf(id) < 0) throw new Error('unknown gesture: ' + name);
      const w = rig.evaluate(rots);
      const at = (base, u, f, l) => S.vAdd(base, S.vAdd(S.vMul(up, u), S.vAdd(S.vMul(forward, f), S.vMul(left, l))));
      const chestPt = w.pos.get(roles.chest || roles.spine);
      const headPt = w.pos.get(roles.head);
      const shL = w.pos.get(chains.left.arm.upper);
      const shR = w.pos.get(chains.right.arm.upper);
      const plan = [];
      const add = (side, point, shape, palm, roll) => plan.push({ side, point, shape, palm, roll });
      if (id === 'wave') add('right', at(headPt, 0.11, 0.05, -0.13), 'open', forward);
      else if (id === 'clap') {
        add('left', at(chestPt, 0.02, 0.20, 0.02), 'open', S.vMul(left, -1));
        add('right', at(chestPt, 0.02, 0.20, -0.02), 'open', left);
      } else if (id === 'salute') add('right', at(headPt, 0.03, 0.06, -0.05), 'open', S.vMul(up, -1));
      else if (id === 'fist') {
        add('right', at(chestPt, 0.02, 0.21, 0.03), 'fist', S.vMul(up, -1));
        add('left', at(chestPt, 0.0, 0.21, 0.045), 'open', up);
      } else if (id === 'punch') add('right', at(chestPt, -0.02, 0.20, 0.0), 'fist', S.vMul(up, -1));
      else if (id === 'heart') {
        // 双手胸前大爱心：两只手在胸前、**掌心朝观众**、手指朝上，
        // 两根食指在身体中线旁并拢成「尖」，其余手指扇开成两团圆瓣，
        // 两颗拇指在下方交叠成心尖。
        //
        // palm 传 null：掌心朝向由心形专用管线**显式求解**
        // （前臂自旋 + 腕关节定向），不走通用 setPalmNormal ——
        // 通用路径只给「最小旋转」，180° 翻面会把整条手臂甩向侧面。
        add('left', at(chestPt, HEART.wristUp, HEART.wristForward, HEART.wristSide), 'heart', null, 0);
        add('right', at(chestPt, HEART.wristUp, HEART.wristForward + HEART.zBias, -HEART.wristSide), 'heart', null, 0);
      } else if (id === 'finger-heart') {
        // 指尖小爱心：**单手**，掌心朝观众、拇指尖横过微屈的食指尖，其余三指收拢。
        // palm 传 null：掌心朝向与拇指落位由 fingerHeartHandPose **显式求解**。
        add('right', at(chestPt, 0.030, 0.150, -0.030), 'finger-heart', null, 0);
      } else if (id === 'cross') {
        add('left', at(chestPt, 0.02, 0.12, -0.055), 'fist', S.vMul(forward, -1));
        add('right', at(chestPt, 0.02, 0.12, 0.055), 'fist', S.vMul(forward, -1));
      } else if (id === 'handshake') add('right', at(chestPt, -0.03, 0.19, 0.0), 'open', left);
      // for (const p of plan) {
      //   if (p.palm) p.palm = palmFacing(p.side, rig.evaluate(rots), p.palm);
      // }
      if (plan.length > 1 && ['left', 'right'].includes(o.side)) return { rots, hands: [] };
      if (o.side === 'left' && plan.length === 1) {
        const p = plan[0];
        const reflect = vector => S.vSub(vector, S.vMul(left, 2 * S.vDot(vector, left)));
        p.point = S.vAdd(shL, reflect(S.vSub(p.point, shR)));
        p.palm = reflect(p.palm);
        p.side = 'left';
      }
      const pole = S.vMul(up, -1);
      let out = rots;
      const hands = [];
      for (const p of plan) {
        const r1 = aimChain(p.side, 'arm', out, p.point, pole);
        out = r1.rots;
        if (id === 'heart') {
          // 心形：手掌坐标系显式求解（掌心朝观众 + 手指朝上）→ 指形 → 扇形。
          out = heartHandPose(p.side, out);
          hands.push({ side: p.side, error: r1.error, reachable: r1.reachable, distance: r1.distance, maxReach: r1.maxReach });
          continue;
        }
        if (id === 'finger-heart') {
          // 指尖小爱心：掌心朝观众 + 食指微屈 + 拇指尖**横过**食指尖（位置求解）。
          const fh = fingerHeartHandPose(p.side, out);
          out = fh.rots;
          hands.push({ side: p.side, error: r1.error, reachable: r1.reachable, distance: r1.distance, maxReach: r1.maxReach,
            thumbTipErrorCm: fh.thumbError === null ? null : +(fh.thumbError * height * 100).toFixed(2) });
          continue;
        }
        out = handShape(p.side, out, p.shape);
        if (p.palm) {
          const r2 = setPalmNormal(p.side, out, p.palm);
          out = r2.rots;
        }
        // 掌心法线方向上的滚转：让手指向内收（心形的关键）。
        // applyWorld(rots, bone, R) 收的是**旋转四元数**，不是轴+角度。
        // 心形手势例外：它的滚转角要按**实测几何**算（见下面的 heart 后处理），
        // 所以这里先不滚，等两只手都摆好再统一算。
        if (p.roll && id !== 'heart') {
          const wristBone = chain(p.side, 'arm').lowerEnd;
          out = applyWorld(out, wristBone, S.qAxisAngle(p.palm, p.roll * RAD));
        }
        hands.push({ side: p.side, error: r1.error, reachable: r1.reachable, distance: r1.distance, maxReach: r1.maxReach });
      }
      // ---- 心形：按实测几何做最后修正 -------------------------------------
      // 通用手势求解器给不出「两根食指尖在中线旁并拢」这个约束：
      // aimChain 只管手腕到哪，handShape 只管指形，都不管食指的**画面指向**。
      // 这里量出实际几何，自适应求解：食指落到中线旁（心形的上尖），
      // 拇指压平并扫到下方中线旁交叠（心形的下尖）。
      if (id === 'heart' && plan.length === 2) {
        const wristOf = side => rig.evaluate(out).pos.get(chain(side, 'arm').lowerEnd);
        const wristL = wristOf('left'), wristR = wristOf('right');
        if (wristL && wristR) {
          // 两腕中点当身体中线（比 chest 骨更稳：胸骨会随躯干前倾偏一点）。
          const mid = (wristL[0] + wristR[0]) / 2;
          // 心形下尖的落点：两腕中点下方 thumbDrop、朝镜头 thumbForward。
          const thumbTarget = [
            mid,
            (wristL[1] + wristR[1]) / 2 - HEART.thumbDrop,
            (wristL[2] + wristR[2]) / 2 + HEART.thumbForward,
          ];
          for (const p of plan) {
            const sgn = p.side === 'left' ? 1 : -1;
            const indexBones = (fingers[p.side] || {}).index || [];
            if (indexBones.length) {
              out = solveFingerX(p.side, out, indexBones[0], 'index', mid + sgn * HEART.indexGap / 2, HEART.indexAdductMax);
            }
            // 拇指：先压进掌心平面（否则在画面里只有一小截），再往中线下方转（对掌），
            // 最后用**位置求解**把拇指尖送到下尖的落点 ——
            // 只给方向时拇指尖会停在离中线 2cm 以外的地方，画面上没有交叠。
            out = flattenThumb(p.side, out, HEART.thumbFlatten);
            const inward = S.vMul(left, -sgn);
            const ta = HEART.thumbAim * RAD;
            const want = S.vNorm(S.vAdd(S.vMul(inward, Math.cos(ta)), S.vMul(up, -Math.sin(ta))));
            out = aimThumb(p.side, out, want);
            // 拇指尖各自**越过中线**一点点 → 两颗拇指互相压过去（交叠）。
            const target = S.vAdd(thumbTarget, S.vMul(left, -sgn * HEART.thumbCross));
            const solved = solveThumbTo(p.side, out, target);
            out = solved.rots;
            // 拇指尖离落点还差多少（模型单位）—— 够不到就如实报，不要假装交叠了。
            const h = hands.find(x => x.side === p.side);
            if (h) h.thumbTipErrorCm = solved.error === null ? null : +(solved.error * height * 100).toFixed(2);
          }
        }
      }
      return { rots: out, hands };
    }

    function capabilities() {
      const parts = {};
      for (const [role, bone] of Object.entries(roles)) if (bone) parts[role] = bone;
      return {
        adapterId: spec.id,
        characterId: spec.characterId,
        assetId: spec.assetId,
        rigId: rig.name,
        jointCount: rig.jointCount,
        skeletonNodes: rig.nodes.length,
        heightUnits: height,
        lengthUnit: 'character-height-fraction',
        basis: { left, up, forward, upAlignmentErrorDegrees: basis.upAlignmentErrorDegrees },
        parts,
        chains: {
          left: { arm: chains.left.arm, leg: chains.left.leg },
          right: { arm: chains.right.arm, leg: chains.right.leg },
        },
        limbLengths: {
          left: { arm: lengths('left', 'arm'), leg: lengths('left', 'leg') },
          right: { arm: lengths('right', 'arm'), leg: lengths('right', 'leg') },
          unit: 'model units (height-normalized fractions: divide by heightUnits)',
        },
        palmFrames,
        fingers: Object.keys(fingers).length ? { left: Object.keys(fingers.left || {}), right: Object.keys(fingers.right || {}), shapes: Object.keys(HAND_SHAPES) } : null,
        contactAnchors: Object.keys(anchorSpecs).map((k) => ({ part: k, source: 'bone-declared-estimate', description: anchorSpecs[k].description })),
        auxBonesExcluded: (spec.auxBones || []).slice(),
        support,
        limitations: (spec.limitations || []).slice(),
      };
    }

    return {
      id: spec.id, characterId: spec.characterId, assetId: spec.assetId,
      rig, roles, heightUnits: height, basis, charToWorld, worldToChar,
      chain, lengths, landmark, palmFrame, aimChain, setPalmNormal, setPalmNormalCoordinated, handShape, jointAxis,
      contactAnchor, contactEffector, contactSampleSpec, transferHand, turn, headRotate, sit, spine, gesture, posture, capabilities, HAND_SHAPES, GESTURE_NAMES,
      // 心形几何常量**暴露出来**：求解时是实时读取的（gesture() 每次都读 HEART），
      // 所以外部探针可以在页面里直接改这些值重跑手势 —— 不用重新构建就能扫参数。
      HEART,
      rest: () => new Map(rest),
      evaluate: (rots) => rig.evaluate(rots),
      diff: (a, b) => rig.diffRotations(a, b),
      copy: (rots) => new Map(rots),
      rotateWorld: (rots, bone, axis, rad) => applyWorld(rots, bone, S.qAxisAngle(axis, rad)),
      // moves a whole chain back onto a fixed world target (used to protect locked feet)
      restoreChain: (rots, side, kind, targetPoint, poleDirWorld) => aimChain(side, kind, rots, targetPoint, poleDirWorld),
    };
  }

  return { createAdapter, HAND_SHAPES, FINGER_ORDER };
});
