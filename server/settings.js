// App settings plus the layering rules that decide which sampler values,
// system prompt and thinking mode a chat actually uses.
import { generationLayers } from '../public/js/model-choice.js';
import { promptText, chatSystem } from '../public/js/roleplay.js';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { kvGet, kvSet, profileGet, promptGet, agentGet, FILES_DIR } from './db.js';
import { presetFor } from './presets.js';

// Sampler keys we forward to llama-server. Anything unset is left to the
// server, which falls back to the GGUF's own recommended values.
export const SAMPLER_KEYS = [
  'temperature', 'top_k', 'top_p', 'min_p', 'max_tokens', 'seed',
  'repeat_penalty', 'repeat_last_n', 'presence_penalty', 'frequency_penalty',
  'dry_multiplier', 'dry_base', 'dry_allowed_length', 'dry_penalty_last_n',
  'xtc_probability', 'xtc_threshold', 'typical_p', 'top_n_sigma',
  'dynatemp_range', 'dynatemp_exponent', 'mirostat', 'mirostat_tau', 'mirostat_eta', 'stop',
];

export const LOAD_DEFAULTS = {
  ctx: 8192,          // context size in tokens (UI steps in 4096)
  ngl: 'auto',        // GPU layers: 'auto' lets llama-server --fit decide
  flashAttn: 'auto',
  cacheTypeK: 'f16',
  cacheTypeV: 'f16',
  vision: true,       // load mmproj when one is available
  mmproj: '',         // explicit projector path; '' = auto-detect local or shared
  cacheRam: 8192,     // MiB of host RAM for cross-chat prompt caching (-cram)
  swaFull: false,
  mlock: false,
  threads: 0,         // 0 = llama-server default
  batch: 0,
  ubatch: 0,
  extraArgs: '',
};

function guessFolders() {
  const home = os.homedir();
  return [path.join(home, '.lmstudio/models'), path.join(home, '.cache/lm-studio/models'), path.join(home, 'models')]
    .filter((p) => fs.existsSync(p));
}

// Text to speech (server/tts.js): Qwen3-TTS via mlx-audio in a Python worker.
export const TTS_DEFAULTS = {
  enabled: false,
  python: fs.existsSync('/opt/homebrew/bin/python3') ? '/opt/homebrew/bin/python3' : 'python3',
  model: 'mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit',
  voiceDir: '',                            // optional folder of reference clips and transcripts
  voice: '',                               // file name in voiceDir; '' = the model's own voice
};

// Tool calling (server/tools.js). Every tool starts off; a chat only sends
// tools while its Tools chip is on.
export const TOOLS_DEFAULTS = {
  on: {},                    // tool name → enabled
  ask: { fetch_page: true, list_files: true, search_files: true, read_file: true }, // tool name → ask before running
  folders: [FILES_DIR],      // read-only folders list_files/read_file may see
  search: 'duckduckgo',      // duckduckgo | brave | tavily | searxng
  braveKey: '',
  tavilyKey: '',
  searxngUrl: '',
  guide: true,               // add today's date + when-to-use-tools note to the system prompt
  guideText: '',             // '' = the built-in note
};

const APP_DEFAULTS = {
  modelDirs: null,           // filled lazily from guessFolders()
  llamaServer: 'llama-server',
  llamaPort: 8181,
  userName: 'User',
  load: LOAD_DEFAULTS,       // global default load settings for every model
  prewarmOnOpen: false,      // pre-process system prompt/history when a chat opens
  autoloadLast: false,
  favorites: [],             // model paths starred in the picker, shown first
  headToHead: false,         // head to head mode: one message, two models, side by side
  tts: TTS_DEFAULTS,
  tools: TOOLS_DEFAULTS,
};

