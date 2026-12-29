// 起動と主な経路の確認。使い方：node tests/smoke.cjs [顔が写った JPEG]
// 必要な物：Node、Playwright と Chromium、ffmpeg・ffprobe。画像・動画はリポジトリに置かない。
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'facecrop-'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

let failed = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'OK  ' : 'NG  '}${name}${detail ? '：' + detail : ''}`);
  if (!ok) failed++;
}
const ffmpeg = (...a) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...a]);
const probe = (f) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json', '-show_streams', f])).streams;

// sw.js のオフライン用の一覧が、実物と合っているか
function checkServiceWorkerList() {
  const src = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  const listed = [...src.match(/const FILES = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).filter((f) => f !== './');
  const app = ['index.html', 'video.html', 'download.html', 'icon.svg', 'manifest.webmanifest'];
  for (const dir of ['css', 'js']) for (const f of fs.readdirSync(path.join(root, dir))) app.push(`${dir}/${f}`);
  const gone = listed.filter((f) => !fs.existsSync(path.join(root, f)));
  const unlisted = app.filter((f) => !listed.includes(f));
  check('sw.js の一覧', !gone.length && !unlisted.length, [gone.length && `無いファイル ${gone}`, unlisted.length && `載っていない ${unlisted}`].filter(Boolean).join(' / '));
}

async function download(page, selector) {
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.click(selector)]);
  const file = path.join(tmp, 'out-' + d.suggestedFilename()); // 入力と同じ名前で保存されるので分ける
  await d.saveAs(file);
  return file;
}

async function imagePage(page, base, face) {
  await page.goto(base + 'index.html');
  await page.waitForFunction(() => !document.querySelector('#status').textContent.includes('準備しています'), null, { timeout: 60000 });
  const status = await page.textContent('#status');
  check('画像：起動とモデルの読み込み', !(await page.$('#status.err')), status);
  if (!face) return console.log('--  画像：顔の検出と保存は未確認（顔が写った JPEG を引数に渡すと確かめる）');
  await page.setInputFiles('#files', face);
  await page.waitForFunction(() => /枚・顔 \d+ 件/.test(document.querySelector('#status').textContent), null, { timeout: 90000 });
  const n = await page.locator('.face').count();
  check('画像：顔の検出', n > 0, `${n} 件`);
  if (!n) return;
  const out = await download(page, '.face .row button:has-text("保存")');
  const [s] = probe(out), [src] = probe(face);
  check('画像：JPEG で切り抜いて保存', s.codec_name === 'mjpeg' && s.width < src.width && s.height < src.height, `${src.width}×${src.height} → ${s.width}×${s.height}`);
}

async function videoPage(page, base) {
  const input = path.join(tmp, 'in.mp4');
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=2', '-f', 'lavfi', '-i', 'sine=duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    // 色の指定が無い小さい動画は、上を切ると保存前の照合で止まることがあるので指定する
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-c:a', 'aac', '-shortest', input);
  for (const [label, top, cut, height] of [['下を切る・消音', 0, 60, 300], ['上を切る（書き直し）・消音', 60, 0, 300]]) {
    await page.goto(base + 'video.html');
    await page.setInputFiles('#file', input);
    await page.waitForSelector('#work:not([hidden])', { timeout: 30000 });
    for (const [sel, v] of [['#top', top], ['#cut', cut]]) {
      await page.fill(sel, String(v));
      await page.dispatchEvent(sel, 'change');
    }
    const streams = probe(await download(page, '#save'));
    const v = streams.find((s) => s.codec_type === 'video');
    check(`動画：${label}`, v.width === 640 && v.height === height && !streams.some((s) => s.codec_type === 'audio'), `${v.width}×${v.height}`);
  }
}

(async () => {
  const face = process.argv[2] && path.resolve(process.argv[2]);
  checkServiceWorkerList();
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(root, p);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ acceptDownloads: true });
    // ファイル選択画面は自動で操作できないので、ダウンロードの経路で確かめる
    await page.addInitScript(() => { delete window.showOpenFilePicker; });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    for (const [name, run] of [['画像のページ', () => imagePage(page, base, face)], ['動画のページ', () => videoPage(page, base)]]) {
      try { await run(); } catch (e) { check(name, false, e.message.split('\n')[0]); }
    }
    check('ページのエラーなし', !errors.length, errors.join(' / '));
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
})();
