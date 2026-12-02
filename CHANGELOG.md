# Changelog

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
