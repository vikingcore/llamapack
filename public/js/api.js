export async function api(method, url, body) {
  const res = await fetch(url, {
    method, headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}
export const get = (u) => api('GET', u);
export const post = (u, b = {}) => api('POST', u, b);
export const put = (u, b) => api('PUT', u, b);
export const patch = (u, b) => api('PATCH', u, b);
export const del = (u) => api('DELETE', u);

// POST that returns an SSE stream of {type, data} events.
export async function stream(url, body, onEvent, signal) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    let msg; try { msg = JSON.parse(text).error; } catch {}
    throw new Error(msg || `HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      for (const line of chunk.split('\n')) if (line.startsWith('data: ')) onEvent(JSON.parse(line.slice(6)));
    }
  }
}

const OK_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/bmp'];
// Upload an image; formats llama.cpp can't decode (webp, heic, avif…) are re-encoded as PNG.
export async function uploadImage(file) {
  let blob = file;
  if (!OK_TYPES.includes(file.type)) {
    const bmp = await createImageBitmap(file);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    c.getContext('2d').drawImage(bmp, 0, 0);
    blob = await c.convertToBlob({ type: 'image/png' });
  }
  const res = await fetch('/api/images', { method: 'POST', headers: { 'content-type': blob.type }, body: blob });
  const j = await res.json();
  if (!res.ok) throw new Error(j.error || 'Upload failed');
  return j.name;
}
