(() => {
  const select = (value, keys) => Object.fromEntries(keys.split(' ')
    .filter(key => value?.[key] != null).map(key => [key, value[key]]));
  const clip = (value, limit) => {
    const text = String(value ?? '');
    if (text.length <= limit) return text;
    const end = Math.max(text.lastIndexOf('。', limit), text.lastIndexOf('\n', limit));
    return text.slice(0, end > limit / 2 ? end + 1 : limit) + '…';
  };
  const round = value => JSON.parse(JSON.stringify(value, (_, item) =>
    typeof item === 'number' && Number.isFinite(item) ? Math.round(item * 10000) / 10000 : item));
  function sessionCandidate(entry) {
    return { ...select(entry, 'id turn request status hasPose character'),
      // restorable：这一轮能否原样恢复；poseFromTurn：恢复时实际用的是哪一轮写下的快照。
      restorable: entry.restorable ?? Boolean(entry.snapshot || entry.effective),
      ...select({ poseFromTurn: entry.poseFromTurn ?? (entry.snapshot ? entry.turn : entry.effectiveTurn) }, 'poseFromTurn'),
      ...(entry.reply ? { reply: clip(entry.reply, 140) } : {}) };
  }
  function candidate(entry) {
    return {
      ...select(entry, 'id label name category familyId posture status controlsPrecision'),
      ...select(entry.relevance, 'caveat needsAdjustment'),
      ...(entry.props?.contactPolicy ? { contactPolicy: entry.props.contactPolicy } : {}),
    };
  }
  function goals(rows) {
    return (rows || []).map(g => ({
      ...select(g, 'type side part targetSide status reason surfaceMeasurement ok verified maxErrorDegrees maxElbowDriftCm directionErrorDegrees handHeightH elbowHeightH normalizedDistance distanceCm distanceH maxReachH shortfallH coordinationDegrees gapCm residual error tolerance actual expected target requestedDegrees measuredDegrees requiredExtraParts'),
      ...select(g, 'anchorSource contactErrorH toleranceH'),
      ...(Number.isFinite(g.geometry?.distanceCm) ? { contactTargetErrorCm: g.geometry.distanceCm } : {}),
      ...(g.naturalness ? { naturalness: select(g.naturalness, 'wristTwistHeavy wristTwistDegrees') } : {}),
    }));
  }
  function motion(result) {
    return {
      ...select(result, 'ok status reason message version stateVersion committed requiredExtraParts questions errors'),
      ...(result?.goals ? { goals: goals(result.goals) } : {}),
      ...(result?.locks ? { locks: result.locks } : {}),
    };
  }
  function request(input, guidance) {
    const { app, conversation, execution, editing, retrievalMeta } = input;
    const changes = Object.entries(input.current || {}).filter(([, n]) => Number.isFinite(n) && Math.abs(n) > 0.1);
    const current = Object.fromEntries(changes.slice(0, 26));
    return {
      request: input.request,
      app: select(app, 'character characterId characterRig characterAssetVersion state model'),
      // turn 是用户看到的第几条消息；poseVersion 是身体版本号，两者不是一回事。
      ...(Number.isFinite(input.currentTurn) ? { currentTurn: input.currentTurn } : {}),
      history: (input.history || []).slice(-4).map(row => ({
        ...(Number.isFinite(row.turn) ? { turn: row.turn } : {}),
        user: clip(row.user, 380), reply: clip(row.reply, 160), poseVersion: row.poseVersion,
      })),
      ...(input.sessionMatches?.length ? { earlierSessionMatches: input.sessionMatches.map(sessionCandidate) } : {}),
      ...(input.userLocks?.length ? { userLocks: input.userLocks } : {}),
      ...(input.preferences?.length ? { preferences: input.preferences } : {}),
      ...(conversation ? { conversation: select(conversation, 'pendingQuestion acceptedPoseOption lastGoal lastRequestedGoal lastHandSide handHeights basePose lastResult') } : {}),
      ...(Object.keys(current).length ? { current: round(current) } : {}),
      ...(input.spatial ? { spatial: round(input.spatial) } : {}),
      ...(input.expression ? { expression: select(input.expression, 'id label available') } : {}),
      ...(editing ? { editing: select(editing, 'side kind lastOffset lastFrame lastControl activeHands') } : {}),
      ...(execution?.lastMotion ? { previousExecution: round(motion(execution.lastMotion)) }
        : execution?.status ? { previousExecution: select(execution, 'status check targets') } : {}),
      ...(input.reference ? { reference: input.reference } : {}),
      ...(input.referenceEvidence ? { referenceEvidence: input.referenceEvidence } : {}),
      ...(input.poseCandidates?.length ? { poseCandidates: input.poseCandidates.slice(0, 4).map(candidate) } : {}),
      ...(retrievalMeta ? { retrieval: select(retrievalMeta, 'empty emptyReason reasonKind fallbackUsed') } : {}),
      ...(guidance.length ? { executionGuidance: guidance } : {}),
    };
  }
  function changes(before, after) {
    if(!before||!after||before.version===after.version)return {};
    const out={};
    for(const [part,end] of Object.entries(after.parts)){
      const start=before.parts[part];
      if(!start)continue;
      const dot=Math.abs(start.q.reduce((sum,n,i)=>sum+n*end.q[i],0));
      const rotation=2*Math.acos(Math.min(1,dot))*180/Math.PI;
      const travel=Math.hypot(...end.p.map((n,i)=>n-start.p[i]))/after.height;
      if(rotation>=1||travel>=0.003)out[part]={rotationDeg:rotation,travelH:travel,
        ...(part.endsWith('Hand') ? {heightChangeH:(end.p[1]-start.p[1])/after.height} : {})};
    }
    return round(out);
  }
  function contradictedPreservation(text, measured) {
    const result=new Set();
    const label={leftHand:'左手',rightHand:'右手',leftUpperArm:'左上臂',rightUpperArm:'右上臂',
      leftLowerArm:'左前臂',rightLowerArm:'右前臂',leftFoot:'左脚',rightFoot:'右脚',head:'头',hips:'骨盆'};
    const remained='(?:没动|没有动|没有改变|没变|未动|不变|保持原位|保持原样)';
    for(const [part,change] of Object.entries(measured)){
      const word=label[part];
      if(!word)continue;
      const atPosition=new RegExp(word+'(?:腕)?(?:的位置|位置|仍在原位|留在原位)(?:保持不变|没动|不变|没挪|[，。！？]|$)');
      const bodyPart=part.endsWith('Arm')?'(?:'+word+'|'+word[0]+'(?:手臂|臂))':word;
      const didNotMove=new RegExp(bodyPart+'(?:腕)?(?:始终|依旧|完全|一点也|也|保持|都|仍然|原地)*'+remained);
      const sameOrientation=new RegExp(bodyPart+'(?:腕)?(?:的)?(?:原有|原来|原本|当前)?(?:手部姿态|姿态|姿势|方向|朝向|角度)'+remained);
      const both=part.endsWith('Hand')?/双手(?:都|也|仍然)*没(?:有)?动/.test(text):
        part.endsWith('Foot')?/双脚(?:都|也|仍然)*没(?:有)?动/.test(text):false;
      if(atPosition.test(text)&&change.travelH>0.03||
          sameOrientation.test(text)&&change.rotationDeg>15||
          (didNotMove.test(text)||both)&&(change.rotationDeg>15||change.travelH>0.03))result.add(word);
    }
    return [...result];
  }
  function toolResult(name, value) {
    if (name === 'apply_motion' || name === 'apply_pose' || name === 'plan_motion') {
      const result = value.result || value.check?.result;
      const best = result?.coordination?.solver?.bestCandidate;
      return round({
        ...select(value, 'status ok error reason nextPlanHint preview'),
        reply: clip(value.reply || value.check?.reply, 360),
        ...(result ? motion(result) : {}),
        ...(value.receipt ? { receipt: select(value.receipt, 'revision bodyInstanceId applied geometryVerified') } : {}),
        ...(result?.verification ? { verification: select(result.verification, 'verified reason maxErrorDegrees') } : {}),
        ...(best ? { bestCandidate: best } : {}),
        ...(value.check?.targets?.length ? { targets: value.check.targets } : {}),
        ...(result?.lockChecks ? { lockChecks: result.lockChecks } : {}),
        ...(value.change ? { change: value.change } : {}),
        ...(value.turnChange ? { turnChange: value.turnChange } : {}),
      });
    }
    if (name === 'inspect_mirror' && value.pose?.bones && !value.full) {
      return round({ ...select(value, 'status character version spatial ground mirrorStatus'), pose: select(value.pose, 'boneCount expression') });
    }
    if(name==='inspect_pose'&&!value.full&&value.controls){
      return round({
        ...select(value,'status controlsSource controlSpace idleMode expression spatial editing'),
        controls:Object.fromEntries(Object.entries(value.controls).filter(([,v])=>Math.abs(v)>0.1)),
        check:motion(value.check?.result||value.check),
        ...(value.turnChange ? {turnChange:value.turnChange} : {}),
      });
    }
    if(name==='capture_views')return select(value,'status version images imagesProvided posePreserved error reason');
    if ((name === 'search_poses' || name === 'pose_browse' || name === 'pose_random') && Array.isArray(value.poses)) {
      const pageSize = name === 'search_poses' ? 8 : value.poses.length;
      return { ...value, poses: value.poses.slice(0, pageSize).map(candidate) };
    }
    return value;
  }
  function session() {
    let number = 0;
    const turns = [];
    const stop = /(?:之前|刚才|刚刚|上一次|上一轮|那一次|那次|那版|那个|那张|当时|开头|最开始|前面|以前|给我|帮我|想要|回到|恢复|找回来|再来|找一下|找回|记得|看看|问过|摆过|回忆|原来|姿势|收藏)/g;
    const normalize = word => String(word ?? '').toLowerCase().replace(stop, '').replace(/[\p{P}\p{Z}]/gu, '');
    const bigrams = text => {
      const chars = [...text];
      return new Set(chars.slice(1).map((right, i) => chars[i] + right));
    };
    // 轮次号与用户在聊天里看到的消息顺序一致（停止、拒绝等不改身体的轮次也计数）。
    // effective：这一轮结束时画面上生效的姿势快照。本轮没写身体时沿用上一张快照，
    // 这样「回到第 N 轮那个姿势」指向的是第 N 轮时用户看到的姿势，而不是要求第 N 轮恰好写过身体。
    let baseline = null, baselineTurn = null;
    function reserve(user) {
      const turn = ++number;
      const entry = { id: 'S' + turn, turn, request: clip(user, 700), completed: false };
      turns.push(entry);
      return entry;
    }
    function complete(entry, reply, { status, snapshot, character } = {}) {
      if (!turns.includes(entry) || entry.completed) return false;
      Object.assign(entry, { reply: clip(reply, 500), status, character, snapshot,
        completed: true, hasPose: Boolean(snapshot) });
      // A stop can finish before the request it interrupted. Derive inherited poses
      // in submission order, including a write that survived the cancellation.
      let effective = baseline, effectiveTurn = baselineTurn;
      for (const row of turns) {
        if (!row.completed) continue;
        if (row.snapshot) { effective = row.snapshot; effectiveTurn = row.turn; }
        Object.assign(row, { effective, effectiveTurn });
      }
      while (turns.length > 320 && turns[0].completed) {
        const oldest = turns.shift();
        baseline = oldest.effective;
        baselineTurn = oldest.effectiveTurn;
      }
      return true;
    }
    function record(user, reply, options) {
      const entry = reserve(user);
      complete(entry, reply, options);
      return entry.turn;
    }
    // 按轮次号直接取：「第9轮」「第 9 轮」「9」「S9」「turn 9」都指同一轮。
    function turnOf(query) {
      const m = /^\s*(?:S|第|turn\s*|round\s*)?\s*(\d{1,4})\s*(?:轮|回合)?\s*$/i.exec(String(query ?? ''));
      return m ? Number(m[1]) : null;
    }
    function search(query, { onlyPoses = false, limit = 5 } = {}) {
      const text = String(query ?? '');
      const candidates = turns.filter(entry => entry.completed && (!onlyPoses || entry.hasPose));
      const queryText = normalize(text);
      const queryGrams = bigrams(queryText);
      const first = /开头|最早|最开始|first|beginning/i.test(text);
      const ordinal = turnOf(text) ?? (() => { const m = /第\s*(\d{1,4})\s*(?:轮|回合)/.exec(text); return m ? Number(m[1]) : null; })();
      if (ordinal != null) {
        const hit = turns.find(entry => entry.completed && entry.turn === ordinal);
        return hit ? [sessionCandidate(hit)] : [];
      }
      const named = /^(?:S\d+)$/i.test(text.trim()) ? text.trim().toUpperCase() : null;
      const ranked = candidates.map(entry => {
        const target = normalize(entry.request);
        const grams = bigrams(target);
        const direct = queryText.length > 1 && target.includes(queryText);
        const overlap = [...queryGrams].filter(gram => grams.has(gram)).length;
        const score = named ? (entry.id === named ? 100 : 0) : (direct ? 10 : 0) + overlap;
        return { entry, score };
      }).filter(item => item.score > 0 || (!named && queryGrams.size < 2));
      ranked.sort((a, b) => b.score - a.score || (first ? a.entry.turn - b.entry.turn : b.entry.turn - a.entry.turn));
      return ranked.slice(0, Math.max(1, Math.min(12, limit))).map(({entry}) => sessionCandidate(entry));
    }
    function find(id) {
      const ordinal = turnOf(id);
      return turns.find(entry => entry.completed &&
        (entry.id === String(id ?? '').trim().toUpperCase() || (ordinal != null && entry.turn === ordinal)));
    }
    return { record, reserve, complete, search,
      // 优先取该轮自己写入的快照；没有就取该轮结束时生效的快照。
      get: id => { const entry = find(id); return entry ? (entry.snapshot || entry.effective || undefined) : undefined; },
      entry: id => find(id),
      nextTurn: () => number + 1,
      clear() { turns.length = 0; number = 0; baseline = null; baselineTurn = null; } };
  }
  function lockState() {
    let bodyId, locks = [];
    function update(text, nextBodyId) {
      if (bodyId !== nextBodyId) locks = [];
      bodyId = nextBodyId;
      if (/随机(?:来)?[一1个]|(?:换|再来)(?:一)?个|重新摆|恢复待机|还原|重置|找回|恢复.*(?:收藏|那版|原先)/.test(text)) {
        locks = locks.filter(lock => lock.scope === 'session');
      }
      const { locks: additions = [], releasedLocks = [], positionEdits = [] } = window.POSA_REQUEST_CONSTRAINTS?.analyze(text) || {};
      // A request to move a named limb replaces a prior pose-local hold for that limb.
      const superseded = positionEdits.map(edit => ({ ...edit, poseOnly: true }));
      for (const release of releasedLocks.concat(superseded)) {
        locks = locks.flatMap(lock => {
          if (lock.part !== release.part || (release.poseOnly && lock.scope === 'session')) return [lock];
          if (release.side === 'both' || !lock.side || lock.side === release.side) return [];
          return lock.side === 'both' ? [{...lock,side:release.side==='left'?'right':'left'}] : [lock];
        });
      }
      const scope = /以后|接下来|一直|直到|后续/.test(text) ? 'session' : 'pose';
      const byPart = new Map(locks.concat(additions.map(lock=>({...lock,scope})))
        .map(lock=>[[lock.part,lock.side,lock.mode].join('/'),lock]));
      locks = [...byPart.values()];
      return locks.map(({scope, ...lock})=>lock);
    }
    return { update, clear() { locks = []; bodyId = undefined; } };
  }
  window.POSA_AGENT_CONTEXT = { request, toolResult, session, motion, lockState, changes, contradictedPreservation };
})();
