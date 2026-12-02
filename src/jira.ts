import { AppError, normalizeEmail } from './db';
import type { Env } from './env';

interface Credential {
  user_id: number;
  site: string;
  account_email: string;
  ciphertext: string;
}

export interface JiraIssue {
  title: string | null;
  status: string | null;
  dueDate: string | null;
  lookedUpAt: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const ticketPattern = /^[A-Z][A-Z0-9_]+-[1-9]\d*$/;

function jiraOrigin(configured: string | undefined): string | null {
  try {
    const url = new URL(configured ?? '');
    return url.protocol === 'https:' && !url.username && !url.password &&
      url.pathname === '/' && !url.search && !url.hash ? url.origin : null;
  } catch {
    return null;
  }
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

export async function saveJira(env: Env, userId: number, email: string, token: string): Promise<void> {
  const origin = jiraOrigin(env.JIRA_BASE_URL);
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
  const origin = jiraOrigin(env.JIRA_BASE_URL);
  if (!origin) return () => Promise.resolve(null);
  const credentials = await env.DB.prepare(`SELECT user_id, site, account_email, ciphertext
    FROM jira_credentials WHERE user_id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify([...new Set(authors)])).all<Credential>();
  const key = credentials.results.length && env.JIRA_CREDENTIAL_KEY ? await credentialKey(env.JIRA_CREDENTIAL_KEY) : null;
  const personal = new Map<number, string | null>();
  await Promise.all(credentials.results.map(async row => {
    personal.set(row.user_id, await authorAuthorization(row, origin, key));
  }));
  const shared = env.JIRA_SHARED_EMAIL && env.JIRA_SHARED_API_TOKEN
    ? authorization(env.JIRA_SHARED_EMAIL, env.JIRA_SHARED_API_TOKEN) : null;
  const cache = new Map<string, Promise<JiraIssue | null>>();

  return (author: number, issue: string): Promise<JiraIssue | null> => {
    const auth = personal.has(author) ? personal.get(author) : shared;
    if (!auth || !ticketPattern.test(issue)) return Promise.resolve(null);
    const cacheKey = `${auth} ${issue}`;
    const cached = cache.get(cacheKey);
    if (cached) return cached;
    const lookup = fetchIssue(origin, issue, auth);
    cache.set(cacheKey, lookup);
    return lookup;
  };
}
