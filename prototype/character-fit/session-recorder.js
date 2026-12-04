(() => {
  const metaKey='posa.feedback.active.v3',preference='posa.test-recording.enabled';
  const build=window.POSA_RELEASE?.buildId||'1.4.1';
  let meta,enabled=window.POSA_BUILD?.beta===true,rows=[],storageError=null,writing=Promise.resolve();
  try{const saved=localStorage.getItem(preference);if(saved!==null)enabled=saved==='true';meta=JSON.parse(localStorage.getItem(metaKey)||'null')}catch{}
  const fresh=()=>({id:crypto.randomUUID(),buildId:build,createdAt:new Date().toISOString(),exportedUntil:0,lastSequence:0});
  if(!meta||meta.buildId!==build)meta=fresh();
  const notify=()=>window.dispatchEvent(new Event('posa-test-records'));
  const persistMeta=()=>{if(window.POSA_LOCAL_DATA?.locked())return;try{localStorage.setItem(metaKey,JSON.stringify(meta));}catch(e){storageError=e.name}notify()};
  const database=new Promise((resolve,reject)=>{const request=indexedDB.open('posa-feedback-v3',1);request.onupgradeneeded=()=>{const store=request.result.createObjectStore('events',{keyPath:'id'});store.createIndex('sessionId','sessionId')};request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});
  const ready=database.then(db=>new Promise((resolve,reject)=>{const request=db.transaction('events').objectStore('events').index('sessionId').getAll(meta.id);request.onsuccess=()=>{const pending=rows;rows=[...request.result,...pending].sort((a,b)=>a.sequence-b.sequence);notify();resolve()};request.onerror=()=>reject(request.error)})).catch(e=>{storageError=e?.name||'storage-unavailable';notify()});
  const redacted = '[API_KEY_REDACTED]';
  const credentialField = /^(?:api[-_]?key|authorization|access[-_]?token|refresh[-_]?token|password|client[-_]?secret)$/i;
  function redact(text,limit){
    return String(text||'')
      .replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]+/gi, 'Bearer '+redacted)
      .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, redacted)
      .slice(0,limit);
  }
  function scrubEvent(event){
    const safe=JSON.parse(JSON.stringify(event,function(key,value){
      if(credentialField.test(key))return redacted;
      if(typeof value!=='string')return value;
      if(/^data:image\//i.test(value)){
        return this===event.evidence&&key==='image'&&value.startsWith('data:image/jpeg;base64,')
          ? value : '[IMAGE_OMITTED]';
      }
      return redact(value);
    }));
    if(safe.conversation&&JSON.stringify(safe.conversation).length>20000){
      safe.conversation={omitted:'size-limit'};
    }
    return safe;
  }
  function snapshot(value){const result={};for(const [bone,rotations]of Object.entries(value||{}).slice(0,150))if(/^(J_Bip_[CLR]_[A-Za-z0-9]+|Root|mixamorig:?[A-Za-z0-9_]+)$/.test(bone)&&Array.isArray(rotations))result[bone]=rotations.slice(0,3).filter(row=>Array.isArray(row)&&Array.isArray(row[0])&&row[0].length===3&&row[0].every(Number.isFinite)&&Number.isFinite(row[1]));return structuredClone(result)}
  function append(event){
    if(!enabled||window.POSA_LOCAL_DATA?.locked())return;
    const safeEvent=scrubEvent(event);
    meta.lastSequence=(meta.lastSequence||0)+1;const row={id:crypto.randomUUID(),sessionId:meta.id,sequence:meta.lastSequence,time:new Date().toISOString(),...safeEvent};rows.push(row);persistMeta();
    writing=writing.then(async()=>{
      await ready;
      const db=await database;
      if(window.POSA_LOCAL_DATA?.locked())return;
      await new Promise((resolve,reject)=>{const tx=db.transaction('events','readwrite');tx.objectStore('events').put(row);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});
    }).catch(e=>{storageError=e?.name||'write-failed';notify()});
  }
  function exportData(current,selected=rows){return {schema:'posa.feedback/1',evidenceVersion:3,appVersion:window.POSA_RELEASE?.version||'1.4.1',buildId:build,session:{...meta},exportedAt:new Date().toISOString(),character:{id:window.POSA_CHARACTER_PROFILE?.id,name:window.POSA_CHARACTER_PROFILE?.displayName||'鱼鱼'},environment:{platform:window.POSA_DEVICE?.native()?'android':'browser',viewport:[innerWidth,innerHeight],pixelRatio:devicePixelRatio,language:navigator.language,libraryCount:window.POSA_STILLS?.poses.length||0},recording:enabled,dropped:0,storageError,eventCount:selected.length,totalSessionEvents:rows.length,currentPose:snapshot(current),currentExpression:window.__POSA_STATIC__?.expression?.(),events:selected.map(scrubEvent)}}
  window.POSA_TEST={ready,enabled:()=>enabled,count:()=>rows.length,
    info:()=>({sessionId:meta.id,createdAt:meta.createdAt,events:rows.length,questions:rows.filter(r=>r.type==='command').length,uniqueQuestions:new Set(rows.filter(r=>r.type==='command').map(r=>r.text)).size,exportedUntil:meta.exportedUntil,error:storageError}),
    setEnabled(value){if(window.POSA_LOCAL_DATA?.locked())return false;try{localStorage.setItem(preference,String(!!value));enabled=!!value;notify();return true}catch{return false}},
    async newSession(){await this.flush();meta=fresh();rows=[];storageError=null;persistMeta();return meta.id},
    async flush(){await ready;await writing;return !storageError},
    command({text,source,success,before,after,reply,modelReply,receipt,expression,conversation,metrics,durationMs,evidence,plan,tools,model}){
      if(!enabled||window.POSA_LOCAL_DATA?.locked())return;
      try {
        append({type:'command',expression,conversation,text:redact(text,600),source:redact(source,30),success:!!success,executionStatus:success?'executed':'error',responseReturned:!!success,bodyOutcome:receipt||null,validationScope:evidence?.check?.check||'execution-only',semanticVerified:['direction-matched','constraint-passed'].includes(evidence?.check?.status),visualVerified:evidence?.check?.visualStatus==='pass'||metrics?.visualVerified===true,semanticStatus:evidence?.check?.status||'unverified',evidence:evidence?{image:evidence.image,camera:evidence.camera,check:evidence.check}:null,plan:plan?{intent:plan.intent,action:plan.action,mode:plan.mode,palmDirection:plan.palmDirection,expressionId:plan.expressionId,targets:plan.targets,reset:plan.reset,presetId:plan.presetId,controls:plan.controls,tasks:plan.tasks,decisions:(plan.task&&plan.task.decisions)||plan.decisions||null}:null,before:snapshot(before),after:snapshot(after),reply:redact(reply,1600),modelReply:modelReply?redact(modelReply,1600):undefined,metrics:metrics?{route:redact(metrics.route,20),effectiveEffort:redact(metrics.effectiveEffort,10),requests:metrics.requests,networkMs:metrics.networkMs,inputTokens:metrics.inputTokens,outputTokens:metrics.outputTokens,visualVerified:metrics.visualVerified===true,vision:metrics.vision?{provided:metrics.vision.provided,files:metrics.vision.files,sha256:metrics.vision.sha256}:undefined}:undefined,tools:(tools||[]).map(t=>({name:redact(t.name,60),status:t.status,summary:redact(t.summary,180),durationMs:t.durationMs,...(t.proposal?{proposal:t.proposal}:{}),...(t.executed?{executed:t.executed}:{}),...(t.outcome?{outcome:t.outcome}:{})})),model:redact(model,80),durationMs:Math.max(0,Math.round(durationMs||0))});
      } catch {
        storageError='invalid-record';
        notify();
      }
    },
    action(action,success,message){if(['png','favorite','replace','rename','delete','create','idle','feedback-export','load-pose','agent-tool'].includes(action))append({type:'action',action,success:!!success,message:redact(message,220)})},
    export:exportData,
    async prepareExport(current){await this.flush();const start=meta.exportedUntil||0;let size=0,end=start;while(end<rows.length&&end-start<100){const bytes=JSON.stringify(rows[end]).length;if(size+bytes>4000000&&end>start)break;size+=bytes;end++}const data=exportData(current,rows.slice(start,end));data.range={start,end,total:rows.length,hasMore:end<rows.length};return data},
    markExported(end,sessionId=meta.id){if(sessionId!==meta.id)return false;meta.exportedUntil=Math.max(meta.exportedUntil,Math.min(rows.length,end));persistMeta();return true},
  };
})();
