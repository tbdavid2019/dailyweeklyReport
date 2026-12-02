# Daily Report Agent 概念簡報

- **作者** tbdavid2019
- **日期** 2026-12-02

## 概要

同事在工作日交日報，可回信、登入網站或用自己的 LLM 透過 API 操作。系統協助解讀回信、追蹤缺交、整理週報草稿。小組長負責選擇、編修和提交週報，大 PM 負責人員與組織異動、週報排程和繳交管理，大主管收到獨立的逾期日報清單。公司同事登入後可查閱全公司的已提交報表。

## 已確認的使用流程

| 場景 | 規則 |
| --- | --- |
| 日報 | 每人每個應出勤工作日一份。可由本人提交或由有權限的主管編修。超過 7 天後，各入口一律禁止寫入。 |
| 請假 | 同事可提前登記自己的請假。同一工作日請假累計滿 8 小時免交日報及催繳。未滿 8 小時仍要交。 |
| 缺交 | 回報當天催本人。下一個工作日早上二催、下午通知組長。日報當天算第一個工作日，第三個工作日仍缺交就列入寄給大主管的獨立清單。 |
| 日曆與時區 | 依人事行政總處辦公日曆判斷工作日與補班。環境變數 `APP_TIMEZONE` 預設 `Asia/Taipei`。個人時區用於顯示提交、通知及會議時間。 |
| 組織 | 同一人同一時間歸屬一個小組。大 PM 可成立單位、設定組長並按生效日調組。週報按每筆日報當天的小組歸屬彙整。 |
| 週報 | 涵蓋上週的台灣工作日，預設週二下午開會。大 PM 可改當週的會議與交件時間。組長可採用、編修或替換草稿。首次提交後，到會議結束滿 7 天前，組長每次儲存成功即更新全公司可查閱的版本。 |
| Jira | 同事可設定個人 Jira 憑證。未設定時用共用憑證。查到的工單資料可以隨正式週報讓全公司查閱，包含 Jira 上受限的工單。 |
| 查詢與匯出 | 同事可確認自己的繳交狀態並查閱全公司已提交的日報、週報。原始回信僅本人和大 PM 可查閱。日報矩陣依日期和專案篩選，顯示職能、姓名、信箱、專案及每日摘要，支援 SheetJS 匯出 `.xlsx`。 |

## 七位 Goldfish 審查後的設計建議

### 回信保持彈性，三個入口共用寫入規則

