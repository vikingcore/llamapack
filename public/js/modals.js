import { characterEditor, greetingsEditor } from './roleplay-ui.js';
import { cardPrompt, promptText } from './roleplay.js';
import { h, $, icon, fmtBytes, fmtCtx, modelLabel, toast } from './dom.js';
import { get, post, put, del, uploadImage } from './api.js';
import { S, R, render, renderAll, loadModel, unloadModel, refreshPrompts, newChat, loadProfile, lsSet, schedulePrewarm } from './state.js';
import { samplerEditor, thinkingEditor } from './panel.js';

// `beforeClose` runs when the user dismisses the modal (Esc, backdrop, ×); returning false keeps it open.
export function modal(title, body, { wide = false, foot = null, onClose = null, beforeClose = null, head = null } = {}) {
  const back = h('div', { class: 'modal-back' });
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); onClose?.(); };
  let asking = false;
  const dismiss = async () => {
    if (asking) return;
    asking = true;
    try { if (!beforeClose || (await beforeClose()) !== false) close(); } finally { asking = false; }
  };
  // Only the topmost modal answers Esc (the model picker can open over another dialog).
  const onKey = (e) => { if (e.key === 'Escape' && back === [...document.querySelectorAll('.modal-back')].at(-1)) { e.stopPropagation(); dismiss(); } };
  document.addEventListener('keydown', onKey, true);
  back.addEventListener('mousedown', (e) => { if (e.target === back) dismiss(); });
  const m = h('div', { class: `modal ${wide ? 'wide' : ''}` },
    h('div', { class: 'modal-head' }, h('h3', null, title), head, h('button', { class: 'icon-btn sm', onclick: dismiss }, icon('x', 15))),
    body, foot ? h('div', { class: 'modal-foot' }, foot) : null);
  back.append(m);
  document.body.append(back);
  return { close, el: m };
}

