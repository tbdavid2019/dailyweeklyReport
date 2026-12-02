import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { Miniflare } from 'miniflare';
import { addDays, businessDate, weekStart } from '../src/calendar';
import type { Env } from '../src/env';
import { confirmInbound, processInbound, qualifiesCompanySender, receiveMail, reportReplyDate } from '../src/mail/inbound';
import { previewReminders, reminderSlots, runReminders } from '../src/mail/reminders';
import { sendMail, smtpReplyError } from '../src/mail/smtp';
import type { Actor } from '../src/reports';

const sender = 'author@company.example';
const company = { TRUST_COMPANY_MAILBOX_AUTH: 'true', COMPANY_MAIL_DOMAIN: 'company.example' };
const from = { key: 'from', value: `Author <${sender}>` };
const validAuth = { key: 'authentication-results', value: `mx.cloudflare.net; spf=pass smtp.mailfrom=${sender}; dmarc=pass header.from=company.example` };

test('automatic qualification requires the configured mailbox and first Cloudflare MX result', () => {
  assert.equal(qualifiesCompanySender(company, sender, [from, validAuth]), true);
  assert.equal(qualifiesCompanySender({ ...company, COMPANY_MAIL_DOMAIN: undefined }, sender, [from, validAuth]), false);
  assert.equal(qualifiesCompanySender({ ...company, TRUST_COMPANY_MAILBOX_AUTH: 'false' }, sender, [from, validAuth]), false);
  assert.equal(qualifiesCompanySender(company, sender, [from, { ...validAuth, value: 'edge.example; dmarc=pass' }, validAuth]), false);
  assert.equal(qualifiesCompanySender(company, sender, [from, { ...validAuth, value: `mx.cloudflare.net; spf=fail smtp.mailfrom=${sender}; dmarc=pass` }, validAuth]), false);
  assert.equal(qualifiesCompanySender(company, sender, [from, { ...validAuth, value: 'mx.cloudflare.net; dkim=pass header.d=company.example; dmarc=pass' }]), false);
  assert.equal(qualifiesCompanySender(company, sender, [{ ...from, value: `${sender}, other@company.example` }, validAuth]), false);
  assert.equal(qualifiesCompanySender(company, sender, [from, { ...from, key: 'from ' }, validAuth]), false);
});

test('report date derives from the configured envelope mailbox', () => {
  assert.equal(reportReplyDate('report+2024-02-29@reports.example', 'reports.example'), '2024-02-29');
  assert.equal(reportReplyDate('report@reports.example', 'reports.example'), null);
  assert.equal(reportReplyDate('report+2025-02-29@reports.example', 'reports.example'), undefined);
  assert.equal(reportReplyDate('report+2024-02-29@other.example', 'reports.example'), undefined);
});

test('SES replies identify explicit temporary and permanent rejects and indeterminate final responses', async () => {
  assert.deepEqual([smtpReplyError(451, 'message acceptance', true).kind, smtpReplyError(451, 'message acceptance', true).providerRejected], ['temporary', true]);
  assert.equal(smtpReplyError(554, 'message acceptance', true).kind, 'permanent');
  assert.equal(smtpReplyError(354, 'message acceptance', true).kind, 'unknown');
  await assert.rejects(sendMail({ SMTP_HOST: 'ses.example', SMTP_PORT: '25', SMTP_USER: 'user', SMTP_PASS: 'secret', SMTP_FROM: sender } as Env,
    { to: sender, subject: '日報', text: '回報' }), { kind: 'permanent' });
  await assert.rejects(sendMail({ SMTP_HOST: 'ses.example', SMTP_USER: 'user', SMTP_PASS: 'secret', SMTP_FROM: sender } as Env,
    { to: sender, subject: '日報\r\nBcc: other@company.example', text: '回報' }), { kind: 'permanent' });
});

