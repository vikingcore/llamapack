import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { replyBudget } from '../server/tool-output.js';

// Tools read their settings through settings.js; tests hand them a config
// directly and never open the app's database.
const cfg = { on: {}, ask: {}, folders: [], search: 'duckduckgo', guide: true, guideText: '' };
test.mock.module('../server/settings.js', { namedExports: {
  getSettings: () => ({ tools: cfg }),
  resolveChat: ({ thinking = {} }) => ({ system: 'SYS', sampler: { temperature: thinking.mode === 'off' ? 0.7 : 1 }, thinking }),
} });
const tools = await import('../server/tools.js');

test('tool output scales up for large contexts and stays bounded', () => {
  assert.equal(replyBudget(), 16 * 1024);
  assert.equal(replyBudget(8192), 4096);
  assert.equal(replyBudget(32768), 16 * 1024);
  assert.equal(replyBudget(65536), 32 * 1024);
  assert.equal(replyBudget(262144), 32 * 1024);
});

test('calculator evaluates without eval', () => {
  const cases = { '(17.5*3-4)^2/sqrt(2)': '1663.29192604606', '-2^2': '-4', '2^3^2': '512', '0.1+0.2': '0.3', '5!': '120',
    'max(1, 2, 3) + pi': '6.14159265358979', '10 % 4': '2', '2^-1': '0.5', '3 × 4 ÷ 2': '6', '1_000 * 2': '2000' };
  for (const [e, v] of Object.entries(cases)) assert.equal(tools.calculate(e), v, e);
  for (const e of ['1/0', 'foo(2)', '2+', '(1', '2 3', 'process.exit()', 'constructor', 'toString(1)', '__proto__', 'x'.repeat(1001)]) {
    assert.throws(() => tools.calculate(e), Error, e);
  }
});

test('fetch_page refuses local, private and special addresses', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1',
    '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fe80::1', 'fd00::1', 'not-an-ip']) assert.equal(tools.isBlockedAddress(ip), true, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) assert.equal(tools.isBlockedAddress(ip), false, ip);
});

test('file tools stay inside the shared folders', (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'llamapack-tools-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mk = (p, s = 'x') => { fs.mkdirSync(path.dirname(path.join(tmp, p)), { recursive: true }); fs.writeFileSync(path.join(tmp, p), s); };
  mk('share/notes.txt', 'hello'); mk('share/sub/deep.md'); mk('share/.env', 'SECRET'); mk('share/.git/config');
  mk('outside/secret.txt', 'OUT'); mk('share2/x.txt');
  fs.symlinkSync('../outside/secret.txt', path.join(tmp, 'share/link-out.txt'));
  fs.symlinkSync('../outside', path.join(tmp, 'share/dir-out'));
  fs.symlinkSync('sub/deep.md', path.join(tmp, 'share/link-in.md'));
  const list = tools.folders({ folders: [path.join(tmp, 'share')] });
  assert.equal(list.length, 1);
  assert.equal(tools.resolveShared('notes.txt', list).shown, 'share/notes.txt');
  assert.equal(tools.resolveShared('share/sub/deep.md', list).shown, 'share/sub/deep.md');
  assert.equal(tools.resolveShared('link-in.md', list).shown, 'share/sub/deep.md');
  assert.equal(tools.resolveShared(path.join(tmp, 'share/notes.txt'), list).shown, 'share/notes.txt');
  for (const p of ['../outside/secret.txt', 'sub/../../outside/secret.txt', 'link-out.txt', 'dir-out/secret.txt', '.env', '.git/config',
    'sub/../.env', '../share2/x.txt', path.join(tmp, 'share2/x.txt'), '/etc/passwd', '~/.ssh/id_rsa', 'missing.txt']) {
    assert.throws(() => tools.resolveShared(p, list), Error, p);
  }
  assert.throws(() => tools.resolveShared('notes.txt', []), /No folders are shared/);
});

