// 記事への反応から好みの点を計算する。AI も通信も使わない。
// data/tools/rank.py の score も同じ計算なので、変えるときは両方を直し、taste-cases.json のテストを通す。

export const DAY = 24 * 60 * 60 * 1000;
export const POINTS = {more: 3, saved: 2, finished: 1, less: -3};
const HALF_LIFE = 30;   // 反応の重みが半分になる日数
const PRIOR = 5;        // 記録が少ないタグの点が、急に上下しないようにする
const RECENT = 14;      // 「おすすめ」に並べる日数
const FADE = 0.05;      // 1日古くなるごとに下げる点
const EXPLORE = 5;      // 何件に1件、記録の少ない話題を入れるか
const ENOUGH = 20;      // 記録が足りたとみなす件数

const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

/** 点を付ける対象の名前。kind と topics のない古い記事でも使える。 */
export function features({tags, kind, topics = [], source}) {
  return {
    tag: tags.map(t => `tag:${t}`), kind: kind ? [`kind:${kind}`] : [],
    pair: kind ? tags.map(t => `pair:${t}|${kind}`) : [],
    topic: topics.map(t => `topic:${t}`), source: [`source:${source}`],
  };
}
const parentOf = pair => `tag:${pair.slice(5).split('|')[0]}`;
const ofEntry = e => features({tags: e.tags, kind: e.kind, topics: e.topics, source: e.source.name});

/** 「減らしたい」の理由と、点を下げる対象 */
const REASONS = {kind: ['kind', 'pair'], topic: ['topic'], source: ['source']};

/**
 * 反応の一覧から {scores, counts, sums, total} を計算する。sums は、その対象への反応の合計。
 * 反応は {tags, kind, topics, source, at, finished, saved, vote, reasons}。表示しただけの記事も含める。
 */
export function tally(reactions, now = Date.now()) {
  const sum = {}, counts = {};
  let total = 0;
  for (const r of reactions) {
    const weight = weightOf(r.at, now);
    const good = (r.finished ? POINTS.finished : 0) + (r.saved ? POINTS.saved : 0) + (r.vote === 'more' ? POINTS.more : 0);
    const groups = features(r), reasons = r.reasons ?? [];
    const cut = r.vote !== 'less' ? [] : reasons.length ? reasons.flatMap(x => REASONS[x] ?? []) : Object.keys(groups);
    total += weight;
    for (const [group, keys] of Object.entries(groups)) {
      for (const key of keys) {
        counts[key] = (counts[key] ?? 0) + weight;
        sum[key] = (sum[key] ?? 0) + weight * (good + (cut.includes(group) ? POINTS.less : 0));
      }
    }
  }
  const scores = {}, pairs = Object.keys(sum).filter(k => k.startsWith('pair:'));
  for (const key of Object.keys(sum)) if (!key.startsWith('pair:')) scores[key] = sum[key] / (counts[key] + PRIOR);
  // 記録の少ない組み合わせは、タグ全体の点に近づける
  for (const key of pairs) scores[key] = (sum[key] + PRIOR * scores[parentOf(key)]) / (counts[key] + PRIOR);
  return {scores, counts, sums: sum, total};
}

/** 反応の重み。30日で半分になる。 */
export const weightOf = (at, now) => 0.5 ** (Math.max(0, now - at) / DAY / HALF_LIFE);

const valueOf = (key, scores) => scores[key] ?? (key.startsWith('pair:') ? scores[parentOf(key)] : null) ?? 0;

/** 記事の点。内容 0.7（組み合わせ2、話題1、種類1）と掲載元 0.3。 */
export function scoreOf(groups, scores) {
  const avg = keys => mean(keys.map(k => valueOf(k, scores)));
  const parts = [[avg(groups.pair.length ? groups.pair : groups.tag), 2], [avg(groups.topic), 1], [avg(groups.kind), 1]].filter(([v]) => v != null);
  const content = parts.length ? parts.reduce((a, [v, w]) => a + v * w, 0) / parts.reduce((a, [, w]) => a + w, 0) : 0;
  return 0.7 * content + 0.3 * valueOf(groups.source[0], scores);
}

/** 点の対象の名前を、画面に出す言葉にする。 */
export function labelOf(key) {
  const name = key.slice(key.indexOf(':') + 1);
  return key.startsWith('pair:') ? name.split('|').map(s => `「${s}」`).join('の') : key.startsWith('source:') ? name : `「${name}」`;
}

/** 並べた理由。点はタグ全体から借りることがあるので、実際によい反応をした対象だけを理由にする。 */
function whyOf(groups, scores, sums) {
  const [key, value] = [...groups.pair, ...groups.topic, ...groups.source, ...groups.tag].filter(k => sums[k] > 0)
    .map(k => [k, valueOf(k, scores)]).sort((a, b) => b[1] - a[1])[0] ?? [];
  return value >= 0.15 ? `${labelOf(key)}の記事への反応がよいため` : '';
}

/**
 * 「おすすめ」の並びを [{entry, why}] で返す。
 * 点の高い順に並べ、5件に1件は、記録の少ない話題の記事を入れる。
 */
export function recommend(entries, {scores, counts, sums, total}, {now = Date.now(), skip = () => false} = {}) {
  const pool = entries.filter(e => !skip(e) && now - Date.parse(e.added) < RECENT * DAY).map(entry => {
    const groups = ofEntry(entry), age = Math.max(0, now - Date.parse(entry.added)) / DAY;
    return {entry, groups, value: scoreOf(groups, scores) - FADE * age,
      known: mean([...groups.topic, ...groups.pair, ...groups.tag].map(k => counts[k] ?? 0))};
  });
  const best = [...pool].sort((a, b) => b.value - a.value), rare = [...pool].sort((a, b) => a.known - b.known);
  const used = new Set(), next = list => list.find(x => !used.has(x));
  const enough = total >= ENOUGH, list = [];
  for (let i = 1; i <= pool.length; i++) {
    const explore = enough && i % EXPLORE === 0, x = next(explore ? rare : best);
    used.add(x);
    list.push({entry: x.entry, why: explore ? 'いつもと違う話題' : whyOf(x.groups, scores, sums)});
  }
  return {list, enough};
}

/** 好みの上位と下位を [{label, value}] で返す。設定画面に出す。 */
export function summary({scores, sums}, size = 5) {
  const rows = Object.entries(scores).filter(([k]) => !k.startsWith('tag:') && !k.startsWith('kind:') && sums[k] !== 0)
    .map(([k, value]) => ({label: labelOf(k), value, sum: sums[k]})).sort((a, b) => b.value - a.value);
  return {liked: rows.filter(r => r.value >= 0.15 && r.sum > 0).slice(0, size), disliked: rows.filter(r => r.value <= -0.15 && r.sum < 0).reverse().slice(0, size)};
}

/** GitHub に送る内容。点と量だけで、記事の題名や、どれを読んだかは含めない。 */
export function preferences({scores, counts}) {
  const round = (values, digits) => Object.fromEntries(Object.entries(values).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, Number(v.toFixed(digits))]));
  return {version: 1, scores: round(scores, 3), counts: round(counts, 1)};
}
