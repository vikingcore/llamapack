// Export reviewed files only. Never enumerate the working directory, run a
// recursive copy, load the app, or copy the source repository's Git metadata.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const files = (dir, names) => names.trim().split(/\s+/).map(name => dir + name);

export const manifest = [
  '.gitignore', 'LICENSE', 'README.md', 'package.json', 'requirements-tts.txt',
  'docs/guide.md', 'docs/installation.md', 'docs/privacy.md', 'scripts/release.mjs',
  ...files('docs/media/', `
    banner.svg calculator.gif character.png compare.png dark.png ezboard.png
    forum.png light.png overview.png room.png thinking.gif`),
  'public/index.html',
  ...files('public/css/', 'aero.svg app.css ezboard.svg orbit.svg retro.css stars.svg themes.css'),
  ...files('public/js/', `
    agents.js api.js app.js appearance.js dom.js h2h.js md.js modals.js model-choice.js
    panel.js parts.js roleplay-ui.js roleplay.js room.js samplers.js state.js themes.js
    toolcalls.js tts.js`),
  ...files('server/', `
    chat.js db.js diagnostics.js gguf.js h2h.js index.js llama.js models.js presets.js
    room.js settings.js stream.js tool-output.js tools.js tts.js tts_worker.py`),
  ...files('test/', `
    diagnostics.test.js generation.test.js md.test.js model-choice.test.js presets.test.js privacy.test.js
    projectors.test.js release.test.js roleplay.test.js stream.test.js thinking.test.js tools.test.js`),
  ...files('public/vendor/highlight/', 'LICENSE highlight.min.js'),
  ...files('public/vendor/katex/', 'LICENSE katex.min.css katex.min.js'),
  ...files('public/vendor/katex/fonts/KaTeX_', `
    AMS-Regular Caligraphic-Bold Caligraphic-Regular Fraktur-Bold Fraktur-Regular
    Main-Bold Main-BoldItalic Main-Italic Main-Regular Math-BoldItalic Math-Italic
    SansSerif-Bold SansSerif-Italic SansSerif-Regular Script-Regular Size1-Regular
    Size2-Regular Size3-Regular Size4-Regular Typewriter-Regular`).map(name => name + '.woff2'),
].sort();

// Known KaTeX 0.19.0 bundle including binary fonts. Review before updating.
const katexDigest = '1e4ddf04854d6d0094bd63e0ab0afaaa85f4104937fd61a3545619552e1c35a2';
// Only reviewed demo captures may bypass text checks. Never include app attachments.
const demoDigest = 'ceaf2165cf9d4a0dc74671dd327dd3c56e1836cce016d3e9ae742d94614b3f6e';
const flags = [
  /\/(?:Users|home|Volumes)\/[^/\s]+\//i,
  /[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:gh[pousr]_|github_pat_|sk-|hf_|tvly-|AKIA)[a-zA-Z0-9_-]{16,}/,
  /(?:api[_-]?key|braveKey|tavilyKey|token|password)\s*[:=]\s*['"](?!test-)[^'"\s]{8,}['"]/i,
];

export function exportSource(source = root) {
  const hash = createHash('sha256');
  const demos = createHash('sha256');
  const checked = new Map();
  for (const name of manifest) {
    const file = path.join(source, name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || fs.realpathSync(file) !== file || stat.size > 1_000_000) {
      throw new Error(`Unexpected source file: ${name}`);
    }
    const bytes = fs.readFileSync(file);
    if (name.startsWith('docs/media/')) {
      demos.update(name).update('\0').update(bytes);
    } else if (name.startsWith('public/vendor/katex/')) {
      hash.update(name).update('\0').update(bytes);
    } else {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (text.includes('\0') || flags.some(re => re.test(text))) {
        throw new Error(`Review possible private content in ${name}`);
      }
    }
    checked.set(name, bytes);
  }
  if (hash.digest('hex') !== katexDigest) throw new Error('Unexpected KaTeX contents');
  if (demos.digest('hex') !== demoDigest) throw new Error('Unexpected demo media contents');
  const dist = path.join(source, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  if (fs.realpathSync(dist) !== dist) throw new Error('Refusing redirected output directory');
  const output = fs.mkdtempSync(path.join(dist, 'llamapack-'));
  for (const [name, bytes] of checked) {
    const file = path.join(output, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes, { flag: 'wx' });
  }
  return output;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = exportSource();
  console.log(`Exported ${manifest.length} files to ${path.relative(root, dir)}. Review before publishing.`);
}
