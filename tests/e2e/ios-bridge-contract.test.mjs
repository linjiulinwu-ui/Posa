import { fileURLToPath } from 'node:url';
// iOS 原生桥契约一致性验证（在 Windows 上可跑）：
//   1) 静态：Swift 分派表必须覆盖 JS 会调用的每一个 action；
//   2) 动态：用**与 Swift 实现同构**的模拟原生桥，跑通网页的原生代码路径
//      （status / settings / completion / cancel），证明契约没有走偏。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ROOT = fileURLToPath(new URL('../../prototype/character-fit/', import.meta.url));
const IOS = ROOT + '/ios/Posa';

// ---------- 1. 静态：action 覆盖 ----------
const bridgeSource = fs.readFileSync(IOS + '/NativeBridge.swift', 'utf8');
const swiftActions = new Set([...bridgeSource.matchAll(/case\s+"([a-zA-Z]+)"/g)].map(m => m[1]));
const jsSources = ['device-bridge.js', 'pose-only.js'].map(f => fs.readFileSync(ROOT + '/' + f, 'utf8')).join('\n');
const jsActions = new Set([...jsSources.matchAll(/call\('([a-zA-Z]+)'/g)].map(m => m[1]));
// 取消是走 request('cancel') 而不是 call()
if (/FigureNative\.request\(id,'cancel'/.test(jsSources)) jsActions.add('cancel');
const missing = [...jsActions].filter(a => !swiftActions.has(a));
console.log('JS 会调用: ' + [...jsActions].sort().join(', '));
console.log('Swift 已实现: ' + [...swiftActions].sort().join(', '));
console.log('缺失: ' + (missing.length ? missing.join(', ') : '（无）'));
assert.equal(missing.length, 0, 'Swift 必须实现每一个 JS 会调用的 action：' + missing.join(', '));

// 事件名必须与 device-bridge 监听的一致
assert.ok(bridgeSource.includes('posa-native-result'), 'Swift 必须发 posa-native-result');
assert.ok(bridgeSource.includes('posa-native-chunk'), 'Swift 必须发 posa-native-chunk');
assert.ok(/posa-native-result/.test(jsSources) && /posa-native-chunk/.test(jsSources), '页面侧监听这两个事件');

// ---------- 2. 动态：模拟原生桥，跑网页原生路径 ----------
globalThis.window = globalThis;
// Node 没有 DOM 事件目标：给一个最小垫片（device-bridge 用它收原生回包）。
const __listeners = new Map();
globalThis.addEventListener = (name, fn) => {
  if (!__listeners.has(name)) __listeners.set(name, []);
  __listeners.get(name).push(fn);
};
globalThis.removeEventListener = () => {};
globalThis.dispatchEvent = event => {
  for (const fn of (__listeners.get(event.type) || [])) fn(event);
  return true;
};
globalThis.POSA_BUILD = { edition: 'release' };
const storage = new Map();
Object.defineProperty(globalThis,'localStorage',{value:{
  getItem:key=>storage.get(key)||null,
  setItem:(key,value)=>storage.set(key,value),
}});
await import('../../prototype/character-fit/ai-consent.js');
globalThis.POSA_AI_CONSENT.grant();
await import('../../prototype/character-fit/ai-protocol.js');
globalThis.POSA_AI_PROTOCOL = globalThis.POSA_AI_PROTOCOL || globalThis.posaPoseQuery || undefined;

const nativeCalls = [];
let storedKey = null;
let provider = 'deepseek';
const bootstrap = bridgeSource.match(/static let bootstrap = """([\s\S]*?)"""/)?.[1];
assert.ok(bootstrap, 'iOS must inject the actual JavaScript bootstrap');
const denied = { location: { origin: 'https://example.com' }, window: {} };
vm.runInNewContext(bootstrap, denied);
assert.equal(denied.window.FigureNative, undefined);
let holdCompletion = false;
let completionStatus = 0;
globalThis.webkit = { messageHandlers: { posaNative: {
  postMessage({ id, action, payload: payloadJSON }) {
    const payload = JSON.parse(payloadJSON);
    nativeCalls.push({ id, action, payload });
    const reply = (status, data) => {
      globalThis.dispatchEvent(new CustomEvent('posa-native-result', { detail: { id, status, data } }));
    };
    switch (action) {
      case 'status':
        return reply(200, { provider, configured: Boolean(storedKey), keyPersisted: Boolean(storedKey), keyEncrypted: true });
      case 'settings':
        provider = payload.provider || provider;
        if (typeof payload.key === 'string') storedKey = payload.key || null;
        return reply(200, { provider, configured: Boolean(storedKey), keyPersisted: Boolean(storedKey), keyEncrypted: true });
      case 'completion':
        if (!storedKey) return reply(503, { error: '请在设置中填写 API Key。' });
        if (holdCompletion) return;
        if (completionStatus) return reply(502, { upstreamStatus: completionStatus });
        return reply(200, { choices: [{ message: { content: '{"intent":"chat","action":"none","reply":"（桩）"}' }, finish_reason: 'stop' }] });
      case 'completionStream': {
        const chunk = value => globalThis.dispatchEvent(new CustomEvent('posa-native-chunk', { detail: { id, chunk: value } }));
        chunk('data: {"choices":[{"delta":{"content":"hello"}}]}\n');
        chunk('\n');
        chunk('data: [DONE]\n\n');
        return reply(200, {});
      }
      case 'models':
        return reply(200, { models: ['deepseek-chat'] });
      case 'cancel':
        return reply(200, { cancelled: true });
      case 'clearAgentFiles':
        return reply(200, { ok: true, permissionReset: payload.resetPermission === true });
      case 'inspectRuntime':
        return reply(200, { platform: 'ios', version: '2.84', build: '65', provider });
      default:
        return reply(404, { error: '手机接口不存在。' });
    }
  },
} } };
vm.runInNewContext(bootstrap, { location: { origin: 'http://127.0.0.1:37851' }, window: globalThis });

await import('../../prototype/character-fit/device-bridge.js');
const device = globalThis.POSA_DEVICE;
assert.ok(device, 'POSA_DEVICE 必须导出');

// 2.1 status
const status = await device.backend('/api/status');
console.log('status =', JSON.stringify(status));
assert.equal(status.configured, false, '没存 Key 时 configured 必须是 false');
assert.equal(status.provider, 'deepseek');
assert.equal(status.keyEncrypted, true);

// 2.2 settings（存 Key）
const after = await device.backend('/api/settings', { key: 'sk-test-key', provider: 'deepseek' });
console.log('settings =', JSON.stringify(after));
assert.equal(after.configured, true, '存了 Key 后 configured 必须是 true');

// 2.3 status 复查
const status2 = await device.backend('/api/status');
assert.equal(status2.configured, true);
assert.equal((await device.backend('/api/settings', { key: null, provider: 'deepseek' })).configured, true);

// 2.4 models（Bearer 必须是 Key，不是 provider 名 —— Swift 侧已经修过这个坑）
const models = await device.models('deepseek');
console.log('models =', JSON.stringify(models));
assert.equal(models.source, 'discovered');
assert.equal(models.models.length, 1);

// 2.5 completion：原生路径返回**上游原始 JSON**
const completion = await device.complete('deepseek', { model: 'deepseek-chat', messages: [{ role: 'user', content: 'hi' }] });
console.log('completion =', JSON.stringify(completion).slice(0, 160));
assert.ok(completion.choices, '原生 completion 必须回传上游原始 JSON');

// 2.6 取消
const stream = await device.complete('deepseek', { stream: true, model: 'deepseek-chat' });
assert.equal(stream.choices[0].message.content, 'hello');
holdCompletion = true;
const pending = device.complete('deepseek', { model: 'deepseek-chat' });
assert.equal(device.cancel(), true);
await assert.rejects(pending, /取消/);
assert.equal(nativeCalls.at(-1).action, 'cancel');
assert.equal(nativeCalls.at(-1).id, nativeCalls.at(-2).id);
holdCompletion = false;
completionStatus = 401;
await assert.rejects(device.complete('deepseek', {model:'deepseek-chat'}), error =>
  error.upstreamStatus===401 && /检查或更换/.test(error.message));
completionStatus = 0;
await device.clearAgentFiles();
await device.clearAgentFiles({resetPermission:true});
assert.equal(nativeCalls.at(-1).payload.resetPermission,true);
assert.equal((await device.backend('/api/status')).configured, true, 'Agent file cleanup preserves the key');
globalThis.POSA_AI_CONSENT.withdraw();
const beforeDiscovery = nativeCalls.length;
assert.equal((await device.models('deepseek')).source,'fallback');
assert.equal(nativeCalls.length,beforeDiscovery);
assert.equal((await device.backend('/api/settings', { key: '', provider: 'deepseek' })).configured, false);

// 2.7 所有原生调用都走了 FigureNative（没落到 fetch）
const actions = nativeCalls.map(c => c.action);
console.log('实际发生的原生调用: ' + actions.join(', '));
assert.ok(actions.includes('status'));
assert.ok(actions.includes('settings'));

console.log('PASS iOS bridge: actual injected JS against a simulated WebKit handler / settings, model list, SSE and cancellation');
