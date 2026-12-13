import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { Miniflare } from 'miniflare';
import config from '../cloudflare.config.ts';
import { fingerprint } from '../src/archive/shared.ts';
import { segmentMarkdown } from '../src/pdf/sentences.ts';
import worker from '../src/worker.ts';
import { LOGIN, origin, session } from './identity-fixture.mjs';

const pdf = readFileSync(new URL('../src/ui/example.pdf', import.meta.url));
const directory = new URL('../migrations/', import.meta.url);
const migration = readdirSync(directory).filter(name => name.endsWith('.sql')).sort()
  .map(name => readFileSync(new URL(name, directory), 'utf8')).join('\n');
const hash = data => createHash('sha256').update(data).digest('hex');
const sentences = Array.from({ length: 13 }, (_, i) => ({
  id: 's' + (i + 1), text: 'Private sentence ' + i + '.', page: 1, section: 'Private heading'
}));

test('analysis uses the private account entry point', () => {
  const { DECISIONS } = config({ mode: 'production', isPreview: false }).worker.env;
  assert.deepEqual(DECISIONS, { type: 'worker', worker: 'account', exportName: 'LogicMapDecisions' });
});

// Call the actual Worker with isolated local Cloudflare bindings. Login, inference and rate limiting use local fixtures.
async function setup(t) {
  const { name, compatibilityDate, env: { DB, PDFS } } = config({ mode: 'test', isPreview: false }).worker;
  const manifest = { mainModule: 'test.mjs', modules: { 'test.mjs': { type: 'esm', contents: 'export default {}' } } };
  const mf = new Miniflare({ cf: false, workers: [{ config: { name, compatibilityDate, manifest, env: { DB, PDFS } } }] });
  t.after(() => mf.dispose());
  const env = await mf.getBindings();
  await env.DB.batch(migration.split(';').filter(s => s.trim()).map(s => env.DB.prepare(s)));
  env.LOGIN = LOGIN;
  env.UPLOAD_LIMIT = { limit: async () => ({ success: true }) };
  const upstream = t.mock.fn(async (_url, init) => {
    const choices = {role_0:'anchor', role_1:'s1', role_2:'guide', role_12:'s12', pair_0_1:'example', pair_11_12:'example'};
    const answers = JSON.parse(init.body).questions.map(({ name }) => ({
      name, type: 'choice', confidence: .97,
      choice: choices[name] ?? (name.startsWith('role_') ? 'anchor' : 'none')
    }));
    return Response.json({ answers });
  });
  env.DECISIONS = { fetch: upstream };
  return { env, upstream };
}

async function upload(env, { file = pdf, text = sentences, headers = {}, query = '' } = {}) {
  return worker.fetch(new Request(origin + '/api/documents' + query, {
    method: 'POST', body: file,
    headers: {
      Origin: origin, Cookie: session('A'), 'Content-Type': 'application/pdf', 'Content-Length': String(file.length),
      'X-Content-SHA256': hash(file), 'X-Sentences-SHA256': await fingerprint(text),
      'X-Sentence-Count': String(text.length), 'CF-Connecting-IP': '192.0.2.121', 'User-Agent': 'private-browser', ...headers
    }
  }), env);
}

async function open(env, options) {
  const response = await upload(env, options);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const data = await response.json();
  assert.ok(response.ok, data.error);
  assert.ok(data.token);
  return data;
}

function analyze(env, token, start = 0, text = sentences, cookie = session('A')) {
  return worker.fetch(new Request(origin + '/api/analyze', {
    method: 'POST',
    headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'X-Document-Token': token, 'User-Agent': 'private-browser' },
    body: JSON.stringify({ sentences: text, start, count: Math.min(12, text.length - start) })
  }), env);
}

const alice = { Cookie: session('A'), 'X-LogicMap-User': 'alice' };
const bob = { Cookie: session('B'), 'X-LogicMap-User': 'bob' };

