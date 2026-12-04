// Posa 身份与长期记忆
//
// 为什么要有这一层（合同 §5-H）：
// App 里的 AI 是一个**持续存在的主体**，不是每轮对话重新开始的一次性助手。
//   · 身份（agentId）属于 AI 本身，**不随身体变** —— 换一具身体还是同一个人；
//   · 「许可偏好」（例如「以后我自己调姿势，不用每次问你」）必须跨重启、跨换身体存活；
//   · 用户说「忘掉」之后必须**真的不再生效**，不能只是嘴上答应。
//
// 存哪：localStorage（桌面 / Android WebView 都可用）。
// 不存：API Key、聊天原文、任何凭据 —— 这里只放用户明确要求记住的偏好。
(() => {
  const root = typeof globalThis !== 'undefined' ? globalThis : this;
  const ID_KEY = 'posa.identity.v1';
  const MEM_KEY = 'posa.memory.v1';
  const MAX_ITEMS = 200;

  function readJSON(key, fallback) {
    try {
      const raw = root.localStorage && root.localStorage.getItem(key);
      if (!raw) return fallback;
      const value = JSON.parse(raw);
      return value === null || value === undefined ? fallback : value;
    } catch (e) { return fallback; }
  }
  function writeJSON(key, value) {
    if (root.POSA_LOCAL_DATA?.locked()) return false;
    try { root.localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch (e) { return false; }   // 隐私模式写不进去：如实返回 false，不假装存住了
  }

  // ---- 身份：AI 主体本身 ----
  // agentId 一旦生成就固定下来（存 localStorage），
  // 换身体只换 bodyInstanceId，agentId 不变 —— 这就是「同一个主体换了一具身体」。
  function identity() {
    let id = readJSON(ID_KEY, null);
    if (!id || typeof id !== 'object' || !id.agentId) {
      const rand = (root.crypto && typeof root.crypto.randomUUID === 'function')
        ? root.crypto.randomUUID().slice(0, 8)
        : Math.random().toString(36).slice(2, 10);
      id = { agentId: 'agent-' + rand, name: 'Posa', createdAt: new Date().toISOString(), version: 1 };
      writeJSON(ID_KEY, id);
    }
    return { ...id };
  }

  // ---- 记忆条目 ----
  function list() {
    const value = readJSON(MEM_KEY, []);
    return Array.isArray(value) ? value.filter(r => r && r.id) : [];
  }
  function persist(items) {
    const kept = (items || []).filter(r => r && r.id).slice(0, MAX_ITEMS);
    const ok = writeJSON(MEM_KEY, kept);
    return { ok, count: kept.length };
  }
  function remember(entry) {
    const source = entry || {};
    const key = String(source.key || '').trim();
    if (!key) throw Error('记忆必须有 key（要记住什么）');
    const value = String(source.value || '').trim();
    if (!value) throw Error('记忆必须有 value（具体怎么记）');
    const items = list();
    // 同一 key 视为同一条：覆盖而不是堆叠，免得记十遍同一条。
    const existing = items.find(r => r.scope === String(source.scope || 'general') && r.key === key);
    const record = {
      id: existing ? existing.id : 'mem-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      scope: String(source.scope || 'general').slice(0, 40),
      key: key.slice(0, 80),
      value: value.slice(0, 600),
      source: source.source === 'user' ? 'user' : 'agent',
      createdAt: existing ? existing.createdAt : new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      learnedOnBody: source.bodyInstanceId || null,
      useCount: existing ? (existing.useCount || 0) : 0,
    };
    const rest = items.filter(r => r.id !== record.id);
    persist([record, ...rest]);
    return record;
  }
  function recall(query, limit = 8) {
    const q = String(query || '').trim().toLowerCase();
    const items = list();
    if (!q) return items.slice(0, Math.max(1, Number(limit) || 8));
    return items.filter(r => (String(r.key) + ' ' + String(r.value) + ' ' + String(r.scope)).toLowerCase().includes(q))
      .slice(0, Math.max(1, Number(limit) || 8));
  }
  function forget(id) {
    const items = list();
    const target = String(id || '');
    if (!target) throw Error('forget 需要 id');
    const kept = items.filter(r => r.id !== target && r.key !== target);
    const removed = items.length - kept.length;
    persist(kept);
    return { removed, total: kept.length };
  }
  function clear() {
    const items = list();
    persist([]);
    return { removed: items.length, total: 0 };
  }
  function stats() {
    const items = list();
    const byScope = {};
    for (const r of items) byScope[r.scope] = (byScope[r.scope] || 0) + 1;
    return { count: items.length, byScope, identity: identity(), storage: 'localStorage:' + MEM_KEY };
  }

  root.POSA_MEMORY = {
    ID_KEY, MEM_KEY,
    identity, remember, recall, forget, clear, list, stats,
    // 兼容运行时读取 window.POSA_IDENTITY
  };
  try { root.POSA_IDENTITY = identity(); } catch (e) { root.POSA_IDENTITY = { agentId: 'agent-unknown', name: 'Posa' }; }
})();
