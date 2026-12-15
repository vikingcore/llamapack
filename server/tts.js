// Text-to-speech: owns one Python worker (tts_worker.py) running Qwen3-TTS via
// mlx-audio, turns a markdown reply into speakable chunks and streams the
// audio back as it's generated. One job at a time; a new one cancels the old.
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getSettings } from './settings.js';

const WORKER = path.join(import.meta.dirname, 'tts_worker.py');
const IDLE_MS = 10 * 60_000;  // unload the model after this long unused
const MAX_CHUNK = 600;        // target length for each speech request
export const AUDIO_EXTS = new Set(['.wav', '.mp3', '.flac', '.m4a', '.ogg', '.aiff']);

export const expandHome = (p) => (p?.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p || '');

// ---------- voices ----------
// A voice is an audio clip in the voice folder; a .txt with the same basename
// is its transcript, which lets Qwen3-TTS clone in ICL mode (much closer match).
export function listVoices(dir) {
  dir = expandHome(dir);
  if (!dir || !fs.existsSync(dir)) return { dir, voices: [] };
  const voices = fs.readdirSync(dir)
    .filter((n) => AUDIO_EXTS.has(path.extname(n).toLowerCase()))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .map((name) => ({ name, transcript: fs.existsSync(path.join(dir, `${path.parse(name).name}.txt`)) }));
  return { dir, voices };
}
export function voicePath(dir, name) {
  const file = path.join(expandHome(dir), path.basename(name || ''));
  return AUDIO_EXTS.has(path.extname(file).toLowerCase()) && fs.existsSync(file) ? file : null;
}
function resolveVoice(cfg) {
  if (!cfg.voice) return null;
  const audio = voicePath(cfg.voiceDir, cfg.voice);
  if (!audio) throw new Error(`Voice not found: ${cfg.voice} in ${cfg.voiceDir}`);
  const txt = audio.replace(/\.[^.]+$/, '.txt');
  const text = fs.existsSync(txt) ? fs.readFileSync(txt, 'utf8').trim() : '';
  return { audio, text: text || null };
}

