# StockZone v2.7.1.9
基礎版本：本次提供的 v2.7.1.8 完整專案。將 ZIP 解壓縮後以相同路徑覆蓋原專案，再部署。沒有新增 API 或變更 Vercel cron 設定。
 
- 21:00：僅當日、兩市價格日期一致；驗證 TWSE / TPEx 日報狀態、日期、官方宣告筆數、欄位、唯一代號及可解析數值。確認官方報表完整後，才將有效成交股票中確未列報的股票補上 0 股；既有非零與日報衝突時留待核查。
- 逐股以交易日、代號、市場連結收盤與七個法人數值。當日兩市實際配對 100% 且驗證摘要匹配才准許新計算。資料不足時保留上一份合格快照。原金額公式及 97% 相對筆數門檻保留。
- 23:35：法人與 XY／資金金額的補算不因 W3 已完成而跳過；已完成 W3 不重複計算。休市判定與 API 數量未改。
- 每日推薦／延伸股票邊框：實際 selectedBranch=strong 使用藍色；emerging 及無分支資料不變。
- 前瞻性資料完整性規則自 2026-12-23 起，既有歷史資料及公式不重算。此次未直接修改正式 Neon，也未部署。
- 測試：本地正式程式及模擬資料通過 v2719-daily-integrity、institutional-history、v2702-fundflow-schedule、v2714-featured、v2711-recovery、app-version、project-layout、fundflow-xy、featured-neon、market-topics、capital-money。未以正式 Neon 或實際當日官方 API 端到端執行；官方來源若整晚未發布完整日報，仍會顯示待同步而非造資料，隔日需檢查該日缺漏。
