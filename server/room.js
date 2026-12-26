import { roomTurnModel } from '../public/js/model-choice.js';
import { promptText } from '../public/js/roleplay.js';
// Rooms share a model by default. Each speaker has a separate prompt and
// view of the conversation. Turns run one at a
// time on the server: pick who speaks, load their model if it isn't loaded,
// build the conversation from their point of view, generate. Auto chat keeps
// taking turns until it's stopped, whether or not a browser is watching.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as db from './db.js';
import * as llama from './llama.js';
import * as chat from './chat.js';
import { getSettings, cleanThinking } from './settings.js';

// ('event', { id, type, data }): new/streaming messages and the runner's state, for every connected client.
export const events = new EventEmitter();
const emit = (id, type, data) => events.emit('event', { id, type, data });

// ---------- config ----------
// An agent (saved in the library, or a room member) is a name, an avatar and
// how it runs: model, system prompt, sampler overrides, thinking overrides.
// system.mode: 'none' (raw model) | 'default' (the model's own default) | 'prompt' (saved) | 'custom'
const SYSTEM0 = { mode: 'none', promptId: null, text: '' };
export function normAgent(a = {}) {
  return {
    name: (a.name || '').trim() || 'Agent', avatar: a.avatar || '', emoji: a.emoji || '', color: a.color || '',
    voice: a.voice || '', // text to speech: '' = the Settings voice, '-' = the TTS model's own, else a clip in the voice folder
    model: a.model || null, system: { ...SYSTEM0, ...a.system }, sampler: a.sampler || {}, thinking: cleanThinking(a.thinking),
  };
}
// A member is a room's own copy of an agent: editing it doesn't touch the
// library, and the room's history stays tied to the settings that wrote it.
//   key: stable id its messages are tagged with · agentId: the library agent it came from
//   muted: skipped when picking who speaks · left: removed after speaking (kept so old messages keep a name)
function normMember(m = {}) {
  return { ...normAgent(m), key: m.key || newKey(), agentId: m.agentId ?? null, muted: !!m.muted, left: !!m.left };
}
const newKey = () => `m${crypto.randomBytes(4).toString('hex')}`;

export const ORDERS = ['round', 'random', 'natural'];
export const PREAMBLE = 'You are {{char}}, in a group chat with {{others}}. Their messages appear as "Name: message". Write only {{char}}\'s next message: one reply, in character, without your name in front.';

// userVisible: the agents know you're there and see your messages under your name;
//   hidden, they don't, and what you write reaches them as the Narrator.
// order: who speaks next when nobody is picked ('round' robin, 'random', 'natural').
// shared: one system prompt for every agent, added to their own ('add') or instead of it ('replace').
// thinking: overrides on top of every agent's own thinking settings.
// preamble: tells each agent who it is and who else is in the room ({{char}}, {{others}}, {{user}}, {{room}}).
// stopOthers: stop a reply when the model starts writing someone else's line ("\nName:").
export function normConfig(c = {}) {
  return {
    useCharacterSettings: !!c.useCharacterSettings,
    members: (c.members || []).map(normMember),
    userVisible: c.userVisible !== false,
    order: ORDERS.includes(c.order) ? c.order : 'round',
    shared: { use: ['off', 'add', 'replace'].includes(c.shared?.use) ? c.shared.use : 'off', mode: c.shared?.mode === 'prompt' ? 'prompt' : 'custom', promptId: c.shared?.promptId ?? null, text: c.shared?.text || '' },
    thinking: cleanThinking(c.thinking),
    preamble: { on: c.preamble?.on !== false, text: c.preamble?.text || '' },
    stopOthers: c.stopOthers !== false,
  };
}

const userName = () => getSettings().userName || 'User';
const NARRATOR = 'Narrator';
const sharedText = (cfg) => (cfg.shared.mode === 'prompt' ? promptText(db.promptGet(cfg.shared.promptId)) : cfg.shared.text);

// The chat settings one member generates with (see settings.js resolveChat).
// The room's thinking overrides sit on top of the member's own.
function memberChat(cfg, m, activeSettings) {
  const sys = cfg.shared.use === 'replace' ? cfg.shared : m.system;
  return {
    kind: 'room', activeSettings, useCharacterSettings: cfg.useCharacterSettings,
    modelPath: m.model, systemMode: sys.mode, promptId: sys.mode === 'prompt' ? sys.promptId : null, systemText: sys.text || '',
    sampler: cfg.useCharacterSettings ? m.sampler : {}, thinking: { ...(cfg.useCharacterSettings && m.thinking), ...cfg.thinking },
  };
}

// Preserve per-agent bindings in rooms saved before the switch existed.
const storedConfig = (id) => normConfig({ useCharacterSettings: true, ...db.roomGet(id) });

