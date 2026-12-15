import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('logs only allowed metadata and rotates bounded files', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamapack-diagnostics-'));
  const previous = process.env.LLAMAPACK_DATA;
  process.env.LLAMAPACK_DATA = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.LLAMAPACK_DATA;
    else process.env.LLAMAPACK_DATA = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { diagnostic, errorCode } = await import('../server/diagnostics.js');
  const terminal = [];
  t.mock.method(console, 'error', (s) => terminal.push(s));
  diagnostic('generation_error', { category: 'transport', code: 'UND_ERR_SOCKET', chunks: 7,
    message: 'PRIVATE_SENTINEL', stack: 'PRIVATE_SENTINEL', body: { messages: ['PRIVATE_SENTINEL'] },
    phase: 'PRIVATE_SENTINEL', pid: 'PRIVATE_SENTINEL', requestId: 'PRIVATE_SENTINEL' });
  const file = path.join(dir, 'diagnostics.jsonl');
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!text.includes('PRIVATE_SENTINEL'));
  assert.ok(!terminal.join('').includes('PRIVATE_SENTINEL'));
  assert.equal(JSON.parse(text).code, 'UND_ERR_SOCKET');
  assert.equal(JSON.parse(text).chunks, 7);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(errorCode({ cause: { code: 'ECONNRESET', message: 'PRIVATE_SENTINEL' } }), 'ECONNRESET');
  assert.equal(errorCode({ code: 'PRIVATE_SENTINEL' }), undefined);
  fs.writeFileSync(file, 'x'.repeat(1024 * 1024));
  diagnostic('llama_exit', { signal: 'SIGABRT', expected: false });
  assert.equal(fs.statSync(`${file}.1`).size, 1024 * 1024);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).signal, 'SIGABRT');
});
