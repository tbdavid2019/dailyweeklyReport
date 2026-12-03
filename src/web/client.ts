import { browserSupportsWebAuthn, startAuthentication, startRegistration, type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import MarkdownIt from 'markdown-it';
import { exportMatrix, exportMatrixCsv } from './export-xlsx';
import { apiErrorMessage, intentMessage, locale, localize, t } from './client-locale';
import type { Branding, PasskeyDevice } from './contracts';
import { workbenchHref, workbenchPaths, type WorkbenchPath } from './routes';

type Parent = HTMLElement;
type Fields = Record<string, FormDataEntryValue>;
type Action = (values: Fields, form: HTMLFormElement, data: FormData) => Promise<void>;

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}
function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

const markdown = new MarkdownIt({ html: false, breaks: true }).disable('image');
function markdownContent(text: string) {
  const element = node('div', undefined, 'markdown');
  element.innerHTML = markdown.render(text);
  return element;
}
function button(text: string, onclick?: () => void, className?: string) {
  const element = node('button', text, className);
  if (onclick) {
    element.type = 'button';
    element.addEventListener('click', onclick);
  }
  return element;
}
function field(label: string, control: HTMLElement) {
  const element = node('label', label);
  element.append(control);
  return element;
}
function input(name: string, type: string, value = '', required = true) {
  const element = node('input');
  Object.assign(element, { name, type, value, required });
  return element;
}
function select(name: string, choices: [string | number, string][], value = '', required = true) {
  const element = node('select');
  Object.assign(element, { name, required });
  for (const [id, label] of choices) element.add(new Option(label, String(id)));
  if (value) element.value = value;
  return element;
}
function textarea(name: string, value = '') {
  const element = node('textarea');
  Object.assign(element, { name, value, required: true, rows: 8 });
  return element;
}
function message(target: Parent, text: string, error = false) {
  target.textContent = text;
  target.classList.toggle('error', error);
}
function status() {
  const element = node('p', '', 'feedback');
  element.setAttribute('role', 'status');
  return element;
}
class RequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
async function api<T = unknown>(path: string, method = 'GET', values?: object, signal?: AbortSignal, requestId?: string): Promise<T> {
  const headers = new Headers();
  if (values) headers.set('Content-Type', 'application/json');
  if (requestId) headers.set('Idempotency-Key', requestId);
  const response = await fetch(path, { method, signal, cache: 'no-store', headers, body: values ? JSON.stringify(values) : undefined });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && document.getElementById('workspace')) throw new RequestError(t('登入已逾時，請重新整理頁面並登入。'), 401);
    throw new RequestError(apiErrorMessage(response.status, result), response.status);
  }
  return result as T;
}
function errorText(error: unknown) {
  if (error instanceof RequestError) return locale !== 'en' && error.status === 409 ? `${error.message} 請重新查詢最新版本，再合併您的修改。` : error.message;
  return t('無法完成操作，請確認網路連線後再試。');
}
async function run(control: HTMLButtonElement, feedback: Parent, work: () => Promise<void>, pending = t('處理中…')) {
  if (control.disabled) return;
  control.disabled = true;
  message(feedback, pending);
  try { await work(); } catch (error) { message(feedback, errorText(error), true); } finally { control.disabled = false; }
}
function bindForm(form: HTMLFormElement, feedback: Parent, action: Action, pending?: string) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    const trigger = (event.submitter ?? form.querySelector('button:not([type=button])')) as HTMLButtonElement;
    const data = new FormData(form, event.submitter);
    void run(trigger, feedback, () => action(Object.fromEntries(data), form, data), pending);
  });
  form.querySelector<HTMLButtonElement>('button[type=submit][disabled]')?.removeAttribute('disabled');
}
function form(fields: HTMLElement[], label: string, feedback: Parent, action: Action, className = 'form-grid') {
  const element = node('form', undefined, className);
  element.append(...fields, button(label, undefined, 'primary'));
  bindForm(element, feedback, action);
  return element;
}
function section(title: string, ...content: HTMLElement[]) {
  const block = node('section', undefined, 'panel');
  block.append(node('h2', title), ...content);
  return block;
}
function table(headers: string[], values: (string | HTMLElement)[][], empty = t('目前沒有紀錄。')) {
  const container = node('div', undefined, 'table-scroll');
  if (!values.length) { container.append(node('p', empty, 'muted')); return container; }
  container.tabIndex = 0;
  container.setAttribute('role', 'region');
  container.setAttribute('aria-label', headers.join(localize('、', ', ')));
  const element = node('table');
  const heading = element.createTHead().insertRow();
  for (const label of headers) {
    const cell = node('th', label);
    cell.scope = 'col';
    heading.append(cell);
  }
  const body = element.createTBody();
  for (const valuesRow of values) {
    const row = body.insertRow();
    for (const value of valuesRow) row.insertCell().append(value);
  }
  container.append(element);
  return container;
}

function bookmarkDestination() {
  const { pathname, hash, search } = location;
  if (pathname === workbenchPaths.personal && hash === '#api-tokens') return workbenchPaths.tokens + search;
  if (pathname !== '/') return;
  const view = hash.slice(1);
  if (view === 'personal') return workbenchPaths.tokens + search;
  if (view === 'daily' || view === 'weekly' || view === 'admin') return workbenchPaths[view] + search;
}

const bookmark = bookmarkDestination();
if (bookmark) location.replace(bookmark);

function returnAfterSignIn() {
  const address = new URL(location.href);
  const next = address.searchParams.get('next');
  if (address.pathname === '/' && next && URL.canParse(next, address.origin)) {
    const destination = new URL(next, address.origin);
    if (destination.origin === address.origin && destination.pathname === '/confirm-inbound') {
      const language = address.searchParams.get('lang');
      if (language && !destination.searchParams.has('lang')) destination.searchParams.set('lang', language);
      location.replace(destination.href);
      return;
    }
  }
  address.searchParams.delete('next');
  location.replace(address.href);
}

async function usePasskey<T>(ceremony: () => Promise<T>): Promise<T> {
  try { return await ceremony(); } catch (error) {
    if (error instanceof Error && error.name === 'InvalidStateError') {
      throw new RequestError(localize('這個 Passkey 已經新增。', 'This passkey is already registered.'), 400);
    }
    if (error instanceof Error && error.name === 'NotAllowedError') {
      throw new RequestError(localize('未完成 Passkey 驗證。請重試或使用信箱驗證碼。', 'Passkey verification was not completed. Try again or use your email code.'), 400);
    }
    throw error;
  }
}

const languageLink = document.querySelector<HTMLAnchorElement>('#language-toggle');
function updateLanguageLink() {
  if (!languageLink) return;
  const url = new URL(location.href);
  if (url.pathname === '/confirm-inbound' && !url.searchParams.has('token')) url.pathname = '/';
  url.searchParams.set('lang', languageLink.hreflang);
  languageLink.href = url.href;
}
if (languageLink) {
  updateLanguageLink();
  languageLink.addEventListener('click', updateLanguageLink);
  window.addEventListener('hashchange', updateLanguageLink);
  window.addEventListener('popstate', updateLanguageLink);
}

const login = document.getElementById('login');
if (login && !bookmark) {
  const request = $<HTMLFormElement>('otp-request');
  const verify = $<HTMLFormElement>('otp-verify');
  const feedback = $('auth-feedback');
  const emailInput = request.elements.namedItem('email') as HTMLInputElement;
  const codeInput = verify.elements.namedItem('code') as HTMLInputElement;
  let email = '';
  async function requestCode() {
    await api('/api/auth/otp/request', 'POST', { email });
    request.hidden = true;
    verify.hidden = false;
    codeInput.value = '';
    codeInput.focus();
    message(feedback, t('請查收公司信箱並輸入驗證碼。'));
  }
  bindForm(request, feedback, async values => {
    email = String(values.email).trim();
    await requestCode();
  }, t('正在寄送驗證碼…'));
  $<HTMLButtonElement>('otp-resend').onclick = event => void run(event.currentTarget as HTMLButtonElement, feedback, requestCode, t('正在寄送驗證碼…'));
  $('otp-change').onclick = () => {
    verify.hidden = true;
    request.hidden = false;
    message(feedback, '');
    emailInput.focus();
  };
  bindForm(verify, feedback, async values => {
    await api('/api/auth/otp/verify', 'POST', { email, code: String(values.code).trim() });
    returnAfterSignIn();
  }, t('正在驗證…'));
  if (browserSupportsWebAuthn()) {
    const passkey = $<HTMLButtonElement>('passkey-sign-in');
    $('passkey-option').hidden = false;
    passkey.onclick = () => void run(passkey, feedback, async () => {
      const optionsJSON = await api<PublicKeyCredentialRequestOptionsJSON>('/api/auth/passkeys/options', 'POST');
      const credential = await usePasskey(() => startAuthentication({ optionsJSON }));
      await api('/api/auth/passkeys/verify', 'POST', { credential });
      returnAfterSignIn();
    }, localize('等待 Passkey 驗證…', 'Waiting for passkey verification…'));
  }
}
if (document.getElementById('inbound')) {
  bindForm($('inbound-form'), $('auth-feedback'), async ({ token }, element) => {
    await api('/api/me/inbound-confirmation', 'POST', { token });
    element.hidden = true;
    const address = new URL(location.href);
    address.searchParams.delete('token');
    history.replaceState(null, '', address);
    updateLanguageLink();
    const link = node('a', t('返回日報'));
    link.href = workbenchHref(workbenchPaths.daily, address.searchParams);
    $('auth-feedback').replaceChildren(t('已確認回信，請查看「郵件處理結果」。'), document.createTextNode(' '), link);
    link.focus();
  });
}