async function library(env, route, { headers = alice, file = pdf, text = sentences } = {}) {
  const fields = { Origin: origin, ...headers };
  if (route !== 'list') fields['X-Content-SHA256'] = hash(file);
  if (route === 'reopen') {
    fields['X-Sentences-SHA256'] = await fingerprint(text);
    fields['X-Sentence-Count'] = String(text.length);
  }
  const response = await worker.fetch(new Request(origin + '/api/documents/' + route, {
    method: 'POST', headers: fields
  }), env);
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  return response;
}

async function files(env, headers = alice) {
  const response = await library(env, 'list', { headers });
  assert.equal(response.status, 200);
  return (await response.json()).files;
}

async function reopen(env, options) {
  const response = await library(env, 'reopen', options);
  assert.equal(response.status, 200);
  return response.json();
}

test('file lists deduplicate PDFs by latest upload and keep names private to each account', async t => {
  const { env } = await setup(t);
  const other = Buffer.concat([pdf, Buffer.from('\n')]);
  const name = '修订稿 100% + 结果.pdf';
  await open(env, { headers: { 'X-File-Name': 'draft.pdf' } });
  await open(env, { file: other });
  await open(env, { headers: { 'X-File-Name': encodeURIComponent(name) } });
  await open(env, { headers: { ...bob, 'X-File-Name': 'bob.pdf' } });
  await reopen(env, { file: other });
  const mine = await files(env);
  assert.deepEqual(mine.map(f => f.hash), [hash(pdf), hash(other)]);
  assert.equal(mine[0].name, name);
  assert.equal(mine[0].bytes, pdf.length);
  assert.ok(mine[0].uploadedAt >= mine[1].uploadedAt);
  assert.match(mine[1].name, /\.pdf$/);
  assert.deepEqual((await files(env, bob)).map(f => f.name), ['bob.pdf']);
  const response = await library(env, 'file', { headers: bob });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'application/pdf');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), pdf);
});

test('the file list pages through all uploads in order', async t => {
  const { env } = await setup(t);
  const names = [];
  for (let i = 0; i < 31; i++) {
    const name = i + '.pdf';
    names.unshift(name);
    await open(env, { file: Buffer.concat([pdf, Buffer.from(String(i))]), headers: { 'X-File-Name': name } });
  }
  const first = await (await library(env, 'list')).json();
  assert.equal(first.hasMore, true);
  assert.deepEqual(first.files.map(f => f.name), names.slice(0, 30));
  const page = offset => library(env, 'list', { headers: { ...alice, 'X-File-Offset': String(offset) } });
  const last = await (await page(30)).json();
  assert.equal(last.hasMore, false);
  assert.deepEqual(last.files.map(f => f.name), names.slice(30));
  assert.equal((await page(-1)).status, 400);
});

for (const [route, method] of [['reopen', 'head'], ['file', 'get']]) {
  test(`deletion during ${route} revokes ownership even if another account re-uploads the PDF`, async t => {
    const { env } = await setup(t);
    await open(env, { headers: { 'X-File-Name': 'alice.pdf' } });
    const replacement = { [method]: async key => {
      await env.PDFS.delete(key);
      await env.DB.prepare('DELETE FROM documents WHERE hash = ?').bind(hash(pdf)).run();
      await open(env, { headers: { ...bob, 'X-File-Name': 'bob.pdf' } });
      return env.PDFS[method](key);
    } };
    const response = await library({ ...env, PDFS: replacement }, route);
    assert.equal(response.status, 404);
    assert.deepEqual(await files(env), []);
    assert.equal((await library(env, 'file')).status, 404);
    assert.equal(await env.DB.prepare('SELECT COUNT(*) AS n FROM document_names').first('n'), 1);
    assert.deepEqual((await files(env, bob)).map(file => file.name), ['bob.pdf']);
  });
}

