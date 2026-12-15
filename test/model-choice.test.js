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

  let state = { status: 'ready', modelPath: manual, manualModel: manual };
  t.mock.module('../server/llama.js', { namedExports: {
    getState: () => state, baseUrl: () => 'http://synthetic.invalid', runtimeFor: () => null,
    ensureLoaded: async (model) => (state = { ...state, modelPath: model, status: 'ready' }),
  } });
  const db = await import('../server/db.js');
  const chat = await import('../server/chat.js');
  const room = await import('../server/room.js');
  t.mock.method(globalThis, 'fetch', async () => new Response('data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
  assert.deepEqual(db.roomGet(99).members.map((m) => m.model), [null, local]);

  const agent = db.agentGet(1);
  const a = db.chatCreate({ roleplay: { agentId: agent.id, chatModel: local } });
  const b = db.chatCreate({ roleplay: { agentId: agent.id } });
  const say = async (id, expected) => {
    await chat.generate(id, { user: { content: 'Hello' } }, () => {});
    assert.equal(db.messageList(id).at(-1).stats.model, path.basename(expected));
  };
  await say(a.id, fixed);
  db.agentSave({ ...agent, model: null });
  await say(a.id, local);
  await say(b.id, manual);
  const card = db.promptSave({ name: 'Captain', character: { enabled: true, model: fixed } });
  const cardChat = db.chatCreate({ systemMode: 'prompt', promptId: card.id, roleplay: { chatModel: local } });
  await say(cardChat.id, fixed);
  assert.deepEqual(await chat.prewarm(a.id), { skipped: true });
  db.promptSave({ ...card, character: { ...card.character, model: null } });
  await say(cardChat.id, local);

  const group = room.create({ config: { members: [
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
