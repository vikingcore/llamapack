import { promptText } from './roleplay.js';
// Head to head: one message, two models, replies side by side. The server
// (server/h2h.js) runs the models one at a time; this module shows the setup,
// the rounds, and a step-by-step progress card while a run is going.
import { get, post, patch, stream, uploadImage } from './api.js';
import { h, $, icon, spinner, fmtNum, messageTime, fmtMs, fmtBytes, modelLabel, toast, copyText, autosize } from './dom.js';
import { S, R, render, renderAll, lsGet, lsSet, refreshChats, greetingFor, activeModel, flushChat, isLoaded, loadProfile } from './state.js';
import { statsLine, thinkEl, statusLine, fillBody, patchStreaming, refreshLiveIn, lightbox, genProgress, LOAD_PHASES } from './parts.js';
import { samplerEditor, thinkingEditor } from './panel.js';
import { serverDefaults, ggufDefaults, cleanLayer } from './samplers.js';
import { openModelPicker } from './modals.js';
import { speakButton } from './tts.js';

const SIDES = ['a', 'b'];
const L = (side) => side.toUpperCase();
const other = (side) => (side === 'a' ? 'b' : 'a');

// ---------- config (mirrors server/h2h.js) ----------
const SYSTEM0 = { mode: 'default', promptId: null, text: '' };
const side0 = () => ({ model: null, system: { ...SYSTEM0 }, sampler: {}, thinking: {} });
function normConfig(c = {}) {
  const out = {
    systemSame: c.systemSame !== false, system: { ...SYSTEM0, ...c.system },
    samplerMode: ['defaults', 'shared', 'per'].includes(c.samplerMode) ? c.samplerMode : 'defaults',
    sampler: c.sampler || {}, thinking: c.thinking || {},
  };
  for (const s of SIDES) out[s] = { ...side0(), ...c[s], system: { ...SYSTEM0, ...c[s]?.system } };
  return out;
}
function sideChat(cfg, side) {
  const s = cfg[side];
  const sys = cfg.systemSame ? cfg.system : s.system;
  const m = cfg.samplerMode;
  return {
    modelPath: s.model, systemMode: sys.mode, promptId: sys.mode === 'prompt' ? sys.promptId : null, systemText: sys.text || '',
    sampler: m === 'shared' ? cfg.sampler : m === 'per' ? s.sampler : {},
    thinking: m === 'shared' ? cfg.thinking : m === 'per' ? s.thinking : {},
  };
}
// New sessions start from the last setup used.
const lastConfig = () => { try { return JSON.parse(lsGet('h2hLast', '{}')); } catch { return {}; } };

// Order the server will run the sides in: whichever model is loaded goes first.
function runOrder(cfg, sides = SIDES) {
  const st = S.server;
  const cur = st.status === 'ready' || st.status === 'loading' ? st.modelPath : null;
  return [...sides].sort((x, y) => (cfg[y].model === cur) - (cfg[x].model === cur));
}

// ---------- per-model info (profile, preset, last load time, template probe) ----------
const infoCache = new Map(); // path → response of /api/model, or 'loading'
function sideInfo(path) {
  if (!path) return null;
  const v = infoCache.get(path);
  if (v === undefined) {
    infoCache.set(path, 'loading');
    get(`/api/model?path=${encodeURIComponent(path)}`)
      .then((r) => { infoCache.set(path, r); if (S.h2h) render('thread', 'panel'); })
      .catch(() => infoCache.set(path, { error: true }));
    return null;
  }
  return v === 'loading' ? null : v;
}
R.profileSaved = (path) => { infoCache.delete(path); if (S.h2h) render('thread'); };

// ---------- session ----------
const fromView = (v) => ({ id: v.chat.id, title: v.chat.title, config: normConfig(v.config), sides: v.sides });
const draftSides = (cfg) => Object.fromEntries(SIDES.map((s) => [s, { chatId: null, messages: greetingFor(sideChat(cfg, s)) }]));
const hasRounds = () => SIDES.some((s) => S.h2h.sides[s].messages.some((m) => m.role === 'user'));

export function newH2H(patchCfg = {}) {
  flushChat();
  const cfg = normConfig({ ...lastConfig(), ...patchCfg });
  if (!cfg.a.model && !cfg.b.model) cfg.a.model = activeModel();
  S.chat = null; S.messages = []; S.warm = null; S.room = null;
  S.h2h = { id: null, title: 'New head to head', config: cfg, sides: draftSides(cfg) };
  infoCache.clear();
  renderAll();
  R.focusComposer?.();
}

export async function openH2H(id) {
  await flushChat();
  const v = await get(`/api/h2h/${id}`);
  S.chat = null; S.messages = []; S.warm = null; S.room = null;
  S.h2h = fromView(v);
  lsSet('lastChat', String(id));
  infoCache.clear();
  renderAll();
  R.scrollBottom?.(true);
}

