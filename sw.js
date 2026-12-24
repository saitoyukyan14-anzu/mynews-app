// 電波のない場所でも画面を開けるように、画面のファイルを保存する。
// 記事データは js/source.js が保存するので、ここでは扱わない。

const CACHE = 'mynews-shell-v5';
const FILES = ['./', 'style.css', 'manifest.webmanifest', 'js/app.js', 'js/feedback.js', 'js/level.js', 'js/logic.js', 'js/pager.js', 'js/source.js', 'js/state.js', 'js/taste.js', 'js/view.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];
const WAIT = 3000;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE)
    .then(cache => cache.addAll(FILES.map(f => new Request(f, {cache: 'reload'}))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(n => n.startsWith('mynews-shell-') && n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const {request} = event, url = new URL(request.url), scope = new URL(self.registration.scope);
  if (request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  event.respondWith(answer(event));
});

/** 新しいファイルを先に試し、3秒で届かないか失敗した場合は保存済みのファイルを使う。 */
async function answer(event) {
  const cache = await caches.open(CACHE);
  const saved = await cache.match(event.request, {ignoreSearch: true});
  const network = fetch(event.request, {cache: 'no-cache'}).then(async res => {
    if (res.ok && !new URL(event.request.url).search) await cache.put(event.request, res.clone());
    return res;
  });
  if (!saved) return network;
  event.waitUntil(network.catch(() => {}));
  const late = new Promise(resolve => setTimeout(resolve, WAIT, saved));
  return Promise.race([network.then(res => res.ok ? res : saved, () => saved), late]);
}
