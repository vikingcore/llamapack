import { usesCharacterModel, chatTurnModel, sharedModel, generationLayers } from './model-choice.js';
import { promptText, chatSystem, openingFor } from './roleplay.js';
// Shared app state + actions. Views register render functions in R.
import { get, post, put, patch, del } from './api.js';
import { cleanLayer, serverDefaults, ggufDefaults } from './samplers.js';
import { toast } from './dom.js';

export const S = {
  settings: null,
  server: { status: 'idle' },
  prompts: [],
  chats: [],
  chat: null,          // current chat (id null = unsaved draft)
  messages: [],
  profile: null,       // model profile for profilePath
  profilePath: null,
  modelInfo: null,     // GGUF summary for profilePath
  panelModel: null,    // model shown in the Model tab when not the active one
  gen: null,           // { chatId, ctrl, msgId, progress }
  h2h: null,           // open head-to-head session (then chat is null): { id, title, config, sides } — see h2h.js
  h2hRun: null,        // a head-to-head run in progress
  room: null,          // open room (then chat is null): { id, title, config, messages } — see room.js
  roomRun: null,       // the room run in progress, if any (any room: only one runs at a time)
  agents: [],          // saved agents (the library)
  warm: null,          // { state: 'running'|'done'|'error', info }
  tools: null,         // { catalog, guideDefault, folders } for tool calling (server/tools.js)
  panelOpen: lsGet('panelOpen', '1') === '1',
  panelTab: lsGet('panelTab', 'chat'),
};
export const R = {}; // renderers: sidebar, topbar, thread, composer, panel

export function lsGet(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }
export function lsSet(k, v) { try { localStorage.setItem(k, v); } catch {} }
export const render = (...names) => { for (const n of names) R[n]?.(); };
export const renderAll = () => render('sidebar', 'topbar', 'thread', 'composer', 'panel');

const selectedPrompt = (chat = S.chat) => chat?.systemMode === 'prompt' ? S.prompts.find((p) => p.id === chat.promptId) : null;
export const characterChat = (chat = S.chat) => usesCharacterModel(chat, selectedPrompt(chat));
export const nextChatModel = () => chatTurnModel(S.chat, S.agents.find((a) => a.id === S.chat?.roleplay?.agentId), selectedPrompt(), S.server);

export const activeModel = () => characterChat() ? nextChatModel() : S.server.modelPath || S.chat?.modelPath || null;
export const isLoaded = (p) => S.server.status === 'ready' && S.server.modelPath === p;
export const probe = () => {
  const path = activeModel();
  return isLoaded(path) ? S.server.props?.thinking : chatModelInfo(path)?.runtime?.thinking;
};

// New chats start with the think mode last picked in any chat ('' = inherit).
const lastThinkMode = () => lsGet('thinkMode', '') || undefined;
// Tools likewise follow the last chat's Tools chip (on unless switched off).
// With a model loaded, its own last-used settings win (see modelLast below).
export const draftChat = () => {
  const last = modelLast(liveModel());
  return {
    id: null, title: 'New chat', modelPath: null, systemMode: 'default', promptId: null, systemText: '',
    sampler: last?.sampler || {}, thinking: last?.thinking || { mode: lastThinkMode() }, tools: last ? last.tools : lsGet('toolsOn', '1') === '1',
  };
};

// ---------- last-used chat settings per model ----------
// The chat-layer overrides (thinking, samplers, Tools chip) last used with each
// model, so picking that model again brings them back. Cleared overrides are
// remembered too: then the model falls back to its defaults next time.
const liveModel = () => (S.server.status === 'ready' || S.server.status === 'loading' ? S.server.modelPath : null);
const lastAll = () => { try { return JSON.parse(lsGet('modelLast', '{}')) || {}; } catch { return {}; } };
const modelLast = (path) => (path && lastAll()[path]) || null;
export function activeSettings() {
  const model = sharedModel(S.server);
  if (!model) return;
  const last = modelLast(model);
  return { model, sampler: last?.sampler || {}, thinking: last?.thinking || { mode: lastThinkMode() } };
}
export function rememberForModel(chat = S.chat) {
  const path = liveModel();
  if (!path || !chat || characterChat(chat)) return;
  const all = lastAll();
  all[path] = { thinking: chat.thinking || {}, sampler: chat.sampler || {}, tools: !!chat.tools };
  lsSet('modelLast', JSON.stringify(all));
}