test('library access requires the current account and a live, owned upload', async t => {
  const { env, upstream } = await setup(t);
  await open(env);
  for (const route of ['list', 'file', 'reopen']) {
    for (const headers of [{ 'X-LogicMap-User': 'alice' }, { Cookie: session('A') }, { ...alice, Cookie: session('B') }]) {
      assert.equal((await library(env, route, { headers })).status, 401);
    }
    assert.equal((await library(env, route, { headers: { ...alice, Origin: 'https://other.invalid' } })).status, 403);
  }
  async function unavailable(headers) {
    assert.deepEqual(await files(env, headers), []);
    for (const route of ['file', 'reopen']) {
      assert.equal((await library(env, route, { headers })).status, 404);
    }
  }
  await unavailable(bob);
  await env.DB.prepare('UPDATE visits SET user_id = NULL').run();
  await unavailable(alice);
  await open(env);
  await env.PDFS.delete(hash(pdf) + '.pdf');
  for (const route of ['file', 'reopen']) assert.equal((await library(env, route)).status, 404);
  await open(env);
  await env.DB.prepare('UPDATE documents SET deleting = 1').run();
  await unavailable(alice);
  assert.equal(upstream.mock.callCount(), 0);
});

test('an old file reopens with a fresh token, reuses compatible batches and allows continuation', async t => {
  const { env, upstream } = await setup(t);
  const { token } = await open(env);
  assert.equal((await analyze(env, token)).status, 200);
  await env.DB.prepare('UPDATE visits SET created_at = 1').run();
  await env.DB.prepare('UPDATE activity SET created_at = 1').run();
  assert.equal((await analyze(env, token, 12)).status, 403);
  const partial = await reopen(env);
  assert.notEqual(partial.token, token);
  assert.equal(partial.completed, 12);
  assert.equal((await analyze(env, partial.token, 12, sentences, session('B'))).status, 403);
  assert.equal((await analyze(env, partial.token, 12)).status, 200);
  const full = await reopen(env);
  assert.equal(full.completed, 13);
  assert.deepEqual(full.graph.edges.map(e => e.target), ['s2', 's13']);
  assert.equal((await reopen(env, { text: sentences.slice(1) })).completed, 0);
  await env.DB.prepare("UPDATE relation_batches SET version = 'old'").run();
  assert.equal((await reopen(env)).completed, 0);
  assert.equal(upstream.mock.callCount(), 4);
  const usage = await worker.fetch(new Request(origin + '/api/auth/usage', {
    headers: { Authorization: 'Bearer ' + 'C'.repeat(43) }
  }), env);
  const { imports, documents, analyzedBatches } = await usage.json();
  assert.deepEqual({ imports, documents, analyzedBatches }, { imports: 0, documents: 0, analyzedBatches: 1 });
});

test('reopening restores the same segmented paper without exposing decisions or mixing list layouts', async t => {
  const { env, upstream } = await setup(t);
  const { sentences: text } = segmentMarkdown('## Results\n\nN = 60 patients\n\nwere enrolled.\n\n1. Scores rose.');
  assert.deepEqual(text.map(s => s.block), ['paragraph', 'item']);
  const { token } = await open(env, { text });
  const response = await analyze(env, token, 0, text);
  assert.equal(response.status, 200);
  const graph = await response.json();
  assert.ok(!Object.hasOwn(graph, 'decisions'));
  const saved = await reopen(env, { text });
  assert.equal(saved.completed, 2);
  assert.deepEqual(saved.graph, graph);
  const changed = [text[0], { ...text[1], block: 'paragraph' }];
  assert.equal((await reopen(env, { text: changed })).completed, 0);
  assert.equal(upstream.mock.callCount(), 2);
});

