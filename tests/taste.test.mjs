import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {sendPreferences} from '../js/feedback.js';
import {createState} from '../js/state.js';
import * as taste from '../js/taste.js';

const NOW = Date.parse('2026-12-24T09:00:00+09:00');
const reaction = (over = {}) => ({tags: ['Claude'], kind: '使い方', topics: ['AIコーディング'], source: 'A', at: NOW, ...over});
const times = (n, make) => Array.from({length: n}, (_, i) => make(i));
const near = (a, b, message) => assert.ok(Math.abs(a - b) < 0.005, `${message ?? ''} ${a} は ${b} に近くない`);
const entry = (id, over = {}) => ({id, title: id, tags: ['Claude'], kind: '使い方', topics: ['AIコーディング'], source: {name: 'A', url: 'u', published: '2026-12-23'},
  added: '2026-12-24T08:00:00+09:00', rev: '1', ...over});

test('点の合計を、表示した件数＋5 で割る', () => {
  const list = [...times(4, () => reaction({finished: true})), ...times(2, () => reaction({finished: true, saved: true})), ...times(4, () => reaction({kind: '導入事例', topics: ['ロボット']}))];
  const {scores, counts, total} = taste.tally(list, NOW);
  near(scores['tag:Claude'], 10 / 15, 'タグ');
  near(scores['pair:Claude|使い方'], (10 + 5 * 10 / 15) / 11, '組み合わせ');
  near(scores['pair:Claude|導入事例'], (5 * 10 / 15) / 9, '記録の少ない組み合わせ');
  near(scores['topic:ロボット'], 0, '反応のない話題');
  assert.deepEqual([counts['pair:Claude|使い方'], total], [6, 10]);
});

test('古い反応は30日で半分の重みになる', () => {
  const {scores, counts} = taste.tally([reaction({finished: true, at: NOW - 30 * taste.DAY})], NOW);
  near(counts['tag:Claude'], 0.5);
  near(scores['tag:Claude'], 0.5 / 5.5);
});

test('「減らしたい」は、選んだ理由だけを下げる', () => {
  const of = reasons => taste.tally([reaction({vote: 'less', reasons})], NOW).scores;
  const all = of([]), kind = of(['kind']);
  for (const key of ['tag:Claude', 'kind:使い方', 'topic:AIコーディング', 'source:A']) near(all[key], -3 / 6, key);
  near(kind['tag:Claude'], 0); near(kind['kind:使い方'], -3 / 6); near(kind['pair:Claude|使い方'], -3 / 6); near(kind['source:A'], 0);
  near(of(['topic', 'source'])['kind:使い方'], 0);
});

test('Python の rank.py と同じ点になる', () => {
  const {scores, cases} = JSON.parse(readFileSync(new URL('taste-cases.json', import.meta.url)));
  for (const {item, score} of cases) near(taste.scoreOf(taste.features(item), scores), score, JSON.stringify(item));
});

test('好みに近い順に並べ、5件に1件は記録の少ない話題にする', () => {
  const liked = taste.tally([...times(20, () => reaction({finished: true})), ...times(5, () => reaction({tags: ['OpenAI'], kind: '発表', topics: ['モデルの性能'], source: 'B', vote: 'less'}))], NOW);
  const other = id => entry(id, {tags: ['OpenAI'], kind: '発表', topics: ['モデルの性能'], source: {name: 'B'}});
  const list = [other('b1'), other('b2'), ...times(6, i => entry(`a${i}`)), entry('new', {tags: ['音声'], kind: '研究', topics: ['音声と会話'], source: {name: 'C'}}),
    entry('old', {added: '2026-12-01T08:00:00+09:00'}), entry('read')];
  const {list: result, enough} = taste.recommend(list, liked, {now: NOW, skip: e => e.id === 'read'});
  assert.equal(enough, true);
  assert.deepEqual(result.map(r => r.entry.id), ['a0', 'a1', 'a2', 'a3', 'new', 'a4', 'a5', 'b1', 'b2']);
  assert.equal(result[0].why, '「Claude」の「使い方」の記事への反応がよいため');
  assert.equal(result[4].why, 'いつもと違う話題');
  assert.equal(result.at(-1).why, '');
});