// ---------- sessions ----------
export function view(id) {
  const c = db.chatGet(id);
  if (c?.kind !== 'room') return null;
  return { chat: c, config: storedConfig(id), messages: db.messageList(id), runner: status(id), preamble: PREAMBLE };
}

export function create({ title, config } = {}) {
  const c = db.chatCreate({ kind: 'room', title: title || 'New room' });
  db.roomSet(c.id, normConfig(config));
  return view(c.id);
}

export function update(id, { title, config }) {
  if (!db.roomGet(id)) return null;
  if (title) db.chatUpdate(id, { title }, false);
  if (config) {
    const prev = storedConfig(id), next = normConfig(config);
    // Someone removed after they've spoken stays on as "left", so their messages keep a name.
    const spoke = new Set(db.messageList(id).map((m) => m.speaker).filter(Boolean));
    for (const m of prev.members) if (spoke.has(m.key) && !next.members.some((x) => x.key === m.key)) next.members.push({ ...m, left: true, muted: false });
    db.roomSet(id, next);
    const gone = prev.members.map((m) => m.avatar).filter((a) => a && !next.members.some((x) => x.avatar === a));
    if (gone.length) db.removeImages(gone);
  }
  return view(id);
}

export function duplicate(id) {
  const src = view(id);
  if (!src) return null;
  const copy = create({ title: `${src.chat.title} (copy)`, config: src.config });
  for (const m of src.messages) db.messageAdd(copy.chat.id, m);
  return view(copy.chat.id);
}

// Something you write in the room. It can arrive mid-run: the next turn sees it.
export function post(id, { content = '', images = [] }) {
  if (!db.roomGet(id)) return null;
  const m = db.messageAdd(id, { role: 'user', content, images });
  emit(id, 'message', m);
  return m;
}

// ---------- who speaks next ----------
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Is `name` (or its first word) addressed in `text`? Whole words only.
function mentions(text, name) {
  const words = [name, name.split(/\s+/)[0]].filter((w, i) => w && (i === 0 || w.length >= 3));
  return words.some((w) => new RegExp(`(^|[^\\p{L}\\p{N}_])${esc(w)}($|[^\\p{L}\\p{N}_])`, 'iu').test(text));
}
const canSpeak = (m) => !m.muted && !m.left;

/**
 * round:   members take turns in list order, after whoever spoke last.
 * random:  anyone but whoever spoke last.
 * natural: someone named in the last message replies; otherwise whoever has
 *          been quiet longest. Ties are broken at random.
 */
export function pickNext(cfg, msgs) {
  const active = cfg.members.filter(canSpeak);
  if (!active.length) return null;
  const lastSpeaker = msgs.findLast((m) => m.role === 'assistant' && m.speaker)?.speaker;
  const others = active.length > 1 ? active.filter((m) => m.key !== lastSpeaker) : active;
  const any = (list) => list[Math.floor(Math.random() * list.length)];
  if (cfg.order === 'round') {
    const i = cfg.members.findIndex((m) => m.key === lastSpeaker);
    for (let k = 1; k <= cfg.members.length; k++) {
      const m = cfg.members[(i + k) % cfg.members.length];
      if (canSpeak(m)) return m;
    }
    return active[0];
  }
  if (cfg.order === 'random') return any(others);
  const last = msgs.at(-1);
  const named = last ? others.filter((m) => m.key !== last.speaker && mentions(last.content, m.name)) : [];
  const pool = named.length ? named : others;
  const lastIdx = (m) => msgs.findLastIndex((x) => x.speaker === m.key);
  const quietest = Math.min(...pool.map(lastIdx));
  return any(pool.filter((m) => lastIdx(m) === quietest));
}

// ---------- one agent's view of the room ----------
const START_CUE = '(The chat has just started.)';
const continueCue = (name) => `(${name} continues.)`;

function speakerName(cfg, m) {
  if (m.role === 'user') return cfg.userVisible ? userName() : NARRATOR;
  return cfg.members.find((x) => x.key === m.speaker)?.name || 'Someone';
}

// The member's own messages are 'assistant' turns; everyone else's are
// "Name: text" lines merged into 'user' turns. Templates that insist on
// strict user/assistant alternation (Gemma) accept this as is.
function transcript(cfg, me, msgs) {
  const out = [];
  const push = (role, text) => { const last = out.at(-1); if (last?.role === role) last.content += `\n\n${text}`; else out.push({ role, content: text }); };
  for (const m of msgs) {
    if (!m.content.trim()) continue;
    if (m.role === 'assistant' && m.speaker === me.key) push('assistant', m.content);
    else push('user', `${speakerName(cfg, m)}: ${m.content}`);
  }
  if (out[0]?.role !== 'user') out.unshift({ role: 'user', content: START_CUE });
  if (out.at(-1).role !== 'user') out.push({ role: 'user', content: continueCue(me.name) });
  return out;
}

