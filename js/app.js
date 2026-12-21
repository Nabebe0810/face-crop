import { initModels, findFaces, autoCrop, decideRect, fitRatio, clampRect } from './detect.js';
import { isJpeg, parseJpeg, planLosslessCrop, losslessCrop } from './jpeg.js';

const $ = (s) => document.querySelector(s);
const state = { items: [], queue: Promise.resolve(), modelsOk: false };
const PREVIEW_MAX = 1600;

const opt = () => ({ ratio: parseFloat($('#ratio').value) || 0, pad: +$('#pad').value / 100 });

function setStatus(msg, err = false) {
  const s = $('#status');
  s.textContent = msg;
  s.classList.toggle('err', err);
}

function refreshButtons() {
  const any = state.items.some((it) => it.faces.some((f) => f.on));
  $('#saveZip').disabled = !any;
  $('#saveDir').disabled = !any;
  $('#clear').disabled = state.items.length === 0;
}

// ---------- 読み込みと自動判定 ----------
async function addFiles(files) {
  for (const file of files) {
    if (!file.type.startsWith('image/') && !/\.(heic|heif)$/i.test(file.name)) continue;
    const it = { id: crypto.randomUUID(), file, name: file.name, source: file.source || '', faces: [], status: '待機中', el: null };
    state.items.push(it);
    renderItem(it);
    state.queue = state.queue.then(() => processItem(it)).catch((e) => console.error(e));
  }
  refreshButtons();
  await state.queue;
  const nf = state.items.reduce((n, it) => n + it.faces.length, 0);
  setStatus(`${state.items.length} 枚・顔 ${nf} 件。枠を直すときは画像を押してください。`);
}

async function processItem(it) {
  try {
    it.status = '処理中…'; renderItem(it);
    await initModels();
    const bytes = new Uint8Array(await it.file.arrayBuffer());
    it.jpeg = isJpeg(bytes) ? parseJpeg(bytes) : null;
    let bitmap;
    try {
      bitmap = await createImageBitmap(it.file, { imageOrientation: 'from-image' });
    } catch {
      throw new Error(/\.(heic|heif)$/i.test(it.name)
        ? 'このブラウザは HEIC を開けません（Safari で開くか、JPEG で書き出してください）'
        : '画像を開けませんでした');
    }
    it.W = bitmap.width; it.H = bitmap.height;
    if (it.jpeg) {
      const rot = it.jpeg.orientation >= 5;
      const expW = rot ? it.jpeg.height : it.jpeg.width;
      // ブラウザが EXIF の向きを使わなかった場合は、生データのままとして扱う
      if (expW !== it.W) it.jpeg.orientation = 1;
    }
    // プレビュー（縮小の JPEG を 1 枚だけ持つ。原寸の画素は保存時にだけ使う）
    const s = Math.min(1, PREVIEW_MAX / Math.max(it.W, it.H));
    const pc = document.createElement('canvas');
    pc.width = Math.round(it.W * s); pc.height = Math.round(it.H * s);
    pc.getContext('2d').drawImage(bitmap, 0, 0, pc.width, pc.height);
    it.pscale = s;
    it.previewUrl = URL.createObjectURL(await new Promise((r) => pc.toBlob(r, 'image/jpeg', 0.88)));
    it.previewCanvas = pc;

    const faces = await findFaces(bitmap);
    it.faces = faces.map((face) => {
      const { rect, seg } = autoCrop(bitmap, face, opt());
      return { face, seg, rect, manual: false, on: true };
    });
    bitmap.close();
    it.status = faces.length ? '' : '顔が見つかりませんでした（「範囲を追加」で手動で指定できます）';
  } catch (e) {
    console.error(e);
    it.status = e.message || String(e);
    it.error = true;
  }
  renderItem(it);
  refreshButtons();
}

function reapplyAuto() {
  for (const it of state.items) for (const f of it.faces) {
    if (f.manual || !f.seg) continue;
    f.rect = decideRect(f.seg, f.face, it.W, it.H, opt());
  }
  state.items.forEach(renderItem);
}