// ================= model picker =================
let modelCache = null;
// Without options, picking a model loads it. With `onPick`, it just hands the path
// back (head to head chooses a model per side); `current` is highlighted.
export async function openModelPicker({ title = 'Models', onPick = null, current = null, clearLabel = null } = {}) {
  if (document.querySelector('.picker-list')) return;
  let q = '', sel = 0, items = [];
  const choose = (path) => { if (onPick) onPick(path); else if (S.server.manualModel !== path || S.server.modelPath !== path || S.server.status !== 'ready') loadModel(path); m.close(); };
  const input = h('input', { type: 'search', placeholder: 'Search models…', autocomplete: 'off' });
  const list = h('div', { class: 'picker-list' }, h('div', { class: 'muted', style: { padding: '14px' } }, 'Scanning…'));
  const pathIn = h('input', { type: 'text', placeholder: '/path/to/model.gguf', class: 'mono' });
  const m = modal(title, [h('div', { class: 'picker-search' }, input), list], {
    wide: true,
    foot: [
      clearLabel ? h('button', { class: 'btn', onclick: () => choose(null) }, clearLabel) : null,
      h('div', { class: 'row grow' }, pathIn, h('button', { class: 'btn', onclick: () => { const p = pathIn.value.trim(); if (p) choose(p); } }, onPick ? 'Use path' : 'Load path')),
      h('button', { class: 'btn ghost', title: 'Rescan folders', onclick: () => scan(true) }, icon('refresh', 14), 'Rescan'),
      h('button', { class: 'btn ghost', onclick: () => { m.close(); openSettings(); } }, icon('folder', 14), 'Folders'),
    ],
  });
  input.focus();

  const draw = () => {
    const ql = q.toLowerCase().split(/\s+/).filter(Boolean);
    const favs = new Set(S.settings.favorites || []);
    items = (modelCache?.models || []).filter((x) => ql.every((w) => x.rel.toLowerCase().includes(w) || (x.arch || '').toLowerCase().includes(w)))
      .sort((a, b) => favs.has(b.path) - favs.has(a.path));
    sel = Math.min(sel, Math.max(0, items.length - 1));
    if (!modelCache) return;
    if (!items.length) {
      list.replaceChildren(h('div', { class: 'muted', style: { padding: '14px' } },
        modelCache.models.length ? 'No matches.' : `No GGUF files found in ${S.settings.modelDirs.join(', ') || '(no folders configured)'}.`));
      return;
    }
    list.replaceChildren(...items.map((x, i) => {
      const loaded = S.server.modelPath === x.path && S.server.status !== 'idle';
      const dir = x.rel.split('/').slice(0, -1).join('/');
      const fav = favs.has(x.path);
      return h('div', {
        class: `pm ${i === sel ? 'sel' : ''} ${loaded ? 'loaded' : ''} ${fav ? 'fav' : ''} ${fav && !favs.has(items[i + 1]?.path) && items[i + 1] ? 'fav-last' : ''}`, title: x.path,
        onclick: () => choose(x.path),
        onmousemove: () => { if (sel !== i) { sel = i; list.querySelectorAll('.pm').forEach((e, j) => e.classList.toggle('sel', j === i)); } },
      },
      h('button', { class: 'icon-btn star', title: fav ? 'Remove from favorites' : 'Add to favorites', onclick: (e) => { e.stopPropagation(); toggleFav(x.path); } }, icon('star', 15)),
      h('div', { class: 'grow' }, h('div', { class: 'nm' }, modelLabel(x.path)), h('div', { class: 'pth' }, dir)),
      h('div', { class: 'chips' },
        current === x.path ? h('span', { class: 'chip accent' }, 'selected') : null,
        loaded ? h('span', { class: 'chip accent' }, S.server.status === 'loading' ? 'loading' : 'loaded') : null,
        x.sizeLabel ? h('span', { class: 'chip' }, x.sizeLabel) : null,
        x.quant ? h('span', { class: 'chip' }, x.quant) : null,
        h('span', { class: 'chip' }, fmtBytes(x.size)),
        x.ctxTrain ? h('span', { class: 'chip', title: 'Trained context length' }, fmtCtx(x.ctxTrain)) : null,
        x.mmprojs?.length ? h('span', { class: 'chip', title: 'Vision projector available' }, icon('eye', 11), 'vision') : null,
        x.thinkingTemplate ? h('span', { class: 'chip', title: 'Template mentions thinking' }, icon('brain', 11)) : null,
        x.error ? h('span', { class: 'chip', style: { color: 'var(--err)' } }, 'unreadable') : null),
      h('button', { class: 'icon-btn', title: 'Model settings', onclick: async (e) => { e.stopPropagation(); S.panelModel = x.path; S.panelOpen = true; S.panelTab = 'model'; lsSet('panelOpen', '1'); await loadProfile(x.path); render('panel', 'topbar'); m.close(); } }, icon('gear', 15)),
      loaded && !onPick ? h('button', { class: 'icon-btn', title: 'Eject', onclick: (e) => { e.stopPropagation(); unloadModel(); m.close(); } }, icon('eject', 15)) : null);
    }));
  };
  // Favorites float to the top; keep the highlight on the same model as it moves.
  const toggleFav = async (path) => {
    const prev = S.settings.favorites || [];
    const selPath = items[sel]?.path;
    S.settings.favorites = prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path];
    draw();
    const i = items.findIndex((x) => x.path === selPath);
    if (i >= 0 && i !== sel) { sel = i; draw(); }
    try { S.settings = await put('/api/settings', { favorites: S.settings.favorites }); }
    catch (e) { S.settings.favorites = prev; draw(); toast(e.message, 'error'); }
  };
  let jumped = !current;
  const jumpToCurrent = () => {
    const i = jumped ? -1 : items.findIndex((x) => x.path === current);
    if (i < 0) return;
    jumped = true; sel = i; draw();
    list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  };
  const scan = async (force) => {
    if (force || !modelCache) { try { modelCache = await get('/api/models'); } catch (e) { toast(e.message, 'error'); } }
    draw(); jumpToCurrent();
  };
  input.addEventListener('input', () => { q = input.value; sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); draw(); list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter' && items[sel]) { e.preventDefault(); choose(items[sel].path); }
  });
  if (modelCache) { draw(); jumpToCurrent(); }
  scan(true);
}