const listNames = (names) => (names.length <= 1 ? names[0] || 'no one else yet' : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

// Everyone else in the room, as `me` would address them.
function otherNames(cfg, me) {
  const names = cfg.members.filter((m) => !m.left && m.key !== me.key).map((m) => m.name);
  if (cfg.userVisible) names.push(userName());
  return names;
}

function systemFor(cfg, me, title, resolvedSystem) {
  const parts = [];
  if (cfg.preamble.on) parts.push(cfg.preamble.text.trim() || PREAMBLE);
  parts.push(resolvedSystem);
  if (cfg.shared.use === 'add') parts.push(sharedText(cfg));
  const vars = { char: me.name, user: userName(), others: listNames(otherNames(cfg, me)), room: title };
  return parts.map((p) => (p || '').trim()).filter(Boolean).join('\n\n').replace(/\{\{(char|user|others|room)\}\}/gi, (_, k) => vars[k.toLowerCase()]);
}

// Tokens in the prompt `body` would render to, or null if the server can't say.
async function countTokens(body) {
  try {
    const { messages, chat_template_kwargs, reasoning_effort } = body;
    const t = await fetch(`${llama.baseUrl()}/apply-template`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages, chat_template_kwargs, reasoning_effort }) });
    if (!t.ok) return null;
    const { prompt } = await t.json();
    const r = await fetch(`${llama.baseUrl()}/tokenize`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: prompt }) });
    return r.ok ? (await r.json()).tokens.length : null;
  } catch { return null; }
}

// Build the request for `me`'s turn. A long-running room outgrows the context
// window, so the oldest messages are left out until the prompt fits with room
// to reply (max_tokens, or a quarter of the context when unlimited).
async function buildTurn(id, cfg, me, msgs, activeSettings) {
  const { body, resolved } = chat.buildBody(memberChat(cfg, me, activeSettings), [], me.model);
  const system = systemFor(cfg, me, db.chatGet(id)?.title || '', resolved.baseSystem);
  const make = (from) => [...(system ? [{ role: 'system', content: system }] : []), ...transcript(cfg, me, msgs.slice(from))];
  if (cfg.stopOthers) {
    const names = [...otherNames(cfg, me), ...(cfg.userVisible ? [] : [NARRATOR])];
    body.stop = [...(Array.isArray(body.stop) ? body.stop : []), ...names.map((n) => `\n${n}:`)];
  }
  let from = 0;
  body.messages = make(from);
  const nCtx = llama.getState().props?.nCtx;
  if (nCtx) {
    const budget = nCtx - (+body.max_tokens > 0 ? +body.max_tokens : Math.floor(nCtx / 4));
    for (let tries = 0; tries < 8 && from < msgs.length - 1; tries++) {
      const n = await countTokens(body);
      if (n == null || n <= budget) break;
      const keep = msgs.length - from;
      from = msgs.length - Math.max(1, Math.min(keep - 1, Math.floor(keep * (budget / n) * 0.9)));
      body.messages = make(from);
    }
  }
  return { body, dropped: from };
}

// Models often open with a name ("Alice: …", "**Alice:**"), sometimes someone
// else's, or a bare ": " where they meant to write one. The message is the
// speaker's either way, so the label goes. (Mirrored in public/js/room.js.)
export function stripSpeaker(text, names) {
  const alt = names.filter(Boolean).map(esc).join('|');
  const re = new RegExp(`^\\s*(?:(?:\\*\\*|__)?(?:${alt || '(?!)'})(?:\\*\\*|__)?\\s*:|:(?=\\s))\\s*(?:\\*\\*|__)?\\s*`, 'i');
  return text.replace(re, '');
}
const allNames = (cfg) => [...cfg.members.map((m) => m.name), userName(), NARRATOR];

// ---------- running ----------
let runner = null; // { id, ctrl, auto, turns, startedAt, current: { key, stage: 'load'|'gen', t0, estMs, model } }
export const busy = () => runner;
export function status(id) {
  if (!runner || (id != null && runner.id !== id)) return null;
  const { ctrl, ...pub } = runner;
  return pub;
}
const sendState = (id, extra = {}) => emit(id, 'state', { runner: status(id), ...extra });
export function stop(id) { if (runner && (id == null || runner.id === id)) runner.ctrl.abort(); }

/**
 * Take a turn, or keep taking turns (auto) until stopped. Returns at once; the
 * turns run in the background and report through `events`.
 *   member: who speaks (else the room's order picks)
 *   regenerate: replace the last message, if an agent wrote it (by default with the same agent)
 */
