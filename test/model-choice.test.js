import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

test('agent and character turns resolve configured, per-chat and manual models', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamapack-models-'));
  const previous = process.env.LLAMAPACK_DATA;
  process.env.LLAMAPACK_DATA = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.LLAMAPACK_DATA;
    else process.env.LLAMAPACK_DATA = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const [manual, fixed, local] = ['manual', 'fixed', 'local'].map((name) => path.join(dir, name + '.gguf'));
  for (const file of [manual, fixed, local]) fs.writeFileSync(file, '');
  const legacy = new DatabaseSync(path.join(dir, 'llamapack.db'));
  legacy.exec("CREATE TABLE rooms(chat_id INTEGER PRIMARY KEY, config TEXT); CREATE TABLE agents(id INTEGER PRIMARY KEY, data TEXT, created INTEGER, updated INTEGER)");
  legacy.prepare('INSERT INTO agents VALUES(1,?,0,0)').run(JSON.stringify({ name: 'Guide', model: fixed }));
  legacy.prepare('INSERT INTO rooms VALUES(99,?)').run(JSON.stringify({ members: [{ agentId: 1, model: fixed }, { agentId: 1, model: local }] }));
  legacy.close();

  const loads = [], requests = [];
  let state = { status: 'ready', modelPath: manual, manualModel: manual };
  t.mock.module('../server/llama.js', { namedExports: {
    getState: () => state, baseUrl: () => 'http://synthetic.invalid', runtimeFor: () => null,
    ensureLoaded: async (model) => { loads.push(model); return state = { ...state, modelPath: model, status: 'ready' }; },
  } });
  const db = await import('../server/db.js');
  const chat = await import('../server/chat.js');
  const room = await import('../server/room.js');
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url.endsWith('/apply-template')) return Response.json({ prompt: 'short' });
    if (url.endsWith('/tokenize')) return Response.json({ tokens: [1] });
    const body = JSON.parse(opts.body);
    requests.push(body);
    if (!body.stream) return Response.json({});
    return new Response('data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  assert.deepEqual(db.roomGet(99).members.map((m) => m.model), [null, local]);

  const agent = db.agentGet(1);
  const a = db.chatCreate({ roleplay: { agentId: agent.id, chatModel: local, useCharacterSettings: true } });
  const b = db.chatCreate({ roleplay: { agentId: agent.id } });
  const say = async (id, expected, activeSettings) => {
    await chat.generate(id, { activeSettings, user: { content: 'Hello' } }, () => {});
    assert.equal(db.messageList(id).at(-1).stats.model, path.basename(expected));
  };
  await say(a.id, fixed);
  db.agentSave({ ...agent, model: null });
  await say(a.id, local);
  await say(b.id, manual);
  const card = db.promptSave({ name: 'Captain', character: { enabled: true, model: fixed } });
  const cardChat = db.chatCreate({ systemMode: 'prompt', promptId: card.id, roleplay: { chatModel: local, useCharacterSettings: true } });
  await say(cardChat.id, fixed);
  assert.deepEqual(await chat.prewarm(a.id), { skipped: true });
  db.promptSave({ ...card, character: { ...card.character, model: null } });
  await say(cardChat.id, local);

  const group = room.create({ config: { useCharacterSettings: true, members: [
    { key: 'a', name: 'Guide', agentId: agent.id, model: local },
    { key: 'b', name: 'Guest' },
  ] } });
  const id = group.chat.id;
  async function speak(member, expected) {
    const ended = new Promise((resolve) => {
      const listener = (e) => {
        if (e.id === id && e.type === 'state' && e.data.ended) {
          room.events.off('event', listener);
          resolve(e.data.ended);
        }
      };
      room.events.on('event', listener);
    });
    room.start(id, { member });
    assert.equal(await ended, 'done');
    assert.equal(db.messageList(id).at(-1).stats.model, path.basename(expected));
  }
  db.agentSave(agent);
  await speak('a', fixed);
  await speak('b', manual);
  db.agentSave({ ...agent, model: null });
  await speak('a', local);
  state = { ...state, manualModel: fixed };
  await speak('b', fixed);
  const activeSettings = { model: manual, sampler: { temperature: 0.39, top_k: 7 }, thinking: { mode: 'off' } };
  const reset = () => {
    state = { status: 'ready', manualModel: manual, modelPath: manual, props: { nCtx: 16384, thinking: { toggle: true } } };
    loads.length = requests.length = 0;
  };
  const pilot = db.agentSave({ ...agent, name: 'Pilot', sampler: { temperature: 0.8 }, thinking: { mode: 'on' } });
  const captain = db.promptSave({ ...card, character: { enabled: true, model: local, description: 'Lead the crew.' },
    text: 'You are {{char}}.', overrides: true, sampler: { temperature: 0.9, top_p: 0.5 }, thinking: { mode: 'on' } });
  const prompt = { systemMode: 'prompt', promptId: captain.id };
  db.profileSet(manual, { sampler: { min_p: 0.05 }, preset: 'none' });

  await t.test('solo chats and prewarming inherit current settings without copying saved overrides', async () => {
    reset();
    const c = db.chatCreate({ ...prompt, roleplay: { agentId: pilot.id, character: { name: pilot.name } } });
    const direct = db.chatCreate(prompt);
    await chat.prewarm(c.id, null, activeSettings);
    await say(c.id, manual, activeSettings);
    await say(direct.id, manual, activeSettings);
    assert.equal(requests.length, 3);
    for (const body of requests) {
      assert.equal(body.temperature, 0.39);
      assert.equal(body.top_k, 7);
      assert.equal(body.top_p, undefined);
      assert.equal(body.min_p, 0.05);
      assert.equal(body.chat_template_kwargs.enable_thinking, false);
      assert.match(body.messages[0].content, /Lead the crew/);
    }
    assert.deepEqual(loads, []);
    assert.deepEqual(db.chatGet(c.id).sampler, {});
    db.chatUpdate(c.id, { roleplay: { ...c.roleplay, useCharacterSettings: true } });
    await say(c.id, fixed, activeSettings);
    assert.equal(requests.at(-1).temperature, 0.8);
    assert.equal(requests.at(-1).top_p, 0.5);
    assert.equal(requests.at(-1).top_k, undefined);
    assert.equal(requests.at(-1).chat_template_kwargs.enable_thinking, true);
    db.chatUpdate(c.id, { roleplay: c.roleplay, sampler: { temperature: 0 } });
    await say(c.id, manual, activeSettings);
    assert.equal(requests.at(-1).temperature, 0);
    assert.deepEqual(loads, [fixed, manual]);
  });

  await t.test('automatic turns share one loaded context, switch perspectives and support distinct models on demand', async () => {
    reset();
    const { chat: { id }, config } = room.create({ config: { members: [
      { ...pilot, key: 'one', agentId: pilot.id, system: { mode: 'custom', text: 'Fly the ship.' } },
      { name: 'Skipper', key: 'two', system: { mode: 'prompt', promptId: captain.id } },
    ] } });
    assert.equal(config.useCharacterSettings, false);
    room.post(id, { content: 'Go' });
    async function round() {
      let replies = 0;
      const ended = new Promise((resolve) => {
        const onEvent = (e) => {
          if (e.id !== id) return;
          if (e.type === 'start' && ++replies === 2) room.setAuto(id, false);
          if (e.type === 'state' && e.data.ended) {
            room.events.off('event', onEvent);
            resolve(e.data.ended);
          }
        };
        room.events.on('event', onEvent);
      });
      room.start(id, { auto: true, activeSettings });
      assert.equal(await ended, 'done');
    }
    await round();
    assert.deepEqual(loads, []);
    assert.equal(requests.length, 2);
    assert.match(requests[0].messages[0].content, /You are Pilot[\s\S]*Fly the ship/);
    assert.match(requests[1].messages[0].content, /You are Skipper[\s\S]*You are Skipper.[\s\S]*Lead the crew/);
    assert.match(requests[1].messages.at(-1).content, /Pilot: Hello/);
    for (const body of requests) {
      assert.equal(body.temperature, 0.39);
      assert.equal(body.top_k, 7);
      assert.equal(body.chat_template_kwargs.enable_thinking, false);
    }
    assert.equal(state.props.nCtx, 16384);
    room.update(id, { config: { ...config, useCharacterSettings: true } });
    await round();
    assert.deepEqual(loads, [fixed, local]);
    assert.deepEqual(requests.slice(2).map(b => b.temperature), [0.8, 0.9]);
    room.update(id, { config });
    await round();
    assert.deepEqual(loads, [fixed, local, manual]);
    assert.equal(requests.at(-1).temperature, 0.39);
  });

  state = { status: 'idle', manualModel: null, modelPath: null };
  await assert.rejects(say(b.id, manual), /Load a model/);
  assert.equal(db.messageList(b.id).length, 2);
});

