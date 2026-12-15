// Turns a stored chat into a llama-server /v1/chat/completions request and
// streams the result. Requests are built deterministically so the rendered
// prompt prefix is byte-identical between turns → llama-server's prompt
// cache (plus -cram host cache across chats) skips everything already seen.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as db from './db.js';
import { resolveChat, getSettings } from './settings.js';
import { chatTurnModel } from '../public/js/model-choice.js';
import { baseUrl, getState, ensureLoaded } from './llama.js';
import { diagnostic, errorCode } from './diagnostics.js';
import { readSSE } from './stream.js';
import * as tools from './tools.js';
import { bytes, clip, MIN_RESULT_BYTES, replyBudget } from './tool-output.js';

const MAX_TOOL_ROUNDS = 8; // tool calls answered per reply before the model is told to finish
const PRINTED_WEB_SEARCH = /<tool_call>\n<function=web_search>\n<parameter=query>\n[^<>]{1,400}\n<\/parameter>\n<\/function>\n<\/tool_call>\s*$/u;

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' };
const imgCache = new Map(); // name -> data URI (images are immutable once stored)
function imageUri(name) {
  let uri = imgCache.get(name);
  if (!uri) {
    const file = path.join(db.IMAGE_DIR, path.basename(name));
    const ext = path.extname(file).slice(1).toLowerCase();
    uri = `data:${MIME[ext] || 'image/png'};base64,${fs.readFileSync(file).toString('base64')}`;
    if (imgCache.size > 64) imgCache.delete(imgCache.keys().next().value);
    imgCache.set(name, uri);
  }
  return uri;
}

function toApiMessage(m) {
  if (m.role === 'user') {
    if (!m.images?.length) return { role: 'user', content: m.content };
    const parts = m.images.map((n) => ({ type: 'image_url', image_url: { url: imageUri(n) } }));
    if (m.content) parts.push({ type: 'text', text: m.content });
    return { role: 'user', content: parts };
  }
  if (m.role === 'tool') return { role: 'tool', tool_call_id: m.tool?.id || '', name: m.tool?.name || '', content: m.content };
  const out = { role: m.role, content: m.content };
  if (m.role === 'assistant' && m.reasoning) out.reasoning_content = m.reasoning;
  if (m.role === 'assistant' && m.tool?.calls?.length) {
    out.tool_calls = m.tool.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } }));
  }
  return out;
}

// Every tool call needs a result right after it, or templates reject the
// history. Results are stored in call order; one that never got written
// (llamapack was closed mid-call) gets a placeholder.
function apiMessages(messages) {
  const out = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    out.push(toApiMessage(m));
    const calls = m.role === 'assistant' ? m.tool?.calls || [] : [];
    if (!calls.length) continue;
    let k = 0;
    while (messages[i + 1]?.role === 'tool') { out.push(toApiMessage(messages[++i])); k++; }
    for (const c of calls.slice(k)) out.push({ role: 'tool', tool_call_id: c.id, name: c.name, content: 'No result: this call was interrupted.' });
  }
  return out;
}

// Keep recent lookup evidence for follow-ups. Older tool cards stay in the
// chat, but their text need not be replayed in every model request.
function limitToolHistory(messages, budget) {
  let past = false, remaining = budget;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user' && !past) {
      past = true;
      remaining = Math.min(budget, 8 * 1024);
    }
    if (m.role !== 'tool' || (past && !tools.isLookup(m.name))) continue;
    const size = bytes(m.content);
    if (size <= remaining) {
      remaining -= size;
    } else if (remaining >= MIN_RESULT_BYTES) {
      m.content = clip(m.content, remaining, '\n[Part of this tool result was omitted from context.]');
      remaining -= bytes(m.content);
    } else {
      m.content = '[Tool result omitted from context.]';
    }
  }
  return messages;
}

export function buildBody(chat, messages, modelPath) {
  const props = getState().props;
  const probe = props?.thinking;
  const r = resolveChat(chat, modelPath, probe);
  const specs = chat.tools ? tools.specs() : [];
  const system = [r.system.trim() ? r.system : '', specs.length ? tools.guide() : ''].filter(Boolean).join('\n\n');
  const msgs = [];
  if (system) msgs.push({ role: 'system', content: system });
  msgs.push(...limitToolHistory(apiMessages(messages), replyBudget(props?.nCtx)));
  const body = { messages: msgs, stream: true, cache_prompt: true, reasoning_format: 'deepseek', ...r.sampler };
  if (specs.length) {
    body.tools = specs;
    if (props?.caps?.supports_parallel_tool_calls) body.parallel_tool_calls = true;
  }
  if (typeof body.stop === 'string') body.stop = body.stop.split('\n').filter(Boolean);
  if (Array.isArray(body.stop) && !body.stop.length) delete body.stop;
  applyThinking(body, r.thinking, probe);
  return { body, resolved: r };
}

