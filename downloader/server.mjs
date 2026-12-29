// 動画の保存ツールの本体。この PC の中だけで動く（127.0.0.1 で待ち受け、外からは届かない）。
// 画面（download.html）を配り、受け取った URL を yt-dlp に渡す。Deno でも Node でも動く。依存なし。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.FC_PORT || 8765);
const OUT = process.env.FC_OUT || path.join(os.homedir(), 'Downloads', '保存した動画');
const BIN = process.env.FC_BIN || '';
const BASE = process.env.FC_BASE || ''; // start.ps1 の置き場所（自動の起動の設定がある）
const PAGES = 'https://nabebe0810.github.io'; // 公開ページ。動いているかを聞くことだけを許す
const WIN = process.platform === 'win32';
const MAX_RUNNING = 2; // 同時に進める本数（増やすとサイト側に止められやすい）
const MAX_ITEMS = 20; // 1 つの URL に複数の動画があるときの上限
const HOME = `http://127.0.0.1:${PORT}/download.html`;
const HOSTS = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
const tool = (name) => (BIN ? path.join(BIN, name + (WIN ? '.exe' : '')) : name);

// ---- yt-dlp の呼び出し ----
const FIELDS = 'title,id,extractor_key,filepath,playlist_count,format_id';
function args(job) {
  const a = ['--ignore-config', '--encoding', 'utf-8', '--no-playlist', '-I', `1:${MAX_ITEMS}`, '--match-filters', '!is_live',
    '--no-simulate', '--no-quiet', '--newline', '--progress', '--progress-delta', '0.5', '-N', '4', '--windows-filenames',
    '--progress-template', 'download:FCP %(progress.{status,downloaded_bytes,total_bytes,total_bytes_estimate,speed,eta})j %(info.{vcodec,acodec,title})j',
    '--print', `before_dl:FCT %(title)j`,
    '--print', `after_move:FCD %(.{${FIELDS}})j %(formats.:.{format_id,height,quality})j`,
    '-P', OUT];
  if (BIN) a.push('--ffmpeg-location', BIN, '--js-runtimes', `deno:${tool('deno')}`);
  // どちらの選び方でも、映像と音声は届いたデータをそのまま箱に入れるだけで、再圧縮しない
  if (job.mode === 'h264') a.push('-S', 'vcodec:h264,lang,quality,res,fps,hdr:12,acodec:aac', '--merge-output-format', 'mp4/mkv', '-o', '%(title).120B [%(id)s] (H264).%(ext)s');
  else a.push('-f', 'bv*+ba/b', '--merge-output-format', 'mp4/mkv', '-o', '%(title).120B [%(id)s].%(ext)s');
  if (job.firefox) a.push('--cookies-from-browser', 'firefox');
  a.push('--', job.url);
  return a;
}

const HINTS = [
  [/^BROKEN:/m, 'サイトから、再生できない壊れたデータが届きました。「画質」をもう一方に変えて、もう一度試してください。'],
  [/DRM/i, 'コピー防止（DRM）で保護された動画なので、保存できません。'],
  [/could not find firefox|firefox.*(cookies|profile)/i, 'この PC の Firefox にログインの情報が見つかりません。Firefox でサイトにログインしてから試してください。'],
  [/HTTP Error 412|Request is blocked by server/i, 'サイトが、この回線からの自動の取得を拒みました（bilibili で起きます）。時間をおいて試してください。続くときは、このサイトからは保存できません。'],
  [/log ?in|sign in|cookies|authenticat|account|members-only|age-restricted|confirm your age/i, 'ログインが必要か、サイトに自動の取得を止められています。Firefox でそのサイトにログインし、「Firefox のログインを使う」をオンにして試してください。'],
  [/private|unavailable|removed|deleted|not exist|HTTP Error 404/i, '動画が非公開か、削除されています。'],
  [/not available (in|from) your|geo.?restrict/i, 'この地域からは見られない動画です。'],
  [/Unsupported URL|extracted extension \('html?'\) is unusual/i, 'このページの動画には対応していません。動画の個別ページの URL か確かめてください。'],
  [/No video|no media/i, 'このページに動画が見つかりません。'],
  [/No space left|Errno 28/i, 'ディスクの空きが足りません。'],
  [/getaddrinfo|resolve|timed out|Connection|HTTP Error (403|429|5\d\d)/i, 'サイトにつながらないか、一時的に拒まれました。少し待って試し、続くときはツールを起動し直してください（起動時に最新になります）。'],
];
const hint = (e) => (HINTS.find(([r]) => r.test(e)) || [, '保存できませんでした。ツールを起動し直して（起動時に最新になります）、もう一度試してください。'])[1];

const jobs = [];
let seq = 0;

