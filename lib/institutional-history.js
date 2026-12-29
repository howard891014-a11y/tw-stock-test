// StockZone v2.6.5.59 — persisted official institutional-flow history with bounded raw retention; long research lives in compact topic history.
// Sources: TWSE T86 + TPEx EW daily report; full AL HTML corroborates low-count OTC days.
// Quantities are normalized to shares.  The table is append/upsert-only: an
// upstream failure never deletes the previous good snapshot.

function getSql() { return require('./db').getSql(); }
function syncHelpers() { return require('./sync-common'); }
const { STORAGE_POLICY } = require('./storage-policy');

const TWSE_T86 = 'https://www.twse.com.tw/rwd/zh/fund/T86';
const TPEX_DAILY = 'https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade';
const TPEX_DAILY_LEGACY = 'https://www.tpex.org.tw/web/stock/3insti/daily_trade/3itrade_hedge_result.php';

const SOURCE_BY_MARKET = {
  '上市': 'institutional_flow_twse',
  '上櫃': 'institutional_flow_tpex'
};

function clean(v) {
  return String(v ?? '').replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' ').replace(/\u3000/g, ' ').trim();
}

function cleanCode(v) {
  return clean(v).replace(/^=|"/g, '').replace(/"$/g, '').replace(/\.(TW|TWO)$/i, '');
}

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const x = Number(clean(v).replace(/,/g, ''));
  return Number.isFinite(x) ? x : null;
}

function ymdToIso(v) {
  const s = String(v || '').replace(/\D/g, '');
  return s.length === 8 ? `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}` : '';
}

function rocToIso(v) {
  const raw = clean(v);
  const digits = raw.replace(/\D/g, '');
  if (/^\d{8}$/.test(digits)) return ymdToIso(digits);
  if (/^\d{7}$/.test(digits)) return `${Number(digits.slice(0,3)) + 1911}-${digits.slice(3,5)}-${digits.slice(5,7)}`;
  const m = raw.match(/(\d{2,3})\D+(\d{1,2})\D+(\d{1,2})/);
  if (!m) return '';
  return `${Number(m[1]) + 1911}-${String(Number(m[2])).padStart(2,'0')}-${String(Number(m[3])).padStart(2,'0')}`;
}

function isoToYmd(iso) { return String(iso || '').replace(/-/g, ''); }
function isoToRocSlash(iso) {
  const [y,m,d] = String(iso || '').split('-');
  return y && m && d ? `${Number(y)-1911}/${m}/${d}` : '';
}