const statusLabels = { submitted: t('已交'), missing: t('缺交'), exempt: t('免交（請假）'), 'not-due': t('尚未到期'), off: t('非工作日'), 'not-required': t('無須填報'), 'calendar-unknown': t('日曆未匯入') };
interface ReportRevision {
  version: number;
  summary_content: string;
  updated_at: string;
  editor: string;
}
interface DailyCell {
  status: keyof typeof statusLabels;
  report?: { id: number; summary_content: string; version: number };
  canEdit: boolean;
  canReadRaw: boolean;
}
interface DailyRow {
  id: number; name: string; email: string; role: string; project: string; team: string; cells: Record<string, DailyCell>;
}
interface JiraWorklogEntry {
  issueKey: string;
  issueTitle: string | null;
  seconds: number;
  started: string;
  comment?: string;
}
interface JiraDayWorklog {
  totalSeconds: number;
  entries: JiraWorklogEntry[];
}
type JiraLookupState = 'ok' | 'unconfigured' | 'stale' | 'auth_failed' | 'forbidden' | 'unreachable';
interface Matrix {
  dates: string[];
  calendar: { date: string; workday: boolean | null; note: string }[];
  projects: { id: number; name: string }[];
  teams: { id: number; name: string; unit: string }[];
  rows: DailyRow[];
  jira: Record<string, { title: string | null; status: string | null; dueDate: string | null } | null>;
  worklogs?: Record<string, Record<string, JiraDayWorklog>>;
  jiraView?: 'issue' | 'worklog';
  jiraState?: JiraLookupState;
  jiraDetail?: string;
}
function formatDuration(seconds: number) {
  if (seconds <= 0) return '0h';
  const hours = seconds / 3600;
  if (hours < 0.1) return `${Math.max(1, Math.round(seconds / 60))}m`;
  return `${Number(hours.toFixed(2))}h`;
}
function rowTotalSeconds(rowId: number, data: Matrix) {
  const days = data.worklogs?.[String(rowId)];
  if (!days) return 0;
  return data.dates.reduce((sum, date) => sum + (days[date]?.totalSeconds ?? 0), 0);
}
function rowStatusCount(row: DailyRow, data: Matrix, target: DailyCell['status']) {
  return data.dates.reduce((count, date) => count + (row.cells[date]?.status === target ? 1 : 0), 0);
}
function sortMatrixRows(rows: DailyRow[], sortKey: string, data: Matrix) {
  const compareText = (a: string, b: string) => a.localeCompare(b, locale);
  const copy = [...rows];
  copy.sort((a, b) => {
    switch (sortKey) {
      case 'name-desc': return compareText(b.name, a.name) || a.id - b.id;
      case 'role-asc': return compareText(a.role, b.role) || compareText(a.name, b.name);
      case 'role-desc': return compareText(b.role, a.role) || compareText(a.name, b.name);
      case 'email-asc': return compareText(a.email, b.email);
      case 'email-desc': return compareText(b.email, a.email);
      case 'project-asc': return compareText(a.project, b.project) || compareText(a.name, b.name);
      case 'project-desc': return compareText(b.project, a.project) || compareText(a.name, b.name);
      case 'team-asc': return compareText(a.team, b.team) || compareText(a.name, b.name);
      case 'team-desc': return compareText(b.team, a.team) || compareText(a.name, b.name);
      case 'missing-desc': return rowStatusCount(b, data, 'missing') - rowStatusCount(a, data, 'missing') || compareText(a.name, b.name);
      case 'submitted-desc': return rowStatusCount(b, data, 'submitted') - rowStatusCount(a, data, 'submitted') || compareText(a.name, b.name);
      case 'hours-desc': return rowTotalSeconds(b.id, data) - rowTotalSeconds(a.id, data) || compareText(a.name, b.name);
      case 'hours-asc': return rowTotalSeconds(a.id, data) - rowTotalSeconds(b.id, data) || compareText(a.name, b.name);
      default: return compareText(a.name, b.name) || a.id - b.id;
    }
  });
  return copy;
}
function jiraStateNotice(state?: JiraLookupState, detail?: string) {
  const suffix = detail ? ` (${detail})` : '';
  switch (state) {
    case 'stale': return t('Jira 網址已變更，請到個人設定重新儲存憑證。');
    case 'auth_failed': return `${t('Jira 驗證失敗，請到個人設定檢查帳號與 API Token。')}${suffix}`;
    case 'forbidden': return `${t('Jira 權限不足，請確認 Token 包含 read:jira-work。')}${suffix}`;
    case 'unreachable': return `${t('部分或全部 Jira 無法連線，請稍後再試。')}${suffix}`;
    default: return '';
  }
}
function shift(date: string, days: number) {
  const timestamp = new Date(`${date}T00:00:00Z`);
  timestamp.setUTCDate(timestamp.getUTCDate() + days);
  return timestamp.toISOString().slice(0, 10);
}
function dayIndex(date: string) {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}
function localValue(value: string, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}
function toInstant(value: string, zone: string) {
  const wallTime = Date.parse(`${value}Z`);
  let guess = wallTime;
  for (let pass = 0; pass < 4; pass++) {
    const correction = wallTime - Date.parse(`${localValue(new Date(guess).toISOString(), zone)}Z`);
    if (!correction) return new Date(guess).toISOString();
    guess += correction;
  }
  throw new RequestError(t('指定時刻在業務時區不存在，請選擇其他時刻。'), 400);
}

let hasUnsavedDraft = () => false;

function updateWorkbenchLinks() {
  const search = new URLSearchParams(location.search);
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[data-workbench-link]')) {
    link.href = workbenchHref(link.dataset.workbenchLink as WorkbenchPath, search);
  }
  updateLanguageLink();
}

function mayDiscardDraft() {
  return !hasUnsavedDraft() || window.confirm(localize('尚有未儲存的修改。確定要離開嗎？', 'You have unsaved changes. Leave this page?'));
}

