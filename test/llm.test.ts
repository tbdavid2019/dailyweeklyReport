import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { completeJson, LlmError } from '../src/llm';
import type { Env } from '../src/env';

const primary = { LLM_BASE_URL: 'https://main.example/v1', LLM_MODEL: 'main', LLM_API_KEY: 'primary' } as Env;
const dual = { ...primary, LLM_FALLBACK_BASE_URL: 'https://backup.example/v1/', LLM_FALLBACK_MODEL: 'backup', LLM_FALLBACK_API_KEY: 'secondary' };
const ok = () => Response.json({ choices: [{ message: { content: '{"summary":"done"}' } }] });
const validate = (value: unknown) => {
  if (typeof value !== 'object' || !value || !('summary' in value) || typeof value.summary !== 'string') throw new Error();
  return value.summary;
};
function simulate(t: TestContext, ...replies: Array<(init?: RequestInit) => Response | Promise<Response>>) {
  const calls: Array<{ url: string; model: string; auth: string }> = [];
  t.mock.method(globalThis, 'fetch', (url: URL, init?: RequestInit) => {
    calls.push({ url: url.href, model: JSON.parse(String(init?.body)).model, auth: new Headers(init?.headers).get('Authorization')! });
    return Promise.resolve(replies[calls.length - 1](init));
  });
  return calls;
}

test('primary success only sends to the primary model', async t => {
  const calls = simulate(t, ok);
  assert.equal(await completeJson(dual, 'Summarize', 'text', validate), 'done');
  assert.deepEqual(calls, [{ url: 'https://main.example/v1/chat/completions', model: 'main', auth: 'Bearer primary' }]);
});

for (const [label, reply] of [
  ['limit', () => new Response(null, { status: 429 })],
  ['invalid output', () => Response.json({ choices: [{ message: { content: '{}' } }] })],
  ['timeout', (init?: RequestInit) => {
    init!.signal!.throwIfAborted();
    return new Response(null, { status: 599 });
  }],
] as const) {
  test(`${label} switches to the independently configured fallback`, async t => {
    if (label === 'timeout') {
      const aborted = AbortSignal.abort(new DOMException('Timed out', 'TimeoutError'));
      t.mock.method(AbortSignal, 'timeout', (ms: number) => ms === 5 ? aborted : new AbortController().signal, { times: 1 });
    }
    const calls = simulate(t, reply, ok);
    assert.equal(await completeJson({ ...dual, LLM_TIMEOUT_MS: '5' }, 'Summarize', 'text', validate), 'done');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], { url: 'https://backup.example/v1/chat/completions', model: 'backup', auth: 'Bearer secondary' });
  });
}

test('dual failures surface a retryable error, with exactly one attempt per endpoint', async t => {
  const failure = () => new Response(null, { status: 503 });
  const calls = simulate(t, failure, failure);
  await assert.rejects(completeJson(dual, 'Summarize', 'text', validate), error => error instanceof LlmError && error.retryable);
  assert.equal(calls.length, 2);
});

test('missing fallback and non-retryable errors avoid a second request', async t => {
  const calls = simulate(t, () => new Response(null, { status: 503 }), () => new Response(null, { status: 401 }));
  await assert.rejects(completeJson(primary, 'Summarize', 'text', validate), { upstreamStatus: 503 });
  await assert.rejects(completeJson(dual, 'Summarize', 'text', validate), { retryable: false, upstreamStatus: 401 });
  assert.equal(calls.length, 2);
});

test('a fallback configuration or authentication failure preserves the primary transient error', async t => {
  const unavailable = () => new Response(null, { status: 503 });
  const calls = simulate(t, unavailable, () => new Response(null, { status: 401 }), unavailable);
  for (const env of [dual, { ...dual, LLM_FALLBACK_API_KEY: undefined }]) {
    await assert.rejects(completeJson(env, 'Summarize', 'text', validate), { retryable: true, upstreamStatus: 503 });
  }
  assert.equal(calls.length, 3);
});
