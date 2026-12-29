'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs');
const {verifyDailyReport,verifyTpexAllHtml,reconcileDailyReport,reconcileVerifiedDailyReport,expectedDailyDigest,validDailyProofPolicy}=require('../lib/institutional-history')._test;
const {readDailyInstitutionalVerification}=require('../lib/institutional-history');
const date='2026-12-29',market='上櫃';
const fields=['代號','名稱',...Array.from({length:7},()=>['買進股數','賣出股數','買賣超股數']).flat(),'三大法人買賣超股數合計'];
const groups=['代號','名稱','外資及陸資(不含外資自營商)','外資自營商','外資及陸資','投信','自營商(自行買賣)','自營商(避險)','自營商','三大法人買賣超<br>股數合計'];
const row=(code)=>[String(code),'測試股',1000,100,900,0,0,0,1000,100,900,0,0,0,20,10,10,50,60,-10,70,70,0,900].map(String);
const json=(rows)=>({stat:'ok',date:'20261229',tables:[{date:'115/12/29',fields,data:rows,totalCount:rows.length}]});
const html=(rows,count=rows.length)=>'<html><table><thead><tr><td>115年12月29日 三大法人日交易資訊</td></tr>'+
 '<tr>'+groups.map(g=>'<th>'+g+'</th>').join('')+'</tr>'+
 '<tr>'+fields.slice(2,-1).map(f=>'<th>'+f+'</th>').join('')+'</tr></thead><tbody><tr> </tr>'+
 rows.map(r=>'<tr>'+r.map(c=>'<td>'+c+'</td>').join('')+'</tr>').join('')+
 '</tbody><tfoot><tr><td>共'+count+'筆</td></tr></tfoot></table></html>';
