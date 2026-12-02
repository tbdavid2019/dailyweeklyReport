# Design

## Context

本案從空專案建立。使用 Cloudflare Workers、Hono、D1、Email Routing、AWS SES SMTP、OpenAI 相容 API 和瀏覽器端 SheetJS。完整架構圖、設定範例、資料模型與檔案清單見 [EGM 設計草稿](../../../design_draft.md)。本 change 的 `specs/` 定義驗收行為，`tasks.md` 定義交付順序。

## Goals / Non-Goals

- 共用 Email、Web 和 API 的日期、身分、權限、去重及版本檢查。
- 保留三種各自可追蹤的狀態：日報或週報提交、日報繳交義務、郵件寄送。
- 個人 LLM 透過有憑證的 HTTP API 整合。MCP 可使用相同 API。Jira 整合讀取報表已出現的單號。

## Decisions

1. **單一 Worker + D1。** `fetch`、`email`、`scheduled` 共享 TypeScript 業務規則與資料庫。Hono 提供 API 和頁面，Workers Static Assets 提供瀏覽器資產。文字資料在 D1，Excel 在瀏覽器生成。單機 PostgreSQL 和 Docker Compose 能掌握主機，但需要另管主機、備份及收信通道。專案維持 Workers + D1，部署無須 R2 訂閱。
2. **依業務日期讀取組織及截止。** D1 儲存日期、UTC 事件時刻與組織有效期間。日報以 `(user_id, report_date)` 唯一，週報以 `(team_id, cycle_id)` 唯一。共用操作服務在提交時檢查寫入窗口，使用具版本條件的更新和 D1 `batch()` 將修改及結果放入同一交易。使用 UTC Cron 和台灣工作日判斷到期階段，包含補班週六。
3. **郵件處理與報表寫入分開。** 用 `postal-mime` 取正文，從 `message.to` 取日期。郵件可重試記錄帶完整操作的身分與處理結果。LLM 輸出經驗證的結構化意圖，由伺服器按操作套用。日期或個人寄件身分不明時走確認。用 Workers TCP sockets 相容的 `worker-mailer` 接 SES，依 SMTP 結果標記接受、暫時失敗、永久失敗或結果不明。通知以唯一鍵原子領取，寄前重查繳交及請假狀態。
4. **以身分區隔報表欄位。** 公司信箱 Email OTP 建立短效登入驗證，工作階段用安全 Cookie。個人 API Token 存雜湊並可撤銷。原文僅從日報本人和大 PM 可用的獨立端點查閱，輸出以純文字處理。一般矩陣、週報生成及 Excel 匯出均使用摘要。個人 Jira 憑證由 Worker Secret 提供的密鑰加密，只傳給預設 Jira 站點。
5. **候選草稿獨立，週報儲存即發佈。** 生成草稿以歷史組別取可用摘要，集中補查 Jira，保存候選項目供組長選入。首次提交紀錄發布時間，後續在會後 168 小時內的儲存更新同一份公開週報的版本。詳情從主資料庫讀取且禁止快取。
6. **主用及備援 LLM。** 每個 LLM 請求共用主用 `LLM_BASE_URL`、`LLM_MODEL`、`LLM_API_KEY` 和選用的 `LLM_FALLBACK_BASE_URL`、`LLM_FALLBACK_MODEL`、`LLM_FALLBACK_API_KEY`。備援可指向不同供應商或模型。對連線失敗、逾時、HTTP 408、429、5xx 或結果格式驗證失敗，依序最多各呼叫一次。一般設定及請求錯誤直接顯示。各端點有獨立逾時。記錄端點角色及錯誤類型，不記錄正文或憑證。收信在所有端點失敗時保留原文及重試狀態。即時 API 回傳可重試錯誤，週報保留已存在的草稿、編修及發布內容。

## Risks / Trade-offs

- **公司信箱能否確認個人寄件者。** 用公司郵件實測判斷可直接處理的已登記信箱。只有網域對齊等不足以識別個人的情況走本人確認，避免把他人郵件寫入錯的人員。
- **SES 接受後連線中斷。** 操作識別碼能去重資料寫入，但 SMTP 最後回覆中斷時無法保證唯一寄送。保留結果不明供大 PM 處理，只自動重試明確暫時失敗。
- **辦公日曆缺漏、外部 API 慢或失敗。** 日曆經驗證後才替換，缺日期的通知暫停。郵件持久化後可分批重試。週報的 Jira 補查按憑證及單號去重，失敗時保留日報內容並在草稿呈現查詢結果。外部處理單次限制批量，避免超過 Worker 執行額度。

## Migration Plan

1. 建立測試 Worker 和 D1，使用 `schema.sql` 初始化，匯入大 PM、測試名冊、組織和官方日曆。
2. 分別設定 SMTP、LLM、Jira、OTP 及憑證加密密鑰。設定報表子網域及 Email Routing，以指定公司信箱實測往返。定時催繳維持停用。
3. 驗證登入、日報、組織、催繳預覽、週報發布及原信權限後，由大 PM 設定啟用日與收件人。寄送出現問題時先停用催繳；回復應用程式版本時保留相容的 D1 資料與通知處理結果。
