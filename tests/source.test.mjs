import assert from 'node:assert/strict';
import test from 'node:test';
import {createSource} from '../js/source.js';

const memory = () => {
  const map = new Map();
  return {map, get: async k => map.get(k) ?? null, put: async (k, v) => { map.set(k, v); }, keys: async () => [...map.keys()],
    remove: async k => { map.delete(k); }};
};
function server(files) {
  const calls = [];
  const s = {files, calls, down: false, status: null, async fetchFn(url, init) {
    const path = url.replace('https://api.test/c/', '');
    calls.push(path);
    if (s.down) throw new TypeError('network');
    if (s.status) return new Response('{}', {status: s.status});
    assert.equal(init.headers.Authorization, 'Bearer t');
    return path in s.files ? new Response(JSON.stringify(s.files[path])) : new Response('{}', {status: 404});
  }};
  return s;
}
const make = (s, cache = memory()) => ({cache, source: createSource({api: 'https://api.test/c', token: 't', cache, fetchFn: s.fetchFn})});
const files = () => ({
  'index/status.json': {updated: 'u', months: ['2027-01', '2026-12', '2026-11']},
  'index/2027-01.json': [{id: 'c'}], 'index/2026-12.json': [{id: 'b'}], 'index/2026-11.json': [{id: 'a'}],
  'articles/b.json': {id: 'b'},
});

test('索引は直近の2か月分だけを読む', async () => {
  const s = server(files()), {source} = make(s);
  const r = await source.index();
  assert.deepEqual([r.entries.map(e => e.id), r.loaded, r.error], [['c', 'b'], ['2027-01', '2026-12'], null]);
  assert.equal(s.calls.includes('index/2026-11.json'), false);
  assert.deepEqual(await source.month('2026-11'), [{id: 'a'}]);
});

test('接続できないときは保存済みの内容と理由を返す', async () => {
  const s = server(files()), {source} = make(s);
  await source.index();
  s.down = true;
  const r = await source.index();
  assert.deepEqual([r.entries.length, r.error.kind], [2, 'offline']);
});

test('保存済みの索引は、通信せずに読める', async () => {
  const s = server(files()), {source} = make(s);
  assert.equal(await source.cachedIndex(), null);
  await source.index();
  s.calls.length = 0;
  const r = await source.cachedIndex();
  assert.deepEqual([r.entries.map(e => e.id), r.updated, r.loaded, s.calls], [['c', 'b'], 'u', ['2027-01', '2026-12'], []]);
});

test('新しい月の索引を読めなかったら、月の一覧も古いまま残す', async () => {
  const s = server({...files(), 'index/status.json': {updated: 'old', months: ['2026-12']}}), {source} = make(s);
  await source.index();
  s.files = files();
  delete s.files['index/2027-01.json'];
  await assert.rejects(source.index(), {kind: 'missing'});
  s.down = true;
  const r = await source.index();
  assert.deepEqual([r.updated, r.entries.map(e => e.id), r.error.kind], ['old', ['b'], 'offline']);
});

test('保存済みの内容がなければ、理由を付けて失敗する', async () => {
  for (const [status, kind] of [[401, 'auth'], [403, 'limit'], [404, 'missing'], [429, 'limit'], [500, 'server']]) {
    const s = server(files());
    s.status = status;
    await assert.rejects(make(s).source.index(), {kind, status});
  }
  const s = server({});
  s.down = true;
  await assert.rejects(make(s).source.index(), {kind: 'offline'});
});

test('本文は rev が同じ間だけ、保存済みのものを使う', async () => {
  const s = server(files()), {source} = make(s);
  await source.article({id: 'b', rev: '1'});
  await source.article({id: 'b', rev: '1'});
  assert.equal(s.calls.length, 1);
  await source.article({id: 'b', rev: '2'});
  assert.equal(s.calls.length, 2);
});

test('先読みは、電波がなくなったら止め、見つからない記事は飛ばす', async () => {
  const s = server(files()), {source, cache} = make(s);
  await source.prefetch([{id: 'none', rev: '1'}, {id: 'b', rev: '1'}]);
  assert.deepEqual([...cache.map.keys()], ['articles/b.json?1']);
  s.down = true; s.calls.length = 0;
  await source.prefetch([{id: 'x', rev: '1'}, {id: 'y', rev: '1'}]);
  assert.equal(s.calls.length, 1);
});

test('古い本文を減らしても、保存した記事と索引は残す', async () => {
  const {source, cache} = make(server({}));
  for (const k of ['index/status.json', 'articles/a.json?1', 'articles/b.json?1', 'articles/c.json?1']) cache.map.set(k, '{}');
  await source.trim(new Set(['a']), 2);
  assert.deepEqual([...cache.map.keys()], ['index/status.json', 'articles/a.json?1', 'articles/c.json?1']);
});

test('保存領域が使えなくても、読み込んだ内容は返す', async () => {
  const fail = async () => { throw new Error('quota'); };
  const {source} = make(server(files()), {get: fail, put: fail, keys: fail, remove: fail});
  assert.equal((await source.index()).entries.length, 2);
  assert.deepEqual(await source.article({id: 'b', rev: '1'}), {id: 'b'});
});