test('make-up Saturday advances reminders and a missing calendar date breaks the sequence', () => {
  const days = [
    { date: '2026-02-06', is_workday: 1 },
    { date: '2026-02-07', is_workday: 1 },
    { date: '2026-02-08', is_workday: 0 },
    { date: '2026-02-09', is_workday: 0 },
    { date: '2026-02-10', is_workday: 1 },
  ];
  assert.deepEqual(reminderSlots(days).filter(slot => slot.reportDate === days[0].date).map(slot => [slot.stage, slot.scheduledDate]), [
    ['first', '2026-02-06'], ['second', '2026-02-07'], ['lead', '2026-02-07'], ['escalation', '2026-02-10'],
  ]);
  assert.equal(reminderSlots(days.filter(day => day.date !== '2026-02-09')).some(slot => slot.stage === 'escalation'), false);
});

async function database(t: TestContext): Promise<Env> {
  const instance = new Miniflare({ workers: [{ config: {
    name: 'mail-test', compatibilityDate: '2026-01-01', env: { DB: { type: 'd1', id: 'mail-test' } },
    manifest: { mainModule: 'worker.mjs', modules: { 'worker.mjs': { type: 'esm', contents: 'export default {}' } } },
  } }] });
  t.after(() => instance.dispose());
  const DB = await instance.getD1Database('DB', 'mail-test') as unknown as D1Database;
  const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
  await DB.batch(schema.split(/\r?\n(?=CREATE |INSERT )/)
    .map(statement => statement.trim()).filter(statement => statement && !statement.startsWith('PRAGMA'))
    .map(statement => DB.prepare(statement)));
  return { DB, APP_TIMEZONE: 'Asia/Taipei', APP_BASE_URL: 'https://reports.example', REPORT_REPLY_DOMAIN: 'reports.example' } as Env;
}

function incoming(envelope = sender, authentication = ''): ForwardableEmailMessage {
  const mime = `${authentication}From: ${sender}\r\nTo: report@reports.example\r\nMessage-ID: <example@company.example>\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n完成會議紀錄`;
  return { from: envelope, to: 'report@reports.example', headers: new Headers(), rawSize: Buffer.byteLength(mime), raw: new Response(mime).body } as ForwardableEmailMessage;
}

const actor: Actor = { id: 1, name: 'Author', email: sender, role: '', is_pm: 0, display_timezone: null };