// ---------- 一覧の表示 ----------
function renderItem(it) {
  if (!it.el) {
    it.el = document.createElement('article');
    it.el.className = 'item';
    $('#list').appendChild(it.el);
  }
  const el = it.el;
  el.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'item-head';
  head.innerHTML = `<span class="name"></span><span class="sub dims"></span><span class="sp"></span>`;
  head.querySelector('.name').textContent = it.name;
  if (it.W) head.querySelector('.dims').textContent = `${it.source ? it.source + '・' : ''}${it.W}×${it.H}px${it.jpeg ? '・JPEG（無劣化で保存）' : '・PNG で保存'}`;
  if (it.previewUrl) {
    const add = document.createElement('button');
    add.className = 'ghost'; add.textContent = '範囲を追加';
    add.onclick = () => {
      const w = it.W * 0.3, h = it.H * 0.3;
      const f = { face: null, seg: null, rect: clampRect({ x: (it.W - w) / 2, y: (it.H - h) / 2, w, h }, it.W, it.H), manual: true, on: true };
      it.faces.push(f);
      renderItem(it); refreshButtons();
      openEditor(it, f);
    };
    head.appendChild(add);
  }
  const rm = document.createElement('button');
  rm.className = 'ghost'; rm.textContent = '外す';
  rm.onclick = () => removeItem(it);
  head.appendChild(rm);
  el.appendChild(head);
  if (it.status) {
    const p = document.createElement('p');
    p.className = it.error ? 'sub err' : 'sub';
    p.textContent = it.status;
    el.appendChild(p);
  }
  const wrap = document.createElement('div');
  wrap.className = 'faces';
  it.faces.forEach((f, i) => wrap.appendChild(renderFace(it, f, i)));
  el.appendChild(wrap);
}

function renderFace(it, f, i) {
  const d = document.createElement('div');
  d.className = 'face' + (f.on ? '' : ' off');
  const c = document.createElement('canvas');
  const r = actualRect(it, f.rect);
  const s = it.pscale;
  const k = Math.min(360 / (r.w * s), 400 / (r.h * s), 1 / s);
  c.width = Math.max(1, Math.round(r.w * s * k)); c.height = Math.max(1, Math.round(r.h * s * k));
  c.getContext('2d').drawImage(it.previewCanvas, r.x * s, r.y * s, r.w * s, r.h * s, 0, 0, c.width, c.height);
  c.title = '押すと範囲を調整できます';
  c.onclick = () => openEditor(it, f);
  d.appendChild(c);
  const row = document.createElement('div');
  row.className = 'row';
  row.innerHTML = `<label><input type="checkbox" ${f.on ? 'checked' : ''}> 保存する</label>`;
  row.querySelector('input').onchange = (e) => { f.on = e.target.checked; d.classList.toggle('off', !f.on); refreshButtons(); };
  const one = document.createElement('button');
  one.className = 'ghost'; one.textContent = '保存';
  one.onclick = async () => {
    one.disabled = true;
    try { const { blob, name } = await exportFace(it, f, i); download(blob, name); }
    catch (e) { setStatus(e.message, true); }
    one.disabled = false;
  };
  row.appendChild(one);
  const cp = document.createElement('button');
  cp.className = 'ghost'; cp.textContent = 'コピー';
  cp.onclick = () => copyFace(it, f, cp);
  row.appendChild(cp);
  d.appendChild(row);
  const dim = document.createElement('div');
  dim.className = 'dim';
  dim.textContent = `${Math.round(r.w)}×${Math.round(r.h)}px${f.manual ? '・手動' : ''}`;
  d.appendChild(dim);
  return d;
}

function removeItem(it) {
  state.items = state.items.filter((x) => x !== it);
  if (it.previewUrl) URL.revokeObjectURL(it.previewUrl);
  it.el?.remove();
  refreshButtons();
}