test('turns pages and DuckDuckGo results into text', () => {
  const page = tools.htmlToText('<html><head><title>T &amp; U</title><style>x{}</style></head><body><nav>menu</nav><h1>Hi</h1><p>One&nbsp;two</p><script>evil()</script><ul><li>a</li><li>b</li></ul></body></html>');
  assert.equal(page.title, 'T & U');
  assert.equal(page.text, 'Hi\nOne two\n\n• a\n• b');
  const ddg = tools.parseDuckDuckGo(`
    <div class="result results_links result--ad"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad</a></div>
    <div class="result results_links"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=1">Example <b>A</b></a>
    <a class="result__snippet" href="x">Snippet &amp; more</a></div>`);
  assert.deepEqual(ddg, [{ title: 'Example A', url: 'https://example.com/a', snippet: 'Snippet & more' }]);
});

const sig = () => new AbortController().signal;
const call = (name, args) => { cfg.on = { [name]: true }; return tools.run(name, JSON.stringify(args), sig()); };

test('page lookup focuses on a late passage and pages through UTF-8 text', async (t) => {
  const url = 'https://example.com/report';
  const intro = 'Opening remarks with routine project updates.\n';
  const detail = 'Pressure limit: 43 kPa. 冷却液の測定。';
  const html = `<head><title>Engineering report</title></head><p>${intro.repeat(10000)}${detail}${'測😀'.repeat(10000)}</p>`;
  t.mock.method(https, 'get', (address, _options, receive) => {
    assert.equal(address.href, url);
    const res = Readable.from([Buffer.from(html)]);
    res.statusCode = 200;
    res.headers = { 'content-type': 'text/html; charset=utf-8' };
    queueMicrotask(() => receive(res));
    return new EventEmitter();
  });
  const first = await call('fetch_page', { url });
  assert.ok(first.startsWith(`Engineering report\n${url}\n\n${intro}`));
  assert.ok(!first.includes(detail));
  const focused = await call('fetch_page', { url, focus: 'pressure limit' });
  assert.ok(focused.includes(detail));
  assert.ok(Buffer.byteLength(focused) <= 5 * 1024);
  const offset = Number(focused.match(/pass start=(\d+)/)[1]);
  const next = await call('fetch_page', { url, focus: 'pressure limit', start: offset });
  assert.match(next, new RegExp(`Characters ${offset}–`));
  assert.ok(next.startsWith(`Engineering report\n${url}\n\n${tools.htmlToText(html).text.slice(offset, offset + 6)}`));
  assert.ok(!next.includes(detail));
  assert.equal(next, next.toWellFormed());
});

test('Tavily sends a basic search and returns titles, links and snippets', async (t) => {
  const previous = { ...cfg };
  t.after(() => { Object.assign(cfg, previous); delete cfg.tavilyKey; });
  cfg.search = 'tavily';
  cfg.tavilyKey = 'test-tavily-key';
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.tavily.com/search');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.authorization, 'Bearer test-tavily-key');
    assert.equal(options.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(options.body), {
      query: 'Voyager mission', search_depth: 'basic', auto_parameters: false, max_results: 8,
    });
    return Response.json({ results: [{ title: 'Voyager <b>mission</b>', url: 'https://example.com/voyager', content: 'A NASA mission.' }] });
  });

  assert.equal(await call('web_search', { query: ' Voyager mission ' }),
    'Results for "Voyager mission":\n\n1. Voyager mission\n   https://example.com/voyager\n   A NASA mission.');
  assert.equal(fetch.mock.callCount(), 1);
});

test('Tavily reports missing credentials, rate limits and usage limits', async (t) => {
  const previous = { ...cfg };
  t.after(() => { Object.assign(cfg, previous); delete cfg.tavilyKey; });
  cfg.search = 'tavily';
  let status = 401;
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status }));
  const search = () => call('web_search', { query: 'Voyager mission' });

  await assert.rejects(search(), /Tavily Search needs an API key/);
  assert.equal(fetch.mock.callCount(), 0);
  cfg.tavilyKey = 'test-tavily-key';
  await assert.rejects(search(), /Tavily rejected the API key/);
  status = 429;
  await assert.rejects(search(), /Tavily rate-limited this search/);
  status = 432;
  await assert.rejects(search(), /Tavily's usage limit was reached/);
});