test('duplicate unverified deliveries persist once and only the signed-in owner can redeem the token', async t => {
  const env = await database(t);
  await env.DB.prepare(`INSERT INTO users (id, name, email) VALUES (1, 'Author', ?), (2, 'Other', 'other@company.example')`).bind(sender).run();
  const auth = `Authentication-Results: ${validAuth.value}\r\n`;
  await Promise.all([receiveMail(incoming(), env), receiveMail(incoming('forwarder@relay.example', auth), { ...env, ...company })]);
  const rows = (await env.DB.prepare('SELECT status, reference_version, confirmation_recipient FROM inbound_mail').all()).results;
  assert.deepEqual(rows, [{ status: 'confirm', reference_version: 0, confirmation_recipient: sender }]);
  const notices = (await env.DB.prepare('SELECT recipient, payload_json FROM notifications').all<{ recipient: string; payload_json: string }>()).results;
  assert.equal(notices.length, 1);
  assert.equal(notices[0].recipient, sender);
  const link = JSON.parse(notices[0].payload_json).text.split('\n').at(-1);
  const token = new URL(link).searchParams.get('token')!;
  await assert.rejects(confirmInbound(env, token, { ...actor, id: 2, email: 'other@company.example' }), { status: 404 });
  await assert.rejects(confirmInbound(env, token, { ...actor, email: 'former@company.example' }), { status: 404 });
  const confirmations = await Promise.allSettled([confirmInbound(env, token, actor), confirmInbound(env, token, actor)]);
  assert.equal(confirmations.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(await env.DB.prepare('SELECT confirmation_hash FROM inbound_mail').first('confirmation_hash'), null);
});

test('unverified mail cannot exceed five outstanding confirmations for one account', async t => {
  const env = { ...await database(t), ...company };
  await env.DB.prepare(`INSERT INTO users (id, name, email) VALUES (1, 'Author', ?)` ).bind(sender).run();
  for (let index = 1; index <= 6; index++) {
    const mime = `From: ${sender}\r\nTo: report@reports.example\r\nMessage-ID: <${index}@relay.example>\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\nWork ${index}`;
    await receiveMail({ from: 'forwarder@relay.example', to: 'report@reports.example', headers: new Headers(),
      rawSize: Buffer.byteLength(mime), raw: new Response(mime).body } as ForwardableEmailMessage, env);
  }
  assert.equal(await env.DB.prepare('SELECT count(*) AS count FROM inbound_mail').first('count'), 5);
  assert.equal(await env.DB.prepare("SELECT count(*) AS count FROM notifications WHERE stage = 'confirm'").first('count'), 5);
});

test('a transient model failure retries the persisted message and replays without a second write', async t => {
  const env = { ...await database(t), ...company, LLM_BASE_URL: 'https://llm.example/v1', LLM_API_KEY: 'token', LLM_MODEL: 'model' };
  await env.DB.prepare(`INSERT INTO users (id, name, email) VALUES (1, 'Author', ?)` ).bind(sender).run();
  const auth = `Authentication-Results: ${validAuth.value}\r\n`;
  await receiveMail(incoming(sender, auth), env);
  const received = await env.DB.prepare('SELECT status, received_date FROM inbound_mail').first<{ status: string; received_date: string }>();
  assert.equal(received?.status, 'pending');
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO calendar_imports (id, year, source, checksum) VALUES (1, ?, 'fixture', 'a')`).bind(Number(received!.received_date.slice(0, 4))),
    env.DB.prepare(`INSERT INTO calendar_days (date, is_workday, import_id) VALUES (?, 1, 1)`).bind(received!.received_date),
  ]);
  let calls = 0;
  const model = t.mock.method(globalThis, 'fetch', async () => ++calls === 1
    ? new Response(null, { status: 503 })
    : Response.json({ choices: [{ message: { content: JSON.stringify({ intents: [{ kind: 'report', dateText: null, summary: '完成會議紀錄', usePrevious: false }] }) } }] }));
  await processInbound(env);
  assert.equal(await env.DB.prepare('SELECT status FROM inbound_mail').first('status'), 'retry');
  assert.equal(await env.DB.prepare('SELECT count(*) AS count FROM reports').first('count'), 0);
  await env.DB.prepare(`UPDATE inbound_mail SET next_attempt_at = '2000-01-01T00:00:00.000Z'`).run();
  await Promise.all([processInbound(env), processInbound(env)]);
  await receiveMail(incoming(sender, auth), env);
  await processInbound(env);
  assert.equal(model.mock.callCount(), 2);
  assert.equal(await env.DB.prepare('SELECT status FROM inbound_mail').first('status'), 'done');
  assert.deepEqual((await env.DB.prepare('SELECT summary_content, version FROM reports').all()).results,
    [{ summary_content: '完成會議紀錄', version: 1 }]);
  assert.equal(await env.DB.prepare(`SELECT count(*) AS count FROM notifications WHERE stage='receipt'`).first('count'), 1);
});

test('an English reply to a dated reminder saves the original date after mailbox confirmation', async t => {
  const env = { ...await database(t), LLM_BASE_URL: 'https://llm.example/v1', LLM_API_KEY: 'test', LLM_MODEL: 'test' };
  const today = businessDate('Asia/Taipei');
  const date = addDays(today, -1);
  const recipient = `report+${date}@reports.example`;
  const work = 'Fixed APP-123. Leave next Friday: 3 hours.';
  const mime = `From: ${sender}\r\nTo: ${recipient}\r\nMessage-ID: <dated-reply@company.example>\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${work}\r\n\r\nOn Tuesday, Daily Report Agent wrote:\r\n> INTERNAL-QUOTE`;
  await env.DB.prepare('INSERT INTO users (id, name, email) VALUES (1, ?, ?)').bind(actor.name, sender).run();
  await receiveMail({ ...incoming(), to: recipient, rawSize: Buffer.byteLength(mime), raw: new Response(mime).body! }, env);
  const confirm = await env.DB.prepare(`SELECT payload_json FROM notifications WHERE stage='confirm'`).first<{ payload_json: string }>();
  const instructions = JSON.parse(confirm!.payload_json).text;
  assert.match(instructions, /Sign in and confirm your reply within 48 hours/);
  const token = new URL(instructions.split('\n').at(-1)).searchParams.get('token')!;
  const fetch = t.mock.method(globalThis, 'fetch', async (_url: URL, init?: RequestInit) => {
    const sent = JSON.parse(String(init?.body));
    assert.deepEqual(JSON.parse(sent.messages[1].content), { text: work });
    return Response.json({ choices: [{ message: { content: JSON.stringify({ intents: [
      { kind: 'report', dateText: null, summary: 'Fixed APP-123.', usePrevious: false },
      { kind: 'leave', dateText: 'next Friday', minutes: 180, mode: 'total' },
    ] }) } }] });
  });
  await processInbound(env);
  assert.equal(fetch.mock.callCount(), 0);
  await confirmInbound(env, token, actor);
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual((await env.DB.prepare('SELECT report_date, summary_content, version FROM reports').all()).results,
    [{ report_date: date, summary_content: 'Fixed APP-123.', version: 1 }]);
  const friday = addDays(weekStart(today), 11);
  assert.deepEqual((await env.DB.prepare('SELECT business_date, minutes FROM leave_days').all()).results,
    [{ business_date: friday, minutes: 180 }]);
  const result = await env.DB.prepare(`SELECT payload_json FROM notifications WHERE stage='receipt'`).first<{ payload_json: string }>();
  assert.match(JSON.parse(result!.payload_json).text, /Daily report saved\.\n第 1 版 \/ Version 1[\s\S]*Recorded 180 minutes of leave\./);
});

test('a third-day preview groups projects by recipient and omits received reports and full-day leave', async t => {
  const env = await database(t);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO users (id, name, email) VALUES (1, 'Alpha', 'a@company.example'), (2, 'Beta', 'b@company.example'),
      (3, 'Submitted', 'c@company.example'), (4, 'Exempt', 'd@company.example'), (5, 'Directed', 'e@company.example')`),
    env.DB.prepare(`INSERT INTO org_units (id, name) VALUES (1, 'Unit')`),
    env.DB.prepare(`INSERT INTO teams (id, unit_id, name) VALUES (1, 1, 'Team')`),
    env.DB.prepare(`INSERT INTO projects (id, name, escalation_email) VALUES (1, 'Zulu', NULL), (2, 'Alpha', NULL), (3, 'Assigned', 'owner@company.example')`),
    env.DB.prepare(`INSERT INTO team_memberships (user_id, team_id, project_id, effective_from, changed_by)
      VALUES (1, 1, 1, '2026-02-06', 1), (2, 1, 2, '2026-02-06', 1), (3, 1, 1, '2026-02-06', 1),
      (4, 1, 2, '2026-02-06', 1), (5, 1, 3, '2026-02-06', 1)`),
    env.DB.prepare(`INSERT INTO calendar_imports (id, year, source, checksum) VALUES (1, 2026, 'fixture', 'a')`),
    env.DB.prepare(`INSERT INTO calendar_days (date, is_workday, import_id)
      VALUES ('2026-02-06', 1, 1), ('2026-02-07', 1, 1), ('2026-02-08', 0, 1), ('2026-02-09', 0, 1), ('2026-02-10', 1, 1)`),
    env.DB.prepare(`INSERT INTO reports (user_id, report_date, source, summary_content, updated_by, submitted_at, updated_at)
      VALUES (3, '2026-02-06', 'web', 'done', 3, '2026-02-06T10:00:00Z', '2026-02-06T10:00:00Z')`),
    env.DB.prepare(`INSERT INTO leave_days (user_id, business_date, minutes, updated_at)
      VALUES (1, '2026-02-06', 180, '2026-02-06T10:00:00Z'), (4, '2026-02-06', 480, '2026-02-06T10:00:00Z')`),
    env.DB.prepare(`UPDATE report_settings SET escalation_email='manager@company.example' WHERE id=1`),
  ]);
  const saturday = await previewReminders(env, '2026-02-07');
  const first = saturday.find(notice => notice.stage === 'first' && notice.userId === 3)!;
  assert.equal(first.recipient, 'c@company.example');
  assert.equal(first.mail.subject, '[日報回報 | Daily report] 02/07 - Submitted');
  assert.match(first.mail.text, /select Reply and enter your work for 2026-02-07/);
  assert.match(first.mail.text, /前一工作日摘要 \/ Previous workday summary\ndone$/);
  assert.equal(first.mail.replyTo, 'report+2026-02-07@reports.example');
  const second = saturday.find(notice => notice.stage === 'second' && notice.userId === 1)!;
  assert.equal(second.mail.subject, '[補交提醒 | Daily report overdue] 02/06 - Alpha');
  assert.equal(second.mail.replyTo, 'report+2026-02-06@reports.example');
  const escalations = (await previewReminders(env, '2026-02-10')).filter(notice => notice.stage === 'escalation');
  assert.equal(escalations.length, 2);
  assert.match(escalations.find(notice => notice.recipient === 'manager@company.example')!.mail.text, /Alpha\n- Beta\n\nZulu\n- Alpha$/);
  assert.match(escalations.find(notice => notice.recipient === 'owner@company.example')!.mail.text, /Assigned\n- Directed$/);
  assert.equal((await env.DB.prepare('SELECT count(*) AS count FROM notifications').first<{ count: number }>())?.count, 0);
});

