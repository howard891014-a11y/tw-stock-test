'use strict';
// Diagnostic projection of the existing S1/S3/S2 formula. Never alters selection or weights.
const {percentRanks,CONFIG}=require('./v4-stage3-first');
const n=v=>v===null||v===undefined||v===''||!Number.isFinite(Number(v))?null:Number(v);
const key=r=>`${r.market}|${r.stock_code}`;
const tagKey=r=>`${key(r)}|${r.tag_id}`;
const INPUT_FIELDS=['close_price','trade_value','avg_value20','ret3','ret5','ret20','taiex_ret5','relative_industry_ret5','flow5','sector_flow5','dflow5_3','delta_sector_flow','relative_gap20','sd20','ma20'];
const SERIES_QUERY=`WITH sessions AS (
 SELECT DISTINCT trade_date FROM market_daily_history WHERE trade_date <= $1::date ORDER BY trade_date DESC LIMIT 6
), selected AS (
 SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(market text,stock_code text,tag_id text)
)
SELECT s.trade_date::text AS day,k.market,k.stock_code,k.tag_id,
 p.close_price::float8 AS close,p.previous_close::float8 AS previous_close,p.trade_value::float8 AS trade_value,
 m.taiex_close::float8 AS taiex,f.raw_flow_5_pct::float8 AS flow5,
 t.raw_y_5_pct::float8 AS sector_ret5,t.flow_5_pct::float8 AS sector_flow5
FROM selected k CROSS JOIN sessions s
LEFT JOIN market_daily_history p ON p.trade_date=s.trade_date AND p.market=k.market AND p.stock_code=k.stock_code
LEFT JOIN market_dynamic_daily m ON m.trade_date=s.trade_date
LEFT JOIN market_business_xy2_stock_daily f ON f.trade_date=s.trade_date AND f.market=k.market AND f.stock_code=k.stock_code
LEFT JOIN market_business_xy2_topic_daily t ON t.trade_date=s.trade_date AND t.tag_id=k.tag_id
ORDER BY k.market,k.stock_code,s.trade_date`;
const pct=(a,b)=>a>0&&b>0?(b/a-1)*100:null;
async function loadSignalSeries(db,day,selected){
 const rows=await db.query(SERIES_QUERY,[day,JSON.stringify(selected.map(({market,stock_code,tag_id})=>({market,stock_code,tag_id})))]);
 const out=new Map();
 for(const r of rows){const k=key(r);if(!out.has(k))out.set(k,[]);out.get(k).push({day:r.day,close:n(r.close),previousClose:n(r.previous_close),tradeValue:n(r.trade_value),indexClose:n(r.taiex),flow5:n(r.flow5),sectorRet5:n(r.sector_ret5),sectorFlow5:n(r.sector_flow5)});}
 for(const [k,rows] of out){out.set(k,rows.map((r,i)=>({...r,returnPct:i?pct(rows[i-1].close,r.close):null,officialReturnPct:pct(r.previousClose,r.close),indexReturnPct:i?pct(rows[i-1].indexClose,r.indexClose):null,relativeReturnPct:i&&pct(rows[i-1].close,r.close)!==null&&pct(rows[i-1].indexClose,r.indexClose)!==null?pct(rows[i-1].close,r.close)-pct(rows[i-1].indexClose,r.indexClose):null})));}
 return out;
}
function buildDiagnostics(rows,selected,series=new Map(),context={}){
 const liquid=rows.filter(r=>n(r.avg_value20)>=CONFIG.minAvgTradeValue20&&n(r.trade_value)>=CONFIG.minTodayTradeValue&&['ret5','taiex_ret5','relative_industry_ret5','flow5','sector_flow5','dflow5_3','delta_sector_flow','relative_gap20'].every(f=>n(r[f])!==null));
 const inputs=[r=>n(r.ret5)-n(r.taiex_ret5),r=>n(r.relative_industry_ret5),r=>n(r.dflow5_3),r=>n(r.delta_sector_flow)];
 const ranks=inputs.map(f=>percentRanks(liquid.map(f)));const index=new Map(liquid.map((r,i)=>[tagKey(r),i]));
 return new Map(selected.map(r=>{
  const i=index.get(tagKey(r));if(i===undefined)throw Error('Selected stock missing from S2 rank universe');
  const [ps,pi,pf,pd]=ranks.map(a=>a[i]);
  const history=series.get(key(r))||[];const days=history.slice(-5);const returns=days.map(d=>d.returnPct);
  const complete=history.length===6&&returns.every(v=>v!==null);
  const differences=days.slice(1).map((d,i)=>d.returnPct===null||days[i].returnPct===null?null:d.returnPct-days[i].returnPct);
  const flowContinuity=field=>{const values=history.map(x=>x[field]);return values.length===6&&values.every(v=>v!==null)?values.slice(1).filter((v,i)=>v>values[i]).length:null;};
  const stock={...Object.fromEntries(INPUT_FIELDS.map(f=>[f,n(r[f])])),stockRelativeRet5:n(r.ret5)-n(r.taiex_ret5),ma20GapPct:pct(n(r.ma20),n(r.close_price)),volatilityRatio:n(r.ma20)>0?n(r.sd20)/n(r.ma20):null,
    strong:!!r.strong,emerging:!!r.emerging,scoreStrong:n(r.scoreStrong),scoreEmerging:n(r.scoreEmerging),
    selectedBranch:r.strong&&(!r.emerging||r.scoreStrong>=r.scoreEmerging)?'strong':'emerging',ps,pi,pf,pd,p20:n(r.p20),p3:n(r.p3),
    threshold:n(context.threshold),liquidTagCount:liquid.length,eligibleAfterStage3:n(context.eligibleAfterStage3),eligibleOldGate:n(context.eligibleOldGate),legacyMatchedSlots:n(context.legacyMatchedSlots),
    momentumPositiveDays:complete?returns.filter(v=>v>0).length:null,momentumAccelerationDays:complete?differences.filter(v=>v>0).length:null,
    momentumLastDayShare:complete&&returns.reduce((a,b)=>a+Math.abs(b),0)>0?returns.at(-1)/returns.reduce((a,b)=>a+Math.abs(b),0):null,
    stockFlowImprovingDays:flowContinuity('flow5'),sectorFlowImprovingDays:flowContinuity('sectorFlow5'),series:history};
  return [key(r),stock];
 }));
}
module.exports={INPUT_FIELDS,SERIES_QUERY,buildDiagnostics,loadSignalSeries};
