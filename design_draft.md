# Daily Report Agent

- **作者** tbdavid2019
- **狀態** 草稿
- **日期** 2026-12-02

## 概要

Daily Report Agent 讓同事用回信、網站或自己的 LLM 提交日報和登記請假。系統依台灣辦公日曆追蹤繳交狀況，替組長整理週報草稿，並讓全公司同事登入查閱已提交的日報和週報。大 PM 維護組織和週報時程，大主管收到第三個工作日仍缺交的獨立清單。

## 要解決的問題

日報與週報有不同的繳交人和時限。每位同事每天的工作紀錄要能對到正確日期，組長每週則要從這些紀錄整理小組進度。只記每個人的目前小組，會讓調組前的工作和補交日報出現在錯誤的週報。只看日報表有沒有紀錄，也可能把已催未交的人當成已交。系統需要依回報日期判斷組織歸屬、繳交義務，以及缺交清單的處理進度。

## 目標

- **日報繳交與補寫**。每人每個應出勤工作日一份。自然語言回信可提交日報、引用上一工作日的內容，以及登記未來請假。系統保留可追溯的回信原文，整理掉簽名及引用串，保留單號、專案標籤、會議名稱和工作進度。超過 7 天後，各寫入入口一律鎖定該日報。
- **請假與催繳**。同事可自行登記請假。同一工作日累計滿 8 小時即免交，未滿 8 小時仍須繳交。回報當天催本人，次一工作日早上二催、下午通知組長，第三個工作日仍未交再寄給大主管。依台灣辦公日曆判斷工作日，含補班日。個人顯示時區可調整。
- **公司內部查閱與匯出**。同事用公司信箱的 Email OTP 登入，可確認自己的繳交狀態，查閱全公司的已提交報表，按日期和專案篩選日報矩陣，並匯出 `.xlsx`。同事可建立及撤銷個人 API Token，供自己的 LLM 依本人權限操作。
- **組織與週報排程**。大 PM 可建立單位、指定組長、安排人員調組、管理各組的繳交狀況，並調整個別週次的會議和交件時間。調組以生效日為準，補交及週報彙整依日報日期找到當時的小組。
- **週報草稿與編修**。系統替組長整理上週工作日的進度，預先勾選可納入的工作項目。組長可修改、增補、取消勾選或自行撰寫，再首次提交。已提交的週報在會議結束滿 7 天前，每次儲存成功即更新公司可見版本。系統重新產生的草稿可供組長挑選加入。
- **Jira 補充資料**。查詢已回報的 Jira 單號，補入標題、狀態、到期日等資料。作者有設定個人 Jira 憑證時使用該憑證，未設定時使用共用憑證。查到的工單資料可以隨週報供全公司同事查閱。

## 範圍邊界

- 請假紀錄供日報繳交和催繳判定使用。
- Jira 功能為查閱及補充報表中的工單資訊。個人 LLM 透過員工 API 操作，MCP 可使用同一 API。
- 週報的自動草稿來自已回報的工作。小組長補上人力、工作量、緊急度、交期或阻礙等需要人工判斷的內容。

## 待定的設計細節

技術方案明訂日報第 7 天的時刻邊界、各級通知時間，以及收到重複或互相衝突的寫入時如何回報。正式啟用前需驗證公司郵件系統能確認個人寄件身分，以及 SES、Jira 和台灣辦公日曆能在部署環境使用。

## 關鍵使用情境

### 同事用一封信交日報及預先請假

- **前提**。同事有已驗證的公司信箱，目標日報仍可寫入。
- **操作**。同事回覆「今天同昨天，另外修了登入問題，下週五請假 8 小時」。
- **結果**。系統提交正確日期的日報，登記下週五的請假，並回信顯示兩項處理結果。同一封信重送時只套用一次。請假 8 小時的工作日會免交，只有 3 小時則照常催報。

### 工作日缺交逐級通知

