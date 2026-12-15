import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('generation failures preserve partial thinking and record content-free evidence', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamapack-generation-'));
  const previous = process.env.LLAMAPACK_DATA;
  process.env.LLAMAPACK_DATA = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.LLAMAPACK_DATA;
    else process.env.LLAMAPACK_DATA = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let saved, deleted = false;
  t.mock.module('../server/db.js', { namedExports: {
    messageUpdate: (id, patch) => (saved = { id, ...patch }),
    messageDelete: () => { deleted = true; },
  } });
  t.mock.module('../server/settings.js', { namedExports: { resolveChat: () => ({}), getSettings: () => ({ tools: { on: {}, ask: {} } }) } });
  t.mock.module('../server/llama.js', { namedExports: {
    ensureLoaded: () => assert.fail('Unexpected model load'),
    baseUrl: () => 'http://synthetic.invalid',
    getState: () => ({ pid: 123, modelPath: '/synthetic/model.gguf', props: { nCtx: 8192 } }),
  } });
  const terminal = [];
  t.mock.method(console, 'error', (s) => terminal.push(s));
  const { complete } = await import('../server/chat.js');
  const target = { id: 1, content: '', reasoning: '' };
  const body = { messages: [{ role: 'user', content: 'PRIVATE_PROMPT_SENTINEL' }] };
  const events = [];
  const emit = (type, data) => events.push({ type, data });
  const line = 'data: {"choices":[{"delta":{"reasoning_content":"PRIVATE_THINK_SENTINEL"}}]}\n\n';

  t.mock.method(globalThis, 'fetch', async () => new Response(line));
  await complete(1, target, { ...body }, { emit, signal: new AbortController().signal });
  assert.equal(saved.reasoning, 'PRIVATE_THINK_SENTINEL');
  assert.equal(saved.stats.finish, 'error');
  assert.ok(events.find((e) => e.type === 'error').data.requestId);
  let records = fs.readFileSync(path.join(dir, 'diagnostics.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(records.some((r) => r.code === 'STREAM_TRUNCATED' && r.phase === 'thinking'));

  t.mock.method(globalThis, 'fetch', async () => {
    throw Object.assign(new TypeError('PRIVATE_ERROR_SENTINEL'), { cause: { code: 'UND_ERR_SOCKET' } });
  });
  await complete(1, target, { ...body }, { emit, signal: new AbortController().signal });
  assert.equal(deleted, true);

  t.mock.method(globalThis, 'fetch', async () => new Response('{"error":{"message":"PRIVATE_HTTP_SENTINEL"}}', { status: 500 }));
  await complete(1, target, { ...body }, { emit, signal: new AbortController().signal });

  const ctrl = new AbortController();
  t.mock.method(globalThis, 'fetch', async () => { ctrl.abort(); throw new DOMException('Aborted', 'AbortError'); });
  await complete(1, target, { ...body }, { emit, signal: ctrl.signal });
  assert.equal(saved.stats.finish, 'stopped');

  t.mock.method(globalThis, 'fetch', async () => new Response(line + 'data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
  await complete(1, target, { ...body }, { emit, signal: new AbortController().signal });
  assert.equal(saved.stats.finish, 'stop');
  const text = fs.readFileSync(path.join(dir, 'diagnostics.jsonl'), 'utf8');
  records = text.trim().split('\n').map(JSON.parse);
  assert.ok(records.some((r) => r.code === 'UND_ERR_SOCKET' && r.category === 'transport'));
  assert.ok(records.some((r) => r.httpStatus === 500 && r.category === 'http'));
  assert.equal(records.filter((r) => r.event === 'generation_error').length, 3);
  assert.equal(records.at(-1).outcome, 'complete');
  assert.ok(!text.includes('PRIVATE_'));
  assert.ok(!terminal.join('').includes('PRIVATE_'));
});