function setupDaily(today: string, currentUser: number, stamp: Stamp) {
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });

  const dailyFilter = $<HTMLFormElement>('daily-filter');
  const dailyHelp = document.getElementById('daily-help') as HTMLDetailsElement | null;
  if (dailyHelp) {
    try {
      const seenKey = `daily-help-seen:${currentUser}`;
      if (!localStorage.getItem(seenKey)) {
        dailyHelp.open = true;
        localStorage.setItem(seenKey, '1');
      }
    } catch {
      // Ignore storage access errors in restricted browser contexts.
    }
  }
  const dailyFeedback = $('daily-feedback');
  const teamFilter = dailyFilter.elements.namedItem('team') as HTMLSelectElement;
  const sortFilter = dailyFilter.elements.namedItem('sort') as HTMLSelectElement;
  const startFilter = dailyFilter.elements.namedItem('start') as HTMLInputElement;
  const endFilter = dailyFilter.elements.namedItem('end') as HTMLInputElement;
  const reportDialog = $<HTMLDialogElement>('report-dialog');
  const exportButton = $<HTMLButtonElement>('export');
  const exportCsvButton = $<HTMLButtonElement>('export-csv');
  const copyViewLinkButton = $<HTMLButtonElement>('copy-view-link');
  const viewLinks = [...document.querySelectorAll<HTMLAnchorElement>('a[data-jira-view]')];
  const urlFilters = new URLSearchParams(location.search);
  startFilter.value = urlFilters.get('start') || shift(today, -6);
  endFilter.value = urlFilters.get('end') || today;
  let currentJiraView: 'issue' | 'worklog' = location.pathname === workbenchPaths.worklog || urlFilters.get('jiraView') === 'worklog' ? 'worklog' : 'issue';
  const initialSort = urlFilters.get('sort') || 'name-asc';
  if ([...sortFilter.options].some(opt => opt.value === initialSort)) sortFilter.value = initialSort;
  let currentSort = initialSort;
  function syncViewTabs() {
    for (const link of viewLinks) {
      if (link.dataset.jiraView === currentJiraView) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }
  syncViewTabs();
  let matrix: Matrix | undefined;
  let appliedQuery = '';
  let matrixRequest: AbortController | undefined;
  const reportFeedback = $('report-feedback');
  let reportRevision = 0;
  reportDialog.addEventListener('cancel', event => { if (!mayDiscardDraft()) event.preventDefault(); });
  reportDialog.querySelector('form')?.addEventListener('submit', event => {
    if (!mayDiscardDraft()) event.preventDefault();
  });
  reportDialog.addEventListener('close', () => {
    if (reportDialog.open) return;
    reportRevision++;
    hasUnsavedDraft = () => false;
    $('report-content').replaceChildren();
    message(reportFeedback, '');
  });
  let zoomCard = document.querySelector<HTMLDivElement>('.cell-zoom-card');
  if (!zoomCard) {
    zoomCard = node('div', undefined, 'cell-zoom-card');
    zoomCard.hidden = true;
    zoomCard.setAttribute('aria-hidden', 'true');
    document.body.append(zoomCard);
  }
  let zoomTimer: number | undefined;
  function hideZoomCard() {
    window.clearTimeout(zoomTimer);
    zoomTimer = undefined;
    if (!zoomCard) return;
    zoomCard.hidden = true;
    zoomCard.classList.remove('open');
  }
  function positionZoomCard(anchor: HTMLElement) {
    if (!zoomCard) return;
    const rect = anchor.getBoundingClientRect();
    const margin = 12;
    const cardWidth = Math.min(420, window.innerWidth - margin * 2);
    zoomCard.style.width = `${cardWidth}px`;
    zoomCard.hidden = false;
    const cardHeight = zoomCard.offsetHeight;
    let left = rect.left - 8;
    if (left + cardWidth > window.innerWidth - margin) left = window.innerWidth - margin - cardWidth;
    if (left < margin) left = margin;
    let top = rect.top - 8;
    if (top + cardHeight > window.innerHeight - margin) top = Math.max(margin, rect.bottom - cardHeight + 8);
    if (top < margin) top = margin;
    zoomCard.style.left = `${Math.round(left)}px`;
    zoomCard.style.top = `${Math.round(top)}px`;
    zoomCard.classList.add('open');
  }
  function buildJiraSection(summaryText: string, data: Matrix, compact: boolean) {
    const keys = [...new Set(summaryText.match(/\b[A-Z][A-Z0-9_]+-[1-9]\d*\b/g) ?? [])];
    const resolvedKeys = keys.filter(key => Object.hasOwn(data.jira, key));
    if (!resolvedKeys.length) return null;
    const box = node('div', undefined, compact ? 'jira-section compact' : 'jira-section');
    if (!compact) box.append(node('span', t('Jira 讀取資訊'), 'cell-section-tag jira-section-label'));
    for (const key of resolvedKeys) {
      const issue = data.jira[key];
      const item = node('div', undefined, 'jira-item');
      const head = node('div', undefined, 'jira-item-head');
      head.append(node('span', 'Jira', issue ? 'jira-tag' : 'jira-tag jira-tag-muted'));
      head.append(node('strong', key, 'jira-key'));
      if (issue?.status) head.append(node('span', issue.status, 'jira-status-pill'));
      item.append(head);
      if (issue) {
        if (issue.title) item.append(node('span', issue.title, 'jira-title'));
        if (issue.dueDate) item.append(node('span', `${localize('到期', 'Due')} ${issue.dueDate}`, 'jira-due'));
      } else {
        item.append(node('span', t('查無此單或無權限'), 'jira-missing'));
      }
      box.append(item);
    }
    return box;
  }
  function buildWorklogSection(userId: number, date: string, data: Matrix, compact: boolean) {
    if (data.jiraView !== 'worklog') return null;
    const day = data.worklogs?.[String(userId)]?.[date];
    const box = node('div', undefined, compact ? 'jira-section jira-worklog compact' : 'jira-section jira-worklog');
    if (!compact) box.append(node('span', t('Jira 工時紀錄'), 'cell-section-tag jira-section-label'));
    if (!day || !day.entries.length) {
      if (data.jiraState && data.jiraState !== 'ok') return null;
      const empty = node('div', undefined, 'jira-item-head');
      empty.append(node('span', 'Jira', 'jira-tag jira-tag-muted'), node('span', '0h', 'jira-missing'));
      box.append(empty);
      return box;
    }
    const summaryHead = node('div', undefined, 'jira-item-head');
    summaryHead.append(
      node('span', compact ? t('Jira 工時') : t('當日合計'), 'jira-tag'),
      node('strong', formatDuration(day.totalSeconds), 'jira-hours-total'),
    );
    box.append(summaryHead);
    const items = compact ? day.entries.slice(0, 3) : day.entries;
    for (const entry of items) {
      const item = node('div', undefined, 'jira-item');
      const head = node('div', undefined, 'jira-item-head');
      head.append(node('strong', entry.issueKey, 'jira-key'), node('span', formatDuration(entry.seconds), 'jira-status-pill'));
      item.append(head);
      if (entry.issueTitle) item.append(node('span', entry.issueTitle, 'jira-title'));
      if (!compact && entry.comment) item.append(node('span', entry.comment, 'jira-due'));
      box.append(item);
    }
    if (compact && day.entries.length > 3) {
      box.append(node('span', localize(`另有 ${day.entries.length - 3} 筆…`, `+${day.entries.length - 3} more…`), 'jira-due'));
    }
    return box;
  }
  function showIdentityZoomCard(anchor: HTMLElement, row: DailyRow, data: Matrix) {
    if (!zoomCard) return;
    const header = node('div', undefined, 'zoom-head');
    const who = node('div', undefined, 'zoom-who');
    who.append(node('strong', row.name));
    header.append(who);
    if (row.id === currentUser) header.append(node('span', t('本人'), 'badge submitted'));
    const infoList = node('dl', undefined, 'zoom-identity-list');
    const entries: [string, string][] = [
      [t('職能'), row.role || '—'],
      [t('信箱'), row.email || '—'],
      [t('組別'), row.team || '—'],
    ];
    if (data.jiraView === 'worklog' && data.jiraState === 'ok') {
      entries.push([t('Jira 工時'), formatDuration(rowTotalSeconds(row.id, data))]);
    }
    for (const [term, value] of entries) {
      const pair = node('div', undefined, 'zoom-identity-row');
      pair.append(node('dt', term), node('dd', value));
      infoList.append(pair);
    }
    zoomCard.replaceChildren(header, infoList);
    positionZoomCard(anchor);
  }
  function showZoomCard(anchor: HTMLElement, row: DailyRow, date: string, cell: DailyCell, label: string, data: Matrix) {
    if (!zoomCard) return;
    const header = node('div', undefined, 'zoom-head');
    const who = node('div', undefined, 'zoom-who');
    const meta = [date, row.team, row.project].filter(Boolean).join(' · ');
    who.append(node('strong', row.name), node('span', meta, 'muted'));
    header.append(who, node('span', label, `badge ${cell.status}`));
    const parts: (HTMLElement | string)[] = [header];
    if (cell.report) {
      const userSection = node('div', undefined, 'zoom-user-section');
      userSection.append(node('span', t('同仁填寫日報'), 'cell-section-tag'), node('div', cell.report.summary_content, 'zoom-summary'));
      parts.push(userSection);
    }
    const worklogSection = buildWorklogSection(row.id, date, data, false);
    if (worklogSection) parts.push(worklogSection);
    const jiraSection = cell.report ? buildJiraSection(cell.report.summary_content, data, false) : null;
    if (jiraSection) parts.push(jiraSection);
    else if (!worklogSection && data.jiraState && data.jiraState !== 'ok' && data.jiraState !== 'unconfigured') {
      const keys = cell.report ? [...new Set(cell.report.summary_content.match(/\b[A-Z][A-Z0-9_]+-[1-9]\d*\b/g) ?? [])] : [];
      if (keys.length || data.jiraView === 'worklog') {
        const noticeBox = node('div', undefined, 'jira-section');
        noticeBox.append(node('span', t('Jira 讀取資訊'), 'cell-section-tag jira-section-label'), node('p', jiraStateNotice(data.jiraState, data.jiraDetail), 'jira-missing'));
        parts.push(noticeBox);
      }
    }
    zoomCard.replaceChildren(...parts);
    positionZoomCard(anchor);
  }
  $('matrix').addEventListener('scroll', hideZoomCard, { passive: true });
  window.addEventListener('scroll', hideZoomCard, { passive: true });
  window.addEventListener('keydown', event => { if (event.key === 'Escape') hideZoomCard(); });

  function openReport(row: DailyRow, date: string, cell: DailyCell) {
    hideZoomCard();
    const revision = ++reportRevision;
    const isCurrentReport = () => reportDialog.open && revision === reportRevision;
    const reportContent = $('report-content');
    reportContent.replaceChildren();
    $('report-title').textContent = localize(`${row.name}｜${date}`, `${row.name} | ${date}`);
    message(reportFeedback, '');
    if (cell.report) reportContent.append(node('p', localize(`目前第 ${cell.report.version} 版`, `Current version ${cell.report.version}`), 'muted'));
    if (cell.canEdit) {
      const summary = textarea('summary', cell.report?.summary_content);
      const initialSummary = summary.value;
      hasUnsavedDraft = () => reportDialog.open && summary.value !== initialSummary;
      let attempt: { id: string; summary: string } | undefined;
      const preview = node('details');
      const rendered = node('div');
      const updatePreview = () => { if (preview.open) rendered.replaceChildren(markdownContent(summary.value)); };
      preview.append(node('summary', t('預覽 Markdown')), rendered);
      preview.addEventListener('toggle', updatePreview);
      summary.addEventListener('input', updatePreview);
      reportContent.append(form([field(t('日報摘要（支援 Markdown）'), summary), preview], cell.report ? t('儲存摘要') : t('提交日報'), reportFeedback, async values => {
        const text = String(values.summary).trim();
        if (!text) throw new RequestError(t('請輸入日報內容。'), 400);
        if (attempt?.summary !== text) attempt = { id: crypto.randomUUID(), summary: text };
        summary.readOnly = true;
        try {
          await api('/api/reports', 'PUT', { userId: row.id, date, summary: text, version: cell.report?.version ?? 0 }, undefined, attempt.id);
        } finally { summary.readOnly = false; }
        if (isCurrentReport()) {
          hasUnsavedDraft = () => false;
          reportDialog.close();
        }
        await loadMatrix(appliedQuery, t('日報已儲存。'));
      }, 'stack'));
    } else if (cell.report) {
      const userSection = node('div', undefined, 'zoom-user-section');
      userSection.append(node('span', t('同仁填寫日報'), 'cell-section-tag'), markdownContent(cell.report.summary_content));
      reportContent.append(userSection);
    } else {
      reportContent.append(node('p', statusLabels[cell.status]));
    }
    if (matrix) {
      const worklogSection = buildWorklogSection(row.id, date, matrix, false);
      if (worklogSection) reportContent.append(worklogSection);
      if (cell.report) {
        const jiraSection = buildJiraSection(cell.report.summary_content, matrix, false);
        if (jiraSection) reportContent.append(jiraSection);
      }
    }
    if (cell.canReadRaw && cell.report) {
      const reportId = cell.report.id;
      const versionPanel = node('div');
      const versionFeedback = status();
      const showVersions = button(t('查看此格版本紀錄'), () => void run(showVersions, versionFeedback, async () => {
        const revisions = await api<ReportRevision[]>(`/api/reports/${reportId}/revisions`);
        if (!isCurrentReport()) return;
        versionPanel.replaceChildren(...revisions.map(item => {
          const entry = node('details');
          entry.append(node('summary', `${localize(`第 ${item.version} 版`, `Version ${item.version}`)} · ${stamp(item.updated_at)} · ${item.editor}`), markdownContent(item.summary_content));
          return entry;
        }));
        if ((revisions.at(-1)?.version ?? 1) > 1) {
          versionPanel.prepend(node('p', t('較早的版本在啟用版本紀錄前已存在，因此無法查看。'), 'muted'));
        }
        message(versionFeedback, '');
        showVersions.hidden = true;
        versionPanel.querySelector('summary')?.focus();
      }, t('正在讀取版本紀錄…')));
      reportContent.append(showVersions, versionFeedback, versionPanel);
      const rawPath = `/api/reports/${cell.report.id}/raw`;
      const source = node('pre', '', 'document-text raw');
      source.hidden = true;
      const sourceFeedback = status();
      const read = button(t('查看原始回信'), () => {
        if (!source.hidden) { source.hidden = true; source.textContent = ''; read.textContent = t('查看原始回信'); read.setAttribute('aria-expanded', 'false'); return; }
        void run(read, sourceFeedback, async () => {
          const response = await fetch(rawPath, { cache: 'no-store', headers: { Accept: 'text/plain, application/json' } });
          if (!response.ok) {
            const result = await response.json().catch(() => null);
            throw new RequestError(apiErrorMessage(response.status, result, t('無法讀取原始回信。')), response.status);
          }
          const text = response.headers.get('content-type')?.includes('application/json') ? (await response.json()).raw_content : await response.text();
          if (!isCurrentReport()) return;
          source.textContent = text || t('這份日報沒有原始回信。');
          source.hidden = false;
          read.textContent = t('收起原始回信');
          read.setAttribute('aria-expanded', 'true');
          message(sourceFeedback, '');
        }, t('正在讀取原始回信…'));
      });
      read.setAttribute('aria-expanded', 'false');
      reportContent.append(read, sourceFeedback, source);
    }
    if (!reportDialog.open) reportDialog.showModal();
  }
  function syncSortUrl() {
    const address = new URL(location.href);
    if (currentSort && currentSort !== 'name-asc') address.searchParams.set('sort', currentSort);
    else address.searchParams.delete('sort');
    history.replaceState(null, '', address);
    updateWorkbenchLinks();
  }
  function renderMatrix(data: Matrix) {
    hideZoomCard();
    const holder = $('matrix');
    const element = node('table', undefined, 'matrix');
    const head = element.createTHead().insertRow();
    const columns: { label: string; key: string; className: string }[] = [
      { label: t('姓名'), key: 'name', className: 'identity pin-0' },
      { label: t('組別'), key: 'team', className: 'team-col' },
    ];
    for (const col of columns) {
      const cell = node('th', undefined, col.className);
      cell.scope = 'col';
      const activeAsc = currentSort === `${col.key}-asc`;
      const activeDesc = currentSort === `${col.key}-desc`;
      const indicator = activeAsc ? ' ↑' : activeDesc ? ' ↓' : '';
      const sortBtn = button(`${col.label}${indicator}`, () => {
        currentSort = activeAsc ? `${col.key}-desc` : `${col.key}-asc`;
        if ([...sortFilter.options].some(opt => opt.value === currentSort)) sortFilter.value = currentSort;
        syncSortUrl();
        renderMatrix(data);
      }, 'sort-header');
      cell.append(sortBtn);
      head.append(cell);
    }
    for (const { date, workday, note } of data.calendar) {
      const cell = node('th', date, 'date');
      cell.scope = 'col';
      const dayType = workday === null ? t('日曆未匯入') : workday ? t('工作日') : t('非工作日');
      cell.append(node('small', `${weekday.format(new Date(`${date}T00:00:00Z`))} · ${dayType}`));
      if (note) cell.append(node('small', note));
      if (date === today) cell.classList.add('current-day');
      head.append(cell);
    }
    const body = element.createTBody();
    const sortedRows = sortMatrixRows(data.rows, currentSort, data);
    for (const row of sortedRows) {
      const tr = body.insertRow();
      const identity = node('th', undefined, 'identity pin-0');
      identity.scope = 'row';
      const identityCard = node('div', undefined, 'identity-trigger');
      identityCard.tabIndex = 0;
      const nameRow = node('div', undefined, 'identity-name-row');
      nameRow.append(node('strong', row.name));
      if (row.role) nameRow.append(node('span', row.role, 'identity-role'));
      identityCard.append(nameRow);
      if (row.id === currentUser) {
        tr.classList.add('my-row');
        identityCard.append(node('small', t('本人')));
      }
      if (data.jiraView === 'worklog' && data.jiraState === 'ok') {
        identityCard.append(node('small', `${t('合計')} ${formatDuration(rowTotalSeconds(row.id, data))}`, 'row-hours'));
      }
      identityCard.addEventListener('mouseenter', () => {
        window.clearTimeout(zoomTimer);
        zoomTimer = window.setTimeout(() => showIdentityZoomCard(identityCard, row, data), 90);
      });
      identityCard.addEventListener('mouseleave', hideZoomCard);
      identityCard.addEventListener('focusin', () => showIdentityZoomCard(identityCard, row, data));
      identityCard.addEventListener('focusout', hideZoomCard);
      identity.append(identityCard);
      tr.append(identity);
      tr.append(node('td', row.team || '—', 'team-col'));
      for (const date of data.dates) {
        const cell = row.cells[date];
        const td = node('td', undefined, 'report-cell');
        tr.append(td);
        if (!cell) { td.textContent = '—'; continue; }
        const label = cell.report ? `${statusLabels.submitted} · ${localize(`第 ${cell.report.version} 版`, `Version ${cell.report.version}`)}` : statusLabels[cell.status];
        const badge = node('span', label, `badge ${cell.status}`);
        const worklogSection = buildWorklogSection(row.id, date, data, true);
        if (cell.canEdit || cell.report || worklogSection) {
          const open = button('', () => openReport(row, date, cell), 'cell-button');
          open.setAttribute('aria-label', `${row.name} ${date} ${label}${localize('，', ', ')}${cell.canEdit ? t('編修日報') : t('查看摘要')}`);
          open.append(badge);
          if (worklogSection) open.append(worklogSection);
          if (cell.report) {
            const userSection = node('div', undefined, 'cell-user-section');
            userSection.append(node('span', t('日報內容'), 'cell-section-tag'), node('span', cell.report.summary_content, 'summary'));
            open.append(userSection);
            const jiraSection = buildJiraSection(cell.report.summary_content, data, true);
            if (jiraSection) open.append(jiraSection);
          }
          if (cell.report || worklogSection) {
            open.addEventListener('mouseenter', () => {
              window.clearTimeout(zoomTimer);
              zoomTimer = window.setTimeout(() => showZoomCard(open, row, date, cell, label, data), 90);
            });
            open.addEventListener('mouseleave', hideZoomCard);
            open.addEventListener('focusin', () => showZoomCard(open, row, date, cell, label, data));
            open.addEventListener('focusout', hideZoomCard);
          }
          td.append(open);
        } else td.append(badge);
      }
    }
    holder.replaceChildren(element);
    if (!data.rows.length) holder.append(node('p', t('這個範圍沒有符合條件的人員或日報。'), 'empty'));
  }
  async function loadMatrix(query: string, success = '') {
    matrixRequest?.abort();
    const controller = new AbortController();
    matrixRequest = controller;
    exportButton.disabled = true;
    exportCsvButton.disabled = true;
    todayButton.hidden = true;
    matrix = undefined;
    $('matrix').setAttribute('aria-busy', 'true');
    message(dailyFeedback, t('正在查詢日報…'));
    try {
      const data = await api<Matrix>(`/api/reports?${query}`, 'GET', undefined, controller.signal);
      if (controller.signal.aborted) return;
      matrix = data;
      appliedQuery = query;
      const params = new URLSearchParams(query);
      const team = params.get('team') || '';
      teamFilter.replaceChildren(new Option(t('全部組別'), ''), ...data.teams.map(item => new Option(item.unit ? `${item.unit} / ${item.name}` : item.name, String(item.id))));
      teamFilter.value = team;
      currentJiraView = data.jiraView === 'worklog' ? 'worklog' : 'issue';
      syncViewTabs();
      renderMatrix(data);
      exportButton.disabled = !data.rows.length;
      exportCsvButton.disabled = !data.rows.length;
      const todayCell = data.rows.find(row => row.id === currentUser)?.cells[today];
      todayButton.hidden = !(todayCell?.canEdit || todayCell?.report);
      const { length: people } = data.rows;
      const { length: days } = data.dates;
      const count = localize(`${people} 人 · ${days} 天`, `${people} ${people === 1 ? 'person' : 'people'} · ${days} ${days === 1 ? 'day' : 'days'}`);
      const jiraNotice = jiraStateNotice(data.jiraState, data.jiraDetail);
      const summaryMessage = [success, count, jiraNotice].filter(Boolean).join(' · ');
      message(dailyFeedback, summaryMessage, Boolean(jiraNotice));
    } catch (error) {
      if (!controller.signal.aborted) {
        $('matrix').replaceChildren();
        message(dailyFeedback, errorText(error), true);
      }
    } finally {
      if (!controller.signal.aborted) $('matrix').setAttribute('aria-busy', 'false');
    }
  }
  function applyDailyFilters(pushHistory = false) {
    if (startFilter.value > endFilter.value) { message(dailyFeedback, t('開始日期須早於或等於結束日期。'), true); return; }
    const query = new URLSearchParams({ start: startFilter.value, end: endFilter.value });
    if (teamFilter.value) query.set('team', teamFilter.value);
    if (currentJiraView === 'worklog') query.set('jiraView', 'worklog');
    const address = new URL(location.href);
    address.pathname = currentJiraView === 'worklog' ? workbenchPaths.worklog : workbenchPaths.daily;
    address.searchParams.set('start', startFilter.value);
    address.searchParams.set('end', endFilter.value);
    address.searchParams.delete('project');
    address.searchParams.delete('jiraView');
    if (teamFilter.value) address.searchParams.set('team', teamFilter.value);
    else address.searchParams.delete('team');
    if (currentSort && currentSort !== 'name-asc') address.searchParams.set('sort', currentSort);
    else address.searchParams.delete('sort');
    if (pushHistory) history.pushState(null, '', address);
    else history.replaceState(null, '', address);
    syncViewTabs();
    updateWorkbenchLinks();
    void loadMatrix(String(query));
  }
  dailyFilter.addEventListener('submit', event => {
    event.preventDefault();
    applyDailyFilters();
  });
  sortFilter.addEventListener('change', () => {
    currentSort = sortFilter.value;
    syncSortUrl();
    if (matrix) renderMatrix(matrix);
  });
  teamFilter.addEventListener('change', () => applyDailyFilters());
  for (const link of viewLinks) {
    link.addEventListener('click', event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const targetView = link.dataset.jiraView === 'worklog' ? 'worklog' : 'issue';
      if (targetView === currentJiraView) return;
      currentJiraView = targetView;
      applyDailyFilters(true);
    });
  }
  window.addEventListener('popstate', () => {
    if (!document.getElementById('daily')) return;
    const params = new URLSearchParams(location.search);
    currentJiraView = location.pathname === workbenchPaths.worklog || params.get('jiraView') === 'worklog' ? 'worklog' : 'issue';
    startFilter.value = params.get('start') || shift(today, -6);
    endFilter.value = params.get('end') || today;
    currentSort = params.get('sort') || 'name-asc';
    if ([...sortFilter.options].some(opt => opt.value === currentSort)) sortFilter.value = currentSort;
    syncViewTabs();
    const query = new URLSearchParams({ start: startFilter.value, end: endFilter.value });
    const team = params.get('team');
    if (team && /^\d+$/.test(team)) query.set('team', team);
    if (currentJiraView === 'worklog') query.set('jiraView', 'worklog');
    updateWorkbenchLinks();
    void loadMatrix(String(query));
  });
  copyViewLinkButton.onclick = () => void run(copyViewLinkButton, dailyFeedback, async () => {
    if (!navigator.clipboard) throw new RequestError(t('請使用系統的複製指令。'), 400);
    await navigator.clipboard.writeText(location.href);
    message(dailyFeedback, t('已複製目前視角連結。'));
  });
  exportButton.onclick = () => {
    const current = matrix;
    if (!current) return;
    void run(exportButton, dailyFeedback, async () => {
      exportMatrix({ ...current, rows: sortMatrixRows(current.rows, currentSort, current) }, locale);
      message(dailyFeedback, t('已下載目前範圍的 Excel。'));
    }, t('正在匯出 Excel…'));
  };
  exportCsvButton.onclick = () => {
    const current = matrix;
    if (!current) return;
    void run(exportCsvButton, dailyFeedback, async () => {
      exportMatrixCsv({ ...current, rows: sortMatrixRows(current.rows, currentSort, current) }, locale);
      message(dailyFeedback, t('已下載目前範圍的 CSV。'));
    }, t('正在匯出 CSV…'));
  };
  const todayButton = $<HTMLButtonElement>('today-report');
  todayButton.onclick = () => void run(todayButton, dailyFeedback, async () => {
    const data = matrix?.dates.includes(today) ? matrix : undefined;
    let row = data?.rows.find(item => item.id === currentUser && item.cells[today]);
    if (!row) row = (await api<Matrix>(`/api/reports?start=${today}&end=${today}`)).rows.find(item => item.id === currentUser && item.cells[today]);
    const cell = row?.cells[today];
    if (!row || !cell || (!cell.canEdit && !cell.report)) throw new RequestError(t('今日無可填寫的日報。'), 400);
    message(dailyFeedback, '');
    openReport(row, today, cell);
  }, t('正在開啟今日日報…'));

  const initialQuery = new URLSearchParams({ start: startFilter.value || shift(today, -6), end: endFilter.value || today });
  startFilter.value = initialQuery.get('start')!;
  endFilter.value = initialQuery.get('end')!;
  const initialTeam = urlFilters.get('team');
  if (initialTeam && /^\d+$/.test(initialTeam)) initialQuery.set('team', initialTeam);
  if (currentJiraView === 'worklog') initialQuery.set('jiraView', 'worklog');
  appliedQuery = String(initialQuery);
  void loadMatrix(appliedQuery);
}

