const { getMarketDynamicCached } = require('../lib/market-dynamic');
const { getMarketIndexQuote } = require('../lib/market-index-eod');
module.exports=async function handler(req,res){
  // Explicit shadow selection; each original immutable model stays independent.
  if(String(req.query?.sz_shadow||'')==='d111')return require('../lib/api-routes/w3-shadow').d111(req,res);
  if(String(req.query?.sz_shadow||'')==='d112')return require('../lib/api-routes/w3-shadow').d112(req,res);
  try{
    if(String(req.query?.action||'')==='upgrade-replay'){
      const access=require('../lib/access-core');
      if(req.method!=='POST')return res.status(405).json({ok:false,error:'POST only'});
      if(!access.enforced()||!access.sameOrigin(req))return res.status(403).json({ok:false,error:'ADMIN_ONLY'});
      const session=await access.sessionFromCookie(req.headers?.cookie);
      if(session?.role!=='admin')return res.status(403).json({ok:false,error:'ADMIN_ONLY'});
      res.setHeader('Cache-Control','no-store');
      const result=await require('../lib/market-dynamic').recalculateLastVerifiedW3();
      return res.status(200).json(result);
    }
    if(req.method&&req.method!=='GET')return res.status(405).json({ok:false,error:'GET only'});
    // v2.7.1.0: independent macro cards. No W3 formula recomputation and no
    // external scraper for whole-account official credit maintenance.
    if(String(req.query?.view||'')==='macro'){
      const {getFx}=require('../lib/cbc-usdtwd');
      const {marketEstimate}=require('../lib/margin-maintenance');
      const [fxResult,marginResult]=await Promise.allSettled([getFx(),marketEstimate()]);
      res.setHeader('Cache-Control','private, max-age=60');
      return res.status(200).json({ok:true,
        usdTwd:fxResult.status==='fulfilled'?fxResult.value:{rate:null,error:String(fxResult.reason)},
        marketMargin:marginResult.status==='fulfilled'?marginResult.value:null,
        basis:'estimated-stock-margin-only',version:'v2.7.1.0'});
    }
    // Fast index endpoint is independent of heavy W3 snapshot refresh.
    if(String(req.query?.view||'')==='index'){
      const quote=await getMarketIndexQuote();
      res.setHeader('Cache-Control','public, s-maxage=60, stale-while-revalidate=30');
      return res.status(200).json(quote);
    }
    // Regular page views never trigger repeat raw data synchronization/W3 audits.
    const data=await getMarketDynamicCached({days:req.query?.days,fresh:String(req.query?.refresh||'')==='1'});
    res.setHeader('Cache-Control',String(req.query?.refresh||'')==='1'?'no-store':'public, s-maxage=60, stale-while-revalidate=60'); // No Neon reads when Blob is ready.
    return res.status(200).json(data);
  }catch(e){
    console.error('market-dynamic snapshot read failed',e);
    res.setHeader('Cache-Control','no-store');
    return res.status(500).json({ok:false,error:String(e?.message||e)});
  }
};

// v2.7.0.40: shared server-side access guard; pre-existing handler is unchanged.
module.exports=require('../lib/access-server').protectApi(module.exports);
