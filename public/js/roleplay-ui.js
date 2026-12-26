import { h, icon, toast } from './dom.js';
import { get, post, del, uploadImage } from './api.js';
import { S, R, updateChat } from './state.js';
import { configuredModel, usesCharacterModel, usesSavedSettings } from './model-choice.js';
import { avatar, modelField } from './agents.js';
import { ROLEPLAY_INSTRUCTIONS, characterFor, openingsFor, promptText } from './roleplay.js';

let fieldId = 0;
const field = (label, input, hint) => {
  input.id ||= `rp-field-${++fieldId}`;
  return h('div', { class: 'field' }, h('label', { class: 'field-label', for: input.id }, label), input, hint ? h('div', { class: 'help' }, hint) : null);
};
const text = (value, oninput, placeholder = '', rows = 3) => h('textarea', { rows, value: value || '', placeholder, oninput: (e) => oninput(e.target.value) });
const input = (value, oninput, placeholder = '') => h('input', { type: 'text', value: value || '', placeholder, oninput: (e) => oninput(e.target.value) });
const check = (label, checked, change) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked, onchange: (e) => change(e.target.checked) }), label);
const select = (value, options, change) => h('select', { onchange: (e) => change(e.target.value) }, options.map(([key, label]) => h('option', { value: key, selected: key === value }, label)));

export function identityEditor(character, change) {
  const wrap = h('div');
  const draw = () => {
    const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
      if (!file.files[0]) return;
      try { character.avatar = await uploadImage(file.files[0]); change(); draw(); } catch (e) { toast(e.message, 'error'); }
    } });
    let picture = avatar(character, 40);
    const repaint = () => { const next = avatar(character, 40); picture.replaceWith(next); picture = next; };
    wrap.replaceChildren(
      h('div', { class: 'row identity-preview' }, picture, file,
        h('button', { class: 'btn sm', onclick: () => file.click() }, 'Choose image'),
        character.avatar ? h('button', { class: 'btn sm ghost', onclick: () => { character.avatar = ''; change(); draw(); } }, 'Remove image') : null),
      field('Character name', input(character.name, (v) => { character.name = v; change(); repaint(); })),
      field('Avatar emoji', input(character.emoji, (v) => { character.emoji = v; change(); repaint(); }), 'Used when no image is selected.'));
  };
  draw(); return wrap;
}

// Structured fields supplement the raw base prompt; neither overwrites the other.
export function characterEditor(prompt, changed) {
  prompt.character ||= {};
  const c = prompt.character;
  const body = h('div');
  const preview = text(promptText(prompt), () => {}); preview.readOnly = true; preview.className = 'character-prompt-preview';
  const update = () => { preview.value = promptText(prompt); changed(); };
  const draw = () => {
    body.replaceChildren(...(c.enabled ? [
      identityEditor(c, update),
      field('Description', text(c.description, (v) => { c.description = v; update(); }, 'Who is this character?')),
      field('Personality', text(c.personality, (v) => { c.personality = v; update(); }, 'Traits, habits, motivations, and speaking style')),
      field('Starting scenario', text(c.scenario, (v) => { c.scenario = v; update(); })),
      field('Example dialogue', text(c.examples, (v) => { c.examples = v; update(); }, '{{char}}: …\n{{user}}: …', 5)),
      field('Additional character instructions', text(c.instructions, (v) => { c.instructions = v; update(); })),
      h('details', { class: 'sgroup' }, h('summary', null, 'Combined character prompt'), preview),
      h('details', { class: 'sgroup', open: !!c.model }, h('summary', null, 'Model override (optional)'),
        modelField({ label: 'Character model', library: true, value: c.model,
          onPick: (model) => { c.model = model; update(); draw(); } })),
    ] : []));
  };
  draw();
  return h('details', { class: 'sgroup', open: !!c.enabled }, h('summary', null, 'Character details (optional)'),
    check('Use character identity and structured fields', !!c.enabled, (v) => { c.enabled = v; c.name ||= prompt.name; update(); draw(); }), body);
}

export function greetingsEditor(prompt, changed) {
  prompt.greetings ||= [];
  const list = h('div');
  const draw = () => list.replaceChildren(...prompt.greetings.map((g, i) => h('div', { class: 'opening-edit' },
    field(`Alternative opening ${i + 1}`, text(g, (v) => { prompt.greetings[i] = v; changed(); })),
    h('button', { class: 'btn sm ghost', onclick: () => { prompt.greetings.splice(i, 1); changed(); draw(); } }, 'Remove opening'))));
  draw();
  return h('details', { class: 'sgroup', open: prompt.greetings.length > 0 }, h('summary', null, 'Alternative opening messages'), list,
    h('button', { class: 'btn sm', onclick: () => { prompt.greetings.push(''); changed(); draw(); } }, icon('plus', 13), 'Add opening'));
}

