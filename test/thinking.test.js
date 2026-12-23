import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { thinkingCycle } from '../public/js/state.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamapack-thinking-'));
const previous = process.env.LLAMAPACK_DATA;
process.env.LLAMAPACK_DATA = dir;
test.after(() => {
  if (previous === undefined) delete process.env.LLAMAPACK_DATA;
  else process.env.LLAMAPACK_DATA = previous;
  fs.rmSync(dir, { recursive: true, force: true });
});

const { probeThinking } = await import('../server/llama.js');
const { promptSave } = await import('../server/db.js');
const levels = ['low', 'medium', 'high', 'xhigh'];

test('composer cycles only the available choices and keeps independent settings', () => {
  for (const [probe, choices] of [
    [{ toggle: true, efforts: ['minimal', ...levels, 'max'] }, ['on', 'off', 'auto', ...levels]],
    [{ toggle: true, efforts: ['low', 'high', 'xhigh'], defaultOn: false }, ['on', 'off', 'auto', 'low', 'high', 'xhigh']],
    [{ toggle: false, efforts: levels }, ['auto', ...levels]],
    [{ toggle: true, efforts: [] }, ['on', 'off', 'auto']],
    [null, ['on', 'off', 'auto']],
  ]) {
    let t = { mode: 'on', budget: 256, keep: 'off' };
    for (const choice of [...choices, choices[0]]) {
      const cycle = thinkingCycle(probe, t, t);
      assert.equal(cycle.current, choice);
      assert.equal(t.budget, 256);
      assert.equal(t.keep, 'off');
      if (levels.includes(choice)) assert.equal(t.mode, probe.toggle ? 'on' : 'auto');
      t = cycle.thinking;
    }
  }
  assert.equal(thinkingCycle({ toggle: false, efforts: [] }, {}, {}), null);
});

test('template detection and chat requests agree for switchable and always-on models', async t => {
  let probe;
  t.mock.module('../server/llama.js', { namedExports: {
    getState: () => ({ props: { thinking: probe } }), baseUrl: () => '', ensureLoaded: () => {},
  } });
  const { buildBody } = await import('../server/chat.js');
  const prompt = promptSave({ overrides: true, thinking: { mode: 'off', effort: 'medium' } });
  const chat = { systemMode: 'prompt', promptId: prompt.id };
  const request = thinking => buildBody({ ...chat, thinking }, [], null);
  for (const [toggle, strength, defaultLevel] of [[true, false, 'high'], [false, false, 'xhigh'], [false, true, 'high']]) {
    const render = t.mock.method(globalThis, 'fetch', async (_, opts) => {
      const { chat_template_kwargs: kw, reasoning_effort } = JSON.parse(opts.body);
      const level = (strength ? kw?.reasoning_strength : reasoning_effort) || defaultLevel;
      if (!strength && !levels.includes(level)) return new Response('', { status: 400 });
      return Response.json({ prompt: toggle && kw?.enable_thinking === false ? 'disabled' : level });
    });
    probe = await probeThinking({ supports_reasoning_effort: !strength }, strength ? 'reasoning_strength' : 'reasoning_effort');
    render.mock.restore();
    assert.equal(probe.toggle, toggle);
    assert.equal(probe.defaultOn, true);
    assert.equal(probe.effortDefault, defaultLevel);
    assert.deepEqual(probe.efforts, levels);

    let thinking = { mode: 'auto', effort: 'auto' };
    for (const current of ['auto', ...levels, ...(toggle ? ['on', 'off'] : []), 'auto']) {
      const { body, resolved } = request(thinking);
      const cycle = thinkingCycle(probe, resolved.thinking, thinking);
      assert.equal(cycle.current, current);
      const enabled = toggle && current !== 'auto' ? current !== 'off' : undefined;
      assert.equal(body.chat_template_kwargs?.enable_thinking, enabled);
      const effort = levels.includes(current) ? current : undefined;
      assert.equal(body.reasoning_effort, strength ? undefined : effort);
      assert.equal(body.chat_template_kwargs?.reasoning_strength, strength ? effort : undefined);
      thinking = cycle.thinking;
    }
  }
});
