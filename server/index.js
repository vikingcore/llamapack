import { openingFor } from '../public/js/roleplay.js';
// llamapack HTTP server: static UI + JSON API + streaming generation.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { exec } from 'node:child_process';
import * as db from './db.js';
import * as llama from './llama.js';
import * as chat from './chat.js';
import * as tts from './tts.js';
import * as h2h from './h2h.js';
import * as room from './room.js';
import * as tools from './tools.js';
import { diagnostic } from './diagnostics.js';
import { scanModels, modelInfo, modelProjectors } from './models.js';
import { getSettings, saveSettings, getProfile, effectiveLoad, resolveChat, LOAD_DEFAULTS } from './settings.js';
import { profileSet } from './db.js';
import { presetList, matchPreset } from './presets.js';

const PORT = +(process.env.LLAMAPACK_PORT || 7860);
const HOST = process.env.LLAMAPACK_HOST || '127.0.0.1';
const PUBLIC = path.resolve(import.meta.dirname, '../public');
const TYPES = { '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.aiff': 'audio/aiff', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };

const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), fn });

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(body);
}
async function readBody(req, raw = false, limit = 64 << 20) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error('Body too large'), { status: 413 }); chunks.push(c); }
  const buf = Buffer.concat(chunks);
  if (raw) return buf;
  return buf.length ? JSON.parse(buf.toString()) : {};
}
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

// ---------- state & events ----------
const sseClients = new Set();
const broadcast = (ev) => { const line = `data: ${JSON.stringify(ev)}\n\n`; for (const res of sseClients) res.write(line); };
llama.events.on('status', (s) => broadcast({ type: 'status', server: s }));
// Rooms run in the background, so their progress goes to every open page.
room.events.on('event', ({ id, type, data }) => broadcast({ type: 'room', id, ev: type, data }));

route('GET', '/api/events', (req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
  res.write(`data: ${JSON.stringify({ type: 'status', server: llama.getState() })}\n\n`);
  sseClients.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  res.on('close', () => { clearInterval(ping); sseClients.delete(res); });
});

route('GET', '/api/state', () => ({ settings: getSettings(), server: llama.getState(), busy: chat.busy()?.chatId || null, h2hBusy: h2h.busy()?.id || null, room: room.status(), roomPreamble: room.PREAMBLE, loadDefaults: LOAD_DEFAULTS, presets: presetList(), tools: toolInfo() }));
const toolInfo = () => ({ catalog: tools.catalog(), guideDefault: tools.defaultGuide({ ...getSettings().tools, on: { web_search: true } }), folders: tools.folders() });

// ---------- settings ----------
route('GET', '/api/settings', () => getSettings());
route('PUT', '/api/settings', async (req) => { const s = saveSettings(await readBody(req)); tts.syncSettings(); return s; });

route('GET', '/api/personas', () => db.kvGet('personas', []));
route('POST', '/api/personas', async (req) => {
  const p = await readBody(req);
  if (!p || typeof p.id !== 'string' || typeof p.label !== 'string' || !p.label.trim() || typeof p.name !== 'string' || typeof p.description !== 'string') throw bad('Invalid persona');
  const items = db.kvGet('personas', []);
  if (items.some((x) => x.label === p.label && x.id !== p.id)) throw bad('A persona with that name already exists. Choose a different name.', 409);
  db.kvSet('personas', [...items.filter((x) => x.id !== p.id), p]); return p;
});
route('DELETE', '/api/personas/:id', (req, res, p) => {
  db.kvSet('personas', db.kvGet('personas', []).filter((x) => x.id !== p.id)); return { ok: true };
});

// ---------- models ----------
route('GET', '/api/models', () => scanModels());
route('GET', '/api/model', (req, res, p, q) => {
  const file = q.get('path');
  if (!file || !fs.existsSync(file)) throw bad('File not found', 404);
  const info = modelInfo(file);
  return { info: { ...info, mmprojs: modelProjectors(info) }, profile: getProfile(file), load: effectiveLoad(file), presetMatch: matchPreset(file), runtime: llama.runtimeFor(file) };
});
route('PUT', '/api/profile', async (req, res, p, q) => {
  const file = q.get('path'); if (!file) throw bad('path required');
  const b = await readBody(req);
  const cur = getProfile(file);
  const next = { ...cur, ...b };
  profileSet(file, next);
  return getProfile(file);
});

