// Small, safe markdown renderer tuned for chat output. Prose is escaped first;
// only a known set of constructs is turned into HTML. Single newlines are kept
// as line breaks (important for roleplay / poetry style output).
import hljs from '../vendor/highlight/highlight.min.js';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function inline(s) {
  // s is already escaped. Protect code spans first.
  const codes = [];
  s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, t, c) => { codes.push(c.trim()); return `\u0000${codes.length - 1}\u0000`; });
  // A reply must never contact a remote image host just by being displayed.
  s = s.replace(/!\[([^\]]*)\]\((https?:[^)\s]+)\)/g, '[Open image: $1]($2)');
  s = s.replace(/\[([^\]]+)\]\(((?:https?:|mailto:)[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?'"])/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  s = s.replace(/\*\*\*(?=\S)([\s\S]*?\S)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>');
  s = s.replace(/(^|[^*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, '$1<em>$2</em>');
  s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[+i]}</code>`);
  return s;
}

const LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function renderList(lines) {
  // lines: [{indent, ordered, text}] → nested HTML
  let i = 0;
  function level(minIndent) {
    const first = lines[i];
    const tag = first.ordered ? 'ol' : 'ul';
    const start = first.ordered && first.num !== 1 ? ` start="${first.num}"` : '';
    let html = `<${tag}${start}>`;
    while (i < lines.length && lines[i].indent >= minIndent) {
      const it = lines[i];
      if (it.indent > minIndent) { html = html.replace(/<\/li>$/, '') + level(it.indent) + '</li>'; continue; }
      html += `<li>${inline(it.text)}</li>`;
      i++;
    }
    return html + `</${tag}>`;
  }
  let out = '';
  while (i < lines.length) out += level(lines[i].indent);
  return out;
}

function splitRow(line) {
  return line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
}

function blocks(text) {
  const lines = text.split('\n');
  let out = '', para = [];
  const flush = () => { if (para.length) { out += `<p>${inline(para.join('\n')).replace(/\n/g, '<br>')}</p>`; para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (!line.trim()) { flush(); continue; }
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) { flush(); const n = m[1].length; out += `<h${n}>${inline(m[2])}</h${n}>`; continue; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); out += '<hr>'; continue; }
    if (/^\s*&gt;/.test(line)) {
      flush(); const q = [];
      while (i < lines.length && /^\s*&gt;/.test(lines[i])) q.push(lines[i++].replace(/^\s*&gt;\s?/, ''));
      i--; out += `<blockquote>${blocks(q.join('\n'))}</blockquote>`; continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      flush();
      const head = splitRow(line); i += 2; const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(splitRow(lines[i++]));
      i--;
      out += `<div class="tbl"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
      continue;
    }
    if ((m = line.match(LIST_RE)) && !(para.length && m[1].length > 0)) {
      flush(); const items = [];
      while (i < lines.length) {
        const l = lines[i];
        const lm = l.match(LIST_RE);
        if (lm) { items.push({ indent: lm[1].replace(/\t/g, '    ').length, ordered: /\d/.test(lm[2]), num: parseInt(lm[2]) || 1, text: lm[3] }); i++; continue; }
        if (l.trim() && /^\s{2,}/.test(l) && items.length) { items.at(-1).text += '\n' + l.trim(); i++; continue; }
        break;
      }
      i--;
      out += renderList(items).replace(/\n/g, '<br>');
      continue;
    }
    para.push(line);
  }
  flush();
  return out;
}

