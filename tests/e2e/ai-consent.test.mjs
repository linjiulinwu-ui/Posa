// 隐私闸门验证：未同意前与撤回后，都不能发出带用户内容的请求。
// 用 fetch 探针记录「应用是否尝试调用本机代理的出网口」，并用桩响应顶替真实上游，
// 这样既能证明闸门行为，又不会真的把内容发给任何第三方。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { launchSession } from '../../tools/browser.mjs';

const PORT = Number(process.env.POSA_TEST_PORT || 5197);
const PAGE = process.env.POSA_PAGE || 'posa-2.85.6.html';
const OUT = 'out/posa-2.85/test-runs/consent-check';
await fs.mkdir(OUT, { recursive: true });
process.env.POSA_PAGE = PAGE;
process.env.POSA_KEY_FILE = OUT + '/synthetic-keys.json';
process.env.DEEPSEEK_API_KEY = 'synthetic-posa-consent-key';
const { createPoseServer } = await import('../../prototype/character-fit/serve.mjs');
const upstreamCalls = [];
const server = createPoseServer({ key:'', upstream: async (url, options) => {
  upstreamCalls.push({url:String(url), authorization:options?.headers?.Authorization, body:options?.body});
  return Response.json(String(url).endsWith('/models') ? {data:[{id:'synthetic-model'}]} : {choices:[{message:{content:'ok'}}]});
} });
await new Promise(r => server.listen(PORT, '127.0.0.1', r));
let browser;
try {
  browser = await launchSession({ width: 390, height: 844, dpr: 1, waitAfterLoad: 1000 });
  const ev = (code, opts) => browser.evaluate(code, { timeoutMs: 120000, ...(opts || {}) });
  console.log('[1] 打开页面…');
  await browser.navigate('http://127.0.0.1:' + PORT + '/' + PAGE, { timeoutMs: 180000, waitAfterLoad: 3000 });
  console.log('[2] 等待运行时就绪…');
  assert.equal(await ev(`(async()=>{
    for(let i=0;i<400;i++){
      if(window.__POSA_STATIC__?.ready && window.POSA_AI_CONSENT) return true;
      await new Promise(r=>setTimeout(r,300));
    }
    return false;
  })()`), true, 'page must be ready with the consent module');
  console.log('[3] 装 fetch 探针…');
  await ev(`(()=>{
    window.__probe = { calls: [], delay: false, aborted: 0 };
    const real = window.fetch.bind(window);
    window.fetch = (url, options) => {
      const href = String(url && url.url ? url.url : url);
      const outbound = href.indexOf('/api/completion') >= 0 || href.indexOf('/api/pose') >= 0 || href.indexOf('/api/tools/search') >= 0 || href.indexOf('/api/tools/fetch') >= 0;
      if (outbound) {
        window.__probe.calls.push(href);
        if (window.__probe.failStatus || window.__probe.failCode) {
          const failure = () => Response.json(window.__probe.failCode
            ? {errorCode:window.__probe.failCode} : {upstreamStatus: window.__probe.failStatus}, {status:502});
          if (window.__probe.deferFailure) return new Promise(resolve => { window.__probe.rejectTurn = () => resolve(failure()); });
          return Promise.resolve(failure());
        }
        if (window.__probe.delay) return new Promise((resolve, reject) => {
          options.signal.addEventListener('abort', () => { window.__probe.aborted++; reject(options.signal.reason); }, {once:true});
        });
        return Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: '{"intent":"chat","action":"none","reply":"（桩响应，不真的外发）"}' }, finish_reason: 'stop' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }
      return real(url, options);
    };
    return true;
  })()`);
  const reset = () => ev('window.__probe.calls.length=0');
  const count = () => ev('window.__probe.calls.length');
  const consentState = () => ev("window.POSA_AI_CONSENT.read().status");

  console.log('[4] 场景1：从未同意 → 应弹窗且零请求');
  await ev("try{localStorage.removeItem('posa.ai.consent.v1')}catch(e){}");
  // 先过「使用条款」那道外层门槛：本用例测的是 AI 数据发送同意这一层。
  await ev("window.POSA_AGREEMENT && window.POSA_AGREEMENT.agree && window.POSA_AGREEMENT.agree(); true");
  await ev("window.POSA_AGREEMENT_GATE && window.POSA_AGREEMENT_GATE.close && window.POSA_AGREEMENT_GATE.close(); true");
  assert.equal(await consentState(), 'unknown', 'consent must start as unknown');
  await reset();
  await ev("(()=>{ window.__POSA_STATIC__.submitChat('把左手抬起来'); return true; })()");
  await new Promise(r => setTimeout(r, 1500));
  assert.equal(await ev("!!document.querySelector('.consent-overlay')"), true, 'a consent dialog must appear before the first send');
  assert.equal(await count(), 0, 'NO outbound request may happen before consent');

  console.log('[5] 场景2：点「不同意」→ 零请求');
  assert.equal(await ev('POSA_ANDROID_BACK()'), true, 'Android back must close the AI consent prompt without granting it');
  await new Promise(r => setTimeout(r, 800));
  assert.equal(await consentState(), 'declined', 'refusing must record declined');
  assert.equal(await count(), 0, 'NO outbound request may happen after refusing');

  console.log('[6] 场景3：拒绝后本地姿势库仍可用');
  const localStillWorks = await ev(`(()=>{
    const result = window.__POSA_STATIC__.applyPhotography('PP-001');
    return { result, ok: result.ok, version: window.POSA_MOTION_APP.state().version };
  })()`);
  assert.equal(localStillWorks.ok, true, JSON.stringify(localStillWorks));
  assert.ok(localStillWorks.version > 0, 'the body must actually have changed');
  await ev("document.getElementById('btn-library').click()");
  assert.ok(await ev("JSON.parse(localStorage.getItem('posa.fit.static-poses.v1')||'[]').length > 0"));

  console.log('[7] 场景4：同意后应发出请求');
  await ev("window.POSA_AI_CONSENT.grant()");
  assert.equal(await consentState(), 'granted');
  await ev(`(async()=>{await POSA_DEVICE.models('deepseek');return POSA_DEVICE.backend('/api/status?probe=1')})()`);
  assert.ok(upstreamCalls.some(entry=>entry.url.endsWith('/models') && entry.authorization==='Bearer synthetic-posa-consent-key'));
  assert.ok(upstreamCalls.some(entry=>entry.url.endsWith('/chat/completions') && JSON.parse(entry.body).messages[0].content==='好'));
  await reset();
  await ev("(()=>{ window.__POSA_STATIC__.submitChat('再抬一点'); return true; })()");
  await new Promise(r => setTimeout(r, 2500));
  assert.ok(await count() > 0, 'after consent an outbound request MUST happen');

  const draftRecovery = await ev(`(async()=>{
    const composer=document.getElementById('composer'), prompt=document.getElementById('prompt');
    const language=document.getElementById('set-language');
    language.value='zh-CN';
    language.dispatchEvent(new Event('change',{bubbles:true}));
    const draft='  给我三个适合咖啡店拍照的姿势建议  ';
    const probe=window.__probe;
    probe.failStatus=429;
    const before=probe.calls.length;
    prompt.value=draft;
    await composer.onsubmit(new Event('submit',{cancelable:true}));
    const restored=prompt.value===draft;
    const rateLimitShown=document.body.textContent.includes('模型服务请求过多，请稍后重试。');
    const attempts=probe.calls.length-before;
    probe.deferFailure=true;
    const pending=composer.onsubmit(new Event('submit',{cancelable:true}));
    for(let i=0;i<100&&!probe.rejectTurn;i++)await new Promise(r=>setTimeout(r,20));
    prompt.value='新的草稿';
    prompt.dispatchEvent(new Event('input',{bubbles:true}));
    probe.rejectTurn?.();
    await pending;
    const kept=prompt.value==='新的草稿';
    probe.failStatus=0;
    probe.deferFailure=false;
    delete probe.rejectTurn;
    return {restored,rateLimitShown,attempts,kept};
  })()`);
  assert.deepEqual(draftRecovery,{restored:true,rateLimitShown:true,attempts:1,kept:true});
  console.log('PASS draft recovery: limit notice, exact text restored, no automatic resend, newer draft preserved');

  const localized = await ev(`(async()=>{
    const language=document.getElementById('set-language');
    const composer=document.getElementById('composer'), prompt=document.getElementById('prompt');
    const probe=window.__probe;
    const modelErrors=[
      ['modelAuth',401],['modelBilling',402],['modelPermission',403],['modelRateLimit',429],
      ['modelHttp',503],['modelTimeout','modelTimeout'],['modelConnection','modelConnection'],
    ];
    const rows=[];
    for(const locale of POSA_I18N.locales()){
      language.value=locale;
      language.dispatchEvent(new Event('change',{bubbles:true}));
      const messages=[];
      for(const [key,value] of modelErrors){
        probe.failStatus=typeof value==='number'?value:0;
        probe.failCode=typeof value==='string'?value:'';
        try { await POSA_DEVICE.complete('deepseek',{model:'deepseek-chat',messages:[]}); }
        catch(error) {
          const expected=POSA_I18N.t(key).replace('{status}',String(value));
          messages.push({key,message:error.message,matched:error.modelErrorKey===key&&error.message===expected});
        }
      }
      probe.failCode='';
      probe.failStatus=429;
      prompt.value='给我三个适合咖啡店拍照的姿势建议';
      await composer.onsubmit(new Event('submit',{cancelable:true}));
      const reply=document.querySelector('#chat .msg:last-child');
      rows.push({locale,messages,shown:reply?.textContent===POSA_I18N.t('modelRateLimit')});
    }
    probe.failStatus=0;
    prompt.value='';
    return rows;
  })()`);
  assert.equal(localized.length,11);
  for(const row of localized){
    assert.equal(row.messages.length,7,row.locale);
    for(const entry of row.messages){
      assert.ok(entry.matched && entry.message!==entry.key && !entry.message.includes('{status}'),row.locale+' '+entry.key);
    }
    assert.equal(row.shown,true,row.locale+' chat message');
  }
  for(let i=0;i<7;i++)assert.equal(new Set(localized.map(row=>row.messages[i].message)).size,11);
  console.log('PASS localized model errors: 77 responses and 11 visible chat messages');

  console.log('[8] 场景5：撤回后再聊 → 零请求');
  await ev("window.POSA_AI_CONSENT.withdraw()");
  assert.equal(await consentState(), 'declined', 'withdraw must block again');
  await reset();
  await ev("(()=>{ window.__POSA_STATIC__.submitChat('再抬一点'); return true; })()");
  await new Promise(r => setTimeout(r, 1500));
  assert.equal(await count(), 0, 'NO outbound request may happen after withdrawal');
  await ev(`document.querySelector('.consent-overlay [data-consent="no"]')?.click()`);

  console.log('[9] 设置撤回会取消在途请求、清除排队轮次并阻断后续工具');
  await ev(`(()=>{
    window.__probe.delay=true;
    POSA_AI_CONSENT.grant();
    window.__POSA_STATIC__.submitChat('给我推荐一个森林中的人像姿势');
    return true;
  })()`);
  for(let i=0;i<30 && await count()===0;i++) await new Promise(r=>setTimeout(r,100));
  assert.equal(await count(), 1);
  await ev(`(()=>{
    window.__POSA_STATIC__.submitChat('再改成一个坐姿');
    document.getElementById('btn-privacy-withdraw').click();
    return true;
  })()`);
  assert.equal(await consentState(), 'declined', 'withdraw must block again');
  assert.equal(await ev('window.__probe.aborted'), 1);
  const countBefore = upstreamCalls.length;
  const refused = await ev(`(async()=>{
    const syntheticImage='data:image/png;base64,iVBORw0KGgo=';
    POSA_WEB_SEARCH.setMode('auto');
    const settled=await Promise.allSettled([
      POSA_DEVICE.backend('/api/pose',{text:'reference',attachment:{dataUrl:syntheticImage}}),
      POSA_DEVICE.complete('deepseek',{messages:[{role:'user',content:[{type:'image_url',image_url:{url:syntheticImage}}]}]}),
    ]);
    const tools=await Promise.all([POSA_WEB_SEARCH.search('synthetic portrait'), POSA_WEB_SEARCH.fetch('https://example.org/photo')]);
    const model=await POSA_DEVICE.models('deepseek');
    await POSA_DEVICE.backend('/api/status?probe=1');
    return {blocked:settled.map(item=>item.reason?.posaConsentRequired), tools:tools.map(item=>item.reason),model:model.source};
  })()`);
  assert.deepEqual(refused,{blocked:[true,true],tools:['consent-required','consent-required'],model:'fallback'});
  assert.equal(await count(), 1, 'the already issued call is the only user-content transport');
  assert.equal(upstreamCalls.length,countBefore,'revoked discovery and probe cannot reach mock upstream');
  const native = await ev(`(async()=>{
    POSA_WEB_SEARCH.setTransport(null);
    const actions=[];
    window.FigureNative={request(id,action){actions.push({id,action});}};
    POSA_AI_CONSENT.grant();
    const pending=POSA_WEB_SEARCH.search('synthetic delayed search');
    await Promise.resolve();
    POSA_AI_CONSENT.withdraw();
    await pending;
    await POSA_WEB_SEARCH.fetch('https://example.org/reference');
    await POSA_DEVICE.models('deepseek');
    delete window.FigureNative;
    return {actions:actions.map(item=>item.action),cancelsSameRequest:actions[0]?.id===actions[1]?.id};
  })()`);
  assert.deepEqual(native,{actions:['webSearch','cancel'],cancelsSameRequest:true});

  console.log('[10] 场景7：11 语法律正文与设置入口');
  const legal = await ev(`(()=>{
    const docs = window.POSA_LEGAL || {};
    return { locales: Object.keys(docs), hasPrivacy: !!(docs['zh-CN'] && docs['zh-CN'].privacy), hasTerms: !!(docs['zh-CN'] && docs['zh-CN'].terms), privacyTab: !!document.querySelector('[data-settings-tab="privacy"]') };
  })()`);
  assert.deepEqual(legal.locales.sort(), ['zh-CN','zh-TW','en','ja','es','fr','ko','de','pt-BR','ru','it'].sort());
  assert.equal(legal.hasPrivacy, true);
  assert.equal(legal.hasTerms, true);
  assert.equal(legal.privacyTab, true, 'settings must have a privacy entry');

  console.log('PASS consent gate: no outbound before consent, none after refusal, none after withdrawal; local library still works');
  await browser.navigate('http://127.0.0.1:' + PORT + '/' + PAGE, { timeoutMs:120000 });
  assert.equal(await consentState(), 'declined');
  console.log('PASS legal documents present in 11 locales: ' + legal.locales.join(', '));
} finally {
  if (browser) await browser.close().catch(() => {});
  await new Promise(r => server.close(r));
}