export function getSettings() {
  const s = { ...APP_DEFAULTS, ...kvGet('settings', {}) };
  s.load = { ...LOAD_DEFAULTS, ...(s.load || {}) };
  s.tts = { ...TTS_DEFAULTS, ...(s.tts || {}) };
  const t = s.tools || {};
  s.tools = { ...TOOLS_DEFAULTS, ...t, on: { ...TOOLS_DEFAULTS.on, ...t.on }, ask: { ...TOOLS_DEFAULTS.ask, ...t.ask } };
  if (!Array.isArray(s.tools.folders)) s.tools.folders = TOOLS_DEFAULTS.folders;
  if (!Array.isArray(s.modelDirs)) s.modelDirs = guessFolders();
  if (!Array.isArray(s.favorites)) s.favorites = [];
  return s;
}
export function saveSettings(patch) {
  const cur = getSettings();
  const next = { ...cur, ...patch };
  if (patch.load) next.load = { ...LOAD_DEFAULTS, ...patch.load };
  if (patch.tts) next.tts = { ...cur.tts, ...patch.tts };
  if (patch.tools) next.tools = { ...cur.tools, ...patch.tools };
  kvSet('settings', next);
  return next;
}

// Model profile = per-model defaults: load settings, sampler, system prompt, thinking.
export function getProfile(modelPath) {
  const p = profileGet(modelPath);
  return { load: p.load || {}, sampler: p.sampler || {}, systemPrompt: p.systemPrompt || '', thinking: cleanThinking(p.thinking), preset: p.preset || 'auto' };
}
export function effectiveLoad(modelPath) {
  return { ...getSettings().load, ...getProfile(modelPath).load };
}

function clean(obj) {
  const out = {};
  for (const k of SAMPLER_KEYS) if (obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== '') out[k] = obj[k];
  return out;
}

// Resolve everything a generation needs for this chat + model.
// Layers (low → high): server/GGUF defaults, recommended preset, model profile,
// current model settings, optional prompt and agent overrides, chat. `probe` is the loaded template's thinking probe
// (llama.js): its defaultOn is what "auto" means, and it picks the preset's
// thinking vs non-thinking values. Without a template switch, on/off mean auto.
export function resolveChat(chat, modelPath, probe = null) {
  const thinkingDefaultOn = probe ? probe.defaultOn : true;
  const profile = modelPath ? getProfile(modelPath) : { sampler: {}, systemPrompt: '', thinking: {} };
  const prompt = chat.systemMode === 'prompt' && chat.promptId ? promptGet(chat.promptId) : null;
  let system = '';
  if (chat.systemMode === 'default') system = profile.systemPrompt;
  else if (chat.systemMode === 'prompt') system = promptText(prompt);
  else if (chat.systemMode === 'custom') system = chat.systemText;
  const baseSystem = system;
  system = chatSystem(system, chat, prompt, getSettings().userName);

  const agent = chat.roleplay?.agentId ? agentGet(chat.roleplay.agentId) : null;
  const overrides = (field, filter) => generationLayers(chat, prompt, agent, chat.activeSettings, modelPath, field, filter);
  const tLayers = { model: cleanThinking(profile.thinking), ...overrides('thinking', cleanThinking) };
  const thinking = Object.assign({ mode: 'auto' }, ...Object.values(tLayers));
  if (probe && !probe.toggle) thinking.mode = 'auto';
  const thinkingOn = thinking.mode === 'on' || (thinking.mode === 'auto' && thinkingDefaultOn);

  const preset = modelPath ? presetFor(modelPath, profile.preset) : null;
  const layers = {
    preset: preset ? clean(thinkingOn ? preset.think : preset.noThink) : {},
    model: clean(profile.sampler), ...overrides('sampler', clean),
  };
  const sampler = Object.assign({}, ...Object.values(layers));
  const source = {};
  for (const [name, l] of Object.entries(layers)) for (const k of Object.keys(l)) source[k] = name;
  for (const [name, l] of Object.entries(tLayers)) for (const k of Object.keys(l)) source[`thinking.${k}`] = name;

  return { system, baseSystem, sampler, source, layers, thinking, thinkingLayers: tLayers, prompt, preset: preset?.id || null };
}

// Thinking settings: { mode: auto|on|off, effort: auto|<template level>, budget: tokens, keep: on|off }
// Missing / empty keys inherit from the layer below.
export const THINKING_KEYS = ['mode', 'effort', 'budget', 'keep'];
export function cleanThinking(t) {
  if (typeof t === 'string') t = { mode: t }; // legacy
  const out = {};
  for (const k of THINKING_KEYS) {
    const v = t?.[k];
    if (v === undefined || v === null || v === '' || v === 'inherit') continue;
    out[k] = v;
  }
  return out;
}
