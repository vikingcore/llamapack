// Read a reply aloud: streams Qwen3-TTS audio from /api/tts/speak into Web
// Audio and shows a small draggable player (pause/resume, seek, close).
import { stream } from './api.js';
import { h, $, icon, spinner, toast } from './dom.js';
import { S, lsGet, lsSet } from './state.js';

const GAP_S = 0.3;       // silence between paragraphs
const LEAD_S = 0.04;     // scheduling headroom so a start never lands in the past

let ctx = null;          // one AudioContext for the page, created on first click
let P = null;            // the current player, or null

// ---------- speak buttons (under each reply) ----------
// `voice`: read in this voice instead of the Settings one (a room agent's own; '-' = the model's own voice).
export function speakButton(m, { voice = '' } = {}) {
  const b = h('button', { class: 'speak-btn', 'data-id': m.id, onclick: () => toggle(m, voice) });
  paintButton(b);
  return b;
}
function paintButton(b) {
  const mine = P && String(P.msgId) === b.dataset.id;
  const label = !mine ? 'Speak' : P.error ? 'Speak' : P.paused ? 'Paused' : ended() ? 'Replay' : 'Speaking';
  b.classList.toggle('active', !!mine && !P.error);
  b.title = !mine ? 'Read this reply aloud' : P.paused ? 'Resume' : ended() ? 'Play again' : 'Pause';
  b.replaceChildren(icon(mine && !P.paused && !ended() && !P.error ? 'pause' : 'speaker', 13), label);
}
const paintButtons = () => document.querySelectorAll('.speak-btn').forEach(paintButton);

function toggle(m, voice) {
  if (P && P.msgId === m.id && !P.error) return playPause();
  speak(m, voice);
}

// ---------- playback ----------
// Timeline: segments laid end to end from 0. `anchor` is the AudioContext time
// at which timeline 0 plays, so the playhead is ctx.currentTime - anchor.
const playhead = () => Math.max(0, Math.min(P.total, ctx.currentTime - P.anchor));
const ended = () => P && P.done && playhead() >= P.total - 0.01;

function schedule(seg, from) {
  const src = ctx.createBufferSource();
  src.buffer = seg.buf;
  src.connect(ctx.destination);
  const off = Math.max(0, from - seg.start);
  src.start(Math.max(ctx.currentTime, P.anchor + seg.start + off), off);
  P.sources.add(src);
  src.onended = () => P?.sources.delete(src);
}

function append(buf) {
  const seg = { buf, start: P.total };
  P.segs.push(seg);
  P.total += buf.duration;
  // Generation fell behind playback: resume from here instead of skipping ahead.
  if (ctx.currentTime + LEAD_S > P.anchor + seg.start) P.anchor = ctx.currentTime + LEAD_S - seg.start;
  schedule(seg, seg.start);
}

function seek(t) {
  for (const s of P.sources) { s.onended = null; s.stop(); }
  P.sources.clear();
  t = Math.max(0, Math.min(P.total, t));
  P.anchor = ctx.currentTime + LEAD_S - t;
  for (const seg of P.segs) if (seg.start + seg.buf.duration > t) schedule(seg, t);
  tick();
}

async function playPause() {
  if (!P) return;
  if (ended()) { seek(0); P.paused = false; await ctx.resume(); }
  else if (P.paused) { P.paused = false; await ctx.resume(); }
  else { P.paused = true; await ctx.suspend(); }
  tick();
}

export function stopSpeaking() {
  if (!P) return;
  P.ctrl.abort();
  for (const s of P.sources) { s.onended = null; s.stop(); }
  clearInterval(P.timer);
  P.el.remove();
  P = null;
  paintButtons();
}

// Whatever is open in the thread: a chat, head to head or room.
const openId = () => (S.room || S.h2h || S.chat)?.id ?? null;

