// SQLite persistence via Node's built-in node:sqlite. Everything that is
// shaped like "settings" is stored as JSON so the schema stays tiny.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = process.env.LLAMAPACK_DATA || path.resolve(import.meta.dirname, '../data');
export const IMAGE_DIR = path.join(DATA_DIR, 'images');
export const FILES_DIR = path.join(DATA_DIR, 'files'); // default folder the read-only file tools may see
fs.mkdirSync(IMAGE_DIR, { recursive: true });
fs.mkdirSync(FILES_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'llamapack.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS model_meta (path TEXT PRIMARY KEY, size INTEGER, mtime REAL, meta TEXT);
CREATE TABLE IF NOT EXISTS profiles (path TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS prompts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, text TEXT NOT NULL DEFAULT '',
  greeting TEXT NOT NULL DEFAULT '', overrides INTEGER NOT NULL DEFAULT 0, sampler TEXT NOT NULL DEFAULT '{}',
  thinking TEXT, created INTEGER, updated INTEGER);
CREATE TABLE IF NOT EXISTS chats (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL DEFAULT 'New chat', model_path TEXT,
  system_mode TEXT NOT NULL DEFAULT 'default', prompt_id INTEGER, system_text TEXT NOT NULL DEFAULT '',
  sampler TEXT NOT NULL DEFAULT '{}', thinking TEXT, created INTEGER, updated INTEGER);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', reasoning TEXT NOT NULL DEFAULT '',
  images TEXT NOT NULL DEFAULT '[]', stats TEXT, created INTEGER);
CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, id);
CREATE TABLE IF NOT EXISTS h2h (
  chat_id INTEGER PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE, config TEXT NOT NULL DEFAULT '{}',
  side_a INTEGER, side_b INTEGER);
CREATE TABLE IF NOT EXISTS rooms (chat_id INTEGER PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE, config TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS agents (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL DEFAULT '{}', created INTEGER, updated INTEGER);
`);
// kind: 'chat' | 'h2h' (a head-to-head session) | 'side' (one model's half of a session, hidden) | 'room' (agents chatroom)
if (!db.prepare("SELECT 1 FROM pragma_table_info('chats') WHERE name='kind'").get()) db.exec("ALTER TABLE chats ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat'");
// speaker: in a room, the member key of the agent that wrote an assistant message
if (!db.prepare("SELECT 1 FROM pragma_table_info('messages') WHERE name='speaker'").get()) db.exec('ALTER TABLE messages ADD COLUMN speaker TEXT');
// tool: on an assistant message, the tools it called { calls: [{ id, name, arguments, status }] };
// on a 'tool' message (a call's result), { id, name, status }
if (!db.prepare("SELECT 1 FROM pragma_table_info('messages') WHERE name='tool'").get()) db.exec('ALTER TABLE messages ADD COLUMN tool TEXT');
// tools: whether this chat offers the enabled tools to the model
if (!db.prepare("SELECT 1 FROM pragma_table_info('chats') WHERE name='tools'").get()) db.exec('ALTER TABLE chats ADD COLUMN tools INTEGER NOT NULL DEFAULT 0');

// Optional RP data keeps older databases and plain chats compatible.
for (const [table, column, fallback] of [['chats', 'roleplay', '{}'], ['prompts', 'character', '{}'], ['prompts', 'greetings', '[]']]) {
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT NOT NULL DEFAULT '${fallback}'`);
}
db.exec(`CREATE TABLE IF NOT EXISTS reply_choices (
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  anchor_id INTEGER NOT NULL, selected INTEGER NOT NULL DEFAULT 0, previous INTEGER, versions TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY(chat_id, anchor_id));`);

const J = (s, d) => { try { return s == null ? d : JSON.parse(s); } catch { return d; } };
const now = () => Date.now();

