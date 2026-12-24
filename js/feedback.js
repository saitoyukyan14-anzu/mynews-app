// 好みの点を、非公開のリポジトリ mynews-feedback に送る。記事の読み込みとは別のトークンを使う。

class FeedbackError extends Error {
  constructor(kind) { super(kind); this.kind = kind; }
}

const base64 = text => btoa(Array.from(new TextEncoder().encode(text), b => String.fromCharCode(b)).join(''));

/** url は contents API の preferences.json の場所。 */
export async function sendPreferences({url, token, data, fetchImpl = fetch}) {
  const call = async (method, body) => {
    try {
      return await fetchImpl(url, {method, cache: 'no-store', signal: AbortSignal.timeout(15000),
        headers: {Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28'},
        ...(body && {body: JSON.stringify(body)})});
    } catch {
      throw new FeedbackError('offline');
    }
  };
  for (let retry = 1; ; retry--) {
    const old = await call('GET');
    if (old.status === 401) throw new FeedbackError('auth');
    if (!old.ok && old.status !== 404) throw new FeedbackError(old.status === 403 ? 'denied' : 'server');
    const sha = old.ok ? (await old.json()).sha : undefined;  // まだファイルがない場合は、新しく作る
    const res = await call('PUT', {message: '好みの点を更新', content: base64(JSON.stringify(data, null, 1) + '\n'), sha});
    if (res.ok) return;
    if (res.status === 409 && retry > 0) continue;            // 送る間にほかの更新があった
    throw new FeedbackError(res.status === 401 ? 'auth' : [403, 404].includes(res.status) ? 'denied' : 'server');
  }
}
