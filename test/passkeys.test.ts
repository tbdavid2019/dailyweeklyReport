import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import { Miniflare } from 'miniflare';
import { authenticate } from '../src/auth';
import type { Env } from '../src/env';
import {
  beginPasskeyAuthentication, beginPasskeyRegistration, finishPasskeyAuthentication, finishPasskeyRegistration,
  listPasskeys, removePasskey, renamePasskey,
} from '../src/passkeys';
import type { Actor } from '../src/reports';

const origin = 'https://reports.example.com';
const localOrigin = 'http://localhost:8787';
const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');

async function fixtures(t: TestContext) {
  const instance = new Miniflare({ workers: [{ config: {
    name: 'passkeys-test', compatibilityDate: '2026-01-01', env: { DB: { type: 'd1', id: 'passkeys-test' } },
    manifest: { mainModule: 'worker.mjs', modules: { 'worker.mjs': { type: 'esm', contents: 'export default {}' } } },
  } }] });
  t.after(() => instance.dispose());
  const DB = await instance.getD1Database('DB', 'passkeys-test') as unknown as D1Database;
  await DB.batch(schema.split(/\r?\n(?=CREATE |INSERT )/)
    .map(statement => statement.trim()).filter(statement => statement && !statement.startsWith('PRAGMA'))
    .map(statement => DB.prepare(statement)));
  const env = { DB, APP_BASE_URL: `${origin}/` } as Env;
  const actor: Actor = { id: 1, name: 'Employee', email: 'employee@example.com', role: '', is_pm: 0, display_timezone: null };
  const coworker = { ...actor, id: 2, name: 'Coworker', email: 'coworker@example.com' };
  await DB.prepare('INSERT INTO users(id,name,email) VALUES (?,?,?),(?,?,?)')
    .bind(actor.id, actor.name, actor.email, coworker.id, coworker.name, coworker.email).run();
  return { DB, env, actor, coworker };
}

function authenticatorData(rpId: string, flags: number, counter: number): Buffer {
  const header = Buffer.alloc(37);
  createHash('sha256').update(rpId).digest().copy(header);
  header.writeUInt8(flags, 32);
  header.writeUInt32BE(counter, 33);
  return header;
}

function virtualAuthenticator() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  assert.ok(x && y);
  const encodedKey = isoCBOR.encode(new Map<number, number | Uint8Array>([
    [1, 2], [3, -7], [-1, 1], [-2, Buffer.from(x, 'base64url')], [-3, Buffer.from(y, 'base64url')],
  ]));
  const credentialId = randomBytes(32);
  const id = credentialId.toString('base64url');
  const credential = { id, rawId: id, type: 'public-key' as const, clientExtensionResults: {} };
  return {
    registration(challenge: string, options: { host?: string; verified?: boolean } = {}) {
      const { host = origin, verified = true } = options;
      const flags = verified ? 0x45 : 0x41;
      const authData = Buffer.concat([
        authenticatorData(new URL(host).hostname, flags, 0), Buffer.alloc(16), Buffer.of(0, credentialId.length), credentialId, encodedKey,
      ]);
      const data = isoCBOR.encode(new Map<string, string | Uint8Array | Map<string, never>>([
        ['fmt', 'none'], ['attStmt', new Map<string, never>()], ['authData', authData],
      ]));
      return { ...credential, response: {
        clientDataJSON: Buffer.from(JSON.stringify({ type: 'webauthn.create', origin: host, challenge })).toString('base64url'),
        attestationObject: Buffer.from(data).toString('base64url'), transports: ['internal'],
      } };
    },
    assertion(challenge: string, userHandle: string, options: { host?: string; counter?: number; verified?: boolean } = {}) {
      const { host = origin, counter = 1, verified = true } = options;
      const authData = authenticatorData(new URL(host).hostname, verified ? 0x05 : 0x01, counter);
      const client = Buffer.from(JSON.stringify({ type: 'webauthn.get', origin: host, challenge }));
      const signed = Buffer.concat([authData, createHash('sha256').update(client).digest()]);
      return { ...credential, response: {
        clientDataJSON: client.toString('base64url'), authenticatorData: authData.toString('base64url'), userHandle,
        signature: sign('sha256', signed, privateKey).toString('base64url'),
      } };
    },
  };
}

