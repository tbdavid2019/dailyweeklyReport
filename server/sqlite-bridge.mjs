import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync, statSync } from 'node:fs';
import http from 'node:http';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const maxBodyBytes = 2 * 1024 * 1024;
const maxStatements = 64;

function normalizeParam(value) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBodyBytes) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

export function runBatch(database, statements) {
  if (!Array.isArray(statements) || statements.length > maxStatements) {
    throw Object.assign(new Error('Invalid or oversized statement batch'), { status: 400 });
  }
  if (!statements.length) return [];

  const needsTx = statements.length > 1 || statements.some(item => !/^\s*SELECT\b/i.test(String(item?.sql ?? '')));
  const outcomes = [];
  if (needsTx) database.exec('BEGIN IMMEDIATE');
  try {
    const changesStmt = database.prepare('SELECT changes() AS changes, last_insert_rowid() AS last_row_id');
    for (const item of statements) {
      if (!item || typeof item.sql !== 'string' || !item.sql.trim()) {
        throw Object.assign(new Error('Statement SQL must be a non-empty string'), { status: 400 });
      }
      const params = Array.isArray(item.params) ? item.params.map(normalizeParam) : [];
      const startNs = process.hrtime.bigint();
      const stmt = database.prepare(item.sql);
      const returnsRows = stmt.columns().length > 0;
      let results = [];
      let changes = 0;
      let lastRowId = 0;
      if (returnsRows) {
        results = stmt.all(...params);
        if (/\b(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(item.sql)) {
          const info = changesStmt.get();
          changes = Number(info?.changes ?? 0);
          lastRowId = Number(info?.last_row_id ?? 0);
        }
      } else {
        const info = stmt.run(...params);
        changes = Number(info.changes ?? 0);
        lastRowId = Number(info.lastInsertRowid ?? 0);
      }
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      outcomes.push({
        results,
        meta: {
          changes,
          last_row_id: lastRowId,
          duration: Math.round(durationMs * 100) / 100,
          changed_db: changes > 0,
          size_after: 0,
          rows_read: results.length,
          rows_written: changes,
        },
      });
    }
    if (needsTx) database.exec('COMMIT');
    return outcomes;
  } catch (error) {
    if (needsTx) {
      try { database.exec('ROLLBACK'); } catch { /* ignore rollback error */ }
    }
    throw error;
  }
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

export function startBridge() {
  const dbPath = process.env.SQLITE_DB_PATH || '/var/lib/daily-report-sqlite/data.db';
  const token = process.env.SQLITE_BRIDGE_TOKEN || '';
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || '8787');

  if (!token || token.length < 32) {
    console.error('SQLITE_BRIDGE_TOKEN must be set and at least 32 characters long.');
    process.exit(1);
  }

  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);

  const expectedTokenDigest = createHash('sha256').update(token).digest();
  const authorized = header => {
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
    const candidate = header.slice('Bearer '.length).trim();
    if (!candidate) return false;
    return timingSafeEqual(createHash('sha256').update(candidate).digest(), expectedTokenDigest);
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (req.method === 'GET' && url.pathname === '/health') {
      let sizeBytes = 0;
      try { sizeBytes = statSync(dbPath).size; } catch { sizeBytes = 0; }
      return sendJson(res, 200, { ok: true, sizeBytes });
    }
    if (req.method === 'POST' && url.pathname === '/query') {
      if (!authorized(req.headers.authorization)) {
        return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      }
      try {
        const body = await readJsonBody(req);
        const results = runBatch(db, body?.statements);
        return sendJson(res, 200, { ok: true, results });
      } catch (error) {
        const status = typeof error?.status === 'number' ? error.status : 400;
        return sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : 'Query failed' });
      }
    }
    return sendJson(res, 404, { ok: false, error: 'Not found' });
  });

  server.listen(port, host, () => {
    console.log(`sqlite-bridge listening on http://${host}:${port} (${dbPath})`);
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startBridge();
}
