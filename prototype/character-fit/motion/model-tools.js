/* model-tools.js — read-only inspection tools for Posa assets.
 * Filesystem tools (listFiles/readJson/readCsv/readGlbHeader/readPosaJoints) run in Node;
 * the packaged page gets readGlbHeader/readPosaJoints over the inlined GLB and the text
 * variants for JSON/CSV. Every call appends one audit line; nothing is ever written back. */
(function (root) {
  'use strict';
  const has = typeof require === 'function';
  let fs = null, path = null, crypto = null;
  if (has) { fs = require('fs'); path = require('path'); crypto = require('crypto'); }

  const ALLOWED_ROOTS = [];
  function allowRoots(roots) { ALLOWED_ROOTS.length = 0; for (const r of roots || []) ALLOWED_ROOTS.push(path.resolve(r)); return ALLOWED_ROOTS.slice(); }

  function assertAllowed(target) {
    if (!has) throw new Error('filesystem tools are Node-only');
    const abs = path.resolve(target);
    if (!ALLOWED_ROOTS.length) throw new Error('no allowed roots configured');
    const ok = ALLOWED_ROOTS.some((r) => abs === r || abs.startsWith(r + path.sep));
    if (!ok) throw new Error('path outside allowed roots: ' + abs);
    return abs;
  }

  function audit(entry) {
    if (!has || !fs) return;
    try {
      const dir = path.join(__dirname, 'out');
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, 'model-tools-audit.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
    } catch (e) { /* an audit failure must never change a read result */ }
  }

  function fingerprint(buf) {
    return crypto ? crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16).toUpperCase() : null;
  }

  function listFiles(target, options) {
    const o = options || {};
    const started = Date.now();
    const abs = assertAllowed(target);
    const st = fs.statSync(abs);
    const base = st.isDirectory() ? abs : path.dirname(abs);
    const entries = [];
    const walk = (dir, depth) => {
      if (depth > (o.depth || 0)) return;
      for (const name of fs.readdirSync(dir).sort()) {
        const full = path.join(dir, name);
        const s = fs.statSync(full);
        if (s.isDirectory()) { if (o.depth) walk(full, depth + 1); continue; }
        if (o.ext && !name.toLowerCase().endsWith(o.ext.toLowerCase())) continue;
        entries.push({ name: path.relative(base, full), bytes: s.size, mtime: s.mtime.toISOString() });
      }
    };
    walk(base, 0);
    const out = { ok: true, base, count: entries.length, entries };
    audit({ tool: 'listFiles', target: abs, count: entries.length, ms: Date.now() - started });
    return out;
  }

  function readText(target, limitBytes) {
    const abs = assertAllowed(target);
    const st = fs.statSync(abs);
    const max = limitBytes || 262144;
    const buf = fs.readFileSync(abs);
    return { abs, st, buf, text: buf.slice(0, max).toString('utf8'), truncated: buf.length > max };
  }

  function readJson(target) {
    const started = Date.now();
    const r = readText(target, 4 * 1024 * 1024);
    let data = null, error = null;
    try { data = JSON.parse(r.text); } catch (e) { error = String(e.message || e); }
    const keys = data && typeof data === 'object' ? Object.keys(data) : [];
    const out = { ok: !error, path: r.abs, bytes: r.buf.length, sha256: fingerprint(r.buf), keys, error, sample: error ? null : data };
    audit({ tool: 'readJson', target: r.abs, bytes: r.buf.length, ms: Date.now() - started });
    return out;
  }

  function readCsv(target, options) {
    const o = options || {};
    const started = Date.now();
    const r = readText(target, 2 * 1024 * 1024);
    const lines = r.text.split(/\r?\n/).filter((l) => l.length);
    const parseLine = (line) => {
      const out = []; let cur = '', q = false;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
        else if (c === '"') q = true;
        else if (c === ',') { out.push(cur); cur = ''; }
        else cur += c;
      }
      out.push(cur);
      return out;
    };
    const header = lines.length ? parseLine(lines[0]) : [];
    const limit = o.limit || 5;
    const rows = lines.slice(1, 1 + limit).map(parseLine);
    const out = { ok: true, path: r.abs, bytes: r.buf.length, sha256: fingerprint(r.buf), columns: header, rowCount: Math.max(0, lines.length - 1), rows, truncated: r.truncated };
    audit({ tool: 'readCsv', target: r.abs, bytes: r.buf.length, rows: out.rowCount, ms: Date.now() - started });
    return out;
  }

  function parseGlb(buf) {
    if (!buf || buf.length < 20) throw new Error('not a GLB: too short');
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const magic = dv.getUint32(0, true), version = dv.getUint32(4, true), length = dv.getUint32(8, true);
    if (magic !== 0x46546c67) throw new Error('not a GLB: bad magic');
    let offset = 12, json = null, binBytes = 0, chunks = [];
    while (offset + 8 <= buf.length) {
      const chunkLength = dv.getUint32(offset, true), chunkType = dv.getUint32(offset + 4, true);
      const start = offset + 8;
      chunks.push({ type: chunkType === 0x4e4f534a ? 'JSON' : chunkType === 0x004e4942 ? 'BIN' : String(chunkType), bytes: chunkLength });
      if (chunkType === 0x4e4f534a) {
        const bytes = new Uint8Array(buf.buffer || buf, (buf.byteOffset || 0) + start, chunkLength);
        const text = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8').decode(bytes) : Buffer.from(bytes).toString('utf8');
        json = JSON.parse(text);
      }
      if (chunkType === 0x004e4942) binBytes += chunkLength;
      offset = start + chunkLength;
    }
    return { magic: 'glTF', version, declaredBytes: length, actualBytes: buf.length, chunks, json, binBytes };
  }

  function summarizeGlb(parsed) {
    const g = parsed.json || {};
    const meshes = g.meshes || [], nodes = g.nodes || [], skins = g.skins || [];
    const prims = meshes.reduce((a, m) => a + (m.primitives || []).length, 0);
    return {
      version: parsed.version,
      declaredBytes: parsed.declaredBytes,
      actualBytes: parsed.actualBytes,
      jsonBytes: (parsed.chunks.find((c) => c.type === 'JSON') || {}).bytes || 0,
      binBytes: parsed.binBytes,
      asset: g.asset || null,
      generator: g.asset && g.asset.generator || null,
      nodes: nodes.length,
      meshes: meshes.length,
      primitives: prims,
      materials: (g.materials || []).length,
      images: (g.images || []).length,
      textures: (g.textures || []).length,
      skins: skins.length,
      joints: skins.length ? (skins[0].joints || []).length : 0,
      animations: (g.animations || []).length,
      morphTargets: meshes.reduce((a, m) => a + (m.primitives || []).reduce((b, p) => b + ((p.targets || []).length), 0), 0),
      extras: { targetNames: meshes.reduce((a, m) => a.concat((m.extras && m.extras.targetNames) || []), []) },
    };
  }

  function readGlbHeader(source) {
    const started = Date.now();
    let buf, label;
    if (has && typeof source === 'string') { const abs = assertAllowed(source); buf = fs.readFileSync(abs); label = abs; }
    else { buf = source; label = 'in-memory'; }
    const parsed = parseGlb(buf);
    const out = { ok: true, source: label, bytes: buf.length, sha256: fingerprint(buf), header: summarizeGlb(parsed) };
    audit({ tool: 'readGlbHeader', target: label, bytes: buf.length, ms: Date.now() - started });
    return out;
  }

  function readPosaJoints(source) {
    const started = Date.now();
    let buf, label;
    if (has && typeof source === 'string') { const abs = assertAllowed(source); buf = fs.readFileSync(abs); label = abs; }
    else { buf = source; label = 'in-memory'; }
    const g = parseGlb(buf).json || {};
    const nodes = g.nodes || [];
    const skin = (g.skins || [])[0] || null;
    if (!skin) return { ok: false, source: label, reason: 'no-skin' };
    const jointIdx = skin.joints || [];
    const parentOf = new Map();
    nodes.forEach((n, i) => (n.children || []).forEach((c) => parentOf.set(c, i)));
    const joints = jointIdx.map((idx) => ({ index: idx, name: nodes[idx] && nodes[idx].name || ('node#' + idx), parent: parentOf.has(idx) && nodes[parentOf.get(idx)] ? (nodes[parentOf.get(idx)].name || 'node#' + parentOf.get(idx)) : null }));
    const names = new Set(joints.map((j) => j.name));
    const face = joints.filter((j) => /^J_Adj_/.test(j.name)).map((j) => j.name);
    const aux = joints.filter((j) => /^J_Secondary_/.test(j.name)).length;
    const out = { ok: true, source: label, bytes: buf.length, joints: joints.length, roots: joints.filter((j) => !j.parent || !names.has(j.parent)).map((j) => j.name), faceJoints: face.length, faceNames: face, auxiliaryJoints: aux, list: joints };
    audit({ tool: 'readPosaJoints', target: label, bytes: buf.length, joints: joints.length, ms: Date.now() - started });
    return out;
  }

  const api = { allowRoots, listFiles, readJson, readCsv, readGlbHeader, readPosaJoints, parseGlb, summarizeGlb };
  root.POSA_MODEL_TOOLS = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