interface Cycle {
  id: number; week_start: string; meeting_start: string; meeting_end: string; actual_end: string | null; due_at: string;
}
interface Weekly {
  id: number; team_id: number; cycle_id: number; content: string; version: number; submitted_at: string | null; updated_at: string;
  team_name: string; week_start: string; can_edit: boolean;
}
interface WeeklyDetail extends Weekly {
  suggestions: { id: number; markdown: string; items: { id: string; label: string; text: string; selected?: boolean }[] } | null;
}
interface WeeklyList {
  cycles: Cycle[]; reports: Weekly[]; teams: { id: number; name: string; canEdit: boolean; canGenerate?: boolean }[];
}
type Stamp = (value?: string | null) => string;

function setupWeekly(defaultWeek: string, stamp: Stamp) {
  const filter = $<HTMLFormElement>('weekly-filter');
  const weekInput = filter.elements.namedItem('week') as HTMLInputElement;
  const requestedWeek = new URLSearchParams(location.search).get('week');
  weekInput.value = requestedWeek ?? defaultWeek;
  if (!weekInput.value || dayIndex(weekInput.value) !== 1) weekInput.value = defaultWeek;
  weekInput.step = '7';
  weekInput.min = '1970-01-05';
  const feedback = $('weekly-feedback');
  const overview = $('weekly-content');
  const editor = $('weekly-editor');
  let list: WeeklyList | undefined;
  let shownWeek = defaultWeek;
  let active: WeeklyDetail | undefined;
  let documentInput: HTMLTextAreaElement | undefined;
  let operation = 0;
  let busy = false;

  hasUnsavedDraft = () => documentInput !== undefined && documentInput.value !== active?.content;
  function mayReplaceDraft() {
    return !hasUnsavedDraft() || window.confirm(t('目前的週報有尚未儲存的修改。要離開編修嗎？'));
  }
  function putInList(detail: WeeklyDetail) {
    if (!list) return;
    const index = list.reports.findIndex(item => item.id === detail.id);
    if (index === -1) list.reports.push(detail);
    else list.reports[index] = detail;
    renderOverview();
  }
  function renderOverview() {
    if (!list) return;
    const cycle = list.cycles.find(item => item.week_start === shownWeek);
    let schedule = t('此週尚未設定會議與交件時程。');
    if (cycle) {
      const start = stamp(cycle.meeting_start);
      const end = stamp(cycle.meeting_end);
      const due = stamp(cycle.due_at);
      schedule = localize(`會議 ${start} ～ ${end} · 交件截止 ${due}`, `Meeting ${start} to ${end} · Due ${due}`);
      if (cycle.actual_end) {
        const actualEnd = stamp(cycle.actual_end);
        schedule += localize(` · 實際結束 ${actualEnd}`, ` · Actual end ${actualEnd}`);
      }
    }
    const timeline = node('p', schedule, 'muted');
    const rows: (string | HTMLElement)[][] = [];
    const ids = new Set<number>();
    for (const report of list.reports) {
      ids.add(report.team_id);
      const open = button(report.can_edit ? t('開啟編修') : t('查看週報'), () => {
        if (busy || !mayReplaceDraft()) return;
        const revision = ++operation;
        void run(open, feedback, async () => {
          busy = true;
          const detail = await api<WeeklyDetail>(`/api/weekly-reports/${report.id}`);
          if (revision !== operation) return;
          renderEditor(detail);
          message(feedback, '');
        }, t('正在讀取週報…')).finally(() => { busy = false; });
      });
      rows.push([report.team_name, report.submitted_at ? t('已提交') : t('草稿'), stamp(report.updated_at), open]);
    }
    for (const team of list.teams) {
      if (ids.has(team.id)) continue;
      if (!team.canGenerate && !team.canEdit) {
        rows.push([team.name, t('尚未提交'), '—', '—']);
        continue;
      }
      const generate = button(t('產生草稿'), () => {
        if (busy || !mayReplaceDraft()) return;
        void generateDraft(team.id, generate, feedback);
      });
      rows.push([team.name, t('尚未提交'), '—', generate]);
    }
    overview.replaceChildren(timeline, table([t('小組'), t('繳交狀態'), t('最後更新'), t('操作')], rows, t('這一週還沒有可查閱的週報。')));
  }
  async function generateDraft(teamId: number, control: HTMLButtonElement, target: HTMLElement, preserve = false) {
    const revision = ++operation;
    busy = true;
    try {
      await run(control, target, async () => {
        const detail = await api<WeeklyDetail>('/api/weekly-summary', 'POST', { teamId, weekStart: shownWeek });
        if (revision !== operation) return;
        putInList(detail);
        if (preserve && active?.id === detail.id) {
          showSuggestions(detail.suggestions);
          message(target, t('已更新候選項目。'));
        } else {
          renderEditor(detail);
          message(feedback, t('草稿候選已產生。'));
        }
      }, t('正在整理日報及 Jira 工單…'));
    } finally { busy = false; }
  }
  function showSuggestions(suggestions: WeeklyDetail['suggestions']) {
    const container = $('weekly-suggestions');
    container.replaceChildren();
    if (!suggestions) { container.append(node('p', t('尚未產生候選項目。'), 'muted')); return; }
    if (!suggestions.items.length) { container.append(node('p', t('此週沒有可納入的工作項目。'), 'muted')); return; }
    const choices = node('fieldset');
    choices.append(node('legend', t('選取要加入的工作項目')));
    const items = suggestions.items.map(item => {
      const control = input('suggestion', 'checkbox', item.id, false);
      control.checked = item.selected ?? true;
      const label = field(item.label, control);
      label.className = 'check';
      const row = node('div', undefined, 'suggestion');
      row.append(label, node('p', item.text, 'document-text'));
      choices.append(row);
      return { control, text: item.text };
    });
    const feedback = status();
    const insert = button(t('加入已勾選項目'), () => {
      const selected = items.filter(item => item.control.checked);
      if (!documentInput || !selected.length) { message(feedback, t('請先勾選要加入的項目。'), true); return; }
      const text = selected.map(item => item.text).join('\n\n');
      const prefix = documentInput.value.trimEnd();
      documentInput.value = prefix ? `${prefix}\n\n${text}` : text;
      for (const item of selected) item.control.checked = false;
      message(feedback, localize(`已加入 ${selected.length} 個項目，可以直接編修報告內容。`, `Added ${selected.length} ${selected.length === 1 ? 'item' : 'items'}. You can edit the report directly.`));
      documentInput.focus();
    });
    container.append(choices, insert, feedback);
  }
  function renderEditor(detail: WeeklyDetail) {
    active = detail;
    documentInput = undefined;
    const heading = node('h2', localize(`${detail.team_name}｜${detail.week_start}`, `${detail.team_name} | ${detail.week_start}`));
    heading.tabIndex = -1;
    const submitted = stamp(detail.submitted_at);
    const updated = stamp(detail.updated_at);
    const metadata = node('p', localize(`首次提交 ${submitted} · 最後更新 ${updated}`, `First submitted ${submitted} · Last updated ${updated}`), 'muted');
    const block = node('section', undefined, 'panel');
    block.append(heading, metadata);
    editor.replaceChildren(block);
    if (detail.can_edit) {
      const edit = node('form', undefined, 'stack');
      const content = textarea('content', detail.content);
      documentInput = content;
      const actions = node('div', undefined, 'actions');
      const save = button(detail.submitted_at ? t('儲存並更新週報') : t('儲存草稿'), undefined, detail.submitted_at ? 'primary' : undefined);
      save.name = 'save';
      actions.append(save);
      if (!detail.submitted_at) {
        const submit = button(t('提交給全公司'), undefined, 'primary');
        submit.name = 'publish';
        actions.append(submit);
      }
      const editStatus = status();
      edit.append(field(t('週報內容（Markdown）'), content), actions, editStatus);
      block.append(edit);
      edit.addEventListener('submit', event => {
        event.preventDefault();
        if (busy) return;
        const control = (event.submitter ?? save) as HTMLButtonElement;
        const publish = control.name === 'publish';
        if (publish && !window.confirm(t('提交後，全公司同事都可以查閱這份週報。要提交嗎？'))) return;
        busy = true;
        void run(control, editStatus, async () => {
          const path = `/api/weekly-reports/${detail.id}${publish ? '/submit' : ''}`;
          const submittedContent = content.value;
          content.readOnly = true;
          try {
            const updated = await api<WeeklyDetail>(path, publish ? 'POST' : 'PUT', { content: submittedContent, version: detail.version });
            putInList(updated);
            renderEditor(updated);
            message(document.getElementById('weekly-save-status') ?? feedback, publish ? t('已提交，全公司同事可以查閱。') : updated.submitted_at ? t('已儲存，公司可見版本已更新。') : t('草稿已儲存。'));
          } finally { content.readOnly = false; }
        }, t('正在儲存週報…')).finally(() => { busy = false; });
      });
      editStatus.id = 'weekly-save-status';
      const suggestions = node('div');
      suggestions.id = 'weekly-suggestions';
      const generationStatus = status();
      const regenerate = button(t('重新產生候選'), () => {
        if (!busy) void generateDraft(detail.team_id, regenerate, generationStatus, true);
      });
      block.append(section(t('草稿候選'), regenerate, generationStatus, suggestions));
      showSuggestions(detail.suggestions);
    } else {
      if (detail.content) {
        block.append(markdownContent(detail.content));
      } else if (detail.suggestions?.markdown) {
        block.append(
          node('p', t('組長尚未編輯正式週報，以下為系統整理的 AI 草稿預覽：'), 'muted'),
          markdownContent(detail.suggestions.markdown),
        );
      } else {
        block.append(node('p', detail.suggestions
          ? t('此週尚無可納入的日報項目，若後來有補交可按「重新產生候選」。')
          : t('這份週報沒有內容。'), 'muted'));
      }
      if (list?.teams.find(team => team.id === detail.team_id)?.canGenerate) {
        const regenerate = button(t('重新產生候選'), () => {
          if (!busy) void generateDraft(detail.team_id, regenerate, feedback);
        });
        block.append(regenerate);
        if (detail.suggestions?.items.length) {
          const candidates = node('details');
          candidates.append(node('summary', t('查看草稿候選')), ...detail.suggestions.items.map(item => node('p', item.text, 'document-text')));
          block.append(candidates);
        }
      }
    }
    heading.focus();
  }
  async function load(week: string) {
    if (dayIndex(week) !== 1) throw new RequestError(t('請選擇回報週的週一。'), 400);
    const revision = ++operation;
    const fetched = await api<WeeklyList>(`/api/weekly-reports?week=${encodeURIComponent(week)}`);
    if (revision !== operation) return;
    list = fetched;
    shownWeek = week;
    const address = new URL(location.href);
    address.searchParams.set('week', week);
    history.replaceState(null, '', address);
    updateWorkbenchLinks();
    active = undefined;
    documentInput = undefined;
    editor.replaceChildren();
    renderOverview();
    message(feedback, '');
  }
  filter.addEventListener('submit', event => {
    event.preventDefault();
    if (busy || !mayReplaceDraft()) return;
    const control = event.submitter as HTMLButtonElement | null ?? filter.querySelector('button')!;
    busy = true;
    void run(control, feedback, () => load(weekInput.value), t('正在查詢週報…')).finally(() => { busy = false; });
  });
  busy = true;
  message(feedback, t('正在查詢週報…'));
  void load(weekInput.value).catch(error => message(feedback, errorText(error), true)).finally(() => { busy = false; });
}

