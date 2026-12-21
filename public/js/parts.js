// Message view pieces shared by the chat thread and head to head: the stats
// footer, the thinking block and the live progress line. `g` is a generation's
// live state ({ progress, n, tps, t0, firstAt, contentAt, thinkN, phase, maxTokens, nCtx }).
import { h, icon, spinner, liveDot, fmtNum, fmtMs, modelLabel } from './dom.js';
import { renderMarkdown } from './md.js';
import { S } from './state.js';
import { toolCallsEl } from './toolcalls.js';

export const fmtPct = (p) => `${p < 10 ? p.toFixed(1) : Math.round(p)}%`;

export const LOAD_PHASES = {
  stopping: 'Stopping previous model', starting: 'Starting llama-server', weights: 'Loading weights',
  context: 'Preparing context', vision: 'Loading vision projector', finishing: 'Finishing up', template: 'Reading chat template',
};

// Footer under a finished reply: the Speak button, then the reply's stats.
export function statsLine(st, lead = null) {
  if (!st) return lead ? h('div', { class: 'msg-foot' }, lead) : null;
  const parts = [lead];
  const item = (title, ...kids) => parts.push(h('span', { title }, ...kids));
  if (st.tgTps) item(`Average generation speed${st.predictedMs ? ` over ${fmtMs(st.predictedMs)}` : ''}`, h('b', null, st.tgTps.toFixed(1)), ' tok/s');
  if (st.predictedN != null) item(st.thinkN ? `${st.predictedN} tokens generated: ~${st.thinkN} thinking, ~${Math.max(0, st.predictedN - st.thinkN)} answer` : `${st.predictedN} tokens generated`,
    h('b', null, fmtNum(st.predictedN)), ' tokens');
  if (st.ttftMs != null) item('Time to first token (queue + prompt processing)', 'TTFT ', h('b', null, fmtMs(st.ttftMs)));
  if (st.totalMs != null) item('Total time from send to last token', 'total ', h('b', null, fmtMs(st.totalMs)));
  if (st.promptN != null) item(`Prompt: ${st.cacheN || 0} tokens reused from cache, ${st.promptN} evaluated${st.ppTps ? ` at ${st.ppTps.toFixed(0)} tok/s` : ''}${st.promptMs ? ` in ${fmtMs(st.promptMs)}` : ''}`,
    h('b', null, fmtNum(st.cacheN || 0)), ' cached + ', h('b', null, fmtNum(st.promptN)), ' new',
    st.ppTps && st.promptN >= 32 ? [' @ ', h('b', null, fmtNum(Math.round(st.ppTps))), ' tok/s'] : null);
  const used = (st.cacheN || 0) + (st.promptN || 0) + (st.predictedN || 0);
  if (st.nCtx && st.promptN != null) item(`Context after this reply: ${used.toLocaleString()} of ${st.nCtx.toLocaleString()} tokens`, 'ctx ', h('b', null, fmtPct(Math.min(100, (used / st.nCtx) * 100))));
  if (st.toolLimit === 'output') item('This reply used its tool output budget. The model was asked to answer with the results it had.', 'tool output limit');
  if (st.toolLimit === 'rounds') item('This reply reached the tool round limit. The model was asked to answer with the results it had.', 'tool round limit');
  if (st.finish === 'stopped') parts.push(h('span', { class: 'stop' }, 'stopped'));
  else if (st.finish === 'length') parts.push(h('span', { class: 'stop' }, 'hit max tokens'));
  else if (st.finish === 'error') parts.push(h('span', { class: 'err' }, 'error'));
  const smp = st.sampler || {};
  const tip = Object.entries(smp).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('\n');
  if (st.model) parts.push(h('span', { title: tip ? `Request overrides:\n${tip}` : 'No overrides (model defaults)' }, modelLabel(st.model)));
  return h('div', { class: 'msg-foot' }, parts);
}

export function thoughtLabel(m, g) {
  if (g?.thinkN) return `Thought for ${fmtMs((g.contentAt || Date.now()) - g.firstAt)} · ${fmtNum(g.thinkN)} tokens`;
  if (m.stats?.thinkN) return `Thought for ${fmtMs(m.stats.thinkMs)} · ${fmtNum(m.stats.thinkN)} tokens`;
  return `Thought · ${fmtNum(m.reasoning.length)} chars`;
}
export const liveThinkLabel = (g) => (g.firstAt ? `Thinking… ${fmtNum(g.thinkN)} tokens · ${fmtMs(Date.now() - g.firstAt)}` : 'Thinking…');

// `g`: the live generation when this message is streaming, else null.
// Thinking is over once the answer starts or a tool call does.
const pastThinking = (m) => !!(m.content || m.tool?.calls?.length);

export function thinkEl(m, g = null) {
  const live = !!g && !pastThinking(m);
  const d = h('details', { class: 'think', open: live || S.openThinks?.has(m.id) },
    h('summary', {
      // Remember only user-initiated toggles so auto-open while streaming doesn't stick.
      onclick: () => setTimeout(() => { S.openThinks ||= new Set(); d.open ? S.openThinks.add(m.id) : S.openThinks.delete(m.id); }),
    }, live ? spinner() : icon('brain', 14),
      h('span', { class: 'lbl' }, live ? liveThinkLabel(g) : thoughtLabel(m, g)), icon('chevron', 13)),
    h('div', { class: 'think-body md', html: renderMarkdown(m.reasoning) }));
  d.querySelector('summary svg:last-child')?.classList.add('chev');
  return d;
}

