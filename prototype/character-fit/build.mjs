import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { photographyPresets } from './photography-presets.mjs';
import { translations as readingLocales } from './settings-reading.locales.mjs';

const dir = import.meta.dirname;
const harness = path.resolve(dir, '../../web');
const htmlOutput = path.resolve(process.env.POSA_HTML_OUTPUT_PATH || path.join(dir, 'posa-2.85.6.html'));
const require = createRequire(import.meta.url);
const { build: bundle } = await import('esbuild');
const motionModules = [
  'motion/skeleton.js', 'motion/intent.js', 'motion/rig-adapter.js',
  'motion/adapters/yuyu.js', 'motion/adapters/bodybase.js', 'motion/adapters/mixamo.js', 'motion/scene-state.js',
  'motion/motion-executor.js','motion/model-tools.js','motion/ground-check.js','motion/dqs-skinning.js', 'motion/mock-agent.js', 'motion/renderer-three.js', 'motion/zoom-rail.js', 'motion/llm-intent.js', 'motion/motion-app.js', 'motion/agent-ops.js',
];
const EDITION = 'community';
const INTERNAL = false;
const editionFiles = ['motion/web-search.js', 'motion/permissions.js'];
const library = JSON.parse(fs.readFileSync(path.join(dir, 'pose-library.json'), 'utf8'));
// 新库（pose-library-v2）：清洗过、状态判定过的条目。**瘦身**后注入：运行时只需要
// 决策信息（编号/名字/类目/标签/场景/情绪/体位/关节值/状态），不需要每条的
// controlRanges 与 rig 载荷（那是审计用的，见 tools/pose-library-v2/）。
// 没有新库时给空对象 —— 插件会自动退回旧的 photo/stills 库，不会空库。
const poseLibraryV2=(()=>{
  const p=path.join(dir,'pose-library-v2.json');
  if(!fs.existsSync(p))return {schema:'pose-library-v2/missing',counts:{},entries:[]};
  const raw=JSON.parse(fs.readFileSync(p,'utf8'));
  const legacyById=new Map(Object.entries(raw.legacyIdMap||{}).map(([oldId,newId])=>[newId,oldId]));
  const legacyEntries=new Map(library.poses.map(entry=>[entry.id,entry]));
  return {
    schema:raw.schema||'pose-library-v2',generatedAt:raw.generatedAt,counts:raw.counts||{},
    entries:(raw.entries||[]).map(e=>{
      const legacyId=legacyById.get(e.id)||null;
      const original=legacyEntries.get(legacyId);
      return {
        id:e.id,label:e.label,category:e.category||'',tags:(e.tags||[]).slice(0,12),
        scene:(e.scene||[]).slice(0,6),mood:(e.mood||[]).slice(0,6),posture:e.posture||'',
        status:e.status||'ready',controls:e.controls||{},sourceId:e.sourceId||null,sourceClip:e.sourceClip||'',
        legacyId,applicableRig:original&&original.curation?.status!=='quarantined'?(original.rig?'makehuman':'any'):null,
      };
    }),
  };
})();
const registry = JSON.parse(fs.readFileSync(path.join(dir, 'models/registry.json'), 'utf8'));
const model = registry.models.find(entry => entry.role === 'default');
const modelBytes = fs.readFileSync(path.join(dir, model.assetPath));
if (createHash('sha256').update(modelBytes).digest('hex') !== model.sha256) throw new Error('Character checksum mismatch');
const idleMotions = {characters:{}};
const characters = {version:registry.version, models:registry.models, baseUrl:'models/', bodyMeasurements:{}, appearanceReferences:{},
  default:{...model, id:model.modelId, embedded:true}};
