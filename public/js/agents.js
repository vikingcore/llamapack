import { sharedModel } from './model-choice.js';
import { promptText } from './roleplay.js';
// Agents: a name, an avatar and how the agent runs (model, system prompt,
// samplers, thinking). The Agents dialog keeps a library of them for reuse;
// a room keeps its own copy of each member (see server/room.js).
import { get, post, put, del, uploadImage } from './api.js';
import { h, icon, modelLabel, toast } from './dom.js';
import { S, R, render, refreshAgents, loadProfile, modelInfoFor, lsSet } from './state.js';
import { samplerEditor, thinkingEditor } from './panel.js';
import { modal, openModelPicker } from './modals.js';

// ---------- avatar ----------
export const COLORS = ['#d9822b', '#3a86d4', '#2f9e6e', '#c2477c', '#8a5cd1', '#c44f3a', '#2a9bb0', '#7c8a2a', '#5866c9', '#8c6a4f'];
export function colorFor(name = '') {
  let n = 0;
  for (const ch of name) n = (n * 31 + ch.codePointAt(0)) >>> 0;
  return COLORS[n % COLORS.length];
}
const initials = (name) => (name.trim().split(/\s+/).map((w) => [...w][0]).join('').slice(0, 2) || '?').toUpperCase();
export const agentColor = (a) => a.color || colorFor(a.name || '');