// Map thinking settings onto llama-server request fields (see llama.js probeThinking):
//  - on/off → chat_template_kwargs.enable_thinking (works for Qwen3.x, Gemma 4 and finetunes)
//  - effort → reasoning_effort, only if this template accepted that exact level
//  - budget → thinking_budget_tokens (sampler force-closes the thought block)
//  - keep   → chat_template_kwargs.preserve_reasoning (Qwen: keep <think> in history)
function applyThinking(body, t, probe) {
  const kw = {};
  if (t.mode === 'on' || t.mode === 'off') kw.enable_thinking = t.mode === 'on';
  const thinkingOn = t.mode !== 'off';
  if (thinkingOn && t.effort && probe?.efforts?.includes(t.effort)) body.reasoning_effort = t.effort;
  if (thinkingOn && t.budget !== undefined && +t.budget >= 0) body.thinking_budget_tokens = +t.budget;
  if ((t.keep === 'on' || t.keep === 'off') && probe?.preserve !== false) kw.preserve_reasoning = t.keep === 'on';
  if (Object.keys(kw).length) body.chat_template_kwargs = kw;
}

const safeJson = (s) => { try { return JSON.parse(s); } catch { return null; } };

async function upstreamError(res) {
  const text = await res.text();
  const j = safeJson(text);
  return j?.error?.message || j?.message || text || `HTTP ${res.status}`;
}

// ---- generation ----
let current = null;   // { chatId, ctrl }
let warm = null;      // { chatId, ctrl }

export const busy = () => current;
export function stop(chatId) { if (current && (!chatId || current.chatId === chatId)) current.ctrl.abort(); }

export function turnModel(chat, state) {
  const agent = chat.roleplay?.agentId ? db.agentGet(chat.roleplay.agentId) : null;
  const prompt = chat.systemMode === 'prompt' ? db.promptGet(chat.promptId) : null;
  return chatTurnModel(chat, agent, prompt, state);
}

/**
 * mode: 'send' (optionally with a new user message), 'regenerate', 'continue'.
 * emit(event, data) streams progress to the HTTP client.
 */