const beta = false;
const release = JSON.parse(fs.readFileSync(path.join(dir, 'version.json'), 'utf8'));
release.assetId = path.basename(model.assetPath);
release.protocol = 'posa.motion-intent/1';
// ---- 摄影美姿库（AI 读的语义库）------------------------------
// 库文件由 out/posa-photo/tools/build-library.mjs 生成。
// 缺失就**真实失败** —— 不能静默退回空库（那会让 AI 又变回只认抽帧库）。
const photoDir = process.env.POSA_PHOTO_DIR || path.join(dir, '..', '..', 'data', 'photography');
function readPhotoLibrary() {
  const p = path.join(photoDir, 'photo-pose-library.json');
  if (!fs.existsSync(p)) throw new Error('摄影美姿库缺失：' + p + '（先跑 out/posa-photo/tools/build-library.mjs）');
  const lib = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (!lib.entries || !lib.entries.length) throw new Error('摄影美姿库是空的：' + p);
  const ids = new Set(lib.entries.map(entry => entry.id));
  if (photographyPresets.some(entry => ids.has(entry.id))) throw new Error('Photography preset ID collision');
  return { ...lib, entries:[...lib.entries, ...photographyPresets] };
}
function readPhotoIndex() {
  const p = path.join(photoDir, 'photo-pose-index.json');
  if (!fs.existsSync(p)) throw new Error('摄影美姿索引缺失：' + p + '（先跑 out/posa-photo/tools/build-library.mjs）');
  const idx = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (!idx.families || !idx.families.length) throw new Error('摄影美姿索引是空的：' + p);
  const families = [...new Set(photographyPresets.map(entry => entry.familyId))].map(familyId => {
    const entries = photographyPresets.filter(entry => entry.familyId === familyId);
    return { familyId, label:entries[0].label, bucket:'core',
      posture:entries[0].posture, scenes:entries[0].scene, emotions:entries[0].emotion,
      members:entries.map(entry => entry.id) };
  });
  const entries=Object.fromEntries(photographyPresets.map(entry=>[entry.id,{
    familyId:entry.familyId,label:entry.label,scene:entry.scene,emotion:entry.emotion,posture:entry.posture,
    aliases:entry.names.aliases,familyMembers:photographyPresets.filter(other=>other.familyId===entry.familyId).map(other=>other.id),
  }]));
  return { ...idx, families:[...idx.families, ...families],entries:{...idx.entries,...entries} };
}

