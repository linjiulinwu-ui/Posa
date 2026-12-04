/* Dual-quaternion skinning for three r187 skinned meshes.
   Static GLB assets deform with LBS; DQS removes the candy-wrapper collapse
   that LBS produces at large joint angles. Patch is opt-in via ?dqs=1. */
(function (root) {
  'use strict';
  const VERSION = 1;

  const DQ_FUNCS = [
    '#ifdef USE_SKINNING',
    'vec4 dqQuatFromMat( const in mat4 m ) {',
    '  vec3 r0 = m[0].xyz, r1 = m[1].xyz, r2 = m[2].xyz;',
    '  float tr = r0.x + r1.y + r2.z;',
    '  vec4 q;',
    '  if ( tr > 0.0 ) {',
    '    float s = sqrt( tr + 1.0 ) * 2.0;',
    '    q = vec4( ( r1.z - r2.y ) / s, ( r2.x - r0.z ) / s, ( r0.y - r1.x ) / s, 0.25 * s );',
    '  } else if ( r0.x > r1.y && r0.x > r2.z ) {',
    '    float s = sqrt( 1.0 + r0.x - r1.y - r2.z ) * 2.0;',
    '    q = vec4( 0.25 * s, ( r0.y + r1.x ) / s, ( r2.x + r0.z ) / s, ( r1.z - r2.y ) / s );',
    '  } else if ( r1.y > r2.z ) {',
    '    float s = sqrt( 1.0 + r1.y - r0.x - r2.z ) * 2.0;',
    '    q = vec4( ( r0.y + r1.x ) / s, 0.25 * s, ( r1.z + r2.y ) / s, ( r2.x - r0.z ) / s );',
    '  } else {',
    '    float s = sqrt( 1.0 + r2.z - r0.x - r1.y ) * 2.0;',
    '    q = vec4( ( r2.x + r0.z ) / s, ( r1.z + r2.y ) / s, 0.25 * s, ( r0.y - r1.x ) / s );',
    '  }',
    '  float n = length( q );',
    '  return n > 1e-8 ? q / n : vec4( 0.0, 0.0, 0.0, 1.0 );',
    '}',
    'vec4 dqMul( const in vec4 a, const in vec4 b ) {',
    '  return vec4( a.w * b.xyz + b.w * a.xyz + cross( a.xyz, b.xyz ), a.w * b.w - dot( a.xyz, b.xyz ) );',
    '}',
    'vec3 dqRotate( const in vec3 v, const in vec4 q ) {',
    '  vec4 qc = vec4( -q.xyz, q.w );',
    '  return dqMul( dqMul( q, vec4( v, 0.0 ) ), qc ).xyz;',
    '}',
    'void dqBlend( const in mat4 m0, const in mat4 m1, const in mat4 m2, const in mat4 m3, const in vec4 w,',
    '              out vec4 qOut, out vec3 tOut ) {',
    '  vec4 q0 = dqQuatFromMat( m0 );',
    '  vec4 q1 = dqQuatFromMat( m1 );',
    '  vec4 q2 = dqQuatFromMat( m2 );',
    '  vec4 q3 = dqQuatFromMat( m3 );',
    '  vec4 ref = q0;',
    '  float best = w.x;',
    '  if ( w.y > best ) { best = w.y; ref = q1; }',
    '  if ( w.z > best ) { best = w.z; ref = q2; }',
    '  if ( w.w > best ) { ref = q3; }',
    '  float s0 = dot( q0, ref ) < 0.0 ? -1.0 : 1.0;',
    '  float s1 = dot( q1, ref ) < 0.0 ? -1.0 : 1.0;',
    '  float s2 = dot( q2, ref ) < 0.0 ? -1.0 : 1.0;',
    '  float s3 = dot( q3, ref ) < 0.0 ? -1.0 : 1.0;',
    '  vec4 qr = w.x * s0 * q0 + w.y * s1 * q1 + w.z * s2 * q2 + w.w * s3 * q3;',
    '  float n = length( qr );',
    '  vec4 q = n > 1e-8 ? qr / n : vec4( 0.0, 0.0, 0.0, 1.0 );',
    '  vec4 d = 0.5 * ( w.x * s0 * dqMul( vec4( m0[3].xyz, 0.0 ), q0 )',
    '                 + w.y * s1 * dqMul( vec4( m1[3].xyz, 0.0 ), q1 )',
    '                 + w.z * s2 * dqMul( vec4( m2[3].xyz, 0.0 ), q2 )',
    '                 + w.w * s3 * dqMul( vec4( m3[3].xyz, 0.0 ), q3 ) );',
    '  if ( n > 1e-8 ) d /= n;',
    '  qOut = q;',
    '  tOut = 2.0 * dqMul( d, vec4( -q.xyz, q.w ) ).xyz;',
    '}',
    '#endif'
  ].join( '\n' );

  const SKIN_VERTEX = [
    '#ifdef USE_SKINNING',
    '  vec4 dqSkinVertex = bindMatrix * vec4( transformed, 1.0 );',
    '  vec4 dqQ; vec3 dqT;',
    '  dqBlend( boneMatX, boneMatY, boneMatZ, boneMatW, skinWeight, dqQ, dqT );',
    '  transformed = ( bindMatrixInverse * vec4( dqRotate( dqSkinVertex.xyz, dqQ ) + dqT, 1.0 ) ).xyz;',
    '#endif'
  ].join( '\n' );

  const SKIN_NORMAL = [
    '#ifdef USE_SKINNING',
    '  vec4 dqQn; vec3 dqTn;',
    '  dqBlend( boneMatX, boneMatY, boneMatZ, boneMatW, skinWeight, dqQn, dqTn );',
    '  objectNormal = dqRotate( objectNormal, dqQn );',
    '#ifdef USE_TANGENT',
    '  objectTangent = dqRotate( objectTangent, dqQn );',
    '#endif',
    '#endif'
  ].join( '\n' );

  let patchCount = 0;

  function patchMaterial( material ) {
    if ( ! material || material.userData.dqsPatched ) return material;
    const patched = material.clone();
    patched.userData.dqsPatched = true;
    patched.onBeforeCompile = ( shader ) => {
      shader.vertexShader = shader.vertexShader
        .replace( '#include <skinning_pars_vertex>', '#include <skinning_pars_vertex>\n' + DQ_FUNCS )
        .replace( '#include <skinning_vertex>', SKIN_VERTEX )
        .replace( '#include <skinnormal_vertex>', SKIN_NORMAL );
    };
    patched.customProgramCacheKey = () => 'dqs-v' + VERSION;
    patched.needsUpdate = true;
    patchCount += 1;
    return patched;
  }

  function enable( objects ) {
    const list = [];
    const collect = ( obj ) => {
      if ( ! obj ) return;
      if ( obj.isSkinnedMesh || obj.isMesh ) list.push( obj );
      if ( obj.children ) for ( const child of obj.children ) collect( child );
    };
    if ( Array.isArray( objects ) ) for ( const o of objects ) collect( o );
    else collect( objects );

    let meshes = 0;
    for ( const mesh of list ) {
      if ( ! mesh.isMesh ) continue;
      mesh.material = patchMaterial( mesh.material );
      if ( mesh.customDepthMaterial ) mesh.customDepthMaterial = patchMaterial( mesh.customDepthMaterial );
      if ( mesh.customDistanceMaterial ) mesh.customDistanceMaterial = patchMaterial( mesh.customDistanceMaterial );
      meshes += 1;
    }
    root.POSA_DQS_ENABLED = meshes > 0;
    return { meshes, patches: patchCount, version: VERSION };
  }

  const requested = () => {
    if ( root.POSA_DQS === true ) return true;
    try { return /(^|[?&])dqs=1(&|$)/.test( root.location.search || '' ); } catch ( e ) { return false; }
  };

  root.POSA_DQS_SKIN = { VERSION, enable, requested };
})( typeof window !== 'undefined' ? window : globalThis );
