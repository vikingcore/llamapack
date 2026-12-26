// Rooms: agents talking to each other, and to you, one turn at a time. The
// server (server/room.js) runs the turns in the background and broadcasts
// them to every open page; this module shows the room, streams the turn in
// progress and edits the room's setup.
import { configuredModel, roomTurnModel, sharedModel } from './model-choice.js';
import { get, post, put, patch, del } from './api.js';
import { h, $, icon, spinner, fmtMs, modelLabel, toast, copyText, autosize } from './dom.js';
import { S, R, render, renderAll, lsGet, lsSet, refreshChats, refreshAgents, flushChat, activeSettings } from './state.js';
import { statsLine, thinkEl, statusLine, fillBody, patchStreaming, refreshLiveIn, pbar, LOAD_PHASES } from './parts.js';
import { thinkingEditor } from './panel.js';
import { modal } from './modals.js';
import { speakButton } from './tts.js';
import { avatar, agentColor, agentEditor, agentFields, blankAgent, openAgents, probeFor } from './agents.js';

// ---------- config (mirrors server/room.js) ----------
const ORDERS = [['round', 'Round robin'], ['random', 'Random'], ['natural', 'Natural']];
const ORDER_HELP = {
  round: 'Agents take turns in the order listed above.',
  random: 'Anyone but whoever just spoke.',
  natural: 'If the last message names an agent, they answer. Otherwise whoever has been quiet longest speaks.',
};
const NARRATOR = 'Narrator';
let PREAMBLE = ''; // the server's default room context
export const setRoomDefaults = (st) => { PREAMBLE = st.roomPreamble || PREAMBLE; };