// Config edits apply at once locally and are saved shortly after (like chat settings).
let saveTimer = null, pendingSave = null;
function setConfig(mutate, { rerender = ['thread', 'composer', 'panel'] } = {}) {
  const ses = S.h2h;
  if (S.h2hRun?.id === ses.id && ses.id) return toast('Settings are locked while this head to head runs');
  const cfg = structuredClone(ses.config);
  mutate(cfg);
  ses.config = normConfig(cfg);
  lsSet('h2hLast', JSON.stringify(ses.config));
  if (!ses.id) ses.sides = draftSides(ses.config);
  render(...rerender);
  if (ses.id) {
    pendingSave = { id: ses.id, config: ses.config };
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushConfig, 300);
  }
}
async function flushConfig() {
  clearTimeout(saveTimer);
  if (!pendingSave) return;
  const { id, config } = pendingSave; pendingSave = null;
  try {
    const v = await patch(`/api/h2h/${id}`, { config });
    // The server keeps greetings in step with the prompt until the first message.
    if (S.h2h?.id === id && !S.h2hRun) { S.h2h.sides = v.sides; render('thread'); }
  } catch (e) { toast(e.message, 'error'); }
}
async function ensureSaved() {
  if (S.h2h.id) return flushConfig();
  const v = await post('/api/h2h', { config: S.h2h.config });
  S.h2h = fromView(v);
  lsSet('lastChat', String(S.h2h.id));
  await refreshChats();
}

function pickModel(side) {
  openModelPicker({
    title: `Model ${L(side)}`, current: S.h2h.config[side].model,
    onPick: (p) => setConfig((c) => { c[side].model = p; }),
  });
}
function openModelTab(path) {
  S.panelModel = path; S.panelOpen = true; S.panelTab = 'model'; lsSet('panelOpen', '1');
  loadProfile(path).then(() => render('panel', 'topbar'));
}
function openSetup() { S.panelOpen = true; S.panelTab = 'chat'; lsSet('panelOpen', '1'); render('panel', 'topbar'); }

// ---------- running ----------
const finished = new Map(); // session id → last run (its progress card stays up until dismissed)
const runHere = () => (S.h2hRun && S.h2hRun.id === S.h2h?.id ? S.h2hRun : null);
const newGen = (t0) => ({ msgId: null, progress: null, t0, firstAt: 0, contentAt: 0, n: 0, thinkN: 0, tps: null, phase: null, maxTokens: null, nCtx: null, content: '', reasoning: '' });

// body: { user } sends a new message to both; { sides } regenerates those sides' last reply.
export async function runH2H(body) {
  if (S.h2hRun) return false;
  if (S.gen) { toast('A chat is still generating. Stop it first.'); return false; }
  if (S.roomRun) { toast('A room is running. Stop it first.'); return false; }
  const cfg = S.h2h.config;
  const need = body.user ? SIDES : body.sides;
  const missing = need.find((s) => !cfg[s].model);
  if (missing) { toast(`Pick a model for ${L(missing)}`); pickModel(missing); return false; }
  try { await ensureSaved(); } catch (e) { toast(e.message, 'error'); return false; }
  const id = S.h2h.id;
  const run = S.h2hRun = { id, ctrl: new AbortController(), t0: Date.now(), t1: null, steps: [], gens: {}, current: null, accepted: false };
  finished.delete(id);
  render('composer', 'sidebar', 'thread', 'panel');
  const ticker = setInterval(tick, 250);
  try {
    await stream(`/api/h2h/${id}/run`, body, (ev) => onEvent(run, ev), run.ctrl.signal);
  } catch (e) {
    if (e.name !== 'AbortError') toast(e.message, 'error');
  } finally {
    clearInterval(ticker);
    run.t1 = Date.now();
    for (const st of run.steps) if (st.state === 'active' || st.state === 'pending') st.state = run.ctrl.signal.aborted ? 'stopped' : 'skipped';
    S.h2hRun = null;
    if (run.steps.length) finished.set(id, run);
    for (const s of SIDES) infoCache.delete(cfg[s].model); // fresh load time / template probe
    // A stop saves the partial reply server-side a moment later; pick up the final state.
    if (run.accepted) {
      if (run.ctrl.signal.aborted) await new Promise((r) => setTimeout(r, 150));
      try { const v = await get(`/api/h2h/${id}`); if (S.h2h?.id === id) S.h2h.sides = v.sides; } catch {}
    }
    render('thread', 'composer', 'topbar', 'panel');
    refreshChats();
  }
  return run.accepted;
}
function stopH2H() {
  const run = S.h2hRun;
  if (!run) return;
  run.ctrl.abort();
  post(`/api/h2h/${run.id}/stop`).catch(() => {});
}