export async function speak(m, voice = '') {
  const text = m.content?.trim();
  if (!text) return;
  stopSpeaking();
  ctx ||= new AudioContext();
  await ctx.resume();
  const chatId = openId();
  P = {
    msgId: m.id, chatId, snippet: text.replace(/[#*_`>|[\]()-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120),
    ctrl: new AbortController(), segs: [], sources: new Set(), total: 0, anchor: ctx.currentTime,
    paused: false, done: false, phase: 'starting', chunk: null, error: null, voice: voice === '-' ? '' : voice || S.settings?.tts?.voice || '',
  };
  const me = P;
  mountPlayer();
  paintButtons();
  try {
    await stream('/api/tts/speak', { text, voice: voice || undefined }, (ev) => {
      if (P !== me) return;
      const d = ev.data;
      switch (ev.type) {
        case 'start': me.voice = d.voice || ''; break;
        case 'status': me.phase = d.phase; break;
        case 'chunk':
          me.chunk = d;
          if (d.i > 0) append(ctx.createBuffer(1, Math.round(GAP_S * ctx.sampleRate), ctx.sampleRate));
          break;
        case 'audio': {
          const bytes = Uint8Array.from(atob(d.data), (c) => c.charCodeAt(0));
          const pcm = new Float32Array(bytes.buffer);
          const buf = ctx.createBuffer(1, pcm.length, d.sr);
          buf.copyToChannel(pcm, 0);
          append(buf);
          break;
        }
        case 'done': me.done = true; break;
        case 'error': me.error = d.message; break;
      }
      tick();
    }, me.ctrl.signal);
  } catch (e) {
    if (e.name === 'AbortError') return;
    me.error = e.message;
  }
  if (P !== me) return;
  me.done = true;
  if (me.error) toast(me.error, 'error');
  tick();
}

// ---------- mini player ----------
const fmtT = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function statusText() {
  if (P.error) return P.error;
  if (P.phase === 'loading') return 'Loading voice model…';
  if (P.phase === 'starting') return 'Starting…';
  if (!P.done) {
    if (P.total && !P.paused && playhead() >= P.total - 0.02) return 'Buffering…';
    return P.chunk ? `Generating ¶ ${P.chunk.i + 1}/${P.chunk.n}` : 'Generating…';
  }
  if (ended()) return 'Finished';
  return P.paused ? 'Paused' : '';
}

function mountPlayer() {
  const bar = h('div', { class: 'tp-bar', title: 'Seek' }, h('i', { class: 'gen' }), h('i', { class: 'played' }));
  const btn = h('button', { class: 'tp-play', onclick: playPause });
  const el = h('div', { class: 'tts-player', role: 'region', 'aria-label': 'Speech player' },
    btn,
    h('div', { class: 'tp-main' },
      h('div', { class: 'tp-top' },
        h('span', { class: 'tp-title', title: 'Show the message', onclick: jumpToMessage }, P.snippet),
        h('button', { class: 'icon-btn sm', title: 'Stop and close', onclick: stopSpeaking }, icon('x', 14))),
      bar,
      h('div', { class: 'tp-meta' }, h('span', { class: 'tp-time' }), h('span', { class: 'tp-status' }))));
  bar.addEventListener('pointerdown', (e) => {
    const seekTo = (ev) => {
      const r = bar.getBoundingClientRect();
      // Only generated audio is seekable; the bar's scale is the generated length.
      seek(Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * P.total);
    };
    e.stopPropagation();
    if (!P?.total) return;
    bar.setPointerCapture(e.pointerId);
    seekTo(e);
    bar.onpointermove = seekTo;
    bar.onpointerup = () => { bar.onpointermove = bar.onpointerup = null; };
  });
  draggable(el);
  document.body.append(el);
  P.el = el;
  P.timer = setInterval(tick, 150);
  place(el);
  tick();
}

function jumpToMessage() {
  if (openId() !== P.chatId) return toast('That message is in another chat');
  $(`.msg[data-id="${P.msgId}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

let lastPlayIcon = '';
function tick() {
  if (!P?.el) return;
  const el = P.el, t = playhead();
  const pct = P.total ? (t / P.total) * 100 : 0;
  el.querySelector('.played').style.width = `${pct}%`;
  el.querySelector('.gen').style.width = P.total ? '100%' : '0%';
  el.classList.toggle('generating', !P.done);
  el.classList.toggle('error', !!P.error);
  el.querySelector('.tp-time').textContent = `${fmtT(t)} / ${fmtT(P.total)}${P.done ? '' : '+'}`;
  el.querySelector('.tp-status').textContent = statusText();
  el.querySelector('.tp-status').title = P.error || (P.voice ? `Voice: ${P.voice}` : "Voice: the model's own");
  const busy = !P.error && !P.paused && !P.done && P.total === 0;
  const state = busy ? 'busy' : P.paused ? 'play' : ended() || P.error ? 'replay' : 'pause';
  const btn = el.querySelector('.tp-play');
  if (state !== lastPlayIcon || !btn.firstChild) {
    lastPlayIcon = state;
    btn.replaceChildren(state === 'busy' ? spinner() : icon(state === 'pause' ? 'pause' : state === 'replay' ? 'refresh' : 'play', 16));
    btn.title = { busy: 'Pause', play: 'Resume', pause: 'Pause', replay: 'Play again' }[state];
    btn.disabled = !!P.error && !P.total;
    paintButtons();
  }
}

// ---------- dragging ----------
// Position is kept as distance from the right/bottom edges so the player stays
// put relative to the composer when the window is resized.
function place(el) {
  let pos;
  try { pos = JSON.parse(lsGet('ttsPos', 'null')); } catch {}
  if (!pos) {
    const c = $('#composer')?.getBoundingClientRect(), m = $('#main')?.getBoundingClientRect();
    pos = { right: m ? innerWidth - m.right + 20 : 20, bottom: c ? innerHeight - c.top + 10 : 110 };
  }
  setPos(el, pos);
}
function setPos(el, { right, bottom }) {
  const r = el.getBoundingClientRect();
  right = Math.max(8, Math.min(innerWidth - r.width - 8, right));
  bottom = Math.max(8, Math.min(innerHeight - r.height - 8, bottom));
  el.style.right = `${right}px`; el.style.bottom = `${bottom}px`;
  return { right, bottom };
}
function draggable(el) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button, .tp-bar, .tp-title')) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    const dx = e.clientX - r.right, dy = e.clientY - r.bottom;
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    let pos = null;
    el.onpointermove = (ev) => { pos = setPos(el, { right: innerWidth - ev.clientX + dx, bottom: innerHeight - ev.clientY + dy }); };
    el.onpointerup = () => {
      el.onpointermove = el.onpointerup = null;
      el.classList.remove('dragging');
      if (pos) lsSet('ttsPos', JSON.stringify(pos));
    };
  });
}
addEventListener('resize', () => { if (P?.el) place(P.el); });
