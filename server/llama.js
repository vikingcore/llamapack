// Owns the single llama-server child process: builds its arguments from the
// model's load settings, waits for it to become healthy, keeps a log tail.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { getSettings, effectiveLoad } from './settings.js';
import { autoProjector, modelInfo } from './models.js';
import { kvGet, kvSet } from './db.js';
import { diagnostic, errorCode } from './diagnostics.js';

export const events = new EventEmitter();
const LOG_MAX = 3000;
const VISION_MIN_UBATCH = 2048;

const state = {
  status: 'idle',   // idle | loading | ready | error
  phase: null,      // while loading: stopping | starting | weights | context | vision | finishing | template
  modelPath: null,
  manualModel: null,
  mmproj: null,
  load: null,       // load settings the current process was started with
  props: null,      // subset of /props once ready
  error: null,
  startedAt: null,
  readyMs: null,
};
let child = null;
let logs = [];
let seq = 0;
// Increases with every change so clients can drop stale snapshots (e.g. an
// HTTP reply that raced a newer SSE event). Seeded from the clock so it keeps
// increasing across restarts.
let rev = Date.now();

export const baseUrl = () => `http://127.0.0.1:${getSettings().llamaPort}`;
export const getState = () => ({ ...state, rev, pid: child?.pid || null });
export const getLogs = (since = 0) => ({ seq, lines: logs.filter((l) => l.n > since) });

function set(patch) { Object.assign(state, patch); rev++; events.emit('status', getState()); }
function log(line, src = 'srv') {
  logs.push({ n: ++seq, t: Date.now(), src, line });
  if (logs.length > LOG_MAX) logs = logs.slice(-LOG_MAX);
}