function taipeiTodayIso() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date()).filter(x => x.type !== 'literal').map(x => [x.type, x.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function isoAddDays(iso, delta) {
  const [y,m,d] = String(iso || '').split('-').map(Number);
  const dt = new Date(Date.UTC(y,m-1,d));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0,10);
}

function isWeekend(iso) {
  const [y,m,d] = String(iso || '').split('-').map(Number);
  const day = new Date(Date.UTC(y,m-1,d)).getUTCDay();
  return day === 0 || day === 6;
}

function recentWeekdays(max = 10, anchor = taipeiTodayIso()) {
  const out = [];
  let iso = anchor;
  for (let i = 0; out.length < max && i < max + 18; i++, iso = isoAddDays(anchor, -(i + 1))) {
    if (!isWeekend(iso)) out.push(iso);
  }
  return out;
}

async function fetchOfficialPayload(url, { timeoutMs = 9000, retries = 1, format = 'json' } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const r = await fetch(url, {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (StockZone/2.6.5.17; Taiwan institutional flow)',
          'Accept': format === 'html' ? 'text/html,application/xhtml+xml,*/*' : 'application/json,text/javascript,text/plain,*/*',
          'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.6',
          'X-Requested-With': 'XMLHttpRequest',
          'Referer': String(url).includes('tpex.org.tw') ? 'https://www.tpex.org.tw/' : 'https://www.twse.com.tw/'
        }
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const text = await r.text();
      if (!text.trim()) throw new Error('empty payload');
      return format === 'html' ? text : JSON.parse(text);
    } catch (e) {
      lastError = e;
      if (attempt < retries) await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error('official request failed');
}

function normField(s) {
  return clean(s).replace(/[\s　]/g, '').replace(/[（]/g, '(').replace(/[）]/g, ')');
}

function fieldIndex(fields, names) {
  const wanted = new Set(names.map(normField));
  return (fields || []).findIndex(x => wanted.has(normField(x)));
}

function valueAt(row, idx) { return idx >= 0 ? num(row?.[idx]) : null; }

function parseTwseAll(payload, requestedIso) {
  if (!payload || String(payload.stat || '').toUpperCase() !== 'OK' || !Array.isArray(payload.data)) return [];
  const reportIso = ymdToIso(payload.date) || requestedIso;
  if (requestedIso && reportIso !== requestedIso) throw new Error(`TWSE T86 日期錯位：要求 ${requestedIso}，實得 ${reportIso}`);
  const fields = Array.isArray(payload.fields) ? payload.fields : [];
  const codeIdx = fieldIndex(fields, ['證券代號']);
  const nameIdx = fieldIndex(fields, ['證券名稱']);
  const foreignIdx = fieldIndex(fields, ['外陸資買賣超股數(不含外資自營商)', '外陸資買賣超股數（不含外資自營商）']);
  const foreignDealerIdx = fieldIndex(fields, ['外資自營商買賣超股數']);
  const trustIdx = fieldIndex(fields, ['投信買賣超股數']);
  const dealerIdx = fieldIndex(fields, ['自營商買賣超股數']);
  const dealerPropIdx = fieldIndex(fields, ['自營商買賣超股數(自行買賣)', '自營商買賣超股數（自行買賣）']);
  const dealerHedgeIdx = fieldIndex(fields, ['自營商買賣超股數(避險)', '自營商買賣超股數（避險）']);
  const totalIdx = fieldIndex(fields, ['三大法人買賣超股數']);
  return payload.data.map(row => {
    const code = cleanCode(row?.[codeIdx >= 0 ? codeIdx : 0]);
    if (!/^\d{4,6}[A-Z]?$/.test(code)) return null;
    const foreign = valueAt(row, foreignIdx >= 0 ? foreignIdx : 4);
    const trust = valueAt(row, trustIdx >= 0 ? trustIdx : 10);
    const dealer = valueAt(row, dealerIdx >= 0 ? dealerIdx : 11);
    if (foreign === null || trust === null || dealer === null) return null;
    const totalRaw = valueAt(row, totalIdx >= 0 ? totalIdx : 18);
    return {
      date: reportIso, code, name: clean(row?.[nameIdx >= 0 ? nameIdx : 1]), market: '上市',
      foreign, foreignDealer: valueAt(row, foreignDealerIdx >= 0 ? foreignDealerIdx : 7), trust, dealer,
      dealerProprietary: valueAt(row, dealerPropIdx >= 0 ? dealerPropIdx : 14),
      dealerHedge: valueAt(row, dealerHedgeIdx >= 0 ? dealerHedgeIdx : 17),
      total: totalRaw === null ? foreign + trust + dealer : totalRaw,
      source: 'TWSE T86'
    };
  }).filter(Boolean);
}

function parseTpexModernAll(payload, requestedIso) {
  const table = Array.isArray(payload?.tables) ? payload.tables[0] : null;
  const data = Array.isArray(table?.data) ? table.data : [];
  if (!data.length) return [];
  const responseDate = clean(table?.date || payload?.date || '');
  const reportIso = rocToIso(responseDate) || requestedIso;
  if (requestedIso && reportIso !== requestedIso) throw new Error(`TPEx 法人日期錯位：要求 ${requestedIso}，實得 ${reportIso}`);
  return data.map(row => {
    const code = cleanCode(row?.[0]);
    if (!/^\d{4,6}[A-Z]?$/.test(code) || row.length < 24) return null;
    const foreign = num(row[4]), trust = num(row[13]), dealer = num(row[22]);
    if (foreign === null || trust === null || dealer === null) return null;
    const totalRaw = num(row[23]);
    return {
      date: reportIso, code, name: clean(row[1]), market: '上櫃',
      foreign, foreignDealer: num(row[7]), trust, dealer,
      dealerProprietary: num(row[16]), dealerHedge: num(row[19]),
      total: totalRaw === null ? foreign + trust + dealer : totalRaw,
      source: 'TPEx 三大法人日報'
    };
  }).filter(Boolean);
}

function parseTpexLegacyAll(payload, requestedIso) {
  const data = Array.isArray(payload?.aaData) ? payload.aaData : [];
  if (!data.length) return [];
  const reportIso = rocToIso(payload.reportDate) || requestedIso;
  if (requestedIso && reportIso !== requestedIso) throw new Error(`TPEx 法人日期錯位：要求 ${requestedIso}，實得 ${reportIso}`);
  return data.map(row => {
    const code = cleanCode(row?.[0]);
    if (!/^\d{4,6}[A-Z]?$/.test(code) || row.length < 24) return null;
    const foreign = num(row[4]), trust = num(row[13]), dealer = num(row[22]);
    if (foreign === null || trust === null || dealer === null) return null;
    const totalRaw = num(row[23]);
    return {
      date: reportIso, code, name: clean(row[1]), market: '上櫃',
      foreign, foreignDealer: num(row[7]), trust, dealer,
      dealerProprietary: num(row[16]), dealerHedge: num(row[19]),
      total: totalRaw === null ? foreign + trust + dealer : totalRaw,
      source: 'TPEx 三大法人日報'
    };
  }).filter(Boolean);
}

async function fetchTwseInstitutionalDay(iso) {
  const url = `${TWSE_T86}?response=json&date=${isoToYmd(iso)}&selectType=ALLBUT0999`;
  return parseTwseAll(await fetchOfficialPayload(url, { retries: 1 }), iso);
}

async function fetchTpexInstitutionalDay(iso) {
  const roc = isoToRocSlash(iso);
  const modern = new URLSearchParams({ type: 'Daily', sect: 'EW', date: roc, id: '', response: 'json' });
  try {
    const rows = parseTpexModernAll(await fetchOfficialPayload(`${TPEX_DAILY}?${modern.toString()}`, { retries: 1 }), iso);
    if (rows.length) return rows;
  } catch (e) {
    console.warn(`[institutional-history] TPEx modern ${iso} failed`, e?.message || e);
  }
  return fetchTpexInstitutionalLegacyDay(iso);
}

async function fetchTpexInstitutionalLegacyDay(iso) {
  const roc = isoToRocSlash(iso);
  const legacy = new URLSearchParams({ l: 'zh-tw', o: 'json', se: 'EW', t: 'D', d: roc, s: '0,asc' });
  return parseTpexLegacyAll(await fetchOfficialPayload(`${TPEX_DAILY_LEGACY}?${legacy.toString()}`, { retries: 1 }), iso);
}

let schemaReady = false;
async function ensureInstitutionalHistorySchema() {
  if (schemaReady) return;
  const sql = getSql();
  await sql.query(`
    CREATE TABLE IF NOT EXISTS institutional_trading_daily (
      trade_date date NOT NULL,
      stock_code text NOT NULL,
      stock_name text,
      market text NOT NULL,
      foreign_net bigint,
      foreign_dealer_net bigint,
      trust_net bigint,
      dealer_net bigint,
      dealer_proprietary_net bigint,
      dealer_hedge_net bigint,
      total_net bigint,
      source text,
      updated_at timestamptz NOT NULL DEFAULT NOW(),
      PRIMARY KEY (trade_date,stock_code,market)
    )
  `);
  await sql.query(`CREATE INDEX IF NOT EXISTS institutional_trading_daily_code_date_idx ON institutional_trading_daily (stock_code,trade_date DESC)`);
  await sql.query(`CREATE INDEX IF NOT EXISTS institutional_trading_daily_market_date_idx ON institutional_trading_daily (market,trade_date DESC)`);
  schemaReady = true;
}

function normalizeWriteRows(rows) {
  return (rows || []).map(row => ({
    trade_date: String(row.date || row.trade_date || '').slice(0,10),
    stock_code: cleanCode(row.code || row.stock_code), stock_name: clean(row.name || row.stock_name),
    market: row.market || '', foreign_net: num(row.foreign ?? row.foreign_net),
    foreign_dealer_net: num(row.foreignDealer ?? row.foreign_dealer_net), trust_net: num(row.trust ?? row.trust_net),
    dealer_net: num(row.dealer ?? row.dealer_net), dealer_proprietary_net: num(row.dealerProprietary ?? row.dealer_proprietary_net),
    dealer_hedge_net: num(row.dealerHedge ?? row.dealer_hedge_net), total_net: num(row.total ?? row.total_net),
    source: clean(row.source)
  })).filter(row => /^\d{4}-\d{2}-\d{2}$/.test(row.trade_date) && /^\d{4,6}[A-Z]?$/.test(row.stock_code) && ['上市','上櫃'].includes(row.market));
}

async function upsertInstitutionalRows(rows) {
  const incoming = normalizeWriteRows(rows);
  if (!incoming.length) return 0;
  await ensureInstitutionalHistorySchema();
  const sql = getSql();
  await sql.query(`
    WITH incoming AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(
        trade_date date,stock_code text,stock_name text,market text,
        foreign_net bigint,foreign_dealer_net bigint,trust_net bigint,dealer_net bigint,
        dealer_proprietary_net bigint,dealer_hedge_net bigint,total_net bigint,source text
      )
    )
    INSERT INTO institutional_trading_daily (
      trade_date,stock_code,stock_name,market,foreign_net,foreign_dealer_net,trust_net,dealer_net,
      dealer_proprietary_net,dealer_hedge_net,total_net,source,updated_at
    )
    SELECT trade_date,stock_code,stock_name,market,foreign_net,foreign_dealer_net,trust_net,dealer_net,
      dealer_proprietary_net,dealer_hedge_net,total_net,source,NOW()
    FROM incoming
    ON CONFLICT (trade_date,stock_code,market) DO UPDATE SET
      stock_name=COALESCE(NULLIF(EXCLUDED.stock_name,''),institutional_trading_daily.stock_name),
      foreign_net=COALESCE(EXCLUDED.foreign_net,institutional_trading_daily.foreign_net),
      foreign_dealer_net=COALESCE(EXCLUDED.foreign_dealer_net,institutional_trading_daily.foreign_dealer_net),
      trust_net=COALESCE(EXCLUDED.trust_net,institutional_trading_daily.trust_net),
      dealer_net=COALESCE(EXCLUDED.dealer_net,institutional_trading_daily.dealer_net),
      dealer_proprietary_net=COALESCE(EXCLUDED.dealer_proprietary_net,institutional_trading_daily.dealer_proprietary_net),
      dealer_hedge_net=COALESCE(EXCLUDED.dealer_hedge_net,institutional_trading_daily.dealer_hedge_net),
      total_net=COALESCE(EXCLUDED.total_net,institutional_trading_daily.total_net),
      source=COALESCE(NULLIF(EXCLUDED.source,''),institutional_trading_daily.source),updated_at=NOW()
    WHERE EXCLUDED.source IS DISTINCT FROM 'Official full-report absence (verified zero)'
      OR (COALESCE(institutional_trading_daily.foreign_net,0)=0
        AND COALESCE(institutional_trading_daily.foreign_dealer_net,0)=0
        AND COALESCE(institutional_trading_daily.trust_net,0)=0
        AND COALESCE(institutional_trading_daily.dealer_net,0)=0
        AND COALESCE(institutional_trading_daily.dealer_proprietary_net,0)=0
        AND COALESCE(institutional_trading_daily.dealer_hedge_net,0)=0
        AND COALESCE(institutional_trading_daily.total_net,0)=0)
  `, [JSON.stringify(incoming)]);
  return incoming.length;
}

async function readInstitutionalForStock(code, market = '', limit = 20) {
  await ensureInstitutionalHistorySchema();
  const sql = getSql();
  const params = [cleanCode(code)];
  let marketSql = '';
  if (/上櫃|otc|tpex|two/i.test(String(market))) { params.push('上櫃'); marketSql = ' AND market=$2'; }
  else if (/上市|twse|sii/i.test(String(market))) { params.push('上市'); marketSql = ' AND market=$2'; }
  params.push(Math.max(1, Math.min(60, Number(limit) || 20)));
  const limitParam = params.length;
  const rows = await sql.query(`
    SELECT trade_date::text AS trade_date,stock_code,stock_name,market,
      foreign_net,foreign_dealer_net,trust_net,dealer_net,dealer_proprietary_net,dealer_hedge_net,total_net,source
    FROM institutional_trading_daily
    WHERE stock_code=$1${marketSql}
    ORDER BY trade_date DESC
    LIMIT $${limitParam}
  `, params);
  return rows.map(row => ({
    date: String(row.trade_date).slice(0,10), code: cleanCode(row.stock_code), name: clean(row.stock_name), market: row.market,
    foreign: num(row.foreign_net), foreignDealer: num(row.foreign_dealer_net), trust: num(row.trust_net), dealer: num(row.dealer_net),
    dealerProprietary: num(row.dealer_proprietary_net), dealerHedge: num(row.dealer_hedge_net), total: num(row.total_net),
    source: clean(row.source) || (row.market === '上市' ? 'TWSE T86' : 'TPEx 三大法人日報')
  }));
}

async function expectedLatestTradeDate(market) {
  try {
    const sql = getSql();
    const rows = await sql.query(`SELECT MAX(trade_date)::text AS d FROM market_daily_history WHERE market=$1`, [market]);
    return String(rows?.[0]?.d || '').slice(0,10);
  } catch { return ''; }
}

async function institutionalHistoryIsFresh(rows, market) {
  if (!rows?.length) return false;
  const expected = await expectedLatestTradeDate(market);
  if (!expected) return true;
  return String(rows[0]?.date || '') >= expected;
}

// Daily publication is separate from the legacy historical/backfill coverage heuristic.
const DAILY_MARKETS=['上市','上櫃'];
const VERIFIED_SOURCE=market=>SOURCE_BY_MARKET[market]+'_daily_verified';
const MIN_DAILY_ROWS={'上市':500,'上櫃':350};
const ZERO_SOURCE='Official full-report absence (verified zero)';
const DAILY_OVERLAP_MIN=0.85;
// Low stock-count overlap remains an anomaly. A full second official report
// AND >=99.9% turnover coverage are required; turnover alone proves no zeros.
const TPEX_CROSSCHECK_MIN_TURNOVER=0.999;
const TPEX_CROSSCHECK_METHOD='tpex-ew-al-html';
const TPEX_GROUPS=['代號','名稱','外資及陸資(不含外資自營商)','外資自營商','外資及陸資','投信','自營商(自行買賣)','自營商(避險)','自營商','三大法人買賣超股數合計'];
const TPEX_DAILY_FIELDS=['代號','名稱',...Array.from({length:7},()=>['買進股數','賣出股數','買賣超股數']).flat(),'三大法人買賣超股數合計'];
const DAILY_VERIFICATION_START='2026-12-23'; // first prospective trading day; leave older history untouched
const NET_KEYS=['foreign','foreignDealer','trust','dealer','dealerProprietary','dealerHedge','total'];
const validNet=v=>/^[+-]?\d+$/.test(clean(v).replace(/,/g,''))&&Number.isSafeInteger(num(v));

function verifyDailyReport(payload,market,date){
  const twse=market==='上市',table=twse?payload:payload?.tables?.[0];
  const raw=table?.data;
  const fields=table?.fields;
  if(!Array.isArray(raw)||!Array.isArray(fields)||!raw.length)throw Error('官方日報無完整資料表');
  if(String(payload?.stat||'').toUpperCase()!=='OK')throw Error('官方日報未回報成功');
  const reportDate=twse?ymdToIso(payload.date):rocToIso(table.date||payload.date);
  if(reportDate!==date)throw Error('官方日報日期不符或缺少日期：'+(reportDate||'unknown'));
  // TWSE declares total; TPEx modern tables declare totalCount. Check all
  // supplied row counts; never infer omitted zeroes from an uncounted response.
  const counts=[table.total,table.totalCount,table.iTotalRecords,table.iTotalDisplayRecords]
    .filter(v=>v!==undefined&&v!==null&&v!=='');
  if(!counts.length||counts.some(v=>!/^\d+$/.test(String(v))||Number(v)!==raw.length))
    throw Error('官方日報筆數缺失或與資料列不符');
  const indexes=twse?[
    fieldIndex(fields,['外陸資買賣超股數(不含外資自營商)']),
    fieldIndex(fields,['外資自營商買賣超股數']),
    fieldIndex(fields,['投信買賣超股數']),fieldIndex(fields,['自營商買賣超股數']),
    fieldIndex(fields,['自營商買賣超股數(自行買賣)']),fieldIndex(fields,['自營商買賣超股數(避險)']),
    fieldIndex(fields,['三大法人買賣超股數'])
  ]:[4,7,13,22,16,19,23];
  const codeIdx=twse?fieldIndex(fields,['證券代號']):0;
  // TPEx existing official 24-column layout: do not silently accept shifted columns.
  if(codeIdx<0||indexes.some(i=>i<0||i>=fields.length)||
     (!twse&&(!/代號|代碼/.test(normField(fields[0]))||indexes.some(i=>!/買賣超|淨買賣/.test(normField(fields[i]))))))
    throw Error('官方日報欄位格式異常');
  const seen=new Set();
  for(const row of raw){
    const code=cleanCode(row?.[codeIdx]);
    if(!Array.isArray(row)||!/^\d{4,6}[A-Z]?$/.test(code)||seen.has(code)||indexes.some(i=>!validNet(row[i])))
      throw Error('官方日報含有重複、缺值或格式錯誤的證券列');
    seen.add(code);
  }
  const rows=twse?parseTwseAll(payload,date):parseTpexModernAll(payload,date);
  if(rows.length!==raw.length||rows.length<MIN_DAILY_ROWS[market]||
     rows.some(r=>NET_KEYS.some(k=>!Number.isSafeInteger(r[k]))))throw Error('官方日報解析不完整');
  return rows;
}

async function fetchVerifiedDailyReport(market,date){
  let url;
  if(market==='上市')url=`${TWSE_T86}?response=json&date=${isoToYmd(date)}&selectType=ALLBUT0999`;
  else url=`${TPEX_DAILY}?${new URLSearchParams({type:'Daily',sect:'EW',date:isoToRocSlash(date),id:'',response:'json'})}`;
  // Only the exact requested close; a failed official response remains pending.
  return verifyDailyReport(await fetchOfficialPayload(url,{retries:0}),market,date);
}

// The AL JSON representation can be truncated (e.g. 2,000 of 4,918 rows).
// Use TPEx's official "列印/匯出HTML" representation instead: its own date,
// grouped column headings, and footer count must all be present and exact.
// Scope this strict parser to that single report format; never guess columns.
function verifyTpexAllHtml(html,date){
  const blocks=String(html||'').replace(/<!--[\s\S]*?-->/g,'').match(/<table\b[^>]*>[\s\S]*?<\/table>/gi)||[];
  const candidates=blocks.filter(t=>/三大法人日交易資訊/.test(t)&&/<tfoot\b/i.test(t));
  if(candidates.length!==1)throw Error('上櫃全證券 HTML 日報缺失或格式異常');
  const table=candidates[0];
  const extract=(tag,s)=>Array.from(s.matchAll(new RegExp('<'+tag+'\\b[^>]*>([\\s\\S]*?)<\\/'+tag+'>','gi')),m=>m[1]);
  const [head]=extract('thead',table),[body]=extract('tbody',table),[foot]=extract('tfoot',table);
  if(!head||!body||!foot||extract('thead',table).length!==1||extract('tbody',table).length!==1||extract('tfoot',table).length!==1)
    throw Error('上櫃全證券 HTML 表頭、明細或筆數缺失');
  const headRows=extract('tr',head);
  const title=clean(extract('td',headRows[0]||'')[0]);
  const day=title.match(/(\d{2,3})年(\d{1,2})月(\d{1,2})日/);
  if(!day||rocToIso(day[0])!==date)throw Error('上櫃全證券 HTML 日期不符');
  const groups=extract('th',headRows[1]||'').map(normField);
  const subfields=extract('th',headRows[2]||'').map(normField);
  if(headRows.length!==3||groups.join('|')!==TPEX_GROUPS.join('|')||
     subfields.join('|')!==TPEX_DAILY_FIELDS.slice(2,-1).join('|'))
    throw Error('上櫃全證券 HTML 欄位格式異常');
  const footCells=extract('td',foot).map(clean);
  const declared=footCells.length===1&&footCells[0].match(/^共\s*([\d,]+)\s*筆$/);
  if(!declared)throw Error('上櫃全證券 HTML 缺少官方總筆數');
  const count=Number(declared[1].replace(/,/g,''));
  // A single blank layout row occurs before the official data rows.
  const data=extract('tr',body).map(r=>{
    const cells=extract('td',r).map(clean);
    if(!cells.length&&!r.trim())return null;
    if(cells.length!==24||!cells[1]||cells.slice(2).some(v=>!validNet(v)))
      throw Error('上櫃全證券 HTML 存在不完整明細');
    const n=cells.map((v,i)=>i<2?v:num(v));
    // Check every gross buy/sell and net, including the two published subtotals.
    for(const i of [2,5,8,11,14,17,20])
      if(n[i]<0||n[i+1]<0||n[i]-n[i+1]!==n[i+2])
        throw Error('上櫃全證券 HTML 買賣股數不一致：'+cells[0]);
    for(const i of [2,3,4,14,15,16])
      if(n[i]+n[i+3]!==n[i+6])throw Error('上櫃全證券 HTML 小計不一致：'+cells[0]);
    if(n[4]+n[13]+n[22]!==n[23])throw Error('上櫃全證券 HTML 法人合計不一致：'+cells[0]);
    return cells;
  }).filter(Boolean);
  return verifyDailyReport({stat:'ok',date:isoToYmd(date),
    tables:[{date:isoToRocSlash(date),fields:TPEX_DAILY_FIELDS,data,totalCount:count}]},'上櫃',date);
}

async function fetchVerifiedTpexAllReport(date){
  // URL and date format are the official HTML export used by the TPEx web UI.
  const url=`${TPEX_DAILY}?${new URLSearchParams({type:'Daily',sect:'AL',date:date.replace(/-/g,'/'),id:'',response:'html'})}`;
  return verifyTpexAllHtml(await fetchOfficialPayload(url,{format:'html',timeoutMs:12000,retries:0}),date);
}

function measureDailyCoverage(expected,official){
  const reported=new Map(official.map(r=>[r.code,r]));
  const codes=new Set(expected.map(r=>r.stock_code));
  if(codes.size!==expected.length||reported.size!==official.length)
    throw Error('每日法人核對母體有重複股票');
  let overlap=0,totalValue=0,matchedValue=0,validValue=true;
  for(const p of expected){
    const matched=reported.has(p.stock_code);
    if(matched)overlap++;
    const value=num(p.trade_value);
    if(value===null||value<=0){validValue=false;continue;}
    totalValue+=value;
    if(matched)matchedValue+=value;
  }
  const turnoverCoverage=validValue&&totalValue>0&&Number.isSafeInteger(Math.trunc(totalValue))?matchedValue/totalValue:null;
  return {reported,codes,overlap,turnoverCoverage,totalValue:turnoverCoverage===null?null:totalValue,
    matchedValue:turnoverCoverage===null?null:matchedValue,automaticThresholdPassed:overlap>=expected.length*DAILY_OVERLAP_MIN};
}

function verifyTpexCrosscheck(official,secondary,expected,date){
  if(!Array.isArray(secondary)||secondary.length<MIN_DAILY_ROWS['上櫃'])
    throw Error('上櫃全證券第二份官方日報不完整');
  const all=new Map(secondary.map(r=>[r.code,r]));
  const primary=new Map(official.map(r=>[r.code,r]));
  if(all.size!==secondary.length||secondary.some(r=>r.date!==date||r.market!=='上櫃'||NET_KEYS.some(k=>!Number.isSafeInteger(r[k]))))
    throw Error('上櫃全證券第二份官方日報日期或欄位異常');
  // Verify all EW rows, not just the subset in our stock universe.
  for(const [code,r] of primary){
    const other=all.get(code);
    if(!other||NET_KEYS.some(k=>r[k]!==other[k]))
      throw Error('上櫃 EW / AL 官方日報明細不一致：'+code);
  }
  // The AL report includes warrants, so its full count is larger. The ordinary
  // four-digit stock code set must match exactly; check all expected codes too.
  const ordinary=secondary.filter(r=>/^\d{4}$/.test(r.code));
  const expectedCodes=new Set(expected.map(r=>r.stock_code));
  for(const r of secondary)
    if((/^\d{4}$/.test(r.code)||expectedCodes.has(r.code))&&!primary.has(r.code))
      throw Error('上櫃 EW / AL 官方日報股票範圍不一致：'+r.code);
  const digest=require('node:crypto').createHash('sha256')
    .update(JSON.stringify([...all.values()].sort((a,b)=>a.code.localeCompare(b.code)).map(r=>[r.code,...NET_KEYS.map(k=>r[k])]))).digest('hex');
  return {secondaryReportRows:secondary.length,secondaryOrdinaryRows:ordinary.length,
    secondaryMatchedRows:official.length,secondaryDigest:digest};
}

function reconcileDailyReport(expected,official,market,date,secondary=null){
  if(expected.length<MIN_DAILY_ROWS[market])throw Error('當日有效收盤價母體不足');
  const c=measureDailyCoverage(expected,official);
  let evidence={verificationMethod:'official-count-overlap'};
  if(!c.automaticThresholdPassed){
    const detail=`交集 ${c.overlap}/${expected.length}；成交金額覆蓋 ${c.turnoverCoverage===null?'未知':(100*c.turnoverCoverage).toFixed(4)+'%'}`;
    if(market!=='上櫃'||c.turnoverCoverage===null||c.turnoverCoverage<TPEX_CROSSCHECK_MIN_TURNOVER)
      throw Error('官方法人日報與當日交易股票交集異常：'+detail);
    if(!secondary)throw Error('官方法人日報與當日交易股票交集異常，須完整 EW / AL 交叉驗證：'+detail);
    evidence={verificationMethod:TPEX_CROSSCHECK_METHOD,...verifyTpexCrosscheck(official,secondary,expected,date)};
  }
  const inferred=[];
  for(const p of expected){
    if(c.reported.has(p.stock_code))continue;
    // A zero must never overwrite any already-stored nonzero quantity.
    if(p.has_nonzero)throw Error('官方日報與已存非零法人資料衝突：'+p.stock_code);
    inferred.push({date,market,code:p.stock_code,name:p.stock_name,
      foreign:0,foreignDealer:0,trust:0,dealer:0,dealerProprietary:0,dealerHedge:0,total:0,source:ZERO_SOURCE});
  }
  return {rows:[...official,...inferred],officialRows:official.length,matchedOfficial:c.overlap,
    inferredZeros:inferred.length,expected:c.codes.size,automaticThresholdPassed:c.automaticThresholdPassed,
    officialOverlapPct:100*c.overlap/expected.length,officialOverlapThresholdPct:100*DAILY_OVERLAP_MIN,
    turnoverCoveragePct:c.turnoverCoverage===null?null:100*c.turnoverCoverage,
    expectedTradeValue:c.totalValue,matchedTradeValue:c.matchedValue,...evidence};
}

async function reconcileVerifiedDailyReport(expected,official,market,date,loadSecondary=fetchVerifiedTpexAllReport){
  const c=measureDailyCoverage(expected,official);
  let secondary=null;
  // No extra HTTP request on ordinary days or when turnover already fails.
  if(market==='上櫃'&&!c.automaticThresholdPassed&&c.turnoverCoverage!==null&&c.turnoverCoverage>=TPEX_CROSSCHECK_MIN_TURNOVER){
    try{secondary=await loadSecondary(date);}
    catch(e){throw Error('上櫃官方日報交叉驗證未完成：'+String(e?.message||e));}
  }
  return reconcileDailyReport(expected,official,market,date,secondary);
}

// Use the same traded price universe as the money-flow calculation. The digest
// detects intraday price-universe changes and changes to any joined chip values.
async function readDailyPairing(sql,date){
  return sql.query(`SELECT h.market,COUNT(*)::int AS expected,
    COUNT(*) FILTER(WHERE i.total_net IS NOT NULL AND i.foreign_net IS NOT NULL
      AND i.foreign_dealer_net IS NOT NULL AND i.trust_net IS NOT NULL AND i.dealer_net IS NOT NULL
      AND i.dealer_proprietary_net IS NOT NULL AND i.dealer_hedge_net IS NOT NULL)::int AS matched,
    md5(string_agg(h.stock_code,',' ORDER BY h.stock_code COLLATE "C")) AS code_digest,
    md5(string_agg(concat_ws(':',h.stock_code,h.close_price,h.trade_value,
      COALESCE(i.foreign_net::text,'?'),COALESCE(i.foreign_dealer_net::text,'?'),COALESCE(i.trust_net::text,'?'),
      COALESCE(i.dealer_net::text,'?'),COALESCE(i.dealer_proprietary_net::text,'?'),
      COALESCE(i.dealer_hedge_net::text,'?'),COALESCE(i.total_net::text,'?')),',' ORDER BY h.stock_code)) AS digest,
    md5(string_agg(concat_ws(':',h.stock_code,h.close_price,h.trade_value,
      COALESCE(i.foreign_net::text,'?'),COALESCE(i.foreign_dealer_net::text,'?'),
      COALESCE(i.trust_net::text,'?'),COALESCE(i.dealer_net::text,'?'),
      COALESCE(i.dealer_proprietary_net::text,'?'),COALESCE(i.dealer_hedge_net::text,'?'),
      COALESCE(i.total_net::text,'?')),',' ORDER BY h.stock_code COLLATE "C")) AS exact_digest
    FROM market_daily_history h LEFT JOIN institutional_trading_daily i
      ON i.trade_date=h.trade_date AND i.stock_code=h.stock_code AND i.market=h.market
    WHERE h.trade_date=$1::date AND h.market IN ('上市','上櫃') AND h.close_price>0 AND h.trade_value>0
    GROUP BY h.market`,[date]);
}
function expectedDailyDigest(expected,rows){
  const byCode=new Map(rows.map(r=>[r.code,r]));
  return require('node:crypto').createHash('md5').update(expected.slice()
    .sort((a,b)=>a.stock_code<b.stock_code?-1:a.stock_code>b.stock_code?1:0)
    .map(p=>[p.stock_code,p.close_price,p.trade_value,...NET_KEYS.map(k=>byCode.get(p.stock_code)?.[k]??'?')].join(':'))
    .join(',')).digest('hex');
}

function validDailyProofPolicy(proof,market){
  // Historical v1 proofs predate this policy and retain their existing validity.
  if(proof.validationPolicy===undefined)return true;
  if(proof.validationPolicy!=='v2.7.1.10'||!Number.isInteger(proof.matchedOfficial)||
     !Number.isInteger(proof.inferredZeros)||proof.matchedOfficial<0||proof.inferredZeros<0||
     proof.matchedOfficial+proof.inferredZeros!==proof.expected)return false;
  if(proof.verificationMethod==='official-count-overlap')
    return proof.automaticThresholdPassed===true&&proof.matchedOfficial>=proof.expected*DAILY_OVERLAP_MIN;
  return market==='上櫃'&&proof.verificationMethod===TPEX_CROSSCHECK_METHOD&&
    proof.automaticThresholdPassed===false&&proof.matchedOfficial<proof.expected*DAILY_OVERLAP_MIN&&
    Number.isFinite(proof.turnoverCoveragePct)&&proof.turnoverCoveragePct>=100*TPEX_CROSSCHECK_MIN_TURNOVER&&
    proof.turnoverCoveragePct<=100&&Number.isInteger(proof.secondaryReportRows)&&
    proof.secondaryReportRows>=proof.officialRows&&proof.secondaryMatchedRows===proof.officialRows&&
    /^[0-9a-f]{64}$/.test(proof.secondaryDigest||'');
}

async function readDailyInstitutionalVerification(sql,date){
  const [pairs,markers]=await Promise.all([readDailyPairing(sql,date),
    sql.query(`SELECT source,status,error_message FROM sync_status WHERE source=ANY($1::text[])`,
      [DAILY_MARKETS.map(VERIFIED_SOURCE)])]);
  const markets=DAILY_MARKETS.map(market=>{
    const p=pairs.find(x=>x.market===market)||{};
    const marker=markers.find(x=>x.source===VERIFIED_SOURCE(market));
    let proof={};try{proof=JSON.parse(marker?.error_message||'{}')}catch{}
    const expected=Number(p.expected)||0,matched=Number(p.matched)||0;
    const ok=expected>=MIN_DAILY_ROWS[market]&&matched===expected&&marker?.status==='success'&&
      proof.version===1&&proof.date===date&&proof.expected===expected&&proof.digest===p.digest&&validDailyProofPolicy(proof,market);
    return {market,ok,expected,matched,proof:ok?proof:null};
  });
  return {ok:markets.every(x=>x.ok),date,markets};
}
async function syncExactMarket(sql,market,date,existing){
  if(existing?.ok)return {ok:true,market,tradeDate:date,skipped:true,rows:existing.matched,...existing.proof};
  const {markAttempt,markSuccess,markError}=syncHelpers(),source=SOURCE_BY_MARKET[market];
  try{
    await markAttempt(source);
    const expected=await sql.query(`SELECT h.stock_code,h.stock_name,h.trade_value::text AS trade_value,h.close_price::text AS close_price,
      (COALESCE(i.foreign_net,0)<>0 OR COALESCE(i.foreign_dealer_net,0)<>0 OR COALESCE(i.trust_net,0)<>0
       OR COALESCE(i.dealer_net,0)<>0 OR COALESCE(i.dealer_proprietary_net,0)<>0
       OR COALESCE(i.dealer_hedge_net,0)<>0 OR COALESCE(i.total_net,0)<>0) AS has_nonzero
      FROM market_daily_history h LEFT JOIN institutional_trading_daily i
        ON i.trade_date=h.trade_date AND i.stock_code=h.stock_code AND i.market=h.market
      WHERE h.trade_date=$1::date AND h.market=$2 AND h.close_price>0 AND h.trade_value>0`,[date,market]);
    if(expected.length<MIN_DAILY_ROWS[market])throw Error('當日有效收盤價母體不足');
    const report=await fetchVerifiedDailyReport(market,date);
    const result=await reconcileVerifiedDailyReport(expected,report,market,date);
    await upsertInstitutionalRows(result.rows);
    const [conflict]=await sql.query(`SELECT COUNT(*)::int AS n FROM institutional_trading_daily
      WHERE trade_date=$1::date AND market=$2 AND stock_code=ANY($3::text[])
        AND (source IS DISTINCT FROM $4 OR total_net IS DISTINCT FROM 0 OR foreign_net IS DISTINCT FROM 0
          OR foreign_dealer_net IS DISTINCT FROM 0 OR trust_net IS DISTINCT FROM 0 OR dealer_net IS DISTINCT FROM 0
          OR dealer_proprietary_net IS DISTINCT FROM 0 OR dealer_hedge_net IS DISTINCT FROM 0)`,
      [date,market,result.rows.filter(r=>r.source===ZERO_SOURCE).map(r=>r.code),ZERO_SOURCE]);
    if(Number(conflict?.n)>0)throw Error('寫入後零值核對發現衝突');
    const pair=(await readDailyPairing(sql,date)).find(x=>x.market===market);
    const codeDigest=require('node:crypto').createHash('md5').update(expected.map(x=>x.stock_code).sort().join(',')).digest('hex');
    if(!pair||pair.code_digest!==codeDigest||Number(pair.expected)!==result.expected||Number(pair.matched)!==result.expected)
      throw Error('寫入後逐股核對未達 100%');
    if(pair.exact_digest!==expectedDailyDigest(expected,result.rows))
      throw Error('寫入後逐股七欄數值或成交價量已變更，須重新核對');
    const {rows,...stats}=result;
    const proof={version:1,validationPolicy:'v2.7.1.10',date,...stats,digest:pair.digest};
    await sql.query(`INSERT INTO sync_status(source,last_attempt_at,last_success_at,status,row_count,error_message,updated_at)
      VALUES($1,NOW(),NOW(),'success',$2,$3,NOW()) ON CONFLICT(source) DO UPDATE SET
      last_attempt_at=NOW(),last_success_at=NOW(),status='success',row_count=EXCLUDED.row_count,
      error_message=EXCLUDED.error_message,updated_at=NOW()`,[VERIFIED_SOURCE(market),result.expected,JSON.stringify(proof)]);
    await markSuccess(source,rows.length);
    return {ok:true,market,tradeDate:date,rows:rows.length,...proof};
  }catch(e){
    try{await markError(source,e)}catch{}
    return {ok:false,market,tradeDate:date,preservedLastGood:true,error:String(e?.message||e)};
  }
}

async function runInstitutionalSync({date=taipeiTodayIso(),sql=getSql()}={}){
  if(date!==taipeiTodayIso())throw Error('每日法人同步僅允許當日；歷史補算使用獨立流程');
  await ensureInstitutionalHistorySchema();
  const {readMarketDateGate}=require('./market-dynamic-date-gate');
  const gate=await readMarketDateGate(sql);
  if(!gate.ok||gate.sourceDate!==date)return {httpStatus:202,body:{ok:false,pending:true,date,reason:'today-price-not-aligned',preservedLastGood:true}};
  const existing=await readDailyInstitutionalVerification(sql,date);
  const markets=await Promise.all(DAILY_MARKETS.map(m=>syncExactMarket(sql,m,date,existing.markets.find(x=>x.market===m))));
  const verified=await readDailyInstitutionalVerification(sql,date);
  const ok=markets.every(x=>x.ok)&&verified.ok;
  return {httpStatus:ok?200:202,body:{ok,pending:!ok,date,source:'institutional_trading_daily',
    markets,verification:verified,partial:!ok,preservedLastGood:!ok}};
}

async function institutionalCoverageByDate(market, limit = 550) {
  await ensureInstitutionalHistorySchema();
  const sql = getSql();
  const bounded = Math.max(20, Math.min(650, Number(limit) || 550));
  const rows = await sql.query(`
    WITH calendar AS (
      SELECT trade_date, COUNT(DISTINCT h.stock_code)::int AS expected_rows
      FROM market_daily_history h
      JOIN market_company_profile p ON p.stock_code=h.stock_code AND p.market=h.market
      WHERE h.market=$1 AND p.stock_code ~ '^[0-9]{4}$'
      GROUP BY trade_date
      ORDER BY trade_date DESC
      LIMIT $2
    ), inst AS (
      SELECT trade_date, COUNT(DISTINCT stock_code)::int AS actual_rows
      FROM institutional_trading_daily
      WHERE market=$1 AND stock_code ~ '^[0-9]{4}$'
      GROUP BY trade_date
    )
    SELECT c.trade_date::text AS d,c.expected_rows,COALESCE(i.actual_rows,0)::int AS actual_rows
    FROM calendar c LEFT JOIN inst i USING (trade_date)
    ORDER BY c.trade_date DESC
  `, [market, bounded]);
  return rows.map(row=>{
    const expected=Math.max(0,Number(row.expected_rows)||0),actual=Math.max(0,Number(row.actual_rows)||0);
    const coveragePct=expected?Number((actual/expected*100).toFixed(1)):0;
    // Official institutional reports can omit a small number of non-common securities.
    // Treat a date as complete only when coverage is high enough to avoid preserving a partial import forever.
    const complete=expected>0&&coveragePct>=85;
    return {tradeDate:String(row.d||'').slice(0,10),expectedRows:expected,actualRows:actual,coveragePct,complete};
  });
}

async function existingInstitutionalDates(market, limit = 550) {
  const coverage=await institutionalCoverageByDate(market,limit);
  return new Set(coverage.filter(x=>x.complete).map(x=>x.tradeDate));
}

// v2.6.5.16: market_daily_history is the canonical trading calendar.  Using it
// avoids repeatedly calling institutional endpoints on weekends/holidays and
// makes deep backfill resume from the exact dates already persisted in DB.
async function marketTradingDates(market, targetTradingDays = STORAGE_POLICY.raw.institutional) {
  const sql = getSql();
  const rows = await sql.query(`
    SELECT trade_date::text AS d
    FROM (
      SELECT DISTINCT trade_date
      FROM market_daily_history
      WHERE market=$1
      ORDER BY trade_date DESC
      LIMIT $2
    ) x
    ORDER BY d DESC
  `, [market, Math.max(20, Math.min(STORAGE_POLICY.raw.price, Number(targetTradingDays) || STORAGE_POLICY.raw.institutional))]);
  return rows.map(x => String(x.d).slice(0,10)).filter(Boolean);
}

function historyProgress(covered, target) {
  return target > 0 ? Number((Math.min(covered, target) / target * 100).toFixed(1)) : 0;
}

async function runInstitutionalBackfill({ targetTradingDays = STORAGE_POLICY.raw.institutional, maxNewDays = 12, maxRunMs = 45000, concurrency = 3 } = {}) {
  await ensureInstitutionalHistorySchema();
  const started = Date.now();
  const target = Math.max(20, Math.min(STORAGE_POLICY.raw.institutional, Number(targetTradingDays) || STORAGE_POLICY.raw.institutional));
  const perMarketBudget = Math.max(1, Math.min(20, Number(maxNewDays) || 12));
  const workerCount = Math.max(1, Math.min(4, Number(concurrency) || 3));
  const addedDates = { '上市': [], '上櫃': [] }, errors = [], markets = {};

  const runMarket = async market => {
    const coverageBefore = await institutionalCoverageByDate(market, Math.max(550, target + 30));
    const existing = new Set(coverageBefore.filter(x=>x.complete).map(x=>x.tradeDate));
    const calendar = await marketTradingDates(market, target);
    const fetchDay = market === '上市' ? fetchTwseInstitutionalDay : fetchTpexInstitutionalDay;
    const missing = calendar.filter(d => !existing.has(d));
    let attempts = 0, cursor = 0;
    const maxAttempts = Math.max(perMarketBudget, perMarketBudget * 3);
    const worker = async () => {
      while (cursor < missing.length && attempts < maxAttempts && addedDates[market].length < perMarketBudget && Date.now() - started < maxRunMs) {
        const iso = missing[cursor++]; attempts++;
        try {
          const rows = await fetchDay(iso);
          if (!rows.length) { errors.push({ market, tradeDate: iso, error: 'official report returned 0 rows' }); continue; }
          await upsertInstitutionalRows(rows);
          existing.add(iso);
          if (addedDates[market].length < perMarketBudget) addedDates[market].push({ tradeDate: iso, rows: rows.length });
        } catch (e) { errors.push({ market, tradeDate: iso, error: String(e?.message || e) }); }
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    const coverageAfter = await institutionalCoverageByDate(market, Math.max(target + 5, 30));
    const afterMap = new Map(coverageAfter.map(x=>[x.tradeDate,x]));
    const covered = calendar.filter(d => afterMap.get(d)?.complete).length;
    const partialDates = calendar.map(d=>afterMap.get(d)).filter(x=>x&&!x.complete);
    markets[market] = {
      targetTradingDays: target,
      availableMarketCalendarDays: calendar.length,
      coveredTradingDays: covered,
      complete: calendar.length >= target && covered >= target,
      waitingForMarketHistory: calendar.length < target,
      progressPct: historyProgress(covered, target),
      missingWithinAvailableCalendar: Math.max(0, calendar.length - covered),
      partialDates: partialDates.slice(0,12),
      worstCoveragePct: partialDates.length?Math.min(...partialDates.map(x=>x.coveragePct)):100,
      addedThisRun: addedDates[market].length,
      attempts, concurrency: workerCount
    };
  };
  await Promise.all(['上市','上櫃'].map(runMarket));

  const complete = ['上市','上櫃'].every(m => markets[m]?.complete);
  return {
    ok: complete || addedDates['上市'].length > 0 || addedDates['上櫃'].length > 0 || errors.length === 0,
    complete, targetTradingDays: target, source: 'institutional_trading_backfill', markets,
    addedDates, errors: errors.slice(0,16), elapsedMs: Date.now() - started
  };
}

async function readInstitutionalHistoryHealth() {
  await ensureInstitutionalHistorySchema();
  const sql = getSql();
  const rows = await sql.query(`
    WITH latest AS (
      SELECT market, MAX(trade_date) AS max_date
      FROM institutional_trading_daily
      GROUP BY market
    )
    SELECT d.market, COUNT(*)::int AS rows, COUNT(DISTINCT d.trade_date)::int AS trading_days,
      MIN(d.trade_date)::text AS min_date, MAX(d.trade_date)::text AS max_date,
      COUNT(*) FILTER (WHERE d.trade_date=l.max_date)::int AS latest_rows,
      MAX(d.updated_at)::text AS updated_at
    FROM institutional_trading_daily d
    JOIN latest l ON l.market=d.market
    GROUP BY d.market
    ORDER BY d.market
  `);
  const out = { totalRows: 0, markets: {} };
  for (const row of rows) {
    const item = {
      rows: Number(row.rows) || 0, tradingDays: Number(row.trading_days) || 0,
      minDate: String(row.min_date || '').slice(0,10), maxDate: String(row.max_date || '').slice(0,10),
      latestRows: Number(row.latest_rows) || 0, updatedAt: row.updated_at || null
    };
    out.totalRows += item.rows;
    out.markets[row.market] = item;
  }
  return out;
}

module.exports = {
  fetchTwseInstitutionalDay, fetchTpexInstitutionalDay, fetchTpexInstitutionalLegacyDay,
  ensureInstitutionalHistorySchema, upsertInstitutionalRows, readInstitutionalForStock,
  institutionalHistoryIsFresh, runInstitutionalSync, readDailyInstitutionalVerification, taipeiTodayIso, DAILY_VERIFICATION_START, runInstitutionalBackfill, readInstitutionalHistoryHealth, institutionalCoverageByDate,
  _test: {
    cleanCode, num, ymdToIso, rocToIso, recentWeekdays, parseTwseAll, parseTpexModernAll, parseTpexLegacyAll, verifyDailyReport, verifyTpexAllHtml, measureDailyCoverage, reconcileDailyReport, reconcileVerifiedDailyReport, expectedDailyDigest, validDailyProofPolicy
  }
};
