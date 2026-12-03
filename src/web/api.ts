import { Hono } from 'hono';
import type { Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { appTimezone, type Env } from '../env';
import { AppError, integer, text } from '../db';
import { authenticate, createToken, endSession, listTokens, rateLimit, requestOtp, revokeToken, sessionAgeSeconds, sessionCookie, verifyOtp } from '../auth';
import { invalidateAuthUser } from '../cache';
import { getBranding, saveBranding } from '../branding';
import { addDays, businessDate, importCalendar, isDate, weekStart } from '../calendar';
import { applyIntents, getMatrix, listLeave, listReportRevisions, readRaw, saveLeave, saveReport, type Actor } from '../reports';
import { adminOverview, listUsers, requirePm, saveNotificationSettings, setAssignment, setOrg, setUser } from '../organization';
import { confirmInbound } from '../mail/inbound';
import { previewReminders, testReminder } from '../mail/reminders';
import { globalJiraSettings, jiraIssueKeys, jiraLookupMatrix, jiraSettings, jiraWorklogMatrix, removeJira, saveGlobalJiraUrl, saveJira, savePersonalJiraUrl, verifyJiraCredentials } from '../jira';
import { beginPasskeyAuthentication, beginPasskeyRegistration, finishPasskeyAuthentication, finishPasskeyRegistration, listPasskeys, passkeyChallengeAgeSeconds, removePasskey, renamePasskey } from '../passkeys';
import { generateWeekly, getWeekly, listWeekly, saveWeekly, updateCycle } from '../weekly';

type App = { Bindings: Env; Variables: { actor: Actor; channel: 'web' | 'api' } };
type Route = Context<App>;
export const api = new Hono<App>();

async function json(c: Route): Promise<Record<string, unknown>> {
  if (!c.req.header('Content-Type')?.toLowerCase().startsWith('application/json')) throw new AppError(415, '請使用 JSON 格式。');
  const raw = await c.req.text();
  if (raw.length > 180_000) throw new AppError(413, '送出的內容太長。');
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new AppError(400, 'JSON 格式錯誤。'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AppError(400, '請送出 JSON 物件。');
  return value as Record<string, unknown>;
}

function date(value: unknown): string {
  if (!isDate(value)) throw new AppError(400, '請輸入 YYYY-MM-DD 格式的日期。');
  return value;
}

function instant(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new AppError(400, '請輸入含時區的時間。');
  }
  return new Date(value).toISOString();
}

function webSession(c: Route): void {
  if (c.get('channel') !== 'web') throw new AppError(403, '請從網站登入操作。');
}

function sameOrigin(c: Route): void {
  const origin = c.req.header('Origin');
  if (origin && origin !== new URL(c.req.url).origin) throw new AppError(403, '僅允許由本站發出的操作。');
  if (c.req.header('Sec-Fetch-Site') === 'cross-site') throw new AppError(403, '僅允許由本站發出的操作。');
}

function idempotencyKey(c: Route, body: Record<string, unknown>): string | undefined {
  const key = c.req.header('Idempotency-Key') ?? body.requestId;
  return key === undefined ? undefined : text(key, '請求識別碼', 128);
}

function sessionOptions(c: Route) {
  return { httpOnly: true, secure: new URL(c.req.url).protocol === 'https:', path: '/', sameSite: 'Lax' } as const;
}

const signInChallenge = { name: 'passkey_sign_in', path: '/api/auth/passkeys' };
const deviceChallenge = { name: 'passkey_device', path: '/api/me/passkeys' };

function setChallengeCookie(c: Route, cookie: typeof signInChallenge, token: string) {
  setCookie(c, cookie.name, token, { ...sessionOptions(c), path: cookie.path, maxAge: passkeyChallengeAgeSeconds });
}

function takeChallengeCookie(c: Route, cookie: typeof signInChallenge) {
  const token = getCookie(c, cookie.name);
  deleteCookie(c, cookie.name, { ...sessionOptions(c), path: cookie.path });
  return token;
}

function signedIn(c: Route, token: string) {
  setCookie(c, sessionCookie, token, { ...sessionOptions(c), maxAge: sessionAgeSeconds });
  return c.json({ ok: true });
}

api.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) sameOrigin(c);
  await next();
});

