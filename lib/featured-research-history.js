'use strict';
const {getSql}=require('./db');
const {getFeaturedDaily}=require('./featured-neon-daily');

const HORIZONS=Object.freeze([1,2,3,5,10,15,20]);
const STORE='public.market_featured_research_daily';
const READ=`SELECT trade_date::text AS trade_date,scene,scenario,model_version,source_quality,
 core,extended,performance,archived_at,evaluated_at,to_jsonb(a)->'signal_context' AS signal_context FROM ${STORE} a ORDER BY trade_date DESC LIMIT $1`;
const ALL=READ.replace(' LIMIT $1','');
const SCHEMA=`CREATE TABLE IF NOT EXISTS ${STORE} (
 trade_date date PRIMARY KEY,scene text NOT NULL,scenario text NOT NULL,model_version text NOT NULL,
 source_quality text NOT NULL,core jsonb NOT NULL,extended jsonb NOT NULL,
 performance jsonb NOT NULL DEFAULT '{}'::jsonb,archived_at timestamptz NOT NULL DEFAULT now(),evaluated_at timestamptz,signal_context jsonb
)`;
async function ensureArchiveStore(db){
 const [row]=await db.query(`SELECT to_regclass('${STORE}')::text AS relation,
 EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='market_featured_research_daily' AND column_name='signal_context') AS has_context`);
 if(!row?.relation)await db.query(SCHEMA);
 if(!row?.has_context)await db.query(`ALTER TABLE ${STORE} ADD COLUMN IF NOT EXISTS signal_context jsonb`);
}
const ACTIVE=`SELECT trade_date::text AS trade_date,scene,scenario,model_version,source_quality,
 core,extended,performance FROM ${STORE} WHERE trade_date >= $1::date ORDER BY trade_date ASC`;
const ISO=/^\d{4}-\d{2}-\d{2}$/;
const compact=r=>({stock_code:String(r.stock_code),stock_name:String(r.stock_name||r.stock_code),market:String(r.market),rank:Number(r.rank)||0,
 tag_id:r.tag_id||null,tag_name:r.tag_name||null,stockzoneTier:r.stockzoneTier||null,
 s2r3Score:finite(r.s2r3Score),originalScore:finite(r.originalScore),upScore:finite(r.upScore),diagnostics:r.diagnostics||null});
const finite=v=>v===null||v===undefined||v===''||!Number.isFinite(Number(v))?null:Number(v);
const stockKey=r=>`${r.market}|${r.stock_code}`;
const quoteClose=q=>typeof q==='object'&&q!==null?q.close:q;
const previousDate=day=>new Date(Date.parse(day+'T00:00:00Z')-86400000).toISOString().slice(0,10);
function archiveDay(now){
 const day=taiwanDay(now),hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Taipei',hour:'2-digit',hourCycle:'h23'}).format(now));
 return hour<9?previousDate(day):day;
}
const taiwanDay=date=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
const numeric=v=>v===null||v===undefined?null:Number.isFinite(Number(v))&&Number(v)>0?Number(v):null;
const pct=(a,b)=>Math.round((b/a-1)*10000)/100;
const validScene=s=>['OFF','WARNING','ON_BROAD','ON_NARROW'].includes(s);

function validateSignal(signal,day){
 if(!signal?.ok||signal.asOfDate!==day||!ISO.test(day)||!validScene(signal.scene)||
 !Array.isArray(signal.core)||!Array.isArray(signal.extended)||signal.core.length>5||signal.extended.length>5||
 (signal.scene==='OFF'&&(signal.core.length||signal.extended.length))||
 (signal.core.length<5&&signal.extended.length>0)|| signal.w3ModelVersion!=='W3-D.1.2')
  throw Error('日期／W3／5+5 訊號未通過封存條件');
 const seen=new Set();
 for(const r of [...signal.core,...signal.extended]){
   const key=String(r.market)+'|'+String(r.stock_code);
   if(!r.stock_code||!r.market||seen.has(key))throw Error('選股名單重複或缺欄位');
   seen.add(key);
 }
 if(signal.sourceQuality?.asOfDate!==day||signal.sourceQuality?.latestPriceDate!==day||signal.sourceQuality?.latestMarketDate!==day)
  throw Error('價量、W3與選股日期不同；不得封存為今日真實選股');
 return true;
}

