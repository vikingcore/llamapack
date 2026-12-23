import { characterFor, userFor } from './roleplay.js';
import { get, post, patch, del, stream, uploadImage } from './api.js';
import { h, $, icon, spinner, genDot, fmtNum, fmtCtx, messageTime, relTime, modelLabel, toast, copyText, autosize } from './dom.js';
import { fmtPct, LOAD_PHASES, statsLine, thinkEl, statusLine, fillBody, patchStreaming, refreshLiveIn, lightbox } from './parts.js';
import {
  S, R, render, renderAll, lsGet, lsSet, nextChatModel, characterChat, probe, resolve, thinkingEffective, thinkingCycle,
  openChat, newChat, ensureChat, updateChat, flushChat, deleteChat, refreshChats, refreshPrompts, refreshAgents,
  loadProfile, schedulePrewarm, unloadModel, setServer, rememberForModel,
} from './state.js';
import './panel.js';
import { themePicker } from './themes.js';
import { openModelPicker, openPrompts, openSettings, openLog, modal } from './modals.js';
import { speakButton } from './tts.js';
import { newH2H, openH2H } from './h2h.js';
import { newRoom, openRoom, renameRoom, setRoomDefaults } from './room.js';
import { openAgents, avatar } from './agents.js';
import { toolCallsEl, toolStage, toolLabel } from './toolcalls.js';

const app = $('#app');

// Character starts use the same chat interface and inference path as ordinary chats.
function startCharacterPrompt(p) {
  newChat({ title: p.name, systemMode: 'prompt', promptId: p.id });
  S.panelOpen = true; S.panelTab = 'chat'; R.panel(); closeMobileSidebar();
}
R.startAgentChat = async (a) => {
  if (S.gen || S.h2hRun || S.roomRun) return toast('Stop the active generation before starting an agent chat');
  await flushChat();
  const overrides = { sampler: structuredClone(a.sampler || {}), thinking: structuredClone(a.thinking || {}) };
  newChat({ title: a.name, systemMode: a.system?.mode || 'none', promptId: a.system?.promptId,
    systemText: a.system?.text || '', ...overrides,
    roleplay: { agentId: a.id, character: { name: a.name, avatar: a.avatar, emoji: a.emoji, color: a.color, voice: a.voice } } });
  S.panelOpen = true; S.panelTab = 'chat'; R.panel(); closeMobileSidebar();
};
async function openCharacterPicker() {
  await Promise.all([refreshPrompts(), refreshAgents()]);
  const characters = S.prompts.filter((p) => p.character?.enabled || p.greeting);
  const choose = (fn) => { picker.close(); fn(); };
  const picker = modal('Chat with a character', h('div', { class: 'character-picker' },
    characters.map((p) => h('button', { class: 'btn character-choice', onclick: () => choose(() => startCharacterPrompt(p)) }, avatar({ ...p.character, name: p.character?.name || p.name }, 36), h('span', null, p.name), h('span', { class: 'muted' }, 'Character card'))),
    S.agents.map((a) => h('button', { class: 'btn character-choice', onclick: () => choose(() => R.startAgentChat(a)) }, avatar(a, 36), h('span', null, a.name), h('span', { class: 'muted' }, 'Saved agent'))),
    !characters.length && !S.agents.length ? h('p', { class: 'muted' }, 'Create a character or import a PNG / JSON character card to get started.') : null,
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn', onclick: () => choose(() => openPrompts()) }, 'Create or import character'),
      h('button', { class: 'btn', onclick: () => choose(() => openAgents()) }, 'Manage agents'))));
}

