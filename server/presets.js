// Built-in recommended sampler presets, taken from the official model cards.
// A preset sits between llama-server's defaults and the user's model defaults.
// `think` applies when thinking is on, `noThink` when it is off.
import { modelInfo } from './models.js';

const QWEN_THINK = { temperature: 1.0, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 0, repeat_penalty: 1.0 };
const QWEN_INSTRUCT = { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, presence_penalty: 1.5, repeat_penalty: 1.0 };
const QWEN_NOTE = 'Thinking uses temperature 1.0, top-p 0.95 and presence penalty 0. Non-thinking uses 0.7, 0.8 and 1.5 respectively. Both use top-k 20, min-p 0 and repeat penalty 1.';
const MUSE_GLIMMER_15 = { temperature: 1.0, top_p: 0.95, top_k: 64 };
const GEMMA4 = { temperature: 1.0, top_p: 0.95, top_k: 64, min_p: 0, repeat_penalty: 1.0 };

const nameOf = (m) => `${m.name || ''} ${m.basename || ''} ${m.file || ''}`;
const named = (m, pattern) => [m.name, m.basename, m.file, ...(m.baseModels || [])].some(s => s && pattern.test(s));

export const PRESETS = [
  {
    id: 'qwen4', name: 'Qwen4 (official)', source: 'https://huggingface.co/Qwen/Qwen4-35B-A3B#best-practices',
    note: QWEN_NOTE,
    match: (m) => m.arch === 'qwen4exp' || m.arch === 'qwen4' || named(m, /(?:^|[^a-z0-9])qwen[\s_-]?4(?![a-z0-9]|\.\d)/i),
    think: QWEN_THINK, noThink: QWEN_INSTRUCT,
  },
  {
    id: 'muse-glimmer-1.5', name: 'Muse Glimmer 1.5 (official)', source: 'https://dev.meta.ai/docs/muse-glimmer/settings',
    note: 'Muse Glimmer 1.5 always reasons. All effort levels use temperature 1.0, top-p 0.95 and top-k 64.',
    // Glimmer 1.0 and 1.5 share the same GGUF architecture.
    match: (m) => named(m, /(?:^|[^a-z0-9])muse[\s_-]*glimmer[\s_-]*1[._-]5(?![a-z0-9]|\.\d)/i),
    think: MUSE_GLIMMER_15, noThink: MUSE_GLIMMER_15,
  },
  {
    id: 'qwen3.8', name: 'Qwen3.8 (official)', source: 'https://huggingface.co/Qwen/Qwen3.8-27B',
    note: QWEN_NOTE,
    match: (m) => /qwen[\s_-]?3\.8/i.test(nameOf(m)),
    think: QWEN_THINK, noThink: QWEN_INSTRUCT,
  },
  {
    id: 'qwen3.6', name: 'Qwen3.6 (official)', source: 'https://huggingface.co/Qwen/Qwen3.6-27B',
    note: QWEN_NOTE,
    match: (m) => /qwen[\s_-]?3\.6/i.test(nameOf(m)),
    think: QWEN_THINK, noThink: QWEN_INSTRUCT,
  },
  {
    id: 'qwen-coding', name: 'Qwen3.x precise coding', source: 'https://huggingface.co/Qwen/Qwen3.6-27B',
    note: 'Thinking: temp 0.6 / top-p 0.95 / top-k 20. Non-thinking falls back to the instruct values.',
    match: () => false,
    think: { ...QWEN_THINK, temperature: 0.6 }, noThink: QWEN_INSTRUCT,
  },
  {
    id: 'gemma4', name: 'Gemma 4 (official)', source: 'https://huggingface.co/google/gemma-4-31B-it',
    note: 'temp 1.0 / top-p 0.95 / top-k 64 for all use cases, thinking or not.',
    match: (m) => m.arch === 'gemma4',
    think: GEMMA4, noThink: GEMMA4,
  },
];

export const presetList = () => PRESETS.map(({ match, ...p }) => p);

export function matchPreset(modelPath) {
  if (!modelPath) return null;
  let info; try { info = modelInfo(modelPath); } catch { return null; }
  return PRESETS.find((p) => p.match(info))?.id || null;
}

// profilePreset: 'auto' | 'none' | preset id
export function presetFor(modelPath, profilePreset = 'auto') {
  if (profilePreset === 'none') return null;
  const id = profilePreset && profilePreset !== 'auto' ? profilePreset : matchPreset(modelPath);
  return PRESETS.find((p) => p.id === id) || null;
}
