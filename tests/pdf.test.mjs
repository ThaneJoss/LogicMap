import assert from 'node:assert/strict'
import test from 'node:test'
import { mapPageRuns, segmentMarkdown } from '../src/pdf/sentences.ts'

test('keeps sentence IDs and section for prose across a page break', () => {
  const source = '# Methods\n\nSee Fig. 2 for the first result. We compare two\n\n<!-- PAGE_BREAK -->\nretrieval models. A follow-up test is pending.'
  const { sentences, fragments } = segmentMarkdown(source)
  assert.deepEqual(sentences.map(({ text, page, section }) => [text, page, section]), [
    ['See Fig. 2 for the first result.', 1, 'Methods'],
    ['We compare two retrieval models.', 1, 'Methods'],
    ['A follow-up test is pending.', 2, 'Methods'],
  ])
  assert.deepEqual(fragments.get(2)[0], { id: 's2', text: 'retrieval models.' })
})

test('joins a hyphenated word across pages without assigning the next glyph to the first page', () => {
  const { sentences, fragments } = segmentMarkdown('The experi-\n<!-- PAGE_BREAK -->\nment worked.')
  assert.equal(sentences[0].text, 'The experiment worked.')
  assert.deepEqual(fragments.get(1), [{ id: 's1', text: 'The experi' }])
  assert.deepEqual(fragments.get(2), [{ id: 's1', text: 'ment worked.' }])
})

test('preserves Chinese sentence boundaries and page fragments across scripts', () => {
  const { sentences, fragments } = segmentMarkdown('**方法**\n\n我们提出\n<!-- PAGE_BREAK -->\n一个模型。结果如何？准确率提高。')
  assert.deepEqual(sentences.map(s => s.text), ['我们提出一个模型。', '结果如何？', '准确率提高。'])
  assert.deepEqual(fragments.get(2)[0], { id: 's1', text: '一个模型。' })
})

test('matches split lines, ligatures, terminal punctuation and repeated text to original PDF runs', () => {
  const runs = ['We ﬁnd new re-', 'sults. A repeat. A repeat.']
  const fragments = [
    { id: 's1', text: 'We find new results.' },
    { id: 's2', text: 'A repeat.' },
    { id: 's3', text: 'A repeat.' },
  ]
  const ranges = mapPageRuns(runs, fragments)
  assert.equal(ranges.get(0)[0].id, 's1')
  assert.deepEqual(ranges.get(1).map(r => [r.id, runs[1].slice(r.start, r.end)]), [
    ['s1', 'sults.'], ['s2', 'A repeat.'], ['s3', 'A repeat.'],
  ])
})

test('preserves layout order and does not attach unmatched sentences to unrelated spans', () => {
  const runs = ['Right column result.', 'First column result.']
  const fragments = [{ id: 's1', text: 'First column result.' }, { id: 's2', text: 'Right column result.' },
    { id: 's3', text: 'Unrelated material.' }]
  const ranges = mapPageRuns(runs, fragments)
  assert.deepEqual([...ranges.keys()], [1, 0])
  assert.equal(ranges.get(0)[0].id, 's2')
  assert.equal(ranges.get(1)[0].id, 's1')
})
