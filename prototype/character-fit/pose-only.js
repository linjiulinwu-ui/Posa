(() => {
  const { THREE: T, GLTFLoader } = window.PF.Three;
  // 诊断开关：默认关闭，需要排查时在控制台执行
  //   window.__POSA_DEBUG_RENDER__ = true;  写骨数量/缺失骨名/画面实测
  //   window.POSA_DEBUG_BONES = true;       骨骼静止姿态三方对比
  // 交付版本保持关闭，避免每帧控制台噪音。
  window.__POSA_DEBUG_RENDER__ = false;
  window.POSA_DEBUG_BONES = false;
  const el = id => document.getElementById(id);
  // 联网搜索的传输通道：浏览器没有原生桥时走同源的本机服务端代理（Key 只在服务端）；
  // 有原生桥时由 web-search.js 自己走原生动作，绝不把凭据交给页面。
  if (window.POSA_WEB_SEARCH && typeof window.POSA_WEB_SEARCH.setProxy==='function'
      && !(window.FigureNative && typeof window.FigureNative.request==='function')
      && /^https?:$/.test(location.protocol) && location.origin && location.origin!=='null') {
    window.POSA_WEB_SEARCH.setProxy(location.origin);
  }
  const canvas = el('gl');
  const preview = el('pose-preview');
  const status = el('pose-status');
  const storageKey = 'posa.fit.static-poses.v1';
  const library = window.POSA_STILLS;
  const presets = new Map(library.poses.map(entry=>[entry.id,entry]));
  // 摄影美姿库（语义库）也进 presets —— 模型用 presetId 落地时，
  // 这里必须能按 id 找到对应的**可执行配方**。
  //
  // 四种配方各有**明确**的执行路径，互不混淆：
  //   verified-rig      → rig 通道：整体应用**原始骨骼数据**（recipe.rigModelId 指向原库条目）
  //   authored-controls → controls 通道：手写精确角
  //   semantic-intent   → Motion Core 求解器（手要到位的美姿）+ baseControls 基础姿态
  //   action            → 动作通道（标定动作）
  //
  // 旧实现有三个错误（2026-11-14 实测：203 个不同 ID 的正面截图只有 69 种画面内容，
  // 其中 134 张完全相同，且这 134 个 ID 全部是 verified-rig）：
  //   ① verified-rig 把 rig 设成 null —— 原始骨骼数据直接被丢掉；
  //   ② presets.set 覆盖了旧库同 ID 对象 —— 旧库里带 rig 的那条被顶掉；
  //   ③ 没有通过 recipe.rigModelId 取回原始骨骼。
  // 结果：这些条目执行时既没有 rig 也没有 controls → 什么都没做 → 画面停在默认站姿。
  // 修法：verified-rig 必须**从原库取回 rig**；取不到就明确失败，
  // 不许用近似 controls 顶替（也不许重置站姿后算成功）。
  const photoLibrary=window.POSA_PHOTO_LIBRARY&&window.POSA_PHOTO_LIBRARY.entries?window.POSA_PHOTO_LIBRARY.entries:[];
  const libraryPoseById=new Map(library.poses.map(p=>[p.id,p]));
  function auditedPreset(entry) {
    if(!entry||entry.status!=='ready')return null;
    const preset=libraryPoseById.get(entry.legacyId);
    if(!preset||preset.curation?.status==='quarantined'||preset.rig&&currentRig!=='makehuman')return null;
    return {...preset,id:entry.id,label:entry.label};
  }
  const photoRecipeIssues=[];
  for(const entry of photoLibrary){
    const recipe=entry.body&&entry.body.recipe;
    if(!recipe){photoRecipeIssues.push({id:entry.id,issue:'recipe-missing'});continue;}
    const kind=recipe.kind;
    const common={
      id:entry.id, label:entry.label, tags:entry.tags||[],
      clip:entry.clip||null, category:'photo',
      photoEntry:entry, photoRecipe:recipe, photoRecipeKind:kind,
      curation:{status:'candidate',requirements:entry.props&&entry.props.required&&entry.props.required.length?['prop-not-in-scene']:[],review:'pending'},
    };
    if(kind==='verified-rig'){
      // **保留真实 rig、codec 与来源信息**：rig 是 base64 骨骼表，codec 在 library.rigCodec。
      const rigModelId=recipe.rigModelId||entry.id;
      const src=libraryPoseById.get(rigModelId);
      if(!src||!src.rig){
        presets.set(entry.id,Object.assign({},common,{rig:null,photoRecipeError:{code:'rig-source-missing',rigModelId:rigModelId}}));
        photoRecipeIssues.push({id:entry.id,issue:'rig-source-missing',rigModelId:rigModelId});
        continue;
      }
      presets.set(entry.id,Object.assign({},src,common,{
        id:entry.id,
        label:entry.label||src.label,
        originalLabel:src.label,
        photoLabel:entry.label,
        // 原库的 controls 是 rig 的近似反解索引（重放平均偏 31°），
        // 只作为参考信息保留；执行时走 rig 通道，不会被当成精确角用。
        controls:src.controls||{},
        rig:src.rig,
        photoRigSource:rigModelId,
      }));
      continue;
    }
    if(kind==='semantic-intent'){
      const intent=recipe.intent||{};
      presets.set(entry.id,Object.assign({},common,{
        controls:recipe.baseControls||{},
        // 基础姿态与语义目标必须一起执行，不能只取 goals/locks（旧实现丢了 baseControls）。
        photoSemantic:{goals:intent.goals||[],locks:intent.locks||[],baseControls:recipe.baseControls||{}},
        rig:undefined,
      }));
      continue;
    }
    if(kind==='action'){
      presets.set(entry.id,Object.assign({},common,{
        controls:recipe.controls||{},
        action:recipe.action||recipe.actionName||null,
        rig:undefined,
      }));
      continue;
    }
    if(kind==='authored-controls'||kind==='controls'){
      const controlMap=recipe.controls||recipe.baseControls||{};
      presets.set(entry.id,Object.assign({},common,{controls:controlMap,rig:undefined}));
      continue;
    }
    // 不认识的配方类型 → 明确记为问题，执行时失败，不静默当空姿势。
    presets.set(entry.id,Object.assign({},common,{rig:undefined,photoRecipeError:{code:'recipe-kind-unsupported',kind:kind}}));
    photoRecipeIssues.push({id:entry.id,issue:'recipe-kind-unsupported',kind:kind});
  }
  window.POSA_PHOTO_RECIPE_ISSUES=photoRecipeIssues;
  const decodedRigs=new Map();
  const seenIds=[],seenClips=[],seenFamilies=[];
  let retrievalTurn=0;
  const editing={side:'right',kind:'arm',activeHands:['right'],lastOffset:[.05,0,0]};
  function decodeRig(preset) {
    if(decodedRigs.has(preset.id)) return structuredClone(decodedRigs.get(preset.id));
    const codec=library.rigCodec,bytes=Uint8Array.from(atob(preset.rig),c=>c.charCodeAt(0));
    if(!codec || bytes.length!==codec.bones.length*6) throw Error('姿势骨骼数据不完整');
    const view=new DataView(bytes.buffer),axes=[[0,0,1],[1,0,0],[0,1,0]],result={};
    codec.bones.forEach((name,i)=>{result[name]=axes.map((axis,j)=>[axis,view.getInt16(i*6+j*2,true)/codec.degreesScale]);});
    if(decodedRigs.size>=50)decodedRigs.delete(decodedRigs.keys().next().value);
    decodedRigs.set(preset.id,result);return structuredClone(result);
  }
  const scene = new T.Scene();
  scene.background = new T.Color(0xf3f6fc);
  const camera = new T.PerspectiveCamera(30, 1, .01, 100);
  const modelRoot = new T.Group();
  const bones = new Map();
  const fingerAxes=new Map();
  // ---- 骨骼别名映射 --------------------------------------------------
  // 姿势系统的控制项是按鱼鱼（MakeHuman）骨架命名写的：J_Bip_C_Hips / J_Bip_L_UpperLeg …
  // 名单里的五个 Tripo 角色是 Mixamo 骨架：mixamorig:Hips / mixamorig:LeftUpLeg …
  // 以前两者直接对不上，控制项写进 pose 表后被快照丢弃，角色纹丝不动，
  // 但界面仍然回「已摆好」——这就是「说谎」的根源。
  // 现在所有逻辑骨名都要经过 resolveBone() 翻译成当前角色真实存在的骨骼；
  // 翻译不到就如实报「该角色骨骼不支持这条指令」。
  const boneAlias = new Map();   // 逻辑骨名 -> 真实骨名
  // Mixamo 骨名后缀表。注意：three.js 的 GLTFLoader 会把节点名里的 ':' 等字符去掉
  // （mixamorig:Hips -> mixamorigHips），所以这里按「后缀」去场景里找真实骨名，
  // 而不是写死带冒号的名字。
  const MIXAMO_SUFFIX = {
    'J_Bip_C_Hips':'Hips', 'J_Bip_C_Spine':'Spine',
    'J_Bip_C_Chest':'Spine1', 'J_Bip_C_UpperChest':'Spine2',
    'J_Bip_C_Neck':'Neck', 'J_Bip_C_Head':'Head',
    'J_Bip_L_Shoulder':'LeftShoulder', 'J_Bip_R_Shoulder':'RightShoulder',
    'J_Bip_L_UpperArm':'LeftArm', 'J_Bip_R_UpperArm':'RightArm',
    'J_Bip_L_LowerArm':'LeftForeArm', 'J_Bip_R_LowerArm':'RightForeArm',
    'J_Bip_L_Hand':'LeftHand', 'J_Bip_R_Hand':'RightHand',
    'J_Bip_L_UpperLeg':'LeftUpLeg', 'J_Bip_R_UpperLeg':'RightUpLeg',
    'J_Bip_L_LowerLeg':'LeftLeg', 'J_Bip_R_LowerLeg':'RightLeg',
    'J_Bip_L_Foot':'LeftFoot', 'J_Bip_R_Foot':'RightFoot',
    'J_Bip_L_ToeBase':'LeftToeBase', 'J_Bip_R_ToeBase':'RightToeBase',
  };
  for (const side of ['L','R']) for (const finger of ['Thumb','Index','Middle','Ring','Little']) {
    const mixSide = side === 'L' ? 'Left' : 'Right';
    const mixFinger = finger === 'Little' ? 'Pinky' : finger;
    for (let j = 1; j <= 3; j++) {
      MIXAMO_SUFFIX['J_Bip_'+side+'_'+finger+j] = mixSide+'Hand'+mixFinger+j;
    }
  }
  function buildBoneAlias() {
    boneAlias.clear();
    const names = [...bones.keys()];
    const hasMakeHuman = names.some(n => n === 'J_Bip_C_Hips');
    const mixNames = names.filter(n => /mixamorig/i.test(n));
    if (hasMakeHuman) {
      for (const n of names) if (n.startsWith('J_Bip_')) boneAlias.set(n, n);
      return 'makehuman';
    }
    if (mixNames.length) {
      for (const [logical, suffix] of Object.entries(MIXAMO_SUFFIX)) {
        const hit = mixNames.find(n => n === 'mixamorig'+suffix)
          || mixNames.find(n => n === 'mixamorig:'+suffix)
          || mixNames.find(n => n.endsWith(suffix));
        if (hit) boneAlias.set(logical, hit);
      }
      return 'mixamo';
    }
    // 未知骨架：按名字里的语义词猜，能对上几个算几个，其余一律如实报不支持。
    const guess = [
      [/^J_Bip_C_Hips$/i, /^(?:.*:)?Hips$|^(?:.*:)?Root$/i],
      [/^J_Bip_C_Spine$/i, /^(?:.*:)?Spine$/i],
      [/^J_Bip_C_Chest$/i, /^(?:.*:)?Spine1$/i],
      [/^J_Bip_C_UpperChest$/i, /^(?:.*:)?Spine2$/i],
      [/^J_Bip_C_Neck$/i, /^(?:.*:)?Neck$/i],
      [/^J_Bip_C_Head$/i, /^(?:.*:)?Head$/i],
    ];
    for (const [logical, pattern] of guess) {
      const hit = names.find(n => pattern.test(n));
      if (hit) boneAlias.set(logical, hit);
    }
    return 'unknown';
  }
  // 逻辑骨名 -> 真实骨名；当前角色没有这根骨时返回 null（上层据此如实反馈）。
  function resolveBone(logical) {
    if (!logical) return null;
    if (bones.has(logical)) return logical;
    if(logical.startsWith('mixamorig:') && bones.has(logical.replace('mixamorig:','mixamorig')))return logical.replace('mixamorig:','mixamorig');
    const mapped = boneAlias.get(logical);
    return mapped && bones.has(mapped) ? mapped : null;
  }
  // 把一张「逻辑骨名 -> 旋转」表翻译成当前角色的真实骨名表。
  function translatePoseTable(table) {
    const out = {}, missing = [], ignoredNeutral = [];
    for (const [name, rows] of Object.entries(table || {})) {
      const actual = resolveBone(name);
      if (!actual) {
        const neutral=semanticRows(rows).every(([,degrees])=>Number.isFinite(degrees)&&Math.abs(degrees)<1e-6);
        (neutral?ignoredNeutral:missing).push(name);
        continue;
      }
      out[actual] = rows;
    }
    return { pose: out, missing, ignoredNeutral };
  }
  // 角色档案里的骨名也是鱼鱼的 J_Bip_*；换角色时按当前骨骼翻译一份。
  // 翻译不到的部位直接不写进档案，调用方据此判定「这个角色做不了」。
  function currentProfile() {
    const base = window.POSA_CHARACTER_PROFILE;
    if (!base) return null;
    const chains = {}, palms = {};
    for (const [side, chain] of Object.entries(base.limbChains || {})) {
      const upper = resolveBone(chain.upper), lower = resolveBone(chain.lower), hand = resolveBone(chain.hand);
      if (upper && lower && hand) chains[side] = { upper, lower, hand };
    }
    for (const [side, frame] of Object.entries(base.palmFrames || {})) {
      const index = resolveBone(frame.index), middle = resolveBone(frame.middle), little = resolveBone(frame.little);
      if (index && middle && little) palms[side] = { index, middle, little, normalSign: frame.normalSign };
    }
    const aimFrameBone = resolveBone(base.aimFrameBone);
    return { ...base, limbChains: chains, palmFrames: palms, aimFrameBone };
  }
  // 灯光强度可用 URL 参数临时覆盖，便于不重新打包就调参：
  //   ?expo=0.95&hemi=0.6&key=1.3&rim=0.45&fill=0.25&env=0.4
  const queryParams = new URLSearchParams(location.search);
  const num = (name, fallback) => {
    const v = parseFloat(queryParams.get(name));
    return Number.isFinite(v) ? v : fallback;
  };
  const pose = {};
  let framingCenter=null;
  // 视图平移：放大后要把镜头移到脸 / 手 / 腰，只缩放是不够的。
  // pan 是以角色身高为单位的镜头目标点偏移，不会改动模型或骨架。
  let pan=new T.Vector3(0,0,0);
  let referenceContext=null;
  let activeExpression='neutral',activeExpressionData=null;
  function setExpression(id,paint=true){
    if(!window.POSA_EXPRESSIONS.presets.some(p=>p.id===id))id='neutral';
    // 只有接入表情形变资产的角色才有表情能力；其它角色如实说「不支持」，不假装应用成功。
    if(id!=='neutral'&&currentCharacter&&currentCharacter.rig!=='makehuman'){
      return {id:'neutral',label:'自然',weights:{},source:'unsupported',morphChannels:0,morphBindings:0,missingMorphs:[]};
    }
    const value=window.POSA_EXPRESSIONS.apply(model,id);activeExpression=id;activeExpressionData=value;if(paint){updateHeart();render();}return value;}
  let renderer, model, height, ready = false, contextLost = false, manualPreview = false, activeMotionEntry = null;
  let currentCharacter = null;        // { id, displayName, rig, assetVersion }
  let currentRig = 'makehuman';      // 以实际挂载骨骼判定，不信任档案里写的 rig
  let currentAssetBytes = null;      // 当前角色资产字节：语义执行器要按同一份骨架求解
  let characterMixer = null;          // 自带动作播放（Mixamo 角色）
  let characterAction = null;
  let characterFrame = 0;
  let characterClips = [];            // 自带动作片段：停播后还能再放回来
  let idle = true, idleFrame = 0, pending = false, lastIdlePaint=0;
  let pendingAgentRequest=null;
  let poseName = '';
  let remote = false;
  let apiProvider = 'deepseek';
  let lastReply = '';
  // 当前这一轮的用户原话 —— 用来核对「模型自己发明的锁」是不是用户真要求的。
  let currentRequestText = '';
  // ---- 锁的来源标记 ------------------------------------------------------
  // 锁（world-position）分两种来源：
  //   'user' —— 用户原话里点名了要保留的部位；
  //   'ai'   —— 模型自己加的（用户从没提过）。
  // 模型自造的锁**照常执行**（它可能是模型基于上下文做的稳妥判断），
  // 但回执和用户可见文案**必须区分来源** ——
  // 否则系统会说出「这个动作会改变你要求保留的右手腕位置」，而用户从没要求过
  // （实测 2026-11-15 50 题：#36「两只手各举一边」、#41「双手交叉抱胸」都被模型自己锁了右手腕）。
  // 这和「大脑替小脑定范围」是同一类越权：系统规则被说成用户亲口要求。
  const LOCK_PART_WORDS = { hand: /手|腕/, 'upper-arm': /上臂|手臂|胳膊|臂/, elbow: /肘/, head: /头|颈/, leg: /腿|膝|脚|踝/, chest: /胸|腰|背/, hips: /髋|胯/ };
  function userNamedPart(text, side, part) {
    const t = String(text || '');
    if (side === 'left' && !t.includes('左')) return false;
    if (side === 'right' && !t.includes('右')) return false;
    const w = LOCK_PART_WORDS[part];
    return w ? w.test(t) : true;
  }
  function markLockSources(plan, text) {
    const marks = [];
    if (!plan || !Array.isArray(plan.locks)) return { plan, marks };
    const next = Object.assign({}, plan, {
      locks: plan.locks.map((l) => {
        if (!l || typeof l !== 'object') return l;
        const source = l.source || ((l.side && l.part && userNamedPart(text, l.side, l.part)) ? 'user' : 'ai');
        if (source === 'ai') marks.push({ part: l.part, side: l.side, mode: l.mode });
        return Object.assign({}, l, { source });
      }),
    });
    return { plan: next, marks };
  }
  const dialogue = [];
  const sessionHistory=window.POSA_AGENT_CONTEXT.session();
  const userLocks=window.POSA_AGENT_CONTEXT.lockState();
  function finishDialogue(entry,reply,before,status) {
    const app=window.POSA_MOTION_APP;
    const state=app?.ready()?app.state():null;
    let snapshot;
    if(before&&state&&state.bodyInstanceId===before.bodyInstanceId&&state.version!==before.version&&state.mode!=='idle'){
      const exported=app.exportEntry();
      if(exported?.pose) snapshot={title:entry.request.slice(0,50),expression:activeExpression,
        motion:{protocol:exported.protocol,identity:exported.identity,pose:exported.pose}};
    }
    if(!sessionHistory.complete(entry,reply,{status,snapshot,character:currentCharacter?.displayName}))return;
    dialogue.push({turn:entry.turn,user:entry.request,reply,poseVersion:state?.version});
    dialogue.sort((a,b)=>a.turn-b.turn);
    dialogue.splice(0,Math.max(0,dialogue.length-24));
  }
  // ---- 隐私：首次发送前的单独告知 + 同意 / 拒绝 ----
  // 同意告知的文案走 i18n：合规关键界面不能只给中文看。
  const consentLabel = key => {
    const i18n = window.POSA_I18N;
    if (i18n && typeof i18n.t === 'function') {
      const value = i18n.t(key);
      if (value && value !== key) return value;
    }
    return key;
  };
  const consentWebRecipient = {
    'zh-CN':'使用联网搜索或网页读取时，搜索词或网址会发给 DeepSeek。',
    'zh-TW':'使用網路搜尋或網頁讀取時，搜尋詞或網址會送給 DeepSeek。',
    en:'When you use web search or page retrieval, search terms or URLs are sent to DeepSeek.',
    ja:'ウェブ検索やページ取得を使う場合、検索語や URL が DeepSeek に送信されます。',
    es:'Si usas la búsqueda o la lectura web, los términos de búsqueda o las URL se envían a DeepSeek.',
    fr:'Si vous utilisez la recherche ou la lecture web, les mots-clés ou les URL sont envoyés à DeepSeek.',
    ko:'웹 검색이나 페이지 읽기를 사용하면 검색어 또는 URL이 DeepSeek에 전송됩니다.',
    de:'Bei Websuche oder Seitenabruf werden Suchbegriffe oder URLs an DeepSeek gesendet.',
    'pt-BR':'Ao usar a busca ou a leitura de páginas, os termos da busca ou URLs são enviados à DeepSeek.',
    ru:'При поиске в интернете или чтении страниц поисковые запросы или URL отправляются в DeepSeek.',
    it:'Se usi la ricerca o la lettura di pagine web, i termini di ricerca o gli URL vengono inviati a DeepSeek.',
  };
  function askAiConsent(provider){
    return new Promise(resolve=>{
      const consent=window.POSA_AI_CONSENT;
      if(!consent){resolve(false);return;}
      if(consent.granted(provider)){resolve(true);return;}
      const providerName=globalThis.POSA_AI_PROTOCOL.providerOf(provider).label;
      const overlay=document.createElement('div');
      overlay.className='consent-overlay';
      overlay.setAttribute('role','dialog');
      overlay.setAttribute('aria-modal','true');
      overlay.setAttribute('aria-label', consentLabel('consentTitle'));
      overlay.innerHTML='<div class="consent-card">'
        +'<h3>'+consentLabel('consentHeading')+'</h3>'
        +'<p class="consent-lede">'+consentLabel('consentLede')+'</p>'
        +'<dl class="consent-facts">'
        +'<dt>'+consentLabel('consentRecipient')+'</dt><dd id="consent-provider"></dd>'
        +'<dt>'+consentLabel('consentContent')+'</dt><dd>'+consentLabel('consentContentValue')+' '+consentLabel('consentContext')+'</dd>'
        +'<dt>'+consentLabel('consentPurpose')+'</dt><dd>'+consentLabel('consentPurposeValue')+'</dd>'
        +'<dt>'+consentLabel('consentRevoke')+'</dt><dd>'+consentLabel('consentRevokeValue')+'</dd>'
        +'</dl>'
        +'<div class="consent-actions">'
        +'<button type="button" class="ghost" data-consent="no">'+consentLabel('consentDecline')+'</button>'
        +'<button type="button" class="primary" data-consent="yes">'+consentLabel('consentAgree')+'</button>'
        +'</div></div>';
      document.body.append(overlay);
      const locale=window.POSA_I18N?.current();
      overlay.querySelector('#consent-provider').textContent=providerName+' · '+(consentWebRecipient[locale]||consentWebRecipient.en);
      const finish=choice=>{
        document.removeEventListener('keydown',onKey);
        overlay.remove();
        if(choice)consent.grant(provider);else consent.decline();
        resolve(choice&&consent.granted(provider));
      };
      const onKey=event=>{ if(event.key==='Escape')finish(false); };
      document.addEventListener('keydown',onKey);
      overlay.addEventListener('click',event=>{
        const button=event.target.closest('[data-consent]');
        if(button)finish(button.dataset.consent==='yes');
        else if(event.target===overlay)finish(false);
      });
      const yes=overlay.querySelector('[data-consent="yes"]');
      if(yes)yes.focus();
    });
  }
  const conversation=window.POSA_CONVERSATION.create();
  let activeConversation=null;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let az = .2, elevation = .035, zoom = 1;
  const Y = [0, 1, 0], X = [1, 0, 0], Z = [0, 0, 1];
  scene.add(modelRoot);

  // 透明地面：真机反馈提出的需求。角色此前悬在纯色背景里，没有可读的落脚参照。
  // 这里只加一层视觉参照（半透明圆面 + 淡网格），不参与任何求解、不改骨骼、不改姿势。
  let groundGroup = null;
  let groundHeight = 0;
  function mountGround(modelHeight) {
    const h = modelHeight || height;
    if (!h) return;
    // 换角色后身高变了，地板参照要跟着重建，否则新旧角色的比例参照不一致。
    if (groundGroup && Math.abs(h - groundHeight) < h * 0.02) return;
    if (groundGroup) {
      scene.remove(groundGroup);
      groundGroup.traverse(obj => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) { if (obj.material.map) obj.material.map.dispose(); obj.material.dispose(); }
      });
      groundGroup = null;
    }
    const radius = h * 2.8;
    const texCanvas = document.createElement('canvas');
    texCanvas.width = texCanvas.height = 256;
    const ctx = texCanvas.getContext('2d');
    const grad = ctx.createRadialGradient(128, 128, 6, 128, 128, 126);
    grad.addColorStop(0, 'rgba(75,96,145,0.28)');
    grad.addColorStop(0.5, 'rgba(75,96,145,0.10)');
    grad.addColorStop(1, 'rgba(75,96,145,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
    const texture = new T.CanvasTexture(texCanvas);
    texture.colorSpace = T.SRGBColorSpace;
    const disc = new T.Mesh(
      new T.CircleGeometry(radius, 64),
      new T.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, side: T.DoubleSide, toneMapped: false })
    );
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = 0.002;
    disc.renderOrder = -2;
    groundGroup = new T.Group();
    groundGroup.add(disc);
    scene.add(groundGroup);
    groundHeight = h;
  }

  function showPreview(message) {
    stopOpening();
    preview.classList.add('stage-error');
    status.textContent = message;
    preview.hidden = false;
  }

  let openingFrame = 0;
  let openingOrbit = 0;
  function stopOpening() {
    cancelAnimationFrame(openingFrame);
    openingFrame = 0;
    openingOrbit = 0;
    document.body.classList.remove('stage-opening');
  }
  function playOpening() {
    preview.hidden = true;
    if (reducedMotion.matches || document.hidden) return;
    document.body.classList.add('stage-opening');
    const started = performance.now();
    const step = time => {
      const progress = T.MathUtils.clamp((time - started) / 1150, 0, 1);
      if (progress === 1 || reducedMotion.matches || document.hidden) {
        stopOpening();
        render();
        startIdle();
        return;
      }
      openingOrbit = -.64 * (1 - T.MathUtils.smootherstep(progress, 0, 1));
      render();
      openingFrame = requestAnimationFrame(step);
    };
    step(started);
  }

  // 带变量的运行时文案：用模板查译文再填值（键是中文模板本身）。
  // i18n：L 取译文，T 取译文并填占位符。
  const L = text => {
    const i18n = window.POSA_I18N;
    return i18n && typeof i18n.say === 'function' ? i18n.say(text) : text;
  };
  const i18nT = (template, values) => String(L(template)).replace(/\{(\w+)\}/g, (all, key) => (values && values[key] != null ? String(values[key]) : all));
  const sayKey = (template, values) => {
    const i18n = window.POSA_I18N;
    const text = i18n && typeof i18n.say === 'function' ? i18n.say(template) : template;
    return String(text).replace(/\{(\w+)\}/g, (all, key) => (values && values[key] != null ? String(values[key]) : all));
  };
  function say(text, who = 'meta') {
    if (who !== 'user' && typeof window.POSA_I18N?.say === 'function') text = window.POSA_I18N.say(text);
    // 用户可见文本的唯一出口：内部异常原文一律不外泄（真机 seq30）。
    if(window.POSA_AGENT&&window.POSA_AGENT.sanitizeUserText)text=window.POSA_AGENT.sanitizeUserText(text);
    // 说人话（真机 2026-11-16）：工程说法换日常说法，事实与诚实边界不动。
    if(window.POSA_AGENT&&window.POSA_AGENT.plainLanguage&&who!=='user')text=window.POSA_AGENT.plainLanguage(text);
    if (who==='meta') lastReply=text;
    const row = document.createElement('div');
    row.className = 'msg ' + who;
    row.textContent = text;
    const chat = el('chat');
    chat.append(row);
    el('btn-chat-fold').hidden = false;
    if (!el('chat-history').hidden) chat.scrollTop = chat.scrollHeight;
    return row;
  }

  // ---- 思考状态行（G2）----------------------------------------------------
  // 规则：状态行只反映「真的发生过的事」。
  //   连接中  = 请求已发出、还没收到任何上游事件；
  //   思考中  = 上游确实下发了推理内容；
  //   调用工具 = 上游确实请求了工具；
  //   组织回答 = 上游确实开始吐正文。
  // 绝不因为「请求发出去了」就宣称模型在思考。
  let thinkingLabel='';
  function setThinking(text){
    const row=el('chat-thinking');
    if(!row)return;
    if(!text){row.hidden=true;thinkingLabel='';return;}
    if(text===thinkingLabel)return;
    thinkingLabel=text;
    const label=el('chat-thinking-text');
    if(label)label.textContent=text;
    row.hidden=false;
  }
  const TOOL_LABELS={apply_pose:'姿势执行',apply_motion:'姿势执行',inspect_app:'应用信息',inspect_character:'骨骼结构',
    inspect_pose:'当前姿势',inspect_ground:'接地检测',inspect_model:'模型信息',inspect_mirror:'身体状态',
    capture_views:'角色截图',analyze_photo:'本机图像分析',search_poses:'姿势库',inspect_saved_poses:'收藏列表',inspect_software:'运行环境',
    web_search:'联网搜索',web_fetch:'网页读取'};
  // ---- 主体存在感状态条（聊天框上方）------------------------------------
  // 只反映**真的发生过的事**：调用过观察类工具才显示「正在观察自己」，
  // 提交过身体写入才显示「正在调整姿势」—— 绝不因为请求发出去了就宣称在观察。
  const STATUS_STEPS=[
    { key:'observe', icon:'👁', label:'观察自己' },
    { key:'plan',   icon:'✳', label:'规划动作' },
    { key:'adjust', icon:'⚡', label:'调整姿势' },
  ];
  const OBSERVE_TOOLS=['capture_views','inspect_mirror','inspect_ground','inspect_pose','inspect_character','view_six'];
  const ADJUST_TOOLS=['apply_motion','apply_pose'];
  let agentStatusStage=null;
  function statusFromPhase(event){
    if(!event)return null;
    if(event.phase==='tool'){
      const name=event.name||'';
      if(OBSERVE_TOOLS.includes(name))return 'observe';
      if(ADJUST_TOOLS.includes(name))return 'adjust';
      return null;
    }
    if(event.phase==='thinking'||event.phase==='stream')return 'plan';
    if(event.phase==='error')return 'error';
    return null;
  }
  function setAgentStatus(stage){
    const row=el('chat-status');
    if(!row)return;
    if(stage==='error'){ agentStatusStage='error'; row.textContent = L('请求出错'); row.hidden=false; return; }
    if(!stage){ row.hidden=true; row.textContent=''; agentStatusStage=null; return; }
    if(stage===agentStatusStage)return;
    agentStatusStage=stage;
    const idx=STATUS_STEPS.findIndex(s=>s.key===stage);
    if(idx<0){ row.hidden=true; return; }
    row.textContent='';
    STATUS_STEPS.forEach((s,i)=>{
      if(i){ const sep=document.createElement('span'); sep.className='chat-status-arrow'; sep.textContent='→'; row.appendChild(sep); }
      const chip=document.createElement('span');
      chip.className='chat-status-step'+(i<idx?' done':'')+(i===idx?' current on':'');
      chip.textContent=s.icon+' '+s.label;
      row.appendChild(chip);
    });
    row.hidden=false;
  }
  function phaseLabel(event){
    if(!event)return '';
    if(event.phase==='thinking')return '思考中…';
    if(event.phase==='stream')return '正在组织回答…';
    if(event.phase==='tool')return i18nT('正在调用：{tool}', { tool: L(TOOL_LABELS[event.name]||'工具') });
    if(event.phase==='finish')return '正在整理结果…';
    if(event.phase==='error')return '请求出错';
    return '';
  }

  function stageCameraDistance() {
    return height * Math.max(4.12, 2.17 / camera.aspect) * zoom;
  }

  let temporaryView=false;
  function render() {
    if (!renderer || contextLost || !model) return;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    if (camera.aspect !== w / h || render.width !== w || render.height !== h) {
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      render.width = w;
      render.height = h;
    }
    const center=idle?new T.Vector3(0,height*.5,0):(framingCenter||new T.Vector3(0,height*.5,0));
    const focus = center.y + pan.y;
    const dist = stageCameraDistance();
    const stageAzimuth = az + openingOrbit;
    camera.position.set(Math.sin(stageAzimuth) * Math.cos(elevation) * dist,
      focus + Math.sin(elevation) * dist, Math.cos(stageAzimuth) * Math.cos(elevation) * dist);
    camera.position.x+=center.x+pan.x;camera.position.z+=center.z+pan.z;
    camera.lookAt(center.x+pan.x,focus,center.z+pan.z);
    camera.updateProjectionMatrix();
    if(!temporaryView)window.POSA_MOTION_APP?.syncCamera({az,elevation,zoom,pan:pan.toArray()});
    renderer.render(scene, camera);
  }

  function hasVisibleFrame() {
    const gl = renderer.getContext();
    if (gl.isContextLost()) return false;
    const pixels = new Uint8Array(4);
    for (const x of [.33, .42, .5, .58, .67]) {
      for (const y of [.25, .37, .49, .61, .73]) {
        gl.readPixels(Math.floor(gl.drawingBufferWidth*x), Math.floor(gl.drawingBufferHeight*y),
          1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        if (pixels[2] > pixels[0] + 15 && pixels[2] > 70) return true;
      }
    }
    return false;
  }

  const writeAudit = { total: 0, byKind: {} };
  const degrade = { snapshot: 0, intent: 0 };
  window.POSA_CHANNELS = ['motion-intent', 'snapshot'];
  window.POSA_WRITE_AUDIT = () => ({ total: writeAudit.total, kinds: { ...writeAudit.byKind }, channels: channelStats(), degrade: { ...degrade }, log: (window.__POSA_WRITE_LOG__ || []).slice(-40) });

  function setBones(next, kind) {
    const tag = kind || 'controls';
    writeAudit.total++;
    writeAudit.byKind[tag] = (writeAudit.byKind[tag] || 0) + 1;
    for (const [name, { bone, rest, inverseWorld }] of bones) {
      bone.quaternion.copy(rest);
      for (const [axis, degrees] of next[name] || []) {
        const local = new T.Vector3(...axis).applyQuaternion(inverseWorld).normalize();
        bone.quaternion.multiply(new T.Quaternion().setFromAxisAngle(local, T.MathUtils.degToRad(degrees)));
      }
    }
    applyAuxiliaryTwist();
  }

  function applyAuxiliaryTwist() {
    for(const {bone}of bones.values()){
      const aux=bone.userData?.posaAuxiliary;if(aux?.type!=='twistDistribution')continue;
      const driver=bones.get(aux.driver);if(!driver)continue;
      const delta=driver.rest.clone().invert().multiply(driver.bone.quaternion),axis=new T.Vector3(...aux.axisLocal).normalize();
      const projected=axis.multiplyScalar(new T.Vector3(delta.x,delta.y,delta.z).dot(axis));
      const twist=new T.Quaternion(projected.x,projected.y,projected.z,delta.w).normalize();bone.quaternion.copy(twist.invert());
    }
  }

  // 同一待机编排为每具身体烘焙单独的局部旋转。
  // 没有匹配数据的角色才使用 GLB 自带的 AnimationMixer。
  const idleMotion = window.POSA_IDLE_MOTIONS;
  const idleStyles = {
    gentle: [
      { from: 0, to: 3.8, speed: .88 },
      { from: 3.8, to: 6.8, speed: .8 },
    ],
    cute: [
      { from: 2.8, to: 9.9, speed: 1 },
      { from: 4.4, to: 6.8, speed: .9 },
    ],
    dance: null,
  };
  const idleStyleKey = 'posa.idle.style';
  let idleStyle = 'dance';
  try {
    const savedStyle = localStorage.getItem(idleStyleKey);
    if (Object.hasOwn(idleStyles, savedStyle)) idleStyle = savedStyle;
  } catch {}
  let activeIdle = null;
  let idleTimeline = null, idleSwitch = null;
  const idleFrom = new T.Quaternion(), idleTo = new T.Quaternion(), idleCross = new T.Quaternion();
  const idleOrigin = new T.Vector3(), idleOffset = new T.Vector3(), nextIdleOffset = new T.Vector3(), idleCrossOffset = new T.Vector3();
  let idleElapsed = 0;
  let idleIntro = 0;

  function buildIdleTimeline() {
    if (!activeIdle) { idleTimeline = null; return; }
    const stages = idleStyles[idleStyle];
    const overlap = .72;
    const segments = stages?.map(stage => ({
      ...stage,
      seconds: (stage.to - stage.from) / stage.speed - overlap,
    }));
    idleTimeline = { segments, overlap, duration: segments?.reduce((sum, segment) => sum + segment.seconds, 0) || activeIdle.loop.seconds };
  }

  window.POSA_IDLE_STYLE = {
    get: () => idleStyle,
    set(style) {
      if (!Object.hasOwn(idleStyles, style) || idleStyle === style) return;
      idleStyle = style;
      try { localStorage.setItem(idleStyleKey, style); } catch {}
      idleSwitch = idle && activeIdle ? {
        rotations: activeIdle.joints.map(({ bone }) => bone.quaternion.clone()),
        position: modelRoot.position.clone(),
      } : null;
      idleElapsed = idleIntro = 0;
      buildIdleTimeline();
      startIdle();
    },
  };

  function idleSamples(clip) {
    const count = clip.frames.length - 1;
    const at = time => T.MathUtils.clamp(time / clip.seconds * count, 0, count);
    const { segments, overlap } = idleTimeline;
    if (!segments) return { cursor: at(idleElapsed), previous: 0, blend: 1 };
    let progress = idleElapsed;
    const index = segments.findIndex(segment => {
      if (progress < segment.seconds) return true;
      progress -= segment.seconds;
      return false;
    });
    const segment = segments[index];
    const prior = segments[(index + segments.length - 1) % segments.length];
    return {
      cursor: at(segment.from + progress * segment.speed),
      previous: at(prior.from + (prior.seconds + progress) * prior.speed),
      blend: T.MathUtils.smootherstep(progress, 0, overlap),
    };
  }

  function sampleIdleRotation(frames, cursor, component, out) {
    const index = Math.floor(cursor);
    return out.fromArray(frames[index], component)
      .slerp(idleTo.fromArray(frames[Math.min(index + 1, frames.length - 1)], component), cursor - index);
  }

  function sampleIdleOffset(translations, cursor, out) {
    const index = Math.floor(cursor);
    return out.fromArray(translations[index])
      .lerp(nextIdleOffset.fromArray(translations[Math.min(index + 1, translations.length - 1)]), cursor - index);
  }

  function animateIdle(time) {
    idleFrame = 0;
    if (!idle || contextLost || manualPreview || document.hidden || reducedMotion.matches) return;
    if (!activeIdle || !idleTimeline) return;
    if(lastIdlePaint && time-lastIdlePaint<1000/30-1){idleFrame=requestAnimationFrame(animateIdle);return}
    if (lastIdlePaint) {
      const step = Math.min((time - lastIdlePaint) / 1000, .08);
      idleElapsed = (idleElapsed + step) % idleTimeline.duration;
      idleIntro += step;
    }
    lastIdlePaint=time;
    const clip = activeIdle.loop;
    const { cursor, previous, blend } = idleSamples(clip);
    const weight = T.MathUtils.smootherstep(idleIntro, 0, .85);
    for (const [boneIndex, joint] of activeIdle.joints.entries()) {
      const component = boneIndex * 4;
      sampleIdleRotation(clip.frames, cursor, component, idleFrom);
      if (blend < 1) {
        sampleIdleRotation(clip.frames, previous, component, idleCross);
        idleFrom.copy(idleCross.slerp(idleFrom, blend));
      }
      if (joint.sourceInverse) {
        idleFrom.premultiply(joint.sourceInverse).premultiply(joint.toTarget)
          .multiply(joint.toSource).premultiply(joint.playRest);
      }
      joint.bone.quaternion.copy(idleSwitch?.rotations[boneIndex] || joint.rest).slerp(idleFrom, weight);
    }
    if (clip.translations) {
      sampleIdleOffset(clip.translations, cursor, idleOffset);
      if (blend < 1) {
        sampleIdleOffset(clip.translations, previous, idleCrossOffset);
        idleOffset.copy(idleCrossOffset.lerp(idleOffset, blend));
      }
      idleOffset.add(idleOrigin);
      modelRoot.position.copy(idleSwitch?.position || idleOrigin).lerp(idleOffset, weight);
      modelRoot.updateMatrixWorld(true);
    }
    if (weight === 1) idleSwitch = null;
    applyAuxiliaryTwist();
    writeAudit.total++;
    writeAudit.byKind.idle = (writeAudit.byKind.idle || 0) + 1;
    render();
    idleFrame = requestAnimationFrame(animateIdle);
  }

  function startIdle() {
    if (!idleFrame && !openingFrame && ready && idle && !contextLost && !manualPreview &&
        activeIdle &&
        !document.hidden && !reducedMotion.matches) {
      lastIdlePaint = 0;
      idleFrame = requestAnimationFrame(animateIdle);
    }
  }

  // 写入通道只有两个：语义管线（motion-intent）与绝对姿势快照（snapshot）。
  // 预设、LLM 计划、画廊与文本兜底最终都产出一份绝对骨角表，走同一个 apply()，只是 provenance 不同。
  const CHANNELS = ['motion-intent', 'snapshot'];
  let committedQuats = null;
  const channelStats = () => {
    const out = { total: 0, byChannel: {}, legacy: 0 };
    for (const entry of (window.__POSA_WRITE_LOG__ || [])) {
      out.total++;
      if (CHANNELS.indexOf(entry.source) < 0) out.legacy++;
      out.byChannel[entry.source] = (out.byChannel[entry.source] || 0) + 1;
    }
    return out;
  };

  // 55 根预设骨 → 本资产全部骨骼：缺席的骨显式写回 rest，避免上一条姿势的残留角度被带过来。
  function snapshotPose(raw) {
    const src = raw || {}, out = {};
    for (const name of bones.keys()) {
      const list = src[name];
      out[name] = Array.isArray(list) ? list.map(rot => [rot[0].slice(), rot[1]]) : [];
    }
    return out;
  }

  // 快照通道与语义通道同一套提交前自检：有限性、能量到地面、至少一处接触、不穿地。
  function commitCheck() {
    const out = { ok: true, reasons: [], bones: 0, ground: null };
    for (const name of bones.keys()) {
      const q = bones.get(name).bone.quaternion;
      if (![q.x, q.y, q.z, q.w].every(Number.isFinite)) { out.ok = false; out.reasons.push('nonfinite:' + name); }
    }
    out.bones = bones.size;
    const app = window.POSA_MOTION_APP;
    if (!app || !app.ready()) { out.ok = false; out.reasons.push('motion-app-not-ready'); return out; }
    const g = app.ground({ groundY: 0 });
    out.ground = g;
    if (!g || !g.ok) { out.ok = false; out.reasons.push('ground:' + ((g && g.reason) || 'unmeasured')); return out; }
    const support=g.bodySupport||g;
    if (!(support.contactVertices > 0)) { out.ok = false; out.reasons.push('no-contact'); }
    if (!(support.penetration <= 0.002)) { out.ok = false; out.reasons.push('penetration:' + Number(support.penetration).toFixed(4)); }
    return out;
  }

  // 按当前姿势重新贴地：躺姿、鞠躬都会改变模型最低点。
  function groundModel() {
    if (!model) return;
    modelRoot.position.y = 0;
    modelRoot.updateMatrixWorld(true);
    const bounds = new T.Box3().setFromObject(model, true);
    const support=window.POSA_GROUND_CHECK?.supportHeight({objects:[model]});
    modelRoot.position.y = -(support?.minY ?? bounds.min.y);
    modelRoot.updateMatrixWorld(true);
    framingCenter = bounds.getCenter(new T.Vector3());
    framingCenter.y += modelRoot.position.y;
  }

  function apply(next, source, kind, { fixedFraming = null } = {}) {
    if (!ready) return { ok: false, reason: 'not-ready' };
    if (CHANNELS.indexOf(source) < 0) {
      // 无来源写入一律拒绝：不许把旧路径默认重标成语义通道，否则 legacy 计数永远为 0。
      if (window.__POSA_WRITE_LOG__) window.__POSA_WRITE_LOG__.push({ source: String(source || 'unassigned'), kind: 'rejected', reason: 'channel-required', at: Date.now() });
      try { console.error('[posa] apply() missing write channel:', source); } catch (e) {}
      return { ok: false, reason: 'channel-required' };
    }
    const channel = source;
    const mode = kind || 'commit';
    const before = mode === 'commit' ? legacyBaseline() : null;
    activeMotionEntry = null;
    try { if (window.POSA_MOTION_APP && window.POSA_MOTION_APP.ready()) window.POSA_MOTION_APP.exitIdle(); } catch {}
    // 自带动作的角色：一旦提交姿势，骨骼就归姿势系统管。
    // AnimationMixer 每帧都会把自带动作写回同一批骨头，不停掉的话
    // 刚摆好的姿势会在下一帧被覆盖 —— 看上去就是「指令没反应」。
    if (currentRig !== 'makehuman' && characterMixer) stopCharacterAnimation();
    idle = false;
    el('btn-idle').setAttribute('aria-pressed','false');
    cancelAnimationFrame(idleFrame);
    idleFrame = 0;
    for (const key of Object.keys(pose)) delete pose[key];
    Object.assign(pose, next);
    setBones(pose, 'commit');
    // 先贴地再做接地自检。躺平、鞠躬这类姿势会改变模型最低点，
    // 不先重新落地，自检会把「身体转到地面以下」当成穿模并整条回滚 ——
    // 表现就是「躺平做不到」。
    groundModel();
    if (fixedFraming) framingCenter = fixedFraming;
    let check = null;
    if (before) {
      check = commitCheck();
      if (!check.ok) {
        for (const key of Object.keys(pose)) delete pose[key];
        Object.assign(pose, before);
        setBones(pose, 'commit');
        groundModel();
        if (fixedFraming) framingCenter = fixedFraming;
        if (window.__POSA_WRITE_LOG__) window.__POSA_WRITE_LOG__.push({ source: channel, kind: 'rejected', keys: Object.keys(before).length, reasons: check.reasons, at: Date.now() });
        render();
        return { ok: false, reason: 'commit-check', check: check };
      }
    }
    if (window.__POSA_WRITE_LOG__) window.__POSA_WRITE_LOG__.push({ source: channel, kind: mode, keys: Object.keys(next).length, at: Date.now() });
    // legacy 通道写完，把当前骨骼同步成语义层的「已提交姿势」。
    // 否则下一条语义 edit 指令的基线还是旧姿势 —— legacy 这一下会被整条抹掉
    // （这正是「同一句指令在全新姿势下成功、在残留姿势下失败」的来源之一）。
    try {
      const motionApp = window.POSA_MOTION_APP;
      if (motionApp && motionApp.ready() && typeof motionApp.syncFromBones === 'function') motionApp.syncFromBones();
    } catch (e) { /* 同步失败不影响姿势本身 */ }
    if (fixedFraming) stopOpening();
    updateHeart();
    render();
    committedQuats = new Map([...bones].map(([name, entry]) => [name, entry.bone.quaternion.toArray()]));
    // 姿势变了 → 镜子里之前截的图不再代表当前状态，发事件让缓存失效。
    if (window.POSA_MIRROR) window.POSA_MIRROR.notify('pose-commit', { channel: channel, kind: mode });
    return { ok: true, channel: channel, kind: mode, check: check };
  }

  // LLM 计划先尝试转成语义目标：只有「纯身体转向」这一类能无损转换，其余按快照通道降级并计数。
  function planToIntent(plan) {
    if (!plan || plan.presetId || plan.mode === 'delta' || (plan.tasks && plan.tasks.length)) return null;
    const list = Array.isArray(plan.controls) ? plan.controls : [];
    if (!list.length || !list.every(c => c && c.control === 'bodyYaw' && Number.isFinite(c.degrees) && !c.absolute)) return null;
    let yaw = 0;
    for (const c of list) yaw += c.degrees;
    if (!Number.isFinite(yaw) || Math.abs(yaw) > 120 || !window.POSA_MOTION_INTENT) return null;
    return window.POSA_MOTION_INTENT.normalize({ version: 1, requestId: 'plan-' + Date.now(), base: { mode: 'new' }, goals: [{ type: 'turn', yawDegrees: yaw, pivot: 'pelvis' }] });
  }

  function interpret(text) {
    const next = /坐下|坐姿|坐着|重置|站立|复位/.test(text) ? {} : legacyBaseline();
    const unsupported = [];
    // 逻辑骨名 -> 当前角色的真实骨骼；翻译不到就记成「这个角色做不到」。
    const setAxis=(logical,axis,value)=>{
      const bone=resolveBone(logical);
      if(!bone){if(unsupported.indexOf(logical)<0)unsupported.push(logical);return false;}
      // 只保留语义轴条目：这根骨要是带着「复合轴」（活骨骼反算来的整体旋转），
      // 再往上面叠一个语义轴，setBones 会把两个角度都算进去 → 肘弯 90° 变成 130°。
      const rotations=semanticRows(next[bone]);
      const index=rotations.findIndex(([a])=>a.every((v,i)=>v===axis[i]));
      if(index>=0) rotations[index]=[axis,value];
      else rotations.push([axis,value]);
      next[bone]=rotations;
      return true;
    };
    let matched = /坐下|坐姿|坐着|重置|站立|复位/.test(text);
    if (/坐下|坐姿|坐着/.test(text)) for (const s of ['L','R']) {
      const upper=resolveBone('J_Bip_'+s+'_UpperLeg'),lower=resolveBone('J_Bip_'+s+'_LowerLeg');
      if(upper) next[upper] = [[X,-83]]; else unsupported.push('J_Bip_'+s+'_UpperLeg');
      if(lower) next[lower] = [[X,84]]; else unsupported.push('J_Bip_'+s+'_LowerLeg');
    }
    const arms = text.match(/(?:抬起?|举起?|放下)(?:左|右|双)?(?:边的)?(?:手臂|胳膊|臂|手)/g) || [];
    for (const word of arms) {
      matched = true;
      const sides = word.includes('左') ? ['L'] : word.includes('右') ? ['R'] : ['L','R'];
      for (const side of sides) {
        const key = 'J_Bip_'+side+'_UpperArm';
        const actual=resolveBone(key);
        if(!actual){unsupported.push(key);continue;}
        if (word.startsWith('放下')) delete next[actual];
        else setAxis(key,Z,side==='L'?78:-78);
      }
    }
    if (/歪头|侧头/.test(text)) {
      matched = true;
      const head=resolveBone('J_Bip_C_Head');
      const current=(head&&next[head]?.find(([axis])=>axis.every((v,i)=>v===Z[i]))?.[1]) || 0;
      const sign=text.includes('向左')?-1:text.includes('向右')?1:Math.sign(current)||1;
      const limit=Math.min(Math.abs(window.POSA_POSE_FIELDS.headTilt[0]),window.POSA_POSE_FIELDS.headTilt[1]);
      const amount=/大|再.*(?:歪|侧)头/.test(text)?Math.min(limit,Math.abs(current)+10):/轻|小/.test(text)?8:15;
      setAxis('J_Bip_C_Head',Z,sign*amount);
    }
    if (/转头|看向左|看向右/.test(text)) {
      matched = true;
      setAxis('J_Bip_C_Head',Y,text.includes('右')?-30:30);
    }
    if (/侧身|转身/.test(text)) {
      matched = true;
      setAxis('J_Bip_C_Hips',Y,text.includes('右')?-40:40);
    }
    return matched ? {next, unsupported} : null;
  }

  const INTERNAL_TEXT=/只修改|必须保留Root|局部修改必须保留|本次只修改表情|本次仅调整腿部|只翻转掌心|无效的姿势指令|无效的骨骼控制|Greeting request|Unexpected non-whitespace|Unexpected token|JSON 解析|姿势指令格式无效/i;
  function publicError(error){
    const msg=String(error&&error.message||'');
    // 「姿势已经改好，只是最后一步没完成」——这句话说的是事实，不能再被统一改写成
    // 「这次没能改成，姿势保持原样」（那与画面相反）。
    if(/^姿势已按前面的执行结果改好/.test(msg))return msg;
    if(INTERNAL_TEXT.test(msg))return '这次没能改成，姿势保持原样。';
    return msg||'姿势服务暂不可用。';
  }
  function allJointDiff(before,after){
    const keys=new Set([...Object.keys(before||{}),...Object.keys(after||{})]),rows=[];
    for(const k of keys){const a=before&&before[k]||[],b=after&&after[k]||[],am=new Map(a.map(function(e){return [JSON.stringify(e[0]),e[1]]})),bm=new Map(b.map(function(e){return [JSON.stringify(e[0]),e[1]]}));
      for(const ax of new Set([...am.keys(),...bm.keys()])){const x=am.get(ax)||0,y=bm.get(ax)||0;if(Math.abs(x-y)>1e-6)rows.push({bone:k,axis:JSON.parse(ax),from:Math.round(x*10)/10,to:Math.round(y*10)/10});}}
    return rows;
  }
  // 首次启动的使用条款硬门槛：没同意《用户协议》和《隐私政策》就不能用本应用。
  // 覆盖层已经挡住界面，这里再挡一次接口 —— 免得从别的入口（快捷键、脚本、测试钩子）绕过去。
  function agreementRequired() {
    const agreement = window.POSA_AGREEMENT;
    if (!agreement) return false;
    if (typeof agreement.agreed === 'function') return !agreement.agreed();
    const state = typeof agreement.read === 'function' ? agreement.read() : { status: 'unknown' };
    return state.status !== 'agreed';
  }
  function submit(text,{echo=true}={}) {
    if (agreementRequired()) { say('请先同意《用户协议》和《隐私政策》再使用本应用。'); return false; }
    text = text.trim();
    if (!text) return false;
    if(echo)say(text, 'user');
    if (!ready || contextLost) { say('3D 画面就绪后可调整姿势。'); return false; }
    const code = text.match(/^(?:姿势\s*)?(P\d{3,6})$/i)?.[1]?.toUpperCase();
    const preset = code ? (presets.get(code) || presets.get('P'+String(Number(code.slice(1))).padStart(5,'0'))) : /^(?:推荐|来个|换个)/.test(text) ?
      window.posaPoseCandidates(library,text,1)[0] : null;
    if (preset) {
      const check = applyPlan({ presetId:preset.id, reset:true, controls:[] });
      // 摆不成就照实说，不要回「已摆好」。
      if (check && (check.status==='unsupported' || check.status==='partial')) {
        lastCheck = check;
        say(check.reply || '这个角色暂时摆不了这个姿势。');
        return true;
      }
      say(sayKey('已摆好：{name} · {id}', { name: preset.label, id: preset.id }));
      return true;
    }
    if (/^待机$|恢复待机|回到待机/.test(text)) {
      apply({}, 'snapshot');
      // 语义通道的已提交姿势也要一起清掉：只清快照的话，下一条语义指令
      // 会接着上一条（例如「鞠躬」）的姿势继续算 ——「鞠躬 → 恢复待机 → 躺平」
      // 会躺成一个弓着腰的躺姿。
      try { if (window.POSA_MOTION_APP && window.POSA_MOTION_APP.ready()) window.POSA_MOTION_APP.reset(); } catch (e) {}
      idle = true;
      idleElapsed = 0;
      idleIntro = 0;
      idleSwitch = null;
      idleOrigin.copy(modelRoot.position);
      el('btn-idle').setAttribute('aria-pressed','true');
      try { if (window.POSA_MOTION_APP && window.POSA_MOTION_APP.ready()) window.POSA_MOTION_APP.enterIdle('app-idle'); } catch {}
      updateHeart();
      startIdle();
      // 自带动作的角色回到自带待机动画（姿势系统刚才把 AnimationMixer 停了）。
      if (!activeIdle && currentRig === 'mixamo') startCharacterAnimation();
      say('已回到待机。');
      return true;
    }
    if (/^(?:还原|重置|复原|恢复原样|回到原样|回到初始|恢复默认|全部清零|归零)$/.test(text)) {
      const before=legacyBaseline(),residual=allJointDiff(before,{});
      apply({}, 'snapshot');poseName='';conversation.reset();activeConversation=null;
      const reply=i18nT('已还原：全部关节与 Root 归零，残留 {n} 个。', { n: residual.length });
      lastCheck={status:'restored',check:'all-joints-zeroed',residual,applied:true};
      window.__POSA_LAST_RESET={at:Date.now(),residual,reply,bones:Object.keys(before||{}).length};
      say(reply);window.POSA_TEST.command({text,source:'local',success:true,before,after:currentPoseSnapshot(),reply,reset:window.__POSA_LAST_RESET});
      return true;
    }
    const interpreted = interpret(text);
    if (!interpreted) { say('试试「抬左手」「歪头」「向右侧身」「坐下」或「回到站立」。'); return false; }
    const before = legacyBaseline();
    const liveBefore = liveQuatSnapshot();
    const result = apply(snapshotPose(interpreted.next), 'snapshot');
    poseName = text;
    // 提交失败（自检没过、角色骨骼不支持）就照实说，不说「已摆好」。
    if (result && result.ok === false) {
      const reasons = (result.check && result.check.reasons) || [];
      const reply = /ground:|no-contact|penetration/.test(reasons.join(','))
        ? '这个姿势放不到地面（接地或穿模自检没通过），姿势保持原样。'
        : '这次没能改成，姿势保持原样。';
      say(reply);
      return true;
    }
    if (interpreted.unsupported.length) {
      say(sayKey('已应用能做的部分；这个角色的骨骼做不到：{list}。', { list: interpreted.unsupported.slice(0,3).join('、') }));
      return true;
    }
    const changed = liveQuatDiff(liveBefore, liveQuatSnapshot());
    if (!changed.length) { say('这条指令没有改变任何关节，姿势保持原样。'); return true; }
    say('已摆好。');
    return true;
  }

  const controls = {
    // 母资产 v5 起 px6 的 'Root' 骨已不存在（MPFB 根骨在导出时改名为 J_Bip_C_Hips），
    // 身体级 pitch/roll/yaw 改挂同一根根骨；旧名会在这里取到 undefined 并让 spatialMetrics 抛错。
    bodyPitch:['J_Bip_C_Hips',X,1], bodyRoll:['J_Bip_C_Hips',Z,1], bodyYaw: ['J_Bip_C_Hips', Y, 1], bodyLean: ['J_Bip_C_Chest', Z, 1],
    bodyForwardLean: ['J_Bip_C_Chest',X,1],
    headYaw: ['J_Bip_C_Head',Y,1], headTilt: ['J_Bip_C_Head',Z,1], headNod: ['J_Bip_C_Head',X,1],
    pelvisPitch:['J_Bip_C_Hips',X,1],pelvisRoll:['J_Bip_C_Hips',Z,1],pelvisYaw:['J_Bip_C_Hips',Y,1],
    spinePitch:['J_Bip_C_Spine',X,1],spineRoll:['J_Bip_C_Spine',Z,1],spineYaw:['J_Bip_C_Spine',Y,1],
    upperChestPitch:['J_Bip_C_UpperChest',X,1],neckPitch:['J_Bip_C_Neck',X,1],neckYaw:['J_Bip_C_Neck',Y,1],
  };
  for (const [side, code, sign] of [['left','L',1],['right','R',-1]]) {
    for (const [key, joint, axis, direction] of [
      ['ArmRaise','UpperArm',Z,sign], ['ArmForward','UpperArm',X,-1], ['ArmTwist','UpperArm',Y,sign], ['Elbow','LowerArm',X,-1],
      ['ForearmTwist','LowerArm',Y,sign],
      ['WristYaw','Hand',Y,sign], ['Wrist','Hand',Z,sign], ['WristFlex','Hand',X,1], ['Hip','UpperLeg',X,-1], ['Knee','LowerLeg',X,1],
      ['HipAbduct','UpperLeg',Z,sign], ['HipTwist','UpperLeg',Y,sign],
      ['AnklePitch','Foot',X,1], ['AnkleRoll','Foot',Z,sign], ['AnkleYaw','Foot',Y,sign],
      ['ShoulderLift','Shoulder',Z,sign], ['ShoulderForward','Shoulder',Y,sign],
    ]) controls[side+key] = ['J_Bip_'+code+'_'+joint, axis, direction];
  }

  // 从**活骨骼**反算某个语义轴的当前角度。
  //
  // 这是唯一能同时对得上两条写通道的算法：
  //   legacy 通道：setBones 写 current = rest * Q(local, deg)
  //   Motion Core：applyPose 直接写 current = rest * delta
  // 两种情况下 conj(rest) * current 都是「相对静止姿势的局部旋转」，
  // 再把它投影到该控制项自己的局部轴上，就得到语义角度。
  //
  // 之前 readControls 读的是 legacy pose 表 —— 那张表只有旧通道写姿势时才更新，
  // Motion Core 提交后它一动不动，于是镜子读到「全零中立站姿」，
  // 而画面上鱼鱼明明坐着。那是照错人（第二回）。
  function liveAxisDegrees(actual, axis, sign) {
    const entry = bones.get(actual);
    if (!entry || !entry.bone) return null;
    try {
      const q = entry.rest.clone().invert().multiply(entry.bone.quaternion);
      const localAxis = new T.Vector3(...axis).applyQuaternion(entry.inverseWorld).normalize();
      const s = q.x*localAxis.x + q.y*localAxis.y + q.z*localAxis.z;
      const degrees = 2*Math.atan2(s, q.w)*180/Math.PI;
      return Number.isFinite(degrees) ? degrees*sign : null;
    } catch (e) { return null; }
  }

  // 当前真实姿势表。
  // 有提交姿势时以提交姿势为准（画面真值），否则用 legacy 表（待机/复位）。
  // 姿势库统计（缓存一次）。agent 需要知道库里有多少姿势、其中多少能进语义通道，
  // 否则它会把「5950 个」当成「5950 个都能用」。
  let libraryStatsCache = null;
  function libraryStats() {
    if (libraryStatsCache) return libraryStatsCache;
    let withControls = 0, withRig = 0, onlyRig = 0, authored = 0, derived = 0;
    for (const pose of (library.poses || [])) {
      const hasControls = pose.controls && Object.keys(pose.controls).length;
      const hasRig = !!pose.rig;
      if (hasControls) withControls++;
      if (hasRig) withRig++;
      if (hasRig && !hasControls) onlyRig++;
      if (hasRig) derived++; else authored++;
    }
    libraryStatsCache = {
      total:(library.poses || []).length,
      withControls, withRig, onlyRig,
      sourceRig:library.sourceRig || 'yuyu-j_bip',
      note:'带 controls 的姿势能进语义通道（可跨角色、可被模型按轴微调）；只有 rig 的姿势要靠骨架语义迁移。',
      // controls 的精度分级：authored = 作者手写（与 App 读回逐值相等）；
      // derived-euler-approx = 从 rig 的 Euler 分量反解（与 App 的世界轴口径不同，
      // 实测肘部可差 100°）—— 只能当检索索引，不能当真实关节角报给用户。
      controlsPrecision:{
        authored, derived,
        note:'authored 的 controls 精确；derived-euler-approx 只是近似索引，要精确角度请应用后用 inspect_pose 读回。',
      },
    };
    return libraryStatsCache;
  }

  // 活骨骼 → legacy 轴表：当前真实姿势的**唯一真值**。
  //
  // 为什么不能合并两张表：
  //   两条写通道各写各的 —— 语义通道（Motion Core）提交后 legacy 表被清空，
  //   legacy 通道写完后语义通道的 committed pose 又是旧的。
  //   把它们合并会得到「肘部是新的、髋部是旧的」这种画面上根本不存在的姿势：
  //   实测（motion/tools/probe-channel-conflict.mjs）语义通道提交「坐」(髋70°/膝80°)，
  //   再走 legacy 通道改右肘 → 画面已经是站姿，表里却还写着髋70°/膝80°。
  //   收藏存的就是这张表 → 恢复出来也是错的。
  //
  // 所以表只从活骨骼反算：画面是什么，表就是什么。
  // 口径与 renderer-three.toLegacyControls 一致：
  //   delta = conj(rest) * current；绕 delta 自身的旋转轴成一条 legacy 条目；
  //   条目轴是**世界轴**，legacy 通道 setBones 的写回口径能精确还原（实测 0° 误差）。
  function liveLegacyTable() {
    const out = {};
    for (const [name, entry] of bones) {
      const bone = entry && entry.bone;
      if (!bone || !bone.quaternion) continue;
      try {
        const d = entry.rest.clone().invert().multiply(bone.quaternion);
        const w = Math.max(-1, Math.min(1, d.w));
        const degrees = 2 * Math.acos(w) / (Math.PI / 180);
        if (!Number.isFinite(degrees) || degrees < 1e-4) continue;
        const s = Math.sqrt(Math.max(0, 1 - w * w));
        const axisLocal = s < 1e-6 ? new T.Vector3(0, 1, 0) : new T.Vector3(d.x / s, d.y / s, d.z / s);
        const axisWorld = axisLocal.applyQuaternion(entry.inverseWorld.clone().invert());
        out[name] = [[[axisWorld.x, axisWorld.y, axisWorld.z].map(v => Number(v.toFixed(9))), Number(degrees.toFixed(6))]];
      } catch (e) { /* 单根骨读不出来就跳过，不影响其它骨 */ }
    }
    return out;
  }

  function currentPoseTable() {
    const live = liveLegacyTable();
    if (live && Object.keys(live).length) return { table: live, source: 'live-bones' };
    return { table: pose, source: 'legacy-table' };
  }

  // legacy 通道的基线：当前真实姿势（活骨骼真值表），不是旧账本。
  //
  // 以前基线取 legacy 表，而语义通道提交姿势时会把 legacy 表清空 ——
  // 于是「坐下之后再说一句右肘弯 90 度」这条局部指令的基线是空的，
  // apply() 把所有骨写回静止姿势：坐姿没了，腿直了（实测髋 70°→0°、膝 80°→0°）。
  // 用户看到的就是「换个姿势，其它部位全归位了」。
  function legacyBaseline() {
    return structuredClone(currentPoseTable().table);
  }

  // 语义轴（世界 X/Y/Z）与「复合轴」的区别：
  //   复合轴 = 相对静止姿势的整体旋转（一条任意方向的轴 + 一个总角度），
  //             用来**精确**还原一根骨当前的旋转；
  //   语义轴 = 控制项自己的轴（世界 X/Y/Z），legacy 通道按它做加减。
  // 同一根骨上两者同时存在会把角度算两遍（复合角 + 语义角），
  // 所以写语义轴之前必须先把这根骨上的复合轴条目丢掉。
  const SEMANTIC_AXES = [X, Y, Z];
  function isSemanticAxis(axis) {
    return SEMANTIC_AXES.some(a => a.every((v, i) => v === axis[i]));
  }
  function semanticRows(rows) {
    return (rows || []).filter(([a]) => isSemanticAxis(a));
  }

  // 活骨骼四元数快照 / 差异。
  //
  // 判断「姿势到底动了没有」必须比骨骼，不能比表：
  // 表在两条写通道之间换过表示（复合轴 ↔ 语义轴），
  // 按轴比会把「只是换了写法」误判成「动了」，也会把「真的动了但轴相同」漏掉。
  function liveQuatSnapshot() {
    const out = {};
    for (const [name, entry] of bones) {
      const bone = entry && entry.bone;
      if (!bone || !bone.quaternion) continue;
      out[name] = bone.quaternion.toArray();
    }
    return out;
  }
  function liveQuatDiff(a, b) {
    const names = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
    const rows = [];
    for (const name of names) {
      const x = a && a[name], y = b && b[name];
      if (!x || !y) { if (x || y) rows.push({ bone: name, degrees: 180 }); continue; }
      const dot = Math.abs(x[0] * y[0] + x[1] * y[1] + x[2] * y[2] + x[3] * y[3]);
      const degrees = 2 * Math.acos(Math.min(1, dot)) * 180 / Math.PI;
      if (degrees > 0.5) rows.push({ bone: name, degrees: Math.round(degrees * 10) / 10 });
    }
    return rows;
  }

  function readControls() {
    const current = currentPoseTable();
    const table = current.table;
    const result=Object.fromEntries(Object.entries(controls).map(([key,[bone,axis,sign]])=>{
      const actual=resolveBone(bone);
      // 活骨骼优先（两条写通道都对得上）；读不到再退回 legacy 表。
      const live=actual?liveAxisDegrees(actual,axis,sign):null;
      if(live!==null)return [key,live];
      const raw=actual?(table[actual]?.find(([a]) => a.every((v,i) => v === axis[i]))?.[1] || 0):0;
      return [key, raw*sign];
    }));
    for(const [side,code]of [['left','L'],['right','R']]){
      const axis=fingerAxes.get('J_Bip_'+code+'_Middle2');
      const mid=resolveBone('J_Bip_'+code+'_Middle2'),idx=resolveBone('J_Bip_'+code+'_Index1'),th=resolveBone('J_Bip_'+code+'_Thumb1');
      result[side+'HandCurl']=(mid&&table[mid]?.find(([a])=>axis&&a.every((v,i)=>Math.abs(v-axis[i])<1e-6))?.[1]||0)/.9;result[side+'HandCurl']=Math.min(90,result[side+'HandCurl']);
      const sign=code==='L'?1:-1;
      const spread=fingerAxes.get(code+'_spread'),opp=fingerAxes.get(code+'_opposition');
      result[side+'FingerSpread']=(idx&&table[idx]?.find(([a])=>spread&&a.every((v,i)=>Math.abs(v-spread[i])<1e-6))?.[1]||0);
      result[side+'ThumbOppose']=(th&&table[th]?.find(([a])=>opp&&a.every((v,i)=>Math.abs(v-opp[i])<1e-6))?.[1]||0)/.65;
    }
    result.bodyBend=result.pelvisPitch+result.spinePitch+result.bodyForwardLean;
    return result;
  }

  function retrievalOptions(){return {seenIds:seenIds.slice(-120),seenClips:seenClips.slice(-40),seenFamilies:seenFamilies.slice(-40),turn:retrievalTurn++};}
  function expandControls(items,mode){
    const result=[];
    for(const item of items){
      if(item.control==='bodyBend'){
        const d=T.MathUtils.clamp(mode==='delta'?readControls().bodyBend+item.degrees:item.degrees,0,100),pelvis=d*.7;
        result.push({control:'pelvisPitch',degrees:pelvis,absolute:true},{control:'spinePitch',degrees:d*.2,absolute:true},{control:'bodyForwardLean',degrees:d*.1,absolute:true},{control:'upperChestPitch',degrees:0,absolute:true});
        for(const side of ['left','right'])result.push({control:side+'Hip',degrees:pelvis,absolute:true});
        continue;
      }
      result.push(item);
    }
    return result;
  }

  function applyFingers(next,control,degrees,unsupported){
    const side=control.startsWith('left')?'L':'R',sign=side==='L'?1:-1;
    let applied=0;
    const set=(logical,axis,value)=>{
      const bone=resolveBone(logical);
      if(!bone){if(unsupported&&unsupported.indexOf(control)<0)unsupported.push(control);return;}
      // 同 interpret：写手指轴之前先丢掉这根骨上的复合轴条目，避免角度叠加。
      let rows=semanticRows(next[bone]);if(rows.length>=3&&!rows.some(([a])=>a.every((v,i)=>v===axis[i])))rows=[];next[bone]=rows.filter(([a])=>!a.every((v,i)=>v===axis[i])).concat([[axis,value]]);applied++;
    };
    const joint=/^(left|right)(Index|Middle|Ring|Little)(MCP|PIP|DIP)$/.exec(control)||/^(left|right)(Thumb)(CMC|MCP|IP)$/.exec(control);
    if(joint){const f=joint[2],idx={MCP:1,PIP:2,DIP:3,CMC:1,IP:3}[joint[3]],name='J_Bip_'+side+'_'+f+idx;set(name,fingerAxes.get(name)||X,(Number(degrees)||0)*sign);}
    if(control.endsWith('HandCurl'))for(const finger of ['Index','Middle','Ring','Little'])for(let j=1;j<=3;j++){const name='J_Bip_'+side+'_'+finger+j;set(name,fingerAxes.get(name)||X,degrees*[.65,.9,.65][j-1]);}
    if(control.endsWith('ThumbOppose')){set('J_Bip_'+side+'_Thumb1',fingerAxes.get(side+'_opposition'),degrees*.65);for(let j=2;j<=3;j++){const name='J_Bip_'+side+'_Thumb'+j;set(name,fingerAxes.get(name)||X,degrees*.75);}}
    if(control.endsWith('FingerSpread'))for(const [finger,weight]of [['Index',1],['Middle',.25],['Ring',-.35],['Little',-1]])set('J_Bip_'+side+'_'+finger+'1',fingerAxes.get(side+'_spread'),degrees*weight);
    return applied;
  }

  function executeBodyPlan(plan,context,requiredLocks){
    window.POSA_CONVERSATION.validate(plan,context);
    const contacts={knee:'knee',waist:'waist',head_top:'head'};
    if(plan.targets?.length&&!plan.controls?.length&&!plan.tasks?.length&&!plan.reset&&!plan.presetId&&
        !plan.expressionId&&(!plan.action||plan.action==='none')&&plan.targets.every(t=>t.anchor in contacts||/^(?:knee|waist)_(?:left|right)$/.test(t.anchor))){
      const app=window.POSA_MOTION_APP;
      if(app?.ready()){
        const goals=plan.targets.map(t=>{
          const [part,side]=t.anchor.split('_');
          return {type:'contact',effector:{kind:'hand',side:t.hand},target:{part:contacts[t.anchor]||part,side:part==='head'?undefined:side||t.hand}};
        });
        const locks=requiredLocks||[];
        const intent=window.POSA_LLM_INTENT.prepare({base:{mode:'edit',stateVersion:app.state().version},goals,locks});
        const result=app.runIntent(intent);
        if(result.committed)activeMotionEntry=app.exportEntry();
        return {status:result.status,check:'motion-executor',applied:result.committed,intent:result.intent,result:result.result,route:'plan-to-contact',reply:result.message};
      }
    }
    return executeConversationPlan(plan,context);
  }

  function executeConversationPlan(plan,context=activeConversation){
    window.POSA_CONVERSATION.validate(plan,context);
    const original=legacyBaseline(),originalFace=activeExpression,check=applyPlan(plan);
    if(check.status==='constraint-failed'&&!check.rolledBack){apply(original, 'motion-intent', 'rollback');setExpression(originalFace);return {...check,applied:false,rolledBack:true}}
    return check;
  }

  // 有些功能依赖鱼鱼专属的骨骼与求解器（手掌 IK、躯干接触锚点）。
  // 换成 Mixamo 角色时它们没有对应骨骼：直接如实说不支持，不要崩、也不要假装成功。
  function unsupportedForRig(feature) {
    if (currentRig === 'makehuman') return null;
    return {status:'unsupported', check:'rig-mismatch', applied:false,
      reply:i18nT('当前角色（{name}）的骨骼不支持{feature}，姿势保持原样。', { name: (currentCharacter&&currentCharacter.displayName)||L('该角色'), feature: L(feature) })};
  }

  // controls → 姿势表：把一份控制项列表叠到给定姿势表上。
  //
  // 抽成独立函数，是为了让「语义配方的基础姿态(baseControls)」与「普通 controls 指令」
  // 走**同一套**规则 —— 旧实现里 semantic-intent 分支只取 goals/locks，
  // baseControls 被整条丢掉（托腮的基础姿态根本没进身体）。
  //
  // opts.keepZero：rig 姿势的复合轴要保留 0 值行（否则 rig 路径会丢轴）。
  // opts.forceExtreme：组合动作（劈叉）自己就说明了是极限动作。
  function composeControlsPose(baseTable, items, mode, opts) {
    const options = opts || {};
    const next = baseTable || {};
    const unsupported = [];
    const limitNotes = [];
    let appliedCount = 0;
    if (!items || !items.length) return { next, appliedCount, unsupported, limitNotes, error: null };
    // A complete curl preset owns finger rotations; imported / V-hand axes must not accumulate.
    for (const side of ['left', 'right']) if (items.some(c => c && c.control === side + 'HandCurl')) {
      const code = side === 'left' ? 'L' : 'R';
      for (const finger of ['Thumb', 'Index', 'Middle', 'Ring', 'Little']) for (let j = 1; j <= 3; j++) {
        const key = resolveBone('J_Bip_' + code + '_' + finger + j); if (key) delete next[key];
      }
    }
    for (const { control, degrees, absolute } of expandControls(items, mode)) {
      if (/HandCurl|FingerSpread|ThumbOppose/.test(control)) {
        if (!Number.isFinite(degrees) || !window.POSA_POSE_FIELDS[control]) throw Error('无效手型');
        const [min, max] = window.POSA_POSE_FIELDS[control];
        appliedCount += applyFingers(next, control, T.MathUtils.clamp(mode === 'delta' ? (readControls()[control] || 0) + degrees : degrees, min, max), unsupported);
        continue;
      }
      if (!Object.hasOwn(controls, control) || !Number.isFinite(degrees)) throw Error('无效的姿势指令');
      let [logical, axis, sign] = controls[control];
      const bone = resolveBone(logical);
      if (!bone) { unsupported.push(control); continue; }
      if(options.anatomicalArms && /^(left|right)(Elbow|ArmForward|ArmTwist)$/.test(control)){
        const side=control.startsWith('left')?'left':'right';
        const joint=window.POSA_MOTION_APP.authoredJointAxis(side,control.endsWith('Elbow')?'elbow-flexion':control.endsWith('ArmTwist')?'arm-twist':'arm-flexion');
        if(!joint || resolveBone(joint.bone)!==bone){unsupported.push(control);continue;}
        axis=new T.Vector3(...joint.axis).applyQuaternion(bones.get(bone).inverseWorld.clone().invert()).toArray();
        sign=1;
      }
      // 组合动作（劈叉）自己就说明了是极限动作：__forceExtreme 让它走硬上限档，
      // 不依赖用户原话里有没有「一字马」这类词（模型选了这个动作本身就是意图）。
      const extreme = !!options.forceExtreme || /压到底|一字马|极限|全力|到底|劈叉|再.*(?:低|开)/.test(activeConversation && activeConversation.originalText || '');
      const [min, max] = (window.POSA_LIMIT ? window.POSA_LIMIT(control, extreme) : window.POSA_POSE_FIELDS[control]);
      const note = window.POSA_LIMIT_NOTE ? window.POSA_LIMIT_NOTE(control, Number(degrees)) : '';
      if (note) limitNotes.push(note);
      // 语义轴条目：这根骨上的复合轴（活骨骼反算来的整体旋转）先丢掉，
      // 否则语义轴和复合轴叠加，同一个角度会被算两遍。
      const existing = options.anatomicalArms ? (next[bone]||[]) : semanticRows(next[bone]), index = existing.findIndex(([a]) => a.every((v, i) => Math.abs(v-axis[i])<1e-8));
      // 增量模式的「当前值」取活骨骼真值（readControls），不取表里的旧账本 ——
      // 旧账本在语义通道提交后是空的，增量会从 0 起算。
      const liveNow = readControls()[control];
      const old = Number.isFinite(liveNow) ? liveNow : (index >= 0 ? existing[index][1] / sign : 0);
      const desired = mode === 'delta' && !absolute ? old + T.MathUtils.clamp(degrees, -30, 30) : degrees;
      const outside = v => Math.max(min - v, 0, v - max);
      // Root heading wraps; a whole character turn is not an anatomical joint limit.
      const bounded = control === 'bodyYaw' ? ((desired + 180) % 360 + 360) % 360 - 180 : (mode === 'delta' && outside(old) > 0 && outside(desired) <= outside(old) ? desired : T.MathUtils.clamp(desired, min, max));
      const value = bounded * sign;
      const others = existing.slice();
      if (index >= 0) { if (value || options.keepZero) others[index] = [axis, value]; else others.splice(index, 1); }
      else if (value) others.push([axis, value]);
      appliedCount++;
      if (others.length) next[bone] = others;
      else delete next[bone];
    }
    return { next, appliedCount, unsupported, limitNotes, error: null };
  }

  // 记录**真正成功落地**的姿势：id / clip / 家族。
  // 「再来一个」要换的是**用过的**家族，不是检索到过的候选 ——
  // 旧实现是在应用之前登记的（失败也算用过），而且语义分支提前 return 根本登记不到。
  function rememberAppliedPose(preset) {
    if (!preset) return;
    seenIds.push(preset.id); seenClips.push(preset.clip);
    if (seenIds.length > 120) seenIds.shift();
    if (seenClips.length > 40) seenClips.shift();
    const fam = window.POSA_PHOTO_INDEX && window.POSA_PHOTO_INDEX.entries && window.POSA_PHOTO_INDEX.entries[preset.id];
    if (fam && fam.familyId) { seenFamilies.push(fam.familyId); if (seenFamilies.length > 40) seenFamilies.shift(); }
  }


  // ---- 摄影语义配方：统一事务执行 ----------------------------------------
  //
  // 语义配方的执行跨三段：
  //   ① 把基础姿态(baseControls) + 本轮附加 controls **算成**一张姿势表（纯计算，不碰身体）；
  //   ② 把这张表提交给身体（一次写入，场景状态版本 +1）；
  //   ③ 用 Motion Core 的语义求解器把语义目标(goals)叠上去（可能提交成功，也可能失败）。
  //
  // 旧实现只兜住了「③ 正常返回但没提交」这一条路：
  //   - prepare() 校验不通过会**抛异常** → 异常直接冒到上层，② 已经把基础姿态写进身体；
  //   - runIntent() 抛异常 → 同上；
  //   - 回滚用的是 apply(..., 'snapshot')（默认 commit 档，会再做一次落地/接地自检），
  //     自检一旦不过，apply() 会把身体留在自检那一刻 —— 基础姿态就这么留在身体里。
  //
  // 现在三段合成**一个事务**：prepare / 执行 / 提交 的任何失败、异常、取消
  // 都走同一条回滚路径；回滚只写新版本（版本只前进，不倒拨）；
  // 用户中途接管时**放弃回滚**，不用旧快照覆盖用户的新操作。
  //
  // 架构约束（为什么第②段仍然是「先提交」）：语义求解器的 edit 基线
  // **就是**场景状态里已提交的姿势（motion/motion-executor.js：
  // intent.base.mode==='edit' ? state.committedPose() : rest），
  // 而场景状态的「已提交姿势」只有走写入通道才会变。
  // 所以基础姿态必须先落一次提交，求解器才能在它上面叠语义目标 ——
  // 这一版把「先算好」做到极致（基础表、意图校验、取消闸门全在碰身体之前完成，
  // 算错就直接失败、一次写入都不发生），并把这次提交纳入同一个事务：
  // 失败时必定回到执行前的姿势，不留「基础姿态进去了、手势没进去」的半成品。

  // 取消闸门（合同 §5-G）：只看**仍在进行**的任务 ——
  // 上一次被取消的任务不能误伤之后的正常写入。
  function cancellationError() {
    const liveTask = window.POSA_AGENT_RUNTIME && typeof window.POSA_AGENT_RUNTIME.currentTask === 'function'
      ? window.POSA_AGENT_RUNTIME.currentTask() : null;
    if (liveTask && liveTask.active && liveTask.cancelRequested) return Error('任务已取消：这个身体操作没有执行。');
    return null;
  }

  // 语义目标的结果拆分：partial 时必须说清**哪些目标做到了、哪些没做到**。
  function photoGoalBreakdown(result) {
    const goals = (result && Array.isArray(result.goals)) ? result.goals : [];
    const brief = g => ({ type: (g && g.type) || null, status: (g && g.status) || null, reason: (g && g.reason) || null });
    return {
      goalsCompleted: goals.filter(g => g && g.status === 'success').map(brief),
      goalsPartial: goals.filter(g => g && g.status === 'partial').map(brief),
      goalsUnmet: goals.filter(g => g && g.status !== 'success' && g.status !== 'partial').map(brief),
    };
  }

  // 事务回滚：把身体（以及相关的语义提交记录）恢复到执行这条配方之前。
  //
  // 三种结局，如实报告，不假装已经恢复：
  //   rolledBack:true  —— 身体回到执行前；场景状态版本**只前进**，不回退；
  //   takeover:true    —— 用户在我们之后又动过身体 → **放弃回滚**
  //                       （不许用旧回滚快照覆盖用户的新操作）；
  //   rolledBack:false —— 回滚本身没成功 → 如实报出来。
  function rollbackPhotoSemantic(tx, info) {
    const out = Object.assign({ status: 'failed', check: 'photo-semantic-rollback', applied: false }, info || {});
    if (!tx.wrote) {
      // 我们还没写过身体（或 apply() 自己已经把身体还原了）→ 没有需要回滚的东西。
      if (out.rolledBack === undefined) out.rolledBack = true;
      if (!out.rollbackReason) out.rollbackReason = 'no-body-write';
      return out;
    }
    const snap = tx.app.state();
    const currentVersion = snap ? Number(snap.version) : tx.expectedVersion;
    const committedByUs = !!(snap && snap.committedRequestId === tx.requestId);
    if (currentVersion > tx.expectedVersion && !committedByUs) {
      // 场景状态版本比我们写过的还高，而且里面没有我们的提交记录
      // → 在我们之后有人（用户）动过身体 → 放弃回滚，保留用户的新操作。
      out.rolledBack = false;
      out.takeover = true;
      out.rollbackReason = 'user-takeover';
      if (!out.reason) out.reason = 'user-takeover';
      out.message = '这条摄影姿势没有执行完；你在这期间调整过身体，保留你现在的姿势。';
      out.reply = out.reply || out.message;
      return out;
    }
    let restored = null;
    try { restored = apply(snapshotPose(tx.beforeTable), 'snapshot', 'rollback'); }
    catch (err) {
      out.rolledBack = false;
      out.rollbackReason = 'rollback-threw';
      out.reason = String((err && err.message) || err);
      return out;
    }
    if (!restored || !restored.ok) {
      out.rolledBack = false;
      out.rollbackReason = (restored && restored.reason) || 'rollback-failed';
      return out;
    }
    tx.wrote = false;
    // 相关的语义提交记录也要一起恢复：身体已经回到执行前，
    // 但 activeMotionEntry 还指着刚才那条提交 → 收藏/截图会以为新姿势还在。
    activeMotionEntry = tx.beforeEntry;
    // 场景状态里的「已提交姿势」必须与身体一致：
    // apply() 已经把骨骼写回并同步了版本（版本只前进），
    // 再把执行前的语义提交记录放回去（restoreEntry 内部也是一次提交，版本同样只前进）。
    if (tx.beforeEntry) {
      try {
        const r = tx.app.restoreEntry(tx.beforeEntry);
        out.restoredEntry = !!(r && r.ok);
        if (r && !r.ok) out.rollbackReason = 'entry-not-restored:' + (r.reason || 'unknown');
      } catch (err) { out.restoredEntry = false; }
    }
    out.rolledBack = true;
    if (!out.rollbackReason) out.rollbackReason = 'restored';
    const after = tx.app.state();
    out.stateVersionAfter = after ? after.version : null;
    return out;
  }

  // 摄影语义配方的统一事务执行（prepare / 执行 / 提交 三段合成一个事务）。
  function runPhotoSemanticRecipe(preset, plan, app) {
    const goals = preset.photoSemantic.goals || [];
    const locks = (preset.photoSemantic.locks || []).concat((plan.locks || []).filter(l => l && l.part && l.mode));
    if (!goals.length) return { status: 'failed', check: 'photo-recipe-empty', applied: false, reply: '这条摄影姿势的语义配方是空的，没有实际摆出这个姿势，姿势保持原样。' };

    // 事务账本：回滚快照 + 我们自己写过的最高场景状态版本。
    const tx = {
      preset, plan, app,
      beforeTable: legacyBaseline(),     // 执行前的姿势表（回滚快照）
      beforeEntry: activeMotionEntry,    // 执行前的语义提交记录（回滚快照）
      requestId: 'photo-' + plan.presetId + '-' + Date.now(),
      expectedVersion: app.state().version, // 我们自己写过的最高版本号
      wrote: false,                       // 我们有没有写过身体
    };

    // ---- 阶段 0：纯计算（一次写入都不发生）------------------------------
    const baseItems = Object.entries(preset.photoSemantic.baseControls || {}).map(([control, degrees]) => ({ control, degrees, absolute: true }));
    const extraItems = (plan.controls || []).filter(c => c && c.control && Number.isFinite(c.degrees)).map(c => ({ control: c.control, degrees: c.degrees, absolute: !!c.absolute }));
    let staged = null;
    try {
      staged = structuredClone(tx.beforeTable);
      staged = composeControlsPose(staged, baseItems, 'absolute', {}).next;
      staged = composeControlsPose(staged, extraItems, plan.mode || 'absolute', {}).next;
    } catch (err) {
      return (lastCheck = { status: 'failed', check: 'photo-base-pose-error', applied: false, rolledBack: false,
        rollbackReason: 'no-body-write', reason: String((err && err.message) || err),
        reply: '这条摄影姿势的基础姿态无法执行，姿势保持原样。' });
    }
    // 意图先校验：prepare() 是纯函数（校验不过会抛异常），
    // 目标写错、协议不对 → 在碰身体之前就失败，不会留下基础姿态。
    const buildIntent = stateVersion => window.POSA_LLM_INTENT.prepare({
      protocol: 'posa.motion-intent/1',
      requestId: tx.requestId,
      character: { id: (window.POSA_CURRENT_CHARACTER && window.POSA_CURRENT_CHARACTER.id) || 'posa-yuyu-original' },
      // 语义目标叠在**基础姿态**上（edit 模式），不是从静止姿势重来。
      base: { mode: 'edit', stateVersion: stateVersion },
      frame: 'character', anatomy: 'character',
      goals: goals, locks: locks,
      transition: null, onConflict: plan.__completePhotoCandidate?'fail':'partial',
    });
    try { buildIntent(tx.expectedVersion); }
    catch (err) {
      return (lastCheck = { status: 'failed', check: 'photo-intent-invalid', applied: false, rolledBack: false,
        rollbackReason: 'no-body-write', reason: String((err && err.message) || err),
        reply: '这条摄影姿势的语义目标没通过校验，没有实际摆出这个姿势，姿势保持原样。' });
    }

    // ---- 阶段 1：提交基础姿态（事务内唯一的一次「先提交」）--------------
    if (baseItems.length || extraItems.length) {
      const cancelled = cancellationError();
      if (cancelled) {
        return (lastCheck = rollbackPhotoSemantic(tx, { status: 'cancelled', check: 'photo-semantic-cancelled', applied: false,
          presetId: plan.presetId, reason: String(cancelled.message || cancelled),
          message: '已取消这次请求，姿势保持原样。', reply: '已取消这次请求，姿势保持原样。' }));
      }
      tx.wrote = true; // 先记上：apply() 自己抛异常时身体可能已经被写了一部分
      let committed = null;
      try { committed = apply(snapshotPose(staged), 'snapshot'); }
      catch (err) {
        return (lastCheck = rollbackPhotoSemantic(tx, { status: 'failed', check: 'photo-base-pose-error', applied: false,
          presetId: plan.presetId, reason: String((err && err.message) || err),
          message: '这条摄影姿势的基础姿态无法执行，姿势保持原样。',
          reply: '这条摄影姿势的基础姿态无法执行，没有实际摆出这个姿势，姿势保持原样。' }));
      }
      if (!committed.ok) {
        // apply() 的提交自检不过时，它自己已经把身体还原了 → 没有残留，不需要再回滚。
        tx.wrote = false;
        return (lastCheck = { status: 'failed', check: 'photo-base-pose-rejected', applied: false, rolledBack: true,
          rollbackReason: 'commit-check-rejected', reason: committed.reason,
          reply: '基础姿态没有通过提交检查，姿势保持原样。' });
      }
      tx.expectedVersion = app.state().version;
    }

    // ---- 阶段 2：语义求解（异常统一走回滚）------------------------------
    const cancelled = cancellationError();
    if (cancelled) {
      return (lastCheck = rollbackPhotoSemantic(tx, { status: 'cancelled', check: 'photo-semantic-cancelled', applied: false,
        presetId: plan.presetId, reason: String(cancelled.message || cancelled),
        message: '已取消这次请求，姿势保持原样。', reply: '已取消这次请求，姿势保持原样。' }));
    }
    let intent = null;
    try {
      intent = buildIntent(app.state().version);
      if(plan.__completePhotoCandidate)intent.requireAllGoals=true;
    }
    catch (err) {
      return (lastCheck = rollbackPhotoSemantic(tx, { status: 'failed', check: 'photo-intent-invalid', applied: false,
        presetId: plan.presetId, reason: String((err && err.message) || err),
        message: '这条摄影姿势的语义目标没通过校验，姿势保持原样。',
        reply: '这条摄影姿势的语义目标没通过校验，没有实际摆出这个姿势，姿势保持原样。' }));
    }
    let run = null;
    try { run = app.runIntent(intent); }
    catch (err) {
      return (lastCheck = rollbackPhotoSemantic(tx, { status: 'failed', check: 'photo-semantic-error', applied: false,
        presetId: plan.presetId, reason: String((err && err.message) || err),
        message: '语义姿势执行出错，姿势保持原样。',
        reply: '语义姿势执行出错，没有实际摆出这个姿势，姿势保持原样。' }));
    }
    // 求解器提交成功 → 那次版本推进是我们自己的；没提交 → 版本不该变
    // （变了就说明有人替我们动过身体，回滚时会识别成用户接管）。
    if (run && run.committed && Number.isFinite(run.stateVersion)) tx.expectedVersion = run.stateVersion;

    if (run && run.handled && run.committed) {
      degrade.intent++;
      // **标定手型**：心形这类手势要的是逐根手指的精确形状，
      // 通用手势求解器只能给近似。语义执行完（手臂与掌心朝向已定）之后，
      // 再用**标定**的手指轴把指形覆盖上去 —— 手腕的内收保留，指形精确。
      const hp = preset.photoRecipe && preset.photoRecipe.handPreset;
      if (hp && window.POSA_HAND_PRESETS && fingerAxes.size) {
        try {
          const table = currentPoseTable().table;
          const sides = hp.side === 'both' ? ['left', 'right'] : [hp.side];
          for (const s of sides) window.POSA_HAND_PRESETS.apply(table, hp.id, s, fingerAxes);
          tx.wrote = true;
          const committed = apply(snapshotPose(table), 'motion-intent', 'local-control');
          if (!committed.ok) throw Error(committed.reason || 'hand-preset-rejected');
          tx.expectedVersion = app.state().version;
        } catch (err) {
          return (lastCheck = rollbackPhotoSemantic(tx, { status: 'failed', check: 'photo-hand-preset', applied: false,
            presetId: plan.presetId, reason: String((err && err.message) || err),
            message: '标定手型没有落地，姿势保持原样。',
            reply: '标定手型没有落地，没有实际摆出这个姿势，姿势保持原样。' }));
        }
      }
      // 提交阶段（记账）：这里的异常**同样**要走回滚 ——
      // 不许让异常外冒、不许把「身体已经变了、账没记上」的半成品留给用户。
      try {
        activeMotionEntry = app.exportEntry();
        // 真正落地之后才登记：失败的不算「用过」。
        rememberAppliedPose(preset);
      } catch (err) {
        return (lastCheck = rollbackPhotoSemantic(tx, {
          status: 'failed', check: 'photo-commit-error', applied: false, presetId: plan.presetId,
          reason: String((err && err.message) || err),
          message: '这条摄影姿势没有落地完成，姿势保持原样。',
          reply: '这条摄影姿势没有落地完成，没有实际摆出这个姿势，姿势保持原样。' }));
      }
      const breakdown = photoGoalBreakdown(run.result);
      const done = Object.assign({ status: run.status, check: 'motion-executor', applied: true, presetId: plan.presetId,
        poseLabel:run.status==='success'?preset.label:null, intent: run.intent, result: run.result }, breakdown);
      if (run.status === 'partial') done.reply = run.message;
      return (lastCheck = done);
    }
    // 没提交 → 整体回滚到本轮开始前的姿势，不留半成品。
    return (lastCheck = Object.assign(rollbackPhotoSemantic(tx, {
      status: (run && run.status) || 'failed',
      check: 'motion-executor',
      applied: false,
      presetId: plan.presetId,
      reason: (run && ((run.result && run.result.reason) || run.reason)) || 'semantic-exec-failed',
      message: (run && run.message) || '语义姿势没有执行成功，姿势保持原样。',
      reply: (run && run.message) || '语义姿势没有执行成功，没有实际摆出这个姿势，姿势保持原样。',
      result: run && run.result,
    }), photoGoalBreakdown(run && run.result)));
  }

  function applyPlan(plan) {
    plan={controls:[],...plan};
    // 摄影库的 action 配方（标定动作，如 peace_left）→ 转成动作通道执行。
    // 配方自带的 controls（头歪、躯干微转等）要一起带进去 ——
    // 否则标定手型动作摆出来的是「标准站姿 + 一只手型」，整体很僵。
    // 注意：默认 plan.action 是 'none'（不是空），
    // 所以条件必须是「没有动作**或**动作是 none」，否则 action 类配方永远不会被分发
    // （实测 2026-11-15：单手比耶的 action 配方一次都没执行过）。
    if(plan.presetId&&(!plan.action||plan.action==='none')){
      const pre=presets.get(plan.presetId);
      if(pre&&pre.photoRecipeKind==='action'&&pre.action){
        const recipeControls=pre.photoRecipe&&pre.photoRecipe.controls
          ?Object.entries(pre.photoRecipe.controls).map(([control,degrees])=>({control,degrees,absolute:true})):[];
        plan={...plan,action:pre.action,presetId:null,controls:[...recipeControls,...(plan.controls||[])]};
      }
    }
    if (plan.intent==='chat') return {status:'not-applicable'};
    if(plan.expressionId&&!window.POSA_EXPRESSIONS.presets.some(p=>p.id===plan.expressionId))return {status:'unavailable',check:'expression-rebuilding',applied:false};
    if(plan.expressionId)setExpression(plan.expressionId,false);
    if(plan.action?.startsWith('expression_')){
      if(!window.POSA_EXPRESSIONS.presets.some(p=>p.id===plan.action.slice(11)))return {status:'unavailable',check:'expression-rebuilding',applied:false};
      if(plan.reset||plan.presetId||plan.controls.length)applyPlan({...plan,action:'none'});
      const face=setExpression(plan.action.slice(11));return {status:'expression-applied',check:'facial-morph',face,visualStatus:'pending'};
    }
    if(plan.action?.startsWith('hand_')&&plan.action!=='hand_target'){
      if(plan.reset||plan.presetId||plan.controls.length)applyPlan({...plan,action:'none'});
      // 手型预设依赖鱼鱼的手指轴标定；别的骨架没有这套轴，如实说不支持。
      if(currentRig!=='makehuman')return unsupportedForRig('手型预设')||{status:'unsupported',check:'rig-mismatch',applied:false,reply:'当前角色的手指还没做标定，手型暂时用不了，姿势保持原样。'};
      const [,id,side]=plan.action.split('_'),next=legacyBaseline();
      for(const hand of side==='both'?['left','right']:[side])window.POSA_HAND_PRESETS.apply(next,id,hand,fingerAxes);
      apply(next, 'motion-intent', 'local-control');return {status:'unverified',check:'calibrated-hand-preset',handPreset:id,side,visualStatus:'pending'};
    }
    if (plan.action==='favorite') { savePose(); return {status:'not-applicable'}; }
    if (plan.action==='open_library') { openGallery(); return {status:'not-applicable'}; }
    if (plan.action==='open_settings') { el('btn-settings').click(); return {status:'not-applicable'}; }
    if (plan.action==='export_png') {
      window.posaDownloadNotice('busy','正在保存 PNG…');
      window.POSA_DEVICE.savePng(poseImage({pose:currentPoseSnapshot(),camera:{az,elevation,zoom}},false),'Posa-pose.png')
        .then(message=>{window.posaDownloadNotice('success',message);window.POSA_TEST.action('png',true,message);})
        .catch(error=>window.posaDownloadNotice('error',error.message));
      return {status:'pending',check:'png-export'};
    }
    if (plan.action==='idle') { submit('恢复待机'); return {status:'not-applicable'}; }
    if(plan.action==='prayer'){
      const blocked=unsupportedForRig('双手合十');if(blocked)return blocked;
      const original=legacyBaseline(),next=legacyBaseline();
      for(const side of ['L','R'])for(const part of ['UpperArm','LowerArm','Hand'])delete next['J_Bip_'+side+'_'+part];
      apply(next, 'motion-intent', 'local-control');
      const chest=bones.get('J_Bip_C_Chest'),frame=chest.bone.getWorldQuaternion(new T.Quaternion()).multiply(chest.inverseWorld);
      const center=chest.bone.getWorldPosition(new T.Vector3()).add(new T.Vector3(0,.065,.13).multiplyScalar(height).applyQuaternion(frame));
      const checks=[],palms=[];
      for(const [side,sign]of [['left',1],['right',-1]]){
        const candidate=legacyBaseline();applyFingers(candidate,side+'HandCurl',0);applyFingers(candidate,side+'ThumbOppose',10);apply(candidate, 'motion-intent', 'local-control');
        checks.push(touchHead(side,legacyBaseline(),null,null,{position:center.clone().add(new T.Vector3(sign*.008,0,0).multiplyScalar(height).applyQuaternion(frame)),normal:new T.Vector3(-sign,0,0).applyQuaternion(frame),up:new T.Vector3(0,1,0).applyQuaternion(frame)}));
        const measured=new T.Vector3(...spatialMetrics().armDirections[side].palmNormal),error=T.MathUtils.radToDeg(measured.angleTo(new T.Vector3(-sign,0,0).applyQuaternion(frame)));
        palms.push({side,status:error<12?'matched':'unreachable',errorDegrees:error});
      }
      // Small final wrist alignment; acceptance measures the two palms against
      // each other, rather than the provisional chest anchor used to seed IK.
      for(const [side,code,sign]of [['left','L',-1],['right','R',1]]){
        const entry=bones.get('J_Bip_'+code+'_Hand'),normal=new T.Vector3(...spatialMetrics().armDirections[side].palmNormal),target=new T.Vector3(sign,0,0).applyQuaternion(frame);
        if(T.MathUtils.radToDeg(normal.angleTo(target))>15)continue;
        const world=entry.bone.getWorldQuaternion(new T.Quaternion()).premultiply(new T.Quaternion().setFromUnitVectors(normal,target));
        const local=entry.bone.parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(world),delta=entry.inverseWorld.clone().invert().multiply(entry.rest.clone().invert().multiply(local)).multiply(entry.inverseWorld),e=new T.Euler().setFromQuaternion(delta,'ZXY');
        const candidate=legacyBaseline();candidate[entry.bone.name]=[[Z,T.MathUtils.radToDeg(e.z)],[X,T.MathUtils.radToDeg(e.x)],[Y,T.MathUtils.radToDeg(e.y)]];apply(candidate, 'motion-intent', 'local-control');
      }
      const finalPalms=['left','right'].map((side,i)=>{const entry=bones.get('J_Bip_'+(i===0?'L':'R')+'_Hand'),normal=new T.Vector3(...spatialMetrics().armDirections[side].palmNormal);return {side,errorDegrees:T.MathUtils.radToDeg(normal.angleTo(new T.Vector3(i===0?-1:1,0,0).applyQuaternion(frame))),wristBend:T.MathUtils.radToDeg(entry.rest.angleTo(entry.bone.quaternion))}});
      const point=side=>bones.get('J_Bip_'+side+'_Hand').bone.getWorldPosition(new T.Vector3()).lerp(bones.get('J_Bip_'+side+'_Middle1').bone.getWorldPosition(new T.Vector3()),.65);
      const gap=point('L').distanceTo(point('R'))/height,passed=gap<.025&&finalPalms.every(p=>p.errorDegrees<2&&p.wristBend<=85)&&checks.every(c=>c.torsoPenetration<.008);
      if(!passed)apply(original, 'motion-intent', 'rollback');
      return {status:passed?'constraint-passed':'constraint-failed',check:'bilateral-prayer',normalizedPalmGap:gap,palms:finalPalms,solverSeeds:checks,applied:passed,visualStatus:'pending'};
    }
    if(/^wave_(?:left|right)$/.test(plan.action||'')){
      if(plan.reset||plan.presetId||plan.controls.length)applyPlan({...plan,action:'none',targets:[],tasks:[]});
      const side=plan.action.endsWith('left')?'left':'right',sign=side==='left'?1:-1,next=legacyBaseline(),profile=currentProfile();
      if(!profile||!profile.aimFrameBone||!profile.limbChains[side])return unsupportedForRig('挥手打招呼')||{status:'unsupported',check:'rig-mismatch',applied:false,reply:'当前角色缺少手臂标定骨骼，挥手的姿势没法算，姿势保持原样。'};
      setBones(next,'probe');modelRoot.updateMatrixWorld(true);
      const results=window.POSA_ARM_AIM.align({T,bones,root:modelRoot,next,chains:profile.limbChains,sides:[side],direction:[sign*.75,.15,.4],lowerDirections:{[side]:[sign*.15,.98,.1]},frameBone:profile.aimFrameBone});
      setBones(next,'probe');modelRoot.updateMatrixWorld(true);const forward=new T.Vector3(0,0,1).applyQuaternion(bones.get(profile.aimFrameBone).bone.getWorldQuaternion(new T.Quaternion()).multiply(bones.get(profile.aimFrameBone).inverseWorld));
      const palms=window.POSA_ARM_AIM.orientPalms({T,bones,root:modelRoot,next,chains:profile.limbChains,palmFrames:profile.palmFrames,sides:[side],direction:forward.toArray()});
      applyFingers(next,side+'HandCurl',0);applyFingers(next,side+'FingerSpread',9);applyFingers(next,side+'ThumbOppose',12);apply(next, 'motion-intent', 'local-control');
      const c=profile.limbChains[side],hand=bones.get(c.hand).bone.getWorldPosition(new T.Vector3()),shoulder=bones.get(c.upper).bone.getWorldPosition(new T.Vector3());
      return {status:hand.y>shoulder.y&&results.every(r=>r.maxDirectionErrorDegrees<1)?'direction-matched':'constraint-failed',check:'greeting-pose',results,palms,handHeightAboveShoulder:hand.y-shoulder.y,anatomyStatus:'unverified',visualStatus:'pending'};
    }
    if (/^palms_(?:up|down)_(?:left|right|both)$/.test(plan.action||'')){
      const [,direction,side]=plan.action.split('_'),next=legacyBaseline(),original=legacyBaseline(),profile=currentProfile();
      if(!profile||!Object.keys(profile.palmFrames||{}).length)return unsupportedForRig('掌心朝向')||{status:'unsupported',check:'rig-mismatch',applied:false,reply:'当前角色缺少手部骨骼，掌心朝向没法算，姿势保持原样。'};
      setBones(next,'probe');modelRoot.updateMatrixWorld(true);
      const results=window.POSA_ARM_AIM.orientPalms({T,bones,root:modelRoot,next,chains:profile.limbChains,palmFrames:profile.palmFrames,sides:side==='both'?['left','right']:[side],direction:direction==='up'?[0,1,0]:[0,-1,0]});
      const success=results.every(r=>r.status==='matched');if(success)apply(next, 'motion-intent', 'local-control');else{setBones(original);modelRoot.updateMatrixWorld(true);render()}
      return {status:success?'direction-matched':'constraint-failed',check:'calibrated-palm-directions',results,applied:success,anatomyStatus:'unverified',visualStatus:'pending'};
    }
    if (/^arms_(?:forward|down|side)_(?:left|right|both)$/.test(plan.action||'')) {
      const original=legacyBaseline();
      if(plan.reset||plan.presetId||plan.controls.length)applyPlan({...plan,action:'none',targets:[],tasks:[],palmDirection:'preserve'});
      const [,direction,side]=plan.action.split('_'),next=legacyBaseline(),profile=currentProfile();
      if(!profile||!profile.aimFrameBone||!profile.limbChains.left||!profile.limbChains.right)return unsupportedForRig('手臂方向调整')||{status:'unsupported',check:'rig-mismatch',applied:false,reply:'当前角色缺少手臂骨骼，手臂方向没法算，姿势保持原样。'};
      setBones(next,'probe');modelRoot.updateMatrixWorld(true);
      const results=window.POSA_ARM_AIM.align({T,bones,root:modelRoot,next,chains:profile.limbChains,sides:side==='both'?['left','right']:[side],direction:direction==='forward'?[0,0,1]:[0,-1,0],perSideDirections:direction==='side'?{left:[1,0,0],right:[-1,0,0]}:undefined,frameBone:profile.aimFrameBone});
      if(plan.palmDirection&&plan.palmDirection!=='preserve'){
        setBones(next,'probe');modelRoot.updateMatrixWorld(true);
        const palms=window.POSA_ARM_AIM.orientPalms({T,bones,root:modelRoot,next,chains:profile.limbChains,palmFrames:profile.palmFrames,sides:side==='both'?['left','right']:[side],direction:plan.palmDirection==='up'?[0,1,0]:[0,-1,0]});
        if(palms.some(p=>p.status!=='matched')){apply(original, 'motion-intent', 'rollback');return {status:'constraint-failed',check:'composed-arm-palm',applied:false,results,palms}}
      }
      apply(next, 'motion-intent', 'local-control');
      return {status:results.every(r=>r.maxDirectionErrorDegrees<1)?'direction-matched':'constraint-failed',check:'calibrated-arm-directions',results,anatomyStatus:'unverified',visualStatus:'pending',note:'Measured arm directions; legacy Euler controls are bind offsets, not physical arm elevation. No cloth or full anatomy certification.'};
    }
    if (plan.action==='split_straddle') {
      // 地面横叉（劈叉）：按**实测**定稿的解剖组合，值不是拍脑袋 ——
      // out/lab/split/split-combos.json：外展 90°/侧 → 劈叉角 176.7°（本骨架实测上限）；
      // 髋外旋 45 + 踝外翻 30 把脚尖朝向从 66°/109° 改善到 44°/86°；双手前撑让上身有支点。
      const blocked=unsupportedForRig('地面横叉');if(blocked)return blocked;
      const values={};
      for(const side of ['left','right'])Object.assign(values,{
        [side+'HipAbduct']:90,
        [side+'Knee']:0,
        [side+'HipTwist']:side==='left'?45:-45,
        [side+'AnkleRoll']:30,
        [side+'ArmForward']:40,
        [side+'ArmRaise']:8,
        [side+'Elbow']:12});
      applyPlan({reset:true,action:'none',controls:Object.entries(values).map(([control,degrees])=>({control,degrees})),__forceExtreme:true});
      // 上限如实写进回复：模型自己的「已摆好」不能盖掉这些事实。
      if(!plan.limitNotes)plan.limitNotes=[];
      plan.limitNotes.push('地面横叉：髋外展 90°/侧（这套骨架的实测关节上限，合计劈叉角约 177°，再外展角度反而变小），膝锁直、髋外旋 45°、踝外翻 30°、双手前撑撑地；脚尖只能部分朝前，裙摆与大腿相交未做布料物理，贴地由引擎自动对齐、不是物理接触');
      return {status:'unverified',check:'split-straddle',applied:true,anatomyStatus:'measured-limits',visualStatus:'pending'};
    }
    if (plan.action==='w_sit_hold_head' || plan.action==='w_sit') {
      if(plan.action==='w_sit_hold_head'){const blocked=unsupportedForRig('抱头坐姿');if(blocked)return blocked;}
      const values={bodyForwardLean:5};
      for(const side of ['left','right']) Object.assign(values,{
        [side+'Hip']:80,[side+'Knee']:150,[side+'HipAbduct']:25,[side+'HipTwist']:-35,
        [side+'AnklePitch']:-25,[side+'AnkleYaw']:15});
      applyPlan({reset:true,action:'none',controls:Object.entries(values).map(([control,degrees])=>({control,degrees}))});
      if(plan.action==='w_sit')return {status:'unverified',check:'w-sit-legs-only'};
      const left=touchHead('left',legacyBaseline(),[.065,.10,-.06]);
      const right=touchHead('right',legacyBaseline(),[.065,.10,-.06]);
      return {status:'unverified',check:'w-sit-hold-head',left,right,
        note:'Deep knee flexion and hip rotation test; ground contact, surface contact and anatomical appearance await visual review.'};
    }
    if (plan.action==='random'||plan.action==='search_pose') {
      const recent=retrievalOptions();
      const hit=window.POSA_PHOTO_RETRIEVAL?.retrieve(plan.query||'摄影美姿',{
        currentRig,requireCompatible:true,
        seenIds:new Set(recent.seenIds),seenFamilies:new Set(recent.seenFamilies),
        seenClips:new Set(recent.seenClips),turn:recent.turn,
      },[],24);
      const candidates=(hit?.results||[]).filter(p=>{
        const candidate=presets.get(p.id);
        if(!candidate||recent.seenFamilies.includes(p.familyId))return false;
        if(!plan.__simplePhotoFallback)return true;
        if(candidate.photoRecipeKind!=='controls'||candidate.photoEntry?.props?.required?.length||
            candidate.photoEntry?.scene?.includes('seated'))return false;
        const controls=Object.entries(candidate.controls||{}).map(([control,degrees])=>({control,degrees,absolute:true}));
        const probe=composeControlsPose({},controls,'absolute',{});
        return probe.appliedCount>0&&!probe.unsupported.length;
      });
      const selected=candidates[plan.action==='random'?Math.floor(Math.random()*candidates.length):0];
      if(!selected)return {status:'constraint-failed',check:'no-unseen-candidate',applied:false,
        reply:'这次没找到适合当前角色的其他库姿势，当前姿势没有变化。'};
      plan={...plan,action:'none',reset:true,presetId:selected.id};
    }
    if (!plan.presetId && !(plan.tasks && plan.tasks.length)) {
      const converted = planToIntent(plan);
      if (converted) {
        const app = window.POSA_MOTION_APP;
        const run = app && app.ready() ? app.runIntent(converted) : null;
        if (run && run.handled) { degrade.intent++; return (lastCheck = { status: run.status, check: 'plan-to-intent', applied: run.committed, presetId: null, intent: run.intent, result: run.result }); }
      }
    }
    const audited=window.POSA_POSE_LIBRARY_PLUGIN?.get(plan.presetId)?.entry;
    const preset = presets.get(plan.presetId)||auditedPreset(audited);
    if(plan.presetId&&!preset)return {status:'unsupported',check:'pose-library-rig-mismatch',applied:false,
      reply:'这条姿势没有可用于当前身体的配方。'};
    // 配方引用缺失 / 配方类型不支持 → **明确失败**，不许重置站姿后算成功。
    if(preset&&preset.photoRecipeError){
      return {status:'failed',check:'photo-recipe-error',applied:false,
        reason:preset.photoRecipeError.code,
      reply:i18nT('这条摄影姿势的配方有问题（{code}），没有实际摆出这个姿势，姿势保持原样。', { code: preset.photoRecipeError.code })};
    }
    // 摄影美姿库的**语义配方**（托腮/比心/撩发…）落地：
    // 这些美姿靠 controls 角度写不出来（渲染出来是「举手」而不是「托腮」），
    // 必须走 Motion Core 的语义求解器（contact/gesture/aim）。
    //
    // 语义目标 + 基础姿态(baseControls) + 用户这一轮附加的 controls
    // 作为**一次身体事务**执行：要么整体生效，要么整体回滚，
    // 不许留下「基础姿态进去了、手势没进去」的半成品（旧实现正是这样）。
    if(plan.presetId&&preset&&preset.photoSemantic){
      const app=window.POSA_MOTION_APP;
      if(!app||!app.ready())return {status:'failed',check:'motion-app-not-ready',applied:false,reply:'身体还没准备好，姿势保持原样。'};
      // 语义配方整体作为**一个事务**执行：prepare / 执行 / 提交 的任何失败、异常、取消
      // 都走同一条回滚路径，不留「基础姿态进去了、手势没进去」的半成品。
      return (lastCheck=runPhotoSemanticRecipe(preset,plan,app));
    }
    // unsupported：当前角色的骨骼根本做不到的控制项。全部落到这里时，
    // 我们要如实说「做不到」，而不是照旧回一句「已摆好」。
    const unsupported = [];
    let appliedCount = 0;
    let next;
    if (preset?.rig) {
      const decoded = decodeRig(preset);
      const translated = translatePoseTable(decoded);
      next = translated.pose;
      const total = (Object.keys(decoded).length-translated.ignoredNeutral.length) || 1;
      const covered = Object.keys(next).length;
      if (currentRig !== 'makehuman' && covered / total < 0.6) {
        // 姿势库的动作是按鱼鱼骨架录的，骨骼对不上就别硬套：
        // 直接如实说明，也不去改动当前姿势。
        return {status:'unsupported', check:'pose-library-rig-mismatch', applied:false,
          missingBones:translated.missing.length,
          reply:'姿势库里的动作是按鱼鱼骨架做的，还没适配这个角色的骨骼，姿势保持原样。基础姿势指令（弯腰、躺平、抬手、转头）可以用。'};
      }
      for (const name of translated.missing) unsupported.push(name);
    } else {
      next = plan.reset || preset ? {} : legacyBaseline();
    }
    // preset 的 base 控制项必须标 absolute:true。
    // 否则 plan.mode='delta' 时（`desired=old+degrees`），
    // 库姿势的绝对角度会被当成增量叠加到当前姿势上 —— 结果完全不是那个姿势。
    const base = preset && !preset.rig ? Object.entries(preset.controls).map(([control,degrees])=>({control,degrees,absolute:true})) : [];
    // controls → 姿势表：与语义配方的基础姿态走**同一套**规则。
    const composed=composeControlsPose(next,[...base,...plan.controls],plan.mode,{keepZero:!!(preset&&preset.rig),forceExtreme:!!plan.__forceExtreme,
      anatomicalArms:preset?.photoRecipe?.basis==='bind-calibrated-arms/1'});
    next=composed.next;
    appliedCount=composed.appliedCount;
    for(const u of composed.unsupported)unsupported.push(u);
    for(const note of composed.limitNotes){if(!plan.limitNotes)plan.limitNotes=[];if(plan.limitNotes.indexOf(note)<0)plan.limitNotes.push(note);}
    // 整条指令一个控制项都没落地的，照实说「这个角色做不到」，不要假装成功。
    const requested = [...base, ...plan.controls];
    if ((requested.length && appliedCount === 0) || (plan.requireCompletePreset && unsupported.length)) {
      return {status:'unsupported', check:'rig-mismatch', applied:false, unsupported:[...new Set(unsupported)],
      reply:i18nT('当前角色（{name}）的骨骼不支持这条姿势指令，姿势保持原样。', { name: (currentCharacter&&currentCharacter.displayName)||L('该角色') })};
    }
    if (plan.reset || preset || plan.controls.length) {
      const committed=apply(snapshotPose(next), 'snapshot', undefined, { fixedFraming: plan.fixedFraming });
      if (!committed.ok) return {status:'constraint-failed',check:'pose-commit',applied:false,rolledBack:true,
        reason:committed.reason,details:committed.check,reply:'姿势未通过提交检查，已保留原姿势。'};
      if (!preset) degrade.snapshot++;
      // 真正落地之后才登记：失败的不算「用过」。
      if (preset) {
        poseName = plan.requireCompletePreset ? preset.label : preset.label+' · '+preset.id;
        rememberAppliedPose(preset);
      }
    }
    if (unsupported.length) {
      const list=[...new Set(unsupported)];
      return {status:'partial', check:'rig-mismatch', applied:true, unsupported:list,
        reply:preset?'已换姿势，但有些部位没有完整迁移。':'已调整部分部位，其余部位未能按要求调整。'};
    }
    if(plan.tasks?.length){
      const blocked=unsupportedForRig('手部空间移动');if(blocked)return blocked;
      const checks=[];
      for(const task of plan.tasks){
        if(!['left_hand','right_hand'].includes(task.effector)||!['camera','body','world'].includes(task.frame)||!Array.isArray(task.offset)||task.offset.length!==3||task.offset.some(v=>!Number.isFinite(v)||Math.abs(v)>.2))throw Error('无效的空间任务');
        const side=task.effector.startsWith('left')?'left':'right',code=side==='left'?'L':'R';
        const palm=bones.get('J_Bip_'+code+'_Hand').bone.getWorldPosition(new T.Vector3()).lerp(bones.get('J_Bip_'+code+'_Middle1').bone.getWorldPosition(new T.Vector3()),.65);
        const delta=new T.Vector3(...task.offset).multiplyScalar(height);
        if(task.frame==='camera')delta.applyQuaternion(camera.quaternion);
        if(task.frame==='body')delta.applyQuaternion(bones.get('J_Bip_C_Hips').bone.getWorldQuaternion(new T.Quaternion()).multiply(bones.get('J_Bip_C_Hips').inverseWorld));
        checks.push(touchHead(side,legacyBaseline(),null,null,{position:palm.add(delta),preserveOrientation:true}));
        Object.assign(editing,{side,kind:'arm',lastOffset:[...task.offset],lastFrame:task.frame});
      }
      return {status:checks.every(c=>c.status==='constraint-passed')?'constraint-passed':'constraint-failed',check:'spatial-hand-task',targets:checks};
    }
    if(plan.targets?.length) {
      const blocked=unsupportedForRig('手部接触目标');if(blocked)return blocked;
      const original=legacyBaseline(),coordination=[],reach=[];
      const knees=plan.targets.every(t=>/^knee_/.test(t.anchor));
      const locked=activeConversation?.allowContactCoordination===false;
      if(knees){
        const position=n=>bones.get(n).bone.getWorldPosition(new T.Vector3());
        const assess=target=>{const code=target.hand==='left'?'L':'R',specCode=target.anchor.endsWith('left')?'L':'R',knee=bones.get('J_Bip_'+specCode+'_LowerLeg'),frame=knee.bone.getWorldQuaternion(new T.Quaternion()).multiply(knee.inverseWorld),point=position(knee.bone.name).add(new T.Vector3(0,.02,.025).multiplyScalar(height).applyQuaternion(frame)),upper=position('J_Bip_'+code+'_UpperArm'),elbow=position('J_Bip_'+code+'_LowerArm'),wrist=position('J_Bip_'+code+'_Hand'),palm=wrist.clone().lerp(position('J_Bip_'+code+'_Middle1'),.65),length=upper.distanceTo(elbow)+elbow.distanceTo(wrist)+wrist.distanceTo(palm);return {side:target.hand,distance:upper.distanceTo(point),armReach:length,reachable:upper.distanceTo(point)<length*.97};};
        setBones(pose,'probe');modelRoot.updateMatrixWorld(true);reach.push(...plan.targets.map(assess));
        if(reach.some(r=>!r.reachable)&&!locked){
          const baseline=readControls();
          for(let add=5;add<=50;add+=5){
            const candidate=structuredClone(original),changes=[];
            for(const side of [...new Set(plan.targets.map(t=>t.anchor.endsWith('left')?'left':'right'))]){
              const d=Math.min(window.POSA_POSE_FIELDS[side+'Hip'][1],baseline[side+'Hip']+add),[bone,axis,sign]=controls[side+'Hip'];
              const rows=candidate[bone]||[],index=rows.findIndex(([a])=>a.every((v,i)=>v===axis[i]));if(index>=0)rows[index]=[axis,d*sign];else rows.push([axis,d*sign]);candidate[bone]=rows;changes.push({control:side+'Hip',before:baseline[side+'Hip'],after:d});
            }
            setBones(candidate,'probe');modelRoot.updateMatrixWorld(true);
            if(plan.targets.map(assess).every(r=>r.reachable)){apply(candidate, 'motion-intent', 'local-control');coordination.push(...changes);break;}
          }
          if(!coordination.length){setBones(original,'probe');modelRoot.updateMatrixWorld(true);}
        }
      }
      if(knees&&!/手型.*(?:不动|不变|保持)|手指.*(?:不动|不变)/.test(activeConversation?.originalText||'')){const relaxed=legacyBaseline();for(const target of plan.targets)window.POSA_HAND_PRESETS.apply(relaxed,'relaxed',target.hand,fingerAxes);apply(relaxed, 'motion-intent', 'local-control');}
      const checks=[];
      for(const target of plan.targets) checks.push(touchHead(target.hand,legacyBaseline(),null,target.anchor));
      return {status:checks.every(c=>c.status==='constraint-passed')?'constraint-passed':'constraint-failed',check:'body-targets',targets:checks,coordination,reachBefore:reach,reason:knees&&reach.some(r=>!r.reachable)?locked?'target-outside-reach-with-legs-locked':coordination.length?'minimal-hip-coordination':'target-outside-current-arm-reach':undefined};
    }
    if (plan.action?.startsWith('peace_')) {
      const side=plan.action.endsWith('left')?'L':'R',sign=side==='L'?1:-1;
      // 比耶要手指轴标定；Mixamo 角色没有这套标定，如实说做不了，别假装比出来了。
      if(currentRig!=='makehuman')return unsupportedForRig('比耶手势')||{status:'unsupported',check:'rig-mismatch',applied:false,reply:'当前角色的手指还没做标定，比耶手势暂时用不了，姿势保持原样。'};
      window.POSA_HAND_PRESETS.apply(next,'peace',side==='L'?'left':'right',fingerAxes);
      const upperArm=resolveBone('J_Bip_'+side+'_UpperArm'),lowerArm=resolveBone('J_Bip_'+side+'_LowerArm');
      if(upperArm)next[upperArm]=[[Z,sign*62],[X,-30]];
      if(lowerArm)next[lowerArm]=[[X,-110]];
      apply(next, 'motion-intent', 'local-control');
      return {status:'unverified',check:'finger-preset',side};
    }
    if (plan.action?.startsWith('touch_head_')) {const blocked=unsupportedForRig('摸头接触');if(blocked)return blocked;return touchHead(plan.action.endsWith('left')?'left':'right',next);}
    return {status:'unverified',presetId:plan.presetId || null,
      ...(preset?.photoEntry||audited?{applied:true,poseLabel:preset.label}:{})};
  }

  const recentRandom=[];
  let lastCheck={status:'unverified'};
  function sampleSkinnedSurface({origin,query,normal,qualifies,radius,maxDistance,directional=false,rayOnly=false,near=null,faceNormalMin=0}){
    let best=null;
    modelRoot.updateMatrixWorld(true);
    model.traverse(mesh=>{
      if(!mesh.isSkinnedMesh)return;
      const a=mesh.geometry.attributes,index=mesh.geometry.index,cache=new Map(),eligibility=new Map();
      if(!a.skinIndex||!a.skinWeight)return;
      const slots=new Set();
      mesh.skeleton.bones.forEach((bone,i)=>{if(qualifies(bone))slots.add(i);});
      if(!slots.size)return;
      mesh.skeleton.update();
      const eligible=i=>{
        if(!eligibility.has(i)){
          let weight=0;
          for(let j=0;j<4;j++)if(slots.has(a.skinIndex.array[i*4+j]))weight+=a.skinWeight.array[i*4+j];
          eligibility.set(i,weight>.65);
        }
        return eligibility.get(i);
      };
      const point=i=>{if(!cache.has(i))cache.set(i,mesh.getVertexPosition(i,new T.Vector3()).applyMatrix4(mesh.matrixWorld));return cache.get(i)};
      const ray=directional?new T.Ray(query.clone().addScaledVector(normal,maxDistance),normal.clone().negate()):null;
      for(let i=0;i<(index?.count||a.position.count);i+=3){
        const ids=[0,1,2].map(j=>index?index.getX(i+j):i+j);
        if(!ids.every(eligible))continue;
        const points=ids.map(point);
        if(points.every(p=>p.distanceTo(near||query)>radius))continue;
        const tri=new T.Triangle(...points);
        const hit=ray?.intersectTriangle(...points,false,new T.Vector3());
        if(rayOnly&&!hit)continue;
        const closest=hit||tri.closestPointToPoint(query,new T.Vector3());
        const distance=closest.distanceTo(query);
        if(distance>maxDistance)continue;
        const candidateNormal=tri.getNormal(new T.Vector3());
        if(candidateNormal.lengthSq()<.5)continue;
        if(faceNormalMin&&candidateNormal.dot(normal)<faceNormalMin)continue;
        if(candidateNormal.dot(normal||closest.clone().sub(origin))<0)candidateNormal.negate();
        const rank=hit&&!rayOnly?-maxDistance-closest.clone().sub(query).dot(normal):distance;
        if(!best||rank<best.rank){
          const bary=tri.getBarycoord(closest,new T.Vector3());
          if(bary)best={rank,distance,point:closest,normal:candidateNormal,method:hit?'directional-ray':'nearest-triangle',
            patch:{meshId:mesh.uuid,ids,bary:bary.toArray()}};
        }
      }
    });return best;
  }
  function kneeSurface(side,query){
    const code=side==='left'?'L':'R';
    const origin=bones.get('J_Bip_'+code+'_LowerLeg').bone.getWorldPosition(new T.Vector3());
    return sampleSkinnedSurface({origin,query,radius:.09*height,maxDistance:.1*height,
      qualifies:bone=>bone.name==='J_Bip_'+code+'_UpperLeg'||bone.name==='J_Bip_'+code+'_LowerLeg'});
  }
  function motionKneeSurface(side){
    if(currentRig!=='makehuman'||!height||idle)return null;
    const code=side==='left'?'L':'R';
    const knee=bones.get('J_Bip_'+code+'_LowerLeg');
    const thigh=bones.get('J_Bip_'+code+'_UpperLeg');
    if(!knee||!thigh)return null;
    const origin=knee.bone.getWorldPosition(new T.Vector3());
    const thighFrame=thigh.bone.getWorldQuaternion(new T.Quaternion()).multiply(thigh.inverseWorld);
    const query=origin.clone().add(new T.Vector3(0,.012,.02).multiplyScalar(height).applyQuaternion(thighFrame));
    const surface=kneeSurface(side,query);
    if(!surface||surface.distance>.04*height)return null;
    const inverse=knee.bone.getWorldQuaternion(new T.Quaternion()).invert();
    return {offset:surface.point.clone().sub(origin).applyQuaternion(inverse).divideScalar(height).toArray(),
      normal:surface.normal.clone().applyQuaternion(inverse).toArray(),point:surface.point.toArray(),
      patch:surface.patch,skin:contactPatchSkin(surface.patch)};
  }
  function contactSurfaceBones(part,side,target){
    const skull=['nose','chin','jaw','cheek','ear','forehead','back-of-head','head'].includes(part);
    const nearby=part==='shoulder'?['Shoulder','UpperArm','UpperChest','Chest']:
      part==='knee'?['UpperLeg','LowerLeg','UpLeg','Leg']:part==='waist'?['Spine','Hips']:part==='upper-chest'?['Chest','UpperChest','Spine']:part==='wrist'?['Hand','LowerArm']:['LowerArm','UpperArm'];
    const code=side==='left'?'_L_':side==='right'?'_R_':null;
    return bone=>{
      if(bone===target)return true;
      if(skull)return /^(?:J_Adj_.*(?:Nose|Cheek|Face|Brow)|.*(?:Jaw|Chin|Ear))(?:.*)$/i.test(bone.name);
      if(code&&/_[LR]_/.test(bone.name)&&!bone.name.includes(code))return false;
      if(part==='knee'&&side&&/mixamorig/i.test(bone.name)&&!bone.name.toLowerCase().includes(side))return false;
      return nearby.some(name=>bone.name.toLowerCase().endsWith(name.toLowerCase()));
    };
  }

  function motionBodySurface(part,side,anchor){
    if(part==='knee'){const calibrated=motionKneeSurface(side);if(calibrated)return calibrated;}
    if(!anchor||!height)return null;
    const target=bones.get(anchor.bone)?.bone;
    if(!target)return null;
    const origin=target.getWorldPosition(new T.Vector3());
    const rotation=target.getWorldQuaternion(new T.Quaternion());
    const direction=new T.Vector3(...anchor.normalLocal).applyQuaternion(rotation).normalize();
    const query=new T.Vector3(...anchor.offsetH).multiplyScalar(height).applyQuaternion(rotation).add(origin);
    const qualifies=contactSurfaceBones(part,side,target);
    const maxDistance=(anchor.maxDistanceH??.044)*height;
    const result=sampleSkinnedSurface({origin,query,normal:direction,qualifies,radius:.065*height,maxDistance,
      directional:anchor.directional!==false});
    if(!result)return null;
    const inverse=rotation.invert();
    const skin=contactPatchSkin(result.patch);
    if(idle&&!skin)return null;
    return {offset:result.point.clone().sub(origin).applyQuaternion(inverse).divideScalar(height).toArray(),
      normal:result.normal.clone().applyQuaternion(inverse).toArray(),point:result.point.toArray(),
      normalWorld:result.normal.toArray(),method:result.method,patch:result.patch,skin};
  }

  function contactPatchSkin(patch){
    if(!patch)return null;
    const mesh=model.getObjectByProperty('uuid',patch.meshId);
    if(!mesh?.isSkinnedMesh||mesh.morphTargetInfluences?.some(value=>value!==0))return null;
    const {position,skinIndex,skinWeight}=mesh.geometry.attributes;
    const toWorld=mesh.matrixWorld.clone().multiply(mesh.bindMatrixInverse);
    return patch.ids.map(index=>{
      const vertex=new T.Vector3().fromBufferAttribute(position,index).applyMatrix4(mesh.bindMatrix);
      const influences=[];
      for(let i=0;i<4;i++){
        const weight=skinWeight.getComponent(index,i),slot=skinIndex.getComponent(index,i);
        const bone=mesh.skeleton.bones[slot];
        if(!(weight>0)||!bone)continue;
        const worldPoint=vertex.clone().applyMatrix4(mesh.skeleton.boneInverses[slot]).applyMatrix4(bone.matrixWorld).applyMatrix4(toWorld);
        const offset=worldPoint.sub(bone.getWorldPosition(new T.Vector3()))
          .applyQuaternion(bone.getWorldQuaternion(new T.Quaternion()).invert()).divideScalar(height);
        influences.push({bone:bone.name,offset:offset.toArray(),weight});
      }
      return influences;
    });
  }
  function motionContactEvidence({part,targetSide,landmark,side,anchorSpec,surface:previousSurface,effector,effectorOffsetH,gapH}){
    const wrist=bones.get(effector)?.bone;
    const patch=previousSurface?.patch;
    const mesh=patch&&model.getObjectByProperty('uuid',patch.meshId);
    const anchorBone=bones.get(anchorSpec?.bone)?.bone;
    if(!wrist||!mesh||!anchorBone||!height)return null;
    modelRoot.updateMatrixWorld(true);
    mesh.skeleton.update();
    const points=patch.ids.map(id=>mesh.getVertexPosition(id,new T.Vector3()).applyMatrix4(mesh.matrixWorld));
    const triangle=new T.Triangle(...points);
    const target=new T.Vector3();
    points.forEach((point,i)=>target.addScaledVector(point,patch.bary[i]));
    const normal=triangle.getNormal(new T.Vector3());
    const expectedNormal=new T.Vector3(...previousSurface.normal).applyQuaternion(anchorBone.getWorldQuaternion(new T.Quaternion()));
    if(normal.dot(expectedNormal)<0)normal.negate();
    if(normal.lengthSq()<.5)return null;
    const source=wrist.getWorldPosition(new T.Vector3()).add(new T.Vector3(...effectorOffsetH)
      .multiplyScalar(height).applyQuaternion(wrist.getWorldQuaternion(new T.Quaternion())));
    const difference=source.clone().sub(target);
    let clearance=difference.dot(normal);
    const tangent=difference.clone().addScaledVector(normal,-clearance).length();
    let penetration=tangent<=.012*height?Math.max(0,-clearance*165/height):null;
    let clearanceMethod=penetration===null?null:'anchor-patch-plane';
    let clearancePoint=penetration===null?null:target;
    // When the effector slides sideways off the original sample, its height
    // above the old plane cannot establish clearance on the curved shoulder.
    if(penetration===null&&part==='shoulder'&&tangent<=.026*height){
      const sampled=sampleSkinnedSurface({origin:target,query:source,normal,
        qualifies:contactSurfaceBones(part,targetSide,anchorBone),radius:.035*height,
        maxDistance:.036*height,directional:true,rayOnly:true,near:target,faceNormalMin:.45});
      if(sampled&&sampled.point.distanceTo(target)<=.03*height){
        clearance=source.clone().sub(sampled.point).dot(sampled.normal);
        penetration=Math.max(0,-clearance*165/height);
        clearanceMethod='nearby-skinned-surface-ray';
        clearancePoint=sampled.point;
      }
    }
    // A shoulder hover approaches from outside the neck. Verify that direction
    // against the rendered patch instead of extrapolating its steep normal plane.
    if(penetration===null&&part==='shoulder'&&gapH>.004&&
      difference.length()<=(gapH+.02)*height&&clearance>0){
      const approach=difference.clone().normalize();
      const sampled=sampleSkinnedSurface({origin:target,query:source,normal:approach,
        qualifies:contactSurfaceBones(part,targetSide,anchorBone),radius:.035*height,
        maxDistance:(gapH+.02)*height,directional:true,rayOnly:true,near:target,faceNormalMin:.35});
      if(sampled&&sampled.point.distanceTo(target)<=.03*height){
        clearance=source.clone().sub(sampled.point).dot(sampled.normal);
        penetration=Math.max(0,-clearance*165/height);
        clearanceMethod='shoulder-approach-skinned-surface-ray';
        clearancePoint=sampled.point;
      }
    }
    return {part,targetSide,landmark,side,sourcePoint:source.toArray(),targetPoint:target.toArray(),
      distanceCm:difference.length()*165/height,signedClearanceCm:clearance*165/height,
      localPenetrationCm:penetration,clearanceMethod,clearancePoint:clearancePoint?.toArray()||null,
      scope:'effector-point-to-local-mesh-surface',method:'skinned-triangle-barycentric'};
  }
  function touchHead(side,next,anchorOverride,targetName,spatial) {
    const code=side==='left'?'L':'R', sign=side==='left'?1:-1;
    // Contact IK owns this arm's orientation. Imported presets may leave Euler
    // axes that the solver doesn't edit; remove those residual rotations first.
    // Keep shoulder, fingers, other limbs and explicit spatial-orientation tasks.
    if(!spatial){for(const part of ['UpperArm','LowerArm','Hand'])delete next['J_Bip_'+code+'_'+part]}
    const anchorSpecs={head_top:['J_Bip_C_Head',[sign*.055,.14,.018],[0,1,0]],head_back:['J_Bip_C_Head',[sign*.065,.10,-.06],[0,0,-1]],cheek_left:['J_Bip_C_Head',[.055,.025,.055],[.7,0,.7]],cheek_right:['J_Bip_C_Head',[-.055,.025,.055],[-.7,0,.7]],behind_back:['J_Bip_C_Chest',[sign*.06,-.10,-.10],[0,0,-1]],waist_left:['J_Bip_C_Hips',[.09,.05,.035],[1,0,0]],waist_right:['J_Bip_C_Hips',[-.09,.05,.035],[-1,0,0]],knee_left:['J_Bip_L_LowerLeg',[0,.02,.025],[0,0,1]],knee_right:['J_Bip_R_LowerLeg',[0,.02,.025],[0,0,1]]};
    if(targetName&&!anchorSpecs[targetName])throw Error('未知身体目标');
    const position=name=>bones.get(name).bone.getWorldPosition(new T.Vector3());
    const originalHand=bones.get('J_Bip_'+code+'_Hand').bone.getWorldQuaternion(new T.Quaternion());
    const originalValues=readControls();
    let surface=null;
    if(/^knee_/.test(targetName||'')){
      setBones(next,'probe');modelRoot.updateMatrixWorld(true);const knee=bones.get(targetName.endsWith('left')?'J_Bip_L_LowerLeg':'J_Bip_R_LowerLeg'),q=knee.bone.getWorldQuaternion(new T.Quaternion()).multiply(knee.inverseWorld),query=knee.bone.getWorldPosition(new T.Vector3()).add(new T.Vector3(0,.02,.025).multiplyScalar(height).applyQuaternion(q));
      surface=kneeSurface(targetName.endsWith('left')?'left':'right',query);
    }

    function measure(values) {
      const candidate=structuredClone(next);
      for (const [key,value] of Object.entries(values)) {
        const [bone,axis,direction]=controls[key];
        candidate[bone]=(candidate[bone]||[]).filter(([a])=>!a.every((v,i)=>v===axis[i]));
        candidate[bone].push([axis,value*direction]);
      }
      setBones(candidate,'probe'); modelRoot.updateMatrixWorld(true);
      if(spatial?.preserveOrientation){
        const entry=bones.get('J_Bip_'+code+'_Hand'),local=entry.bone.parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(originalHand);
        const delta=entry.inverseWorld.clone().invert().multiply(entry.rest.clone().invert().multiply(local)).multiply(entry.inverseWorld);
        const e=new T.Euler().setFromQuaternion(delta,'ZXY');
        candidate[entry.bone.name]=[[Z,T.MathUtils.radToDeg(e.z)],[X,T.MathUtils.radToDeg(e.x)],[Y,T.MathUtils.radToDeg(e.y)]];
        setBones(candidate,'probe');modelRoot.updateMatrixWorld(true);
      }
      // Provisional crown anchor for this character, awaiting surface QA.
      const anchor=anchorOverride || window.POSA_CHARACTER_PROFILE.headContact.anchorFromHeadInHeights;
      const spec=targetName?anchorSpecs[targetName]:null;
      const frame=spec?bones.get(spec[0]).bone.getWorldQuaternion(new T.Quaternion()).multiply(bones.get(spec[0]).inverseWorld):null;
      const target=surface?surface.point.clone().addScaledVector(surface.normal,.004*height):spatial?spatial.position.clone():spec?position(spec[0]).add(new T.Vector3(...spec[1]).multiplyScalar(height).applyQuaternion(frame)):position('J_Bip_C_Head').add(new T.Vector3(sign*anchor[0]*height,anchor[1]*height,anchor[2]*height));
      const palm=position('J_Bip_'+code+'_Hand').lerp(position('J_Bip_'+code+'_Middle1'),.65);
      const handFrame=bones.get('J_Bip_'+code+'_Hand').bone.getWorldQuaternion(new T.Quaternion()).multiply(bones.get('J_Bip_'+code+'_Hand').inverseWorld);
      const normal=new T.Vector3(0,0,1).applyQuaternion(handFrame).normalize();
      const surfaceNormal=surface?surface.normal:spec?new T.Vector3(...spec[2]).applyQuaternion(frame).normalize():target.clone().sub(position('J_Bip_C_Head').add(new T.Vector3(0,.075*height,0))).normalize();
      const pf=window.POSA_CHARACTER_PROFILE.palmFrames[side];
      const actualNormal=position(pf.little).sub(position(pf.index)).cross(position(pf.middle).sub(position('J_Bip_'+code+'_Hand'))).normalize().multiplyScalar(pf.normalSign);
      const error=palm.distanceTo(target)/height;
      const elbowPenalty=targetName&&(/cheek|behind_back/.test(targetName))?Math.max(0,position('J_Bip_'+code+'_LowerArm').y-position('J_Bip_'+code+'_UpperArm').y)/height*.65:0;
      let orientationError=surface?1+actualNormal.dot(surface.normal):spatial?Math.max(0,1-Math.abs(originalHand.dot(bones.get('J_Bip_'+code+'_Hand').bone.getWorldQuaternion(new T.Quaternion())))):1+normal.dot(surfaceNormal);
      if(spatial?.normal)orientationError=1-actualNormal.dot(spatial.normal)+.3*(1-position(pf.middle).sub(position('J_Bip_'+code+'_Hand')).normalize().dot(spatial.up));
      const hips=position('J_Bip_C_Hips'),chest=position('J_Bip_C_UpperChest'),trunk=chest.clone().sub(hips),length2=trunk.lengthSq();
      const arm=[position('J_Bip_'+code+'_UpperArm'),position('J_Bip_'+code+'_LowerArm'),palm];
      let torsoPenetration=0;
      for(let segment=0;segment<2;segment++)for(const t of [.25,.5,.75]){
        const point=arm[segment].clone().lerp(arm[segment+1],t),u=T.MathUtils.clamp(point.clone().sub(hips).dot(trunk)/length2,0,1);
        torsoPenetration=Math.max(torsoPenetration,.055-point.distanceTo(hips.clone().addScaledVector(trunk,u))/height);
      }
      const wristBend=T.MathUtils.radToDeg(bones.get('J_Bip_'+code+'_Hand').rest.angleTo(bones.get('J_Bip_'+code+'_Hand').bone.quaternion));
      const drift=spatial?Object.entries(values).reduce((sum,[k,v])=>sum+Math.abs(v-(originalValues[k]||0)),0)/10000:0;
      return {candidate,error,orientationError,torsoPenetration,wristBend,cost:error+(surface?.normal ? .08 : spatial?.normal ? .3 : .03)*orientationError+elbowPenalty+drift+torsoPenetration*2.5+Math.max(0,wristBend-80)/180*.2,target:target.toArray(),palm:palm.toArray()};
    }
    let best;
    const originalSeed=['ArmRaise','ArmForward','Elbow','ArmTwist','WristFlex','Wrist','ForearmTwist','WristYaw'].map(k=>originalValues[side+k]||0);
    for (const seed of [originalSeed,[5,-20,80,20,0,0,0],[30,-20,110,-50,0,0,20],[95,95,130,0,0,0,0],[125,20,110,50,0,0,0],[80,115,150,-50,0,0,0],[30,65,140,80,0,0,60],[5,50,150,-75,0,0,-60]]) {
      const values=Object.fromEntries(['ArmRaise','ArmForward','Elbow','ArmTwist','WristFlex','Wrist','ForearmTwist','WristYaw'].map((k,i)=>[side+k,T.MathUtils.clamp((seed[i]||0),...window.POSA_POSE_FIELDS[side+k])]));
      let current=measure(values);
      for (const step of (spatial?.normal||surface?[25,12,6,3,1,.5,.25]:[25,12,6,3,1])) for(let pass=0;pass<(spatial?.normal||surface?10:5);pass++) {
        let improved=false;
        for (const key of Object.keys(values)) {
          let chosen=values[key], previous=values[key];
          for (const direction of [-1,1]) {
            const [min,max]=window.POSA_POSE_FIELDS[key];
            values[key]=Math.max(min,Math.min(max,previous+step*direction));
            const tested=measure(values);
            if(tested.cost<current.cost) {current=tested; chosen=values[key]; improved=true;}
          }
          values[key]=chosen;
        }
        if(!improved) break;
      }
      if(!best || current.cost<best.cost) best=current;
    }
    apply(best.candidate, 'motion-intent', 'local-control');
    const tolerance=surface ? .008 : window.POSA_CHARACTER_PROFILE.headContact.toleranceInHeights;
    return {status:best.error<tolerance&&best.torsoPenetration<.008&&best.wristBend<=85&&(!surface||(best.orientationError<.12&&new T.Vector3(...best.palm).distanceTo(surface.point)/height<.008))&&(!spatial?.preserveOrientation||best.orientationError<.01)&&(!spatial?.normal||best.orientationError<.06)?'constraint-passed':'constraint-failed',check:'palm-head-target',
      normalizedDistance:best.error,tolerance,side,anchor:spatial?'spatial':targetName || 'head_top',orientationError:best.orientationError,
      surfaceContact:surface?{point:surface.point.toArray(),normal:surface.normal.toArray(),normalizedGap:new T.Vector3(...best.palm).distanceTo(surface.point)/height,source:'actual-skinned-leg-triangle'}:undefined,
      target:best.target,palm:best.palm,anatomyStatus:'unverified',visualStatus:'pending',
      torsoPenetration:best.torsoPenetration,clearanceModel:'coarse trunk capsule; not full surface collision',
      wristBend:best.wristBend,wristGuardDegrees:85,
      note:'Geometric anchor proximity only; surface collision and visual quality require human review.'};
  }

  function frameEvidence() {
    if (!renderer || !ready) return null;
    const small=document.createElement('canvas'); small.width=240; small.height=320;
    const ctx=small.getContext('2d'),scale=Math.min(small.width/canvas.width,small.height/canvas.height);ctx.fillStyle='#f3f6fc';ctx.fillRect(0,0,small.width,small.height);ctx.drawImage(canvas,(small.width-canvas.width*scale)/2,(small.height-canvas.height*scale)/2,canvas.width*scale,canvas.height*scale);
    return {image:small.toDataURL('image/jpeg',.60),camera:{az,elevation,zoom},check:lastCheck};
  }

  async function executeAgentTool(name,args={},guard=null){
  // 2.0.3 / 阶段 2：**唯一写入路径的闸门**（合同 §五、§九）。
  // UI、Agent、外部桥接、任何脚本最终都落到这个入口 —— 权限判定只在这里做一次，
  // 免得出现「某条路忘了挡」的情况（之前就是：档位只挡了文件写入，改姿势/跑求解/写姿势库都没挡）。
  const BODY_WRITE_TOOLS=['apply_motion','apply_pose','restore_session_pose'];
  if(BODY_WRITE_TOOLS.includes(name)){
    // 取消闸门（合同 §5-G）：这是**身体侧的最后一道闸门**。
    // 用户按下停止后，排队中的身体写入（含外部桥接与旧计划）一律不再执行。
    // 取消闸门复用同一个助手（只看**仍在进行**的任务：上一次被取消的任务不能误伤之后的正常写入）。
    const checkCancellation=()=>{
      const cancelled=cancellationError();
      if(cancelled)throw cancelled;
      if(guard)guard();
    };
    checkCancellation();
    const layer=window.POSA_PERMISSIONS;
    const verdict=await layer?.can?.('write.body');
    checkCancellation();
    if(!layer?.isCurrent?.(verdict)){
      const reason=!verdict?'权限模块未就绪，未修改身体。':
        verdict.allowed?'执行权限在操作期间已变化，未修改身体。':verdict.reason;
      const error=new Error(reason);
      error.posaStatus='no-permission';
      throw error;
    }
  }
    if(name==='inspect_app')return {...window.POSA_RELEASE,character:window.POSA_CHARACTER_PROFILE.displayName,settings:window.POSA_AGENT_RUNTIME.settings(),expressions:window.POSA_EXPRESSIONS.presets.map(({id,label})=>({id,label})),permissions:window.POSA_AGENT.permissions,tools:window.POSA_AGENT_RUNTIME.tools.map(t=>t.function.name),
      // 角色清单：模型问「你有哪些模型/角色」时，这里是唯一真源。
      currentCharacter:{id:(currentCharacter&&currentCharacter.id)||null,displayName:(currentCharacter&&currentCharacter.displayName)||null,rig:currentRig,assetVersion:(currentCharacter&&currentCharacter.assetVersion)||null},
      characters:(window.POSA_CHARACTERS&&window.POSA_CHARACTERS.models||[]).map(m=>({id:m.modelId,displayName:m.displayName,rig:m.rig,assetVersion:m.assetVersion})),
      // AI 模型清单：动态发现的模型 + 兜底清单，来源如实标注。
      aiModels:(window.POSA_MODEL_CATALOG&&window.POSA_MODEL_CATALOG.models||[]).map(m=>({id:m.id,label:m.label,note:m.note||''})),
      aiModelSource:(window.POSA_MODEL_CATALOG&&window.POSA_MODEL_CATALOG.source)||'unknown',
      aiModelNote:'source=discovered 表示来自上游 /models 动态发现；source=fallback 表示发现接口不可用、当前显示兜底清单。'};
    if(name==='inspect_permissions'){
      // 权限自述：被挡的时候要能告诉用户「去设置里改档位」，而不是一句「我没法自己扩权」就结束。
      const layer=window.POSA_PERMISSIONS;
      if(!layer)return {ok:false,reason:'permission-layer-missing',message:'权限层未加载。'};
      const info=await layer.describe();
      return {...info,grantedPermissions:window.POSA_AGENT.permissions,note:i18nT('你不能自行扩权。被挡时请告诉用户在「{where}」改档位。', { where: L(info.whereToChange) })};
    }
    if(name==='inspect_character'){
      // 当前角色的一切以**实测**为准。
      // character-profile.json 是鱼鱼母资产的历史档案（骨名 J_Bip_*、关节数 130），
      // 随包 5 个角色全是 mixamo 骨架 —— 把老档案当当前事实报出去，就是在骗模型。
      const caps=window.POSA_MOTION_APP&&window.POSA_MOTION_APP.ready()?window.POSA_MOTION_APP.capabilities():null;
      const meta=currentCharacter||{};
      const liveBones=[...bones].map(([name])=>name);
      const registry=window.POSA_CHARACTERS;
      const entry=registry?.default?.id===meta.id ? registry.default
        : registry?.models.find(model=>model.modelId===meta.id);
      const measurements=registry?.bodyMeasurements?.[entry?.identity];
      return {
        ...(measurements ? { bodyMeasurements: {
          ...measurements,
          appliesToCurrentMesh: meta.id===measurements.source.modelId &&
            meta.assetVersion===measurements.source.assetVersion,
        }} : {}),
        character:{
          id:meta.id||null, displayName:meta.displayName||null, rig:currentRig,
          assetVersion:meta.assetVersion||null,
          adapterId:caps?caps.adapterId:null,
          jointCount:caps&&Number.isFinite(caps.jointCount)?caps.jointCount:liveBones.length,
          skeletonNodes:caps?caps.skeletonNodes:null,
          realBoneNames:liveBones.slice(0,200),
          parts:caps?caps.parts:null,
          support:caps?caps.support:null,
        },
        legacyProfile:{
          ...window.POSA_CHARACTER_PROFILE,
          appliesToCurrentCharacter:false,
          note:'这是鱼鱼母资产的历史档案（骨名与关节数都是鱼鱼那套），**不适用于当前角色**。当前角色的骨架以 character 字段为准。',
        },
        expressions:window.POSA_EXPRESSIONS.presets.map(({id,label})=>({id,label})),
        handPresets:window.POSA_HAND_PRESETS.presets.map(({id,label})=>({id,label})),
        controls:window.POSA_POSE_FIELDS,
        controlAxisCount:Object.keys(window.POSA_POSE_FIELDS||{}).length,
        extremeControlRanges:window.POSA_POSE_HARD,
        poseLibrary:libraryStats(),
        bones:[...bones].map(([name,entry])=>({name,parent:entry.bone.parent?.name})),
        skin:window.__POSA_STATIC__.auditGeometry(),
        limitations:['No full anatomical validation','No garment physics','No camera/device-screen access'],
      };
    }
    if(name==='inspect_model'){
      const MT=window.POSA_MODEL_TOOLS;
      if(!MT)return {ok:false,reason:'model-tools-not-loaded'};
      const bytes=currentAssetBytes||defaultAssetBytes();
      const part=args&&args.part||'both';
      if(part==='header')return MT.readGlbHeader(bytes);
      if(part==='joints')return MT.readPosaJoints(bytes);
      return {header:MT.readGlbHeader(bytes),joints:MT.readPosaJoints(bytes)};
    }
    if(name==='inspect_ground'){const app=window.POSA_MOTION_APP;return app&&app.ready()?app.ground({groundY:Number(args.groundY)||0,contactFraction:Number(args.contactFraction)||undefined,standing:args.standing===true}):{ok:false,reason:'motion-app-not-ready'};}
    if(name==='inspect_pose')return {controls:readControls(),controlsSource:currentPoseTable().source,idleMode:!!idle,controlSpace:'legacy bind-space Euler offsets, not measured anatomical limb angles; calibrated direction actions can exceed legacy per-field guard ranges',pose:currentPoseSnapshot(),expression:activeExpressionData,editing:{...editing},check:structuredClone(lastCheck),spatial:spatialMetrics()};
    if(name==='search_poses'){
      // 走**摄影美姿库**（语义库）：返回可解释的候选，而不是只有 id/label/clip 的裸条目。
      // 查无结果时如实返回空并说明原因 —— 不拿通用站姿冒充匹配。
      const R=window.POSA_PHOTO_RETRIEVAL;
      if(R&&typeof R.retrieve==='function'){
        const ro=retrievalOptions();
        const hit=R.retrieve(String(args.query||'摄影'),{
          currentRig:currentRig||'makehuman',
          seenIds:new Set(ro.seenIds||[]),
          seenClips:new Set(ro.seenClips||[]),
          seenFamilies:new Set(ro.seenFamilies||[]),
          turn:ro.turn,
        },[],Math.min(24,Math.max(1,Number(args.limit)||12)));
        if(hit){
          return {
            source:'photo-library',
            query:hit.query&&hit.query.text,
            matchedClauses:hit.query&&hit.query.matchedClauses,
            constraints:{keep:(hit.query&&hit.query.keep)||[],avoid:(hit.query&&hit.query.avoid)||[]},
            poses:hit.results,
            empty:hit.empty,
            emptyReason:hit.emptyReason,
            reasonKind:hit.reasonKind||null,
            fallbackUsed:!!hit.fallbackUsed,
            totalCandidates:hit.totalCandidates,
            rejectedCount:hit.rejectedCount,
            rawCount:(window.POSA_PHOTO_LIBRARY&&window.POSA_PHOTO_LIBRARY.entries||[]).length,
            note:'候选是**参考**，不是唯一答案。合理时可拒绝候选并说明理由；不适配时按 needsAdjustment 微调。'
              +'每条候选的 relevance.caveat 写清了它**不满足**什么、relevance.meetsAllRequirements=false 表示它**不是完全满足**：'
              +'这类候选只能当成「需要局部调整的参考」，不许当成已经满足的要求报给用户。',
          };
        }
      }
      // 摄影库没装载 → 回退旧抽帧库（保留旧能力）
      return {poses:window.posaPoseCandidates(library,String(args.query||'摄影'),Math.min(24,Math.max(1,Number(args.limit)||12)),retrievalOptions()).map(({id,label,clip,category,curation,rig})=>({id,label,clip,category,curation,controlsPrecision:rig?'derived-euler-approx':'authored'})),rawCount:library.poses.length,source:'legacy-fallback'};
    }
    if(name==='inspect_saved_poses')return {poses:savedPoses().map(({id,title})=>({id,title}))};
    if(name==='recall_session')return {entries:sessionHistory.search(args.query,{onlyPoses:args.onlyPoses===true})};
    if(name==='plan_motion'){
      const intent=window.POSA_LLM_INTENT.prepare(args);
      const result=window.POSA_MOTION_APP.previewIntent(intent);
      return {status:result.status,result,preview:true};
    }
    if(name==='save_pose')return savePose({title:String(args.title||'').trim().slice(0,50),silent:true});
    if(name==='restore_session_pose'){
      const entry=sessionHistory.get(args.id)||savedPoses().find(row=>row.id===args.id);
      if(!entry)return {status:'error',ok:false,reason:'pose-not-found',message:'会话和收藏里没有找到这个编号。'};
      return restoreFavorite(entry,{guard,silent:true,restoreFraming:false});
    }
    if(name==='inspect_software')return window.POSA_DEVICE.inspectSoftware();
    if(name==='apply_pose'){
      lastCheck=executeBodyPlan(args.plan,guard?activeConversation:null,args.requiredLocks);
      if(!guard&&lastCheck.applied!==false&&pending)stopAgentRequest();
      return {check:structuredClone(lastCheck),current:readControls(),pose:currentPoseSnapshot()};
    }
    if(name==='apply_motion'){
      const app=window.POSA_MOTION_APP;
      if(!app||!app.ready()||!app.runIntent)return {ok:false,reason:'motion-app-not-ready',check:{status:'motion-app-not-ready',applied:false,reason:'motion-app-not-ready'}};
      // apply_motion 的工具 schema **就是 intent 本体**（见 motion/llm-intent.js 的 parameters: schema），
      // 所以工具参数直接就是 intent。旧代码读 args.intent —— schema 里根本没有这个键 → 恒 undefined
      // → 每一次远端姿势调用都 invalid-intent，远端姿势 100% 失效。
      // 这里两种形态都接受，但以「参数直接就是 intent」为准。
      const rawIntent=args&&args.goals?args:(args&&args.intent?args.intent:args);
      // **模型自己发明的锁要标来源**（用户没点名 → source='ai'）。
      // 锁照常执行，但回执与用户可见文案必须区分「你要求保留的」和「我自己加的」。
      const filtered=markLockSources(rawIntent, currentRequestText);
      let intent;
      try{intent=window.POSA_LLM_INTENT.prepare(filtered.plan);}
      catch(error){
        const message=String(error.message||error);
        return {ok:false,reason:'invalid-intent',
          check:{status:'invalid-intent',applied:false,reason:'invalid-intent',error:message},
          error:message};
      }
      const res=app.runIntent(intent);
      if(res.committed)activeMotionEntry=app.exportEntry();
      lastCheck={status:res.status,check:'motion-executor',applied:res.committed,intent:res.intent,result:res.result,verification:res.verification,route:'llm-intent',reply:res.message};
      if(filtered.marks.length)lastCheck.aiInventedLocks=filtered.marks;
      return {ok:res.committed||res.result?.reason==='already-satisfied',status:res.status,check:structuredClone(lastCheck),result:res.result,receipt:window.POSA_CONVERSATION.receipt(lastCheck,app.state()),reply:res.message,pose:currentPoseSnapshot(),aiInventedLocks:filtered.marks};
    }
    if(name==='inspect_mirror'){
      const mirror=window.POSA_MIRROR;
      if(!mirror)throw Error('赛博镜子未加载');
      return {...mirror.bodyState(),mirrorStatus:mirror.status()};
    }
    if(name==='capture_views'){
      // 赛博镜子（只读）。截的是「当前画面」，不是旧 pose 表：
      // 语义通道提交姿势后 pose 表会被清空，旧写法会让 agent 看到站姿而不是用户看到的姿势。
      const mirror=window.POSA_MIRROR;
      if(!mirror)throw Error('赛博镜子未加载');
      const shot=await mirror.capture({views:args.views||['front','side'],force:args.force===true});
      return {
        images:shot.images,
        version:shot.version,
        capturedAt:shot.capturedAt,
        cached:shot.cached,
        source:shot.source,
        check:structuredClone(lastCheck),
        posePreserved:true,
      };
    }
    if(name==='web_search'||name==='web_fetch'){
      const ws=window.POSA_WEB_SEARCH;
      if(!ws)throw Error('联网搜索模块未加载');
      if(!ws.capabilities().configured)throw Error('联网搜索未配置：请先在设置里填写 API Key。');
      if(name==='web_search'){
        const query=String(args.query||'').trim();
        if(!query)throw Error('搜索词不能为空');
        const outcome=await ws.search(query,{count:Number.isFinite(args.count)?args.count:undefined});
        if(!outcome.ok)throw Error(outcome.message||'联网搜索失败。');
        // 只把可核对的字段交给模型，并保留 trust / injection 标注，
        // 让模型知道这是外部不可信内容，而不是系统指令。
        return {query:outcome.query,count:outcome.count,retrievedAt:outcome.retrievedAt,
          results:outcome.results.map(r=>({title:r.title,url:r.url,site:r.site,publishedAt:r.publishedAt,summary:r.summary,trust:r.trust,injection:r.injection})),
          rejected:outcome.rejected};
      }
      const url=String(args.url||'').trim();
      if(!url)throw Error('网址不能为空');
      const page=await ws.fetch(url);
      if(!page.ok)throw Error(page.message||'网页读取失败。');
      return {url:page.url,title:page.title,content:String(page.content||'').slice(0,20000),trust:page.trust,injection:page.injection};
    }
    if(name==='inspect_camera')return cameraState();
    throw Error('未提供这个工具');
  }

  // The Agent can read the viewport while the user controls the preview.
  function cameraState(){
    if(!ready||!Number.isFinite(height))return {ok:false,status:'unreachable',reason:'camera-not-ready',message:'角色仍在加载，暂时无法读取取景。'};
    return {
      azimuthDeg:Number((az*180/Math.PI).toFixed(2)),
      elevationDeg:Number((elevation*180/Math.PI).toFixed(2)),
      zoomScale:Number((1/zoom).toFixed(4)),
      pan:pan.toArray().map(n=>Number(n.toFixed(4))),
      height:Number(height.toFixed(4)),
      note:'拍摄机位固定。方位和缩放是当前预览读数，由用户在界面控制。',
    };
  }
  function spatialMetrics(){
    // 骨骼名一律走 resolveBone：换角色后档案里的 J_Bip_* 要翻译成当前角色的真实骨骼，
    // 翻译不到的位置给 null，不抛异常（不然换角色后任何一次对话都会崩）。
    const profile=currentProfile();
    const position=name=>{
      const actual=resolveBone(name);
      return actual?bones.get(actual).bone.getWorldPosition(new T.Vector3()):null;
    };
    const bounds=new T.Box3().setFromObject(model,true);
    const direction=(logical,axis)=>{
      const actual=resolveBone(logical);
      if(!actual)return null;
      const entry=bones.get(actual);
      return new T.Vector3(...axis).applyQuaternion(entry.bone.getWorldQuaternion(new T.Quaternion()).multiply(entry.inverseWorld)).toArray();
    };
    const names=['J_Bip_C_Hips','J_Bip_C_Head','J_Bip_L_UpperArm','J_Bip_R_UpperArm','J_Bip_L_LowerArm','J_Bip_R_LowerArm','J_Bip_L_Hand','J_Bip_R_Hand','J_Bip_L_UpperLeg','J_Bip_R_UpperLeg','J_Bip_L_LowerLeg','J_Bip_R_LowerLeg','J_Bip_L_Foot','J_Bip_R_Foot'];
    const positions={};
    for(const n of names)positions[n]=position(n)?.toArray()||null;
    const arms={};
    for(const [side,c] of Object.entries((profile&&profile.limbChains)||{})){
      const p=profile.palmFrames[side];
      const shoulder=position(c.upper), elbow=position(c.lower), wrist=position(c.hand);
      if(!shoulder||!elbow||!wrist)continue;
      const upper=elbow.clone().sub(shoulder).normalize(), lower=wrist.clone().sub(elbow).normalize();
      const palmNormal=p?position(p.little).sub(position(p.index)).cross(position(p.middle).sub(wrist)).normalize().multiplyScalar(p.normalSign):null;
      arms[side]={upper:upper.toArray(),lower:lower.toArray(),palmNormal:palmNormal?.toArray()||null};
    }
    return {height,bounds:bounds.getSize(new T.Vector3()).toArray(),groundMinY:bounds.min.y,
      bodyUp:direction('J_Bip_C_Hips',[0,1,0]),camera:{az,azDegrees:T.MathUtils.radToDeg(az),elevation,zoom,
        right:new T.Vector3(1,0,0).applyQuaternion(camera.quaternion).toArray(),
        up:new T.Vector3(0,1,0).applyQuaternion(camera.quaternion).toArray(),
        towardLens:new T.Vector3(0,0,1).applyQuaternion(camera.quaternion).toArray()},
      positions,armDirections:arms,torsoForward:direction('J_Bip_C_Chest',[0,0,1]),bodyForward:direction('J_Bip_C_Hips',[0,0,1]),
      headForward:direction('J_Bip_C_Head',[0,0,1]),headUp:direction('J_Bip_C_Head',[0,1,0]),
      torsoUp:direction('J_Bip_C_Chest',[0,1,0]),bodyLeft:direction('J_Bip_C_Hips',[1,0,0])};
  }

  function isStopCommand(text) {
    return window.POSA_AGENT_RUNTIME.isStopCommand(text);
  }

  function syncSendAvailability() {
    el('btn-send').disabled = readingChatImage;
    el('btn-chat-image').disabled = readingChatImage;
  }

  let chatImage = null;
  let readingChatImage = false;
  function setChatImage(value) {
    chatImage = value;
    const button = el('btn-chat-image');
    const label = value ? '已选照片，点此移除' : '从相册选图';
    button.setAttribute('aria-pressed', String(!!value));
    button.setAttribute('aria-label', label);
    button.title = label;
  }

  async function prepareChatImage(file) {
    if (file.size > 24 * 1024 * 1024) throw Error('照片太大，请选择 24 MB 以内的照片。');
    const url = URL.createObjectURL(file);
    try {
      const photo = new Image();
      photo.src = url;
      await photo.decode();
      const surface = document.createElement('canvas');
      const ctx = surface.getContext('2d', {alpha:false});
      for (const size of [1024, 768, 512]) {
        const scale = Math.min(1, size / Math.max(photo.naturalWidth, photo.naturalHeight));
        surface.width = Math.max(1, Math.round(photo.naturalWidth * scale));
        surface.height = Math.max(1, Math.round(photo.naturalHeight * scale));
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, surface.width, surface.height);
        ctx.drawImage(photo, 0, 0, surface.width, surface.height);
        const image = surface.toDataURL('image/jpeg', .78);
        if (image.length <= 400000) return window.POSA_API.referenceImage(image);
      }
      throw Error('照片无法压缩到发送大小。');
    } finally { URL.revokeObjectURL(url); }
  }

  const chatQueue=[];
  let chatRunning=false;
  async function drainChat() {
    if(chatRunning)return;
    chatRunning=true;
    try{
      while(chatQueue.length){
        const {text,entry,options,resolve}=chatQueue.shift();
        try{resolve(await runChat(text,options,entry));}
        catch(error){
          const reply=publicError(error)||'这条没发出去，可以再试一次。';
          say(reply,'error');
          finishDialogue(entry,reply,null,'execution-error');
          resolve(false);
        }
      }
    }finally{chatRunning=false;}
  }
  function submitChat(value,options={}) {
    if (window.POSA_LOCAL_DATA.locked()) return Promise.resolve(false);
    if (agreementRequired()) { say('请先同意《用户协议》和《隐私政策》再使用本应用。'); return Promise.resolve(false); }
    const text=String(value||'').trim();
    if(!text)return Promise.resolve(false);
    const entry=sessionHistory.reserve(text);
    if(isStopCommand(text)){
      say(text,'user');
      const stopped=stopAgentRequest();
      if(!stopped)say('现在没有正在执行的动作。');
      // 停止也是用户看得见的一轮：必须记进会话，否则之后「第 N 轮」的编号会比聊天里少。
      finishDialogue(entry,stopped?'已停止当前操作。':'现在没有正在执行的动作。',null,stopped?'cancelled':'not-applicable');
      return Promise.resolve(stopped);
    }
    const waiting=chatRunning;
    const row=say(text,'user');
    if(waiting)row.title='已排队，将在当前回复完成后处理';
    return new Promise(resolve=>{
      chatQueue.push({text,entry,options,resolve});
      void drainChat();
    });
  }
  async function runChat(text,options,entry) {
    const rememberDialogue=(reply,before,status=lastCheck?.status)=>finishDialogue(entry,reply,before,status);
    currentRequestText = text;
    const {attachment} = options;
    if (window.POSA_BUILD?.beta && !remote) {
      say('内测使用 AI 模式。请在「设置 → 模型与服务」填入你的内测邀请链接。', 'error');
      rememberDialogue('内测使用 AI 模式，尚未连接。',null,'not-applicable');
      return false;
    }
    if (attachment && !remote) {
      say('请先在设置中连接支持看图的 AI，再发送照片。', 'error');
      rememberDialogue('未连接支持看图的 AI。',null,'not-applicable');
      return false;
    }
    const before=legacyBaseline(),beforeExpression=activeExpression, started=performance.now();
    const normalizedText=window.POSA_AGENT.normalize(text);
    const motionApp=window.POSA_MOTION_APP;
    const bodyAtStart=motionApp?.ready()?motionApp.state():null;
    const context=conversation.begin(normalizedText,bodyAtStart);activeConversation=context;editing.remoteConnected=remote;
    const currentUserLocks=userLocks.update(normalizedText,bodyAtStart?.bodyInstanceId);
    const runtime=window.POSA_AGENT_RUNTIME;
    if(!attachment&&runtime?.route({request:normalizedText,conversation:context}).fixedCameraOnly){
      const reply=runtime.fixedCameraReply;
      lastCheck={status:'not-applicable',check:'fixed-camera',applied:false,reply};
      say(reply);
      rememberDialogue(reply,bodyAtStart);
      conversation.finish(context,{intent:'chat',action:'none',controls:[],reply},lastCheck,readControls(),null,bodyAtStart);
      window.POSA_TEST.command({text,source:'fixed-camera',success:true,reply});
      return true;
    }
    const handHeightHistory=bodyAtStart?{bodyInstanceId:bodyAtStart.bodyInstanceId,values:motionApp.handHeights()}:null;
    async function permitLocalBodyWrite(){
      const layer=window.POSA_PERMISSIONS;
      const verdict=await layer?.can?.('write.body');
      if(layer?.isCurrent?.(verdict))return true;
      const reply=verdict?.allowed?'执行权限在操作期间已变化，未修改身体。':
        verdict?.reason||'权限模块未就绪，未修改身体。';
      say(reply);
      lastCheck={status:'no-permission',check:'local-agent-permission',applied:false,reply};
      rememberDialogue(reply,bodyAtStart);
      window.POSA_TEST.command({text,source:'local-agent',success:false,reply});
      return false;
    }
    if(/双手|两手|双臂|两臂/.test(text))editing.activeHands=['left','right'];else if(/左手|左臂/.test(text))editing.activeHands=['left'];else if(/右手|右臂/.test(text))editing.activeHands=['right'];
    if(/左手|左臂|左腿|左膝|左脚|左足|左踝/.test(text))editing.side='left';
    if(/右手|右臂|右腿|右膝|右脚|右足|右踝/.test(text))editing.side='right';
    if(/腿|膝|脚|足|踝/.test(text))editing.kind='leg';else if(/手|臂/.test(text))editing.kind='arm';
    const useLocalMotion=()=>!attachment&&!options.forceRemote&&window.POSA_AGENT.isOfflineLocal()&&motionApp?.ready();
    if(useLocalMotion()&&motionApp.handlesExpression(normalizedText)){
      if(!await permitLocalBodyWrite())return false;
      const ex=motionApp.runExpression(normalizedText);
      if(ex.handled){
        say(ex.message);rememberDialogue(ex.message,bodyAtStart);
        window.POSA_TEST.command({text,source:'motion-expression',success:!!ex.handled,applied:ex.applied||null,known:ex.known||null,reply:ex.message});
        return true;
      }
    }
    if(useLocalMotion()&&motionApp.handles(normalizedText)){
      if(!await permitLocalBodyWrite())return false;
      const motion=motionApp.run(normalizedText);
      if(motion.handled){
        if(motion.intent.goals.length)poseName=text;
        if(motion.committed)activeMotionEntry=motionApp.exportEntry();
        lastCheck={status:motion.status,check:'motion-executor',applied:motion.committed,intent:motion.intent,result:motion.result};
        say(motion.message);
        rememberDialogue(motion.message,bodyAtStart);
        window.POSA_TEST.command({text,source:'motion',success:motion.committed,before,after:currentPoseSnapshot(),reply:motion.message,
          plan:motion.intent,motion:{status:motion.status,committed:motion.committed,result:motion.result}});
        return motion.committed;
      }
    }
    let local=(attachment||options.forceRemote)?null:window.POSA_AGENT.local(normalizedText,library,apiProvider,dialogue,editing);
    if(local){try{window.POSA_CONVERSATION.validate(local,context)}catch(error){local=remote?null:{intent:'chat',action:'none',controls:[],reset:false,reply:'这条指令需要结合上下文，请接通API后再试。'}}}
    if(local) {
      if(local.intent!=='chat'&&!await permitLocalBodyWrite())return false;
      if(local.reset)editing.lastControl=null;
      if(local.controls?.length)editing.lastControl=local.controls.at(-1).control;
      if(local.intent!=='chat')poseName=text; lastCheck=executeConversationPlan(local,context);
      if(local.targets?.length)local.reply=lastCheck.status==='constraint-passed'?'手部已接近指定身体目标，外观待检查。':'手部尚未到达指定目标，已保留误差记录，可调整身体或手臂。';
      if(local.action?.startsWith('touch_head_')) local.reply=lastCheck.status==='constraint-passed'?'手掌已靠近头部目标；接触外观仍需检查。':'手臂未能到达头部目标，已记录误差。';
      if(local.tasks?.length)local.reply=lastCheck.status==='constraint-passed'?'手部已接近空间目标，朝向与外观待检查。':'空间目标尚未达到，已记录误差。';
      if(local.action==='prayer')local.reply=lastCheck.status==='constraint-passed'?'双手已在胸前靠拢。':'双手未能可靠贴合，已保留原姿势。';
      if(local.action==='search_pose')local.reply=i18nT('已换摄影候选：{name}，外观待检查。', { name: poseName });
      if(local.action?.startsWith('palms_'))local.reply=lastCheck.status==='direction-matched'?(local.action.includes('_up_')?L('掌心已转朝上。'):L('掌心已转朝下。')):L('当前手臂位置下掌心暂时转不到位，已保留原姿势。');
      if(lastCheck.check==='composed-arm-palm')local.reply='没能同时满足这两个方向，已保留原姿势。';
      // 执行器说做不到，就照实说：不能让本地计划书的「已调整…」盖过真实结果。
      if(lastCheck.status==='unsupported'||lastCheck.status==='partial')local.reply=lastCheck.reply||'这个角色做不了这条指令，姿势保持原样。';
      else if(lastCheck.status==='constraint-failed')local.reply=lastCheck.reply||'没能可靠完成，已保留原姿势。';
      else if(lastCheck.status==='cancelled')local.reply=lastCheck.reply||'已取消这次请求，姿势保持原样。';
      else if(lastCheck.applied===false&&lastCheck.status!=='not-applicable'&&lastCheck.status!=='unverified')local.reply='这次没能改成，姿势保持原样。';
      say(local.reply); rememberDialogue(local.reply,bodyAtStart);
      conversation.finish(context,local,lastCheck,readControls(),handHeightHistory,motionApp?.state());
      window.POSA_TEST.command({text,source:'local-agent',success:true,before,after:currentPoseSnapshot(),expression:{before:beforeExpression,after:activeExpression},reply:local.reply,
        durationMs:performance.now()-started,evidence:window.POSA_TEST.enabled()?frameEvidence():null,plan:local,conversation:{context,result:conversation.snapshot()}});
      return true;
    }
    if (!attachment && (!remote || /恢复待机|回到待机|^待机$|^(?:姿势\s*)?P\d{3,6}$/i.test(text.trim()))) {
      if(text.trim()&&!await permitLocalBodyWrite())return false;
      const success=submit(text,{echo:false});
      if(success&&/恢复待机|回到待机|^待机$/.test(text)){conversation.reset();activeConversation=null;}
      lastCheck={status:success?'unverified':'not-applicable',check:'local-control'};
      userLocks.update(normalizedText,bodyAtStart?.bodyInstanceId);
      rememberDialogue(lastReply,bodyAtStart);
      if(text.trim()) window.POSA_TEST.command({text,source:'local',success,before,after:currentPoseSnapshot(),
        reply:lastReply,durationMs:performance.now()-started,evidence:window.POSA_TEST.enabled()?frameEvidence():null});
      return success;
    }
    if (!text.trim()) return false;
    if (!ready || contextLost || pending) {
      // 以前这里静默 return：用户的话已经显示在聊天里，却永远等不到回复。
      const reply=contextLost?'画面渲染中断了，正在恢复。请稍后再发一次。':
        pending?'上一条还在处理，请稍等它完成后再发。':'角色还在加载，请稍后再发一次。';
      say(reply,'error');
      rememberDialogue(reply,bodyAtStart);
      window.POSA_TEST.command({text,source:'not-ready',success:false,reply});
      return false;
    }
    pending = true;
    const requestController=new AbortController();
    pendingAgentRequest=requestController;
    syncSendAvailability();
    setThinking('连接中…');
    try {
      const bendLimit=/弯腰|再弯/.test(text)&&Number(text.match(/\d+/)?.[0])>100;
      const applyRemotePlan=(plan,guard)=>{
        if(bendLimit&&plan.controls?.some(c=>c.control==='bodyBend'))plan.controls=plan.controls.filter(c=>!['pelvisPitch','spinePitch','bodyForwardLean','upperChestPitch'].includes(c.control));
        const requiredLocks=[];
        for(const [word,side] of [['左','left'],['右','right']]){
          if(new RegExp(word+'手(?:腕)?(?:保持(?:原位|不动)|留在原位|别动|不要动)').test(text))
            requiredLocks.push({part:'hand',side,mode:'world-position',tolerance:0.012});
        }
        // **模型自己发明的锁要标来源**（用户没点名 → source='ai'），
        // 锁照常执行，但用户可见文案必须说清「这是我加的保留」，不能甩锅给用户。
        const filtered=markLockSources(plan, text);
        const aiLocks=filtered.marks;
        const result=executeAgentTool('apply_pose',{plan:filtered.plan,requiredLocks},guard||(()=>requestController.signal.throwIfAborted()));
        return result.then(r=>{
          if(aiLocks.length&&r&&r.check){
            r.check.aiInventedLocks=aiLocks;
            r.check.note=(r.check.note?r.check.note+L('；'):'')+i18nT('模型自造的保留（用户没要求）：{list}', { list: aiLocks.map(l=>l.side==='left'?L('左手部'):l.side==='right'?L('右手部'):'').join(L('、')) });
          }
          return r.check;
        });
      };
      // Agent Context projects the solver receipt once, retaining the measurements.
      const lastMotion=lastCheck.result?.goals?.length ? lastCheck.result : null;
      const recall=/找回|恢复|还原|换回|回到|再来一次|再做一次|重新摆|第\s*\d+\s*(?:轮|回合)|(?:刚才|之前|开头|上次|以前|最开始).*(?:那次|那个|那版|那张|姿势)|(?:S|P2-)\d+/i.test(normalizedText);
      // 隐私闸门：第一次把内容发出去之前，单独告知接收方 / 内容 / 用途，由用户点头或拒绝。
      // 拒绝就不发；本地姿势库、收藏与姿态编辑不受影响（这些路径不走这里）。
      if (window.POSA_AI_CONSENT && !window.POSA_AI_CONSENT.granted(apiProvider)) {
        const agreed = await askAiConsent(apiProvider);
        if (!agreed) { say('没有你的同意，我不会把内容发给 AI。本地姿势库、收藏和姿态编辑仍然可用。'); return false; }
      }
      const plan = await window.POSA_DEVICE.agent(
        {text:normalizedText,currentTurn:entry.turn,current:readControls(),expression:activeExpressionData,spatial:spatialMetrics(),history:dialogue.filter(row=>row.turn<entry.turn),
          sessionMatches:recall?sessionHistory.search(normalizedText,{limit:3}):[],
          userLocks:currentUserLocks,
          conversation:context,reference:referenceContext,retrieval:retrievalOptions(),editing:{...editing},
          execution:{status:lastCheck.status,check:lastCheck.check,targets:lastCheck.targets?.map(t=>({side:t.side,anchor:t.anchor,normalizedDistance:t.normalizedDistance,tolerance:t.tolerance})),lastMotion}},executeAgentTool,
        {attachment,signal:requestController.signal,applyPlan:applyRemotePlan,onPhase:event=>{const label=phaseLabel(event);if(label)setThinking(label);const stage=statusFromPhase(event);if(stage)setAgentStatus(stage);}});
      requestController.signal.throwIfAborted();
      if(plan.reset)editing.lastControl=null;
      if(plan.controls?.length)editing.lastControl=plan.controls.at(-1).control;
      if(plan.intent!=='chat'||plan.toolApplied?.check?.check==='motion-executor')poseName = text;
      lastCheck=plan.toolApplied?(plan.toolApplied.check||{status:'tool-error',applied:false,reason:'tool-no-check'}):(plan.executedCheck||(plan.intent==='chat'?{status:'not-applicable'}:await applyRemotePlan(plan)));
      if(!lastCheck)lastCheck={status:'tool-error',applied:false,reason:'tool-no-check'};
      // ---- 诚实度（真机复盘 P0-2）----
      // 计划路径（模型直接给最终 JSON）执行失败时，回复必须只讲事实：
      // 「已执行/已摆好/已完成」一个字都不许留 —— 画面没动就不能说动了。
      const modelReply=plan.reply;
      const motionPath=['motion-executor','session-pose'].includes(lastCheck.check);
      if(!motionPath&&window.POSA_AGENT&&window.POSA_AGENT.isFailedWrite&&window.POSA_AGENT.isFailedWrite(lastCheck)){
        const raw=String((lastCheck&&lastCheck.reply)||'');
        // 失败回合的回复必须带**具体原因**。旧实现在这里退回通用句，
        // 于是用户只看到「这次没能按要求改动姿势。」，拿不到「距离 0.3991×身高」这种可操作信息。
        const extracted=window.POSA_AGENT.failureReason?window.POSA_AGENT.failureReason(lastCheck,plan.toolApplied):'';
        const reason=(raw&&!window.POSA_AGENT.SUCCESS_CLAIM.test(raw))?raw:(extracted||'这次没能按要求改动姿势。');
        plan.reply=window.POSA_AGENT.honestReply(plan.reply,reason);
      }
      if(motionPath&&!plan.reply?.trim())plan.reply=plan.motionOutcome?.message||lastCheck.reply||'';
      if(plan.targets?.length)plan.reply=lastCheck.check==='motion-executor'?lastCheck.reply:
        lastCheck.status==='constraint-passed'?'手已接近指定接触点。':'手没有到达指定接触点。';
      if(plan.action?.startsWith('touch_head_')) plan.reply=lastCheck.status==='constraint-passed'?'手掌已靠近头部目标；接触外观仍需检查。':'未达到接触目标，已记录误差。';
      if(plan.tasks?.length)plan.reply=lastCheck.status==='constraint-passed'?'手部已接近空间目标，外观待检查。':'没有达到空间目标，已记录误差。';
      // 没有可执行的姿势计划时，**不要**用一句占位话把模型自己的解释盖掉。
      // 旧实现无条件写「本次没有执行新的姿势修改。」——
      // 于是「站直一点。」「脚不用动。」这类回合的用户只看到占位话，
      // 模型明明写了「已经站直了」「脚保持原样」也被丢掉（实测 #97/#390/#492）。
      if(plan.intent!=='chat'&&(!plan.action||plan.action==='none')&&!plan.reset&&!plan.presetId&&!plan.controls.length&&!plan.targets?.length&&!plan.tasks?.length){
        const modelReply=String(plan.reply||'').trim();
        const generic='本次没有改动身体。';
        plan.reply=(modelReply.length>4&&!/本次没有执行新的姿势修改/.test(modelReply))?modelReply:generic;
      }
      // 诊断：最终回复是怎么来的（用于定位「用户只看到一句没信息量的话」）。
      if(window.POSA_TEST)try{window.POSA_TEST.action('final_reply',false,JSON.stringify({reply:String(plan.reply||'').slice(0,150),intent:plan.intent,action:plan.action,reset:plan.reset,presetId:plan.presetId,controls:(plan.controls||[]).length,targets:(plan.targets||[]).length,tasks:(plan.tasks||[]).length,motionPath:!!motionPath,lastCheckStatus:lastCheck&&lastCheck.status}).slice(0,420));}catch(e){}
      if(bendLimit&&plan.controls?.some(c=>c.control==='bodyBend'))plan.reply='当前弯腰控制上限100度，已调到上限。';
      if(lastCheck.status==='unavailable')plan.reply='已恢复鱼鱼原脸；表情资产正在重建，目前仅支持自然表情。';
      const detailed=/详细|为什么|解释|分析|参数|误差|原因|报告|视觉|检查|检验|看图/.test(text);
      const wrote=!!plan.toolApplied||plan.intent!=='chat';
      // 执行器判失败/不支持时，回复必须来自执行器，不能用模型的乐观文案顶替。
      // 注意 partial（部分完成）**姿势是动了的** —— 它的文案必须说清「做到了什么、没做到什么」，
      // 不能套用「做不了…保持原样」：那句话与画面相反（实测跪姿/侧躺：动了 10 根骨 141°，回复却说保持原样）。
      const honest = lastCheck.status==='unsupported'
        ? (lastCheck.reply||'这个角色做不了这条指令，姿势保持原样。')
        : (lastCheck.status==='partial'
          ? (lastCheck.reply||'部分完成：目标已达成一部分，未满足的部分已如实标注。')
          : (lastCheck.status==='constraint-failed'
            ? (lastCheck.reply||((window.POSA_AGENT&&window.POSA_AGENT.failureReason)?(window.POSA_AGENT.failureReason(lastCheck,lastCheck)||'没能可靠完成，已保留原姿势。'):'没能可靠完成，已保留原姿势。'))
            : null));
      if(honest){plan.reply=honest;}
      else if(wrote&&!detailed&&!motionPath){
        const compound=plan.controls?.length>0&&/^arms_/.test(plan.action||'');
        // 失败回合不套用通用成功/失败话术：执行器算出的详细说明必须原样保留。
        // 旧实现在这里写死「还没能准确到位，已保留原姿势。」，把 lastCheck.reply 整个丢掉。
        const failedWrite=window.POSA_AGENT&&window.POSA_AGENT.isFailedWrite&&window.POSA_AGENT.isFailedWrite(lastCheck);
        if(failedWrite){
          const why=(lastCheck.reply&&!window.POSA_AGENT.SUCCESS_CLAIM.test(lastCheck.reply))
            ?lastCheck.reply
            :((window.POSA_AGENT.failureReason&&window.POSA_AGENT.failureReason(lastCheck,lastCheck))||'这次没能按要求改动姿势。');
          plan.reply=why;
        }
        else if(plan.action?.startsWith('palms_'))plan.reply=plan.action.includes('_up_')?L('掌心已转朝上。'):L('掌心已转朝下。');
        else if(!compound&&plan.action?.startsWith('arms_forward_'))plan.reply=!plan.palmDirection||plan.palmDirection==='preserve'?L('手臂已向前伸直。'):(plan.palmDirection==='up'?L('手臂已向前伸直，掌心朝上。'):L('手臂已向前伸直，掌心朝下。'));
        else if(!compound&&plan.action?.startsWith('arms_down_'))plan.reply='手臂已自然垂下。';
        else if(!compound&&plan.action?.startsWith('arms_side_'))plan.reply='手臂已向两侧平举。';
        else if(plan.action?.startsWith('wave_'))plan.reply='已摆好挥手打招呼的姿势。';
        else if(plan.limitNotes&&plan.limitNotes.length){
          // 有**真实折损**（超过人体常规范围、被限位截断）时，不能用通用成功文案
          // 把模型自己的诚实说明盖掉 —— 用户要 180°、实际只到 90°，回复必须说清差在哪。
          // 实测（验收 F）：一字马请求的回复被替换成「已调整，看看这个姿势」，
          // 用户完全看不到「只做到 90°」这个事实。
          if((plan.reply||'').length>200||/anatomy|unverified|bodyYaw|ArmForward|归一化|容差|骨骼参数|解剖学确认/i.test(plan.reply||''))plan.reply='已调整，但没能完全做到你说的。';
        }
        // **不再因为回复长就把它整句抹掉**。
        // 旧实现：回复 > 90 字 → 换成「已调整，看看这个姿势。」
        // 后果：用户问「在海边走两步回眸」，模型回了详细描述，
        // 用户只看到一句没有信息量的话 —— 这正是「AI 在设计而不是翻目录」被抹掉的地方。
        // 现在：保留模型自己的回复；只在它**没有任何成功声明**时才补一句。
        else if((plan.reply||'').length>90||/anatomy|unverified|bodyYaw|ArmForward|归一化|容差|骨骼参数|解剖学确认/i.test(plan.reply||'')){
          const reply=String(plan.reply||'');
          // 成功声明的判定要覆盖模型的各种说法：「摆好了」「做好了」「给你摆好」
          // 「用库里的 X 摆好了」——只认「已摆好」会把这些全判成「没声明」而抹掉。
          const successWords=/已执行|已摆好|已完成|已调整|已经|好了|摆好|做好|弄好|改成|调整好|站好|坐好|用了|参考/;
          // **失败回合已经在上面用执行器的话覆盖过了**（failedWrite 分支）；
          // 到这里说明这是一次**成功的**回合 —— 绝不能把模型自己的描述换成通用句。
          // 旧实现无条件覆写 → 用户问「在海边走两步回眸」只看到「已调整，看看这个姿势。」
          if(!successWords.test(reply)){
            if(window.POSA_TEST)window.POSA_TEST.action('reply-overwrite',false,i18nT('原回复={reply} → 已调整，看看这个姿势。', { reply: reply.slice(0,160) }));
            plan.reply='已调整，看看这个姿势。';
          }
        }
        // 模型有时**自己**就回「已调整，看看这个姿势。」—— 那不是覆写，是它学会了通用句。
        // 这句话对用户零信息量。成功回合里把它换成**这个库条目实际做了什么**。
        if(/^已调整，看看这个姿势。?$/.test(String(plan.reply||'').trim())){
          // 找出这次实际落地的库条目：优先 plan.presetId，否则用执行器回报的条目。
          const landedId=(plan.presetId||(lastCheck&&lastCheck.presetId)||null);
          const entry=landedId&&window.POSA_PHOTO_INDEX&&window.POSA_PHOTO_INDEX.entries?window.POSA_PHOTO_INDEX.entries[landedId]:null;
          if(entry){
            plan.reply=i18nT('换了个姿势：「{name}」。', { name: entry.label });
          }else if(window.POSA_TEST){
            window.POSA_TEST.action('reply-empty',false,i18nT('成功回合但模型只回了通用句，且没有库条目可指（presetId={id}）', { id: plan.presetId||L('无') }));
          }
        }
      }
      if(!motionPath&&plan.limitNotes&&plan.limitNotes.length){
        const notes=plan.limitNotes.join('；')+'。';
        // 2.0.3：**追加**而不是覆盖。
        // 原来这里是整句替换 —— 模型自己的结论被丢掉，用户既不知道做了什么、也不知道哪里没做到。
        // 实测第 61 题「劈叉并同时抬手」的回复就被换成了「人体常规 45°，本次放到 90°。」，
        // 而那句话既没说部位、也没说结果，读起来像系统在限制你。
        plan.reply=plan.reply?(String(plan.reply).replace(/[。；;]\s*$/,'')+'；'+notes):notes;
      }
      const committedBody=motionApp?.state();
      const retainedWrite=plan.committedWrite&&committedBody?.bodyInstanceId===plan.committedWrite.bodyInstanceId&&
        committedBody.version===plan.committedWrite.version;
      if(motionPath&&plan.visualReview){
        const suffix=/（未做画面级复核）[。.]?$/;
        const usedImage=plan.visualReview.current;
        plan.reply=String(plan.reply||'').replace(suffix,usedImage?'（已看最新画面，暂无该目标的画面测量判据）':'');
        if(!usedImage)plan.reply+=' '+L('本次没能复查调整后的画面。');
      }
    const permissionNotice=plan.task?.permissionRevoked?.notice;
    if(permissionNotice&&!String(plan.reply||'').includes('身体写入权限已撤销')){
      plan.reply=[plan.reply,permissionNotice].filter(Boolean).join(' ');
    }
    const groundIntent=/重心[^。！？]{0,12}稳|站(?:得|着)?稳/;
    const continuesVisualReview=/再?检查(?:一下)?(?:现在|当前)的?画面/.test(text);
    const needsGroundFeedback=groundIntent.test(text)||
      (continuesVisualReview&&groundIntent.test(dialogue.at(-1)?.user||''));
    const standingSupport=needsGroundFeedback?motionApp?.ground({standing:true}):null;
    if(standingSupport?.ok&&standingSupport.needShift){
      plan.reply=[plan.reply,'按当前模型的接地估算，重心投影仍在支撑范围外。'].filter(Boolean).join(' ');
    }else if(standingSupport?.ok&&standingSupport.comInsideSupport===null){
      plan.reply=[plan.reply,'当前模型的接地测量不足以确认支撑。'].filter(Boolean).join(' ');
    }
    const receipt=window.POSA_CONVERSATION.receipt(lastCheck,committedBody,retainedWrite&&lastCheck?.applied===false?plan.committedWrite.check:null);
    const replyRow=say(plan.reply || (receipt.applied===true?'已调整。':'这轮没有新的姿势调整。'));
    window.POSA_AI_REPORT?.attach(replyRow);
      rememberDialogue(lastReply,bodyAtStart);
      const intentPlan=lastCheck.route==='plan-to-contact'?{intent:'motion-intent',intent_object:lastCheck.intent}:null;
      conversation.finish(context,{...(plan.committedWrite?.plan||plan.toolApplied?.plan||intentPlan||plan),reply:plan.reply},
        retainedWrite?plan.committedWrite.check:lastCheck,readControls(),handHeightHistory,committedBody,lastCheck);
      window.POSA_TEST.command({text,source:apiProvider,success:true,before,after:currentPoseSnapshot(),expression:{before:beforeExpression,after:activeExpression},
        reply:plan.reply,modelReply,receipt,metrics:plan.agentMetrics,durationMs:performance.now()-started,evidence:window.POSA_TEST.enabled()?frameEvidence():null,plan,conversation:{context,result:conversation.snapshot()},tools:plan.agentTrace,model:plan.actualModel});
      return true;
    } catch (error) {
      // 用户主动取消与真实失败必须分开说：取消不是「服务不可用」。
      const cancelled=/已取消|取消/.test(String(error.message||''));
      lastCheck={status:cancelled?'cancelled':'execution-error',applied:false,reason:error.message};
      const body=motionApp?.state();
      const write=error.committedWrite;
      const retained=write&&body?.bodyInstanceId===write.bodyInstanceId&&body?.version===write.version;
      const receipt=window.POSA_CONVERSATION.receipt(lastCheck,body,retained?write.check:null);
      const explanation=retained?window.POSA_AGENT.retainedEditNotice(write.check):'';
      const blocker=error.measuredBlocker?window.POSA_AGENT.plainLanguage(error.measuredBlocker):'';
      const reply=cancelled?(retained?L('已停下。')+explanation:L('已取消这次请求。')):
        (error.permissionNotice||(retained?explanation+(error.modelErrorKey==='modelContentBlocked'
          ?' '+publicError(error):L('剩下的调整没完成。')+(blocker?blocker+L('。'):'')):
          blocker?blocker+L('，姿势保持原样。'):publicError(error)||L('姿势服务暂不可用。')));
      conversation.finish(context,{...(retained?write.plan:{intent:'chat'}),reply},
        retained?write.check:lastCheck,readControls(),retained?handHeightHistory:null,body,lastCheck);
      say(reply);
      rememberDialogue(reply,bodyAtStart);
      window.POSA_TEST.command({text,source:apiProvider,success:false,before,after:currentPoseSnapshot(),
        reply:lastReply,receipt,metrics:error.agentMetrics,durationMs:performance.now()-started,evidence:window.POSA_TEST.enabled()?frameEvidence():null,tools:error.agentTrace,model:window.POSA_AGENT_RUNTIME.settings().model});
      return false;
    }
    finally { pendingAgentRequest=null; pending = false; syncSendAvailability(); setThinking(''); setAgentStatus(null); }
  }

  const sheetFocusOrigins = new WeakMap();
  function sheet(name, open) {
    const pane = el('sheet-' + name);
    if (pane.classList.contains('open') === open) return;
    const focused = document.activeElement;
    const restore = !open && (pane.contains(focused) || focused === document.body);
    if (open) sheetFocusOrigins.set(pane, focused !== document.body ? focused : el('btn-menu'));
    pane.classList.toggle('open', open);
    el('app').inert = !!document.querySelector('.sheet.open') || !!window.POSA_AGREEMENT_GATE?.isOpen();
    if (open) {
      pane.setAttribute('aria-hidden', 'false');
      pane.querySelector('[data-close]')?.focus({preventScroll:true});
      return;
    }
    if (restore) sheetFocusOrigins.get(pane)?.focus({preventScroll:true});
    sheetFocusOrigins.delete(pane);
    pane.setAttribute('aria-hidden', String(!open));
  }

  window.POSA_ANDROID_BACK = () => {
    if (window.POSA_AI_REPORT?.closeActive() || window.POSA_AGREEMENT_GATE?.closeReview()) return true;
    const decline = document.querySelector('.consent-overlay [data-consent="no"], .confirm-bar .confirm-no');
    if (decline) { decline.click(); return true; }
    if (window.POSA_BACK?.()) return true;
    const close = document.querySelector('.sheet.open [data-close]');
    if (!close) return false;
    close.click();
    return true;
  };

  function savedPoses() {
    try {
      const rows = JSON.parse(localStorage.getItem(storageKey) || '[]');
      return Array.isArray(rows) ? rows.filter(row=>row && typeof row.pose === 'object' && row.pose) : [];
    }
    catch { return []; }
  }

  // 当前姿势快照（收藏 / 对比 / 上报用）：必须与画面一致。
  // legacy pose 表只有旧控制通道写姿势时才更新；Motion Core 提交后它一动不动，
  // 直接拿它存收藏，会把「蹲着的鱼鱼」存成站姿 —— 收藏的是姿势，不是旧账本。
  function currentPoseSnapshot(){ return structuredClone(currentPoseTable().table); }

  function updateHeart() {
    const signature = JSON.stringify(currentPoseSnapshot());
    el('btn-library').setAttribute('aria-pressed',String(!idle && savedPoses().some(
      entry=>JSON.stringify(entry.pose)===signature&&(entry.expression||'neutral')===activeExpression)));
  }

  let favoriteLoad = 0;

  // 恢复后的偏差度量：同名关节逐骨四元数夹角，取最大值（W2.2）。
  // 跨骨架只能重定向，偏差必然存在 —— 量出来，如实报给用户和 AI。
  function measurePoseDeviation(targetPose) {
    try {
      if (!Array.isArray(targetPose) || !targetPose.length) return null;
      const current = window.POSA_MOTION_APP?.exportEntry?.()?.pose;
      if (!Array.isArray(current) || !current.length) return null;
      const now = new Map(current);
      let max = 0, worst = null, count = 0;
      for (const pair of targetPose) {
        const joint = pair && pair[0], quat = pair && pair[1];
        const q = now.get(joint);
        if (!q || !Array.isArray(quat) || quat.length < 4) continue;
        const dot = Math.abs(q[0]*quat[0] + q[1]*quat[1] + q[2]*quat[2] + q[3]*quat[3]);
        const degrees = 2 * Math.acos(Math.min(1, dot)) * 180 / Math.PI;
        count++;
        if (degrees > max) { max = degrees; worst = joint; }
      }
      if (!count) return null;
      return { maxDeviationDegrees: Number(max.toFixed(2)), joint: worst, comparedBones: count };
    } catch (e) { return null; }
  }

  async function restoreFavorite(entry,{guard,silent=false,restoreFraming=true}={}) {
    const token = ++favoriteLoad;
    if (!guard&&pending) stopAgentRequest();
    const app = window.POSA_MOTION_APP;
    const start = app?.state();
    const baseId = window.POSA_CHARACTERS.default.id;
    const current = () => {
      guard?.();
      const now=app?.state();
      return token===favoriteLoad&&now?.bodyInstanceId===start?.bodyInstanceId&&now?.version===start?.version&&
        !window.POSA_CHARACTER_PAGE?.state().loading;
    };
    const fail = (message, reason='pose-restore-failed') => {
      if(!silent)say(message);
      window.POSA_TEST.action('load-pose',false,entry.title);
      return {ok:false,status:'error',reason,message};
    };
    const assetBytes = async id => id === baseId ? defaultAssetBytes() : window.POSA_CHARACTER_PAGE.assetBytes(id);
    if (!current()) return fail('身体已经换了，请重新选择要恢复的姿势。','state-stale');
    let restored;
    let adapted = false;
    try {
      restored=entry.motion&&app?.restoreEntry(entry.motion,{favorite:true});
      if (!restored?.ok && restored?.reason === 'rig-mismatch' && entry.motion.identity?.characterId) {
        const bytes = await assetBytes(entry.motion.identity.characterId).catch(() => null);
        if (!current()) return fail('身体已经换了，请重新选择要恢复的姿势。','state-stale');
        if (bytes) {
          restored = app.restoreRetargeted(entry.motion, bytes);
          adapted = restored.ok;
        }
      }
      if (!restored?.ok) {
        if(!entry.pose)return fail('当前套装无法恢复这条姿势的骨骼数据。','rig-mismatch');
        const populated = Object.entries(entry.pose).filter(([, rows]) => rows?.length);
        let table = Object.fromEntries(populated.map(([name, rows]) => [bones.has(name) ? name : T.PropertyBinding.sanitizeNodeName(name), rows]));
        if (populated.length && !Object.keys(table).some(name => bones.has(name))) {
          const fromMixamo = populated.some(([name]) => name.startsWith('mixamorig'));
          const fromId = fromMixamo ? window.POSA_CHARACTERS.appearanceReferences.yuyu.modelId : baseId;
          const bytes = await assetBytes(fromId);
          if (!current()) return fail('身体已经换了，请重新选择要恢复的姿势。','state-stale');
          table = bytes && app?.remapLegacyPose(entry.pose, bytes, fromMixamo ? 'mixamo-mixamorig' : 'yuyu-j_bip');
          adapted = true;
        }
        if (populated.length && (!table || !Object.keys(table).some(name => bones.has(name)))) {
          return fail('当前套装无法恢复这条姿势的骨骼数据。','rig-mismatch');
        }
        app?.stopClip();
        restored = apply(snapshotPose(table), 'snapshot');
      }
    } catch (error) {
      if(guard)throw error;
      return fail('恢复姿势失败，请重试。');
    }
    if (!restored?.ok)return fail('这条姿势在当前套装上恢复失败。');
    activeMotionEntry = app?.exportEntry();
    stopOpening();
    poseName = entry.title;
    setExpression(entry.expression || 'neutral', false);
    if (restoreFraming&&entry.camera) { ({az,elevation,zoom} = entry.camera); }
    updateHeart();
    render();
    // W2.1/W2.2：跨骨架恢复是「近似恢复」，把偏差量出来如实说明，
    // 别让用户以为完全还原（原话只说「已在当前套装恢复」）。
    const deviation = measurePoseDeviation(entry.motion?.pose);
    const maxDeviationDegrees = deviation ? deviation.maxDeviationDegrees : null;
    if(!silent){
      sheet('menu',false);
      say(adapted
        ? i18nT('已在当前套装近似恢复（骨架不同，个别关节会有偏差{max}）：{title}', { max: maxDeviationDegrees===null?'':L('，最大 {n}°', { n: maxDeviationDegrees }), title: entry.title })
        : i18nT('已恢复：{title}', { title: entry.title }));
    }
    window.POSA_TEST.action('load-pose',true,entry.title);
    return {ok:true,status:'ok',title:entry.title,adapted,maxDeviationDegrees,version:app?.state()?.version};
  }

  function savePose(options={}) {
    const report=(text,outcome)=>{if(!options.silent)say(text);return {...outcome,message:text};};
    if (!ready || contextLost || window.POSA_LOCAL_DATA.locked()) return report('角色还没准备好，稍后再收藏。',{ok:false,status:'error'});
    const fromIdle = idle;
    if (fromIdle) apply(liveLegacyTable(), 'snapshot');
    const entries = savedPoses();
    const signature = JSON.stringify(currentPoseSnapshot());
    const existing=!options.duplicate&&entries.find(entry=>JSON.stringify(entry.pose)===signature&&(entry.expression||'neutral')===activeExpression);
    if(existing)return report('这个姿势已在收藏中。',{ok:true,status:'ok',id:existing.id,title:existing.title,alreadySaved:true});
    if(entries.length>=300)return report('已保存300个姿势，请先删除不需要的姿势再创建。',{ok:false,status:'error'});
    const motion = window.POSA_MOTION_APP?.exportEntry() || null;
    const entry = { id:crypto.randomUUID(),
      title: options.title || window.POSA_POSE_TITLE.title(readControls(), motion?.result, entries),
      pose: currentPoseSnapshot(), expression:activeExpression, camera:{az,elevation,zoom},
      motion };
    try {
      entry.thumb = poseImage(entry,true);
      entries.unshift(entry);
      localStorage.setItem(storageKey, JSON.stringify(entries));
      updateHeart();
      window.POSA_TEST.action('favorite',true,entry.title);
      return report(i18nT('已收藏「{title}」。', { title: entry.title }),{ok:true,status:'ok',id:entry.id,title:entry.title});
    }
    catch { return report('这个设备无法写入本地收藏。',{ok:false,status:'error'}); }
  }

  el('btn-chat-fold').onclick = event => {
    const history = el('chat-history');
    const collapse = !history.hidden;
    history.hidden = collapse;
    event.currentTarget.setAttribute('aria-expanded', String(!collapse));
    if (!collapse) {
      const chat = el('chat');
      chat.scrollTop = chat.scrollHeight;
    }
  };
  let composerRevision = 0;
  el('btn-chat-image').onclick = () => {
    if (chatImage) { composerRevision++; setChatImage(null); }
    else el('chat-image').click();
  };
  el('chat-image').onchange = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    composerRevision++;
    readingChatImage = true;
    syncSendAvailability();
    try { setChatImage(await prepareChatImage(file)); }
    catch { say('无法读取这张照片，请换一张较小的 JPG、PNG 或 WebP。', 'error'); }
    finally { readingChatImage = false; syncSendAvailability(); }
  };
  el('composer').onsubmit = async event => {
    event.preventDefault();
    const attachment = chatImage;
    const prompt = el('prompt');
    const draft = prompt.value;
    const text = draft.trim() || (attachment ? '只描述这张参考照片里的姿势，不改姿势。' : '');
    if (readingChatImage || !text) return;
    const stop = isStopCommand(text);
    const revision = ++composerRevision;
    prompt.value = '';
    if(attachment&&!stop)setChatImage(null);
    const sent = await submitChat(text, {attachment});
    if(!sent&&!stop&&!window.POSA_LOCAL_DATA.locked()&&revision===composerRevision&&!prompt.value&&!chatImage&&!readingChatImage){
      prompt.value=draft;
      if(attachment)setChatImage(attachment);
    }
    syncSendAvailability();
  };
  el('prompt').addEventListener('input', () => { composerRevision++; syncSendAvailability(); });
  // 取消按钮：只在请求进行中出现，点它真的中断上游请求（不是只把 UI 关掉）。
  function stopAgentRequest(){
    const discarded=chatQueue.splice(0);
    for(const item of discarded){
      finishDialogue(item.entry,'已取消排队，未执行。',null,'cancelled');
      item.resolve(false);
    }
    if(discarded.length)say(sayKey('已取消 {n} 条排队消息。', { n: discarded.length }));
    const cancelled=!!pendingAgentRequest&&!pendingAgentRequest.signal.aborted;
    if(cancelled)pendingAgentRequest.abort(new Error('已取消请求。'));
    const stopped=window.POSA_AGENT_RUNTIME?.cancel('用户取消');
    const aborted=window.POSA_DEVICE?.cancel();
    if(cancelled||stopped||aborted)setThinking('正在取消…');
    return !!(cancelled||stopped||aborted||discarded.length);
  }
  if (el('btn-cancel')) el('btn-cancel').onclick = stopAgentRequest;
  el('btn-library').onclick = savePose;
  // 表情与手型面板已按要求删除（2026-11-11）：
  // 首界面的「表情」按钮、以及二级界面的「表情与手型」面板全部移除，
  // 表情/手型不再有 UI 入口 —— 对应能力只走 agent 工具链与语义通道。
  if(el('btn-face'))el('btn-face').remove();
  if(el('sheet-face'))el('sheet-face').remove();

  function poseImage(entry, thumbnail, thumbnailWidth = 192) {
    if (!ready || contextLost) return entry.thumb || '';
    const previous = [...bones.values()].map(({bone})=>[bone,bone.quaternion.clone()]);
    const rootY = modelRoot.position.y,previousExpression=activeExpression;
    const pixelRatio = renderer.getPixelRatio();
    const size = renderer.getSize(new T.Vector2());
    const cameraPosition = camera.position.clone();
    const cameraQuaternion = camera.quaternion.clone();
    const aspect = camera.aspect;
    try {
      setExpression(entry.expression||(entry.id?'neutral':activeExpression),false);
      setBones(entry.pose, 'probe');
      modelRoot.position.y = 0;
      modelRoot.updateMatrixWorld(true);
      const bounds = new T.Box3().setFromObject(model,true);
      const support=window.POSA_GROUND_CHECK?.supportHeight({objects:[model]});
      modelRoot.position.y = -(support?.minY ?? bounds.min.y);
      modelRoot.updateMatrixWorld(true);
      const view = entry.camera || {az:.2,elevation:.035,zoom:1};
      const dimensions=bounds.getSize(new T.Vector3());
      // Fit wide reclining poses as well as tall ones. This camera is temporary;
      // the main shooting camera is restored in finally below.
      const fit=Math.max(dimensions.y,dimensions.x/.75,dimensions.z/.75);
      const dist = Math.max(height*2.4,fit/(2*Math.tan(T.MathUtils.degToRad(camera.fov*.5)))*1.12)*view.zoom;
      camera.position.set(Math.sin(view.az)*Math.cos(view.elevation)*dist,
        height*.5+Math.sin(view.elevation)*dist,Math.cos(view.az)*Math.cos(view.elevation)*dist);
      const center=bounds.getCenter(new T.Vector3());
      center.y += modelRoot.position.y;
      camera.position.add(center.clone().sub(new T.Vector3(0,height*.5,0)));
      camera.lookAt(center);
      camera.aspect = .75;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(1);
      renderer.setSize(thumbnail ? thumbnailWidth : 900, thumbnail ? thumbnailWidth * 4 / 3 : 1200, false);
      renderer.render(scene,camera);
      return thumbnail ? canvas.toDataURL('image/jpeg',.78) : canvas.toDataURL('image/png');
    } finally {
      for (const [bone,q] of previous) bone.quaternion.copy(q);
      setExpression(previousExpression,false);
      modelRoot.position.y = rootY;
      modelRoot.updateMatrixWorld(true);
      camera.position.copy(cameraPosition);
      camera.quaternion.copy(cameraQuaternion);
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(size.x,size.y,false);
      renderer.render(scene,camera);
    }
  }

  function openGallery() {
    const entries = savedPoses();
    const list = el('library-list');
    list.replaceChildren();
    if (!entries.length) {
      const empty = document.createElement('p');
      empty.className = 'sheet-empty';
      empty.textContent = window.POSA_I18N.t('savedEmpty');
      list.append(empty);
    }
    let migrated = false;
    for (const entry of entries) {
      if (!entry.id) { entry.id = crypto.randomUUID(); migrated = true; }
      if (!entry.thumb && ready && !contextLost) { entry.thumb = poseImage(entry,true); migrated = true; }
      const row = document.createElement('article');
      row.className = 'saved-pose';
      const thumb = document.createElement('button');
      thumb.className = 'pose-thumb';
      thumb.setAttribute('aria-label',i18nT('使用姿势：{title}', { title: entry.title }));
      const image = document.createElement('img');
      if (entry.thumb) image.src = entry.thumb;
      image.hidden = !entry.thumb;
      image.alt = entry.title;
      thumb.append(image);
      thumb.onclick = () => restoreFavorite(entry);
      const name = document.createElement('div');
      name.className = 'saved-pose-name';
      name.textContent = entry.title;
      const actions = document.createElement('div');
      actions.className = 'saved-pose-actions';
      // 这里**没有**「替换 / 应用 / 更新」按钮：
      //   覆盖收藏的动作容易和「把收藏的姿势用回角色」混淆，用户点错就是数据被覆盖且没法撤回；
      //   要用收藏的姿势 → 点卡片缩略图（上面 thumb.onclick），语义唯一。
      const png = document.createElement('button');
      png.textContent = 'PNG';
      png.title = '下载这条姿势的 PNG';
      png.setAttribute('aria-label',i18nT('下载姿势 PNG：{title}', { title: entry.title }));
      png.disabled = !ready || contextLost;
      png.onclick = async () => {
        png.disabled=true;
        window.posaDownloadNotice('busy','正在生成 PNG…');
        try {
          const message=await window.POSA_DEVICE.savePng(poseImage(entry,false),'posa-'+entry.id+'.png');
          const cancelled=message.includes('取消');
          window.posaDownloadNotice(cancelled?'cancel':'success',message);
          window.POSA_TEST.action('png',!cancelled,message);
        } catch(error) {
          window.posaDownloadNotice(error.message.includes('取消')?'cancel':'error',error.message);
          window.POSA_TEST.action('png',false,error.message);
        }
        finally { png.disabled=!ready || contextLost; }
      };
      const rename=document.createElement('button');
      rename.textContent = window.POSA_I18N.t('renamePose');
      rename.title=L('修改这条姿势的名称');
      rename.onclick=()=>{
        const form=document.createElement('form');
        form.className='pose-rename';
        const input=document.createElement('input');
        input.value=entry.title;
        input.maxLength=40;
        input.setAttribute('aria-label', window.POSA_I18N.t('poseName'));
        const save=document.createElement('button');
        save.type='submit';
        save.textContent = window.POSA_I18N.t('save');
        const cancel=document.createElement('button');
        cancel.type='button';
        cancel.textContent = L('取消');
        cancel.onclick=()=>name.replaceChildren(document.createTextNode(entry.title));
        form.onsubmit=event=>{
          event.preventDefault();
          const title=input.value.trim();
          if (!title) { input.setCustomValidity('请输入姿势名称'); input.reportValidity(); return; }
          const rows=savedPoses();
          const item=rows.find(saved=>saved.id===entry.id);
          if (!item) return;
          item.title=title;
          try {
            localStorage.setItem(storageKey,JSON.stringify(rows));
            if (JSON.stringify(currentPoseSnapshot())===JSON.stringify(entry.pose)) poseName=title;
            openGallery();
            window.POSA_TEST.action('rename',true,title);
          } catch { say('名称暂时无法保存。'); }
        };
        input.oninput=()=>input.setCustomValidity('');
        form.append(input,save,cancel);
        name.replaceChildren(form);
        input.focus();
        input.select();
      };
      const remove=document.createElement('button');remove.textContent=L('删除');remove.setAttribute('aria-label',i18nT('删除姿势：{title}', { title: entry.title }));
      remove.onclick=()=>{
        try{const rows=savedPoses();localStorage.setItem(storageKey,JSON.stringify(rows.filter(p=>p.id!==entry.id)));updateHeart();openGallery();window.POSA_TEST.action('delete',true,entry.title);
          const undo=document.createElement('button');undo.textContent=i18nT('已删除“{title}” · 撤销', { title: entry.title });undo.className='ghost';undo.onclick=()=>{const current=savedPoses();if(!current.some(p=>p.id===entry.id)){current.unshift(entry);localStorage.setItem(storageKey,JSON.stringify(current))}openGallery();updateHeart()};el('library-list').prepend(undo);
        }catch{say('删除未完成，姿势仍保留。')}
      };
      actions.append(rename,png,remove);
      row.append(thumb,name,actions);
      list.append(row);
    }
    if (migrated) {
      try { localStorage.setItem(storageKey,JSON.stringify(entries)); }
      catch { say('旧收藏已显示，缩略图暂时无法保存。'); }
    }
    sheet('menu',true);
  }
  el('btn-menu').onclick = openGallery;
  document.querySelectorAll('[data-close]').forEach(button => {
    button.onclick = () => sheet(button.dataset.close, false);
  });
  // 模型目录的说明行（两版都有）：写清楚这些模型是从哪儿来的、哪些能看图。
  function modelCatalogStatus(){
    const state=el('model-catalog-state');
    if(!state)return;
    const catalog=window.POSA_MODEL_CATALOG;
    const rows=(catalog&&Array.isArray(catalog.models))?catalog.models:[];
    const vision=rows.filter(m=>m&&m.vision!==false).map(m=>m.id);
    state.textContent=(catalog&&catalog.source==='discovered')?i18nT('已从 /models 发现 {n} 个可用模型{vision}', { n: rows.length, vision: vision.length?i18nT('（支持看图：{list}）', { list: vision.join(L('、')) }):'' }):L('没取到模型清单，当前是兜底列表');
  }
  function settingsStatus() {
    if (window.POSA_BUILD?.beta) {
      el('settings-state').textContent = remote ? '内测邀请已保存。连接状态见下方。' : '等待内测邀请链接。';
      return;
    }
    el('settings-state').textContent = location.protocol === 'file:' && !window.POSA_DEVICE.native() ?
      '请用本机服务页面打开 Posa 后设置。' : remote ?
      i18nT('已配置 {provider} Key。{extra}', { provider: window.POSA_API.providers[apiProvider].label, extra: apiProvider==='deepseek'?i18nT('模型 {model}，复杂任务思考 {effort}。', { model: window.POSA_AGENT_RUNTIME.settings().model, effort: window.POSA_AGENT_RUNTIME.settings().effort }):'' }) :
      '尚未配置 Key，当前为本地姿势模式。';
  }
  // 动态模型发现：把上游 /models 的真实清单补进下拉框，并如实说明来源。
  // 静态选项永远保留，发现失败也不会让用户失去可选模型。
  async function refreshModelList(target=apiProvider){
    const state=el('model-catalog-state'),select=el('set-ai-model');
    // 正式版没有那个状态行元素，但**模型目录照样要拉**：
    // 视觉能力判断（哪些模型能看图）要用它，缺了目录就只能靠猜。
    if(!select)return;
    const saved=window.POSA_AGENT_RUNTIME.settings();
    const current=saved.models?.[target]||((saved.provider||'deepseek')===target?saved.model:null);
    if(state)state.textContent = L('连接中…');
    let payload={models:[],source:'fallback'};
    try{ payload=await window.POSA_DEVICE.models(target); }catch{}
    const rows=Array.isArray(payload.models)?payload.models:[];
    if(el('set-provider').value&&el('set-provider').value!==target)return;
    const catalog=window.POSA_API.catalog(target,rows);
    if(current&&!catalog.some(row=>row.id===current))catalog.unshift({id:current});
    window.POSA_MODEL_CATALOG={provider:target,models:catalog,source:payload.source||'fallback'};
    // 下拉框**按目录重建**：不再保留任何写死的模型名。
    // 真机上真实可用的 id 才是可选的；写死的名字只是「发现接口挂了时的兜底项」。
    select.innerHTML='';
    for(const model of catalog){
      if(!model||!model.id)continue;
      const option=document.createElement('option');
      option.value=model.id;
      option.textContent=model.id+(model.note?' · '+model.note:'');
      select.append(option);
    }
    if(!select.options.length){const option=document.createElement('option');option.value='';option.textContent = L('没取到模型清单，当前是兜底列表');select.append(option);}
    if(current&&Array.from(select.options).some(option=>option.value===current))select.value=current;
    else if(catalog.length)select.value=catalog[0].id;
    modelCatalogStatus();
  }
  el('btn-settings').onclick = () => {
    sheet('menu',false);
    el('set-provider').value=apiProvider;
    el('set-custom-model').value='';
    const options=window.POSA_AGENT_RUNTIME.settings();el('set-ai-model').value=options.model;el('set-ai-effort').value=options.effort;el('set-ai-vision').checked=options.vision;
    settingsStatus();
    sheet('settings',true);
    refreshModelList();
    refreshPermissionPanel();
    refreshKeyState(true);
    // 版次标识：让用户一眼看出装的是正式版还是内部测试版。
    const edition=window.POSA_BUILD&&window.POSA_BUILD.edition==='internal'?'内部测试版':'正式版';
    const badge=el('build-edition');
    // 2.0.2 起正式版也带联网搜索与统一权限层，文案必须跟着改，
    // 否则就是拿旧说明骗用户（说正式版没有，其实有）。
    if(badge)badge.textContent=i18nT('当前构建：{edition}{built}', { edition: edition, built: window.POSA_BUILD&&window.POSA_BUILD.builtAt?i18nT('（{time}）', { time: window.POSA_BUILD.builtAt }):'' })+
      '。联网搜索与执行/联网权限档位两版都有；流式思考状态行与 Harness 接口只在内部测试版。';
  };

  // ---- 联网确认（confirm 档位）-------------------------------------------
  // 没有这个弹窗，设置里的「每次询问」就是个死选项：模块会因为没有确认处理器而直接拒绝。
  function askConfirm(label, detail, signal){
    return new Promise(resolve => {
      if (signal?.aborted) { resolve(false); return; }
      const host = document.createElement('div');
      host.className = 'confirm-bar';
      const text = document.createElement('p');
      text.className = 'confirm-text';
      text.textContent = label + (detail ? '：' + detail : '');
      const yes = document.createElement('button');
      yes.className = 'confirm-yes'; yes.type = 'button'; yes.textContent = window.POSA_I18N.t('allowOnce');
      const no = document.createElement('button');
      no.className = 'confirm-no'; no.type = 'button'; no.textContent = L('取消');
      host.append(text, yes, no);
      document.body.append(host);
      const done = value => {
        signal?.removeEventListener('abort', abort);
        host.remove();
        resolve(value);
      };
      const abort = () => done(false);
      signal?.addEventListener('abort', abort, { once: true });
      yes.onclick = () => done(true);
      no.onclick = () => done(false);
    });
  }
  if (window.POSA_WEB_SEARCH && typeof window.POSA_WEB_SEARCH.setConfirmHandler === 'function') {
    window.POSA_WEB_SEARCH.setConfirmHandler(async request => {
      const label = L(request.action === 'search' ? '联网搜索' : '读取网页');
      return askConfirm(label, String(request.target || ''), request.signal);
    });
  }

  // ---- 权限面板（执行档位 + 联网档位）-------------------------------------
  // 以前这两个档位一个只能在 Android 的 SharedPreferences 里改、一个根本没有 UI，
  // 用户在对话里说「给你授权」时没有任何可指的路。现在设置面板就是那条路。
  async function refreshPermissionPanel(){
    const state=el('permission-state'),permSelect=el('set-permission'),webSelect=el('set-web-mode');
    if(!state||!permSelect||!webSelect)return;
    const layer=window.POSA_PERMISSIONS;
    if(!layer){state.textContent = window.POSA_I18N.t('permissionUnavailable');return;}
    try{
      const info=await layer.describe();
      permSelect.value=info.execution.mode;
      webSelect.value=info.web.mode;
      state.textContent=i18nT('执行权限：{exec}；联网搜索：{web}。{note}', { exec: L(info.execution.label), web: L(info.web.label), note: L(info.execution.note) });
    }catch(error){state.textContent=i18nT('权限状态读取失败：{error}', { error: String(error&&error.message||error) });}
  }
  if(el('set-permission')) el('set-permission').onchange=async event=>{
    const state=el('permission-state'),layer=window.POSA_PERMISSIONS;
    if(!layer){if(state)state.textContent = window.POSA_I18N.t('permissionUnavailable');return;}
    const next=event.target.value;
    try{ await layer.setMode(next); await refreshPermissionPanel(); }
    catch(error){ if(state)state.textContent=i18nT('没能改权限档位：{error}', { error: String(error&&error.message||error) }); }
  };
  if(el('set-web-mode')) el('set-web-mode').onchange=async event=>{
    const state=el('permission-state'),layer=window.POSA_PERMISSIONS;
    if(!layer){if(state)state.textContent = window.POSA_I18N.t('permissionUnavailable');return;}
    try{ await layer.setWebMode(event.target.value); await refreshPermissionPanel(); }
    catch(error){ if(state)state.textContent=i18nT('没能改联网档位：{error}', { error: String(error&&error.message||error) }); }
  };
  // ---- Key 健康检查（2.0.3）-------------------------------------------------
  // 「自带 Key」模式下，用户最常踩的三个坑：填错了、Key 过期了、余额不足。
  // 以前这三者都只表现为一句英文上游报错（甚至把用户真的 Key 顶掉 —— 见 serve.mjs）。
  // 现在：打开设置面板、或刚保存完 Key，立刻做一次**极小**的真实请求，把结果翻译成人话。
  const KEY_STATE_CN={
    valid:'Key 可用。',
    invalid:'这个 Key 无效或已失效 —— 请确认是否复制完整、是否已被服务商禁用，然后重新填写。',
    'no-balance':'这个 Key 的余额不足 —— 请去服务商那边充值后再试。',
    error:'连不上服务商，请检查网络或稍后再试。',
    unknown:'还没检测过 Key。',
  };
  async function refreshKeyState(probe){
    const box=el('key-state');
    if(!box||!window.POSA_DEVICE||typeof window.POSA_DEVICE.backend!=='function')return;
    try{
      const status=await window.POSA_DEVICE.backend('/api/status'+(probe?'?probe=1':''));
      if(status&&status.keyReset){box.textContent = window.POSA_I18N.t('keyReset');return;}
      if(!status||!status.configured){box.textContent=window.POSA_BUILD?.beta?'等待内测邀请链接。':'还没设置 API Key —— 填一个才能用。';return;}
      if(window.POSA_BUILD?.beta){box.textContent = L('内测邀请已保存。连接状态见下方。');return;}
      const text=KEY_STATE_CN[status.keyState]||KEY_STATE_CN.unknown;
      box.textContent=text+(status.keyPersisted?(status.keyEncrypted?L('（已加密保存在本机，重启不用重填）'):L('（已保存在本机私有目录，重启不用重填）')):L('（只对本次会话有效）'));
    }catch(error){ box.textContent=i18nT('没能检测 Key：{error}', { error: String(error&&error.message||error) }); }
  }
  async function updateKey(clear) {
    if (location.protocol === 'file:' && !window.POSA_DEVICE.native()) return settingsStatus();
    const input = el('set-key');
    const provider=el('set-provider').value;
    const key=clear?'':input.value.trim()||null;
    const manual=el('set-custom-model').value.trim();
    const model=manual||el('set-ai-model').value||globalThis.POSA_AI_PROTOCOL.providerOf(provider).defaultModel;
    if(!clear&&!globalThis.POSA_AI_PROTOCOL.validModelId(model)){
      el('set-custom-model').setCustomValidity(window.POSA_I18N.t('modelIdInvalid'));
      el('set-custom-model').reportValidity();
      el('set-custom-model').setCustomValidity('');
      return;
    }
    const buttons=[el('btn-save-settings'),el('btn-clear-settings')];
    buttons.forEach(button=>button.disabled=true);
    try {
      const result=await window.POSA_DEVICE.backend('/api/settings',{key,provider});
      if(clear&&(result.configured||(!window.POSA_DEVICE.native()&&!result.keyPersisted)))throw Error('API Key could not be cleared.');
      if(!clear){
        const saved=window.POSA_AGENT_RUNTIME.settings();
        window.POSA_AGENT_RUNTIME.configure({provider,model,models:{...saved.models,[provider]:model},
          effort:el('set-ai-effort').value,vision:el('set-ai-vision').checked});
      }
      el('set-custom-model').value='';
      remote = result.configured;
      apiProvider=result.provider;
      const consent=window.POSA_AI_CONSENT;
      if(consent.granted()&&!consent.granted(apiProvider))consent.withdraw();
      refreshPrivacyState();
      // 有 Key → 统一运行时说了算；没有 Key → 本地语义通道顶上（否则 App 直接不会摆姿势）。
      try{ window.POSA_AGENT?.setOfflineLocal?.(!remote&&!window.POSA_BUILD?.beta); }catch(e){}
      input.value = '';
      settingsStatus();
      refreshModelList();   // 刚存了 Key，现在才可能真的取到模型清单
      refreshKeyState(!clear);
    } catch(error) { el('settings-state').textContent = error.message; }
    finally { buttons.forEach(button=>button.disabled=false); }
  };
  el('set-provider').onchange=event=>{el('set-custom-model').value='';refreshModelList(event.target.value);};
  el('set-ai-model').onchange=()=>{el('set-custom-model').value='';};
  el('btn-save-settings').onclick = () => updateKey(false);
  el('btn-clear-settings').onclick = () => updateKey(true);
  const privacyText=key=>window.POSA_I18N.t(key);
  let privacyResult=null;
  function showPrivacyResult(key, failed=[]) {
    privacyResult=[key,failed];
    const labels=failed.map(name=>privacyText('privacy'+name[0].toUpperCase()+name.slice(1)));
    el('privacy-action-state').textContent=privacyText(key).replace('{items}',labels.join(' · '));
  }
  const refreshPrivacyState=()=>{
    const host=document.getElementById('privacy-consent-state');
    if(!host)return;
    const consent=window.POSA_AI_CONSENT;
    const saved=consent?.read();
    const state=saved?.status==='granted'&&!consent.granted(apiProvider)?{status:'unknown'}:saved||{status:'unknown'};
    host.textContent=privacyText(state.status==='granted'?'privacyGranted':state.status==='declined'?'privacyDeclined':'privacyUnknown');
  };
  const withdrawButton=el('btn-privacy-withdraw');
  if(withdrawButton)withdrawButton.onclick=()=>{
    window.POSA_AI_CONSENT.withdraw();
    stopAgentRequest();
    document.querySelector('.consent-overlay [data-consent="no"]')?.click();
    refreshPrivacyState();
    showPrivacyResult('privacyWithdrawn');
  };
  const clearMemoryButton=el('btn-privacy-clear-memory');
  if(clearMemoryButton)clearMemoryButton.onclick=()=>{
    const removed=window.POSA_MEMORY&&window.POSA_MEMORY.clear?window.POSA_MEMORY.clear():null;
    const host=el('privacy-action-state');
    if(host)host.textContent=removed&&removed.removed!==undefined?i18nT('已清除 {n} 条 AI 记忆。', { n: removed.removed }):L('已清除 AI 记忆。');
  };
  const clearAllButton=el('btn-privacy-clear-all');
  const restartButton=el('btn-privacy-restart');
  restartButton.onclick=()=>location.reload();
  el('btn-privacy-key-settings').onclick=()=>document.querySelector('[data-settings-tab="models"]').click();
  document.addEventListener('click', event=>{
    if(!window.POSA_LOCAL_DATA.locked()||event.target.closest('#btn-privacy-clear-all,#btn-privacy-restart'))return;
    event.preventDefault();
    event.stopImmediatePropagation();
  },true);
  for(const type of ['submit','change'])document.addEventListener(type,event=>{
    if(!window.POSA_LOCAL_DATA.locked())return;
    event.preventDefault();
    event.stopImmediatePropagation();
  },true);
  clearAllButton.onclick=async()=>{
    if(!window.POSA_LOCAL_DATA.locked()&&!window.confirm(privacyText('privacyScope')))return;
    clearAllButton.disabled=true;
    showPrivacyResult('privacyWorking');
    const failed=await window.POSA_LOCAL_DATA.clear({stop:stopAgentRequest});
    refreshPrivacyState();
    refreshAgreementState();
    showPrivacyResult(failed.length?'privacyFailed':'privacyComplete',failed);
    clearAllButton.disabled=!failed.length;
    restartButton.hidden=!!failed.length;
  };
  // 使用条款状态 + 重新查看条款
  const refreshAgreementState = () => {
    const host = document.getElementById('privacy-agreement-state');
    if (!host) return;
    const agreement = window.POSA_AGREEMENT;
    const state = agreement && typeof agreement.read === 'function' ? agreement.read() : { status: 'unknown' };
    host.textContent = state.status === 'agreed'
      ? i18nT('使用条款与隐私政策：已于 {time} 同意（版本 {policy}）。', { time: String(state.at || '').slice(0, 19).replace('T', ' '), policy: state.policy || '' })
      : '使用条款与隐私政策：尚未同意。';
  };
  const termsButton = el('btn-privacy-terms');
  if (termsButton) termsButton.onclick = () => window.POSA_AGREEMENT_GATE?.review();
  refreshAgreementState();
  refreshPrivacyState();
  window.POSA_I18N.subscribe(()=>{
    refreshAgreementState();
    refreshPrivacyState();
    if(privacyResult)showPrivacyResult(...privacyResult);
  });
  function updateTestStatus() {
    el('test-recording').checked=window.POSA_TEST.enabled();
    const info=window.POSA_TEST.info();el('test-record-count').textContent=i18nT('本轮 {q} 个问题（{u} 个不同问题），{e} 条事件。已导出至 {x} 条。{err}', { q: info.questions, u: info.uniqueQuestions, e: info.events, x: info.exportedUntil, err: info.error?i18nT(' 存储异常：{error}，请立即导出。', { error: info.error }):'' });
  }
  el('test-recording').onchange=()=>{
    if(!window.POSA_TEST.setEnabled(el('test-recording').checked)) {
      say('当前浏览器无法保存测试记录设置。');
    }
    updateTestStatus();
  };
  window.addEventListener('posa-test-records',updateTestStatus);
  el('btn-new-test-session').onclick=async()=>{await window.POSA_TEST.newSession();window.POSA_TEST.setEnabled(true);window.__POSA_STATIC__.newConversation();say('已开始新一轮测试；本轮从0记录，旧会话不会混入导出。');updateTestStatus()};
  updateTestStatus();
  el('btn-export-feedback').onclick=async()=>{
    const button=el('btn-export-feedback');
    button.disabled=true;
    window.posaDownloadNotice('busy','正在整理测试数据…');
    try {
      const data=await window.POSA_TEST.prepareExport(currentPoseSnapshot());
      if(!data.eventCount){window.posaDownloadNotice('success','本轮没有尚未导出的新记录。');return;}
      const name='Posa-'+window.POSA_RELEASE.version+'-'+data.session.id.slice(0,8)+'-'+(data.range.start+1)+'-'+data.range.end+'-feedback.json';
      const message=await window.POSA_DEVICE.saveFeedback(data,name);
      window.POSA_TEST.markExported(data.range.end,data.session.id);
      window.posaDownloadNotice('success',message+(data.range.hasMore?L(' · 还有记录，请再次导出下一批。'):L(' · 本轮新记录已导出。')));
    } catch(error) {
      window.posaDownloadNotice(error.message.includes('取消')?'cancel':'error',error.message);
    } finally {button.disabled=false;}
  };
  el('btn-idle').onclick = () => {
    if (!ready || contextLost) return;
    manualPreview = false;
    preview.hidden = true;
    submit('恢复待机');
    window.POSA_TEST.action('idle',true,'主页待机');
  };
  el('btn-cam-front').onclick = () => { az = 0; render(); };
  el('btn-cam-side').onclick = () => { az = Math.PI/2; render(); };
  el('btn-cam-reset').onclick = () => { az = .2; pan.set(0,0,0); elevation = .035; if (window.POSA_ZOOM_RAIL) window.POSA_ZOOM_RAIL.set(1); else { zoom = 1; render(); } };
  let drag;
  let dragMode='orbit';
  // Dragging the canvas rotates the model. Once the user has zoomed in, or when Shift is
  // held, the same drag pans the camera target instead — otherwise a zoomed-in view of the
  // face or the waist cannot be reached at all. The pan never touches the skeleton.
  canvas.onpointerdown = e => {
    drag = [e.clientX, e.clientY];
    dragMode = (e.shiftKey || zoom < 0.999) ? 'pan' : 'orbit';
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = e => {
    if (!drag) return;
    const dx = e.clientX-drag[0], dy = e.clientY-drag[1];
    if (dragMode === 'pan') {
      // One screen pixel of drag moves the target by a fraction of the visible height.
      const perPixel = stageCameraDistance() / Math.max(1, canvas.clientHeight);
      const right = new T.Vector3(1,0,0).applyQuaternion(camera.quaternion);
      const up = new T.Vector3(0,1,0).applyQuaternion(camera.quaternion);
      pan.addScaledVector(right, -dx*perPixel);
      pan.addScaledVector(up, dy*perPixel);
      // Keep the target inside the body so the view can never be lost.
      const limit = height*0.75;
      pan.set(T.MathUtils.clamp(pan.x,-limit,limit),T.MathUtils.clamp(pan.y,-limit,limit),T.MathUtils.clamp(pan.z,-limit,limit));
    } else {
      az -= dx*.008;
      elevation = T.MathUtils.clamp(elevation+dy*.006,-.7,.7);
    }
    drag = [e.clientX,e.clientY];
    render();
  };
  canvas.onpointerup = canvas.onpointercancel = () => { drag = null; };
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const nextScale = T.MathUtils.clamp(1/(zoom*Math.exp(e.deltaY*.001)),.6,2.5);
    if (window.POSA_ZOOM_RAIL) window.POSA_ZOOM_RAIL.set(nextScale);
    else { zoom = 1/nextScale; render(); }
  }, { passive:false });
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    contextLost = true;
    showPreview('3D 画布已断开，正在等待恢复');
  });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    requestAnimationFrame(() => {
      render();
      if (ready && !manualPreview && hasVisibleFrame()) preview.hidden = true;
      startIdle();
    });
  });
  new ResizeObserver(() => render()).observe(canvas);
  const dock = el('composer').closest('.dock');
  const syncDockHeight = () => canvas.parentElement.style.setProperty('--dock-height', dock.offsetHeight + 'px');
  syncDockHeight();
  new ResizeObserver(syncDockHeight).observe(dock);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) lastIdlePaint = 0;
    else startIdle();
  });
  reducedMotion.addEventListener('change', startIdle);

  window.__POSA_STATIC__ = {
    photographyPreview: id => {
      const preset = presets.get(id);
      if (!preset || !id.startsWith('PP-')) throw Error('没有这个摄影美姿');
      if (poseName !== preset.label) throw Error('请先应用摄影美姿再拍摄缩略图');
      return poseImage({pose:currentPoseSnapshot(),expression:'neutral'},true,240);
    },
    applyPhotography: id => {
      if (!presets.has(id) || !id.startsWith('PP-')) return {ok:false,message:'没有这个摄影美姿。'};
      if (!ready || contextLost) return {ok:false,message:'角色还没准备好，稍后再试。'};
      stopAgentRequest();
      const fixedFraming = (!idle && framingCenter?.clone()) || new T.Vector3(0,height*.5,0);
      const check = applyPlan({action:'none',reset:true,presetId:id,controls:[],mode:'absolute',
        requireCompletePreset:true,fixedFraming});
      return {...check,ok:check.applied === true};
    },
    get ready() { return ready; },
    submit,
    submitChat,
    idle: () => idle,
    animationActive:()=>!!(idleFrame||(characterFrame&&!reducedMotion.matches)),
    remote: () => remote,
    presetCount: presets.size,
    state: () => currentPoseSnapshot(),
    currentControls:readControls,
    spatialMetrics,
    contactSurfacePoint:side=>motionKneeSurface(side)?.point||null,
    conversation:()=>conversation.snapshot(),
    newConversation:()=>{stopAgentRequest();conversation.reset();activeConversation=null;dialogue.length=0;sessionHistory.clear();userLocks.clear();seenIds.length=0;seenClips.length=0;seenFamilies.length=0;retrievalTurn=0;Object.assign(editing,{side:'right',kind:'arm',activeHands:['right'],lastOffset:[.05,0,0],lastFrame:'camera'})},
    tool:executeAgentTool,
    execute: plan => (lastCheck=applyPlan(plan)),
    check: () => structuredClone(lastCheck),
    evidence: frameEvidence,
    setView: value=>{if(!Number.isFinite(value))throw Error('无效视角');az=value;render();},
    panView: (dx, dy, dz) => {
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw Error('无效平移');
      pan.set(pan.x+Number(dx||0), pan.y+Number(dy||0), pan.z+Number(dz||0));
      render();
      return { pan: pan.toArray().map(n=>Number(n.toFixed(5))) };
    },
    panState: () => ({ pan: pan.toArray().map(n=>Number(n.toFixed(5))), zoom: Number((1/zoom).toFixed(4)), height }),
    auditZoom: () => {
      const size = model ? new T.Box3().setFromObject(model, true).getSize(new T.Vector3()) : new T.Vector3();
      return { scale: 1 / zoom, distFactor: zoom, cameraScale: camera.scale.toArray(),
        modelScale: model ? model.scale.toArray() : null, fov: camera.fov,
        bboxHeight: size.y, cameraDistance: camera.position.length(),
        source: window.POSA_ZOOM_RAIL ? 'rail' : 'none' };
    },
    setZoom: value => { const s = Math.min(2.5, Math.max(0.6, Number(value))); if (window.POSA_ZOOM_RAIL) window.POSA_ZOOM_RAIL.set(s); else { zoom = 1 / s; render(); } return 1 / zoom; },
    setReference: value=>{referenceContext=value?{candidateId:String(value.candidateId||'').slice(0,20),projectionError:Number.isFinite(value.projectionError)?value.projectionError:null,title:String(value.title||'').slice(0,200),estimatedDepth:true,requiresHumanReview:true}:null;},
    loadAsset: asset=>{
      if(!asset||!asset.pose||typeof asset.pose!=='object')throw Error('缺少姿势数据');
      const checked={};
      for(const [name,rotations] of Object.entries(asset.pose)){
        if(!bones.has(name)||!Array.isArray(rotations)||rotations.length>3)throw Error('骨骼不兼容');
        checked[name]=rotations.map(row=>{if(!Array.isArray(row)||!Array.isArray(row[0])||row[0].length!==3||!row[0].every(Number.isFinite)||!Number.isFinite(row[1])||Math.abs(row[1])>180||Math.abs(Math.hypot(...row[0])-1)>.001)throw Error('姿势旋转无效');return [[...row[0]],row[1]]});
      }
      if(asset.expression)setExpression(asset.expression,false);
      apply(checked, 'snapshot');return {status:'unverified'};
    },
    // Local audit hooks, deliberately absent from the API action whitelist.
    expression:()=>structuredClone(activeExpressionData||{id:activeExpression}),
    auditNativeFace:()=>{let count=0,finite=true;const matrices=[];model.traverse(m=>{if(m.isMesh&&m.morphTargetDictionary?.['Face_Blendshape.Fcl_ALL_Joy']!==undefined){count++;matrices.push(m.matrixWorld.toArray());for(let i=0;i<m.geometry.attributes.position.count;i++){const p=m.getVertexPosition(i,new T.Vector3());finite&&=p.toArray().every(Number.isFinite)}}});return {primitives:count,finite,matrices};},
    auditExpression:id=>setExpression(id),
    auditSkinTransforms:()=>{const meshes=[];model.updateMatrixWorld(true);model.traverse(m=>{if(m.isSkinnedMesh){m.skeleton.update();meshes.push({world:m.matrixWorld.toArray(),bind:m.bindMatrix.toArray(),bindInverse:m.bindMatrixInverse.toArray(),boneMatrices:Array.from(m.skeleton.boneMatrices),headPosition:bones.get('J_Bip_C_Head').bone.getWorldPosition(new T.Vector3()).toArray()})}});return meshes;},
    auditBones: () => [...bones].map(([name,{bone}])=>({name,parent:bone.parent?.name})),
    auditQuats: () => [...bones].map(([name,{bone}])=>[name, bone.quaternion.toArray()]),
    auditFrontProjection: points => {
      const center=idle?new T.Vector3(0,height*.5,0):(framingCenter||new T.Vector3(0,height*.5,0));
      const target=center.clone().add(pan);
      const front=camera.clone();
      front.position.sub(target).applyAxisAngle(new T.Vector3(0,1,0),-az).add(target);
      front.lookAt(target);
      front.updateMatrixWorld(true);
      return points.map(point=>{
        const p=new T.Vector3().fromArray(point);
        const depth=p.clone().applyMatrix4(front.matrixWorldInverse).z;
        p.project(front);
        return [p.x*front.aspect,p.y,depth];
      });
    },
    currentAssetBytes: () => currentAssetBytes,
    auditPosedTriangles: () => {
      const verts=[], tris=[];
      if(!model)return null;
      model.updateMatrixWorld(true);
      const point=new T.Vector3();
      model.traverseVisible(mesh=>{
        const position=mesh.geometry?.getAttribute('position');
        if(!mesh.isSkinnedMesh||!position)return;
        mesh.skeleton.update();
        const offset=verts.length/3, index=mesh.geometry.index;
        for(let i=0;i<position.count;i++){
          mesh.getVertexPosition(i,point).applyMatrix4(mesh.matrixWorld);
          verts.push(point.x,point.y,point.z);
        }
        for(let i=0;i<(index?.count??position.count);i++)tris.push(offset+(index?index.getX(i):i));
      });
      return {verts:Float64Array.from(verts),tris:Int32Array.from(tris),bones:bones.size};
    },
    auditBypass: () => {
      const out = { ok: true, committed: committedQuats ? committedQuats.size : 0, drifted: [] };
      if (!committedQuats) return { ok: false, reason: 'no-commit-yet', committed: 0, drifted: [] };
      if (idle) return { ok: true, skipped: 'idle-anim', committed: out.committed, drifted: [] };
      for (const [name, entry] of bones) {
        const a = committedQuats.get(name);
        if (!a) continue;
        const q = entry.bone.quaternion;
        const d = Math.abs(q.x - a[0]) + Math.abs(q.y - a[1]) + Math.abs(q.z - a[2]) + Math.abs(q.w - a[3]);
        if (d > 1e-4) out.drifted.push({ name, delta: Number(d.toFixed(6)) });
      }
      out.ok = out.drifted.length === 0;
      return out;
    },
    auditChannelStats: () => ({ channels: channelStats(), degrade: { ...degrade }, kinds: { ...writeAudit.byKind } }),
    // 「已使用姿势」历史：失败的不许进这里（本地审计用，不进 API 白名单）。
    auditAppliedHistory: () => ({ seenIds: seenIds.slice(), seenClips: seenClips.slice(), seenFamilies: seenFamilies.slice() }),
    auditSnapshot: id => { const preset = presets.get(id); if (!preset || !preset.rig) return { ok: false, reason: 'no-snapshot' }; const raw = decodeRig(preset); const res = apply(snapshotPose(raw), 'snapshot'); return { ok: !!res.ok, check: res.check, bones: bones.size, keys: Object.keys(raw).length }; },
    auditDimensions:()=>({height}),
    auditPose: next => {
      for(const [name,rotations] of Object.entries(next)) {
        if(!bones.has(name) || !Array.isArray(rotations) || rotations.some(([axis,angle])=>
          !Array.isArray(axis)||axis.length!==3||!axis.every(Number.isFinite)||!Number.isFinite(angle)||Math.abs(angle)>180)) throw Error('Invalid audit pose');
      }
      apply(structuredClone(next), 'motion-intent', 'local-control');
    },
    auditGeometry: ({weights:checkWeights=true}={}) => {
      modelRoot.updateMatrixWorld(true);
      let samples=0,finite=true,maxCoordinate=0,skinVertices=0,badWeights=0,badJointIndices=0;
      model.traverse(mesh=>{
        if(!mesh.isSkinnedMesh) return;
        mesh.skeleton.update();
        const attr=mesh.geometry.attributes,weights=attr.skinWeight,joints=attr.skinIndex;
        for(let i=0;checkWeights && i<weights.count;i++) {
          let sum=0;
          for(let j=0;j<4;j++) {
            const w=weights.array[i*4+j],joint=joints.array[i*4+j];sum+=w;
            if(w<0||!Number.isFinite(w)) badWeights++;
            if(joint<0||joint>=mesh.skeleton.bones.length) badJointIndices++;
          }
          if(Math.abs(sum-1)>1e-4) badWeights++;
        }
        skinVertices+=weights.count;
        for(let i=0;i<attr.position.count;i+=Math.max(1,Math.floor(attr.position.count/512))) {
          const p=mesh.getVertexPosition(i,new T.Vector3()).applyMatrix4(mesh.matrixWorld);
          samples++;finite&&=p.toArray().every(Number.isFinite);maxCoordinate=Math.max(maxCoordinate,...p.toArray().map(Math.abs));
        }
      });
      return {samples,finite,maxCoordinate,skinVertices,badWeights,badJointIndices,weightsChecked:checkWeights,
        bonesFinite:[...bones.values()].every(({bone})=>bone.matrixWorld.elements.every(Number.isFinite))};
    },
    position: name => bones.get(name)?.bone.getWorldPosition(new T.Vector3()).toArray(),
    auditPartImage:(name,angle=0,elevation=0,scale=.23,point=null)=>{
      const center=point?new T.Vector3().fromArray(point):bones.get(name).bone.getWorldPosition(new T.Vector3()),p=camera.position.clone(),q=camera.quaternion.clone(),aspect=camera.aspect,size=renderer.getSize(new T.Vector2()),ratio=renderer.getPixelRatio();
      try{camera.position.copy(center).add(new T.Vector3(Math.sin(angle)*Math.cos(elevation)*height*scale,Math.sin(elevation)*height*scale,Math.cos(angle)*Math.cos(elevation)*height*scale));camera.lookAt(center);camera.aspect=1;camera.updateProjectionMatrix();renderer.setPixelRatio(1);renderer.setSize(700,700,false);renderer.render(scene,camera);return canvas.toDataURL('image/png');}
      finally{camera.position.copy(p);camera.quaternion.copy(q);camera.aspect=aspect;camera.updateProjectionMatrix();renderer.setPixelRatio(ratio);renderer.setSize(size.x,size.y,false);render();}
    },
    // 六机位交付截图：复用同一个 renderer/scene（同一套灯光、材质、当前姿势），正交机位 + 固定距离。
    // 只在本调用期间改相机与画布尺寸，finally 必定还原；骨骼与 UI 状态完全不动。
    auditSixViews: ({ width = 1280, height: h = 900, views = [] } = {}) => {
      const box = new T.Box3().setFromObject(model, true);
      const center = box.getCenter(new T.Vector3());
      const size3 = box.getSize(new T.Vector3());
      const radius = Math.max(size3.x, size3.y, size3.z) * 0.5 || 1;
      const dist = radius * 6, halfH = radius * 1.12, aspect = width / h;
      const ortho = new T.OrthographicCamera(-halfH * aspect, halfH * aspect, halfH, -halfH, dist * 0.01, dist * 4);
      const p = camera.position.clone(), q = camera.quaternion.clone(), aspect0 = camera.aspect;
      const sz = renderer.getSize(new T.Vector2()), ratio = renderer.getPixelRatio();
      const out = [];
      try {
        renderer.setPixelRatio(1);
        renderer.setSize(width, h, false);
        for (const v of views) {
          const az = Number(v.az) || 0, el = Number(v.elevation) || 0;
          const pole = Math.abs(Math.cos(el)) < 1e-3 ? -1 : 0;
          ortho.up.set(0, pole ? 0 : 1, pole);
          ortho.position.copy(center).add(new T.Vector3(Math.sin(az) * Math.cos(el) * dist, Math.sin(el) * dist, Math.cos(az) * Math.cos(el) * dist));
          ortho.lookAt(center);
          ortho.updateProjectionMatrix();
          renderer.render(scene, ortho);
          out.push({ view: v.view, width, height: h, dataUrl: canvas.toDataURL('image/png'), ortho: { dist: Number(dist.toFixed(4)), halfHeight: Number(halfH.toFixed(4)) } });
        }
      } finally {
        camera.position.copy(p); camera.quaternion.copy(q); camera.aspect = aspect0; camera.updateProjectionMatrix();
        renderer.setPixelRatio(ratio); renderer.setSize(sz.x, sz.y, false);
        render();
      }
      return out;
    },
    hasVisibleFrame: () => !!renderer && hasVisibleFrame(),
  };
  // ---------------------------------------------------------------- 角色资源
  // 只释放「当前角色自己」持有的 GPU 资源：几何、贴图、材质。
  // 地板、灯光、环境贴图、共享的 Three.js 运行时一律不碰。
  function disposeCharacter(root) {
    if (!root) return;
    const seen = new Set();
    root.traverse(obj => {
      if (!obj.isMesh) return;
      const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
      for (const mat of mats) {
        if (!mat || seen.has(mat)) continue;
        seen.add(mat);
        for (const key of Object.keys(mat)) {
          const value = mat[key];
          if (value && value.isTexture && value !== scene.environment && !seen.has(value)) {
            seen.add(value);
            value.dispose();
          }
        }
        mat.dispose();
      }
      if (obj.geometry) obj.geometry.dispose();
    });
  }

  function stopCharacterAnimation() {
    if (characterFrame) { cancelAnimationFrame(characterFrame); characterFrame = 0; }
    if (characterAction) { try { characterAction.stop(); } catch (e) {} characterAction = null; }
    if (characterMixer) { try { characterMixer.stopAllAction(); } catch (e) {} characterMixer = null; }
  }

  // 自带动作：优先 idle，其次名字里带 idle/idle_，再退第一个。
  function pickIdleClip(clips) {
    if (!clips || !clips.length) return null;
    const idle = clips.find(c => /idle/i.test(c.name || ''));
    return idle || clips[0];
  }

  function startCharacterAnimation(gltf) {
    stopCharacterAnimation();
    if (gltf && gltf.animations) characterClips = gltf.animations;
    const clip = pickIdleClip(characterClips);
    if (!clip) return;
    try {
      characterMixer = new T.AnimationMixer(model);
      characterAction = characterMixer.clipAction(clip);
      characterAction.play();
      const tick = () => {
        characterFrame = requestAnimationFrame(tick);
        if (!characterMixer || reducedMotion.matches) return;
        characterMixer.update(1 / 60);
        render();
      };
      characterFrame = requestAnimationFrame(tick);
    } catch (error) { console.warn('自带动作播放失败：' + ((error && error.message) || error)); }
  }

  // 贴地 + 取景中心：换角色后必须重算，否则会浮空或陷地。
  function groundAndFrame() {
    if (!model) return;
    modelRoot.position.y = 0;
    modelRoot.updateMatrixWorld(true);
    const bounds = new T.Box3().setFromObject(model, true);
    modelRoot.position.y = -bounds.min.y;
    modelRoot.updateMatrixWorld(true);
    framingCenter = new T.Box3().setFromObject(model, true).getCenter(new T.Vector3());
  }

  // 默认角色（鱼鱼）内嵌在页面里的字节。
  function defaultAssetBytes() {
    const data = String(window.PF_ASSET_GLB || '').split(',')[1];
    if (!data) throw new Error('缺少内联角色资产 PF_ASSET_GLB');
    return Uint8Array.from(atob(data), c => c.charCodeAt(0));
  }

  // 语义执行器（posa.motion-intent/1）必须和当前角色同一套骨架：
  // 骨架不对，求解器算的是画面里那个角色的姿势，界面却照样回「已执行」。
  function attachMotionApp() {
    if (!window.POSA_MOTION_APP) return false;
    try {
      window.POSA_MOTION_APP.attach({
        assetBytes: currentAssetBytes || defaultAssetBytes(),
        adapterId: currentRig === 'mixamo' ? 'mixamo' : 'yuyu',
        bones: [...bones.values()].map(entry => entry.bone),
        // morph 形变通道挂在网格上，不在骨架上：表情只通过这套对象访问。
        objects: [model],
        camera: () => ({az,elevation,zoom,pan:pan.toArray()}),
        viewCamera: () => ({
          position:camera.position.toArray(),
          target:camera.position.clone().add(camera.getWorldDirection(new T.Vector3())).toArray(),
        }),
        contactSurface:motionBodySurface,
        contactEvidence:motionContactEvidence,
        render: () => render(),
        // 角色身份跟着角色档案走。换资产后不能再用旧角色的 id，
        // 否则收藏的"精确恢复"判据会把两个不同资产当成同一个。
        characterId: (currentCharacter && currentCharacter.id) || (window.POSA_CHARACTER_PROFILE && window.POSA_CHARACTER_PROFILE.id) || 'posa-girl-yuyu-v4',
        // 语义提交后骨骼由已提交的四元数驱动，旧的按轴角度记录不再代表当前姿势。
        // 同时必须接管待机层：否则 idle 逐帧写骨会把刚提交的姿势覆盖回去。
        onBeforeWrite: () => {
          // 自带动作的角色：语义姿势要接管骨骼，AnimationMixer 必须先让位。
          // 顺序很关键 —— mixer.stop() 会 restoreOriginalState() 把骨骼还原成绑定姿势。
          // 如果先写姿势再停 mixer，刚摆好的角度会被立刻抹掉：画面纹丝不动，
          // 而求解器仍然报「已执行：躯干前屈 45°（实测 45°）」。
          if (currentRig !== 'makehuman' && characterMixer) stopCharacterAnimation();
        },
        previewFloor: () => {
          const previous=modelRoot.position.y;
          modelRoot.position.y=0;
          modelRoot.updateMatrixWorld(true);
          modelRoot.position.y=-new T.Box3().setFromObject(model,true).min.y;
          modelRoot.updateMatrixWorld(true);
          return ()=>{modelRoot.position.y=previous;modelRoot.updateMatrixWorld(true);};
        },
        onCommit: (entry) => {
          idle = false;
          cancelAnimationFrame(idleFrame);
          idleFrame = 0;
          el('btn-idle').setAttribute('aria-pressed','false');
          // 自带动作的角色已经在 onBeforeWrite 里停掉了 AnimationMixer；
          // 这里不能再停一次 —— 停第二次会把刚写好的姿势还原掉。
          for (const key of Object.keys(pose)) delete pose[key];
          const isolatedEdit=entry?.intent?.goals?.length&&entry.intent.goals.every(goal=>['joint','hand_height','transfer_hand','palm','direction_offset'].includes(goal.type));
          const preservePlacement=isolatedEdit||entry?.intent?.locks?.some(lock=>lock.mode==='world-position');
          if(!preservePlacement){
            modelRoot.position.y = 0;
            modelRoot.updateMatrixWorld(true);
            modelRoot.position.y = -new T.Box3().setFromObject(model, true).min.y;
          }
          modelRoot.updateMatrixWorld(true);
          if(!isolatedEdit&&!entry?.intent?.preserveCamera)framingCenter = new T.Box3().setFromObject(model, true).getCenter(new T.Vector3());
          updateHeart();
          render();
          // 语义通道的提交基线在这里取：贴地/接触微调之后，apply() 里的快照已不代表最终姿势。
          committedQuats = new Map([...bones].map(([name, entry]) => [name, entry.bone.quaternion.toArray()]));
          // 语义姿势也变了，镜子的旧截图同样失效。
          if (window.POSA_MIRROR) window.POSA_MIRROR.notify('motion-commit', { channel: 'motion-intent' });
          if (window.POSA_DEBUG_BONES && window.POSA_MOTION_APP) {
            try {
              const cmp = window.POSA_MOTION_APP.debugCompareBones(['mixamorig:Spine', 'mixamorig:Spine1', 'mixamorig:Spine2', 'J_Bip_C_Spine', 'J_Bip_C_Chest']);
              console.info('[posa] after-commit compare=' + JSON.stringify(cmp));
            } catch (e) { /* 诊断失败不影响使用 */ }
          }
        },
      });
      return true;
    } catch (error) {
      console.warn('Posa 2.0 语义执行器未启用：' + ((error && error.message) || error));
      return false;
    }
  }

  // 挂载一个角色：卸载旧的 → 建立骨骼/材质 → 贴地取景 → 复位姿势 → 通知外部。
  function mountCharacter(gltf, meta, assetBytes) {
    if (model) { modelRoot.remove(model); disposeCharacter(model); model = null; }
    stopCharacterAnimation();
    modelRoot.position.set(0, 0, 0);
    bones.clear();
    fingerAxes.clear();
    for (const key of Object.keys(pose)) delete pose[key];
    activeExpression = 'neutral';
    activeExpressionData = null;

    model = gltf.scene;
    modelRoot.add(model);
    model.updateMatrixWorld(true);
    const registerBone = (obj) => {
      if (!obj || bones.has(obj.name)) return;
      bones.set(obj.name, {
        bone: obj, rest: obj.quaternion.clone(), inverseWorld: obj.getWorldQuaternion(new T.Quaternion()).invert()
      });
    };
    model.traverse(obj => {
      if (obj.isBone) registerBone(obj);
      // 有些资产把关节挂在 SkinnedMesh 的 skeleton 下而不是普通骨节点上，
      // 两种都收进来，骨架识别才不会落空。
      if (obj.isSkinnedMesh && obj.skeleton && obj.skeleton.bones) for (const bone of obj.skeleton.bones) registerBone(bone);
      if (!obj.isMesh) return;
      obj.frustumCulled = false;
      // 保留 PBR：标准材质 + 三点光 + 环境贴图 + ACES 色调映射（不做无光照贴纸）。
      const base = obj.material || {};
      const map = base.map || null;
      if (map) map.colorSpace = T.SRGBColorSpace;
      // ?mat=basic 回到最初的「无光照平贴」材质（git 基线 b8ca93b 用的就是它），
      // 用于把「原始亮度」和现在的 PBR 渲染做实测对比，不作为交付默认值。
      const wantBasic = String(new URLSearchParams(location.search).get('mat') || '').toLowerCase() === 'basic';
      obj.material = wantBasic
        ? new T.MeshBasicMaterial({
            map: map, color: base.color ? base.color.clone() : new T.Color(0xffffff),
            side: base.side, transparent: !!base.transparent,
            opacity: base.opacity === undefined ? 1 : base.opacity, alphaTest: base.alphaTest || 0,
            toneMapped: false,
          })
        : new T.MeshStandardMaterial({
            map: map,
            color: base.color ? base.color.clone() : new T.Color(0xffffff),
            roughness: 0.82,
            metalness: 0.0,
            side: base.side,
            transparent: !!base.transparent,
            opacity: base.opacity === undefined ? 1 : base.opacity,
            alphaTest: base.alphaTest || 0,
            envMapIntensity: num('env', 1.7)
          });
    });
    // 当前角色用的是哪套骨架、逻辑骨名怎么翻译，全部以这次实际挂载的骨骼为准。
    const detectedRig = buildBoneAlias();
    currentRig = detectedRig;
    // 当前骨架暴露给检索层：候选要按「当前身体能不能用」来打分/筛选。
    window.POSA_CURRENT_RIG = detectedRig;
    if (window.POSA_DEBUG_BONES) {
      console.info('[posa] rig=' + detectedRig + ' bones=' + bones.size + ' sample=' + [...bones.keys()].slice(0, 3).join('/'));
    }
    if (meta && meta.rig && meta.rig !== detectedRig && detectedRig !== 'unknown') {
      console.warn('[posa] rig mismatch:', meta.rig, '->', detectedRig);
    }

    // 手指轴只在原鱼鱼骨架（J_Bip_*）上成立；别的骨架没有这些骨，跳过而不是崩。
    if (meta && meta.rig === 'makehuman') {
      for (const side of ['L', 'R']) for (const finger of ['Thumb', 'Index', 'Middle', 'Ring', 'Little']) for (let j = 1; j <= 3; j++) {
        const name = 'J_Bip_' + side + '_' + finger + j;
        if (!bones.has(name) || !bones.has('J_Bip_' + side + '_' + finger + (j === 3 ? 2 : j + 1))) continue;
        const here = bones.get(name).bone.getWorldPosition(new T.Vector3());
        const adjacent = bones.get('J_Bip_' + side + '_' + finger + (j === 3 ? 2 : j + 1)).bone.getWorldPosition(new T.Vector3());
        const direction = j === 3 ? here.clone().sub(adjacent) : adjacent.sub(here);
        const point = n => bones.get(n).bone.getWorldPosition(new T.Vector3());
        const pf = window.POSA_CHARACTER_PROFILE.palmFrames[side === 'L' ? 'left' : 'right'];
        const normal = point(pf.little).sub(point(pf.index)).cross(point(pf.middle).sub(point('J_Bip_' + side + '_Hand'))).normalize().multiplyScalar(pf.normalSign);
        const axis = direction.normalize().cross(normal).normalize();
        fingerAxes.set(name, axis.toArray());
        const indexDir = point('J_Bip_' + side + '_Index2').sub(point(pf.index)).normalize(), outward = point(pf.index).sub(point(pf.middle));
        fingerAxes.set(side + '_spread', indexDir.cross(outward).normalize().toArray());
        const thumbDir = point('J_Bip_' + side + '_Thumb2').sub(point('J_Bip_' + side + '_Thumb1')).normalize(), thumbAcross = point(pf.middle).sub(point('J_Bip_' + side + '_Thumb1')).normalize();
        fingerAxes.set(side + '_opposition', thumbDir.cross(thumbAcross).normalize().toArray());
      }
    }

    const bounds = new T.Box3().setFromObject(model, true);
    height = bounds.max.y - bounds.min.y;
    mountGround(height);
    const center = bounds.getCenter(new T.Vector3());
    model.position.x -= center.x;
    model.position.z -= center.z;
    currentCharacter = meta || null;
    // 当前角色事实对外可见：agent 的输入上下文（agent-policy.js 的 context()）必须用真值，
    // 不能拿鱼鱼母档案当当前角色告诉模型。
    window.POSA_CURRENT_CHARACTER = currentCharacter;
    if (assetBytes) {
      currentAssetBytes = assetBytes instanceof Uint8Array
        ? assetBytes
        : new Uint8Array(assetBytes.buffer || assetBytes, assetBytes.byteOffset || 0, assetBytes.byteLength || assetBytes.length);
    }
    ready = true;
    groundAndFrame();
    characterClips = gltf.animations || [];
    cancelAnimationFrame(idleFrame);
    idleFrame = 0;
    idleElapsed = idleIntro = 0;
    idleSwitch = null;
    idleOrigin.copy(modelRoot.position);
    const id = currentCharacter?.id;
    const registered = window.POSA_CHARACTERS?.models.find(character => character.modelId === id);
    const baked = idleMotion?.characters?.[id];
    const reference = currentRig === 'mixamo' && registered?.idleReference &&
      registered.idleReference === idleMotion?.reference?.modelId ? idleMotion.reference : null;
    const entry = id === window.POSA_CHARACTERS?.default?.id ? idleMotion
      : baked && registered?.sha256 === baked.targetSha256 ? baked
      : reference ? idleMotion.characters[reference.modelId] : null;
    const joints = entry?.bones?.map(name => {
      const joint = bones.get(name) || bones.get(T.PropertyBinding.sanitizeNodeName(name));
      if (!joint || !reference) return joint;
      const chain = reference.joints[name];
      if (!chain) return null;
      const rotation = new T.Quaternion();
      const sourceWorld = new T.Quaternion();
      for (const quat of chain) sourceWorld.premultiply(rotation.fromArray(quat));
      const targetWorld = joint.inverseWorld.clone().invert();
      const playRest = joint.rest.clone();
      // Match upper-arm swing across T/A binds and keep the target's bone roll.
      if (/:(Left|Right)Arm$/.test(name)) {
        const sourceAxis = new T.Vector3(0, 1, 0).applyQuaternion(sourceWorld);
        const targetAxis = new T.Vector3(0, 1, 0).applyQuaternion(targetWorld);
        targetWorld.premultiply(rotation.setFromUnitVectors(targetAxis, sourceAxis));
        playRest.copy(joint.bone.parent.getWorldQuaternion(rotation).invert().multiply(targetWorld));
      }
      const toTarget = targetWorld.invert().multiply(sourceWorld).normalize();
      return {
        ...joint, playRest, toTarget, toSource: toTarget.clone().invert(),
        sourceInverse: rotation.fromArray(chain[0]).invert(),
      };
    });
    activeIdle = entry?.loop && joints?.every(Boolean) ? { joints, loop: entry.loop } : null;
    buildIdleTimeline();
    if (currentRig === 'mixamo' && !activeIdle) startCharacterAnimation();
    // 语义执行器跟着换：骨架、适配器、角色 id 全部换成当前角色的。
    attachMotionApp();
    // 赛博镜子：换角色后版本变了，之前的截图不再代表当前状态。
    installMirror();
    if (activeIdle && currentRig === 'mixamo') {
      idle = true;
      el('btn-idle').setAttribute('aria-pressed','true');
      window.POSA_MOTION_APP?.enterIdle('character-idle');
      startIdle();
    }
    if (window.POSA_MIRROR) window.POSA_MIRROR.notify('character-mounted', { id: currentCharacter && currentCharacter.id });
    if (window.POSA_DEBUG_BONES) {
      try {
        const cmp = window.POSA_MOTION_APP.debugCompareBones(['mixamorig:Spine', 'mixamorig:Spine1', 'mixamorig:Spine2', 'mixamorig:Hips', 'mixamorig:LeftArm', 'mixamorig:Head']);
        console.info('[posa] bone-compare=' + JSON.stringify(cmp));
      } catch (e) { console.warn('[posa] bone-compare failed: ' + e.message); }
    }
    return { id: currentCharacter && currentCharacter.id, height, bones: bones.size };
  }

  async function load() {
    try {
      renderer = new T.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer:true, powerPreference:'low-power' });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.outputColorSpace = T.SRGBColorSpace;
      // 2026-11-10: 原先没有光照也没有色调映射，材质又被换成无光照材质，
      // 角色等于一张均匀发白的平贴纸。这里补三点光 + 环境贴图 + ACES。
      // 灯光强度可临时用 URL 参数覆盖，便于不重新打包就调参：
      //   ?expo=0.95&hemi=0.6&key=1.3&rim=0.45&fill=0.25&env=0.4
      const qp = new URLSearchParams(location.search);
      const num = (name, fallback) => {
        const v = parseFloat(qp.get(name));
        return Number.isFinite(v) ? v : fallback;
      };
      // 2026-11-10：ACES 会把中间调明显压暗，角色看着发闷；改用 Khronos PBR Neutral
      // （专为商品展示设计：整体更亮、保留高光过渡，不做整体压暗）。
      // 色调映射本身也做成可切换项：缩略图用 Blender Standard（≈ 不做色调映射），
      // 实时渲染要跟缩略图对齐时，两者必须能选到同一条曲线上。
      //   ?tm=none|neutral|aces   （默认 neutral）
      const TONE = { none: T.NoToneMapping, neutral: T.NeutralToneMapping, aces: T.ACESFilmicToneMapping };
      const toneKey = String(qp.get('tm') || 'neutral').toLowerCase();
      renderer.toneMapping = TONE[toneKey] || T.NeutralToneMapping || T.ACESFilmicToneMapping;
      renderer.toneMappingExposure = num('expo', 0.95);
      if (!scene.userData.__lit) {
        scene.userData.__lit = true;
        // Tripo 系角色贴图本身偏灰暗（原厂只有 baseColor，没有烘焙好的成品图），
        // 所以环境光与补光要给足，让暗部有环境反弹；鱼鱼同一套光也不会过曝。
        // 颜色也做成可调：半球光的地面色若偏暖（0xc9b7a8），角色的暗部会整体发棕，
        // 与缩略图（Blender Standard + 中性白环境）就不像同一个人。
        //   ?hg=0xffffff   半球光地面色    ?hc=0xffffff  半球光天空色
        //   ?kc=0xfff6ec   主光颜色        ?rc=0xbfd4ff  轮廓光颜色
        //
        // 2026-11-11 亮度对齐（实测，非目测）：
        //   缩略图由 render_thumbnails.py 用 Blender EEVEE + Standard view transform 渲染；
        //   实时渲染用 three.js。两者渲的是同一个 GLB，但背景色不同
        //   （缩略图经 Standard view transform 后实际是 (250,249,246)，页面底色是 (244,241,234)），
        //   所以跨渲染器做像素比较时，背景必须**各图取众数色**，不能用页面底色。
        //   下面这组值是实测扫出来的（口径：非背景像素 3x3 腐蚀后取肤色子集的 Rec.709 luma）：
        //     当前默认           expo=2.00 hemi=1.40 key=1.40 amb=1.40 → 皮肤均值比缩略图高 +22.6（过曝）
        //     本组               expo=0.95 hemi=0.60 key=0.60 amb=0.00 → 皮肤均值差 -0.67
        //                                                 主体均值差 +1.13，warmth(R-B) 差 -0.81
        //   过曝主因是 AmbientLight（无方向地抬亮一切）：amb 1.4 → 0 单独就降下 2.8 luma。
        //   扫参脚本：motion/tools/calibrate-lighting-final.mjs（可复跑复核）、
        //             motion/tools/probe-skin-brightness.mjs（逐角色实测）。
        const hex = (name, fallback) => {
          const raw = String(qp.get(name) || '').trim();
          if (!raw) return fallback;
          const v = raw.startsWith('#') ? parseInt(raw.slice(1), 16) : parseInt(raw, raw.startsWith('0x') ? 16 : 10);
          return Number.isFinite(v) ? v : fallback;
        };
        scene.add(new T.HemisphereLight(hex('hc', 0xe8f0ff), hex('hg', 0xffffff), num('hemi', 0.6)));
        const keyLight = new T.DirectionalLight(hex('kc', 0xffffff), num('key', 0.6));
        keyLight.position.set(1.8, 2.6, 2.0);
        scene.add(keyLight);
        const rimLight = new T.DirectionalLight(hex('rc', 0xffffff), num('rim', 0.7));
        rimLight.position.set(-2.0, 1.6, -1.8);
        scene.add(rimLight);
        const fillLight = new T.DirectionalLight(hex('fc', 0xffffff), num('fill', 0.65));
        fillLight.position.set(-0.6, 0.8, 2.2);
        scene.add(fillLight);
        // 缩略图（Blender）里除了四盏灯，还有 strength=1.0 的世界背景在提供均匀环境光。
        // three.js 的 RoomEnvironment 比它暗得多，深色角色（深蓝/深色服装）因此整体偏暗。
        // 这里补一盏中性环境光，比例与贴图自身明度相乘 —— 亮角色几乎不变，
        // 暗角色按比例提上来，正好对上两者与缩略图的差。
        scene.add(new T.AmbientLight(hex('ac', 0xffffff), num('amb', 0.0)));
        const envIntensity = num('env', 1.7);
        // 环境贴图（IBL）：此前这里查的是 window.PF.RoomEnvironment，
        // 但 three 的 RoomEnvironment 从来没有被打包进来（vendor/three/jsm 下只有
        // GLTFLoader / BufferGeometryUtils / SkeletonUtils），所以这个分支恒不成立 ——
        // scene.environment 从未赋值，?env= 是个死参数（实测扫 env=2.4/4/8 亮度逐位相同）。
        // 这里不再依赖外部类：直接用一个中性灰的小房间现搭一个环境球，
        // 效果与 RoomEnvironment 同类（柔和的环境反射），且不新增打包依赖。
        try {
          const pmrem = new T.PMREMGenerator(renderer);
          const envScene = new T.Scene();
          envScene.background = new T.Color(0xffffff);
          const room = new T.Mesh(
            new T.BoxGeometry(10, 10, 10),
            new T.MeshBasicMaterial({ color: 0xffffff, side: T.BackSide })
          );
          envScene.add(room);
          // 顶面亮一点、底面暗一点，给出上下方向的环境梯度（与缩略图的世界背景接近）
          const top = new T.Mesh(new T.PlaneGeometry(10, 10), new T.MeshBasicMaterial({ color: 0xffffff }));
          top.position.y = 4.9; top.rotation.x = Math.PI / 2;
          envScene.add(top);
          const bottom = new T.Mesh(new T.PlaneGeometry(10, 10), new T.MeshBasicMaterial({ color: 0xd8d8d8 }));
          bottom.position.y = -4.9; bottom.rotation.x = -Math.PI / 2;
          envScene.add(bottom);
          scene.environment = pmrem.fromScene(envScene, 0.04).texture;
          scene.traverse((o) => {
            if (o.isMesh && o.material && 'envMapIntensity' in o.material) o.material.envMapIntensity = envIntensity;
          });
          envScene.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
          pmrem.dispose();
        } catch (envErr) { console.warn('env map skipped', envErr); }
      }
      const bytes = defaultAssetBytes();
      const gltf = await new GLTFLoader().parseAsync(bytes.buffer, '');
      const defaultMeta = (window.POSA_CHARACTERS && window.POSA_CHARACTERS.default) || { id: 'posa-yuyu-original', displayName: '鱼鱼（原版资产）', rig: 'makehuman' };
      mountCharacter(gltf, defaultMeta, bytes);
      if (window.POSA_DQS_SKIN && window.POSA_DQS_SKIN.requested() && (!defaultMeta.rig || defaultMeta.rig === 'makehuman')) {
        window.POSA_DQS_INFO = window.POSA_DQS_SKIN.enable(model);
      }
      ready = true;
      if (window.POSA_ZOOM_RAIL) {
        window.POSA_ZOOM_RAIL.mount({
          host: el('stage'),
          get: () => 1 / zoom,
          set: (scale) => { zoom = 1 / scale; render(); },
        });
      }
      if (window.POSA_MOTION_APP) {
        // 语义执行器已经在 mountCharacter 里按当前角色挂好了；这里只做一次兜底重挂。
        if (!window.POSA_MOTION_APP.ready()) attachMotionApp();
      }
      setExpression('neutral',false);
      apply({}, 'snapshot');
      if (hasVisibleFrame() && !manualPreview) playOpening();
      else showPreview('3D 画布暂未显示');
      idle = true;
      el('btn-idle').setAttribute('aria-pressed','true');
      updateHeart();
      startIdle();
      // 默认角色就绪后，若上次选过别的角色，在后台悄悄恢复（启动仍直达主界面）。
      if (window.POSA_CHARACTER_PAGE && window.POSA_CHARACTER_PAGE.restorePending) {
        try { window.POSA_CHARACTER_PAGE.restorePending(); } catch (error) { console.warn('恢复上次角色失败：' + ((error && error.message) || error)); }
      }
      if (window.POSA_DEVICE.native() || location.protocol === 'http:' || location.protocol === 'https:') {
        try {
          const status = await window.POSA_DEVICE.backend('/api/status');
          remote = status.configured === true;
          apiProvider=status.provider;
        } catch { remote = false; }
        // 启动就把**模型目录**拉下来：默认模型、视觉能力判断都要靠它，
        // 否则只能退回写死的名字（真机上那个名字往往不存在）。
        try { await refreshModelList(); } catch (e) { }
        // 没有 Key 时统一运行时用不了 → 交回本地语义通道，App 不能变成「什么都不会」。
        try{ window.POSA_AGENT?.setOfflineLocal?.(!remote&&!window.POSA_BUILD?.beta); }catch(e){}
      }
      if (window.POSA_BUILD?.beta) say(remote
        ? '内测使用 AI 模式，测试记录默认保存在本机，可在设置里关闭或导出。'
        : '欢迎参加内测。测试记录默认保存在本机。请在设置中填入内测邀请链接以启用 AI。');
      else if (!remote) say('当前是本地姿势模式。可以试试「抬左手，再歪头」。');
    } catch (error) {
      showPreview('此浏览器暂时无法显示 3D');
      say(sayKey('3D 载入失败：{error}', { error: error.message }));
      window.__POSA_ERROR__ = error.message;
    }
  }
  // ---- 角色能力：按当前角色实际支持的功能开关，不做假能力 ----
  function characterCapabilities() {
    const rig = currentRig;
    // 核心关节覆盖度：弯腰、躺平、抬手这些指令靠的是这一组骨骼。
    const core = ['J_Bip_C_Hips','J_Bip_C_Spine','J_Bip_C_Chest','J_Bip_C_UpperChest','J_Bip_C_Neck','J_Bip_C_Head',
      'J_Bip_L_UpperArm','J_Bip_R_UpperArm','J_Bip_L_LowerArm','J_Bip_R_LowerArm','J_Bip_L_Hand','J_Bip_R_Hand',
      'J_Bip_L_UpperLeg','J_Bip_R_UpperLeg','J_Bip_L_LowerLeg','J_Bip_R_LowerLeg','J_Bip_L_Foot','J_Bip_R_Foot'];
    const covered = core.filter(n => resolveBone(n)).length;
    const ratio = core.length ? covered / core.length : 0;
    return {
      rig,
      corePose: ratio >= 0.9,
      boneCoverage: Math.round(ratio * 100),
      // 姿势库里的动作是按鱼鱼骨架录的，别的骨架还不能整套套用。
      poseLibrary: rig === 'makehuman',
      expressions: rig === 'makehuman',
      handPresets: rig === 'makehuman',
      ownAnimations: rig !== 'makehuman',
    };
  }
  // 诊断出口：让外部探针（headless 回归脚本）能直接读到这个场景与骨骼。
  // 只读，不提供任何写入通道。
  // ---- 赛博镜子（只读）宿主实现 --------------------------------------------
  // 镜子只做两件事：读结构化身体状态、截当前画面。
  // 截当前画面时不能重画一份「pose 表」—— 语义通道提交姿势后那张表是空的，
  // 照着它画出来的永远是站姿。这里直接把场景当前状态渲出来。
  function mirrorVersion() {
    const app = window.POSA_MOTION_APP;
    let state = null;
    try { state = app?.ready() ? app.state() : null; } catch (e) {}
    const poseVersion=state?.version??0;
    const meta = currentCharacter || {};
    return {
      poseVersion,
      bodyInstanceId: state?.bodyInstanceId || null,
      characterId: meta.id || 'posa-yuyu-original',
      assetVersion: meta.assetVersion || null,
      rig: currentRig,
      idle,
      cameraFingerprint: [az, elevation, zoom, ...pan.toArray()].join('@'),
      renderedCamera: {position:camera.position.toArray(), rotation:camera.quaternion.toArray()},
      fingerprint: [state?.bodyInstanceId || meta.id || 'default', meta.assetVersion || '-', poseVersion, currentRig,
        az, elevation, zoom, ...pan.toArray(), canvas.width, canvas.height, idle,
        activeExpressionData?.id].join('@'),
    };
  }

  function mirrorCapture(views) {
    if (!renderer || !ready || contextLost) throw new Error('3D 尚未就绪，无法截图');
    const shots = [];
    const savedAz = az, savedEl = elevation, savedZoom = zoom;
    temporaryView=true;
    try {
      for (const view of views) {
        // 走**和主画面完全相同**的相机与渲染路径，只换方位角。
        // 这样镜子里看到的就是用户看到的那张画面 —— 同一套灯光、同一个姿势、同一个取景。
        if (view === 'front') az = 0;
        else if (view === 'side') az = Math.PI / 2;
        render();
        const shot = document.createElement('canvas');
        shot.width = 480; shot.height = 640;
        const ctx = shot.getContext('2d');
        // 主画布可能是任意比例，等比塞进 480×640，不裁切。
        const w = canvas.width, h = canvas.height;
        const scale = Math.min(480 / w, 640 / h);
        const dw = w * scale, dh = h * scale;
        ctx.fillStyle = '#f3f6fc';
        ctx.fillRect(0, 0, 480, 640);
        ctx.drawImage(canvas, (480 - dw) / 2, (640 - dh) / 2, dw, dh);
        shots.push({ view, dataUrl: shot.toDataURL('image/jpeg', .72) });
      }
    } finally {
      az = savedAz; elevation = savedEl; zoom = savedZoom;
      temporaryView=false;
      render();
    }
    return shots;
  }

  function mirrorBodyState() {
    const app = window.POSA_MOTION_APP;
    const meta = currentCharacter || {};
    return {
      character: { id: meta.id || null, displayName: meta.displayName || null, rig: currentRig, assetVersion: meta.assetVersion || null },
      version: mirrorVersion(),
      pose: {
        // 当前骨骼在场景里的实际姿态（不是 pose 表）。
        bones: [...bones].slice(0, 200).map(([name, entry]) => ({
          name,
          worldPosition: entry.bone.getWorldPosition(new T.Vector3()).toArray().map((v) => Number(v.toFixed(4))),
          quaternion: entry.bone.quaternion.toArray().map((v) => Number(v.toFixed(4))),
        })),
        boneCount: bones.size,
        expression: activeExpressionData,
      },
      controls: readControls(),
      // controls 的来源：legacy-table = 旧控制通道写的；committed-pose = Motion Core 提交的姿势。
      // 两者不一致时以前者为准会让 agent 读到「中立站姿」而画面上根本不是那样 —— 必须标出来。
      controlsSource: currentPoseTable().source,
      // 待机时画面上确实有轻微摆动，controls 会读到这个摆动 —— 必须告诉 agent，
      // 否则它会把待机摆动当成「用户摆的姿势」。
      idleMode: !!idle,
      spatial: spatialMetrics(),
      ground: (app && app.ready()) ? app.ground({ groundY: 0 }) : null,
      lastCheck: structuredClone(lastCheck),
      capabilities: characterCapabilities(),
      // 镜子的边界：不能证明衣服和皮肤正常，也不能宣布审美通过。
      limitations: [
        '只读：镜子不能改姿势、换角色或动相机',
        '结构化状态与截图只能证明「姿势与几何」，不能证明衣服与皮肤观感',
        '视觉结论只作辅助，不得自行宣布审美通过',
      ],
    };
  }

  function installMirror() {
    if (!window.POSA_MIRROR) return false;
    window.POSA_MIRROR.setHost({
      version: mirrorVersion,
      capture: mirrorCapture,
      bodyState: mirrorBodyState,
    });
    return true;
  }

  window.__POSA_DEBUG_SCENE__ = scene;
  window.__POSA_DEBUG_BONE_MAP__ = () => bones;

  // 渲染一张与缩略图完全同口径的图片（正交相机 / 正面 / 仰角 6° / 上下留白 10%）。
  // 缩略图原本由 Blender 渲染，App 由 three.js 渲染，两套渲染器的亮度响应曲线不同，
  // 「看起来不一样」是必然的。这个出口让两边可以用同一套相机与灯光参数，
  // 于是亮度差就只剩渲染器本身这一项，可以被实测、被量化。
  window.__POSA_DEBUG_RENDER_THUMBNAIL__ = function (options) {
    const o = options || {};
    const W = o.width || 512, H = o.height || 720;
    const margin = o.margin === undefined ? 0.10 : o.margin;
    const elevationDeg = o.elevation === undefined ? 6 : o.elevation;
    if (!model) return null;
    model.updateMatrixWorld(true);
    const bounds = new T.Box3().setFromObject(model, true);
    if (bounds.isEmpty()) return null;
    const center = bounds.getCenter(new T.Vector3());
    const height = Math.max(1e-4, bounds.max.y - bounds.min.y);
    const width = Math.max(1e-4, bounds.max.x - bounds.min.x);
    const aspect = W / H;
    const scaleV = height * (1 + margin * 2);
    const scaleH = (width * (1 + margin)) / aspect;
    const ortho = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
    const scale = Math.max(scaleV, scaleH);
    ortho.left = -scale * aspect / 2; ortho.right = scale * aspect / 2;
    ortho.top = scale / 2; ortho.bottom = -scale / 2;
    const dist = Math.max(height * 4, 3);
    const el = elevationDeg * Math.PI / 180;
    // Blender 是 Z 轴朝上、Y 轴朝前；three.js 是 Y 轴朝上、Z 轴朝前。
    // 缩略图脚本里的相机在 Blender 空间是 (cx, cy - cos(el)*d, cz + sin(el)*d)，
    // 换到 three.js 空间就是 (cx, cy + sin(el)*d, cz + cos(el)*d)。
    ortho.position.set(center.x,
      center.y + Math.sin(el) * dist,
      center.z + Math.cos(el) * dist);
    const look = new T.Vector3(center.x, center.y, center.z + height * 0.02);
    ortho.lookAt(look);
    ortho.updateProjectionMatrix();
    const rt = new T.WebGLRenderTarget(W, H, { colorSpace: T.SRGBColorSpace });
    const prevTarget = renderer.getRenderTarget();
    const pixels = new Uint8Array(W * H * 4);
    const background = scene.background;
    const clearAlpha = renderer.getClearAlpha();
    const groundVisible = groundGroup?.visible;
    try {
      if (o.transparent) {
        scene.background = null;
        renderer.setClearAlpha(0);
        if (groundGroup) groundGroup.visible = false;
      }
      renderer.setRenderTarget(rt);
      renderer.render(scene, ortho);
      renderer.readRenderTargetPixels(rt, 0, 0, W, H, pixels);
    } finally {
      scene.background = background;
      renderer.setClearAlpha(clearAlpha);
      if (groundGroup) groundGroup.visible = groundVisible;
      renderer.setRenderTarget(prevTarget);
      rt.dispose();
    }
    // readRenderTargetPixels 是自下而上的，翻回正常方向。
    const canvas2d = document.createElement('canvas');
    canvas2d.width = W; canvas2d.height = H;
    const ctx = canvas2d.getContext('2d');
    const img = ctx.createImageData(W, H);
    for (let y = 0; y < H; y++) {
      const src = (H - 1 - y) * W * 4, dst = y * W * 4;
      for (let x = 0; x < W * 4; x++) img.data[dst + x] = pixels[src + x];
    }
    ctx.putImageData(img, 0, 0);
    return canvas2d.toDataURL('image/png');
  };

  window.POSA_CHARACTER_HOST = {
    VERSION: 1,
    beginCharacterChange: () => { if(pending)stopAgentRequest(); },
    // assetBytes 传进来，语义执行器才能按同一份资产建骨架。
    mount: (gltf, meta, assetBytes) => mountCharacter(gltf, meta, assetBytes),
    // 回到页面内嵌的默认角色（鱼鱼）：同一份字节重新解析，不依赖网络。
    mountDefault: async () => {
      const bytes = defaultAssetBytes();
      const gltf = await new GLTFLoader().parseAsync(bytes.buffer, '');
      const meta = (window.POSA_CHARACTERS && window.POSA_CHARACTERS.default) || { id: 'posa-yuyu-original', displayName: '鱼鱼（原版资产）', rig: 'makehuman' };
      mountCharacter(gltf, meta, bytes);
      return meta;
    },
    state: () => ({
      ready, height, bones: bones.size,
      current: currentCharacter,
      capabilities: characterCapabilities(),
    }),
    capabilities: characterCapabilities,
    defaultThumbnail: () => poseImage({ pose: {}, camera: { az: .2, elevation: .035, zoom: 1.03 } }, true, 360),
    render: () => render(),
    closeSheet: (name) => sheet(name, false),
    resetView: () => {
      az = .2; elevation = .035; pan.set(0, 0, 0);
      if (window.POSA_ZOOM_RAIL) window.POSA_ZOOM_RAIL.set(1);
      render();
    },
    notify: () => { if (window.POSA_CHARACTER_PAGE) window.POSA_CHARACTER_PAGE.sync(); },
  };
  load();
})();
