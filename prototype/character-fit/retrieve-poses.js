globalThis.posaPoseQuery=function(text,history=[]) {
  if(/^(?:再来(?:一个)?|下(?:来|一)个|换一个|挑一个|不重复.*再.*|[12])\s*[！!。？?]*$/.test(text.trim())) {
    const prior=[...history].reverse().find(row=>/优雅|淑女|美姿|拍照|站姿|坐姿|拳击|搞笑|舞|跪|躺|卧/.test(row.user));
    return (prior?.user || '摄影美姿')+' '+text;
  }
  return text;
};
globalThis.posaPoseCandidates=function(library,text,limit=12,options={}) {
  const request=String(text).toLowerCase(),direct=request.match(/\bp\d{3,6}\b/i)?.[0];
  const standing=/优雅|淑女|站姿|站立|安静/.test(request),boxing=/拳击|护脸|防守架势/.test(request);
  const seated=/坐姿|坐着|坐下/.test(request),kneel=/跪/.test(request),lying=/躺|平躺|卧/.test(request);
  const photo=standing||(!boxing&&!seated&&!kneel&&!lying&&!/舞|运动|攻击|跳|空翻/.test(request));
  const seen=new Set(options.seenIds||[]),clips=new Set(options.seenClips||[]),turn=Number(options.turn)||0;
  const hash=s=>{let h=2166136261;for(const c of s)h=Math.imul(h^c.charCodeAt(0),16777619);return (h>>>0)/4294967296;};
  const filtered=library.poses.filter(p=>{
    if(p.curation?.status==='quarantined')return false;
    if(direct)return Number(p.id.slice(1))===Number(direct.slice(1));
    if(seen.has(p.id))return false;
    if(boxing)return /fighting-idle|boxing|defend|fighting-left-jab|fighting-right-jab/.test(p.clip.toLowerCase());
    if(kneel)return /kneel/.test(p.clip.toLowerCase());
    if(lying)return /(?:^|[ _-])(?:prostrate|lay|lying|pushups?)(?:$|[ _-])/.test(p.clip.toLowerCase());
    if(seated)return p.category==='seated';
    if(photo)return p.category==='photo'&&(!p.curation||(p.curation.standingCandidate&&p.curation.relaxedArmsCandidate&&!p.curation.requirements.length));
    return true;
  });
  const score=p=>(p.rig?.length?1:0)+p.tags.reduce((s,t)=>s+(request.includes(t)?2+t.length:0),0)+(photo?Math.max(0,22-(p.curation?.torsoTilt||0))*.1+(p.sourceId==='makehuman'?5:0):0)+(boxing&&/fighting-idle|boxing/.test(p.clip.toLowerCase())?20:0)-(clips.has(p.clip)?100:0)+hash(p.id+':'+turn)*2;
  const counts=new Set();
  return filtered.sort((a,b)=>score(b)-score(a)).filter(p=>{if(counts.has(p.clip))return false;counts.add(p.clip);return true;}).slice(0,limit);
};