- **前提**。某個週一到週三都上班，同事週一應繳日報且未請滿 8 小時。
- **操作**。週一日報未交，週二二催後仍未補交。
- **結果**。系統週二下午通知組長，週三仍缺交才列入大主管的清單。每次發送前重查繳交及請假狀態。遇到國定假日順延，補班日照算。

### 大 PM 調組，組長提交並更新週報

- **前提**。同事週四從 A 組調到 B 組，並在可寫入期限內補交週三的日報。
- **操作**。A、B 組長各自產生草稿，編修並提交。大 PM 將當週會議從週二改到週四。A 組長會後修改並儲存已提交的週報。
- **結果**。週三補交的內容歸 A 組，週四起的工作歸 B 組。改期後週報仍涵蓋原本的上週工作日。會議結束滿 7 天前儲存成功即更新公司可見版本。

### 同事透過 API 查看及更新報表

- **前提**。同事以公司信箱登入並建立個人 API Token。
- **操作**。同事查閱另一位同事已提交的週報，接著用自己的 LLM 補交本人在允許期限內的日報。
- **結果**。公司範圍的查閱和個人範圍的寫入各自成功。用同一 Token 修改他人的日報或超過 7 天的日報會被拒絕。撤銷 Token 後，後續請求失效。

## 技術方案

### 系統架構

以單一 TypeScript Cloudflare Worker 處理 Hono 網站與 API、`email()` 和 `scheduled()`。三個入口使用同一個 D1 資料庫。日報與請假的寫入共用身分、日期、期限及版本檢查。LLM 透過原生 `fetch` 連接 OpenAI 相容 API，負責讀懂自由文字和整理報表。應用程式負責資料修改。

```mermaid
flowchart LR
  P[同事與主管] --> W[Hono 網站與 API]
  A[個人 LLM] --> W
  E[公司信箱回覆] --> R[Cloudflare 收信與郵件身分驗證]
  R --> I[Email Worker 與 LLM 意圖解析]
  W --> S[共用寫入規則]
  I --> S
  S --> D[(D1)]
  W --> D
  C[Cron] --> N[日曆同步與到期待辦]
  N --> D
  N --> M[AWS SES SMTP]
  W --> G[週報草稿生成]
  N --> G
  G --> J[Jira 與摘要 LLM]
  G --> D
  M --> E
```

### 日期、請假與通知