function onEvent(run, ev) {
  const { type, side, data: d } = ev;
  const here = () => S.h2h?.id === run.id;
  const msgs = () => (here() ? S.h2h.sides[side].messages : null);
  const g = side && run.gens[side];
  switch (type) {
    case 'plan':
      run.accepted = true;
      run.steps = d.steps.map((s) => ({ ...s, state: 'pending' }));
      updateRunCard();
      break;
    case 'step':
      onStep(run, side, d);
      if (here()) { R.thread(); R.scrollBottom(); }
      updateRunCard();
      break;
    case 'user':
      run.accepted = true;
      if (here() && !msgs().some((m) => m.id === d.id)) { msgs().push(d); R.thread(); R.scrollBottom(true); }
      break;
    case 'chat': {
      if (here()) S.h2h.title = d.title;
      const c = S.chats.find((x) => x.id === d.id); if (c) c.title = d.title;
      render('sidebar', 'topbar');
      break;
    }
    case 'start':
      if (!g) break;
      g.msgId = d.id; g.maxTokens = d.maxTokens; g.nCtx = d.nCtx;
      if (here()) {
        const list = msgs();
        if (d.mode === 'regenerate') while (list.at(-1)?.role === 'assistant') list.pop();
        if (!list.some((m) => m.id === d.id)) list.push({ id: d.id, role: 'assistant', content: '', reasoning: '', images: [] });
        R.thread(); R.scrollBottom();
      }
      break;
    case 'progress':
      if (g) { g.progress = d; scheduleStream(); }
      break;
    case 'delta': {
      if (!g) break;
      const now = Date.now();
      g.firstAt ||= now;
      g.n = d.n ?? g.n + 1; g.tps = d.tps;
      if (d.r) { g.thinkN++; g.phase = 'think'; g.reasoning += d.r; }
      if (d.c) { g.contentAt ||= now; g.phase = 'answer'; g.content += d.c; }
      const m = msgs()?.find((x) => x.id === g.msgId);
      if (m) { m.content = g.content; m.reasoning = g.reasoning; }
      scheduleStream();
      break;
    }
    case 'done': {
      const m = msgs()?.find((x) => x.id === d.id);
      if (m) Object.assign(m, d);
      break;
    }
    case 'removed':
      if (here()) S.h2h.sides[side].messages = msgs().filter((x) => x.id !== d.id);
      break;
    case 'error':
      // Side errors also arrive as a failed step and show in that column; anything else is a toast.
      if (!side) toast(d.message, 'error');
      break;
  }
}

function onStep(run, side, d) {
  const now = Date.now();
  const steps = run.steps.filter((s) => s.side === side);
  let load = steps.find((s) => s.kind === 'load');
  const gen = steps.find((s) => s.kind === 'gen');
  switch (d.stage) {
    case 'load':
      if (!load && gen) { load = { side, kind: 'load', model: gen.model, estMs: null, state: 'pending' }; run.steps.splice(run.steps.indexOf(gen), 0, load); }
      if (load) Object.assign(load, { state: 'active', t0: now });
      run.current = side;
      break;
    case 'gen':
      if (load?.state === 'active') Object.assign(load, { state: 'done', t1: now });
      if (gen) Object.assign(gen, { state: 'active', t0: now });
      run.gens[side] = newGen(now);
      run.current = side;
      break;
    case 'done':
      if (gen) Object.assign(gen, { state: 'done', t1: now });
      run.current = null;
      break;
    default: { // error | stopped | skipped
      const active = steps.find((s) => s.state === 'active');
      if (active) Object.assign(active, { state: d.stage, t1: now, message: d.message });
      else if (d.stage === 'error' && steps[0]) Object.assign(steps[0], { state: 'error', message: d.message });
      for (const s of steps) if (s.state === 'pending') s.state = d.stage === 'error' ? 'skipped' : d.stage;
      run.current = null;
    }
  }
}

// ---------- live updates ----------
let raf = 0;
function scheduleStream() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    const run = runHere();
    if (!run?.current) return;
    const g = run.gens[run.current];
    const m = g && S.h2h.sides[run.current].messages.find((x) => x.id === g.msgId);
    const el = m && $(`.h2h-col .msg[data-id="${m.id}"]`);
    if (!el || !patchStreaming(el, m, g, rawMode.has(m.id))) R.thread();
    updateRunCard();
    R.scrollBottom();
  });
}
// Keeps elapsed times, load phases and estimates moving between events.
function tick() {
  const run = runHere();
  if (!run) return;
  updateRunCard();
  for (const el of document.querySelectorAll('.h2h-wait[data-side]')) el.replaceWith(waitEl(run, el.dataset.side) || '');
  const g = run.current && run.gens[run.current];
  const el = g?.msgId != null && $(`.h2h-col .msg[data-id="${g.msgId}"]`);
  if (el) refreshLiveIn(el, S.h2h.sides[run.current].messages.find((x) => x.id === g.msgId), g);
}
function updateRunCard() {
  const el = $('#composer .h2h-run');
  const next = S.h2h && runCard();
  if (el && next) el.replaceWith(next);
  else if (el || next) R.composer();
}

// What a step is doing right now: { sub, pct } (pct null = no estimate).
function stepStatus(run, st) {
  const now = Date.now();
  if (st.state === 'error') return { sub: (st.message || 'failed').split('\n')[0], pct: null };
  if (st.state === 'stopped' || st.state === 'skipped') return { sub: st.state, pct: null };
  if (st.kind === 'load') {
    if (st.state === 'pending') return { sub: st.estMs ? `~${fmtMs(st.estMs)} last time` : 'first timed load', pct: 0 };
    if (st.state === 'done') return { sub: `loaded in ${fmtMs(st.t1 - st.t0)}`, pct: 100 };
    const el = now - st.t0;
    const live = S.server.status === 'loading' && S.server.modelPath === st.model;
    const phase = (live && LOAD_PHASES[S.server.phase]) || 'Loading';
    // Estimated from this model's previous load; held short of full until it's actually ready.
    return { sub: `${phase} · ${fmtMs(el)}${st.estMs ? ` of ~${fmtMs(st.estMs)}` : ''}`, pct: st.estMs ? Math.min(95, (el / st.estMs) * 100) : null };
  }
  const g = run.gens[st.side];
  if (st.state === 'pending') return { sub: 'queued', pct: 0 };
  if (st.state === 'done') return { sub: `${fmtNum(g?.n || 0)} tokens in ${fmtMs(st.t1 - st.t0)}`, pct: 100 };
  if (!g) return { sub: 'starting…', pct: null };
  const pr = genProgress(g);
  return { sub: [pr.label, ...pr.stats].filter(Boolean).join(' · '), pct: pr.stage === 'prompt' || g.maxTokens ? pr.pct : null };
}

