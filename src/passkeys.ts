import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransportFuture, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { decodeClientDataJSON, isoBase64URL, isoUint8Array } from '@simplewebauthn/server/helpers';
import { sessionAgeSeconds } from './auth';
import { AppError, randomToken, sha256, text } from './db';
import type { Env } from './env';
import type { Actor } from './reports';
import type { PasskeyDevice } from './web/contracts';

export const passkeyChallengeAgeSeconds = 300;
const challengeLifetime = passkeyChallengeAgeSeconds * 1000;
const invalidRegistration = '通行密鑰註冊失敗，請重試。';
const invalidAuthentication = '通行密鑰驗證失敗，請重試或使用電子郵件驗證碼登入。';
const transports: Record<AuthenticatorTransportFuture, true> = {
  ble: true, cable: true, hybrid: true, internal: true, nfc: true, 'smart-card': true, usb: true,
};

type Ceremony = 'registration' | 'authentication';
type Scope = { origin: string; rpId: string };
type StoredPasskey = { id: number; user_id: number; public_key: string; counter: number };

function relyingParty(env: Env, requestOrigin: string): Scope {
  if (URL.canParse(requestOrigin)) {
    const url = new URL(requestOrigin);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    const configured = env.APP_BASE_URL && URL.canParse(env.APP_BASE_URL) ? new URL(env.APP_BASE_URL) : null;
    if (requestOrigin === url.origin && (
      (url.protocol === 'https:' && url.origin === configured?.origin) ||
      (loopback && (url.protocol === 'http:' || url.protocol === 'https:'))
    )) return { origin: url.origin, rpId: url.hostname };
  }
  throw new AppError(403, '僅允許由本站使用通行密鑰。');
}

// Keep the discoverable credential's user handle stable when the account email changes.
function userHandle(userId: number) {
  return isoUint8Array.fromUTF8String(String(userId));
}

async function storeChallenge(env: Env, scope: Scope, ceremony: Ceremony, challenge: string, userId: number | null = null) {
  const challengeToken = randomToken();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM passkey_challenges WHERE expires_at <= ?').bind(now),
    env.DB.prepare(`INSERT INTO passkey_challenges(token_hash,ceremony,user_id,challenge,origin,rp_id,expires_at)
      VALUES (?,?,?,?,?,?,?)`).bind(await sha256(challengeToken), ceremony, userId, challenge, scope.origin, scope.rpId, now + challengeLifetime),
  ]);
  return challengeToken;
}

async function consumeChallenge(env: Env, scope: Scope, ceremony: Ceremony, token: string | undefined, userId: number | null = null) {
  if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) {
    const hash = await sha256(token);
    const challenge = await env.DB.prepare(`DELETE FROM passkey_challenges
      WHERE token_hash = ? AND ceremony = ? AND user_id IS ? AND origin = ? AND rp_id = ? AND expires_at > ?
      RETURNING challenge`).bind(hash, ceremony, userId, scope.origin, scope.rpId, Date.now()).first<string>('challenge');
    if (challenge) return challenge;
  }
  throw new AppError(400, '通行密鑰操作已失效，請重試。');
}

function readCredential<T extends RegistrationResponseJSON | AuthenticationResponseJSON>(value: unknown, error: AppError): T {
  const data = value as Partial<T> | null | undefined;
  if (typeof data?.id !== 'string' || !/^[A-Za-z0-9_-]{1,1364}$/.test(data.id) ||
    typeof data.response?.clientDataJSON !== 'string') throw error;
  try {
    const { crossOrigin } = decodeClientDataJSON(data.response.clientDataJSON);
    if (crossOrigin === undefined || crossOrigin === false) return data as T;
  } catch {
    throw error;
  }
  throw error;
}

export async function beginPasskeyRegistration(env: Env, actor: Actor, origin: string) {
  const scope = relyingParty(env, origin);
  const { results } = await env.DB.prepare('SELECT credential_id,transports FROM passkeys WHERE user_id = ? AND rp_id = ?')
    .bind(actor.id, scope.rpId).all<{ credential_id: string; transports: string }>();
  const options = await generateRegistrationOptions({
    rpName: 'Daily Report Agents', rpID: scope.rpId, userName: actor.email, userID: userHandle(actor.id),
    userDisplayName: actor.name, timeout: challengeLifetime, attestationType: 'none',
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    excludeCredentials: results.map(row => ({ id: row.credential_id, transports: JSON.parse(row.transports) })),
  });
  const challengeToken = await storeChallenge(env, scope, 'registration', options.challenge, actor.id);
  return { challengeToken, options };
}