interface LeaveRow { business_date: string; minutes: number; version: number }
interface TokenRow { id: number; label: string; created_at: string; revoked_at: string | null }
interface JiraStatus { configured: boolean; staleCredentials: boolean; email?: string; personalUrl: string | null; effectiveUrl: string | null; source: 'personal' | 'global' | 'environment' | 'unset' }
interface JiraVerification { ok: boolean; state: JiraLookupState; mode?: 'classic' | 'scoped'; status?: number; detail?: string }
function jiraVerificationMessage(result: JiraVerification, prefix = '') {
  if (result.ok) {
    return `${prefix}${result.mode === 'scoped' ? t('Jira 連線驗證成功（Scoped Token Gateway）。') : t('Jira 連線驗證成功。')}`;
  }
  const suffix = result.detail ? ` (${result.detail})` : '';
  switch (result.state) {
    case 'stale': return `${prefix}${t('Jira 網址已變更，請重新儲存憑證。')}`;
    case 'unconfigured': return `${prefix}${t('尚未設定個人憑證或 Jira 網址。')}`;
    case 'auth_failed': return `${prefix}${t('Jira 驗證失敗（401），請確認帳號信箱與 API Token 是否正確。')}`;
    case 'forbidden': return `${prefix}${t('Jira 權限不足（403），若使用 Scoped Token 請確認已勾選 read:jira-work。')}`;
    default: return `${prefix}${t('無法連線至 Jira 站台，請確認網址或稍後再試。')}${suffix}`;
  }
}