function normConfig(c = {}) {
  return {
    useCharacterSettings: !!c.useCharacterSettings,
    members: c.members || [],
    userVisible: c.userVisible !== false,
    order: ORDERS.some(([k]) => k === c.order) ? c.order : 'round',
    shared: { use: 'off', mode: 'custom', promptId: null, text: '', ...c.shared },
    thinking: c.thinking || {},
    preamble: { on: c.preamble?.on !== false, text: c.preamble?.text || '' },
    stopOthers: c.stopOthers !== false,
  };
}
const newKey = () => `m${[...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
const userName = () => S.settings.userName || 'User';
const cfg = () => S.room.config;
const memberOf = (m) => cfg().members.find((x) => x.key === m.speaker);
const findMember = (c, key) => c.members.find((m) => m.key === key);
function memberModels(m) {
  const agent = S.agents.find((a) => a.id === m.agentId);
  const prompt = m.system?.mode === 'prompt' ? S.prompts.find((p) => p.id === m.system.promptId) : null;
  return [agent, prompt];
}
const memberModel = (m) => roomTurnModel(cfg(), m, ...memberModels(m), S.server);
const memberModelLabel = (m) => modelLabel(memberModel(m)) || 'Use loaded model';
const canSpeak = (m) => !m.muted && !m.left;
const roomTitle = (id) => S.chats.find((c) => c.id === id)?.title || 'Room';
// New rooms start with the last room's settings (not its agents).
function lastSetup() { try { const c = JSON.parse(lsGet('roomLast', '{}')); delete c.members; return c; } catch { return {}; } }

// Models often open with a name ("Alice: …") or a bare ": "; the server strips it
// from the saved reply, this does the same while it streams.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function stripSpeaker(text) {
  const alt = [...cfg().members.map((m) => m.name), userName(), NARRATOR].filter(Boolean).map(esc).join('|');
  return text.replace(new RegExp(`^\\s*(?:(?:\\*\\*|__)?(?:${alt || '(?!)'})(?:\\*\\*|__)?\\s*:|:(?=\\s))\\s*(?:\\*\\*|__)?\\s*`, 'i'), '');
}

// ---------- session ----------
const fromView = (v) => {
  PREAMBLE = v.preamble || PREAMBLE;
  return { id: v.chat.id, title: v.chat.title, config: normConfig(v.config), messages: v.messages };
};
function leaveOthers() { flushChat(); flushConfig(); S.chat = null; S.messages = []; S.warm = null; S.h2h = null; }

export function newRoom() {
  leaveOthers();
  S.room = { id: null, title: 'New room', config: normConfig({ ...lastSetup(), useCharacterSettings: false, thinking: {} }), messages: [] };
  gen = null;
  S.panelOpen = true; S.panelTab = 'chat'; lsSet('panelOpen', '1');
  renderAll();
}

export async function openRoom(id) {
  await flushChat();
  const v = await get(`/api/rooms/${id}`);
  leaveOthers();
  S.room = fromView(v);
  if (v.runner) S.roomRun = v.runner;
  else if (S.roomRun?.id === id) S.roomRun = null;
  gen = joinGen();
  lsSet('lastChat', String(id));
  renderAll();
  R.scrollBottom?.(true);
  syncTicker();
}

// Edits apply at once here and are saved shortly after. Agents can be changed
// mid-run: each turn reads the room's settings afresh.
let saveTimer = null, pendingSave = null, configWrite = Promise.resolve(true);
function setConfig(mutate, { rerender = ['thread', 'composer', 'panel'] } = {}) {
  const r = S.room;
  const c = structuredClone(r.config);
  mutate(c);
  r.config = normConfig(c);
  lsSet('roomLast', JSON.stringify({ ...r.config, members: undefined }));
  render(...rerender);
  if (r.id) {
    pendingSave = { id: r.id, config: r.config };
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushConfig, 300);
  } else if (r.config.members.length) ensureSaved().catch((e) => toast(e.message, 'error'));
}
async function flushConfig() {
  clearTimeout(saveTimer);
  if (!pendingSave) return configWrite;
  const { id, config } = pendingSave; pendingSave = null;
  configWrite = configWrite.then(async () => {
    try {
      const v = await patch(`/api/rooms/${id}`, { config });
      // An agent removed after speaking comes back marked "left".
      if (S.room?.id === id && S.room.config === config && v.config.members.length !== config.members.length) {
        S.room.config = normConfig(v.config); render('thread', 'panel');
      }
      return true;
    } catch (e) {
      if (S.room?.id === id && S.room.config === config) pendingSave = { id, config };
      toast(e.message, 'error');
      return false;
    }
  });
  return configWrite;
}
// A new room is saved once it has an agent (or something is sent).
let creating = null;
async function ensureSaved() {
  const r = S.room;
  if (r.id) return flushConfig();
  creating ||= post('/api/rooms', { title: r.title, config: r.config }).then(async (v) => {
    r.id = v.chat.id;
    pendingSave = { id: r.id, config: r.config }; // edits made while it was being created
    const saved = await flushConfig();
    if (S.room === r) lsSet('lastChat', String(r.id));
    await refreshChats();
    return saved;
  }).finally(() => { creating = null; });
  return creating;
}

export async function renameRoom(title) {
  S.room.title = title;
  if (S.room.id) await patch(`/api/rooms/${S.room.id}`, { title });
}

// ---------- members ----------
function uniqueName(name) {
  const taken = new Set(cfg().members.filter((m) => !m.left).map((m) => m.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; ; i++) if (!taken.has(`${name} ${i}`.toLowerCase())) return `${name} ${i}`;
}
function addMember(a, { edit = false } = {}) {
  const m = { ...agentFields(a), model: null, name: uniqueName(a.name || 'Agent'), agentId: a.id ?? a.agentId ?? null, key: newKey(), muted: false, left: false };
  setConfig((c) => { c.members.push(m); });
  if (edit) editMember(m.key);
}
function newMember() {
  addMember(blankAgent(uniqueName('Agent')), { edit: true });
}
const fromLibrary = (a) => addMember(a);
function moveUp(key) {
  setConfig((c) => {
    const i = c.members.findIndex((m) => m.key === key);
    let j = i - 1;
    while (j >= 0 && c.members[j].left) j--;
    if (j >= 0) [c.members[j], c.members[i]] = [c.members[i], c.members[j]];
  });
}

// Edit one member's copy: the room's own, unless saved back to the library.
function editMember(key) {
  const cur = findMember(cfg(), key);
  if (!cur) return;
  const room = S.room, m = structuredClone(cur);
  const commit = () => {
    if (S.room !== room) return;
    setConfig((c) => { const i = c.members.findIndex((x) => x.key === key); if (i >= 0) c.members[i] = structuredClone(m); });
  };
  const libAgent = () => (m.agentId ? S.agents.find((a) => a.id === m.agentId) : null);
  const libBtns = h('div', { class: 'row' });
  const drawLib = () => libBtns.replaceChildren(...[
    libAgent() ? h('button', { class: 'btn', title: `Copy these settings into the saved agent “${libAgent().name}”`, onclick: () => saveToLibrary(true) }, 'Update saved agent') : null,
    h('button', { class: 'btn', title: 'Keep this agent in your Agents library for other rooms', onclick: () => saveToLibrary(false) }, libAgent() ? 'Save as new agent' : 'Save to agents')].filter(Boolean));
  async function saveToLibrary(update) {
    try {
      const fields = { ...agentFields(m), model: libAgent()?.model || null };
      const a = update ? await put(`/api/agents/${m.agentId}`, fields) : await post('/api/agents', fields);
      m.agentId = a.id;
      commit();
      await refreshAgents();
      drawLib();
      toast(update ? `Updated “${a.name}”` : `Saved “${a.name}” to your agents`);
    } catch (e) { toast(e.message, 'error'); }
  }
  drawLib();
  const dlg = modal(`${m.name} · in this room`, h('div', { class: 'modal-body' },
    agentEditor(m, commit, { room: true, showOverrides: cfg().useCharacterSettings, fixedModel: () => configuredModel(...memberModels(m)) }),
    h('div', { class: 'help muted', style: { fontSize: '11.5px', marginTop: '10px' } }, 'Changes apply to this room right away (from the next turn). The saved agent, if it came from your library, stays as it was unless you update it.')), {
    foot: [
      h('button', { class: 'btn danger ghost', onclick: () => { if (confirm(`Remove ${m.name} from this room?`)) { dlg.close(); setConfig((c) => { c.members = c.members.filter((x) => x.key !== key); }); } } }, icon('trash', 14), 'Remove'),
      h('span', { class: 'grow' }),
      libBtns,
      h('button', { class: 'btn primary', onclick: () => dlg.close() }, 'Done'),
    ],
  });
}

// ---------- popup menu ----------
function popMenu(anchor, items) {
  document.querySelector('.pop-menu')?.remove();
  const close = () => { menu.remove(); document.removeEventListener('mousedown', onDown, true); document.removeEventListener('keydown', onKey, true); };
  const onDown = (e) => { if (!menu.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const menu = h('div', { class: 'pop-menu', role: 'menu' }, items.filter(Boolean).map((it) => (it === '-' ? h('div', { class: 'sep' }) : it.note ? h('div', { class: 'note-item' }, it.note) :
    h('button', { class: 'pop-item', role: 'menuitem', title: it.title || '', onclick: () => { close(); it.onclick(); } },
      it.av ? avatar(it.av, 24) : it.icon ? h('span', { class: 'ic' }, icon(it.icon, 14)) : null,
      h('span', { class: 'grow' }, h('span', { class: 'lbl' }, it.label), it.sub ? h('span', { class: 'sub' }, it.sub) : null)))));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  let top = r.bottom + 4;
  if (top + menu.offsetHeight > innerHeight - 8) top = Math.max(8, r.top - menu.offsetHeight - 4);
  menu.style.top = `${top}px`;
  menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8))}px`;
  setTimeout(() => { document.addEventListener('mousedown', onDown, true); document.addEventListener('keydown', onKey, true); });
}
function addMenu(anchor) {
  popMenu(anchor, [
    ...S.agents.map((a) => ({ av: a, label: a.name, sub: 'Saved agent', onclick: () => fromLibrary(a) })),
    ...S.prompts.filter((p) => p.character?.enabled).map((p) => {
      const identity = { ...p.character, name: p.character.name || p.name };
      return { av: identity, label: identity.name, sub: 'Character card', onclick: () => addMember({
        ...blankAgent(identity.name), avatar: identity.avatar, emoji: identity.emoji, color: identity.color, voice: identity.voice,
        system: { mode: 'prompt', promptId: p.id, text: '' },
      }) };
    }),
    '-',
    { icon: 'plus', label: 'New agent', sub: 'just for this room', onclick: newMember },
    { icon: 'users', label: 'Agents library…', onclick: () => openAgents({ onUse: fromLibrary }) },
  ]);
}
function pickMenu(anchor) {
  const ms = cfg().members.filter((m) => !m.left);
  popMenu(anchor, ms.length ? ms.map((m) => ({ av: m, label: m.name, sub: `${memberModelLabel(m)}${m.muted ? ' · muted' : ''}`, title: `${m.name} speaks once`, onclick: () => run({ member: m.key }) }))
    : [{ note: 'Add an agent first' }]);
}
R.agentsChanged = () => render('panel', 'thread', 'composer');
R.roomAddAgent = fromLibrary;

