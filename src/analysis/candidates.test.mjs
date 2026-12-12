import assert from 'node:assert/strict';
import test from 'node:test';
import { segmentMarkdown } from '../pdf/sentences.ts';
import { analyzeSentences } from './index.ts';

async function inspect(sentences, start, count = 1) {
  const requests = [];
  const result = await analyzeSentences(sentences, async body => {
    const {questions, input} = JSON.parse(body);
    const excerpts = JSON.parse(input[1].content);
    const names = new Set(questions.map(q => q.name));
    assert.equal(names.size, questions.length);
    assert.ok(questions.length <= 144);
    const ids = new Set(excerpts.map(e => e.id));
    assert.equal(ids.size, excerpts.length);
    for (const question of questions) {
      for (const index of question.name.split('_').slice(1)) assert.ok(ids.has('S' + (+index + 1)));
    }
    requests.push({names, excerpts});
    return Response.json({answers: questions.map(q => ({
      type: 'choice', name: q.name, confidence: 1, choice: q.name.startsWith('pair_') ? 'none' : 'dependent',
    }))});
  }, {start, count});
  assert.equal(result.edges.length, 0, 'layout only selects candidates, it cannot force an edge');
  return requests;
}

const detail = 'Red. Blue. Green. Yellow. Black. White.';
test('asks about the lead-in and preceding sibling even across pages and batches, then closes the list', async () => {
  const {sentences} = segmentMarkdown([
    '# Planning', 'We ran a trial. Three changes:', '1. Storage grew. ' + detail + ' ' + detail,
    '<!-- PAGE_BREAK -->', '2. Delays fell. ' + detail, '3. Coverage rose.',
    'The study concluded. ' + detail, '1. Follow-up interviews began.',
  ].join('\n\n'));
  const [a, b, c, d] = sentences.flatMap((s, i) => s.block === 'item' ? [i] : []);
  assert.ok(b - a > 12);
  for (const [i, previous] of [[b, a], [c, b]]) {
    const [{names, excerpts}] = await inspect(sentences, i);
    assert.ok(names.has('pair_1_' + i));
    assert.ok(names.has('pair_' + previous + '_' + i));
    assert.equal(excerpts.find(e => e.id === 'S' + (i + 1)).block, 'item');
  }
  const [{names}] = await inspect(sentences, d);
  assert.ok(!names.has('pair_1_' + d) && !names.has('pair_' + c + '_' + d));
});

test('preserves paragraph topics and prior paragraph references without requiring shared words', async () => {
  const {sentences} = segmentMarkdown([
    '# A', 'Context.', 'A glacier retreated. ' + detail + ' ' + detail + ' It melted.',
    'This explains the flood.', '# B', 'An unrelated topic.', 'This requires another study.',
  ].join('\n\n'));
  const after = sentences.findIndex(s => s.text === 'This explains the flood.');
  const [{names}] = await inspect(sentences, after - 1, 2);
  assert.ok(names.has('pair_1_' + (after - 1)));
  assert.ok(names.has('pair_1_' + after));
  const [{names: other}] = await inspect(sentences, after + 2);
  assert.ok(!other.has('pair_1_' + (after + 2)));
});

test('finds a named component of a distant enumeration across sections despite higher lexical matches', async () => {
  const {sentences} = segmentMarkdown([
    '# Architecture', 'We built a prototype.', 'It contains two units: a thermal regulator and a fuel pump.',
    '# Validation', ...Array(6).fill('The pressure regulator reduces excess pressure.'),
    detail, 'The fuel pump reduces excess pressure.',
  ].join('\n\n'));
  const t = sentences.length - 1;
  const [{names}] = await inspect(sentences, t);
  assert.ok(names.has('pair_1_' + t));
  assert.ok(names.has('pair_7_' + t), 'ordinary lexical candidates are preserved');
});

test('recovers explicit Chinese two-way references inside the section', async () => {
  for (const joiner of ['和', '或']) {
    const {sentences} = segmentMarkdown(['## 实验', '背景。', '我们选取两组样本：甲组' + joiner + '乙组。',
      '天色晴朗。湿度上升。气压稳定。温度适宜。记录日期。', '后者表现更好。'].join('\n\n'));
    const t = sentences.length - 1;
    const [{names}] = await inspect(sentences, t);
    assert.ok(names.has('pair_1_' + t));
  }
});

test('shows one contiguous batch on either side without adding questions for context alone', async () => {
  const sentences = Array.from({length: 72}, (_, i) => ({id: 's' + i, text: 'Unique' + i + '.'}));
  const [{names, excerpts}] = await inspect(sentences, 24, 12);
  for (let i = 12; i < 48; i++) assert.equal(excerpts.find(e => e.id === 'S' + (i + 1))?.text, sentences[i].text);
  assert.ok(!names.has('role_23') && !names.has('role_36'));
  assert.ok(!excerpts.some(e => e.id === 'S60'));
  const order = excerpts.map(e => +e.id.slice(1));
  assert.deepEqual(order, order.toSorted((a, b) => a - b));
});

test('bounds questions and preserves reading order on repeated terms and long lists', async () => {
  const sentences = Array.from({length: 96}, (_, i) => ({
    id: 's' + i, text: 'This result concerns apples and oranges.', section: i < 20 ? 'Intro' : 'A',
    block: i < 20 ? 'paragraph' : i % 5 === 0 ? 'item' : undefined,
  }));
  const requests = await inspect(sentences, 0, 96);
  assert.equal(requests.length, 8);
  for (const {names} of requests) {
    for (const name of names) if (name.startsWith('pair_')) {
      const [, source, target] = name.split('_');
      assert.ok(+source < +target);
    }
  }
});

test('the same confidence gates and nearest tie-break apply to structural and ordinary candidates', async () => {
  const {sentences} = segmentMarkdown([
    'Survey design. Our findings:', '1. The poll closed. ' + detail, '2. Response rates grew.',
  ].join('\n\n'));
  const target = sentences.length - 1;
  const responses = new Map([[1, .55]]);
  const decide = async body => {
    const answers = JSON.parse(body).questions.map(({name}) => {
      const score = responses.get(Number(name.split('_')[1]));
      const choice = name.startsWith('role_') ? 'anchor' : score === undefined ? 'none' : 'elaboration';
      return {name, type: 'choice', choice, confidence: score ?? 1};
    });
    return Response.json({answers: answers.reverse()});
  };
  const run = async () => (await analyzeSentences(sentences, decide, {start: target, count: 1})).edges
    .map(e => [e.source, e.primary]);
  assert.deepEqual(await run(), [['s2', true]]);
  responses.set(target - 1, .75);
  assert.deepEqual(await run(), [['s' + target, true]]);
  responses.set(1, .75);
  assert.deepEqual(await run(), [['s' + target, true], ['s2', false]]);
});
