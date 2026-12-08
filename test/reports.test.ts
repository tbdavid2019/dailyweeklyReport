import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { addDays, businessDate, importCalendar, isDate, localInstant, weekStart } from '../src/calendar';
import type { Env } from '../src/env';
import { setOrg, setUser } from '../src/organization';
import { applyIntents, getMatrix, listLeave, listReportRevisions, readRaw, saveLeave, saveReport, type Actor } from '../src/reports';

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');

function fixtures(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(schema);
  // Exercise real SQLite statements and rollback while exposing the D1 methods the service uses.
  const prepare = (sql: string, args: SQLInputValue[] = []) => {
    const query = () => db.prepare(sql).all(...args);
    return {
      bind: (...values: SQLInputValue[]) => prepare(sql, values),
      first: async () => db.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: query() }),
      query,
    };
  };
  const env = {
    DB: {
      prepare,
      async batch(statements: { query: () => Record<string, unknown>[] }[]) {
        db.exec('BEGIN');
        try {
          const results = statements.map(statement => ({ results: statement.query() }));
          db.exec('COMMIT');
          return results;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
    } as unknown as D1Database,
    APP_TIMEZONE: 'Asia/Taipei',
    LLM_BASE_URL: 'https://model.example/v1',
    LLM_MODEL: 'primary',
    LLM_API_KEY: 'test',
  } as Env;
  const actor = (id: number, name: string, is_pm = 0): Actor => {
    const person = { id, name, email: `${name}@example.com`, role: 'Engineering', is_pm, display_timezone: 'America/New_York' };
    db.prepare('INSERT INTO users(id, name, email, role, is_pm, display_timezone) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, name, person.email, person.role, is_pm, person.display_timezone);
    return person;
  };
  const employee = actor(1, 'employee');
  const lead = actor(2, 'lead');
  const pm = actor(3, 'pm', 1);
  const coworker = actor(4, 'coworker');
  return { db, env, employee, lead, pm, coworker };
}

function setClock(t: TestContext, instant: string) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(instant) });
}

function org(db: DatabaseSync, transfer = '2026-12-01') {
  db.exec(`INSERT INTO org_units(id, name) VALUES (1, 'Engineering');
    INSERT INTO teams(id, unit_id, name) VALUES (1, 1, 'A'), (2, 1, 'B');
    INSERT INTO projects(id, name) VALUES (1, 'Alpha'), (2, 'Beta');
    INSERT INTO team_leads(team_id, user_id, effective_from, changed_by) VALUES (1, 2, '2026-01-01', 3);`);
  db.prepare(`INSERT INTO team_memberships(user_id, team_id, project_id, effective_from, effective_to, changed_by)
    VALUES (1, 1, 1, '2026-01-01', ?, 3), (1, 2, 2, ?, NULL, 3)`).run(transfer, transfer);
}

function calendarDays(db: DatabaseSync, days: [string, number][]) {
  db.exec("INSERT INTO calendar_imports(id, year, source, checksum) VALUES (1, 2026, 'example', 'example')");
  const insert = db.prepare('INSERT INTO calendar_days(date, is_workday, import_id) VALUES (?, ?, 1)');
  for (const [date, workday] of days) insert.run(date, workday);
}

function model(t: TestContext, intents: unknown[]) {
  return t.mock.method(globalThis, 'fetch', async (_url: URL, init?: RequestInit) => {
    const input = JSON.parse(String(init?.body));
    assert.doesNotMatch(input.messages[1].content, /INTERNAL-QUOTE/);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ intents }) } }] });
  });
}

