// Tool calls inside a reply: a card per call showing its arguments, status and
// result, with Allow / Deny while a call set to "ask first" is waiting.
import { h, icon, spinner, toast } from './dom.js';
import { post } from './api.js';
import { S, R } from './state.js';

const STATUS = { writing: 'writing…', pending: 'waiting for you', running: 'running…', error: 'error', denied: 'denied', stopped: 'stopped' };

export const toolLabel = (name) => S.tools?.catalog.find((t) => t.name === name)?.label || name;

// The results of m's calls: the 'tool' messages right after it, in call order.
export function toolResults(m, list = S.messages) {
  const out = [];
  for (let j = list.indexOf(m) + 1; j > 0 && list[j]?.role === 'tool'; j++) out.push(list[j]);
  return out;
}

// What the call is about, in a few words: its main argument.
const SUMMARY = {
  convert: (a) => `${a.value ?? ''} ${a.from ?? ''} → ${a.to ?? ''}`,
  date_calc: (a) => [a.operation, a.date, a.date2, a.amount].filter(Boolean).join(' · '),
  random: (a) => a.dice || (Array.isArray(a.items) ? a.items.join(', ') : a.mode === 'coin' ? 'coin' : `${a.min ?? 1}–${a.max ?? 100}`),
};
function argSummary(c) {
  let a;
  try { a = JSON.parse(c.arguments || '{}'); } catch { return c.arguments || ''; }
  if (!a || typeof a !== 'object') return '';
  if (SUMMARY[c.name]) return SUMMARY[c.name](a);
  const v = a.query ?? a.expression ?? a.word ?? a.location ?? a.symbol ?? a.url ?? a.path ?? a.timezone ?? Object.values(a).find((x) => typeof x === 'string');
  return v == null ? '' : String(v);
}
const prettyArgs = (s) => { try { return JSON.stringify(JSON.parse(s || '{}'), null, 2); } catch { return s || ''; } };

// Waiting text for the live status line, from a reply's calls.
export function toolStage(calls) {
  const c = calls.find((x) => x.status === 'pending') || calls.find((x) => x.status === 'running');
  if (!c) return null;
  return c.status === 'pending' ? `Waiting for you to allow ${toolLabel(c.name)}` : `Running ${toolLabel(c.name)}…`;
}

const expanded = new Set(); // `${msgId}:${index}` of cards the reader opened
// `live`: the reply is still being written, so a call without a status is still being typed.
export function toolCallsEl(m, live = false) {
  const results = toolResults(m);
  return h('div', { class: 'tool-calls' }, m.tool.calls.map((c, i) => {
    const res = results[i];
    const status = res?.tool?.status || c.status || (live ? 'writing' : '');
    const key = `${m.id}:${i}`;
    const waiting = status === 'pending' && !res && S.gen?.chatId === S.chat?.id;
    const d = h('details', { class: 'tool-call', open: expanded.has(key) },
      h('summary', { onclick: () => setTimeout(() => (d.open ? expanded.add(key) : expanded.delete(key))) },
        status === 'running' || status === 'writing' ? spinner() : icon('wrench', 13),
        h('span', { class: 'tname' }, toolLabel(c.name)),
        h('span', { class: 'targ' }, argSummary(c)),
        STATUS[status] ? h('span', { class: `tstat ${status}` }, STATUS[status]) : null,
        icon('chevron', 13)),
      h('div', { class: 'tool-body' },
        h('div', { class: 'tool-sec' }, 'Arguments'), h('pre', null, prettyArgs(c.arguments)),
        res ? [h('div', { class: 'tool-sec' }, 'Result'), h('pre', null, res.content)] : null));
    d.querySelector('summary svg:last-child')?.classList.add('chev');
    return h('div', { class: `tool-wrap ${status}` }, d,
      waiting ? h('div', { class: 'tool-ask' },
        h('span', { class: 'grow' }, 'Allow this tool call?'),
        h('button', { class: 'btn sm ghost', onclick: () => answer(m, i, false) }, 'Deny'),
        h('button', { class: 'btn sm', title: `Allow, and stop asking before ${toolLabel(c.name)} (Settings → Tools)`, onclick: () => answer(m, i, true, true) }, 'Always allow'),
        h('button', { class: 'btn sm primary', onclick: () => answer(m, i, true) }, 'Allow')) : null);
  }));
}

async function answer(m, i, allow, always = false) {
  m.tool.calls[i].status = allow ? 'running' : 'denied';
  R.thread();
  try {
    const r = await post('/api/tools/answer', { msgId: m.id, index: i, allow, always });
    if (always) { S.settings = r.settings; R.composer(); }
  } catch (e) { toast(e.message, 'error'); }
}
