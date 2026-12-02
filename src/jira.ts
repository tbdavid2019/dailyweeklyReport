import { AppError, normalizeEmail } from './db';
import type { Env } from './env';

interface Credential {
  user_id: number;
  site: string;
  account_email: string;
  ciphertext: string;
}

export interface JiraSettings {
  personalUrl: string | null;
  effectiveUrl: string | null;
  source: 'personal' | 'global' | 'environment' | 'unset';
  configured: boolean;
  staleCredentials: boolean;
  email?: string;
}

interface JiraTarget { origin: string | null; source: JiraSettings['source'] }

export interface JiraIssue {
  title: string | null;
  status: string | null;
  dueDate: string | null;
  lookedUpAt: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const ticketPattern = /^[A-Z][A-Z0-9_]+-[1-9]\d*$/;

export function jiraIssueKeys(value: string): string[] {
  return [...new Set(value.match(/\b[A-Z][A-Z0-9_]+-[1-9]\d*\b/g) ?? [])];
}

function jiraOrigin(configured: string | undefined): string | null {
  try {
    const url = new URL(configured ?? '');
    return url.protocol === 'https:' && !url.username && !url.password &&
      url.pathname === '/' && !url.search && !url.hash ? url.origin : null;
  } catch {
    return null;
  }
}

function canonicalJiraOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const origin = jiraOrigin(value.trim());
  if (!origin) throw new AppError(400, 'Jira 網址格式錯誤，請輸入 HTTPS 網址，例如 https://company.atlassian.net。');
  return origin;
}

async function personalJiraOrigin(env: Env, userId: number): Promise<string | null> {
  const row = await env.DB.prepare('SELECT base_url FROM jira_user_settings WHERE user_id = ?')
    .bind(userId).first<{ base_url: string | null }>();
  return row?.base_url ?? null;
}

async function globalJiraOrigin(env: Env): Promise<string | null> {
  const row = await env.DB.prepare('SELECT base_url FROM jira_settings WHERE id = 1').first<{ base_url: string | null }>();
  return row?.base_url ?? null;
}

async function jiraTarget(env: Env, userId: number): Promise<JiraTarget> {
  const personal = await personalJiraOrigin(env, userId);
  if (personal) return { origin: personal, source: 'personal' };
  const global = await globalJiraOrigin(env);
  if (global) return { origin: global, source: 'global' };
  const environment = jiraOrigin(env.JIRA_BASE_URL);
  return { origin: environment, source: environment ? 'environment' : 'unset' };
}

export async function savePersonalJiraUrl(env: Env, userId: number, value: unknown): Promise<void> {
  const origin = value === null || value === '' ? null : canonicalJiraOrigin(value);
  if (origin) {
    await env.DB.prepare(`INSERT INTO jira_user_settings(user_id, base_url, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET base_url = excluded.base_url, updated_at = excluded.updated_at`)
      .bind(userId, origin, new Date().toISOString()).run();
  } else {
    await env.DB.prepare('DELETE FROM jira_user_settings WHERE user_id = ?').bind(userId).run();
  }
}

export async function jiraSettings(env: Env, userId: number): Promise<JiraSettings> {
  const [target, personalUrl, row] = await Promise.all([
    jiraTarget(env, userId), personalJiraOrigin(env, userId),
    env.DB.prepare('SELECT site, account_email FROM jira_credentials WHERE user_id = ?').bind(userId).first<{ site: string; account_email: string }>(),
  ]);
  return {
    personalUrl, effectiveUrl: target.origin, source: target.source,
    configured: Boolean(row && row.site === target.origin), staleCredentials: Boolean(row && row.site !== target.origin),
    ...(row ? { email: row.account_email } : {}),
  };
}

export async function globalJiraSettings(env: Env): Promise<{ baseUrl: string | null }> {
  return { baseUrl: await globalJiraOrigin(env) };
}

export async function saveGlobalJiraUrl(env: Env, value: unknown): Promise<{ baseUrl: string | null }> {
  const origin = value === null || value === '' ? null : canonicalJiraOrigin(value);
  await env.DB.prepare(`INSERT INTO jira_settings(id, base_url, updated_at) VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET base_url = excluded.base_url, updated_at = excluded.updated_at`)
    .bind(origin, new Date().toISOString()).run();
  return { baseUrl: origin };
}

async function credentialKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(secret));
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

function encodeBytes(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
}

function decodeBytes(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value), byte => byte.charCodeAt(0));
}

function associatedData(userId: number, origin: string, email: string) {
  return encoder.encode(JSON.stringify([userId, origin, email]));
}