// An uploaded image, else an emoji, else initials, on the agent's colour.
export function avatar(a, size = 32) {
  const style = { width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * (a.emoji ? 0.56 : 0.4))}px`, background: a.avatar ? 'var(--surface-2)' : agentColor(a) };
  if (!a.avatar && !a.emoji) style.background = `color-mix(in srgb, ${style.background} 72%, black)`;
  return h('span', { class: 'av', style, 'aria-hidden': 'true' }, a.avatar ? h('img', { src: `/images/${a.avatar}`, alt: '' }) : a.emoji || initials(a.name || '?'));
}

export const blankAgent = (name = 'Agent') => ({ name, avatar: '', emoji: '', color: '', voice: '', model: null, system: { mode: 'custom', promptId: null, text: '' }, sampler: {}, thinking: {} });
// The parts of an agent that describe it (not its library id or a room's member fields).
export const agentFields = ({ name, avatar, emoji, color, voice = '', model, system, sampler, thinking }) => structuredClone({ name, avatar, emoji, color, voice, model, system, sampler, thinking });

// Clips in the text-to-speech voice folder (Settings → Text to speech), fetched once per page.
let voices = null;
function voiceList(onReady) {
  if (voices === null) {
    voices = 'loading';
    get('/api/tts/voices').then((r) => { voices = r.voices || []; onReady?.(); }).catch(() => { voices = []; });
  }
  return Array.isArray(voices) ? voices : [];
}

// ---------- per-model info (profile, last load's template probe) ----------
// A model's thinking options: from the live server when it's loaded, else as its last load found them.
export function probeFor(path, onReady) {
  if (path && S.server.status === 'ready' && S.server.modelPath === path) return S.server.props?.thinking || null;
  return modelInfoFor(path, onReady)?.runtime?.thinking || null;
}

function openModelTab(path) {
  S.panelModel = path; S.panelOpen = true; S.panelTab = 'model'; lsSet('panelOpen', '1');
  loadProfile(path).then(() => render('panel', 'topbar'));
}

// A configured model is fixed in a chat. An empty local choice follows the
// manual model, even after another speaker temporarily loads a different one.
export function modelField({ label = 'Model', value, fixed, onPick, library = false }) {
  const path = fixed || value;
  const empty = library ? 'No model override' : 'Use loaded model';
  const help = fixed ? 'Set in the character or agent configuration.'
    : library ? 'Only used when character settings are enabled in a chat or room.'
    : value ? 'Applies only here. Choose “Use loaded model” to clear.' : 'Follows the model selected in the top bar.';
  return h('div', { class: 'field' }, h('div', { class: 'field-label' }, label),
    h('div', { class: 'row' },
      h('button', { class: 'btn grow model-pick', disabled: !!fixed, title: path || empty,
        onclick: () => openModelPicker({ title: label, current: value, clearLabel: empty, onPick }),
      }, icon('cube', 13), h('span', { class: 'grow' }, path ? modelLabel(path) : empty), fixed ? null : icon('chevron', 12)),
      path ? h('button', { class: 'icon-btn', title: 'Model settings', onclick: () => openModelTab(path) }, icon('gear', 15)) : null),
    h('div', { class: 'help' }, help));
}

// ---------- editor ----------
const SYS_LABELS = { none: 'None: the raw model, no system prompt', default: 'Model default', custom: 'Custom' };

/**
 * Form for agent `a`, which it edits in place. `onChange()` runs after every edit.
 */
export function agentEditor(a, onChange, { room = false, showOverrides = true, fixedModel = () => null } = {}) {
  const wrap = h('div', { class: 'agent-edit' });
  const draw = () => {
    if (!wrap.isConnected && wrap.childNodes.length) return;
    const scroller = wrap.closest('.modal-body, .pedit');
    const top = scroller?.scrollTop;
    wrap.replaceChildren(...fields().filter(Boolean));
    if (scroller) scroller.scrollTop = top;
  };
  const changed = (redraw = false) => { onChange(); if (redraw) draw(); };

  function fields() {
    let preview = avatar(a, 64);
    const repaint = () => { const next = avatar(a, 64); preview.replaceWith(next); preview = next; };
    const fileIn = h('input', {
      type: 'file', accept: 'image/*', hidden: true,
      onchange: async (e) => {
        const f = e.target.files[0]; e.target.value = '';
        if (!f) return;
        try { a.avatar = await uploadImage(f); changed(true); } catch (err) { toast(err.message, 'error'); }
      },
    });
    const sysVal = a.system.mode === 'prompt' ? `p:${a.system.promptId}` : a.system.mode;
    const prompt = a.system.mode === 'prompt' ? S.prompts.find((p) => p.id === a.system.promptId) : null;
    const fixed = fixedModel();
    const probe = showOverrides ? probeFor(fixed || a.model || sharedModel(S.server), draw) : null;
    const hasOverrides = !!(fixed || a.model || Object.keys(a.sampler || {}).length || Object.keys(a.thinking || {}).length);
    return [
      h('div', { class: 'agent-id' },
        preview,
        h('div', { class: 'grow' },
          h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Name'),
            h('input', { type: 'text', value: a.name, placeholder: 'Agent', oninput: (e) => { a.name = e.target.value; repaint(); changed(); } })),
          h('div', { class: 'agent-look' },
            fileIn,
            h('button', { class: 'btn sm', onclick: () => fileIn.click() }, icon('image', 13), a.avatar ? 'Change image' : 'Image'),
            a.avatar ? h('button', { class: 'btn sm ghost', onclick: () => { a.avatar = ''; changed(true); } }, 'Remove image') : null,
            h('input', { type: 'text', class: 'emoji-in', value: a.emoji, placeholder: 'Emoji', title: 'An emoji instead of initials', maxLength: 8, oninput: (e) => { a.emoji = [...e.target.value.trim()].slice(0, 2).join(''); repaint(); changed(); } }),
            a.avatar ? null : h('div', { class: 'swatches' }, COLORS.map((c) => h('button', {
              class: `sw ${agentColor(a) === c ? 'on' : ''}`, style: { background: c }, title: 'Colour',
              onclick: () => { a.color = c; changed(true); },
            })))))),

      h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'System prompt', h('span', { class: 'grow' }),
        h('span', { class: 'muted', style: { fontSize: '11px' } }, '{{char}} = this agent\'s name, {{user}} = yours')),
        h('select', {
          onchange: (e) => {
            const v = e.target.value;
            a.system = v.startsWith('p:') ? { ...a.system, mode: 'prompt', promptId: +v.slice(2) } : { ...a.system, mode: v };
            changed(true);
          },
        },
        ['none', 'default', 'custom'].map((k) => h('option', { value: k, selected: sysVal === k }, SYS_LABELS[k])),
        S.prompts.length ? h('optgroup', { label: 'Saved prompts' }, S.prompts.map((p) => h('option', { value: `p:${p.id}`, selected: sysVal === `p:${p.id}` }, p.name))) : null),
        a.system.mode === 'custom' ? h('textarea', { rows: 6, style: { marginTop: '6px' }, value: a.system.text, placeholder: 'Who this agent is and how it talks', oninput: (e) => { a.system.text = e.target.value; changed(); } }) : null,
        prompt ? h('textarea', { rows: 4, style: { marginTop: '6px', opacity: 0.75 }, value: promptText(prompt), readOnly: true }) : null,
        h('div', { class: 'help' }, {
          none: 'Nothing but the conversation (and the room\'s own context, if it adds one).',
          default: 'The default system prompt from this model\'s Model tab.',
          custom: '', prompt: prompt?.overrides ? 'This prompt includes optional sampler and thinking overrides.' : '',
        }[a.system.mode] || '')),

      S.settings.tts?.enabled ? h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Voice'),
        h('select', { onchange: (e) => { a.voice = e.target.value; changed(); } },
          h('option', { value: '', selected: !a.voice }, `Default (${S.settings.tts.voice || 'the TTS model\'s own'})`),
          h('option', { value: '-', selected: a.voice === '-' }, 'The TTS model\'s own voice'),
          voiceList(draw).map((v) => h('option', { value: v.name, selected: a.voice === v.name }, v.name)),
          a.voice && a.voice !== '-' && !voiceList().some((v) => v.name === a.voice) ? h('option', { value: a.voice, selected: true }, `${a.voice} (not in the voice folder)`) : null),
        h('div', { class: 'help' }, 'Used when you press Speak on this agent\'s messages. Clips come from the voice folder in Settings → Text to speech.')) : null,
      showOverrides ? h('details', { class: 'sgroup', open: hasOverrides },
        h('summary', null, 'Model & generation overrides', hasOverrides ? h('span', { class: 'n' }, '· set') : null, icon('chevron', 12)),
        modelField({ label: room ? 'Model for this room' : 'Agent model', library: !room, value: a.model, fixed,
          onPick: (path) => { a.model = path; changed(true); } }),

        h('details', { class: 'sgroup', open: Object.keys(a.thinking || {}).length > 0 },
          h('summary', null, 'Thinking', Object.keys(a.thinking || {}).length ? h('span', { class: 'n' }, `· ${Object.keys(a.thinking).length} set`) : null, icon('chevron', 12)),
          thinkingEditor(a.thinking || {}, { mode: 'auto' }, (t) => { a.thinking = t; changed(true); }, { inheritLabel: 'Model', probe })),
        h('details', { class: 'sgroup', open: Object.keys(a.sampler || {}).length > 0 },
          h('summary', null, 'Samplers', Object.keys(a.sampler || {}).length ? h('span', { class: 'n' }, `· ${Object.keys(a.sampler).length} set`) : null, icon('chevron', 12)),
          h('div', { class: 'help muted', style: { fontSize: '11.5px', marginBottom: '6px' } }, 'Blank fields inherit the current settings.'),
          samplerEditor(a.sampler || {}, {}, (s) => { a.sampler = s; changed(true); })))
        : h('div', { class: 'help' }, 'This room shares the loaded model and settings. Enable per-agent settings in the Room panel to customize them.'),
    ];
  }
  draw();
  return wrap;
}

// ---------- library ----------
/**
 * The Agents dialog: saved agents, edited in place and saved shortly after
 * each change. `onUse(agent)`, when given, adds a button that hands the
 * selected agent back (a room adds it as a member).
 */
export async function openAgents({ selectId = null, onUse = null, useLabel = onUse ? 'Add to room' : 'Start chat' } = {}) {
  onUse ||= (a) => R.startAgentChat(a);
  await refreshAgents();
  const snap = (a) => JSON.stringify(a);
  let edit = null, savedSnap = null, timer = null, saving = null, failed = null;
  const listEl = h('div', { class: 'plist' });
  const editEl = h('div', { class: 'pedit' });
  const status = h('span', { class: 'save-status' });
  const dirty = () => !!edit && snap(edit) !== savedSnap;

  const drawStatus = () => {
    status.textContent = saving ? 'Saving…' : failed ? `Not saved: ${failed}` : dirty() ? 'Unsaved changes' : edit?.id ? 'All changes saved' : '';
    status.classList.toggle('err', !!failed && !saving);
  };
  const item = (a, on, onclick) => h('div', { class: `pitem agent-item ${on ? 'on' : ''}`, onclick },
    avatar(a, 26), h('div', { class: 'grow' }, h('div', { class: 'nm' }, a.name || 'Agent'), h('div', { class: 'sub' }, a.system?.mode === 'prompt' ? S.prompts.find((p) => p.id === a.system.promptId)?.name || 'Saved prompt' : a.system?.text?.trim() || 'Agent')));
  const drawList = () => listEl.replaceChildren(
    h('div', { class: 'row', style: { marginBottom: '6px' } },
      h('button', { class: 'btn sm grow', onclick: async () => { if (await leave()) select(blankAgent('New agent')); } }, icon('plus', 13), 'New agent')),
    edit && !edit.id ? item(edit, true) : '',
    ...S.agents.map((a) => {
      const on = edit?.id === a.id;
      return item(on ? edit : a, on, async () => { if (!on && await leave()) select(S.agents.find((x) => x.id === a.id)); });
    }),
    !S.agents.length && !edit ? h('div', { class: 'muted', style: { fontSize: '12.5px', padding: '8px' } }, 'No saved agents yet.') : '');
  const drawEdit = () => {
    editEl.replaceChildren(edit ? agentEditor(edit, changed) : h('div', { class: 'muted' }, 'Create an agent to chat with or reuse in rooms.'));
  };
  // A new agent counts as saved until it's edited, so an untouched one is never created.
  const select = (a) => {
    edit = a ? structuredClone(a) : null;
    savedSnap = edit ? snap(edit) : null;
    failed = null;
    drawList(); drawEdit(); drawStatus();
  };
  const changed = () => { failed = null; drawStatus(); drawList(); clearTimeout(timer); timer = setTimeout(flush, 700); };
  // One write at a time, so a new agent is POSTed once and later edits go to its id.
  async function flush() {
    clearTimeout(timer);
    while (saving) await saving.catch(() => {});
    if (!edit || !dirty()) return true;
    const a = edit, sent = structuredClone(a);
    saving = (a.id ? put(`/api/agents/${a.id}`, sent) : post('/api/agents', sent)).then(async (saved) => {
      sent.id = a.id = saved.id;
      await refreshAgents();
      if (edit === a) savedSnap = snap(sent);
      failed = null;
      drawList(); R.agentsChanged?.();
      return true;
    }).catch((e) => {
      failed = e.message;
      return false;
    }).finally(() => { saving = null; drawStatus(); });
    drawStatus();
    return saving;
  }
  const leave = async () => (await flush()) || confirm(`Couldn't save “${edit.name}” (${failed}).\n\nDiscard your changes?`);
  const remove = async () => {
    clearTimeout(timer);
    while (saving) await saving.catch(() => {});
    if (!edit) return;
    if (!edit.id) { select(S.agents[0]); return; }
    if (!confirm(`Delete “${edit.name}” from your agents? Chats and rooms keep their own identity copy.`)) { if (dirty()) changed(); return; }
    await del(`/api/agents/${edit.id}`);
    await refreshAgents();
    select(S.agents[0]); R.agentsChanged?.();
  };
  const onUnload = (e) => { if (dirty() || saving) e.preventDefault(); };
  window.addEventListener('beforeunload', onUnload);

  select(S.agents.find((a) => a.id === selectId) || S.agents[0] || null);
  if (!S.agents.length) select(blankAgent('New agent'));
  const m = modal('Agents', h('div', { class: 'prompts' }, listEl, editEl), {
    wide: true,
    beforeClose: leave,
    onClose: () => { clearTimeout(timer); window.removeEventListener('beforeunload', onUnload); },
    foot: [
      h('button', { class: 'btn danger ghost', onclick: remove }, icon('trash', 14), 'Delete'),
      h('span', { class: 'grow' }),
      status,
      onUse ? h('button', { class: 'btn primary', onclick: async () => {
        if (!edit) return;
        if (!(await flush())) return toast(`Couldn't save: ${failed}`, 'error');
        m.close(); onUse(edit);
      } }, icon('plus', 14), useLabel) : null,
      h('button', { class: onUse ? 'btn' : 'btn primary', onclick: async () => { if (await leave()) m.close(); } }, 'Done'),
    ],
  });
}
