const {refreshMarketSnapshot} = require('../lib/market-dynamic');
const {isCronAuthorized} = require('../lib/sync-common');
// All schedules UTC: 22:00 formal W3, 23:35 conditional recovery (Taipei).
const CRON_TIMES=new Set(['0 14 * * 1-5','35 15 * * 1-5']);
const {getSql}=require('../lib/db');
const {readMarketDateGate}=require('../lib/market-dynamic-date-gate');
const schedulePlan=require('../lib/market-daily-schedule');
const {taipeiDateParts}=require('../lib/sync-common');
module.exports=async function handler(req,res){
  const schedule=String(req.headers?.['x-vercel-cron-schedule']||'');
  if(req.method&&req.method!=='GET')return res.status(405).json({ok:false,error:'GET only'});
  // 23:50 Taipei: independently persist the market-wide credit-cost estimate.
  // A page view is no longer required; W3 rules and W3 scheduling are untouched.
  if(String(req.query?.margin||'')==='1'){
    if(schedule!=='50 15 * * 1-5'||!isCronAuthorized(req)||
       !String(req.headers?.['user-agent']||'').includes('vercel-cron/1.0'))
      return res.status(401).json({ok:false,error:'Cron only'});
    try{
      const estimated=await require('../lib/margin-maintenance').marketEstimate(getSql());
      res.setHeader('Cache-Control','no-store');
      return res.status(200).json({ok:Boolean(estimated),job:'daily-margin-estimate',
        dataDate:estimated?.date||null,stale:Boolean(estimated?.stale),
        calculated:estimated?.pct!=null,formulaUnchanged:true});
    }catch(e){return res.status(503).json({ok:false,error:String(e?.message||e)})}
  }
  // Paper stage3 is an explicitly gated research-only branch. It never writes
  // Neon, places orders, or changes this endpoint's existing W3 cron behavior.
  if(String(req.query?.paper||'')==='stage3'){
    const stage=require('../lib/stockzone-d-paper-cron');
    res.setHeader('Cache-Control','no-store');
    if(!stage.enabled())return res.status(200).json({ok:true,status:'D_PAPER_DISABLED',neonWrites:0,realOrders:0});
    if(!stage.strictCronAccess(req))return res.status(401).json({ok:false,error:'Restricted cron only'});
    try{
      const out=await stage.runDailyCycle();
      return res.status(200).json(out);
    }catch(e){
      console.error('D paper cron failed (no simulated backfill)',e?.message||e);
      return res.status(503).json({ok:false,error:'PAPER_STAGE3_PAUSED',neonWrites:0,realOrders:0});
    }
  }
  if(!isCronAuthorized(req)||!CRON_TIMES.has(schedule)||!String(req.headers?.['user-agent']||'').includes('vercel-cron/1.0'))return res.status(401).json({ok:false,error:'Cron only'});
  try{
    const sql=getSql(),today=taipeiDateParts().date;
    const status=await schedulePlan.marketScheduleGate(sql,today);
    // The 17:00 holiday cutoff stops ALL 21:00/22:00/23:35 stages.
    if(status.state==='closed')return res.status(200).json({ok:true,skipped:true,
      reason:'three-price-probes-no-trading',today,noExternalRequests:true});
    if(!status.gate.ok||status.gate.sourceDate!==today){
      // An incomplete single-market feed is NOT a holiday. Only at 23:35
      // attempt the targeted missing-market repair; never rebuild full history.
      if(schedule==='35 15 * * 1-5' && Object.values(status.gate.latestByMarket||{}).includes(today)){
        try{await require('../lib/sync-service').runLatestMarketGapRepair({sql})}
        catch(e){console.warn('23:35 single-market repair unavailable',String(e?.message||e))}
      }
    }
    // Never publish a partly updated day: both exchanges must match TODAY,
    // not merely match each other on the previous valid trading date.
    const gate=await readMarketDateGate(sql);
    if(!gate.ok||gate.sourceDate!==today){
      if(!Object.values(gate.latestByMarket||{}).includes(today))
        return res.status(200).json({ok:true,skipped:true,reason:'today-close-unavailable',
          latestByMarket:gate.latestByMarket,noExternalRequests:true,today});
      // Official CASH data is a separate 250D archive: collect it even when
      // daily stock prices/W3 source coverage are temporarily misaligned.
      let independentArchive=null;
      try{
        const archive=require('../lib/official-institutional-archive');
        independentArchive=await archive.saveOnGateFailure(archive.todayTaipei());
      }catch(e){console.warn('Independent official 250D archive failed',String(e?.message||e))}
      res.setHeader('Cache-Control','no-store');
      return res.status(200).json({ok:true,skipped:true,code:'MARKET_SOURCE_NOT_ALIGNED',reason:gate.reason||(gate.sourceDate!==today?'no-today-prices':'unknown'),
        latestByMarket:gate.latestByMarket,countsByMarket:gate.countsByMarket,
        officialArchive:independentArchive?.ok?{ok:true,stored:independentArchive.recorded}:null,
        preservedLastGood:true,refreshedAt:new Date().toISOString()});
    }
    // Institutional repair runs first; the independent W3 and XY branches
    // can then run concurrently against the same verified raw data.
    let fundflowRecovery=null, fundflowPromise=null;
    const inst=require('../lib/institutional-history');
    let instVerified=await inst.readDailyInstitutionalVerification(sql,today);
    if(schedule==='35 15 * * 1-5'){
      if(!instVerified.ok){
        try{await inst.runInstitutionalSync({sql,date:today})}
        catch(e){console.warn('23:35 institutional verification pending',String(e?.message||e))}
        instVerified=await inst.readDailyInstitutionalVerification(sql,today);
      }
      if(instVerified.ok){
        fundflowPromise=(async()=>{
          const run=require('../lib/market-fundflow-schedule').runScheduledFundflow;
          const xy=await run({schedule,sql,recoveryStage:'xy'});
          const money=await run({schedule,sql,recoveryStage:'money'});
          return {xy,money};
        })();
      }else fundflowRecovery={ok:false,reason:'daily-institutional-not-verified',verification:instVerified};
      const saved=await sql.query(`SELECT payload->'w3'->>'sourceDate' AS d,
        payload->'w3'->>'isLiveModel' AS valid,
        payload->'latest'->>'date' AS price_date FROM market_dynamic_snapshot WHERE id=1`).catch(()=>[]);
      if(saved?.[0]?.d===today&&saved[0].price_date===today&&saved[0].valid==='true'){
        if(fundflowPromise)fundflowRecovery=await fundflowPromise;
        const ok=Boolean(fundflowRecovery?.xy?.ok&&fundflowRecovery?.money?.ok);
        return res.status(ok?200:202).json({ok,skipped:true,reason:'w3-already-verified-at-2200',today,fundflowRecovery});
      }
    }
    // 23:35: recover only still-missing official chip sources before recomputing.
    let chipRepair=null;
    if(schedule==='35 15 * * 1-5'){
      const r=await sql.query(`SELECT market,MAX(trade_date)::text AS latest,
        COUNT(*) FILTER(WHERE trade_date=$1::date)::int AS today_rows
        FROM credit_trading_daily WHERE market IN ('上市','上櫃') GROUP BY market`,[today]);
      const missing=()=>['上市','上櫃'].some(m=>{
        const row=r.find(x=>x.market===m);
        return !row||row.latest!==today||Number(row.today_rows)<(m==='上市'?500:300);
      });
      chipRepair={institutional:instVerified,credit:'already-present'};
      if(missing()){
        try{chipRepair.credit=(await require('../lib/credit-trading').runCreditTradingSync()).body}
        catch(e){chipRepair.credit={ok:false,error:String(e?.message||e)}}
      }
    }
    if(!instVerified.ok){
      // Independent official cash archive is still collected, without validating W3 against partial stock data.
      try{const archive=require('../lib/official-institutional-archive');await archive.saveOnGateFailure(archive.todayTaipei())}
      catch(e){console.warn('Independent official archive pending',String(e?.message||e))}
      res.setHeader('Cache-Control','no-store');
      return res.status(202).json({ok:false,reason:'daily-institutional-not-verified',today,
        verification:instVerified,fundflowRecovery,preservedLastGood:true});
    }
    // A newer closing date must not conceal a missing official trading day:
    // the 5-day breadth and W3 input sequence would otherwise silently skip it.
    const continuity=await require('../lib/market-auto-recovery').inspectPriceGaps({sql,limit:7});
    if(continuity.missing.length){
      if(fundflowPromise)fundflowRecovery=await fundflowPromise;
      res.setHeader('Cache-Control','no-store');
      return res.status(202).json({ok:false,code:'RECENT_OFFICIAL_SESSION_MISSING',
        missing:continuity.missing,checkedDates:continuity.dates,
        reason:'等待獨立缺日修復排程完成；拒絕使用跳日資料發布 W3',preservedLastGood:true,fundflowRecovery});
    }
    const [data,recovery]=await Promise.allSettled([refreshMarketSnapshot(),fundflowPromise||Promise.resolve(fundflowRecovery)]);
    fundflowRecovery=recovery.status==='fulfilled'?recovery.value:{ok:false,error:String(recovery.reason)};
    if(data.status==='rejected')throw data.reason;
    const snapshot=data.value;
    const verified=!!snapshot?.w3?.isLiveModel && snapshot?.w3?.sourceDate===today && snapshot?.latest?.date===today;
    res.setHeader('Cache-Control','no-store');
    return res.status(verified?200:202).json({ok:true,latestDate:snapshot?.latest?.date,w3SourceDate:snapshot?.w3?.sourceDate,
      w3Valid:verified,w3Pending:!verified,w3Error:snapshot?.w3?.error||null,chipRepair,fundflowRecovery,
      sourceAligned:true,latestByMarket:gate.latestByMarket,refreshedAt:new Date().toISOString()});
  }catch(e){
    console.error('scheduled W3-D.1.2 market snapshot update failed',e);
    // Keep the official cash collector independent even if W3 snapshot throws.
    try{const a=require('../lib/official-institutional-archive');await a.saveOnGateFailure(a.todayTaipei())}
    catch(x){console.warn('Independent official archive failure retry failed',String(x?.message||x))}
    res.setHeader('Cache-Control','no-store');
    return res.status(500).json({ok:false,error:String(e?.message||e)});
  }
};

// v2.7.0.40: shared server-side access guard; pre-existing handler is unchanged.
module.exports=require('../lib/access-server').protectApi(module.exports);