// ---------- running ----------
// A short turn can finish over SSE before its start request returns.
let runnerRevision = 0;
const runHere = () => (S.roomRun && S.roomRun.id === S.room?.id ? S.roomRun : null);

async function run(opts) {
  if (S.gen) return toast('A chat is still generating. Stop it first.');
  if (S.h2hRun) return toast('Head to head is running. Stop it first.');
  try {
    if (await ensureSaved() === false) return;
    const revision = runnerRevision;
    const runner = await post(`/api/rooms/${S.room.id}/run`, { ...opts, activeSettings: activeSettings() });
    if (revision === runnerRevision) S.roomRun = runner;
  } catch (e) { toast(e.message, 'error'); }
  render('composer', 'sidebar', 'thread');
  R.scrollBottom(true);
  syncTicker();
}
const next = () => run({});
async function toggleAuto() {
  const r = runHere();
  if (!r) return run({ auto: true });
  try {
    const revision = runnerRevision;
    const runner = await post(`/api/rooms/${r.id}/auto`, { auto: !r.auto });
    if (revision === runnerRevision) S.roomRun = runner;
  } catch (e) { toast(e.message, 'error'); }
  render('composer');
}
function stopRoom() {
  const r = S.roomRun;
  if (r) post(`/api/rooms/${r.id}/stop`).catch(() => {});
}

// The turn streaming in the open room.
let gen = null; // { msgId, speaker, progress, t0, firstAt, contentAt, n, thinkN, tps, phase, maxTokens, nCtx, raw, joined }
const newGen = (d) => ({ msgId: d.id, speaker: d.speaker, progress: null, t0: Date.now(), firstAt: 0, contentAt: 0, n: 0, thinkN: 0, tps: null, phase: null, maxTokens: d.maxTokens ?? null, nCtx: d.nCtx ?? null, raw: '', joined: false });
// Opening a room mid-reply: show what's saved so far; the rest arrives when it's done.
function joinGen() {
  const cur = runHere()?.current;
  const last = S.room.messages.at(-1);
  if (cur?.stage !== 'gen' || last?.role !== 'assistant' || last.speaker !== cur.key) return null;
  return { ...newGen({ id: last.id, speaker: cur.key }), t0: cur.t0, joined: true };
}