// ---------- llama-server ----------
// Head-to-head runs and rooms swap models themselves; anything else loading one would pull it out from under them.
const h2hGuard = () => {
  if (h2h.busy()) throw bad('Head to head is running. Stop it first.', 409);
  if (room.busy()) throw bad(`Room “${db.chatGet(room.busy().id)?.title || ''}” is running. Stop it first.`, 409);
};
route('POST', '/api/server/load', async (req) => {
  const { path: file } = await readBody(req);
  if (!file) throw bad('path required');
  h2hGuard();
  if (chat.busy()) throw bad('Stop generation before switching models', 409);
  if (!fs.existsSync(file)) throw bad('Model file not found', 404);
  if (getSettings().lastModel !== file) saveSettings({ lastModel: file });
  llama.load(file).catch(() => {});
  return llama.getState();
});
route('POST', '/api/server/unload', async () => { h2hGuard(); await llama.unload(); return llama.getState(); });
route('GET', '/api/server/logs', (req, res, p, q) => llama.getLogs(+(q.get('since') || 0)));
route('GET', '/api/server/slots', async () => {
  const r = await fetch(`${llama.baseUrl()}/slots`).catch(() => null);
  return r?.ok ? r.json() : [];
});

// ---------- prompts ----------
route('GET', '/api/prompts', () => db.promptList());
route('POST', '/api/prompts', async (req) => db.promptSave({ ...(await readBody(req)), id: undefined }));
route('PUT', '/api/prompts/:id', async (req, res, p) => db.promptSave({ ...(await readBody(req)), id: +p.id }));
route('DELETE', '/api/prompts/:id', (req, res, p) => { db.promptDelete(+p.id); return { ok: true }; });

