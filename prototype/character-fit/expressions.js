(() => {
  // 表情预设：优先读角色档案 character-profile.json 的 facialMorphs.presets（数据驱动，
  // 换角色只改档案不改代码）；档案没给就退回内置列表。
  // 每个预设的 weights 是 "morph 目标名 -> 权重"，应用前会先核对模型里是否真有这个 morph，
  // 缺哪个就报出来，绝不静默当成"已应用"。
  const builtinPresets = [
    { id: 'neutral', label: '自然', weights: {} },
    { id: 'smile', label: '微笑', weights: { smile: 1 } },
    { id: 'happy', label: '开心', weights: { smile: 1, blink_left: .25, blink_right: .25 } },
    { id: 'pout', label: '嘟嘴', weights: { pout: 1 } },
    { id: 'sad', label: '难过', weights: { sad_mouth: .8, brow_raise: .3 } },
    { id: 'gentle', label: '温柔', weights: { smile: .5, blink_left: .15, blink_right: .15 } },
    { id: 'angry', label: '生气', native: 'angry' },
    { id: 'surprised', label: '惊讶', native: 'surprised' },
    { id: 'eyes_closed', label: '闭眼', native: 'blink' },
    { id: 'wink_left', label: '左眼眨眼', native: 'blinkLeft' },
    { id: 'wink_right', label: '右眼眨眼', native: 'blinkRight' },
    { id: 'mouth_open', label: '张嘴', native: 'aa' },
  ];
  const prefix = 'Face_Blendshape.';
  const nativeWeights = {
    neutral: { Fcl_ALL_Neutral: 1 }, smile: { Fcl_MTH_Up: .7, Fcl_EYE_Joy: .15 }, happy: { Fcl_ALL_Joy: 1 },
    sad: { Fcl_ALL_Sorrow: 1 }, gentle: { Fcl_ALL_Fun: .5 }, pout: { Fcl_MTH_U: .8, Fcl_MTH_Small: .4 },
    angry: { Fcl_ALL_Angry: 1 }, surprised: { Fcl_ALL_Surprised: 1 }, eyes_closed: { Fcl_EYE_Close: 1 },
    wink_left: { Fcl_EYE_Close_L: 1 }, wink_right: { Fcl_EYE_Close_R: 1 }, mouth_open: { Fcl_MTH_A: 1 },
  };
  const facial = window.POSA_CHARACTER_PROFILE?.facialMorphs || {};
  const declared = Array.isArray(facial.presets) && facial.presets.length && typeof facial.presets[0] === 'object'
    ? facial.presets
    : null;
  const presets = declared || (facial.status === 'rebuilding-original-yuyu-face'
    ? builtinPresets.filter(p => p.id === 'neutral')
    : builtinPresets);
  const byId = new Map(presets.map(p => [p.id, p]));

  function apply(model, id) {
    const preset = byId.get(id);
    if (!preset) throw Error('未知表情');
    let changed = 0, nativeUsed = false, appliedWeights = {}, unique = new Set(), missing = [];
    model.traverse(m => {
      if (!m.isMesh || !m.morphTargetDictionary || !m.morphTargetInfluences) return;
      const native = Object.hasOwn(m.morphTargetDictionary, prefix + 'Fcl_ALL_Joy');
      if (preset.native && !native) throw Error('当前角色尚未接入成熟面部资产');
      const weights = native ? nativeWeights[id] : (preset.weights || {});
      nativeUsed ||= native;
      appliedWeights = weights || {};
      for (const [name, index] of Object.entries(m.morphTargetDictionary)) {
        const key = native ? name.replace(prefix, '') : name;
        m.morphTargetInfluences[index] = (weights && weights[key]) || 0;
        changed++; unique.add(name);
      }
    });
    if (!changed && id !== 'neutral') throw Error('当前角色没有表情形变资产');
    // 档案里声明了但模型里没有的 morph：如实报出来，不当成"已应用"
    if (!nativeUsed) {
      for (const name of Object.keys(appliedWeights || {})) {
        let found = false;
        model.traverse(m => {
          if (m.isMesh && m.morphTargetDictionary && Object.hasOwn(m.morphTargetDictionary, name)) found = true;
        });
        if (!found) missing.push(name);
      }
    }
    return {
      id, label: preset.label, weights: { ...appliedWeights },
      source: nativeUsed ? 'vrm-native-face' : changed ? 'legacy-procedural' : 'original-yuyu-face',
      morphChannels: unique.size, morphBindings: changed,
      missingMorphs: missing,
    };
  }
  window.POSA_EXPRESSIONS = { presets, apply };
})();