api.post('/auth/otp/request', async c => {
  await requestOtp(c.env, (await json(c)).email, c.req.header('CF-Connecting-IP'));
  return c.json({ sent: true });
});
api.post('/auth/otp/verify', async c => {
  const input = await json(c);
  const token = await verifyOtp(c.env, input.email, input.code, c.req.header('CF-Connecting-IP'));
  return signedIn(c, token);
});
api.post('/auth/passkeys/options', async c => {
  const ip = c.req.header('CF-Connecting-IP');
  if (ip && !await rateLimit(c.env, `passkey-ip:${ip}`, 120, Date.now())) throw new AppError(429, '請稍後再驗證。');
  const result = await beginPasskeyAuthentication(c.env, new URL(c.req.url).origin);
  setChallengeCookie(c, signInChallenge, result.challengeToken);
  return c.json(result.options);
});
api.post('/auth/passkeys/verify', async c => {
  const { credential } = await json(c);
  const token = await finishPasskeyAuthentication(c.env, new URL(c.req.url).origin, takeChallengeCookie(c, signInChallenge), credential);
  return signedIn(c, token);
});
api.post('/auth/logout', async c => {
  await endSession(c.env, getCookie(c, sessionCookie));
  deleteCookie(c, sessionCookie, sessionOptions(c));
  return c.json({ ok: true });
});

api.use('*', async (c, next) => {
  const identity = await authenticate(c.env, c.req.header('Authorization'), getCookie(c, sessionCookie));
  if (!identity) throw new AppError(401, '請先登入。');
  c.set('actor', identity.actor);
  c.set('channel', identity.channel);
  await next();
});

api.get('/me', c => c.json({ ...c.get('actor'), appTimezone: appTimezone(c.env) }));
api.patch('/me', async c => {
  webSession(c);
  const value = (await json(c)).displayTimezone;
  const timezone = value === null || value === '' ? null : text(value, '時區', 100);
  if (timezone) {
    try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { throw new AppError(400, '找不到此時區。'); }
  }
  await c.env.DB.prepare('UPDATE users SET display_timezone = ? WHERE id = ?').bind(timezone, c.get('actor').id).run();
  invalidateAuthUser(c.env, c.get('actor').id);
  return c.json({ display_timezone: timezone });
});
api.get('/me/leave', async c => c.json(await listLeave(c.env, c.get('actor'))));
api.put('/me/leave/:date', async c => {
  const input = await json(c);
  let intervals: [number, number][] | undefined;
  if (input.intervals !== undefined) {
    if (!Array.isArray(input.intervals) || input.intervals.length > 48 || input.intervals.some(item => !Array.isArray(item) || item.length !== 2)) {
      throw new AppError(400, '請假時段格式錯誤。');
    }
    intervals = input.intervals.map(([start, end]) => [integer(start, '開始分鐘', 0), integer(end, '結束分鐘', 0)]);
  }
  return c.json(await saveLeave(c.env, c.get('actor'), {
    date: date(c.req.param('date')), minutes: input.minutes === undefined ? undefined : integer(input.minutes, '請假分鐘', 0),
    intervals, version: integer(input.version, '版本', 0), requestId: idempotencyKey(c, input),
  }, c.get('channel')));
});
api.post('/me/intents', async c => {
  const input = await json(c);
  return c.json(await applyIntents(c.env, c.get('actor'), {
    text: text(input.text, '操作內容', 32_000), requestId: text(input.requestId, '請求識別碼', 128),
  }, 'api'));
});
api.post('/me/inbound-confirmation', async c => {
  webSession(c);
  await confirmInbound(c.env, text((await json(c)).token, '確認代碼', 200), c.get('actor'));
  return c.json({ ok: true });
});
api.get('/me/passkeys', async c => {
  webSession(c);
  return c.json(await listPasskeys(c.env, c.get('actor')));
});
api.post('/me/passkeys/options', async c => {
  webSession(c);
  const result = await beginPasskeyRegistration(c.env, c.get('actor'), new URL(c.req.url).origin);
  setChallengeCookie(c, deviceChallenge, result.challengeToken);
  return c.json(result.options);
});
api.post('/me/passkeys/verify', async c => {
  webSession(c);
  const { credential, label } = await json(c);
  await finishPasskeyRegistration(c.env, c.get('actor'), new URL(c.req.url).origin, takeChallengeCookie(c, deviceChallenge), credential, label);
  return c.json({ ok: true }, 201);
});
api.patch('/me/passkeys/:id', async c => {
  webSession(c);
  await renamePasskey(c.env, c.get('actor'), integer(c.req.param('id'), '裝置'), (await json(c)).label);
  return c.json({ ok: true });
});
api.delete('/me/passkeys/:id', async c => {
  webSession(c);
  await removePasskey(c.env, c.get('actor'), integer(c.req.param('id'), '裝置'));
  return c.json({ ok: true });
});
api.get('/me/tokens', async c => {
  webSession(c);
  return c.json(await listTokens(c.env, c.get('actor')));
});
api.post('/me/tokens', async c => {
  webSession(c);
  return c.json({ token: await createToken(c.env, c.get('actor'), (await json(c)).label) }, 201);
});
api.delete('/me/tokens/:id', async c => {
  webSession(c);
  await revokeToken(c.env, c.get('actor'), integer(c.req.param('id'), 'Token'));
  return c.json({ ok: true });
});
api.get('/me/jira', async c => {
  webSession(c);
  return c.json(await jiraSettings(c.env, c.get('actor').id));
});
api.put('/me/jira', async c => {
  webSession(c);
  const input = await json(c);
  if (Object.hasOwn(input, 'baseUrl')) await savePersonalJiraUrl(c.env, c.get('actor').id, input.baseUrl);
  const settings = await jiraSettings(c.env, c.get('actor').id);
  await saveJira(c.env, c.get('actor').id, text(input.email, 'Jira 帳號', 254), text(input.token, 'Jira API Token', 4096), settings.effectiveUrl);
  const verification = await verifyJiraCredentials(c.env, c.get('actor').id);
  return c.json({ ok: true, verification });
});
api.post('/me/jira/test', async c => {
  webSession(c);
  return c.json(await verifyJiraCredentials(c.env, c.get('actor').id));
});
api.put('/me/jira/url', async c => {
  webSession(c);
  await savePersonalJiraUrl(c.env, c.get('actor').id, (await json(c)).baseUrl);
  return c.json(await jiraSettings(c.env, c.get('actor').id));
});
api.delete('/me/jira', async c => {
  webSession(c);
  await removeJira(c.env, c.get('actor').id);
  return c.json({ ok: true });
});

