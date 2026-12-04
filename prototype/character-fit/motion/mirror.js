/* mirror.js — 内部「赛博镜子」（只读）。
 *
 * 规格（docs/TAKEOVER-2026-11-10.md §7）：
 *   「内部"赛博镜子"先做只读：结构化身体状态 + 按需实际模型截图；
 *     事件触发、缓存、版本绑定，不每帧调用视觉 LLM。
 *     不能用骨架图证明衣服和皮肤正常；自动视觉结论只作辅助，不自行宣布审美通过。」
 *
 * 之前 capture_views 直接截「旧的 pose 表」，而语义通道提交姿势时会把那张表清空 ——
 * 于是 agent 看到的永远是站姿，而用户看到的是弯下去的姿势。镜子照错了人。
 *
 * 这里做三件事：
 *   1. 绑定版本：每张截图都带 poseVersion / characterId / assetVersion，
 *      缓存键也含这些。姿势或角色一变，旧截图立刻失效，不会被当成当前状态。
 *   2. 事件触发：姿势提交 / 角色切换 / 复位时发事件，不是每帧轮询。
 *   3. 只读：镜子只能读状态和截图，不能写姿势、不能改角色、不能动相机。
 */
(function (root, factory) {
  const api = factory();
  root.POSA_MIRROR = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const CACHE_LIMIT = 12;

  // 宿主注入的实现：读状态、截当前画面。
  let host = null;
  let listeners = [];
  let cache = new Map();
  let seq = 0;
  let lastEvent = null;

  function setHost(next) {
    host = next || null;
    cache.clear();
  }

  function version() {
    if (!host || !host.version) return { poseVersion: 0, characterId: null, assetVersion: null, fingerprint: 'unknown' };
    try { return host.version(); } catch (e) { return { poseVersion: 0, characterId: null, assetVersion: null, fingerprint: 'unknown' }; }
  }

  // 截图：走宿主的渲染器，截「当前画面」（含当前姿势），而不是重画一份旧姿势。
  async function capture(options) {
    const o = options || {};
    const views = [...new Set((Array.isArray(o.views) ? o.views : ['front'])
      .filter((v) => ['front', 'side', 'current'].includes(v)))];
    if (!views.length) views.push('current');
    const source = host;
    if (!source || !source.capture) throw new Error('赛博镜子未接入渲染器');
    const v = version();
    const revision = seq;
    const key = [v.fingerprint, v.characterId, v.assetVersion, views.join('+')].join('|');
    const hit = cache.get(key);
    if (hit && o.force !== true && !v.idle) return { ...hit, cached: true };
    const started = Date.now();
    const shots = await source.capture(views);
    if (source !== host || revision !== seq || v.fingerprint !== version().fingerprint) {
      const error = new Error('截图期间角色或取景发生变化，请重新查看当前画面。');
      error.posaStatus = 'state-stale';
      throw error;
    }
    const record = {
      images: shots,
      version: v,
      views,
      capturedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      cached: false,
      // 这不是用户相册里的照片，是 App 自己渲染出来的当前画面。
      source: 'posa-app-renderer',
      note: 'App 内当前模型的实际渲染，非用户相机照片',
    };
    if (!v.idle) cache.set(key, record);
    while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
    return record;
  }

  // 结构化身体状态：给 agent 读，不需要视觉模型也能判断「姿势有没有变」。
  function bodyState() {
    if (!host || !host.bodyState) return null;
    try { return host.bodyState(); } catch (e) { return { error: String(e && e.message || e) }; }
  }

  // 事件触发：姿势提交 / 角色切换 / 复位后调用。缓存随之作废。
  function notify(kind, detail) {
    seq += 1;
    lastEvent = { kind: String(kind || 'change'), at: Date.now(), seq, detail: detail || null };
    // 版本变了，之前截的图不再代表当前状态。
    cache.clear();
    const snapshot = { ...lastEvent };
    listeners.slice().forEach((fn) => { try { fn(snapshot); } catch (e) { /* 监听器出错不影响主流程 */ } });
    return snapshot;
  }

  function onChange(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.push(fn);
    return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
  }

  function status() {
    return {
      ready: !!host,
      version: version(),
      cacheSize: cache.size,
      lastEvent,
      subscriberCount: listeners.length,
      readOnly: true,
    };
  }

  return {
    setHost, capture, bodyState, notify, onChange, status, version,
    // 只读保证：镜子里没有任何写姿势/换角色/动相机的入口。
    capabilities: ['capture', 'bodyState', 'version', 'status'],
  };
});
