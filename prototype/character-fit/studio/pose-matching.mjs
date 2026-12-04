export const LINKS=[[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],[23,25],[25,27],[24,26],[26,28],[27,31],[28,32]];
export function assess(landmarks){
 if(!Array.isArray(landmarks)||landmarks.length!==33)throw Error('需要 33 个姿态关键点');
 for(const p of landmarks)if(!p||![p.x,p.y].every(Number.isFinite)||Math.abs(p.x)>3||Math.abs(p.y)>3)throw Error('关键点坐标无效');
 const usable=LINKS.filter(([a,b])=>Math.min(landmarks[a].visibility??0,landmarks[b].visibility??0)>=.5);
 return {usableLinks:usable.length,ready:usable.length>=7,requiresReview:true,depth:'estimated-not-observed'};
}
export function rankPoses(index,landmarks,{limit=8,standingOnly=false,aspect=1}={}){
 const quality=assess(landmarks);if(!quality.ready)return [];
 const links=LINKS.filter(([a,b])=>Math.min(landmarks[a].visibility??0,landmarks[b].visibility??0)>=.5);
 const targets=links.map(([a,b])=>{const dx=(landmarks[b].x-landmarks[a].x)*aspect,dy=landmarks[b].y-landmarks[a].y,len=Math.hypot(dx,dy);return {dx:dx/(len||1),dy:dy/(len||1),weight:Math.min(landmarks[a].visibility,landmarks[b].visibility)};});
 const origin={x:(landmarks[23].x+landmarks[24].x)*aspect/2,y:(landmarks[23].y+landmarks[24].y)/2};
 const torso=Math.hypot((landmarks[11].x+landmarks[12].x)*aspect/2-origin.x,(landmarks[11].y+landmarks[12].y)/2-origin.y);
 if(torso<.025)return [];
 const ids=new Map(index.indices.map((v,i)=>[v,i]));const views=[0,Math.PI/4,-Math.PI/4,Math.PI/2,-Math.PI/2,Math.PI];
 const result=[];
 for(const row of index.rows){
  if(!row.eligible||standingOnly&&!row.standing)continue;
  if(!row._points){const raw=Uint8Array.from(atob(row.points),c=>c.charCodeAt(0));row._points=new Float32Array(raw.buffer);}
  const p=row._points;let best=Infinity,az=0;
  for(const view of views){const c=Math.cos(view),s=Math.sin(view);let score=0,weight=0;
   const shoulderA=ids.get(11)*3,shoulderB=ids.get(12)*3;
   const torsoSize=Math.hypot(((p[shoulderA]+p[shoulderB])*c-(p[shoulderA+2]+p[shoulderB+2])*s)/2,(p[shoulderA+1]+p[shoulderB+1])/2);
   if(torsoSize<.07)continue;
   for(let i=0;i<links.length;i++){const a=ids.get(links[i][0])*3,b=ids.get(links[i][1])*3,dx=(p[b]-p[a])*c-(p[b+2]-p[a+2])*s,dy=-(p[b+1]-p[a+1]),len=Math.hypot(dx,dy);if(len<1e-6)continue;score+=(1-(dx*targets[i].dx+dy*targets[i].dy)/len)*targets[i].weight;weight+=targets[i].weight;}
   let positions=0,positionWeight=0;
   for(const id of index.indices){const landmark=landmarks[id];if((landmark.visibility??0)<.5)continue;const i=ids.get(id)*3,x=(p[i]*c-p[i+2]*s)/torsoSize,y=-p[i+1]/torsoSize,tx=(landmark.x*aspect-origin.x)/torso,ty=(landmark.y-origin.y)/torso;
    positions+=Math.min(4,(x-tx)**2+(y-ty)**2)*landmark.visibility;positionWeight+=landmark.visibility;
   }
   const error=(weight&&positionWeight) ? .6*score/weight+.4*positions/positionWeight : Infinity;if(error<best){best=error;az=view;}
  }
  if(Number.isFinite(best))result.push({id:row.id,projectionError:best,viewAz:az,requiresReview:true});
 }
 return result.sort((a,b)=>a.projectionError-b.projectionError).slice(0,limit);
}
export function hashDistance(a,b){if(!/^[0-9a-f]{16}$/.test(a)||!/^[0-9a-f]{16}$/.test(b))return Infinity;let value=BigInt('0x'+a)^BigInt('0x'+b),count=0;while(value){value&=value-1n;count++;}return count;}
export function perceptualHash(canvas){const small=document.createElement('canvas');small.width=8;small.height=8;const ctx=small.getContext('2d');ctx.drawImage(canvas,0,0,8,8);const data=ctx.getImageData(0,0,8,8).data;const values=Array.from({length:64},(_,i)=>data[i*4]*.299+data[i*4+1]*.587+data[i*4+2]*.114),mean=values.reduce((a,b)=>a+b,0)/64;let bits=0n;for(const v of values)bits=(bits<<1n)|(v>=mean?1n:0n);return bits.toString(16).padStart(16,'0');}
export function exportable(record){return record.review?.status==='approved'&&record.source?.distribution==='permitted'&&record.pose&&record.review?.frontChecked&&record.review?.sideChecked;}