test('expired processing mail at the attempt limit is failed and receives a receipt', async t => {
  const env = await database(t);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO users (id, name, email) VALUES (1, 'Author', ?)` ).bind(sender),
    env.DB.prepare(`INSERT INTO inbound_mail (id, user_id, mail_key, received_date, received_at, raw_content, status, confirmation_recipient, next_attempt_at, attempts)
      VALUES (1, 1, 'stuck', '2026-02-06', '2026-02-06T10:00:00Z', 'body', 'processing', ?, '2000-01-01T00:00:00Z', 8)`).bind(sender),
  ]);
  await processInbound(env);
  assert.equal(await env.DB.prepare('SELECT status FROM inbound_mail WHERE id = 1').first('status'), 'failed');
  assert.equal(await env.DB.prepare("SELECT count(*) AS count FROM notifications WHERE stage = 'receipt'").first('count'), 1);
});

test('parallel drains claim a notification once and preserve an interrupted outcome without resending', async t => {
  const env = await database(t);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO users (id, name, email) VALUES (1, 'Author', ?)` ).bind(sender),
    env.DB.prepare(`INSERT INTO inbound_mail (id, user_id, mail_key, received_date, received_at, raw_content, status, confirmation_recipient, next_attempt_at)
      VALUES (1, 1, 'one', '2026-02-06', '2026-02-06T10:00:00Z', 'body', 'done', ?, '2026-02-06T10:00:00Z'),
      (2, 1, 'two', '2026-02-06', '2026-02-06T10:00:00Z', 'body', 'done', ?, '2026-02-06T10:00:00Z')`).bind(sender, sender),
    env.DB.prepare(`INSERT INTO notifications (id, notice_key, stage, recipient, due_at, next_attempt_at, payload_json, status, attempts)
      VALUES (1, 'inbound-receipt:1', 'receipt', ?, '2026-02-06T10:00:00Z', '2026-02-06T10:00:00Z', '{"subject":"receipt","text":"done"}', 'pending', 0),
      (2, 'inbound-receipt:2', 'receipt', ?, '2026-02-06T10:00:00Z', '2026-02-06T10:00:00Z', '{"subject":"receipt","text":"done"}', 'sending', 1)`).bind(sender, sender),
    env.DB.prepare(`INSERT INTO notification_attempts (notification_id, attempt, started_at) VALUES (2, 1, '2026-02-06T10:00:00Z')`),
  ]);
  await Promise.all([runReminders(env), runReminders(env)]);
  const attempts = (await env.DB.prepare(`SELECT n.status, a.attempt, a.result FROM notifications n JOIN notification_attempts a
    ON a.notification_id = n.id ORDER BY n.id, a.attempt`).all()).results;
  assert.deepEqual(attempts, [{ status: 'failed', attempt: 1, result: 'permanent' }, { status: 'unknown', attempt: 1, result: 'unknown' }]);
});
