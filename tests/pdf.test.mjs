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

test('marks only paragraph and item starts, including an isolated number and wrapped list lines', () => {
  const md = [
    '## Findings', 'We ran a trial. The results were:',
    '1. Costs fell. This held across\nsites.\n2. Time fell. Accuracy held.',
    '3)', 'Recall improved.', 'We repeated the trial. See Fig. 2.',
  ].join('\n\n')
  const { sentences, fragments } = segmentMarkdown(md)
  assert.deepEqual(sentences.map(s => [s.text, s.block]), [
    ['We ran a trial.', 'paragraph'], ['The results were:', undefined],
    ['Costs fell.', 'item'], ['This held across sites.', undefined],
    ['Time fell.', 'item'], ['Accuracy held.', undefined], ['Recall improved.', 'item'],
    ['We repeated the trial.', 'paragraph'], ['See Fig. 2.', undefined],
  ])
  assert.ok(sentences.every(s => s.block || !Object.hasOwn(s, 'block')))
  assert.deepEqual(fragments.get(1).map(f => f.text), sentences.map(s => s.text))
})

test('recognizes bullets and Chinese enumeration without changing continuation pages', () => {
  const md = [
    '## 步骤', '一、采集数据。过滤重复样本。\n（二）训练模型。\n3、评估。',
    '• The first task uses two', '<!-- PAGE_BREAK -->', 'independent inputs. It works.',
    '- Derive a score.\n* Test it.\n+ Publish it.',
  ].join('\n\n')
  const { sentences, fragments } = segmentMarkdown(md)
  assert.deepEqual(sentences.map(s => [s.text, s.page, s.block]), [
    ['采集数据。', 1, 'item'], ['过滤重复样本。', 1, undefined], ['训练模型。', 1, 'item'],
    ['评估。', 1, 'item'], ['The first task uses two independent inputs.', 1, 'item'],
    ['It works.', 2, undefined], ['Derive a score.', 2, 'item'],
    ['Test it.', 2, 'item'], ['Publish it.', 2, 'item'],
  ])
  assert.deepEqual(fragments.get(1).at(-1), { id: 's5', text: 'The first task uses two' })
  assert.deepEqual(fragments.get(2)[0], { id: 's5', text: 'independent inputs.' })
})