// ---------- math ----------
// LaTeX → words, so "$3.7\text{ mL} \times 3$" is read as "3.7 mL times 3"
// instead of symbol by symbol. Same delimiters and $ rule as public/js/md.js
// (keep MATH_RE in sync); code spans are matched first and left alone.
const MATH_RE = /(`+)(?:(?!\n\s*\n)[\s\S])*?\1|\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\\$\w])\$(?=[^\s$])((?:\\.|[^$\n\\])*?(?:\\.|[^\s\\$]))\$(?![\w$])/g;
const TEX_TEXT = new Set(['text', 'textbf', 'textit', 'textrm', 'textsf', 'texttt', 'mbox']);
const TEX_WRAP = new Set(['mathrm', 'mathbf', 'mathit', 'mathsf', 'mathtt', 'mathcal', 'mathbb', 'boldsymbol', 'bm', 'operatorname', 'boxed', 'hat', 'bar', 'vec', 'tilde', 'overline', 'underline', 'widehat', 'dot', 'ddot']);
const TEX_BIG = { sum: 'the sum', prod: 'the product', int: 'the integral', lim: 'the limit' };
const TEX_WORDS = {
  times: 'times', cdot: 'times', div: 'divided by', pm: 'plus or minus', mp: 'minus or plus',
  approx: 'is approximately', sim: 'is about', neq: 'is not equal to', ne: 'is not equal to', equiv: 'is equivalent to',
  leq: 'is less than or equal to', le: 'is less than or equal to', geq: 'is greater than or equal to', ge: 'is greater than or equal to',
  lt: 'is less than', gt: 'is greater than', to: 'goes to', rightarrow: 'gives', longrightarrow: 'gives',
  Rightarrow: 'implies', implies: 'implies', iff: 'if and only if', infty: 'infinity', nabla: 'del',
  in: 'in', notin: 'not in', cup: 'union', cap: 'intersection', ldots: '…', cdots: '…', dots: '…', circ: 'degrees', degree: 'degrees',
  quad: '', qquad: '', left: '', right: '', big: '', Big: '', bigg: '', Bigg: '', bigl: '', bigr: '', Bigl: '', Bigr: '', displaystyle: '',
};
const TEX_SYM = { '=': ' equals ', '+': ' plus ', '-': ' minus ', '<': ' is less than ', '>': ' is greater than ', '/': ' over ', '*': ' times ' };

export function texToWords(s) {
  let i = 0, out = '';
  const cmdAt = () => { const m = /^\\([a-zA-Z]+|.?)/.exec(s.slice(i)); i += m[0].length; return m; };
  const arg = () => { // one argument: {…}, a command, or a single character
    while (s[i] === ' ') i++;
    if (s[i] === '{') {
      let d = 0, j = i;
      for (; j < s.length; j++) { if (s[j] === '\\') j++; else if (s[j] === '{') d++; else if (s[j] === '}' && !--d) break; }
      const g = s.slice(i + 1, j); i = j + 1; return g;
    }
    if (s[i] === '\\') return cmdAt()[0];
    return s[i++] ?? '';
  };
  const limits = () => {
    let lo = '', hi = '';
    for (;;) {
      while (s[i] === ' ') i++;
      if (s[i] === '_') { i++; lo = texToWords(arg()); } else if (s[i] === '^') { i++; hi = texToWords(arg()); } else return [lo, hi];
    }
  };
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      const cmd = cmdAt()[1];
      if (TEX_TEXT.has(cmd)) out += arg();
      else if (TEX_WRAP.has(cmd)) out += ` ${texToWords(arg())} `;
      else if (/^[dt]?frac$/.test(cmd)) { const a = texToWords(arg()); out += ` ${a} over ${texToWords(arg())} `; }
      else if (cmd === 'sqrt') {
        let n = '';
        if (s[i] === '[') { const j = s.indexOf(']', i); n = texToWords(s.slice(i + 1, j < 0 ? s.length : j)); i = j < 0 ? s.length : j + 1; }
        out += ` the ${!n ? 'square' : n === '3' ? 'cube' : `${n}th`} root of ${texToWords(arg())} `;
      } else if (TEX_BIG[cmd]) {
        const [lo, hi] = limits();
        out += ` ${TEX_BIG[cmd]}${lo ? `${cmd === 'lim' ? ' as' : ' from'} ${lo}` : ''}${hi ? ` to ${hi}` : ''} of `;
      } else if (cmd in TEX_WORDS) out += ` ${TEX_WORDS[cmd]} `;
      else if (/^[a-zA-Z]/.test(cmd)) out += ` ${cmd} `; // Greek letters, sin, log…
      else if (cmd === '\\') out += ', ';
      else if (cmd === '%') out += ' percent';
      else if ('$#&_{}'.includes(cmd) && cmd) out += cmd;
      else out += ' '; // spacing: \, \; \! \␣
      continue;
    }
    if (c === '^') {
      i++;
      const g = arg();
      out += g === '2' ? ' squared ' : g === '3' ? ' cubed ' : g.trim() === '\\circ' ? ' degrees ' : ` to the power of ${texToWords(g)} `;
      continue;
    }
    if (c === '_') { i++; out += ` sub ${texToWords(arg())} `; continue; }
    if (c === '{') { out += ` ${texToWords(arg())} `; continue; }
    out += TEX_SYM[c] ?? ('()[]|&~}'.includes(c) ? ' ' : c);
    i++;
  }
  return out.replace(/\s+/g, ' ').trim();
}

// ---------- text ----------
// Markdown → plain prose that reads well aloud: code, images, URLs, tables'
// rules, emoji and formatting marks are dropped; math is put into words.
export function speakable(md) {
  return (md || '')
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/^(```|~~~)[\s\S]*?(^\1|$(?![\s\S]))/gm, '\n')
    .replace(MATH_RE, (all, ticks, dd, br, pa, d) => (ticks ? all : texToWords(dd ?? br ?? pa ?? d)))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/https?:\/\/\S+?(?=[.,;:!?)]*(\s|$))/g, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*(\n|$)/gm, '') // table separator rows
    .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_, row) => row.split('|').map((c) => c.trim()).filter(Boolean).join(', '))
    .replace(/^[ \t]*([-*_])([ \t]*\1){2,}[ \t]*$/gm, '')  // horizontal rules
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*>+[ \t]?/gm, '')
    .replace(/^[ \t]*[-*+][ \t]+/gm, '')
    .replace(/^[ \t]*(\d+)[.)][ \t]+/gm, 'Number $1: ')  // otherwise the model skips the digits
    .replace(/\*\*|__|~~|\*/g, '')
    .replace(/(^|\W)_(\S[^_]*?)_(?=\W|$)/g, '$1$2')
    .replace(/\p{Extended_Pictographic}️?/gu, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ([.,;:!?])/g, '$1');
}

// One chunk per paragraph: Qwen3-TTS drifts on long inputs and paragraphs give
// the best prosody. Paragraphs over MAX_CHUNK are split at sentence ends, and
// the player leaves a short pause between chunks. Lines inside a paragraph
// (list items, table rows) get a full stop so they're read as separate phrases.
export function splitChunks(text) {
  const chunks = [];
  for (const para of text.split(/\n\s*\n/)) {
    const joined = para.split('\n').map((l) => l.trim()).filter(Boolean)
      .map((l, i, a) => (i < a.length - 1 && !/[.!?:;,…]$/.test(l) ? `${l}.` : l)).join(' ');
    if (!/[\p{L}\p{N}]/u.test(joined)) continue;
    if (joined.length <= MAX_CHUNK) { chunks.push(joined); continue; }
    let cur = '';
    for (const s of joined.split(/(?<=[.!?…])\s+/)) {
      if (cur && cur.length + s.length + 1 > MAX_CHUNK) { chunks.push(cur); cur = s; }
      else cur = cur ? `${cur} ${s}` : s;
    }
    if (cur) chunks.push(cur);
  }
  return chunks;
}

// ---------- worker ----------
let worker = null;
let idleTimer = null;