export async function finishPasskeyRegistration(
  env: Env, actor: Actor, origin: string, challengeToken: string | undefined, credential: unknown, labelInput: unknown,
): Promise<void> {
  const scope = relyingParty(env, origin);
  const challenge = await consumeChallenge(env, scope, 'registration', challengeToken, actor.id);
  const label = text(labelInput, '裝置名稱', 80);
  const error = new AppError(400, invalidRegistration);
  const response = readCredential<RegistrationResponseJSON>(credential, error);
  const result = await verifyRegistrationResponse({
    response, expectedChallenge: challenge, expectedOrigin: scope.origin, expectedRPID: scope.rpId, requireUserVerification: true,
  }).catch(() => { throw error; });
  if (!result.verified) throw error;
  const registered = result.registrationInfo.credential;
  if (registered.id !== response.id) throw error;
  const reportedTransports = registered.transports;
  const storedTransports = Array.isArray(reportedTransports)
    ? reportedTransports.filter(value => typeof value === 'string' && Object.hasOwn(transports, value))
    : [];
  const row = await env.DB.prepare(`INSERT INTO passkeys(user_id,rp_id,credential_id,public_key,counter,transports,label)
    SELECT id,?,?,?,?,?,? FROM users WHERE id = ? AND email = ? AND is_active = 1
    ON CONFLICT(credential_id) DO NOTHING RETURNING id`)
    .bind(scope.rpId, registered.id, isoBase64URL.fromBuffer(registered.publicKey), registered.counter,
      JSON.stringify(storedTransports), label, actor.id, actor.email).first();
  if (!row) throw new AppError(409, '無法新增此通行密鑰。');
}

export async function beginPasskeyAuthentication(env: Env, origin: string) {
  const scope = relyingParty(env, origin);
  const options = await generateAuthenticationOptions({ rpID: scope.rpId, userVerification: 'required', timeout: challengeLifetime });
  const challengeToken = await storeChallenge(env, scope, 'authentication', options.challenge);
  return { challengeToken, options };
}

export async function finishPasskeyAuthentication(
  env: Env, origin: string, challengeToken: string | undefined, credential: unknown,
): Promise<string> {
  const scope = relyingParty(env, origin);
  const challenge = await consumeChallenge(env, scope, 'authentication', challengeToken);
  const error = new AppError(401, invalidAuthentication);
  const response = readCredential<AuthenticationResponseJSON>(credential, error);
  const stored = await env.DB.prepare(`SELECT p.id,p.user_id,p.public_key,p.counter FROM passkeys p
    JOIN users u ON u.id = p.user_id WHERE p.rp_id = ? AND p.credential_id = ? AND u.is_active = 1`)
    .bind(scope.rpId, response.id).first<StoredPasskey>();
  if (!stored || response.response.userHandle !== isoBase64URL.fromBuffer(userHandle(stored.user_id))) throw error;
  const result = await verifyAuthenticationResponse({
    response, expectedChallenge: challenge, expectedOrigin: scope.origin, expectedRPID: scope.rpId, requireUserVerification: true,
    credential: { id: response.id, publicKey: isoBase64URL.toBuffer(stored.public_key), counter: stored.counter },
  }).catch(() => { throw error; });
  if (!result.verified) throw error;

  const { newCounter } = result.authenticationInfo;
  const token = randomToken();
  const tokenHash = await sha256(token);
  // Check the current counter and account in the transaction that issues the session.
  const [session] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO sessions(token_hash,user_id,email,expires_at)
      SELECT ?,u.id,u.email,? FROM passkeys p JOIN users u ON u.id = p.user_id
      WHERE p.id = ? AND u.is_active = 1 AND (p.counter < ? OR (p.counter = 0 AND ? = 0)) RETURNING user_id`)
      .bind(tokenHash, Date.now() + sessionAgeSeconds * 1000, stored.id, newCounter, newCounter),
    env.DB.prepare(`UPDATE passkeys SET counter = ?, last_used_at = CURRENT_TIMESTAMP
      WHERE id = ? AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?)`)
      .bind(newCounter, stored.id, tokenHash),
  ]);
  if (!session.results.length) throw error;
  return token;
}

export async function listPasskeys(env: Env, actor: Actor): Promise<PasskeyDevice[]> {
  const { results } = await env.DB.prepare('SELECT id,label,created_at,last_used_at FROM passkeys WHERE user_id = ? ORDER BY id DESC')
    .bind(actor.id).all<PasskeyDevice>();
  return results;
}

export async function renamePasskey(env: Env, actor: Actor, id: number, labelInput: unknown): Promise<void> {
  const label = text(labelInput, '裝置名稱', 80);
  const updated = await env.DB.prepare('UPDATE passkeys SET label = ? WHERE id = ? AND user_id = ? RETURNING id')
    .bind(label, id, actor.id).first();
  if (!updated) throw new AppError(404, '找不到此通行密鑰。');
}

export async function removePasskey(env: Env, actor: Actor, id: number): Promise<void> {
  const deleted = await env.DB.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ? RETURNING id')
    .bind(id, actor.id).first();
  if (!deleted) throw new AppError(404, '找不到此通行密鑰。');
}