// ============ sidebar ============
let chatFilter = '';
R.sidebar = () => {
  const el = $('#sidebar');
  const q = chatFilter.toLowerCase();
  const h2hOn = !!S.settings.headToHead;
  const list = S.chats.filter((c) => (h2hOn || c.kind !== 'h2h') && (!q || c.title.toLowerCase().includes(q)));
  const isOpen = (c) => (c.kind === 'h2h' ? S.h2h?.id : c.kind === 'room' ? S.room?.id : S.chat?.id) === c.id;
  const opener = (c) => (c.kind === 'h2h' ? openH2H : c.kind === 'room' ? openRoom : openChat);
  const groups = new Map();
  const day = 86400000, today = new Date().setHours(0, 0, 0, 0);
  for (const c of list) {
    const g = c.updated >= today ? 'Today' : c.updated >= today - day ? 'Yesterday' : c.updated >= today - 7 * day ? 'Previous 7 days' : 'Older';
    (groups.get(g) || groups.set(g, []).get(g)).push(c);
  }
  el.replaceChildren(
    h('div', { class: 'side-head' },
      h('div', { class: 'brand' }, h('span', { class: 'logo' }, 'lp'), 'llamapack'),
      h('button', { class: 'icon-btn', title: 'New room: agents with their own models and prompts chat with each other', onclick: () => { newRoom(); closeMobileSidebar(); } }, icon('users', 17)),
      h2hOn ? h('button', { class: 'icon-btn', title: 'New head to head: one message, two models, side by side', onclick: () => { newH2H(); closeMobileSidebar(); } }, icon('columns', 17)) : null,
      h('button', { class: 'icon-btn', title: 'New chat (⌘⇧O)', onclick: () => { newChat(); closeMobileSidebar(); } }, icon('plus', 18))),
    h('button', { class: 'btn ghost character-start', onclick: openCharacterPicker }, icon('book', 14), 'Chat with a character'),
    h('div', { class: 'side-search' }, icon('search', 14),
      h('input', { type: 'search', placeholder: 'Search chats', value: chatFilter, oninput: (e) => { chatFilter = e.target.value; R.sidebar(); $('.side-search input').focus(); } })),
    h('div', { class: 'chat-list' },
      [...groups].map(([g, cs]) => [
        h('div', { class: 'chat-group' }, g),
        cs.map((c) => h('div', {
          class: `chat-item ${isOpen(c) ? 'active' : ''}`, title: c.kind === 'h2h' ? `Head to head: ${c.title}` : c.kind === 'room' ? `Room: ${c.title}` : c.title,
          onclick: () => { if (!isOpen(c)) opener(c)(c.id); closeMobileSidebar(); },
        },
        S.gen?.chatId === c.id || S.h2hRun?.id === c.id || S.roomRun?.id === c.id ? genDot() : null,
        c.kind === 'h2h' ? h('span', { class: 'vs-badge' }, 'VS') : null,
        c.kind === 'room' ? h('span', { class: 'room-badge', title: 'Room' }, icon('users', 13)) : null,
        h('span', { class: 't' }, c.title),
        h('span', { class: 'when' }, relTime(c.updated)),
        h('button', { class: 'icon-btn', title: 'Duplicate', onclick: async (e) => { e.stopPropagation(); const n = await post(`/api/chats/${c.id}/duplicate`); await refreshChats(); opener(n)(n.id); } }, icon('copy', 13)),
        h('button', { class: 'icon-btn', title: 'Delete', onclick: (e) => { e.stopPropagation(); if (e.shiftKey || confirm(`Delete “${c.title}”?`)) deleteChat(c.id); } }, icon('trash', 13)))),
      ]),
      !list.length ? h('div', { class: 'muted', style: { padding: '14px 10px', fontSize: '12.5px' } }, q ? 'No matches' : 'No chats yet') : null),
    h('div', { class: 'side-foot' },
      h('button', { class: 'btn ghost sm', onclick: () => openPrompts(), title: 'System prompts & character cards' }, icon('book', 14), 'Prompts'),
      h('button', { class: 'btn ghost sm', onclick: () => openAgents(S.room ? { onUse: (a) => R.roomAddAgent(a) } : {}), title: 'Agents: saved characters with an avatar, model and prompt, for chats and rooms' }, icon('users', 14), 'Agents'),
      h('button', { class: 'icon-btn', onclick: openLog, title: 'llama-server log' }, icon('terminal', 15)),
      h('button', { class: 'icon-btn', onclick: openSettings, title: 'Settings' }, icon('gear', 15)),
      h('button', { class: 'icon-btn', title: 'Appearance', 'aria-label': 'Appearance', popovertarget: 'themes' }, icon('palette', 17))),
  );
};
function toggleSidebar() {
  if (matchMedia('(max-width: 760px)').matches) app.classList.toggle('show-sidebar');
  else { app.classList.toggle('no-sidebar'); lsSet('sidebar', app.classList.contains('no-sidebar') ? '0' : '1'); }
}
const closeMobileSidebar = () => app.classList.remove('show-sidebar');

// Keep the picker open across sidebar redraws and reveal the preview on phones.
document.body.append(themePicker);
themePicker.addEventListener('change', closeMobileSidebar);

