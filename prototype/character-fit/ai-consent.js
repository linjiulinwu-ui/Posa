/* AI 同意闸门：把用户内容送出设备之前，必须先有用户明确同意。
 *
 * 为什么单独一个模块：出网口有好几个（/api/pose、/api/completion、联网搜索/抓取），
 * 闸门必须放在**所有出网口共用的位置**，否则漏一个就等于没做。
 * 这里只管「有没有同意」与「同意状态存在哪」；同意前的那段告知由界面负责。
 *
 * 状态存在本机 localStorage，不上传、不同步、清缓存即失效。
 */
(() => {
  const root = globalThis;
  const STORAGE = 'posa.ai.consent.v1';
  const VERSION = 3;
  const UNKNOWN = { status: 'unknown', at: null, version: VERSION, provider: null };
  let traffic = new AbortController();
  let volatileState = null;
  function abortTraffic() {
    traffic.abort(new DOMException('AI consent withdrawn', 'AbortError'));
    traffic = new AbortController();
  }

  function read() {
    if (volatileState) return { ...volatileState };
    try {
      const raw = root.localStorage?.getItem(STORAGE);
      if (!raw) return { ...UNKNOWN };
      const parsed = JSON.parse(raw);
      const provider = typeof parsed?.provider === 'string' && parsed.provider ? parsed.provider : null;
      const status = parsed && parsed.status === 'granted' && provider ? 'granted'
        : parsed && parsed.status === 'declined' ? 'declined' : 'unknown';
      // 版本变了（政策更新）就当没同意过：必须重新征得同意。
      if (Number(parsed.version) !== VERSION) return { ...UNKNOWN };
      return { status, at: parsed.at || null, version: VERSION, provider };
    } catch { return { ...UNKNOWN }; }
  }

  function write(status, provider = null) {
    if (status === 'granted' && root.POSA_LOCAL_DATA?.locked()) return read();
    const value = { status, at: new Date().toISOString(), version: VERSION, provider };
    if (status !== 'granted' || read().provider !== provider) abortTraffic();
    try { root.localStorage.setItem(STORAGE, JSON.stringify(value)); volatileState = null; }
    catch { volatileState = status === 'granted' ? null : value; }
    return value;
  }

  const granted = provider => {
    const state = read();
    return !root.POSA_LOCAL_DATA?.locked() && state.status === 'granted'
      && (provider === undefined || state.provider === provider);
  };
  const grant = (provider = 'deepseek') => write('granted', provider);
  const decline = () => write('declined');
  // 撤回：回到「不同意」状态，之后的出网请求再次被拦下，直到用户重新同意。
  const withdraw = () => write('declined');

  /** 出网前的唯一入口：没有同意就抛错，错误对象带 posaConsentRequired 标记。 */
  function check(purpose, provider) {
    if (granted(provider)) return { allowed: true };
    const error = new Error('需要你的同意才会把内容发给 AI。');
    error.posaConsentRequired = true;
    error.purpose = String(purpose || 'ai');
    throw error;
  }

  function scope(purpose, signal, provider) {
    check(purpose, provider);
    const consent = traffic.signal;
    const controller = new AbortController();
    const abort = event => controller.abort(event.target.reason);
    const signals = [consent, signal].filter(Boolean);
    for (const source of signals) {
      if (source.aborted) controller.abort(source.reason);
      else source.addEventListener('abort', abort, { once: true });
    }
    return { signal: controller.signal, close: () => signals.forEach(source => source.removeEventListener('abort', abort)) };
  }

  root.addEventListener?.('storage', event => {
    if (event.key === STORAGE || event.key === null) abortTraffic();
  });
  root.POSA_AI_CONSENT = { STORAGE, VERSION, read, write, granted, grant, decline, withdraw, check, scope };
})();