// ================= prompts =================
// Edits autosave shortly after typing stops, and are flushed before switching prompts or closing.
export async function openPrompts(selectId = null) {
  await refreshPrompts();
  const snap = (p) => JSON.stringify(p);
  let edit = null, savedSnap = null; // savedSnap: `edit` as last saved (for a new prompt, its untouched state)
  let timer = null, saving = null, failed = null;
  const listEl = h('div', { class: 'plist' });
  const editEl = h('div', { class: 'pedit' });
  const status = h('span', { class: 'save-status' });
  const saveBtn = h('button', { class: 'btn primary', onclick: () => flush(true) }, 'Save');
  const fileIn = h('input', { type: 'file', accept: '.png,.json,image/png,application/json', hidden: true, onchange: (e) => { importCard(e.target.files[0]); e.target.value = ''; } });
  const dirty = () => !!edit && snap(edit) !== savedSnap;

  const drawStatus = () => {
    const d = dirty();
    status.textContent = saving ? 'Saving…' : failed ? `Not saved: ${failed}` : d ? 'Unsaved changes' : edit?.id ? 'All changes saved' : '';
    status.classList.toggle('err', !!failed && !saving);
    saveBtn.disabled = !!saving || (!d && !!edit?.id) || !edit;
  };
  const pitem = (name, on, overrides, onclick) => h('div', { class: `pitem ${on ? 'on' : ''}`, onclick },
    h('span', { class: 'grow', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, name),
    overrides ? h('span', { class: 'chip accent', title: 'Overrides samplers/thinking' }, '⚙') : null);
  const drawList = () => listEl.replaceChildren(
    h('div', { class: 'row', style: { marginBottom: '6px' } },
      h('button', { class: 'btn sm grow', onclick: async () => { if (await leave()) select({ name: 'New prompt', text: '', greeting: '', overrides: false, sampler: {}, thinking: {} }); } }, icon('plus', 13), 'New'),
      h('button', { class: 'btn sm', title: 'Import a character card (PNG or JSON, V2/V3)', onclick: () => fileIn.click() }, icon('upload', 13), 'Card')),
    fileIn,
    edit && !edit.id ? pitem(edit.name, true, edit.overrides) : '',
    ...S.prompts.map((p) => {
      const on = edit?.id === p.id, q = on ? edit : p;
      return pitem(q.name, on, q.overrides, async () => { if (!on && await leave()) select(S.prompts.find((x) => x.id === p.id)); });
    }),
    !S.prompts.length && !edit ? h('div', { class: 'muted', style: { fontSize: '12.5px', padding: '8px' } }, 'No saved prompts yet.') : '');

  const drawEdit = () => {
    if (!edit) { editEl.replaceChildren(h('div', { class: 'muted' }, 'Select or create a prompt.')); return; }
    const overridesBox = h('div', { hidden: !edit.overrides },
      h('div', { class: 'sec-title', style: { marginTop: '10px' } }, 'Thinking'),
      thinkingEditor(edit.thinking || {}, { mode: 'model' }, (t) => { edit.thinking = t; changed(); }, { inheritLabel: 'Model' }),
      h('div', { class: 'sec-title', style: { marginTop: '14px' } }, 'Samplers'),
      samplerEditor(edit.sampler || {}, {}, (s) => { edit.sampler = s; changed(); drawEditKeepScroll(); }));
    editEl.replaceChildren(
      h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Name'), h('input', { type: 'text', value: edit.name, oninput: (e) => { edit.name = e.target.value; changed(); drawList(); } })),
      h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'System prompt', h('span', { class: 'grow' }), h('span', { class: 'muted', style: { fontSize: '11px' } }, '{{user}} = you · {{char}} = character')),
        h('textarea', { rows: 12, value: edit.text, oninput: (e) => { edit.text = e.target.value; changed(); } })),
      characterEditor(edit, changed),
      h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Greeting (optional first assistant message)'),
        h('textarea', { rows: 3, value: edit.greeting || '', oninput: (e) => { edit.greeting = e.target.value; changed(); } })),
      h('div', { class: 'field' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: edit.overrides, onchange: (e) => { edit.overrides = e.target.checked; overridesBox.hidden = !e.target.checked; changed(); drawList(); } }),
          'Override the model\'s sampler / thinking defaults'),
        h('div', { class: 'help muted', style: { fontSize: '11.5px', marginTop: '3px' } }, 'Leave off for a text-only prompt that uses whatever the model defaults are.')),
      greetingsEditor(edit, changed),
      overridesBox);
  };
  const drawEditKeepScroll = () => { const t = editEl.scrollTop; drawEdit(); editEl.scrollTop = t; };

  const select = (p, saved = true) => {
    edit = p ? { ...structuredClone(p), character: structuredClone(p.character || {}), greetings: [...(p.greetings || [])] } : null;
    savedSnap = saved && edit ? snap(edit) : null;
    failed = null;
    drawList(); drawEdit(); drawStatus();
  };
  const changed = () => {
    const preview = editEl.querySelector('.character-prompt-preview'); if (preview) preview.value = promptText(edit);
    failed = null; drawStatus(); clearTimeout(timer); timer = setTimeout(flush, 800);
  };
  // Save the current prompt if it has unsaved changes (`force` also creates an untouched new one).
  // One write at a time, so a new prompt is POSTed once and later edits go to its id.
  async function flush(force = false) {
    clearTimeout(timer);
    while (saving) await saving.catch(() => {});
    if (!edit || (!dirty() && (edit.id || !force))) return true;
    const p = edit, sent = structuredClone(p);
    saving = (p.id ? put(`/api/prompts/${p.id}`, sent) : post('/api/prompts', sent)).then(async (saved) => {
      sent.id = p.id = saved.id;
      await refreshPrompts();
      if (edit === p) savedSnap = snap(sent);
      failed = null;
      drawList(); renderAll(); schedulePrewarm();
      return true;
    }).catch((e) => {
      failed = e.message;
      return false;
    }).finally(() => { saving = null; drawStatus(); });
    drawStatus();
    return saving;
  }
  // Before moving off the current prompt: save it, or let the user knowingly discard what couldn't be saved.
  const leave = async () => (await flush()) || confirm(`Couldn't save “${edit.name}” (${failed}).\n\nDiscard your changes?`);

  const remove = async () => {
    clearTimeout(timer);
    while (saving) await saving.catch(() => {});
    if (!edit) return;
    if (!edit.id) { select(S.prompts[0]); return; } // an unsaved new prompt: just drop it
    if (!confirm(`Delete “${edit.name}”? Chats using it fall back to the model default.`)) { if (dirty()) changed(); return; }
    const id = edit.id;
    await del(`/api/prompts/${id}`);
    await refreshPrompts();
    if (S.chat?.promptId === id) { S.chat.systemMode = 'default'; S.chat.promptId = null; }
    select(S.prompts[0]); renderAll();
  };
  const useIt = async (h2h = false) => {
    if (!edit) return;
    if (!(await flush(true))) return toast(`Couldn't save: ${failed}`, 'error');
    m.close();
    if (h2h) import('./h2h.js').then((x) => x.newH2H({ systemSame: true, system: { mode: 'prompt', promptId: edit.id } }));
    else { newChat({ systemMode: 'prompt', promptId: edit.id }); if (edit.character?.enabled || edit.greetings?.length) { S.panelOpen = true; S.panelTab = 'chat'; R.panel(); } }
  };

  async function importCard(file) {
    let card;
    try { card = await parseCard(file); } catch (e) { return toast(`Import failed: ${e.message}`, 'error'); }
    if (!(await leave())) return;
    if (file.type === 'image/png' || /\.png$/i.test(file.name)) {
      try { card.character.avatar = await uploadImage(file); } catch (e) { toast(`Character imported without image: ${e.message}`, 'error'); }
    }
    select(card, false);
    if (await flush()) toast(`Imported “${card.name}”`);
  }

  const onUnload = (e) => { if (dirty() || saving) e.preventDefault(); };
  window.addEventListener('beforeunload', onUnload);
  editEl.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); flush(true); } });

  select(S.prompts.find((p) => p.id === selectId) || S.prompts[0]);
  const m = modal('Prompts & character cards', h('div', { class: 'prompts' }, listEl, editEl), {
    wide: true,
    beforeClose: leave,
    onClose: () => { clearTimeout(timer); window.removeEventListener('beforeunload', onUnload); },
    foot: [
      h('button', { class: 'btn danger ghost', onclick: remove }, icon('trash', 14), 'Delete'),
      h('span', { class: 'grow' }),
      status,
      S.settings.headToHead ? h('button', { class: 'btn', title: 'Try this prompt on two models side by side', onclick: () => useIt(true) }, icon('columns', 14), 'Head to head') : null,
      h('button', { class: 'btn', onclick: () => useIt() }, 'Save & start chat'),
      saveBtn,
    ],
  });
}

