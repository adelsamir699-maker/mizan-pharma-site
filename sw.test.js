const fs=require('fs'), vm=require('vm');
const src=fs.readFileSync('/tmp/gitstage/mizan-pharma-site/sw.js','utf8');

const cachesMap=new Map();
class FakeCache{
  constructor(n){this.n=n;this.m=new Map();}
  async put(k,v){this.m.set(typeof k==='string'?k:k.url,v);}
  async match(k,opt){const key=typeof k==='string'?k:k.url;
    if(this.m.has(key))return this.m.get(key);
    if(opt&&opt.ignoreSearch){const base=key.split('?')[0];
      for(const [kk,vv] of this.m){if(kk.split('?')[0]===base)return vv;}}
    return undefined;}
  async keys(){return [...this.m.keys()];}
}
const caches={
  async open(n){if(!cachesMap.has(n))cachesMap.set(n,new FakeCache(n));return cachesMap.get(n);},
  async keys(){return [...cachesMap.keys()];},
  async delete(n){return cachesMap.delete(n);},
  async match(){return undefined;}
};
class FakeResponse{
  constructor(body,init){this.body=body;this.status=(init&&init.status)||200;this.ok=this.status>=200&&this.status<300;this.statusText=(init&&init.statusText)||'';this.headers=new Map();}
  clone(){return new FakeResponse(this.body,{status:this.status});}
  async text(){return String(this.body);}
  static error(){const r=new FakeResponse('',{status:0});r.ok=false;return r;}
}
class FakeRequest{constructor(url,init){this.url=url;this.method=(init&&init.method)||'GET';this.mode=(init&&init.mode)||'no-cors';}}

let netDown=false;
const fetched=[];
async function fakeFetch(req){
  const url=typeof req==='string'?req:req.url;
  fetched.push(url);
  if(netDown) throw new TypeError('Failed to fetch');
  if(url.indexOf('index.html')>=0) return new FakeResponse('<!doctype html>MIZAN_BUILD = 96');
  return new FakeResponse('body of '+url);
}

const listeners={};
const self={
  location:{origin:'https://adelsamir699-maker.github.io'},
  addEventListener:(t,f)=>{listeners[t]=f;},
  skipWaiting:()=>{},
  clients:{claim:async()=>{},matchAll:async()=>[]}
};
const ctx={self,caches,fetch:fakeFetch,Request:FakeRequest,Response:FakeResponse,URL,setTimeout,clearTimeout,console,Promise,Date};
ctx.self.caches=caches;
vm.createContext(ctx);
vm.runInContext(src,ctx);

function fireFetch(url,mode){
  let out=null;
  const ev={request:new FakeRequest(url,{mode}),respondWith:(p)=>{out=p;}};
  listeners.fetch(ev);
  return out;
}

(async()=>{
  // install
  let installP=null;
  listeners.install({waitUntil:(p)=>{installP=p;}});
  await installP;
  const shell=cachesMap.get('mizan-shell-v96'), vendor=cachesMap.get('mizan-vendor-v96');
  console.log('shell cache keys   :', shell? [...shell.m.keys()].length : 0);
  console.log('vendor cache keys  :', vendor? [...vendor.m.keys()].length : 0);
  console.log('has index.html     :', shell && shell.m.has('index.html'));
  console.log('has app.js?v=96   :', shell && shell.m.has('app.js?v=96'));
  console.log('has vendor/exceljs in vendor cache:', vendor && [...vendor.m.keys()].some(k=>k.indexOf('exceljs')>=0));

  // 1. navigation with network down -> cached index
  netDown=true;
  let r=await fireFetch('https://adelsamir699-maker.github.io/index.html?v=96','navigate');
  console.log('offline navigation :', r && r.ok ? 'SERVED FROM CACHE' : 'FAILED', r? r.status:'');
  // 2. shell file offline (root deployment)
  r=await fireFetch('https://adelsamir699-maker.github.io/app.js?v=96','no-cors');
  console.log('offline app.js     :', r && r.ok ? 'SERVED FROM CACHE' : 'FAILED');
  // 3. shell file offline under the pharma path prefix
  r=await fireFetch('https://adelsamir699-maker.github.io/mizan-pharma-site/data.js?v=96','no-cors');
  console.log('offline pharma data.js (path prefix):', r && r.ok ? 'SERVED FROM CACHE' : 'FAILED');
  // 4. a non-shell same-origin request offline must NOT be served from cache
  let netOnly='unknown';
  try {
    r=await fireFetch('https://adelsamir699-maker.github.io/some-data.json','no-cors');
    netOnly = (r && r.ok) ? 'WRONGLY CACHED' : 'failed (correct, no cache)';
  } catch (e) { netOnly = 'network error propagated (correct, no cache)'; }
  console.log('offline non-shell  :', netOnly);
  // 5. navigation back online must go to network and refresh the cache
  netDown=false;
  r=await fireFetch('https://adelsamir699-maker.github.io/index.html?v=96','navigate');
  console.log('online navigation  :', r && r.ok ? 'FROM NETWORK' : 'FAILED');
  process.exit(0);
})().catch(e=>{console.error('TEST ERROR',e);process.exit(1);});
