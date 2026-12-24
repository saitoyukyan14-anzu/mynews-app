// 画面の切り替えと、記事の更新。

import {filterEntries, isStale, keepOrder, pageList, sortEntries, tagsByCount, timeLabel} from './logic.js';
import {createPager} from './pager.js';
import {browserCache, createSource} from './source.js';
import {createState} from './state.js';
import {articleHref, notice, pageButtons, reader, row, settings} from './view.js';

const REPO = 'mynews-data';
const REFRESH_AFTER = 10 * 60 * 1000;
const PREFETCH = 20;
const PULL = 80;

const isDev = ['localhost', '127.0.0.1'].includes(location.hostname);
// GitHub Pages では「持ち主.github.io」から配信されるので、記事の持ち主も同じになる
const api = isDev
  ? `${location.origin}/api/repos/local/${REPO}/contents`
  : `https://api.github.com/repos/${location.hostname.split('.')[0]}/${REPO}/contents`;

const MESSAGES = {
  auth: 'トークンが正しくないか、期限が切れています。',
  missing: `記事の保存先が見つかりません。トークンの対象に ${REPO} を選んだか確認してください。`,
  limit: 'GitHub に接続を断られました。トークンの権限を確認するか、1時間ほどたってから試してください。',
  offline: 'GitHub に接続できません。通信の状態を確認してください。',
  server: 'GitHub から記事を読み取れませんでした。しばらくたってから試してください。',
};
const messageOf = error => MESSAGES[error?.kind] ?? '記事を読み込めませんでした。もう一度試してください。';

const $ = id => document.getElementById(id);
const state = createState(localStorage);
const cache = browserCache();
const makeSource = token => createSource({api, token, cache});

let source = state.token ? makeSource(state.token) : null;
let entries = [];         // 画面に出している記事
let months = [];          // 記事のある月（新しい順）
const loadedMonths = new Set();
let updated = null;
let problem = null;       // 最後の更新で起きた問題
let tags = [];            // ページに並べるタグの順
let pages = pageList(tags);
let pending = null;       // 読んでいる途中に届いた、まだ画面に出していない一覧
let refreshing = null;
let lastRefresh = 0;
let fromTimeline = false;
let shown = 'none';

const merge = (...lists) => sortEntries(new Map(lists.flat().map(e => [e.id, e])).values());
const rowOf = e => row(e, {read: state.isRead(e.id), saved: state.isSaved(e.id)});
/** 同じ記事が複数のページに並ぶので、すべての行に同じ変更をする。 */
const eachRow = (id, change) => $('pager').querySelectorAll(`a[href="${CSS.escape(articleHref(id))}"]`).forEach(change);

/* ---- タイムライン ---- */

function drawStatus(text) {
  const stale = updated && isStale(updated);
  $('status').textContent = text ??
    (problem ? `${messageOf(problem)}${entries.length ? '保存済みの記事を表示しています。' : ''}` :
     stale ? `最終更新は${timeLabel(updated)}です。毎日の記事の取得が止まっている可能性があります。` :
     updated ? `${timeLabel(updated)} 更新` : '');
  $('status').classList.toggle('warn', !text && Boolean(problem || stale));
}

/** ページのボタンを描き、表示中のボタンが見える位置まで動かす。 */
function drawTabs() {
  const box = $('filters'), left = box.scrollLeft;
  box.replaceChildren(...pageButtons(pages, pager.current, key => pager.go(key)));
  box.scrollLeft = left;
  const tab = box.querySelector('[aria-pressed=true]');
  box.scrollTo({left: tab.offsetLeft - (box.clientWidth - tab.offsetWidth) / 2, behavior: 'smooth'});
}

const EMPTY = {
  all: 'まだ記事がありません。次の更新で届きます。',
  unread: '未読の記事はありません。',
  saved: '保存した記事はありません。記事の右上の「保存」を押すと、ここに並びます。',
  tag: 'この属性の記事はありません。',
};
const nextMonth = key => key === 'saved' ? undefined : months.find(m => !loadedMonths.has(m));

const problemNotice = () => problem.kind === 'auth' || problem.kind === 'missing'
  ? notice(messageOf(problem), '設定を開く', () => { location.hash = '#settings'; })
  : notice(messageOf(problem), 'もう一度読み込む', refresh);

