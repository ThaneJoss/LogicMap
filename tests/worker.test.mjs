import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/worker.ts';
import { LOGIN, origin, session } from './identity-fixture.mjs';

const env = { LOGIN, ASSETS: { fetch: async () => new Response('static content') } };
const sentence = { id: 's1', text: 'An opening claim.', page: 1 };

function analyze(body, headers = {}) {
  return worker.fetch(new Request(origin + '/api/analyze', {
    method: 'POST',
    headers: { Origin: origin, Cookie: session('A'), 'Content-Type': 'application/json', Authorization: 'Bearer fixture', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  }), env);
}

test('serves assets while unknown API routes return JSON 404', async () => {
  assert.equal(await (await worker.fetch(new Request(origin), env)).text(), 'static content');
  assert.equal((await worker.fetch(new Request(origin + '/api/missing'), env)).status, 404);
});

test('analysis accepts only same-origin JSON POST requests with an explicit key', async () => {
  const get = await worker.fetch(new Request(origin + '/api/analyze'), env);
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  assert.equal((await analyze({}, { Authorization: '' })).status, 401);
  assert.equal((await analyze({}, { Origin: 'https://another.invalid' })).status, 403);
  assert.equal((await analyze('{}', { 'Content-Type': 'text/plain' })).status, 415);
});

test('rejects invalid ranges, malformed text and duplicate IDs before inference', async () => {
  const base = { sentences: [sentence], start: 0, count: 1 };
  for (const invalid of [
    '{', { ...base, start: 1 }, { ...base, count: 13 },
    { ...base, sentences: [] }, { ...base, sentences: [sentence, sentence] },
    { ...base, sentences: [{ ...sentence, text: '   ' }] },
    { ...base, sentences: [{ ...sentence, page: 0 }] }
  ]) {
    const response = await analyze(invalid);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(typeof (await response.json()).error, 'string');
  }
});

test('enforces byte limit even when the sender omits Content-Length', async () => {
  assert.equal((await analyze('中'.repeat(700000))).status, 413);
});
