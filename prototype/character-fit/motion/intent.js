// posa.motion-intent/1 — semantic intent protocol, independent of LLM, Three.js and bone names.
(function (root, factory) {
  const api = factory();
  root.POSA_MOTION_INTENT = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const PROTOCOL = 'posa.motion-intent/1';
  const LENGTH_UNIT = 'character-height-fraction'; // 1.0 = the character's full height; never metres
  const FRAMES = ['character','world'];
  // anatomy='viewer' 是「相对观察者」的参考系；'camera' 是它的别名 ——
// 「掌心朝镜头」是用户和 AI 都会用的说法，就该能被表达（真机 2026-11-15 事件 15：
// AI 说「系统里只有朝上和朝下，没有朝镜头这一档」—— 那时确实没有，现在有了）。
const ANATOMY = ['character','viewer','camera'];
  const GOAL_TYPES = ['aim', 'contact', 'turn', 'head', 'sit', 'cross_legged', 'palm', 'gesture', 'hand_shape', 'spine', 'posture', 'oscillate', 'locomotion', 'joint', 'hand_height', 'transfer_hand', 'direction_offset'];
  const OFFSET_PARTS = ['upper-arm','hand','head','chest','torso','palm'];
  const JOINT_AXES = ['arm-flexion', 'arm-abduction', 'shoulder-elevation', 'elbow-flexion', 'forearm-supination', 'wrist-flexion', 'hip-flexion', 'hip-abduction', 'knee-flexion', 'ankle-dorsiflexion'];
  // 'heart' = 双手胸前大爱心；'finger-heart' = 单手指尖小爱心（拇指压食指）。
  // 两者视觉完全不同，必须能分开表达。
  const GESTURES = ['wave', 'clap', 'salute', 'fist', 'punch', 'heart', 'finger-heart', 'cross', 'handshake'];
  // ---- 手型（手指形状）是一等语义目标 --------------------------------------
  // 「gesture」说的是**手在空间里摆什么姿势**（挥手/敬礼/抱拳/比心）；
  // 「hand_shape」说的是**手指本身是什么形状**（比耶/握拳/指向/张开/自然）。
  // 以前大脑没有 hand_shape 这条路：AI 说「比耶」时语义核心里没有对应手势，
  // 而旧 controls 通道（HandCurl/FingerSpread/ThumbOppose）又被收窄掉了 ——
  // 结果 AI 嘴上说「用了自带手型」，实际一个工具都没调（实测 2026-11-15 50 题 #11）。
  // **分权不等于削权**：大脑的表达空间不能因为「统一走语义口」而被裁掉。
  // 求解器侧 rig-adapter 的 handShape() 本来就带 peace/point 等标定手型，这里只是把它接出来。
  const HAND_SHAPES = ['relaxed', 'open', 'fist', 'peace', 'point', 'heart', 'finger-heart'];
  const POSTURE_TARGETS = ['stand', 'lie'];
  // Transient goals describe a motion over time, not a pose: they are played as a clip and never
  // committed into scene-state (the committed pose must stay a single static answer).
  const TRANSIENT_GOALS = ['oscillate', 'locomotion'];
  const OSCILLATE_TARGETS = ['head', 'spine'];
  const OSCILLATE_AXES = ['yaw', 'pitch', 'tilt'];
  const LOCK_PARTS = ['foot', 'hand', 'pelvis', 'chest', 'head'];
  const LOCK_MODES = ['world-position', 'character-orientation', 'contact'];
  // 协同部位词表：**AI 在计划里声明**「哪些部位可以参与」「哪些必须保留」。
  // 求解器只执行声明，不再替 AI 决定「这类动作只准动哪一组骨」。
  // - arm.*      整条手臂（肩 + 上臂 + 前臂 + 手骨）
  // - upper-arm.* 只上臂（肩 → 肘的方向）
  // - forearm.*  只前臂（肘 → 腕）
  // - elbow.*    肘部（肘的位置由上臂决定）
  // - hand.*     腕 + 手骨 + 手指
  const COORDINATION_PARTS = [
    'hips', 'spine', 'chest', 'upperChest', 'head',
    'arm.left', 'arm.right', 'upper-arm.left', 'upper-arm.right',
    'forearm.left', 'forearm.right', 'elbow.left', 'elbow.right',
    'hand.left', 'hand.right', 'leg.left', 'leg.right',
  ];
  // jaw = 下颌线。托腮/撑脸要撑的是**下巴下颌**，不是脸颊（脸颊锚点太靠上，手会落到太阳穴）。
  const CONTACT_PARTS = ['knee', 'shoulder', 'head', 'waist', 'elbow', 'nose', 'chin', 'jaw', 'cheek', 'ear', 'forehead', 'back-of-head', 'upper-chest', 'wrist'];
  const CENTRAL_CONTACT_PARTS = ['head', 'nose', 'chin', 'forehead', 'back-of-head', 'upper-chest'];
  const CONTACT_EFFECTORS = ['palm', 'index-tip', 'fingertips'];
  const FORBIDDEN_KEYS = ['script', 'eval', 'js', 'javascript', 'three', 'threeObject', 'object', 'euler', 'bones', 'bone', 'quaternion', 'matrix', 'matrixWorld', 'path', 'posePreset'];

  // Character frame: +X = the character's own left, +Y = up, +Z = the character's forward.
  const DIRECTIONS = {
    up: [0, 1, 0],
    down: [0, -1, 0],
    forward: [0, 0, 1],
    // camera = **朝向镜头**。用户说「掌心朝镜头」「手心朝观众」说的是**相机方向**，
    // 不是角色面朝的方向 —— 角色转身后这两者就不一样了。
    // 配合 intent.anatomy='camera'（= viewer 的别名）按相机参考系解析。
    camera: [0, 0, 1],
    back: [0, 0, -1],
    'character-left': [1, 0, 0],
    'character-right': [-1, 0, 0],
    'up-forward': [0, 0.7071, 0.7071],
    'up-left': [0.7071, 0.7071, 0],
    'up-right': [-0.7071, 0.7071, 0],
    'down-forward': [0, -0.7071, 0.7071],
  };

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function isVec3(v) { return Array.isArray(v) && v.length === 3 && v.every(isNum); }

  function emptyIntent() {
    return {
      protocol: PROTOCOL,
      requestId: '',
      character: { id: '' },
      base: { mode: 'new', stateVersion: null },
      frame: 'character',
      anatomy: 'character',
      goals: [],
      locks: [],
      // AI 声明的协同范围（null = 未声明）。求解器按声明执行，不再自己推。
      allowedParts: null,
      preserveParts: null,
      approxGoals: null,
      priority: ['locks', 'goals'],
      tolerance: { contact: 0.02, position: 0.02, directionDegrees: 4, orientationDegrees: 12 },
      onConflict: 'fail',
      transition: null,
      sceneStateVersion: null,
    };
  }

  function scanForbidden(value, path, errors) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach((v, i) => scanForbidden(v, path + '[' + i + ']', errors)); return; }
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.includes(key)) {
        errors.push({ path: path + '.' + key, code: 'unsafe-goal', message: '协议不接受脚本、Three.js 对象或直接骨骼写入字段: ' + key });
        continue;
      }
      scanForbidden(value[key], path + '.' + key, errors);
    }
  }

  function validate(raw) {
    const errors = [];
    if (!raw || typeof raw !== 'object') return { ok: false, errors: [{ path: '', code: 'not-object', message: '意图必须是对象' }] };
    const intent = Object.assign(emptyIntent(), raw);
    if (intent.protocol !== PROTOCOL) errors.push({ path: 'protocol', code: 'protocol', message: '协议版本必须是 ' + PROTOCOL });
    if (!intent.requestId || typeof intent.requestId !== 'string') errors.push({ path: 'requestId', code: 'request-id', message: '缺少 requestId' });
    if (!FRAMES.includes(intent.frame)) errors.push({ path: 'frame', code: 'frame-unsupported', message: 'frame 只能是 character 或 world' });
    if (!ANATOMY.includes(intent.anatomy)) errors.push({ path: 'anatomy', code: 'anatomy', message: 'anatomy 只能是 character、viewer 或 camera' });
    if (!intent.base || !['new', 'edit'].includes(intent.base.mode)) errors.push({ path: 'base.mode', code: 'base-mode', message: 'base.mode 只能是 new 或 edit' });
    if (intent.base && intent.base.mode === 'edit' && !Number.isInteger(intent.base.stateVersion)) {
      errors.push({ path: 'base.stateVersion', code: 'base-version', message: '编辑意图必须带上所依据的场景状态版本 base.stateVersion' });
    }
    if (intent.keepContacts !== undefined && (typeof intent.keepContacts !== 'boolean' || (intent.keepContacts && intent.base?.mode !== 'edit'))) {
      errors.push({ path: 'keepContacts', code: 'contact-base', message: '保留接触必须基于已提交的当前姿势' });
    }
    if (!Array.isArray(intent.goals) || intent.goals.length === 0) errors.push({ path: 'goals', code: 'goals', message: '意图至少需要一个目标' });
    else if (intent.goals.length > 8) errors.push({ path: 'goals', code: 'goals-too-many', message: '单个意图最多 8 个目标' });
    (intent.goals || []).forEach((g, i) => {
      const p = 'goals[' + i + ']';
      if (!g || typeof g !== 'object') { errors.push({ path: p, code: 'goal', message: '目标必须是对象' }); return; }
      if (!GOAL_TYPES.includes(g.type)) { errors.push({ path: p + '.type', code: 'goal-type', message: '未知目标类型: ' + g.type }); return; }
      if(g.type==='direction_offset'){
        if(!OFFSET_PARTS.includes(g.part))errors.push({path:p+'.part',code:'offset-part',message:'缺少可调整的部位'});
        if(['upper-arm','hand','palm'].includes(g.part)&&!['left','right'].includes(g.side))errors.push({path:p+'.side',code:'offset-side',message:'请指定左侧或右侧'});
        if(!isVec3(g.direction)||Math.hypot(...g.direction)<1e-8)errors.push({path:p+'.direction',code:'offset-direction',message:'缺少目标方向'});
        if(!isNum(g.degrees)||g.degrees<=0||g.degrees>90)errors.push({path:p+'.degrees',code:'offset-degrees',message:'偏移角度必须大于 0 且不超过 90 度'});
        if(intent.base?.mode!=='edit')errors.push({path:'base.mode',code:'offset-base',message:'方向偏移必须基于当前姿势'});
      }
      if(g.type==='transfer_hand'&&(!['left','right'].includes(g.side)||intent.base?.mode!=='edit'))
        errors.push({path:p,code:'hand-transfer',message:'换手必须以当前姿势为基准，并指定原先做手势的一侧'});
      if (g.type === 'hand_height') {
        if (!['left', 'right'].includes(g.side)) errors.push({ path: p + '.side', code: 'hand-side', message: '请指定左手或右手' });
        if (!isNum(g.heightFraction) || Math.abs(g.heightFraction) > 2) errors.push({ path: p + '.heightFraction', code: 'hand-height', message: '手腕高度必须使用身高比例' });
        if (!['delta', 'absolute'].includes(g.heightMode)) errors.push({ path: p + '.heightMode', code: 'height-mode', message: '请区分相对高度与目标高度' });
        if (intent.base?.mode !== 'edit') errors.push({ path: 'base.mode', code: 'hand-height-base', message: '手腕高度调整必须基于当前姿势' });
      }
      if (g.type === 'joint') {
        if (!['left', 'right'].includes(g.side)) errors.push({ path: p + '.side', code: 'joint-side', message: '请指定人物自己的左侧或右侧' });
        if (!JOINT_AXES.includes(g.jointAxis)) errors.push({ path: p + '.jointAxis', code: 'joint-axis', message: '请指定支持的人体关节轴' });
        if (!Number.isFinite(g.degrees) || Math.abs(g.degrees) > 180) errors.push({ path: p + '.degrees', code: 'joint-degrees', message: '角度必须在 -180° 到 180° 之间' });
        if (!['delta', 'absolute'].includes(g.angleMode)) errors.push({ path: p + '.angleMode', code: 'joint-mode', message: '请区分相对调整量与目标角度' });
        if (intent.base?.mode !== 'edit') errors.push({ path: 'base.mode', code: 'joint-base', message: '单关节调整必须基于当前姿势' });
      }
      if (g.type === 'aim') {
        const eff = g.effector || {};
        if (!['hand', 'head'].includes(eff.kind)) errors.push({ path: p + '.effector.kind', code: 'effector', message: 'aim 目标只支持 hand 或 head' });
        if (eff.kind === 'hand' && !['left', 'right'].includes(eff.side)) errors.push({ path: p + '.effector.side', code: 'side', message: 'hand 目标必须给出 left 或 right' });
        const d = g.direction;
        const named = typeof d === 'string' && DIRECTIONS[d];
        if (!named && !isVec3(d)) errors.push({ path: p + '.direction', code: 'direction', message: 'direction 必须是命名方向或三分量向量' });
        if(g.towardDegrees!==undefined&&(eff.kind!=='hand'||!isNum(g.towardDegrees)||g.towardDegrees<0||g.towardDegrees>90))
          errors.push({path:p+'.towardDegrees',code:'aim-angle',message:'手臂相对方向角必须在 0–90 度之间'});
      }
      if (g.type === 'contact') {
        const eff = g.effector || {};
        if (eff.kind !== 'hand') errors.push({ path: p + '.effector.kind', code: 'effector', message: 'contact 目前只支持 hand 生效器' });
        if (!['left', 'right'].includes(eff.side)) errors.push({ path: p + '.effector.side', code: 'side', message: 'contact 必须给出左右手' });
        const t = g.target || {};
        if(g.gapCm!==undefined&&(!isNum(g.gapCm)||g.gapCm<0||g.gapCm>30))
          errors.push({path:p+'.gapCm',code:'contact-gap',message:'厘米间距范围为 0–30'});
        // lateralOffsetCm：沿**角色自身左右轴**平移接触点（正=角色左侧）。
        // 用途：中心部位（upper-chest、chin 等）左右手会锚到同一点，
        // 「双手捧杯」需要两手分开一个杯子那么宽 —— 没有这个偏移就必然并拢。
        if(g.lateralOffsetCm!==undefined&&(!isNum(g.lateralOffsetCm)||Math.abs(g.lateralOffsetCm)>25))
          errors.push({path:p+'.lateralOffsetCm',code:'contact-lateral',message:'左右偏移范围为 ±25 厘米'});
        if(eff.landmark!==undefined&&!CONTACT_EFFECTORS.includes(eff.landmark))
          errors.push({path:p+'.effector.landmark',code:'contact-effector',message:'请指定掌心、食指尖或指尖'});
        if (!CONTACT_PARTS.includes(t.part)) errors.push({ path: p + '.target.part', code: 'target-part', message: '不支持的身体接触部位: ' + t.part });
        if (!CENTRAL_CONTACT_PARTS.includes(t.part) && !['left', 'right'].includes(t.side)) errors.push({ path: p + '.target.side', code: 'target-side', message: '该接触部位必须给出左右侧' });
        if (t.part === 'wrist' && t.side === eff.side) errors.push({ path: p + '.target.side', code: 'self-wrist-contact', message: '一只手只能触及另一侧的手腕' });
        if (g.palmNormal !== undefined && !isVec3(g.palmNormal) && !(typeof g.palmNormal === 'string' && DIRECTIONS[g.palmNormal])) {
          errors.push({ path: p + '.palmNormal', code: 'palm', message: 'palmNormal 必须是命名方向或三分量向量' });
        }
      }
      if (g.type === 'turn') {
        if (!isNum(g.yawDegrees)) errors.push({ path: p + '.yawDegrees', code: 'yaw', message: 'turn 需要 yawDegrees（正=向角色自身左侧转）' });
        else if (Math.abs(g.yawDegrees) > 180) errors.push({ path: p + '.yawDegrees', code: 'yaw-range', message: 'yawDegrees 必须在 ±180 以内' });
        if (g.pivot !== undefined && !['pelvis', 'chest'].includes(g.pivot)) errors.push({ path: p + '.pivot', code: 'pivot', message: 'pivot 只能是 pelvis 或 chest' });
      }
      if (g.type === 'head') {
        for (const k of ['yawDegrees', 'tiltDegrees', 'nodDegrees']) if (g[k] !== undefined && (!isNum(g[k]) || Math.abs(g[k]) > 80)) errors.push({ path: p + '.' + k, code: 'head-range', message: k + ' 必须是 ±80 以内的数字' });
        if (g.yawDegrees === undefined && g.tiltDegrees === undefined && g.nodDegrees === undefined) errors.push({ path: p, code: 'head-empty', message: 'head 目标至少要给出 yaw/tilt/nod 之一' });
      }
      if(g.type==='cross_legged'&&g.frontLeg!==undefined&&!['left','right'].includes(g.frontLeg))
        errors.push({path:p+'.frontLeg',code:'cross-legged-side',message:'请选择左腿或右腿在前'});
      if (g.type === 'sit') {
        if (g.hipDegrees !== undefined && (!isNum(g.hipDegrees) || g.hipDegrees < 0 || g.hipDegrees > 120)) errors.push({ path: p + '.hipDegrees', code: 'sit-range', message: 'hipDegrees 必须在 0–120' });
        if (g.kneeDegrees !== undefined && (!isNum(g.kneeDegrees) || g.kneeDegrees < 0 || g.kneeDegrees > 160)) errors.push({ path: p + '.kneeDegrees', code: 'sit-range', message: 'kneeDegrees 必须在 0–160' });
        if (g.surface !== undefined && !['floor', 'seat'].includes(g.surface)) errors.push({ path: p + '.surface', code: 'sit-surface', message: 'surface 只能是 floor 或 seat' });
      }
      if (g.type === 'palm') {
        if (!['left', 'right', 'both'].includes(g.side)) errors.push({ path: p + '.side', code: 'side', message: 'palm 需要 left/right/both' });
        const d = g.direction;
        if (!isVec3(d) && !(typeof d === 'string' && DIRECTIONS[d])) errors.push({ path: p + '.direction', code: 'direction', message: 'palm.direction 必须是命名方向或三分量向量' });
      }
      if (g.type === 'gesture') {
        if (!GESTURES.includes(g.name)) errors.push({ path: p + '.name', code: 'gesture-name', message: '不支持的手势: ' + g.name + '（可用: ' + GESTURES.join('/') + '）' });
        if (g.side !== undefined && !['left', 'right', 'both'].includes(g.side)) errors.push({ path: p + '.side', code: 'side', message: '手势侧别只能是 left、right 或 both' });
      }
      if (g.type === 'hand_shape') {
        if (!HAND_SHAPES.includes(g.shape)) errors.push({ path: p + '.shape', code: 'hand-shape', message: '不支持的手型: ' + g.shape + '（可用: ' + HAND_SHAPES.join('/') + '）' });
        if (!['left', 'right', 'both'].includes(g.side)) errors.push({ path: p + '.side', code: 'side', message: '手型需要 left/right/both' });
      }
      if (g.type === 'spine') {
        const keys = ['forwardDegrees', 'sideDegrees', 'twistDegrees'];
        if (keys.every((k) => g[k] === undefined)) errors.push({ path: p, code: 'spine-empty', message: 'spine 目标至少要给出 forward/side/twist 之一' });
        if (g.forwardDegrees !== undefined && (!isNum(g.forwardDegrees) || g.forwardDegrees < -60 || g.forwardDegrees > 90)) errors.push({ path: p + '.forwardDegrees', code: 'spine-range', message: 'forwardDegrees 必须在 -60–90（正=前屈）' });
        if (g.sideDegrees !== undefined && (!isNum(g.sideDegrees) || Math.abs(g.sideDegrees) > 40)) errors.push({ path: p + '.sideDegrees', code: 'spine-range', message: 'sideDegrees 必须在 ±40（正=向角色自身左侧倾）' });
        if (g.twistDegrees !== undefined && (!isNum(g.twistDegrees) || Math.abs(g.twistDegrees) > 60)) errors.push({ path: p + '.twistDegrees', code: 'spine-range', message: 'twistDegrees 必须在 ±60' });
      }
      if (g.type === 'oscillate') {
        if (!OSCILLATE_TARGETS.includes(g.target)) errors.push({ path: p + '.target', code: 'oscillate-target', message: '不支持的摆动部位: ' + g.target + '（可用: ' + OSCILLATE_TARGETS.join('/') + '）' });
        if (!OSCILLATE_AXES.includes(g.axis)) errors.push({ path: p + '.axis', code: 'oscillate-axis', message: '不支持的摆动轴: ' + g.axis + '（可用: ' + OSCILLATE_AXES.join('/') + '）' });
        if (!isNum(g.amplitudeDeg) || g.amplitudeDeg < 2 || g.amplitudeDeg > 45) errors.push({ path: p + '.amplitudeDeg', code: 'oscillate-amplitude', message: 'amplitudeDeg 必须在 2–45' });
        if (!isNum(g.cycles) || g.cycles < 1 || g.cycles > 6 || Math.round(g.cycles) !== g.cycles) errors.push({ path: p + '.cycles', code: 'oscillate-cycles', message: 'cycles 必须是 1–6 的整数' });
        if (g.periodMs !== undefined && (!isNum(g.periodMs) || g.periodMs < 200 || g.periodMs > 4000)) errors.push({ path: p + '.periodMs', code: 'oscillate-period', message: 'periodMs 必须在 200–4000' });
      }
      if (g.type === 'locomotion') {
        if (!isNum(g.steps) || g.steps < 1 || g.steps > 8 || Math.round(g.steps) !== g.steps) errors.push({ path: p + '.steps', code: 'locomotion-steps', message: 'steps 必须是 1–8 的整数' });
        if (g.strideM !== undefined && (!isNum(g.strideM) || g.strideM < 0.05 || g.strideM > 0.8)) errors.push({ path: p + '.strideM', code: 'locomotion-stride', message: 'strideM 必须在 0.05–0.8' });
        if (g.periodMs !== undefined && (!isNum(g.periodMs) || g.periodMs < 200 || g.periodMs > 4000)) errors.push({ path: p + '.periodMs', code: 'locomotion-period', message: 'periodMs 必须在 200–4000' });
      }
      if (g.type === 'posture') {
        // Only the transitions this pipeline can actually verify are accepted; "lie" would need a
        // ground solver for root offset, which does not exist yet, so it is refused at the protocol.
        if (!POSTURE_TARGETS.includes(g.target)) errors.push({ path: p + '.target', code: 'posture-target', message: '不支持的姿态目标: ' + g.target + '（可用: ' + POSTURE_TARGETS.join('/') + '）' });
      }
    });
    if (!Array.isArray(intent.locks)) errors.push({ path: 'locks', code: 'locks', message: 'locks 必须是数组' });
    (intent.locks || []).forEach((l, i) => {
      const p = 'locks[' + i + ']';
      if (!LOCK_PARTS.includes(l.part)) errors.push({ path: p + '.part', code: 'lock-part', message: '不支持的锁定部位: ' + l.part });
      if (!LOCK_MODES.includes(l.mode)) errors.push({ path: p + '.mode', code: 'lock-mode', message: '不支持的锁定方式: ' + l.mode });
      if (l.part === 'foot' && !['left', 'right', 'both'].includes(l.side)) errors.push({ path: p + '.side', code: 'lock-side', message: '脚锁定必须说明左右侧' });
      if (l.tolerance !== undefined && (!isNum(l.tolerance) || l.tolerance <= 0 || l.tolerance > 0.2)) errors.push({ path: p + '.tolerance', code: 'lock-tolerance', message: '锁定容差必须是以身高为单位的正数，且不超过 0.2' });
    });
    if (!['fail', 'partial'].includes(intent.onConflict)) errors.push({ path: 'onConflict', code: 'conflict', message: 'onConflict 只能是 fail 或 partial' });
    // 协同声明：allowedParts / preserveParts / approxGoals
    // 声明错了要**明确报错**，不能让求解器替 AI 猜。
    const partList = (value, path) => {
      if (value === undefined || value === null) return [];
      if (!Array.isArray(value)) { errors.push({ path, code: 'parts-list', message: path + ' 必须是数组' }); return []; }
      value.forEach((part, i) => {
        if (typeof part !== 'string' || !COORDINATION_PARTS.includes(part))
          errors.push({ path: path + '[' + i + ']', code: 'part-name', message: '未知协同部位: ' + part + '（可用: ' + COORDINATION_PARTS.join('/') + '）' });
      });
      return value.filter((part) => typeof part === 'string' && COORDINATION_PARTS.includes(part));
    };
    partList(intent.allowedParts, 'allowedParts');
    partList(intent.preserveParts, 'preserveParts');
    if (intent.approxGoals !== undefined && intent.approxGoals !== null) {
      if (!Array.isArray(intent.approxGoals)) errors.push({ path: 'approxGoals', code: 'approx-list', message: 'approxGoals 必须是目标序号数组' });
      else intent.approxGoals.forEach((index, i) => {
        if (!Number.isInteger(index) || index < 0 || index >= intent.goals.length)
          errors.push({ path: 'approxGoals[' + i + ']', code: 'approx-index', message: 'approxGoals 只能填目标序号（0 到 ' + (intent.goals.length - 1) + '）' });
      });
    }
    if (intent.transition !== null && intent.transition !== undefined) {
      if (!isNum(intent.transition.durationMs) || intent.transition.durationMs < 0 || intent.transition.durationMs > 4000) {
        errors.push({ path: 'transition.durationMs', code: 'transition', message: '过渡时长必须在 0–4000 ms' });
      }
    }
    scanForbidden(intent.goals, 'goals', errors);
    scanForbidden(intent.locks, 'locks', errors);
    return { ok: errors.length === 0, errors, intent };
  }

  function normalize(raw) {
    const intent = Object.assign(emptyIntent(), raw);
    intent.tolerance = Object.assign(emptyIntent().tolerance, raw.tolerance || {});
    intent.goals = (intent.goals || []).map((g) => {
      const goal = Object.assign({}, g);
      if (goal.direction && typeof goal.direction === 'string') goal.directionVector = DIRECTIONS[goal.direction];
      else if (isVec3(goal.direction)) { const l = Math.hypot(...goal.direction) || 1; goal.directionVector = goal.direction.map((v) => v / l); }
      if (goal.palmNormal && typeof goal.palmNormal === 'string') goal.palmNormalVector = DIRECTIONS[goal.palmNormal];
      else if (isVec3(goal.palmNormal)) { const l = Math.hypot(...goal.palmNormal) || 1; goal.palmNormalVector = goal.palmNormal.map((v) => v / l); }
      if (goal.type === 'turn') { goal.pivot = goal.pivot || 'pelvis'; }
      if (goal.type === 'posture') { goal.target = goal.target || 'stand'; }
      if (goal.type === 'oscillate') { goal.target = goal.target || 'head'; goal.axis = goal.axis || 'yaw'; goal.periodMs = goal.periodMs === undefined ? 900 : goal.periodMs; }
      if (goal.type === 'locomotion') { goal.strideM = goal.strideM === undefined ? 0.25 : goal.strideM; goal.periodMs = goal.periodMs === undefined ? 700 : goal.periodMs; }
      if (goal.type === 'sit') { goal.hipDegrees = goal.hipDegrees === undefined ? 80 : goal.hipDegrees; goal.kneeDegrees = goal.kneeDegrees === undefined ? 85 : goal.kneeDegrees; goal.surface = goal.surface || 'floor'; }
      return goal;
    });
    intent.locks = (intent.locks || []).map((l) => Object.assign({ mode: 'world-position', tolerance: 0.02 }, l));
    if (intent.allowedParts !== undefined && intent.allowedParts !== null)
      intent.allowedParts = intent.allowedParts.filter((p) => typeof p === 'string');
    if (intent.preserveParts !== undefined && intent.preserveParts !== null)
      intent.preserveParts = intent.preserveParts.filter((p) => typeof p === 'string');
    if (intent.approxGoals !== undefined && intent.approxGoals !== null)
      intent.approxGoals = (intent.approxGoals || []).filter((n) => Number.isInteger(n));
    return intent;
  }

  // Questions that must be answered before execution rather than silently guessed.
  function clarifications(intent, context) {
    const ctx = context || {};
    const out = [];
    if ((intent.anatomy === 'viewer' || intent.anatomy === 'camera') && !ctx.camera) {
      out.push({ code: 'viewer-side-needs-camera', question: '你指的是画面左右的哪一侧？当前没有相机信息，无法把画面方向换算成角色自身的左右。', options: ['按角色自身的左右理解', '先确定相机方向再执行'] });
    }
    if ((intent.goals || []).some((g) => g.type === 'turn') && (intent.locks || []).some((l) => l.part === 'pelvis')) {
      out.push({ code: 'turn-with-pelvis-lock', question: '既要转身体又要锁骨盆：是只转胸部以上的躯干，还是允许骨盆跟着转？', options: ['只转躯干（胸以上）', '允许骨盆一起转'] });
    }
    const footLock = (intent.locks || []).find((l) => l.part === 'foot' && l.mode === 'world-position');
    const bigTurn = (intent.goals || []).some((g) => g.type === 'turn' && Math.abs(g.yawDegrees) > 90);
    if (footLock && bigTurn) {
      out.push({ code: 'big-turn-foot-lock', question: '转身超过 90 度同时锁脚，腿可能撑不到：可以先改锁脚为只锁接触，或允许脚跟着小范围移动。', options: ['只锁脚接触（允许小幅移动）', '允许移动骨盆绕脚转'] });
    }
    return out;
  }

  return {
    PROTOCOL, LENGTH_UNIT, DIRECTIONS, GOAL_TYPES, OFFSET_PARTS, JOINT_AXES, GESTURES, HAND_SHAPES, POSTURE_TARGETS, LOCK_PARTS, LOCK_MODES, CONTACT_PARTS, CENTRAL_CONTACT_PARTS, CONTACT_EFFECTORS, FRAMES, ANATOMY, COORDINATION_PARTS,
    emptyIntent, validate, normalize, clarifications, isVec3,
  };
});