const badge = (side) => h('span', { class: `side-badge side-${side}` }, L(side));
const STATE_ICON = { done: '✓', error: '!', stopped: '■', skipped: '–' };

function runCard() {
  const live = runHere();
  const run = live || finished.get(S.h2h?.id);
  if (!run?.steps.length) return null;
  const active = run.steps.findIndex((s) => s.state === 'active');
  const failed = run.steps.some((s) => s.state === 'error');
  const stopped = run.steps.some((s) => s.state === 'stopped');
  const head = live ? (active >= 0 ? `Step ${active + 1} of ${run.steps.length}` : 'Starting…')
    : failed ? 'Finished with errors' : stopped ? 'Stopped' : 'Both replies are in';
  return h('div', { class: `h2h-run ${live ? 'live' : ''}` },
    h('div', { class: 'h2h-run-head' },
      live ? spinner() : h('span', { class: `st ${failed ? 'error' : stopped ? 'stopped' : 'done'}` }, failed ? '!' : stopped ? '■' : '✓'),
      h('b', null, head),
      h('span', { class: 'muted mono' }, `${fmtMs((run.t1 || Date.now()) - run.t0)}${live ? ' elapsed' : ' total'}`),
      h('span', { class: 'grow' }),
      live ? h('span', { class: 'muted', style: { fontSize: '11.5px' } }, 'one model at a time') : h('button', { class: 'icon-btn sm', title: 'Dismiss', onclick: () => { finished.delete(run.id); R.composer(); } }, icon('x', 13))),
    h('div', { class: 'h2h-steps' }, run.steps.map((st) => {
      const { sub, pct } = stepStatus(run, st);
      return h('div', { class: `h2h-step ${st.state}`, title: `${st.kind === 'load' ? 'Load' : 'Reply from'} ${modelLabel(st.model)}${st.message ? `\n\n${st.message}` : ''}` },
        h('div', { class: 'top' }, badge(st.side), h('span', { class: 'lbl' }, st.kind === 'load' ? 'Load' : 'Reply'),
          h('span', { class: 'mdl' }, modelLabel(st.model)), STATE_ICON[st.state] ? h('span', { class: `st ${st.state}` }, STATE_ICON[st.state]) : null),
        h('div', { class: 'sub' }, sub),
        h('span', { class: `pbar ${pct == null && st.state === 'active' ? 'indet' : ''}` }, h('i', { style: { width: `${pct ?? 0}%` } })));
    })));
}

// Placeholder in a column whose side hasn't started writing yet.
function waitEl(run, side) {
  const steps = run.steps.filter((s) => s.side === side);
  if (!steps.length || run.gens[side]?.msgId != null) return null;
  const active = steps.find((s) => s.state === 'active');
  let text, busy = true;
  if (active) text = active.kind === 'load' ? `Loading ${modelLabel(active.model)} · ${stepStatus(run, active).sub}` : 'Sending the prompt…';
  else if (steps.every((s) => s.state === 'pending')) { text = `Queued: runs after ${L(other(side))} finishes`; busy = false; }
  else return null;
  return h('div', { class: 'h2h-wait', 'data-side': side }, busy ? spinner() : icon('forward', 13), h('span', null, text));
}

// ---------- thread ----------
const rawMode = new Set();

// Rounds line up the two sides by user message: round 0 holds any greeting.
function rounds() {
  const split = (msgs) => {
    const out = [{ user: null, replies: [] }];
    for (const m of msgs) { if (m.role === 'user') out.push({ user: m, replies: [] }); else out.at(-1).replies.push(m); }
    return out;
  };
  const A = split(S.h2h.sides.a.messages), B = split(S.h2h.sides.b.messages);
  return Array.from({ length: Math.max(A.length, B.length) }, (_, i) => ({ i, user: A[i]?.user || B[i]?.user, a: A[i]?.replies || [], b: B[i]?.replies || [] }));
}

function sysLabel(sys) {
  if (sys.mode === 'prompt') return S.prompts.find((p) => p.id === sys.promptId)?.name || 'Saved prompt';
  return { default: 'model default', none: 'none', custom: 'custom' }[sys.mode] || sys.mode;
}
function samplerLabel(cfg, side) {
  if (cfg.samplerMode === 'defaults') return 'model defaults';
  const c = sideChat(cfg, side);
  const n = Object.keys(cleanLayer(c.sampler)).length + Object.keys(c.thinking || {}).length;
  return `${cfg.samplerMode === 'shared' ? 'shared' : 'own'}${n ? ` · ${n} set` : ' · none set'}`;
}

