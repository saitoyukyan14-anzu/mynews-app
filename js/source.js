// 記事データの読み込み。GitHub の API から読み、iPhone の中にも保存する。

/** kind: auth（トークンが無効） missing（見つからない） limit（回数の上限） offline server */
export class SourceError extends Error {
  constructor(kind, status = 0) {
    super(`${kind} ${status}`);
    this.kind = kind;
    this.status = status;
  }
}

const kindOf = status =>
  status === 401 ? 'auth' : status === 403 || status === 429 ? 'limit' : status === 404 ? 'missing' : 'server';

const STATUS = 'index/status.json';
const articleKey = entry => `articles/${entry.id}.json?${entry.rev}`;

/**
 * api は '…/repos/持ち主/リポジトリ/contents'。
 * cache は get(key)、put(key, text)、keys()、remove(key) を持つ保存場所。
 */
export function createSource({api, token, cache, fetchFn = (...args) => fetch(...args), timeout = 20000}) {
  async function download(path) {
    let res, text;
    try {
      res = await fetchFn(`${api}/${path}`, {
        headers: {
          Accept: 'application/vnd.github.raw+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
        },
        cache: 'no-cache',
        signal: AbortSignal.timeout(timeout),
      });
      text = await res.text();
    } catch {
      throw new SourceError('offline');
    }
    if (!res.ok) throw new SourceError(kindOf(res.status), res.status);
    try {
      return {text, data: JSON.parse(text)};
    } catch {
      throw new SourceError('server', res.status);
    }
  }

  // 保存に失敗しても（容量不足など）、読み込んだ内容は表示する
  const save = (key, text) => cache.put(key, text).catch(() => {});
  const load = async key => {
    const text = await cache.get(key).catch(() => null);
    return text == null ? null : JSON.parse(text);
  };

  /** 変わることのあるファイル。毎回読みに行き、失敗したら保存済みの内容を返す。 */
  async function fresh(path, {store = true} = {}) {
    try {
      const {text, data} = await download(path);
      if (store) await save(path, text);
      return {data, text, error: null};
    } catch (error) {
      const data = await load(path);
      if (data == null) throw error;
      return {data, error};
    }
  }

  return {
    /** 保存済みの索引。通信を待たずに一覧を出すために使う。なければ null。 */
    async cachedIndex(months = 2) {
      const status = await load(STATUS);
      if (!status) return null;
      const loaded = [], entries = [];
      for (const m of status.months.slice(0, months)) {
        const month = await load(`index/${m}.json`);
        if (month) { loaded.push(m); entries.push(...month); }
      }
      return {updated: status.updated, months: status.months, loaded, entries, error: null};
    },
    /** 索引を読む。months は一度に読む月の数。 */
    async index(months = 2) {
      const status = await fresh(STATUS, {store: false});
      const wanted = status.data.months.slice(0, months);
      const results = await Promise.all(wanted.map(m => fresh(`index/${m}.json`)));
      // 月の索引がそろう前に保存すると、途中で通信が切れたときに、索引のない月を指したまま残る
      if (!status.error) await save(STATUS, status.text);
      return {
        updated: status.data.updated,
        months: status.data.months,
        loaded: wanted,
        entries: results.flatMap(r => r.data),
        error: status.error ?? results.find(r => r.error)?.error ?? null,
      };
    },
    async month(name) {
      return (await fresh(`index/${name}.json`)).data;
    },
    /** その月に送った質問や感想への返事。{番号: {article, at, blocks, note}}。まだ1つもない場合は空。 */
    async replies(name) {
      try {
        return (await fresh(`replies/${name}.json`)).data;
      } catch (error) {
        if (error.kind === 'missing') return {};
        throw error;
      }
    },
    /** 記事の本文。rev が同じなら内容も同じなので、保存済みのものを使う。 */
    async article(entry) {
      const key = articleKey(entry);
      const saved = await load(key);
      if (saved) return saved;
      const {text, data} = await download(`articles/${entry.id}.json`);
      await save(key, text);
      return data;
    },
    /** 新しい記事を先に保存し、電波のない場所でも読めるようにする。 */
    async prefetch(entries) {
      for (const e of entries) {
        try { await this.article(e); } catch (error) { if (error.kind !== 'missing') return; }
      }
    },
    /** 古い記事の本文を、保存した記事を除いて max 件まで減らす。 */
    async trim(keepIds, max = 300) {
      const keys = (await cache.keys()).filter(k => k.startsWith('articles/'));
      const removable = keys.filter(k => !keepIds.has(k.slice('articles/'.length).split('.json')[0]));
      for (const key of removable.slice(0, Math.max(0, keys.length - max))) await cache.remove(key);
    },
  };
}

/** Cache API を使う保存場所。キーは実在しないホストの URL にする。 */
export function browserCache(name = 'mynews-data-v1') {
  const url = key => `https://mynews.invalid/${key}`;
  const open = () => caches.open(name);
  return {
    async get(key) { return (await (await open()).match(url(key)))?.text() ?? null; },
    async put(key, text) { await (await open()).put(url(key), new Response(text)); },
    async keys() { return (await (await open()).keys()).map(r => r.url.slice(url('').length)); },
    async remove(key) { await (await open()).delete(url(key)); },
    async clear() { await caches.delete(name); },
  };
}