// ============ topbar ============
// Tokens in the context window right now: live while generating, then the
// latest pre-warm (it reflects edits/deletes), then the last reply's stats.
function ctxUsage() {
  const n = S.server.status === 'ready' ? S.server.props?.nCtx : null;
  const g = S.gen;
  if (g && g.chatId === S.chat?.id && g.progress?.total) return { used: g.progress.total + g.n, n: n || g.nCtx };
  const w = S.warm?.state === 'done' ? S.warm.info : null;
  if (w?.promptN != null) return { used: (w.cacheN || 0) + w.promptN, n };
  for (let i = S.messages.length - 1; i >= 0; i--) {
    const st = S.messages[i].stats;
    if (st && st.promptN != null) return { used: (st.cacheN || 0) + (st.promptN || 0) + (st.predictedN || 0), n: n || st.nCtx };
  }
  return { used: 0, n };
}
function ctxMeter() {
  if (S.h2h || S.room) return null; // each side's / agent's replies show their own context use
  const { used, n } = ctxUsage();
  if (!n) return null;
  const pct = Math.min(100, (used / n) * 100);
  return h('div', { class: `ctx-meter ${pct > 90 ? 'hot' : pct > 75 ? 'high' : ''}`, title: `Context: ${used.toLocaleString()} of ${n.toLocaleString()} tokens used, ${Math.max(0, n - used).toLocaleString()} left` },
    h('div', { class: 'bar' }, h('i', { style: { width: `${pct}%` } })),
    h('span', { class: 'abs' }, `${fmtNum(used)} / ${fmtCtx(n)}`), h('span', null, fmtPct(pct)));
}
// Refresh the meter in place so a hovered tooltip survives live updates.
function updateCtxMeter() {
  const el = $('#topbar .ctx-meter'), next = ctxMeter();
  if (!el || !next) { if (el || next) R.topbar(); return; }
  el.className = next.className; el.title = next.title; el.replaceChildren(...next.childNodes);
}
function loadStatus(s) {
  const secs = Math.max(0, Math.floor((Date.now() - (s.startedAt || Date.now())) / 1000));
  return `${LOAD_PHASES[s.phase] || 'Loading'}… ${secs}s`;
}
// While a model loads, tick the phase/elapsed text in place (a full re-render
// would restart the progress bar and drop a hovered tooltip).
let loadTimer = null;
function updateLoadStatus() {
  const btn = $('#topbar .model-btn'), sub = btn?.querySelector('.sub');
  if (S.server.status !== 'loading' || !sub) return;
  sub.textContent = loadStatus(S.server);
  btn.title = `${sub.textContent}\n${S.server.modelPath}`;
}
function syncLoadTimer() {
  if (S.server.status === 'loading') loadTimer ??= setInterval(updateLoadStatus, 1000);
  else if (loadTimer) { clearInterval(loadTimer); loadTimer = null; }
}
R.topbar = () => {
  const s = S.server;
  const loading = s.status === 'loading';
  const label = s.modelPath ? modelLabel(s.modelPath) : 'Select a model to load';
  const sub = loading ? loadStatus(s) : s.status === 'ready' ? `${fmtCtx(s.props?.nCtx || s.load?.ctx || 0)} ctx${s.mmproj ? ' · vision' : ''}` : s.status === 'error' ? 'failed' : '';
  $('#topbar').replaceChildren(
    h('div', { class: 'top-left' },
      h('button', { class: 'icon-btn', title: 'Toggle sidebar', onclick: toggleSidebar }, icon('sidebar', 17)),
      S.chat || S.h2h || S.room ? h('span', { class: 'chat-title', title: 'Double-click to rename', ondblclick: renameChat }, (S.h2h || S.room || S.chat).title) : null),
    h('button', { class: `model-btn ${s.modelPath ? '' : 'empty'} ${loading ? 'loading' : ''}`, onclick: openModelPicker, title: loading ? `${sub}\n${s.modelPath}` : s.modelPath || 'Choose a model (⌘K)' },
      loading ? spinner() : h('span', { class: `dot ${s.status}` }),
      h('span', { class: 'name' }, label),
      sub ? h('span', { class: 'sub' }, sub) : null,
      icon('chevron', 14)),
    h('div', { class: 'top-right' },
      ctxMeter(),
      s.status === 'ready' || loading ? h('button', { class: 'icon-btn', title: loading ? 'Cancel loading' : 'Eject model', onclick: unloadModel }, icon('eject', 16)) : null,
      h('button', { class: `icon-btn ${S.panelOpen ? 'active' : ''}`, title: 'Settings panel', onclick: togglePanel }, icon('panel', 17))),
    loading ? h('div', { class: 'load-bar', role: 'progressbar', 'aria-label': 'Loading model' }) : '',
  );
  syncLoadTimer();
};
function togglePanel() { S.panelOpen = !S.panelOpen; lsSet('panelOpen', S.panelOpen ? '1' : '0'); render('panel', 'topbar'); }
async function renameChat() {
  const ses = S.h2h || S.room || S.chat;
  const t = prompt(S.h2h ? 'Rename head to head' : S.room ? 'Rename room' : 'Rename chat', ses.title);
  if (!t?.trim()) return;
  if (S.room) { await renameRoom(t.trim()); R.topbar(); }
  else if (!ses.id) return;
  else if (S.h2h) { await patch(`/api/h2h/${ses.id}`, { title: t.trim() }); ses.title = t.trim(); R.topbar(); }
  else updateChat({ title: t.trim() }, { rerender: ['topbar'] });
  const c = S.chats.find((x) => x.id === ses.id); if (c) c.title = t.trim();
  R.sidebar();
}

// ============ thread ============
// Follow new output only while the reader is at the bottom. Any upward scroll
// (wheel, trackpad, scrollbar, keys) detaches immediately, however small;
// scrolling back down to the bottom re-attaches.
const scroller = $('#scroller');
let stick = true, lastTop = 0;
scroller.addEventListener('wheel', (e) => { if (e.deltaY < 0 && scroller.scrollTop > 0) stick = false; }, { passive: true });
scroller.addEventListener('scroll', () => {
  const top = scroller.scrollTop, dist = scroller.scrollHeight - top - scroller.clientHeight;
  // dist > 2 ignores the clamp when content shrinks (e.g. thinking collapses) while at the bottom.
  if (top < lastTop && dist > 2) stick = false;
  else if (top > lastTop && dist < 32) stick = true;
  lastTop = top;
});
R.scrollBottom = (force) => {
  if (force) stick = true;
  if (!stick) return;
  scroller.scrollTop = scroller.scrollHeight;
  lastTop = scroller.scrollTop; // so our own scroll event isn't read as the reader moving
};

const rawMode = new Set();
const editing = new Set();

