# Daily Report Agent

## Why

同事需要簡單的日報繳交方式與可查閱的結果。組長與大 PM 需要依實際工作日和歷史小組歸屬彙整週報、管理繳交及處理缺交。

## What Changes

- 同事可由自然語言回信、網頁或個人 API Token 提交日報及登記請假。所有入口共用身分、期限和重送判定。
- 依台灣辦公日曆催報，逐級通知本人、組長和大主管。大主管收到獨立缺交清單。
- 大 PM 可管理名冊、部門、小組、專案、生效日、週報排程與通知設定。
- 組長可採用、編修或自行撰寫上週週報。Jira 補查依作者使用個人金鑰或共用金鑰。
- 同事用公司信箱 Email OTP 登入，可查全公司已提交的日報摘要與週報，並匯出 Excel。原始回信僅本人和大 PM 可讀取。

## Capabilities

### New Capabilities

- `report-access`: 公司員工登入、個人 API Token、報表查閱、原信權限與矩陣匯出。
- `daily-reporting`: 日報及請假、自然語言回信與 API、寫入期限和重送處理。
- `report-reminders`: 台灣工作日與通知排程、缺交升級、SES 寄送與結果追蹤。
- `report-organization`: 名冊、組織角色、專案及歷史歸屬。
- `weekly-reporting`: 草稿生成、Jira 補查、小組提交、會議改期及會後編修。

### Modified Capabilities

## Impact

新增 Cloudflare Worker、Hono、D1 資料結構、Email Routing、Cron 和公司內部網站。部署需設定 SES SMTP、OpenAI 相容 API、公司收件網域、台灣辦公日曆來源及選用的 Jira 共用憑證。前端資產由 Workers Static Assets 提供，Excel 在瀏覽器產生。詳細背景見 [EGM 設計草稿](../../../design_draft.md)。