// Character card (Tavern V1/V2/V3) → prompt.
async function parseCard(file) {
  let json;
  if (/\.json$/i.test(file.name) || file.type === 'application/json') json = JSON.parse(await file.text());
  else {
    const buf = new Uint8Array(await file.arrayBuffer());
    const dv = new DataView(buf.buffer);
    let off = 8, found = {};
    while (off < buf.length) {
      const len = dv.getUint32(off); const type = String.fromCharCode(...buf.slice(off + 4, off + 8));
      if (type === 'tEXt' || type === 'iTXt') {
        const data = buf.slice(off + 8, off + 8 + len);
        const z = data.indexOf(0);
        const key = new TextDecoder().decode(data.slice(0, z));
        let val = data.slice(z + 1);
        if (type === 'iTXt') { let n = 2, zeros = 0; while (zeros < 2 && n < val.length) { if (val[n] === 0) zeros++; n++; } val = val.slice(n); }
        found[key.toLowerCase()] = new TextDecoder().decode(val);
      }
      if (type === 'IEND') break;
      off += 12 + len;
    }
    const b64 = found.ccv3 || found.chara;
    if (!b64) throw new Error('No character data in PNG');
    const bin = atob(b64.trim());
    json = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  }
  return cardPrompt(json);
}

// ================= settings =================
export async function openSettings() {
  const s = structuredClone(await get('/api/settings'));
  const dirs = h('textarea', { rows: 3, class: 'mono', value: (s.modelDirs || []).join('\n'), placeholder: 'Absolute paths to your GGUF folders' });
  const f = (label, input, help) => h('div', { class: 'field' }, h('div', { class: 'field-label' }, label), input, help ? h('div', { class: 'help' }, help) : null);
  const txt = (k, ph) => h('input', { type: 'text', value: s[k] ?? '', placeholder: ph || '', oninput: (e) => { s[k] = e.target.value; } });
  const num = (obj, k) => h('input', { type: 'number', value: obj[k] ?? '', oninput: (e) => { obj[k] = e.target.value === '' ? '' : +e.target.value; } });
  const chk = (obj, k, label) => h('label', { class: 'check', style: { marginBottom: '8px' } }, h('input', { type: 'checkbox', checked: !!obj[k], onchange: (e) => { obj[k] = e.target.checked; } }), label);
  const kv = (k) => h('select', { onchange: (e) => { s.load[k] = e.target.value; } }, ['f16', 'bf16', 'q8_0', 'q5_1', 'q5_0', 'q4_1', 'q4_0', 'iq4_nl'].map((v) => h('option', { value: v, selected: s.load[k] === v }, v)));
  const tts = ttsSettings(s.tts);
  const tools = toolsSettings(s.tools);
  const m = modal('Settings', h('div', { class: 'modal-body' },
    h('div', { class: 'sec-title' }, 'Models'),
    f('Model folders (one per line, scanned recursively)', dirs),
    f('llama-server binary', txt('llamaServer', 'llama-server'), 'Name on PATH or absolute path.'),
    f('llama-server port', num(s, 'llamaPort'), 'Internal port llamapack runs llama-server on.'),
    h('div', { class: 'sec-title', style: { marginTop: '16px' } }, 'Behavior'),
    f('Your name', txt('userName', 'User'), 'Replaces {{user}} in prompts and cards.'),
    chk(s, 'prewarmOnOpen', 'Pre-warm prompt cache when opening a chat (system prompt + history are processed before you send; otherwise on send)'),
    chk(s, 'autoloadLast', 'Load the last used model when llamapack starts'),
    chk(s, 'headToHead', 'Head to head mode: send one message to two models and compare their replies side by side (adds a button next to New chat)'),
    h('div', { class: 'sec-title', style: { marginTop: '16px' } }, 'Default load settings (per-model settings override these)'),
    h('div', { class: 'row' },
      h('div', { class: 'grow' }, f('Context size', num(s.load, 'ctx'))),
      h('div', { class: 'grow' }, f('Prompt cache RAM (MiB)', num(s.load, 'cacheRam')))),
    h('div', { class: 'row' },
      h('div', { class: 'grow' }, f('KV cache K', kv('cacheTypeK'))),
      h('div', { class: 'grow' }, f('KV cache V', kv('cacheTypeV'))),
      h('div', { class: 'grow' }, f('Flash attention', h('select', { onchange: (e) => { s.load.flashAttn = e.target.value; } }, ['auto', 'on', 'off'].map((v) => h('option', { value: v, selected: s.load.flashAttn === v }, v)))))),
    chk(s.load, 'vision', 'Load a matching vision projector (mmproj) when available'),
    tools,
    tts.el,
  ), {
    onClose: tts.close,
    foot: [h('span', { class: 'grow' }), h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Cancel'),
      h('button', { class: 'btn primary', onclick: async () => {
        s.modelDirs = dirs.value.split('\n').map((x) => x.trim()).filter(Boolean);
        S.settings = await put('/api/settings', s);
        m.close(); toast('Settings saved');
        if (!S.settings.headToHead && S.h2h) newChat(); else renderAll();
      } }, 'Save')],
  });
}