// ---------- model profile ----------
const infoCache = new Map(); // path → /api/model response, or 'loading'
export function modelInfoFor(path, onReady) {
  if (!path) return null;
  const v = infoCache.get(path);
  if (v === undefined) {
    infoCache.set(path, 'loading');
    get(`/api/model?path=${encodeURIComponent(path)}`)
      .then((r) => { infoCache.set(path, r); onReady?.(); })
      .catch(() => infoCache.set(path, { error: true }));
    return null;
  }
  return v === 'loading' ? null : v;
}
function chatModelInfo(path) {
  return modelInfoFor(path, () => {
    if (path === activeModel()) render('thread', 'composer', 'panel');
  });
}
export async function loadProfile(path) {
  if (!path) { S.profile = null; S.profilePath = null; S.modelInfo = null; return; }
  try {
    const r = await get(`/api/model?path=${encodeURIComponent(path)}`);
    infoCache.set(path, r);
    S.profile = r.profile; S.profilePath = path; S.modelInfo = r.info; S.profileLoad = r.load; S.presetMatch = r.presetMatch;
  } catch { S.profile = null; S.profilePath = path; S.modelInfo = null; S.presetMatch = null; }
}
export async function saveProfile(path, patchObj) {
  const p = await put(`/api/profile?path=${encodeURIComponent(path)}`, patchObj);
  infoCache.delete(path);
  if (path === S.profilePath) { S.profile = p; const r = await get(`/api/model?path=${encodeURIComponent(path)}`); S.profileLoad = r.load; infoCache.set(path, r); }
  R.profileSaved?.(path);
  return p;
}

// ---------- resolution (mirrors server/settings.js) ----------
export function baseDefaults(path = S.profilePath) {
  if (isLoaded(path)) return { vals: serverDefaults(S.server.props), from: 'server' };
  return { vals: ggufDefaults(path === S.profilePath ? S.modelInfo : chatModelInfo(path)?.info), from: 'gguf' };
}
const cleanT = (t) => { const o = {}; for (const k of ['mode', 'effort', 'budget', 'keep']) { const v = t?.[k]; if (v !== undefined && v !== null && v !== '' && v !== 'inherit') o[k] = v; } return o; };
export function resolve(chat = S.chat) {
  const path = activeModel();
  const info = path !== S.profilePath ? chatModelInfo(path) : null;
  const prof = (path === S.profilePath ? S.profile : info?.profile) || { sampler: {}, thinking: {}, systemPrompt: '' };
  const prompt = chat?.systemMode === 'prompt' ? S.prompts.find((p) => p.id === chat.promptId) : null;
  let system = '';
  if (chat?.systemMode === 'default') system = prof.systemPrompt || '';
  else if (chat?.systemMode === 'prompt') system = promptText(prompt);
  else if (chat?.systemMode === 'custom') system = chat.systemText || '';
  const baseSystem = system;
  system = chatSystem(system, chat, prompt, S.settings?.userName);
  const agent = S.agents.find((a) => a.id === chat?.roleplay?.agentId);
  const active = characterChat(chat) ? activeSettings() : null;
  const overrides = (field, filter) => generationLayers(chat, prompt, agent, active, path, field, filter);
  const tl = { model: cleanT(prof.thinking), ...overrides('thinking', cleanT) };
  const thinking = Object.assign({ mode: 'auto' }, ...Object.values(tl));
  const preset = activePreset(prof, path === S.profilePath ? S.presetMatch : info?.presetMatch || null);
  const on = thinkingEffective(thinking) !== false;
  const layers = {
    preset: preset ? cleanLayer(on ? preset.think : preset.noThink) : {},
    model: cleanLayer(prof.sampler), ...overrides('sampler', cleanLayer),
  };
  return {
    system, baseSystem, prompt, layers, tl, thinking, preset,
    promptOverrides: !!(Object.keys(layers.prompt).length || Object.keys(tl.prompt).length),
    sampler: Object.assign({}, ...Object.values(layers)),
  };
}
// Recommended preset for the profiled model (profile.preset: auto | none | id).
export function activePreset(prof = S.profile, match = S.presetMatch) {
  const sel = prof?.preset || 'auto';
  if (sel === 'none') return null;
  const id = sel === 'auto' ? match : sel;
  return (S.presets || []).find((p) => p.id === id) || null;
}
// Is thinking going to be on for the next request?
export function thinkingEffective(t = resolve().thinking) {
  const p = probe();
  if (p && !p.toggle) return !!p.efforts?.length || p.defaultOn; // older probes reported always-on templates as off
  if (t.mode === 'on') return true;
  if (t.mode === 'off') return false;
  return p ? p.defaultOn : null;
}