function setupPersonal(today: string, zone: string, email: string) {
  return () => {
    const holder = $('personal-content');

    const leaveFeedback = status();
    const leaveDate = input('date', 'date', today);
    const leaveMinutes = input('minutes', 'number', '0');
    Object.assign(leaveMinutes, { min: '0', max: '480', step: '1' });
    const leaveHistory = node('div');
    let leave: LeaveRow[] = [];
    let haveLeave = false;
    let leaveAttempt: { key: string; id: string } | undefined;
    leaveDate.onchange = () => { leaveMinutes.value = String(leave.find(row => row.business_date === leaveDate.value)?.minutes ?? 0); };
    const leaveFields = [field(t('日期'), leaveDate), field(t('當日請假總分鐘（0–480）'), leaveMinutes)];
    const leaveForm = form(leaveFields, t('儲存請假'), leaveFeedback, async ({ date, minutes }) => {
      if (!haveLeave) throw new RequestError(t('請先重新讀取請假紀錄。'), 400);
      const version = leave.find(row => row.business_date === date)?.version ?? 0;
      const key = `${date}:${minutes}:${version}`;
      if (leaveAttempt?.key !== key) leaveAttempt = { key, id: crypto.randomUUID() };
      await api(`/api/me/leave/${date}`, 'PUT', { minutes: Number(minutes), version }, undefined, leaveAttempt.id);
      await loadLeave(t('請假已儲存。'));
    });
    async function loadLeave(success = '') {
      leave = await api<LeaveRow[]>('/api/me/leave');
      haveLeave = true;
      leaveMinutes.value = String(leave.find(row => row.business_date === leaveDate.value)?.minutes ?? 0);
      leaveHistory.replaceChildren(table([t('日期'), t('請假分鐘'), t('日報義務'), t('操作')], leave.map(row => {
        const edit = button(t('選取日期'), () => { leaveDate.value = row.business_date; leaveMinutes.value = String(row.minutes); leaveMinutes.focus(); });
        return [row.business_date, String(row.minutes), row.minutes === 480 ? t('工作日免交') : t('按出勤規則'), edit];
      })));
      message(leaveFeedback, success);
    }
    const refreshLeave = button(t('重新讀取請假紀錄'), () => void run(refreshLeave, leaveFeedback, loadLeave));
    const leavePanel = section(t('請假登記'), node('p', t('當日累計滿 480 分鐘，該工作日免交日報。填 0 可取消當日請假。'), 'muted'), leaveForm, refreshLeave, leaveFeedback, leaveHistory);

    const zoneFeedback = status();
    const zoneInput = input('displayTimezone', 'text', $('workspace').dataset.displayZone || '', false);
    zoneInput.placeholder = zone;
    const timezone = section(t('顯示時區'), node('p', localize(`請輸入 IANA 時區，如 Asia/Taipei。留空使用業務時區 ${zone}。`, `Enter an IANA time zone such as Asia/Taipei. Leave blank to use the business time zone (${zone}).`), 'muted'), form([field(t('時區'), zoneInput)], t('儲存時區'), zoneFeedback, async ({ displayTimezone }) => {
      const value = String(displayTimezone).trim();
      if (value) {
        try { new Intl.DateTimeFormat(locale, { timeZone: value }); } catch { throw new RequestError(t('無法辨識此時區，請輸入如 Asia/Taipei。'), 400); }
      }
      await api('/api/me', 'PATCH', { displayTimezone: value || null });
      message(zoneFeedback, t('顯示時區已儲存。重新開啟報表後會依新時區顯示。'));
    }), zoneFeedback);

    const jiraFeedback = status();
    const jiraUrl = input('baseUrl', 'url', '', false);
    jiraUrl.placeholder = 'https://company.atlassian.net';
    const jiraEmail = input('email', 'email', email);
    const jiraToken = input('token', 'password');
    jiraToken.autocomplete = 'new-password';
    const jiraState = node('p', '', 'muted');
    const testConnection = button(t('測試 Jira 連線'), () => void run(testConnection, jiraFeedback, async () => {
      const result = await api<JiraVerification>('/api/me/jira/test', 'POST');
      message(jiraFeedback, jiraVerificationMessage(result), !result.ok);
    }));
    testConnection.hidden = true;
    const remove = button(t('移除 Jira 憑證'), () => {
      if (!window.confirm(t('要移除個人 Jira 憑證？'))) return;
      void run(remove, jiraFeedback, async () => {
        await api('/api/me/jira', 'DELETE');
        await loadJira(t('Jira 憑證已移除。'));
      });
    });
    remove.hidden = true;
    const jiraActions = node('div', undefined, 'actions');
    jiraActions.append(testConnection, remove);
    async function loadJira(feedbackMessage = '', isError = false) {
      const jira = await api<JiraStatus>('/api/me/jira');
      const configured = localize(`已設定${jira.email ? `（${jira.email}）` : ''}`, `Configured${jira.email ? ` (${jira.email})` : ''}`);
      const credentialState = jira.staleCredentials ? t('Jira 網址已變更，請重新儲存憑證。') : jira.configured ? configured : t('尚未設定個人憑證');
      const sourceLabel = { personal: t('個人設定'), global: t('全域預設'), environment: t('環境設定'), unset: t('未設定') }[jira.source];
      jiraState.textContent = `${credentialState} · ${t('目前使用')}：${jira.effectiveUrl ?? t('未設定')}（${sourceLabel}）`;
      jiraUrl.value = jira.personalUrl ?? '';
      jiraEmail.value = jira.email ?? email;
      testConnection.hidden = !jira.effectiveUrl;
      remove.hidden = !jira.configured && !jira.staleCredentials;
      message(jiraFeedback, feedbackMessage, isError);
    }
    const jiraUrlForm = form([field(t('個人 Jira Base URL（留空使用預設）'), jiraUrl)], t('儲存 Jira 網址'), jiraFeedback, async ({ baseUrl }) => {
      await api('/api/me/jira/url', 'PUT', { baseUrl: String(baseUrl).trim() || null });
      await loadJira(t('Jira 網址已儲存。'));
    });
    const credentialsForm = form([field(t('Jira 帳號信箱'), jiraEmail), field('Jira API Token', jiraToken)], t('儲存憑證'), jiraFeedback, async values => {
      const saved = await api<{ ok: true; verification?: JiraVerification }>('/api/me/jira', 'PUT', { email: values.email, token: values.token });
      jiraToken.value = '';
      const v = saved.verification;
      await loadJira(
        v ? jiraVerificationMessage(v, localize('Jira 憑證已儲存，', 'Jira credentials saved. ')) : t('Jira 憑證已儲存。'),
        Boolean(v && !v.ok),
      );
    });
    const jira = section(t('Jira 設定'), jiraState, jiraUrlForm, credentialsForm, jiraActions, jiraFeedback);

    const intentFeedback = status();
    const intentResults = node('div');
    const intentText = textarea('text');
    hasUnsavedDraft = () => Boolean(intentText.value.trim());
    intentText.rows = 4;
    let intentAttempt: { text: string; id: string } | undefined;
    const intents = section(t('以文字回報'), form([field(t('撰寫日報或請假內容，請註明日期'), intentText)], t('送出回報'), intentFeedback, async ({ text }) => {
      const value = String(text).trim();
      if (!value) throw new RequestError(t('請輸入回報內容。'), 400);
      if (intentAttempt?.text !== value) intentAttempt = { text: value, id: crypto.randomUUID() };
      const results = await api<{ kind: string; date?: string; status: 'saved' | 'clarification' | 'rejected'; message: string }[]>('/api/me/intents', 'POST', { text: value, requestId: intentAttempt.id });
      const labels = { saved: t('已儲存'), clarification: t('待確認'), rejected: t('未套用') };
      intentResults.replaceChildren(table([t('項目'), t('日期'), t('結果'), t('說明')], results.map(item => [item.kind === 'leave' ? t('請假') : item.kind === 'report' ? t('日報') : t('回報'), item.date ?? '—', labels[item.status], intentMessage(item.message)])));
      message(intentFeedback, localize(`已處理 ${results.length} 個項目。`, `Processed ${results.length} ${results.length === 1 ? 'item' : 'items'}.`));
      if (results.length && results.every(result => result.status === 'saved') && intentText.value.trim() === value) intentText.value = '';
      if (results.some(item => item.kind === 'leave' && item.status === 'saved')) void loadLeave().catch(error => message(leaveFeedback, errorText(error), true));
    }, 'stack'), intentFeedback, intentResults);

    holder.replaceChildren(leavePanel, intents, timezone, jira);
    for (const [feedback, load] of [[leaveFeedback, loadLeave], [jiraFeedback, loadJira]] as const) {
      message(feedback, t('正在讀取…'));
      void load().catch(error => message(feedback, errorText(error), true));
    }
  };
}