// 保存される実際の範囲（JPEG は MCU の格子に合わせた範囲）
function actualRect(it, rect) {
  return it.jpeg ? planLosslessCrop(it.jpeg, rect).display : rect;
}

// ---------- 書き出し ----------
function baseName(n) { return n.replace(/\.[^.]+$/, ''); }

// 原寸の画素で切り抜いた PNG（クリップボードは PNG しか受け付けないブラウザが多い）
async function cropPng(it, r) {
  const bitmap = await createImageBitmap(it.file, { imageOrientation: 'from-image' });
  const c = document.createElement('canvas');
  c.width = r.w; c.height = r.h;
  c.getContext('2d').drawImage(bitmap, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  bitmap.close();
  return new Promise((res, rej) => c.toBlob((b) => b ? res(b) : rej(new Error('画像を作れませんでした')), 'image/png'));
}

async function copyFace(it, f, btn) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    setStatus('このブラウザは画像のコピーに対応していません。「保存」を使ってください。', true);
    return;
  }
  btn.disabled = true;
  try {
    // Safari は操作の直後に write を呼ぶ必要があるので、画像は Promise のまま渡す
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': cropPng(it, f.rect) })]);
    setStatus(`コピーしました（${f.rect.w}×${f.rect.h}px・PNG）。貼り付け先で Ctrl+V / ⌘V してください。`);
    btn.textContent = 'コピー済み';
    setTimeout(() => { btn.textContent = 'コピー'; }, 2000);
  } catch (e) {
    console.error(e);
    setStatus('コピーできませんでした：' + (e.message || e), true);
  }
  btn.disabled = false;
}