R.roomEvent = ({ id, ev, data: d }) => {
  const here = S.room?.id === id;
  const msgs = here ? S.room.messages : null;
  switch (ev) {
    case 'state':
      runnerRevision++;
      if (d.runner) S.roomRun = d.runner;
      else if (S.roomRun?.id === id) S.roomRun = null;
      if (!d.runner && here) gen = null;
      render('composer', 'sidebar');
      if (here) { R.thread(); R.scrollBottom(); }
      syncTicker();
      break;
    case 'chat': {
      const c = S.chats.find((x) => x.id === id); if (c) c.title = d.title;
      if (here) S.room.title = d.title;
      render('sidebar', 'topbar');
      break;
    }
    case 'message':
      if (here && !msgs.some((m) => m.id === d.id)) { msgs.push(d); R.thread(); R.scrollBottom(); }
      break;
    case 'start':
      if (!here) break;
      gen = newGen(d);
      if (!msgs.some((m) => m.id === d.id)) msgs.push({ id: d.id, role: 'assistant', speaker: d.speaker, content: '', reasoning: '', images: [], stats: null, created: Date.now() });
      R.thread(); R.scrollBottom();
      break;
    case 'progress':
      if (here && gen) { gen.progress = d; scheduleStream(); }
      break;
    case 'delta': {
      if (!here || !gen) break;
      const now = Date.now();
      gen.firstAt ||= now;
      gen.n = d.n ?? gen.n + 1; gen.tps = d.tps;
      if (d.r) { gen.thinkN++; gen.phase = 'think'; }
      if (d.c) { gen.contentAt ||= now; gen.phase = 'answer'; }
      const m = !gen.joined && msgs.find((x) => x.id === gen.msgId);
      if (m) {
        if (d.r) m.reasoning += d.r;
        if (d.c) { gen.raw += d.c; m.content = stripSpeaker(gen.raw); }
      }
      scheduleStream();
      break;
    }
    case 'done': {
      if (!here) break;
      const m = msgs.find((x) => x.id === d.id);
      if (m) Object.assign(m, d); else msgs.push(d);
      if (gen?.msgId === d.id) gen = null;
      R.thread(); R.scrollBottom();
      break;
    }
    case 'removed':
      if (here) { S.room.messages = msgs.filter((x) => x.id !== d.id); R.thread(); }
      break;
    case 'error':
      toast(here ? d.message : `${roomTitle(id)}: ${d.message}`, 'error');
      break;
  }
};

let raf = 0;
function scheduleStream() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    if (!S.room || !gen) return;
    const m = S.room.messages.find((x) => x.id === gen.msgId);
    const el = m && $(`.rmsg[data-id="${m.id}"]`);
    if (!el || !patchStreaming(el, m, gen, rawMode.has(m.id))) R.thread();
    R.scrollBottom();
  });
}
// Keeps elapsed times and load progress moving between events.
let ticker = null;
function syncTicker() {
  if (runHere()) ticker ??= setInterval(tick, 250);
  else if (ticker) { clearInterval(ticker); ticker = null; }
}
function tick() {
  if (!runHere()) return syncTicker();
  $('#thread .rmsg-wait')?.replaceWith(waitEl() || '');
  const st = $('#composer .room-status'); if (st) st.replaceChildren(...statusText());
  const el = gen?.msgId != null && $(`.rmsg[data-id="${gen.msgId}"]`);
  if (el) refreshLiveIn(el, S.room.messages.find((x) => x.id === gen.msgId), gen);
}

// ---------- thread ----------
const rawMode = new Set();
const editing = new Set();

function openSetup() { S.panelOpen = true; S.panelTab = 'chat'; lsSet('panelOpen', '1'); render('panel', 'topbar'); }

function youChip() {
  const c = cfg();
  return h('button', {
    class: `cast-m you ${c.userVisible ? '' : 'hidden'}`,
    title: c.userVisible ? `The agents know you're here, as ${userName()}. Click to hide.` : 'Hidden: the agents don\'t know you\'re here, and what you write reaches them as the Narrator. Click to join.',
    onclick: () => setConfig((cf) => { cf.userVisible = !cf.userVisible; }),
  }, avatar(c.userVisible ? { name: userName(), color: '#80808a' } : { name: NARRATOR, emoji: '👁', color: '#80808a' }, 30),
  h('span', { class: 'who' }, h('span', { class: 'nm' }, c.userVisible ? userName() : 'You'), h('span', { class: 'mdl' }, c.userVisible ? 'in the room' : 'hidden, watching')));
}

