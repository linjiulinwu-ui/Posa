// motion-executor.js — intent → solve → validate → atomic commit or rollback. No renderer objects.
(function (root, factory) {
  const has = typeof require === 'function';
  const I = root.POSA_MOTION_INTENT || (has ? require('./intent.js') : null);
  const S = root.POSA_SKELETON || (has ? require('./skeleton.js') : null);
  const api = factory(I, S);
  root.POSA_MOTION_EXECUTOR = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (I, S) {
  const RAD = Math.PI / 180;
  const DEG = 180 / Math.PI;
  const CONTACT_PASSES = 12;
  const CONTACT_GAP = 0.004; // palm centre sits this far outside the contact surface (height fractions)
  const COORD_STEP = 5;
  const COORD_MAX = 45;
  const PALM_TOLERANCE_DEG = 45;
  const WRIST_BEND_LIMIT = 75;
  const ELBOW_BEND_LIMIT = 150;
  const OFFSET_ROTATION_LIMITS = { head:85, chest:65, torso:60, palm:100, hand:150, 'upper-arm':175 };

  const clamp = (v) => Math.max(-1, Math.min(1, v));
  const r4 = (v) => (typeof v === 'number' && isFinite(v) ? Math.round(v * 10000) / 10000 : v);
  const angleBetween = (a, b) => Math.acos(clamp(S.vDot(S.vNorm(a), S.vNorm(b)))) * DEG;

  function quatTwist(q) {
    const w = clamp(q[3]);
    const degrees = 2 * Math.acos(w) * DEG;
    const s = Math.sqrt(Math.max(0, 1 - w * w));
    const axis = s < 1e-6 ? [0, 1, 0] : [q[0] / s, q[1] / s, q[2] / s];
    return { axis, degrees };
  }
  function boneDelta(fromWorld, toWorld, bone) {
    const q0 = fromWorld.quat.get(bone), q1 = toWorld.quat.get(bone);
    return quatTwist(S.qMul(q1, S.qConj(q0)));
  }

  function viewerToWorld(v, camera) {
    const pos = (camera && camera.position) || [0, 0, 3];
    const target = (camera && camera.target) || [0, 0, 0];
    const fwd = S.vNorm(S.vSub(target, pos));
    const right = S.vNorm(S.vCross(fwd, [0, 1, 0]));
    const up = S.vNorm(S.vCross(right, fwd));
    // viewer frame: +x screen right, +y screen up, +z toward the camera
    return S.vAdd(S.vAdd(S.vMul(right, v[0]), S.vMul(up, v[1])), S.vMul(fwd, -v[2]));
  }

  function resolveDirection(vec, intent, adapter, camera, world) {
    const unit = S.vNorm(vec);
    // anatomy='camera' 与 'viewer' 同义：都是**相对相机/观察者**的参考系。
    // 「掌心朝镜头」说的是相机方向，角色转身后它和「角色面朝的方向」不再一致。
    if (intent.anatomy === 'viewer' || intent.anatomy === 'camera') return S.vNorm(viewerToWorld(unit, camera || {}));
    const restDirection=adapter.charToWorld(unit);
    if(intent.frame==='world')return unit;
    if(!world)return restDirection;
    const hips=adapter.roles.hips;
    const rest=adapter.evaluate(null).quat.get(hips);
    const rotation=S.qMul(world.quat.get(hips),S.qConj(rest));
    return S.vNorm(S.qRotate(rotation,restDirection));
  }
  function bodyYawDeg(adapter, fromWorld, toWorld) {
    const c = adapter.chain('left', 'arm');
    const line = (w) => S.vNorm(S.vSub(w.pos.get(c.upper), w.pos.get(adapter.chain('right', 'arm').upper)));
    const a = line(fromWorld), b = line(toWorld), up = adapter.basis.up;
    return Math.atan2(S.vDot(S.vCross(a, b), up), S.vDot(a, b)) * DEG;
  }

  function legMetrics(adapter, world) {
    const out = {};
    for (const side of ['left', 'right']) {
      const c = adapter.chain(side, 'leg');
      const hip = world.pos.get(c.upper), knee = world.pos.get(c.lower), ankle = world.pos.get(c.lowerEnd);
      const thigh = S.vNorm(S.vSub(knee, hip)), shin = S.vNorm(S.vSub(ankle, knee));
      out[side] = {
        thighFromVerticalDegrees: r4(Math.acos(clamp(S.vDot(thigh, S.vMul(adapter.basis.up, -1)))) * DEG),
        kneeFlexionDegrees: r4(Math.acos(clamp(S.vDot(thigh, shin))) * DEG),
        ankleHeightH: r4(ankle[1] / adapter.heightUnits),
      };
    }
    return out;
  }

  function poleFor(adapter, side, extra) {
    const s = side === 'left' ? 1 : -1;
    return adapter.charToWorld(S.vNorm([s * 0.7, -0.45 + (extra || 0), -0.55]));
  }

  function wristBend(adapter,side,pose){
    const arm=adapter.chain(side,'arm');
    const world=adapter.evaluate(pose);
    const wrist=world.pos.get(arm.lowerEnd),elbow=world.pos.get(arm.lower);
    const hand=adapter.palmFrame(side,world).fingerDir;
    return angleBetween(S.vSub(wrist,elbow),hand);
  }

  function limitWristBend(adapter,side,pose){
    const arm=adapter.chain(side,'arm');
    const world=adapter.evaluate(pose);
    const wrist=world.pos.get(arm.lowerEnd),elbow=world.pos.get(arm.lower);
    const hand=adapter.palmFrame(side,world).fingerDir;
    const axis=S.vNorm(S.vSub(wrist,elbow));
    const angle=angleBetween(axis,hand);
    if(angle<=WRIST_BEND_LIMIT)return {rots:pose,correction:0,bend:angle};
    const cross=S.vCross(hand,axis);
    const rotationAxis=S.vLen(cross)>1e-5?S.vNorm(cross):S.vNorm(S.vCross(hand,adapter.basis.up));
    if(S.vLen(rotationAxis)<1e-5)return {rots:pose,correction:0,bend:angle};
    const correction=angle-WRIST_BEND_LIMIT;
    const rotation=S.qAxisAngle(rotationAxis,correction*RAD);
    const rots=adapter.rig.premulWorld(pose,world,arm.lowerEnd,rotation);
    return {rots,correction,bend:wristBend(adapter,side,rots)};
  }

  function solveAim(adapter, rots, goal, ctx) {
    const eff = goal.effector;
    const dirWorld = resolveDirection(goal.directionVector, ctx.intent, adapter, ctx.camera,ctx.baseWorld);
    if (eff.kind === 'head') {
      const bone=adapter.roles.head;
      const rest=adapter.evaluate(null).quat.get(bone);
      const before=adapter.evaluate(rots).quat.get(bone);
      const currentDirection=S.qRotate(S.qMul(before,S.qConj(rest)),adapter.basis.forward);
      const dirChar=adapter.worldToChar(dirWorld);
      const current=adapter.worldToChar(currentDirection);
      const yaw = Math.atan2(dirChar[0], dirChar[2]) * DEG;
      const pitch = Math.asin(clamp(dirChar[1])) * DEG;
      const yawDelta=(yaw-Math.atan2(current[0],current[2])*DEG+540)%360-180;
      const nodDelta=Math.asin(clamp(current[1]))*DEG-pitch;
      const next = adapter.headRotate(rots, { yawDegrees: Math.max(-80,Math.min(80,yawDelta)), nodDegrees: Math.max(-80,Math.min(80,nodDelta)) });
      const after=adapter.evaluate(next).quat.get(bone);
      const achieved=S.qRotate(S.qMul(after,S.qConj(rest)),adapter.basis.forward);
      const err = angleBetween(achieved, dirWorld);
      return {
        rots: next,
        result: { type: 'aim', status: err <= ctx.intent.tolerance.directionDegrees ? 'success' : 'partial', effector: 'head', requestedDirection: goal.direction, directionErrorDegrees: r4(err), achievedYawDegrees: r4(yaw), achievedPitchDegrees: r4(pitch) },
      };
    }
    const side = eff.side;
    const w = adapter.evaluate(rots);
    const chain=adapter.chain(side,'arm');
    const shoulder = w.pos.get(chain.upper);
    if(goal.towardDegrees!==undefined){
      const elbow=w.pos.get(chain.upperEnd);
      const initial=S.vNorm(S.vSub(elbow,shoulder));
      const tangent=S.vSub(dirWorld,S.vMul(initial,S.vDot(initial,dirWorld)));
      if(S.vLen(tangent)<1e-6)return {rots,result:{type:'aim',status:'unreachable',reason:'aim-reference-parallel',side}};
      const angle=goal.towardDegrees*RAD;
      const desired=S.vAdd(S.vMul(initial,Math.cos(angle)),S.vMul(S.vNorm(tangent),Math.sin(angle)));
      const solution=adapter.rig.aim(rots,chain.upper,chain.upperEnd,desired);
      const after=adapter.evaluate(solution.rots);
      const got=S.vNorm(S.vSub(after.pos.get(chain.upperEnd),after.pos.get(chain.upper)));
      const error=angleBetween(got,desired);
      return {rots:solution.rots,result:{type:'aim',status:error<=ctx.intent.tolerance.directionDegrees?'success':'partial',
        effector:'hand',side,requestedDirection:goal.direction,requestedDegrees:goal.towardDegrees,directionErrorDegrees:r4(error)}};
    }
    const reach = adapter.lengths(side, 'arm');
    const span = (reach.l1 + reach.l2) * (goal.reachFraction || 0.92);
    const target = S.vAdd(shoulder, S.vMul(dirWorld, span));
    const res = adapter.aimChain(side, 'arm', rots, target, poleFor(adapter, side));
    let out = res.rots;
    let palmErrorDegrees = null;
    if (goal.palmNormalVector) {
      const desired = resolveDirection(goal.palmNormalVector, ctx.intent, adapter, ctx.camera,ctx.baseWorld);
      const palm = adapter.setPalmNormal(side, out, desired);
      out = palm.rots;
      palmErrorDegrees = r4(palm.errorDegrees);
    }
    // feedback measures the whole arm (shoulder -> hand): that is what "raise this hand" asks for,
    // and it stays meaningful when the elbow bends, which the lower segment's direction is not.
    const wOut = adapter.evaluate(out);
    const hand = wOut.pos.get(adapter.chain(side, 'arm').hand);
    const shoulderOut = wOut.pos.get(adapter.chain(side, 'arm').upper);
    const err = angleBetween(S.vSub(hand, shoulderOut), dirWorld);
    const ok = res.reachable && err <= ctx.intent.tolerance.directionDegrees;
    return {
      rots: out,
      result: {
        type: 'aim', status: ok ? 'success' : (res.reachable ? 'partial' : 'unreachable'),
        effector: 'hand', side, requestedDirection: goal.direction,
        directionErrorDegrees: r4(err), reachable: res.reachable,
        targetErrorH: r4(res.error / adapter.heightUnits),
        handHeightH: r4(hand[1] / adapter.heightUnits),
        elbowHeightH: r4(res.midPoint[1] / adapter.heightUnits),
        palmErrorDegrees,
      },
    };
  }

  // lateralOffsetCm：沿**角色自身左右轴**平移接触点（正=角色左侧）。
  // 中心部位（upper-chest/chin/forehead 等）左右手锚到同一点，
  // 「双手捧杯」这种需要两手分开的姿势就没有办法表达（实测两手并拢 2.5cm）。
  function contactTargetPoint(adapter, part, targetSide, anchor, gapH, world, lateralOffsetCm) {
    const normal = anchor.normal;
    let base = anchor.point;
    if (lateralOffsetCm) {
      // 角色自身左右轴（不是世界 X：身体转过去时左右也跟着转）
      const axis = resolveDirection([1, 0, 0], { frame: 'character' }, adapter, null, world);
      base = S.vAdd(base, S.vMul(axis, (lateralOffsetCm / 165) * adapter.heightUnits));
    }
    if (part !== 'shoulder' || !targetSide || gapH <= CONTACT_GAP) {
      return S.vAdd(base, S.vMul(normal, gapH * adapter.heightUnits));
    }
    // For a hover above the shoulder, leave room on the outside of the neck.
    // A vertical offset from the upper shoulder surface puts the hand by the ear.
    const outward = resolveDirection([targetSide === 'left' ? 1 : -1, 0, 0],
      { frame: 'character' }, adapter, null, world);
    const tangent = S.vSub(outward, S.vMul(normal, S.vDot(outward, normal)));
    const direction = S.vNorm(S.vAdd(normal, S.vMul(S.vNorm(tangent), 1.3)));
    return S.vAdd(base, S.vMul(direction, gapH * adapter.heightUnits));
  }

  function contactSide(goal) {
    const part = goal.target.part;
    if (I.CENTRAL_CONTACT_PARTS.includes(part)) return null;
    return goal.target.side || (['knee','shoulder','waist','elbow','ear','wrist'].includes(part) ? goal.effector.side : undefined);
  }

  function solveContact(adapter, rots, goal, ctx) {
    const side = goal.effector.side;
    const part = goal.target.part;
    // 成对部位（腰/肩/膝/肘/耳/手腕）没给 side 时，用**动作手那一侧**兜底：
    // 「扶腰」自然是自己这一侧的手扶自己这一侧的腰。
    // 旧实现没有兜底 → target.side=undefined → anchorLocal 返回 null → contact-anchor-missing，
    // 用户看到的是「没有找到可验证的目标表面」（实测 2026-11-14：E06「轻扶腰」整回合失败）。
    const targetSide = contactSide(goal);
    const landmark=goal.effector.landmark||'palm';
    const isPalm=landmark==='palm';
    const surface=ctx.contactSurfaces?.[part+'.'+targetSide];
    const anchorFor=pose=>adapter.contactAnchor(part,targetSide,pose,surface);
    // 「接触点必须是外部物体表面」这个判定，对**角色自身**的部位不成立：
    // 额头、下巴、脸颊、耳朵、胸口、肩膀、腰、膝都是身体的一部分，
    // 它们用 rig 骨骼锚点推算位置，不需要场景里的接触面。
    // 旧判定把 central-contact 部位（除 head 外）也要求 surface →
    // 「手扶额头遮阳」「手托下巴」「手碰耳朵」这类高频摄影美姿全部报 unsupported
    // （实测 2026-11-14：226 条核心姿势里 10 条这样失败）。
    // jaw = 下颌线，和 chin/cheek 一样是**身体自己的部位**（托腮要撑的就是它）。
    // 漏了 jaw → 托腮被当成「去找外部物体表面」→ contact-surface-missing → 整条姿势不执行。
    const SELF_CONTACT_PARTS=['head','nose','chin','jaw','cheek','ear','forehead','back-of-head','upper-chest','shoulder','waist','knee','elbow'];
    const needsExternalSurface=goal.gapCm!==undefined||(!isPalm&&!SELF_CONTACT_PARTS.includes(part))||(!SELF_CONTACT_PARTS.includes(part));
    if(needsExternalSurface&&!surface)
      return {rots,result:{type:'contact',status:'unsupported',reason:'contact-surface-missing',part}};
    // Centimeter targets use the same 165 cm reference height as the character measurements.
    const gapH=goal.gapCm===undefined?CONTACT_GAP:goal.gapCm/165;
    if (!(adapter.capabilities().contactAnchors || []).some((a) => a.part === part)) {
      return { rots, result: { type: 'contact', status: 'unsupported', reason: 'contact-anchor-missing', part,
        supportedParts: (adapter.capabilities().contactAnchors || []).map((a) => a.part) } };
    }
    const reach = adapter.lengths(side, 'arm');
    const pointFor=pose=>adapter.contactEffector?.(side,landmark,pose)||(
      isPalm?(()=>{const frame=adapter.palmFrame(side,adapter.evaluate(pose));
        return {point:frame.palmCenter,normal:frame.normal,wrist:frame.hand,source:'palm-bone-landmark'};
      })():null);
    const restPoint=pointFor(rots);
    if(!restPoint)return {rots,result:{type:'contact',status:'unsupported',reason:'contact-effector-missing',part}};
    const handReach = S.vDist(restPoint.wrist, restPoint.point);
    const maxReach = reach.l1 + reach.l2 + handReach;
    const minimumReach=Math.sqrt(reach.l1**2+reach.l2**2+2*reach.l1*reach.l2*Math.cos(ELBOW_BEND_LIMIT*RAD));
    const H = adapter.heightUnits;
    const anchor0 = anchorFor(rots);
    if(!anchor0)return {rots,result:{type:'contact',status:'unsupported',reason:'contact-anchor-missing',part}};
    const w0 = adapter.evaluate(rots);
    const shoulder0 = w0.pos.get(adapter.chain(side, 'arm').upper);
    let distance = S.vDist(shoulder0, anchor0.point);
    let coordination = 0;
    let cur = rots;
    // Bounded torso coordination. Rotating the hips moves the target with the shoulder, so it cannot
    // shorten the gap; flexing the chest forward brings the shoulder down toward the knee while the
    // legs and feet stay exactly where they are, which keeps foot locks intact.
    const coordBone = adapter.roles.chest || adapter.roles.upperChest || adapter.roles.spine;
    let coordPart = coordBone === adapter.roles.chest ? 'chest' : (coordBone === adapter.roles.upperChest ? 'upperChest' : 'spine');
    // 躯干协调的适用部位：除了腿/腰/手腕，**头部附近的接触**也要能协调
    // （坐下之后肩膀下降，手够不到下颌 → 坐姿托腮会判 unreachable）。
    if (distance > maxReach * 0.995 && ['knee','waist','wrist','jaw','chin','cheek','ear','forehead','nose','upper-chest'].includes(part)) {
      const pivots=[[coordPart,coordBone]];
      // A lower spinal pivot brings the shoulder farther down without moving either leg.
      if(part==='knee'&&adapter.roles.spine&&adapter.roles.spine!==coordBone)
        pivots.push(['spine',adapter.roles.spine]);
      const reserve=part==='wrist'?Math.min(handReach*.35,adapter.heightUnits*.02):
        part==='knee'?Math.min(handReach*.25,adapter.heightUnits*.015):0;
      const limit=maxReach*.995-reserve;
      for(let deg=COORD_STEP;deg<=COORD_MAX&&distance>limit;deg+=COORD_STEP){
        for(const [pivot,bone] of pivots){
          if(!bone)continue;
          const moveAxis=part==='wrist'?
            S.vNorm(S.vCross(S.vSub(shoulder0,w0.pos.get(bone)),S.vSub(anchor0.point,shoulder0))):adapter.basis.left;
          if(S.vLen(moveAxis)<1e-5)continue;
          const trial=adapter.rotateWorld(rots,bone,moveAxis,deg*RAD);
          const wt=adapter.evaluate(trial);
          const at=part==='wrist'?anchor0:anchorFor(trial);
          const d=S.vDist(wt.pos.get(adapter.chain(side,'arm').upper),at.point);
          if(d<distance){distance=d;cur=trial;coordination=deg;coordPart=pivot;}
        }
      }
      if (distance > maxReach * 0.995) {
        return { rots, result: { type: 'contact', status: 'unreachable', reason: 'target-outside-reach', side, part, distanceH: r4(distance / H), maxReachH: r4(maxReach / H), shortfallH: r4((distance - maxReach) / H), coordinationDegrees: coordination, coordinationPart: coordPart } };
      }
    }
    const desiredPalm = isPalm&&goal.palmNormalVector ? resolveDirection(goal.palmNormalVector, ctx.intent, adapter, ctx.camera,ctx.baseWorld) : null;
    const orient=(pose,direction,bounded)=>{
      let next;
      if(isPalm)next=adapter.setPalmNormal(side,pose,direction).rots;
      else{
        const tip=pointFor(pose);
        const rotation=S.qFromUnitVectors(tip.normal,direction);
        next=adapter.rig.premulWorld(pose,adapter.evaluate(pose),adapter.chain(side,'arm').lowerEnd,rotation);
      }
      return bounded?limitWristBend(adapter,side,next):{rots:next,correction:0,bend:wristBend(adapter,side,next)};
    };
    let best = null;
    let target = null;
    const initialPose=cur;
    const attemptDirections=['shoulder','wrist'].includes(part)&&!isPalm?[.65,.35,1,0,-.45,-.8]:[.65,.35,1];
    const shoulderTip=part==='shoulder'&&!isPalm;
    const passesPerDirection=shoulderTip?8:4;
    const maxPasses=isPalm?CONTACT_PASSES:attemptDirections.length*passesPerDirection;
    const arm=adapter.chain(side,'arm');
    const candidate=(pose,effector,anchor,direction,bend)=>{
      const world=adapter.evaluate(pose);
      const elbowBend=hingeDegrees(arm,name=>world.pos.get(name));
      const delta=S.vSub(effector.point,anchor.point);
      const err=S.vDist(effector.point,contactTargetPoint(adapter,part,targetSide,anchor,gapH,world,goal.lateralOffsetCm))/H;
      const directionError=angleBetween(effector.normal,direction);
      const angleViolation=Math.max(0,elbowBend-ELBOW_BEND_LIMIT-.1,bend-WRIST_BEND_LIMIT-.1);
      const directionCost=isPalm?directionError/3000:0;
      const score=err+directionCost+Math.max(0,bend-60)/4000+angleViolation/90;
      return {rots:pose,score,bend,elbowBend,contactErrorH:err,directionError,point:effector.point,
        source:effector.source,anchorPoint:anchor.point,clearanceH:S.vDot(delta,anchor.normal)/H};
    };
    for (let pass = 0; pass < maxPasses; pass++) {
      if(!isPalm&&pass%4===0){target=null;cur=initialPose;}
      const anchor = part==='wrist'&&coordination?anchor0:anchorFor(cur);
      const baseline=adapter.evaluate(cur);
      const surfacePoint = contactTargetPoint(adapter,part,targetSide,anchor,gapH,baseline,goal.lateralOffsetCm);
      const desired = desiredPalm || S.vMul(anchor.normal, -1);
      const approach=S.vNorm(S.vSub(surfacePoint,adapter.landmark('shoulder.'+side,adapter.evaluate(cur))));
      const weight=attemptDirections[Math.floor(pass/passesPerDirection)%attemptDirections.length];
      const tangent=S.vNorm(S.vCross(anchor.normal,adapter.basis.forward));
      const goalNormal=isPalm?desired:weight>=0?S.vNorm(S.vAdd(S.vMul(desired,weight),S.vMul(approach,1-weight))):
        S.vNorm(S.vAdd(S.vMul(desired,1+weight),S.vMul(tangent,weight===-.45?-0.8:0.8)));
      const seed = pointFor(orient(cur,goalNormal,false).rots);
      let goalPoint = target || S.vSub(surfacePoint, S.vSub(seed.point, seed.wrist));
      const shoulder=baseline.pos.get(arm.upper);
      const directionToWrist=S.vSub(goalPoint,shoulder);
      if(S.vLen(directionToWrist)<minimumReach)goalPoint=S.vAdd(shoulder,S.vMul(S.vNorm(directionToWrist),minimumReach));
      const previousPole=S.vSub(baseline.pos.get(arm.upperEnd),baseline.pos.get(arm.upper));
      const alternatePole=shoulderTip&&pass%passesPerDirection>=4;
      const pole=alternatePole?adapter.charToWorld([side==='left'?.85:-.85,-.4,pass%4<2?.65:-.85]):
        pass%4<2?previousPole:poleFor(adapter,side,.2);
      const res = adapter.aimChain(side, 'arm', cur, goalPoint, pole);
      const oriented=orient(res.rots,goalNormal,true);
      const next = oriented.rots;
      const effector = pointFor(next);
      const anchorAfter = part==='wrist'&&coordination?anchor0:anchorFor(next);
      const surfaceAfter = contactTargetPoint(adapter,part,targetSide,anchorAfter,gapH,adapter.evaluate(next),goal.lateralOffsetCm);
      // A fingertip contact specifies a position. Its approach vector is a search seed,
      // while a palm contact can explicitly require a facing direction.
      const trial=candidate(next,effector,anchorAfter,isPalm?(desiredPalm||S.vMul(anchorAfter.normal,-1)):goalNormal,oriented.bend);
      if (!best || trial.score<best.score) best=trial;
      target = S.vAdd(effector.wrist, S.vSub(surfaceAfter, effector.point));
      cur = next;
      if (trial.contactErrorH <= ctx.intent.tolerance.contact * 0.25 && (!isPalm || trial.directionError <= PALM_TOLERANCE_DEG * 0.5)) break;
    }
    const tolerance = goal.gapCm===undefined&&isPalm?ctx.intent.tolerance.contact:Math.min(ctx.intent.tolerance.contact,0.012);
    // Refine the same-side shoulder reach when the wrist-position pass stalls near
    // the elbow limit. Only the reaching arm is free to move.
    if(shoulderTip&&side===targetSide&&surface?.skin&&best.contactErrorH>tolerance){
      const axes=[adapter.basis.left,adapter.basis.up,adapter.basis.forward];
      for(const degrees of [8,4,2]){
        for(const bone of [arm.upper,arm.lower,arm.lowerEnd]){
          for(const axis of axes){
            for(const sign of [-1,1]){
              const pose=adapter.rotateWorld(best.rots,bone,axis,sign*degrees*RAD);
              const limited=limitWristBend(adapter,side,pose);
              const effector=pointFor(limited.rots);
              const anchor=anchorFor(limited.rots);
              const trial=candidate(limited.rots,effector,anchor,S.vMul(anchor.normal,-1),limited.bend);
              if(trial.elbowBend<=ELBOW_BEND_LIMIT&&trial.bend<=WRIST_BEND_LIMIT+.01&&
                trial.clearanceH>=0&&trial.contactErrorH<best.contactErrorH&&trial.score<best.score){
                best=trial;
              }
            }
          }
        }
        if(best.contactErrorH<=tolerance)break;
      }
    }
    // The same wrist position can be reached with different elbow positions.
    // Try nearby elbow planes before settling for a hand close to its bend limit.
    if(best.bend>60&&best.contactErrorH<=tolerance&&best.elbowBend<=ELBOW_BEND_LIMIT){
      const seed=best;
      const world=adapter.evaluate(seed.rots);
      const shoulder=world.pos.get(arm.upper);
      const elbow=world.pos.get(arm.upperEnd);
      const wrist=world.pos.get(arm.lowerEnd);
      const armAxis=S.vNorm(S.vSub(wrist,shoulder));
      const pole=S.vSub(elbow,shoulder);
      const originalDirection=pointFor(seed.rots).normal;
      const isShoulder=part==='shoulder';
      const elbowOffsets=isShoulder?[-70,-50,-35,-18,18,35,50,70]:[-35,-18,18,35];
      const allowedDrift=isShoulder?0.004:0.0015;
      for(const elbowDegrees of elbowOffsets){
        const rotatedPole=S.qRotate(S.qAxisAngle(armAxis,elbowDegrees*RAD),pole);
        let goalPoint=wrist;
        let pose=seed.rots;
        for(let pass=0;pass<3;pass++){
          const solution=adapter.aimChain(side,'arm',pose,goalPoint,rotatedPole);
          const anchor=anchorFor(solution.rots);
          const direction=isPalm?(desiredPalm||S.vMul(anchor.normal,-1)):originalDirection;
          const oriented=orient(solution.rots,direction,true);
          pose=oriented.rots;
          const effector=pointFor(pose);
          const posedAnchor=anchorFor(pose);
          const trial=candidate(pose,effector,posedAnchor,direction,oriented.bend);
          const clearanceError=Math.abs(trial.clearanceH-seed.clearanceH);
          if(trial.bend<best.bend-2&&trial.elbowBend<=ELBOW_BEND_LIMIT&&
            trial.contactErrorH<=Math.min(tolerance,seed.contactErrorH+allowedDrift)&&
            clearanceError<=allowedDrift&&trial.clearanceH>=Math.min(0,seed.clearanceH)&&
            (!isPalm||trial.directionError<=Math.min(PALM_TOLERANCE_DEG,seed.directionError+5))){
            best=trial;
          }
          const surfacePoint=contactTargetPoint(adapter,part,targetSide,posedAnchor,gapH,adapter.evaluate(pose),goal.lateralOffsetCm);
          goalPoint=S.vAdd(effector.wrist,S.vSub(surfacePoint,effector.point));
        }
      }
    }
    const status = best.bend>WRIST_BEND_LIMIT+.1||best.elbowBend>ELBOW_BEND_LIMIT+.1?'unreachable':
      best.contactErrorH <= tolerance && (!isPalm || best.directionError <= PALM_TOLERANCE_DEG) ? 'success'
      : (best.contactErrorH <= tolerance * 2.5 && (!isPalm || best.directionError <= PALM_TOLERANCE_DEG * 1.6) ? 'partial' : 'unreachable');
    return {
      rots: best.rots,
      result: {
        type: 'contact', status, side, part, targetSide, landmark, gapCm:goal.gapCm, gapH, anchorSource:surface?'skinned-mesh':'bone-estimate',
        // 横向偏移要留在结果里：后面的接触复核要按同一个偏移算，否则会误判成「接触漂移」。
        lateralOffsetCm: goal.lateralOffsetCm === undefined ? null : goal.lateralOffsetCm,
        contactErrorH: r4(best.contactErrorH), toleranceH: tolerance,
        palmErrorDegrees: isPalm?r4(best.directionError):null, effectorDirectionErrorDegrees:r4(best.directionError),wristBendDegrees:r4(best.bend),
        elbowBendDegrees:r4(best.elbowBend),
        // **接触的几何实测**（复核阶段要靠它判断「贴住了没有」）。
        // 旧实现根本没给这一项 → 复核只能报 contact-surface-unmeasured
        // → 所有身体自接触（托腮/挡额头/碰耳朵）永远 partial（实测 2026-11-15）。
        geometry: {
          distanceCm: r4(best.contactErrorH * H * 100),
          localPenetrationCm: r4(Math.max(0, -(best.clearanceH || 0) * H * 100)),
          wristBendDegrees: r4(best.bend),
          elbowBendDegrees: r4(best.elbowBend),
          source: best.source || null,
          reference: 'solver-measured-effector-to-anchor',
        },
        coordinationDegrees: coordination, coordinationPart: coordPart,effectorSource:best.source,
        effectorPoint: best.point.map((v) => r4(v / H)),palmCenter:isPalm?best.point.map((v)=>r4(v/H)):undefined,
        anchor: best.anchorPoint.map((v) => r4(v / H)),
      },
    };
  }

  function solveTurn(adapter, rots, goal) {
    const r = adapter.turn(rots, goal.yawDegrees, goal.pivot);
    const before = adapter.evaluate(rots), after = adapter.evaluate(r.rots);
    const d = boneDelta(before, after, r.pivotBone);
    const achieved = d.degrees * S.vDot(d.axis, adapter.basis.up);
    const bodyYaw = bodyYawDeg(adapter, before, after);
    const err = Math.abs(achieved - goal.yawDegrees);
    return {
      rots: r.rots,
      result: {
        type: 'turn', status: err <= 0.5 ? 'success' : 'partial', pivot: goal.pivot, pivotBone: r.pivotBone,
        requestedYawDegrees: goal.yawDegrees, achievedYawDegrees: r4(achieved), bodyYawDegrees: r4(bodyYaw), yawErrorDegrees: r4(err),
      },
    };
  }

  function solveHead(adapter, rots, goal) {
    const before = adapter.evaluate(rots);
    const next = adapter.headRotate(rots, { yawDegrees: goal.yawDegrees || 0, tiltDegrees: goal.tiltDegrees || 0, nodDegrees: goal.nodDegrees || 0 });
    const after = adapter.evaluate(next);
    const d = boneDelta(before, after, adapter.roles.head);
    const up = adapter.basis.up, left = adapter.basis.left, fwd = adapter.basis.forward;
    const got = {
      yawDegrees: r4(d.degrees * S.vDot(d.axis, up)),
      tiltDegrees: r4(d.degrees * S.vDot(d.axis, fwd)),
      nodDegrees: r4(d.degrees * S.vDot(d.axis, left)),
    };
    const want = { yawDegrees: goal.yawDegrees || 0, tiltDegrees: goal.tiltDegrees || 0, nodDegrees: goal.nodDegrees || 0 };
    const err = Math.max(Math.abs(got.yawDegrees - want.yawDegrees), Math.abs(got.tiltDegrees - want.tiltDegrees), Math.abs(got.nodDegrees - want.nodDegrees));
    return {
      rots: next,
      result: { type: 'head', status: err <= 1 ? 'success' : 'partial', requested: want, achieved: got, maxErrorDegrees: r4(err) },
    };
  }

  function pelvisAxes(adapter, world) {
    const name=adapter.roles.hips;
    const q=S.qMul(world.quat.get(name),S.qConj(adapter.evaluate(null).quat.get(name)));
    return Object.fromEntries(['left','up','forward'].map(axis=>[axis,S.qRotate(q,adapter.basis[axis])]));
  }
  function legCrossing(adapter, world, frontLeg) {
    const axes=pelvisAxes(adapter,world);
    const hips = adapter.landmark('hips', world);
    const along = (point, axis) => S.vDot(S.vSub(point, hips), axis) / adapter.heightUnits;
    const legs = {};
    for (const side of ['left','right']) {
      const chain = adapter.chain(side, 'leg');
      const knee = world.pos.get(chain.lower), ankle = world.pos.get(chain.lowerEnd);
      const sign = side === 'left' ? 1 : -1;
      legs[side] = { kneeOut: r4(sign * along(knee, axes.left)),
        ankleAcross: r4(-sign * along(ankle, axes.left)),
        ankleForward: r4(along(ankle, axes.forward)) };
    }
    const back = frontLeg==='right'?'left':'right';
    const crossed = Object.values(legs).every(leg=>leg.kneeOut>.04&&leg.ankleAcross>.015)
      && legs[frontLeg].ankleForward > legs[back].ankleForward + .012;
    return { crossed, frontLeg, legs };
  }

  function solveCrossLegged(adapter, rots, goal, intent) {
    const frontLeg=goal.frontLeg||'right';
    const H=adapter.heightUnits;
    const world=adapter.evaluate(rots);
    const {left,up,forward}=pelvisAxes(adapter,world);
    const hip=adapter.landmark('hips',world);
    const base=adapter.sit(rots,{hipDegrees:78,kneeDegrees:125,ankleDegrees:0});
    let next=base;
    for(const side of ['left','right']){
      const sign=side==='left'?1:-1, front=side===frontLeg;
      const target=S.vAdd(hip,S.vAdd(S.vMul(left,-sign*H*.056),
        S.vAdd(S.vMul(up,-H*(front?.055:.044)),S.vMul(forward,H*(front?.173:.129)))));
      const pole=S.vAdd(S.vMul(left,sign),S.vAdd(S.vMul(forward,.38),S.vMul(up,.08)));
      const solved=adapter.aimChain(side,'leg',next,target,pole);
      if(!solved.reachable||solved.error/H>.012) return {rots,result:{type:'cross_legged',status:'unreachable',reason:'cross-legged-reach'}};
      next=solved.rots;
      const chain=adapter.chain(side,'leg');
      if(chain.toe){
        const toes=S.vAdd(S.vMul(left,-sign),S.vAdd(S.vMul(forward,.26),S.vMul(up,.16)));
        next=adapter.rig.aim(next,chain.foot,chain.toe,toes).rots;
      }
    }
    const respectsArms=intent?.base.mode==='new'&&!(intent.locks||[]).some(lock=>lock.part==='hand')&&
      !intent.goals.some(g=>['contact','gesture','palm','hand_height','transfer_hand'].includes(g.type)||
        g.effector?.kind==='hand'||g.type==='joint'&&/^(arm|shoulder|elbow|wrist|forearm)-/.test(g.jointAxis));
    if(respectsArms){
      const seated=adapter.evaluate(next);
      for(const side of ['left','right']){
        const sign=side==='left'?1:-1;
        const knee=seated.pos.get(adapter.chain(side,'leg').lower);
        const target=S.vAdd(S.vAdd(hip,S.vMul(S.vSub(knee,hip),.76)),
          S.vAdd(S.vMul(up,H*.11),S.vMul(forward,H*.045)));
        const pole=S.vAdd(S.vMul(left,sign),S.vMul(forward,-.5));
        const solved=adapter.aimChain(side,'arm',next,target,pole);
        if(solved.reachable&&solved.error/H<.012)next=solved.rots;
      }
    }
    const geometry=legCrossing(adapter,adapter.evaluate(next),frontLeg);
    return geometry.crossed?{rots:next,result:{type:'cross_legged',status:'partial',reason:'cross-legged-floor-unmeasured',...geometry}}
      : {rots,result:{type:'cross_legged',status:'unreachable',reason:'cross-legged-reach',...geometry}};
  }

  function solveSit(adapter, rots, goal) {
    const support = adapter.capabilities().support || {};
    const next = adapter.sit(rots, { hipDegrees: goal.hipDegrees, kneeDegrees: goal.kneeDegrees, ankleDegrees: goal.ankleDegrees || 0 });
    const measured = legMetrics(adapter, adapter.evaluate(next));
    const requested = { hipDegrees: goal.hipDegrees, kneeDegrees: goal.kneeDegrees };
    // 下蹲与坐下是两种不同的事，不能共用同一个结果：
    //   surface=floor → 双脚支撑的**下蹲**：骨盆下降、双脚不离地；
    //                 但引擎没有足部锁定（floorLock=unsupported），静态/动态平衡未验证 → 如实 partial
    //   surface=seat  → **坐下**：必须有座面支撑；引擎没有椅子/座面约束 → seatSupport=unsupported → 如实 partial
    if (goal.surface === 'seat') {
      const verified = support.seatSupport === 'verified';
      return {
        rots: next,
        result: {
          type: 'sit', status: verified ? 'success' : 'partial', surface: 'seat',
          reason: verified ? null : 'seat-support-unverified',
          requested, measured,
          notes: ['只设置髋/膝角度；座面支撑与地面接触没有求解器，不声明已支撑'],
        },
      };
    }
    return {
      rots: next,
      result: {
        type: 'squat', status: 'partial', surface: 'floor',
        reason: 'floor-balance-unverified',
        requested, measured,
        notes: ['双脚支撑的下蹲：只设置髋/膝角度；脚部锁定与动态平衡没有求解器，不声明已保持平衡'],
      },
    };
  }

  function solvePosture(adapter, rots, goal) {
    if (goal.target !== 'stand' && goal.target !== 'lie') {
      return { rots, result: { type: 'posture', target: goal.target, status: 'unsupported', reason: 'posture-target-unsupported' } };
    }
    if (goal.target === 'lie') {
      const r = adapter.posture(rots, { target: 'lie' });
      const world = adapter.evaluate(r.rots);
      const torso = S.vNorm(S.vSub(adapter.landmark('head', world), adapter.landmark('hips', world)));
      // lying down means the hips-to-head axis ends up horizontal: measured against the rig's own up axis,
      // not against world Y, so a tilted rig does not get a false verdict.
      const tilt = r4(Math.acos(clamp(S.vDot(torso, adapter.basis.up))) * DEG);
      const ok = Math.abs(tilt - 90) <= 10;
      return {
        rots: r.rots,
        result: {
          type: 'posture', target: 'lie', status: ok ? 'success' : 'partial',
          reason: ok ? null : 'lie-posture-shortfall',
          restoredBones: r.restored,
          torsoTiltDegrees: tilt,
          expectedTiltDegrees: 90,
          notes: ['垂直落位由渲染器按最低顶点贴地，不在求解器内声明'],
        },
      };
    }
    const before = legMetrics(adapter, adapter.evaluate(rots));
    const r = adapter.posture(rots, { target: 'stand' });
    const after = legMetrics(adapter, adapter.evaluate(r.rots));
    const rest = legMetrics(adapter, adapter.evaluate(adapter.rest()));
    const knee = Math.max(after.left.kneeFlexionDegrees, after.right.kneeFlexionDegrees);
    const thigh = Math.max(after.left.thighFromVerticalDegrees, after.right.thighFromVerticalDegrees);
    // standing is only claimed when the legs are actually straight and the ankles are back at their
    // rest height: a pose that leaves the feet lifted is not standing on the floor.
    const ankleDelta = Math.max(
      Math.abs(after.left.ankleHeightH - rest.left.ankleHeightH),
      Math.abs(after.right.ankleHeightH - rest.right.ankleHeightH));
    const restKnee = Math.max(rest.left.kneeFlexionDegrees, rest.right.kneeFlexionDegrees);
    const restThigh = Math.max(rest.left.thighFromVerticalDegrees, rest.right.thighFromVerticalDegrees);
    // compared against rest, not against 0: the rest pose itself is not perfectly straight on every rig
    const ok = knee <= restKnee + 3 && thigh <= restThigh + 3 && ankleDelta <= 0.01;
    return {
      rots: r.rots,
      result: {
        type: 'posture', target: 'stand', status: ok ? 'success' : 'partial',
        reason: ok ? null : 'stand-posture-shortfall',
        restoredBones: r.restored,
        kneeFlexionDegrees: knee,
        thighFromVerticalDegrees: thigh,
        restKneeFlexionDegrees: restKnee,
        restThighFromVerticalDegrees: restThigh,
        ankleHeightDeltaH: r4(ankleDelta),
        before,
      },
    };
  }

  function solvePalm(adapter, rots, goal, ctx) {
    const desired = resolveDirection(goal.directionVector, ctx.intent, adapter, ctx.camera,ctx.baseWorld);
    const sides = goal.side === 'both' ? ['left', 'right'] : [goal.side];
    let out = rots;
    const per = [];
    const requiredExtra = [];
    // 允许参与的部位：**AI 声明优先**（ctx.permission 来自 intent.allowedParts/preserveParts）；
    // 没声明时才用「掌心目标默认可以带前臂」。
    // 人体翻掌本来就要前臂自旋 —— 把前臂排除在外，等于逼求解器把 160° 全压在手骨上，
    // 画面上就是手腕拧断（实测 2026-11-15 水手制服：Hand 骨变化 167°，手腕明显变形）。
    // 但如果 **AI 不授权**前臂，就不许偷偷转前臂把误差凑成 0 —— 如实回报没做到。
    const declaredParts = Array.isArray(ctx.intent.allowedParts) && ctx.intent.allowedParts.length
      ? ctx.intent.allowedParts
      : (Array.isArray(goal.allowedParts) && goal.allowedParts.length ? goal.allowedParts : null);
    const permission = ctx.permission || null;
    for (const side of sides) {
      const arm = adapter.chain(side, 'arm');
      const forearmBone = arm.lower;
      const handBone = arm.lowerEnd;
      let forearmAllowed = true;
      let handAllowed = true;
      if (permission) {
        forearmAllowed = permission.allows(forearmBone) && !permission.preserves(forearmBone);
        handAllowed = permission.allows(handBone) && !permission.preserves(handBone);
      } else if (declaredParts) {
        forearmAllowed = declaredParts.includes('arm.' + side) || declaredParts.includes('forearm.' + side);
        handAllowed = declaredParts.includes('hand.' + side) || declaredParts.includes('arm.' + side);
      }
      const res = adapter.setPalmNormalCoordinated
        ? adapter.setPalmNormalCoordinated(side, out, desired, {
          allowedParts: declaredParts,
          allow: { forearm: forearmAllowed, wrist: handAllowed, hand: handAllowed },
        })
        : adapter.setPalmNormal(side, out, desired);
      out = res.rots;
      per.push({
        side,
        errorDegrees: r4(res.errorDegrees),
        startErrorDegrees: res.startErrorDegrees === undefined ? undefined : r4(res.startErrorDegrees),
        // 角度分配：前臂自旋 / 腕屈伸 / 手骨各承担多少
        allocation: res.allocation || null,
        // **姿态自然度**：腕骨与手骨在这两套骨架里是同一根骨，
        // 两者相加超过 ~90° 时画面上手腕会明显变形 —— 方向达标 ≠ 姿态自然。
        handBoneTotalDegrees: r4(Math.abs((res.allocation && res.allocation.wristFlexionDegrees) || 0)
          + Math.abs((res.allocation && res.allocation.handBoneDegrees) || 0)),
        participatingJoints: res.participatingJoints || null,
        // 哪些环节**没有授权**（AI 没让这些部位参与）
        notAuthorized: res.notAuthorized || null,
        // 肘部漂移：前臂自旋不该把肘挪走；肘动得多说明姿势不自然。
        elbowDriftCm: res.elbowDriftCm === undefined ? null : res.elbowDriftCm,
        wristDriftCm: res.wristDriftCm === undefined ? null : res.wristDriftCm,
        // 方向没做到时的**具体卡点**（哪一侧、还差多少、为什么）
        blocked: res.blocked || null,
      });
      // 没做到时，如实报告「需要哪些部位额外参与」——由 AI 决定扩大范围还是问用户。
      if (res.errorDegrees > 10 && !forearmAllowed) {
        requiredExtra.push({
          part: 'forearm.' + side,
          side,
          reason: '掌心翻转到目标方向需要同侧前臂自旋（supination）参与；当前计划没有授权该部位',
          residualErrorDegrees: r4(res.errorDegrees),
        });
      }
      if (res.errorDegrees > 10 && !handAllowed) {
        requiredExtra.push({
          part: 'hand.' + side,
          side,
          reason: '掌心翻转需要腕部与手骨参与；当前计划没有授权该部位',
          residualErrorDegrees: r4(res.errorDegrees),
        });
      }
    }
    const worst = Math.max(...per.map((p) => p.errorDegrees));
    const blocked = per.find((p) => p.blocked) || null;
    // 姿态自然度：腕+手骨累计超过 90° 就是「方向对、手腕拧」的姿势 —— 如实报出来。
    const worstHand = Math.max(...per.map((p) => p.handBoneTotalDegrees || 0));
    const naturalness = {
      handBoneTotalDegrees: r4(worstHand),
      wristTwistHeavy: worstHand > 90,
      note: worstHand > 90
        ? '掌心方向已达标，但腕部累计承担 ' + r4(worstHand) + '°（解剖上限约 90°），画面上手腕会明显变形。'
        : null,
    };
    return {
      rots: out,
      result: {
        type: 'palm',
        // **方向达标 ≠ 姿态自然**：只要有一侧是被硬凑出来的，就报 partial，
        // 并把卡点带给 AI（它该据此决定扩大协同范围或问用户）。
        status: worst <= 20 && !blocked ? 'success' : 'partial',
        direction: goal.direction, sides,
        palm: per, maxErrorDegrees: r4(worst),
        reason: (blocked && blocked.reason) ? blocked.reason
          : (requiredExtra.length ? 'coordination-part-not-authorized' : (blocked ? 'palm-direction-blocked' : null)),
        blocked,
        naturalness,
        // 需要额外部位参与（AI 据此决定扩大范围或问用户）
        requiredExtraParts: requiredExtra,
        // 回执要让 AI 看得见「谁转了多少、肘漂了多少」——
        // 方向达标不等于姿态自然。
        maxElbowDriftCm: r4(Math.max(...per.map((p) => p.elbowDriftCm || 0))),
        maxWristDriftCm: r4(Math.max(...per.map((p) => p.wristDriftCm || 0))),
      },
    };
  }

  function solveHandShape(adapter, rots, goal) {
    // 手型（手指形状）是**独立**的一等目标：它说的是手指本身是什么形状，
    // 不是手在空间里摆什么姿势（那是 gesture）。
    // 以前大脑没有这条路：语义核心里没有 hand_shape，旧 controls 通道又被收窄，
    // AI 说「比耶」时只能嘴上答应、实际一个工具都不调（实测 2026-11-15 50 题 #11）。
    // **分权不等于削权** —— 大脑的表达空间要完整。
    const shape = goal.shape;
    const sides = goal.side === 'both' ? ['left', 'right'] : [goal.side];
    let out = rots;
    const per = [];
    for (const side of sides) {
      let next;
      try { next = adapter.handShape(side, out, shape); }
      catch (err) {
        return { rots: out, result: { type: 'hand_shape', status: 'unsupported', reason: 'hand-shape-unsupported', error: String((err && err.message) || err) } };
      }
      // 量一下这只手的形状真的落到位没有：比一比各根手指骨相对原姿势转了多少。
      // 注意：adapter.diff() 收的是**姿势 Map**，不是世界对象 —— 这里直接比四元数。
      const before = adapter.evaluate(out);
      const after = adapter.evaluate(next);
      const moved = [];
      for (const [bone, q] of after.quat) {
        const b = before.quat.get(bone);
        if (!b || !q) continue;
        const d = Math.abs(q[0] * b[0] + q[1] * b[1] + q[2] * b[2] + q[3] * b[3]);
        const deg = 2 * Math.acos(Math.min(1, d)) * 180 / Math.PI;
        if (deg > 0.05) moved.push({ bone, degrees: deg });
      }
      per.push({ side, shape, fingersChanged: moved.length, bones: moved.map((d) => ({ bone: d.bone, degrees: r4(d.degrees) })).slice(0, 8) });
      out = next;
    }
    const changed = per.reduce((n, p) => n + p.fingersChanged, 0);
    return {
      rots: out,
      result: {
        type: 'hand_shape', shape, side: goal.side, status: 'success',
        hands: per, fingersChanged: changed,
        // 手型只需要动手指骨 —— 不需要前臂/上臂/肘。
        note: '手型只改变手指形状',
      },
    };
  }

  function solveGesture(adapter, rots, goal) {
    const r = adapter.gesture(goal.name, rots, { side: goal.side });
    if (!r.hands.length) return { rots, result: { type: 'gesture', status: 'unsupported', reason: 'gesture-requires-both-hands' } };
    const H = adapter.heightUnits;
    const hands = r.hands.map((h) => ({ side: h.side, errorH: r4(h.error / H), reachable: !!h.reachable, distanceH: r4(h.distance / H), maxReachH: r4(h.maxReach / H) }));
    const worst = hands.length ? Math.max(...hands.map((h) => h.errorH)) : 0;
    const reachable = hands.every((h) => h.reachable);
    const status = reachable && worst <= 0.03 ? 'success' : (reachable ? 'partial' : 'unreachable');
    return {
      rots: r.rots,
      result: {
        type: 'gesture', name: goal.name, side: goal.side || 'both', status, hands,
        maxErrorH: r4(worst),
        reason: status === 'success' ? null : (reachable ? 'hand-target-error-too-large' : 'hand-target-unreachable'),
        distanceH: status === 'unreachable' ? hands.map((h) => h.distanceH).join('/') : undefined,
        maxReachH: status === 'unreachable' ? hands.map((h) => h.maxReachH).join('/') : undefined,
      },
    };
  }

  function solveSpine(adapter, rots, goal) {
    const before = adapter.evaluate(rots);
    const r = adapter.spine(rots, { forwardDegrees: goal.forwardDegrees || 0, sideDegrees: goal.sideDegrees || 0, twistDegrees: goal.twistDegrees || 0 });
    const after = adapter.evaluate(r.rots);
    const top = r.bones[r.bones.length - 1];
    const qd = S.qMul(after.quat.get(top), S.qConj(before.quat.get(top)));
    const total = S.qAngle(qd, S.qIdentity()) * (180 / Math.PI);
    const w = qd[3] >= 0 ? 1 : -1;
    const ax = [qd[0] * w, qd[1] * w, qd[2] * w];
    const len = Math.hypot(ax[0], ax[1], ax[2]) || 1;
    const axis = [ax[0] / len, ax[1] / len, ax[2] / len];
    const fwd = r4(total * S.vDot(axis, adapter.basis.left));
    const side = r4(total * S.vDot(axis, adapter.basis.forward));
    const twist = r4(total * S.vDot(axis, adapter.basis.up));
    const requested = { forwardDegrees: goal.forwardDegrees || 0, sideDegrees: goal.sideDegrees || 0, twistDegrees: goal.twistDegrees || 0 };
    const achieved = { forwardDegrees: fwd, sideDegrees: side, twistDegrees: twist };
    const errors = Object.fromEntries(Object.keys(requested).map(axis => [axis, r4(Math.abs(achieved[axis] - requested[axis]))]));
    const err = Math.max(...Object.values(errors));
    return {
      rots: r.rots,
      result: {
        type: 'spine', segments: r.segments, bones: r.bones,
        requested, achieved, errors,
        forwardErrorDegrees: errors.forwardDegrees,
        status: err <= 3 ? 'success' : 'partial',
        reason: err <= 3 ? null : 'spine-bend-shortfall',
      },
    };
  }

  function solveGoal(adapter, rots, goal, ctx) {
    if(goal.type==='direction_offset')return solveDirectionOffset(adapter,rots,goal,ctx);
    if(goal.type==='transfer_hand'){
      const solution=adapter.transferHand?.(goal.side,rots);
      if(!solution)return {rots,result:{type:goal.type,status:'unsupported',reason:'hand-transfer-unavailable'}};
      const success=solution.errorH<=.025;
      return {rots:success?solution.rots:rots,result:{type:goal.type,status:success?'success':'unreachable',
        fromSide:solution.fromSide,toSide:solution.toSide,errorH:r4(solution.errorH),reason:success?null:'hand-transfer-error'}};
    }
    if (goal.type === 'hand_height') return solveHandHeight(adapter, rots, goal);
    if (goal.type === 'joint') return solveJoint(adapter, rots, goal,ctx.intent);
    if (goal.type === 'aim') return solveAim(adapter, rots, goal, ctx);
    if (goal.type === 'contact') return solveContact(adapter, rots, goal, ctx);
    if (goal.type === 'turn') return solveTurn(adapter, rots, goal);
    if (goal.type === 'head') return solveHead(adapter, rots, goal);
    if (goal.type === 'sit') return solveSit(adapter, rots, goal);
    if(goal.type==='cross_legged')return solveCrossLegged(adapter,rots,goal,ctx.intent);
    if (goal.type === 'palm') return solvePalm(adapter, rots, goal, ctx);
    if (goal.type === 'gesture') return solveGesture(adapter, rots, goal);
    if (goal.type === 'hand_shape') return solveHandShape(adapter, rots, goal);
    if (goal.type === 'spine') return solveSpine(adapter, rots, goal);
    if (goal.type === 'posture') return solvePosture(adapter, rots, goal);
    return { rots, result: { type: goal.type, status: 'unsupported', reason: 'goal-type-unsupported' } };
  }

  function offsetTarget(adapter, goal, world, restWorld) {
    const part=goal.part;
    if(part==='palm'){
      const bone=adapter.chain(goal.side,'arm').lowerEnd;
      const frame=adapter.palmFrame(goal.side,world);
      return {bone,direction:frame.normal};
    }
    if(part==='upper-arm'||part==='hand'){
      const arm=adapter.chain(goal.side,'arm');
      const bone=part==='upper-arm'?arm.upper:arm.lower;
      const end=part==='upper-arm'?arm.upperEnd:arm.lowerEnd;
      return {bone,direction:S.vNorm(S.vSub(world.pos.get(end),world.pos.get(bone)))};
    }
    const bone=part==='head'?adapter.roles.head:adapter.roles.chest||adapter.roles.upperChest||adapter.roles.spine;
    if(!bone)return null;
    const delta=S.qMul(world.quat.get(bone),S.qConj(restWorld.quat.get(bone)));
    const axis=part==='torso'?adapter.basis.up:adapter.basis.forward;
    return {bone,direction:S.vNorm(S.qRotate(delta,axis))};
  }

  function solveDirectionOffset(adapter, rots, goal, ctx){
    const world=adapter.evaluate(rots);
    const rest=adapter.evaluate(null);
    const target=offsetTarget(adapter,goal,world,rest);
    const result={type:goal.type,part:goal.part,side:goal.side,requestedDegrees:goal.degrees};
    if(!target)return {rots,result:{...result,status:'unsupported',reason:'offset-part-missing'}};
    const direction=resolveDirection(goal.directionVector,ctx.intent,adapter,ctx.camera,ctx.baseWorld);
    const initial=target.direction;
    const tangent=S.vNorm(S.vSub(direction,S.vMul(initial,S.vDot(initial,direction))));
    if(S.vLen(tangent)<1e-6)return {rots,result:{...result,status:'unreachable',reason:'aim-reference-parallel'}};
    const angle=goal.degrees*RAD;
    const desired=S.vAdd(S.vMul(initial,Math.cos(angle)),S.vMul(tangent,Math.sin(angle)));
    const rotation=S.qFromUnitVectors(initial,desired);
    const out=adapter.rig.premulWorld(rots,world,target.bone,rotation);
    const localAngle=S.qAngle(adapter.rig.restQuat(target.bone),out.get(target.bone))*DEG;
    const wrist=goal.part==='palm'?wristBend(adapter,goal.side,out):null;
    if(localAngle>OFFSET_ROTATION_LIMITS[goal.part]+.01||wrist!==null&&wrist>WRIST_BEND_LIMIT+.1){
      return {rots,result:{...result,status:'unreachable',reason:'offset-joint-limit',
        localRotationDegrees:r4(localAngle),wristBendDegrees:wrist===null?null:r4(wrist)}};
    }
    const after=offsetTarget(adapter,goal,adapter.evaluate(out),rest).direction;
    const achieved=Math.atan2(S.vDot(after,tangent),S.vDot(after,initial))*DEG;
    const error=angleBetween(after,desired);
    return {rots:out,result:{...result,bone:target.bone,status:error<=.5?'success':'unreachable',
      reason:error<=.5?null:'offset-angle-error',achievedDegrees:r4(achieved),directionErrorDegrees:r4(error)}};
  }

  function solveHandHeight(adapter, rots, goal) {
    const { side } = goal;
    const arm = adapter.chain(side, 'arm');
    const height = adapter.heightUnits;
    const world = adapter.evaluate(rots);
    const shoulder = world.pos.get(arm.upper), elbow = world.pos.get(arm.lower), wrist = world.pos.get(arm.lowerEnd);
    const originY = world.pos.get(adapter.roles.hips)[1];
    const y = (goal.heightFraction * height) + (goal.heightMode === 'delta' ? wrist[1] : originY);
    const result = { type: 'hand_height', side, beforeHeightH: r4(wrist[1] / height), targetHeightH: r4(y / height) };
    if (Math.abs(y - wrist[1]) <= height * 0.0005) {
      return { rots, result: { ...result, status: 'success', achievedHeightH: result.beforeHeightH } };
    }
    const { l1, l2 } = adapter.lengths(side, 'arm');
    const maxReach = (l1 + l2) * 0.998;
    const vertical = y - shoulder[1];
    if (Math.abs(vertical) >= maxReach) return { rots, result: { ...result, status: 'unreachable', reason: 'hand-height-outside-reach' } };
    const horizontal = [wrist[0] - shoulder[0], 0, wrist[2] - shoulder[2]];
    const radius = Math.sqrt(maxReach ** 2 - vertical ** 2);
    const offset = S.vMul(horizontal, Math.min(1, radius / (S.vLen(horizontal) || 1)));
    const target = [shoulder[0] + offset[0], y, shoulder[2] + offset[2]];
    const pole = S.vSub(elbow, shoulder);
    const solved = adapter.aimChain(side, 'arm', rots, target, pole);
    const reached = adapter.evaluate(solved.rots);
    const correction = S.qMul(world.quat.get(arm.lowerEnd), S.qConj(reached.quat.get(arm.lowerEnd)));
    const oriented = adapter.rig.premulWorld(solved.rots, reached, arm.lowerEnd, correction);
    const limited=limitWristBend(adapter,side,oriented);
    const error = Math.abs(reached.pos.get(arm.lowerEnd)[1] - y) / height;
    return { rots: limited.rots, result: { ...result, status: error<=.003?(limited.correction>5?'partial':'success'):'unreachable',
      reason: error>.003?'hand-height-outside-reach':limited.correction>5?'wrist-orientation-limited':null,
      wristBendDegrees:r4(limited.bend),wristOrientationCorrectionDegrees:r4(limited.correction),
      achievedHeightH: r4(reached.pos.get(arm.lowerEnd)[1] / height) } };
  }

  function jointDegrees(rest, rotation, axis) {
    const q = S.qMul(S.qConj(rest), rotation);
    const projection = S.vDot(q, axis);
    if (Math.hypot(q[3], projection) < 1e-8) return null;
    const degrees = 2 * Math.atan2(projection, q[3]) * DEG;
    return (degrees + 540) % 360 - 180;
  }

  function solveJoint(adapter, rots, goal, intent) {
    const joint = adapter.jointAxis(goal.side, goal.jointAxis);
    const result = { type: 'joint', jointAxis: goal.jointAxis, side: goal.side };
    if (!joint) return { rots, result: { ...result, status: 'unsupported' } };
    const { bone, axis, range } = joint;
    const rest = adapter.rig.restQuat(bone);
    const rotation = rots.get(bone) || rest;
    const hinge = /^(elbow|knee)-/.test(goal.jointAxis)
      ? adapter.chain(goal.side, goal.jointAxis.startsWith('elbow') ? 'arm' : 'leg') : null;
    const world = hinge ? adapter.evaluate(rots) : null;
    const before = hinge ? hingeDegrees(hinge, name => world.pos.get(name)) : jointDegrees(rest, rotation, axis);
    if (before === null) return { rots, result: { ...result, status: 'unreachable', reason: 'joint-axis-ambiguous' } };
    const requested = goal.angleMode === 'delta' ? before + goal.degrees : goal.degrees;
    const target=Math.max(range[0],Math.min(range[1],requested));
    const limited=Math.abs(target-requested)>1e-6;
    if(limited&&(!intent.allowSafeApproximation||intent.requireAllGoals||Math.abs(target-before)<.05))
      return { rots, result: { ...result, status: 'unreachable', reason: 'joint-limit', range,
        targetDegrees:r4(requested), availableDegrees:r4(target), currentDegrees:r4(before) } };
    let out = new Map(rots);
    let achieved = before;
    if (Math.abs(target - before) >= 1e-6) {
      if (hinge) {
        const restWorld = adapter.evaluate(null);
        const hingeAxis = S.qRotate(restWorld.quat.get(bone), axis);
        const upperDelta = S.qMul(world.quat.get(hinge.upper), S.qConj(restWorld.quat.get(hinge.upper)));
        const upper = S.vSub(world.pos.get(hinge.lower), world.pos.get(hinge.upper));
        const lower = S.vSub(world.pos.get(hinge.lowerEnd), world.pos.get(hinge.lower));
        const desired = S.qRotate(S.qAxisAngle(S.qRotate(upperDelta, hingeAxis), target * RAD), upper);
        out = adapter.rig.premulWorld(out, world, bone, S.qFromUnitVectors(lower, desired));
        const after = adapter.evaluate(out);
        achieved = hingeDegrees(hinge, name => after.pos.get(name));
      } else {
        const next = S.qNorm(S.qMul(rotation, S.qAxisAngle(axis, (target - before) * RAD)));
        out.set(bone, next);
        achieved = jointDegrees(rest, next, axis);
      }
    }
    const accurate=Math.abs(achieved-target)<.05;
    let shoulderHeightDeltaH;
    if(joint.landmark){
      const from=adapter.evaluate(rots).pos.get(joint.landmark);
      const to=adapter.evaluate(out).pos.get(joint.landmark);
      shoulderHeightDeltaH=(to[1]-from[1])/adapter.heightUnits;
      if(Math.abs(target-before)>0.05&&Math.sign(shoulderHeightDeltaH)!==Math.sign(target-before)){
        return {rots,result:{...result,status:'unreachable',reason:'shoulder-direction-mismatch',
          targetDegrees:r4(requested),shoulderHeightDeltaH:r4(shoulderHeightDeltaH)}};
      }
    }
    return { rots: out, result: {
      ...result, bone, axis, hinge, status: accurate?(limited?'partial':'success'):'unreachable',
      reason: accurate?(limited?'joint-safe-approximation':null):'joint-angle-error',
      targetDegrees: r4(requested), achievedDegrees: r4(achieved), changeDegrees: r4(achieved - before),
      ...(shoulderHeightDeltaH===undefined?{}:{shoulderHeightDeltaH:r4(shoulderHeightDeltaH)}),
    } };
  }

  function hingeDegrees(chain, position) {
    const upper = position(chain.upper), lower = position(chain.lower), end = position(chain.lowerEnd);
    return upper && lower && end ? angleBetween(S.vSub(lower, upper), S.vSub(end, lower)) : null;
  }

  function lockSpecs(adapter, baseWorld, locks) {
    const H = adapter.heightUnits;
    const checks = [];
    for (const l of locks || []) {
      const sides = l.part === 'foot' || l.part === 'hand'
        ? (l.side === 'both' || !l.side ? ['left', 'right'] : [l.side])
        : [null];
      for (const side of sides) {
        const id = l.part + (side ? '.' + side : '');
        if (l.mode === 'world-position') {
          const point = adapter.landmark(landmarkOf(l.part, side), baseWorld).slice();
          const toe = l.part === 'foot' ? adapter.landmark('toe.' + side, baseWorld)?.slice() : null;
          const foot = l.part === 'foot' ? adapter.chain(side, 'leg').lowerEnd : null;
          const footRotation = foot && baseWorld.quat.get(foot);
          const hand = l.part === 'hand' ? adapter.chain(side, 'arm').hand : null;
          const handRotation = hand && baseWorld.quat.get(hand);
          checks.push({
            id, part: l.part, side, mode: l.mode, unit: 'height', tolerance: l.tolerance ?? 0.02,
            // 锁的来源：'user' = 用户明确要求保留；'ai' = 模型自己加的保留。
            // 回执与用户可见文案必须区分这两种来源 —— **不能把系统规则说成用户亲口要求**。
            source: l.source || null,
            points: [[landmarkOf(l.part, side), point], ...(toe ? [['toe.'+side, toe]] : [])],
            measure: (w) => Math.max(S.vDist(adapter.landmark(landmarkOf(l.part, side), w), point),
              toe ? S.vDist(adapter.landmark('toe.' + side, w), toe) : 0) / H,
            restore: foot ? (rots) => {
              const restored = adapter.restoreChain(rots, side, 'leg', point, adapter.charToWorld([0, 0, 1])).rots;
              if (!footRotation) return restored;
              const world = adapter.evaluate(restored);
              const correction = S.qMul(footRotation, S.qConj(world.quat.get(foot)));
              return adapter.rig.premulWorld(restored, world, foot, correction);
            }
              : hand ? (rots) => {
                const current = adapter.evaluate(rots);
                const elbow = adapter.landmark('elbow.' + side, current);
                const shoulder = adapter.landmark('shoulder.' + side, current);
                const solution = adapter.aimChain(side, 'arm', rots, point, S.vSub(elbow, shoulder)).rots;
                const world = adapter.evaluate(solution);
                const correction = S.qMul(handRotation, S.qConj(world.quat.get(hand)));
                return adapter.rig.premulWorld(solution, world, hand, correction);
              } : null,
          });
        } else if (l.mode === 'character-orientation') {
          const role=l.part==='pelvis'?'hips':l.part==='foot'?side+'Foot':l.part==='hand'?side+'Hand':l.part;
          const bone=adapter.roles[role]||(l.part==='chest'?adapter.roles.upperChest||adapter.roles.spine:null);
          const rotation=baseWorld.quat.get(bone);
          checks.push({
            id, part: l.part, side, mode: l.mode, unit: 'degrees', tolerance: l.tolerance!==undefined?l.tolerance*100:12,
            measure: (w) => rotation&&w.quat.has(bone)?S.qAngle(rotation,w.quat.get(bone))*DEG:Infinity,
            restore: null,
          });
        } else {
          const y0 = adapter.landmark(landmarkOf(l.part, side), baseWorld)[1];
          checks.push({
            id, part: l.part, side, mode: l.mode, unit: 'height', tolerance: l.tolerance || 0.02, proxy: true,
            measure: (w) => Math.abs(adapter.landmark(landmarkOf(l.part, side), w)[1] - y0) / H,
            restore: null,
          });
        }
      }
    }
    return checks;
  }
  function landmarkOf(part, side) {
    if (part === 'foot') return 'ankle.' + side;
    if (part === 'hand') return 'hand.' + side;
    if (part === 'pelvis') return 'hips';
    if (part === 'chest') return 'chest';
    if (part === 'head') return 'head';
    return part;
  }

  function checkLocks(checks, adapter, world) {
    return checks.map((c) => {
      const value = c.measure(world);
      return { id: c.id, part: c.part,side:c.side, mode: c.mode, unit: c.unit, tolerance: c.tolerance, value: r4(value), satisfied: value <= c.tolerance, proxy: !!c.proxy, source: c.source || null };
    });
  }

  // role -> semantic part, so "which body part did this request touch" is answered in the same
  // vocabulary the intent protocol uses (arm.left / hand.right / leg.left), not in rig role names.
  function roleToPart(role) {
    const m = /^(left|right)([A-Z].*)$/.exec(role);
    if (m) {
      const side = m[1], rest = m[2];
      if (/^(Shoulder|UpperArm|LowerArm)$/.test(rest)) return 'arm.' + side;
      if (/^(Hand|Thumb|Index|Middle|Ring|Little)/.test(rest)) return 'hand.' + side;
      if (/^(UpperLeg|LowerLeg|Foot|Toes|Thigh|Knee|Ankle)/.test(rest)) return 'leg.' + side;
      return side + rest;
    }
    if (role === 'jaw' || role === 'neck' || role === 'head') return 'head';
    return role;
  }

  function bonePartMap(adapter) {
    const caps = adapter.capabilities();
    const map = new Map();
    const put = (bone, part) => { if (bone && !map.has(bone)) map.set(bone, part); };
    Object.entries(caps.parts).forEach(([role, bone]) => {
      put(bone, roleToPart(role));
    });
    // The torso chain runs hips -> spine -> ... -> chest -> upperChest. The intermediate segments
    // (J_Bip_C_Spine1 / J_Bip_C_Spine2 on Yuyu) carry no role of their own, so they used to fall through
    // to 'unmapped' and every legal torso bend in edit mode was rejected as an unrelated bone change.
    let torso = caps.parts.chest || caps.parts.spine;
    for (let guard = 0; torso && guard < 8; guard++) {
      put(torso, 'spine');
      const up = adapter.rig.parentOf(torso);
      if (!up || up === caps.parts.hips) break;
      torso = up;
    }
    for (const side of ['left', 'right']) {
      for (const kind of ['arm', 'leg']) Object.values(caps.chains[side][kind]).forEach((b) => put(b, kind + '.' + side));
      const hand = caps.chains[side].arm.hand;
      const stack = [[hand, 0]];
      while (stack.length) {
        const [bone, depth] = stack.pop();
        if (depth > 4) continue;
        put(bone, 'hand.' + side);
        (adapter.rig.childrenOf(bone) || []).forEach((child) => stack.push([child, depth + 1]));
      }
    }
    return map;
  }

  // ---- 协同部位：细粒度解剖映射 --------------------------------------------
  // 语义部位（arm.left）太粗：「上臂方向不变」会把前臂自旋也一起禁掉。
  // 这里给每根骨补上**更细**的协同部位：
  //   upper-arm.*  肩 + 上臂（肩→肘的方向）
  //   elbow.*      同上（肘的位置由上臂决定）
  //   forearm.*    前臂（肘→腕）
  //   hand.*       腕 + 手骨 + 手指
  // 一根骨可以同时属于多个细部位（上臂骨既属 upper-arm.* 也属 elbow.*）。
  function finePartMap(adapter) {
    const caps = adapter.capabilities();
    const map = new Map();
    const add = (bone, part) => {
      if (!bone) return;
      if (!map.has(bone)) map.set(bone, []);
      if (!map.get(bone).includes(part)) map.get(bone).push(part);
    };
    for (const side of ['left', 'right']) {
      const arm = caps.chains[side].arm || {};
      const leg = caps.chains[side].leg || {};
      add(caps.parts[side + 'Shoulder'], 'upper-arm.' + side);
      add(caps.parts[side + 'UpperArm'], 'upper-arm.' + side);
      add(caps.parts[side + 'LowerArm'], 'forearm.' + side);
      add(caps.parts[side + 'Hand'], 'hand.' + side);
      add(arm.upper, 'upper-arm.' + side);
      add(arm.lower, 'forearm.' + side);
      add(arm.lowerEnd, 'hand.' + side);
      add(arm.hand, 'hand.' + side);
      // 肘部：肘的位置由上臂骨决定 → 上臂骨同时属于 elbow.*
      add(arm.upper, 'elbow.' + side);
      add(caps.parts[side + 'Shoulder'], 'elbow.' + side);
      const stack = [[arm.hand, 0]];
      while (stack.length) {
        const [bone, depth] = stack.pop();
        if (depth > 4) continue;
        add(bone, 'hand.' + side);
        (adapter.rig.childrenOf(bone) || []).forEach((child) => stack.push([child, depth + 1]));
      }
      Object.values(leg).forEach((bone) => add(bone, 'leg.' + side));
      add(caps.parts[side + 'UpperLeg'], 'leg.' + side);
      add(caps.parts[side + 'LowerLeg'], 'leg.' + side);
      add(caps.parts[side + 'Foot'], 'leg.' + side);
      add(caps.parts[side + 'Toes'], 'leg.' + side);
    }
    add(caps.parts.head, 'head');
    add(caps.parts.neck, 'head');
    add(caps.parts.jaw, 'head');
    add(caps.parts.hips, 'hips');
    add(caps.parts.spine, 'spine');
    add(caps.parts.chest, 'chest');
    add(caps.parts.upperChest, 'upperChest');
    return map;
  }

  // 「这根骨变了多少」算**有意义的外溢**？
  //
  // 旧实现把任何不在允许部位里的骨变化都判成越界 —— 于是
  // 0.096° 的脚趾、0.090° 的 neutral_bone 这种**数值噪声**也能撤销整个动作
  // （实测 2026-11-15 水手制服：掌心朝上算到 0° 误差，却因脚趾 0.0555°
  //   和 neutral_bone 0.0519° 被判「改变了需要保留的其他关节」，整条撤销）。
  //
  // 阈值不是「放宽全局误差阈值」，而是**区分噪声与真实外溢**：
  //  - 数值噪声（小于 NOISE_DEG）：忽略，不算外溢，但要**记录**（可见但不拦人）；
  //  - 真实外溢（超过 NOISE_DEG）：才拦，并报出是哪根骨、多少度、属于哪个部位。
  const NOISE_DEG = 0.25;
  // AI 可收窄协同范围，省略清单时使用整具可控身体。
  function effectiveAllowedParts(intent) {
    const declared = Array.isArray(intent.allowedParts) ? intent.allowedParts.filter((p) => typeof p === 'string') : [];
    // 目标级声明（写在单个 goal 上的 allowedParts）同样算数 ——
    // 权限表必须和求解器实际用的范围一致，否则会出现「声明了却当没授权」。
    const goalDeclared = (intent.goals || []).flatMap((g) => (Array.isArray(g.allowedParts) ? g.allowedParts.filter((p) => typeof p === 'string') : []));
    const all = Array.from(new Set(declared.concat(goalDeclared)));
    if (all.length) return { parts: all, declared: true, source: declared.length ? 'ai-declared' : 'goal-declared' };
    return { parts: [], declared: false, source: 'whole-body' };
  }
  // 部位权限：allowed（可以动）/ preserved（必须不动）都落到**具体骨骼**上。
  // 语义部位（arm.left）和细粒度协同部位（upper-arm.left / forearm.left / elbow.left）
  // 都认 —— 这样「上臂方向和肘部位置不变」才能只禁上臂、不连前臂一起禁。
  function partPermission(adapter, intent) {
    const legacy = bonePartMap(adapter);
    const fine = finePartMap(adapter);
    const allowed = effectiveAllowedParts(intent);
    const preserved = Array.isArray(intent.preserveParts) ? intent.preserveParts.filter((p) => typeof p === 'string') : [];
    const matches = (bone, parts) => {
      if (!parts || !parts.length) return false;
      const lp = legacy.get(bone);
      const fps = fine.get(bone) || [];
      return parts.some((p) => p === lp || fps.includes(p));
    };
    const permission = {
      allowedParts: allowed.parts,
      allowedSource: allowed.source,
      declared: allowed.declared,
      preservedParts: preserved,
      allows: (bone) => !allowed.declared || matches(bone, allowed.parts),
      preserves: (bone) => preserved.length ? matches(bone, preserved) : false,
      partOf: (bone) => legacy.get(bone) || 'unmapped',
    };
    // 需要「保留」的骨骼集合（求解后用来把偷偷动了的骨复位）。
    permission.preservedBones = new Set();
    if (preserved.length) {
      const bones = new Set(legacy.keys());
      bones.forEach((bone) => { if (permission.preserves(bone)) permission.preservedBones.add(bone); });
    }
    return permission;
  }

  function validateSolution(adapter, base, rots, intent, ctx) {
    const errors = [];
    const changes = adapter.diff(base, rots).map((d) => ({ bone: d.bone, degrees: r4(d.degrees) }));
    const parts = bonePartMap(adapter);
    changes.forEach((c) => { c.part = parts.get(c.bone) || 'unmapped'; });
    const world = adapter.evaluate(rots);
    const nonFinite = [];
    for (const [bone, p] of world.pos) if (!isFinite(p[0]) || !isFinite(p[1]) || !isFinite(p[2])) nonFinite.push(bone);
    if (nonFinite.length) errors.push({ code: 'non-finite-transform', bones: nonFinite.slice(0, 5) });
    // 未参与求解的骨应当**保持原值**；只有真实的外溢才拦。
    const noise = [];
    if (intent.base.mode === 'edit' || intent.allowedParts?.length ||
        intent.goals.some(goal => goal.allowedParts?.length)) {
      const permission = ctx && ctx.permission ? ctx.permission : partPermission(adapter, intent);
      const raiders = [];
      for (const c of changes) {
        const out = !permission.allows(c.bone);
        if (!out) continue;
        // 未映射的骨（中性骨/辅助骨）不参与人体语义 —— 除非它真的动了很大的角度。
        if (c.degrees < NOISE_DEG) { noise.push(c); continue; }
        raiders.push(c);
      }
      if (raiders.length) {
        errors.push({
          code: 'unrelated-bone-changed',
          bones: raiders.map((c) => c.bone),
          detail: raiders.map((c) => ({ bone: c.bone, part: c.part, degrees: c.degrees })),
          // AI 声明了 allowedParts 时：**告诉它这个目标本身还需要哪些部位**，
          // 它才能决定「扩大授权」还是「改目标」——闭环靠这条信息。
          ...(permission.declared ? {
            requiredParts: [...new Set(raiders.map((c) => c.part))],
            declaredParts: permission.allowedParts,
            hint: '这些部位在你的 allowedParts 声明之外。若用户允许，请把它们加进 allowedParts；否则请改成不需要它们的计划。',
          } : {}),
        });
      }
    }
    return { errors, changes, world, noise };
  }

  function describeGoals(result) {
    return result.goals.map((g) => {
      if (g.type === 'contact') {
        const effector = g.landmark === 'fingertips' ? '手指尖' : g.landmark === 'index-tip' ? '食指尖' : '手掌心';
        const target = cnSide(g.targetSide) + cnPart(g.part);
        const measured = g.geometry?.distanceCm;
        return Number.isFinite(g.gapCm) && Number.isFinite(measured)
          ? cnSide(g.side) + effector + '离' + target + '约 ' + measured.toFixed(1) + ' 厘米（目标 ' + g.gapCm + ' 厘米）'
          : cnSide(g.side) + effector + '靠近' + target;
      }
      if (g.type === 'aim') return (g.effector === 'head' ? '头部朝向' : cnSide(g.side) + '手朝' + cnDir(g.requestedDirection)) + '（方向误差 ' + g.directionErrorDegrees + '°）';
      if (g.type === 'turn') return '身体转 ' + g.requestedYawDegrees + '°（实测 ' + g.achievedYawDegrees + '°）';
      if (g.type === 'head') return '头部调整';
      if (g.type === 'squat') return '下蹲角度（髋 ' + (g.requested && g.requested.hipDegrees) + '°/膝 ' + (g.requested && g.requested.kneeDegrees) + '°）';
      if (g.type === 'cross_legged') return '盘腿坐姿';
      if (g.type === 'sit') return '坐姿角度（髋 ' + (g.requested && g.requested.hipDegrees) + '°/膝 ' + (g.requested && g.requested.kneeDegrees) + '°）';
      if (g.type === 'palm') {
      const base = '掌心朝' + cnDir(g.direction);
      // **卡点必须说清楚**：缺哪个部位、还差多少度 —— 大脑据此决定扩大授权还是问用户。
      const extra = (g.requiredExtraParts || [])[0];
      if (extra) {
        const part = cnPart(extra.part && extra.part.split('.')[0]) || extra.part;
        const gap = Number.isFinite(extra.residualErrorDegrees) ? ('，还差 ' + extra.residualErrorDegrees + '°') : '';
        return base + '（需要' + part + '参与才能做到' + gap + '）';
      }
      return base;
    }
      if (g.type === 'joint') return cnSide(g.side) + jointLabel(g) + Math.abs(g.changeDegrees) + '°';
      if (g.type === 'hand_height') return '把' + cnSide(g.side) + '手' + (g.achievedHeightH < g.beforeHeightH ? '放低' : '抬高');
      if(g.type==='direction_offset'){
        const labels={'upper-arm':'上臂',hand:'手',head:'头部',chest:'胸口',torso:'上身',palm:'掌心'};
        return cnSide(g.side)+labels[g.part]+'转动 '+g.achievedDegrees+'°';
      }
      if (g.type === 'transfer_hand') return '把手势换到'+cnSide(g.toSide)+'手，原来的手放回身侧';
      if (g.type === 'gesture') return '手势' + cnGesture(g.name) + '（手到目标误差 ' + g.maxErrorH + '×身高）';
      if (g.type === 'hand_shape') return cnSide(g.side) + '手型改成' + cnHandShape(g.shape) + '（改了 ' + (g.fingersChanged || 0) + ' 根手指骨）';
      if (g.type === 'spine') {
        const axes = { forwardDegrees: '前屈', sideDegrees: '侧倾', twistDegrees: '旋转' };
        const details = Object.entries(axes).filter(([axis]) => g.requested[axis] !== 0)
          .map(([axis, label]) => label + ' ' + g.requested[axis] + '°（实测 ' + g.achieved[axis] + '°）');
        return details.length ? '躯干' + details.join('、') : '躯干角度保持';
      }
      if (g.type === 'posture') {
        if (g.target === 'stand') return '站起（膝屈 ' + g.kneeFlexionDegrees + '°，踝高差 ' + g.ankleHeightDeltaH + '×身高）';
        if (g.target === 'lie') return '躺下（躯干倾角 ' + g.torsoTiltDegrees + '°，目标 ' + g.expectedTiltDegrees + '°）';
        return '姿态 ' + g.target;
      }
      return g.type;
    }).join('，');
  }
  function cnSide(side) { return side === 'left' ? '左' : side === 'right' ? '右' : ''; }
  function jointLabel(g) {
    const labels = {
      'arm-flexion': ['上臂前抬', '上臂后移'], 'arm-abduction': ['上臂外展', '上臂内收'],
      'shoulder-elevation': ['抬肩', '放低肩膀'],
      'elbow-flexion': ['屈肘', '伸肘'], 'forearm-supination': ['前臂外旋', '前臂内旋'],
      'wrist-flexion': ['手腕掌屈', '手腕背伸'], 'hip-flexion': ['大腿前抬', '大腿后移'],
      'hip-abduction': ['大腿外展', '大腿内收'], 'knee-flexion': ['屈膝', '伸膝'],
      'ankle-dorsiflexion': ['脚踝背屈', '脚踝跖屈'],
    };
    return labels[g.jointAxis][g.changeDegrees < 0 ? 1 : 0];
  }
  function cnGesture(name) { return { wave: '挥手', clap: '鼓掌', salute: '敬礼', fist: '抱拳', punch: '出拳', heart: '双手大爱心', 'finger-heart': '指尖小爱心', cross: '抱胸', handshake: '握手' }[name] || String(name); }
  function cnHandShape(shape) { return { relaxed: '自然手', open: '张开', fist: '握拳', peace: '比耶', point: '指向', heart: '大爱心', 'finger-heart': '指尖小爱心' }[shape] || String(shape); }
  function cnPart(part) { return { knee: '膝盖', shoulder: '肩', head: '头', waist: '腰', elbow: '肘',nose:'鼻尖',chin:'下巴',jaw:'下颌',cheek:'脸颊',ear:'耳缘',forehead:'额头','back-of-head':'后脑勺','upper-chest':'上胸',wrist:'手腕', forearm:'前臂','upper-arm':'上臂',hand:'手',arm:'手臂',leg:'腿',hips:'髋部',spine:'脊柱',chest:'胸部',upperChest:'上胸' }[part] || part; }
  function cnDir(dir) {
    return { up: '上', down: '下', forward: '前', back: '后', 'character-left': '角色左', 'character-right': '角色右', 'up-forward': '上前', 'up-left': '上左', 'up-right': '上右', 'down-forward': '下前' }[dir] || String(dir);
  }

  // 原因码 → 中文。用户看到的必须是中文，不能是 seat-support-unverified 这种英文内部码。
  const REASON_CN = {
    'contact-shifted-after-lock': '锁定其他部位后，手已偏离接触点',
    'contact-surface-missing': '当前角色没有找到可验证的目标表面',
    'contact-effector-missing': '当前角色缺少这个手部接触点',
    'aim-reference-parallel': '当前方向与目标轴平行，请指定朝哪边偏转',
    'unrelated-bone-changed': '这个动作会改变需要保留的其他关节',
    'hand-bone-range-exceeded': '手腕和前臂的可动范围不足以把掌心转到目标方向',
    'seat-support-unverified': '座面支撑无法验证（只设了髋膝角度，没法证明真坐在座面上）',
    'cross-legged-reach': '当前角色的腿没能达到交叉坐姿',
    'cross-legged-floor-unmeasured': '双腿已交叉，地面支撑未测到',
    'cross-legged-support-missing': '双腿已交叉，但骨盆或腿部未形成可核对的落地支撑',
    'floor-balance-unverified': '下蹲的足部锁定与动态平衡无法验证（只设了髋膝角度，没法证明双脚支撑已保持）',
    'partial-capability': '这个动作只有部分能力被验证',
    'spine-bend-shortfall': '躯干调整未达到目标角度',
    'capability-missing': '当前角色缺少这个动作需要的骨骼能力',
    'goal-unreachable': '目标够不到',
    'goal-error': '求解出错',
    'lock-conflict': '和锁定条件冲突',
    'lock-relaxed': '放开了锁定条件',
    'no-bone-change': '没有改变任何关节',
    'posture-target-unsupported': '不支持这个躺/站目标',
    'goal-type-unsupported': '不认识的动作类型',
    'already-satisfied': '目标本来就已达成，姿势无需调整',
    'base-version-mismatch': '依据的状态版本与当前不一致',
    'stale-request': '请求已过期',
    'idle-layer-busy': '待机层正忙，等它空下来',
    'not-idle-owner': '这一层不是当前姿势的所有者',
    'invalid-intent': '这次没能按要求改动姿势，可以再说一遍你想要什么吗？',
    'invalid-mode': '姿势模式不对',
    'no-intent': '没有识别出可执行的指令',
    'ambiguous-intent': '指令有多种理解，需要你确认',
    'contact-anchor-missing': '没找到接触目标',
    'target-outside-reach': '目标超出可及范围',
    'rig-mismatch': '骨骼与当前角色不匹配',
    'missing-field': '缺少必填参数',
    'not-attached': '模型还没加载好',
    'coordination-part-not-authorized': '这个方向还需要额外部位参与，当前计划没有授权',
    'preserved-part-restored': '按要求保留的部位已复位，目标只做到部分',
    'unrelated-bone-changed': '有不该动的关节被带动了',
    'preserved-part-changed': '要求保留的部位被动过',
  };
  // 码表里没有的码**不能**原样给用户看（那正是英文技术串外泄的路径）。
  // 兜底给一句中文：诚实优先于可读性，内部细节由日志承担。
  const hasCN = s => /[\u4e00-\u9fff]/.test(String(s || ''));
  function cnReason(code) {
    if (!code) return '';
    if(code==='contact-not-fully-verified')return '最终接触点或局部间距未通过核对';
    if(code==='wrist-orientation-limited')return '手腕已到目标高度，掌心角度因腕部弯曲限制有所调整';
    return REASON_CN[code] || (hasCN(code) ? String(code) : '原因未分类');
  }
  // 锁定条件的 id 是模型自己写的（可能是 left_hand_on_hip 这种英文）—— 那同样是技术串外泄。
  // 是中文就显示中文，不是中文就只报第几个条件。
  const cnLock = (l, i) => {
    if(hasCN(l?.id))return String(l.id);
    const part={hand:'手腕位置',foot:'脚的位置',head:'头部朝向',chest:'上身朝向',pelvis:'骨盆'}[l?.part];
    return part?cnSide(l.side)+part:'条件 '+(i+1);
  };

  function messageFor(result) {
    const violated = (result.locks || []).filter((l) => !l.satisfied);
    const contactReport=(result.goals||[]).filter(g=>g.status==='partial'&&g.type==='contact');
    if(result.status==='partial'&&contactReport.length){
      const details=contactReport.map(g=>cnSide(g.side)+'手靠近'+cnSide(g.targetSide)+cnPart(g.part)+
        (g.geometry&&Number.isFinite(g.geometry.distanceCm)
          ? '，实测还差 '+g.geometry.distanceCm.toFixed(1)+' 厘米'
          : (g.surfaceMeasurement==='outside-tolerance'?'，实测还没对准体表':'，实际是否贴住还未测到')));
      const others=(result.goals||[]).filter(g=>g.status==='partial'&&g.type!=='contact');
      const labels={head:'头部角度',turn:'身体转向',spine:'躯干角度',aim:'肢体方向',palm:'掌心方向',gesture:'手势'};
      for(const g of others)details.push(cnReason(g.reason)||(labels[g.type]||'另一项目标')+'还没到位');
      if(violated.length)details.push('没能保持'+violated.map(cnLock).join('、'));
      return details.join('；')+'。';
    }
    const unreachableGoal = (result.goals || []).find((g) => g.status === 'unreachable');
    if (result.status === 'no-effect') return '这条指令没有改变任何关节，姿势保持原样。';
    // 2.0.3：目标本来就已达成（「站直一点」而角色已经站直）—— 这不是失败，也不是「动了」。
    if (result.status === 'success' && result.reason === 'already-satisfied') return '目标本来就已达成，姿势无需调整。';
    if (result.status === 'success') {
      // 掌心方向达标但手腕被拧得多 → 也要说出来（方向达标 ≠ 姿态自然）。
      const twist=(result.goals||[]).find(g=>g.type==='palm'&&g.naturalness&&g.naturalness.wristTwistHeavy);
      return '已执行：' + describeGoals(result) + '。' + (twist&&twist.naturalness&&twist.naturalness.note ? twist.naturalness.note : '');
    }
    if (result.status === 'partial') {
      const bits = (result.goals || []).filter((g) => g.status === 'partial').map((g) =>
        g.reason==='joint-safe-approximation'?'目标为 '+g.targetDegrees+'°，已到可用范围内的 '+g.achievedDegrees+'°':
          cnReason(g.reason) || g.type + '仅部分满足');
      return '部分完成：' + describeGoals(result) + '；未完全满足：' + (violated.length ? '锁定条件 ' + violated.map((l, i) => cnLock(l, i)).join('、') : bits.join('、') || '能力未验证') + '。';
    }
    if (result.reason === 'contact-bundle-not-converged') {
      return '这次求解没有同时满足手部接触和脚部锁定，已保留原姿势。';
    }
    if (result.status === 'unreachable') {
      if(result.reason==='requires-all-goals')return '这次只能做到部分要求。按你的要求，我保留了原姿势。';
      if (unreachableGoal) {
        if(unreachableGoal.reason==='combined-goal-conflict'){
          const labels={head:'头部角度',turn:'身体转向',spine:'躯干角度',aim:'肢体方向',palm:'掌心方向',gesture:'手势',contact:'手部接触',joint:'关节角度',hand_height:'手腕高度'};
          let measured='求解未同时收敛';
          if(unreachableGoal.finalErrorDegrees!==undefined)
            measured='差 '+unreachableGoal.finalErrorDegrees+(unreachableGoal.finalErrorUnit==='cm'?' 厘米':'°');
          else if(unreachableGoal.contactErrorH!==undefined)
            measured='接触差 '+(unreachableGoal.contactErrorH*100).toFixed(1)+' 厘米';
          return '组合动作里的「'+(labels[unreachableGoal.type]||unreachableGoal.type)+'」在别的目标或锁定条件生效后被改变了，'
            +'两个要求不能同时成立（实测：'+measured+'）。已保留原姿势。';
        }
        if(unreachableGoal.reason==='offset-joint-limit')return '继续转会超出当前关节的可用角度。已保留姿势，可以试试转小一点。';
        if (unreachableGoal.type === 'hand_height') return '保持当前身体姿势时，手够不到这个高度，已保留原姿势。';
        if (unreachableGoal.reason === 'joint-limit') {
          const [min, max] = unreachableGoal.range;
          if (unreachableGoal.jointAxis === 'ankle-dorsiflexion') {
            const direction = unreachableGoal.targetDegrees < 0 ? '跖屈' : '背屈';
            return cnSide(unreachableGoal.side) + '脚踝' + direction + ' ' + Math.abs(unreachableGoal.targetDegrees) +
              '° 超出当前角色的设定范围（背屈最多 ' + max + '°，跖屈最多 ' + Math.abs(min) + '°）。' +
              '已保留原姿势，脚踝角度仍为 ' + Math.abs(unreachableGoal.currentDegrees) + '°' +
              (unreachableGoal.currentDegrees < 0 ? '（跖屈）' : unreachableGoal.currentDegrees > 0 ? '（背屈）' : '') + '。';
          }
          return '目标 '+unreachableGoal.targetDegrees+'° 超出当前关节范围（' + min + '° 到 ' + max + '°）。已保留姿势，可以改为 '+unreachableGoal.availableDegrees+'°。';
        }
        const tried = unreachableGoal.coordinationDegrees
          ? '，已尝试躯干协调 ' + unreachableGoal.coordinationDegrees + '°（上限 45°）仍够不到'
          : '';
        const measured = unreachableGoal.distanceH !== undefined
          ? '距离 ' + unreachableGoal.distanceH + '×身高，可及 ' + unreachableGoal.maxReachH + '×身高'
          : unreachableGoal.contactErrorH !== undefined
            ? '接触误差 ' + unreachableGoal.contactErrorH + '×身高（容差 ' + unreachableGoal.toleranceH + '×身高），接触方向误差 ' + unreachableGoal.effectorDirectionErrorDegrees + '°'
            : '求解未收敛';
        return '未执行：目标不可达（' + (cnReason(unreachableGoal.reason) || '求解未收敛') + '，' + measured + tried + '），姿势保持原样。';
      }
      // 锁的来源要分清：**用户明确要求保留的** vs **模型自己加的**。
      // 把后者说成「你要求保留的」就是把系统规则说成用户亲口要求 —— 真机 2026-11-15 事件 11 的同款毛病。
      const violatedAi = violated.filter((l) => l.source === 'ai');
      const violatedUser = violated.filter((l) => l.source !== 'ai');
      if (violatedAi.length) {
        return '这个动作会改变' + (violatedUser.length ? '你要求保留的' + violatedUser.map(cnLock).join('、') + '，以及' : '') +
          '**我自己加的保留**（' + violatedAi.map(cnLock).join('、') + '，这条保留不是你说的）' + '。已保留原姿势。';
      }
      return '这个动作会改变你要求保留的' + violated.map(cnLock).join('、') + '。已保留原姿势。';
    }
    if (result.status === 'unsupported') {
      if ((result.goals || []).some(g => g.reason === 'gesture-requires-both-hands')) return '这个手势需要双手配合，已保留当前姿势。';
      const goal=(result.goals||[]).find(g=>g.status==='unsupported');
      return '未执行：' + (cnReason(goal?.reason||result.reason) || '当前角色不支持这个动作') + '，姿势保持原样。';
    }
    if (result.status === 'needs-clarification') return '需要澄清：' + (result.questions || []).map((q) => q.question).join(' ');
    if (result.status === 'stale') return '已忽略过期请求：' + (cnReason(result.reason) || '请求已过期') + '，当前姿势没有被改写。';
    return '执行失败：' + (cnReason(result.reason) || '原因未分类') + '，姿势保持原样。';
  }

  /* Transient goals are motions, not poses: they never enter scene-state, so there is nothing to
   * commit and nothing to roll back. The clip descriptor is the whole answer this layer produces. */
  const TRANSIENT = ['oscillate', 'locomotion'];

  function clipFor(goal) {
    if (goal.type === 'oscillate') {
      const periodMs = goal.periodMs || 900;
      return { kind: 'oscillate', target: goal.target || 'head', axis: goal.axis || 'yaw', amplitudeDeg: goal.amplitudeDeg, cycles: goal.cycles, periodMs, durationMs: periodMs * goal.cycles };
    }
    const periodMs = goal.periodMs || 700;
    return { kind: 'locomotion', steps: goal.steps, strideM: goal.strideM === undefined ? 0.25 : goal.strideM, periodMs, durationMs: periodMs * goal.steps };
  }

  function transientMessage(clip) {
    const seconds = (clip.durationMs / 1000).toFixed(1);
    if (clip.kind === 'oscillate') return '摇头（左右各 ' + clip.amplitudeDeg + '°，' + clip.cycles + ' 个来回，约 ' + seconds + ' 秒，播完回到原姿势）';
    return '走 ' + clip.steps + ' 步（原地踏步 ' + clip.steps + ' 步，步幅 ' + clip.strideM + '×身高；协议暂不提交位移，播完回到原姿势）';
  }

  // Refine contacts and planted feet together on the same pose. Each finite-difference
  // column measures how a joint affects every target, including moving body anchors.
  function refineContactBundle(adapter, rots, intent, results, checks, context) {
    const contacts = results.filter(g => g.type === 'contact');
    const planted = checks.filter(c => c.part === 'foot' && c.mode === 'world-position');
    if (!contacts.length ||
        intent.goals.some(g => !['contact', 'turn', 'head', 'spine'].includes(g.type)) ||
        checks.some(c => !planted.includes(c)) ||
        contacts.some(g => g.status !== 'success' || g.landmark !== 'palm')) return null;

    const height = adapter.heightUnits;
    const axes = [adapter.basis.left, adapter.basis.up, adapter.basis.forward];
    const bones = new Set();
    for (const g of contacts) {
      const arm = adapter.chain(g.side, 'arm');
      [arm.upper, arm.lower, arm.hand].forEach(b => bones.add(b));
    }
    for (const c of planted) {
      const leg = adapter.chain(c.side, 'leg');
      [leg.upper, leg.lower, leg.lowerEnd].forEach(b => bones.add(b));
    }
    const joints = [...bones].filter(Boolean).flatMap(bone => axes.map(axis => ({ bone, axis })));
    const measure = pose => {
      const world = adapter.evaluate(pose);
      const residual = [], evidence = [], footEvidence = [];
      let valid = true;
      for (const [index, g] of results.entries()) {
        if (g.type !== 'contact') continue;
        const goal = intent.goals[index];
        const anchor = adapter.contactAnchor(g.part, g.targetSide, pose, context.contactSurfaces?.[g.part+'.'+g.targetSide]);
        if (!anchor) return null;
        const point = contactTargetPoint(adapter, g.part, g.targetSide, anchor, g.gapH, world, g.lateralOffsetCm);
        const palm = adapter.contactEffector?.(g.side, 'palm', pose);
        if (!palm) return null;
        const normal = goal.palmNormalVector
          ? resolveDirection(goal.palmNormalVector, intent, adapter, context.camera, context.baseWorld)
          : S.vMul(anchor.normal, -1);
        const position = S.vSub(palm.point, point);
        const error = S.vLen(position) / height;
        const angle = angleBetween(palm.normal, normal);
        const elbow = hingeDegrees(adapter.chain(g.side, 'arm'), name => world.pos.get(name));
        const wrist = wristBend(adapter, g.side, pose);
        residual.push(...S.vMul(position, 1 / (height * g.toleranceH)));
        residual.push(...S.vMul(S.vSub(palm.normal, normal), 0.7));
        residual.push(Math.max(0, elbow - ELBOW_BEND_LIMIT) / 4, Math.max(0, wrist - WRIST_BEND_LIMIT) / 4);
        valid &&= error <= g.toleranceH && angle <= PALM_TOLERANCE_DEG &&
          elbow <= ELBOW_BEND_LIMIT + 0.1 && wrist <= WRIST_BEND_LIMIT + 0.1;
        evidence.push({index,error,angle,elbow,wrist,point,palm:palm.point});
      }
      for (const c of planted) {
        for (const [landmark, position] of c.points) {
          residual.push(...S.vMul(S.vSub(adapter.landmark(landmark, world), position), 2 / (height * Math.max(c.tolerance, .001))));
        }
        const error = c.measure(world);
        footEvidence.push({id:c.id, errorHeight:r4(error), toleranceHeight:c.tolerance});
        valid &&= error <= c.tolerance;
      }
      return {residual, evidence, footEvidence, valid, cost:residual.reduce((sum,x)=>sum+x*x,0)};
    };
    let current = measure(rots);
    if (!current || current.valid || !Number.isFinite(current.cost)) return null;
    // Solve (J J^T + damping I) y = -residual, then recover the joint step J^T y.
    const epsilon = 0.004;
    let iterations = 0;
    for (; iterations < 8; iterations++) {
      const columns = joints.map(({bone, axis}) => {
        const sample = measure(adapter.rotateWorld(rots, bone, axis, epsilon));
        return sample ? sample.residual.map((v, i) => (v-current.residual[i])/epsilon) : current.residual.map(() => 0);
      });
      const n=current.residual.length;
      const matrix=Array.from({length:n},(_,i)=>[
        ...Array.from({length:n},(_,j)=>columns.reduce((s,c)=>s+c[i]*c[j],i===j?0.35:0)),
        -current.residual[i],
      ]);
      for(let i=0;i<n;i++){
        const pivot=matrix[i][i];
        for(let j=i;j<=n;j++) matrix[i][j]/=pivot;
        for(let k=0;k<n;k++) if(k!==i){
          const factor=matrix[k][i];
          for(let j=i;j<=n;j++) matrix[k][j]-=factor*matrix[i][j];
        }
      }
      const delta=columns.map(c=>c.reduce((s,v,i)=>s+v*matrix[i][n],0));
      const limit=Math.max(1,...delta.map(v=>Math.abs(v)/(8*RAD)));
      let advanced=false;
      for(const step of [1,0.5,0.25]){
        let pose=rots;
        joints.forEach(({bone,axis},i)=>{pose=adapter.rotateWorld(pose,bone,axis,delta[i]*step/limit);});
        const next=measure(pose);
        if(next?.cost<current.cost-1e-7){rots=pose;current=next;advanced=true;break;}
      }
      if (current.valid) return {rots,evidence:current.evidence,iterations:iterations+1,converged:true};
      if (!advanced) break;
    }
    return {evidence:current.evidence,feet:current.footEvidence,iterations,converged:false};
  }

  function expandContactEdit(raw, state) {
    if (!raw?.keepContacts || raw.base?.mode !== 'edit' || raw.base.stateVersion !== state?.version) return raw;
    if (!Array.isArray(raw.goals) || !raw.goals.length || raw.goals.some(g => !['turn','head','spine'].includes(g?.type))) return raw;
    const entry = state.committedEntry();
    const prior = entry?.intent;
    const results = entry?.result?.goals;
    if (!Array.isArray(prior?.goals) || !Array.isArray(results)) return raw;
    const contacts = prior.goals.filter((goal, index) => goal.type === 'contact' && results[index]?.status === 'success');
    if (!contacts.length || contacts.some(g => g.palmNormal &&
        (prior.frame !== (raw.frame || 'character') || prior.anatomy !== (raw.anatomy || 'character')))) return raw;

    const locks = [...(raw.locks || [])];
    for (const lock of prior.locks || []) {
      if (lock.part !== 'foot' || lock.mode !== 'world-position') continue;
      // Keep both sets. A new looser overlapping lock cannot weaken a retained one.
      if (!locks.some(next => next.part === lock.part && next.mode === lock.mode &&
          next.side === lock.side && next.tolerance === lock.tolerance)) locks.push(lock);
    }
    return {...raw, keepContacts:false, goals:[...raw.goals, ...contacts], locks, onConflict:'fail', requireAllGoals:true};
  }

  function execute(input) {
    const adapter = input.adapter;
    const state = input.state || null;
    const writeState = input.preview ? null : state;
    const original = input.intent || {};
    const raw = expandContactEdit(original, state);
    const camera = input.camera !== undefined ? input.camera : (state ? state.camera() : null);
    const baseVersion = state ? state.version : 0;
    const validation = I.validate(raw);
    if (!validation.ok) {
      return { protocol: I.PROTOCOL, requestId: raw.requestId || null, status: 'error', reason: 'invalid-intent', committed: false, stateVersion: baseVersion, errors: validation.errors, message: messageFor({ status: 'error', reason: 'invalid-intent' }) };
    }
    if (original.keepContacts && raw === original) {
      if (original.base.stateVersion !== baseVersion) return {status:'stale', reason:'base-version-mismatch', committed:false, stateVersion:baseVersion, message:'身体状态已变化，当前姿势没有改写。'};
      return {status:'needs-clarification', reason:'contact-retention-unavailable', committed:false, stateVersion:baseVersion, message:'当前没有可保留的接触记录，或这次编辑需要你指定新的接触目标。'};
    }
    const intent = I.normalize(raw);
    const caps = adapter.capabilities();
    const questions = I.clarifications(intent, { camera });
    if (questions.length) {
      return { protocol: I.PROTOCOL, requestId: intent.requestId, status: 'needs-clarification', reason: 'ambiguous-intent', committed: false, stateVersion: baseVersion, questions, message: messageFor({ status: 'needs-clarification', questions }) };
    }
    if (intent.base.mode === 'edit' && intent.base.stateVersion !== baseVersion) {
      return {
        protocol: I.PROTOCOL, requestId: intent.requestId, status: 'stale', reason: 'base-version-mismatch',
        committed: false, stateVersion: baseVersion, expectedBaseVersion: intent.base.stateVersion,
        message: messageFor({ status: 'stale', reason: '意图依据的状态版本 ' + intent.base.stateVersion + ' 与当前 ' + baseVersion + ' 不一致' }),
      };
    }
    if (intent.goals.length && intent.goals.every((g) => TRANSIENT.indexOf(g.type) >= 0)) {
      const clips = intent.goals.map(clipFor);
      return {
        protocol: I.PROTOCOL, requestId: intent.requestId, status: 'success', reason: null,
        committed: false, transient: true, clip: clips[0], clips,
        baseStateVersion: baseVersion, stateVersion: baseVersion,
        adapter: { adapterId: caps.adapterId, characterId: caps.characterId, assetId: caps.assetId, rigId: caps.rigId, heightUnits: r4(caps.heightUnits) },
        mode: intent.base.mode, goals: clips.map((c) => ({ type: c.kind, status: 'success', clip: c })),
        changes: [], locks: [], validation: { errors: [] }, notes: [],
        message: transientMessage(clips[0]),
      };
    }
    const token = writeState ? writeState.begin(intent.requestId) : { requestId: intent.requestId, seq: 1, baseVersion };
    const committedBase = state ? state.committedPose() : adapter.rest();
    const base = intent.base.mode === 'edit' ? committedBase : adapter.rest();
    const baseWorld = adapter.evaluate(base);
    const checks = lockSpecs(adapter, base === committedBase ? baseWorld : adapter.evaluate(committedBase), intent.locks || []);
    let rots = base;
    let coordination = 0;
    const goalResults = [];
    const directionTargets = new Map();
    // **接触目标必须最后解**。
    // 头部的 contact 目标（托腮、碰耳、拨发、遮阳…）锚在头骨上：
    // 如果先解接触、再转头/转身，锚点跟着头一起走，手就留在原处 → 接触失效
    // （实测：坐姿托腮「contact-shifted-after-lock」判 unreachable，
    //   而同一组目标改成先转头再接触，接触误差只有 0.017×身高）。
    // 这不是某条配方的个别问题：库里 12 条配方都是「先接触、后头/转身」的结构。
    // 所以修在**求解顺序**上，而不是逐条调配方。
    const orderedGoals = intent.goals.slice().sort((a, b) => {
      const rank = (g) => g.type==='cross_legged'?-1:g.type==='contact'?1:0;
      return rank(a) - rank(b);
    });
    // 协同权限：**AI 声明优先**（intent.allowedParts / intent.preserveParts），
    // 没声明才按目标类型推导。求解器只执行声明，不再替 AI 决定。
    const solvePermission = partPermission(adapter, intent);
    for (const goal of orderedGoals) {
      let solved;
      try { solved = solveGoal(adapter, rots, goal, { intent, camera, baseWorld, contactSurfaces:input.contactSurfaces, permission: solvePermission }); }
      catch (err) { solved = { rots, result: { type: goal.type, status: 'error', reason: String((err && err.message) || err) } }; }
      rots = solved.rots;
      goalResults.push(solved.result);
      if (goal.type === 'direction_offset' && solved.result.status === 'success') {
        directionTargets.set(solved.result, offsetTarget(adapter, goal, adapter.evaluate(rots), adapter.evaluate(null)).direction);
      }
      if (solved.result.coordinationDegrees) coordination = Math.max(coordination, solved.result.coordinationDegrees);
    }
    // 结果要按**用户写的顺序**汇报，不能按求解顺序。
    const resultsByGoal = new Map();
    goalResults.forEach((r, i) => resultsByGoal.set(orderedGoals[i], r));
    goalResults.length = 0;
    for (const goal of intent.goals) goalResults.push(resultsByGoal.get(goal));
    let world = adapter.evaluate(rots);
    let lockResults = checkLocks(checks, adapter, world);
    const notes = [];
    // Leg IK fired by a foot lock legitimately moves that leg; declare it so validation can whitelist it
    // instead of reporting the repair as an unrelated bone change.
    const coordinationParts = goalResults.map((g) => g.coordinationPart).filter(Boolean);
    const movesUpperBody = intent.goals.some(g => ['turn','spine','posture','sit','locomotion'].includes(g.type));
    const legsRestoredByLock = [];
    for (const c of checks) {
      if (!c.restore) continue;
      if (c.part === 'hand' && ((!coordination && !movesUpperBody) || intent.goals.some(g =>
        g.effector?.side === c.side || g.side === c.side || g.side === 'both' ||
        (g.type === 'gesture' && !g.side && !['wave','salute','punch','handshake'].includes(g.name))))) continue;
      const violated = lockResults.find((x) => x.id === c.id && !x.satisfied);
      if (!violated) continue;
      try {
        const restored = c.restore(rots);
        const restoredWorld = adapter.evaluate(restored);
        const restoredLocks = checkLocks(checks, adapter, restoredWorld);
        if (restoredLocks.find((x) => x.id === c.id).satisfied) {
          rots = restored; world = restoredWorld; lockResults = restoredLocks;
          const kind = c.part === 'foot' ? 'leg' : 'arm';
          notes.push('lock ' + c.id + ' 由 ' + kind + ' IK 复位');
          coordinationParts.push(kind + '.' + c.side);
          if(c.part==='hand')coordinationParts.push('hand.' + c.side);
          if (c.part === 'foot' && !legsRestoredByLock.includes(c.id)) legsRestoredByLock.push(c.id);
          const rec = lockResults.find((x) => x.id === c.id);
          if (rec) rec.restoredBy = kind + '-ik';
        }
      } catch (e) { notes.push('lock ' + c.id + ' 无法复位: ' + ((e && e.message) || e)); }
    }
    const bundle = refineContactBundle(adapter, rots, intent, goalResults, checks, {
      camera, baseWorld, contactSurfaces: input.contactSurfaces,
    });
    if (bundle?.converged) {
      rots = bundle.rots;
      world = adapter.evaluate(rots);
      lockResults = checkLocks(checks, adapter, world);
      for (const {index,error,angle,elbow,wrist,point,palm} of bundle.evidence) {
        const g = goalResults[index];
        Object.assign(g, {contactErrorH:r4(error),palmErrorDegrees:r4(angle),
          effectorDirectionErrorDegrees:r4(angle),elbowBendDegrees:r4(elbow),wristBendDegrees:r4(wrist),
          effectorPoint:palm.map(v=>r4(v/adapter.heightUnits)),palmCenter:palm.map(v=>r4(v/adapter.heightUnits)),
          anchor:point.map(v=>r4(v/adapter.heightUnits))});
      }
      for (const c of checks) coordinationParts.push('leg.'+c.side);
    }
    for (const [index, g] of goalResults.entries()) {
      if (g.status !== 'success' && g.status !== 'partial') continue;
      const goal = intent.goals[index];
      let finalError = null;
      if (g.type === 'joint') {
        const finalDegrees = g.hinge ? hingeDegrees(g.hinge, name => world.pos.get(name)) :
          jointDegrees(adapter.rig.restQuat(g.bone), rots.get(g.bone) || adapter.rig.restQuat(g.bone), g.axis);
        finalError = finalDegrees === null ? Infinity : Math.abs(finalDegrees - g.achievedDegrees);
        if (finalError > .1) g.finalDegrees = finalDegrees;
        else finalError = null;
      } else if (directionTargets.has(g)) {
        const actual = offsetTarget(adapter, goal, world, adapter.evaluate(null)).direction;
        finalError = angleBetween(actual, directionTargets.get(g));
        if (finalError <= .5) finalError = null;
      } else if (g.type === 'hand_height') {
        const wrist = adapter.chain(g.side, 'arm').lowerEnd;
        const actual = world.pos.get(wrist)[1] / adapter.heightUnits;
        if (Math.abs(actual - g.achievedHeightH) > .005) {
          g.finalHeightH = r4(actual);
          finalError = Math.abs(actual - g.achievedHeightH);
        }
      }
      if (finalError !== null) {
        g.status = 'unreachable';
        g.reason = 'combined-goal-conflict';
        // 记清楚**差多少**、单位是什么 —— 用户要的是可操作的信息，不是「没能同时达到」。
        g.finalErrorDegrees = (g.type === 'hand_height') ? r4(finalError * adapter.heightUnits * 100) : r4(finalError);
        g.finalErrorUnit = (g.type === 'hand_height') ? 'cm' : 'degrees';
        continue;
      }
      if (g.type !== 'contact' || g.status !== 'success') continue;
      const anchor = adapter.contactAnchor(g.part,g.targetSide,rots,input.contactSurfaces?.[g.part+'.'+g.targetSide]);
      const point = contactTargetPoint(adapter,g.part,g.targetSide,anchor,g.gapH||0,world,g.lateralOffsetCm);
      const effector = adapter.contactEffector?.(g.side,g.landmark||'palm',rots)?.point||adapter.palmFrame(g.side,world).palmCenter;
      g.contactErrorH = r4(S.vDist(point, effector) / adapter.heightUnits);
      // 复核用的是**这一版实测**（复核阶段在别的目标/锁定生效之后跑）。
      if (g.geometry) {
        g.geometry.distanceCm = r4(S.vDist(point, effector) / adapter.heightUnits * adapter.heightUnits * 100);
        g.geometry.localPenetrationCm = r4(Math.max(0, -S.vDot(S.vSub(effector, anchor.point), anchor.normal) / adapter.heightUnits * 100));
      }
      if (g.contactErrorH > g.toleranceH) { g.status = 'unreachable'; g.reason = 'contact-shifted-after-lock'; }
    }
    // ---- 保留部位：必须真的不动 ---------------------------------------------
    // AI 声明 preserveParts（用户说「上臂方向和肘部位置不变」）时，
    // 求解器**不许**靠偷偷动这块来把误差凑成 0：
    // 动了就复位到基准姿势，并按复位后的**真实误差**重新判定目标是否达成。
    const preservedReport = [];
    const preservedExtra = [];
    if (solvePermission.preservedBones.size) {
      const moved = adapter.diff(committedBase, rots)
        .filter(d => solvePermission.preservedBones.has(d.bone) && d.degrees > NOISE_DEG);
      if (moved.length) {
        const next = new Map(rots);
        moved.forEach(d => { if (committedBase.get(d.bone)) next.set(d.bone, committedBase.get(d.bone)); });
        rots = next;
        world = adapter.evaluate(rots);
        lockResults = checkLocks(checks, adapter, world);
        moved.forEach(d => preservedReport.push({
          bone: d.bone, part: solvePermission.partOf(d.bone), degrees: r4(d.degrees),
        }));
        notes.push('保留部位已复位: ' + moved.map(d => d.bone + '(' + r4(d.degrees) + '°)').join('、'));
      }
      // 复位后重新量受影响的目标（掌心方向）—— 如实回报「没做到」，不粉饰。
      for (const [index, g] of goalResults.entries()) {
        if (g.type !== 'palm' || !g.palm) continue;
        const goal = intent.goals[index];
        if (!goal || goal.type !== 'palm') continue;
        const desired = resolveDirection(goal.directionVector, intent, adapter, camera, baseWorld);
        const frames = adapter.capabilities().palmFrames || {};
        for (const entry of g.palm) {
          const sign = (frames[entry.side] && frames[entry.side].normalSign) || 1;
          const wanted = S.vMul(S.vNorm(desired), sign);
          const actual = adapter.palmFrame(entry.side, world).normal;
          const error = Math.acos(Math.max(-1, Math.min(1, S.vDot(actual, wanted)))) * DEG;
          entry.errorDegrees = r4(error);
          if (error > 20) {
            preservedExtra.push({
              part: 'forearm.' + entry.side,
              side: entry.side,
              reason: '掌心方向未达标：按要求保留了上臂/肘部，前臂不能自旋来补角度',
              residualErrorDegrees: r4(error),
            });
            if (g.status === 'success') { g.status = 'partial'; g.reason = 'preserved-part-restored'; }
          }
        }
        g.maxErrorDegrees = r4(Math.max(...g.palm.map(p => p.errorDegrees || 0)));
        if (g.requiredExtraParts) g.requiredExtraParts = g.requiredExtraParts.concat(preservedExtra);
        else g.requiredExtraParts = preservedExtra.slice();
      }
    }
    const v = validateSolution(adapter, base, rots, intent, { permission: solvePermission });
    const actualChanges = base === committedBase ? v.changes : adapter.diff(committedBase, rots)
      .map(change => ({ bone: change.bone, degrees: r4(change.degrees), part: solvePermission.partOf(change.bone) }));
    // AI 声明「哪些目标允许近似」（intent.approxGoals）——
    // 这些目标的 partial 不算失败，但必须在回执里写明是**近似达成**。
    const approxSet = new Set(Array.isArray(intent.approxGoals) ? intent.approxGoals : []);
    const approximatedGoals = [];
    goalResults.forEach((g, index) => {
      if (!approxSet.has(index) || g.status !== 'partial') return;
      approximatedGoals.push({ index, type: g.type, reason: g.reason || null });
      g.approximated = true;
    });
    const goalStatuses = goalResults.map((g, index) =>
      (approxSet.has(index) && g.status === 'partial') ? 'success' : g.status);
    // 需要额外部位参与（AI 据此决定扩大协同范围还是问用户）
    const requiredExtraParts = goalResults.flatMap((g, index) =>
      (g.requiredExtraParts || []).map((item) => ({ goalIndex: index, ...item })));
    const allGoalsOk=goalStatuses.length>0&&goalStatuses.every(status=>status==='success');
    const readyForRender=goalResults.length>0&&goalResults.every(goal=>goal.status==='success'||
      (input.verifyPose&&goal.reason==='cross-legged-floor-unmeasured'));
    let status = 'success';
    let reason = null;
    // 一根骨都没改动 → 绝不能报「已执行 / 部分完成」。
    // 画面上什么都没变，回复却说动了，那是在骗用户（用户亲眼看得见）。
    //
    // 2.0.3：**具体原因优先于「没改动」**。原来这条 no-effect 在最前面，
    // 把 unsupported / unreachable 整个盖住了 —— 用户只看到「没有改变任何关节」，
    // 实际是「目标够不到」或「这个角色没这个能力」。两条更准确的中文文案
    // （"目标超出可及范围" / "当前角色缺少这个动作需要的骨骼能力"）其实早就写好了，
    // 只是永远走不到。
    if (v.errors.length) { status = 'error'; reason = v.errors[0].code; }
    else if (goalStatuses.includes('error')) { status = 'error'; reason = 'goal-error'; }
    else if (goalStatuses.includes('unsupported')) { status = 'unsupported'; reason = 'capability-missing'; }
    else if (bundle && !bundle.converged) { status = 'error'; reason = 'contact-bundle-not-converged'; }
    else if (goalStatuses.includes('unreachable')) { status = 'unreachable'; reason = 'goal-unreachable'; }
    else if(intent.requireAllGoals&&!readyForRender){status='unreachable';reason='requires-all-goals';}
    else if(lockResults.some(lock=>!lock.satisfied&&(lock.source==='user'||intent.onConflict!=='partial'))){
      status='unreachable';reason='lock-conflict';
    }
    else if (!actualChanges.length) {
      // 所有目标都判定成功、却一根骨都不用动 → **目标本来就已达成**，不是「做失败」。
      // 例：「站直一点」而角色本来就是站直的（2026-11-11 第 51 题的实测根因）。
      if (allGoalsOk) { status = 'success'; reason = 'already-satisfied'; }
      else { status = 'no-effect'; reason = 'no-bone-change'; }
    }
    else {
      const violated = lockResults.filter((l) => !l.satisfied);
      if (violated.length) {
        if (intent.onConflict === 'partial') { status = 'partial'; reason = 'lock-relaxed'; }
        else { status = 'unreachable'; reason = 'lock-conflict'; }
      } else if (goalStatuses.includes('partial')) { status = 'partial'; reason = 'partial-capability'; }
    }
    const result = {
      protocol: I.PROTOCOL, requestId: intent.requestId, status, reason, committed: false,
      baseStateVersion: baseVersion, stateVersion: baseVersion,
      adapter: { adapterId: caps.adapterId, characterId: caps.characterId, assetId: caps.assetId, rigId: caps.rigId, heightUnits: r4(caps.heightUnits) },
      requestedCharacterId: (intent.character && intent.character.id) || null,
      resolution: (intent.character && intent.character.id && intent.character.id !== caps.characterId) ? 'cross-character-resolve' : 'same-character',
      mode: intent.base.mode, goals: goalResults, changes: actualChanges, locks: lockResults,
      validation: { errors: v.errors }, notes,
      // 协同范围：AI 声明了什么、求解器照着做了什么、哪些部位没授权、哪些被复位。
      coordinationScope: {
        declared: solvePermission.declared,
        allowedParts: solvePermission.allowedParts,
        allowedSource: solvePermission.allowedSource,
        preservedParts: solvePermission.preservedParts,
        restoredBones: preservedReport,
      },
      requiredExtraParts,
      approximatedGoals,
      coordination: { degrees: coordination, parts: coordinationParts, legsRestoredByLock,
        solver: bundle ? {method:'damped-least-squares', iterations:bundle.iterations, converged:bundle.converged,
          ...(bundle.converged ? {} : {bestCandidate: {contacts:bundle.evidence.map(e=>({
            goalIndex:e.index, errorHeight:r4(e.error), palmErrorDegrees:r4(e.angle),
          })),feet:bundle.feet}}) } : null },
    };
    if (reason === 'already-satisfied') {
      // A successful no-op must keep the exact scene and revision used by the observer.
      if (writeState && !writeState.acknowledge(token)) {
        result.status = 'stale';
        result.reason = 'superseded';
      }
      result.message = messageFor(result);
      return result;
    }
    if (input.preview) return { ...result, message: messageFor(result) };
    if ((status === 'success' || status === 'partial') && input.verifyPose) {
      const verification = input.verifyPose(rots, result);
      if (verification && !verification.ok) {
        const incomplete=intent.requireAllGoals&&result.status==='partial';
        result.status = incomplete?'unreachable':'render-mismatch';
        result.reason = incomplete?'requires-all-goals':'rendered-pose-mismatch';
        result.verification = verification;
        result.message = incomplete?messageFor(result):'画面中的动作未通过核对，已恢复原姿势。';
        if (state) state.fail(token, result, result.reason);
        return result;
      }
      if (verification) result.verification = verification;
    }
    result.message = messageFor(result);
    if (result.status === 'success' || result.status === 'partial') {
      if (state) {
        const c = state.commit(token, { rots, intent, result });
        if (!c.ok) {
          result.status = 'stale'; result.reason = 'superseded'; result.committed = false;
          result.message = messageFor({ status: 'stale', reason: '新请求已生效' });
          return result;
        }
        result.committed = true; result.stateVersion = c.version;
      } else { result.committed = true; result.stateVersion = baseVersion + 1; }
      result.message = messageFor(result);
      return result;
    }
    if (state) state.fail(token, result, reason);
    result.message = messageFor(result);
    return result;
  }

  return { execute, legCrossing, expandContactEdit, solveGoal, contactSide, clipFor, transientMessage, checkLocks, lockSpecs, validateSolution, messageFor, bonePartMap, angleBetween, quatTwist, bodyYawDeg, jointDegrees, hingeDegrees,
    contactJointLimits:{wrist:WRIST_BEND_LIMIT,elbow:ELBOW_BEND_LIMIT} };
});
