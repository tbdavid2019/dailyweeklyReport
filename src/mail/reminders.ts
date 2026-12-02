import { addDays, businessDate, isDate, localInstant } from '../calendar';
import { AppError, normalizeEmail } from '../db';
import { appTimezone, type Env } from '../env';
import { isMailbox, sendMail, SmtpError, type Mail } from './smtp';

type ReminderStage = 'first' | 'second' | 'lead' | 'escalation';
type Stage = ReminderStage | 'receipt' | 'confirm';
interface Settings {
  enabled_from: string | null;
  first_time: string;
  second_time: string;
  lead_time: string;
  escalation_time: string;
  escalation_email: string | null;
}
interface CalendarDay { date: string; is_workday: number }
interface ReminderSlot { stage: ReminderStage; reportDate: string; scheduledDate: string }
interface MissingReport {
  id: number;
  name: string;
  email: string;
  project_name: string;
  escalation_email: string | null;
  lead_email: string | null;
}
interface PlannedNotice {
  key: string;
  stage: ReminderStage;
  recipient: string | null;
  reportDate: string;
  userId: number | null;
  dueAt: string;
  mail: Omit<Mail, 'to'>;
}
interface QueueRow {
  id: number;
  stage: Stage;
  user_id: number | null;
  report_date: string | null;
  recipient: string | null;
  attempts: number;
  due_at: string;
  notice_key: string;
  payload_json: string;
}

export function reminderSlots(days: readonly CalendarDay[]): ReminderSlot[] {
  const slots: ReminderSlot[] = [];
  let lastDate: string | undefined;
  let previous: string | undefined;
  let older: string | undefined;
  for (const day of days) {
    if (lastDate && addDays(lastDate, 1) !== day.date) {
      previous = undefined;
      older = undefined;
    }
    lastDate = day.date;
    if (!day.is_workday) continue;
    slots.push({ stage: 'first', reportDate: day.date, scheduledDate: day.date });
    if (previous) {
      slots.push({ stage: 'second', reportDate: previous, scheduledDate: day.date });
      slots.push({ stage: 'lead', reportDate: previous, scheduledDate: day.date });
    }
    if (older) slots.push({ stage: 'escalation', reportDate: older, scheduledDate: day.date });
    older = previous;
    previous = day.date;
  }
  return slots;
}

async function settings(env: Env): Promise<Settings> {
  const row = await env.DB.prepare('SELECT * FROM report_settings WHERE id = 1').first<Settings>();
  if (!row) throw new AppError(503, '通知設定未初始化');
  return row;
}

async function calendarUntil(env: Env, end: string, lowerBound?: string): Promise<CalendarDay[]> {
  const sql = lowerBound
    ? 'SELECT date, is_workday FROM calendar_days WHERE date BETWEEN ? AND ? ORDER BY date'
    : `SELECT date, is_workday FROM calendar_days WHERE date BETWEEN COALESCE((SELECT date FROM calendar_days
        WHERE is_workday = 1 AND date < ? ORDER BY date DESC LIMIT 1 OFFSET 1), '0000-00-00') AND ? ORDER BY date`;
  return (await env.DB.prepare(sql).bind(lowerBound ?? end, end).all<CalendarDay>()).results;
}

async function missingReports(env: Env, dates: string[]): Promise<Map<string, MissingReport[]>> {
  const grouped = new Map<string, MissingReport[]>();
  if (!dates.length) return grouped;
  const rows = (await env.DB.prepare(`SELECT c.date, u.id, u.name, u.email, p.name AS project_name, p.escalation_email, lead.email AS lead_email
    FROM json_each(?) dates JOIN calendar_days c ON c.date = dates.value AND c.is_workday = 1
    JOIN team_memberships m ON m.effective_from <= c.date AND (m.effective_to IS NULL OR m.effective_to > c.date)
    JOIN users u ON u.id = m.user_id AND u.is_active = 1 JOIN projects p ON p.id = m.project_id
    LEFT JOIN team_leads l ON l.team_id = m.team_id AND l.effective_from <= c.date AND (l.effective_to IS NULL OR l.effective_to > c.date)
    LEFT JOIN users lead ON lead.id = l.user_id AND lead.is_active = 1
    LEFT JOIN reports r ON r.user_id = u.id AND r.report_date = c.date
    LEFT JOIN leave_days d ON d.user_id = u.id AND d.business_date = c.date
    WHERE r.id IS NULL AND COALESCE(d.minutes, 0) < 480
    ORDER BY c.date, p.name, u.name, u.id`).bind(JSON.stringify(dates)).all<MissingReport & { date: string }>()).results;
  for (const row of rows) {
    const group = grouped.get(row.date);
    if (group) group.push(row);
    else grouped.set(row.date, [row]);
  }
  return grouped;
}