function lines(stream, fn) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (d) => { buf += d; const p = buf.split(/\r?\n/); buf = p.pop(); p.forEach(fn); });
  stream.on('end', () => { if (buf) fn(buf); });
}
// 「印 JSON JSON」の行を読む（JSON の間は空白 1 つ）
function twoJson(s) {
  for (let i = s.indexOf(' '); i > 0; i = s.indexOf(' ', i + 1)) {
    try { return [JSON.parse(s.slice(0, i)), JSON.parse(s.slice(i + 1))]; } catch { /* 文字列の中の空白 */ }
  }
  return [null, null];
}

// サイトにある最高の高さ。寸法が大きくても、サイトが「選んだ物より低画質」と印を付けた版は数えない（ニコニコの古い動画など）
function bestHeight(formats, chosen) {
  const ids = String(chosen).split('+');
  const q = Math.max(...formats.filter((f) => ids.includes(f.format_id) && f.height).map((f) => f.quality ?? -Infinity));
  return Math.max(0, ...formats.filter((f) => f.height && !(f.quality < q)).map((f) => f.height));
}

// 保存できたファイルを実際に読み、解像度と形式を確かめる。動画として読めなければ false、ffprobe を動かせなければ null
function probe(file) {
  return new Promise((done) => {
    let out = '';
    const p = spawn(tool('ffprobe'), ['-v', 'error', '-of', 'json', '-show_streams', '-show_format', file], { windowsHide: true });
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => done(null));
    p.on('close', () => {
      try {
        const j = JSON.parse(out);
        if (!j.streams?.length) return done(false);
        const v = j.streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
        const a = j.streams.find((s) => s.codec_type === 'audio');
        const [n, d] = (v?.avg_frame_rate || '0/1').split('/').map(Number);
        done({ width: v?.width, height: v?.height, fps: d ? Math.round((n / d) * 100) / 100 : 0, vcodec: v?.codec_name, acodec: a?.codec_name,
          abitrate: Number(a?.bit_rate) || 0, size: Number(j.format.size), duration: Number(j.format.duration) });
      } catch { done(false); }
    });
  });
}

// yt-dlp は音声の形式を読み切れないと MKV を選ぶ（X・ニコニコなど）。MP4 に入る組み合わせなら、中身はそのままで MP4 に入れ替える
async function finish(file, f, job, errors) {
  f.media = await probe(file);
  const m = f.media;
  if (m === false) { // サイトが動画でないデータを返した（TikTok の一部の画質など）。「保存しました」にしない
    job.files.splice(job.files.indexOf(f), 1);
    errors.push(`BROKEN: ${f.name}`);
    try { if (fs.statSync(file).size < 1e5) fs.unlinkSync(file); } catch { /* 残っても害は無い */ }
    return;
  }
  if (!m || path.extname(file) !== '.mkv' || !['h264', 'hevc', 'av1'].includes(m.vcodec) || !['aac', 'mp3', undefined].includes(m.acodec)) return;
  const mp4 = file.slice(0, -4) + '.mp4', part = file.slice(0, -4) + '.part.mp4';
  const ok = await new Promise((done) => {
    const p = spawn(tool('ffmpeg'), ['-loglevel', 'error', '-y', '-i', file, '-map', '0:v', '-map', '0:a?', '-c', 'copy', '-movflags', '+faststart', part], { windowsHide: true, stdio: 'ignore' });
    p.on('error', () => done(false));
    p.on('close', (c) => done(c === 0));
  });
  const n = ok && await probe(part);
  try {
    // 入れ替えた物を読めたときだけ使う。だめなら MKV のまま残す
    if (n && n.vcodec === m.vcodec && n.acodec === m.acodec && n.height === m.height && Math.abs(n.duration - m.duration) < 1) {
      fs.renameSync(part, mp4);
      fs.unlinkSync(file);
      f.name = path.basename(mp4);
      f.media = n;
    } else fs.rmSync(part, { force: true });
  } catch { /* 使用中なら MKV も残す */ }
}

