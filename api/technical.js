import mopsEps from '../lib/mops-quarterly-eps.js';
import {validTradingBars} from '../lib/valid-trading-bars.js';
import officialDaily from '../lib/technical-official-daily.js';
const UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36';
const HEADERS={'user-agent':UA,'accept':'application/json,text/plain,*/*'};

function num(x){if(x===null||x===undefined||x==='')return null;x=Number(x);return Number.isFinite(x)?x:null}
function avg(a){const x=a.filter(Number.isFinite);return x.length?x.reduce((s,v)=>s+v,0)/x.length:null}
function sma(a,n){return a.length>=n?avg(a.slice(-n)):null}
function std(a,n){if(a.length<n)return null;const x=a.slice(-n),m=avg(x);return Math.sqrt(x.reduce((s,v)=>s+(v-m)**2,0)/n)}
function emaSeries(a,n){if(!a.length)return[];const k=2/(n+1),out=[a[0]];for(let i=1;i<a.length;i++)out.push(a[i]*k+out[i-1]*(1-k));return out}
function rsi(a,n=14){if(a.length<=n)return null;let g=0,l=0;for(let i=a.length-n;i<a.length;i++){const d=a[i]-a[i-1];if(d>0)g+=d;else l-=d}if(l===0)return 100;const rs=(g/n)/(l/n);return 100-(100/(1+rs))}
function pct(a,b){return Number.isFinite(a)&&Number.isFinite(b)&&b!==0?(a/b-1)*100:null}
function round(x,d=2){return Number.isFinite(x)?Number(x.toFixed(d)):null}
function yahooSymbol(q,market){let s=String(q||'').trim().toUpperCase();if(/^[0-9]{4,6}$/.test(s))s+=String(market||'').includes('上櫃')?'.TWO':'.TW';return s}
function codeOf(v){return String(v||'').trim().toUpperCase().replace(/\.(?:TW|TWO)$/i,'')}
function marketSymbols(code,market){
  const m=String(market||'');
  if(m.includes('上櫃'))return [`${code}.TWO`,`${code}.TW`];
  if(m.includes('上市'))return [`${code}.TW`,`${code}.TWO`];
  return [`${code}.TW`,`${code}.TWO`];
}
async function fetchJson(url){const r=await fetch(url,{headers:HEADERS,redirect:'follow'});if(!r.ok)throw new Error(`Yahoo HTTP ${r.status}`);return r.json()}
function yahooTradeDate(ts,meta={}){
  const n=Number(ts),offset=Number(meta?.gmtoffset);if(!Number.isFinite(n))return '';
  return new Date((n+(Number.isFinite(offset)?offset:0))*1000).toISOString().slice(0,10);
}
async function chart(symbol){
  const now=Math.floor(Date.now()/1000),period2=now+2*86400,period1=now-Math.round(370*86400);
  const attempts=await Promise.allSettled(['query1.finance.yahoo.com','query2.finance.yahoo.com'].map(async host=>{
    const u=`https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&period1=${period1}&period2=${period2}&events=history&includeAdjustedClose=true`;
    const j=await fetchJson(u),r=j?.chart?.result?.[0];if(!r?.timestamp?.length)throw new Error(j?.chart?.error?.description||'Yahoo 無歷史資料');return r;
  }));
  const good=attempts.filter(x=>x.status==='fulfilled').map(x=>x.value);
  if(good.length)return good.sort((a,b)=>Number(b.timestamp?.at?.(-1)||0)-Number(a.timestamp?.at?.(-1)||0))[0];
  const failed=attempts.find(x=>x.status==='rejected');throw failed?.reason||new Error('Yahoo 歷史資料取得失敗');
}
async function fetchChart(symbol,period1,period2){
  const url=`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&period1=${period1}&period2=${period2}&includePrePost=false&events=div%2Csplits`;
  const j=await fetchJson(url),x=j?.chart?.result?.[0];
  if(!x?.timestamp?.length)throw Error(`Yahoo ${symbol} 無歷史資料`);
  const q=x.indicators?.quote?.[0]||{},adj=x.indicators?.adjclose?.[0]?.adjclose||[];
  const rows=[];
  for(let i=0;i<x.timestamp.length;i++){
    const close=num(q.close?.[i]);
    if(close===null)continue;
    const ts=Number(x.timestamp[i]);
    rows.push({timestamp:ts,date:yahooTradeDate(ts,x.meta||{}),open:num(q.open?.[i]),high:num(q.high?.[i]),low:num(q.low?.[i]),close,adjClose:num(adj[i]),volume:num(q.volume?.[i])});
  }
  return {symbol,rows,meta:x.meta||{}};
}
async function firstChart(symbols,period1,period2){let last=null;for(const s of symbols){try{return await fetchChart(s,period1,period2)}catch(e){last=e}}throw last||Error('Yahoo 歷史資料取得失敗')}

