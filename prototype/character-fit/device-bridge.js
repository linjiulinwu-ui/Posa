(() => {
  const pending=new Map();
  const native=()=>typeof window.FigureNative?.request==='function';
  const P=globalThis.POSA_AI_PROTOCOL;
  // 流式是**内部测试版**的新能力：正式版仍走一次性请求。
  const INTERNAL=!!(globalThis.POSA_BUILD&&globalThis.POSA_BUILD.edition==='internal');
  // ---- 取消状态：浏览器用 AbortController，原生用请求 id --------------------
  let activeController=null;
  let activeNativeId=null;
  const isAbortError=error=>error&&(error.name==='AbortError'||/已取消|取消|中断/.test(String(error.message||'')));
  function modelError(key, status) {
    const translated = window.POSA_I18N?.t(key);
    const label = translated && translated !== key ? translated : P.modelErrorLabels[key];
    return Object.assign(Error(label.replace('{status}',String(status))), { modelErrorKey: key });
  }
  function serviceError(data, fallback) {
    if (data?.errorCode === 'modelContentBlocked') return P.contentBlockedError();
    const status = data?.upstreamStatus;
    if (Number.isInteger(status) && status >= 300 && status <= 599) {
      return Object.assign(modelError(P.upstreamErrorKey(status),status), { upstreamStatus: status });
    }
    if (data?.errorCode === 'modelTimeout' || data?.errorCode === 'modelConnection') return modelError(data.errorCode);
    return Error(typeof data?.error === 'string' && data.error || fallback);
  }

  window.addEventListener('posa-native-result',event=>{
    const {id,status,data}=event.detail || {};
    const item=pending.get(id);
    if (!item) return;
    pending.delete(id);
    item.detachAbort?.();
    if (activeNativeId===id) activeNativeId=null;
    clearTimeout(item.timer);
    if (status>=200 && status<300) item.resolve(data);
    else item.reject(serviceError(data,'手机操作未完成。'));
  });
  // 原生流式：Java 侧每读到一段 SSE 就派发这个事件，浏览器侧在这里喂给协议层的解析器。
  window.addEventListener('posa-native-chunk',event=>{
    const {id,chunk}=event.detail || {};
    const item=pending.get(id);
    if (!item || typeof item.onChunk!=='function') return;
    try { item.onChunk(String(chunk||'')); } catch (error) { item.onChunkError=error; }
  });

  function call(action,payload,{signal,onChunk}={}) {
    signal?.throwIfAborted();
    return new Promise((resolve,reject)=>{
      const id=crypto.randomUUID();
      const completion=action==='completion'||action==='completionStream';
      const detachAbort=()=>signal?.removeEventListener('abort',abort);
      const cancelRequest=reason=>{
        clearTimeout(timer);
        detachAbort();
        pending.delete(id);
        if(activeNativeId===id)activeNativeId=null;
        try { window.FigureNative.request(id,'cancel','{}'); } catch {}
        reject(reason);
      };
      const abort=()=>cancelRequest(signal.reason);
      const timer=setTimeout(()=>{
        if(completion){
          cancelRequest(modelError('modelTimeout'));
          return;
        }
        detachAbort();
        pending.delete(id);
        reject(Error(action==='savePng'?'保存等待已结束，请检查系统文件选择器。':'手机服务响应超时。'));
      },action==='savePng' || action==='saveFeedback'?120000:P.timeouts.total);
      pending.set(id,{resolve,reject,timer,detachAbort,onChunk,cancelRequest});
      if(completion)activeNativeId=id;
      signal?.addEventListener('abort',abort,{once:true});
      try { window.FigureNative.request(id,action,JSON.stringify(payload || {})); }
      catch(error) {
        clearTimeout(timer);detachAbort();pending.delete(id);
        if(activeNativeId===id)activeNativeId=null;
        reject(error);
      }
    });
  }

  // 用户主动取消：浏览器中断 fetch，原生让 Java 断开连接。
  function cancel(){
    if(activeController){const c=activeController;activeController=null;try{c.abort(new Error('已取消请求。'))}catch{try{c.abort()}catch{}}return true;}
    if(activeNativeId){pending.get(activeNativeId)?.cancelRequest(Error('已取消请求。'));return true;}
    return false;
  }

  async function backend(route,body,{signal}={}) {
    const consent=globalThis.POSA_AI_CONSENT;
    if(route==='/api/status?probe=1'&&!consent.granted('deepseek')) route='/api/status';
    const outbound=['/api/pose','/api/tools/search','/api/tools/fetch','/api/status?probe=1'].includes(route);
    const recipient=route==='/api/status?probe=1'||(route==='/api/pose'&&!native())?'deepseek':undefined;
    const scope=outbound?consent.scope(route,signal,recipient):null;
    try { return await requestBackend(route,body,scope?.signal||signal); }
    finally { scope?.close(); }
  }

  async function requestBackend(route,body,signal) {
    signal?.throwIfAborted();
    if (native()) {
      if (route==='/api/status' || route==='/api/status?probe=1') return call('status',undefined,{signal});
      if (route==='/api/settings') return call('settings',body);
      if (route==='/api/ai-report') return body?call('submitAiReport',body):call('aiReportStatus');
      if (route==='/api/pose') {
        const status=await call('status',undefined,{signal});
        signal?.throwIfAborted();
        globalThis.POSA_AI_CONSENT.check('pose',status.provider);
        const candidates=window.posaPoseCandidates(window.POSA_STILLS,window.posaPoseQuery(body.text,body.history),12,body.retrieval);
        const input={request:body.text,conversation:body.conversation,current:body.current,expression:body.expression,spatial:body.spatial,history:body.history,reference:body.reference,execution:body.execution,editing:body.editing,
          app:window.POSA_AGENT.context(window.POSA_STILLS,status.provider),
          poseCandidates:candidates.map(libraryEntry),attachment:body.attachment};
        const payload=window.POSA_API.request(status.provider,input);
        const result=await call('completion',{provider:status.provider,body:payload.body},{signal});
        signal?.throwIfAborted();
        return window.POSA_API.response(status.provider,result,candidates);
      }
      throw Error('手机接口不存在。');
    }
    const response=await fetch(route,body?{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
      signal,
    }:{signal});
    const data=await response.json();
    if (!response.ok) throw serviceError(data,'服务暂不可用。');
    return data;
  }

  // ---- 模型发现 ------------------------------------------------------------
  // 真实清单来自上游 /models；发现失败时服务端退回兜底清单，source 字段如实标注。
  async function models(provider){
    const fallback={provider:provider||'',models:[],source:'fallback'};
    const consent=globalThis.POSA_AI_CONSENT;
    if(!provider||!consent.granted(provider))return fallback;
    const scope=consent.scope('model-list',undefined,provider);
    try { return await requestModels(provider,scope.signal); }
    catch { return fallback; }
    finally { scope.close(); }
  }
  async function requestModels(provider,signal){
    if(native()){
      try{
        const result=await call('models',{provider},{signal});
        const rows=result&&Array.isArray(result.models)?result.models:[];
        return {provider:provider||'',models:globalThis.POSA_AI_PROTOCOL.normalizeModelList(provider,rows),source:rows.length?'discovered':'fallback'};
      }catch{return {provider:provider||'',models:[],source:'fallback'};}
    }
    try{
      const response=await fetch('/api/models?provider='+encodeURIComponent(provider||''),{signal});
      const data=await response.json();
      return response.ok&&Array.isArray(data.models)
        ? {provider:data.provider||provider||'',models:data.models,source:data.source||'fallback'}
        : {provider:provider||'',models:[],source:'fallback'};
    }catch{return {provider:provider||'',models:[],source:'fallback'};}
  }

  // ---- 流式完成 ------------------------------------------------------------
  // 统一入口：内部把 SSE 事件流还原成「和一次性返回一样的结果」，
  // 因此 agent-runtime 的下游解析逻辑完全不用区分流式与非流式。
  async function complete(provider,body,{onEvent,signal}={}){
    const scope=globalThis.POSA_AI_CONSENT.scope('completion',signal,provider);
    try { return await requestCompletion(provider,body,{onEvent,signal:scope.signal}); }
    finally { scope.close(); }
  }
  async function requestCompletion(provider,body,{onEvent,signal}){
    signal?.throwIfAborted();
    const streaming=body.stream===true;
    if(native()){
      if(!streaming){
        const result=await call('completion',{provider,body},{signal});
        if(P.isContentBlocked(result))throw P.contentBlockedError();
        return result;
      }
      const parser=P.createSseParser();
      const acc=P.createAccumulator(provider);
      let failure=null;
      const feed=chunk=>{
        if(failure)return;
        for(const parsed of parser.push(chunk)){
          const event=P.normalizeEvent(provider,parsed);
          if(!event)continue;
          if(event.type==='content_blocked'){failure=P.contentBlockedError();return;}
          if(event.type==='error'){failure=Error(event.error);return;}
          acc.push(event);
          try{onEvent&&onEvent(event);}catch{}
        }
      };
      const result=await call('completionStream',{provider,body},{onChunk:feed,signal});
      if(failure)throw failure;
      if(result&&result.error)throw Error(result.error);
      for(const parsed of parser.flush()){
        const event=P.normalizeEvent(provider,parsed);
        if(event?.type==='content_blocked')throw P.contentBlockedError();
        if(event?.type==='error')throw Error(event.error);
        if(event){acc.push(event);try{onEvent&&onEvent(event)}catch{}}
      }
      return P.toProviderShape(provider,acc.result());
    }
    const controller=new AbortController();
    activeController=controller;
    const forwardAbort=()=>controller.abort(signal.reason);
    signal?.addEventListener('abort',forwardAbort,{once:true});
    const totalTimer=setTimeout(()=>controller.abort(modelError('modelTimeout')),P.timeouts.total);
    let idleTimer=null;
    let abortReason='';
    const armIdle=()=>{
      clearTimeout(idleTimer);
      idleTimer=setTimeout(()=>{abortReason='流式空闲超时（'+Math.round(P.timeouts.streamIdle/1000)+' 秒没有新内容）。';controller.abort();},P.timeouts.streamIdle);
    };
    try{
      const response=await fetch('/api/completion',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({provider,body}),signal:controller.signal});
      if(!response.ok){
        const data=await response.json().catch(()=>null);
        controller.signal.throwIfAborted();
        throw serviceError(data,'服务暂不可用。');
      }
      if(!streaming||!response.body){
        const data=await response.json();
        if(P.isContentBlocked(data))throw P.contentBlockedError();
        return data;
      }
      const reader=response.body.getReader();
      const decoder=new TextDecoder();
      const parser=P.createSseParser();
      const acc=P.createAccumulator(provider);
      for(;;){
        const chunk=await reader.read();
        if(chunk.done)break;
        armIdle();
        const text=decoder.decode(chunk.value,{stream:true});
        for(const parsed of parser.push(text)){
          const event=P.normalizeEvent(provider,parsed);
          if(!event)continue;
          if(event.type==='content_blocked')throw P.contentBlockedError();
          if(event.type==='error')throw Error(event.error);
          acc.push(event);
          try{onEvent&&onEvent(event);}catch{}
        }
      }
      for(const parsed of parser.flush()){
        const event=P.normalizeEvent(provider,parsed);
        if(!event)continue;
        if(event.type==='content_blocked')throw P.contentBlockedError();
        if(event.type==='error')throw Error(event.error);
        acc.push(event);
        try{onEvent&&onEvent(event);}catch{}
      }
      return P.toProviderShape(provider,acc.result());
    }catch(error){
      // 取消与超时必须区分开：取消是用户主动的，超时是系统停的，文案不能混。
      signal?.throwIfAborted();
      if(error?.modelErrorKey==='modelContentBlocked')controller.abort();
      if(error&&error.name==='AbortError')throw Error(abortReason||'请求已取消。');
      if(error instanceof TypeError || error instanceof SyntaxError)throw modelError('modelConnection');
      throw error;
    }finally{
      clearTimeout(totalTimer);clearTimeout(idleTimer);
      signal?.removeEventListener('abort',forwardAbort);
      if(activeController===controller)activeController=null;
    }
  }

  // 库姿势进提示词/结果集的形态。
  //
  // 库的 controls 有两种来源，精度完全不同：
  //   authored           —— 作者手写（那 200 个没有 rig 的旧姿势）。
  //                        实测与 App 从活骨骼读回的值**逐值相等**。
  //   derived-euler-approx —— 从 rig 的 Euler 分量反解（其余 5750 个）。
  //                        Euler 分量与 App 用的「世界轴投影」是**两套口径**，
  //                        实测肘部可差 100°（库 31° vs 实际 89°）。
  // 所以必须标清楚 —— 让 agent 把近似值当真实关节角报给用户，就是在说谎。
  function libraryEntry(pose) {
    const authored = !pose.rig;
    return {
      id:pose.id, label:pose.label, tags:pose.tags, clip:pose.clip, category:pose.category,
      curation:pose.curation,
      controls:pose.controls || {},
      controlsPrecision:authored ? 'authored' : 'derived-euler-approx',
      controlsNote:authored
        ? 'controls 为作者手写，精确值。'
        : 'controls 由 rig 的 Euler 分量反解，只是近似索引（与 App 实际读回可能差几十度）。要精确角度请先应用该姿势，再用 inspect_pose 读回。',
    };
  }

  async function savePng(dataUrl,name) {
    if (!dataUrl.startsWith('data:image/png;base64,')) throw Error('没有生成有效的 PNG。');
    if (native()) {
      const result=await call('savePng',{dataUrl,name});
      return result.location==='gallery'?'已保存到手机相册 · Pictures/Posa':'图片已保存到所选位置。';
    }
    const bytes=Uint8Array.from(atob(dataUrl.split(',')[1]),char=>char.charCodeAt(0));
    const file=new File([bytes],name,{type:'image/png'});
    // Safari exposes a system share sheet for saving to Photos or Files.
    const ios=/iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1);
    if (ios && navigator.canShare?.({files:[file]})) {
      try { await navigator.share({files:[file],title:'Posa 姿势'}); }
      catch(error) { if (error.name==='AbortError') return '已取消保存。'; throw error; }
      return '已交给系统，请在分享面板选择保存图片。';
    }
    return downloadFile(file,'PNG');
  }
  function downloadFile(file,label) {
    const url=URL.createObjectURL(file);
    const link=document.createElement('a');
    link.href=url;
    link.download=file.name;
    document.body.append(link);
    try { link.click(); }
    finally { link.remove(); setTimeout(()=>URL.revokeObjectURL(url),60000); }
    return label+' 已开始下载，请在下载记录中查看。';
  }
  async function saveFeedback(data,name) {
    const text=JSON.stringify(data,null,2);
    if (native()) {
      await call('saveFeedback',{text,name});
      return '测试数据已保存到所选位置。';
    }
    return downloadFile(new File([text],name,{type:'application/json'}),'测试数据');
  }
  async function inspectSoftware(){
    if(native())return call('inspectRuntime');
    return backend('/api/runtime');
  }
  // 摄影美姿条目 → 给模型看的投影。
  // 必须带上「为什么相关 / 满足什么 / 还要调什么 / 当前身体适不适配 / 什么还不确定」，
  // 否则模型只能凭名字猜（上一轮 810 条 photo 只有 15 种 label 的问题）。
  function photoEntry(pose) {
    if (pose && pose.legacy) return pose;
    return {
      id: pose.id,
      label: pose.label,
      kind: pose.kind,
      name: pose.name,
      scene: pose.scene,
      emotion: pose.emotion,
      posture: pose.posture,
      recipeKind: pose.recipeKind,
      recipe: pose.recipe,
      controlsPrecision: pose.controlsPrecision,
      props: pose.props,
      cameraSuggestion: pose.cameraSuggestion,
      cameraAppliedByDefault: false,
      variants: pose.variants,
      relevance: pose.relevance,
    };
  }

  async function agent(body,execute,options={}){
    const {signal,attachment}=options;
    const status=await backend('/api/status',undefined,{signal});
    signal?.throwIfAborted();
    const provider=status.provider||'deepseek';
    const options2=window.POSA_AGENT_RUNTIME.settings();
    const selectedModel=options2.provider===provider?options2.model:globalThis.POSA_AI_PROTOCOL.providerOf(provider).defaultModel;
    // 候选来源：**摄影美姿库**（语义库）。
    // 旧抽帧库只作兜底 —— 摄影库没命中才回退，避免丢能力。
    const retrieval=window.POSA_PHOTO_RETRIEVAL;
    let candidates=[],retrievalMeta=null;
    const routing=window.POSA_AGENT_RUNTIME.route({request:body.text,conversation:body.conversation});
    const lookup=!routing.readOnly&&!routing.cameraEdit&&
      /姿势|姿态|场景|氛围|风格|优雅|自然|俏皮|可爱|放松|自信|街拍|写真|摄影|拍照|再来|换一个|不一样|那种|这种|咖啡|橱窗|海边|街头|旅行/.test(body.text);
    if(lookup&&retrieval&&typeof retrieval.retrieve==='function'){
      const hit=retrieval.retrieve(body.text,{
        currentRig:window.POSA_CURRENT_RIG||'makehuman',
        requireCompatible:true,
        seenIds:new Set((body.retrieval&&body.retrieval.seenIds)||[]),
        seenClips:new Set((body.retrieval&&body.retrieval.seenClips)||[]),
        seenFamilies:new Set((body.retrieval&&body.retrieval.seenFamilies)||[]),
        turn:(body.retrieval&&body.retrieval.turn)||0,
      },body.history,6);
      if(hit){
        candidates=hit.results;
        retrievalMeta={
          query:(hit.query&&hit.query.text)||body.text,
          matchedClauses:(hit.query&&hit.query.matchedClauses)||[],
          constraints:{keep:(hit.query&&hit.query.keep)||[],avoid:(hit.query&&hit.query.avoid)||[]},
          empty:!!hit.empty,reasonKind:hit.reasonKind||null,emptyReason:hit.emptyReason||'',
          totalCandidates:hit.totalCandidates||0,rejectedCount:hit.rejectedCount||0,
          fallbackUsed:!!hit.fallbackUsed,
        };
      }
    } else if(lookup&&window.posaPoseCandidates&&window.POSA_STILLS){
      // **只有检索器没装载**才回退旧抽帧库。
      // 检索器如实返回空（库里没有这个参考）时**不许**回退：
      // 回退等于拿无关姿势硬凑，模型会以为那就是匹配结果。
      const legacy=window.posaPoseCandidates(window.POSA_STILLS,window.posaPoseQuery(body.text,body.history),6,body.retrieval);
      candidates=legacy.map(p=>({id:p.id,label:p.label,kind:'legacy-fallback',relevance:{total:0,reasons:[{k:'fallback',v:0,why:'摄影检索器没装载，回退到旧抽帧库'}],satisfied:[],needsAdjustment:[],unknowns:['这是动作抽帧条目，摄影用途未确认'],bodyFit:{status:'unknown',rig:window.POSA_CURRENT_RIG||'makehuman',verifiedOn:[]}},legacy:true}));
      retrievalMeta={query:body.text,matchedClauses:[],empty:false,reasonKind:'legacy-fallback',totalCandidates:candidates.length,rejectedCount:0};
    }
    const current=window.POSA_CURRENT_CHARACTER;
    const state=window.POSA_MOTION_APP?.state();
    const app={model:selectedModel,character:current?.displayName,characterId:current?.id,characterRig:current?.rig,
      characterAssetVersion:current?.assetVersion,state:{stateVersion:state?.version??0,mode:state?.mode,
        neutralReset:state?.mode==='photo'&&state.committedRequestId===null}};
    const {text,...context}=body;
    const input={...context,request:text,app,poseCandidates:candidates.map(photoEntry),retrievalMeta};
    if(attachment){
      options.onPhase?.({phase:'observing',text:''});
      try {
        const analyzer=await import(new URL('studio/reference-analysis.mjs',location.href).href);
        input.referenceEvidence=await analyzer.analyzeReference(attachment,signal);
      } catch(error) {
        signal?.throwIfAborted();
        input.referenceEvidence={status:'local-analysis-unavailable'};
      }
    }
    // 流式开关：模型支持流式时走 SSE，把思考/工具过程实时抛给 UI；
    // 上游不支持或流式失败时降级为一次性请求，功能不丢。
    const send=async(request,sinkOptions)=>{
      const sink=sinkOptions&&sinkOptions.onEvent;
      const streaming=INTERNAL&&window.POSA_AGENT_RUNTIME.streaming!==false&&request.stream===true;
      try{
        const wire={...request,stream:streaming};
        if(!streaming)delete wire.stream_options;
        return await complete(provider,wire,{onEvent:sink,signal});
      }catch(error){
        if(streaming&&!error.modelErrorKey&&!isAbortError(error)&&!/已取消|超过总时长|空闲超时/.test(String(error.message||''))){
          try{
            const {stream_options,...wire}=request;
            return await complete(provider,{...wire,stream:false},{onEvent:sink,signal});
          }
          catch(second){throw second;}
        }
        throw error;
      }
    };
    // 阶段事件出口：**onEvent 与 onPhase 都认**。
    // 以前只认 onEvent，而界面传的是 onPhase → 运行时 emit 的「思考中 / 调用工具 / 收尾」
    // 全被丢掉，状态行（思考行与主体存在感条）都拿不到任何真实事件。
    const onEvent=options.onEvent||options.onPhase;
    const executeWithPhoto=async(name,args,guard)=>{
      if(name!=='analyze_photo')return execute(name,args,guard);
      signal?.throwIfAborted();
      if(!['reference','current'].includes(args.source))throw Error('请指定参考照片或当前身体画面。');
      if(!['pose','hands','face','silhouette','scene','similarity'].includes(args.feature))throw Error('没有这个图像分析工具。');
      const needsReference=args.source==='reference'||args.feature==='similarity';
      const needsCurrent=args.source==='current'||args.feature==='similarity';
      if(needsReference&&!attachment)return {status:'unavailable',reason:'no-reference-photo',message:'本轮没有附带参考照片。'};
      const capture=needsCurrent?await execute('capture_views',{views:['current'],force:true}):null;
      if(needsCurrent&&(!capture?.images?.[0]?.dataUrl||!capture.version?.fingerprint)){
        return {status:'unavailable',reason:'no-current-render'};
      }
      options.onPhase?.({phase:'observing',text:''});
      const analyzer=await import(new URL('studio/photo-analysis.mjs',location.href).href);
      const urls=args.feature==='similarity'?[attachment,capture.images[0].dataUrl]:
        [args.source==='reference'?attachment:capture.images[0].dataUrl];
      const result=await analyzer.analyzePhoto(args.feature,urls,signal,args.region);
      signal?.throwIfAborted();
      if(capture&&capture.version.fingerprint!==window.POSA_MIRROR?.version()?.fingerprint){
        return {status:'state-stale',reason:'body-or-view-changed',message:'分析期间身体或画面变化，请重新检查。'};
      }
      return {...result,source:args.source,localAnalysis:true,imagesProvided:false,
        ...(capture?{captureVersion:capture.version,capturedAt:capture.capturedAt,
          capturedFrameOnly:!!capture.version.idle}:{}),posePreserved:true};
    };
    return window.POSA_AGENT_RUNTIME.run({...input,attachment},{provider,model:selectedModel,execute:executeWithPhoto,complete:send,onEvent,applyPlan:options.applyPlan});
  }
  async function clearAgentFiles({resetPermission=false}={}){
    const result=await call('clearAgentFiles',{resetPermission});
    if(result?.ok!==true||(resetPermission&&result.permissionReset!==true))throw Error('Agent data not cleared');
  }
  window.POSA_DEVICE={native,backend,savePng,saveFeedback,agent,inspectSoftware,models,complete,cancel,clearAgentFiles};
})();
