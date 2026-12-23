// 画面の部品。記事の文字列はすべて textContent で入れ、HTML として解釈しない。

import {dayLabel, fieldOf, httpsUrl, phrases, richParts} from './logic.js';

export function el(name, props = {}, ...kids) {
  const node = document.createElement(name);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('aria-') || key === 'role') node.setAttribute(key, value);
    else if (key === 'field') node.dataset.field = value;
    else node[key] = value;
  }
  node.append(...kids.filter(k => k != null && k !== false));
  return node;
}

const rich = text => richParts(text).map(([kind, s]) => kind === 'text' ? s : el(kind, {textContent: s}));
const heading = (name, text) => el(name, {}, ...phrases(text).flatMap((p, i) => i ? [el('wbr'), p] : [p]));
const svgUrl = svg => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
const tagRow = tags => el('div', {className: 'tags'}, ...tags.map(t => el('span', {textContent: t})));
const from = (entry, ...extra) => el('div', {className: 'from'},
  el('b', {textContent: entry.source.name}),
  el('time', {dateTime: entry.source.published, textContent: dayLabel(entry.source.published)}), ...extra);

export const articleHref = id => `#a/${id}`;

/** タイムラインの1件。 */
export function row(entry, {read, saved}) {
  const src = entry.cover?.svg ? svgUrl(entry.cover.svg) : httpsUrl(entry.cover?.url);
  return el('a', {className: `item${read ? ' read' : ''}`, href: articleHref(entry.id), id: `row-${entry.id}`, field: fieldOf(entry.tags[0])},
    from(entry, saved && el('span', {textContent: '保存済み'})),
    heading('h2', entry.title),
    el('p', {textContent: entry.lead}),
    src && el('img', {className: 'cover', loading: 'lazy', decoding: 'async', alt: '', src, onerror() { this.remove(); }}),
    tagRow(entry.tags));
}

function figure(b) {
  const caption = el('figcaption', {}, b.caption ?? '');
  const pan = el('div', {className: 'pan'});
  const src = b.type === 'diagram' ? svgUrl(b.svg) : httpsUrl(b.url);
  pan.append(el('img', {
    alt: b.alt ?? '', decoding: 'async', src: src ?? '',
    onload() {
      if (this.naturalWidth <= this.naturalHeight * 2.2) return;
      pan.classList.add('wide');
      pan.tabIndex = 0;
      caption.prepend('横に動かすと全体を見られます。');
    },
    onerror() { this.replaceWith(el('div', {className: 'broken', textContent: '画像を読み込めませんでした。元の記事で見られます。'})); },
  }));
  if (b.credit) caption.append(el('cite', {textContent: `画像の出典：${b.credit}`}));
  return el('figure', {}, pan, caption);
}

function block(b) {
  switch (b.type) {
    case 'text': return el('p', {}, ...rich(b.text));
    case 'heading': return heading('h2', b.text);
    case 'list': return el('ul', {className: 'plain'}, ...b.items.map(i => el('li', {}, ...rich(i))));
    case 'code': return el('pre', {}, el('code', {textContent: b.text}));
    case 'image': case 'diagram': return figure(b);
    default: return null;
  }
}

function originLink(source) {
  const url = httpsUrl(source.url);
  const name = source.author && source.author !== source.name ? `${source.name}（${source.author}）` : source.name;
  return url && el('a', {className: 'origin', href: url, target: '_blank', rel: 'noopener noreferrer'},
    el('b', {textContent: '元の記事を読む'}), el('span', {textContent: name}), el('span', {textContent: url}));
}