function evaluateArchive(row,calendar,prices,w3){
 const core=Array.isArray(row.core)?row.core:[],extended=Array.isArray(row.extended)?row.extended:[];
 const day=String(row.trade_date),first=calendar.findIndex(s=>s.day===day),entry=first+1;
 const items=[];
 for(const [tier,stocks] of [['core',core],['extended',extended]])for(const stock of stocks){
   const code=String(stock.stock_code),byDay=prices.get(stockKey(stock))||new Map(),horizons={};
   const prior=row.performance?.items?.find(x=>x.market===stock.market&&x.stock_code===code);
   const path=first<0?[]:calendar.slice(first,first+22).map((c,i)=>{
     const q=byDay.get(c.day),close=numeric(quoteClose(q)),signalClose=numeric(quoteClose(byDay.get(day))),entryClose=numeric(quoteClose(byDay.get(calendar[entry]?.day)));
     return {session:i,day:c.day,open:numeric(q?.open),high:numeric(q?.high),low:numeric(q?.low),close,indexClose:c.index,regime:w3.get(c.day)||null,
       fromSignalPct:signalClose&&close?pct(signalClose,close):null,fromEntryPct:i>=1&&entryClose&&close?pct(entryClose,close):null};
   });
   for(const h of HORIZONS){
     const targetIdx=entry+h;
     if(first<0||entry>=calendar.length){horizons[h]={status:'pending'};continue;}
     let exitIdx=targetIdx,offExit=false,unverifiedW3=false;
     // A saved OFF decision on day D requires exiting at the NEXT trading session's close.
     // We use next-session closing prices for both stock and index (same observation time).
     for(let i=entry;i<Math.min(targetIdx,calendar.length);i++){
       const regime=w3.get(calendar[i].day);
       if(regime===undefined){unverifiedW3=true;break;}
       if(regime==='RiskOff'){
         if(i+1>=calendar.length){unverifiedW3=true;break;}
         exitIdx=i+1;offExit=true;break;
       }
     }
     if(unverifiedW3){horizons[h]={status:'pending_w3'};continue;}
     if(!offExit&&targetIdx>=calendar.length){horizons[h]={status:'pending'};continue;}
     const base=quoteClose(byDay.get(calendar[entry].day)),target=quoteClose(byDay.get(calendar[exitIdx].day));
     const indexBase=calendar[entry].index,indexTarget=calendar[exitIdx].index;
     if(!numeric(base)||!numeric(target)||!numeric(indexBase)||!numeric(indexTarget)){
       horizons[h]={status:'missing_price',entryDate:calendar[entry].day,exitDate:calendar[exitIdx].day};continue;
     }
     const stockReturn=pct(base,target),marketReturn=pct(indexBase,indexTarget);
     horizons[h]={status:'complete',entryDate:calendar[entry].day,exitDate:calendar[exitIdx].day,
       entryClose:base,exitClose:target,indexEntryClose:indexBase,indexExitClose:indexTarget,returnPct:stockReturn,marketPct:marketReturn,excessPct:Math.round((stockReturn-marketReturn)*100)/100,doubleSuccess:stockReturn>0&&stockReturn>marketReturn,offExit};
   }
   // Do not erase mature outcomes when upstream retention or temporary gaps remove inputs.
   for(const h of HORIZONS)if(horizons[h]?.status!=='complete'&&prior?.horizons?.[h]?.status==='complete')horizons[h]=prior.horizons[h];
   const oldPath=new Map((prior?.path||[]).map(p=>[p.day,p]));
   for(const p of path){const old=oldPath.get(p.day)||{};oldPath.set(p.day,{...old,...Object.fromEntries(Object.entries(p).filter(([,v])=>v!==null&&v!==undefined))});}
   items.push({tier,stock_code:code,market:String(stock.market),rank:Number(stock.rank)||0,horizons,path:[...oldPath.values()].sort((a,b)=>a.day.localeCompare(b.day))});
 }
 return {method:'T+1 收盤進場；持有 H 交易日後收盤比較（股票／大盤同時點）；遇 OFF 於下個交易日收盤離場。非成交價格承諾，未扣費稅。',
   w3ModelVersion:'W3-D.1.2',items};
}

