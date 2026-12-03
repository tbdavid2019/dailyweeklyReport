import type { Env } from './env';

export type CacheNamespace =
  | 'branding'
  | 'auth'
  | 'matrix'
  | 'jiraCtx'
  | 'jiraData'
  | 'calendar'
  | 'settings'
  | 'reminders'
  | 'weekly';

interface CacheEntry {
  value: unknown;
  createdAt: number;
  expiresAt: number;
}

type CacheBucket = Map<CacheNamespace, Map<string, CacheEntry>>;

const maxEntriesPerNamespace = 256;
const globalBucket: CacheBucket = new Map();
const dbBuckets = new WeakMap<object, CacheBucket>();

function bucketFor(env: Env): CacheBucket {
  if (env.ASSETS) return globalBucket;
  const db = env.DB as unknown as object | undefined;
  if (!db || typeof db !== 'object') return globalBucket;
  let bucket = dbBuckets.get(db);
  if (!bucket) {
    bucket = new Map();
    dbBuckets.set(db, bucket);
  }
  return bucket;
}

function namespaceMap(env: Env, namespace: CacheNamespace): Map<string, CacheEntry> {
  const bucket = bucketFor(env);
  let entries = bucket.get(namespace);
  if (!entries) {
    entries = new Map();
    bucket.set(namespace, entries);
  }
  return entries;
}

export function getCached<T>(env: Env, namespace: CacheNamespace, key: string): T | undefined {
  const entries = namespaceMap(env, namespace);
  const entry = entries.get(key);
  if (!entry) return undefined;
  const now = Date.now();
  if (now < entry.createdAt || now >= entry.expiresAt) {
    entries.delete(key);
    return undefined;
  }
  // Refresh insertion order for bounded LRU eviction.
  entries.delete(key);
  entries.set(key, entry);
  return entry.value as T;
}

export function setCached<T>(env: Env, namespace: CacheNamespace, key: string, value: T, ttlMs: number): void {
  if (ttlMs <= 0) return;
  const entries = namespaceMap(env, namespace);
  const now = Date.now();
  if (entries.has(key)) entries.delete(key);
  while (entries.size >= maxEntriesPerNamespace) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
  entries.set(key, { value, createdAt: now, expiresAt: now + ttlMs });
}

export async function cached<T>(
  env: Env,
  namespace: CacheNamespace,
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  shouldCache: (value: T) => boolean = () => true,
): Promise<T> {
  const hit = getCached<T>(env, namespace, key);
  if (hit !== undefined) return hit;
  const value = await loader();
  if (shouldCache(value)) setCached(env, namespace, key, value, ttlMs);
  return value;
}

export function deleteCached(env: Env, namespace: CacheNamespace, key: string): void {
  namespaceMap(env, namespace).delete(key);
}

export function deleteCachedPrefix(env: Env, namespace: CacheNamespace, prefix: string): void {
  const entries = namespaceMap(env, namespace);
  for (const key of entries.keys()) {
    if (key.startsWith(prefix)) entries.delete(key);
  }
}

export function invalidateNamespace(env: Env, ...namespaces: CacheNamespace[]): void {
  const bucket = bucketFor(env);
  for (const namespace of namespaces) bucket.delete(namespace);
}

export function invalidateAuthUser(env: Env, userId: number): void {
  const entries = namespaceMap(env, 'auth');
  for (const [key, entry] of entries) {
    const cachedActor = entry.value as { actor?: { id?: number } } | undefined;
    if (cachedActor?.actor?.id === userId) entries.delete(key);
  }
}
