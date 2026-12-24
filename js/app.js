// 画面の切り替えと、記事の更新。

import {filterEntries, isStale, keepOrder, pageList, sortEntries, tagsByCount, timeLabel} from './logic.js';
import {sendMessage, sendPreferences} from './feedback.js';
import {levels} from './level.js';
import {createPager} from './pager.js';
import {browserCache, createSource} from './source.js';
import {createState} from './state.js';
import {preferences, recommend, summary, tally} from './taste.js';
import {articleHref, hint, notice, pageButtons, reader, row, settings, tasteSettings} from './view.js';

const REPO = 'mynews-data';
const FEEDBACK_REPO = 'mynews-feedback';
const REFRESH_AFTER = 10 * 60 * 1000;
const SEND_AFTER = 60 * 60 * 1000;   // 好みの点を送る間隔の下限
const LOOK = 1000;                   // 一覧でこの時間見えていたら、表示したとみなす（ミリ秒）
const PREFETCH = 20;
const PULL = 80;

const isDev = ['localhost', '127.0.0.1'].includes(location.hostname);
// GitHub Pages では「持ち主.github.io」から配信されるので、記事の持ち主も同じになる
const contents = repo => isDev
  ? `${location.origin}/api/repos/local/${repo}/contents`
  : `https://api.github.com/repos/${location.hostname.split('.')[0]}/${repo}/contents`;
const api = contents(REPO);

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
const looking = new Map();
/** 一覧で1秒以上、半分以上見えた記事を「表示した」と記録する。好みの点は、表示した件数との割合で決めるため。 */
const looker = new IntersectionObserver(hits => {
  for (const {target, intersectionRatio} of hits) {
    clearTimeout(looking.get(target)?.timer);
    const entry = looking.get(target)?.entry;
    if (intersectionRatio < 0.5 || !entry) continue;
    looking.get(target).timer = setTimeout(() => {
      looker.unobserve(target);
      looking.delete(target);
      if (target.isConnected && shown === 'timeline') state.markShown(entry);
    }, LOOK);
  }
}, {threshold: 0.5});

/** 描き直して画面から外れた行を手放す。 */
function forgetRows() {
  for (const [node, {timer}] of looking) {
    if (node.isConnected) continue;
    clearTimeout(timer);
    looker.unobserve(node);
    looking.delete(node);
  }
}

function rowOf(e, why) {
  const node = row(e, {read: state.isRead(e.id), saved: state.isSaved(e.id), why});
  if (!state.isShown(e.id)) {
    looking.set(node, {entry: e});
    looker.observe(node);
  }
  return node;
}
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
  replies: '記事の終わりの欄から、Claude に質問や感想を送れます。送った記事と返事が、ここに並びます。',
  recommend: '直近2週間の記事はすべて読みました。新しい記事が届くと、好みに近い順に並びます。',
};
const nextMonth = key => ['replies', 'saved', 'recommend'].includes(key) ? undefined : months.find(m => !loadedMonths.has(m));

const problemNotice = () => problem.kind === 'auth' || problem.kind === 'missing'
  ? notice(messageOf(problem), '設定を開く', () => { location.hash = '#settings'; })
  : notice(messageOf(problem), 'もう一度読み込む', refresh);

/** 「おすすめ」の並び。読んだ記事と「減らしたい」を押した記事は出さない。 */
function recommended() {
  const {list, enough} = recommend(entries, tally(state.reactions()), {skip: e => state.isRead(e.id) || state.voteOf(e.id).vote === 'less'});
  if (!list.length) return [notice(EMPTY.recommend)];
  return [...(enough ? [] : [hint('好みの記録がまだ少ないので、新しい順に近い並びです。')]), ...list.map(({entry, why}) => rowOf(entry, why))];
}

/** 質問や感想を送った記事の一覧。 */
function talked() {
  const fresh = state.newReplies(), list = state.messageEntries();
  if (!list.length) return [notice(EMPTY.replies)];
  return list.map(old => {
    const all = state.messagesOf(old.id);
    return rowOf(entries.find(e => e.id === old.id) ?? old, fresh.has(old.id) ? '新しい返事が届いています' :
      all.some(m => !m.sent) ? 'まだ送れていません' : all.some(m => !m.reply) ? '返事を待っています' : '');
  });
}