// Cycle the effective setting (including inherited choices), but write only
// chat overrides. A specific effort must also enable a default-off template.
export function thinkingCycle(p, resolved, chatThinking) {
  const toggle = !p || p.toggle;
  const efforts = ['low', 'medium', 'high', 'xhigh'].filter(level => p?.efforts?.includes(level));
  if (!toggle && !efforts.length) return null;
  const choices = toggle ? ['on', 'off', 'auto'] : ['auto'];
  choices.push(...efforts);
  const mode = toggle ? resolved.mode : 'auto';
  const current = mode !== 'off' && p?.efforts?.includes(resolved.effort) ? resolved.effort : mode;
  const next = choices[(choices.indexOf(current) + 1) % choices.length];
  const thinking = { ...chatThinking };
  if (efforts.includes(next)) {
    thinking.mode = toggle ? 'on' : 'auto';
    thinking.effort = next;
  } else {
    thinking.mode = next;
    // Explicit Auto masks any effort inherited from a prompt or model.
    if (p?.efforts?.length) thinking.effort = 'auto';
  }
  return { choices, current, thinking };
}

// ---------- chats ----------
export async function refreshChats() { S.chats = await get('/api/chats'); render('sidebar'); }
export async function refreshPrompts() { S.prompts = await get('/api/prompts'); }
export async function refreshAgents() { S.agents = await get('/api/agents'); }

export async function openChat(id) {
  await flushChat();
  const r = await get(`/api/chats/${id}`);
  S.chat = r.chat; S.messages = r.messages; S.warm = null; S.h2h = null; S.room = null;
  // Coming back to a reply that's still streaming: the server copy lags (saved
  // every ~1.5s), so show everything received so far and keep streaming into it.
  const g = S.gen;
  if (g?.chatId === id && g.msgId != null) {
    const m = S.messages.find((x) => x.id === g.msgId);
    if (m) { m.content = g.content; m.reasoning = g.reasoning; if (!m.tool && g.tc) m.tool = { calls: g.tc }; }
  }
  lsSet('lastChat', String(id));
  if (!S.server.modelPath && S.chat.modelPath !== S.profilePath) await loadProfile(S.chat.modelPath);
  renderAll();
  R.scrollBottom?.(true);
  schedulePrewarm(0);
}

export function newChat(opts = {}) {
  flushChat();
  S.chat = { ...draftChat(), ...opts, roleplay: { useCharacterSettings: false, ...opts.roleplay } };
  // Keep inherited values out of the chat, so a later model switch or a
  // different top-bar setup also works when returning to this character.
  if (characterChat()) {
    S.chat.sampler = opts.sampler || {};
    S.chat.thinking = opts.thinking || {};
  }
  S.messages = greetingFor(S.chat);
  S.warm = null; S.h2h = null; S.room = null;
  renderAll();
  R.focusComposer?.();
  schedulePrewarm(0);
}

export function greetingFor(chat) {
  if (chat.systemMode !== 'prompt') return [];
  const p = S.prompts.find((x) => x.id === chat.promptId);
  const greeting = openingFor(chat, p, S.settings.userName);
  if (!greeting) return [];
  return [{ id: 'greeting', role: 'assistant', content: greeting, reasoning: '', images: [], draft: true }];
}

// Persist a draft chat the first time it's needed.
export async function ensureChat() {
  if (S.chat.id) return S.chat;
  const c = await post('/api/chats', { ...S.chat, id: undefined });
  const r = await get(`/api/chats/${c.id}`);
  S.chat = r.chat; S.messages = r.messages;
  lsSet('lastChat', String(c.id));
  await refreshChats();
  return S.chat;
}

