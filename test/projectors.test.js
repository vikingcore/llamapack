import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function writeGGUF(file, metadata) {
  const u32 = (n) => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(n); return bytes; };
  const u64 = (n) => { const bytes = Buffer.alloc(8); bytes.writeBigUInt64LE(BigInt(n)); return bytes; };
  const str = (s) => { const bytes = Buffer.from(s); return [u64(bytes.length), bytes]; };
  const fields = Object.entries(metadata);
  const header = [Buffer.from('GGUF'), u32(3), u64(0), u64(fields.length)];
  for (const [key, value] of fields) {
    header.push(...str(key), ...(typeof value === 'string' ? [u32(8), ...str(value)] : [u32(4), u32(value)]));
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat(header));
  return file;
}

test('model discovery and llama-server use compatible installed base projectors', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamapack-projectors-'));
  const previous = process.env.LLAMAPACK_DATA;
  process.env.LLAMAPACK_DATA = path.join(root, 'data');
  t.after(() => {
    if (previous === undefined) delete process.env.LLAMAPACK_DATA;
    else process.env.LLAMAPACK_DATA = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const baseDir = path.join(root, 'base');
  const tuneDir = path.join(root, 'finetunes');
  const model = (file, arch, width, fields = {}) => writeGGUF(path.join(tuneDir, file), {
    'general.architecture': arch, [`${arch}.embedding_length`]: width, ...fields,
  });
  const projector = (dir, file, type, width, quant = 32) => writeGGUF(path.join(dir, file), {
    'general.architecture': 'clip', 'general.file_type': quant,
    'clip.vision.projector_type': type, 'clip.vision.projection_dim': width,
  });
  const gemma = model('Renamed Merge/Renamed Merge.gguf', 'gemma4', 5376);
  const gemmaWithLocal = model('Local Gemma/Local Gemma.gguf', 'gemma4', 5376);
  const gemma12b = projector(baseDir, 'gemma-4-12B-it-GGUF/mmproj-BF16.gguf', 'gemma4uv', 3840);
  const gemmaQ8 = projector(baseDir, 'gemma-4-31B-it-GGUF/mmproj-Q8_0.gguf', 'gemma4v', 5376, 7);
  const gemmaBF16 = projector(baseDir, 'gemma-4-31B-it-GGUF/mmproj-BF16.gguf', 'gemma4v', 5376);
  const gemmaLocal = projector(tuneDir, 'Local Gemma/mmproj-F32.gguf', 'gemma4v', 5376, 0);
  projector(tuneDir, 'Renamed Merge/mmproj-other-size.gguf', 'gemma4uv', 3840);
  projector(baseDir, 'gemma-4-31B-it-QAT-GGUF/mmproj-BF16.gguf', 'gemma4v', 5376);
  projector(baseDir, 'custom-tune/mmproj-BF16.gguf', 'gemma4v', 5376);

  const qwen38 = projector(baseDir, 'Qwen3.8-27B-GGUF/mmproj-BF16.gguf', 'qwen3vl_merger', 5120);
  const qwen36 = projector(baseDir, 'mmproj-Qwen3.6-27B-BF16.gguf', 'qwen3vl_merger', 5120);
  projector(baseDir, 'Qwen3.8-4B-GGUF/mmproj-BF16.gguf', 'qwen3vl_merger', 5120);
  projector(baseDir, 'Qwen3.8-27B-GGUF/mmproj-other-family.gguf', 'gemma4v', 5120);
  const qwenByLineage = model('Unbranded Tune/Unbranded.gguf', 'qwen35', 5120, {
    'general.base_model.0.repo_url': 'https://huggingface.co/Qwen/Qwen3.8-27B',
  });
  const qwenByName = model('Qwen3.6-27B-custom/Tune.gguf', 'qwen35', 5120);
  const qwenByMetadata = model('Another Tune/Another.gguf', 'qwen35', 5120, {
    'general.basename': 'Qwen3.8', 'general.size_label': '27B',
  });
  const unknown = model('Unidentified/Unidentified.gguf', 'qwen35', 5120);
  const textOnly = model('Qwen3.8-27B-Text/Qwen3.8-27B-Text.gguf', 'qwen3', 5120);
  const wrongWidth = model('Qwen3.8-27B-custom-size/Tune.gguf', 'qwen35', 4096);

  const { metaSet } = await import('../server/db.js');
  const { saveSettings, LOAD_DEFAULTS } = await import('../server/settings.js');
  const { scanModels, modelProjectors, modelInfo } = await import('../server/models.js');
  const { buildArgs } = await import('../server/llama.js');
  saveSettings({ modelDirs: [tuneDir, baseDir] });

  const st = fs.statSync(qwenByLineage);
  metaSet(qwenByLineage, st.size, st.mtimeMs, { arch: 'qwen35' });
  const listed = new Map(scanModels().models.map((info) => [info.path, info.mmprojs]));
  for (const [file, expected] of [
    [gemma, [gemmaBF16, gemmaQ8]], [gemmaWithLocal, [gemmaLocal]],
    [qwenByLineage, [qwen38]], [qwenByName, [qwen36]], [qwenByMetadata, [qwen38]],
    [unknown, []], [textOnly, []], [wrongWidth, []],
  ]) {
    assert.deepEqual(listed.get(file).map((p) => p.path), expected, file);
    assert.deepEqual(modelProjectors(modelInfo(file)), listed.get(file), file);
    const { args, mmproj } = buildArgs(file, LOAD_DEFAULTS);
    assert.equal(mmproj, expected[0] ?? null, file);
    if (mmproj) {
      assert.equal(args[args.indexOf('--mmproj') + 1], mmproj);
      assert.equal(args[args.indexOf('-ub') + 1], '2048');
    } else {
      assert.ok(args.includes('--no-mmproj'));
    }
  }
  assert.equal(listed.get(gemma)[0].shared, true);
  assert.equal(listed.get(gemmaWithLocal)[0].shared, undefined);
  assert.equal(buildArgs(gemma, { ...LOAD_DEFAULTS, mmproj: gemma12b }).mmproj, gemma12b);
  assert.ok(buildArgs(gemma, { ...LOAD_DEFAULTS, vision: false }).args.includes('--no-mmproj'));
  fs.unlinkSync(gemmaBF16);
  assert.equal(buildArgs(gemma, LOAD_DEFAULTS).mmproj, gemmaQ8);
});
