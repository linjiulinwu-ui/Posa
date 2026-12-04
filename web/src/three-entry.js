// src/three-entry.js — vendor entry for the Posa single-file build.
//
// The shipped dist/index.html must run from classic <script> tags with no bare
// ESM imports, so three.js is bundled here as one IIFE that only assigns to
// window.PF.Three. Nothing else in src/ imports 'three' at runtime.
//
// Built by tools/preview-stage/build-stage.mjs (esbuild 0.28.2, three 0.187.0):
//   node tools/preview-stage/build-stage.mjs
//   -> tools/preview-stage/vendor/three.bundle.js   (+ optional --out for dist)
//
// Runtime contract: window.PF.Three = { THREE, GLTFLoader, RoomEnvironment }
// src/stage3d.js must not import anything; it reads window.PF.Three.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const PF = (window.PF = window.PF || {});
PF.Three = {
  THREE,
  GLTFLoader,
  // Procedural studio environment map source (no external files, keeps the
  // app fully offline). Optional for callers; stage3d falls back gracefully.
  RoomEnvironment,
  REVISION: THREE.REVISION,
};