- 業務日期使用 `APP_TIMEZONE`，預設 `Asia/Taipei`。儲存事件時刻時一律用 UTC，儲存報表歸屬日期時用 `YYYY-MM-DD`。個人 IANA 時區只影響時刻顯示。依人事行政總處日曆的工作日標記判定出勤，補班週六納入。同步時驗證整年日期及欄位後才替換日曆版本，缺資料時暫停受影響的自動催繳，並在大 PM 介面列出缺漏。[官方日曆資料集](https://data.gov.tw/dataset/14718)
- 以回報日為第 0 個日曆日，到第 8 天的當地 00:00 時停止寫入。例如週一日報可補到下週二 00:00 前。Web、API、回信及主管手動補登都在提交時檢查同一截止。已處理的請求重送只回傳原結果。請假可預先登記，已過日期的請假變更也用同一回溯期限，避免透過請假改寫已結算的缺交狀態。
- 請假按人員與業務日期保存，最多 480 分鐘。整天請假記 480 分鐘。有起迄時間的請假使用實際覆蓋分鐘數。只有總時數時可直接填寫當日已請總時數。既有紀錄和新文字無法判定是新增還是更正時，回覆請同事確認總時數。滿 480 分鐘即免交。已提交的日報仍可從矩陣查閱。
- 建議的通知時間可在大 PM 介面調整。回報當天 17:30 提醒本人，下一個工作日 09:30 二催、15:00 通知組長，第三個工作日 10:00 將仍缺交的項目彙整寄給大主管。第三天清單按專案分組，專案可指定收件人，未設定時用公司預設收件人。同一收件人收到一封彙整信。組長依日報當天的組織關係查找，找不到可用信箱時顯示於大 PM 待處理清單。補交或免交後，後續通知立即停止。
- UTC Cron 每 5 分鐘執行一次。只領取到期且符合工作日的通知，從啟用日開始追蹤。過期階段由管理介面標示，後續已合格階段照常執行。正式寄送前重查日報與請假。唯一通知鍵防止 Cron 和手動觸發同時領取同一筆。SES 明確回覆暫時失敗才延後重試。寄送結果不明時，管理介面顯示該次嘗試的資料。預設關閉自動對正式名單寄送，手動測試使用預覽或指定測試收件人。[Cloudflare Cron](https://developers.cloudflare.com/workers/configuration/cron-triggers/) · [SES SMTP 回應](https://docs.aws.amazon.com/ses/latest/dg/troubleshoot-smtp.html)

### 收信、寄信與共用寫入

1. SES 用 `cloudflare:sockets` 相容的 `worker-mailer` 寄信，預設 465 隱式 TLS，可選 587 STARTTLS。用 `Reply-To: report+YYYY-MM-DD@報表收件網域` 綁定日期。首催主旨為 `[日報回報] MM/DD - 姓名`，並附前一工作日的摘要。二催主旨改用 `[補交提醒]`。寄信時保存接受、暫時失敗、永久失敗或結果不明，並在可取得時記錄 SES Message ID。[SES SMTP](https://docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html#smtp-credentials-connect) · [Worker Mailer](https://github.com/zou-yu/worker-mailer)
2. 在專用收件子網域設定 Cloudflare Email Routing、啟用 plus addressing 並將 `report` 路由到 Worker。從 `message.to` 取回報日期，使用 `postal-mime` 取正文。以公司郵件系統的個人寄件身分保證和註冊信箱綁定同事。只有域名驗證、轉寄讓身分無法確認，或日期不清楚時，保留待確認操作，將確認送到登記信箱。忽略自動回覆、退信和未知寄件者。寄送回執走同一 SES 出站服務。[Cloudflare 收信路由](https://developers.cloudflare.com/email-service/configuration/email-routing-addresses/#subaddressing) · [寄件驗證](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#authentication-results)
3. 收信先保存可重試的收件紀錄，接著解析為提交日報或登記請假等具結構的操作。日報日期優先採明確且無衝突的日期，其次是有效回信地址的日期，再其次是收件時的業務日期。遇到正文與回信日期衝突，回覆確認。LLM 可依前一工作日的已提交摘要解讀「同昨天」。收件當下保留原始純文字，整理結果移除簽名、免責聲明與引用串。遇到 LLM 暫時故障，由排程重新處理已保存的收件紀錄。
4. 每項操作帶入口請求識別碼。用 D1 `batch()` 一起提交成功寫入、版本與操作結果。重送只讀結果，編修時比對版本，延遲或過期寫入不能蓋掉較新的內容。一封信有多項操作時，明確且有效的項目可先寫入，回執列出每項結果。伺服器依入口取得操作者身分，模型輸出的身分欄位沒有授權效果。[D1 交易](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)
5. 日報意圖和週報生成共用 LLM 主備客戶端。主用模型逾時、限流、暫時服務錯誤或回應格式不符時，改呼叫各自配置的備援端點一次。所有端點都失敗時，保存原信和可重試狀態。即時 API 回傳可重試錯誤，週報保留既有草稿及已發布內容。

### 組織、週報與 Jira

- 人員使用固定 ID，Email 可由大 PM 更新，組別變動用生效日期記錄。部門或單位可包含多個小組，`Proj` 作為專案篩選欄位。人員即使換組或停用，已提交資料仍保留。組長替當時歸屬該組的成員補登，且受日報 7 天限制。
- 週報週期以業務時區週一為起點，涵蓋同一週到週日之間被官方日曆標為工作日的日期。系統在下一週週一 09:00 替各組產生草稿，組長也可手動重新生成。會議預設週二下午，交件截止獨立保存，大 PM 可按需要改期。實際會議結束時間可由大 PM 更新，儲存截止按會議結束後 168 小時計算。
- 草稿依歷史組別按人彙整，預選符合範圍的工作項目。同一人同單號保留時間順序及有變化的進度，跨人貢獻各自保留。組長可直接選取、編修或新增工作，以及人力、風險和交期等備註。重產只新增候選版本。首次提交即對全公司可見；後續儲存修改同一份已提交週報，保留首次提交時間、更新時間和版本。週報詳情走 D1 主庫且回應使用 `Cache-Control: no-store`，使儲存後的新讀取立即看到最新版。畫面顯示上次更新時間。
- Jira 補查只查報表已出現的單號。依作者取個人憑證，未配置才用共用憑證；沒有權限或暫時查不到時照常產生草稿並保留單號。每次生成按站點、有效憑證及單號去重，記錄 Jira 查詢時間。以已設定的 Jira 站點為查詢目標，密碼或 API Key 只經後端送給 Jira。週報可帶入已查到的工單資料，包含受限工單。初版以 Jira Cloud API Token 方式為配置範例，部署時確認實際 Jira 站點和憑證型態。[Atlassian 查詢工單](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/) · [Jira Cloud 憑證](https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/)

### 登入、畫面與 API

- 啟用的公司信箱可以請求 Email OTP。驗證碼有短效期限、猜測與寄送次數限制，僅可使用一次。登入後以 `HttpOnly`、`Secure`、`SameSite` Cookie 維持工作階段。個人 API Token 僅在建立時明文顯示，D1 保存雜湊，撤銷或帳號停用後即失效。Jira 個人憑證用 Worker Secret 提供的金鑰加密後保存。大 PM 帳號透過初次部署時的 D1 資料初始化指定。
- 同事可看全公司的已提交摘要及週報，自己的頁面另外顯示提交與請假狀態。原始回信僅本人和大 PM 可從個別日報查閱。組長在授權範圍內可編修摘要及補登。大 PM 的管理介面提供名冊、生效日、組長、部門與小組、週報行事曆、大主管收件人、催繳設定和異常寄送清單。瀏覽器使用官方 SheetJS 版本的打包檔，從已提交摘要匯出文字儲存格，保留工作內容、單號和全形字元。[SheetJS 發行來源](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/)

| 路徑 | 用途與權限 |
| --- | --- |
| `POST /api/auth/otp/request`、`POST /api/auth/otp/verify`、`POST /api/auth/logout` | 請求驗證碼、建立及結束工作階段。 |
| `GET /api/users`、`POST /api/users`、`PUT /api/users/:id` | 同事可查公司名冊。大 PM 新增人員或更新資料，組織異動使用具生效日的指派。 |
| `GET /api/reports?start=YYYY-MM-DD&end=YYYY-MM-DD&project=…`、`PUT /api/reports` | 日期範圍使用兩端包含，回傳矩陣狀態和已提交摘要。本人與具權限主管依範圍編修，請求含目標日期及現有版本。 |
| `GET /api/reports/:id/raw` | 只有日報本人與大 PM 可讀取原始回信。依登入身分檢查後回傳純文字，使用 `Cache-Control: no-store`。 |
| `GET /api/me/leave`、`PUT /api/me/leave/:date`、`POST /api/me/intents` | 自查與登記請假，或透過個人 Token 提交自由文字，回傳每項操作結果。 |
| `GET /api/me/tokens`、`POST /api/me/tokens`、`DELETE /api/me/tokens/:id`、`PUT /api/me/jira`、`DELETE /api/me/jira` | 由登入的本人管理個人 Token 和 Jira 連線，回傳金鑰設定狀態。 |
| `POST /api/weekly-summary` | 組長和大 PM 依日期、專案與可管理的小組範圍產生 Markdown 草稿。回傳草稿及來源週期，正式提交使用週報端點。 |
| `GET /api/weekly-reports`、`GET /api/weekly-reports/:id`、`PUT /api/weekly-reports/:id`、`POST /api/weekly-reports/:id/submit` | 全員讀取已提交週報。組長管理負責小組的草稿、首次提交及期內更新。 |
| `/api/admin/org-units`、`/api/admin/teams`、`/api/admin/projects`、`/api/admin/assignments`、`/api/admin/weekly-cycles`、`/api/admin/notifications` | 大 PM 管理組織、專案、日期與通知。歷史歸屬使用有效期間，變更保留操作者與時間。 |
| `POST /api/trigger-remind` | 大 PM 預覽適用名單或指定測試收件人，使用與 Cron 共用的判定規則。 |

### 專案目錄

`schema.sql` 是首版資料庫的交付檔。後續結構調整使用 D1 migrations，避免重新建立已有資料的表。前端頁面用 Hono JSX，瀏覽器程式獨立打包到 `dist/public`。

```text
dailyweeklyReport/
├── .env.example
├── .gitignore
├── package.json
├── package-lock.json
├── tsconfig.json
├── wrangler.toml
├── schema.sql
├── src/
│   ├── index.ts                  # fetch、email、scheduled 入口
│   ├── env.ts                    # bindings 與變數定義
│   ├── db.ts                     # D1 查詢與交易
│   ├── auth.ts                   # Email OTP、工作階段與個人 Token
│   ├── calendar.ts               # 官方日曆匯入及業務日期
│   ├── organization.ts           # 部門、小組與生效日
│   ├── reports.ts                # 日報、請假與寫入規則
│   ├── weekly.ts                 # 週報週期、草稿、提交與更新
│   ├── jira.ts                   # 站點查詢與憑證管理
│   ├── llm.ts                    # 意圖識別與摘要
│   ├── mail/
│   │   ├── smtp.ts                # AWS SES 發送及錯誤分類
│   │   ├── inbound.ts             # 收信、去重及驗證
│   │   └── reminders.ts           # 催繳、升級與回執工作
│   └── web/
│       ├── api.ts                 # Hono 路由與權限檢查
│       ├── pages.tsx              # 員工、組長、大 PM 頁面
│       ├── client.ts              # 矩陣、編修、週報和人員操作
│       ├── export-xlsx.ts         # 瀏覽器 Excel 匯出
│       └── styles.css
└── test/
    ├── reports.test.ts           # 截止、請假、權限、重送與調組
    ├── mail.test.ts              # 收信、SMTP 結果與升級
    └── weekly.test.ts            # 週期、Jira 查詢、發布及改期
```

### `wrangler.toml` 設定範例

此區塊為設計範例。正式名稱、網域、D1 ID 及 SES 區域依部署環境填入。Cron 使用 UTC，工作日與當地時刻由程式比對。收件路由先由 Cloudflare 管理介面設定，驗證公司回信後啟用。

```toml
name = "daily-report-agent"
main = "src/index.ts"
compatibility_date = "2026-12-02"
compatibility_flags = ["nodejs_compat"]

[triggers]
crons = ["*/5 * * * *"]

[assets]
directory = "./dist/public"
binding = "ASSETS"
run_worker_first = true

[[d1_databases]]
binding = "DB"
database_name = "daily-report-agent"
database_id = "00000000-0000-0000-0000-000000000000"

[vars]
APP_TIMEZONE = "Asia/Taipei"
APP_BASE_URL = "https://daily.example.com"
SMTP_HOST = "email-smtp.ap-northeast-1.amazonaws.com"
SMTP_PORT = "465"
SMTP_FROM = "report@reports.example.com"
REPORT_REPLY_DOMAIN = "reports.example.com"
LLM_BASE_URL = "https://llm.example.com/v1"
LLM_MODEL = "your-model"
LLM_TIMEOUT_MS = "10000"
# LLM_FALLBACK_BASE_URL = "https://backup-llm.example.com/v1"
# LLM_FALLBACK_MODEL = "your-backup-model"
JIRA_BASE_URL = "https://your-company.atlassian.net"
JIRA_SHARED_EMAIL = "jira-reports@example.com"
CALENDAR_DATASET_ID = "14718"
REMINDERS_ENABLED = "false"
```

`.env.example` 列出本機開發的佔位符，含 `APP_TIMEZONE=Asia/Taipei`。以忽略追蹤的 `.env` 提供 `SMTP_USER`、`SMTP_PASS`、`LLM_API_KEY`、選用的 `LLM_FALLBACK_API_KEY`、`JIRA_SHARED_API_TOKEN`、`AUTH_SECRET` 與 `JIRA_CREDENTIAL_KEY`。部署時透過 Workers Secrets 設定敏感值。`REMINDERS_ENABLED` 控制定時催繳，登入 OTP 和收信回執依各自的觸發條件寄出。[Workers 環境變數](https://developers.cloudflare.com/workers/configuration/environment-variables/)

### D1 資料模型

| 資料表 | 主鍵或唯一條件與用途 |
| --- | --- |
| `users` | 整數 `id`，正規化 `email` 唯一。保存 `name`、職能 `role`、`is_active`、`display_timezone` 及時間。管理權限另用 `is_pm` 與組長指派。 |
| `org_units`、`teams`、`projects` | 各自有固定 ID 和名稱，小組屬於單位。專案保存選用的大主管通知信箱。 |
| `team_memberships`、`team_leads` | 使用 `[effective_from, effective_to)`。成員指派保存人員、組別與專案，每人同一天最多一筆。組長指派保存組別、主管及有效期間。異動以單一交易結束舊區間及建立新區間。 |
| `calendar_days`、`calendar_imports` | 每個日期有工作日標記、備註和匯入版本。匯入保存年份、來源、校驗資訊及時間。 |
| `reports` | 唯一 `(user_id, report_date)`。保存 `raw_content`、`summary_content`、提交來源、版本、操作者及時刻。缺交由工作日、請假和提交事實推導。 |
| `leave_days` | 唯一 `(user_id, business_date)`，保存 0 至 480 的累計分鐘、已知時段和版本。 |
| `weekly_cycles` | 唯一 `week_start`，保存週期起訖、會議預定起訖、實際結束及交件時間。 |
| `weekly_reports`、`weekly_suggestions` | 週報唯一 `(team_id, cycle_id)`，保存小組編修內容、首次提交、更新時間和版本。候選草稿保存來源摘要、可選工作項目和生成時間。 |
| `inbound_mail`、`operation_receipts` | 收件用寄件身分與郵件識別碼去重，缺郵件識別碼時用內容摘要。寫入結果以入口、操作者及請求識別碼唯一保存，並用內容摘要識別重用相同識別碼的不同請求。 |
| `notifications`、`notification_attempts`、`report_settings` | 每人、回報日、階段唯一，管理到期、發送與處理結果。大主管摘要另用收件人與寄送日識別，重跑仍只處理原摘要。設定保存啟用日、通知時刻和預設收件人。 |
| `otp_challenges`、`sessions`、`api_tokens` | 保存一次性驗證資料、期限、Token 雜湊及撤銷時刻。OTP 驗證與消耗在同一交易完成。 |
| `jira_credentials` | 一位同事對已配置的 Jira 站點有一組個人憑證。保存 Jira 帳號、加密內容和更新時間。 |

使用外鍵約束關聯並禁止刪除已有報表參照的組織資料。索引對應日報日期範圍、成員有效期間、週報週期及到期通知。首次提交與後續編修分別保留提交時間和更新時間，所有版本衝突以後端條件式更新處理。

## 備選方案與取捨

### 單機 Docker Compose 與 PostgreSQL

這個方案會在同一台主機部署 Hono、排程和 PostgreSQL，可直接控制資料庫、備份與主機設定。出站信仍用 SES，收信需要公司信箱的 IMAP 或郵件 API，或另外保留郵件轉送入口。採用單機時，主機維護與故障復原會同時影響網站、排程和收信。專案選用 Workers、D1 與 Email Routing。前端由 Workers Static Assets 提供，報表文字存 D1，Excel 在瀏覽器產生，因此這些功能都能在沒有 R2 訂閱的情況下運作。[D1 費用](https://developers.cloudflare.com/d1/platform/pricing/) · [Email Routing 費用](https://developers.cloudflare.com/email-service/platform/pricing/) · [R2 開通](https://developers.cloudflare.com/r2/get-started/)

### 共用管理 Token

共用 Token 容易設定，可用於辨識持有同一組密鑰的請求。個人提交、停用帳號與組長編修都需要辨識操作者，因此採用公司信箱 OTP 和個人 Token，每次操作依操作者的權限判定。

### 以日報的 `reminded` 狀態追催

在日報表寫入 `reminded` 可以用一筆資料記下催繳，但以紀錄是否存在檢查缺交時，二催可能漏掉該同事，也很難追蹤各階段的寄送結果。採用獨立通知紀錄，發送前依日報及請假重新判斷。

### 已提交的週報再次發布

每次編修後再發布，可讓組長先保留只給編修者看的版本，但多一次手動操作，也可能讓同事繼續看到舊內容。採用首次提交後儲存即更新，重新產生的草稿仍由組長選入編修內容。

## 詳細實作計畫

按下列順序交付。專案使用單一 Worker 和 D1。開發和測試使用隔離的 D1 資料、公司測試信箱及測試收件人。

| 順序 | 檔案 | 實作內容 |
| --- | --- | --- |
| 1 | `wrangler.toml` | 將設定範例寫成專案設定，定義 Worker 入口、D1 binding、靜態資產、UTC Cron、預設台灣時區與部署佔位符。預設暫停對正式名單催繳。 |
| 1 | `.env.example` | 提供本機 Cloudflare、SES、LLM、Jira、登入及憑證加密所需的設定名稱和佔位符。 |
| 1 | `.gitignore` | 排除本機密鑰、Wrangler 狀態及生成的前端檔案，保留可版控的設定範例。 |
| 1 | `package.json` | 固定套件和開發指令。建置前端資產，產生 Worker binding 型別，執行型別與測試檢查。 |
| 1 | `package-lock.json` | 鎖定實際安裝的依賴版本，確保 CI 和部署使用同一組套件。 |
| 1 | `tsconfig.json` | 定義 Workers、TypeScript 和 Hono JSX 的編譯環境與檢查。 |
| 2 | `schema.sql` | 建立 D1 首版資料表、外鍵、唯一條件及查詢索引。以提交事實和通知紀錄分開建模，保留組織生效歷史，支援版本和重送判定。 |
| 3 | `src/env.ts` | 解析環境變數，驗證時區、SMTP 埠及功能啟用設定，讓各入口採用同一配置。 |
| 3 | `src/mail/smtp.ts` | 封裝 SES SMTP、兩種 TLS 模式、`Reply-To`、UTF-8 郵件與結果分類。讓登入、催繳和回執共用同一寄信入口。 |
| 4 | `src/db.ts` | 集中 D1 查詢及交易，為條件式更新、處理結果和寄送狀態提供一致的讀寫方式。 |
| 4 | `src/calendar.ts` | 解析官方辦公日曆和版本更新。提供工作日、第三個工作日、業務日期與截止時刻的計算。 |
| 4 | `src/organization.ts` | 維護小組、專案、組長與成員的有效期間。一次提交調組，避免人員在同一天被指派到兩個小組。 |
| 4 | `src/reports.ts` | 共用日報提交、請假、期限、修改權、原信查閱權和去重規則。日報矩陣查詢使用可公開欄位，個別原信透過獨立讀取。 |
| 4 | `src/llm.ts` | 用 `fetch` 呼叫 OpenAI 相容 API，驗證日報、請假和週報所需的結構化回應，保留業務單號與重要事實。 |
| 4 | `src/mail/inbound.ts` | 驗證寄件身分、解析信封及 MIME、保存待處理信件、提交已解析意圖並建立回執。對待確認的操作產生可追蹤的確認紀錄。 |
| 4 | `src/mail/reminders.ts` | 依工作日排入各階段，原子領取通知並於寄出前重查。第三天按大主管收件人寄獨立彙整信，保留 SES 故障或結果不明的紀錄。初次執行從啟用日開始。 |
| 4、5 | `src/index.ts` | 將 Email Worker、Cron 和 Hono 掛入同一個 Worker 入口，並把重新處理、日曆同步和草稿生成分批交給排程。 |
| 5 | `src/auth.ts` | 實作 Email OTP、工作階段、路由權限及可撤銷 Token，檢查帳號啟用狀態和受保護的瀏覽器寫入來源。 |
| 5 | `src/jira.ts` | 保存加密個人憑證，按作者選擇 Jira 憑證，集中查詢草稿需要的工單欄位及處理查詢錯誤。 |
| 5 | `src/weekly.ts` | 建立週期、按歷史組別與工作日生成候選草稿、首次提交及後續立即更新，執行會後 168 小時截止。 |
| 5 | `src/web/api.ts` | 實作 Hono 路由、輸入驗證、權限、日期與版本錯誤。原信只從個別授權端點回傳，兩種報表查詢供公司登入用戶使用。 |
| 5 | `src/web/pages.tsx` | 建立員工入口、日報矩陣、週報編修與大 PM 管理頁面。將原信入口限於日報本人和大 PM。 |
| 5 | `src/web/client.ts` | 實作日期和專案篩選、儲存格編輯、週報勾選、組織異動、輸入錯誤及儲存回饋。 |
| 5 | `src/web/export-xlsx.ts` | 按矩陣範圍匯出 Role、Name、Email、Proj 和每日摘要。單號與工作內容以文字儲存格輸出。 |
| 5 | `src/web/styles.css` | 提供固定人員欄、可橫向捲動的日期欄、缺交顏色和鍵盤可用的焦點樣式。 |
| 6 | `test/reports.test.ts` | 覆蓋回報日、請假、原信權限、組織歸屬、API Token、截止與併發修改。 |
| 6 | `test/mail.test.ts` | 覆蓋公司信箱驗證結果、收件日期、同一封信重送、時序、SES 結果和測試收件人。 |
| 6 | `test/weekly.test.ts` | 覆蓋以歷史組別整理週報、換組補交、Jira 憑證選擇、改期、重產及儲存後即時可見。 |

### 驗收與啟用

1. 在本機 D1 套用 `schema.sql`。驗證同一人同一天只能有一份日報、小組生效期間不重疊，以及同一週期只建立一份小組週報。確認 `npm run check`、`npm test` 和 Workers 本機建置可執行。
2. 用指定公司測試信箱實寄首催和二催，回覆 `report+日期` 以驗證路由、個人身分和日期。測試同一封信重送、日報與請假一起提交、收到模糊日期、SMTP 結果不明、週五遇補班週六及連假。確認 3 小時仍應交，滿 8 小時免交，補交後清單不再包含該人。
3. 走網頁和 API 驗收。測試第 7 個日曆日結束前後的寫入，撤銷 Token，並以日報本人、一般同事、小組長和大 PM 分別查看同一份日報。只有本人和大 PM 能取得原信。一般矩陣 API、`.xlsx` 及週報草稿使用已提交的摘要。
4. 模擬調組、週報改期與晚交日報。驗收組長的編修在重產草稿時能保留，提交後同事重新開啟頁面能立刻看到最後一次儲存，會後 168 小時截止後拒絕儲存。用個人 Jira 憑證、共用憑證與無權限三種情境驗證草稿行為。
5. 完成部署前的 Jira、SES 和日曆驗收後，由大 PM 預覽指定啟用日的通知名單，再開啟實際催繳。需暫停寄送時關閉定時催繳，保留已提交報表與已完成通知的紀錄。

## 需求來源

[Daily Report Agent 概念簡報](./concepts_brief.md)

*使用 EGM 起草*