api.get('/users', async c => c.json(await listUsers(c.env)));
api.post('/users', async c => {
  webSession(c);
  return c.json(await setUser(c.env, c.get('actor'), await json(c)), 201);
});
api.put('/users/:id', async c => {
  webSession(c);
  return c.json(await setUser(c.env, c.get('actor'), await json(c), integer(c.req.param('id'), '人員')));
});
api.get('/reports', async c => {
  const end = date(c.req.query('end') || businessDate(appTimezone(c.env)));
  const start = date(c.req.query('start') || weekStart(end));
  const project = c.req.query('project');
  const team = c.req.query('team');
  const jiraView = c.req.query('jiraView') === 'worklog' ? 'worklog' : 'issue';
  if (start > end || end > addDays(start, 92)) throw new AppError(400, '日期範圍最多可包含 93 天。');
  const matrix = await getMatrix(
    c.env,
    c.get('actor'),
    start,
    end,
    project ? integer(project, '專案') : undefined,
    team ? integer(team, '組別') : undefined,
  );
  if (jiraView === 'worklog') {
    const wl = await jiraWorklogMatrix(c.env, c.get('actor').id, start, end, matrix.rows, appTimezone(c.env));
    return c.json({ ...matrix, jira: {}, worklogs: wl.byUserDate, jiraState: wl.state, jiraDetail: wl.detail, jiraView: 'worklog' });
  }
  const keys = [...new Set(matrix.rows.flatMap(row => Object.values(row.cells)
    .flatMap(cell => cell.report ? jiraIssueKeys(cell.report.summary_content) : [])))];
  const jiraResult = await jiraLookupMatrix(c.env, c.get('actor').id, keys);
  return c.json({ ...matrix, jira: jiraResult.issues, worklogs: {}, jiraState: jiraResult.state, jiraDetail: jiraResult.detail, jiraView: 'issue' });
});
api.get('/reports/:id/raw', async c => {
  return c.json(await readRaw(c.env, c.get('actor'), integer(c.req.param('id'), '日報')));
});
api.get('/reports/:id/revisions', async c => {
  c.header('Cache-Control', 'no-store');
  return c.json(await listReportRevisions(c.env, c.get('actor'), integer(c.req.param('id'), '日報')));
});
api.put('/reports', async c => {
  const actor = c.get('actor');
  const input = await json(c);
  const userId = integer(input.userId ?? actor.id, '人員');
  if (c.get('channel') === 'api' && userId !== actor.id) throw new AppError(403, '個人 Token 只能寫入本人的日報。');
  const channel = userId === actor.id ? c.get('channel') : 'manual';
  return c.json(await saveReport(c.env, actor, {
    userId, date: date(input.date), summary: text(input.summary, '日報摘要', 32_000), version: integer(input.version, '版本', 0),
    requestId: idempotencyKey(c, input),
  }, channel));
});

