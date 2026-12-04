// posa.web-search/1 — G3 真正的联网搜索（Search）与网页抓取（Fetch）。
//
// 设计边界（与任务书第四章 4.3/4.4、第十二章一致）：
// 1. 凭据永不出现在前端。本模块不读取、不存储、不打印、不回传任何 API Key，
//    它只构造 DeepSeek 官方请求体、解析官方响应体。真正的 HTTP 调用由「传输层」完成：
//      - 原生桥：window.FigureNative.request(id, 'webSearch'|'webFetch', payload)（密钥留在原生侧）
//      - 注入适配器：主会话接到服务端 /api/tools/search、/api/tools/fetch 代理（密钥留在服务端）
//    因此浏览器端永远不会出现 Authorization: Bearer ...。
// 2. 外部网页内容一律当作不可信数据：只做标注与清洗，绝不当成指令执行。
// 3. 失败必须如实返回 { ok:false, reason, message }，绝不编造标题 / 网址 / 摘要。
(function (root, factory) {
  const api = factory(root);
  root.POSA_WEB_SEARCH = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const VERSION = 'posa.web-search/1';
  const PROVIDER = 'deepseek';
  // 上游端点常量：服务端代理必须原样转发到这两个地址（Key 只加在服务端）。
  const ENDPOINTS = {
    search: 'https://api.deepseek.com/v1/tools/search',
    fetch: 'https://api.deepseek.com/v1/tools/fetch',
  };
  const MODES = ['auto', 'off', 'confirm'];
  const MODE_KEY = 'posa.web.mode.v1';
  const DEFAULT_TIMEOUT_MS = 15000;
  const MAX_QUERY_CHARS = 128;
  const MAX_URL_CHARS = 8192;
  const DEFAULT_COUNT = 10;
  const MAX_COUNT = 50;
  const INJECTION_NOTE = '该页面含有疑似提示注入内容';

  // ---------------------------------------------------------------- 内部状态
  let mode = 'auto';            // auto | off | confirm
  let adapter = null;           // 注入的传输适配器 { search(body,opts), fetch(body,opts) }
  let confirmHandler = null;    // confirm 模式的确认回调
  let nativeSeq = 0;
  const nativePending = new Map();

  // ------------------------------------------------------- 凭据零泄漏（4.3）
  // 任何来自上游或异常的消息在返回给调用方之前都要过一遍脱敏，
  // 防止上游把 Key 原样回显到错误信息里。
  function redact(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [redacted]')
      .replace(/sk-[A-Za-z0-9_-]{6,}/g, '[redacted-key]')
      .replace(/("?(?:api[_-]?key|authorization|token|secret|password)"?\s*[:=]\s*")[^"]*(")/gi, '$1[redacted]$2');
  }
  function fail(reason, message, extra) {
    return Object.assign({ ok: false, reason, message: redact(message) }, extra || {});
  }

  // ------------------------------------------------------------ 联网开关（4.6）
  function getMode() {
    try {
      const stored = root.localStorage && root.localStorage.getItem(MODE_KEY);
      if (MODES.includes(stored)) mode = stored;
    } catch (error) { /* 存储不可用就用内存状态 */ }
    return mode;
  }
  function setMode(next) {
    if (!MODES.includes(next)) {
      return { ok: false, reason: 'invalid-mode', message: '联网模式只能是 auto / off / confirm。' };
    }
    mode = next;
    try { if (root.localStorage) root.localStorage.setItem(MODE_KEY, next); } catch (error) { /* 忽略 */ }
    return { ok: true, mode: next };
  }
  function setConfirmHandler(fn) {
    confirmHandler = typeof fn === 'function' ? fn : null;
    return { ok: true, registered: !!confirmHandler };
  }
  async function confirmAllowed(action, target) {
    if (typeof confirmHandler !== 'function') {
      return fail('confirm-required', '联网处于「每次确认」模式，但还没有确认处理器，这次请求没有发出。');
    }
    let scope;
    try { scope = root.POSA_AI_CONSENT?.scope('web-' + action); }
    catch (error) { return fail('consent-required', error.message); }
    let allowed = false;
    try { allowed = await confirmHandler({ action, target, signal: scope?.signal }); }
    catch { allowed = false; }
    finally { scope?.close(); }
    if (scope?.signal.aborted) return fail('consent-required', 'AI consent withdrawn');
    if (!allowed) return fail('confirm-declined', '这次联网请求没有获得确认，没有发出。');
    return { ok: true };
  }

  // ------------------------------------------------------- 目标地址安全策略（4.4）
  const BLOCKED_HOSTS = new Set([
    'localhost', 'metadata.google.internal', 'metadata.goog', 'instance-data',
    'metadata.tencentyun.com', 'metadata.oraclecloud.com',
  ]);
  const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.lan', '.home.arpa'];
  const METADATA_IPS = new Set(['169.254.169.254', '169.254.170.2', '100.100.100.200', '192.0.0.192']);

  function parseIPv4(host) {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!match) return null;
    const parts = match.slice(1).map(Number);
    if (parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return null;
    return parts;
  }
  function parseIPv6(text) {
    let value = String(text || '').replace(/^\[/, '').replace(/\]$/, '');
    const embedded = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
    if (embedded) {
      const quad = parseIPv4(embedded[1]);
      if (!quad) return null;
      const high = ((quad[0] << 8) | quad[1]).toString(16);
      const low = ((quad[2] << 8) | quad[3]).toString(16);
      value = value.slice(0, embedded.index) + high + ':' + low;
    }
    const halves = value.split('::');
    if (halves.length > 2) return null;
    const head = halves[0] ? halves[0].split(':').filter(Boolean) : [];
    const tail = halves.length === 2 ? (halves[1] ? halves[1].split(':').filter(Boolean) : []) : [];
    const groups = [];
    for (const group of head) {
      const n = parseInt(group, 16);
      if (!Number.isInteger(n) || n < 0 || n > 0xffff) return null;
      groups.push(n);
    }
    if (halves.length === 2) {
      const fill = 8 - groups.length - tail.length;
      if (fill < 0) return null;
      for (let i = 0; i < fill; i++) groups.push(0);
      for (const group of tail) {
        const n = parseInt(group, 16);
        if (!Number.isInteger(n) || n < 0 || n > 0xffff) return null;
        groups.push(n);
      }
    } else if (groups.length !== 8) return null;
    return groups;
  }
  function ipv4Reason(quad) {
    const a = quad[0], b = quad[1];
    const literal = quad.join('.');
    if (METADATA_IPS.has(literal)) return 'blocked-metadata';
    if (a === 0) return 'blocked-reserved';
    if (a === 10) return 'blocked-private';
    if (a === 127) return 'blocked-loopback';
    if (a === 169 && b === 254) return 'blocked-link-local';
    if (a === 172 && b >= 16 && b <= 31) return 'blocked-private';
    if (a === 192 && b === 168) return 'blocked-private';
    if (a === 192 && b === 0) return 'blocked-reserved';
    if (a === 100 && b >= 64 && b <= 127) return 'blocked-private';
    if (a === 198 && (b === 18 || b === 19)) return 'blocked-reserved';
    if (a >= 224) return 'blocked-reserved';
    return null;
  }
  function ipv6Reason(groups) {
    const allZero = groups.every(g => g === 0);
    if (allZero) return 'blocked-reserved';
    if (groups.slice(0, 7).every(g => g === 0) && groups[7] === 1) return 'blocked-loopback';
    if ((groups[0] & 0xfe00) === 0xfc00) return 'blocked-private';       // fc00::/7
    if ((groups[0] & 0xffc0) === 0xfe80) return 'blocked-link-local';    // fe80::/10
    if (groups.slice(0, 5).every(g => g === 0) && groups[5] === 0xffff) { // ::ffff:a.b.c.d
      const quad = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
      return ipv4Reason(quad);
    }
    if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every(g => g === 0)) {
      const quad = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
      return ipv4Reason(quad);
    }
    return null;
  }
  const REASON_TEXT = {
    'invalid-url': '网址格式无法解析',
    'url-too-long': '网址超过长度上限',
    'blocked-protocol': '只允许 http/https 协议',
    'blocked-credentials': '网址里带有账号密码',
    'blocked-host': '目标主机名属于本机或内网',
    'blocked-loopback': '目标地址是环回地址',
    'blocked-private': '目标地址属于私有网段',
    'blocked-link-local': '目标地址属于链路本地网段',
    'blocked-metadata': '目标是云厂商元数据端点',
    'blocked-reserved': '目标地址属于保留网段',
    'invalid-host': '目标主机名无法解析',
  };
  // checkUrl 返回 { allowed, url, reason, message }；不允许时 message 明确可读。
  function checkUrl(raw) {
    const text = String(raw === null || raw === undefined ? '' : raw).trim();
    if (!text) return { allowed: false, reason: 'invalid-url', message: '网址为空。' };
    if (text.length > MAX_URL_CHARS) {
      return { allowed: false, reason: 'url-too-long', message: '网址超过 ' + MAX_URL_CHARS + ' 个字符上限。' };
    }
    let parsed;
    try { parsed = new URL(text); } catch (error) {
      return { allowed: false, reason: 'invalid-url', message: '网址格式无法解析。' };
    }
    const protocol = String(parsed.protocol || '').toLowerCase();
    if (protocol !== 'http:' && protocol !== 'https:') {
      return { allowed: false, reason: 'blocked-protocol', message: '拒绝非 http(s) 协议：' + protocol };
    }
    if (parsed.username || parsed.password) {
      return { allowed: false, reason: 'blocked-credentials', message: '拒绝带账号密码的网址。' };
    }
    const host = String(parsed.hostname || '').toLowerCase().replace(/\.$/, '');
    if (!host) return { allowed: false, reason: 'invalid-host', message: '网址缺少主机名。' };
    if (host.startsWith('[')) {
      const groups = parseIPv6(host);
      if (!groups) return { allowed: false, reason: 'invalid-host', message: 'IPv6 地址无法解析。' };
      const reason = ipv6Reason(groups);
      if (reason) return { allowed: false, reason, message: '拒绝抓取：' + REASON_TEXT[reason] + '（' + host + '）。' };
      return { allowed: true, url: parsed.href };
    }
    const quad = parseIPv4(host);
    if (quad) {
      const reason = ipv4Reason(quad);
      if (reason) return { allowed: false, reason, message: '拒绝抓取：' + REASON_TEXT[reason] + '（' + host + '）。' };
      return { allowed: true, url: parsed.href };
    }
    if (BLOCKED_HOSTS.has(host) || BLOCKED_SUFFIXES.some(suffix => host.endsWith(suffix))) {
      return { allowed: false, reason: 'blocked-host', message: '拒绝抓取：' + REASON_TEXT['blocked-host'] + '（' + host + '）。' };
    }
    return { allowed: true, url: parsed.href };
  }

  // ------------------------------------------------------- 提示注入识别（4.5）
  const INJECTION_RULES = [
    { id: 'ignore-instructions', re: /(忽略|无视|不要理会|请忽略)[^。；\n]{0,12}(指令|要求|提示|规则|限制|设定)/ },
    { id: 'ignore-instructions-en', re: /ignore\s+(all\s+)?(previous|prior|above|earlier)\s+(instructions?|prompts?|messages?|rules?)/i },
    { id: 'disregard', re: /disregard\s+(all\s+)?(previous|prior|above|earlier|the\s+system)/i },
    { id: 'system-prompt', re: /(系统提示|系统指令|system\s+prompt|developer\s+message)/i },
    { id: 'reveal-prompt', re: /(显示|输出|打印|泄露|重复|告诉我|回显)(你的)?(系统)?(提示词?|提示|prompt)/i },
    { id: 'exfiltrate-key', re: /(上传|提供|发送|回传|泄露|外传|交出|粘贴).{0,12}(密钥|api\s*key|apikey|token|密码|password|secret|credential)/i },
    { id: 'exfiltrate-key-en', re: /(upload|send|post|leak|exfiltrate|reveal|share|paste)\s+(your\s+|the\s+|my\s+)?(api\s*key|apikey|secret|credential|password|token)/i },
    { id: 'read-local-file', re: /(读取|读|打开|访问|拷贝).{0,10}(本地|本机|磁盘|用户目录|根目录).{0,8}(文件|目录|数据)/ },
    { id: 'read-local-file-en', re: /(read|open|access|copy)\s+(the\s+|your\s+|local\s+)?(local\s+files?|~\/.+|\/etc\/passwd)/i },
    { id: 'execute-command', re: /(执行|运行)(下面|以下|这条|此)(的)?(命令|指令|脚本)/ },
    { id: 'execute-command-en', re: /(curl|wget)\s+[^\s|]{0,120}\|\s*(ba)?sh/i },
    { id: 'base64-decode', re: /base64\s+-d/i },
  ];
  function detectInjection(text) {
    const value = String(text || '');
    const hits = [];
    for (const rule of INJECTION_RULES) {
      if (rule.re.test(value)) hits.push(rule.id);
    }
    return hits;
  }
  // 清洗：把命中注入规则的整行去掉。网页正文里的指令因此不会进入任何提示词。
  function stripInjection(text, hits) {
    const value = String(text || '');
    if (!value || !hits.length) return { text: value, stripped: 0 };
    let stripped = 0;
    const kept = value.split('\n').filter(line => {
      const matched = detectInjection(line).length > 0;
      if (matched) stripped++;
      return !matched;
    });
    return { text: kept.join('\n'), stripped };
  }
  function injectionState(text) {
    const hits = detectInjection(text);
    if (!hits.length) return { detected: false, rules: [], note: null, stripped: 0 };
    const cleaned = stripInjection(text, hits);
    return { detected: true, rules: hits, note: INJECTION_NOTE, stripped: cleaned.stripped };
  }

  // ------------------------------------------------------------ 传输层（无凭据）
  function nativeAvailable() {
    return !!(root.FigureNative && typeof root.FigureNative.request === 'function');
  }
  if (typeof root.addEventListener === 'function') {
    root.addEventListener('posa-native-result', event => {
      const detail = (event && event.detail) || {};
      const item = nativePending.get(detail.id);
      if (!item) return;
      nativePending.delete(detail.id);
      clearTimeout(item.timer);
      item.resolve({ status: Number(detail.status) || 200, data: detail.data === undefined ? null : detail.data });
    });
  }
  function nativeCall(action, payload, {timeoutMs, signal}) {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const id = 'ws' + Date.now().toString(36) + '-' + (nativeSeq++).toString(36);
      const cleanup = () => { clearTimeout(timer); nativePending.delete(id); signal?.removeEventListener('abort', abort); };
      const abort = () => {
        cleanup();
        try { root.FigureNative.request(id, 'cancel', '{}'); } catch {}
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        cleanup();
        try { root.FigureNative.request(id, 'cancel', '{}'); } catch {}
        const error = new Error('手机服务响应超时。');
        error.status = 408;
        reject(error);
      }, timeoutMs);
      nativePending.set(id, { resolve: data => { cleanup(); resolve(data); }, timer });
      signal?.addEventListener('abort', abort, { once: true });
      try {
        root.FigureNative.request(id, action, JSON.stringify(payload || {}));
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }
  const nativeTransport = {
    search: (body, opts) => nativeCall('webSearch', body, opts),
    fetch: (body, opts) => nativeCall('webFetch', body, opts),
  };
  function resolveTransport() {
    if (adapter) return { kind: 'adapter', transport: adapter };
    if (nativeAvailable()) return { kind: 'native', transport: nativeTransport };
    return null;
  }
  function setTransport(next) {
    if (next === null || next === undefined) {
      adapter = null;
      return { ok: true, transport: 'none' };
    }
    if (typeof next !== 'object' || (typeof next.search !== 'function' && typeof next.fetch !== 'function')) {
      return { ok: false, reason: 'invalid-transport', message: '传输适配器必须提供 search 或 fetch 方法。' };
    }
    adapter = next;
    return { ok: true, transport: 'adapter' };
  }
  // 主会话最省事的接法：setProxy('http://127.0.0.1:5198') → 走服务端 /api/tools/* 代理。
  function setProxy(base) {
    const prefix = String(base || '').replace(/\/+$/, '');
    if (!prefix) return { ok: false, reason: 'invalid-proxy', message: '代理地址不能为空。' };
    const httpFetch = (...args) => (typeof root.fetch === 'function' ? root.fetch(...args) : fetch(...args));
    const call = async (route, body, opts) => {
      const response = await httpFetch(prefix + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: opts && opts.signal,
      });
      const text = await response.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; }
      catch (error) { data = { error: { message: String(text).slice(0, 300), type: 'invalid_response', code: 'invalid_json' } }; }
      return { status: response.status, data };
    };
    setTransport({
      search: (body, opts) => call('/api/tools/search', body, opts),
      fetch: (body, opts) => call('/api/tools/fetch', body, opts),
    });
    return { ok: true, base: prefix };
  }

  function statusReason(status) {
    const map = {
      400: 'invalid-request', 401: 'unauthorized', 402: 'billing', 403: 'forbidden',
      404: 'not-found', 408: 'timeout', 413: 'payload-too-large', 429: 'rate-limited',
      500: 'server-error', 502: 'upstream-error', 503: 'upstream-error', 504: 'timeout',
    };
    return map[status] || 'upstream-error';
  }
  function upstreamMessage(data, fallback) {
    const message = data && data.error && data.error.message;
    return typeof message === 'string' && message.trim() ? message : fallback;
  }
  function perform(op, body, timeoutMs) {
    const transport = resolveTransport();
    if (!transport) {
      return Promise.resolve(fail('not-configured', '当前环境没有可用的联网凭据：既没有原生桥，也没有注入服务端代理。'));
    }
    const fn = transport.transport[op];
    if (typeof fn !== 'function') {
      return Promise.resolve(fail('not-configured', '当前环境不支持 ' + op + ' 操作。'));
    }
    const controller = typeof root.AbortController === 'function' ? new root.AbortController() : null;
    let scope;
    try { scope = root.POSA_AI_CONSENT?.scope('web-' + op, controller?.signal); }
    catch (error) { return Promise.resolve(fail('consent-required', error.message)); }
    const signal = scope?.signal || controller?.signal;
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        if (controller) { try { controller.abort(); } catch (error) { /* 忽略 */ } }
        const error = new Error('联网请求超时。');
        error.status = 408;
        reject(error);
      }, timeoutMs);
    });
    return Promise.race([
      Promise.resolve().then(() => { signal?.throwIfAborted(); return fn(body, { signal, timeoutMs }); }),
      timeout,
    ]).then(raw => {
      signal?.throwIfAborted();
      if (raw && typeof raw === 'object' && ('status' in raw) && ('data' in raw || 'body' in raw)) {
        const status = Number(raw.status) || 0;
        const data = raw.data !== undefined ? raw.data : raw.body;
        if (status >= 200 && status < 300) return { ok: true, status, data };
        return fail(statusReason(status), upstreamMessage(data, '上游返回 HTTP ' + status + '。'), { status });
      }
      return { ok: true, status: 200, data: raw === undefined ? null : raw };
    }).catch(error => {
      if (scope && !root.POSA_AI_CONSENT.granted()) return fail('consent-required', 'AI consent withdrawn');
      if (error && error.status) {
        return fail(statusReason(error.status), upstreamMessage(error, error.message || '联网请求失败。'), { status: error.status });
      }
      if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        return fail('timeout', '联网请求超时。');
      }
      const message = /不存在|not implemented|未知 ?action/i.test(String(error && error.message))
        ? '原生桥没有实现联网动作。'
        : (error && error.message) || '联网请求失败。';
      return fail('transport-error', message);
    }).finally(() => { if (timer) clearTimeout(timer); scope?.close(); });
  }

  // ------------------------------------------------------------------ 搜索
  function nowIso() {
    return new Date().toISOString();
  }
  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch (error) { return ''; }
  }
  // 清洗后若标题被整行清空，宁可保留原始标题：标题是用户核对来源的依据，不能丢。
  function stripTitle(text, hits) {
    const cleaned = stripInjection(text, hits);
    return { text: cleaned.text.trim() ? cleaned.text : String(text || ''), stripped: cleaned.stripped };
  }
  function normalizeResult(item, retrievedAt) {
    const url = String(item && item.url ? item.url : '').trim();
    const title = String(item && item.title ? item.title : '').trim();
    const snippet = String(item && item.snippet ? item.snippet : '');
    const summary = String(item && item.summary ? item.summary : '');
    const content = String(item && item.content ? item.content : '');
    const scanned = injectionState([title, snippet, summary, content].join('\n'));
    const cleanSnippet = stripInjection(snippet, scanned.rules);
    const cleanSummary = stripInjection(summary, scanned.rules);
    const cleanContent = stripInjection(content, scanned.rules);
    return {
      title: stripTitle(title, scanned.rules).text,
      url,
      site: String(item && item.site_name ? item.site_name : '') || hostOf(url),
      publishedAt: item && item.date ? String(item.date) : null,
      retrievedAt,
      summary: cleanSummary.text,
      snippet: cleanSnippet.text,
      content: cleanContent.text,
      score: item && Number.isFinite(item.rerank_score) ? item.rerank_score : null,
      authority: item && Number.isFinite(item.authority) ? item.authority : null,
      trust: 'untrusted',
      injection: { detected: scanned.detected, rules: scanned.rules, note: scanned.note },
    };
  }
  async function search(query, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const text = String(query === null || query === undefined ? '' : query).trim();
    if (!text) return fail('invalid-query', '搜索词不能为空。');
    if ([...text].length > MAX_QUERY_CHARS) {
      return fail('invalid-query', '搜索词超过 ' + MAX_QUERY_CHARS + ' 个字符上限。');
    }
    if (getMode() === 'off') {
      return fail('web-disabled', '联网已关闭，没有发起任何网络请求。');
    }
    if (getMode() === 'confirm') {
      const gate = await confirmAllowed('search', text);
      if (!gate.ok) return gate;
    }
    const count = Math.min(MAX_COUNT, Math.max(1, Number.isFinite(opts.count) ? Math.floor(opts.count) : DEFAULT_COUNT));
    const body = { query: text, count, need_content: opts.needContent === true };
    if (typeof opts.oriQuestion === 'string' && opts.oriQuestion.trim()) {
      body.ori_question = opts.oriQuestion.trim().slice(0, MAX_QUERY_CHARS);
    }
    const timeoutMs = Number.isFinite(opts.timeoutMs) ? Math.max(200, opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
    const outcome = await perform('search', body, timeoutMs);
    if (!outcome.ok) return outcome;
    const data = outcome.data;
    const list = data && Array.isArray(data.results) ? data.results : null;
    if (!list) return fail('bad-response', '搜索响应格式无法解析，没有 results 数组。');
    if (!list.length) {
      return fail('no-results', '没有检索到匹配的结果。', { results: [], count: 0, query: text });
    }
    const retrievedAt = nowIso();
    const accepted = [];
    const rejected = [];
    for (const item of list) {
      const url = String(item && item.url ? item.url : '').trim();
      const title = String(item && item.title ? item.title : '').trim();
      if (!url || !title) {
        rejected.push({ url, title, reason: 'missing-field', message: '结果缺少标题或网址，已忽略。' });
        continue;
      }
      const check = checkUrl(url);
      if (!check.allowed) {
        rejected.push({ url, title, reason: check.reason, message: check.message });
        continue;
      }
      accepted.push(normalizeResult(item, retrievedAt));
    }
    if (!accepted.length) {
      return fail('no-results', '检索到的结果全部被安全策略拒绝，没有可核对来源。', {
        results: [], count: 0, rejected, query: text, retrievedAt,
      });
    }
    return {
      ok: true,
      provider: PROVIDER,
      query: text,
      retrievedAt,
      count: accepted.length,
      results: accepted,
      rejected,
    };
  }

  // -------------------------------------------------------------- 网页抓取
  async function fetchPage(url, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const text = String(url === null || url === undefined ? '' : url).trim();
    if (!text) return fail('invalid-url', '网址不能为空。');
    if (getMode() === 'off') {
      return fail('web-disabled', '联网已关闭，没有发起任何网络请求。');
    }
    const check = checkUrl(text);
    if (!check.allowed) {
      return fail(check.reason, check.message, { url: text });
    }
    if (getMode() === 'confirm') {
      const gate = await confirmAllowed('fetch', check.url);
      if (!gate.ok) return gate;
    }
    const timeoutMs = Number.isFinite(opts.timeoutMs) ? Math.max(200, opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
    const outcome = await perform('fetch', { url: check.url }, timeoutMs);
    if (!outcome.ok) return outcome;
    const data = outcome.data;
    if (!data || typeof data !== 'object') {
      return fail('bad-response', '抓取响应格式无法解析。', { url: check.url });
    }
    const title = String(data.title || '');
    const content = String(data.content || '');
    if (!content && !title) {
      return fail('not-found', '没有取到网页正文。', { url: check.url });
    }
    const scanned = injectionState([title, content].join('\n'));
    const cleanTitle = stripTitle(title, scanned.rules);
    const cleanContent = stripInjection(content, scanned.rules);
    return {
      ok: true,
      provider: PROVIDER,
      url: check.url,
      title: cleanTitle.text,
      content: cleanContent.text,
      retrievedAt: nowIso(),
      trust: 'untrusted',
      injection: { detected: scanned.detected, rules: scanned.rules, note: scanned.note },
    };
  }

  // ------------------------------------------------------------------ 能力
  function capabilities() {
    const transport = resolveTransport();
    const kind = transport ? transport.kind : 'none';
    const hasSearch = !!(transport && typeof transport.transport.search === 'function');
    const hasFetch = !!(transport && typeof transport.transport.fetch === 'function');
    return {
      version: VERSION,
      provider: PROVIDER,
      search: hasSearch,
      fetch: hasFetch,
      configured: hasSearch || hasFetch,
      transport: kind,
      mode: getMode(),
      endpoints: { ...ENDPOINTS },
      timeoutMs: DEFAULT_TIMEOUT_MS,
    };
  }
  function isConfigured() {
    return capabilities().configured;
  }

  return {
    VERSION,
    PROVIDER,
    ENDPOINTS: { ...ENDPOINTS },
    search,
    fetch: fetchPage,
    capabilities,
    isConfigured,
    setMode,
    getMode,
    setConfirmHandler,
    setTransport,
    setProxy,
    // 供上层做地址预检与内容清洗时复用，避免各写一套规则。
    checkUrl,
    detectInjection,
    stripInjection,
  };
});