function sideCard(side) {
  const cfg = S.h2h.config, path = cfg[side].model;
  const inf = sideInfo(path)?.info;
  const loaded = path && isLoaded(path);
  return h('div', { class: `h2h-card side-${side}` },
    h('div', { class: 'h2h-card-head' }, badge(side),
      path ? h('button', { class: 'h2h-model', title: `${path}\nClick to change`, onclick: () => pickModel(side) }, h('span', null, modelLabel(path)), icon('chevron', 13))
        : h('button', { class: 'btn sm primary', onclick: () => pickModel(side) }, icon('cube', 13), 'Choose a model')),
    path ? h('div', { class: 'h2h-card-meta' },
      loaded ? h('span', { class: 'chip accent' }, 'loaded') : S.server.status === 'loading' && S.server.modelPath === path ? h('span', { class: 'chip accent' }, 'loading') : null,
      inf?.sizeLabel ? h('span', { class: 'chip' }, inf.sizeLabel) : null,
      inf?.quant ? h('span', { class: 'chip' }, inf.quant) : null,
      inf?.size ? h('span', { class: 'chip' }, fmtBytes(inf.size)) : null) : null,
    h('div', { class: 'h2h-card-set', title: 'Change in the side panel', onclick: openSetup },
      h('span', null, 'System: ', h('b', null, sysLabel(cfg.systemSame ? cfg.system : cfg[side].system))),
      h('span', null, 'Samplers: ', h('b', null, samplerLabel(cfg, side)))));
}

R.h2hThread = () => {
  const el = $('#thread');
  el.className = 'thread h2h';
  const run = runHere();
  const cfg = S.h2h.config;
  const kids = [h('div', { class: 'h2h-setup' }, sideCard('a'), h('div', { class: 'h2h-vs' }, 'vs'), sideCard('b'))];
  if (S.server.status === 'error' && !run) kids.push(h('div', { class: 'note err' }, S.server.error || 'llama-server failed'));
  const rs = rounds();
  const lastI = rs.length - 1;
  for (const r of rs) {
    if (r.i === 0) {
      if (!r.a.length && !r.b.length) continue;
      const same = r.a.length === 1 && r.b.length === 1 && r.a[0].content === r.b[0].content;
      if (same) { kids.push(h('div', { class: 'h2h-greeting' }, replyEl(r.a[0], 'a', { greeting: true, both: true }))); continue; }
    } else kids.push(userEl(r, r.i === lastI));
    kids.push(h('div', { class: 'h2h-row' }, SIDES.map((side) => colEl(r, side, r.i === lastI, run))));
  }
  if (!hasRounds()) {
    const order = runOrder(cfg);
    kids.push(h('div', { class: 'h2h-empty' },
      h('p', null, 'Send a message and both models answer it. Their replies appear side by side.'),
      h('p', { class: 'muted' }, cfg.a.model && cfg.b.model
        ? cfg.a.model === cfg.b.model ? 'Both sides use the same model, so it loads once.' : `They run one at a time: ${L(order[0])} replies first${isLoaded(cfg[order[0]].model) ? ' (it\'s already loaded)' : ''}, then ${L(order[1])} loads and replies.`
        : 'Pick a model for each side to start.')));
  }
  el.replaceChildren(...kids);
};

function userEl(r, last) {
  const m = r.user;
  const busy = !!S.h2hRun;
  const body = h('div', { class: 'body md' });
  fillBody(body, m, false);
  return h('div', { class: 'msg user h2h-user', 'data-id': m.id },
    h('div', { class: 'msg-head', 'data-time': messageTime(m.created) }, h('span', { class: 'who' }, S.settings.userName || 'You'),
      h('div', { class: 'msg-actions' },
        h('button', { class: 'icon-btn', title: 'Copy', onclick: () => copyText(m.content) }, icon('copy', 14)),
        last && !busy ? h('button', { class: 'icon-btn', title: 'Regenerate both replies', onclick: () => runH2H({ sides: SIDES }) }, icon('refresh', 14)) : null,
        last && !busy ? h('button', { class: 'icon-btn', title: 'Delete this round (both replies)', onclick: popRound }, icon('trash', 14)) : null)),
    h('div', { class: 'body-wrap' },
      m.images?.length ? h('div', { class: 'imgs' }, m.images.map((n) => h('img', { src: `/images/${n}`, loading: 'lazy', onclick: () => lightbox(`/images/${n}`) }))) : null,
      body));
}

function colEl(r, side, last, run) {
  const col = h('div', { class: `h2h-col side-${side}` });
  const wait = last && run ? waitEl(run, side) : null;
  if (wait) col.append(wait);
  const msgs = r[side];
  for (const m of msgs) col.append(replyEl(m, side, { greeting: r.i === 0, last: last && m === msgs.at(-1), stale: !!wait }));
  if (!msgs.length && !wait && r.i > 0) {
    const err = last ? finished.get(S.h2h.id)?.steps.find((s) => s.side === side && s.state === 'error') : null;
    col.append(h('div', { class: `h2h-missing ${err ? 'err' : ''}` },
      h('span', { class: 'grow' }, err ? `${L(side)} failed: ${err.message || 'error'}` : 'No reply'),
      last && !S.h2hRun ? h('button', { class: 'btn sm', onclick: () => runH2H({ sides: [side] }) }, icon('refresh', 13), `Run ${L(side)}`) : null));
  }
  return col;
}

