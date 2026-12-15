// Sampler field definitions shared by every sampler editor.
export const GROUPS = [
  { name: 'Sampling', fields: [
    { k: 'temperature', label: 'Temperature', min: 0, max: 5, step: 0.05 },
    { k: 'top_k', label: 'Top K', min: 0, max: 500, step: 1, int: true, hint: '0 = off' },
    { k: 'top_p', label: 'Top P', min: 0, max: 1, step: 0.01, hint: '1 = off' },
    { k: 'min_p', label: 'Min P', min: 0, max: 1, step: 0.01, hint: '0 = off' },
    { k: 'max_tokens', label: 'Max tokens', min: -1, max: 262144, step: 1, int: true, hint: '-1 = unlimited' },
    { k: 'seed', label: 'Seed', min: -1, max: 4294967295, step: 1, int: true, hint: '-1 = random' },
  ] },
  { name: 'Penalties', fields: [
    { k: 'repeat_penalty', label: 'Repeat penalty', min: 0, max: 3, step: 0.01, hint: '1 = off' },
    { k: 'repeat_last_n', label: 'Repeat last N', min: -1, max: 8192, step: 1, int: true, hint: '-1 = ctx' },
    { k: 'presence_penalty', label: 'Presence penalty', min: -2, max: 2, step: 0.05 },
    { k: 'frequency_penalty', label: 'Frequency penalty', min: -2, max: 2, step: 0.05 },
  ] },
  { name: 'DRY', fields: [
    { k: 'dry_multiplier', label: 'Multiplier', min: 0, max: 5, step: 0.05, hint: '0 = off' },
    { k: 'dry_base', label: 'Base', min: 1, max: 4, step: 0.05 },
    { k: 'dry_allowed_length', label: 'Allowed length', min: 1, max: 20, step: 1, int: true },
    { k: 'dry_penalty_last_n', label: 'Penalty last N', min: -1, max: 8192, step: 1, int: true },
  ] },
  { name: 'XTC', fields: [
    { k: 'xtc_probability', label: 'Probability', min: 0, max: 1, step: 0.01, hint: '0 = off' },
    { k: 'xtc_threshold', label: 'Threshold', min: 0, max: 0.5, step: 0.01 },
  ] },
  { name: 'Other', fields: [
    { k: 'typical_p', label: 'Typical P', min: 0, max: 1, step: 0.01, hint: '1 = off' },
    { k: 'top_n_sigma', label: 'Top-n σ', min: -1, max: 10, step: 0.1, hint: '-1 = off' },
    { k: 'dynatemp_range', label: 'Dynatemp range', min: 0, max: 5, step: 0.05 },
    { k: 'dynatemp_exponent', label: 'Dynatemp exp.', min: 0, max: 5, step: 0.05 },
    { k: 'mirostat', label: 'Mirostat', min: 0, max: 2, step: 1, int: true, hint: '0 off · 1 · 2' },
    { k: 'mirostat_tau', label: 'Mirostat τ', min: 0, max: 10, step: 0.1 },
    { k: 'mirostat_eta', label: 'Mirostat η', min: 0, max: 1, step: 0.01 },
  ] },
];
export const FIELDS = GROUPS.flatMap((g) => g.fields);
export const KEYS = [...FIELDS.map((f) => f.k), 'stop'];

// Map llama-server /props default keys → our keys where they differ.
export function serverDefaults(props) {
  const d = props?.defaults || {};
  const out = {};
  for (const f of FIELDS) {
    let v = d[f.k];
    if (f.k === 'max_tokens') v = d.n_predict ?? d.max_tokens;
    if (f.k === 'seed' && v === 4294967295) v = -1;
    if (typeof v === 'number') out[f.k] = Math.round(v * 1e4) / 1e4;
  }
  return out;
}

// GGUF-embedded recommended values (general.sampling.*) when no server is running.
export function ggufDefaults(meta) {
  const s = meta?.sampling || {};
  const out = {};
  if (s.temp != null) out.temperature = s.temp;
  for (const k of ['top_k', 'top_p', 'min_p']) if (s[k] != null) out[k] = Math.round(s[k] * 1e4) / 1e4;
  return out;
}

export function cleanLayer(obj) {
  const out = {};
  for (const k of KEYS) {
    const v = obj?.[k];
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) continue;
    out[k] = v;
  }
  return out;
}
