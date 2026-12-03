# Daily Report Agents

Daily Report Agents is a bilingual workbench for employee daily reports, leave, and team weekly reports. The service runs on one Cloudflare Worker with D1, scheduled reminders, and Email Routing. Business dates use `Asia/Taipei` and Taiwan’s official office calendar.


## Screenshots / 畫面截圖

The sign-in page is available in English and Traditional Chinese. 繁體中文介面可在登入頁切換。

![Daily Report Agents sign-in page in English](public/screenshots/sign-in-en.webp)

![Daily Report Agents sign-in page in Traditional Chinese](public/screenshots/sign-in-zh-Hant.webp)

## Use the workbench

1. Open the sign-in page and use the Lucide language control to choose English or Traditional Chinese. Enter your registered work email to receive a six-digit verification code. If you have enrolled a passkey, choose **Sign in with a passkey**. [Open the workbench](https://daily-report-agent.gl-info.workers.dev/daily?lang=en)
2. Use **Daily reports** to filter the matrix, open a cell, submit Markdown, or export the current range to Excel. You can also reply to a reminder from your registered mailbox. The reply address identifies the reporting date.
3. Use **Weekly reports** to view your team’s weekly report or published reports. Assigned leads can edit and publish for their teams.
4. In **Personal settings**, manage leave, your display time zone, and personal Jira credentials. Open **Passkeys** to add, rename, or remove a passkey. You can keep the suggested device name when adding one. Open **Personal API token** to create or revoke a token for a tool that submits your own daily reports. [Passkeys](https://daily-report-agent.gl-info.workers.dev/personal/devices?lang=en) · [Personal API token](https://daily-report-agent.gl-info.workers.dev/personal/api-tokens?lang=en) · [HTTPS API and email guide](public/SKILL.md)

Senior PMs manage the roster, team assignments, work calendar, and reminder schedules. In **Admin → Company branding**, they can set the company name and upload or remove a PNG, JPEG, or WebP logo up to 96 KiB. Branding appears on the workbench and in outgoing email. OTP emails include the site URL and the code’s expiry.

## Develop locally

Use Node.js 22 and npm. Copy `.env.example` to `.env` and set the values needed for the integrations you are testing. Keep credentials out of source control.

```sh
npm ci
npm run db:local
npm run dev
```

Open `http://localhost:8787`. For interactive sign-in, seed an active account in local D1 and configure a test SMTP sender. Use the same hostname when creating and using a local passkey.

```sh
npm run check
npm test
npm run build
```

## Deploy to Cloudflare

`wrangler.toml` identifies the production Worker and its D1 binding. If deploying a separate instance, update the Worker name, account ID, database ID, and `APP_BASE_URL`. Set mail, LLM, and Jira integration values in Cloudflare. Use Worker Secrets for credentials and encryption keys. The configured HTTPS origin is the WebAuthn relying party origin, so changes to the hostname require users to enroll passkeys for the new hostname.

The GitHub Actions workflow checks pull requests and verifies pushes to `main`. After verification, it applies the idempotent D1 schema and deploys to Cloudflare. Set the repository Actions secret `CLOUDFLARE_API_TOKEN` to a scoped Cloudflare API token with **Workers Scripts: Edit** and **D1: Edit** for the deployment account. Worker runtime credentials stay in Cloudflare. [GitHub Actions workflow](.github/workflows/cloudflare.yml)

For a manual deploy, authenticate Wrangler and run `npm run deploy`. It builds the Worker, applies the idempotent D1 schema, then publishes the Worker.

```sh
npm run deploy
```

For environment variables, see [.env.example](.env.example). Release notes are in [CHANGELOG.md](CHANGELOG.md).

## License

Licensed under the [GNU Affero General Public License v3.0 or later](LICENSE) (`AGPL-3.0-or-later`). Copyright (C) 2026 tbdavid2019.

---

# 日報工作台

Daily Report Agents 是雙語日報工作台，供同事填報日報、登記請假及查看小組週報。服務以 Cloudflare Worker 和 D1 運行，透過排程和 Email Routing 處理通知與回信。業務日期採用 `Asia/Taipei` 與台灣官方辦公行事曆。

## 使用工作台

1. 開啟登入頁，用 Lucide 語言按鈕選擇繁體中文或英文。輸入已登記的公司信箱取得六位數驗證碼。已新增 Passkey 的同事也可以用 Passkey 登入。[開啟工作台](https://daily-report-agent.gl-info.workers.dev/daily?lang=zh-Hant)
2. 在「日報」篩選矩陣、開啟個別儲存格、填寫 Markdown 日報，或匯出目前範圍的 Excel。也可用登記信箱直接回覆提醒信，系統會依回覆地址識別填報日期。
3. 在「週報」查看所屬小組週報及已發布週報。指派的組長可以編輯與提交本組週報。
4. 「個人設定」提供請假、顯示時區和個人 Jira 憑證設定。可在「Passkey」新增、重新命名和移除 Passkey，新增時可直接使用建議的裝置名稱。到「個人 API Token」可建立和撤銷供工具代交本人日報的 Token。[Passkey](https://daily-report-agent.gl-info.workers.dev/personal/devices?lang=zh-Hant) · [個人 API Token](https://daily-report-agent.gl-info.workers.dev/personal/api-tokens?lang=zh-Hant) · [HTTPS API 與回信操作指南](public/SKILL.md)

大 PM 可以管理人員、小組指派、工作行事曆與催繳。在「管理 → 公司識別」可設定公司名稱，並上傳或移除 96 KiB 以內的 PNG、JPEG 或 WebP Logo。識別會用在工作台與寄出的信件，驗證碼信也會標示登入網址與有效期限。

## 本機開發

使用 Node.js 22 和 npm。複製 `.env.example` 為 `.env`，依測試需求填寫整合設定。帳密與金鑰請保存在本機環境檔。

```sh
npm ci
npm run db:local
npm run dev
```

從 `http://localhost:8787` 開啟工作台。若要測試實際登入，先在本機 D1 建立啟用的人員帳號並設定測試 SMTP。新增與使用本機 Passkey 時，請使用相同主機名稱。

```sh
npm run check
npm test
npm run build
```

## 部署至 Cloudflare

`wrangler.toml` 指定正式 Worker 與 D1 綁定。要建立獨立實例時，請調整 Worker 名稱、帳戶 ID、資料庫 ID 與 `APP_BASE_URL`。信件、LLM 與 Jira 的整合設定放在 Cloudflare，帳密和加密金鑰使用 Worker Secrets。Passkey 綁定設定的 HTTPS 來源，變更主機名稱後需為新站重新新增 Passkey。

GitHub Actions 會檢查 PR 與 `main` 的推送。`main` 通過驗證後會先套用可重複執行的 D1 schema，再部署 Worker。請將限於部署帳戶、具有 **Workers Scripts: Edit** 和 **D1: Edit** 權限的 Cloudflare API Token 存為 repo 的 Actions Secret `CLOUDFLARE_API_TOKEN`。執行環境的帳密保存在 Cloudflare。[GitHub Actions 設定](.github/workflows/cloudflare.yml)

若要手動部署，登入 Wrangler 後執行 `npm run deploy`。指令會先建置 Worker、套用可重複執行的 D1 schema，再發布 Worker。

```sh
npm run deploy
```

環境變數清單見 [.env.example](.env.example)，更新紀錄見 [CHANGELOG.md](CHANGELOG.md)。

## 授權條款

本專案採用 [GNU Affero General Public License v3.0 或更新版本](LICENSE)（`AGPL-3.0-or-later`）授權。Copyright (C) 2026 tbdavid2019。
