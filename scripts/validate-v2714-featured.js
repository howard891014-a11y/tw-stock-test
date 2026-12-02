'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),Module=require('node:module');
const old=Module._load;
Module._load=function(id){if(id==='@neondatabase/serverless')return {neon:()=>({query:async()=>{throw Error('Live Neon not permitted in tests');}})};return old.apply(this,arguments);};
const H=require('../lib/featured-research-history'),{makeCsv,headers}=require('../lib/featured-research-csv');
const day='2026-12-01';
const stock={market:'上市',stock_code:'2313',stock_name:'華通',rank:1,tag_id:'test',tag_name:'測試產業',s2r3Score:.951,originalScore:.951,upScore:.88,diagnostics:{strong:true,selectedBranch:'strong',ret5:5,ps:.95,scoreStrong:.951,threshold:.75,series:[]}};
const signal={ok:true,available:true,asOfDate:day,version:'v2.7.1.4',w3ModelVersion:'W3-D.1.2',scenario:'original_all',scene:'ON_BROAD',core:[stock],extended:[],sourceQuality:{asOfDate:day,latestPriceDate:day,latestMarketDate:day,status:'NEON_RECONSTRUCTION_PARITY_MISMATCH_CONFIRMED'}};
(async()=>{
 assert.equal(H.archiveDay(new Date('2026-12-01T14:50:00Z')),day);assert.equal(H.archiveDay(new Date('2026-12-01T16:20:00Z')),day);
 let stored=null,computed=0;const db={query:async(q,args)=>{
  if(q.includes('SELECT scene,core,extended'))return stored?[stored]:[];
  if(q.includes('INSERT INTO public.market_featured_research_daily')){stored={trade_date:args[0],scene:args[1],scenario:args[2],model_version:args[3],source_quality:args[4],core:JSON.parse(args[5]),extended:JSON.parse(args[6]),signal_context:JSON.parse(args[7]),performance:JSON.parse(args[8])};return [{trade_date:day}];}
  if(q.includes('ORDER BY trade_date DESC'))return stored?[stored]:[];
  throw Error(q);
 }};
 const now=new Date('2026-12-01T16:20:00Z'),getSignal=async({expectedDate})=>{computed++;assert.equal(expectedDate,day);return signal;};
 assert.equal((await H.getPublishedDaily({sql:db})).available,false);
 assert.equal((await H.archiveToday({sql:db,now,getSignal})).created,true);
 assert.equal((await H.archiveToday({sql:db,now,getSignal})).created,false);assert.equal(computed,1);
 assert.equal(stored.core[0].diagnostics.ps,.95);assert.equal(stored.core[0].s2r3Score,.951);
 assert.equal((await H.getPublishedDaily({sql:db})).core[0].s2r3Score,.951);
 const days=[day,'2026-12-02','2026-12-03','2026-12-04'];const calendar=days.map((day,i)=>({day,index:100+i}));
 const prices=new Map([['上市|2313',new Map(days.map((d,i)=>[d,{close:100+2*i,open:99+2*i,high:101+2*i,low:98+2*i}]))],['上櫃|2313',new Map(days.map(d=>[d,{close:9}]))]]);
 const w3=new Map(days.map(d=>[d,'RiskOn']));stored.performance=H.evaluateArchive(stored,calendar,prices,w3);
 assert.equal(stored.performance.items[0].horizons[1].entryClose,102);assert.equal(stored.performance.items[0].horizons[1].status,'complete');
 assert.equal(stored.performance.items[0].path[2].high,105);assert.equal(H.evaluateArchive(stored,[],new Map(),new Map()).items[0].horizons[1].status,'complete');
 const csv=makeCsv([stored,{trade_date:'2026-12-02',scene:'OFF',core:[],extended:[]}]);const lines=csv.trim().split(/\r\n/);
 assert.equal(lines.length,3);assert.ok(csv.includes('95.1'));assert.ok(csv.includes('partial_series'));assert.ok(csv.includes('no_picks'));assert.ok(headers.includes('H1_excessPct'));assert.ok(headers.includes('D0_returnPct'));assert.ok(headers.includes('Tplus21_close'));
 assert.equal(lines[1].split(',').length,headers.length);assert.equal(lines[2].split(',').length,headers.length);
 // Reopening and even reloading the whole app must reuse the same local snapshot.
 const storage=new Map();let calls=0;const ui=fs.readFileSync('featured-picks-ui.js','utf8');
 class El{constructor(tag='div'){this.tag=tag;this.children=[];this.textContent='';}append(...x){this.children.push(...x)}replaceChildren(...x){this.children=x}addEventListener(){} }
 function browser(){const nodes=new Map(),document={getElementById:id=>{if(!nodes.has(id))nodes.set(id,new El());return nodes.get(id)},createElement:tag=>new El(tag),createTextNode:t=>({textContent:t})},window={addEventListener(){}};
  vm.runInNewContext(ui,{document,window,localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},fetch:async()=>{calls++;return{ok:true,json:async()=>signal}},Intl,Date,Number,Map,Set,JSON,Error,String,Object,Array});return {window,nodes};}
 let b=browser();await b.window.StockZoneFeatured.load();await b.window.StockZoneFeatured.load();assert.equal(calls,1);assert.equal(b.nodes.get('szFeaturedCoreList').children[0].children[0].children[2].textContent,'95.1 分');
 b=browser();await b.window.StockZoneFeatured.load();assert.equal(calls,1);await b.window.StockZoneFeatured.load(true);assert.equal(calls,2);
 // Explicit archive route accepts a valid secret without optional schedule header, rejects unauthorized requests.
 const historyId=require.resolve('../lib/featured-research-history');require.cache[historyId].exports={...H,runDailyArchive:async()=>({ok:true}),getPublishedDaily:async()=>signal,getExportRows:async()=>[stored]};
 const stubOld=Module._load;Module._load=function(id,parent){if(parent?.filename?.endsWith('/api/capital-flow.js')){if(id==='../lib/capital-flow')return {};if(id==='../lib/sync-common')return {isCronAuthorized:r=>r.headers.authorization==='Bearer test-secret'};if(id==='../lib/market-fundflow-schedule')return {CRON_STAGES:{}};if(id==='../lib/access-server')return {protectApi:f=>f};if(id==='../lib/db')return {getSql:()=>db};}return stubOld.apply(this,arguments);};
 process.env.CRON_SECRET='test-secret';const api=require('../api/capital-flow');const res=()=>({status(n){this.code=n;return this},json(x){this.body=x;return this},send(x){this.body=x;return this},setHeader(){}});
 const req={method:'GET',query:{view:'featured',action:'archive'},headers:{authorization:'Bearer test-secret','user-agent':'vercel-cron/1.0'}};
 let r=res();await api(req,r);assert.equal(r.code,200);r=res();await api({...req,headers:{}},r);assert.equal(r.code,401);
 const config=require('../vercel.json');assert.equal(config.crons.filter(x=>x.path.includes('view=featured&action=archive')).length,3);assert.equal(fs.readdirSync('api').filter(f=>f.endsWith('.js')).length,9);
 console.log('PASS v2.7.1.4 immutable publication, midnight recovery, factor CSV, outcomes, cross-reload cache, score, authenticated cron without optional schedule header');
})().catch(e=>{console.error(e);process.exitCode=1;});
