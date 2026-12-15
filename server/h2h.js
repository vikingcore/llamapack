import { openingFor } from '../public/js/roleplay.js';
// Head to head: one message, two models, compared side by side. Each side is a
// hidden chat, so system prompts, sampler layering, thinking and stats all come
// from chat.js. Models run one at a time (llama-server holds a single model):
// load the first, let it reply, load the second, let it reply.
import fs from 'node:fs';
import * as db from './db.js';
import * as llama from './llama.js';
import * as chat from './chat.js';
import { getSettings } from './settings.js';

export const SIDES = ['a', 'b'];

// config: which model each side runs and how its system prompt / samplers are chosen.
//   systemSame: true → `system` for both sides, false → each side's own `system`
//   samplerMode: 'defaults' (each model's own defaults) | 'shared' (`sampler`/`thinking`
//   on top of each model's defaults) | 'per' (each side's own `sampler`/`thinking`)
const SYSTEM0 = { mode: 'default', promptId: null, text: '' };
const side0 = () => ({ model: null, system: { ...SYSTEM0 }, sampler: {}, thinking: {} });
export function normConfig(c = {}) {
  const out = {
    systemSame: c.systemSame !== false, system: { ...SYSTEM0, ...c.system },
    samplerMode: ['defaults', 'shared', 'per'].includes(c.samplerMode) ? c.samplerMode : 'defaults',
    sampler: c.sampler || {}, thinking: c.thinking || {},
  };
  for (const s of SIDES) out[s] = { ...side0(), ...c[s], system: { ...SYSTEM0, ...c[s]?.system } };
  return out;
}

// The chat settings one side runs with (mirrored in public/js/h2h.js).
export function sideChat(cfg, side) {
  const s = cfg[side];
  const sys = cfg.systemSame ? cfg.system : s.system;
  const m = cfg.samplerMode;
  return {
    modelPath: s.model, systemMode: sys.mode, promptId: sys.mode === 'prompt' ? sys.promptId : null, systemText: sys.text || '',
    sampler: m === 'shared' ? cfg.sampler : m === 'per' ? s.sampler : {},
    thinking: m === 'shared' ? cfg.thinking : m === 'per' ? s.thinking : {},
  };
}

function greeting(c) {
  if (c.systemMode !== 'prompt' || !c.promptId) return '';
  return openingFor(c, db.promptGet(c.promptId), getSettings().userName);
}

// Push the config into both side chats. Until the first message is sent, a
// side's greeting follows its prompt.
function syncSides(h) {
  for (const s of SIDES) {
    const c = sideChat(h.config, s);
    db.chatUpdate(h.sides[s], c, false);
    const msgs = db.messageList(h.sides[s]);
    if (msgs.some((m) => m.role === 'user') || msgs.length > 1) continue;
    const g = greeting(c), cur = msgs[0];
    if (cur && !g) db.messageDelete(cur.id);
    else if (g && !cur) db.messageAdd(h.sides[s], { role: 'assistant', content: g });
    else if (g && cur.content !== g) db.messageUpdate(cur.id, { content: g });
  }
}

export function view(id) {
  const parent = db.chatGet(id);
  const h = parent?.kind === 'h2h' && db.h2hGet(id);
  if (!h) return null;
  const sides = {};
  for (const s of SIDES) sides[s] = { chatId: h.sides[s], messages: db.messageList(h.sides[s]) };
  return { chat: parent, config: h.config, sides };
}

export function create({ title, config } = {}) {
  const cfg = normConfig(config);
  const parent = db.chatCreate({ kind: 'h2h', title: title || 'New head to head' });
  const sides = {};
  for (const s of SIDES) sides[s] = db.chatCreate({ kind: 'side', ...sideChat(cfg, s) }).id;
  const h = { id: parent.id, config: cfg, sides };
  db.h2hSet(parent.id, h);
  syncSides(h);
  return view(parent.id);
}

export function update(id, { title, config }) {
  const h = db.h2hGet(id);
  if (!h) return null;
  if (title) db.chatUpdate(id, { title }, false);
  if (config) {
    if (running?.id === id) throw new Error('Wait for the run to finish (or stop it) before changing its settings');
    h.config = normConfig(config);
    db.h2hSet(id, h);
    syncSides(h);
  }
  return view(id);
}

export function duplicate(id) {
  const src = view(id);
  if (!src) return null;
  const copy = create({ title: `${src.chat.title} (copy)`, config: src.config });
  const h = db.h2hGet(copy.chat.id);
  for (const s of SIDES) {
    for (const m of db.messageList(h.sides[s])) db.messageDelete(m.id);
    for (const m of src.sides[s].messages) db.messageAdd(h.sides[s], m);
  }
  return view(copy.chat.id);
}

