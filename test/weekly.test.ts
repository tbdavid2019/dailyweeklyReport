import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { Env } from '../src/env';
import { globalJiraSettings, jiraIssueKeys, jiraLookup, jiraLookupMatrix, jiraSettings, jiraStatus, jiraWorklogMatrix, removeJira, saveGlobalJiraUrl, saveJira, savePersonalJiraUrl, verifyJiraCredentials } from '../src/jira';
import type { Actor } from '../src/reports';
import { generateWeekly, getWeekly, listWeekly, runWeekly, saveWeekly, updateCycle } from '../src/weekly';

const week = '2026-06-01';
const monday = '2026-06-08T01:00:00.000Z';
const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');

function actor(id: number, name: string, isPm = 0): Actor {
  return { id, name, email: `${name.toLowerCase()}@company.example`, role: '', is_pm: isPm, display_timezone: null };
}

const lead = actor(1, 'Lead');
const peer = actor(2, 'Pat');
const other = actor(3, 'Lee');
const pm = actor(4, 'PM', 1);
const teammate = actor(5, 'Ari');

interface SqlStatement {
  bind(...args: SQLInputValue[]): SqlStatement;
  execute(): { results: Record<string, unknown>[] };
}

function fixture(t: TestContext, now = monday) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(now) });
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(schema);
  const insertUser = sql.prepare('INSERT INTO users(id, name, email, is_pm) VALUES (?, ?, ?, ?)');
  for (const person of [lead, peer, other, pm, teammate]) insertUser.run(person.id, person.name, person.email, person.is_pm);
  sql.exec(`INSERT INTO org_units(id, name) VALUES (1, 'Unit');
    INSERT INTO teams(id, unit_id, name) VALUES (1, 1, 'Alpha'), (2, 1, 'Beta');
    INSERT INTO projects(id, name) VALUES (1, 'Project');
    INSERT INTO team_leads(team_id, user_id, effective_from, changed_by) VALUES (1, 1, '2026-01-01', 4);
    INSERT INTO team_memberships(user_id, team_id, project_id, effective_from, effective_to, changed_by)
    VALUES (2, 1, 1, '2026-01-01', '2026-06-04', 4), (2, 2, 1, '2026-06-04', NULL, 4),
           (3, 1, 1, '2026-01-01', NULL, 4), (5, 1, 1, '2026-01-01', NULL, 4);
    INSERT INTO calendar_imports(id, year, source, checksum) VALUES (1, 2026, 'test', 'test');
    INSERT INTO calendar_days(date, is_workday, import_id) VALUES
      ('2026-06-01', 1, 1), ('2026-06-02', 1, 1), ('2026-06-03', 1, 1), ('2026-06-04', 1, 1),
      ('2026-06-05', 0, 1), ('2026-06-06', 1, 1), ('2026-06-07', 0, 1);`);

  function prepare(query: string) {
    let values: SQLInputValue[] = [];
    return {
      bind(...args: SQLInputValue[]) { values = args; return this; },
      execute() { return { results: sql.prepare(query).all(...values) }; },
      async all() { return this.execute(); },
      async first() { return sql.prepare(query).get(...values) ?? null; },
      async run() { return sql.prepare(query).run(...values); },
    };
  }
  const db = {
    prepare,
    withSession() { return this; },
    async batch(statements: SqlStatement[]) {
      sql.exec('BEGIN');
      try {
        const results = statements.map(statement => statement.execute());
        sql.exec('COMMIT');
        return results;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const env = {
    DB: db as unknown as D1Database, APP_TIMEZONE: 'Asia/Taipei',
    JIRA_BASE_URL: 'https://jira.example', JIRA_CREDENTIAL_KEY: 'test credential encryption key',
    JIRA_SHARED_EMAIL: 'shared@jira.example', JIRA_SHARED_API_TOKEN: 'shared-token',
    LLM_BASE_URL: 'https://model.example/v1', LLM_MODEL: 'primary', LLM_API_KEY: 'key',
    LLM_FALLBACK_BASE_URL: 'https://fallback.example/v1', LLM_FALLBACK_MODEL: 'backup', LLM_FALLBACK_API_KEY: 'backup-key',
  } as Env;
  const daily = sql.prepare(`INSERT INTO reports(user_id, report_date, raw_content, summary_content, source,
    updated_by, submitted_at, updated_at) VALUES (?, ?, ?, ?, 'email', ?, ?, ?)`);
  return { env, sql, report(author: Actor, date: string, summary: string) {
    daily.run(author.id, date, 'private raw email', summary, author.id, monday, monday);
  } };
}

function selectionResponse(ids: string[]) {
  return Response.json({ choices: [{ message: { content: JSON.stringify({ selectedIds: ids }) } }] });
}

test('weekly candidates track historical membership, makeup workdays and separate author progress', async t => {
  const { env, report } = fixture(t);
  report(peer, week, 'OPS-3 began migration');
  report(peer, '2026-06-02', 'OPS-3 began migration');
  report(peer, '2026-06-03', 'OPS-3 completed migration');
  report(peer, '2026-06-04', 'OPS-4 work after transfer');
  report(other, '2026-06-05', 'OPS-5 work on a holiday');
  report(other, '2026-06-06', 'OPS-3 verified on makeup Saturday');
  report(teammate, '2026-06-06', 'OPS-3 reviewed release');
  report(other, '2026-06-07', 'OPS-6 work on Sunday');
  await saveJira(env, peer.id, 'pat@jira.example', 'personal-token');

  let modelInput = '';
  const lookups: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, options?: RequestInit) => {
    if (url.hostname === 'model.example') {
      modelInput = String(options?.body);
      return selectionResponse(['2:OPS-3', '3:OPS-3']);
    }
    assert.equal(url.href, 'https://jira.example/rest/api/3/issue/OPS-3?fields=summary%2Cstatus%2Cduedate');
    assert.equal(options?.redirect, 'manual');
    const auth = Buffer.from(new Headers(options?.headers).get('Authorization')!.slice(6), 'base64').toString();
    lookups.push(auth);
    if (auth === 'pat@jira.example:personal-token') return Response.json({ fields: {
      summary: 'Restricted migration', status: { name: 'Done' }, duedate: '2026-06-09',
    } });
    return new Response(null, { status: 403 });
  });

  const first = await generateWeekly(env, lead, { teamId: 1, weekStart: week });
  assert.ok(first.suggestions);
  assert.deepEqual(first.suggestions.items.map(item => [item.id, item.selected]), [
    ['2:OPS-3', true], ['3:OPS-3', true], ['5:OPS-3', false],
  ]);
  assert.match(first.suggestions.markdown, /06-01 OPS-3 began migration[\s\S]*06-03 OPS-3 completed migration/);
  assert.doesNotMatch(first.suggestions.markdown, /06-02|reviewed release|personal-token|shared-token/);
  assert.match(first.suggestions.markdown, /Restricted migration · Done · 到期 2026-06-09/);
  assert.match(first.suggestions.markdown, /verified on makeup Saturday[\s\S]*Jira 補查未完成/);
  assert.doesNotMatch(modelInput, /after transfer|on a holiday|on Sunday|private raw|Restricted migration|personal-token/);
  assert.deepEqual(lookups.sort(), ['pat@jira.example:personal-token', 'shared@jira.example:shared-token']);

  const saved = await saveWeekly(env, lead, first.id, { content: 'Lead-edited and published', version: first.version }, true);
  report(other, '2026-06-03', 'OPS-3 added late progress');
  const regenerated = await generateWeekly(env, lead, { teamId: 1, weekStart: week });
  assert.equal(regenerated.version, saved.version);
  assert.equal(regenerated.content, saved.content);
  assert.notEqual(regenerated.suggestions?.id, first.suggestions.id);
  assert.match(regenerated.suggestions!.markdown, /added late progress/);
  assert.equal((await getWeekly(env, peer, first.id)).suggestions, null);
});