// ---- key/value ----
export function kvGet(key, dflt) { const r = db.prepare('SELECT value FROM kv WHERE key=?').get(key); return r ? J(r.value, dflt) : dflt; }
export function kvSet(key, value) { db.prepare('INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value)); }

// ---- model metadata cache ----
export function metaGet(p, size, mtime) {
  const r = db.prepare('SELECT meta FROM model_meta WHERE path=? AND size=? AND mtime=?').get(p, size, mtime);
  return r ? J(r.meta, null) : null;
}
export function metaSet(p, size, mtime, meta) {
  db.prepare('INSERT OR REPLACE INTO model_meta(path,size,mtime,meta) VALUES(?,?,?,?)').run(p, size, mtime, JSON.stringify(meta));
}

// ---- model profiles ----
export function profileGet(p) { const r = db.prepare('SELECT data FROM profiles WHERE path=?').get(p); return J(r?.data, {}); }
export function profileSet(p, data) { db.prepare('INSERT OR REPLACE INTO profiles(path,data) VALUES(?,?)').run(p, JSON.stringify(data)); }

// ---- prompts ----
const promptRow = (r) => r && ({ id: r.id, name: r.name, text: r.text, greeting: r.greeting, character: J(r.character, {}), greetings: J(r.greetings, []), overrides: !!r.overrides, sampler: J(r.sampler, {}), thinking: J(r.thinking, {}), created: r.created, updated: r.updated });
export const promptList = () => db.prepare('SELECT * FROM prompts ORDER BY name COLLATE NOCASE').all().map(promptRow);
export const promptGet = (id) => promptRow(db.prepare('SELECT * FROM prompts WHERE id=?').get(id));
export function promptSave(p) {
  const v = [p.name || 'Untitled', p.text || '', p.greeting || '', p.overrides ? 1 : 0, JSON.stringify(p.sampler || {}), JSON.stringify(p.thinking || {}), JSON.stringify(p.character || {}), JSON.stringify(p.greetings || []), now()];
  if (p.id) { db.prepare('UPDATE prompts SET name=?,text=?,greeting=?,overrides=?,sampler=?,thinking=?,character=?,greetings=?,updated=? WHERE id=?').run(...v, p.id); return promptGet(p.id); }
  const r = db.prepare('INSERT INTO prompts(name,text,greeting,overrides,sampler,thinking,character,greetings,updated,created) VALUES(?,?,?,?,?,?,?,?,?,?)').run(...v, now());
  return promptGet(r.lastInsertRowid);
}
export function promptDelete(id) {
  db.prepare("UPDATE chats SET system_mode='default', prompt_id=NULL WHERE prompt_id=?").run(id);
  db.prepare('DELETE FROM prompts WHERE id=?').run(id);
}

// ---- chats ----
const chatRow = (r) => r && ({ id: r.id, kind: r.kind, title: r.title, modelPath: r.model_path, systemMode: r.system_mode, promptId: r.prompt_id, systemText: r.system_text, sampler: J(r.sampler, {}), thinking: J(r.thinking, {}), tools: !!r.tools, roleplay: J(r.roleplay, {}), created: r.created, updated: r.updated });
export const chatList = () => db.prepare("SELECT id,kind,title,model_path,updated,created FROM chats WHERE kind != 'side' ORDER BY updated DESC").all().map((r) => ({ id: r.id, kind: r.kind, title: r.title, modelPath: r.model_path, updated: r.updated, created: r.created }));
export const chatGet = (id) => chatRow(db.prepare('SELECT * FROM chats WHERE id=?').get(id));
export function chatCreate(c = {}) {
  // A duplicate retains the source chat's settings, including legacy bindings.
  const roleplay = c.id || (c.kind && c.kind !== 'chat') ? c.roleplay || {} : { useCharacterSettings: false, ...c.roleplay };
  const r = db.prepare('INSERT INTO chats(kind,title,model_path,system_mode,prompt_id,system_text,sampler,thinking,tools,roleplay,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(c.kind || 'chat', c.title || 'New chat', c.modelPath || null, c.systemMode || 'default', c.promptId ?? null, c.systemText || '', JSON.stringify(c.sampler || {}), JSON.stringify(c.thinking || {}), c.tools ? 1 : 0, JSON.stringify(roleplay), now(), now());
  return chatGet(r.lastInsertRowid);
}
const CHAT_COLS = { title: 'title', modelPath: 'model_path', systemMode: 'system_mode', promptId: 'prompt_id', systemText: 'system_text', sampler: 'sampler', thinking: 'thinking', tools: 'tools', roleplay: 'roleplay' };
export function chatUpdate(id, patch, touch = true) {
  const sets = [], vals = [];
  for (const [k, col] of Object.entries(CHAT_COLS)) if (k in patch) { sets.push(`${col}=?`); vals.push(['sampler', 'thinking', 'roleplay'].includes(k) ? JSON.stringify(patch[k] || {}) : k === 'tools' ? (patch[k] ? 1 : 0) : patch[k] ?? null); }
  if (touch) { sets.push('updated=?'); vals.push(now()); }
  if (sets.length) db.prepare(`UPDATE chats SET ${sets.join(',')} WHERE id=?`).run(...vals, id);
  return chatGet(id);
}
export function chatDelete(id) {
  const h = h2hGet(id);
  if (h) for (const side of Object.values(h.sides)) if (side) chatDelete(side);
  const imgs = db.prepare('SELECT images FROM messages WHERE chat_id=?').all(id).flatMap((r) => J(r.images, []));
  for (const m of roomGet(id)?.members || []) if (m.avatar) imgs.push(m.avatar);
  db.prepare('DELETE FROM chats WHERE id=?').run(id);
  removeImages(imgs);
}

// ---- head to head ----
// A session is a 'h2h' chat row (title, sidebar entry) plus two hidden 'side' chats, one per model.
export function h2hGet(chatId) {
  const r = db.prepare('SELECT * FROM h2h WHERE chat_id=?').get(chatId);
  return r && { id: r.chat_id, config: J(r.config, {}), sides: { a: r.side_a, b: r.side_b } };
}
export function h2hSet(chatId, { config, sides }) {
  db.prepare('INSERT OR REPLACE INTO h2h(chat_id,config,side_a,side_b) VALUES(?,?,?,?)').run(chatId, JSON.stringify(config || {}), sides.a, sides.b);
}

// ---- rooms ----
// A room is a 'room' chat row (title, sidebar entry, messages) plus its config: members, turn order, shared prompt.
export function roomGet(chatId) { const r = db.prepare('SELECT config FROM rooms WHERE chat_id=?').get(chatId); return r && J(r.config, {}); }
export function roomSet(chatId, config) { db.prepare('INSERT OR REPLACE INTO rooms(chat_id,config) VALUES(?,?)').run(chatId, JSON.stringify(config || {})); }

// ---- agents (saved for reuse; a room keeps its own copy of each member) ----
const agentRow = (r) => r && ({ ...J(r.data, {}), id: r.id, created: r.created, updated: r.updated });
export const agentList = () => db.prepare('SELECT * FROM agents').all().map(agentRow).sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }));
export const agentGet = (id) => agentRow(db.prepare('SELECT * FROM agents WHERE id=?').get(id));
export function agentSave(a) {
  const { id, created, updated, ...data } = a;
  if (id && agentGet(id)) { db.prepare('UPDATE agents SET data=?,updated=? WHERE id=?').run(JSON.stringify(data), now(), id); return agentGet(id); }
  const r = db.prepare('INSERT INTO agents(data,created,updated) VALUES(?,?,?)').run(JSON.stringify(data), now(), now());
  return agentGet(r.lastInsertRowid);
}
export function agentDelete(id) {
  const a = agentGet(id); if (!a) return;
  db.prepare('DELETE FROM agents WHERE id=?').run(id);
  if (a.avatar) removeImages([a.avatar]);
}

