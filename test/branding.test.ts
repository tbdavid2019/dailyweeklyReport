import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Miniflare } from 'miniflare';
import { getBranding, readBrandLogo, saveBranding } from '../src/branding';
import type { Env } from '../src/env';
import { mailPresentation } from '../src/mail/smtp';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j3ioAAAAASUVORK5CYII=';

test('branding updates preserve and invalidate the public logo URL as appropriate', async t => {
  const instance = new Miniflare({ workers: [{ config: {
    name: 'branding-test', compatibilityDate: '2026-01-01', env: { DB: { type: 'd1', id: 'branding-test' } },
    manifest: { mainModule: 'worker.mjs', modules: { 'worker.mjs': { type: 'esm', contents: 'export default {}' } } },
  } }] });
  t.after(() => instance.dispose());
  const DB = await instance.getD1Database('DB', 'branding-test') as unknown as D1Database;
  const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
  await DB.batch(schema.split(/\r?\n(?=CREATE |INSERT )/)
    .map(statement => statement.trim()).filter(statement => statement && !statement.startsWith('PRAGMA'))
    .map(statement => DB.prepare(statement)));
  const env = { DB } as Env;
  assert.deepEqual(await getBranding(env), { name: 'GLsoft', logoUrl: null });
  assert.equal(await readBrandLogo(env), null);

  const added = await saveBranding(env, { name: '  格菱  ', logo: { mime: 'image/png', data: png } });
  assert.equal(added.name, '格菱');
  assert.match(added.logoUrl ?? '', /^\/company-logo\?v=[\da-f-]+$/);
  const logo = await readBrandLogo(env);
  assert.equal(logo?.mime, 'image/png');
  assert.equal(Buffer.from(logo?.bytes ?? []).toString('base64'), png);

  const renamed = await saveBranding(env, { name: 'GLsoft 新名稱' });
  assert.deepEqual(renamed, { name: 'GLsoft 新名稱', logoUrl: added.logoUrl });
  const email = await mailPresentation({ ...env, APP_BASE_URL: 'https://reports.example.test/' }, {
    to: 'staff@example.test', subject: 'Sign-in code', text: 'Your sign-in code is 123456. It expires in 10 minutes.\n<unsafe>',
    replyTo: 'report+2026-12-02@example.test',
  }, 'report@example.test');
  assert.deepEqual(email.from, { name: 'GLsoft 新名稱 | Daily Report Agents', email: 'report@example.test' });
  assert.equal(email.reply, 'report+2026-12-02@example.test');
  assert.match(email.text, /123456.*10 minutes/);
  assert.match(email.text, /https:\/\/reports\.example\.test\//);
  assert.match(email.html, /href="https:\/\/reports\.example\.test\/"/);
  assert.match(email.html, /src="https:\/\/reports\.example\.test\/company-logo\?v=/);
  assert.match(email.html, /&lt;unsafe&gt;/);
  assert.doesNotMatch(email.html, /<unsafe>/);
  const nonCanonical = png.slice(0, -2) + 'J=';
  assert.equal(Buffer.from(nonCanonical, 'base64').toString('base64'), png);
  for (const [mime, data] of [
    ['image/png', nonCanonical],
    ['image/png', png.replace('iVBO', 'iV\nO')],
    ['image/jpeg', png],
    ['image/svg+xml', 'PHN2Zz48L3N2Zz4='],
    ['image/png', 'AAAA'.repeat(32769)],
  ]) {
    await assert.rejects(saveBranding(env, { name: 'Invalid', logo: { mime, data } }), { status: 400 });
  }
  await assert.rejects(saveBranding(env, { name: 'Invalid\n', logo: null }), { status: 400 });
  assert.deepEqual(await getBranding(env), renamed);

  const replaced = await saveBranding(env, { name: renamed.name, logo: { mime: 'image/png', data: png } });
  assert.notEqual(replaced.logoUrl, added.logoUrl);
  assert.deepEqual(await saveBranding(env, { name: renamed.name, logo: null }), { name: renamed.name, logoUrl: null });
  assert.equal(await readBrandLogo(env), null);
});
