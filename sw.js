// オフラインでも使えるよう、アプリの全ファイルを端末に保存する。
const V = 'facecrop-v9';
const FILES = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/detect.js', 'js/jpeg.js',
  'video.html', 'css/video.css', 'js/video.js', 'js/mp4crop.js', 'js/reencode.js', 'vendor/mediabunny.min.mjs',
  'download.html', 'css/download.css', 'js/download.js',
  'vendor/jszip.min.js', 'vendor/jpegtran.js', 'vendor/mediapipe/vision_bundle.mjs',
  'vendor/mediapipe/wasm/vision_wasm_internal.js', 'vendor/mediapipe/wasm/vision_wasm_internal.wasm',
  'vendor/models/face_landmarker.task', 'vendor/models/selfie_multiclass.tflite', 'icon.svg', 'manifest.webmanifest'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(V).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || e.request.method !== 'GET') return; // X の画像などは触らない
  // 通信できるときは最新を取り（更新がすぐ届く）、できないときは保存した写しを使う
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const c = r.clone(); caches.open(V).then((k) => k.put(e.request, c)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
