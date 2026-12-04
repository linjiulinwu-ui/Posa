// Semantic controls used by both the local page and the server.
// Two tiers: POSA_POSE_FIELDS = 人体常规活动度 (soft, default);
// POSA_POSE_HARD = 特技/极限 (only when the user explicitly asks 压到底/一字马/极限).
// Values are [min,max] in degrees. basis = 解剖学依据 for the 34-row table.
const soft = {
  bodyPitch: [-180,180], bodyRoll: [-180,180], bodyYaw: [-180,180], bodyLean: [-15,15],
  headYaw: [-80,80], headTilt: [-40,40], headNod: [-55,45],
  leftArmRaise: [-45,160], rightArmRaise: [-45,160], leftElbow: [0,150], rightElbow: [0,150],
  leftForearmTwist: [-90,90], rightForearmTwist: [-90,90],
  leftArmTwist: [-90,90], rightArmTwist: [-90,90],
  leftArmForward: [-60,170], rightArmForward: [-60,170],
  leftWristYaw: [-35,35], rightWristYaw: [-35,35],
  leftWristFlex: [-70,80], rightWristFlex: [-70,80],
  leftWrist: [-25,25], rightWrist: [-25,25],
  leftHip: [-25,120], rightHip: [-25,120],
  leftKnee: [0,140], rightKnee: [0,140],
  leftHipAbduct: [-30,45], rightHipAbduct: [-30,45],
  leftHipTwist: [-45,45], rightHipTwist: [-45,45],
  leftAnklePitch: [-20,50], rightAnklePitch: [-20,50],
  leftAnkleRoll: [-20,20], rightAnkleRoll: [-20,20],
  leftAnkleYaw: [-15,15], rightAnkleYaw: [-15,15],
  bodyForwardLean: [-30,45],
  pelvisPitch: [-15,30], pelvisRoll: [-15,15], pelvisYaw: [-35,35],
  spinePitch: [-25,45], spineRoll: [-25,25], spineYaw: [-40,40],
  upperChestPitch: [-20,35], neckPitch: [-45,45], neckYaw: [-60,60],
  leftShoulderLift: [-20,40], rightShoulderLift: [-20,40],
  leftShoulderForward: [-25,40], rightShoulderForward: [-25,40],
  leftHandCurl: [0,90], rightHandCurl: [0,90],
  leftFingerSpread: [0,25], rightFingerSpread: [0,25],
  leftThumbOppose: [0,60], rightThumbOppose: [0,60],
  bodyBend: [0,100],
  jawOpen: [0,35],
  leftScapulaRetract: [0,25], rightScapulaRetract: [0,25],
};
// per-finger joints: MCP 0-90, PIP 0-110, DIP 0-80; thumb CMC 0-70, MCP 0-50, IP 0-80
for (const side of ['left','right']) for (const f of ['Index','Middle','Ring','Little']) {
  soft[side+f+'MCP']=[0,90]; soft[side+f+'PIP']=[0,110]; soft[side+f+'DIP']=[0,80];
}
for (const side of ['left','right']) { soft[side+'ThumbCMC']=[0,70]; soft[side+'ThumbMCP']=[0,50]; soft[side+'ThumbIP']=[0,80]; }

const hard = {
  ...soft,
  bodyLean: [-25,25], headYaw: [-85,85], headTilt: [-50,50], headNod: [-60,50],
  leftArmRaise: [-50,180], rightArmRaise: [-50,180], leftElbow: [0,155], rightElbow: [0,155],
  leftForearmTwist: [-95,95], rightForearmTwist: [-95,95],
  leftArmTwist: [-95,95], rightArmTwist: [-95,95],
  leftArmForward: [-70,180], rightArmForward: [-70,180],
  leftWristFlex: [-80,90], rightWristFlex: [-80,90],
  leftWristYaw: [-40,40], rightWristYaw: [-40,40],
  leftHip: [-35,125], rightHip: [-35,125], leftKnee: [0,150], rightKnee: [0,150],
  leftHipAbduct: [-30,90], rightHipAbduct: [-30,90],
  leftHipTwist: [-55,55], rightHipTwist: [-55,55],
  leftAnklePitch: [-30,60], rightAnklePitch: [-30,60],
  leftAnkleRoll: [-30,30], rightAnkleRoll: [-30,30],
  leftAnkleYaw: [-25,25], rightAnkleYaw: [-25,25],
  bodyForwardLean: [-40,60], pelvisPitch: [-20,40], pelvisRoll: [-20,20], pelvisYaw: [-45,45],
  spinePitch: [-30,50], spineRoll: [-30,30], spineYaw: [-45,45],
  upperChestPitch: [-25,40], neckPitch: [-50,50], neckYaw: [-70,70],
  leftShoulderLift: [-25,50], rightShoulderLift: [-25,50],
  leftShoulderForward: [-30,45], rightShoulderForward: [-30,45],
  leftHandCurl: [0,100], rightHandCurl: [0,100],
  leftFingerSpread: [0,30], rightFingerSpread: [0,30],
  leftThumbOppose: [0,70], rightThumbOppose: [0,70],
  bodyBend: [0,120],
};
const basis = {
  headYaw: '颈椎旋转左右各 80°', headNod: '前屈 55°/后仰 45°', headTilt: '侧屈 40°',
  leftArmRaise: '肩外展 180°（常规 160°）', leftArmForward: '肩前屈 170°/后伸 60°',
  leftElbow: '肘屈 150°', leftForearmTwist: '前臂旋前旋后各 90°',
  leftWristFlex: '腕背伸 70°/掌屈 80°', leftWristYaw: '腕桡尺偏 35°',
  leftHip: '髋屈 120°/后伸 25°', leftKnee: '膝屈 140°',
  leftHipAbduct: '髋外展 45°（本骨架实测劈叉上限 90°/侧，合计约 177°）', leftHipTwist: '髋内外旋各 45°',
  leftAnklePitch: '踝背屈 20°/跖屈 50°', leftAnkleRoll: '踝内翻 20°', leftAnkleYaw: '踝旋转 15°',
  pelvisPitch: '骨盆前倾 15°/后倾 30°（80° 是髋屈误记）',
  spinePitch: '腰段前屈 45°, 后伸 25°', spineYaw: '腰段旋转 40°',
  neckPitch: '颈前屈 45°', neckYaw: '颈旋转 60°', upperChestPitch: '胸段前屈 35°',
  bodyForwardLean: '整体前倾 45°', bodyBend: '髋铰链弯腰 100°',
  jawOpen: '张口 35°', leftScapulaRetract: '肩胛后缩 25°',
};
globalThis.POSA_POSE_FIELDS = Object.freeze(soft);
globalThis.POSA_POSE_HARD = Object.freeze(hard);
globalThis.POSA_POSE_BASIS = Object.freeze(basis);
globalThis.POSA_LIMIT = (control, extreme) => (extreme && hard[control]) || soft[control];
globalThis.POSA_LIMIT_NOTE = (control, value) => {
  const s = soft[control]; if (!s) return '';
  const out = Math.max(s[0]-value, 0, value-s[1]);
  return out > 0 ? `人体常规 ${value<0?s[0]:s[1]}°，本次放到 ${value}°` : '';
};