const photographyThumbnails = {};
const legalDocs = readingLegal();
const application = ('window.POSA_RELEASE='+JSON.stringify(release)+';\nwindow.POSA_BUILD='+JSON.stringify({edition:EDITION,beta,builtAt:new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())})+';\nwindow.POSA_STILLS=' + JSON.stringify(library) + ';\nwindow.POSA_CHARACTER_PROFILE=' + fs.readFileSync(path.join(dir,'character-profile.json'),'utf8') + ';\n' +
    'window.POSA_CHARACTERS=' + JSON.stringify(characters) + ';\nwindow.POSA_IDLE_MOTIONS=' + JSON.stringify(idleMotions) + ';\n' +
    'window.POSA_PHOTOGRAPHY=' + JSON.stringify(photographyPresets.slice().sort((a,b)=>{
      const groups=[...new Set(photographyPresets.map(entry=>entry.galleryGroup))];
      const rank=entry=>photographyPresets.filter(other=>other.galleryGroup===entry.galleryGroup).findIndex(other=>other.id===entry.id)*groups.length+groups.indexOf(entry.galleryGroup);
      return rank(a)-rank(b);
    }).map(entry => ({
      id:entry.id, label:entry.label, thumbnail:photographyThumbnails[entry.id] || null,
      galleryGroup:entry.galleryGroup, uiCategory:entry.uiCategory || entry.galleryGroup,
    }))) + ';\n' +
    // 摄影美姿库（AI 读的语义库）：条目 + 索引。
    // 生成自 out/posa-photo/build-library.mjs；缺失时构建要**真实失败**，不能静默退回空库。
    'window.POSA_PHOTO_LIBRARY=' + JSON.stringify(readPhotoLibrary()) + ';\n' +
    // 新库（清洗后）：AI 的姿势库插件抽签/翻页/按编号取都从这里来。
    'window.POSA_POSE_LIBRARY=' + JSON.stringify(poseLibraryV2) + ';\n' +
    // 隐私政策 / 用户协议（多语言）：设置面板「隐私与协议」页直接渲染。
    'window.POSA_LEGAL=' + JSON.stringify(legalDocs) + ';\n' +
    'window.POSA_PHOTO_INDEX=' + JSON.stringify(readPhotoIndex()) + ';\n' +
    ['pose-contract.js', 'expressions.js', 'hand-presets.js', 'conversation-state.js',
      // 身份与长期记忆必须在 agent-runtime.js 之前加载：运行时要读 window.POSA_IDENTITY。
      'motion/memory.js',
      'agent-policy.js', 'retrieve-poses.js', 'pose-title.js',
      // 摄影美姿检索器：必须在 device-bridge.js 之前加载（device-bridge 调它算候选）。
      'photo-retrieval.js',
      // 姿势库插件：提供抽签/翻页/按编号取三个通道（AI 自己能调）。
      'pose-library-plugin.js',
      // ai-protocol.js 是 provider 注册表 / 分层超时 / SSE 解析的唯一真源，
      // 必须在 api-contract.js 之前加载（api-contract 直接读 globalThis.POSA_AI_PROTOCOL）。
      'ai-protocol.js', 'agent-context.js', 'api-contract.js', 'motion/request-constraints.js','agent-runtime.js',
      // 隐私闸门必须在 device-bridge.js 之前：出网口统一在这里拦。
      'local-data.js','ai-consent.js','device-bridge.js','ai-report-ui.js',
      'session-recorder.js', 'download-notice.js', 'arm-aim.js', 'settings-ui.js',
      // 赛博镜子必须先于 pose-only.js 加载：pose-only 在挂载角色时就会 installMirror()，
      // 顺序反了镜子就没有宿主，bodyState() 只会返回 null。
      'motion/mirror.js',
      // 内部测试版才带的模块（联网搜索 / 统一权限层 / Harness 接口预留）。
      // 只能出现一次：重复加载会在 pose-only 之后把联网代理状态重置掉。
      ...editionFiles,
      // 首次启动的使用条款门槛：状态模块 + 界面模块，必须在 pose-only.js 之前，
      // 否则 pose-only 启动时还没法判断「用户是否已同意」。
      'app-agreement.js', 'agreement-gate.js',
      'pose-only.js', 'character-page.js', 'photography-gallery.js',
    ].concat(motionModules).map(name => name === 'settings-ui.js'
      ? 'window.POSA_ZH_TW = ' + fs.readFileSync(path.join(dir, 'settings-zh-TW.json'), 'utf8') + ';\n'
        + fs.readFileSync(path.join(dir, name), 'utf8')
      : fs.readFileSync(path.join(dir, name), 'utf8')).join('\n'));

let html = fs.readFileSync(path.join(harness, 'index.template.html'), 'utf8').replace(/\r\n/g, '\n');
function cut(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  if (a < 0 || b < a) throw new Error('Template changed: ' + start);
  html = html.slice(0, a) + html.slice(b);
}
cut('    <div class="motion" id="motion"', '  </main>');
cut('<div class="sheet" id="sheet-actions"', '<div class="sheet" id="sheet-settings"');
cut('    <div class="sheet-body legacy-box"', '  </div>\n</div>');
cut('<div class="sheet" id="sheet-library"', '<div class="sheet" id="sheet-settings"');
cut('        <button class="menu-row" id="btn-undo"', '      </div>');
cut('      <p class="sheet-note">接入任意', '    </div>\n  </div>\n</div>');
// 权限与联网两个档位：**两版都注入**（2.0.2 起正式版也必须有授权入口）。
// 运行时代码对这些 id 仍有存在性兜底，缺元素时只是不显示，不报错。
const permissionSettings = `
      <label class="field"><span data-i18n="execution">执行权限</span><select id="set-permission"><option value="full">完整权限</option><option value="read-only">只读（可读可测，写入与求解被挡）</option><option value="off">关闭（除只读观察外一律拒绝）</option></select></label>
      <label class="field"><span data-i18n="web">联网搜索</span><select id="set-web-mode"><option value="auto">自动（直接联网）</option><option value="confirm">每次询问</option><option value="off">关闭（不发任何网络请求）</option></select></label>
      <p class="sheet-note small" id="permission-state" role="status"></p>`;
