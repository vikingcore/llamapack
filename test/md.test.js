import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../public/js/md.js';

const fence = (lang, code) => renderMarkdown('~~~' + lang + '\n' + code + '\n~~~');

test('fenced code highlights functions, assignments and array elements while streaming', () => {
  const code = 'function greet(user) {\n  const items = ["hello", 42, user.name];';
  for (const html of [renderMarkdown('```JS\n' + code), fence('javascript', code + '\n}')]) {
    assert.match(html, /class="hljs-title function_">greet</);
    assert.match(html, /class="hljs-params">user</);
    assert.match(html, /class="hljs-variable">items</);
    assert.match(html, /class="hljs-string">&quot;hello&quot;</);
    assert.match(html, /class="hljs-number">42</);
    assert.match(html, /class="hljs-property">name</);
    assert.match(html, /class="code-copy"/);
  }
});

test('language aliases, common language detection and explicit plain text', () => {
  const python = 'def double(n):\n    return n * 2';
  for (const label of ['py', 'Python extra', 'language-python', '', 'unrecognized']) {
    assert.match(fence(label, python), /hljs-title function_">double</);
  }
  assert.match(fence('c++', 'int main() { return 0; }'), /hljs-title">main</);
  assert.match(fence('rust', 'fn main() {}'), /hljs-keyword">fn</);
  assert.match(fence('shell', '# usage\necho "$HOME"'), /hljs-variable">\$HOME</);
  assert.match(fence('sql', 'SELECT * FROM users'), /hljs-keyword">SELECT</);
  assert.match(fence('json', '{"items":[true]}'), /hljs-attr">&quot;items&quot;</);
  assert.doesNotMatch(fence('text', python), /hljs-/);
  assert.equal(renderMarkdown('Use `return 1`.'), '<p>Use <code>return 1</code>.</p>');
});

test('fence labels and code stay inert and preserve source characters', () => {
  const code = '<img src="x" onerror="alert(1)"> &amp; **bold** $a_b$';
  for (const label of ['html', 'text', '"><script>', 'constructor']) {
    const html = fence(label, code);
    assert.doesNotMatch(html, /<img|<script|<strong|<em>|katex/);
    const text = html.match(/<pre><code>(.*?)<\/code><\/pre>/s)[1].replace(/<\/?span[^>]*>/g, '');
    assert.equal(text, '&lt;img src=&quot;x&quot; onerror=&quot;alert(1)&quot;&gt; &amp;amp; **bold** $a_b$');
  }
});

test('large and unfinished unlabeled blocks fall back to escaped source', () => {
  assert.match(renderMarkdown('~~~\nconst n = 3 < 4'), /<code>const n = 3 &lt; 4<\/code>/);
  const html = fence('js', 'const n = 3 < 4;\n'.repeat(6000));
  assert.doesNotMatch(html, /hljs-/);
  assert.match(html, /3 &lt; 4/);
});
