import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { renderMarkdown } from '../public/js/md.js';

test('Markdown images require a click to contact their host', () => {
  const html = renderMarkdown('![diagram](https://example.org/chart.png)');
  assert.doesNotMatch(html, /<img|src=/);
  assert.match(html, /href="https:\/\/example.org\/chart.png"/);
  assert.match(html, /noreferrer/);
});

test('fresh local app uses private defaults and rejects foreign browser origins', { timeout: 15000 }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'llamapack-home-'));
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { HOME: home, LLAMAPACK_DATA: path.join(home, 'data'), LLAMAPACK_PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });
  const [line] = await Promise.race([
    once(child.stdout, 'data'),
    once(child, 'exit').then(() => { throw new Error('Server exited during startup'); }),
  ]);
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/);
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /img-src 'self' data: blob:/);
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.match(await page.text(), /appearance.js/);
  const state = await (await fetch(url + '/api/state')).json();
  assert.deepEqual(state.settings.tools.on, {});
  assert.equal(state.settings.tts.enabled, false);
  assert.equal(state.settings.tts.voiceDir, '');
  assert.deepEqual(state.settings.modelDirs, []);
  const chats = url + '/api/chats';
  const post = origin => fetch(chats, { method: 'POST', headers: { origin }, body: '{}' });
  assert.equal((await post('https://example.org')).status, 403);
  assert.deepEqual(await (await fetch(chats)).json(), []);
  assert.equal((await post(url)).status, 200);
  assert.equal((await (await fetch(chats)).json()).length, 1);
});
