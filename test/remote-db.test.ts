import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { createRemoteD1 } from '../src/remote-db';
import { runBatch } from '../server/sqlite-bridge.mjs';

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');

async function startRemoteFixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(schema);
  const secret = 'test-bridge-secret-token-0123456789abcdef';

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      if (req.headers.authorization !== `Bearer ${secret}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { statements: { sql: string; params?: unknown[] }[] };
        const results = runBatch(db, body.statements);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, results }));
      } catch (error) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : 'Query error' }));
      }
    });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  t.after(() => {
    server.close();
    db.close();
  });

  const remote = createRemoteD1({ url: `http://127.0.0.1:${address.port}`, token: secret });
  return { db, remote, url: `http://127.0.0.1:${address.port}`, secret };
}

test('createRemoteD1 executes prepare, bind, first, all, batch, changes(), and withSession against HTTP SQLite bridge', async t => {
  const { remote, url } = await startRemoteFixture(t);

  const inserted = await remote.prepare(
    `INSERT INTO users(name, email, role, is_pm) VALUES (?, ?, ?, ?) RETURNING id, name, email`,
  ).bind('Alice', 'alice@company.example', 'BE', 0).first<{ id: number; name: string; email: string }>();
  assert.equal(inserted?.id, 1);
  assert.equal(inserted?.name, 'Alice');

  const emailOnly = await remote.prepare(`SELECT email FROM users WHERE id = ?`).bind(1).first<string>('email');
  assert.equal(emailOnly, 'alice@company.example');

  const missingCol = await remote.prepare(`SELECT email FROM users WHERE id = ?`).bind(999).first<string>('email');
  assert.equal(missingCol, null);

  // Batch atomicity + SQLite changes() semantics matching versionedWrite() in src/reports.ts
  const [upd, receipt] = await remote.batch([
    remote.prepare(`UPDATE users SET role = ? WHERE id = ? RETURNING role`).bind('Lead', 1),
    remote.prepare(`SELECT CASE WHEN changes() > 0 THEN 1 ELSE 0 END AS changed`),
  ]);
  assert.equal((upd.results[0] as { role: string }).role, 'Lead');
  assert.equal(upd.meta.changes, 1);
  assert.equal((receipt.results[0] as { changed: number }).changed, 1);

  const sessionRes = await remote.withSession('first-primary')
    .prepare('SELECT id, role FROM users WHERE id = ?').bind(1).all<{ id: number; role: string }>();
  assert.equal(sessionRes.results[0]?.role, 'Lead');

  // Batch rollback on constraint failure
  await assert.rejects(remote.batch([
    remote.prepare(`INSERT INTO org_units(name) VALUES ('TempUnit')`),
    remote.prepare(`INSERT INTO users(name, email) VALUES ('Dup', 'alice@company.example')`),
  ]));
  const units = await remote.prepare(`SELECT name FROM org_units`).all();
  assert.deepEqual(units.results, []);

  // Unauthorized rejection
  const bad = createRemoteD1({ url, token: 'wrong-token' });
  await assert.rejects(bad.prepare('SELECT 1').first(), /Unauthorized/);
});