test('passkeys sign in without email and keep device management scoped to the owner', async t => {
  const { env, actor, coworker } = await fixtures(t);
  const authenticator = virtualAuthenticator();
  const registration = await beginPasskeyRegistration(env, actor, origin);
  const credential = authenticator.registration(registration.options.challenge);
  assert.equal(registration.options.authenticatorSelection?.residentKey, 'required');
  await assert.rejects(finishPasskeyRegistration(env, coworker, origin, registration.challengeToken, credential, 'Other'), { status: 400 });
  await finishPasskeyRegistration(env, actor, origin, registration.challengeToken, credential, '  Laptop  ');
  await assert.rejects(finishPasskeyRegistration(env, actor, origin, registration.challengeToken, credential, 'Again'), { status: 400 });

  const [device] = await listPasskeys(env, actor);
  assert.deepEqual(device, { id: device.id, label: 'Laptop', created_at: device.created_at, last_used_at: null });
  assert.deepEqual(await listPasskeys(env, coworker), []);
  await assert.rejects(renamePasskey(env, coworker, device.id, 'Other'), { status: 404 });
  await assert.rejects(removePasskey(env, coworker, device.id), { status: 404 });
  await renamePasskey(env, actor, device.id, 'Work laptop');

  const login = await beginPasskeyAuthentication(env, origin);
  assert.equal(login.options.userVerification, 'required');
  assert.equal(login.options.allowCredentials?.length ?? 0, 0);
  const assertion = authenticator.assertion(login.options.challenge, registration.options.user.id);
  const results = await Promise.allSettled([
    finishPasskeyAuthentication(env, origin, login.challengeToken, assertion),
    finishPasskeyAuthentication(env, origin, login.challengeToken, assertion),
  ]);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  const signedIn = results.find(result => result.status === 'fulfilled');
  assert.ok(signedIn);
  assert.equal((await authenticate(env, undefined, signedIn.value))?.actor.id, actor.id);
  const [used] = await listPasskeys(env, actor);
  assert.equal(used.label, 'Work laptop');
  assert.ok(used.last_used_at);
  await removePasskey(env, actor, device.id);
  assert.deepEqual(await listPasskeys(env, actor), []);
});

test('passkeys enforce the challenge ceremony, exact origin, expiration, and user verification', async t => {
  const { DB, env, actor } = await fixtures(t);
  const authenticator = virtualAuthenticator();
  await assert.rejects(beginPasskeyAuthentication(env, 'https://unconfigured.example.com'), { status: 403 });
  const registration = await beginPasskeyRegistration(env, actor, localOrigin);
  const options = registration.options;
  const credential = authenticator.registration(options.challenge, { host: localOrigin });
  assert.equal(options.rp.id, 'localhost');
  await assert.rejects(finishPasskeyAuthentication(env, localOrigin, registration.challengeToken, credential), { status: 400 });
  await assert.rejects(finishPasskeyRegistration(env, actor, 'http://localhost:8788', registration.challengeToken, credential, 'Laptop'), { status: 400 });
  const unverified = authenticator.registration(options.challenge, { host: localOrigin, verified: false });
  await assert.rejects(finishPasskeyRegistration(env, actor, localOrigin, registration.challengeToken, unverified, 'Laptop'), { status: 400 });

  const enrollment = await beginPasskeyRegistration(env, actor, localOrigin);
  await finishPasskeyRegistration(env, actor, localOrigin, enrollment.challengeToken,
    authenticator.registration(enrollment.options.challenge, { host: localOrigin }), 'Laptop');
  const userHandle = enrollment.options.user.id;
  const noUV = await beginPasskeyAuthentication(env, localOrigin);
  await assert.rejects(finishPasskeyAuthentication(env, localOrigin, noUV.challengeToken,
    authenticator.assertion(noUV.options.challenge, userHandle, { host: localOrigin, verified: false })), { status: 401 });
  const wrongOrigin = await beginPasskeyAuthentication(env, localOrigin);
  await assert.rejects(finishPasskeyAuthentication(env, localOrigin, wrongOrigin.challengeToken,
    authenticator.assertion(wrongOrigin.options.challenge, userHandle, { host: 'http://localhost:8788' })), { status: 401 });

  const expired = await beginPasskeyAuthentication(env, localOrigin);
  await DB.prepare('UPDATE passkey_challenges SET expires_at = 0').run();
  await assert.rejects(finishPasskeyAuthentication(env, localOrigin, expired.challengeToken,
    authenticator.assertion(expired.options.challenge, userHandle, { host: localOrigin })), { status: 400 });
});

test('sign-in fails when the counter advances or access is removed during verification', async t => {
  const { DB, env, actor } = await fixtures(t);
  const authenticator = virtualAuthenticator();
  const enrollment = await beginPasskeyRegistration(env, actor, origin);
  await finishPasskeyRegistration(env, actor, origin, enrollment.challengeToken, authenticator.registration(enrollment.options.challenge), 'Laptop');
  for (const concurrentChange of [
    'UPDATE passkeys SET counter = 1',
    'UPDATE users SET is_active = 0 WHERE id = 1',
    'DELETE FROM passkeys',
  ]) {
    const login = await beginPasskeyAuthentication(env, origin);
    const assertion = authenticator.assertion(login.options.challenge, enrollment.options.user.id);
    const raced = { ...env, DB: {
      prepare: DB.prepare.bind(DB),
      async batch(statements: D1PreparedStatement[]) {
        await DB.prepare(concurrentChange).run();
        return DB.batch(statements);
      },
    } as unknown as D1Database };
    await assert.rejects(finishPasskeyAuthentication(raced, origin, login.challengeToken, assertion), { status: 401 });
    assert.equal(await DB.prepare('SELECT COUNT(*) AS count FROM sessions').first('count'), 0);
    await DB.batch([DB.prepare('UPDATE passkeys SET counter = 0'), DB.prepare('UPDATE users SET is_active = 1 WHERE id = 1')]);
  }
});