// ---------- chats ----------
route('GET', '/api/chats', () => db.chatList());
route('POST', '/api/chats', async (req) => {
  const b = await readBody(req);
  const c = db.chatCreate(b);
  if (c.systemMode === 'prompt' && c.promptId) {
    const pr = db.promptGet(c.promptId);
    const greeting = openingFor(c, pr, getSettings().userName);
    if (greeting) db.messageAdd(c.id, { role: 'assistant', content: greeting });
  }
  return db.chatGet(c.id);
});
function chatView(id) {
  const c = db.chatGet(id); if (!c) throw bad('Chat not found', 404);
  const st = llama.getState();
  const model = chat.turnModel(c, st);
  return { chat: c, messages: db.messageList(id), resolved: resolveChat(c, model || c.modelPath, model === st.modelPath ? st.props?.thinking : null) };
}
route('GET', '/api/chats/:id', (req, res, p) => chatView(+p.id));
route('PATCH', '/api/chats/:id', async (req, res, p) => { db.chatUpdate(+p.id, await readBody(req), false); return chatView(+p.id); });
route('DELETE', '/api/chats/:id', (req, res, p) => {
  const h = db.h2hGet(+p.id);
  if (h) h2h.stop(+p.id);
  room.stop(+p.id);
  for (const id of h ? Object.values(h.sides) : [+p.id]) chat.stop(id);
  db.chatDelete(+p.id);
  return { ok: true };
});
route('POST', '/api/chats/:id/duplicate', (req, res, p) => {
  const src = db.chatGet(+p.id); if (!src) throw bad('Chat not found', 404);
  if (src.kind === 'h2h') return h2h.duplicate(src.id).chat;
  if (src.kind === 'room') return room.duplicate(src.id).chat;
  const c = db.chatCreate({ ...src, title: `${src.title} (copy)` });
  const ids = new Map();
  for (const m of db.messageList(src.id)) ids.set(m.id, db.messageAdd(c.id, m).id);
  db.copyReplyChoices(src.id, c.id, ids);
  return db.chatGet(c.id);
});
route('POST', '/api/chats/:id/truncate', async (req, res, p) => {
  const { after } = await readBody(req);
  db.messagesTruncate(+p.id, +after);
  return chatView(+p.id);
});
route('POST', '/api/chats/:id/alternative', async (req, res, p) => {
  const b = await readBody(req), id = +p.id;
  if (!db.chatGet(id)) throw bad('Chat not found', 404);
  if (chat.busy()?.chatId === id) throw bad('Stop generation before choosing a reply', 409);
  try { db.selectReplyAlternative(id, +b.anchor, b.index, b.truncate === true); }
  catch (e) { throw bad(e.message, 409); }
  return chatView(id);
});
const prewarmOk = () => getSettings().prewarmOnOpen && !h2h.busy() && !room.busy();
route('POST', '/api/chats/:id/prewarm', async (req, res, p) => (prewarmOk() ? chat.prewarm(+p.id, null, (await readBody(req)).activeSettings) : { skipped: true }));
route('POST', '/api/prewarm', async (req) => (prewarmOk() ? chat.prewarm(null, await readBody(req)) : { skipped: true }));
route('POST', '/api/chats/:id/stop', (req, res, p) => { chat.stop(+p.id); return { ok: true }; });
route('POST', '/api/chats/:id/generate', async (req, res, p) => {
  const b = await readBody(req);
  h2hGuard();
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
  res.flushHeaders?.();
  const ac = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) { diagnostic('client_disconnect'); ac.abort(); }
  });
  const emit = (type, data) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify({ type, data })}\n\n`); };
  try {
    await chat.generate(+p.id, b, emit, ac.signal);
  } catch (e) {
    emit('error', { message: e.message });
  }
  res.end();
});

// ---------- head to head ----------
function h2hView(id) { const v = h2h.view(id); if (!v) throw bad('Head to head not found', 404); return v; }
route('POST', '/api/h2h', async (req) => h2h.create(await readBody(req)));
route('GET', '/api/h2h/:id', (req, res, p) => h2hView(+p.id));
route('PATCH', '/api/h2h/:id', async (req, res, p) => {
  const b = await readBody(req);
  try { h2h.update(+p.id, b); } catch (e) { throw bad(e.message, 409); }
  return h2hView(+p.id);
});
route('POST', '/api/h2h/:id/pop', (req, res, p) => {
  try { h2h.popRound(+p.id); } catch (e) { throw bad(e.message, 409); }
  return h2hView(+p.id);
});
route('POST', '/api/h2h/:id/stop', (req, res, p) => { h2h.stop(+p.id); return { ok: true }; });
route('POST', '/api/h2h/:id/run', async (req, res, p) => {
  const b = await readBody(req);
  h2hView(+p.id);
  if (room.busy()) throw bad('A room is running. Stop it first.', 409);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
  res.flushHeaders?.();
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ac.abort(); });
  const emit = (type, data, side) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify({ type, side, data })}\n\n`); };
  try {
    await h2h.run(+p.id, b, emit, ac.signal);
  } catch (e) {
    emit('error', { message: e.message });
  }
  res.end();
});

// ---------- agents & rooms ----------
route('GET', '/api/agents', () => db.agentList());
route('POST', '/api/agents', async (req) => db.agentSave({ ...room.normAgent(await readBody(req)), id: undefined }));
route('PUT', '/api/agents/:id', async (req, res, p) => db.agentSave({ ...room.normAgent(await readBody(req)), id: +p.id }));
route('DELETE', '/api/agents/:id', (req, res, p) => { db.agentDelete(+p.id); return { ok: true }; });

function roomView(id) { const v = room.view(id); if (!v) throw bad('Room not found', 404); return v; }
route('POST', '/api/rooms', async (req) => room.create(await readBody(req)));
route('GET', '/api/rooms/:id', (req, res, p) => roomView(+p.id));
route('PATCH', '/api/rooms/:id', async (req, res, p) => { room.update(+p.id, await readBody(req)); return roomView(+p.id); });
route('POST', '/api/rooms/:id/messages', async (req, res, p) => { roomView(+p.id); return room.post(+p.id, await readBody(req)); });
// { auto, member, regenerate } — see room.start
route('POST', '/api/rooms/:id/run', async (req, res, p) => {
  const b = await readBody(req);
  roomView(+p.id);
  if (h2h.busy()) throw bad('Head to head is running. Stop it first.', 409);
  try { return room.start(+p.id, b); } catch (e) { throw bad(e.message, 409); }
});
route('POST', '/api/rooms/:id/auto', async (req, res, p) => room.setAuto(+p.id, (await readBody(req)).auto));
route('POST', '/api/rooms/:id/stop', (req, res, p) => { room.stop(+p.id); return { ok: true }; });

