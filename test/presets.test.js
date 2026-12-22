import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamapack-presets-'));
const previous = process.env.LLAMAPACK_DATA;
process.env.LLAMAPACK_DATA = dir;
test.after(() => {
  if (previous === undefined) delete process.env.LLAMAPACK_DATA;
  else process.env.LLAMAPACK_DATA = previous;
  fs.rmSync(dir, { recursive: true, force: true });
});

const { metaSet, profileSet, promptSave } = await import('../server/db.js');
const { matchPreset, presetList } = await import('../server/presets.js');
const { resolveChat } = await import('../server/settings.js');
const { buildBody } = await import('../server/chat.js');

function model(file, metadata = {}) {
  const p = path.join(dir, file);
  fs.writeFileSync(p, '');
  const { size, mtimeMs } = fs.statSync(p);
  metaSet(p, size, mtimeMs, { projectorDim: null, ...metadata });
  return p;
}

test('Auto recognizes GGUF names, architecture and base models without matching neighboring releases', () => {
  assert.equal(matchPreset(model('Qwen4-35B-A3B-Q4_K_M.gguf')), 'qwen4');
  assert.equal(matchPreset(model('renamed.gguf', { arch: 'qwen4exp' })), 'qwen4');
  assert.equal(matchPreset(model('tune.gguf', { basename: 'Qwen 4' })), 'qwen4');
  assert.equal(matchPreset(model('Qwen3.8-27B.gguf')), 'qwen3.8');
  assert.equal(matchPreset(model('Qwen40.gguf')), null);
  assert.equal(matchPreset(model('Qwen4.5.gguf')), null);
  assert.equal(matchPreset(model('Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf')), 'muse-glimmer-1.5');
  assert.equal(matchPreset(model('meta.gguf', { baseModels: ['https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B'] })), 'muse-glimmer-1.5');
  assert.equal(matchPreset(model('muse-glimmer-30B.gguf', { arch: 'muse-glimmer' })), null);
  assert.equal(matchPreset(model('Muse-Glimmer-1.50.gguf')), null);
});

test('Qwen4 uses the template default in Auto and switches all sampler values with thinking', () => {
  const file = model('Qwen-4-35B.gguf');
  const on = { temperature: 1, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 0, repeat_penalty: 1 };
  const off = { ...on, temperature: 0.7, top_p: 0.8, presence_penalty: 1.5 };
  for (const defaultOn of [true, false]) {
    const probe = { toggle: true, defaultOn };
    assert.deepEqual(resolveChat({}, file, probe).sampler, defaultOn ? on : off);
    for (const [mode, expected] of [['on', on], ['off', off]]) {
      const chat = { thinking: { mode } };
      assert.deepEqual(resolveChat(chat, file, probe).sampler, expected);
      const { body } = buildBody(chat, [], file);
      assert.equal(body.chat_template_kwargs.enable_thinking, mode === 'on');
      for (const [key, value] of Object.entries(expected)) assert.equal(body[key], value, key);
    }
  }
});

test('Muse Glimmer 1.5 uses Meta’s three settings for every effort, including templates without a toggle', () => {
  const file = model('glimmer.gguf', { arch: 'muse-glimmer', name: 'Muse Glimmer 1.5 30B' });
  const expected = { temperature: 1, top_p: 0.95, top_k: 64 };
  for (const effort of ['low', 'medium', 'high', 'xhigh']) {
    const chat = { thinking: { effort } };
    assert.deepEqual(resolveChat(chat, file, { toggle: false, defaultOn: false }).sampler, expected);
    assert.deepEqual(resolveChat(chat, file, { toggle: true, defaultOn: true }).sampler, expected);
  }
});

test('manual presets, None and model, prompt and chat overrides retain precedence', () => {
  const file = model('Qwen4.gguf');
  for (const id of ['qwen4', 'muse-glimmer-1.5']) assert.ok(presetList().some(p => p.id === id));
  profileSet(file, { preset: 'none' });
  assert.deepEqual(resolveChat({}, file).sampler, {});
  profileSet(file, { preset: 'muse-glimmer-1.5' });
  assert.equal(resolveChat({}, file).sampler.top_k, 64);
  profileSet(file, { preset: 'auto', sampler: { top_k: 9, top_p: 0.9 } });
  const prompt = promptSave({ overrides: true, thinking: { mode: 'off' }, sampler: { top_p: 0.6, temperature: 0.2 } });
  const chat = { systemMode: 'prompt', promptId: prompt.id, sampler: { temperature: 0 } };
  assert.deepEqual(resolveChat(chat, file).sampler, {
    top_k: 9, top_p: 0.6, temperature: 0, min_p: 0, repeat_penalty: 1, presence_penalty: 1.5,
  });
});
