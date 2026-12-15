import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { cardPrompt, promptText, chatSystem, openingFor, ROLEPLAY_INSTRUCTIONS } from '../public/js/roleplay.js';

test('plain chats retain their system prompt, and optional RP context is deterministic', () => {
  assert.equal(chatSystem('Be helpful.', {}, null, 'User'), 'Be helpful.');
  assert.equal(chatSystem('', { roleplay: { quiet: true } }, null, 'User'), '');
  assert.equal(chatSystem('', { roleplay: { character: null } }, { name: 'Card', character: { enabled: true, name: 'Card' } }, 'User'), '');
  const chat = { roleplay: { character: { name: 'Guide' }, persona: { name: 'Guest', description: 'A physician.' }, scene: 'An inn at midnight.', enabled: true, perspective: 'third', length: 'short' } };
  const system = chatSystem('You are {{char}}. Speak to {{user}}.', chat, null, 'Global name');
  assert.match(system, /You are Guide. Speak to Guest\./);
  assert.match(system, /A physician/);
  assert.match(system, /An inn at midnight/);
  assert.match(system, /third person/);
  assert.match(system, /1–2 short paragraphs/);
  assert.ok(system.includes(ROLEPLAY_INSTRUCTIONS));
  assert.equal(chatSystem('You are {{char}}. Speak to {{user}}.', chat, null, 'Global name'), system);
  assert.ok(!system.includes('Global name'));
});

test('cards retain structured fields, macros and selectable openings without duplicate prompt text', () => {
  const p = cardPrompt({ data: { name: 'Guide', system_prompt: 'Base instruction.', description: 'A captain.', personality: 'Thoughtful.', scenario: 'On a ship.', mes_example: '<START>\n<BOT>: Hello, <USER>.', post_history_instructions: 'Stay concise.', first_mes: '{{char}} waves at {{user}}.', alternate_greetings: ['<BOT> opens the door for <USER>.'] } });
  assert.equal(p.text, 'Base instruction.');
  assert.equal(p.character.description, 'A captain.');
  assert.match(promptText(p), /Example dialogue:\n\{\{char\}\}: Hello, \{\{user\}\}/);
  assert.equal(promptText(p).match(/A captain/g).length, 1);
  const c = { roleplay: { persona: { name: 'Guest' }, greetingIndex: 1 } };
  assert.equal(openingFor(c, p, 'User'), 'Guide opens the door for Guest.');
  assert.equal(openingFor({ roleplay: { greetingIndex: 99 } }, p, 'User'), 'Guide waves at User.');
  assert.equal(cardPrompt({ char_name: 'Legacy', char_persona: 'Old description', char_greeting: '<BOT> greets <USER>.' }).character.description, 'Old description');
});

