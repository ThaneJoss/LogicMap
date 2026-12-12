import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { Miniflare } from 'miniflare';
import config from '../cloudflare.config.ts';
import { fingerprint } from '../src/archive/shared.ts';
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
    const answers = JSON.parse(init.body).questions.map(({ name }) => ({
      name, type: 'choice', confidence: .97,
      choice: name.startsWith('role_') ? 'dependent' : ['pair_0_1', 'pair_11_12'].includes(name) ? 'example' : 'none'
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

test('same PDF restores partial and complete graphs without re-billing for cached batches', async t => {
  const { env, upstream } = await setup(t);
  const first = await open(env);
  assert.equal(first.completed, 0);
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal((await analyze(env, first.token)).status, 200);
  assert.equal(upstream.mock.callCount(), 1);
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
  assert.ok(body.questions.some(q => q.name === 'pair_0_1' && q.type === 'choice'));
  for (const sensitive of [first.token, 'A'.repeat(43), 'private-browser']) {
    assert.ok(!init.body.includes(sensitive));
  }

  const partial = await open(env);
  assert.notEqual(partial.token, first.token);
  assert.equal(partial.completed, 12);
  assert.deepEqual(partial.graph.edges.map(e => [e.source, e.target, e.relation]), [['s1', 's2', 'example']]);
  assert.equal((await analyze(env, partial.token)).status, 200);
  assert.equal(upstream.mock.callCount(), 1);
  assert.equal((await analyze(env, partial.token, 12)).status, 200);
  const full = await open(env);
  assert.equal(full.completed, 13);
  assert.deepEqual(full.graph.edges.map(e => [e.source, e.target]), [['s1', 's2'], ['s12', 's13']]);
  assert.deepEqual(full.graph.roots, ['s1', ...sentences.slice(2, 12).map(s => s.id)]);
  assert.deepEqual(full.graph.orphans, full.graph.roots);
  assert.equal(upstream.mock.callCount(), 2);
  const last = JSON.parse(await env.DB.prepare('SELECT graph FROM relation_batches WHERE start_index = 12').first('graph'));
  assert.deepEqual(last.decisions.find(d => d.outcome === 'primary'), {
    source: 12, target: 13, choice: 'example', confidence: .97, outcome: 'primary'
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
    ['role_0', 'anchor', .90], ['role_1', 'dependent', .92],
    ['role_2', 'dependent', .96], ['role_3', 'dependent', .99],
    ['pair_0_1', 'example', .54], ['pair_0_2', 'none', .90], ['pair_1_2', 'unclear', .98],
    ['pair_2_3', 'example', .94], ['pair_1_3', 'parallel', .75], ['pair_0_3', 'method', .74]
  ].map(([name, choice, confidence]) => ({ type: 'choice', name, choice, confidence, debug: 'Private sentence' }));
  upstream.mock.mockImplementationOnce(async () => Response.json({ answers }));
  const fresh = await (await analyze(env, token, 0, text)).json();
  const query = env.DB.prepare('SELECT graph FROM relation_batches');
  const stored = await query.first('graph');
  const { decisions, ...graph } = JSON.parse(stored);
  assert.deepEqual(decisions.toSorted((a, b) => a.target - b.target || (a.source ?? 0) - (b.source ?? 0)), [
    { target: 1, choice: 'anchor', confidence: .90, outcome: 'root' },
    { target: 2, choice: 'dependent', confidence: .92, outcome: 'orphan' },
    { target: 2, source: 1, choice: 'example', confidence: .54, outcome: 'below_primary' },
    { target: 3, choice: 'dependent', confidence: .96, outcome: 'orphan' },
    { target: 3, source: 1, choice: 'none', confidence: .90, outcome: 'none' },
    { target: 3, source: 2, choice: 'unclear', confidence: .98, outcome: 'unclear' },
    { target: 4, choice: 'dependent', confidence: .99, outcome: 'has_parent' },
    { target: 4, source: 1, choice: 'method', confidence: .74, outcome: 'below_crosslink' },
    { target: 4, source: 2, choice: 'parallel', confidence: .75, outcome: 'crosslink' },
    { target: 4, source: 3, choice: 'example', confidence: .94, outcome: 'primary' }
  ]);
  assert.deepEqual(graph.edges.map(e => [e.source, e.target, e.primary]), [['s3', 's4', true], ['s2', 's4', false]]);
  assert.deepEqual(graph.roots, ['s1', 's2', 's3']);
  assert.deepEqual(graph.orphans, ['s2', 's3']);
  assert.deepEqual(fresh, graph);
  const restored = await open(env, { text, headers: { Cookie: session('B') } });
  assert.deepEqual(restored, { token: restored.token, completed: 4, graph });
  assert.deepEqual(await (await analyze(env, restored.token, 0, text, session('B'))).json(), graph);
  assert.equal(await query.first('graph'), stored);
  assert.equal(upstream.mock.callCount(), 1);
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
  assert.deepEqual(decisions, [{ target: 1, choice: 'dependent', confidence: .97, outcome: 'orphan' }]);
  assert.deepEqual(graph.orphans, ['s1']);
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
  assert.equal(upstream.mock.callCount(), 1);
});

test('v3 preserves v1 and v2 history but rejects old visits and cached graphs for identical sentences', async t => {
  const { env, upstream } = await setup(t);
  const v3 = 'logicmap-discourse-1/analysis-3';
  const oldTokens = [];
  for (const version of ['logicmap-discourse-1/analysis-1', 'logicmap-discourse-1/analysis-2']) {
    const old = await open(env);
    assert.equal(old.completed, 0);
    assert.equal((await analyze(env, old.token)).status, 200);
    oldTokens.push(old.token);
    // Simulate live visits and batches from before per-question decisions were archived.
    await env.DB.batch([
      env.DB.prepare('UPDATE visits SET version = ? WHERE version = ?').bind(version, v3),
      env.DB.prepare("UPDATE relation_batches SET version = ?, graph = json_remove(graph, '$.decisions') WHERE version = ?")
        .bind(version, v3),
    ]);
  }

  const fresh = await open(env);
  assert.equal(fresh.completed, 0);
  assert.deepEqual(fresh.graph.edges, []);
  for (const token of oldTokens) assert.equal((await analyze(env, token)).status, 403);
  assert.equal(upstream.mock.callCount(), 2);

  assert.equal((await analyze(env, fresh.token)).status, 200);
  assert.equal(upstream.mock.callCount(), 3);
  const restored = await open(env);
  assert.equal(restored.completed, 12);
  assert.equal(restored.graph.edges.length, 1);
  assert.equal((await analyze(env, restored.token)).status, 200);
  assert.equal(upstream.mock.callCount(), 3);
  const versions = await env.DB.prepare("SELECT version, json_type(graph, '$.decisions') AS decisions FROM relation_batches ORDER BY version").all();
  assert.deepEqual(versions.results, [
    { version: 'logicmap-discourse-1/analysis-1', decisions: null },
    { version: 'logicmap-discourse-1/analysis-2', decisions: null },
    { version: v3, decisions: 'array' }
  ]);
  const logs = await env.DB.prepare('SELECT kind FROM activity ORDER BY id').all();
  assert.deepEqual(logs.results.map(row => row.kind), ['import', 'analyze', 'import', 'analyze', 'import', 'analyze', 'import', 'restore', 'reuse']);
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
  assert.equal(upstream.mock.callCount(), 5);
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
  assert.equal(upstream.mock.callCount(), 1);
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
  assert.equal(upstream.mock.callCount(), 2);
  const [, init] = upstream.mock.calls[1].arguments;
  assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + 'B'.repeat(43));
  assert.equal((await (await query('D')).json()).analyzedBatches, 1);
});
