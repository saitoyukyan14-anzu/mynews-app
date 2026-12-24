// iPhone の中に残す記録（トークン、既読、保存した記事、記事への反応、送った質問や感想と返事）。

import {messageId, monthOf} from './logic.js';

const MAX_READ = 5000;
const MAX_MESSAGES = 200;
const MAX_DRAFTS = 20;
const KEEP_REACTIONS = 120 * 24 * 60 * 60 * 1000;

export function createState(storage) {
  const read = (key, fallback) => {
    try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; }
  };
  const write = (key, value) => {
    try { storage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  };
  const readIds = new Set(read('mynews.read', []));
  const saved = new Map(read('mynews.saved', []).map(e => [e.id, e]));
  const reactions = new Map(Object.entries(read('mynews.reactions', {})));
  let messages = read('mynews.messages', []);   // 古い順。{id, at, entry, text, sent, reply, seen}
  const drafts = new Map(read('mynews.drafts', []));
  const saveMessages = () => write('mynews.messages', messages);

  /** 反応を記録する。記事のタグなども残し、古い月の索引を読まなくても点を計算できるようにする。 */
  function react(entry, change, now = Date.now()) {
    const old = reactions.get(entry.id);
    reactions.set(entry.id, {...old, tags: entry.tags, kind: entry.kind, topics: entry.topics, source: entry.source.name, at: now, ...change});
    for (const [id, r] of reactions) if (now - r.at > KEEP_REACTIONS) reactions.delete(id);
    write('mynews.reactions', Object.fromEntries(reactions));
  }

  return {
    get token() { return read('mynews.token', ''); },
    setToken(token) { return write('mynews.token', token); },
    clearToken() { storage.removeItem('mynews.token'); },

    get feedbackToken() { return read('mynews.feedbackToken', ''); },
    setFeedbackToken(token) { return write('mynews.feedbackToken', token); },
    clearFeedbackToken() { storage.removeItem('mynews.feedbackToken'); storage.removeItem('mynews.sent'); },
    /** 最後に送った好みの点。{at, body} */
    get sent() { return read('mynews.sent', null); },
    setSent(sent) { write('mynews.sent', sent); },

    isShown: id => reactions.has(id),
    markShown(entry, now) { if (!reactions.has(entry.id)) react(entry, {}, now); },
    markFinished(entry, now) { if (!reactions.get(entry.id)?.finished) react(entry, {finished: true}, now); },
    /** vote は 'more'、'less'、null（取り消し）。reasons は 'kind'、'topic'、'source' の一部。 */
    setVote(entry, vote, reasons = [], now = undefined) { react(entry, {vote, reasons: vote === 'less' ? reasons : []}, now); },
    voteOf(id) { const r = reactions.get(id); return {vote: r?.vote ?? null, reasons: r?.reasons ?? []}; },
    /** level は 'hard'、'easy'、null（取り消し）。reasons は 'terms'、'explain'、'amount' の一部。 */
    setLevel(entry, level, reasons = [], now = undefined) { react(entry, {level, hard: level === 'hard' ? reasons : []}, now); },
    levelOf(id) { const r = reactions.get(id); return {vote: r?.level ?? null, reasons: r?.hard ?? []}; },
    /** 説明を開いた用語を記録する。 */
    addWord(entry, word, now) {
      const words = reactions.get(entry.id)?.words ?? [];
      if (!words.includes(word)) react(entry, {words: [...words, word]}, now);
    },
    reactions: () => [...reactions].map(([id, r]) => ({...r, saved: saved.has(id)})),
    clearReactions() { reactions.clear(); storage.removeItem('mynews.reactions'); },

    /** 質問や感想を記録する。送るのは別に行う。記録できなかった場合は null を返す。 */
    addMessage(entry, text, now = new Date()) {
      const {cover, ...rest} = entry;   // 図の表紙は大きいので残さない
      const message = {id: messageId(now), at: now.getTime(), entry: cover?.svg ? rest : entry, text, sent: false, reply: null, seen: false};
      const before = messages, old = messages.length >= MAX_MESSAGES ? messages.find(m => m.reply && m.seen) : null;
      messages = [...messages.filter(m => m !== old), message];
      if (saveMessages()) return message;
      messages = before;
      return null;
    },
    messagesOf: id => messages.filter(m => m.entry.id === id),
    unsentMessages: () => messages.filter(m => !m.sent),
    markSent(id) { for (const m of messages) if (m.id === id) m.sent = true; saveMessages(); },
    /** 返事を待っている質問や感想を送った月。 */
    waitingMonths: () => [...new Set(messages.filter(m => m.sent && !m.reply).map(m => monthOf(m.id)))],
    /** 届いた返事を記録し、増えた件数を返す。 */
    addReplies(replies) {
      const answered = messages.filter(m => !m.reply && Array.isArray(replies[m.id]?.blocks));
      for (const m of answered) Object.assign(m, {sent: true, reply: replies[m.id]});
      if (answered.length) saveMessages();
      return answered.length;
    },
    /** まだ見ていない返事のある記事の id。 */
    newReplies: () => new Set(messages.filter(m => m.reply && !m.seen).map(m => m.entry.id)),
    markRepliesSeen(id) {
      const fresh = messages.filter(m => m.entry.id === id && m.reply && !m.seen);
      for (const m of fresh) m.seen = true;
      if (fresh.length) saveMessages();
    },
    /** 質問や感想を送った記事を、最後にやりとりした順に返す。 */
    messageEntries() {
      const last = new Map();
      for (const m of messages) last.set(m.entry.id, {entry: m.entry, at: Math.max(last.get(m.entry.id)?.at ?? 0, m.at, Date.parse(m.reply?.at) || 0)});
      return [...last.values()].sort((a, b) => b.at - a.at).map(x => x.entry);
    },
    draftOf: id => drafts.get(id) ?? '',
    /** 書きかけの文章を残す。 */
    setDraft(id, text) {
      drafts.delete(id);
      if (text.trim()) drafts.set(id, text);
      for (const old of drafts.keys()) { if (drafts.size <= MAX_DRAFTS) break; drafts.delete(old); }
      write('mynews.drafts', [...drafts]);
    },

    isRead: id => readIds.has(id),
    markRead(id) {
      if (readIds.has(id)) return;
      readIds.add(id);
      for (const old of readIds) { if (readIds.size <= MAX_READ) break; readIds.delete(old); }
      write('mynews.read', [...readIds]);
    },

    // 古い月の索引を読まなくても一覧に出せるように、見出しなども一緒に残す
    isSaved: id => saved.has(id),
    savedEntries: () => [...saved.values()],
    savedIds: () => new Set(saved.keys()),
    /** 記事が直されていたら、保存した見出しと rev も新しくする。 */
    updateSaved(entries) {
      const changed = entries.filter(e => saved.has(e.id) && saved.get(e.id).rev !== e.rev);
      if (!changed.length) return;
      for (const e of changed) saved.set(e.id, e);
      write('mynews.saved', [...saved.values()]);
    },
    /** 保存と解除を切り替え、切り替えたあとの状態を返す。 */
    toggleSaved(entry) {
      if (!saved.delete(entry.id)) saved.set(entry.id, entry);
      if (!write('mynews.saved', [...saved.values()])) {
        if (!saved.delete(entry.id)) saved.set(entry.id, entry);
      } else react(entry, {});
      return saved.has(entry.id);
    },
  };
}