test('RP persistence, legacy migration, and complete alternative replies', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamapack-rp-test-'));
  const previous = process.env.LLAMAPACK_DATA;
  process.env.LLAMAPACK_DATA = dir;
  t.after(() => { if (previous === undefined) delete process.env.LLAMAPACK_DATA; else process.env.LLAMAPACK_DATA = previous; fs.rmSync(dir, { recursive: true, force: true }); });
  // Old-format rows must survive the additive migrations unchanged.
  const old = new DatabaseSync(path.join(dir, 'llamapack.db'));
  old.exec(`CREATE TABLE prompts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', greeting TEXT NOT NULL DEFAULT '', overrides INTEGER NOT NULL DEFAULT 0, sampler TEXT NOT NULL DEFAULT '{}', thinking TEXT, created INTEGER, updated INTEGER);
    INSERT INTO prompts(name,text,greeting) VALUES('Legacy prompt','Keep this text','Hello');`);
  old.close();
  const db = await import('../server/db.js');
  const { resolveChat } = await import('../server/settings.js');
  assert.equal(db.promptGet(1).text, 'Keep this text');
  assert.deepEqual(db.promptGet(1).character, {});
  const p = db.promptSave(cardPrompt({ name: 'Guide', description: 'A captain.', first_mes: 'Hello, {{user}}.', alternate_greetings: ['Welcome aboard, {{user}}.'] }));
  const c = db.chatCreate({ systemMode: 'prompt', promptId: p.id, roleplay: { persona: { name: 'Guest' }, scene: 'At sea.', quiet: true } });
  assert.match(resolveChat(c, null).system, /A captain/);
  assert.match(resolveChat(c, null).system, /At sea/);
  const browserState = await import('../public/js/state.js');
  Object.assign(browserState.S, { chat: c, prompts: [p], settings: { userName: 'User' }, profile: null });
  assert.equal(browserState.resolve().system, resolveChat(c, null).system);
  assert.equal(browserState.greetingFor(c)[0].content, openingFor(c, p, 'User'));
  assert.equal(db.chatGet(c.id).roleplay.quiet, true);
  const u = db.messageAdd(c.id, { role: 'user', content: 'Roll a die.' });
  const call = { role: 'assistant', content: '', tool: { calls: [{ id: 'call1', name: 'dice', arguments: '{"sides":6}' }] } };
  const result = { role: 'tool', content: '4', tool: { id: 'call1', name: 'dice' } };
  db.messageAdd(c.id, call); db.messageAdd(c.id, result);
  db.messageAdd(c.id, { role: 'assistant', content: 'Four.', reasoning: 'Original thought', stats: { model: 'test-model', predictedN: 10 } });
  db.beginReplyAlternative(c.id);
  assert.deepEqual(db.messageList(c.id).map((m) => m.role), ['user']);
  db.messageAdd(c.id, { role: 'assistant', content: 'Six.' });
  db.finishReplyAlternative(c.id);
  assert.deepEqual(db.messageList(c.id).at(-1).alternatives, { anchor: u.id, selected: 1, count: 2 });
  db.selectReplyAlternative(c.id, u.id, 0);
  let messages = db.messageList(c.id);
  assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant']);
  assert.equal(messages.at(-1).content, 'Four.');
  assert.equal(messages.at(-1).reasoning, 'Original thought');
  assert.equal(messages.at(-1).stats.predictedN, 10);
  assert.equal(messages[1].tool.calls[0].id, messages[2].tool.id);
  db.messageUpdate(messages.at(-1).id, { content: 'Edited four.' });
  db.selectReplyAlternative(c.id, u.id, 1);
  assert.equal(db.messageList(c.id).at(-1).content, 'Six.');
  db.selectReplyAlternative(c.id, u.id, 0);
  assert.equal(db.messageList(c.id).at(-1).content, 'Edited four.');
  // State and the active version survive a fresh process opening the database.
  const reloaded = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `const db = await import(${JSON.stringify(new URL('../server/db.js', import.meta.url).href)}); console.log(JSON.stringify(db.messageList(${c.id})));`], { env: { ...process.env, LLAMAPACK_DATA: dir }, encoding: 'utf8' }));
  assert.equal(reloaded.at(-1).content, 'Edited four.');
  assert.equal(reloaded.at(-1).alternatives.count, 2);
  // A failed regeneration restores the saved reply, including its tool results.
  db.beginReplyAlternative(c.id);
  const empty = db.messageAdd(c.id, { role: 'assistant', content: '' });
  db.messageDelete(empty.id, { preserveChoices: true });
  db.finishReplyAlternative(c.id);
  assert.equal(db.messageList(c.id).at(-1).content, 'Edited four.');
  assert.equal(db.messageList(c.id).at(-1).alternatives.count, 2);
  // Historical selection requires explicit truncation and cannot cross chats.
  db.messageAdd(c.id, { role: 'user', content: 'Later turn' });
  db.messageAdd(c.id, { role: 'assistant', content: 'Later answer' });
  assert.throws(() => db.selectReplyAlternative(c.id, u.id, 1), /removing later messages/);
  assert.equal(db.messageList(c.id).at(-1).content, 'Later answer');
  assert.throws(() => db.selectReplyAlternative(db.chatCreate().id, u.id, 0), /not found/);
  db.selectReplyAlternative(c.id, u.id, 1, true);
  assert.equal(db.messageList(c.id).length, 2);
  // Duplication remaps turn anchors and preserves alternatives independently.
  const duplicate = db.chatCreate(c), ids = new Map();
  for (const m of db.messageList(c.id)) ids.set(m.id, db.messageAdd(duplicate.id, m).id);
  db.copyReplyChoices(c.id, duplicate.id, ids);
  db.selectReplyAlternative(duplicate.id, ids.get(u.id), 0);
  assert.equal(db.messageList(duplicate.id).at(-1).content, 'Edited four.');
  assert.equal(db.messageList(c.id).at(-1).content, 'Six.');
  db.messagesTruncate(c.id, u.id);
  db.messageAdd(c.id, { role: 'assistant', content: 'Fresh answer' });
  assert.equal(db.messageList(c.id).at(-1).alternatives, undefined);

  await t.test('generation sends only the selected alternative and restores replies on upstream failure', async () => {
    t.mock.module('../server/llama.js', { namedExports: {
      baseUrl: () => 'http://synthetic.invalid',
      ensureLoaded: () => assert.fail('Unexpected model load'),
      getState: () => ({ status: 'ready', pid: 1, modelPath: '/synthetic/model.gguf', manualModel: '/synthetic/model.gguf', props: { nCtx: 8192 } }),
     } });
    const { generate } = await import('../server/chat.js');
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      requests.push(JSON.parse(opts.body));
      return new Response('data: {"choices":[{"delta":{"content":"Generated answer"}}]}\n\ndata: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    });
    await generate(c.id, { mode: 'regenerate' }, () => {}, new AbortController().signal);
    assert.equal(db.messageList(c.id).at(-1).content, 'Generated answer');
    db.selectReplyAlternative(c.id, u.id, 0);
    await generate(c.id, { user: { content: 'Continue from the selected answer.' } }, () => {}, new AbortController().signal);
    const history = requests.at(-1).messages;
    assert.ok(history.some((m) => m.content === 'Fresh answer'));
    assert.ok(!history.some((m) => m.content === 'Generated answer'));
    t.mock.method(globalThis, 'fetch', async () => new Response('unavailable', { status: 503 }));
    await generate(c.id, { mode: 'regenerate' }, () => {}, new AbortController().signal);
    assert.equal(db.messageList(c.id).at(-1).content, 'Generated answer');
  });
});
