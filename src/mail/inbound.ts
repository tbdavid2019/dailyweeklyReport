import PostalMime, { addressParser } from 'postal-mime';
import { businessDate, isDate } from '../calendar';
import { AppError, normalizeEmail, randomToken, sha256 } from '../db';
import { appTimezone, type Env } from '../env';
import { applyIntents, type Actor } from '../reports';
import { isMailbox } from './smtp';

const maxRawSize = 512 * 1024;
const processingLeaseMs = 5 * 60_000;
const confirmationLifetimeMs = 48 * 60 * 60_000;

export function reportReplyDate(recipient: string, domain?: string): string | null | undefined {
  if (!domain) return undefined;
  const match = /^report(?:\+([^@]+))?@([^@]+)$/.exec(normalizeEmail(recipient));
  if (!match || match[2] !== domain.toLowerCase()) return undefined;
  if (!match[1]) return null;
  return isDate(match[1]) ? match[1] : undefined;
}

interface HeaderField { key: string; value: string }

export function qualifiesCompanySender(env: Pick<Env, 'TRUST_COMPANY_MAILBOX_AUTH' | 'COMPANY_MAIL_DOMAIN'>, sender: string, headers: HeaderField[]): boolean {
  const domain = env.COMPANY_MAIL_DOMAIN?.trim().toLowerCase();
  if (env.TRUST_COMPANY_MAILBOX_AUTH !== 'true' || !domain || !isMailbox(sender) || !sender.endsWith(`@${domain}`)) return false;
  const from = headers.filter(header => header.key.trim() === 'from');
  if (from.length !== 1 || from[0].key !== 'from') return false;
  const addresses = addressParser(from[0].value);
  if (addresses.length !== 1 || !addresses[0].address || normalizeEmail(addresses[0].address) !== sender) return false;
  // Email Routing prepends its result when Cloudflare is the receiving MX.
  // Deliberately accept only unambiguous fields in the subset used by this policy.
  const firstResult = headers.find(header => header.key.trim() === 'authentication-results');
  const result = firstResult?.key === 'authentication-results' ? firstResult.value : undefined;
  if (!result) return false;
  const cleaned = result.replace(/\([^()]*\)/g, ' ');
  if (/[(),"\\]/.test(cleaned)) return false;
  const [service, ...methods] = cleaned.split(';').map(part => part.trim().toLowerCase());
  if (service !== 'mx.cloudflare.net') return false;
  const dmarc = methods.filter(method => /^dmarc\s*=/.test(method));
  if (dmarc.length !== 1 || !/^dmarc\s*=\s*pass(?:\s|$)/.test(dmarc[0])) return false;
  const fromDomains = [...dmarc[0].matchAll(/(?:^|\s)header\.from\s*=\s*([^\s]+)/g)];
  if (fromDomains.length > 1 || (fromDomains.length === 1 && fromDomains[0][1] !== domain)) return false;
  return methods.some(method => {
    if (!/^spf\s*=\s*pass(?:\s|$)/.test(method)) return false;
    const identities = [...method.matchAll(/(?:^|\s)smtp\.mailfrom\s*=\s*([^\s]+)/g)];
    return identities.length === 1 && identities[0][1] === sender;
  });
}

interface InboundRow {
  id: number;
  user_id: number;
  reply_date: string | null;
  received_date: string;
  received_at: string;
  raw_content: string;
  attempts: number;
  reference_version: number;
  confirmation_recipient: string;
}

export async function receiveMail(message: ForwardableEmailMessage, env: Env): Promise<void> {
  const received = new Date();
  const sender = normalizeEmail(message.from);
  const replyDate = reportReplyDate(message.to, env.REPORT_REPLY_DOMAIN);
  if (replyDate === undefined || !isMailbox(sender) || message.rawSize > maxRawSize) return;
  const parsed = await PostalMime.parse(message.raw);
  if (parsed.headers.some(header => (header.key === 'auto-submitted' && header.value.trim().toLowerCase() !== 'no') ||
    (header.key === 'content-type' && /multipart\/report/i.test(header.value)))) return;
  const fromFields = parsed.headers.filter(header => header.key.trim() === 'from');
  const addresses = fromFields.length === 1 && fromFields[0].key === 'from' ? addressParser(fromFields[0].value) : [];
  const author = addresses.length === 1 && addresses[0].address ? normalizeEmail(addresses[0].address) : null;
  // A forwarded author can receive a confirmation at the registered address.
  // Only the qualified envelope sender is allowed to bypass that confirmation.
  const identity = author && isMailbox(author) ? author : sender;
  const user = await env.DB.prepare('SELECT id, email FROM users WHERE email = ? AND is_active = 1')
    .bind(identity).first<{ id: number; email: string }>();
  if (!user) return;
  const rawContent = parsed.text;
  if (!rawContent?.trim()) return;
  const receivedDate = businessDate(appTimezone(env), received);
  const messageId = parsed.messageId?.trim();
  const key = await sha256(messageId && /^<[^<>\s]+@[^<>\s]+>$/.test(messageId)
    ? `id:${messageId}` : `content:${replyDate || receivedDate}\n${rawContent}`);
  const at = received.toISOString();
  const trusted = identity === sender && qualifiesCompanySender(env, sender, parsed.headers);
  const token = trusted ? null : randomToken();
  const hash = token ? await sha256(token) : null;
  const expires = token ? new Date(received.getTime() + confirmationLifetimeMs).toISOString() : null;
  const insert = env.DB.prepare(`INSERT INTO inbound_mail
    (user_id, mail_key, reply_date, received_date, received_at, raw_content, status, confirmation_hash,
      confirmation_expires_at, confirmation_recipient, next_attempt_at, reference_version)
    SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, email, ?, COALESCE((SELECT version FROM reports WHERE user_id = users.id AND report_date = ?), 0)
    FROM users WHERE id = ? AND is_active = 1 AND email = ?
      AND (? = 1 OR (SELECT COUNT(*) FROM inbound_mail WHERE user_id = users.id AND status = 'confirm'
        AND confirmation_expires_at > ?) < 5)
    ON CONFLICT(user_id, mail_key) DO UPDATE SET reply_date=excluded.reply_date, received_date=excluded.received_date,
      received_at=excluded.received_at, raw_content=excluded.raw_content, status=excluded.status,
      confirmation_hash=excluded.confirmation_hash, confirmation_expires_at=excluded.confirmation_expires_at,
      confirmation_recipient=excluded.confirmation_recipient, next_attempt_at=excluded.next_attempt_at,
      attempts=0, result_json=NULL, last_error=NULL, reference_version=excluded.reference_version
      WHERE inbound_mail.status = 'failed' OR
        (inbound_mail.status = 'confirm' AND inbound_mail.confirmation_expires_at <= ?)`)
    .bind(key, replyDate, receivedDate, at, rawContent, trusted ? 'pending' : 'confirm', hash, expires, at,
      replyDate || receivedDate, user.id, user.email, trusted ? 1 : 0, at, at);
  if (token) {
    if (!env.APP_BASE_URL) throw new AppError(503, '請設定登入網站網址');
    const url = new URL('/confirm-inbound', env.APP_BASE_URL);
    url.searchParams.set('token', token);
    const payload = JSON.stringify({ subject: '[日報回報] 請登入確認郵件 | Confirm your daily report reply',
      text: `請登入後確認這封日報郵件。連結有效期為 48 小時。\nSign in and confirm your reply within 48 hours.\n${url.href}` });
    await env.DB.batch([insert, env.DB.prepare(`INSERT INTO notifications (notice_key, stage, recipient, due_at, next_attempt_at, payload_json, status)
      SELECT 'inbound-confirm:' || id, 'confirm', confirmation_recipient, ?, ?, ?, 'pending'
      FROM inbound_mail WHERE user_id = ? AND mail_key = ? AND confirmation_hash = ?
      ON CONFLICT(notice_key) DO UPDATE SET recipient=excluded.recipient, due_at=excluded.due_at,
        next_attempt_at=excluded.next_attempt_at, payload_json=excluded.payload_json, status='pending', attempts=0, last_error=NULL
        WHERE notifications.status <> 'sending'`)
      .bind(at, at, payload, user.id, key, hash)]);
    return;
  }
  await insert.run();
}

export async function confirmInbound(env: Env, token: string, actor: Actor): Promise<void> {
  if (!/^[a-zA-Z0-9_-]{20,128}$/.test(token)) throw new AppError(404, '確認連結無效或已到期');
  const hash = await sha256(token);
  const at = new Date().toISOString();
  const row = await env.DB.prepare(`UPDATE inbound_mail SET status = 'pending', next_attempt_at = ?, confirmation_hash = NULL,
    confirmation_expires_at = NULL WHERE user_id = ? AND status = 'confirm' AND confirmation_hash = ?
    AND confirmation_recipient = ? AND confirmation_expires_at > ?
    AND EXISTS (SELECT 1 FROM users WHERE id = inbound_mail.user_id AND is_active = 1 AND email = inbound_mail.confirmation_recipient)
    RETURNING id`).bind(at, actor.id, hash, actor.email, at).first<{ id: number }>();
  if (!row) throw new AppError(404, '確認連結無效或已到期');
  await processInbound(env, row.id);
}

export async function processInbound(env: Env, targetId?: number): Promise<void> {
  const at = new Date().toISOString();
  const rows = targetId === undefined
    ? (await env.DB.prepare(`SELECT id FROM inbound_mail WHERE status IN ('pending','retry','processing') AND next_attempt_at <= ?
        ORDER BY next_attempt_at, id LIMIT 10`).bind(at).all<{ id: number }>()).results
    : [{ id: targetId }];
  for (const { id } of rows) {
    const now = new Date();
    const exhausted = await env.DB.prepare(`UPDATE inbound_mail SET status = 'failed', last_error = '郵件處理重試次數已達上限'
      WHERE id = ? AND status = 'processing' AND attempts >= 8 AND next_attempt_at <= ? RETURNING *`)
      .bind(id, now.toISOString()).first<InboundRow>();
    if (exhausted) {
      await receiptNotice(env, exhausted, 'failed', '郵件處理重試次數已達上限，請重新提交。\nWe could not process your email after repeated attempts. Please submit it again.').run();
      continue;
    }
    const row = await env.DB.prepare(`UPDATE inbound_mail SET status = 'processing', attempts = attempts + 1, next_attempt_at = ?
      WHERE id = ? AND status IN ('pending','retry','processing') AND attempts < 8 AND next_attempt_at <= ? RETURNING *`)
      .bind(new Date(now.getTime() + processingLeaseMs).toISOString(), id, now.toISOString()).first<InboundRow>();
    if (!row) continue;
    const actor = await env.DB.prepare('SELECT id, name, email, role, is_pm, display_timezone FROM users WHERE id = ? AND email = ? AND is_active = 1')
      .bind(row.user_id, row.confirmation_recipient).first<Actor>();
    if (!actor) {
      await env.DB.prepare(`UPDATE inbound_mail SET status = 'failed', last_error = ? WHERE id = ? AND status = 'processing' AND attempts = ?`)
        .bind('登記信箱已變更或停用', id, row.attempts).run();
      continue;
    }
    let result;
    try {
      result = await applyIntents(env, actor, {
        text: row.raw_content, requestId: `inbound:${id}`, replyDate: row.reply_date,
        receivedDate: row.received_date, receivedAt: row.received_at,
        referenceVersion: row.reference_version,
      }, 'email');
    } catch (error) {
      const retryable = !(error instanceof AppError) || ('retryable' in error ? error.retryable === true : error.status >= 500);
      const retry = retryable && row.attempts < 8;
      const next = new Date(Date.now() + Math.min(360, 2 ** row.attempts) * 60_000).toISOString();
      const lastError = retryable ? '郵件處理暫時失敗' : '郵件處理失敗';
      const update = env.DB.prepare(`UPDATE inbound_mail SET status = ?, next_attempt_at = ?, last_error = ?
        WHERE id = ? AND status = 'processing' AND attempts = ?`)
        .bind(retry ? 'retry' : 'failed', next, lastError, id, row.attempts);
      if (retry) await update.run();
      else await env.DB.batch([update, receiptNotice(env, row, 'failed', `${lastError}，請重新提交。\nWe could not process your email. Please submit it again.`)]);
      continue;
    }
    const text = result.map(item => [item.date, item.message, item.messageEn,
      item.version ? `第 ${item.version} 版 / Version ${item.version}` : undefined].filter(Boolean).join('\n')).join('\n\n')
      || '未找到可處理的操作。\nNo action was found in this email.';
    await env.DB.batch([
      env.DB.prepare(`UPDATE inbound_mail SET status = 'done', result_json = ?, last_error = NULL
        WHERE id = ? AND status = 'processing' AND attempts = ?`).bind(JSON.stringify(result), id, row.attempts),
      receiptNotice(env, row, 'done', text),
    ]);
  }
}

function receiptNotice(env: Env, row: InboundRow, status: 'done' | 'failed', text: string) {
  const at = new Date().toISOString();
  const payload = JSON.stringify({ subject: '[日報回報] 郵件處理結果 | Daily report email result', text });
  return env.DB.prepare(`INSERT INTO notifications (notice_key, stage, recipient, due_at, next_attempt_at, payload_json, status)
    SELECT 'inbound-receipt:' || id, 'receipt', confirmation_recipient, ?, ?, ?, 'pending' FROM inbound_mail
    WHERE id = ? AND status = ? AND attempts = ?
    ON CONFLICT(notice_key) DO UPDATE SET due_at=excluded.due_at, next_attempt_at=excluded.next_attempt_at,
      payload_json=excluded.payload_json, status='pending', attempts=0, last_error=NULL
      WHERE notifications.status <> 'sending'`)
    .bind(at, at, payload, row.id, status, row.attempts);
}