// Tool calling: which tools a model may call and which ask first (server/tools.js).
const TOOL_GROUPS = [
  ['local', 'On this computer'],
  ['web', 'Online: the request goes to a web service'],
  ['files', 'Files: read-only, shared folders only'],
];
function toolsSettings(t) {
  const info = S.tools || { catalog: [], guideDefault: '' };
  const f = (label, input, help) => h('div', { class: 'field' }, h('div', { class: 'field-label' }, label), input, help ? h('div', { class: 'help' }, help) : null);
  const row = (c) => h('div', { class: 'tool-row', title: `What the model is told:\n${c.description}` },
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!t.on[c.name], onchange: (e) => { t.on[c.name] = e.target.checked; } }),
      h('span', null, c.label, h('span', { class: 'muted mono' }, ` ${c.name}`), c.note ? h('span', { class: 'muted tool-note' }, ` · ${c.note}`) : null)),
    h('label', { class: 'check ask' }, h('input', { type: 'checkbox', checked: !!t.ask[c.name], onchange: (e) => { t.ask[c.name] = e.target.checked; } }), 'Ask first'));
  const brave = h('input', { type: 'password', class: 'mono', value: t.braveKey || '', placeholder: 'API key', oninput: (e) => { t.braveKey = e.target.value.trim(); } });
  const tavily = h('input', { type: 'password', class: 'mono', value: t.tavilyKey || '', placeholder: 'API key', oninput: (e) => { t.tavilyKey = e.target.value.trim(); } });
  const searx = h('input', { type: 'text', class: 'mono', value: t.searxngUrl || '', placeholder: 'http://localhost:8888', oninput: (e) => { t.searxngUrl = e.target.value.trim(); } });
  const showProvider = () => {
    brave.hidden = t.search !== 'brave';
    tavily.hidden = t.search !== 'tavily';
    searx.hidden = t.search !== 'searxng';
  };
  const provider = h('select', { onchange: (e) => { t.search = e.target.value; showProvider(); } },
    [['duckduckgo', 'DuckDuckGo (no key)'], ['brave', 'Brave Search API'], ['tavily', 'Tavily Search API'], ['searxng', 'SearXNG (your own instance)']]
      .map(([v, l]) => h('option', { value: v, selected: t.search === v }, l)));
  showProvider();
  return h('div', null,
    h('div', { class: 'sec-title', style: { marginTop: '16px' } }, 'Tools'),
    h('div', { class: 'help muted', style: { fontSize: '12px', marginBottom: '10px' } },
      'Models trained for tool calling can use these during a reply. Turn them on here, then use the Tools chip under the message box to switch them on or off per chat. ',
      '“Ask first” makes the reply wait for you to allow each call. No tool can write, delete or run anything.'),
    TOOL_GROUPS.map(([g, title]) => [h('div', { class: 'tool-group' }, title), info.catalog.filter((c) => c.group === g).map(row)]),
    h('div', { class: 'row', style: { marginTop: '10px' } },
      h('div', { class: 'grow' }, f('Web search with', h('div', { class: 'row' }, provider, brave, tavily, searx), 'SearXNG needs its JSON format turned on.'))),
    f('Shared folders (one per line)', h('textarea', { rows: 2, class: 'mono', value: (t.folders || []).join('\n'), oninput: (e) => { t.folders = e.target.value.split('\n').map((x) => x.trim()).filter(Boolean); } }),
      'List files, Search files and Read file can see these folders and what\'s inside them, nothing else, and never hidden files or folders (names starting with a dot). Only text files are read.'),
    h('label', { class: 'check', style: { marginBottom: '6px' } }, h('input', { type: 'checkbox', checked: !!t.guide, onchange: (e) => { t.guide = e.target.checked; } }),
      'Add a tools note to the system prompt: today\'s date and when to look things up, so the model can tell what it doesn\'t know'),
    h('textarea', { rows: 3, value: t.guideText || '', placeholder: info.guideDefault, oninput: (e) => { t.guideText = e.target.value; } }),
    h('div', { class: 'help muted', style: { fontSize: '11.5px', marginTop: '3px' } }, 'Blank uses the built-in note shown. {{date}} becomes today\'s date (it changes once a day, so the prompt cache survives).'));
}

