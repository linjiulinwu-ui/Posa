// motion/agent-ops.js — 应用内 agent 权限全开的能力面（window.POSA_AGENT_OPS）
// 统一入口: await POSA_AGENT_OPS.call(op, args) -> { status, op, data?, error?, durationMs, bytes }
// 五种状态互不替代（语义见 docs/AGENT_OPS.md）:
//   ok             操作完成
//   no-permission  能力存在，但被权限/路径边界挡住（只读档位、越权路径、只读挂载）
//   permission-layer-missing 统一权限层没加载，无法确认档位 —— 拒绝执行，**不按 full 放行**
//   not-implemented 该能力在本运行时根本不存在（APK 内没有 Python/numpy/trimesh/Blender）
//   unreachable    资源或目标不可达（文件不存在、骨骼不存在、目标超出肢体可达半径、WebGL 不可用）
//   out-of-range   数值越界（体积/参数超出允许区间），与'权限'和'不存在'无关
(function (root) {
  'use strict';
  var VERSION = 'posa.agent-ops/1';
  var STATUS = { OK: 'ok', NO_PERMISSION: 'no-permission', PERMISSION_LAYER_MISSING: 'permission-layer-missing', NOT_IMPLEMENTED: 'not-implemented', UNREACHABLE: 'unreachable', OUT_OF_RANGE: 'out-of-range' };
  var LIMITS = { READ: 64 * 1024 * 1024, WRITE: 16 * 1024 * 1024, LIST: 5000, AUDIT_LINE: 200 };

  // ---------------------------------------------------------------- 基础工具
  function now() { return (root.performance && root.performance.now) ? root.performance.now() : Date.now(); }
  function enc(s) { return new root.TextEncoder().encode(s); }
  function jsonBytes(v) { if (v === undefined || v === null) return 0; try { return enc(JSON.stringify(v)).length; } catch (e) { return 0; } }
  // 所有非 ok 结果都用带 posaStatus 的 Error 抛出，call() 只做一次翻译，避免各处重复判断。
  function fail(status, message) { var e = new Error(message); e.posaStatus = status; return e; }
  function ok(data) { return { status: STATUS.OK, data: data }; }
  function round(n) { return Math.round(n * 1000) / 1000; }
  function b64(bytes) {
    var CH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', out = [], i;
    for (i = 0; i < bytes.length; i += 3) {
      var a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
      out.push(CH[a >> 2] + CH[((a & 3) << 4) | ((b === undefined ? 0 : b) >> 4)]);
      out.push(b === undefined ? '=' : CH[((b & 15) << 2) | ((c === undefined ? 0 : c) >> 6)]);
      out.push(c === undefined ? '=' : CH[c & 63]);
    }
    return out.join('');
  }
  function fromB64(s) {
    var bin = root.atob(String(s || ''));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  // 参数摘要：≤200 字符，长 payload（data/pose/json）只留长度，绝不把内容写进审计。
  function digest(args) {
    var copy = {};
    try {
      Object.keys(args || {}).forEach(function (k) {
        var v = args[k];
        if (typeof v === 'string' && v.length > 64) copy[k] = '<' + v.length + ' chars>';
        else if (v && typeof v === 'object') { var s = JSON.stringify(v); copy[k] = s.length > 120 ? '<' + s.length + ' bytes json>' : v; }
        else copy[k] = v;
      });
      var out = JSON.stringify(copy);
      return out.length > LIMITS.AUDIT_LINE ? out.slice(0, LIMITS.AUDIT_LINE - 1) + '…' : out;
    } catch (e) { return '<unserializable>'; }
  }
  function assetName() {
    var r = root.POSA_RELEASE || {};
    var current = root.POSA_CURRENT_CHARACTER;
    var entry = root.POSA_CHARACTERS?.models?.find(function (model) { return model.modelId === current?.id; });
    return entry?.assetPath?.split('/').pop() || r.assetId || 'posa-character.glb';
  }

  // ---------------------------------------------------------------- 权限档位
  // 档位来自统一权限层 motion/permissions.js（桌面 localStorage / Android SharedPreferences）。
  // 旧实现只读 Android 的 SharedPreferences、桌面写死 full，而且**没有写入入口**——
  // 用户没法授权，agent 也没法自述权限。现在这一层是可读可写的。
  // 规则: off -> 一切 fs 写与 solve.* 返回 no-permission；read-only -> 同样挡写，但允许读/几何/截图。
  var permCache = { mode: 'full', at: 0, source: 'default' };
  // 权限层必须真的在。
  // 旧实现：层没加载就按 full 放行（桌面写死 full，Android 回落到原生桥）——
  // 也就是「权限层缺失」=「完全不受控」，而调用方看到的仍然是一个正常的 ok。
  // 现在层缺失一律报 permission-layer-missing：宁可拒绝，不给假安全感。
  function requirePermissionLayer() {
    var layer = root.POSA_PERMISSIONS;
    if (!layer || typeof layer.mode !== 'function') {
      throw fail(STATUS.PERMISSION_LAYER_MISSING, '权限层未加载（POSA_PERMISSIONS）：无法确认当前权限档位，已拒绝执行，而不是按 full 放行。');
    }
    return layer;
  }
  function permissionMode(force) {
    var t = Date.now();
    if (!force && permCache.at && t - permCache.at < 5000 && permCache.mode) return Promise.resolve(permCache.mode);
    var layer = requirePermissionLayer();
    return layer.mode().then(function (m) {
      permCache = { mode: m || 'full', at: t, source: 'permission-layer' };
      return permCache.mode;
    }).catch(function (e) {
      permCache = { mode: null, at: t, source: 'permission-layer-unavailable' };
      throw fail(STATUS.PERMISSION_LAYER_MISSING, '权限层读取失败：' + String((e && e.message) || e) + '；已拒绝执行，而不是按 full 放行。');
    });
  }
  // 权限档位刚被用户改过时必须**立刻**重新读：缓存 5 秒意味着用户降级到只读后，
  // 仍有 5 秒窗口可以写身体 —— 权限闸门不能有这个窗口。
  function invalidatePermissionCache() { permCache = { mode: null, at: 0, source: 'invalidated' }; }
  function requireWrite(what) {
    return permissionMode(true).then(function (m) {
      if (m === 'off') throw fail(STATUS.NO_PERMISSION, '权限档位为 off，' + what + ' 被拒绝');
      if (m === 'read-only') throw fail(STATUS.NO_PERMISSION, '权限档位为 read-only，' + what + ' 被拒绝');
      return m;
    });
  }

  // ---------------------------------------------------------------- 原生桥
  function hasNative() { return !!(root.FigureNative && typeof root.FigureNative.request === 'function'); }
  function nativeCall(action, payload, timeoutMs) {
    return new Promise(function (resolve, reject) {
      if (!hasNative()) { reject(fail(STATUS.UNREACHABLE, '当前运行环境没有 FigureNative 桥')); return; }
      var id = (root.crypto && root.crypto.randomUUID) ? root.crypto.randomUUID() : 'a' + Math.random().toString(36).slice(2) + Date.now();
      var timer = 0;
      function done() { root.removeEventListener('posa-native-result', on); if (timer) root.clearTimeout(timer); }
      function on(ev) {
        var d = ev && ev.detail;
        if (!d || d.id !== id) return;
        done();
        if (d.status >= 200 && d.status < 300) resolve(d.data || {});
        else reject(fail(d.status === 403 ? STATUS.NO_PERMISSION : d.status === 413 ? STATUS.OUT_OF_RANGE : STATUS.UNREACHABLE, (d.data && d.data.error) || ('原生桥返回 ' + d.status)));
      }
      root.addEventListener('posa-native-result', on);
      timer = root.setTimeout(function () { done(); reject(fail(STATUS.UNREACHABLE, '原生桥超时: ' + action)); }, timeoutMs || 120000);
      try { root.FigureNative.request(id, action, JSON.stringify(payload || {})); }
      catch (e) { done(); reject(fail(STATUS.UNREACHABLE, '原生桥调用失败: ' + e.message)); }
    });
  }

  // ---------------------------------------------------------------- 路径与 fs 层
  // 越权路径判据：绝对盘符 / 前导斜杠 / '..' 段 —— 一律 no-permission（能力在，是边界在挡）。
  function normPath(p) {
    if (typeof p !== 'string' || !p.replace(/\s/g, '')) throw fail(STATUS.NO_PERMISSION, '路径不能为空');
    var raw = p.replace(/\\/g, '/').trim();
    if (/^[A-Za-z]:/.test(raw)) throw fail(STATUS.NO_PERMISSION, '绝对盘符不在应用私有目录内: ' + raw);
    if (raw.charAt(0) === '/' || raw.charAt(0) === '~') throw fail(STATUS.NO_PERMISSION, '绝对路径不在应用私有目录内: ' + raw);
    var parts = raw.split('/').filter(function (s) { return s && s !== '.'; });
    for (var i = 0; i < parts.length; i++) if (parts[i] === '..') throw fail(STATUS.NO_PERMISSION, '路径包含 .. 回溯段: ' + raw);
    if (!parts.length) throw fail(STATUS.NO_PERMISSION, '路径解析为空');
    return parts.join('/');
  }
  // asset/ 是只读挂载：页面内存里的当前资产。写它属于越权，不是'未实现'。
  function isAssetPath(p) { return /^asset(\/|$)/.test(p); }
  function assetBytes() {
    var current = root.__POSA_STATIC__?.currentAssetBytes?.();
    if (current) return current;
    if (root.__POSA_AGENT_ASSET__) return root.__POSA_AGENT_ASSET__;
    var raw = String(root.PF_ASSET_GLB || '');
    if (!raw) throw fail(STATUS.UNREACHABLE, '页面没有内联资产 PF_ASSET_GLB');
    var comma = raw.indexOf(',');
    var bin = root.atob(comma >= 0 ? raw.slice(comma + 1) : raw);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    root.__POSA_AGENT_ASSET__ = bytes;
    return bytes;
  }

  // 桌面回退优先级: OPFS -> IndexedDB -> 内存。三者共用同一 KV 语义（只存文件，目录用 'dir/尾斜杠' 键标记）。
  var backendPromise = null;
  function backend() { if (!backendPromise) backendPromise = pickBackend(); return backendPromise; }
  async function pickBackend() {
    if (hasNative()) {
      var mode = await permissionMode().catch(function () { return 'full'; });
      return androidBackend(mode);
    }
    var opfs = await opfsBackend().catch(function () { return null; });
    if (opfs) return opfs;
    var idb = await idbBackend().catch(function () { return null; });
    if (idb) return idb;
    return memoryBackend();
  }

  function recordsBackend(kind, kv) {
    // kv: { get(k) -> {b:Uint8Array,t:number}|undefined, set(k,v), del(k), keys() -> string[] }
    function toBytes(data, encoding) {
      if (data instanceof Uint8Array) return data;
      if (encoding === 'base64') {
        var bin = root.atob(String(data || ''));
        var out = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      }
      return enc(String(data == null ? '' : data));
    }
    return {
      kind: kind,
      storage: kind,
      toBytes: toBytes,
      async stat(p) {
        var rec = await kv.get(p);
        if (!rec) { var dirs = await this.list(p); if (dirs.entries.length) return { exists: true, type: 'dir', path: p, bytes: 0, mtime: 0 }; return { exists: false, path: p }; }
        return { exists: true, type: 'file', path: p, bytes: rec.b.length, mtime: rec.t };
      },
      async read(p, maxBytes) {
        var rec = await kv.get(p);
        if (!rec) throw fail(STATUS.UNREACHABLE, '文件不存在: ' + p);
        var take = Math.min(rec.b.length, maxBytes || rec.b.length);
        return { bytes: rec.b.subarray(0, take), size: rec.b.length, mtime: rec.t, truncated: take < rec.b.length };
      },
      async write(p, data, encoding) {
        var b = toBytes(data, encoding);
        var t = Date.now();
        await kv.set(p, { b: b, t: t });
        return { path: p, bytes: b.length, mtime: t };
      },
      async list(prefix) {
        var all = await kv.keys();
        var base = prefix ? prefix.replace(/\/$/, '') + '/' : '';
        var entries = [], seen = {};
        for (var i = 0; i < all.length; i++) {
          var k = all[i];
          if (base && k.indexOf(base) !== 0) continue;
          var rest = base ? k.slice(base.length) : k;
          if (!rest) continue;
          var slash = rest.indexOf('/');
          if (slash >= 0) { var dn = rest.slice(0, slash); if (!seen[dn]) { seen[dn] = 1; entries.push({ name: dn, path: base + dn, type: 'dir', bytes: 0, mtime: 0 }); } continue; }
          if (/\.dir$/.test(rest)) { var d2 = rest.slice(0, -4); if (!seen[d2]) { seen[d2] = 1; entries.push({ name: d2, path: base + d2, type: 'dir', bytes: 0, mtime: 0 }); } continue; }
          var rec = await kv.get(k);
          entries.push({ name: rest, path: k, type: 'file', bytes: rec ? rec.b.length : 0, mtime: rec ? rec.t : 0 });
        }
        entries.sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });
        return { entries: entries, truncated: entries.length > LIMITS.LIST };
      },
      async mkdir(p) { await kv.set(p.replace(/\/$/, '') + '/.dir', { b: new Uint8Array(0), t: Date.now() }); return { path: p, created: true }; },
      async append(p, text) {
        var rec = await kv.get(p);
        var add = enc(text);
        if (!rec) { await kv.set(p, { b: add, t: Date.now() }); return { bytes: add.length }; }
        var merged = new Uint8Array(rec.b.length + add.length);
        merged.set(rec.b, 0); merged.set(add, rec.b.length);
        await kv.set(p, { b: merged, t: Date.now() });
        return { bytes: merged.length };
      },
    };
  }

  function memoryBackend() {
    var m = new Map();
    return recordsBackend('memory', {
      get: async function (k) { return m.get(k); },
      set: async function (k, v) { m.set(k, v); },
      del: async function (k) { m.delete(k); },
      keys: async function () { return Array.from(m.keys()); },
    });
  }

  function idbBackend() {
    return new Promise(function (resolve) {
      if (!root.indexedDB) { resolve(null); return; }
      var req;
      try { req = root.indexedDB.open('posa-agent-fs', 1); } catch (e) { resolve(null); return; }
      req.onupgradeneeded = function () { req.result.createObjectStore('files', { keyPath: 'path' }); };
      req.onerror = function () { resolve(null); };
      req.onblocked = function () { resolve(null); };
      req.onsuccess = function () {
        var db = req.result;
        function tx(mode) { return db.transaction('files', mode).objectStore('files'); }
        function wrap(r) { return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }
        resolve(recordsBackend('indexeddb', {
          get: async function (k) { var v = await wrap(tx('readonly').get(k)); return v ? { b: new Uint8Array(v.b), t: v.t } : undefined; },
          set: async function (k, v) { await wrap(tx('readwrite').put({ path: k, b: Array.from(v.b), t: v.t })); },
          del: async function (k) { await wrap(tx('readwrite').delete(k)); },
          keys: async function () { var ks = await wrap(tx('readonly').getAllKeys()); return ks || []; },
        }));
      };
    });
  }

  function opfsBackend() {
    return new Promise(function (resolve) {
      var s = root.navigator && root.navigator.storage;
      if (!s || !s.getDirectory) { resolve(null); return; }
      var p;
      try { p = s.getDirectory(); } catch (e) { resolve(null); return; }
      p.then(function (dir) {
        async function walk(path, create) {
          var segs = path.split('/').filter(Boolean);
          var cur = dir;
          for (var i = 0; i < segs.length - 1; i++) cur = await cur.getDirectoryHandle(segs[i], { create: !!create });
          return { parent: cur, name: segs[segs.length - 1] };
        }
        resolve(recordsBackend('opfs', {
          get: async function (k) {
            try { var w = await walk(k, false); if (w.name === '.dir') return { b: new Uint8Array(0), t: 0 }; var fh = await w.parent.getFileHandle(w.name); var f = await fh.getFile(); return { b: new Uint8Array(await f.arrayBuffer()), t: f.lastModified }; }
            catch (e) { return undefined; }
          },
          set: async function (k, v) { var w = await walk(k, true); if (w.name === '.dir') { await w.parent.getDirectoryHandle(w.name.replace(/\.dir$/, ''), { create: true }); return; } var fh = await w.parent.getFileHandle(w.name, { create: true }); var ws = await fh.createWritable(); await ws.write(v.b); await ws.close(); },
          del: async function (k) { try { var w = await walk(k, false); await w.parent.removeEntry(w.name); } catch (e) {} },
          keys: async function () {
            var out = [];
            async function rec(d, prefix) {
              for await (var h of d.values()) {
                if (h.kind === 'directory') { out.push(prefix + h.name + '/.dir'); await rec(h, prefix + h.name + '/'); }
                else out.push(prefix + h.name);
              }
            }
            await rec(dir, '');
            return out;
          },
        }));
      }).catch(function () { resolve(null); });
    });
  }

  function androidBackend(mode) {
    // 桥的根就是 getFilesDir()/agent/，所以逻辑前缀 'agent/' 在过桥前去掉，避免落到 agent/agent/。
    function np(p) { return String(p || '').replace(/^agent\//, ''); }
    function toBytes(data, encoding) {
      if (data instanceof Uint8Array) return data;
      if (encoding === 'base64') { var bin = root.atob(String(data || '')); var out = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }
      return enc(String(data == null ? '' : data));
    }
    return {
      kind: 'android', storage: 'android', mode: mode, toBytes: toBytes,
      async stat(p) { var d = await nativeCall('fsStat', { path: np(p) }); return { exists: !!d.exists, type: d.type || 'file', path: p, bytes: d.bytes || 0, mtime: d.mtime || 0 }; },
      async read(p, maxBytes) { var d = await nativeCall('fsRead', { path: np(p), maxBytes: maxBytes || LIMITS.READ }); var bin = root.atob(d.base64 || ''); var out = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return { bytes: out, size: d.bytes || out.length, mtime: d.mtime || 0, truncated: !!d.truncated }; },
      async write(p, data, encoding) { var b = toBytes(data, encoding); var d = await nativeCall('fsWrite', { path: np(p), base64: b64(b) }); return { path: p, bytes: d.bytes || b.length, mtime: d.mtime || Date.now() }; },
      async list(p) { var d = await nativeCall('fsList', { path: np(p) }); return { entries: d.entries || [], truncated: !!d.truncated }; },
      async mkdir(p) { var d = await nativeCall('fsMkdir', { path: np(p) }); return { path: p, created: !!d.created }; },
      async append(p, text) { var d = await nativeCall('auditAppend', { path: np(p), line: text }); return { bytes: d.bytes || 0 }; },
    };
  }

  // ---------------------------------------------------------------- 审计（fire-and-forget）
  // 审计是系统行为：不受用户权限档位限制，且绝不 await —— 只把一行推给桥/存储后立刻返回。
  var auditWarned = false;
  var auditPending = 0;
  function warnAudit(e) {
    if (auditWarned) return;
    auditWarned = true;
    if (root.console && root.console.warn) root.console.warn('[agent-ops] 审计写入失败（只提示一次）: ' + (e && e.message ? e.message : e));
  }
  // 追加必须串行：IndexedDB/OPFS 的 append 是「读-拼-写」，并发会让后写的覆盖先写的（实测 10 次调用只剩 2 行）。
  // 串行队列仍然不阻塞 call()：只是把 promise 排进链里，返回值立刻给模型。
  var auditQueue = Promise.resolve();
  function audit(entry) {
    if (root.POSA_LOCAL_DATA?.locked()) return;
    try {
      var line = JSON.stringify(entry) + '\n';
      auditPending++;
      auditQueue = auditQueue.then(function () {
        return backend().then(function (b) { return b.append('agent/audit.jsonl', line); })
          .catch(warnAudit)
          .then(function () { auditPending--; });
      });
    } catch (e) { warnAudit(e); }
  }

  // ---------------------------------------------------------------- fs.*
  async function fsList(args) {
    var p = normPath((args && args.path) || 'agent');
    if (isAssetPath(p)) return ok({ path: p, storage: 'memory', readOnly: true, entries: [{ name: assetName(), path: p + '/' + assetName(), type: 'file', bytes: assetBytes().length, mtime: 0 }], truncated: false });
    var b = await backend();
    var r = await b.list(p);
    var entries = r.entries.slice(0, LIMITS.LIST);
    return ok({ path: p, storage: b.kind, count: entries.length, entries: entries, truncated: !!r.truncated || r.entries.length > LIMITS.LIST });
  }
  async function fsStat(args) {
    var p = normPath(args && args.path);
    if (isAssetPath(p)) { var ab = assetBytes(); return ok({ path: p, bytes: ab.length, type: 'file', mtime: 0, readOnly: true, storage: 'memory' }); }
    var b = await backend();
    var s = await b.stat(p);
    if (!s.exists) throw fail(STATUS.UNREACHABLE, '文件不存在: ' + p);
    return ok({ path: s.path, bytes: s.bytes, type: s.type, mtime: s.mtime, storage: b.kind });
  }
  async function fsRead(args) {
    var p = normPath(args && args.path);
    var maxBytes = args && args.maxBytes != null ? Number(args.maxBytes) : LIMITS.READ;
    if (!(maxBytes > 0)) throw fail(STATUS.OUT_OF_RANGE, 'maxBytes 必须是正数');
    if (maxBytes > LIMITS.READ) throw fail(STATUS.OUT_OF_RANGE, 'maxBytes 超过 64 MB 上限: ' + maxBytes);
    var bytes, size, mtime, truncated, storage;
    if (isAssetPath(p)) { var ab = assetBytes(); size = ab.length; mtime = 0; bytes = ab.subarray(0, Math.min(size, maxBytes)); truncated = bytes.length < size; storage = 'memory'; }
    else {
      var b = await backend();
      storage = b.kind;
      var r = await b.read(p, maxBytes);
      bytes = r.bytes; size = r.size; mtime = r.mtime; truncated = r.truncated;
    }
    if (size > LIMITS.READ) throw fail(STATUS.OUT_OF_RANGE, '文件超过 64 MB 读取上限: ' + size);
    return ok({ path: p, size: size, read: bytes.length, truncated: truncated, mtime: mtime, encoding: 'base64', data: b64(bytes), storage: storage });
  }
  async function fsWrite(args) {
    var p = normPath(args && args.path);
    if (isAssetPath(p)) throw fail(STATUS.NO_PERMISSION, 'asset/ 是只读挂载，不允许写入');
    await requireWrite('fs.write');
    var b = await backend();
    var payload = args && args.data != null ? args.data : '';
    var encoding = (args && args.encoding) || 'utf8';
    var bytes = b.toBytes(payload, encoding);
    if (bytes.length > LIMITS.WRITE) throw fail(STATUS.OUT_OF_RANGE, '写入超过 16 MB 上限: ' + bytes.length);
    var r = await b.write(p, bytes, 'base64');
    return ok({ path: r.path, bytes: r.bytes, mtime: r.mtime, encoding: encoding, storage: b.kind });
  }
  async function fsMkdir(args) {
    var p = normPath(args && args.path);
    if (isAssetPath(p)) throw fail(STATUS.NO_PERMISSION, 'asset/ 是只读挂载，不允许建目录');
    await requireWrite('fs.mkdir');
    var b = await backend();
    var r = await b.mkdir(p);
    return ok({ path: r.path, created: !!r.created, storage: b.kind });
  }
  async function fsExport(args) {
    var name = String((args && args.name) || '').trim();
    if (!name) throw fail(STATUS.OUT_OF_RANGE, 'fs.export 需要 name');
    var target = normPath('exports/' + name.replace(/^\/+/, ''));
    if (isAssetPath(target)) throw fail(STATUS.NO_PERMISSION, 'asset/ 是只读挂载，不允许导出到该路径');
    await requireWrite('fs.export');
    var b = await backend();
    var encoding = (args && args.encoding) || 'utf8';
    var bytes = b.toBytes(args && args.data, encoding);
    if (bytes.length > LIMITS.WRITE) throw fail(STATUS.OUT_OF_RANGE, '导出超过 16 MB 上限: ' + bytes.length);
    await b.mkdir('agent/exports');
    var r = await b.write(target, bytes, 'base64');
    return ok({ path: r.path, bytes: r.bytes, mime: (args && args.mime) || 'application/octet-stream', storage: b.kind });
  }
  async function auditExport() {
    // 导出前把在途审计落盘：call() 从不等待审计，但导出必须看到完整序列（最多等 5 秒）。
    var waited = 0;
    while (auditPending > 0 && waited < 5000) { await new Promise(function (r) { root.setTimeout(r, 25); }); waited += 25; }
    var b = await backend();
    var s = await b.stat('agent/audit.jsonl');
    if (!s.exists) throw fail(STATUS.UNREACHABLE, '审计文件还不存在: agent/audit.jsonl');
    var r = await b.read('agent/audit.jsonl', LIMITS.READ);
    var text = new root.TextDecoder().decode(r.bytes);
    var lines = text.split('\n').filter(function (x) { return x.trim(); });
    return ok({ path: 'agent/audit.jsonl', text: text, lines: lines.length, bytes: r.size, storage: b.kind, pending: auditPending });
  }

  // ---------------------------------------------------------------- GLB 几何层（复用 model-tools 的解析结论，不重复发明）
  // 解析直接走 GLB 容器本身（chunk 头 + glTF JSON + BIN），比再建一个 THREE 场景轻，且能直接读 accessor。
  var geoCache = null;
  function glbParts(bytes) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) throw fail(STATUS.UNREACHABLE, '不是 GLB（magic 不匹配）');
    var off = 12, json = null, bin = null;
    while (off + 8 <= bytes.byteLength) {
      var len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
      if (type === 0x4e4f534a) json = JSON.parse(new root.TextDecoder().decode(bytes.subarray(off + 8, off + 8 + len)));
      else if (type === 0x004e4942) bin = bytes.subarray(off + 8, off + 8 + len);
      off += 8 + len + ((4 - (len % 4)) % 4);
    }
    if (!json) throw fail(STATUS.UNREACHABLE, 'GLB 缺少 JSON chunk');
    return { json: json, bin: bin, bytes: bytes.byteLength };
  }
  function loadGeo() {
    var bytes = assetBytes();
    if (geoCache?.bytes === bytes) return geoCache;
    var g = glbParts(bytes);
    geoCache = { g: g, bytes: bytes, accessors: {} };
    return geoCache;
  }
  var COMP = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
  var NCOMP = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
  function readAccessor(geo, idx) {
    if (geo.accessors[idx]) return geo.accessors[idx];
    var a = geo.g.json.accessors[idx], n = NCOMP[a.type] || 1, size = COMP[a.componentType] || 4;
    var out = new Float64Array(a.count * n);
    if (a.bufferView != null && geo.g.bin) {
      var bv = geo.g.json.bufferViews[a.bufferView];
      var base = (bv.byteOffset || 0) + (a.byteOffset || 0);
      var stride = bv.byteStride || n * size;
      var dv = new DataView(geo.g.bin.buffer, geo.g.bin.byteOffset, geo.g.bin.byteLength);
      for (var i = 0; i < a.count; i++) {
        for (var c = 0; c < n; c++) {
          var o = base + i * stride + c * size, v;
          switch (a.componentType) {
            case 5126: v = dv.getFloat32(o, true); break;
            case 5123: v = dv.getUint16(o, true); break;
            case 5121: v = dv.getUint8(o); break;
            case 5125: v = dv.getUint32(o, true); break;
            case 5122: v = dv.getInt16(o, true); break;
            default: v = dv.getInt8(o);
          }
          out[i * n + c] = v;
        }
      }
    }
    geo.accessors[idx] = { count: a.count, comps: n, data: out, min: a.min, max: a.max };
    return geo.accessors[idx];
  }
  function boneFamily(name) {
    return String(name).replace(/^J_Bip_[LRC]_/, '').replace(/^J_Adj_/, 'Face.').replace(/^J_Secondary_/, 'Aux.').replace(/^J_Bip_/, '');
  }
  function boneSide(name) {
    var s = String(name);
    if (/_L_|_Left_|\.L$/.test(s) || /^L_/.test(s)) return 'left';
    if (/_R_|_Right_|\.R$/.test(s) || /^R_/.test(s)) return 'right';
    return 'center';
  }
  function jointsOf(geo) {
    var skin = (geo.g.json.skins || [])[0];
    if (!skin) return [];
    return skin.joints.map(function (i) { var n = geo.g.json.nodes[i] || {}; return n.name || ('node' + i); });
  }
  function bboxOf(geo) {
    var json = geo.g.json, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    (json.meshes || []).forEach(function (m) {
      (m.primitives || []).forEach(function (p) {
        var acc = json.accessors[p.attributes.POSITION];
        if (acc && acc.min && acc.max) {
          for (var k = 0; k < 3; k++) { min[k] = Math.min(min[k], acc.min[k]); max[k] = Math.max(max[k], acc.max[k]); }
        } else {
          var r = readAccessor(geo, p.attributes.POSITION);
          for (var i = 0; i < r.count; i++) for (var c = 0; c < 3; c++) { min[c] = Math.min(min[c], r.data[i * 3 + c]); max[c] = Math.max(max[c], r.data[i * 3 + c]); }
        }
      });
    });
    return { min: min, max: max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
  }
  // 权重扫描：每骨权重和、主导骨计数、未绑定顶点、左右泄漏、>4 影响骨。geo.stats/geo.weights 共用一次扫描。
  var skinScanCache = null;
  function skinScan() {
    var geo = loadGeo(), json = geo.g.json, joints = jointsOf(geo);
    if (skinScanCache?.geo === geo) return skinScanCache;
    var vertices = 0, dominant = new Float64Array(joints.length), wsum = new Float64Array(joints.length);
    var unbound = 0, over4 = 0, inflHist = {}, crossSide = 0;
    var pairs = new Map();
    var prim = null;
    for (var mi = 0; mi < (json.meshes || []).length; mi++) {
      var mesh = json.meshes[mi];
      for (var pi = 0; pi < (mesh.primitives || []).length; pi++) {
        var p = mesh.primitives[pi];
        if (!p.attributes.JOINTS_0 || !p.attributes.WEIGHTS_0) continue;
        prim = p;
        var J = readAccessor(geo, p.attributes.JOINTS_0), W = readAccessor(geo, p.attributes.WEIGHTS_0);
        var J1 = p.attributes.JOINTS_1 != null ? readAccessor(geo, p.attributes.JOINTS_1) : null;
        var W1 = p.attributes.WEIGHTS_1 != null ? readAccessor(geo, p.attributes.WEIGHTS_1) : null;
        for (var v = 0; v < J.count; v++) {
          vertices++;
          var total = 0, best = -1, bestW = 0, infl = 0, left = 0, right = 0, bestL = null, bestR = null;
          for (var k = 0; k < 4; k++) {
            var j = J.data[v * 4 + k], w = W.data[v * 4 + k];
            if (w > 0) { total += w; if (w > 0.01) infl++; }
            if (j >= 0 && j < joints.length) { wsum[j] += w; if (w > 0) { var sd = boneSide(joints[j]); if (sd === 'left') { left += w; if (!bestL || w > bestL.w) bestL = { j: j, w: w }; } else if (sd === 'right') { right += w; if (!bestR || w > bestR.w) bestR = { j: j, w: w }; } } }
            if (w > bestW) { bestW = w; best = j; }
          }
          if (J1) for (var k2 = 0; k2 < 4; k2++) { var w2 = W1.data[v * 4 + k2]; if (w2 > 0) { total += w2; if (w2 > 0.01) infl++; } }
          if (total < 1e-4) unbound++;
          if (best >= 0 && best < joints.length) dominant[best] += 1;
          inflHist[infl] = (inflHist[infl] || 0) + 1;
          if (infl > 4) over4++;
          // 左右泄漏判据：同一顶点的左右权重都 >= 0.15 且分属不同侧骨骼体系。
          if (left >= 0.15 && right >= 0.15) {
            crossSide++;
            if (bestL && bestR) { var key = joints[bestL.j] + '|' + joints[bestR.j]; pairs.set(key, (pairs.get(key) || 0) + 1); }
          }
        }
      }
    }
    var fault = Array.from(pairs.entries()).sort(function (a, b) { return b[1] - a[1]; }).slice(0, 5).map(function (e) { return { bones: e[0], vertices: e[1] }; });
    skinScanCache = { geo: geo, joints: joints, vertices: vertices, dominant: dominant, wsum: wsum, unbound: unbound, over4: over4, inflHist: inflHist, crossSide: crossSide, crossSideTop: fault, prim: prim };
    return skinScanCache;
  }
  async function geoStats() {
    var geo = loadGeo(), json = geo.g.json;
    var vertices = 0, triangles = 0, morphs = 0;
    (json.meshes || []).forEach(function (m) {
      (m.primitives || []).forEach(function (p) {
        var acc = json.accessors[p.attributes.POSITION];
        vertices += acc.count;
        triangles += p.indices != null ? json.accessors[p.indices].count / 3 : Math.floor(acc.count / 3);
        morphs += (p.targets || []).length;
      });
    });
    var bbox = bboxOf(geo), scan = skinScan();
    var famMap = {};
    scan.joints.forEach(function (n, i) {
      var f = boneFamily(n);
      famMap[f] = (famMap[f] || 0) + scan.dominant[i];
    });
    var families = Object.keys(famMap).map(function (f) { return { family: f, vertices: famMap[f], share: round(famMap[f] / Math.max(1, scan.vertices)) }; })
      .sort(function (a, b) { return b.vertices - a.vertices; });
    var perBone = scan.joints.map(function (n, i) { return { bone: n, family: boneFamily(n), side: boneSide(n), vertices: scan.dominant[i], share: round(scan.dominant[i] / Math.max(1, scan.vertices)), weightSum: round(scan.wsum[i]) }; })
      .sort(function (a, b) { return b.vertices - a.vertices; });
    return ok({
      asset: assetName(), assetBytes: geo.bytes.byteLength, vertices: vertices, triangles: Math.round(triangles),
      bbox: { min: bbox.min.map(function (x) { return round(x); }), max: bbox.max.map(function (x) { return round(x); }), size: bbox.size.map(function (x) { return round(x); }) },
      height: round(bbox.size[1]), bones: scan.joints.length, morphs: morphs,
      materials: (json.materials || []).length, textures: (json.textures || []).length, images: (json.images || []).length, nodes: (json.nodes || []).length,
      families: families, perBone: perBone.slice(0, 24), storage: 'memory', source: 'active-character-glb' });
  }
  async function geoWeights() {
    var scan = skinScan(), geo = loadGeo();
    var total = Math.max(1e-9, Array.prototype.reduce.call(scan.wsum, function (a, b) { return a + b; }, 0));
    var perBone = scan.joints.map(function (n, i) { return { bone: n, family: boneFamily(n), side: boneSide(n), weightSum: round(scan.wsum[i]), share: round(scan.wsum[i] / total), dominantVertices: scan.dominant[i] }; })
      .sort(function (a, b) { return b.weightSum - a.weightSum; });
    var hist = Object.keys(scan.inflHist).map(function (k) { return { influences: Number(k), vertices: scan.inflHist[k] }; }).sort(function (a, b) { return a.influences - b.influences; });
    var bbox = bboxOf(geo);
    return ok({
      asset: assetName(), vertices: scan.vertices, bones: scan.joints.length,
      unbound: scan.unbound, unboundShare: round(scan.unbound / Math.max(1, scan.vertices)),
      over4: scan.over4, over4Share: round(scan.over4 / Math.max(1, scan.vertices)),
      influences: hist, crossSide: scan.crossSide, crossSideShare: round(scan.crossSide / Math.max(1, scan.vertices)), crossSideTop: scan.crossSideTop,
      weightSumTotal: round(total), top: perBone.slice(0, 20), height: round(bbox.size[1]) });
  }

  // ---------------------------------------------------------------- 矩阵与蒙皮
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function len(a) { return Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]); }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function norm(a) { var l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
  var poseCache = null;
  function posedVertices() {
    var view = root.POSA_MIRROR?.version();
    if (view?.fingerprint && !view.idle && poseCache?.key === view.fingerprint) return poseCache;
    var geometry = root.__POSA_STATIC__?.auditPosedTriangles?.();
    if (!geometry?.tris?.length) throw fail(STATUS.UNREACHABLE, '当前画面没有可测量的蒙皮三角面');
    var result = { key: view?.fingerprint, ...geometry,
      vertices: geometry.verts.length / 3, triangles: geometry.tris.length / 3 };
    if (view?.fingerprint && !view.idle) poseCache = result;
    return result;
  }
  // A face has zero projection width on its own normal. Use separation
  // only to reject pairs, then measure a non-coplanar crossing by the
  // signed distances to each face plane. Coplanar seams are excluded.
  function triTriDepth(A, B) {
    var e1 = [sub(A[1], A[0]), sub(A[2], A[1]), sub(A[0], A[2])];
    var f1 = [sub(B[1], B[0]), sub(B[2], B[1]), sub(B[0], B[2])];
    var na = norm(cross(e1[0], e1[1])), nb = norm(cross(f1[0], f1[1]));
    var epsilon = 1e-8;
    if (len(na) < epsilon || len(nb) < epsilon || len(cross(na, nb)) < epsilon) return 0;
    function crossingDepth(vertices, origin, normal) {
      var d = vertices.map(function (p) { return dot(sub(p, origin), normal); });
      return Math.min(Math.max(...d), -Math.min(...d));
    }
    var depth = Math.min(crossingDepth(A, B[0], nb), crossingDepth(B, A[0], na));
    if (depth <= epsilon) return 0;
    var axes = [na, nb];
    for (var i = 0; i < 3; i++) for (var j = 0; j < 3; j++) axes.push(cross(e1[i], f1[j]));
    for (var a = 0; a < axes.length; a++) {
      var ax = axes[a];
      if (len(ax) < epsilon) continue;
      var n = norm(ax), aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
      for (var k = 0; k < 3; k++) { var pa = dot(A[k], n); aMin = Math.min(aMin, pa); aMax = Math.max(aMax, pa); var pb2 = dot(B[k], n); bMin = Math.min(bMin, pb2); bMax = Math.max(bMax, pb2); }
      if (aMax < bMin - epsilon || bMax < aMin - epsilon) return 0;
    }
    return depth;
  }
  async function geoSelfIntersection(args) {
    var sample = args && args.sample != null ? Math.max(16, Math.min(200000, args.sample | 0)) : 8000;
    var maxPairs = args && args.maxPairs != null ? Math.max(1000, args.maxPairs | 0) : 400000;
    var pm = posedVertices();
    var triCount = pm.triangles, stride = Math.max(1, Math.floor(triCount / sample));
    var sampleList = [];
    for (var t = 0; t < triCount; t += stride) sampleList.push(t);
    var box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (var v = 0; v < pm.vertices; v++) for (var c = 0; c < 3; c++) { box.min[c] = Math.min(box.min[c], pm.verts[v * 3 + c]); box.max[c] = Math.max(box.max[c], pm.verts[v * 3 + c]); }
    var diag = len(sub(box.max, box.min)) || 1;
    var cell = diag / 48;
    function key(cx, cy, cz) { return cx + ',' + cy + ',' + cz; }
    var buckets = new Map();
    function tri(t) { var i0 = pm.tris[t * 3], i1 = pm.tris[t * 3 + 1], i2 = pm.tris[t * 3 + 2]; return [[pm.verts[i0 * 3], pm.verts[i0 * 3 + 1], pm.verts[i0 * 3 + 2]], [pm.verts[i1 * 3], pm.verts[i1 * 3 + 1], pm.verts[i1 * 3 + 2]], [pm.verts[i2 * 3], pm.verts[i2 * 3 + 1], pm.verts[i2 * 3 + 2]]]; }
    sampleList.forEach(function (t) {
      var P3 = tri(t);
      var lo = [Math.min(P3[0][0], P3[1][0], P3[2][0]), Math.min(P3[0][1], P3[1][1], P3[2][1]), Math.min(P3[0][2], P3[1][2], P3[2][2])];
      var hi = [Math.max(P3[0][0], P3[1][0], P3[2][0]), Math.max(P3[0][1], P3[1][1], P3[2][1]), Math.max(P3[0][2], P3[1][2], P3[2][2])];
      for (var cx = Math.floor(lo[0] / cell); cx <= Math.floor(hi[0] / cell); cx++)
        for (var cy = Math.floor(lo[1] / cell); cy <= Math.floor(hi[1] / cell); cy++)
          for (var cz = Math.floor(lo[2] / cell); cz <= Math.floor(hi[2] / cell); cz++) {
            var k = key(cx, cy, cz);
            if (!buckets.has(k)) buckets.set(k, []);
            buckets.get(k).push(t);
          }
    });
    var tested = 0, pairs = 0, maxDepth = 0, worst = [], seen = new Set(), capped = false;
    var triCache = new Map();
    function cachedTri(t) { if (!triCache.has(t)) triCache.set(t, tri(t)); return triCache.get(t); }
    buckets.forEach(function (arr) {
      for (var i = 0; i < arr.length && !capped; i++) {
        for (var j = i + 1; j < arr.length; j++) {
          var a = arr[i], b = arr[j];
          var i0 = pm.tris[a * 3], i1 = pm.tris[a * 3 + 1], i2 = pm.tris[a * 3 + 2];
          var j0 = pm.tris[b * 3], j1 = pm.tris[b * 3 + 1], j2 = pm.tris[b * 3 + 2];
          if (i0 === j0 || i0 === j1 || i0 === j2 || i1 === j0 || i1 === j1 || i1 === j2 || i2 === j0 || i2 === j1 || i2 === j2) continue;
          var k = a < b ? a * 1000003 + b : b * 1000003 + a;
          if (seen.has(k)) continue;
          seen.add(k);
          tested++;
          if (tested > maxPairs) { capped = true; break; }
          var d = triTriDepth(cachedTri(a), cachedTri(b));
          if (d > 1e-6) {
            pairs++;
            if (d > maxDepth) maxDepth = d;
            worst.push({ a: a, b: b, depth: round(d) });
            if (worst.length > 40) { worst.sort(function (x, y) { return y.depth - x.depth; }); worst = worst.slice(0, 10); }
          }
        }
      }
    });
    return ok({
      pose: 'current', triangles: triCount, sampledTriangles: sampleList.length, stride: stride, cell: round(cell),
      testedPairs: tested, candidateCapped: capped, maxPairs: maxPairs,
      pairs: pairs, maxPenetration: round(maxDepth), worst: worst.slice(0, 10),
      method: 'sampled-triangle-crossings', depthMeaning: 'local-face-plane-crossing-proxy',
      vertices: pm.vertices, bones: pm.bones });
  }

  // ---------------------------------------------------------------- 骨骼 / 端点解析
  // a/b 三类写法都要支持：骨骼名、landmark 名（hand.left / elbow.right / head …）、{ part }。
  var boneCache = null;
  function bonesByName() {
    var view = root.POSA_MIRROR?.version();
    if (view?.fingerprint && !view.idle && boneCache?.key === view.fingerprint) return boneCache.map;
    var app = root.POSA_MOTION_APP;
    if (!app || typeof app.debugInfo !== 'function') throw fail(STATUS.UNREACHABLE, '动作应用未就绪');
    var info = app.debugInfo() || {};
    var map = new Map();
    (info.bones || []).forEach(function (b) { if (b && b.name) map.set(b.name, b); });
    // 只有名字时也要能解析端点（拿不到矩阵就退化为空对象，不假装有世界坐标）
    if (!map.size && Array.isArray(info.boneNames)) info.boneNames.forEach(function (n) { if (n) map.set(n, { name: n }); });
    if (!map.size) throw fail(STATUS.UNREACHABLE, '骨架里没有骨骼');
    boneCache = { key: view?.fingerprint, map: map };
    return map;
  }
  function aliasKey(s) {
    var t = String(s).trim().toLowerCase().replace(/[\s_-]+/g, '.');
    var m = /^(left|right)\.(hand|elbow|shoulder|knee|ankle|foot|toe)$/.exec(t);
    if (m) return m[2] + '.' + m[1];
    return t;
  }
  function resolveBoneName(spec) {
    if (spec && typeof spec === 'object') spec = spec.part || spec.bone || spec.joint || null;
    if (!spec) throw fail(STATUS.OUT_OF_RANGE, '端点需要骨骼名 / landmark 名 / {part}');
    var map = bonesByName();
    var s = String(spec);
    if (map.has(s)) return s;
    var k = aliasKey(s);
    if (map.has(k)) return k;
    var roles = root.__POSA_DEBUG_ADAPTER__?.roles || {};
    var [part, side] = k.split('.');
    var joint = { hand:'Hand', elbow:'LowerArm', shoulder:'Shoulder', knee:'LowerLeg', ankle:'Foot', foot:'Foot', toe:'Toes' }[part];
    side = side === 'l' ? 'left' : side === 'r' ? 'right' : side;
    var name = joint && side ? roles[side + joint] : roles[part === 'pelvis' ? 'hips' : part];
    if (name && map.has(name)) return name;
    var sanitized = name?.replace(/[\[\].:/]/g, '');
    if (sanitized && map.has(sanitized)) return sanitized;
    throw fail(STATUS.UNREACHABLE, '骨架里找不到这个端点: ' + s);
  }
  function worldPoint(spec) {
    if (spec && typeof spec === 'object' && Array.isArray(spec.point)) return spec.point.map(Number);
    var name = resolveBoneName(spec);
    var b = bonesByName().get(name);
    var m = b && b.matrixWorld && b.matrixWorld.elements ? b.matrixWorld.elements : null;
    if (!m) throw fail(STATUS.UNREACHABLE, '这个骨骼没有世界坐标: ' + name);
    return [m[12], m[13], m[14]];
  }
  function ensureRig() {
    bonesByName();
    if (!root.__POSA_DEBUG_RIG__) throw fail(STATUS.UNREACHABLE, '骨架未 attach（__POSA_DEBUG_RIG__ 缺失）');
    return root.__POSA_DEBUG_RIG__;
  }
  function charPoint(spec) {
    if (spec && typeof spec === 'object' && Array.isArray(spec.point)) return spec.point.map(Number);
    var name = resolveBoneName(spec);
    var rig = ensureRig();
    var p = rig.evaluate(rigRots()).pos.get(name);
    if (!p) throw fail(STATUS.UNREACHABLE, 'FK 里没有这个骨骼: ' + name);
    return [p[0], p[1], p[2]];
  }
  function rigRots() {
    var rots = new Map();
    bonesByName().forEach(function (b, name) {
      if (!b || !b.quaternion) return;
      rots.set(name, [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w]);
    });
    return rots;
  }
  function adapter() {
    bonesByName();
    if (!root.__POSA_DEBUG_ADAPTER__) throw fail(STATUS.UNREACHABLE, '当前身体的骨骼适配器未就绪');
    return root.__POSA_DEBUG_ADAPTER__;
  }

  // ---------------------------------------------------------------- 接触 / 距离
  async function geoContact() {
    var app = root.POSA_MOTION_APP;
    if (!app || typeof app.ground !== 'function') throw fail(STATUS.UNREACHABLE, '动作应用未就绪');
    var m = app.ground({});
    if (!m || m.ok !== true) throw fail(STATUS.UNREACHABLE, '接触测量失败: ' + ((m && m.method) || 'unknown'));
    var h = m.height || 1;
    return ok({
      method: m.method, vertices: m.vertices, triangles: m.triangles, height: round(m.height),
      groundY: round(m.groundY), minY: round(m.minY), penetration: round(m.penetration), penetrationRatio: round(m.penetration / h),
      contactVertices: m.contactVertices, contactFraction: round(m.contactFraction), contactParts: m.contactParts,
      supportArea: m.support && m.support.area != null ? round(m.support.area) : null,
      supportHull: m.support && m.support.hullVertices != null ? m.support.hullVertices : null,
      comInsideSupport: m.comInsideSupport, shiftToStable: m.shiftToStable != null ? round(m.shiftToStable) : null, needShift: !!m.needShift,
      supportShiftWorldXZ: m.supportShiftWorldXZ?.map(round) ?? null,
      groundOffsetY: round(m.groundOffsetY || 0) });
  }
  async function geoDistance(args) {
    if (!args || args.a == null || args.b == null) throw fail(STATUS.OUT_OF_RANGE, 'geo.distance 需要 a 与 b');
    var a = worldPoint(args.a), b = worldPoint(args.b);
    var d = len(sub(a, b));
    var rig = ensureRig();
    var h = rig.heightUnits || 1;
    return ok({ a: { spec: args.a, bone: resolveBoneName(args.a), point: a.map(function (x) { return round(x); }) },
      b: { spec: args.b, bone: resolveBoneName(args.b), point: b.map(function (x) { return round(x); }) },
      distance: round(d), heightUnits: round(h), distanceRatio: round(d / h), space: 'world' });
  }
  // ---------------------------------------------------------------- 六机位截图
  // 复用页面自己的 renderer/scene（同一套灯光与材质），页面为此暴露 auditSixViews；
  // 只有渲染本身在页面里，截图数据的收集、字节统计与落盘都留在这里。
  var SIX_VIEWS = {
    front: [0, 0], back: [Math.PI, 0], left: [-Math.PI / 2, 0], right: [Math.PI / 2, 0],
    'three-quarter': [Math.PI / 4, 0.12], top: [0, Math.PI / 2 - 0.02]
  };
  async function viewSix(args) {
    var st = root.__POSA_STATIC__;
    if (!st || typeof st.auditSixViews !== 'function') throw fail(STATUS.NOT_IMPLEMENTED, '页面没有暴露 auditSixViews（本页构建未包含六机位渲染钩子）');
    var width = args && args.width ? Math.max(320, Math.min(2048, args.width | 0)) : 1280;
    var height = args && args.height ? Math.max(240, Math.min(2048, args.height | 0)) : 900;
    var wanted = Array.isArray(args && args.views) && args.views.length ? args.views : Object.keys(SIX_VIEWS);
    var specs = wanted.map(function (v) {
      var a = SIX_VIEWS[v];
      if (!a) throw fail(STATUS.OUT_OF_RANGE, '未知机位: ' + v + '（可用 ' + Object.keys(SIX_VIEWS).join('/') + '）');
      return { view: v, az: a[0], elevation: a[1] };
    });
    var shots = st.auditSixViews({ width: width, height: height, views: specs });
    if (!shots || !shots.length) throw fail(STATUS.UNREACHABLE, '六机位渲染没有返回图像');
    var out = shots.map(function (s) {
      var url = String(s.dataUrl || '');
      var b64 = url.slice(url.indexOf(',') + 1);
      return { view: s.view, width: s.width || width, height: s.height || height, dataUrl: url, bytes: Math.floor(b64.length * 3 / 4) };
    });
    return ok({ resolution: width + 'x' + height, count: out.length, views: out, totalBytes: out.reduce(function (a, b) { return a + b.bytes; }, 0), posePreserved: true });
  }

  // ---------------------------------------------------------------- 姿势库（内存 + fs 落盘）
  var libCache = null;
  var LIB_PATH = 'library.json';
  async function libLoad() {
    if (libCache) return libCache;
    libCache = { items: new Map(), loadedAt: 0 };
    try {
      var f = await fsRead({ path: LIB_PATH, maxBytes: LIMITS.READ });
      var text = new root.TextDecoder().decode(fromB64(f.data || ''));
      var parsed = JSON.parse(text || '{}');
      (parsed.items || []).forEach(function (it) { if (it && it.id) libCache.items.set(it.id, it); });
      libCache.loadedAt = Date.now();
    } catch (e) { /* 首次运行没有库文件，空库是正常状态，不是错误 */ }
    return libCache;
  }
  function libSnapshot() { return { v: 1, updatedAt: new Date().toISOString(), items: Array.from(libCache.items.values()) }; }
  async function libPersist() { await fsWrite({ path: LIB_PATH, data: JSON.stringify(libSnapshot()), encoding: 'utf8' }); }
  function poseFromSpec(spec) {
    if (!spec) throw fail(STATUS.OUT_OF_RANGE, '缺 pose');
    if (spec.pose && typeof spec.pose === 'object') spec = spec.pose;
    var out = {}, unknown = [];
    var bones = bonesByName();
    Object.keys(spec).forEach(function (name) {
      var v = spec[name];
      if (!bones.has(name)) { unknown.push(name); return; }
      if (!Array.isArray(v) || v.length !== 4 || !v.every(function (x) { return Number.isFinite(Number(x)); })) throw fail(STATUS.OUT_OF_RANGE, '骨骼四元数格式错误: ' + name);
      out[name] = v.map(Number);
    });
    if (!Object.keys(out).length) throw fail(STATUS.OUT_OF_RANGE, 'pose 里没有可用的骨骼旋转');
    return { pose: out, unknown: unknown };
  }
  async function libList() {
    var lib = await libLoad();
    return ok({ count: lib.items.size, storage: (await backend()).kind, items: Array.from(lib.items.values()).map(function (it) { return { id: it.id, title: it.title, createdAt: it.createdAt, bones: Object.keys(it.pose || {}).length, tags: it.tags || [] }; }) });
  }
  async function libGet(args) {
    var lib = await libLoad();
    var it = args && args.id ? lib.items.get(String(args.id)) : null;
    if (!it) throw fail(STATUS.OUT_OF_RANGE, '姿势库里没有这个 id: ' + (args && args.id));
    return ok(it);
  }
  async function libSave(args) {
    await requireWrite('姿势库写入');
    await libLoad();
    var spec = args && (args.pose || args);
    var p = poseFromSpec(spec);
    var id = String((args && args.id) || 'pose-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e4).toString(36));
    var item = { id: id, title: String((args && args.title) || id).slice(0, 80), createdAt: new Date().toISOString(), pose: p.pose, unknownBones: p.unknown, tags: (args && args.tags) || [], source: (args && args.source) || 'agent' };
    libCache.items.set(id, item);
    await libPersist();
    return ok({ id: id, saved: true, bones: Object.keys(p.pose).length, unknownBones: p.unknown, count: libCache.items.size, storage: (await backend()).kind });
  }
  async function libImport(args) {
    await requireWrite('姿势库导入');
    await libLoad();
    var raw = args && (args.json != null ? args.json : args.data);
    if (raw == null) throw fail(STATUS.OUT_OF_RANGE, 'lib.import 需要 json');
    var payload = typeof raw === 'string' ? JSON.parse(raw) : raw;
    var list = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.items) ? payload.items : [payload]);
    var added = 0, rejected = [];
    list.forEach(function (entry, i) {
      try {
        var p = poseFromSpec(entry);
        var id = String((entry && entry.id) || 'import-' + Date.now().toString(36) + '-' + i);
        libCache.items.set(id, { id: id, title: String((entry && entry.title) || id).slice(0, 80), createdAt: (entry && entry.createdAt) || new Date().toISOString(), pose: p.pose, unknownBones: p.unknown, tags: (entry && entry.tags) || [], source: 'import' });
        added++;
      } catch (e) { rejected.push({ index: i, reason: String(e.message || e) }); }
    });
    if (added) await libPersist();
    return ok({ added: added, rejected: rejected, count: libCache.items.size, storage: (await backend()).kind });
  }
  async function libExport() {
    await libLoad();
    var snap = libSnapshot();
    var text = JSON.stringify(snap);
    return ok({ format: 'posa.pose-library/1', count: snap.items.length, json: text, bytes: jsonBytes(snap) });
  }

  // ---------------------------------------------------------------- 求解（不写 UI、不动骨骼）
  function chainOf(spec) {
    var s = spec && typeof spec === 'object' ? String(spec.effector || spec.bone || spec.part || '') : String(spec || '');
    var k = aliasKey(s);
    var side = /left|\.l$|^l\b/.test(k) ? 'left' : /right|\.r$|^r\b/.test(k) ? 'right' : 'right';
    var kind = /foot|toe|ankle|knee|leg/.test(k) ? 'leg' : 'arm';
    return { side: side, kind: kind, spec: s };
  }
  async function solveIk(args) {
    // 'off' 档位下求解也算写操作（会改骨骼数据），一律 no-permission。
    await requireWrite('本地 IK 求解');
    if (!args || args.target == null) throw fail(STATUS.OUT_OF_RANGE, 'solve.ik 需要 target');
    var a = adapter();
    var c = chainOf(args && args.effector);
    var target = Array.isArray(args.target) ? args.target.map(Number) : (Array.isArray(args.target.point) ? args.target.point.map(Number) : null);
    if (!target) throw fail(STATUS.OUT_OF_RANGE, 'target 需要 {point:[x,y,z]}');
    var H = a.heightUnits || 1;
    if (Math.max(Math.abs(target[0]), Math.abs(target[1]), Math.abs(target[2])) > 1000 * H) throw fail(STATUS.OUT_OF_RANGE, 'target 坐标超出 1000 倍身高，视为无效输入');
    var rots = rigRots();
    // 极点方向决定肘/膝朝向；默认取「外下后」的字符空间方向，避免退化时的随机翻转。
    var pole = args.pole || [(c.side === 'left' ? 0.7 : -0.7), -0.45, -0.55];
    if (pole && Array.isArray(pole.point)) pole = pole.point;
    if (!Array.isArray(pole) || pole.length !== 3) throw fail(STATUS.OUT_OF_RANGE, 'pole 需要 [x,y,z]（字符空间方向）');
    // aimChain 在字符空间计算，世界坐标目标必须先过 worldToChar，否则残差会被坐标系差吃掉。
    var space = String(args.space || 'world') === 'char' ? 'char' : 'world';
    var targetChar = space === 'char' ? target : a.worldToChar(target);
    var res = a.aimChain(c.side, c.kind, rots, targetChar, pole.map(Number));
    var error = res.error / H;
    if (!res.reachable) {
      throw fail(STATUS.UNREACHABLE, '目标超出链长：distance=' + round(res.distance / H) + 'H maxReach=' + round(res.maxReach / H) + 'H shortfall=' + round((res.shortfall || 0) / H) + 'H');
    }
    return ok({ chain: c, target: target, space: space, targetChar: targetChar.map(function (x) { return round(x); }),
      residual: { units: round(res.error), heightFraction: round(error), degrees: round(res.aimErrorDegrees || 0) },
      reachable: true, distance: round(res.distance / H), maxReach: round(res.maxReach / H),
      achieved: res.achievedPoint.map(function (x) { return round(x); }), achievedWorld: a.charToWorld(res.achievedPoint).map(function (x) { return round(x); }),
      poseBones: res.rots.size, applied: false, note: '只求解，不写回骨骼/UI' });
  }
  async function solveFk(args) {
    // 同上：FK 只读姿势但属于求解面，'off' 档位一并拒绝。
    await requireWrite('本地 FK 求解');
    var a = adapter();
    var world = a.evaluate(rigRots());
    var names = Array.isArray(args && args.bones) && args.bones.length ? args.bones.map(resolveBoneName) : Array.from(world.pos.keys());
    var out = {}, missing = [];
    names.forEach(function (n) {
      var p = world.pos.get(n);
      if (!p) { missing.push(n); return; }
      var bone = bonesByName().get(n);
      var w = bone ? (function () { var m = bone.matrixWorld.elements; return [m[12], m[13], m[14]]; })() : null;
      out[n] = { char: p.map(function (x) { return round(x); }), world: w ? w.map(function (x) { return round(x); }) : null,
        heightFraction: [round(p[0] / a.heightUnits), round(p[1] / a.heightUnits), round(p[2] / a.heightUnits)] };
    });
    if (missing.length === names.length) throw fail(STATUS.UNREACHABLE, 'FK 里没有任何请求的骨骼');
    return ok({ bones: out, missing: missing, count: Object.keys(out).length, heightUnits: round(a.heightUnits), space: 'char (model units) / heightFraction' });
  }

  // ---------------------------------------------------------------- 工具注册表
  var OPS = {
    'fs.list': { spec: { summary: '列出应用私有目录（agent/）下的条目', params: { path: 'string?' } }, run: fsList },
    'fs.stat': { spec: { summary: '取路径的元数据（类型/字节/时间）', params: { path: 'string' } }, run: fsStat },
    'fs.read': { spec: { summary: '读文件，返回 base64 与字节数', params: { path: 'string', maxBytes: 'number?' } }, run: fsRead },
    'fs.write': { spec: { summary: '写文本/二进制文件到 agent/', params: { path: 'string', data: 'string', encoding: 'utf8|base64?' } }, run: fsWrite },
    'fs.mkdir': { spec: { summary: '建目录（含中间层）', params: { path: 'string' } }, run: fsMkdir },
    'fs.export': { spec: { summary: '把数据导出成 agent/exports/ 下的文件', params: { name: 'string', data: 'string', mime: 'string?' } }, run: fsExport },
    'geo.stats': { spec: { summary: '几何统计：顶点/三角/包围盒/骨骼/morph/材质/骨家族占比', params: { asset: 'string?' } }, run: geoStats },
    'geo.selfIntersection': { spec: { summary: '当前姿势的三角形自交统计（空间哈希）', params: { sample: 'number?', maxPairs: 'number?' } }, run: geoSelfIntersection },
    'geo.contact': { spec: { summary: '接触测量：地面穿透/支撑面/重心', params: {} }, run: geoContact },
    'geo.distance': { spec: { summary: '两个端点之间的世界距离（骨骼名/landmark/{part}）', params: { a: 'string|object', b: 'string|object' } }, run: geoDistance },
    'geo.weights': { spec: { summary: '权重体检：未绑定/左右泄漏/影响骨数', params: {} }, run: geoWeights },
    'view.six': { spec: { summary: '六机位截图（front/back/left/right/three-quarter/top），1280x900 PNG dataURL', params: { width: 'number?', height: 'number?', views: 'string[]?' } }, run: viewSix },
    'lib.list': { spec: { summary: '列出姿势库条目', params: {} }, run: libList },
    'lib.get': { spec: { summary: '读一条姿势', params: { id: 'string' } }, run: libGet },
    'lib.save': { spec: { summary: '保存一条姿势（内存 + library.json）', params: { pose: 'object', title: 'string?', id: 'string?' } }, run: libSave },
    'lib.import': { spec: { summary: '批量导入姿势 JSON', params: { json: 'string|object' } }, run: libImport },
    'lib.export': { spec: { summary: '整库导出为 JSON 文本', params: {} }, run: libExport },
    'solve.ik': { spec: { summary: '解析式两骨 IK（不改 UI/骨骼），返回残差', params: { effector: 'string|object', target: '{point}', iters: 'number?' } }, run: solveIk },
    'solve.fk': { spec: { summary: '当前局部旋转的正解，返回字符空间与世界坐标', params: { bones: 'string[]?' } }, run: solveFk },
    'audit.export': { spec: { summary: '导出审计 JSONL 文本', params: {} }, run: auditExport },
    'run.pipeline': { spec: { summary: '顺序执行多步并逐步计时，遇非 ok 即停', params: { steps: '{op,args}[]' } }, run: runPipeline }
  };
  async function runPipeline(args) {
    var steps = (args && args.steps) || [];
    if (!Array.isArray(steps) || !steps.length) throw fail(STATUS.OUT_OF_RANGE, 'run.pipeline 需要非空 steps');
    var out = [], t0 = Date.now(), stopIndex = -1, stopStatus = null, stopError = null;
    for (var i = 0; i < steps.length; i++) {
      var s = steps[i] || {};
      var r = await call(String(s.op), s.args || {});
      out.push({ index: i, op: String(s.op), status: r.status, durationMs: r.durationMs, bytes: r.bytes });
      if (r.status !== STATUS.OK) { stopIndex = i; stopStatus = r.status; stopError = r.error || null; break; }
    }
    var report = { total: steps.length, ran: out.length, stopIndex: stopIndex, ok: stopIndex < 0, totalMs: Date.now() - t0,
      bytes: out.reduce(function (a, b) { return a + b.bytes; }, 0) };
    // 流水线把自己的状态沿用失败那一步：模型看到 unreachable 才算真的「够不到」，不能被 ok 掩盖。
    return { __status: stopStatus || STATUS.OK, steps: out, report: report, error: stopError };
  }

  async function call(op, args) {
    var t0 = now();
    var status = STATUS.OK, data = null, error = null;
    try {
      if (!op || typeof op !== 'string') throw fail(STATUS.OUT_OF_RANGE, 'op 必须是字符串');
      // 权限层缺失 → 明确报 permission-layer-missing，不静默降级成 full 放行。
      requirePermissionLayer();
      if (op === 'agent-ops.info') {
        var bi = await backend(), pm = await permissionMode();
        data = { version: VERSION, ops: Object.keys(OPS), backend: bi.kind, permission: pm, native: hasNative(), limits: LIMITS };
      }
      else {
        var entry = OPS[op];
        if (!entry) throw fail(STATUS.NOT_IMPLEMENTED, '未实现的 op: ' + op + '（没有对应的本地实现，不是权限问题）');
        data = await entry.run(args || {});
        // ok() 是内部状态包装；对模型只暴露真正的 payload。
        if (data && data.status === STATUS.OK && Object.prototype.hasOwnProperty.call(data, 'data')) data = data.data;
      }
    } catch (e) {
      status = (e && e.posaStatus) || STATUS.UNREACHABLE;
      error = String((e && e.message) || e);
      data = null;
    }
    if (data && data.__status) { status = data.__status; delete data.__status; }
    var durationMs = round(now() - t0);
    var bytes = data ? jsonBytes(data) : (error ? error.length : 0);
    var result = { status: status, op: String(op), durationMs: durationMs, bytes: bytes };
    if (data !== null && data !== undefined) result.data = data;
    if (error) result.error = error;
    // 审计 fire-and-forget：绝不 await、绝不阻塞本次返回；桥失败只在 console.warn 记一次。
    audit({ t: new Date().toISOString(), op: String(op), argsDigest: digest(args), status: status, durationMs: durationMs, bytes: bytes });
    return result;
  }

  const activeCalls = new Set();
  function trackedCall(op, args) {
    if (root.POSA_LOCAL_DATA?.locked()) return Promise.resolve({ status: STATUS.UNREACHABLE, op, error: 'Local data reset' });
    const task = call(op, args);
    activeCalls.add(task);
    return task.finally(() => activeCalls.delete(task));
  }
  var api = {
    call: trackedCall,
    async quiesce() { await Promise.allSettled(activeCalls); await auditQueue; },
    invalidatePermissionCache: invalidatePermissionCache,
    version: VERSION,
    status: STATUS,
    ops: Object.keys(OPS),
    opSpecs: Object.keys(OPS).map(function (k) { return { op: k, summary: OPS[k].spec.summary, params: OPS[k].spec.params }; }),
    backendInfo: async function () { var b = await backend(); var p = await permissionMode(); return { storage: b.kind, permission: p, native: hasNative(), limits: LIMITS }; }
  };
  root.POSA_AGENT_OPS = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
