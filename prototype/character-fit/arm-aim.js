// Calibrated limb directions use measured bone endpoints, independently of bind Euler angles.
(() => {
  function align({T,bones,root,next,chains,sides,direction,perSideDirections,lowerDirections,frameBone}) {
    root.updateMatrixWorld(true);
    const frame=bones.get(frameBone),q=frame.bone.getWorldQuaternion(new T.Quaternion()).multiply(frame.inverseWorld);
    let target;const results=[];
    const point=name=>bones.get(name).bone.getWorldPosition(new T.Vector3());
    function aim(name,child,desired=target) {
      root.updateMatrixWorld(true);
      const entry=bones.get(name),current=point(child).sub(point(name)).normalize();
      const world=entry.bone.getWorldQuaternion(new T.Quaternion()).premultiply(new T.Quaternion().setFromUnitVectors(current,desired));
      const local=entry.bone.parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(world);
      entry.bone.quaternion.copy(local);root.updateMatrixWorld(true);
      const delta=entry.inverseWorld.clone().invert().multiply(entry.rest.clone().invert().multiply(local)).multiply(entry.inverseWorld);
      const e=new T.Euler().setFromQuaternion(delta,'ZXY');
      next[name]=[[[0,0,1],T.MathUtils.radToDeg(e.z)],[[1,0,0],T.MathUtils.radToDeg(e.x)],[[0,1,0],T.MathUtils.radToDeg(e.y)]];
    }
    for(const side of sides){target=new T.Vector3(...(perSideDirections?.[side]||direction)).applyQuaternion(q).normalize();const lowerTarget=lowerDirections?.[side]?new T.Vector3(...lowerDirections[side]).applyQuaternion(q).normalize():target;const c=chains[side];if(!c||![c.upper,c.lower,c.hand].every(n=>bones.has(n)))throw Error('角色缺少手臂标定映射');aim(c.upper,c.lower);aim(c.lower,c.hand,lowerTarget);
      const upper=point(c.lower).sub(point(c.upper)).normalize(),lower=point(c.hand).sub(point(c.lower)).normalize();
      results.push({side,requestedDirection:target.toArray(),requestedLowerDirection:lowerTarget.toArray(),upperDirection:upper.toArray(),lowerDirection:lower.toArray(),maxDirectionErrorDegrees:T.MathUtils.radToDeg(Math.acos(T.MathUtils.clamp(Math.min(upper.dot(target),lower.dot(lowerTarget)),-1,1)))});
    }
    return results;
  }
  function orientPalms({T,bones,root,next,chains,sides,direction,palmFrames}) {
    const point=n=>bones.get(n).bone.getWorldPosition(new T.Vector3()),requested=new T.Vector3(...direction).normalize(),results=[];
    for(const side of sides){
      root.updateMatrixWorld(true);const c=chains[side],p=palmFrames[side];
      const normal=()=>point(p.little).sub(point(p.index)).cross(point(p.middle).sub(point(c.hand))).normalize().multiplyScalar(p.normalSign);
      const axis=point(c.hand).sub(point(c.lower)).normalize(),from=normal(),projected=requested.clone().addScaledVector(axis,-requested.dot(axis));
      if(projected.length()<.1){results.push({side,status:'unreachable',errorDegrees:90});continue}
      projected.normalize();const angle=Math.atan2(axis.dot(from.clone().cross(projected)),from.dot(projected));
      const entry=bones.get(c.lower),world=entry.bone.getWorldQuaternion(new T.Quaternion()).premultiply(new T.Quaternion().setFromAxisAngle(axis,angle));
      const local=entry.bone.parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(world);
      entry.bone.quaternion.copy(local);root.updateMatrixWorld(true);
      let error=T.MathUtils.radToDeg(Math.acos(T.MathUtils.clamp(normal().dot(requested),-1,1))),wristCorrection=0;
      if(error>1e-4&&error<=20){
        const hand=bones.get(c.hand),handWorld=hand.bone.getWorldQuaternion(new T.Quaternion()).premultiply(new T.Quaternion().setFromUnitVectors(normal(),requested)),handLocal=hand.bone.parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(handWorld);
        hand.bone.quaternion.copy(handLocal);root.updateMatrixWorld(true);wristCorrection=error;
        const hd=hand.inverseWorld.clone().invert().multiply(hand.rest.clone().invert().multiply(handLocal)).multiply(hand.inverseWorld),he=new T.Euler().setFromQuaternion(hd,'ZXY');
        next[c.hand]=[[[0,0,1],T.MathUtils.radToDeg(he.z)],[[1,0,0],T.MathUtils.radToDeg(he.x)],[[0,1,0],T.MathUtils.radToDeg(he.y)]];
        error=T.MathUtils.radToDeg(Math.acos(T.MathUtils.clamp(normal().dot(requested),-1,1)));
      }
      const delta=entry.inverseWorld.clone().invert().multiply(entry.rest.clone().invert().multiply(local)).multiply(entry.inverseWorld),e=new T.Euler().setFromQuaternion(delta,'ZXY');
      next[c.lower]=[[[0,0,1],T.MathUtils.radToDeg(e.z)],[[1,0,0],T.MathUtils.radToDeg(e.x)],[[0,1,0],T.MathUtils.radToDeg(e.y)]];
      results.push({side,status:error<1?'matched':'unreachable',normal:normal().toArray(),errorDegrees:error,wristCorrectionDegrees:wristCorrection,twistChangeDegrees:T.MathUtils.radToDeg(angle)});
    }
    return results;
  }
  window.POSA_ARM_AIM={align,orientPalms};
})();
