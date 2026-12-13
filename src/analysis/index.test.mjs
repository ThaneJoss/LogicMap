import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeSentences, DecisionsError } from './index.ts';

const sentences = [
  ['s0', 'We measure inference latency.'],
  ['s1', 'The modified pipeline shortens inference latency.'],
  ['s2', 'The pipeline reuses the cached intermediate.'],
  ['s3', 'The corpus also spans ten languages.'],
  ['s4', 'Six of those languages are low-resource.'],
].map(([id, text]) => ({id, text}));

const labels = new Map([
  ['role_0', ['anchor', .98]],
  ['role_1', ['s1', .86]],
  ['role_2', ['s2', .95]],
  ['role_4', ['s4', .87]],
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

test('named Decisions results produce a forest and preserve a detached but internally related branch', async () => {
  const requests = [];
  const decide = async (payload, signal) => {
    assert.ok(signal instanceof AbortSignal);
    const body = JSON.parse(payload);
    assert.deepEqual(Object.keys(body).sort(), ['input', 'model', 'questions']);
    assert.equal(body.model, 'gpt-6-luna');
    assert.equal(body.input[0].role, 'developer');
    assert.ok(body.questions.every(question => question.type === 'choice'));
    requests.push(body);
    return Response.json({answers: answered(body.questions)});
  };
  const first = await analyzeSentences(sentences, decide, {start: 0, count: 2});
  const next = await analyzeSentences(sentences, decide, {start: 2, count: 3});
  assert.deepEqual([...first.roots, ...next.roots], ['s0', 's3']);
  assert.deepEqual([...first.orphans, ...next.orphans], ['s3']);
  assert.deepEqual(next.edges.map(({source, target, primary}) => [source, target, primary]), [
    ['s1', 's2', true], ['s0', 's2', false], ['s3', 's4', true],
  ]);
  assert.equal(next.edges[0].label, '解释原因');
  assert.equal(requests.length, 4);
  assert.ok(requests[2].questions.every(q => q.name.startsWith('role_')));
  assert.ok(requests[3].questions.every(q => q.name.startsWith('pair_')));
  const pair = requests[3].questions.find(question => question.name === 'pair_1_2');
  assert.match(pair.instructions, /target S3 .*antecedent S2/);
  const excerpts = JSON.parse(requests[3].input[1].content);
  assert.equal(excerpts.find(entry => entry.id === 'S3').text, sentences[2].text);
  assert.ok(pair.choices.every(choice => choice.description.length > 0));
});

test('rejects missing, duplicated, invalid and refused answers without returning a partial graph', async () => {
  const ok = {name: 'role_0', type: 'choice', choice: 'anchor', confidence: .9};
  for (const [invalid, status] of [
    [[], 502], [[ok, ok], 502], [[{...ok, confidence: 12}], 502],
    [[{...ok, choice: 'made-up'}], 502], [[{...ok, type: 'refusal'}], 422],
  ]) {
    const decide = async () => Response.json({answers: invalid});
    await assert.rejects(analyzeSentences(sentences.slice(0, 1), decide), {name: 'DecisionsError', status});
  }
});

test('selects a distant parent independently of the label confidence and a higher-scoring distractor', async () => {
  const long = Array.from({length: 21}, (_, i) => ({id: 'x' + i, text: '普通的过渡文字。'}));
  long[5].text = '冗余向量量化可降低索引开销。';
  long[20].text = '冗余向量量化在此指对相同编码进行去重。';
  const decisions = [];
  const decide = async payload => {
    const {questions} = JSON.parse(payload);
    if (questions[0].name === 'role_20') {
      assert.ok(questions[0].choices.some(c => c.value === 's6'));
      return Response.json({answers: [{type: 'choice', name: 'role_20', choice: 's6', confidence: .91}]});
    }
    assert.ok(questions.some(question => question.name === 'pair_5_20'));
    return Response.json({answers: questions.map(({name}) => ({
      name, type: 'choice', choice: name === 'pair_5_20' ? 'definition' : name === 'pair_19_20' ? 'method' : 'none',
      confidence: name === 'pair_5_20' ? .35 : .94,
    })).reverse()});
  };
  const result = await analyzeSentences(long, decide, {start: 20, count: 1, decisions});
  assert.deepEqual(result.edges.map(e => [e.source, e.primary]), [['x5', true], ['x19', false]]);
  assert.equal(result.edges[0].typeUncertain, true);
  assert.equal(result.edges[0].parentConfidence, .91);
  assert.deepEqual(result.orphans, []);
  assert.equal(decisions.find(d => d.outcome === 'primary').confidence, .35);
});

test('does not force sentence parents for an opening, formula, signpost or multi-sentence passage', async () => {
  const roles = ['anchor', 'guide', 'reference', 'passage', 'dependent'];
  const decide = async body => Response.json({answers: JSON.parse(body).questions.map(({name}, i) => ({
    type: 'choice', name, choice: roles[i], confidence: i === 0 ? .2 : .94,
  }))});
  const result = await analyzeSentences(sentences, decide);
  assert.deepEqual(result.roots, sentences.map(s => s.id));
  assert.deepEqual(result.orphans, ['s4']);
  assert.deepEqual(result.notes, [
    {id: 's1', kind: 'guide'}, {id: 's2', kind: 'reference'},
    {id: 's3', kind: 'passage', sources: ['s0','s1','s2']}, {id: 's4', kind: 'missing'},
  ]);
});

test('negative or unclear label checks require review and cannot promote another sentence', async () => {
  for (const choice of ['none', 'unclear']) {
    const decide = async body => Response.json({answers: JSON.parse(body).questions.map(({name}) => ({
      type: 'choice', name, choice: name === 'role_2' ? 's2' : name === 'pair_1_2' ? choice : 'example', confidence: .99,
    }))});
    const result = await analyzeSentences(sentences, decide, {start: 2, count: 1});
    assert.deepEqual(result.edges, []);
    assert.deepEqual(result.orphans, ['s2']);
    assert.deepEqual(result.notes, [{id: 's2', kind: 'conflict'}]);
  }
});

test('rejects invented parents and aborts between selection and classification', async () => {
  const reply = choice => Response.json({answers:[{name:'role_1', type:'choice', confidence:1, choice}]});
  for (const invalid of ['s2','s3','passage','s01']) {
    await assert.rejects(analyzeSentences(sentences, async () => reply(invalid), {start:1, count:1}), {status:502});
  }
  const controller = new AbortController();
  let calls = 0;
  const decide = async () => {
    calls++;
    controller.abort();
    return reply('s1');
  };
  await assert.rejects(analyzeSentences(sentences, decide, {start:1, count:1, signal:controller.signal}), {name:'AbortError'});
  assert.equal(calls, 1);
});

test('reports safe local messages for account service failures without retrying', async t => {
  for (const [code, status] of [
    ['key_missing', 409], ['key_exhausted', 402], ['key_invalid', 422], ['key_blocked', 403],
    ['key_busy', 409], ['rate_limited', 429], ['login_required', 401], ['upstream_error', 502]
  ]) {
    const decide = t.mock.fn(async () => Response.json({code, error: 'private upstream payload'}, {status: 400}));
    await assert.rejects(analyzeSentences(sentences, decide), error => {
      assert.ok(error instanceof DecisionsError);
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      assert.doesNotMatch(error.message, /private upstream/);
      assert.match(error.message, /[\p{Script=Han}]/u);
      return true;
    });
    assert.equal(decide.mock.callCount(), 1);
  }
});

test('timeouts, transport errors and unknown proxy messages cannot expose details', async () => {
  for (const [decide, status] of [
    [async () => new Response('private upstream payload', {status: 504}), 504],
    [async () => Response.json({code: 'upstream_error'}, {status: 504}), 504],
    [async () => { throw new Error('private error'); }, 502],
    [async () => Response.json({code: 'private code', error: 'private message'}, {status: 500}), 502],
    [async () => new Response('private bad JSON'), 502]
  ]) {
    await assert.rejects(analyzeSentences(sentences, decide), error => {
      assert.equal(error.status, status);
      assert.equal(error.code, 'upstream_error');
      assert.doesNotMatch(error.message, /private/);
      return true;
    });
  }
});

test('an already cancelled analysis never reaches the account service', async t => {
  const decide = t.mock.fn();
  await assert.rejects(analyzeSentences(sentences, decide, { signal: AbortSignal.abort() }), {name: 'AbortError'});
  assert.equal(decide.mock.callCount(), 0);
});
