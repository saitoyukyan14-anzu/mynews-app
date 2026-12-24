// 画面に触れない処理。node でテストできるように、document や localStorage を使わない。

const FIELDS = {
  claude: ['Claude'],
  openai: ['OpenAI'],
  google: ['Google'],
  local: ['ローカルLLM', 'オープンモデル'],
  three: ['3Dグラフィック'],
  media: ['画像生成', '動画生成', '音声'],
  security: ['セキュリティ'],
  use: ['エージェント', 'コーディング', 'プロンプト', '文章執筆'],
};
const FIELD_OF = new Map(Object.entries(FIELDS).flatMap(([field, tags]) => tags.map(t => [t, field])));

/** タグの色分けに使う分野の名前。どの分野にも入らないタグは other。 */
export const fieldOf = tag => FIELD_OF.get(tag) ?? 'other';

export const STALE_MS = 36 * 60 * 60 * 1000;

/** 追加した日時の新しい順。同じ回に追加した記事は、公開日の新しい順。 */
export function sortEntries(entries) {
  return [...entries].sort((a, b) =>
    Date.parse(b.added) - Date.parse(a.added) ||
    b.source.published.localeCompare(a.source.published) ||
    b.id.localeCompare(a.id));
}

/** filter は {kind: 'all' | 'unread' | 'saved'} か {kind: 'tag', tag}。 */
export function filterEntries(entries, filter, state) {
  switch (filter.kind) {
    case 'unread': return entries.filter(e => !state.isRead(e.id));
    case 'saved': return sortEntries(state.savedEntries());
    case 'tag': return entries.filter(e => e.tags.includes(filter.tag));
    default: return entries;
  }
}

/** 使われているタグを、記事の多い順に返す。 */
export function tagsByCount(entries) {
  const count = new Map();
  for (const e of entries) for (const t of e.tags) count.set(t, (count.get(t) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja')).map(([t]) => t);
}

/** ホーム画面に横に並べるページ。最初に開く「すべて」から、1回のスワイプで「おすすめ」とタグに移れる順にする。 */
export function pageList(tags) {
  return [
    {key: 'replies', label: '返事', filter: {kind: 'replies'}, field: 'other'},
    {key: 'saved', label: '保存', filter: {kind: 'saved'}, field: 'other'},
    {key: 'unread', label: '未読', filter: {kind: 'unread'}, field: 'other'},
    {key: 'recommend', label: 'おすすめ', filter: {kind: 'recommend'}, field: 'other'},
    {key: 'all', label: 'すべて', filter: {kind: 'all'}, field: 'other'},
    ...tags.map(tag => ({key: `tag:${tag}`, label: tag, filter: {kind: 'tag', tag}, field: fieldOf(tag)})),
  ];
}

/** 今のタグの順を保ち、新しく増えたタグを後ろに加える。使っている間に並びが変わらないようにするため。 */
export const keepOrder = (order, tags) => [...order, ...tags.filter(t => !order.includes(t))];

/** 横のスクロールの位置から、半分以上見えているページの番号を返す。 */
export const pageAt = (left, width, count) => Math.min(count - 1, Math.max(0, Math.round(left / width)));

const pad = n => String(n).padStart(2, '0');
const localDay = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** '2026-12-21' を「今日」「昨日」「12月21日」「2025年12月21日」にする。 */
export function dayLabel(iso, now = new Date()) {
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (iso === localDay(now)) return '今日';
  if (iso === localDay(yesterday)) return '昨日';
  const [y, m, d] = iso.split('-').map(Number);
  return `${y === now.getFullYear() ? '' : `${y}年`}${m}月${d}日`;
}

/** 質問や感想の番号。「20261224-113700-abc123」の形で、先頭の年月が、返事のファイルの名前になる。 */
export const messageId = (now, random = Math.random) =>
  `${localDay(now).replaceAll('-', '')}-${[now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join('')}-${random().toString(36).slice(2, 8).padEnd(6, '0')}`;
export const monthOf = id => `${id.slice(0, 4)}-${id.slice(4, 6)}`;

export function timeLabel(iso, now = new Date()) {
  const d = new Date(iso);
  return `${dayLabel(localDay(d), now)} ${d.getHours()}:${pad(d.getMinutes())}`;
}

export const isStale = (updated, now = new Date()) => now - Date.parse(updated) > STALE_MS;

/** 本文で使える装飾は **強調** と `コード` だけ。[種類, 文字列] の並びにする。 */
export function richParts(text) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).filter(Boolean).map(s =>
    /^\*\*[^*]+\*\*$/.test(s) ? ['strong', s.slice(2, -2)] :
    /^`[^`]+`$/.test(s) ? ['code', s.slice(1, -1)] : ['text', s]);
}

// 語の途中で一致しないように、同じ種類の文字が続く場所を除く（「LLMs」の LLM、「サブエージェント」のエージェント）
const JOINED = ['[A-Za-z0-9]', '[ァ-ヺー]'];

/** 用語の一覧から、本文の中の用語を探す道具を作る。「隔離環境（サンドボックス）」は、かっこの前と中のどちらでも見つける。 */
export function termFinder(terms) {
  const forms = new Map();
  for (const t of terms) {
    for (const form of [t.term, ...t.term.split(/[（）()]/).map(s => s.trim())]) if (form.length > 1 && !forms.has(form)) forms.set(form, t);
  }
  const edge = (char, look) => JOINED.filter(c => new RegExp(c).test(char)).map(c => `(?${look}${c})`).join('');
  const pattern = [...forms.keys()].sort((a, b) => b.length - a.length)
    .map(f => edge(f[0], '<!') + f.replace(/[\\^$.*+?()[\]{}|\/-]/g, '\\$&') + edge(f.at(-1), '!')).join('|');
  return {forms, pattern: pattern && new RegExp(`(${pattern})`)};
}

/** 文字列を [用語か null, 文字列] の並びに分ける。seen にある用語は分けず、見つけた用語は seen に加える。 */
export function splitTerms(text, {forms, pattern}, seen) {
  if (!pattern) return [[null, text]];
  return text.split(pattern).map((s, i) => {
    const term = i % 2 ? forms.get(s) : null;
    if (!term || seen.has(term)) return [null, s];
    seen.add(term);
    return [term, s];
  }).filter(([, s]) => s);
}

const words = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ja', {granularity: 'word'}) : null;

/** 見出しを、改行してよい位置で分ける。Safari は日本語の文節での改行に対応していないため。 */
export function phrases(text) {
  const parts = [];
  for (const {segment} of words?.segment(text) ?? [{segment: text}]) {
    const last = parts.at(-1);
    // 助詞や句読点は前の語に付け、漢字・カタカナ・英数字・開き括弧で始まる語の前だけで分ける
    // カタカナ語は「スマ／ホ」のように切り分けられることがあるので、カタカナどうしの間でも分けない
    const breakable = last && /^[\p{sc=Han}ァ-ヺA-Za-z0-9「『（]/u.test(segment) && !/[「『（0-9.A-Za-z-]$/.test(last) &&
      !/[ァ-ヺー]\n[ァ-ヺー]/.test(`${last}\n${segment}`);
    if (breakable) parts.push(segment); else if (last) parts[parts.length - 1] += segment; else parts.push(segment);
  }
  return parts;
}

/** リンクと画像に使える URL だけを通す。 */
export function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}
