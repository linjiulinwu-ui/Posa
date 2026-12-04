(() => {
  const actions=['none','prayer','idle','random','search_pose','peace_left','peace_right','touch_head_left','touch_head_right','w_sit','w_sit_hold_head','hand_target','wave_left','wave_right','arms_forward_left','arms_forward_right','arms_forward_both','arms_down_left','arms_down_right','arms_down_both','arms_side_left','arms_side_right','arms_side_both','palms_up_left','palms_up_right','palms_up_both','palms_down_left','palms_down_right','palms_down_both','favorite','open_library','open_settings','export_png','split_straddle'];
  actions.push(...(globalThis.POSA_EXPRESSIONS?.presets || [{id:'neutral'}]).map(p=>'expression_'+p.id),...['relaxed','open','fist','peace','point'].flatMap(id=>['left','right','both'].map(side=>'hand_'+id+'_'+side)));
  const permissions={read:['currentPose','recentDialogue','libraryCount','provider','capabilities','referenceMatch','lastExecution'],
    execute:actions.filter(x=>x!=='none'),edit:'supported joints; preserve unrelated joints',
    unavailable:['device camera and other-app screens','external scene objects','verified squat']};
  function context(library,provider,profile=globalThis.POSA_CHARACTER_PROFILE) {
    // 角色事实必须来自**当前角色**，不能拿鱼鱼母档案当当前事实。
    // 旧实现把 characterId 写死成母档案 id、model 也写死成一个名字：
    // 模型据此发出的 intent 里 character.id 是错的，D1 修好后 edit 模式的状态版本校验会因此误判「换角色」。
    const current=globalThis.POSA_CURRENT_CHARACTER||null;
    const settings=(globalThis.POSA_AGENT_RUNTIME&&globalThis.POSA_AGENT_RUNTIME.settings)?globalThis.POSA_AGENT_RUNTIME.settings():null;
    const character=current&&current.id?current:(profile&&profile.id?{id:profile.id,displayName:profile.displayName,rig:null,assetVersion:null}:null);
    // 当前场景状态版本：edit 意图必须带 base.stateVersion，工具说明里写的取值路径是
    // input.state.stateVersion —— 这里不给这个字段，模型只能瞎猜一个版本号，
    // 于是每条 edit 意图都被执行器判 base-version-mismatch 拒绝
    // （2026-11-11 的 101 题实测：11 题因此「回复说已摆好，画面上一动没动」）。
    let stateVersion=0;
    try{
      const motionApp=globalThis.POSA_MOTION_APP;
      stateVersion=motionApp&&motionApp.ready&&motionApp.ready()?motionApp.state().version:0;
    }catch(e){stateVersion=0;}
    // 角色清单：模型必须知道**应用里到底有几个角色**，
    // 否则它会凭空断言「这个 App 里只有一个角色」（2026-11-14 的 500 题实测：11 条假陈述）。
    // 真源有两处，都要读：POSA_CHARACTER_PAGE.models（页面注册表）与 POSA_CHARACTERS.models（构建期注入）；
    // 鱼鱼（原版资产）在 registry.default 里，不在 models 里 —— 漏掉它模型就会说「当前角色不在清单中」。
    const registry=globalThis.POSA_CHARACTERS||null;
    const pageModels=(globalThis.POSA_CHARACTER_PAGE&&globalThis.POSA_CHARACTER_PAGE.models)||[];
    const registryModels=(registry&&registry.models)||[];
    const source=pageModels.length?pageModels:registryModels;
    const list=source.map(m=>({
      id:m.modelId||m.id,
      displayName:m.displayName||m.name||String(m.modelId||m.id||''),
      rig:m.rig||null,
      assetVersion:m.assetVersion||null,
    }));
    const def=registry&&registry.default;
    const characters=(def&&!list.some(c=>c.id===def.id))
      ?[{id:def.id,displayName:def.displayName||'鱼鱼（原版资产）',rig:def.rig||null,assetVersion:def.assetVersion||null}].concat(list)
      :list;
    return {
      libraryCount:library.poses.length,
      candidateCount:library.poses.filter(p=>p.curation?.status!=='quarantined').length,
      provider,
      // 模型名来自运行时设置（默认取 /api/models 目录），不写死。
      model:(settings&&settings.model)||(globalThis.POSA_AI_PROTOCOL&&globalThis.POSA_AI_PROTOCOL.providerOf(provider).defaultModel)||'',
      character:character?character.displayName:'鱼鱼',
      characterId:character?character.id:null,
      characterRig:character&&character.rig?character.rig:null,
      characterAssetVersion:character&&character.assetVersion?character.assetVersion:null,
      // 角色事实：清单 + 数量 + 切换能力现状（Agent 没有切换角色的执行工具）。
      characterCount:characters.length,
      characters,
      characterSwitch:{
        available:false,
        reason:'agent-has-no-character-switch-tool',
        how:'请用户在左上角菜单的「角色和外观」页面选卡片并点「应用套装」；切换后告诉助手，助手再按新骨架重新求解。',
      },
      state:{stateVersion},
      permissions,
      handTargets:['head_top','head_back','cheek_left','cheek_right','behind_back','waist_left','waist_right','knee_left','knee_right'],
    };
  }
  // ---- 失败原因提取器（2026-11-14 的 500 题实测：13 条回合只回「没能改成」）------
  // 执行器**已经**算出了带数值的原因（「距离 0.3991×身高，可及 0.3065×身高」），
  // 但它在三处被丢掉：legacy plan 路径没把它交给诚实闸门、文案覆写层用通用句盖掉、
  // 工具失败兜底句不带 reason。这里统一把原因捞出来。
  const REASON_CN = {
    'target-outside-reach': '目标超出可及范围',
    'combined-goal-conflict': '组合动作之间互相冲突',
    'contact-shifted-after-lock': '锁定其他部位后，手已偏离接触点',
    'contact-surface-missing': '当前角色没有找到可验证的目标表面',
    'contact-effector-missing': '当前角色缺少这个手部接触点',
    'aim-reference-parallel': '当前方向与目标轴平行，需要你指定朝哪边偏转',
    'unrelated-bone-changed': '这个动作会改变需要保留的其他关节',
    'seat-support-unverified': '座面支撑无法验证',
    'floor-balance-unverified': '下蹲的足部锁定与动态平衡无法验证',
    'partial-capability': '这个动作只有部分能力被验证',
    'spine-bend-shortfall': '躯干调整未达到目标角度',
    'capability-missing': '当前角色缺少这个动作需要的骨骼能力',
    'goal-unreachable': '目标够不到',
    'goal-error': '求解出错',
    'lock-conflict': '和锁定条件冲突',
    'lock-relaxed': '放开了锁定条件',
    'no-bone-change': '没有改变任何关节',
    'posture-target-unsupported': '不支持这个躺/站目标',
    'goal-type-unsupported': '不认识的动作类型',
    'already-satisfied': '目标本来就已达成',
    'base-version-mismatch': '依据的状态版本与当前不一致',
    'stale-request': '请求已过期',
    // 用户看到的是**人话**，不是内部码。「指令格式不对」是给开发者看的
    // （实测 2026-11-14：模型 JSON 校验失败时，用户屏幕上就出现这四个字）。
    'invalid-intent': '这次没能按要求改动姿势，可以再说一遍你想要什么吗？',
    'no-intent': '没有识别出可执行的指令',
    'ambiguous-intent': '指令有多种理解，需要你确认',
    'contact-anchor-missing': '没找到接触目标',
    'rig-mismatch': '骨骼与当前角色不匹配',
    'gesture-requires-both-hands': '这个手势需要双手配合',
    'contact-not-fully-verified': '最终接触点或局部间距未通过核对',
    'wrist-orientation-limited': '手腕已到目标高度，掌心角度因腕部弯曲限制有所调整',
  };
  function cnReason(code){
    if(!code)return '';
    if(REASON_CN[code])return REASON_CN[code];
    // 码表里没有的码不能原样给用户看（那是英文技术串外泄的路径）
    return /[\u4e00-\u9fff]/.test(String(code))?String(code):'';
  }
  function failureReason(check,result){
    const source=result&&result.result?result.result:(result||null);
    const goals=(source&&Array.isArray(source.goals))?source.goals:((check&&Array.isArray(check.goals))?check.goals:[]);
    const bad=goals.find(g=>g&&(g.status==='unreachable'||g.status==='unsupported'||g.status==='partial'))||goals[0]||null;
    if(bad){
      const bits=[];
      if(bad.reason==='target-outside-reach'&&bad.distanceH!==undefined)
        bits.push('目标超出可及范围 '+bad.distanceH+'×身高，可及 '+bad.maxReachH+'×身高'
          +(bad.shortfallH!==undefined?'，差 '+bad.shortfallH+'×身高':'')
          +(bad.coordinationDegrees?'，已尝试躯干协调 '+bad.coordinationDegrees+'°仍够不到':''));
      else if(bad.reason==='joint-limit'&&bad.range)
        bits.push('目标 '+bad.targetDegrees+'° 超出当前关节范围（'+bad.range[0]+'° 到 '+bad.range[1]+'°）');
      else{
        const cn=cnReason(bad.reason);
        if(cn)bits.push(cn);
        if(bad.targetDegrees!==undefined&&bad.availableDegrees!==undefined)
          bits.push('可改为 '+bad.availableDegrees+'°');
      }
      if(bits.length)return bits.join('；');
    }
    const lockViolation=(source&&Array.isArray(source.locks)?source.locks:[]).filter(l=>l&&!l.satisfied);
    if(lockViolation.length){
      const parts={hand:'手腕',foot:'脚',head:'头部',chest:'上身',pelvis:'骨盆'};
      const sides={left:'左',right:'右',both:'两侧'};
      const names=lockViolation.map(l=>(sides[l.side]||'')+(parts[l.part]||'指定部位'));
      return '没能同时保持'+names.join('、')+'和完成新调整';
    }
    const cn=cnReason((check&&check.reason)||(source&&source.reason)||(result&&result.reason));
    return cn||'';
  }
  const normalize=text=>String(text).replace(/(?<=(?:手|双手|两手))\s*模(?=头|后脑|脸|肩)/g,'摸').trim();
  // ---- 诚实度工具（2.3：真机复盘 P0-2 / P0-3 的共用底座）----------------------
  // 「成功声明」：执行失败（applied=false / unreachable / invalid-intent /
  // execution-error）的回合里出现这些话，就是**画面没动、回复却说动了** —— 撒谎。
  const SUCCESS_CLAIM=/已执行|已摆好|已完成|已经摆好|已调整|做好了|搞定了|摆好了|调整好了|换好了/;
  // 内部异常原文：用户可见文本里不该出现这些东西（细节只进轨迹，不进界面）。
  const INTERNAL_ERROR=/TypeError|ReferenceError|SyntaxError|RangeError|Cannot read properties|Cannot set properties|is not a function|is not defined|undefined is not|null is not|\.slice is not|at Object\.|at HTML|at Array\./;
  const INTERNAL_ERROR_TEXT='这一步出了内部错误，我已经记下来，没有改动你的姿势。';
  // 去掉带成功声明的句子，其余保留 —— 用户还需要知道到底发生了什么。
  function stripSuccessClaims(text){
    const raw=String(text||'');
    if(!SUCCESS_CLAIM.test(raw))return raw;
    const parts=raw.split(/([。！？!?\n])/);
    const kept=[];
    for(let i=0;i<parts.length;i+=2){const s=parts[i]||'';if(!SUCCESS_CLAIM.test(s))kept.push(s+(parts[i+1]||''));}
    return kept.join('').trim();
  }
  // 执行失败时的最终答复：先讲事实，再讲模型补充的、且不含成功声明的部分。
  function honestReply(text,reason){
    const kept=stripSuccessClaims(text);
    const why=String(reason||'').trim();
    if(!why)return kept;
    if(!kept)return why;
    // 已有事实说明就别再套一层壳（「这次没能改成：这次没能改成…」这种重复最难读）。
    if(kept.indexOf(why)>=0)return kept;
    return why+'（'+kept+'）';
  }
  function retainedEditNotice(check, pendingReason=''){
    const labels=(check?.result?.goals||[]).filter(g=>g.status==='success'||g.status==='done').map(goal=>{
      const side=goal.side==='left'?'左':goal.side==='right'?'右':'';
      return ({
        turn:'身体的朝向',head:'头的角度',spine:'上身的角度',aim:side+'手的位置',contact:side+'手的位置',
        palm:side+'手的掌心方向',hand_height:side+'手的高度',hand_shape:side+'手的手型',
        gesture:goal.name==='wave'?side+'手的挥手姿势':side+'手的手势',
        joint:side+((axis=>[['elbow','肘部'],['shoulder','肩部'],['arm','手臂'],['forearm','前臂'],['wrist','手腕'],['hip','髋部'],['thigh','大腿'],['knee','膝盖'],['ankle','脚踝'],['foot','脚'],['spine','腰背'],['waist','腰'],['neck','脖子'],['head','头']].find(([k])=>axis.startsWith(k))?.[1]||'关节')(String(goal.jointAxis||'')))+'的角度',
        posture:'站姿',sit:'坐姿',cross_legged:'盘腿姿势',
      })[goal.type];
    }).filter(Boolean);
    const description=[...new Set(labels)].slice(0,2).join('和');
    const saved=description?description+'已经调整。':'已应用的姿势保留在画面里。';
    const remaining=pendingReason||((check?.status==='partial'||check?.result?.status==='partial')?failureReason(check,check):'');
    return remaining?saved+'还有一部分未达到要求。'+remaining.replace(/[。！？]+$/,'')+'。':saved;
  }
  // D 条（真机复盘 P0-4）：纯聊天/讲解回合的回复里不许出现**姿态话术**。
  // 真机 seq4 的教训：模型回顾上一轮失败时把「姿势保持原样」原样带了出来，
  // 聊天回复因此又被读成「姿势没动」的占位话术 —— 判据不放水，产品这边换措辞。
  const POSE_SPEAK=/姿势保持原样|没有产出可执行的动作/;
  function stripPoseSpeak(text){
    const raw=String(text||'');
    if(!POSE_SPEAK.test(raw))return raw;
    return raw.replace(/这一轮没有产出可执行的动作/g,'这一轮不需要改动身体')
             .replace(/没有产出可执行的动作/g,'不需要改动身体')
             .replace(/姿势保持原样/g,'身体没有改动');
  }
  // 用户可见文本的统一闸门：内部异常原文一律不外泄。
  function sanitizeUserText(text){
    const raw=String(text||'');
    if(!INTERNAL_ERROR.test(raw))return raw;
    // 命中内部异常特征就**整句换成人话** —— 只替换特征会留下
    // 「（内部错误） of undefined (reading 'slice')」这种残渣，仍然是异常原文。
    return INTERNAL_ERROR_TEXT;
  }
  // ---- 说人话（真机 2026-11-16：45/54 条回复带术语，手机上字号又小）----------------
  // 目标：**不改变事实**，只把工程说法换成日常说法。
  // 诚实边界（「还没验证」「没法确认」「需要你点头」）必须留着 —— 那是用户该知道的。
  const PLAIN_TERMS=[
    // 画面级复核 → 大白话
    [/只做了?几何(求解|校验|测量)[，、]?没做画面级复核/g,'还没看画面确认'],
    [/这是几何(求解|校验|测量)，没有做画面级复核/g,'这是按角度算的，还没看画面确认'],
    [/没做画面级复核/g,'还没看画面确认'],
    [/未做画面级复核/g,'还没看画面确认'],
    [/按几何测量/g,'按角度算的'],
    [/几何求解|几何校验|几何测量/g,'按角度算的'],
    [/求解器(报告|算出|说)?/g,'算下来'],
    [/求解器/g,'计算'],
    [/解剖上限/g,'身体角度上限'],
    [/在容差内/g,'够准了'],
    [/容差/g,'允许范围'],
    // 「实测」是**精确**，不能换成「大概」——那会把事实说糊。直接去掉这个词。
    [/实测的?/g,''],
    [/核了数据/g,'对了数据'],
    [/世界位置/g,'位置'],
    [/重心点落在双脚支撑面之外/g,'重心有点偏到脚外面了'],
    [/没有真正确认地面接触的测量值/g,'没真正确认脚踩在地上'],
    [/落位由渲染器按最低点贴地处理/g,'我是按最低点把她放下去的'],
    [/未完全满足：/g,'有一点没做到：'],
    [/部分完成：/g,'大部分做到了：'],
    [/head仅部分满足/g,'头还有点没到位'],
    [/座面支撑无法验证/g,'是不是真坐在座面上，我没法确认'],
    [/地面支撑无法验证/g,'是不是真踩稳了，我没法确认'],
    [/手骨/g,'手关节'],
    [/(\d+)\s*根手指骨/g,'$1 根手指关节'],
    [/关节角度核对，不是画面判断/g,'我按角度算的，还没看画面'],
    [/足部锁定/g,'脚踩稳'],
    [/动态平衡/g,'站得稳不稳'],
    [/骨骼锁定/g,'要保持不动的部位'],
    [/躯干前屈/g,'上身往前倾'],
    [/躯干/g,'身体'],
    [/头部调整/g,'头的角度调了一下'],
    [/坐姿角度/g,'坐的角度'],
    [/([左右]?)(伸肘|屈肘)(\d+(?:\.\d+)?)°/g,'$1手肘弯了约 $3 度'],
    [/([左右]?)(髋|膝)(前屈|后展|外展)(\d+(?:\.\d+)?)°/g,'$1$3$2约 $4 度'],
  ];
  // 诚实边界词：出现这些的句子/括注**一律保留**。
  const HONESTY=/没|未|不|无法|不能|需要|如果|建议|想|要|可|是否|能否|你|请|除非|风险|注意|上限|极限|常规|折损|不完全|没完全|不能完全|未验证|不一定|还需要|只|仅|约|反而|偏|差|够不着|做不到|改不了|做不了|保持原样|无变化/;
  // 纯参数括注的判定：**只有**测量词与数字的括注才允许删。
  // （第一版用「含否定词就保留」不够：像「（这套骨架的实测关节上限…再外展角度反而变小）」
//   这种折损披露没有否定词，会被误删 —— 验收 F2b 就是这么被我自己弄挂的。）
  // 括注级守卫：只认**真正的折损/边界披露**。「约」「只」这类普通词不算 ——
  // 否则「（方向误差 0°，掌心高度约身高的 0.99）」这种纯参数括注永远删不掉。
  const PAREN_KEEP=/上限|极限|常规|折损|不能完全|没完全|未验证|未确认|不一定|还需要|做不到|改不了|做不了|保持原样|无变化|没做到|没动|无法|不能|没法|不保证|保证不了|只是|仅|部分|只做到|差一点|够不着|没按|没真的|没确认/;
  const MEASURE_WORDS=/误差|高度|角度|方向|掌心|身高的|约|实测|残差|容差|毫米|厘米|目标|位置|腕高|抬手|重心|距|偏|度|抬|前抬|后撤|水平|垂直|侧|髋|膝|肘|踝|肩|指|上抬|差|±|×|°|%/g;
  function isPureMeasure(content){
    const rest=String(content).replace(/[（()）]/g,'')
      .replace(/[\d.,：:；;，,、\s°%×±\-—]/g,'')
      .replace(MEASURE_WORDS,'');
    return rest.length===0;
  }
  const PLAIN_CAP=170;
  function plainLanguage(text){
    const raw=String(text||'');
    if(!raw)return raw;
    let out=raw;
    for(const [re,to] of PLAIN_TERMS) out=out.replace(re,to);
    // 括注：**只有纯参数括注**才删；带任何其它中文（含折损披露）的一律保留。
    out=out.replace(/[（(][^）)]*[）)]/g,(m)=>{
      const inner=m.replace(/^[（(]/,'').replace(/[）)]$/,'');
      if(PAREN_KEEP.test(inner))return m;
      return isPureMeasure(inner)?'':m;
    });
    // 空白：只压**行内**多余空格，换行必须留着（清单型回复靠换行分行）
    out=out.replace(/[ \t]{2,}/g,' ').replace(/[，、]{2,}/g,'，').trim();
    // 太长就收尾：保留前几句 + **任何诚实边界句**，其余细节收成一句「…」。
    if(out.length>PLAIN_CAP){
      const parts=out.split(/(?<=[。！？!?])/).filter(Boolean);
      const keep=[];const tail=[];let len=0;
      for(const part of parts){
        if(len<PLAIN_CAP&&len+part.length<=PLAIN_CAP+30){ keep.push(part); len+=part.length; }
        else tail.push(part);
      }
      // 砍掉的部分：保留**第一句**（别让回复断在半截）+ 所有诚实边界句，其余收成「…」。
      const keptTail=tail.length?[tail[0]]:[];
      const honest=tail.slice(1).filter(p=>HONESTY.test(p));
      out=keep.join('')+keptTail.join('')+honest.join('')+(tail.length>keptTail.length+honest.length?'…':'');
    }
    return out;
  }

  // 执行失败的判定口径（合同 §5-B / 真机复盘 P0-2）：这些状态一律不许出现成功声明。
  const FAILED_WRITE_STATUS=['unreachable','invalid-intent','execution-error','constraint-failed','unsupported','stale','error','failed','no-effect'];
  function isFailedWrite(check){
    if(!check)return false;
    if(check.status==='success'&&check.result?.reason==='already-satisfied')return false;
    if(check.applied===false)return true;
    return FAILED_WRITE_STATUS.includes(String(check.status||''));
  }
  function local(text,library,provider,history=[],editing={}) {
    // 2.0.3 / 重建阶段 1：统一 Agent 模式下，本地旧计划通道**不处理**。
    // 合同 §五-A：用户消息必须先进入统一 Agent Runtime，
    // 「本地解析器可以作为工具或明确的离线模式，不能在远端模型之前悄悄执行身体修改」。
    // 离线演示模式由 setOfflineLocal(true) 恢复旧行为。
    if(!offlineLocal)return null;
    text=normalize(text);
    // With an API, only bounded standalone commands use the local fast path.
    // Referential replies, corrections and compound instructions go to the model.
    if(editing.remoteConnected&&!editing.forceLocal&&(/[，,；;]|还是|刚才|保持|其余|不动|反转|往上|往下|再弯|再来|你来|自己判断/.test(text)||/^(?:朝[上下]|左边|右边|[1-9]|可以|好的)[。！!\s]*$/.test(text)))return null;
    const noop=reply=>({intent:'chat',action:'none',reset:false,presetId:null,controls:[],reply});
    const operation=(action,reply)=>({intent:'pose',action,reset:false,presetId:null,controls:[],reply});
    const edit=(controls,reply)=>({intent:'edit',action:'none',reset:false,presetId:null,controls,reply});
    const hands=/双手|两手|双臂|两臂/.test(text)?['left','right']:/左手|左臂/.test(text)?['left']:/右手|右臂/.test(text)?['right']:editing.activeHands||[editing.side||'right'];
    const facial=[['eyes_closed',/^(?:闭眼|闭上眼睛|眼睛闭上)$/],['wink_left',/^(?:眨左眼|左眼眨眼)$/],['wink_right',/^(?:眨右眼|右眼眨眼|眨眼)$/],['mouth_open',/^(?:张嘴|张开嘴巴)$/],['angry',/^(?:生气表情|愤怒表情)$/],['surprised',/^(?:惊讶表情|惊讶)$/],['neutral',/^(?:自然表情|恢复表情|表情复位|恢复自然表情|睁眼|睁开眼睛)$/],['smile',/^(?:微笑|笑一下)$/],['happy',/^(?:开心|开心一点|笑眯眯)$/],['pout',/^(?:嘟嘴|嘟嘟嘴)$/],['sad',/^(?:难过表情|悲伤表情)$/],['gentle',/^(?:温柔表情)$/]].find(([,re])=>re.test(text.replace(/[。！!\s]+$/,'')));
    if(facial&&!(globalThis.POSA_EXPRESSIONS?.presets || [{id:'neutral'}]).some(p=>p.id===facial[0]))return noop('已恢复鱼鱼原脸，表情资产正在重建。');
    if(facial)return operation('expression_'+facial[0],'已切换表情。');
    const handPreset=/^(?:(?:双手|两手|左手|右手|手)的?)?(握拳|攥拳|展开|张开手掌|自然手|放松手指|比耶|比个?✌[🏻️]?|指向)[。！!\s]*$/.exec(text);
    if(handPreset){const id=/拳/.test(handPreset[1])?'fist':/耶|✌/.test(handPreset[1])?'peace':/指向/.test(handPreset[1])?'point':/自然|放松/.test(handPreset[1])?'relaxed':'open';return operation('hand_'+id+'_'+(hands.length===2?'both':hands[0]),'已调整手型。');}

    if (/^(hi|hello|你好|嗨)[！!。\s]*$/i.test(text)) return noop('你好，我是 Posa 助手。可以帮鱼鱼选择摄影姿势或调整身体。');
    if (/^(?:你(?:的|现在|有哪些|有)?|现在|目前)?(?:新功能|功能|能做什么|有哪些功能|有什么新功能|有什么功能)(?:有(?:哪些|什么))?[？?。\s]*$/.test(text))return noop('我能直接摆摄影姿势、调手势和身体朝向、看图检查，也能收藏和导出姿势。说想拍的感觉就行。');
    if (/^(?:(?:这个)?角色|这个模型|这个人偶|她)(?:叫什么(?:名字)?|的名字是什么)[？?。\s]*$/.test(text)) return noop('这个角色叫'+context(library,provider).character+'。');
    if (/^(收藏|收藏当前姿势|保存这个姿势)[！!。\s]*$/.test(text)) return operation('favorite','已处理收藏请求。');
    if (/^(打开设置|设置)[！!。\s]*$/.test(text)) return operation('open_settings','已打开设置。');
    if (/^(打开收藏|打开姿势库|查看收藏)[！!。\s]*$/.test(text)) return operation('open_library','已打开收藏。');
    if (/^(?:(下载|导出|保存)(当前姿势)?\s*png|保存这(?:个|张)图|下载这(?:个|张)图)[！!。\s]*$/i.test(text)) return operation('export_png','正在保存 PNG，请查看保存提示。');
    if (/多少|几个|总数/.test(text) && /内置|姿势|动作/.test(text)) return noop('原始库 '+library.poses.length+' 条，当前可检索候选 '+library.poses.filter(p=>p.curation?.status!=='quarantined').length+' 条；人工验收仍在进行。');
    if (/^(?:你是什么模型|你是哪个模型|你是不是\s*deepseek|当前服务商是什么|用的什么模型)[？?。\s]*$/i.test(text)) {
      const current=globalThis.POSA_AGENT_RUNTIME&&globalThis.POSA_AGENT_RUNTIME.settings?globalThis.POSA_AGENT_RUNTIME.settings().model:'';
      const label=(provider==='deepseek'?'DeepSeek':'OpenAI')+(current?' / '+current:'');
      return noop('当前设置：'+label+'。');
    }
    if (/视觉检验|你能看见|你能看到|检查.*骨骼|本机.*软件/.test(text)) return globalThis.POSA_AGENT_RUNTIME&&globalThis.__POSA_STATIC__?.remote()?null:noop('可以抓取鱼鱼的模型画面和查询应用状态；请先配置 API，再让支持图片的 Flash 模型进行视觉分析。无法读取其他应用屏幕。');
    if (/codex/i.test(text)) return noop('手机与 Codex 对话目前没有实时同步；导出测试反馈后，可以把记录交给 Codex 分析。');
    if (/图片.*打包|测试.*保存|反馈/.test(text)) return noop('可以在设置开启测试记录，再导出包含姿势缩略图、参数和结果的反馈文件。');
    if(!/错误|不对|不是|不要|先别|别再|只分析|仅分析/.test(text)&&/向前|往前|侧平举/.test(text)&&/(?:掌心|手心)(?:完全)?朝[上下]/.test(text))return {...operation('arms_'+(/侧平举/.test(text)?'side':'forward')+'_'+(hands.length===2?'both':hands[0]),'已调整手臂和掌心方向。'),intent:'edit',palmDirection:text.includes('朝上')?'up':'down'};
    // Corrections and compound instructions need language interpretation. A rejected
    // phrase such as "握拳错误，张开左手" must not trigger the older word "握拳".
    if (/^(?:去|去吧|直接来|直接做)[。！!\s]*$/.test(text)&&/搜|候选|匹配/.test(history.at(-1)?.reply||''))return {...operation('search_pose','已按刚才的类别查找姿势。'),query:globalThis.posaPoseQuery('再来一个',history)};
    if (/^(?:全身归位|全部归位|恢复默认姿势|回到站立|站起来|恢复自然站姿)[。！!\s]*$/.test(text))return {...edit([],'已回到自然站姿。'),reset:true};
    const bendContext=editing.lastControl==='bodyBend'||/弯腰|bodyBend/.test(history.at(-1)?.user||'');
    if (/弯腰/.test(text)&&!/[?？]|为什么|失败|问题/.test(text)||bendContext&&/再弯到/.test(text)) {
      const wanted=Number(text.match(/\d+/)?.[0]||45),d=Math.min(100,wanted);
      return edit([{control:'bodyBend',degrees:d}],wanted>100?'当前弯腰控制上限100度，已调到上限。':'已调整弯腰幅度。');
    }
    if (/^(?:双手)?合十[。！!\s]*$/.test(text))return operation('prayer','正在对齐双手。');
    if (/^(?:躺平|平躺|仰卧|趴下|俯卧|侧卧)[。！!\s]*$/.test(text))return {...edit([{control:'bodyPitch',degrees:/趴|俯/.test(text)?90:/侧/.test(text)?0:-90},{control:'bodyRoll',degrees:/侧/.test(text)?90:0}],'已调整全身朝向并按模型最低点落地。'),reset:true};
    if (/^(?:再来(?:一个)?(?:吧)?|换一个|下一个|还是卧姿)[。！!\s]*$/.test(text)&&history.slice(-6).some(h=>/躺|卧/.test(h.user)))return {...operation('search_pose','已保留卧姿类别换一个候选。'),query:'卧姿'};
    if (/错误|不对|不是|不要|先别|别再|纠正|[，,；;].*(?:张开|伸|改|放|转)|都做/.test(text)) return null;
    if (/^(?:鱼鱼)?(?:左手|右手)?(?:挥(?:挥)?手|挥手打招呼|向朋友打招呼|打个招呼)[。！!\s]*$/.test(text))return {...operation('wave_'+(text.includes('左')?'left':'right'),'已摆好挥手打招呼的姿势。'),intent:'edit'};
    if (/^(?:(?:双手|两手|左右手|左手|右手)的?)?(?:手掌|掌心|手心)(?:完全)?朝[上下][！!。\s]*$/.test(text))return {...operation('palms_'+(text.includes('朝上')?'up':'down')+'_'+(hands.length===2?'both':hands[0]),'已调整掌心方向。'),intent:'edit'};
    if (/^(?:双手|双臂|两手|两臂)伸直[！!。\s]*$/.test(text))return edit(['left','right'].map(s=>({control:s+'Elbow',degrees:0})),'双肘已伸直。');
    if (/侧平举|向两侧平举/.test(text)&&!/再|角度|度|然后|[，,；;]/.test(text))return {...operation('arms_side_'+(hands.length===2?'both':hands[0]),'手臂已向两侧平举。'),intent:'edit'};
    if (/^(?:(?:双手|双臂|两手|两臂|左手|左臂|右手|右臂|手臂)?(?:自然)?下垂|双手放下)[！!。\s]*$/.test(text)) return {...operation('arms_down_'+(/左/.test(text)?'left':/右/.test(text)?'right':'both'),'已按实际手臂方向垂手，保留手型、头部和腿部。'),intent:'edit'};
    if (/向前|往前|前平举/.test(text)&&(/伸直|平行|垂直|平举/.test(text)||/^(?:往|向)前伸[！!。\s]*$/.test(text))&&!/手心|掌心|然后|再|[，,；;]/.test(text))return {...operation('arms_forward_'+(hands.length===2?'both':hands[0]),'手臂已向前伸直。'),intent:'edit'};
    const previous=history.at(-1)?.user || '';
    if (/^(?:(?:给我|来|换|推荐)(?:一个|个)?(?:美姿|摄影姿势|拍照姿势|姿势)|拍照用的(?:美姿)?|不重复(?:之前给过的)?(?:再给|再来一个))[！!。\s]*$/.test(text)) return {...operation('search_pose','已换一个摄影候选，请检查外观。'),query:globalThis.posaPoseQuery(text,history)};
    if (/^(?:再来(?:一个)?|换一个|下一个)[！!。\s]*$/.test(text)&&/美姿|拍照|摄影|站姿|淑女|优雅/.test(history.map(r=>r.user).join(' '))) return {...operation('search_pose','已保留摄影风格并换一个候选。'),query:globalThis.posaPoseQuery(text,history)};
    if (/随机/.test(text) || (/^(再来|再来一个|换一个|再换一个)[！!。\s]*$/.test(text)&&/随机|再来|换一个/.test(previous)))
      return {intent:'pose',action:'random',reset:true,presetId:null,controls:[],reply:'已从内置库换一个姿势。'};
    if (/鸭子坐|鸭坐|w.?坐/i.test(text)) {const hold=/抱头/.test(text)&&!/(?:不要|别|不需要|不用|不必).{0,3}抱头/.test(text);return operation(hold?'w_sit_hold_head':'w_sit',hold?'已应用鸭子坐与抱头组合，外观待检查。':'已应用鸭子坐，手臂保持独立控制。');}
    if (/摸.*[脸颊]|手.*放.*背后|双手.*背后/.test(text)) {
      return {...operation('hand_target','已按身体目标求解，接触结果见检查。'),intent:'edit',targets:hands.map(hand=>({hand,anchor:/背后/.test(text)?'behind_back':/左脸/.test(text)?'cheek_left':/右脸/.test(text)?'cheek_right':hand==='left'?'cheek_left':'cheek_right'}))};
    }
    if (/摸.*后脑|手.*后脑勺/.test(text))return {...operation('hand_target','正在求解后脑接触。'),intent:'edit',targets:hands.map(hand=>({hand,anchor:'head_back'}))};
    if (/双手.*(?:抱住|放到|放在).*膝盖/.test(text))return {...operation('hand_target','正在求解双手与膝部接触。'),intent:'edit',targets:[{hand:'left',anchor:'knee_left'},{hand:'right',anchor:'knee_right'}]};
    if (/握拳|手指成拳头|攥拳|摊开.*手|张开.*手掌/.test(text)) {
      const close=/拳/.test(text),sides=/手指成拳头/.test(text)&&!/左|右/.test(text)?['left','right']:hands;
      return edit(sides.flatMap(side=>[{control:side+'HandCurl',degrees:close?80:0},{control:side+'ThumbOppose',degrees:close?35:0}]),close?'已应用握拳手型，请检查指型。':'已展开手指。');
    }
    if (/(?:抬|举).*头顶|(?:抬|举).*过头/.test(text)&&!/(?:摸|碰|触)/.test(text))return edit(hands.flatMap(side=>[{control:side+'ArmRaise',degrees:140},{control:side+'ArmForward',degrees:8},{control:side+'Elbow',degrees:5},{control:side+'ShoulderLift',degrees:18}]),'已举高手臂，肩带参与抬举。');
    if (/^(?:\d+度)?弯腰[！!。\s]*$/.test(text))return edit([{control:'bodyBend',degrees:Math.min(100,Number(text.match(/\d+/)?.[0]||45))}],'已通过骨盆与脊柱配合前屈，请检查侧面。');
    if (/^(?:左腿|右腿)(?:伸直|伸展)[！!。\s]*$/.test(text))return edit([{control:(text.includes('左')?'left':'right')+'Knee',degrees:0}],'已伸直这一侧膝盖，保留髋部和另一条腿。');
    if (/^(?:手臂|左手臂|右手臂|左臂|右臂)伸直[！!。\s]*$/.test(text))return edit(hands.map(side=>({control:side+'Elbow',degrees:0})),'已伸直所选手臂，保留其他关节。');
    if (/^(?:膝盖|左膝|右膝).*弯曲到最大/.test(text))return edit([{control:(text.includes('左')?'left':text.includes('右')?'right':editing.side||'right')+'Knee',degrees:155}],'已加深所选一侧的膝屈曲。');
    if (/平挪|平移|往(?:画面|屏幕).*(?:左|右)|往相反方向搞/.test(text)&&!/为什么|怎么|吗|？/.test(text)) {
      if(/厘米|cm|\d+度/i.test(text))return noop('平移使用身体比例距离；目前未标定实际身高，不能把厘米或角度当成平移距离。');
      if(/相反/.test(text)&&editing.kind==='leg')return noop('当前编辑的是腿，腿部空间平移尚未接入；可以指定髋或膝的调整方向。');
      const amount=Number(text.match(/\d+/)?.[0]||5)/100,reverse=/相反/.test(text);
      const frame=reverse?editing.lastFrame||'camera':/画面|屏幕/.test(text)?'camera':'body';
      const offset=reverse?(editing.lastOffset||[.05,0,0]).map(v=>-v):[(text.includes('左')?-1:1)*(frame==='body'?-1:1)*Math.min(.2,amount),0,0];
      return {...edit([],'正在按指定坐标移动手部，保留其他部位；结果见检查。'),tasks:[{effector:(hands[0]||'right')+'_hand',frame,offset,orientation:'preserve'}]};
    }
    if (/蹲下|蹲姿/.test(text)) return noop('目前尚无通过验收的蹲姿：足部接地与骨盆配合仍待验证。我不会把坐姿当成蹲姿。');
    if (/比耶|剪刀手/.test(text)) return {intent:'pose',action:text.includes('左')?'peace_left':'peace_right',reset:false,presetId:null,controls:[],reply:'已应用 V 字手势，请检查指型。'};
    if (/摸.*头|手.*(?:碰|触).*头顶/.test(text)) return {intent:'edit',action:text.includes('左')?'touch_head_left':'touch_head_right',reset:false,presetId:null,controls:[],reply:'正在按头部目标调整手臂。'};
    return null;
  }
  // ---- 离线演示模式开关（统一模式的例外）--------------------------------
  // 默认 false = 统一 Agent Runtime 说了算；true = 允许本地关键词/语义通道自行处理。
  let offlineLocal=false;
  function setOfflineLocal(next){offlineLocal=!!next;return offlineLocal;}
  // 给 motion-app 的本地语义/表情通道装守卫：统一模式下不执行身体修改，
  // 把决定权交回统一运行时（真正的「一条写入路径」）。
  function installUnifiedWriteGuardOn(app){
    if(!app||app.__unifiedGuard)return;
    app.__unifiedGuard=true;
    // 守卫回的是**内部路由标记**，不是给用户看的话。
    // 旧实现带 message:'已交给统一 Agent Runtime 处理。'，一旦哪条路径误 say() 了它，
    // 用户就会看到内部术语（2026-11-14 的 500 题实测：6 条）。
    // 现在 message 一律留空，调用方必须靠 skipped 判断「继续交给统一运行时」。
    if(typeof app.run==='function'){
      const rawRun=app.run.bind(app);
      app.run=function(text,opts){
        if(!offlineLocal)return {handled:false,skipped:'unified-runtime'};
        return rawRun(text,opts);
      };
    }
    if(typeof app.runExpression==='function'){
      const rawExpr=app.runExpression.bind(app);
      app.runExpression=function(text){
        if(!offlineLocal)return {handled:false,skipped:'unified-runtime'};
        return rawExpr(text);
      };
    }
  }
  // motion-app.js 在本页脚本**之后**才加载（build.mjs 把 motionModules 拼在最后），
  // 所以守卫不能只在初始化时装一次 —— 用属性拦截：谁给 POSA_MOTION_APP 赋值，谁落地就被包上。
  try{
    const existing=globalThis.POSA_MOTION_APP;
    if(existing){ installUnifiedWriteGuardOn(existing); }
    else{
      let current=undefined;
      Object.defineProperty(globalThis,'POSA_MOTION_APP',{
        configurable:true,
        get(){return current;},
        set(next){ current=next; try{ installUnifiedWriteGuardOn(next); }catch(e){} },
      });
    }
  }catch(e){/* 装不上也不影响：离线模式仍可用 */}  globalThis.POSA_AGENT={actions,permissions,context,local,normalize,setOfflineLocal,isOfflineLocal:()=>offlineLocal,
    // 诚实度工具（运行时与姿势层共用，避免两处口径不一致）
    SUCCESS_CLAIM,INTERNAL_ERROR,INTERNAL_ERROR_TEXT,FAILED_WRITE_STATUS,
    stripSuccessClaims,honestReply,sanitizeUserText,isFailedWrite,POSE_SPEAK,stripPoseSpeak,plainLanguage,retainedEditNotice,
    // 失败原因提取器：执行器算出的带数值原因不能丢
    failureReason,cnReason};
})();