R.thread = () => {
  if (S.h2h) return R.h2hThread();
  if (S.room) return R.roomThread();
  const el = $('#thread');
  el.className = 'thread';
  if (!S.chat) { el.replaceChildren(); return; }
  const r = resolve();
  const kids = [];
  const s = S.server;
  if (!characterChat() && S.chat.modelPath && S.chat.modelPath !== s.modelPath && s.status !== 'loading') {
    kids.push(h('div', { class: 'banner warn' }, icon('cube', 15),
      h('span', { class: 'grow' }, 'This chat last used ', h('b', null, modelLabel(S.chat.modelPath))),
      h('button', { class: 'btn sm', onclick: () => import('./state.js').then((m) => m.loadModel(S.chat.modelPath)) }, 'Load it')));
  }
  if (s.status === 'error') kids.push(h('div', { class: 'note err' }, s.error || 'llama-server failed'));
  const modeLabel = { default: 'Model default', none: 'None', custom: 'Custom', prompt: r.prompt?.name || 'Saved prompt' }[S.chat.systemMode];
  kids.push(h('div', { class: 'sys-chip', onclick: () => { S.panelOpen = true; S.panelTab = 'chat'; render('panel', 'topbar'); } },
    icon('book', 14), h('span', { class: 'lbl' }, `System · ${modeLabel}`),
    h('span', { class: 'txt' }, r.system.trim() ? r.system.slice(0, 200) : 'no system prompt'),
    r.prompt?.overrides ? h('span', { class: 'chip accent' }, 'overrides') : null));

  if (!S.messages.length) kids.push(emptyState());
  // 'tool' messages (tool results) show inside their call's card, not on their own.
  const shown = S.messages.filter((m) => m.role !== 'tool');
  shown.forEach((m, i) => kids.push(msgEl(m, shown[i - 1], i === shown.length - 1)));
  el.replaceChildren(...kids);
};

function emptyState() {
  const s = S.server;
  if (characterChat()) {
    const model = nextChatModel();
    return h('div', { class: 'empty-state' },
      h('h2', null, characterFor(S.chat, resolve().prompt)?.name || S.chat.title),
      model ? h('p', null, `Replies use ${modelLabel(model)}.`)
        : h('button', { class: 'btn primary', onclick: openModelPicker }, icon('cube', 15), 'Load a model'));
  }
  return h('div', { class: 'empty-state' },
    h('h2', null, s.status === 'ready' ? modelLabel(s.modelPath) : s.status === 'loading' ? 'Loading model…' : 'No model loaded'),
    s.status !== 'ready' ? h('p', null, 'Pick a GGUF to start. Everything else is optional.') : null,
    s.status !== 'ready' && s.status !== 'loading' ? h('button', { class: 'btn primary', onclick: openModelPicker }, icon('cube', 15), 'Choose a model') : null,
    h('button', { class: 'btn', onclick: openCharacterPicker }, icon('book', 15), 'Chat with a character'),
    h('div', null, h('div', { class: 'keys' },
      h('kbd', null, '⌘K'), h('span', null, 'Model picker'),
      h('kbd', null, '⌘⇧O'), h('span', null, 'New chat'),
      h('kbd', null, '⇧⏎'), h('span', null, 'New line'))));
}


