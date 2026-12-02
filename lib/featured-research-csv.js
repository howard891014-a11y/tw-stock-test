'use strict';
const {HORIZONS}=require('./featured-research-history');
const {INPUT_FIELDS}=require('./featured-diagnostics');
// One row per immutable signal stock; an empty-day row preserves OFF and genuine 0+0.
// Numeric fields keep full precision. Empty means unavailable, never zero.
const FACTORS=[...INPUT_FIELDS,'stockRelativeRet5','ma20GapPct','volatilityRatio','strong','emerging','selectedBranch','scoreStrong','scoreEmerging','ps','pi','pf','pd','p20','p3','threshold','liquidTagCount','eligibleAfterStage3','eligibleOldGate','legacyMatchedSlots','momentumPositiveDays','momentumAccelerationDays','momentumLastDayShare','stockFlowImprovingDays','sectorFlowImprovingDays'];
const SIGNAL_SERIES=['day','close','previousClose','tradeValue','indexClose','flow5','sectorRet5','sectorFlow5','returnPct','officialReturnPct','indexReturnPct','relativeReturnPct'];
const FORWARD=['day','open','high','low','close','indexClose','regime','fromSignalPct','fromEntryPct'];
const OUTCOME=['status','entryDate','exitDate','entryClose','exitClose','indexEntryClose','indexExitClose','returnPct','marketPct','excessPct','doubleSuccess','offExit'];
const base=['signal_date','archived_at','evaluated_at','scene','scenario','model_version','source_quality','diagnostics_schema','capture_kind','series_error','w3_risk_score','w3_warning','advance_ratio','tier','rank','market','stock_code','stock_name','tag_id','tag_name','score_100','ranking_score_raw','original_score_raw','up_score_raw','diagnostics_status'];
const headers=[...base,...FACTORS,...Array.from({length:6},(_,i)=>SIGNAL_SERIES.map(k=>`D${i-5}_${k}`)).flat(),...Array.from({length:22},(_,i)=>FORWARD.map(k=>`Tplus${i}_${k}`)).flat(),...HORIZONS.flatMap(h=>OUTCOME.map(k=>`H${h}_${k}`))];
function cell(v){if(v===null||v===undefined)return '';if(typeof v==='number')return Number.isFinite(v)?String(v):'';if(typeof v==='boolean')return v?'true':'false';let s=String(v);if(/^[\s\uFEFF]*[=+\-@]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
function makeCsv(rows){
 const lines=[headers.join(',')];
 for(const r of rows){
  const stocks=[...(r.core||[]).map(x=>({...x,tier:'core'})),...(r.extended||[]).map(x=>({...x,tier:'extended'}))];
  for(const stock of stocks.length?stocks:[{tier:'none'}]){
   const d=stock.diagnostics,c=r.signal_context||{},out=r.performance?.items?.find(x=>x.market===stock.market&&x.stock_code===stock.stock_code),score=stock.s2r3Score;
   const row=[r.trade_date,r.archived_at instanceof Date?r.archived_at.toISOString():r.archived_at,r.evaluated_at instanceof Date?r.evaluated_at.toISOString():r.evaluated_at,r.scene,r.scenario,r.model_version,r.source_quality,c.schema,c.captureKind,c.sourceQuality?.diagnosticSeriesError,c.w3RiskScore,c.w3Warning,c.advanceRatio,stock.tier,stock.rank,stock.market,stock.stock_code,stock.stock_name,stock.tag_id,stock.tag_name,typeof score==='number'?score*100:null,score,stock.originalScore,stock.upScore,d?(d.series?.length===6&&d.series.slice(-5).every(x=>x.returnPct!==null&&x.flow5!==null&&x.sectorFlow5!==null)?'captured':'partial_series'):stock.tier==='none'?'no_picks':'legacy_missing'];
   row.push(...FACTORS.map(k=>d?.[k]));
   // A partial series may be shorter on legacy/missing inputs; align by actual frozen order, right edge is D.
   const history=d?.series||[];for(let i=0;i<6;i++){const day=history[i-(6-history.length)];row.push(...SIGNAL_SERIES.map(k=>day?.[k]));}
   for(let i=0;i<22;i++){const day=out?.path?.find(x=>x.session===i);row.push(...FORWARD.map(k=>day?.[k]));}
   for(const h of HORIZONS)row.push(...OUTCOME.map(k=>out?.horizons?.[h]?.[k]));
   lines.push(row.map(cell).join(','));
  }
 }
 return '\uFEFF'+lines.join('\r\n')+'\r\n';
}
module.exports={makeCsv,headers};
