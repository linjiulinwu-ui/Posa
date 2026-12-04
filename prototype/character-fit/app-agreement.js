/* 首次启动硬门槛：不勾选《用户协议》和《隐私政策》就不让用本应用。
 *
 * 目的是**全球合规留痕**：记录用户同意的条款版本、同意时间与正文哈希。
 * 条款一改（正文哈希变了）就重新征得同意——不给「早就同意了旧版」留口子，
 * 也不给「换个语言看就等于没同意过」留口子（哈希以中文正式文本为准）。
 */
(() => {
  const root = globalThis;
  const STORAGE = 'posa.agreement.v1';
  // 条款版本：正文一改就改这里（同时正文哈希也会变，双保险）。
  const POLICY = '2.84-terms-2026-11-22-r2';
  const EMPTY = { status: 'unknown', at: null, policy: null, hash: null };

  const read = () => {
    try {
      const raw = root.localStorage && root.localStorage.getItem(STORAGE);
      if (!raw) return { ...EMPTY };
      const parsed = JSON.parse(raw);
      return {
        status: parsed && parsed.status === 'agreed' ? 'agreed' : 'declined',
        at: (parsed && parsed.at) || null,
        policy: (parsed && parsed.policy) || null,
        hash: (parsed && parsed.hash) || null,
      };
    } catch { return { ...EMPTY }; }
  };

  // 正文哈希：以中文正式文本为准——用户看的是哪一语言，不影响条款本身有没有变。
  const policyHash = () => {
    const legal = root.POSA_LEGAL || {};
    const pack = legal['zh-CN'] || legal.en || {};
    const text = String(pack.privacy || '') + '\n' + String(pack.terms || '');
    let hash = 2166136261;
    for (let index = 0; index < text.length; index++) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16);
  };

  const agreed = () => {
    const state = read();
    return state.status === 'agreed' && state.policy === POLICY && state.hash === policyHash();
  };

  const write = status => {
    const value = { status, at: new Date().toISOString(), policy: POLICY, hash: policyHash() };
    try { root.localStorage && root.localStorage.setItem(STORAGE, JSON.stringify(value)); } catch { }
    return value;
  };

  root.POSA_AGREEMENT = {
    STORAGE, POLICY, read, agreed,
    agree: () => write('agreed'),
    decline: () => write('declined'),
    policyHash,
  };
})();
