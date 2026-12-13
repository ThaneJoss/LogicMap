import { BATCH_SIZE } from '../archive/shared.ts';
import type { AnalysisSentence } from './index.ts';

const STOPWORDS = new Set('a an and are as at be been by can does for from has how in into is it of on or our paper results study than that the their these this to using we was were which with'.split(' '));

function words(text: string) {
  return text.normalize('NFKC').toLowerCase().match(/\p{Script=Han}+|[\p{Script=Latin}\p{N}]+/gu) ?? [];
}

function sentenceTerms(text: string): Set<string> {
  const terms = new Set<string>();
  for (const token of words(text)) {
    if (/\p{Script=Han}/u.test(token)) {
      const characters = Array.from(token);
      for (let i = 1; i < characters.length; i++) terms.add(characters[i - 1] + characters[i]);
    } else if (token.length > 1 && !STOPWORDS.has(token)) {
      terms.add(token);
    }
  }
  return terms;
}

// The account service accepts 144 questions. Reserve one role per target
// and retain the old neighborhood and lexical candidates before adding links.
const MAX_SOURCES = Math.floor(144 / BATCH_SIZE) - 1;

export function candidateSelector(sentences: readonly AnalysisSentence[]) {
  const terms = sentences.map(sentence => sentenceTerms(sentence.text));
  const documentFrequency = new Map<string, number>();
  for (const sentence of terms) {
    for (const term of sentence) documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
  }
  const layout = indexLayout(sentences);
  return (target: number) => {
    const candidates = new Set<number>();
    for (let i = Math.max(0, target - 3); i < target; i++) candidates.add(i);
    if (target > 0) candidates.add(0);
    const {sectionStart, anchors} = layout[target];
    if (sectionStart < target) candidates.add(sectionStart);
    // Retrieve distant antecedents, weighting rare shared terms above manuscript-wide vocabulary.
    const weightedTerms = [...terms[target]].map(term => ({
      term, weight: Math.log1p(sentences.length / (documentFrequency.get(term) ?? 1)),
    })).sort((a, b) => b.weight - a.weight).slice(0, 32);
    const distant: {index: number; score: number}[] = [];
    for (let index = 0; index < target; index++) {
      if (candidates.has(index)) continue;
      let score = 0;
      for (const {term, weight} of weightedTerms) {
        if (terms[index].has(term)) score += weight;
      }
      if (score > 0) distant.push({index, score: score / Math.sqrt(Math.max(terms[index].size, 1))});
    }
    distant.sort((a, b) => b.score - a.score || b.index - a.index);
    for (const item of distant.slice(0, 3)) candidates.add(item.index);
    for (const source of anchors) {
      if (candidates.size >= MAX_SOURCES) break;
      if (source >= 0 && source < target) candidates.add(source);
    }
    return [...candidates].sort((a, b) => b - a);
  };
}

const refersBack = /^(?:(?:this|these|that|those|such|it|they|its|their|the (?:former|latter))\b|这|该|上述|它|其|前者|后者|由此)/iu;
const refersToPair = /\b(?:the former|the latter|these two|both of them)\b|前者|后者|二者|两者/iu;
const enumeration = /[:：]|\b(?:include[ds]?|including|comprises?|consists? of)\b|包括|包含|分别为/iu;

// Match a named component in a compact enumeration even when other sentences
// share more individual words. Compare adjacent content words or Han trigrams.
function phrases(text: string) {
  const keys = new Set<string>();
  let previous = '';
  for (const word of words(text)) {
    if (/\p{Script=Han}/u.test(word)) {
      const chars = Array.from(word);
      for (let i = 2; i < chars.length; i++) keys.add(chars[i - 2] + chars[i - 1] + chars[i]);
      previous = '';
    } else if (STOPWORDS.has(word)) {
      previous = '';
    } else {
      if (previous) keys.add(previous + ' ' + word);
      previous = word;
    }
  }
  return keys;
}

function indexLayout(sentences: readonly AnalysisSentence[]) {
  let sectionStart = 0;
  let opening = -1;
  let previous = -1;
  let lead = -1;
  let pair = -1;
  const listed = new Map<string, number>();
  return sentences.map(({section, block, text}, i) => {
    if (i === 0 || section !== sentences[i - 1].section) {
      sectionStart = i;
      opening = previous = lead = pair = -1;
    }
    const anchors: number[] = [];
    if (block) {
      previous = opening;
      opening = i;
      if (block === 'item') {
        const sibling = previous >= 0 && sentences[previous].block === 'item';
        if (!sibling) lead = i > sectionStart ? i - 1 : -1;
        anchors.push(lead);
        if (sibling) anchors.push(previous);
      } else {
        lead = -1;
      }
    } else if (opening >= 0) {
      anchors.push(opening);
    }
    if (refersToPair.test(text)) anchors.push(pair);
    if (refersBack.test(text) && opening >= 0 && sentences[opening].block !== 'item') anchors.push(previous);

    // Explicit names can refer back across sections. Unnamed structural links
    // above stop at the section boundary. Index only earlier introductions.
    if (listed.size) {
      let match = -1;
      for (const key of phrases(text)) match = Math.max(match, listed.get(key) ?? -1);
      if (match >= 0) anchors.push(match);
    }
    const marker = enumeration.exec(text);
    if (marker) {
      for (const key of phrases(text.slice(marker.index + marker[0].length))) listed.set(key, i);
    }
    if ((marker || /\b(?:both|two|compare|between)\b|两种|两组|比较/iu.test(text)) &&
        /\b(?:and|or|versus)\b|和|或|与|及|、/iu.test(text)) pair = i;
    return {sectionStart, anchors};
  });
}

// Let a referring expression reach across an intervening explanation without
// putting every extra sentence through the 29-way relation classifier.
const resumes = /\b(?:above|aforementioned|earlier|previously|the (?:first|last|former|latter)|then|subsequently|these|those|respectively)\b|上述|前面|分别|随后|然后|接下来|前[一二三四五六七八九十\d]+[个组项种]/iu;

export function parentCandidates(sentences: readonly AnalysisSentence[], target: number, base: number[], expand = false) {
  const sources = new Set(base);
  const back = expand ? 2 * BATCH_SIZE : resumes.test(sentences[target].text) ? BATCH_SIZE + 1 : 0;
  for (let i = target - 1; i >= Math.max(0, target - back); i--) sources.add(i);
  if (expand) {
    // Include earlier topic sentences outside the contiguous window. The
    // account service allows at most 64 choices including non-sentence roles.
    for (let i = target - back - 1; i >= 0 && sources.size < 40; i--) {
      if (sentences[i].block || sentences[i].section !== sentences[i - 1]?.section) sources.add(i);
    }
  }
  return [...sources].sort((a, b) => b - a);
}

// A passage is grounded in actual sentences, never a made-up parent. Limit
// it to the visible portion of one paragraph immediately before the target.
export function precedingPassage(sentences: readonly AnalysisSentence[], target: number) {
  const passage: number[] = [];
  for (let i = target - 1; i >= 0 && passage.length < BATCH_SIZE; i--) {
    if (sentences[i].section !== sentences[target].section) break;
    passage.push(i);
    if (sentences[i].block) break;
  }
  return passage.length >= 2 ? passage.reverse() : [];
}
