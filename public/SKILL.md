---
name: daily-report-agent
description: Read workdays and report summaries, submit your own daily report, or register leave through the Daily Report Agent HTTPS API.
---

# Daily Report Agent

## Connect

- Base URL: `https://daily-report-agent.gl-info.workers.dev`
- Sign in with the OTP sent to your registered mailbox or a passkey you already added. Open [Personal API Token](https://daily-report-agent.gl-info.workers.dev/personal/api-tokens?lang=en), create a token, and store it in your HTTP client's secret settings.
- Send `Authorization: Bearer <personal-token>` on all API requests. Send `Content-Type: application/json` on writes.
- Keep the token out of prompts, reports, email, and logs. Revoke it from the Personal API Token page when access is no longer needed.
- Use the HTTPS API directly. No MCP endpoint is required or provided.

## Operations

| Method and path | Purpose |
| --- | --- |
| `GET /api/me` | Verify your identity and business time zone. |
| `GET /api/reports?start=YYYY-MM-DD&end=YYYY-MM-DD` | Query the inclusive date range (at most 93 days), Taiwan workdays in `calendar`, and current summaries and versions in `rows[].cells[date]`. `calendar[].workday` is `true`, `false`, or `null` when unavailable. Optional numeric `team` or `project` filter, and optional `jiraView=worklog`. |
| `PUT /api/reports` | Save your complete daily report summary using `date`, `summary`, and `version`. Markdown is accepted. |
| `GET /api/reports/{id}/revisions` | Read available versions for one person's one date. Available to the author and senior PMs. |
| `GET /api/me/leave` | Read your leave dates and current versions. |
| `PUT /api/me/leave/{date}` | Save a leave total (`minutes`, 0–480), time `intervals` such as `[[540,720]]` (09:00–12:00), or both, plus `version`. |
| `POST /api/me/intents` | Submit natural-language instructions with `text` and unique `requestId`. Read every result's `status` and `message`. |
| `GET /api/weekly-reports?week=YYYY-MM-DD` | List accessible weekly reports for a Monday-start week. Use `GET /api/weekly-reports/{id}` for details. |

## Submit or update a report

1. Use `GET /api/me` and `GET /api/reports` for the requested date. Business dates use `Asia/Taipei`.
2. Select your own row by `id`, then use `rows[].cells[date].report.version`. Use `0` for a new report. A successful first save returns `version: 1`. Each subsequent save increments the version of that cell.
3. Send the complete summary, not a patch. Use a fresh `Idempotency-Key` header per distinct write (`requestId` in the JSON body is also accepted). On a network retry, send the same key and body.
4. Treat HTTP success and returned `version` as the direct write result. On a `409` version conflict, fetch the latest version and reconcile before saving. Daily reports can be submitted or revised through the seventh calendar day after the report date. Future reports are rejected.
5. Version history includes the snapshot available when history was enabled and each subsequent revision. Versions overwritten before that date are unavailable.

`PUT /api/reports` JSON example:

```json
{"date":"2026-12-02","summary":"## Completed\n- APP-123 Fixed the login timeout and verified the fix.","version":0}
```

`POST /api/me/intents` JSON example:

```json
{"text":"Daily report for 2026-12-02: fixed APP-123. Leave on 2026-12-04: 3 hours.","requestId":"example-replace-with-a-unique-id"}
```

An HTTP `200` from `/api/me/intents` can include `saved`, `clarification`, and `rejected` results. Ask for the missing information before retrying any unresolved action. A personal token may write only for its owner. Summaries of submitted reports are company-visible. `/api/reports/{id}/raw` requires the author or senior PM role.

## Submit by email

1. From your registered mailbox, reply to the reminder. Keep the original reply address (`report+YYYY-MM-DD@reports.afpicapital.com`). Put your completed work above the quoted message.
2. Without a reminder, send to `report@reports.afpicapital.com` and include the report date in `YYYY-MM-DD` format. An explicit date in a reply must match the date in the reply address.
3. When a confirmation email arrives, open the link, sign in with the same mailbox, and select **Confirm email reply** within 48 hours. Check the processing result email or the workbench for the outcome.

Email accepts natural-language reports and leave. For an exact Markdown summary, use the direct report API or the editor.