function setupTokens(stamp: Stamp) {
  const feedback = status();
  const history = node('div');
  const reveal = node('div', undefined, 'reveal');
  reveal.hidden = true;
  const create = button(t('建立 Token'), () => void run(create, feedback, async () => {
    const label = `API Token ${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
    const result = await api<{ token: string }>('/api/me/tokens', 'POST', { label });
    const secret = input('newToken', 'text', result.token);
    secret.readOnly = true;
    const copy = button(t('複製 Token'), () => void run(copy, feedback, async () => {
      if (navigator.clipboard) await navigator.clipboard.writeText(secret.value);
      else { secret.select(); throw new RequestError(t('請使用系統的複製指令。'), 400); }
      message(feedback, t('Token 已複製。'));
    }));
    const dismiss = button(t('關閉 Token'), () => {
      reveal.replaceChildren();
      reveal.hidden = true;
      create.focus();
    });
    reveal.replaceChildren(field(t('新 Token（只顯示這一次）'), secret), copy, dismiss);
    reveal.hidden = false;
    secret.focus();
    secret.select();
    await loadTokens();
    message(feedback, t('Token 已建立。請先複製並妥善保存。'));
  }), 'primary');
  async function loadTokens() {
    const tokens = await api<TokenRow[]>('/api/me/tokens');
    history.replaceChildren(table([t('用途'), t('建立時間'), t('狀態'), t('操作')], tokens.map(token => {
      const revoke = button(t('撤銷'), () => {
        if (!window.confirm(localize(`要撤銷「${token.label}」？使用這組 Token 的工具將無法繼續存取。`, `Revoke “${token.label}”? Tools using this token will lose access.`))) return;
        void run(revoke, feedback, async () => {
          await api(`/api/me/tokens/${token.id}`, 'DELETE');
          await loadTokens();
          message(feedback, t('Token 已撤銷。'));
        });
      });
      return [token.label, stamp(token.created_at), token.revoked_at ? `${localize('已撤銷', 'Revoked')} ${stamp(token.revoked_at)}` : t('使用中'), token.revoked_at ? '—' : revoke];
    })));
  }
  const guide = node('a', t('LLM 操作指南'));
  guide.href = '/SKILL.md';
  const description = node('p', t('建立 Token 後存入你的 LLM 工具的秘密設定。Token 可代你讀取報表及提交本人的日報。'), 'muted');
  $('token-content').append(description, create, reveal, feedback, history, guide);
  const loading = status();
  history.append(loading);
  message(loading, t('正在讀取…'));
  void loadTokens().catch(error => message(loading, errorText(error), true));
}

function setupDevices(stamp: Stamp) {
  const nameLabel = localize('裝置名稱', 'Device name');
  const feedback = status();
  const devices = node('div');
  const create = $<HTMLFormElement>('passkey-create');
  const nameInput = create.elements.namedItem('label') as HTMLInputElement;
  const suggestName = () => { nameInput.placeholder = `Passkey ${crypto.randomUUID().slice(0, 6).toUpperCase()}`; };
  if (browserSupportsWebAuthn()) {
    suggestName();
    bindForm(create, feedback, async ({ label }) => {
      const name = String(label).trim() || nameInput.placeholder;
      const optionsJSON = await api<PublicKeyCredentialCreationOptionsJSON>('/api/me/passkeys/options', 'POST');
      const credential = await usePasskey(() => startRegistration({ optionsJSON }));
      await api('/api/me/passkeys/verify', 'POST', { credential, label: name });
      create.reset();
      suggestName();
      await loadDevices();
      message(feedback, localize('已新增 Passkey。', 'Passkey added.'));
    });
    create.hidden = false;
  } else {
    message(feedback, localize('這個瀏覽器無法新增 Passkey。', 'This browser cannot add a passkey.'));
  }
  async function loadDevices() {
    const rows = await api<PasskeyDevice[]>('/api/me/passkeys');
    devices.replaceChildren(table([nameLabel, t('建立時間'), localize('上次使用', 'Last used'), t('操作')], rows.map(device => {
      const controls = node('div', undefined, 'actions');
      const rename = node('details');
      const summary = node('summary', localize('重新命名', 'Rename'));
      const updatedLabel = input('label', 'text', device.label);
      updatedLabel.maxLength = 80;
      const renameForm = form([field(nameLabel, updatedLabel)], localize('儲存名稱', 'Save name'), feedback, async ({ label }) => {
        await api(`/api/me/passkeys/${device.id}`, 'PATCH', { label });
        await loadDevices();
        message(feedback, localize('裝置名稱已更新。', 'Device name updated.'));
      });
      rename.append(summary, renameForm);
      const remove = button(localize('移除', 'Remove'), () => {
        if (!window.confirm(localize(`要移除「${device.label}」的 Passkey？`, `Remove the passkey named “${device.label}”?`))) return;
        void run(remove, feedback, async () => {
          await api(`/api/me/passkeys/${device.id}`, 'DELETE');
          await loadDevices();
          message(feedback, localize('已移除 Passkey。', 'Passkey removed.'));
        });
      });
      controls.append(rename, remove);
      return [device.label, stamp(device.created_at), stamp(device.last_used_at), controls];
    }), localize('尚未新增 Passkey。', 'No passkeys added yet.')));
  }
  $('device-content').append(feedback, devices);
  const loading = status();
  devices.append(loading);
  message(loading, t('正在讀取…'));
  void loadDevices().catch(error => message(loading, errorText(error), true));
}

function readLogoFile(file: File): Promise<{ mime: string; data: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ mime: file.type, data: String(reader.result).split(',', 2)[1] });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function setupBranding() {
  const holder = $('branding-content');
  const feedback = status();
  const name = input('name', 'text');
  name.maxLength = 80;
  const logo = input('logo', 'file', '', false);
  logo.accept = 'image/png,image/jpeg,image/webp';
  const remove = input('removeLogo', 'checkbox', 'yes', false);
  const removeField = field(localize('移除目前的 Logo', 'Remove the current logo'), remove);
  removeField.className = 'check';
  const preview = node('img', undefined, 'branding-preview');
  preview.alt = localize('目前的公司 Logo', 'Current company logo');
  preview.hidden = true;
  function showBranding(branding: Branding) {
    name.value = branding.name;
    preview.hidden = removeField.hidden = !branding.logoUrl;
    if (branding.logoUrl) preview.src = branding.logoUrl;
    else preview.removeAttribute('src');
  }
  const edit = form([
    field(localize('公司名稱', 'Company name'), name),
    field(localize('公司 Logo（PNG、JPEG 或 WebP，96 KiB 以內）', 'Company logo (PNG, JPEG, or WebP, up to 96 KiB)'), logo),
    removeField,
  ], localize('儲存公司識別', 'Save company branding'), feedback, async ({ name, logo, removeLogo }, element) => {
    const values: { name: string; logo?: { mime: string; data: string } | null } = { name: String(name).trim() };
    if (logo instanceof File && logo.size) {
      if (logo.size > 96 * 1024) throw new RequestError(localize('公司 Logo 不得超過 96 KiB。', 'The company logo must be 96 KiB or smaller.'), 400);
      values.logo = await readLogoFile(logo);
    } else if (removeLogo) values.logo = null;
    const updated = await api<Branding>('/api/admin/branding', 'PUT', values);
    element.reset();
    remove.disabled = false;
    showBranding(updated);
    const brand = document.querySelector('.topbar .brand')!;
    brand.querySelector('.company-name')!.textContent = updated.name;
    const current = brand.querySelector('img');
    if (updated.logoUrl) {
      const image = current ?? node('img');
      Object.assign(image, { src: updated.logoUrl, alt: '', width: 32, height: 32 });
      if (!current) brand.prepend(image);
    } else current?.remove();
    message(feedback, localize('公司識別已儲存。', 'Company branding saved.'));
  });
  edit.hidden = true;
  logo.onchange = () => {
    remove.disabled = Boolean(logo.files?.length);
    if (remove.disabled) remove.checked = false;
  };
  holder.append(preview, edit, feedback);
  message(feedback, t('正在讀取…'));
  void api<Branding>('/api/admin/branding').then(branding => {
    showBranding(branding);
    edit.hidden = false;
    message(feedback, '');
  }).catch(error => message(feedback, errorText(error), true));
}

interface AdminUser { id: number; name: string; email: string; role: string; is_active: number; is_pm: number }
interface Named { id: number; name: string }
interface AdminProject extends Named { escalation_email: string | null }
interface Assignment { user_id: number; team_id: number; project_id?: number; effective_from: string; effective_to: string | null }
interface AdminData {
  users: AdminUser[]; units: Named[]; teams: (Named & { unit_id: number })[]; projects: AdminProject[];
  memberships: Assignment[]; leads: Assignment[];
  settings: { enabled_from: string | null; first_time: string; second_time: string; lead_time: string; escalation_time: string; escalation_email: string | null };
  notifications: { id: number; recipient: string | null; report_date: string | null; stage: string; status: string; last_error: string | null }[];
  calendar: { year: number; imported_at: string }[];
  missingCalendarDates: string[];
}
interface NoticePreview { recipient: string | null; reportDate: string; stage: string; dueAt: string; mail: { subject: string; text: string } }
const stages: Record<string, string> = { first: t('首催'), second: t('二催'), lead: t('通知組長'), escalation: t('通知大主管'), receipt: t('回執'), confirm: t('確認信') };
const deliveries: Record<string, string> = { pending: t('待寄'), sending: t('寄送中'), sent: t('已寄出'), retry: t('待重試'), failed: t('失敗'), unknown: t('結果不明'), skipped: t('已略過') };

function setupAdmin(today: string, defaultWeek: string, zone: string, stamp: Stamp) {
  const feedback = $('admin-feedback');
  const holder = $('admin-content');
  const loaded = new Set<string>(['名冊與帳號']);
  let revision = 0;
  let selectedCycleWeek = defaultWeek;
  let saving = false;
  function group(title: Parameters<typeof t>[0], ...content: HTMLElement[]) {
    const element = node('details', undefined, 'admin-group');
    element.open = loaded.has(title);
    element.append(node('summary', t(title)), ...content);
    element.addEventListener('toggle', () => { if (element.open) loaded.add(title); else loaded.delete(title); });
    return element;
  }
  const reload = button(t('重新讀取設定'), () => void run(reload, feedback, refresh, t('正在讀取管理資料…')));
  const panels = node('div');
  holder.append(reload, panels);
  async function refresh(success = '') {
    const current = ++revision;
    const data = await api<AdminData>('/api/admin');
    if (current !== revision) return;
    render(data);
    message(feedback, success);
  }
  function mutation(path: string, method: string, body: (values: Fields, data: FormData) => object, success: string): Action {
    return async (values, _form, data) => {
      if (saving) throw new RequestError(t('正在儲存另一項變更，請稍後再試。'), 400);
      saving = true;
      try {
        await api(path, method, body(values, data));
        await refresh(success);
      } finally { saving = false; }
    };
  }
  function render(data: AdminData) {
    const users = new Map(data.users.map(user => [user.id, user]));
    const units = new Map(data.units.map(unit => [unit.id, unit.name]));
    const teams = new Map(data.teams.map(team => [team.id, `${units.get(team.unit_id) ?? ''}${localize('／', ' / ')}${team.name}`]));
    const projects = new Map(data.projects.map(project => [project.id, project.name]));
    const options = (items: Iterable<[number, string]>) => [['', t('請選擇')] as [string, string], ...items];

    const userEditor = node('div');
    function userForm(user?: AdminUser) {
      const active = input('active', 'checkbox', 'yes', false);
      active.checked = user ? Boolean(user.is_active) : true;
      const pm = input('pm', 'checkbox', 'yes', false);
      pm.checked = Boolean(user?.is_pm);
      const activeLabel = field(t('帳號啟用'), active);
      const pmLabel = field(t('大 PM 權限'), pm);
      activeLabel.className = pmLabel.className = 'check';
      userEditor.replaceChildren(node('h3', user ? localize(`編輯 ${user.name}`, `Edit ${user.name}`) : t('新增人員')), form([
        field(t('姓名'), input('name', 'text', user?.name)),
        field(t('公司信箱'), input('email', 'email', user?.email)),
        field(t('職能'), input('role', 'text', user?.role, false)), activeLabel, pmLabel,
      ], user ? t('儲存人員') : t('新增人員'), feedback, mutation(user ? `/api/users/${user.id}` : '/api/users', user ? 'PUT' : 'POST', ({ name, email, role }, fields) => ({ name, email, role, isActive: fields.has('active'), isPm: fields.has('pm') }), user ? t('人員資料已更新。') : t('人員已新增。'))));
      if (user) userEditor.append(button(t('取消編輯'), () => userForm()));
    }
    userForm();
    const roster = table([t('姓名'), t('公司信箱'), t('職能'), t('帳號'), t('權限'), t('操作')], data.users.map(user => [user.name, user.email, user.role || '—', user.is_active ? t('啟用') : t('停用'), user.is_pm ? t('大 PM') : '—', button(t('編輯'), () => { userForm(user); userEditor.querySelector('input')?.focus(); })]));
    const rosterGroup = group('名冊與帳號', userEditor, roster);

    const unitsList = table([t('單位')], data.units.map(unit => [unit.name]));
    const createUnit = form([field(t('單位名稱'), input('name', 'text'))], t('新增單位'), feedback, mutation('/api/admin/org-units', 'POST', values => ({ name: values.name }), t('單位已新增。')));
    const teamsList = table([t('單位'), t('小組')], data.teams.map(team => [units.get(team.unit_id) ?? '—', team.name]));
    const createTeam = form([field(t('所屬單位'), select('unitId', options(units))), field(t('小組名稱'), input('name', 'text'))], t('新增小組'), feedback, mutation('/api/admin/teams', 'POST', ({ name, unitId }) => ({ name, unitId: Number(unitId) }), t('小組已新增。')));
    const projectEditor = node('div');
    function projectForm(project?: AdminProject) {
      projectEditor.replaceChildren(form([field(t('專案名稱'), input('name', 'text', project?.name))], project ? t('儲存專案') : t('新增專案'), feedback,
        mutation(project ? `/api/admin/projects/${project.id}` : '/api/admin/projects', project ? 'PUT' : 'POST', values => ({ name: values.name }), project ? t('專案已更新。') : t('專案已新增。'))));
      if (project) projectEditor.append(button(t('取消編輯'), () => projectForm()));
    }
    projectForm();
    const projectList = table([t('專案'), t('操作')], data.projects.map(project => [project.name, button(t('編輯'), () => { projectForm(project); projectEditor.querySelector('input')?.focus(); })]));
    const organization = group('單位、小組與專案', section(t('單位'), createUnit, unitsList), section(t('小組'), createTeam, teamsList), section(t('專案'), projectEditor, projectList));

    const userOptions = options(data.users.filter(user => user.is_active).map(user => [user.id, localize(`${user.name}（${user.email}）`, `${user.name} (${user.email})`)]));
    const teamOptions = options(teams);
    const personLabel = (id: number) => {
      const user = users.get(id);
      return user ? `${user.name}（${user.email}）` : '—';
    };
    function assignmentPanel(lead: boolean) {
      const fields = [field(lead ? t('組長') : t('人員'), select('userId', userOptions)), field(t('小組'), select('teamId', teamOptions))];
      if (!lead) fields.push(field(t('專案'), select('projectId', options(projects))));
      fields.push(field(t('生效日'), input('effectiveFrom', 'date', today)));
      const path = lead ? '/api/admin/team-leads' : '/api/admin/assignments';
      const allEntries = lead ? data.leads : data.memberships;
      const activeEntries = allEntries.filter(entry => entry.effective_from <= today && (!entry.effective_to || entry.effective_to > today));
      const activeHeaders = [lead ? t('目前組長') : t('目前成員'), t('小組'), ...(lead ? [] : [t('專案')]), t('生效日')];
      const activeRows = activeEntries.map(entry => [personLabel(entry.user_id), teams.get(entry.team_id) ?? '—', ...(lead ? [] : [projects.get(entry.project_id!) ?? '—']), entry.effective_from]);
      const historyHeaders = [lead ? t('組長') : t('人員'), t('小組'), ...(lead ? [] : [t('專案')]), t('生效日'), t('結束日（不含）')];
      const historyRows = allEntries.map(entry => [personLabel(entry.user_id), teams.get(entry.team_id) ?? '—', ...(lead ? [] : [projects.get(entry.project_id!) ?? '—']), entry.effective_from, entry.effective_to ?? '—']);
      const historyDetails = node('details');
      historyDetails.append(
        node('summary', localize(`歷史與排定紀錄（${historyRows.length} 筆）`, `History & scheduled (${historyRows.length})`)),
        table(historyHeaders, historyRows),
      );
      const help = node('p', lead
        ? t('僅在更換組長時才會自動結束前任任期；若指派同一人則維持原紀錄不重複切分。')
        : t('調動小組或專案時會自動結束舊指派；僅在異動時才會填入結束日。'), 'muted');
      return section(
        lead ? t('組長指派') : t('成員指派與調組'),
        help,
        form(fields, t('儲存指派'), feedback, mutation(path, 'POST', ({ userId, teamId, projectId, effectiveFrom }) => ({ userId: Number(userId), teamId: Number(teamId), effectiveFrom, ...(lead ? {} : { projectId: Number(projectId) }) }), t('指派已生效或排定。'))),
        table(activeHeaders, activeRows),
        historyDetails,
      );
    }
    const assignments = group('人員與組長指派', assignmentPanel(false), assignmentPanel(true));

    const week = input('weekStart', 'date', selectedCycleWeek);
    week.min = '1970-01-05';
    week.step = '7';
    const meetingStart = input('meetingStart', 'datetime-local');
    const meetingEnd = input('meetingEnd', 'datetime-local');
    const dueAt = input('dueAt', 'datetime-local');
    const actualEnd = input('actualEnd', 'datetime-local', '', false);
    const cycleFeedback = status();
    const cycleOverview = node('div');
    let cycleRevision = 0;
    let loadedWeek = '';
    async function loadCycle() {
      const current = ++cycleRevision;
      const value = week.value;
      if (!value || dayIndex(value) !== 1) throw new RequestError(t('請選擇回報週的週一。'), 400);
      selectedCycleWeek = value;
      const list = await api<WeeklyList>(`/api/weekly-reports?week=${value}`);
      if (current !== cycleRevision) return;
      const cycle = list.cycles.find(item => item.week_start === value);
      meetingStart.value = cycle ? localValue(cycle.meeting_start, zone).slice(0, 16) : '';
      meetingEnd.value = cycle ? localValue(cycle.meeting_end, zone).slice(0, 16) : '';
      dueAt.value = cycle ? localValue(cycle.due_at, zone).slice(0, 16) : '';
      actualEnd.value = cycle?.actual_end ? localValue(cycle.actual_end, zone).slice(0, 16) : '';
      loadedWeek = value;
      const reports = new Map(list.reports.map(report => [report.team_id, report]));
      cycleOverview.replaceChildren(table([t('小組'), t('週報繳交狀況'), t('最後更新')], list.teams.map(team => {
        const report = reports.get(team.id);
        return [team.name, report?.submitted_at ? t('已提交') : report ? t('草稿') : t('尚未提交'), stamp(report?.updated_at)];
      })));
      message(cycleFeedback, '');
    }
    const refreshCycle = button(t('讀取週次'), () => void run(refreshCycle, cycleFeedback, loadCycle, t('正在讀取週報時程…')));
    week.onchange = () => {
      message(cycleFeedback, t('正在讀取週報時程…'));
      void loadCycle().catch(error => message(cycleFeedback, errorText(error), true));
    };
    const cycle = group('週報時程與繳交', node('p', localize(`請以業務時區 ${zone} 輸入會議及交件時間。`, `Enter meeting and submission times in the business time zone (${zone}).`), 'muted'), form([field(t('回報週（週一）'), week), field(t('會議開始'), meetingStart), field(t('預定結束'), meetingEnd), field(t('交件截止'), dueAt), field(t('實際結束（選填）'), actualEnd)], t('儲存週報時程'), cycleFeedback, async values => {
      if (values.weekStart !== loadedWeek) throw new RequestError(t('請先讀取所選週次。'), 400);
      const result = { weekStart: values.weekStart, meetingStart: toInstant(String(values.meetingStart), zone), meetingEnd: toInstant(String(values.meetingEnd), zone), dueAt: toInstant(String(values.dueAt), zone), actualEnd: values.actualEnd ? toInstant(String(values.actualEnd), zone) : null };
      await api('/api/admin/weekly-cycles', 'PUT', result);
      await loadCycle();
      message(cycleFeedback, t('週報時程已更新。'));
    }), refreshCycle, cycleFeedback, cycleOverview);
    cycle.addEventListener('toggle', () => { if (cycle.open && !loadedWeek) refreshCycle.click(); });

    const settings = data.settings;
    const activePms = data.users.filter(user => user.is_active && user.is_pm);
    const pmNote = node('p', localize(
      `大主管彙整信會自動寄給所有啟用中的大 PM（${activePms.map(u => `${u.name} ${u.email}`).join('、') || '尚未設定'}），下方可額外指定收件信箱。`,
      `Escalation digests are sent to all active Senior PMs (${activePms.map(u => `${u.name} ${u.email}`).join(', ') || 'none configured'}). Add an optional extra recipient below.`,
    ), 'muted');
    const reminderSettings = form([
      field(t('開始追蹤日'), input('enabled_from', 'date', settings.enabled_from ?? '', false)),
      field(t('當日首催'), input('first_time', 'time', settings.first_time)),
      field(t('次一工作日二催'), input('second_time', 'time', settings.second_time)),
      field(t('次一工作日通知組長'), input('lead_time', 'time', settings.lead_time)),
      field(t('第三個工作日通知大主管'), input('escalation_time', 'time', settings.escalation_time)),
      field(t('額外大主管收件信箱（選填）'), input('escalation_email', 'email', settings.escalation_email ?? '', false)),
    ], t('儲存催繳設定'), feedback, mutation('/api/admin/notifications', 'PUT', values => values, t('催繳設定已更新。')));
    const reminderFeedback = status();
    const preview = node('div');
    const testDate = input('date', 'date', today);
    const recipient = input('recipient', 'email', '', false);
    const previewForm = form([field(t('排程日期'), testDate), field(t('測試收件信箱（寄送時必填）'), recipient)], t('預覽通知'), reminderFeedback, async ({ date }) => {
      const notices = await api<NoticePreview[]>('/api/trigger-remind', 'POST', { date });
      preview.replaceChildren(table([t('報表日期'), t('階段'), t('排定時間'), t('收件人'), t('郵件')], notices.map(notice => {
        const email = node('details');
        email.append(node('summary', notice.mail.subject), node('pre', notice.mail.text, 'document-text'));
        return [notice.reportDate, stages[notice.stage] ?? notice.stage, stamp(notice.dueAt), notice.recipient ?? t('缺少收件人'), email];
      }), t('所選排程日期沒有適用的通知。')));
      message(reminderFeedback, localize(`已預覽 ${notices.length} 筆通知。`, `Previewed ${notices.length} ${notices.length === 1 ? 'notification' : 'notifications'}.`));
    });
    const sendTest = button(t('寄送測試信'), () => {
      if (!testDate.reportValidity()) return;
      if (!recipient.value) { message(reminderFeedback, t('請輸入測試收件信箱。'), true); recipient.focus(); return; }
      if (!recipient.reportValidity() || !window.confirm(localize(`將測試信寄到 ${recipient.value}？`, `Send a test email to ${recipient.value}?`))) return;
      void run(sendTest, reminderFeedback, async () => {
        const email = recipient.value;
        await api('/api/trigger-remind', 'POST', { date: testDate.value, recipient: email });
        message(reminderFeedback, localize(`測試信已寄至 ${email}。`, `Test email sent to ${email}.`));
      }, t('正在寄送測試信…'));
    });
    previewForm.append(sendTest);
    const queue = table([t('報表日期'), t('階段'), t('收件人'), t('狀態'), t('處理結果')], data.notifications.map(item => [item.report_date ?? '—', stages[item.stage] ?? item.stage, item.recipient ?? '—', deliveries[item.status] ?? item.status, item.last_error ?? '—']), t('目前沒有待處理或異常寄送紀錄。'));
    const reminders = group('催繳與寄送紀錄', section(t('催繳時程'), node('p', localize(`通知時間使用 ${zone}。`, `Notifications use the ${zone} time zone.`), 'muted'), pmNote, reminderSettings), section(t('預覽與測試'), previewForm, reminderFeedback, preview), section(t('寄送追蹤'), queue));
    const jiraBaseUrl = input('baseUrl', 'url', '', false);
    jiraBaseUrl.placeholder = 'https://company.atlassian.net';
    const jiraSettingsFeedback = status();
    const jiraSettingsForm = form([field(t('全域 Jira Base URL'), jiraBaseUrl)], t('儲存 Jira 全域預設'), jiraSettingsFeedback, async ({ baseUrl }) => {
      const result = await api<{ baseUrl: string | null }>('/api/admin/jira', 'PUT', { baseUrl: String(baseUrl).trim() || null });
      jiraBaseUrl.value = result.baseUrl ?? '';
      message(jiraSettingsFeedback, t('Jira 全域預設已儲存。'));
    });
    const jiraSettingsGroup = group('Jira 全域設定', node('p', t('未設定個人網址的使用者會使用此預設；未設定時沿用環境設定。'), 'muted'), jiraSettingsForm, jiraSettingsFeedback);
    jiraSettingsGroup.addEventListener('toggle', () => {
      if (jiraSettingsGroup.open && !jiraBaseUrl.dataset.loaded) {
        jiraBaseUrl.dataset.loaded = 'yes';
        message(jiraSettingsFeedback, t('正在讀取…'));
        void api<{ baseUrl: string | null }>('/api/admin/jira').then(settings => {
          jiraBaseUrl.value = settings.baseUrl ?? '';
          message(jiraSettingsFeedback, '');
        }).catch(error => message(jiraSettingsFeedback, errorText(error), true));
      }
    });
    const year = input('year', 'number', today.slice(0, 4));
    Object.assign(year, { min: '2017', max: String(Number(today.slice(0, 4)) + 2), step: '1' });
    const calendar = group('辦公日曆', form([field(t('年份'), year)], t('匯入官方日曆'), feedback, mutation('/api/admin/calendar', 'POST', values => ({ year: Number(values.year) }), t('辦公日曆已匯入。'))),
      node('p', data.missingCalendarDates.length ? localize(`缺少日期：${data.missingCalendarDates.join('、')}`, `Missing dates ${data.missingCalendarDates.join(', ')}`) : t('目前追蹤範圍沒有缺少的日期。'), data.missingCalendarDates.length ? 'feedback error' : 'muted'),
      table([t('年份'), t('匯入時間')], data.calendar.map(item => [String(item.year), stamp(item.imported_at)])));
    panels.replaceChildren(rosterGroup, organization, assignments, cycle, reminders, jiraSettingsGroup, calendar);
  }
  reload.click();
}

const workspace = document.getElementById('workspace');
if (workspace && !bookmark) {
  const zone = workspace.dataset.zone || 'Asia/Taipei';
  const displayTime = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: workspace.dataset.displayZone || zone });
  const stamp: Stamp = value => value ? displayTime.format(new Date(value.includes('T') ? value : value.replace(' ', 'T') + 'Z')) : '—';
  const today = localValue(new Date().toISOString(), zone).slice(0, 10);
  const defaultWeek = shift(today, -((dayIndex(today) + 6) % 7) - 7);
  if ($('daily')) setupDaily(today, Number(workspace.dataset.user), stamp);
  if ($('weekly')) setupWeekly(defaultWeek, stamp);
  if ($('personal')) setupPersonal(today, zone, workspace.dataset.email ?? '')();
  if ($('api-tokens')) setupTokens(stamp);
  if ($('devices')) setupDevices(stamp);
  if ($('admin')) {
    setupAdmin(today, defaultWeek, zone, stamp);
    setupBranding();
  }

  window.addEventListener('beforeunload', event => {
    if (hasUnsavedDraft()) { event.preventDefault(); event.returnValue = true; }
  });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  const account = $<HTMLDetailsElement>('account-menu');
  document.addEventListener('click', event => {
    if (account.open && event.target instanceof Node && !account.contains(event.target)) account.open = false;
  });
  account.addEventListener('keydown', event => {
    if (account.open && event.key === 'Escape') {
      account.open = false;
      account.querySelector('summary')?.focus();
    }
  });
  bindForm($('logout'), $('account-feedback'), async () => {
    if (!mayDiscardDraft()) { message($('account-feedback'), ''); return; }
    await api('/api/auth/logout', 'POST');
    hasUnsavedDraft = () => false;
    location.replace('/');
  }, t('正在登出…'));
}