test('calendar dates use civil time across UTC boundaries and DST changes', () => {
  assert.equal(businessDate('Asia/Taipei', new Date('2026-12-01T16:00:00Z')), '2026-12-02');
  assert.equal(businessDate('America/New_York', new Date('2026-12-01T16:00:00Z')), '2026-12-01');
  assert.equal(localInstant('2026-11-01', '01:30', 'America/New_York').toISOString(), '2026-11-01T05:30:00.000Z');
  assert.equal(localInstant('2026-03-08', '02:30:00.250', 'America/New_York').toISOString(), '2026-03-08T07:30:00.250Z');
  assert.equal(addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(isDate('2026-02-29'), false);
  assert.equal(weekStart('2026-01-01'), '2025-12-29');
});
test('concurrent PM demotions cannot remove the final active PM', async t => {
  const { db, env, pm } = fixtures(t);
  const other = { id: 5, name: 'otherpm', email: 'otherpm@example.com', role: 'Engineering', is_pm: 1, display_timezone: null } satisfies Actor;
  db.prepare('INSERT INTO users(id, name, email, role, is_pm) VALUES (?, ?, ?, ?, 1)')
    .run(other.id, other.name, other.email, other.role);
  const updates = await Promise.allSettled([
    setUser(env, pm, { name: other.name, email: other.email, role: other.role, isActive: false, isPm: true }, other.id),
    setUser(env, other, { name: pm.name, email: pm.email, role: pm.role, isActive: false, isPm: true }, pm.id),
  ]);
  assert.equal(updates.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(db.prepare('SELECT count(*) AS count FROM users WHERE is_active = 1 AND is_pm = 1').get()?.count, 1);
});
test('project escalation email is preserved when omitted and cleared only explicitly', async t => {
  const { db, env, pm } = fixtures(t);
  db.prepare("INSERT INTO projects(id, name, escalation_email) VALUES (1, 'Alpha', 'lead@example.com')").run();
  const preserved = await setOrg(env, pm, 'project', { name: 'Alpha renamed' }, 1) as { escalation_email: string };
  assert.equal(preserved.escalation_email, 'lead@example.com');
  const cleared = await setOrg(env, pm, 'project', { name: 'Alpha renamed', escalationEmail: null }, 1) as { escalation_email: string | null };
  assert.equal(cleared.escalation_email, null);
});

test('reassigning the same active team lead does not split the assignment interval', async t => {
  const { db, env, employee, lead, pm } = fixtures(t);
  org(db);
  const { setAssignment } = await import('../src/organization');
  const unchanged = await setAssignment(env, pm, { userId: lead.id, teamId: 1, effectiveFrom: '2026-12-02' }, true) as { id: number; unchanged?: boolean };
  assert.equal(unchanged.unchanged, true);
  assert.equal(db.prepare('SELECT count(*) AS c FROM team_leads WHERE team_id = 1').get()?.c, 1);
  await setAssignment(env, pm, { userId: employee.id, teamId: 1, effectiveFrom: '2026-12-03' }, true);
  assert.equal(db.prepare('SELECT count(*) AS c FROM team_leads WHERE team_id = 1').get()?.c, 2);
});



function officialCsv(calendarYear: number, revised = false): string {
  const lines = ['\uFEFF西元日期,星期,是否放假,備註'];
  for (let date = `${calendarYear}-01-01`; date.startsWith(`${calendarYear}-`); date = addDays(date, 1)) {
    const weekday = new Date(`${date}T00:00Z`).getUTCDay();
    const makeup = date === '2025-02-08';
    const holiday = date.endsWith('-01-01') || weekday === 0 || weekday === 6 || (revised && date.endsWith('-09-29'));
    const note = makeup ? '補行上班' : (revised && date.endsWith('-09-29') ? '"教師節補假,\n第 ""2"" 版"' : '');
    lines.push(`${date.replaceAll('-', '')},${'日一二三四五六'[weekday]},${holiday && !makeup ? 2 : 0},${note}`);
  }
  return lines.join('\r\n');
}

test('official discovery selects the corrected workday CSV and validates before replacing', async t => {
  const { db, env } = fixtures(t);
  const metadata = 'https://data.gov.tw/api/v2/rest/dataset/14718';
  const prefix = 'https://www.dgpa.gov.tw/FileConversion?filename=';
  const original = `${prefix}original.csv`;
  const corrected = `${prefix}corrected.csv`;
  let revisionAvailable = false;
  let csv = officialCsv(2025);
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === metadata) {
      const entry = (resourceDescription: string, resourceDownloadUrl: string) => ({
        resourceFormat: 'CSV', resourceCharacterEncoding: 'UTF-8', resourceDescription, resourceDownloadUrl,
      });
      return Response.json({ success: true, result: { distribution: [
        entry('114年中華民國政府行政機關辦公日曆表_Google行事曆專用(修正版)', `${prefix}google.csv`),
        entry('114年中華民國政府行政機關辦公日曆表', original),
        ...(revisionAvailable ? [entry('114年中華民國政府行政機關辦公日曆表(1141020更新)', corrected)] : []),
      ] } });
    }
    assert.equal(url, revisionAvailable ? corrected : original);
    return new Response(csv);
  });
  await importCalendar(env, 2025);
  const day = (date: string) => db.prepare('SELECT is_workday, note FROM calendar_days WHERE date = ?').get(date);
  assert.equal(day('2025-02-08')?.is_workday, 1);
  assert.equal(day('2025-09-29')?.is_workday, 1);
  revisionAvailable = true;
  csv = officialCsv(2025, true).replace(/^20250208,.*\r\n/m, '');
  await assert.rejects(importCalendar(env, 2025), { code: 'calendar_invalid' });
  assert.equal(day('2025-02-08')?.is_workday, 1);
  assert.equal(day('2025-09-29')?.is_workday, 1);
  assert.equal(db.prepare('SELECT count(*) AS count FROM calendar_imports').get()?.count, 1);
  csv = officialCsv(2025, true);
  await importCalendar(env, 2025);
  await importCalendar(env, 2025);
  assert.equal(day('2025-09-29')?.is_workday, 0);
  assert.equal(day('2025-09-29')?.note, '教師節補假,\n第 "2" 版');
  assert.equal(db.prepare('SELECT count(*) AS count FROM calendar_imports').get()?.count, 2);
  assert.equal(db.prepare('SELECT count(*) AS count FROM calendar_days').get()?.count, 365);
  assert.equal(db.prepare('SELECT count(DISTINCT import_id) AS count FROM calendar_days').get()?.count, 1);
  assert.equal(fetch.mock.calls[0].arguments[0], metadata);
});