async function withLatestOfficialClose(rows,code,market){
  // Yahoo can lag a finished TWSE/TPEx session by a trading day. Read at most
  // ten already-imported official bars from Neon; never force an extra update.
  try{
    const {default:db}=await import('../lib/db.js');
    const sql=db.getSql();
    const result=await officialDaily.mergeOfficialDailyBars(rows,{code,market,sql});
    return {...result,rows:validTradingBars(result.rows)};
  }catch{return {rows,added:0,source:'Yahoo Finance'};}
}
async function handleHistory(req,res){
  const code=codeOf(req.query.q||req.query.code||req.query.symbol),market=String(req.query.market||'');
  if(!/^\d{4,6}$/.test(code))return res.status(400).json({ok:false,error:'股票代碼格式錯誤'});
  try{
    const now=Math.floor(Date.now()/1000),period2=now+86400,period1=now-Math.round(5.35*365.25*86400);
    const stockPromise=firstChart(marketSymbols(code,market),period1,period2);
    const benchmarkSymbols=market.includes('上櫃')?['^TWOII','^TWII']:['^TWII'];
    const benchmarkPromise=firstChart(benchmarkSymbols,period1,period2).catch(()=>null);
    const [stock,benchmark]=await Promise.all([stockPromise,benchmarkPromise]);
    const cutoff=now-Math.round(5*365.25*86400);
    const yahooStockRows=validTradingBars(stock.rows.filter(x=>Number(x.timestamp)>=cutoff));
    const official=await withLatestOfficialClose(yahooStockRows,code,market);
    const stockRows=official.rows;
    // An index may legitimately omit volume, so match it to confirmed stock sessions
    // instead of classifying a 0-volume index row as a traded session.
    const stockTradingDates=new Set(stockRows.map(x=>x.date));
    const benchmarkRows=benchmark?validTradingBars((benchmark.rows||[]).filter(x=>Number(x.timestamp)>=cutoff),{requireVolume:false})
      .filter(x=>stockTradingDates.has(x.date)):[];
    res.setHeader('Cache-Control',String(req.query?.refresh||'')==='1'?'no-store':'public, s-maxage=21600, stale-while-revalidate=86400');
    return res.status(200).json({ok:true,source:official.source,officialBarsAdded:official.added,code,market,symbol:stock.symbol,windowYears:5,updatedAt:new Date().toISOString(),history:stockRows,benchmark:benchmark?{symbol:benchmark.symbol,history:benchmarkRows}:null});
  }catch(e){
    return res.status(502).json({ok:false,error:e?.message||'五年歷史資料取得失敗'});
  }
}



