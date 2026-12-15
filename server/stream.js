const protocolError = (message, code) => Object.assign(new Error(message), { code, category: 'protocol' });

// llama-server's data-line SSE protocol. EOF is not a successful completion:
// require [DONE] or a finish_reason, and never put raw payloads in parse errors.
export async function readSSE(res, onEvent) {
  if (!res.body) throw protocolError('Model response has no stream', 'STREAM_NO_BODY');
  const dec = new TextDecoder();
  let buf = '', done = false, finished = false;
  const line = (raw) => {
    const value = raw.trim();
    if (!value.startsWith('data:') && !value.startsWith('error:')) return;
    const data = value.slice(value.indexOf(':') + 1).trim();
    if (data === '[DONE]') { done = true; return; }
    let j;
    try { j = JSON.parse(data); }
    catch { throw protocolError('Invalid JSON in model stream', 'STREAM_INVALID_JSON'); }
    if (value.startsWith('error:')) j = { error: j || { message: 'Model stream error' } };
    if (!j || typeof j !== 'object') throw protocolError('Invalid event in model stream', 'STREAM_INVALID_JSON');
    if (j.choices?.some((c) => c.finish_reason != null)) finished = true;
    onEvent(j);
  };
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      line(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (done) return;
    }
  }
  buf += dec.decode();
  if (buf.trim()) line(buf);
  if (!done && !finished) throw protocolError('Model stream ended before completion', 'STREAM_TRUNCATED');
}
