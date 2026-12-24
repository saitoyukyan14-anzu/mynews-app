import assert from 'node:assert/strict';
import test from 'node:test';
import {levels} from '../js/level.js';
import {splitTerms, termFinder} from '../js/logic.js';
import {createState} from '../js/state.js';
import {DAY} from '../js/taste.js';

const NOW = Date.parse('2026-12-24T09:00:00+09:00');
const term = name => ({term: name, desc: '説明'});
const split = (text, names, seen = new Set()) => splitTerms(text, termFinder(names.map(term)), seen).map(([t, s]) => t ? `[${s}]` : s).join('');
const entry = (id, topics = ['ロボット']) => ({id, title: '秘密の題名', tags: ['Claude'], kind: '研究', topics, source: {name: 'A'}});
const storage = () => {
  const data = new Map();
  return {getItem: k => data.get(k) ?? null, removeItem: k => data.delete(k), setItem: (k, v) => data.set(k, v)};
};

test('最初に出た用語だけを、押せる部品に分ける', () => {
  const seen = new Set();
  assert.equal(split('重みを変え、重みを保存', ['重み']), '[重み]を変え、重みを保存');
  assert.equal(split('用語なし', ['重み'], seen), '用語なし');
  assert.equal(split('用語なし', []), '用語なし');
});

test('かっこの前と中のどちらでも見つけ、長い用語を優先する', () => {
  assert.equal(split('隔離環境で動かす', ['隔離環境（サンドボックス）']), '[隔離環境]で動かす');
  assert.equal(split('サンドボックスと隔離環境', ['隔離環境（サンドボックス）']), '[サンドボックス]と隔離環境');
  assert.equal(split('E2Eテストのテスト', ['テスト', 'E2Eテスト']), '[E2Eテスト]の[テスト]');
});

test('語の途中では一致しない。記号を含む用語も探せる', () => {
  assert.equal(split('LLMsとLLM', ['LLM']), 'LLMsと[LLM]');
  assert.equal(split('サブエージェントとAIエージェント', ['エージェント']), 'サブエージェントとAI[エージェント]');
  assert.equal(split('C++と.NETとCI/CDとk-means', ['C++', '.NET', 'CI/CD', 'k-means']), '[C++]と[.NET]と[CI/CD]と[k-means]');
});

test('難しさの反応と押した用語は、開き直しても残る', () => {
  const s = storage(), state = createState(s), e = entry('a');
  state.addWord(e, '重み', NOW);
  state.addWord(e, '重み', NOW);
  state.setLevel(e, 'hard', ['terms'], NOW);
  state.markFinished(e, NOW);
  const again = createState(s);
  assert.deepEqual(again.levelOf('a'), {vote: 'hard', reasons: ['terms']});
  assert.deepEqual(again.levelOf('none'), {vote: null, reasons: []});
  assert.deepEqual(again.reactions()[0].words, ['重み']);
  again.setLevel(e, 'easy', ['terms'], NOW);
  assert.deepEqual(again.levelOf('a'), {vote: 'easy', reasons: []});
  assert.deepEqual(again.voteOf('a'), {vote: null, reasons: []});
});

test('話題ごとの量、理由、用語を集計し、記事が分かる id と題名は含めない', () => {
  const state = createState(storage());
  state.markFinished(entry('secret-1'), NOW);
  state.setLevel(entry('secret-2'), 'hard', ['terms', 'amount'], NOW - 30 * DAY);
  state.setLevel(entry('secret-3', ['音声と会話']), 'easy', [], NOW);
  state.addWord(entry('secret-4'), '重み', NOW);
  state.markShown(entry('secret-5'), NOW);
  const data = levels(state.reactions(), NOW);
  assert.deepEqual(data, {topics: {ロボット: [1.5, 0.5, 0], 音声と会話: [1, 0, 1]}, reasons: {terms: 0.5, amount: 0.5}, words: {重み: 1}});
  assert.doesNotMatch(JSON.stringify(data), /secret|秘密/);
});

test('オブジェクトに元からある名前と同じ用語も数えられる', () => {
  const {words} = levels([{tags: ['Claude'], source: 'A', at: NOW, words: ['constructor', 'toString']}], NOW);
  assert.deepEqual(Object.entries(words), [['constructor', 1], ['toString', 1]]);
});

test('用語は量の多い順に40語まで。難しさのない前の記録も扱える', () => {
  const old = {tags: ['Claude'], source: 'A', at: NOW};
  const many = Array.from({length: 50}, (_, i) => ({...old, words: ['よく押す', `語${i}`]}));
  const {words, topics} = levels([old, {...old, finished: true}, ...many], NOW);
  assert.deepEqual([Object.keys(words).length, words['よく押す'], topics], [40, 50, {}]);
});