// 模型目录说明行：**两版都有** —— 视觉能力判断依赖它，用户也得看得见这些 id 是从哪来的。
const internalCatalog = `<p class="sheet-note small" id="model-catalog-state" role="status"></p>`;
const escapeHtml = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const thirdPartyLicenses = [
  ['Three.js', path.resolve(path.dirname(require.resolve('three')), '../LICENSE')],
  ['Instrument Sans', path.join(dir, 'licenses/Instrument-Sans-OFL.txt')],
  ['Instrument Serif', path.join(dir, 'licenses/Instrument-Serif-OFL.txt')],
];
const thirdPartyNotices = '<template id="posa-third-party-notices">' + thirdPartyLicenses.map(([name, file]) =>
  '<section><h2>' + name + '</h2><pre>' + escapeHtml(fs.readFileSync(file, 'utf8').trimEnd()) + '</pre></section>'
).join('') + '</template>';
const readingText = text => escapeHtml(text)
  .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  .replace(/\*([^*]+)\*/g, '<em>$1</em>');
function readingArticle(section, locale, copy) {
  const rows = copy.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const title = rows.shift();
  if (!title?.startsWith('# ')) throw new Error('Missing settings article title: ' + section + '/' + locale);
  const html = ['<h3 id="' + section + '-title">' + readingText(title.slice(2)) + '</h3>'];
  let inList = false;
  for (const line of rows) {
    if (line.startsWith('- ')) {
      if (!inList) html.push('<ul>');
      html.push('<li>' + readingText(line.slice(2)) + '</li>');
      inList = true;
      continue;
    }
    if (inList) html.push('</ul>');
    inList = false;
    if (line.startsWith('### ')) html.push('<p class="vision-lead"><strong>' + readingText(line.slice(4)) + '</strong></p>');
    else if (line.startsWith('## ')) html.push('<h4>' + readingText(line.slice(3)) + '</h4>');
    else if (line === '---') html.push('<hr>');
    else html.push('<p>' + readingText(line) + '</p>');
  }
  if (inList) html.push('</ul>');
  return '<article class="settings-vision" lang="' + locale + '" aria-labelledby="' + section + '-title">' + html.join('\n') + '</article>';
}
// ---- 法律文档（隐私政策 / 用户协议）：按语言装载，构建期转成 HTML ----
// 文件：legal/<locale>.md，里面用 <!-- doc: privacy --> / <!-- doc: terms --> 分两篇。
function legalHtml(md) {
    const esc = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
const out = [];
  let inList = false, inTable = false, inHead = false;
  const flushList = () => { if (inList) { out.push('</ul>'); inList = false; } };
  const flushTable = () => { if (inTable) { out.push(inHead ? '</thead>' : ''); out.push(inHead ? '<tbody>' : ''); out.push('</tbody></table>'); inTable = false; inHead = false; } };
  for (const raw of String(md || '').split('\n')) {
    const line = raw.trim();
    if (!line) { flushList(); flushTable(); continue; }
    if (line.startsWith('|')) {
      const cells = line.split('|').slice(1, -1).map(cell => esc(cell.trim()));
      if (cells.every(cell => /^:?-{2,}:?$/.test(cell))) continue;
      if (!inTable) { out.push('<table class="legal-table"><thead><tr>' + cells.map(cell => '<th>' + cell + '</th>').join('') + '</tr></thead><tbody>'); inTable = true; inHead = true; }
      else out.push('<tr>' + cells.map(cell => '<td>' + cell + '</td>').join('') + '</tr>');
      continue;
    }
    flushTable();
    if (line.startsWith('- ')) { if (!inList) { out.push('<ul>'); inList = true; } out.push('<li>' + esc(line.slice(2)) + '</li>'); continue; }
    flushList();
    if (line.startsWith('### ')) out.push('<p class="vision-lead"><strong>' + esc(line.slice(4)) + '</strong></p>');
    else if (line.startsWith('## ')) out.push('<h4>' + esc(line.slice(3)) + '</h4>');
    else if (line.startsWith('# ')) out.push('<h3>' + esc(line.slice(2)) + '</h3>');
    else if (line.startsWith('> ')) out.push('<p class="legal-note">' + esc(line.slice(2)) + '</p>');
    else out.push('<p>' + esc(line) + '</p>');
  }
  flushList(); flushTable();
  return out.join('\n');
}
function readingLegal() {
  const legalDir = path.join(dir, 'legal');
  if (!fs.existsSync(legalDir)) return {};
  const docs = {};
  for (const file of fs.readdirSync(legalDir).filter(name => name.endsWith('.md'))) {
    const locale = file.replace(/\.md$/, '');
    const parts = {};
    let current = null;
    for (const line of fs.readFileSync(path.join(legalDir, file), 'utf8').split('\n')) {
      const match = /^<!--\s*doc:\s*([a-z-]+)\s*-->$/.exec(line.trim());
      if (match) { current = match[1]; parts[current] = []; continue; }
      if (current) parts[current].push(line);
    }
    docs[locale] = { privacy: legalHtml((parts.privacy || []).join('\n')), terms: legalHtml((parts.terms || []).join('\n')) };
  }
  return docs;
}
function readingPanel(section) {
  const chinese = fs.readFileSync(path.join(dir, 'settings-' + section + '.md'), 'utf8');
  const traditional = fs.readFileSync(path.join(dir, 'settings-' + section + '.zh-TW.md'), 'utf8');
  const templates = [['zh-CN', chinese], ['zh-TW', traditional],
    ...Object.entries(readingLocales).map(([locale, pages]) => [locale, pages[section]])];
  return '<section class="settings-section" data-settings-section="' + section + '" data-reading-locale="zh-CN" hidden>' +
    readingArticle(section, 'zh-CN', chinese) + '</section>\n' +
    templates.map(([locale, copy]) => '<template data-reading-section="' + section + '" data-reading-locale="' + locale + '">' +
      readingArticle(section, locale, copy) + '</template>').join('\n');
}
html = html
  .replace('<h2>设置</h2>', '<h2 data-i18n="settings">设置</h2>')
  .replace('<h2>菜单</h2>', '<button id="btn-settings" class="gallery-settings"><span data-i18n="settings">设置</span> <span aria-hidden="true">↗</span></button>')
  .replace('<div class="menu-list">', `<div id="library-list" class="pose-gallery">
        <p id="library-empty" class="sheet-empty">点右上角爱心，把喜欢的姿势放在这里。</p>`)
  .replace('id="btn-menu" aria-label="菜单"', 'id="btn-menu" aria-label="打开收藏姿势"')
  .replace('    </div>\n  </div>\n</div>\n\n<div class="toast"', `      <div class="settings-layout">
      <nav class="settings-nav" aria-label="Settings sections">
        <button type="button" data-settings-tab="models" data-i18n="models">模型与服务</button>
        <button type="button" data-settings-tab="language" data-i18n="language">语言</button>
        <button type="button" data-settings-tab="idle" data-i18n="idleMotion">待机动作</button>
        <button type="button" data-settings-tab="testing" data-i18n="testing">测试反馈</button>
        <button type="button" data-settings-tab="version" data-i18n="versionUpdates">版本与更新</button>
        <button type="button" data-settings-tab="guide" data-i18n="userGuide">使用指南</button>
        <button type="button" data-settings-tab="vision" data-i18n="ourVision">我们的愿景</button>
        <button type="button" data-settings-tab="privacy" data-i18n="privacy">隐私与协议</button>
      </nav>
      <div class="settings-content">
      <section class="settings-section" data-settings-section="models">
      <h3 data-i18n="models">模型与服务</h3>
      <label class="field"><span data-i18n="provider">API 服务商</span><select id="set-provider"></select></label>
      <label class="field"><span>${beta?'内测邀请链接':'API Key'}</span><input id="set-key" type="password" autocomplete="off" spellcheck="false"></label>
      <p class="sheet-note small" id="key-state" role="status"></p>
      <!-- 模型清单**不写死**：选项全部来自 /api/models 动态发现（正式版也有目录说明行） -->
      <label class="field"><span data-i18n="aiModel">AI 模型</span><select id="set-ai-model"><option value="">正在读取可用模型…</option></select></label>
      ${internalCatalog}
      <label class="field"><span data-i18n="modelId">手动添加模型 ID</span><input id="set-custom-model" type="text" autocomplete="off" spellcheck="false"></label>
      <label class="field"><span data-i18n="effort">复杂任务思考强度</span><select id="set-ai-effort"><option value="high">深度思考</option><option value="low">快速思考</option><option value="off">不思考</option></select></label>
      <label class="feedback-toggle"><input id="set-ai-vision" type="checkbox" checked><span data-i18n="vision">允许发送角色截图进行视觉检查</span></label>${permissionSettings}

      <div class="sheet-actions">
        <button class="primary" id="btn-save-settings" data-i18n="save">保存</button>
        <button class="ghost" id="btn-clear-settings"${beta?'':' data-i18n="clear"'}>${beta?'清除邀请':'清除 Key'}</button>
      </div>
      <p class="sheet-note small" id="settings-state" role="status"></p>
      <div class="settings-import">
        <h4 data-i18n="character">角色模型</h4>
        <label class="ghost" for="settings-character-file" data-i18n="import">导入 GLB</label>
        <input id="settings-character-file" type="file" accept=".glb,model/gltf-binary" class="settings-file">
        <p class="sheet-note small" id="settings-import-state" role="status"></p>
      </div>
      </section>
      <section class="settings-section" data-settings-section="privacy" hidden>
        <h3 data-i18n="privacy">隐私与协议</h3>
        <p class="sheet-note small" id="privacy-agreement-state" role="status"></p>
        <p class="sheet-note small" id="privacy-consent-state" role="status"></p>
        <p class="sheet-note small" data-i18n="privacyTransport"></p>
        <button class="ghost" id="btn-privacy-terms" data-i18n="agreementTitle">使用条款与隐私政策</button>
        <div class="sheet-actions">
          <button class="ghost" id="btn-privacy-withdraw" data-i18n="withdrawConsent">撤回 AI 同意</button>
          <button class="ghost" id="btn-privacy-clear-memory" data-i18n="clearMemory">清除 AI 记忆</button>
          <button class="ghost" id="btn-privacy-clear-all" data-i18n="privacyClear">清除 Posa 本地记录</button>
        </div>
        <p class="sheet-note small" data-i18n="privacyScope"></p>
        <div class="sheet-actions">
          <button class="ghost" id="btn-privacy-key-settings" data-i18n="privacyKeySettings">管理 API Key</button>
          <button class="ghost" id="btn-privacy-restart" data-i18n="privacyRestart" hidden>重新打开 Posa</button>
        </div>
        <p class="sheet-note small" id="privacy-action-state" role="status" aria-live="polite"></p>
        <div class="legal-tabs" role="tablist">
          <button type="button" class="legal-tab is-active" data-legal-tab="privacy" role="tab" data-i18n="legalPrivacy">隐私政策</button>
          <button type="button" class="legal-tab" data-legal-tab="terms" role="tab" data-i18n="legalTerms">用户协议</button>
        </div>
        <article class="legal-doc" id="legal-doc" tabindex="0"></article>
      </section>
      <section class="settings-section" data-settings-section="language" hidden>
        <h3 data-i18n="language">语言</h3>
        <label class="field"><span data-i18n="appLanguage">界面语言</span><select id="set-language"><option value="auto" data-i18n="auto">跟随系统</option><option value="zh-CN">简体中文</option><option value="zh-TW">繁體中文</option><option value="en">English</option><option value="ja">日本語</option><option value="es">Español</option><option value="fr">Français</option><option value="ko">한국어</option><option value="de">Deutsch</option><option value="pt-BR">Português (BR)</option><option value="ru">Русский</option><option value="it">Italiano</option></select></label>
      </section>
      <section class="settings-section" data-settings-section="idle" hidden>
        <h3 data-i18n="idleMotion">待机动作</h3>
        <label class="field"><span data-i18n="idleStyle">动作风格</span>
          <select id="set-idle-style" aria-describedby="idle-style-description">
            <option value="gentle" data-i18n="gentle">温柔</option>
            <option value="cute" data-i18n="cute">可爱</option>
            <option value="dance" data-i18n="dance">舞动</option>
          </select>
        </label>
        <p id="idle-style-description" class="settings-idle-description" data-i18n="danceDescription"></p>
      </section>
      <section class="settings-section" data-settings-section="testing" hidden>
        <h3 data-i18n="testing">测试反馈</h3>
        <p class="sheet-note small" id="build-edition" role="status"></p>
        <label class="feedback-toggle"><input id="test-recording" type="checkbox"><span data-i18n="record">记录使用测试数据</span></label>
        ${beta ? '<p>内测默认在本机记录指令、回复及测试截图。你可以随时关闭记录。仅在你主动导出和分享时，测试记录才离开设备。AI 聊天请求和你提交的照片会经内测服务转发给模型服务商。</p>' : ''}
        <p class="sheet-note small" data-i18n="recordNote">本机记录指令、角色截图和执行结果。使用导出可分享反馈。</p>
        <div class="sheet-actions"><button class="ghost" id="btn-new-test-session" data-i18n="newTest">开始新一轮测试</button><button class="ghost" id="btn-export-feedback" data-i18n="export">导出本轮新记录</button></div>
        <p class="sheet-note small" id="test-record-count" role="status"></p>
      </section>
      <section class="settings-section settings-version" data-settings-section="version" hidden>
        <h3 data-i18n="versionUpdates">版本与更新</h3>
        <div class="version-summary">
          <span class="version-app-name">Posa</span>
          <strong id="version-number"></strong>
          <span class="version-channel" data-i18n="testRelease">测试版</span>
        </div>
        <dl class="version-details">
          <div><dt data-i18n="currentVersion">当前版本</dt><dd id="version-current"></dd></div>
          <div><dt data-i18n="buildDate">构建日期</dt><dd id="version-date"></dd></div>
          <div><dt data-i18n="buildNumber">构建编号</dt><dd id="version-build"></dd></div>
        </dl>
        <div class="sheet-actions version-actions">
          <button type="button" class="primary" id="btn-check-update" data-i18n="checkUpdates">检查更新</button>
          <button type="button" class="ghost" id="btn-copy-version" data-i18n="copyVersion">复制版本信息</button>
        </div>
        <p class="sheet-note small" id="version-update-state" role="status" aria-live="polite"></p>
        <div class="version-notes">
          <h4 data-i18n="releaseIntroduction">版本介绍</h4>
          <p data-i18n="releaseOverview"></p>
          <h4 data-i18n="releaseChanges">本次更新</h4>
          <ul>
            <li data-i18n="releaseNaming"></li>
            <li data-i18n="releasePlanning"></li>
            <li data-i18n="releaseReference"></li>
            <li data-i18n="releaseDialogue"></li>
          </ul>
        </div>
      </section>
      ${readingPanel('guide')}
      ${readingPanel('vision')}
      </div>
      </div>
    </div>
  </div>
</div>

<div class="toast"`)
  .replace('id="btn-library" aria-label="收藏"', 'id="btn-library" aria-label="收藏当前姿势" aria-pressed="false"')
  .replace('说一个姿势，或挑一段动作。', '输入要摆的姿势')
  .replace('例如「慵懒地站着，左手扶腰，头微微低下」', '例如「抬左手，再歪头」')
  .replace('<input id="prompt"', `<input id="chat-image" type="file" accept="image/*" hidden>
      <button type="button" id="btn-chat-image" aria-label="从相册选图" title="从相册选图">
        <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><circle cx="9" cy="9.5" r="1.5"/><path d="m4 16 4-4 4 4 4-5 4.5 5"/></svg>
      </button>
      <input id="prompt"`)
  .replace('<div class="empty-hint" id="empty-hint">', '<div class="empty-hint" id="empty-hint" hidden>')
  // Both editions expose cancellation while a request is active.
  .replace('<div class="chat" id="chat" aria-live="polite"></div>', `<button type="button" class="chat-fold" id="btn-chat-fold" aria-controls="chat-history" aria-expanded="true" hidden>
      <span data-i18n="collapseChat">收起聊天</span><span data-i18n="expandChat">展开聊天</span>
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
    </button>
    <div id="chat-history">
      <div class="chat-status" id="chat-status" hidden role="status" aria-live="polite"></div>
      <div class="chat" id="chat" aria-live="polite"></div>
    </div>
    <div class="chat-thinking" id="chat-thinking" hidden role="status" aria-live="polite">
      <span class="thinking-pulse" aria-hidden="true"></span>
      <span class="thinking-text" id="chat-thinking-text">连接中…</span>
      <button type="button" class="thinking-cancel" id="btn-cancel" aria-label="取消本次请求">取消</button>
    </div>`);