function splitArgs(s) {
  const out = []; const re = /"([^"]*)"|'([^']*)'|(\S+)/g; let m;
  while ((m = re.exec(s || ''))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

export function buildArgs(modelPath, load) {
  const a = ['-m', modelPath, '--host', '127.0.0.1', '--port', String(getSettings().llamaPort),
    '--no-webui', '-np', '1', '--jinja', '--cache-prompt'];
  if (load.ctx) a.push('-c', String(load.ctx));
  if (load.ngl !== 'auto' && load.ngl !== '' && load.ngl != null) a.push('-ngl', String(load.ngl));
  if (load.flashAttn && load.flashAttn !== 'auto') a.push('-fa', load.flashAttn);
  if (load.cacheTypeK && load.cacheTypeK !== 'f16') a.push('-ctk', load.cacheTypeK);
  if (load.cacheTypeV && load.cacheTypeV !== 'f16') a.push('-ctv', load.cacheTypeV);
  if (load.cacheRam != null && load.cacheRam !== '') a.push('-cram', String(load.cacheRam));
  if (load.swaFull) a.push('--swa-full');
  if (load.mlock) a.push('--mlock');
  if (+load.threads > 0) a.push('-t', String(load.threads));
  let mmproj = null;
  if (load.vision) mmproj = load.mmproj && fs.existsSync(load.mmproj) ? load.mmproj : autoProjector(modelPath);
  // Some projectors (Gemma 3/4) decode an image with non-causal attention,
  // which needs the whole image in one micro-batch or llama-server aborts.
  // Gemma 4 images take up to 1120 tokens; the server's default -ub is 512.
  let batch = +load.batch || 0, ubatch = +load.ubatch || 0;
  if (mmproj) {
    ubatch = Math.max(ubatch, VISION_MIN_UBATCH);
    if (batch) batch = Math.max(batch, ubatch);
  }
  if (batch > 0) a.push('-b', String(batch));
  if (ubatch > 0) a.push('-ub', String(ubatch));
  a.push(...(mmproj ? ['--mmproj', mmproj] : ['--no-mmproj']));
  a.push(...splitArgs(load.extraArgs));
  return { args: a, mmproj };
}

// llama-server log lines that mark how far a load has got (quiet recent builds
// print only a few of these; older verbose builds print the rest).
const PHASES = [
  ['starting', null],
  ['weights', /load_model: loading model|llama_model_loader:|load_tensors:/],
  ['context', /threadpool init|llama_context:|llama_kv_cache|warming up/],
  ['vision', /clip_model_loader:|mtmd_init/],
  ['finishing', /initializing, n_slots|initializing slots|model loaded|listening on/],
  ['template', null],
];
const phaseIdx = (p) => PHASES.findIndex(([k]) => k === p);
function advancePhase(p) {
  if (state.status === 'loading' && phaseIdx(p) > phaseIdx(state.phase)) set({ phase: p });
}

let loadToken = 0;

export async function load(modelPath, { manual = true } = {}) {
  if (!fs.existsSync(modelPath)) throw new Error(`File not found: ${modelPath}`);
  const token = ++loadToken;
  const load = effectiveLoad(modelPath);
  const { args, mmproj } = buildArgs(modelPath, load);
  // Report loading before stopping the old process, which can take seconds.
  set({ status: 'loading', manualModel: manual ? modelPath : state.manualModel, phase: child ? 'stopping' : 'starting', modelPath, mmproj, load, props: null, error: null, startedAt: Date.now(), readyMs: null });
  await unload(true);
  if (token !== loadToken) return getState();
  advancePhase('starting');
  const bin = getSettings().llamaServer || 'llama-server';
  log(`$ ${bin} ${args.map((x) => (/\s/.test(x) ? JSON.stringify(x) : x)).join(' ')}`, 'app');

  const firstSeq = seq + 1;
  const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  child = proc;
  const onData = (buf) => {
    for (const l of buf.toString().split('\n')) {
      if (!l.trim()) continue;
      log(l);
      if (child === proc) { const hit = PHASES.findLast(([, re]) => re?.test(l)); if (hit) advancePhase(hit[0]); }
    }
  };
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);
  proc.on('error', (e) => { diagnostic('llama_spawn_error', { pid: proc.pid, code: errorCode(e) }); log(`spawn error: ${e.message}`, 'app'); if (child === proc) { child = null; set({ status: 'error', phase: null, error: `Could not start ${bin}: ${e.message}` }); } });
  proc.on('exit', (code, sig) => {
    diagnostic('llama_exit', { pid: proc.pid, exitCode: code, signal: sig, expected: child !== proc });
    log(`llama-server exited (code ${code}, signal ${sig})`, 'app');
    if (child !== proc) return;
    child = null;
    if (state.status !== 'idle') {
      // A crash ends in a long backtrace, so lead with the line that says why.
      const mine = logs.filter((l) => l.n >= firstSeq);
      const cause = mine.findLast((l) => /GGML_ASSERT|GGML_ABORT|\berror\b|failed/i.test(l.line) && !/exited \(code/.test(l.line));
      const tail = mine.slice(-8).map((l) => l.line).join('\n');
      const why = cause && !mine.slice(-8).includes(cause) ? `${cause.line}\n…\n` : '';
      set({ status: 'error', phase: null, error: `llama-server exited (code ${code}${sig ? `, ${sig}` : ''}).\n${why}${tail}` });
    }
  });

  // Wait for /health to report ok.
  while (token === loadToken && child === proc) {
    try {
      const r = await fetch(`${baseUrl()}/health`);
      if (r.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  if (token !== loadToken || child !== proc) return getState();
  advancePhase('template');
  try {
    const p = await (await fetch(`${baseUrl()}/props`)).json();
    const dgs = p.default_generation_settings || {};
    const caps = p.chat_template_caps || {};
    const thinking = await probeThinking(caps, p.chat_template);
    if (token !== loadToken || child !== proc) return getState();
    const readyMs = Date.now() - state.startedAt;
    remember(modelPath, { loadMs: readyMs, thinking });
    set({
      status: 'ready', phase: null, readyMs,
      props: {
        nCtx: dgs.n_ctx, defaults: dgs.params || {}, modalities: p.modalities || {},
        caps, build: p.build_info, ftype: p.model_ftype, thinking,
      },
    });
  } catch (e) {
    set({ status: 'ready', phase: null, readyMs: Date.now() - state.startedAt, props: null });
  }
  return getState();
}

// Resolve once `path` is loaded and ready, or loading it has failed / been
// replaced, or `signal` aborts. A load of the same model that is already
// underway (say, from a run that was stopped mid-load) is waited for, not restarted.
export function ensureLoaded(path, signal) {
  const st = getState();
  if (st.status === 'ready' && st.modelPath === path) return Promise.resolve(st);
  if (!(st.status === 'loading' && st.modelPath === path)) load(path, { manual: false }).catch(() => {});
  return new Promise((resolve) => {
    const finish = () => { events.off('status', check); signal.removeEventListener('abort', finish); resolve(getState()); };
    const check = (s) => { if (s.status !== 'loading' || s.modelPath !== path) finish(); };
    events.on('status', check);
    signal.addEventListener('abort', finish);
    check(getState());
  });
}

// What the last load of each model taught us: how long it took (head to head
// estimates load progress from it) and its template's thinking probe (so
// settings for a model that isn't loaded can still offer the right options).
export const runtimeFor = (modelPath) => kvGet('modelRuntime', {})[modelPath] || null;
function remember(modelPath, info) {
  const all = kvGet('modelRuntime', {});
  all[modelPath] = { ...all[modelPath], ...info, at: Date.now() };
  kvSet('modelRuntime', all);
}

// Ask llama-server to render the chat template under each thinking setting and
// compare the outputs. This tells us – for this exact template, finetunes
// included – whether thinking can be toggled, which reasoning_effort values
// the template accepts (Qwen3.8 raises on anything but low/medium/xhigh) and
// which one is its default.
const EFFORT_CANDIDATES = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export async function probeThinking(caps, template = '') {
  const messages = [{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }];
  const render = async (extra) => {
    try {
      const r = await fetch(`${baseUrl()}/apply-template`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages, ...extra }) });
      return r.ok ? (await r.json()).prompt : null;
    } catch { return null; }
  };
  const on = await render({ chat_template_kwargs: { enable_thinking: true } });
  const off = await render({ chat_template_kwargs: { enable_thinking: false } });
  const dflt = await render({});
  const out = {
    toggle: on != null && off != null && on !== off,
    defaultOn: dflt != null && dflt === on && on !== off,
    efforts: [], effortDefault: null,
    preserve: !!caps.supports_preserve_reasoning,
  };
  // Original Muse Glimmer interpolates reasoning_strength verbatim, even
  // for untrained values. Probe just its four levels using the native key.
  const strength = /\breasoning_strength\b/.test(template) && !/\breasoning_effort\b/.test(template);
  if ((strength || caps.supports_reasoning_effort || /\breasoning_effort\b/.test(template)) && on != null) {
    const seen = new Map();
    for (const lvl of strength ? ['low', 'medium', 'high', 'xhigh'] : EFFORT_CANDIDATES) {
      const r = await render(strength
        ? { chat_template_kwargs: { reasoning_strength: lvl } }
        : { chat_template_kwargs: { enable_thinking: true }, reasoning_effort: lvl });
      if (r != null) seen.set(lvl, r);
    }
    if (new Set(seen.values()).size > 1) {
      out.efforts = [...seen.keys()];
      out.effortDefault = [...seen.entries()].find(([, r]) => r === on)?.[0] || null;
      if (strength) out.strength = true;
      if (!out.toggle) out.defaultOn = true;
    }
  }
  return out;
}

export function unload(internal = false) {
  if (!internal) loadToken++;
  const proc = child;
  child = null;
  if (!internal) set({ status: 'idle', phase: null, manualModel: null, modelPath: null, mmproj: null, props: null, error: null, load: null });
  if (!proc) return Promise.resolve();
  return new Promise((resolve) => {
    const kill = setTimeout(() => proc.kill('SIGKILL'), 4000);
    proc.once('exit', () => { clearTimeout(kill); resolve(); });
    proc.kill('SIGTERM');
  });
}

export function shutdown() { if (child) child.kill('SIGKILL'); }

export function modelSummary(p) { try { return modelInfo(p); } catch { return null; } }