function castEl() {
  const c = cfg();
  const cur = runHere()?.current;
  return h('div', { class: 'cast' },
    c.members.filter((m) => !m.left).map((m) => {
      const stage = cur?.key === m.key ? cur.stage : null;
      return h('button', {
        class: `cast-m ${m.muted ? 'muted' : ''} ${stage ? 'turn' : ''}`, style: { '--c': agentColor(m) },
        title: `${m.name}\n${memberModel(m) || 'Use loaded model'}${m.muted ? '\nMuted: skipped when picking who speaks' : ''}${stage ? `\n${stage === 'load' ? 'Loading their model…' : 'Speaking'}` : ''}\n\nClick to edit`,
        onclick: () => editMember(m.key),
      }, avatar(m, 30),
      h('span', { class: 'who' }, h('span', { class: 'nm' }, m.name), h('span', { class: 'mdl' }, memberModelLabel(m))),
      m.muted ? icon('mute', 13) : stage ? (stage === 'load' ? spinner() : h('span', { class: 'live-dot' })) : null);
    }),
    h('button', { class: 'cast-add', title: 'Add an agent', onclick: (e) => addMenu(e.currentTarget) }, icon('plus', 15), c.members.some((m) => !m.left) ? null : 'Add agents'),
    h('span', { class: 'grow' }),
    youChip());
}

R.roomThread = () => {
  const el = $('#thread');
  el.className = 'thread room';
  const c = cfg();
  const kids = [castEl()];
  if (S.server.status === 'error' && !runHere()) kids.push(h('div', { class: 'note err' }, S.server.error || 'llama-server failed'));
  const present = c.members.filter((m) => !m.left);
  if (!present.length && !S.room.messages.length) {
    kids.push(h('div', { class: 'h2h-empty room-empty' },
      h('h2', null, 'A room for agents'),
      h('p', null, 'Add agents or character cards. They take turns using the loaded model, each with their own prompt and view of the conversation.'),
      h('div', { class: 'btn-row', style: { justifyContent: 'center' } },
        h('button', { class: 'btn primary', onclick: (e) => addMenu(e.currentTarget) }, icon('plus', 14), 'Add agents'),
        h('button', { class: 'btn', onclick: () => openAgents({ onUse: fromLibrary }) }, icon('users', 14), 'Agents library'))));
  } else if (!S.room.messages.length && !runHere()) {
    kids.push(h('div', { class: 'h2h-empty room-empty' },
      h('p', null, c.userVisible ? 'Say something to get them going, or let an agent open.' : 'Set the scene as the Narrator, or let an agent open.'),
      h('p', { class: 'muted' }, h('b', null, 'Next'), ' lets one agent speak. ', h('b', null, 'Pick'), ' chooses who. ', h('b', null, 'Auto'), ' keeps them talking until you stop it, and it carries on in the background.')));
  }
  for (const m of S.room.messages) kids.push(msgEl(m));
  const w = waitEl();
  if (w) kids.push(w);
  el.replaceChildren(...kids);
};

