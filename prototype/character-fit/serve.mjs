import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import './pose-contract.js';
import './agent-policy.js';
import './retrieve-poses.js';
import './ai-protocol.js';
import './api-contract.js';
import { readReport, reportEndpoint } from './ai-report-receiver.mjs';

// ---- Key 长期保存 -----------------------------------------------------------
// 以前 Key 只在服务端内存里 → 服务一重启就要重填（2026-11-11 一轮调试里连踩两次）。
// 现在落到**用户私有目录**，浏览器永远拿不到明文：
//   - 桌面：~/.posa/agent-keys.json（权限 0600）
//   - Android：应用私有 SharedPreferences（见 MainActivity.java）
// 仍然是「自带 Key」模式：Key 不进浏览器 localStorage、不进 APK、不随产物分发。
const KEY_FILE = process.env.POSA_KEY_FILE || path.join(os.homedir(), '.posa', 'agent-keys.json');
// 2.83：Key 文件里只存密文（AES-256-GCM，格式 enc1:<iv>:<tag>:<密文>）。
// 主密钥单独放在 agent-keys.master；Windows 上主密钥再用 DPAPI（当前用户）保护，
// 换一台电脑或换一个 Windows 账户都解不开。其他系统退回 0600 权限的独立文件。
const MASTER_FILE = KEY_FILE.replace(/\.json$/i, '') + '.master';
// 主密钥解包失败**必须可诊断**（F0）：
// 以前这里把任何失败都吞成 null → masterKey() 返回 null → openValue() 返回 undefined
// → /api/status 的 configured 变 false → 页面整场停在本地姿势模式，用户只看到「应用变哑了」。
// 现在：失败有原因、瞬时失败会重试、状态接口会如实报出来，而不是伪装成「你没配 Key」。
let dpapiLastError = '';
function dpapi(mode, b64, attempt = 0) {
  if (process.platform !== 'win32') { dpapiLastError = '当前系统不支持 DPAPI'; return null; }
  const script = 'Add-Type -AssemblyName System.Security;[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::' +
    (mode === 'protect' ? 'Protect' : 'Unprotect') + '([Convert]::FromBase64String($env:POSA_DPAPI_IN),$null,\'CurrentUser\'))';
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { env: { ...process.env, POSA_DPAPI_IN: b64 }, encoding: 'utf8', timeout: attempt === 0 ? 15000 : 30000,
        windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const value = out.trim();
    if (!value) throw new Error('PowerShell 没有返回结果');
    return value;
  } catch (error) {
    dpapiLastError = error?.code === 'ETIMEDOUT' ? 'Windows 凭据保护服务响应超时'
      : 'Windows 凭据保护服务无法完成操作，请确认使用原 Windows 账户';
    // 机器忙、进程起不来这类是**瞬时**失败：重试两次，别让一次抖动废掉整场会话。
    if (attempt < 2) {
      try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300 * (attempt + 1)); } catch { }
      return dpapi(mode, b64, attempt + 1);
    }
    return null;
  }
}
let masterKeyCache = null;
let masterKeyError = '';        // 主密钥为什么解不开（空 = 没出过问题）
function masterKey(create) {
  if (masterKeyCache) return masterKeyCache;
  masterKeyError = '';
  try {
    const text = fsSync.readFileSync(MASTER_FILE, 'utf8').trim();
    if (text.startsWith('dpapi:')) {
      const raw = dpapi('unprotect', text.slice(6));
      if (raw) masterKeyCache = Buffer.from(raw, 'base64');
      else masterKeyError = '主密钥解密失败（DPAPI）：' + (dpapiLastError || '未知原因');
    } else if (text.startsWith('raw:')) masterKeyCache = Buffer.from(text.slice(4), 'base64');
    else masterKeyError = '主密钥文件格式无法识别';
  } catch (error) {
    // 文件不存在 = 还没配过 Key（正常状态）；其它错误必须记下来，不能当成「没配 Key」。
    if (!(error && error.code === 'ENOENT')) masterKeyError = '无法读取本机主密钥文件，请检查访问权限';
  }
  if (masterKeyCache || !create) return masterKeyCache;
  const fresh = crypto.randomBytes(32);
  const canDpapi = process.platform === 'win32';
  let wrapped = canDpapi ? dpapi('protect', fresh.toString('base64')) : null;
  // DPAPI 不可用时**不要**偷偷降级成明文主密钥：那会把保护强度永久降下来。
  if (canDpapi && !wrapped) { masterKeyError = '主密钥加密失败（DPAPI）：' + (dpapiLastError || '未知原因'); return null; }
  // DPAPI 包装后立刻解一次核对；解不回来就报错，绝不写一个之后打不开的主密钥。
  if (wrapped && dpapi('unprotect', wrapped) !== fresh.toString('base64')) { masterKeyError = '主密钥自检失败'; return null; }
  fsSync.mkdirSync(path.dirname(MASTER_FILE), { recursive: true });
  try {
    // 'wx'：已存在就失败。多个服务进程同时启动时只有一个能创建主密钥，其余读它的。
    fsSync.writeFileSync(MASTER_FILE, wrapped ? 'dpapi:' + wrapped : 'raw:' + fresh.toString('base64'), { mode: 0o600, flag: 'wx' });
    try { fsSync.chmodSync(MASTER_FILE, 0o600); } catch { /* Windows 上忽略 */ }
    return (masterKeyCache = fresh);
  } catch {
    return masterKey(false);
  }
}
function sealValue(plain) {
  const key = masterKey(true);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return 'enc1:' + [iv, cipher.getAuthTag(), data].map(b => b.toString('base64')).join(':');
}
let keyDecryptError = '';        // 这次为什么读不出 Key
let keyFilePresent = false;      // Key 文件本身在不在
function openValue(stored) {
  if (typeof stored !== 'string' || !stored.startsWith('enc1:')) return stored;   // 旧明文
  const key = masterKey(false);
  if (!key) { keyDecryptError = masterKeyError || '主密钥不可用'; return undefined; }
  try {
    const [iv, tag, data] = stored.slice(5).split(':').map(part => Buffer.from(part, 'base64'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch { keyDecryptError = '密文解密失败（密钥文件可能已损坏）'; return undefined; }
}
let persistedHadPlaintext = false;
function readPersistedKeys() {
  try {
    const parsed = JSON.parse(fsSync.readFileSync(KEY_FILE, 'utf8'));
    keyFilePresent = true;
    persistedHadPlaintext = Object.entries(parsed).some(([name, value]) => name !== '_provider' && typeof value === 'string' && value && !value.startsWith('enc1:'));
    return Object.fromEntries(Object.keys(globalThis.POSA_API.providers).concat('_provider').map(name =>
      [name, name === '_provider' ? parsed[name] : openValue(parsed[name])]));
  } catch { return {}; }
}
function persistKeys(keys) {
  try {
    const sealed = Object.fromEntries(Object.entries(keys).filter(([, value]) => value != null && value !== '')
      .map(([name, value]) => [name, name === '_provider' ? value : sealValue(value)]));
    // 写盘前逐个解密核对：任何一个解不回原值就不写，保留原文件，避免把用户的 Key 弄丢。
    for (const [name, value] of Object.entries(sealed)) if (name !== '_provider' && openValue(value) !== keys[name]) return false;
    fsSync.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
    // 原子写：先写临时文件再 rename。多个服务进程并发写 Key 文件时，
    // 以前会写出半截 JSON（然后永远解不开）——这是 F0 的一部分。
    const tmp = KEY_FILE + '.tmp-' + process.pid + '-' + Date.now();
    fsSync.writeFileSync(tmp, JSON.stringify(sealed, null, 2), { mode: 0o600 });
    try { fsSync.chmodSync(tmp, 0o600); } catch { /* Windows 上忽略 */ }
    fsSync.renameSync(tmp, KEY_FILE);
    try { fsSync.chmodSync(KEY_FILE, 0o600); } catch { /* Windows 上忽略 */ }
    return true;
  } catch { return false; }
}
const fields = globalThis.POSA_POSE_FIELDS;
const P = globalThis.POSA_AI_PROTOCOL;

// 联网搜索/抓取的上游端点（Key 只在服务端拼接，绝不进入浏览器）。
const WEB_ENDPOINTS = {
  search: 'https://api.deepseek.com/v1/tools/search',
  fetch: 'https://api.deepseek.com/v1/tools/fetch',
};

// 服务端独立的地址校验：页面里的校验挡不住 SSRF 与 DNS 重绑定，
// 所以代理这一层必须自己再拒一次本机、内网与云元数据端点。
function assertPublicUrl(raw) {
  let url;
  try { url = new URL(String(raw || '').trim()); } catch { throw Error('网址无效'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw Error('只允许 http 与 https');
  if (url.username || url.password) throw Error('网址不允许携带凭据');
  const host = url.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
  if (!host) throw Error('网址无效');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw Error('不允许访问本机与内网地址');
  }
  if (host === '::1' || host === '0:0:0:0:0:0:0:1' || /^127\./.test(host)) throw Error('不允许访问回环地址');
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
    throw Error('不允许访问内网地址');
  }
  if (/^169\.254\./.test(host) || host === 'metadata.google.internal' || host === 'metadata.goog' || host === 'metadata') {
    throw Error('不允许访问云元数据地址');
  }
  if (/^fe80:/i.test(host) || /^(fc|fd)[0-9a-f]{2}:/i.test(host)) throw Error('不允许访问链路本地地址');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const parts = host.split('.').map(Number);
    if (parts[0] === 0 || parts[0] >= 224) throw Error('不允许访问保留地址');
  }
  return url;
}
const library = JSON.parse(await fs.readFile(new URL('./pose-library.json',import.meta.url),'utf8'));
const characterProfile = JSON.parse(await fs.readFile(new URL('./character-profile.json',import.meta.url),'utf8'));
async function readInput(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 532000) return null;
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return null; }
  if (size > 132000 && !data?.attachment) return null;
  try { globalThis.POSA_API.referenceImage(data?.attachment); } catch { return null; }
  if (typeof data?.text !== 'string' || !data.text.trim() || data.text.length > 400) return null;
  const current = Object.fromEntries(Object.entries(data.current || {}).filter(([k,v]) =>
    Object.hasOwn(fields,k) && Number.isFinite(v)));
  const history = globalThis.POSA_API.conversationHistory(data.history);
  const reference=data.reference&&typeof data.reference==='object'?{candidateId:String(data.reference.candidateId||'').slice(0,20),title:String(data.reference.title||'').slice(0,200),projectionError:Number.isFinite(data.reference.projectionError)?data.reference.projectionError:null,estimatedDepth:true,requiresHumanReview:true}:null;
  const execution=data.execution&&typeof data.execution==='object'?{status:String(data.execution.status||'').slice(0,40),check:String(data.execution.check||'').slice(0,40),targets:Array.isArray(data.execution.targets)?data.execution.targets.slice(0,2).map(t=>({side:String(t?.side||'').slice(0,10),anchor:String(t?.anchor||'').slice(0,30),normalizedDistance:Number.isFinite(t?.normalizedDistance)?t.normalizedDistance:null,tolerance:Number.isFinite(t?.tolerance)?t.tolerance:null})):[]}:null;
  const retrieval={seenIds:Array.isArray(data.retrieval?.seenIds)?data.retrieval.seenIds.filter(x=>/^P\d{3,6}$/.test(x)).slice(-120):[],seenClips:Array.isArray(data.retrieval?.seenClips)?data.retrieval.seenClips.map(x=>String(x).slice(0,120)).slice(-40):[],turn:Number.isFinite(data.retrieval?.turn)?data.retrieval.turn:0};
  const editing=data.editing&&['left','right'].includes(data.editing.side)?{side:data.editing.side,kind:data.editing.kind==='leg'?'leg':'arm'}:null;
  const spatial=Number.isFinite(data.spatial?.camera?.azDegrees)?{camera:{azDegrees:data.spatial.camera.azDegrees}}:null;
  const conversation=data.conversation&&typeof data.conversation==='object'?(JSON.stringify(data.conversation).length<=20000?data.conversation:null):null;
  return { request:data.text, conversation, current, expression:data.expression&&typeof data.expression.id==='string'?{id:data.expression.id.slice(0,40),source:String(data.expression.source||'').slice(0,40)}:null, spatial, history,reference,execution,retrieval,editing,attachment:data.attachment };
}