// Text to speech: every clip in the voice folder is a voice choice.
const TTS_MODELS = ['mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit', 'mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16', 'mlx-community/Qwen3-TTS-12Hz-0.6B-Base-8bit'];
function ttsSettings(t) {
  const f = (label, input, help) => h('div', { class: 'field' }, h('div', { class: 'field-label' }, label), input, help ? h('div', { class: 'help' }, help) : null);
  const txt = (k, ph, extra) => h('input', { type: 'text', value: t[k] ?? '', placeholder: ph, oninput: (e) => { t[k] = e.target.value.trim(); }, ...extra });
  let audio = null;
  const stopPreview = () => { audio?.pause(); audio = null; previewBtn.replaceChildren(icon('play', 13)); };
  const voiceSel = h('select', { class: 'grow', onchange: (e) => { t.voice = e.target.value; stopPreview(); previewBtn.disabled = !t.voice; } });
  const previewBtn = h('button', { class: 'btn', title: 'Preview this voice clip', disabled: !t.voice, onclick: () => {
    if (audio) return stopPreview();
    audio = new Audio(`/api/tts/voice?dir=${encodeURIComponent(t.voiceDir)}&name=${encodeURIComponent(t.voice)}`);
    audio.onended = stopPreview;
    audio.play().catch((e) => { toast(e.message, 'error'); stopPreview(); });
    previewBtn.replaceChildren(icon('stop', 13));
  } }, icon('play', 13));
  const voiceHelp = h('div', { class: 'help' });
  const drawVoices = async () => {
    let r;
    try { r = await get(`/api/tts/voices?dir=${encodeURIComponent(t.voiceDir)}`); } catch { r = { voices: [] }; }
    const missing = t.voice && !r.voices.some((v) => v.name === t.voice);
    voiceSel.replaceChildren(
      h('option', { value: '' }, 'None (the model\'s own voice)'),
      ...r.voices.map((v) => h('option', { value: v.name, selected: v.name === t.voice }, v.transcript ? v.name : `${v.name} (no transcript)`)),
      missing ? h('option', { value: t.voice, selected: true }, `${t.voice} (not in this folder)`) : '');
    voiceHelp.textContent = r.voices.length
      ? `${r.voices.length} clip${r.voices.length === 1 ? '' : 's'} in ${r.dir}. A .txt with the same name is the clip's transcript, which gives a much closer clone.`
      : `No audio clips (.wav, .mp3, .flac, .m4a, .ogg, .aiff) in ${r.dir || 'this folder'}.`;
  };
  drawVoices();
  const el = h('div', null,
    h('div', { class: 'sec-title', style: { marginTop: '16px' } }, 'Text to speech'),
    h('label', { class: 'check', style: { marginBottom: '8px' } }, h('input', { type: 'checkbox', checked: !!t.enabled, onchange: (e) => { t.enabled = e.target.checked; } }),
      'Show a Speak button under replies (Qwen3-TTS via mlx-audio)'),
    h('div', { class: 'field' }, h('div', { class: 'field-label' }, 'Voice'), h('div', { class: 'row' }, voiceSel, previewBtn), voiceHelp),
    f('Voice folder', txt('voiceDir', 'Optional folder of reference clips', { class: 'mono', onchange: () => { stopPreview(); drawVoices(); } })),
    h('div', { class: 'row' },
      h('div', { class: 'grow' }, f('Model', [txt('model', TTS_MODELS[0], { list: 'tts-models', class: 'mono' }), h('datalist', { id: 'tts-models' }, TTS_MODELS.map((m) => h('option', { value: m })))], 'A Qwen3-TTS Base model; downloads on first use.')),
      h('div', { class: 'grow' }, f('Python', txt('python', 'python3', { class: 'mono' }), 'Needs mlx-audio installed.'))));
  return { el, close: stopPreview };
}