test('a slower concurrent calendar import cannot revert a newer fully validated year', async t => {
  const { db, env } = fixtures(t);
  setClock(t, '2026-12-02T00:00:00Z');
  let release!: (response: Response) => void;
  const pendingDownload = new Promise<Response>(resolve => { release = resolve; });
  t.mock.method(globalThis, 'fetch', async (url: string) => url.includes('/old/') ? pendingDownload : new Response(officialCsv(2025, true)));
  const old = importCalendar({ ...env, CALENDAR_CSV_URL: 'https://www.dgpa.gov.tw/old/{year}.csv' }, 2025);
  t.mock.timers.tick(1000);
  await importCalendar({ ...env, CALENDAR_CSV_URL: 'https://www.dgpa.gov.tw/revised/{year}.csv' }, 2025);
  release(new Response(officialCsv(2025)));
  await old;
  assert.equal(db.prepare("SELECT is_workday FROM calendar_days WHERE date = '2025-09-29'").get()?.is_workday, 0);
});

test('all report channels and past leave use the same Taipei midnight boundary', async t => {
  const { env, employee, pm } = fixtures(t);
  const date = '2026-11-23';
  const last = '2026-11-30T15:59:59.999Z';
  const next = '2026-11-30T16:00:00.000Z';
  const draft = { userId: employee.id, date, summary: 'Fix BUG-77', version: 0, receivedAt: last };
  let version = 0;
  for (const channel of ['web', 'api', 'email', 'manual'] as const) {
    const submitter = channel === 'manual' ? pm : employee;
    const saved = await saveReport(env, submitter, { ...draft, version }, channel);
    assert.equal(saved.version, ++version);
    await assert.rejects(saveReport(env, submitter, { ...draft, version, receivedAt: next }, channel), { code: 'write_window_closed' });
  }
  const leave = { date, minutes: 180, version: 0, receivedAt: last };
  await saveLeave(env, employee, leave, 'web');
  await assert.rejects(saveLeave(env, employee, { ...leave, version: 1, receivedAt: next }, 'api'), { code: 'write_window_closed' });
  assert.equal((await saveLeave(env, employee, { ...leave, date: '2026-12-11', receivedAt: next }, 'api')).minutes, 180);
  await assert.rejects(saveReport(env, employee, { ...draft, date: '2026-12-11', receivedAt: next }, 'api'), { code: 'future_report' });
});