function usableAddress(email: string | null): string | null {
  if (!email) return null;
  const address = normalizeEmail(email);
  return isMailbox(address) ? address : null;
}

async function previousWorkday(env: Env, date: string): Promise<string | null> {
  const prior = await env.DB.prepare(`SELECT date FROM calendar_days WHERE date < ? AND is_workday = 1
    ORDER BY date DESC LIMIT 1`).bind(date).first<{ date: string }>();
  if (!prior) return null;
  const days = await env.DB.prepare('SELECT count(*) AS count FROM calendar_days WHERE date >= ? AND date < ?')
    .bind(prior.date, date).first<{ count: number }>();
  return days?.count === (Date.parse(date) - Date.parse(prior.date)) / 86_400_000 ? prior.date : null;
}

async function previousSummary(env: Env, date: string, userId: number): Promise<string | null> {
  const prior = await previousWorkday(env, date);
  if (!prior) return null;
  return env.DB.prepare('SELECT summary_content FROM reports WHERE user_id = ? AND report_date = ?')
    .bind(userId, prior).first<string>('summary_content');
}

function reminderMail(env: Env, stage: ReminderStage, date: string, member: MissingReport, summary?: string | null): Omit<Mail, 'to'> {
  if (stage === 'lead') return {
    subject: `[缺交日報 | Missing daily report] ${date}`,
    text: `${member.name} 尚未提交 ${date} 的日報。\n${member.name} has not submitted a daily report for ${date}.\n專案 / Project: ${member.project_name}`,
  };
  return {
    subject: `${stage === 'first' ? '[日報回報 | Daily report]' : '[補交提醒 | Daily report overdue]'} ${date.slice(5).replace('-', '/')} - ${member.name}`,
    text: [
      `${member.name}，請用登記信箱按「回覆」，在引用內容上方填寫 ${date} 的工作日報。回覆地址已帶入日報日期。`,
      '請在回信正文填寫你實際完成的工作，例如：\n- 修正登入逾時（APP-123），已通過測試。\n- 完成需求討論，整理待確認項目。',
      '若收到確認信，請點連結登入並按「確認回信」。請以「郵件處理結果」為準，成功後也可在日報工作台查到。',
      `Using your registered mailbox, select Reply and enter your work for ${date} above the quoted message. Keep the date in the reply address.\nExample: Fixed the login timeout (APP-123) and confirmed the fix in testing.\nIf you receive a confirmation email, sign in and confirm the reply. Check the processing result email or the workbench to verify submission.`,
      ...(summary ? [`前一工作日摘要 / Previous workday summary\n${summary}`] : []),
    ].join('\n\n'),
    replyTo: env.REPORT_REPLY_DOMAIN ? `report+${date}@${env.REPORT_REPLY_DOMAIN}` : undefined,
  };
}

export function groupEscalations(missing: readonly MissingReport[], fallback: string | null): Map<string | null, MissingReport[]> {
  const groups = new Map<string | null, MissingReport[]>();
  for (const member of missing) {
    const recipient = usableAddress(member.escalation_email) || usableAddress(fallback);
    const group = groups.get(recipient);
    if (group) group.push(member);
    else groups.set(recipient, [member]);
  }
  return groups;
}

