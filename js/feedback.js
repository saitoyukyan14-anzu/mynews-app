// 好みの点と、記事への質問や感想を、非公開のリポジトリ mynews-feedback に送る。記事の読み込みとは別のトークンを使う。

class FeedbackError extends Error {
  constructor(kind) { super(kind); this.kind = kind; }
}

const base64 = text => btoa(Array.from(new TextEncoder().encode(text), b => String.fromCharCode(b)).join(''));
const contentOf = data => base64(JSON.stringify(data, null, 1) + '\n');
const kindOf = status => status === 401 ? 'auth' : status === 403 || status === 404 ? 'denied' : 'server';

/** contents API の1つのファイルを読み書きする関数を作る。 */
const caller = (url, token, fetchImpl) => async (method, body) => {
  try {
    return await fetchImpl(url, {method, cache: 'no-store', signal: AbortSignal.timeout(15000),
      headers: {Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28'},
      ...(body && {body: JSON.stringify(body)})});
  } catch {
    throw new FeedbackError('offline');
  }
};

/** url は contents API の preferences.json の場所。 */
export async function sendPreferences({url, token, data, fetchImpl = fetch}) {
  const call = caller(url, token, fetchImpl);
  for (let retry = 1; ; retry--) {
    const old = await call('GET');
    if (!old.ok && old.status !== 404) throw new FeedbackError(kindOf(old.status));
    const sha = old.ok ? (await old.json()).sha : undefined;  // まだファイルがない場合は、新しく作る
    const res = await call('PUT', {message: '好みの点を更新', content: contentOf(data), sha});
    if (res.ok) return;
    if (res.status === 409 && retry > 0) continue;            // 送る間にほかの更新があった
    throw new FeedbackError(kindOf(res.status));
  }
}

/** 質問や感想を1通送る。url は contents API の messages/番号.json の場所。 */
export async function sendMessage({url, token, data, fetchImpl = fetch}) {
  const call = caller(url, token, fetchImpl);
  for (let retry = 2; ; retry--) {
    const res = await call('PUT', {message: '質問・感想を追加', content: contentOf(data)});
    if (res.ok) return;
    if (res.status === 409 && retry > 0) continue;
    if (res.status === 422 && (await call('GET')).ok) return;  // 前に届いていて、応答だけを受け取れなかった
    throw new FeedbackError(kindOf(res.status));
  }
}
