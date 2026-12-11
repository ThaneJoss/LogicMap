/** See README.md for sources, direction convention and the review policy. */
export const TAXONOMY_VERSION = 'logicmap-discourse-1';

export const RELATIONS = {
  background: { label: '补充背景', definition: 'B supplies context needed to understand A, such as a setting or prior state of knowledge.' },
  depends_on: { label: '沿用前提', definition: 'B relies on a specific concept, assumption or setup established in A, without drawing a conclusion from it.' },
  definition: { label: '界定概念', definition: 'B states the meaning, measurement or operational definition of a term used in A.' },
  elaboration: { label: '细化展开', definition: 'B adds a specific detail, part or property of A; use a more specific relation when applicable.' },
  example: { label: '举例说明', definition: 'B illustrates A with a particular instance, primarily to clarify its meaning.' },
  restatement: { label: '换言复述', definition: 'B expresses essentially the same proposition as A in different words.' },
  summary: { label: '归纳概括', definition: 'B condenses preceding material including A into a shorter overview.' },
  question: { label: '提出问题', definition: 'B identifies a specific gap, open question or challenge arising from A.' },
  response: { label: '回应问题', definition: 'B answers a question, proposes a solution or closes a specific gap raised by A.' },
  motivation: { label: '说明动机', definition: 'B explains why the goal or action in A is worth pursuing.' },
  purpose: { label: '说明目的', definition: 'B identifies the intended objective of the action in A.' },
  method: { label: '说明做法', definition: 'B specifies how the goal, experiment, measurement or approach in A is implemented.' },
  evidence: { label: '提供证据', definition: 'B gives data, observations, cited findings or premises that increase support for the claim in A.' },
  inference: { label: '据此推断', definition: 'B draws a new conclusion warranted by the evidence or premise in A. Evaluate the actual evidence, not the presence of a connective.' },
  causal_reason: { label: '解释原因', definition: 'B supplies a cause or mechanism for the event or finding in A.' },
  consequence: { label: '引出结果', definition: 'B reports what happened as a result of the intervention, experiment or cause described in A.' },
  interpretation: { label: '解读意义', definition: 'B explains the significance, assessment or implications of a specific observation in A.' },
  condition: { label: '给出条件', definition: 'B supplies an assumption, prerequisite or condition under which A can hold.' },
  limitation: { label: '限定范围', definition: 'B narrows A by specifying an exception, caveat, uncertainty or boundary of generalization.' },
  contrast: { label: '比较对照', definition: 'B explicitly compares similarities or differences with A along an identifiable dimension.' },
  concession: { label: '让步转折', definition: 'B accepts A but states a competing consideration or a result contrary to expectations raised by A.' },
  rebuttal: { label: '反驳质疑', definition: 'B gives a reason to reject, contradict or weaken the claim in A.' },
  alternative: { label: '提出替代', definition: 'B presents another possible choice, approach or explanation in place of A.' },
  parallel: { label: '并列补充', definition: 'A and B contribute distinct sibling items to a specific shared list, objective or argument.' },
  sequence: { label: '步骤承接', definition: 'B is a subsequent or preceding stage in an explicitly connected procedure or time sequence.' },
  gap: { label: '推理待核', definition: 'The author presents B as following from A, but the stated premise addresses a different property or leaves a material inferential step unsupported in context.' },
  other: { label: '其他明确联系', definition: 'A direct, specific discourse relation is identifiable, but none of the more specific labels covers it.' },
} as const;

export type RelationId = keyof typeof RELATIONS;
