import { characterFor } from './roleplay.js';
import { roleplayPanel } from './roleplay-ui.js';
// Right-hand panel: per-chat settings (system prompt, thinking, samplers) and
// per-model defaults (load settings, default system prompt/thinking/samplers).
import { h, $, icon, fmtCtx, fmtBytes, modelLabel, toast } from './dom.js';
import { post, put } from './api.js';
import { GROUPS, KEYS } from './samplers.js';
import {
  S, R, render, lsSet, resolve, probe, baseDefaults, activePreset, thinkingEffective, updateChat, saveProfile, loadProfile,
  loadModel, isLoaded, activeModel, refreshPrompts, schedulePrewarm,
} from './state.js';

// ---------- reusable editors ----------

const fmtVal = (v) => (Array.isArray(v) ? v.join(' | ') : v);
const switchesWithThinking = (preset) => preset && JSON.stringify(preset.think) !== JSON.stringify(preset.noThink);

/**
 * Sampler editor for one layer.
 * layer: current values at this layer; below: { key: { v, src } } inherited values;
 * onChange(nextLayer)
 */
export function samplerEditor(layer, below, onChange) {
  const cur = { ...layer };
  const commit = () => onChange(Object.fromEntries(Object.entries(cur).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length))));
  const wrap = h('div');
  GROUPS.forEach((g, gi) => {
    const nSet = g.fields.filter((f) => cur[f.k] !== undefined).length;
    const det = h('details', { class: 'sgroup', open: gi === 0 || nSet > 0 },
      h('summary', null, g.name, nSet ? h('span', { class: 'n' }, `· ${nSet} set`) : null, icon('chevron', 12)));
    for (const f of g.fields) {
      const set = cur[f.k] !== undefined;
      const inh = below[f.k];
      const input = h('input', {
        type: 'number', step: f.step, min: f.min, max: f.max, value: set ? cur[f.k] : '',
        placeholder: inh ? String(fmtVal(inh.v)) : 'default',
        onchange: (e) => {
          const v = e.target.value.trim();
          if (v === '') delete cur[f.k];
          else { const n = f.int ? parseInt(v, 10) : parseFloat(v); if (Number.isNaN(n)) return; cur[f.k] = n; }
          commit();
        },
      });
      det.append(h('div', { class: `srow ${set ? 'set' : ''}`, title: f.hint || '' },
        h('label', null, h('span', null, f.label), !set && inh?.src && inh.src !== 'server' && inh.src !== 'gguf' ? h('span', { class: 'src' }, inh.src) : null),
        input,
        set ? h('button', { class: 'x', title: 'Reset to inherited', onclick: () => { delete cur[f.k]; commit(); } }, icon('x', 12)) : h('span')));
    }
    wrap.append(det);
  });
  // stop strings
  const stopSet = Array.isArray(cur.stop) && cur.stop.length;
  wrap.append(h('details', { class: 'sgroup', open: !!stopSet },
    h('summary', null, 'Stop strings', stopSet ? h('span', { class: 'n' }, `· ${cur.stop.length}`) : null, icon('chevron', 12)),
    h('textarea', {
      rows: 2, placeholder: below.stop ? below.stop.v.join('\n') : 'One per line', value: stopSet ? cur.stop.join('\n') : '',
      onchange: (e) => { const arr = e.target.value.split('\n').filter((s) => s.length); if (arr.length) cur.stop = arr; else delete cur.stop; commit(); },
    })));
  return wrap;
}

function seg(options, value, onPick) {
  return h('div', { class: 'seg' }, options.map(([v, label]) =>
    h('button', { class: `${v === value ? 'on' : ''} ${v === 'inherit' ? 'inherit' : ''}`, onclick: () => onPick(v) }, label)));
}

/**
 * Thinking editor. t: this layer's values; below: inherited effective values;
 * allowInherit: show "inherit" choices (false for the model layer, which inherits server defaults).
 * probe: the template probe to offer options from (default: the loaded model's).
 */
