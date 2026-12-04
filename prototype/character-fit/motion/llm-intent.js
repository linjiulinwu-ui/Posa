// posa.llm-intent — the only pose interface a remote model may call.
// The model plans goals; the local executor solves, verifies and commits.
(function (root) {
  const PROTOCOL = 'posa.motion-intent/1';
  const vec3 = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };
  const side = { type: 'string', enum: ['left', 'right'] };
  // 方向词表**只留一份**：用 intent.js 的 DIRECTIONS。
  // 原来这里硬编码了一份，两份会漂移 —— 「朝镜头」加进了 DIRECTIONS 却没进这份，
  // 于是模型按 schema 生成的方向在 prepare() 时被判非法（实测 palm.direction 校验失败）。
  const direction = { anyOf: [
    { type: 'string', enum: Object.keys(root.POSA_MOTION_INTENT.DIRECTIONS) },
    vec3,
  ] };
  const goalSchema = {
    type: 'object',
    required: ['type'],
    properties: {
      type: { type: 'string', enum: root.POSA_MOTION_INTENT.GOAL_TYPES },
      side: { type: 'string', enum: ['left', 'right', 'both'] },
      part: { type: 'string', enum: root.POSA_MOTION_INTENT.OFFSET_PARTS },
      jointAxis: { type: 'string', enum: root.POSA_MOTION_INTENT.JOINT_AXES },
      degrees: { type: 'number', minimum: -180, maximum: 180 },
      angleMode: { type: 'string', enum: ['delta', 'absolute'] },
      heightFraction: { type: 'number', minimum: -2, maximum: 2 },
      heightMode: { type: 'string', enum: ['delta', 'absolute'] },
      effector: { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', enum: ['hand', 'head'] }, side,
        landmark: { type: 'string', enum: root.POSA_MOTION_INTENT.CONTACT_EFFECTORS } } },
      target: { anyOf: [{ type: 'object', additionalProperties: false, properties: { part: { type: 'string', enum: root.POSA_MOTION_INTENT.CONTACT_PARTS }, side } }, { type: 'string', enum: ['head', 'spine', 'stand', 'lie'] }] },
      direction,
      towardDegrees:{type:'number',minimum:0,maximum:90},
      palmNormal: direction,
      gapCm: { type: 'number', minimum: 0, maximum: 30 },
      yawDegrees: { type: 'number' }, tiltDegrees: { type: 'number' }, nodDegrees: { type: 'number' },
      pivot: { type: 'string', enum: ['pelvis', 'chest'] },
      frontLeg: side,
      hipDegrees: { type: 'number' }, kneeDegrees: { type: 'number' }, surface: { type: 'string', enum: ['floor', 'seat'] },
      name: { type: 'string', enum: root.POSA_MOTION_INTENT.GESTURES },
      // 手型（手指形状）：「比耶」「握拳」「指向」「手指张开」——与 gesture（空间手势）分开。
      shape: { type: 'string', enum: root.POSA_MOTION_INTENT.HAND_SHAPES },
      // 'heart' = 双手胸前大爱心；'finger-heart' = 单手指尖小爱心（拇指压食指）。两者视觉完全不同，必须分开。
      forwardDegrees: { type: 'number' }, sideDegrees: { type: 'number' }, twistDegrees: { type: 'number' },
      axis: { type: 'string', enum: ['yaw', 'pitch', 'tilt'] }, amplitudeDeg: { type: 'number' }, cycles: { type: 'integer' }, periodMs: { type: 'number' },
      steps: { type: 'integer' }, strideM: { type: 'number' }
    }
  };
  const schema = {
    type: 'object',
    additionalProperties: false,
    required: ['base', 'goals'],
    properties: {
      protocol: { type: 'string', enum: [PROTOCOL] },
      requestId: { type: 'string' },
      character: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } },
      base: { type: 'object', additionalProperties: false, required: ['mode'], properties: { mode: { type: 'string', enum: ['new', 'edit'] }, stateVersion: { type: 'integer' } } },
      frame: { type: 'string', enum: ['character','world'] },
      anatomy: { type: 'string', enum: ['character', 'viewer', 'camera'] },
      goals: { type: 'array', minItems: 1, maxItems: 8, items: goalSchema },
      locks: { type: 'array', maxItems: 4, items: { type: 'object', additionalProperties: false, required: ['part', 'mode'], properties: { part: { type: 'string', enum: ['foot', 'hand', 'pelvis', 'chest', 'head'] }, side: { type: 'string', enum: ['left', 'right', 'both'] }, mode: { type: 'string', enum: ['world-position', 'character-orientation', 'contact'] }, tolerance: { type: 'number' } } } },
      // 协同范围由**AI 声明**，求解器只执行声明：
      // allowedParts = 允许参与本次改动的部位；preserveParts = 必须保持不变的部位；
      // approxGoals = 允许只做到「近似」的目标序号（0 起）。
      allowedParts: { type: 'array', items: { type: 'string', enum: root.POSA_MOTION_INTENT.COORDINATION_PARTS }, description: '允许参与本次改动的身体部位。留空表示不额外限制。' },
      preserveParts: { type: 'array', items: { type: 'string', enum: root.POSA_MOTION_INTENT.COORDINATION_PARTS }, description: '本次必须保持不变的部位（例如用户说「上臂方向和肘部位置不变」时填 upper-arm.left 与 elbow.left）。' },
      approxGoals: { type: 'array', items: { type: 'integer' }, description: '允许只做到近似即可的目标序号（从 0 开始）。' },
      keepContacts: { type: 'boolean', description: 'On edit, retain the current verified hand contacts when changing head, torso or body orientation.' },
      transition: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['durationMs'], properties: { durationMs: { type: 'number' } } }] },
      onConflict: { type: 'string', enum: ['fail', 'partial'] }
    }
  };
  function tool() {
    return {
      type: 'function',
      function: {
        name: 'apply_motion',
        description: 'Execute semantic pose goals through the local skeleton solver. Send the intent object directly as arguments. Use edit mode to preserve the current pose. This is the ONLY channel that changes the body.',
        parameters: schema
      }
    };
  }
  function instructions() {
    return [
      'Use base.mode=edit for refinements and new for a new pose. The app binds omitted stateVersion and character to the state you are acting on. Omit allowedParts to allow coordination. Keep explicit locks, preserveParts and user constraints. Use onConflict=partial for separable goals when useful.',
      'Use anatomical sides unless the user specifies screen directions. For viewer axes use anatomy=viewer (+X screen right, +Y up, +Z toward lens); use frame=world for floor coordinates. Turn yaw is positive toward anatomical left. In edits head/spine goals are relative.',
      'joint: side, jointAxis, degrees, angleMode (absolute for 到N度, delta for 再N度). Shoulder elevation negative lowers it. hand_height: side, heightMode, heightFraction (±0.035 for a small relative change). transfer_hand: side of the original hand. hand_shape sets fingers, gesture is a whole-hand action. Palm goals rotate the palm independently; use direction=camera for toward the viewer.',
      'aim uses effector + direction; contact uses effector + target (their sides are independent). 托腮→jaw, 托下巴→chin, 扶腰/叉腰→waist, 扶膝→knee. Exact surface goals use landmark and optionally gapCm. sit surface=floor is a squat; use cross_legged for 盘腿. keepContacts=true retains verified contacts when editing head/spine/turn. For requested full 横叉 use legacy action=split_straddle on a supported rig.',
    ].join(' ');
  }
  function prepare(raw) {
    const api = root.POSA_MOTION_INTENT;
    if (!api) throw new Error('motion-intent-not-loaded');
    const value = raw && typeof raw === 'object' ? structuredClone(raw) : {};
    value.protocol = value.protocol || PROTOCOL;
    value.requestId = value.requestId || ('llm-' + Date.now() + '-' + Math.floor(Math.random() * 1e4));
    value.character = value.character || { id: (root.POSA_RELEASE && root.POSA_RELEASE.assetId) || 'character' };
    value.base = value.base || { mode: 'new' };
    value.frame = value.frame || 'character';
    value.anatomy = value.anatomy || 'character';
    value.locks = value.locks || [];
    value.onConflict = value.onConflict || 'fail';
    value.goals = value.goals || [];
    const intent = api.normalize ? api.normalize(value) : value;
    const result = api.validate ? api.validate(intent) : { ok: true, errors: [] };
    if (!result.ok) {
      // 错误文案要给模型**可诊断**的信息：哪一项不合格、为什么。
      // 旧文案只有 'invalid-intent: goals/goals' 这种路径串，模型看不懂就会原样重试。
      const detail = (result.errors || []).map((e) => (e.message || e.code || '未知') + '（位置 ' + (e.path || '?') + '）').join('；');
      const err = new Error('姿势意图校验未通过：' + (detail || '目标为空') + '。请按 schema 给出 goals 数组（参数就是 intent 本体，不要再包一层 {intent:…}）。');
      err.errors = result.errors;
      throw err;
    }
    return result.intent || intent;
  }
  function explicitJoint(text) {
    const parts = String(text || '').trim().split(/[，,；;。]/).map(value=>value.trim()).filter(Boolean);
    const actionIndex=parts.findIndex(value=>/^(?:请\s*)?(?:只)?(?:把|让)?[左右](?:上臂|手臂|肘|前臂|手腕|大腿|膝|脚踝|踝)/.test(value));
    const action=parts[actionIndex];
    const conditions=parts.filter((_,index)=>index!==actionIndex).filter(value=>
      !/^(?:允许做安全的近似|允许安全近似|可以做到安全范围内|把没做到的部分说清楚|但把没做到的部分说清楚|(?:其他|其余)关节(?:都)?(?:别主动改|别动|不要动|保持不变))[！!]?$/.test(value));
    if (!action || conditions.some(c => !/^(?:[左右]?(?:手臂|上臂|前臂|手腕|手|大腿|小腿|腿|脚|头|机位|镜头)|另一侧|其他部位|其余部位)(?:(?:和|与)[左右]?(?:手臂|上臂|前臂|手腕|手|大腿|小腿|腿|脚|头|机位|镜头))?(?:都)?(?:别动|不要动|不动|保持(?:不动|原样|原位|不变))[！!\s]*$/.test(c.trim()))) return null;
    const match = action.match(/^(?:请\s*)?(?:只)?(?:把|让)?([左右])(上臂|手臂|肘关节|肘|前臂|手腕|大腿|膝盖|膝|脚踝|踝关节)(?:再)?([^\d]+?)(到|至)?\s*(\d+(?:\.\d+)?)\s*(?:度|°)[！!]?$/);
    if (!match || Number(match[5]) > 180) return null;
    const [, side, part, movement, absolute, value] = match;
    const axes = {
      上臂: [['arm-flexion', /^(?:向)?前(?:方)?抬$/], ['arm-abduction', /^(?:向(?:身体)?(?:外侧|侧面)|侧)抬$|^外展$/]],
      肘: [['elbow-flexion', /^(?:弯|弯曲|屈|屈曲)$/]],
      前臂: [['forearm-supination', /^(?:向外旋转?|外旋|旋后)$/], ['forearm-supination', /^(?:向内旋转?|内旋|旋前)$/, -1]],
      手腕: [['wrist-flexion', /^(?:向手掌(?:方向)?(?:折|弯)|掌屈)$/], ['wrist-flexion', /^(?:向手背(?:方向)?(?:折|弯)|背伸)$/, -1]],
      大腿: [['hip-flexion', /^(?:向)?前(?:方)?抬$/], ['hip-abduction', /^(?:向(?:身体)?(?:外侧|侧面)|侧)抬$|^外展$/]],
      膝盖: [['knee-flexion', /^(?:弯|弯曲|屈|屈曲)$/]],
      脚踝: [['ankle-dorsiflexion', /^(?:向脚背(?:方向)?勾|背屈|勾脚)$/], ['ankle-dorsiflexion', /^(?:向脚尖(?:方向)?绷|跖屈|绷脚)$/, -1]],
    };
    const canonical = ({ 手臂: '上臂', 肘关节: '肘', 膝: '膝盖', 踝关节: '脚踝' })[part] || part;
    const axis = axes[canonical].find(([, pattern]) => pattern.test(movement));
    return axis ? { type: 'joint', side: side === '左' ? 'left' : 'right', jointAxis: axis[0],
      degrees: Number(value) * (axis[2] || 1), angleMode: absolute ? 'absolute' : 'delta' } : null;
  }
  function explicitDirectionOffset(text){
    const clauses=String(text||'').trim().split(/[，,。；;]/).map(s=>s.trim()).filter(Boolean);
    const motion=clauses.find(s=>/(?:人物自己|当前镜头|地面坐标|世界坐标)/.test(s));
    if(!motion||clauses.some(s=>s!==motion&&!/^(?:按现在的位置|从当前姿势开始|(?:镜头|机位|相机)(?:别跟着转|别动|保持不动|保持原位|保持不变))[！!]?$/.test(s)))return null;
    const m=/^(?:请)?(?:只)?(?:把|让)?([左右])?(上臂|手臂|胳膊|手掌|掌心|掌|手|头部|头|胸口|胸部|上身|躯干)(?:转向|朝向|朝|向|往)(人物自己|当前镜头|地面坐标|世界坐标)的?(左|右|前|后)(?:边|侧|方)?(?:伸|带|转|侧倾|倾|抬)?(?:大约|约)?\s*(\d+(?:\.\d+)?)\s*(?:度|°)[！!]?$/u.exec(motion);
    if(!m||Number(m[5])<=0||Number(m[5])>90)return null;
    const [,label,body,ref,toward,angle]=m;
    const part=/上臂|手臂|胳膊/.test(body)?'upper-arm':/掌/.test(body)?'palm':body==='手'?'hand':/头/.test(body)?'head':/胸/.test(body)?'chest':'torso';
    const side=label==='左'?'left':label==='右'?'right':undefined;
    if(['upper-arm','palm','hand'].includes(part)&&!side)return null;
    const anatomy=ref==='当前镜头'?'viewer':'character';
    const frame=ref==='地面坐标'||ref==='世界坐标'?'world':'character';
    const left=anatomy==='viewer'?-1:1;
    const direction={左:[left,0,0],右:[-left,0,0],前:[0,0,1],后:[0,0,-1]}[toward];
    return {frame,anatomy,goal:{type:'direction_offset',part,side,direction,degrees:Number(angle)}};
  }
  root.POSA_LLM_INTENT = { VERSION: 1, PROTOCOL: PROTOCOL, tool: tool, instructions: instructions, prepare: prepare, schema: schema, explicitJoint, explicitDirectionOffset };
})(typeof globalThis !== 'undefined' ? globalThis : this);