const FUND_TYPES=[
  'quarterlyDilutedEPS','quarterlyBasicEPS','quarterlyTotalRevenue','quarterlyOperatingRevenue',
  'quarterlyGrossProfit','quarterlyOperatingIncome','quarterlyTotalOperatingIncomeAsReported',
  'quarterlyNetIncome','quarterlyNetIncomeCommonStockholders'
];
function rawReported(x){const v=x?.reportedValue?.raw??x?.raw??null;return num(v)}
function quarterLabel(date){const m=String(date||'').match(/^(\d{4})-(\d{2})/);if(!m)return String(date||'');return `${m[1]} Q${Math.ceil(Number(m[2])/3)}`}
async function fetchFundamentalSeries(symbol,period1,period2){
  const qs=FUND_TYPES.map(x=>`type=${encodeURIComponent(x)}`).join('&');
  let last=null;
  for(const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com']){
    try{
      const url=`https://${host}/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(symbol)}?symbol=${encodeURIComponent(symbol)}&${qs}&period1=${period1}&period2=${period2}&padTimeSeries=true`;
      const r=await fetch(url,{headers:{...HEADERS,'origin':'https://finance.yahoo.com','referer':`https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}/financials/`},redirect:'follow'});
      if(!r.ok)throw new Error(`Yahoo fundamentals HTTP ${r.status}`);
      const j=await r.json(),result=j?.timeseries?.result||[];
      if(!Array.isArray(result)||!result.length)throw new Error('Yahoo fundamentals 無資料');
      const map=new Map();
      for(const block of result){
        for(const key of FUND_TYPES){
          const arr=Array.isArray(block?.[key])?block[key]:[];
          for(const item of arr){
            const date=String(item?.asOfDate||item?.reportedDate||'').slice(0,10);if(!date)continue;
            if(!map.has(date))map.set(date,{date});
            const v=rawReported(item);if(v!==null)map.get(date)[key]=v;
          }
        }
      }
      const rows=[...map.values()].sort((a,b)=>a.date.localeCompare(b.date)).map(x=>{
        const eps=num(x.quarterlyDilutedEPS)??num(x.quarterlyBasicEPS),revenue=num(x.quarterlyTotalRevenue)??num(x.quarterlyOperatingRevenue),
          grossProfit=num(x.quarterlyGrossProfit),operatingIncome=num(x.quarterlyOperatingIncome)??num(x.quarterlyTotalOperatingIncomeAsReported),
          netIncome=num(x.quarterlyNetIncome)??num(x.quarterlyNetIncomeCommonStockholders);
        return {period:quarterLabel(x.date),date:x.date,eps,revenue,grossProfit,operatingIncome,netIncome,
          grossMargin:revenue&&grossProfit!==null?round(grossProfit/revenue*100):null,
          operatingMargin:revenue&&operatingIncome!==null?round(operatingIncome/revenue*100):null};
      }).filter(x=>[x.eps,x.revenue,x.grossProfit,x.operatingIncome,x.netIncome].some(Number.isFinite));
      if(!rows.length)throw new Error('Yahoo fundamentals 無可用季度資料');
      return {symbol,rows};
    }catch(e){last=e}
  }
  throw last||new Error('Yahoo fundamentals 取得失敗');
}
async function handleFundamentals(req,res){
  const code=codeOf(req.query.q||req.query.code||req.query.symbol),market=String(req.query.market||'');
  if(!/^\d{4,6}$/.test(code))return res.status(400).json({ok:false,error:'股票代碼格式錯誤'});
  try{
    const researchLong=String(req.query?.research||'')==='long';
    const batchOffset=researchLong?Math.max(0,Math.min(16,Math.floor(Number(req.query?.offset)||0))):0;
    const now=Math.floor(Date.now()/1000),period2=now+86400,period1=now-Math.round((researchLong?6.25:3.5)*365.25*86400);
    let data=null,last=null;
    for(const s of marketSymbols(code,market)){
      try{data=await fetchFundamentalSeries(s,period1,period2);break}
      catch(e){last=e}
    }
    const yahooRows=data?.rows?.slice(researchLong?-24:-12).reverse()||[];
    const officialPeriod=String(req.query?.period||'').trim();
    const target=mopsEps.reportPeriod(officialPeriod)
      ? officialPeriod
      : (yahooRows[0]?.period||'');
    const newestTarget=mopsEps.reportPeriod(target);
    // 研究模式第二批只讀較早8季：每次伺服端最多補一批，避免20季同時打MOPS超時。
    const oldPeriods=[];if(newestTarget){let p={...newestTarget};for(let k=0;k<=batchOffset;k++){oldPeriods.push(p);p=mopsEps.priorQuarter(p.year,p.quarter)}}
    const historicalTarget=researchLong&&batchOffset?oldPeriods[batchOffset]:null;
    const effectiveTarget=historicalTarget?`${historicalTarget.year}Q${historicalTarget.quarter}`:target;
    const targetInfo=mopsEps.reportPeriod(effectiveTarget);
    const recentEps=yahooRows.filter(x=>Number.isFinite(x.eps)).length;
    const recentRevenue=yahooRows.filter(x=>Number.isFinite(x.revenue)&&x.revenue>0).length;
    let mops={rows:[],attempted:false,reason:'historical EPS already sufficient'};
    if(targetInfo&&(researchLong?(recentEps<16||recentRevenue<16):(!mopsEps.epsPairReady(yahooRows,targetInfo)||recentEps<8))){
      mops=await mopsEps.supplementMissingEps({code,period:effectiveTarget,rows:yahooRows,includeRevenue:researchLong});
    }
    const merged=new Map();
    for(const x of yahooRows){const p=mopsEps.reportPeriod(x.period);if(p)merged.set(mopsEps.quarterKey(p.year,p.quarter),x);}
    for(const x of mops.rows||[]){
      const p=mopsEps.reportPeriod(x.period),key=p?mopsEps.quarterKey(p.year,p.quarter):'';
      if(!key)continue;
      const old=merged.get(key)||{};
      // If Yahoo lacks quarterly EPS, fill it with the MOPS single-quarter result.
      // Do not replace Yahoo revenue/margin series or mix YTD with quarterly EPS.
      merged.set(key,{...x,...old,eps:Number.isFinite(old.eps)?old.eps:x.eps,
        epsSource:Number.isFinite(old.eps)?'Yahoo Finance':x.epsSource,
        revenue:Number.isFinite(old.revenue)&&old.revenue>0?old.revenue:x.revenue,
        revenueSource:Number.isFinite(old.revenue)&&old.revenue>0?'Yahoo Finance':x.revenueSource});
    }
    const quarters=[...merged.values()].sort((a,b)=>{
      const x=mopsEps.reportPeriod(a.period),y=mopsEps.reportPeriod(b.period);
      return (y?.year*10+y?.quarter||0)-(x?.year*10+x?.quarter||0);
    }).slice(0,researchLong?24:12);
    if(!quarters.length)throw last||new Error('Yahoo 與官方歷史EPS皆無可用資料');
    const coverage={eps:quarters.filter(x=>Number.isFinite(x.eps)).length,
      revenue:quarters.filter(x=>Number.isFinite(x.revenue)).length,
      grossMargin:quarters.filter(x=>Number.isFinite(x.grossMargin)).length,
      operatingMargin:quarters.filter(x=>Number.isFinite(x.operatingMargin)).length,
      epsYoyReady:targetInfo?mopsEps.epsPairReady(quarters,targetInfo):false,
      epsQoqReady:targetInfo?mopsEps.numericEpsByKey(quarters).has(mopsEps.quarterKey(targetInfo.year,targetInfo.quarter)) && mopsEps.numericEpsByKey(quarters).has(mopsEps.quarterKey(targetInfo.quarter===1?targetInfo.year-1:targetInfo.year,targetInfo.quarter===1?4:targetInfo.quarter-1)):false,
      targetPeriod:target||null};
    // Research payload is stock-specific and incomplete history must not become six-hour CDN truth.
    res.setHeader('Cache-Control',researchLong?'no-store':coverage.epsYoyReady&&coverage.epsQoqReady&&coverage.eps>=5?'public, s-maxage=21600, stale-while-revalidate=21600':'no-store');
    return res.status(200).json({ok:true,source:[data?'Yahoo Finance fundamentals-timeseries':'',
      (mops.rows?.length||0)?'MOPS官方歷史EPS':''].filter(Boolean).join('＋'),
      code,market,symbol:data?.symbol||null,updatedAt:new Date().toISOString(),
      quarters,coverage,historyResearch:researchLong?{periodYears:6.25,offset:batchOffset,source:'原版Yahoo季度+MOPS官方歷史季度EPS，僅用於V4.3研究，不寫入正式基本面'}:null,epsSupplement:{attempted:mops.attempted,filled:mops.filled||0,reason:mops.reason}});
  }catch(e){return res.status(502).json({ok:false,error:e?.message||'長期基本面資料取得失敗'})}
}