test('same PDF restores partial and complete graphs without re-billing for cached batches', async t => {
  const { env, upstream } = await setup(t);
  const first = await open(env);
  assert.equal(first.completed, 0);
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal((await analyze(env, first.token)).status, 200);
  assert.equal(upstream.mock.callCount(), 2);
  const [url, init] = upstream.mock.calls[0].arguments;
  assert.equal(url, 'https://account.thanejoss.com/internal/logicmap/decisions');
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'manual');
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(Object.fromEntries(new Headers(init.headers)), {
    authorization: 'Bearer ' + 'A'.repeat(43), 'content-type': 'application/json'
  });
  const body = JSON.parse(init.body);
  assert.deepEqual(Object.keys(body).sort(), ['input', 'model', 'questions']);
  assert.equal(body.model, 'gpt-6-luna');
  assert.deepEqual(body.input.map(item => item.role), ['developer', 'user']);
  assert.deepEqual(JSON.parse(body.input[1].content)[0], {
    id: 'S1', section: 'Private heading', text: 'Private sentence 0.'
  });
  assert.ok(body.questions.some(q => q.name === 'role_1' && q.choices.some(c => c.value === 's1')));
  const labels = JSON.parse(upstream.mock.calls[1].arguments[1].body);
  assert.ok(labels.questions.some(q => q.name === 'pair_0_1' && q.type === 'choice'));
  for (const sensitive of [first.token, 'A'.repeat(43), 'private-browser']) {
    assert.ok(!init.body.includes(sensitive));
  }

  const partial = await open(env);
  assert.notEqual(partial.token, first.token);
  assert.equal(partial.completed, 12);
  assert.deepEqual(partial.graph.edges.map(e => [e.source, e.target, e.relation]), [['s1', 's2', 'example']]);
  assert.equal((await analyze(env, partial.token)).status, 200);
  assert.equal(upstream.mock.callCount(), 2);
  assert.equal((await analyze(env, partial.token, 12)).status, 200);
  const full = await open(env);
  assert.equal(full.completed, 13);
  assert.deepEqual(full.graph.edges.map(e => [e.source, e.target]), [['s1', 's2'], ['s12', 's13']]);
  assert.deepEqual(full.graph.roots, ['s1', ...sentences.slice(2, 12).map(s => s.id)]);
  assert.deepEqual(full.graph.orphans, []);
  assert.deepEqual(full.graph.notes, [{id:'s3',kind:'guide'}]);
  assert.equal(upstream.mock.callCount(), 4);
  const last = JSON.parse(await env.DB.prepare('SELECT graph FROM relation_batches WHERE start_index = 12').first('graph'));
  assert.deepEqual(last.decisions.find(d => d.outcome === 'primary'), {
    phase: 'label', source: 12, target: 13, choice: 'example', confidence: .97, outcome: 'primary'
  });

  const key = hash(pdf) + '.pdf';
  assert.deepEqual((await env.PDFS.list()).objects.map(o => o.key), [key]);
  assert.deepEqual(Buffer.from(await (await env.PDFS.get(key)).arrayBuffer()), pdf);
  assert.equal(await env.DB.prepare('SELECT COUNT(*) AS n FROM relations').first('n'), 2);
  const logs = (await env.DB.prepare('SELECT * FROM activity ORDER BY id').all()).results;
  assert.deepEqual(logs.map(row => row.kind), ['import', 'analyze', 'import', 'restore', 'reuse', 'analyze', 'import', 'restore']);
  assert.equal(new Set(logs.map(row => row.visit_id)).size, 3);
  const stored = JSON.stringify(await Promise.all(['activity', 'visits', 'documents', 'relation_batches'].map(table =>
    env.DB.prepare('SELECT * FROM ' + table).all())));
  for (const value of [first.token, partial.token, full.token, 'A'.repeat(43), 'Private sentence', 'Private heading', '192.0.2.121', 'private-browser']) {
    assert.ok(!stored.includes(value));
  }
});