test('converts units offline', async () => {
  const cases = [[[10, 'mi', 'km'], '10 mi = 16.09344 km'], [[100, '°F', 'C'], '100 °F = 37.77777778 °C'], [[0, 'K', 'F'], '0 K = -459.67 °F'],
    [[5, 'feet', 'inches'], '5 ft = 60 in'], [[1, 'GiB', 'MB'], '1 GiB = 1073.741824 MB'], [[100, 'Mbit', 'MB'], '100 Mbit = 12.5 MB'],
    [[8, 'b', 'B'], '8 bit = 1 B'], [[60, 'mph', 'km/h'], '60 mph = 96.56064 km/h'], [[2, 'cups', 'tbsp'], '2 cup = 32 tbsp'], [['1,000', 'g', 'kg'], '1000 g = 1 kg']];
  for (const [[value, from, to], out] of cases) assert.equal(await call('convert', { value, from, to }), out);
  await assert.rejects(call('convert', { value: 1, from: 'kg', to: 'm' }), /Can't convert a mass unit/);
  await assert.rejects(call('convert', { value: 1, from: 'parsec', to: 'km' }), /Unknown unit/);
  await assert.rejects(call('convert', { value: 'lots', from: 'kg', to: 'g' }), /must be a number/);
});

test('does calendar maths', async () => {
  const d = (args) => call('date_calc', args);
  assert.match(await d({ operation: 'add', date: '2026-01-31', amount: '1 month' }), /= Saturday, February 28, 2026/);
  assert.match(await d({ operation: 'add', date: '2024-02-29', amount: '1 year 2 weeks' }), /= Friday, March 14, 2025/);
  assert.match(await d({ operation: 'add', date: '2026-10-23', amount: '10 business days' }), /= Friday, November 6, 2026/);
  assert.match(await d({ operation: 'add', date: '2026-03-10', amount: '-10 days' }), /= Saturday, February 28, 2026/);
  const diff = await d({ operation: 'difference', date: '2026-01-31', date2: '2026-12-25' });
  assert.match(diff, /328 days \(46 weeks, 6 days\)/);
  assert.match(diff, /= 10 months, 25 days/);
  assert.match(diff, /234 weekdays/);
  assert.match(await d({ operation: 'info', date: '2026-12-31' }), /ISO week 53, day 365 of 365, Q4/);
  assert.match(await d({ operation: 'info', date: '2028-01-01' }), /ISO week 52, day 1 of 366, Q1, 2028 is a leap year/);
  await assert.rejects(d({ operation: 'add', date: '2026-02-30', amount: '1 day' }), /not a real date/);
  await assert.rejects(d({ operation: 'add', amount: 'soon' }), /amount must look like/);
  await assert.rejects(d({ operation: 'nope' }), /operation must be/);
});

test('rolls dice and picks at random within limits', async () => {
  for (let i = 0; i < 50; i++) {
    const total = +(await call('random', { dice: '4d6kh3+2' })).match(/Total: (-?\d+)/)[1];
    assert.ok(total >= 5 && total <= 20, String(total));
    const n = +(await call('random', { min: 3, max: 5 })).split(': ')[1];
    assert.ok([3, 4, 5].includes(n));
  }
  assert.match(await call('random', { dice: 'd20 - 1d4 + 3' }), /^d20 - 1d4 \+ 3: d20 \[\d+\] -1d4 \[\d\] \+3\nTotal: -?\d+$/);
  assert.match(await call('random', { items: ['a', 'b', 'c'], count: 3 }), /^Picked 3 of 3: [abc], [abc], [abc]$/);
  assert.equal((await call('random', { mode: 'shuffle', items: ['x', 'y'] })).split(': ')[1].split(', ').sort().join(), 'x,y');
  assert.match(await call('random', { mode: 'coin', count: 2 }), /^2 coins: (heads|tails), (heads|tails)$/);
  await assert.rejects(call('random', { dice: '1000d6' }), /At most 200 dice/);
  await assert.rejects(call('random', { dice: '2d1' }), /2 to 1000 sides/);
  await assert.rejects(call('random', { dice: 'rm -rf /' }), /dice notation/);
  await assert.rejects(call('random', { count: 101 }), /count must be/);
  await assert.rejects(call('random', { mode: 'pick', items: [] }), /items must be/);
});

test('search_files finds text without leaving the shared folders', async (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'llamapack-search-')));
  t.after(() => { fs.rmSync(tmp, { recursive: true, force: true }); cfg.folders = []; });
  const mk = (p, s) => { fs.mkdirSync(path.dirname(path.join(tmp, p)), { recursive: true }); fs.writeFileSync(path.join(tmp, p), s); };
  mk('share/a/notes.txt', 'one\nThe Blue Heron\n'); mk('share/heron-list.md', 'nothing'); mk('share/.env', 'heron secret');
  mk('share/bin.dat', 'heron\0'); mk('outside/x.txt', 'heron outside');
  fs.symlinkSync('../outside', path.join(tmp, 'share/out'));
  fs.symlinkSync('.env', path.join(tmp, 'share/env-link'));
  fs.symlinkSync('..', path.join(tmp, 'share/a/loop'));
  cfg.folders = [path.join(tmp, 'share')];
  const out = await call('search_files', { query: 'heron' });
  assert.match(out, /share\/a\/notes\.txt:2: The Blue Heron/);
  assert.match(out, /File names containing "heron":\nshare\/heron-list\.md/);
  for (const leak of ['secret', 'outside', 'bin.dat']) assert.ok(!out.includes(leak), leak);
  assert.match(await call('search_files', { query: 'heron', path: 'a' }), /share\/a\/notes\.txt:2/);
  await assert.rejects(call('search_files', { query: 'heron', path: '../outside' }), /outside the shared folders/);
  await assert.rejects(call('search_files', { query: 'h' }), /at least 2 characters/);
});

