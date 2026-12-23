'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {verifyDailyReport,reconcileDailyReport}=require('../lib/institutional-history')._test;
const {readDailyInstitutionalVerification}=require('../lib/institutional-history');
const {runScheduledFundflow}=require('../lib/market-fundflow-schedule');
const date='2026-12-23';
const twFields=['證券代號','證券名稱','外陸資買進股數(不含外資自營商)','外陸資賣出股數(不含外資自營商)','外陸資買賣超股數(不含外資自營商)','外資自營商買進股數','外資自營商賣出股數','外資自營商買賣超股數','投信買進股數','投信賣出股數','投信買賣超股數','自營商買賣超股數','自營商買進股數(自行買賣)','自營商賣出股數(自行買賣)','自營商買賣超股數(自行買賣)','自營商買進股數(避險)','自營商賣出股數(避險)','自營商買賣超股數(避險)','三大法人買賣超股數'];
const rows=(count,start,len)=>Array.from({length:count},(_,n)=>{
 const r=Array(len).fill('0');r[0]=String(start+n);r[1]='證券 '+r[0];r[4]='1,000';r[len-1]='1,000';return r;
});
const tw={stat:'OK',date:'20261223',fields:twFields,data:rows(510,1000,19),total:510};
const twRows=verifyDailyReport(tw,'上市',date);
assert.equal(twRows.length,510);assert.equal(twRows[0].total,1000);
for(const invalid of [
 {...tw,date:'20261222'},{...tw,date:undefined},{...tw,stat:'error'},
 {...tw,total:511},{...tw,total:undefined},{...tw,data:tw.data.slice(0,-1)},
 {...tw,data:[tw.data[0],...tw.data.slice(0,-1)]},
 {...tw,data:tw.data.map((r,i)=>i===0?r.map((v,j)=>j===4?'':v):r)},
 {...tw,fields:twFields.map((v,i)=>i===4?'未知欄位':v)}
])assert.throws(()=>verifyDailyReport(invalid,'上市',date));
const expected=Array.from({length:530},(_,i)=>({stock_code:String(1000+i),stock_name:'股票',has_nonzero:false}));
const result=reconcileDailyReport(expected,twRows,'上市',date);
assert.equal(result.expected,530);assert.equal(result.matchedOfficial,510);assert.equal(result.inferredZeros,20);
assert(result.rows.slice(-20).every(x=>x.total===0&&x.foreign===0&&x.trust===0&&x.dealer===0));
assert.throws(()=>reconcileDailyReport(expected.map((r,i)=>({...r,has_nonzero:i===529})),twRows,'上市',date),/衝突/);
assert.throws(()=>reconcileDailyReport([...expected,...Array.from({length:200},(_,i)=>({stock_code:String(2000+i)}))],twRows,'上市',date),/交集異常/);
const otcFields=Array(24).fill('個別買進股數');otcFields[0]='證券代號';for(const i of [4,7,13,22,16,19,23])otcFields[i]='買賣超股數';
const otc={stat:'ok',date:'20261223',tables:[{fields:otcFields,data:rows(360,3000,24),totalCount:360}]};
assert.equal(verifyDailyReport(otc,'上櫃',date).length,360);
assert.equal(verifyDailyReport({...otc,date:'115/12/23'},'上櫃',date).length,360);
assert.throws(()=>verifyDailyReport({...otc,tables:[{...otc.tables[0],totalCount:361}]},'上櫃',date));
const pairs=[{market:'上市',expected:530,matched:530,digest:'a'},{market:'上櫃',expected:370,matched:370,digest:'b'}];
const proofs=pairs.map((p,i)=>({source:'institutional_flow_'+(i?'tpex':'twse')+'_daily_verified',status:'success',error_message:JSON.stringify({version:1,date,expected:p.expected,digest:p.digest})}));
const fakeSql={query:async q=>q.includes('FROM sync_status')?proofs:pairs};
async function test(){
 assert.equal((await readDailyInstitutionalVerification(fakeSql,date)).ok,true);
 pairs[1].matched=369;assert.equal((await readDailyInstitutionalVerification(fakeSql,date)).ok,false);
 pairs[1].matched=370;pairs[0].digest='changed';assert.equal((await readDailyInstitutionalVerification(fakeSql,date)).ok,false);
 pairs[0].digest='a';assert.equal((await readDailyInstitutionalVerification(fakeSql,'2026-12-24')).ok,false);
 const now=new Date(date+'T15:35:00Z'),gate=async()=>({state:'ready',gate:{ok:true,sourceDate:date}});
 let verification=false,repairs=0,builds=0,money=0;
 const sql={query:async q=>{
  if(q.includes('MAX(trade_date)::text AS date'))return[{date}];
  if(q.includes('market_business_xy2_snapshot'))return[{rows:6}];
  if(q.includes('market_capital_flow_money_daily'))return[{rows:0}];return [];
 }};
 const args={sql,now,marketGate:gate,checkInstitutional:async()=>({ok:verification}),
   repairInstitutional:async()=>{repairs++},buildXY:async()=>{builds++;return{ok:true,after:{asOf:date}}},refreshMoney:async()=>{money++;return{ok:true,changedRows:203}}};
 let r=await runScheduledFundflow({...args,schedule:'15 13 * * 1-5'});
 assert(!r.ok&&r.skipped);assert.equal(repairs,1);assert.equal(builds,0);
 r=await runScheduledFundflow({...args,schedule:'35 13 * * 1-5'});
 assert(!r.ok);assert.equal(money,0);
 verification=true;
 r=await runScheduledFundflow({...args,schedule:'35 15 * * 1-5',recoveryStage:'xy'});assert(r.ok);assert.equal(builds,1);
 r=await runScheduledFundflow({...args,schedule:'35 15 * * 1-5',recoveryStage:'money'});assert(r.ok);assert.equal(money,1);
 // Actual render of all daily cards, including both branches and legacy missing diagnostics.
 class El{constructor(){this.children=[];this.textContent='';}append(...x){this.children.push(...x)}replaceChildren(...x){this.children=x}addEventListener(){}}
 const nodes=new Map(),document={getElementById:id=>{if(!nodes.has(id))nodes.set(id,new El());return nodes.get(id)},createElement:()=>new El(),createTextNode:text=>({textContent:text})},window={addEventListener(){}};
 vm.runInNewContext(fs.readFileSync('featured-picks-ui.js','utf8'),{document,window,Intl,Date,Number,Map,Set,JSON,Error,String,Object,Array});
 const mk=(rank,branch)=>({stock_code:String(2000+rank),stock_name:'測試股',market:'上市',rank,s2r3Score:.95,diagnostics:branch?{strong:true,emerging:true,selectedBranch:branch,series:[]}:null});
 window.StockZoneFeatured.render({asOfDate:date,scene:'ON_BROAD',core:[mk(1,'strong'),mk(2,'emerging'),mk(3),mk(4,'emerging'),mk(5,'strong')],extended:[mk(6,'emerging'),mk(7,'strong')]});
 const classes=id=>nodes.get(id).children.map(x=>x.children[0].className);
 assert.deepEqual(classes('szFeaturedCoreList').map(x=>x.includes('--strong')),[true,false,false,false,true]);
 assert.deepEqual(classes('szFeaturedExtendedList').map(x=>x.includes('--strong')),[false,true]);
 assert.match(fs.readFileSync('index.html','utf8'),/\.sz-featured-stock\.sz-featured-stock--strong\{border-color:#2878d5\}/);
 const recovery=fs.readFileSync('api/market-dynamic-refresh.js','utf8');
 assert(recovery.indexOf("recoveryStage:'xy'")<recovery.indexOf("reason:'w3-already-verified-at-2200'"));
 assert(recovery.indexOf("recoveryStage:'money'")<recovery.indexOf("reason:'w3-already-verified-at-2200'"));
 console.log('PASS v2.7.1.9: strict same-day official report, zero reconciliation, exact pairing proof, pending/recovery, Strong-only cards');
}
test().catch(e=>{console.error(e);process.exitCode=1});