test('cycle overrides move the exact edit boundary and saved edits publish immediately', async t => {
  const { env } = fixture(t);
  const listing = await listWeekly(env, lead);
  assert.equal(listing.cycles[0].week_start, week);
  assert.equal(listing.cycles[0].meeting_start, '2026-06-09T06:00:00.000Z');
  const draft = listing.reports[0];
  assert.equal(draft.can_edit, true);
  assert.deepEqual((await listWeekly(env, peer)).reports, []);
  await assert.rejects(getWeekly(env, peer, draft.id), { status: 404 });
  assert.deepEqual((await listWeekly(env, pm)).teams.map(team => team.name), ['Alpha', 'Beta']);
  const reschedule = {
    weekStart: week, meetingStart: '2026-06-11T06:00:00.000Z', meetingEnd: '2026-06-11T07:00:00.000Z',
    dueAt: '2026-06-10T08:00:00.000Z', actualEnd: '2026-06-11T07:15:00.000Z',
  };
  await assert.rejects(updateCycle(env, lead, reschedule), { status: 403 });
  assert.equal((await updateCycle(env, pm, reschedule)).id, listing.cycles[0].id);
  const published = await saveWeekly(env, lead, draft.id, { content: 'Submitted', version: draft.version }, true);
  await assert.rejects(saveWeekly(env, pm, draft.id, { content: 'Override', version: published.version }, false), { status: 403 });
  t.mock.timers.setTime(Date.parse('2026-06-18T07:14:59.999Z'));
  const changes = await Promise.allSettled([
    saveWeekly(env, lead, draft.id, { content: 'Edit one', version: published.version }, false),
    saveWeekly(env, lead, draft.id, { content: 'Edit two', version: published.version }, false),
  ]);
  assert.equal(changes.filter(change => change.status === 'fulfilled').length, 1);
  const rejected = changes.find(change => change.status === 'rejected');
  assert.equal(rejected?.reason.code, 'version_conflict');
  const visible = await getWeekly(env, peer, draft.id);
  assert.match(visible.content, /^Edit (one|two)$/);
  assert.equal(visible.submitted_at, published.submitted_at);
  assert.equal(visible.updated_at, '2026-06-18T07:14:59.999Z');
  t.mock.timers.setTime(Date.parse('2026-06-18T07:15:00.000Z'));
  await assert.rejects(saveWeekly(env, lead, draft.id, { content: 'Too late', version: visible.version }, false), { code: 'weekly_closed' });
  assert.equal((await getWeekly(env, peer, draft.id)).content, visible.content);
});