function summarize(rows,horizon){
 const result={all:{success:0,eligible:0},core:{success:0,eligible:0},extended:{success:0,eligible:0}};
 for(const row of rows){
   const items=row.performance?.items||[];
   for(const item of items){
     const h=item.horizons?.[horizon];if(h?.status!=='complete')continue;
     for(const k of ['all',item.tier]){
       if(!result[k])continue;
       result[k].eligible++;
       if(h.doubleSuccess)result[k].success++;
     }
   }
 }
 return result;
}

async function getHistory({sql,limit=120}={}){
 const db=sql||getSql();
 const rows=await readRows(db,READ,[Math.min(180,Math.max(1,Number(limit)||120))]);
 const summaries=Object.fromEntries(HORIZONS.map(h=>[h,summarize(rows,String(h))]));
 const summariesByScene=Object.fromEntries(['ON_BROAD','ON_NARROW','WARNING','OFF'].map(scene=>[scene,
   Object.fromEntries(HORIZONS.map(h=>[h,summarize(rows.filter(row=>row.scene===scene),String(h))]))]));
 return {ok:true,source:'Neon saved-at-day historical 5+5 snapshots',version:'v2.7.1.4',horizons:HORIZONS,rows,summaries,summariesByScene,
 caveat:'非歷史重算；只收集部署後通過當日驗證的原始選股。現有 Neon 重建特徵與研究版不一致，追蹤績效不能宣稱復現原版回測。'};
}

