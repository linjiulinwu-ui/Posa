// mock-agent.js — offline natural language → posa.motion-intent/1. No API key, no LLM, no network.
(function (root, factory) {
  const I = root.POSA_MOTION_INTENT || (typeof require === 'function' ? require('./intent.js') : null);
  const api = factory(I);
  root.POSA_MOCK_AGENT = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (I) {
  const CN_SIDE = { 左: 'left', 右: 'right' };
  const PART_WORDS = [['肩', 'shoulder'], ['膝', 'knee'], ['腰', 'waist'], ['头', 'head'], ['肘', 'elbow']];

  // A command can carry several clauses: 「手掌朝前，腿和左手别动」. The action clause and the
  // lock clause name different hands, so a side must be read from the clause it belongs to,
  // never from the whole sentence.
  function actionClause(text) {
    const parts = String(text || '').split(/[，,。；;！!？?]/);
    return parts[0] || '';
  }

  // Which hand was being worked on before this utterance? A continuation such as
  // 「再高一点」 carries no side at all, so the referent must come from the last intent.
  function previousHandSide(ctx) {
    const prev = ctx && ctx.previousIntent;
    if (!prev || !prev.goals || !prev.goals.length) return null;
    for (let i = prev.goals.length - 1; i >= 0; i--) {
      const g = prev.goals[i];
      if (g && g.effector && g.effector.kind === 'hand' && g.effector.side) return g.effector.side;
      if (g && g.type === 'palm' && g.side && g.side !== 'both') return g.side;
    }
    return null;
  }

  function sideOf(text) {
    if (/左/.test(text)) return 'left';
    if (/右/.test(text)) return 'right';
    return null;
  }
  function numberIn(text, fallback) {
    const m = text.match(/([0-9]+(?:\.[0-9]+)?)\s*(?:度|°)?/);
    return m ? parseFloat(m[1]) : fallback;
  }
  function partOf(text) {
    for (const [word, part] of PART_WORDS) if (text.includes(word)) return part;
    return null;
  }

  // A continuation phrase only says *how much* or *which way*, never which body part.
  // It is only a continuation when it has no explicit part of its own.
  function isContinuation(text) {
    if (!/(再|继续|更|再往|接着|然后)/.test(text)) return false;
    if (/(左手|右手|左臂|右臂|双手|手|头|腰|肩|膝|脚|腿)/.test(text)) return false;
    return /(高|低|快|慢|大|小|远|近|紧|松|一点|一些|点|些)/.test(text);
  }

  // How much the continuation adds. Explicit numbers win; otherwise a fixed step.
  function continuationDelta(text) {
    const m = text.match(/([0-9]+(?:\.[0-9]+)?)\s*(?:度|°|厘米|cm|毫米|mm)?/);
    if (m) {
      const n = parseFloat(m[1]);
      if (/(度|°)/.test(text)) return n;
      if (/(厘米|cm)/.test(text)) return n * 0.02;
      if (/(毫米|mm)/.test(text)) return n * 0.002;
    }
    if (/(低|下|慢|小|松|近)/.test(text)) return -0.06;
    return 0.08;
  }

  function parse(utterance, context) {
    const ctx = context || {};
    const text = String(utterance || '');
    const goals = [];
    const locks = [];
    const assumptions = [];
    const unresolved = [];
    const anatomy = /(画面|屏幕|镜头)/.test(text) ? 'viewer' : 'character';

    const turnM = text.match(/(左|右)\s*边?\s*转/);
    const turnHit = !!turnM && (/(身体|全身|整个人|转体|转身)/.test(text) || (!/头|手|臂|肩|腰/.test(text) && /\d|度/.test(text)));
    if (turnHit) {
      const side = CN_SIDE[turnM[1]];
      const degrees = numberIn(text, 30);
      const pivot = /(胸|上身|上半身)/.test(text) ? 'chest' : 'pelvis';
      if (!side) unresolved.push('turn-needs-side');
      goals.push({ type: 'turn', yawDegrees: side === 'right' ? -degrees : degrees, pivot });
    } else if (!/头|手|臂|肩|腰/.test(text) && /(转身|转半圈|转一圈|向左转|向右转)/.test(text)) {
      // Body-turn idioms without an explicit pivot/pivot word: 转身=180, 转半圈=180, 转一圈=360 (clamped), 向左/右转=90.
      const side = sideOf(text);
      const degrees = /转一圈/.test(text) ? 180 : /(转身|转半圈)/.test(text) ? 180 : 90;
      const pivot = /(胸|上身|上半身)/.test(text) ? 'chest' : 'pelvis';
      if (!side) assumptions.push('转身未说明方向，按角色自身左侧转');
      goals.push({ type: 'turn', yawDegrees: side === 'right' ? -degrees : degrees, pivot });
    }

    // Gaze phrases name a side but not the head joint: "看向左边" is a head yaw, not a hand aim.
    const gazeM = !/手|臂/.test(text) && text.match(/(?:看向|望向|瞧向|看)\s*(左边|右边|左侧|右侧)/);

    // A raising verb may sit on either side of the hand ("举起右手" / "右手举过头顶"), and it must
    // win over the head rule: "举过头顶" mentions 头 but asks for the hand.
    const raiseM = text.match(/(?:举起|抬高|抬起|举|抬|伸出|伸|指向)\s*(?:你的)?\s*(左手|右手|左臂|右臂|双臂|双手|手)/) ||
      text.match(/(左手|右手|左臂|右臂|双臂|双手|手)\s*(?:向|往)?\s*(?:上|上方|前|前方|侧|旁边)?\s*(?:举起|举|抬起|抬|伸出|伸|指向)/);

    // A contact phrase that names 头 ("右手摸头顶") is a hand target, not a head rotation.
    const bothHands = /(双手|两只手|双手都|两手|双臂|两条手臂|两手都)/.test(text);
const contactM = text.match(/(左手|右手|双手|两手|左臂|右臂)\s*(?:放到|放在|放|摸|碰|贴到|贴在|搭到|搭在|按到|按在)\s*(左边|右边|左|右)?\s*(肩膀|肩|膝盖|膝|腰|头|肘)/);

    // 摇头 is a repeated head yaw over time, not a held pose: it becomes a transient clip.
    const shakeM = /(摇摇头|摇头|晃晃头|晃头)/.test(text) && !raiseM && !contactM;
    if (shakeM) {
      const amp = numberIn(text, 20);
      goals.push({ type: 'oscillate', target: 'head', axis: 'yaw', amplitudeDeg: Math.min(45, Math.max(2, amp)), cycles: /(一|1)/.test(text) ? 1 : 2, periodMs: 900 });
    }

    // 走两步 needs a locomotion clip; the protocol has no root translation, so the clip steps in place
    // and says so instead of pretending the character travelled.
    const walkM = !shakeM && text.match(/(?:走|迈)\s*(?:一|两|二|三|四|几)\s*步/);
    if (walkM) {
      const n = /(?:一)\s*步/.test(walkM[0]) ? 1 : /(?:两|二)\s*步/.test(walkM[0]) ? 2 : /三\s*步/.test(walkM[0]) ? 3 : /四\s*步/.test(walkM[0]) ? 4 : 2;
      goals.push({ type: 'locomotion', steps: n, strideM: 0.25, periodMs: 700 });
    }

    if (!shakeM && !walkM && /头/.test(text) && !raiseM && !contactM && !/抬头看手|手放/.test(text)) {
      const side = sideOf(text);
      const degrees = numberIn(text, 15);
      const goal = { type: 'head' };
      if (/歪|倾|偏/.test(text)) { goal.tiltDegrees = side === 'right' ? degrees : -degrees; }
      else if (/低|点|俯/.test(text)) goal.nodDegrees = degrees;
      else if (/抬|仰/.test(text)) goal.nodDegrees = -degrees;
      else if (/转|看|回/.test(text)) { goal.yawDegrees = side === 'left' ? degrees : -degrees; }
      else { goal.tiltDegrees = side === 'right' ? degrees : -degrees; }
      if (!side && /歪|倾|偏/.test(text)) assumptions.push('歪头未说明方向，按角色自身左侧倾');
      else if (!side && !/低|点|抬|仰|俯/.test(text)) unresolved.push('head-needs-side');
      goals.push(goal);
    }

    if (gazeM && !/头/.test(text) && !raiseM && !contactM) {
      const side = gazeM[1].includes('左') ? 'left' : 'right';
      goals.push({ type: 'head', yawDegrees: side === 'left' ? 35 : -35 });
    }

    if (contactM) {
      const handSide = sideOf(contactM[1]);
      const part = partOf(contactM[3]);
      const namedSide = contactM[2] ? CN_SIDE[contactM[2].includes('左') ? '左' : '右'] : null;
      const sideFor = (side) => (namedSide ? namedSide : part === 'head' ? null : (side || 'left'));
      if (part !== 'head' && !namedSide) assumptions.push('未说明目标部位左右，按同侧处理');
      if (bothHands) {
        goals.push({ type: 'contact', effector: { kind: 'hand', side: 'left' }, target: { part, side: sideFor('left') } });
        goals.push({ type: 'contact', effector: { kind: 'hand', side: 'right' }, target: { part, side: sideFor('right') } });
      } else {
        goals.push({ type: 'contact', effector: { kind: 'hand', side: handSide }, target: { part, side: sideFor(handSide) } });
      }
    }

    // 叉腰 is a hand-to-waist contact with an existing primitive; no gesture vocabulary needed.
    if (/(叉腰|手叉在腰)/.test(text)) {
      if (bothHands || !sideOf(text)) {
        if (!bothHands) assumptions.push('叉腰未说明哪只手，按双手处理');
        goals.push({ type: 'contact', effector: { kind: 'hand', side: 'left' }, target: { part: 'waist', side: 'left' } });
        goals.push({ type: 'contact', effector: { kind: 'hand', side: 'right' }, target: { part: 'waist', side: 'right' } });
      } else {
        const s = sideOf(text);
        goals.push({ type: 'contact', effector: { kind: 'hand', side: s }, target: { part: 'waist', side: s } });
      }
    }

    if (!raiseM && !contactM && /(手臂|双手|两只手)\s*(?:放|垂)\s*(?:下来|下)?/.test(text) && !/叉腰/.test(text)) {
      goals.push({ type: 'aim', effector: { kind: 'hand', side: 'left' }, direction: 'down' });
      goals.push({ type: 'aim', effector: { kind: 'hand', side: 'right' }, direction: 'down' });
      assumptions.push('"把手臂放下来" 按双臂自然下垂处理');
    }

    if (!raiseM && !contactM && bothHands && /(放下|垂下|垂下来)/.test(text)) {
      goals.push({ type: 'aim', effector: { kind: 'hand', side: 'left' }, direction: 'down' });
      goals.push({ type: 'aim', effector: { kind: 'hand', side: 'right' }, direction: 'down' });
    }

    const aimDirM = text.match(/(左手|右手|左臂|右臂|双臂|手)\s*(?:朝|向|往)\s*(上|上方|前|前方|侧|旁边|下|下方|后|后方)/);
    if (!raiseM && !contactM && aimDirM) {
      const s2 = sideOf(aimDirM[1]);
      if (!s2 && !bothHands) unresolved.push('aim-needs-side');
      const direction = /(前)/.test(aimDirM[2]) ? 'up-forward' : /(侧|旁)/.test(aimDirM[2]) ? (s2 === 'left' ? 'up-left' : 'up-right') : /(后)/.test(aimDirM[2]) ? 'back' : /(下)/.test(aimDirM[2]) ? 'down' : 'up';
      if (bothHands) {
        goals.push({ type: 'aim', effector: { kind: 'hand', side: 'left' }, direction });
        goals.push({ type: 'aim', effector: { kind: 'hand', side: 'right' }, direction });
      } else {
        goals.push({ type: 'aim', effector: { kind: 'hand', side: s2 }, direction });
      }
    }

    if (raiseM && !contactM) {
      let handSide = bothHands ? null : sideOf(raiseM[1]);
      if (!handSide && !bothHands) {
        const s = sideOf(text);
        handSide = s;
      }
      if (!handSide && !bothHands) unresolved.push('aim-needs-side');
      const direction = /(前方|往前|向前)/.test(text) ? 'up-forward' : /(侧面|侧|旁)/.test(text) ? (handSide === 'left' ? 'up-left' : 'up-right') : 'up';
      if (bothHands) {
        goals.push({ type: 'aim', effector: { kind: 'hand', side: 'left' }, direction });
        goals.push({ type: 'aim', effector: { kind: 'hand', side: 'right' }, direction });
      } else {
        goals.push({ type: 'aim', effector: { kind: 'hand', side: handSide }, direction });
      }
    }

    // 下蹲与坐下必须分开：下蹲是**双脚支撑**的自身动作；坐下需要**座面**。
    // 以前两者都映射成同一个 goal（surface 恒为 floor），于是「下蹲」和「坐下」
    // 产出一模一样的结果，却能被分别宣称完成 —— 这是任务书 P1 点名的问题。
    const squatM = /(蹲下|蹲着|蹲)/.test(text);
    const sitM = !squatM && /(坐|坐下|坐着)/.test(text);
    if (squatM || sitM) {
      const hip = numberIn(text, squatM ? 80 : 85);
      const knee = /膝/.test(text) ? numberIn(text, squatM ? 85 : 90) : (squatM ? 85 : 90);
      // surface=floor → 双脚支撑的下蹲；surface=seat → 需要座面支撑（引擎没有椅子约束能力，
      // 执行器会如实报 seat-support-unverified / partial）
      goals.push({ type: 'sit', hipDegrees: Math.min(120, hip), kneeDegrees: knee, surface: squatM ? 'floor' : 'seat' });
    }

    const palmM = text.match(/(?:掌心|手心|手掌)\s*(?:朝|向)\s*(上|下|前|后|左|右)/);
    const pointOnlyM = text.match(/(?:指向|指|朝|往)\s*(左边|右边|左侧|右侧|上方|前方|下方|后方)/);
if (!raiseM && !contactM && pointOnlyM) {
  const dir = { 左边: 'up-left', 右侧: 'up-right', 右边: 'up-right', 左侧: 'up-left', 上方: 'up', 前方: 'up-forward', 下方: 'down', 后方: 'back' }[pointOnlyM[1]];
  assumptions.push('指向没有说明哪只手，按右手处理');
  goals.push({ type: 'aim', effector: { kind: 'hand', side: 'right' }, direction: dir });
}

if (palmM) {
      const dir = { 上: 'up', 下: 'down', 前: 'forward', 后: 'back', 左: 'character-left', 右: 'character-right' }[palmM[1]];
      // The palm side must be read from the action clause only. A later clause such as
      // 「左手别动」 names a different hand and must not steer this goal.
      const action = actionClause(text);
      let s = sideOf(action);
      if (!s) {
        // No side in the action clause: keep referring to the hand we were already working on.
        s = previousHandSide(ctx);
        if (s) assumptions.push('「' + text + '」未说明哪只手，沿用上一轮的' + (s === 'left' ? '左' : '右') + '手');
      }
      goals.push({ type: 'palm', side: s || 'both', direction: dir });
    }

    const footLockM = text.match(/(左脚|右脚|脚)\s*(?:保持|停在|留在|不动|别动|锁)/);
    if (footLockM) {
      const s = footLockM[1] === '左脚' ? 'left' : footLockM[1] === '右脚' ? 'right' : (sideOf(text) || 'both');
      locks.push({ part: 'foot', side: s, mode: 'world-position', tolerance: 0.02 });
    }
    if (/(骨盆|髋部|胯)\s*(?:保持|不动|别动|锁)/.test(text) || /(不要移动|别移动|不许动)\s*(骨盆|胯)/.test(text)) {
      locks.push({ part: 'pelvis', mode: 'world-position', tolerance: 0.02 });
    }
    // "腿别动" / "左手别动" / "腿和左手不要动" — the protected part must become an explicit
    // lock, otherwise "别动" is only a hint and the solver is free to move that limb.
    // The verb may sit before or after the body part, and several parts may share one
    // verb ("腿和左手别动"). Match a bounded window so unrelated clauses do not match.
    const VERB = '(保持|停在|留在|不动|别动|不要动|别移动|锁)';
    const legsProtected = new RegExp('(腿|双腿|膝盖|膝)[^。；;]{0,12}?' + VERB).test(text)
      || new RegExp(VERB + '[^。；;]{0,12}?(腿|双腿)').test(text);
    const leftHandProtected = new RegExp('(左手|左臂)[^。；;]{0,12}?' + VERB).test(text)
      || new RegExp(VERB + '[^。；;]{0,12}?(左手|左臂)').test(text);
    const rightHandProtected = new RegExp('(右手|右臂)[^。；;]{0,12}?' + VERB).test(text)
      || new RegExp(VERB + '[^。；;]{0,12}?(右手|右臂)').test(text);
    if (legsProtected) {
      locks.push({ part: 'foot', side: 'both', mode: 'world-position', tolerance: 0.02 });
      assumptions.push('「腿不动」按双腿世界位置锁定处理');
    }
    if (leftHandProtected) {
      locks.push({ part: 'hand', side: 'left', mode: 'world-position', tolerance: 0.02 });
      assumptions.push('「左手不动」按左手世界位置锁定处理');
    }
    if (rightHandProtected) {
      locks.push({ part: 'hand', side: 'right', mode: 'world-position', tolerance: 0.02 });
      assumptions.push('「右手不动」按右手世界位置锁定处理');
    }

    if (!goals.length) {
      const GESTURES = [['挥手', 'wave'], ['鼓掌', 'clap'], ['敬礼', 'salute'], ['抱拳', 'fist'], ['抱胸|交叉抱', 'cross'], ['握手', 'handshake'], ['比个?心', 'heart'], ['拳击|出拳|打一拳', 'punch']];
      for (const [re, name] of GESTURES) {
        if (new RegExp(re).test(text)) { goals.push({ type: 'gesture', name }); break; }
      }
      if (!goals.length && /(弯腰|鞠躬|前屈)/.test(text)) {
        const deg = Math.min(90, numberIn(text, /鞠/.test(text) ? 45 : 60));
        goals.push({ type: 'spine', forwardDegrees: deg });
      }
      if (!goals.length && /(站起来|起立|起身|站起)/.test(text)) {
        goals.push({ type: 'posture', target: 'stand' });
      }
      if (!goals.length && /(躺下|躺平|平躺|仰面躺)/.test(text)) {
        goals.push({ type: 'posture', target: 'lie' });
      }
    }

    // ---- continuation edits -------------------------------------------------
    // A follow-up like 「再高一点」 names no body part at all: it only says *how much*.
    // The referent has to come from the previous committed intent, otherwise the
    // phrase cannot be resolved and the request is correctly reported as unclear.
    // The continuation always produces an `edit` intent so the executor keeps the
    // current pose instead of resetting it.
    if (!goals.length && isContinuation(text) && ctx.previousIntent && ctx.previousIntent.goals && ctx.previousIntent.goals.length) {
      const prev = ctx.previousIntent.goals[ctx.previousIntent.goals.length - 1];
      const step = continuationDelta(text);
      if (prev.type === 'aim' && prev.effector && prev.effector.kind === 'hand') {
        // 「再高一点」 = push the same hand further along the same direction.
        const g = { type: 'aim', effector: { kind: 'hand', side: prev.effector.side }, direction: prev.direction || 'up' };
        const base = typeof prev.reachFraction === 'number' ? prev.reachFraction : 0.86;
        g.reachFraction = Math.min(0.99, base + step);
        goals.push(g);
        assumptions.push('「' + text + '」未说明部位与方向，沿用上一轮的手与方向继续调整');
      } else if (prev.type === 'contact' && prev.effector && prev.effector.kind === 'hand') {
        // 「再靠近一点」 on a contact goal: tighten the reach toward the same target.
        const g = { type: 'contact', effector: { kind: 'hand', side: prev.effector.side }, target: prev.target };
        if (typeof prev.tolerance === 'number') g.tolerance = Math.max(0.005, prev.tolerance * 0.5);
        goals.push(g);
        assumptions.push('「' + text + '」未说明部位与目标，沿用上一轮的手与目标继续调整');
      } else if (prev.type === 'head') {
        const g = { type: 'head' };
        const cur = prev.tiltDegrees || prev.yawDegrees || prev.nodDegrees || 0;
        const sign = cur < 0 ? -1 : 1;
        if (/歪|倾|偏/.test(text)) g.tiltDegrees = sign * (Math.abs(cur) + step);
        else if (/低|点|俯/.test(text)) g.nodDegrees = (prev.nodDegrees || 0) + step;
        else g.yawDegrees = (prev.yawDegrees || 0) + (prev.yawDegrees < 0 ? -step : step);
        goals.push(g);
        assumptions.push('「' + text + '」未说明部位，沿用上一轮的头部调整继续');
      } else if (prev.type === 'spine') {
        goals.push({ type: 'spine', forwardDegrees: Math.min(90, (prev.forwardDegrees || 0) + step) });
        assumptions.push('「' + text + '」沿用上一轮的躯干调整继续');
      } else if (prev.type === 'turn') {
        goals.push({ type: 'turn', yawDegrees: (prev.yawDegrees || 0) + (prev.yawDegrees < 0 ? -step : step), pivot: prev.pivot || 'pelvis' });
        assumptions.push('「' + text + '」沿用上一轮的身体转向继续');
      }
    }

    if (!goals.length) unresolved.push('no-action-understood');

    const editMode = ctx.mode === 'edit' || /(再|继续|这次只|只调|微调)/.test(text);
    const intent = {
      protocol: I.PROTOCOL,
      requestId: ctx.requestId || ('mock-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6)),
      character: { id: ctx.characterId || '' },
      base: { mode: editMode ? 'edit' : 'new', stateVersion: editMode ? (Number.isInteger(ctx.stateVersion) ? ctx.stateVersion : null) : null },
      frame: 'character',
      anatomy,
      goals,
      locks,
      onConflict: /(允许|可以|部分接受|尽量)/.test(text) ? 'partial' : 'fail',
      transition: null,
    };
    return { intent, assumptions, unresolved, utterance: text };
  }

  function understood(summary) {
    const s = summary || {};
    return {
      text: s.utterance,
      goals: (s.intent ? s.intent.goals : []).map((g) => g.type),
      locks: (s.intent ? s.intent.locks : []).map((l) => l.part + ':' + l.mode),
      assumptions: s.assumptions || [],
      unresolved: s.unresolved || [],
    };
  }

  return { parse, understood, version: 'mock-agent/1' };
});
