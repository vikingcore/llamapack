// Indexes GGUF files under the configured folders. Metadata is cached in
// SQLite keyed by size+mtime so rescans are near-instant.
import fs from 'node:fs';
import path from 'node:path';
import { readGGUF, summarize } from './gguf.js';
import { metaGet, metaSet } from './db.js';
import { getSettings } from './settings.js';

const SPLIT_RE = /-(\d{5})-of-(\d{5})\.gguf$/i;
const GEMMA_INSTRUCT = /^(?:google-)?(gemma-?([34])-e?\d+(?:\.\d+)?b(?:-a\d+b)?)-(?:it|instruct)$/;
const QWEN_VARIANT = String.raw`qwen(2(?:\.5)?-?vl|3-?vl|3\.\d+)-(\d+(?:\.\d+)?b(?:-a\d+b)?)(?:-(instruct|thinking))?`;
const QWEN_BASE = new RegExp(`^(?:qwen-)?${QWEN_VARIANT}$`);
const QWEN_NAME = new RegExp(`(?:^|[^a-z0-9])${QWEN_VARIANT}(?=$|[^a-z0-9])`);
const QWEN_ARCH = /^(?:qwen2vl|qwen3vl(?:moe)?|qwen35(?:moe)?)$/;

export function modelInfo(file) {
  const st = fs.statSync(file);
  let meta = metaGet(file, st.size, st.mtimeMs);
  if (!meta || !Object.hasOwn(meta, 'projectorDim')) {
    try { meta = summarize(readGGUF(file)); } catch (e) { meta = { error: e.message, projectorDim: null }; }
    metaSet(file, st.size, st.mtimeMs, meta);
  }
  let size = st.size;
  const split = file.match(SPLIT_RE);
  if (split) {
    const total = +split[2];
    for (let i = 2; i <= total; i++) {
      const part = file.replace(SPLIT_RE, `-${String(i).padStart(5, '0')}-of-${split[2]}.gguf`);
      try { size += fs.statSync(part).size; } catch {}
    }
  }
  return { path: file, file: path.basename(file), dir: path.dirname(file), size, ...meta };
}

function walk(dir, out, depth = 0) {
  if (depth > 6) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory() || e.isSymbolicLink()) {
      try { if (fs.statSync(full).isDirectory()) { walk(full, out, depth + 1); continue; } } catch { continue; }
    }
    if (!e.name.toLowerCase().endsWith('.gguf')) continue;
    const split = e.name.match(SPLIT_RE);
    if (split && split[1] !== '00001') continue;
    out.push(full);
  }
}

function installedModels(dirs) {
  const files = [];
  for (const dir of dirs) walk(dir, files);
  return [...new Set(files)].flatMap((file) => {
    try { return [modelInfo(file)]; } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return [];
      throw e;
    }
  });
}

const isProjector = (m) => m.isProjector || /mmproj/i.test(m.file);
const pickFields = (p) => ({ path: p.path, file: p.file, quant: p.quant, size: p.size, ...(p.shared && { shared: true }) });
const quantRank = (p) => /^(BF16|F16)$/.test(p.quant) ? 0 : p.quant === 'Q8_0' ? 1 : p.quant === 'F32' ? 2 : 3;
const projectorOrder = (a, b) => quantRank(a) - quantRank(b) || a.path.localeCompare(b.path);
const normalizeName = (s) => s.toLowerCase().replace(/[\s_]+/g, '-');
const qwenVersion = (match) => match[1].replace('-', '');
const qwenKey = (version, size, flavor = 'instruct') => `qwen${version}-${size}-${flavor}`;

function baseName(name) {
  const gemma = name.match(GEMMA_INSTRUCT);
  if (gemma) {
    const [, variant, version] = gemma;
    return { key: variant.replace(/^gemma-?/, 'gemma-'), arch: `gemma${version}`, types: version === '4' ? ['gemma4v', 'gemma4uv'] : ['gemma3'] };
  }
  const qwen = name.match(QWEN_BASE);
  if (!qwen) return null;
  const version = qwenVersion(qwen);
  const type = version === '2vl' ? 'qwen2vl_merger' : version === '2.5vl' ? 'qwen2.5vl_merger' : 'qwen3vl_merger';
  const arch = version.startsWith('2') ? 'qwen2vl' : version === '3vl' ? 'qwen3vl' : 'qwen35';
  return { key: qwenKey(version, qwen[2], qwen[3]), arch, types: [type] };
}