async function exportFace(it, f, i) {
  const idx = it.faces.length > 1 ? `_${i + 1}` : '';
  if (it.jpeg) {
    const bytes = new Uint8Array(await it.file.arrayBuffer());
    const plan = planLosslessCrop(it.jpeg, f.rect);
    const out = await losslessCrop(bytes, plan.raw);
    return { blob: new Blob([out], { type: 'image/jpeg' }), name: `${baseName(it.name)}_face${idx}.jpg` };
  }
  const blob = await cropPng(it, f.rect);
  return { blob, name: `${baseName(it.name)}_face${idx}.png` };
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

function uniqueName(name, used) {
  let n = name, k = 2;
  while (used.has(n)) n = name.replace(/(\.[^.]+)$/, `-${k++}$1`);
  used.add(n);
  return n;
}

async function eachExport(fn) {
  const jobs = [];
  for (const it of state.items) it.faces.forEach((f, i) => { if (f.on) jobs.push([it, f, i]); });
  const used = new Set();
  let done = 0;
  for (const [it, f, i] of jobs) {
    setStatus(`書き出し中… ${++done}/${jobs.length}`);
    const { blob, name } = await exportFace(it, f, i);
    await fn(blob, uniqueName(name, used));
  }
  return jobs.length;
}

$('#saveZip').onclick = async () => {
  $('#saveZip').disabled = true;
  try {
    const zip = new JSZip();
    const n = await eachExport(async (blob, name) => { zip.file(name, blob, { compression: 'STORE' }); });
    setStatus('ZIP を作っています…');
    const out = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    download(out, `faces_${new Date().toISOString().slice(0, 10)}.zip`);
    setStatus(`${n} 件を ZIP で保存しました。`);
  } catch (e) { console.error(e); setStatus('保存に失敗しました：' + e.message, true); }
  refreshButtons();
};

if ('showDirectoryPicker' in window) {
  $('#saveDir').hidden = false;
  $('#saveDir').onclick = async () => {
    let dir;
    try { dir = await window.showDirectoryPicker({ mode: 'readwrite' }); } catch { return; }
    try {
      const n = await eachExport(async (blob, name) => {
        const fh = await dir.getFileHandle(name, { create: true });
        const w = await fh.createWritable(); await w.write(blob); await w.close();
      });
      setStatus(`${n} 件をフォルダに保存しました。`);
    } catch (e) { console.error(e); setStatus('保存に失敗しました：' + e.message, true); }
  };
}

// ---------- 手動の調整 ----------
const ed = { it: null, f: null, rect: null, k: 1 };

function openEditor(it, f) {
  ed.it = it; ed.f = f; ed.rect = { ...f.rect };
  const img = $('#edImg');
  img.src = it.previewUrl;
  $('#edRatio').value = '';
  $('#edTitle').textContent = it.name;
  const dlg = $('#editor');
  dlg.returnValue = '';
  dlg.showModal();
  const layout = () => { ed.k = img.clientWidth / it.W; drawBox(); };
  if (img.complete && img.naturalWidth) layout(); else img.onload = layout;
}

function drawBox() {
  const { rect: r, k, it } = ed;
  const box = $('#edBox');
  Object.assign(box.style, { left: r.x * k + 'px', top: r.y * k + 'px', width: r.w * k + 'px', height: r.h * k + 'px' });
  const a = actualRect(it, clampRect(r, it.W, it.H));
  Object.assign($('#edReal').style, { left: a.x * k + 'px', top: a.y * k + 'px', width: a.w * k + 'px', height: a.h * k + 'px' });
  $('#edSize').textContent = `${Math.round(a.w)}×${Math.round(a.h)}px`;
}

$('#edBox').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  const h = e.target.dataset.h || 'move';
  const start = { x: e.clientX, y: e.clientY, r: { ...ed.rect } };
  const ratio = parseFloat($('#edRatio').value) || 0;
  const { W, H } = ed.it;
  const min = 16;
  const move = (ev) => {
    const dx = (ev.clientX - start.x) / ed.k, dy = (ev.clientY - start.y) / ed.k;
    let { x, y, w, h: hh } = start.r;
    if (h === 'move') {
      x = Math.min(Math.max(0, x + dx), W - w); y = Math.min(Math.max(0, y + dy), H - hh);
    } else {
      let x1 = x + w, y1 = y + hh;
      if (h.includes('w')) x = Math.min(Math.max(0, x + dx), x1 - min);
      if (h.includes('e')) x1 = Math.max(Math.min(W, x1 + dx), x + min);
      if (h.includes('n')) y = Math.min(Math.max(0, y + dy), y1 - min);
      if (h.includes('s')) y1 = Math.max(Math.min(H, y1 + dy), y + min);
      w = x1 - x; hh = y1 - y;
      if (ratio) {
        if (h === 'n' || h === 's') { const nw = hh * ratio; x += (w - nw) / 2; w = nw; }
        else { const nh = w / ratio; if (h.includes('n')) y += hh - nh; hh = nh; }
      }
    }
    ed.rect = { x, y, w, h: hh };
    drawBox();
  };
  const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
});

$('#edRatio').onchange = () => {
  const ratio = parseFloat($('#edRatio').value);
  if (ratio) { ed.rect = clampRect(fitRatio(ed.rect, ratio, ed.it.W, ed.it.H), ed.it.W, ed.it.H); drawBox(); }
};
$('#edAuto').onclick = () => {
  const { it, f } = ed;
  if (!f.seg) return;
  ed.rect = decideRect(f.seg, f.face, it.W, it.H, opt());
  drawBox();
};
$('#editor').addEventListener('close', () => {
  const dlg = $('#editor');
  if (dlg.returnValue !== 'ok' || !ed.f) return;
  const r = clampRect(ed.rect, ed.it.W, ed.it.H);
  const auto = ed.f.seg ? decideRect(ed.f.seg, ed.f.face, ed.it.W, ed.it.H, opt()) : null;
  ed.f.manual = !auto || JSON.stringify(auto) !== JSON.stringify(r);
  ed.f.rect = r;
  renderItem(ed.it);
});
addEventListener('resize', () => { if ($('#editor').open) { ed.k = $('#edImg').clientWidth / ed.it.W; drawBox(); } });