function replyEl(m, side, { greeting = false, both = false, last = false, stale = false } = {}) {
  const run = runHere();
  const g = run?.current === side ? run.gens[side] : null;
  const streaming = !!g && g.msgId === m.id;
  const el = h('div', { class: `msg assistant ${stale ? 'stale' : ''}`, 'data-id': m.id });
  const actions = h('div', { class: 'msg-actions' });
  const act = (ic, title, fn) => actions.append(h('button', { class: 'icon-btn', title, onclick: fn }, icon(ic, 14)));
  if (!streaming && !m.draft) {
    act('copy', 'Copy', () => copyText(m.content));
    act('code', rawMode.has(m.id) ? 'Rendered view' : 'Raw text', () => { rawMode.has(m.id) ? rawMode.delete(m.id) : rawMode.add(m.id); R.thread(); });
    if (last && !S.h2hRun) act('refresh', `Regenerate ${L(side)}'s reply`, () => runH2H({ sides: [side] }));
  }
  const model = m.stats?.model || S.h2h.config[side].model;
  el.append(h('div', { class: 'msg-head', 'data-time': messageTime(m.created) },
    both ? [badge('a'), badge('b')] : badge(side),
    h('span', { class: 'who' }, greeting ? 'Greeting' : modelLabel(model) || 'Assistant'),
    both ? h('span', { class: 'chip' }, 'same for both') : null, actions));
  const wrap = h('div', { class: 'body-wrap' });
  if (m.reasoning) wrap.append(thinkEl(m, streaming ? g : null));
  const body = h('div', { class: `body ${rawMode.has(m.id) ? 'raw' : 'md'}` });
  fillBody(body, m, streaming, rawMode.has(m.id));
  wrap.append(body);
  if (streaming) wrap.append(statusLine(g));
  el.append(wrap);
  if (!streaming && !greeting) {
    const speak = S.settings.tts?.enabled && m.content?.trim() ? speakButton(m) : null;
    const f = statsLine(m.stats, speak); if (f) el.append(f);
  }
  return el;
}

async function popRound() {
  if (S.h2hRun) return;
  try {
    const v = await post(`/api/h2h/${S.h2h.id}/pop`);
    S.h2h.sides = v.sides;
    finished.delete(S.h2h.id);
    render('thread', 'composer');
  } catch (e) { toast(e.message, 'error'); }
}

// ---------- composer ----------
const pending = []; // [{ name, url, uploading }]
let draftText = '';

