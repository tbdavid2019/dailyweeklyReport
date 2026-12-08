# Changelog

## 2026-12-08

- Switched `LLM_BASE_URL` in `wrangler.toml` from `https://llm.aiurl.tw/v1` to `https://llm.glsoft.ai/v1` to restore inbound email and weekly summary LLM processing.
- Updated `currentMessage()` in `src/reports.ts` (and added a regression test in `test/reports.test.ts`) to strip Traditional Chinese Gmail reply attribution headers (`...於 ...寫道：`) before sending reply text to the LLM.
- 將 `wrangler.toml` 的 `LLM_BASE_URL` 由 `https://llm.aiurl.tw/v1` 切換至 `https://llm.glsoft.ai/v1`，修復回信處理與週報摘要的 LLM 連線異常。
- 更新 `src/reports.ts` 的 `currentMessage()`（並於 `test/reports.test.ts` 補上回歸測試），支援清除 Gmail 繁體中文回覆引文標頭（`...於 ...寫道：`），避免將回信時間戳誤傳給 LLM。

## 2026-12-03

- Added a remote SQLite HTTP bridge (`server/sqlite-bridge.mjs`) and `RemoteSqliteD1` adapter (`src/remote-db.ts`) backed by `REMOTE_DB_URL` and `REMOTE_DB_TOKEN`, migrating live production SQLite onto GCP VM `hybris-web3` (`https://drdb.34-81-122-27.sslip.io`) with daily `VACUUM INTO` hot backups to eliminate Cloudflare D1 daily row-read quota lockouts.
- Added an isolate memory cache (`src/cache.ts`) with automatic write invalidation across the daily report matrix, session/token authentication, company branding/logo, Jira contexts, Jira issue/worklog lookups, calendar data, and reminder settings.
- Added missing SQLite indexes in `schema.sql` (`team_leads_by_user`, `memberships_by_period`, `leave_days_by_date`, `weekly_jobs_ready`, `notifications_by_date`, `notification_attempts_open`, and auth expiration indexes) and optimized 5-minute reminder/weekly crons to skip redundant scans when idle or before `due_at`.
- Overhauled Jira integration (`src/jira.ts`, `src/web/api.ts`) with `redirect: 'manual'` Cloudflare Workers compatibility, Atlassian Scoped API Token gateway fallback (`/_edge/tenant_info` + `bulkfetch`), explicit credential verification (`POST /api/me/jira/test`), and a Jira Worklog view (`jiraView=worklog`) with direct `/daily` and `/daily/worklog` shareable routes.
- Improved the daily report matrix UX (`src/web/client.ts`, `src/web/styles.css`, `src/web/export-xlsx.ts`): visually separated daily summaries from Jira cards, added hover zoom previews, kept the `專案` column in Excel/CSV exports while simplifying the table with a Team filter and Sort selector, pinned the `姓名` column with role/email hover details, and collapsed the email/API help box after first sign-in.
- Routed reminder escalations to active senior PMs (with optional `report_settings.escalation_email`), filtered catch-up slots by `enabled_from`, enabled reminders (`REMINDERS_ENABLED=true`), collapsed historical org/lead intervals in Admin, and prevented same-person team lead reassignments from splitting active intervals.
- Fixed Cloudflare Workers `redirect: 'manual'` compatibility in `src/llm.ts`, added read-only AI summary previews on weekly reports, switched `Accept-Language` fallback to default non-Chinese browsers to English (`src/web/locale.ts`), and published an English-only `public/SKILL.md` with `charset=utf-8`.
- Added GNU AGPL-3.0 licensing (`LICENSE`, `package.json`, `README.md`).
- 新增遠端 SQLite HTTP 橋接服務（`server/sqlite-bridge.mjs`）與 `RemoteSqliteD1` 轉接層（`src/remote-db.ts`），透過 `REMOTE_DB_URL` 與 `REMOTE_DB_TOKEN` 將正式資料庫切換至 GCP VM `hybris-web3`（`https://drdb.34-81-122-27.sslip.io`），並設定每日 `VACUUM INTO` 熱備份，徹底擺脫 Cloudflare D1 免費額度每日讀取上限鎖死問題。
- 新增 Worker Isolate 記憶體快取層（`src/cache.ts`）與寫入即時失效機制，涵蓋日報矩陣快照、登入 Session/Token 驗證、公司品牌/Logo、Jira 設定與工單/工時查詢、行事曆及催繳設定。
- 在 `schema.sql` 補齊關鍵查詢索引（`team_leads_by_user`、`memberships_by_period`、`leave_days_by_date`、`weekly_jobs_ready`、`notifications_by_date`、`notification_attempts_open` 與認證過期索引），並最佳化每 5 分鐘執行的催繳與週報 Cron，在尚未到期或空閒時跳過重複全表掃描。
- 重構 Jira 整合（`src/jira.ts`、`src/web/api.ts`）：修正 Cloudflare Workers `redirect: 'manual'` 相容性、支援 Atlassian Scoped API Token Gateway 自動備援（`/_edge/tenant_info` 與 `bulkfetch`）、新增憑證測試端點 `POST /api/me/jira/test`，並新增支援直達網址 `/daily` 與 `/daily/worklog` 的 Jira 工時（Worklog）視角切換與複製分享連結。
- 最佳化日報矩陣介面（`src/web/client.ts`、`src/web/styles.css`、`src/web/export-xlsx.ts`）：在儲存格內明確區分「日報內容」與「Jira 資訊」、新增滑鼠懸停放大預覽卡、簡化工具列為組別篩選與排序（Excel/CSV 匯出仍保留展開後的專案欄位）、左側僅固定姓名並於懸停顯示職能與信箱，以及將「用回信或 API 填報」說明改為首次登入後自動收合。
- 將大主管催繳彙整信收件者改為自動寄給所有啟用中的大 PM（可選搭配全域升級信箱）、依 `enabled_from` 過濾補催範圍、正式啟用自動催繳（`REMINDERS_ENABLED=true`）、管理後台收合歷史指派紀錄，並修正同組長重複指派時不當切斷生效區間的問題。
- 修正 `src/llm.ts` 在 Cloudflare Workers 的 `redirect: 'manual'` 相容性、開放週報頁面唯讀查看 AI 彙整內容、調整瀏覽器語言偵測預設讓非中文語系一律顯示英文（`src/web/locale.ts`），並將 `public/SKILL.md` 改為純英文與 `charset=utf-8`。
- 補齊專案 GNU AGPL-3.0 授權標示（`LICENSE`、`package.json`、`README.md`）。

