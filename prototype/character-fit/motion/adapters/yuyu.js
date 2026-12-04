// Adapter #1: the shipped Yuyu rig (55-bone skin-v1 and 129-joint 1.62 share J_Bip_* names).
(function (root, factory) {
  const A = root.POSA_RIG_ADAPTER || (typeof require === 'function' ? require('../rig-adapter.js') : null);
  const api = factory(A);
  (root.POSA_ADAPTERS = root.POSA_ADAPTERS || {}).yuyu = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (A) {
  const LIMITATIONS = [
    '1.62 资产为 129 关节：42 根 J_Secondary_*（头发/袖/丝带/裙）与 17 根 J_Adj_*（面部）不进入人体语义部位控制',
    '形变目标为 0，表情通道不可用，只能保持 neutral',
    '没有地面/座面接触求解：坐姿只声明为目标角度，不声明支撑已验证',
    '手掌方向用三点叉积实测，不复用绑定空间 Euler 角',
  ];

  function create(rig, options) {
    const o = options || {};
    // Checked on the original fish-girl mesh in its neutral stance, with both sides rendered.
    const jointRanges = o.characterId === 'posa-yuyu-original' && o.assetId === 'anime-girl-3d-model-clone1.glb'
      ? { 'hip-abduction': [-30, 50], 'ankle-dorsiflexion': [-50, 30] }
      : undefined;
    const has = (n) => rig.has(n);
    const list = (prefixes) => prefixes.filter(has);
    const roles = {
      hips: 'J_Bip_C_Hips', spine: 'J_Bip_C_Spine', chest: 'J_Bip_C_Chest', upperChest: 'J_Bip_C_UpperChest',
      neck: 'J_Bip_C_Neck', head: 'J_Bip_C_Head', jaw: has('J_Adj_Jaw') ? 'J_Adj_Jaw' : null,
      leftShoulder: 'J_Bip_L_Shoulder', leftUpperArm: 'J_Bip_L_UpperArm', leftLowerArm: 'J_Bip_L_LowerArm', leftHand: 'J_Bip_L_Hand',
      rightShoulder: 'J_Bip_R_Shoulder', rightUpperArm: 'J_Bip_R_UpperArm', rightLowerArm: 'J_Bip_R_LowerArm', rightHand: 'J_Bip_R_Hand',
      leftUpperLeg: 'J_Bip_L_UpperLeg', leftLowerLeg: 'J_Bip_L_LowerLeg', leftFoot: 'J_Bip_L_Foot', leftToes: 'J_Bip_L_ToeBase',
      rightUpperLeg: 'J_Bip_R_UpperLeg', rightLowerLeg: 'J_Bip_R_LowerLeg', rightFoot: 'J_Bip_R_Foot', rightToes: 'J_Bip_R_ToeBase',
    };
    Object.keys(roles).forEach((k) => { if (roles[k] && !has(roles[k])) roles[k] = null; });
    const chains = {
      left: {
        arm: { upper: 'J_Bip_L_UpperArm', upperEnd: 'J_Bip_L_LowerArm', lower: 'J_Bip_L_LowerArm', lowerEnd: 'J_Bip_L_Hand', hand: 'J_Bip_L_Hand' },
        leg: { upper: 'J_Bip_L_UpperLeg', upperEnd: 'J_Bip_L_LowerLeg', lower: 'J_Bip_L_LowerLeg', lowerEnd: 'J_Bip_L_Foot', foot: 'J_Bip_L_Foot', toe: 'J_Bip_L_ToeBase' },
      },
      right: {
        arm: { upper: 'J_Bip_R_UpperArm', upperEnd: 'J_Bip_R_LowerArm', lower: 'J_Bip_R_LowerArm', lowerEnd: 'J_Bip_R_Hand', hand: 'J_Bip_R_Hand' },
        leg: { upper: 'J_Bip_R_UpperLeg', upperEnd: 'J_Bip_R_LowerLeg', lower: 'J_Bip_R_LowerLeg', lowerEnd: 'J_Bip_R_Foot', foot: 'J_Bip_R_Foot', toe: 'J_Bip_R_ToeBase' },
      },
    };
    // Calibrated in character-profile.json: left +1, right -1. Both rest palm normals then face -Y (palms down).
    const palmFrames = {
      left: { index: 'J_Bip_L_Index1', middle: 'J_Bip_L_Middle1', little: 'J_Bip_L_Little1', hand: 'J_Bip_L_Hand', normalSign: 1 },
      right: { index: 'J_Bip_R_Index1', middle: 'J_Bip_R_Middle1', little: 'J_Bip_R_Little1', hand: 'J_Bip_R_Hand', normalSign: -1 },
    };
    const fingers = {};
    for (const side of ['left', 'right']) {
      const c = side === 'left' ? 'L' : 'R';
      fingers[side] = {
        thumb: ['1', '2', '3'].map((i) => 'J_Bip_' + c + '_Thumb' + i),
        index: ['1', '2', '3'].map((i) => 'J_Bip_' + c + '_Index' + i),
        middle: ['1', '2', '3'].map((i) => 'J_Bip_' + c + '_Middle' + i),
        ring: ['1', '2', '3'].map((i) => 'J_Bip_' + c + '_Ring' + i),
        little: ['1', '2', '3'].map((i) => 'J_Bip_' + c + '_Little' + i),
      };
    }
    const auxBones = rig.jointNames.filter((n) => /^J_Secondary_/.test(n));
    return A.createAdapter({
      rig, id: o.id || 'yuyu-j_bip', characterId: o.characterId || 'posa-girl-tripo-v1',
      assetId: o.assetId || 'posa-character-1.62.glb',
      roles, chains, palmFrames, fingers, auxBones, jointRanges,
      support: { handShapes: ['relaxed', 'open', 'fist', 'peace', 'point'], expressions: [], facialMorphs: 0, floorLock: 'unsupported', seatSupport: 'unsupported', footWorldLock: 'experimental' },
      limitations: LIMITATIONS,
    });
  }
  return { id: 'yuyu-j_bip', create, LIMITATIONS };
});
