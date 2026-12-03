import { deleteCached, getCached, invalidateAuthUser, setCached } from './cache';
import { AppError, emailAddress, randomToken, sha256, text } from './db';
import type { Env } from './env';
import { sendMail } from './mail/smtp';
import type { Actor } from './reports';

export const sessionCookie = 'daily_session';
export const sessionAgeSeconds = 7 * 24 * 3600;
const otpLifetime = 10 * 60 * 1000;
const actorFields = 'u.id, u.name, u.email, u.role, u.is_pm, u.display_timezone';

function authSecret(env: Env): string {
  if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) {
    throw new AppError(503, '登入服務暫時無法使用。');
  }
  return env.AUTH_SECRET;
}

async function otpHash(secret: string, email: string, code: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`${email}\n${code}`));
  return btoa(String.fromCharCode(...new Uint8Array(signature)));
}

function createCode(): string {
  const pool = new Uint32Array(1);
  do crypto.getRandomValues(pool); while (pool[0] >= 4_294_000_000);
  return String(pool[0] % 1_000_000).padStart(6, '0');
}

export async function rateLimit(env: Env, key: string, limit: number, now: number): Promise<boolean> {
  const row = await env.DB.prepare(`INSERT INTO otp_rate_limits(request_key, requests, expires_at) VALUES (?, 1, ?)
    ON CONFLICT(request_key) DO UPDATE SET
      requests = CASE WHEN expires_at <= ? THEN 1 ELSE requests + 1 END,
      expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END
    WHERE expires_at <= ? OR requests < ? RETURNING requests`)
    .bind(await sha256(key), now + otpLifetime, now, now, now, limit).first();
  return row !== null;
}

export async function requestOtp(env: Env, emailInput: unknown, ip?: string): Promise<void> {
  const email = emailAddress(emailInput);
  const secret = authSecret(env);
  const now = Date.now();
  if (ip && !await rateLimit(env, `request-ip:${ip}`, 30, now)) throw new AppError(429, '請稍後再請求驗證碼。');
  if (!await rateLimit(env, `request-email:${email}`, 3, now)) return;
  const actor = await env.DB.prepare('SELECT id FROM users WHERE email = ? AND is_active = 1').bind(email).first<{ id: number }>();
  if (!actor) return;
  const code = createCode();
  const hash = await otpHash(secret, email, code);
  const challenge = await env.DB.prepare(`INSERT INTO otp_challenges(user_id,email,code_hash,created_at,expires_at)
    SELECT id,email,?,?,? FROM users WHERE id = ? AND email = ? AND is_active = 1
    AND NOT EXISTS (SELECT 1 FROM otp_challenges WHERE user_id = users.id AND created_at > ?)
    RETURNING id`).bind(hash, now, now + otpLifetime, actor.id, email, now - 45_000).first<{ id: number }>();
  if (!challenge) return;
  try {
    const minutes = otpLifetime / 60_000;
    await sendMail(env, { to: email, subject: 'Daily Report Agents 登入驗證碼 | Sign-in code',
      text: `你的登入驗證碼是 ${code}。有效期限為 ${minutes} 分鐘。\nYour sign-in code is ${code}. It expires in ${minutes} minutes.` });
  } catch (error) {
    console.warn('otp_delivery_failed', { challengeId: challenge.id, type: error instanceof Error ? error.constructor.name : 'unknown' });
  }
}