const timeOf = (t) => (t ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');

function msgEl(m) {
  const c = cfg();
  const isUser = m.role === 'user';
  const mem = isUser ? null : memberOf(m);
  const g = gen?.msgId === m.id ? gen : null;
  const streaming = !!g;
  const who = isUser ? (c.userVisible ? userName() : NARRATOR) : mem?.name || 'Someone';
  const look = isUser ? (c.userVisible ? { name: who, color: '#80808a' } : { name: who, emoji: '👁', color: '#80808a' }) : mem || { name: who };
  const last = S.room.messages.at(-1) === m;
  const el = h('div', { class: `msg rmsg ${isUser ? 'user' : 'assistant'} ${isUser && !c.userVisible ? 'narration' : ''}`, 'data-id': m.id, style: { '--c': isUser ? 'var(--text-2)' : agentColor(look) } });
  const actions = h('div', { class: 'msg-actions' });
  const act = (ic, title, fn) => actions.append(h('button', { class: 'icon-btn', title, onclick: fn }, icon(ic, 14)));
  if (!streaming) {
    act('copy', 'Copy', () => copyText(m.content));
    act('edit', 'Edit', () => { editing.add(m.id); R.thread(); });
    if (!isUser) act('code', rawMode.has(m.id) ? 'Rendered view' : 'Raw text', () => { rawMode.has(m.id) ? rawMode.delete(m.id) : rawMode.add(m.id); R.thread(); });
    if (!isUser && last && mem && !mem.left && !S.roomRun) act('refresh', `Regenerate (${mem.name} again)`, () => run({ regenerate: true }));
    act('trash', 'Delete message', () => deleteMessage(m));
  }
  const model = !isUser && (m.stats?.model || mem?.model);
  const head = h('div', { class: 'msg-head' },
    h('span', { class: 'who' }, who),
    model ? h('span', { class: 'mdl', title: m.stats?.model || mem?.model }, modelLabel(model)) : null,
    mem?.left ? h('span', { class: 'chip' }, 'left') : null,
    isUser && !c.userVisible ? h('span', { class: 'chip' }, 'narration') : null,
    h('span', { class: 'when' }, timeOf(m.created)),
    actions);

  const wrap = h('div', { class: 'body-wrap' });
  if (editing.has(m.id)) {
    const ta = h('textarea', { value: m.content, oninput: (e) => autosize(e.target, 600) });
    wrap.append(h('div', { class: 'edit-box' }, ta, h('div', { class: 'row' },
      h('button', { class: 'btn sm ghost', onclick: () => { editing.delete(m.id); R.thread(); } }, 'Cancel'),
      h('button', { class: 'btn sm primary', onclick: () => saveEdit(m, ta.value) }, 'Save'))));
    requestAnimationFrame(() => { autosize(ta, 600); ta.focus(); });
  } else {
    if (m.reasoning || (streaming && g.phase === 'think')) wrap.append(thinkEl(m, g));
    const body = h('div', { class: `body ${rawMode.has(m.id) ? 'raw' : 'md'}` });
    fillBody(body, m, streaming, rawMode.has(m.id));
    wrap.append(body);
    if (streaming) wrap.append(statusLine(g));
  }
  const main = h('div', { class: 'rmsg-main' }, head, wrap);
  if (!isUser && !streaming) {
    const speak = S.settings.tts?.enabled && m.content?.trim() && !editing.has(m.id) ? speakButton(m, { voice: mem?.voice }) : null;
    const dropped = m.stats?.dropped ? h('span', { title: 'The room is longer than this model\'s context window, so the oldest messages were left out of this reply\'s prompt.' }, h('b', null, m.stats.dropped), ' older msgs left out') : null;
    const f = statsLine(m.stats, [speak, dropped]); if (f) main.append(f);
  }
  el.append(avatar(look, 36), main);
  return el;
}

// Who's up while their model loads (or before their reply starts).
function waitEl() {
  const cur = runHere()?.current;
  if (!cur || (cur.stage === 'gen' && gen?.msgId != null)) return null;
  const mem = findMember(cfg(), cur.key) || { name: 'Someone' };
  let text, pct = null;
  if (cur.stage === 'load') {
    const live = S.server.status === 'loading' && S.server.modelPath === cur.model;
    const el = Date.now() - cur.t0;
    text = `${(live && LOAD_PHASES[S.server.phase]) || 'Loading'} · ${modelLabel(cur.model)} · ${fmtMs(el)}${cur.estMs ? ` of ~${fmtMs(cur.estMs)}` : ''}`;
    if (cur.estMs) pct = Math.min(95, (el / cur.estMs) * 100);
  } else text = 'Reading the room…';
  return h('div', { class: 'msg rmsg rmsg-wait', style: { '--c': agentColor(mem) } }, avatar(mem, 36),
    h('div', { class: 'rmsg-main' }, h('div', { class: 'msg-head' }, h('span', { class: 'who' }, mem.name)),
      h('div', { class: 'status-line' }, spinner(), h('span', null, text), pct != null ? pbar(pct) : null)));
}

async function saveEdit(m, content) {
  editing.delete(m.id);
  try { Object.assign(m, await patch(`/api/messages/${m.id}`, { content })); } catch (e) { toast(e.message, 'error'); }
  R.thread();
}
async function deleteMessage(m) {
  if (gen?.msgId === m.id) return;
  try {
    await del(`/api/messages/${m.id}`);
    S.room.messages = S.room.messages.filter((x) => x !== m);
  } catch (e) { toast(e.message, 'error'); }
  R.thread();
}

// ---------- composer ----------
let draftText = '';
// The round robin's next speaker (random and natural only decide when the turn starts).
function nextUp() {
  const c = cfg(), n = c.members.length;
  if (c.order !== 'round' || !n) return null;
  const lastKey = S.room.messages.findLast((m) => m.role === 'assistant' && m.speaker)?.speaker;
  const i = c.members.findIndex((m) => m.key === lastKey);
  for (let k = 1; k <= n; k++) { const m = c.members[(i + k) % n]; if (canSpeak(m)) return m; }
  return null;
}
function statusText() {
  const r = runHere();
  if (r) {
    const mem = r.current && findMember(cfg(), r.current.key);
    const what = !mem ? 'starting…' : r.current.stage === 'load' ? `${mem.name}: loading model ${fmtMs(Date.now() - r.current.t0)}` : `${mem.name} is speaking`;
    return [h('span', { class: 'live-dot' }), `${r.auto ? `auto · turn ${r.turns + 1}` : 'one turn'} · ${what}`];
  }
  if (S.roomRun) return [`“${roomTitle(S.roomRun.id)}” is running`];
  const up = nextUp();
  return [up ? `next: ${up.name}` : `${ORDERS.find(([k]) => k === cfg().order)[1].toLowerCase()} order`];
}

R.roomComposer = () => {
  const el = $('#composer');
  const c = cfg();
  const r = runHere(), elsewhere = !!S.roomRun && !r;
  const anyone = c.members.some(canSpeak);
  const ta = h('textarea', {
    rows: 1, value: draftText,
    placeholder: c.userVisible ? `Message the room as ${userName()}…` : 'Narrate: the agents don\'t know you\'re here…',
    title: 'Enter sends, and the next agent replies (unless one is already running). ⌥Enter posts without a reply. Empty Enter: next turn.',
    oninput: (e) => { draftText = e.target.value; autosize(e.target); },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send({ reply: !e.altKey }); } },
  });
  const t = c.thinking?.mode;
  const box = h('div', { class: 'composer' },
    ta,
    h('div', { class: 'composer-bar room-bar' },
      h('button', { class: 'think-chip', title: 'Let the next agent speak once (by the room\'s turn order)', disabled: !!r || elsewhere || !anyone, onclick: next }, icon('next', 13), 'Next'),
      h('button', { class: 'think-chip', title: 'Pick who speaks next (once)', disabled: !!r || elsewhere, onclick: (e) => pickMenu(e.currentTarget) }, icon('users', 13), 'Pick', icon('chevron', 11)),
      h('button', {
        class: `think-chip ${r?.auto ? 'on' : ''}`, disabled: elsewhere || (!r && !anyone), onclick: toggleAuto,
        title: r?.auto ? 'Auto chat is on: agents keep taking turns. Click to stop after the current turn.' : r ? 'Keep going after this turn' : 'Auto chat: agents keep taking turns until you turn it off. It keeps running if you leave this room or close the page.',
      }, icon('repeat', 13), r?.auto ? 'Auto: on' : 'Auto'),
      h('button', { class: 'think-chip', title: 'Turn order and other room settings', onclick: openSetup }, ORDERS.find(([k]) => k === c.order)[1]),
      h('button', {
        class: `think-chip ${t === 'on' ? 'on' : ''}`, title: 'Thinking for every agent: click to cycle inherit → on → off. Effort and budget are in the side panel.',
        onclick: () => setConfig((cf) => { const next = { undefined: 'on', on: 'off', off: undefined }[cf.thinking.mode]; cf.thinking = { ...cf.thinking, mode: next }; if (!next) delete cf.thinking.mode; }),
      }, icon('brain', 14), t ? `Think: ${t} (all)` : c.useCharacterSettings ? 'Think: per agent' : 'Think: shared'),
      h('div', { class: 'warm room-status' }, ...statusText()),
      r ? h('button', { class: 'send-btn stop', title: 'Stop now', onclick: stopRoom }, icon('stop', 14)) : null,
      h('button', { class: 'send-btn', style: r ? { marginLeft: 0 } : null, title: r ? 'Post (the next turn will see it)' : 'Send, and the next agent replies', onclick: () => send() }, icon('send', 17))));
  el.replaceChildren(box);
  autosize(ta);
};

