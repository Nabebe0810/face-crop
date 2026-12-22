import { openMp4, rewrite, snapCut } from './mp4crop.js';

const $ = (s) => document.querySelector(s);
const video = $('#video');
const PICK = 'showOpenFilePicker' in window; // 上書き保存ができるブラウザ（パソコンの Chrome・Edge）
const cur = { info: null, handle: null, url: '', cut: 0, silent: false, busy: false, seq: 0 };

function setStatus(t, err = false) { $('#status').textContent = t; $('#status').classList.toggle('err', err); }

// ---------- 読み込み ----------
function loadVideo(v, url) {
  return new Promise((ok, ng) => {
    const done = (f, x) => { v.onloadeddata = v.onerror = null; clearTimeout(t); f(x); };
    const t = setTimeout(() => done(ng, new Error('動画の読み込みが終わりませんでした。')), 30000);
    v.onloadeddata = () => done(ok);
    v.onerror = () => done(ng, new Error('このブラウザでは再生できない動画です。HEVC の動画は、対応するブラウザ（Safari など）で開いてください。'));
    v.src = url; v.load();
  });
}
async function open(file, handle) {
  if (cur.busy) return;
  const seq = ++cur.seq;
  $('#work').hidden = true; cur.info = null; video.pause();
  setStatus('読み込んでいます…');
  const url = URL.createObjectURL(file);
  try {
    const info = await openMp4(file);
    if (seq !== cur.seq) return URL.revokeObjectURL(url);
    await loadVideo(video, url);
    if (seq !== cur.seq) return URL.revokeObjectURL(url);
    if (cur.url) URL.revokeObjectURL(cur.url);
    Object.assign(cur, { info, handle, url });
    $('#name').textContent = file.name;
    $('#dim').textContent = `${info.width} × ${info.height}`;
    $('#save').textContent = handle ? '上書き保存' : '同じ名前で保存（ダウンロード）';
    $('#download').hidden = !handle;
    $('#seek').max = Number.isFinite(video.duration) ? video.duration : 1;
    $('#seek').value = 0; $('#play').textContent = '再生';
    $('#knob').setAttribute('aria-valuemax', info.height);
    $('#work').hidden = false;
    $('#work').scrollIntoView({ block: 'nearest' }); // 縦動画でもバーの下端が画面に入るように
    $('#silent').disabled = !info.sound.length;
    $('#silentText').textContent = info.sound.length ? '音を消して保存' : '音は入っていません';
    $('#mute').disabled = !info.sound.length; setMuted(true);
    setCut(0); setSilent(info.sound.length > 0); // 音は消すのが基本
    setStatus('バーを上へ動かして、切る位置を決めてください。' + (info.sound.length ? '音は消して保存します（残すときはチェックを外す）。' : ''));
    return true;
  } catch (e) {
    URL.revokeObjectURL(url);
    if (seq === cur.seq) { console.error(e); setStatus(e.message, true); }
  }
}