const pager = createPager($('pager'), {
  start: 'all',
  render(key) {
    const {filter} = pages.find(p => p.key === key);
    if (!entries.length && filter.kind !== 'saved') {
      if (problem) return [problemNotice()];
      if (!updated) return [];  // 最初の読み込みの途中
    }
    const items = filterEntries(entries, filter, state);
    return items.length || nextMonth(key) ? items.map(rowOf) : [notice(EMPTY[filter.kind])];
  },
  onChange: drawTabs,
  onSettle: watchEnd,
});

function drawTimeline() {
  drawStatus();
  tags = keepOrder(tags, tagsByCount(entries));
  pages = pageList(tags);
  pager.setPages(pages);
  pager.redraw();
  drawTabs();
  $('fresh').hidden = !pending;
  watchEnd();
}

/** 読み込んだ索引の情報を記録する。画面はまだ変えない。 */
function accept(result) {
  updated = result.updated;
  months = result.months;
  result.loaded.forEach(m => loadedMonths.add(m));
  state.updateSaved(result.entries);
}

function apply(result) {
  entries = merge(entries, result.entries);
  pending = null;
  drawTimeline();
}

/** 新しい一覧を読む。読んでいる途中なら、画面は動かさずに知らせるだけにする。 */
function refresh() {
  refreshing ??= (async () => {
    drawStatus('読み込んでいます');
    try {
      if (!entries.length) {
        const cached = await source.cachedIndex().catch(() => null);
        if (cached?.entries.length) {
          accept(cached);
          apply(cached);
          drawStatus('新しい記事を確認しています');
        }
      }
      const result = await source.index();
      problem = result.error;
      accept(result);
      const known = new Set(entries.map(e => e.id));
      const count = result.entries.filter(e => !known.has(e.id)).length;
      const reading = shown === 'reader' || pager.page.node.scrollTop > 200;
      if (!entries.length || !reading) {
        apply(result);
      } else if (count) {
        pending = result;
        $('fresh').textContent = `新しい記事 ${count}件`;
        $('fresh').hidden = false;
        drawStatus();
      } else {
        entries = merge(entries, result.entries);
        drawStatus();
      }
      if (!problem) {
        lastRefresh = Date.now();
        const latest = merge(entries, result.entries).slice(0, PREFETCH);
        source.prefetch([...latest, ...state.savedEntries()]).then(() => source.trim(state.savedIds())).catch(() => {});
      }
    } catch (error) {
      problem = error;
      if (entries.length) drawStatus();
      else {
        drawStatus('');
        pager.redraw();
      }
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

let endWatcher = null;

/** 表示中のページの終わりが近づいたら、前の月の記事を読む。 */
function watchEnd() {
  endWatcher?.disconnect();
  const {node, end} = pager.page;
  end.replaceChildren();
  if (!nextMonth(pager.current)) return;
  endWatcher = new IntersectionObserver(([hit]) => {
    if (hit.isIntersecting && shown === 'timeline') loadOlder(end);
  }, {root: node, rootMargin: '600px 0px'});
  endWatcher.observe(end);
}

let loadingOlder = false;

async function loadOlder(end) {
  const month = nextMonth(pager.current);
  if (!month || loadingOlder) return;
  loadingOlder = true;
  endWatcher.disconnect();
  end.textContent = '前の月の記事を読み込んでいます';
  try {
    const older = await source.month(month);
    loadedMonths.add(month);
    state.updateSaved(older);
    entries = merge(entries, older);
    loadingOlder = false;
    drawTimeline();
  } catch (error) {
    loadingOlder = false;
    end.replaceChildren(notice(messageOf(error), 'もう一度読み込む', watchEnd));
  }
}

/* ---- 画面の切り替え ---- */

function show(name) {
  if (shown === 'timeline' && name !== 'timeline') pager.hide();
  shown = name;
  for (const id of ['timeline', 'reader', 'settings']) $(id).hidden = id !== name;
}

const goBack = () => fromTimeline ? history.back() : location.replace('#');

async function openArticle(id) {
  const find = () => entries.find(e => e.id === id) ?? pending?.entries.find(e => e.id === id) ??
    state.savedEntries().find(e => e.id === id);
  let entry = find();
  if (!entry) {
    // 記事を開いたまま起動し直した場合。通信を待たずに、保存済みの一覧から探す
    const cached = await source.cachedIndex().catch(() => null);
    entry = cached?.entries.find(e => e.id === id);
  }
  if (!entry) {
    await refresh();
    entry = find();
    if (!entry && location.hash === `#a/${id}`) return location.replace('#');
  }
  if (location.hash !== `#a/${id}`) return;
  const page = reader(entry, {
    saved: state.isSaved(id), onBack: goBack,
    onToggleSave() {
      const on = state.toggleSaved(entry);
      eachRow(id, node => node.replaceWith(rowOf(entry)));
      pager.invalidate('saved');
      return on;
    },
  });
  show('reader');
  $('reader').replaceChildren(page.node);
  scrollTo(0, 0);
  const load = async () => {
    try {
      page.fill(await source.article(entry));
      if (!page.node.isConnected) return;
      state.markRead(id);
      eachRow(id, node => node.classList.add('read'));
      pager.invalidate('unread');
    } catch (error) {
      page.fail(messageOf(error), load);
    }
  };
  await load();
}

function openSettings() {
  const hasToken = Boolean(state.token);
  show('settings');
  $('settings').replaceChildren(settings({
    hasToken,
    needsInstall: navigator.standalone === false,
    onBack: hasToken ? goBack : null,
    async onSubmit(token) {
      if (!/^[\x21-\x7e]+$/.test(token)) return 'トークンに使えない文字が入っています。コピーし直してください。';
      const candidate = makeSource(token);
      try {
        const {error} = await candidate.index(1);
        if (error) return messageOf(error);
      } catch (error) {
        return messageOf(error);
      }
      if (!state.setToken(token)) return 'トークンをこの iPhone に保存できませんでした。空き容量を確認してください。';
      source = candidate;
      problem = null;
      location.replace('#');
      if (shown === 'settings') route();
      await refresh();
      return null;
    },
    // 読み込みの途中でも確実に止まるように、開き直す。保存した本文は、開いたときに消す
    onClear: hasToken ? () => { state.clearToken(); location.reload(); } : null,
  }));
  scrollTo(0, 0);
}

function route() {
  const hash = location.hash;
  if (!source || hash === '#settings') return openSettings();
  if (hash.startsWith('#a/')) return openArticle(hash.slice(3));
  const first = shown !== 'timeline';
  show('timeline');
  if (first) {
    scrollTo(0, 0);
    pager.show();
    drawTabs();
    watchEnd();
  }
  if (!lastRefresh) refresh();
}

/* ---- 操作 ---- */

// 下に引いて更新
let pullFrom = null, pullSide = 0;
addEventListener('touchstart', e => {
  pullFrom = shown === 'timeline' && pager.page.node.scrollTop <= 0 ? e.touches[0].clientY : null;
  pullSide = e.touches[0].clientX;
}, {passive: true});
addEventListener('touchmove', e => {
  if (pullFrom == null || refreshing) return;
  const distance = e.touches[0].clientY - pullFrom;
  if (Math.abs(e.touches[0].clientX - pullSide) > Math.max(10, Math.abs(distance))) {  // 横に動かしている
    pullFrom = null;
    return drawStatus();
  }
  if (distance > PULL) drawStatus('指を離すと更新します');
  else if (distance > 20) drawStatus('下に引くと更新します');
}, {passive: true});
addEventListener('touchend', e => {
  if (pullFrom == null || refreshing) return;
  const distance = e.changedTouches[0].clientY - pullFrom;
  pullFrom = null;
  if (distance > PULL) refresh(); else drawStatus();
}, {passive: true});

addEventListener('touchcancel', () => {
  if (pullFrom != null && !refreshing) drawStatus();
  pullFrom = null;
}, {passive: true});

$('fresh').onclick = () => { if (pending) apply(pending); pager.toTop(); };
$('open-settings').onclick = () => { location.hash = '#settings'; };
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && source && Date.now() - lastRefresh > REFRESH_AFTER) refresh();
});
addEventListener('hashchange', e => {
  fromTimeline = !new URL(e.oldURL).hash.slice(1);
  route();
});

history.scrollRestoration = 'manual';
pager.setPages(pages);
if (!source) cache.clear().catch(() => {});
route();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
