import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeSentences, DecisionsError } from './index.ts';

const key = { OPENAI_API_KEY: 'fixture' };
const sentences = [
  ['s0', 'We measure inference latency.'],
  ['s1', 'The modified pipeline shortens inference latency.'],
  ['s2', 'The pipeline reuses the cached intermediate.'],
  ['s3', 'The corpus also spans ten languages.'],
  ['s4', 'Six of those languages are low-resource.'],
].map(([id, text]) => ({id, text}));

const labels = new Map([
  ['role_0', ['anchor', .98]],
  ['pair_0_1', ['response', .97]],
  ['pair_0_2', ['method', .79]],
  ['pair_1_2', ['causal_reason', .95]],
  ['pair_3_4', ['elaboration', .96]],
]);

function answered(questions) {
  return questions.map(question => {
    const [choice, confidence] = labels.get(question.name) ??
      [question.name.startsWith('role_') ? 'dependent' : 'none', .98];
    return {name: question.name, type: 'choice', choice, confidence};
  }).reverse();
}

test('named Decisions results produce a forest and preserve a detached but internally related branch', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/decisions');
    assert.equal(init.headers.Authorization, 'Bearer fixture');
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'gpt-6-luna');
    assert.equal(body.input[0].role, 'developer');
    assert.ok(body.questions.every(question => question.type === 'choice'));
    requests.push(body);
    return Response.json({answers: answered(body.questions)});
  });
  const first = await analyzeSentences(sentences, key, {start: 0, count: 2});
  const next = await analyzeSentences(sentences, key, {start: 2, count: 3});
  assert.deepEqual([...first.roots, ...next.roots], ['s0', 's3']);
  assert.deepEqual([...first.orphans, ...next.orphans], ['s3']);
  assert.deepEqual(next.edges.map(({source, target, primary}) => [source, target, primary]), [
    ['s1', 's2', true], ['s0', 's2', false], ['s3', 's4', true],
  ]);
  assert.equal(next.edges[0].label, '解释原因');
  assert.equal(requests.length, 2);
  const pair = requests[1].questions.find(question => question.name === 'pair_1_2');
  assert.match(pair.instructions, /target S3 .*antecedent S2/);
  const excerpts = JSON.parse(requests[1].input[1].content);
  assert.equal(excerpts.find(entry => entry.id === 'S3').text, sentences[2].text);
  assert.ok(pair.choices.every(choice => choice.description.length > 0));
});

test('rejects missing, duplicated, invalid and refused answers without returning a partial graph', async t => {
  let answers;
  t.mock.method(globalThis, 'fetch', async () => Response.json({answers}));
  const ok = {name: 'role_0', type: 'choice', choice: 'anchor', confidence: .9};
  for (const [invalid, status] of [
    [[], 502], [[ok, ok], 502], [[{...ok, confidence: 12}], 502],
    [[{...ok, choice: 'made-up'}], 502], [[{...ok, type: 'refusal'}], 422],
  ]) {
    answers = invalid;
    await assert.rejects(analyzeSentences(sentences.slice(0, 1), key), {name: 'DecisionsError', status});
  }
});

test('retrieves distant Chinese context across batches and keeps low-confidence links unassigned', async t => {
  const long = Array.from({length: 21}, (_, i) => ({id: 's' + i, text: '普通的过渡文字。'}));
  long[5].text = '冗余向量量化可降低索引开销。';
  long[20].text = '冗余向量量化在此指对相同编码进行去重。';
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.ok(body.questions.some(question => question.name === 'pair_5_20'));
    const answers = answered(body.questions);
    const match = answers.find(answer => answer.name === 'pair_5_20');
    Object.assign(match, {choice: 'definition', confidence: .35});
    return Response.json({answers});
  });
  const result = await analyzeSentences(long, key, {start: 20, count: 1});
  assert.deepEqual(result.edges, []);
  assert.deepEqual(result.orphans, ['s20']);
});

test('surfaces sanitized upstream failures', async t => {
  let status;
  t.mock.method(globalThis, 'fetch', async () => new Response('private upstream payload', {status}));
  for (status of [401, 403, 429, 500]) {
    await assert.rejects(analyzeSentences(sentences, key), error => {
      assert.ok(error instanceof DecisionsError);
      assert.equal(error.status, status === 500 ? 502 : status);
      assert.ok(!error.message.includes('private upstream'));
      return true;
    });
  }
});