// ---------- tools ----------
route('GET', '/api/tools', () => toolInfo());
// Allow or deny a tool call waiting for approval: { msgId, index, allow, always }.
// `always` also stops that tool asking again.
route('POST', '/api/tools/answer', async (req) => {
  const { msgId, index, allow, always } = await readBody(req);
  const name = db.messageGet(+msgId)?.tool?.calls?.[+index]?.name;
  if (allow && always && name) saveSettings({ tools: { ask: { ...getSettings().tools.ask, [name]: false } } });
  if (!tools.answer(`${+msgId}:${+index}`, allow)) throw bad('That tool call is no longer waiting', 409);
  return { ok: true, settings: getSettings() };
});

// ---------- messages ----------
route('PATCH', '/api/messages/:id', async (req, res, p) => db.messageUpdate(+p.id, await readBody(req)));
route('DELETE', '/api/messages/:id', (req, res, p) => { db.messageDelete(+p.id); return { ok: true }; });

// ---------- text to speech ----------
// `dir` lets the settings dialog list a folder before it's saved.
route('GET', '/api/tts/voices', (req, res, p, q) => tts.listVoices(q.get('dir') ?? getSettings().tts.voiceDir));
route('GET', '/api/tts/voice', (req, res, p, q) => {
  const file = tts.voicePath(q.get('dir') ?? getSettings().tts.voiceDir, q.get('name'));
  if (!file) throw bad('Voice not found', 404);
  serveFile(res, file, 'no-store');
});
route('POST', '/api/tts/speak', async (req, res) => {
  const { text, voice } = await readBody(req);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
  res.flushHeaders?.();
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ac.abort(); });
  const emit = (type, data) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify({ type, data })}\n\n`); };
  try {
    await tts.speak(text, emit, ac.signal, { voice });
  } catch (e) {
    emit('error', { message: e.message });
  }
  res.end();
});

// ---------- images ----------
route('POST', '/api/images', async (req) => {
  const type = (req.headers['content-type'] || '').split(';')[0];
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/webp': 'webp' }[type];
  if (!ext) throw bad(`Unsupported image type: ${type}`);
  const buf = await readBody(req, true);
  const name = `${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 20)}.${ext}`;
  const file = path.join(db.IMAGE_DIR, name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, buf);
  return { name };
});

// ---------- static ----------
function serveFile(res, file, cache = 'no-cache') {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, 'cache-control': cache });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  // The local UI has access to private data and executable settings. Keep
  // other websites out, including when their hostname resolves to loopback.
  const { host, origin } = req.headers;
  const port = req.socket.localPort === 80 ? '' : `:${req.socket.localPort}`;
  const localOnly = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
  if (!host || (localOnly && !['127.0.0.1', 'localhost', '[::1]'].some(h => host === h + port))
      || (origin !== undefined && origin !== `http://${host}`)) {
    return send(res, 403, { error: 'Unexpected host or origin' });
  }
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    const url = new URL(req.url, 'http://x');
    const pathname = decodeURIComponent(url.pathname);
    if (pathname.startsWith('/api/')) {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = pathname.match(r.re);
        if (!m) continue;
        const out = await r.fn(req, res, m.groups || {}, url.searchParams);
        if (!res.headersSent && out !== undefined) send(res, 200, out);
        return;
      }
      return send(res, 404, { error: 'Not found' });
    }
    if (pathname.startsWith('/images/')) return serveFile(res, path.join(db.IMAGE_DIR, path.basename(pathname)), 'no-store');
    const file = path.join(PUBLIC, path.normalize(pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
    serveFile(res, file);
  } catch (e) {
    if (!res.headersSent) send(res, e.status || 500, { error: e.message });
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  const host = HOST === '0.0.0.0' ? 'localhost' : HOST.includes(':') ? `[${HOST}]` : HOST;
  const url = `http://${host}:${server.address().port}`;
  console.log(`llamapack running at ${url}`);
  if (process.argv.includes('--open')) exec(`${process.platform === 'darwin' ? 'open' : 'xdg-open'} ${url}`);
  const s = getSettings();
  if (s.autoloadLast && s.lastModel && fs.existsSync(s.lastModel)) llama.load(s.lastModel).catch(() => {});
});

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { llama.shutdown(); tts.shutdown(); process.exit(0); });
process.on('exit', () => { llama.shutdown(); tts.shutdown(); });
