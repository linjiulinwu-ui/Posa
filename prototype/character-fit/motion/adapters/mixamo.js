// Adapter #3: the Mixamo rig used by the Tripo characters (mixamorig:* names).
// Same semantic contract as the Yuyu adapter: the executor never sees bone names,
// it sees roles (hips / spine / chest / arm chain / leg chain) and measured lengths.
(function (root, factory) {
  const A = root.POSA_RIG_ADAPTER || (typeof require === 'function' ? require('../rig-adapter.js') : null);
  const api = factory(A);
  (root.POSA_ADAPTERS = root.POSA_ADAPTERS || {}).mixamo = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (A) {
  const LIMITATIONS = [
    'Mixamo 骨架：mixamorig:Spine / Spine1 / Spine2 三段躯干，对应躯干前屈；mixamorig:Neck 单段颈部',
    '没有 J_Adj_* 面部骨与表情形变目标：表情只能保持 neutral',
    '手掌法线符号沿用与鱼鱼相同的静止不变量（掌心朝下），尚未做逐角色渲染复核',
    '没有地面/座面接触求解：躺姿只声明目标角度，落地点由渲染器按模型最低点计算',
  ];

  const BONE = {
    hips: 'mixamorig:Hips',
    spine: 'mixamorig:Spine', chest: 'mixamorig:Spine1', upperChest: 'mixamorig:Spine2',
    neck: 'mixamorig:Neck', head: 'mixamorig:Head',
    leftShoulder: 'mixamorig:LeftShoulder', leftUpperArm: 'mixamorig:LeftArm',
    leftLowerArm: 'mixamorig:LeftForeArm', leftHand: 'mixamorig:LeftHand',
    rightShoulder: 'mixamorig:RightShoulder', rightUpperArm: 'mixamorig:RightArm',
    rightLowerArm: 'mixamorig:RightForeArm', rightHand: 'mixamorig:RightHand',
    leftUpperLeg: 'mixamorig:LeftUpLeg', leftLowerLeg: 'mixamorig:LeftLeg',
    leftFoot: 'mixamorig:LeftFoot', leftToes: 'mixamorig:LeftToeBase',
    rightUpperLeg: 'mixamorig:RightUpLeg', rightLowerLeg: 'mixamorig:RightLeg',
    rightFoot: 'mixamorig:RightFoot', rightToes: 'mixamorig:RightToeBase',
  };

  function create(rig, options) {
    const o = options || {};
    const has = (n) => rig.has(n);
    const roles = Object.assign({ jaw: null }, BONE);
    Object.keys(roles).forEach((k) => { if (roles[k] && !has(roles[k])) roles[k] = null; });
    if (!roles.hips) throw new Error('mixamo 适配器：缺少 mixamorig:Hips');
    const chains = {
      left: {
        arm: { upper: 'mixamorig:LeftArm', upperEnd: 'mixamorig:LeftForeArm', lower: 'mixamorig:LeftForeArm', lowerEnd: 'mixamorig:LeftHand', hand: 'mixamorig:LeftHand' },
        leg: { upper: 'mixamorig:LeftUpLeg', upperEnd: 'mixamorig:LeftLeg', lower: 'mixamorig:LeftLeg', lowerEnd: 'mixamorig:LeftFoot', foot: 'mixamorig:LeftFoot', toe: 'mixamorig:LeftToeBase' },
      },
      right: {
        arm: { upper: 'mixamorig:RightArm', upperEnd: 'mixamorig:RightForeArm', lower: 'mixamorig:RightForeArm', lowerEnd: 'mixamorig:RightHand', hand: 'mixamorig:RightHand' },
        leg: { upper: 'mixamorig:RightUpLeg', upperEnd: 'mixamorig:RightLeg', lower: 'mixamorig:RightLeg', lowerEnd: 'mixamorig:RightFoot', foot: 'mixamorig:RightFoot', toe: 'mixamorig:RightToeBase' },
      },
    };
    for (const side of ['left', 'right']) {
      for (const kind of ['arm', 'leg']) {
        for (const key of Object.keys(chains[side][kind])) {
          const bone = chains[side][kind][key];
          if (!has(bone)) chains[side][kind][key] = null;
        }
      }
    }
    const palmFrames = {
      left: { index: 'mixamorig:LeftHandIndex1', middle: 'mixamorig:LeftHandMiddle1', little: 'mixamorig:LeftHandPinky1', hand: 'mixamorig:LeftHand', normalSign: 1 },
      right: { index: 'mixamorig:RightHandIndex1', middle: 'mixamorig:RightHandMiddle1', little: 'mixamorig:RightHandPinky1', hand: 'mixamorig:RightHand', normalSign: -1 },
    };
    for (const side of ['left', 'right']) {
      const f = palmFrames[side];
      if (!has(f.index) || !has(f.middle) || !has(f.little) || !has(f.hand)) palmFrames[side] = null;
    }
    const fingers = {};
    for (const side of ['left', 'right']) {
      const mix = side === 'left' ? 'Left' : 'Right';
      fingers[side] = {
        thumb: ['1', '2', '3'].map((i) => 'mixamorig:' + mix + 'HandThumb' + i),
        index: ['1', '2', '3'].map((i) => 'mixamorig:' + mix + 'HandIndex' + i),
        middle: ['1', '2', '3'].map((i) => 'mixamorig:' + mix + 'HandMiddle' + i),
        ring: ['1', '2', '3'].map((i) => 'mixamorig:' + mix + 'HandRing' + i),
        little: ['1', '2', '3'].map((i) => 'mixamorig:' + mix + 'HandPinky' + i),
      };
    }
    const auxBones = rig.jointNames.filter((n) => /_End$/.test(n));
    return A.createAdapter({
      rig, id: o.id || 'mixamo-mixamorig', characterId: o.characterId || 'posa-tripo-mixamo',
      assetId: o.assetId || 'tripo-mixamo.glb',
      roles, chains, palmFrames, fingers, auxBones,
      support: { handShapes: ['relaxed', 'open', 'fist', 'peace', 'point'], expressions: [], facialMorphs: 0, floorLock: 'unsupported', seatSupport: 'unsupported', footWorldLock: 'experimental' },
      limitations: LIMITATIONS,
    });
  }

  return { id: 'mixamo-mixamorig', create, LIMITATIONS, BONE };
});