export async function verifyOtp(env: Env, emailInput: unknown, codeInput: unknown, ip?: string): Promise<string> {
  const email = emailAddress(emailInput);
  if (typeof codeInput !== 'string' || !/^\d{6}$/.test(codeInput)) throw new AppError(400, '請輸入六位數驗證碼。');
  const secret = authSecret(env);
  const now = Date.now();
  if (ip && !await rateLimit(env, `verify-ip:${ip}`, 60, now)) throw new AppError(429, '請稍後再驗證。');
  const hash = await otpHash(secret, email, codeInput);
  const token = randomToken();
  const tokenHash = await sha256(token);
  const [, session] = await env.DB.batch([
    env.DB.prepare(`UPDATE otp_challenges SET attempts = attempts + 1,
      consumed_at = CASE WHEN code_hash = ? THEN ? ELSE consumed_at END,
      session_hash = CASE WHEN code_hash = ? THEN ? ELSE session_hash END
      WHERE id = (SELECT c.id FROM otp_challenges c JOIN users u ON u.id = c.user_id
        WHERE c.email = ? AND u.email = c.email AND u.is_active = 1 ORDER BY c.id DESC LIMIT 1)
      AND consumed_at IS NULL AND expires_at > ? AND attempts < 5`)
      .bind(hash, now, hash, tokenHash, email, now),
    env.DB.prepare(`INSERT INTO sessions(token_hash,user_id,email,expires_at)
      SELECT ?,user_id,email,? FROM otp_challenges WHERE session_hash = ? RETURNING user_id`)
      .bind(tokenHash, now + sessionAgeSeconds * 1000, tokenHash),
  ]);
  if (!session.results.length) throw new AppError(401, '驗證碼錯誤或已失效，請重新取得。');
  return token;
}

export async function authenticate(env: Env, bearer?: string, cookie?: string): Promise<{ actor: Actor; channel: 'web' | 'api' } | null> {
  if (bearer !== undefined) {
    const token = /^Bearer (dr_[A-Za-z0-9_-]{43})$/i.exec(bearer)?.[1];
    if (!token) return null;
    const tokenHash = await sha256(token);
    const cacheKey = `api:${tokenHash}`;
    const hit = getCached<{ actor: Actor; channel: 'api' }>(env, 'auth', cacheKey);
    if (hit) return hit;
    const actor = await env.DB.prepare(`SELECT ${actorFields} FROM api_tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = ? AND t.revoked_at IS NULL AND u.is_active = 1`).bind(tokenHash).first<Actor>();
    if (!actor) return null;
    const identity = { actor, channel: 'api' as const };
    setCached(env, 'auth', cacheKey, identity, 20_000);
    return identity;
  }
  if (!cookie || !/^[A-Za-z0-9_-]{43}$/.test(cookie)) return null;
  const sessionHash = await sha256(cookie);
  const cacheKey = `web:${sessionHash}`;
  const hit = getCached<{ actor: Actor; channel: 'web' }>(env, 'auth', cacheKey);
  if (hit) return hit;
  const now = Date.now();
  const row = await env.DB.prepare(`SELECT ${actorFields}, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND s.email = u.email AND u.is_active = 1`)
    .bind(sessionHash, now).first<Actor & { expires_at: number }>();
  if (!row) return null;
  const { expires_at: expiresAt, ...actor } = row;
  const ttl = Math.min(20_000, expiresAt - now);
  const identity = { actor, channel: 'web' as const };
  if (ttl > 0) setCached(env, 'auth', cacheKey, identity, ttl);
  return identity;
}

export async function endSession(env: Env, token: string | undefined): Promise<void> {
  if (token) {
    const tokenHash = await sha256(token);
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    deleteCached(env, 'auth', `web:${tokenHash}`);
  }
}

export async function listTokens(env: Env, actor: Actor) {
  return (await env.DB.prepare('SELECT id,label,created_at,revoked_at FROM api_tokens WHERE user_id = ? ORDER BY id DESC')
    .bind(actor.id).all()).results;
}

export async function createToken(env: Env, actor: Actor, labelInput: unknown): Promise<string> {
  const label = text(labelInput, 'Token 名稱', 100);
  const token = `dr_${randomToken()}`;
  await env.DB.prepare('INSERT INTO api_tokens(user_id,token_hash,label) VALUES (?,?,?)')
    .bind(actor.id, await sha256(token), label).run();
  return token;
}

export async function revokeToken(env: Env, actor: Actor, id: number): Promise<void> {
  await env.DB.prepare('UPDATE api_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = ? AND id = ? AND revoked_at IS NULL')
    .bind(actor.id, id).run();
  invalidateAuthUser(env, actor.id);
}

export async function cleanAuth(env: Env, now: Date): Promise<void> {
  const timestamp = now.getTime();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(timestamp),
    env.DB.prepare('DELETE FROM otp_challenges WHERE expires_at <= ?').bind(timestamp),
    env.DB.prepare('DELETE FROM otp_rate_limits WHERE expires_at <= ?').bind(timestamp),
  ]);
}