async function readRows(db,query,args=[]){
 try{return await db.query(query,args);}catch(e){if(e.code==='42P01')return [];throw e;}
}
async function getPublishedDaily({sql}={}){
 const db=sql||getSql();const rows=await readRows(db,READ,[1]);const row=rows[0];
 if(!row)return {ok:true,available:false,reason:'尚未成功封存任何選股快照；下一次夜間排程成功後才會顯示。'};
 return {ok:true,available:true,asOfDate:row.trade_date,scene:row.scene,scenario:row.scenario,version:row.model_version,
  w3ModelVersion:'W3-D.1.2',core:row.core,extended:row.extended,archivedAt:row.archived_at,sourceQuality:{status:row.source_quality},signalContext:row.signal_context||null};
}
async function archiveToday({sql,now=new Date(),getSignal=getFeaturedDaily}={}){
 const db=sql||getSql(),day=archiveDay(now);
 const existing=await readRows(db,`SELECT scene,core,extended FROM ${STORE} WHERE trade_date=$1::date`,[day]);
 if(existing.length){const r=existing[0];return {day,created:false,scene:r.scene,counts:[r.core.length,r.extended.length]};}
 const signal=await getSignal({sql:db,skipConnectionCheck:false,expectedDate:day});
 validateSignal(signal,day);
 const core=signal.core.map(compact),extended=signal.extended.map(compact);
 const context={schema:'featured-diagnostics-v1',captureKind:'original_pre_next_open',w3ModelVersion:signal.w3ModelVersion,w3RiskScore:finite(signal.w3RiskScore),w3Warning:signal.w3Warning??null,advanceRatio:finite(signal.advanceRatio),sourceQuality:signal.sourceQuality,capturedAt:now.toISOString()};
 const performance=evaluateArchive({trade_date:day,core,extended},[],new Map(),new Map());
 const rows=await db.query(`INSERT INTO ${STORE}
 (trade_date,scene,scenario,model_version,source_quality,core,extended,signal_context,performance)
 VALUES($1::date,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb)
 ON CONFLICT(trade_date) DO NOTHING RETURNING trade_date::text AS trade_date`,[
 day,signal.scene,signal.scenario,signal.version,String(signal.sourceQuality?.status||''),
 JSON.stringify(core),JSON.stringify(extended),JSON.stringify(context),JSON.stringify(performance)]);
 return {day,created:rows.length===1,scene:signal.scene,counts:[signal.core.length,signal.extended.length]};
}
async function getExportRows({sql}={}){return readRows(sql||getSql(),ALL);}
async function updatePerformance({sql,now=new Date()}={}){
 const db=sql||getSql(),today=taiwanDay(now);
 // Only inspect the 45-day active evaluation window. Mature metrics are retained in archived rows.
 const minDate=new Date(new Date(today+'T00:00:00Z').getTime()-55*86400000).toISOString().slice(0,10);
 const rows=await db.query(ACTIVE,[minDate]);if(!rows.length)return {updated:0,studied:0};
 const first=rows[0].trade_date;
 const days=await db.query(`SELECT trade_date::text AS day,taiex_close::float8 AS index
 FROM (SELECT DISTINCT trade_date FROM market_daily_history WHERE trade_date >= $1::date AND trade_date <= $2::date) sessions
 LEFT JOIN market_dynamic_daily USING(trade_date) ORDER BY trade_date`,[first,today]);
 const calendar=days.map(r=>({day:r.day,index:numeric(r.index)}));
 const codes=[...new Set(rows.flatMap(row=>[...row.core,...row.extended].map(stockKey)))];
 const stockRows=codes.length?await db.query(`SELECT trade_date::text AS day,market,stock_code,close_price::float8 AS close,open_price::float8 AS open,high_price::float8 AS high,low_price::float8 AS low
 FROM market_daily_history WHERE trade_date >= $1::date AND trade_date <= $2::date AND (market||'|'||stock_code)=ANY($3::text[])
 ORDER BY trade_date,stock_code`,[first,today,codes]):[];
 const stockPrices=new Map();for(const r of stockRows){const k=stockKey(r);if(!stockPrices.has(k))stockPrices.set(k,new Map());stockPrices.get(k).set(r.day,{close:numeric(r.close),open:numeric(r.open),high:numeric(r.high),low:numeric(r.low)});}
 const states=await db.query(`SELECT DISTINCT ON(trade_date) trade_date::text AS day,regime FROM market_w3_run_daily
 WHERE trade_date >= $1::date AND trade_date <= $2::date AND model_version='W3-D.1.2' ORDER BY trade_date,computed_at DESC`,[first,today]);
 const w3=new Map(states.map(r=>[r.day,r.regime]));
 let updated=0;
 for(const row of rows){
   const performance=evaluateArchive(row,calendar,stockPrices,w3);
   const changed=JSON.stringify(performance)!==JSON.stringify(row.performance);
   if(!changed)continue;
   const out=await db.query(`UPDATE ${STORE} SET performance=$2::jsonb,evaluated_at=now()
     WHERE trade_date=$1::date AND performance IS DISTINCT FROM $2::jsonb RETURNING trade_date`,[row.trade_date,JSON.stringify(performance)]);
   updated+=out.length;
 }
 return {updated,studied:rows.length};
}

async function runDailyArchive({sql,now=new Date(),getSignal}={}){
 const db=sql||getSql();
 let archived=null,error=null;
 try{await ensureArchiveStore(db);archived=await archiveToday({sql:db,now,getSignal});}
 catch(e){error=String(e?.message||e);}
 let performance=null;try{performance=await updatePerformance({sql:db,now});}catch(e){error=[error,String(e?.message||e)].filter(Boolean).join('; ');}
 return {ok:!error,archived,performance,error,asOfDate:archiveDay(now)};
}
module.exports={HORIZONS,taiwanDay,archiveDay,validateSignal,evaluateArchive,summarize,getHistory,getPublishedDaily,getExportRows,ensureArchiveStore,archiveToday,updatePerformance,runDailyArchive};