function escalationMail(date: string, members: MissingReport[]): Omit<Mail, 'to'> {
  const projects = new Map<string, string[]>();
  for (const member of members) {
    const names = projects.get(member.project_name);
    if (names) names.push(member.name);
    else projects.set(member.project_name, [member.name]);
  }
  return {
    subject: `[缺交日報彙整 | Missing daily reports] ${date}`,
    text: `${date} 仍待提交的日報 / Daily reports still due\n\n${[...projects].sort(([a], [b]) => a.localeCompare(b, 'zh-TW'))
      .map(([project, names]) => `${project}\n${names.map(name => `- ${name}`).join('\n')}`).join('\n\n')}`,
  };
}

function plan(env: Env, config: Settings, slot: ReminderSlot, missing: MissingReport[], summaries?: Map<number, string>): PlannedNotice[] {
  const { stage, reportDate, scheduledDate } = slot;
  const dueAt = localInstant(scheduledDate, config[`${stage}_time`], appTimezone(env)).toISOString();
  if (stage === 'escalation') {
    return [...groupEscalations(missing, config.escalation_email)].map(([recipient, members]) => ({
      key: `${stage}:${reportDate}:${recipient || '-'}`, stage, reportDate, recipient, userId: null, dueAt,
      mail: escalationMail(reportDate, members),
    }));
  }
  return missing.map(member => ({
    key: `${stage}:${reportDate}:${member.id}`, stage, reportDate, recipient: usableAddress(stage === 'lead' ? member.lead_email : member.email),
    userId: member.id, dueAt, mail: reminderMail(env, stage, reportDate, member, summaries?.get(member.id)),
  }));
}

async function enqueueReminders(env: Env, config: Settings, today: string) {
  if (!config.enabled_from || config.enabled_from > today) return;
  const catchupFrom = addDays(today, -14);
  const scanFrom = config.enabled_from > catchupFrom ? config.enabled_from : catchupFrom;
  const days = await calendarUntil(env, today, addDays(scanFrom, -7));
  const slots = reminderSlots(days).filter(slot => slot.scheduledDate >= scanFrom);
  const queue: D1PreparedStatement[] = [];
  const existing = new Set((await env.DB.prepare(`SELECT DISTINCT stage, report_date FROM notifications
    WHERE report_date >= ?`).bind(scanFrom).all<{ stage: string; report_date: string }>()).results
    .map(row => `${row.stage}:${row.report_date}`));
  const unprocessed = slots.filter(slot => slot.scheduledDate === today || !existing.has(`${slot.stage}:${slot.reportDate}`));
  const byDate = await missingReports(env, [...new Set(unprocessed.map(slot => slot.reportDate))]);
  for (const slot of unprocessed) {
    const missing = byDate.get(slot.reportDate) ?? [];
    const expired = slot.scheduledDate < today;
    for (const notice of plan(env, config, slot, missing)) {
      const error = expired ? '寄送階段已過期' : !notice.recipient ? '缺少可用的收件信箱' : null;
      queue.push(env.DB.prepare(`INSERT INTO notifications (notice_key, user_id, report_date, stage, recipient, due_at, next_attempt_at, status, last_error)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(notice_key) DO UPDATE SET recipient=excluded.recipient,
        due_at=excluded.due_at, next_attempt_at=excluded.next_attempt_at, status=excluded.status, last_error=excluded.last_error
        WHERE notifications.attempts = 0 AND (notifications.status = 'pending' OR
          (notifications.status = 'skipped' AND notifications.recipient IS NULL))`)
        .bind(notice.key, notice.userId, notice.reportDate, notice.stage, notice.recipient, notice.dueAt, notice.dueAt,
          error ? 'skipped' : 'pending', error));
      if (queue.length === 30) await env.DB.batch(queue.splice(0));
    }
  }
  if (queue.length) await env.DB.batch(queue);
}

