// 記事の難しさへの反応を、送る形に集計する。どう書き方に反映するかは data/tools/level.py が決める。

import {weightOf} from './taste.js';

const MAX_WORDS = 40;

const add = (sums, key, value) => { sums[key] = (sums[key] ?? 0) + value; };
const round = v => Number(v.toFixed(2));

/**
 * 反応の一覧から {topics, reasons, words} を作る。記事の id や題名は含めない。
 * topics は {話題: [読んだ量, 難しかった量, やさしすぎた量]}、words は説明を開いた用語と、その量。
 */
export function levels(reactions, now = Date.now()) {
  // 「constructor」のような用語が、オブジェクトに元からある名前とぶつからないようにする
  const [topics, reasons, words] = [0, 0, 0].map(() => Object.create(null));
  for (const r of reactions) {
    const weight = weightOf(r.at, now);
    for (const word of r.words ?? []) add(words, word, weight);
    if (!r.finished && !r.level) continue;
    for (const topic of r.topics ?? []) {
      const sums = topics[topic] ??= [0, 0, 0];
      sums[0] += weight;
      if (r.level === 'hard') sums[1] += weight;
      if (r.level === 'easy') sums[2] += weight;
    }
    if (r.level === 'hard') for (const reason of r.hard ?? []) add(reasons, reason, weight);
  }
  const rounded = (sums, size) => Object.fromEntries(Object.entries(sums).sort(([, a], [, b]) => b - a).slice(0, size).map(([k, v]) => [k, round(v)]));
  return {topics: Object.fromEntries(Object.entries(topics).map(([k, v]) => [k, v.map(round)])), reasons: rounded(reasons), words: rounded(words, MAX_WORDS)};
}