export function thinkingEditor(t, below, onChange, { inheritLabel = 'Inherit', probe: forModel } = {}) {
  const p = forModel === undefined ? probe() : forModel; // head to head passes the side's own template probe
  const cur = { ...t };
  const set = (k, v) => { if (v === undefined || v === '' || v === 'inherit') delete cur[k]; else cur[k] = v; onChange({ ...cur }); };
  const wrap = h('div');
  const belowMode = below.mode || 'auto';
  wrap.append(h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Thinking'),
    seg([['inherit', `${inheritLabel} (${belowMode})`], ['auto', 'Auto'], ['on', 'On'], ['off', 'Off']], cur.mode || 'inherit', (v) => set('mode', v)),
    h('div', { class: 'help' }, p ? (p.toggle
      ? `Auto = llama-server default for this template (${p.defaultOn ? 'on' : 'off'}).`
      : 'This model\'s template has no thinking switch, so On/Off have no effect.') : 'Load the model to see what its template supports.')));

  const effs = p?.efforts || [];
  if (effs.length || cur.effort) {
    const belowEff = below.effort && below.effort !== 'auto' ? below.effort : p?.effortDefault || 'template default';
    const levels = new Set(effs);
    if (cur.effort && cur.effort !== 'auto') levels.add(cur.effort);
    wrap.append(h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Reasoning effort'),
      h('select', { onchange: (e) => set('effort', e.target.value) },
        h('option', { value: '' }, `${inheritLabel} (${belowEff})`),
        h('option', { value: 'auto', selected: cur.effort === 'auto' }, `Auto (${p?.effortDefault || 'template default'})`),
        [...levels].map((l) => h('option', { value: l, selected: cur.effort === l }, `${l}${l === p?.effortDefault ? ' (template default)' : ''}${effs.includes(l) ? '' : ' — not supported by loaded model'}`))),
      h('div', { class: 'help' }, `Levels this template accepts: ${effs.join(', ') || 'none'}.`)));
  }
  wrap.append(h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Thinking budget (tokens)'),
    h('input', {
      type: 'number', min: -1, step: 64, value: cur.budget ?? '', placeholder: below.budget != null ? String(below.budget) : 'unlimited',
      onchange: (e) => set('budget', e.target.value === '' ? undefined : parseInt(e.target.value, 10)),
    }),
    h('div', { class: 'help' }, 'Force-closes the thought block after N tokens. -1 = unlimited, 0 = no thinking.')));
  if (!p || p.preserve || cur.keep) {
    wrap.append(h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Keep thinking in history'),
      seg([['inherit', `${inheritLabel} (${below.keep || 'on'})`], ['on', 'On'], ['off', 'Off']], cur.keep || 'inherit', (v) => set('keep', v)),
      h('div', { class: 'help' }, 'On: previous turns keep their reasoning, so the cached prefix matches exactly (fastest, uses more context). Off: reasoning is stripped from older turns.')));
  }
  return wrap;
}

// ---------- panel ----------
R.panel = () => {
  const el = $('#panel');
  el.hidden = !S.panelOpen;
  if (!S.panelOpen) return;
  const tabs = [['chat', S.h2h ? 'Head to head' : S.room ? 'Room' : 'Chat'], ['model', 'Model']];
  const scrollTop = el.querySelector('.panel-body')?.scrollTop || 0;
  const body = h('div', { class: 'panel-body' }, S.panelTab === 'model' ? modelTab() : S.h2h ? R.h2hPanel() : S.room ? R.roomPanel() : chatTab());
  el.replaceChildren(
    h('div', { class: 'panel-tabs' },
      tabs.map(([k, l]) => h('button', { class: `tab ${S.panelTab === k ? 'on' : ''}`, onclick: () => { S.panelTab = k; lsSet('panelTab', k); R.panel(); } }, l)),
      h('span', { class: 'grow' }),
      h('button', { class: 'icon-btn sm', title: 'Close', onclick: () => { S.panelOpen = false; lsSet('panelOpen', '0'); render('panel', 'topbar'); } }, icon('x', 15))),
    body);
  body.scrollTop = scrollTop;
};