async function prepareNotice(env: Env, config: Settings, row: QueueRow, now: string, slots: ReminderSlot[]): Promise<Mail | null> {
  if (!row.recipient) return null;
  if (row.stage === 'confirm' || row.stage === 'receipt') {
    const prefix = row.stage === 'confirm' ? 'inbound-confirm:' : 'inbound-receipt:';
    const id = Number(row.notice_key.slice(prefix.length));
    const inbound = await env.DB.prepare(`SELECT i.id FROM inbound_mail i JOIN users u ON u.id = i.user_id AND u.is_active = 1
      AND u.email = i.confirmation_recipient WHERE i.id = ? AND i.confirmation_recipient = ? AND
      ((? = 'receipt' AND i.status IN ('done','failed')) OR (? = 'confirm' AND i.status = 'confirm' AND i.confirmation_expires_at > ?))`)
      .bind(id, row.recipient, row.stage, row.stage, now).first();
    if (!inbound) return null;
    const payload = JSON.parse(row.payload_json) as Pick<Mail, 'subject' | 'text'>;
    return { ...payload, to: row.recipient };
  }
  if (!row.report_date || !config.enabled_from || row.report_date < config.enabled_from) return null;
  if (!slots.some(slot => slot.stage === row.stage && slot.reportDate === row.report_date)) return null;
  const missing = (await missingReports(env, [row.report_date])).get(row.report_date) ?? [];
  if (row.stage === 'escalation') {
    const members = groupEscalations(missing, config.escalation_email).get(row.recipient);
    return members?.length ? { to: row.recipient, ...escalationMail(row.report_date, members) } : null;
  }
  const member = missing.find(candidate => candidate.id === row.user_id);
  if (!member) return null;
  const recipient = usableAddress(row.stage === 'lead' ? member.lead_email : member.email);
  if (!recipient) return null;
  const summary = row.stage === 'first' ? await previousSummary(env, row.report_date, member.id) : null;
  return { to: recipient, ...reminderMail(env, row.stage, row.report_date, member, summary) };
}

async function drainQueue(env: Env, config: Settings, enabled: boolean) {
  const now = new Date();
  const at = now.toISOString();
  const today = businessDate(appTimezone(env), now);
  const dayStart = localInstant(today, '00:00', appTimezone(env)).toISOString();
  const stale = new Date(now.getTime() - 2 * 60_000).toISOString();
  const slots = enabled ? reminderSlots(await calendarUntil(env, today)).filter(slot => slot.scheduledDate === today) : [];
  await env.DB.batch([
    env.DB.prepare(`UPDATE notification_attempts SET finished_at = ?, result = 'unknown' WHERE finished_at IS NULL AND started_at < ?
      AND EXISTS (SELECT 1 FROM notifications n WHERE n.id = notification_id AND n.status = 'sending' AND n.attempts = attempt)`)
      .bind(at, stale),
    env.DB.prepare(`UPDATE notifications SET status = 'unknown', last_error = '寄送中斷，無法確認結果' WHERE status = 'sending'
      AND EXISTS (SELECT 1 FROM notification_attempts a WHERE a.notification_id = notifications.id AND a.attempt = notifications.attempts
        AND a.result = 'unknown')`),
    env.DB.prepare(`UPDATE notifications SET status = 'skipped', last_error = '寄送階段已過期'
      WHERE stage IN ('first','second','lead','escalation') AND status IN ('pending','retry') AND due_at < ?`).bind(dayStart),
  ]);
  const confirmations = (await env.DB.prepare(`SELECT * FROM notifications WHERE stage IN ('confirm','receipt')
    AND status IN ('pending','retry') AND next_attempt_at <= ? AND due_at <= ?
    ORDER BY next_attempt_at, id LIMIT 10`).bind(at, at).all<QueueRow>()).results;
  const reminders = enabled
    ? (await env.DB.prepare(`SELECT * FROM notifications WHERE stage NOT IN ('confirm','receipt')
      AND status IN ('pending','retry') AND next_attempt_at <= ? AND due_at <= ?
      ORDER BY next_attempt_at, id LIMIT 20`).bind(at, at).all<QueueRow>()).results
    : [];
  const rows = [...confirmations, ...reminders];
  for (const row of rows) {
    const mail = await prepareNotice(env, config, row, at, slots);
    if (!mail) {
      await env.DB.prepare(`UPDATE notifications SET status = 'skipped', last_error = '目前已無適用的待寄通知'
        WHERE id = ? AND status IN ('pending','retry') AND attempts = ?`).bind(row.id, row.attempts).run();
      continue;
    }
    const started = new Date().toISOString();
    const attempt = row.attempts + 1;
    const [claim] = await env.DB.batch([
      env.DB.prepare(`UPDATE notifications SET status = 'sending', attempts = ?, recipient = ? WHERE id = ?
        AND status IN ('pending','retry') AND attempts = ? AND recipient IS ? AND due_at = ? AND next_attempt_at <= ? AND due_at <= ?`)
        .bind(attempt, mail.to, row.id, row.attempts, row.recipient, row.due_at, started, started),
      env.DB.prepare(`INSERT INTO notification_attempts (notification_id, attempt, started_at)
        SELECT id, attempts, ? FROM notifications WHERE id = ? AND status = 'sending' AND attempts = ? ON CONFLICT DO NOTHING`)
        .bind(started, row.id, attempt),
    ]);
    if (!claim.meta.changes) continue;
    let status: 'sent' | 'retry' | 'failed' | 'unknown' = 'sent';
    let result = 'accepted';
    let lastError: string | null = null;
    let messageId: string | null = null;
    try {
      messageId = (await sendMail(env, mail)).messageId ?? null;
    } catch (error) {
      result = error instanceof SmtpError ? error.kind : 'unknown';
      lastError = error instanceof SmtpError ? error.message : '無法確認 SMTP 寄送結果';
      status = error instanceof SmtpError && error.kind === 'temporary' && error.providerRejected && attempt < 5
        ? 'retry' : result === 'unknown' ? 'unknown' : 'failed';
    }
    const finished = new Date().toISOString();
    const next = status === 'retry' ? new Date(Date.now() + 2 ** attempt * 60_000).toISOString() : finished;
    await env.DB.batch([
      env.DB.prepare(`UPDATE notification_attempts SET finished_at = ?, result = ?, provider_message_id = ?
        WHERE notification_id = ? AND attempt = ? AND finished_at IS NULL`).bind(finished, result, messageId, row.id, attempt),
      env.DB.prepare(`UPDATE notifications SET status = ?, next_attempt_at = ?, last_error = ?
        WHERE id = ? AND status = 'sending' AND attempts = ?`).bind(status, next, lastError, row.id, attempt),
    ]);
  }
}

