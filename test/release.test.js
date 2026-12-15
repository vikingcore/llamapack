import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exportSource, manifest } from '../scripts/release.mjs';

test('source export excludes synthetic app data, credentials, extra files and Git history', t => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'llamapack-export-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.resolve(import.meta.dirname, '..');
  for (const name of manifest) {
    assert.match(name, /^(?:public\/|server\/|scripts\/|test\/|docs\/|\.gitignore$|LICENSE$|README\.md$|package\.json$|requirements-tts\.txt$)/);
    const file = path.join(tmp, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(path.join(root, name), file);
  }
  for (const name of ['data/llamapack.db', 'data/llamapack.db-wal', 'data/diagnostics.jsonl.1',
    'data/images/a.png', 'data/files/notes.txt', '.env', '.git/config', '.venv-tts/pyvenv.cfg',
    'server/extra.js', 'test/private.json', 'public/voice.wav', 'docs/backup.log']) {
    const file = path.join(tmp, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'SYNTHETIC_PRIVATE_MARKER');
  }
  const out = exportSource(tmp);
  const paths = fs.readdirSync(out, { recursive: true }).filter(f => fs.statSync(path.join(out, f)).isFile());
  assert.deepEqual(paths.sort(), manifest);
  for (const name of paths) {
    assert.deepEqual(fs.readFileSync(path.join(out, name)), fs.readFileSync(path.join(root, name)));
  }
  const screenshot = path.join(tmp, 'docs/media/overview.png');
  fs.appendFileSync(screenshot, 'SYNTHETIC_PRIVATE_MARKER');
  assert.throws(() => exportSource(tmp), /Unexpected demo media contents/);
  fs.copyFileSync(path.join(root, 'docs/media/overview.png'), screenshot);
  fs.appendFileSync(path.join(tmp, 'README.md'), 'nobody' + '@example.invalid');
  assert.throws(() => exportSource(tmp), /possible private content/);
  fs.unlinkSync(path.join(tmp, 'README.md'));
  fs.symlinkSync('data/files/notes.txt', path.join(tmp, 'README.md'));
  assert.throws(() => exportSource(tmp), /Unexpected source file/);
});
