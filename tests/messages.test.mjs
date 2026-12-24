import assert from 'node:assert/strict';
import test from 'node:test';
import {sendMessage} from '../js/feedback.js';
import {messageId, monthOf} from '../js/logic.js';
import {createSource} from '../js/source.js';
import {createState} from '../js/state.js';

const NOW = new Date(2026, 11, 24, 9, 5, 7);
const later = minutes => new Date(NOW.getTime() + minutes * 60000);
const entry = (id, more = {}) => ({id, title: id, tags: ['Claude'], source: {name: 'A'}, ...more});
const reply = (at = NOW.toISOString()) => ({article: 'a', at, blocks: [{type: 'text', text: '返事'}]});
const storage = limit => {
  const data = new Map();
  return {data, getItem: k => data.get(k) ?? null, removeItem: k => data.delete(k),
    setItem(k, v) { if (v.length > limit) throw new Error('full'); data.set(k, v); }};
};

test('番号は日時で始まり、先頭の年月が返事のファイルの名前になる', () => {
  assert.equal(messageId(NOW, () => 0), '20261224-090507-000000');
  assert.match(messageId(NOW), /^20261224-090507-[a-z0-9]{6}$/);
  assert.equal(monthOf(messageId(NOW)), '2026-12');
});

test('送った文章と返事は、開き直しても残る', () => {
  const s = storage(), state = createState(s);
  const first = state.addMessage(entry('a', {cover: {svg: '<svg/>'}}), '難しい', NOW), second = state.addMessage(entry('b'), '詳しく', later(1));
  assert.equal(first.entry.cover, undefined);
  assert.deepEqual([state.unsentMessages().length, state.waitingMonths()], [2, []]);
  state.markSent(first.id);
  assert.deepEqual([state.unsentMessages().map(m => m.id), state.waitingMonths()], [[second.id], ['2026-12']]);
  assert.equal(state.addReplies({[first.id]: reply(later(5).toISOString()), 'ほかの番号': reply()}), 1);
  assert.equal(state.addReplies({[first.id]: reply()}), 0);
  const again = createState(s);
  assert.deepEqual([[...again.newReplies()], again.waitingMonths(), again.messageEntries().map(e => e.id)], [['a'], [], ['a', 'b']]);
  again.markRepliesSeen('a');
  assert.equal(createState(s).newReplies().size, 0);
  assert.equal(createState(s).messagesOf('a')[0].reply.blocks[0].text, '返事');
});

test('形の違う返事は受け取らず、待ち続ける', () => {
  const state = createState(storage()), {id} = state.addMessage(entry('a'), '質問', NOW);
  state.markSent(id);
  for (const wrong of [{}, {[id]: null}, {[id]: {blocks: 'x'}}]) assert.equal(state.addReplies(wrong), 0);
  assert.deepEqual(state.waitingMonths(), ['2026-12']);
});

test('記録できなければ null を返し、件数の上限では見終わった返事だけを消す', () => {
  assert.equal(createState(storage(5)).addMessage(entry('a'), '質問', NOW), null);
  const state = createState(storage()), ids = Array.from({length: 200}, (_, i) => state.addMessage(entry(`e${i}`), '質問', later(i)).id);
  state.addMessage(entry('more'), '質問', later(300));
  assert.equal(state.messagesOf('e0').length, 1);
  state.addReplies({[ids[3]]: reply()});
  state.markRepliesSeen('e3');
  state.addMessage(entry('more'), '質問', later(301));
  assert.deepEqual([state.messagesOf('e3').length, state.messagesOf('e0').length, state.messagesOf('more').length], [0, 1, 2]);
});

test('書きかけの文章は記事ごとに残り、空にすると消える', () => {
  const s = storage(), state = createState(s);
  state.setDraft('a', '途中');
  state.setDraft('b', 'x');
  state.setDraft('b', ' ');
  assert.deepEqual([createState(s).draftOf('a'), createState(s).draftOf('b')], ['途中', '']);
  for (let i = 0; i < 20; i++) state.setDraft(`e${i}`, 'x');
  assert.deepEqual([state.draftOf('a'), state.draftOf('e19')], ['', 'x']);
});

test('質問の送信：新しいファイルを作り、すでに届いていれば成功とみなす', async () => {
  const run = async (...statuses) => {
    const calls = [];
    const fetchImpl = async (url, o) => {
      calls.push([o.method, o.body && JSON.parse(o.body)]);
      const status = statuses.shift();
      return {status, ok: status < 300};
    };
    await sendMessage({url: 'u', token: 't', data: {id: 'x', text: '難しい'}, fetchImpl});
    return calls;
  };
  const [[method, body]] = await run(201);
  assert.deepEqual([method, body.sha, JSON.parse(Buffer.from(body.content, 'base64').toString())], ['PUT', undefined, {id: 'x', text: '難しい'}]);
  assert.deepEqual((await run(409, 409, 201)).map(c => c[0]), ['PUT', 'PUT', 'PUT']);
  assert.deepEqual((await run(422, 200)).map(c => c[0]), ['PUT', 'GET']);
  await assert.rejects(run(422, 404), {kind: 'server'});
  await assert.rejects(run(409, 409, 409), {kind: 'server'});
  await assert.rejects(run(401), {kind: 'auth'});
  await assert.rejects(run(403), {kind: 'denied'});
});

test('返事のファイルがまだない月は空として扱い、ほかの失敗は知らせる', async () => {
  const make = status => createSource({api: 'https://api.test/c', token: 't', cache: {get: async () => null, put: async () => {}},
    fetchFn: async url => new Response(url.endsWith('replies/2026-12.json') ? '{"x":{}}' : '{}', {status})});
  assert.deepEqual(await make(200).replies('2026-12'), {x: {}});
  assert.deepEqual(await make(404).replies('2026-12'), {});
  await assert.rejects(make(500).replies('2026-12'), {kind: 'server'});
});