export function roleplayPanel(chat, prompt) {
  const rp = chat.roleplay || {};
  const set = (patch, redraw = false) => updateChat({ roleplay: { ...S.chat.roleplay, ...patch } }, { rerender: redraw ? ['panel', 'thread', 'composer'] : ['thread'] });
  const character = characterFor(chat, prompt);
  const agent = S.agents.find((a) => a.id === rp.agentId);
  const useSaved = usesSavedSettings(chat);
  const fixed = useSaved && configuredModel(agent, prompt);
  const charBody = h('div');
  if (character) {
    const edit = { ...character };
    charBody.append(identityEditor(edit, () => set({ character: { ...edit } })),
      h('button', { class: 'btn sm ghost', onclick: () => set({ character: null }, true) }, 'Remove chat identity'));
  } else charBody.append(h('button', { class: 'btn sm', onclick: () => set({ character: { name: prompt?.name || 'Character' } }, true) }, 'Add character identity'));
  if (rp.character !== undefined) charBody.append(h('button', { class: 'btn sm ghost', onclick: () => { const next = { ...S.chat.roleplay }; delete next.character; updateChat({ roleplay: next }); } }, 'Use prompt identity'));

  const persona = rp.persona || {};
  const personaSet = (patch) => set({ persona: { ...S.chat.roleplay?.persona, ...patch } });
  const saved = h('div', { class: 'btn-row' });
  get('/api/personas').then((items) => {
    if (!saved.isConnected) return;
    const picker = select(persona.savedId || '', [['', 'Saved personas…'], ...items.map((p) => [p.id, p.label])], (id) => {
      const p = items.find((p) => p.id === id); if (p) set({ persona: { name: p.name, description: p.description, savedId: p.id } }, true);
    });
    picker.setAttribute('aria-label', 'Saved personas');
    const saveName = input(items.find((p) => p.id === persona.savedId)?.label || persona.name, () => {}, 'Persona library name');
    saveName.setAttribute('aria-label', 'Persona library name');
    saved.append(...[picker, saveName,
      h('button', { class: 'btn sm', onclick: async () => {
        const p = S.chat.roleplay?.persona || {};
        const label = saveName.value.trim() || p.name?.trim(); if (!label) return toast('Enter a name for the saved persona');
        const existing = items.find((x) => x.label === label.trim());
        if (existing && !confirm(`Replace saved persona “${label.trim()}”?`)) return;
        const next = { id: existing?.id || crypto.randomUUID(), label: label.trim(), name: p.name || '', description: p.description || '' };
        try { await post('/api/personas', next); toast('Persona saved'); personaSet({ savedId: next.id }); R.panel(); } catch (e) { toast(e.message, 'error'); }
      } }, 'Save persona'),
      items.length ? h('button', { class: 'btn sm ghost', onclick: async () => {
        const id = picker.value; if (!id) return toast('Choose a saved persona first');
        const p = items.find((x) => x.id === id);
        if (!confirm(`Delete saved persona “${p.label}”? Chats keep their own copy.`)) return;
        try { await del(`/api/personas/${encodeURIComponent(id)}`); personaSet({ savedId: '' }); R.panel(); } catch (e) { toast(e.message, 'error'); }
      } }, 'Delete saved') : null].filter(Boolean));
  }).catch(() => { saved.textContent = 'Saved personas unavailable'; });

  const instructions = h('div', { hidden: !rp.enabled },
    field('Roleplay instructions', text(rp.instructions ?? ROLEPLAY_INSTRUCTIONS, (v) => set({ instructions: v }), '', 6), 'Guidance for the model; results depend on the model you choose.'),
    field('Perspective', select(rp.perspective || '', [['', 'Model / character default'], ['first', 'First person'], ['third', 'Third person']], (v) => set({ perspective: v }))),
    field('Reply length', select(rp.length || '', [['', 'Model / character default'], ['short', 'Short · 1–2 paragraphs'], ['medium', 'Medium · 2–4 paragraphs'], ['long', 'Long · 4–6 paragraphs']], (v) => set({ length: v }))),
    h('button', { class: 'btn sm ghost', onclick: () => set({ instructions: ROLEPLAY_INSTRUCTIONS }, true) }, 'Reset instructions'));
  const openings = openingsFor(prompt);
  return h('details', { class: 'sec rp-panel', open: !!(character || rp.persona?.name || rp.persona?.description || rp.scene || rp.enabled) },
    h('summary', { class: 'sec-title' }, 'Character & scene'),
    h('div', { class: 'help' }, 'Optional settings for this chat. Scene notes also work as context for writing or other projects.'),
    charBody,
    usesCharacterModel(chat, prompt) ? [
      agent || prompt ? check('Use saved character settings', useSaved, (useCharacterSettings) => set({ useCharacterSettings }, true)) : null,
      h('div', { class: 'help' }, useSaved && (agent || prompt)
        ? 'Use model, sampler and thinking overrides from the agent or card.'
        : 'Use the current model settings. Chat edits stay in this conversation.'),
      h('details', { class: 'sgroup', open: !!(fixed || rp.chatModel) }, h('summary', null, 'Model for this chat'),
        modelField({ label: 'Model', value: rp.chatModel, fixed, onPick: (chatModel) => set({ chatModel }, true) })),
    ] : null,
    field('Your name in this chat', input(persona.name, (v) => personaSet({ name: v }), S.settings.userName || 'User')),
    field('About you', text(persona.description, (v) => personaSet({ description: v }), 'Your role, background, and relationship to the character')),
    saved,
    field('Scene notes / context', text(rp.scene, (v) => set({ scene: v }), 'Setting, current situation, and facts to remember', 5), 'Included with every reply until you edit or clear it.'),
    !chat.id && openings.length > 1 ? field('Opening message', select(String(rp.greetingIndex || 0), openings.map((g, i) => [String(i), `${i + 1}. ${g.replace(/\s+/g, ' ').slice(0, 70)}`]), (v) => set({ greetingIndex: +v }))) : null,
    check('Use roleplay instructions', !!rp.enabled, (v) => { set({ enabled: v }, true); }), instructions,
    check('Quiet reading view', !!rp.quiet, (v) => set({ quiet: v })),
    h('div', { class: 'help' }, 'Collapse thinking and performance statistics. Message controls and Speak stay available.'));
}