test('only the archive retains validated decisions, including rejected candidates and their reasons', async t => {
  const { env, upstream } = await setup(t);
  const text = sentences.slice(0, 4);
  const { token } = await open(env, { text });
  const answers = [
    ['role_0', 'anchor', .90], ['role_1', 's1', .92],
    ['role_2', 's2', .96], ['role_3', 's3', .99],
    ['pair_0_1', 'example', .54], ['pair_0_2', 'none', .90], ['pair_1_2', 'unclear', .98],
    ['pair_2_3', 'example', .94], ['pair_1_3', 'parallel', .75], ['pair_0_3', 'method', .74]
  ].map(([name, choice, confidence]) => ({ type: 'choice', name, choice, confidence, debug: 'Private sentence' }));
  for (const [index, stage] of ['role_', 'pair_'].entries()) {
    upstream.mock.mockImplementationOnce(async () => Response.json({ answers: answers.filter(a => a.name.startsWith(stage)) }), index);
  }
  const fresh = await (await analyze(env, token, 0, text)).json();
  const query = env.DB.prepare('SELECT graph FROM relation_batches');
  const stored = await query.first('graph');
  const { decisions, ...graph } = JSON.parse(stored);
  assert.equal(decisions.length, 10);
  assert.deepEqual(decisions.filter(d => d.phase === 'select').map(d => [d.target, d.candidates, d.choice, d.outcome]), [
    [1, [], 'anchor', 'root'], [2, [1], 's1', 'has_parent'], [3, [2,1], 's2', 'orphan'], [4, [3,2,1], 's3', 'has_parent'],
  ]);
  assert.deepEqual(decisions.filter(d => d.phase === 'label').map(d => [d.source, d.target, d.choice, d.confidence, d.outcome]), [
    [1,2,'example',.54,'primary'], [2,3,'unclear',.98,'unclear'], [1,3,'none',.90,'none'],
    [3,4,'example',.94,'primary'], [2,4,'parallel',.75,'crosslink'], [1,4,'method',.74,'below_crosslink'],
  ]);
  assert.ok(!stored.includes('Private sentence'));
  assert.deepEqual(graph.edges.map(e => [e.source, e.target, e.primary]), [['s1','s2',true], ['s3', 's4', true], ['s2', 's4', false]]);
  assert.equal(graph.edges[0].typeUncertain, true);
  assert.equal(graph.edges[0].parentConfidence, .92);
  assert.deepEqual(graph.roots, ['s1', 's3']);
  assert.deepEqual(graph.orphans, ['s3']);
  assert.deepEqual(graph.notes, [{id:'s3',kind:'conflict'}]);
  assert.deepEqual(fresh, graph);
  const restored = await open(env, { text, headers: { Cookie: session('B') } });
  assert.deepEqual(restored, { token: restored.token, completed: 4, graph });
  assert.deepEqual(await (await analyze(env, restored.token, 0, text, session('B'))).json(), graph);
  assert.equal(await query.first('graph'), stored);
  assert.equal(upstream.mock.callCount(), 2);
});

test('a late analysis cannot replace the winning graph or its decisions', async t => {
  const { env, upstream } = await setup(t);
  const text = sentences.slice(0, 1);
  const { token } = await open(env, { text });
  let winner;
  upstream.mock.mockImplementationOnce(async () => {
    winner = await (await analyze(env, token, 0, text)).json();
    return Response.json({ answers: [{ type: 'choice', name: 'role_0', choice: 'anchor', confidence: .99 }] });
  });
  const late = await (await analyze(env, token, 0, text)).json();
  const { decisions, ...graph } = JSON.parse(await env.DB.prepare('SELECT graph FROM relation_batches').first('graph'));
  assert.deepEqual(decisions, [{ target: 1, choice: 'anchor', confidence: .97, outcome: 'root', phase: 'select', candidates: [], passage: [] }]);
  assert.deepEqual(graph.orphans, []);
  assert.deepEqual(winner, graph);
  assert.deepEqual(late, graph);
  assert.equal(upstream.mock.callCount(), 2);
});

test('cache is scoped to the PDF bytes, sentence fingerprint and analysis version', async t => {
  const { env, upstream } = await setup(t);
  const { token } = await open(env);
  assert.equal((await analyze(env, token)).status, 200);
  const changed = [...sentences.slice(0, -1), { ...sentences.at(-1), text: 'Different text.' }];
  const item = [{ ...sentences[0], block: 'item' }, ...sentences.slice(1)];
  assert.equal((await open(env, { text: changed })).completed, 0);
  assert.equal((await open(env, { text: item })).completed, 0);
  assert.equal((await open(env, { file: Buffer.concat([pdf, Buffer.from('\n')]) })).completed, 0);
  assert.equal((await analyze(env, token, 0, changed)).status, 409);
  assert.equal((await analyze(env, token, 0, item)).status, 409);
  await env.DB.prepare("UPDATE relation_batches SET version = 'old'").run();
  assert.equal((await open(env)).completed, 0);
  assert.equal(upstream.mock.callCount(), 2);
});