// `prev`: the message shown above this one; `last`: this is the bottom one.
function msgEl(m, prev, last) {
  const isUser = m.role === 'user';
  const character = characterFor(S.chat, resolve().prompt);
  const quiet = !!S.chat?.roleplay?.quiet;
  const streaming = S.gen && S.gen.msgId === m.id;
  // An answer that carries on from tool results reads as part of the same reply.
  const cont = !isUser && prev?.role === 'assistant' && prev.tool?.calls?.length;
  const el = h('div', { class: `msg ${m.role} ${m.tool?.calls?.length ? 'calls' : ''} ${cont ? 'cont' : ''}`, 'data-id': m.id });
  const actions = h('div', { class: 'msg-actions' });
  const act = (ic, title, fn) => actions.append(h('button', { class: 'icon-btn', title, onclick: fn }, icon(ic, 14)));
  if (!streaming && !m.draft) {
    act('copy', 'Copy', () => copyText(m.content));
    act('edit', 'Edit', () => { editing.add(m.id); R.thread(); });
    if (!isUser) act('code', rawMode.has(m.id) ? 'Rendered view' : 'Raw text', () => { rawMode.has(m.id) ? rawMode.delete(m.id) : rawMode.add(m.id); R.thread(); });
    if (isUser) act('refresh', 'Resend from here (drops later messages)', () => resendFrom(m));
    if (!isUser && last) {
      act('forward', 'Continue generating', () => generate({ mode: 'continue' }));
      act('refresh', 'Regenerate', () => generate({ mode: 'regenerate' }));
    }
    act('trash', 'Delete message', () => deleteMessage(m));
  }
  const who = isUser ? userFor(S.chat, S.settings.userName || 'You') : character?.name || modelLabel(m.stats?.model) || 'Assistant';
  el.append(h('div', { class: 'msg-head', 'data-time': messageTime(m.created) }, !isUser && character ? avatar(character, 28) : null, h('span', { class: 'who' }, who), m.draft ? h('span', { class: 'chip' }, 'greeting') : null, actions));

  const details = quiet && !isUser ? h('details', { class: 'reply-details' }, h('summary', null, 'Reply details')) : null;
  const wrap = h('div', { class: 'body-wrap' });
  if (m.images?.length) wrap.append(h('div', { class: 'imgs' }, m.images.map((n) => h('img', { src: `/images/${n}`, loading: 'lazy', onclick: () => lightbox(`/images/${n}`) }))));
  if (editing.has(m.id)) {
    const ta = h('textarea', { value: m.content, oninput: (e) => autosize(e.target, 600) });
    const think = !isUser && m.reasoning ? h('textarea', { value: m.reasoning, style: { minHeight: '60px', marginBottom: '6px', fontSize: '12.5px' }, placeholder: 'Thinking' }) : null;
    wrap.append(h('div', { class: 'edit-box' }, think, ta, h('div', { class: 'row' },
      h('button', { class: 'btn sm ghost', onclick: () => { editing.delete(m.id); R.thread(); } }, 'Cancel'),
      isUser ? h('button', { class: 'btn sm', onclick: () => saveEdit(m, ta.value, think?.value, true) }, 'Save & resend') : null,
      h('button', { class: 'btn sm primary', onclick: () => saveEdit(m, ta.value, think?.value) }, 'Save'))));
    requestAnimationFrame(() => { autosize(ta, 600); ta.focus(); });
  } else {
    if (m.reasoning || (streaming && S.gen.thinking)) (details || wrap).append(thinkEl(m, streaming ? S.gen : null));
    const body = h('div', { class: `body ${rawMode.has(m.id) ? 'raw' : 'md'}` });
    fillBody(body, m, streaming, rawMode.has(m.id));
    wrap.append(body);
    if (m.tool?.calls?.length) wrap.append(toolCallsEl(m, streaming));
    if (streaming) {
      (details || wrap).append(statusLine(S.gen));
      if (details) wrap.append(h('div', { class: 'quiet-progress', role: 'status' }, 'Replying…'));
    }
  }
  el.append(wrap);
  if (details) el.append(details);
  if (!isUser && !streaming) {
    const speak = S.settings.tts?.enabled && m.content?.trim() && !editing.has(m.id) ? speakButton(m, { voice: character?.voice }) : null;
    const f = statsLine(m.stats, details ? null : speak);
    if (details) {
      if (speak) el.append(h('div', { class: 'msg-foot' }, speak));
      if (f) details.append(f);
      if (m.stats?.finish && ['error', 'stopped', 'length'].includes(m.stats.finish)) el.append(h('div', { class: 'msg-foot' }, m.stats.finish === 'length' ? 'hit max tokens' : m.stats.finish));
    } else if (f) el.append(f);
    if (m.alternatives?.count > 1) el.append(alternativeControls(m, last));
  }
  return el;
}




function alternativeControls(m, last) {
  const a = m.alternatives;
  const choose = async (index) => {
    if (S.gen) return;
    if (!last && !confirm('Use this alternative and remove all later messages? Duplicate this chat first if you want to keep that continuation.')) return;
    const chatId = S.chat.id;
    try {
      await flushChat();
      const r = await post(`/api/chats/${chatId}/alternative`, { anchor: a.anchor, index, truncate: !last });
      if (S.chat?.id === chatId) { S.messages = r.messages; render('thread', 'topbar'); schedulePrewarm(); }
    } catch (e) { toast(e.message, 'error'); }
  };
  return h('div', { class: 'reply-alternatives', 'aria-label': 'Reply alternatives' },
    h('button', { class: 'btn sm ghost', title: 'Previous reply', 'aria-label': 'Previous reply', disabled: !!S.gen || a.selected === 0, onclick: () => choose(a.selected - 1) }, '‹'),
    h('span', null, `${a.selected + 1} / ${a.count}`),
    h('button', { class: 'btn sm ghost', title: 'Next reply', 'aria-label': 'Next reply', disabled: !!S.gen || a.selected === a.count - 1, onclick: () => choose(a.selected + 1) }, '›'));
}

// Cheap per-tick refresh of everything that shows live numbers.
function refreshLive() {
  const g = S.gen;
  if (!g || S.chat?.id !== g.chatId) return;
  const el = g.msgId != null && $(`.msg[data-id="${g.msgId}"]`);
  if (el) refreshLiveIn(el, S.messages.find((x) => x.id === g.msgId), g);
  updateCtxMeter();
}

// Efficient streaming update: only touch the streaming message's nodes.
let raf = 0;
function scheduleStreamRender() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    if (!S.gen || S.chat?.id !== S.gen.chatId) return;
    const m = S.messages.find((x) => x.id === S.gen.msgId);
    const el = m && $(`.msg[data-id="${m.id}"]`);
    if (!el || !patchStreaming(el, m, S.gen, rawMode.has(m.id))) { R.thread(); R.scrollBottom(); return; }
    updateCtxMeter();
    R.scrollBottom();
  });
}


$('#thread').addEventListener('click', (e) => {
  const b = e.target.closest('.code-copy');
  if (b) copyText(b.closest('.code').querySelector('code').textContent);
});