test('does not interpret measurements, years or equation numbers as list markers', () => {
  const md = [
    '2.5% were excluded.', '- 0.3 was the lower bound.', '+ 0.5 was the upper bound.',
    'We analyzed data from 2025.', 'L = a + b', '(1)', 'where a is fixed.',
    'F = Sum(x)', '#### (2)', 'This is the output.',
  ].join('\n\n')
  const { sentences } = segmentMarkdown(md)
  assert.ok(sentences.every(s => s.block === 'paragraph'))
  assert.deepEqual(sentences.map(s => s.text), [
    '2.5% were excluded.', '- 0.3 was the lower bound.', '+ 0.5 was the upper bound.',
    'We analyzed data from 2025.', 'where a is fixed.', 'This is the output.',
  ])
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

test('keeps both column fragments across a footnote and spurious diagram headings', () => {
  const md = [
    '## Method', 'We combine the outputs of two separate', '*Corresponding author. Copyright © 2026.',
    '### Encoder', 'Input', '### Projection', 'Output', 'Figure 1: Architecture. Arrows show data flow.',
    'branches. Figure 1 shows the model.',
  ].join('\n\n')
  const { sentences, fragments } = segmentMarkdown(md)
  assert.deepEqual(sentences.map(s => [s.text, s.section]), [
    ['We combine the outputs of two separate branches.', 'Method'],
    ['Figure 1 shows the model.', 'Method'],
  ])
  assert.deepEqual(fragments.get(1).slice(0, 2), [
    { id: 's1', text: 'We combine the outputs of two separate' }, { id: 's1', text: 'branches.' },
  ])
})

test('ignores chart scales and the running conference title without losing the original pages', () => {
  const source = [
    'We estimate the con-', 'Annual Conference on Learning (ACL-25)', '<!-- PAGE_BREAK -->',
    '0.00 50 100 150', '0.25', '0.50', '0.75', 'Model A', 'Model B', 'Fig. 4. Calibration curves.',
    'text. We train on', '<!-- PAGE_BREAK -->', 'ImageNet. It works.',
  ].join('\n\n')
  const { sentences, fragments } = segmentMarkdown(source)
  assert.deepEqual(sentences.map(s => [s.text, s.page]), [
    ['We estimate the context.', 1], ['We train on ImageNet.', 2], ['It works.', 3],
  ])
  assert.deepEqual(fragments.get(2), [{ id: 's1', text: 'text.' }, { id: 's2', text: 'We train on' }])
})

test('separates first-page metadata and list markers, skips back matter, resumes at an appendix', () => {
  const md = [
    '# An experiment', '(^1) Institute of Science, Example University Abstract We present a test.',
    '## Results', 'Three observations:', '1. Results improved.', '2.', 'Performance held.', '3) Recall rose by 2.5%.',
    '## Acknowledgments', 'We thank the reviewers.', '## References', 'A. Reader. 2024. A book.',
    '<!-- PAGE_BREAK -->', 'B. Author. 2022.', '## Appendix A', 'Results are reproducible.',
  ].join('\n\n')
  assert.deepEqual(segmentMarkdown(md).sentences.map(s => [s.text, s.section]), [
    ['We present a test.', 'Abstract'], ['Three observations:', 'Results'], ['Results improved.', 'Results'],
    ['Performance held.', 'Results'], ['Recall rose by 2.5%.', 'Results'], ['Results are reproducible.', 'Appendix A'],
  ])
})

test('keeps prose beside formulas, numeric results and table mentions without creating mathematical sections', () => {
  const md = [
    '## Evaluation', 'Define the input as x ∈ R. We compute the loss:',
    'L(x) = 1 −', '2 ∑i x + y', '#### , (1)', 'where x is the weight.',
    'F = Sum(x) (2) This reduces error.', 'Name A B C baseline 1.0 2.0 3.0 proposed 4.0 5.0 6.0',
    'Table 1: Measured outcomes.', 'Table 1 shows gains of 1.1%, 2.2%, 3.3%, and 4.4%.',
    'We cite Lee et al. The claim holds.',
  ].join('\n\n')
  const { sentences } = segmentMarkdown(md)
  assert.deepEqual(sentences.map(s => s.text), [
    'Define the input as x ∈ R.', 'We compute the loss:', 'where x is the weight.',
    'This reduces error.', 'Table 1 shows gains of 1.1%, 2.2%, 3.3%, and 4.4%.',
    'We cite Lee et al.', 'The claim holds.',
  ])
  assert.ok(sentences.every(s => s.section === 'Evaluation'))
})

test('keeps Chinese figure references and short prose, removes list markers and bibliography', () => {
  const md = [
    '## 方法', '我们根据', '<!-- PAGE_BREAK -->', '图1：模型示意图', '实验结果进行推断。图1展示了流程。',
    '## 结果', '一、结果稳定。', '有效。', '## 参考文献', '张三，李四。研究方法。2023。',
  ].join('\n\n')
  assert.deepEqual(segmentMarkdown(md).sentences.map(s => s.text), [
    '我们根据实验结果进行推断。', '图1展示了流程。', '结果稳定。', '有效。',
  ])
})

test('does not truncate a paper at incidental front or back matter terms', () => {
  const { sentences } = segmentMarkdown([
    '## Acknowledgements', 'Anonymous funding.', '## Introduction', 'We report two studies.',
    '## Abstract Reasoning', 'The university abstract submission system failed.',
    'Corresponding authors differ systematically from first authors.', '## Results', 'Rates differed.',
  ].join('\n\n'))
  assert.deepEqual(sentences.map(s => s.text), [
    'We report two studies.', 'The university abstract submission system failed.',
    'Corresponding authors differ systematically from first authors.', 'Rates differed.',
  ])
  assert.equal(sentences[1].section, 'Abstract Reasoning')
})

test('protects short body text and headings before a diagram', () => {
  const { sentences } = segmentMarkdown([
    '## 方法', '我们比较了两组', '低剂量', '高剂量', '图1：试验', '并记录结果。',
    '## Evaluation', 'Input', 'Model', 'Output', 'Figure 2: Pipeline.', 'We tested on',
    'Input', 'Model', 'Output', 'Figure 3: Parameters.', 'ImageNet.',
  ].join('\n\n'))
  assert.deepEqual(sentences.map(s => [s.text, s.section]), [
    ['我们比较了两组并记录结果。', '方法'], ['We tested on ImageNet.', 'Evaluation'],
  ])
})

test('does not discard numeric findings, inline expressions, or non-margin numbers', () => {
  const { sentences } = segmentMarkdown([
    'N = 60 participants. The model can', 'generalize.',
    'N = 100 (20) patients were excluded. Others remained.',
    'The number of participants was', '12345', 'of whom 4970 were women.',
  ].join('\n\n'))
  assert.deepEqual(sentences.map(s => s.text), [
    'N = 60 participants.', 'The model can generalize.', 'N = 100 (20) patients were excluded.',
    'Others remained.', 'The number of participants was 12345 of whom 4970 were women.',
  ])
})

test('keeps real headings through a long chart and skips fragmented and numbered equations', () => {
  const md = [
    '## Approach', 'Our network combines',
    '### split', '### reshape', '### linear', 'Figure 1: Architecture.',
    'two branches. Each emits features:', '{a, b} = Model(x)', 'Fi ∈ R', 'H 2 (i+1)', '× W 2 (i+1)', '×C (1)',
    'C denotes the number of outputs.', 'The results show', '<!-- PAGE_BREAK -->',
    'Time 0.00 None 2 4 6 8 10 12 14', ...Array.from({ length: 50 }, (_, i) => (i / 50).toFixed(2)),
    'Model A', 'Model B', 'Figure 2: Results.', 'consistent gains.',
    'Acc. Avg. Method A 0.54 0.62 0.85 Method B 0.62 0.65 0.87', 'Table 1: Results.',
    '## References', 'A. Researcher. A study. 2026.',
  ].join('\n\n')
  const { sentences, fragments } = segmentMarkdown(md)
  assert.deepEqual(sentences.map(s => s.text), [
    'Our network combines two branches.', 'Each emits features:', 'C denotes the number of outputs.',
    'The results show consistent gains.',
  ])
  assert.ok(sentences.every(s => s.section === 'Approach'))
  assert.deepEqual(fragments.get(2), [{ id: 's4', text: 'consistent gains.' }])
})

test('preserves wrapped numbers and references while recognizing emphasized list markers', () => {
  const { sentences } = segmentMarkdown([
    'The sample size was\n32. We then repeated the trial.',
    'See Equation\n(2) for details.', 'As shown in Fig.\n2. The effect is evident.',
    'Examples:\n**1.** First test.\n**2.** Second test.',
    'We noted the following:\n1. Large changes\n2. Small changes',
  ].join('\n\n'))
  assert.deepEqual(sentences.map(s => [s.text, s.block]), [
    ['The sample size was 32.', 'paragraph'], ['We then repeated the trial.', undefined],
    ['See Equation (2) for details.', 'paragraph'], ['As shown in Fig. 2.', 'paragraph'],
    ['The effect is evident.', undefined], ['Examples:', 'paragraph'],
    ['First test.', 'item'], ['Second test.', 'item'], ['We noted the following:', 'paragraph'],
    ['Large changes', 'item'], ['Small changes', 'item'],
  ])
})

test('preserves measurements before a column or page break while dropping display equations', () => {
  const { sentences, fragments } = segmentMarkdown([
    'N = 60 patients', 'were enrolled.', 'F = Sum(x)', 'Fi ∈ R',
    't = 2.5 seconds', '<!-- PAGE_BREAK -->', 'was sufficient.',
  ].join('\n\n'))
  assert.deepEqual(sentences.map(s => s.text), ['N = 60 patients were enrolled.', 't = 2.5 seconds was sufficient.'])
  assert.deepEqual(fragments.get(2), [{ id: 's2', text: 'was sufficient.' }])
})

test('keeps short prose before a caption with and without diagram labels', () => {
  for (const labels of [[], ['Input', 'Output']]) {
    const { sentences } = segmentMarkdown([
      '## Results', 'Accuracy increased', 'across both datasets', ...labels,
      'Figure 1: Results.', 'We replicate the result.',
    ].join('\n\n'))
    assert.deepEqual(sentences.map(s => [s.text, s.section]), [
      ['Accuracy increased across both datasets', 'Results'], ['We replicate the result.', 'Results'],
    ])
  }
})

test('keeps clauses joined across semicolons and preserves both page anchors', () => {
  for (const [left, right, whole] of [
    ['The baseline improved accuracy;', 'however, it doubled runtime.', 'The baseline improved accuracy; however, it doubled runtime.'],
    ['准确率提高；', '耗时增加。', '准确率提高；耗时增加。'],
  ]) {
    const { sentences, fragments } = segmentMarkdown(left + '\n\n<!-- PAGE_BREAK -->\n' + right)
    assert.deepEqual(sentences.map(s => s.text), [whole])
    assert.deepEqual(fragments.get(1), [{ id: 's1', text: left }])
    assert.deepEqual(fragments.get(2), [{ id: 's1', text: right }])
    assert.deepEqual(segmentMarkdown(left + '\n\n' + right).sentences.map(s => s.text), [whole])
  }
})

test('keeps ordinary appendix references in their section and resumes at a standalone appendix heading', () => {
  const { sentences, fragments } = segmentMarkdown([
    '## Results', 'We found support in', '<!-- PAGE_BREAK -->', 'Appendix A for the hypothesis',
    'that all groups benefit.', 'See the results in', 'Appendix A', 'for details.',
    '附录中给出', '计算过程。', 'References', 'A. Author.',
    'Appendix A', 'More evidence.', '## Appendix B Data', 'Details follow.',
  ].join('\n\n'))
  assert.deepEqual(sentences.map(s => [s.text, s.section]), [
    ['We found support in Appendix A for the hypothesis that all groups benefit.', 'Results'],
    ['See the results in Appendix A for details.', 'Results'],
    ['附录中给出计算过程。', 'Results'], ['More evidence.', 'Appendix A'], ['Details follow.', 'Appendix B Data'],
  ])
  assert.deepEqual(fragments.get(2)[0], { id: 's1', text: 'Appendix A for the hypothesis' })
})

test('removes runs of mixed-case diagram labels before joining the surrounding prose', () => {
  const { sentences, fragments } = segmentMarkdown([
    '## Method', 'The model can', 'Training', 'A', 'ug-ment', 'Testing',
    'Raw Signal Estimated Signal Reference Signal', 'Figure 1: Stages.', 'recover the signal.',
    'Most errors came from the', '<!-- PAGE_BREAK -->',
    'Noise Model', 'Adapter #1', '#### RNN', 'Decoder Encoder', 'Linear projection',
    'Channel connection', 'Fig. 2. Architecture.', 'last layer.',
  ].join('\n\n'))
  assert.deepEqual(sentences.map(s => [s.text, s.section]), [
    ['The model can recover the signal.', 'Method'], ['Most errors came from the last layer.', 'Method'],
  ])
  assert.deepEqual(fragments.get(2), [{ id: 's2', text: 'last layer.' }])
})

test('keeps short claims, lead-ins, list items and weak evidence near captions', () => {
  const { sentences } = segmentMarkdown([
    '## Results', 'It works.', '有效。', 'Our main contributions are:', '1. Faster.', '2. Smaller.',
    'The formulas are as follows:', 'N = 60 patients', 'were enrolled.',
    'Accuracy increased', 'across both datasets', 'Input', 'Hidden Layer', 'Output',
    'Linear projection', 'Element-wise product', 'Figure 1: Layers.', 'We checked it.',
    'Error declined', 'after training', 'Figure 2: Results.', '再测。', '无效。',
  ].join('\n\n'))
  assert.deepEqual(sentences.map(s => s.text), [
    'It works.', '有效。', 'Our main contributions are:', 'Faster.', 'Smaller.',
    'The formulas are as follows:', 'N = 60 patients were enrolled.', 'Accuracy increased across both datasets',
    'We checked it.', 'Error declined after training', '再测。', '无效。',
  ])
  assert.ok(sentences.every(s => s.section === 'Results'))
})

test('filters diagram operations and split tokens only when adjacent to a caption', () => {
  const diagram = ['Network Architecture', 'Encoder Block #2', 'Fast Projection',
    'conv conv', 'reshape X', 'conv', 'Output', 'Matrix multiplication', 'Linear projection']
  const withCaption = segmentMarkdown([...diagram, 'Figure 4: Operations.', 'We evaluated it.'].join('\n\n'))
  assert.deepEqual(withCaption.sentences.map(s => s.text), ['We evaluated it.'])
  const withoutCaption = segmentMarkdown(diagram.join('\n\n'))
  assert.equal(withoutCaption.sentences.map(s => s.text).join(' '), diagram.join(' '))
})

test('never starts a mixed diagram at a lone heading or a numbered item', () => {
  const { sentences } = segmentMarkdown([
    '## Findings', 'Accuracy increased', 'Input', 'Layer', 'Output', 'Figure 1: Model.',
    'on both datasets.', '1. Sample sizes 12 13 14 15', 'Table 1: Metrics.', 'were tested.',
  ].join('\n\n'))
  assert.deepEqual(sentences.map(s => [s.text, s.section, s.block]), [
    ['Accuracy increased on both datasets.', 'Findings', 'paragraph'],
    ['Sample sizes 12 13 14 15 were tested.', 'Findings', 'item'],
  ])
})