const raw=Array.from({length:740},(_,i)=>row(1000+i));
const allRaw=[...raw,...Array.from({length:4000},(_,i)=>row(100000+i))];
const primary=verifyDailyReport(json(raw),market,date),secondary=verifyTpexAllHtml(html(allRaw),date);
const expected=Array.from({length:874},(_,i)=>({stock_code:String(1000+i),stock_name:'測試股',close_price:'10.00',trade_value:i<740?'187534046':'532063',has_nonzero:false}));
const nets=['foreign','foreignDealer','trust','dealer','dealerProprietary','dealerHedge','total'];
async function test(){
  assert.equal(secondary.length,4740);
  assert.throws(()=>reconcileDailyReport(expected,primary,market,date),/交集異常/);
  const r=await reconcileVerifiedDailyReport(expected,primary,market,date,async d=>{assert.equal(d,date);return secondary;});
  assert.equal(r.expected,874);assert.equal(r.matchedOfficial,740);assert.equal(r.inferredZeros,134);
  assert.equal(r.automaticThresholdPassed,false);assert.equal(r.officialOverlapThresholdPct,85);
  assert(r.turnoverCoveragePct>=99.9&&r.turnoverCoveragePct<100);
  assert.equal(r.verificationMethod,'tpex-ew-al-html');
  const universe=new Set(expected.map(p=>p.stock_code));
  assert.equal(r.rows.filter(x=>universe.has(x.code)&&nets.every(k=>Number.isSafeInteger(x[k]))).length,874);
  assert.equal(r.rows.filter(x=>x.source.includes('verified zero')&&nets.every(k=>x[k]===0)).length,134);
  let loads=0;const load=async()=>{loads++;return secondary;};
  const normal=await reconcileVerifiedDailyReport(expected.slice(0,870),primary,market,date,load);
  assert.equal(normal.automaticThresholdPassed,true);assert.equal(loads,0);
  await assert.rejects(reconcileVerifiedDailyReport(expected.map(x=>({...x,trade_value:'1000'})),primary,market,date,load),/交集異常/);
  await assert.rejects(reconcileVerifiedDailyReport(expected.map((x,i)=>({...x,trade_value:i===873?'':x.trade_value})),primary,market,date,load),/交集異常/);
  assert.equal(loads,0);
  await assert.rejects(reconcileVerifiedDailyReport(expected,primary,market,date,async()=>{throw Error('HTTP 504')}),/交叉驗證未完成/);
  assert.throws(()=>reconcileDailyReport(expected.map((p,i)=>({...p,has_nonzero:i===873})),primary,market,date,secondary),/衝突/);
  assert.throws(()=>reconcileDailyReport(expected,primary,'上市',date,secondary),/交集異常/);
  for(const bad of [
    secondary.slice(1), // a primary row is missing
    secondary.map((x,i)=>i===0?{...x,foreign:x.foreign+1}:x),
    [...secondary,{...secondary[0],code:'1873'}], // formerly absent expected stock present in AL
    [...secondary,secondary[0]],
    secondary.map((x,i)=>i===0?{...x,date:'2026-12-28'}:x)
  ])assert.throws(()=>reconcileDailyReport(expected,primary,market,date,bad),/日報/);
  for(const bad of [
    html(allRaw,allRaw.length+1),
    html(allRaw).replace('115年12月29日','115年12月28日'),
    html(allRaw).replace('投信</th>','其他</th>'),
    html(allRaw).replace(/<tfoot>[\s\S]*?<\/tfoot>/,''),
    html([allRaw[0],...allRaw]),
    html(allRaw.map((x,i)=>i===0?x.map((v,j)=>j===4?'901':v):x)),
    html(allRaw.map((x,i)=>i===0?x.slice(0,-1):x))
  ])assert.throws(()=>verifyTpexAllHtml(bad,date));
  const digest=expectedDailyDigest(expected,r.rows);
  assert.notEqual(digest,expectedDailyDigest(expected.map((p,i)=>i===0?{...p,trade_value:'4'}:p),r.rows));
  assert.notEqual(digest,expectedDailyDigest(expected,r.rows.map((x,i)=>i===0?{...x,foreign:901}:x)));
  const {rows,...stats}=r,proof={version:1,validationPolicy:'v2.7.1.10',date,digest:'pair',...stats};
  assert(validDailyProofPolicy(proof,market));
  assert(!validDailyProofPolicy({...proof,secondaryDigest:''},market));
  assert(!validDailyProofPolicy({...proof,turnoverCoveragePct:99.89},market));
  assert(!validDailyProofPolicy({...proof,inferredZeros:133},market));
  const pair=[{market,expected:874,matched:874,digest:'pair'},{market:'上市',expected:500,matched:500,digest:'tw'}];
  const markers=[{source:'institutional_flow_tpex_daily_verified',status:'success',error_message:JSON.stringify(proof)},
    {source:'institutional_flow_twse_daily_verified',status:'success',error_message:JSON.stringify({version:1,date,expected:500,digest:'tw'})}];
  const sql={query:async q=>q.includes('FROM sync_status')?markers:pair};
  assert((await readDailyInstitutionalVerification(sql,date)).ok);
  pair[0].matched=873;assert(!(await readDailyInstitutionalVerification(sql,date)).ok);
  pair[0].matched=874;markers[0].error_message=JSON.stringify({...proof,secondaryMatchedRows:739});
  assert(!(await readDailyInstitutionalVerification(sql,date)).ok);
  // Optional real-data replay: exact source files and read-only price-universe export.
  const [ewPath,alPath,pricePath]=process.argv.slice(2);
  if(ewPath&&alPath&&pricePath){
    const p=verifyDailyReport(JSON.parse(fs.readFileSync(ewPath,'utf8')),market,date);
    const a=verifyTpexAllHtml(fs.readFileSync(alPath,'utf8'),date);
    const prices=JSON.parse(fs.readFileSync(pricePath,'utf8'));
    const real=await reconcileVerifiedDailyReport(prices,p,market,date,async()=>a);
    assert.equal(real.officialRows,865);assert.equal(real.secondaryReportRows,4918);
    assert.equal(real.secondaryOrdinaryRows,744);assert.equal(real.expected,874);
    assert.equal(real.matchedOfficial,740);assert.equal(real.inferredZeros,134);
    assert.equal(real.expectedTradeValue,138846490527);assert.equal(real.matchedTradeValue,138775194033);
    assert.equal(real.rows.filter(x=>prices.some(p=>p.stock_code===x.code)&&nets.every(k=>Number.isSafeInteger(x[k]))).length,874);
    console.log('PASS actual 12/29 replay: EW 865, AL 4918, 740/874 = '+real.officialOverlapPct.toFixed(6)+'%, turnover '+real.turnoverCoveragePct.toFixed(6)+'%, 134 verified report-absences, 874/874 paired');
  }
  console.log('PASS v2.7.1.10: 85% alarm, confirmed low-overlap TPEx, strict complete HTML, failure cases, unchanged normal route, exact digest and publication proof');
}
test().catch(e=>{console.error(e);process.exitCode=1});
