// png-squeeze-01 entry. Lossless PNG optimizer: colour-type reduction, palette,
// per-row adaptive filters and an optimal-parsing DEFLATE encoder. Node 22, stdlib only.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

// -------------------------- DEFLATE --------------------------
const LB=[3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const LE=[0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DB=[1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const DE=[0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
const LEN_CODE=new Uint8Array(259);
for(let c=0;c<29;c++){const lo=LB[c],hi=c===28?258:Math.min(258,LB[c+1]-1);for(let l=lo;l<=hi;l++)LEN_CODE[l]=c;}
const DIST_CODE=new Uint16Array(32769);
for(let c=0;c<30;c++){const lo=DB[c],hi=c===29?32768:Math.min(32768,DB[c+1]-1);for(let d=lo;d<=hi;d++)DIST_CODE[d]=c;}
const CLORDER=[16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

class Bits {
  constructor(n){this.b=new Uint8Array(Math.max(64,n));this.p=0;this.acc=0;this.nb=0;}
  w(v,n){this.acc|=(v&((1<<n)-1))<<this.nb;this.nb+=n;while(this.nb>=8){if(this.p>=this.b.length){const t=new Uint8Array(this.b.length*2);t.set(this.b);this.b=t;}this.b[this.p++]=this.acc&255;this.acc>>>=8;this.nb-=8;}}
  flush(){if(this.nb>0){if(this.p>=this.b.length){const t=new Uint8Array(this.b.length*2);t.set(this.b);this.b=t;}this.b[this.p++]=this.acc&255;this.acc=0;this.nb=0;}}
  out(){this.flush();return this.b.subarray(0,this.p);}
}

function huffLengths(freqs,maxLen){
  const n=freqs.length,lengths=new Uint8Array(n),syms=[];
  for(let i=0;i<n;i++)if(freqs[i]>0)syms.push(i);
  const m=syms.length;
  if(m===0)return lengths;
  if(m===1){lengths[syms[0]]=1;return lengths;}
  syms.sort((a,b)=>freqs[a]-freqs[b]||a-b);
  const leaves=syms.map(s=>({w:freqs[s],s,l:null,r:null}));
  let list=leaves.slice();
  for(let lvl=1;lvl<maxLen;lvl++){
    const packs=[];
    for(let i=0;i+1<list.length;i+=2) packs.push({w:list[i].w+list[i+1].w,s:-1,l:list[i],r:list[i+1]});
    const merged=new Array(leaves.length+packs.length);
    let a=0,b=0,k=0;
    while(a<leaves.length&&b<packs.length) merged[k++]=leaves[a].w<=packs[b].w?leaves[a++]:packs[b++];
    while(a<leaves.length)merged[k++]=leaves[a++];
    while(b<packs.length)merged[k++]=packs[b++];
    list=merged;
  }
  const need=2*m-2,stack=[];
  for(let i=0;i<need&&i<list.length;i++)stack.push(list[i]);
  while(stack.length){const it=stack.pop();if(it.s>=0)lengths[it.s]++;else{stack.push(it.l,it.r);}}
  return lengths;
}

function canonical(lengths){
  const n=lengths.length,codes=new Uint16Array(n);
  let maxLen=0;for(let i=0;i<n;i++)if(lengths[i]>maxLen)maxLen=lengths[i];
  if(maxLen===0)return codes;
  const blCount=new Uint16Array(maxLen+1);
  for(let i=0;i<n;i++)if(lengths[i])blCount[lengths[i]]++;
  const nextCode=new Uint32Array(maxLen+2);
  let code=0;
  for(let b=1;b<=maxLen;b++){code=(code+(blCount[b-1]||0))<<1;nextCode[b]=code;}
  for(let i=0;i<n;i++){const l=lengths[i];if(!l)continue;let c=nextCode[l]++,r=0;for(let k=0;k<l;k++){r=(r<<1)|(c&1);c>>>=1;}codes[i]=r;}
  return codes;
}

function rleLengths(seq){
  const out=[];
  for(let i=0;i<seq.length;){
    const v=seq[i];let run=1;
    while(i+run<seq.length&&seq[i+run]===v)run++;
    if(v===0){let r=run;while(r>=11){const k=Math.min(138,r);out.push([18,k-11]);r-=k;}
      if(r>=3){out.push([17,r-3]);r=0;}while(r>0){out.push([0,0]);r--;}}
    else{out.push([v,0]);let r=run-1;while(r>=3){const k=Math.min(6,r);out.push([16,k-3]);r-=k;}
      while(r>0){out.push([v,0]);r--;}}
    i+=run;
  }
  return out;
}

function headerOf(toks,from,to){
  const lf=new Float64Array(286),df=new Float64Array(30);
  for(let t=from;t<to;t++){
    if(toks.type[t]===0)lf[toks.val[t]]++;
    else{lf[257+LEN_CODE[toks.val[t]]]++;df[DIST_CODE[toks.dist[t]]]++;}
  }
  lf[256]=1;
  if(df.every(v=>v===0))df[0]=1;
  const ll=huffLengths(lf,15),dl=huffLengths(df,15);
  const lc=canonical(ll),dc=canonical(dl);
  let hlit=286;while(hlit>257&&ll[hlit-1]===0)hlit--;
  let hdist=30;while(hdist>1&&dl[hdist-1]===0)hdist--;
  const seq=[];
  for(let i=0;i<hlit;i++)seq.push(ll[i]);
  for(let i=0;i<hdist;i++)seq.push(dl[i]);
  const rle=rleLengths(seq);
  const cf=new Float64Array(19);
  for(const [s] of rle)cf[s]++;
  const cl=huffLengths(cf,7),cc=canonical(cl);
  let hclen=19;while(hclen>4&&cl[CLORDER[hclen-1]]===0)hclen--;
  return {ll,dl,lc,dc,hlit,hdist,rle,cl,cc,hclen,lf,df};
}

function writeBlock(bw,toks,from,to,final){
  const h=headerOf(toks,from,to);
  bw.w(final?1:0,1);bw.w(2,2);
  bw.w(h.hlit-257,5);bw.w(h.hdist-1,5);bw.w(h.hclen-4,4);
  for(let i=0;i<h.hclen;i++)bw.w(h.cl[CLORDER[i]],3);
  for(const [s,ex] of h.rle){bw.w(h.cc[s],h.cl[s]);if(s===16)bw.w(ex,2);else if(s===17)bw.w(ex,3);else if(s===18)bw.w(ex,7);}
  for(let t=from;t<to;t++){
    const ty=toks.type[t];
    if(ty===0)bw.w(h.lc[toks.val[t]],h.ll[toks.val[t]]);
    else{
      const len=toks.val[t],dist=toks.dist[t];
      const lcode=LEN_CODE[len];
      bw.w(h.lc[257+lcode],h.ll[257+lcode]);
      if(LE[lcode])bw.w(len-LB[lcode],LE[lcode]);
      const dcode=DIST_CODE[dist];
      bw.w(h.dc[dcode],h.dl[dcode]);
      if(DE[dcode])bw.w(dist-DB[dcode],DE[dcode]);
    }
  }
  bw.w(h.lc[256],h.ll[256]);
}

function deflateRaw(data,opts={}){
  const n=data.length;
  if(n===0){const b=new Bits(16);b.w(1,1);b.w(0,2);b.w(0,7);return b.out();}
  const K=opts.K??8,iters=opts.iters??3,maxChain=opts.maxChain??128,blockBytes=opts.blockBytes??(1<<18),capLen=opts.capLen??258;
  const head=new Int32Array(1<<16).fill(-1);
  const prev=new Int32Array(n).fill(-1);
  const rLen=new Uint16Array(n*K),rDist=new Uint16Array(n*K),rCnt=new Uint8Array(n);
  const maxL=n<258?n:258;
  for(let i=0;i+2<n;i++){
    const hv=Math.imul((data[i]<<16)|(data[i+1]<<8)|data[i+2],0x9E3779B1)>>>16;
    let cand=head[hv],best=2,cnt=0,chain=maxChain;
    const lim=Math.min(maxL,n-i);
    while(cand>=0&&chain-->0){
      const d=i-cand;
      if(d>32768)break;
      if(data[cand+best]===data[i+best]){
        let l=0;
        while(l<lim&&data[cand+l]===data[i+l])l++;
        if(l>best){best=l;rLen[i*K+cnt]=l;rDist[i*K+cnt]=d;cnt++;if(l>=lim||cnt>=K)break;}
      }
      cand=prev[cand];
    }
    rCnt[i]=cnt;prev[i]=head[hv];head[hv]=i;
  }
  const litCost=new Float64Array(286).fill(8),distCost=new Float64Array(30).fill(6);
  const lenCost=new Float64Array(259),distBase=new Float64Array(32769);
  const toks={type:new Uint8Array(n),val:new Uint16Array(n),dist:new Uint16Array(n),n:0};
  const cost=new Float64Array(n+1),plen=new Uint16Array(n+1),pdist=new Uint16Array(n+1);
  const blend=opts.blend??0;
  for(let it=0;it<iters;it++){
    for(let l=3;l<=258;l++){const c=LEN_CODE[l];lenCost[l]=litCost[257+c]+LE[c];}
    for(let d=1;d<=32768;d++){const c=DIST_CODE[d];distBase[d]=distCost[c]+DE[c];}
    cost.fill(Infinity);cost[0]=0;plen.fill(0);pdist.fill(0);
    for(let i=0;i<n;i++){
      const c=cost[i];
      if(c===Infinity)continue;
      const lit=c+litCost[data[i]];
      if(lit<cost[i+1]){cost[i+1]=lit;plen[i+1]=0;pdist[i+1]=0;}
      const cnt=rCnt[i];
      if(cnt){
        let prevLen=2;const lim=Math.min(capLen,n-i);
        for(let k=0;k<cnt;k++){
          const L=rLen[i*K+k],D=rDist[i*K+k];
          if(L<=prevLen)continue;
          const base=c+distBase[D],top=L>capLen?capLen:L;
          for(let l=prevLen+1;l<=top;l++){
            const t=base+lenCost[l];
            if(t<cost[i+l]){cost[i+l]=t;plen[i+l]=l;pdist[i+l]=D;}
          }
          prevLen=L;if(L>=lim)break;
        }
      }
    }
    let p=n,tc=0;
    while(p>0){const l=plen[p];if(l===0){toks.type[tc]=0;toks.val[tc]=data[p-1];toks.dist[tc]=0;p--;}
      else{toks.type[tc]=1;toks.val[tc]=l;toks.dist[tc]=pdist[p];p-=l;}tc++;}
    for(let a=0,b=tc-1;a<b;a++,b--){let t=toks.type[a];toks.type[a]=toks.type[b];toks.type[b]=t;
      t=toks.val[a];toks.val[a]=toks.val[b];toks.val[b]=t;
      t=toks.dist[a];toks.dist[a]=toks.dist[b];toks.dist[b]=t;}
    toks.n=tc;
    const lf=new Float64Array(286),df=new Float64Array(30);
    for(let t=0;t<tc;t++){if(toks.type[t]===0)lf[toks.val[t]]++;else{lf[257+LEN_CODE[toks.val[t]]]++;df[DIST_CODE[toks.dist[t]]]++;}}
    lf[256]=1;
    const ll=huffLengths(lf,15),dl=huffLengths(df,15);
    for(let s=0;s<286;s++){const nv=ll[s]>0?ll[s]:15;litCost[s]=blend>0?litCost[s]*(1-blend)+nv*blend:nv;}
    for(let s=0;s<30;s++){const nv=dl[s]>0?dl[s]:15;distCost[s]=blend>0?distCost[s]*(1-blend)+nv*blend:nv;}
  }
  const bounds=[0];let acc=0;
  for(let t=0;t<toks.n;t++){acc+=toks.type[t]===0?1:toks.val[t];if(acc>=blockBytes&&t+1<toks.n){bounds.push(t+1);acc=0;}}
  bounds.push(toks.n);
  const bw=new Bits(Math.max(1024,n>>1));
  for(let b=0;b+1<bounds.length;b++)writeBlock(bw,toks,bounds[b],bounds[b+1],b+2===bounds.length);
  return bw.out();
}

function adler32(b){let a=1,c=0;for(let i=0;i<b.length;){const e=Math.min(b.length,i+5552);for(;i<e;i++){a+=b[i];c+=a;}a%=65521;c%=65521;}return ((c<<16)|a)>>>0;}
function zlibWrap(raw,original){
  const out=new Uint8Array(raw.length+6);out[0]=0x78;out[1]=0xDA;out.set(raw,2);
  const a=adler32(original);
  out[raw.length+2]=(a>>>24)&255;out[raw.length+3]=(a>>>16)&255;out[raw.length+4]=(a>>>8)&255;out[raw.length+5]=a&255;
  return out;
}

// -------------------------- PNG --------------------------
const CRC_TABLE=(()=>{const t=new Int32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;t[n]=c;}return t;})();
function crc32(b,start,end){let c=-1;for(let i=start;i<end;i++)c=CRC_TABLE[(c^b[i])&255]^(c>>>8);return (c^-1)>>>0;}
const SIG=Uint8Array.of(137,80,78,71,13,10,26,10);
function assemble(w,h,ct,plte,trns,idat){
  const ihdr=new Uint8Array(13);const dv=new DataView(ihdr.buffer);
  dv.setUint32(0,w);dv.setUint32(4,h);ihdr[8]=8;ihdr[9]=ct;ihdr[10]=0;ihdr[11]=0;ihdr[12]=0;
  const chunks=[];
  chunks.push(['IHDR',ihdr]);
  if(plte!==null)chunks.push(['PLTE',plte]);
  if(trns!==null)chunks.push(['tRNS',trns]);
  chunks.push(['IDAT',idat],['IEND',new Uint8Array(0)]);
  let size=SIG.length;
  for(const [,d] of chunks)size+=12+d.length;
  const buf=new Uint8Array(size);buf.set(SIG,0);let at=SIG.length;
  for(const [t,d] of chunks){
    const view=new DataView(buf.buffer);
    view.setUint32(at,d.length);
    buf[at+4]=t.charCodeAt(0);buf[at+5]=t.charCodeAt(1);buf[at+6]=t.charCodeAt(2);buf[at+7]=t.charCodeAt(3);
    buf.set(d,at+8);
    view.setUint32(at+8+d.length,crc32(buf,at+4,at+8+d.length));
    at+=12+d.length;
  }
  return buf;
}

function decodePng(buf){
  const dv=new DataView(buf.buffer,buf.byteOffset,buf.byteLength);
  let at=8,ihdr=null,plte=null,trns=null;const idat=[];
  while(at<buf.length){
    const len=dv.getUint32(at);
    const type=String.fromCharCode(buf[at+4],buf[at+5],buf[at+6],buf[at+7]);
    const d=buf.subarray(at+8,at+8+len);
    if(type==='IHDR')ihdr={w:dv.getUint32(at+8),h:dv.getUint32(at+12),depth:buf[at+16],ct:buf[at+17]};
    else if(type==='PLTE')plte=d;
    else if(type==='tRNS')trns=d;
    else if(type==='IDAT')idat.push(d);
    at+=12+len;
  }
  if(!ihdr||ihdr.depth!==8||(ihdr.ct!==2&&ihdr.ct!==6))throw new Error('unexpected input PNG');
  const {w,h,ct}=ihdr;
  const nch = ct === 2 ? 3 : 4;
  const n=w*h,stride=w*nch,bpp=nch;
  const raw=inflateSync(Buffer.concat(idat.map(x=>Buffer.from(x))));
  const samples=new Uint8Array(h*stride);
  let pos=0;
  for(let y=0;y<h;y++){
    const f=raw[pos++];
    const line=raw.subarray(pos,pos+stride);pos+=stride;
    const off=y*stride,po=off-stride;
    for(let i=0;i<stride;i++){
      const a=i>=bpp?samples[off+i-bpp]:0;
      const b=y>0?samples[po+i]:0;
      const c=y>0&&i>=bpp?samples[po+i-bpp]:0;
      let v=line[i];
      if(f===1)v+=a;else if(f===2)v+=b;else if(f===3)v+=(a+b)>>1;
      else if(f===4){const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);v+=pa<=pb&&pa<=pc?a:pb<=pc?b:c;}
      samples[off+i]=v&255;
    }
  }
  const rgba=new Uint8Array(n*4);
  for(let i=0;i<n;i++){
    if(ct===2){rgba[i*4]=samples[i*3];rgba[i*4+1]=samples[i*3+1];rgba[i*4+2]=samples[i*3+2];rgba[i*4+3]=255;}
    else{rgba[i*4]=samples[i*4];rgba[i*4+1]=samples[i*4+1];rgba[i*4+2]=samples[i*4+2];rgba[i*4+3]=samples[i*4+3];}
  }
  if(ct===2&&trns&&trns.length>=6){
    const key=((trns[1]<<8|trns[0])<<16)|((trns[3]<<8|trns[2])<<8)|(trns[5]<<8|trns[4]);
    for(let i=0;i<n;i++){
      const v=(samples[i*3]<<16)|(samples[i*3+1]<<8)|samples[i*3+2];
      if(v===key)rgba[i*4+3]=0;
    }
  }
  return {w,h,rgba};
}

function paeth(a,b,c){const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;}
function filterRow(type,cur,prev,bpp,out){
  const n=cur.length;
  if(type===0){out.set(cur);return;}
  if(type===1){for(let i=0;i<n;i++)out[i]=cur[i]-(i>=bpp?cur[i-bpp]:0);return;}
  if(type===2){for(let i=0;i<n;i++)out[i]=cur[i]-(prev===null?0:prev[i]);return;}
  if(type===3){for(let i=0;i<n;i++)out[i]=cur[i]-(((i>=bpp?cur[i-bpp]:0)+(prev===null?0:prev[i]))>>1);return;}
  for(let i=0;i<n;i++){const a=i>=bpp?cur[i-bpp]:0,b=prev===null?0:prev[i],c=prev!==null&&i>=bpp?prev[i-bpp]:0;out[i]=cur[i]-paeth(a,b,c);}
}
function pairCost(row){
  const seen=new Uint32Array(65536);const stamp=(pairStamp=(pairStamp+1)&0xffffff)||1;let count=0;
  for(let i=1;i<row.length;i++){const p=(row[i-1]<<8)|row[i];if(seen[p]!==stamp){seen[p]=stamp;count++;}}
  return count;
}
let pairStamp=0;
function minSum(row){let s=0;for(let i=0;i<row.length;i++){const v=row[i];s+=v<128?v:256-v;}return s;}
// Brute filter choice: weigh each row's five filtered forms by zlib at level 4, with
// the up-to-32 KiB already written as a dictionary. Deterministic and bounded per row.
function bruteTypes(samples,w,h,bpp){
  const stride=w*bpp,raw=new Uint8Array(h*(stride+1));
  const trial=Array.from({length:5},()=>new Uint8Array(stride+1));
  for(let y=0;y<h;y++){
    const cur=samples.subarray(y*stride,(y+1)*stride),prev=y===0?null:samples.subarray((y-1)*stride,y*stride),at=y*(stride+1);
    const before=raw.subarray(Math.max(0,at-32768),at);
    let bt=0,bv=Infinity;
    for(let t=0;t<5;t++){
      trial[t][0]=t;
      filterRow(t,cur,prev,bpp,trial[t].subarray(1));
      const cost=deflateSync(trial[t],before.length?{level:4,memLevel:9,dictionary:Buffer.from(before)}:{level:4,memLevel:9}).length;
      if(cost<bv){bv=cost;bt=t;}
    }
    raw[at]=bt;raw.set(trial[bt].subarray(1),at+1);
  }
  return raw;
}
function entropy(row){
  const c=new Uint32Array(256);for(let i=0;i<row.length;i++)c[row[i]]++;
  let e=0;for(let i=0;i<256;i++)if(c[i])e+=c[i]*Math.log2(row.length/c[i]);return e;
}
function filtered(samples,w,h,bpp,choice){
  const stride=w*bpp,raw=new Uint8Array(h*(stride+1)),trial=Array.from({length:5},()=>new Uint8Array(stride));
  for(let y=0;y<h;y++){
    const cur=samples.subarray(y*stride,(y+1)*stride),prev=y===0?null:samples.subarray((y-1)*stride,y*stride),at=y*(stride+1);
    if(typeof choice==='number'){raw[at]=choice;filterRow(choice,cur,prev,bpp,raw.subarray(at+1,at+1+stride));continue;}
    let bt=0,bv=Infinity;
    for(let t=0;t<5;t++){filterRow(t,cur,prev,bpp,trial[t]);
      const v=choice==='pairs'?pairCost(trial[t]):choice==='minsum'?minSum(trial[t]):entropy(trial[t]);
      if(v<bv){bv=v;bt=t;}}
    raw[at]=bt;raw.set(trial[bt],at+1);
  }
  return raw;
}

function analyse(rgba){
  const n=rgba.length>>2;let opaque=true,grey=true;const counts=new Map();let many=false;
  for(let i=0,d=0;i<n;i++,d+=4){
    if(rgba[d+3]!==255)opaque=false;
    if(rgba[d]!==rgba[d+1]||rgba[d]!==rgba[d+2])grey=false;
    if(!many){const k=((rgba[d]<<24)|(rgba[d+1]<<16)|(rgba[d+2]<<8)|rgba[d+3])>>>0;
      const v=counts.get(k);if(v===undefined){if(counts.size===256)many=true;else counts.set(k,1);}else counts.set(k,v+1);}
  }
  if(many)return {opaque,grey,colours:null};
  const colours=[...counts].map(([word,count])=>({word:word>>>0,rgba:[(word>>>24)&255,(word>>>16)&255,(word>>>8)&255,word&255],count}));
  return {opaque,grey,colours};
}
function paletteForm(rgba,colours,order){
  const lum=c=>299*c.rgba[0]+587*c.rgba[1]+114*c.rgba[2];
  const entries=[...colours].sort((x,y)=>{
    const ta=x.rgba[3]===255?1:0,tb=y.rgba[3]===255?1:0;
    if(ta!==tb)return ta-tb;
    if(ta===0&&x.rgba[3]!==y.rgba[3])return x.rgba[3]-y.rgba[3];
    if(order==='luminance')return lum(x)-lum(y)||x.word-y.word;
    return y.count-x.count||x.word-y.word;});
  const index=new Map(entries.map((c,i)=>[c.word,i]));
  const plte=new Uint8Array(entries.length*3);let trans=0;
  entries.forEach((c,i)=>{plte[i*3]=c.rgba[0];plte[i*3+1]=c.rgba[1];plte[i*3+2]=c.rgba[2];if(c.rgba[3]!==255)trans=i+1;});
  const trns=trans?Uint8Array.from(entries.slice(0,trans),c=>c.rgba[3]):null;
  const n=rgba.length>>2,indices=new Uint8Array(n);
  for(let i=0;i<n;i++)indices[i]=index.get(((rgba[i*4]<<24)|(rgba[i*4+1]<<16)|(rgba[i*4+2]<<8)|rgba[i*4+3])>>>0);
  return {plte,trns,indices};
}
function transparentKey(rgba,grey){
  let key=-1;
  for(let d=0;d<rgba.length;d+=4){const a=rgba[d+3];if(a===255)continue;if(a!==0)return null;
    const v=grey?rgba[d]:(rgba[d]<<16)|(rgba[d+1]<<8)|rgba[d+2];
    if(key===-1)key=v;else if(key!==v)return null;}
  if(key===-1)return null;
  for(let d=0;d<rgba.length;d+=4){if(rgba[d+3]!==255)continue;
    const v=grey?rgba[d]:(rgba[d]<<16)|(rgba[d+1]<<8)|rgba[d+2];
    if(v===key)return null;}
  return key;
}
function samplesOf(rgba,ct){
  const n=rgba.length>>2;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : ct === 2 ? 3 : 4;
  const out=new Uint8Array(n*ch);
  for(let i=0,d=0,s=0;i<n;i++,d+=4,s+=ch){
    if(ct===0||ct===4)out[s]=rgba[d];
    else{out[s]=rgba[d];out[s+1]=rgba[d+1];out[s+2]=rgba[d+2];}
    if(ct===4||ct===6)out[s+ch-1]=rgba[d+3];
  }
  return out;
}

function squeeze(path){
  const img=decodePng(new Uint8Array(readFileSync(path)));
  const {w,h,rgba}=img;
  const {opaque,grey,colours}=analyse(rgba);
  let best=null;
  const consider=(ct,samples,bpp,plte,trns,filters,brute=true)=>{
    const chunkBytes=(plte!==null?12+plte.length:0)+(trns!==null?12+trns.length:0);
    const trial=(data)=>{
      const scr=deflateSync(data,{level:6,memLevel:8}).length+chunkBytes;
      if(best===null||scr<best.scr)best={ct,data,plte,trns,scr};
    };
    for(const choice of filters)trial(filtered(samples,w,h,bpp,choice));
    if(brute)trial(bruteTypes(samples,w,h,bpp));
  };
  if(colours){
    for(const order of ['count','luminance']){
      const p=paletteForm(rgba,colours,order);
      consider(3,p.indices,1,p.plte,p.trns,order==='count'?[0]:[0,'pairs','minsum']);
      if(!grey)break;
    }
  }
  const key=opaque?null:transparentKey(rgba,grey);
  let ct,trns=null;
  if(grey)ct=opaque||key!==null?0:4;
  else ct=opaque||key!==null?2:6;
  if(key!==null)trns=grey?Uint8Array.of(0,key):Uint8Array.of(0,key>>>16&255,0,key>>>8&255,0,key&255);
  const bpp={0:1,2:3,4:2,6:4}[ct];
  consider(ct,samplesOf(rgba,ct),bpp,null,trns,[0,1,2,3,4,'minsum','pairs']);

  const z=zlibWrap(deflateRaw(best.data,{iters:4,maxChain:192,blockBytes:1<<18}),best.data);
  return assemble(w,h,best.ct,best.plte,best.trns,z);
}

const I=process.env.MAKEFUN_INPUT_DIR??'/input';
const O=process.env.MAKEFUN_OUTPUT_DIR??'/output';
for(const id of readdirSync(I).sort()){
  const outDir=join(O,id);mkdirSync(outDir,{recursive:true});
  writeFileSync(join(outDir,'image.png'),squeeze(join(I,id,'image.png')));
}