test('a send waits for the latest chat model choice to finish saving', async (t) => {
  const { S, updateChat, flushChat } = await import('../public/js/state.js');
  S.chat = { id: 42, roleplay: {} };
  const writes = [];
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, '/api/chats/42');
    writes.push(JSON.parse(opts.body).roleplay.chatModel);
    if (writes.length === 1) { started.resolve(); await release.promise; }
    return Response.json({});
  });
  updateChat({ roleplay: { chatModel: 'first.gguf' } });
  const firstSave = flushChat();
  await started.promise;
  updateChat({ roleplay: { chatModel: 'second.gguf' } });
  const beforeSend = flushChat();
  assert.deepEqual(writes, ['first.gguf']);
  release.resolve();
  assert.equal(await firstSave, true);
  assert.equal(await beforeSend, true);
  assert.deepEqual(writes, ['first.gguf', 'second.gguf']);
});

test('character drafts follow model changes without leaking overrides into the next chat', async (t) => {
  const { S, newChat, updateChat, resolve, activeSettings, nextChatModel } = await import('../public/js/state.js');
  const storage = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  const load = (modelPath) => {
    S.server = { status: 'ready', manualModel: modelPath, modelPath };
    S.profilePath = modelPath;
    S.profile = { preset: 'none', sampler: { min_p: 0.02 } };
  };
  const agent = { id: 7, model: 'blue', sampler: { top_k: 3 }, thinking: { mode: 'on' } };
  Object.assign(S, { settings: {}, agents: [agent], prompts: [] });
  load('blue');
  newChat();
  updateChat({ sampler: { temperature: 0.5 } });
  load('red');
  newChat();
  updateChat({ sampler: { temperature: 0.2 }, thinking: { mode: 'off' } });
  const original = activeSettings();
  newChat({ roleplay: { agentId: agent.id } });
  assert.equal(nextChatModel(), 'red');
  assert.deepEqual(S.chat.sampler, {});
  assert.deepEqual(resolve().sampler, { min_p: 0.02, temperature: 0.2 });
  assert.equal(resolve().thinking.mode, 'off');
  load('blue');
  assert.deepEqual(resolve().sampler, { min_p: 0.02, temperature: 0.5 });
  updateChat({ roleplay: { ...S.chat.roleplay, useCharacterSettings: true } });
  assert.equal(resolve().sampler.top_k, 3);
  assert.equal(resolve().thinking.mode, 'on');
  updateChat({ sampler: { temperature: 0.7 }, thinking: { mode: 'auto' } });
  assert.equal(resolve().sampler.temperature, 0.7);
  newChat();
  assert.deepEqual(S.chat.sampler, { temperature: 0.5 });
  load('red');
  assert.deepEqual(activeSettings(), original);
});
