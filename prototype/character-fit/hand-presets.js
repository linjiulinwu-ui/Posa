(() => {
  const presets=[
    {id:'relaxed',label:'自然手',curl:[12,18,24,30],thumb:15,spread:4},
    {id:'open',label:'展开',curl:[0,0,0,0],thumb:12,spread:8},
    {id:'fist',label:'握拳',curl:[80,82,84,85],thumb:65,spread:0},
    {id:'peace',label:'比耶',curl:[0,0,80,85],thumb:55,spread:18},
    {id:'point',label:'指向',curl:[0,80,82,85],thumb:55,spread:0},
    // 双手大爱心的「半只手」：食指伸直并拢（它是心形顶部那个尖），
    // 中指/无名指/小指依次张开成扇形 → 合起来是心形的两团圆瓣；
    // 拇指几乎不蜷 —— 蜷起来的拇指只是一根短桩，撑不出心尖。
    //
    // 注意：这里的「拇指对掌 / 掌心朝向」**做不到** ——
    // 标定轴是 rest 姿态下的世界轴，手掌一旦转成掌心朝观众，
    // 用它写角度就会把手指拧到错误的平面里。
    // 所以心形的掌心朝向与拇指摆位由 motion/rig-adapter.js 的
    // heartHandPose/aimThumb 显式求解，这个预设只负责指形（形状一致即可）。
    {id:'heart',label:'大爱心',curl:[0,10,18,26],thumb:20,spread:14,spreadWeights:{Index:0,Middle:0.15,Ring:-0.45,Little:-0.85}},
    // 指尖小爱心（单手）：食指微屈、拇指横过压住指尖，其余三指收拢。
    {id:'finger-heart',label:'指尖小爱心',curl:[26,78,82,85],thumb:72,spread:6,spreadWeights:{Index:0,Middle:0.2,Ring:-0.3,Little:-0.5}},
  ];
  function apply(next,id,side,axes){
    const p=presets.find(p=>p.id===id);if(!p)throw Error('未知手型');
    const code=side==='left'?'L':'R',sign=side==='left'?1:-1,Z=[0,0,1];
    for(const finger of ['Thumb','Index','Middle','Ring','Little'])for(let j=1;j<=3;j++)delete next['J_Bip_'+code+'_'+finger+j];
    ['Index','Middle','Ring','Little'].forEach((finger,i)=>{for(let j=1;j<=3;j++){const name='J_Bip_'+code+'_'+finger+j;next[name]=[[axes.get(name),p.curl[i]===0?0:Math.min([90,105,75][j-1],p.curl[i]*(p.curl[i]>=70?[1.05,1.2,.8]:[.65,.9,.65])[j-1])]];}});
    // 张合权重是**手型的一部分**：大爱心的食指不能外张（它是心形的尖）。
    const ws=p.spreadWeights||{Index:1,Middle:.25,Ring:-.35,Little:-1};
    for(const finger of ['Index','Middle','Ring','Little'])next['J_Bip_'+code+'_'+finger+'1'].push([axes.get(code+'_spread'),p.spread*(ws[finger]||0)]);
    next['J_Bip_'+code+'_Thumb1']=[[axes.get(code+'_opposition'),p.thumb*.65]];
    for(let j=2;j<=3;j++){const name='J_Bip_'+code+'_Thumb'+j;next[name]=[[axes.get(name),p.thumb*.75]];}
    return p;
  }
  window.POSA_HAND_PRESETS={presets,apply};
})();