// ---------- 入力（貼り付け・ドラッグ・ファイル） ----------
// X の画像 URL（pbs.twimg.com/media/…）を原寸（name=orig）の URL に直す。
export function twimgOrig(url) {
  let u;
  try { u = new URL(url, location.href); } catch { return null; }
  if (u.hostname !== 'pbs.twimg.com' || !u.pathname.startsWith('/media/')) return null;
  let id = u.pathname.slice('/media/'.length);
  let fmt = u.searchParams.get('format');
  const m = id.match(/^([^.]+)\.(jpg|jpeg|png|webp)$/i);
  if (m) { id = m[1]; fmt = fmt || m[2]; }
  fmt = (fmt || 'jpg').toLowerCase();
  if (fmt === 'jpeg') fmt = 'jpg';
  return { id, fmt, url: `https://pbs.twimg.com/media/${id}?format=${fmt}&name=orig` };
}

function urlsFrom(dt) {
  const urls = [];
  const html = dt.getData('text/html');
  if (html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('img[src]').forEach((im) => urls.push(im.getAttribute('src')));
  }
  for (const t of [dt.getData('text/uri-list'), dt.getData('text/plain')]) {
    if (t) (t.match(/https?:\/\/\S+/g) || []).forEach((x) => urls.push(x));
  }
  const seen = new Set();
  return urls.map(twimgOrig).filter((x) => x && !seen.has(x.id) && seen.add(x.id));
}

async function fetchOrig(t) {
  const r = await fetch(t.url, { mode: 'cors', credentials: 'omit' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const blob = await r.blob();
  return new File([blob], `${t.id}.${t.fmt}`, { type: blob.type || 'image/' + (t.fmt === 'jpg' ? 'jpeg' : t.fmt) });
}

async function handleTransfer(dt) {
  const twimgs = urlsFrom(dt);
  const files = [...(dt.files || [])].filter((f) => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name));
  const out = [];
  if (twimgs.length) {
    setStatus('X から原寸の画像を取得しています…');
    for (const t of twimgs) {
      try { const f = await fetchOrig(t); f.source = 'X の原寸'; out.push(f); }
      catch (e) { console.warn('原寸の取得に失敗', t.url, e); }
    }
  }
  if (out.length === 0) {
    const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
    files.forEach((f, i) => {
      const pasted = !f.name || /^image\.(png|jpe?g)$/i.test(f.name);
      const nf = pasted ? new File([f], `paste_${stamp}${files.length > 1 ? '_' + (i + 1) : ''}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type }) : f;
      nf.source = pasted ? (twimgs.length ? '貼り付けた画像（原寸を取得できず）' : '貼り付けた画像') : '';
      out.push(nf);
    });
  }
  if (out.length === 0) { setStatus('画像が見つかりませんでした。X の画像で「画像をコピー」してから貼り付けてください。', true); return; }
  addFiles(out);
}

document.addEventListener('paste', (e) => {
  if (e.target.closest && e.target.closest('dialog')) return;
  e.preventDefault();
  handleTransfer(e.clipboardData);
  const pb = $('#pasteBox'); if (pb) pb.textContent = '';
});
$('#files').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; };
const drop = $('#drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); handleTransfer(e.dataTransfer); });
$('#ratio').onchange = reapplyAuto;
$('#pad').oninput = () => { $('#padOut').textContent = $('#pad').value + '%'; };
$('#pad').onchange = reapplyAuto;
$('#clear').onclick = () => { [...state.items].forEach(removeItem); setStatus('消しました。'); };

initModels().then(() => { state.modelsOk = true; setStatus('準備ができました。X の画像をコピーして、このページに貼り付けてください（Ctrl+V / ⌘V）。'); })
  .catch((e) => { console.error(e); setStatus('モデルの読み込みに失敗しました：' + e.message, true); });

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // 新しい版が入ったら 1 回だけ読み直す（古い版のまま使い続けないように）
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded && state.items.length === 0) { reloaded = true; location.reload(); }
  });
  navigator.serviceWorker.register('sw.js').then((r) => r.update()).catch(() => {});
}