export async function saveJira(env: Env, userId: number, email: string, token: string, configuredSite?: string | null): Promise<void> {
  const origin = configuredSite === undefined ? (await jiraTarget(env, userId)).origin : configuredSite;
  if (!origin || !env.JIRA_CREDENTIAL_KEY) throw new AppError(503, 'Jira 連線尚未設定');
  if (typeof email !== 'string' || typeof token !== 'string') throw new AppError(400, 'Jira 憑證格式錯誤');
  email = normalizeEmail(email);
  if (email.length > 254 || !/^[^\s@:\x00-\x1f\x7f]+@[^\s@:\x00-\x1f\x7f]+$/.test(email) ||
      !/^[\x21-\x7e]{1,4096}$/.test(token)) throw new AppError(400, 'Jira 憑證格式錯誤');

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await credentialKey(env.JIRA_CREDENTIAL_KEY);
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: associatedData(userId, origin, email) }, key, encoder.encode(token),
  );
  await env.DB.prepare(`INSERT INTO jira_credentials(user_id, site, account_email, ciphertext, updated_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET site = excluded.site,
      account_email = excluded.account_email, ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`)
    .bind(userId, origin, email, `v1.${encodeBytes(iv)}.${encodeBytes(new Uint8Array(encrypted))}`, new Date().toISOString()).run();
}

export async function removeJira(env: Env, userId: number): Promise<void> {
  await env.DB.prepare('DELETE FROM jira_credentials WHERE user_id = ?').bind(userId).run();
}

export async function jiraStatus(env: Env, userId: number): Promise<{ configured: boolean; email?: string }> {
  const row = await env.DB.prepare('SELECT account_email FROM jira_credentials WHERE user_id = ?')
    .bind(userId).first<{ account_email: string }>();
  return row ? { configured: true, email: row.account_email } : { configured: false };
}

function authorization(email: string, token: string): string {
  return `Basic ${encodeBytes(encoder.encode(`${email}:${token}`))}`;
}

async function authorAuthorization(row: Credential, origin: string, key: CryptoKey | null): Promise<string | null> {
  if (!key || row.site !== origin) return null;
  try {
    const [version, nonce, ciphertext] = row.ciphertext.split('.');
    if (version !== 'v1' || !nonce || !ciphertext) return null;
    const token = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: decodeBytes(nonce), additionalData: associatedData(row.user_id, origin, row.account_email),
    }, key, decodeBytes(ciphertext));
    return authorization(row.account_email, decoder.decode(token));
  } catch {
    return null;
  }
}

async function fetchIssue(origin: string, key: string, auth: string): Promise<JiraIssue | null> {
  try {
    const url = new URL(`/rest/api/3/issue/${key}`, origin);
    url.searchParams.set('fields', 'summary,status,duedate');
    const response = await fetch(url, {
      headers: { Authorization: auth, Accept: 'application/json' }, redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const data = await response.json() as { fields?: { summary?: unknown; status?: { name?: unknown }; duedate?: unknown } };
    if (!data?.fields || typeof data.fields.summary !== 'string') return null;
    const { summary, status, duedate } = data.fields;
    return {
      title: summary.replace(/\s+/g, ' ').trim(),
      status: typeof status?.name === 'string' ? status.name.replace(/\s+/g, ' ').trim() : null,
      dueDate: typeof duedate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(duedate) ? duedate : null,
      lookedUpAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export async function jiraLookup(env: Env, authors: Iterable<number>) {
  const ids = [...new Set(authors)];
  const [credentials, personalRows, globalOrigin] = await Promise.all([
    env.DB.prepare(`SELECT user_id, site, account_email, ciphertext FROM jira_credentials
      WHERE user_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all<Credential>(),
    env.DB.prepare(`SELECT user_id, base_url FROM jira_user_settings
      WHERE user_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all<{ user_id: number; base_url: string }>(),
    globalJiraOrigin(env),
  ]);
  const personalSites = new Map(personalRows.results.map(row => [row.user_id, row.base_url]));
  const environmentOrigin = jiraOrigin(env.JIRA_BASE_URL);
  const origins = new Map(ids.map(id => [id, personalSites.get(id) ?? globalOrigin ?? environmentOrigin ?? null]));
  const key = credentials.results.length && env.JIRA_CREDENTIAL_KEY ? await credentialKey(env.JIRA_CREDENTIAL_KEY) : null;
  const personal = new Map<number, string | null>();
  await Promise.all(credentials.results.map(async row => {
    personal.set(row.user_id, await authorAuthorization(row, origins.get(row.user_id) ?? '', key));
  }));
  const shared = env.JIRA_SHARED_EMAIL && env.JIRA_SHARED_API_TOKEN
    ? authorization(env.JIRA_SHARED_EMAIL, env.JIRA_SHARED_API_TOKEN) : null;
  const cache = new Map<string, Promise<JiraIssue | null>>();

  return (author: number, issue: string): Promise<JiraIssue | null> => {
    const origin = origins.get(author);
    const usesSharedOrigin = origin === globalOrigin || origin === environmentOrigin;
    const auth = personal.has(author) ? personal.get(author) : usesSharedOrigin ? shared : null;
    if (!origin || !auth || !ticketPattern.test(issue)) return Promise.resolve(null);
    const cacheKey = `${origin} ${auth} ${issue}`;
    const cached = cache.get(cacheKey);
    if (cached) return cached;
    const lookup = fetchIssue(origin, issue, auth);
    cache.set(cacheKey, lookup);
    return lookup;
  };
}