// A projector from a canonical model package, or a standalone projector named
// for that base. A generic projector in a finetune package stays local to it.
function sharedProjectors(projectors) {
  const shared = [];
  for (const p of projectors) {
    if (!p.projectorDim || !p.projectorType) continue;
    const packaged = baseName(normalizeName(path.basename(p.dir)).replace(/-gguf$/, ''));
    const named = baseName(normalizeName(p.file).replace(/\.gguf$/, '')
      .replace(/^mmproj[-.]|[-.]mmproj(?=[-.]|$)/g, '').replace(/[-.](?:bf16|f16|fp16|f32|fp32|q[2-8](?:-[a-z0-9]+)*)$/, ''));
    if (packaged && named && packaged.key !== named.key) continue;
    const base = packaged || named;
    if (base?.types.includes(p.projectorType)) shared.push({ ...p, base, packaged: !!packaged, shared: true });
  }
  return shared.sort((a, b) => Number(b.packaged) - Number(a.packaged) || projectorOrder(a, b));
}

function projectorMatch(model) {
  if (!model.embeddingLength) return null;
  const arch = model.arch?.replace(/moe$/, '');
  const compatible = (p) => p.base.arch === arch && p.projectorDim === model.embeddingLength;
  if (/^gemma[34]$/.test(model.arch)) return compatible;
  if (!QWEN_ARCH.test(model.arch)) return null;

  // Qwen releases can share both a GGUF architecture and an embedding width.
  // Use the named base when present, and the model's own name otherwise.
  const names = [model.file, path.basename(model.dir), model.name, model.basename];
  const matches = (sources) => sources.filter((s) => typeof s === 'string').map((s) => normalizeName(s).match(QWEN_NAME)).filter(Boolean);
  const lineage = matches(model.baseModels);
  const named = lineage.length ? lineage : matches(names);
  const variants = named.length ? named : matches([`${model.basename || model.name || ''} ${model.sizeLabel || ''}`]);
  if (!variants.length) return null;
  const version = qwenVersion(variants[0]);
  const size = variants[0][2];
  const flavors = new Set(variants.map((m) => m[3]).filter(Boolean));
  if (flavors.size > 1 || variants.some((m) => qwenVersion(m) !== version || m[2] !== size)) return null;
  const key = qwenKey(version, size, [...flavors][0]);
  return (p) => compatible(p) && p.base.key === key;
}

function projectorCandidates(model, local, shared) {
  const adjacent = local?.filter((p) => !p.projectorDim || !model.embeddingLength || p.projectorDim === model.embeddingLength);
  if (adjacent?.length) return adjacent.sort(projectorOrder);
  const match = projectorMatch(model);
  if (!match) return [];
  const matches = shared().filter(match);
  const packaged = matches.filter((p) => p.packaged);
  return packaged.length ? packaged : matches;
}

// Returns { models, projectors } where every model carries its candidate mmproj files.
export function scanModels() {
  const dirs = getSettings().modelDirs;
  const infos = installedModels(dirs);
  const projectors = infos.filter(isProjector);
  const shared = sharedProjectors(projectors);
  const byDir = new Map();
  for (const p of projectors) (byDir.get(p.dir) || byDir.set(p.dir, []).get(p.dir)).push(p);
  const models = infos.filter((m) => !isProjector(m)).map((m) => {
    const root = dirs.find((d) => m.path.startsWith(d + path.sep));
    const mmprojs = projectorCandidates(m, byDir.get(m.dir), () => shared).map(pickFields);
    return { ...m, rel: root ? path.relative(root, m.path) : m.path, mmprojs };
  });
  models.sort((a, b) => a.rel.localeCompare(b.rel));
  return { models, projectors: projectors.map(pickFields) };
}
export function modelProjectors(model) {
  let files;
  try { files = fs.readdirSync(model.dir); } catch { files = []; }
  const local = files.filter((f) => f !== model.file && f.toLowerCase().endsWith('.gguf'))
    .map((f) => { try { return modelInfo(path.join(model.dir, f)); } catch { return null; } })
    .filter((m) => m && isProjector(m));
  return projectorCandidates(model, local, () => sharedProjectors(installedModels(getSettings().modelDirs).filter(isProjector))).map(pickFields);
}

export function autoProjector(modelPath) {
  return modelProjectors(modelInfo(modelPath))[0]?.path ?? null;
}