test('auto-generation starts at local Monday 09:00 and retries dual-model failures without duplicate claims', async t => {
  const { env, report } = fixture(t, '2026-06-08T00:59:59.999Z');
  report(peer, week, 'Migrated internal service');
  let calls = 0;
  let unavailable = true;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return unavailable ? new Response(null, { status: 503 }) : selectionResponse(['2:reports']);
  });
  await runWeekly(env);
  assert.equal(calls, 0);
  t.mock.timers.setTime(Date.parse(monday));
  await Promise.all([runWeekly(env), runWeekly(env)]);
  assert.equal(calls, 2);
  const draft = (await listWeekly(env, lead)).reports[0];
  assert.equal((await getWeekly(env, lead, draft.id)).suggestions, null);
  await saveWeekly(env, lead, draft.id, { content: 'Manual draft', version: draft.version }, false);
  t.mock.timers.setTime(Date.parse('2026-06-08T01:04:59.999Z'));
  await runWeekly(env);
  assert.equal(calls, 2);
  unavailable = false;
  t.mock.timers.setTime(Date.parse('2026-06-08T01:05:00.000Z'));
  await Promise.all([runWeekly(env), runWeekly(env)]);
  await runWeekly(env);
  assert.equal(calls, 3);
  const generated = await getWeekly(env, lead, draft.id);
  assert.match(generated.suggestions!.markdown, /Migrated internal service/);
  assert.equal(generated.content, 'Manual draft');
  assert.equal(generated.version, draft.version + 1);
  unavailable = true;
  await assert.rejects(generateWeekly(env, lead, { teamId: 1, weekStart: week }), { code: 'llm_unavailable' });
  assert.deepEqual((await getWeekly(env, lead, draft.id)).suggestions, generated.suggestions);
});