async function send({ reply = true } = {}) {
  const text = draftText.trim();
  if (!text) { if (reply && !S.roomRun) next(); return; }
  draftText = '';
  R.composer();
  try {
    await ensureSaved();
    const m = await post(`/api/rooms/${S.room.id}/messages`, { content: text });
    if (!S.room.messages.some((x) => x.id === m.id)) S.room.messages.push(m);
    R.thread(); R.scrollBottom(true);
    if (reply && !S.roomRun && cfg().members.some(canSpeak)) await run({});
  } catch (e) {
    draftText = text; R.composer();
    toast(e.message, 'error');
  }
}

// ---------- side panel: room settings ----------
const sec = (title, ...kids) => h('div', { class: 'sec' }, h('div', { class: 'sec-title' }, title), ...kids);
const help = (text) => h('div', { class: 'help muted', style: { fontSize: '11.5px', margin: '6px 0 4px' } }, text);
const seg = (options, value, onPick) => h('div', { class: 'seg' }, options.map(([v, label]) => h('button', { class: v === value ? 'on' : '', onclick: () => onPick(v) }, label)));

// What any member's template accepts (an effort a model lacks is simply not sent to it).
function unionProbe() {
  const ps = cfg().members.filter((m) => !m.left).map((m) => probeFor(memberModel(m), () => S.room && render('panel')));
  if (!ps.length || ps.some((p) => !p)) return null;
  return { toggle: ps.some((p) => p.toggle), defaultOn: ps.every((p) => p.defaultOn), efforts: [...new Set(ps.flatMap((p) => p.efforts || []))], effortDefault: null, preserve: ps.some((p) => p.preserve) };
}

