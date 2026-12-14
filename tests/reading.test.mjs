import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import pdf2md from '@opendocsg/pdf2md'
import { segmentMarkdown } from '../src/pdf/sentences.ts'
import { annotateExample } from '../src/ui/example.ts'
import { edgePath, layoutGraph } from '../src/ui/graph-layout.ts'
import { groupParagraphs } from '../src/ui/paragraphs.ts'
import { createReading, edgeLabel, rootLabel } from '../src/ui/reading.ts'

const sample = await readFile(new URL('../src/ui/example.pdf', import.meta.url))
const { sentences } = segmentMarkdown(await pdf2md(new Uint8Array(sample).buffer))
const graph = annotateExample(sentences)
const read = (lines = sentences, data = graph, count = lines.length) =>
  createReading(lines, data, count, () => {}, () => {}, new Set())

test('the demo preserves both results behind the conclusion, plus the uncertain dataset branch', () => {
  const reading = read()
  const { points, paths, sources } = layoutGraph(reading, null)
  assert.deepEqual([...points.keys()], ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'])
  assert.equal(paths.size, 7)
  assert.notEqual(points.get('s4').x, points.get('s5').x)
  assert.deepEqual(sources.get('s6').map(e => [e.source, e.primary, edgeLabel(e)]), [
    ['s4', true, '据此推断'], ['s5', false, '据此推断']
  ])
  assert.equal(rootLabel(reading, 's7'), '承接对象待核')
  assert.equal(sources.get('s8')[0].source, 's7')
  for (const [edge, { from, to, track }] of paths) {
    assert.equal(from, points.get(edge.source))
    assert.equal(to, points.get(edge.target))
    assert.ok(from.y < to.y)
    assert.doesNotMatch(edgePath(from, to, track), /undefined|NaN/)
  }
})

test('focus shows the direct incoming and outgoing links only, including a crosslink by itself', () => {
  const reading = read()
  const focus = layoutGraph(reading, 's5')
  assert.deepEqual([...focus.points.keys()], ['s3', 's5', 's6'])
  assert.deepEqual([...focus.paths.keys()].map(e => [e.source, e.target]), [['s3', 's5'], ['s5', 's6']])
  assert.equal(focus.sources.has('s3'), false)
  assert.deepEqual(focus.sources.get('s6').map(edge => edge.source), ['s5'])
  assert.equal(reading.incoming.get('s6').length, 2)
  assert.deepEqual([...layoutGraph(reading, 's6').points.keys()], ['s4', 's5', 's6'])
})

test('paragraphs follow the source, not primary-tree order, page boundaries or batch progress', () => {
  assert.deepEqual(groupParagraphs(sentences).map(group => [group[0].section, group.map(s => s.id)]), [
    ['Abstract', ['s1', 's2', 's3']], ['Findings', ['s4', 's5', 's6']], ['Dataset', ['s7', 's8']]
  ])
  const partial = read(sentences, graph, 4)
  assert.equal(layoutGraph(partial, null).paths.size, 3)
  assert.equal(rootLabel(partial, 's5'), '待分析')
  assert.equal(groupParagraphs(partial.sentences)[1].length, 3)
  assert.deepEqual(groupParagraphs([
    { page: 1, section: 'Methods', block: 'paragraph' }, { page: 2, section: 'Methods' },
    { page: 2, section: 'Methods', block: 'item' }, { page: 2, section: 'Results' }
  ]).map(group => group.length), [2, 1, 1])
})

test('a passage is not a set of inferred edges, and uncertainty survives an overlapping link', () => {
  const reading = read(sentences, {
    roots: ['s1', 's2', 's3'], orphans: [], notes: [{ id: 's3', kind: 'passage', sources: ['s1', 's2'] }],
    edges: [
      { ...graph.edges[0], source: 's1', target: 's4', typeUncertain: true },
      { ...graph.edges[1], source: 's2', target: 's5' }
    ]
  }, 5)
  const { paths } = layoutGraph(reading, null)
  assert.equal(paths.size, 2)
  assert.equal(new Set([...paths.values()].map(path => path.track)).size, 2)
  assert.equal(rootLabel(reading, 's3'), '承接段落')
  assert.equal(reading.incoming.has('s3'), false)
  assert.match(edgeLabel(reading.incoming.get('s4')[0]), /类型待核/)
})

test('a 3000-sentence chain is laid out iteratively and can be read at either end', () => {
  const lines = Array.from({ length: 3000 }, (_, i) => ({ id: 's' + (i + 1), page: 1, text: 'Text.' }))
  const edges = lines.slice(1).map((line, i) => ({ ...graph.edges[0], source: lines[i].id, target: line.id }))
  const reading = read(lines, { roots: ['s1'], edges, orphans: [], notes: [] })
  const { paths, points } = layoutGraph(reading, null)
  assert.equal(points.size, 3000)
  assert.equal(paths.size, 2999)
  assert.deepEqual([...layoutGraph(reading, 's3000').points.keys()], ['s2999', 's3000'])
  assert.deepEqual([...layoutGraph(reading, 's1').points.keys()], ['s1', 's2'])
})
