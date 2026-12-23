// iPhone の中だけに残す記録（トークン、既読、保存した記事）。

const MAX_READ = 5000;

export function createState(storage) {
  const read = (key, fallback) => {
    try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; }
  };
  const write = (key, value) => {
    try { storage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  };
  const readIds = new Set(read('mynews.read', []));
  const saved = new Map(read('mynews.saved', []).map(e => [e.id, e]));

  return {
    get token() { return read('mynews.token', ''); },
    setToken(token) { return write('mynews.token', token); },
    clearToken() { storage.removeItem('mynews.token'); },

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
      }
      return saved.has(entry.id);
    },
  };
}
