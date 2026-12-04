/* ground-check.js — measures whether a rendered pose is standing on the floor.
 * Pure geometry on the actual skinned vertices, so the numbers describe the picture,
 * not the joint skeleton. No writes, no state, callable on demand. */
(function (root) {
  'use strict';

  function hull2d(points) {
    const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    const upper = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    lower.pop(); upper.pop();
    return lower.concat(upper);
  }

  function polygonArea(poly) {
    let a = 0;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return Math.abs(a) / 2;
  }

  function pointInPolygon(p, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], zi = poly[i][1], xj = poly[j][0], zj = poly[j][1];
      if ((zi > p[1]) !== (zj > p[1]) && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi || 1e-12) + xi) inside = !inside;
    }
    return inside;
  }

  function nearestPolygonEdgePoint(p, poly) {
    let nearest = null, best = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const len2 = dx * dx + dz * dz || 1e-12;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2));
      const qx = a[0] + t * dx, qz = a[1] + t * dz;
      const distance = Math.hypot(p[0] - qx, p[1] - qz);
      if (distance < best) { best = distance; nearest = [qx, qz]; }
    }
    return nearest ? { point: nearest, distance: best } : null;
  }

  function distanceToPolygonEdge(p, poly) {
    return nearestPolygonEdgePoint(p, poly)?.distance ?? Infinity;
  }

  function findSkinned(objects) {
    const meshes = new Set();
    function visit(object) {
      if (!object) return;
      if (object.isSkinnedMesh) meshes.add(object);
      for (const child of object.children || []) visit(child);
    }
    for (const object of objects || []) visit(object);
    if (meshes.size === 1) return [...meshes][0];
    const surfaces = [...meshes].filter(mesh => mesh.userData?.posaSupportSurface === true);
    return surfaces.length === 1 ? surfaces[0] : null;
  }

  // Long, head-bound geometry can extend below the hips while seated. Using it
  // as a weight-bearing surface lifts the body into the air. Classify only the
  // hanging part below the bind neck, retaining the face/head as real support.
  // This is a support classification, not a claim that hair collisions are solved.
  const supportMasks = new WeakMap();
  function supportMask(mesh) {
    if (supportMasks.has(mesh)) return supportMasks.get(mesh);
    const p=mesh.geometry.attributes.position, j=mesh.geometry.attributes.skinIndex,
      w=mesh.geometry.attributes.skinWeight, skeleton=mesh.skeleton;
    const names=skeleton?.bones.map(bone=>bone.name)||[];
    const neck=names.findIndex(name=>/(?:neck)/i.test(name));
    const mask=new Uint8Array(p.count); mask.fill(1);
    if (neck>=0 && skeleton.boneInverses[neck] && j && w) {
      const neckY=skeleton.boneInverses[neck].clone().invert().elements[13];
      let lo=Infinity,hi=-Infinity;
      for(let i=0;i<p.count;i++){const y=p.getY(i);lo=Math.min(lo,y);hi=Math.max(hi,y);}
      const cutoff=neckY-(hi-lo)*.04;
      const head=new Set(names.flatMap((name,i)=>/(?:head|neck|hair)/i.test(name)?[i]:[]));
      for(let i=0;i<p.count;i++){
        if(p.getY(i)>=cutoff)continue;
        let weight=0,total=0;
        for(let k=0;k<4;k++){const value=w.getComponent(i,k);total+=value;if(head.has(j.getComponent(i,k)))weight+=value;}
        if(weight>.5*total && total>0)mask[i]=0;
      }
    }
    supportMasks.set(mesh,mask); return mask;
  }

  function supportHeight(options) {
    const mesh=options?.mesh||findSkinned(options?.objects);
    if(!mesh)return null;
    const p=mesh.geometry.attributes.position, mask=supportMask(mesh),v=mesh.position.clone();
    mesh.updateMatrixWorld?.(true);mesh.skeleton?.update?.();
    let minY=Infinity,fullMinY=Infinity,excluded=0;
    for(let i=0;i<p.count;i++){
      v.fromBufferAttribute(p,i);mesh.applyBoneTransform?.(i,v);v.applyMatrix4(mesh.matrixWorld);
      fullMinY=Math.min(fullMinY,v.y);
      if(mask[i])minY=Math.min(minY,v.y);else excluded++;
    }
    if(!Number.isFinite(minY))return null;
    return {minY,fullMinY,excludedVertices:excluded,method:'skin-weight-and-bind-neck-support'};
  }

  function measure(options) {
    const o = options || {};
    const standing = o.standing === true;
    const mesh = o.mesh || findSkinned(o.objects);
    if (!mesh) return { ok: false, reason: 'no-skinned-mesh' };
    const geo = mesh.geometry;
    const pos = geo.attributes.position;
    const skinIndex = geo.attributes.skinIndex;
    const skinWeight = geo.attributes.skinWeight;
    const boneNames = mesh.skeleton?.bones?.map(bone => bone.name) || [];
    const footIndices = standing ? new Set(boneNames.flatMap((name, index) =>
      /(?:foot|toe|ankle)/i.test(name) ? [index] : [])) : null;
    const v = mesh.position.clone();
    if (mesh.updateMatrixWorld) mesh.updateMatrixWorld(true);
    if (mesh.skeleton && mesh.skeleton.update) mesh.skeleton.update();
    const n = pos.count;
    const support = supportMask(mesh);
    const world = new Float32Array(n * 3);
    const skinned = typeof mesh.applyBoneTransform === 'function';
    let minYLocal = Infinity, maxYLocal = -Infinity;
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(pos, i);
      if (skinned) mesh.applyBoneTransform(i, v);
      if (v.y < minYLocal) minYLocal = v.y;
      if (v.y > maxYLocal) maxYLocal = v.y;
      v.applyMatrix4(mesh.matrixWorld);
      world[i * 3] = v.x; world[i * 3 + 1] = v.y; world[i * 3 + 2] = v.z;
    }
    const groundY = typeof o.groundY === 'number' ? o.groundY : 0;
    let minY = Infinity, maxY = -Infinity, supportMinY=Infinity, hangingMinY=Infinity, supportContacts=0;
    for (let i = 0; i < n; i++) { const y = world[i * 3 + 1]; if (y < minY) minY = y; if (y > maxY) maxY = y; if(support[i])supportMinY=Math.min(supportMinY,y);else hangingMinY=Math.min(hangingMinY,y); }
    const height = maxY - minY;
    const tol = height * (typeof o.contactFraction === 'number' ? o.contactFraction : 0.004);
    const contact = [];
    const partCount = new Map();
    for (let i = 0; i < n; i++) {
      const y = world[i * 3 + 1];
      if (Math.abs(y - groundY) > tol) continue;
      if(support[i])supportContacts++;
      if (skinIndex && skinWeight) {
        let boneIdx = 0, bw = -1, footWeight = 0, totalWeight = 0;
        for (let k = 0; k < 4; k++) {
          const weight = skinWeight.getComponent(i, k);
          const index = skinIndex.getComponent(i, k);
          if (footIndices?.has(index)) footWeight += weight;
          totalWeight += weight;
          if (weight > bw && (!standing || footIndices.has(index))) { bw = weight; boneIdx = index; }
        }
        if (standing && !(footWeight > 0 && footWeight >= totalWeight * 0.5)) continue;
        const name = boneNames[boneIdx] || 'bone#' + boneIdx;
        partCount.set(name, (partCount.get(name) || 0) + 1);
      } else if (standing) continue;
      contact.push([world[i * 3], world[i * 3 + 2]]);
    }
    const poly = hull2d(contact);
    const area = poly.length >= 3 ? polygonArea(poly) : 0;
    // surface-area-weighted centroid over the posed triangles
    const idx = geo.index;
    let cx = 0, cy = 0, cz = 0, wsum = 0;
    const tri = idx ? idx.count / 3 : n / 3;
    for (let t = 0; t < tri; t++) {
      const a = idx ? idx.getX(t * 3) : t * 3, b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      const ax = world[a * 3], ay = world[a * 3 + 1], az = world[a * 3 + 2];
      const bx = world[b * 3], by = world[b * 3 + 1], bz = world[b * 3 + 2];
      const qx = world[c * 3], qy = world[c * 3 + 1], qz = world[c * 3 + 2];
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = qx - ax, vy = qy - ay, vz = qz - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const w = Math.hypot(nx, ny, nz) / 2;
      cx += w * (ax + bx + qx) / 3; cy += w * (ay + by + qy) / 3; cz += w * (az + bz + qz) / 3;
      wsum += w;
    }
    const com = wsum > 0 ? [cx / wsum, cy / wsum, cz / wsum] : [0, 0, 0];
    const projection = [com[0], com[2]];
    const usableSupport = area > 0 && wsum > 0 && Math.abs(minY - groundY) <= tol;
    const edge = usableSupport ? nearestPolygonEdgePoint(projection, poly) : null;
    const inside = edge ? edge.distance <= 1e-8 || pointInPolygon(projection, poly) : null;
    const shift = edge ? (inside ? 0 : edge.distance) : null;
    const parts = [...partCount.entries()].sort((a, b) => b[1] - a[1]).map(([bone, count]) => ({ bone, count }));
    return {
      ok: true,
      method: skinned ? 'skinned-vertices+area-weighted-centroid' : 'raw-vertices',
      vertices: n,
      triangles: tri,
      groundY,
      minY,
      maxY,
      height,
      penetration: Math.max(0, groundY - minY),
      bodySupport:{minY:supportMinY,penetration:Math.max(0,groundY-supportMinY),contactVertices:supportContacts,
        hangingGeometryPenetration:Math.max(0,groundY-hangingMinY),method:'skin-weight-and-bind-neck-support'},
      clearance: Math.max(0, minY - groundY),
      // The app re-grounds the model by writing modelRoot.position.y, so world minY is
      // ~0 by construction. minYLocal is the same skinning before that placement:
      // negative means the posed mesh would sink below the floor without the auto-shift.
      minYLocal,
      maxYLocal,
      penetrationLocal: Math.max(0, groundY - minYLocal),
      groundOffsetY: mesh.matrixWorld && mesh.matrixWorld.elements ? mesh.matrixWorld.elements[13] : 0,
      contactVertices: contact.length,
      contactFraction: n ? contact.length / n : 0,
      support: { hullVertices: poly.length, area, ...(standing ? { source: 'foot-skin-weights-at-floor' } : {}) },
      com,
      comInsideSupport: inside,
      shiftToStable: shift,
      supportShiftWorldXZ: edge ? (inside ? [0, 0] : edge.point.map((value, i) => value - projection[i])) : null,
      contactParts: parts.slice(0, 6),
      needShift: shift > 0.001,
    };
  }

  const api = { measure, supportHeight, hull2d, polygonArea, pointInPolygon, distanceToPolygonEdge, findSkinned };
  root.POSA_GROUND_CHECK = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