async function handleTechnical(req,res){
  const q=req.query?.q,market=req.query?.market||'';
  if(!q)return res.status(400).json({ok:false,error:'缺少股票代碼'});
  const symbol=yahooSymbol(q,market),r=await chart(symbol),ts=r.timestamp||[],z=r.indicators?.quote?.[0]||{};
  const yahooRows=validTradingBars(ts.map((t,i)=>({date:yahooTradeDate(t,r.meta||{}),open:num(z.open?.[i]),high:num(z.high?.[i]),low:num(z.low?.[i]),close:num(z.close?.[i]),volume:num(z.volume?.[i])})));
  const official=await withLatestOfficialClose(yahooRows,codeOf(q),market);
  const watchAsOf=String(req.query?.watchAsOf||'');
  const rows=/^\d{4}-\d{2}-\d{2}$/.test(watchAsOf)?official.rows.filter(x=>x.date<=watchAsOf):official.rows;
  // Keep all calculation inputs anchored to the last *actually traded* daily bar;
  // do not allow holiday/placeholder Yahoo bars to shift MA, MACD, Bollinger or volume. 
  if(rows.length<60)throw new Error('Yahoo 歷史資料不足 60 個交易日');
  const c=rows.map(x=>x.close),v=rows.map(x=>x.volume),last=c.at(-1),ma5=sma(c,5),ma10=sma(c,10),ma20=sma(c,20),ma60=sma(c,60);
  const sd20=std(c,20),upper=ma20+2*sd20,lower=ma20-2*sd20,bw=ma20?((upper-lower)/ma20)*100:null;
  const e12=emaSeries(c,12),e26=emaSeries(c,26),dif=e12.map((x,i)=>x-e26[i]),signal=emaSeries(dif.slice(25),9),difLast=dif.at(-1),sigLast=signal.at(-1),hist=difLast-sigLast;
  const vol5=sma(v,5),vol20=sma(v,20),volRatio=vol20?v.at(-1)/vol20:null;
  const recent60=rows.slice(-60),high60=Math.max(...recent60.map(x=>x.high??x.close)),low60=Math.min(...recent60.map(x=>x.low??x.close));
  const bias5=pct(last,ma5),bias10=pct(last,ma10),bias20=pct(last,ma20),bias60=pct(last,ma60);
  const maOrder=last>ma5&&ma5>ma10&&ma10>ma20&&ma20>ma60?'多頭排列':last<ma5&&ma5<ma10&&ma10<ma20&&ma20<ma60?'空頭排列':'均線交錯';
  const prev=rows.at(-2),dayPct=prev?.close?pct(last,prev.close):0;
  let maScore=50,maState='整理',maTone='neutral';
  const above=[ma5,ma10,ma20,ma60].filter(x=>last>x).length;if(maOrder==='多頭排列'){maScore=90;maState='強勢';maTone='good'}else if(maOrder==='空頭排列'){maScore=15;maState='弱勢';maTone='bad'}else if(above>=3){maScore=70;maState='偏多';maTone='good'}else if(above<=1){maScore=35;maState='偏空';maTone='bad'}
  const maConclusion=maOrder==='多頭排列'?'股價與均線呈多頭排列':maOrder==='空頭排列'?'股價與均線呈空頭排列':above>=3?'股價站上多數均線，短線偏多':above<=1?'股價跌破多數均線，短線偏弱':'均線交錯，方向尚未明確';
  let bollPos='中軌附近';if(last>=upper)bollPos='上軌以上';else if(last>ma20)bollPos='中上軌';else if(last<=lower)bollPos='下軌以下';else if(last<ma20)bollPos='中下軌';
  let bollScore=55,bollState='中性',bollTone='watch';if(last>=upper){bollScore=82;bollState='強勢';bollTone='good'}else if(last>ma20){bollScore=68;bollState='偏多';bollTone='good'}else if(last<=lower){bollScore=20;bollState='弱勢';bollTone='bad'}else if(last<ma20){bollScore=40;bollState='偏空';bollTone='bad'}
  const bollConclusion=`位於${bollPos}，帶寬${bw<12?'收縮':bw>25?'擴張':'正常'}`;
  let biasState='正常',biasTone='good';const ab=Math.abs(bias20??0);if(ab>10){biasState=bias20>0?'過熱':'超跌';biasTone='bad'}else if(ab>5){biasState=bias20>0?'偏高':'偏低';biasTone='watch'}const biasConclusion=`20MA乖離 ${round(bias20)}%，${biasState==='正常'?'與均線距離正常':biasState}`;
  let volScore=55,volState='健康',volTone='good',volConclusion='量能正常';if(volRatio>=1.5&&dayPct>0){volScore=85;volState='強勢';volConclusion='放量上漲，量價配合'}else if(volRatio>=1.5&&dayPct<0){volScore=20;volState='危險';volTone='bad';volConclusion='放量下跌，賣壓偏重'}else if(volRatio<0.7){volScore=50;volState='量縮';volTone='watch';volConclusion=dayPct>=0?'量縮上漲，追價力道有限':'量縮整理，賣壓未明顯放大'}else{volConclusion=dayPct>=0?'量價正常，未見異常爆量':'量能正常，短線回檔'}
  let trendScore=55,trendState='中性',trendTone='watch',trendConclusion='位於60日區間中段';const fh=pct(last,high60),fl=pct(last,low60);if(fh>=-3){trendScore=82;trendState='接近前高';trendTone='good';trendConclusion='接近60日高點，留意突破'}else if(fh>=-10){trendScore=70;trendState='偏強';trendTone='good';trendConclusion='位於60日區間上緣'}else if(fl<=8){trendScore=30;trendState='接近低點';trendTone='bad';trendConclusion='接近60日低點，留意支撐'}
  const rv=rsi(c,14);let momScore=55,momState='中性',momTone='watch';if(rv>=60&&hist>0){momScore=80;momState='偏多';momTone='good'}else if(rv<40&&hist<0){momScore=25;momState='偏空';momTone='bad'}else if(hist>0){momScore=65;momState='偏多';momTone='good'}else if(hist<0){momScore=40;momState='偏弱';momTone='bad'}const momConclusion=`RSI ${round(rv)}，MACD柱狀體${hist>=0?'為正':'為負'}`;
  const score=Math.round(maScore*.30+bollScore*.25+volScore*.25+momScore*.20);let overallState='整理',overallTone='watch';if(score>=80){overallState='強勢';overallTone='good'}else if(score>=65){overallState='偏多';overallTone='good'}else if(score<35){overallState='弱勢';overallTone='bad'}else if(score<50){overallState='偏空';overallTone='bad'}
  const headline=`${maState==='偏多'||maState==='強勢'?'均線有支撐':'均線仍需確認'}，${volConclusion}，${trendConclusion}`;const summary=`目前技術面${overallState}；${maConclusion}，${bollConclusion}，${volConclusion}。${trendConclusion}，動能${momState}。`;
  res.setHeader('Cache-Control',String(req.query?.refresh||'')==='1'?'no-store':'public, s-maxage=300, stale-while-revalidate=600');
  return res.status(200).json({ok:true,source:official.source,officialBarsAdded:official.added,symbol,updatedAt:rows.at(-1).date,count:rows.length,latest:rows.at(-1),ma:{ma5:round(ma5),ma10:round(ma10),ma20:round(ma20),ma60:round(ma60),order:maOrder,bias20:round(bias20)},bias:{ma5:round(bias5),ma10:round(bias10),ma20:round(bias20),ma60:round(bias60)},bollinger:{middle:round(ma20),upper:round(upper),lower:round(lower),bandwidth:round(bw),position:bollPos},volume:{current:round(v.at(-1),0),avg5:round(vol5,0),avg20:round(vol20,0),ratio20:round(volRatio)},trend:{high60:round(high60),low60:round(low60),fromHigh60Pct:round(pct(last,high60)),fromLow60Pct:round(pct(last,low60))},momentum:{rsi14:round(rv),macd:round(difLast),signal:round(sigLast),histogram:round(hist)},analysis:{overall:{state:overallState,tone:overallTone,score,headline,summary},ma:{state:maState,tone:maTone,conclusion:maConclusion},bollinger:{state:bollState,tone:bollTone,conclusion:bollConclusion},bias:{state:biasState,tone:biasTone,conclusion:biasConclusion},volume:{state:volState,tone:volTone,conclusion:volConclusion},trend:{state:trendState,tone:trendTone,conclusion:trendConclusion},momentum:{state:momState,tone:momTone,conclusion:momConclusion}},history:rows.slice(-120)});
}

export default async function handler(req,res){
  try{
    const mode=String(req.query?.mode||'').toLowerCase();
    if(mode==='history')return await handleHistory(req,res);
    if(mode==='fundamentals')return await handleFundamentals(req,res);
    return await handleTechnical(req,res);
  }catch(e){
    return res.status(500).json({ok:false,error:e?.message||'技術資料取得失敗'});
  }
}

// v2.7.0.40: shared server-side access guard; pre-existing handler is unchanged.
module.exports=require('../lib/access-server').protectApi(module.exports);
