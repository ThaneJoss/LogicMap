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
    for (const q of questions) {
      assert.match(q.name, /^role_\d+$/);
      assert.ok(q.choices.length >= 2 && q.choices.length <= 64);
      for (const option of q.choices) {
        if (/^s\d+$/.test(option.value)) names.add('pair_' + (+option.value.slice(1) - 1) + '_' + q.name.split('_')[1]);
      }
    }
    assert.equal(new Set(questions.map(q => q.name)).size, questions.length);
    assert.ok(questions.length <= 144);
    const ids = new Set(excerpts.map(e => e.id));
    assert.equal(ids.size, excerpts.length);
    for (const question of questions) {
      for (const index of question.name.split('_').slice(1)) assert.ok(ids.has('S' + (+index + 1)));
    }
    requests.push({names, excerpts});
    return Response.json({answers: questions.map(q => ({
      type: 'choice', name: q.name, confidence: 1, choice: 'anchor',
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

test('reference cues include sources across intervening explanations in the first round', async () => {
  const sentences = Array.from({length: 36}, (_, i) => ({id: 'x'+i, text: 'Unique'+i+'.'}));
  sentences[19].text = 'Five collections were tested: A, B, C, D and E.';
  sentences[24].text = 'The first three datasets improved.';
  sentences[30].text = 'Then, feature extraction resumes.';
  sentences[32].text = 'We stack the layers described above.';
  const [{names}] = await inspect(sentences,24,9);
  for (const i of [24,30,32]) assert.ok(names.has('pair_19_' + i));
});

test('expands only unresolved selections once and labels a recovered parent across a batch boundary', async () => {
  const text = Array.from({length: 70}, (_, i) => ({id:'x'+i, text:'Topic'+i+'.', block:'paragraph'}));
  const decisions = [], calls = [];
  const decide = async body => {
    const {questions, input} = JSON.parse(body);
    const excerpts = JSON.parse(input[1].content);
    calls.push(questions);
    const answers = questions.map(({name,choices}) => {
      if (name.startsWith('pair_')) return {name, type:'choice', choice:name === 'pair_30_50' ? 'method' : 'none', confidence:.9};
      const available = choices.map(c => c.value);
      assert.ok(available.length <= 64);
      if (name === 'role_50') assert.equal(available.includes('s31'), calls.length === 2);
      if (calls.length === 2) assert.ok(excerpts.some(e => e.id === 'S31'));
      if (name === 'role_52') return {name,type:'choice',choice:'s52',confidence:.32};
      return {name, type:'choice', choice:name === 'role_51' ? 'anchor' : calls.length === 1 ? 'dependent' : 's31', confidence:.88};
    });
    return Response.json({answers});
  };
  const result = await analyzeSentences(text, decide, {start:50,count:3,decisions});
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1].map(q => q.name), ['role_50','role_52']);
  assert.deepEqual(result.edges.map(e=>[e.source,e.target]), [['x30','x50']]);
  assert.deepEqual(result.orphans, ['x52']);
  assert.equal(result.notes[0].kind, 'weak');
  const select = decisions.filter(d=>d.target===51 && d.phase!=='label');
  assert.deepEqual(select.map(d=>[d.phase,d.candidates.includes(31),d.outcome]), [['select',false,'expanded'],['expand',true,'has_parent']]);
});

test('bounds all three paid requests even when every target selects a new candidate', async () => {
  const text = Array.from({length:120},(_,i)=>({id:'x'+i,text:'Baseline '+i+' apples '+i%4+'.',block:'paragraph'}));
  let n = 0;
  const decide = async body => {
    const {questions} = JSON.parse(body);
    n++;
    assert.ok(questions.length <= 144);
    assert.equal(new Set(questions.map(q=>q.name)).size,questions.length);
    return Response.json({answers:questions.map(q=>{
      assert.ok(q.choices.length<=64);
      const choice = n===1 ? 'dependent' : n===2 ? 's'+(+q.name.split('_')[1]-16) : 'method';
      return {name:q.name,type:'choice',choice,confidence:.99};
    })});
  };
  const result = await analyzeSentences(text,decide,{start:84,count:12});
  assert.equal(n, 3);
  assert.equal(result.edges.filter(e=>e.primary).length,12);
});

test('a low-confidence selection cannot be forced by structural hints when no new context exists', async () => {
  const {sentences} = segmentMarkdown('We tested two methods:\n\n1. The first worked.');
  const decide = async () => Response.json({answers:[{name:'role_1',type:'choice',choice:'s1',confidence:.54}]});
  const result=await analyzeSentences(sentences,decide,{start:1,count:1});
  assert.deepEqual(result.orphans, ['s2']);
  assert.deepEqual(result.edges, []);
});