function chatTab() {
  if (!S.chat) return h('div', { class: 'muted' }, 'No chat');
  const c = S.chat;
  const r = resolve();
  const out = [roleplayPanel(c, r.prompt)];
  const customPrompt = () => ({ systemMode: 'custom', systemText: r.baseSystem, roleplay: { ...c.roleplay, character: characterFor(c, r.prompt) } });

  // --- system prompt ---
  const modeVal = c.systemMode === 'prompt' ? `p:${c.promptId}` : c.systemMode;
  const sel = h('select', {
    onchange: (e) => {
      const v = e.target.value;
      if (v.startsWith('p:')) updateChat({ systemMode: 'prompt', promptId: +v.slice(2) });
      else updateChat(v === 'custom' && !c.systemText ? customPrompt() : { systemMode: v });
    },
  },
  h('option', { value: 'default', selected: modeVal === 'default' }, 'Model default'),
  h('option', { value: 'none', selected: modeVal === 'none' }, 'None'),
  h('option', { value: 'custom', selected: modeVal === 'custom' }, 'Custom (this chat only)'),
  S.prompts.length ? h('optgroup', { label: 'Saved prompts' }, S.prompts.map((p) => h('option', { value: `p:${p.id}`, selected: modeVal === `p:${p.id}` }, `${p.name}${p.overrides ? ' ⚙' : ''}`))) : null);

  const ta = h('textarea', {
    rows: 6, value: c.systemMode === 'custom' ? c.systemText : r.baseSystem,
    readOnly: c.systemMode !== 'custom', placeholder: c.systemMode === 'none' ? 'No system prompt' : c.systemMode === 'default' ? 'This model has no default system prompt (set one in the Model tab)' : 'System prompt',
    style: c.systemMode !== 'custom' ? { opacity: 0.75 } : null,
    oninput: (e) => updateChat({ systemText: e.target.value }, { rerender: ['thread'] }),
  });
  out.push(h('div', { class: 'sec' },
    h('div', { class: 'sec-title' }, 'System prompt'),
    h('div', { class: 'field' }, sel),
    ta,
    h('div', { class: 'btn-row' },
      c.systemMode === 'custom' && c.systemText.trim() ? h('button', { class: 'btn sm', onclick: saveAsPrompt }, 'Save as prompt…') : null,
      c.systemMode === 'default' ? h('button', { class: 'btn sm', onclick: () => { S.panelModel = activeModel(); S.panelTab = 'model'; R.panel(); } }, 'Edit model default') : null,
      c.systemMode === 'prompt' ? h('button', { class: 'btn sm', onclick: () => import('./modals.js').then((m) => m.openPrompts(c.promptId)) }, 'Edit prompt') : null,
      c.systemMode !== 'custom' ? h('button', { class: 'btn sm ghost', onclick: () => updateChat(customPrompt()) }, 'Customize') : null),
    r.prompt?.overrides ? h('div', { class: 'note' }, `“${r.prompt.name}” overrides sampler/thinking settings (marked PROMPT below).`) : null));

  // --- thinking ---
  const belowT = { mode: 'auto', ...r.tl.model, ...r.tl.prompt };
  out.push(h('div', { class: 'sec' },
    h('div', { class: 'sec-title' }, 'Thinking', h('span', { class: 'grow' })),
    thinkingEditor(c.thinking || {}, belowT, (t) => updateChat({ thinking: t }))));

  // --- sampler ---
  const base = baseDefaults(activeModel());
  const below = {};
  for (const [k, v] of Object.entries(base.vals)) below[k] = { v, src: base.from };
  for (const [k, v] of Object.entries(r.layers.preset)) below[k] = { v, src: 'preset' };
  for (const [k, v] of Object.entries(r.layers.model)) below[k] = { v, src: 'model' };
  for (const [k, v] of Object.entries(r.layers.prompt)) below[k] = { v, src: 'prompt' };
  const nChat = Object.keys(r.layers.chat).length + Object.keys(r.tl.chat).length;
  const mode = switchesWithThinking(r.preset) ? (thinkingEffective(r.thinking) === false ? ' (non-thinking)' : ' (thinking)') : '';
  out.push(h('div', { class: 'sec' },
    h('div', { class: 'sec-title' }, 'Samplers', h('span', { class: 'grow' }), nChat ? h('span', { class: 'chip accent' }, `${nChat} chat override${nChat > 1 ? 's' : ''}`) : null),
    h('div', { class: 'help muted', style: { fontSize: '11.5px', marginBottom: '8px' } },
      `Blank fields inherit: ${base.from === 'server' ? 'llama-server/GGUF' : 'GGUF'} defaults → ${r.preset ? `${r.preset.name} preset${mode} → ` : ''}model defaults → prompt → this chat.`),
    samplerEditor(c.sampler || {}, below, (next) => updateChat({ sampler: next }, { rerender: ['panel'] })),
    h('div', { class: 'btn-row' },
      nChat && activeModel() ? h('button', { class: 'btn sm', title: 'Merge this chat\'s overrides into the model defaults and clear them here', onclick: promoteToModel }, 'Save as model defaults') : null,
      nChat && r.prompt ? h('button', { class: 'btn sm', title: 'Store these overrides in the saved prompt', onclick: () => promoteToPrompt(r.prompt) }, 'Save to prompt') : null,
      nChat ? h('button', { class: 'btn sm ghost', title: 'Clear this chat\'s thinking and sampler overrides, back to the model defaults / preset. The model remembers this for next time too.', onclick: () => updateChat({ sampler: {}, thinking: {} }) }, 'Reset to defaults') : null)));
  return out;
}

