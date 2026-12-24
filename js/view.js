// 画面の部品。記事の文字列はすべて textContent で入れ、HTML として解釈しない。

import {dayLabel, fieldOf, httpsUrl, phrases, richParts, splitTerms, termFinder} from './logic.js';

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

/** mark は、文字列の中の用語を押せる部品に変える関数。 */
const rich = (text, mark) => richParts(text).flatMap(([kind, s]) => kind === 'text' ? mark(s) : [el(kind, {}, ...mark(s))]);
const heading = (name, text) => el(name, {}, ...phrases(text).flatMap((p, i) => i ? [el('wbr'), p] : [p]));
const svgUrl = svg => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
const tagRow = tags => el('div', {className: 'tags'}, ...tags.map(t => el('span', {textContent: t})));
const from = (entry, ...extra) => el('div', {className: 'from'},
  el('b', {textContent: entry.source.name}),
  el('time', {dateTime: entry.source.published, textContent: dayLabel(entry.source.published)}), ...extra);

export const articleHref = id => `#a/${id}`;

/** タイムラインの1件。why は「おすすめ」に並べた理由。 */
export function row(entry, {read, saved, why}) {
  const src = entry.cover?.svg ? svgUrl(entry.cover.svg) : httpsUrl(entry.cover?.url);
  return el('a', {className: `item${read ? ' read' : ''}`, href: articleHref(entry.id), field: fieldOf(entry.tags[0])},
    why && el('div', {className: 'why', textContent: why}),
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

function block(b, mark) {
  switch (b.type) {
    case 'text': return el('p', {}, ...rich(b.text, mark));
    case 'heading': return heading('h2', b.text);
    case 'list': return el('ul', {className: 'plain'}, ...b.items.map(i => el('li', {}, ...rich(i, mark))));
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

const toggle = (text, on, onclick) => el('button', {type: 'button', textContent: text, 'aria-pressed': String(on), onclick});

/** 記事の終わりに置くボタン。options は [値, 文字] の並び。ask の値を選ぶと、理由の選択肢 choices も出す。onVote(vote, reasons) を呼ぶ。 */
function voting({label, options, ask, question, choices}, start, onVote) {
  let {vote, reasons} = start;
  const node = el('section', {className: 'taste', 'aria-label': label});
  const change = (nextVote, nextReasons) => {
    [vote, reasons] = [nextVote, nextReasons];
    onVote(vote, reasons);
    draw();
  };
  function draw() {
    node.replaceChildren(
      el('div', {className: 'votes'},
        ...options.map(([key, text]) => toggle(text, vote === key, () => change(vote === key ? null : key, [])))),
      ...(vote === ask ? [el('p', {textContent: question}),
        el('div', {className: 'votes'}, ...choices.map(([key, text]) => toggle(text, reasons.includes(key),
          () => change(ask, reasons.includes(key) ? reasons.filter(r => r !== key) : [...reasons, key]))))] : []));
  }
  draw();
  return node;
}

const taste = (entry, start, onVote) => voting({
  label: '好みの記録', options: [['more', 'もっと見たい'], ['less', '減らしたい']], ask: 'less',
  question: '減らすものを選べます。選ばない場合は、全体を少しずつ減らします。',
  choices: [entry.kind && ['kind', `種類「${entry.kind}」`], entry.topics?.length && ['topic', `話題「${entry.topics.join('・')}」`],
    ['source', `掲載元「${entry.source.name}」`]].filter(Boolean),
}, start, onVote);

const level = (start, onLevel) => voting({
  label: '難しさの記録', options: [['hard', '難しかった'], ['easy', 'やさしすぎた']], ask: 'hard',
  question: '難しかった理由を選べます。同じ話題の記事の書き方に反映します。',
  choices: [['terms', '知らない用語が多い'], ['explain', '説明が足りない'], ['amount', '内容が多すぎる']],
}, start, onLevel);

const REPLY_BLOCKS = ['text', 'list', 'code'];

/**
 * 記事への質問や感想を送る欄。threads() は [{text, state, reply, fresh}] を返す。
 * state は返事がない場合の説明、fresh はまだ見ていない返事。onSend(text) は、記録できなかった理由の文字列か null を返す。
 */
function talk({threads, draft, onDraft, onSend}) {
  const list = el('div'), status = el('p', {className: 'message', role: 'alert'});
  const draw = () => list.replaceChildren(...threads().map(({text, state, reply}) => el('div', {className: 'exchange'},
    el('p', {className: 'mine', textContent: text}),
    ...(reply ? [el('h3', {textContent: 'Claude からの返事'}), ...reply.blocks.filter(b => REPLY_BLOCKS.includes(b.type)).map(b => block(b, s => [s])),
      reply.note && el('p', {className: 'state', textContent: `次からの記事の書き方に反映：${reply.note}`})].filter(Boolean)
      : [el('p', {className: 'state', textContent: state})]))));
  const input = el('textarea', {id: 'talk', rows: 3, maxLength: 1000, value: draft, placeholder: '例：数字の比較が続くところが分かりづらい。〇〇の仕組みをもっと知りたい。',
    oninput() { onDraft(this.value); }});
  const node = el('section', {className: 'talk'},
    el('h2', {textContent: 'Claude への質問と感想'}), list,
    el('form', {
      onsubmit(event) {
        event.preventDefault();
        const text = input.value.trim(), problem = text ? onSend(text) : null;
        status.textContent = problem ?? '';
        if (!problem) input.value = '';
      },
    }, el('label', {htmlFor: 'talk', textContent: 'もっと知りたいことや、読みづらかったところ'}), input,
    el('button', {type: 'submit', className: 'main', textContent: '送る'}), status),
    el('p', {className: 'state', textContent: '返事は、次に新しい記事が届くときに、ここに載ります。読みづらさの感想は、次からの記事の書き方にも反映します。'}));
  draw();
  return {node, draw,
    /** まだ見ていない返事まで動かす。 */
    reveal() { (list.children[threads().findIndex(t => t.fresh)] ?? node).scrollIntoView({behavior: 'smooth'}); }};
}

/** 用語の説明を出す、画面の下の欄。open(押した部品, 用語) で開き、同じ部品をもう一度押すと閉じる。 */
function termPanel(onLook) {
  const name = el('b'), desc = el('p');
  const node = el('div', {className: 'tip', hidden: true}, el('div', {'aria-live': 'polite'}, name, desc),
    el('button', {type: 'button', textContent: '閉じる', onclick: () => close()}));
  let from = null;
  function close() {
    from?.setAttribute('aria-expanded', 'false');
    from = null;
    node.hidden = true;
  }
  function open(target, term) {
    const same = from === target;
    close();
    if (same) return;
    from = target;
    from.setAttribute('aria-expanded', 'true');
    name.textContent = term.term;
    desc.textContent = term.desc;
    node.hidden = false;
    // 押した用語が、下の欄に隠れないようにする
    const hidden = target.getBoundingClientRect().bottom + 16 - node.getBoundingClientRect().top;
    if (hidden > 0) scrollBy({top: hidden, behavior: 'smooth'});
    onLook(term.term);
  }
  return {node, open, close};
}

/** 押すと説明が出る用語。button は文の途中で改行できないので span を使う。 */
function termLink(text, onclick) {
  return el('span', {className: 'term', role: 'button', tabIndex: 0, 'aria-expanded': 'false', textContent: text, onclick,
    onkeydown(event) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      onclick.call(this, event);
    }});
}

/** 記事の画面。本文を読み込む前に見出しだけを出し、fill か fail で続きを入れる。 */
export function reader(entry, {saved, taste: tasteStart, level: levelStart, conversation, hasNewReply, onBack, onToggleSave, onVote, onLevel, onLook}) {
  const save = el('button', {type: 'button', onclick() { showSaved(onToggleSave()); }});
  const showSaved = on => {
    save.textContent = on ? '保存済み' : '保存';
    save.setAttribute('aria-pressed', String(on));
  };
  showSaved(saved);
  const body = el('div', {}, el('p', {className: 'note', role: 'status', textContent: '読み込んでいます'}));
  const talking = talk(conversation);
  const end = el('div', {}, level(levelStart, onLevel), taste(entry, tasteStart, onVote), talking.node);
  const panel = termPanel(onLook);
  end.hidden = true;
  const sub = [entry.kind, ...(entry.topics ?? [])].filter(Boolean);
  const node = el('div', {
    field: fieldOf(entry.tags[0]),
    onclick(event) { if (!event.target.closest('.term, .tip')) panel.close(); },
    onkeydown(event) { if (event.key === 'Escape') panel.close(); },
  },
    el('div', {className: 'bar'}, el('button', {type: 'button', textContent: '戻る', onclick: onBack}), save),
    el('article', {},
      from(entry, el('span', {textContent: `約${entry.minutes}分`})),
      heading('h1', entry.title), tagRow(entry.tags), sub.length > 0 && el('div', {className: 'sub', textContent: sub.join('　')}),
      body, end, originLink(entry.source)),
    panel.node);
  return {
    node,
    end,
    talk: talking,
    fill(article) {
      // 用語は、節ごとに最初に出たところだけを押せるようにする
      const finder = termFinder(article.terms), found = new Set();
      let seen = new Set();
      const mark = text => splitTerms(text, finder, seen).map(([term, s]) => {
        if (!term) return s;
        found.add(term);
        return termLink(s, function () { panel.open(this, term); });
      });
      const summary = el('ul', {className: 'summary'}, ...article.summary.map(s => el('li', {}, ...mark(s))));
      seen = new Set();
      const blocks = article.blocks.map(b => {
        if (b.type === 'heading') seen = new Set();
        return block(b, mark);
      }).filter(Boolean);
      const rest = article.terms.filter(t => !found.has(t));  // 本文にない用語は、終わりに並べる
      const jump = hasNewReply && el('button', {type: 'button', className: 'jump', textContent: '質問や感想への返事が届いています',
        onclick: talking.reveal});
      body.replaceChildren(...(jump ? [jump] : []), summary, ...blocks,
        ...(rest.length ? [el('dl', {className: 'terms'},
          ...rest.flatMap(t => [el('dt', {textContent: t.term}), el('dd', {textContent: t.desc})]))] : []));
      end.hidden = false;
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

/** 一覧の上に出す短い説明。 */
export const hint = text => el('p', {className: 'hint', textContent: text});

/** ページを選ぶボタン。pages は [{key, label, field}]。 */
export function pageButtons(pages, current, onPick) {
  return pages.map(p => el('button', {
    type: 'button', textContent: p.label, field: p.field, 'aria-pressed': String(p.key === current), onclick: () => onPick(p.key),
  }));
}

/** トークンの入力欄。onSubmit は、失敗した理由の文字列か null を返す。 */
function tokenForm({id, label, button, waiting, onSubmit}) {
  const input = el('input', {
    id, type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, required: true,
    placeholder: 'github_pat_…',
  });
  const status = el('p', {className: 'message', role: 'alert'});
  const submit = el('button', {type: 'submit', className: 'main', textContent: button});
  return el('form', {
    async onsubmit(event) {
      event.preventDefault();
      submit.disabled = true;
      status.textContent = waiting;
      const problem = await onSubmit(input.value.trim());
      submit.disabled = false;
      status.textContent = problem ?? '';
    },
  }, el('label', {htmlFor: id, textContent: label}), input, submit, status);
}

const tokenPage = (name, description, contents) => 'https://github.com/settings/personal-access-tokens/new?' +
  new URLSearchParams({name, description, expires_in: '366', contents});
const tokenSteps = (link, repo, permission) => el('ol', {},
  el('li', {}, el('a', {href: link, target: '_blank', rel: 'noopener noreferrer', textContent: 'GitHub のトークン作成ページを開く'})),
  el('li', {textContent: `「Repository access」で「Only select repositories」を選び、${repo} だけを指定する`}),
  el('li', {textContent: `「Permissions」が Contents の ${permission} になっていることを確認して、作成する`}));

/** 設定画面の、好みの記録の部分。 */
export function tasteSettings({summary: {liked, disliked}, count, sent, hasToken, onSubmit, onStop, onClear}) {
  const list = (title, rows) => rows.length > 0 && el('div', {}, el('h3', {textContent: title}),
    el('ul', {className: 'plain'}, ...rows.map(r => el('li', {textContent: `${r.label}（${r.value > 0 ? '+' : '−'}${Math.abs(r.value).toFixed(2)}）`}))));
  return el('section', {},
    el('h2', {textContent: '好みの記録'}),
    el('p', {textContent: `${count}件の記事の記録から、「おすすめ」の並びを決めています。記録はこの iPhone の中だけにあります。`}),
    liked.length + disliked.length ? null : el('p', {textContent: '記録がまだ少ないので、好みは分かっていません。'}),
    list('よく反応している', liked), list('減らしている', disliked),
    el('h2', {textContent: '届く記事にも反映する'}),
    el('p', {textContent: '好みの点を非公開の mynews-feedback に送ると、次に届く記事の選び方と書き方に反映されます。送るのは、好みの点、話題ごとの難しさ、説明を開いた用語です。記事の題名は送りませんが、用語から、読んだ記事を推測できる場合があります。記事の終わりの欄に書いた質問や感想も、どの記事についてのものかと一緒に、同じ場所に送ります。'}),
    ...(hasToken ? [el('p', {role: 'status', textContent: sent}), el('button', {type: 'button', className: 'plainbutton', textContent: '送信をやめる', onclick: onStop})] :
      [tokenSteps(tokenPage('AI news feedback', 'Write access to mynews-feedback only', 'write'), 'mynews-feedback', 'Read and write'),
        tokenForm({id: 'feedback-token', label: '好みを送るためのトークン', button: '送信を始める', waiting: '送信を確認しています', onSubmit})]),
    count > 0 && el('div', {className: 'danger'}, el('p', {textContent: '好みと難しさの記録をすべて消します。既読と「保存」の記録は残ります。'}),
      el('button', {type: 'button', textContent: '好みの記録を消す', onclick: onClear})));
}

/** トークンの設定画面。onSubmit は、失敗した理由の文字列か null を返す。extra は、トークンの下に加える部分。 */
export function settings({hasToken, needsInstall, onSubmit, onBack, onClear, extra}) {
  return el('div', {},
    onBack && el('div', {className: 'bar'}, el('button', {type: 'button', textContent: '戻る', onclick: onBack})),
    el('article', {className: 'settings'},
      el('h1', {textContent: hasToken ? '設定' : '記事を読むための設定'}),
      needsInstall && el('p', {className: 'panel', textContent:
        '先に、Safari の「共有」から「ホーム画面に追加」を選んでください。ホーム画面のアイコンから開いたあとに、トークンを入力します。Safari で入力した内容は、ホーム画面のアプリには引き継がれません。'}),
      el('p', {textContent: '記事は非公開の場所に置いてあります。読み取り専用のトークンを GitHub で作り、下に貼り付けてください。'}),
      tokenSteps(tokenPage('AI news reader', 'Read-only access to mynews-data', 'read'), 'mynews-data', 'Read-only'),
      tokenForm({id: 'token', label: hasToken ? '新しいトークン' : 'トークン', button: '記事を読み込む', waiting: '接続を確認しています', onSubmit}),
      extra,
      onClear && el('div', {className: 'danger'},
        el('p', {textContent: 'トークン（好みを送るものを含む）と、この iPhone に保存した記事の本文を削除します。既読、「保存」、好みの記録、質問や感想と返事は残ります。'}),
        el('button', {type: 'button', textContent: 'トークンを削除', onclick: onClear}))));
}
