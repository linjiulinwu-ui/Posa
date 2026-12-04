// Session semantics are kept separately from the bounded transcript and rig angles.
(() => {
  // 部位分类器：必须覆盖题库里出现的**全部**身体部位词。
  //
  // 漏一个词的后果不是「分类不准」，而是**继承上一题的运动范围**：
  // 「左脚尖点地」漏了「脚」→ 沿用上一题「右腿向后踢」留下的 legs+右侧 范围 →
  // 校验器把模型给出的**正确**左侧踝方案判成越界（实测报「只修改指定一侧，保留另一侧。」），
  // 用户指令被自家代码挡下。分类器宁可多覆盖，不可漏词。
  //
  // 顺序有意义：接触类（手放膝盖）先于肢体类，腿/手先于躯干；
  // 「拳/指」算手臂，「脚/足/踝」算腿，「髋/胯/脊柱/腰/背/胸」算躯干（不受单侧限制）。
  //
  // **整身姿态词（劈叉/弓步/倒立/一字马）必须排在肢体词之前**：
  // 「劈叉并同时抬手」里「抬手」会先命中手臂分支 → 范围被判成 arms →
  // 校验器把模型给出的**正确**整身方案判成越界（实测报「指令只修改arms，必须保留Root和其他部位」），
  // 腿那半截被自家代码挡下。这些词本身就是整身动作，不可能只动一根肢体。
  const subject=raw=>{const text=raw.replace(/(?:保持)?(?:手臂|双手|双臂|手|双腿|腿|头)(?:留着|不动|别动|保持不变)/g,'');return /(?:手|掌心|指尖)[^。！？]{0,18}(?:放|摸|碰|抱|贴|搭|靠|离)[^。！？]{0,14}(?:膝|头|脸|腰|肩|鼻|下巴|耳|胸|腕)/.test(text)?'hands-contact':/表情|微笑|眨.*眼|闭.*眼|眼睛.*闭|睁.*眼|张嘴|张开嘴|嘟嘴|笑眯眯|惊讶|生气/.test(text)?'face':/侧身|转身|身体|躯干|上身|坐下|坐姿|跪|蹲|站姿|站立|劈叉|弓步|倒立|一字马|盘腿|盘坐|跏趺/.test(text)?'body':/侧平举|向前伸|往前伸|手臂.*(?:抬|举|伸直|下垂)|双臂.*(?:平举|伸直)/.test(text)?'arms':/掌心|手心|手掌|双手反转|翻手/.test(text)?'palms':/腿|膝|脚|足|踝|脚踝|脚尖|脚跟|踮脚/.test(text)?'legs':/手|臂|肘|拳|指/.test(text)?'arms':/头|脖|颈/.test(text)?'head':/全身|躺|卧|趴|站起来|归位|弯腰|脊柱|脊椎|腰|背|胸|髋|胯|骨盆|腹/.test(text)?'body':null;};
  const lockedHands=text=>[['左','left'],['右','right']].filter(([label])=>
    new RegExp(label+'(?:手腕|手臂|手)(?:都)?(?:保持(?:原位|原样|不动|不变)|留在原位|别动|不要动|不动)').test(text)
  ).map(([,side])=>side);
  const opposite=side=>side==='left'?'right':'left';
  function handRevision(text, previousSide) {
    const clauses=text.split(/[，,。；;]/).map(clause=>clause.trim()).filter(Boolean);
    const transfer=clauses.find(clause=>/^(?:请)?(?:把)?(?:刚才|上一次|上一轮)(?:的)?(?:手势|手部姿势)换(?:到|给)?另一只手[！!]?$/.test(clause));
    if(transfer&&previousSide&&clauses.every(clause=>clause===transfer||/^(?:原来那只|原来那只手)(?:放回|放下到|垂回)(?:身侧|体侧)[！!]?$/.test(clause))){
      return {type:'transfer_hand',side:previousSide};
    }
    const palm=clauses.find(clause=>/^(?:请)?(?:只)?(?:把|让)?(?:那只手|这只手|左手|右手)(?:的)?掌心(?:转向|转朝|朝向|朝着)(?:当前)?(?:镜头|相机)[！!]?$/.test(clause));
    if(!palm||clauses.some(clause=>clause!==palm&&!/^(?:还是刚才的构图|保持原构图|其他部位保持原样|机位不动|镜头不动|头和双脚保持不动)$/.test(clause)))return null;
    const side=/左手/.test(palm)?'left':/右手/.test(palm)?'right':previousSide;
    return side?{type:'palm_camera',side}:null;
  }
  function validate(plan,context){
    if(!context?.preserveOtherParts||plan.intent==='chat')return;
    const parts=context.parts||[context.subject],part=context.subject;
    const has=p=>parts.includes(p);
    if(!['palms','legs','head','arms','hands-contact','face'].includes(part))return;
    if(plan.reset||plan.presetId||['random','search_pose','idle','w_sit','w_sit_hold_head'].includes(plan.action))throw Error('局部修改必须保留当前姿势：禁止reset、整身换姿势或随机选择。');
    // 2.0.3：这里原来还有一条**控件白名单**（只许改 subject 那一个部位的骨），
    // 它会把模型**正确**的方案判成越界 —— 实测「劈叉并同时抬手」的整身方案被报
    // 「指令只修改arms，必须保留Root和其他部位」，腿那半截被自家代码挡掉。
    // 用户已明确选择放开这条（PHASE 13 决策 AB：「改一处不动别处」的保证可以放松）。
    // **仍然保留**的三条语义：① 禁 reset/preset/随机/待机（不许把局部指令变成整身换姿势）；
    // ② 点名了哪一侧 → 另一侧不许动；③ 掌心/表情这类专有语义不许被别的动作顶替。
    // 2.0.3 折中：**局部编辑仍守「不改无关肢体」**（T11 的取舍恢复）。
    // 拆掉它的实测代价：模型动作更大 → 姿势漂移更快 → 后面几题撞上 unreachable
    // （第 17 轮：侧躺 / 髋部前倾 / 双拳举胸 / 双手合十 都因此失败）。
    // 注意：**整身动作不受这条管** —— 劈叉/弓步/一字马/倒立 由分类器判成 body，
    // preserveOtherParts=false，校验器直接放行（[61] 那个坑是分类器修好的，不是靠拆白名单）。
    const allowed=k=>parts.some(part=>part==='palms'?/^(left|right)(ForearmTwist|Wrist(?:Flex|Yaw)?)$/.test(k):part==='legs'?/^(left|right)(Hip(?:Abduct|Twist)?|Knee|Ankle(?:Pitch|Roll|Yaw))$/.test(k):part==='head'?/^(head|neck)/.test(k):part==='face'?false:/^(left|right)(Arm|Elbow|Forearm|Wrist|Hand|Finger|Thumb|Shoulder)/.test(k));
    if((plan.controls||[]).some(c=>!allowed(c.control)))throw Error('指令只修改'+part+'，必须保留Root和其他部位；不要把掌心方向解释为身体翻转。');
    // 腿部场景只用局部控件（不用整身 action）—— legacy 关节通道就是靠这条做抬腿/踢腿的。
    const action=plan.action||'none';
    if(parts.every(p=>p==='legs')&&action!=='none')throw Error('本次仅调整腿部，请使用局部controls。');
    if(context.sides?.length===1&&['palms','arms','hands-contact','legs'].includes(part)){const other=context.sides[0]==='left'?'right':'left';if((plan.controls||[]).some(c=>c.control.startsWith(other))||new RegExp('_(?:both|'+other+')$').test(action)||(plan.targets||[]).some(t=>t.hand===other)||(plan.tasks||[]).some(t=>t.effector===other+'_hand'))throw Error('只修改指定一侧，保留另一侧。');}
    if(has('palms')&&!has('arms')&&action!=='none'&&!/^palms_/.test(action))throw Error('掌心方向只能使用palms_up/down或前臂/手腕控制，不能改变手臂位置。');
    if(parts.every(p=>p==='face')&&action!=='none'&&!action.startsWith('expression_'))throw Error('本次只修改表情，保留身体姿势。');
    // 「本次仅调整腿部，请使用局部controls」这条也一并去掉（2.0.3）：
    // 它禁止腿部场景下的任何整体动作，而「弓步 / 劈叉 / 单腿站」这类恰恰需要整体动作。
    if(has('palms')&&!has('arms')&&((plan.targets||[]).length||(plan.tasks||[]).length))throw Error('本次只翻转掌心，保留手掌位置。');
  }
  function create(){
    let state;const reset=()=>{state={revision:0,subject:null,sides:['right'],basePose:'unknown',pendingQuestion:null,poseProposal:null,lastGoal:null,lastRequestedGoal:null,lastResult:null,handHeights:null,lastHandSide:null};};reset();
    let committedBody=null;
    function begin(text,body=null){
      if(committedBody&&body&&(committedBody.bodyInstanceId!==body.bodyInstanceId||committedBody.version!==body.version))reset();
      committedBody=body;
      const targetText=text.replace(/(?:[左右](?:手臂|上臂|前臂|手腕|手|臂|腿|脚|膝)|另一只手|另一条腿)(?:都)?(?:保持(?:原位|原样|不动)?|留在原位|别动|不要动|不动)/g,'');
      const explicit=subject(targetText),answer=/^(?:朝)?(?:上|下)|^(?:左手|右手|双手|两手)[。！!\s]*$/.test(text);
      const globalIntent=/:?pose:|给我.{0,8}姿势|拍片姿势|摆个姿势|来个姿势|随便摆|换个姿势|换一个姿势|摆个|摆一个|全身|整体|重新摆|躺|仰卧|俯卧|侧卧|趴|站起来|归位|恢复待机|还原|重置|复原|回到原样/.test(text)
        // 摄影意图词（2026-11-14 补）：「古典一点的，芭蕾手位」这类
        // **描述整体气质**的请求是「新姿势」，不是「把上一处再调一点」。
        // 缺了它 → 继承上一轮的部位 → 被当成局部修改 → 模型发 reset 被校验拒绝 → 整回合失败。
        ||/古典|优雅|芭蕾|舞姿|舞蹈|气质|风格|氛围|人像|写真|自拍|美姿|姿势|姿态|构图|机位|自然(?:一点|点)?|俏皮|可爱|活泼|放松|安静|自信|害羞/.test(text)
        // 「重心偏一点」「手插袋」这类**整体站姿描述**也是新姿势，不是局部修改：
        // 「插袋」命中 subject() 的 arms 分支 → 判成局部 → 模型发 reset 被校验拒绝 → 整回合失败。
        ||/重心|插袋|插兜|交叉腿|错落|肩胯|歪头|倚靠|倚墙|扶帽|台阶坐|抱膝|盘腿|端杯|遮阳|托腮|撩发|比耶|比心|整理衣领/.test(text)
        // 摄影动作名（2026-11-15 补）：这些是**整身的新姿势**，不是「在某处调一下」。
        // 漏了它们 → subject() 判成 arms（因为名字里有「手」）→ preserveOtherParts=true
        // → 模型被要求「保留其它部位」，于是回「保留刚才已经调整的姿势，后续操作未完成」，
        // 用户要的新姿势根本没摆出来（实测 24 条真实模型测试里多条栽在这）。
        ||/捧杯|捧脸|捧心|比心|比耶|剪刀手|托腮|撑脸|撑下巴|托下巴|遮阳|挡光|拨发|撩发|碰耳|摸耳|扶帽|压帽|扶腰|叉腰|插袋|插兜|回眸|回头|倚墙|倚靠|侧坐|抱膝|盘腿|端杯|喝水|喝咖啡|遮脸|挡脸|比个心|比个耶/.test(text);
      // 「再来一个 / 换一个」= 要一个**新姿势**（整身），不是把上一处再调一点。
      const anotherPose=!explicit&&!answer&&/再来(?:一个|一次|个)?|换一个|换个/.test(text);
      // 「续问」= 接着上一处调（再高一点 / 稍微再转 10 度 / 保持这个姿势）。
      // **只有续问才继承上一题的运动范围**；独立的新指令不继承上一题的部位与左右侧。
      const continuation=/一点|一些|再高|再低|再深|再远|再近|再开|再收|再弯|再转|再抬|再放|再大|再小|更高|更低|更深|更远|更近|更开|更收|更弯|更转|更抬|更放|保持|稍微|继续|同样|然后|还是|也/.test(text);
      const visualCorrection=/检查(?:一下)?(?:现在|当前)的?画面/.test(text)&&/(?:只|仅)(?:修|改)(?:正|动)?(?:一|1)(?:个|处)/.test(text);
      const part=(globalIntent||anotherPose)?'body':explicit||(answer?state.pendingQuestion?.subject:null)||(continuation&&!visualCorrection?state.subject:null);
      const parts=part?[part]:[];
      if(/表情|微笑|眨.*眼|闭.*眼|眼睛.*闭|睁.*眼|张嘴|张开嘴|嘟嘴|笑眯眯|惊讶|生气/.test(text)&&!parts.includes('face'))parts.push('face');
      if(/握拳|手.*(?:放松|展开|张开|比耶|指向)/.test(text)&&!parts.includes('arms'))parts.push('arms');
      if(/歪头|抬头|低头|转头|脖/.test(text)&&!parts.includes('arms'))parts.push('head');
      const scoped=!!part&&part!=='body'&&!/全身|整体|重新摆|换个姿势|换一个姿势|躺|仰卧|俯卧|侧卧|趴|站起来|归位|恢复待机|拍照|写真|摆个|摆一个|换个姿势/.test(text);
      // 左右侧：**以本句点名为准**。本句没点名侧时，只有续问才沿用上一题的侧；
      // 独立的新指令（点名了部位却没说哪一侧）不锁单侧 —— 否则「踮脚尖站立」会被上一题
      // 遗留的「右侧」锁住，模型的双腿方案被判越界（实测第 14/27 题失败）。
      const actingText=explicit==='hands-contact'?targetText.split(/(?:贴|放|搭|摸|碰|抱|靠|离)/)[0]:targetText;
      const hasLeft=/左(?:手|上臂|前臂|臂|大腿|小腿|腿|膝|脚|足|踝|拳|指|肘)/.test(actingText);
      const hasRight=/右(?:手|上臂|前臂|臂|大腿|小腿|腿|膝|脚|足|踝|拳|指|肘)/.test(actingText);
      const hasBoth=/双手|双腿|两手|两腿|双臂|双脚|两脚|双足|双拳|两拳/.test(actingText);
      const followsLast=/刚才|上一次|上一轮|上一张|那只手|这只手/.test(targetText);
      const switchesHand=/换到另一只手|换另一只手|用另一只手/.test(targetText);
      const inherited=state.lastGoal&&state.sides.length===1&&!switchesHand&&!visualCorrection&&(continuation||followsLast);
      const sides=hasBoth||(hasLeft&&hasRight)?['left','right']:hasLeft?['left']:hasRight?['right']:answer&&state.pendingQuestion?state.pendingQuestion.sides:inherited?[...state.sides]:['left','right'];
      const selected=/^(?:(?:选|选择|第)\s*)?(\d{1,2})(?:个)?[。！!\s]*$/.exec(targetText.trim());
      const approves=/^(?:来一个吧|来吧|就这个|就按这个|照这个做|按你说的做)[。！!\s]*$/.test(targetText.trim());
      const optionIndex=selected?Number(selected[1])-1:approves&&state.poseProposal?.length===1?0:-1;
      const acceptedPoseOption=state.poseProposal?.[optionIndex]||null;
      return {acceptedPoseOption,schema:'posa.conversation/1',revision:state.revision,subject:parts.includes('arms')?'arms':part,parts,sides,basePose:state.basePose,pendingQuestion:state.pendingQuestion,lastGoal:state.lastGoal,lastRequestedGoal:state.lastRequestedGoal,lastResult:state.lastResult,lastHandSide:state.lastHandSide,handHeights:state.handHeights,handRevision:handRevision(text,state.lastHandSide),lockedHands:lockedHands(text),preserveOtherParts:scoped,allowContactCoordination:!/(?:膝盖|双腿|腿|髋部).*(?:不动|保持不变|固定)|只(?:动|调|改)手|其余不动/.test(text),originalText:text};
    }
    function finish(context,plan,check,actual,handHeights,body,finalCheck=check){
      state.poseProposal=Array.isArray(plan?.poseOptions)&&!check?.applied?plan.poseOptions.slice()
        :context.acceptedPoseOption&&check?.applied===false?state.poseProposal:null;
      const semantic=plan?.intent==='motion-intent';
      const changed=semantic?check?.applied===true&&check?.result?.reason!=='already-satisfied':plan&&plan.intent!=='chat'&&(plan.reset||plan.presetId||plan.action&&plan.action!=='none'||plan.controls?.length||plan.targets?.length||plan.tasks?.length);
      const failed=check?.applied===false||['constraint-failed','execution-error'].includes(check?.status);
      if(changed||failed)state.lastRequestedGoal={text:context.originalText.slice(0,180),subject:context.subject};
      if(changed&&!failed){
        const goals=semantic?plan.intent_object?.goals:undefined;
        const goalSides=[...new Set([
          ...(goals||[]).map(g=>g.type==='transfer_hand'?opposite(g.side):g.effector?.side||g.side),
          ...(plan.controls||[]).map(c=>c.control?.match(/^(left|right)/)?.[1]),
          ...(plan.targets||[]).map(t=>t.hand),
        ].filter(s=>s==='left'||s==='right'))];
        state.revision++;state.subject=context.subject;state.sides=goalSides.length?goalSides:context.sides;
        const handGoals=(goals||[]).filter(g=>g.effector?.kind==='hand'||['palm','hand_height','gesture','transfer_hand'].includes(g.type)
          ||g.type==='direction_offset'&&['upper-arm','hand','palm'].includes(g.part)
          ||g.type==='joint'&&/^(arm|elbow|wrist|forearm)-/.test(g.jointAxis));
        if(plan.reset||plan.presetId||plan.intent_object?.base?.mode==='new'){
          state.lastHandSide=null;
          state.handHeights=null;
        }else if(handGoals.length||['arms','palms','hands-contact'].includes(context.subject)){
          const handSides=handGoals.length?[...new Set(handGoals.map(g=>g.type==='transfer_hand'?opposite(g.side):g.effector?.side||g.side))]:state.sides;
          state.lastHandSide=handSides.length===1&&['left','right'].includes(handSides[0])?handSides[0]:null;
          state.handHeights=state.lastHandSide&&handHeights?handHeights:null;
        }
        state.lastGoal={text:context.originalText.slice(0,180),subject:context.subject,action:plan.action,goals};
        if(body)committedBody=body;
        state.pendingQuestion=null;
      }
      if(/掌心|手心|手掌/.test(plan?.reply||'')&&/朝上.*朝下|朝下.*朝上/.test(plan.reply)&&/[？?]|还是/.test(plan.reply)){state.subject='palms';state.sides=context.sides;state.pendingQuestion={subject:'palms',sides:context.sides,choices:['up','down']};}
      if(actual){const p=actual.bodyPitch||0,r=actual.bodyRoll||0;state.basePose=Math.abs(r)>60?'side-lying':p< -60?'supine':p>60?'prone':'upright-or-articulated';}
      if(changed||failed||typeof finalCheck?.applied==='boolean'){
        const earlier=finalCheck!==check&&finalCheck?.applied===false?check:null;
        state.lastResult={...receipt(finalCheck,body,earlier),check:finalCheck?.check,reply:(finalCheck?.reply||plan?.reply||'').slice(0,240)};
      }
    }
    return {begin,finish,reset,snapshot:()=>structuredClone(state)};
  }
  function receipt(check,body,committedCheck){
    const result=check?.result;
    const goals=(result?.goals||[]).map((g,i)=>({
      index:i,type:g.type,part:g.part||null,side:g.side||null,targetSide:g.targetSide||null,
      status:g.status,reason:g.reason||null,
      surface:g.type==='contact'?(g.surfaceMeasurement||'not-measured'):null,
    }));
    return {
      status:check?.status||'not-applicable',
      applied:typeof check?.applied==='boolean'?check.applied:(typeof result?.committed==='boolean'?result.committed:null),
      retainedPriorWrite:!!committedCheck,
      retainedStatus:committedCheck?.status||null,
      bodyInstanceId:body?.bodyInstanceId||null,revision:body?.version??null,
      geometryVerified:check?.verification?.verified===true||result?.verification?.verified===true,
      goals,
    };
  }
  window.POSA_CONVERSATION={create,validate,receipt};
})();