async function saveAsPrompt() {
  const name = prompt('Name for this prompt');
  if (!name) return;
  const p = await post('/api/prompts', { name, text: S.chat.systemText });
  await refreshPrompts();
  updateChat({ systemMode: 'prompt', promptId: p.id });
  toast('Saved prompt');
}
async function promoteToModel() {
  const path = activeModel();
  const prof = S.profilePath === path ? S.profile : (await loadProfile(path), S.profile);
  await saveProfile(path, { sampler: { ...prof.sampler, ...S.chat.sampler }, thinking: { ...prof.thinking, ...S.chat.thinking } });
  updateChat({ sampler: {}, thinking: {} });
  toast(`Saved as defaults for ${modelLabel(path)}`);
}
async function promoteToPrompt(p) {
  await put(`/api/prompts/${p.id}`, { ...p, overrides: true, sampler: { ...p.sampler, ...S.chat.sampler }, thinking: { ...p.thinking, ...S.chat.thinking } });
  await refreshPrompts();
  updateChat({ sampler: {}, thinking: {} });
  toast(`Saved to “${p.name}”`);
}

// ---------- model tab ----------
const KV_TYPES = ['f16', 'bf16', 'q8_0', 'q5_1', 'q5_0', 'q4_1', 'q4_0', 'iq4_nl', 'f32'];