api.get('/weekly-reports', async c => {
  const week = c.req.query('week');
  return c.json(await listWeekly(c.env, c.get('actor'), week ? date(week) : undefined));
});
api.get('/weekly-reports/:id', async c => c.json(await getWeekly(c.env, c.get('actor'), integer(c.req.param('id'), '週報'))));
api.post('/weekly-summary', async c => {
  webSession(c);
  const input = await json(c);
  const start = date(input.weekStart ?? input.start);
  if (input.end !== undefined && date(input.end) !== addDays(start, 6)) throw new AppError(400, '日期區間必須是同一週的週一到週日。');
  return c.json(await generateWeekly(c.env, c.get('actor'), { teamId: integer(input.teamId, '小組'), weekStart: start }));
});
async function editWeekly(c: Route, submit: boolean) {
  webSession(c);
  const input = await json(c);
  return c.json(await saveWeekly(c.env, c.get('actor'), integer(c.req.param('id'), '週報'), {
    content: text(input.content, '週報內容', 100_000, !submit), version: integer(input.version, '版本', 1),
  }, submit));
}
api.put('/weekly-reports/:id', c => editWeekly(c, false));
api.post('/weekly-reports/:id/submit', c => editWeekly(c, true));

function pmSession(c: Route): void {
  webSession(c);
  requirePm(c.get('actor'));
}
api.get('/admin', async c => {
  pmSession(c);
  return c.json(await adminOverview(c.env, c.get('actor')));
});
api.use('/admin/*', async (c, next) => {
  pmSession(c);
  await next();
});
api.get('/admin/jira', async c => c.json(await globalJiraSettings(c.env)));
api.put('/admin/jira', async c => c.json(await saveGlobalJiraUrl(c.env, (await json(c)).baseUrl)));
api.get('/admin/branding', async c => c.json(await getBranding(c.env)));
api.put('/admin/branding', async c => c.json(await saveBranding(c.env, await json(c))));
api.post('/admin/org-units', async c => c.json(await setOrg(c.env, c.get('actor'), 'unit', await json(c)), 201));
api.post('/admin/teams', async c => c.json(await setOrg(c.env, c.get('actor'), 'team', await json(c)), 201));
api.post('/admin/projects', async c => c.json(await setOrg(c.env, c.get('actor'), 'project', await json(c)), 201));
api.put('/admin/projects/:id', async c => c.json(await setOrg(c.env, c.get('actor'), 'project', await json(c), integer(c.req.param('id'), '專案'))));
api.post('/admin/assignments', async c => c.json(await setAssignment(c.env, c.get('actor'), await json(c), false), 201));
api.post('/admin/team-leads', async c => c.json(await setAssignment(c.env, c.get('actor'), await json(c), true), 201));
api.put('/admin/weekly-cycles', async c => {
  const input = await json(c);
  return c.json(await updateCycle(c.env, c.get('actor'), {
    weekStart: date(input.weekStart), meetingStart: instant(input.meetingStart), meetingEnd: instant(input.meetingEnd), dueAt: instant(input.dueAt),
    actualEnd: input.actualEnd === undefined ? undefined : input.actualEnd === null || input.actualEnd === '' ? null : instant(input.actualEnd),
  }));
});
api.put('/admin/notifications', async c => c.json(await saveNotificationSettings(c.env, c.get('actor'), await json(c))));
api.post('/admin/calendar', async c => {
  const year = integer((await json(c)).year, '日期年份', 2017);
  if (year > Number(businessDate(appTimezone(c.env)).slice(0, 4)) + 2) throw new AppError(400, '所選年份超出可匯入範圍。');
  await importCalendar(c.env, year);
  return c.json({ ok: true });
});
api.post('/trigger-remind', async c => {
  pmSession(c);
  const input = await json(c);
  const day = date(input.date ?? businessDate(appTimezone(c.env)));
  if (input.recipient) {
    await testReminder(c.env, day, text(input.recipient, '測試收件人', 254));
    return c.json({ ok: true });
  }
  return c.json(await previewReminders(c.env, day));
});