// Drop the last round: each side's last user message and everything after it.
export function popRound(id) {
  if (running?.id === id) throw new Error('A run is in progress');
  const h = db.h2hGet(id);
  if (!h) return null;
  for (const s of SIDES) {
    const msgs = db.messageList(h.sides[s]);
    const i = msgs.findLastIndex((m) => m.role === 'user');
    if (i >= 0) db.messagesTruncate(h.sides[s], i > 0 ? msgs[i - 1].id : 0);
  }
  return view(id);
}

// ---- running ----
let running = null; // { id, ctrl }
export const busy = () => running;
export function stop(id) { if (running && (!id || running.id === id)) running.ctrl.abort(); }

/**
 * Run one round. `user` (a new message) goes to both sides and both reply;
 * without it, the listed `sides` regenerate their last reply.
 * emit(type, data, side) streams progress; side events are chat.js's own
 * (start/progress/delta/done/removed/error), plus:
 *   plan { steps: [{ side, kind: 'load'|'gen', model, estMs }] }
 *   step { side, stage: 'load'|'gen'|'done'|'error'|'stopped'|'skipped', message? }
 */
export async function run(id, { user = null, sides = SIDES }, emit, clientSignal) {
  if (running) throw new Error('A head-to-head run is already in progress');
  if (chat.busy()) throw new Error('A chat is still generating. Stop it first.');
  const h = db.h2hGet(id);
  if (!h) throw new Error('Head to head not found');
  sides = SIDES.filter((s) => (user ? true : sides.includes(s)));
  for (const s of sides) {
    const p = h.config[s].model;
    if (!p) throw new Error(`Pick a model for ${s.toUpperCase()}`);
    if (!fs.existsSync(p)) throw new Error(`Model file not found: ${p}`);
    // (regenerating with no user message would just delete the greeting)
    if (!user && !db.messageList(h.sides[s]).some((m) => m.role === 'user')) throw new Error('Nothing to regenerate yet. Send a message first.');
  }

  const ctrl = new AbortController();
  running = { id, ctrl };
  clientSignal?.addEventListener('abort', () => ctrl.abort());
  try {
    syncSides(h);
    if (user) {
      // Both sides get the message before anything loads, so a side that fails still lines up with the other.
      for (const s of SIDES) emit('user', db.messageAdd(h.sides[s], { role: 'user', content: user.content || '', images: user.images || [] }), s);
      const parent = db.chatGet(id);
      if (parent.title === 'New head to head') {
        const title = (user.content || '').replace(/[*_`#>~\[\]]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || (user.images?.length ? 'Image' : 'New head to head');
        emit('chat', db.chatUpdate(id, { title }));
      } else db.chatUpdate(id, {});
    }

    // Whichever model is already loaded goes first: one load fewer.
    const st = llama.getState();
    let cur = st.status === 'ready' || st.status === 'loading' ? st.modelPath : null;
    const order = [...sides].sort((x, y) => (h.config[y].model === cur) - (h.config[x].model === cur));
    const steps = [];
    for (const s of order) {
      const model = h.config[s].model;
      if (model !== cur) steps.push({ side: s, kind: 'load', model, estMs: llama.runtimeFor(model)?.loadMs ?? null });
      steps.push({ side: s, kind: 'gen', model });
      cur = model;
    }
    emit('plan', { steps });

    for (const s of order) {
      if (ctrl.signal.aborted) { emit('step', { stage: 'skipped' }, s); continue; }
      const model = h.config[s].model;
      const now = llama.getState();
      if (!(now.status === 'ready' && now.modelPath === model)) {
        emit('step', { stage: 'load', startedAt: Date.now() }, s);
        const after = await llama.ensureLoaded(model, ctrl.signal);
        if (ctrl.signal.aborted) { emit('step', { stage: 'stopped' }, s); continue; }
        if (after.status !== 'ready' || after.modelPath !== model) {
          emit('step', { stage: 'error', message: after.status === 'error' ? after.error : 'The model did not load (another load replaced it).' }, s);
          continue;
        }
      }
      emit('step', { stage: 'gen' }, s);
      let failed = null;
      try {
        await chat.generate(h.sides[s], { mode: 'regenerate' }, (type, data) => {
          if (type === 'error') failed = data.message;
          emit(type, data, s);
        }, ctrl.signal);
      } catch (e) {
        failed = e.message;
      }
      emit('step', ctrl.signal.aborted ? { stage: 'stopped' } : failed ? { stage: 'error', message: failed } : { stage: 'done' }, s);
    }
  } finally {
    running = null;
  }
}