const pager = createPager($('pager'), {
  start: 'all',
  render(key) {
    forgetRows();
    const {filter} = pages.find(p => p.key === key);
    if (filter.kind === 'replies') return talked();
    if (!entries.length && filter.kind !== 'saved') {
      if (problem) return [problemNotice()];
      if (!updated) return [];  // 最初の読み込みの途中
    }
    if (filter.kind === 'recommend') return recommended();
    const items = filterEntries(entries, filter, state);
    return items.length || nextMonth(key) ? items.map(e => rowOf(e)) : [notice(EMPTY[filter.kind])];
  },
  onChange: drawTabs,
  onSettle: watchEnd,
});

/** 新しい返事の件数を、画面の上に出す。 */
function drawReplies() {
  const count = state.newReplies().size;
  $('open-replies').hidden = !count;
  $('open-replies').textContent = `返事 ${count}件`;
}

function drawTimeline() {
  drawStatus();
  drawReplies();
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
        sendMessages().then(sendTasteIfChanged);
        loadReplies();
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
    state.savedEntries().find(e => e.id === id) ?? state.messageEntries().find(e => e.id === id);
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
    saved: state.isSaved(id), taste: state.voteOf(id), level: state.levelOf(id), onBack: goBack,
    hasNewReply: state.newReplies().has(id),
    conversation: {
      threads: () => state.messagesOf(id).map(m => ({text: m.text, reply: m.reply, fresh: m.reply && !m.seen, state: m.sent ? '返事を待っています' : unsentReason()})),
      draft: state.draftOf(id),
      onDraft(text) { state.setDraft(id, text); },
      onSend(text) {
        if (!state.addMessage(entry, text)) return 'この iPhone に保存できませんでした。空き容量を確認してください。';
        state.setDraft(id, '');
        sendMessages();
        page.talk.draw();
        return null;
      },
    },
    onLevel(level, reasons) { state.setLevel(entry, level, reasons); },
    onLook(word) { state.addWord(entry, word); },
    onVote(vote, reasons) {
      state.setVote(entry, vote, reasons);
      pager.invalidate('recommend');
    },
    onToggleSave() {
      const on = state.toggleSaved(entry);
      eachRow(id, node => node.replaceWith(rowOf(entry, node.querySelector('.why')?.textContent)));
      pager.invalidate('saved');
      pager.invalidate('recommend');
      return on;
    },
  });
  show('reader');
  opened = {id, page};
  $('reader').replaceChildren(page.node);
  scrollTo(0, 0);
  const load = async () => {
    try {
      page.fill(await source.article(entry));
      if (!page.node.isConnected) return;
      state.markRead(id);
      watchReplies();
      eachRow(id, node => node.classList.add('read'));
      pager.invalidate('unread');
      pager.invalidate('recommend');
      watchFinish(entry, page.end);
    } catch (error) {
      page.fail(messageOf(error), load);
    }
  };
  await load();
}

let replyWatcher = null;

/** 開いている記事で、質問と感想の欄まで動かしたら、返事を見たことにする。 */
function watchReplies() {
  replyWatcher?.disconnect();
  const {id, page} = opened;
  if (!state.newReplies().has(id)) return;
  replyWatcher = new IntersectionObserver(([hit]) => {
    if (!hit.isIntersecting) return;
    replyWatcher.disconnect();
    state.markRepliesSeen(id);
    drawReplies();
    pager.invalidate('replies');
  });
  replyWatcher.observe(page.talk.node);
}

/** 本文の終わりまで表示し、読了の目安の4分の1（最低15秒）以上たったら、最後まで読んだと記録する。 */
function watchFinish(entry, end) {
  const start = Date.now(), need = Math.max(15, entry.minutes * 15) * 1000;
  const watcher = new IntersectionObserver(([hit]) => {
    if (!hit.isIntersecting) return;
    watcher.disconnect();
    setTimeout(() => {
      if (!end.isConnected || location.hash !== `#a/${entry.id}`) return;
      state.markFinished(entry);
      pager.invalidate('recommend');
    }, Math.max(0, start + need - Date.now()));
  });
  watcher.observe(end);
}

/* ---- 好みの点を送る ---- */

const SEND_MESSAGES = {
  auth: 'トークンが正しくないか、期限が切れています。',
  denied: `${FEEDBACK_REPO} に書き込めません。トークンの対象と、Contents の Read and write を確認してください。`,
  offline: 'GitHub に接続できません。通信の状態を確認してください。',
  server: 'GitHub に送れませんでした。しばらくたってから試してください。',
};
let sendProblem = null;

/** 送る内容。好みの点と、難しさの集計。 */
function feedback() {
  const reactions = state.reactions();
  return {...preferences(tally(reactions)), level: levels(reactions)};
}

