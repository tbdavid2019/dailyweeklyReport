import { cached, deleteCached, deleteCachedPrefix, invalidateNamespace } from './cache';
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

export type JiraLookupState = 'ok' | 'unconfigured' | 'stale' | 'auth_failed' | 'forbidden' | 'unreachable';

export interface JiraMatrixLookup {
  state: JiraLookupState;
  detail?: string;
  issues: Record<string, JiraIssue | null>;
}

export interface JiraVerification {
  ok: boolean;
  state: JiraLookupState;
  mode?: 'classic' | 'scoped';
  status?: number;
  detail?: string;
}

export interface JiraWorklogEntry {
  issueKey: string;
  issueTitle: string | null;
  seconds: number;
  started: string;
  comment?: string;
}

export interface JiraDayWorklog {
  totalSeconds: number;
  entries: JiraWorklogEntry[];
}

export interface JiraWorklogLookup {
  state: JiraLookupState;
  detail?: string;
  byUserDate: Record<string, Record<string, JiraDayWorklog>>;
}

interface JiraIssueFields {
  summary?: unknown;
  status?: { name?: unknown };
  duedate?: unknown;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const ticketPattern = /^[A-Z][A-Z0-9_]+-[1-9]\d*$/;
const atlassianCloudIdPattern = /^[A-Za-z0-9-]+$/;
const atlassianGatewayPrefix = 'https://api.atlassian.com/ex/jira/';
const jiraTimeoutMs = 15000;
const bulkFetchBatchSize = 50;
// Cloudflare Workers forbids redirect:'error' on compatibility_date < 2026-12-22;
// use redirect:'manual' and reject 3xx/opaqueredirect responses explicitly.
const jiraRedirectMode = 'manual' as const;

export function jiraIssueKeys(value: string): string[] {
  return [...new Set(value.match(/\b[A-Z][A-Z0-9_]+-[1-9]\d*\b/g) ?? [])];
}

function jiraOrigin(configured: string | undefined): string | null {
  try {
    const url = new URL(configured ?? '');
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
    if (url.pathname === '/') return url.origin;
    if (url.hostname === 'api.atlassian.com' && /^\/ex\/jira\/[A-Za-z0-9-]+\/?$/.test(url.pathname)) {
      return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
    }
    return null;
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
  return cached(env, 'jiraCtx', `personal:${userId}`, 60_000, async () => {
    const row = await env.DB.prepare('SELECT base_url FROM jira_user_settings WHERE user_id = ?')
      .bind(userId).first<{ base_url: string | null }>();
    return row?.base_url ?? null;
  });
}

async function globalJiraOrigin(env: Env): Promise<string | null> {
  return cached(env, 'jiraCtx', 'global', 120_000, async () => {
    const row = await env.DB.prepare('SELECT base_url FROM jira_settings WHERE id = 1').first<{ base_url: string | null }>();
    return row?.base_url ?? null;
  });
}

async function userCredentialRow(env: Env, userId: number): Promise<Credential | null> {
  return cached(env, 'jiraCtx', `cred:${userId}`, 60_000, () =>
    env.DB.prepare('SELECT user_id, site, account_email, ciphertext FROM jira_credentials WHERE user_id = ?')
      .bind(userId).first<Credential>(),
  );
}

function invalidateUserJira(env: Env, userId: number): void {
  deleteCached(env, 'jiraCtx', `personal:${userId}`);
  deleteCached(env, 'jiraCtx', `cred:${userId}`);
  deleteCachedPrefix(env, 'jiraData', `matrix:${userId}:`);
  deleteCachedPrefix(env, 'jiraData', `worklog:${userId}:`);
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
  invalidateUserJira(env, userId);
}

export async function jiraSettings(env: Env, userId: number): Promise<JiraSettings> {
  const [target, personalUrl, row] = await Promise.all([
    jiraTarget(env, userId), personalJiraOrigin(env, userId), userCredentialRow(env, userId),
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
  invalidateNamespace(env, 'jiraCtx', 'jiraData');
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
  invalidateUserJira(env, userId);
}

export async function removeJira(env: Env, userId: number): Promise<void> {
  await env.DB.prepare('DELETE FROM jira_credentials WHERE user_id = ?').bind(userId).run();
  invalidateUserJira(env, userId);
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

function jiraEndpoint(base: string, path: string): URL {
  return new URL(path.replace(/^\/+/, ''), `${base.replace(/\/+$/, '')}/`);
}

function isJiraRedirect(response: Response): boolean {
  return String(response.type) === 'opaqueredirect' || (response.status >= 300 && response.status < 400);
}

function isJiraAuthFailure(response: Response): boolean {
  if (response.status === 401) return true;
  const reason = response.headers.get('x-seraph-loginreason')?.toUpperCase() ?? '';
  return reason.includes('AUTHENTICATED_FAILED') || reason.includes('AUTHENTICATION_DENIED');
}

function parseIssueFields(fields: JiraIssueFields | undefined, lookedUpAt = new Date().toISOString()): JiraIssue | null {
  if (!fields || typeof fields.summary !== 'string') return null;
  return {
    title: fields.summary.replace(/\s+/g, ' ').trim(),
    status: typeof fields.status?.name === 'string' ? fields.status.name.replace(/\s+/g, ' ').trim() : null,
    dueDate: typeof duedateValue(fields.duedate) === 'string' ? duedateValue(fields.duedate) : null,
    lookedUpAt,
  };
}

function duedateValue(value: unknown): string | null {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

async function resolveGatewayBase(origin: string, tenantCache: Map<string, Promise<string | null>>): Promise<string | null> {
  if (origin.startsWith(atlassianGatewayPrefix)) return null;
  const cached = tenantCache.get(origin);
  if (cached) return cached;
  const pending = (async () => {
    try {
      const response = await fetch(jiraEndpoint(origin, '/_edge/tenant_info'), {
        headers: { Accept: 'application/json' },
        redirect: jiraRedirectMode,
        signal: AbortSignal.timeout(5000),
      });
      if (isJiraRedirect(response) || !response.ok) {
        await response.body?.cancel();
        return null;
      }
      const data = await response.json() as { cloudId?: unknown };
      return typeof data?.cloudId === 'string' && atlassianCloudIdPattern.test(data.cloudId)
        ? `${atlassianGatewayPrefix}${data.cloudId}`
        : null;
    } catch {
      return null;
    }
  })();
  tenantCache.set(origin, pending);
  return pending;
}

async function jiraFetchWithFallback(
  origin: string,
  auth: string,
  apiBaseCache: Map<string, string>,
  tenantCache: Map<string, Promise<string | null>>,
  send: (base: string) => Promise<Response>,
): Promise<{ response: Response; base: string } | { error: string }> {
  const credKey = `${origin} ${auth}`;
  const initialBase = apiBaseCache.get(credKey) ?? origin;
  let response: Response;
  try {
    response = await send(initialBase);
  } catch (error) {
    const detail = error instanceof Error ? `${error.name}${error.message ? `: ${error.message.slice(0, 80)}` : ''}` : 'network_error';
    console.warn('jira_fetch_failed', { stage: 'initial', detail });
    return { error: error instanceof Error ? error.name : 'network_error' };
  }
  if (isJiraRedirect(response)) {
    const status = response.status || 302;
    await response.body?.cancel();
    return { error: `redirect_${status}` };
  }
  if (isJiraAuthFailure(response) && initialBase === origin) {
    await response.body?.cancel();
    const gateway = await resolveGatewayBase(origin, tenantCache);
    if (!gateway) return { response, base: initialBase };
    apiBaseCache.set(credKey, gateway);
    try {
      const retried = await send(gateway);
      if (isJiraRedirect(retried)) {
        const status = retried.status || 302;
        await retried.body?.cancel();
        return { error: `redirect_${status}` };
      }
      return { response: retried, base: gateway };
    } catch (error) {
      const detail = error instanceof Error ? error.name : 'network_error';
      console.warn('jira_fetch_failed', { stage: 'gateway', detail });
      return { error: detail };
    }
  }
  return { response, base: initialBase };
}

async function fetchIssueWithStatus(
  origin: string,
  key: string,
  auth: string,
  apiBaseCache: Map<string, string>,
  tenantCache: Map<string, Promise<string | null>>,
): Promise<{ issue: JiraIssue | null; error?: Exclude<JiraLookupState, 'ok' | 'unconfigured' | 'stale'>; detail?: string }> {
  const result = await jiraFetchWithFallback(origin, auth, apiBaseCache, tenantCache, base => {
    const url = jiraEndpoint(base, `/rest/api/3/issue/${key}`);
    url.searchParams.set('fields', 'summary,status,duedate');
    return fetch(url, {
      headers: { Authorization: auth, Accept: 'application/json' },
      redirect: jiraRedirectMode,
      signal: AbortSignal.timeout(jiraTimeoutMs),
    });
  });
  if ('error' in result) return { issue: null, error: 'unreachable', detail: result.error };
  const { response } = result;
  if (isJiraAuthFailure(response)) {
    await response.body?.cancel();
    return { issue: null, error: 'auth_failed' };
  }
  if (response.status === 403) {
    await response.body?.cancel();
    return { issue: null, error: 'forbidden' };
  }
  if (!response.ok) {
    await response.body?.cancel();
    return { issue: null };
  }
  try {
    const data = await response.json() as { fields?: JiraIssueFields };
    return { issue: parseIssueFields(data?.fields) };
  } catch {
    return { issue: null };
  }
}

interface AuthorJiraContext {
  origin: string | null;
  auth: string | null;
  staleCredentials: boolean;
}

async function resolveAuthorContexts(env: Env, authors: Iterable<number>): Promise<Map<number, AuthorJiraContext>> {
  const ids = [...new Set(authors)];
  if (!ids.length) return new Map();
  let credList: Credential[];
  let personalList: { user_id: number; base_url: string }[];
  let globalOrigin: string | null;
  if (ids.length === 1) {
    const id = ids[0];
    const [cred, personal, global] = await Promise.all([
      userCredentialRow(env, id),
      personalJiraOrigin(env, id),
      globalJiraOrigin(env),
    ]);
    credList = cred ? [cred] : [];
    personalList = personal ? [{ user_id: id, base_url: personal }] : [];
    globalOrigin = global;
  } else {
    const [credentials, personalRows, global] = await Promise.all([
      env.DB.prepare(`SELECT user_id, site, account_email, ciphertext FROM jira_credentials
        WHERE user_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all<Credential>(),
      env.DB.prepare(`SELECT user_id, base_url FROM jira_user_settings
        WHERE user_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all<{ user_id: number; base_url: string }>(),
      globalJiraOrigin(env),
    ]);
    credList = credentials.results;
    personalList = personalRows.results;
    globalOrigin = global;
  }
  const personalSites = new Map(personalList.map(row => [row.user_id, row.base_url]));
  const environmentOrigin = jiraOrigin(env.JIRA_BASE_URL);
  const origins = new Map(ids.map(id => [id, personalSites.get(id) ?? globalOrigin ?? environmentOrigin ?? null]));
  const credRows = new Map(credList.map(row => [row.user_id, row]));
  const key = credList.length && env.JIRA_CREDENTIAL_KEY ? await credentialKey(env.JIRA_CREDENTIAL_KEY) : null;
  const personal = new Map<number, string | null>();
  await Promise.all(credList.map(async row => {
    personal.set(row.user_id, await authorAuthorization(row, origins.get(row.user_id) ?? '', key));
  }));
  const shared = env.JIRA_SHARED_EMAIL && env.JIRA_SHARED_API_TOKEN
    ? authorization(env.JIRA_SHARED_EMAIL, env.JIRA_SHARED_API_TOKEN) : null;

  return new Map(ids.map(id => {
    const origin = origins.get(id) ?? null;
    const row = credRows.get(id);
    const staleCredentials = Boolean(row && row.site !== origin);
    const usesSharedOrigin = origin === globalOrigin || origin === environmentOrigin;
    const auth = personal.has(id) ? (personal.get(id) ?? null) : usesSharedOrigin ? shared : null;
    return [id, { origin, auth, staleCredentials }];
  }));
}

export async function jiraLookup(env: Env, authors: Iterable<number>) {
  const contexts = await resolveAuthorContexts(env, authors);
  const cache = new Map<string, Promise<JiraIssue | null>>();
  const apiBaseCache = new Map<string, string>();
  const tenantCache = new Map<string, Promise<string | null>>();

  return (author: number, issue: string): Promise<JiraIssue | null> => {
    const context = contexts.get(author);
    if (!context?.origin || !context.auth || !ticketPattern.test(issue)) return Promise.resolve(null);
    const cacheKey = `${context.origin} ${context.auth} ${issue}`;
    const cached = cache.get(cacheKey);
    if (cached) return cached;
    const lookup = fetchIssueWithStatus(context.origin, issue, context.auth, apiBaseCache, tenantCache).then(res => res.issue);
    cache.set(cacheKey, lookup);
    return lookup;
  };
}

export async function jiraLookupMatrix(env: Env, actorId: number, keys: string[]): Promise<JiraMatrixLookup> {
  const contexts = await resolveAuthorContexts(env, [actorId]);
  const context = contexts.get(actorId);
  if (!context?.origin || !context.auth) {
    return { state: context?.staleCredentials ? 'stale' : 'unconfigured', issues: {} };
  }
  const uniqueKeys = [...new Set(keys.filter(key => ticketPattern.test(key)))];
  if (!uniqueKeys.length) return { state: 'ok', issues: {} };

  const envKey = `${env.JIRA_BASE_URL ?? ''}|${env.JIRA_SHARED_EMAIL ?? ''}|${Boolean(env.JIRA_SHARED_API_TOKEN)}|${Boolean(env.JIRA_CREDENTIAL_KEY)}`;
  const cacheKey = `matrix:${actorId}:${context.origin}:${envKey}:${[...uniqueKeys].sort().join(',')}`;
  return cached(env, 'jiraData', cacheKey, 180_000, async () => fetchJiraLookupMatrix(context.origin!, context.auth!, uniqueKeys), result => result.state === 'ok');
}

async function fetchJiraLookupMatrix(origin: string, auth: string, uniqueKeys: string[]): Promise<JiraMatrixLookup> {
  const apiBaseCache = new Map<string, string>();
  const tenantCache = new Map<string, Promise<string | null>>();
  const issues: Record<string, JiraIssue | null> = {};

  const batches: string[][] = [];
  for (let i = 0; i < uniqueKeys.length; i += bulkFetchBatchSize) {
    batches.push(uniqueKeys.slice(i, i + bulkFetchBatchSize));
  }

  const runBatch = async (batch: string[]): Promise<{ state: JiraLookupState; detail?: string; fallback?: boolean; parsed?: Map<string, JiraIssue | null> }> => {
    const result = await jiraFetchWithFallback(origin, auth, apiBaseCache, tenantCache, base =>
      fetch(jiraEndpoint(base, '/rest/api/3/issue/bulkfetch'), {
        method: 'POST',
        headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: ['summary', 'status', 'duedate'], fieldsByKeys: false, issueIdsOrKeys: batch }),
        redirect: jiraRedirectMode,
        signal: AbortSignal.timeout(jiraTimeoutMs),
      }),
    );
    if ('error' in result) return { state: 'unreachable', detail: result.error };
    const { response } = result;
    if (isJiraAuthFailure(response)) {
      await response.body?.cancel();
      return { state: 'auth_failed', detail: `HTTP ${response.status}` };
    }
    if (response.status === 403) {
      await response.body?.cancel();
      return { state: 'forbidden', detail: 'HTTP 403' };
    }
    if (response.status === 404 || response.status === 405 || response.status === 501) {
      await response.body?.cancel();
      return { state: 'ok', fallback: true };
    }
    if (!response.ok) {
      const status = response.status;
      await response.body?.cancel();
      console.warn('jira_bulkfetch_http_error', { status });
      return { state: 'unreachable', detail: `HTTP ${status}` };
    }
    try {
      const lookedUpAt = new Date().toISOString();
      const data = await response.json() as { issues?: Array<{ key?: unknown; fields?: JiraIssueFields }> };
      const byKey = new Map<string, JiraIssue | null>();
      for (const item of data?.issues ?? []) {
        if (typeof item?.key === 'string') byKey.set(item.key, parseIssueFields(item.fields, lookedUpAt));
      }
      return { state: 'ok', parsed: byKey };
    } catch {
      return { state: 'unreachable', detail: 'invalid_json' };
    }
  };

  // Run first batch to warm/resolve gateway URL, then run remaining batches concurrently.
  const first = await runBatch(batches[0]);
  const batchOutcomes = [first];
  if (first.state === 'ok' && !first.fallback && batches.length > 1) {
    batchOutcomes.push(...await Promise.all(batches.slice(1).map(runBatch)));
  }

  for (let b = 0; b < batchOutcomes.length; b++) {
    const outcome = batchOutcomes[b];
    if (outcome.fallback) {
      const remaining = uniqueKeys.slice(b * bulkFetchBatchSize, b * bulkFetchBatchSize + 30);
      let unreachableDetail: string | undefined;
      for (let j = 0; j < remaining.length; j += 6) {
        const chunk = remaining.slice(j, j + 6);
        const results = await Promise.all(chunk.map(key => fetchIssueWithStatus(origin, key, auth, apiBaseCache, tenantCache)));
        for (let k = 0; k < chunk.length; k++) {
          const item = results[k];
          if (item.error === 'auth_failed' || item.error === 'forbidden') return { state: item.error, issues: {} };
          if (item.error === 'unreachable') unreachableDetail ??= item.detail;
          else issues[chunk[k]] = item.issue;
        }
      }
      return unreachableDetail ? { state: 'unreachable', detail: unreachableDetail, issues } : { state: 'ok', issues };
    }
    if (outcome.state === 'auth_failed' || outcome.state === 'forbidden') {
      return { state: outcome.state, detail: outcome.detail, issues: {} };
    }
    if (outcome.state === 'unreachable') {
      return { state: 'unreachable', detail: outcome.detail, issues };
    }
    for (const key of batches[b]) {
      issues[key] = outcome.parsed?.get(key) ?? null;
    }
  }
  return { state: 'ok', issues };
}

export async function verifyJiraCredentials(env: Env, userId: number): Promise<JiraVerification> {
  const contexts = await resolveAuthorContexts(env, [userId]);
  const context = contexts.get(userId);
  if (!context?.origin || !context.auth) {
    return { ok: false, state: context?.staleCredentials ? 'stale' : 'unconfigured' };
  }
  const { origin, auth } = context;
  const apiBaseCache = new Map<string, string>();
  const tenantCache = new Map<string, Promise<string | null>>();

  const result = await jiraFetchWithFallback(origin, auth, apiBaseCache, tenantCache, base =>
    fetch(jiraEndpoint(base, '/rest/api/3/issue/bulkfetch'), {
      method: 'POST',
      headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: ['summary'], fieldsByKeys: false, issueIdsOrKeys: ['NONEXISTENT-0'] }),
      redirect: jiraRedirectMode,
      signal: AbortSignal.timeout(jiraTimeoutMs),
    }),
  );
  if ('error' in result) return { ok: false, state: 'unreachable', detail: result.error };
  let { response, base } = result;
  if (response.status === 404 || response.status === 405 || response.status === 501) {
    await response.body?.cancel();
    const fallback = await jiraFetchWithFallback(origin, auth, apiBaseCache, tenantCache, target =>
      fetch(jiraEndpoint(target, '/rest/api/3/myself'), {
        headers: { Authorization: auth, Accept: 'application/json' },
        redirect: jiraRedirectMode,
        signal: AbortSignal.timeout(jiraTimeoutMs),
      }),
    );
    if ('error' in fallback) return { ok: false, state: 'unreachable', detail: fallback.error };
    response = fallback.response;
    base = fallback.base;
  }
  if (isJiraAuthFailure(response)) {
    await response.body?.cancel();
    return { ok: false, state: 'auth_failed', status: 401 };
  }
  if (response.status === 403) {
    await response.body?.cancel();
    return { ok: false, state: 'forbidden', status: 403 };
  }
  const ok = response.ok;
  const status = response.status;
  await response.body?.cancel();
  if (!ok) return { ok: false, state: 'unreachable', status, detail: `HTTP ${status}` };
  return { ok: true, state: 'ok', mode: base.startsWith(atlassianGatewayPrefix) ? 'scoped' : 'classic' };
}

function extractCommentText(node: unknown): string {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object') return '';
  const record = node as { text?: unknown; content?: unknown };
  if (typeof record.text === 'string') return record.text;
  if (Array.isArray(record.content)) return record.content.map(extractCommentText).filter(Boolean).join(' ');
  return '';
}

function normalizeUserText(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function worklogLocalDate(started: string, timeZone: string): string | null {
  const parsed = new Date(started);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(parsed);
}

export async function jiraWorklogMatrix(
  env: Env,
  actorId: number,
  start: string,
  end: string,
  users: { id: number; name: string; email: string }[],
  timeZone: string,
): Promise<JiraWorklogLookup> {
  const contexts = await resolveAuthorContexts(env, [actorId]);
  const context = contexts.get(actorId);
  if (!context?.origin || !context.auth) {
    return { state: context?.staleCredentials ? 'stale' : 'unconfigured', byUserDate: {} };
  }
  const { origin, auth } = context;
  const envKey = `${env.JIRA_BASE_URL ?? ''}|${env.JIRA_SHARED_EMAIL ?? ''}|${Boolean(env.JIRA_SHARED_API_TOKEN)}|${Boolean(env.JIRA_CREDENTIAL_KEY)}`;
  const usersKey = users.map(user => `${user.id}:${user.name}`).sort().join('|');
  const cacheKey = `worklog:${actorId}:${origin}:${envKey}:${start}:${end}:${timeZone}:${usersKey}`;
  return cached(
    env,
    'jiraData',
    cacheKey,
    180_000,
    async () => fetchJiraWorklogMatrix(origin, auth, start, end, users, timeZone),
    result => result.state === 'ok',
  );
}

async function fetchJiraWorklogMatrix(
  origin: string,
  auth: string,
  start: string,
  end: string,
  users: { id: number; name: string; email: string }[],
  timeZone: string,
): Promise<JiraWorklogLookup> {
  const apiBaseCache = new Map<string, string>();
  const tenantCache = new Map<string, Promise<string | null>>();

  const emailToUserId = new Map<string, number>();
  const nameToUserIds = new Map<string, number[]>();
  const domains = new Set<string>();
  for (const user of users) {
    const email = normalizeEmail(user.email);
    emailToUserId.set(email, user.id);
    const local = email.split('@')[0];
    const keys = [normalizeUserText(user.name), local].filter(Boolean);
    for (const key of keys) {
      const list = nameToUserIds.get(key) ?? [];
      list.push(user.id);
      nameToUserIds.set(key, list);
    }
    const domain = email.split('@')[1];
    if (domain) domains.add(domain);
  }
  const accountIdToUserId = new Map<string, number>();

  const issues: { key: string; title: string | null }[] = [];
  let nextPageToken: string | undefined;
  let useLegacySearch = false;
  for (let page = 0; page < 5; page++) {
    const body = useLegacySearch
      ? { jql: `worklogDate >= "${start}" AND worklogDate <= "${end}"`, fields: ['summary'], maxResults: 100, startAt: page * 100 }
      : { jql: `worklogDate >= "${start}" AND worklogDate <= "${end}"`, fields: ['summary'], maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) };
    const path = useLegacySearch ? '/rest/api/3/search' : '/rest/api/3/search/jql';
    const result = await jiraFetchWithFallback(origin, auth, apiBaseCache, tenantCache, base =>
      fetch(jiraEndpoint(base, path), {
        method: 'POST',
        headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: jiraRedirectMode,
        signal: AbortSignal.timeout(jiraTimeoutMs),
      }),
    );
    if ('error' in result) return { state: 'unreachable', detail: result.error, byUserDate: {} };
    const { response } = result;
    if (isJiraAuthFailure(response)) {
      await response.body?.cancel();
      return { state: 'auth_failed', detail: `HTTP ${response.status}`, byUserDate: {} };
    }
    if (response.status === 403) {
      await response.body?.cancel();
      return { state: 'forbidden', detail: 'HTTP 403', byUserDate: {} };
    }
    if (!useLegacySearch && (response.status === 404 || response.status === 405 || response.status === 501)) {
      await response.body?.cancel();
      useLegacySearch = true;
      page--;
      continue;
    }
    if (!response.ok) {
      const status = response.status;
      await response.body?.cancel();
      return { state: 'unreachable', detail: `HTTP ${status}`, byUserDate: {} };
    }
    try {
      const data = await response.json() as {
        issues?: Array<{ key?: unknown; fields?: { summary?: unknown } }>;
        nextPageToken?: unknown;
        isLast?: unknown;
        total?: unknown;
      };
      for (const item of data?.issues ?? []) {
        if (typeof item?.key === 'string') {
          const title = typeof item.fields?.summary === 'string' ? item.fields.summary.replace(/\s+/g, ' ').trim() : null;
          issues.push({ key: item.key, title });
        }
      }
      if (useLegacySearch) {
        const total = typeof data?.total === 'number' ? data.total : 0;
        if ((page + 1) * 100 >= total || !(data?.issues?.length)) break;
      } else {
        if (typeof data?.nextPageToken !== 'string' || !data.nextPageToken || data.isLast === true) break;
        nextPageToken = data.nextPageToken;
      }
    } catch {
      return { state: 'unreachable', detail: 'invalid_json', byUserDate: {} };
    }
  }

  if (!issues.length) return { state: 'ok', byUserDate: {} };

  // Best-effort accountId resolution by email domain (1 request per domain) so hidden emailAddress still matches.
  await Promise.all([...domains].slice(0, 3).map(async domain => {
    const result = await jiraFetchWithFallback(origin, auth, apiBaseCache, tenantCache, base => {
      const url = jiraEndpoint(base, '/rest/api/3/user/search');
      url.searchParams.set('query', domain);
      url.searchParams.set('maxResults', '100');
      return fetch(url, {
        headers: { Authorization: auth, Accept: 'application/json' },
        redirect: jiraRedirectMode,
        signal: AbortSignal.timeout(jiraTimeoutMs),
      });
    });
    if ('error' in result || !result.response.ok) {
      if (!('error' in result)) await result.response.body?.cancel();
      return;
    }
    try {
      const list = await result.response.json() as Array<{ accountId?: unknown; emailAddress?: unknown; displayName?: unknown }>;
      for (const item of Array.isArray(list) ? list : []) {
        if (typeof item?.accountId !== 'string') continue;
        if (typeof item.emailAddress === 'string') {
          const id = emailToUserId.get(normalizeEmail(item.emailAddress));
          if (id !== undefined) accountIdToUserId.set(item.accountId, id);
        } else if (typeof item.displayName === 'string') {
          const ids = nameToUserIds.get(normalizeUserText(item.displayName));
          if (ids?.length === 1) accountIdToUserId.set(item.accountId, ids[0]);
        }
      }
    } catch {
      // Ignore optional user directory lookup errors.
    }
  }));

  const startedAfter = Date.parse(`${start}T00:00:00Z`) - 24 * 60 * 60 * 1000;
  const startedBefore = Date.parse(`${end}T23:59:59Z`) + 24 * 60 * 60 * 1000;
  const byUserDate: Record<string, Record<string, JiraDayWorklog>> = {};
  const targetIssues = issues.slice(0, 35);

  for (let i = 0; i < targetIssues.length; i += 6) {
    const chunk = targetIssues.slice(i, i + 6);
    await Promise.all(chunk.map(async issue => {
      const result = await jiraFetchWithFallback(origin, auth, apiBaseCache, tenantCache, base => {
        const url = jiraEndpoint(base, `/rest/api/3/issue/${issue.key}/worklog`);
        url.searchParams.set('startedAfter', String(startedAfter));
        url.searchParams.set('startedBefore', String(startedBefore));
        url.searchParams.set('maxResults', '100');
        return fetch(url, {
          headers: { Authorization: auth, Accept: 'application/json' },
          redirect: jiraRedirectMode,
          signal: AbortSignal.timeout(jiraTimeoutMs),
        });
      });
      if ('error' in result || !result.response.ok) {
        if (!('error' in result)) await result.response.body?.cancel();
        return;
      }
      try {
        const data = await result.response.json() as {
          worklogs?: Array<{
            author?: { accountId?: unknown; emailAddress?: unknown; displayName?: unknown };
            started?: unknown;
            timeSpentSeconds?: unknown;
            comment?: unknown;
          }>;
        };
        for (const wl of data?.worklogs ?? []) {
          if (typeof wl?.started !== 'string' || typeof wl?.timeSpentSeconds !== 'number' || wl.timeSpentSeconds <= 0) continue;
          const date = worklogLocalDate(wl.started, timeZone);
          if (!date || date < start || date > end) continue;
          let matchedUserId: number | undefined;
          const author = wl.author;
          if (typeof author?.accountId === 'string') matchedUserId = accountIdToUserId.get(author.accountId);
          if (matchedUserId === undefined && typeof author?.emailAddress === 'string') {
            matchedUserId = emailToUserId.get(normalizeEmail(author.emailAddress));
          }
          if (matchedUserId === undefined && typeof author?.displayName === 'string') {
            const ids = nameToUserIds.get(normalizeUserText(author.displayName));
            if (ids?.length === 1) matchedUserId = ids[0];
          }
          if (matchedUserId === undefined) continue;
          const userKey = String(matchedUserId);
          const userDays = byUserDate[userKey] ??= {};
          const day = userDays[date] ??= { totalSeconds: 0, entries: [] };
          day.totalSeconds += wl.timeSpentSeconds;
          const comment = extractCommentText(wl.comment).replace(/\s+/g, ' ').trim();
          day.entries.push({
            issueKey: issue.key,
            issueTitle: issue.title,
            seconds: wl.timeSpentSeconds,
            started: wl.started,
            ...(comment ? { comment } : {}),
          });
        }
      } catch {
        // Skip malformed issue worklog payload.
      }
    }));
  }

  return { state: 'ok', byUserDate };
}
