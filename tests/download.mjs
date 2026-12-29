// 「保存」の確認。使い方：node tests/download.mjs（画面も見るときは --ui。Playwright が要る）
// 必要な物：yt-dlp・ffmpeg・ffprobe（場所は FC_BIN か PATH）。外のサイトにはつながず、手元で作った配信を保存して元と比べる。
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fcdl-'));
const out = path.join(tmp, '保存 先');
const exe = (n) => (process.env.FC_BIN ? path.join(process.env.FC_BIN, n + (process.platform === 'win32' ? '.exe' : '')) : n);
const ffIn = (cwd, ...a) => execFileSync(exe('ffmpeg'), ['-loglevel', 'error', '-y', ...a], { cwd }).toString().trim();
const ff = (...a) => ffIn(tmp, ...a);
// 1 コマごとのデータの SHA-256 を並べる（入れ物しだいで変わる時刻や付帯情報は比べない）
const hash = (f, stream) => ff('-i', f, '-map', `0:${stream}:0`, '-c', 'copy', '-f', 'framehash', '-').split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((l) => l.split(',')[5].trim()).join();
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'OK  ' : 'NG  '}${name}${detail ? '：' + detail : ''}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 映像 2 種類（360p の H.264 と 720p の VP9）と音声が別々に配られる DASH を作る
const enc = (name, ...a) => { const f = path.join(tmp, name); ff(...a, f); return f; };
const low = enc('low.mp4', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30');
const high = enc('high.webm', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=4', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-b:v', '2M', '-g', '30');
const sound = enc('sound.m4a', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:a', 'aac', '-b:a', '192k');
const web = path.join(tmp, 'web');
fs.mkdirSync(web);
// Windows の FFmpeg は絶対パスだと断片を別の場所に書くので、フォルダの中で動かす
ffIn(web, '-i', low, '-i', high, '-i', sound, '-map', '0:v', '-map', '1:v', '-map', '2:a', '-c', 'copy', '-strict', '-2', '-f', 'dash', '-dash_segment_type', 'mp4', '-seg_duration', '1', 'test.mpd');

const mpd = fs.readFileSync(path.join(web, 'test.mpd'), 'utf8');
fs.writeFileSync(path.join(web, 'nocodec.mpd'), mpd.replace(/<Representation[^>]*codecs="vp0?9[\s\S]*?<\/Representation>/, '').replace(/codecs="mp4a[^"]*"/, 'codecs="aac"'));

const site = http.createServer((q, r) => {
  const p = decodeURIComponent(new URL(q.url, 'http://x').pathname);
  if (p === '/slow.mp4') { r.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': 5e7 }); if (q.method === 'HEAD') return r.end(); r.write(fs.readFileSync(low)); return; }
  if (p === '/broken.mp4') { r.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': 20 }); return r.end('B'.repeat(20)); }
  if (p === '/page') { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return r.end('<title>日本語の題名「テスト」 / a:b?</title><video src="/direct.mp4"></video>'); }
  const f = p === '/direct.mp4' ? low : path.join(web, path.basename(p));
  if (!fs.existsSync(f) || p === '/') { r.writeHead(404); return r.end(); }
  const type = f.endsWith('.mpd') ? 'application/dash+xml' : 'video/mp4';
  r.writeHead(200, { 'Content-Type': type, 'Content-Length': fs.statSync(f).size });
  if (q.method === 'HEAD') r.end(); else fs.createReadStream(f).pipe(r);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const src = `http://127.0.0.1:${site.address().port}`;

const port = 18765, base = `http://127.0.0.1:${port}`;
const cmd = process.env.FC_BIN ? [exe('deno'), ['run', '--quiet', '--no-prompt', '--allow-net=127.0.0.1', '--allow-read', '--allow-write', '--allow-env', '--allow-sys', '--allow-run']] : [process.execPath, []];
const server = spawn(cmd[0], [...cmd[1], path.join(root, 'downloader/server.mjs')], { env: { ...process.env, FC_PORT: port, FC_OUT: out, FC_NO_BROWSER: '1' }, stdio: ['ignore', 'inherit', 'inherit'] });
const post = (p, data, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: JSON.stringify(data) });
const list = async () => (await (await fetch(base + '/api/jobs')).json()).jobs;
const until = async (ok, ms = 90000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(200)) { const j = (await list())[0]; if (j && ok(j)) return j; } throw new Error('時間切れ：' + JSON.stringify((await list())[0])); };
const ended = (j) => !['waiting', 'running'].includes(j.state);
const save = async (text, mode = 'best') => { const r = await post('/api/jobs', { text, mode }); if (!r.ok) throw new Error(await r.text()); await sleep(100); return until(ended); };

try {
  for (let i = 0; ; i++) { try { await list(); break; } catch (e) { if (i > 75) throw e; await sleep(200); } }

  let j = await save(`これ見て ${src}/test.mpd`);
  let f = j.files[0], file = f && path.join(out, f.name);
  check('最高画質：720p の VP9 を選ぶ', j.state === 'done' && f?.media?.height === 720 && f.media.vcodec === 'vp9' && f.media.acodec === 'aac', JSON.stringify(f || j));
  if (f) {
    check('最高画質：映像のデータが元と同じ', hash(file, 'v') === hash(high, 'v'));
    check('最高画質：音声のデータが元と同じ', hash(file, 'a') === hash(sound, 'a'));
  }
  j = await save(`${src}/test.mpd`, 'h264');
  f = j.files[0]; file = f && path.join(out, f.name);
  check('H.264：MP4 で保存し、上の画質があると伝える', j.state === 'done' && f?.media?.vcodec === 'h264' && f.name.endsWith('.mp4') && f.best === 720, JSON.stringify(f || j));
  if (f) check('H.264：映像のデータが元と同じ', hash(file, 'v') === hash(low, 'v'));
  // 音声の形式がサイトの情報に無くても、H.264 と AAC なら MP4 になるか
  j = await save(`${src}/nocodec.mpd`);
  f = j.files[0]; file = f && path.join(out, f.name);
  check('音声の形式が不明な配信も MP4 で保存', j.state === 'done' && f?.name.endsWith('.mp4') && f.media?.vcodec === 'h264' && f.media.acodec === 'aac' && !fs.readdirSync(out).some((x) => /nocodec.*(mkv|part)/.test(x)), JSON.stringify(f || j));
  if (f) check('MP4 への入れ替えでデータが変わらない', hash(file, 'v') === hash(low, 'v') && hash(file, 'a') === hash(sound, 'a'));
  j = await save(`${src}/page`);
  check('ページの中の動画・日本語の題名', j.state === 'done' && /日本語の題名「テスト」/.test(j.files[0]?.name) && fs.existsSync(path.join(out, j.files[0].name)), j.files[0]?.name || j.detail);
  j = await save(`${src}/none.mp4`);
  check('無い動画：理由を出す', j.state === 'error' && !!j.error && !!j.detail, j.error);
  j = await save(`${src}/broken.mp4`);
  check('壊れたデータ：保存できたことにせず、残さない', j.state === 'error' && /壊れた/.test(j.error) && !j.files.length && !fs.readdirSync(out).some((x) => x.startsWith('broken')), j.error);
  await post('/api/jobs', { text: `${src}/slow.mp4` });
  j = await until((x) => x.url.endsWith('slow.mp4') && x.progress?.done > 0);
  check('進み具合', j.progress.total === 5e7, JSON.stringify(j.progress));
  await post('/api/cancel', { id: j.id });
  await sleep(1500);
  j = (await list())[0];
  check('中止', j.state === 'canceled' && j.progress === null);

  const bv = 'https://www.bilibili.com/video/BV13x41117TL';
  await post('/api/jobs', { text: `${src}/slow.mp4 ${src}/slow.mp4?2` }); // 空きを埋めて、下の URL を外へ送らずに形だけ見る
  await post('/api/jobs', { text: 'https://m.bilibili.com/video/BV13x41117TL?p=2&from=x https://www.bilibili.com/ja/video/BV13x41117TL/?spm_id_from=333 https://www.bilibili.com/video/av8903802/ https://www.bilibili.com/bangumi/play/ep21495' });
  const added = (await list()).slice(0, 6).reverse();
  for (const x of [...added].reverse()) await post('/api/cancel', { id: x.id });
  check('bilibili：スマホ用・言語別の URL を標準の形に直す', JSON.stringify(added.slice(2).map((x) => x.url)) === JSON.stringify([`${bv}?p=2`, bv, 'https://www.bilibili.com/video/av8903802', 'https://www.bilibili.com/bangumi/play/ep21495']), added.slice(2).map((x) => x.url).join(' '));
  check('URL でない文字を断る', (await post('/api/jobs', { text: 'abc --exec calc' })).status === 400);
  check('ほかのサイトからの操作を断る', (await post('/api/jobs', { text: src }, { Origin: 'https://example.com' })).status === 403);
  const get = (p, h) => new Promise((r) => http.get({ host: '127.0.0.1', port, path: p, headers: h }, (x) => { x.resume(); r(x.statusCode); }));
  check('別の宛先名を断る', (await get('/api/jobs', { Host: 'evil.example' })) === 403);
  check('公開しないファイルを配らない', (await Promise.all(['/.git/config', '/js/../.git/config', '/downloader/server.mjs', '/js/%2e%2e/README.md'].map((p) => get(p, { Host: `127.0.0.1:${port}` })))).every((s) => s === 404));

  const pages = 'https://nabebe0810.github.io';
  const hello = async (p, o) => (await fetch(base + p, { headers: { Origin: o } })).headers;
  check('動いているかの確認は、公開ページにだけ答える', (await hello('/api/hello', pages)).get('access-control-allow-origin') === pages
    && !(await hello('/api/hello', 'https://example.com')).get('access-control-allow-origin') && !(await hello('/api/jobs', pages)).get('access-control-allow-origin'));
  check('公開ページからでも、保存などの操作は断る', (await Promise.all(['jobs', 'quit', 'open', 'autostart', 'cancel'].map((x) => post(`/api/${x}`, { text: src }, { Origin: pages })))).every((r) => r.status === 403));
  check('ほかのサイトの枠の中に表示させない', (await hello('/download.html', base)).get('x-frame-options') === 'DENY');

  if (process.argv.includes('--ui')) {
    const { chromium } = createRequire(import.meta.url)('playwright');
    const b = await chromium.launch();
    const p = await b.newPage({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 2 });
    const errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(`${base}/download.html?url=${encodeURIComponent(src + '/test.mpd')}`);
    await p.waitForSelector('#app', { state: 'visible' });
    check('画面：起動の案内は隠す', !(await p.isVisible('#setup')));
    const n = (await list()).length;
    check('画面：URL を受け取っただけでは始めない', (await p.inputValue('#urls')).endsWith('/test.mpd') && (await list()).length === n);
    await p.fill('#urls', '');
    await p.evaluate((t) => { const d = new DataTransfer(); d.setData('text', t); document.querySelector('#urls').value = t; const e = new ClipboardEvent('paste', { clipboardData: d }); document.querySelector('#urls').value = ''; document.querySelector('#urls').dispatchEvent(e); document.querySelector('#urls').value = t; }, `${src}/test.mpd`);
    await p.waitForFunction((c) => document.querySelectorAll('.d-job').length > c && document.querySelector('.d-job .sub').textContent === '保存しました', n, { timeout: 60000 });
    check('画面：貼るだけで保存', /1280 × 720・30 fps・VP9・音声 AAC/.test(await p.textContent('.d-job')), await p.textContent('.d-job'));
    if (process.env.FC_SHOT) await p.screenshot({ path: process.env.FC_SHOT, fullPage: true });
    await p.setViewportSize({ width: 375, height: 800 });
    check('画面：スマホ幅で横にはみ出さない', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    for (const u of ['index.html', 'video.html']) { await p.goto(`${base}/${u}`); check(`画面：${u} も開く`, await p.locator('.nav a').count() === 3 && await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); }
    // 公開ページ（中身は手元のファイル）を開く。許可があり、ツールが動いていれば、貼れる画面に切り替わるか
    const visit = async (allow, origin = pages) => {
      const c = await b.newContext();
      if (allow) await c.grantPermissions(['local-network-access']);
      await c.route(`${origin}/**`, (r) => {
        const f = path.join(root, new URL(r.request().url()).pathname.replace('/face-crop/', ''));
        const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[path.extname(f)];
        return fs.existsSync(f) ? r.fulfill({ contentType: type, body: fs.readFileSync(f, 'utf8').replaceAll('http://127.0.0.1:8765', base) }) : r.fulfill({ status: 404 });
      });
      const q = await c.newPage();
      await q.goto(`${origin}/face-crop/download.html?url=https%3A%2F%2Fexample.com%2Fv`);
      await q.waitForSelector('#app:not([hidden]), #setup:not([hidden])', { timeout: 10000 }).catch(() => {});
      await sleep(800);
      const r = { url: q.url(), app: await q.isVisible('#app'), setup: await q.isVisible('#setup'), box: await q.inputValue('#urls'), link: await q.getAttribute('#local', 'href') };
      await c.close();
      return r;
    };
    let v = await visit(true);
    check('公開ページ：貼れる画面に切り替わる', v.url.startsWith(base) && v.app && v.box === 'https://example.com/v', JSON.stringify(v));
    v = await visit(true, 'https://example.com');
    check('公開ページ：ほかのサイトからは切り替わらない', v.setup && !v.url.startsWith(base), v.url);
    await p.goto(`${base}/download.html`);
    check('画面：切り替えられない環境では、自動の起動の欄を出さない', !(await p.isVisible('#autoBox')));
    await p.click('#other summary');
    check('画面：別の PC での準備の案内を見られる', await p.isVisible('#other .d-steps'));
    await p.click('#quit');
    await p.waitForFunction(() => document.querySelector('#status').textContent.startsWith('ツールを終了しました'));
    await sleep(800);
    check('画面：ツールを終了', !(await list().catch(() => null)));
    v = await visit(true);
    check('公開ページ：止まっているときは準備の案内を出す', v.setup && !v.app && v.url.startsWith(pages) && v.link.includes('?url='), JSON.stringify(v));
    check('画面：エラーなし', !errs.length, errs.join(' / '));
    await b.close();
  }
} catch (e) { check('途中で止まった', false, e.stack); } finally {
  server.kill(); site.closeAllConnections(); site.close();
  await sleep(500);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 使用中なら OS の掃除に任せる */ }
}
console.log(failed ? `${failed} 件が失敗` : 'すべて通りました');
process.exit(failed ? 1 : 0);