let saveTimer = null, chatWrite = Promise.resolve(true);
const pendingPatches = new Map();
export function updateChat(p, { rerender = ['panel', 'thread', 'composer'] } = {}) {
  const wasDraftGreeting = S.chat.id == null && ('systemMode' in p || 'promptId' in p || 'roleplay' in p);
  if (!characterChat() && characterChat({ ...S.chat, ...p })) {
    // A draft's last-used values become inherited. Never discard existing
    // conversation edits when someone selects a card or adds an identity.
    const draft = S.chat.id == null ? { sampler: {}, thinking: {} } : {};
    p = { ...draft, ...p, roleplay: { useCharacterSettings: false, ...(p.roleplay || S.chat.roleplay) } };
  }
  Object.assign(S.chat, p);
  if ('thinking' in p && !characterChat()) lsSet('thinkMode', p.thinking?.mode || '');
  if ('tools' in p) lsSet('toolsOn', p.tools ? '1' : '0');
  if ('thinking' in p || 'sampler' in p || 'tools' in p) rememberForModel();
  if (wasDraftGreeting) S.messages = greetingFor(S.chat);
  render(...rerender);
  if (S.chat.id) {
    pendingPatches.set(S.chat.id, { ...pendingPatches.get(S.chat.id), ...p });
    clearTimeout(saveTimer);
    const id = S.chat.id;
    saveTimer = setTimeout(() => flushChat(id), 300);
  }
  if ('roleplay' in p || 'systemMode' in p || 'promptId' in p || 'systemText' in p || 'thinking' in p || 'tools' in p) schedulePrewarm();
}

// Push any debounced chat settings to the server now (before generating).
export async function flushChat(id = S.chat?.id) {
  clearTimeout(saveTimer);
  chatWrite = chatWrite.then(async () => {
    const body = pendingPatches.get(id);
    if (!body) return true;
    pendingPatches.delete(id);
    try { await patch(`/api/chats/${id}`, body); return true; }
    catch (e) {
      pendingPatches.set(id, { ...body, ...pendingPatches.get(id) });
      toast(e.message, 'error');
      return false;
    }
  });
  return chatWrite;
}

export async function deleteChat(id) {
  await del(`/api/chats/${id}`);
  S.chats = S.chats.filter((c) => c.id !== id);
  if (S.chat?.id === id || S.h2h?.id === id || S.room?.id === id) {
    const next = S.chats[0];
    if (next) await openChat(next.id); else newChat();
  }
  render('sidebar');
}

// ---------- prewarm ----------
let warmTimer = null, warmSeq = 0;
export function schedulePrewarm(delay = 700) {
  clearTimeout(warmTimer);
  if (!S.settings?.prewarmOnOpen || S.server.status !== 'ready' || !S.chat) return;
  warmTimer = setTimeout(doPrewarm, delay);
}
async function doPrewarm() {
  if (S.gen || S.server.status !== 'ready' || !S.chat) return;
  const r = resolve();
  if (!r.system.trim() && !S.messages.length) { S.warm = null; render('composer'); return; }
  if (S.messages.at(-1)?.role === 'user') return;
  const seq = ++warmSeq;
  const chat = S.chat;
  await flushChat(chat.id);
  S.warm = { state: 'running' }; render('composer');
  try {
    const options = { activeSettings: characterChat() ? activeSettings() : undefined };
    const info = chat.id ? await post(`/api/chats/${chat.id}/prewarm`, options) : await post('/api/prewarm', { ...options, chat, messages: S.messages });
    if (seq !== warmSeq || S.chat !== chat) return;
    S.warm = info.skipped ? null : info.aborted ? null : info.error ? { state: 'error', info } : { state: 'done', info };
  } catch (e) {
    if (seq === warmSeq) S.warm = { state: 'error', info: { error: e.message } };
  }
  render('composer');
}

// ---------- server ----------
// Server snapshots arrive both as HTTP replies and over SSE, in either order;
// keep only the newest so a late reply can't undo a newer status.
export function setServer(next) {
  if (!next || next.rev < (S.server.rev || 0)) return false;
  S.server = next;
  return true;
}
export async function loadModel(path) {
  const prev = S.server;
  // Show the load at once; the server's own progress follows over SSE.
  const live = prev.status === 'ready' || prev.status === 'loading';
  S.server = { ...prev, status: 'loading', phase: live ? 'stopping' : 'starting', modelPath: path, props: null, error: null, startedAt: Date.now() };
  // Switching to a model brings back the settings last used with it, unless this
  // chat already ran on it (then its own settings are what was last used here).
  const last = !(live && prev.modelPath === path) && modelLast(path);
  if (last && S.chat && !characterChat() && (S.chat.id == null || S.chat.modelPath !== path)) {
    updateChat({ thinking: last.thinking, sampler: last.sampler, tools: last.tools }, { rerender: [] });
  }
  renderAll();
  try {
    setServer(await post('/api/server/load', { path }));
    if (S.profilePath !== path) await loadProfile(path);
  } catch (e) {
    if (S.server.rev === prev.rev) S.server = prev;
    toast(e.message, 'error');
  }
  renderAll();
}
export async function unloadModel() {
  setServer(await post('/api/server/unload'));
  renderAll();
}