// ============ message ops ============
async function saveEdit(m, content, reasoning, resend = false) {
  editing.delete(m.id);
  const body = { content };
  if (reasoning !== undefined) body.reasoning = reasoning;
  const saved = await patch(`/api/messages/${m.id}`, body);
  Object.assign(m, saved);
  if (resend) return resendFrom(m);
  R.thread();
  schedulePrewarm();
}
async function deleteMessage(m) {
  await del(`/api/messages/${m.id}`);
  const gone = new Set([m]);
  if (m.tool?.calls?.length) for (let i = S.messages.indexOf(m) + 1; S.messages[i]?.role === 'tool'; i++) gone.add(S.messages[i]);
  S.messages = S.messages.filter((x) => !gone.has(x));
  try { const r = await get(`/api/chats/${S.chat.id}`); S.messages = r.messages; } catch {}
  R.thread(); R.topbar();
  schedulePrewarm();
}
async function resendFrom(m) {
  if (S.gen) return;
  const r = await post(`/api/chats/${S.chat.id}/truncate`, { after: m.id });
  S.messages = r.messages;
  R.thread();
  generate({ mode: 'regenerate' });
}

// ============ generation ============
async function generate(body) {
  if (S.gen) return;
  if (S.h2hRun) { toast('Head to head is running. Stop it first.'); return false; }
  if (S.roomRun) { toast('A room is running. Stop it first.'); return false; }
  if (characterChat() ? !nextChatModel() : S.server.status !== 'ready') {
    toast(S.server.status === 'loading' ? 'Model is still loading…' : 'Load a model first');
    if (S.server.status !== 'loading') openModelPicker();
    return false;
  }
  await ensureChat();
  if (!(await flushChat())) return false;
  rememberForModel(); // what this model ran with last, for next time it's picked
  const chatId = S.chat.id;
  const gen = S.gen = {
    chatId, ctrl: new AbortController(), msgId: null, progress: null, thinking: thinkingEffective() !== false,
    t0: Date.now(), firstAt: 0, contentAt: 0, n: 0, thinkN: 0, tps: null, phase: null, maxTokens: null, nCtx: null,
    content: '', reasoning: '', // the reply so far; reopening the chat swaps in fresh message objects, so it lives here
  };
  S.warm = null;
  render('composer', 'sidebar');
  const here = () => S.chat?.id === chatId;
  const target = () => (here() && gen.msgId != null ? S.messages.find((x) => x.id === gen.msgId) : null);
  let userSaved = false;
  const ticker = setInterval(refreshLive, 250); // keeps elapsed time moving between tokens
  try {
    await stream(`/api/chats/${chatId}/generate`, body, (ev) => {
      const d = ev.data;
      switch (ev.type) {
        case 'user':
          userSaved = true;
          if (here()) { S.messages.push(d); R.thread(); R.scrollBottom(true); }
          break;
        case 'chat': {
          if (here()) Object.assign(S.chat, d);
          const c = S.chats.find((x) => x.id === d.id); if (c) c.title = d.title;
          render('sidebar', 'topbar');
          break;
        }
        case 'start':
          // A reply that uses tools streams one message per round: reset the live numbers for each.
          Object.assign(gen, { msgId: d.id, maxTokens: d.maxTokens, nCtx: d.nCtx, content: d.content || '', reasoning: d.reasoning || '',
            t0: Date.now(), firstAt: 0, contentAt: 0, n: 0, thinkN: 0, tps: null, phase: null, progress: null, tc: null, toolStage: null });
          if (here()) {
            if (d.mode === 'regenerate') while (['assistant', 'tool'].includes(S.messages.at(-1)?.role)) S.messages.pop();
            const m = target();
            if (m) Object.assign(m, { content: gen.content, reasoning: gen.reasoning });
            else S.messages.push({ id: d.id, role: 'assistant', content: gen.content, reasoning: gen.reasoning, images: [] });
            R.thread(); R.scrollBottom(true);
          }
          break;
        case 'progress':
          gen.progress = d;
          scheduleStreamRender();
          break;
        case 'delta': {
          const now = Date.now();
          gen.firstAt ||= now;
          gen.n = d.n ?? gen.n + 1; gen.tps = d.tps;
          if (d.r) { gen.thinkN++; gen.phase = 'think'; gen.reasoning += d.r; }
          if (d.c) { gen.contentAt ||= now; gen.phase = 'answer'; gen.content += d.c; }
          if (d.tc) { gen.contentAt ||= now; gen.phase = 'tool'; gen.tc = d.tc; }
          const m = target();
          if (m) { m.content = gen.content; m.reasoning = gen.reasoning; if (gen.tc) m.tool = { calls: gen.tc }; }
          scheduleStreamRender();
          break;
        }
        case 'tool': { // a call's status changed: waiting for approval, running, done…
          gen.toolStage = toolStage(d.tool.calls);
          const m = here() && S.messages.find((x) => x.id === d.id);
          if (m) { m.tool = d.tool; R.thread(); R.scrollBottom(); }
          break;
        }
        case 'toolResult':
          if (here()) { S.messages.push(d); R.thread(); R.scrollBottom(); }
          break;
        case 'done': {
          const m = target();
          if (m) Object.assign(m, d);
          break;
        }
        case 'removed':
          if (here()) S.messages = S.messages.filter((x) => x.id !== d.id);
          break;
        case 'error':
          toast(d.message, 'error');
          break;
      }
    }, gen.ctrl.signal);
  } catch (e) {
    if (e.name !== 'AbortError') toast(e.message, 'error');
    else if (gen.msgId != null) { // aborted: fetch the saved partial
      setTimeout(async () => { if (here()) { const r = await get(`/api/chats/${chatId}`); S.messages = r.messages; R.thread(); R.topbar(); } }, 150);
    }
  } finally {
    clearInterval(ticker);
    S.gen = null;
    if (here()) {
      try { const r = await get(`/api/chats/${chatId}`); if (here()) S.messages = r.messages; } catch {}
    }
    if (here()) { R.thread(); R.scrollBottom(); }
    render('composer', 'topbar');
    refreshChats();
  }
  return !body.user || userSaved;
}
function stopGeneration() {
  if (!S.gen) return;
  S.gen.ctrl.abort();
  post(`/api/chats/${S.gen.chatId}/stop`).catch(() => {});
}