// Where a generation is: { stage: 'wait'|'prompt'|'write', label, pct, stats[] }.
// Prompt phase: % of prompt tokens processed. Generation phase: % of
// max_tokens when set, else % of context.
export function genProgress(g) {
  const now = Date.now(), p = g.progress;
  if (g.n) {
    const tps = Number.isFinite(g.tps) && g.n > 3 ? g.tps : g.n > 1 && now > g.firstAt ? (g.n - 1) / ((now - g.firstAt) / 1000) : null;
    const promptN = p?.total || 0;
    const pct = g.maxTokens ? (g.n / g.maxTokens) * 100 : g.nCtx && promptN ? ((promptN + g.n) / g.nCtx) * 100 : null;
    const of = g.maxTokens ? `of ${fmtNum(g.maxTokens)} max` : 'of context';
    return { stage: 'write', pct, label: `${g.phase === 'think' ? 'Thinking' : g.phase === 'tool' ? 'Writing tool call' : 'Writing'}${pct != null ? ` · ${fmtPct(Math.min(100, pct))} ${of}` : ''}`,
      stats: [`${fmtNum(g.n)} tokens`, tps ? `${tps.toFixed(1)} tok/s` : null] };
  }
  if (p?.total) {
    const done = p.processed ?? 0, fresh = Math.max(0, done - (p.cache || 0));
    const rate = p.time_ms > 0 && fresh > 0 ? (fresh / p.time_ms) * 1000 : null;
    const pct = (done / p.total) * 100;
    return { stage: 'prompt', pct, label: `Processing prompt ${Math.floor(pct)}%`, stats: [
      `${fmtNum(done)} / ${fmtNum(p.total)} tokens`, p.cache ? `${fmtNum(p.cache)} cached` : null,
      rate ? `${fmtNum(Math.round(rate))} tok/s` : null, rate && done < p.total ? `~${fmtMs(((p.total - done) / rate) * 1000)} left` : null] };
  }
  return { stage: 'wait', pct: null, label: 'Waiting for model…', stats: [] };
}

export const pbar = (pct) => h('span', { class: 'pbar' }, h('i', { style: { width: `${Math.min(100, Math.max(0, pct))}%` } }));

// Live progress line under a streaming reply.
export function statusLine(g) {
  if (!g) return h('div', { class: 'status-line' });
  // Between tool rounds: waiting for approval, or a tool is running.
  if (g.toolStage) return h('div', { class: 'status-line' }, spinner(), h('span', null, g.toolStage), h('span', { class: 'mono' }, `${fmtMs(Date.now() - g.t0)} elapsed`));
  const pr = genProgress(g);
  return h('div', { class: 'status-line' }, pr.stage === 'write' ? liveDot() : spinner(), h('span', null, pr.label), pr.pct != null ? pbar(pr.pct) : null,
    h('span', { class: 'mono' }, [...pr.stats, `${fmtMs(Date.now() - g.t0)} elapsed`].filter(Boolean).join(' · ')));
}

export function fillBody(body, m, streaming, raw = false) {
  if (raw) body.textContent = m.content;
  else body.innerHTML = renderMarkdown(m.content);
  if (streaming && m.content) body.classList.add('cursor'); else body.classList.remove('cursor');
}

// Cheap per-tick refresh of a streaming message's live numbers.
export function refreshLiveIn(el, m, g) {
  el.querySelector('.status-line')?.replaceWith(statusLine(g));
  const lbl = m && !pastThinking(m) && el.querySelector('.think summary .lbl');
  if (lbl) lbl.textContent = liveThinkLabel(g);
}

// Efficient streaming update of message element `el`: only its think block,
// body and status line are touched. Returns false when the element needs a
// full re-render instead (a thinking block just appeared).
export function patchStreaming(el, m, g, raw = false) {
  const think = el.querySelector('.think');
  if (m.reasoning && !think) return false;
  if (think) {
    const tb = think.querySelector('.think-body');
    const follow = tb.scrollHeight - tb.scrollTop - tb.clientHeight < 3; // leave it alone if scrolled up
    tb.innerHTML = renderMarkdown(m.reasoning);
    if (think.open && follow) tb.scrollTop = tb.scrollHeight;
    if (pastThinking(m) && !think.dataset.closed) {
      think.dataset.closed = '1';
      if (!S.openThinks?.has(m.id)) think.open = false;
      const sum = think.querySelector('summary');
      sum.replaceChildren(icon('brain', 14), h('span', { class: 'lbl' }, thoughtLabel(m, g)), icon('chevron', 13));
      sum.lastChild.classList.add('chev');
    }
  }
  fillBody(el.querySelector('.body'), m, true, raw);
  const tc = el.querySelector('.tool-calls');
  if (m.tool?.calls?.length) { if (!tc) return false; tc.replaceWith(toolCallsEl(m, true)); }
  refreshLiveIn(el, m, g);
  return true;
}

export function lightbox(src) {
  const lb = h('div', { class: 'lightbox', onclick: () => lb.remove() }, h('img', { src }));
  document.body.append(lb);
}