function modelTab() {
  const path = S.panelModel || activeModel();
  if (!path) return h('div', { class: 'empty-state', style: { margin: '40px 0' } }, h('p', null, 'No model selected.'), h('button', { class: 'btn', onclick: () => import('./modals.js').then((m) => m.openModelPicker()) }, 'Choose a model'));
  if (S.profilePath !== path) { loadProfile(path).then(() => R.panel()); return h('div', { class: 'muted', style: { padding: '14px 0' } }, 'Loading…'); }
  const info = S.modelInfo || {};
  const prof = S.profile || { load: {}, sampler: {}, thinking: {}, systemPrompt: '' };
  const load = S.profileLoad || {};
  const loaded = isLoaded(path);
  const running = loaded ? S.server.load : null;
  const dirty = running && JSON.stringify(normLoad(running)) !== JSON.stringify(normLoad(load));
  const out = [];

  // --- header ---
  out.push(h('div', { class: 'sec' },
    h('div', { style: { fontWeight: 600, marginBottom: '6px', wordBreak: 'break-all' } }, modelLabel(path)),
    h('dl', { class: 'kv' },
      h('dt', null, 'Arch'), h('dd', null, info.arch || '—'),
      h('dt', null, 'Size'), h('dd', null, `${info.sizeLabel || '?'} · ${info.quant || '?'} · ${fmtBytes(info.size)}`),
      h('dt', null, 'Train ctx'), h('dd', null, info.ctxTrain ? info.ctxTrain.toLocaleString() : '—'),
      h('dt', null, 'Layers'), h('dd', null, info.layers ?? '—'),
      loaded && S.server.props?.thinking ? [h('dt', null, 'Thinking'), h('dd', null, thinkingSummary(S.server.props.thinking))] : null,
      loaded ? [h('dt', null, 'Vision'), h('dd', null, S.server.mmproj ? S.server.mmproj.split('/').pop() : 'off')] : null,
      h('dt', null, 'Path'), h('dd', { title: path }, path)),
    h('div', { class: 'btn-row' },
      loaded
        ? h('button', { class: `btn sm ${dirty ? 'primary' : ''}`, onclick: () => loadModel(path) }, icon('refresh', 13), dirty ? 'Reload to apply' : 'Reload')
        : h('button', { class: 'btn sm primary', disabled: S.server.status === 'loading', onclick: () => loadModel(path) }, 'Load model'),
      S.panelModel ? h('button', { class: 'btn sm ghost', onclick: () => { S.panelModel = null; R.panel(); } }, 'Back to active') : null)));

  // --- load settings ---
  const setLoad = async (k, v) => { await saveProfile(path, { load: { ...prof.load, [k]: v } }); R.panel(); };
  const maxCtx = info.ctxTrain || 131072;
  const ctxVal = Math.min(load.ctx || 4096, maxCtx);
  const out1 = h('output', null, fmtCtx(ctxVal));
  const range = h('input', {
    type: 'range', min: 4096, max: Math.max(4096, Math.ceil(maxCtx / 4096) * 4096), step: 4096, value: ctxVal,
    oninput: (e) => { out1.textContent = fmtCtx(Math.min(+e.target.value, maxCtx)); },
    onchange: (e) => setLoad('ctx', Math.min(+e.target.value, maxCtx)),
  });
  const mm = info.mmprojs || S.modelInfo?.mmprojs;
  out.push(h('div', { class: 'sec' },
    h('div', { class: 'sec-title' }, 'Load settings', h('span', { class: 'grow' }), dirty ? h('span', { class: 'chip accent' }, 'reload needed') : null),
    h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Context size', h('span', { class: 'grow' }), h('span', { class: 'muted mono', style: { fontSize: '11px' } }, `max ${fmtCtx(maxCtx)}`)),
      h('div', { class: 'ctx-row' }, range, out1)),
    h('div', { class: 'field row' },
      h('div', { class: 'grow' }, h('div', { class: 'field-label' }, 'GPU layers'),
        h('input', { type: 'text', value: load.ngl ?? 'auto', placeholder: 'auto', onchange: (e) => setLoad('ngl', e.target.value.trim() === '' || e.target.value.trim() === 'auto' ? 'auto' : parseInt(e.target.value, 10)) })),
      h('div', { class: 'grow' }, h('div', { class: 'field-label' }, 'Flash attention'),
        h('select', { onchange: (e) => setLoad('flashAttn', e.target.value) }, ['auto', 'on', 'off'].map((v) => h('option', { value: v, selected: load.flashAttn === v }, v))))),
    h('div', { class: 'field row' },
      h('div', { class: 'grow' }, h('div', { class: 'field-label' }, 'KV cache K'),
        h('select', { onchange: (e) => setLoad('cacheTypeK', e.target.value) }, KV_TYPES.map((v) => h('option', { value: v, selected: load.cacheTypeK === v }, v)))),
      h('div', { class: 'grow' }, h('div', { class: 'field-label' }, 'KV cache V'),
        h('select', { onchange: (e) => setLoad('cacheTypeV', e.target.value) }, KV_TYPES.map((v) => h('option', { value: v, selected: load.cacheTypeV === v }, v))))),
    h('div', { class: 'field' },
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!load.vision, onchange: (e) => setLoad('vision', e.target.checked) }), 'Vision (load mmproj projector)'),
      load.vision ? h('select', { style: { marginTop: '6px' }, onchange: (e) => setLoad('mmproj', e.target.value) },
        h('option', { value: '' }, 'Auto-detect projector'),
        (mm || []).map((p) => h('option', { value: p.path, selected: load.mmproj === p.path, title: p.path },
          `${p.file} (${p.quant || '?'})${p.shared ? ` · ${p.path.split('/').at(-2)}` : ''}`))) : null),
    h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Prompt cache RAM (MiB)'),
      h('input', { type: 'number', min: -1, step: 1024, value: load.cacheRam, onchange: (e) => setLoad('cacheRam', parseInt(e.target.value, 10)) }),
      h('div', { class: 'help' }, 'Host-RAM cache of previous prompts (-cram). Lets you switch chats and come back without reprocessing. 0 = off, -1 = unlimited.')),
    h('details', { class: 'sgroup' }, h('summary', null, 'Advanced', icon('chevron', 12)),
      h('div', { class: 'field' }, h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!load.swaFull, onchange: (e) => setLoad('swaFull', e.target.checked) }), 'Full-size SWA cache'),
        h('div', { class: 'help' }, 'Gemma-style sliding-window models: better prefix reuse when editing earlier messages, at the cost of memory.')),
      h('div', { class: 'field' }, h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!load.mlock, onchange: (e) => setLoad('mlock', e.target.checked) }), 'mlock (keep model in RAM)')),
      h('div', { class: 'field row' },
        numField('Threads', load.threads, (v) => setLoad('threads', v)),
        numField('Batch', load.batch, (v) => setLoad('batch', v)),
        numField('µBatch', load.ubatch, (v) => setLoad('ubatch', v))),
      h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Extra llama-server args'),
        h('input', { type: 'text', class: 'mono', value: load.extraArgs || '', placeholder: 'e.g. --spec-type draft-mtp', onchange: (e) => setLoad('extraArgs', e.target.value) }))),
    Object.keys(prof.load || {}).length ? h('div', { class: 'btn-row' }, h('button', { class: 'btn sm ghost', onclick: async () => { await saveProfile(path, { load: {} }); R.panel(); } }, 'Reset load settings to global defaults')) : null));

  // --- defaults ---
  out.push(h('div', { class: 'sec' },
    h('div', { class: 'sec-title' }, 'Default system prompt'),
    h('textarea', {
      rows: 4, value: prof.systemPrompt || '', placeholder: 'Used by chats set to “Model default”',
      onchange: async (e) => { await saveProfile(path, { systemPrompt: e.target.value }); render('thread'); schedulePrewarm(); },
    })));
  out.push(h('div', { class: 'sec' },
    h('div', { class: 'sec-title' }, 'Default thinking'),
    thinkingEditor(prof.thinking || {}, { mode: 'auto' }, async (t) => { await saveProfile(path, { thinking: t }); render('panel', 'composer'); schedulePrewarm(); }, { inheritLabel: 'Server' })));

  const base = baseDefaults();
  const below = {};
  for (const [k, v] of Object.entries(base.vals)) below[k] = { v, src: base.from };
  const preset = activePreset(prof);
  const pOn = S.chat ? thinkingEffective(resolve().thinking) !== false : true;
  if (preset) for (const [k, v] of Object.entries(pOn ? preset.think : preset.noThink)) below[k] = { v, src: 'preset' };
  const matched = (S.presets || []).find((p) => p.id === S.presetMatch);
  out.push(h('div', { class: 'sec' },
    h('div', { class: 'sec-title' }, 'Recommended preset'),
    h('select', { onchange: async (e) => { await saveProfile(path, { preset: e.target.value }); render('panel'); schedulePrewarm(); } },
      h('option', { value: 'auto', selected: (prof.preset || 'auto') === 'auto' }, `Auto${matched ? ` (${matched.name})` : ' (no match)'}`),
      h('option', { value: 'none', selected: prof.preset === 'none' }, 'None (llama-server / GGUF defaults)'),
      (S.presets || []).map((p) => h('option', { value: p.id, selected: prof.preset === p.id }, p.name))),
    preset ? h('div', { class: 'help muted', style: { fontSize: '11.5px', marginTop: '6px' } }, preset.note, ' ',
      h('a', { href: preset.source, target: '_blank', rel: 'noopener' }, 'Source')) : null,
    switchesWithThinking(preset) ? h('div', { class: 'note' }, `Currently using the ${pOn ? 'thinking' : 'non-thinking'} values — it switches automatically with the thinking toggle.`) : null));
  out.push(h('div', { class: 'sec' },
    h('div', { class: 'sec-title' }, 'Default samplers'),
    h('div', { class: 'help muted', style: { fontSize: '11.5px', marginBottom: '8px' } },
      base.from === 'server' ? 'Placeholders are llama-server\'s effective defaults (includes the GGUF\'s recommended values).' : 'Placeholders are the GGUF\'s recommended values. Load the model to see all server defaults.'),
    samplerEditor(prof.sampler || {}, below, async (next) => { await saveProfile(path, { sampler: next }); render('panel'); })));
  return out;
}

function numField(label, value, set) {
  return h('div', { class: 'grow' }, h('div', { class: 'field-label' }, label),
    h('input', { type: 'number', min: 0, value: value || '', placeholder: 'auto', onchange: (e) => set(e.target.value === '' ? 0 : parseInt(e.target.value, 10)) }));
}
function normLoad(l) { const o = {}; for (const k of Object.keys(l).sort()) o[k] = l[k]; return o; }
function thinkingSummary(t) {
  const parts = [t.toggle ? `toggle (default ${t.defaultOn ? 'on' : 'off'})` : 'no toggle'];
  if (t.efforts?.length) parts.push(`effort: ${t.efforts.join('/')}`);
  if (t.preserve) parts.push('preserve');
  return parts.join(' · ');
}
