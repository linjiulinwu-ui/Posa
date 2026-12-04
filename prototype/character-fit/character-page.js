// character-page.js — 「角色和外观」二级页面 + 注册表驱动的角色加载器
//
// 职责：
//   1) 角色卡片先预览，确认后加载模型
//   2) 按需加载模型：默认只加载默认基座，其余角色点开才下载/解析
//   3) 缓存：保留最近一次使用的模型字节，切换回来不用重新下载
//   4) 资源释放：切走时释放上一个角色自己的几何/贴图/材质（地板/灯光/环境不动）
//   5) 竞态防护：快速连点时，只有最后一次选择的结果会被采用
//   6) 失败恢复：加载失败保留当前角色，可重试，不写脏记录
//   7) 持久化：只记 { modelId, assetVersion }，失效模型回退默认并提示
//
// 依赖（由构建注入）：
//   window.POSA_CHARACTERS = { version, default:{...}, models:[{ modelId, displayName, assetPath, assetVersion, thumbnail, rig, ... }] }
//   window.POSA_CHARACTER_HOST = { mount(gltf, meta), state(), closeSheet(name), render(), ... }（pose-only.js 提供）
(() => {
  // 二级页共用的历史导航协调：关闭页面时调用的 history.back() 是异步的。
  // 如果用户紧接着打开另一个二级页，那次迟到的 popstate 曾被当成「用户按了返回」而把新页关掉。
  // 这里记住「自己发起、尚未到达」的返回：期间新页的 pushState 先排队，迟到的 popstate 不再关页。
  const NAV = window.__POSA_NAV || (window.__POSA_NAV = (() => {
    const nav = { pending: 0, queue: [], own: false, timer: 0, hardTimer: 0 };
    // R1：软兜底只计时，**不清 pending**。否则迟到的 popstate 认不出是自己发起的返回，
    // 会把刚打开的二级页又关掉（这正是 F1）。队列也留给 popstate 到达时再推。
    const flush = () => { for (const st of nav.queue.splice(0)) { try { history.pushState(st, ''); } catch (e) {} } };
    // 硬兜底：返回迟迟没到（理论上 history.back() 一定会产生 popstate），才放弃保护。
    const giveUp = () => { nav.pending = 0; flush(); };
    nav.back = () => {
      nav.pending++;
      clearTimeout(nav.timer); clearTimeout(nav.hardTimer);
      nav.timer = setTimeout(() => { nav.timer = 0; }, 1200);
      nav.hardTimer = setTimeout(() => { nav.hardTimer = 0; if (nav.pending > 0) giveUp(); }, 5000);
      history.back();
    };
    nav.push = (state) => { if (nav.pending > 0) nav.queue.push(state); else { try { history.pushState(state, ''); } catch (e) {} } };
    // 必须最先注册：同一次 popstate 里先判定它是不是自己发起的返回，其他监听器再读 nav.own。
    window.addEventListener('popstate', () => {
      nav.own = nav.pending > 0;
      if (nav.own && --nav.pending === 0) { clearTimeout(nav.timer); clearTimeout(nav.hardTimer); flush(); }
    });
    return nav;
  })());
  const L = text => { const i18n = window.POSA_I18N; return i18n && typeof i18n.say === 'function' ? i18n.say(text) : text; };
  const i18nT = (template, values) => String(L(template)).replace(/\{(\w+)\}/g, (all, key) => (values && values[key] != null ? String(values[key]) : all));
  const registry = window.POSA_CHARACTERS || { version: '0', default: null, models: [] };
  const host = window.POSA_CHARACTER_HOST;
  const el = id => document.getElementById(id);
  const STORAGE_KEY = 'posa.character.selection.v1';
  const BASE_URL = registry.baseUrl || 'models/';
  const models = (registry.models || []).filter(m => m && m.modelId);
  const byId = new Map(models.map(m => [m.modelId, m]));

  let page = null, grid = null, currentLabel = null, backBtn = null;
  let loading = false;                 // 当前是否有请求在飞
  let loadToken = 0;                   // 竞态令牌：只有最新一次请求的结果会被采用
  let activeId = null;                 // 当前生效的角色（默认基座或已切换的角色）
  let selectedId = null;
  let defaultThumbnail = registry.default?.thumbnail || '';
  const outfitName = entry => entry?.outfitName || entry?.displayName || L('海蓝礼装');
  const byteCache = new Map();          // modelId -> ArrayBuffer（最多保留 1 份）
  let pendingSelection = null;          // 启动时要恢复的选择

  // ---------------------------------------------------------------- 持久化
  function readSelection() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return null;
      if (!byId.has(raw.modelId)) return { invalid: true, reason: 'missing', raw };
      const entry = byId.get(raw.modelId);
      if (raw.assetVersion && entry.assetVersion && raw.assetVersion !== entry.assetVersion) {
        return { invalid: true, reason: 'version', raw };
      }
      return { modelId: raw.modelId, assetVersion: entry.assetVersion };
    } catch { return null; }
  }
  function writeSelection(modelId, assetVersion) {
    if (window.POSA_LOCAL_DATA?.locked()) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ modelId, assetVersion })); }
    catch (e) { /* 隐私模式等场景写不进去：不影响使用，只是不记忆 */ }
  }
  function clearSelection() {
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
  }

  // ---------------------------------------------------------------- 加载
  function modelUrl(entry) {
    const file = String(entry.assetPath || '').split('/').pop();
    return BASE_URL + file;
  }

  async function fetchBytes(entry) {
    if(entry.localBytes)return entry.localBytes;
    if (byteCache.has(entry.modelId)) {
      const cached = byteCache.get(entry.modelId);
      byteCache.delete(entry.modelId);
      byteCache.set(entry.modelId, cached);   // LRU：命中即置顶
      return cached;
    }
    const response = await fetch(modelUrl(entry), { cache: 'force-cache' });
    if (!response.ok) throw new Error(i18nT('模型下载失败（HTTP {code}）', { code: response.status }));
    const buffer = await response.arrayBuffer();
    byteCache.set(entry.modelId, buffer);
    while (byteCache.size > 1) byteCache.delete(byteCache.keys().next().value);
    return buffer;
  }

  async function localModels(mode, entry, id) {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('posa.local-characters', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('models', { keyPath: 'modelId' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('models', mode);
        const store = tx.objectStore('models');
        if (mode === 'readwrite' && window.POSA_LOCAL_DATA?.locked()) throw Error('Local data reset');
        const request = entry ? store.put(entry) : id ? store.delete(id) : store.getAll();
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }

  let imported;
  function restoreLocalModels() {
    return imported ||= localModels('readonly').then(entries => {
      for (const entry of entries) {
        if (byId.has(entry.modelId)) continue;
        models.push(entry);
        byId.set(entry.modelId, entry);
      }
    }).catch(() => {});
  }

  async function importGlb(file) {
    await restoreLocalModels();
    if (!/\.glb$/i.test(file.name) || file.size < 20 || file.size > 64 * 1024 * 1024) throw Error('invalid GLB size');
    const localBytes = await file.arrayBuffer();
    const header = new DataView(localBytes);
    if (header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2 ||
        header.getUint32(8, true) !== file.size || header.getUint32(16, true) !== 0x4e4f534a ||
        header.getUint32(12, true) > file.size - 20) throw Error('invalid GLB header');
    const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(localBytes, 20, header.getUint32(12, true))));
    if ([...(doc.buffers || []), ...(doc.images || [])].some(resource => resource.uri && !resource.uri.startsWith('data:'))) throw Error('external resource');
    const joints = new Set((doc.skins || []).flatMap(skin => skin.joints || []).map(index => doc.nodes?.[index]?.name));
    const required = ['Hips','Spine','Head','LeftArm','LeftForeArm','LeftHand','RightArm','RightForeArm','RightHand',
      'LeftUpLeg','LeftLeg','LeftFoot','RightUpLeg','RightLeg','RightFoot'];
    if (required.some(name => !joints.has('mixamorig:' + name) && !joints.has('mixamorig' + name)) ||
        !doc.meshes?.some(mesh => mesh.primitives.some(p => Number.isInteger(p.attributes.JOINTS_0) && Number.isInteger(p.attributes.WEIGHTS_0)))) throw Error('unsupported humanoid rig');
    const id = 'local-' + crypto.randomUUID();
    const entry = { modelId:id, displayName:file.name.slice(0,-4), rig:'mixamo', assetVersion:'1', localBytes };
    await localModels('readwrite', entry);
    models.push(entry);
    byId.set(id, entry);
    const result = await loadCharacter(id, {silent:true});
    if (!result.ok) {
      byId.delete(id);
      models.splice(models.indexOf(entry), 1);
      await localModels('readwrite', null, id);
    } else if (page) {
      close();
      page.remove();
      page = grid = currentLabel = backBtn = null;
    }
    return result;
  }

  // 把底层异常翻译成给用户看的中文提示（不泄露英文原文）。
  function describeError(error) {
    const message = (error && error.message) || '';
    if (/Failed to fetch|NetworkError|ERR_CONNECTION|load failed/i.test(message)) {
      return '模型下载失败，请检查网络后重试';
    }
    if (/HTTP (\d{3})/.test(message)) {
      const code = /HTTP (\d{3})/.exec(message)[1];
      return code === '404' ? L('模型文件缺失（HTTP 404）') : i18nT('模型下载失败（HTTP {code}）', { code: code });
    }
    if (/AbortError/i.test(message)) return '加载已取消，请重试';
    if (/JSON|Unexpected token|parse/i.test(message)) return '模型文件解析失败，文件可能已损坏';
    return '载入失败，请重试';
  }

  // 解析出场景；解析失败不碰当前角色。
  async function loadCharacter(modelId, options) {
    const entry = byId.get(modelId);
    if (!entry) throw new Error('注册表里没有这个角色');
    rememberDefaultThumbnail();
    host.beginCharacterChange?.();
    const token = ++loadToken;
    loading = true;
    setCardState(modelId, 'loading');
    sync();
    try {
      const buffer = await fetchBytes(entry);
      if (token !== loadToken) return { ok: false, stale: true };
      const loader = new window.PF.Three.GLTFLoader();
      const gltf = await loader.parseAsync(buffer.slice(0), '');
      if (token !== loadToken) {
        // 期间用户又点了别的：这份结果作废，直接丢掉，不覆盖当前角色。
        disposeScene(gltf && gltf.scene);
        return { ok: false, stale: true };
      }
      const meta = {
        id: entry.modelId,
        displayName: entry.displayName,
        rig: entry.rig || 'none',
        assetVersion: entry.assetVersion,
      };
      host.mount(gltf, meta, buffer);
      activeId = entry.modelId;
      writeSelection(entry.modelId, entry.assetVersion);
      loading = false;
      setCardState(modelId, 'active');
      sync();
      if (!(options && options.silent)) {
        const caps = host.capabilities ? host.capabilities() : {};
        const note = caps.poseLibrary === false
          ? L('已换上套装（这套外观有自带动作，部分姿势库条目待适配）')
          : L('已换上套装');
        toast(note);
      }
      return { ok: true, modelId };
    } catch (error) {
      if (token !== loadToken) return { ok: false, stale: true };
      loading = false;
      setCardState(modelId, 'error', describeError(error));
      sync();
      return { ok: false, error: describeError(error) };
    }
  }

  // 解析出来但没用上的场景：释放它自己的 GPU 资源。
  function disposeScene(scene) {
    if (!scene || !host) return;
    try {
      scene.traverse(obj => {
        if (!obj.isMesh) return;
        const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
        for (const mat of mats) {
          for (const key of Object.keys(mat || {})) {
            const value = mat[key];
            if (value && value.isTexture) value.dispose();
          }
          if (mat) mat.dispose();
        }
        if (obj.geometry) obj.geometry.dispose();
      });
    } catch (e) { /* 释放失败不影响主流程 */ }
  }

  // ---------------------------------------------------------------- 卡片状态
  function setCardState(modelId, state, detail) {
    if (!grid) return;
    const card = grid.querySelector('[data-model-id="' + modelId + '"]');
    if (!card) return;
    card.dataset.state = state;
    const badge = card.querySelector('.character-card-badge');
    const note = card.querySelector('.character-card-note');
    if (badge) {
      badge.textContent = state === 'active' ? L('当前套装') : state === 'loading' ? L('载入中…') : '';
      badge.hidden = !badge.textContent;
    }
    if (note) {
      note.textContent = state === 'error' ? (detail || L('载入失败，点按重试')) : '';
      note.hidden = !note.textContent;
    }
    card.setAttribute('aria-pressed', state === 'active' ? 'true' : 'false');
  }

  // ---------------------------------------------------------------- 页面
  function buildPage() {
    if (page) return page;
    page = document.createElement('section');
    page.id = 'character-page';
    page.className = 'character-page';
    page.hidden = true;
    page.setAttribute('aria-hidden', 'true');
    page.setAttribute('role', 'dialog');
    page.setAttribute('aria-modal', 'true');
    page.setAttribute('aria-label', L('角色和外观'));
    page.innerHTML =
      '<header class="character-page-head">' +
      '  <button class="character-back" id="character-back" aria-label="' + L('返回主界面') + '">' +
      '    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>' +
      '    <span>' + L('返回') + '</span>' +
      '  </button>' +
      '  <div class="character-page-title">' +
      '    <h2>' + L('角色和外观') + '</h2>' +
      '    <p id="character-current" class="character-current">' + L('当前：—') + '</p>' +
      '  </div>' +
      '</header>' +
      '<div class="character-page-body"><figure class="character-hero"><img alt="" hidden><figcaption></figcaption></figure>' +
      '<div id="character-grid" class="character-grid"></div></div>' +
      '<footer class="character-page-footer"><button type="button" id="character-apply" class="primary">' + L('应用套装') + '</button></footer>';
    document.body.appendChild(page);
    grid = page.querySelector('#character-grid');
    currentLabel = page.querySelector('#character-current');
    backBtn = page.querySelector('#character-back');
    backBtn.addEventListener('click', () => close());
    page.querySelector('#character-apply').onclick = async () => {
      if (loading || selectedId === activeId) return;
      const result = selectedId ? await loadCharacter(selectedId) : await restoreDefault();
      if (result?.ok) close();
    };
    for (const entry of [{ modelId: '', ...registry.default }, ...models]) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'character-card';
      card.dataset.modelId = entry.modelId;
      card.dataset.state = 'idle';
      card.setAttribute('aria-pressed', 'false');
      const thumb = document.createElement('img');
      thumb.className = 'character-card-thumb';
      thumb.loading = 'lazy';
      thumb.decoding = 'async';
      thumb.alt = '';
      if (entry.thumbnail) thumb.src = entry.thumbnail;
      const name = document.createElement('span');
      name.className = 'character-card-name';
      name.textContent = outfitName(entry);
      const badge = document.createElement('span');
      badge.className = 'character-card-badge';
      badge.hidden = true;
      const note = document.createElement('span');
      note.className = 'character-card-note';
      note.hidden = true;
      card.append(thumb, name, badge, note);
      card.addEventListener('click', () => {
        if (loading) return;
        selectedId = entry.modelId || null;
        sync();
      });
      grid.append(card);
    }
    return page;
  }

  function sync() {
    if (!page || page.hidden) return;
    const entry = activeId ? byId.get(activeId) : null;
    const name = outfitName(entry || registry.default);
    if (currentLabel) currentLabel.textContent = L('当前套装：') + name;
    const hero = page.querySelector('.character-hero');
    const portrait = selectedId ? byId.get(selectedId)?.thumbnail : defaultThumbnail;
    const heroImage = hero.querySelector('img');
    heroImage.hidden = !portrait;
    if (portrait && heroImage.getAttribute('src') !== portrait) heroImage.src = portrait;
    hero.querySelector('figcaption').textContent = outfitName(selectedId ? byId.get(selectedId) : registry.default);
    const apply = page.querySelector('#character-apply');
    apply.disabled = loading || selectedId === activeId;
    apply.textContent = loading ? L('载入中…') : L('应用套装');
    for (const card of grid.querySelectorAll('.character-card')) {
      const id = card.dataset.modelId;
      const thumb = card.querySelector('img');
      if (!id && defaultThumbnail && !thumb.hasAttribute('src')) thumb.src = defaultThumbnail;
      if ((id || null) === activeId) setCardState(id, 'active');
      else if (card.dataset.state !== 'error' && card.dataset.state !== 'loading') setCardState(id, 'idle');
      card.setAttribute('aria-pressed', String((id || null) === selectedId));
    }
  }

  function rememberDefaultThumbnail() {
    if (!activeId && !defaultThumbnail && host?.state()?.ready) {
      defaultThumbnail = host.defaultThumbnail?.() || '';
    }
  }

  // 回到默认角色（鱼鱼）：用页面内嵌的字节，不走网络。
  async function restoreDefault() {
    if (loading) return;
    host?.beginCharacterChange?.();
    loading = true;
    sync();
    const token = ++loadToken;
    try {
      if (!host || !host.mountDefault) throw new Error('默认角色不可用');
      await host.mountDefault();
      if (token !== loadToken) return;
      activeId = null;
      clearSelection();
      loading = false;
      sync();
      toast('已换回默认套装');
      return { ok: true };
    } catch (error) {
      if (token !== loadToken) return;
      loading = false;
      sync();
      toast(L('换回默认套装失败：') + describeError(error));
      return { ok: false };
    }
  }

  function open() {
    rememberDefaultThumbnail();
    buildPage();
    if (!page.hidden) return;
    selectedId = activeId;
    page.hidden = false;
    page.setAttribute('aria-hidden', 'false');
    document.body.classList.add('character-page-open');
    if (host && host.closeSheet) host.closeSheet('menu');
    sync();
    NAV.push({ posa: 'characters' });
    if (window.POSA_ZOOM_RAIL && window.POSA_ZOOM_RAIL.sync) window.POSA_ZOOM_RAIL.sync();
  }

  function close(fromHistory = false) {
    if (!page || page.hidden) return;
    page.hidden = true;
    page.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('character-page-open');
    if (window.POSA_ZOOM_RAIL && window.POSA_ZOOM_RAIL.sync) window.POSA_ZOOM_RAIL.sync();
    if (host && host.render) host.render();
    if (!fromHistory && history.state?.posa === 'characters') NAV.back();
  }

  function toast(text) {
    text = (window.POSA_I18N && typeof window.POSA_I18N.say === 'function') ? window.POSA_I18N.say(text) : text;
    const node = el('toast');
    if (!node) return;
    node.textContent = text;
    node.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => node.classList.remove('show'), 2600);
  }

  // ---------------------------------------------------------------- 入口接线
  function install() {
    buildPage();
    // 左上角菜单里的「角色和外观」入口
    const sheet = el('sheet-menu');
    if (sheet && !el('btn-characters')) {
      const body = sheet.querySelector('.sheet-body');
      const entry = document.createElement('button');
      entry.type = 'button';
      entry.id = 'btn-characters';
      entry.className = 'menu-row character-entry';
      entry.textContent = L('角色和外观');
      entry.addEventListener('click', () => open());
      if (body) body.insertBefore(entry, body.firstChild);
    }
    // 浏览器后退：关闭二级页面而不是离开应用
    window.addEventListener('popstate', () => {
      if (NAV.own) return;
      if (page && !page.hidden) close(true);
    });
    // Android 返回手势 / 硬件返回键：由原生询问本页是否消费
    window.POSA_BACK = () => {
      if (page && !page.hidden) { close(); return true; }
      return false;
    };
    // 启动时恢复上次选择（不回退到主界面弹页；只在后台悄悄换角色）
    restoreLocalModels().then(() => {
      const selection = readSelection();
      if (selection?.invalid) clearSelection();
      else if (selection?.modelId) pendingSelection = selection.modelId;
      if(host.state().ready) restorePending();
    });
  }

  async function restorePending() {
    await restoreLocalModels();
    if (!pendingSelection) return;
    const id = pendingSelection;
    pendingSelection = null;
    return loadCharacter(id, { silent: true });
  }

  window.POSA_CHARACTER_PAGE = {
    VERSION: 1,
    open, close, sync, importGlb,
    load: (modelId) => loadCharacter(modelId),
    assetBytes: async (modelId) => {
      await restoreLocalModels().catch(() => {});
      const entry = byId.get(modelId);
      return entry ? fetchBytes(entry) : null;
    },
    restorePending,
    registry,
    get models() { return models.map(m => ({
      modelId: m.modelId, displayName: m.displayName, rig: m.rig,
      assetVersion: m.assetVersion, ship: !!m.ship,
      capabilities: m.capabilities || null,
    })); },
    state: () => ({
      activeId,
      loading,
      registryVersion: registry.version,
      pending: pendingSelection,
    }),
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
  else install();
})();
