'use strict';
const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const s=fs.readFileSync('app.js','utf8');
let rows=[{code:'3016'},{code:'4576.TW'}],now=1000000,slot='2026-12-04|day',failBatch=true,failTech=true,requests=[];
const ctx=vm.createContext({Date:class extends Date{static now(){return now}},Number,Math,Map,Set,URLSearchParams,AbortController,setTimeout,clearTimeout,console:{warn(){}},document:{body:{classList:{contains:()=>true}},querySelector:()=>({})},taiwanMarketPhase:()=>({date:slot.split('|')[0],minutes:slot.endsWith('night')?1400:600}),stockKey:x=>x.code,readList:()=>JSON.parse(JSON.stringify(rows)),writeList:(_,v)=>{rows=v},renderOneList(){},readJson:async x=>x,autoPool:async(items,limit,fn)=>{for(const i of items)await fn(i)},technicalPayloadDate:x=>x.latest.date,calculateFiveStage:()=>({stage:2,name:'轉強',substate:'突破確認',flags:{above20:true},diagnostics:{recentSupport:90},path:{rows:[]}}),stagePriorHigh:()=>99,fetch:async url=>{requests.push(url);if(url.includes('capital-flow')){if(failBatch)throw Error('network');const codes=new URL('https://test'+url).searchParams.get('codes').split(',');return {rows:codes.map(code=>({code,date:'2026-12-03',regime:'RiskOn',market:'上市',close:100,flow5:2,delta:1,sector_flow5:3,sector_delta:1}))}}if(failTech&&url.includes('4576'))throw Error('technical');return {latest:{date:'2026-12-03',close:100}}}});
vm.runInContext(s.slice(s.indexOf('function watchTrialNumber('),s.indexOf('function watchTrialMode(')),ctx);
vm.runInContext(s.slice(s.indexOf('let watchTrialPending=false;'),s.indexOf('\nfunction renderOneList(')),ctx);
const run=()=>vm.runInContext('refreshWatchTrials()',ctx);
(async()=>{
 await run();assert(rows.every(r=>r.watchRefreshFailed&&!r.watchDailySlot));
 await run();assert.equal(requests.length,1,'failure retry backoff');
 now+=300001;failBatch=false;await run();assert.equal(rows[0].watchDailySlot,slot);assert.equal(rows[1].watchDaily.regime,'RiskOn');assert.equal(rows[1].watchDaily.flow5,2);assert.equal(rows[1].watchDaily.stage,null);assert(rows[1].watchRefreshFailed&&!rows[1].watchDailySlot);
 now+=300001;failTech=false;requests=[];await run();assert(requests[0].endsWith('4576'));assert(rows.every(r=>r.watchDailySlot===slot&&r.watchDaily.stage&&!r.watchRefreshFailed));
 requests=[];await run();assert.equal(requests.length,0,'successful data cached');
 rows.push({code:'2313'});await run();assert(requests[0].endsWith('2313'));assert(rows.every(r=>r.watchDailySlot===slot));
 assert(s.includes("if(btn.dataset.manageTab==='watchlist')void refreshWatchTrials()"));
 console.log('PASS watch refresh: tab entry, batch failure retry, partial data persistence, technical-only failure recovery, suffix code, new stock, successful cache');
})().catch(e=>{console.error(e);process.exitCode=1});