test('concurrent duplicate IDs replay the original, while different edits with the same version conflict', async t => {
  const { db, env, employee } = fixtures(t);
  const input = { userId: employee.id, date: '2026-11-30', summary: 'BUG-7', version: 0, requestId: 'same', receivedAt: '2026-11-30T04:00:00Z' };
  const [first, duplicate] = await Promise.all([saveReport(env, employee, input, 'api'), saveReport(env, employee, input, 'api')]);
  assert.deepEqual(duplicate, first);
  assert.equal(first.version, 1);
  await assert.rejects(saveReport(env, employee, { ...input, summary: 'BUG-8' }, 'api'), { code: 'idempotency_conflict' });
  await assert.rejects(saveReport(env, employee, { ...input, date: '2026-11-29', version: 1, requestId: 'missing' }, 'api'), { code: 'version_conflict' });
  const edits = await Promise.allSettled(['BUG-8', 'BUG-9'].map(summary => saveReport(env, employee,
    { ...input, summary, version: 1, requestId: summary }, 'api')));
  assert.equal(edits.filter(edit => edit.status === 'fulfilled').length, 1);
  const conflict = edits.find(edit => edit.status === 'rejected');
  assert.equal(conflict?.reason.code, 'version_conflict');
  assert.equal(db.prepare('SELECT count(*) AS count, max(version) AS version FROM reports').get()?.version, 2);
  assert.equal(db.prepare('SELECT count(*) AS count FROM reports').get()?.count, 1);
  assert.deepEqual(await saveReport(env, employee, { ...input, receivedAt: '2026-12-20T04:00:00Z' }, 'api'), first);

  const leave = { date: input.date, minutes: 90, version: 0, requestId: 'leave', receivedAt: input.receivedAt };
  const [registered, repeated] = await Promise.all([saveLeave(env, employee, leave, 'api'), saveLeave(env, employee, leave, 'api')]);
  assert.deepEqual(registered, repeated);
  assert.equal(registered.version, 1);
  await assert.rejects(saveLeave(env, employee, { ...leave, requestId: input.requestId }, 'api'), { code: 'idempotency_conflict' });
});

