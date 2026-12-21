// Byte ceilings bound source text even when the model's tokenizer splits it
// densely. The rendered chat template and tool call arguments are separate.
export const MAX_RESULT_BYTES = 12000;
export const MAX_LOOKUP_BYTES = 5 * 1024;
export const MIN_RESULT_BYTES = 512;
export const bytes = (text) => Buffer.byteLength(text);
// A 64k context can fit six full lookup excerpts. Keep the old fallback
// when the server hasn't reported a context size.
export const replyBudget = (nCtx) => nCtx > 0 ? Math.min(32 * 1024, Math.floor(nCtx / 2)) : 16 * 1024;

export function clip(text, limit, marker = '\n[…result shortened]') {
  if (bytes(text) <= limit) return text;
  return bytePrefix(text, limit - bytes(marker)) + bytePrefix(marker, limit);
}

function bytePrefix(text, limit) {
  let end = 0, used = 0;
  for (const ch of text) {
    used += bytes(ch);
    if (used > limit) break;
    end += ch.length;
  }
  return text.slice(0, end);
}

// Score overlapping windows by distinct keyword matches. Use the original text
// for the excerpt and offsets, including when lowercasing changes its length.
function focusedStart(text, focus, room) {
  const phrase = String(focus ?? '').trim().slice(0, 160).toLowerCase();
  const terms = [...new Set(phrase.match(/[\p{L}\p{N}]{2,}/gu))].slice(0, 8);
  if (!terms.length) return 0;
  const width = Math.max(32, Math.min(600, Math.floor(room / 4)));
  let best = 0, score = 0;
  for (let from = 0; from < text.length; from += Math.floor(width / 2)) {
    const window = text.slice(from, from + width).toLowerCase();
    const matches = terms.filter((term) => window.includes(term)).length;
    const rank = matches + Number(window.includes(phrase));
    if (rank <= score) continue;
    best = from;
    score = rank;
    if (rank > terms.length) break;
  }
  if (!best) return 0;
  const line = text.lastIndexOf('\n', best - 1) + 1;
  return best - line <= 80 ? line : best;
}

// Offsets count UTF-16 code units in the extracted text. Make room for source
// information and the continuation before clipping the excerpt to bytes.
export function page(text, start, what, { limit, prefix = '', suffix = '', focus }) {
  const room = limit - bytes(prefix + suffix);
  const offset = Math.max(0, Math.floor(+start || 0));
  if (!offset && bytes(text) <= room) return prefix + text + suffix;
  const from = start == null ? focusedStart(text, focus, room) : offset;
  if (from > 0 && from >= text.length) return `${prefix}[start=${from} is past the end; the ${what} has ${text.length} characters]${suffix}`;
  // A caller may supply an offset inside a surrogate pair. Move to its start.
  const begin = from && /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(from - 1, from + 1)) ? from - 1 : from;
  const footer = (end) => `\n\n[Characters ${begin}–${end} of ${text.length}.${end < text.length ? ` For more, pass start=${end}.` : ''}]`;
  const part = bytePrefix(text.slice(begin), room - bytes(footer(Math.max(0, text.length - 1))));
  return prefix + part + footer(begin + part.length) + suffix;
}