export function createPoseServer({ key=process.env.OPENAI_API_KEY,
  model=process.env.OPENAI_MODEL, upstream=fetch,
  aiReportUrl=process.env.POSA_REPORT_ENDPOINT, reportUpstream=fetch }={}) {
  const reportUrl = reportEndpoint(aiReportUrl);
  const { version } = JSON.parse(fsSync.readFileSync(new URL('./version.json', import.meta.url), 'utf8'));
  const releasePage = 'posa-' + version + '.html';
  const pageFile = process.env.POSA_PAGE || (fsSync.existsSync(path.join(import.meta.dirname, releasePage))
    ? releasePage : 'posa-character-fit.html');
  const html = path.join(import.meta.dirname,pageFile);
  const persisted=readPersistedKeys();
  let provider = key ? 'openai' : (Object.hasOwn(P.providers,persisted._provider||'')?persisted._provider:'deepseek');
  // 探针模型：默认用协议层兜底，探针时再用 /models 真实清单挑一个（见下面的 lazy 解析）。
  let probeModel = P.providerOf(provider).defaultModel;
  const resolveProbeModel = async (selected, credential, signal) => {
    try {
      const listed = await upstream(P.providerOf(selected).modelsUrl, { headers: { Authorization: 'Bearer ' + credential }, signal });
      if (!listed.ok) return probeModel;
      const payload = await listed.json();
      const merged = P.mergeCatalog(selected, P.normalizeModelList(selected, payload));
      const picked = merged.find(m => m && m.vision !== false) || merged[0];
      return (picked && picked.id) ? picked.id : probeModel;
    } catch (e) { return probeModel; }
  };
  const keys = {...persisted,openai:key||persisted.openai,deepseek:process.env.DEEPSEEK_API_KEY||persisted.deepseek};
  // 启动时解不开主密钥（瞬时失败）不该废掉整场会话：出网前再试一次（F0 自愈）。
  // keys 是本函数内的局部变量，所以自愈函数也必须待在这里。
  const refreshKeys = () => {
    if (keys[provider]) return keys;
    if (!keyFilePresent) return keys;
    keyDecryptError = '';
    const reloaded = readPersistedKeys();
    for (const name of Object.keys(reloaded)) if (reloaded[name] !== undefined) keys[name] = reloaded[name];
    return keys;
  };
  // 2.0.3：启动时**不再把内存里的 Key 写回文件**。
  // 以前这里无条件 persistKeys(keys) —— 任何带着 DEEPSEEK_API_KEY 环境变量启动的服务
  // （比如跑 mock 上游的 ai-e2e.mjs，它带的是假 Key）都会把**用户文件里的真 Key 覆盖掉**。
  // 实测事故：跑完一次 ai-e2e 后，~/.posa/agent-keys.json 里的用户 Key 被假 Key 顶掉，
  // 服务重启后模型调用直接 401，而用户界面只看到一句英文报错。
  // 现在：**启动只读不写**；写盘只发生在用户自己在设置里保存 Key 的时候（POST /api/settings）。
  const keyPersisted = Object.entries(persisted).some(([name, value]) => name !== '_provider' && !!value);
  // 旧版本留下的明文 Key：只把**文件里原有的**值加密写回（不写环境变量里的 Key，避免 2.0.3 记录的覆盖事故）。
  if (persistedHadPlaintext) {
  // 先重新读一次确认**现在还是明文**再写：多个服务进程并发启动时，
  // 以前会互相覆盖（一个写完密文，另一个又把旧的明文盖回去）。
  try {
    const again = JSON.parse(fsSync.readFileSync(KEY_FILE, 'utf8'));
    const stillPlain = Object.entries(again).some(([name, value]) => name !== '_provider' && typeof value === 'string' && value && !value.startsWith('enc1:'));
    if (stillPlain) persistKeys(again);
  } catch { }
}
  // Key 有效性最近一次探测结果（'unknown' | 'valid' | 'invalid' | 'no-balance' | 'error'）。
  let keyState = 'unknown';
  let keyStateAt = 0;
  // 模型发现结果缓存 10 分钟（失败只缓存 1 分钟），避免每次开设置都打一次上游。
  const modelCache = new Map();
  return http.createServer(async (req,res) => {
    const client = new AbortController();
    res.once('close', () => { if (!res.writableEnded) client.abort(); });
    const requestSignal = ms => AbortSignal.any([client.signal, AbortSignal.timeout(ms)]);
    const send = (code,data) => {
      if (res.destroyed) return;
      res.writeHead(code, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      res.end(JSON.stringify(data));
    };
    const origin = req.headers.origin;
    // 路由必须忽略 query string：页面会带 ?expo=&hemi= 等调参参数。
    const routePath = String(req.url || '').split('?')[0];
    if ((origin && origin !== 'http://'+req.headers.host) || req.headers['sec-fetch-site'] === 'cross-site' ||
        !/^127\.0\.0\.1(?::\d+)?$/.test(req.headers.host || '')) {
      send(403,{error:'仅允许从本机试验页面访问。'}); return;
    }
    if (routePath === '/api/ai-report' && req.method === 'GET') {
      send(200, { available: !!reportUrl }); return;
    }
    if (routePath === '/api/ai-report' && req.method === 'POST') {
      if (origin !== 'http://' + req.headers.host) { send(403, { error: 'forbidden' }); return; }
      if (!reportUrl) { send(503, { error: 'reporting_unavailable' }); return; }
      const { status, report } = await readReport(req);
      if (!report) { req.resume(); send(status, { error: 'invalid_report' }); return; }
      try {
        const result = await reportUpstream(reportUrl, {
          method: 'POST', redirect: 'error', signal: requestSignal(12000),
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(report),
        });
        if (!result.ok) { await result.body?.cancel(); send(502, { error: 'report_not_confirmed' }); return; }
        const response = await result.json();
        if (response.receipt !== report.id) { send(502, { error: 'report_not_confirmed' }); return; }
        send(200, { receipt: report.id });
      } catch { send(502, { error: 'report_not_confirmed' }); }
      return;
    }
    if (req.method==='GET' && routePath==='/api/status') {
      // ?probe=1：做一次**极小**的真实请求来判定 Key 状态（有效性 / 余额 / 服务商错误）。
      // 「用户自己填 Key」模式下，Key 失效或没余额是最常见的失败原因，
      // 而以前界面只会显示一句英文上游报错 —— 这就是「用户用不好」的由来。
      if (/[?&]probe=1/.test(String(req.url||'')) && keys[provider] && provider==='deepseek') {
        const credential=keys[provider];
        const signal=requestSignal(15000);
        try {
          probeModel = await resolveProbeModel('deepseek',credential,signal);
          signal.throwIfAborted();
          const probe = await upstream('https://api.deepseek.com/chat/completions', {
            method:'POST',
            headers:{Authorization:'Bearer '+credential,'Content-Type':'application/json'},signal,
            // 探针用**目录里真实可用的模型**，不写死名字（写死的 id 在某些 Key 上根本不存在）。
            body:JSON.stringify({model:probeModel,messages:[{role:'user',content:'好'}],max_tokens:1,stream:false}),
          });
          keyState = probe.ok ? 'valid' : (probe.status===401 ? 'invalid' : probe.status===402 ? 'no-balance' : 'error');
        } catch { keyState = 'error'; }
        keyStateAt = Date.now();
      }
      refreshKeys();
      const problem = keys[provider] ? null : (keyDecryptError ? 'decrypt-failed' : (keyFilePresent ? 'unreadable' : 'not-configured'));
      send(200,{configured:!!keys[provider],provider,keyPersisted,keyState,keyStateAt,
        keyProblem:problem, keyError:keys[provider]?null:(keyDecryptError||null)}); return;
    }
    if(req.method==='POST'&&req.url==='/api/completion'){
      if(origin!=='http://'+req.headers.host){send(403,{error:'仅允许本机 App 调用'});return}
      try{
        let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>2200000)throw Error('请求过大');chunks.push(chunk)}
        const data=JSON.parse(Buffer.concat(chunks).toString('utf8')),body=data.body;
        const selected=data.provider;
        refreshKeys();
        if(!Object.hasOwn(P.providers,selected)||selected!==provider||!keys[selected]){
          const message=(selected===provider&&keyDecryptError)
            ? ('密钥读取失败：'+keyDecryptError+'。请到设置里重新保存一次 API Key。')
            : '请先选择服务商并保存 API Key。';
          send(503,{error:message});return}
        const endpoint=P.providerOf(selected);
        // 模型名不再用写死的白名单：合法模型由 /models 动态发现决定，
        // 这里只做格式校验（防注入），上限也统一走协议层常量 —— 旧代码硬写 8192，
        // 而 agent-runtime 深度思考档会给 16384，两边自相矛盾。
        if(!body||!P.validModelId(body.model)||!Array.isArray(body.messages)||body.max_tokens>P.limits.maxTokens)throw Error('无效模型请求');
        // 上游对 function tools 的**名字**有格式要求（只允许字母数字下划线连字符）。
        // 带点号的名字（geo.stats 这类 op 名）会让**整个请求**被拒成 400，
        // 所以这里先自己拦一道，给出可读的本地错误，而不是把一个看不懂的上游 400 丢给用户。
        if(Array.isArray(body.tools)){
          const illegal=body.tools.filter(t=>t&&t.function&&!/^[A-Za-z0-9_-]{1,64}$/.test(String(t.function.name||'')));
          if(illegal.length){
            send(400,{error:'投放的工具名不合法：'+illegal.map(t=>String(t.function&&t.function.name)).join(',')+'（只允许字母、数字、下划线、连字符）'});return;
          }
        }
        // 投放工具数也要有预算：上游对数量同样敏感，且工具定义会吃掉大量上下文。
        if(Array.isArray(body.tools)&&body.tools.length>P.limits.maxToolsPerRequest){
          send(400,{error:'投放的工具数量 '+body.tools.length+' 超过预算 '+P.limits.maxToolsPerRequest+'，请减少投放。'});return;
        }
        const streaming=body.stream===true;
        const upstreamAbort=new AbortController();
        if(res.destroyed)return;
        const disconnect=()=>upstreamAbort.abort();
        res.once('close',disconnect);
        const totalTimer=setTimeout(()=>upstreamAbort.abort(),P.timeouts.total);
        try{
          const result=await upstream(endpoint.chatUrl,{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+keys[selected],'Content-Type':'application/json'},signal:upstreamAbort.signal,body:JSON.stringify(body)});
          if(!result.ok){
            upstreamAbort.abort();
            if(result.status===401)keyState='invalid';
            else if(result.status===402)keyState='no-balance';
            else if(result.status!==429&&result.status<500)keyState='error';
            if(keyState!=='unknown')keyStateAt=Date.now();
            send(502,{error:P.upstreamError(result.status),upstreamStatus:result.status});return;
          }
          if(!streaming){
            const reply=await result.json();
            if(P.isContentBlocked(reply))send(422,{errorCode:'modelContentBlocked',error:P.modelErrorLabels.modelContentBlocked});
            else send(200,reply);
            return;
          }
          // ---- SSE 透传：按阶段分层看门狗（首包 / 流式空闲 / 总时长）----
          res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','Connection':'keep-alive','X-Accel-Buffering':'no'});
          const decoder=new TextDecoder();
          let idleTimer=null,firstTimer=null,ended=false;
          const stopTimers=()=>{clearTimeout(idleTimer);clearTimeout(firstTimer);};
          const fail=message=>{if(ended)return;ended=true;stopTimers();upstreamAbort.abort();if(res.destroyed)return;try{res.write('data: '+JSON.stringify({error:message})+'\n\n')}catch{}try{res.end()}catch{}};
          firstTimer=setTimeout(()=>fail('DeepSeek 首包超时（'+Math.round((P.timeouts.connect+P.timeouts.firstByte)/1000)+' 秒无响应）。'),P.timeouts.connect+P.timeouts.firstByte);
          const reader=result.body.getReader();
          try{
            for(;;){
              const chunk=await reader.read();
              if(chunk.done)break;
              clearTimeout(idleTimer);
              idleTimer=setTimeout(()=>{upstreamAbort.abort();fail('DeepSeek 流式空闲超时（'+Math.round(P.timeouts.streamIdle/1000)+' 秒没有新内容）。');},P.timeouts.streamIdle);
              res.write(decoder.decode(chunk.value,{stream:true}));
              res.flush?.();
            }
            res.write(decoder.decode());
            res.write('data: [DONE]\n\n');
          }catch(error){fail(error.name==='AbortError'?'DeepSeek 请求已中断。':'DeepSeek 流式读取中断。');}
          finally{stopTimers();try{res.end()}catch{}}
          return;
        }catch(error){
          if(res.destroyed)return;
          const errorCode=upstreamAbort.signal.aborted?'modelTimeout':'modelConnection';
          const message=P.modelErrorLabels[errorCode];
          if(res.headersSent){try{res.write('data: '+JSON.stringify({error:message})+'\n\n');res.end()}catch{}}
          else send(502,{error:message,errorCode});
          return;
        }finally{
          clearTimeout(totalTimer);
          res.off('close',disconnect);
        }
      }catch(error){send(502,{error:error.name==='TimeoutError'?'DeepSeek 响应超时':error.message||'工具请求失败'})}return;
    }
    if(req.method==='POST'&&(routePath==='/api/tools/search'||routePath==='/api/tools/fetch')){
      // 联网搜索/抓取代理：2.0.2 起**两版都提供**（正式版也带 web-search.js 与联网档位 UI）。
      // 地址校验、Key 只在服务端拼接这两条硬约束不变。
      if(origin!=='http://'+req.headers.host){send(403,{error:{message:'仅允许本机 App 调用。',type:'forbidden',param:null,code:403}});return}
      if(!keys.deepseek){send(503,{error:{message:'请配置 DeepSeek Key。',type:'not-configured',param:null,code:503}});return}
      try{
        let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>65536)throw Error('请求过大');chunks.push(chunk)}
        const body=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');
        const isFetch=routePath==='/api/tools/fetch';
        let upstreamBody;
        if(isFetch){
          // 服务端必须独立再校验一次地址：页面里的校验挡不住 SSRF 与 DNS 重绑定。
          assertPublicUrl(body.url);
          upstreamBody={url:String(body.url)};
        }else{
          const query=String(body.query||'').trim();
          if(!query||query.length>128)throw Error('搜索词无效');
          upstreamBody={query,count:Math.min(50,Math.max(1,Number(body.count)||10)),need_content:body.need_content===true};
          if(typeof body.ori_question==='string'&&body.ori_question.trim())upstreamBody.ori_question=body.ori_question.trim().slice(0,128);
        }
        const result=await upstream(WEB_ENDPOINTS[isFetch?'fetch':'search'],{
          method:'POST',headers:{Authorization:'Bearer '+keys.deepseek,'Content-Type':'application/json'},
          signal:requestSignal(15000),body:JSON.stringify(upstreamBody)});
        const text=await result.text();
        let data=null;try{data=text?JSON.parse(text):null}catch{}
        if(!result.ok){
          send(result.status,{error:{message:(data&&data.error&&data.error.message)||('上游检索失败（HTTP '+result.status+'）。'),type:(data&&data.error&&data.error.type)||'upstream_error',param:null,code:result.status}});
          return;
        }
        send(200,data);
      }catch(error){
        const code=/无效|过大/.test(String(error.message||''))?400:400;
        send(code,{error:{message:String(error.message||'联网请求无效。'),type:String(error.message||'invalid_request'),param:null,code}});
      }
      return;
    }
    if(req.method==='GET'&&routePath==='/api/models'){
      // 模型发现：拿上游 /models 的真实清单。发现失败时退回协议层的兜底清单，
      // 并如实标注 source，前端据此告诉用户「当前用的是兜底列表」。
      const requested=String(new URL(req.url,'http://127.0.0.1').searchParams.get('provider')||provider);
      const target=P.providers[requested]?requested:provider;
      const cached=modelCache.get(target);
      if(cached&&cached.expires>Date.now()){send(200,cached.payload);return}
      const fallback={provider:target,models:P.mergeCatalog(target,[]),source:'fallback',discoveredAt:null};
      const key=keys[target];
      if(!key){modelCache.set(target,{expires:Date.now()+60000,payload:fallback});send(200,fallback);return}
      try{
        const result=await upstream(P.providers[target].modelsUrl,{headers:{Authorization:'Bearer '+key},signal:requestSignal(15000)});
        if(!result.ok)throw Error('HTTP '+result.status);
        const discovered=P.normalizeModelList(target,await result.json());
        const payload={provider:target,models:P.mergeCatalog(target,discovered),source:discovered.length?'discovered':'fallback',discoveredAt:new Date().toISOString()};
        modelCache.set(target,{expires:Date.now()+600000,payload});
        send(200,payload);
      }catch{
        modelCache.set(target,{expires:Date.now()+60000,payload:fallback});
        send(200,fallback);
      }
      return;
    }
    if(req.method==='GET'&&req.url==='/api/runtime'){
      send(200,{scope:'Posa and runtime only',platform:process.platform,node:process.versions.node,appVersion:JSON.parse(await fs.readFile(new URL('./version.json',import.meta.url),'utf8')).version,installedApps:'unavailable in browser sandbox',configured:!!keys[provider],provider});return;
    }
    if(req.method==='GET' && req.url?.startsWith('/studio')) {
      try {
        const requested=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
        const base=path.join(import.meta.dirname,'studio');
        const relative=requested==='/studio'||requested==='/studio/'?'index.html':requested.slice('/studio/'.length);
        const target=path.resolve(base,relative);
        if(!requested.startsWith('/studio')||relative.includes('\\')||!target.startsWith(base+path.sep))throw Error();
        const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.task':'application/octet-stream','.tflite':'application/octet-stream','.md':'text/plain'};
        const type=types[path.extname(target)]|| (path.basename(target)==='LICENSE'?'text/plain':null);if(!type)throw Error();
        const bytes=await fs.readFile(target);res.writeHead(200,{'Content-Type':type,'Content-Length':bytes.length,'Cache-Control':requested.includes('/vendor/')?'private, max-age=3600':'no-store'});res.end(bytes);
      } catch {send(404,{error:'工坊文件不存在。'});}return;
    }
    if (req.method==='POST' && req.url==='/api/settings') {
      if (origin !== 'http://'+req.headers.host || !req.headers['content-type']?.startsWith('application/json')) {
        send(403,{error:'请在本机 Posa 设置中操作。'}); return;
      }
      let body;
      try {
        // Parse and validate before changing the selected provider or its credentials.
        const chunks = [];
        let size = 0;
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          size += chunk.length;
          if (size > 2048) {
            req.resume();
            send(413,{error:'设置请求过大。'}); return;
          }
          chunks.push(chunk);
        }
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        send(400,{error:'无法读取设置请求。'}); return;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)
        || (!Object.hasOwn(body, 'provider') && !Object.hasOwn(body, 'key'))
        || (Object.hasOwn(body, 'provider') && typeof body.provider !== 'string')
        || (Object.hasOwn(body, 'key') && body.key !== null && typeof body.key !== 'string')) {
        send(400,{error:'设置请求格式不正确。'}); return;
      }
      const selected=body.provider ?? provider;
      if (!Object.hasOwn(globalThis.POSA_API.providers,selected)) { send(400,{error:'不支持的 API 服务商。'}); return; }
      const supplied = typeof body?.key === 'string' ? body.key.trim() : null;
      if (supplied && !/^[!-~]{8,512}$/.test(supplied)) {
        send(400,{error:'请输入有效的 API Key。'}); return;
      }
      if(supplied!==null)keys[selected] = supplied || undefined;
      provider=selected;
      keys._provider=selected;keyState='unknown';keyStateAt=null;modelCache.delete(selected);
      // 长期保存：落到用户私有目录，浏览器拿不到明文。写失败要如实告诉用户，不能假装存好了。
      const saved=persistKeys(keys);
      send(200,{configured:!!keys[provider],provider,keyPersisted:saved,
        keyStore:KEY_FILE.replace(/\\.posa[\\/]agent-keys\.json$/,'/.posa/agent-keys.json'),
        note:saved?'Key 已长期保存在本机私有目录，重启服务不需要重填。':'Key 只在本次进程内有效：写盘失败，重启服务后需要重填。'});
      return;
    }
    if (req.method==='GET' && req.url?.startsWith('/models/')) {
      // 角色模型按需下载：只提供注册表里登记的模型文件，路径不许越界。
      try {
        const requested=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
        const base=path.join(import.meta.dirname,'models');
        const relative=requested.slice('/models/'.length);
        const target=path.resolve(base,relative);
        if(relative.includes('\\')||!target.startsWith(base+path.sep)||!/\.glb$/i.test(target))throw Error();
        const bytes=await fs.readFile(target);
        res.writeHead(200,{'Content-Type':'model/gltf-binary','Content-Length':bytes.length,'Cache-Control':'private, max-age=600'});
        res.end(bytes);
      } catch { send(404,{error:'模型文件不存在。'});}return;
    }
    // The page route must ignore the query string: the app reads ?expo=&hemi=&key=
    // &rim=&fill=&env= to override the lighting rig for tuning and for the
    // brightness regression probes. routePath is computed at the top of the handler.
    const requestedRelease = /^\/posa-\d+(?:\.\d+)+\.html$/.test(routePath) ? routePath.slice(1) : null;
    if (req.method==='GET' && (routePath==='/' || routePath==='/index.html' || routePath==='/'+pageFile || requestedRelease)) {
      try {
        const page = await fs.readFile(requestedRelease ? path.join(import.meta.dirname, requestedRelease) : html);
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
        res.end(page);
      } catch { send(requestedRelease && requestedRelease !== pageFile ? 404 : 503,{error:'请先生成本地试验页面。'}); }
      return;
    }
    if (req.method!=='POST' || req.url!=='/api/pose') { send(404,{error:'页面不存在。'}); return; }
    const requestProvider=provider;
    const requestKey = keys[requestProvider];
    if (!requestKey) { send(503,{error:'请在设置中填写 API Key。'}); return; }
    try {
      const input = await readInput(req);
      if (!input) { send(400,{error:'请输入有效的姿势描述。'}); return; }
      const candidates = globalThis.posaPoseCandidates(library,globalThis.posaPoseQuery(input.request,input.history),12,input.retrieval);
      input.app = globalThis.POSA_AGENT.context(library,requestProvider,characterProfile);
      input.poseCandidates = candidates.map(({id,label,tags,controls,curation,clip,category})=>({id,label,tags,controls,curation,clip,category}));
      const payload=globalThis.POSA_API.request(requestProvider,input,
        requestProvider==='openai'?model:process.env.DEEPSEEK_MODEL);
      const result = await upstream(payload.url,{
        method:'POST',redirect:'error',headers:{Authorization:'Bearer '+requestKey,'Content-Type':'application/json'},
        // 旧的 30 秒硬超时会把「深度思考」误判成失败；改成协议层按阶段给出的推理预算。
        signal:requestSignal(P.timeouts.pose),body:JSON.stringify(payload.body),
      });
      if (!result.ok) {
        result.body?.cancel().catch(()=>{});
        send(502,{error:P.upstreamError(result.status),upstreamStatus:result.status});
        return;
      }
      send(200,globalThis.POSA_API.response(requestProvider,await result.json(),candidates));
    } catch (error) {
      if(error?.modelErrorKey==='modelContentBlocked'){
        send(422,{errorCode:error.modelErrorKey,error:P.modelErrorLabels.modelContentBlocked});
        return;
      }
      const errorCode=error.name==='TimeoutError'?'modelTimeout':'modelConnection';
      send(502,{error:P.modelErrorLabels[errorCode],errorCode});
    }
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const port=Number(process.env.POSA_PORT || 5198);
  createPoseServer().listen(port,'127.0.0.1',()=>console.log('Posa http://127.0.0.1:'+port+
    (process.env.OPENAI_API_KEY ? ' · OpenAI 已配置' : process.env.DEEPSEEK_API_KEY ?
      ' · DeepSeek 已配置' : ' · 本地模式（在设置中填写 API Key）')));
}