test('matrix scopes each date by historical project and keeps raw mail restricted', async t => {
  const { db, env, employee, lead, pm, coworker } = fixtures(t);
  setClock(t, '2026-12-02T08:00:00Z');
  org(db);
  calendarDays(db, [['2026-11-28', 1], ['2026-11-29', 0], ['2026-11-30', 1], ['2026-12-01', 1], ['2026-12-02', 1]]);
  const draft = { userId: employee.id, date: '2026-11-30', version: 0, summary: 'ABC-12\n修復登入', raw: '這是原始回信\n> INTERNAL-QUOTE' };
  const first = await saveReport(env, employee, draft, 'email');
  assert.equal((await readRaw(env, employee, first.id)).raw_content, draft.raw);
  assert.equal((await readRaw(env, pm, first.id)).raw_content, draft.raw);
  await assert.rejects(readRaw(env, lead, first.id), { status: 403 });
  await assert.rejects(readRaw(env, coworker, first.id), { status: 403 });
  const manual = { userId: draft.userId, date: draft.date, version: first.version, summary: 'ABC-12\n組長補充' };
  await assert.rejects(saveReport(env, lead, manual, 'api'), { status: 403 });
  assert.equal((await saveReport(env, lead, manual, 'manual')).version, 2);
  assert.equal((await readRaw(env, employee, first.id)).raw_content, draft.raw);
  await assert.rejects(saveReport(env, lead, { ...manual, date: '2026-12-01', version: 0 }, 'manual'), { status: 403 });
  await saveReport(env, employee, { ...manual, date: '2026-12-01', version: 0 }, 'web');

  const matrix = await getMatrix(env, coworker, '2026-11-28', '2026-12-02');
  const row = matrix.rows.find(item => item.id === employee.id)!;
  assert.equal(row.project, 'Alpha / Beta');
  assert.deepEqual(matrix.dates, ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02']);
  assert.deepEqual(matrix.dates.map(date => row.cells[date].status), ['missing', 'off', 'submitted', 'submitted', 'not-due']);
  assert.deepEqual(row.cells['2026-11-30'].report, { id: first.id, summary_content: manual.summary, version: 2 });
  assert.equal(row.cells['2026-11-30'].canReadRaw, false);
  assert.equal(JSON.stringify(matrix).includes(draft.raw), false);

  db.exec('UPDATE users SET is_active = 0 WHERE id = 1');
  const alpha = (await getMatrix(env, pm, '2026-11-30', '2026-12-01', 1)).rows.find(item => item.id === employee.id)!;
  assert.equal(alpha.cells['2026-11-30'].status, 'submitted');
  assert.equal(alpha.cells['2026-11-30'].canReadRaw, true);
  assert.equal(alpha.cells['2026-11-30'].canEdit, false);
  assert.equal(alpha.cells['2026-12-01'].report, undefined);
  await assert.rejects(saveReport(env, pm, { ...manual, version: 2 }, 'manual'), { status: 403 });
});

test('calendar headers distinguish holidays, makeup days and missing dates even with no assigned people', async t => {
  const { db, env, employee, pm } = fixtures(t);
  setClock(t, '2026-12-02T12:00:00Z');
  org(db);
  calendarDays(db, [['2026-11-28', 1], ['2026-11-29', 0], ['2026-12-01', 1]]);
  db.prepare("UPDATE calendar_days SET note = '補行上班' WHERE date = '2026-11-28'").run();
  const matrix = await getMatrix(env, pm, '2026-11-28', '2026-12-01');
  assert.deepEqual(matrix.calendar.map(day => [day.date, day.workday, day.note]), [
    ['2026-11-28', true, '補行上班'], ['2026-11-29', false, ''], ['2026-11-30', null, ''], ['2026-12-01', true, ''],
  ]);
  const member = matrix.rows.find(row => row.id === employee.id)!;
  assert.equal(member.cells['2026-11-30'].status, 'calendar-unknown');
  assert.equal(member.cells['2026-11-28'].canEdit, true);
  const unassigned = matrix.rows.find(row => row.id === pm.id)!;
  assert.deepEqual(unassigned.cells['2026-12-01'], { status: 'not-required', canEdit: false, canReadRaw: false });
  assert.equal(unassigned.cells['2026-11-29'].status, 'off');
  const empty = await getMatrix(env, pm, '2026-11-28', '2026-12-01', 999);
  assert.deepEqual(empty.rows, []);
  assert.deepEqual(empty.calendar, matrix.calendar);
  const teamFiltered = await getMatrix(env, pm, '2026-11-28', '2026-12-01', undefined, 1);
  assert.ok(teamFiltered.rows.some(item => item.id === employee.id));
  assert.ok(matrix.teams.length > 0);
  assert.equal((await getMatrix(env, pm, '2026-11-28', '2026-12-01', undefined, 999)).rows.length, 0);
});

test('each report cell retains its own Markdown versions across edits, retries and legacy reports', async t => {
  const { db, env, employee, pm, coworker } = fixtures(t);
  setClock(t, '2026-12-02T09:00:00Z');
  const first = await saveReport(env, employee, { date: '2026-12-01', userId: employee.id, version: 0,
    summary: '## Completed\n- APP-123', raw: 'private reply' }, 'email');
  const second = await saveReport(env, employee, { date: '2026-12-02', userId: employee.id, version: 0, summary: 'Other day' }, 'web');
  const colleague = await saveReport(env, coworker, { date: '2026-12-01', userId: coworker.id, version: 0, summary: 'Other employee' }, 'web');
  const update = { date: first.report_date, userId: employee.id, version: first.version, summary: '**Verified** APP-123', requestId: 'edit' };
  const changed = await saveReport(env, pm, update, 'manual');
  assert.equal(changed.version, 2);
  assert.deepEqual(await saveReport(env, pm, update, 'manual'), changed);
  await assert.rejects(saveReport(env, pm, { ...update, requestId: 'stale' }, 'manual'), { code: 'version_conflict' });
  await saveReport(env, employee, { ...update, version: changed.version, summary: 'Third version' }, 'api');
  const revisions = await listReportRevisions(env, employee, first.id);
  assert.deepEqual(revisions.map(item => [item.version, item.editor, item.summary_content]), [
    [3, 'employee', 'Third version'], [2, 'pm', '**Verified** APP-123'], [1, 'employee', '## Completed\n- APP-123'],
  ]);
  assert.equal(JSON.stringify(revisions).includes('private reply'), false);
  assert.deepEqual(await listReportRevisions(env, pm, first.id), revisions);
  await assert.rejects(listReportRevisions(env, coworker, first.id), { status: 404 });
  for (const report of [second, colleague]) assert.deepEqual((await listReportRevisions(env, pm, report.id)).map(item => item.version), [1]);

  const legacy = db.prepare(`INSERT INTO reports(user_id, report_date, source, summary_content, version, updated_by, submitted_at, updated_at)
    VALUES (?, '2026-11-30', 'web', 'Existing content', 7, ?, '2026-11-30T00:00:00Z', '2026-12-01T00:00:00Z') RETURNING id`)
    .get(employee.id, employee.id)!;
  await saveReport(env, employee, { date: '2026-11-30', userId: employee.id, version: 7, summary: 'New content' }, 'web');
  assert.deepEqual((await listReportRevisions(env, employee, Number(legacy.id))).map(item => item.version), [8, 7]);
});

test('overlapping leave intervals count once, and full leave exempts an active workday', async t => {
  const { db, env, employee } = fixtures(t);
  setClock(t, '2026-12-02T12:00:00Z');
  org(db);
  calendarDays(db, [['2026-12-02', 1]]);
  const date = '2026-12-02';
  const overlapping: [number, number][] = [[540, 780], [660, 900]];
  const first = await saveLeave(env, employee, { date, version: 0, intervals: overlapping }, 'web');
  assert.equal(first.minutes, 360);
  assert.equal(first.intervals_json, '[[540,900]]');
  const status = async () => (await getMatrix(env, employee, date, date)).rows.find(row => row.id === employee.id)?.cells[date].status;
  assert.equal(await status(), 'missing');
  await assert.rejects(saveLeave(env, employee, { date, version: 1, intervals: overlapping, minutes: 480 }, 'web'), { code: 'invalid_leave' });
  await saveLeave(env, employee, { date, version: 1, intervals: [...overlapping, [900, 1020]] }, 'web');
  assert.equal(await status(), 'exempt');
});

test('one mail copies the previous official workday, strips quoted context and schedules relative leave', async t => {
  const { db, env, employee } = fixtures(t);
  setClock(t, '2026-11-30T10:00:00Z');
  calendarDays(db, [['2026-11-28', 1], ['2026-11-29', 0], ['2026-11-30', 1]]);
  await saveReport(env, employee, { userId: employee.id, date: '2026-11-28', version: 0, summary: '[Auth] PROJ-42', receivedAt: '2026-11-28T11:00:00Z' }, 'web');
  const fetch = model(t, [
    { kind: 'report', dateText: null, summary: '修了登入問題', usePrevious: true },
    { kind: 'leave', dateText: '下週五', minutes: 480, mode: 'total' },
  ]);
  const input = { requestId: 'message-one', replyDate: '2026-11-30', referenceVersion: 0, receivedAt: '2026-11-30T09:00:00Z',
    text: '同昨天，另外修了登入問題，下週五請假 8 小時\n\n-- \n簽名\n> INTERNAL-QUOTE' };
  const result = await applyIntents(env, employee, input, 'email');
  assert.deepEqual(result.map(({ kind, date, status }) => [kind, date, status]), [
    ['report', '2026-11-30', 'saved'], ['leave', '2026-12-11', 'saved'],
  ]);
  const report = db.prepare("SELECT id, summary_content FROM reports WHERE report_date = '2026-11-30'").get()!;
  assert.equal(report.summary_content, '[Auth] PROJ-42\n修了登入問題');
  assert.equal((await readRaw(env, employee, Number(report.id))).raw_content, input.text);
  assert.equal((await listLeave(env, employee))[0].minutes, 480);
  assert.deepEqual(await applyIntents(env, employee, input, 'email'), result);
  assert.equal(fetch.mock.callCount(), 1);
});

test('reply disagreement clarifies the report while independently saving quantified additional leave', async t => {
  const { db, env, employee } = fixtures(t);
  setClock(t, '2026-12-02T09:00:00Z');
  const date = '2026-12-03';
  await saveLeave(env, employee, { date, version: 0, minutes: 180, receivedAt: '2026-12-02T07:00:00Z' }, 'web');
  model(t, [
    { kind: 'report', dateText: '12月1日', summary: '排除 PROJ-9', usePrevious: false },
    { kind: 'leave', dateText: '明天', minutes: 300, mode: 'add' },
  ]);
  const result = await applyIntents(env, employee, { requestId: 'disagreement', replyDate: '2026-12-02',
    receivedAt: '2026-12-02T08:00:00Z', text: '12月1日日報：排除 PROJ-9。明天再請 5 小時。' }, 'email');
  assert.deepEqual(result.map(({ kind, date, status }) => [kind, date, status]), [
    ['report', '2026-12-01', 'clarification'], ['leave', '2026-12-03', 'saved'],
  ]);
  assert.equal(db.prepare('SELECT count(*) AS count FROM reports').get()?.count, 0);
  assert.equal((await listLeave(env, employee))[0].minutes, 480);
});

test('a delayed intent cannot overwrite edits made after receipt or submit after its deadline', async t => {
  const { db, env, employee } = fixtures(t);
  setClock(t, '2026-12-02T10:00:00Z');
  const saved = await saveReport(env, employee, { userId: employee.id, date: '2026-11-30', summary: '後來修正', version: 0 }, 'web');
  model(t, [
    { kind: 'report', dateText: '11月30日', summary: '舊內容', usePrevious: false },
    { kind: 'leave', dateText: '11月24日', minutes: 300, mode: 'total' },
  ]);
  const result = await applyIntents(env, employee, { requestId: 'delayed', receivedAt: '2026-11-30T09:00:00Z',
    text: '11月30日日報：舊內容。11月24日共請5小時。' }, 'email');
  assert.deepEqual(result.map(item => item.status), ['rejected', 'rejected']);
  assert.equal(db.prepare('SELECT summary_content FROM reports WHERE id = ?').get(saved.id)?.summary_content, '後來修正');
  assert.deepEqual(await listLeave(env, employee), []);
});

test('a mail reply uses its captured version even if timestamps cannot order two changes', async t => {
  const { db, env, employee } = fixtures(t);
  const receivedAt = '2026-12-02T09:00:00.000Z';
  const date = '2026-12-02';
  setClock(t, receivedAt);
  const first = await saveReport(env, employee, { userId: employee.id, date, summary: 'Initial', version: 0 }, 'web');
  await saveReport(env, employee, { userId: employee.id, date, summary: 'Competing edit', version: first.version }, 'web');
  model(t, [{ kind: 'report', dateText: null, summary: 'Mail update', usePrevious: false }]);
  const [result] = await applyIntents(env, employee, { requestId: 'captured', replyDate: date, receivedAt,
    text: 'Mail update', referenceVersion: first.version }, 'email');
  assert.equal(result.status, 'rejected');
  assert.equal(db.prepare('SELECT summary_content FROM reports WHERE id = ?').get(first.id)?.summary_content, 'Competing edit');
});

test('a receipt failure rolls back only its own intent and a replay resumes the persisted plan', async t => {
  const { db, env, employee } = fixtures(t);
  setClock(t, '2026-12-02T10:00:00Z');
  const fetch = model(t, [
    { kind: 'report', dateText: null, summary: 'Fix AUTH-11', usePrevious: false },
    { kind: 'leave', dateText: '明天', minutes: 180, mode: 'total' },
  ]);
  const input = { requestId: 'interrupted', receivedAt: '2026-12-02T09:00:00Z', text: 'Fix AUTH-11。明天請 3 小時。' };
  db.exec(`CREATE TRIGGER fail_leave_receipt BEFORE INSERT ON operation_receipts
    WHEN new.source = 'api:intent' AND new.request_id = '["interrupted",1]'
    BEGIN SELECT RAISE(ABORT, 'interrupted'); END;`);
  await assert.rejects(applyIntents(env, employee, input, 'api'), /interrupted/);
  const report = db.prepare('SELECT id, version, report_date FROM reports').get()!;
  assert.equal(report.version, 1);
  assert.deepEqual(await listLeave(env, employee), []);
  db.exec('DROP TRIGGER fail_leave_receipt');
  await saveReport(env, employee, { userId: employee.id, date: String(report.report_date), version: 1, summary: 'Follow-up edit' }, 'web');
  const results = await Promise.all([applyIntents(env, employee, input, 'api'), applyIntents(env, employee, input, 'api')]);
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(results[0].map(item => item.status), ['saved', 'saved']);
  assert.equal(db.prepare('SELECT summary_content FROM reports WHERE id = ?').get(report.id)?.summary_content, 'Follow-up edit');
  const [leave] = await listLeave(env, employee);
  assert.equal(leave.version, 1);
  assert.equal(leave.minutes, 180);
  assert.equal(fetch.mock.callCount(), 1);
});

test('email quote stripping removes Gmail zh-Hant attribution headers before calling the LLM', async t => {
  const { db, env, employee } = fixtures(t);
  setClock(t, '2026-12-08T02:00:00Z');
  const fetch = model(t, [{ kind: 'report', dateText: null, summary: 'EDPM-304 refactor', usePrevious: false }]);
  const text = [
    'EDPM-304 refactor',
    '',
    'GLsoft | Daily Report Agents <report@reports.afpicapital.com> 於 2026年12月8日週二 上午9:35寫道：',
    '> quoted content',
  ].join('\n');
  const [result] = await applyIntents(env, employee, {
    requestId: 'gmail-zh-hant-quote', replyDate: '2026-12-07', receivedAt: '2026-12-08T02:00:00Z', text,
  }, 'email');
  assert.equal(result.status, 'saved');
  assert.equal(result.date, '2026-12-07');
  const payload = JSON.parse(String(fetch.mock.calls[0].arguments[1]?.body));
  assert.deepEqual(JSON.parse(payload.messages[1].content), { text: 'EDPM-304 refactor' });
  assert.equal(db.prepare("SELECT summary_content FROM reports WHERE report_date = '2026-12-07'").get()?.summary_content, 'EDPM-304 refactor');
});