test('only enabled tools are offered, and the note dates the prompt', () => {
  Object.assign(cfg, { on: { calculator: true, web_search: true, wikipedia: true, random: true }, guide: true });
  assert.deepEqual(tools.specs().map((s) => s.function.name), ['web_search', 'wikipedia', 'calculator', 'random']);
  assert.match(tools.guide(), /web_search or wikipedia/);
  assert.match(tools.guide(), /use random rather than choosing/);
  assert.match(tools.guide(), /^Today's date is \w+day, /);
  assert.match(tools.guide(), /web_search/);
  cfg.on = {};
  assert.equal(tools.specs().length, 0);
  assert.equal(tools.guide(), '');
});

test('a reply calls a tool, waits for approval, then answers from the result', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamapack-toolgen-'));
  const previous = process.env.LLAMAPACK_DATA;
  process.env.LLAMAPACK_DATA = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.LLAMAPACK_DATA; else process.env.LLAMAPACK_DATA = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  // In-memory messages instead of the database.
  let msgs = [], nextId = 1, nCtx = 8192;
  const chat = { id: 1, title: 'Synthetic', modelPath: '/synthetic/model.gguf', tools: true };
  t.mock.module('../server/db.js', { namedExports: {
    IMAGE_DIR: dir,
    chatGet: () => chat, chatUpdate: () => chat,
    messageList: () => msgs.map((m) => ({ ...m })),
    messageAdd: (chatId, m) => { const r = { tool: null, reasoning: '', images: [], ...m, id: nextId++ }; msgs.push(r); return { ...r }; },
    messageUpdate: (id, patch) => { const m = msgs.find((x) => x.id === id); Object.assign(m, patch); return { ...m }; },
    messageDelete: (id) => { msgs = msgs.filter((x) => x.id !== id); },
  } });
  t.mock.module('../server/llama.js', { namedExports: {
    ensureLoaded: () => assert.fail('Unexpected model load'),
    baseUrl: () => 'http://synthetic.invalid',
    getState: () => ({ status: 'ready', pid: 1, modelPath: '/synthetic/model.gguf', props: { nCtx, caps: { supports_parallel_tool_calls: true } } }),
  } });
  Object.assign(cfg, { on: { calculator: true }, ask: { calculator: true } });
  const { generate, prewarm } = await import('../server/chat.js');
  const sse = (...events) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n');
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.messages.at(-1).role === 'tool') return sse({ choices: [{ delta: { content: 'It is 391.' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] });
    return sse(
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'calculator', arguments: '{"expr' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ession":"17*23"}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
  });
  const events = [];
  const emit = (type, data) => {
    events.push(type);
    if (type === 'tool' && data.tool.calls[0].status === 'pending') setTimeout(() => assert.equal(tools.answer(`${data.id}:0`, true), true));
  };
  await generate(1, { mode: 'send', user: { content: 'What is 17*23?' } }, emit);

  assert.deepEqual(msgs.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant']);
  assert.deepEqual(msgs[1].tool.calls, [{ id: 'c1', name: 'calculator', arguments: '{"expression":"17*23"}', status: 'done' }]);
  assert.deepEqual(msgs[2].tool, { id: 'c1', name: 'calculator', status: 'done' });
  assert.equal(msgs[2].content, '17*23 = 391');
  assert.equal(msgs[3].content, 'It is 391.');
  assert.ok(events.includes('toolResult'));
  // Requests: tools offered, the dated note appended to the system prompt, and the result sent back in OpenAI form.
  assert.deepEqual(bodies[0].tools.map((x) => x.function.name), ['calculator']);
  assert.equal(bodies[0].parallel_tool_calls, true);
  assert.match(bodies[0].messages[0].content, /^SYS\n\nToday's date is /);
  assert.deepEqual(bodies[1].messages.slice(-2), [
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'calculator', arguments: '{"expression":"17*23"}' } }] },
    { role: 'tool', tool_call_id: 'c1', name: 'calculator', content: '17*23 = 391' },
  ]);
  // Same prefix in both rounds, so the prompt cache carries over.
  assert.deepEqual(bodies[1].messages.slice(0, 2), bodies[0].messages);

  // Denied: the model is told, nothing runs.
  msgs = []; bodies.length = 0;
  const deny = (type, data) => { if (type === 'tool' && data.tool.calls[0].status === 'pending') setTimeout(() => tools.answer(`${data.id}:0`, false)); };
  await generate(1, { mode: 'send', user: { content: 'Again' } }, deny);
  assert.equal(msgs[2].tool.status, 'denied');
  assert.match(msgs[2].content, /declined/);

  // Regenerate removes the whole reply: calls, results and answer.
  bodies.length = 0;
  await generate(1, { mode: 'regenerate' }, deny);
  assert.deepEqual(msgs.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant']);
  assert.equal(bodies[0].messages.at(-1).role, 'user');

  await t.test('lookups share a budget across parallel calls and rounds', async (t) => {
    msgs = []; bodies.length = 0;
    Object.assign(cfg, { on: { wikipedia: true }, ask: {} });
    let searches = 0, extracts = 0;
    const padding = 'Ordinary text. '.repeat(25000);
    const result = (title) => ({ title, fullurl: `https://en.wikipedia.org/wiki/${title}`, extract: `${padding}Final detail. ${padding}` });
    const wikiCall = (id, index = 0) => ({ index, id, type: 'function', function: {
      name: 'wikipedia', arguments: JSON.stringify({ query: id, full: true, focus: 'final detail' }),
    } });
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      if (new URL(url).hostname === 'en.wikipedia.org') {
        const params = new URL(url).searchParams;
        if (params.has('srsearch')) {
          searches++;
          return Response.json({ query: { search: [{ title: params.get('srsearch') }] } });
        }
        extracts++;
        assert.ok(!params.has('exintro'));
        return Response.json({ query: { pages: [result(params.get('titles'))] } });
      }
      bodies.push(JSON.parse(init.body));
      if (!bodies.at(-1).stream) return Response.json({});
      const calls = [[wikiCall('first')], [wikiCall('second'), wikiCall('skipped', 1)]][bodies.length - 1];
      return calls
        ? sse({ choices: [{ delta: { tool_calls: calls }, finish_reason: 'tool_calls' }] })
        : sse({ choices: [{ delta: { content: 'Answered from the excerpts.' }, finish_reason: 'stop' }] });
    });

    await generate(1, { user: { content: 'Find the final details.' } }, () => {});
    assert.equal(searches, 2);
    assert.equal(extracts, 2);
    assert.equal(msgs.at(-1).content, 'Answered from the excerpts.');
    assert.equal(bodies[2].tool_choice, 'none');
    assert.equal(bodies[2].tools, undefined);
    assert.equal(bodies[2].parallel_tool_calls, undefined);
    assert.doesNotMatch(bodies[2].messages[0].content, /look it up|wikipedia/);
    assert.match(bodies[2].messages[0].content, /^SYS\n\n.*[Aa]nswer/);
    assert.equal(bodies[2].messages.at(-1).role, 'user');
    assert.match(bodies[2].messages.at(-1).content, /final answer/);
    assert.equal(msgs.filter(m => m.role === 'user').length, 1);
    assert.equal(msgs.at(-1).stats.toolLimit, 'output');
    const results = msgs.filter((m) => m.role === 'tool');
    assert.match(results[0].content, /Final detail/);
    assert.match(results[1].content, /Final detail/);
    assert.equal(results[2].tool.status, 'error');
    assert.match(results[2].content, /budget reached/);
    assert.deepEqual(bodies[2].messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id), ['first', 'second', 'skipped']);
    assert.ok(bodies[2].messages.filter((m) => m.role === 'tool').reduce((n, m) => n + Buffer.byteLength(m.content), 0) <= 4096);

    // Simulate an old stored result and check that both prewarm and a new
    // reply cap history without editing the text shown in the chat.
    const legacy = 'Oversized stored result. '.repeat(5000);
    results[0].content = legacy;
    await prewarm(1);
    await generate(1, { user: { content: 'Follow up.' } }, () => {});
    assert.equal(results[0].content, legacy);
    const warm = bodies[3].messages, followUp = bodies[4].messages;
    assert.deepEqual(warm.slice(0, -1), followUp.slice(0, -1));
    assert.ok(followUp.filter((m) => m.role === 'tool').reduce((n, m) => n + Buffer.byteLength(m.content), 0) <= 4096);
    assert.match(followUp.find((m) => m.tool_call_id === 'second').content, /Final detail/);
    assert.equal(bodies[4].tool_choice, undefined);
    assert.ok(bodies[4].tools.length);
  });

  const structured = (name, args) => sse({ choices: [{
    delta: { tool_calls: args.map((a, index) => ({ index, type: 'function', function: { name, arguments: JSON.stringify(a) } })) },
    finish_reason: 'tool_calls',
  }] });
  const answer = (content) => sse({ choices: [{ delta: { content }, finish_reason: 'stop' }] });
  const printedPage = (id, extra = '') => `<tool_call>
<function=fetch_page>
<parameter=url>
https://example.org/printed-${id}
</parameter>
<parameter=focus>
survey heights
</parameter>
${extra}</function>
</tool_call>`;

  await t.test('two printed page reads after several large lookups get a fresh structured batch and individual approvals', async (t) => {
    nCtx = 65536;
    t.after(() => { nCtx = 8192; });
    msgs = []; bodies.length = 0;
    Object.assign(cfg, { on: { web_search: true, fetch_page: true }, ask: { fetch_page: true }, search: 'tavily', tavilyKey: 'test-key' });
    const pages = [], approvals = [];
    const printed = printedPage(1) + printedPage(2, '<parameter=start>\n5408\n</parameter>\n');
    const fetches = ['index', 'overview', 'east', 'west'].map((part) => ({ url: 'https://example.org/' + part }));
    t.mock.method(https, 'get', (address, options, receive) => {
      pages.push(address.href);
      const res = Readable.from([Buffer.from('Survey report. '.repeat(900))]);
      res.statusCode = 200;
      res.headers = { 'content-type': 'text/plain' };
      queueMicrotask(() => receive(res));
      return new EventEmitter();
    });
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      if (url === 'https://api.tavily.com/search') {
        return Response.json({ results: [{ title: 'Report', url: fetches[0].url, content: 'Details. '.repeat(900) }] });
      }
      bodies.push(JSON.parse(init.body));
      switch (bodies.length) {
        case 1: return structured('web_search', [{ query: 'east' }, { query: 'west' }]);
        case 2: return structured('fetch_page', fetches.slice(0, 2));
        case 3: return sse(
          { choices: [{ delta: { reasoning_content: 'Check both measurements.' } }] },
          { choices: [{ delta: { content: printed.slice(0, 6) } }] },
          { choices: [{ delta: { content: printed.slice(6) }, finish_reason: 'stop' }] });
        case 4: return structured('fetch_page', fetches.slice(2));
        default: return answer('Here are the verified heights.');
      }
    });
    await generate(1, { user: { content: 'Compare the surveys.' } }, (type, data) => {
      if (type !== 'tool') return;
      const i = data.tool.calls.findIndex(c => c.status === 'pending');
      if (i < 0) return;
      approvals.push(JSON.parse(data.tool.calls[i].arguments).url);
      queueMicrotask(() => tools.answer(`${data.id}:${i}`, true));
    });
    assert.equal(bodies.length, 5);
    assert.deepEqual(bodies[3].tool_choice, { type: 'function', function: { name: 'fetch_page' } });
    assert.equal(bodies[3].parallel_tool_calls, true);
    assert.deepEqual(bodies[3].messages, bodies[2].messages);
    assert.deepEqual(approvals, fetches.map(a => a.url));
    assert.deepEqual(pages, approvals);
    assert.equal(bodies[4].messages.filter(m => m.role === 'tool').length, 6);
    assert.ok(!msgs.some(m => m.content.includes('<tool_call>')));
    assert.equal(msgs.at(-1).content, 'Here are the verified heights.');
  });

  await t.test('the eighth round leads directly to an answer without tool definitions', async (t) => {
    msgs = []; bodies.length = 0;
    Object.assign(cfg, { on: { calculator: true }, ask: {} });
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      bodies.push(JSON.parse(init.body));
      return bodies.at(-1).tools && bodies.length <= 9
        ? structured('calculator', [{ expression: '1+1' }]) : answer('Two.');
    });
    await generate(1, { user: { content: 'Calculate.' } }, () => {});
    assert.equal(bodies.length, 9);
    assert.equal(bodies[8].tools, undefined);
    assert.equal(bodies[8].tool_choice, 'none');
    assert.equal(msgs.filter(m => m.role === 'tool').length, 8);
    assert.equal(msgs.at(-1).stats.toolLimit, 'rounds');
    assert.equal(msgs.at(-1).content, 'Two.');
  });

  await t.test('a retry needs a successful prior lookup, complete markup and a valid structured response', async (t) => {
    Object.assign(cfg, { on: { web_search: true, fetch_page: true, calculator: true }, ask: {} });
    const page = printedPage(1);
    const prior = { role: 'tool', content: 'Synthetic result', tool: { id: 'first', name: 'web_search', status: 'done' } };
    const valid = { url: 'https://example.org/unexpected' };
    const scenarios = [
      { status: 'denied' }, { status: 'error' }, { disabled: true },
      { text: page.slice(0, -1) }, { text: page + '\nAn example.' },
      { text: '```xml\n' + page + '\n```' },
      { retry: () => structured('calculator', [{ expression: '1+1' }]) },
      { retry: () => structured('fetch_page', [valid, valid]) },
      { retry: () => structured('fetch_page', [{}]) },
      { retry: () => answer(page) },
    ];
    const get = t.mock.method(https, 'get', () => assert.fail('Unexpected network access'));
    for (const { status = 'done', disabled, text = page, retry } of scenarios) {
      cfg.on.fetch_page = !disabled;
      msgs = [{ role: 'user', content: 'Research.' },
        { role: 'assistant', content: '', tool: { calls: [{ id: 'first', name: 'web_search', arguments: '{"query":"sample"}', status }] } },
        { ...prior, tool: { ...prior.tool, status } }];
      bodies.length = 0;
      const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
        bodies.push(JSON.parse(init.body));
        return bodies.length === 2 && retry ? retry() : answer(text);
      });
      await generate(1, { mode: 'continue' }, () => {});
      fetch.mock.restore();
      assert.equal(bodies.length, retry ? 2 : 1);
      assert.equal(msgs.length, 4);
      assert.equal(msgs.at(-1).content, text);
      assert.ok(!msgs.at(-1).tool);
    }
    assert.equal(get.mock.callCount(), 0);
  });

  await t.test('a printed follow-up search gets one structured retry', async (t) => {
    Object.assign(cfg, { on: { web_search: true }, ask: { web_search: true }, search: 'tavily', tavilyKey: 'test-key' });
    const printed = 'Let me search again.\n\n<tool_call>\n<function=web_search>\n<parameter=query>\nprinted query\n</parameter>\n</function>\n</tool_call>';
    const searchCall = (id, query) => sse({ choices: [{
      delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name: 'web_search', arguments: JSON.stringify({ query }) } }] },
      finish_reason: 'tool_calls',
    }] });
    const queries = [];
    let retrySucceeds = true;
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      const body = JSON.parse(init.body);
      if (url === 'https://api.tavily.com/search') {
        queries.push(body.query);
        return Response.json({ results: [{ title: 'Reference', url: 'https://example.com/temperatures', content: 'Synthetic data.' }] });
      }
      bodies.push(body);
      switch (bodies.length) {
        case 1: return searchCall('initial', 'initial query');
        case 2: return sse({ choices: [{ delta: { content: printed }, finish_reason: 'stop' }] });
        case 3: return retrySucceeds
          ? searchCall('recovered', 'structured query')
          : new Response('{"error":{"message":"Unsupported tool choice"}}', { status: 400 });
        default: return sse({ choices: [{ delta: { content: 'Answered from the search results.' }, finish_reason: 'stop' }] });
      }
    });

    for (const succeeds of [true, false]) {
      retrySucceeds = succeeds;
      msgs = []; bodies.length = 0; queries.length = 0;
      const approvals = [];
      await generate(1, { user: { content: 'Find seasonal water temperatures.' } }, (type, data) => {
        if (type !== 'tool' || data.tool.calls[0].status !== 'pending') return;
        approvals.push(data.tool.calls[0].id);
        setTimeout(() => tools.answer(`${data.id}:0`, true));
      });
      assert.deepEqual(bodies[2].tool_choice, { type: 'function', function: { name: 'web_search' } });
      assert.equal(bodies[2].parallel_tool_calls, false);
      assert.equal(bodies[2].chat_template_kwargs.enable_thinking, false);
      assert.equal(bodies[1].temperature, 1);
      assert.equal(bodies[2].temperature, 0.7);
      assert.deepEqual(bodies[2].messages, bodies[1].messages);
      if (succeeds) {
        assert.deepEqual(queries, ['initial query', 'structured query']);
        assert.deepEqual(approvals, ['initial', 'recovered']);
        assert.ok(!msgs.some((m) => m.content.includes('<tool_call>')));
        assert.equal(msgs.at(-1).content, 'Answered from the search results.');
      } else {
        assert.equal(bodies.length, 3);
        assert.deepEqual(queries, ['initial query']);
        assert.deepEqual(approvals, ['initial']);
        assert.equal(msgs.at(-1).content, printed);
      }
    }
  });
});
