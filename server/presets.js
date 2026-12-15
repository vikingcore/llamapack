// Built-in recommended sampler presets, taken from the official model cards.
// A preset sits between llama-server's defaults and the user's model defaults.
// `think` applies when thinking is on, `noThink` when it is off.
import { modelInfo } from './models.js';

const QWEN_THINK = { temperature: 1.0, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 0, repeat_penalty: 1.0 };
const QWEN_INSTRUCT = { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, presence_penalty: 1.5, repeat_penalty: 1.0 };
const GEMMA4 = { temperature: 1.0, top_p: 0.95, top_k: 64, min_p: 0, repeat_penalty: 1.0 };

const nameOf = (m) => `${m.name || ''} ${m.basename || ''} ${m.file || ''}`;

export const PRESETS = [
  {
    id: 'qwen3.8', name: 'Qwen3.8 (official)', source: 'https://huggingface.co/Qwen/Qwen3.8-27B',
    note: 'Thinking: temp 1.0 / top-p 0.95 / top-k 20. Non-thinking: temp 0.7 / top-p 0.8 / top-k 20 / presence 1.5.',
    match: (m) => /qwen[\s_-]?3\.8/i.test(nameOf(m)),
    think: QWEN_THINK, noThink: QWEN_INSTRUCT,
  },
  {
    id: 'qwen3.6', name: 'Qwen3.6 (official)', source: 'https://huggingface.co/Qwen/Qwen3.6-27B',
    note: 'Thinking: temp 1.0 / top-p 0.95 / top-k 20. Non-thinking: temp 0.7 / top-p 0.8 / top-k 20 / presence 1.5.',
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