// ================= log =================
export function openLog() {
  const pre = h('pre', { class: 'log' });
  let since = 0, timer, stickLog = true;
  const body = h('div', { class: 'modal-body', style: { padding: '10px 14px' } }, pre);
  body.addEventListener('scroll', () => { stickLog = body.scrollHeight - body.scrollTop - body.clientHeight < 40; });
  const poll = async () => {
    try {
      const r = await get(`/api/server/logs?since=${since}`);
      for (const l of r.lines) {
        const cls = l.src === 'app' ? 'app' : /error|failed/i.test(l.line) ? 'e' : /warn/i.test(l.line) ? 'w' : '';
        pre.append(h('span', { class: cls }, l.line + '\n'));
      }
      since = r.seq;
      if (stickLog) body.scrollTop = body.scrollHeight;
    } catch {}
    timer = setTimeout(poll, 1000);
  };
  modal('llama-server log', body, { wide: true, onClose: () => clearTimeout(timer),
    foot: [h('span', { class: 'muted grow', style: { fontSize: '12px' } }, S.server.pid ? `pid ${S.server.pid} · ${S.server.status}` : S.server.status),
      h('button', { class: 'btn sm', onclick: () => navigator.clipboard.writeText(pre.textContent).then(() => toast('Copied')) }, icon('copy', 13), 'Copy')] });
  poll();
}
