// Minimal GGUF header reader: pulls the key/value metadata we care about
// without loading tensors. Large arrays (tokenizer vocab etc.) are skipped.
import fs from 'node:fs';

const T = { U8: 0, I8: 1, U16: 2, I16: 3, U32: 4, I32: 5, F32: 6, BOOL: 7, STR: 8, ARR: 9, U64: 10, I64: 11, F64: 12 };
const FIXED = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

class Reader {
  constructor(fd) { this.fd = fd; this.buf = Buffer.alloc(1 << 20); this.len = 0; this.pos = 0; this.fileOff = 0; }
  ensure(n) {
    if (this.len - this.pos >= n) return;
    const rest = this.len - this.pos;
    if (n > this.buf.length) {
      const nb = Buffer.alloc(Math.max(n, this.buf.length * 2));
      this.buf.copy(nb, 0, this.pos, this.len); this.buf = nb;
    } else this.buf.copy(this.buf, 0, this.pos, this.len);
    this.len = rest; this.pos = 0;
    while (this.len < n) {
      const r = fs.readSync(this.fd, this.buf, this.len, this.buf.length - this.len, this.fileOff);
      if (r <= 0) throw new Error('unexpected end of file');
      this.fileOff += r; this.len += r;
    }
  }
  skip(n) {
    while (n > 0) {
      const avail = this.len - this.pos;
      if (avail >= n) { this.pos += n; return; }
      n -= avail; this.pos = this.len;
      this.fileOff += n; n = 0; // jump directly in the file
      this.len = 0; this.pos = 0;
    }
  }
  u32() { this.ensure(4); const v = this.buf.readUInt32LE(this.pos); this.pos += 4; return v; }
  u64() { this.ensure(8); const v = this.buf.readBigUInt64LE(this.pos); this.pos += 8; return Number(v); }
  str() { const n = this.u64(); this.ensure(n); const s = this.buf.toString('utf8', this.pos, this.pos + n); this.pos += n; return s; }
  scalar(t) {
    this.ensure(FIXED[t]); const b = this.buf, p = this.pos; this.pos += FIXED[t];
    switch (t) {
      case T.U8: return b.readUInt8(p); case T.I8: return b.readInt8(p);
      case T.U16: return b.readUInt16LE(p); case T.I16: return b.readInt16LE(p);
      case T.U32: return b.readUInt32LE(p); case T.I32: return b.readInt32LE(p);
      case T.F32: return b.readFloatLE(p); case T.BOOL: return b.readUInt8(p) !== 0;
      case T.U64: return Number(b.readBigUInt64LE(p)); case T.I64: return Number(b.readBigInt64LE(p));
      case T.F64: return b.readDoubleLE(p);
    }
  }
  value(t, keep) {
    if (t === T.STR) {
      if (keep) return this.str();
      this.skip(this.u64()); return undefined;
    }
    if (t === T.ARR) {
      const it = this.u32(), n = this.u64();
      const small = keep && n <= 64;
      if (!small && it !== T.STR && it !== T.ARR) { this.skip(n * FIXED[it]); return { length: n }; }
      const out = small ? [] : null;
      for (let i = 0; i < n; i++) { const v = this.value(it, small); if (out) out.push(v); }
      return out || { length: n };
    }
    return this.scalar(t);
  }
}

const FILE_TYPES = ['F32', 'F16', 'Q4_0', 'Q4_1', 'Q4_1_F16', 'Q4_2', 'Q4_3', 'Q8_0', 'Q5_0', 'Q5_1', 'Q2_K', 'Q3_K_S', 'Q3_K_M', 'Q3_K_L', 'Q4_K_S', 'Q4_K_M', 'Q5_K_S', 'Q5_K_M', 'Q6_K', 'IQ2_XXS', 'IQ2_XS', 'Q2_K_S', 'IQ3_XS', 'IQ3_XXS', 'IQ1_S', 'IQ4_NL', 'IQ3_S', 'IQ3_M', 'IQ2_S', 'IQ2_M', 'IQ4_XS', 'IQ1_M', 'BF16', 'Q4_0_4_4', 'Q4_0_4_8', 'Q4_0_8_8', 'TQ1_0', 'TQ2_0', 'MXFP4'];

export function readGGUF(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const r = new Reader(fd);
    r.ensure(4);
    if (r.buf.toString('ascii', 0, 4) !== 'GGUF') throw new Error('not a GGUF file');
    r.pos = 4;
    const version = r.u32();
    if (version < 2) throw new Error('GGUF v1 not supported');
    r.u64(); // tensor count
    const kvCount = r.u64();
    const kv = {};
    for (let i = 0; i < kvCount; i++) {
      const key = r.str(), t = r.u32();
      const keep = !key.startsWith('tokenizer.ggml.');
      const v = r.value(t, keep);
      if (keep && v !== undefined) kv[key] = v;
    }
    return kv;
  } finally { fs.closeSync(fd); }
}

// Condense raw metadata into what the app needs.
export function summarize(kv) {
  const arch = kv['general.architecture'] || 'unknown';
  const a = (k) => kv[`${arch}.${k}`];
  const tmpl = kv['tokenizer.chat_template'] || '';
  const sampling = {};
  for (const [k, v] of Object.entries(kv)) if (k.startsWith('general.sampling.')) sampling[k.slice(17)] = v;
  const ft = kv['general.file_type'];
  return {
    arch,
    isProjector: arch === 'clip' || kv['general.type'] === 'mmproj',
    name: kv['general.name'] || null,
    basename: kv['general.basename'] || null,
    baseModels: Object.entries(kv).filter(([k, v]) => /^general\.base_model\.\d+\.(name|repo_url)$/.test(k) && typeof v === 'string').map(([, v]) => v),
    sizeLabel: kv['general.size_label'] || null,
    quant: typeof ft === 'number' ? (FILE_TYPES[ft] || `type ${ft}`) : null,
    embeddingLength: a('embedding_length') || null,
    projectorDim: kv['clip.vision.projection_dim'] || null,
    projectorType: kv['clip.vision.projector_type'] || kv['clip.projector_type'] || null,
    ctxTrain: a('context_length') || null,
    layers: a('block_count') || null,
    experts: a('expert_count') || null,
    slidingWindow: a('attention.sliding_window') || null,
    hasTemplate: !!tmpl,
    thinkingTemplate: /enable_thinking|<think>|reasoning_content|thinking/i.test(tmpl),
    sampling,
  };
}