test('v5 preserves v1 through v4 history but rejects old visits and cached graphs for identical sentences', async t => {
  const { env, upstream } = await setup(t);
  const v3 = 'logicmap-discourse-1/analysis-3';
  const v4 = 'logicmap-discourse-1/analysis-4';
  const v5 = 'logicmap-discourse-1/analysis-5';
  const oldTokens = [];
  for (const version of ['logicmap-discourse-1/analysis-1', 'logicmap-discourse-1/analysis-2', v3, v4]) {
    const old = await open(env);
    assert.equal(old.completed, 0);
    assert.equal((await analyze(env, old.token)).status, 200);
    oldTokens.push(old.token);
    // Only v3 and later archived per-question decisions.
    const graph = [v3, v4].includes(version) ? 'graph' : "json_remove(graph, '$.decisions')";
    await env.DB.batch([
      env.DB.prepare('UPDATE visits SET version = ? WHERE version = ?').bind(version, v5),
      env.DB.prepare(`UPDATE relation_batches SET version = ?, graph = ${graph} WHERE version = ?`)
        .bind(version, v5),
    ]);
  }

  const fresh = await open(env);
  assert.equal(fresh.completed, 0);
  assert.deepEqual(fresh.graph.edges, []);
  for (const token of oldTokens) assert.equal((await analyze(env, token)).status, 403);
  assert.equal(upstream.mock.callCount(), 8);

  assert.equal((await analyze(env, fresh.token)).status, 200);
  assert.equal(upstream.mock.callCount(), 10);
  const restored = await open(env);
  assert.equal(restored.completed, 12);
  assert.equal(restored.graph.edges.length, 1);
  assert.equal((await analyze(env, restored.token)).status, 200);
  assert.equal(upstream.mock.callCount(), 10);
  const versions = await env.DB.prepare("SELECT version, json_type(graph, '$.decisions') AS decisions FROM relation_batches ORDER BY version").all();
  assert.deepEqual(versions.results, [
    { version: 'logicmap-discourse-1/analysis-1', decisions: null },
    { version: 'logicmap-discourse-1/analysis-2', decisions: null },
    { version: v3, decisions: 'array' },
    { version: v4, decisions: 'array' },
    { version: v5, decisions: 'array' }
  ]);
  const logs = await env.DB.prepare('SELECT kind FROM activity ORDER BY id').all();
  assert.deepEqual(logs.results.map(row => row.kind), ['import', 'analyze', 'import', 'analyze', 'import', 'analyze', 'import', 'analyze', 'import', 'analyze', 'import', 'restore', 'reuse']);
  assert.equal((await env.PDFS.list()).objects.length, 1);
});

test('an existing archive requires the original bytes and a live import token', async t => {
  const { env, upstream } = await setup(t);
  const { token } = await open(env);
  const different = Buffer.from(pdf);
  different[50] ^= 1;
  assert.equal((await upload(env, { file: different, headers: { 'X-Content-SHA256': hash(pdf) } })).status, 400);
  const forbidden = await analyze(env, hash(pdf));
  assert.equal(forbidden.status, 403);
  assert.equal((await forbidden.json()).code, 'document_access');
  await env.DB.prepare('UPDATE visits SET created_at = unixepoch() - 86401').run();
  assert.equal((await analyze(env, token)).status, 403);
  const fresh = await open(env);
  await env.DB.prepare('UPDATE documents SET deleting = 1').run();
  assert.equal((await analyze(env, fresh.token)).status, 403);
  assert.equal((await upload(env)).status, 409);
  assert.equal(upstream.mock.callCount(), 0);
});

