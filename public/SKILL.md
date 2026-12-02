---
name: daily-report-agent
description: Read workdays and report summaries, submit your own daily report, or register leave through the Daily Report Agent HTTPS API.
---

# Daily Report Agent｜日報工作台

## Connect｜連線

- Base URL｜服務網址 `https://daily-report-agent.gl-info.workers.dev`
- Sign in with the OTP sent to your registered mailbox or a passkey you already added. Open [Personal API Token](https://daily-report-agent.gl-info.workers.dev/personal/api-tokens?lang=en), create a token, and store it in your HTTP client's secret settings. 用登記信箱收取驗證碼，或使用已新增的通行金鑰登入。進入[個人 API Token](https://daily-report-agent.gl-info.workers.dev/personal/api-tokens?lang=zh-Hant)建立 Token，存到工具的秘密設定。
- Send `Authorization: Bearer <personal-token>` on all API requests. Send `Content-Type: application/json` on writes. 每次呼叫都要帶 Bearer 憑證。寫入使用 JSON。
- Keep the token out of prompts, reports, email, and logs. Revoke it from the Personal API Token page when access is no longer needed. 請勿把 Token 貼到對話、日報、郵件或日誌，需要時可在個人 API Token 頁面撤銷。
- Use the HTTPS API directly. No MCP endpoint is required or provided. 可直接使用 HTTPS API，此服務未提供 MCP 端點。

## Operations｜操作

| Method and path | Purpose｜用途 |
| --- | --- |
| `GET /api/me` | Verify your identity and business time zone｜確認身分與業務時區 |
| `GET /api/reports?start=YYYY-MM-DD&end=YYYY-MM-DD` | Query the inclusive date range (at most 93 days), Taiwan workdays in `calendar`, and current summaries and versions in `rows[].cells[date]`. `calendar[].workday` is `true`, `false`, or `null` when unavailable. Optional numeric `project` filter.｜查詢日報與工作日，起訖皆包含，最多 93 天。`null` 表示日曆未匯入。可帶專案 ID 篩選。 |
| `PUT /api/reports` | Save your complete daily report summary using `date`, `summary`, and `version`. Markdown is accepted.｜以指定日期、摘要與版本儲存本人的完整日報，支援 Markdown。 |
| `GET /api/reports/{id}/revisions` | Read available versions for one person's one date. Available to the author and senior PMs.｜查詢單一日報格的可用版本，限本人或大 PM。 |
| `GET /api/me/leave` | Read your leave dates and current versions｜讀取本人的請假日期與現有版本 |
| `PUT /api/me/leave/{date}` | Save a leave total (`minutes`, 0–480), time `intervals` such as `[[540,720]]` (09:00–12:00), or both, plus `version`.｜填寫當日請假總分鐘數或自午夜起算的時段，並帶目前版本。 |
| `POST /api/me/intents` | Submit natural-language instructions with `text` and unique `requestId`. Read every result's `status` and `message`.｜以 `text` 和唯一 `requestId` 提交自然語言，逐項檢查結果。 |
| `GET /api/weekly-reports?week=YYYY-MM-DD` | List accessible weekly reports for a Monday-start week. Use `GET /api/weekly-reports/{id}` for details.｜查詢某週的週報，日期填該週週一。 |

## Submit or update a report｜新增或更新日報

1. Use `GET /api/me` and `GET /api/reports` for the requested date. Business dates use `Asia/Taipei`. 先查登入身分和指定日期的日報，業務日期採台灣時間。
2. Select your own row by `id`, then use `rows[].cells[date].report.version`. Use `0` for a new report. A successful first save returns `version: 1`. Each subsequent save increments the version of that cell. 依本人 ID 找到日期格，首次使用 `0`，成功後為第 1 版，後續只遞增該格的版本。
3. Send the complete summary, not a patch. Use a fresh `Idempotency-Key` header per distinct write (`requestId` in the JSON body is also accepted). On a network retry, send the same key and body. 若是補充內容，先保留原文再送完整摘要。每項不同寫入用新的請求識別碼，同一請求重試須沿用原內容與識別碼。
4. Treat HTTP success and returned `version` as the direct write result. On a `409` version conflict, fetch the latest version and reconcile before saving. Daily reports can be submitted or revised through the seventh calendar day after the report date. Future reports are rejected. 遇版本衝突應重新讀取再合併。日報可補交或修改到日期後第七天結束，不能預交未來日報。
5. Version history includes the snapshot available when history was enabled and each subsequent revision. Versions overwritten before that date are unavailable. 版本紀錄從功能啟用時可見的版本起算，可查後續每次修改。啟用前已覆蓋的版本無法回查。

`PUT /api/reports` JSON example（用實際日期、內容與版本替換）

```json
{"date":"2026-12-02","summary":"## Completed\n- APP-123 Fixed the login timeout and verified the fix.","version":0}
```

`POST /api/me/intents` JSON example（明確日期較可靠）

```json
{"text":"Daily report for 2026-12-02: fixed APP-123. Leave on 2026-12-04: 3 hours.","requestId":"example-replace-with-a-unique-id"}
```

An HTTP `200` from `/api/me/intents` can include `saved`, `clarification`, and `rejected` results. Ask for the missing information before retrying any unresolved action. A personal token may write only for its owner. Summaries of submitted reports are company-visible. `/api/reports/{id}/raw` requires the author or senior PM role.

自然語言端點即使回傳 `200`，也可能只有部分項目成功。請先釐清未完成項目再送出。個人 Token 只能代本人寫入。已交摘要全公司可見，原始回信限本人或大 PM 查詢。

## Submit by email｜回信交日報

1. From your registered mailbox, reply to the reminder. Keep the original reply address (`report+YYYY-MM-DD@reports.afpicapital.com`). Put your completed work above the quoted message. 用登記信箱按「回覆」，保留帶日期的地址，在引用原信上方填寫當天完成的工作。
2. Without a reminder, send to `report@reports.afpicapital.com` and include the report date in `YYYY-MM-DD` format. An explicit date in a reply must match the date in the reply address. 沒收到提醒信也能主動寄送。請寫明日期，且回信正文與地址中的日期應一致。
3. When a confirmation email arrives, open the link, sign in with the same mailbox, and select **Confirm email reply** within 48 hours. Check the processing result email or the workbench for the outcome. 收到確認信後，請在 48 小時內用同一信箱登入並按「確認回信」。以處理結果信或工作台狀態確認是否提交成功。

Email accepts natural-language reports and leave. For an exact Markdown summary, use the direct report API or the editor. 郵件會由系統整理成摘要。需要完整保留 Markdown 時，請用直接寫入 API 或工作台編輯器。
