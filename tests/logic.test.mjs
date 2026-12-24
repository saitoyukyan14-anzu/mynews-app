import assert from 'node:assert/strict';
import test from 'node:test';
import * as logic from '../js/logic.js';
import {createState} from '../js/state.js';

const entry = (id, added, published = '2026-12-20', tags = ['Claude']) => ({id, added, tags, source: {published}});
const storage = (limit = Infinity) => {
  const data = new Map();
  return {data, getItem: k => data.get(k) ?? null, removeItem: k => data.delete(k),
    setItem(k, v) { if (v.length > limit) throw new Error('quota'); data.set(k, v); }};
};

test('追加した日時の新しい順、同じ回なら公開日の新しい順', () => {
  const list = [entry('a', '2026-12-23T06:30:00+09:00'), entry('b', '2026-12-24T06:30:00+09:00', '2026-12-21'),
    entry('c', '2026-12-24T06:30:00+09:00', '2026-12-23'), entry('d', '2026-12-23T22:00:00+00:00')];
  assert.deepEqual(logic.sortEntries(list).map(e => e.id), ['d', 'c', 'b', 'a']);
});

test('日付の表示', () => {
  const now = new Date(2027, 0, 1, 9, 0);
  assert.equal(logic.dayLabel('2027-01-01', now), '今日');
  assert.equal(logic.dayLabel('2026-12-31', now), '昨日');
  assert.equal(logic.dayLabel('2026-12-30', now), '2026年12月30日');
  assert.equal(logic.dayLabel('2027-02-03', now), '2月3日');
  assert.equal(logic.timeLabel(new Date(2027, 0, 1, 6, 5).toISOString(), now), '今日 6:05');
});

test('36時間を超えたら古いと判定する', () => {
  const updated = '2026-12-24T06:30:00+09:00', base = Date.parse(updated), hour = 3600e3;
  assert.equal(logic.isStale(updated, new Date(base + 35 * hour)), false);
  assert.equal(logic.isStale(updated, new Date(base + 37 * hour)), true);
});

test('本文の装飾は強調とコードだけで、HTML はただの文字になる', () => {
  assert.deepEqual(logic.richParts('a**b**`c`<b>d</b>'), [['text', 'a'], ['strong', 'b'], ['code', 'c'], ['text', '<b>d</b>']]);
  assert.deepEqual(logic.richParts('2 ** 3'), [['text', '2 ** 3']]);
});

test('見出しは単語の途中や句読点の前で分けない', () => {
  const title = 'Claude 5.6が登場。コードだけで動画を作る実力と、反発を呼ぶ利用制限';
  const parts = logic.phrases(title);
  assert.equal(parts.join(''), title);
  assert.ok(parts.includes('動画を') && parts.includes('登場。'), parts.join('/'));
  assert.ok(logic.phrases('スマホで動くLLM').includes('スマホで'));
  assert.ok(logic.phrases('Liquid AIが「下書きモデル」を公開').every(p => !/^[」。、]|[「（]$/.test(p)));
});

test('https 以外のリンクを通さない', () => {
  assert.equal(logic.httpsUrl('https://example.com/a'), 'https://example.com/a');
  for (const bad of ['javascript:alert(1)', 'http://example.com', 'data:text/html,x', '', undefined]) assert.equal(logic.httpsUrl(bad), null);
});

test('ページの並びと、横の位置からのページの判定', () => {
  assert.deepEqual(logic.pageList(['Claude', '研究']).map(p => p.key), ['replies', 'saved', 'unread', 'recommend', 'all', 'tag:Claude', 'tag:研究']);
  assert.deepEqual(logic.keepOrder(['b', 'a'], ['a', 'c', 'b']), ['b', 'a', 'c']);
  assert.deepEqual([0, 194, 196, 780, 5000, -30].map(left => logic.pageAt(left, 390, 5)), [0, 0, 1, 2, 4, 0]);
});

test('絞り込みとタグの順', () => {
  const list = [entry('a', '2026-12-24T00:00:00Z', '2026-12-20', ['Claude', '研究']), entry('b', '2026-12-23T00:00:00Z')];
  const state = createState(storage());
  state.markRead('a');
  state.toggleSaved(entry('old', '2025-01-01T00:00:00Z'));
  const ids = f => logic.filterEntries(list, f, state).map(e => e.id);
  assert.deepEqual(ids({kind: 'all'}), ['a', 'b']);
  assert.deepEqual(ids({kind: 'unread'}), ['b']);
  assert.deepEqual(ids({kind: 'saved'}), ['old']);
  assert.deepEqual(ids({kind: 'tag', tag: '研究'}), ['a']);
  assert.deepEqual(logic.tagsByCount(list), ['Claude', '研究']);
});

test('既読と保存は、開き直しても残る', () => {
  const s = storage(), state = createState(s);
  state.markRead('a');
  assert.equal(state.toggleSaved(entry('x', '2026-12-24T00:00:00Z')), true);
  state.setToken('t');
  const again = createState(s);
  assert.equal(again.isRead('a') && again.isSaved('x') && again.token === 't', true);
  assert.equal(again.toggleSaved(entry('x', '2026-12-24T00:00:00Z')), false);
  again.clearToken();
  assert.equal(createState(s).token, '');
});

test('保存した記事が直されたら、見出しと rev も新しくなる', () => {
  const s = storage(), state = createState(s), e = {...entry('x', '2026-12-24T00:00:00Z'), title: '前', rev: '1'};
  state.toggleSaved(e);
  state.updateSaved([{...e, title: '後', rev: '2'}, entry('y', '2026-12-24T00:00:00Z')]);
  assert.deepEqual(createState(s).savedEntries().map(x => [x.id, x.title, x.rev]), [['x', '後', '2']]);
});

test('保存領域が壊れていても、いっぱいでも止まらない', () => {
  const broken = storage();
  broken.data.set('mynews.read', '{');
  assert.equal(createState(broken).isRead('a'), false);
  assert.equal(createState(storage(5)).toggleSaved(entry('x', '2026-12-24T00:00:00Z')), false);
});