async function sendTaste(token) {
  const data = feedback(), body = JSON.stringify(data);
  await sendPreferences({url: `${contents(FEEDBACK_REPO)}/preferences.json`, token, data});
  state.setSent({at: Date.now(), body});
}

/** 点が変わっていたら送る。失敗しても記事は読めるので、設定画面にだけ理由を出す。 */
async function sendTasteIfChanged() {
  const token = state.feedbackToken, {at = 0, body} = state.sent ?? {};
  if (!token || Date.now() - at < SEND_AFTER || body === JSON.stringify(feedback())) return;
  try {
    await sendTaste(token);
    sendProblem = null;
  } catch (error) {
    sendProblem = SEND_MESSAGES[error.kind] ?? SEND_MESSAGES.server;
  }
}

/* ---- 質問や感想を送り、返事を読む ---- */

let opened = null;          // 最後に開いた記事の {id, page}
let messageProblem = '';    // 最後に送れなかった理由
let isSending = false;
let sending = Promise.resolve();

const unsentReason = () => !state.feedbackToken
  ? 'まだ送れていません。設定の「届く記事にも反映する」で、送信用のトークンを入力してください。'
  : isSending ? '送っています' : `まだ送れていません。${messageProblem}次に記事を更新するときに送ります。`;

/** 送れていない質問や感想を、古い順に送る。続けて呼ばれても、同じものを同時に送らない。 */
function sendMessages() {
  isSending = true;
  return sending = sending.then(async () => {
    const token = state.feedbackToken, waiting = token ? state.unsentMessages() : [];
    isSending = true;
    messageProblem = '';
    opened?.page.talk.draw();
    try {
      for (const {id, at, entry, text} of waiting) {
        await sendMessage({url: `${contents(FEEDBACK_REPO)}/messages/${id}.json`, token, data: {id, article: entry.id, at: new Date(at).toISOString(), text}});
        state.markSent(id);
      }
    } catch (error) {
      messageProblem = SEND_MESSAGES[error.kind] ?? SEND_MESSAGES.server;
    }
    isSending = false;
    opened?.page.talk.draw();
    redrawTalked();
  });
}

/** 返事を待っているものがあるときだけ、返事を読む。読めなかった場合は、次の更新で読み直す。 */
async function loadReplies() {
  let count = 0;
  for (const month of state.waitingMonths()) count += state.addReplies(await source.replies(month).catch(() => ({})));
  if (!count) return;
  if (shown === 'reader' && opened) {
    opened.page.talk.draw();
    watchReplies();
  }
  drawReplies();
  redrawTalked();
}

/** 「返事」のページを表示中ならすぐに、そうでなければ次に近づいたときに描き直す。 */
function redrawTalked() {
  if (shown === 'timeline' && pager.current === 'replies') pager.redraw(); else pager.invalidate('replies');
}

function tastePart() {
  const reactions = state.reactions(), sent = state.sent;
  return tasteSettings({
    summary: summary(tally(reactions)), count: reactions.length, hasToken: Boolean(state.feedbackToken),
    sent: sendProblem ?? (sent ? `最後に送った時刻：${timeLabel(new Date(sent.at).toISOString())}` : ''),
    async onSubmit(token) {
      if (!TOKEN.test(token)) return BAD_TOKEN;
      try {
        await sendTaste(token);
      } catch (error) {
        return SEND_MESSAGES[error.kind] ?? SEND_MESSAGES.server;
      }
      if (!state.setFeedbackToken(token)) return 'トークンをこの iPhone に保存できませんでした。空き容量を確認してください。';
      sendProblem = null;
      sendMessages();
      openSettings();
      return null;
    },
    onStop() { state.clearFeedbackToken(); sendProblem = null; openSettings(); },
    onClear() { state.clearReactions(); pager.redraw(); openSettings(); },
  });
}

const TOKEN = /^[\x21-\x7e]+$/;
const BAD_TOKEN = 'トークンに使えない文字が入っています。コピーし直してください。';

function openSettings() {
  const hasToken = Boolean(state.token);
  show('settings');
  $('settings').replaceChildren(settings({
    hasToken,
    needsInstall: navigator.standalone === false,
    onBack: hasToken ? goBack : null,
    async onSubmit(token) {
      if (!TOKEN.test(token)) return BAD_TOKEN;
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
    onClear: hasToken ? () => { state.clearToken(); state.clearFeedbackToken(); location.reload(); } : null,
    extra: hasToken ? tastePart() : null,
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
$('open-replies').onclick = () => {
  if (pager.current === 'replies') pager.redraw();
  pager.go('replies');
};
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