## 2026-12-02

- Added shareable links for daily reports, weekly reports, personal settings, API tokens, devices, and administration. Sign-in returns to the requested page, and older bookmarks still open the corresponding workbench page.
- Added one Lucide language control on sign-in and in the workbench. Moved sign-out into the account menu and prioritized the daily report action over report filters.
- Expanded the email and API submission guide on the daily report page by default.
- Widened the Name, Email, and Project columns in the daily report matrix so longer names, email addresses, and team labels read more clearly.
- Added passkey sign-in and personal device management with a Lucide key icon. Employees can use a suggested name when adding a passkey and rename or remove it later.
- Moved Passkeys and Personal API Token directly below the Personal settings heading. Each link shows a Lucide icon and a short description.
- Personal API tokens can be created in one click with an automatically generated name.
- Added senior PM controls for the company name and logo. Outgoing email includes company branding, and sign-in emails identify the website and code expiry.
- Published English-only `llms.txt` with a direct link to personal API token creation.
- Added PM managed global Jira Base URL defaults and personal Jira Base URL overrides. User Jira credentials remain encrypted and bound to the effective site.
- Limited outstanding inbound confirmation emails per account, and made expired or failed messages safely resubmittable with bounded processing retries.
- Capped reminder catch-up to recent dates and reserved queue capacity for scheduled reminders.
- Prevented concurrent PM changes from removing the final active senior PM and preserved project escalation addresses when updates omit them.
- Added GitHub Actions checks and a production Cloudflare deployment workflow.
- Daily report summaries show Jira issue titles and statuses alongside matching ticket keys when the signed-in user has Jira access.
- 日報、週報、個人設定、API Token、裝置管理及管理頁可直接分享網址。登入後回到原本的頁面，舊書籤仍可使用。
- 登入與工作台改用單一 Lucide 語言按鈕，登出移入帳號選單，並把填寫今日日報放到頁首。
- 日報頁的「用回信或 API 填報」說明改為預設展開。
- 調整日報矩陣的姓名、信箱與專案欄寬，讓較長的姓名、信箱與分工名稱顯示更清楚。
- 支援 Passkey 登入及裝置管理，並搭配 Lucide 鑰匙圖示。新增時可採用建議名稱，之後可重新命名或移除。
- Passkey 與個人 API Token 移至「個人設定」標題正下方，各有 Lucide 圖示及用途說明。
- 個人 API Token 改為一鍵建立，由系統自動產生名稱。
- 大 PM 可設定公司名稱及 Logo。寄給同事的信件帶有公司識別，驗證碼信會顯示網站和有效期限。
- `llms.txt` 改成全英文並連到個人 API Token 建立頁。
- 加入 GitHub Actions 檢查與 Cloudflare 正式站部署流程。
- 大 PM 可設定 Jira Base URL 全域預設，使用者也可設定個人 Jira Base URL 覆寫。Jira 憑證仍會加密並綁定實際使用的網址。
- 限制每位同事尚未完成的回信確認數量，逾期或失敗郵件可重新提交，並限制中斷郵件的重試次數。
- 催繳補處理限制在近期日期，並為排程提醒保留寄送容量。
- 防止同時修改權限時移除最後一位啟用中的大 PM；更新專案時，省略欄位會保留原升級信箱。
- 日報摘要會在對應 ticket 編號旁顯示 Jira 標題與狀態，使用目前登入者的 Jira 權限查詢。