function run(job) {
  job.state = 'running';
  const errors = [], probes = [];
  let ended = false;
  const p = spawn(tool('yt-dlp'), args(job), { windowsHide: true, detached: !WIN, stdio: ['ignore', 'pipe', 'pipe'] });
  job.proc = p;
  const onLine = (l) => {
    if (l.startsWith('FCP ')) {
      const [g, i] = twoJson(l.slice(4));
      if (!g) return;
      const total = g.total_bytes || g.total_bytes_estimate || 0;
      job.progress = { part: i?.vcodec === 'none' ? '音声' : i?.acodec === 'none' ? '映像' : '動画', done: g.downloaded_bytes || 0, total, speed: g.speed || 0, finished: g.status === 'finished' };
    } else if (l.startsWith('FCT ')) {
      try { job.title = JSON.parse(l.slice(4)); } catch { /* 題名が無くても続ける */ }
    } else if (l.startsWith('FCD ')) {
      const [d, formats] = twoJson(l.slice(4));
      if (!d?.filepath) return;
      const f = { title: d.title, name: path.basename(d.filepath), site: d.extractor_key, best: bestHeight(formats || [], d.format_id) };
      if (d.playlist_count > MAX_ITEMS) job.note = `${d.playlist_count} 本のうち、先頭の ${MAX_ITEMS} 本だけを保存します。`;
      job.files.push(f);
      probes.push(finish(d.filepath, f, job, errors));
    } else if (/Format\(s\) .* are missing; you have to/.test(l)) { // bilibili など。ログインしないと上の画質が出ない
      job.note = 'ログインか有料会員でないと取れない、上の画質があります。Firefox でログインし、「Firefox のログインを使う」をオンにすると取れることがあります。';
    } else if (l.startsWith('ERROR:')) errors.push(l.slice(6).trim());
  };
  lines(p.stdout, onLine);
  lines(p.stderr, onLine);
  const end = async (code, err) => {
    if (ended) return;
    ended = true;
    if (err) errors.push(String(err.message || err));
    await Promise.all(probes);
    job.proc = null;
    job.progress = null;
    if (job.state !== 'canceled') {
      if (code !== 0 || errors.length || !job.files.length) {
        job.detail = errors.length ? `${job.url}\n${errors.join('\n')}`.slice(0, 2000) : '';
        job.error = errors.length ? hint(errors.join('\n')) : '保存できる動画がありませんでした（配信中のライブは、終わってから試してください）。';
      }
      job.state = !job.error ? 'done' : job.files.length ? 'partial' : 'error';
    }
    next();
  };
  p.on('error', (e) => end(-1, e));
  p.on('close', (c) => end(c));
}

function next() {
  if (updating) return;
  while (jobs.filter((j) => j.proc).length < MAX_RUNNING) {
    const j = jobs.find((x) => x.state === 'waiting');
    if (!j) return;
    run(j);
  }
}

// 起動したままでも古くならないよう、1 日に 1 回、保存が無いときに yt-dlp を最新にする
let updating = false, updated = Date.now();
function update() {
  if (!BIN || updating || jobs.some((j) => j.proc) || Date.now() - updated < Number(process.env.FC_UPDATE_MS || 864e5)) return;
  updating = true;
  updated = Date.now();
  let ended = false;
  const end = () => { if (!ended) { ended = true; updating = false; next(); } };
  const p = spawn(tool('yt-dlp'), ['--ignore-config', '--update-to', 'nightly'], { windowsHide: true, stdio: 'ignore' });
  const stop = setTimeout(() => { kill(p); end(); }, 180000);
  p.on('error', end);
  p.on('close', () => { clearTimeout(stop); end(); });
}

// PC の起動時の自動の起動。null は切り替えられない環境
function autostart() {
  if (!WIN || !BASE) return null;
  try { return fs.readFileSync(path.join(BASE, 'autostart.txt'), 'utf8').trim() === 'on'; } catch { return false; }
}
function setAutostart(on) {
  return new Promise((done) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'downloader', 'start.ps1'), '-Autostart', on ? 'on' : 'off'], { windowsHide: true, stdio: 'ignore' });
    p.on('error', () => done(false));
    p.on('close', (c) => done(c === 0));
  });
}