$('#open').onclick = async () => {
  if (!PICK) return $('#file').click();
  let h;
  try {
    [h] = await window.showOpenFilePicker({ types: [{ description: '動画', accept: { 'video/mp4': ['.mp4', '.m4v'], 'video/quicktime': ['.mov'] } }] });
  } catch (e) { if (e.name !== 'AbortError') setStatus('ファイルを開けませんでした：' + e.message, true); return; }
  open(await h.getFile(), h);
};
$('#file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) open(f, null); };

addEventListener('dragover', (e) => { e.preventDefault(); $('#drop').classList.add('over'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('#drop').classList.remove('over'); });
addEventListener('drop', async (e) => {
  e.preventDefault(); $('#drop').classList.remove('over');
  const item = [...e.dataTransfer.items].find((i) => i.kind === 'file');
  if (!item) return;
  const file = item.getAsFile(); // 待ちが入ると取れなくなるので先に取る
  const h = PICK ? await item.getAsFileSystemHandle?.().catch(() => null) : null;
  if (h?.kind === 'directory') return setStatus('フォルダではなく、動画のファイルを 1 つ入れてください。', true);
  open(file, h || null);
});

// ---------- バー ----------
function setCut(px) {
  if (!cur.info) return;
  cur.cut = snapCut(cur.info, px);
  const { height, width } = cur.info, pct = cur.cut / height * 100 + '%';
  $('#shade').style.height = $('#cutFill').style.height = pct;
  $('#line').style.bottom = $('#knob').style.bottom = pct;
  $('#cut').value = cur.cut;
  $('#knob').setAttribute('aria-valuenow', cur.cut);
  $('#knob').setAttribute('aria-valuetext', `下から ${cur.cut} px`);
  $('#dim').textContent = cur.cut ? `${width} × ${height} → ${width} × ${height - cur.cut}` : `${width} × ${height}`;
  setButtons();
}
function setButtons() { $('#save').disabled = $('#download').disabled = !(cur.cut || cur.silent) || cur.busy; }
// 保存の指定だけを変える。上書きすると音は戻せないので、消す前に聞いて確かめられるよう再生の音は別にする
function setSilent(on) {
  cur.silent = $('#silent').checked = on;
  setButtons();
}
$('#silent').onchange = (e) => setSilent(e.target.checked);
for (const el of [$('#bar'), $('#stage')]) {
  let grab = null; // つまみを掴んだ位置のずれ。掴んだ瞬間に飛ばないようにする
  const at = (e) => { const r = $('#bar').getBoundingClientRect(); return (r.bottom - e.clientY) / r.height * cur.info.height; };
  el.addEventListener('pointerdown', (e) => {
    if (e.button || !cur.info || cur.busy) return;
    e.preventDefault(); el.setPointerCapture(e.pointerId);
    $('#knob').focus({ preventScroll: true });
    grab = e.target.id === 'knob' ? cur.cut - at(e) : 0;
    setCut(at(e) + grab);
  });
  el.addEventListener('pointermove', (e) => { if (grab !== null) setCut(at(e) + grab); });
  for (const t of ['pointerup', 'pointercancel']) el.addEventListener(t, () => { grab = null; });
}
$('#knob').onkeydown = (e) => {
  if (!cur.info || cur.busy) return;
  const s = cur.info.step, d = { ArrowUp: s, ArrowRight: s, ArrowDown: -s, ArrowLeft: -s, PageUp: s * 20, PageDown: -s * 20 }[e.key];
  if (d) setCut(cur.cut + d);
  else if (e.key === 'Home') setCut(0);
  else return;
  e.preventDefault();
};
$('#cut').onchange = (e) => setCut(Number(e.target.value) || 0);

// ---------- 再生 ----------
$('#play').onclick = () => (video.paused ? video.play().catch(() => {}) : video.pause());
video.onplay = video.onpause = () => { $('#play').textContent = video.paused ? '再生' : '一時停止'; };
video.ontimeupdate = () => { if (!video.paused) $('#seek').value = video.currentTime; };
$('#seek').oninput = (e) => { video.pause(); video.currentTime = Number(e.target.value); };
function setMuted(on) { video.muted = on; $('#mute').textContent = on ? '音を出して再生' : '音なしで再生'; }
$('#mute').onclick = () => setMuted(!video.muted);

// ---------- 保存 ----------
const seekTo = (v, t) => new Promise((ok, ng) => {
  const timer = setTimeout(() => ng(new Error('書き出した動画の確認が終わりませんでした。保存していません。')), 20000);
  v.onseeked = () => { clearTimeout(timer); v.onseeked = null; ok(); };
  v.currentTime = t;
});
// 上書きの前に、書き出した動画を実際に開き、大きさと絵が元の上側と同じかを確かめる
async function verify(blob, out) {
  const BAD = '書き出した動画が元と一致しなかったため、保存していません。元のファイルは変わっていません。';
  const a = document.createElement('video'), b = document.createElement('video'), url = URL.createObjectURL(blob);
  if (out.mute && (await openMp4(blob)).sound.length) throw new Error(BAD);
  a.muted = b.muted = true; a.playsInline = b.playsInline = true; a.preload = b.preload = 'auto';
  try {
    await Promise.all([loadVideo(a, cur.url), loadVideo(b, url)]);
    const keep = out.height / cur.info.height, W = 96, H = 96;
    const shot = (v, h) => {
      const c = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true });
      c.drawImage(v, 0, 0, v.videoWidth, h, 0, 0, W, H);
      return c.getImageData(0, 0, W, H).data;
    };
    const dur = Math.min(...[a, b].map((v) => (Number.isFinite(v.duration) ? v.duration : 0))); // 音のほうが長いと、消した後は短くなる
    for (const t of [dur * 0.05, dur * 0.5, dur * 0.9]) {
      await Promise.all([seekTo(a, t), seekTo(b, t)]);
      if (Math.abs(b.videoWidth / b.videoHeight - a.videoWidth / (a.videoHeight * keep)) * b.videoHeight > 3) throw new Error(BAD);
      const x = shot(a, a.videoHeight * keep), y = shot(b, b.videoHeight);
      let d = 0;
      for (let i = 0; i < x.length; i++) d += Math.abs(x[i] - y[i]);
      if (d / x.length > 4) throw new Error(BAD);
    }
  } finally {
    for (const v of [a, b]) { v.onseeked = null; v.removeAttribute('src'); v.load(); }
    URL.revokeObjectURL(url);
  }
}
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function save(overwrite) {
  if (!cur.info || !(cur.cut || cur.silent) || cur.busy) return;
  const { info, handle, cut, silent } = cur, name = info.file.name;
  cur.busy = true; video.pause();
  $('#open').disabled = $('#cut').disabled = $('#silent').disabled = true;
  setCut(cut);
  let reopen = null;
  try {
    // 許可の確認は、ボタンを押した直後でないと出せない
    if (overwrite && await handle.requestPermission({ mode: 'readwrite' }) !== 'granted') throw new Error('上書きが許可されなかったため、保存していません。');
    setStatus('書き出しています…');
    const out = await rewrite(info, { cut, mute: silent }, (p) => setStatus(`書き出しています… ${Math.round(p * 100)}%`));
    setStatus('書き出した動画を確かめています…');
    await verify(out.blob, out);
    if (overwrite) {
      const now = await handle.getFile();
      if (now.size !== info.file.size || now.lastModified !== info.file.lastModified) throw new Error('開いた後に元のファイルが変わったため、保存していません。もう一度開いてください。');
      setStatus('保存しています…');
      const w = await handle.createWritable(); // 閉じるまで元のファイルは変わらない
      try { await w.write(out.blob); await w.close(); } catch (e) { await w.abort().catch(() => {}); throw e; }
      reopen = await handle.getFile();
    } else download(out.blob, name);
    setStatus(`${name} を${overwrite ? '上書き保存しました' : 'ダウンロードしました'}（${out.width} × ${out.height}${out.mute ? '・音なし' : ''}）。`);
  } catch (e) { console.error(e); setStatus(e.message, true); }
  cur.busy = false;
  $('#open').disabled = $('#cut').disabled = false; $('#silent').disabled = !info.sound.length;
  setCut(cut);
  if (reopen) { const msg = $('#status').textContent; if (await open(reopen, handle)) setStatus(msg); }
}
$('#save').onclick = () => save(!!cur.handle);
$('#download').onclick = () => save(false);

addEventListener('beforeunload', (e) => { if (cur.busy) e.preventDefault(); });
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