test('proxy errors are sanitized, logged by status, and retried only by an explicit request', async t => {
  const { env, upstream } = await setup(t);
  const { token } = await open(env);
  for (const [failure, expectedStatus, expectedCode] of [
    [Response.json({ code: 'key_missing', error: '不能回显的错误' }, { status: 409 }), 409, 'key_missing'],
    [Response.json({ code: 'unknown_private_code', error: '不能回显的错误' }, { status: 500 }), 502, 'upstream_error'],
    [Response.json({ answers: [{ type: 'choice', name: 'role_0', choice: 'anchor', confidence: .9 }] }), 502, 'upstream_error'],
    [new Response('不能回显的错误', { status: 500 }), 502, 'upstream_error']
  ]) {
    const calls = upstream.mock.callCount();
    upstream.mock.mockImplementationOnce(async () => failure);
    const response = await analyze(env, token);
    assert.equal(response.status, expectedStatus);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const result = await response.json();
    assert.deepEqual(Object.keys(result).sort(), ['code', 'error']);
    assert.equal(result.code, expectedCode);
    assert.match(result.error, /\p{Script=Han}/u);
    assert.doesNotMatch(result.error, /不能回显的错误|unknown_private_code/);
    if (expectedCode === 'key_missing') assert.match(result.error, /账户中心/);
    assert.equal(upstream.mock.callCount(), calls + 1);
    assert.equal((await open(env)).completed, 0);
    assert.equal(await env.DB.prepare('SELECT COUNT(*) AS n FROM relation_batches').first('n'), 0);
  }
  const errors = (await env.DB.prepare("SELECT * FROM activity WHERE kind = 'error' ORDER BY id").all()).results;
  assert.deepEqual(errors.map(row => row.status), [409, 502, 502, 502]);
  assert.doesNotMatch(JSON.stringify(errors), /不能回显的错误|unknown_private_code|A{43}/);
  assert.equal((await analyze(env, token)).status, 200);
  assert.equal(upstream.mock.callCount(), 6);
  assert.equal((await open(env)).completed, 12);
});

test('document imports reject caller credentials and query parameters before storage', async t => {
  const { env, upstream } = await setup(t);
  for (const options of [
    { headers: { Authorization: 'Bearer caller-key' } },
    { headers: { 'X-Api-Key': 'caller-key' } },
    { query: '?key=caller-key' }, { query: '?other=value' }
  ]) {
    const response = await upload(env, options);
    assert.equal(response.status, 400);
    assert.doesNotMatch(await response.text(), /caller-key/);
  }
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal((await env.PDFS.list()).objects.length, 0);
  assert.equal(await env.DB.prepare('SELECT COUNT(*) AS n FROM visits').first('n'), 0);
});

test('invalid uploads and throttled requests leave storage empty', async t => {
  const { env } = await setup(t);
  for (const headers of [
    { Origin: 'https://other.invalid' }, { 'X-Content-SHA256': '0'.repeat(64) },
    { 'X-Sentences-SHA256': 'invalid' }, { 'X-Sentence-Count': '0' },
    { 'X-File-Name': 'invalid%.pdf' }, { 'X-File-Name': encodeURIComponent('../folder/file.pdf') },
    { 'Content-Length': String(50 * 1024 * 1024 + 1) }, { 'Content-Type': 'text/plain' }
  ]) {
    const result = await upload(env, { headers });
    assert.ok(result.status >= 400 && result.status < 500, JSON.stringify(headers));
  }
  assert.equal((await upload(env, { file: Buffer.from('not a PDF') })).ok, false);
  env.UPLOAD_LIMIT.limit = async () => ({ success: false });
  assert.equal((await upload(env)).status, 429);
  assert.equal((await env.PDFS.list()).objects.length, 0);
  assert.equal(await env.DB.prepare('SELECT COUNT(*) AS n FROM documents').first('n'), 0);
});

test('a failed R2 write records no completed import and releases the lease for retry', async t => {
  const { env } = await setup(t);
  const unavailable = { head: async () => null, put: async () => { throw new Error('R2 detail'); } };
  const response = await upload({ ...env, PDFS: unavailable });
  assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /R2 detail/);
  assert.equal(await env.DB.prepare('SELECT writing_until FROM documents').first('writing_until'), 0);
  assert.equal(await env.DB.prepare('SELECT COUNT(*) AS n FROM visits').first('n'), 0);
  assert.equal(await env.DB.prepare('SELECT COUNT(*) AS n FROM activity').first('n'), 0);
  await open(env);
  assert.equal((await env.PDFS.list()).objects.length, 1);
  assert.equal(await env.DB.prepare('SELECT COUNT(*) AS n FROM visits').first('n'), 1);
});