function startWorker(python, model) {
  const proc = spawn(python, [WORKER], { stdio: ['pipe', 'pipe', 'pipe'] });
  const w = { proc, python, model, sr: 24000, onMsg: null, stderr: [], dead: false };
  readline.createInterface({ input: proc.stdout }).on('line', (l) => {
    let m; try { m = JSON.parse(l); } catch { return; }
    if (m?.type) w.onMsg?.(m);
  });
  readline.createInterface({ input: proc.stderr }).on('line', (l) => {
    w.stderr.push(l);
    if (w.stderr.length > 40) w.stderr.shift();
  });
  const gone = (m) => { w.dead = true; if (worker === w) worker = null; w.onMsg?.({ type: 'exit', ...m }); };
  proc.on('exit', (code, signal) => gone({ code, signal }));
  proc.on('error', (e) => gone({ spawnError: e.message }));
  proc.stdin.on('error', () => {});
  w.send = (o) => { if (!w.dead) proc.stdin.write(`${JSON.stringify(o)}\n`); };
  w.ready = new Promise((resolve, reject) => {
    w.onMsg = (m) => {
      w.onMsg = null;
      if (m.type === 'ready') { w.sr = m.sr; resolve(w); } else reject(new Error(m.message || exitMessage(w, m)));
    };
  });
  w.ready.catch(() => {});
  w.send({ model });
  return w;
}

function exitMessage(w, m) {
  if (m.spawnError) return `Could not start ${w.python}: ${m.spawnError}`;
  // A Python traceback ends with the line that says why.
  const why = w.stderr.findLast((l) => /Error|error:|No module/.test(l));
  return `TTS worker exited (code ${m.code}${m.signal ? `, ${m.signal}` : ''})${why ? `: ${why.trim()}` : ''}`;
}

const workerFits = (cfg) => worker && !worker.dead && worker.python === cfg.python && worker.model === cfg.model;

function ensureWorker(cfg) {
  if (!workerFits(cfg)) {
    unload();
    worker = startWorker(cfg.python, cfg.model);
  }
  return worker.ready;
}

export function unload() {
  clearTimeout(idleTimer);
  const w = worker;
  worker = null;
  if (!w || w.dead) return;
  w.proc.stdin.end();
  w.proc.kill('SIGTERM');
  setTimeout(() => { if (!w.dead) w.proc.kill('SIGKILL'); }, 3000);
}
export function shutdown() { if (worker && !worker.dead) worker.proc.kill('SIGKILL'); }

// Drop the model if TTS was turned off or points at a different model/python.
export function syncSettings() {
  const cfg = getSettings().tts;
  if (worker && (!cfg.enabled || !workerFits(cfg))) unload();
}

// ---------- jobs ----------
let active = null;

// Streams { start, status, chunk, audio, done } events to `emit`.
// `voice` overrides the Settings voice for this one reading: a clip name in
// the voice folder, or NO_VOICE for the model's own voice (room agents have their own).
export const NO_VOICE = '-';
export async function speak(text, emit, signal, { voice: voiceName } = {}) {
  let finish;
  const job = { cancelled: false, w: null, finished: new Promise((r) => (finish = r)) };
  job.cancel = () => { if (!job.cancelled) { job.cancelled = true; job.w?.send({ type: 'cancel' }); } };
  const prev = active;
  active = job;
  prev?.cancel();
  signal.addEventListener('abort', job.cancel);
  clearTimeout(idleTimer);
  try {
    await prev?.finished;
    if (job.cancelled) return;
    const cfg = { ...getSettings().tts };
    if (voiceName) cfg.voice = voiceName === NO_VOICE ? '' : voiceName;
    if (!cfg.enabled) throw new Error('Text to speech is turned off in Settings');
    const chunks = splitChunks(speakable(text));
    if (!chunks.length) throw new Error('Nothing to read aloud in this message');
    const voice = resolveVoice(cfg);
    emit('start', { chunks: chunks.length, voice: cfg.voice || null, model: cfg.model });
    if (!workerFits(cfg)) emit('status', { phase: 'loading' });
    const w = job.w = await ensureWorker(cfg);
    emit('status', { phase: 'generating' });
    for (let i = 0; i < chunks.length && !job.cancelled; i++) {
      emit('chunk', { i, n: chunks.length });
      await new Promise((resolve, reject) => {
        w.onMsg = (m) => {
          if (m.type === 'audio') emit('audio', { sr: m.sr, data: m.data });
          else if (m.type === 'done') resolve();
          else if (m.type === 'error') reject(new Error(m.message));
          else if (m.type === 'exit') reject(new Error(exitMessage(w, m)));
        };
        w.send({ type: 'speak', text: chunks[i], ref_audio: voice?.audio, ref_text: voice?.text });
      }).finally(() => { w.onMsg = null; });
    }
    emit('done', { cancelled: job.cancelled });
  } finally {
    signal.removeEventListener('abort', job.cancel);
    if (active === job) {
      active = null;
      idleTimer = setTimeout(unload, IDLE_MS);
    }
    finish();
  }
}