export async function runReminders(env: Env): Promise<void> {
  const config = await settings(env);
  const enabled = env.REMINDERS_ENABLED === 'true';
  if (enabled) await enqueueReminders(env, config, businessDate(appTimezone(env)));
  await drainQueue(env, config, enabled);
}

export async function previewReminders(env: Env, date: string): Promise<PlannedNotice[]> {
  if (!isDate(date)) throw new AppError(400, '日期格式無效');
  const config = await settings(env);
  const slots = reminderSlots(await calendarUntil(env, date)).filter(slot => slot.scheduledDate === date);
  const byDate = await missingReports(env, [...new Set(slots.map(slot => slot.reportDate))]);
  const notices: PlannedNotice[] = [];
  for (const slot of slots) {
    const missing = byDate.get(slot.reportDate) ?? [];
    if (slot.stage !== 'first' || !missing.length) {
      notices.push(...plan(env, config, slot, missing));
      continue;
    }
    const prior = await previousWorkday(env, slot.reportDate);
    const summaries = prior ? (await env.DB.prepare('SELECT user_id,summary_content FROM reports WHERE report_date = ?')
      .bind(prior).all<{ user_id: number; summary_content: string }>()).results : [];
    notices.push(...plan(env, config, slot, missing, new Map(summaries.map(row => [row.user_id, row.summary_content]))));
  }
  return notices;
}

export async function testReminder(env: Env, date: string, recipient: string): Promise<void> {
  if (!isMailbox(recipient)) throw new AppError(400, '測試信箱格式無效');
  const notices = await previewReminders(env, date);
  const text = notices.map(notice => `${notice.mail.subject}\n${notice.mail.text}`).join('\n\n') || `${date} 沒有適用的提醒。`;
  try {
    await sendMail(env, { to: recipient, subject: `[催繳測試] ${date}`, text });
  } catch (error) {
    if (!(error instanceof SmtpError)) throw error;
    throw new AppError(502, error.message);
  }
}
