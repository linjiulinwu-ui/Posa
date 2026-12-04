// Adapter #2: MPFB/MakeHuman 163-joint Posa_Master_Rig. Different names, proportions and units.
(function (root, factory) {
  const A = root.POSA_RIG_ADAPTER || (typeof require === 'function' ? require('../rig-adapter.js') : null);
  const api = factory(A);
  (root.POSA_ADAPTERS = root.POSA_ADAPTERS || {}).bodybase = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (A) {
  const LIMITATIONS = [
    '双段骨（upperarm02/lowerarm02/upperleg02/lowerleg02）与掌骨 metacarpal1-4、趾骨 toe1..5 不参与语义控制，由主段骨带动',
    '骨架单位是模型单位（身高 1.7514），语义长度一律按身高归一，绝不当作米',
    '手掌法线符号按“静止姿势掌心朝下”这条可测不变量标定，尚未做渲染视觉复核',
    '没有地面/座面接触求解：坐姿不声明支撑已验证',
    '身份是实验基础体型，不是鱼鱼外观，未生产采用',
  ];

  // fingers: MPFB finger1 = thumb (immediate parent is wrist); fingers 2-5 have metacarpals.
  function create(rig, options) {
    const o = options || {};
    const has = (n) => rig.has(n);
    const roles = {
      hips: 'root', spine: 'spine05', chest: 'spine03', upperChest: 'spine01', neck: 'neck01', head: 'head', jaw: 'jaw',
      leftShoulder: 'clavicle.L', leftUpperArm: 'upperarm01.L', leftLowerArm: 'lowerarm01.L', leftHand: 'wrist.L',
      rightShoulder: 'clavicle.R', rightUpperArm: 'upperarm01.R', rightLowerArm: 'lowerarm01.R', rightHand: 'wrist.R',
      leftUpperLeg: 'upperleg01.L', leftLowerLeg: 'lowerleg01.L', leftFoot: 'foot.L', leftToes: 'toe1-1.L',
      rightUpperLeg: 'upperleg01.R', rightLowerLeg: 'lowerleg01.R', rightFoot: 'foot.R', rightToes: 'toe1-1.R',
    };
    Object.keys(roles).forEach((k) => { if (roles[k] && !has(roles[k])) roles[k] = null; });
    const chains = {
      left: {
        arm: { upper: 'upperarm01.L', upperEnd: 'lowerarm01.L', lower: 'lowerarm01.L', lowerEnd: 'wrist.L', hand: 'wrist.L' },
        leg: { upper: 'upperleg01.L', upperEnd: 'lowerleg01.L', lower: 'lowerleg01.L', lowerEnd: 'foot.L', foot: 'foot.L', toe: 'toe1-1.L' },
      },
      right: {
        arm: { upper: 'upperarm01.R', upperEnd: 'lowerarm01.R', lower: 'lowerarm01.R', lowerEnd: 'wrist.R', hand: 'wrist.R' },
        leg: { upper: 'upperleg01.R', upperEnd: 'lowerleg01.R', lower: 'lowerleg01.R', lowerEnd: 'foot.R', foot: 'foot.R', toe: 'toe1-1.R' },
      },
    };
    // Sign chosen so the measured rest palm normal points down (-Y) on both sides, same invariant as the Yuyu rig.
    const palmFrames = {
      left: { index: 'finger2-1.L', middle: 'finger3-1.L', little: 'finger5-1.L', hand: 'wrist.L', normalSign: 1 },
      right: { index: 'finger2-1.R', middle: 'finger3-1.R', little: 'finger5-1.R', hand: 'wrist.R', normalSign: -1 },
    };
    const fingers = {};
    for (const side of ['left', 'right']) {
      const c = side === 'left' ? 'L' : 'R';
      const f = (n) => ['1', '2', '3'].map((i) => 'finger' + n + '-' + i + '.' + c);
      fingers[side] = { thumb: f(1), index: f(2), middle: f(3), ring: f(4), little: f(5) };
    }
    const used = new Set();
    Object.values(roles).forEach((v) => v && used.add(v));
    ['left', 'right'].forEach((s) => {
      Object.values(chains[s].arm).forEach((v) => used.add(v));
      Object.values(chains[s].leg).forEach((v) => used.add(v));
      Object.values(fingers[s]).forEach((arr) => arr.forEach((v) => used.add(v)));
    });
    const auxBones = rig.jointNames.filter((n) => !used.has(n));
    return A.createAdapter({
      rig, id: o.id || 'bodybase-mpfb', characterId: o.characterId || 'posa-adult-foundation-v1',
      assetId: o.assetId || 'body-base.glb',
      roles, chains, palmFrames, fingers, auxBones,
      support: { handShapes: ['relaxed', 'open', 'fist', 'peace', 'point'], expressions: [], facialMorphs: 6, floorLock: 'unsupported', seatSupport: 'unsupported', footWorldLock: 'experimental' },
      limitations: LIMITATIONS,
    });
  }
  return { id: 'bodybase-mpfb', create, LIMITATIONS };
});