/** 記事の画面。本文を読み込む前に見出しだけを出し、fill か fail で続きを入れる。 */
export function reader(entry, {saved, onBack, onToggleSave}) {
  const save = el('button', {type: 'button', onclick() { showSaved(onToggleSave()); }});
  const showSaved = on => {
    save.textContent = on ? '保存済み' : '保存';
    save.setAttribute('aria-pressed', String(on));
  };
  showSaved(saved);
  const body = el('div', {}, el('p', {className: 'note', role: 'status', textContent: '読み込んでいます'}));
  const node = el('div', {field: fieldOf(entry.tags[0])},
    el('div', {className: 'bar'}, el('button', {type: 'button', textContent: '戻る', onclick: onBack}), save),
    el('article', {},
      from(entry, el('span', {textContent: `約${entry.minutes}分`})),
      heading('h1', entry.title), tagRow(entry.tags), body, originLink(entry.source)));
  return {
    node,
    fill(article) {
      body.replaceChildren(
        el('ul', {className: 'summary'}, ...article.summary.map(s => el('li', {textContent: s}))),
        ...article.blocks.map(block).filter(Boolean),
        ...(article.terms.length ? [el('dl', {className: 'terms'},
          ...article.terms.flatMap(t => [el('dt', {textContent: t.term}), el('dd', {textContent: t.desc})]))] : []));
    },
    fail(message, onRetry) {
      body.replaceChildren(notice(message, 'もう一度読み込む', onRetry));
    },
  };
}

export function notice(message, label, onclick) {
  return el('div', {className: 'notice', role: 'status'}, el('p', {textContent: message}),
    label && el('button', {type: 'button', className: 'main', textContent: label, onclick}));
}

/** 絞り込みのボタン。filters は [{label, filter, field}]。 */
export function filterButtons(filters, isCurrent, onPick) {
  return filters.map(f => el('button', {
    type: 'button', textContent: f.label, field: f.field, 'aria-pressed': String(isCurrent(f.filter)),
    onclick: () => onPick(f.filter),
  }));
}

/** トークンの設定画面。onSubmit は、失敗した理由の文字列か null を返す。 */
export function settings({hasToken, needsInstall, onSubmit, onBack, onClear}) {
  const input = el('input', {
    id: 'token', type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, required: true,
    placeholder: 'github_pat_…',
  });
  const status = el('p', {className: 'message', role: 'alert'});
  const submit = el('button', {type: 'submit', className: 'main', textContent: '記事を読み込む'});
  const link = 'https://github.com/settings/personal-access-tokens/new?' + new URLSearchParams({
    name: 'AI news reader', description: 'Read-only access to mynews-data', expires_in: '366', contents: 'read',
  });
  const form = el('form', {
    async onsubmit(event) {
      event.preventDefault();
      submit.disabled = true;
      status.textContent = '接続を確認しています';
      const problem = await onSubmit(input.value.trim());
      submit.disabled = false;
      status.textContent = problem ?? '';
    },
  }, el('label', {htmlFor: 'token', textContent: hasToken ? '新しいトークン' : 'トークン'}), input, submit, status);
  return el('div', {},
    onBack && el('div', {className: 'bar'}, el('button', {type: 'button', textContent: '戻る', onclick: onBack})),
    el('article', {className: 'settings'},
      el('h1', {textContent: hasToken ? '設定' : '記事を読むための設定'}),
      needsInstall && el('p', {className: 'panel', textContent:
        '先に、Safari の「共有」から「ホーム画面に追加」を選んでください。ホーム画面のアイコンから開いたあとに、トークンを入力します。Safari で入力した内容は、ホーム画面のアプリには引き継がれません。'}),
      el('p', {textContent: '記事は非公開の場所に置いてあります。読み取り専用のトークンを GitHub で作り、下に貼り付けてください。'}),
      el('ol', {},
        el('li', {}, el('a', {href: link, target: '_blank', rel: 'noopener noreferrer', textContent: 'GitHub のトークン作成ページを開く'})),
        el('li', {textContent: '「Repository access」で「Only select repositories」を選び、mynews-data だけを指定する'}),
        el('li', {textContent: '「Permissions」が Contents の Read-only になっていることを確認して、作成する'})),
      form,
      onClear && el('div', {className: 'danger'},
        el('p', {textContent: 'トークンと、この iPhone に保存した記事の本文を削除します。既読と「保存」の記録は残ります。'}),
        el('button', {type: 'button', textContent: 'トークンを削除', onclick: onClear}))));
}