function kill(p) {
  if (WIN) spawn('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => p.kill());
  else try { process.kill(-p.pid, 'SIGTERM'); } catch { p.kill(); }
}

function open(target) {
  const [cmd, a] = WIN ? ['explorer.exe', [target]] : process.platform === 'darwin' ? ['open', [target]] : ['xdg-open', [target]];
  spawn(cmd, a, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

// ---- 画面とのやりとり ----
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.task': 'application/octet-stream', '.tflite': 'application/octet-stream' };
const PUBLIC = /^\/(?:[\w-]+\.(?:html|svg|webmanifest)|(?:css|js|vendor)\/[\w./-]+)$/;

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
async function body(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 1e5) throw new Error('長すぎます'); }
  return JSON.parse(s || '{}');
}
// bilibili はスマホ用（m.）や言語別（/ja/ など）の URL だと、yt-dlp の専用の読み取りに回らず失敗する。動画の番号から標準の URL に直す
function normalize(url) {
  const u = new URL(url);
  if (!/(^|\.)bilibili\.com$/.test(u.hostname)) return url;
  const id = u.pathname.match(/\/video\/(BV[0-9A-Za-z]{10}|av\d+)(?![0-9A-Za-z])/i)?.[1];
  if (!id) return url;
  const p = u.searchParams.get('p');
  return `https://www.bilibili.com/video/${id}${/^\d+$/.test(p || '') ? `?p=${p}` : ''}`;
}
function parseUrls(text) {
  const found = String(text || '').match(/https?:\/\/[^\s"'<>「」（）、。]+/g) || [];
  return [...new Set(found.filter((u) => { try { return !!new URL(u).hostname; } catch { return false; } }).map(normalize))];
}

let idle = 0; // 画面が使われていない分数
async function handle(req, res) {
  // ほかのサイトのページから操作されないよう、宛先と送り元がこのツール自身のときだけ受ける
  if (!HOSTS.includes(req.headers.host)) return send(res, 403, { error: 'forbidden' });
  const { pathname } = new URL(req.url, HOME);
  // ほかのサイトが、この画面を見えない枠で開いて押させたり、中身を読み込んだりできないようにする
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  if (req.method === 'GET' && pathname === '/api/hello') {
    if (req.headers.origin === PAGES) { res.setHeader('Access-Control-Allow-Origin', PAGES); res.setHeader('Vary', 'Origin'); }
    return send(res, 200, { app: 'face-crop-downloader' });
  }
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (req.method === 'POST') {
    if (!HOSTS.some((h) => req.headers.origin === `http://${h}`) || !/^application\/json/.test(req.headers['content-type'] || '')) return send(res, 403, { error: 'forbidden' });
    const b = await body(req);
    if (pathname === '/api/jobs') {
      const urls = parseUrls(b.text).slice(0, 50);
      if (!urls.length) return send(res, 400, { error: 'URL が見つかりません。https:// から始まる URL を貼ってください。' });
      for (const url of urls) {
        const job = { id: ++seq, url, mode: b.mode === 'h264' ? 'h264' : 'best', firefox: b.firefox === true, state: 'waiting', title: '', files: [], progress: null, error: '', detail: '', note: '', proc: null };
        jobs.push(job);
      }
      next();
      return send(res, 200, { added: urls.length });
    }
    if (pathname === '/api/cancel') {
      const j = jobs.find((x) => x.id === b.id);
      if (j && ['waiting', 'running'].includes(j.state)) { j.state = 'canceled'; if (j.proc) kill(j.proc); }
      return send(res, 200, {});
    }
    if (pathname === '/api/open') { fs.mkdirSync(OUT, { recursive: true }); open(OUT); return send(res, 200, {}); }
    if (pathname === '/api/autostart') return (await setAutostart(b.on === true)) ? send(res, 200, {}) : send(res, 500, { error: '自動の起動を切り替えられませんでした。' });
    if (pathname === '/api/quit') { send(res, 200, {}); quit(); return; }
    return send(res, 404, { error: 'not found' });
  }
  if (req.method !== 'GET') return send(res, 405, { error: 'method' });
  idle = 0;
  if (pathname === '/api/jobs') return send(res, 200, { app: 'face-crop-downloader', dir: OUT, autostart: autostart(), jobs: jobs.map(({ proc, ...j }) => j).reverse() });
  const rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.join(ROOT, rel);
  if (!PUBLIC.test(rel) || rel.includes('..') || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: 'not found' });
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

const show = () => { if (!process.env.FC_NO_BROWSER) open(HOME); };
const server = http.createServer((req, res) => handle(req, res).catch((e) => { if (!res.headersSent) send(res, 400, { error: e.message }); else res.end(); }));
server.on('error', async (e) => {
  if (e.code === 'EADDRINUSE') {
    const j = await fetch(`http://127.0.0.1:${PORT}/api/jobs`).then((r) => r.json()).catch(() => null);
    if (j?.app === 'face-crop-downloader') { console.log('すでに起動しています。画面を開きます。'); show(); setTimeout(() => process.exit(0), 500); return; }
    console.error(`ポート ${PORT} をほかのソフトが使っています。`);
  } else console.error(e.message);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  fs.mkdirSync(OUT, { recursive: true });
  console.log(`動画の保存ツールを起動しました：${HOME}\n保存先：${OUT}`);
  show();
});
function quit() { for (const j of jobs) if (j.proc) kill(j.proc); setTimeout(() => process.exit(0), 200); }
// 自動の起動がオフなら、画面が 3 時間開かれず保存も無いときに自分で終わる（見えないまま動き続けないように）
setInterval(() => {
  update();
  idle = jobs.some((j) => j.proc) ? 0 : idle + 1;
  if (idle >= 180 && !autostart()) quit();
}, Number(process.env.FC_TICK_MS || 60000));
process.on('SIGINT', quit);
if (!WIN) process.on('SIGTERM', quit);