const icon = fs.readFileSync(path.join(dir,'brand/posa-icon-128.png')).toString('base64');
html=html.replaceAll('Posa 1.1','Posa '+release.version)
  .replace('<title>posa.</title>', '<title>Posa '+release.version+'</title><link rel="icon" type="image/png" href="data:image/png;base64,'+icon+'">');
html = html.replace('<canvas id="hud"></canvas>', `<div id="pose-preview" class="pose-preview">
      <div class="launch-brand" aria-hidden="true">posa<span>.</span></div>
      <div id="pose-status" role="status">正在载入角色</div>
    </div>`)
  .replace('<div class="stage-tools" id="stage-tools">', '<div class="stage-tools" id="stage-tools"><button class="cam-btn" id="btn-idle" title="回到可爱待机状态" aria-pressed="true">待机</button>')
  .replace('<style>__STYLES__</style>', '<style>__STYLES__\n#gl{width:100%;height:100%;touch-action:none}#btn-library[aria-pressed=true] svg{fill:currentColor;color:var(--heart)}</style>');
html = html.replace('content="#fbfbfa"', 'content="#F3F6FC"');
html = html.replace('</style>', ['gallery.css','character-page.css','gallery-minimal.css','settings-ui.css','chat-ux.css'].map(file => fs.readFileSync(path.join(dir,file),'utf8')).join('\n') + '</style>');
html = html.replace('<script>__SCRIPT__</script>',thirdPartyNotices+'<script>__SCRIPT__</script>');
const fontManifest = JSON.parse(fs.readFileSync(path.join(harness, 'fonts/manifest.json'), 'utf8'));
const fontCss = fontManifest.fonts.map(font => {
  const bytes = fs.readFileSync(path.join(harness, font.file)).toString('base64');
  return `@font-face{font-family:"${font.family}";font-style:${font.style};font-weight:${font.weight};src:url(data:font/woff2;base64,${bytes}) format("woff2")}`;
}).join('\n');
const css = fs.readFileSync(path.join(harness, 'styles.css'), 'utf8').replace('/*__FONTS__*/', () => fontCss);
const vendor = await bundle({entryPoints:[path.join(harness, 'src/three-entry.js')],bundle:true,minify:true,format:'iife',write:false});
const code = [vendor.outputFiles[0].text, 'window.PF_CLIPS={};window.PF_ASSET_GLB=' + JSON.stringify('data:model/gltf-binary;base64,' + modelBytes.toString('base64')) + ';', application].join('\n');
html = html.replace('__STYLES__', () => css).replace('__SCRIPT__', () => code.replace(/<\/script/gi, '<\\/script'));
fs.mkdirSync(path.dirname(htmlOutput), {recursive:true});
fs.writeFileSync(htmlOutput, html);
console.log('Built', htmlOutput);