// ============ composer ============
const pending = []; // [{ name, url, uploading }]
let draftText = '';

R.focusComposer = () => $('#composer textarea')?.focus();
// Every redraw replaces the textarea, so carry focus and the caret over to the
// new one; otherwise sending (or any state change mid-typing) drops focus.
R.composer = () => {
  const old = $('#composer textarea');
  const had = old && document.activeElement === old;
  const sel = had ? [old.selectionStart, old.selectionEnd] : null;
  if (S.h2h) R.h2hComposer();
  else if (S.room) R.roomComposer();
  else chatComposer();
  const ta = $('#composer textarea');
  if (had && ta && ta !== old) {
    ta.focus({ preventScroll: true });
    const n = ta.value.length;
    ta.setSelectionRange(Math.min(sel[0], n), Math.min(sel[1], n));
  }
};
// Clicking a composer button (send, stop, think…) shouldn't pull focus out of the textarea.
$('#composer').addEventListener('mousedown', (e) => {
  if (e.target.closest('button') && document.activeElement?.matches('#composer textarea')) e.preventDefault();
});
function chatComposer() {
  const el = $('#composer');
  const ta = h('textarea', {
    rows: 1, placeholder: (characterChat() ? nextChatModel() : S.server.status === 'ready') ? 'Message…' : 'Message… (load a model to send)', value: draftText,
    oninput: (e) => { draftText = e.target.value; autosize(e.target); },
    onkeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
    },
    onpaste: (e) => {
      const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) { e.preventDefault(); addImages(files); }
    },
  });
  const file = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: (e) => { addImages([...e.target.files]); e.target.value = ''; } });
  const w = S.warm;
  const vision = S.server.status === 'ready' && S.server.props?.modalities?.vision;
  const box = h('div', { class: 'composer' },
    pending.length ? h('div', { class: 'attach' }, pending.map((img, i) => h('div', { class: `th ${img.uploading ? 'up' : ''}` },
      h('img', { src: img.url }), h('button', { title: 'Remove', onclick: () => { pending.splice(i, 1); R.composer(); } }, icon('x', 11))))) : null,
    ta,
    h('div', { class: 'composer-bar' },
      h('button', { class: 'icon-btn', title: vision ? 'Attach image (or paste / drop)' : 'Attach image — the loaded model has no vision projector', onclick: () => file.click() }, icon('image', 17)),
      file,
      thinkingChip(),
      toolsChip(),
      h('div', { class: 'warm', title: 'Prompt cache pre-warm: system prompt + history are processed before you hit send' },
        w?.state === 'running' ? [spinner(), 'warming cache…'] :
        w?.state === 'done' ? [h('span', { class: 'ok' }, '●'), `prefix warm · ${fmtNum((w.info.cacheN || 0) + (w.info.promptN || 0))} tok${w.info.promptN > 2 ? ` (${fmtNum(w.info.promptN)} new, ${Math.round(w.info.promptMs)}ms)` : ''}`] :
        w?.state === 'error' ? [h('span', { style: { color: 'var(--err)' } }, '●'), w.info.error] : null),
      S.gen && S.gen.chatId === S.chat?.id
        ? h('button', { class: 'send-btn stop', title: 'Stop', onclick: stopGeneration }, icon('stop', 14))
        : h('button', { class: 'send-btn', title: 'Send (Enter)', disabled: !!S.gen, onclick: send }, icon('send', 17))),
  );
  box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('drag'); });
  box.addEventListener('dragleave', () => box.classList.remove('drag'));
  box.addEventListener('drop', (e) => { e.preventDefault(); box.classList.remove('drag'); addImages([...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'))); });
  el.replaceChildren(box);
  autosize(ta);
}

function thinkingChip() {
  if (!S.chat) return null;
  const p = probe();
  const t = resolve().thinking;
  const cycle = thinkingCycle(p, t, S.chat.thinking);
  if (!cycle) return null;
  const { current, choices, thinking } = cycle;
  const on = thinkingEffective(t);
  const auto = !p ? '' : p.toggle && !p.defaultOn ? 'off' : p.effortDefault || (p.toggle ? 'on' : '');
  const hint = auto ? ` (${auto})` : '';
  return h('button', {
    class: `think-chip thinking-cycle ${on ? 'on' : ''}`,
    title: `Click to cycle thinking for this chat: ${choices.join(' → ')}${auto ? `\nAuto uses ${auto}.` : ''}`,
    'aria-label': `Thinking: ${current}${current === 'auto' ? hint : ''}. Cycle thinking effort`,
    onclick: (e) => {
      const focused = document.activeElement === e.currentTarget;
      updateChat({ thinking });
      if (focused) $('#composer .thinking-cycle')?.focus({ preventScroll: true });
    },
  }, icon('brain', 14), h('span', { class: 'cycle-label' },
    choices.map(choice => h('span', { class: choice === current ? 'selected' : '' },
      'Think: ', choice, choice === 'auto' && hint && h('span', { class: 'auto-hint' }, hint))),
    !choices.includes(current) && h('span', { class: 'selected' }, 'Think: ', current)));
}

// Tools on/off for this chat; shown once any tool is switched on in Settings.
function toolsChip() {
  const names = Object.keys(S.settings.tools?.on || {}).filter((n) => S.settings.tools.on[n]);
  if (!names.length || !S.chat) return null;
  const on = !!S.chat.tools;
  const caps = S.server.status === 'ready' ? S.server.props?.caps : null;
  const warn = caps && !caps.supports_tools ? '\n\nThis model\'s chat template doesn\'t mention tools. llama-server falls back to a generic format, which may work poorly.' : '';
  return h('button', {
    class: `think-chip ${on ? 'on' : ''}`, title: `Tools for this chat: ${on ? 'on' : 'off'} (click to switch). Choose tools in Settings → Tools.\n${names.map(toolLabel).join(', ')}${warn}`,
    onclick: () => updateChat({ tools: !on }),
  }, icon('wrench', 14), on ? `Tools · ${names.length}${warn ? ' ⚠' : ''}` : 'Tools: off');
}

async function addImages(files) {
  for (const f of files) {
    const item = { url: URL.createObjectURL(f), uploading: true, name: null };
    pending.push(item);
    R.composer();
    try { item.name = await uploadImage(f); item.uploading = false; } catch (e) { toast(e.message, 'error'); pending.splice(pending.indexOf(item), 1); }
    R.composer();
  }
  R.focusComposer();
}

async function send() {
  if (S.gen) return;
  const text = draftText.trim();
  if (pending.some((p) => p.uploading)) return toast('Image still uploading…');
  const images = pending.map((p) => p.name).filter(Boolean);
  if (!text && !images.length) {
    // Empty send: respond to the last user message / continue the conversation.
    if (S.messages.length && S.messages.at(-1).role === 'user') return generate({ mode: 'regenerate' });
    if (S.messages.at(-1)?.role === 'tool') return generate({ mode: 'continue' }); // answer from the tool results
    return;
  }
  const prevText = draftText, prevImgs = pending.splice(0);
  draftText = '';
  R.composer();
  const ok = await generate({ mode: 'send', user: { content: text, images } });
  if (ok === false) { draftText = prevText; pending.push(...prevImgs); R.composer(); }
}

// Drop anywhere on the chat area.
$('#main').addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
$('#main').addEventListener('drop', (e) => {
  if (e.target.closest('.composer')) return;
  e.preventDefault();
  const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'));
  if (S.h2h) R.h2hDrop(files); else if (!S.room) addImages(files);
});

// ============ keyboard ============
document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); openModelPicker(); }
  else if (mod && e.shiftKey && e.key.toLowerCase() === 'o') { e.preventDefault(); newChat(); }
  else if (mod && e.key === '.') { e.preventDefault(); togglePanel(); }
});

