import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { authenticate, createToken, endSession, revokeToken } from '../src/auth';
import { sha256 } from '../src/db';
import type { Env } from '../src/env';
import { jiraLookupMatrix, saveJira, savePersonalJiraUrl } from '../src/jira';
import { runReminders } from '../src/mail/reminders';
import { setAssignment, setUser } from '../src/organization';
import { getMatrix, saveReport, type Actor } from '../src/reports';
import { runWeekly } from '../src/weekly';

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');

function setup(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(schema);
  let dbCalls = 0;
  const sqlLog: string[] = [];
  const prepare = (sql: string, args: SQLInputValue[] = []) => {
    const query = () => {
      const results = db.prepare(sql).all(...args);
      const changes = /^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(sql)
        ? Number((db.prepare('SELECT changes() AS c').get() as { c: number } | undefined)?.c ?? 0)
        : 0;
      return { results, meta: { changes } };
    };
    return {
      bind: (...values: SQLInputValue[]) => prepare(sql, values),
      first: async (col?: string) => {
        dbCalls++;
        sqlLog.push(sql);
        const row = db.prepare(sql).get(...args) ?? null;
        return col && row ? (row as Record<string, unknown>)[col] : row;
      },
      all: async () => {
        dbCalls++;
        sqlLog.push(sql);
        return query();
      },
      run: async () => {
        dbCalls++;
        sqlLog.push(sql);
        const info = db.prepare(sql).run(...args);
        return { meta: { changes: Number(info.changes) } };
      },
      query,
    };
  };
  const env = {
    DB: {
      prepare,
      async batch(statements: { query: () => { results: Record<string, unknown>[]; meta: { changes: number } } }[]) {
        dbCalls++;
        sqlLog.push(`[batch:${statements.length}]`);
        db.exec('BEGIN');
        try {
          const results = statements.map(statement => statement.query());
          db.exec('COMMIT');
          return results;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
    } as unknown as D1Database,
    APP_TIMEZONE: 'Asia/Taipei',
    AUTH_SECRET: '0123456789abcdef0123456789abcdef',
    JIRA_CREDENTIAL_KEY: 'fedcba9876543210fedcba9876543210',
    REMINDERS_ENABLED: 'true',
  } as Env;

  db.exec(`
    INSERT INTO users(id, name, email, role, is_pm) VALUES
      (1, 'Alice', 'alice@company.example', 'BE', 0),
      (2, 'Bob', 'bob@company.example', 'FE', 0),
      (3, 'Carol', 'carol@company.example', 'PM', 1);
    INSERT INTO org_units(id, name) VALUES (1, 'Eng');
    INSERT INTO teams(id, unit_id, name) VALUES (1, 1, 'Core'), (2, 1, 'Web');
    INSERT INTO projects(id, name) VALUES (1, 'Platform');
    INSERT INTO team_memberships(user_id, team_id, project_id, effective_from, changed_by) VALUES
      (1, 1, 1, '2026-01-01', 3),
      (2, 2, 1, '2026-01-01', 3);
    INSERT INTO team_leads(team_id, user_id, effective_from, changed_by) VALUES
      (1, 1, '2026-01-01', 3);
    INSERT INTO calendar_imports(id, year, source, checksum) VALUES (1, 2026, 'test', 'sum');
    INSERT INTO calendar_days(date, is_workday, import_id) VALUES
      ('2026-12-01', 1, 1),
      ('2026-12-02', 1, 1),
      ('2026-12-03', 1, 1);
  `);
  const alice: Actor = { id: 1, name: 'Alice', email: 'alice@company.example', role: 'BE', is_pm: 0, display_timezone: null };
  const bob: Actor = { id: 2, name: 'Bob', email: 'bob@company.example', role: 'FE', is_pm: 0, display_timezone: null };
  const carol: Actor = { id: 3, name: 'Carol', email: 'carol@company.example', role: 'PM', is_pm: 1, display_timezone: null };
  const counts = () => dbCalls;
  const reset = () => { dbCalls = 0; sqlLog.length = 0; };
  return { db, env, alice, bob, carol, counts, reset, sqlLog };
}

test('getMatrix caches D1 snapshot across users and filters, and invalidates on report writes', async t => {
  const { env, alice, bob, carol, counts, reset } = setup(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-03T10:00:00+08:00') });

  const m1 = await getMatrix(env, alice, '2026-12-01', '2026-12-03');
  assert.equal(counts(), 1);
  assert.equal(m1.rows.find(r => r.id === 1)?.cells['2026-12-01'].canEdit, true);
  assert.equal(m1.rows.find(r => r.id === 2)?.cells['2026-12-01'].canEdit, false);

  reset();
  const m2 = await getMatrix(env, carol, '2026-12-01', '2026-12-03', undefined, 2);
  assert.equal(counts(), 0);
  assert.equal(m2.rows.length, 1);
  assert.equal(m2.rows[0].id, 2);
  assert.equal(m2.rows[0].cells['2026-12-01'].canEdit, true);

  await saveReport(env, bob, { userId: 2, date: '2026-12-03', summary: 'Shipped cache', version: 0 }, 'web');
  reset();
  const m3 = await getMatrix(env, alice, '2026-12-01', '2026-12-03');
  assert.equal(counts(), 1);
  assert.equal(m3.rows.find(r => r.id === 2)?.cells['2026-12-03'].report?.summary_content, 'Shipped cache');
});

test('authenticate caches sessions and tokens and invalidates on logout, revoke, or user updates', async t => {
  const { db, env, alice, carol, counts, reset } = setup(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-03T10:00:00+08:00') });

  const sessionToken = 'A'.repeat(43);
  db.prepare('INSERT INTO sessions(token_hash, user_id, email, expires_at) VALUES (?, ?, ?, ?)')
    .run(await sha256(sessionToken), alice.id, alice.email, Date.now() + 60_000);

  assert.equal((await authenticate(env, undefined, sessionToken))?.actor.id, alice.id);
  assert.equal(counts(), 1);
  reset();
  assert.equal((await authenticate(env, undefined, sessionToken))?.actor.id, alice.id);
  assert.equal(counts(), 0);

  await endSession(env, sessionToken);
  assert.equal(await authenticate(env, undefined, sessionToken), null);

  const apiToken = await createToken(env, alice, 'CLI');
  const bearer = `Bearer ${apiToken}`;
  assert.equal((await authenticate(env, bearer))?.actor.id, alice.id);
  reset();
  assert.equal((await authenticate(env, bearer))?.actor.id, alice.id);
  assert.equal(counts(), 0);

  const row = db.prepare('SELECT id FROM api_tokens WHERE user_id = ?').get(alice.id) as { id: number };
  await revokeToken(env, alice, row.id);
  assert.equal(await authenticate(env, bearer), null);

  const s2 = 'B'.repeat(43);
  db.prepare('INSERT INTO sessions(token_hash, user_id, email, expires_at) VALUES (?, ?, ?, ?)')
    .run(await sha256(s2), alice.id, alice.email, Date.now() + 60_000);
  assert.equal((await authenticate(env, undefined, s2))?.actor.id, alice.id);
  await setUser(env, carol, { name: 'Alice', email: alice.email, isActive: false }, alice.id);
  assert.equal(await authenticate(env, undefined, s2), null);
});

test('jiraLookupMatrix caches successful lookups across calls and invalidates on credential changes', async t => {
  const { env, alice, counts, reset } = setup(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-03T10:00:00+08:00') });
  await savePersonalJiraUrl(env, alice.id, 'https://jira.example');
  await saveJira(env, alice.id, 'alice@jira.example', 'secret-token');

  let fetchCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalls++;
    return Response.json({
      issues: [{ key: 'APP-1', fields: { summary: 'Fast cache', status: { name: 'Done' }, duedate: null } }],
    });
  });

  reset();
  const first = await jiraLookupMatrix(env, alice.id, ['APP-1']);
  assert.equal(first.state, 'ok');
  assert.equal(first.issues['APP-1']?.title, 'Fast cache');
  assert.equal(fetchCalls, 1);

  reset();
  fetchCalls = 0;
  const second = await jiraLookupMatrix(env, alice.id, ['APP-1']);
  assert.equal(second.issues['APP-1']?.title, 'Fast cache');
  assert.equal(fetchCalls, 0);
  assert.equal(counts(), 0);

  await savePersonalJiraUrl(env, alice.id, 'https://other-jira.example');
  const stale = await jiraLookupMatrix(env, alice.id, ['APP-1']);
  assert.equal(stale.state, 'stale');
});

test('idle reminders and weekly crons avoid repeated full scans until work is due', async t => {
  const { db, env, carol, counts, reset, sqlLog } = setup(t);
  db.prepare(`UPDATE report_settings SET enabled_from = '2026-12-03', first_time = '17:30', second_time = '20:00',
    lead_time = '21:00', escalation_time = '22:00' WHERE id = 1`).run();
  await setAssignment(env, carol, { userId: 1, teamId: 1, projectId: 1, effectiveFrom: '2026-12-03' }, false);

  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-03T10:00:00+08:00') });
  reset();
  await runReminders(env);
  const firstRunCalls = counts();
  assert.ok(firstRunCalls <= 4);

  // Second run at 10:05 before 17:30 should skip enqueue & skip cleanup updates.
  t.mock.timers.setTime(Date.parse('2026-12-03T10:05:00+08:00'));
  reset();
  await runReminders(env);
  assert.equal(counts(), 1); // Only the lightweight drainQueue batch check.
  assert.equal(sqlLog.some(s => s.includes('UPDATE notification_attempts')), false);
  assert.equal(sqlLog.some(s => s.includes('INSERT INTO notifications')), false);

  // At 17:30 first_time arrives and notifications are created cleanly.
  t.mock.timers.setTime(Date.parse('2026-12-03T17:30:00+08:00'));
  await runReminders(env);
  const created = db.prepare(`SELECT count(*) AS c FROM notifications WHERE report_date = '2026-12-03' AND stage = 'first'`).get() as { c: number };
  assert.ok(created.c >= 1);

  // Idle runWeekly skips UPDATE weekly_jobs when no retry/processing jobs exist.
  await runWeekly(env);
  reset();
  await runWeekly(env);
  assert.equal(sqlLog.some(s => s.includes('UPDATE weekly_jobs')), false);
});
