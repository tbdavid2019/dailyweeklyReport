import { raw } from 'hono/html';
import type { JSX } from 'hono/jsx/jsx-runtime';
import type { Branding } from './contracts';
import type { Actor } from '../reports';
import type { PageLocale } from './locale';
import { workbenchHref, workbenchPaths, type WorkbenchPath } from './routes';

function Document({ title, locale, children }: { title: string; locale: PageLocale; children: JSX.Element }) {
  return <>{raw('<!DOCTYPE html>')}<html lang={locale.language}><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>{title} | Daily Report Agents</title><link rel="stylesheet" href="/styles.css?v=20261203-4" /><script src="/client.js?v=20261203-4" type="module"></script></head><body>{children}</body></html></>;
}

function translate(locale: PageLocale, zh: string, en: string): string {
  return locale.language === 'en' ? en : zh;
}

/*!
 * Lucide Languages, Circle User Round, Key Round and Code Xml icons
 * Copyright (c) 2026 Lucide Icons and Contributors
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
 * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
 * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
 * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
function Icon({ name }: { name: 'languages' | 'account' | 'key' | 'code' }) {
  let glyph: JSX.Element;
  switch (name) {
    case 'languages':
      glyph = <><path d="m5 8 6 6" /><path d="m4 14 6-6 2-3" /><path d="M2 5h12" /><path d="M7 2h1" /><path d="m22 22-5-10-5 10" /><path d="M14 18h6" /></>;
      break;
    case 'account':
      glyph = <><path d="M17.925 20.056a6 6 0 0 0-11.851.001" /><circle cx="12" cy="11" r="4" /><circle cx="12" cy="12" r="10" /></>;
      break;
    case 'key':
      glyph = <><path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" /><circle cx="16.5" cy="7.5" r=".5" fill="currentColor" /></>;
      break;
    case 'code':
      glyph = <><path d="m18 16 4-4-4-4" /><path d="m6 8-4 4 4 4" /><path d="m14.5 4-5 16" /></>;
      break;
  }
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{glyph}</svg>;
}

function CompanyMark({ name, logoUrl }: Branding) {
  return <>{logoUrl ? <img src={logoUrl} alt="" width="32" height="32" /> : null}<span><strong class="company-name">{name}</strong><small>Daily Report Agents</small></span></>;
}

function LanguageToggle({ alternate, switchHref }: PageLocale) {
  const label = alternate === 'en' ? 'Switch to English' : '切換成繁體中文';
  return <a class="icon-control" id="language-toggle" href={switchHref} lang={alternate} hreflang={alternate} aria-label={label} title={label}><Icon name="languages" /></a>;
}

function AccessHelp({ locale }: { locale: PageLocale }) {
  return <p class="access-help"><a href="/SKILL.md">{translate(locale, 'LLM 操作指南', 'LLM operation guide')}</a> · <a href="/llms.txt">llms.txt</a></p>;
}

export function loginPage(locale: PageLocale, branding: Branding) {
  const en = locale.language === 'en';
  const signIn = en ? 'Sign in' : '登入';
  return <Document title={signIn} locale={locale}><main class="auth" id="login">
    <div class="auth-heading"><p class="brand"><CompanyMark {...branding} /></p><LanguageToggle {...locale} /></div>
    <h1>{signIn}</h1>
    <form id="otp-request" method="post" action="/api/auth/otp/request"><label>{en ? 'Work email' : '公司信箱'}<input name="email" type="email" autocomplete="email" required /></label><button class="primary" type="submit" disabled>{en ? 'Send verification code' : '寄送驗證碼'}</button></form>
    <form id="otp-verify" method="post" action="/api/auth/otp/verify" hidden><label>{en ? 'Verification code' : '驗證碼'}<input name="code" inputmode="numeric" autocomplete="one-time-code" required /></label><div class="actions"><button class="primary" type="submit" disabled>{signIn}</button><button type="button" id="otp-resend">{en ? 'Resend code' : '重新寄送'}</button><button type="button" id="otp-change">{en ? 'Change email' : '更換信箱'}</button></div></form>
    <div class="passkey-sign-in" id="passkey-option" hidden><button class="with-icon" type="button" id="passkey-sign-in"><Icon name="key" />{en ? 'Sign in with a passkey' : '用 Passkey 登入'}</button></div>
    <p class="feedback" id="auth-feedback" role="status"></p>
    <AccessHelp locale={locale} />
  </main></Document>;
}

export function confirmPage(token: string, locale: PageLocale, branding: Branding) {
  const en = locale.language === 'en';
  const confirm = en ? 'Confirm email reply' : '確認回信';
  return <Document title={confirm} locale={locale}><main class="auth" id="inbound">
    <div class="auth-heading"><a class="brand" href={workbenchPaths.daily}><CompanyMark {...branding} /></a><LanguageToggle {...locale} /></div>
    <h1>{confirm}</h1><p>{en ? 'Confirmation processes the daily report or leave request in this reply.' : '確認後，系統會處理這封回信中的日報或請假操作。'}</p>
    <form id="inbound-form" method="post" action="/api/me/inbound-confirmation"><input type="hidden" name="token" value={token} /><button class="primary" type="submit" disabled>{confirm}</button></form>
    <p class="feedback" id="auth-feedback" role="status"></p>
  </main></Document>;
}

export function accessDeniedPage(locale: PageLocale, branding: Branding) {
  const title = translate(locale, '需要管理權限', 'Admin access required');
  return <Document title={title} locale={locale}><main class="auth">
    <div class="auth-heading"><a class="brand" href={workbenchPaths.daily}><CompanyMark {...branding} /></a><LanguageToggle {...locale} /></div>
    <h1>{title}</h1>
    <a href={workbenchPaths.daily}>{translate(locale, '返回日報', 'Back to daily reports')}</a>
  </main></Document>;
}

export function appPage(actor: Actor, { view, search, branding, appTimezone, replyDomain }: { view: WorkbenchPath; search: URLSearchParams; branding: Branding; appTimezone: string; replyDomain?: string }, locale: PageLocale) {
  const en = locale.language === 'en';
  const personal = en ? 'Personal settings' : '個人設定';
  const tokenTitle = en ? 'Personal API token' : '個人 API Token';
  const devices = en ? 'Passkeys' : 'Passkey';
  const account = en ? 'Account' : '帳號';
  const navItems = [
    [workbenchPaths.daily, en ? 'Daily reports' : '日報'],
    [workbenchPaths.weekly, en ? 'Weekly reports' : '週報'],
    [workbenchPaths.personal, personal],
    ...(actor.is_pm ? [[workbenchPaths.admin, en ? 'Admin' : '管理'] as const] : []),
  ] as const;
  const isDailyView = view === workbenchPaths.daily || view === workbenchPaths.worklog;
  const isWorklogView = view === workbenchPaths.worklog || (view === workbenchPaths.daily && search.get('jiraView') === 'worklog');
  const activeNav = view === workbenchPaths.tokens || view === workbenchPaths.devices ? workbenchPaths.personal : isDailyView ? workbenchPaths.daily : view;
  const title = isWorklogView ? (en ? 'Jira logged time' : 'Jira 工時對照') : view === workbenchPaths.tokens ? tokenTitle : view === workbenchPaths.devices ? devices : navItems.find(([path]) => path === activeNav)?.[1] ?? personal;
  const href = (path: WorkbenchPath) => workbenchHref(path, search);
  const backToSettings = <a data-workbench-link={workbenchPaths.personal} href={href(workbenchPaths.personal)}>{en ? 'Back to personal settings' : '返回個人設定'}</a>;
  return <Document title={title} locale={locale}><div id="workspace" data-user={actor.id} data-zone={appTimezone} data-display-zone={actor.display_timezone ?? ''} data-email={actor.email}>
    <a class="skip" href="#main">{en ? 'Skip to main content' : '跳至主要內容'}</a>
    <header class="topbar">
      <a class="brand" data-workbench-link={workbenchPaths.daily} href={href(workbenchPaths.daily)}><CompanyMark {...branding} /></a>
      <nav aria-label={en ? 'Main navigation' : '主要導覽'}>{navItems.map(([path, label]) => <a data-workbench-link={path} href={href(path)} aria-current={path === activeNav ? (view === path ? 'page' : 'location') : undefined}>{label}</a>)}</nav>
      <div class="account">
        <LanguageToggle {...locale} />
        <details id="account-menu">
          <summary class="icon-control" aria-label={account} title={account}><Icon name="account" /></summary>
          <div class="account-panel">
            <p>{actor.name}</p>
            <form id="logout" action="/api/auth/logout" method="post"><button type="submit" disabled>{en ? 'Sign out' : '登出'}</button></form>
            <p id="account-feedback" class="feedback" role="status"></p>
          </div>
        </details>
      </div>
    </header>
    <main id="main" tabindex={-1}>
      {isDailyView ? <section id="daily" aria-labelledby="daily-heading"><div class="page-heading"><h1 id="daily-heading">{en ? 'Daily report matrix' : '日報矩陣'}</h1><div class="actions"><button type="button" id="export" disabled>{en ? 'Export to Excel' : '匯出 Excel'}</button><button type="button" id="export-csv" disabled>{en ? 'Export CSV' : '匯出 CSV'}</button><button type="button" id="today-report" class="primary" hidden>{en ? 'Write today’s report' : '填寫今日日報'}</button></div></div>
        <div class="view-bar">
          <nav class="view-tabs" aria-label={en ? 'Jira display view' : '檢視視角'}>
            <a id="view-issue" data-workbench-link={workbenchPaths.daily} data-jira-view="issue" href={href(workbenchPaths.daily)} aria-current={isWorklogView ? undefined : 'page'}>{en ? 'Reports & Jira titles' : '日報內容 ＋ Jira 標題'}</a>
            <a id="view-worklog" data-workbench-link={workbenchPaths.worklog} data-jira-view="worklog" href={href(workbenchPaths.worklog)} aria-current={isWorklogView ? 'page' : undefined}>{en ? 'Jira logged time (Worklog)' : 'Jira 工時（Log Time）'}</a>
          </nav>
          <button type="button" id="copy-view-link" class="copy-link-btn">{en ? 'Copy share link' : '複製此視角連結'}</button>
        </div>
        <form id="daily-filter" class="toolbar"><label>{en ? 'Start date' : '開始日期'}<input type="date" name="start" required /></label><label>{en ? 'End date' : '結束日期'}<input type="date" name="end" required /></label><label>{en ? 'Team' : '組別'}<select name="team"><option value="">{en ? 'All teams' : '全部組別'}</option></select></label><label>{en ? 'Sort by' : '排序'}<select name="sort"><option value="name-asc">{en ? 'Name (A–Z)' : '姓名（A–Z）'}</option><option value="team-asc">{en ? 'Team' : '組別'}</option><option value="role-asc">{en ? 'Role' : '職能'}</option><option value="missing-desc">{en ? 'Most missing' : '缺交天數（多 → 少）'}</option><option value="submitted-desc">{en ? 'Most submitted' : '已交天數（多 → 少）'}</option><option value="hours-desc">{en ? 'Jira hours (high–low)' : 'Jira 工時（多 → 少）'}</option><option value="hours-asc">{en ? 'Jira hours (low–high)' : 'Jira 工時（少 → 多）'}</option></select></label><button>{en ? 'Apply filters' : '套用篩選'}</button></form>
        <details class="daily-help" id="daily-help">
          <summary>{en ? 'Submit by email or API' : '用回信或 API 填報'}</summary>
          <ol>
            <li>{en ? 'Reply to the reminder from your registered email address. Above the quoted message, describe the work you completed on the date shown in the reminder. For example, “Fixed the sign-in timeout (APP-123) and verified the fix.” The reply-to address identifies the report date, even if you reply later.' : '用登記信箱按提醒信的「回覆」，在引用原信上方寫提醒信所列日期完成的工作。例如「修正登入逾時（APP-123），已通過測試」。即使晚幾天回信，系統仍會依回覆地址判定日報日期。'}</li>
            <li>{en ? 'When the confirmation email arrives, open its link, sign in, and select “Confirm email reply.”' : '收到確認信後，點連結登入並按「確認回信」。'}</li>
            <li>{en ? 'Check the email processing result. If the report was accepted, the matching date shows “Submitted.” If the result asks you to clarify the date or content, add the requested details and send the reply again.' : '查看「郵件處理結果」。成功後可在對應日期看到「已交」。若結果要求釐清日期或內容，補充後再寄。'}</li>
          </ol>
          {replyDomain ? <p>{en ? 'If you do not have a reminder, email ' : '沒有提醒信時，也可寄到 '}<a href={`mailto:report@${replyDomain}`}>{`report@${replyDomain}`}</a>{en ? ' and include the report date in the message body.' : '，並在正文寫明日報日期。'}</p> : null}
          <p class="access-help"><a data-workbench-link={workbenchPaths.tokens} href={href(workbenchPaths.tokens)}>{en ? 'Set up a personal API token' : '設定個人 API Token'}</a> · <a href="/SKILL.md">{en ? 'LLM operation guide' : 'LLM 操作指南'}</a> · <a href="/llms.txt">llms.txt</a></p>
        </details>
        <div class="matrix-info"><p id="daily-feedback" class="feedback" role="status"></p><ul class="legend" aria-label={en ? 'Submission status' : '繳交狀態'}><li class="submitted">{en ? 'Submitted' : '已交'}</li><li class="missing">{en ? 'Missing' : '缺交'}</li><li class="exempt">{en ? 'Exempt (leave)' : '免交（請假）'}</li><li class="not-due">{en ? 'Not yet due' : '尚未到期'}</li><li class="off">{en ? 'Non-working day' : '非工作日'}</li><li class="not-required">{en ? 'Not required' : '無須填報'}</li></ul></div>
        <div id="matrix" class="matrix-scroll" role="region" aria-label={en ? 'Daily report matrix. Scroll to view more dates.' : '日報矩陣，可捲動查看其他日期'} tabindex={0}></div>
      </section> : null}
      {view === workbenchPaths.weekly ? <section id="weekly" aria-labelledby="weekly-heading"><div class="page-heading"><h1 id="weekly-heading">{en ? 'Team weekly reports' : '小組週報'}</h1></div><form id="weekly-filter" class="toolbar"><label>{en ? 'Reporting week (Monday)' : '回報週（週一）'}<input name="week" type="date" required /></label><button class="primary">{en ? 'View report' : '查詢'}</button></form><p id="weekly-feedback" class="feedback" role="status"></p><div id="weekly-content"></div><div id="weekly-editor"></div></section> : null}
      {view === workbenchPaths.personal ? <section id="personal" aria-labelledby="personal-heading">
        <div class="page-heading"><h1 id="personal-heading">{personal}</h1></div>
        <nav class="settings-links" aria-label={en ? 'Sign-in and API settings' : '登入與 API 設定'}>
          <a data-workbench-link={workbenchPaths.devices} href={href(workbenchPaths.devices)} aria-labelledby="passkey-link-label" aria-describedby="passkey-link-help">
            <Icon name="key" /><span><strong id="passkey-link-label">{devices}</strong><small id="passkey-link-help">{en ? 'Set up Passkey sign-in and manage your devices.' : '設定 Passkey 登入、管理裝置。'}</small></span>
          </a>
          <a data-workbench-link={workbenchPaths.tokens} href={href(workbenchPaths.tokens)} aria-labelledby="token-link-label" aria-describedby="token-link-help">
            <Icon name="code" /><span><strong id="token-link-label">{tokenTitle}</strong><small id="token-link-help">{en ? 'Let your tools submit your daily reports.' : '讓你的工具代交日報。'}</small></span>
          </a>
        </nav>
        <div id="personal-content"></div>
      </section> : null}
      {view === workbenchPaths.tokens ? <section id="api-tokens" aria-labelledby="token-heading"><div class="page-heading"><h1 id="token-heading">{tokenTitle}</h1>{backToSettings}</div><div id="token-content" class="panel"></div></section> : null}
      {view === workbenchPaths.devices ? <section id="devices" aria-labelledby="devices-heading"><div class="page-heading"><h1 id="devices-heading">{devices}</h1>{backToSettings}</div><div id="device-content" class="panel">
        <form id="passkey-create" class="form-grid" hidden>
          <label>{en ? 'Device name (optional)' : '裝置名稱（選填）'}<input name="label" type="text" maxlength={80} aria-describedby="passkey-name-help" /></label>
          <button class="primary with-icon" type="submit" disabled><Icon name="key" />{en ? 'Add passkey' : '新增 Passkey'}</button>
          <p class="muted" id="passkey-name-help">{en ? 'Leave the name blank to use the suggestion. You can rename it later.' : '留空會採用建議名稱，之後可以改名。'}</p>
        </form>
      </div></section> : null}
      {view === workbenchPaths.admin ? <section id="admin" aria-labelledby="admin-heading"><div class="page-heading"><h1 id="admin-heading">{en ? 'Admin workbench' : '管理工作台'}</h1></div><details class="admin-group"><summary>{en ? 'Company branding' : '公司識別'}</summary><div id="branding-content" class="panel"></div></details><p id="admin-feedback" class="feedback" role="status"></p><div id="admin-content"></div></section> : null}
    </main>
    {isDailyView ? <dialog id="report-dialog" aria-labelledby="report-title"><div class="dialog-heading"><h2 id="report-title"></h2><form method="dialog"><button>{en ? 'Close' : '關閉'}</button></form></div><p id="report-feedback" class="feedback" role="status"></p><div id="report-content"></div></dialog> : null}
  </div></Document>;
}