R.roomPanel = () => {
  const c = cfg();
  const present = c.members.filter((m) => !m.left), left = c.members.filter((m) => m.left);
  const out = [];

  const shared = sharedModel(S.server);
  out.push(sec('Generation',
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: c.useCharacterSettings,
      onchange: (e) => setConfig((cf) => { cf.useCharacterSettings = e.target.checked; }) }), 'Use per-agent settings'),
    help(c.useCharacterSettings
      ? 'Each speaker can override the model, samplers and thinking. Click a name to edit.'
      : shared ? `Everyone shares ${modelLabel(shared)}, its context size and your current settings. Only the prompt and conversation perspective change.`
        : 'Load a model in the top bar for everyone to share.')));

  out.push(sec('Agents',
    present.map((m, i) => h('div', { class: `mem-row ${m.muted ? 'muted' : ''}` },
      avatar(m, 28),
      h('button', { class: 'grow mem-name', title: `${memberModel(m) || 'Use loaded model'}\nClick to edit`, onclick: () => editMember(m.key) },
        h('span', { class: 'nm' }, m.name), h('span', { class: 'sub' }, memberModelLabel(m))),
      c.order === 'round' && i > 0 ? h('button', { class: 'icon-btn sm', title: 'Move up (round robin order)', onclick: () => moveUp(m.key) }, icon('send', 13)) : null,
      h('button', { class: `icon-btn sm ${m.muted ? 'active' : ''}`, title: m.muted ? 'Muted: skipped when picking who speaks (Pick still works). Click to unmute.' : 'Mute: skip when picking who speaks', onclick: () => setConfig((cf) => { findMember(cf, m.key).muted = !m.muted; }) }, icon('mute', 14)),
      h('button', { class: 'icon-btn sm', title: 'Edit', onclick: () => editMember(m.key) }, icon('gear', 14)))),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn sm', onclick: (e) => addMenu(e.currentTarget) }, icon('plus', 13), 'Add agent or card'),
      h('button', { class: 'btn sm ghost', onclick: () => openAgents({ onUse: fromLibrary }) }, icon('users', 13), 'Agents library')),
    left.length ? h('div', { class: 'left-row' }, h('span', { class: 'muted' }, 'Left the room:'),
      left.map((m) => h('button', { class: 'btn sm ghost', title: `Bring ${m.name} back`, onclick: () => setConfig((cf) => { findMember(cf, m.key).left = false; }) }, avatar(m, 16), m.name))) : null));

  out.push(sec('Turn order',
    h('div', { class: 'field' }, seg(ORDERS, c.order, (v) => setConfig((cf) => { cf.order = v; }))),
    help(ORDER_HELP[c.order])));

  out.push(sec('You',
    h('div', { class: 'field' }, seg([['visible', 'In the room'], ['hidden', 'Hidden']], c.userVisible ? 'visible' : 'hidden', (v) => setConfig((cf) => { cf.userVisible = v === 'visible'; }))),
    help(c.userVisible ? `The agents know you're here as ${userName()} (your name is in Settings) and see your messages under it.` : 'The agents aren\'t told about you. Anything you write reaches them as the Narrator: handy for setting scenes or nudging the story.')));

  const sh = c.shared;
  const shVal = sh.mode === 'prompt' ? `p:${sh.promptId}` : 'custom';
  const shPrompt = sh.mode === 'prompt' ? S.prompts.find((p) => p.id === sh.promptId) : null;
  out.push(sec('Shared system prompt',
    h('div', { class: 'field' }, seg([['off', 'Off'], ['add', 'Add to each'], ['replace', 'Replace each']], sh.use, (v) => setConfig((cf) => { cf.shared.use = v; }))),
    sh.use !== 'off' ? [
      h('div', { class: 'field' }, h('select', {
        onchange: (e) => { const v = e.target.value; setConfig((cf) => { cf.shared = v.startsWith('p:') ? { ...cf.shared, mode: 'prompt', promptId: +v.slice(2) } : { ...cf.shared, mode: 'custom' }; }); },
      }, h('option', { value: 'custom', selected: shVal === 'custom' }, 'Custom'),
      S.prompts.length ? h('optgroup', { label: 'Saved prompts' }, S.prompts.map((p) => h('option', { value: `p:${p.id}`, selected: shVal === `p:${p.id}` }, p.name))) : null)),
      sh.mode === 'custom'
        ? h('textarea', { rows: 5, value: sh.text, placeholder: 'The setting, the topic, the rules: whatever every agent should know', oninput: (e) => setConfig((cf) => { cf.shared.text = e.target.value; }, { rerender: [] }) })
        : h('textarea', { rows: 4, value: shPrompt?.text || '', readOnly: true, style: { opacity: 0.75 } }),
    ] : null,
    help({ off: 'Each agent uses only its own system prompt.', add: 'Every agent gets this after its own system prompt.', replace: 'Every agent gets this instead of its own system prompt (overrides apply with per-agent settings on).' }[sh.use])));

  out.push(sec('Thinking (all agents)',
    help('These settings apply to everyone in this room.'),
    thinkingEditor(c.thinking, c.useCharacterSettings ? { mode: 'own', keep: 'own' } : activeSettings()?.thinking || {}, (t) => setConfig((cf) => { cf.thinking = t; }), { inheritLabel: c.useCharacterSettings ? 'Each agent' : 'Inherit', probe: unionProbe() })));

  out.push(sec('Room context',
    h('label', { class: 'check', style: { marginBottom: '8px' } }, h('input', { type: 'checkbox', checked: c.preamble.on, onchange: (e) => setConfig((cf) => { cf.preamble.on = e.target.checked; }) }), 'Tell each agent who it is and who\'s in the room'),
    c.preamble.on ? [
      h('textarea', { rows: 5, value: c.preamble.text, placeholder: PREAMBLE, oninput: (e) => setConfig((cf) => { cf.preamble.text = e.target.value; }, { rerender: [] }) }),
      help('Comes before each agent\'s own system prompt. Leave blank for the default shown. {{char}} = the agent, {{others}} = everyone else, {{user}} = you, {{room}} = the room\'s name.'),
    ] : help('Off: an agent with no system prompt gets nothing but the conversation.'),
    h('label', { class: 'check', style: { marginTop: '10px' } }, h('input', { type: 'checkbox', checked: c.stopOthers, onchange: (e) => setConfig((cf) => { cf.stopOthers = e.target.checked; }) }), 'End a reply when the model starts writing someone else\'s line'),
    help('Others\' messages reach each agent as "Name: message" lines. Models sometimes carry on as the next speaker; this stops them at a new line starting with someone else\'s name.')));
  return out;
};
