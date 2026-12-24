// 左右にスワイプして移動するページ。縦のスクロールの位置は、ページごとに別に持つ。

import {pageAt} from './logic.js';
import {el} from './view.js';

const SETTLE = 120;  // 動きが止まったとみなすまでの時間（ミリ秒）
const AHEAD = 2;     // 続けてスワイプしても空のページが見えないように、先に描いておくページの数

/**
 * box の中にページを横に並べる。
 * render(key) は、ページに並べる要素の配列を返す。
 * onChange() は表示中のページが変わったとき、onSettle() は動きが止まったときに呼ばれる。
 */
export function createPager(box, {start, render, onChange, onSettle}) {
  const pages = new Map();
  let current = start;
  let width = 0;
  let timer = 0;

  const keys = () => [...pages.keys()];
  const near = () => {
    const all = keys(), i = all.indexOf(current);
    return all.filter((_, n) => n !== i && Math.abs(n - i) <= AHEAD);
  };

  const outdated = key => !pages.get(key).drawn || pages.get(key).stale;

  function fill(key) {
    const page = pages.get(key);
    page.drawn = true;
    page.stale = false;
    page.list.replaceChildren(...render(key));
  }

  /**
   * 動きが止まってから、近くのページを描く。
   * 動いている間にページの中を変えると、行き過ぎることや、見えている記事が消えることがあるため。
   */
  function settle() {
    for (const [key, page] of pages) page.node.inert = key !== current;
    if (!pages.get(current).drawn) fill(current);
    for (const key of near()) if (outdated(key)) fill(key);
    onSettle();
  }

  function place() {
    width = box.clientWidth;
    box.scrollTo({left: keys().indexOf(current) * width, behavior: 'instant'});
  }

  box.addEventListener('scroll', () => {
    if (!box.clientWidth) return;
    const key = keys()[pageAt(box.scrollLeft, box.clientWidth, pages.size)];
    if (key !== current) {
      current = key;
      onChange();
    }
    clearTimeout(timer);
    timer = setTimeout(settle, SETTLE);
  }, {passive: true});
  addEventListener('resize', () => { if (box.clientWidth && box.clientWidth !== width) place(); });

  return {
    get current() { return current; },
    /** 表示中のページの {node, list, end}。 */
    get page() { return pages.get(current); },

    /** ページを増やす。並びは変えず、新しいものを最後に加える。defs は [{key, label}]。 */
    setPages(defs) {
      for (const {key, label} of defs) {
        if (pages.has(key)) continue;
        const list = el('div'), end = el('div', {className: 'end'});
        const node = el('section', {className: 'page', 'aria-label': label, inert: key !== current}, list, end);
        pages.set(key, {node, list, end, top: 0, drawn: false, stale: false});
        box.append(node);
      }
    },
    /** 記事の一覧が変わったので、表示中と近くのページを描き直し、残りは近づいたときに描く。 */
    redraw() {
      for (const page of pages.values()) page.drawn = false;
      for (const key of [current, ...near()]) fill(key);
    },
    /** 既読や保存が変わったページ。表示中なら、ほかのページに移動するまで描き直さない。 */
    invalidate(key) {
      pages.get(key).stale = true;
      if (box.clientWidth === 0) settle();
    },
    go(key) {
      const all = keys(), to = all.indexOf(key), distance = Math.abs(to - all.indexOf(current));
      if (!distance) return this.toTop();
      const smooth = distance === 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (outdated(key)) fill(key);
      box.scrollTo({left: to * box.clientWidth, behavior: smooth ? 'smooth' : 'instant'});
    },
    toTop() { pages.get(current).node.scrollTop = 0; },
    // 画面から隠すとスクロールの位置が失われるので、隠す前に覚えて、出したあとに戻す
    hide() { for (const page of pages.values()) page.top = page.node.scrollTop; },
    show() {
      place();
      for (const page of pages.values()) page.node.scrollTop = page.top;
    },
  };
}
