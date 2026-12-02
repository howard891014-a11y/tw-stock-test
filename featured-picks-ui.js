'use strict';
/** UI-only adapter. It does not fetch or fabricate stock selections.
 * Explicit real, dated results can be passed using:
 * window.StockZoneFeatured.render(verifiedFivePlusFiveResult);
 * This is intentionally NOT a market-price data feed, nor an auto-trading API.
 */
(function(){
  const $ = id=>document.getElementById(id);
  const allowed=new Set(['OFF','WARNING','ON_BROAD','ON_NARROW']);
  const key = r=>`${String(r.market)}|${String(r.stock_code)}`;
  const reset=()=>{
    const b=$('szFeaturedBadge');if(b)b.textContent='尚未同步';
    for(const [id,text] of [['szFeaturedCoreCount','-- / 5'],['szFeaturedExtendedCount','-- / 5'],['szFeaturedDate','選股日期：--'],['szFeaturedState','市場狀態：--'],['szFeaturedVersion','研究模型：尚未接入']]){
      const el=$(id);if(el)el.textContent=text;
    }
  };
  function addText(tag,clazz,text){const e=document.createElement(tag);if(clazz)e.className=clazz;e.textContent=String(text);return e;}
  const number=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
  const fmt=(v,d=2)=>number(v)?Number(v).toFixed(d):'缺資料';
  const score=v=>number(v)?(Number(v)*100).toFixed(1):'—';
  function reasons(item){
    const details=addText('div','sz-featured-reasons',''),d=item.diagnostics;
    if(!d){details.append(addText('p','','此為舊版封存，當時未保存選股因子，無法還原真實原因。'));return details;}
    const lines=[
      ['入選產業',item.tag_name||item.tag_id||'缺資料'],
      ['第一階段',`${d.strong?'強勢型通過':''}${d.strong&&d.emerging?'、':''}${d.emerging?'轉強型通過':''}；成交金額 ${number(d.trade_value)?fmt(d.trade_value/1e8)+' 億':'缺資料'}，20日均額 ${number(d.avg_value20)?fmt(d.avg_value20/1e8)+' 億':'缺資料'}`],
      ['第三階段','通過原版 S3 低波動篩除；SD20/MA20 '+(number(d.volatilityRatio)?fmt(d.volatilityRatio*100)+'%':'缺資料')],
      ['第二階段',`採用${d.selectedBranch==='strong'?'強勢型':'轉強型'}；強勢 ${score(d.scoreStrong)}／轉強 ${score(d.scoreEmerging)}；資格線 ${score(d.threshold)} 分`],
      ['四項因子百分位',`個股相對漲幅 ${score(d.ps)}、產業相對漲幅 ${score(d.pi)}、個股資金改善 ${score(d.pf)}、產業資金改善 ${score(d.pd)}`],
      ['個股動能',`3日 ${fmt(d.ret3)}%、5日 ${fmt(d.ret5)}%、20日 ${fmt(d.ret20)}%、MA20乖離 ${fmt(d.ma20GapPct)}%`],
      ['產業及法人',`產業相對5日 ${fmt(d.relative_industry_ret5)}%；個股資金 ${fmt(d.flow5)}、改善 ${fmt(d.dflow5_3)}；產業資金 ${fmt(d.sector_flow5)}、改善 ${fmt(d.delta_sector_flow)}`],
      ['研究觀察（不參與評分）',`近5日上漲 ${d.momentumPositiveDays??'—'} 日，漲幅逐日增加 ${d.momentumAccelerationDays??'—'} 次；個股／產業資金改善 ${d.stockFlowImprovingDays??'—'}／${d.sectorFlowImprovingDays??'—'} 次`],
      ['近5日漲幅', (d.series||[]).slice(-5).map(x=>`${x.day} ${fmt(x.returnPct)}%`).join('、')||'缺資料']
    ];
    for(const [label,value] of lines){const line=addText('p','','');line.append(addText('b','',label+'：'),document.createTextNode(value));details.append(line);}
    return details;
  }
  function draw(list,id,empty){const host=$(id);if(!host)return;host.replaceChildren();
    if(list.length===0){host.append(addText('p','sz-featured-empty',empty));return;}
    for(const item of list){
      const detail=addText('details','sz-featured-detail','');
      const row=addText('summary','sz-featured-stock','');
      row.append(addText('span','sz-featured-rank',String(item.rank||'—')));
      const title=addText('div','sz-featured-name','');
      title.append(addText('b','',item.stock_name||item.stock_code));
      title.append(addText('small','',`${item.stock_code} · ${item.market||'市場未載入'} · 點開原因`));
      row.append(title,addText('span','sz-featured-score',score(item.s2r3Score)+' 分'));
      detail.append(row,reasons(item));host.append(detail);
    }
  }
  function render(payload){
    if(!payload||!allowed.has(payload.scene)||!/^\d{4}-\d{2}-\d{2}$/.test(String(payload.asOfDate||'')))
      throw Error('Expected verified asOfDate and frozen W3 four-state scene');
    const core=payload.core,extended=payload.extended;
    if(!Array.isArray(core)||!Array.isArray(extended)||core.length>5||extended.length>5||
       (payload.scene==='OFF'&&(core.length||extended.length)) || (core.length<5&&extended.length>0))
      throw Error('Invalid 5+5 payload; OFF must return 0+0 and EXTENDED follows full CORE');
    const keys=new Set();
    for(const r of [...core,...extended]){if(!r.stock_code||!r.market||keys.has(key(r)))throw Error('Missing or duplicate market+stock_code in 5+5 payload');keys.add(key(r));}
    $('szFeaturedBadge').textContent=payload.scene==='OFF'?'停止推薦':'研究候選';
    $('szFeaturedDate').textContent='選股日期：'+payload.asOfDate;
    $('szFeaturedState').textContent='市場狀態：'+({'OFF':'防禦','WARNING':'預警','ON_BROAD':'偏多・廣度強','ON_NARROW':'偏多・廣度弱'}[payload.scene]);
    $('szFeaturedVersion').textContent='模型：'+({'original_all':'V4-R1 基準','early_frozen_warn_up':'S2-R3 預警研究','posthoc_narrow_warning_up':'四狀態探索'}[payload.scenario]||'來源需確認');
    $('szFeaturedCoreCount').textContent=core.length+' / 5';
    $('szFeaturedExtendedCount').textContent=extended.length+' / 5';
    draw(core,'szFeaturedCoreList',payload.scene==='OFF'?'空頭環境防禦中，今天不推薦。':'今日無符合推薦名額的股票。');
    draw(extended,'szFeaturedExtendedList',payload.scene==='OFF'?'OFF防禦中，今天不延伸。':'無符合延伸品質門檻的股票。');
    $('szFeaturedNote').textContent='此區顯示T日研究訊號，不是當下即時股價；延伸只供觀察，不自動下單。模擬交易進出場、OFF隔日開盤清倉及手續費另行驗證。';
  }
  const CACHE_KEY='sz-featured-published-v2714';
  let cached=null,lastAttemptSlot=null,pending=null;
  function clock(){
    const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());
    const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));const day=`${p.year}-${p.month}-${p.day}`,hour=Number(p.hour),minute=Number(p.minute);
    return {day,slot:day+'|'+(hour>=22||hour<2?`${hour}:${Math.floor(minute/20)}`:'day')};
  }
  function readCache(){if(cached)return cached;try{cached=JSON.parse(localStorage.getItem(CACHE_KEY)||'null');}catch{}return cached;}
  function writeCache(value){cached=value;try{localStorage.setItem(CACHE_KEY,JSON.stringify(value));}catch{}}
  function showPublished(payload,local=false){
    render(payload);
    const badge=$('szFeaturedBadge'),note=$('szFeaturedNote'),today=clock().day;
    if(badge)badge.textContent=(payload.asOfDate===today?'已封存':'最近封存 '+payload.asOfDate)+(local?' · 本機':'');
    if(note)note.textContent=`選股日 ${payload.asOfDate}；${payload.asOfDate===today?'當日已封存':'顯示最近一次已封存名單，不代表今日已同步'}。${payload.sourceQuality?.status==='NEON_RECONSTRUCTION_PARITY_MISMATCH_CONFIRMED'?'Neon 重建特徵與原研究版不一致；不可視為已驗證原版回測。':''} 研究觀察不等於自動交易。`;
  }
  async function load(force=false){
    if(pending)return pending;
    const {slot}=clock(),saved=readCache(),badge=$('szFeaturedBadge'),note=$('szFeaturedNote');
    if(saved?.payload?.available){try{showPublished(saved.payload,true);}catch{cached=null;}}
    if(!force&&(saved?.slot===slot||lastAttemptSlot===slot)){if(saved?.payload&&!saved.payload.available&&note)note.textContent=saved.payload.reason||'尚無已封存選股。';return saved?.payload||null;}
    lastAttemptSlot=slot;
    if(badge&&!saved?.payload?.available)badge.textContent='讀取每日封存快照';
    pending=(async()=>{
      try{
        const response=await fetch('/api/capital-flow?view=featured',{cache:'no-store'});
        const payload=await response.json();
        if(!response.ok||!payload.ok)throw Error(payload.error||'無法讀取封存快照');
        if(!payload.available){if(!saved?.payload?.available){reset();if(note)note.textContent=payload.reason||'尚無已封存選股。';}writeCache({slot,payload:saved?.payload?.available?saved.payload:payload});return null;}
        showPublished(payload);writeCache({slot,payload});return payload;
      }catch(e){
        if(saved?.payload?.available){if(note)note.textContent+=`｜更新失敗：${String(e.message||e)}。保留原快照。`;}
        else{reset();if(note)note.textContent='封存快照暫不可用：'+String(e.message||e);}
        return null;
      }finally{pending=null;}
    })();return pending;
  }

  let historyData=null,historyPending=null;
  const historyHorizon=()=>String($('szFeaturedHistoryHorizon')?.value||'10');
  function renderHistory(){
    const summary=$('szFeaturedHistorySummary'),body=$('szFeaturedHistoryRows'),note=$('szFeaturedHistoryNote');
    if(!summary||!body)return;
    const payload=historyData,h=historyHorizon(),scene=String($('szFeaturedHistoryScene')?.value||'ALL');
    if(!payload){summary.textContent='歷史紀錄尚未載入';body.replaceChildren(addText('tr','', ''));return;}
    const all=Array.isArray(payload.rows)?payload.rows:[],rows=scene==='ALL'?all:all.filter(r=>r.scene===scene),
       counts=(scene==='ALL'?payload.summaries?.[h]:payload.summariesByScene?.[scene]?.[h])||{};
    const fmt=c=>c?.eligible?`${c.success}／${c.eligible}（${(c.success/c.eligible*100).toFixed(1)}%）`:'尚無成熟樣本';
    summary.textContent=`${h} 日雙重成功｜推薦 ${fmt(counts.core)} · 延伸 ${fmt(counts.extended)} · 合計 ${fmt(counts.all)}。成熟樣本不足時不顯示勝率。`;
    if(note)note.textContent='自部署後，每個交易日夜間自動封存實際推薦（包含 OFF 0+0）。T+1 收盤進場，H 個交易日後收盤比較；如期間轉 OFF，於 OFF 下一交易日收盤結束追蹤。股票與大盤使用同時點收盤價，不含費稅。Neon 重建特徵與早期研究版不一致，績效僅代表此版已保存訊號。';
    body.replaceChildren();
    if(!rows.length){const tr=document.createElement('tr'),td=addText('td','','部署後尚無成功封存的日選股；不以歷史重算填補。');td.colSpan=4;tr.append(td);body.append(tr);return;}
    for(const r of rows){
      const tr=document.createElement('tr'),items=[...(r.core||[]).map(x=>({...x,tier:'core'})),...(r.extended||[]).map(x=>({...x,tier:'extended'}))].map(x=>({...x,...(r.performance?.items||[]).find(p=>p.market===x.market&&p.stock_code===x.stock_code)})),completed=items.filter(x=>x.horizons?.[h]?.status==='complete'),winners=completed.filter(x=>x.horizons[h].doubleSuccess);
      const off=r.scene==='OFF',label={OFF:'防禦',WARNING:'預警',ON_BROAD:'偏多・廣度強',ON_NARROW:'偏多・廣度弱'}[r.scene]||'未知';
      const col1=addText('td','',r.trade_date),small=addText('small','',label);col1.append(small);tr.append(col1);
      const col2=addText('td','',`${r.core?.length||0}／${r.extended?.length||0}`);
      const names=[...(r.core||[]),...(r.extended||[])].map(x=>x.stock_name||x.stock_code);
      if(names.length){
        const detail=document.createElement('details'),trigger=addText('summary','',names.join('、'));
        detail.append(trigger);
        for(const item of items){
          const hResult=item.horizons?.[h],original=[...(r.core||[]),...(r.extended||[])].find(x=>x.stock_code===item.stock_code&&x.market===item.market);
          const label=(original?.stock_name||item.stock_code)+` (${item.tier==='core'?'推薦':'延伸'})`;
          let performance='待觀察';
          if(hResult?.status==='complete')performance=`${hResult.returnPct>=0?'+':''}${hResult.returnPct}%／大盤 ${hResult.marketPct>=0?'+':''}${hResult.marketPct}%${hResult.offExit?'｜OFF提前結束':''}`;
          else if(hResult?.status==='missing_price')performance='缺少有效行情，不納入統計';
          detail.append(addText('small','',label+'：'+performance));
        }
        col2.append(detail);
      }else col2.append(addText('small','',off?'OFF：當日不推薦':'未達篩選門檻'));
      tr.append(col2);
      tr.append(addText('td','',off?'—':`${completed.length}／${items.length}`));
      tr.append(addText('td','',off?'—':completed.length?`${winners.length}／${completed.length}（${(winners.length/completed.length*100).toFixed(0)}%）`:'待觀察'));
      body.append(tr);
    }
  }
  async function loadHistory(){
    if(historyPending)return historyPending;
    historyPending=(async()=>{
      try{
        const response=await fetch('/api/capital-flow?view=featured-history',{cache:'no-store'}),data=await response.json();
        if(!response.ok||!data.ok)throw Error(data.error||'歷史資料尚未接通');
        historyData=data;renderHistory();return data;
      }catch(e){
        const summary=$('szFeaturedHistorySummary');if(summary)summary.textContent='歷史追蹤讀取失敗：'+String(e.message||e);
        return null;
      }finally{historyPending=null;}
    })();
    return historyPending;
  }
  $('szFeaturedRefresh')?.addEventListener('click',()=>load(true));
  $('szFeaturedExport')?.addEventListener('click',async()=>{
    const button=$('szFeaturedExport');button.disabled=true;
    try{
      const res=await fetch('/api/capital-flow?view=featured-history&format=csv',{cache:'no-store'});
      if(!res.ok||!String(res.headers.get('content-type')||'').includes('text/csv'))throw Error('CSV 匯出失敗');
      const url=URL.createObjectURL(await res.blob()),a=document.createElement('a');a.href=url;a.download='StockZone-featured-research.csv';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(e){const note=$('szFeaturedHistoryNote');if(note)note.textContent='CSV 匯出失敗：'+String(e.message||e);}
    finally{button.disabled=false;}
  });
  $('szFeaturedHistoryHorizon')?.addEventListener('change',renderHistory);
  $('szFeaturedHistoryScene')?.addEventListener('change',renderHistory);
  window.StockZoneFeatured={render,reset,load,loadHistory};
  window.addEventListener('stockzone:featured-daily',e=>render(e.detail));
  reset();
}());