test('an expired automatic claim cannot replace the candidates produced by its successor', async t => {
  const { env, sql, report } = fixture(t);
  report(peer, week, 'Earlier work');
  const gate = new EventEmitter();
  const began = once(gate, 'start');
  const released = once(gate, 'release');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) {
      gate.emit('start');
      await released;
    }
    return selectionResponse(['2:reports']);
  });
  const delayed = runWeekly(env);
  await began;
  try {
    report(peer, '2026-06-03', 'Newly backfilled work');
    t.mock.timers.setTime(Date.parse('2026-06-08T01:10:00.000Z'));
    await runWeekly(env);
  } finally {
    gate.emit('release');
    await delayed;
  }
  const draft = (await listWeekly(env, lead)).reports[0];
  assert.match((await getWeekly(env, lead, draft.id)).suggestions!.markdown, /Newly backfilled work/);
  assert.equal(sql.prepare('SELECT count(*) AS total FROM weekly_suggestions WHERE team_id = 1').get()?.total, 1);
});

test('personal Jira credentials are encrypted, origin-bound, and only use shared credentials after removal', async t => {
  const { env, sql } = fixture(t);
  await saveJira(env, peer.id, ' PAT@JIRA.EXAMPLE ', 'personal-token');
  const before = sql.prepare('SELECT ciphertext FROM jira_credentials WHERE user_id = ?').get(peer.id);
  await saveJira(env, peer.id, 'pat@jira.example', 'personal-token');
  const after = sql.prepare('SELECT ciphertext FROM jira_credentials WHERE user_id = ?').get(peer.id);
  assert.notDeepEqual(before, after);
  assert.doesNotMatch(JSON.stringify(after), /personal-token|cGVyc29uYWwtdG9rZW4/);
  assert.deepEqual(await jiraStatus(env, peer.id), { configured: true, email: 'pat@jira.example' });
  const requests: { origin: string; authorization: string | null; redirect?: RequestInit['redirect'] }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, init?: RequestInit) => {
    requests.push({ origin: url.origin, authorization: new Headers(init?.headers).get('Authorization'), redirect: init?.redirect });
    return new Response(null, { status: 302, headers: { Location: 'https://untrusted.example/' } });
  });
  const changedSite = await jiraLookup({ ...env, JIRA_BASE_URL: 'https://new-jira.example' }, [peer.id]);
  assert.equal(await changedSite(peer.id, 'OPS-1'), null);
  const unusableOrigin = await jiraLookup({ ...env, JIRA_BASE_URL: 'https://jira.example/alternate' }, [peer.id]);
  assert.equal(await unusableOrigin(peer.id, 'OPS-1'), null);
  const personalLookup = await jiraLookup(env, [peer.id]);
  assert.equal(await personalLookup(peer.id, 'OPS-1/../../redirect'), null);
  assert.equal(await personalLookup(peer.id, 'OPS-1'), null);
  assert.equal(requests.length, 1);
  await removeJira(env, peer.id);
  assert.deepEqual(await jiraStatus(env, peer.id), { configured: false });
  await saveGlobalJiraUrl(env, 'https://jira.example');
  const sharedLookup = await jiraLookup({ ...env, JIRA_BASE_URL: undefined }, [peer.id]);
  assert.equal(await sharedLookup(peer.id, 'OPS-1'), null);
  assert.deepEqual(requests, ['pat@jira.example:personal-token', 'shared@jira.example:shared-token'].map(credential => ({
    origin: 'https://jira.example', authorization: `Basic ${Buffer.from(credential).toString('base64')}`, redirect: 'manual',
  })));
});
test('Jira URL settings resolve personal override, global default, then environment fallback', async t => {
  assert.deepEqual(jiraIssueKeys('Reviewed EASC-10349 and E2FTRCR-1776; duplicate EASC-10349.'), ['EASC-10349', 'E2FTRCR-1776']);
  const { env } = fixture(t);
  assert.deepEqual(await jiraSettings(env, peer.id), {
    personalUrl: null, effectiveUrl: 'https://jira.example', source: 'environment', configured: false, staleCredentials: false,
  });

  await saveGlobalJiraUrl(env, 'https://global.atlassian.net/');
  assert.deepEqual(await globalJiraSettings(env), { baseUrl: 'https://global.atlassian.net' });
  assert.equal((await jiraSettings(env, peer.id)).effectiveUrl, 'https://global.atlassian.net');
  assert.equal((await jiraSettings(env, peer.id)).source, 'global');
  await saveJira(env, peer.id, 'pat@jira.example', 'global-token');

  await savePersonalJiraUrl(env, peer.id, 'https://personal.atlassian.net');
  const personal = await jiraSettings(env, peer.id);
  assert.equal(personal.personalUrl, 'https://personal.atlassian.net');
  assert.equal(personal.effectiveUrl, 'https://personal.atlassian.net');
  assert.equal(personal.source, 'personal');

  await saveJira(env, peer.id, 'pat@jira.example', 'personal-token');
  let requestedOrigin = '';
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    requestedOrigin = url.origin;
    return Response.json({ fields: { summary: 'Issue', status: { name: 'Open' }, duedate: null } });
  });
  const lookup = await jiraLookup(env, [peer.id]);
  assert.equal((await lookup(peer.id, 'OPS-1'))?.title, 'Issue');
  assert.equal(requestedOrigin, 'https://personal.atlassian.net');

  await savePersonalJiraUrl(env, peer.id, null);
  assert.equal((await jiraSettings(env, peer.id)).effectiveUrl, 'https://global.atlassian.net');
  assert.equal((await jiraSettings(env, peer.id)).source, 'global');
  assert.equal(await (await jiraLookup(env, [peer.id]))(peer.id, 'OPS-1'), null);
});
test('Jira matrix lookup supports bulkfetch, scoped API tokens, gateway URLs, and auth diagnostics', async t => {
  const { env } = fixture(t);
  const noCredEnv = { ...env, JIRA_BASE_URL: undefined, JIRA_SHARED_EMAIL: undefined, JIRA_SHARED_API_TOKEN: undefined };
  assert.deepEqual(await jiraLookupMatrix(noCredEnv, peer.id, ['EAWD-468']), { state: 'unconfigured', issues: {} });

  await savePersonalJiraUrl(env, peer.id, 'https://company.atlassian.net');
  await saveJira(env, peer.id, 'pat@jira.example', 'scoped-token');

  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, init?: RequestInit) => {
    urls.push(`${init?.method ?? 'GET'} ${url.href}`);
    if (url.href === 'https://company.atlassian.net/rest/api/3/issue/bulkfetch') {
      return Response.json({ issues: [], issueErrors: [] }, {
        status: 200,
        headers: { 'x-seraph-loginreason': 'AUTHENTICATED_FAILED' },
      });
    }
    if (url.href === 'https://company.atlassian.net/_edge/tenant_info') {
      return Response.json({ cloudId: 'cloud-123' });
    }
    if (url.href === 'https://api.atlassian.com/ex/jira/cloud-123/rest/api/3/issue/bulkfetch') {
      const body = JSON.parse(String(init?.body)) as { issueIdsOrKeys: string[] };
      if (body.issueIdsOrKeys.includes('NONEXISTENT-0')) return Response.json({ issues: [], issueErrors: [] });
      return Response.json({
        issues: body.issueIdsOrKeys.filter(k => k !== 'MISS-1').map(key => ({
          key,
          fields: { summary: `Title ${key}`, status: { name: 'In Progress' }, duedate: '2026-12-10' },
        })),
      });
    }
    if (url.href === 'https://company.atlassian.net/rest/api/3/issue/EAWD-468?fields=summary%2Cstatus%2Cduedate') {
      return Response.json({ errorMessages: ['Issue does not exist'] }, {
        status: 404,
        headers: { 'x-seraph-loginreason': 'AUTHENTICATED_FAILED' },
      });
    }
    if (url.href === 'https://api.atlassian.com/ex/jira/cloud-123/rest/api/3/issue/EAWD-468?fields=summary%2Cstatus%2Cduedate') {
      return Response.json({ fields: { summary: 'Single fallback', status: { name: 'Done' }, duedate: null } });
    }
    throw new Error(`Unexpected fetch: ${url.href}`);
  });

  const keys = [...Array.from({ length: 60 }, (_, idx) => `EAWD-${idx + 1}`), 'MISS-1'];
  const matrixResult = await jiraLookupMatrix(noCredEnv, peer.id, keys);
  assert.equal(matrixResult.state, 'ok');
  assert.equal(matrixResult.issues['EAWD-24']?.title, 'Title EAWD-24');
  assert.equal(matrixResult.issues['EAWD-60']?.title, 'Title EAWD-60');
  assert.equal(matrixResult.issues['MISS-1'], null);

  const verified = await verifyJiraCredentials(noCredEnv, peer.id);
  assert.deepEqual(verified, { ok: true, state: 'ok', mode: 'scoped' });

  const singleLookup = await jiraLookup(noCredEnv, [peer.id]);
  assert.equal((await singleLookup(peer.id, 'EAWD-468'))?.title, 'Single fallback');
  assert.ok(urls.includes('POST https://api.atlassian.com/ex/jira/cloud-123/rest/api/3/issue/bulkfetch'));

  await savePersonalJiraUrl(env, peer.id, 'https://api.atlassian.com/ex/jira/cloud-123/');
  assert.equal((await jiraSettings(noCredEnv, peer.id)).effectiveUrl, 'https://api.atlassian.com/ex/jira/cloud-123');
  assert.deepEqual(await jiraLookupMatrix(noCredEnv, peer.id, ['EAWD-1']), { state: 'stale', issues: {} });

  await saveJira(noCredEnv, peer.id, 'pat@jira.example', 'bad-token');
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }));
  assert.deepEqual(await jiraLookupMatrix(noCredEnv, peer.id, ['EAWD-1']), { state: 'auth_failed', detail: 'HTTP 401', issues: {} });
  assert.deepEqual(await verifyJiraCredentials(noCredEnv, peer.id), { ok: false, state: 'auth_failed', status: 401 });
});
test('Jira worklog lookup aggregates logged time per user and local date across scoped gateway', async t => {
  const { env } = fixture(t);
  const noCredEnv = { ...env, JIRA_BASE_URL: undefined, JIRA_SHARED_EMAIL: undefined, JIRA_SHARED_API_TOKEN: undefined };
  await savePersonalJiraUrl(env, peer.id, 'https://company.atlassian.net');
  await saveJira(env, peer.id, 'pat@jira.example', 'scoped-token');

  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.href === 'https://company.atlassian.net/rest/api/3/search/jql') {
      return Response.json({ issues: [] }, { status: 200, headers: { 'x-seraph-loginreason': 'AUTHENTICATED_FAILED' } });
    }
    if (url.href === 'https://company.atlassian.net/_edge/tenant_info') {
      return Response.json({ cloudId: 'cloud-123' });
    }
    if (url.href === 'https://api.atlassian.com/ex/jira/cloud-123/rest/api/3/search/jql') {
      return Response.json({
        issues: [{ key: 'EAWD-468', fields: { summary: 'SEO Fix' } }],
        isLast: true,
      });
    }
    if (url.href.startsWith('https://api.atlassian.com/ex/jira/cloud-123/rest/api/3/user/search')) {
      return Response.json([{ accountId: 'acc-peer', emailAddress: 'peer@company.example', displayName: 'Peer' }]);
    }
    if (url.href.startsWith('https://api.atlassian.com/ex/jira/cloud-123/rest/api/3/issue/EAWD-468/worklog')) {
      return Response.json({
        worklogs: [
          {
            author: { accountId: 'acc-peer', displayName: 'Peer' },
            started: '2026-11-26T16:30:00.000+0000', // 2026-11-27 00:30 in Asia/Taipei
            timeSpentSeconds: 5400,
            comment: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Reviewed PR' }] }] },
          },
          {
            author: { displayName: teammate.name },
            started: '2026-11-26T03:00:00.000+0000', // 2026-11-26 11:00 in Asia/Taipei
            timeSpentSeconds: 3600,
            comment: 'Testing',
          },
        ],
      });
    }
    throw new Error(`Unexpected fetch: ${url.href}`);
  });

  const result = await jiraWorklogMatrix(
    noCredEnv,
    peer.id,
    '2026-11-26',
    '2026-11-27',
    [
      { id: peer.id, name: peer.name, email: 'peer@company.example' },
      { id: teammate.id, name: teammate.name, email: 'teammate@company.example' },
    ],
    'Asia/Taipei',
  );
  assert.equal(result.state, 'ok');
  assert.equal(result.byUserDate[String(peer.id)]?.['2026-11-27']?.totalSeconds, 5400);
  assert.equal(result.byUserDate[String(peer.id)]?.['2026-11-27']?.entries[0]?.comment, 'Reviewed PR');
  assert.equal(result.byUserDate[String(teammate.id)]?.['2026-11-26']?.totalSeconds, 3600);
});