// Math: $$…$$, \[…\], \(…\) and $…$, rendered by KaTeX (public/vendor/katex).
// It's pulled out before escaping and swapped back in after the markdown pass,
// so * and _ inside TeX aren't read as emphasis. Code spans are matched first
// and left alone. Inline $ follows pandoc's rule so prices like "$5 and $10"
// stay text: no space just inside either $, and no digit right after the
// closing one. Anything KaTeX can't parse (or a half-streamed formula) stays as text.
const MATH_RE = /(`+)(?:(?!\n\s*\n)[\s\S])*?\1|\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\\$\w])\$(?=[^\s$])((?:\\.|[^$\n\\])*?(?:\\.|[^\s\\$]))\$(?![\w$])/g;
const texCache = new Map();

function tex(src, display) {
  const key = (display ? 'D' : 'I') + src;
  let html = texCache.get(key);
  if (html === undefined) {
    try { html = globalThis.katex.renderToString(src, { displayMode: display, throwOnError: true }); } catch { html = null; }
    if (texCache.size > 1000) texCache.clear();
    texCache.set(key, html);
  }
  return html;
}

function prose(s) {
  const maths = [];
  s = s.replace(MATH_RE, (all, ticks, dd, br, pa, d) => {
    if (ticks) return all;
    const html = tex((dd ?? br ?? pa ?? d).trim(), dd != null || br != null);
    if (html == null) return all;
    maths.push(html);
    return `\u0001${maths.length - 1}\u0001`;
  });
  const out = blocks(esc(s));
  return maths.length ? out.replace(/\u0001(\d+)\u0001/g, (_, i) => maths[+i]) : out;
}

// All bundled grammars are available by name. Limit guessing to common ones,
// including when a grammar asks Highlight.js to detect an embedded language.
hljs.configure({ languages: ['javascript', 'python', 'json', 'xml', 'bash', 'sql',
  'typescript', 'java', 'cpp', 'csharp', 'go', 'rust', 'php', 'ruby', 'yaml'] });
hljs.registerAliases(['vue', 'svelte', 'svg'], { languageName: 'xml' });
hljs.registerAliases(['shellscript', 'env'], { languageName: 'bash' });
hljs.registerAliases(['plain', 'none', 'nohighlight'], { languageName: 'plaintext' });

// These grammars normally leave assignment targets uncolored. Give the
// grammar's own rules (strings, comments, function definitions) first pick.
for (const name of ['javascript', 'typescript', 'python', 'java', 'csharp', 'go']) {
  hljs.getLanguage(name).contains.push({
    scope: 'variable', match: /\b[A-Za-z_]\w*(?=\s*:?=(?!=|>))/,
  });
}

const codeCache = new Map();
let cachedSize = 0;

function highlight(code, lang, closed) {
  if (!code || code.length > 100_000) return esc(code);
  let language = lang.toLowerCase().replace(/^language-/, '');
  // "shell" usually denotes a script. Keep the session grammar for prompts.
  if (language === 'shell' && !/^\s*\$ /m.test(code)) language = 'bash';
  const grammar = hljs.getLanguage(language);
  if (grammar === hljs.getLanguage('plaintext')) return esc(code);
  if (!closed && (!grammar || code.length > 16_384)) return esc(code);

  const key = language + '\n' + code;
  if (codeCache.has(key)) return codeCache.get(key);
  let html;
  try {
    if (!grammar) language = hljs.highlightAuto(code.slice(0, 2048)).language;
    // Highlight.js escapes the original source as it emits token spans.
    html = language ? hljs.highlight(code, { language }).value : esc(code);
  } catch {
    return esc(code);
  }
  // Streaming re-renders earlier fences on every tick. Only retain complete
  // blocks and bound the amount of source and generated markup kept in memory.
  if (closed) {
    const size = key.length + html.length;
    if (size + cachedSize > 1_000_000) { codeCache.clear(); cachedSize = 0; }
    if (size <= 1_000_000) { codeCache.set(key, html); cachedSize += size; }
  }
  return html;
}

export function renderMarkdown(src) {
  if (!src) return '';
  let out = '';
  const re = /^([ \t]*)(`{3,}|~{3,})([^\n`]*)\n/gm;
  let last = 0, m;
  while ((m = re.exec(src))) {
    out += prose(src.slice(last, m.index));
    const fence = m[2], lang = m[3].trim().split(/\s+/)[0];
    const close = new RegExp(`^[ \\t]*${fence[0]}{${fence.length},}[ \\t]*$`, 'm');
    const rest = src.slice(re.lastIndex);
    const cm = close.exec(rest);
    const code = cm ? rest.slice(0, cm.index).replace(/\n$/, '') : rest;
    out += `<div class="code"><div class="code-head"><span>${esc(lang || 'code')}</span><button class="code-copy" type="button">Copy</button></div><pre><code>${highlight(code, lang, !!cm)}</code></pre></div>`;
    if (!cm) { last = src.length; break; }
    last = re.lastIndex + cm.index + cm[0].length;
    re.lastIndex = last;
  }
  out += prose(src.slice(last));
  return out;
}

export { esc };