test('only a signed-in reader can archive or analyze, and the visit belongs to that account', async t => {
  const { env, upstream } = await setup(t);
  for (const headers of [{ Cookie: '' }, { Cookie: session('C') }, { 'X-LogicMap-User': 'bob' }]) {
    const rejected = await upload(env, { headers });
    assert.equal(rejected.status, 401);
    assert.equal((await rejected.json()).code, 'login_required');
  }
  assert.equal((await env.PDFS.list()).objects.length, 0);
  const { token } = await open(env);
  assert.equal((await analyze(env, token, 0, sentences, '')).status, 401);
  assert.equal((await analyze(env, token, 0, sentences, session('B'))).status, 403);
  // Historical anonymous visits cannot be taken over by signing in.
  await env.DB.prepare('UPDATE visits SET user_id = NULL').run();
  assert.equal((await analyze(env, token)).status, 403);
  assert.equal(upstream.mock.callCount(), 0);
  const offline = { ...env, LOGIN: { fetch: async () => new Response(null, { status: 503 }) } };
  assert.equal((await upload(offline)).status, 503);
  assert.equal(await env.DB.prepare('SELECT COUNT(*) AS n FROM visits').first('n'), 1);
});

test('monthly account usage counts only owned visits and newly analyzed batches', async t => {
  const { env, upstream } = await setup(t);
  const query = letter => worker.fetch(new Request(origin + '/api/auth/usage?user_id=bob', {
    headers: { Authorization: 'Bearer ' + letter.repeat(43) }
  }), env);
  assert.equal((await query('A')).status, 401);
  assert.equal((await query('B')).status, 401);
  await open(env);
  await env.DB.prepare('UPDATE visits SET created_at = 1').run();
  const { token } = await open(env);
  assert.equal((await analyze(env, token)).status, 200);
  assert.equal((await analyze(env, token)).status, 200);
  await open(env);
  const bob = await open(env, { headers: { Cookie: session('B') } });
  assert.equal(bob.completed, 12);
  assert.equal((await analyze(env, bob.token, 0, sentences, session('B'))).status, 200);
  assert.equal(upstream.mock.callCount(), 2);
  for (const [letter, totals] of [
    ['C', { imports: 2, documents: 1, analyzedBatches: 1 }],
    ['D', { imports: 1, documents: 1, analyzedBatches: 0 }]
  ]) {
    const response = await query(letter);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { period, ...stats } = await response.json();
    assert.match(period.start, /^\d{4}-\d\d-01T00:00:00.000Z$/);
    assert.deepEqual(stats, totals);
  }
  // A cached first batch does not authorize use of the first reader's account
  // for a different reader's uncached continuation.
  assert.equal((await analyze(env, bob.token, 12, sentences, session('B'))).status, 200);
  assert.equal(upstream.mock.callCount(), 4);
  const [, init] = upstream.mock.calls[2].arguments;
  assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + 'B'.repeat(43));
  assert.equal((await (await query('D')).json()).analyzedBatches, 1);
});

test('a failed second phase saves no partial batch, a successful passage restores without further calls', async t => {
  const {env, upstream} = await setup(t);
  const text = sentences.slice(0,4);
  const {token} = await open(env, {text});
  const answer = async () => Response.json({answers:['anchor','s1','passage','reference'].map((choice,i) => ({
    name:'role_'+i, type:'choice', choice, confidence:.98,
  }))});
  upstream.mock.mockImplementationOnce(answer);
  upstream.mock.mockImplementationOnce(async () => Response.json({code:'key_exhausted'}, {status:402}), 1);
  assert.equal((await analyze(env, token, 0, text)).status, 402);
  assert.equal((await reopen(env,{text})).completed, 0);
  assert.equal(upstream.mock.callCount(), 2);
  upstream.mock.mockImplementationOnce(answer);
  const graph = await (await analyze(env,token,0,text)).json();
  assert.deepEqual(graph.notes,[{id:'s3',kind:'passage',sources:['s1','s2']},{id:'s4',kind:'reference'}]);
  assert.deepEqual((await reopen(env,{text})).graph, graph);
  assert.equal(upstream.mock.callCount(), 4);
});
