'use strict';
async function getWatchObservation(codes,sql=require('./db').getSql()){
  const ids=[...new Set(String(codes||'').split(',').map(x=>x.trim()).filter(x=>/^\d{4,6}$/.test(x)))];
  if(!ids.length||ids.length>60)throw Object.assign(Error('請提供 1～60 檔股票代碼'),{statusCode:400});
  const rows=await sql.query(`WITH sessions AS (SELECT DISTINCT trade_date FROM market_daily_history ORDER BY trade_date DESC LIMIT 4),
  d AS (SELECT max(trade_date) AS latest,min(trade_date) AS prior,count(*) AS sessions FROM sessions),
  keys AS (SELECT unnest($1::text[]) AS code)
  SELECT k.code,d.latest::text AS date,w.regime,p.market,p.close_price::float8 AS close,
    f.raw_flow_5_pct::float8 AS flow5,CASE WHEN d.sessions=4 THEN f.raw_flow_5_pct::float8-f0.raw_flow_5_pct::float8 END AS delta,
    sector.tag_name,sector.flow5 AS sector_flow5,sector.delta AS sector_delta
  FROM keys k CROSS JOIN d
  LEFT JOIN LATERAL (SELECT regime FROM market_w3_run_daily WHERE trade_date=d.latest AND model_version='W3-D.1.2' ORDER BY computed_at DESC LIMIT 1) w ON true
  LEFT JOIN LATERAL (SELECT market,close_price FROM market_daily_history WHERE trade_date=d.latest AND stock_code=k.code ORDER BY market LIMIT 1) p ON true
  LEFT JOIN market_business_xy2_stock_daily f ON f.trade_date=d.latest AND f.market=p.market AND f.stock_code=k.code
  LEFT JOIN market_business_xy2_stock_daily f0 ON f0.trade_date=d.prior AND f0.market=p.market AND f0.stock_code=k.code
  LEFT JOIN LATERAL (SELECT t.tag_name,t.flow_5_pct::float8 AS flow5,CASE WHEN d.sessions=4 THEN t.flow_5_pct::float8-t0.flow_5_pct::float8 END AS delta
    FROM market_business_xy2_member m JOIN market_business_xy2_topic_daily t ON t.tag_id=m.tag_id AND t.trade_date=d.latest
    LEFT JOIN market_business_xy2_topic_daily t0 ON t0.tag_id=m.tag_id AND t0.trade_date=d.prior
    WHERE m.market=p.market AND m.stock_code=k.code AND t.raw_y_5_pct IS NOT NULL ORDER BY t.raw_y_5_pct DESC,t.tag_id LIMIT 1) sector ON true`,[ids]);
  return {ok:true,date:rows[0]?.date||null,rows};
}
module.exports={getWatchObservation};