// ============ server events ============
function connectEvents() {
  const es = new EventSource('/api/events');
  es.onmessage = async (e) => {
    const ev = JSON.parse(e.data);
    if (ev.type === 'room') return R.roomEvent(ev);
    if (ev.type !== 'status') return;
    const prev = S.server;
    if (!setServer(ev.server)) return;
    const modelChanged = prev.modelPath !== S.server.modelPath;
    const statusChanged = prev.status !== S.server.status || modelChanged;
    if (statusChanged) R.topbar(); // show the change before the profile fetch below
    else if (prev.phase !== S.server.phase) updateLoadStatus();
    if (S.server.modelPath && modelChanged && S.profilePath !== S.server.modelPath) await loadProfile(S.server.modelPath);
    if (statusChanged) {
      renderAll();
      if (S.server.status === 'ready' && prev.status !== 'ready') { toast(`Loaded in ${(S.server.readyMs / 1000).toFixed(1)}s`); schedulePrewarm(0); }
      if (S.server.status === 'error') toast('llama-server failed to start — see the log', 'error');
    }
  };
  es.onerror = () => {};
}

// ============ boot ============
async function boot() {
  if (lsGet('sidebar', '1') === '0') app.classList.add('no-sidebar');
  const st = await get('/api/state');
  S.settings = st.settings;
  S.server = st.server;
  S.presets = st.presets || [];
  S.tools = st.tools;
  S.roomRun = st.room;
  setRoomDefaults(st);
  await Promise.all([refreshPrompts(), refreshChats(), refreshAgents()]);
  if (S.server.modelPath) await loadProfile(S.server.modelPath);
  const last = +lsGet('lastChat', 0);
  const lastChat = last && S.chats.find((c) => c.id === last);
  if (lastChat?.kind === 'h2h' && S.settings.headToHead) await openH2H(last);
  else if (lastChat?.kind === 'room') await openRoom(last);
  else if (lastChat && lastChat.kind !== 'h2h') await openChat(last);
  else newChat();
  connectEvents();
  if (S.server.status === 'idle' && !S.settings.modelDirs?.length) openSettings();
}
boot().catch((e) => { document.body.textContent = `Failed to start: ${e.message}`; });

export { generate };