export function start(id, { auto = false, member = null, regenerate = false, activeSettings } = {}) {
  if (runner) throw new Error(runner.id === id ? 'This room is already running' : 'Another room is running. Stop it first.');
  if (chat.busy()) throw new Error('A chat is still generating. Stop it first.');
  const c = db.chatGet(id);
  if (c?.kind !== 'room') throw new Error('Room not found');
  const cfg = storedConfig(id);
  if (member && !cfg.members.some((m) => m.key === member && !m.left)) throw new Error('That agent is not in this room');
  if (!member && !regenerate && !cfg.members.some(canSpeak)) throw new Error(cfg.members.some((m) => !m.left) ? 'Every agent is muted' : 'Add an agent first');
  if (c.title === 'New room' && cfg.members.length) emit(id, 'chat', db.chatUpdate(id, { title: listNames(cfg.members.filter((m) => !m.left).map((m) => m.name)).slice(0, 60) }));
  const r = runner = { id, ctrl: new AbortController(), auto: !!auto, turns: 0, startedAt: Date.now(), current: null };
  sendState(id);
  loop(r, { member, regenerate, activeSettings }).then(() => null, (e) => e).then((err) => {
    if (runner === r) runner = null;
    if (err) emit(id, 'error', { message: err.message });
    sendState(id, { ended: err ? 'error' : r.ctrl.signal.aborted ? 'stopped' : 'done', turns: r.turns });
  });
  return status(id);
}

// Keep the auto flag in step with the toggle: turning auto off lets the current turn finish.
export function setAuto(id, auto) {
  if (!runner || runner.id !== id) return null;
  runner.auto = !!auto;
  sendState(id);
  return status(id);
}

async function loop(r, { member, regenerate, activeSettings }) {
  const { id, ctrl } = r;
  let forced = member;
  do {
    const cfg = storedConfig(id); // settings may change between turns
    const msgs = db.messageList(id);
    const previous = regenerate && msgs.at(-1)?.role === 'assistant' ? msgs.at(-1) : null;
    regenerate = false;
    if (previous?.speaker) {
      forced ??= previous.speaker;
      msgs.pop();
    }
    const member = forced ? cfg.members.find((m) => m.key === forced) : pickNext(cfg, msgs);
    forced = null;
    if (!member) throw new Error('Nobody can speak: every agent is muted or has left');

    const st = llama.getState();
    const agent = member.agentId ? db.agentGet(member.agentId) : null;
    const prompt = member.system.mode === 'prompt' ? db.promptGet(member.system.promptId) : null;
    const me = { ...member, model: roomTurnModel(cfg, member, agent, prompt, st) };
    if (!me.model) throw new Error('Load a model in the top bar or enable per-agent settings in the room.');
    if (!fs.existsSync(me.model)) throw new Error(`${me.name}'s model file is missing: ${me.model}`);

    if (!(st.status === 'ready' && st.modelPath === me.model)) {
      r.current = { key: me.key, stage: 'load', t0: Date.now(), estMs: llama.runtimeFor(me.model)?.loadMs ?? null, model: me.model };
      sendState(id);
      const after = await llama.ensureLoaded(me.model, ctrl.signal);
      if (ctrl.signal.aborted) return;
      if (after.status !== 'ready' || after.modelPath !== me.model) throw new Error(`${me.name}'s model did not load${after.status === 'error' ? `:\n${after.error}` : ' (another load replaced it)'}`);
    }
    r.current = { key: me.key, stage: 'gen', t0: Date.now(), model: me.model };
    sendState(id);

    let failed = null;
    await chat.exclusive(id, ctrl.signal, async (signal) => {
      const history = db.messageList(id); // you may have posted while it loaded
      const { body, dropped } = await buildTurn(id, cfg, me, previous?.speaker ? history.filter((m) => m.id !== previous.id) : history, activeSettings);
      if (signal.aborted) return;
      if (previous?.speaker) {
        db.messageDelete(previous.id);
        emit(id, 'removed', { id: previous.id });
      }
      const target = db.messageAdd(id, { role: 'assistant', speaker: me.key });
      await chat.complete(id, target, body, {
        signal, clean: (t) => stripSpeaker(t, allNames(cfg)), extraStats: dropped ? { dropped } : null,
        emit: (type, data) => {
          if (type === 'error') failed = data.message;
          emit(id, type, type === 'start' ? { ...data, speaker: me.key } : data);
        },
      });
    });
    if (failed) throw new Error(`${me.name}: ${failed}`);
    r.turns++;
    r.current = null;
  } while (r.auto && !ctrl.signal.aborted);
}