// ---- messages ----
const msgRow = (r) => r && ({ id: r.id, chatId: r.chat_id, role: r.role, content: r.content, reasoning: r.reasoning, images: J(r.images, []), stats: J(r.stats, null), speaker: r.speaker ?? null, tool: J(r.tool, null), created: r.created });
const rawMessages = (chatId) => db.prepare('SELECT * FROM messages WHERE chat_id=? ORDER BY id').all(chatId).map(msgRow);
export function messageList(chatId) {
  const messages = rawMessages(chatId);
  for (const r of db.prepare('SELECT anchor_id,selected,json_array_length(versions) AS count FROM reply_choices WHERE chat_id=?').all(chatId)) {
    const group = replyGroup(messages, r.anchor_id);
    const last = group.filter((m) => m.role === 'assistant').at(-1);
    if (last) last.alternatives = { anchor: r.anchor_id, selected: r.selected, count: r.count };
  }
  return messages;
}
export const messageGet = (id) => msgRow(db.prepare('SELECT * FROM messages WHERE id=?').get(id));
export function messageAdd(chatId, m) {
  const r = db.prepare('INSERT INTO messages(chat_id,role,content,reasoning,images,stats,speaker,tool,created) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(chatId, m.role, m.content || '', m.reasoning || '', JSON.stringify(m.images || []), m.stats ? JSON.stringify(m.stats) : null, m.speaker ?? null, m.tool ? JSON.stringify(m.tool) : null, now());
  chatUpdate(chatId, {});
  return messageGet(r.lastInsertRowid);
}
export function messageUpdate(id, patch) {
  const sets = [], vals = [];
  for (const k of ['content', 'reasoning']) if (k in patch) { sets.push(`${k}=?`); vals.push(patch[k] ?? ''); }
  if ('stats' in patch) { sets.push('stats=?'); vals.push(patch.stats ? JSON.stringify(patch.stats) : null); }
  if ('images' in patch) { sets.push('images=?'); vals.push(JSON.stringify(patch.images || [])); }
  if ('tool' in patch) { sets.push('tool=?'); vals.push(patch.tool ? JSON.stringify(patch.tool) : null); }
  if (sets.length) db.prepare(`UPDATE messages SET ${sets.join(',')} WHERE id=?`).run(...vals, id);
  return messageGet(id);
}
export function messageDelete(id, { preserveChoices = false } = {}) {
  const m = messageGet(id); if (!m) return;
  if (!preserveChoices) dropReplyChoices(m.chatId, m.id);
  // A reply that called tools takes its results with it: a result whose call is gone breaks the chat template.
  if (m.tool?.calls?.length) {
    for (const r of db.prepare('SELECT id, role FROM messages WHERE chat_id=? AND id>? ORDER BY id').all(m.chatId, id)) {
      if (r.role !== 'tool') break;
      db.prepare('DELETE FROM messages WHERE id=?').run(r.id);
    }
  }
  db.prepare('DELETE FROM messages WHERE id=?').run(id);
  removeImages(m.images);
}
// Delete every message in the chat that comes after `afterId` (exclusive).
export function messagesTruncate(chatId, afterId) {
  db.prepare('DELETE FROM reply_choices WHERE chat_id=? AND anchor_id>=?').run(chatId, afterId);
  const gone = db.prepare('SELECT images FROM messages WHERE chat_id=? AND id>?').all(chatId, afterId).flatMap((r) => J(r.images, []));
  db.prepare('DELETE FROM messages WHERE chat_id=? AND id>?').run(chatId, afterId);
  removeImages(gone);
}

// Images are shared by name: attachments, and agent avatars (in saved agents and room members).
export function removeImages(names) {
  for (const n of names) {
    const like = `%"${n}"%`;
    const inUse = db.prepare('SELECT 1 FROM messages WHERE images LIKE ? UNION ALL SELECT 1 FROM agents WHERE data LIKE ? UNION ALL SELECT 1 FROM rooms WHERE config LIKE ? UNION ALL SELECT 1 FROM chats WHERE roleplay LIKE ? UNION ALL SELECT 1 FROM prompts WHERE character LIKE ? UNION ALL SELECT 1 FROM reply_choices WHERE versions LIKE ? LIMIT 1').get(like, like, like, like, like, like);
    if (!inUse) fs.rm(path.join(IMAGE_DIR, path.basename(n)), () => {});
  }
}


// An alternative is the entire assistant/tool sequence after one user turn.
// Only the active alternative is present in messages (and therefore inference).
function replyGroup(messages, anchor) {
  const start = anchor === 0 ? 0 : messages.findIndex((m) => m.id === anchor) + 1;
  if (anchor !== 0 && start === 0) return [];
  const group = [];
  for (const m of messages.slice(start)) { if (m.role === 'user') break; group.push(m); }
  return group;
}
function choicesGet(chatId, anchor) {
  const r = db.prepare('SELECT * FROM reply_choices WHERE chat_id=? AND anchor_id=?').get(chatId, anchor);
  return r && { selected: r.selected, previous: r.previous, versions: J(r.versions, []) };
}
function choicesSet(chatId, anchor, c) {
  db.prepare('INSERT OR REPLACE INTO reply_choices(chat_id,anchor_id,selected,previous,versions) VALUES(?,?,?,?,?)').run(chatId, anchor, c.selected, c.previous ?? null, JSON.stringify(c.versions));
}
function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
export function beginReplyAlternative(chatId) {
  const messages = rawMessages(chatId), anchor = messages.findLast((m) => m.role === 'user')?.id || 0;
  const group = replyGroup(messages, anchor);
  if (!group.length) return;
  transaction(() => {
    const c = choicesGet(chatId, anchor) || { selected: 0, versions: [] };
    c.versions[c.selected] = group;
    c.previous = c.selected;
    c.selected = c.versions.length;
    c.versions.push([]);
    choicesSet(chatId, anchor, c);
    db.prepare('DELETE FROM messages WHERE chat_id=? AND id>?').run(chatId, anchor);
  });
}
// If generation fails before producing anything, restore the previous reply.
export function finishReplyAlternative(chatId) {
  const messages = rawMessages(chatId), anchor = messages.findLast((m) => m.role === 'user')?.id || 0;
  const c = choicesGet(chatId, anchor);
  if (!c || replyGroup(messages, anchor).length) return;
  transaction(() => {
    c.versions.splice(c.selected, 1);
    c.selected = c.previous ?? Math.max(0, c.selected - 1);
    c.previous = null;
    for (const m of c.versions[c.selected] || []) messageAdd(chatId, m);
    choicesSet(chatId, anchor, c);
  });
}
export function selectReplyAlternative(chatId, anchor, index, truncate = false) {
  const c = choicesGet(chatId, anchor);
  if (!c || !Number.isInteger(index) || index < 0 || index >= c.versions.length) throw new Error('Reply alternative not found');
  if (index === c.selected) return;
  const messages = rawMessages(chatId), group = replyGroup(messages, anchor);
  if (!group.length) throw new Error('Reply not found');
  const later = messages.some((m) => m.id > group.at(-1).id);
  if (later && !truncate) throw new Error('Changing this reply requires removing later messages');
  transaction(() => {
    c.versions[c.selected] = group;
    db.prepare('DELETE FROM messages WHERE chat_id=? AND id>?').run(chatId, anchor);
    db.prepare('DELETE FROM reply_choices WHERE chat_id=? AND anchor_id>?').run(chatId, anchor);
    c.selected = index;
    for (const m of c.versions[index]) messageAdd(chatId, m);
    choicesSet(chatId, anchor, c);
  });
}
function dropReplyChoices(chatId, messageId) {
  const messages = rawMessages(chatId);
  const anchor = messages.filter((m) => m.id <= messageId && m.role === 'user').at(-1)?.id || 0;
  db.prepare('DELETE FROM reply_choices WHERE chat_id=? AND anchor_id=?').run(chatId, anchor);
}
export function copyReplyChoices(sourceId, targetId, idMap) {
  for (const r of db.prepare('SELECT * FROM reply_choices WHERE chat_id=?').all(sourceId)) {
    const anchor = r.anchor_id === 0 ? 0 : idMap.get(r.anchor_id);
    if (anchor !== undefined) choicesSet(targetId, anchor, { selected: r.selected, versions: J(r.versions, []) });
  }
}

// Older rooms copied the library model into the same field used for a local
// choice. Keep distinct room choices and let matching copies follow the agent.
if (!kvGet('roomModelBindingsMigrated', false)) {
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const { chat_id, config } of db.prepare('SELECT chat_id,config FROM rooms').all()) {
      const room = J(config, {});
      let changed = false;
      for (const member of room.members || []) {
        if (member.agentId && member.model && member.model === agentGet(member.agentId)?.model) {
          member.model = null;
          changed = true;
        }
      }
      if (changed) roomSet(chat_id, room);
    }
    kvSet('roomModelBindingsMigrated', true);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