export async function generate(chatId, { mode = 'send', user = null }, emit, clientSignal) {
  let chat = db.chatGet(chatId);
  if (!chat) throw new Error('Chat not found');
  await exclusive(chatId, clientSignal, async (signal) => {
    let st = getState();
    const model = turnModel(chat, st);
    if (!model) throw new Error('Load a model or choose one for this chat.');
    if (st.modelPath !== model || st.status !== 'ready') {
      if (!fs.existsSync(model)) throw new Error(`Model file is missing: ${model}`);
      st = await ensureLoaded(model, signal);
      if (signal.aborted) return;
      if (st.status !== 'ready' || st.modelPath !== model) throw new Error(st.error || 'The selected model did not load.');
    }
    if (user) {
      const m = db.messageAdd(chatId, { role: 'user', content: user.content || '', images: user.images || [] });
      emit('user', m);
      if (chat.title === 'New chat') {
        const title = (user.content || '').replace(/[*_`#>~\[\]]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || (user.images?.length ? 'Image' : 'New chat');
        chat = db.chatUpdate(chatId, { title });
        emit('chat', chat);
      }
    }
    let history = db.messageList(chatId);
    let target = null; // assistant message we append to
    if (mode === 'regenerate') {
      // The whole reply goes: every round of tool calls, their results and the answer.
      if (chat.kind === 'chat') db.beginReplyAlternative(chatId);
      else while (history.length && ['assistant', 'tool'].includes(history.at(-1).role)) db.messageDelete(history.pop().id);
      history = db.messageList(chatId);
    } else if (mode === 'continue') {
      // After tool calls, "continue" means: answer from their results.
      const last = history.at(-1);
      if (last?.role === 'assistant' && !last.tool?.calls?.length) target = last;
    }
    if (!target && !history.length && !resolveChat(chat, st.modelPath).system.trim()) {
      if (chat.kind === 'chat') db.finishReplyAlternative(chatId);
      throw new Error('Nothing to respond to');
    }
    if (chat.modelPath !== st.modelPath) chat = db.chatUpdate(chatId, { modelPath: st.modelPath }, false);

    // Each round: the model replies; if it called tools, run them and let it
    // carry on from their results in a new message.
    const budget = replyBudget(st.props?.nCtx);
    const lookupLimit = Math.max(MIN_RESULT_BYTES, Math.floor(budget / 2));
    let remaining = budget;
    let retriedSearch = false;
    for (let i = history.length - 1; i >= 0 && history[i].role !== 'user'; i--) {
      if (history[i].role === 'tool') remaining -= bytes(history[i].content);
    }
    try {
      for (let round = 0; ; round++) {
        const { body } = buildBody(chat, history, st.modelPath);
        const finishFromResults = remaining < MIN_RESULT_BYTES;
        if (finishFromResults && body.tools) body.tool_choice = 'none';
        if (!target) { target = db.messageAdd(chatId, { role: 'assistant', content: '', reasoning: '' }); }
        let saved = await complete(chatId, target, body, { mode, emit, signal });
        const lastResult = history.at(-1)?.tool;
        if (!retriedSearch && !signal.aborted && !finishFromResults && round > 0 && round < MAX_TOOL_ROUNDS &&
            lastResult?.name === 'web_search' && lastResult.status === 'done' &&
            body.tools?.some((t) => t.function.name === 'web_search') &&
            saved?.stats?.finish === 'stop' && !saved.tool?.calls?.length && PRINTED_WEB_SEARCH.test(saved.content)) {
          // Qwen can spell its tool tags using regular text tokens. Ask for
          // one structured search without using the printed text as arguments.
          retriedSearch = true;
          const retry = {
            ...body,
            chat_template_kwargs: { ...body.chat_template_kwargs, enable_thinking: false },
            tool_choice: { type: 'function', function: { name: 'web_search' } },
            parallel_tool_calls: false,
            max_tokens: +body.max_tokens > 0 ? Math.min(+body.max_tokens, 512) : 512,
          };
          delete retry.reasoning_effort;
          delete retry.thinking_budget_tokens;
          saved = await complete(chatId, target, retry, { mode, emit, signal, searchRetryFallback: saved });
        }
        if (!saved?.tool?.calls?.length) break;
        remaining = await runToolCalls(chatId, saved, emit, signal, { overLimit: round >= MAX_TOOL_ROUNDS, remaining, lookupLimit });
        if (signal.aborted || finishFromResults || round > MAX_TOOL_ROUNDS) break;
        history = db.messageList(chatId);
        target = null; mode = 'send';
      }
    } finally {
      if (chat.kind === 'chat') db.finishReplyAlternative(chatId);
    }
  });
}

// Run the tool calls in assistant message `msg`, one at a time, writing a
// 'tool' message with each result. Calls set to ask first wait for
// POST /api/tools/answer. `overLimit`: don't run them, tell the model to finish.
async function runToolCalls(chatId, msg, emit, signal, { overLimit, remaining, lookupLimit }) {
  const calls = msg.tool.calls.map((c) => ({ ...c }));
  const save = (c, status) => {
    c.status = status;
    db.messageUpdate(msg.id, { tool: { calls } });
    emit('tool', { id: msg.id, tool: { calls } });
  };
  for (const [i, c] of calls.entries()) {
    let status = null, content = '';
    if (signal.aborted) {
      status = 'stopped'; content = 'The user stopped the reply before this ran.';
    } else if (overLimit) {
      status = 'error'; content = `Tool call limit reached (${MAX_TOOL_ROUNDS} rounds). Answer with the information you already have.`;
    } else if (remaining < MIN_RESULT_BYTES) {
      status = 'error'; content = 'Tool output budget reached for this reply. Answer using the results already available.';
    } else if (getSettings().tools.ask[c.name] && getSettings().tools.on[c.name]) {
      save(c, 'pending');
      if (!(await tools.awaitApproval(`${msg.id}:${i}`, signal))) {
        status = signal.aborted ? 'stopped' : 'denied';
        content = signal.aborted ? 'The user stopped the reply before this ran.' : 'The user declined this tool call. Don\'t try it again; carry on without it or ask the user.';
      }
    }
    if (!status) {
      save(c, 'running');
      const limit = tools.isLookup(c.name) ? Math.min(remaining, lookupLimit) : remaining;
      try { content = await tools.run(c.name, c.arguments, signal, limit); status = 'done'; }
      catch (e) {
        status = signal.aborted ? 'stopped' : 'error';
        content = signal.aborted ? 'The user stopped the reply while this was running.' : clip(`Error: ${e.message}`, MIN_RESULT_BYTES);
      }
    }
    save(c, status);
    emit('toolResult', db.messageAdd(chatId, { role: 'tool', content, tool: { id: c.id, name: c.name, status } }));
    remaining -= bytes(content);
  }
  return remaining;
}

// Run `fn(signal)` as the one generation llama-server is working on. Stop
// (or the client going away) aborts `signal`.
export async function exclusive(chatId, clientSignal, fn) {
  if (current) throw new Error('A generation is already running');
  const ctrl = new AbortController();
  current = { chatId, ctrl };
  clientSignal?.addEventListener('abort', () => ctrl.abort());
  try {
    return await fn(ctrl.signal);
  } finally {
    current = null;
  }
}

/**
 * Stream `body` from llama-server into the assistant message `target`,
 * saving as it goes, then store the reply's stats. `clean(content)` tidies
 * the final text (rooms strip a speaker's own name from the front).
 * Returns the saved message, or null if it failed before writing anything.
 */
export async function complete(chatId, target, body, { mode = 'send', emit, signal, clean = (c) => c, extraStats = null, searchRetryFallback = null }) {
  const st = getState();
  const baseContent = target.content, baseReasoning = target.reasoning;
  // content/reasoning: what the reply already holds ('continue' appends to it).
  emit('start', { id: target.id, mode, content: baseContent, reasoning: baseReasoning, maxTokens: +body.max_tokens > 0 ? +body.max_tokens : null, nCtx: st.props?.nCtx ?? null });

  let content = '', reasoning = '', timings = null, usage = null, finish = null, progress = null;
  const calls = []; // tool calls, by index: { id, name, arguments }
  let firstAt = 0, contentAt = 0, thinkN = 0, chunks = 0;
  const t0 = Date.now();
  const requestId = randomUUID();
  let phase = 'connecting', httpStatus;
  const details = () => ({ requestId, phase, pid: st.pid, httpStatus, elapsedMs: Date.now() - t0,
    chunks, thinkChunks: thinkN, promptTokens: timings?.prompt_n ?? usage?.prompt_tokens,
    generatedTokens: timings?.predicted_n ?? usage?.completion_tokens, contextSize: st.props?.nCtx });
  const setPhase = (next) => {
    if (phase === next) return;
    phase = next;
    diagnostic('generation_phase', details());
  };
  diagnostic('generation_start', { ...details(), maxTokens: body.max_tokens, thinkingBudget: body.thinking_budget_tokens });
  body.return_progress = true;
  body.timings_per_token = true; // live predicted_n / tok/s on every chunk
  // Let a pending prewarm for this chat finish (it's filling the same cache);
  // cancel one for a different chat.
  if (warm && warm.chatId != null && warm.chatId !== chatId) warm.ctrl.abort();
  try {
    const res = await fetch(`${baseUrl()}/v1/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
    });
    httpStatus = res.status;
    if (!res.ok) throw Object.assign(new Error(await upstreamError(res)), { category: 'http' });
    setPhase('prompt');
    let lastSave = Date.now();
    await readSSE(res, (j) => {
      if (j.error) throw Object.assign(new Error(j.error.message || 'Model stream error'), { category: 'upstream' });
      if (j.prompt_progress) { progress = j.prompt_progress; emit('progress', progress); }
      if (j.timings) timings = j.timings;
      const ch = j.choices?.[0];
      if (ch) {
        const d = ch.delta || {};
        if (d.reasoning_content || d.content) {
          if (!firstAt) firstAt = Date.now();
          chunks++;
          if (d.reasoning_content) { reasoning += d.reasoning_content; thinkN++; }
          if (d.content) { content += d.content; if (!contentAt) contentAt = Date.now(); }
          setPhase(d.content ? 'answer' : 'thinking');
          // llama-server streams one chunk per sampled token; its own count wins when present.
          const n = j.timings?.predicted_n ?? chunks;
          emit('delta', { r: d.reasoning_content || undefined, c: d.content || undefined, n, tps: j.timings?.predicted_per_second });
        }
        if (d.tool_calls?.length) {
          if (!firstAt) firstAt = Date.now();
          if (!contentAt) contentAt = Date.now(); // thinking ends where the call starts
          chunks++;
          for (const tc of d.tool_calls) {
            const c = (calls[tc.index ?? 0] ??= { id: '', name: '', arguments: '' });
            if (tc.id) c.id = tc.id;
            if (tc.function?.name) c.name = tc.function.name;
            if (tc.function?.arguments) c.arguments += tc.function.arguments;
          }
          setPhase('tool_call');
          emit('delta', { n: j.timings?.predicted_n ?? chunks, tps: j.timings?.predicted_per_second, tc: calls.filter(Boolean) });
        }
        if (ch.finish_reason) finish = ch.finish_reason;
      }
      if (j.usage) usage = j.usage;
      // Periodically persist so a crash/refresh keeps partial output.
      if (Date.now() - lastSave > 1500) { lastSave = Date.now(); db.messageUpdate(target.id, { content: baseContent + content, reasoning: baseReasoning + reasoning }); }
    });
  } catch (e) {
    if (signal.aborted) finish = 'stopped';
    else {
      finish = 'error';
      diagnostic('generation_error', { ...details(), category: e.category || (errorCode(e) ? 'transport' : 'internal'), code: errorCode(e) });
      emit('error', { message: `${e.message} (diagnostic ${requestId})`, requestId });
    }
  }
  diagnostic('generation_end', { ...details(), outcome: finish === 'error' ? 'error' : finish === 'stopped' ? 'stopped' : 'complete' });
  const stats = {
    model: path.basename(st.modelPath), finish,
    promptN: timings?.prompt_n ?? usage?.prompt_tokens, cacheN: timings?.cache_n ?? usage?.prompt_tokens_details?.cached_tokens,
    predictedN: timings?.predicted_n ?? usage?.completion_tokens, promptMs: timings?.prompt_ms, predictedMs: timings?.predicted_ms,
    ppTps: timings?.prompt_per_second, tgTps: timings?.predicted_per_second,
    ttftMs: firstAt ? firstAt - t0 : null, totalMs: Date.now() - t0, nCtx: st.props?.nCtx,
    thinkN: thinkN || undefined, thinkMs: thinkN && firstAt ? (contentAt || Date.now()) - firstAt : undefined,
    ...extraStats,
  };
  stats.sampler = Object.fromEntries(Object.entries(body).filter(([k]) => !['messages', 'stream', 'cache_prompt', 'reasoning_format', 'return_progress', 'timings_per_token', 'tools', 'tool_choice', 'parallel_tool_calls'].includes(k)));
  if (body.tools) stats.tools = body.tools.map((t) => t.function.name);
  // Keep tool calls only from a reply that finished: half-written arguments can't be run.
  const done = calls.filter((c) => c?.name);
  for (const [i, c] of done.entries()) c.id ||= `call_${target.id}_${i}`;
  const tool = done.length && finish !== 'error' && finish !== 'stopped' ? { calls: done } : undefined;
  if (searchRetryFallback && (finish !== 'tool_calls' || done.length !== 1 || done[0].name !== 'web_search')) {
    const { content, reasoning, stats } = searchRetryFallback;
    const saved = db.messageUpdate(target.id, { content, reasoning, stats });
    emit('done', saved);
    return saved;
  }
  if (!content && !reasoning && finish === 'error' && !baseContent) {
    db.messageDelete(target.id, { preserveChoices: true });
    emit('removed', { id: target.id });
    return null;
  }
  const saved = db.messageUpdate(target.id, { content: clean(baseContent + content), reasoning: baseReasoning + reasoning, stats, ...(tool ? { tool } : {}) });
  emit('done', saved);
  return saved;
}

// Process system prompt + history ahead of time so the next send only
// evaluates the new user turn. An empty trailing user message renders the
// exact prefix the real request will share.
export async function prewarm(chatId, draft = null) {
  const st = getState();
  if (st.status !== 'ready' || current) return { skipped: true };
  const chat = draft ? { ...draft.chat } : db.chatGet(chatId);
  if (!chat || turnModel(chat, st) !== st.modelPath) return { skipped: true };
  const history = draft ? (draft.messages || []).map((m) => ({ role: m.role, content: m.content || '', reasoning: m.reasoning || '', images: m.images || [] })) : db.messageList(chatId);
  if (history.at(-1)?.role === 'user') return { skipped: true };
  const { body } = buildBody(chat, [...history, { role: 'user', content: '' }], st.modelPath);
  if (!history.length && body.messages.length === 1) return { skipped: true };
  body.stream = false; body.max_tokens = 1; body.n_predict = 1;
  delete body.return_progress;
  if (warm) warm.ctrl.abort();
  const me = { chatId, ctrl: new AbortController() };
  warm = me;
  try {
    const res = await fetch(`${baseUrl()}/v1/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: me.ctrl.signal,
    });
    if (!res.ok) return { error: await upstreamError(res) };
    const j = await res.json();
    return { promptN: j.timings?.prompt_n, cacheN: j.timings?.cache_n, promptMs: j.timings?.prompt_ms };
  } catch (e) {
    return { aborted: me.ctrl.signal.aborted, error: me.ctrl.signal.aborted ? undefined : e.message };
  } finally {
    if (warm === me) warm = null;
  }
}