- 一封信可同時提交日報及登記未來的假。LLM 讀一般對話，提出日報或請假操作，並整理摘要、保留單號和會議名稱。身分、權限、期限和版本由伺服器判定。Web、Email Worker 和員工 API 共用同一組規則。若補報日期和回信地址指向不同日期，先回信確認。明確的操作可先寫入，回執逐項標示成功、需要澄清或已過期。
- 回執寄送失敗或 D1 回應逾時，都可能讓相同操作再跑一次。以同一請求識別碼記錄寫入和結果，再次收到時回傳原結果。請假若有重疊時段，只計實際覆蓋時數。對已修改的日報用版本檢查，避免延遲的郵件結果覆寫稍後儲存的內容。[D1 交易](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch) · [D1 重試指引](https://developers.cloudflare.com/d1/best-practices/retry-queries/)
- 建議以 Email OTP 做員工登入，API Token 只繼承該同事的權限，使用者可隨時撤銷。Email 入口使用公司郵件系統提供的寄件身分保證。若無法確認是本人寄出，就透過已登記信箱請當事人登入確認。DMARC 驗證的是寄件網域對齊，個別信箱的寄件權仍取決於公司郵件系統。[Cloudflare 郵件驗證指引](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#authentication-results)

### 催繳清單以當下的缺交狀態為準

- 改用每日觸發的 UTC Cron，依系統時區與官方日曆判斷應發通知。建議把日曆存入 D1 並保留版本，缺日期時先暫停受影響的通知並在管理介面顯示原因。例：週五缺交、週六補班、週一上班，應在週六二催，週一才是第三個工作日。[官方辦公日曆](https://data.gov.tw/dataset/14718) · [Cloudflare Cron](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- 分開保存日報、請假和通知。每個人、每個回報日期、每個提醒階段只建一筆待寄紀錄，發送前重查是否已交或已免交。建議按日報日期找當時的組長，避免調組後把催繳責任交給新組長。後續清單會排除已補交的項目，主管可從網站查看最新狀態。
- SES 已接受一封郵件時，連線仍可能在 Worker 收到回應前中斷。保留發送嘗試與結果，明確暫時失敗才自動重試，結果不明列入管理清單。正式上線前確認同一 SES 區域的 SMTP 憑證、寄件身分、正式寄送權限與配額。首選 465 搭配 TLS，若用 587 則使用 STARTTLS。在專用報表子網域啟用 plus addressing，從 Email Worker 的 `message.to` 讀日期，並用公司信箱實測收發。[Workers TCP sockets](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/) · [SES SMTP](https://docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html#smtp-credentials-connect) · [SES 正式寄送](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html) · [Cloudflare 收信路由](https://developers.cloudflare.com/email-service/configuration/email-routing-addresses/#subaddressing)

### 讓組長保有草稿和正式週報的編修控制

- 用固定人員 ID 和工作日期識別日報，用團隊和週期識別週報。信箱或小組變動時沿用人員 ID。回報或補交都依該日期解析組織歸屬。`Proj` 用於專案查詢，週報仍按實際小組整理。矩陣要可分辨已交、未交、免交及尚未到期。
- 草稿預先勾選各組當週的工作項目，組長可取消勾選、修改或補充。將同一人同一單號的多天進度合併並保留實質變更。人力、緊急度、請假安排、交期或阻礙等內容由組長補足。重新產生草稿時保留組長既有編修和已提交內容。
- 首次發佈使用「提交」。已提交的週報使用「儲存」，更新成功時顯示「已更新，全公司可查閱」及最後更新時間。自動生成項目由組長挑選後才會進入編修內容。
- 草稿生成時集中補查報表中已有的 Jira 單號。同一 Jira 站點、憑證及單號在當次生成只查一次。可以帶入標題、狀態和到期日。查詢失敗時仍保留原日報和單號，並顯示補查狀態。個人憑證由後端加密保存，API Token 和 Jira 憑證各有用途。[Jira 工單 API](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/) · [Jira Cloud 憑證](https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/)

## 範圍與方案取捨

- **交付範圍**包含日報催繳與升級、自然語言回信、請假、員工入口、日報矩陣與 Excel 匯出、API Token、Jira 補查、組織管理及週報編修與提交。以單一 Cloudflare Worker、Hono、D1、`nodejs_compat`、`postal-mime`、AWS SES SMTP 和 OpenAI 相容 API 支援這些流程。
- **單一管理 Token**只能表示請求持有同一組金鑰，無法辨識是哪位同事提交、哪位組長編修。建議使用具個人身分的帳號與權限。
- **單筆日報加 `reminded` 狀態**會讓以紀錄是否存在判斷缺交的查詢把二催對象漏掉。推薦獨立記錄提交、免交及催繳狀態。
- **個人 LLM 接入**以可撤銷 Token 的 HTTP API 為優先。若採 MCP，可沿用同一 API、個人憑證和寫入規則。Jira 查詢範圍先聚焦於已回報的單號。

## 待確認與交付順序

1. 日報寫入的精確截止。建議回報日後第 7 個日曆日結束時鎖定。例如週一日報可補到下週一 23:59 台灣時間。仍需定稿的細節包括第三天通知時間，以及補交或請假登記和催繳同時發生時的呈現。
2. 交付順序維持先輸出專案目錄與 `wrangler.toml` 範本，接著交付 `schema.sql`，後續依序實作 SMTP 寄信、Email Worker 與 LLM 意圖處理、Hono API 與前端。上線驗收涵蓋補班週六、連假、日報第 7 天邊界、同一封信重送、調組後補報、SMTP 結果不明、週報改期與重產，以及已提交週報儲存後立即更新。

本次完成獨立概念審查與文件整理。實際 SES 收發、公司郵件身分保證、Jira 查詢和日曆匯入需在實作後驗證。
