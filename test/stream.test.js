import test from 'node:test';
import assert from 'node:assert/strict';
import { readSSE } from '../server/stream.js';

function response(text, step = 1) {
  const bytes = new TextEncoder().encode(text);
  return new Response(new ReadableStream({ start(c) {
    for (let i = 0; i < bytes.length; i += step) c.enqueue(bytes.slice(i, i + step));
    c.close();
  } }));
}

test('handles split UTF-8, CRLF and DONE', async () => {
  const events = [];
  await readSSE(response(': ping\r\ndata: {"choices":[{"delta":{"reasoning_content":"考"}}]}\r\n\r\ndata: [DONE]\r\n\r\n'), (e) => events.push(e));
  assert.equal(events[0].choices[0].delta.reasoning_content, '考');
});

test('accepts a final finish event without a trailing newline', async () => {
  const events = [];
  await readSSE(response('data: {"choices":[{"finish_reason":"stop"}]}'), (e) => events.push(e));
  assert.equal(events.length, 1);
});

test('rejects silent EOF during thinking', async () => {
  await assert.rejects(readSSE(response('data: {"choices":[{"delta":{"reasoning_content":"synthetic"}}]}\n\n'), () => {}), { code: 'STREAM_TRUNCATED' });
});

test('invalid payload errors do not echo payload text', async () => {
  await assert.rejects(readSSE(response('data: PRIVATE_SENTINEL\n\n'), () => {}), (e) => {
    assert.equal(e.code, 'STREAM_INVALID_JSON');
    assert.ok(!e.message.includes('PRIVATE_SENTINEL'));
    return true;
  });
});

test('delivers upstream error events', async () => {
  const events = [];
  await readSSE(response('error: {"message":"synthetic error"}\n\ndata: [DONE]\n\n'), (e) => events.push(e));
  assert.equal(events[0].error.message, 'synthetic error');
});

test('preserves nested transport codes on a broken response body', async () => {
  let step = 0;
  const res = new Response(new ReadableStream({ pull(c) {
    if (step++ === 0) c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"reasoning_content":"synthetic"}}]}\n\n'));
    else c.error(Object.assign(new TypeError('terminated'), { cause: { code: 'UND_ERR_SOCKET' } }));
  } }));
  await assert.rejects(readSSE(res, () => {}), (e) => e.cause?.code === 'UND_ERR_SOCKET');
});

test('rejects an absent response body', async () => {
  await assert.rejects(readSSE(new Response(null), () => {}), { code: 'STREAM_NO_BODY' });
});