test('反応していない組み合わせは、理由にも設定の一覧にも出さない', () => {
  const t = taste.tally([...times(20, () => reaction({finished: true})), ...times(3, () => reaction({kind: '導入事例', topics: ['ロボット'], source: 'B'}))], NOW);
  const {list} = taste.recommend([entry('case', {kind: '導入事例', topics: ['ロボット'], source: {name: 'B'}})], t, {now: NOW});
  assert.equal(list[0].why, '「Claude」の記事への反応がよいため');
  assert.ok(taste.summary(t).liked.every(r => !r.label.includes('導入事例')));
});

test('記録がないときは新しい順で、種類のない古い記事も扱える', () => {
  const plain = {kind: undefined, topics: undefined};
  const {list, enough} = taste.recommend([entry('a', {...plain, added: '2026-12-22T08:00:00+09:00'}), entry('b', plain)], taste.tally([], NOW), {now: NOW});
  assert.deepEqual([list.map(r => r.entry.id), list.map(r => r.why), enough], [['b', 'a'], ['', ''], false]);
  const {scores} = taste.tally([reaction({...plain, finished: true})], NOW);
  assert.deepEqual(Object.keys(scores).sort(), ['source:A', 'tag:Claude']);
});

test('送る内容は点と量だけで、記事が分かるものを含まない', () => {
  const data = taste.preferences(taste.tally([reaction({finished: true, id: 'secret-id', title: '秘密の題名'})], NOW));
  assert.deepEqual(Object.keys(data), ['version', 'scores', 'counts']);
  assert.doesNotMatch(JSON.stringify(data), /secret|秘密/);
  assert.equal(data.scores['tag:Claude'], 0.167);
});

test('設定に出す好みの上位と下位', () => {
  const t = taste.tally([...times(5, () => reaction({finished: true, saved: true})), ...times(3, () => reaction({tags: ['OpenAI'], kind: '発表', topics: ['ロボット'], source: 'B', vote: 'less'}))], NOW);
  const {liked, disliked} = taste.summary(t);
  assert.equal(liked[0].label, '「Claude」の「使い方」');
  assert.ok(disliked.length && disliked.every(r => r.value < 0) && disliked[0].value <= disliked.at(-1).value);
});

const storage = () => {
  const data = new Map();
  return {data, getItem: k => data.get(k) ?? null, removeItem: k => data.delete(k), setItem: (k, v) => data.set(k, v)};
};

test('反応の記録は、開き直しても残り、120日で消える', () => {
  const s = storage(), state = createState(s), e = entry('a');
  state.markShown(e, NOW - 121 * taste.DAY);
  state.markShown(entry('b'), NOW);
  assert.equal(state.isShown('a'), false);
  state.markFinished(entry('b'), NOW);
  state.setVote(entry('b'), 'less', ['kind'], NOW);
  state.toggleSaved(entry('b'));
  const [r] = createState(s).reactions();
  assert.deepEqual([r.finished, r.saved, r.vote, r.reasons, r.source, r.tags], [true, true, 'less', ['kind'], 'A', ['Claude']]);
  state.setVote(entry('b'), 'more', ['kind'], NOW);
  assert.deepEqual(state.voteOf('b'), {vote: 'more', reasons: []});
  state.clearReactions();
  assert.deepEqual(createState(s).reactions(), []);
});

test('点の送信：新しく作る、更新する、ぶつかったらやり直す', async () => {
  const run = async (...replies) => {
    const calls = [];
    const fetchImpl = async (url, o) => {
      calls.push([o.method, o.body && JSON.parse(o.body)]);
      const [status, json] = replies.shift();
      return {status, ok: status < 300, json: async () => json};
    };
    await sendPreferences({url: 'u', token: 't', data: {scores: {'tag:研究': 1}}, fetchImpl});
    return calls;
  };
  const created = await run([404], [201]);
  assert.equal(created[1][1].sha, undefined);
  assert.deepEqual(JSON.parse(Buffer.from(created[1][1].content, 'base64').toString()), {scores: {'tag:研究': 1}});
  assert.equal((await run([200, {sha: 'x'}], [200]))[1][1].sha, 'x');
  assert.deepEqual((await run([200, {sha: 'x'}], [409], [200, {sha: 'y'}], [200])).map(c => c[1]?.sha), [undefined, 'x', undefined, 'y']);
  await assert.rejects(run([401]), {kind: 'auth'});
  await assert.rejects(run([404], [404]), {kind: 'denied'});
  await assert.rejects(run([200, {sha: 'x'}], [409], [200, {sha: 'y'}], [409]), {kind: 'server'});
  await assert.rejects(sendPreferences({url: 'u', token: 't', data: {}, fetchImpl: async () => { throw new TypeError(); }}), {kind: 'offline'});
});