R.h2hComposer = () => {
  const el = $('#composer');
  const cfg = S.h2h.config;
  const run = runHere();
  const ta = h('textarea', {
    rows: 1, placeholder: 'Message both models…', value: draftText,
    oninput: (e) => { draftText = e.target.value; autosize(e.target); },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } },
    onpaste: (e) => {
      const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) { e.preventDefault(); addImages(files); }
    },
  });
  const file = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: (e) => { addImages([...e.target.files]); e.target.value = ''; } });
  // While running, the order is the run's own plan (the loaded model changes underneath it).
  const order = run?.steps.length ? [...new Set(run.steps.map((st) => st.side))] : runOrder(cfg);
  const modeLabel = { defaults: 'Model defaults', shared: 'Same settings', per: 'Per-model settings' }[cfg.samplerMode];
  const box = h('div', { class: 'composer' },
    pending.length ? h('div', { class: 'attach' }, pending.map((img, i) => h('div', { class: `th ${img.uploading ? 'up' : ''}` },
      h('img', { src: img.url }), h('button', { title: 'Remove', onclick: () => { pending.splice(i, 1); R.composer(); } }, icon('x', 11))))) : null,
    ta,
    h('div', { class: 'composer-bar' },
      h('button', { class: 'icon-btn', title: 'Attach image (or paste / drop). Both models get it; one without vision will fail.', onclick: () => file.click() }, icon('image', 17)),
      file,
      h('button', { class: 'think-chip', title: 'System prompt, samplers and thinking for both sides', onclick: openSetup }, icon('gear', 13), modeLabel),
      cfg.a.model && cfg.b.model ? h('div', { class: 'warm', title: 'Models run one at a time. The one already loaded goes first.' },
        cfg.a.model === cfg.b.model ? 'same model on both sides' : [...order.flatMap((s, i) => (i ? ['→', badge(s)] : [badge(s)])), 'one at a time']) : null,
      run
        ? h('button', { class: 'send-btn stop', title: 'Stop', onclick: stopH2H }, icon('stop', 14))
        : h('button', { class: 'send-btn', title: 'Send to both (Enter)', disabled: !!S.h2hRun || !!S.gen, onclick: send }, icon('send', 17))),
  );
  box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('drag'); });
  box.addEventListener('dragleave', () => box.classList.remove('drag'));
  box.addEventListener('drop', (e) => { e.preventDefault(); box.classList.remove('drag'); addImages([...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'))); });
  el.replaceChildren(...[runCard(), box].filter(Boolean));
  autosize(ta);
};
R.h2hDrop = (files) => addImages(files);

async function addImages(files) {
  for (const f of files) {
    const item = { url: URL.createObjectURL(f), uploading: true, name: null };
    pending.push(item);
    R.composer();
    try { item.name = await uploadImage(f); item.uploading = false; } catch (e) { toast(e.message, 'error'); pending.splice(pending.indexOf(item), 1); }
    R.composer();
  }
  R.focusComposer?.();
}

async function send() {
  if (S.h2hRun) return;
  const text = draftText.trim();
  if (pending.some((p) => p.uploading)) return toast('Image still uploading…');
  const images = pending.map((p) => p.name).filter(Boolean);
  if (!text && !images.length) {
    // Empty send: fill in whichever side has no reply to the last message.
    const last = rounds().at(-1);
    const missing = last?.user ? SIDES.filter((s) => !last[s].length) : [];
    if (missing.length) runH2H({ sides: missing });
    return;
  }
  const prevText = draftText, prevImgs = pending.splice(0);
  draftText = '';
  R.composer();
  const ok = await runH2H({ user: { content: text, images } });
  if (!ok) { draftText = prevText; pending.push(...prevImgs); R.composer(); }
}

// ---------- side panel: setup ----------
let perTab = 'a';
const sec = (title, ...kids) => h('div', { class: 'sec' }, h('div', { class: 'sec-title' }, title), ...kids);
const help = (text) => h('div', { class: 'help muted', style: { fontSize: '11.5px', margin: '6px 0 8px' } }, text);
function seg(options, value, onPick) {
  return h('div', { class: 'seg' }, options.map(([v, label]) => h('button', { class: v === value ? 'on' : '', onclick: () => onPick(v) }, label)));
}

// System prompt chooser. `each`: the "Model default" choice means each model's own.
function systemPicker(sys, set, { each = false } = {}) {
  const val = sys.mode === 'prompt' ? `p:${sys.promptId}` : sys.mode;
  const sel = h('select', {
    onchange: (e) => {
      const v = e.target.value;
      set(v.startsWith('p:') ? { ...sys, mode: 'prompt', promptId: +v.slice(2) } : { ...sys, mode: v });
    },
  },
  h('option', { value: 'default', selected: val === 'default' }, each ? 'Model default (each model\'s own)' : 'Model default'),
  h('option', { value: 'none', selected: val === 'none' }, 'None'),
  h('option', { value: 'custom', selected: val === 'custom' }, 'Custom'),
  S.prompts.length ? h('optgroup', { label: 'Saved prompts' }, S.prompts.map((p) => h('option', { value: `p:${p.id}`, selected: val === `p:${p.id}` }, `${p.name}${p.overrides ? ' ⚙' : ''}`))) : null);
  const prompt = sys.mode === 'prompt' ? S.prompts.find((p) => p.id === sys.promptId) : null;
  return [
    h('div', { class: 'field' }, sel),
    sys.mode === 'custom' ? h('textarea', { rows: 5, value: sys.text, placeholder: 'System prompt', oninput: (e) => set({ ...sys, text: e.target.value }, true) }) : null,
    prompt ? h('textarea', { rows: 4, value: promptText(prompt), readOnly: true, style: { opacity: 0.75 } }) : null,
    prompt?.overrides ? h('div', { class: 'note' }, `“${prompt.name}” has its own sampler/thinking overrides. They apply on top of each model's defaults.`) : null,
    prompt ? h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', onclick: () => import('./modals.js').then((m) => m.openPrompts(prompt.id)) }, 'Edit prompt')) : null,
  ];
}

// Inherited values a side's sampler fields fall back to, for placeholders.
function sideBelow(side) {
  const cfg = S.h2h.config, path = cfg[side].model;
  const inf = sideInfo(path);
  const below = {};
  if (!inf || inf.error) return below;
  const base = isLoaded(path) ? { vals: serverDefaults(S.server.props), from: 'server' } : { vals: ggufDefaults(inf.info), from: 'gguf' };
  for (const [k, v] of Object.entries(base.vals)) below[k] = { v, src: base.from };
  const sel = inf.profile?.preset || 'auto';
  const preset = sel === 'none' ? null : (S.presets || []).find((p) => p.id === (sel === 'auto' ? inf.presetMatch : sel));
  const c = sideChat(cfg, side);
  const prompt = c.systemMode === 'prompt' ? S.prompts.find((p) => p.id === c.promptId) : null;
  const t = { mode: 'auto', ...inf.profile?.thinking, ...(prompt?.overrides ? prompt.thinking : {}), ...c.thinking };
  const probe = inf.runtime?.thinking;
  const on = probe && !probe.toggle ? probe.defaultOn : t.mode === 'on' || (t.mode === 'auto' && probe?.defaultOn !== false);
  if (preset) for (const [k, v] of Object.entries(cleanLayer(on ? preset.think : preset.noThink))) below[k] = { v, src: 'preset' };
  for (const [k, v] of Object.entries(cleanLayer(inf.profile?.sampler))) below[k] = { v, src: 'model' };
  if (prompt?.overrides) for (const [k, v] of Object.entries(cleanLayer(prompt.sampler))) below[k] = { v, src: 'prompt' };
  return below;
}
const sideProbe = (side) => sideInfo(S.h2h.config[side].model)?.runtime?.thinking || null;
// For shared settings: what either template accepts (an effort a model lacks is simply not sent to it).
function sharedProbe() {
  const ps = SIDES.map(sideProbe);
  if (ps.some((p) => !p)) return null;
  return { toggle: ps.some((p) => p.toggle), defaultOn: ps.every((p) => p.defaultOn), efforts: [...new Set(ps.flatMap((p) => p.efforts || []))], effortDefault: null, preserve: ps.some((p) => p.preserve) };
}

R.h2hPanel = () => {
  const cfg = S.h2h.config;
  const locked = !!runHere();
  const out = [];
  if (locked) out.push(h('div', { class: 'note warn', style: { marginTop: '12px' } }, 'Running. Settings are locked until both replies are in (or you stop it).'));

  out.push(sec('Models',
    SIDES.map((side) => h('div', { class: 'h2h-pick' }, badge(side),
      h('button', { class: 'btn sm grow', title: cfg[side].model || '', onclick: () => pickModel(side) },
        h('span', { class: 'grow', style: { overflow: 'hidden', textOverflow: 'ellipsis', textAlign: 'left' } }, cfg[side].model ? modelLabel(cfg[side].model) : 'Choose a model…'), icon('chevron', 12)),
      cfg[side].model ? h('button', { class: 'icon-btn sm', title: 'Model settings: context size, load settings, defaults', onclick: () => openModelTab(cfg[side].model) }, icon('gear', 14)) : null)),
    h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', onclick: () => setConfig((c) => { [c.a, c.b] = [c.b, c.a]; }) }, icon('swap', 13), 'Swap A and B')),
    help('Only one model is in memory at a time: the first loads and replies, then the second loads and replies. Whichever is already loaded goes first. Each model loads with its own settings (context size etc., gear icon).')));

  out.push(sec('System prompt',
    h('div', { class: 'field' }, seg([['same', 'Same for both'], ['per', 'Per model']], cfg.systemSame ? 'same' : 'per', (v) => setConfig((c) => { c.systemSame = v === 'same'; }))),
    cfg.systemSame
      ? systemPicker(cfg.system, (sys, typing) => setConfig((c) => { c.system = sys; }, typing ? { rerender: ['thread'] } : undefined), { each: true })
      : SIDES.map((side) => h('div', { class: 'h2h-per' }, h('div', { class: 'field-label' }, badge(side), modelLabel(cfg[side].model) || 'no model'),
        systemPicker(cfg[side].system, (sys, typing) => setConfig((c) => { c[side].system = sys; }, typing ? { rerender: ['thread'] } : undefined)))),
    cfg.systemSame && cfg.system.mode === 'default' ? help('Each model uses the default system prompt from its own Model tab (none if it has none).') : null));

  const mode = cfg.samplerMode;
  const body = [];
  if (mode === 'defaults') {
    body.push(help('Each model uses its own recommended preset and model defaults for samplers and thinking, plus the saved prompt\'s overrides if it has any. This is the fairest "as each model is meant to be run" comparison.'));
  } else if (mode === 'shared') {
    body.push(help('These apply to both models, on top of each model\'s own defaults. Leave a field blank to keep each model\'s own value; fill it in to make them match.'));
    body.push(h('div', { class: 'sec-title', style: { marginTop: '6px' } }, 'Thinking'),
      thinkingEditor(cfg.thinking, { mode: 'default' }, (t) => setConfig((c) => { c.thinking = t; }), { inheritLabel: 'Model', probe: sharedProbe() }),
      h('div', { class: 'sec-title', style: { marginTop: '12px' } }, 'Samplers'),
      samplerEditor(cfg.sampler, {}, (s) => setConfig((c) => { c.sampler = s; })));
  } else {
    const side = perTab;
    const inf = sideInfo(cfg[side].model);
    const c = sideChat(cfg, side);
    const prompt = c.systemMode === 'prompt' ? S.prompts.find((p) => p.id === c.promptId) : null;
    const belowT = { mode: 'auto', ...inf?.profile?.thinking, ...(prompt?.overrides ? prompt.thinking : {}) };
    body.push(help('Each model gets its own overrides, on top of its own defaults. Blank fields show (and keep) what that model would use.'),
      h('div', { class: 'h2h-tabs' }, SIDES.map((s) => h('button', { class: s === side ? 'on' : '', title: cfg[s].model || '', onclick: () => { perTab = s; R.panel(); } },
        badge(s), h('span', null, modelLabel(cfg[s].model) || 'no model')))),
      h('div', { class: 'btn-row', style: { margin: '6px 0 12px' } },
        h('button', { class: 'btn sm', title: `Replace ${L(other(side))}'s overrides with ${L(side)}'s`, onclick: () => setConfig((cf) => { cf[other(side)].sampler = { ...cf[side].sampler }; cf[other(side)].thinking = { ...cf[side].thinking }; }) }, `Copy ${L(side)}'s settings to ${L(other(side))}`)),
      h('div', { class: 'sec-title' }, 'Thinking'),
      thinkingEditor(cfg[side].thinking, belowT, (t) => setConfig((cf) => { cf[side].thinking = t; }), { inheritLabel: 'Model', probe: sideProbe(side) }),
      h('div', { class: 'sec-title', style: { marginTop: '12px' } }, 'Samplers'),
      samplerEditor(cfg[side].sampler, sideBelow(side), (s) => setConfig((cf) => { cf[side].sampler = s; })));
  }
  out.push(sec('Samplers & thinking',
    h('div', { class: 'field' }, seg([['defaults', 'Model defaults'], ['shared', 'Same for both'], ['per', 'Per model']], mode, (v) => setConfig((c) => { c.samplerMode = v; }))),
    body));
  const wrap = h('div', { class: locked ? 'h2h-locked' : '' }, out);
  return wrap;
};
